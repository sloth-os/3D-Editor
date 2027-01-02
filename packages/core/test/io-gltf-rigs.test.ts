import { beforeAll, describe, expect, it } from 'vitest';
import {
  FrameState,
  SceneDoc,
  SceneEvaluator,
  base64Encode,
  createEditorState,
  createOperatorRegistry,
  exportScene,
  importFile,
  importEstimate,
  type OperatorContext,
  type Vec3,
} from '../src';
import { bytesReader } from '../src/io/import-size';
import { transformPoint3 } from '../src/math/vec3';
import { gltfNodePositions, gltfPose, parseGltf, type Json } from './fixes-export-gltf-check';

/*
 * Skins of glTF files as armatures (ImportOptions.rigs): what the editor shows of them at a frame is compared
 * with an evaluator of the file itself (fixes-export-gltf-check.ts).
 */

const registry = createOperatorRegistry();
function run(doc: SceneDoc, id: string, params: unknown): any {
  const ctx: OperatorContext = {
    doc,
    state: createEditorState(),
    origin: doc.origin,
    source: 'test',
    report: () => {},
  };
  const r = registry.run<any>(ctx, id, params);
  if (!r.ok) throw new Error(`${id}: ${r.error}`);
  return r.result;
}

/** A file as other programs write them: a strip of three quads on three joints whose skeleton is in centimetres. */
function strip(o: { second?: boolean } = {}): Uint8Array {
  const parts: Uint8Array[] = [];
  let length = 0;
  const bufferViews: Json[] = [];
  const accessors: Json[] = [];
  const put = (v: Float32Array | Uint16Array, type: string, size: number): number => {
    const bytes = new Uint8Array(v.buffer.slice(0) as ArrayBuffer);
    const padded = new Uint8Array(Math.ceil(bytes.length / 4) * 4);
    padded.set(bytes);
    bufferViews.push({ buffer: 0, byteOffset: length, byteLength: bytes.length });
    accessors.push({
      bufferView: bufferViews.length - 1,
      componentType: v instanceof Float32Array ? 5126 : 5123,
      count: v.length / size,
      type,
    });
    parts.push(padded);
    length += padded.length;
    return accessors.length - 1;
  };
  const f = (v: number[], type: string, size: number) => put(new Float32Array(v), type, size);
  // up the Y axis from 0 to 3 m, 0.4 m wide
  const positions = [0, 1, 2, 3].flatMap((y) => [-0.2, y, 0, 0.2, y, 0.1]);
  const joints = [0, 0, 1, 2].flatMap((j) => [j, 0, 0, 0, j, 1, 0, 0]);
  const weights = [0, 1, 2, 3].flatMap(() => [1, 0, 0, 0, 0.75, 0.25, 0, 0]);
  const S = Math.SQRT1_2;
  // joints bound at 0, 1 and 2 m; a file in centimetres has bind matrices with a scale of 100
  const bind = [0, 1, 2].flatMap((y) => [100, 0, 0, 0, 0, 100, 0, 0, 0, 0, 100, 0, 0, -100 * y, 0, 1]);
  // the second joint is turned about its own length: its bound frame is rotated 90° about Y
  const turned = [0, 0, 100, 0, 0, 100, 0, 0, -100, 0, 0, 0, 0, -100, 0, 1];
  for (let i = 0; i < 16; i++) bind[16 + i] = turned[i];
  const time = f([0, 0.5, 1], 'SCALAR', 1);
  const animation = (name: string, sign: number): Json => ({
    name,
    samplers: [
      {
        input: time,
        output: f([0, 0, 0, 1, 0, 0, sign * 0.3826834, 0.9238795, 0, 0, sign * S, S], 'VEC4', 4),
      },
      { input: time, output: f([0, 100, 0, 0, 120, 0, 0, 100, 0], 'VEC3', 3) },
      { input: time, output: f([0, 0, 0, 10, 0, 0, 40, 0, sign * 20], 'VEC3', 3) },
    ],
    channels: [
      { sampler: 0, target: { node: 2, path: 'rotation' } },
      { sampler: 1, target: { node: 4, path: 'translation' } },
      { sampler: 2, target: { node: 2, path: 'translation' } },
    ],
  });
  const json: Json = {
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [
      { name: 'Figure', scale: [0.01, 0.01, 0.01], translation: [2, 0, -1], children: [1, 2] },
      { name: 'Strip', mesh: 0, skin: 0 },
      { name: 'Low', children: [3], rotation: [0, 0, 0, 1] },
      { name: 'Mid', translation: [0, 100, 0], rotation: [0, S, 0, S], children: [4] },
      // not where it is bound: bent by 0.6 rad
      {
        name: 'High',
        translation: [0, 100, 0],
        rotation: [Math.sin(0.3), 0, 0, Math.cos(0.3)],
        children: [5],
      },
      { name: 'Hat', mesh: 1, translation: [0, 110, 5], scale: [100, 100, 100] },
    ],
    skins: [{ joints: [2, 3, 4], inverseBindMatrices: f(bind, 'MAT4', 16) }],
    meshes: [
      {
        name: 'Strip',
        primitives: [
          {
            attributes: {
              POSITION: f(positions, 'VEC3', 3),
              JOINTS_0: put(new Uint16Array(joints), 'VEC4', 4),
              WEIGHTS_0: f(weights, 'VEC4', 4),
            },
            indices: put(
              new Uint16Array([0, 1, 2].flatMap((q) => [0, 1, 3, 0, 3, 2].map((i) => 2 * q + i))),
              'SCALAR',
              1,
            ),
          },
        ],
      },
      {
        name: 'Hat',
        primitives: [{ attributes: { POSITION: f([0, 0, 0, 0.3, 0, 0, 0, 0.2, 0.1], 'VEC3', 3) } }],
      },
    ],
    animations: [animation('Bend', 1), ...(o.second ? [animation('Back', -1)] : [])],
    accessors,
    bufferViews,
  };
  const bin = new Uint8Array(length);
  let at = 0;
  for (const p of parts) {
    bin.set(p, at);
    at += p.length;
  }
  json.buffers = [{ byteLength: length, uri: `data:application/octet-stream;base64,${base64Encode(bin)}` }];
  return new TextEncoder().encode(JSON.stringify(json));
}

/** Vertices of an object as the editor shows them, in the axes of the file (Y up). */
function shown(doc: SceneDoc, name: string, frame: number): number[] {
  const e = new SceneEvaluator(doc)
    .evaluate(frame, { forRender: true })
    .byId.get(doc.resolveObject(name)!.id)!;
  const m = e.worldMatrix;
  const p = e.mesh!.positions;
  const out: number[] = [];
  for (let i = 0; i < p.length; i += 3) {
    const [x, y, z] = [0, 1, 2].map(
      (k) => m[k] * p[i] + m[4 + k] * p[i + 1] + m[8 + k] * p[i + 2] + m[12 + k],
    );
    out.push(x, z, -y);
  }
  return out;
}
const worst = (a: readonly number[], b: readonly number[]): number => {
  expect(a.length).toBe(b.length);
  return Math.max(...a.map((v, i) => Math.abs(v - b[i])));
};

describe('glTF skins as armatures', () => {
  const file = strip({ second: true });
  let doc: SceneDoc;
  let r: any;
  beforeAll(() => {
    doc = SceneDoc.create({ empty: true });
    r = run(doc, 'import_scene.gltf', { data_base64: base64Encode(file), rigs: true });
  });

  it('show at every frame what the file shows, whatever its units, bound places and axes', () => {
    const { json, bin } = parseGltf(file);
    // on the keys and halfway between them, where the evaluator's straight turns are round ones too
    for (const frame of [1, 7, 13, 19, 25]) {
      const pose = gltfPose(json, bin, (frame - 1) / 24);
      expect(worst(shown(doc, 'Strip', frame), gltfNodePositions(json, bin, 1, pose))).toBeLessThan(5e-4);
      // rigid, on a bone
      expect(worst(shown(doc, 'Hat', frame), gltfNodePositions(json, bin, 5, pose))).toBeLessThan(5e-4);
    }
  });

  it('become one armature, groups on the mesh and a clip for each animation', () => {
    expect(
      doc
        .listObjects()
        .map((o) => [o.name, o.type])
        .sort(),
    ).toEqual([
      ['Figure', 'ARMATURE'],
      ['Hat', 'MESH'],
      ['Strip', 'MESH'],
    ]);
    expect(r).toMatchObject({ armatures: ['Figure'], clips: ['Bend', 'Back'] });
    expect(r.warnings.join()).toMatch(/several animations/);
    const arm = doc.getArmature(doc.resolveObject('Figure')!.data!)!;
    expect(arm.bones.map((b) => [b.name, b.parent])).toEqual([
      ['Low', null],
      ['Mid', 'Low'],
      ['High', 'Mid'],
    ]);
    // a bone points to the next one, in metres
    const low = arm.bones[0];
    expect(low.tail[2] - low.head[2]).toBeCloseTo(1, 4);
    expect(doc.getVertexGroups(doc.resolveObject('Strip')!.data!).map((g) => g.name)).toEqual([
      'Low',
      'Mid',
      'High',
    ]);
    expect(doc.resolveObject('Hat')).toMatchObject({ parent_type: 'BONE', parent_bone: 'High' });
    // the other animation plays instead when it is put on
    const fig = doc.resolveObject('Figure')!.id;
    const x = (f: number) => new FrameState(doc, f).boneMatrix(fig, 'High')!.matrix[12];
    const before = x(25);
    run(doc, 'nla.track_remove', { object: 'Figure', track: 0 });
    run(doc, 'nla.strip_add', { object: 'Figure', action: 'Back', frame: 1 });
    expect(x(25) - before).toBeGreaterThan(1);
    doc = SceneDoc.create({ empty: true });
    run(doc, 'import_scene.gltf', { data_base64: base64Encode(file), rigs: true });
  });

  it('are called like their file where their own name says nothing', () => {
    const called = (own: string, file?: string): string => {
      const { json, bin } = parseGltf(strip());
      json.skins[0].name = own;
      const doc = SceneDoc.create({ empty: true });
      const data = new TextEncoder().encode(
        JSON.stringify({
          ...json,
          buffers: [
            { byteLength: bin.length, uri: `data:application/octet-stream;base64,${base64Encode(bin)}` },
          ],
        }),
      );
      return importFile(doc, 'gltf', data, { rigs: true, name: file }).armatures![0];
    };
    expect(called('Armature', 'Ana.vrm')).toBe('Ana');
    expect(called('mixamorig:Hips', 'Ana')).toBe('Ana');
    expect(called('skeleton.001', 'Ana')).toBe('Ana');
    expect(called('Old Joe', 'Ana')).toBe('Old Joe');
    expect(called('Armature')).toBe('Armature');
  });

  it('come only when asked for', () => {
    const plain = SceneDoc.create({ empty: true });
    const res = importFile(plain, 'gltf', file);
    expect(res.armatures).toBeUndefined();
    expect(plain.listObjects().some((o) => o.type === 'ARMATURE')).toBe(false);
    expect(plain.listActions()).toEqual([]);
    expect(res.warnings.join()).toMatch(/not imported/);
  });

  it('count the weights when it is asked whether there is room', () => {
    const [a, b] = [false, true].map((rigs) => importEstimate('gltf', bytesReader(file), rigs));
    // eight vertices on three joints, as 32-bit numbers
    expect(b.addedStoredBytes - a.addedStoredBytes).toBe(8 * 3 * 4);
    expect(b.bytes).toBeGreaterThan(a.bytes);
  });

  it('bring a figure of the film back whole, and it learns and teaches', () => {
    const from = SceneDoc.create({ empty: true });
    from.updateScene({ frame_start: 1, frame_end: 40 });
    run(from, 'character.create', { preset: 'jun', name: 'Jun', location: [1, 0, 0], facing_deg: 30 });
    run(from, 'desk.actor_move', { actor: 'Jun', points: [[0.4, -1, 0]], frame_start: 4 });
    const to = SceneDoc.create({ empty: true });
    const res = importFile(to, 'glb', exportScene(from, 'glb').data, { rigs: true });
    expect(res.armatures).toHaveLength(1);
    const at = (doc2: SceneDoc, name: string, bone: string, f: number): Vec3 => {
      const m = new FrameState(doc2, f).boneMatrix(doc2.resolveObject(name)!.id, bone)!.matrix;
      return [m[12], m[13], m[14]];
    };
    const rig = res.armatures![0];
    for (const f of [1, 16, 40])
      for (const b of ['head', 'hand.L', 'toe.R'])
        expect(worst(at(to, rig, b, f), at(from, 'Jun', b, f))).toBeLessThan(2e-3);
    // it does a clip of the library, and somebody of the film does its walk
    run(to, 'nla.track_remove', { object: rig, track: 0 });
    const w = run(to, 'mocap.retarget', { source: 'wave', actor: rig, frame: 1 });
    const mid = Math.round(w.frame_end / 2);
    expect(at(to, rig, 'hand.R', mid)[2]).toBeGreaterThan(at(to, rig, 'hand.L', mid)[2] + 0.2);
    run(to, 'desk.actor_add', { kind: 'man', name: 'Man', location: [4, 0, 0] });
    const m = run(to, 'mocap.retarget', { source: res.clips![0], actor: 'Man', frame: 1 });
    expect(m.travelled_m).toBeGreaterThan(1);
  });

  it('bring the face along: the shapes of a mesh on bones and when they come and go', () => {
    const from = SceneDoc.create({ empty: true });
    from.updateScene({ frame_start: 1, frame_end: 40 });
    run(from, 'character.create', { preset: 'jun', name: 'Jun', detail: 0 });
    run(from, 'character.expression', { character: 'Jun', expression: 'joy', frame: 12, in: 8 });
    run(from, 'desk.actor_move', { actor: 'Jun', points: [[0.4, -1, 0]], frame_start: 4 });
    const head = from.listObjects().find((o) => o.custom_props.character_part === 'Head')!;
    const to = SceneDoc.create({ empty: true });
    const res = importFile(to, 'glb', exportScene(from, 'glb').data, { rigs: true });
    expect(res.warnings ?? []).toEqual([]);
    const other = to.listObjects().find((o) => o.type === 'MESH' && o.name.startsWith(head.name))!;
    const skin = (of: SceneDoc, id: string, f: number) => {
      const { mesh, worldMatrix } = new SceneEvaluator(of).evaluate(f, { forRender: true }).byId.get(id)!;
      const at: number[][] = [];
      for (let v = 0; v < mesh!.positions.length; v += 3)
        at.push(transformPoint3(worldMatrix, mesh!.positions.slice(v, v + 3) as Vec3));
      return at;
    };
    const far = (f: number, g = f) => {
      const [a, b] = [skin(from, head.id, f), skin(to, other.id, g)];
      // (the file holds a point for every normal it has)
      const near = (p: number[]) =>
        b.reduce((d, q) => Math.min(d, Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2])), 1);
      return Math.max(...a.filter((_, i) => i % 9 === 0).map(near));
    };
    expect(far(12, 1)).toBeGreaterThan(0.004);
    for (const f of [1, 8, 12, 30]) expect(far(f), `frame ${f}`).toBeLessThan(1e-3);
  }, 60_000);
});
