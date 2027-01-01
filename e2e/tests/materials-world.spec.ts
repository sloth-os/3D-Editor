import { test, expect, type Page } from '@playwright/test';
import {
  PLAIN,
  callJson,
  changedFraction,
  imageStats,
  mcpConnect,
  newProject,
  region,
  renderStill,
  setNumberField,
  setOutputPercentage,
  type RgbaImage,
} from './helpers';

/** The middle of the camera view, where the default cube is. */
const centre = (img: RgbaImage) => region(img, 0.45, 0.42, 0.1, 0.16);
/** The top rows of the image: background only. */
const top = (img: RgbaImage) => region(img, 0, 0, 1, 0.1);

/** A Radiance file, 256 × 128: a dim even sky and a sun, 35° high (flat pixels: mantissas and exponent). */
function placeWithSun(): Buffer {
  const [w, h] = [256, 128];
  const pixels = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const sun = Math.hypot(x - 200, y - 39) < 1.6;
      pixels.set(
        sun ? [240, 220, 180, 136] : y < h / 2 ? [100, 120, 160, 126] : [80, 76, 64, 126],
        (y * w + x) * 4,
      );
    }
  return Buffer.concat([Buffer.from(`#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y ${h} +X ${w}\n`), pixels]);
}

async function openPanel(page: Page, title: string): Promise<void> {
  await page.locator('.panel-header', { hasText: title }).click();
}

test.describe('materials and world', () => {
  test('material preset grid (Gold) and a procedural texture on the base colour', async ({ page }) => {
    const id = await newProject(page);
    await setOutputPercentage(page, 5);
    const plain = await renderStill(page);
    expect([plain.width, plain.height]).toEqual([96, 54]);

    await page.getByTestId('outliner-Cube').click();
    await page.getByTestId('prop-tab-material').click();
    await expect(page.getByTestId('material-slot-0')).toContainText('Material');
    // the preset panel starts closed when the slot has a material
    await expect(page.getByTestId('material-presets')).toHaveCount(0);
    await openPanel(page, 'Presets');
    const presets = page.getByTestId('material-presets').getByRole('option');
    await expect(presets.first()).toBeVisible();
    expect(await presets.count()).toBeGreaterThanOrEqual(30);
    await page.getByTestId('material-preset-gold').click();
    await expect(page.getByTestId('material-preset-gold')).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByTestId('material-preset-description')).toContainText('Gold (Metal)');
    await page.getByTestId('material-preset-new').click();
    await expect(page.getByTestId('material-slot-0')).toContainText('Gold');
    await expect(page.getByTestId('material-metallic')).toHaveText('1');
    await expect(page.getByTestId('material-roughness')).toHaveText('0.18');

    const client = await mcpConnect(PLAIN);
    await expect
      .poll(async () => (await callJson(client, 'get_object', { project: id, object: 'Cube' })).materials[0])
      .toMatchObject({ slot: 0, material: { name: 'Gold', metallic: 1, roughness: 0.18 } });

    // the render shows a gold cube: other pixels, warm (red over blue)
    const gold = await renderStill(page);
    expect(changedFraction(plain, gold, centre(gold))).toBeGreaterThan(0.9);
    const goldStats = imageStats(gold, centre(gold));
    expect(goldStats.rgb[0] - goldStats.rgb[2]).toBeGreaterThan(8);

    // a procedural checker on the base colour (Textures panel)
    await expect(page.getByTestId('tex-base_color-source-NONE')).toHaveAttribute('aria-pressed', 'true');
    await page.getByTestId('tex-base_color-source-PROCEDURAL').click();
    await expect(page.getByTestId('tex-base_color-procedural')).toBeVisible();
    await expect(page.getByTestId('tex-base_color-type')).toHaveValue('NOISE');
    await page.getByTestId('tex-base_color-type').selectOption('CHECKER');
    await setNumberField(page, 'tex-base_color-scale', 4);
    await expect
      .poll(
        async () =>
          (await callJson(client, 'get_object', { project: id, object: 'Cube' })).materials[0].material
            .textures.base_color?.procedural,
      )
      .toMatchObject({ type: 'CHECKER', scale: 4 });

    // black and white squares: dark pixels and contrast where the cube was evenly gold
    const checker = await renderStill(page);
    const checkerStats = imageStats(checker, centre(checker));
    expect(checkerStats.dark).toBeGreaterThan(0.15);
    expect(checkerStats.std).toBeGreaterThan(goldStats.std + 8);
    await client.close();
  });

  test('world: a Sky preset and mist', async ({ page }) => {
    const id = await newProject(page);
    await setOutputPercentage(page, 5);
    const studio = await renderStill(page);

    await page.getByTestId('prop-tab-world').click();
    await expect(page.getByTestId('world-environment')).toHaveValue('STUDIO');
    await expect(page.getByTestId('world-sky-preset')).toHaveCount(0);
    await page.getByTestId('world-environment').selectOption('SKY');
    await expect(page.getByTestId('world-sky-preset')).toBeVisible();
    await page.getByTestId('world-sky-preset').selectOption('SUNSET');
    // the preset sets a low sun
    await expect(page.getByTestId('world-sun-elevation')).toHaveText('2°');
    await expect(page.getByTestId('world-show-background')).toHaveClass(/on/);

    // the sky dome replaces the grey studio behind the cube (the camera looks down: the top of the
    // frame shows the sky's warm ground colour, below the horizon)
    const sunset = await renderStill(page);
    const grey = imageStats(studio, top(studio));
    expect(Math.abs(grey.rgb[0] - grey.rgb[2])).toBeLessThan(4);
    expect(changedFraction(studio, sunset, top(sunset), 15)).toBeGreaterThan(0.8);
    const sky = imageStats(sunset, top(sunset));
    expect(sky.rgb[0] - sky.rgb[2]).toBeGreaterThan(10);

    // mist reaching 95 % at 20 m (the Mist panel starts closed while there is none)
    await expect(page.getByTestId('world-mist-distance')).toHaveCount(0);
    await openPanel(page, 'Mist');
    await expect(page.getByTestId('world-mist-distance')).toHaveText('Off');
    await setNumberField(page, 'world-mist-distance', 20);
    await expect(page.getByTestId('world-mist-distance')).toHaveText('20 m');
    await expect(page.getByTestId('world-mist-density')).toHaveText('0.0865 /m');

    const client = await mcpConnect(PLAIN);
    await expect
      .poll(async () => (await callJson(client, 'get_scene', { project: id })).world)
      .toMatchObject({ environment: 'SKY', mist_density: 0.08654, sky: { sun_elevation: 0.0349 } });

    // the cube, about 11 m from the camera, fades into the mist; the sky is not fogged
    const misty = await renderStill(page);
    expect(changedFraction(sunset, misty, centre(misty))).toBeGreaterThan(0.5);
    expect(changedFraction(sunset, misty, top(misty), 6)).toBeLessThan(0.02);
    await client.close();
  });

  test('world: a picture of a place (HDRI) lights the scene, its sun throws a shadow', async ({ page }) => {
    const id = await newProject(page);
    await setOutputPercentage(page, 5);
    const client = await mcpConnect(PLAIN);
    // the cube on a floor, under no lamp but the picture
    await callJson(client, 'run_operator', {
      project: id,
      operator: 'mesh.primitive_plane_add',
      params: { size: 40, location: [0, 0, -1] },
    });
    await callJson(client, 'delete_objects', { project: id, objects: ['Light'] });

    await page.getByTestId('prop-tab-world').click();
    // (the file dialog opens when the project has no picture yet)
    const chooser = page.waitForEvent('filechooser');
    await page.getByTestId('world-environment').selectOption('IMAGE');
    await (await chooser).setFiles({ name: 'quarry.hdr', mimeType: '', buffer: placeWithSun() });
    await expect(page.getByTestId('world-environment')).toHaveValue('IMAGE');
    await expect(page.getByTestId('world-picture').locator('option:checked')).toHaveText('quarry');
    await expect(page.getByTestId('world-picture-hint')).toContainText('256 × 128, with the full range');
    await expect(page.getByTestId('world-picture-sun')).toHaveClass(/on/);
    await expect
      .poll(async () => (await callJson(client, 'get_scene', { project: id })).world)
      .toMatchObject({ environment: 'IMAGE' });

    // the sun as a lamp: the cube's shadow falls on the floor to its right; without it none does
    const lamp = await renderStill(page);
    await page.getByTestId('world-picture-sun').click();
    await expect(page.getByTestId('world-picture-sun')).not.toHaveClass(/on/);
    const soft = await renderStill(page);
    const behind = (img: RgbaImage) => imageStats(img, region(img, 0.72, 0.5, 0.06, 0.08)).mean;
    const open = (img: RgbaImage) => imageStats(img, region(img, 0.1, 0.5, 0.1, 0.08)).mean;
    expect(open(lamp) - behind(lamp)).toBeGreaterThan(25);
    expect(Math.abs(open(soft) - behind(soft))).toBeLessThan(6);

    // the same rows fit a phone
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByTestId('bottom-tab-properties').click();
    await page.getByTestId('prop-tab-world').click();
    const row = page.getByTestId('world-picture-open');
    await row.scrollIntoViewIfNeeded();
    const box = (await row.boundingBox())!;
    expect(box.x + box.width).toBeLessThanOrEqual(390);
    await client.close();
  });
});
