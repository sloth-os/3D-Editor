import { test, expect, type Page } from '@playwright/test';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { writeFileSync } from 'node:fs';
import {
  PLAIN,
  callJson,
  changedFraction,
  decodePng,
  imageStats,
  mcpConnect,
  newProject,
  region,
  setNumberField,
  toolImage,
  viewportPictures,
  viewportShot,
  type RgbaImage,
} from './helpers';

/** Saves a picture when E2E_SCREENSHOT_DIR is set (visual checks outside CI). */
function keep(name: string, png: Buffer): void {
  const dir = process.env.E2E_SCREENSHOT_DIR;
  if (dir) writeFileSync(`${dir}/${name}.png`, png);
}

const VIEW = { position: [0, -7, 1.9], target: [0, 0, 1.2], fov_degrees: 48 };

async function picture(
  client: Client,
  project: string,
  renderer: 'browser' | 'software',
  name: string,
  frame: number,
): Promise<RgbaImage> {
  const png = toolImage(
    await client.callTool({
      name: 'render_image',
      arguments: { project, engine: 'RASTER', renderer, width: 640, height: 360, frame, view: VIEW },
    }),
  );
  keep(`effects-${name}-${renderer}`, png);
  return decodePng(png);
}

async function op(client: Client, project: string, operator: string, params: object = {}): Promise<any> {
  return (await callJson(client, 'run_operator', { project, operator, params })).result;
}

async function night(client: Client, project: string): Promise<void> {
  await op(client, project, 'object.select_all', { action: 'SELECT' });
  await op(client, project, 'object.delete');
  await op(client, project, 'mesh.primitive_plane_add', { size: 60 });
  await op(client, project, 'object.light_add', { type: 'SUN', rotation: [0.7, 0.3, 0] });
  await op(client, project, 'mesh.primitive_cube_add', { size: 1, location: [1.9, 0, 0.5] });
}

test.describe('effects', () => {
  test('fire, smoke and magic look alike in the browser and on the server', async ({ page }) => {
    test.setTimeout(240_000);
    const project = await newProject(page);
    const client = await mcpConnect(PLAIN);
    await night(client, project);
    const before = await picture(client, project, 'browser', 'none', 40);
    await op(client, project, 'fx.add', { preset: 'fire', location: [0, 0, 0], light: false });
    await op(client, project, 'fx.add', { preset: 'chimney_smoke', location: [1.9, 0, 1] });
    await op(client, project, 'fx.add', { preset: 'portal', location: [-2.1, 0, 1.2], light: false });
    const ours = await picture(client, project, 'browser', 'fire', 40);
    const theirs = await picture(client, project, 'software', 'fire', 40);
    expect(changedFraction(before, ours)).toBeGreaterThan(0.06);
    // the same things in the same places: fire in the middle, smoke right, the portal left
    for (const [x, y, w, h] of [
      [0.42, 0.35, 0.16, 0.4],
      [0.66, 0.1, 0.16, 0.4],
      [0.18, 0.35, 0.2, 0.4],
    ]) {
      const at = region(ours, x, y, w, h);
      const [a, b] = [imageStats(ours, at), imageStats(theirs, at)];
      expect(Math.abs(a.mean - b.mean)).toBeLessThan(22);
      expect(b.std).toBeGreaterThan(8);
      expect(Math.abs(a.std - b.std) / b.std).toBeLessThan(0.45);
    }
    expect(changedFraction(ours, theirs, undefined, 60)).toBeLessThan(0.1);
    // a frame seen before and after another is the same
    await picture(client, project, 'browser', 'later', 55);
    const again = await picture(client, project, 'browser', 'again', 40);
    expect(changedFraction(ours, again)).toBeLessThan(0.002);
    await client.close();
  });

  for (const [name, width, height] of [
    ['desktop', 1400, 860],
    ['mobile', 420, 800],
  ] as const)
    test(`an effect plays in the viewport and goes away with undo (${name})`, async ({ page }) => {
      const errors: string[] = [];
      page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
      const project = await newProject(page);
      // (the outliner that shows a new project is loaded is not on a small screen)
      await page.setViewportSize({ width, height });
      const client = await mcpConnect(PLAIN);
      const go = (frame: number) => showFrame(page, client, project, frame);
      await go(30);
      const empty = await viewportShot(page);
      await op(client, project, 'fx.add', { preset: 'campfire', location: [0, 0, 1], scale: 3 });
      await expect.poll(async () => changedFraction(empty, await viewportShot(page))).toBeGreaterThan(0.01);
      const [first, later, back] = await viewportPictures(page, [() => go(30), () => go(38), () => go(30)]);
      keep(`effects-viewport-${name}`, await page.getByTestId('viewport').screenshot());
      expect(changedFraction(first, later)).toBeGreaterThan(0.004);
      expect(changedFraction(first, back)).toBeLessThan(0.002);
      expect(errors.filter((e) => /shader|webgl|glsl/i.test(e))).toEqual([]);
      await callJson(client, 'undo', { project });
      await go(30);
      await expect.poll(async () => changedFraction(empty, await viewportShot(page))).toBeLessThan(0.01);
      await client.close();
    });
});

/** Shows a frame: with the field of the timeline where there is one, else as an agent does. */
async function showFrame(page: Page, client: Client, project: string, frame: number): Promise<void> {
  const field = page.getByTestId('current-frame');
  if (await field.isVisible()) await setNumberField(page, 'current-frame', frame);
  else await callJson(client, 'editor_command', { project, command: 'set_frame', params: { frame } });
  await expect(page.getByTestId('viewport-info')).toContainText(`(${frame})`);
}
