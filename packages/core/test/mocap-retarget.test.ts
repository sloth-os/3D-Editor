import * as Y from 'yjs';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  FrameState,
  SceneDoc,
  createEditorState,
  createOperatorRegistry,
  parseBvh,
  slotsOf,
  type EditorState,
  type OperatorContext,
  type Vec3,
} from '../src';
import { MOCAP_BODY, bvhOfFigure } from './mocap-fixture';

const registry = createOperatorRegistry();
interface Stage {
  doc: SceneDoc;
  state: EditorState;
}
let at: Stage;
const stage = (): Stage => ({ doc: SceneDoc.create({ empty: true }), state: createEditorState() });

function attempt(id: string, params: unknown, on: Stage = at) {
  const { doc, state } = on;
  const ctx: OperatorContext = { doc, state, origin: doc.origin, source: 'test', report: () => {} };
  return registry.run<any>(ctx, id, params);
}
function run(id: string, params: unknown, on: Stage = at): any {
  const r = attempt(id, params, on);
  if (!r.ok) throw new Error(`${id}: ${r.error}`);
  return r.result;
}
const refused = (id: string, params: unknown): string => {
  const before = JSON.stringify(at.doc.ydoc.toJSON());
  const r = attempt(id, params);
  expect(r.ok).toBe(false);
  expect(JSON.stringify(at.doc.ydoc.toJSON())).toBe(before);
  return r.ok ? '' : (r.error ?? '');
};
const bone = (name: string, b: string, frame: number, on: Stage = at) => {
  const m = new FrameState(on.doc, frame).boneMatrix(on.doc.resolveObject(name)!.id, b)!.matrix;
  return { at: [m[12], m[13], m[14]] as Vec3, along: [m[4], m[5], m[6]] as Vec3 };
};
const far = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const angle = (a: Vec3, b: Vec3) =>
  (Math.acos(Math.min(1, (a[0] * b[0] + a[1] * b[1] + a[2] * b[2]) / Math.hypot(...a) / Math.hypot(...b))) *
    180) /
  Math.PI;

const LIMBS = ['L', 'R'].flatMap((S) => ['upper_arm', 'forearm', 'thigh', 'shin'].map((b) => `${b}.${S}`));

/** A man who walks a bend and one who waves, and the files recorded of them. */
let walker: Stage;
let waver: Stage;
let walk: string;
let wave: string;
beforeAll(() => {
  walker = stage();
  run('desk.actor_add', { kind: 'man', name: 'M', location: [0, 0, 0], facing_deg: 0 }, walker);
  run('desk.actor_move', { actor: 'M', points: [[0, -1.6, 0], [1.6, -2.8, 0]], frame_start: 8, speed_mps: 1.3 }, walker); // prettier-ignore
  walk = bvhOfFigure(walker.doc, 'M', { from: 1, to: 84 });
  waver = stage();
  run('desk.actor_add', { kind: 'man', name: 'M', location: [0, 0, 0], facing_deg: 0 }, waver);
  run('action.apply', { actor: 'M', clip: 'wave', frame: 1 }, waver);
  wave = bvhOfFigure(waver.doc, 'M', { from: 1, to: 48 });
});
beforeEach(() => {
  at = stage();
});

const PLAIN = `HIERARCHY
ROOT Hips
{
  OFFSET 0 0 0
  CHANNELS 6 Xposition Yposition Zposition Zrotation Xrotation Yrotation
  JOINT Left Arm
  {
    OFFSET 1 2 3
    CHANNELS 3 Zrotation Xrotation Yrotation
    End Site { OFFSET 0 5 0 }
  }
}
MOTION
Frames: 2
Frame Time: 0.0333333
0 90 0 0 0 0 90 0 0
1 90 0 0 0 0
0 45 0
`;

describe('reading BVH', () => {
  it('reads joints with spaces in their names, braces anywhere and frames over several lines', () => {
    const b = parseBvh(PLAIN);
    expect(b.joints.map((j) => [j.name, j.parent, j.offset, j.end])).toEqual([
      ['Hips', -1, [0, 0, 0], undefined],
      ['Left Arm', 0, [1, 2, 3], [0, 5, 0]],
    ]);
    expect([b.width, b.frames]).toEqual([9, 2]);
    expect(b.values[16]).toBe(45);
    expect(parseBvh(`\uFEFF${PLAIN.replace(/\n/g, '\r\n')}`).frames).toBe(2);
  });

  it('reads numbers with a decimal comma, and tabs', () => {
    const plain = PLAIN.replace('1 2 3', '1.25 2.5 -3.75').replace('0 45 0\n', '0 45.5 0\n');
    const [skeleton, motion] = plain.replace(/(\d)\.(\d)/g, '$1,$2').split('MOTION');
    const b = parseBvh(`${skeleton}MOTION${motion.replace(/ (?=[-\d])/g, '\t')}`);
    expect(b.joints[1].offset).toEqual([1.25, 2.5, -3.75]);
    expect([...b.values]).toEqual([...parseBvh(plain).values]);
    expect(b.frameTime).toBe(parseBvh(plain).frameTime);
    // offsets in whole numbers say nothing about the sign: the time between frames does
    const whole = PLAIN.replace(/Frame Time: .*/, 'Frame Time: 0,0083333').replace('0 45 0\n', '0 45,5 0\n');
    expect(parseBvh(whole).frameTime).toBeCloseTo(1 / 120, 6);
    expect(Math.max(...parseBvh(whole).values)).toBe(Math.max(45.5, ...parseBvh(PLAIN).values));
  });

  it('reserves no more memory than the numbers of the file take, whatever its head says', () => {
    const b = parseBvh(PLAIN.replace('Frames: 2', 'Frames: 4000000'));
    expect(b.frames).toBe(2);
    expect(b.values.buffer.byteLength).toBeLessThan(8 * PLAIN.length);
  });

  it('says what is wrong with a file that is none, or is cut off', () => {
    expect(() => parseBvh('solid cube')).toThrow(/HIERARCHY/);
    expect(() => parseBvh(PLAIN.slice(0, 120))).toThrow(/MOTION|cut off/);
    expect(() => parseBvh(PLAIN.replace('Zrotation', 'Wrotation'))).toThrow(/Wrotation/);
    expect(() => parseBvh(PLAIN.replace('90 0 0\n1', '90 0 x\n1'))).toThrow(/no number/);
    expect(() => parseBvh(PLAIN.replace('Frames: 2', 'Frames: 2000000000'))).toThrow(/too many/);
    // the last frame is not complete
    expect(parseBvh(PLAIN.replace('0 45 0\n', '')).frames).toBe(1);
  });

  it('knows the bones of a body by many names', () => {
    const names = (f: (n: string) => string) =>
      slotsOf(
        MOCAP_BODY.map(([n, p]) => ({
          name: f(n),
          parent: p && f(p),
          head: [0, 0, 0] as Vec3,
          tail: [0, 0, 1] as Vec3,
        })),
      );
    const plain = names((n) => n);
    expect(plain.size).toBe(21);
    expect(plain.get('spine')).toBe('Spine');
    expect(plain.get('chest')).toBe('Spine2');
    expect(plain.get('upper_arm.L')).toBe('LeftArm');
    expect([...names((n) => `mixamorig:${n}`).keys()]).toEqual([...plain.keys()]);
    // the name of the performer before every bone, or before the root only
    expect([...names((n) => `Skeleton 001_${n}`).keys()]).toEqual([...plain.keys()]);
    expect([...names((n) => (n === 'Hips' ? 'Mara 02 Hips' : n)).keys()]).toEqual([...plain.keys()]);
    const joints: Record<string, string> = {
      UpLeg: 'Hip',
      Leg: 'Knee',
      Foot: 'Ankle',
      ToeBase: 'Toe',
      Shoulder: 'Collar',
      Arm: 'Shoulder',
      ForeArm: 'Elbow',
      Hand: 'Wrist',
    };
    const other = names((n) => {
      const m = /^(Left|Right)(.*)$/.exec(n);
      return m ? m[1] + joints[m[2]] : n;
    });
    expect(other.get('thigh.R')).toBe('RightHip');
    expect(other.get('upper_arm.R')).toBe('RightShoulder');
    expect(other.get('hips')).toBe('Hips');
    const biped: Record<string, string> = {
      UpLeg: 'Thigh',
      Leg: 'Calf',
      Foot: 'Foot',
      ToeBase: 'Toe0',
      Shoulder: 'Clavicle',
      Arm: 'UpperArm',
      ForeArm: 'Forearm',
      Hand: 'Hand',
    };
    const third = names((n) => {
      const m = /^(Left|Right)(.*)$/.exec(n);
      return m ? `Bip01 ${m[1][0]} ${biped[m[2]]}` : n === 'Hips' ? 'Bip01 Pelvis' : `Bip01 ${n}`;
    });
    expect([...third.keys()].sort()).toEqual([...plain.keys()].sort());
  });

  it('knows legs whose feet hang on the root, and hands of three palms', () => {
    const up = (S: string): [string, string][] => [
      [`Foot.${S}`, 'Bone'],
      [`PoleTarget.${S}`, 'Bone'],
      [`UpperLeg.${S}`, 'Body'],
      [`LowerLeg.${S}`, `UpperLeg.${S}`],
      [`Shoulder.${S}`, 'Torso'],
      [`UpperArm.${S}`, `Shoulder.${S}`],
      [`LowerArm.${S}`, `UpperArm.${S}`],
      [`Palm2.${S}`, `LowerArm.${S}`],
      [`Middle1.${S}`, `Palm2.${S}`],
      [`Thumb.${S}`, `LowerArm.${S}`],
      [`Palm1.${S}`, `LowerArm.${S}`],
      [`Index.${S}`, `Palm1.${S}`],
      [`Index2.${S}`, `Index.${S}`],
    ];
    const list: [string, string | null][] = [
      ['Bone', null],
      ['Body', 'Bone'],
      ['Hips', 'Body'],
      ['Abdomen', 'Hips'],
      ['Torso', 'Abdomen'],
      ['Neck', 'Torso'],
      ['Head', 'Neck'],
      ...up('L'),
      ...up('R'),
    ];
    const found = slotsOf(
      list.map(([name, parent]) => ({ name, parent, head: [0, 0, 0] as Vec3, tail: [0, 0, 1] as Vec3 })),
    );
    for (const S of ['L', 'R'])
      for (const [slot, bone] of [
        ['thigh', 'UpperLeg'],
        ['shin', 'LowerLeg'],
        ['foot', 'Foot'],
        ['shoulder', 'Shoulder'],
        ['forearm', 'LowerArm'],
        ['hand', 'Palm2'],
        ['index.1', 'Index'],
        ['index.2', 'Index2'],
        ['thumb.1', 'Thumb'],
      ])
        expect(found.get(`${slot}.${S}`), slot).toBe(`${bone}.${S}`);
    expect([found.get('hips'), found.get('spine'), found.get('chest')]).toEqual(['Hips', 'Abdomen', 'Torso']);
  });
});

describe('mocap.import', () => {
  it('stands a take upright, in metres and at the rate of the project', () => {
    at.doc.updateScene({ fps: 30 });
    const r = run('mocap.import', { data: walk, name: 'Bend', armature: true });
    expect(r).toMatchObject({ clip: 'Bend', bones: 22, fingers: 0, frame_start: 1 });
    expect(r.missing).toBeUndefined();
    expect(r.seconds).toBeCloseTo(83 / 24, 1);
    expect(r.frame_end).toBe(1 + Math.round((83 / 24) * 30));
    expect(r.height_m).toBeGreaterThan(1.6);
    expect(r.height_m).toBeLessThan(1.9);
    const a = at.doc.getAction(r.clip_id)!;
    expect(a.skeleton).toHaveLength(22);
    const low = Math.min(...a.skeleton!.flatMap((b) => [b.head[2], b.tail[2]]));
    expect(low).toBeCloseTo(0, 6);
    // the skeleton that plays it walks towards −Y and on to +X, upright
    const [a0, b0] = [bone(r.armature, 'Head', 1).at, bone(r.armature, 'Head', r.frame_end).at];
    expect(a0[2]).toBeGreaterThan(1.4);
    expect(b0[1] - a0[1]).toBeLessThan(-2);
    expect(b0[0] - a0[0]).toBeGreaterThan(1);
    expect(bone(r.armature, 'LeftFoot', 1).at[0]).toBeGreaterThan(bone(r.armature, 'RightFoot', 1).at[0]);
  });

  it('finds out what is up, leaves out a first frame that shows the skeleton, takes a part', () => {
    const z = walk
      .replace(/OFFSET (\S+) (\S+) (\S+)/g, (_m, x, y, v) => `OFFSET ${x} ${-Number(v)} ${y}`)
      .replace(/Yposition Zposition/, 'Zposition Yposition')
      .replace(/Zrotation Xrotation Yrotation/g, 'Yrotation Xrotation Zrotation')
      .split('Frame Time');
    // (x, y, z) of a file with Y up is (x, −z, y) of one with Z up: turns about z become turns about −y
    const numbers = z[1].split('\n').map((line, i) => {
      if (!i || !line) return line;
      const v = line.split(' ').map(Number);
      const out = v.map((x, k) => (k === 2 || (k > 2 && k % 3 === 0) ? -x : x));
      return out.join(' ');
    });
    const up = run('mocap.import', {
      data: `${z[0]}Frame Time${numbers.join('\n')}`,
      name: 'Z',
      armature: true,
    });
    const plain = run('mocap.import', { data: walk, name: 'Y', armature: true });
    for (const f of [1, 40, 80])
      for (const b of ['Head', 'LeftHand', 'RightToeBase'])
        expect(far(bone(up.armature, b, f).at, bone(plain.armature, b, f).at)).toBeLessThan(2e-3);

    const withPose = bvhOfFigure(walker.doc, 'M', { from: 40, to: 60, tPose: true });
    const r = run('mocap.import', { data: withPose, name: 'T' });
    expect(r.warnings.join()).toMatch(/first frame/);
    expect(r.frame_end).toBe(21);
    expect(run('mocap.import', { data: walk, start: 1, end: 2 }).seconds).toBeCloseTo(1, 2);
    // names are kept apart
    expect(run('mocap.import', { data: walk, name: 'Y' }).clip).not.toBe('Y');
  });

  it('refuses what it cannot read in words and changes nothing', () => {
    expect(refused('mocap.import', { data: '; FBX 7.3.0 project file' })).toMatch(/BVH/);
    expect(refused('mocap.import', { data: 'HIERARCHY\nROOT Hips' })).toMatch(/MOTION/);
    expect(refused('mocap.import', { data: walk, start: 100 })).toMatch(/3\.50 s/);
    expect(refused('mocap.import', { data: walk, person: 2 })).toMatch(/one person/);
  });
});

describe('mocap.retarget', () => {
  it('has a figure of any size do the same: limbs point the same way, feet stand still on the ground', () => {
    run('mocap.import', { data: walk, name: 'Bend' });
    run('character.create', { preset: 'jun', name: 'Jun', location: [3, 1, 0], facing_deg: 90 });
    const r = run('mocap.retarget', { source: 'Bend', actor: 'Jun', frame: 11, blend_in: 0 });
    expect([r.frame_start, r.frame_end]).toEqual([11, 94]);
    expect(r.no_motion_for).toEqual(['fingers']);
    expect(r.steps.length).toBeGreaterThanOrEqual(4);
    // 90° to the left of the way it was walked: −Y becomes +X, by the ratio of the legs
    expect(r.stands_at[0] - 3).toBeGreaterThan(1.2);
    expect(r.stands_at[1] - 1).toBeGreaterThan(0.6);
    const turned = (v: Vec3): Vec3 => [-v[1], v[0], v[2]];
    let worst = 0;
    for (const f of [1, 14, 30, 47, 63, 80])
      for (const b of LIMBS)
        worst = Math.max(worst, angle(turned(bone('M', b, f, walker).along), bone('Jun', b, f + 10).along));
    expect(worst).toBeLessThan(16);
    // while a foot stands, its ball stays where it is
    const steps = r.steps as { frame: number; foot: string }[];
    for (const s of steps.slice(0, -1)) {
      const S = s.foot === 'left' ? 'L' : 'R';
      const [a, b] = [bone('Jun', `toe.${S}`, s.frame + 5).at, bone('Jun', `toe.${S}`, s.frame + 8).at];
      expect(far(a, b)).toBeLessThan(0.02);
      expect(a[2]).toBeLessThan(0.05);
    }
    for (let f = 11; f <= 94; f += 3)
      for (const b of ['toe.L', 'toe.R']) expect(bone('Jun', b, f).at[2]).toBeGreaterThan(-0.005);
  });

  it('sets a recording with another floor and a trembling hand on the ground', () => {
    const data = bvhOfFigure(walker.doc, 'M', { from: 1, to: 84, deep: 12, shake: 0.6 });
    run('mocap.import', { data, name: 'Deep' });
    run('desk.actor_add', { kind: 'woman', name: 'W', location: [0, 0, 0] });
    const r = run('mocap.retarget', { source: 'Deep', actor: 'W', frame: 1, smooth: 1, blend_in: 0 });
    expect(r.feet.lifted_m).toBeGreaterThan(0.08);
    const low = Math.min(...[1, 20, 40, 60, 80].flatMap((f) => [bone('W', 'toe.L', f).at[2], bone('W', 'toe.R', f).at[2]])); // prettier-ignore
    expect(low).toBeGreaterThan(-0.005);
    expect(low).toBeLessThan(0.04);
  });

  it('makes a walk a loop that has no seam, as a strip on the spot', () => {
    run('mocap.import', { data: walk, name: 'Bend' });
    run('desk.actor_add', { kind: 'man', name: 'A', location: [0, 0, 0] });
    const r = run('mocap.retarget', { source: 'Bend', actor: 'A', frame: 1, from: 20, to: 70, loop: false, in_place: true, as: 'strip' }); // prettier-ignore
    expect(at.doc.listFCurves(at.doc.resolveObject('A')!.id).filter((c) => c.path === 'location')).toEqual(
      [],
    );
    expect(r.strip.action).toMatch(/Bend/);

    run('desk.actor_add', { kind: 'man', name: 'B', location: [0, 0, 0] });
    const l = run('mocap.retarget', { source: 'Bend', actor: 'B', frame: 1, loop: true, repeat: 3, in_place: true, as: 'strip' }); // prettier-ignore
    const round = (l.frame_end - 1) / 3;
    expect(round).toBeGreaterThanOrEqual(12);
    expect(l.loop.frames).toBe(round);
    const a = at.doc.listActions().find((x) => x.name === l.strip.action)!;
    expect(a.use_cyclic).toBe(true);
    for (const b of ['hand.L', 'foot.L', 'foot.R', 'head']) {
      expect(far(bone('B', b, 1).at, bone('B', b, 1 + round).at)).toBeLessThan(0.004);
      // no jump over the seam either
      const step = far(bone('B', b, round).at, bone('B', b, 1 + round).at);
      const next = far(bone('B', b, 1 + round).at, bone('B', b, 2 + round).at);
      expect(Math.abs(step - next)).toBeLessThan(0.06);
    }
    // the same as keys, going along
    run('desk.actor_add', { kind: 'man', name: 'C', location: [0, 0, 0] });
    const k = run('mocap.retarget', { source: 'Bend', actor: 'C', frame: 1, loop: true, until: 100 });
    expect(k.frame_end).toBe(100);
    expect(k.travelled_m).toBeGreaterThan(3);
  });

  it('lays arms and head over a walk, mirrored', () => {
    run('mocap.import', { data: wave, name: 'Wave' });
    run('character.create', { preset: 'amara', name: 'A', location: [0, 0, 0] });
    run('desk.actor_move', { actor: 'A', points: [[0, -4, 0]], frame_start: 1, speed_mps: 1.2 });
    const legs = [10, 25, 40].map((f) => bone('A', 'shin.L', f).at);
    const r = run('mocap.retarget', { source: 'Wave', actor: 'A', frame: 5, layer: 'upper', mirror: true });
    expect(r.moved).not.toContain('hips');
    [10, 25, 40].forEach((f, i) => expect(far(bone('A', 'shin.L', f).at, legs[i])).toBeLessThan(1e-6));
    const high = (b: string) => Math.max(...[15, 20, 25, 30, 35].map((f) => bone('A', b, f).at[2]));
    // the man waves with the right hand
    expect(high('hand.L') - high('hand.R')).toBeGreaterThan(0.3);
  });

  it('takes the library, and what another figure does, to a skeleton from elsewhere', () => {
    const { armature } = run('mocap.import', { data: walk, name: 'Bend', armature: true });
    const o = at.doc.resolveObject(armature)!;
    run('nla.track_remove', { object: armature, track: 0 });
    const r = run('mocap.retarget', { source: 'wave', actor: armature, frame: 1 });
    expect(r.frame_end).toBeGreaterThan(20);
    const mid = Math.round(r.frame_end / 2);
    expect(bone(armature, 'RightHand', mid).at[2]).toBeGreaterThan(
      bone(armature, 'LeftHand', mid).at[2] + 0.4,
    );
    expect(at.doc.getObject(o.id)!.type).toBe('ARMATURE');

    run('desk.actor_add', { kind: 'man', name: 'A', location: [2, 0, 0] });
    run('action.apply', { actor: 'A', clip: 'bow', frame: 1 });
    run('desk.actor_add', { kind: 'child', name: 'B', location: [4, 0, 0] });
    run('mocap.retarget', { source: 'A', actor: 'B', frame: 1, from: 1, to: 60, blend_in: 0 });
    for (const f of [20, 30, 45])
      expect(angle(bone('A', 'chest', f).along, bone('B', 'chest', f).along)).toBeLessThan(6);
  });

  it('is one step to undo, comes out the same twice, and is refused in words', () => {
    run('mocap.import', { data: walk, name: 'Bend' });
    run('desk.actor_add', { kind: 'man', name: 'A', location: [0, 0, 0] });
    run('desk.actor_add', { kind: 'dog', name: 'Dog', location: [5, 0, 0] });
    run('mesh.primitive_cube_add', {});
    const snap = () => JSON.stringify(at.doc.ydoc.toJSON());
    const undo = new Y.UndoManager([...at.doc.ydoc.share.values()], {
      trackedOrigins: new Set([at.doc.origin]),
    });
    const before = snap();
    run('mocap.retarget', { source: 'Bend', actor: 'A', frame: 1 });
    const once = snap();
    expect(undo.undoStack).toHaveLength(1);
    undo.undo();
    expect(snap()).toBe(before);
    run('mocap.retarget', { source: 'Bend', actor: 'A', frame: 1 });
    expect(snap()).toBe(once);
    expect(refused('mocap.retarget', { source: 'Bend', actor: 'Cube' })).toMatch(/no figure/);
    expect(refused('mocap.retarget', { source: 'Bend', actor: 'Dog' })).toMatch(/map/);
    expect(refused('mocap.retarget', { source: 'Bent', actor: 'A' })).toMatch(/Bend/);
    expect(refused('mocap.retarget', { source: 'A', actor: 'A' })).toMatch(/itself/);
    expect(refused('mocap.retarget', { source: 'Bend', actor: 'A', map: { knee: 'x' } })).toMatch(/shin\.L/);
    expect(refused('nla.strip_add', { object: 'A', action: 'Bend' })).toMatch(/mocap\.retarget/);
  });
});
