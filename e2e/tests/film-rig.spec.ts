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

    test('draws a chain of three bones and poses it', async ({ page }) => {
      test.setTimeout(180_000);
      await start(page);
      await ok(page, 'object.select_all', { action: 'SELECT' });
      await ok(page, 'object.delete');
      await ok(page, 'object.armature_add', { name: 'Rig', bone_name: 'Lower', radius: 1 });
      await ok(page, 'view3d.view_axis', { type: 'FRONT' });
      await page.getByTestId('mode-select').selectOption('EDIT_ARMATURE');
      await expect(page.getByTestId('bone-bar')).toBeVisible({ timeout: 60_000 });
      const overlay = page.getByTestId('bones-overlay');
      const joints = async () => {
        const box = (await overlay.boundingBox())!;
        const list = JSON.parse((await overlay.getAttribute('data-joints')) ?? '[]') as [
          string,
          number,
          number,
        ][];
        return new Map(list.map(([name, x, y]): [string, Place] => [name, [box.x + x, box.y + y]]));
      };
      const tip = async (bone: string) => {
        await expect.poll(async () => (await joints()).has(`${bone} TAIL`)).toBe(true);
        return (await joints()).get(`${bone} TAIL`)!;
      };

      // two bones grow, each out of the tip of the one before
      await page.getByTestId('bone-grow').click();
      const first = await tip('Lower');
      await drag(page, [first, [first[0] + 30, first[1] - 30], [first[0] + 60, first[1] - 60]]);
      const second = await tip('Lower.001');
      expect(Math.hypot(second[0] - first[0] - 60, second[1] - first[1] + 60)).toBeLessThan(6);
      await drag(page, [second, [second[0] + 30, second[1]], [second[0] + 60, second[1]]]);
      const third = await tip('Lower.002');
      expect(Math.hypot(third[0] - second[0] - 60, third[1] - second[1])).toBeLessThan(6);
      // the bar names the last one
      const name = page.getByTestId('bone-bar-name');
      await name.fill('Hand');
      await name.press('Enter');
      await tip('Hand');

      // a joint is dragged: both bones that meet there follow
      await page.getByTestId('bone-tool-select').click();
      await drag(page, [second, [second[0] - 10, second[1] - 10], [second[0] - 20, second[1] - 20]]);
      const moved = await tip('Lower.001');
      expect(Math.hypot(moved[0] - second[0] + 20, moved[1] - second[1] + 20)).toBeLessThan(6);
      await ok(page, 'ed.undo');
      await expect.poll(async () => Math.abs((await tip('Lower.001'))[0] - second[0])).toBeLessThan(2);

      if (narrow(page)) {
        // two fingers move the view, one of them on a joint
        await drag(
          page,
          [second, [second[0], second[1] - 40]],
          [
            [second[0] - 80, second[1]],
            [second[0] - 80, second[1] - 40],
          ],
        );
        await expect.poll(async () => (await tip('Lower.001'))[1]).toBeLessThan(second[1] - 20);
        await drag(
          page,
          [
            [second[0], second[1] - 40],
            [second[0], second[1]],
          ],
          [
            [second[0] - 80, second[1] - 40],
            [second[0] - 80, second[1]],
          ],
        );
      }

      // posed: the hand is led, the bones follow
      await page.getByTestId('mode-select').selectOption('POSE');
      const posed = page.getByTestId('stage-overlay');
      await expect(posed).toBeVisible({ timeout: 60_000 });
      const [hx, hy] = [(second[0] + third[0]) / 2, second[1]];
      await drag(page, [[hx, hy]]); // (a tap on the bone)
      const lead = async () => {
        const box = (await posed.boundingBox())!;
        const [x, y] = ((await posed.getAttribute('data-active')) ?? '').split(',').map(Number);
        return [box.x + x, box.y + y] as Place;
      };
      await expect(posed).toHaveAttribute('data-active', /,/);
      const from = await lead();
      await drag(page, [from, [from[0], from[1] + 20], [from[0] - 15, from[1] + 45]]);
      await expect.poll(async () => (await lead())[1] - from[1]).toBeGreaterThan(20);
      await ok(page, 'ed.undo');
      await expect.poll(async () => Math.abs((await lead())[1] - from[1])).toBeLessThan(2);
    });
  });

describeAt('on a wide screen', { viewport: { width: 1280, height: 800 } });
describeAt('on a phone', { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
