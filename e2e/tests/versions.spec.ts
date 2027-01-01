import { expect, test, type Page } from '@playwright/test';
import { PLAIN, menuPath } from './helpers';

/*
 * File > Versions (docs/storage-and-sync.md "Versions") on a wide screen and on a phone: a film is kept under a
 * name, somebody is deleted and a shot changed, both are seen in the comparison and taken back, all of it is
 * restored, and a version is opened beside the project.
 */

interface Ran {
  ok: boolean;
  error?: string;
  result?: unknown;
}
/** Runs an operator as a panel does. */
async function run<T = unknown>(page: Page, id: string, params: Record<string, unknown> = {}): Promise<T> {
  const r = await page.evaluate(
    ([op, p]) => {
      const { run } = (window as unknown as { __editor: { run(id: unknown, p: unknown, by: string): Ran } })
        .__editor;
      const { ok, error, result } = run(op, p, 'ui');
      return { ok, error, result };
    },
    [id, params] as const,
  );
  expect(r.error ?? null).toBeNull();
  return r.result as T;
}

async function snap(page: Page, name: string): Promise<void> {
  const dir = process.env.E2E_SCREENSHOT_DIR;
  if (dir) await page.screenshot({ path: `${dir}/${name}.png` });
}

const people = async (page: Page) =>
  (await run<{ things: { name: string; kind: string }[] }>(page, 'library.things')).things
    .filter((t) => t.kind === 'CHARACTER')
    .map((t) => t.name);

const SIZES = {
  'on a wide screen': { width: 1400, height: 860 },
  'on a phone': { width: 390, height: 844 },
};

for (const [where, size] of Object.entries(SIZES))
  test.describe(`versions ${where}`, () => {
    test.use({ viewport: size });
    const wide = size.width > 760;
    const tag = wide ? 'wide' : 'phone';

    test('brings back who was deleted, and the film as it was', async ({ page }) => {
      test.setTimeout(240_000);
      const made = await page.request.post(`${PLAIN}/api/projects`, {
        data: { name: `The Gate ${tag}`, empty: true },
      });
      const { id } = (await made.json()) as { id: string };
      await page.goto(`${PLAIN}/?project=${id}`);
      await expect(page.getByTestId('viewport')).toBeVisible();
      await run(page, 'film.script_set', { text: 'INT. KITCHEN - DAY\n\nANA and BEN stand at the table.\n' });
      for (const [name, x] of [
        ['ANA', 0],
        ['BEN', 1.4],
      ])
        await run(page, 'desk.actor_add', { kind: 'woman', name, location: [x, 0, 0] });
      for (const [name, x] of [
        ['1-010', 0.7],
        ['1-020', 1.4],
      ] as const)
        await run(page, 'desk.shot_add', {
          name,
          from_view: { position: [x, -4, 1.5], target: [x, 0, 1.2], lens_mm: 35 },
          solve: false,
        });

      const open = async () => {
        if (wide) await menuPath(page, ['File', 'Versions']);
        else await run(page, 'wm.versions');
        await expect(page.getByTestId('versions-dialog')).toBeVisible();
      };
      await open();
      await page.getByTestId('versions-name').fill('Good one');
      await page.getByTestId('versions-keep').click();
      const good = page.getByTestId('versions-row').filter({ hasText: 'Good one' });
      await expect(good).toBeVisible();
      const box = (await page.getByTestId('versions-dialog').boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(size.width);
      expect(box.y + box.height).toBeLessThanOrEqual(size.height);
      await snap(page, `versions-list-${tag}`);
      await page.keyboard.press('Escape');

      // the accident
      await run(page, 'object.delete', { objects: ['BEN'] });
      await run(page, 'desk.shot_remove', { shots: ['1-020'] });
      expect(await people(page)).toEqual(['ANA']);

      // the server kept it before the shot went too (before the deletion it was as the good one is)
      await open();
      await expect(
        page.locator('[data-testid="versions-row"][data-why="before desk.shot_remove"]'),
      ).toBeVisible();
      await good.click();
      const change = (name: string) => page.locator(`[data-testid="versions-change"][data-name="${name}"]`);
      await expect(change('BEN')).toContainText('no longer in the project', { timeout: 30_000 });
      await expect(change('1-020')).toContainText('no longer in the film');
      await expect(change('1-010')).toContainText('no longer shows BEN');
      await change('1-010').getByTestId('versions-look').click();
      for (const title of ['Then', 'Now'])
        await expect
          .poll(
            () =>
              change('1-010')
                .getByAltText(title)
                .evaluate((i) => (i as HTMLImageElement).naturalWidth),
            { timeout: 60_000 },
          )
          .toBeGreaterThan(100);
      await snap(page, `versions-compare-${tag}`);

      // he comes back alone, then the shot; Ctrl+Z takes the shot away again
      await change('BEN').getByTestId('versions-take').click();
      await expect.poll(() => people(page), { timeout: 30_000 }).toEqual(['ANA', 'BEN']);
      await expect(change('BEN')).toHaveCount(0, { timeout: 30_000 });
      await change('1-020').getByTestId('versions-take').click();
      await expect(page.getByTestId('versions-summary')).toHaveText('The project is as it was then.', {
        timeout: 30_000,
      });
      await snap(page, `versions-back-${tag}`);
      await run(page, 'ed.undo');
      await page.getByTestId('versions-restore').scrollIntoViewIfNeeded();

      // all of it at once, also the script
      await run(page, 'film.script_set', { text: 'INT. NOWHERE - DAY\n' });
      if (!wide) await page.getByTestId('versions-back').click();
      await page.getByTestId('versions-row').last().scrollIntoViewIfNeeded();
      if (wide) await page.getByTestId('versions-stale').getByRole('button').click();
      else await good.click();
      await expect(page.getByTestId('versions-summary')).toContainText('Now: ', { timeout: 30_000 });
      await page.getByTestId('versions-restore').click();
      await expect(page.getByTestId('versions-summary')).toHaveText('The project is as it was then.', {
        timeout: 30_000,
      });
      const shots = await page.request.get(`${PLAIN}/api/projects/${id}/film`);
      expect(JSON.stringify(await shots.json())).toContain('1-020');

      // and beside this project, as one of its own
      await page.getByTestId('versions-open').click();
      await expect
        .poll(() => new URL(page.url()).searchParams.get('project'), { timeout: 30_000 })
        .not.toBe(id);
      await expect(page.getByTestId('versions-dialog')).toHaveCount(0);
      await expect.poll(() => people(page), { timeout: 30_000 }).toEqual(['ANA', 'BEN']);
    });

    test('tries another cut and goes back to the first', async ({ page }) => {
      test.setTimeout(240_000);
      const made = await page.request.post(`${PLAIN}/api/projects`, {
        data: { name: `Two cuts ${tag}`, empty: true },
      });
      const { id } = (await made.json()) as { id: string };
      await page.goto(`${PLAIN}/?project=${id}`);
      await expect(page.getByTestId('viewport')).toBeVisible();
      for (const [name, from] of [
        ['One', 1],
        ['Two', 49],
        ['Three', 97],
      ] as const)
        await run(page, 'desk.shot_add', {
          name,
          from_view: { position: [0, -4, 1.5], target: [0, 0, 1], lens_mm: 35 },
          frame_start: from,
          frame_end: from + 47,
          solve: false,
        });
      if (wide) await page.getByTestId('workspace-edit').click();
      else await page.getByTestId('workspace-select').selectOption('Edit');
      const cuts = page.getByTestId('edit-cuts');
      await expect(cuts).toHaveText('Main');
      page.once('dialog', (d) => void d.accept('Short'));
      await cuts.click();
      await page.getByText('New Cut from This One…').click();
      await expect(cuts).toHaveText('Short');
      await run(page, 'desk.shot_remove', { shots: ['Two'] });
      await expect(page.getByTestId('edit-clock')).toContainText('00:00:04:00');
      await cuts.click();
      await snap(page, `cuts-${tag}`);
      await page.locator('.menu').getByText('Main', { exact: true }).click();
      await expect(cuts).toHaveText('Main');
      await expect(page.getByTestId('edit-clock')).toContainText('00:00:06:00');
      expect(await run(page, 'film.cuts')).toMatchObject({
        present: { name: 'Main', shots: 3 },
        aside: [{ name: 'Short', shots: 2 }],
      });
    });
  });
