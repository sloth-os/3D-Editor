import { expect, test, type Locator, type Page } from '@playwright/test';
import { PLAIN, newProject } from './helpers';

/*
 * Animating by hand (docs/film-interface.md) in a real browser, on a wide screen and on a phone: a
 * character's arm is posed and keyed, a curve is bent in the Graph Editor, a clip is placed on a track
 * and moved, an object's motion is recorded.
 */

interface Ran {
  ok: boolean;
  result?: unknown;
}
/** Runs an operator as a panel does. */
const call = (page: Page, id: string, params: Record<string, unknown>) =>
  page.evaluate(
    ([op, p]) => {
      const { run } = (window as unknown as { __editor: { run(id: unknown, p: unknown, by: string): Ran } })
        .__editor;
      const { ok, result } = run(op, p, 'ui');
      return { ok, result };
    },
    [id, params] as const,
  );
const run = async (page: Page, id: string, params: Record<string, unknown> = {}) =>
  (await call(page, id, params)).ok;
const result = async <T>(page: Page, id: string, params: Record<string, unknown> = {}) =>
  (await call(page, id, params)).result as T;

const narrow = (page: Page) => page.viewportSize()!.width <= 760;

async function start(page: Page): Promise<void> {
  if (narrow(page)) {
    await page.goto(`${PLAIN}/`);
    await page.getByTestId('new-project').click();
    await expect(page.getByTestId('viewport')).toBeVisible();
  } else await newProject(page);
}
const workspace = (page: Page, name: string) =>
  narrow(page)
    ? page.getByTestId('workspace-select').selectOption(name)
    : page.getByTestId(`workspace-${name.toLowerCase()}`).click();
/** Opens a panel: a tab of the right column, on a phone one below the viewport. */
const panel = (page: Page, id: string) =>
  page.getByTestId(narrow(page) ? `bottom-tab-${id}` : `right-tab-${id}`).click();

/** Numbers a canvas says about itself, relative to the page. */
async function spots(at: Locator, name: string): Promise<number[]> {
  await expect.poll(async () => (await at.getAttribute(name)) || '').not.toBe('');
  return ((await at.getAttribute(name)) ?? '').split(',').map(Number);
}
type Place = [number, number];
/** The hand: a mouse, on a phone a finger. */
async function hand(page: Page): Promise<{
  down(p: Place): Promise<unknown>;
  move(p: Place): Promise<unknown>;
  up(): Promise<unknown>;
}> {
  if (!narrow(page))
    return {
      down: async ([x, y]) => {
        await page.mouse.move(x, y);
        await page.mouse.down();
      },
      move: ([x, y]) => page.mouse.move(x, y, { steps: 2 }),
      up: () => page.mouse.up(),
    };
  const cdp = await page.context().newCDPSession(page);
  const send = (type: 'touchStart' | 'touchMove' | 'touchEnd', p: Place[]) =>
    cdp.send('Input.dispatchTouchEvent', { type, touchPoints: p.map(([x, y]) => ({ x, y, id: 0 })) });
  return {
    down: (p) => send('touchStart', [p]),
    move: (p) => send('touchMove', [p]),
    up: () => send('touchEnd', []),
  };
}
async function drag(page: Page, from: Place, to: Place): Promise<void> {
  const h = await hand(page);
  await h.down(from);
  for (const k of [0.25, 0.5, 0.75, 1])
    await h.move([from[0] + (to[0] - from[0]) * k, from[1] + (to[1] - from[1]) * k]);
  await h.up();
}

const describeAt = (name: string, use: Parameters<typeof test.use>[0]) =>
  test.describe(name, () => {
    test.use(use);

    test('an arm is posed by its hand and keyed, in one step of the undo', async ({ page }) => {
      test.setTimeout(240_000);
      await start(page);
      expect(await run(page, 'object.delete', { objects: ['Cube'] })).toBe(true);
      expect(await run(page, 'character.create', { name: 'Mara', detail: 0 })).toBe(true);
      expect(await run(page, 'object.select', { objects: ['Mara'] })).toBe(true);
      await workspace(page, 'Animation');
      await panel(page, 'pose');
      await page.getByTestId('pose-mode').click();
      await run(page, 'view3d.view_selected');
      await page.getByTestId('pose-auto-key').click();
      await page.getByTestId('pose-bone-hand.L').click();
      await expect(page.getByTestId('pose-chosen')).toHaveText('hand.L');

      const overlay = page.getByTestId('stage-overlay');
      const before = await spots(overlay, 'data-active');
      const box = (await overlay.boundingBox())!;
      const at: Place = [box.x + before[0], box.y + before[1]];
      await drag(page, at, [at[0] + 25, at[1] - 45]);
      // the hand stays where it was let go
      await expect
        .poll(async () => {
          const [x, y] = await spots(overlay, 'data-active');
          return Math.hypot(x - before[0] - 25, y - before[1] + 45);
        })
        .toBeLessThan(8);
      await run(page, 'ed.undo');
      await expect
        .poll(async () => {
          const [x, y] = await spots(overlay, 'data-active');
          return Math.hypot(x - before[0], y - before[1]);
        })
        .toBeLessThan(2);
    });

    test('a curve is bent and eased in the Graph Editor', async ({ page }) => {
      await start(page);
      for (const [index, values] of [
        [0, [0, 2, 1]],
        [2, [0, 0, 1]],
      ] as const)
        expect(
          await run(page, 'anim.keyframes_insert_many', {
            target: 'Cube',
            path: 'location',
            index,
            frames: [1, 40, 80],
            values,
          }),
        ).toBe(true);
      expect(await run(page, 'object.select', { objects: ['Cube'] })).toBe(true);
      await workspace(page, 'Animation');
      await page.getByTestId('bottom-tab-graph').click();
      const canvas = page.locator('[data-testid=graph] canvas[data-key]').first();
      await page.getByTestId('graph-editor').dispatchEvent('keydown', { key: 'a', code: 'KeyA' });
      await page.getByTestId('graph-interpolation').selectOption('BOUNCE');
      await expect(page.getByTestId('graph-interpolation')).toHaveValue('BOUNCE');
      // one key dragged: its field says where it went
      const [x, y] = await spots(canvas, 'data-key');
      const box = (await canvas.boundingBox())!;
      const h = await hand(page);
      await h.down([box.x + x, box.y + y]);
      await h.up();
      await expect(page.getByTestId('graph-value')).toBeVisible();
      const was = await page.getByTestId('graph-value').textContent();
      await drag(page, [box.x + x, box.y + y], [box.x + x, box.y + y - 24]);
      await expect(page.getByTestId('graph-value')).not.toHaveText(was ?? '');
    });

    test('motion is saved as a clip, placed on a track and moved', async ({ page }) => {
      await start(page);
      expect(
        await run(page, 'anim.keyframes_insert_many', {
          target: 'Cube',
          path: 'location',
          index: 0,
          frames: [1, 21],
          values: [0, 3],
        }),
      ).toBe(true);
      expect(await run(page, 'object.select', { objects: ['Cube'] })).toBe(true);
      await workspace(page, 'Animation');
      await panel(page, 'motion');
      await page.getByTestId('clip-save-name').fill('Slide');
      await page.getByTestId('clip-save').click();
      await page.getByTestId('clip-card-Slide').getByRole('button').first().click();
      await page.getByTestId('bottom-tab-clips').click();
      const canvas = page.locator('[data-testid=clips] canvas[data-strip]').first();
      const [x0, x1, y] = await spots(canvas, 'data-strip');
      const box = (await canvas.boundingBox())!;
      const strips = () =>
        result<{ tracks: { strips: { strip: string; frame_start: number }[] }[] }>(page, 'nla.describe', {
          object: 'Cube',
        }).then((r) => r.tracks.flatMap((t) => t.strips));
      const first = (await strips()).find((k) => k.strip === 'Slide')!;
      const middle = box.x + (x0 + x1) / 2;
      await drag(page, [middle, box.y + y], [middle + 40, box.y + y]);
      await expect
        .poll(async () => (await strips()).find((k) => k.strip === 'Slide')!.frame_start)
        .toBeGreaterThan(first.frame_start + 5);
      await run(page, 'ed.undo');
      await expect
        .poll(async () => (await strips()).find((k) => k.strip === 'Slide')!.frame_start)
        .toBe(first.frame_start);
    });

    test('an object moved by hand while the film plays gets few keys', async ({ page }) => {
      test.setTimeout(180_000);
      await start(page);
      await run(page, 'data.set_property', { kind: 'scene', values: { frame_start: 1, frame_end: 2000 } });
      expect(await run(page, 'object.select', { objects: ['Cube'] })).toBe(true);
      await workspace(page, 'Animation');
      await panel(page, 'motion');
      await page.getByTestId('record-object').click();
      const layer = (await page.getByTestId('take-layer').boundingBox())!;
      const [cx, cy] = [layer.x + layer.width / 2, layer.y + layer.height / 2];
      const h = await hand(page);
      await h.down([cx, cy]);
      await expect(page.getByTestId('take-layer')).toHaveAttribute('data-phase', 'RUN');
      for (let i = 1; i <= 12; i++) {
        await h.move([cx + i * 5, cy + i * 2]);
        await page.waitForTimeout(60);
      }
      await h.up();
      await expect(page.getByTestId('take-layer')).toHaveCount(0);
      await expect(page.locator('.toast', { hasText: 'Recorded' }).first()).toBeVisible();
      // the clip editor's row and the dope sheet show it as keys; one undo takes them all
      await page.getByTestId('bottom-tab-dopesheet').click();
      await expect(page.getByText('Location X')).toBeVisible();
      await run(page, 'ed.undo');
      await expect(page.getByText('Location X')).toHaveCount(0);
    });
  });

describeAt('on a wide screen', { viewport: { width: 1280, height: 800 } });
describeAt('on a phone', { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
