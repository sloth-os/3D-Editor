import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import {
  SceneDoc,
  bisect,
  convexHullOf,
  countInconsistentEdges,
  createCube,
  createEditorState,
  createMesh,
  createOperatorRegistry,
  createUVSphere,
  decodeFloat32,
  emptySelection,
  encodeFloat32,
  faceArea,
  gridFill,
  loopToRegion,
  regionToLoop,
  selectAllElements,
  selectSimilar,
  selectionFromFaces,
  symmetrize,
  transformPoint3,
  validateMesh,
  type MeshData,
  type OperatorContext,
  type Vec3,
} from '../src';
import { expectSound, totalArea, withPlainTexture } from './modelling-fixture';

/*
 * Places where tools of Edit Mode once left doubled faces, folded faces, wrong distances or lost weights.
 */

function editing(mesh: MeshData, placed: { scale?: Vec3; rotation_euler?: Vec3; location?: Vec3 } = {}) {
  const doc = SceneDoc.create({ empty: true });
  const reg = createOperatorRegistry();
  const ctx: OperatorContext = {
    doc,
    state: createEditorState(),
    origin: doc.origin,
    source: 'test',
    report: () => undefined,
  };
  const run = (id: string, p?: unknown): Record<string, any> => {
    const r = reg.run(ctx, id, p);
    if (!r.ok) throw new Error(`${id}: ${r.error}`);
    return r.result as Record<string, any>;
  };
  const data = doc.addMesh('T', mesh);
  const id = doc.addObject({ type: 'MESH', name: 'T', data, ...placed });
  run('object.select', { objects: ['T'] });
  run('object.mode_set', { mode: 'EDIT' });
  const now = (): MeshData => doc.getMesh(data)!;
  /** The vertices where they are in the world. */
  const world = (): Vec3[] => {
    const p = now().positions;
    const m = doc.worldMatrix(id);
    return Array.from({ length: p.length / 3 }, (_, v) =>
      transformPoint3(m, [p[v * 3], p[v * 3 + 1], p[v * 3 + 2]]),
    );
  };
  return { doc, ctx, run, data, id, now, world };
}

const doubled = (m: MeshData): number =>
  m.faces.length - new Set(m.faces.map((f) => [...f].sort((a, b) => a - b).join())).size;
const distance = (a: Vec3, b: Vec3): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

describe('faces that are there already', () => {
  it('stay on a hull, with their texture and material', () => {
    const ball = withPlainTexture(createUVSphere({ segments: 8, ring_count: 6 }));
    ball.faceMaterials = ball.faces.map((_, i) => i % 3);
    for (const deleteUnused of [true, false]) {
      const r = convexHullOf(ball, selectAllElements(ball), { deleteUnused, joinTriangles: false });
      expect(doubled(r.mesh)).toBe(0);
      expectSound(r.mesh, true);
      expect(r.mesh.faces).toHaveLength(ball.faces.length);
      expect(r.hull_faces).toBe(ball.faces.length);
      expect(new Set(r.mesh.faceMaterials)).toEqual(new Set([0, 1, 2]));
      expect(r.mesh.uvs).toEqual(ball.uvs);
    }
  });

  it('stay on a hull as bent quads, which it has as two triangles', () => {
    // a cube with one corner of its top bulging out a little
    const m = createCube();
    const top = m.positions.findIndex((x, i) => i % 3 === 2 && x > 0);
    m.positions[top] *= 1.01;
    for (const deleteUnused of [true, false]) {
      const r = convexHullOf(m, selectAllElements(m), { deleteUnused });
      expect(validateMesh(r.mesh)).toEqual([]);
      const keys = r.mesh.faces.map((f) => [...f].sort().join());
      expect(new Set(keys).size).toBe(keys.length);
      expect(r.hull_faces).toBe(r.selection.faces.size);
      for (const f of m.faces) expect(keys).toContain([...f].sort().join());
    }
  });

  it('are replaced on a hull when they look inwards', () => {
    const cube = createCube();
    cube.faces = cube.faces.map((f, i) => (i === 2 ? f.slice().reverse() : f));
    const r = convexHullOf(cube, selectAllElements(cube));
    expectSound(r.mesh, true);
    expect(r.mesh.faces).toHaveLength(6);
  });

  it('are not filled again', () => {
    const plate = createMesh({ positions: [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0], faces: [[0, 1, 2, 3]] });
    expect(() => gridFill(plate, selectAllElements(plate))).toThrow(/fills this loop/);
  });
});

describe('symmetrize', () => {
  /** A U standing on its back: the plane x = 0 passes through both arms. */
  const u = createMesh({
    positions: [-1, 0, 0, 1, 0, 0, 1, 1, 0, -0.5, 1, 0, -0.5, 2, 0, 1, 2, 0, 1, 3, 0, -1, 3, 0].map(Number),
    faces: [[0, 1, 2, 3, 4, 5, 6, 7]],
  });

  it('cuts a concave face into clean parts', () => {
    const r = symmetrize(withPlainTexture(u), emptySelection(), 'POSITIVE_X');
    expect(validateMesh(r.mesh)).toEqual([]);
    // both arms, and nothing on the plane between them
    expect(totalArea(r.mesh)).toBeCloseTo(4, 9);
    expect(r.mesh.faces).toHaveLength(4);
    for (let f = 0; f < 4; f++) expect(faceArea(r.mesh, f)).toBeCloseTo(1, 9);
    expect(countInconsistentEdges(r.mesh)).toBe(0);
  });

  it('does not weld two corners of a face to one vertex of its surroundings', () => {
    // a very narrow face, selected, whose mirror image meets one vertex of the unselected face
    const m = createMesh({
      positions: [-1, 0, 0, -0.5, 0, 0, -0.5, 0.00008, 0, -1, 0.00008, 0, 0.5, 0, 0, 1, 1, 0, 0.5, 1, 0],
      faces: [
        [0, 1, 2, 3],
        [4, 5, 6],
      ],
    });
    const r = symmetrize(m, selectionFromFaces(m, [0]), 'NEGATIVE_X');
    expect(validateMesh(r.mesh)).toEqual([]);
  });

  it('opens a half that is closed in the middle, and keeps a wall that stands there', () => {
    const half = bisect(withPlainTexture(createCube()), emptySelection(), {
      co: [0, 0, 0],
      no: [1, 0, 0],
      fill: true,
      clearOuter: true,
    }).mesh;
    const r = symmetrize(half, emptySelection(), 'NEGATIVE_X');
    expectSound(r.mesh, true);
    expect(totalArea(r.mesh)).toBeCloseTo(24, 9);
    // a sheet in the mirror plane with a shelf on one side
    const wall = createMesh({
      positions: [0, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 1, 2, 0, 0, 2, -1, 0, 1, -1, 1, 1],
      faces: [
        [0, 1, 2, 3],
        [3, 2, 4, 5],
        [3, 6, 7, 2],
      ],
    });
    expect(symmetrize(wall, emptySelection(), 'NEGATIVE_X').mesh.faces).toHaveLength(4);
  });

  it('warns when the image lies over faces that were not selected', () => {
    const e = editing(createCube());
    e.run('mesh.select_mode', { type: 'FACE' });
    const side = e.now().faces.findIndex((f) => f.every((v) => e.now().positions[v * 3] < 0));
    e.run('mesh.select_elements', { faces: [side] });
    expect(e.run('mesh.symmetrize').warnings).toHaveLength(1);
    const all = editing(createCube());
    expect(all.run('mesh.symmetrize').warnings).toEqual([]);
  });

  it('cuts wires at the plane', () => {
    const m = createMesh({ positions: [-1, 0, 0, 3, 0, 1], looseEdges: [0, 1] });
    const r = symmetrize(m, emptySelection(), 'NEGATIVE_X');
    expect(validateMesh(r.mesh)).toEqual([]);
    expect(r.mesh.looseEdges).toHaveLength(4);
    expect(Math.max(...r.mesh.positions.filter((_, i) => i % 3 === 0))).toBeCloseTo(1, 9);
  });
});

it('a cut that only touches a face leaves no cap without area', () => {
  // two triangles that meet the plane in one line, there and back
  const m = createMesh({
    positions: [0, 0, 0, 1, 0, 0, 0.5, 0, 1, 0.5, 0, -1],
    faces: [
      [0, 1, 2],
      [1, 0, 3],
      [2, 1, 0],
    ],
  });
  const r = bisect(m, emptySelection(), { co: [0, 0, 0], no: [0, 0, 1], fill: true, clearInner: true });
  r.mesh.faces.forEach((_, f) => expect(faceArea(r.mesh, f)).toBeGreaterThan(1e-6));
});

describe('metres are metres of the world in a stretched object', () => {
  const placed = { scale: [4, 0.5, 2] as Vec3, rotation_euler: [0.3, 0.2, 0.5] as Vec3 };

  it('for the distance of offset loops', () => {
    const s = editing(createCube(), placed);
    s.run('mesh.select_mode', { type: 'EDGE' });
    s.run('mesh.select_elements', { edges: [s.now().faces[0].slice(0, 2)] });
    const [a, b] = s.now().faces[0];
    const line = s.world();
    s.run('mesh.offset_edge_loops_slide', { distance: 0.1 });
    expectSound(s.now(), true);
    const ends = s
      .world()
      .slice(8)
      .map((p) => Math.min(distance(p, line[a]), distance(p, line[b])));
    expect(ends.length).toBeGreaterThanOrEqual(4);
    for (const d of ends) expect(d).toBeCloseTo(0.1, 6);
  });

  it('for a circle, which is round in the world', () => {
    const s = editing(createUVSphere({ segments: 12, ring_count: 8 }), placed);
    s.run('mesh.select_mode', { type: 'EDGE' });
    s.run('mesh.select_elements', { edges: [s.now().faces[30].slice(0, 2)] });
    s.run('mesh.loop_select', { edge: s.now().faces[30].slice(0, 2) });
    const r = s.run('mesh.looptools_circle', { radius: 0.7 });
    expect(r.loops).toBe(1);
    const ring = [...s.ctx.state.meshSelection.verts].map((v) => s.world()[v]);
    const mid = ring
      .reduce((c, p) => [c[0] + p[0], c[1] + p[1], c[2] + p[2]], [0, 0, 0])
      .map((x) => x / ring.length) as Vec3;
    if (ring.length === 12) for (const p of ring) expect(distance(p, mid)).toBeCloseTo(0.7, 6);
    else expect(ring.length).toBeGreaterThan(2);
  });

  it('for shrink and fatten with an even offset, mirrored objects as well', () => {
    for (const sx of [4, -4]) {
      const s = editing(createCube(), { scale: [sx, 0.5, 2] });
      const size = (): number[] =>
        [0, 1, 2].map(
          (k) => Math.max(...s.world().map((p) => p[k])) - Math.min(...s.world().map((p) => p[k])),
        );
      const before = size();
      s.run('mesh.select_all', { action: 'SELECT' });
      s.run('transform.shrink_fatten', { value: 0.1, use_even_offset: true });
      size().forEach((x, k) => expect(x - before[k]).toBeCloseTo(0.2, 6));
    }
  });

  it('for the threshold of a bisect', () => {
    const s = editing(createCube(), { scale: [1, 1, 100] });
    s.run('mesh.select_all', { action: 'DESELECT' });
    const top = Math.max(...s.world().map((p) => p[2]));
    // 1 cm under the top is farther than 5 mm, so the plane cuts
    const r = s.run('mesh.bisect', { plane_co: [0, 0, top - 0.01], threshold: 0.005 });
    expect(r.faces_cut).toBe(4);
  });
});

describe('weights and shape keys', () => {
  const weighted = () => {
    const s = editing(createCube());
    const w = Float32Array.from({ length: 8 }, (_, i) => i / 8);
    s.doc.setVertexGroups(s.data, [{ name: 'Arm', weights: encodeFloat32(w) }]);
    const key = Float32Array.from(s.now().positions, (x, i) => (i % 3 === 2 ? x + 1 : x));
    s.doc.setShapeKeys(s.data, [
      {
        name: 'Up',
        data: encodeFloat32(key),
        value: 0,
        slider_min: 0,
        slider_max: 1,
        mute: false,
        relative_key: '',
      },
    ]);
    return s;
  };
  const weights = (doc: SceneDoc, mesh: string): number[] => [
    ...decodeFloat32(doc.getVertexGroups(mesh)[0].weights),
  ];

  it('go with both parts when a piece is made an object of its own', () => {
    const s = weighted();
    s.run('mesh.select_mode', { type: 'FACE' });
    s.run('mesh.select_all', { action: 'DESELECT' });
    s.run('mesh.select_box', { min: [-9, -9, 0.9], max: [9, 9, 9] });
    const before = s.world();
    const [part] = s.run('mesh.separate', { type: 'SELECTED' }).objects as string[];
    const partMesh = s.doc.getObject(part)!.data!;
    for (const mesh of [s.data, partMesh]) {
      const m = s.doc.getMesh(mesh)!;
      const w = weights(s.doc, mesh);
      expect(w).toHaveLength(m.positions.length / 3);
      // every vertex has the weight of the vertex that was in its place
      w.forEach((x, v) => {
        const at = before.findIndex((p) => distance(p, m.positions.slice(v * 3, v * 3 + 3) as Vec3) < 1e-9);
        expect(x).toBeCloseTo(at / 8, 6);
      });
      expect(decodeFloat32(s.doc.getShapeKeys(mesh)[0].data)).toHaveLength(m.positions.length);
    }
  });

  it('follow a move, as they follow the other tools, in one undo step', () => {
    const s = weighted();
    const undo = new Y.UndoManager(s.doc.sharedTypes(), {
      trackedOrigins: new Set([s.doc.origin]),
      captureTimeout: 0,
    });
    const before = s.now();
    s.run('mesh.select_all', { action: 'SELECT' });
    const r = s.run('transform.translate', { value: [0, 3, 0] });
    expect(r).toMatchObject({ moved_vertices: 8, farthest: 3 });
    const key = decodeFloat32(s.doc.getShapeKeys(s.data)[0].data);
    s.now().positions.forEach((x, i) => expect(key[i]).toBeCloseTo(i % 3 === 2 ? x + 1 : x, 5));
    expect(undo.undoStack).toHaveLength(1);
    undo.undo();
    expect(s.now()).toEqual(before);
  });
});

it('says that a filled cut without a cleared side leaves a wall inside', () => {
  const s = editing(createCube());
  s.run('mesh.select_all', { action: 'DESELECT' });
  const r = s.run('mesh.bisect', { use_fill: true });
  expect(r.warnings.join()).toMatch(/wall inside/);
});

describe('select similar', () => {
  /** A strip of quads, each a little wider than the one before. */
  const strip = (n: number): MeshData => {
    const positions: number[] = [];
    let x = 0;
    for (let i = 0; i <= n; i++) {
      positions.push(x, 0, 0, x, 1, 0);
      x += 1 + i;
    }
    return createMesh({
      positions,
      faces: Array.from({ length: n }, (_, i) => [2 * i, 2 * i + 2, 2 * i + 3, 2 * i + 1]),
    });
  };

  it('finds numbers near any of the chosen, at least and at most', () => {
    const m = strip(10);
    const pick = (faces: number[], compare: 'EQUAL' | 'GREATER' | 'LESS', threshold = 0.01) =>
      [
        ...selectSimilar(m, selectionFromFaces(m, faces), 'FACE', { type: 'AREA', compare, threshold }).faces,
      ].sort((a, b) => a - b);
    expect(pick([2, 7], 'EQUAL')).toEqual([2, 7]);
    // areas 3 and 8, a quarter more or less
    expect(pick([2, 7], 'EQUAL', 0.25)).toEqual([2, 5, 6, 7, 8, 9]);
    expect(pick([2, 7], 'GREATER')).toEqual([2, 3, 4, 5, 6, 7, 8, 9]);
    expect(pick([2, 7], 'LESS')).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
  });

  it('takes the inside of a loop in every body by itself', () => {
    const one = createUVSphere({ segments: 8, ring_count: 6 });
    const n = one.positions.length / 3;
    const two = createMesh({
      positions: [...one.positions, ...one.positions.map((x, i) => (i % 3 ? x : x + 5))],
      faces: [...one.faces, ...one.faces.map((f) => f.map((v) => v + n))],
    });
    const top = selectionFromFaces(
      two,
      two.faces.flatMap((f, i) => (f.length === 3 && two.positions[f[0] * 3 + 2] > 0.5 ? [i] : [])),
    );
    expect(top.faces.size).toBe(16);
    const loops = regionToLoop(two, top);
    expect([...loopToRegion(two, loops).faces].sort()).toEqual([...top.faces].sort());
    expect(loopToRegion(two, loops, true).faces.size).toBe(two.faces.length - 16);
    // the loop on one of them leaves the other alone
    const first = regionToLoop(two, selectionFromFaces(two, [...top.faces].slice(0, 8)));
    expect(loopToRegion(two, first, true).faces.size).toBe(one.faces.length - 8);
  });

  it('works on large meshes with everything selected', () => {
    const m = strip(60000);
    const all = selectAllElements(m);
    const start = performance.now();
    expect(selectSimilar(m, all, 'FACE', { type: 'AREA' }).faces.size).toBe(60000);
    expect(selectSimilar(m, all, 'FACE', { type: 'COPLANAR' }).faces.size).toBe(60000);
    // (comparing each with each would take minutes)
    expect(performance.now() - start).toBeLessThan(20000);
  });
});
