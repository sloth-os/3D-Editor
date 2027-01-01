import { expect, test, type Page } from '@playwright/test';
import { SceneDoc, base64Encode, encodePNG, renderSceneSoftware } from '@3d-editor/core';
import { PLAIN, newProject, renderStill, type RgbaImage } from './helpers';

/*
 * What one sees while working is what the film shows: image slots projected by BOX, turned, counting in
 * part, on a stretched and on a bent object, drawn by the browser (WebGL) and by the film's renderer.
 */

interface Editor {
  run(id: string, p: unknown, by: string): { ok: boolean; result?: unknown; error?: string };
  snapshot(): Uint8Array;
}
const run = async (page: Page, id: string, params: Record<string, unknown>): Promise<any> => {
  const r = await page.evaluate(
    ([op, p]) => {
      const { ok, result, error } = (window as unknown as { __editor: Editor }).__editor.run(
        op as string,
        p,
        'ui',
      );
      return { ok, result, error };
    },
    [id, params] as const,
  );
  expect(r.ok, `${id}: ${r.error}`).toBe(true);
  return r.result;
};

/** A picture of four colours, another in each corner: it shows where it lies and which way round. */
function corners(): string {
  const n = 64;
  const data = new Uint8ClampedArray(n * n * 4);
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++)
      data.set(
        y < n / 2
          ? x < n / 2
            ? [220, 30, 30, 255]
            : [30, 200, 40, 255]
          : x < n / 2
            ? [40, 50, 220, 255]
            : [230, 220, 40, 255],
        (y * n + x) * 4,
      );
  return base64Encode(encodePNG({ width: n, height: n, data }));
}

/** The colour a pixel stands for, or −1 for greys. */
function colourAt(img: RgbaImage, i: number): number {
  const [r, g, b] = [img.data[i * 4]!, img.data[i * 4 + 1]!, img.data[i * 4 + 2]!];
  const top = Math.max(r, g, b);
  if (top < 25 || top - Math.min(r, g, b) < top * 0.35) return -1;
  if (r > b * 1.6 && g > b * 1.6 && Math.min(r, g) > 0.6 * Math.max(r, g)) return 3;
  return top === r ? 0 : top === g ? 1 : 2;
}

for (const [title, viewport] of [
  ['on a wide screen', { width: 1280, height: 800 }],
  ['on a phone', { width: 390, height: 844 }],
] as const)
  test.describe(title, () => {
    test.use({ viewport, hasTouch: viewport.width < 760 });

    test('textures lie in the browser where the film has them', async ({ page }) => {
      test.setTimeout(240_000);
      if (viewport.width < 760) {
        await page.goto(`${PLAIN}/`);
        await page.getByTestId('new-project').click();
        await expect(page.getByTestId('viewport')).toBeVisible();
      } else await newProject(page);
      const { image } = await run(page, 'texture.image_import', { data_base64: corners(), name: 'Corners' });
      const slot = { image, projection: 'BOX', size: 1.6, rotation: 0.35 };
      await run(page, 'object.delete', { objects: ['Cube'] });
      // a stretched box, and a bar bent by a modifier, on which the picture has to bend along
      await run(page, 'mesh.primitive_cube_add', {
        size: 1,
        location: [-1.4, 0, 0.6],
        scale: [2.2, 1.6, 2.4],
      });
      await run(page, 'texture.assign', slot);
      await run(page, 'mesh.primitive_cylinder_add', { radius: 0.5, depth: 3, location: [1.7, 0.4, 0.6] });
      await run(page, 'object.modifier_add', {
        type: 'SIMPLE_DEFORM',
        params: { deform_method: 'TWIST', angle: 0.9 },
      });
      await run(page, 'texture.assign', slot);
      await run(page, 'data.set_property', { kind: 'render', values: { resolution_percentage: 15 } });
      const got = await renderStill(page, 120_000);
      const update = await page.evaluate(() => [
        ...(window as unknown as { __editor: Editor }).__editor.snapshot(),
      ]);
      const doc = SceneDoc.fromUpdate(Uint8Array.from(update));
      const film = renderSceneSoftware(doc, { width: got.width, height: got.height, samples: 2 });
      let same = 0;
      let coloured = 0;
      for (let i = 0; i < got.width * got.height; i++) {
        const want = colourAt({ ...film, data: film.data } as unknown as RgbaImage, i);
        if (want < 0) continue;
        coloured++;
        if (colourAt(got, i) === want) same++;
      }
      expect(coloured).toBeGreaterThan(got.width * got.height * 0.05);
      expect(same / coloured).toBeGreaterThan(0.9);

      // half as strong, the picture pales
      const box = doc.listObjects().find((o) => o.name.startsWith('Cube'))!;
      await run(page, 'texture.assign', { ...slot, object: box.id, strength: 0.3 });
      const pale = await renderStill(page, 120_000);
      const strong = (img: RgbaImage) => {
        let n = 0;
        for (let i = 0; i < img.width * img.height; i++) if (colourAt(img, i) >= 0) n++;
        return n;
      };
      expect(strong(pale)).toBeLessThan(strong(got) * 0.6);
    });

    test('leaves of pictures have their holes in the browser as in the film', async ({ page }) => {
      test.setTimeout(240_000);
      if (viewport.width < 760) {
        await page.goto(`${PLAIN}/`);
        await page.getByTestId('new-project').click();
        await expect(page.getByTestId('viewport')).toBeVisible();
      } else await newProject(page);
      await run(page, 'object.delete', { objects: ['Cube'] });
      await run(page, 'set.prop', {
        model: 'broadleaf',
        params: { height: 4, radius: 1.5, crown: 0.3, twigs: 'MAPLE' },
        location: [0, 0, -2],
        leaves: 'PICTURES',
      });
      await run(page, 'data.set_property', { kind: 'render', values: { resolution_percentage: 20 } });
      const got = await renderStill(page, 120_000);
      const update = await page.evaluate(() => [
        ...(window as unknown as { __editor: Editor }).__editor.snapshot(),
      ]);
      const doc = SceneDoc.fromUpdate(Uint8Array.from(update));
      const film = renderSceneSoftware(doc, { width: got.width, height: got.height, samples: 2 });
      const leaf = (d: ArrayLike<number>, i: number) => d[i * 4 + 1]! > 1.25 * d[i * 4 + 2]!;
      let both = 0;
      let either = 0;
      // the box around the leaves, and how much of it they fill
      let [x0, x1, y0, y1] = [got.width, 0, got.height, 0];
      for (let i = 0; i < got.width * got.height; i++) {
        const [a, b] = [leaf(got.data, i), leaf(film.data, i)];
        if (a || b) either++;
        if (a && b) both++;
        if (!a) continue;
        x0 = Math.min(x0, i % got.width);
        x1 = Math.max(x1, i % got.width);
        y0 = Math.min(y0, Math.floor(i / got.width));
        y1 = Math.max(y1, Math.floor(i / got.width));
      }
      expect(either).toBeGreaterThan(got.width * got.height * 0.02);
      expect(both / either).toBeGreaterThan(0.8);
      // (cards without their holes would fill it)
      expect(either / ((x1 - x0 + 1) * (y1 - y0 + 1))).toBeLessThan(0.85);
    });
  });
