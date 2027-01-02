import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import {
  SceneDoc,
  createCube,
  createCylinder,
  createEditorState,
  createMesh,
  createOperatorRegistry,
  createTorus,
  createUVSphere,
  describeUVs,
  edgeKey,
  facesWithoutRibbons,
  packIslands,
  packUVIslands,
  packedPoint,
  transformUVs,
  unwrapMesh,
  usableForPaint,
  uvIslands,
  uvSeamEdges,
  uvTriangles,
  type MeshData,
  type OperatorContext,
  type Vec3,
} from '../src';

function setup() {
  const doc = SceneDoc.create({ empty: true });
  const um = new Y.UndoManager(doc.sharedTypes(), { trackedOrigins: new Set([doc.origin]) });
  const registry = createOperatorRegistry();
  const ctx = {
    doc,
    state: createEditorState(),
    origin: doc.origin,
    source: 'test',
    report: () => {},
  } as unknown as OperatorContext;
  const run = (id: string, params?: unknown) => {
    um.stopCapturing();
    return registry.run<any>(ctx, id, params);
  };
  const ok = (id: string, params?: unknown) => {
    const r = run(id, params);
    if (!r.ok) throw new Error(`${id}: ${r.error}`);
    return r.result;
  };
  const mesh = (name: string) => doc.getMesh(doc.resolveObject(name)!.data!)!;
  return { doc, um, ctx, run, ok, mesh };
}

/** A surface of revolution, closed below. */
function lathe(profile: [number, number][], n = 24): MeshData {
  const m = createMesh();
  for (const [r, z] of profile)
    for (let i = 0; i < n; i++) {
      const a = (i / n) * 2 * Math.PI;
      m.positions.push(r * Math.cos(a), r * Math.sin(a), z);
    }
  const face = (loop: number[], smooth: boolean) => {
    m.faces.push(loop);
    m.faceMaterials.push(0);
    m.faceSmooth.push(smooth);
  };
  for (let j = 0; j + 1 < profile.length; j++)
    for (let i = 0; i < n; i++) {
      const k = (i + 1) % n;
      face([j * n + i, j * n + k, (j + 1) * n + k, (j + 1) * n + i], true);
    }
  face(
    Array.from({ length: n }, (_, i) => n - 1 - i),
    false,
  );
  return m;
}

/** Every corner inside the unit square, nothing on itself, all at one scale. */
function expectGood(m: MeshData, limits: { stretch: number; worst: number }, scale?: Vec3) {
  const r = describeUVs(m, scale)!;
  for (const uv of m.uvs!) for (const x of uv) expect(x >= 0 && x <= 1).toBe(true);
  expect(r.overlap).toBeLessThan(0.002);
  expect(r.outside).toBe(0);
  expect(r.stretch).toBeLessThan(limits.stretch);
  expect(r.stretch95).toBeLessThan(limits.worst);
  expect(usableForPaint(r)).toBe(true);
  return r;
}

describe('unwrapping', () => {
  it('unfolds a box to one island with every side at its true size', () => {
    const m = unwrapMesh(createCube({ size: 1 })).mesh;
    const r = expectGood(m, { stretch: 1.001, worst: 1.001 });
    expect(r.islands).toHaveLength(1);
    // six sides, five joints: seven of the twelve edges are cut
    expect(uvSeamEdges(m)).toHaveLength(7);
  });

  it('keeps sizes against the surface as the object’s scale shows it', () => {
    const scale: Vec3 = [3, 0.2, 0.5];
    const m = unwrapMesh(createCube({ size: 1 }), null, { scale }).mesh;
    expectGood(m, { stretch: 1.001, worst: 1.001 }, scale);
    expect(describeUVs(m)!.stretch).toBeGreaterThan(1.5);
  });

  it('lays a can, a bottle, a ball and a ring flat', () => {
    const can = unwrapMesh(createCylinder({ vertices: 24 })).mesh;
    expect(expectGood(can, { stretch: 1.01, worst: 1.03 }).islands.length).toBeLessThanOrEqual(3);
    const bottle = lathe([
      [0.35, 0],
      [0.36, 0.05],
      [0.36, 0.5],
      [0.36, 0.9],
      [0.3, 1.05],
      [0.15, 1.15],
      [0.12, 1.3],
      [0.12, 1.5],
    ]);
    expect(expectGood(unwrapMesh(bottle).mesh, { stretch: 1.25, worst: 1.6 }).islands.length).toBeLessThan(4);
    const ball = unwrapMesh(createUVSphere({ segments: 24, ring_count: 12 })).mesh;
    expect(expectGood(ball, { stretch: 1.25, worst: 1.6 }).islands.length).toBeLessThan(5);
    const ring = unwrapMesh(createTorus({})).mesh;
    expect(expectGood(ring, { stretch: 1.1, worst: 1.3 }).islands.length).toBeLessThan(5);
  });

  it('cuts along the marked seams and nowhere else', () => {
    // a tube, open at both ends, with one seam down its side
    const n = 16;
    const m = lathe(
      [
        [0.5, 0],
        [0.5, 1],
        [0.5, 2],
      ],
      n,
    );
    m.faces.pop();
    m.faceMaterials.pop();
    m.faceSmooth.pop();
    for (const [a, b] of [
      [5, n + 5],
      [n + 5, 2 * n + 5],
    ])
      m.edgeAttrs[edgeKey(a!, b!)] = { seam: true };
    const u = unwrapMesh(m).mesh;
    const r = expectGood(u, { stretch: 1.001, worst: 1.001 });
    expect(r.islands).toHaveLength(1);
    const cut = uvSeamEdges(u).filter(([a, b]) => Math.abs(a - b) === n);
    expect(cut.map((e) => e.join()).sort()).toEqual([`${n + 5},${2 * n + 5}`, `5,${n + 5}`].sort());
  });

  it('gives a film character’s head, coat and hands maps to paint on', () => {
    const { doc, ok } = setup();
    ok('character.create', { preset: 'mila', name: 'M', clothes: [{ item: 'raincoat' }] });
    for (const [name, islands] of [
      ['M.Head', 30],
      ['M.Raincoat', 45],
    ] as const) {
      const o = doc.resolveObject(name)!;
      const before = doc.getMesh(o.data!)!;
      const rest = facesWithoutRibbons(doc, o, before);
      expect(unwrapMesh(before, rest).projected).toBe(0);
      const told = ok('uv.unwrap', { object: name });
      const after = doc.getMesh(o.data!)!;
      const laid = (_: unknown, f: number) => !rest || rest.has(f);
      const part = { ...after, faces: after.faces.filter(laid), uvs: after.uvs!.filter(laid) };
      const r = expectGood(part, { stretch: 1.25, worst: 1.7 });
      expect(r.islands.length, name).toBeLessThan(islands);
      expect(r.covered).toBeGreaterThan(0.45);
      expect(told.islands).toBe(r.islands.length);
      // brows and lashes keep the pictures of their strands
      expect(rest === null, name).toBe(name !== 'M.Head');
      if (!rest) continue;
      const ribbons = before.faces.flatMap((_, f) => (rest.has(f) ? [] : f));
      expect(ribbons.length).toBeGreaterThan(100);
      for (const f of ribbons) expect(after.uvs![f]).toEqual(before.uvs![f]);
      expect(told.warnings.join()).toContain(`${ribbons.length} faces of ribbons keep their places`);
      ok('uv.pack_islands', { object: name });
      const packed = doc.getMesh(o.data!)!;
      for (const f of ribbons) expect(packed.uvs![f]).toEqual(before.uvs![f]);
    }
  }, 60_000);

  it('asks for the faces of a mesh that is all ribbons', () => {
    const { doc, ok, run } = setup();
    ok('mesh.primitive_plane_add', { name: 'Fringe' });
    const o = doc.resolveObject('Fringe')!;
    doc.updateObject(o.id, { material_slots: [doc.addMaterial({ name: 'Strands', strands: true })] });
    const before = doc.getMesh(o.data!)!.uvs;
    expect(run('uv.unwrap', { object: 'Fringe' }).error).toMatch(/all ribbons/);
    expect(doc.getMesh(o.data!)!.uvs).toEqual(before);
    expect(ok('uv.unwrap', { object: 'Fringe', faces: [0] }).islands).toBe(1);
  });

  it('is the same every time, and leaves other faces alone', () => {
    const src = createUVSphere({ segments: 16, ring_count: 8 });
    expect(unwrapMesh(src).mesh.uvs).toEqual(unwrapMesh(src).mesh.uvs);
    const some = new Set([0, 1, 2, 3]);
    const m = unwrapMesh(src, some).mesh;
    m.uvs!.forEach((uv, f) => {
      if (!some.has(f)) expect(uv).toEqual(src.uvs?.[f] ?? uv.map(() => 0));
    });
  });

  it('gets through broken surfaces', () => {
    const m = createMesh({
      positions: [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 0, 0, 0, 2, 0, 0],
      faces: [
        [0, 1, 2, 3],
        [0, 4, 5],
        [3, 2, 1, 0],
        [0, 1, 2, 3],
      ],
    });
    const u = unwrapMesh(m).mesh;
    for (const uv of u.uvs!) for (const x of uv) expect(Number.isFinite(x)).toBe(true);
  });
});

describe('packing islands', () => {
  const square = (s: number) => Float64Array.from([0, 0, s, 0, s, s, 0, 0, s, s, 0, s]);

  it('keeps sizes to one another, the margin, and the unit square', () => {
    const islands = [1, 0.5, 0.5, 0.25, 0.25, 0.25, 0.25].map(square);
    const margin = 0.02;
    const p = packIslands(islands, { margin, rotate: true });
    const boxes = islands.map((t, i) => {
      const at = [];
      for (let k = 0; k < t.length; k += 2) at.push(packedPoint(t[k]!, t[k + 1]!, p.scale, p.islands[i]!));
      return [
        Math.min(...at.map((q) => q[0])),
        Math.min(...at.map((q) => q[1])),
        Math.max(...at.map((q) => q[0])),
        Math.max(...at.map((q) => q[1])),
      ] as const;
    });
    expect(boxes[0]![2] - boxes[0]![0]).toBeCloseTo(4 * (boxes[3]![2] - boxes[3]![0]), 6);
    boxes.forEach((a, i) => {
      for (const x of a) expect(x > 0 && x < 1).toBe(true);
      boxes.slice(i + 1).forEach((b) => {
        const gap = Math.max(b[0] - a[2], a[0] - b[2], b[1] - a[3], a[1] - b[3]);
        expect(gap).toBeGreaterThan(margin * 0.9);
      });
    });
    const area = boxes.reduce((n, b) => n + (b[2] - b[0]) * (b[3] - b[1]), 0);
    expect(area).toBeGreaterThan(0.6);
  });

  it('evens out the texels of islands', () => {
    const m = unwrapMesh(createCylinder({ vertices: 24 })).mesh;
    const lists = uvIslands(m);
    m.uvs = transformUVs(m.uvs!, lists[0]!, { scale: [0.2, 0.2] });
    expect(describeUVs(m)!.densitySpread).toBeGreaterThan(3);
    const even = packUVIslands(m, { margin: 0.01, rotate: true, even: true });
    expect(describeUVs(even)!.densitySpread).toBeLessThan(1.05);
    expect(uvTriangles(even, lists[0]!).every((x) => x >= 0 && x <= 1)).toBe(true);
  });
});

describe('uv operators', () => {
  it('uv.unwrap works on a named object in one undo step and says what came out', () => {
    const { doc, um, ok, mesh } = setup();
    ok('mesh.primitive_cube_add', { size: 2 });
    const o = doc.listObjects()[0]!;
    const before = JSON.stringify(mesh(o.name).uvs);
    const r = ok('uv.unwrap', { object: o.name });
    expect(r).toMatchObject({
      islands: 1,
      overlap: 0,
      outside: 0,
      stretch: 1,
      paintable: true,
      warnings: [],
    });
    expect(r.texels_per_metre).toBeGreaterThan(100);
    expect(JSON.stringify(mesh(o.name).uvs)).not.toBe(before);
    um.undo();
    expect(JSON.stringify(mesh(o.name).uvs)).toBe(before);
  });

  it('uv.describe lists islands that uv.transform moves', () => {
    const { ok, mesh, run } = setup();
    ok('mesh.primitive_cylinder_add', { vertices: 16 });
    const name = 'Cylinder';
    ok('uv.unwrap', { object: name });
    const d = ok('uv.describe', { object: name, faces_listed: true });
    const one = d.largest.at(-1);
    const was = mesh(name).uvs!.map((u) => u.slice());
    ok('uv.transform', { object: name, islands: [one.island], move: [0.5, 0], rotate: Math.PI / 2 });
    const now = mesh(name).uvs!;
    now.forEach((u, f) => {
      if (one.faces.includes(f)) expect(u).not.toEqual(was[f]);
      else expect(u).toEqual(was[f]);
    });
    ok('uv.pack_islands', { object: name });
    expect(ok('uv.describe', { object: name })).toMatchObject({ outside: 0, overlap: 0 });
    const bad = run('uv.transform', { object: name, islands: [99] });
    expect(bad.ok).toBe(false);
    expect(run('uv.unwrap', { object: name, faces: [999] }).ok).toBe(false);
  });
});
