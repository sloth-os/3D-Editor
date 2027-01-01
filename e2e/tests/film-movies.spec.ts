import { expect, test, type Page } from '@playwright/test';
import { encodePNG, filmTimeline } from '@3d-editor/core';
import { docOf, narrow, run } from './hands';
import { newProject } from './helpers';

/*
 * Numbered pictures come into a film (docs/film-interface.md, "Moving pictures"): as a clip over the shots, and as the
 * finished pictures of a shot, which say when the shot was changed since; on a wide screen and on a phone.
 */

const COLOUR = [30, 170, 220];

/** Twelve pictures of one colour that gets brighter, as a program that paints frames writes them. */
const pictures = (name: string) =>
  Array.from({ length: 12 }, (_, n) => {
    const data = new Uint8ClampedArray(160 * 90 * 4);
    for (let i = 0; i < data.length; i += 4) data.set([COLOUR[0] + n * 8, COLOUR[1], COLOUR[2], 255], i);
    return {
      name: `${name}.${1001 + n}.png`,
      mimeType: 'image/png',
      buffer: Buffer.from(encodePNG({ width: 160, height: 90, data })),
    };
  });

/** The colour in the middle of the film's picture, as the page paints it over the viewport. */
const middle = (page: Page) =>
  page.getByTestId('film-view').evaluate((el) => {
    for (const c of [...el.querySelectorAll('canvas')].reverse()) {
      if (c.hidden || !c.width) continue;
      const d = c.getContext('2d')?.getImageData(c.width >> 1, c.height >> 1, 1, 1).data;
      if (d && d[3] > 250) return [d[0], d[1], d[2]];
    }
    return null;
  });
const near = (c: number[] | null, at: number[]) => !!c && c.every((v, i) => Math.abs(v - at[i]) < 8);

async function start(page: Page, size: { width: number; height: number }) {
  // (made on a wide screen: what it starts with is looked up in the outliner)
  await page.setViewportSize({ width: 1280, height: 860 });
  await newProject(page);
  await page.setViewportSize(size);
  await run(page, 'desk.shot_add', { name: '1-010', frame_start: 1, frame_end: 24 });
  await run(page, 'desk.shot_add', { name: '1-020', frame_start: 25, frame_end: 48 });
  if (narrow(page)) await page.getByTestId('workspace-select').selectOption('Edit');
  else await page.getByTestId('workspace-edit').click();
  await expect(page.getByTestId('edit-canvas')).toBeVisible();
}

for (const size of [
  { width: 1280, height: 860 },
  { width: 390, height: 844 },
])
  test.describe(`${size.width} pixels wide`, () => {
    test.use({ viewport: size });

    test('numbered pictures become a clip, and the finished picture of a shot', async ({ page }) => {
      await start(page, size);
      // from the menu of the edit timeline, at the playhead
      await page.getByTestId('edit-add').click();
      const item = page.getByTestId('menu-moving-picture');
      if (narrow(page)) await item.click();
      else await item.hover();
      const chooser = page.waitForEvent('filechooser');
      await page.getByTestId('menu-from-a-file-').click();
      await (await chooser).setFiles(pictures('comp'));
      const window = page.getByTestId('movies-window');
      await expect(window.getByTestId('movies-about')).toHaveText('comp: 12, from 1001');
      const box = (await window.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(size.width);
      await window.getByTestId('movies-start').click();
      await expect(window).toBeHidden({ timeout: 30_000 });
      let doc = await docOf(page);
      expect(doc.listMovies().map((m) => [m.name, m.frames, m.width])).toEqual([['comp', 12, 160]]);
      expect(doc.listStrips().map((s) => [s.type, s.frame_start, s.frame_length])).toEqual([['CLIP', 0, 12]]);
      await expect.poll(async () => near(await middle(page), COLOUR), { timeout: 30_000 }).toBe(true);

      // the same pictures, named after a shot, stand in its place
      await run(page, 'film.strip_remove', { strip: 'comp' });
      const more = page.waitForEvent('filechooser');
      await page.getByTestId('edit-add').click();
      if (narrow(page)) await page.getByTestId('menu-moving-picture').click();
      else await page.getByTestId('menu-moving-picture').hover();
      await page.getByTestId('menu-from-a-file-').click();
      await (await more).setFiles(pictures('1-010'));
      await window.getByText('Finished shots').click();
      await window.getByTestId('movies-start').click();
      await expect(window).toBeHidden({ timeout: 30_000 });
      doc = await docOf(page);
      const shot = filmTimeline(doc).shots[0];
      expect(shot.film.plate?.movie).toBeTruthy();
      await expect.poll(async () => near(await middle(page), COLOUR), { timeout: 30_000 }).toBe(true);

      // changed since: the panel says it, and gives the drawn shot back
      await run(page, 'object.transform_set', {
        objects: [shot.shot.camera!],
        location: [5, -6, 4],
      });
      const canvas = (await page.getByTestId('edit-canvas').boundingBox())!;
      await page.mouse.click(canvas.x + canvas.width * 0.25, canvas.y + 29 + 30);
      if (narrow(page)) await page.getByTestId('bottom-tab-clip').click();
      await expect(page.getByTestId('plate-stale')).toContainText('changed: ');
      await page.getByTestId('plate-back').click();
      await expect.poll(async () => filmTimeline(await docOf(page)).shots[0].film.plate ?? null).toBeNull();
      await expect.poll(async () => near(await middle(page), COLOUR)).toBe(false);
    });
  });
