import { readFile } from 'node:fs/promises';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { PLAIN, newProject } from './helpers';

/*
 * Cutting and playing a film (docs/film-interface.md) in a real browser: a small film made through the
 * interface alone, on a wide screen and on a phone, and its file made by the server.
 */

const run = (page: Page, id: string, params: Record<string, unknown>) =>
  page.evaluate(
    ([op, p]) =>
      (
        window as unknown as { __editor: { run(id: unknown, p: unknown, by: string): { ok: boolean } } }
      ).__editor.run(op, p, 'ui').ok,
    [id, params] as const,
  );
const box = async (l: Locator) => (await l.boundingBox())!;
const overflow = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
/** Frames of the film, from the clock (24 frames a second): "/ 00:00:06:00". */
const length = async (page: Page) => {
  const t = /\/\s*(\d+):(\d+):(\d+):(\d+)/.exec((await page.getByTestId('edit-clock').textContent())!)!;
  return (Number(t[2]) * 60 + Number(t[3])) * 24 + Number(t[4]);
};
const at = async (page: Page) => Number(await page.getByTestId('edit-clock').getAttribute('data-frame'));

/** Where a frame lies while the whole film shows (five frames free at both ends). */
async function placeOf(page: Page) {
  const b = await box(page.getByTestId('edit-canvas'));
  const n = await length(page);
  return { b, x: (frame: number) => b.x + ((frame + 5) / (n + 10)) * b.width };
}

test.describe('on a wide screen', () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  test('a film of three shots with a title, a dissolve and a sound is made, played and taken back', async ({
    page,
  }) => {
    await newProject(page);
    await page.getByTestId('workspace-edit').click();
    await page.getByTestId('edit-empty').getByRole('button').click();
    for (let i = 0; i < 2; i++) {
      await page.getByTestId('edit-add').click();
      await page.getByTestId('menu-shot').click();
    }
    await expect.poll(() => length(page)).toBe(216);
    await expect(page.getByTestId('film-view')).toBeVisible();

    // the end of the last shot is pulled in: the film gets shorter, and one undo brings it back
    const canvas = page.getByTestId('edit-canvas');
    await canvas.click({ position: { x: 5, y: 150 } });
    await page.keyboard.press('f');
    const { b, x } = await placeOf(page);
    const y = b.y + 29 + 30;
    await page.mouse.move(x(216) - 2, y);
    await page.mouse.down();
    await page.mouse.move(x(190), y, { steps: 6 });
    await page.mouse.up();
    await expect.poll(() => length(page)).toBeLessThan(200);
    const trimmed = await length(page);
    expect(trimmed).toBeGreaterThan(180);

    // a dissolve from the menu of the second shot
    await page.mouse.click(x(100), y, { button: 'right' });
    await page.getByTestId('menu-transition-in').hover();
    await page.getByTestId('menu-dissolve').click();
    await expect(page.getByTestId('right-tab-clip')).toBeVisible();

    // a title, typed in the panel beside it
    await page.keyboard.press('Home');
    await page.getByTestId('edit-add').click();
    await page.getByTestId('menu-title').hover();
    await page.getByTestId('menu-opening-title').click();
    const text = page.getByTestId('clip-text').locator('textarea').or(page.locator('textarea')).first();
    await text.fill('The Kite');
    await text.blur();

    // a sound, found by a word
    await page.getByTestId('edit-add').click();
    await page.getByTestId('menu-sound-').first().click();
    await page.getByTestId('sound-search').fill('rain');
    const first = page.locator('.sound-name').first();
    await expect(first).toContainText('Rain');
    await first.click();
    await expect(page.getByTestId('sound-picker')).toHaveCount(0);
    await expect(page.locator('.edit-name')).toHaveText([/Titles/, /Shots/, /Ambience|Effects/]);

    // it plays with its clock, and stops
    await page.getByTestId('film-first').click();
    await page.getByTestId('film-play').click();
    await expect.poll(() => at(page), { timeout: 20_000 }).toBeGreaterThan(24);
    await expect(page.getByTestId('film-click-to-hear')).toHaveCount(0);
    await page.keyboard.press('Space');
    await expect(page.getByTestId('film-play')).toHaveAttribute('data-playing', 'false');
    const stood = await at(page);
    await page.waitForTimeout(300);
    expect(await at(page)).toBe(stood);

    // rain, the words, the title, the dissolve, the trim
    await expect
      .poll(async () => {
        await run(page, 'ed.undo', {});
        return length(page);
      })
      .toBe(216);
    await expect(page.locator('.edit-name')).toHaveText([/Shots/]);
    expect(await overflow(page)).toBe(0);
  });

  test('a shot that is approved stays, and what changes it from outside is told', async ({ page }) => {
    await newProject(page);
    expect(await run(page, 'desk.actor_add', { kind: 'adult', name: 'Pim' })).toBe(true);
    const from_view = { position: [1, -4, 1.5], target: [0, 0, 1], lens_mm: 35 };
    for (const [name, frame_start, frame_end] of [
      ['A', 1, 48],
      ['B', 49, 96],
    ] as const)
      expect(await run(page, 'desk.shot_add', { name, frame_start, frame_end, from_view })).toBe(true);
    await page.getByTestId('workspace-edit').click();
    const { b, x } = await placeOf(page);
    const y = b.y + 29 + 30;
    await page.mouse.click(x(20), y);
    await page.getByTestId('shot-approved-ALL').click();
    await expect(page.getByTestId('shot-approval')).toHaveText(/^Approved by .+\.$/);

    // its end does not go along with the mouse for good, and a message says why
    await page.mouse.move(x(48) - 2, y);
    await page.mouse.down();
    await page.mouse.move(x(30), y, { steps: 6 });
    await page.mouse.up();
    await expect(page.getByTestId('toast').filter({ hasText: 'Shot A is approved by' })).toContainText(
      '“Approve Shots”',
    );
    expect(await length(page)).toBe(96);

    // a lamp that is put up for something else shows in it too
    expect(await run(page, 'object.light_add', { location: [1, -1, 2], name: 'Night lamp' })).toBe(true);
    await page.getByTestId('main-tab-overview').click();
    await expect(page.getByTestId('overview-approved')).toHaveCount(1);
    await page.getByTestId('right-tab-review').click();
    await page.getByTestId('review-tab-CHECKS').click();
    await page.getByTestId('film-check').click();
    const changed = page.locator('[data-code=approved_changed]');
    await expect(changed).toContainText('new: Night lamp', { timeout: 60_000 });
    await changed.getByTestId('approve-again').click();
    await expect(changed).toHaveCount(0);
    await expect(page.getByText('The film was changed since.')).toHaveCount(0);
  });

  test('pictures drawn ahead are played, and the exact frame is shown', async ({ page }) => {
    await newProject(page);
    expect(await run(page, 'desk.shot_add', { name: 'A', frame_start: 1, frame_end: 24 })).toBe(true);
    await page.getByTestId('workspace-edit').click();
    await page.getByTestId('film-loop').click();
    await page.getByTestId('film-preview').click();
    await page.getByTestId('film-play').click();
    await expect(page.getByTestId('film-ahead')).toBeVisible({ timeout: 60_000 });
    await page.keyboard.press('Space');
    await expect(page.getByTestId('film-ahead')).toBeHidden();
    await page.getByTestId('film-exact').click();
    await expect(page.getByTestId('film-exact-picture')).toBeVisible({ timeout: 60_000 });
  });

  test('the server makes the file of the film', async ({ page }) => {
    test.setTimeout(240_000);
    await newProject(page);
    expect(await run(page, 'desk.shot_add', { name: 'A', frame_start: 1, frame_end: 12 })).toBe(true);
    await page.getByTestId('workspace-deliver').click();
    await page.getByTestId('film-export-preset-look').click();
    await page.getByTestId('film-export-start').click();
    const job = page.getByTestId('film-export-job');
    await expect(job).toHaveAttribute('data-status', 'done', { timeout: 200_000 });
    const video = job.locator('video');
    await expect
      .poll(() => video.evaluate((v: HTMLVideoElement) => v.readyState > 0 || v.error?.code || 0))
      .toBeTruthy();
    const [file] = await Promise.all([
      page.waitForEvent('download'),
      job.locator('a[download]').first().click(),
    ]);
    expect(file.suggestedFilename()).toMatch(/\.mp4$/);
  });

  test('a master and the layers of the shots go to other programs', async ({ page }) => {
    test.setTimeout(240_000);
    await newProject(page);
    expect(await run(page, 'desk.shot_add', { name: 'A', frame_start: 1, frame_end: 4 })).toBe(true);
    await page.getByTestId('workspace-deliver').click();
    await page.getByTestId('film-export-preset-look').click();
    await page.getByTestId('film-export-codec-prores').click();
    await expect(page.getByTestId('film-export-here')).toBeDisabled();
    await page.getByText('Layers for compositing').click();
    await page.getByTestId('film-export-layer-MATTES').click();
    await page.getByTestId('film-export-start').click();
    const job = page.getByTestId('film-export-job');
    await expect(job).toHaveAttribute('data-status', 'done', { timeout: 200_000 });
    await expect(job.locator('video')).toHaveCount(0);
    for (const [name, first] of [
      [/\.mov$/, 'ftyp'],
      [/^layers-a\.zip$/, 'PK'],
    ] as const) {
      const [file] = await Promise.all([page.waitForEvent('download'), job.getByTitle(name).click()]);
      expect(file.suggestedFilename()).toMatch(name);
      expect((await readFile(await file.path())).subarray(0, 12).toString('latin1')).toContain(first);
    }
  });
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test('the film is played, a clip chosen and changed', async ({ page }) => {
    await page.goto(`${PLAIN}/`);
    await page.getByTestId('new-project').click();
    await expect(page.getByTestId('viewport')).toBeVisible();
    for (const [name, a, b] of [
      ['A', 1, 48],
      ['B', 49, 96],
    ] as const)
      expect(await run(page, 'desk.shot_add', { name, frame_start: a, frame_end: b })).toBe(true);
    expect(await run(page, 'film.title', { text: 'The Kite', frame: 10, preset: 'OPENING' })).toBe(true);
    await page.getByTestId('workspace-select').selectOption('Edit');
    await expect(page.getByTestId('edit-canvas')).toBeVisible();
    expect(await overflow(page)).toBe(0);

    await page.getByTestId('film-play').tap();
    await expect.poll(() => at(page), { timeout: 20_000 }).toBeGreaterThan(5);
    await page.getByTestId('film-play').tap();

    const { b, x } = await placeOf(page);
    await page.touchscreen.tap(x(30), b.y + 29 + 15);
    await page.getByTestId('bottom-tab-clip').click();
    const words = page.locator('textarea').first();
    await expect(words).toHaveValue('The Kite');
    await words.fill('The Boat');
    await words.blur();
    // the second shot is settled: chosen in the edit, approved beside it
    await page.getByTestId('bottom-tab-edit').click();
    await page.touchscreen.tap(x(70), b.y + 29 + 28 + 30);
    await page.getByTestId('bottom-tab-clip').click();
    await page.getByTestId('shot-approved-TIMING').tap();
    await expect(page.getByTestId('shot-approval')).toHaveText(/^Its cut is approved by .+\.$/);
    expect(await overflow(page)).toBe(0);
    await page.getByTestId('workspace-select').selectOption('Deliver');
    await page.getByTestId('bottom-tab-filmexport').click();
    await expect(page.getByTestId('film-export-start')).toBeVisible();
    await page.getByTestId('film-export-preset-master').tap();
    await expect(page.getByTestId('film-export-codec-prores')).toHaveAttribute('aria-pressed', 'true');
    await page.getByText('Layers for compositing').tap();
    await expect(page.getByTestId('film-export-layer-MATTES')).toBeVisible();
    expect(await overflow(page)).toBe(0);
  });
});
