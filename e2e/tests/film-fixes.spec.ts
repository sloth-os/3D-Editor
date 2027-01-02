import { expect, test, type Locator, type Page } from '@playwright/test';
import { SceneDoc } from '@3d-editor/core';
import { PLAIN, changedFraction, newProject, viewportShot } from './helpers';

/*
 * Corrections on top of motion, by hand (docs/film-interface.md, "Corrections"), on a wide screen and on a phone:
 * an arm that a clip moves is taken elsewhere, the clip stays as it is, the correction is moved on the Timeline,
 * left out, set at a second frame and thrown away. A coat is laid over the knee that comes through it, and pushed out
 * with a brush.
 */

interface Editor {
  __editor: {
    run(id: unknown, p: unknown, by: string): { ok: boolean; result?: unknown };
  };
}
const call = async <T>(page: Page, id: string, params: Record<string, unknown> = {}): Promise<T> => {
  const r = await page.evaluate(
    ([op, p]) => {
      const { ok, result } = (window as unknown as Editor).__editor.run(op, p, 'ui');
      return { ok, result };
    },
    [id, params] as const,
  );
  expect(r.ok, id).toBe(true);
  return r.result as T;
};
interface Fix {
  name: string;
  from: number;
  until: number;
  amount: number;
  muted?: boolean;
  set_at: number[];
  bones: Record<string, { turned_deg?: number }>;
  surfaces?: Record<string, { places: number; most_m: number }>;
}
const fixes = async (page: Page): Promise<Fix[]> =>
  (await call<{ objects: { fixes: Fix[] }[] }>(page, 'anim.fix_list')).objects[0]?.fixes ?? [];
const only = async (page: Page) => (await fixes(page))[0];

/** How many keys the scene has. */
const keys = async (page: Page): Promise<number> => {
  const bytes = await page.evaluate(() =>
    Array.from((window as unknown as { __editor: { snapshot(): Uint8Array } }).__editor.snapshot()),
  );
  return SceneDoc.fromUpdate(Uint8Array.from(bytes))
    .listFCurves()
    .reduce((n, c) => n + c.keyframes.length, 0);
};

const narrow = (page: Page) => page.viewportSize()!.width <= 760;
type Place = [number, number];

/** Drags with the mouse, on a phone with a finger. */
async function drag(page: Page, from: Place, by: Place): Promise<void> {
  const at = (k: number): Place => [from[0] + by[0] * k, from[1] + by[1] * k];
  const steps = [0.25, 0.5, 0.75, 1].map(at);
  if (!narrow(page)) {
    await page.mouse.move(...from);
    await page.mouse.down();
    for (const p of steps) await page.mouse.move(...p);
    return page.mouse.up();
  }
  const cdp = await page.context().newCDPSession(page);
  const send = (type: 'touchStart' | 'touchMove' | 'touchEnd', p: Place[]) =>
    cdp.send('Input.dispatchTouchEvent', { type, touchPoints: p.map(([x, y]) => ({ x, y, id: 0 })) });
  await send('touchStart', [from]);
  for (const p of steps) await send('touchMove', [p]);
  await send('touchEnd', []);
}
const middle = async (l: Locator): Promise<Place> => {
  const b = (await l.boundingBox())!;
  return [b.x + b.width / 2, b.y + b.height / 2];
};
const panel = (page: Page, id: string) =>
  page.getByTestId(narrow(page) ? `bottom-tab-${id}` : `right-tab-${id}`).click();

const describeAt = (name: string, use: Parameters<typeof test.use>[0]) =>
  test.describe(name, () => {
    test.use(use);

    test('an arm is corrected over its clip, for some frames, and the clip stays', async ({ page }) => {
      test.setTimeout(240_000);
      if (narrow(page)) {
        await page.goto(`${PLAIN}/`);
        await page.getByTestId('new-project').click();
        await expect(page.getByTestId('viewport')).toBeVisible();
      } else await newProject(page);
      await call(page, 'object.delete', { objects: ['Cube'] });
      await call(page, 'character.create', { name: 'Mara', detail: 0 });
      await call(page, 'action.apply', { actor: 'Mara', clip: 'wave', frame: 1 });
      await call(page, 'desk.shot_add', { name: 'A', frame_start: 1, frame_end: 72, solve: false });
      await call(page, 'object.select', { objects: ['Mara'] });
      if (narrow(page)) await page.getByTestId('workspace-select').selectOption('Animation');
      else await page.getByTestId('workspace-animation').click();
      await panel(page, 'pose');
      await page.getByTestId('pose-mode').click();
      await call(page, 'scene.frame_set', { frame: 24 });
      await call(page, 'view3d.view_selected');

      // keys of its own are changed as keys; what a clip moves is changed on top, by itself
      await page.getByTestId('pose-bone-hand.R').click();
      await expect(page.getByTestId('pose-on-top')).toHaveAttribute('aria-pressed', 'false');
      await call(page, 'nla.push_down', { object: 'Mara' });
      await expect(page.getByTestId('pose-on-top')).toHaveAttribute('aria-pressed', 'true');
      const before = await keys(page);

      // dragged in the viewport
      const overlay = page.getByTestId('stage-overlay');
      await expect.poll(async () => (await overlay.getAttribute('data-active')) ?? '').not.toBe('');
      const [x, y] = (await overlay.getAttribute('data-active'))!.split(',').map(Number);
      const box = (await overlay.boundingBox())!;
      await drag(page, [box.x + x, box.y + y], [0, 40]);
      await expect.poll(async () => (await fixes(page)).length).toBe(1);
      const made = await only(page);
      expect(made).toMatchObject({ name: 'Right hand', from: 1, until: 72, set_at: [24] });
      expect(Object.keys(made.bones)).toContain('upper_arm.R');
      expect(await keys(page)).toBe(before);
      await expect(page.getByTestId('redo-panel')).toHaveCount(0);
      await panel(page, 'pose');
      await expect(page.getByTestId('fixes')).toContainText('Right hand');
      await page.getByTestId('fix-chosen').scrollIntoViewIfNeeded();
      await page.screenshot({ path: test.info().outputPath('panel.png') });

      // left out and back, set at a second frame
      const item = page.getByTestId('fixes');
      await item.getByRole('button', { name: 'Show Right hand' }).click();
      expect((await only(page)).muted).toBe(true);
      await item.getByRole('button', { name: 'Show Right hand' }).click();
      expect((await only(page)).muted).toBeUndefined();
      await call(page, 'scene.frame_set', { frame: 60 });
      await page.getByTestId('fix-set-here').click();
      expect((await only(page)).set_at).toEqual([24, 60]);

      // its bar: an end, then the whole
      await call(page, 'anim.fix_update', { object: 'Mara', from: 20, until: 64, ease_in: 4, ease_out: 4 });
      const bar = page.locator('[data-testid^="fix-bar-"]').first();
      if (!(await bar.isVisible())) await page.getByTestId('bottom-tab-timeline').click();
      await expect(bar).toBeVisible();
      await page.screenshot({ path: test.info().outputPath('bars.png') });
      await drag(page, await middle(bar.locator('[data-end=until]')), [30, 0]);
      await expect.poll(async () => (await only(page)).until).toBeGreaterThan(66);
      expect((await only(page)).from).toBe(20);
      await drag(page, await middle(bar), [30, 0]);
      await expect.poll(async () => (await only(page)).from).toBeGreaterThan(22);
      expect((await only(page)).set_at[0]).toBeGreaterThan(26);

      // under the figure in the Graph Editor
      await page.getByTestId('bottom-tab-graph').click();
      const row = page.locator('[data-testid^="graph-fix-"]');
      await expect(row).toBeVisible();
      await row.getByRole('button', { name: /^Take out/ }).click();
      await expect.poll(async () => (await fixes(page)).length).toBe(0);
      await call(page, 'ed.undo');
      await expect(row).toBeVisible();
      expect(await keys(page)).toBe(before);
    });

    test('a coat is laid over the knee that comes through it, and worked on with a brush', async ({
      page,
    }) => {
      test.setTimeout(240_000);
      if (narrow(page)) {
        await page.goto(`${PLAIN}/`);
        await page.getByTestId('new-project').click();
        await expect(page.getByTestId('viewport')).toBeVisible();
      } else await newProject(page);
      await call(page, 'object.delete', { objects: ['Cube'] });
      await call(page, 'character.create', { preset: 'mira', name: 'Mira', detail: 0 });
      await call(page, 'desk.actor_pose', { actor: 'Mira', pose: 'kneel', frame: 1 });
      await call(page, 'desk.shot_add', { name: 'A', frame_start: 1, frame_end: 48, solve: false });
      await call(page, 'object.select', { objects: ['Mira'] });
      if (narrow(page)) await page.getByTestId('workspace-select').selectOption('Animation');
      else await page.getByTestId('workspace-animation').click();
      await panel(page, 'pose');
      await page.getByTestId('pose-mode').click();
      await call(page, 'scene.frame_set', { frame: 24 });
      await call(page, 'view3d.view_selected');

      // at a press
      await expect(page.getByTestId('fix-part').locator('option:checked')).toHaveText('Raincoat');
      await page.getByTestId('fix-lay').click();
      await expect.poll(async () => (await fixes(page)).length, { timeout: 120_000 }).toBe(1);
      const laid = await only(page);
      expect(laid).toMatchObject({ name: 'Raincoat', from: 1, until: 48, bones: {} });
      expect(laid.surfaces!.Raincoat.places).toBeGreaterThan(20);
      await expect(page.getByTestId('fixes')).toContainText('Raincoat');

      // by hand, in the viewport, where her hips are
      await page.getByTestId('pose-bone-hips').click();
      const overlay = page.getByTestId('stage-overlay');
      await expect.poll(async () => (await overlay.getAttribute('data-active')) ?? '').not.toBe('');
      const [x, y] = (await overlay.getAttribute('data-active'))!.split(',').map(Number);
      const box = (await overlay.boundingBox())!;
      await page.getByTestId('fix-brush-PUSH').click();
      await page.getByTestId('fix-brush-size').scrollIntoViewIfNeeded();
      await page.screenshot({ path: test.info().outputPath('surface-panel.png') });
      const view = async () => viewportShot(page);
      const was = await view();
      await drag(page, [box.x + x - 20, box.y + y], [40, 0]);
      await expect
        .poll(async () => (await only(page)).surfaces!.Raincoat.places)
        .toBeGreaterThan(laid.surfaces!.Raincoat.places);
      expect(await fixes(page)).toHaveLength(1);
      await expect.poll(async () => changedFraction(was, await view())).toBeGreaterThan(0.0005);
      await page.screenshot({ path: test.info().outputPath('surface-pushed.png') });
      // one step back takes the stroke, not what was laid
      await call(page, 'ed.undo');
      expect((await only(page)).surfaces!.Raincoat.places).toBe(laid.surfaces!.Raincoat.places);

      // beside her the same drag turns the view
      await drag(page, [box.x + 12, box.y + box.height - 60], [60, 0]);
      expect((await only(page)).surfaces!.Raincoat.places).toBe(laid.surfaces!.Raincoat.places);
      await panel(page, 'pose');
      await page.getByTestId('fix-brush-NONE').click();
      await expect(page.getByTestId('fix-brush-size')).toHaveCount(0);
      await page.locator('[data-testid^="fix-drop-"]').click();
      await expect.poll(async () => (await fixes(page)).length).toBe(0);
    });
  });

describeAt('on a wide screen', { viewport: { width: 1440, height: 900 } });
describeAt('on a phone', { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
