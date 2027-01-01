import * as Y from 'yjs';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  FrameState,
  PoseEdit,
  SceneEvaluator,
  applyPoseGesture,
  armatureOf,
  blendPoses,
  createFCurve,
  SceneDoc,
  createEditorState,
  createOperatorRegistry,
  fcurveKey,
  mirroredPose,
  poseAt,
  poseChanges,
  posesAround,
  rigMembers,
  resampleTake,
  sampleMotionPath,
  smoothTake,
  takeKeys,
  evaluateFCurve,
  type OperatorContext,
  type PoseGesture,
  type PoseGestureOptions,
  type Vec3,
} from '../src';

/* Posing by hand, previews of what is not stored yet, motion paths and recorded takes. */

const reg = createOperatorRegistry();
let ctx: OperatorContext;
let anna: string;
const run = (id: string, params: unknown): Record<string, unknown> => {
  const r = reg.run<Record<string, unknown>>(ctx, id, params);
  if (!r.ok) throw new Error(`${id}: ${r.error}`);
  return r.result ?? {};
};
const dist = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

beforeEach(() => {
  const doc = new SceneDoc();
  ctx = { doc, state: createEditorState(), origin: doc.origin, source: 'test', report: () => {} };
  run('character.create', { name: 'Anna', detail: 0 });
  anna = ctx.doc.listObjects().find((o) => o.type === 'ARMATURE')!.id;
});

const editAt = (frame = 1) => {
  const o = ctx.doc.getObject(anna)!;
  const fs = new FrameState(ctx.doc, frame);
  return new PoseEdit(ctx.doc.getArmature(o.data!)!.bones, fs.pose(anna)!, poseAt(ctx.doc, anna, frame));
};
const gesture = (bones: string[], g: PoseGesture, opts?: PoseGestureOptions) => {
  const e = editAt();
  applyPoseGesture(e, bones, g, opts);
  return e;
};
const store = (e: PoseEdit, more: object = {}) =>
  run('pose.transforms_set', { object: anna, bones: Object.fromEntries(e.changed), ...more });
const bonesAt = (frame = 1) => new FrameState(ctx.doc, frame).pose(anna)!.bones;

describe('posing by hand', () => {
  it('brings a hand to its target, keeps its heading and gives the channels that say so', () => {
    const before = bonesAt().get('hand.L')!;
    const target: Vec3 = [before.head[0] + 0.12, before.head[1] - 0.25, before.head[2] + 0.3];
    const e = gesture(['hand.L'], { kind: 'translate', delta: [0.12, -0.25, 0.3] });
    expect([...e.changed.keys()].sort()).toEqual(['forearm.L', 'hand.L', 'upper_arm.L']);
    store(e);
    const after = bonesAt().get('hand.L')!;
    expect(dist(after.head, target)).toBeLessThan(1e-6);
    for (let i = 0; i < 11; i++) expect(after.matrix[i]).toBeCloseTo(before.matrix[i], 6);
    // the evaluated bones stand where the edit said
    for (const n of ['upper_arm.L', 'forearm.L', 'hand.L'])
      expect(dist(bonesAt().get(n)!.tail, e.tail(n))).toBeLessThan(1e-6);
  });

  it('bends knees forwards and elbows backwards from straight limbs', () => {
    const rest = Object.fromEntries(
      ['thigh.L', 'shin.L', 'upper_arm.L', 'forearm.L'].map((n) => [
        n,
        { rotation_euler: [0, 0, 0] as Vec3 },
      ]),
    );
    run('pose.transforms_set', { object: anna, bones: rest });
    const foot = gesture(['foot.L'], { kind: 'translate', delta: [0, 0, 0.2] });
    const hip = foot.head('thigh.L');
    expect(foot.head('shin.L')[1]).toBeLessThan(hip[1] - 0.05);
    const hand = gesture(['hand.L'], { kind: 'translate', delta: [0, 0, 0.2] });
    expect(hand.head('forearm.L')[1]).toBeGreaterThan(hand.head('upper_arm.L')[1] + 0.05);
  });

  it('stretches towards what is out of reach without breaking', () => {
    const e = gesture(['hand.L'], { kind: 'translate', delta: [3, 0, 0] });
    const reach = dist(e.head('upper_arm.L'), e.head('hand.L'));
    const long =
      dist(e.head('upper_arm.L'), e.head('forearm.L')) + dist(e.head('forearm.L'), e.head('hand.L'));
    expect(reach).toBeGreaterThan(long * 0.995);
    expect(reach).toBeLessThanOrEqual(long);
    for (const c of e.changed.values()) expect(c.rotation_euler.every(Number.isFinite)).toBe(true);
  });

  it('keeps the feet planted when the hips go down, and lets them go when not pinned', () => {
    const feet = ['foot.L', 'foot.R'];
    const was = feet.map((f) => bonesAt().get(f)!.head);
    const g: PoseGesture = { kind: 'translate', delta: [0.03, 0, -0.18] };
    const held = gesture(['hips'], g, { pinned: feet });
    feet.forEach((f, i) => expect(dist(held.head(f), was[i])).toBeLessThan(1e-5));
    const free = gesture(['hips'], g);
    feet.forEach((f, i) => expect(dist(free.head(f), was[i])).toBeGreaterThan(0.15));
  });

  it('turns a chosen chain as one, or each bone of it about its own axis', () => {
    const fingers = ['index.1.L', 'index.2.L', 'index.3.L'];
    const e = editAt();
    expect(fingers.every((f) => e.has(f))).toBe(true);
    applyPoseGesture(e, fingers, { kind: 'rotate', axis: [1, 0, 0], angle: 0.4 });
    expect([...e.changed.keys()]).toEqual(['index.1.L']);
    applyPoseGesture(e, fingers, { kind: 'rotate', own: 0, angle: 0.4 });
    expect([...e.changed.keys()]).toEqual(fingers);
    const was = editAt();
    for (const f of fingers)
      expect(e.channels(f).rotation_euler[0] - was.channels(f).rotation_euler[0]).toBeCloseTo(0.4, 5);
  });

  it('bends a longer chain when asked to', () => {
    const one = gesture(['head'], { kind: 'translate', delta: [0.1, 0, 0] });
    expect([...one.changed.keys()]).toEqual(['head']);
    const three = gesture(['head'], { kind: 'translate', delta: [0.1, -0.05, -0.05], reach: 3 });
    expect([...three.changed.keys()]).toEqual(['chest', 'neck', 'head']);
    const at = editAt().tail('head');
    expect(dist(three.tail('head'), [at[0] + 0.1, at[1] - 0.05, at[2] - 0.05])).toBeLessThan(0.002);
  });
});

describe('pose.transforms_set', () => {
  const lift = { bones: { 'upper_arm.L': { rotation_euler: [-1, 0, 0] } }, keyframe: true };

  it('keys a pose of many bones in one step of the undo', () => {
    const undo = new Y.UndoManager(ctx.doc.sharedTypes(), {
      trackedOrigins: new Set([ctx.doc.origin]),
      captureTimeout: 0,
    });
    const before = ctx.doc.listFCurves(anna).length;
    const e = gesture(['hand.L', 'hand.R'], { kind: 'translate', delta: [0, -0.3, 0.2] });
    const r = store(e, { keyframe: true, frame: 12 });
    expect(r.frame).toBe(12);
    expect((r.bones as string[]).length).toBe(6);
    expect(dist(bonesAt(12).get('hand.R')!.head, e.head('hand.R'))).toBeLessThan(1e-6);
    undo.undo();
    expect(ctx.doc.listFCurves(anna).length).toBe(before);
  });

  it('lets a bone leave the pose before it instead of standing in the new one from the start', () => {
    run('pose.transforms_set', {
      object: anna,
      bones: { head: { rotation_euler: [0, 0, 0] } },
      keyframe: true,
      frame: 1,
    });
    const was = bonesAt(1).get('hand.L')!.head;
    run('pose.transforms_set', { object: anna, ...lift, frame: 20 });
    expect(dist(bonesAt(1).get('hand.L')!.head, was)).toBeLessThan(1e-6);
    expect(dist(bonesAt(20).get('hand.L')!.head, was)).toBeGreaterThan(0.3);
  });

  it('keys at the held frame of an object on twos, so that the pose shows', () => {
    run('anim.step', { objects: ['Anna'], step: 2 });
    const r = run('pose.transforms_set', { object: anna, ...lift, frame: 21 });
    expect(r.frame).toBe(20);
    expect(poseAt(ctx.doc, anna, 21)['upper_arm.L'].rotation_euler[0]).toBeCloseTo(-1, 6);
  });

  it('refuses what cannot show and names what is there', () => {
    expect(() => run('pose.transforms_set', { object: anna, bones: { tail: { scale: [1, 1, 1] } } })).toThrow(
      /no bone.*tail/i,
    );
    run('action.add', {
      name: 'nod',
      channels: [
        {
          bone: 'head',
          path: 'rotation_euler',
          keys: [
            { frame: 1, value: [0.2, 0, 0] },
            { frame: 9, value: [0, 0, 0] },
          ],
        },
      ],
    });
    run('nla.strip_add', { object: 'Anna', action: 'nod', frame: 1, until: 40 });
    const nod = { object: anna, bones: { head: { rotation_euler: [0, 0.3, 0] } } };
    expect(() => run('pose.transforms_set', nod)).toThrow(/clip/i);
    const r = run('pose.transforms_set', { ...nod, keyframe: true, frame: 5 });
    expect(JSON.stringify(r)).toMatch(/hide/i);
  });

  it('goes on in held poses where the keys before hold', () => {
    run('pose.transforms_set', { object: anna, ...lift, frame: 1 });
    run('anim.interpolation_type', { type: 'CONSTANT', objects: ['Anna'] });
    run('pose.transforms_set', {
      object: anna,
      bones: { 'upper_arm.L': { rotation_euler: [0.5, 0, 0] } },
      keyframe: true,
      frame: 9,
    });
    run('pose.transforms_set', { object: anna, ...lift, frame: 17 });
    expect(poseAt(ctx.doc, anna, 13)['upper_arm.L'].rotation_euler[0]).toBeCloseTo(0.5, 9);
  });
});

describe('previews', () => {
  it('show what storing gives, without a change of the document', () => {
    const e = gesture(['hand.L'], { kind: 'translate', delta: [0.1, -0.3, 0.3] });
    const poses = new Map([[anna, Object.fromEntries(e.changed)]]);
    const ev = new SceneEvaluator(ctx.doc);
    const plain = ev.evaluate(1);
    const shown = ev.evaluate(1, { preview: { poses } });
    const body = rigMembers(ctx.doc, anna).find((id) => ctx.doc.getObject(id)!.type === 'MESH')!;
    expect(shown.byId.get(body)!.meshKey).not.toBe(plain.byId.get(body)!.meshKey);
    store(e);
    const stored = new SceneEvaluator(ctx.doc).evaluate(1);
    for (const id of rigMembers(ctx.doc, anna)) {
      const a = shown.byId.get(id)!.mesh?.positions;
      const b = stored.byId.get(id)!.mesh?.positions;
      expect(a?.length).toBe(b?.length);
      if (a && b) for (let i = 0; i < a.length; i += 97) expect(a[i]).toBeCloseTo(b[i], 5);
    }
  });

  it('take a curve in place of the stored one, add one, or leave one out', () => {
    run('mesh.primitive_cube_add', {});
    const cube = ctx.state.activeId!;
    const curve = (v: number) => ({
      ...createFCurve({ target_type: 'object', target_id: cube, path: 'location', index: 0 }),
      keyframes: [{ frame: 1, value: v, interpolation: 'BEZIER' as const }],
    });
    ctx.doc.setFCurve(curve(1));
    const key = fcurveKey(curve(1));
    const x = (curves: Map<string, ReturnType<typeof curve> | null>) =>
      new SceneEvaluator(ctx.doc).evaluate(1, { preview: { curves } }).byId.get(cube)!.worldMatrix[12];
    expect(x(new Map())).toBe(1);
    expect(x(new Map([[key, curve(5)]]))).toBe(5);
    expect(x(new Map([[key, null]]))).toBe(0);
  });

  it('evaluate a few objects alone for ghosts', () => {
    const ids = new Set(rigMembers(ctx.doc, anna));
    run('mesh.primitive_cube_add', {});
    const r = new SceneEvaluator(ctx.doc).evaluate(1, { only: ids });
    expect(r.objects.map((o) => o.id).sort()).toEqual([...ids].sort());
    expect(armatureOf(ctx.doc, ctx.doc.getObject([...ids][0])!)!.id).toBe(anna);
  });
});

describe('poses as data', () => {
  it('mixes, goes beyond, mirrors twice to itself, and finds the keyed poses around', () => {
    run('desk.actor_pose', { actor: anna, pose: 'point', frame: 1 });
    run('desk.actor_pose', { actor: anna, pose: 'crouch', frame: 25 });
    const [a, b] = [poseAt(ctx.doc, anna, 1), poseAt(ctx.doc, anna, 25)];
    expect(Object.keys(poseChanges(b, blendPoses(a, b, 1), 1e-9))).toEqual([]);
    expect(Object.keys(poseChanges(a, blendPoses(a, b, 0), 1e-9))).toEqual([]);
    const past = blendPoses(a, b, 1.2);
    expect(past.hips.location[1] - b.hips.location[1]).toBeCloseTo(
      0.2 * (b.hips.location[1] - a.hips.location[1]),
      9,
    );
    expect(Object.keys(poseChanges(a, mirroredPose(mirroredPose(a))))).toEqual([]);
    expect(posesAround(ctx.doc, anna, 10)).toEqual({ before: 1, after: 19 });
  });
});

describe('motion paths and takes', () => {
  it('samples the place of a bone as the scene evaluates it', () => {
    run('desk.actor_move', { actor: anna, points: [[0, -3, 0]], frame_start: 1 });
    const path = sampleMotionPath(ctx.doc, { object: anna, bone: 'foot.L', end: 'head' }, 1, 40, 1);
    expect(path.length).toBe(120);
    const o = new FrameState(ctx.doc, 17).boneMatrix(anna, 'foot.L')!.matrix;
    expect([...path.slice(48, 51)]).toEqual([o[12], o[13], o[14]]);
  });

  it('makes few keys of a trembling take, without delay', () => {
    const f = (x: number) => Math.sin(x / 14) * 0.5;
    const samples = Array.from({ length: 240 }, (_, i) => {
      const frame = 1 + i * 0.4;
      return { frame, values: [f(frame) + Math.sin(i * 2.1) * 0.004] };
    });
    const [v] = resampleTake(samples, 1, 96);
    const keys = takeKeys(v, 1, 3, 0.004);
    expect(keys.length).toBeLessThan(16);
    const fc = {
      ...createFCurve({ target_type: 'object', target_id: 'x', path: 'location', index: 0 }),
      keyframes: keys,
    };
    for (let i = 1; i <= 96; i++) expect(Math.abs(evaluateFCurve(fc, i)! - f(i))).toBeLessThan(0.02);
    const still = smoothTake([1, 1, 1, 1, 1], 3);
    expect([...still].every((x) => Math.abs(x - 1) < 1e-12)).toBe(true);
  });

  it('anim.record replaces the range, keeps what lies outside and turns on over a full turn', () => {
    run('mesh.primitive_cube_add', {});
    const cube = ctx.state.activeId!;
    const key = (index: number) =>
      fcurveKey({ target_type: 'object', target_id: cube, path: 'rotation_euler', index });
    run('anim.keyframe_insert_property', {
      target_type: 'object',
      target: cube,
      path: 'rotation_euler',
      index: 2,
      frame: 100,
      value: 3,
    });
    const spin = Array.from({ length: 60 }, (_, i) => {
      const a = i * 0.2;
      return [0, 0, a > Math.PI ? a - 2 * Math.PI * Math.ceil((a - Math.PI) / (2 * Math.PI)) : a];
    });
    const r = run('anim.record', {
      object: cube,
      from: 10,
      channels: [{ path: 'rotation_euler', samples: spin }],
      smooth: 0,
    });
    expect(r.to).toBe(69);
    const fc = ctx.doc.getFCurve(key(2))!;
    expect(fc.keyframes.at(-1)!.frame).toBe(100);
    expect(evaluateFCurve(fc, 69)).toBeCloseTo(59 * 0.2, 2);
    expect(() =>
      run('anim.record', { object: cube, from: 1, channels: [{ path: 'lens', samples: [1, 2] }] }),
    ).toThrow(/lens/);
  });
});

describe('Pose Mode', () => {
  it('is entered from any part of a character and refused for other things', () => {
    const body = rigMembers(ctx.doc, anna)[0];
    ctx.state.selectedIds = [body];
    ctx.state.activeId = body;
    run('object.mode_set', { mode: 'POSE' });
    expect([ctx.state.mode, ctx.state.activeId]).toEqual(['POSE', anna]);
    run('object.mode_set', { mode: 'OBJECT' });
    run('mesh.primitive_cube_add', {});
    expect(() => run('object.mode_set', { mode: 'POSE' })).toThrow(/character|armature/i);
  });
});

describe('the modes that work on a mesh', () => {
  it('take the mesh under the root of a model, and say which there are of several', () => {
    run('object.empty_add', { name: 'Root' });
    const root = ctx.state.activeId!;
    expect(() => run('object.mode_set', { mode: 'EDIT' })).toThrow(/requires an active mesh/);
    const part = (name: string, add: string): string => {
      run(add, {});
      const id = ctx.state.activeId!;
      ctx.doc.updateObject(id, { name, parent: root });
      return id;
    };
    const first = part('Lid', 'mesh.primitive_cube_add');
    const on = (id: string): void => {
      ctx.state.mode = 'OBJECT';
      ctx.state.activeId = id;
      ctx.state.selectedIds = [id];
    };
    for (const mode of ['EDIT', 'SCULPT', 'TEXTURE_PAINT']) {
      on(root);
      run('object.mode_set', { mode });
      expect([ctx.state.mode, ctx.state.activeId, ctx.state.selectedIds]).toEqual([mode, first, [first]]);
    }
    on(root);
    const ball = part('Ball', 'mesh.primitive_uv_sphere_add');
    on(root);
    expect(() => run('object.mode_set', { mode: 'EDIT' })).toThrow(/2 meshes.*'Ball', 'Lid'/);
    expect(ctx.state).toMatchObject({ mode: 'OBJECT', activeId: root });
    run('object.mode_set', { mode: 'TEXTURE_PAINT' });
    expect(ctx.state.activeId).toBe(ball);
  });
});
