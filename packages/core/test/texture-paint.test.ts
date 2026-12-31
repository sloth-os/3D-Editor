import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { createCube, createGrid, createUVSphere } from '../src/mesh/primitives';
import { createEditorState } from '../src/operators/context';
import { createOperatorRegistry } from '../src/operators';
import { SceneDoc } from '../src/doc/scene-doc';
import { SceneEvaluator } from '../src/eval/evaluate';
import { buildRenderBuffers } from '../src/mesh/render-buffers';
import { renderSceneSoftware } from '../src/render';
import { blankPaint, blendTexel, encodePaint, decodePaint, fillHoles } from '../src/paint/pixels';
import { flatUVs, surfaceAtlas } from '../src/paint/surface';
import { drawStroke, packStrokePoints, strokeCoverage, type PaintStroke } from '../src/paint/stroke';
import { maskOf } from '../src/paint/masks';
import { surfaceField } from '../src/paint/bake';
import { unwrapMesh } from '../src/mesh/uv-unwrap';
import type { MeshData } from '../src/mesh/types';

function setup(mesh: MeshData = createCube({ size: 1 })) {
  const doc = SceneDoc.create({ empty: true });
  const registry = createOperatorRegistry();
  const reports: string[] = [];
  const ctx = {
    doc,
    state: createEditorState(),
    origin: doc.origin,
    source: 'mcp' as const,
    report: (_: string, m: string) => void reports.push(m),
  };
  const id = doc.addMesh('Thing', mesh);
  const object = doc.addObject({ name: 'Thing', type: 'MESH', data: id });
  const um = new Y.UndoManager(doc.sharedTypes(), {
    trackedOrigins: new Set([doc.origin]),
    captureTimeout: 0,
  });
  const run = (op: string, p: unknown = {}) => registry.run<any>(ctx as any, op, p);
  const ok = (op: string, p: unknown = {}): any => {
    const r = run(op, p);
    if (!r.ok) throw new Error(`${op}: ${r.error}`);
    return r.result;
  };
  return { doc, id, object, um, run, ok, ctx, reports };
}

const cubeAtlas = (size = 128) => {
  const mesh = unwrapMesh(createCube({ size: 1 }), null, { scale: [1, 1, 1] }).mesh;
  return { mesh, atlas: surfaceAtlas(mesh, flatUVs(mesh.uvs!), size) };
};

const stroke = (o: Partial<PaintStroke> & { at?: number[][]; radius?: number } = {}): PaintStroke => ({
  blend: 'MIX',
  color: [1, 0, 0],
  hardness: 0.5,
  points: packStrokePoints(
    (o.at ?? [[0, -0.5, 0]]).map((at) => ({
      at,
      normal: [0, -1, 0],
      radius: o.radius ?? 0.2,
      strength: 1,
    })),
  ),
  ...Object.fromEntries(Object.entries(o).filter(([k]) => k !== 'at' && k !== 'radius')),
});

describe('pixels of a painting', () => {
  it('blends as shown = below × keep + add', () => {
    const p = blankPaint(2);
    const shown = (i: number, below: number) => (p.keep[i * 3]! / 65535) * below + p.add[i * 3]! / 65535;
    blendTexel(p, 0, 'MIX', 0.5, 0, 0, 0.5);
    expect(shown(0, 0.2)).toBeCloseTo(0.35, 3);
    blendTexel(p, 0, 'MULTIPLY', 0.5, 0, 0, 1);
    expect(shown(0, 0.2)).toBeCloseTo(0.175, 3);
    blendTexel(p, 0, 'LIGHTEN', 0.5, 0, 0, 1);
    expect(shown(0, 0.2)).toBeCloseTo(0.5875, 3);
    blendTexel(p, 0, 'ERASE', 0, 0, 0, 1);
    expect(shown(0, 0.2)).toBeCloseTo(0.2, 4);
    expect(p.keep[3]).toBe(65535);
  });

  it('survives its file, and a damaged one is blank', () => {
    const p = blankPaint(8);
    blendTexel(p, 9, 'MIX', 0.7, 0.3, 0.05, 0.8);
    const back = decodePaint(encodePaint(p), 8);
    for (let k = 0; k < 3; k++) expect(Math.abs(back.add[27 + k]! - p.add[27 + k]!)).toBeLessThan(700);
    expect(encodePaint(back)).toEqual(encodePaint(p));
    expect(decodePaint(new Uint8Array([1, 2, 3]), 8)).toEqual(blankPaint(8));
  });

  it('gives clear pixels the colours round them', () => {
    const data = new Uint8ClampedArray(16 * 16 * 4);
    data.set([200, 100, 50, 255], (5 * 16 + 5) * 4);
    fillHoles(data, 16);
    expect([...data.slice(0, 4)]).toEqual([200, 100, 50, 255]);
  });
});

describe('brush strokes', () => {
  it('cover what is near in space and faces the brush, across seams', () => {
    const { atlas } = cubeAtlas();
    const c = strokeCoverage(
      atlas,
      new Float32Array(
        packStrokePoints([{ at: [0.45, -0.5, 0], normal: [0.7, -0.7, 0], radius: 0.2, strength: 1 }]).slice()
          .buffer,
      ),
      { hardness: 0.5 },
    );
    const sides = new Set(Array.from(c.index, (k) => atlas.face[atlas.tri[k]!]));
    expect(sides.size).toBe(2);
    for (const k of c.index) {
      const d = Math.hypot(
        atlas.position[k * 3]! - 0.45,
        atlas.position[k * 3 + 1]! + 0.5,
        atlas.position[k * 3 + 2]!,
      );
      expect(d).toBeLessThan(0.2);
    }
    // a thin wall: the other side stays clean
    const thin = unwrapMesh(createCube({ size: 1 }), null, { scale: [1, 0.02, 1] }).mesh;
    const wall = surfaceAtlas(thin, flatUVs(thin.uvs!), 128, [1, 0.02, 1]);
    const front = strokeCoverage(
      wall,
      new Float32Array(
        packStrokePoints([{ at: [0, -0.01, 0], normal: [0, -1, 0], radius: 0.2, strength: 1 }]).slice()
          .buffer,
      ),
      { hardness: 0.5 },
    );
    expect(front.index.length).toBeGreaterThan(50);
    for (const k of front.index) expect(wall.position[k * 3 + 1]).toBeLessThan(0);
  });

  it('lie once where they cross themselves, and are the same every time', () => {
    const { atlas } = cubeAtlas();
    const one = blankPaint(128);
    const two = blankPaint(128);
    const s = { color: [1, 1, 1] as [number, number, number] };
    const half = (at: number[][]) => {
      const x = stroke({ ...s, at, hardness: 1 });
      const p = new Float32Array(x.points.slice().buffer);
      for (let i = 7; i < p.length; i += 8) p[i] = 0.5;
      return { ...x, points: new Uint8Array(p.buffer) };
    };
    drawStroke(
      one,
      atlas,
      half([
        [-0.2, -0.5, 0],
        [0.2, -0.5, 0],
      ]),
    );
    drawStroke(
      two,
      atlas,
      half([
        [-0.2, -0.5, 0],
        [0.2, -0.5, 0],
        [-0.2, -0.5, 0],
      ]),
    );
    expect(two.add).toEqual(one.add);
    expect(Math.max(...one.add)).toBeGreaterThan(32000);
    expect(Math.max(...one.add)).toBeLessThan(33500);
  });

  it('are mirrored, softened and smeared', () => {
    const { atlas } = cubeAtlas();
    const weight = (p: { add: Uint16Array }, side: number) => {
      let sum = 0;
      atlas.texels.forEach((t, k) => {
        if (atlas.position[k * 3]! * side > 0) sum += p.add[t * 3]!;
      });
      return sum;
    };
    const p = blankPaint(128);
    drawStroke(p, atlas, stroke({ at: [[0.3, -0.5, 0.1]], radius: 0.1, mirror: true, hardness: 1 }));
    expect(weight(p, -1) / weight(p, 1)).toBeCloseTo(1, 1);
    const sharp = blankPaint(128);
    drawStroke(sharp, atlas, stroke({ hardness: 1 }));
    const most = (q: { add: Uint16Array }) => q.add.filter((x) => x > 65000).length;
    const before = most(sharp);
    drawStroke(sharp, atlas, stroke({ blend: 'SOFTEN', radius: 0.4, hardness: 1 }));
    expect(most(sharp)).toBeLessThan(before);
    const drag = blankPaint(128);
    drawStroke(drag, atlas, stroke({ at: [[-0.2, -0.5, 0]], radius: 0.1, hardness: 1 }));
    expect(weight(drag, 1)).toBe(0);
    drawStroke(
      drag,
      atlas,
      stroke({
        blend: 'SMEAR',
        at: [
          [-0.2, -0.5, 0],
          [0.25, -0.5, 0],
        ],
        radius: 0.1,
      }),
    );
    expect(weight(drag, 1)).toBeGreaterThan(0);
  });
});

describe('masks', () => {
  it('know heights, directions, edges and hollows', () => {
    const { mesh, atlas } = cubeAtlas();
    const at = (m: Float32Array, want: (x: number, y: number, z: number) => boolean) => {
      let sum = 0;
      let n = 0;
      m.forEach((v, k) => {
        const p = [0, 1, 2].map((d) => atlas.position[k * 3 + d]!) as [number, number, number];
        if (want(...p)) {
          sum += v;
          n++;
        }
      });
      return sum / n;
    };
    const low = maskOf(atlas, { below: -0.2, soft: 0.05 });
    expect(at(low, (_x, _y, z) => z < -0.3)).toBeCloseTo(1, 2);
    expect(at(low, (_x, _y, z) => z > 0)).toBe(0);
    const up = maskOf(atlas, { facing: { direction: [0, 0, 1], spread: 0.3 } });
    expect(at(up, (_x, _y, z) => z > 0.499)).toBeCloseTo(1, 2);
    expect(at(up, (_x, y, z) => y < -0.499 && Math.abs(z) < 0.4)).toBe(0);
    const edges = surfaceField(atlas, mesh, 'EDGES', { samples: 24, distance: 0.1 });
    const e = maskOf(atlas, { edges: { at: (t) => edges[t]!, gain: 4 } });
    const nearEdge = (x: number, y: number, z: number) =>
      [x, y, z].filter((v) => Math.abs(v) > 0.48).length > 1;
    const middle = (x: number, y: number, z: number) => [x, y, z].filter((v) => Math.abs(v) > 0.3).length < 2;
    expect(at(e, nearEdge)).toBeGreaterThan(0.6);
    expect(at(e, middle)).toBeLessThan(0.02);
    const hollows = surfaceField(atlas, mesh, 'HOLLOWS', { samples: 24, distance: 0.1 });
    expect(Math.max(...hollows)).toBe(0);
    // noise leaves patches of a mask, not a thinner one
    const rough = maskOf(atlas, { noise: { size: 0.1, amount: 1, seed: 3 } });
    expect(rough.filter((v) => v > 0.9).length).toBeGreaterThan(rough.length * 0.1);
    expect(rough.filter((v) => v < 0.1).length).toBeGreaterThan(rough.length * 0.1);
  });
});

describe('texture.paint_*', () => {
  it('begins a painting on a map of its own, keeps strokes as data, undoes one at a time', () => {
    const { doc, id, um, ok } = setup();
    const before = doc.toSnapshot();
    const own = doc.getMesh(id)!.uvs;
    expect(JSON.stringify(before)).not.toContain('paint');
    const r = ok('texture.paint_stroke', {
      object: 'Thing',
      points: [{ co: [-0.2, -0.5, 0] }, { co: [0.2, -0.5, 0] }],
      radius: 0.1,
      size: 256,
    });
    expect(r).toMatchObject({ object: 'Thing', size: 256, begun: true, strokes: 1, warnings: [] });
    expect(r.painted_area).toBeGreaterThan(0.04);
    expect(doc.getMesh(id)!.uvs).toEqual(own);
    ok('texture.paint_stroke', { object: 'Thing', points: [{ place: [0.5, 0.5] }], radius: 0.05 });
    expect(doc.getMeshPaint(id)!.strokes).toHaveLength(2);
    um.undo();
    expect(doc.getMeshPaint(id)!.strokes).toHaveLength(1);
    um.undo();
    expect(doc.getMeshPaint(id)).toBeNull();
    um.redo();
    um.redo();
    expect(doc.getMeshPaint(id)!.strokes).toHaveLength(2);
    // through a snapshot, and drawn anew: the same pixels
    const copy = SceneDoc.fromSnapshot(doc.toSnapshot());
    expect(copy.getMeshPaint(id)!.pixels().add).toEqual(doc.getMeshPaint(id)!.pixels().add);
  });

  it('two people paint at once', () => {
    const a = setup();
    a.ok('texture.paint_fill', { object: 'Thing', color: '#ffffff', size: 256 });
    const b = SceneDoc.fromUpdate(Y.encodeStateAsUpdate(a.doc.ydoc));
    const s = (x: number) => stroke({ at: [[x, -0.5, 0]], radius: 0.05 });
    a.doc.addPaintStrokes(a.id, [s(-0.2)]);
    b.addPaintStrokes(a.id, [s(0.2)]);
    const fromA = Y.encodeStateAsUpdate(a.doc.ydoc);
    Y.applyUpdate(a.doc.ydoc, Y.encodeStateAsUpdate(b.ydoc));
    Y.applyUpdate(b.ydoc, fromA);
    expect(a.doc.getMeshPaint(a.id)!.strokes).toHaveLength(2);
    expect(b.getMeshPaint(a.id)!.pixels().add).toEqual(a.doc.getMeshPaint(a.id)!.pixels().add);
  });

  it('draws many strokes into the base picture', () => {
    const { doc, id, ok } = setup();
    ok('texture.paint_stroke', { object: 'Thing', points: [{ place: [0, 0] }], size: 256 });
    const s = stroke({ radius: 0.05 });
    doc.addPaintStrokes(
      id,
      Array.from({ length: 47 }, () => s),
    );
    ok('texture.paint_stroke', { object: 'Thing', points: [{ place: [0.4, 0] }] });
    const p = doc.getMeshPaint(id)!;
    expect(p.strokes).toHaveLength(1);
    expect(p.record.base!.byteLength).toBeGreaterThan(100);
  });

  it('fills through masks and says how much', () => {
    const { ok, run, doc, id } = setup();
    const all = ok('texture.paint_fill', { object: 'Thing', color: '#00ff00', size: 256 });
    expect(all.covered).toBe(1);
    const low = ok('texture.paint_fill', {
      object: 'Thing',
      color: '#000000',
      where: { below: 0.25, soft: 0.02 },
    });
    // the bottom and a quarter of four sides
    expect(low.covered).toBeCloseTo(2 / 6, 1);
    expect(low.height).toBeCloseTo(1, 3);
    const either = ok('texture.paint_fill', {
      object: 'Thing',
      color: '#ff0000',
      where: [{ faces: [0] }, { facing: 'UP' }],
    });
    expect(either.covered).toBeGreaterThan(0.15);
    const d = ok('texture.paint_describe', { object: 'Thing' });
    expect(d).toMatchObject({ painted: true, covered: 1, strokes: 0 });
    expect(run('texture.paint_fill', { object: 'Thing', where: { above: 5 } }).error).toMatch(/nothing/);
    expect(run('texture.paint_fill', { object: 'Thing', where: { faces: [99] } }).error).toMatch(/0 … 5/);
    expect(run('texture.paint_fill', { object: 'Thing', where: { material: 'gold' } }).error).toMatch(/gold/);
    ok('texture.paint_gradient', { object: 'Thing', from: '#000000', to: '#ffffff' });
    const p = doc.getMeshPaint(id)!;
    const { atlas, add } = { atlas: p.atlas(), add: p.pixels().add };
    atlas.texels.forEach((t, k) => {
      const z = atlas.position[k * 3 + 2]! + 0.5;
      expect(Math.abs(add[t * 3]! / 65535 - z)).toBeLessThan(0.02);
    });
    ok('texture.paint_clear', { object: 'Thing' });
    expect(doc.getMeshPaint(id)).toBeNull();
  });

  it('refuses what cannot be painted, in words', () => {
    const { run, doc } = setup();
    doc.addObject({ name: 'Nothing', type: 'EMPTY' });
    expect(run('texture.paint_fill', { object: 'Nothing' }).error).toMatch(/paint goes on a mesh/);
    expect(run('texture.paint_fill', { object: 'Nobody' }).error).toMatch(/not found/);
    expect(run('texture.paint_stroke', { object: 'Thing', points: [{}] }).error).toMatch(/exactly one/);
    expect(
      run('texture.paint_stroke', { object: 'Thing', points: [{ place: [0, 0] }], radius: 1e-6 }).error,
    ).toMatch(/texel/);
  });

  it('goes along with its mesh: copies, new faces, modifiers', () => {
    const { doc, id, object, ok, ctx } = setup(createGrid({ x_subdivisions: 4, y_subdivisions: 4, size: 2 }));
    ok('texture.paint_fill', { object: 'Thing', color: '#ff0000', size: 256 });
    const mesh = doc.getMesh(id)!;
    // a face less: the others keep their places
    doc.setMesh(id, {
      ...mesh,
      faces: mesh.faces.slice(1),
      faceMaterials: mesh.faceMaterials.slice(1),
      faceSmooth: mesh.faceSmooth.slice(1),
      uvs: mesh.uvs && mesh.uvs.slice(1),
    });
    const p = doc.getMeshPaint(id)!;
    expect(p.hasGaps()).toBe(false);
    expect(p.uvs.length).toBe(15 * 8);
    // subdivided: every new face lies on the painting
    doc.updateObject(object, {
      modifiers: [
        {
          id: 'm',
          type: 'SUBSURF',
          name: 'S',
          show_viewport: true,
          show_render: true,
          params: { levels: 1, render_levels: 1 },
        },
      ],
    } as any);
    const ev = new SceneEvaluator(doc).evaluate(1).byId.get(object)!;
    expect(ev.mesh!.faces.length).toBe(60);
    expect(ev.mesh!.paint!.uvs.length).toBe(60 * 8);
    expect(Math.min(...ev.mesh!.paint!.uvs)).toBeGreaterThanOrEqual(0);
    ctx.state.selectedIds = [object];
    ctx.state.activeId = object;
    ok('object.duplicate', {});
    const copy = doc.listObjects().find((o) => o.id !== object)!;
    expect(doc.getMeshPaint(copy.data!)!.pixels().add).toEqual(p.pixels().add);
  });

  it('shows in the film renderer and the path tracer, and nothing else changes', () => {
    const { doc, id, ok, ctx } = setup(createUVSphere({ radius: 1 }));
    ok('object.camera_add', { location: [0, -4, 0] });
    const cam = ctx.state.activeId!;
    doc.updateObject(cam, { rotation_euler: [Math.PI / 2, 0, 0] });
    doc.updateScene({ camera: cam } as any);
    ok('object.light_add', { type: 'SUN', location: [0, -4, 3] });
    doc.updateObject(ctx.state.activeId!, { rotation_euler: [1, 0, 0] });
    const shot = () => renderSceneSoftware(doc, { width: 48, height: 48, shading: 'MATERIAL' }).data;
    const plain = shot();
    const buffers = buildRenderBuffers(doc.getMesh(id)!);
    expect('paintUvs' in buffers).toBe(false);
    ok('texture.paint_fill', { object: 'Thing', color: '#ff0000', size: 256 });
    const red = shot();
    const o = (24 * 48 + 24) * 4;
    expect(red[o]! - red[o + 1]!).toBeGreaterThan(80);
    expect(plain[o]).toBe(plain[o + 1]);
    const traced = renderSceneSoftware(doc, { width: 24, height: 24, samples: 4, engine: 'PATHTRACER' });
    const q = (12 * 24 + 12) * 4;
    expect(traced.data[q]! - traced.data[q + 1]!).toBeGreaterThan(60);
    ok('texture.paint_clear', { object: 'Thing' });
    expect(shot()).toEqual(plain);
  });
});
