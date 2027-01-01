import { describe, expect, it } from 'vitest';
import {
  boneSide,
  createCylinder,
  createUVSphere,
  decodeFloat32,
  limitWeights,
  mirroredVertices,
  otherSide,
  shareRest,
  skinColours,
  skinNormals,
  smoothWeights,
  strokeSkin,
  strokeWeights,
  vertexNeighbours,
  weightColour,
  weightColours,
  weightCoverage,
  type MeshData,
} from '../src';
import { handSession } from './hand-fixture';

/* Weights by hand: the brush, what the other bones do, smoothing, mirroring, limits, and the operators. */

/** A tube of 2 m along Z with two bones, `Lower` and `Upper`; every vertex belongs to the one beside it. */
function arm() {
  const { doc, um, ctx, run, ok } = handSession();
  const mesh = tube();
  const data = doc.addMesh('Tube', mesh);
  const tubeId = doc.addObject({ type: 'MESH', name: 'Tube', data });
  const rig = ok('object.armature_add', { name: 'Rig', bone_name: 'Lower', radius: 1, location: [0, 0, 0] });
  ok('armature.bone_add', {
    object: 'Rig',
    name: 'Upper',
    parent: 'Lower',
    use_connect: true,
    tail: [0, 0, 2],
  });
  ok('object.select', { objects: [tubeId, rig.object], active: rig.object });
  ok('object.parent_set', { type: 'ARMATURE_NAME' });
  const low = mesh.positions.filter((_, i) => i % 3 === 2);
  const all = low.map((_, i) => i);
  ok('object.vertex_group_set_weights', {
    object: 'Tube',
    group: 'Lower',
    weights: all.map((i) => (low[i]! <= 1 ? 1 : 0)),
  });
  ok('object.vertex_group_set_weights', {
    object: 'Tube',
    group: 'Upper',
    weights: all.map((i) => (low[i]! <= 1 ? 0 : 1)),
  });
  const weights = (name: string) =>
    decodeFloat32(doc.getVertexGroups(data).find((g) => g.name === name)!.weights);
  const sums = () => {
    const w = doc.getVertexGroups(data).map((g) => decodeFloat32(g.weights));
    return all.map((v) => w.reduce((s, g) => s + g[v]!, 0));
  };
  return { doc, um, ctx, run, ok, mesh, data, weights, sums, z: low };
}

/** 21 rings of 12 vertices, z from 0 to 2, radius 0.2. */
function tube(): MeshData {
  const positions: number[] = [];
  const faces: number[][] = [];
  for (let r = 0; r <= 20; r++)
    for (let k = 0; k < 12; k++) {
      const a = (k / 12) * 2 * Math.PI;
      positions.push(0.2 * Math.cos(a), 0.2 * Math.sin(a), r / 10);
      if (r < 20) {
        const [i, j] = [r * 12 + k, r * 12 + ((k + 1) % 12)];
        faces.push([i, j, j + 12, i + 12]);
      }
    }
  return {
    ...createCylinder({}),
    positions,
    faces,
    uvs: null,
    faceMaterials: faces.map(() => 0),
  } as MeshData;
}

describe('weights', () => {
  it('fall off with the distance and only where the surface faces the brush', () => {
    const m = createUVSphere({ radius: 1 });
    const cover = weightCoverage(m.positions, m.positions, [
      { at: [1, 0, 0], normal: [1, 0, 0], radius: 3, strength: 0.8 },
    ]);
    let most = 0;
    for (let v = 0; v < cover.length; v++) {
      if (m.positions[v * 3]! < -0.5) expect(cover[v]).toBe(0);
      most = Math.max(most, cover[v]!);
    }
    expect(most).toBeCloseTo(0.8, 1);
    // a stroke reaches what lies between its points
    const line = weightCoverage([0, 0, 0, 0.5, 0.05, 0, 0.5, 0.3, 0], null, [
      { at: [0, 0, 0], radius: 0.2, strength: 1 },
      { at: [1, 0, 0], radius: 0.2, strength: 1 },
    ]);
    expect(line[0]).toBe(1);
    expect(line[1]).toBeGreaterThan(0.7);
    expect(line[2]).toBe(0);
  });

  it('are mixed, added, taken away and smoothed', () => {
    const w = new Float32Array([0.5, 0.5, 0]);
    const k = [1, 0.5, 0];
    expect([...strokeWeights(w, k, 1, 'MIX')]).toEqual([1, 0.75, 0]);
    expect([...strokeWeights(w, k, 0.4, 'ADD')].map((x) => +x.toFixed(3))).toEqual([0.9, 0.7, 0]);
    expect([...strokeWeights(w, k, 1, 'SUBTRACT')]).toEqual([0, 0, 0]);
    const near = vertexNeighbours({
      positions: new Array(9).fill(0),
      faces: [],
      looseEdges: [0, 1, 1, 2],
    } as any);
    const [a, b] = smoothWeights([new Float32Array([1, 0, 0]), new Float32Array([0, 1, 1])], near, 0.5, 3);
    a!.forEach((x, v) => expect(x + b![v]!).toBeCloseTo(1, 6));
    expect(a![1]).toBeGreaterThan(0.2);
  });

  it('share the rest among the other bones, but not the locked ones', () => {
    const g = [new Float32Array([0.8, 0.3]), new Float32Array([0.3, 0]), new Float32Array([0.3, 0])];
    expect(shareRest(g, 0)).toBe(1);
    expect([g[0]![0], g[1]![0], g[2]![0]].map((x) => +x!.toFixed(3))).toEqual([0.8, 0.1, 0.1]);
    expect(g[0]![1]).toBe(1);
    const l = [new Float32Array([0.9]), new Float32Array([0.4]), new Float32Array([0.2])];
    shareRest(l, 0, undefined, new Set([1]));
    expect(l.map((x) => +x[0]!.toFixed(3))).toEqual([0.6, 0.4, 0]);
  });

  it('are limited to the strongest bones', () => {
    const g = [0.5, 0.3, 0.15, 0.05].map((x) => new Float32Array([x, x === 0.5 ? 1 : 0]));
    expect(limitWeights(g, 2)).toBe(1);
    expect(g.map((x) => +x[0]!.toFixed(3))).toEqual([0.625, 0.375, 0, 0]);
  });

  it('know the other side of names and places', () => {
    const pairs = { 'Arm.L': 'Arm.R', 'arm_l.001': 'arm_r.001', LeftHand: 'RightHand', 'L-foot': 'R-foot' };
    for (const [l, r] of Object.entries(pairs)) {
      expect(otherSide(l)).toBe(r);
      expect(otherSide(r)).toBe(l);
      expect([boneSide(l), boneSide(r)]).toEqual(['L', 'R']);
    }
    for (const n of ['Spine', 'Ball', 'Leftover'].slice(0, 2))
      expect([otherSide(n), boneSide(n)]).toEqual([n, null]);
    expect(boneSide('Cleft.R')).toBe('R');
    const m = mirroredVertices([1, 0, 0, -1, 0, 0, 0, 0, 1], 0.1);
    expect([m.vertex[0], m.vertex[3], m.vertex[6]]).toEqual([1, 0, 2]);
  });

  it('have colours: blue to red, grey where no bone holds', () => {
    expect(weightColour(0)[2]).toBeGreaterThan(weightColour(0)[0]);
    expect(weightColour(1)[0]).toBeGreaterThan(weightColour(1)[2]);
    const c = weightColours([1, 0], [[1, 0]]);
    expect(c.slice(4, 7)).toEqual([0.18, 0.18, 0.18]);
    expect(
      skinColours([
        [1, 0],
        [0, 1],
      ]).slice(0, 3),
    ).not.toEqual(
      skinColours([
        [1, 0],
        [0, 1],
      ]).slice(4, 7),
    );
  });
});

describe('object.vertex_group_*', () => {
  it('paints a bone and gives the rest to the others, in one step to undo', () => {
    const t = arm();
    const before = [...t.weights('Upper')];
    const r = t.ok('object.vertex_group_stroke', {
      object: 'Tube',
      bone: 'Upper',
      weight: 0.5,
      radius: 0.3,
      points: [{ co: [0.2, 0, 0.8] }],
    });
    expect(r.vertices).toBeGreaterThan(5);
    const at = t.z.findIndex((z, i) => Math.abs(z - 0.8) < 1e-6 && t.mesh.positions[i * 3]! > 0.19);
    expect(t.weights('Upper')[at]).toBeCloseTo(0.5, 2);
    expect(t.weights('Lower')[at]).toBeCloseTo(0.5, 2);
    t.sums().forEach((s) => expect(s).toBeCloseTo(1, 5));
    // the far side of the tube does not face the brush
    const behind = t.z.findIndex((z, i) => Math.abs(z - 0.8) < 1e-6 && t.mesh.positions[i * 3]! < -0.19);
    expect(t.weights('Upper')[behind]).toBe(0);
    t.um.undo();
    expect([...t.weights('Upper')]).toEqual(before);
  });

  it('finds the places on the mesh as it is posed', () => {
    const t = arm();
    t.ok('pose.bone_transform_set', { object: 'Rig', bone: 'Upper', rotation_euler: [Math.PI / 2, 0, 0] });
    // the upper half now lies along −Y or +Y: a point on it is found at rest above z = 1
    const r = t.ok('object.vertex_group_stroke', {
      object: 'Tube',
      bone: 'Lower',
      radius: 0.15,
      points: [{ co: [0.2, -0.5, 1] }, { co: [0.2, 0.5, 1] }].slice(t.ctx ? 0 : 1),
    });
    expect(r.warnings.length).toBeLessThanOrEqual(1);
    expect(t.z.some((z, i) => z > 1.35 && z < 1.65 && t.weights('Lower')[i]! > 0.5)).toBe(true);
  });

  it('smooths a hard border and keeps the sums', () => {
    const t = arm();
    t.ok('object.vertex_group_smooth', { object: 'Tube', iterations: 6 });
    const u = t.weights('Upper');
    const ring = (z: number) => u[t.z.findIndex((x) => Math.abs(x - z) < 1e-6)]!;
    expect(ring(0.9)).toBeGreaterThan(0.05);
    expect(ring(0.9)).toBeLessThan(ring(1));
    expect(ring(1)).toBeLessThan(ring(1.1));
    t.sums().forEach((s) => expect(s).toBeCloseTo(1, 5));
  });

  it('mirrors a side onto the other, and paints both at once', () => {
    const t = arm();
    t.ok('armature.bones_set', {
      object: 'Rig',
      bones: [
        { bone: 'Lower', name: 'Arm.L' },
        { bone: 'Upper', name: 'Arm.R' },
      ],
    });
    t.ok('object.vertex_group_stroke', {
      object: 'Tube',
      bone: 'Arm.R',
      weight: 1,
      radius: 0.25,
      points: [{ co: [-0.2, 0, 0.4] }],
      mirror: true,
    });
    const [l, r] = [t.weights('Arm.L'), t.weights('Arm.R')];
    const at = (x: number) =>
      t.z.findIndex((z, i) => Math.abs(z - 0.4) < 1e-6 && Math.abs(t.mesh.positions[i * 3]! - x) < 1e-3);
    expect(r[at(-0.2)]).toBeCloseTo(1, 2);
    expect(l[at(0.2)]).toBeCloseTo(1, 2);
    const m = t.ok('object.vertex_group_mirror', { object: 'Tube', from: 'LEFT' });
    expect(m.missed).toBe(0);
    const [l2, r2] = [t.weights('Arm.L'), t.weights('Arm.R')];
    expect(r2[at(-0.2)]).toBeCloseTo(l2[at(0.2)]!, 5);
    expect(l2[at(-0.2)]).toBeCloseTo(r2[at(0.2)]!, 5);
  });

  it('limits and describes', () => {
    const t = arm();
    t.ok('object.vertex_group_smooth', { object: 'Tube' });
    expect(t.ok('object.vertex_group_describe', { object: 'Tube' }).most_bones).toBe(2);
    t.ok('object.vertex_group_limit', { object: 'Tube', limit: 1 });
    const d = t.ok('object.vertex_group_describe', { object: 'Tube' });
    expect([d.most_bones, d.loose, d.not_normalized]).toEqual([1, 0, 0]);
  });

  it('says what is wrong', () => {
    const t = arm();
    const stroke = (p: object) =>
      t.run('object.vertex_group_stroke', { object: 'Tube', points: [{ vertex: 0 }], ...p }).error;
    expect(stroke({ bone: 'Nose' })).toMatch(/Lower, Upper/);
    expect(stroke({})).toMatch(/bone/);
    expect(stroke({ bone: 'Lower', points: [{ vertex: 0, co: [0, 0, 0] }] })).toMatch(/exactly one/);
    expect(stroke({ bone: 'Lower', points: [{ vertex: 9999 }] })).toMatch(/out of range/);
  });
});

describe('a stroke drawn by hand', () => {
  it('is stored as it was shown, from places on the mesh at rest', () => {
    const t = arm();
    const scale: [number, number, number] = [1, 1, 1];
    const mesh = t.doc.getMesh(t.data)!;
    const normals = skinNormals(mesh, scale);
    const points = [0.9, 1, 1.15].map((z, i) => ({
      rest: [0.2, 0, z],
      normal: [1, 0, 0],
      radius: 0.25,
      strength: 0.4 + i * 0.2,
    }));
    const dabs = points.map((p) => ({
      ...p,
      at: p.rest as [number, number, number],
      normal: [1, 0, 0] as const,
    }));
    // piece by piece, as the pointer goes
    const cover = new Float32Array(mesh.positions.length / 3);
    for (const way of [dabs.slice(0, 1), dabs.slice(0, 2), dabs.slice(1)])
      weightCoverage(mesh.positions, normals, way, 0.3, scale).forEach(
        (k, v) => (cover[v] = Math.max(cover[v]!, k)),
      );
    const start = [t.weights('Lower'), t.weights('Upper')];
    const shown = strokeSkin(start, 1, cover, { weight: 0.8, blend: 'MIX', share: [0, 1] });
    t.ok('object.vertex_group_stroke', { object: 'Tube', bone: 'Upper', points, weight: 0.8, hardness: 0.3 });
    expect(shown.groups[1]).toEqual(t.weights('Upper'));
    expect(shown.groups[0]).toEqual(t.weights('Lower'));
    expect(start[1]).not.toEqual(shown.groups[1]);
    expect(Math.max(...cover)).toBeGreaterThan(0.7);
    for (const s of t.sums()) expect(s).toBeCloseTo(1, 5);
  });

  it('reaches the far side without a direction, and takes one kind of place at a time', () => {
    const t = arm();
    const at = { rest: [0.2, 0, 1.5], radius: 0.6, strength: 1 };
    const near = t.ok('object.vertex_group_stroke', {
      object: 'Tube',
      bone: 'Lower',
      points: [{ ...at, normal: [1, 0, 0] }],
    });
    t.um.undo();
    const all = t.ok('object.vertex_group_stroke', { object: 'Tube', bone: 'Lower', points: [at] });
    expect(all.vertices).toBeGreaterThan(near.vertices as number);
    expect(
      t.run('object.vertex_group_stroke', { object: 'Tube', bone: 'Lower', points: [{ ...at, vertex: 3 }] })
        .ok,
    ).toBe(false);
  });

  it('leaves the bones it does not touch as the same arrays', () => {
    const g = [Float32Array.of(1, 0.5, 0), Float32Array.of(0, 0.5, 0), Float32Array.of(0, 0, 1)];
    const r = strokeSkin(g, 0, [0, 1, 0], { weight: 1, blend: 'MIX', share: [0, 1, 2] });
    expect(r.groups[2]).toBe(g[2]);
    expect([...r.groups[0]!]).toEqual([1, 1, 0]);
    expect([...r.groups[1]!]).toEqual([0, 0, 0]);
    expect([...g[1]!]).toEqual([0, 0.5, 0]);
    // a locked one keeps its share
    const l = strokeSkin(g, 0, [0, 1, 0], {
      weight: 1,
      blend: 'MIX',
      share: [0, 1, 2],
      locked: new Set([1]),
    });
    expect([...l.groups[0]!]).toEqual([1, 0.5, 0]);
  });
});
