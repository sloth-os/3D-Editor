import { describe, expect, it } from 'vitest';
import {
  boneJoints,
  boneRestMatrix,
  boneZAxis,
  decodeFloat32,
  defaultBone,
  dissolveBones,
  dragBoneEnds,
  humanSkeleton,
  otherSide,
  shortBones,
  divideWeights,
  mapBoneEnds,
  mirroredBone,
  moveBoneEnds,
  rollKept,
  FrameState,
  SceneEvaluator,
  createCylinder,
  type BoneData,
  type Vec3,
} from '../src';
import { handSession } from './hand-fixture';

/* Editing skeletons: joints, twist, dividing, mirroring, dissolving, and the operators of Edit Mode. */

const bone = (name: string, head: Vec3, tail: Vec3, more: Partial<BoneData> = {}): BoneData => ({
  ...defaultBone(name, head, tail),
  ...more,
});
const chain = () => [
  bone('A', [0, 0, 0], [0, 0, 1]),
  bone('B', [0, 0, 1], [0, 0, 2], { parent: 'A', use_connect: true }),
  bone('C', [0, 0, 1], [1, 0, 1], { parent: 'A', use_connect: true }),
];
const near = (a: ArrayLike<number>, b: ArrayLike<number>, d = 6) =>
  Array.from(a).forEach((x, i) => expect(x).toBeCloseTo(b[i]!, d));

function rig() {
  const { doc, um, ctx, run, ok } = handSession();
  const { object } = ok('object.armature_add', {
    name: 'Rig',
    bone_name: 'Root',
    radius: 1,
    location: [0, 0, 0],
  });
  const bones = () => doc.getArmature(doc.getObject(object)!.data!)!.bones;
  const at = (name: string) => bones().find((b) => b.name === name)!;
  return { doc, um, ctx, run, ok, object, bones, at };
}

describe('bones', () => {
  it('move with the joints they share', () => {
    const { bones, loosened } = moveBoneEnds(chain(), { B: { head: [0, 0.5, 1] } });
    near(bones[0]!.tail, [0, 0.5, 1]);
    near(bones[2]!.head, [0, 0.5, 1]);
    expect(loosened).toEqual([]);
    const apart = moveBoneEnds(chain(), { A: { tail: [0, 0, 1.5] }, B: { head: [0, 1, 1] } });
    expect(apart.loosened).toEqual(['B']);
    near(apart.bones[2]!.head, [0, 0, 1.5]);
    // three ends, one joint
    const j = boneJoints(chain());
    expect(j).toHaveLength(4);
    expect(j.find((x) => x.ends.length === 3)!.at).toEqual([0, 0, 1]);
    const all = mapBoneEnds(chain(), j[0]!.ends, (p) => [p[0] + 1, p[1], p[2]]);
    near(all[0]!.tail, [1, 0, 1]);
    near(all[1]!.head, [1, 0, 1]);
  });

  it('do not twist when they turn', () => {
    // all the way round through −Y, where the roll's number jumps
    let b = bone('A', [0, 0, 0], [0.3, 1, 0.1], { roll: 0.7 });
    let z = boneZAxis(b);
    for (let i = 1; i <= 40; i++) {
      const a = (i / 40) * Math.PI * 1.5;
      const tail: Vec3 = [0.3 * Math.cos(a), Math.cos(a), Math.sin(a) + 0.1];
      b = { ...b, roll: rollKept(b, b.head, tail), tail };
      const next = boneZAxis(b);
      expect(next[0] * z[0] + next[1] * z[1] + next[2] * z[2]).toBeGreaterThan(0.98);
      z = next;
    }
  });

  it('have mirror images', () => {
    const b = bone('A.L', [0.2, 0, 1], [0.7, -0.2, 0.5], { roll: 0.4 });
    const m = mirroredBone(b);
    const [p, q] = [
      boneRestMatrix(b.head, b.tail, b.roll).matrix,
      boneRestMatrix(m.head, m.tail, m.roll).matrix,
    ];
    near([q[4]!, q[5]!, q[6]!], [-p[4]!, p[5]!, p[6]!]);
    near([q[8]!, q[9]!, q[10]!], [-p[8]!, p[9]!, p[10]!]);
    near([q[0]!, q[1]!, q[2]!], [p[0]!, -p[1]!, -p[2]!]);
  });

  it('are dissolved without a gap', () => {
    const r = dissolveBones(
      [...chain().slice(0, 2), bone('D', [0, 0, 2], [0, 0, 3], { parent: 'B', use_connect: true })],
      ['B'],
    );
    expect(r.bones.map((b) => b.name)).toEqual(['A', 'D']);
    near(r.bones[0]!.tail, [0, 0, 2]);
    expect(r.bones[1]).toMatchObject({ parent: 'A', use_connect: true });
    expect(r.into.get('B')).toBe('A');
    const root = dissolveBones(chain(), ['A']);
    near(root.bones[0]!.head, [0, 0, 0]);
    expect(root.bones[1]).toMatchObject({ parent: 'B', use_connect: false });
    // two in a row: the one that stays takes over both
    expect([...dissolveBones(r.bones.concat(chain()[2]!), ['D', 'A']).into.values()]).toEqual(['C', 'C']);
  });

  it('share their weights with their pieces', () => {
    const along = [0, 1 / 6, 1 / 3, 0.5, 1, 2];
    const parts = divideWeights(new Array(6).fill(0.8), along, 3);
    along.forEach((_, v) => expect(parts.reduce((s, p) => s + p[v]!, 0)).toBeCloseTo(0.8, 6));
    expect(parts[0]![1]).toBeCloseTo(0.8, 6);
    expect(parts[0]![2]).toBeCloseTo(0.4, 6);
    expect(parts[2]![4]).toBeCloseTo(0.8, 6);
  });
});

describe('armature.*', () => {
  it('builds and changes a skeleton in one step', () => {
    const t = rig();
    const r = t.ok('armature.bones_set', {
      object: 'Rig',
      add: true,
      bones: [
        { bone: 'Hand.L', head: [0, 0, 0], tail: [0, 0, 3], parent: 'Arm.L', connect: true },
        { bone: 'Arm.L', tail: [0.5, 0, 2], parent: 'Root', connect: true },
        { bone: 'Root', name: 'Spine', tail: [0, 0, 1.2] },
      ],
    });
    expect(r.renamed).toEqual({ Root: 'Spine' });
    expect(t.at('Arm.L').parent).toBe('Spine');
    near(t.at('Arm.L').head, [0, 0, 1.2]);
    near(t.at('Hand.L').head, t.at('Arm.L').tail);
    t.um.undo();
    expect(t.bones().map((b) => b.name)).toEqual(['Root']);
  });

  it('takes everything that names a bone along, also when two swap', () => {
    const t = rig();
    t.ok('armature.extrude', { object: 'Rig', bone: 'Root', by: [0, 0, 1], name: 'Tip' });
    t.ok('pose.bone_transform_set', {
      object: 'Rig',
      bone: 'Tip',
      rotation_euler: [0.5, 0, 0],
      keyframe: true,
    });
    t.ok('pose.bone_transform_set', {
      object: 'Rig',
      bone: 'Root',
      rotation_euler: [0, 0.2, 0],
      keyframe: true,
    });
    t.doc.updateObject(t.object, {
      custom_props: { follow: JSON.stringify([{ name: 'x', bones: ['Root', 'Tip'] }]) },
    });
    const curves = () =>
      Object.fromEntries(
        t.doc
          .listFCurves()
          .filter((f) => /rotation/.test(f.path))
          .map((f) => [`${f.path}/${f.index}`, f.keyframes[0]!.value]),
      );
    const before = curves();
    t.ok('armature.bones_set', {
      object: 'Rig',
      bones: [
        { bone: 'Root', name: 'Tip' },
        { bone: 'Tip', name: 'Root' },
      ],
    });
    const after = curves();
    expect(Object.keys(after)).toHaveLength(Object.keys(before).length);
    for (const [k, v] of Object.entries(before))
      expect(after[k.replace(/Root|Tip/, (n) => (n === 'Tip' ? 'Root' : 'Tip'))]).toBe(v);
    expect(t.at('Root').parent).toBe('Tip');
    expect(JSON.parse(String(t.doc.getObject(t.object)!.custom_props.follow))[0].bones).toEqual([
      'Tip',
      'Root',
    ]);
    expect(t.doc.getObject(t.object)!.pose!.bones.Root!.rotation_euler[0]).toBe(0.5);
  });

  it('grows pairs and chains', () => {
    const t = rig();
    const r = t.ok('armature.extrude', {
      object: 'Rig',
      bone: 'Root',
      name: 'Arm',
      points: [
        [0.5, 0, 1],
        [1, 0, 0.8],
      ],
      mirror: true,
    });
    expect(r.added).toEqual(['Arm.L', 'Arm.L.001', 'Arm.R', 'Arm.R.001']);
    near(t.at('Arm.R.001').tail, [-1, 0, 0.8]);
    t.ok('armature.extrude', {
      object: 'Rig',
      bone: 'Arm.L.001',
      by: [0.2, 0, 0],
      name: 'Hand.L',
      mirror: true,
    });
    expect(t.at('Hand.R')).toMatchObject({ parent: 'Arm.R.001', use_connect: true });
    expect(t.run('armature.extrude', { object: 'Rig', bone: 'Root' }).error).toMatch(/points/);
    const h = t.ok('armature.extrude', {
      object: 'Rig',
      bone: 'Arm.L',
      end: 'HEAD',
      by: [0, 0.3, 0],
      name: 'Wing',
    });
    expect(t.at(h.added[0])).toMatchObject({ parent: 'Root', use_connect: false });
  });

  it('mirrors a side with its constraints', () => {
    const t = rig();
    t.ok('armature.bones_set', {
      object: 'Rig',
      add: true,
      bones: [
        { bone: 'Thigh.L', head: [0.1, 0, 1], tail: [0.12, -0.02, 0.5], parent: 'Root', roll: 0.3 },
        { bone: 'Shin.L', tail: [0.1, 0, 0], parent: 'Thigh.L', connect: true },
        { bone: 'Foot.L', head: [0.1, 0, 0], tail: [0.1, -0.2, 0], deform: false },
        { bone: 'Knee.L', head: [0.1, -1, 0.5], tail: [0.1, -1, 0.7], deform: false },
      ],
    });
    t.ok('pose.ik_add', {
      object: 'Rig',
      bone: 'Shin.L',
      target: 'Rig',
      subtarget: 'Foot.L',
      chain_count: 2,
      pole_target: 'Rig',
      pole_subtarget: 'Knee.L',
      pole_angle: 0.4,
    });
    const r = t.ok('armature.symmetrize', { object: 'Rig' });
    expect(r.made).toEqual(['Thigh.R', 'Shin.R', 'Foot.R', 'Knee.R']);
    const pose = t.doc.getObject(t.object)!.pose!.bones;
    expect(pose['Shin.R']!.constraints![0]).toMatchObject({
      subtarget: 'Foot.R',
      params: { pole_subtarget: 'Knee.R' },
    });
    // the two legs bend as mirror images: move both feet up and look at the knees
    for (const f of ['Foot.L', 'Foot.R'])
      t.ok('pose.bone_transform_set', {
        object: 'Rig',
        bone: f,
        location: f === 'Foot.L' ? [0, 0, 0.3] : [0, 0, 0.3],
      });
    const state = new FrameState(t.doc, 1);
    const tail = (n: string) => {
      const b = state.boneMatrix(t.object, n)!;
      return [0, 1, 2].map((k) => b.matrix[12 + k]! + b.matrix[4 + k]! * b.length);
    };
    const [l, rr] = [tail('Thigh.L'), tail('Thigh.R')];
    near([-rr[0]!, rr[1]!, rr[2]!], l, 3);
    // again, over what is there
    expect(t.ok('armature.symmetrize', { object: 'Rig' }).changed).toHaveLength(4);
    expect(t.bones()).toHaveLength(9);
  });

  it('divides a bone so that keys and skin stay, and dissolves it again', () => {
    const t = rig();
    const mesh = createCylinder({ radius: 0.2, depth: 1 });
    for (let i = 2; i < mesh.positions.length; i += 3) mesh.positions[i]! += 0.5;
    const data = t.doc.addMesh('Skin', mesh);
    const skin = t.doc.addObject({ type: 'MESH', name: 'Skin', data });
    t.ok('object.select', { objects: [skin, t.object], active: t.object });
    t.ok('object.parent_set', { type: 'ARMATURE_AUTO' });
    t.ok('pose.bone_transform_set', { object: 'Rig', bone: 'Root', rotation_euler: [0.6, 0.1, 0] });
    const shown = () => [
      ...new SceneEvaluator(t.doc).evaluate(1, { forRender: true }).byId.get(skin)!.mesh!.positions,
    ];
    const before = shown();
    const r = t.ok('armature.subdivide', { object: 'Rig', bones: ['Root'], cuts: 2 });
    expect(r.pieces.Root).toEqual(['Root', 'Root.001', 'Root.002']);
    expect(r.skins).toBe(1);
    near(shown(), before, 5);
    t.ok('pose.bone_transform_set', { object: 'Rig', bone: 'Root.001', rotation_euler: [0.4, 0, 0] });
    expect(Math.max(...shown().map((x, i) => Math.abs(x - before[i]!)))).toBeGreaterThan(0.1);
    const d = t.ok('armature.dissolve', { object: 'Rig', bones: ['Root.001', 'Root.002'] });
    expect(d.into).toEqual({ 'Root.001': 'Root', 'Root.002': 'Root' });
    near(shown(), before, 5);
    const g = t.doc.getVertexGroups(data);
    expect(g.map((x) => x.name)).toEqual(['Root']);
    decodeFloat32(g[0]!.weights).forEach((w) => expect(w).toBeCloseTo(1, 5));
  });

  it('turns bones about their length', () => {
    const t = rig();
    t.ok('armature.extrude', { object: 'Rig', bone: 'Root', by: [1, 0, 0.2], name: 'Side' });
    t.ok('armature.roll_set', { object: 'Rig', towards: [0, -1, 0] });
    near(boneZAxis(t.at('Root')), [0, -1, 0]);
    near(boneZAxis(t.at('Side')), [0, -1, 0]);
    t.ok('armature.roll_set', { object: 'Rig', bones: ['Side'], by: Math.PI });
    near(boneZAxis(t.at('Side')), [0, 1, 0]);
    t.ok('armature.roll_set', { object: 'Rig', bones: ['Side'], like: 'Root' });
    near(boneZAxis(t.at('Side')), [0, -1, 0]);
  });

  it('refuses what cannot be, and warns of keys that change their meaning', () => {
    const t = rig();
    t.ok('armature.extrude', { object: 'Rig', bone: 'Root', by: [0, 0, 1], name: 'Tip' });
    const set = (...bones: object[]) => t.run('armature.bones_set', { object: 'Rig', bones }).error;
    expect(set({ bone: 'Nose', tail: [0, 0, 1] })).toMatch(/not found/);
    expect(set({ bone: 'Root', parent: 'Tip' })).toMatch(/hangs on it/);
    expect(set({ bone: 'Root', name: 'Tip' })).toMatch(/Two bones/);
    expect(set({ bone: 'Root', tail: [0, 0, 0] })).toMatch(/no length/);
    expect(set({ bone: 'Root', roll: 1 }, { bone: 'Root', roll: 2 })).toMatch(/twice/);
    expect(t.run('armature.symmetrize', { object: 'Rig' }).error).toMatch(/names/);
    expect(t.run('armature.dissolve', { object: 'Rig', bones: ['Root', 'Tip'] }).error).toMatch(
      /needs a bone/,
    );
    expect(t.bones().map((b) => b.name)).toEqual(['Root', 'Tip']);
    t.ok('pose.bone_transform_set', {
      object: 'Rig',
      bone: 'Tip',
      rotation_euler: [0.5, 0, 0],
      keyframe: true,
    });
    const r = t.ok('armature.bones_set', { object: 'Rig', bones: [{ bone: 'Tip', tail: [1, 0, 1] }] });
    expect(r.warnings.join()).toMatch(/Tip/);
  });
});

describe('dragging ends with the other side', () => {
  const bones = humanSkeleton(1.7);
  const by = (list: readonly BoneData[], n: string) => list.find((b) => b.name === n)!;
  const up = (p: Readonly<Vec3>): Vec3 => [p[0] + 0.05, p[1], p[2] + 0.1];

  it('moves the twin as the mirror image, joints as one', () => {
    const r = dragBoneEnds(bones, [{ bone: 'forearm.L', end: 'TAIL' }], up, true);
    const [l, o] = [by(r, 'forearm.L').tail, by(r, 'forearm.R').tail];
    expect(l[2]).toBeCloseTo(by(bones, 'forearm.L').tail[2] + 0.1);
    expect(o).toEqual([-l[0], l[1], l[2]]);
    expect(by(r, 'hand.R').head).toEqual(o);
    expect(by(r, 'hand.R').use_connect).toBe(true);
    // the same joint by its other end
    expect(dragBoneEnds(bones, [{ bone: 'hand.L', end: 'HEAD' }], up, true)).toEqual(r);
    // alone without `mirror`
    const alone = dragBoneEnds(bones, [{ bone: 'forearm.L', end: 'TAIL' }], up);
    expect(by(alone, 'forearm.R').tail).toEqual(by(bones, 'forearm.R').tail);
  });

  it('moves both sides once when both are chosen, and the middle as it is', () => {
    const ends = ['foot.L', 'foot.R', 'head'].map((bone) => ({ bone, end: 'TAIL' as const }));
    const r = dragBoneEnds(bones, ends, up, true);
    for (const e of ends) expect(by(r, e.bone).tail).toEqual(up(by(bones, e.bone).tail));
  });
});

describe('a human skeleton to begin with', () => {
  it('is as tall as asked, the same on both sides, and named for clips', () => {
    const t = handSession();
    const r = t.ok('object.armature_add', { name: 'Rig', preset: 'HUMAN', height: 2, location: [0, 0, 0] });
    const arm = t.doc.getArmature(r.armature as string)!;
    expect(Math.max(...arm.bones.map((b) => b.tail[2]))).toBeCloseTo(2);
    for (const b of arm.bones) {
      const twin = arm.bones.find((x) => x.name === otherSide(b.name))!;
      expect(twin.head[0]).toBeCloseTo(-b.head[0]);
      expect(twin.head[2]).toBeCloseTo(b.head[2]);
    }
    expect(shortBones(arm.bones)).toEqual([]);
    expect(Object.keys(t.doc.resolveObject('Rig')!.pose!.bones)).toEqual(arm.bones.map((b) => b.name));
  });

  it('stands in a body: as tall as its mesh, in its place', () => {
    const t = handSession();
    t.ok('mesh.primitive_cube_add', { size: 1, location: [3, 1, 1.2], scale: [0.5, 0.3, 1.4] });
    const { object } = t.ok('object.armature_add', { name: 'Rig', preset: 'HUMAN', inside: 'Cube' });
    const o = t.doc.getObject(object as string)!;
    [3, 1, 0.5].forEach((v, k) => expect(o.location[k]).toBeCloseTo(v, 6));
    const arm = t.doc.getArmature(o.data!)!;
    expect(Math.max(...arm.bones.map((b) => b.tail[2]))).toBeCloseTo(1.4, 6);
    expect(t.run('object.armature_add', { preset: 'HUMAN', inside: 'Rig' }).ok).toBe(false);
  });

  it('walks and runs by the library, its feet on the ground, whichever way its arms are held', () => {
    for (const [arms, source] of [
      ['A', 'walk'],
      ['T', 'run'],
    ] as const) {
      const t = handSession();
      t.ok('object.armature_add', { name: 'Rig', preset: 'HUMAN', height: 1.2, arms, location: [0, 0, 0] });
      const r = t.ok('mocap.retarget', { source, actor: 'Rig', frame: 1 });
      expect(r.travelled_m as number).toBeGreaterThan(3);
      const feet = r.feet as { slid_m: number; sunk_m: number };
      expect(feet.slid_m).toBeLessThan(0.12); // (over the whole way)
      expect(feet.sunk_m).toBeLessThan(0.03);
      expect((r.steps as unknown[]).length).toBeGreaterThan(5);
    }
  });
});

describe('a skeleton shown at rest', () => {
  it('is a preview: the pose that is stored stays', () => {
    const t = handSession();
    const { object } = t.ok('object.armature_add', { name: 'Rig', preset: 'HUMAN' });
    const id = object as string;
    t.ok('pose.bone_transform_set', { object: 'Rig', bone: 'forearm.L', rotation_euler: [1, 0, 0] });
    const at = (rest: boolean) =>
      new FrameState(t.doc, 1, null, rest ? { preview: { rest: new Set([id]) } } : {})
        .pose(id)!
        .bones.get('hand.L')!.head;
    expect(at(true)).not.toEqual(at(false));
    const hand = t.doc.getArmature(t.doc.getObject(id)!.data!)!.bones.find((b) => b.name === 'hand.L')!;
    at(true).forEach((v, k) => expect(v).toBeCloseTo(hand.head[k]));
  });
});
