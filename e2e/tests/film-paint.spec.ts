import { expect, test, type Page } from '@playwright/test';
import { PLAIN, decodePng, newProject, region, renderStill, viewportDrawn, type RgbaImage } from './helpers';

/*
 * Painting by hand (docs/film-interface.md, "Texture Paint", "UV Editor") in a real browser, with a mouse on
 * a wide screen and with fingers on a phone.
 */

const narrow = (page: Page) => page.viewportSize()!.width <= 760;
const run = (page: Page, id: string, params: Record<string, unknown> = {}) =>
  page.evaluate(
    ([op, p]) => {
      const { run } = (
        window as unknown as {
          __editor: { run(a: unknown, b: unknown, by: string): { ok: boolean; error?: string } };
        }
      ).__editor;
      const r = run(op, p, 'ui');
      return r.ok ? 'ok' : (r.error ?? 'failed');
    },
    [id, params] as const,
  );

/** What an operator that only tells says. */
const told = <T>(page: Page, id: string, params: Record<string, unknown> = {}) =>
  page.evaluate(
    ([op, p]) =>
      (
        window as unknown as { __editor: { run(a: unknown, b: unknown, by: string): { result: unknown } } }
      ).__editor.run(op, p, 'ui').result,
    [id, params] as const,
  ) as Promise<T>;

type Place = [number, number];
/** A mouse, or fingers: `way` starts where they touch. */
async function drag(page: Page, ...ways: Place[][]): Promise<void> {
  if (!narrow(page)) {
    const [way] = ways;
    await page.mouse.move(...way[0]);
    await page.mouse.down();
    for (const p of way.slice(1)) await page.mouse.move(...p, { steps: 4 });
    await page.mouse.up();
    return;
  }
  const cdp = await page.context().newCDPSession(page);
  const send = (type: 'touchStart' | 'touchMove' | 'touchEnd', at: Place[]) =>
    cdp.send('Input.dispatchTouchEvent', { type, touchPoints: at.map(([x, y], id) => ({ x, y, id })) });
  // (one finger after the other, as hands do)
  for (let i = 1; i <= ways.length; i++)
    await send(
      'touchStart',
      ways.slice(0, i).map((w) => w[0]),
    );
  for (let k = 1; k < ways[0].length; k++)
    for (const t of [0.5, 1])
      await send(
        'touchMove',
        ways.map((w) => [
          w[k - 1][0] + (w[k][0] - w[k - 1][0]) * t,
          w[k - 1][1] + (w[k][1] - w[k - 1][1]) * t,
        ]),
      );
  await send('touchEnd', []);
}

/** Mean colour round a place of the page. */
async function seen(page: Page, [x, y]: Place): Promise<{ r: number; g: number; b: number }> {
  await page.mouse.move(2, 2);
  await viewportDrawn(page);
  const img = decodePng(await page.screenshot({ scale: 'css' }));
  return mean(img, x - 4, y - 4, 8, 8);
}
function mean(img: RgbaImage, x0: number, y0: number, w: number, h: number) {
  let [r, g, b] = [0, 0, 0];
  for (let y = Math.round(y0); y < y0 + h; y++)
    for (let x = Math.round(x0); x < x0 + w; x++) {
      const o = (y * img.width + x) * 4;
      r += img.data[o];
      g += img.data[o + 1];
      b += img.data[o + 2];
    }
  const n = Math.ceil(w) * Math.ceil(h);
  return { r: r / n, g: g / n, b: b / n };
}

async function start(page: Page): Promise<void> {
  if (narrow(page)) {
    await page.goto(`${PLAIN}/`);
    await page.getByTestId('new-project').click();
    await expect(page.getByTestId('viewport')).toBeVisible();
  } else await newProject(page);
}

const describeAt = (name: string, use: Parameters<typeof test.use>[0]) =>
  test.describe(name, () => {
    test.use(use);

    test('paints a stroke that the viewport and the film show', async ({ page }) => {
      test.setTimeout(180_000);
      await start(page);
      // the cube of a new project, seen by the camera and in the viewport alike
      expect(await run(page, 'view3d.view_camera')).toBe('ok');
      expect(await run(page, 'object.select_all', { action: 'DESELECT' })).toBe('ok');
      const stage = page.getByTestId('viewport');
      const box = (await stage.boundingBox())!;
      const mid: Place = [box.x + box.width / 2, box.y + box.height / 2];
      const tap = () => (narrow(page) ? page.touchscreen.tap(...mid) : page.mouse.click(...mid));
      await tap();
      await page.getByTestId('mode-select').selectOption('TEXTURE_PAINT');
      await expect(page.getByTestId('paint-size')).toBeVisible({ timeout: 60_000 });
      const before = await seen(page, mid);

      const way: Place[] = [-20, 0, 20].map((d) => [mid[0] + d, mid[1] + d / 4]);
      await drag(page, way);
      const strokes = async () => (await told<{ strokes: number }>(page, 'texture.paint_describe')).strokes;
      expect(await strokes()).toBe(1);
      const red = await seen(page, mid);
      expect(red.r - red.g).toBeGreaterThan(before.r - before.g + 50);

      // the film's picture has it too
      const picture = await renderStill(page);
      const spot = region(picture, 0.49, 0.49, 0.02, 0.02);
      const film = mean(picture, spot.x, spot.y, spot.w, spot.h);
      expect(film.r - film.g).toBeGreaterThan(40);

      if (narrow(page)) {
        // two fingers move the view, and what the first drew on the way is taken back
        await drag(
          page,
          way,
          way.map(([x, y]) => [x + 60, y + 40] as Place),
        );
        expect(await strokes()).toBe(1);
      } else {
        // F sets the size, Ctrl takes paint off, one step of the undo each
        await page.mouse.move(...mid);
        await page.keyboard.press('f');
        await page.mouse.move(mid[0] + 40, mid[1], { steps: 3 });
        await expect(page.getByTestId('hud')).toContainText('Size');
        await page.mouse.click(mid[0] + 40, mid[1]);
        await expect(page.getByTestId('hud')).toHaveCount(0);
        expect(Number(await page.getByTestId('paint-size').inputValue())).toBeGreaterThan(0.35);
        await page.keyboard.down('Control');
        await drag(page, way);
        await page.keyboard.up('Control');
        expect(await strokes()).toBe(2);
        const bare = await seen(page, mid);
        expect(Math.abs(bare.g - before.g)).toBeLessThan(12);
        await stage.focus();
        await page.keyboard.press('Control+z');
        await expect.poll(strokes).toBe(1);
        const again = await seen(page, mid);
        expect(Math.abs(again.g - red.g)).toBeLessThan(6);
        // S takes the colour of the surface up again
        await page.keyboard.press('e');
        await page.mouse.move(...mid);
        await page.keyboard.press('x');
        await page.keyboard.press('s');
        await expect(page.getByTestId('paint-colour')).toHaveAttribute('title', /^#c[01]3[0-9a-f]2[0-9a-f]$/);
      }
    });

    test('moves an island of the map and paints on the picture', async ({ page }) => {
      test.setTimeout(180_000);
      await start(page);
      expect(await run(page, 'object.select', { objects: ['Cube'] })).toBe('ok');
      await page.getByTestId('bottom-tab-uv').click();
      const map = page.getByTestId('uv-editor');
      await expect(page.getByTestId('uv-info')).toBeVisible();
      await page.getByTestId('uv-unwrap').click();
      await expect(page.getByText('Unwrapping')).toBeVisible();
      await expect(page.getByTestId('uv-info')).toContainText('island');

      /** Places of the map on the page; the box round what is chosen is known by itself. */
      const box = async () => (await map.boundingBox())!;
      const spot = async (u: number, v: number): Promise<Place> => {
        const [x, y, size] = (await map.getAttribute('data-unit'))!.split(',').map(Number);
        const b = await box();
        return [b.x + x + u * size, b.y + y - v * size];
      };
      const chosen = async (): Promise<number[]> => {
        await expect(map).toHaveAttribute('data-box', /\d/);
        return (await map.getAttribute('data-box'))!.split(',').map(Number);
      };

      // a tap on the middle of the largest island takes it, here and in the viewport
      type Told = { covered: number; largest: { faces: number; bounds: [number, number, number, number] }[] };
      const about = () => told<Told>(page, 'uv.describe', { object: 'Cube' });
      const { largest } = await about();
      const [u0, v0, u1, v1] = largest[0].bounds;
      const middle = await spot((u0 + u1) / 2, (v0 + v1) / 2);
      if (narrow(page)) await page.touchscreen.tap(...middle);
      else await page.mouse.click(...middle);
      await expect(map).toHaveAttribute('data-chosen', String(largest[0].faces));
      await expect(page.getByTestId('mode-select')).toHaveValue('EDIT');
      await map.hover();
      await page.keyboard.press('a');
      await expect(map).toHaveAttribute('data-chosen', '6');
      const [x0, y0, x1, y1] = await chosen();
      const b = await box();
      const before = await about();

      // a corner of the box makes it smaller, and the model’s map with it
      await drag(page, [
        [b.x + x1, b.y + y0],
        [b.x + (x0 + 3 * x1) / 4, b.y + (3 * y0 + y1) / 4],
        [b.x + (x0 + 2 * x1) / 3, b.y + (2 * y0 + y1) / 3],
      ]);
      await expect.poll(async () => (await chosen())[2]).toBeLessThan(x1 - 5);
      const after = await about();
      expect(after.covered).toBeLessThan(before.covered * 0.8);

      if (!narrow(page)) {
        // G, an axis and a number: to the thousandth
        const [left] = await chosen();
        const [, , size] = (await map.getAttribute('data-unit'))!.split(',').map(Number);
        await map.hover();
        for (const k of ['g', 'x', '0', '.', '1', 'Enter']) await page.keyboard.press(k);
        await expect.poll(async () => (await chosen())[0]).toBeGreaterThan(left + size * 0.1 - 2);
        expect((await chosen())[0]).toBeLessThan(left + size * 0.1 + 2);
      }

      // in Texture Paint the same place shows the picture, and the brush draws on it
      await page.getByTestId('mode-select').selectOption('TEXTURE_PAINT');
      await expect(page.getByTestId('uv-info')).toContainText('Painting on the picture', { timeout: 60_000 });
      await page.getByTestId('uv-fit').click();
      const at = [0.3, 0.4, 0.5, 0.6, 0.7].map((u) => spot(u, u));
      await drag(page, await Promise.all(at));
      const { strokes } = await told<{ strokes: number }>(page, 'texture.paint_describe', { object: 'Cube' });
      expect(strokes).toBe(1);
    });
  });

describeAt('on a wide screen', { viewport: { width: 1280, height: 800 } });
describeAt('on a phone', { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
