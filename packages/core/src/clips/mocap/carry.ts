import type { Mat4, Quat, Vec3 } from '../../math/types';
import type { ClipBone } from '../../doc/film-types';
import { eulerFromQuat, multiplyQuat, quatFromAxisAngle, rotateVec3ByQuat, slerpQuat } from '../../math/quat';
import { add3, dot3, length3, lerp3, normalize3, scale3, sub3 } from '../../math/vec3';
import { fromQuat4 } from '../../math/mat4';
import { boneRestMatrix, quatFromRotationMatrix, rotationBetween } from '../../armature/bone-math';
import { smoothTake, unwrapAngles } from '../../anim/record';
import { SLOTS, slotsOf, type Slot } from './slots';

/*
 * Carrying motion from one body to another. Between them motion is no angles of bones but how each part
 * of the body is turned against its rest pose, in the space of the figure: what "arm forward" is does not depend
 * on how a skeleton was built. Lengths differ, so the hips go by the ratio of the legs, and the feet are
 * set down again where they stood: a foot on the ground neither slides nor sinks.
 */

const inv = (q: Readonly<Quat>): Quat => [-q[0], -q[1], -q[2], q[3]];
const ONE: Quat = [0, 0, 0, 1];
const Z: Vec3 = [0, 0, 1];
const turnZ = (a: number): Quat => quatFromAxisAngle(Z, a);
const smooth = (u: number) => {
  const x = Math.max(0, Math.min(1, u));
  return x * x * (3 - 2 * x);
};

// ------------------------------------------------------------------ bodies

/** A skeleton with what is known of it as a body: figures face −Y, their feet at the bottom of the rest pose. */
export interface MotionRig {
  bones: readonly ClipBone[];
  by: ReadonlyMap<string, ClipBone>;
  slots: ReadonlyMap<Slot, string>;
  rest: ReadonlyMap<string, { matrix: Mat4; q: Quat }>;
  /** Thigh and shin together. */
  leg: number;
  /** Between the hip joints. */
  mid: Vec3;
  /** Height of the ground at rest, of the ankles above it, and of the whole figure. */
  floor: number;
  ankle: number;
  height: number;
}

export function motionRig(bones: readonly ClipBone[], given?: Readonly<Record<string, string>>): MotionRig {
  const by = new Map(bones.map((b) => [b.name, b]));
  const slots = slotsOf(bones, given);
  const rest = new Map(
    bones.map((b) => {
      const { matrix } = boneRestMatrix(b.head, b.tail, b.roll);
      return [b.name, { matrix, q: quatFromRotationMatrix(matrix) }];
    }),
  );
  const at = (s: Slot): Vec3 | null => {
    const b = slots.get(s);
    return b === undefined ? null : ([...by.get(b)!.head] as Vec3);
  };
  const legs = ['L', 'R'].flatMap((S) => {
    const [t, k, a] = [at(`thigh.${S}`), at(`shin.${S}`), at(`foot.${S}`)];
    return t && k && a ? [length3(sub3(t, k)) + length3(sub3(k, a))] : [];
  });
  const [l, r] = [at('thigh.L'), at('thigh.R')];
  const low: number[] = [];
  const ankles: number[] = [];
  for (const S of ['L', 'R']) {
    const [f, t] = [slots.get(`foot.${S}`), slots.get(`toe.${S}`)];
    if (f) low.push(by.get(f)!.head[2], by.get(f)!.tail[2]);
    if (f) ankles.push(by.get(f)!.head[2]);
    if (t) low.push(by.get(t)!.head[2], by.get(t)!.tail[2]);
  }
  const everything = bones.flatMap((b) => [b.head[2], b.tail[2]]);
  let floor = Math.min(...(low.length ? low : everything));
  // the film's own figures are built standing on 0; their foot bones end a little above it
  if (Math.abs(floor) < 0.05 * (Math.max(...everything) - floor)) floor = Math.min(floor, 0);
  return {
    bones,
    by,
    slots,
    rest,
    leg: legs.length ? legs.reduce((a, b) => a + b, 0) / legs.length : 0,
    mid: l && r ? lerp3(l, r, 0.5) : (at('hips') ?? [0, 0, 0]),
    floor,
    ankle: ankles.length ? ankles.reduce((a, b) => a + b, 0) / ankles.length - floor : 0,
    height: Math.max(...everything) - floor,
  };
}

// ------------------------------------------------------------------ motion

/** How a body moves, one entry a frame: the turn of each part from its rest pose, and where its hip joints are. */
export interface BodyMotion {
  frames: number;
  turns: Map<Slot, Quat[]>;
  mid: Vec3[];
}

/** Reads a motion off a rig whose posed bones are given for every frame, in the space of the figure. */
export function readMotion(
  rig: MotionRig,
  frames: number,
  posed: (i: number) => { q: (bone: string) => Quat; at: (bone: string) => Vec3 },
): BodyMotion {
  const turns = new Map<Slot, Quat[]>();
  for (const s of rig.slots.keys()) turns.set(s, []);
  const mid: Vec3[] = [];
  const [l, r] = [rig.slots.get('thigh.L'), rig.slots.get('thigh.R')];
  for (let i = 0; i < frames; i++) {
    const p = posed(i);
    for (const [s, bone] of rig.slots) {
      const list = turns.get(s)!;
      list.push(near(multiplyQuat(p.q(bone), inv(rig.rest.get(bone)!.q)), list[i - 1]));
    }
    mid.push(l && r ? lerp3(p.at(l), p.at(r), 0.5) : p.at(rig.slots.get('hips')!));
  }
  return { frames, turns, mid };
}

const dot = (a: Readonly<Quat>, b: Readonly<Quat>) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];
/** The same turn, written on the side of the one before. */
const near = (q: Quat, before: Readonly<Quat> | undefined): Quat =>
  before && dot(q, before) < 0 ? [-q[0], -q[1], -q[2], -q[3]] : q;

const dir = (rig: MotionRig, s: Slot, next?: Slot): Vec3 => {
  const b = rig.by.get(rig.slots.get(s)!)!;
  const n = next && rig.slots.has(next) ? rig.by.get(rig.slots.get(next)!)!.head : b.tail;
  return normalize3(sub3(n, b.head));
};

/**
 * What turns each part of the target's rest pose into the source's: arms that hang down into arms held out, feet
 * that point ahead into feet that point outwards. Trunk and head count as the same in all rest poses.
 */
function alignments(from: MotionRig, to: MotionRig): Map<Slot, Quat> {
  const out = new Map<Slot, Quat>();
  const both = (s: Slot) => from.slots.has(s) && to.slots.has(s);
  const onto = (s: Slot, before: Quat, a?: Slot): Quat =>
    multiplyQuat(
      quatFromRotationMatrix(rotationBetween(rotateVec3ByQuat(before, dir(to, s, a)), dir(from, s, a))),
      before,
    );
  for (const S of ['L', 'R']) {
    for (const chain of [
      ['upper_arm', 'forearm', 'hand'],
      ['thigh', 'shin', 'foot'],
    ]) {
      let q = ONE;
      for (let i = 0; i < 2; i++) {
        const s = `${chain[i]}.${S}`;
        if (both(s)) q = onto(s, q, `${chain[i + 1]}.${S}`);
        out.set(s, q);
      }
      if (chain[2] === 'hand') out.set(`hand.${S}`, q);
    }
    const hand = out.get(`hand.${S}`)!;
    for (const f of ['thumb', 'index', 'middle', 'ring', 'pinky']) {
      let q = hand;
      for (const i of [1, 2, 3]) {
        const s = `${f}.${i}.${S}`;
        if (both(s)) q = onto(s, q);
        out.set(s, q);
      }
    }
    const foot = `foot.${S}`;
    if (both(foot)) {
      const [a, b] = [dir(to, foot, `toe.${S}`), dir(from, foot, `toe.${S}`)];
      const flat = Math.hypot(b[0], b[1]) > 0.3 && Math.hypot(a[0], a[1]) > 0.3;
      const yaw = flat ? Math.atan2(b[1], b[0]) - Math.atan2(a[1], a[0]) : 0;
      out.set(foot, turnZ(yaw));
      out.set(`toe.${S}`, turnZ(yaw));
    }
  }
  return out;
}

/** Parts a source without them moves with what is beside them: [part, between, and, how far]. */
const BETWEEN: readonly [Slot, Slot, Slot, number][] = [
  ['spine', 'hips', 'chest', 0.5],
  ['neck', 'chest', 'head', 0.5],
];

/** The motion as the target's body has it: turns from its own rest pose, the hips by the ratio of the legs. */
export function carryOver(m: BodyMotion, from: MotionRig, to: MotionRig): BodyMotion {
  const align = alignments(from, to);
  const turns = new Map<Slot, Quat[]>();
  for (const s of SLOTS) {
    const list = m.turns.get(s);
    if (!list || !to.slots.has(s)) continue;
    const a = align.get(s) ?? ONE;
    turns.set(
      s,
      list.map((q) => multiplyQuat(q, a)),
    );
  }
  for (const [s, a, b, t] of BETWEEN) {
    const [x, y] = [m.turns.get(a), m.turns.get(b)];
    if (!turns.has(s) && to.slots.has(s) && x && y)
      turns.set(
        s,
        x.map((q, i) => slerpQuat(q, y[i], t)),
      );
  }
  // a target whose back is one bone takes the upper one's turn; one without a chest in the source, the spine's
  if (!turns.has('chest') && to.slots.has('chest') && m.turns.has('spine'))
    turns.set('chest', [...m.turns.get('spine')!]);
  const k = from.leg > 0 && to.leg > 0 ? to.leg / from.leg : to.height / from.height;
  const mid = m.mid.map((p): Vec3 => [
    (p[0] - from.mid[0]) * k,
    (p[1] - from.mid[1]) * k,
    (p[2] - from.floor - from.ankle) * k + to.ankle + to.floor,
  ]);
  for (const p of mid) {
    p[0] += to.mid[0];
    p[1] += to.mid[1];
  }
  return { frames: m.frames, turns, mid };
}

const other = (s: Slot): Slot => s.replace(/\.([LR])$/, (_m, S: string) => (S === 'L' ? '.R' : '.L'));

/** Left and right exchanged. */
export function mirrorMotion(m: BodyMotion): BodyMotion {
  return {
    frames: m.frames,
    turns: new Map(
      [...m.turns].map(([s, list]) => [other(s), list.map((q): Quat => [q[0], -q[1], -q[2], q[3]])]),
    ),
    mid: m.mid.map((p) => [-p[0], p[1], p[2]]),
  };
}

/** The tremble taken out: a bell-shaped mean over about `radius` frames on both sides. */
export function smoothMotion(m: BodyMotion, radius: number): BodyMotion {
  if (!(radius > 0)) return m;
  const each = <T extends number[]>(list: readonly T[], n: number): Float64Array[] =>
    Array.from({ length: n }, (_v, k) =>
      smoothTake(
        list.map((v) => v[k]),
        radius,
      ),
    );
  return {
    frames: m.frames,
    turns: new Map(
      [...m.turns].map(([s, list]) => {
        const v = each(list, 4);
        return [
          s,
          list.map((_q, i): Quat => {
            const n = Math.hypot(v[0][i], v[1][i], v[2][i], v[3][i]) || 1;
            return [v[0][i] / n, v[1][i] / n, v[2][i] / n, v[3][i] / n];
          }),
        ];
      }),
    ),
    mid: (() => {
      const v = each(m.mid, 3);
      return m.mid.map((_p, i): Vec3 => [v[0][i], v[1][i], v[2][i]]);
    })(),
  };
}

/** A take played faster or slower: values between its frames. */
export function retimeMotion(m: BodyMotion, frames: number): BodyMotion {
  if (frames === m.frames) return m;
  const at = (i: number): [number, number] => {
    const x = (i * (m.frames - 1)) / (frames - 1);
    const a = Math.min(m.frames - 2, Math.floor(x));
    return [a, x - a];
  };
  const each = <T>(f: (a: number, t: number) => T): T[] =>
    Array.from({ length: frames }, (_v, i) => f(...at(i)));
  return {
    frames,
    turns: new Map([...m.turns].map(([s, l]) => [s, each((a, t) => slerpQuat(l[a], l[a + 1], t))])),
    mid: each((a, t) => lerp3(m.mid[a], m.mid[a + 1], t)),
  };
}

export const cutMotion = (m: BodyMotion, from: number, to: number): BodyMotion => ({
  frames: to - from + 1,
  turns: new Map([...m.turns].map(([s, l]) => [s, l.slice(from, to + 1)])),
  mid: m.mid.slice(from, to + 1),
});

// ------------------------------------------------------------------ headings and loops

/** Which way the hips look at every frame (radians, 0 is −Y), going on where they look up or down. */
export function headings(m: BodyMotion): Float64Array {
  const hips = m.turns.get('hips')!;
  const out = new Float64Array(m.frames);
  let last = 0;
  for (let i = 0; i < m.frames; i++) {
    const f = rotateVec3ByQuat(hips[i], [0, -1, 0]);
    if (Math.hypot(f[0], f[1]) > 0.35) last = Math.atan2(f[0], -f[1]);
    out[i] = last;
  }
  return unwrapAngles(out);
}

const WEIGHTS: readonly [string, number][] = [
  ['hips', 2],
  ['chest', 2],
  ['head', 0.5],
  ['thigh', 3],
  ['shin', 2],
  ['foot', 1],
  ['upper_arm', 1.5],
  ['forearm', 1],
];

/** How far two frames of a motion are from showing the same, however they are turned and wherever they are. */
export function frameGap(m: BodyMotion): (a: number, b: number) => number {
  const slots = WEIGHTS.flatMap(([s, w]) =>
    [s, `${s}.L`, `${s}.R`].flatMap((x) => (m.turns.has(x) ? [{ list: m.turns.get(x)!, w }] : [])),
  );
  const yaw = headings(m);
  const local = slots.map(({ list, w }) => ({
    w,
    list: list.map((q, i) => multiplyQuat(turnZ(-yaw[i]), q)),
  }));
  const n = m.frames;
  return (a, b) => {
    let sum = 0;
    for (const { list, w } of local)
      for (const d of [-1, 0, 1]) {
        const [i, j] = [a + d, b + d];
        if (i < 0 || j >= n) continue;
        sum += w * Math.acos(Math.min(1, Math.abs(dot(list[i], list[j]))));
      }
    return sum + 6 * Math.abs(m.mid[a][2] - m.mid[b][2]) + 1.5 * Math.abs(yaw[a] - yaw[b]);
  };
}

/** The two frames between which a motion repeats best, at least `least` frames apart. */
export function findLoop(m: BodyMotion, least: number): { from: number; to: number; gap: number } | null {
  const apart = frameGap(m);
  // long takes are looked at every few frames, then finely around the best place
  const n = m.frames;
  const step = Math.max(1, Math.ceil(n / 220));
  let best: { from: number; to: number; gap: number } | null = null;
  const look = (a: number, b: number) => {
    if (a < 1 || b > n - 2 || b - a < least) return;
    // between two that fit equally the longer one repeats less visibly
    const gap = apart(a, b) * (1 + (0.12 * least) / (b - a));
    if (!best || gap < best.gap) best = { from: a, to: b, gap };
  };
  for (let a = 1; a < n - least; a += step) for (let b = a + least; b < n - 1; b += step) look(a, b);
  const coarse = best as { from: number; to: number } | null;
  if (coarse && step > 1)
    for (let a = coarse.from - step; a <= coarse.from + step; a++)
      for (let b = coarse.to - step; b <= coarse.to + step; b++) look(a, b);
  return best;
}

export interface LoopedMotion {
  motion: BodyMotion;
  /** What one round adds to the heading (radians) and the place. */
  turn: number;
  way: Vec3;
}

/**
 * A motion whose last frame is its first one again, further along: what is missing is spread over the whole round.
 * A walk that turns by less than some degrees in a round goes straight.
 */
export function closeMotion(m: BodyMotion): LoopedMotion {
  const n = m.frames - 1;
  const yaw = headings(m);
  let turn = yaw[n] - yaw[0];
  const straight = Math.abs(turn) < 0.3;
  if (straight) turn = 0;
  const around = (i: number) => yaw[0] + (turn * i) / n;
  const way: Vec3 = [m.mid[n][0] - m.mid[0][0], m.mid[n][1] - m.mid[0][1], 0];
  const turns = new Map<Slot, Quat[]>();
  for (const [s, list] of m.turns) {
    const own = list.map((q, i) => multiplyQuat(turnZ(-around(i)), q));
    const gap = near(multiplyQuat(own[0], inv(own[n])), ONE);
    turns.set(
      s,
      own.map((q, i) => {
        const w = i / n - 0.5;
        const part = slerpQuat(ONE, w < 0 ? inv(gap) : gap, Math.abs(w));
        return multiplyQuat(turnZ(around(i)), multiplyQuat(part, q));
      }),
    );
  }
  const rise = m.mid[0][2] - m.mid[n][2];
  const mid = m.mid.map((p, i): Vec3 => [p[0], p[1], p[2] + rise * (i / n - 0.5)]);
  return { motion: { frames: m.frames, turns, mid }, turn, way };
}

/** Rounds of a loop one after the other, `frames` in all. */
export function repeatMotion(l: LoopedMotion, frames: number): BodyMotion {
  const n = l.motion.frames - 1;
  const start = l.motion.mid[0];
  // where a round begins: the rounds before it, each turned by what they turned
  const rounds: { turn: number; at: Vec3 }[] = [{ turn: 0, at: [start[0], start[1], 0] }];
  while (rounds.length <= Math.ceil(frames / n)) {
    const r = rounds[rounds.length - 1];
    rounds.push({ turn: r.turn + l.turn, at: add3(r.at, rotateVec3ByQuat(turnZ(r.turn), l.way)) });
  }
  const at = Array.from({ length: frames }, (_v, i) => {
    const c = Math.min(rounds.length - 1, Math.floor(i / n));
    return { c, i: i - c * n };
  });
  return {
    frames,
    turns: new Map(
      [...l.motion.turns].map(([s, list]) => {
        const out: Quat[] = [];
        at.forEach(({ c, i }, k) => out.push(near(multiplyQuat(turnZ(rounds[c].turn), list[i]), out[k - 1])));
        return [s, out];
      }),
    ),
    mid: at.map(({ c, i }) => {
      const p = l.motion.mid[i];
      const d = rotateVec3ByQuat(turnZ(rounds[c].turn), [p[0] - start[0], p[1] - start[1], 0]);
      return [rounds[c].at[0] + d[0], rounds[c].at[1] + d[1], p[2]];
    }),
  };
}

// ------------------------------------------------------------------ feet

export interface FeetReport {
  /** Frames each foot stands, first and last. */
  stands: { L: [number, number][]; R: [number, number][] };
  /** Farthest a foot slid while standing, and deepest it was in the ground, before this (metres). */
  slid: number;
  sunk: number;
  /** How far the whole take was lifted onto the ground. */
  lifted: number;
}

interface Leg {
  S: 'L' | 'R';
  hip: Vec3;
  knee: Vec3;
  ankle: Vec3;
  /** Under the heel, under the ball and under the tip of the toes, from the ankle; the last from the toe joint. */
  heel: Vec3;
  ball: Vec3;
  toe: Vec3;
  tip: Vec3;
}

/**
 * What turns the two bones of a limb so that its end comes to `goal`: knee and elbow stay on the side they are on; a
 * straight limb bends towards `face`. Null when there is nothing to turn.
 */
function bendTo(
  root: Vec3,
  mid: Vec3,
  end: Vec3,
  goal: Vec3,
  face: Vec3,
): { upper: Quat; lower: Quat } | null {
  const [L1, L2] = [length3(sub3(mid, root)), length3(sub3(end, mid))];
  const to = sub3(goal, root);
  const d = Math.max(Math.abs(L1 - L2) + 1e-5, Math.min(length3(to), 0.9995 * (L1 + L2)));
  if (length3(to) < 1e-4 || !(L1 > 0) || !(L2 > 0)) return null;
  const along = normalize3(to);
  const side = (v: Vec3): Vec3 => sub3(v, scale3(along, dot3(v, along)));
  const pole = normalize3(add3(side(sub3(mid, root)), scale3(side(face), 0.04 * L1)));
  const a = (L1 * L1 + d * d - L2 * L2) / (2 * d);
  const h = Math.sqrt(Math.max(0, L1 * L1 - a * a));
  const upper = add3(scale3(along, a), scale3(pole, h));
  const lower = sub3(scale3(along, d), upper);
  const turn = (x: Vec3, y: Vec3) => quatFromRotationMatrix(rotationBetween(x, y));
  return { upper: turn(sub3(mid, root), upper), lower: turn(sub3(end, mid), lower) };
}

/** Where joints are at a frame of a motion: the head of each bone, by the chain from the hips. */
function joints(m: BodyMotion, rig: MotionRig, i: number): (s: Slot) => { at: Vec3; q: Quat } {
  const known = new Map<string, { at: Vec3; q: Quat }>();
  const bySlot = new Map([...rig.slots].map(([s, b]) => [b, s]));
  const hips = rig.slots.get('hips')!;
  const q0 = m.turns.get('hips')![i];
  known.set(hips, {
    at: add3(m.mid[i], rotateVec3ByQuat(q0, sub3(rig.by.get(hips)!.head as Vec3, rig.mid))),
    q: q0,
  });
  const of = (bone: string): { at: Vec3; q: Quat } => {
    const had = known.get(bone);
    if (had) return had;
    const b = rig.by.get(bone)!;
    const p = b.parent && rig.by.has(b.parent) ? rig.by.get(b.parent)! : null;
    const above = p ? of(p.name) : { at: b.head as Vec3, q: ONE };
    const s = bySlot.get(bone);
    const out = {
      at: p ? add3(above.at, rotateVec3ByQuat(above.q, sub3(b.head as Vec3, p.head as Vec3))) : above.at,
      q: (s && m.turns.get(s)?.[i]) || above.q,
    };
    known.set(bone, out);
    return out;
  };
  return (s) => of(rig.slots.get(s)!);
}

/** How a figure keeps a hand out of itself: how far the hand must go, for points along it (figure's space). */
export type KeepClear = (S: 'L' | 'R', posed: ReadonlyMap<string, Mat4>, points: readonly Vec3[]) => Vec3;

/** What a hand can run into. */
const SOLID: readonly Slot[] = ['hips', 'spine', 'chest', 'head', 'thigh.L', 'thigh.R'];

/** Takes hands out of a head that is larger, or a belly that is rounder, than the ones they were recorded with. */
export function clearHands(m: BodyMotion, rig: MotionRig, clear: KeepClear): number {
  const solid = SOLID.filter((s) => rig.slots.has(s) && m.turns.has(s));
  const pushes: Record<string, Vec3[]> = { L: [], R: [] };
  const sides = (['L', 'R'] as const).filter((S) =>
    ['upper_arm', 'forearm', 'hand'].every((x) => m.turns.has(`${x}.${S}`) && rig.slots.has(`${x}.${S}`)),
  );
  const seen: ReturnType<typeof joints>[] = [];
  for (let i = 0; i < m.frames; i++) {
    const at = joints(m, rig, i);
    seen.push(at);
    const posed = new Map<string, Mat4>();
    for (const s of solid) {
      const { at: p, q } = at(s);
      const bone = rig.slots.get(s)!;
      const x = fromQuat4(multiplyQuat(q, rig.rest.get(bone)!.q));
      [x[12], x[13], x[14]] = p;
      posed.set(bone, x);
    }
    for (const S of sides) {
      const bone = rig.by.get(rig.slots.get(`hand.${S}`)!)!;
      const { at: wrist, q } = at(`hand.${S}`);
      const long = rotateVec3ByQuat(q, sub3(bone.tail as Vec3, bone.head as Vec3));
      pushes[S].push(
        clear(
          S,
          posed,
          [0, 0.4, 0.8, 1.1].map((t) => add3(wrist, scale3(long, t))),
        ),
      );
    }
  }
  let most = 0;
  for (const S of sides) {
    const far = Math.max(...pushes[S].map(length3));
    if (far < 0.002) continue;
    most = Math.max(most, far);
    const even = [0, 1, 2].map((k) =>
      smoothTake(
        pushes[S].map((p) => p[k]),
        2,
      ),
    );
    const [upper, fore] = [m.turns.get(`upper_arm.${S}`)!, m.turns.get(`forearm.${S}`)!];
    for (let i = 0; i < m.frames; i++) {
      const push: Vec3 = [even[0][i], even[1][i], even[2][i]];
      if (length3(push) < 1e-4) continue;
      const [a, b, c] = ['upper_arm', 'forearm', 'hand'].map((x) => seen[i](`${x}.${S}`).at);
      const bent = bendTo(a, b, c, add3(c, push), rotateVec3ByQuat(upper[i], [0, 1, 0]));
      if (!bent) continue;
      upper[i] = near(multiplyQuat(bent.upper, upper[i]), upper[i - 1]);
      fore[i] = near(multiplyQuat(bent.lower, fore[i]), fore[i - 1]);
    }
  }
  return most;
}

/** Sets a motion on the ground (rig space, the rig's own floor) and holds the feet that stand still. */
export function plantFeet(m: BodyMotion, rig: MotionRig, fps: number, o: { lift: boolean }): FeetReport {
  const size = rig.height / 1.75;
  const n = m.frames;
  const report: FeetReport = { stands: { L: [], R: [] }, slid: 0, sunk: 0, lifted: 0 };
  const head = (s: Slot): Vec3 => rig.by.get(rig.slots.get(s)!)!.head as Vec3;
  const legs = (['L', 'R'] as const).flatMap((S): Leg[] => {
    if (!['thigh', 'shin', 'foot'].every((x) => m.turns.has(`${x}.${S}`))) return [];
    const [hip, knee, ankle] = [head(`thigh.${S}`), head(`shin.${S}`), head(`foot.${S}`)];
    const foot = rig.by.get(rig.slots.get(`foot.${S}`)!)!;
    const toeBone = rig.slots.get(`toe.${S}`);
    const joint = (toeBone ? rig.by.get(toeBone)!.head : foot.tail) as Vec3;
    const end = (toeBone ? rig.by.get(toeBone)!.tail : foot.tail) as Vec3;
    const long = [joint[0] - ankle[0], joint[1] - ankle[1]];
    const heel: Vec3 = [-0.3 * long[0], -0.3 * long[1], rig.floor - ankle[2]];
    return [
      {
        S,
        hip: sub3(hip, rig.mid),
        knee: sub3(knee, hip),
        ankle: sub3(ankle, knee),
        heel,
        ball: [long[0], long[1], rig.floor - ankle[2]],
        toe: sub3(joint, ankle),
        tip: [end[0] - joint[0], end[1] - joint[1], rig.floor - joint[2]],
      },
    ];
  });
  if (!legs.length || n < 3) return report;
  const hips = m.turns.get('hips')!;
  const find = (leg: Leg) => {
    const [th, sh, ft, toe] = ['thigh', 'shin', 'foot', 'toe'].map((x) => m.turns.get(`${x}.${leg.S}`));
    return Array.from({ length: n }, (_v, i) => {
      const hip = add3(m.mid[i], rotateVec3ByQuat(hips[i], leg.hip));
      const knee = add3(hip, rotateVec3ByQuat(th![i], leg.knee));
      const ankle = add3(knee, rotateVec3ByQuat(sh![i], leg.ankle));
      const on = (v: Vec3) => add3(ankle, rotateVec3ByQuat(ft![i], v));
      const tip = add3(on(leg.toe), rotateVec3ByQuat((toe ?? ft)![i], leg.tip));
      return { hip, knee, ankle, pts: [on(leg.heel), on(leg.ball), tip] };
    });
  };
  const speedOf = (at: readonly { pts: Vec3[] }[], i: number, j: number): number => {
    const [a, b] = [Math.max(0, i - 1), Math.min(n - 1, i + 1)];
    return (Math.hypot(at[b].pts[j][0] - at[a].pts[j][0], at[b].pts[j][1] - at[a].pts[j][1]) * fps) / (b - a);
  };
  const median = (v: number[]): number => (v.length ? v.sort((a, b) => a - b)[v.length >> 1] : 0);
  const SLOW = 0.42 * size;

  let seen = legs.map(find);
  // a sole that stands is flat: what the skeleton's foot is tilted by at rest is taken out
  legs.forEach((leg, k) => {
    const tilt: number[] = [];
    const low = seen[k].map((x) => Math.min(x.pts[0][2], x.pts[1][2]));
    const ground = [...low].sort((a, b) => a - b)[Math.floor(low.length * 0.2)];
    seen[k].forEach((x, i) => {
      if (low[i] > ground + 0.05 * size || speedOf(seen[k], i, 0) > SLOW || speedOf(seen[k], i, 1) > SLOW)
        return;
      const [h, b] = x.pts;
      tilt.push(Math.atan2(b[2] - h[2], Math.hypot(b[0] - h[0], b[1] - h[1])));
    });
    const by = median(tilt);
    if (tilt.length < 3 || Math.abs(by) < 0.02 || Math.abs(by) > 0.7) return;
    for (const part of [`foot.${leg.S}`, `toe.${leg.S}`]) {
      const list = m.turns.get(part);
      list?.forEach((q, i) => {
        // about the axis across the foot at rest, before the foot is turned: up by what it hangs down
        list[i] = multiplyQuat(q, quatFromAxisAngle(normalize3([-leg.ball[1], leg.ball[0], 0]), by));
      });
    }
    seen[k] = find(leg);
  });

  // the ground: where the feet are while they stand
  if (o.lift) {
    const stood: number[] = [];
    legs.forEach((_leg, k) =>
      seen[k].forEach((x, i) => {
        const j = x.pts[0][2] < x.pts[1][2] ? 0 : 1;
        if (
          speedOf(seen[k], i, j) < SLOW &&
          x.pts[j][2] === Math.min(...seen.flatMap((s) => s[i].pts.map((p) => p[2])))
        )
          stood.push(x.pts[j][2]);
      }),
    );
    const floor = stood.length > Math.min(8, n / 6) ? median(stood) - rig.floor : 0;
    if (Math.abs(floor) > 0.002) {
      report.lifted = -floor;
      m.mid.forEach((p) => (p[2] -= floor));
      seen = legs.map(find);
    }
  }

  const least = Math.max(2, Math.round(0.08 * fps));
  const moves = legs.map((leg, k) => {
    const at = seen[k];
    // heel and ball each stand or not; slower to begin than to end, so that they do not flicker
    const down = [0, 1].map((j) => {
      let on = false;
      return at.map((x, i) => {
        const z = x.pts[j][2] - rig.floor;
        const v = speedOf(at, i, j);
        on = on ? z < 0.055 * size && v < 1.6 * SLOW : z < 0.045 * size && v < SLOW;
        return on;
      });
    });
    const stands: [number, number][] = [];
    for (let i = 0; i < n; i++)
      if (down[0][i] || down[1][i]) {
        const a = i;
        while (i + 1 < n && (down[0][i + 1] || down[1][i + 1])) i++;
        const last = stands[stands.length - 1];
        if (last && a - last[1] <= 2) last[1] = i;
        else stands.push([a, i]);
      }
    const kept = stands.filter(([a, b]) => b - a + 1 >= least);
    const move: (Vec3 | null)[] = new Array<Vec3 | null>(n).fill(null);
    const held: [number, number][] = [];
    for (const [a, b] of kept) {
      const pull: Vec3[] = [];
      for (let i = a; i <= b; i++) {
        const j = down[1][i] || !down[0][i] ? 1 : 0;
        const z = rig.floor - Math.min(at[i].pts[0][2], at[i].pts[1][2]);
        const p = pull[pull.length - 1];
        if (!p) pull.push([0, 0, z]);
        else {
          const [x, y] = [at[i - 1].pts[j], at[i].pts[j]];
          pull.push([p[0] - (y[0] - x[0]), p[1] - (y[1] - x[1]), z]);
        }
      }
      const mean = [0, 1].map((c) => pull.reduce((s, p) => s + p[c], 0) / pull.length);
      const far = Math.max(...pull.map((p) => Math.hypot(p[0] - mean[0], p[1] - mean[1])));
      // who glides (on ice, on a turning stage) does not stand
      if (far > 0.22 * size) continue;
      report.slid = Math.max(report.slid, 2 * far);
      held.push([a, b]);
      pull.forEach((p, i) => (move[a + i] = [p[0] - mean[0], p[1] - mean[1], p[2]]));
    }
    report.stands[leg.S] = held;
    // on the way from one stand to the next the change comes in gently
    const all: Vec3[] = [];
    let before = -1;
    for (let i = 0; i < n; i++) {
      if (move[i]) {
        all.push(move[i]!);
        before = i;
        continue;
      }
      let after = i;
      while (after < n && !move[after]) after++;
      const [p, q] = [before >= 0 ? move[before]! : null, after < n ? move[after]! : null];
      if (p && q) all.push(lerp3(p, q, smooth((i - before) / (after - before))));
      else all.push([...(p ?? q ?? [0, 0, 0])] as Vec3);
    }
    return all.map((v, i): Vec3 => {
      const under = rig.floor - Math.min(...at[i].pts.map((p) => p[2] + v[2]));
      report.sunk = Math.max(report.sunk, rig.floor - Math.min(...at[i].pts.map((p) => p[2])));
      // toes bend back rather than lift the foot off its ball
      const sole = rig.floor - Math.min(at[i].pts[0][2], at[i].pts[1][2]) - v[2];
      return [v[0], v[1], v[2] + Math.max(0, sole, under - 0.03 * size)];
    });
  });

  // legs too short for where the foot has to be: the hips come down a little
  const drop = new Float64Array(n);
  legs.forEach((leg, k) => {
    const reach = 0.997 * (length3(leg.knee) + length3(leg.ankle));
    for (let i = 0; i < n; i++) {
      const { hip, ankle } = seen[k][i];
      const t = add3(ankle, moves[k][i]);
      const flat = Math.hypot(t[0] - hip[0], t[1] - hip[1]);
      const need = hip[2] - t[2] - Math.sqrt(Math.max(0, reach * reach - flat * flat));
      // only while it stands: a leg in the air may stay straight
      if (report.stands[leg.S].some(([a, b]) => i >= a && i <= b)) drop[i] = Math.max(drop[i], need);
    }
  });
  const wide = Math.max(1, Math.round(0.12 * fps));
  const high = drop.map((_v, i) => {
    let most = 0;
    for (let j = Math.max(0, i - wide); j <= Math.min(n - 1, i + wide); j++) most = Math.max(most, drop[j]);
    return Math.min(most, 0.08 * size);
  });
  const soft = smoothTake(high, wide);
  m.mid.forEach((p, i) => (p[2] -= Math.max(0, soft[i])));

  legs.forEach((leg, k) => {
    const [thigh, shin] = [m.turns.get(`thigh.${leg.S}`)!, m.turns.get(`shin.${leg.S}`)!];
    for (let i = 0; i < n; i++) {
      const lower: Vec3 = [0, 0, -Math.max(0, soft[i])];
      const hip = add3(seen[k][i].hip, lower);
      const [knee, ankle] = [add3(seen[k][i].knee, lower), add3(seen[k][i].ankle, lower)];
      const goal = add3(seen[k][i].ankle, moves[k][i]);
      if (length3(sub3(goal, ankle)) < 1e-6) continue;
      const bent = bendTo(hip, knee, ankle, goal, rotateVec3ByQuat(thigh[i], [0, -1, 0]));
      if (!bent) continue;
      thigh[i] = near(multiplyQuat(bent.upper, thigh[i]), thigh[i - 1]);
      shin[i] = near(multiplyQuat(bent.lower, shin[i]), shin[i - 1]);
    }
  });
  return report;
}

// ------------------------------------------------------------------ the way of the figure, and its bones

export interface FigureWay {
  /** Where the figure goes from where it begins, and what it turns by (rig space, radians). */
  at: Vec3[];
  turn: Float64Array;
}

/**
 * Splits a motion in what the figure as a whole does (its place on the ground and its heading, the slow
 * part) and what its body does on top. The motion is then seen from the figure, which begins at the origin and faces −Y.
 */
export function splitWay(m: BodyMotion, rig: MotionRig, fps: number): FigureWay {
  const n = m.frames;
  const r = 0.4 * fps;
  const x = smoothTake(
    m.mid.map((p) => p[0]),
    r,
  );
  const y = smoothTake(
    m.mid.map((p) => p[1]),
    r,
  );
  const t = smoothTake(headings(m), r);
  const [x0, y0, t0] = [x[0], y[0], t[0]];
  const first = turnZ(-t0);
  const at: Vec3[] = [];
  const turn = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    at.push(rotateVec3ByQuat(first, [x[i] - x0, y[i] - y0, 0]));
    turn[i] = t[i] - t0;
    const back = turnZ(-t[i]);
    const off = rotateVec3ByQuat(back, [m.mid[i][0] - x[i], m.mid[i][1] - y[i], 0]);
    m.mid[i] = [rig.mid[0] + off[0], rig.mid[1] + off[1], m.mid[i][2]];
    for (const list of m.turns.values()) list[i] = near(multiplyQuat(back, list[i]), list[i - 1]);
  }
  return { at, turn };
}

/** A part of a way, seen from where it begins. */
export function cutWay(w: FigureWay, from: number, to: number): FigureWay {
  const back = turnZ(-w.turn[from]);
  return {
    at: w.at.slice(from, to + 1).map((p) => rotateVec3ByQuat(back, sub3(p, w.at[from]))),
    turn: w.turn.slice(from, to + 1).map((t) => t - w.turn[from]),
  };
}

/** The turns of the bones of a rig in their own axes, and the hips' offset, one a frame. */
export interface BoneMotion {
  rot: Map<string, Vec3[]>;
  hips: string;
  location: Vec3[];
}

export function bonesOf(m: BodyMotion, rig: MotionRig): BoneMotion {
  const of = new Map<string, Slot>();
  for (const [s, b] of rig.slots) if (m.turns.has(s)) of.set(b, s);
  const above = (bone: string): Slot | null => {
    for (let b = rig.by.get(bone)?.parent; b; b = rig.by.get(b)?.parent) if (of.has(b)) return of.get(b)!;
    return null;
  };
  const rot = new Map<string, Vec3[]>();
  for (const [bone, s] of of) {
    const own = m.turns.get(s)!;
    const up = above(bone);
    const parent = up ? m.turns.get(up)! : null;
    const r = rig.rest.get(bone)!.q;
    rot.set(
      bone,
      own.map((q, i) => {
        const local = parent ? multiplyQuat(inv(parent[i]), q) : q;
        return eulerFromQuat(multiplyQuat(multiplyQuat(inv(r), local), r));
      }),
    );
  }
  const hips = rig.slots.get('hips')!;
  const rest = rig.by.get(hips)!.head as Vec3;
  const back = inv(rig.rest.get(hips)!.q);
  const turned = m.turns.get('hips')!;
  const location = m.mid.map((p, i) =>
    rotateVec3ByQuat(back, sub3(add3(p, rotateVec3ByQuat(turned[i], sub3(rest, rig.mid))), rest)),
  );
  return { rot, hips, location };
}
