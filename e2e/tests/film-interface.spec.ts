import { expect, test, type CDPSession, type Locator, type Page } from '@playwright/test';
import { PLAIN, fieldNumber, newProject, setNumberField } from './helpers';

/*
 * The film's workspaces and the time canvas (docs/film-interface.md) in a real browser, on a wide screen
 * and on a phone: what a workspace shows, choosing and moving keys, zooming, gestures of fingers.
 */

/** Runs an operator as a panel does; returns whether it ran. */
const run = (page: Page, id: string, params: Record<string, unknown>) =>
  page.evaluate(
    ([op, p]) =>
      (
        window as unknown as { __editor: { run(id: unknown, p: unknown, by: string): { ok: boolean } } }
      ).__editor.run(op, p, 'ui').ok,
    [id, params] as const,
  );

/** The cube with keys at 20, 40 and 60, two shots and a marker, in a range of a hundred frames. */
async function scene(page: Page): Promise<void> {
  if (page.viewportSize()!.width > 760) {
    await newProject(page);
    await page.getByTestId('outliner-Cube').first().click();
  } else {
    // the Outliner is a tab here
    await page.goto(`${PLAIN}/`);
    await page.getByTestId('new-project').click();
    await page.getByTestId('bottom-tab-outliner').click();
    await page.getByTestId('outliner-Cube').first().click();
    await page.getByTestId('bottom-tab-timeline').click();
  }
  const steps: [string, Record<string, unknown>][] = [
    ['data.set_property', { kind: 'scene', values: { frame_start: 1, frame_end: 100 } }],
    ['anim.keyframes_insert_many', { path: 'location', index: 0, frames: [20, 40, 60], values: [0, 1, 3] }],
    ['desk.shot_add', { name: 'Wide', frame_start: 1, frame_end: 50 }],
    ['desk.shot_add', { name: 'Close', frame_start: 51, frame_end: 100 }],
    ['film.marker_set', { name: 'Beat', frame: 70, space: 'SCENE' }],
  ];
  for (const [id, params] of steps) expect(await run(page, id, params), id).toBe(true);
}

const overflow = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

const box = async (l: Locator) => (await l.boundingBox())!;

/** Where a frame is while the whole range (1 to 100, five frames more at both ends) shows. */
const frameX = (b: { x: number; width: number }, frame: number) => b.x + ((frame + 4) / 109) * b.width;

test.describe('on a wide screen', () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test('the workspaces follow the making of a film, and put back what they set', async ({ page }) => {
    await scene(page);
    for (const name of ['story', 'character', 'fx', 'lighting', 'edit', 'deliver']) {
      await page.getByTestId(`workspace-${name}`).click();
      await expect(page.getByTestId(`workspace-${name}`)).toHaveClass(/active/);
      expect(await overflow(page), name).toBe(0);
    }
    await page.getByTestId('workspace-story').click();
    await expect(page.getByTestId('bottom-tab-sequence')).toHaveClass(/open/);
    await expect(page.getByTestId('bottom-tab-uv')).toHaveCount(0);
    await page.getByTestId('workspace-edit').click();
    // the film, through the cameras of its shots
    await expect(page.getByTestId('film-view')).toBeVisible();
    await page.getByTestId('workspace-layout').click();
    await expect(page.getByTestId('film-view')).toHaveCount(0);
    await expect(page.getByTestId('toggle-follow-shots')).toHaveCount(0);
    await expect(page.getByTestId('bottom-tab-uv')).toBeVisible();
  });

  test('keys are chosen with a box, moved, stretched and put back', async ({ page }) => {
    await scene(page);
    await page.getByTestId('workspace-animation').click();
    const sheet = page.getByTestId('dopesheet');
    const status = page.getByTestId('dopesheet-status');
    const b = await box(sheet);
    const row = async (name: string) => {
      const r = await box(page.getByTestId(`dope-row-${name}`));
      return r.y + r.height / 2;
    };
    // with nothing chosen in the scene the sheet offers everything that moves
    await page.getByTestId('outliner-Camera').first().click();
    await page.getByRole('button', { name: 'Show everything animated' }).click();
    await expect(page.getByTestId('dope-row-Location X')).toBeVisible();
    const y = await row('Location X');

    await page.mouse.move(frameX(b, 30), y - 6);
    await page.mouse.down();
    await page.mouse.move(frameX(b, 50), y, { steps: 4 });
    await page.mouse.move(frameX(b, 66), y + 6, { steps: 4 });
    await page.mouse.up();
    await expect(status).toHaveText('2 keys, frames 40 to 60');

    // one of them takes the others along, and stops at the marker
    await page.mouse.move(frameX(b, 60), y);
    await page.mouse.down();
    await page.mouse.move(frameX(b, 65), y, { steps: 3 });
    await page.mouse.move(frameX(b, 70) + 3, y, { steps: 3 });
    await page.mouse.up();
    await expect(status).toHaveText('2 keys, frames 50 to 70');

    // Escape in the middle of a drag leaves everything
    await page.mouse.move(frameX(b, 70), y);
    await page.mouse.down();
    await page.mouse.move(frameX(b, 85), y, { steps: 4 });
    await page.keyboard.press('Escape');
    await page.mouse.up();
    await expect(status).toHaveText('2 keys, frames 50 to 70');

    await setNumberField(page, 'keys-to', 90);
    await expect(status).toHaveText('2 keys, frames 50 to 90');

    await sheet.hover();
    await page.keyboard.press('Control+z');
    await expect(status).toHaveText('2 keys, frames 50 to 70');
    await page.keyboard.press('Control+z');
    await expect(status).toHaveText('2 keys, frames 40 to 60');

    await page.getByTestId('dope-row-Summary').click();
    await expect(status).toHaveText('3 keys, frames 20 to 60');
  });

  test('the wheel zooms at the pointer; both editors show the same time', async ({ page }) => {
    await scene(page);
    const ruler = page.getByTestId('timeline-ruler');
    let b = await box(ruler);
    await page.mouse.move(frameX(b, 60), b.y + 8);
    for (let i = 0; i < 6; i++) await page.mouse.wheel(0, -100);
    // the frame under the pointer stayed, those beside it moved away
    await page.mouse.click(frameX(b, 60), b.y + 8);
    await expect.poll(() => fieldNumber(page, 'current-frame')).toBe(60);
    await page.mouse.click(frameX(b, 100), b.y + 8);
    const near = await fieldNumber(page, 'current-frame');
    expect(near).toBeGreaterThan(62);
    expect(near).toBeLessThan(80);

    await page.getByTestId('bottom-tab-dopesheet').click();
    b = await box(page.getByTestId('dopesheet'));
    await page.mouse.click(b.x + b.width / 2, b.y + 8);
    const middle = Number(
      await page.getByRole('slider', { name: 'Current frame' }).getAttribute('aria-valuenow'),
    );
    await page.mouse.click(b.x + b.width - 4, b.y + 8);
    const slider = page.getByRole('slider', { name: 'Current frame' });
    const right = Number(await slider.getAttribute('aria-valuenow'));
    expect(right - middle).toBeLessThan(25);

    // a double click on the shots' names shows a shot, and beside them everything
    await page.getByTestId('time-fit').click();
    await page.mouse.dblclick(frameX(b, 75), b.y + 22);
    await page.mouse.click(b.x + 2, b.y + 8);
    expect(Number(await slider.getAttribute('aria-valuenow'))).toBeGreaterThan(45);
  });
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  interface Finger {
    x: number;
    y: number;
  }
  const touch = (cdp: CDPSession, type: 'touchStart' | 'touchMove' | 'touchEnd', points: Finger[]) =>
    cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points.map((p, id) => ({ ...p, id })) });

  test('workspaces are a list, panels are tabs, and nothing is wider than the screen', async ({ page }) => {
    await scene(page);
    const list = page.getByTestId('workspace-select');
    for (const name of await list.locator('option').allTextContents()) {
      await list.selectOption(name);
      await expect(list).toHaveValue(name);
      expect(await overflow(page), name).toBe(0);
    }
    await list.selectOption('Layout');
    await page.getByTestId('bottom-tab-properties').click();
    await page.getByTestId('prop-tab-object').click();
    await expect(page.getByTestId('loc-0')).toBeVisible();
    await page.getByTestId('bottom-tab-outliner').click();
    await expect(page.getByTestId('outliner-Cube')).toBeVisible();
  });

  test('two fingers zoom, one moves the view, a tap and a drag move a key', async ({ page }) => {
    await scene(page);
    const cdp = await page.context().newCDPSession(page);
    await page.getByTestId('workspace-select').selectOption('Animation');
    const sheet = page.getByTestId('dopesheet');
    const status = page.getByTestId('dopesheet-status');
    const slider = page.getByRole('slider', { name: 'Current frame' });
    const frameAt = async (x: number) => {
      const b = await box(sheet);
      await touch(cdp, 'touchStart', [{ x, y: b.y + 8 }]);
      await touch(cdp, 'touchEnd', []);
      await page.waitForTimeout(400);
      return Number(await slider.getAttribute('aria-valuenow'));
    };
    const b = await box(sheet);
    await page.getByRole('button', { name: 'Show everything animated' }).tap();
    const row = await box(page.getByTestId('dope-row-Location X'));
    const y = row.y + row.height / 2;

    // a tap chooses a key, a drag of it moves it
    await touch(cdp, 'touchStart', [{ x: frameX(b, 40), y }]);
    await touch(cdp, 'touchEnd', []);
    await expect(status).toHaveText('1 key, frame 40');
    await touch(cdp, 'touchStart', [{ x: frameX(b, 40), y }]);
    for (const f of [43, 47, 51]) await touch(cdp, 'touchMove', [{ x: frameX(b, f), y }]);
    await touch(cdp, 'touchEnd', []);
    await expect(status).toHaveText(/1 key, frame 5[01]/);

    const x0 = b.x + 60;
    const x1 = b.x + b.width - 60;
    const wide = (await frameAt(x1)) - (await frameAt(x0));
    const mid = b.x + b.width / 2;
    const pinchY = b.y + b.height - 30;
    await touch(cdp, 'touchStart', [
      { x: mid - 20, y: pinchY },
      { x: mid + 20, y: pinchY },
    ]);
    for (const d of [30, 40, 50, 60])
      await touch(cdp, 'touchMove', [
        { x: mid - d, y: pinchY },
        { x: mid + d, y: pinchY },
      ]);
    await touch(cdp, 'touchEnd', []);
    const left = await frameAt(x0);
    const close = (await frameAt(x1)) - left;
    expect(close / wide).toBeGreaterThan(0.25);
    expect(close / wide).toBeLessThan(0.45);

    // one finger over an empty place moves along the time
    await touch(cdp, 'touchStart', [{ x: mid + 50, y: pinchY }]);
    for (const d of [30, 10, -10, -30]) await touch(cdp, 'touchMove', [{ x: mid + d, y: pinchY }]);
    await touch(cdp, 'touchEnd', []);
    expect(await frameAt(x0)).toBeGreaterThan(left + 5);
    expect(await overflow(page)).toBe(0);
  });
});
