import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import {
  SceneDoc,
  SceneEvaluator,
  createCube,
  createEditorState,
  createOperatorRegistry,
  evaluateFCurve,
  type MeshData,
} from '../src';
import { boltLight, boltSchema, strikeFrames } from '../src/fx/energy/bolt';

function setup() {
  const doc = SceneDoc.create({ empty: true });
  const reg = createOperatorRegistry();
  const ctx = {
    doc,
    state: createEditorState(),
    origin: doc.origin,
    source: 'mcp' as const,
    report: () => {},
  };
  const run = (id: string, p?: unknown) => reg.run<Record<string, any>>(ctx as never, id, p);
  const ok = (id: string, p?: unknown): Record<string, any> => {
    const r = run(id, p);
    if (!r.ok) throw new Error(r.error);
    return r.result!;
  };
  const cube = (name: string, size = 1) =>
    doc.addObject({ type: 'MESH', name, data: doc.addMesh(name, createCube({ size })) });
  return { doc, run, ok, cube };
}

function world(doc: SceneDoc, id: string, frame: number, ev = new SceneEvaluator(doc)) {
  const o = ev.evaluate(frame, { forRender: true }).byId.get(id)!;
  expect(o.modifierErrors).toEqual([]);
  const m = o.worldMatrix;
  const p = o.mesh!.positions;
  const points = Array.from({ length: p.length / 3 }, (_, i) =>
    [0, 1, 2].map((k) => m[k] * p[i * 3] + m[4 + k] * p[i * 3 + 1] + m[8 + k] * p[i * 3 + 2] + m[12 + k]),
  );
  return { mesh: o.mesh!, points };
}
const slide = (doc: SceneDoc, id: string, keys: [number, number][]) =>
  doc.setFCurve({
    target_type: 'object',
    target_id: id,
    path: 'location',
    index: 0,
    mute: false,
    extrapolation: 'CONSTANT',
    keyframes: keys.map(([frame, value]) => ({ frame, value, interpolation: 'LINEAR' })),
  });

const area = (m: MeshData): number => {
  let sum = 0;
  const at = (v: number) => [0, 1, 2].map((k) => m.positions[v * 3 + k]);
  for (const f of m.faces)
    for (let i = 1; i + 1 < f.length; i++) {
      const [a, b, c] = [at(f[0]), at(f[i]), at(f[i + 1])];
      const [u, v] = [b.map((x, k) => x - a[k]), c.map((x, k) => x - a[k])];
      sum += Math.hypot(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]) / 2;
    }
  return sum;
};

describe('fx.bolt', () => {
  it('strikes from one place to the other, flares again, and lights the scene as long as it is seen', () => {
    const { doc, ok } = setup();
    const r = ok('fx.bolt', { from: [3, 0, 30], to: [0, 5, 0], frame: 10, seed: 2 });
    expect(world(doc, r.bolt, 9).mesh.faces).toHaveLength(0);
    const { points } = world(doc, r.bolt, 12);
    const far = (q: number[]) =>
      Math.min(...points.map((p) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2])));
    expect(far([3, 0, 30])).toBeLessThan(0.1);
    expect(far([0, 5, 0])).toBeLessThan(0.1);
    expect(world(doc, r.bolt, r.frames[1] + 1).mesh.faces).toHaveLength(0);
    expect(r.lamps).toHaveLength(2);
    const curve = doc.listFCurves().find((c) => c.target_id === doc.getObject(r.lamps[0])!.data)!;
    expect(evaluateFCurve(curve, 8)).toBe(0);
    expect(evaluateFCurve(curve, r.brightest[0])!).toBeGreaterThan(evaluateFCurve(curve, 20)!);
    expect(evaluateFCurve(curve, 40)).toBe(0);
    ok('fx.remove', { effects: ['Lightning'] });
    expect(doc.listObjects()).toEqual([]);
    expect(doc.listFCurves()).toEqual([]);
    expect(doc.listMaterials()).toEqual([]);
  });

  it('comes at several frames in a storm', () => {
    const p = boltSchema.parse({ strikes: 5, frame: 100, length: 240, seed: 3 });
    const at = strikeFrames(p, 24);
    expect(at[0]).toBe(100);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    expect(at[4]).toBeLessThan(340);
    for (const f of at) expect(boltLight(p, f + 2, 24)).toBeGreaterThan(0.3);
  });

  it('stays between two things that move, and is the same at a frame looked at alone', () => {
    const { doc, ok, cube } = setup();
    const a = cube('A');
    const b = cube('B');
    doc.updateObject(b, { location: [2, 0, 1] });
    doc.updateObject(a, { scale: [1, 3, 1] });
    slide(doc, b, [[1, 2], [21, 6]]); // prettier-ignore
    const r = ok('fx.bolt', { kind: 'BEAM', from: 'A', to: 'B', frame: 1, length: null });
    const ev = new SceneEvaluator(doc);
    for (const f of [1, 5, 10]) world(doc, r.bolt, f, ev);
    const { points, mesh } = world(doc, r.bolt, 21, ev);
    expect(Math.max(...points.map((p) => p[0]))).toBeCloseTo(6, 1);
    // round, though the thing it hangs from is drawn long
    const wide = [1, 2].map((k) => Math.max(...points.slice(0, 5).map((p) => p[k])));
    expect(wide[0]).toBeLessThan(0.1);
    expect(world(doc, r.bolt, 21).mesh.positions).toEqual(mesh.positions);
  });
});

describe('fx.trail', () => {
  it('lies where the thing was, and is gone when it rests', () => {
    const { doc, ok, cube } = setup();
    const ball = cube('Ball', 0.2);
    slide(doc, ball, [[1, 0], [25, 12]]); // prettier-ignore
    const r = ok('fx.trail', { object: 'Ball', seconds: 0.5 });
    expect(r.longest_m).toBeCloseTo(6, 0);
    const span = (f: number) => {
      const x = world(doc, r.trail, f).points.map((p) => p[0]);
      return [Math.min(...x), Math.max(...x)];
    };
    const [from, to] = span(20);
    expect(to).toBeCloseTo(9.5, 1);
    expect(from).toBeGreaterThan(3.4);
    expect(from).toBeLessThan(4.2);
    expect(world(doc, r.trail, 80).points).toEqual([]);
    // a jump from one place to another draws no line through the picture
    slide(doc, ball, [[1, 0], [9, 4], [10, 200], [25, 206]]); // prettier-ignore
    expect(span(11)[0]).toBeGreaterThan(199);
    ok('fx.remove', { effects: ['Ball Trail'] });
    expect(doc.listObjects().map((o) => o.name)).toEqual(['Ball']);
  });
});

describe('fx.dissolve', () => {
  it('takes a thing away along a glowing front, or brings it, and gives it back', () => {
    const { doc, ok, run, cube } = setup();
    const box = cube('Box', 2);
    const stored = doc.getObject(box)!;
    const undo = new Y.UndoManager(doc.ydoc, {
      trackedOrigins: new Set([doc.origin]),
      captureTimeout: 0,
    } as never);
    const r = ok('fx.dissolve', { object: 'Box', frame: 10, length: 40, way: 'UP', rough: 0.1 });
    expect(r.vanishes).toEqual([10, 50]);
    const ev = new SceneEvaluator(doc);
    const left = [10, 20, 30, 40, 50].map((f) => area(world(doc, box, f, ev).mesh));
    expect(left[0]).toBeCloseTo(24, 6);
    for (let i = 1; i < left.length; i++) expect(left[i]).toBeLessThan(left[i - 1]);
    expect(left[4]).toBe(0);
    const { mesh, points } = world(doc, box, 30);
    expect(new Set(mesh.faceMaterials)).toEqual(new Set([0, 1]));
    expect(doc.getObject(box)!.material_slots).toHaveLength(2);
    // from below upwards: the top is still there, whole
    expect(Math.min(...points.filter((_, v) => mesh.faces.some((f) => f.includes(v))).map((p) => p[2]))).toBeGreaterThan(-0.4); // prettier-ignore
    expect(mesh.positions).toEqual(world(doc, box, 30, ev).mesh.positions);

    ok('fx.dissolve', { object: 'Box', frame: 10, length: 40, appear: true, sparks: 0 });
    expect(doc.getObject(box)!.modifiers).toHaveLength(1);
    expect(area(world(doc, box, 10).mesh)).toBe(0);
    expect(area(world(doc, box, 60).mesh)).toBeCloseTo(24, 6);
    ok('fx.remove', { effects: ['Box'] });
    const back = doc.getObject(box)!;
    expect(back.modifiers).toEqual([]);
    expect(back.custom_props).toEqual(stored.custom_props);
    expect(doc.listObjects()).toHaveLength(1);
    expect(doc.listMaterials()).toEqual([]);
    for (let i = 0; i < 3; i++) undo.undo();
    expect(doc.getObject(box)).toEqual(stored);
    const bad = run('fx.dissolve', { object: 'Box', way: 'FROM' });
    expect(bad.ok ? '' : bad.error).toMatch(/`from`/);
  });
});
