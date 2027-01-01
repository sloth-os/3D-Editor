import { expect, test, type Page } from '@playwright/test';
import { PLAIN, newProject } from './helpers';

/*
 * A part of a shot's picture is corrected in the Look panel (docs/film-interface.md, "Look"), on a wide
 * screen and on a phone: an area is added, dragged over the picture, shown in red, switched off and on.
 */

interface Editor {
  run(id: string, p: unknown, by: string): { ok: boolean; result?: unknown };
}
const run = (page: Page, id: string, params: Record<string, unknown> = {}) =>
  page.evaluate(
    ([op, p]) => (window as unknown as { __editor: Editor }).__editor.run(op as string, p, 'ui').ok,
    [id, params] as const,
  );
const narrow = (page: Page) => page.viewportSize()!.width <= 760;

/** Mean red, green and blue about a place of the picture, in shares of its size. */
const colourAt = (page: Page, x: number, y: number) =>
  page.locator('[data-testid=look-picture] canvas').evaluate(
    (el, [u, v]) => {
      const c = el as HTMLCanvasElement;
      const d = c
        .getContext('2d')!
        .getImageData(Math.round(u * c.width) - 2, Math.round(v * c.height) - 2, 5, 5).data;
      return [0, 1, 2].map((k) => d.reduce((a, n, i) => a + (i % 4 === k ? n : 0), 0) / 25);
    },
    [x, y],
  );
const sum = (c: number[]) => c[0] + c[1] + c[2];

for (const [title, viewport] of [
  ['on a wide screen', { width: 1280, height: 800 }],
  ['on a phone', { width: 390, height: 844 }],
] as const)
  test.describe(title, () => {
    test.use({ viewport, hasTouch: viewport.width < 760 });

    test('an area of the picture is made brighter where it is dragged to', async ({ page }) => {
      test.setTimeout(240_000);
      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(e.message));
      if (narrow(page)) {
        await page.goto(`${PLAIN}/`);
        await page.getByTestId('new-project').click();
        await expect(page.getByTestId('viewport')).toBeVisible();
      } else await newProject(page);
      expect(await run(page, 'mesh.primitive_plane_add', { size: 60 })).toBe(true);
      expect(await run(page, 'desk.shot_add', { name: '1-010' })).toBe(true);
      if (narrow(page)) await page.getByTestId('workspace-select').selectOption('Lighting');
      else await page.getByTestId('workspace-lighting').click();
      await page.getByTestId(narrow(page) ? 'bottom-tab-look' : 'right-tab-look').click();
      const picture = page.getByTestId('look-picture');
      await expect(picture).toHaveAttribute('data-ready', 'yes', { timeout: 120_000 });
      const plain = await colourAt(page, 0.25, 0.75);

      // added, it lies in the middle and is shown in red
      await page.getByTestId('look-correction-add').selectOption('area');
      const area = page.getByTestId('look-area');
      await expect(area).toBeVisible();
      await expect
        .poll(async () => {
          const [r, g] = await colourAt(page, 0.5, 0.5);
          return r - g;
        })
        .toBeGreaterThan(50);

      // dragged to the lower left, and the red off
      await picture.scrollIntoViewIfNeeded();
      const b = (await picture.boundingBox())!;
      await page.mouse.move(b.x + b.width * 0.5, b.y + b.height * 0.5);
      await page.mouse.down();
      await page.mouse.move(b.x + b.width * 0.25, b.y + b.height * 0.75, { steps: 5 });
      await page.mouse.up();
      await page.getByTestId('look-correction-mask').click();
      const slider = page.getByTestId('look-correction-exposure');
      await slider.scrollIntoViewIfNeeded();
      await slider.click();
      await page.keyboard.press('ControlOrMeta+a');
      await page.keyboard.type('-2');
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('look-correction')).toContainText('−2 stops');
      await expect.poll(async () => sum(await colourAt(page, 0.25, 0.75))).toBeLessThan(sum(plain) * 0.75);

      // the picture stays in sight above what is set
      await expect(picture).toBeInViewport({ ratio: 0.9 });

      // nothing sticks out of the page or the panel
      const out = await page.getByTestId('look-panel').evaluate((el) => {
        const right = el.getBoundingClientRect().right + 1;
        return {
          page: document.documentElement.scrollWidth - innerWidth,
          out: [...el.querySelectorAll('button, select, input, canvas, label')]
            .filter((x) => x.getBoundingClientRect().width > 0 && x.getBoundingClientRect().right > right)
            .map((x) => x.outerHTML.slice(0, 80)),
        };
      });
      expect(out).toEqual({ page: 0, out: [] });
      if (process.env.SHOTS)
        await page.screenshot({ path: `${process.env.SHOTS}/look-${viewport.width}.png` });

      // off and gone
      await page.getByTestId('look-correction-on-Area').click();
      await expect
        .poll(async () => Math.abs(sum(await colourAt(page, 0.25, 0.75)) - sum(plain)))
        .toBeLessThan(3);
      await page.getByLabel('Remove Area').click();
      await expect(page.getByTestId('look-correction')).toHaveCount(0);
      expect(errors).toEqual([]);
    });
  });
