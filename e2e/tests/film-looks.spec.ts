import { expect, test, type Locator, type Page } from '@playwright/test';
import { SceneDoc, createEditorState, createOperatorRegistry, exportScene } from '@3d-editor/core';
import { PLAIN, changedFraction, newProject, viewportCentre, viewportShot } from './helpers';

/*
 * What a film looks like, made by hand (docs/film-interface.md) in a real browser, on a wide screen and on
 * a phone: a set is built, a character is made and put on one of its marks, its face is pulled into a smile,
 * the shot gets an hour, a rig and a look. The pictures in the panels are drawn by the film's renderer.
 * And a figure that comes as a file with its skeleton is made an actor.
 */

interface Editor {
  run(id: string, p: unknown, by: string): { ok: boolean; result?: unknown };
}
const run = (page: Page, id: string, params: Record<string, unknown> = {}) =>
  page.evaluate(
    ([op, p]) => {
      const { run: go } = (window as unknown as { __editor: Editor }).__editor;
      const { ok, result } = go(op as string, p, 'ui');
      return { ok, result: result as Record<string, unknown> };
    },
    [id, params] as const,
  );
const narrow = (page: Page) => page.viewportSize()!.width <= 760;

async function start(page: Page): Promise<void> {
  if (narrow(page)) {
    await page.goto(`${PLAIN}/`);
    await page.getByTestId('new-project').click();
    await expect(page.getByTestId('viewport')).toBeVisible();
  } else await newProject(page);
}
async function open(page: Page, workspace: string, panel: string): Promise<void> {
  if (narrow(page)) await page.getByTestId('workspace-select').selectOption(workspace);
  else await page.getByTestId(`workspace-${workspace.toLowerCase()}`).click();
  await page.getByTestId(narrow(page) ? `bottom-tab-${panel}` : `right-tab-${panel}`).click();
}
/** Waits until the picture in an element is one of the wish it shows now. */
const drawn = (at: Locator) =>
  expect(at.locator('.studio-view.drawn').first()).toBeVisible({ timeout: 90_000 });

/** A rigged figure in a glTF binary, as another program writes it. */
function figure(): number[] {
  const doc = SceneDoc.create({ empty: true });
  const ctx = {
    doc,
    state: createEditorState(),
    origin: doc.origin,
    source: 'api' as const,
    report: () => undefined,
  };
  const r = createOperatorRegistry().run(ctx, 'character.create', { preset: 'pip', name: 'Nell' });
  if (!r.ok) throw new Error(r.error);
  return [...exportScene(doc, 'glb').data];
}

/** Nothing sticks out of the page, and nothing in the panel out of the panel. */
async function fits(page: Page, panel: string): Promise<void> {
  const wide = await page.getByTestId(panel).evaluate((el) => {
    const right = el.getBoundingClientRect().right + 1;
    const out = [...el.querySelectorAll('button, select, input, canvas, li')]
      .filter((x) => x.getBoundingClientRect().width > 0 && x.getBoundingClientRect().right > right)
      .map((x) => x.outerHTML.slice(0, 80));
    return { page: document.documentElement.scrollWidth - innerWidth, out };
  });
  expect(wide).toEqual({ page: 0, out: [] });
}

for (const [title, viewport] of [
  ['on a wide screen', { width: 1280, height: 800 }],
  ['on a phone', { width: 390, height: 844 }],
] as const)
  test.describe(title, () => {
    test.use({ viewport, hasTouch: viewport.width < 760 });

    test('clouds come into the sky of the viewport', async ({ page }) => {
      test.setTimeout(240_000);
      const errors: string[] = [];
      page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
      await start(page);
      // the scene's camera looks over the cube into the sky, away from the sun
      await run(page, 'world.sky_set', { sun_elevation: 0.7, sun_rotation: 3.1 });
      await run(page, 'data.set_property', {
        kind: 'objects',
        target: 'Camera',
        values: { location: [0, -6, 1.5], rotation_euler: [1.9, 0, 0] },
      });
      await run(page, 'view3d.view_camera');
      await run(page, 'view3d.toggle_shading', { type: 'RENDERED' });
      if (narrow(page)) await page.getByTestId('bottom-tab-properties').click();
      await page.getByTestId('prop-tab-world').click();
      await expect(page.getByTestId('world-clouds-kind')).toHaveValue('');
      const bare = await viewportShot(page);
      await page.getByTestId('world-clouds-kind').selectOption('TOWERS');
      await expect(page.getByTestId('world-clouds-amount')).toHaveText('0.5');
      await run(page, 'world.clouds_set', { amount: 1, seed: 3, speed: 0 });
      // a coarse picture of them first, from a worker, then the sharp one
      await expect
        .poll(async () => changedFraction(bare, await viewportShot(page), undefined, 20), { timeout: 60_000 })
        .toBeGreaterThan(0.08);
      await fits(page, 'prop-content-world');
      // and gone again
      await page.getByTestId('world-clouds-kind').selectOption('');
      await expect
        .poll(async () => changedFraction(bare, await viewportShot(page), undefined, 20), { timeout: 60_000 })
        .toBeLessThan(0.02);
      expect(errors.filter((e) => /shader|webgl|glsl|worker/i.test(e))).toEqual([]);
    });

    test('snow lies in the viewport, and a scene gets weather and season', async ({ page }) => {
      test.setTimeout(300_000);
      const errors: string[] = [];
      page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
      await start(page);
      // snow on the dark top of a cube; an operator without choices, after which no panel lies over the picture
      const dark = async () => {
        const base_color = [0.05, 0.12, 0.08, 1];
        expect((await run(page, 'material.update', { material: 'Material', base_color })).ok).toBe(true);
        await expect(page.getByTestId('redo-panel')).toHaveCount(0);
      };
      await dark();
      await run(page, 'view3d.toggle_shading', { type: 'RENDERED' });
      if (narrow(page)) await page.getByTestId('bottom-tab-properties').click();
      await page.getByTestId('prop-tab-world').click();
      const snow = page.getByTestId('world-ground-snow');
      await expect(snow).toHaveText('0');
      const bare = await viewportCentre(page);
      await run(page, 'world.ground_set', { snow: 1 });
      await dark();
      await expect(snow).toHaveText('1');
      await expect
        .poll(async () => changedFraction(bare, await viewportCentre(page), undefined, 20), {
          timeout: 60_000,
        })
        .toBeGreaterThan(0.01);
      await fits(page, 'prop-content-world');
      await run(page, 'world.ground_set', { remove: true });
      await dark();
      await expect
        .poll(async () => changedFraction(bare, await viewportCentre(page), undefined, 20), {
          timeout: 60_000,
        })
        .toBeLessThan(0.005);

      await run(page, 'film.script_set', { text: 'EXT. MEADOW - DAY\n\nThe wind in the grass.\n' });
      expect((await run(page, 'set.create', { kind: 'MEADOW', name: 'Hill', scene: '1' })).ok).toBe(true);
      await run(page, 'desk.shot_add', { name: '1-010' });
      await run(page, 'film.shot', { shot: '1-010', scene: '1' });
      await open(page, 'Lighting', 'light');
      await page.getByTestId('light-target').getByText('Scene 1').click();
      await page.getByTestId('light-weather').selectOption('SNOWED_IN');
      await expect(page.getByTestId('light-weather')).toHaveValue('SNOWED_IN');
      await page.getByTestId('light-season').selectOption('WINTER');
      await expect(page.getByTestId('light-season')).toHaveValue('WINTER', { timeout: 60_000 });
      await fits(page, 'light-panel');
      await page.getByTestId('light-weather').selectOption('DRY');
      await expect(page.getByTestId('light-weather')).toHaveValue('DRY');
      await expect(page.getByTestId('light-season')).toHaveValue('WINTER');
      expect(errors.filter((e) => /shader|webgl|glsl|worker/i.test(e))).toEqual([]);
    });

    test('a set, a character on its mark, a face, light and a look', async ({ page }) => {
      test.setTimeout(420_000);
      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(e.message));
      await start(page);

      // a set
      await open(page, 'Layout', 'sets');
      await page.getByTestId('sets-kind-MEADOW').click();
      await drawn(page.getByTestId('sets-preview'));
      await fits(page, 'sets-panel');
      await page.getByTestId('sets-build').click();
      await expect(page.getByText('Marks and cameras')).toBeVisible();
      await expect(page.getByTestId('stage-overlay')).toHaveAttribute('data-spots', /[1-9]/);

      // somebody in it
      await open(page, 'Character', 'creator');
      await page.getByTestId('creator-chance-all').click();
      await drawn(page.getByTestId('creator-preview'));
      await fits(page, 'creator-panel');
      await page.getByTestId('creator-name').fill('Ida');
      await page.getByTestId('creator-name').press('Tab');
      expect(await page.getByTestId('creator-place').inputValue()).not.toBe('cursor');
      await page.getByTestId('creator-create').click();
      await expect(page.getByTestId('creator-panel')).toContainText('Change Ida');

      // her face
      await open(page, 'Character', 'face');
      await drawn(page.getByTestId('face-map'));
      await fits(page, 'face-panel');
      const corner = page.getByTestId('face-point-corner-L');
      const b = (await corner.boundingBox())!;
      const [x, y] = [b.x + b.width / 2, b.y + b.height / 2];
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x, y - 24, { steps: 4 });
      await page.mouse.up();
      await page.getByTestId('face-key').click();
      await expect(page.getByText('What it does (1)')).toBeVisible();

      // a shot of her at sunset, lit
      const camera = await run(page, 'object.camera_add', { location: [0, -8, 1.6] });
      expect(camera.ok).toBe(true);
      expect((await run(page, 'desk.shot_add', { name: '1-010' })).ok).toBe(true);
      await open(page, 'Lighting', 'light');
      await expect(page.getByTestId('light-panel')).toContainText('1-010');
      await page.getByTestId('light-time-SUNSET').click();
      await expect(page.getByTestId('light-sun')).toBeVisible();
      await page.getByTestId('light-rig-THREE_POINT').click();
      await expect(page.getByTestId('light-used-THREE_POINT')).toBeVisible();
      await fits(page, 'light-panel');

      // and its look
      await open(page, 'Lighting', 'look');
      await expect(page.locator('[data-testid=look-picture][data-ready=yes]')).toBeVisible({
        timeout: 120_000,
      });
      await page.getByTestId('look-preset-storybook').click();
      await fits(page, 'look-panel');
      // (how much of the sky's light is kept off, and how far the small shade reaches)
      await expect(page.getByTestId('look-sky_shade')).toBeVisible();
      await expect(page.getByTestId('look-contact_shade')).toBeVisible();

      // fire where she is
      await open(page, 'FX', 'effects');
      await page.getByTestId('effect-campfire').click();
      await expect(page.getByText('In the scene (1)')).toBeVisible();
      await fits(page, 'effects-panel');
      expect(errors).toEqual([]);
    });

    test('hair stands in strands in the viewport, and becomes smooth locks when asked', async ({
      page,
    }, info) => {
      test.setTimeout(240_000);
      const errors: string[] = [];
      page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
      await start(page);
      await run(page, 'object.delete', { objects: ['Cube'] });
      const made = await run(page, 'character.create', {
        preset: 'mira',
        name: 'Ida',
        detail: 0,
        height: 1.6,
        location: [0, 0, 0],
      });
      expect(made.ok).toBe(true);
      const names = (r: { result?: Record<string, unknown> }) =>
        (r.result!.parts as { part: string }[]).map((x) => x.part);
      expect(names(made)).toContain('Hair');
      // her head fills the picture
      await run(page, 'data.set_property', {
        kind: 'objects',
        target: 'Camera',
        values: { location: [0.9, -2.2, 1.4], rotation_euler: [Math.PI / 2, 0, 0.388] },
      });
      await run(page, 'view3d.view_camera');
      await run(page, 'view3d.toggle_shading', { type: 'RENDERED' });
      await open(page, 'Character', 'creator');
      const look = page.getByTestId('creator-hair-look');
      if (!(await look.isVisible())) await page.getByText('Hair and beard', { exact: true }).click();
      await expect(look).toHaveValue('STRANDS');
      await drawn(page.getByTestId('creator-preview'));
      await fits(page, 'creator-panel');
      const strands = await viewportShot(page);
      await page.getByTestId('viewport').screenshot({ path: info.outputPath('strands.png') });
      await look.selectOption('SCULPTED');
      await page.getByTestId('creator-apply').click();
      await expect
        .poll(async () => changedFraction(strands, await viewportShot(page), undefined, 20), {
          timeout: 60_000,
        })
        .toBeGreaterThan(0.004);
      await page.getByTestId('viewport').screenshot({ path: info.outputPath('sculpted.png') });
      await expect(look).toHaveValue('SCULPTED');
      expect(errors).toEqual([]);
    });

    test('a figure from another program becomes an actor with the face it has', async ({ page }) => {
      test.setTimeout(240_000);
      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(e.message));
      await start(page);
      await page.getByTestId('viewport').evaluate((el, bytes) => {
        const data = new DataTransfer();
        data.items.add(new File([new Uint8Array(bytes)], 'Nell.vrm'));
        const r = el.getBoundingClientRect();
        for (const type of ['dragover', 'drop'])
          el.dispatchEvent(
            new DragEvent(type, {
              dataTransfer: data,
              clientX: r.x + r.width / 2,
              clientY: r.y + r.height / 2,
              bubbles: true,
              cancelable: true,
            }),
          );
      }, figure());
      await expect(page.getByText('the Creator makes an actor of')).toBeVisible({ timeout: 60_000 });

      // what came in is chosen, and so is its card
      await open(page, 'Character', 'creator');
      await drawn(page.getByTestId('creator-preview'));
      await fits(page, 'creator-panel');
      await expect(page.getByTestId('figure-make')).toBeEnabled();
      await page.getByTestId('figure-name').fill('Nell');
      await page.getByTestId('figure-name').press('Tab');
      await page.getByTestId('figure-make').scrollIntoViewIfNeeded();
      await page.getByTestId('figure-make').click();
      await expect(page.getByTestId('model-about')).toContainText('From another program');
      await drawn(page.getByTestId('creator-preview'));
      await fits(page, 'creator-panel');

      // its own face takes an expression
      await open(page, 'Character', 'face');
      await drawn(page.getByTestId('face-map'));
      await expect(page.getByTestId('face-who')).toContainText('Nell');
      await page.getByTestId('face-expression-joy').click();
      await expect(page.getByText('What it does (1)')).toBeVisible();
      await fits(page, 'face-panel');

      // somebody of the film's own may take its place
      await open(page, 'Character', 'creator');
      await page.getByTestId('model-recast').click();
      await expect(page.getByTestId('creator-apply')).toContainText('Play Nell');
      expect(errors).toEqual([]);
    });
  });
