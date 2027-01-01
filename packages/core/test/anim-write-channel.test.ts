import { describe, expect, it } from 'vitest';
import { writeChannel } from '../src/anim/properties';

const block = () => ({
  location: [0, 0, 0],
  hide_render: false,
  pose: {
    bones: { 'Arm.L': { rotation_euler: [0, 0, 0], scale: [1, 1, 1] }, Leg: { rotation_euler: [1, 1, 1] } },
  },
  constraints: [{ name: 'Look', influence: 0.5, params: { depth: 3 } }],
  custom_props: { smile: 0 },
});

const writes: [string, number, number][] = [
  ['location', 1, 2],
  ['location', 2, 3],
  ['hide_render', 0, 1],
  ['pose.bones["Arm.L"].rotation_euler', 0, 0.4],
  ['pose.bones["Arm.L"].rotation_euler', 2, 0.6],
  ['pose.bones["Arm.L"].scale', 2, 2],
  ['pose.bones["Arm.L"].stretch', 0, 7],
  ['pose.bones["Nobody"].rotation_euler', 0, 1],
  ['constraints["Look"].influence', 0, 1],
  ['constraints["Look"].depth', 0, 9],
  ['constraints["None"].influence', 0, 1],
  ['custom_props["smile"]', 0, 1],
  ['custom_props["frown"]', 0, 1],
  ['nothing', 0, 1],
  ['nothing["x"]', 0, 1],
];

describe('channels written one after the other', () => {
  it('give the same with and without the set of copies, and leave what was read as it was', () => {
    const stored = block();
    const [plain, kept]: Record<string, unknown>[] = [{ ...stored }, { ...stored }];
    const own = new Set<object>();
    for (const [path, index, value] of writes) {
      writeChannel(plain, path, index, value);
      writeChannel(kept, path, index, value, own);
      expect(kept, path).toEqual(plain);
    }
    expect(stored).toEqual(block());
    expect((kept.pose as typeof stored.pose).bones.Leg).toBe(stored.pose.bones.Leg);
  });
});
