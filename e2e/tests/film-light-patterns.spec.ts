import { writeFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { SceneDoc, base64Encode, encodePNG, renderSceneSoftware } from '@3d-editor/core';
import { PLAIN, newProject, renderStill, viewportShot, changedFraction } from './helpers';

/*
 * What lamps shine through (light.pattern_set, docs/film-sets.md): the browser (WebGL) shows the same leaves,
 * slats and windows at the same places as the CPU's renderer, and a light gets its pattern by hand.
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

/** An arrow up and to the left, half see-through on the right: it shows which way round it is. */
function slide(): string {
  const n = 96;
  const data = new Uint8ClampedArray(n * n * 4);
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++) {
      const on = (y < 30 && x < 66) || (x < 30 && y < 66) || (Math.abs(x - y) < 12 && x > 20);
      data.set(on ? [250, 170, 40, 255] : [30, 60, 210, x < n / 2 ? 255 : 90], (y * n + x) * 4);
    }
  return base64Encode(encodePNG({ width: n, height: n, data }));
}

const lightness = (img: { width: number; height: number; data: ArrayLike<number> }) =>
  Float64Array.from(
    { length: img.width * img.height },
    (_, i) => 0.3 * img.data[i * 4]! + 0.6 * img.data[i * 4 + 1]! + 0.1 * img.data[i * 4 + 2]!,
  );

/** How well two pictures go together: 1 the same shapes, 0 nothing in common. */
function alike(a: Float64Array, b: Float64Array): number {
  const mean = (p: Float64Array) => p.reduce((s, v) => s + v, 0) / p.length;
  const [ma, mb] = [mean(a), mean(b)];
  let [both, one, two] = [0, 0, 0];
  a.forEach((v, i) => {
    both += (v - ma) * (b[i]! - mb);
    one += (v - ma) ** 2;
    two += (b[i]! - mb) ** 2;
  });
  return both / Math.sqrt(one * two);
}

const CASES = [
  ['SPOT', { kind: 'BRANCHES' }],
  ['SPOT', { kind: 'BARS', turn: 0.4, strength: 0.7 }],
  ['SPOT', { kind: 'GRID', size: 0.5 }],
  ['SPOT', { kind: 'WINDOW' }],
  ['SPOT', { kind: 'GLASS' }],
  ['SPOT', { kind: 'STARS' }],
  ['SPOT', { kind: 'IMAGE', size: 2.4 }],
  ['POINT', { kind: 'SPOTS', size: 0.8 }],
  ['POINT', { kind: 'LEAVES', size: 0.6, seed: 5 }],
  ['AREA', { kind: 'BLINDS', size: 0.5 }],
  ['SUN', { kind: 'CLOUDS', size: 1.5 }],
  ['SUN', { kind: 'WATER', size: 1 }],
  ['SKY', { kind: 'LEAVES', size: 0.5 }],
] as const;

test('patterns fall in the browser where the film has them', async ({ page }) => {
  test.setTimeout(400_000);
  const errors: string[] = [];
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await newProject(page, PLAIN);
  await run(page, 'object.delete', { objects: ['Cube', 'Light'] });
  await run(page, 'mesh.primitive_plane_add', { size: 12 });
  await run(page, 'mesh.primitive_plane_add', {
    size: 12,
    location: [0, 2.5, 3],
    rotation: [Math.PI / 2, 0, 0],
  });
  await run(page, 'mesh.primitive_uv_sphere_add', { radius: 0.6, location: [0.9, 0.6, 0.6] });
  await run(page, 'data.set_property', {
    kind: 'objects',
    target: 'Camera',
    values: { location: [-1.2, -6.5, 2.6], rotation_euler: [1.36, 0, -0.17] },
  });
  await run(page, 'data.set_property', {
    kind: 'world',
    values: { environment: 'NONE', color: [0.004, 0.004, 0.006] },
  });
  await run(page, 'data.set_property', { kind: 'render', values: { resolution_percentage: 20 } });
  const { image } = await run(page, 'texture.image_import', { data_base64: slide(), name: 'Slide' });
  let lamp: string | null = null;
  const told: string[] = [];
  for (const [type, pattern] of CASES) {
    if (lamp) await run(page, 'object.delete', { objects: [lamp] });
    lamp = null;
    if (type === 'SKY') {
      await run(page, 'world.sky_set', { sun_elevation: 0.9, sun_rotation: 2.7, sun_intensity: 3 });
      await run(page, 'data.set_property', { kind: 'world', values: { environment_strength: 0.1 } });
      await run(page, 'light.pattern_set', { sky_sun: true, ...pattern });
    } else {
      lamp = 'Lamp';
      await run(page, 'object.light_add', { type, location: [-1.5, -2.5, 3.6], rotation: [0.9, 0, -0.35] });
      await run(page, 'object.rename', { name: 'Lamp' });
      await run(page, 'light.properties_set', {
        object: 'Lamp',
        energy: type === 'SUN' ? 4 : type === 'AREA' ? 160 : 900,
        ...(type === 'SPOT' && { spot_size: 1.5 }),
        ...(type === 'AREA' ? { size: 0.05 } : type !== 'SUN' && { shadow_soft_size: 0.01 }),
      });
      await run(page, 'light.pattern_set', {
        object: 'Lamp',
        ...pattern,
        ...(pattern.kind === 'IMAGE' && { image }),
      });
    }
    await run(page, 'scene.frame_set', { frame: 30 });
    const got = await renderStill(page, 120_000);
    const update = await page.evaluate(() => [
      ...(window as unknown as { __editor: Editor }).__editor.snapshot(),
    ]);
    const doc = SceneDoc.fromUpdate(Uint8Array.from(update));
    const film = renderSceneSoftware(doc, {
      width: got.width,
      height: got.height,
      frame: 30,
      samples: 2,
      shadows: 'scene',
    });
    const near = alike(lightness(got), lightness(film));
    told.push(`${type} ${pattern.kind} ${near.toFixed(3)}`);
    if (process.env.SHOTS) {
      const pair = new Uint8ClampedArray(got.width * 2 * got.height * 4);
      for (let y = 0; y < got.height; y++) {
        pair.set(got.data.subarray(y * got.width * 4, (y + 1) * got.width * 4), y * got.width * 8);
        pair.set(film.data.subarray(y * got.width * 4, (y + 1) * got.width * 4), (y * 2 + 1) * got.width * 4);
      }
      writeFileSync(
        `${process.env.SHOTS}/${told.length}-${type}-${pattern.kind}.png`,
        encodePNG({ width: got.width * 2, height: got.height, data: pair }),
      );
    }
  }
  if (process.env.SHOTS) writeFileSync(`${process.env.SHOTS}/told.txt`, told.join('\n'));
  expect(errors.filter((e) => /shader|webgl|glsl/i.test(e))).toEqual([]);
  for (const line of told) expect(Number(line.split(' ')[2]), line).toBeGreaterThan(0.95);
});

for (const [title, viewport] of [
  ['on a wide screen', { width: 1280, height: 800 }],
  ['on a phone', { width: 390, height: 844 }],
] as const)
  test.describe(title, () => {
    test.use({ viewport, hasTouch: viewport.width < 760 });

    test('a lamp gets something to shine through by hand', async ({ page }) => {
      test.setTimeout(240_000);
      const errors: string[] = [];
      page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
      const narrow = viewport.width < 760;
      if (narrow) {
        await page.goto(`${PLAIN}/`);
        await page.getByTestId('new-project').click();
        await expect(page.getByTestId('viewport')).toBeVisible();
      } else await newProject(page);
      await run(page, 'mesh.primitive_plane_add', { size: 14 });
      await run(page, 'object.select', { objects: ['Light'] });
      // (and the plane's Adjust Last Operation panel no longer lies over the picture)
      await run(page, 'light.properties_set', { energy: 1000 });
      await expect(page.getByTestId('redo-panel')).toHaveCount(0);
      await run(page, 'view3d.view_camera', {});
      await run(page, 'view3d.toggle_shading', { type: 'RENDERED' });
      if (narrow) await page.getByTestId('bottom-tab-properties').click();
      await page.getByTestId('prop-tab-data').click();
      const kind = page.getByTestId('light-pattern-kind');
      await expect(kind).toHaveValue('');
      const bare = await viewportShot(page);
      await kind.scrollIntoViewIfNeeded();
      await kind.selectOption('BLINDS');
      await expect(page.getByTestId('light-pattern-size')).toHaveText(/0\.14 m/);
      await expect
        .poll(async () => changedFraction(bare, await viewportShot(page), undefined, 20), { timeout: 60_000 })
        .toBeGreaterThan(0.1);
      // (nothing sticks out of the panel)
      const wide = await page.getByTestId('prop-content-data').evaluate((el) => {
        const right = el.getBoundingClientRect().right + 1;
        return [...el.querySelectorAll('select, input, .number-field')].filter(
          (x) => x.getBoundingClientRect().width > 0 && x.getBoundingClientRect().right > right,
        ).length;
      });
      expect(wide).toBe(0);
      await kind.selectOption('');
      await expect(page.getByTestId('light-pattern-size')).toHaveCount(0);
      await expect
        .poll(async () => changedFraction(bare, await viewportShot(page), undefined, 20), { timeout: 60_000 })
        .toBeLessThan(0.02);
      // the sun of the sky has the same rows, in the World tab
      await run(page, 'world.sky_set', { preset: 'CLEAR_DAY' });
      await page.getByTestId('prop-tab-world').click();
      await page.getByTestId('light-pattern-kind').scrollIntoViewIfNeeded();
      await page.getByTestId('light-pattern-kind').selectOption('LEAVES');
      await expect(page.getByTestId('light-pattern-speed')).toHaveText(/1/);
      expect(errors.filter((e) => /shader|webgl|glsl/i.test(e))).toEqual([]);
    });
  });
