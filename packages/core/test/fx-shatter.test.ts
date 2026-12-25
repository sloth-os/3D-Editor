import { describe, expect, it } from 'vitest';
import {
  SceneDoc,
  SceneEvaluator,
  createCube,
  createEditorState,
  createMesh,
  createOperatorRegistry,
  createTorus,
  createUVSphere,
  type MeshData,
} from '../src';
import { fracture, type FractureOptions } from '../src/fx/shatter/cut';

const OPTS: FractureOptions = {
  pattern: 'CHUNKS',
  pieces: 24,
  seed: 3,
  impact: [0.5, 0, 0.5],
  rough: 0,
  inside: 1,
  thickness: 0.02,
};

/** Volume of the faces whose vertices lie from `a` to `b`. */
function volume(m: MeshData, a = 0, b = Infinity): number {
  let v = 0;
  const at = (i: number) => m.positions.slice(i * 3, i * 3 + 3);
  for (const f of m.faces) {
    if (f[0] < a || f[0] >= b) continue;
    for (let i = 1; i + 1 < f.length; i++) {
      const [x, y, z] = [at(f[0]), at(f[i]), at(f[i + 1])];
      v +=
        x[0] * (y[1] * z[2] - y[2] * z[1]) +
        x[1] * (y[2] * z[0] - y[0] * z[2]) +
        x[2] * (y[0] * z[1] - y[1] * z[0]);
    }
  }
  return v / 6;
}

describe('fracture', () => {
  const things = {
    cube: createCube({ size: 2 }),
    ball: createUVSphere({ segments: 24, ring_count: 12, radius: 1 }),
    ring: createTorus({ major_segments: 24, minor_segments: 10 } as never),
  };

  it('gives solid pieces that together are the mesh, in every pattern', () => {
    for (const mesh of Object.values(things))
      for (const pattern of ['CHUNKS', 'SPLINTERS', 'RADIAL', 'BRICKS'] as const) {
        const f = fracture(mesh, { ...OPTS, pattern })!;
        const n = f.starts.length - 1;
        expect(n).toBeGreaterThan(8);
        expect(n).toBeLessThan(60);
        let sum = 0;
        for (let i = 0; i < n; i++) {
          const v = volume(f.mesh, f.starts[i], f.starts[i + 1]);
          expect(v).toBeGreaterThan(0);
          sum += v;
        }
        expect(sum).toBeCloseTo(volume(mesh), 1);
        // the outside keeps its material, what was inside has its own
        expect(new Set(f.mesh.faceMaterials)).toEqual(new Set([0, 1]));
      }
  });

  it('is a function of its seed, with smaller pieces at the impact', () => {
    const one = fracture(things.cube, { ...OPTS, pieces: 60, impact: [1, 1, 1] })!;
    expect(fracture(things.cube, { ...OPTS, pieces: 60, impact: [1, 1, 1] })).toEqual(one);
    expect(
      fracture(things.cube, { ...OPTS, pieces: 60, impact: [1, 1, 1], seed: 4 })!.mesh.positions,
    ).not.toEqual(one.mesh.positions);
    const near: number[] = [];
    const far: number[] = [];
    for (let i = 0; i + 1 < one.starts.length; i++) {
      const p = one.mesh.positions.slice(one.starts[i] * 3, one.starts[i + 1] * 3);
      const mid = [0, 1, 2].map(
        (k) => p.filter((_, j) => j % 3 === k).reduce((a, b) => a + b, 0) / (p.length / 3),
      );
      const d = Math.hypot(mid[0] - 1, mid[1] - 1, mid[2] - 1);
      (d < 1.2 ? near : d > 2 ? far : []).push(volume(one.mesh, one.starts[i], one.starts[i + 1]));
    }
    const mean = (l: number[]) => l.reduce((a, b) => a + b, 0) / l.length;
    expect(mean(near)).toBeLessThan(mean(far) * 0.6);
  });

  it('gives an open sheet a thickness, and rough faces without opening the pieces', () => {
    const pane = createMesh({ positions: [0, 0, 0, 1, 0, 0, 1, 0, 1, 0, 0, 1], faces: [[0, 1, 2, 3]] });
    const f = fracture(pane, { ...OPTS, pattern: 'RADIAL', impact: [0.5, 0, 0.5] })!;
    expect(volume(f.mesh)).toBeCloseTo(0.02, 3);
    const smooth = fracture(things.cube, OPTS)!;
    const rough = fracture(things.cube, { ...OPTS, rough: 0.15 })!;
    expect(rough.starts.length).toBe(smooth.starts.length);
    expect(rough.mesh.faces.length).toBeGreaterThan(smooth.mesh.faces.length * 3);
    expect(volume(rough.mesh)).toBeCloseTo(8, 1);
  });
});

function yard() {
  const doc = SceneDoc.create({ empty: true });
  const reg = createOperatorRegistry();
  const ctx = {
    doc,
    state: createEditorState(),
    origin: doc.origin,
    source: 'mcp' as const,
    report: () => {},
  };
  const run = (id: string, p?: unknown) => reg.run<Record<string, unknown>>(ctx as never, id, p);
  const ok = (id: string, p?: unknown): Record<string, any> => {
    const r = run(id, p);
    if (!r.ok) throw new Error(r.error);
    return r.result!;
  };
  const mesh = (name: string, m: MeshData, location: [number, number, number]) =>
    doc.addObject({ type: 'MESH', name, data: doc.addMesh(name, m), location });
  mesh(
    'Floor',
    createMesh({ positions: [-9, -9, 0, 9, -9, 0, 9, 9, 0, -9, 9, 0], faces: [[0, 1, 2, 3]] }),
    [0, 0, 0],
  );
  return { doc, ok, run, mesh, ctx };
}

const piecesAt = (doc: SceneDoc, id: string, frame: number, ev = new SceneEvaluator(doc)) => {
  const o = ev.evaluate(frame, { forRender: true }).objects.find((x) => x.id === id)!;
  return { o, p: o.mesh!.positions };
};

describe('fx.shatter', () => {
  it('shows the thing whole, then its pieces, which fall and come to rest on what is there', () => {
    const { doc, ok, mesh } = yard();
    const box = mesh('Box', createCube({ size: 1 }), [0, 0, 2]);
    const r = ok('fx.shatter', { object: 'Box', frame: 10, pieces: 12, force: 2 });
    expect(r.falls_on).toEqual(['Floor']);
    const ev = new SceneEvaluator(doc);
    const seen = (frame: number) => {
      const { objects } = ev.evaluate(frame, { forRender: true });
      return [box, r.pieces_object].map((id) => objects.find((o) => o.id === id)!.renderVisible);
    };
    expect(seen(9)).toEqual([true, false]);
    expect(seen(10)).toEqual([false, true]);
    const { o, p } = piecesAt(doc, r.pieces_object, 200, ev);
    const heights = p.filter((_, i) => i % 3 === 2).map((z) => z + o.worldMatrix[14]);
    expect(Math.min(...heights)).toBeGreaterThan(-0.06);
    expect(Math.max(...heights)).toBeLessThan(1.6);
    // lying still, every frame is the same mesh
    expect(piecesAt(doc, r.pieces_object, 260, ev).o.mesh).toBe(
      piecesAt(doc, r.pieces_object, 270, ev).o.mesh,
    );
  });

  it('is the same at a frame asked for alone, between frames, and wherever in the film it breaks', () => {
    const { doc, ok, mesh } = yard();
    mesh('Box', createCube({ size: 1 }), [0, 0, 1]);
    const { pieces_object: id } = ok('fx.shatter', { object: 'Box', frame: 10, pieces: 10, dust: 0 });
    const played = new SceneEvaluator(doc);
    for (let f = 8; f < 30; f++) piecesAt(doc, id, f, played);
    const last = piecesAt(doc, id, 30, played).p;
    const half = piecesAt(doc, id, 20.5, played).p;
    const { doc: other } = { doc: SceneDoc.fromSnapshot(doc.toSnapshot()) };
    expect(piecesAt(other, id, 30).p).toEqual(last);
    expect(piecesAt(other, id, 20.5).p).toEqual(half);
    const t0 = performance.now();
    ok('fx.shatter', { object: 'Box', frame: 9000, pieces: 10, dust: 0 });
    expect(performance.now() - t0).toBeLessThan(6000);
  });

  it('knocks a hole and leaves the rest of the wall standing', () => {
    const { doc, ok, mesh } = yard();
    const wall = mesh('Wall', createCube({ size: 1 }), [0, 0, 1]);
    doc.updateObject(wall, { scale: [4, 0.2, 2] });
    const r = ok('fx.shatter', { object: 'Wall', kind: 'BRICK', frame: 5, impact: [0, 0, 1], hold: 0.6 });
    const starts = doc.getObject(r.pieces_object)!.modifiers[0].params.starts as number[];
    const [a, b] = [piecesAt(doc, r.pieces_object, 5).p, piecesAt(doc, r.pieces_object, 120).p];
    let stay = 0;
    for (let i = 0; i + 1 < starts.length; i++) {
      const v = starts[i] * 3;
      const moved = Math.hypot(a[v] - b[v], a[v + 1] - b[v + 1], a[v + 2] - b[v + 2]);
      if (moved < 1e-5) stay++;
    }
    const n = starts.length - 1;
    expect(stay).toBeGreaterThan(n * 0.4);
    expect(stay).toBeLessThan(n * 0.95);
  });

  it('takes the motion of what hits it, crumbles in its order, can be done again and undone', () => {
    const { doc, ok, run, mesh } = yard();
    mesh('Box', createCube({ size: 1 }), [0, 0, 0.5]);
    const ball = mesh('Ball', createUVSphere({ segments: 12, ring_count: 6, radius: 0.2 }), [0, 0, 0.5]);
    doc.setFCurve({
      target_type: 'object',
      target_id: ball,
      path: 'location',
      index: 0,
      mute: false,
      extrapolation: 'CONSTANT',
      keyframes: [
        { frame: 1, value: -6, interpolation: 'LINEAR' },
        { frame: 13, value: 0, interpolation: 'LINEAR' },
      ],
    });
    const before = doc.listObjects().length;
    const hit = ok('fx.shatter', { object: 'Box', frame: 12, by: 'Ball', pieces: 8 });
    expect(hit.force).toBeGreaterThan(5);
    expect(hit.impact[0]).toBeCloseTo(-0.5, 5);
    expect(hit.falls_on).toContain('Ball');
    ok('fx.shatter', { object: 'Box', frame: 20, way: 'CRUMBLE', order: 'TOP', seconds: 2, pieces: 8 });
    expect(doc.listObjects().filter((o) => o.name.startsWith('Box Pieces'))).toHaveLength(1);
    ok('fx.remove', { effects: ['Box'] });
    expect(doc.listObjects()).toHaveLength(before);
    expect(doc.listFCurves(doc.findObjectByName('Box')!.id)).toHaveLength(0);
    expect(run('fx.shatter', { object: 'Nobody' }).ok).toBe(false);
  });
});
