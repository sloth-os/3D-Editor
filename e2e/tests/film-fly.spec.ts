import { expect, test, type Page } from '@playwright/test';
import { docOf, drag, narrow, run, start, type Place } from './hands';

/*
 * Flying through a set (docs/film-interface.md, "Flying through the scene") in a real browser: with the view,
 * and with a camera whose way becomes keys. With keys and a mouse on a wide screen, with two thumbs on a phone.
 */

const ok = async (page: Page, id: string, params: Record<string, unknown> = {}) =>
  expect(await run(page, id, params), id).toBe('ok');

const camera = async (page: Page) => (await docOf(page)).listObjects().find((o) => o.type === 'CAMERA')!;
/** The keys of the camera's place along an axis, as [frame, value]. */
async function keys(page: Page, index: number): Promise<[number, number][]> {
  const doc = await docOf(page);
  const f = doc.listFCurves().find((c) => c.path === 'location' && c.index === index);
  return (f?.keyframes ?? []).map((k) => [k.frame, k.value]);
}

const describeAt = (name: string, use: Parameters<typeof test.use>[0]) =>
  test.describe(name, () => {
    test.use(use);

    test('a camera operator walks through a set and the way becomes keys', async ({ page }) => {
      test.setTimeout(240_000);
      // (while the browser holds the mouse, software drawing takes half a second a picture)
      await page.addInitScript(() => {
        Element.prototype.requestPointerLock = () => Promise.reject(new Error('kept'));
      });
      await start(page);
      // (a take ends with the scene: long enough for a slow machine)
      await ok(page, 'data.set_property', { kind: 'scene', values: { frame_end: 5000 } });
      // a street of posts
      await ok(page, 'object.select_all', { action: 'SELECT' });
      for (const [x, y] of [
        [-2, 2],
        [2, 2],
        [-2, 6],
        [2, 6],
      ])
        await ok(page, 'mesh.primitive_cube_add', { size: 1, location: [x, y, 1], scale: [0.3, 0.3, 2] });
      await ok(page, 'object.transform_set', {
        objects: ['Camera'],
        location: [0, -8, 3],
        rotation_euler: [Math.PI / 2, 0, 0],
      });
      await ok(page, 'view3d.view_camera');

      const layer = page.getByTestId('fly-layer');
      if (narrow(page)) {
        await page.getByTestId('menu-button-view').tap();
        await page.getByRole('menuitem', { name: 'Fly' }).tap();
      } else {
        await page.getByTestId('viewport').hover();
        await page.keyboard.press('Shift+Backquote');
      }
      await expect(layer).toBeVisible({ timeout: 60_000 });
      await expect(page.getByTestId('fly-pace')).toHaveText('3.0 m/s');
      if (narrow(page)) {
        await page.getByTestId('fly-ground').tap();
        await page.getByTestId('fly-slower').tap();
        await page.getByTestId('fly-record').tap();
      } else {
        await page.keyboard.press('g');
        await page.mouse.wheel(0, 100);
        await expect(page.getByTestId('fly-pace')).toHaveText('2.5 m/s');
        await page.keyboard.press('r');
      }
      const take = page.getByTestId('take-layer');
      await expect(take).toHaveAttribute('data-phase', 'RUN');
      const box = (await take.boundingBox())!;
      if (narrow(page)) {
        // one thumb walks, the other looks aside
        const y = box.y + box.height * 0.6;
        const cdp = await page.context().newCDPSession(page);
        const send = (type: 'touchStart' | 'touchMove' | 'touchEnd', at: Place[]) =>
          cdp.send('Input.dispatchTouchEvent', {
            type,
            touchPoints: at.map(([px, py], id) => ({ x: px, y: py, id })),
          });
        await send('touchStart', [[box.x + 80, y]]);
        await send('touchMove', [[box.x + 80, y - 60]]);
        await send('touchStart', [
          [box.x + 80, y - 60],
          [box.x + 300, y],
        ]);
        await send('touchMove', [
          [box.x + 80, y - 60],
          [box.x + 270, y],
        ]);
        await page.waitForTimeout(3000);
        await send('touchEnd', []);
        // what a thumb meets at the button is the button
        const met = await page.getByTestId('take-done').evaluate((b) => {
          const r = b.getBoundingClientRect();
          return document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) === b;
        });
        expect(met).toBe(true);
        await page.getByTestId('take-done').tap();
      } else {
        await page.keyboard.down('w');
        await drag(page, [
          [box.x + box.width / 2, box.y + 80],
          [box.x + box.width / 2 - 60, box.y + 80],
        ]);
        await page.waitForTimeout(3000);
        await page.keyboard.up('w');
        await page.keyboard.press('Enter');
      }
      await expect(take).toHaveCount(0);

      const [y, z] = [await keys(page, 1), await keys(page, 2)];
      expect(y.length).toBeGreaterThan(1);
      expect(y[y.length - 1][0]).toBeGreaterThan(24);
      expect(y[y.length - 1][1] - y[0][1]).toBeGreaterThan(1.5);
      // down to the ground, the eyes 1.65 m over it
      expect(z[z.length - 1][1]).toBeCloseTo(1.65, 1);
      await ok(page, 'ed.undo');
      expect(await keys(page, 1)).toEqual([]);

      // Escape: back where one was
      if (!narrow(page)) {
        const before = (await camera(page)).location;
        await page.getByTestId('viewport').hover();
        await page.keyboard.press('Shift+Backquote');
        await expect(layer).toBeVisible();
        await page.keyboard.down('d');
        await page.waitForTimeout(500);
        await page.keyboard.up('d');
        await page.keyboard.press('Escape');
        await expect(layer).toHaveCount(0);
        expect((await camera(page)).location).toEqual(before);
      }
    });
  });

describeAt('on a wide screen', { viewport: { width: 1280, height: 800 } });
describeAt('on a phone', { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
