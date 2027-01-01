import type { Mat4, Vec3 } from '../../math/types';
import { dot3, length3, normalize3, transformPoint3 } from '../../math/vec3';
import { invert4 } from '../../math/mat4';
import type { SceneDoc } from '../../doc/scene-doc';
import { FrameState } from '../../eval/frame-state';
import { OperatorError } from '../../operators/context';
import { DeskScene } from '../../desk/layout';
import { faceTo, moveAlongPath } from '../../desk/characters';
import { HOLD_PREFIX, attachSpans, freeHeldArm, holdObject } from '../../desk/characters/attach';
import { sideSign, vadd, vscale, vsub, type Side } from '../../desk/characters/rig';
import { libraryClip } from '../library';
import { applyClip } from './apply';
import { DEG, deltaOf, girthAt, headOf, type ActBody } from './body';
import { bodySpot, reacher, spotAt } from './goals';
import { plainReach } from './hands';
import { Performance, type BodyPose } from './perform';
import {
  reachContacts,
  shoulderAt,
  type Figure,
  type HandContact,
  type HandGoal,
  type ReachResult,
} from './reach';
import { handContacts, keepContacts, type PinWay } from '../pins';
import type { ArmKey, HumanClip } from './types';

/*
 * Two people who do something together: where they stand to one another follows from the bodies they have
 * (a child and a grown-up hug on their knees), and the hands of each go to where the other really is.
 */

export const TOGETHER = [
  'hug',
  'shoulder',
  'arm_around',
  'hand_in_hand',
  'handshake',
  'high_five',
  'give',
] as const;
export type TogetherWhat = (typeof TOGETHER)[number];

export interface TogetherOptions {
  what: TogetherWhat;
  frame: number;
  until?: number;
  /** Who walks to the other: the first, or nobody (both act where they are). */
  approach: 'first' | 'none';
  /** The taller one goes down on the knees for a hug. */
  kneel: 'auto' | 'yes' | 'no';
  /** The thing that is given. */
  object?: string;
  /** Pins the hands that rest on the other one. */
  pin?: PinWay;
}

export interface TogetherResult {
  what: TogetherWhat;
  who: [string, string];
  /** All of it, walk and rise included. */
  frames: [number, number];
  /** While they touch. */
  touch: [number, number];
  /** Where the two end up. */
  stand: { who: string; at: [number, number]; facing_deg: number; moved_m: number }[];
  distance_m: number;
  kneels?: string;
  hands: { who: string; hand: 'left' | 'right'; frames: [number, number]; misses_m: number }[];
  /** The pins that hold hands on the other one. */
  pins?: { who: string; id: string }[];
  warnings: string[];
}

const wrap = (d: number) => ((((d + 180) % 360) + 360) % 360) - 180;
const flat = (v: Readonly<Vec3>): Vec3 => [v[0], v[1], 0];
const place = (f: Figure, frame: number): Vec3 => {
  const m = f.world(frame);
  return [m[12], m[13], m[14]];
};
/** Ahead of somebody who faces `deg`, and to their left. */
const ahead = (deg: number): Vec3 => [Math.sin(deg * DEG), -Math.cos(deg * DEG), 0];
const leftOf = (deg: number): Vec3 => [Math.cos(deg * DEG), Math.sin(deg * DEG), 0];
const facingOf = (d: Readonly<Vec3>) => Math.atan2(d[0], -d[1]) / DEG;
const round3 = (v: number) => Math.round(v * 1000) / 1000;

/** The first frame from which the legs stand still after a walk that ends at `frame`. */
function settled(doc: SceneDoc, id: string, frame: number): number {
  const keys = doc
    .listFCurves(id)
    .filter((c) => /\["(?:thigh|shin)\./.test(c.path))
    .flatMap((c) => c.keyframes.map((k) => k.frame))
    .filter((k) => k > frame && k < frame + doc.getScene().fps);
  return Math.max(Math.ceil(frame), ...keys.map(Math.ceil));
}

/** Where one of the two is and which way they face (degrees). */
interface Standing {
  at: Vec3;
  yaw: number;
}
const standing = (f: Figure, frame: number): Standing => ({
  at: place(f, frame),
  yaw: f.yaw(frame) / DEG,
});

interface Spots {
  /** The first one: the place and the facing; the second keeps its place and turns. */
  at: Vec3;
  facing: number;
  turn: number;
}

/** Who faces this near the way they should does not turn (degrees). */
const SAME_DEG = 6.5;

/** Brings the two to where they have to stand; gives the frame from which both do. */
function arrange(
  doc: SceneDoc,
  a: Figure,
  b: Figure,
  s: Spots,
  o: Pick<TogetherOptions, 'frame' | 'approach'>,
): { frame: number; moved: number } {
  const fps = doc.getScene().fps;
  const from = place(a, o.frame);
  const moved = length3(flat(vsub(s.at, from)));
  let frame = o.frame;
  const turns = Math.round(0.4 * fps);
  if (o.approach === 'first') {
    if (moved > 0.06) {
      const end = moveAlongPath(doc, a.meta.id, [[s.at[0], s.at[1], from[2]]], { frame_start: o.frame });
      frame = settled(doc, a.meta.id, end.frame_end);
    }
    if (Math.abs(wrap(reacher(doc, a.meta.id).yaw(frame) / DEG - s.facing)) > SAME_DEG) {
      frame += turns;
      faceTo(doc, a.meta.id, { facing_deg: s.facing, frame, turn_frames: turns });
      frame = settled(doc, a.meta.id, frame);
    }
  }
  const off = Math.abs(wrap(b.yaw(o.frame) / DEG - s.turn));
  if (off > SAME_DEG) {
    // the other one turns while they come
    const at = Math.max(o.frame + turns, frame - Math.round(0.2 * fps));
    faceTo(doc, b.meta.id, { facing_deg: s.turn, frame: at, turn_frames: turns });
    frame = Math.max(frame, settled(doc, b.meta.id, at));
  }
  return { frame, moved };
}

// ------------------------------------------------------------------ how close two bodies come

const TRUNK = ['hips', 'spine', 'chest', 'thigh.L', 'thigh.R'];

/** How far a body reaches to its front, over a grid across and up (world metres). */
function frontOf(
  b: ActBody,
  posed: ReadonlyMap<string, Mat4>,
  k: number,
  z0: number,
  bones: readonly string[],
) {
  const out = new Map<string, number>();
  for (const bone of bones) {
    const p = b.surface.get(bone);
    if (!p) continue;
    const m = deltaOf(b, posed, bone);
    for (let i = 0; i + 2 < p.length; i += 3) {
      const q = transformPoint3(m, [p[i], p[i + 1], p[i + 2]]);
      const cell = `${Math.round((q[0] * k) / CELL)}|${Math.round((q[2] * k + z0) / CELL)}`;
      out.set(cell, Math.max(out.get(cell) ?? -Infinity, -q[1] * k));
    }
  }
  return out;
}
const CELL = 0.03;

/** How far apart two have to stand, face to face, `aside` metres past one another, so that they just touch. */
function apartFor(a: Map<string, number>, b: Map<string, number>, aside: number): number {
  let d = 0;
  const shift = Math.round(aside / CELL);
  for (const [cell, y] of a) {
    const [x, z] = cell.split('|').map(Number);
    for (let dx = -1; dx <= 1; dx++)
      for (let dz = -1; dz <= 1; dz++) {
        // the other one's left is on this one's right
        const q = b.get(`${-x + shift + dx}|${z + dz}`);
        if (q !== undefined) d = Math.max(d, y + q);
      }
  }
  return d;
}

// ------------------------------------------------------------------ the parts

const seconds = (frames: number, fps: number) => frames / fps;

function blank(id: string, s: number): HumanClip {
  return {
    id,
    family: 'humanoid',
    about: 'Does something with somebody.',
    group: 'gesture',
    verbs: [],
    tags: [],
    seconds: s,
  };
}

/** Turns the head to a place in the world between two times of a clip. */
function headTo(
  f: Figure,
  frame: number,
  at: Readonly<Vec3>,
  o: { t0: number; t1: number; end: number; tilt?: number; share?: number },
): HumanClip['head'] {
  const eye = headOf(f.posed(frame).get('head')!);
  const p = vsub(transformPoint3(invert4(f.world(frame)), at), eye);
  const share = o.share ?? 0.85;
  const turn = Math.max(-62, Math.min(62, Math.atan2(p[0], -p[1]) / DEG)) * share;
  const nod = Math.max(-28, Math.min(40, Math.atan2(-p[2], Math.hypot(p[0], p[1])) / DEG)) * share;
  const tilt = o.tilt ?? 0;
  return [
    { t: 0, turn: 0, nod: 0, tilt: 0 },
    { t: o.t0, turn, nod, tilt },
    { t: Math.max(o.t0 + 0.05, o.t1), turn: 0.92 * turn, nod: 0.92 * nod, tilt },
    { t: o.end, turn: 0, nod: 0, tilt: 0 },
  ];
}

const eyesOf = (f: Figure, frame: number): Vec3 =>
  transformPoint3(f.world(frame), headOf(f.posed(frame).get('head')!));

/** Has two people do something together. */
export function actTogether(
  doc: SceneDoc,
  first: string,
  second: string,
  o: TogetherOptions,
): TogetherResult {
  const a = reacher(doc, first);
  const b = reacher(doc, second);
  if (a.meta.id === b.meta.id)
    throw new OperatorError('Two different people are needed: name another one', 'INVALID_PARAMS');
  if (o.object !== undefined && o.what !== 'give')
    throw new OperatorError("'object' is what 'give' hands over", 'INVALID_PARAMS');
  switch (o.what) {
    case 'hug':
      return hug(doc, a, b, o);
    case 'give':
      return give(doc, a, b, o);
    case 'shoulder':
    case 'arm_around':
      return laysHand(doc, a, b, o);
    default:
      return handToHand(doc, a, b, o);
  }
}

function result(
  doc: SceneDoc,
  a: Figure,
  b: Figure,
  o: TogetherOptions,
  r: {
    frames: [number, number];
    touch: [number, number];
    moved: number;
    hands: [Figure, ReachResult][];
    /** What rests on the other one, for pins. */
    rests?: [Figure, readonly HandContact[]][];
    kneels?: string;
    warnings?: string[];
  },
): TogetherResult {
  const at = r.touch[0];
  const [A, B] = [reacher(doc, a.meta.id), reacher(doc, b.meta.id)];
  const [p, q] = [place(A, at), place(B, at)];
  const hands = r.hands.flatMap(([f, x]) => x.hands.map((h) => ({ who: f.meta.name, ...h })));
  const warnings = [...(r.warnings ?? [])];
  const pins = (r.rests ?? []).flatMap(([f, list]) => {
    const own = handContacts(
      list,
      hands.filter((h) => h.who === f.meta.name),
    );
    return keepContacts(doc, f.meta.id, own, o.pin).map((id) => ({ who: f.meta.name, id }));
  });
  const worst = [...hands].sort((x, y) => y.misses_m - x.misses_m)[0];
  if (worst && worst.misses_m > 0.05)
    warnings.push(
      `${worst.who}'s ${worst.hand} hand stays ${Math.round(worst.misses_m * 100)} cm short${
        o.approach === 'none' ? ": 'approach: first' brings them to the right distance" : ''
      }`,
    );
  return {
    what: o.what,
    who: [a.meta.name, b.meta.name],
    ...(pins.length ? { pins } : {}),
    frames: r.frames,
    touch: r.touch,
    stand: [
      {
        who: a.meta.name,
        at: [round3(p[0]), round3(p[1])],
        facing_deg: Math.round(wrap(A.yaw(at) / DEG)),
        moved_m: round3(o.approach === 'first' ? r.moved : 0),
      },
      {
        who: b.meta.name,
        at: [round3(q[0]), round3(q[1])],
        facing_deg: Math.round(wrap(B.yaw(at) / DEG)),
        moved_m: 0,
      },
    ],
    distance_m: round3(length3(flat(vsub(p, q)))),
    ...(r.kneels ? { kneels: r.kneels } : {}),
    hands,
    warnings,
  };
}

/** From the second one to the first, on the ground; to where the second looks when they are on one spot. */
function between(a: Standing, b: Standing): Vec3 {
  const d = flat(vsub(a.at, b.at));
  return length3(d) > 0.05 ? normalize3(d) : ahead(b.yaw);
}

/**
 * Face to face, `d` metres apart and `off` metres past one another, each with the other on the right. The first
 * comes straight on, so whoever stands there already stays.
 */
function facingSpots(A: Standing, B: Standing, d: number, off: number): Spots {
  const turn = facingOf(between(A, B)) + Math.atan2(off, d) / DEG;
  const way = ahead(turn);
  const at = vadd(vadd(B.at, vscale(way, d)), vscale(leftOf(turn), -off));
  return { at, facing: facingOf(vscale(way, -1)), turn };
}

/** The arm of somebody, and half of their shoulders, in metres of the world. */
const armOf = (f: Figure, frame: number) => f.body.armLen * f.size(frame);
const wideOf = (f: Figure, frame: number) => f.body.joint('upper_arm.L')[0] * f.size(frame);

export interface TogetherPlace {
  /** Where the first stands and which way (radians, 0 towards −Y). */
  at: Vec3;
  yaw: number;
  /** Which way the second turns, who keeps the place. */
  turn: number;
}

/**
 * Where the first of two stands to do something with the second, who is on their feet at `to`, when the first comes
 * from `from`: so that a walk there ends where `actTogether` has them.
 */
export function togetherPlace(
  doc: SceneDoc,
  first: string,
  second: string,
  what: Exclude<TogetherWhat, 'give'>,
  frame: number,
  from: Readonly<Vec3>,
  to: { at: Readonly<Vec3>; yaw: number },
): TogetherPlace {
  const [a, b] = [reacher(doc, first), reacher(doc, second)];
  const [A, B]: Standing[] = [
    { at: [...from], yaw: 0 },
    { at: [...to.at], yaw: to.yaw / DEG },
  ];
  const s = spotsOf(what, a, b, A, B, frame);
  return { at: s.at, yaw: s.facing * DEG, turn: s.turn * DEG };
}

function spotsOf(
  what: Exclude<TogetherWhat, 'give'>,
  a: Figure,
  b: Figure,
  A: Standing,
  B: Standing,
  frame: number,
): Spots {
  switch (what) {
    case 'hug': {
      const upright = (f: Figure) => new Performance(f.body, blank('stand', 1)).at(0);
      const h = hugOf(a, b, { frame, kneel: 'auto' }, [A.at[2], B.at[2]], 1, upright);
      return facingSpots(A, B, h.d, h.aside);
    }
    case 'shoulder':
    case 'arm_around':
      return laidSpots(what, a, b, A, B, frame).spots;
    default:
      return handSpots(what, a, b, A, B, frame).spots;
  }
}

// ------------------------------------------------------------------ a hug

/** Who is this much smaller is hugged on the knees. */
const KNEELS = 0.76;

/** How two hug: who kneels, how far apart they stand and past one another, and what each does for `T` seconds. */
function hugOf(
  a: Figure,
  b: Figure,
  o: Pick<TogetherOptions, 'frame' | 'kneel'>,
  ground: readonly [number, number],
  T: number,
  under: (f: Figure) => BodyPose,
) {
  const tall = (f: Figure) => f.body.height * f.size(o.frame);
  const [small, big] = tall(a) <= tall(b) ? [a, b] : [b, a];
  const ratio = tall(small) / tall(big);
  const kneels = o.kneel === 'yes' || (o.kneel === 'auto' && ratio < KNEELS);
  const down = libraryClip('kneel')!;
  const low = kneels ? new Performance(big.body, down).at(down.seconds) : null;

  // how they stand in it, each leaning a little past the other
  const lean = (f: Figure) => (f === big && !kneels ? 7 + 26 * Math.max(0, 0.95 - ratio) : 5);
  const clipOf = (f: Figure, tilt: number, side: number): HumanClip => {
    const child = f === small && ratio < 0.86;
    // over the other's shoulder, or round under the arm
    const over = (x: number): ArmKey[] => [
      { t: 0, to: 'hang' },
      { t: OPEN, to: [0.62, 0.52, 0.2], elbow: 62, palm: [-0.6, 0.6, 0] },
      { t: SHUT, to: [0.02, 0.74, child ? 0.3 : 0.08], elbow: 74, palm: [-0.4, -0.9, 0] },
      { t: SHUT + T, to: [0.02, 0.74, child ? 0.3 : 0.08], elbow: 74, palm: [-0.4, -0.9, 0] },
      { t: SHUT + T + 0.45 + x, to: [0.45, 0.5, -0.1], elbow: 50, palm: [-0.7, 0.3, 0] },
      { t: SHUT + T + 1.05 + x, to: 'hang' },
    ];
    const under = (x: number): ArmKey[] => [
      { t: 0.06, to: 'hang' },
      { t: OPEN + 0.05, to: [0.66, 0.5, -0.3], elbow: 40, palm: [-0.6, 0.6, 0.1] },
      { t: SHUT, to: [0.06, 0.7, -0.35], elbow: 46, palm: [-0.4, -0.9, 0] },
      { t: SHUT + T, to: [0.06, 0.7, -0.35], elbow: 46, palm: [-0.4, -0.9, 0] },
      { t: SHUT + T + 0.45 + x, to: [0.45, 0.45, -0.45], elbow: 36, palm: [-0.7, 0.3, 0] },
      { t: SHUT + T + 1 + x, to: 'hang' },
    ];
    const l = lean(f);
    return {
      ...blank('hug', SHUT + T + 1.15),
      chest: [
        { t: 0, lean: 0, side: 0 },
        { t: OPEN, lean: -2, side: 0 },
        { t: SHUT, lean: l, side, over: 0.12, settle: 0.25 },
        { t: SHUT + 0.5 * T, lean: l + 1.5, side: side + 1.5 },
        { t: SHUT + T, lean: l, side },
        { t: SHUT + T + 0.7, lean: 0, side: 0 },
      ],
      head: [
        { t: 0, nod: 0, tilt: 0, turn: 0 },
        { t: OPEN, nod: f === big ? 10 : -8 },
        { t: SHUT + 0.1, nod: f === big ? 9 : 2, tilt, turn: 14 },
        { t: SHUT + T, nod: f === big ? 7 : 1, tilt: 0.85 * tilt, turn: 12 },
        { t: SHUT + T + 0.8, nod: 0, tilt: 0, turn: 0 },
      ],
      shoulders: [
        { t: OPEN - 0.1, up: 2 },
        { t: SHUT, up: 7 },
        { t: SHUT + T, up: 6 },
        { t: SHUT + T + 0.7, up: 0 },
      ],
      armR: child ? over(0.04) : f === big && ratio < 0.86 ? under(0) : over(0.04),
      armL: child ? over(0) : under(0),
      face: [
        { t: 0.1, expression: 'joy', amount: 0.45, in: 0.4 },
        { t: SHUT + 0.15, expression: 'content', amount: 0.9, in: 0.4, hold: Math.max(0.2, T - 0.5) },
        { t: SHUT + 0.3, blink: Math.min(1.6, 0.6 * T) },
      ],
    };
  };
  const posedIn = (f: Figure, tilt: number, side: number): Map<string, Mat4> => {
    const c = clipOf(f, tilt, side);
    const base: BodyPose = f === big && low ? low : under(f);
    return new Performance(f.body, c, { upper: true, base: () => base }).at(SHUT + 0.1).posed;
  };
  // past one another as little as the heads ask for
  let best = { d: Infinity, aside: 0, tilt: 0, side: 0, cost: Infinity };
  for (const [tilt, side] of [
    [6, 3],
    [11, 6],
    [15, 9],
  ]) {
    const body = (f: Figure, z: number) => ({ f, posed: posedIn(f, tilt, side), k: f.size(o.frame), z });
    const [A, B] = [body(a, ground[0]), body(b, ground[1])];
    const grid = (x: typeof A, bones: readonly string[]) => frontOf(x.f.body, x.posed, x.k, x.z, bones);
    const trunks = [grid(A, TRUNK), grid(B, TRUNK)];
    const all = [grid(A, [...TRUNK, 'head', 'neck']), grid(B, [...TRUNK, 'head', 'neck'])];
    for (let aside = 0.03; aside < 0.2 * tall(small); aside += 0.03) {
      const d = apartFor(all[0], all[1], aside);
      const near = apartFor(trunks[0], trunks[1], aside);
      const cost = 2.4 * (d - near) + d + 1.1 * aside + 0.004 * tilt;
      if (cost < best.cost) best = { d, aside, tilt, side, cost };
    }
  }
  // clothes give a little
  const d = best.d - 0.012 * tall(small);
  return {
    small,
    big,
    ratio,
    kneels,
    down,
    d,
    aside: best.aside,
    clip: (f: Figure) => clipOf(f, best.tilt, best.side),
  };
}

/** When the arms open in a hug, and when they are shut (s). */
const [OPEN, SHUT] = [0.5, 1.05];

function hug(doc: SceneDoc, a: Figure, b: Figure, o: TogetherOptions): TogetherResult {
  const fps = doc.getScene().fps;
  const tall = (f: Figure) => f.body.height * f.size(o.frame);
  const stays = o.until !== undefined ? Math.max(10, o.until - o.frame) : Math.round(2.2 * fps);
  const T = seconds(stays, fps);
  const [P, Q] = [standing(a, o.frame), standing(b, o.frame)];
  const h = hugOf(a, b, o, [P.at[2], Q.at[2]], T, (f) => f.under.at(o.frame));
  const { small, big, ratio, kneels, down } = h;
  const came = arrange(doc, a, b, facingSpots(P, Q, h.d, h.aside), o);
  let start = came.frame;
  if (kneels) {
    // down while the other one comes
    const n = Math.round((down.seconds * fps) / 1.25);
    const free = big === b ? Math.max(o.frame, start - Math.round(0.55 * n)) : start;
    const k = applyClip(doc, big.meta.id, down, { frame: free, speed: 1.25, layer: 'full' });
    start = Math.max(start, k.frames[1] - Math.round(0.3 * fps));
  }
  // the arms open on the last steps
  const f0 = Math.max(o.frame, start - (came.moved > 0.06 || kneels ? Math.round(0.5 * fps) : 0));
  for (const f of [a, b]) applyClip(doc, f.meta.id, h.clip(f), { frame: f0, layer: 'upper', blend_in: 3 });
  const [t0, t1] = [f0 + Math.round(SHUT * fps), f0 + Math.round((SHUT + T) * fps)];
  // each to the back the other one has now
  const [A, B] = [reacher(doc, a.meta.id), reacher(doc, b.meta.id)];
  const mid = Math.round((t0 + t1) / 2);
  const round = (f: Figure, other: Figure): HandContact[] => {
    const child = f.meta.id === small.meta.id && ratio < 0.86;
    const grown = f.meta.id === big.meta.id && ratio < 0.86;
    return (['L', 'R'] as const).map((S) => {
      const high = child || (S === 'R' && !grown);
      // over the shoulders of who kneels to the back of the neck, else to the back
      const z = child ? (kneels ? 0.86 : 0.5) : high ? 0.78 : grown ? (S === 'R' ? 0.62 : 0.3) : 0.42;
      const spot = roundTo(f, other, S, z, mid);
      const pat = S === 'R' && f.meta.id === big.meta.id;
      return {
        hand: S,
        from: t0 + (S === 'R' ? 1 : 0),
        to: t1,
        how: 'palm',
        // (a hand that pats does not rest)
        ...(pat ? {} : { on: { object: other.meta.id, bone: spot.bone } }),
        elbow: high ? 72 : 44,
        goal: (frame) => {
          const g = spotAt(other, spot, frame);
          // two slow pats
          const u = ((frame - t0) / fps - 0.45) / 0.42;
          const off =
            pat && u > 0 && u < 2 && t1 - t0 > 1.5 * fps ? 0.022 * Math.sin(Math.PI * (u % 1)) ** 2 : 0;
          return { ...g, off: off * tall(f) };
        },
      };
    });
  };
  const touches = [round(A, B), round(B, A)];
  const reachIt = (f: Figure, contacts: HandContact[]) =>
    reachContacts(doc, f, {
      contacts,
      come: Math.round((SHUT - OPEN) * fps),
      go: Math.round(0.4 * fps),
      lean: 0,
      look: 0,
      shape: 'flat',
      label: 'hug',
    });
  const hands: [Figure, ReachResult][] = [
    [A, reachIt(A, touches[0])],
    [B, reachIt(B, touches[1])],
  ];
  let end = f0 + Math.round((SHUT + T + 1.15) * fps);
  if (kneels) {
    const r = applyClip(doc, big.meta.id, libraryClip('rise')!, { frame: end - Math.round(0.35 * fps) });
    end = r.frames[1];
  }
  return result(doc, a, b, o, {
    frames: [o.frame, end],
    touch: [t0, t1],
    moved: came.moved,
    hands,
    rests: [
      [A, touches[0]],
      [B, touches[1]],
    ],
    ...(kneels ? { kneels: big.meta.name } : {}),
  });
}

/**
 * The place on somebody's back a hand gets to from in front: at its middle if the arm is long enough, else as
 * far round the side as it is. `z`: height between hips (0) and shoulders (1).
 */
function roundTo(f: Figure, other: Figure, S: Side, z: number, frame: number) {
  const b = other.body;
  const T = b.joint('upper_arm.L')[2] - b.hipZ;
  const h = b.hipZ + z * T;
  const g = girthAt(b.girth, h);
  const bone = h > b.joint('chest')[2] ? 'chest' : 'spine';
  // this one's right is the other's left
  const s = -sideSign(S);
  const arm = (f.body.armLen + 0.45 * f.body.handLen) * f.size(frame);
  const root = shoulderAt(f, S, frame);
  let spot = { bone, point: [0, g.back, h] as Vec3, normal: [0, 1, 0] as Vec3 };
  for (let a = 8; a <= 118; a += 5) {
    const [x, y] = [Math.sin(a * DEG), Math.cos(a * DEG)];
    const point: Vec3 = [s * x * g.half, y * (y > 0 ? g.back : g.front), h];
    const normal = normalize3([(s * x) / Math.max(0.01, g.half), y / Math.max(0.01, g.back), 0]);
    spot = { bone, point, normal };
    // round the side the way is longer than through the body
    const straight = length3(vsub(spotAt(other, spot, frame).point, root));
    if (straight + 0.12 * y * arm < 0.93 * arm) break;
  }
  return spot;
}

// ------------------------------------------------------------------ hand to hand

type HandToHand = 'hand_in_hand' | 'handshake' | 'high_five';

function handSpots(
  what: HandToHand,
  a: Figure,
  b: Figure,
  A: Standing,
  B: Standing,
  frame: number,
): { spots: Spots; sides: [Side, Side] } {
  const wide = wideOf(a, frame) + wideOf(b, frame);
  const [p, q] = [armOf(a, frame), armOf(b, frame)];
  if (what === 'hand_in_hand') {
    // beside the other one, on the side they come from
    const turn = B.yaw;
    const left = leftOf(turn);
    const s = dot3(between(A, B), left) >= 0 ? 1 : -1;
    const at = vadd(B.at, vscale(left, s * (wide + 0.3 * Math.min(p, q))));
    return { spots: { at, facing: turn, turn }, sides: s > 0 ? ['R', 'L'] : ['L', 'R'] };
  }
  const d = what === 'high_five' ? 0.8 * (p + q) : 0.66 * (p + q) + 0.1;
  // the right hands before one another
  return { spots: facingSpots(A, B, d, 0.5 * wide), sides: ['R', 'R'] };
}

function handToHand(doc: SceneDoc, a: Figure, b: Figure, o: TogetherOptions): TogetherResult {
  const fps = doc.getScene().fps;
  const what = o.what as HandToHand;
  const arm = (f: Figure) => armOf(f, o.frame);
  const { spots, sides } = handSpots(what, a, b, standing(a, o.frame), standing(b, o.frame), o.frame);
  const came = arrange(doc, a, b, spots, o);
  const [A, B] = [reacher(doc, a.meta.id), reacher(doc, b.meta.id)];
  const come = Math.round((what === 'high_five' ? 0.55 : 0.6) * fps);
  const t0 = came.frame + come;
  const stay = what === 'high_five' ? 2 : what === 'handshake' ? Math.round(1.1 * fps) : 3 * fps;
  const t1 = Math.max(t0 + 1, what === 'high_five' ? t0 + 2 : (o.until ?? t0 + stay));
  /** Where the hands meet, and the way from the first to the second. */
  const meets = (frame: number): { at: Vec3; way: Vec3 } => {
    const [p, q] = [shoulderAt(A, sides[0], frame), shoulderAt(B, sides[1], frame)];
    const d = vsub(q, p);
    const w = length3(flat(d)) > 1e-3 ? normalize3(flat(d)) : ([1, 0, 0] as Vec3);
    // nearer to the shorter arm
    const share = arm(A) / (arm(A) + arm(B));
    const at = vadd(p, vscale(d, share));
    if (what === 'hand_in_hand') {
      // the lower shoulder holds its arm bent, the higher one lets it hang
      const [h1, h2] = [p[2] - 0.94 * arm(A), q[2] - 0.94 * arm(B)];
      at[2] = Math.min(Math.max(h1, h2), Math.min(p[2], q[2]) - 0.12 * Math.min(arm(A), arm(B)));
      // and before the body as far as the arm that is bent needs room
      const [root, long] = p[2] < q[2] ? [p, arm(A)] : [q, arm(B)];
      const near = length3(vsub(at, root));
      const out = Math.sqrt(Math.max(0, (0.86 * long) ** 2 - near * near));
      return {
        at: vadd(at, vscale(ahead(A.yaw(frame) / DEG), Math.min(0.55 * long, Math.max(0.03, out)))),
        way: w,
      };
    }
    if (what === 'handshake') {
      const pump = 0.028 * Math.sin((2 * Math.PI * 2 * (frame - t0)) / Math.max(1, t1 - t0));
      at[2] =
        Math.min(p[2], q[2]) - 0.42 * Math.min(arm(A), arm(B)) + (frame >= t0 && frame <= t1 ? pump : 0);
    } else at[2] = Math.min(p[2] + 0.62 * arm(A), q[2] + 0.62 * arm(B));
    return { at, way: w };
  };
  const goalOf =
    (S: Side, f: Figure, s: 1 | -1) =>
    (frame: number): HandGoal => {
      const m = meets(frame);
      if (what === 'high_five') return { point: m.at, normal: vscale(m.way, -s), fingers: [0, 0, 1] };
      if (what === 'hand_in_hand') {
        // the back of the taller one's hand to the front, the other one's palm in it
        const front = vscale(ahead(f.yaw(frame) / DEG), (arm(A) >= arm(B) ? 1 : -1) * s);
        return {
          point: m.at,
          normal: normalize3(vadd(front, vscale(m.way, -0.35 * s))),
          fingers: [0, 0, -1],
        };
      }
      // palms to the left, one against the other
      const left = leftOf(f.yaw(frame) / DEG);
      return { point: m.at, normal: vscale(left, S === 'R' ? -1 : 1) };
    };
  const contact = (f: Figure, S: Side, s: 1 | -1): HandContact => ({
    hand: S,
    from: t0,
    to: t1,
    how: 'palm',
    touch: what === 'high_five' ? 0.6 : 0.55,
    elbow: what === 'high_five' ? 40 : what === 'hand_in_hand' ? 24 : 26,
    goal: goalOf(S, f, s),
  });
  const reachIt = (f: Figure, S: Side, s: 1 | -1) =>
    plainReach(doc, f, [contact(f, S, s)], {
      come,
      go: Math.round(0.55 * fps),
      lean: what === 'hand_in_hand' ? 0.35 : 0.6,
      look: 0,
      shape: what === 'high_five' ? 'open' : 'soft',
      label: what,
    });
  const [ra, rb] = [reachIt(A, sides[0], 1), reachIt(B, sides[1], -1)];
  // they look at one another
  const looks = what === 'hand_in_hand' ? 0.9 : seconds(t1 - t0, fps) + 0.3;
  for (const [f, other] of [
    [a, b],
    [b, a],
  ]) {
    const now = reacher(doc, f.meta.id);
    const T = seconds(come, fps) + looks + 0.7;
    const c: HumanClip = {
      ...blank('look', T),
      life: 0,
      head: headTo(now, came.frame, eyesOf(other, came.frame), {
        t0: seconds(come, fps) * 0.7,
        t1: seconds(come, fps) + looks,
        end: T,
      }),
      face: [{ t: 0.2, expression: what === 'high_five' ? 'joy' : 'content', amount: 0.75, in: 0.3 }],
    };
    applyClip(doc, f.meta.id, c, { frame: came.frame, layer: 'upper' });
  }
  return result(doc, a, b, o, {
    frames: [o.frame, Math.max(ra.frames[1], rb.frames[1])],
    touch: [t0, t1],
    moved: came.moved,
    hands: [
      [a, ra],
      [b, rb],
    ],
    // the second one's hand goes along with the first one's
    rests: [[b, [{ ...contact(B, sides[1], -1), on: { object: a.meta.id, bone: `hand.${sides[0]}` } }]]],
  });
}

// ------------------------------------------------------------------ a hand laid on somebody

/** `s`: on which side of the second the first stands, 1 on the left. */
function laidSpots(
  what: 'shoulder' | 'arm_around',
  a: Figure,
  b: Figure,
  A: Standing,
  B: Standing,
  frame: number,
): { spots: Spots; s: 1 | -1 } {
  const way = between(A, B);
  const turn = B.yaw;
  const left = leftOf(turn);
  const s = dot3(way, left) >= 0 ? 1 : -1;
  const [p, q] = [armOf(a, frame), armOf(b, frame)];
  if (what === 'arm_around') {
    const d = wideOf(a, frame) + wideOf(b, frame) + 0.09 * Math.min(p, q);
    // half a step behind: the arm goes round the back
    const back = girthAt(b.body.girth, b.body.joint('upper_arm.L')[2] - 0.05 * b.body.height).back;
    const behind = 0.8 * back * b.size(frame);
    const at = vadd(B.at, vadd(vscale(left, s * d), vscale(ahead(turn), -behind)));
    return { spots: { at, facing: turn, turn }, s };
  }
  // half before, half beside
  const beside = Math.abs(dot3(way, left)) > 0.4;
  const dir = beside ? way : normalize3(vadd(vscale(way, 0.8), vscale(left, 0.45 * s)));
  const rise =
    b.body.joint('upper_arm.L')[2] * b.size(frame) - a.body.joint('upper_arm.L')[2] * a.size(frame);
  const d = Math.sqrt(Math.max(0.1, (0.86 * p) ** 2 - rise * rise)) + 0.55 * wideOf(b, frame);
  return { spots: { at: vadd(B.at, vscale(dir, d)), facing: facingOf(vscale(dir, -1)), turn }, s };
}

function laysHand(doc: SceneDoc, a: Figure, b: Figure, o: TogetherOptions): TogetherResult {
  const fps = doc.getScene().fps;
  const what = o.what as 'shoulder' | 'arm_around';
  const beside = what === 'arm_around';
  const { spots, s } = laidSpots(what, a, b, standing(a, o.frame), standing(b, o.frame), o.frame);
  const came = arrange(doc, a, b, spots, o);
  const [A, B] = [reacher(doc, a.meta.id), reacher(doc, b.meta.id)];
  const come = Math.round(0.65 * fps);
  const t0 = came.frame + come;
  const t1 = o.until !== undefined ? Math.max(t0 + 2, o.until) : t0 + Math.round(2 * fps);
  // the hand next to them, on the near shoulder or round their back on the far one
  const local = transformPoint3(invert4(A.world(t0)), place(B, t0));
  const hand: Side = beside ? (s > 0 ? 'R' : 'L') : local[0] > 0.12 * a.body.height ? 'L' : 'R';
  const near: Side = s > 0 ? 'L' : 'R';
  const spot = beside ? roundShoulder(B.body, near === 'L' ? 'R' : 'L') : bodySpot(B.body, 'shoulder', near);
  const contact: HandContact = {
    hand,
    from: t0,
    to: t1,
    how: 'palm',
    on: { object: b.meta.id, bone: spot.bone },
    ...(beside ? { elbow: 75, back: 1.6 } : { elbow: 40 }),
    goal: (frame) => spotAt(B, spot, frame),
  };
  const r = plainReach(doc, A, [contact], {
    come,
    go: Math.round(0.6 * fps),
    lean: beside ? 0 : 0.5,
    look: beside ? 0 : 0.8,
    shape: 'soft',
    label: o.what,
  });
  // who is touched looks up to them
  const looks = Math.min(1.6, seconds(t1 - t0, fps));
  for (const f of beside ? [b, a] : [b]) {
    const now = reacher(doc, f.meta.id);
    const other = f === b ? a : b;
    const T = looks + 1.1;
    applyClip(
      doc,
      f.meta.id,
      {
        ...blank('look', T),
        life: 0,
        head: headTo(now, t0 - 4, eyesOf(other, t0 - 4), { t0: 0.45, t1: 0.45 + looks, end: T, share: 0.8 }),
        face: [{ t: 0.4, expression: 'content', amount: 0.8, in: 0.4 }],
      },
      { frame: t0 - 4, layer: 'upper' },
    );
  }
  return result(doc, a, b, o, {
    frames: [o.frame, r.frames[1]],
    touch: [t0, t1],
    moved: came.moved,
    hands: [[a, r]],
    rests: [[a, [contact]]],
  });
}

/** The outside of a far shoulder, for an arm that comes from behind. */
function roundShoulder(b: ActBody, S: Side) {
  const p = bodySpot(b, 'upper_arm', S);
  const sh = b.joint(`upper_arm.${S}`);
  const s = sideSign(S);
  return {
    bone: 'chest',
    point: [p.point[0], sh[1] + 0.012 * b.height, sh[2] - 0.03 * b.height] as Vec3,
    normal: normalize3([s, 0.35, 0.25]),
  };
}

// ------------------------------------------------------------------ a thing from hand to hand

function give(doc: SceneDoc, a: Figure, b: Figure, o: TogetherOptions): TogetherResult {
  const fps = doc.getScene().fps;
  if (!o.object) throw new OperatorError("Say what is given: 'object'", 'INVALID_PARAMS');
  const thing = doc.getObject(o.object) ?? doc.resolveObject(o.object);
  if (!thing) throw new OperatorError(`There is no object '${o.object}'`, 'NOT_FOUND');
  const spans = () => attachSpans(doc, thing.id, HOLD_PREFIX);
  const has = (frame: number) => spans().find((s) => s.grab <= frame && s.release > frame);
  const warnings: string[] = [];
  let mine = has(o.frame);
  if (mine && mine.constraint.target !== a.meta.id)
    throw new OperatorError(
      `'${thing.name}' is in the hand of somebody else at frame ${o.frame}: name who has it first`,
      'INVALID_PARAMS',
    );
  if (!mine) {
    const h = holdObject(doc, a.meta.id, thing.id, { hand: 'right', frame: o.frame });
    if (h.distance_m > 0.6)
      warnings.push(
        `${a.meta.name} did not have '${thing.name}' yet, which was ${h.distance_m.toFixed(1)} m away: have them take it first (action.apply pick_up, desk.actor_hold)`,
      );
    mine = has(o.frame);
  }
  const giver: Side = mine?.constraint.subtarget?.endsWith('.L') ? 'L' : 'R';
  const arm = (f: Figure) => f.body.armLen * f.size(o.frame);
  const box = new DeskScene(doc, { physics: false }).bounds(thing.id, o.frame);
  const size = box.min.every(Number.isFinite)
    ? box.min.map((v, i) => (box.max[i] - v) / 2)
    : [0.03, 0.03, 0.03];
  const half = Math.min(size[0], size[1]);

  const way = between(standing(a, o.frame), standing(b, o.frame));
  const turn = facingOf(way);
  const spots: Spots = {
    at: vadd(place(b, o.frame), vscale(way, 0.64 * (arm(a) + arm(b)) + 2 * half + 0.06)),
    facing: facingOf(vscale(way, -1)),
    turn,
  };
  const came = arrange(doc, a, b, spots, o);
  const come = Math.round(0.65 * fps);
  const t0 = came.frame + come;
  // the other hand comes when the thing is there; both have it for a moment
  const t1 = t0 + Math.round(0.45 * fps);
  const t2 = t1 + Math.round(0.28 * fps);
  let [A, B] = [reacher(doc, a.meta.id), reacher(doc, b.meta.id)];
  const taker: Side = 'R';
  const [p, q] = [shoulderAt(A, giver, t0), shoulderAt(B, taker, t0)];
  const meet = vadd(p, vscale(vsub(q, p), arm(A) / (arm(A) + arm(B))));
  // before the chest of who is smaller, higher when the other one is much taller
  const short = Math.min(arm(A), arm(B));
  meet[2] = Math.min(p[2], q[2]) - 0.34 * short + Math.min(0.55 * short, 0.8 * Math.abs(p[2] - q[2]));
  const ra = plainReach(
    doc,
    A,
    [
      {
        hand: giver,
        from: t0,
        to: t2,
        how: 'palm',
        elbow: 22,
        goal: () => ({ point: vadd(meet, [0, 0, -0.6 * size[2]]), normal: [0, 0, -1] }),
      },
    ],
    { come, lean: 0.7, look: 0, shape: 'soft', label: 'give' },
  );
  // who takes it has it from t1 on, in the hand that comes to its side
  const at = new FrameState(doc, t1).world(thing.id);
  const seen = new DeskScene(doc, { physics: false }).bounds(thing.id, t1);
  const middle = seen.min.every(Number.isFinite)
    ? (seen.min.map((v, i) => (v + seen.max[i]) / 2) as Vec3)
    : at
      ? ([at[12], at[13], at[14]] as Vec3)
      : meet;
  const takes = (f: Figure): HandContact => {
    const right = vscale(leftOf(f.yaw(t1) / DEG), taker === 'R' ? -1 : 1);
    return {
      hand: taker,
      from: t1,
      to: t2,
      how: 'palm',
      elbow: 24,
      goal: () => ({ point: vadd(middle, vscale(right, 0.9 * half)), normal: right }),
    };
  };
  holdObject(doc, b.meta.id, thing.id, { hand: 'right', frame: t1 + 1 });
  B = reacher(doc, b.meta.id);
  const rb = plainReach(doc, B, [takes(B)], { come, lean: 0.7, look: 0, shape: 'soft', label: 'take' });
  // again with the hand where it is now
  holdObject(doc, b.meta.id, thing.id, {
    hand: 'right',
    frame: t1 + 1,
    free: [[rb.frames[0], rb.frames[1]]],
  });
  // the hold that ends does not take the arm back
  freeHeldArm(doc, a.meta.id, giver, ra.frames[0], ra.frames[1]);
  A = reacher(doc, a.meta.id);
  for (const [f, other] of [
    [A, b],
    [reacher(doc, b.meta.id), a],
  ]) {
    const T = seconds(t2 - came.frame, fps) + 0.9;
    // to the thing, then to the face
    const eye = eyesOf(other, t0);
    const low = headTo(f, came.frame, meet, { t0: 0.35, t1: seconds(t1 - came.frame, fps), end: T })!;
    const up = headTo(f, came.frame, eye, { t0: 0.35, t1: 0.4, end: T })!;
    applyClip(
      doc,
      f.meta.id,
      {
        ...blank('look', T),
        life: 0,
        head: [
          ...low.slice(0, 3),
          { ...up[1], t: seconds(t2 - came.frame, fps) + 0.15 },
          { ...up[1], t: T - 0.35 },
          up[3],
        ],
        face: [{ t: seconds(t1 - came.frame, fps), expression: 'joy', amount: 0.45, in: 0.3 }],
      },
      { frame: came.frame, layer: 'upper' },
    );
  }
  return result(doc, a, b, o, {
    frames: [o.frame, Math.max(ra.frames[1], rb.frames[1])],
    touch: [t0, t2],
    moved: came.moved,
    hands: [
      [a, ra],
      [b, rb],
    ],
    warnings,
  });
}
