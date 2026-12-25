import type { Mat4, Quat, Vec3 } from '../../math/types';
import type { ActionChannel, ClipBone } from '../../doc/film-types';
import { multiply4, transpose4 } from '../../math/mat4';
import { eulerFromQuat, multiplyQuat, rotateVec3ByQuat, slerpQuat } from '../../math/quat';
import { add3, distance3, length3, scale3, sub3, transformDirection3 } from '../../math/vec3';
import { boneRestMatrix, quatFromRotationMatrix, rotationPart } from '../../armature/bone-math';
import { poseBonePath } from '../../armature/edit';
import { encodeSamples, nearestEuler } from '../../anim/nla';
import { BvhError, bvhPosition, bvhRotation, type Bvh } from './bvh';
import { missingSlots, slotsOf, type Slot } from './slots';

/*
 * A take of a BVH file as a clip of the project: the skeleton set upright, facing −Y and in metres, its frames
 * brought to the project's frame rate, and every joint's turn from its rest pose as samples on a bone.
 */

export interface TakeOptions {
  fps: number;
  /** Which way is up in the file; by default what the skeleton says. */
  up?: 'Y' | 'Z';
  /** How tall the person is (metres); by default the file's own size where it can be one, else 1.75. */
  height?: number;
  /** The person of a file that holds several, from 1. */
  person?: number;
  /** Part of the take, in seconds of the file. */
  start?: number;
  end?: number;
  /** What the joints' turns are measured from: the skeleton of the file, or the pose of its first frame. */
  rest?: 'SKELETON' | 'FIRST_FRAME';
}

export interface Take {
  bones: ClipBone[];
  slots: Map<Slot, string>;
  missing: Slot[];
  channels: ActionChannel[];
  /** Frames of the clip, at the project's rate: the clip has this many and one more value. */
  frames: number;
  file: { frames: number; fps: number; seconds: number; people: number };
  /** Metres one length unit of the file became. */
  unit: number;
  height: number;
  /** Farthest the hips get from where they begin (metres, on the ground). */
  travel: number;
  notes: string[];
}

const DEG = Math.PI / 180;
const rot = (m: Readonly<Mat4>, v: Readonly<Vec3>): Vec3 => transformDirection3(m, v);

/** Y up → Z up: (x, y, z) → (x, −z, y). */
const FROM_Y_UP: Mat4 = [1, 0, 0, 0, 0, 0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1];
const SAME: Mat4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

const angleOf = (m: Readonly<Mat4>): number =>
  Math.acos(Math.max(-1, Math.min(1, (m[0] + m[5] + m[10] - 1) / 2)));

export function takeOfBvh(b: Bvh, o: TakeOptions): Take {
  const notes: string[] = [];
  const roots = b.joints.flatMap((j, i) => (j.parent < 0 ? [i] : []));
  const person = o.person ?? 1;
  if (person > roots.length)
    throw new BvhError(
      `The file holds ${roots.length === 1 ? 'one person' : `${roots.length} people`}: there is no person ${person}`,
    );
  if (roots.length > 1 && o.person === undefined)
    notes.push(`the file holds ${roots.length} people; this is the first (person: 2 … for the others)`);
  // the joints of this person, parents first as the file lists them
  const top: number[] = [];
  b.joints.forEach((j, i) => (top[i] = j.parent < 0 ? i : top[j.parent]));
  const mine = b.joints.flatMap((_j, i) => (top[i] === roots[person - 1] ? [i] : []));
  const at = new Map(mine.map((i, k) => [i, k]));
  const joints = mine.map((i) => b.joints[i]);
  const parent = joints.map((j) => (j.parent < 0 ? -1 : at.get(j.parent)!));

  /** Turns of all joints against the file's axes at a frame. */
  const turns = (frame: number): Mat4[] => {
    const out: Mat4[] = [];
    joints.forEach((j, k) => {
      const own = bvhRotation(b, j, frame);
      out.push(parent[k] < 0 ? own : multiply4(out[parent[k]], own));
    });
    return out;
  };
  const place = (turned: readonly Mat4[] | null, origin: Vec3): Vec3[] => {
    const out: Vec3[] = [];
    joints.forEach((j, k) => {
      const p = parent[k];
      out.push(p < 0 ? origin : add3(out[p], turned ? rot(turned[p], j.offset) : j.offset));
    });
    return out;
  };

  const plan = joints.map((j, k) => ({
    name: j.name,
    parent: parent[k] < 0 ? null : joints[parent[k]].name,
    head: [0, 0, 0] as Vec3,
    tail: [0, 0, 0] as Vec3,
  }));
  const slots = slotsOf(plan);
  const missing = missingSlots(slots);
  const indexOf = new Map(joints.map((j, k) => [j.name, k]));
  const joint = (s: Slot): number | undefined => (slots.has(s) ? indexOf.get(slots.get(s)!) : undefined);

  // ---------------------------------------------------------------- the pose turns are measured from

  /** How far head and hips stand above the feet along each axis: a standing figure is tall on one only. */
  const standing = (p: readonly Vec3[]): { axis: number; share: number } => {
    const [f, h] = [joint('foot.L') ?? joint('foot.R'), joint('head') ?? joint('neck') ?? joint('chest')];
    const hips = joint('hips');
    if (f === undefined || hips === undefined) return { axis: 1, share: 1 };
    const d = sub3(p[h ?? hips], p[f]);
    const axis = [0, 1, 2].reduce((a, i) => (Math.abs(d[i]) > Math.abs(d[a]) ? i : a), 1);
    // the hips between them, and the way there as long as the bones are
    let bones = 0;
    for (let k = f; k !== hips && k >= 0; k = parent[k]) bones += length3(joints[k].offset);
    const legs = p[hips][axis] - p[f][axis];
    return { axis, share: bones ? (legs / bones) * Math.sign(d[axis]) : 0 };
  };
  const plainRest = place(null, [0, 0, 0]);
  const zero = turns(0);
  const firstRest = place(zero, [0, 0, 0]);
  let fromFirst = o.rest === 'FIRST_FRAME';
  if (o.rest === undefined && missing.length === 0) {
    const [a, c] = [standing(plainRest).share, standing(firstRest).share];
    if (a < 0.8 && c > 0.9) {
      fromFirst = true;
      notes.push('the skeleton of the file does not stand upright: turns are measured from its first frame');
    }
  }
  const rest = fromFirst ? firstRest : plainRest;
  const base = fromFirst ? zero.map((m) => transpose4(rotationPart(m))) : null;

  let up = o.up;
  if (!up) up = standing(rest).axis === 2 && missing.length === 0 ? 'Z' : 'Y';
  const upright = up === 'Y' ? FROM_Y_UP : SAME;

  // facing −Y: the left leg (or arm) on +X
  let turn = 0;
  for (const s of ['thigh', 'upper_arm', 'shoulder', 'foot']) {
    const [l, r] = [joint(`${s}.L`), joint(`${s}.R`)];
    if (l === undefined || r === undefined) continue;
    const d = rot(upright, sub3(rest[l], rest[r]));
    if (Math.hypot(d[0], d[1]) < 1e-6) continue;
    turn = -Math.atan2(d[1], d[0]);
    break;
  }
  const [c, s] = [Math.cos(turn), Math.sin(turn)];
  const C = multiply4([c, s, 0, 0, -s, c, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], upright);
  const Cinv = transpose4(C);

  // ---------------------------------------------------------------- size

  const ends = joints.flatMap((j, k) =>
    j.end ? [add3(rot(C, rest[k]), rot(C, base ? rot(zero[k], j.end) : j.end))] : [],
  );
  const stood = rest.map((p) => rot(C, p));
  const zs = [...stood, ...ends].map((p) => p[2]);
  const low = Math.min(...zs);
  const tall = Math.max(...zs) - low;
  if (!(tall > 0)) throw new BvhError('The skeleton has no size: all its joints are in one place');
  let unit = 1;
  if (o.height !== undefined) unit = o.height / tall;
  else {
    const known = [1, 0.1, 0.01, 0.001, 0.0254].find((u) => tall * u > 0.95 && tall * u < 2.2);
    unit = known ?? 1.75 / tall;
    if (known === undefined)
      notes.push(`the file's unit is unknown: the person was made 1.75 m tall (height_m for another size)`);
  }
  const root = stood[0];
  const settle = (p: Vec3): Vec3 => [(p[0] - root[0]) * unit, (p[1] - root[1]) * unit, (p[2] - low) * unit];
  const heads = stood.map(settle);

  const kids = joints.map((_j, k) => parent.flatMap((p, i) => (p === k ? [i] : [])));
  const onward = ['spine', 'chest', 'neck', 'head'].map(joint);
  const bones: ClipBone[] = joints.map((j, k) => {
    // a bone ends where the body goes on: the spine of the hips, the middle finger of a hand
    const next =
      kids[k].find((i) => onward.includes(i)) ??
      kids[k].find((i) => /middle/i.test(joints[i].name)) ??
      kids[k][0];
    let tail: Vec3 | null = next === undefined ? null : heads[next];
    if (!tail && j.end) tail = add3(heads[k], scale3(rot(C, base ? rot(zero[k], j.end) : j.end), unit));
    if (!tail || distance3(tail, heads[k]) < 1e-3) {
      const p = parent[k];
      const d = p >= 0 ? sub3(heads[k], heads[p]) : ([0, 0, 1] as Vec3);
      const n = length3(d);
      tail = add3(heads[k], n > 1e-6 ? scale3(d, 0.05 / n) : [0, 0, 0.05]);
    }
    return {
      name: j.name,
      parent: parent[k] < 0 ? null : joints[parent[k]].name,
      head: heads[k],
      tail,
      roll: 0,
    };
  });

  // ---------------------------------------------------------------- the part of the take

  let first = Math.max(0, Math.round((o.start ?? 0) / b.frameTime));
  const last = Math.min(b.frames - 1, o.end === undefined ? Infinity : Math.round(o.end / b.frameTime));
  if (o.start === undefined && b.frames > 3) {
    // many files begin with a frame of the skeleton standing with its arms out, before the person moves
    const step = (x: readonly Mat4[], y: readonly Mat4[]) =>
      x.reduce((sum, m, k) => sum + angleOf(multiply4(transpose4(m), y[k])), 0) / x.length;
    const [one, two] = [turns(1), turns(2)];
    if (step(zero, one) > 8 * DEG && step(zero, one) > 6 * step(one, two)) {
      first = 1;
      notes.push('its first frame only shows the skeleton: left out');
    }
  }
  if (last <= first)
    throw new BvhError(
      `Nothing is left of the take between ${o.start ?? 0} s and ${o.end ?? 'its end'}: it has ${(b.frames * b.frameTime).toFixed(2)} s`,
    );

  const span = last - first + 1;
  const rests = bones.map((x) => quatFromRotationMatrix(boneRestMatrix(x.head, x.tail, x.roll).matrix));
  const quats: Quat[][] = bones.map(() => []);
  const places: Vec3[] = [];
  const hipsAt = b.joints[mine[0]];
  const inverse = (q: Readonly<Quat>): Quat => [-q[0], -q[1], -q[2], q[3]];
  for (let i = 0; i < span; i++) {
    const g = turns(first + i).map((m, k) =>
      quatFromRotationMatrix(multiply4(multiply4(C, base ? multiply4(m, base[k]) : m), Cinv)),
    );
    g.forEach((q, k) => {
      const local = parent[k] < 0 ? q : multiplyQuat(inverse(g[parent[k]]), q);
      const own = multiplyQuat(multiplyQuat(inverse(rests[k]), local), rests[k]);
      const before = quats[k][i - 1];
      const flip =
        before && before[0] * own[0] + before[1] * own[1] + before[2] * own[2] + before[3] * own[3] < 0;
      quats[k].push(flip ? ([-own[0], -own[1], -own[2], -own[3]] as Quat) : own);
    });
    const p = bvhPosition(b, hipsAt, first + i);
    places.push(p ? scale3(rot(C, add3(p, hipsAt.offset)), unit) : [heads[0][0], heads[0][1], heads[0][2]]);
  }

  // ---------------------------------------------------------------- at the project's frame rate

  const seconds = (span - 1) * b.frameTime;
  const frames = Math.max(1, Math.round(seconds * o.fps));
  const stepping = (span - 1) / frames;
  const origin: Vec3 = [places[0][0], places[0][1], 0];
  const channels: ActionChannel[] = [];
  const channel = (bone: string, prop: 'location' | 'rotation_euler', index: number, v: Float64Array) =>
    channels.push({
      target: 'OBJECT',
      path: poseBonePath(bone, prop),
      index,
      extrapolation: 'CONSTANT',
      ...(v.every((x) => Math.abs(x - v[0]) < 1e-7)
        ? { keyframes: [{ frame: 1, value: v[0], interpolation: 'LINEAR' as const }] }
        : { keyframes: [], samples: encodeSamples(v) }),
    });
  const triple = () => [0, 1, 2].map(() => new Float64Array(frames + 1));
  let travel = 0;
  const loc = triple();
  const back = inverse(rests[0]);
  for (let i = 0; i <= frames; i++) {
    const x = Math.min(span - 1, i * stepping);
    const a = Math.min(span - 2, Math.floor(x));
    const t = x - a;
    const p = add3(scale3(places[a], 1 - t), scale3(places[a + 1], t));
    const off = sub3(sub3(p, origin), heads[0]);
    travel = Math.max(travel, Math.hypot(off[0], off[1]));
    const d = rotateVec3ByQuat(back, off);
    for (let k = 0; k < 3; k++) loc[k][i] = d[k];
  }
  if (hipsAt.channels.some((x) => x < 3)) loc.forEach((v, k) => channel(bones[0].name, 'location', k, v));
  else notes.push('the file says nothing about where the person goes: it stays in its place');
  bones.forEach((bone, k) => {
    const v = triple();
    let near: readonly number[] = [0, 0, 0];
    for (let i = 0; i <= frames; i++) {
      const x = Math.min(span - 1, i * stepping);
      const a = Math.min(span - 2, Math.floor(x));
      const e = nearestEuler(eulerFromQuat(slerpQuat(quats[k][a], quats[k][a + 1], x - a)), near);
      near = e;
      for (let j = 0; j < 3; j++) v[j][i] = e[j];
    }
    v.forEach((values, j) => channel(bone.name, 'rotation_euler', j, values));
  });
  return {
    bones,
    slots,
    missing,
    channels,
    frames,
    file: {
      frames: b.frames,
      fps: 1 / b.frameTime,
      seconds: b.frames * b.frameTime,
      people: roots.length,
    },
    unit,
    height: tall * unit,
    travel,
    notes,
  };
}
