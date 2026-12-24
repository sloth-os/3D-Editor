import { describe, expect, it } from 'vitest';
import type { FCurve } from '../src/index';
import { fxScene } from './fx-helpers';

const meshOf = (scene: { objects: any[] }, id: string) => scene.objects.find((o) => o.id === id)!;
const box = (o: any) => {
  const [lo, hi] = [
    [Infinity, Infinity, Infinity],
    [-Infinity, -Infinity, -Infinity],
  ];
  const [p, m] = [o.mesh.positions as number[], o.worldMatrix as number[]];
  for (let i = 0; i < p.length; i += 3)
    for (let k = 0; k < 3; k++) {
      const v = m[k] * p[i] + m[4 + k] * p[i + 1] + m[8 + k] * p[i + 2] + m[12 + k];
      lo[k] = Math.min(lo[k], v);
      hi[k] = Math.max(hi[k], v);
    }
  return { lo, hi };
};
const line = (id: string, index: number, keys: [number, number][]): FCurve => ({
  target_type: 'object',
  target_id: id,
  path: 'location',
  index,
  keyframes: keys.map(([frame, value]) => ({ frame, value, interpolation: 'LINEAR' })),
  extrapolation: 'CONSTANT',
  mute: false,
});

describe('fx.rope_add', () => {
  it('hangs between two places as deep as its length lets it, the same however a frame is reached', () => {
    const { ok, at, cold } = fxScene();
    const r = ok('fx.rope_add', { from: { at: [0, 0, 3] }, to: { at: [2, 0, 3] }, length: 2.4 });
    const b = box(meshOf(at(3), r.rope));
    expect(b.lo[0]).toBeCloseTo(0, 1);
    expect(b.hi[0]).toBeCloseTo(2, 1);
    // a parabola of that length hangs 0.55 m through
    expect(b.lo[2]).toBeGreaterThan(2.3);
    expect(b.lo[2]).toBeLessThan(2.55);
    for (let f = 4; f < 30; f += 5) at(f);
    expect(meshOf(at(12), r.rope).mesh.positions).toEqual(meshOf(cold(12), r.rope).mesh.positions);
  });

  it('swings a load to the other side and gives it back when it is removed', () => {
    const { ok, at, doc } = fxScene();
    ok('mesh.primitive_cube_add', { size: 0.3, location: [5, 0, 1] });
    const cube = doc.listObjects()[0];
    const r = ok('fx.rope_add', {
      kind: 'CHAIN',
      from: { at: [0, 0, 3] },
      length: 1,
      load: cube.name,
      swing: 40,
      swing_heading: 0,
    });
    expect(doc.getObject(cube.id)!.hide_render).toBe(true);
    const x = [1, 13, 25].map((f) => {
      const b = box(meshOf(at(f), r.rope));
      return b.hi[0] + b.lo[0];
    });
    expect(x[0]).toBeGreaterThan(0.4);
    // half a swing of a metre takes a second
    expect(x[2]).toBeLessThan(-0.3);
    // it does not get longer
    expect(box(meshOf(at(13), r.rope)).lo[2]).toBeGreaterThan(3 - 1 - 0.3 - 0.12);
    ok('fx.remove', { effects: [r.rope] });
    expect(doc.listObjects().map((o) => o.id)).toEqual([cube.id]);
    expect(doc.getObject(cube.id)!.hide_render).toBe(false);
  });

  it('goes along with what it is tied to; a balloon stays above the hand', () => {
    const { ok, at, doc } = fxScene();
    const hand = doc.addObject({ type: 'EMPTY', name: 'Hand', location: [0, 0, 1] });
    doc.setFCurve(
      line(hand, 0, [
        [1, 0],
        [10, 0],
        [34, 2],
      ]),
    );
    const r = ok('fx.rope_add', { kind: 'BALLOON', from: { object: 'Hand' } });
    expect(r.tied_to).toEqual(['Hand']);
    const still = box(meshOf(at(9), r.rope));
    expect(still.hi[2]).toBeGreaterThan(2.3);
    const moving = box(meshOf(at(30), r.rope));
    // the string starts at the hand, the balloon trails behind
    expect(moving.hi[0]).toBeGreaterThan(1.6);
    expect(moving.lo[0]).toBeLessThan(1.55);
    expect(moving.lo[2]).toBeGreaterThan(0.9);
  });

  it('builds a bridge with planks, and says what does not go', () => {
    const { ok, run, at } = fxScene();
    const r = ok('fx.rope_add', { kind: 'BRIDGE', from: { at: [0, 0, 2] }, to: { at: [6, 0, 2] }, width: 1 });
    const o = meshOf(at(2), r.rope);
    const planks = o.mesh.faceMaterials.filter((m: number) => m === 1).length / 6;
    expect(planks).toBe(Math.round(r.length / (0.24 * 1.12)));
    const b = box(o);
    expect(b.hi[1] - b.lo[1]).toBeGreaterThan(1);
    expect(b.hi[1] - b.lo[1]).toBeLessThan(1.3);
    expect(run('fx.rope_add', { kind: 'BRIDGE', from: { at: [0, 0, 1] } }).error).toMatch(/needs `to`/);
    expect(run('fx.rope_add', { from: { at: [0, 0, 1] }, to: { at: [3, 0, 1] }, length: 2 }).error).toMatch(
      /ends are 3\.00 m apart/,
    );
    expect(run('fx.rope_add', { from: {} }).error).toMatch(/`from` needs/);
  });
});

describe('fx.soft_add', () => {
  const ball = () => {
    const s = fxScene();
    s.ok('mesh.primitive_ico_sphere_add', { subdivisions: 3, radius: 0.3, location: [0, 0, 1.2] });
    return { ...s, id: s.doc.listObjects()[0].id };
  };

  it('falls, is pressed flat, comes back and keeps its volume', () => {
    const { ok, at, cold, id } = ball();
    ok('fx.soft_add', { object: id });
    let [flat, tall] = [Infinity, 0];
    for (let f = 1; f <= 60; f++) {
      const b = box(meshOf(at(f), id));
      expect(b.lo[2]).toBeGreaterThan(-0.005);
      expect(b.lo.concat(b.hi).every(Number.isFinite)).toBe(true);
      flat = Math.min(flat, b.hi[2] - b.lo[2]);
      if (f > 40) tall = Math.max(tall, b.hi[2] - b.lo[2]);
    }
    expect(flat).toBeLessThan(0.45);
    expect(flat).toBeGreaterThan(0.12);
    expect(tall).toBeGreaterThan(0.5);
    expect(meshOf(cold(40), id).mesh.positions).toEqual(meshOf(at(40), id).mesh.positions);
  });

  it('is moved by its animation until it is let go, and flies on with that speed', () => {
    const { ok, at, doc, id } = ball();
    doc.setFCurve(
      line(id, 0, [
        [1, 0],
        [11, 2],
      ]),
    );
    ok('fx.soft_add', { object: id, kind: 'RUBBER', start: 10, floor: null });
    const x = (f: number) => {
      const b = box(meshOf(at(f), id));
      return (b.lo[0] + b.hi[0]) / 2;
    };
    expect(x(6)).toBeCloseTo(1, 3);
    // 0.2 m a frame
    expect(x(16) - x(10)).toBeGreaterThan(1);
    expect(x(16) - x(10)).toBeLessThan(1.3);
  });

  it('wobbles on what holds it, and is hard again when removed', () => {
    const { ok, run, at, doc, id } = ball();
    doc.setFCurve(
      line(id, 0, [
        [1, 0],
        [5, 0],
        [9, 0.8],
      ]),
    );
    ok('fx.soft_add', { object: id, held: 'BOTTOM' });
    const off = (f: number) => {
      const b = box(meshOf(at(f), id));
      return b.lo[0] + b.hi[0];
    };
    // its top is left behind, then swings over
    expect(Math.abs(off(4))).toBeLessThan(0.02);
    expect(off(8)).toBeLessThan(1.2);
    expect(run('fx.soft_add', { object: id }).error).toMatch(/already/);
    ok('fx.cloth_update', { cloth: id, wobble: 8 });
    ok('fx.remove', { effects: [id] });
    expect(doc.getObject(id)!.modifiers).toHaveLength(0);
  });
});
