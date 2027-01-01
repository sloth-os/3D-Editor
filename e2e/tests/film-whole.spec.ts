import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import { PLAIN } from './helpers';

/*
 * A whole film made in one go (docs/film-interface.md, "A new film"), in the background while the page
 * stays usable; then its rhythm, an end for a shot, what a thing is made of, and the cut list.
 */

const overflow = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

/** The shots of a ready story, by the dialog alone; the project is a new one. */
async function makeShots(page: Page): Promise<void> {
  await page.goto(`${PLAIN}/`);
  await page
    .getByRole('button', { name: /new film/i })
    .first()
    .click();
  await expect(page.getByTestId('new-film')).toBeVisible();
  await page.getByTestId('new-film-mystery').check();
  await page.getByTestId('new-film-title').fill('Who Sings?');
  await page.getByTestId('new-film-to').selectOption('SHOTS');
  expect(await overflow(page)).toBe(0);
  await page.getByTestId('new-film-make').click();
  await expect(page.getByTestId('background-run')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('background-run')).toHaveCount(0, { timeout: 150_000 });
  // without a graphics card the first picture of two whole sets holds the page for 15 to 20 s
  await expect(page.getByTestId('edit-timeline')).toBeVisible({ timeout: 90_000 });
}

/** A shot goes into black as a circle that closes, chosen on the timeline and set in its panel. */
async function endInACircle(page: Page): Promise<void> {
  const canvas = page.getByTestId('edit-canvas');
  const b = (await canvas.boundingBox())!;
  const ending = page.getByTestId('shot-ending');
  await canvas.click({ position: { x: b.width * 0.5, y: 29 + 30 } });
  const clip = page.getByTestId('bottom-tab-clip');
  await ((await clip.isVisible()) ? clip : page.getByTestId('right-tab-clip')).click();
  await page.getByText('How it ends').click();
  await ending.selectOption('IRIS');
  await expect(page.getByTestId('shot-ending-center')).toBeVisible();
  await expect(ending).toHaveValue('IRIS');
}

test.describe('on a wide screen', () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  test('a story becomes a cut that can be judged, changed and handed on', async ({ page }) => {
    test.setTimeout(300_000);
    await makeShots(page);

    // what comes next stands beside it: one step is done by the editor, another leads to its place
    await expect(page.getByTestId('step-voices')).toContainText('Next');
    await page.getByTestId('step-make-look').click();
    await expect(page.getByTestId('operator-window')).toBeVisible();
    await page.keyboard.press('Escape');
    await page.getByTestId('step-make-titles').click();
    await expect(page.getByTestId('step-titles')).toHaveAttribute('data-state', 'done', { timeout: 60_000 });
    await page.getByTestId('step-music').getByText('The music').click();
    await expect(page.getByTestId('bottom-tab-mixer')).toHaveClass(/open/);
    await page.getByTestId('bottom-tab-edit').click();

    await page.getByTestId('main-tab-overview').click();
    await page.getByTestId('overview-rhythm').click();
    await expect(page.getByTestId('rhythm')).toContainText('a shot');

    await endInACircle(page);

    await page.getByTestId('workspace-deliver').click();
    await page.getByText('For other programs').click();
    await page.getByTestId('film-text-kind').selectOption('EDL');
    const [file] = await Promise.all([
      page.waitForEvent('download'),
      page.getByTestId('film-text-save').click(),
    ]);
    const edl = await readFile((await file.path())!, 'utf8');
    expect(edl).toMatch(/^TITLE: Who Sings/i);
    expect(edl.match(/^\d{3} /gm)!.length).toBeGreaterThan(3);
  });
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test('a film is made and given another end', async ({ page }) => {
    test.setTimeout(300_000);
    await makeShots(page);
    expect(await overflow(page)).toBe(0);
    await endInACircle(page);
    expect(await overflow(page)).toBe(0);
    await page.getByTestId('menu-button-help').tap();
    await page.getByText('Steps of a Film').tap();
    await expect(page.getByTestId('step-voices')).toBeInViewport();
    expect(await overflow(page)).toBe(0);
  });
});
