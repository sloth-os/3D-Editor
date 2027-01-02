import { beforeEach, describe, expect, it } from 'vitest';
import {
  FrameState,
  SceneDoc,
  bonesOfClips,
  createEditorState,
  createOperatorRegistry,
  exportScene,
  extractUnit,
  fixWeight,
  getShots,
  momentOf,
  movedFixes,
  offsetsAt,
  removeBones,
  renameBone,
  usualEases,
  type BoneChannels,
  type EditorState,
  type Mat4,
  type ObjectData,
  type OperatorContext,
  type PoseFix,
  type Vec3,
} from '../src';
import { compose4, invert4, multiply4 } from '../src/math/mat4';
import { quatFromEuler, multiplyQuat } from '../src/math/quat';
import { cross3, dot3, length3, normalize3, scale3, sub3 } from '../src/math/vec3';
import { decodeUnit } from '../src/desk/units';
import { shownParts } from '../src/film/shown';

/* Corrections on top of finished motion (docs/film-animation.md, "Corrections"). */

const registry = createOperatorRegistry();
let doc: SceneDoc;
let state: EditorState;
let reports: string[];

function run<R = any>(id: string, params?: unknown): R {
  const ctx: OperatorContext = {
    doc,
    state,
    origin: doc.origin,
    source: 'test',
    report: (_level, text) => void reports.push(text),
  };
  const r = registry.run<R>(ctx, id, params);
  if (!r.ok) throw new Error(`${id}: ${r.code}: ${r.error}`);
  return r.result as R;
}
const refused = (id: string, params: unknown): string => {
  const before = JSON.stringify(doc.toSnapshot());
  let text = '';
  try {
    run(id, params);
  } catch (e) {
    text = (e as Error).message;
  }
  expect(text).not.toBe('');
  expect(JSON.stringify(doc.toSnapshot())).toBe(before);
  return text;
};

const DEG = Math.PI / 180;
const object = (name: string): ObjectData => doc.resolveObject(name)!;
const fixes = (name = 'Ann') => object(name).pose.fixes ?? [];
const apart = (a: readonly number[], b: readonly number[]) => Math.hypot(...a.map((v, i) => v - b[i]));
/** A walk as a strip, over it a clip that bends the left arm and nods, and keys by hand in the back: a mix of all. */
const acting = (name = 'Ann', at: number[] = [0, 0, 0]) => {
  run('desk.actor_add', { kind: 'woman', name, location: at });
  run('desk.actor_move', { actor: name, points: [[at[0], at[1] - 3, 0]], frame_start: 1, frame_end: 73 });
  run('nla.push_down', { object: name });
  const c = (bone: string, keys: [number, number[]][]) => ({
    bone,
    path: 'rotation_euler',
    keys: keys.map(([frame, value]) => ({ frame, value })),
  });
  run('action.add', {
    name: `${name} gestures`,
    rig: 'humanoid',
    from: 1,
    to: 97,
    channels: [
      c('upper_arm.L', [
        [1, [0.2, 0, -0.3]],
        [49, [1.1, 0.3, -0.5]],
        [97, [0.3, 0, -0.2]],
      ]),
      c('forearm.L', [
        [1, [0.3, 0, 0]],
        [49, [1.5, 0, 0]],
        [97, [0.4, 0, 0]],
      ]),
      c('head', [
        [1, [0, 0, 0]],
        [49, [0.25, 0.4, 0]],
        [97, [0, 0, 0]],
      ]),
    ],
  });
  run('nla.strip_add', { object: name, action: `${name} gestures`, frame: 1 });
  for (const [frame, x] of [
    [1, 0.02],
    [60, 0.15],
  ])
    run('pose.transforms_set', {
      object: name,
      bones: { spine: { rotation_euler: [x, 0, 0] } },
      keyframe: true,
      frame,
    });
};
/** The channels of bones as they are seen at a frame. */
const pose = (frame: number, name = 'Ann', of = doc): Record<string, BoneChannels> =>
  new FrameState(of, frame).posedBones(of.resolveObject(name)!.id);
/** A bone at a frame, in the world. */
const matrix = (b: string, frame: number, name = 'Ann'): Mat4 =>
  new FrameState(doc, frame).boneMatrix(object(name).id, b)!.matrix;
const at = (b: string, frame: number, name = 'Ann'): Vec3 => {
  const m = matrix(b, frame, name);
  return [m[12], m[13], m[14]];
};
/** A way in the world as the figure has it, whose left is its own x. */
const inFigure = (v: readonly number[], frame = 49, name = 'Ann'): Vec3 => {
  const m = new FrameState(doc, frame).world(object(name).id)!;
  return [0, 1, 2].map((i) => [0, 1, 2].reduce((s, k) => s + m[4 * i + k] * v[k], 0)) as Vec3;
};
/** The angle between two turns (degrees). */
const between = (a: readonly number[], b: readonly number[]): number => {
  const [p, q] = [quatFromEuler(a as Vec3), quatFromEuler(b as Vec3)];
  const d = Math.abs(p.reduce((s, v, i) => s + v * q[i], 0));
  return (2 * Math.acos(Math.min(1, d))) / DEG;
};
/** How far whole poses differ: turns in degrees, places in millimetres. */
const differ = (a: Record<string, BoneChannels>, b: Record<string, BoneChannels>): number =>
  Math.max(
    ...Object.keys(a).flatMap((n) => [
      between(a[n].rotation_euler, b[n].rotation_euler),
      apart(a[n].location, b[n].location) * 1000,
      apart(a[n].scale, b[n].scale) * 100,
    ]),
  );
/** All there is that moves somebody, but for the corrections. */
const motion = (name = 'Ann') =>
  JSON.stringify([
    doc.listFCurves(object(name).id),
    object(name).nla_tracks,
    object(name).pose.bones,
    doc.listActions(),
  ]);

beforeEach(() => {
  doc = SceneDoc.create({ empty: true });
  doc.updateScene({ fps: 24, frame_start: 1, frame_end: 120 });
  state = createEditorState();
  reports = [];
});

describe('anim.fix', () => {
  it('turns a bone by as much at every frame, whatever plays there, and leaves what plays alone', () => {
    acting();
    const was = [10, 40, 60, 90].map((f) => pose(f));
    const before = motion();
    const r = run('anim.fix', {
      object: 'Ann',
      name: 'Arm in',
      frame: 40,
      from: 30,
      until: 70,
      ease_in: 0,
      ease_out: 0,
      turn: { 'upper_arm.L': [20, 0, 0] },
    });
    expect(motion()).toBe(before);
    expect(r.fix).toMatchObject({ name: 'Arm in', from: 30, until: 70, amount: 1, set_at: [40] });
    expect(r.fix.bones).toEqual({ 'upper_arm.L': { turned_deg: 20 } });
    for (const [i, f] of [10, 40, 60, 90].entries()) {
      const now = pose(f);
      const by = f === 40 || f === 60 ? 20 : 0;
      expect(between(now['upper_arm.L'].rotation_euler, was[i]['upper_arm.L'].rotation_euler)).toBeCloseTo(
        by,
        4,
      );
      // about the bone's own axis: the turn comes after the one that is there
      const q = multiplyQuat(
        quatFromEuler(was[i]['upper_arm.L'].rotation_euler),
        quatFromEuler([by * DEG, 0, 0]),
      );
      const is = quatFromEuler(now['upper_arm.L'].rotation_euler);
      expect(Math.abs(q.reduce((s, v, k) => s + v * is[k], 0))).toBeCloseTo(1, 8);
      for (const b of ['forearm.L', 'head', 'hips', 'thigh.R']) expect(now[b]).toEqual(was[i][b]);
    }
    // a document without corrections has no word of them
    run('anim.fix_remove', { object: 'Ann' });
    expect('fixes' in object('Ann').pose).toBe(false);
    expect(differ(pose(40), was[1])).toBeLessThan(1e-4);
  });

  it('comes and goes softly, and is whole where it holds', () => {
    acting();
    const was = (f: number) => pose(f).head.rotation_euler;
    const base = new Map([24, 27, 30, 50, 53, 56].map((f) => [f, was(f)]));
    run('anim.fix', {
      object: 'Ann',
      frame: 40,
      from: 30,
      until: 50,
      ease_in: 6,
      ease_out: 6,
      turn: { head: [-16, 0, 0] },
    });
    const by = (f: number) => between(was(f), base.get(f)!);
    expect([24, 27, 30, 50, 53, 56].map((f) => Number(by(f).toFixed(3)))).toEqual([0, 8, 16, 16, 8, 0]);
    expect([29, 30, 31].map((f) => fixWeight({ from: 30, until: 30, ease_in: 0, ease_out: 0 }, f))).toEqual([
      0, 1, 0,
    ]);
    // half of it, twice as much, nothing
    run('anim.fix_update', { object: 'Ann', amount: 0.5 });
    expect(by(30)).toBeCloseTo(8, 4);
    run('anim.fix_update', { object: 'Ann', amount: 2 });
    expect(by(50)).toBeCloseTo(32, 4);
    run('anim.fix_update', { object: 'Ann', mute: true });
    expect(by(50)).toBe(0);
  });

  it('lowers shoulders by three centimetres through a shot and leaves the feet where they are', () => {
    acting();
    run('desk.shot_add', { name: 'A', frame_start: 1, frame_end: 48 });
    run('desk.shot_add', { name: 'B', frame_start: 49, frame_end: 96 });
    const [l, r, foot] = ['upper_arm.L', 'upper_arm.R', 'foot.L'].map((b) => at(b, 20));
    const then = at('upper_arm.L', 60);
    const out = run('anim.fix', {
      object: 'Ann',
      frame: 20,
      move: { 'shoulder.L': [0, 0, -0.03], 'shoulder.R': [0, 0, -0.03] },
    });
    // the whole shot, from cut to cut, and no frame more
    expect(out.fix).toMatchObject({
      name: 'Left shoulder and right shoulder',
      from: 1,
      until: 48,
      ease_in: 0,
      ease_out: 0,
      shots: ['A'],
    });
    for (const [b, was] of [
      ['upper_arm.L', l],
      ['upper_arm.R', r],
    ] as const) {
      const now = at(b, 20);
      expect(now[2] - was[2]).toBeLessThan(-0.024);
      expect(now[2] - was[2]).toBeGreaterThan(-0.035);
    }
    expect(out.moved_m['shoulder.L'][2]).toBeCloseTo(at('upper_arm.L', 20)[2] - l[2], 3);
    expect(apart(at('foot.L', 20), foot)).toBeLessThan(1e-6);
    expect(apart(at('upper_arm.L', 60), then)).toBeLessThan(1e-9);
  });

  it('swings an elbow out while shoulder and hand stay, and says when an arm is too straight for it', () => {
    acting();
    const [shoulder, hand, elbow] = ['upper_arm.L', 'hand.L', 'forearm.L'].map((b) => at(b, 49));
    const heading = matrix('hand.L', 49).slice(0, 12);
    // the elbow can go round the line from shoulder to hand, so at first it goes square to that and to its bend
    const line = normalize3(sub3(hand, shoulder));
    const way = inFigure(scale3(normalize3(cross3(line, sub3(elbow, shoulder))), 0.05));
    const out = run('anim.fix', {
      object: 'Ann',
      name: 'Elbow out of the coat',
      frame: 49,
      from: 47,
      until: 51,
      move: { 'elbow.L': way },
    });
    expect(out.warnings).toBeUndefined();
    expect(out.fix).toMatchObject({ ease_in: 5, ease_out: 5 });
    // as far over as it was told to be, wherever its circle takes it besides
    const moved = sub3(at('forearm.L', 49), elbow);
    expect(dot3(way, inFigure(moved)) / 0.05).toBeCloseTo(0.05, 4);
    expect(length3(moved)).toBeLessThan(0.07);
    expect(apart(at('upper_arm.L', 49), shoulder)).toBeLessThan(1e-5);
    expect(apart(at('hand.L', 49), hand)).toBeLessThan(1e-4);
    expect(apart(matrix('hand.L', 49).slice(0, 12), heading)).toBeLessThan(1e-4);
    expect(apart(out.moved_m['elbow.L'], [0, 0, 0])).toBeCloseTo(length3(moved), 3);
    // round its circle it gets no farther than the other side
    const r = run('anim.fix', {
      object: 'Ann',
      name: 'Too far',
      frame: 49,
      move: { 'elbow.L': [0.9, 0, 0] },
    });
    expect(r.warnings.join()).toMatch(/left elbow came .* cm short .* swings round/);
    expect(apart(at('hand.L', 49), hand)).toBeLessThan(1e-4);
  });

  it('bends the knees when the hips go down, and leaves planted feet', () => {
    acting();
    const feet = ['foot.L', 'foot.R'].map((b) => at(b, 90));
    const hips = at('hips', 90);
    run('anim.fix', { object: 'Ann', frame: 90, from: 85, until: 95, move: { hips: [0, 0, -0.08] } });
    expect(at('hips', 90)[2] - hips[2]).toBeCloseTo(-0.08, 4);
    for (const [i, b] of ['foot.L', 'foot.R'].entries()) expect(apart(at(b, 90), feet[i])).toBeLessThan(1e-4);
    // told to let them go, they come along
    run('anim.fix', {
      object: 'Ann',
      name: 'All down',
      frame: 90,
      from: 85,
      until: 95,
      stay: [],
      move: { hips: [0, 0, -0.1] },
    });
    expect(at('foot.L', 90)[2] - feet[0][2]).toBeCloseTo(-0.1, 3);
  });

  it('goes by metres of the world for a figure that is larger than it was made', () => {
    acting();
    doc.updateObject(object('Ann').id, { scale: [1.5, 1.5, 1.5] });
    const hand = at('hand.R', 20);
    const out = run('anim.fix', { object: 'Ann', frame: 20, move: { 'hand.R': [0, -0.1, 0.1] } });
    expect(apart(at('hand.R', 20), hand)).toBeCloseTo(Math.hypot(0.1, 0.1), 2);
    expect(apart(out.moved_m['hand.R'], [0, -0.1, 0.1])).toBeLessThan(0.005);
  });

  it('is set at several frames, and a bone that comes in later is left alone where nobody spoke of it', () => {
    acting();
    const base = new Map([30, 40, 50, 60].map((f) => [f, pose(f)]));
    const by = (b: string, f: number) => between(pose(f)[b].rotation_euler, base.get(f)![b].rotation_euler);
    const fix = (frame: number, params: object) =>
      run('anim.fix', { object: 'Ann', name: 'Look up', frame, from: 30, until: 60, ...params });
    fix(30, { turn: { head: [-10, 0, 0] } });
    expect(by('head', 60)).toBeCloseTo(10, 4);
    fix(60, { turn: { head: [-10, 0, 0], neck: [6, 0, 0] } });
    // at 60 ten degrees more than there were, at 30 as before; the neck was never touched there
    expect(
      [by('head', 30), by('head', 60), by('neck', 30), by('neck', 60)].map((v) => Number(v.toFixed(3))),
    ).toEqual([10, 20, 0, 6]);
    expect(by('head', 50)).toBeGreaterThan(10.5);
    expect(by('head', 50)).toBeLessThan(19.5);
    expect(fixes()[0].keys.map((k) => k.frame)).toEqual([30, 60]);
    // by as much at all of them
    fix(60, { turn: { head: [-5, 0, 0] }, throughout: true });
    expect([by('head', 30), by('head', 60)].map((v) => Number(v.toFixed(3)))).toEqual([15, 25]);
    // what was set at one frame goes by itself
    run('anim.fix_remove', { object: 'Ann', fixes: ['look up'], frame: 30 });
    expect(by('head', 30)).toBeCloseTo(25, 3);
    run('anim.fix_remove', { object: 'Ann', bones: ['head'] });
    expect([by('head', 60), by('neck', 60)].map((v) => Number(v.toFixed(3)))).toEqual([0, 6]);
  });

  it('is set at another frame as it is there, to be changed there alone', () => {
    acting();
    const base = new Map([30, 45, 60].map((f) => [f, pose(f)]));
    const by = () =>
      [30, 45, 60].map((f) =>
        Number(between(pose(f).head.rotation_euler, base.get(f)!.head.rotation_euler).toFixed(3)),
      );
    const call = { object: 'Ann', name: 'Chin', from: 30, until: 60 };
    run('anim.fix', { ...call, frame: 30, turn: { head: [-12, 0, 0] } });
    const r = run('anim.fix', { object: 'Ann', name: 'chin', frame: 60 });
    expect(r.fix).toMatchObject({ name: 'Chin', from: 30, until: 60, set_at: [30, 60] });
    expect(by()).toEqual([12, 12, 12]);
    run('anim.fix', { object: 'Ann', name: 'Chin', frame: 60, turn: { head: [12, 0, 0] } });
    expect(by()).toEqual([12, 6, 0]);
    expect(refused('anim.fix', { object: 'Ann', name: 'Shin', frame: 60 })).toContain(
      "no correction 'Shin' yet",
    );
  });

  it('shows bones just as they are given, over another correction too', () => {
    acting();
    run('anim.fix', {
      object: 'Ann',
      name: 'One',
      frame: 50,
      turn: { 'forearm.L': [15, 20, 0], chest: [4, 0, 3] },
      amount: 0.5,
    });
    run('anim.fix', { object: 'Ann', name: 'Two', frame: 50, turn: { 'forearm.L': [0, 10, 9] } });
    const want = {
      'forearm.L': { rotation_euler: [1.2, 0.2, -0.1] },
      hips: { location: [0.02, 0.01, -0.03] },
    };
    // the lower one of both is changed: what lies above it is taken into account, and its share
    run('anim.fix', { object: 'Ann', name: 'One', frame: 50, bones: want });
    const now = pose(50);
    expect(between(now['forearm.L'].rotation_euler, want['forearm.L'].rotation_euler)).toBeLessThan(0.001);
    expect(apart(now.hips.location, want.hips.location)).toBeLessThan(1e-6);
    expect(fixes().map((f) => f.name)).toEqual(['One', 'Two']);
  });

  it('lies over a look: the head goes on following, with the chin lower', () => {
    acting();
    run('object.empty_add', { location: [1, -6, 1.5] });
    const empty = doc.listObjects().find((o) => o.type === 'EMPTY')!;
    doc.updateObject(empty.id, { name: 'Bird' });
    run('desk.actor_look_at', { actor: 'Ann', target: 'Bird', frame: 10 });
    const was = [30, 60].map((f) => matrix('head', f));
    run('anim.fix', {
      object: 'Ann',
      name: 'Chin',
      frame: 30,
      from: 20,
      until: 80,
      turn: { head: [12, 0, 0] },
    });
    for (const [i, f] of [30, 60].entries()) {
      const now = matrix('head', f);
      const cos = (k: number) => [0, 1, 2].reduce((s, j) => s + was[i][4 * k + j] * now[4 * k + j], 0);
      expect(cos(0)).toBeCloseTo(1, 5);
      expect(Math.acos(cos(1)) / DEG).toBeCloseTo(12, 2);
    }
    // set as it is to be seen: what the look gives is under it
    const seen = { head: { rotation_euler: [0.1, 0.2, 0.05] } };
    run('anim.fix', { object: 'Ann', name: 'Chin', frame: 30, bones: seen });
    const o = object('Ann');
    const { bones } = new FrameState(doc, 30).pose(o.id)!;
    const head = bones.get('head')!;
    const up = bones.get(doc.getArmature(o.data!)!.bones.find((b) => b.name === 'head')!.parent!)!;
    // the head against what it stands on: inv(parent · inv(its rest) · rest) · head
    const local = multiply4(
      invert4(multiply4(up.matrix, multiply4(invert4(up.rest), head.rest))),
      head.matrix,
    );
    const wanted = compose4([0, 0, 0], seen.head.rotation_euler as Vec3, [1, 1, 1]);
    for (const k of [0, 1, 2, 4, 5, 6, 8, 9, 10]) expect(local[k]).toBeCloseTo(wanted[k], 4);
  });

  it('leaves a pinned hand where it is pinned, and says so', () => {
    acting();
    run('anim.pin', { actor: 'Ann', parts: ['hand.L'], from: 80, until: 95 });
    const hand = at('hand.L', 90);
    const shoulder = at('upper_arm.L', 90);
    run('anim.fix', {
      object: 'Ann',
      name: 'Shoulder',
      frame: 90,
      from: 80,
      until: 95,
      move: { 'shoulder.L': [0, 0, -0.03] },
    });
    expect(shoulder[2] - at('upper_arm.L', 90)[2]).toBeGreaterThan(0.02);
    expect(apart(at('hand.L', 90), hand)).toBeLessThan(1e-3);
    const r = run('anim.fix', {
      object: 'Ann',
      name: 'Hand',
      frame: 90,
      from: 80,
      until: 95,
      move: { 'hand.L': [0, 0, 0.1] },
    });
    expect(r.warnings.join()).toContain('is pinned at frame 90');
    expect(apart(at('hand.L', 90), hand)).toBeLessThan(1e-3);
  });

  it('holds on the frames a figure on twos shows', () => {
    acting();
    run('anim.step', { objects: ['Ann'], step: 3 });
    const was = new Map([30, 31, 32, 33].map((f) => [f, pose(f)]));
    run('anim.fix', {
      object: 'Ann',
      frame: 32,
      from: 31,
      until: 60,
      ease_in: 0,
      turn: { head: [10, 0, 0] },
    });
    const by = (f: number) => between(pose(f).head.rotation_euler, was.get(f)!.head.rotation_euler);
    expect([30, 31, 32, 33].map((f) => Number(by(f).toFixed(3)))).toEqual([0, 10, 10, 10]);
  });
});

describe('what is keyed where a correction lies', () => {
  const fixed = () =>
    run('anim.fix', {
      object: 'Ann',
      name: 'Posture',
      frame: 40,
      from: 20,
      until: 60,
      turn: { chest: [-8, 0, 0], 'upper_arm.L': [10, 0, 5], head: [0, 12, 0] },
      bones: { hips: { location: [0.01, 0.02, 0] } },
    });

  it('is seen as it was asked for: poses set, copied and struck', () => {
    acting();
    fixed();
    const given = { chest: { rotation_euler: [0.1, 0.05, 0] }, hips: { location: [0, 0.01, -0.05] } };
    run('pose.transforms_set', { object: 'Ann', bones: given, keyframe: true, frame: 40 });
    expect(between(pose(40).chest.rotation_euler, given.chest.rotation_euler)).toBeLessThan(1e-4);
    expect(apart(pose(40).hips.location, given.hips.location)).toBeLessThan(1e-9);

    // from a frame under the correction to one beside it, and the other way round
    for (const [from, to] of [
      [45, 90],
      [90, 50],
    ]) {
      const want = pose(from);
      run('pose.copy', { object: 'Ann', frame: from, to_frame: to });
      expect(differ(want, pose(to))).toBeLessThan(0.001);
    }
    run('pose.library_save', { object: 'Ann', name: 'Ready', frame: 40 });
    const ready = pose(40);
    run('pose.library_apply', { object: 'Ann', pose: 'Ready', frame: 55 });
    expect(differ(ready, pose(55))).toBeLessThan(0.001);
  });

  it('stays what it is when the motion is baked, and is in a clip that is made of what is seen', () => {
    acting();
    fixed();
    const was = [10, 30, 40, 59, 80].map((f) => pose(f));
    const same = (most: number) => {
      for (const [i, f] of [10, 30, 40, 59, 80].entries()) expect(differ(pose(f), was[i])).toBeLessThan(most);
    };
    const there = JSON.stringify(fixes());
    run('action.create_from', { object: 'Ann', from: 1, to: 97, bake: true, name: 'All of it' });
    const snapshot = doc.toSnapshot();
    run('nla.bake', { object: 'Ann', from: 1, to: 97, into: 'KEYS', tolerance: 0.0001 });
    same(0.05);
    expect(JSON.stringify(fixes())).toBe(there);
    doc = SceneDoc.fromSnapshot(snapshot);
    run('nla.bake', { object: 'Ann', from: 1, to: 97, into: 'CLIP' });
    same(0.01);

    // somebody else who plays the clip stands just so, without a correction
    run('desk.actor_add', { kind: 'woman', name: 'Eve', location: [3, 0, 0] });
    run('nla.strip_add', { object: 'Eve', action: 'All of it', frame: 1 });
    expect(fixes('Eve')).toEqual([]);
    for (const b of ['chest', 'upper_arm.L', 'head'])
      expect(between(pose(40, 'Eve')[b].rotation_euler, was[2][b].rotation_euler)).toBeLessThan(0.01);
  });

  it('is acted under it: gestures, reaches and feet set down key the same with a correction on top', () => {
    acting();
    run('object.empty_add', { location: [0.3, -3.5, 1.2] });
    doc.updateObject(doc.listObjects().find((o) => o.type === 'EMPTY')!.id, { name: 'Bell' });
    const before = doc.toSnapshot();
    const act = (): string[] => {
      const { id } = object('Ann');
      run('anim.ground', { actor: 'Ann', from: 80, to: 100 });
      run('action.apply', { actor: 'Ann', clip: 'nod', frame: 86 });
      run('anim.reach', { actor: 'Ann', hand: 'right', object: 'Bell', frame: 100, until: 110 });
      return doc
        .listFCurves(id)
        .map((c) => JSON.stringify([c.path, c.index, c.keyframes]))
        .sort();
    };
    const bare = act();
    doc = SceneDoc.fromSnapshot(before);
    run('anim.fix', {
      object: 'Ann',
      name: 'Lean',
      frame: 90,
      from: 70,
      until: 120,
      turn: { chest: [14, 0, 0], 'thigh.L': [5, 0, 0], 'upper_arm.R': [0, 0, 8] },
    });
    expect(act()).toEqual(bare);
  });

  it('is told of when a clip would hide it, with the way out', () => {
    acting();
    const text = refused('pose.transforms_set', {
      object: 'Ann',
      bones: { head: { rotation_euler: [0.1, 0, 0] } },
    });
    expect(text).toContain('anim.fix');
    const played = bonesOfClips(doc, object('Ann'));
    expect(['upper_arm.L', 'thigh.R', 'head'].every((b) => played.has(b))).toBe(true);
    // (keyed by hand: the clips do not show there)
    expect(played.has('spine')).toBe(false);
  });
});

describe('what becomes of a correction', () => {
  it('goes along into a copy, a renamed bone and a clip of a glTF file, and ends with its bones', () => {
    run('desk.actor_add', { kind: 'woman', name: 'Ann' });
    run('anim.fix', {
      object: 'Ann',
      frame: 10,
      from: 5,
      until: 20,
      turn: { 'forearm.R': [30, 0, 0], head: [5, 0, 0] },
    });
    const { data } = exportScene(doc, 'gltf', {});
    const text = typeof data === 'string' ? data : new TextDecoder().decode(data);
    expect(JSON.parse(text).animations?.length).toBeGreaterThan(0);

    state.selectedIds = [object('Ann').id];
    state.activeId = object('Ann').id;
    run('object.duplicate', { offset: [1, 0, 0] });
    const copy = doc.listObjects().find((o) => o.type === 'ARMATURE' && o.name !== 'Ann')!;
    expect(copy.pose.fixes).toEqual(fixes());
    const was = pose(10, copy.name)['forearm.R'];
    renameBone(doc, copy.data!, 'forearm.R', 'lower arm');
    const named = doc.getObject(copy.id)!.pose.fixes![0].keys[0];
    for (const list of [named.bones, named.over!])
      expect(Object.keys(list).sort()).toEqual(['head', 'lower arm']);
    expect(pose(10, copy.name)['lower arm'].rotation_euler).toEqual(was.rotation_euler);
    removeBones(doc, copy.data!, ['lower arm']);
    expect(Object.keys(doc.getObject(copy.id)!.pose.fixes![0].keys[0].bones)).toEqual(['head']);
    removeBones(doc, copy.data!, ['head']);
    expect('fixes' in doc.getObject(copy.id)!.pose).toBe(false);
  });

  it('grows with the body it is for, and stays with the clips when the figure goes to another desk', () => {
    run('character.create', { preset: 'amara', name: 'Ann', detail: 0 });
    run('anim.fix', { object: 'Ann', frame: 10, move: { hips: [0, 0, -0.06] }, turn: { head: [8, 0, 0] } });
    const hips = () => doc.getArmature(object('Ann').data!)!.bones.find((b) => b.name === 'hips')!.head[2];
    const [legs, knee] = [hips(), pose(10)['shin.L'].rotation_euler];
    const move = () => length3(fixes()[0].keys[0].bones.hips.move!);
    expect(move()).toBeCloseTo(0.06, 4);
    run('character.update', { character: 'Ann', height: 1.3 });
    expect(hips()).toBeLessThan(0.9 * legs);
    expect(move()).toBeCloseTo((0.06 * hips()) / legs, 4);
    // so the knees bend as they did, and the feet stay on the ground
    expect(between(pose(10)['shin.L'].rotation_euler, knee)).toBeLessThan(1);
    const sole = at('foot.L', 10)[2];
    run('anim.fix_update', { object: 'Ann', mute: true });
    expect(at('foot.L', 10)[2]).toBeCloseTo(sole, 2);

    const { data } = extractUnit(doc, { kind: 'figure', actor: object('Ann').id }, { deskVersion: '1' });
    const kept = Object.values(decodeUnit(data).body.blocks.objects ?? {});
    expect(kept.filter((o) => o.type === 'ARMATURE')).toMatchObject([{ pose: { bones: {} } }]);
    expect(JSON.stringify(kept)).not.toContain('"fixes"');
  });

  it('moves in time with the keys of a shot, and goes with frames that are cut', () => {
    acting();
    run('desk.shot_add', { name: 'A', frame_start: 1, frame_end: 48 });
    run('desk.shot_add', { name: 'B', frame_start: 49, frame_end: 96 });
    run('anim.fix', {
      object: 'Ann',
      name: 'In A',
      frame: 30,
      from: 26,
      until: 34,
      turn: { head: [9, 0, 0] },
    });
    run('anim.fix', { object: 'Ann', name: 'In B', frame: 60, turn: { head: [-9, 0, 0] } });
    const was = pose(60);
    run('film.shot_time', { shot: 'A', by: 1, at: 0.25 });
    expect(fixes().map((f) => [f.name, f.from, f.until, f.keys[0].frame])).toEqual([
      ['In A', 50, 58, 54],
      ['In B', 73, 120, 84],
    ]);
    expect(getShots(doc)[1]).toMatchObject({ frame_start: 73, frame_end: 120 });
    expect(differ(pose(84), was)).toBeLessThan(0.01);
    const f = (from: number, until: number, frame: number): PoseFix => ({
      id: 'x',
      name: 'x',
      from,
      until,
      ease_in: 0,
      ease_out: 0,
      keys: [{ frame, bones: { head: { turn: [0.1, 0, 0] } } }],
    });
    // (the frames 10 to 20 are cut out)
    const cut = (t: number) => (t <= 10 ? t : t <= 20 ? 10 : t - 10);
    expect(movedFixes([f(12, 18, 14), f(5, 15, 8), f(25, 30, 26)], cut)).toMatchObject([
      { from: 5, until: 10, keys: [{ frame: 8 }] },
      { from: 15, until: 20, keys: [{ frame: 16 }] },
    ]);
  });

  it('counts for the shots that show it, and not for others', () => {
    acting();
    run('desk.shot_add', { name: 'A', frame_start: 1, frame_end: 48 });
    run('desk.shot_add', { name: 'B', frame_start: 49, frame_end: 96 });
    const parts = () => getShots(doc).map((s) => JSON.stringify(shownParts(doc, s)));
    const [a, b] = parts();
    run('anim.fix', { object: 'Ann', name: 'In B', frame: 60, turn: { head: [-9, 0, 0] } });
    const [a1, b1] = parts();
    expect([a1 === a, b1 === b]).toEqual([true, false]);
    run('anim.fix_update', { object: 'Ann', rename: 'Another name' });
    expect(parts()[1]).toBe(b1);
    run('anim.fix_update', { object: 'Ann', mute: true });
    expect(parts()[1]).toBe(b);
  });

  it('keeps to its shot by itself: its eases end at the cut, and a moment does not reach over it', () => {
    acting();
    run('desk.shot_add', { name: 'A', frame_start: 1, frame_end: 48 });
    run('desk.shot_add', { name: 'B', frame_start: 49, frame_end: 73 });
    expect(usualEases(doc, 20, 30)).toEqual({ ease_in: 5, ease_out: 5 });
    expect(usualEases(doc, 3, 46)).toEqual({ ease_in: 3, ease_out: 3 });
    expect(usualEases(doc, 1, 48)).toEqual({ ease_in: 0, ease_out: 0 });
    expect(usualEases(doc, 49, 73)).toEqual({ ease_in: 0, ease_out: 0 });
    expect(momentOf(doc, 30)).toEqual({ from: 18, until: 42, ease_in: 5, ease_out: 5 });
    expect(momentOf(doc, 44)).toEqual({ from: 32, until: 48, ease_in: 5, ease_out: 0 });
    const { fix } = run('anim.fix', {
      object: 'Ann',
      frame: 44,
      from: 40,
      until: 47,
      turn: { head: [20, 0, 0] },
    });
    expect(fix).toMatchObject({ ease_in: 5, ease_out: 2, shots: ['A'] });
    expect([47, 48, 49].map((f) => fixWeight(fixes()[0], f) > 0)).toEqual([true, true, false]);
  });

  it('is shown as it is posed while somebody drags a bone', () => {
    acting();
    run('anim.fix', { object: 'Ann', frame: 40, turn: { head: [20, 0, 0] } });
    const { id } = object('Ann');
    const drag = { ...pose(40).head, rotation_euler: [0.3, 0, 0] as Vec3 };
    const fs = new FrameState(doc, 40, null, { preview: { poses: new Map([[id, { head: drag }]]) } });
    expect(between(fs.posedBones(id).head.rotation_euler, drag.rotation_euler)).toBeLessThan(1e-4);
  });

  it('is listed by figure and by shot, changed and renamed', () => {
    acting();
    acting('Ben', [2, 0, 0]);
    run('desk.shot_add', { name: 'A', frame_start: 1, frame_end: 48 });
    run('desk.shot_add', { name: 'B', frame_start: 49, frame_end: 96 });
    run('anim.fix', { object: 'Ann', frame: 30, move: { 'hand.L': [0, 0, 0.04] } });
    run('anim.fix', { object: 'Ben', name: 'Chin up', frame: 60, turn: { head: [-9, 0, 0] } });
    const all = run('anim.fix_list', {});
    expect(all).toMatchObject({ count: 2, objects: [{ object: 'Ann' }, { object: 'Ben' }] });
    expect(all.objects[0].fixes[0]).toMatchObject({ name: 'Left hand', set_at: [30], shots: ['A'] });
    expect(run('anim.fix_list', { shot: 'b' }).objects).toMatchObject([
      { object: 'Ben', fixes: [{ name: 'Chin up', bones: { head: { turned_deg: 9 } } }] },
    ]);
    expect(run('anim.fix_list', { object: 'Ann', from: 60 }).count).toBe(0);
    run('anim.fix_update', { object: 'Ben', fixes: ['Chin up'], rename: 'Proud', shift: -40, ease_out: 3 });
    expect(fixes('Ben')).toMatchObject([
      { name: 'Proud', from: 9, until: 56, ease_out: 3, keys: [{ frame: 20 }] },
    ]);
  });

  it('refuses what cannot be, and says what can', () => {
    acting();
    const fix = (params: object) => refused('anim.fix', { object: 'Ann', frame: 40, ...params });
    expect(fix({})).toContain("'move' parts, 'turn' bones");
    expect(fix({ turn: { nose: [1, 0, 0] } })).toMatch(/has no 'nose'.*head.*elbow\.L/);
    expect(fix({ move: { 'elbow.X': [0, 0, 1] } })).toContain("has no 'elbow.X'");
    expect(fix({ move: { hips: [0, 0, -0.1] }, stay: ['head'] })).toMatch(/no hand or foot.*hand\.L/);
    expect(fix({ from: 50, until: 60, turn: { head: [1, 0, 0] } })).toContain('outside the frames');
    expect(fix({ from: 50, until: 30, turn: { head: [1, 0, 0] } })).toContain("lies before 'from'");
    expect(fix({ amount: 0, turn: { head: [1, 0, 0] } })).toContain('amount 0');
    run('object.empty_add', {});
    const empty = doc.listObjects().find((o) => o.type === 'EMPTY')!.name;
    expect(refused('anim.fix', { object: empty, turn: { head: [1, 0, 0] } })).toContain('has no bones');
    expect(refused('anim.fix_remove', { object: 'Ann' })).toContain('has no corrections');
    run('anim.fix', { object: 'Ann', name: 'One', frame: 40, turn: { head: [5, 0, 0] } });
    run('anim.fix', { object: 'Ann', name: 'Two', frame: 40, turn: { chest: [5, 0, 0] } });
    expect(refused('anim.fix_update', { object: 'Ann', fixes: ['Three'], amount: 1 })).toMatch(
      /no correction 'Three'.*One.*Two/,
    );
    expect(refused('anim.fix_update', { object: 'Ann', fixes: ['One'], rename: 'two' })).toContain('already');
    expect(refused('anim.fix_update', { object: 'Ann', rename: 'X' })).toContain('one correction');
    expect(refused('anim.fix_update', { object: 'Ann', from: 900 })).toContain('before it begins');
    expect(refused('anim.fix_remove', { object: 'Ann', bones: ['neck'] })).toMatch(
      /None of these.*'neck'.*head.*chest/,
    );
    expect(refused('anim.fix_remove', { object: 'Ann', frame: 41 })).toContain('but at 40');
    run('anim.fix_update', { object: 'Ann', fixes: ['One'], mute: true });
    expect(
      refused('anim.fix', { object: 'Ann', name: 'One', frame: 40, turn: { head: [5, 0, 0] } }),
    ).toContain('is muted');
    // nothing to do is nothing stored
    const r = run('anim.fix', { object: 'Ann', name: 'None', frame: 40, turn: { head: [0, 0, 0] } });
    expect(r.fix).toBeNull();
    expect(fixes().map((f) => f.name)).toEqual(['One', 'Two']);
  });

  it('counts nothing outside its frames, and nothing of a figure without any', () => {
    expect(offsetsAt(undefined, 1)).toBeNull();
    const f: PoseFix = {
      id: 'a',
      name: 'a',
      from: 10,
      until: 20,
      ease_in: 2,
      ease_out: 2,
      keys: [{ frame: 15, bones: { head: { turn: [0.2, 0, 0] } } }],
    };
    expect(offsetsAt([f], 8)).toBeNull();
    expect(offsetsAt([f], 22)).toBeNull();
    expect(offsetsAt([{ ...f, mute: true }], 15)).toBeNull();
    expect(offsetsAt([f], 15)!.get('head')!.turn[0]).toBeCloseTo(Math.sin(0.1), 9);
  });
});
