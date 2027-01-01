import { expect, test, type Page } from '@playwright/test';
import { newProject, PLAIN } from './helpers';

/*
 * The camera of a shot led from picture to picture (docs/film-interface.md "The marks of a camera"): in the panel Clip
 * and on the edit timeline, on a wide screen and on a phone.
 */

const run = (page: Page, id: string, params: Record<string, unknown>) =>
  page.evaluate(
    ([op, p]) =>
      (
        window as unknown as { __editor: { run(id: unknown, p: unknown, by: string): { ok: boolean } } }
      ).__editor.run(op, p, 'ui').ok,
    [id, params] as const,
  );
const overflow = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
const at = async (page: Page) => Number(await page.getByTestId('edit-clock').getAttribute('data-frame'));
const rows = (page: Page) => page.getByTestId('camera-marks').locator('li');
const when = (page: Page, mark: number) =>
  page.getByTestId(`camera-mark-${mark}`).locator('.cam-mark-when').textContent();

const FRAMES = 240;
/** Where a frame lies while the whole film shows (five frames free at both ends); the marks are under the name bar. */
async function timeline(page: Page) {
  const b = (await page.getByTestId('edit-canvas').boundingBox())!;
  return {
    x: (frame: number) => b.x + ((frame + 5) / (FRAMES + 10)) * b.width,
    ruler: b.y + 10,
    marks: b.y + 29 + 26,
    shots: b.y + 29 + 46,
  };
}

/** One take of ten seconds: two people, the camera before the first of them. */
async function take(page: Page): Promise<void> {
  await newProject(page, PLAIN, { empty: true });
  for (const [id, params] of [
    ['mesh.primitive_plane_add', { size: 12 }],
    ['desk.actor_add', { kind: 'woman', name: 'Anna', location: [-0.8, 0, 0] }],
    ['desk.actor_add', { kind: 'man', name: 'Ben', location: [1.6, 0.4, 0] }],
    [
      'desk.shot_add',
      {
        ...{ name: 'Take', frame_start: 1, frame_end: FRAMES, subjects: ['Anna'] },
        from_view: { position: [-0.8, -3.2, 1.5], target: [-0.8, 0, 1.3], lens_mm: 35 },
      },
    ],
  ] as const)
    expect(await run(page, id, params), id).toBe(true);
}
const THREE = [
  { who: 'Anna', framing: 'medium', side_deg: 20 },
  { time: 3, framing: 'close_up', travel: 2 },
  { time: 7, who: 'Ben', framing: 'medium_close', side_deg: -20, travel: 2 },
];

test.describe('on a wide screen', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('marks are put where one looks, moved on the time, changed and taken out', async ({ page }) => {
    test.setTimeout(180_000);
    await take(page);
    await page.getByTestId('workspace-edit').click();
    const t = await timeline(page);
    await page.mouse.click(t.x(120), t.shots);
    await expect(page.getByTestId('camera-marks-none')).toBeVisible();

    // at five seconds one looks round from the picture of the film, and is back in it with nothing changed
    await page.mouse.click(t.x(120), t.ruler);
    expect(await at(page)).toBe(120);
    await page.getByTestId('film-look-round').click();
    const finder = page.getByTestId('viewfinder');
    await expect(finder).toContainText('5.0 s');
    await expect(finder).toContainText('Take');
    await expect(page.getByTestId('camera-frame')).toBeVisible();
    await expect(page.getByTestId('film-view')).toBeHidden();
    await page.getByTestId('finder-back').click();
    await expect(page.getByTestId('film-view')).toBeVisible();
    await expect(page.getByTestId('camera-marks-none')).toBeVisible();

    // the middle button does it at once, and then every drag turns the view: the camera is there at five seconds
    const view = (await page.getByTestId('viewport').boundingBox())!;
    const turn = async (button: 'left' | 'middle', dx: number) => {
      const [x, y] = [view.x + view.width / 2, view.y + view.height / 2];
      await page.mouse.move(x, y);
      await page.mouse.down({ button });
      await page.mouse.move(x + dx, y + 10, { steps: 6 });
      await page.mouse.up({ button });
    };
    await turn('middle', -60);
    await expect(finder).toBeVisible();
    await turn('left', -30);
    await page.getByTestId('finder-mark').click();
    await expect(finder).toBeHidden();
    await expect(page.getByTestId('film-view')).toBeVisible();
    await expect(rows(page)).toHaveCount(2);
    expect(await at(page)).toBe(120);
    await expect(page.getByTestId('mark-settings')).toContainText('Mark 2');
    await expect(page.getByTestId('camera-mark-2')).toContainText('Anna');

    // in a director's words: three pictures of two people
    expect(await run(page, 'film.camera', { shot: 'Take', marks: THREE })).toBe(true);
    await expect(rows(page)).toHaveCount(3);
    await expect(page.getByTestId('camera-mark-3')).toContainText('Ben, medium close');
    await expect.poll(() => when(page, 2)).toBe('3 → 5 s');

    // a click on a diamond goes there, a drag takes it along
    await page.mouse.click(t.x(120), t.marks);
    await expect(page.getByTestId('camera-mark-2')).toHaveAttribute('aria-pressed', 'true');
    expect(await at(page)).toBe(120);
    await page.mouse.move(t.x(120), t.marks);
    await page.mouse.down();
    await page.mouse.move(t.x(96), t.marks, { steps: 6 });
    await page.mouse.up();
    await expect.poll(() => when(page, 2)).toMatch(/^(1\.9|2|2\.1) → (3\.9|4|4\.1) s$/);

    // the third goes round Ben, and then only it goes with X
    await page.getByTestId('camera-mark-3').click();
    await page.getByTestId('mark-framing').selectOption('close_up');
    await expect(page.getByTestId('camera-mark-3')).toContainText('Ben, close up');
    await page.mouse.click(t.x(216), t.marks);
    await page.keyboard.press('x');
    await expect(rows(page)).toHaveCount(2);
    await page.keyboard.press('x');
    await expect(page.getByTestId('shot-panel')).toBeVisible();
    await expect(page.getByTestId('camera-mark-1')).toContainText('Anna, medium');
    expect(await overflow(page)).toBe(0);
  });
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test('the marks of a shot are listed, chosen, changed and made with a finger', async ({ page }) => {
    test.setTimeout(180_000);
    await take(page);
    expect(await run(page, 'film.camera', { shot: 'Take', marks: THREE })).toBe(true);
    await page.getByTestId('workspace-select').selectOption('Edit');
    const t = await timeline(page);
    await page.touchscreen.tap(t.x(120), t.marks);
    expect(await at(page)).toBe(120);
    await page.getByTestId('bottom-tab-clip').click();
    await expect(rows(page)).toHaveCount(3);
    await expect(page.getByTestId('camera-mark-2')).toHaveAttribute('aria-pressed', 'true');
    const row = (await page.getByTestId('camera-mark-3').boundingBox())!;
    expect(row.height).toBeGreaterThanOrEqual(44);
    await page.getByTestId('camera-mark-3').tap();
    await expect(page.getByTestId('mark-settings')).toContainText('Mark 3');
    await page.getByTestId('mark-who').tap();
    await page.getByTestId('mark-who-list').getByText('Anna').tap();
    await expect(page.getByTestId('camera-mark-3')).toContainText('Anna');
    await page.getByTestId('mark-take-out').tap();
    await expect(rows(page)).toHaveCount(2);

    // another picture, looked for with a finger: what there is to press lies within the screen
    await page.getByTestId('film-look-round').tap();
    await expect(page.getByTestId('viewfinder')).toBeVisible();
    const view = (await page.getByTestId('viewport').boundingBox())!;
    for (const id of ['finder-turns', 'finder-lens', 'finder-back', 'finder-mark']) {
      const b = (await page.getByTestId(id).boundingBox())!;
      expect(b.x, id).toBeGreaterThanOrEqual(0);
      expect(b.x + b.width, id).toBeLessThanOrEqual(390);
      expect(b.y + b.height, id).toBeLessThanOrEqual(view.y + view.height);
    }
    const cdp = await page.context().newCDPSession(page);
    const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', x = 0) =>
      cdp.send('Input.dispatchTouchEvent', {
        type,
        touchPoints: type === 'touchEnd' ? [] : [{ x: 195 + x, y: view.y + view.height / 3 }],
      });
    await touch('touchStart');
    for (const x of [-15, -30, -45]) await touch('touchMove', x);
    await touch('touchEnd');
    await page.getByTestId('finder-mark').tap();
    await expect(page.getByTestId('film-view')).toBeVisible();
    await expect(rows(page)).toHaveCount(3);
    expect(await overflow(page)).toBe(0);
  });
});
