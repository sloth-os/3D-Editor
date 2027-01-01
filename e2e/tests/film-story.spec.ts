import { expect, test, type Page } from '@playwright/test';
import { PLAIN, newProject } from './helpers';

/*
 * From the script to the finished file (docs/film-interface.md): the script typed, the first cut made of
 * cards and a drawing, the mixer, notes and checks, the film made and published; and what a phone does.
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
/** What is written on the script page, line by line. */
const written = async (page: Page) =>
  (await page.getByTestId('script-page').locator(':scope > *').allTextContents()).map((l) =>
    l.replace(/[\u200b\n]/g, ''),
  );
/** The first finding of the checks is as somebody wants it: accepted with a reason, and told again. */
async function acceptFirst(page: Page): Promise<void> {
  await expect(page.getByTestId('film-check')).toHaveText('Check again', { timeout: 60_000 });
  const found = page.getByTestId('finding');
  const wrong = found.locator('visible=true');
  const n = await wrong.count();
  const says = await wrong.first().locator('p').first().textContent();
  await wrong.first().getByRole('button', { name: 'As meant…' }).click();
  await page.getByLabel('Why it is meant so').fill('I want it so');
  expect(await overflow(page)).toBe(0);
  await page.getByLabel('Why it is meant so').press('Enter');
  await expect(wrong).toHaveCount(n - 1);
  const meant = page.getByTestId('findings-meant');
  await expect(meant.locator('summary')).toHaveText('As meant (1)');
  await meant.locator('summary').click();
  await expect(meant.getByTestId('finding')).toContainText([says!]);
  await expect(meant).toContainText('“I want it so”');
  await meant.getByRole('button', { name: 'Tell it again' }).click();
  await expect(meant).toHaveCount(0);
  await expect(wrong).toHaveCount(n);
}
/** The line at the caret is told what its hands do, acted so, and in another take. */
async function directsLine(page: Page): Promise<void> {
  const line = page.getByTestId('script-page').getByText('Not yet.');
  await line.click();
  const strip = page.getByTestId('script-direct');
  await expect(strip).toContainText('BEN');
  await page.getByTestId('direct-hands').selectOption('shake');
  await page.getByTestId('direct-word').selectOption('not');
  await expect(line).toHaveAttribute('data-told', "shake the head on 'not'");
  expect(await overflow(page)).toBe(0);
  // nothing of the strip is cut off
  const room = (await page.getByTestId('script').boundingBox())!;
  for (const id of ['direct-energy', 'direct-hands', 'direct-pause', 'direct-take', 'direct-act']) {
    const box = (await page.getByTestId(id).boundingBox())!;
    expect(box.x, id).toBeGreaterThanOrEqual(room.x);
    expect(box.x + box.width, id).toBeLessThanOrEqual(room.x + room.width + 0.5);
  }
  await page.getByTestId('direct-act').click();
  await expect(page.getByTestId('direct-act')).toBeEnabled({ timeout: 60_000 });
  await page.getByTestId('direct-take-3').click();
  await expect(page.getByTestId('direct-take-3')).toHaveAttribute('aria-pressed', 'true', {
    timeout: 60_000,
  });
  await expect(line).toHaveAttribute('data-told', /take 3/);
}
const SCRIPT = `EXT. HILL - DAY

Wind. ANNA, 8, holds a kite.

ANNA
Now!

BEN
Not yet.
`;

/** Somebody stands like a statue before a camera: the checks find it, go there, and mend it. */
async function mendsStatue(page: Page, review: string) {
  for (const [op, params] of [
    ['desk.actor_add', { kind: 'man', name: 'Ann' }],
    ['object.camera_add', { name: 'Cam', location: [0, -6, 1], rotation: [Math.PI / 2, 0, 0] }],
    ['desk.shot_add', { name: 'A', frame_start: 1, frame_end: 12 }],
    ['desk.shot_add', { name: 'B', frame_start: 13, frame_end: 96, camera: 'Cam' }],
  ] as const)
    expect(await run(page, op, params), op).toBe(true);
  await page.getByTestId(review).click();
  await page
    .getByTestId('review-tab')
    .getByRole('button', { name: /Checks/ })
    .click();
  await page.getByTestId('film-check').click();
  const statue = page.locator('[data-testid=finding][data-code=stands_frozen]');
  await expect(statue).toHaveCount(1, { timeout: 90_000 });
  await expect(statue).toContainText('Ann');
  await statue.getByTestId('finding-go').click();
  await expect(page.getByTestId('film-time')).toContainText('00:00:00:12');
  expect(await overflow(page)).toBe(0);
  await statue.getByRole('button', { name: 'Do it' }).click();
  await expect(page.getByTestId('film-check')).toBeEnabled({ timeout: 90_000 });
  await expect(statue).toHaveCount(0);
}

/** The marks in the margin of the script page: the line, and what rests under the pointer. */
const marked = (page: Page) =>
  page
    .getByTestId('script-page')
    .locator('[data-change]')
    .evaluateAll((ls) =>
      (ls as HTMLElement[]).map((l) => [l.textContent?.replace(/[\u200b\n]/g, ''), l.title]),
    );
/** The panel tells what two changes of Ben's answer do to the shots, and fits these in one step. */
async function fitsShots(page: Page): Promise<void> {
  const rows = page.getByTestId('scene-rewritten').locator('li');
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0)).toContainText('Other words');
  await expect(rows.nth(0).locator('del')).toHaveText('Not yet.');
  await expect(rows.nth(1)).toContainText('New');
  await expect(rows.nth(1)).toContainText('How long?');
  await page.getByTestId('rewritten-look').click();
  await expect(rows.nth(1).locator('small')).not.toHaveText('', { timeout: 60_000 });
  expect(await overflow(page)).toBe(0);
  const shots = page.getByTestId('scene-shot');
  const before = await shots.allTextContents();
  await page.getByTestId('rewritten-fit').click();
  await expect(rows).toHaveCount(0, { timeout: 90_000 });
  await expect(page.getByTestId('rewritten-fit')).toHaveCount(0);
  expect((await shots.count()) >= before.length).toBe(true);
  const after = await shots.allTextContents();
  // all of it is one step, there and back
  expect(await run(page, 'ed.undo', {})).toBe(true);
  await expect(rows).toHaveCount(2);
  await expect.poll(() => shots.allTextContents()).toEqual(before);
  expect(await run(page, 'ed.redo', {})).toBe(true);
  await expect(rows).toHaveCount(0);
  await expect.poll(() => shots.allTextContents()).toEqual(after);
}

test.describe('on a wide screen', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('a line is written anew, marked in the margin, and the shots fitted to it', async ({ page }) => {
    await newProject(page);
    expect(await run(page, 'film.script_set', { text: SCRIPT })).toBe(true);
    expect(await run(page, 'film.shots_from_script', {})).toBe(true);
    await page.getByTestId('workspace-story').click();
    await expect(page.getByTestId('script-scene')).toHaveCount(1);
    expect(await marked(page)).toEqual([]);

    await page.getByTestId('script-page').getByText('Not yet.').click();
    await page.keyboard.press('End');
    await page.keyboard.type(' Wait for the wind.');
    await page.keyboard.press('Enter');
    await page.keyboard.press('Tab');
    await page.keyboard.type('anna');
    await page.keyboard.press('Escape');
    await page.keyboard.press('Enter');
    await page.keyboard.type('How long?');
    await expect
      .poll(() => marked(page))
      .toEqual([
        ['Not yet. Wait for the wind.', 'The shots have “Not yet.”'],
        ['How long?', 'No shot has this yet'],
      ]);
    await expect(page.getByTestId('script-rewritten')).toBeVisible();
    await fitsShots(page);
    await expect.poll(() => marked(page)).toEqual([]);
    await expect(page.getByTestId('script-rewritten')).toHaveCount(0);
  });

  test('a line is directed on the page, acted, and another take of it used', async ({ page }) => {
    await newProject(page);
    expect(await run(page, 'film.script_set', { text: SCRIPT })).toBe(true);
    for (const [kind, name] of [
      ['child', 'Anna'],
      ['man', 'Ben'],
    ])
      expect(await run(page, 'desk.actor_add', { kind, name })).toBe(true);
    expect(await run(page, 'film.shots_from_script', {})).toBe(true);
    await page.getByTestId('workspace-story').click();
    await directsLine(page);
  });

  test('a script is typed, becomes cards, and a card gets a drawing', async ({ page }) => {
    await newProject(page);
    await page.getByTestId('workspace-story').click();
    const script = page.getByTestId('script-page');
    await script.click();
    await page.keyboard.type('ext. hill - day');
    await page.keyboard.press('Escape');
    await page.keyboard.press('Enter');
    await page.keyboard.type('Wind. ANNA, 8, holds a kite.');
    await page.keyboard.press('Enter');
    // an empty line becomes a name with Tab
    await page.keyboard.press('Tab');
    await page.keyboard.type('anna');
    await page.keyboard.press('Escape');
    await page.keyboard.press('Enter');
    await page.keyboard.type('Now!');
    await expect
      .poll(() => written(page))
      .toEqual(['EXT. HILL - DAY', '', 'Wind. ANNA, 8, holds a kite.', '', 'ANNA', 'Now!']);
    await expect(page.getByTestId('script-kind')).toHaveValue('DIALOGUE');
    await expect(page.getByTestId('script-scene')).toHaveCount(1);

    // the panel beside it knows who speaks
    await page.getByTestId('cast-all').click();
    await expect(page.getByTestId('role-anna')).toBeVisible();

    await page.getByTestId('main-tab-boards').click();
    await page.getByTestId('boards-plan').click();
    const cards = page.getByTestId('board');
    await expect.poll(() => cards.count()).toBeGreaterThan(1);
    const n = await cards.count();
    // each comes with a sketch of who is in it
    const first = page.getByTestId('board-open').first();
    await expect(first.locator('canvas')).toBeVisible();
    const seen = () =>
      first.locator('canvas').evaluate((c) => (c as HTMLCanvasElement).toDataURL('image/png').length);
    const sketch = await seen();
    await first.click();
    const b = (await page.getByTestId('board-canvas').boundingBox())!;
    await page.mouse.move(b.x + b.width * 0.2, b.y + b.height * 0.7);
    await page.mouse.down();
    await page.mouse.move(b.x + b.width * 0.5, b.y + b.height * 0.2, { steps: 8 });
    await page.mouse.move(b.x + b.width * 0.8, b.y + b.height * 0.7, { steps: 8 });
    await page.mouse.up();
    await page.getByTestId('board-save').click();
    await expect(page.getByTestId('board-draw')).toHaveCount(0);
    // the card shows the drawing, and it is one step
    await expect.poll(seen).not.toBe(sketch);
    await run(page, 'ed.undo', {});
    await expect.poll(seen).toBe(sketch);
    await expect(cards).toHaveCount(n);
    expect(await overflow(page)).toBe(0);
  });

  test('the mix is set, a note drawn, and a check jumps to its place', async ({ page }) => {
    await newProject(page);
    for (const [name, a, b] of [
      ['A', 1, 48],
      ['B', 49, 96],
    ] as const)
      expect(await run(page, 'desk.shot_add', { name, frame_start: a, frame_end: b })).toBe(true);
    expect(await run(page, 'sound.place', { generator: 'sfx.bell', frame: 10 })).toBe(true);
    await page.getByTestId('workspace-edit').click();

    await page.getByTestId('bottom-tab-mixer').click();
    await page.getByTestId('mixer-fader-effects').fill('-12');
    await expect(page.getByTestId('mixer')).toContainText('12.0 dB');
    await page.getByTestId('mixer-dialogue-solo').click();
    await expect(page.getByTestId('mixer-dialogue-solo')).toHaveAttribute('aria-pressed', 'true');
    await page.getByTestId('mixer-dialogue-solo').click();

    await page.getByTestId('bottom-tab-edit').click();
    await page.getByTestId('right-tab-review').click();
    await page.getByTestId('note-draw').click();
    const b = (await page.getByTestId('note-canvas').boundingBox())!;
    await page.mouse.move(b.x + b.width * 0.3, b.y + b.height * 0.3);
    await page.mouse.down();
    await page.mouse.move(b.x + b.width * 0.6, b.y + b.height * 0.6, { steps: 6 });
    await page.mouse.up();
    await page.getByTestId('note-text').fill('She should look up here');
    await page.getByTestId('note-send').click();
    const note = page.getByTestId('note');
    await expect(note).toHaveCount(1);
    await expect(page.getByTestId('note-lines')).toBeVisible();
    // somebody does it and says so; now it waits for a look
    await page.getByTestId('note-go').click();
    await page.getByTestId('note-answer').fill('She looks up at the kite');
    await page.getByTestId('note-done').click();
    await expect(note).toHaveAttribute('data-state', 'DONE');
    await expect(page.getByTestId('note-said')).toContainText('She looks up at the kite');
    await page.getByTestId('notes-shown').selectOption({ label: 'Done, to look at (1)' });
    await expect(note).toHaveCount(1);

    await page
      .getByTestId('review-tab')
      .getByRole('button', { name: /Checks/ })
      .click();
    await page.getByTestId('film-check').click();
    const found = page.getByTestId('finding');
    await expect.poll(() => found.count(), { timeout: 60_000 }).toBeGreaterThan(0);
    const clock = page.getByTestId('edit-clock');
    await page.keyboard.press('Home');
    const go = found.locator('[data-testid=finding-go]', { hasText: '00:00:00:10' }).first();
    await go.click();
    await expect(clock).toHaveAttribute('data-frame', '10');
    await acceptFirst(page);

    await page.getByTestId('main-tab-overview').click();
    await expect(page.getByTestId('overview-shot')).toHaveCount(2);
    await page.getByTestId('overview-shot').first().click();
    await expect(clock).toHaveAttribute('data-frame', '0');
  });

  test('the checks find a statue, go there and mend it', async ({ page }) => {
    test.setTimeout(240_000);
    await newProject(page);
    await page.getByTestId('workspace-edit').click();
    await mendsStatue(page, 'right-tab-review');
  });

  test('a finished film is watched, published, and made in the browser', async ({ page }) => {
    test.setTimeout(300_000);
    await newProject(page);
    expect(await run(page, 'desk.shot_add', { name: 'A', frame_start: 1, frame_end: 12 })).toBe(true);
    expect(await run(page, 'sound.place', { generator: 'sfx.bell', frame: 2 })).toBe(true);
    await page.getByTestId('workspace-deliver').click();
    await page.getByTestId('film-export-preset-look').click();
    await page.getByTestId('film-export-start').click();
    await expect(page.getByTestId('film-export-job')).toHaveAttribute('data-status', 'done', {
      timeout: 200_000,
    });
    await page.getByTestId('main-tab-films').click();
    await expect(page.getByTestId('films-card')).toHaveCount(1);
    await page.getByTestId('films-publish').click();
    await page.getByTestId('films-name').fill('Trailer');
    await page.getByTestId('films-send').click();
    await expect(page.getByTestId('films')).toContainText('Trailer');
    await expect(page.getByTestId('films-take-back')).toBeVisible();

    await page.getByTestId('film-export-here').click();
    const here = page.getByTestId('local-film');
    await expect(here).toHaveAttribute('data-status', 'done', { timeout: 200_000 });
    const video = here.getByTestId('local-film-video');
    await expect
      .poll(() => video.evaluate((v: HTMLVideoElement) => (v.readyState > 0 ? v.duration : 0)))
      .toBeCloseTo(0.5, 1);
    const [file] = await Promise.all([
      page.waitForEvent('download'),
      here.getByTestId('local-film-file').first().click(),
    ]);
    expect(file.suggestedFilename()).toMatch(/\.(mp4|webm)$/);
  });
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test('the script is read, the film played, and a note written', async ({ page }) => {
    await page.goto(`${PLAIN}/`);
    await page.getByTestId('new-project').click();
    await expect(page.getByTestId('viewport')).toBeVisible();
    expect(await run(page, 'film.script_set', { text: SCRIPT })).toBe(true);
    expect(await run(page, 'film.shots_from_script', {})).toBe(true);
    await page.getByTestId('workspace-select').selectOption('Story');
    // (making shots gives the scene its number)
    await expect.poll(() => written(page)).toEqual(SCRIPT.replace('DAY', 'DAY #1#').split('\n'));
    expect(await overflow(page)).toBe(0);
    await page.getByTestId('main-tab-boards').tap();
    await expect(page.getByTestId('board').first()).toBeVisible();
    expect(await overflow(page)).toBe(0);

    await page.getByTestId('workspace-select').selectOption('Edit');
    const clock = page.getByTestId('edit-clock');
    await page.getByTestId('film-play').tap();
    await expect
      .poll(async () => Number(await clock.getAttribute('data-frame')), { timeout: 20_000 })
      .toBeGreaterThan(5);
    await page.getByTestId('film-play').tap();
    await page.getByTestId('bottom-tab-review').click();
    await page.getByTestId('note-text').fill('Longer');
    await page.getByTestId('note-for').fill('edit');
    await page.getByTestId('note-send').tap();
    await expect(page.getByTestId('note')).toContainText('for edit');
    await page.getByTestId('note-go').tap();
    await page.getByTestId('note-answer').fill('By how much?');
    await page.getByTestId('note-say').tap();
    await expect(page.getByTestId('note-said')).toContainText('By how much?');
    expect(await overflow(page)).toBe(0);

    await page.getByTestId('review-tab-CHECKS').tap();
    await page.getByTestId('film-check').tap();
    await expect.poll(() => page.getByTestId('finding').count(), { timeout: 60_000 }).toBeGreaterThan(0);
    await acceptFirst(page);
  });

  test('a line is directed on the page, acted, and another take of it used', async ({ page }) => {
    await page.goto(`${PLAIN}/`);
    await page.getByTestId('new-project').click();
    await expect(page.getByTestId('viewport')).toBeVisible();
    expect(await run(page, 'film.script_set', { text: SCRIPT })).toBe(true);
    expect(await run(page, 'desk.actor_add', { kind: 'man', name: 'Ben' })).toBe(true);
    expect(await run(page, 'film.shots_from_script', {})).toBe(true);
    await page.getByTestId('workspace-select').selectOption('Story');
    await directsLine(page);
  });

  test('a scene that was rewritten is marked, and its shots fitted', async ({ page }) => {
    await page.goto(`${PLAIN}/`);
    await page.getByTestId('new-project').click();
    await expect(page.getByTestId('viewport')).toBeVisible();
    expect(await run(page, 'film.script_set', { text: SCRIPT })).toBe(true);
    expect(await run(page, 'film.shots_from_script', {})).toBe(true);
    const later = SCRIPT.replace('Not yet.', 'Not yet. Wait for the wind.\n\nANNA\nHow long?');
    expect(await run(page, 'film.script_set', { text: later })).toBe(true);
    await page.getByTestId('workspace-select').selectOption('Story');
    await expect.poll(async () => (await marked(page)).length).toBe(2);
    // the marks stand within the page
    const sheet = (await page.getByTestId('script').boundingBox())!;
    const line = (await page.getByTestId('script-page').locator('[data-change]').first().boundingBox())!;
    expect(line.x + line.width + 12).toBeLessThanOrEqual(sheet.x + sheet.width);
    expect(await overflow(page)).toBe(0);
    await page.getByTestId('bottom-tab-scenes').tap();
    await fitsShots(page);
    await expect.poll(() => marked(page)).toEqual([]);
  });

  test('the checks find a statue, go there and mend it', async ({ page }) => {
    test.setTimeout(240_000);
    await page.goto(`${PLAIN}/`);
    await page.getByTestId('new-project').click();
    await expect(page.getByTestId('viewport')).toBeVisible();
    await page.getByTestId('workspace-select').selectOption('Edit');
    await mendsStatue(page, 'bottom-tab-review');
  });
});
