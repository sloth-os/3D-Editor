import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { createCube, createUVSphere } from '../src/mesh/primitives';
import { createEditorState } from '../src/operators/context';
import { createOperatorRegistry } from '../src/operators';
import { SceneDoc } from '../src/doc/scene-doc';
import { SceneEvaluator } from '../src/eval/evaluate';
import { LivePainting, RestFinder, liftBrush, type StrokeStyle } from '../src/paint/live-stroke';
import { rememberDrawn } from '../src/paint/mesh-paint';
import { SurfaceRays } from '../src/paint/surface-rays';
import { STROKE_POINT, type StrokePoint } from '../src/paint/stroke';
import { decodeFloat32 } from '../src/mesh/shape-keys';
import type { MeshData } from '../src/mesh/types';

/* The brush of the viewport: what is shown while it moves is what is stored. */

function setup(mesh: MeshData = createUVSphere({ radius: 0.5, segments: 24, ring_count: 12 })) {
  const doc = SceneDoc.create({ empty: true });
  const registry = createOperatorRegistry();
  const id = doc.addMesh('Ball', mesh);
  const object = doc.addObject({ name: 'Ball', type: 'MESH', data: id });
  const ctx = {
    doc,
    state: createEditorState(),
    origin: doc.origin,
    source: 'ui' as const,
    report: () => {},
  };
  const ok = (op: string, p: unknown = {}): any => {
    const r = registry.run<any>(ctx as any, op, p);
    if (!r.ok) throw new Error(`${op}: ${r.error}`);
    return r.result;
  };
  const um = new Y.UndoManager(doc.sharedTypes(), {
    trackedOrigins: new Set([doc.origin]),
    captureTimeout: 0,
  });
  // (a first stroke begins the painting)
  ok('texture.paint_stroke', { object, size: 256, points: [{ place: [0.5, 0.5] }], color: '#2050c0' });
  return { doc, id, object, ok, um };
}

/** A way over the front of a ball. */
const way = (n: number, r = 0.08): StrokePoint[] =>
  Array.from({ length: n }, (_, i) => {
    const a = -1 + (2 * i) / Math.max(1, n - 1);
    const b = 0.5 * Math.sin(3 * a);
    const at = [Math.sin(a) * Math.cos(b), -Math.cos(a) * Math.cos(b), Math.sin(b)];
    return { at: at.map((x) => x * 0.5), normal: at, radius: r * (0.6 + 0.4 * Math.cos(a)), strength: 0.8 };
  });

const params = (s: { points: Uint8Array } & StrokeStyle) => {
  const f = decodeFloat32(s.points);
  return {
    blend: s.blend,
    hardness: s.hardness,
    grain: s.grain ?? 0,
    ...(s.cell ? { cell: s.cell } : {}),
    mirror: !!s.mirror,
    points: Array.from({ length: f.length / STROKE_POINT }, (_, i) => {
      const o = i * STROKE_POINT;
      return {
        rest: [f[o], f[o + 1], f[o + 2]],
        normal: [f[o + 3], f[o + 4], f[o + 5]],
        radius: f[o + 6],
        strength: Math.min(1, f[o + 7]!),
      };
    }),
  };
};

const styles: StrokeStyle[] = [
  { blend: 'MIX', color: [1, 0, 0], hardness: 0.3 },
  { blend: 'MULTIPLY', color: [1, 0, 0], hardness: 0.8, grain: 0.6, cell: 0.05 },
  { blend: 'ERASE', color: [1, 0, 0], hardness: 0, mirror: true },
  { blend: 'SOFTEN', color: [1, 0, 0], hardness: 0.3 },
  { blend: 'SMEAR', color: [1, 0, 0], hardness: 0.3, mirror: true },
];
describe('a stroke while it is drawn', () => {
  it.each(styles)('is the one that is stored: $blend', (style) => {
    const { doc, id, object, ok } = setup();
    ok('texture.paint_gradient', { object, from: '#ff0000', to: '#00ff00' });
    const live = new LivePainting(doc.getMeshPaint(id)!);
    live.begin(style);
    const p = way(40);
    for (let i = 0; i < p.length; i += 7) live.add(p.slice(i, i + 7));
    const { stroke: s } = live.end()!;
    expect(s.points.byteLength).toBe(40 * STROKE_POINT * 4);
    ok('texture.paint_stroke', { object, ...params(s), color: '#ff0000' });
    const stored = doc.getMeshPaint(id)!.pixels();
    expect(live.pixels.keep).toEqual(stored.keep);
    expect(live.pixels.add).toEqual(stored.add);
    // and from the file, drawn from the beginning
    const again = SceneDoc.fromUpdate(doc.encodeState()).getMeshPaint(id)!.pixels();
    expect(again.add).toEqual(stored.add);
  });

  it('is taken back without a trace, and the next one starts from there', () => {
    const { doc, id } = setup();
    const before = doc.getMeshPaint(id)!.pixels();
    const live = new LivePainting(doc.getMeshPaint(id)!);
    live.begin(styles[0]!);
    expect(live.add(way(20)).length).toBeGreaterThan(50);
    expect(live.pixels.add).not.toEqual(before.add);
    expect(live.cancel().length).toBeGreaterThan(50);
    expect(live.pixels.add).toEqual(before.add);
    expect(live.pixels.keep).toEqual(before.keep);
    live.begin(styles[0]!);
    expect(live.end()).toBeNull();
  });

  it('paints nothing between places where the brush was lifted', () => {
    const { doc, id, object, ok } = setup(createCube({ size: 1 }));
    ok('texture.paint_clear', { object });
    ok('texture.paint_stroke', { object, size: 256, points: [{ place: [-0.9, -0.9] }], radius: 0.01 });
    const live = new LivePainting(doc.getMeshPaint(id)!);
    const at = (x: number): StrokePoint => ({
      at: [x, -0.5, 0.2],
      normal: [0, -1, 0],
      radius: 0.05,
      strength: 1,
    });
    const painted = (x: number) => {
      let sum = 0;
      live.atlas.texels.forEach((t, k) => {
        const P = live.atlas.position;
        if (Math.abs(P[k * 3]! - x) < 0.02 && Math.abs(P[k * 3 + 2]! - 0.2) < 0.02 && P[k * 3 + 1]! < -0.49)
          sum += live.pixels.add[t * 3]!;
      });
      return sum;
    };
    live.begin(styles[0]!);
    live.add([at(-0.3), ...liftBrush(at(-0.3), at(0.3))]);
    expect(painted(-0.3)).toBeGreaterThan(0);
    expect(painted(0.3)).toBeGreaterThan(0);
    expect(painted(0)).toBe(0);
  });
});

describe('a stroke that a viewport has drawn', () => {
  it('is not drawn again, is taken back and comes again', () => {
    const { doc, id, object, ok, um } = setup();
    const first = doc.getMeshPaint(id)!;
    const live = new LivePainting(first);
    const cold = () => SceneDoc.fromUpdate(doc.encodeState()).getMeshPaint(id)!.pixels();
    for (const style of styles) {
      live.begin(style);
      live.add(way(30));
      const drawn = live.end()!;
      const before = doc.getMeshPaint(id)!;
      rememberDrawn(before, drawn);
      ok('texture.paint_stroke', { object, ...params(drawn.stroke), color: '#ff0000' });
      const now = doc.getMeshPaint(id)!;
      expect(now.step).toMatchObject({ from: before.key, index: drawn.patch.index });
      expect(live.follow(now)).toBe(true);
    }
    expect(doc.getMeshPaint(id)!.pixels()).toEqual(cold());
    for (const redo of [false, false, false, true, true]) {
      if (redo) um.redo();
      else um.undo();
      const now = doc.getMeshPaint(id)!;
      expect(live.follow(now)).toBe(true);
      expect(now.pixels()).toEqual(cold());
      expect(live.pixels.add).toEqual(now.pixels().add);
    }
  });
});

describe('places on a posed mesh', () => {
  it('are hit by rays, face by face', () => {
    const { doc, id } = setup();
    const mesh = doc.getMesh(id)!;
    const rays = new SurfaceRays(mesh, [2, 0, 0, 0, 0, 2, 0, 0, 0, 0, 2, 0, 5, 0, 0, 1]);
    const hit = rays.hit([5.2, -9, 0.3], [0, 1, 0])!;
    expect(hit.distance).toBeCloseTo(9 - Math.sqrt(1 - 0.04 - 0.09), 1);
    expect(hit.normal[1]).toBeLessThan(-0.8);
    const xs = mesh.faces[hit.face]!.map((v) => mesh.positions[v * 3]! * 2 + 5);
    expect(Math.min(...xs)).toBeLessThanOrEqual(5.2);
    expect(Math.max(...xs)).toBeGreaterThanOrEqual(5.2);
    expect(rays.hit([9, -9, 0], [0, 1, 0])).toBeNull();
  });

  it('are found on the surface at rest, also under a modifier that makes faces', () => {
    const { doc, id, object } = setup();
    const paint = doc.getMeshPaint(id)!;
    const rest = doc.getMesh(id)!;
    const moved: MeshData = { ...rest, positions: rest.positions.map((x, i) => (i % 3 === 2 ? x + 2 : x)) };
    const mid = (m: MeshData, f: number) =>
      [0, 1, 2].map((d) => m.faces[f]!.reduce((n, v) => n + m.positions[v * 3 + d]!, 0) / m.faces[f]!.length);
    const found = new RestFinder(paint.atlas(), rest, moved, null).find(60, mid(moved, 60))!;
    mid(rest, 60).forEach((x, d) => expect(found.at[d]).toBeCloseTo(x, 2));
    const out = found.normal[0] * found.at[0] + found.normal[1] * found.at[1] + found.normal[2] * found.at[2];
    expect(out).toBeGreaterThan(0.4);

    doc.updateObject(object, {
      modifiers: [{ id: 'm', type: 'SUBSURF', name: 'S', show_viewport: true, show_render: true, levels: 1 }],
    } as never);
    const shown = new SceneEvaluator(doc).evaluate(1).byId.get(object)!.mesh!;
    expect(shown.faces.length).toBeGreaterThan(rest.faces.length);
    const finer = new RestFinder(paint.atlas(), rest, shown, shown.paint!.uvs);
    const p = mid(shown, 300);
    const there = finer.find(300, p)!;
    expect(Math.hypot(...p.map((x, d) => x - there.at[d]!))).toBeLessThan(0.04);
  });
});
