import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import { PLAIN, fieldNumber, menuPath } from './helpers';

/*
 * The library by hand (docs/library.md), on a wide screen and on a phone: a character of one project is kept,
 * brought into another, given a walk, changed in the library and brought up to date; things are appended from
 * another project; a project is saved as a file, opened again, and read for things.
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

/** A new empty project of this name on the server, opened. */
async function project(page: Page, name: string): Promise<string> {
  const made = await page.request.post(`${PLAIN}/api/projects`, { data: { name, empty: true } });
  const { id } = (await made.json()) as { id: string };
  await open(page, id);
  return id;
}
async function open(page: Page, id: string): Promise<void> {
  await page.goto(`${PLAIN}/?project=${id}`);
  await expect(page.getByTestId('viewport')).toBeVisible();
}

const names = async (page: Page) =>
  (await run<{ things: { name: string }[] }>(page, 'library.things')).things.map((t) => t.name);
const has = (page: Page, name: string) => expect.poll(() => names(page), { timeout: 40_000 }).toContain(name);
const height = async (page: Page, character: string) =>
  (await run<{ spec: { height: number } }>(page, 'character.describe', { character })).spec.height;

/** Everything of the window lies on the screen. */
async function fits(page: Page, testId: string): Promise<void> {
  const box = (await page.getByTestId(testId).boundingBox())!;
  const { width, height } = page.viewportSize()!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(width);
  expect(box.y + box.height).toBeLessThanOrEqual(height);
}

/** Opens My library: a tab below the viewport. */
async function myLibrary(page: Page): Promise<void> {
  await page.getByTestId('bottom-tab-assets').click();
  await page.getByTestId('asset-view-library').click();
  await expect(page.getByTestId('library-browser')).toBeVisible();
}

const SIZES = {
  'on a wide screen': { width: 1400, height: 860 },
  'on a phone': { width: 390, height: 844 },
};

for (const [where, size] of Object.entries(SIZES))
  test.describe(`the library ${where}`, () => {
    test.use({ viewport: size });
    const wide = size.width > 760;
    const tag = wide ? 'wide' : 'phone';
    const who = `Mila ${tag}`;

    test('keeps a character, brings her into another film, and brings her up to date there', async ({
      page,
    }) => {
      test.setTimeout(240_000);
      // the film she is from
      const village = await project(page, `Village ${tag}`);
      await run(page, 'character.create', { name: who, preset: 'ben', height: 1.5, detail: 0 });
      await run(page, 'object.select', { objects: [who] });
      if (wide) await menuPath(page, ['Object', 'Save to Library']);
      else await run(page, 'library.save_dialog');
      await expect(page.getByTestId('library-save-name')).toHaveValue(who);
      await page.getByTestId('library-save-tags').fill('village, people');
      await fits(page, 'library-save');
      await snap(page, `library-save-${tag}`);
      await page.getByTestId('library-save-run').click();
      await expect(page.getByTestId('library-saved').locator('img')).toBeVisible({ timeout: 60_000 });
      await fits(page, 'library-saved');
      await snap(page, `library-saved-${tag}`);
      await page.getByTestId('library-saved-close').click();

      // another film: she is put into it, by hand where there is a mouse, and taken away with one undo
      const harbour = await project(page, `Harbour ${tag}`);
      await myLibrary(page);
      const card = page.getByTestId(`library-card-${who}`);
      await card.scrollIntoViewIfNeeded();
      await expect(card.locator('img')).toBeVisible();
      await snap(page, `library-shelf-${tag}`);
      if (wide) {
        const box = (await page.getByTestId('viewport').boundingBox())!;
        await card.dragTo(page.getByTestId('viewport'), {
          targetPosition: { x: box.width * 0.3, y: box.height * 0.75 },
        });
        await has(page, who);
        await page.getByTestId('prop-tab-object').click();
        const at = Math.hypot(await fieldNumber(page, 'loc-0'), await fieldNumber(page, 'loc-1'));
        expect(at).toBeGreaterThan(0.5);
        await page.getByTestId('viewport').hover();
        await page.keyboard.press('Control+z');
        await expect.poll(() => names(page)).not.toContain(who);
      }
      await page.getByTestId(`library-add-${who}`).click();
      await has(page, who);
      await snap(page, `library-added-${tag}`);
      // here she walks
      await run(page, 'desk.actor_move', { actor: who, points: [[3, 0, 0]], frame_start: 1, frame_end: 60 });
      expect(await height(page, who)).toBe(1.5);
      await page.waitForTimeout(1000); // (the browser's copy and the server's are written)

      // where she is from she grows, and is kept again in place of what was kept
      await open(page, village);
      await has(page, who);
      await run(page, 'character.update', { character: who, height: 1.8 });
      await run(page, 'object.select', { objects: [who] });
      await run(page, 'library.save_dialog');
      await expect(page.getByTestId('library-save-replace')).toBeVisible();
      await expect(page.getByTestId('library-save-run')).toBeDisabled();
      await page.getByTestId('library-save-replace').click();
      await snap(page, `library-replace-${tag}`);
      await page.getByTestId('library-save-run').click();
      await expect(page.getByTestId('library-saved')).toBeVisible({ timeout: 60_000 });

      // the other film says so and takes the later one: she is taller and walks as before
      await open(page, harbour);
      await has(page, who);
      await run(page, 'object.select', { objects: [who] });
      if (!wide) await page.getByTestId('bottom-tab-properties').click();
      await page.getByTestId('prop-tab-object').click();
      await expect(page.getByTestId('object-library')).toContainText(`Village ${tag}`);
      await page.getByTestId('object-library-update').scrollIntoViewIfNeeded();
      await snap(page, `library-origin-${tag}`);
      await page.getByTestId('object-library-update').click();
      await expect(page.getByTestId('object-library')).toContainText('up to date', { timeout: 40_000 });
      expect(await height(page, who)).toBe(1.8);
      await run(page, 'scene.frame_set', { frame: 60 });
      await expect.poll(() => fieldNumber(page, 'loc-0')).toBeCloseTo(3, 1);
      await snap(page, `library-updated-${tag}`);
    });

    test('appends from another project and from a saved file, and opens the file as a project', async ({
      page,
    }) => {
      test.setTimeout(180_000);
      const shed = `Shed ${tag}`;
      await project(page, shed);
      await run(page, 'mesh.primitive_cube_add', { name: 'Chest', location: [2, 0, 0.5], size: 1 });
      await run(page, 'mesh.primitive_uv_sphere_add', { name: 'Lantern', location: [-1, 0, 2] });
      const saving = page.waitForEvent('download');
      if (wide) await menuPath(page, ['File', 'Save a Copy']);
      else await run(page, 'wm.save_copy');
      const file = await saving;
      expect(file.suggestedFilename()).toBe(`${shed}.3dproject`);
      const path = (await file.path())!;
      await page.waitForTimeout(1000);

      await project(page, `Yard ${tag}`);
      if (wide) await menuPath(page, ['File', 'Append']);
      else await run(page, 'wm.append');
      await page.getByTestId('append-project').selectOption({ label: shed });
      await page.getByTestId('append-thing-Chest').getByRole('checkbox').check();
      await page.getByTestId('append-thing-Lantern').getByRole('checkbox').check();
      await expect(page.getByTestId('append-count')).toHaveText('2 chosen');
      await fits(page, 'library-append');
      await snap(page, `library-append-${tag}`);
      await page.getByTestId('append-run').click();
      await expect(page.getByTestId('library-append')).toHaveCount(0, { timeout: 40_000 });
      expect(await names(page)).toEqual(expect.arrayContaining(['Chest', 'Lantern']));

      // the same out of the file, dropped into the viewport
      const bytes = (await readFile(path)).toString('base64');
      const data = await page.evaluateHandle(
        ([b64, name]) => {
          const dt = new DataTransfer();
          dt.items.add(new File([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], name));
          return dt;
        },
        [bytes, 'shed.3dproject'] as const,
      );
      await page.getByTestId('viewport').dispatchEvent('drop', { dataTransfer: data });
      await expect(page.getByTestId('library-open')).toContainText(`${shed}: a whole project`);
      await fits(page, 'library-open');
      await snap(page, `library-open-${tag}`);
      await page.getByTestId('open-file-take').click();
      await page.getByTestId('append-thing-Chest').getByRole('checkbox').check();
      await page.getByTestId('append-run').click();
      await expect(page.getByTestId('library-append')).toHaveCount(0, { timeout: 40_000 });
      await has(page, 'Chest.001');

      // and the file as a project of its own, from the page one starts on
      await page.goto(`${PLAIN}/`);
      const choosing = page.waitForEvent('filechooser');
      await page.getByTestId('open-project-file').click();
      await (await choosing).setFiles(path);
      await page.getByTestId('open-file-project').click();
      await expect(page.getByTestId('viewport')).toBeVisible({ timeout: 40_000 });
      await has(page, 'Lantern');
    });
  });
