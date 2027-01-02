import { expect, test, type Page } from '@playwright/test';
import { PLAIN, changedFraction, newProject, viewportShot } from './helpers';

/*
 * What people wear (docs/film-interface.md, "What they wear" and "Outfits") in a real browser, on a wide screen and on
 * a phone: a scene is dressed as its script tells it and from one of its shots on by hand, the pictures of the film
 * show it, and an outfit is made and changed in the Creator.
 */

interface Editor {
  run(id: string, p: unknown, by: string): { ok: boolean; result?: unknown };
}
const run = (page: Page, id: string, params: Record<string, unknown> = {}) =>
  page.evaluate(
    ([op, p]) => (window as unknown as { __editor: Editor }).__editor.run(op as string, p, 'ui').ok,
    [id, params] as const,
  );
const narrow = (page: Page) => page.viewportSize()!.width <= 760;
async function open(page: Page, workspace: string, panel: string): Promise<void> {
  if (narrow(page)) await page.getByTestId('workspace-select').selectOption(workspace);
  else await page.getByTestId(`workspace-${workspace.toLowerCase()}`).click();
  await page.getByTestId(narrow(page) ? `bottom-tab-${panel}` : `right-tab-${panel}`).click();
}
/** Takes a row of a list, or types words of one's own. */
async function choose(page: Page, id: string, what: string, typed = false): Promise<void> {
  await page.getByTestId(id).click();
  const list = page.getByTestId(`${id}-list`);
  if (typed) {
    await list.locator('input').fill(what);
    await list.locator('input').press('Enter');
  } else await list.getByRole('option', { name: what }).first().click();
  await expect(list).toHaveCount(0);
}
/** Nothing sticks out of the page, and nothing in the panel out of the panel. */
async function fits(page: Page, panel: string): Promise<void> {
  const wide = await page.getByTestId(panel).evaluate((el) => {
    const right = el.getBoundingClientRect().right + 1;
    const out = [...el.querySelectorAll('button, select, input, canvas, li')]
      .filter((x) => x.getBoundingClientRect().width > 0 && x.getBoundingClientRect().right > right)
      .map((x) => x.outerHTML.slice(0, 80));
    return { page: document.documentElement.scrollWidth - innerWidth, out };
  });
  expect(wide).toEqual({ page: 0, out: [] });
}

const SCRIPT = `INT. BEDROOM - NIGHT

MILA (8), in striped pyjamas, yawns.

MILA
Is it snowing?

Mila puts on her red coat.

Mila walks to the door. She opens it.

MILA
It is!
`;

for (const [title, viewport] of [
  ['on a wide screen', { width: 1440, height: 900 }],
  ['on a phone', { width: 390, height: 844 }],
] as const)
  test.describe(title, () => {
    test.use({ viewport, hasTouch: viewport.width < 760 });

    test('a scene is dressed as its script tells it, and the film shows it', async ({ page }) => {
      test.setTimeout(300_000);
      await newProject(page, PLAIN, { empty: true });
      expect(await run(page, 'object.light_add', { type: 'SUN', rotation: [0.9, 0, 0.4] })).toBe(true);
      expect(await run(page, 'film.script_set', { text: SCRIPT })).toBe(true);
      expect(await run(page, 'film.script_breakdown', { apply: true })).toBe(true);
      const mila = {
        name: 'Mila',
        kind: 'child',
        detail: 0,
        clothes: [
          { item: 'tshirt', color: '#2f9a4a' },
          { item: 'shorts', color: '#3a3a3a' },
        ],
      };
      expect(await run(page, 'character.create', mila)).toBe(true);
      expect(await run(page, 'film.shots_from_script', {})).toBe(true);
      await open(page, 'Story', 'scenes');
      const row = page.getByTestId('costume-mila');
      await row.scrollIntoViewIfNeeded();
      await expect(page.getByTestId('costume-scene')).toHaveText('Usual clothes');
      const told = page.getByTestId('costume-told');
      await expect(told).toHaveCount(2);
      await expect(told.first()).toContainText('in striped pyjamas');
      await fits(page, 'scene-panel');

      // the second shot shows her, in her usual clothes until somebody puts the others on
      await page.getByTestId('scene-shot').nth(1).click();
      await page.waitForTimeout(600);
      const usual = await viewportShot(page);
      await told.first().getByRole('button', { name: 'Put on' }).click();
      await expect(page.getByTestId('costume-scene')).toHaveText('striped pyjamas', { timeout: 60_000 });
      await expect
        .poll(async () => changedFraction(usual, await viewportShot(page)), { timeout: 30_000 })
        .toBeGreaterThan(0.01);
      const pyjamas = await viewportShot(page);

      // the coat comes with the shot after the one in which she puts it on
      await expect(told).toHaveCount(1);
      await told.getByRole('button', { name: 'Put on' }).click();
      const later = page.getByTestId('costume-shots');
      await expect(later).toContainText('1-040 to 1-050', { timeout: 60_000 });
      await expect(told).toHaveCount(0);
      expect(changedFraction(pyjamas, await viewportShot(page))).toBeLessThan(0.005);

      // by hand, from another shot on, in words
      await page.getByTestId('costume-from').click();
      await expect(page.getByTestId('costume-new-from')).toBeVisible();
      await choose(page, 'costume-new-wears', 'a yellow raincoat', true);
      await expect(later).toHaveCount(2, { timeout: 60_000 });
      await expect(later.first()).toContainText('1-020 to 1-030');
      await expect
        .poll(async () => changedFraction(pyjamas, await viewportShot(page)), { timeout: 30_000 })
        .toBeGreaterThan(0.01);
      await fits(page, 'scene-panel');
      await row.screenshot({ path: `test-results/costumes-${viewport.width}.png` });
      // the cross has her as in the rest of the scene
      await page.getByTestId('costume-shots-remove').first().click();
      await expect(later).toHaveCount(1);
      await expect
        .poll(async () => changedFraction(pyjamas, await viewportShot(page)), { timeout: 30_000 })
        .toBeLessThan(0.005);
    });

    test('an outfit is made from words in the Creator, changed and put on', async ({ page }) => {
      test.setTimeout(300_000);
      await newProject(page, PLAIN, { empty: true });
      await open(page, 'Character', 'creator');
      await choose(page, 'creator-outfit-add', 'Pyjamas');
      await expect(page.getByTestId('creator-outfit')).toHaveValue('pyjamas');
      const preview = page.getByTestId('creator-preview');
      await expect(preview.locator('.studio-view.drawn').first()).toBeVisible({ timeout: 90_000 });
      await fits(page, 'creator-panel');
      const name = page.getByTestId('creator-outfit-name');
      await name.fill('Night');
      await name.press('Enter');
      await expect(page.getByTestId('creator-outfit')).toHaveValue('Night');
      await page.getByTestId('creator-create').click();
      await expect(page.getByTestId('creator-panel')).toContainText('Change Mila', { timeout: 60_000 });
      await expect(page.getByTestId('creator-outfit')).toHaveValue('usual');
      if (!narrow(page)) {
        // (she is small in the whole view)
        await run(page, 'view3d.view_selected', {});
        await expect(async () => {
          const at = await viewportShot(page);
          await page.waitForTimeout(400);
          expect(changedFraction(at, await viewportShot(page))).toBe(0);
        }).toPass({ timeout: 30_000 });
        const before = await viewportShot(page);
        await page.getByTestId('creator-outfit').selectOption('Night');
        await page.getByTestId('creator-outfit-show').click();
        await expect(page.getByTestId('creator-outfit-show')).toHaveText('Has it on');
        await expect
          .poll(async () => changedFraction(before, await viewportShot(page)), { timeout: 30_000 })
          .toBeGreaterThan(0.01);
      }
      await page
        .getByTestId('creator-panel')
        .screenshot({ path: `test-results/creator-${viewport.width}.png` });
    });
  });
