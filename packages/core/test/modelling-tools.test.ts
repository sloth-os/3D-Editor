import { describe, expect, it } from 'vitest';
import {
  bevel,
  bridgeEdgeLoops,
  buildTopology,
  convexHullOf,
  createCube,
  createCylinder,
  createGrid,
  createMesh,
  createPlane,
  createTorus,
  createUVSphere,
  deleteGeometry,
  edgeKey,
  edgeSlide,
  edgeSplit,
  emptySelection,
  faceNormal,
  gridFill,
  isClosedManifold,
  knifeCut,
  loopCircle,
  loopFlatten,
  loopRelax,
  loopSelect,
  loopSpace,
  loopToRegion,
  offsetEdgeLoops,
  regionToLoop,
  rip,
  selectAxisSide,
  selectFacesBySides,
  selectionFromEdges,
  selectionFromFaces,
  selectionFromVerts,
  selectLinkedFlat,
  selectNth,
  selectSharpEdges,
  selectSimilar,
  shortestPathSelect,
  vertexCount,
  vertSlide,
  type MeshData,
  type MeshSelection,
  type Vec3,
} from '../src';
import { expectSound, textureError, totalArea, vertsOf, withPlainTexture } from './modelling-fixture';

const grid = (n = 6, size = 6): MeshData =>
  withPlainTexture(createGrid({ x_subdivisions: n, y_subdivisions: n, size }));
/** The vertex of a mesh at a place. */
const at = (m: MeshData, p: Vec3): number =>
  vertsOf(m).findIndex((q) => Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2]) < 1e-6);
const loopAt = (m: MeshData, a: Vec3, b: Vec3): MeshSelection =>
  loopSelect(m, emptySelection(), [at(m, a), at(m, b)], { mode: 'EDGE' });

describe('sliding edges', () => {
  it('moves a loop to its neighbour side, the texture stays in place', () => {
    const m = grid();
    const sel = loopAt(m, [0, 0, 0], [0, 1, 0]);
    const r = edgeSlide(m, sel, { value: 0.5 });
    expect(r.towards[0]).toBeCloseTo(1, 6);
    for (const v of sel.verts) expect(r.mesh.positions[v * 3]).toBeCloseTo(0.5, 12);
    expect(textureError(r.mesh)).toBeLessThan(1e-12);
    expectSound(r.mesh, false);
    const back = edgeSlide(m, sel, { value: -1 });
    for (const v of sel.verts) expect(back.mesh.positions[v * 3]).toBeCloseTo(-1, 12);
    const torn = edgeSlide(m, sel, { value: 0.5, correctUV: false });
    expect(textureError(torn.mesh)).toBeGreaterThan(0.1);
  });

  it('moves closed loops as one, up a cylinder and round a corner', () => {
    const tube = createTorus({ major_segments: 16, minor_segments: 8, major_radius: 2, minor_radius: 0.5 });
    const e = tube.faces[0];
    const sel = loopSelect(tube, emptySelection(), [e[0], e[1]], { mode: 'EDGE' });
    const r = edgeSlide(tube, sel, { value: 0.4 });
    expect(r.moved).toBe(sel.verts.size);
    expectSound(r.mesh, true);
    // a square drawn on a plane turns four corners
    const m = grid();
    const ring = regionToLoop(m, selectionFromFaces(m, squareFaces(m, 1)));
    const wide = edgeSlide(m, ring, { value: 0.5 });
    expect(wide.outwards).toBe(true);
    expect(at(wide.mesh, [1.5, 1.5, 0])).toBeGreaterThanOrEqual(0);
    expect(at(wide.mesh, [-1.5, 0, 0])).toBeGreaterThanOrEqual(0);
    expect(textureError(wide.mesh)).toBeLessThan(1e-12);
    const small = edgeSlide(m, ring, { value: -0.5 });
    expect(at(small.mesh, [0.5, 0.5, 0])).toBeGreaterThanOrEqual(0);
    expectSound(small.mesh, false);
  });

  it('keeps an even distance, stays at borders and refuses branches', () => {
    const m = grid(4, 4);
    for (let y = 0; y <= 4; y++) m.positions[at(m, [1, y - 2, 0]) * 3] += 0.1 * y;
    const sel = loopAt(m, [0, 0, 0], [0, 1, 0]);
    const even = edgeSlide(m, sel, { value: 0.5, even: true });
    const xs = [...sel.verts].map((v) => even.mesh.positions[v * 3]);
    expect(Math.max(...xs) - Math.min(...xs)).toBeLessThan(1e-9);
    const share = edgeSlide(m, sel, { value: 0.5 });
    const ys = [...sel.verts].map((v) => share.mesh.positions[v * 3]);
    expect(Math.max(...ys) - Math.min(...ys)).toBeCloseTo(0.2, 9);
    const border = selectionFromEdges(m, [edgeKey(at(m, [-2, 0, 0]), at(m, [-2, 1, 0]))]);
    expect(edgeSlide(m, border, { value: -1 }).mesh.positions).toEqual(m.positions);
    const cross = selectionFromVerts(m, [
      at(m, [0, 0, 0]),
      at(m, [0, 1, 0]),
      at(m, [0, -1, 0]),
      at(m, [-1, 0, 0]),
    ]);
    expect(() => edgeSlide(m, cross, { value: 0.5 })).toThrow(/branch/);
  });

  it('slides vertices along the edge that points the given way', () => {
    const m = grid();
    const v = at(m, [0, 0, 0]);
    const r = vertSlide(m, selectionFromVerts(m, [v]), { value: 0.25, direction: [0, 1, 0] });
    expect(vertsOf(r.mesh)[v]).toEqual([0, 0.25, 0]);
    expect(textureError(r.mesh)).toBeLessThan(1e-12);
    const back = vertSlide(m, selectionFromVerts(m, [v]), { value: -0.25, direction: [0, 1, 0] });
    expect(vertsOf(back.mesh)[v]).toEqual([0, -0.25, 0]);
  });

  it('adds loops on both sides', () => {
    const m = grid();
    const r = offsetEdgeLoops(m, loopAt(m, [0, 0, 0], [0, 1, 0]), { value: 0.25 });
    expect(r.mesh.faces).toHaveLength(36 + 12);
    expect(r.mesh.faces.every((f) => f.length === 4)).toBe(true);
    expect(textureError(r.mesh)).toBeLessThan(1e-12);
    const ring = regionToLoop(m, selectionFromFaces(m, squareFaces(m, 1)));
    const panel = offsetEdgeLoops(m, ring, { value: 0.5, distance: 0.2 });
    expectSound(panel.mesh, false);
    for (const p of [
      [0.8, 0.8, 0],
      [1.2, 1.2, 0],
      [0, 1.2, 0],
    ] as Vec3[])
      expect(at(panel.mesh, p)).toBeGreaterThanOrEqual(0);
    const cube = createCube();
    const top = offsetEdgeLoops(
      cube,
      selectSharpEdges(cube, 1).edges.size ? loopRing(cube) : emptySelection(),
      {
        value: 0.2,
      },
    );
    expectSound(top.mesh, true);
    expect(totalArea(top.mesh)).toBeCloseTo(24, 9);
  });
});

/** The faces of a grid whose middle is nearer than `r` to the origin in both directions. */
function squareFaces(m: MeshData, r: number): number[] {
  return m.faces
    .map((_, f) => f)
    .filter((f) =>
      m.faces[f].every((v) => Math.abs(m.positions[v * 3]) <= r && Math.abs(m.positions[v * 3 + 1]) <= r),
    );
}
/** The four edges around the top of a cube. */
const loopRing = (m: MeshData): MeshSelection =>
  regionToLoop(m, selectionFromFaces(m, [m.faces.findIndex((_, f) => faceNormal(m, f)[2] > 0.9)]));

describe('opening the surface', () => {
  it('splits a loop into two borders', () => {
    const m = createTorus({ major_segments: 12, minor_segments: 6 });
    const f = m.faces[0];
    const sel = loopSelect(m, emptySelection(), [f[0], f[1]], { mode: 'EDGE' });
    const r = edgeSplit(m, sel);
    expect(vertexCount(r.mesh)).toBe(vertexCount(m) + sel.verts.size);
    expect(buildTopology(r.mesh).edgeFaces.filter((e) => e.length === 1)).toHaveLength(2 * sel.verts.size);
    expectSound(r.mesh, false);
    expect(r.selection.edges.size).toBe(2 * sel.edges.size);
    const cube = createCube();
    expect(() =>
      edgeSplit(cube, selectionFromEdges(cube, [edgeKey(cube.faces[0][0], cube.faces[0][1])])),
    ).toThrow(/single edge/);
  });

  it('rips a line open to the side asked for, its ends stay joined', () => {
    const m = grid();
    const line = [-1, 0, 1].map((y) => at(m, [0, y, 0]));
    const keys = [edgeKey(line[0], line[1]), edgeKey(line[1], line[2])];
    const r = rip(m, selectionFromEdges(m, keys), { value: [0.3, 0, 0.1] });
    expect(r.ripped).toBe(1);
    expect(at(r.mesh, [0.3, 0, 0.1])).toBeGreaterThanOrEqual(0);
    expect(at(r.mesh, [0, 0, 0])).toBeGreaterThanOrEqual(0);
    expect(buildTopology(r.mesh).edgeFaces.filter((e) => e.length === 1)).toHaveLength(24 + 4);
    const whole = loopAt(m, [0, 0, 0], [0, 1, 0]);
    const two = rip(m, whole, { value: [-1, 0, 0] });
    expect(two.ripped).toBe(7);
    expect(vertsOf(two.mesh).filter((p) => p[0] === -1)).toHaveLength(14);
    const one = rip(m, selectionFromVerts(m, [line[1]]), { value: [0.2, 0.2, 0] });
    expect(one.ripped).toBe(1);
    expectSound(one.mesh, false);
    expect(() => rip(m, whole, { value: [0, 0, 0] })).toThrow(/side/);
  });
});

describe('building faces', () => {
  it('fills a square and a round hole with quads', () => {
    const m = grid();
    const hole = deleteGeometry(m, selectionFromFaces(m, squareFaces(m, 2)), 'FACE').mesh;
    const border = selectionFromEdges(
      hole,
      buildTopology(hole)
        .edges.filter(([a, b]) =>
          [a, b].every((v) => Math.max(...hole.positions.slice(v * 3, v * 3 + 2).map(Math.abs)) === 2),
        )
        .map(([a, b]) => edgeKey(a, b)),
    );
    const r = gridFill(hole, border);
    expect(r.quads).toBe(16);
    expectSound(r.mesh, false);
    expect(totalArea(r.mesh)).toBeCloseTo(36, 9);
    expect(faceNormal(r.mesh, [...r.selection.faces][0])[2]).toBeCloseTo(1, 9);
    const tube = createCylinder({ vertices: 16, end_fill_type: 'NOTHING' });
    const ends = selectionFromEdges(
      tube,
      buildTopology(tube)
        .edges.filter(([a, b]) => tube.positions[a * 3 + 2] > 0 && tube.positions[b * 3 + 2] > 0)
        .map(([a, b]) => edgeKey(a, b)),
    );
    const cap = gridFill(tube, ends);
    expect(cap.quads).toBe(16);
    expect(faceNormal(cap.mesh, [...cap.selection.faces][5])[2]).toBeCloseTo(1, 6);
    expect(() => gridFill(tube, ends, { span: 9 })).toThrow(/span/);
  });

  it('fills between two chains', () => {
    const m = createMesh({
      positions: [0, 0, 0, 1, 0, 0, 2, 0, 0, 0, 3, 0, 1, 3, 1, 2, 3, 0],
      looseEdges: [0, 1, 1, 2, 3, 4, 4, 5],
    });
    const r = gridFill(m, {
      verts: new Set(),
      edges: new Set(['0,1', '1,2', '3,4', '4,5']),
      faces: new Set(),
    });
    expect(r.quads).toBe(6);
    expectSound(r.mesh, false);
    expect(r.mesh.looseEdges).toHaveLength(0);
  });

  it('wraps a hull around vertices and drops what it does not need', () => {
    const m = createUVSphere({ segments: 12, ring_count: 6 });
    const all = selectionFromVerts(
      m,
      Array.from({ length: vertexCount(m) }, (_, i) => i),
    );
    const r = convexHullOf(m, all);
    expect(isClosedManifold(r.mesh)).toBe(true);
    expectSound(r.mesh, true);
    const star = createCube();
    star.positions.push(0, 0, 0, 0, 0, 3);
    const s = convexHullOf(star, selectionFromVerts(star, [...Array(10).keys()]));
    expect(vertexCount(s.mesh)).toBe(9);
    expectSound(s.mesh, true);
    const flat = createPlane();
    expect(() => convexHullOf(flat, selectionFromVerts(flat, [0, 1, 2, 3]))).toThrow(/plane/);
  });
});

describe('an opening with bevelled edges', () => {
  it('widens at its rim, also where edges of the knife end on it', () => {
    const ring = Array.from({ length: 16 }, (_, i): Vec3 => {
      const a = (i / 8) * Math.PI;
      return [0.3 * Math.cos(a) + 0.05, 0.3 * Math.sin(a) - 0.1, 2];
    });
    const drawn = knifeCut(createCube({ size: 2 }), [{ points: ring, cyclic: true }], {
      direction: [0, 0, -1],
      through: true,
    });
    const inner = drawn.mesh.faces.flatMap((f, i) => {
      const flat = Math.abs(faceNormal(drawn.mesh, i)[2]) > 0.9;
      return flat && f.every((v) => Math.hypot(vertsOf(drawn.mesh)[v][0], vertsOf(drawn.mesh)[v][1]) < 0.5)
        ? [i]
        : [];
    });
    expect(inner).toHaveLength(2);
    const holed = bridgeEdgeLoops(drawn.mesh, selectionFromFaces(drawn.mesh, inner)).mesh;
    expectSound(holed, true);
    const rim = selectSharpEdges(holed, 1);
    const p = vertsOf(holed);
    const edges = [...rim.edges].filter((k) =>
      k.split(',').every((v) => Math.hypot(p[Number(v)][0], p[Number(v)][1]) < 0.5),
    );
    expect(edges).toHaveLength(32);
    const r = bevel(holed, selectionFromEdges(holed, edges), { offset: 0.05 });
    expectSound(r.mesh, true);
    const top = vertsOf(r.mesh).filter((q) => q[2] > 0.999 && Math.abs(q[0]) < 0.9);
    expect(top).toHaveLength(16);
    // (the corners of a polygon: a little farther than its sides)
    for (const q of top) {
      const d = Math.hypot(q[0] - 0.05, q[1] + 0.1);
      expect(d).toBeGreaterThan(0.349);
      expect(d).toBeLessThan(0.36);
    }
  });
});

describe('loop tools', () => {
  it('makes the border of a patch round and takes the inside along', () => {
    const m = grid(8, 8);
    const sel = selectionFromFaces(m, squareFaces(m, 2));
    const r = loopCircle(m, sel, { radius: 1.5 });
    const border = regionToLoop(m, sel).verts;
    for (const v of border)
      expect(Math.hypot(r.mesh.positions[v * 3], r.mesh.positions[v * 3 + 1])).toBeCloseTo(1.5, 9);
    expectSound(r.mesh, false);
    expect(r.mesh.faces.every((_, f) => faceNormal(r.mesh, f)[2] > 0.99)).toBe(true);
    const half = loopCircle(m, sel, { radius: 1.5, influence: 0 });
    expect(half.mesh.positions).toEqual(m.positions);
  });

  it('flattens, relaxes and spaces', () => {
    const m = grid();
    const sel = loopAt(m, [0, 0, 0], [0, 1, 0]);
    const line = [...sel.verts].sort((a, b) => m.positions[a * 3 + 1] - m.positions[b * 3 + 1]);
    line.forEach((v, i) => {
      m.positions[v * 3] = i % 2 ? 0.3 : -0.3;
      m.positions[v * 3 + 1] = -3 + (i * i) / 6;
    });
    const wobble = (x: MeshData): number =>
      line.slice(1).reduce((s, v, i) => s + Math.abs(x.positions[v * 3] - x.positions[line[i] * 3]), 0);
    expect(wobble(loopRelax(m, sel, { iterations: 5 }).mesh)).toBeLessThan(0.7 * wobble(m));
    const spaced = loopSpace(m, sel).mesh;
    const steps = line.slice(1).map((v, i) => {
      const [p, q] = [vertsOf(spaced)[v], vertsOf(spaced)[line[i]]];
      return Math.hypot(p[0] - q[0], p[1] - q[1]);
    });
    expect(vertsOf(spaced)[line[0]]).toEqual(vertsOf(m)[line[0]]);
    expect(Math.max(...steps) / Math.min(...steps)).toBeLessThan(2.5);
    const bumpy = grid();
    for (let v = 0; v < vertexCount(bumpy); v++) bumpy.positions[v * 3 + 2] = Math.sin(v * 7) * 0.2;
    const all = selectionFromFaces(
      bumpy,
      bumpy.faces.map((_, f) => f),
    );
    const flat = loopFlatten(bumpy, all, { normal: [0, 0, 1] }).mesh;
    const zs = vertsOf(flat).map((p) => p[2]);
    expect(Math.max(...zs) - Math.min(...zs)).toBeLessThan(1e-9);
  });
});

describe('finding elements', () => {
  const m = grid();
  it('selects alike elements', () => {
    const v = selectionFromVerts(m, [at(m, [3, 3, 0])]);
    expect(selectSimilar(m, v, 'VERT', { type: 'FACE' }).verts.size).toBe(4);
    const c = createCylinder({ vertices: 12 });
    const side = selectionFromFaces(c, [c.faces.findIndex((f) => f.length === 4)]);
    expect(selectSimilar(c, side, 'FACE', { type: 'AREA' }).faces.size).toBe(12);
    expect(selectSimilar(c, side, 'FACE', { type: 'SIDES', compare: 'GREATER' }).faces.size).toBe(14);
    const e = selectionFromEdges(c, [
      edgeKey(c.faces.find((f) => f.length === 4)![0], c.faces.find((f) => f.length === 4)![1]),
    ]);
    expect(selectSimilar(c, e, 'EDGE', { type: 'DIR' }).edges.size).toBe(4);
    expect(() => selectSimilar(c, e, 'EDGE', { type: 'AREA' })).toThrow(/LENGTH/);
  });

  it('finds the way between two, a border and its inside', () => {
    const ends = selectionFromVerts(m, [at(m, [-3, -3, 0]), at(m, [3, 3, 0])]);
    expect(shortestPathSelect(m, ends, 'VERT').verts.size).toBe(13);
    expect(shortestPathSelect(m, selectionFromFaces(m, [0, 5]), 'FACE').faces.size).toBe(6);
    const patch = squareFaces(m, 2);
    const loop = regionToLoop(m, selectionFromFaces(m, patch));
    expect(loop.edges.size).toBe(16);
    expect([...loopToRegion(m, loop).faces].sort((a, b) => a - b)).toEqual(patch);
    expect(loopToRegion(m, loop, true).faces.size).toBe(20);
    expect(() => regionToLoop(createCube(), selectionFromFaces(createCube(), [0, 1, 2, 3, 4, 5]))).toThrow(
      /closed/,
    );
  });

  it('thins out a loop, finds sharp edges, flat parts, sides and corners', () => {
    const c = createCylinder({ vertices: 12 });
    const top = selectionFromVerts(
      c,
      vertsOf(c).flatMap((p, i) => (p[2] > 0 ? [i] : [])),
    );
    expect(selectNth(c, top, 'VERT', {}).verts.size).toBe(6);
    expect(selectNth(c, top, 'VERT', { skip: 2 }).verts.size).toBe(4);
    expect(selectSharpEdges(c, 1).edges.size).toBe(24);
    expect(selectSharpEdges(c, 0.2).edges.size).toBe(36);
    expect(selectLinkedFlat(m, selectionFromFaces(m, [0]), 0.01).faces.size).toBe(36);
    const mid = selectionFromVerts(m, [at(m, [0, 0, 0])]);
    expect(selectAxisSide(m, mid, (p) => p[0], { sign: 'POS', threshold: 1e-6 }).verts.size).toBe(28);
    expect(selectAxisSide(m, mid, (p) => p[0], { sign: 'ALIGN', threshold: 1e-6 }).verts.size).toBe(7);
    expect(
      selectFacesBySides(c, emptySelection(), { number: 4, type: 'NOTEQUAL', extend: false }).faces.size,
    ).toBe(2);
  });
});
