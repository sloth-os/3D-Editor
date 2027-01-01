import { expect, test, type Page } from '@playwright/test';
import { boundaryEdges, buildTopology, vertexCount, type MeshData } from '@3d-editor/core';
import { decodePng, viewportDrawn } from './helpers';
import { docOf, drag, narrow, run, start, type Place } from './hands';

/*
 * Edit Mode by hand (docs/modelling.md, "By hand") in a real browser: every tool that is guided in the
 * viewport, with a mouse on a wide screen and with a finger on a phone.
 */

const ok = async (page: Page, id: string, params: Record<string, unknown> = {}) =>
  expect(await run(page, id, params), id).toBe('ok');

const mesh = async (page: Page): Promise<MeshData> => {
  const doc = await docOf(page);
  return doc.getMesh(doc.findObjectByName('Box')!.data!)!;
};
const counts = async (page: Page) => {
  const m = await mesh(page);
  return [vertexCount(m), m.faces.length];
};
/** The places of the vertices, each number rounded. */
const places = async (page: Page): Promise<number[][]> => {
  const { positions } = await mesh(page);
  const out: number[][] = [];
  for (let i = 0; i < positions.length; i += 3)
    out.push(positions.slice(i, i + 3).map((x) => Math.round(x * 1e4) / 1e4));
  return out;
};

/** Where x, z of the world are on the page: the box of 2 m fills the picture, seen from the front. */
type At = (x: number, z: number) => Place;

/** A box in Edit Mode, seen straight from the front; its front is found in the picture. */
async function box(page: Page, cuts: number): Promise<At> {
  await start(page);
  await ok(page, 'object.select_all', { action: 'SELECT' });
  await ok(page, 'object.delete');
  await ok(page, 'mesh.primitive_cube_add', { size: 2, name: 'Box' });
  await ok(page, 'view3d.view_axis', { type: 'FRONT' });
  await ok(page, 'view3d.view_selected');
  // (on a phone farther away: room for the finger beside the box)
  if (narrow(page)) await ok(page, 'view3d.zoom', { delta: -2 });
  const view = (await page.getByTestId('viewport').boundingBox())!;
  const [mx, my] = [Math.round(view.x + view.width / 2), Math.round(view.y + view.height / 2)];
  await viewportDrawn(page);
  let at: At = () => [mx, my];
  await expect(async () => {
    const img = decodePng(await page.screenshot({ scale: 'css' }));
    const light = (x: number, y: number) => img.data[(y * img.width + x) * 4] > 120;
    const reach = (dx: number, dy: number) => {
      // (beside the axes, which cross the middle)
      let n = 0;
      while (light(mx + dx * n + 9 * Math.abs(dy), my + dy * n + 9 * Math.abs(dx))) n++;
      return n;
    };
    // (the lower edge can lie behind the panel of the last operator)
    const [left, right, up] = [reach(-1, 0), reach(1, 0), reach(0, -1)];
    const half = (left + right) / 2;
    expect(half).toBeGreaterThan(50);
    expect(Math.abs(half - up)).toBeLessThan(4);
    const cx = mx + (right - left) / 2;
    at = (x, z) => [cx + x * half, my - up + half - z * half];
  }).toPass({ timeout: 30_000 });
  await ok(page, 'object.mode_set', { mode: 'EDIT' });
  if (cuts) await ok(page, 'mesh.subdivide', { number_cuts: cuts });
  await ok(page, 'mesh.select_all', { action: 'DESELECT' });
  return at;
}

const overlay = (page: Page) => page.getByTestId('guided-overlay');

/** A tool from the toolbar on a phone, by its key with a mouse. */
async function begin(page: Page, tool: string, key: string | null, near: Place): Promise<void> {
  if (!narrow(page)) await page.mouse.move(...near);
  if (narrow(page) || !key) {
    const button = page.getByTestId(`edit-tool-${tool.toLowerCase()}`);
    if (await button.count()) await button.click();
    else await ok(page, 'view3d.edit_modal', { tool });
  } else for (const k of key.split(' ')) await page.keyboard.press(k);
  await expect(overlay(page)).toBeVisible({ timeout: 60_000 });
}
async function point(page: Page, p: Place): Promise<void> {
  if (narrow(page)) await page.touchscreen.tap(...p);
  else {
    await page.mouse.move(...p);
    await page.mouse.click(...p);
  }
}
/** A hand's way with the value: the mouse without a button, a finger that drags. */
async function lead(page: Page, from: Place, to: Place): Promise<void> {
  if (narrow(page)) return drag(page, [from, [(from[0] + to[0]) / 2, (from[1] + to[1]) / 2], to]);
  await page.mouse.move(...from);
  await page.mouse.move(...to, { steps: 6 });
}
/**
 * Taps a button of the bar until `done` holds. A page that is busy for half a second between the two
 * events of a tap makes a long press of it, which clicks nothing; a person taps again.
 */
const tap = (page: Page, id: string, done: () => Promise<void>) =>
  expect(async () => {
    const button = page.getByTestId(`guide-${id}`);
    if (await button.count()) await button.tap({ timeout: 5000 });
    await done();
  }).toPass({ timeout: 30_000 });
const ended = (page: Page) => expect(overlay(page)).toHaveCount(0, { timeout: 3000 });
const on = (page: Page, id: string) => () =>
  expect(page.getByTestId(`guide-${id}`)).toHaveAttribute('aria-pressed', 'true', { timeout: 3000 });
const keep = async (page: Page) => {
  if (narrow(page)) return tap(page, 'confirm', () => ended(page));
  await page.keyboard.press('Enter');
  await expect(overlay(page)).toHaveCount(0);
};
const value = async (page: Page) => Number(await overlay(page).getAttribute('data-value'));
const undoes = async (page: Page, before: number[]) => {
  await ok(page, 'ed.undo');
  expect(await counts(page)).toEqual(before);
};

const describeAt = (name: string, use: Parameters<typeof test.use>[0]) =>
  test.describe(name, () => {
    test.use(use);
    test.setTimeout(180_000);

    test('knife: an arch is drawn on a wall and cut', async ({ page }) => {
      const at = await box(page, 2);
      const before = await counts(page);
      await begin(page, 'KNIFE', 'k', at(0, 0));
      // up from the lower edge, round, and down to it again
      const way: [number, number][] = [
        [-0.6, -1],
        [-0.6, 0.1],
        [-0.15, 0.7],
        [0.15, 0.7],
        [0.6, 0.1],
      ];
      for (const [i, [x, z]] of way.entries()) {
        await point(page, at(x, z));
        await expect(overlay(page)).toHaveAttribute('data-points', String(i + 1));
      }
      // the places where it meets edges are shown before it is cut
      expect(Number(await overlay(page).getAttribute('data-crossings'))).toBeGreaterThan(5);
      expect(await counts(page)).toEqual(before);
      // one point too many is taken back
      await point(page, at(0.8, 0.8));
      await expect(overlay(page)).toHaveAttribute('data-points', '6');
      if (narrow(page))
        await tap(page, 'back', () =>
          expect(overlay(page)).toHaveAttribute('data-points', '5', { timeout: 3000 }),
        );
      else await page.keyboard.press('Backspace');
      await expect(overlay(page)).toHaveAttribute('data-points', '5');
      await point(page, at(0.6, -1));
      await expect(overlay(page)).toHaveAttribute('data-points', '6');
      await keep(page);
      const m = await mesh(page);
      expect(boundaryEdges(buildTopology(m))).toHaveLength(0);
      // on the edge at the foot, not beside it
      const foot = (await places(page)).filter((p) => p[2] === -1 && p[1] === -1).map((p) => p[0]);
      expect(foot).toHaveLength(6);
      for (const x of [-0.6, 0.6]) expect(Math.min(...foot.map((f) => Math.abs(f - x)))).toBeLessThan(0.03);
      await undoes(page, before);
    });

    test('knife: holds on to corners and the middle of edges, and gives up', async ({ page }) => {
      const at = await box(page, 0);
      const before = await counts(page);
      await begin(page, 'KNIFE', 'k', at(0, 0));
      // a little beside the corner
      const [x, y] = at(-1, 1);
      await point(page, [x + 5, y + 6]);
      if (narrow(page)) await tap(page, 'middles', on(page, 'middles'));
      else await page.keyboard.down('Control');
      const [mx, my] = at(0.17, -1);
      await point(page, [mx, my - 3]);
      await page.keyboard.up('Control');
      await expect(overlay(page)).toHaveAttribute('data-points', '2');
      await keep(page);
      expect(await places(page)).toContainEqual([0, -1, -1]);
      expect(await counts(page)).toEqual([before[0] + 1, before[1] + 1]);
      await undoes(page, before);

      await begin(page, 'KNIFE', 'k', at(0, 0));
      await point(page, at(-1, 0));
      await point(page, at(1, 0));
      await expect(overlay(page)).toHaveAttribute('data-points', '2');
      if (narrow(page)) await tap(page, 'cancel', () => ended(page));
      else await page.keyboard.press('Escape');
      await expect(overlay(page)).toHaveCount(0);
      expect(await counts(page)).toEqual(before);
    });

    test('bisect: a line across the view cuts, one side goes, the opening closes', async ({ page }) => {
      const at = await box(page, 0);
      const before = await counts(page);
      await begin(page, 'BISECT', null, at(-1.15, 0));
      await drag(page, [at(-1.15, 0), at(0, 0.2), at(1.15, 0.4)]);
      await expect(overlay(page)).toHaveAttribute('data-cut', /[1-9]/);
      expect(await counts(page)).toEqual(before);
      if (narrow(page)) {
        await tap(page, 'fill', on(page, 'fill'));
        await tap(page, 'clear', on(page, 'clear'));
      } else {
        await page.keyboard.press('f');
        await page.keyboard.press('x');
      }
      await keep(page);
      const m = await mesh(page);
      expect([vertexCount(m), m.faces.length]).toEqual([8, 6]);
      expect(boundaryEdges(buildTopology(m))).toHaveLength(0);
      const top = (await places(page)).filter((p) => p[2] !== -1 && p[2] !== 1).map((p) => [p[0], p[2]]);
      expect(top).toHaveLength(4);
      for (const [x, z] of top) expect(Math.abs(z - (0.2 + x * 0.174))).toBeLessThan(0.03);
      // both are still there to be changed
      await expect(page.getByTestId('redo-use_fill')).toBeVisible();
      await undoes(page, before);
    });

    test('loop cut: pointed at, counted, slid', async ({ page }) => {
      const at = await box(page, 0);
      const before = await counts(page);
      await begin(page, 'LOOP_CUT', 'Control+r', at(0.3, 0.97));
      if (narrow(page)) await point(page, at(0.3, 0.97));
      else await page.mouse.move(...at(0.35, 0.97));
      await expect(page.getByTestId('hud')).toContainText('1');
      await page.getByTestId('guide-more').click();
      if (!narrow(page)) {
        await page.mouse.move(...at(0.3, 0.97));
        await page.mouse.click(...at(0.3, 0.97));
      }
      await lead(page, at(0.3, 0.5), at(0.5, 0.5));
      await expect.poll(async () => Math.abs(await value(page))).toBeGreaterThan(0.1);
      // by number, where a hand is not exact enough
      if (narrow(page))
        await tap(page, 'fewer', () =>
          expect(page.getByTestId('guide-count')).toHaveText('1', { timeout: 3000 }),
        );
      else for (const k of '.5') await page.keyboard.press(k);
      if (!narrow(page)) await expect.poll(() => value(page)).toBe(0.5);
      const slid = await value(page);
      expect(await counts(page)).toEqual(before);
      await keep(page);
      expect(await counts(page)).toEqual(narrow(page) ? [12, 10] : [16, 14]);
      if (narrow(page)) {
        const xs = new Set((await places(page)).map((p) => p[0]));
        expect([...xs].some((x) => Math.abs(Math.abs(x) - Math.abs(slid)) < 1e-3)).toBe(true);
      }
      await undoes(page, before);
    });

    test('edge slide: the chosen loop goes along its neighbours', async ({ page }) => {
      const at = await box(page, 0);
      await ok(page, 'mesh.select_mode', { type: 'EDGE' });
      await ok(page, 'mesh.loopcut', { edge: await topEdge(page) });
      const before = await counts(page);
      await begin(page, 'EDGE_SLIDE', 'g g', at(0, 0.5));
      await lead(page, at(0, 0.5), at(0.4, 0.5));
      await expect.poll(() => value(page).then(Math.abs)).toBeGreaterThan(0.3);
      const slid = Math.abs(await value(page));
      await keep(page);
      expect(await counts(page)).toEqual(before);
      const inner = (await places(page)).filter((p) => Math.abs(p[0]) < 0.999);
      expect(inner).toHaveLength(4);
      for (const p of inner) expect(p[0]).toBeCloseTo(slid, 3);
      expect(slid).toBeGreaterThan(0.3);
      expect(slid).toBeLessThan(0.5);

      // while G completes an extrusion, G again leaves it alone
      if (narrow(page)) return;
      await page.keyboard.press('e');
      await expect(page.getByTestId('hud')).toBeVisible();
      await page.keyboard.press('g');
      await page.waitForTimeout(500);
      await expect(overlay(page)).toHaveCount(0);
      await expect(page.getByTestId('hud')).toBeVisible();
      await page.keyboard.press('Escape');
    });
    const topEdge = async (page: Page) => {
      const m = await mesh(page);
      const at = (v: number) => m.positions.slice(v * 3, v * 3 + 3);
      for (const f of m.faces)
        for (let i = 0; i < f.length; i++) {
          const [a, b] = [f[i], f[(i + 1) % f.length]];
          if (at(a)[2] > 0 && at(b)[2] > 0 && at(a)[1] < 0 && at(b)[1] < 0) return [a, b];
        }
      throw new Error('no upper edge');
    };

    test('vertex slide: along the edge the hand goes towards', async ({ page }) => {
      const at = await box(page, 2);
      await ok(page, 'mesh.select_mode', { type: 'VERT' });
      await ok(page, 'mesh.select_box', { min: [-0.4, -1.1, 0.2], max: [-0.2, -0.9, 0.4] });
      await begin(page, 'VERT_SLIDE', 'Shift+V', at(-0.33, 0.33));
      await lead(page, at(-0.33, 0.33), at(0, 0.33));
      await expect.poll(() => value(page)).toBeGreaterThan(0.35);
      const slid = await value(page);
      await keep(page);
      const moved = (await places(page)).find(
        (p) => p[1] === -1 && Math.abs(p[0] + 1 / 3 - slid * (2 / 3)) < 2e-3,
      );
      expect(moved?.[2]).toBeCloseTo(1 / 3, 3);
    });

    test('inset and bevel: a frame as wide as the hand goes', async ({ page }) => {
      const at = await box(page, 0);
      const before = await counts(page);
      await ok(page, 'mesh.select_mode', { type: 'FACE' });
      await ok(page, 'mesh.select_by_normal', { direction: [0, -1, 0] });
      await begin(page, 'INSET', 'i', at(0.5, 0));
      await lead(page, at(0.5, 0), narrow(page) ? at(0.8, 0) : at(0.2, 0));
      await expect.poll(() => value(page)).toBeGreaterThan(0.2);
      // sunk by number
      const [cell] = [page.getByTestId('guide-value')];
      if (narrow(page)) await tap(page, 'second', on(page, 'second'));
      else await page.keyboard.press('h');
      await expect(cell).toContainText('Height');
      for (const k of '-.3') await page.keyboard.press(k);
      await expect.poll(() => value(page)).toBe(-0.3);
      await keep(page);
      expect(await counts(page)).toEqual([before[0] + 4, before[1] + 4]);
      expect((await places(page)).filter((p) => p[1] === -0.7)).toHaveLength(4);
      await undoes(page, before);

      await ok(page, 'mesh.select_mode', { type: 'EDGE' });
      await ok(page, 'mesh.select_elements', { edges: [await topEdge(page)] });
      await begin(page, 'BEVEL', 'Control+b', at(0, 0.9));
      await lead(page, at(0, 0.5), at(0.3, 0.5));
      await expect.poll(() => value(page)).toBeGreaterThan(0.2);
      await page.getByTestId('guide-more').click();
      if (!narrow(page)) await page.mouse.move(...at(0.3, 0.5));
      await keep(page);
      expect((await counts(page))[1]).toBe(before[1] + 2);
      await undoes(page, before);
    });

    test('rip: the surface opens where the hand goes', async ({ page }) => {
      const at = await box(page, 2);
      const before = await counts(page);
      await ok(page, 'mesh.select_mode', { type: 'EDGE' });
      await ok(page, 'mesh.select_box', { min: [-1.1, -1.1, 0.2], max: [1.1, -0.9, 0.5] });
      await begin(page, 'RIP', 'v', at(0, 0.33));
      await lead(page, at(0, 0.3), at(0, 0.05));
      await expect.poll(() => value(page)).toBeGreaterThan(0.15);
      await keep(page);
      const [verts, faces] = await counts(page);
      expect(faces).toBe(before[1]);
      expect(verts).toBe(before[0] + 2);
      expect(boundaryEdges(buildTopology(await mesh(page))).length).toBe(6);
      await undoes(page, before);
    });

    test('shrink/fatten and to sphere follow the hand', async ({ page }) => {
      const at = await box(page, 2);
      const from = await places(page);
      await ok(page, 'mesh.select_all', { action: 'SELECT' });
      await begin(page, 'TO_SPHERE', 'Alt+Shift+S', at(0, 0));
      await lead(page, at(-0.5, -0.5), narrow(page) ? at(1, -0.5) : [at(0, 0)[0] + 280, at(0, 0)[1]]);
      await expect.poll(() => value(page)).toBeGreaterThan(0.5);
      if (!narrow(page)) {
        await page.keyboard.press('1');
        await expect.poll(() => value(page)).toBe(1);
      }
      const share = await value(page);
      await keep(page);
      const spread = (l: number[][]) => {
        const d = l.map((p) => Math.hypot(...p));
        return Math.max(...d) - Math.min(...d);
      };
      const round = await places(page);
      expect(spread(round)).toBeLessThan(spread(from) * (1 - share) + 1e-3);
      await ok(page, 'ed.undo');

      await begin(page, 'SHRINK_FATTEN', 'Alt+s', at(0, 0));
      await lead(page, at(0.2, 0), at(0.8, 0));
      await expect.poll(() => value(page).then(Math.abs)).toBeGreaterThan(0.1);
      const far = await value(page);
      await keep(page);
      const size = (l: number[][]) => Math.max(...l.map((p) => p[0]));
      expect(Math.sign(size(await places(page)) - size(from))).toBe(Math.sign(far));
      await ok(page, 'ed.undo');
      expect(await places(page)).toEqual(from);
    });
  });

describeAt('on a wide screen', { viewport: { width: 1280, height: 800 } });
describeAt('on a phone', { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
