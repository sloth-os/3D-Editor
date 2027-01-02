import { expect, test, type Locator, type Page } from '@playwright/test';
import { PLAIN, newProject } from './helpers';

/*
 * Contacts that last, by hand (docs/film-interface.md, "Pins"), on a wide screen and on a phone: a hand is
 * pinned where it is, until a frame, its bar is dragged on the Timeline, its mark in the viewport, and it is let go.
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
interface Pin {
  id: string;
  part: string;
  on: string | null;
  at: [number, number, number];
  from: number;
  until: number;
}
const pins = async (page: Page): Promise<Pin[]> =>
  (await call<{ people: { pins: Pin[] }[] }>(page, 'anim.pin_list')).people[0]?.pins ?? [];
const only = async (page: Page) => (await pins(page))[0];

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

    test('a hand is pinned, its time and place are dragged, and it is let go', async ({ page }) => {
      test.setTimeout(240_000);
      if (narrow(page)) {
        await page.goto(`${PLAIN}/`);
        await page.getByTestId('new-project').click();
        await expect(page.getByTestId('viewport')).toBeVisible();
      } else await newProject(page);
      await call(page, 'object.delete', { objects: ['Cube'] });
      await call(page, 'character.create', { name: 'Mara', detail: 0 });
      await call(page, 'object.select', { objects: ['Mara'] });
      if (narrow(page)) await page.getByTestId('workspace-select').selectOption('Animation');
      else await page.getByTestId('workspace-animation').click();
      await panel(page, 'pose');
      await page.getByTestId('pose-mode').click();
      await call(page, 'view3d.view_selected');
      await expect(page.getByTestId('pin-here')).toBeDisabled();
      await page.getByTestId('pose-bone-hand.L').click();

      // here, until frame 30
      await call(page, 'scene.frame_set', { frame: 12 });
      await page.getByTestId('pin-here').click();
      const made = await only(page);
      expect(made).toMatchObject({ part: 'hand.L', on: null });
      const from = page.getByTestId(`pin-from-${made.id}`);
      await expect(from).toBeVisible();

      await expect(page.getByTestId('redo-panel')).toHaveCount(0);
      await call(page, 'scene.frame_set', { frame: 30 });
      await page.getByTestId('pin-until').click();
      expect(await only(page)).toMatchObject({ from: 12, until: 30 });
      await page.screenshot({ path: test.info().outputPath('pose.png') });

      // the mark is grabbed in the viewport: the place goes along
      const overlay = page.getByTestId('stage-overlay');
      await expect.poll(async () => (await overlay.getAttribute('data-pin')) ?? '').not.toBe('');
      const [x, y] = (await overlay.getAttribute('data-pin'))!.split(',').map(Number);
      const box = (await overlay.boundingBox())!;
      await drag(page, [box.x + x, box.y + y], [0, -40]);
      await expect.poll(async () => (await only(page)).at[2]).toBeGreaterThan(made.at[2] + 0.02);
      await call(page, 'ed.undo');
      await expect.poll(async () => (await only(page)).at[2]).toBeCloseTo(made.at[2], 3);

      // its bar: first an end, then the whole
      await call(page, 'anim.pin_update', { actor: 'Mara', from: 40, until: 90 });
      await panel(page, 'pose');
      const bar = page.getByTestId(`pin-bar-${made.id}`).first();
      if (!(await bar.isVisible())) await page.getByTestId('bottom-tab-timeline').click();
      await expect(bar).toBeVisible();
      await page.screenshot({ path: test.info().outputPath('pins.png') });
      await drag(page, await middle(bar.locator('[data-end=until]')), [30, 0]);
      await expect.poll(async () => (await only(page)).until).toBeGreaterThan(92);
      expect((await only(page)).from).toBe(40);
      const { until } = await only(page);
      await drag(page, await middle(bar), [-20, 0]);
      await expect.poll(async () => (await only(page)).from).toBeLessThan(38);
      const moved = await only(page);
      expect(moved.until - moved.from).toBe(until - 40);

      // under the figure in the Graph Editor
      await page.getByTestId('bottom-tab-graph').click();
      const row = page.getByTestId(`graph-pin-${made.id}`);
      await expect(row).toBeVisible();
      await page.screenshot({ path: test.info().outputPath('graph.png') });
      await row.getByRole('button', { name: /^Let go/ }).click();
      await expect.poll(async () => (await pins(page)).length).toBe(0);
      await expect(row).toHaveCount(0);
      await call(page, 'ed.undo');
      await expect(row).toBeVisible();
    });
  });

describeAt('on a wide screen', { viewport: { width: 1440, height: 900 } });
describeAt('on a phone', { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
