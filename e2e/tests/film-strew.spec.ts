import { expect, test, type Page } from '@playwright/test';
import { invert4, transformPoint3, type Vec3 } from '@3d-editor/core';
import { docOf, drag, narrow, run, start, told, type Place } from './hands';
import { viewportDrawn } from './helpers';

/*
 * Things put down by hand (docs/film-interface.md, "Strewing by hand", "The magnet") in a real browser, with a
 * mouse on a wide screen and with fingers on a phone.
 */

const describeAt = (name: string, use: Parameters<typeof test.use>[0]) =>
  test.describe(name, () => {
    test.use(use);

    test('a stroke strews leaves over the ground, and the brush takes them away', async ({ page }, info) => {
      test.setTimeout(300_000);
      await start(page);
      expect(await run(page, 'object.delete', { objects: ['Cube'] })).toBe('ok');
      expect(await run(page, 'set.create', { kind: 'MEADOW', name: 'Meadow', size: 40, density: 0 })).toBe(
        'ok',
      );
      expect(await run(page, 'view3d.view_camera')).toBe('ok');
      await panel(page, 'sets');
      await page.getByTestId('strew-what').selectOption('LEAVES');
      await page.getByTestId('strew-start').click();
      const bar = page.getByTestId('strew-bar');
      await expect(bar).toBeVisible({ timeout: 60_000 });
      await viewportDrawn(page);
      const box = (await page.getByTestId('viewport').boundingBox())!;
      const at = (x: number, y: number): Place => [box.x + box.width * x, box.y + box.height * y];
      // (on a phone the bar of the brush lies over the lower part)
      const high = narrow(page) ? 0.38 : 0.62;
      const way = [0, 0.1, 0.2, 0.3].map((d) => at(0.35 + d, high + d / 8));
      await drag(page, way);
      await expect.poll(() => strewn(page)).toBeGreaterThan(5);
      const first = await strewn(page);
      await drag(
        page,
        way.map(([x, y]) => [x, y + box.height * 0.08] as Place),
      );
      await expect.poll(() => strewn(page)).toBeGreaterThan(first);
      const both = await strewn(page);
      await viewportDrawn(page);
      await info.attach('strewn', { body: await page.screenshot(), contentType: 'image/png' });
      // one stroke, one step
      expect(await run(page, 'ed.undo')).toBe('ok');
      await expect.poll(() => strewn(page)).toBe(first);
      expect(await run(page, 'ed.redo')).toBe('ok');
      await expect.poll(() => strewn(page)).toBe(both);

      if (narrow(page)) {
        await page.getByTestId('strew-erase').click();
        await drag(page, way);
      } else {
        await page.keyboard.down('Control');
        await drag(page, way);
        await page.keyboard.up('Control');
      }
      await expect.poll(() => strewn(page)).toBeLessThan(both);
      // the bar fits, and its tick puts the brush away
      const b = (await bar.boundingBox())!;
      expect(b.x).toBeGreaterThanOrEqual(box.x - 1);
      expect(b.x + b.width).toBeLessThanOrEqual(box.x + box.width + 1);
      await page.getByTestId('strew-done').click();
      await expect(bar).toHaveCount(0);
      // what is left stays when the set is changed
      const left = await strewn(page);
      expect(await run(page, 'set.update', { set: 'Meadow', mist: 0.2 })).toBe('ok');
      expect(await strewn(page)).toBe(left);
    });

    test('the magnet puts a thing down on the one under the pointer, and it goes along', async ({
      page,
    }, info) => {
      test.setTimeout(180_000);
      await start(page);
      expect(
        await run(page, 'mesh.primitive_cube_add', { name: 'Cup', size: 0.5, location: [0, 0, 2.6] }),
      ).toBe('ok');
      expect(await run(page, 'object.select', { objects: ['Cup'] })).toBe('ok');
      expect(await run(page, 'view3d.view_camera')).toBe('ok');
      await page.getByTestId('magnet').click();
      await page.getByTestId('magnet-to').selectOption('SURFACE');
      await page.getByTestId('magnet-parent').click();
      expect(
        await page.getByTestId('magnet-parent').evaluate((b) => b.getBoundingClientRect().right),
      ).toBeLessThanOrEqual(page.viewportSize()!.width);
      await viewportDrawn(page);
      const from = await seenAt(page, [0, 0, 2.6]);
      const to = await seenAt(page, [0.3, 0.2, 1]);
      if (narrow(page)) {
        // the middle of the handle
        await page.getByTestId('tool-move').click();
        await drag(page, [from, [(from[0] + to[0]) / 2, (from[1] + to[1]) / 2], to]);
      } else {
        await page.mouse.move(...from);
        await page.keyboard.press('g');
        await page.mouse.move(...to, { steps: 5 });
        await expect(page.getByTestId('hud')).toContainText('On Cube');
        await page.mouse.click(...to);
      }
      const cup = async () => (await docOf(page)).listObjects().find((o) => o.name === 'Cup')!;
      await expect.poll(async () => (await cup()).parent !== null).toBe(true);
      const world = async () => {
        const doc = await docOf(page);
        return [...doc.worldMatrix((await cup()).id).slice(12, 15)];
      };
      const [x, y, z] = await world();
      expect(Math.hypot(x - 0.3, y - 0.2)).toBeLessThan(0.15);
      expect(z).toBeCloseTo(1.25, 4);
      await info.attach('stands', { body: await page.screenshot(), contentType: 'image/png' });
      expect(await run(page, 'object.transform_set', { objects: ['Cube'], location: [3, 0, 0] })).toBe('ok');
      expect((await world())[0]).toBeCloseTo(x + 3, 4);
    });
  });

/** How many things lie in the strewn layers of the set. */
const strewn = async (page: Page): Promise<number> =>
  (
    await told<{ dressing?: { copies?: number }[] }>(page, 'set.describe', { set: 'Meadow' })
  ).dressing?.reduce((n, l) => n + (l.copies ?? 0), 0) ?? 0;

const panel = (page: Page, id: string) =>
  page.getByTestId(narrow(page) ? `bottom-tab-${id}` : `right-tab-${id}`).click();

/** Where a place of the scene is on the page, seen through the camera of a new project (50 mm). */
async function seenAt(page: Page, at: Vec3): Promise<Place> {
  const doc = await docOf(page);
  const camera = doc.listObjects().find((o) => o.type === 'CAMERA')!;
  const [x, y, z] = transformPoint3(invert4(doc.worldMatrix(camera.id)), at);
  const f = (await page.getByTestId('camera-frame').locator('div').first().boundingBox())!;
  const k = (f.width * 50) / 36 / -z;
  return [f.x + f.width / 2 + x * k, f.y + f.height / 2 - y * k];
}

describeAt('on a wide screen', { viewport: { width: 1440, height: 900 } });
describeAt('on a phone', { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
