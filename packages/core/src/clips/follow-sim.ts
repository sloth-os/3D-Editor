import type { Mat4, Vec3 } from '../math/types';
import { eulerFromRotation, invert4, multiply4 } from '../math/mat4';
import { cross3, dot3, length3, normalize3, transformDirection3, transformPoint3 } from '../math/vec3';
import type { ArmatureData, NlaTrackData, ObjectData } from '../doc/types';
import type { SceneDoc } from '../doc/scene-doc';
import { FrameState } from '../eval/frame-state';
import { readBy } from '../eval/reads';
import { airOf, sceneAir } from '../fx/fields';
import { nearestEuler } from '../anim/nla';
import { isHumanoidKind, blueprintOf } from '../desk/characters/kinds';
import { restMatrices, partSurfaces, requireActor, vadd, vscale, vsub } from '../desk/characters/rig';
import { DESK_PROPS } from '../desk/props';
import type { FollowChain } from './follow';

/*
 * The springs of what hangs on figures: every bone of a chain has one at its tip that pulls it to where the pose
 * has it. The movement is read first, all frames of it, then each figure is solved by itself, so that a frame
 * where somebody jumps to another place is known beforehand: there the chains begin anew, settled in the
 * movement that follows. Chains bump into the body, into the ground under it, into the seat and into whoever
 * stands close.
 */

/** The wind: one for all frames (m/s, world), or that of a scene at a point (`still`: what no gust changes). */
export type FollowWind = Readonly<Vec3> | FollowAir;

export interface FollowAir {
  /** Blows everywhere, without the fields of the scene (m/s, world). */
  base: Readonly<Vec3>;
  /** Share of gusts in `base`, 0 … 1. */
  gusts: number;
  /** FIELDS: the wind objects of the scene blow; NEAR: only those that end somewhere, as a fan does; NONE. */
  fields: 'FIELDS' | 'NEAR' | 'NONE';
}

export interface FollowOptions {
  from: number;
  to: number;
  /** Share of gravity that pulls at what the pose tilts away from its rest: 0 … 1. */
  gravity: number;
  wind: FollowWind;
  /** Most a bone turns away from its pose, radians. */
  limit: number;
  collide: boolean;
  /** The frames before `from` are of something else: the chains begin settled. Else a second of them counts. */
  settled?: boolean;
}

/** A figure with what swings on it; one without chains only stands in the way of others. */
export interface FollowFigure {
  object: ObjectData;
  arm: ArmatureData;
  chains: readonly FollowChain[];
}

/** How far a chain went from its pose. */
export interface ChainSwing {
  name: string;
  /** Most degrees one of its bones left the pose. */
  degrees: number;
  /** Most metres its tip was away from where the pose has it, and the frame. */
  metres: number;
  frame: number;
}

export interface FollowMotion {
  /** Local rotations by bone, one for each frame of the range. */
  rot: Map<string, Vec3[]>;
  /** Widest swing, radians. */
  swing: number;
  chains: ChainSwing[];
  bumps: number;
  /** The frames at which the chains began anew within the range. */
  began: number[];
  /** In how many frames of the range the figure is there. */
  seen: number;
}

/** Steps a second the springs are solved in. */
const RATE = 72;
const GRAVITY = 9.81;
/** Share of the damping that is drag of the air; the rest is inside what swings and holds back nothing. */
const AIR = 0.4;
/** At this speed of the wind (m/s) it pushes what hangs as hard as gravity pulls it. */
const LEVEL = 9;
/** No longer than this (m/s) is a wind felt as stronger. */
const MOST_WIND = 30;
/** Seconds the chains have for settling before the first frame. */
const SETTLE_S = 1;
/** So much farther than in the frames beside it (and by so many metres) somebody goes who jumps to another place. */
const JUMP_TIMES = 4;
const JUMP_M = 0.3;
/** Who turns by more than this between two frames does not turn but is another way round now (radians). */
const JUMP_TURN = 1.2;
/** Chests of two people closer than this: their chains bump into the other one too (shares of the height). */
const CLOSE = 0.45;
/** Chains lie so far over the ground (m). */
const OVER = 0.01;

/** Wind comes in gusts that run along a chain: its strength at a second, for the i-th bone. */
const gust = (t: number, i: number): number =>
  1 + 0.35 * Math.sin(2.3 * t - 0.6 * i) + 0.3 * Math.sin(5.9 * t - 0.9 * i + 1.7);

/** A damped spring after `t` seconds, exactly: s stiffness (1/s²), d damping (1/s), goal at rest. */
export function springStep(
  x: number,
  v: number,
  goal: number,
  s: number,
  d: number,
  t: number,
): [number, number] {
  const k = springOver(s, d, t);
  const j = x - goal;
  return [goal + k[0] * j + k[1] * v, k[2] * j + k[3] * v];
}

/** What a spring makes of its place from the goal and its speed in `t` seconds: [x→x, v→x, x→v, v→v]. */
function springOver(s: number, d: number, t: number): [number, number, number, number] {
  const y = d / 2;
  const w2 = s - y * y;
  const e = Math.exp(-y * t);
  if (Math.abs(w2) < 1e-6 * s) return [e * (1 + y * t), e * t, -e * y * y * t, e * (1 - y * t)];
  // swinging, or two decays, a slow and a fast one
  const w = Math.sqrt(Math.abs(w2));
  const [c, q] =
    w2 > 0
      ? [e * Math.cos(w * t), (e * Math.sin(w * t)) / w]
      : [
          (Math.exp((w - y) * t) + Math.exp((-w - y) * t)) / 2,
          (Math.exp((w - y) * t) - Math.exp((-w - y) * t)) / (2 * w),
        ];
  return [c + y * q, q, -s * q, c - y * q];
}

/** Rotation that turns direction a onto b, applied to v. */
function turnOnto(a: Readonly<Vec3>, b: Readonly<Vec3>, x: Readonly<Vec3>): Vec3 {
  const axis = cross3(a, b);
  const c = dot3(a, b);
  if (c < -0.999999) return [-x[0], -x[1], -x[2]];
  // Rodrigues with sin and cos taken from the vectors themselves
  const k = 1 / (1 + c);
  return vadd(vadd(vscale(x, c), cross3(axis, x)), vscale(axis, dot3(axis, x) * k));
}

// ------------------------------------------------------------------ bodies

export interface BodyCapsule {
  bone: string;
  a: Vec3;
  b: Vec3;
  r: number;
  /** How much narrower it is than deep (below 1: wider), along the X axis of its bone. */
  k: number;
}

/** What of a figure's body chains bump into, in the frames of its bones. */
export interface FigureBody {
  /** A capsule for each thick bone. */
  caps: BodyCapsule[];
  /** By the bones of feet and hips: the outermost points of what is on them, which tell where the ground is. */
  low: Map<string, Vec3[]>;
  /** How tall it is as built (m). */
  height: number;
  /** The thighs of somebody who can sit. */
  thighs: string[];
}

const NO_BODY: FigureBody = { caps: [], low: new Map(), height: 1, thighs: [] };
export const TRUNK_BONES = /^(?:hips|spine|chest|upper_chest)/;
const FINE = /^(?:hand|thumb|index|middle|ring|pinky|finger|toe|foot)/;

/** So much thicker than the body are the clothes on a trunk. */
export const CLOTHES_OVER = 1.3;

/** The middle of some values and how far they go to both sides of it, but for the outermost few. */
function spread(values: number[]): { middle: number; r: number } {
  const v = values.sort((x, y) => x - y);
  const a = v[Math.floor((v.length - 1) * 0.03)];
  const b = v[Math.ceil((v.length - 1) * 0.97)];
  return { middle: (a + b) / 2, r: (b - a) / 2 };
}

export function figureBody(
  doc: SceneDoc,
  o: ObjectData,
  arm: ArmatureData,
  skip: ReadonlySet<string>,
): FigureBody {
  if (o.custom_props?.[DESK_PROPS.role] !== 'actor') return NO_BODY;
  const rest = restMatrices(arm.bones);
  const meta = requireActor(doc, o.id);
  const points = new Map<string, number[]>();
  for (const s of partSurfaces(blueprintOf(meta)))
    points.set(s.bone, [...(points.get(s.bone) ?? []), ...s.pos]);
  const caps: BodyCapsule[] = [];
  const low = new Map<string, Vec3[]>();
  let [bottom, top] = [Infinity, -Infinity];
  for (const p of points.values())
    for (let i = 2; i < p.length; i += 3) {
      bottom = Math.min(bottom, p[i]);
      top = Math.max(top, p[i]);
    }
  const height = top > bottom ? top - bottom : 1;
  for (const [bone, p] of points) {
    const m = rest.get(bone);
    if (!m || skip.has(bone) || p.length < 3) continue;
    const inv = invert4(m.matrix);
    const q: Vec3[] = [];
    let least = Infinity;
    for (let i = 0; i + 2 < p.length; i += 3) {
      q.push(transformPoint3(inv, [p[i], p[i + 1], p[i + 2]]));
      least = Math.min(least, p[i + 2]);
    }
    if (least < bottom + 0.12 * height || bone === 'hips') {
      const ends = [0, 1, 2].flatMap((k) => [
        q.reduce((a, b) => (b[k] < a[k] ? b : a)),
        q.reduce((a, b) => (b[k] > a[k] ? b : a)),
      ]);
      low.set(bone, ends);
    }
    if (FINE.test(bone)) continue;
    const lo = Math.min(...q.map((v) => v[1]));
    const hi = Math.max(...q.map((v) => v[1]));
    if (TRUNK_BONES.test(bone)) {
      // a trunk is wider than deep, and what hangs beside it lies on the clothes: they never come closer than drawn
      const x = spread(q.map((v) => v[0]));
      const z = spread(q.map((v) => v[2]));
      const r = z.r * CLOTHES_OVER;
      // (the pieces of a trunk reach into each other: between two round ends there would be a gap)
      const end = Math.min(0.3 * r, (hi - lo) / 2);
      const at = (y: number): Vec3 => [x.middle, y, z.middle];
      caps.push({ bone, a: at(lo + end), b: at(hi - end), r, k: Math.min(1, z.r / Math.max(1e-6, x.r)) });
      continue;
    }
    const d = q.map((v) => Math.hypot(v[0], v[2])).sort((x, y) => x - y);
    const r = d[Math.floor(d.length * 0.6)];
    caps.push({
      bone,
      a: [0, Math.min(lo + r, (lo + hi) / 2), 0],
      b: [0, Math.max(hi - r, (lo + hi) / 2), 0],
      r,
      k: 1,
    });
  }
  // what both an arm and the trunk push against stays out of the trunk
  caps.sort((x, y) => Number(TRUNK_BONES.test(x.bone)) - Number(TRUNK_BONES.test(y.bone)));
  const thighs = isHumanoidKind(meta.kind) ? ['thigh.L', 'thigh.R'].filter((b) => rest.has(b)) : [];
  return { caps, low, height, thighs };
}

// ------------------------------------------------------------------ the movement, read beforehand

const DOWN: Vec3 = [0, 0, -1];

/** A capsule where a pose has it, in the world. */
export interface PlacedCapsule {
  bone: string;
  a: Vec3;
  b: Vec3;
  r: number;
  k: number;
  /** The X axis of its bone. */
  side: Vec3;
}

export function placeCapsule(c: BodyCapsule, m: Readonly<Mat4>, size: number): PlacedCapsule {
  const side = c.k < 1 ? normalize3([m[0], m[1], m[2]]) : DOWN;
  return {
    bone: c.bone,
    a: transformPoint3(m, c.a),
    b: transformPoint3(m, c.b),
    r: c.r * size,
    k: c.k,
    side,
  };
}

/** One figure at one frame. */
interface Posed {
  /** Of the chains' bones: the root's matrix in the world, the others' from the bone before them, as posed. */
  link: Mat4[];
  /** The world matrices of what the chains hang on. */
  over: Mat4[];
  /** The capsules of its body: both ends and the radius, in the world. */
  caps: PlacedCapsule[];
  /** How high the ground is under it, and the seat it sits on with the middle of it and how far it reaches. */
  floor: number;
  seat: { z: number; x: number; y: number; r: number } | null;
  /** Where its chest is, for how it goes. */
  at: Vec3;
  /** An axis of that, for how it turns. */
  ahead: Vec3;
  size: number;
  wind: Vec3;
}

interface Solver {
  figure: FollowFigure;
  body: FigureBody;
  /** The chains' bones, each after what it hangs on. */
  bones: { name: string; chain: number; i: number; length: number; down: Vec3; set: Mat4; parent: string }[];
  /** Places among `bones` by name. */
  place: Map<string, number>;
  /** The bone that tells where the figure is: its chest, else what its first chain hangs on. */
  anchor: string;
  frames: (Posed | null)[];
}

/** Tracks of a figure without those that hold what this made before. */
export type PlainTracks = (o: ObjectData) => readonly NlaTrackData[] | null;

function read(fs: FrameState, s: Solver, wind: (p: Readonly<Vec3>) => Vec3): Posed | null {
  const id = s.figure.object.id;
  const world = fs.world(id);
  if (!world) return null;
  const size = length3([world[0], world[1], world[2]]);
  // whoever is away is drawn at no size at all
  if (!(size > 1e-4)) return null;
  const pose = new Map<string, Mat4>();
  const of = (b: string): Mat4 => {
    let m = pose.get(b);
    if (!m) pose.set(b, (m = b ? (fs.boneMatrix(id, b)?.matrix ?? world) : world));
    return m;
  };
  const over = s.bones.map((b) => of(b.parent));
  const link = s.bones.map((b, k) => (b.i ? multiply4(invert4(over[k]), of(b.name)) : of(b.name)));
  const caps = s.body.caps.map((c) => placeCapsule(c, of(c.bone), size));
  let floor = -Infinity;
  for (const [bone, points] of s.body.low)
    for (const p of points) {
      const z = transformPoint3(of(bone), p)[2];
      floor = floor === -Infinity ? z : Math.min(floor, z);
    }
  let seat: Posed['seat'] = null;
  if (s.body.thighs.length === 2 && s.body.low.has('hips')) {
    const hips = of('hips');
    const level = s.body.thighs.every((b) => {
      const m = of(b);
      return Math.abs(m[6]) < 0.55 * length3([m[4], m[5], m[6]]);
    });
    const z = Math.min(...s.body.low.get('hips')!.map((p) => transformPoint3(hips, p)[2]));
    if (level && hips[6] > 0.5 * size && z > floor + 0.1 * s.body.height * size)
      seat = { z, x: hips[12], y: hips[13], r: 0.17 * s.body.height * size };
  }
  const root = of(s.anchor);
  const at: Vec3 = [root[12], root[13], root[14]];
  const ahead = normalize3([root[0] + root[8], root[1] + root[9], root[2] + root[10]]);
  return { link, over, caps, floor, seat, at, ahead, size, wind: wind(at) };
}

// ------------------------------------------------------------------ the springs

const mixMat = (a: Readonly<Mat4>, b: Readonly<Mat4>, u: number): Mat4 => {
  if (u <= 0) return a as Mat4;
  if (u >= 1) return b as Mat4;
  const out = new Array<number>(16) as unknown as Mat4;
  for (let i = 0; i < 16; i++) out[i] = a[i] + (b[i] - a[i]) * u;
  return out;
};
/** Where on a capsule's axis a place is closest to, as a share of it. */
const closest = (c: PlacedCapsule, x: number, y: number, z: number): number => {
  const [ax, ay, az] = c.a;
  const dx = c.b[0] - ax;
  const dy = c.b[1] - ay;
  const dz = c.b[2] - az;
  const t = ((x - ax) * dx + (y - ay) * dy + (z - az) * dz) / Math.max(1e-12, dx * dx + dy * dy + dz * dz);
  return t < 0 ? 0 : t > 1 ? 1 : t;
};
/** How far a place is from a capsule's axis; towards its wide sides less by as much as it is wider than deep. */
export const farFromCapsule = (c: PlacedCapsule, x: number, y: number, z: number): number => {
  const t = closest(c, x, y, z);
  const dx = x - mix(c.a[0], c.b[0], t);
  const dy = y - mix(c.a[1], c.b[1], t);
  const dz = z - mix(c.a[2], c.b[2], t);
  const far = dx * dx + dy * dy + dz * dz;
  if (c.k === 1) return Math.sqrt(far);
  const w = dx * c.side[0] + dy * c.side[1] + dz * c.side[2];
  return Math.sqrt(Math.max(0, far - w * w * (1 - c.k * c.k)));
};
/** How far a place at `off` from a capsule's axis has to go along `n` to come as far out as `r`. */
function outOf(c: PlacedCapsule, off: Readonly<Vec3>, n: Readonly<Vec3>, r: number): number {
  const q = 1 - c.k * c.k;
  const [ow, nw] = [dot3(off, c.side), dot3(n, c.side)];
  const a = 1 - nw * nw * q;
  const b = dot3(off, n) - ow * nw * q;
  const e = dot3(off, off) - ow * ow * q - r * r;
  return (-b + Math.sqrt(Math.max(0, b * b - a * e))) / a;
}
const mix = (a: number, b: number, u: number): number => a + (b - a) * u;
const mixVec = (a: Readonly<Vec3>, b: Readonly<Vec3>, u: number): Vec3 => [
  mix(a[0], b[0], u),
  mix(a[1], b[1], u),
  mix(a[2], b[2], u),
];
/** What is pressed against a body keeps so much of its speed at every step. */
const GRIP = 0.9;
/** Bones longer than this share of the body are kept out of it in their middle too. */
const LONG = 0.07;

class Springs {
  private readonly x: Vec3[] = [];
  private readonly v: Vec3[] = [];
  private readonly tip: Vec3[] = [];
  private fresh = true;
  bumps = 0;
  swing = 0;
  /** By chain: widest turn of a bone, and how far the last tip is from its pose. */
  readonly turned: number[];
  readonly away: number[];
  /** Matrices of the bones as they swing, in the world. */
  sim: Mat4[] = [];
  private readonly springs: {
    k: [number, number, number, number];
    s: number;
    d: number;
    limit: number;
  }[];

  constructor(
    private readonly s: Solver,
    private readonly opts: FollowOptions,
    private readonly dt: number,
  ) {
    this.springs = s.figure.chains.map((c) => {
      const k = (2 * Math.PI * c.stiffness) ** 2;
      const d = 2 * c.damping * Math.sqrt(k);
      return {
        k: springOver(k, d, dt),
        s: k,
        d,
        limit: Math.min(opts.limit, ((c.limit ?? 180) * Math.PI) / 180),
      };
    });
    this.turned = s.figure.chains.map(() => 0);
    this.away = s.figure.chains.map(() => 0);
  }

  /** Forgets what was: the next step begins where the pose has the chains. */
  reset(): void {
    this.fresh = true;
  }

  /** One step on, to a share `u` of the way from pose `a` to pose `b`; `shift` moves both. */
  step(a: Posed, b: Posed, u: number, time: number, near: readonly PlacedCapsule[], shift: Readonly<Vec3>) {
    const { bones, place, body } = this.s;
    const dt = this.dt;
    const caps = a.caps.map((c, i) => ({
      bone: c.bone,
      a: vadd(mixVec(c.a, b.caps[i].a, u), shift),
      b: vadd(mixVec(c.b, b.caps[i].b, u), shift),
      r: c.r,
      k: c.k,
      side: b.caps[i].side,
    }));
    const floor = mix(a.floor, b.floor, u) + shift[2] + OVER * a.size;
    const seat = a.seat && b.seat;
    const wind = mixVec(a.wind, b.wind, u);
    const speed = Math.min(MOST_WIND, length3(wind));
    const blow =
      speed > 0 ? vscale(wind, ((GRAVITY * speed) / LEVEL / LEVEL) * (speed / length3(wind))) : wind;
    const sim: Mat4[] = new Array<Mat4>(bones.length);
    /** The same bones as the pose has them. */
    const posed: Mat4[] = new Array<Mat4>(bones.length);
    this.turned.fill(0);
    this.away.fill(0);
    for (let n = 0; n < bones.length; n++) {
      const bone = bones[n];
      const spring = this.springs[bone.chain];
      const link = mixMat(a.link[n], b.link[n], u);
      let goal: Mat4;
      if (bone.i) {
        goal = multiply4(sim[place.get(bone.parent)!], link);
        posed[n] = multiply4(posed[place.get(bone.parent)!], link);
      } else {
        goal = [...link] as unknown as Mat4;
        goal[12] += shift[0];
        goal[13] += shift[1];
        goal[14] += shift[2];
        posed[n] = goal;
      }
      const head: Vec3 = [goal[12], goal[13], goal[14]];
      const tip = transformPoint3(goal, [0, bone.length, 0]);
      const out = vsub(tip, head);
      const L = length3(out);
      if (L < 1e-9) {
        sim[n] = goal;
        continue;
      }
      const aim = vscale(out, 1 / L);
      // gravity pulls by as much as the bone is turned from how it was built: at rest it hangs as drawn
      const drawn = transformDirection3(goal, bone.down);
      const k = length3(drawn) || 1;
      const g = (GRAVITY * this.opts.gravity) / spring.s;
      const pull: Vec3 = [(-g * drawn[0]) / k, (-g * drawn[1]) / k, g * (-1 - drawn[2] / k)];
      let x = tip;
      let v: Vec3 = [0, 0, 0];
      if (!this.fresh) {
        const was = this.tip[n];
        const hold = ((1 - AIR) * spring.d) / spring.s / dt;
        const w = gust(time, bone.i) / spring.s;
        const [xx, vx, xv, vv] = spring.k;
        const nx: Vec3 = [0, 0, 0];
        for (let i = 0; i < 3; i++) {
          const to = tip[i] + pull[i] + (tip[i] - was[i]) * hold + blow[i] * w;
          const j = this.x[n][i] - to;
          nx[i] = to + xx * j + vx * this.v[n][i];
          v[i] = xv * j + vv * this.v[n][i];
        }
        x = nx;
      }
      // the bone keeps its length; what pulls along it is lost
      let dir = vsub(x, head);
      dir = length3(dir) > 1e-9 ? normalize3(dir) : aim;
      const bend = (most: number): void => {
        const cos = Math.max(-1, Math.min(1, dot3(dir, aim)));
        if (Math.acos(cos) <= most) return;
        const side = normalize3(vsub(dir, vscale(aim, cos)));
        dir = vadd(vscale(aim, Math.cos(most)), vscale(side, Math.sin(most)));
        const way = vadd(vscale(aim, -Math.sin(most)), vscale(side, Math.cos(most)));
        const away = dot3(v, way);
        if (away > 0) v = vsub(v, vscale(way, away));
      };
      bend(spring.limit);
      const bump = (c: PlacedCapsule, part: number): void => {
        const qx = head[0] + dir[0] * L * part;
        const qy = head[1] + dir[1] * L * part;
        const qz = head[2] + dir[2] * L * part;
        const far = farFromCapsule(c, qx, qy, qz);
        if (far >= c.r || far <= 1e-9) return;
        const t = closest(c, qx, qy, qz);
        const c0 = mixVec(c.a, c.b, t);
        const off: Vec3 = [qx - c0[0], qy - c0[1], qz - c0[2]];
        // a chain that the pose has lying in the body stays as deep as it is
        const plain = transformPoint3(posed[n], [0, bone.length * part, 0]);
        const r = Math.min(c.r, 0.98 * farFromCapsule(c, plain[0], plain[1], plain[2]));
        if (far >= r) return;
        // out on the side it is drawn on: what is pressed against a chest does not slip round it
        const tp = closest(c, plain[0], plain[1], plain[2]);
        const n1 = normalize3(vsub(plain, mixVec(c.a, c.b, tp)));
        const to = vsub(vadd(vadd(c0, off), vscale(n1, outOf(c, off, n1, r))), head);
        dir = length3(to) > 1e-9 ? normalize3(to) : dir;
        bend(spring.limit);
        const into = dot3(v, n1);
        if (into < 0) v = vscale(vsub(v, vscale(n1, into)), GRIP);
        this.bumps++;
      };
      // the middle of a long bone first (a back is round), then its tip
      for (const part of L > LONG * body.height * a.size ? [0.5, 1] : [1]) {
        // (a bone keeps its length, so what is pushed out by one step may still be in by a little)
        for (let again = 0; again < 3; again++) {
          const before = this.bumps;
          for (const c of caps) bump(c, part);
          for (const c of near) bump(c, part);
          if (this.bumps === before) break;
        }
      }
      // on the ground, or on the seat: it lies there, however far that turns it
      let under = floor;
      if (seat) {
        const q = vadd(head, vscale(dir, L));
        const z = mix(seat.z, b.seat!.z, u) + shift[2] + OVER * a.size;
        const off = Math.hypot(q[0] - seat.x - shift[0], q[1] - seat.y - shift[1]);
        if (off < seat.r && head[2] > z - 0.02 * body.height) under = Math.max(under, z);
      }
      if (head[2] + dir[2] * L < under) {
        const z = Math.max(-1, Math.min(1, (under - head[2]) / L));
        const h = Math.hypot(dir[0], dir[1]);
        // straight down has no side to lie on: away from the body then, as the pose leans
        const [sx, sy] = h > 0.05 ? [dir[0] / h, dir[1] / h] : sideOf(aim, goal);
        const flat = Math.sqrt(Math.max(0, 1 - z * z));
        dir = [sx * flat, sy * flat, z];
        if (v[2] < 0) v = [v[0] * 0.8, v[1] * 0.8, 0];
        this.bumps++;
      }
      const along = dot3(v, dir);
      v = [v[0] - dir[0] * along, v[1] - dir[1] * along, v[2] - dir[2] * along];
      this.x[n] = vadd(head, vscale(dir, L));
      this.v[n] = v;
      this.tip[n] = tip;
      const angle = Math.acos(Math.max(-1, Math.min(1, dot3(dir, aim))));
      this.swing = Math.max(this.swing, angle);
      this.turned[bone.chain] = Math.max(this.turned[bone.chain], angle);
      const m: Mat4 = [...goal] as unknown as Mat4;
      for (let i = 0; i < 3; i++) {
        const t = turnOnto(aim, dir, [goal[4 * i], goal[4 * i + 1], goal[4 * i + 2]]);
        m[4 * i] = t[0];
        m[4 * i + 1] = t[1];
        m[4 * i + 2] = t[2];
      }
      sim[n] = m;
    }
    this.fresh = false;
    this.sim = sim;
  }
}

/** Which way something hanging straight down gives when it meets the ground. */
function sideOf(aim: Readonly<Vec3>, goal: Readonly<Mat4>): [number, number] {
  for (const [x, y] of [
    [aim[0], aim[1]],
    [goal[8], goal[9]],
    [goal[0], goal[1]],
  ]) {
    const h = Math.hypot(x, y);
    if (h > 0.05) return [x / h, y / h];
  }
  return [1, 0];
}

/** Whether a figure is somewhere else between two frames than its movement leads to. */
function jumps(f: readonly (Posed | null)[], i: number): boolean {
  const [a, b] = [f[i - 1], f[i]];
  if (!a || !b) return true;
  if (dot3(a.ahead, b.ahead) < Math.cos(JUMP_TURN)) return true;
  const way = (p: Posed | null | undefined, q: Posed | null | undefined) =>
    p && q ? length3(vsub(q.at, p.at)) : 0;
  return way(a, b) > JUMP_TIMES * Math.max(way(f[i - 2], a), way(b, f[i + 1])) + JUMP_M * b.size;
}

/** What blows at a frame, by place, and the objects it is read from. `steady`: without gusts. */
export function windOfSim(doc: SceneDoc, wind: FollowWind, fps: number, steady = false) {
  if (!('fields' in wind)) return { ids: [] as string[], at: () => () => [...wind] as Vec3 };
  const ids = wind.fields === 'NONE' ? [] : (sceneAir(doc)?.ids ?? []);
  const near = wind.fields === 'NEAR';
  const used = ids.filter((id) => !near || (doc.getObject(id)?.force_field?.distance_max ?? 0) > 0);
  return {
    ids: used,
    at: (fs: FrameState) => {
      const air = used.length ? airOf(fs, used, fps) : null;
      const t = fs.frame / fps;
      return (p: Readonly<Vec3>): Vec3 => {
        const out: Vec3 = [0, 0, 0];
        air?.wind(p[0], p[1], p[2], out, steady);
        // it comes and goes, and reaches one a moment after the other
        const g = steady
          ? 1
          : 1 +
            wind.gusts * (0.6 * Math.sin(0.9 * t - 0.25 * p[0]) + 0.4 * Math.sin(2.1 * t - 0.4 * p[1] + 1));
        return vadd(out, vscale(wind.base, g));
      };
    },
  };
}

/** Local rotations of the chains' bones of some figures at every frame of the range, by object. */
export function simulateFollow(
  doc: SceneDoc,
  figures: readonly FollowFigure[],
  opts: FollowOptions,
  plain: PlainTracks = () => null,
): Map<string, FollowMotion> {
  const run = followSteps(doc, figures, opts, plain);
  for (;;) {
    const r = run.next();
    if (r.done) return r.value;
  }
}

/** The same in pieces of some milliseconds, for whoever must not stand still meanwhile. */
export function* followSteps(
  doc: SceneDoc,
  figures: readonly FollowFigure[],
  opts: FollowOptions,
  plain: PlainTracks = () => null,
  /** Sees every frame as it is read. */
  watch: (fs: FrameState) => void = () => undefined,
): Generator<void, Map<string, FollowMotion>> {
  const fps = doc.getScene().fps || 24;
  const solvers = figures.map((f): Solver => solverOf(doc, f, opts.collide));
  const wind = windOfSim(doc, opts.wind, fps);
  const within = readBy(doc, [...figures.map((f) => f.object.id), ...wind.ids]);
  const tracks = new Map(
    figures.flatMap((f) => {
      const t = plain(f.object);
      return t ? [[f.object.id, t] as const] : [];
    }),
  );
  const preview = tracks.size ? { tracks } : null;
  // a second before the range, so that the range begins in the middle of the movement; two frames of what comes
  // after it tell a jump from a run
  const first = opts.settled ? opts.from : opts.from - Math.round(fps);
  for (let f = first; f <= opts.to + 1; f++) {
    const fs = new FrameState(doc, f, null, { within, preview });
    const blows = wind.at(fs);
    for (const s of solvers) s.frames.push(read(fs, s, blows));
    watch(fs);
    if ((f - first) % 8 === 7) yield;
  }
  const out = new Map<string, FollowMotion>();
  for (const s of solvers) {
    if (!s.bones.length) continue;
    out.set(s.figure.object.id, solve(s, solvers, first, fps, opts));
    yield;
  }
  return out;
}

function solverOf(doc: SceneDoc, figure: FollowFigure, collide: boolean): Solver {
  const { arm, chains, object } = figure;
  const rest = restMatrices(arm.bones);
  const parentOf = new Map(arm.bones.map((b) => [b.name, b.parent]));
  const names = new Set(chains.flatMap((c) => c.bones));
  const bones = chains.flatMap((c, chain) =>
    c.bones.map((name, i) => {
      const parent = parentOf.get(name) ?? '';
      const own = rest.get(name)!;
      return {
        name,
        chain,
        i: i && names.has(parent) ? i : 0,
        length: own.length,
        down: transformDirection3(invert4(own.matrix), DOWN),
        set: parent ? multiply4(invert4(rest.get(parent)!.matrix), own.matrix) : own.matrix,
        parent,
      };
    }),
  );
  return {
    figure,
    body: collide ? figureBody(doc, object, arm, names) : NO_BODY,
    bones,
    place: new Map(bones.map((b, i) => [b.name, i])),
    anchor: rest.has('chest') ? 'chest' : (bones[0]?.parent ?? ''),
    frames: [],
  };
}

function solve(
  s: Solver,
  all: readonly Solver[],
  first: number,
  fps: number,
  opts: FollowOptions,
): FollowMotion {
  const steps = Math.max(1, Math.round(RATE / fps));
  const springs = new Springs(s, opts, 1 / (steps * fps));
  const rot = new Map<string, Vec3[]>(s.bones.map((b) => [b.name, []]));
  const chains = s.figure.chains.map((c): ChainSwing => ({
    name: c.name,
    degrees: 0,
    metres: 0,
    frame: opts.from,
  }));
  const began: number[] = [];
  const still: Vec3 = [0, 0, 0];
  /** The bodies of others who are close at a frame. */
  const near = (i: number): Posed['caps'] => {
    const own = s.frames[i];
    if (!own || all.length < 2) return [];
    return all.flatMap((x) => {
      const p = x === s ? null : x.frames[i];
      if (!p) return [];
      const reach = CLOSE * Math.max(x.body.height * p.size, s.body.height * own.size);
      return length3(vsub(p.at, own.at)) < reach ? p.caps : [];
    });
  };
  /** Settles the chains in the movement that begins at a frame: as if it had gone on so before. */
  const settle = (i: number): void => {
    const p = s.frames[i]!;
    let n = 0;
    while (n < 6 && s.frames[i + n + 1] && !jumps(s.frames, i + n + 1)) n++;
    const v = n ? vscale(vsub(s.frames[i + n]!.at, p.at), fps / n) : still;
    springs.reset();
    const count = Math.round(SETTLE_S * fps) * steps;
    const beside = near(i);
    for (let j = count; j >= 0; j--) {
      const t = -j / (steps * fps);
      springs.step(p, p, 0, (first + i) / fps + t, beside, [v[0] * t, v[1] * t, v[2] * t]);
    }
  };
  const inRange = (i: number): boolean => first + i >= opts.from;
  let bumps = 0;
  let swing = 0;
  let seen = 0;
  for (let i = 0; first + i <= opts.to; i++) {
    const p = s.frames[i];
    if (!p) {
      if (inRange(i)) for (const list of rot.values()) list.push([...(list.at(-1) ?? still)]);
      continue;
    }
    if (inRange(i) && first + i === opts.from) springs.bumps = springs.swing = 0;
    if (!i || jumps(s.frames, i)) {
      if (i || opts.settled) {
        settle(i);
        springs.swing = Math.max(0, ...springs.turned);
        if (inRange(i) && i) began.push(first + i);
      } else {
        springs.reset();
        springs.step(p, p, 0, first / fps, near(i), still);
      }
    } else {
      const was = s.frames[i - 1]!;
      const beside = near(i);
      for (let k = 1; k <= steps; k++) {
        const u = k / steps;
        springs.step(was, p, u, (first + i - 1 + u) / fps, beside, still);
      }
    }
    if (!inRange(i)) continue;
    seen++;
    swing = Math.max(swing, springs.swing);
    bumps = springs.bumps;
    for (const [n, b] of s.bones.entries()) {
      const over = b.i ? springs.sim[s.place.get(b.parent)!] : p.over[n];
      const local = multiply4(invert4(multiply4(over, b.set)), springs.sim[n]);
      const col = (c: number) => normalize3([local[4 * c], local[4 * c + 1], local[4 * c + 2]]);
      const [cx, cy, cz] = [col(0), col(1), col(2)];
      const e = eulerFromRotation([...cx, 0, ...cy, 0, ...cz, 0, 0, 0, 0, 1] as unknown as Mat4);
      const list = rot.get(b.name)!;
      list.push(nearestEuler(e, list.length ? list[list.length - 1] : [0, 0, 0]));
    }
    for (const [c, chain] of s.figure.chains.entries()) {
      const last = s.place.get(chain.bones[chain.bones.length - 1])!;
      // where the pose alone has the tip: the links of the chain one after the other
      let m: Mat4 | null = null;
      for (const b of chain.bones) {
        const at = s.place.get(b)!;
        m = s.bones[at].i && m ? multiply4(m, p.link[at]) : p.link[at];
      }
      const end: Vec3 = [0, s.bones[last].length, 0];
      const metres = length3(vsub(transformPoint3(springs.sim[last], end), transformPoint3(m!, end)));
      const r = chains[c];
      r.degrees = Math.max(r.degrees, (springs.turned[c] * 180) / Math.PI);
      if (metres > r.metres) Object.assign(r, { metres, frame: first + i });
    }
  }
  return { rot, swing, chains, bumps, began, seen };
}
