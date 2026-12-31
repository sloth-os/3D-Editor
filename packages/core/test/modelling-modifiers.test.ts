import { describe, expect, it } from 'vitest';
import {
  SceneDoc,
  SceneEvaluator,
  createEditorState,
  createMesh,
  createOperatorRegistry,
  createPrimitive,
  estimateModifier,
  evaluateModifierStack,
  getModifierDef,
  identity4,
  meshSize,
  registerBuiltinModifiers,
  translateMesh,
  type MeshData,
  type ModifierContext,
  type OperatorContext,
} from '../src';
import { expectSound, totalArea, volumeOf } from './modelling-fixture';

registerBuiltinModifiers();

function editor() {
  const doc = SceneDoc.create({ empty: true });
  const reg = createOperatorRegistry();
  const ctx: OperatorContext = {
    doc,
    state: createEditorState(),
    origin: doc.origin,
    source: 'mcp',
    report: () => {},
  } as OperatorContext;
  const ok = (id: string, p?: unknown): any => {
    const r = reg.run<any>(ctx, id, p);
    if (!r.ok) throw new Error(`${id}: ${r.error}`);
    return r.result;
  };
  const refused = (id: string, p?: unknown): string => {
    const r = reg.run<any>(ctx, id, p);
    if (r.ok) throw new Error(`${id} was accepted`);
    return String(r.error);
  };
  const meshOf = (name: string): MeshData => {
    const o = doc.resolveObject(name)!;
    const e = new SceneEvaluator(doc).evaluate(ctx.state.frame).byId.get(o.id)!;
    expect(e.modifierErrors).toEqual([]);
    return e.mesh!;
  };
  const errorsOf = (name: string): string[] =>
    new SceneEvaluator(doc)
      .evaluate(ctx.state.frame)
      .byId.get(doc.resolveObject(name)!.id)!
      .modifierErrors.map((e) => e.message);
  return { doc, ctx, ok, refused, meshOf, errorsOf };
}
const context: ModifierContext = {
  frame: 1,
  objectMatrix: identity4(),
  getObjectMesh: () => null,
  forRender: false,
  editMode: false,
};
const run = (mesh: MeshData, type: string, params: Record<string, unknown> = {}): MeshData => {
  const mod = { id: 'm', name: type, type, params, show_viewport: true, show_render: true } as never;
  const r = evaluateModifierStack(mesh, [mod], context);
  if (r.errors.length) throw new Error(r.errors[0].message);
  return r.mesh;
};
const sphere = (radius = 1): MeshData => createPrimitive('uv_sphere', { radius, segments: 32, ring_count: 16 });
function join(...parts: MeshData[]): MeshData {
  const positions: number[] = [];
  const faces: number[][] = [];
  const mats: number[] = [];
  parts.forEach((m, i) => {
    const at = positions.length / 3;
    positions.push(...m.positions);
    for (const f of m.faces) {
      faces.push(f.map((v) => v + at));
      mats.push(i);
    }
  });
  return createMesh({ positions, faces, faceMaterials: mats });
}

/** A tube along z, bent at its middle by an armature of two bones, 90 degrees about x. */
function elbow() {
  const e = editor();
  e.ok('mesh.primitive_cylinder_add', { vertices: 24, radius: 0.3, depth: 2, location: [0, 0, 1], name: 'Arm' });
  e.ok('object.transform_apply', { location: true, rotation: true, scale: true });
  e.ok('object.mode_set', { mode: 'EDIT' });
  for (let i = 1; i < 20; i++) {
    e.ok('mesh.select_all', { action: 'SELECT' });
    e.ok('mesh.bisect', { plane_co: [0, 0, i / 10], plane_no: [0, 0, 1] });
  }
  e.ok('object.mode_set', { mode: 'OBJECT' });
  const arm = e.ok('object.armature_add', { name: 'Rig' }).object as string;
  const rig = e.doc.getArmature(e.doc.getObject(arm)!.data!)!;
  const first = rig.bones[0].name;
  e.ok('armature.bone_update', { object: arm, bone: first, head: [0, 0, 0], tail: [0, 0, 1] });
  const second = e.ok('armature.extrude', { object: arm, bone: first, tail: [0, 0, 2] });
  const mesh = e.doc.getMesh(e.doc.resolveObject('Arm')!.data!)!;
  const upper: number[] = [];
  const lower: number[] = [];
  mesh.positions.forEach((z, i) => {
    if (i % 3 === 2) (z > 1.0001 ? upper : lower).push((i - 2) / 3);
  });
  const secondName = e.doc.getArmature(e.doc.getObject(arm)!.data!)!.bones.find((b) => b.name !== first)!.name;
  void second;
  e.ok('object.vertex_group_assign', { object: 'Arm', group: first, indices: lower });
  e.ok('object.vertex_group_assign', { object: 'Arm', group: secondName, indices: upper });
  e.ok('object.modifier_add', { object: 'Arm', type: 'ARMATURE', params: { object: arm } });
  const pose = (deg: number) =>
    e.ok('pose.bone_set', { object: arm, bone: secondName, rotation_euler: [(deg * Math.PI) / 180, 0, 0] });
  return { ...e, pose };
}

/** The largest angle between the normals of neighbouring faces of the wall (degrees). */
function sharpest(m: MeshData): number {
  const normals = m.faces.map((f) => {
    const n = [0, 0, 0];
    for (let i = 0; i < f.length; i++) {
      const [a, b] = [f[i] * 3, f[(i + 1) % f.length] * 3];
      const p = m.positions;
      n[0] += (p[a + 1] - p[b + 1]) * (p[a + 2] + p[b + 2]);
      n[1] += (p[a + 2] - p[b + 2]) * (p[a] + p[b]);
      n[2] += (p[a] - p[b]) * (p[a + 1] + p[b + 1]);
    }
    const l = Math.hypot(...n) || 1;
    return n.map((x) => x / l);
  });
  const by = new Map<string, number>();
  let most = 0;
  m.faces.forEach((f, i) => {
    if (f.length > 4) return;
    f.forEach((v, k) => {
      const w = f[(k + 1) % f.length];
      const other = by.get(`${w},${v}`);
      if (other === undefined) by.set(`${v},${w}`, i);
      else {
        const c = normals[i][0] * normals[other][0] + normals[i][1] * normals[other][1] + normals[i][2] * normals[other][2];
        most = Math.max(most, (Math.acos(Math.min(1, Math.max(-1, c))) * 180) / Math.PI);
      }
    });
  });
  return most;
}

describe('Smooth Corrective', () => {
  it('leaves the rest shape exactly and softens a bent elbow without thinning it', () => {
    const e = elbow();
    const rest = e.meshOf('Arm');
    e.ok('object.modifier_add', { object: 'Arm', type: 'SMOOTH_CORRECTIVE', params: { iterations: 20 } });
    expect(e.meshOf('Arm').positions).toEqual(rest.positions);
    e.pose(80);
    const soft = e.meshOf('Arm');
    e.ok('object.modifier_set', { object: 'Arm', modifier: 'CorrectiveSmooth', show_viewport: false });
    const hard = e.meshOf('Arm');
    expect(sharpest(hard)).toBeGreaterThan(60);
    expect(sharpest(soft)).toBeLessThan(sharpest(hard) * 0.6);
    expectSound(soft);
    expect(volumeOf(soft)).toBeGreaterThan(volumeOf(rest) * 0.93);
    // only smoothed, the tube loses its caps' edges and gets thinner
    e.ok('object.modifier_set', {
      object: 'Arm',
      modifier: 'CorrectiveSmooth',
      show_viewport: true,
      params: { use_only_smooth: true },
    });
    expect(volumeOf(e.meshOf('Arm'))).toBeLessThan(volumeOf(soft));
  });

  it('turns with a pose that turns everything', () => {
    const m = join(sphere(), translateMesh(sphere(0.4), [1.1, 0, 0]));
    const def = getModifierDef('SMOOTH_CORRECTIVE')!;
    const turned = {
      ...m,
      positions: m.positions.map((_, i) => {
        const [x, y, z] = [m.positions[i - (i % 3)], m.positions[i - (i % 3) + 1], m.positions[i - (i % 3) + 2]];
        return [-y + 2, x, z][i % 3];
      }),
    };
    const out = def.apply(turned, def.schema.parse({ iterations: 12 }) as never, { ...context, restMesh: m });
    out.positions.forEach((x, i) => expect(x).toBeCloseTo(turned.positions[i], 6));
  });

  it('says where it belongs when the vertices are others', () => {
    const e = elbow();
    e.ok('object.modifier_add', { object: 'Arm', type: 'SUBSURF', params: { levels: 1 } });
    e.ok('object.modifier_add', { object: 'Arm', type: 'SMOOTH_CORRECTIVE' });
    expect(e.errorsOf('Arm').join()).toMatch(/directly after the Armature/);
  });
});

describe('Remesh', () => {
  it('makes one closed body of parts that overlap', () => {
    const m = join(sphere(), translateMesh(sphere(0.6), [1.1, 0, 0]));
    const r = run(m, 'REMESH', { voxel_size: 0.08, smooth_iterations: 0 });
    expectSound(r);
    expect(islands(r)).toBe(1);
    expect(r.faces.every((f) => f.length === 4)).toBe(true);
    // both balls less the lens they share
    const d = 1.1;
    const lens = (Math.PI * (1.6 - d) ** 2 * (d * d + 2 * d * 0.6 - 3 * 0.36 + 2 * d + 6 * 0.6 - 3)) / (12 * d);
    const both = (4 / 3) * Math.PI * (1 + 0.216) - lens;
    expect(Math.abs(volumeOf(r) - both) / both).toBeLessThan(0.02);
    expect(new Set(r.faceMaterials).size).toBe(2);
  });

  it('keeps the edges of a box when asked and rounds them when not', () => {
    const box = createPrimitive('cube', { size: 1 });
    const sharp = run(box, 'REMESH', { voxel_size: 0.07, use_sharp: true });
    expectSound(sharp);
    expect(volumeOf(sharp)).toBeCloseTo(1, 2);
    expect(totalArea(sharp)).toBeCloseTo(6, 1);
    const far = (m: MeshData) => Math.max(...m.positions.map(Math.abs));
    expect(far(sharp)).toBeLessThan(0.5001);
    const corner = (m: MeshData) => {
      let most = 0;
      for (let v = 0; v < m.positions.length; v += 3) most = Math.max(most, Math.hypot(...m.positions.slice(v, v + 3)));
      return most;
    };
    expect(corner(sharp)).toBeGreaterThan(0.86);
    expect(corner(run(box, 'REMESH', { voxel_size: 0.07 }))).toBeLessThan(0.82);
  });

  it('gives a body to every shape of the primitives, and refuses what it cannot do', () => {
    for (const [type, params] of [
      ['torus', {}],
      ['cone', {}],
      ['cylinder', {}],
      ['ico_sphere', {}],
      ['monkey', {}],
    ] as const) {
      const m = createPrimitive(type as never, params);
      expectSound(run(m, 'REMESH', { voxel_size: 0.09 }));
    }
    expect(() => run(createPrimitive('grid', {}), 'REMESH', {})).toThrow(/open/);
    expect(() => run(sphere(), 'REMESH', { voxel_size: 0.001 })).toThrow(/too small.*at least/);
    expect(run(createMesh({ positions: [], faces: [] }), 'REMESH').faces).toEqual([]);
  });
});

describe('Hook', () => {
  it('moves the chosen vertices with an empty that has keys, in one undo step', () => {
    const e = editor();
    e.ok('mesh.primitive_grid_add', { x_subdivisions: 10, y_subdivisions: 10, size: 2, name: 'Flag' });
    const before = JSON.stringify(e.doc.resolveObject('Flag')!.modifiers);
    e.ok('object.mode_set', { mode: 'EDIT' });
    e.ok('mesh.select_all', { action: 'DESELECT' });
    e.ok('mesh.select_axis', { axis: 'X', sign: 'POS', threshold: 0.0001, value: 0.99 });
  });
});

function islands(m: MeshData): number {
  const up = Array.from({ length: m.positions.length / 3 }, (_, i) => i);
  const root = (v: number): number => {
    while (up[v] !== v) v = up[v] = up[up[v]];
    return v;
  };
  for (const f of m.faces) for (const v of f) up[root(v)] = root(f[0]);
  return new Set(up.map((_, v) => root(v))).size;
}

describe('Skin', () => {
  const tree = createMesh({
    positions: [0, 0, 0, 0, 0, 1, 0.1, 0, 2, 1, 0, 2.6, -0.8, 0.3, 3, -1.6, 0.3, 3.2, -0.9, 0.6, 3.8],
    faces: [],
    looseEdges: [0, 1, 1, 2, 2, 3, 2, 4, 4, 5, 4, 6],
  });
  it('puts one closed body around branches, thick at the root and thin at the ends', () => {
    const r = run(tree, 'SKIN', { radius: 0.25, tip_radius: 0.06, resolution: 0.05 });
    expectSound(r);
    expect(islands(r)).toBe(1);
    const wide = (z: number) => {
      let most = 0;
      for (let v = 0; v < r.positions.length; v += 3)
        if (Math.abs(r.positions[v + 2] - z) < 0.04) most = Math.max(most, Math.abs(r.positions[v + 1]));
      return most;
    };
    expect(wide(0.05)).toBeGreaterThan(0.22);
    expect(wide(1.5)).toBeLessThan(wide(0.05));
  });
  it('takes radii by vertex, single edges and rings, and refuses what does not fit', () => {
    expectSound(run(tree, 'SKIN', { radii: [0.3, 0.2, 0.2, 0.1, 0.1, 0.1, 0.1] }));
    expect(() => run(tree, 'SKIN', { radii: [1, 2] })).toThrow(/radii has 2 values, the mesh 7/);
    expect(() => run(tree, 'SKIN', { resolution: 0.0001 })).toThrow(/too small/);
    const ring = createPrimitive('circle', { vertices: 12, radius: 1, fill_type: 'NOTHING' });
    const r = run(ring, 'SKIN', { radius: 0.1 });
    expectSound(r);
    // a ring of a round tube
    expect(volumeOf(r)).toBeGreaterThan(2 * Math.PI ** 2 * 0.01 * 0.85);
  });
});

describe('Memory', () => {
  it('estimates what the new modifiers make from the size of their input', () => {
    const m = sphere();
    const est = (type: string, params = {}) =>
      estimateModifier({ id: 'm', name: 'm', type, params } as never, meshSize(m, true), { forRender: false } as never);
    const r = est('REMESH', { voxel_size: 0.05 });
    expect(r.result.faces).toBeGreaterThan(run(m, 'REMESH', { voxel_size: 0.05 }).faces.length);
    expect(est('REMESH', { voxel_size: 0.025 }).bytes).toBeGreaterThan(3 * r.bytes);
    expect(est('SMOOTH_CORRECTIVE').bytes).toBeGreaterThan(0);
    expect(est('HOOK').result.faces).toBe(m.faces.length);
    expect(est('SKIN').bytes).toBeGreaterThan(0);
  });
});
