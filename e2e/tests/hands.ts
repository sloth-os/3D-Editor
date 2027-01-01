import { expect, type Page } from '@playwright/test';
import { SceneDoc } from '@3d-editor/core';
import { PLAIN, decodePng, newProject, viewportDrawn, type RgbaImage } from './helpers';

/* What a hand does in a test: a mouse on a wide screen, fingers on a phone. */

export const narrow = (page: Page) => page.viewportSize()!.width <= 760;
export const run = (page: Page, id: string, params: Record<string, unknown> = {}) =>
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
export const told = <T>(page: Page, id: string, params: Record<string, unknown> = {}) =>
  page.evaluate(
    ([op, p]) =>
      (
        window as unknown as { __editor: { run(a: unknown, b: unknown, by: string): { result: unknown } } }
      ).__editor.run(op, p, 'ui').result,
    [id, params] as const,
  ) as Promise<T>;

/** The project as it is stored now. */
export const docOf = async (page: Page): Promise<SceneDoc> =>
  SceneDoc.fromUpdate(
    Uint8Array.from(
      await page.evaluate(() => [
        ...(window as unknown as { __editor: { snapshot(): Uint8Array } }).__editor.snapshot(),
      ]),
    ),
  );

export type Place = [number, number];
/** A mouse, or fingers: `way` starts where they touch. */
export async function drag(page: Page, ...ways: Place[][]): Promise<void> {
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
export async function seen(page: Page, [x, y]: Place): Promise<{ r: number; g: number; b: number }> {
  await page.mouse.move(2, 2);
  await viewportDrawn(page);
  const img = decodePng(await page.screenshot({ scale: 'css' }));
  return mean(img, x - 4, y - 4, 8, 8);
}
export function mean(img: RgbaImage, x0: number, y0: number, w: number, h: number) {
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

export async function start(page: Page): Promise<void> {
  if (narrow(page)) {
    await page.goto(`${PLAIN}/`);
    await page.getByTestId('new-project').click();
    await expect(page.getByTestId('viewport')).toBeVisible();
  } else await newProject(page);
}
