import { expect, test, type Page } from '@playwright/test';
import { drag, narrow, run, seen, start, told, type Place } from './hands';

/*
 * Skeletons and skins by hand (docs/film-interface.md, "Weight Paint", "Armature Edit Mode") in a real
 * browser, with a mouse on a wide screen and with fingers on a phone.
 */

const ok = async (page: Page, id: string, params: Record<string, unknown> = {}) =>
  expect(await run(page, id, params), id).toBe('ok');

/** The middle of the viewport's picture. */
async function middle(page: Page): Promise<Place> {
  const box = (await page.getByTestId('viewport').boundingBox())!;
  return [box.x + box.width / 2, box.y + box.height / 2];
}

const describeAt = (name: string, use: Parameters<typeof test.use>[0]) =>
  test.describe(name, () => {
    test.use(use);

    test('paints a weight and bends the bone', async ({ page }) => {
      test.setTimeout(180_000);
      await start(page);
      // a post that stands on two bones, all of it held by the lower one
      await ok(page, 'object.select_all', { action: 'SELECT' });
      await ok(page, 'object.delete');
      await ok(page, 'mesh.primitive_grid_add', { x_subdivisions: 12, y_subdivisions: 24, size: 1 });
      await ok(page, 'object.rename', { name: 'Post' });
      await ok(page, 'object.transform_set', { rotation_euler: [Math.PI / 2, 0, 0], location: [0, 0, 1] });
      await ok(page, 'object.armature_add', { name: 'Rig', bone_name: 'Lower', radius: 1 });
      await ok(page, 'armature.bone_add', {
        object: 'Rig',
        name: 'Upper',
        parent: 'Lower',
        use_connect: true,
        tail: [0, 0, 2],
      });
      await ok(page, 'object.select', { objects: ['Post', 'Rig'], active: 'Rig' });
      await ok(page, 'object.parent_set', { type: 'ARMATURE_NAME' });
      await ok(page, 'object.vertex_group_set_weights', {
        object: 'Post',
        group: 'Lower',
        weights: new Array(13 * 25).fill(1),
      });
      await ok(page, 'object.select', { objects: ['Post'], active: 'Post' });
      await ok(page, 'view3d.view_axis', { type: 'FRONT' });
      await ok(page, 'view3d.view_selected');
      await page.getByTestId('mode-select').selectOption('WEIGHT_PAINT');
      await expect(page.getByTestId('weight-size')).toBeVisible({ timeout: 60_000 });
      await page.getByTestId('weight-bone-list').selectOption('Upper');

      const [x, y] = await middle(page);
      const at: Place = [x + 55, y - 40]; // (beside the bone)
      const before = await seen(page, at);
      const held = async () =>
        (
          await told<{ groups: { name: string; vertices: number }[] }>(page, 'object.vertex_group_describe', {
            object: 'Post',
          })
        ).groups.find((g) => g.name === 'Upper')?.vertices ?? 0;
      expect(await held()).toBe(0);
      await drag(page, [
        [x - 30, y - 40],
        [x, y - 40],
        [x + 40, y - 40],
        [x + 80, y - 40],
      ]);
      const some = await held();
      expect(some).toBeGreaterThan(4);
      // no weight is blue, some is green to red
      const after = await seen(page, at);
      expect(before.b - before.g).toBeGreaterThan(20);
      expect(after.g).toBeGreaterThan(before.g + 40);

      if (!narrow(page)) {
        await page.mouse.move(...at);
        const shown = page.locator('[data-testid=brush-overlay][data-vertex]');
        await expect(shown).toHaveCount(1);
        const told = JSON.parse((await shown.getAttribute('data-vertex'))!) as { weights: object };
        expect(Object.keys(told.weights).sort()).toEqual(['Lower', 'Upper']);
      }

      // bent for a look: the skin moves, the pose that is stored does not
      await page.getByTestId('weight-axis').click();
      await page.getByTestId('weight-axis').click();
      const bend = page.getByTestId('weight-bend');
      await bend.fill('90');
      const bent = await seen(page, at);
      const far = Math.abs(bent.r - after.r) + Math.abs(bent.g - after.g) + Math.abs(bent.b - after.b);
      expect(far).toBeGreaterThan(20);
      await page.getByTestId('weight-straight').click();
      await expect(bend).toHaveValue('0');

      await ok(page, 'ed.undo');
      expect(await held()).toBe(0);
    });
  });

describeAt('on a wide screen', { viewport: { width: 1280, height: 800 } });
describeAt('on a phone', { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
