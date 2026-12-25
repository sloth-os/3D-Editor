import { expect, test, type Page } from '@playwright/test';
import { PLAIN, newProject } from './helpers';

/*
 * Every operator by hand, files brought in and the media browser (docs/film-interface.md), in a real
 * browser on a wide screen and on a phone.
 */

type Hook = {
  __editor: { run(id: unknown, p: unknown, by: string): { ok: boolean; result?: unknown } };
};
const run = (page: Page, id: string, params: Record<string, unknown> = {}) =>
  page.evaluate(
    ([op, p]) => JSON.stringify((window as unknown as Hook).__editor.run(op, p, 'ui').result ?? null),
    [id, params] as const,
  );
const overflow = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

/** Drops files on what `selector` names; each is made in the page. */
const drop = (page: Page, selector: string, files: { name: string; make: 'webp' | 'wav' | string }[]) =>
  page.evaluate(
    async ([sel, list]) => {
      const data = new DataTransfer();
      for (const f of list) {
        let body: BlobPart = f.make;
        if (f.make === 'webp') {
          const c = document.createElement('canvas');
          c.width = 96;
          c.height = 64;
          const g = c.getContext('2d')!;
          g.fillStyle = '#c8553d';
          g.fillRect(0, 0, 96, 64);
          g.fillStyle = '#f2c14e';
          for (let y = 0; y < 4; y++)
            for (let x = 0; x < 6; x++) if ((x + y) % 2) g.fillRect(x * 16, y * 16, 16, 16);
          body = (await new Promise<Blob | null>((r) => c.toBlob(r, 'image/webp')))!;
        } else if (f.make === 'wav') {
          const n = 24000;
          const v = new DataView(new ArrayBuffer(44 + n * 2));
          const word = (at: number, t: string) =>
            [...t].forEach((ch, i) => v.setUint8(at + i, ch.charCodeAt(0)));
          word(0, 'RIFF');
          v.setUint32(4, 36 + n * 2, true);
          word(8, 'WAVEfmt ');
          v.setUint32(16, 16, true);
          v.setUint16(20, 1, true);
          v.setUint16(22, 1, true);
          v.setUint32(24, 24000, true);
          v.setUint32(28, 48000, true);
          v.setUint16(32, 2, true);
          v.setUint16(34, 16, true);
          word(36, 'data');
          v.setUint32(40, n * 2, true);
          for (let i = 0; i < n; i++)
            v.setInt16(44 + i * 2, Math.sin(i / 8) * 20000 * Math.exp(-i / 6000), true);
          body = v.buffer;
        }
        data.items.add(new File([body], f.name));
      }
      const el = document.querySelector(sel)!;
      const box = el.getBoundingClientRect();
      const at = { clientX: box.x + box.width / 2, clientY: box.y + box.height / 2 };
      for (const type of ['dragover', 'drop'])
        el.dispatchEvent(new DragEvent(type, { dataTransfer: data, bubbles: true, cancelable: true, ...at }));
    },
    [selector, files] as const,
  );

const SCRIPT = 'INT. ATTIC - DAY\n\nMira finds a kite.\n\nMIRA\nLook at this.\n';

test.describe('on a wide screen', () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test('an operator is found, filled in, run, changed and closed with the keyboard', async ({ page }) => {
    await newProject(page);
    await page.getByTestId('viewport').hover();
    await page.keyboard.press('F3');
    await page.getByTestId('palette-input').fill('add effect');
    await page.keyboard.press('Enter');
    const form = page.getByTestId('operator-window');
    await expect(form).toHaveRole('dialog');
    await page.getByTestId('op-preset').selectOption('campfire');
    await page.getByTestId('op-run').click();
    await expect(page.getByTestId('op-answer')).toBeVisible();
    // the panel that adjusts the last operation stays out of the picture: the form does it
    await expect(page.getByTestId('redo-panel')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(form).toHaveCount(0);
    await expect(page.getByTestId('redo-panel')).toHaveCount(0);
  });

  test('files dropped on the page and on the cut are in the project, and the browser of media shows them', async ({
    page,
  }) => {
    await newProject(page);
    await drop(page, '[data-testid=viewport]', [
      { name: 'tiles.webp', make: 'webp' },
      { name: 'bell.wav', make: 'wav' },
      { name: 'kite.fountain', make: SCRIPT },
    ]);
    await expect
      .poll(async () =>
        JSON.parse(await run(page, 'film.media'))
          .items.map((x: { name: string }) => x.name)
          .sort(),
      )
      .toEqual(['bell', 'tiles']);
    await run(page, 'desk.shot_add', { name: 'One', frame_start: 1, frame_end: 120 });
    await page.getByTestId('workspace-edit').click();
    await expect(page.getByTestId('edit-canvas')).toBeVisible();
    await drop(page, '[data-testid=edit-canvas]', [{ name: 'chime.wav', make: 'wav' }]);
    await expect
      .poll(async () => JSON.parse(await run(page, 'film.media', { kind: 'SOUND' })).unused)
      .toBe(1);

    await page.getByTestId('bottom-tab-media').click();
    const browser = page.getByTestId('media-browser');
    await expect(browser.getByRole('listitem')).toHaveCount(3);
    const tiles = browser.locator('[data-name=tiles]');
    await expect(tiles).toContainText('96 × 64');
    await expect(tiles).toContainText('Not used');
    await expect(browser.locator('[data-name=chime]')).toContainText('Strip');
    await tiles.getByTestId('media-rename').click();
    await page.getByTestId('media-name').fill('Kitchen tiles');
    await page.keyboard.press('Enter');
    await browser.locator('[data-name="Kitchen tiles"]').getByTestId('media-to-film').click();
    await expect(browser.locator('[data-name="Kitchen tiles"]')).toContainText('Strip');
    await browser.getByTestId('media-remove-unused').click();
    await expect(browser.getByRole('listitem')).toHaveCount(2);
  });

  test('menus work with the arrow keys, windows keep the focus', async ({ page }) => {
    await newProject(page);
    await page.getByTestId('menu-button-file').focus();
    await page.keyboard.press('ArrowDown');
    const menu = page.getByRole('menu');
    await expect(menu).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(menu.locator('.menu-item.hover')).toHaveText(/New/);
    await page.keyboard.press('e');
    await expect(menu.locator('.menu-item.hover')).toHaveText(/Export/);
    await page.keyboard.press('ArrowRight');
    await expect(page.getByRole('menu')).toHaveCount(2);
    await page.keyboard.press('Escape');
    await expect(page.getByRole('menu')).toHaveCount(1);
    await page.keyboard.press('Escape');
    await expect(page.getByRole('menu')).toHaveCount(0);
    await expect(page.getByTestId('menu-button-file')).toBeFocused();
  });
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test('the tools, the form of an operator and the media fit the screen', async ({ page }) => {
    await newProject(page, PLAIN, { empty: true });
    await drop(page, '[data-testid=viewport]', [
      { name: 'tiles.webp', make: 'webp' },
      { name: 'bell.wav', make: 'wav' },
    ]);
    await page.getByTestId('workspace-select').selectOption('Story');
    await page.getByTestId('bottom-tab-media').click();
    await expect(page.getByTestId('media-browser').getByRole('listitem')).toHaveCount(2);
    expect(await overflow(page)).toBe(0);
    await page.getByTestId('workspace-select').selectOption('FX');
    await page.getByTestId('bottom-tab-tools').click();
    await page.getByTestId('tools-fx.add-open').click();
    await expect(page.getByTestId('tools-fx.add-preset')).toBeVisible();
    await page.getByText('All settings…').first().click();
    const form = await page.getByTestId('operator-window').boundingBox();
    expect(form!.x).toBeGreaterThanOrEqual(0);
    expect(form!.x + form!.width).toBeLessThanOrEqual(390);
    expect(form!.y + form!.height).toBeLessThanOrEqual(844);
    expect(await overflow(page)).toBe(0);
  });
});
