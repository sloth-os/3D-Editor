import type { Mat4, Vec3 } from '../../math/types';
import { identity4, invert4, multiply4 } from '../../math/mat4';
import { cross3, dot3, length3, normalize3, transformDirection3, transformPoint3 } from '../../math/vec3';
import { SIDES, eulerOf, rotEuler, sideSign, vadd, vscale, vsub, type Side } from '../../desk/characters/rig';
import { legFrame, solveLeg } from '../../desk/characters/gait';
import { humanRotations } from '../../desk/characters/poses';
import { postureNumbers, type PostureNumbers, type StyleMix } from '../../desk/characters/gait-styles';
import { HAND_SHAPES, anglesToRotations, type HandShape } from '../../character/hand-shape';
import {
  DEG,
  clearHead,
  clearTrunk,
  deltaOf,
  frameUnder,
  headOf,
  placeBone,
  sideways,
  pointAtMark,
  smooth,
  solveArm,
  type ActBody,
  type ArmAim,
  type Place,
} from './body';
import { hangsBeside } from './hang';
import { betweenVec, beyondNumber, beyondVec, knotsOf, spanAt, valueAt, type Knot, type Span } from './track';
import {
  HAND_PLACES,
  type ArmKey,
  type FootKey,
  type HipsRest,
  type HumanClip,
  type PalmDirection,
} from './types';

/*
 * A clip acted out by a body: the joints at any second of it. Hips, legs, back, head and arms are solved
 * in that order, so that a hand finds the face wherever the head is and feet stay where they stand.
 */

const LEG_PLACES: ReadonlySet<string> = new Set(['thigh', 'knee', 'lap']);

/** A table, or what serves as one, before somebody: metres in the figure's own space, facing −Y. */
export interface TableBefore {
  /** How high its top is. */
  top: number;
  /** How far ahead of the figure its near edge is, and how far it goes from there. */
  edge: number;
  deep: number;
  /** How far it goes to the figure's right (−) and left. */
  right: number;
  left: number;
  /** Where the wrists lie on it, by side: aside (+ to the left) and ahead. */
  lies: Record<Side, readonly [x: number, ahead: number]>;
}

/** How high over a table the middle of a wrist lies on it, and within how much of its top it lies there (heights). */
const WRIST_OVER = 0.019;
const ON_IT = 0.05;
/** How steeply a hand comes up over the edge of a table. */
const EDGE_SLOPE = 1.6;

/** A pose of a figure: bone rotations and where the hips are (offset from rest, character space). */
export interface BodyPose {
  rot: Record<string, Vec3>;
  hips: Vec3;
}

export interface PerformOptions {
  /** Height of the seat for clips that sit (metres; default: where the shins stand upright). */
  seat?: number;
  /** Size of what back, head and hips do, 1 as written. */
  strength?: number;
  /** What the body does under the clip at a second of it: clips of the upper body build on it. */
  base?: (t: number, frame?: number) => BodyPose;
  /** Leave hips and legs to `base`. */
  upper?: boolean;
  /** How the figure carries itself at a second of the clip (styles of desk/characters/gait-styles.ts). */
  posture?: (t: number) => StyleMix;
  /** How they carry themselves in the pose underneath, which says it again after its last key. */
  underneath?: (t: number) => StyleMix;
  /** A shift of the small life, so that two bodies do not breathe together. */
  phase?: number;
  /** What hands lie on, and do not go through. */
  table?: TableBefore;
}

type Num = Knot<number>[];

const numbers = <K extends { t: number }>(keys: readonly K[] | undefined, name: keyof K): Num =>
  knotsOf(
    keys as never,
    (k) => (k as unknown as Record<string, unknown>)[name as string] as number | undefined,
    beyondNumber,
  );

const PALMS: Readonly<Record<Exclude<PalmDirection, Vec3 | 'self'>, Vec3>> = {
  in: [-1, 0, 0],
  out: [1, 0, 0],
  up: [0, 0, 1],
  down: [0, 0, -1],
  forward: [0, 1, 0],
  back: [0, -1, 0],
};

/** So steep the thighs of somebody seated slope down to the knees while the feet reach the floor (the sine of it). */
const THIGH_SLOPES = 0.3;

/** Which parts of the figure touch what the hips are let down to. */
const RESTS: Readonly<Record<HipsRest, readonly string[]>> = {
  seat: ['hips', 'thigh.L', 'thigh.R'],
  ground: ['hips', 'thigh.L', 'thigh.R'],
  knees: ['shin.L', 'shin.R'],
  kneeL: ['shin.L'],
  kneeR: ['shin.R'],
  back: ['hips', 'spine', 'chest', 'head'],
  side: ['hips', 'spine', 'chest'],
};

interface FootTracks {
  x: Num;
  y: Num;
  z: Num;
  turn: Num;
  heel: Num;
  knee: Num;
}

/** A foot set down somewhere else between two seconds of a clip whose keys do not say that it is lifted. */
interface Step {
  a: number;
  b: number;
  /** How high it goes (leg lengths). */
  up: number;
}

/** A step of less than this is none (leg lengths); the longest half of one (s). */
const LEAST_STEP = 0.022;
const HALF_STEP_S = 0.26;

/** Where a foot goes flat over the ground from one key to the next: nobody drags it there, it steps. */
function stepsOf(k: FootTracks, loop: number | null): Step[] {
  const times = [...new Set([k.x, k.y, k.turn].flatMap((n) => n.map((x) => x.t)))].sort((a, b) => a - b);
  if (loop !== null && times.length > 1) times.push(times[0] + loop);
  const at = (n: Num, t: number): number => valueAt(n, t, loop, 0);
  return times.slice(1).flatMap((b, i): Step[] => {
    const a = times[i];
    const way = Math.hypot(at(k.x, b) - at(k.x, a), at(k.y, b) - at(k.y, a));
    const far = Math.max(way, 0.1 * Math.abs(rad(at(k.turn, b) - at(k.turn, a))));
    if (far < LEAST_STEP || b - a < 0.05) return [];
    for (let j = 0; j <= 4; j++) {
      const t = a + ((b - a) * j) / 4;
      const heel = at(k.heel, t);
      if (Math.abs(at(k.z, t)) > 0.004 || heel > 40 || heel < -20) return [];
    }
    return [{ a, b, up: Math.min(0.07, 0.025 + 0.35 * far) }];
  });
}

interface ArmTracks {
  at: Knot<ArmKey>[];
  bend: Num;
  thumb: Num;
}

/** The fastest a forearm turns about itself, and an elbow about the line from shoulder to wrist (radians a second). */
const FASTEST_TURN = 700 * DEG;
const FASTEST_ELBOW = 620 * DEG;

const rad = (d: number) => d * DEG;
const rotZ = (a: number): Mat4 => rotEuler([0, 0, a]);
const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
/** Rotation part times a direction, for rotation matrices. */
const turnDir = (m: Readonly<Mat4>, d: Readonly<Vec3>): Vec3 => transformDirection3(m, d);

/** `v` without what it has along the unit vector `axis`. */
const across = (v: Readonly<Vec3>, axis: Readonly<Vec3>): Vec3 => vsub(v, vscale(axis, dot3(v, axis)));

/** The way `to` about an axis, no further than `most` (radians) from the way `from`. */
function slowed(from: Readonly<Vec3>, to: Readonly<Vec3>, axis: Readonly<Vec3>, most: number): Vec3 {
  const d = normalize3(axis);
  const [a, b] = [across(from, d), across(to, d)];
  // along the axis a way says nothing
  if (length3(a) < 0.15 * length3(from) || length3(a) < 1e-9) return [...to];
  const x = normalize3(a);
  const y = cross3(d, x);
  const angle = length3(b) < 1e-4 ? 0 : Math.atan2(dot3(b, y), dot3(b, x));
  if (Math.abs(angle) <= most && length3(b) >= 1e-4) return [...to];
  const k = clamp(angle, -most, most);
  return vadd(vscale(x, Math.cos(k)), vscale(y, Math.sin(k)));
}

export class Performance {
  readonly clip: HumanClip;
  private readonly loop: number | null;
  private readonly hips: Record<'x' | 'y' | 'z' | 'pitch' | 'turn' | 'roll', Num>;
  private readonly chest: Record<'lean' | 'side' | 'turn', Num>;
  private readonly head: Record<'nod' | 'turn' | 'tilt' | 'poke', Num>;
  private readonly shoulders: Record<Side, Num>;
  private readonly feet: Record<Side, FootTracks>;
  private readonly steps: Record<Side, Step[]> = { L: [], R: [] };
  private readonly arms: Record<Side, ArmTracks>;
  private readonly fingers: Record<Side, Knot<{ shape: HandShape; amount: number }>[]>;
  private readonly fingerCache = new Map<string, Record<string, Vec3>>();
  private readonly strength: number;
  private readonly seat: number;
  /** Seconds the small life has gone on, when the clip is held (null: as the clip). */
  private now: number | null = null;
  /**
   * How the arms lay at the time before, while a stretch is sampled: the turn of the forearm, and the way the
   * elbow pointed. Where two ways lie close together an arm goes from one to the other no faster than arms do.
   */
  private lay: Partial<Record<Side, { turn: number; elbow: Vec3 }>> | null = null;
  /** Seconds between two samples. */
  private step = 0;
  private readonly neutral: { spine: Vec3; chest: Vec3 };
  /** On a seat higher than the shins: metres the feet hang over the floor; and how much one sits at a second. */
  private hang = 0;
  private sat: Num = [];
  /** How the figure carries itself while its arms are posed. */
  private carries: PostureNumbers | null = null;

  constructor(
    readonly body: ActBody,
    clip: HumanClip,
    private readonly opts: PerformOptions = {},
  ) {
    this.clip = clip;
    this.loop = clip.loop ? clip.seconds : null;
    this.strength = opts.strength ?? 1;
    this.seat = opts.seat ?? body.legLen * 0.5 + body.joint('foot.L')[2] - 0.055 * body.height + 0.02;
    const h = clip.hips;
    this.hips = {
      x: numbers(h, 'x'),
      y: numbers(h, 'y'),
      z: [],
      pitch: numbers(h, 'pitch'),
      turn: numbers(h, 'turn'),
      roll: numbers(h, 'roll'),
    };
    this.chest = {
      lean: numbers(clip.chest, 'lean'),
      side: numbers(clip.chest, 'side'),
      turn: numbers(clip.chest, 'turn'),
    };
    this.head = {
      nod: numbers(clip.head, 'nod'),
      turn: numbers(clip.head, 'turn'),
      tilt: numbers(clip.head, 'tilt'),
      poke: numbers(clip.head, 'poke'),
    };
    const raise = (S: Side) => knotsOf(clip.shoulders, (k) => k[S] ?? k.up, beyondNumber);
    this.shoulders = { L: raise('L'), R: raise('R') };
    const foot = (keys: FootKey[] | undefined): FootTracks => ({
      x: numbers(keys, 'x'),
      y: numbers(keys, 'y'),
      z: numbers(keys, 'z'),
      turn: numbers(keys, 'turn'),
      heel: numbers(keys, 'heel'),
      knee: numbers(keys, 'knee'),
    });
    this.feet = { L: foot(clip.footL), R: foot(clip.footR) };
    for (const S of SIDES) this.steps[S] = stepsOf(this.feet[S], this.loop);
    const arm = (keys: ArmKey[] | undefined): ArmTracks => ({
      // a hand that goes too far is worked out from the two places (armAim)
      at: (keys ?? [])
        .filter((k) => k.to !== undefined || k.ground)
        .flatMap((k, i, all): Knot<ArmKey>[] => {
          const ease = k.ease ?? 'smooth';
          if (!k.over || !i) return [{ t: k.t, v: k, ease }];
          const s = k.settle ?? 0.2;
          const from = all[i - 1];
          const past = (share: number) => ({ ...k, past: { from, share } }) as ArmKey;
          return [
            { t: k.t, v: past(k.over), ease },
            { t: k.t + s, v: past(-0.22 * k.over), ease: 'smooth' },
            { t: k.t + 1.9 * s, v: k, ease: 'smooth' },
          ];
        })
        .sort((a, b) => a.t - b.t),
      bend: numbers(keys, 'bend'),
      thumb: numbers(keys, 'thumb'),
    });
    this.arms = { L: arm(clip.armL), R: arm(clip.armR) };
    const hand = (keys: HumanClip['handL']) =>
      (keys ?? []).map((k) => ({
        t: k.t,
        v: { shape: k.shape, amount: k.amount ?? 1 },
        ease: k.ease ?? ('smooth' as const),
      }));
    this.fingers = { L: hand(clip.handL), R: hand(clip.handR) };
    const stand = humanRotations({}, body.stoop, body.height).rot;
    this.neutral = { spine: stand.spine, chest: stand.chest };
    // heights: a number, or where something touches
    const heights = () =>
      knotsOf(
        h,
        (k) => {
          if (k.on) {
            const z = this.touchDown(k.t, k.on);
            return k.z === undefined ? z : z + k.z;
          }
          return k.z;
        },
        beyondNumber,
      );
    this.hips.z = heights();
    const rests = (h ?? []).filter((k) => k.on === 'seat');
    if (!rests.length) return;
    // legs too short for the seat hang from its edge: with the thighs sloping down to the knees they do not reach
    const { L1, L2 } = body.legs.L;
    const over = () =>
      body.joint('thigh.L')[2] +
      (this.touchDown(rests[rests.length - 1].t, 'seat') - 1) * body.legLen -
      (THIGH_SLOPES * L1 + L2 + body.joint('foot.L')[2]);
    const hang = over();
    if (hang < 0.01 * body.height) return;
    this.sat = knotsOf(
      h,
      (k) => (k.on === 'seat' ? 1 : k.on || k.z !== undefined ? 0 : undefined),
      beyondNumber,
    );
    this.hang = hang;
    this.hang = Math.max(0, over());
    this.hips.z = heights();
  }

  /** The bones the clip moves (the fingers' only on figures that have some). */
  bones(): { body: string[]; fingers: string[] } {
    const c = this.clip;
    const out: string[] = [];
    if (!this.opts.upper && (c.hips || c.footL || c.footR))
      out.push('hips', ...SIDES.flatMap((s) => [`thigh.${s}`, `shin.${s}`, `foot.${s}`, `toe.${s}`]));
    if (c.chest) out.push('spine', 'chest');
    if (c.chest || c.head) out.push('neck', 'head');
    for (const S of SIDES) {
      if (c[`arm${S}`]) out.push(`shoulder.${S}`, `upper_arm.${S}`, `forearm.${S}`, `hand.${S}`);
      else if (c.shoulders) out.push(`shoulder.${S}`);
    }
    const fingers =
      this.body.skeleton === null
        ? []
        : SIDES.flatMap((S) => (this.fingers[S].length ? Object.keys(this.shapeOf(S, 'relaxed', 1)) : []));
    return { body: out, fingers };
  }

  private shapeOf(S: Side, shape: HandShape, amount: number): Record<string, Vec3> {
    const key = `${S}|${shape}|${amount}`;
    let r = this.fingerCache.get(key);
    if (!r) {
      r = anglesToRotations(this.body.skeleton!, S, HAND_SHAPES[shape], amount);
      this.fingerCache.set(key, r);
    }
    return r;
  }

  private num(k: Num, t: number, rest = 0): number {
    return valueAt(k, t, this.loop, rest);
  }

  // ---------------------------------------------------------------- life

  /** Breath and sway at a second: numbers of −1 … 1 that fit into a loop a whole number of times. */
  private life(second: number): { breath: number; sway: number; slow: number; k: number } {
    const t = this.now ?? second;
    const whole = (period: number) =>
      this.loop === null ? period : this.loop / Math.max(1, Math.round(this.loop / period));
    const wave = (period: number, p: number) => Math.sin(2 * Math.PI * (t / whole(period) + p));
    const p = this.opts.phase ?? 0;
    return {
      breath: wave(3.4, p),
      sway: wave(4.6, p * 1.7 + 0.2),
      slow: wave(7.3, p * 2.3 + 0.6),
      k: this.clip.life ?? 1,
    };
  }

  /** What a change of their stance adds to back and head of the pose underneath. */
  private changeAt(t: number): PostureNumbers | null {
    const { posture, underneath } = this.opts;
    if (!posture || !underneath) return null;
    const was = underneath(t);
    if (posture(t) === was) return null;
    const [now, before] = [this.postureAt(t), this.postureAt(t, undefined, was)];
    const some = now ?? before;
    if (!some) return null;
    const out = { ...some };
    for (const n of Object.keys(out) as (keyof PostureNumbers)[])
      out[n] = (now?.[n] ?? 0) - (before?.[n] ?? 0);
    return out;
  }

  /** What the figure's own way to carry itself adds at a second. */
  private postureAt(t: number, z?: number, mix?: StyleMix): PostureNumbers | null {
    if (!this.opts.posture) return null;
    const c = this.clip;
    const lies = [c.from, c.to ?? c.from].map((s) => (s === 'lie' ? 0 : 1));
    const k = lies[0] + (lies[1] - lies[0]) * smooth(t / c.seconds);
    if (k <= 0) return null;
    // on a seat, on the knees or on the ground the legs have nothing of it
    const height = z ?? this.num(this.hips.z, t, 1);
    const low = c.hips ? 1 - smooth((height - 0.8) / 0.14) : 0;
    const p = postureNumbers(mix ?? this.opts.posture(t), low);
    if (!p) return null;
    for (const n of ['drop', 'width', 'toeOut'] as const) p[n] *= 1 - low;
    if (k < 1) for (const n of Object.keys(p) as (keyof PostureNumbers)[]) p[n] *= k;
    return p;
  }

  // ---------------------------------------------------------------- legs

  /** The hips' offset (character space) and rotation at a second. */
  private hipsAt(t: number, z?: number): { at: Vec3; rot: Vec3 } {
    const l = this.life(t);
    const L = this.body.legLen;
    const g = this.strength;
    const own = this.postureAt(t, z);
    const height = (z ?? this.num(this.hips.z, t, 1)) - (own?.drop ?? 0);
    return {
      at: [
        (this.num(this.hips.x, t) + 0.005 * l.k * l.slow) * L,
        -this.num(this.hips.y, t) * L,
        (height - 1) * L,
      ],
      rot: [
        rad(g * this.num(this.hips.pitch, t) - (own?.tuck ?? 0)),
        rad(g * this.num(this.hips.turn, t) + 0.5 * l.k * l.sway),
        rad(-g * this.num(this.hips.roll, t) - 0.35 * l.k * l.slow),
      ],
    };
  }

  /** Poses hips and legs; feet stand where the clip has them. */
  private poseLegs(t: number, posed: Map<string, Mat4>, rot: Record<string, Vec3>, z?: number): Vec3 {
    const b = this.body;
    const h = this.hipsAt(t, z);
    const toBone = (v: Vec3) => turnDir(b.inv.get('hips')!, v);
    const at = h.at;
    const feet = SIDES.map((S) => this.footAt(S, t));
    placeBone(b, posed, 'hips', h.rot, toBone(at));
    // hips that are higher than a standing leg reaches come down to it
    if (z === undefined)
      for (let pass = 0; pass < 3; pass++) {
        let drop = 0;
        SIDES.forEach((S, i) => {
          const f = feet[i];
          if (!f.stands) return;
          const top = headOf(legFrame(b.legs[S], posed.get('hips')!));
          const reach = 0.9985 * b.legLen;
          const flat = Math.hypot(top[0] - f.ankle[0], top[1] - f.ankle[1]);
          const most = f.ankle[2] + Math.sqrt(Math.max(0, reach * reach - flat * flat));
          drop = Math.max(drop, top[2] - most);
        });
        if (drop < 1e-5) break;
        at[2] -= drop;
        placeBone(b, posed, 'hips', h.rot, toBone(at));
      }
    // the way the knees go: ahead of the pelvis however far it is tipped (a lying body's knees point up)
    const tip = rotEuler([h.rot[0], 0, 0]);
    SIDES.forEach((S, i) => {
      const f = feet[i];
      const leg = b.legs[S];
      const ahead = turnDir(tip, turnDir(rotZ(f.knee), [0, -1, 0]));
      const s = solveLeg(leg, legFrame(leg, posed.get('hips')!), f.ankle, f.foot, ahead, f.toe);
      rot[leg.upper] = s.upper;
      rot[leg.lower] = s.lower;
      rot[leg.foot] = s.foot;
      placeBone(b, posed, leg.upper, s.upper);
      placeBone(b, posed, leg.lower, s.lower);
      placeBone(b, posed, leg.foot, s.foot);
      if (leg.toe) {
        rot[leg.toe] = s.toe;
        placeBone(b, posed, leg.toe, s.toe);
      }
    });
    rot.hips = h.rot;
    return at;
  }

  /** A foot that steps at a second: the second its keys are read at, so that it steps briskly, and how high it is. */
  private stepAt(S: Side, second: number): { t: number; up: number } | null {
    const t = this.loop === null ? second : second - Math.floor(second / this.loop) * this.loop;
    for (const { a, b, up } of this.steps[S])
      for (const at of this.loop === null ? [t] : [t, t + this.loop]) {
        if (at < a || at > b) continue;
        const half = Math.min((b - a) / 2, HALF_STEP_S);
        const u = clamp((at - (a + b) / 2 + half) / (2 * half), 0, 1);
        return { t: a + (b - a) * u, up: up * Math.sin(Math.PI * u) };
      }
    return null;
  }

  /** Where a foot is at a second: its ankle and the directions of foot and toes. */
  private footAt(S: Side, t: number) {
    const b = this.body;
    const k = this.feet[S];
    const L = b.legLen;
    const s = sideSign(S);
    const hangs = this.hang ? clamp(this.num(this.sat, t), 0, 1) : 0;
    const step = hangs ? null : this.stepAt(S, t);
    const on = step?.t ?? t;
    const own = this.opts.posture ? this.postureAt(t) : null;
    const [x, y] = [(this.num(k.x, on) + 0.1 * (own?.width ?? 0)) * L, this.num(k.y, on) * L];
    const z = (this.num(k.z, t) + (step?.up ?? 0)) * L + hangs * this.hang;
    const heel = this.num(k.heel, t) + 16 * hangs * Math.min(1, this.hang / (0.12 * L));
    const yaw = rad(s * (this.num(k.turn, on) + 0.6 * (own?.toeOut ?? 0)));
    const Rz = rotZ(yaw);
    const R = multiply4(Rz, rotEuler([rad(heel), 0, 0]));
    // the toes stay flat under a heel that lifts, and stretch once the back of the foot lies down
    const down = 1 - clamp((z - 0.01 * L) / (0.05 * L), 0, 1);
    const flat = heel <= 0 ? 0 : down * (1 - smooth((heel - 62) / 45));
    const Rt = multiply4(Rz, rotEuler([rad(heel * (1 - flat)), 0, 0]));
    const ankle0 = b.joint(`foot.${S}`);
    const toe0 = b.joint(`toe.${S}`);
    const pivot = heel >= 0 ? b.ball[S] : b.heel[S];
    const arm = turnDir(R, vsub(pivot, ankle0));
    const plan: Vec3 = [pivot[0] + s * x - arm[0], pivot[1] - y - arm[1], 0];
    // the height at which the lowest point of the sole is where the clip has it
    const toeAt = turnDir(R, vsub(toe0, ankle0));
    let low = Infinity;
    for (const p of b.soles[S]) {
      const q =
        p.bone === 'foot' ? turnDir(R, vsub(p.point, ankle0)) : vadd(toeAt, turnDir(Rt, vsub(p.point, toe0)));
      low = Math.min(low, q[2] - p.radius);
    }
    if (!Number.isFinite(low)) low = -ankle0[2];
    const leg = b.legs[S];
    const dirF = normalize3(vsub(leg.tip, leg.end));
    const toeBone = b.arm.bones.find((o) => o.name === `toe.${S}`)!;
    const dirT = normalize3(vsub(toeBone.tail, toeBone.head));
    return {
      ankle: [plan[0], plan[1], z - low] as Vec3,
      foot: turnDir(R, dirF),
      toe: turnDir(Rt, dirT),
      knee: yaw + rad(s * this.num(k.knee, t)),
      stands: z < 0.004 * L && heel < 100 && heel > -50,
    };
  }

  /** The height share at which the parts of a rest touch the seat or the ground, at a second. */
  private touchDown(t: number, on: HipsRest): number {
    const b = this.body;
    const seat = on === 'seat';
    const goal = seat ? this.seat : 0;
    const parts = RESTS[on];
    // the edge of a seat is about half way to the knees: what is beyond it touches nothing
    const near = (bone: string, x: number, y: number, z: number): boolean => {
      if (!seat || !bone.startsWith('thigh')) return true;
      const [top, knee] = [b.joint(bone), b.joint(bone.replace('thigh', 'shin'))];
      const d = vsub(knee, top);
      return dot3(vsub([x, y, z], top), d) < 0.45 * dot3(d, d);
    };
    const lowest = (z: number): number => {
      const posed = this.start();
      this.poseLegs(t, posed, {}, z);
      if (parts.includes('chest')) this.poseBack(t, posed, {}, null);
      let low = Infinity;
      for (const bone of parts) {
        const m = posed.has(bone) ? deltaOf(b, posed, bone) : null;
        const p = b.surface.get(bone);
        if (!m || !p) continue;
        for (let i = 0; i + 2 < p.length; i += 3)
          if (near(bone, p[i], p[i + 1], p[i + 2]))
            low = Math.min(low, m[2] * p[i] + m[6] * p[i + 1] + m[10] * p[i + 2] + m[14]);
      }
      return low;
    };
    // from above: lower down the knees of short legs come off the ground again, with the hips on it
    const [floor, top] = [-0.05, 1.05 + Math.max(0, goal / b.legLen - 0.5)];
    if (lowest(top) < goal) return 1;
    const steps = 16;
    let [a, c] = [floor, top];
    for (let i = 1; i < steps; i++) {
      const z = top + ((floor - top) * i) / steps;
      if (lowest(z) >= goal) c = z;
      else {
        a = z;
        break;
      }
    }
    for (let i = 0; i < 14; i++) {
      const m = (a + c) / 2;
      if (lowest(m) >= goal) c = m;
      else a = m;
    }
    return c;
  }

  private start(): Map<string, Mat4> {
    const b = this.body;
    const posed = new Map<string, Mat4>();
    for (const [bone, p] of b.parent) if (!p) posed.set(bone, b.rest.get(bone)!);
    return posed;
  }

  // ---------------------------------------------------------------- back, head

  private poseBack(
    t: number,
    posed: Map<string, Mat4>,
    rot: Record<string, Vec3>,
    base: BodyPose | null,
  ): void {
    const b = this.body;
    const l = this.life(t);
    const g = this.strength;
    const r = humanRotations({
      lean: g * this.num(this.chest.lean, t) - 0.9 * l.k * l.breath + 0.25 * l.k * l.slow,
      side: -g * this.num(this.chest.side, t) + 0.5 * l.k * l.slow,
      chestTwist: g * this.num(this.chest.turn, t) - 0.7 * l.k * l.sway,
    }).rot;
    const own = base ? this.changeAt(t) : this.postureAt(t);
    if (own) {
      r.spine[0] += rad(0.6 * own.lean + 0.15 * own.curl + 0.5 * own.tuck);
      r.chest[0] += rad(0.4 * own.lean + 0.85 * own.curl);
    }
    for (const bone of ['spine', 'chest'] as const) {
      const from = base ? (base.rot[bone] ?? this.neutral[bone]) : this.neutral[bone];
      rot[bone] = this.clip.chest || !base ? vadd(from, r[bone]) : from;
      placeBone(b, posed, bone, rot[bone]);
    }
  }

  private poseHead(
    t: number,
    posed: Map<string, Mat4>,
    rot: Record<string, Vec3>,
    base: { pose: BodyPose; posed: ReadonlyMap<string, Mat4> } | null,
  ): void {
    const b = this.body;
    const l = this.life(t);
    const g = this.strength;
    const carried = base ? this.changeAt(t) : this.postureAt(t);
    const own = multiply4(
      rotEuler([0, 0, rad(g * this.num(this.head.turn, t) + 0.5 * l.k * l.sway)]),
      multiply4(
        rotEuler([rad(g * this.num(this.head.nod, t) + 0.4 * l.k * l.breath + (carried?.chin ?? 0)), 0, 0]),
        rotEuler([0, rad(g * this.num(this.head.tilt, t) + 0.4 * l.k * l.slow), 0]),
      ),
    );
    const chest = deltaOf(b, posed, 'chest');
    let goal = own;
    if (this.clip.headWithChest) goal = multiply4(chest, own);
    else if (base) goal = multiply4(deltaOf(b, base.posed, 'head'), own);
    // over the chest: no further than a neck goes, two fifths of it in the neck
    const e = eulerOf(multiply4(invert4(chest), goal));
    const held: Vec3 = [
      rad(clamp(e[0] / DEG, -52, 62)),
      rad(clamp(e[1] / DEG, -42, 42)),
      rad(clamp(e[2] / DEG, -80, 80)),
    ];
    const poke = rad(this.num(this.head.poke, t) + 10 * b.stoop + (carried?.poke ?? 0));
    const share = rotEuler([0.4 * held[0] + poke, 0.4 * held[1], 0.4 * held[2]]);
    rot.neck = this.turnTo('neck', posed, multiply4(chest, share));
    placeBone(b, posed, 'neck', rot.neck);
    rot.head = this.turnTo('head', posed, multiply4(chest, rotEuler(held)));
    placeBone(b, posed, 'head', rot.head);
  }

  /** The rotation of a bone whose points are turned from rest as `delta` turns them. */
  private turnTo(bone: string, posed: ReadonlyMap<string, Mat4>, delta: Readonly<Mat4>): Vec3 {
    return eulerOf(
      multiply4(invert4(frameUnder(this.body, posed, bone)), multiply4(delta, this.body.rest.get(bone)!)),
    );
  }

  // ---------------------------------------------------------------- arms

  /** The aim of an arm at rest: hanging, or as the pose under the clip has it. */
  private restAim(S: Side, posed: ReadonlyMap<string, Mat4>, was: ReadonlyMap<string, Mat4> | null): ArmAim {
    const b = this.body;
    if (was) {
      // the arm of the pose below, carried along with the chest
      // (one that lies on a table stays there)
      const o = this.opts.table;
      const at = headOf(was.get(`hand.${S}`)!);
      const lies = !!o && Math.abs(at[2] - o.top) < ON_IT * b.height && -at[1] > o.edge - 0.02 * b.height;
      const carry = lies
        ? identity4()
        : multiply4(deltaOf(b, posed, 'chest'), invert4(deltaOf(b, was, 'chest')));
      const [a, e, w] = [`upper_arm.${S}`, `forearm.${S}`, `hand.${S}`].map((x) => headOf(was.get(x)!));
      const d = normalize3(vsub(w, a));
      const to = vsub(e, a);
      const out = vsub(to, vscale(d, dot3(to, d)));
      const hand = deltaOf(b, was, `hand.${S}`);
      return {
        wrist: transformPoint3(carry, w),
        pole: turnDir(carry, length3(out) > 1e-4 ? normalize3(out) : [0, 1, 0]),
        palm: turnDir(carry, turnDir(hand, [-sideSign(S), 0, 0])),
        bend: 0,
        thumb: 0,
        flat: 0,
      };
    }
    const aim = this.placeAim(S, b.places.get(`hang.${S}`)!, { t: 0 }, posed);
    const own = this.carries;
    if (!own) return aim;
    // the arms hang as the figure carries them: bent, before the body, away from it
    const by = turnDir(rotZ(Math.atan2(deltaOf(b, posed, 'chest')[1], deltaOf(b, posed, 'chest')[0])), [
      ...sideways(S, hangsBeside(own)),
    ] as Vec3);
    return { ...aim, wrist: vadd(aim.wrist, vscale(by, b.armLen)) };
  }

  private placeAim(S: Side, p: Place, k: ArmKey, posed: ReadonlyMap<string, Mat4>): ArmAim {
    const b = this.body;
    const m = deltaOf(b, posed, p.hangs ? 'chest' : p.bone);
    const by = k.by ? vscale(sideways(S, k.by), b.armLen) : ([0, 0, 0] as Vec3);
    let wrist: Vec3;
    let pole: Vec3;
    if (p.hangs) {
      // hangs straight down whatever the back does, only turned with it
      const yaw = rotZ(Math.atan2(m[1], m[0]));
      wrist = vadd(headOf(frameUnder(b, posed, `upper_arm.${S}`)), turnDir(yaw, vadd(p.point, by)));
      pole = turnDir(yaw, p.pole as Vec3);
      return { wrist, pole, palm: turnDir(yaw, p.palm), bend: 0, thumb: 0, flat: 0 };
    }
    wrist = transformPoint3(m, vadd(p.point, by));
    pole = typeof p.pole === 'number' ? this.poleOf(S, p.pole, posed) : turnDir(m, p.pole);
    return { wrist, pole, palm: turnDir(m, p.palm), bend: 0, thumb: 0, flat: p.touch ? 0.8 : 0 };
  }

  /** Where the elbow of a side points for an angle: under the arm, out, over it. */
  private poleOf(S: Side, deg: number, posed: ReadonlyMap<string, Mat4>): Vec3 {
    const a = rad(deg);
    return turnDir(deltaOf(this.body, posed, 'chest'), sideways(S, [Math.sin(a), -0.36, -Math.cos(a)]));
  }

  private palmOf(S: Side, d: PalmDirection, posed: ReadonlyMap<string, Mat4>): Vec3 {
    if (d === 'self') return turnDir(deltaOf(this.body, posed, 'chest'), sideways(S, [-0.3, -1, 0]));
    const v = typeof d === 'string' ? PALMS[d] : d;
    const m = deltaOf(this.body, posed, 'chest');
    const yaw = rotZ(Math.atan2(m[1], m[0]));
    return normalize3(turnDir(yaw, sideways(S, v)));
  }

  /** The place on the table before the figure, or in its lap. */
  private onTable(S: Side): Place {
    const { table } = this.opts;
    if (!table) return this.body.places.get(`lap.${S}`)!;
    const [x, ahead] = table.lies[S];
    const point: Vec3 = [x, -ahead, table.top + WRIST_OVER * this.body.height];
    return { bone: 'hips', point, touch: 0, pole: 52, palm: [0, 0, -1] };
  }

  /** A table stays where it is whatever the back does; what of it is too far is taken as near as the arm goes. */
  private tableAim(S: Side, p: Place, k: ArmKey, posed: ReadonlyMap<string, Mat4>): ArmAim {
    const wrist = vadd(p.point, vscale(sideways(S, k.by ?? [0, 0, 0]), this.body.armLen));
    const o = headOf(frameUnder(this.body, posed, `upper_arm.${S}`));
    const to = vsub(wrist, o);
    const most = Math.sqrt(Math.max(0, (0.97 * this.body.armLen) ** 2 - to[2] ** 2));
    const far = Math.hypot(to[0], to[1]);
    if (far > most) for (const i of [0, 1]) wrist[i] = o[i] + (to[i] * most) / far;
    const a = rad(52);
    const pole = sideways(S, [Math.sin(a), -0.5, -Math.cos(a)]);
    return { wrist, pole, palm: p.palm, bend: 0, thumb: 0, flat: 1 };
  }

  /**
   * Keeps a hand and the forearm behind it out of the top of the table: lifted by what they are in it, or under it.
   */
  private overTable(
    S: Side,
    posed: Map<string, Mat4>,
    rot: Record<string, Vec3>,
    was: ArmAim,
  ): number | null {
    const { table: o } = this.opts;
    if (!o) return null;
    const b = this.body;
    const thick = [WRIST_OVER * b.height, 0.014 * b.height];
    let aim = was;
    let turn: number | null = null;
    for (let pass = 0; pass < 12; pass++) {
      const elbow = headOf(posed.get(`forearm.${S}`)!);
      const hand = posed.get(`hand.${S}`)!;
      const wrist = headOf(hand);
      const tip = transformPoint3(hand, [0, 0.95 * b.handLen, 0]);
      let lift = 0;
      let arm = 0;
      const over = (p: Vec3, r: number): number => {
        const ahead = -p[1] - o.edge;
        if (ahead > o.deep || p[0] < o.right || p[0] > o.left) return 0;
        // before the edge it must be on its way up already
        return Math.max(0, o.top + r + EDGE_SLOPE * Math.min(0, ahead) - p[2]);
      };
      for (let i = 0; i <= 4; i++) {
        const u = i / 4;
        lift = Math.max(
          lift,
          over(vadd(wrist, vscale(vsub(tip, wrist), u)), thick[0] + (thick[1] - thick[0]) * u),
        );
      }
      // (beyond the wrist's own part the elbow must go up for it)
      for (let i = 1; i <= 8; i++) {
        const u = i / 9;
        const p = vadd(elbow, vscale(vsub(wrist, elbow), u));
        arm = Math.max(arm, over(p, 0.02 * b.height) * (1 - u));
      }
      if (lift < 5e-4 && arm < 2e-3) break;
      const pole: Vec3 =
        arm >= 2e-3 ? normalize3(vadd(normalize3(aim.pole), [0.12 * sideSign(S), 0, 0.2])) : aim.pole;
      aim = { ...aim, pole, wrist: vadd(aim.wrist, [0, 0, lift]) };
      turn = solveArm(b, posed, S, aim, rot);
    }
    return turn;
  }

  /** What an arm key aims at with the body as it is. */
  private armAim(
    S: Side,
    k: ArmKey & { past?: { from: ArmKey; share: number } },
    posed: Map<string, Mat4>,
    was: ReadonlyMap<string, Mat4> | null,
    bend: number,
    thumb: number,
  ): ArmAim {
    const b = this.body;
    if (k.past) {
      const { past, ...plain } = k;
      const to = this.armAim(S, plain, posed, was, bend, thumb);
      const from = this.armAim(S, past.from, posed, was, bend, thumb);
      return { ...to, wrist: beyondVec(from.wrist, to.wrist, past.share) };
    }
    let aim: ArmAim;
    let touch = k.touch ?? 0;
    if (k.ground) {
      const L = b.legLen;
      aim = {
        wrist: vadd(vscale(sideways(S, k.ground), L), [0, 0, 0]),
        pole: this.poleOf(S, k.elbow ?? 30, posed),
        palm: this.palmOf(S, k.palm ?? 'in', posed),
        bend,
        thumb,
        flat: k.ground ? 0.8 : 0.3,
      };
    } else if (typeof k.to === 'string') {
      if (k.to === 'hang' || k.to === 'free') {
        aim = this.restAim(S, posed, k.to === 'hang' ? was : null);
        if (k.by) aim.wrist = vadd(aim.wrist, vscale(sideways(S, k.by), b.armLen));
      } else {
        const p = k.to === 'table' ? this.onTable(S) : b.places.get(`${k.to}.${S}`);
        if (!p) throw new Error(`a hand cannot go to '${k.to}' (${HAND_PLACES.join(', ')})`);
        aim =
          k.to === 'table' && this.opts.table ? this.tableAim(S, p, k, posed) : this.placeAim(S, p, k, posed);
        touch = k.touch ?? p.touch;
      }
      if (k.elbow !== undefined) aim.pole = this.poleOf(S, k.elbow, posed);
      if (k.palm !== undefined) aim.palm = this.palmOf(S, k.palm, posed);
    } else {
      const m = deltaOf(b, posed, 'chest');
      // beside a big head a raised hand goes further out
      const beside = b.skull.over * smooth((k.to![2] + 0.1) / 0.5) * smooth((k.to![0] + 0.1) / 0.3);
      const off = turnDir(m, vadd(vscale(sideways(S, k.to!), b.armLen), [sideSign(S) * beside, 0, 0]));
      aim = {
        wrist: vadd(headOf(frameUnder(b, posed, `upper_arm.${S}`)), off),
        pole: this.poleOf(S, k.elbow ?? 20, posed),
        palm: this.palmOf(S, k.palm ?? 'in', posed),
        bend,
        thumb,
        flat: k.ground ? 0.8 : 0.3,
      };
    }
    aim.bend = bend;
    aim.thumb = thumb;
    if (touch > 0) {
      // the wrist stands back from the place by the hand that gets there
      const goal = aim.wrist;
      const rot: Record<string, Vec3> = {};
      let best = { wrist: goal, miss: goal, far: Infinity };
      let step = 0.7;
      for (let i = 0; i < 9; i++) {
        solveArm(b, posed, S, aim, rot);
        const hand = posed.get(`hand.${S}`)!;
        const miss = vsub(goal, transformPoint3(hand, [0, touch * b.handLen, 0]));
        const far = length3(miss);
        // a wrist that gives (`flat`) can throw the hand to and fro about its place: then by half the way
        if (far > best.far) step /= 2;
        else best = { wrist: aim.wrist, miss, far };
        aim = { ...aim, wrist: vadd(best.wrist, vscale(best.miss, step)) };
      }
      aim.mark = { at: goal, touch, share: 1 };
    }
    return aim;
  }

  private poseArm(
    S: Side,
    t: number,
    posed: Map<string, Mat4>,
    rot: Record<string, Vec3>,
    was: ReadonlyMap<string, Mat4> | null,
  ): void {
    const b = this.body;
    const k = this.arms[S];
    const bend = this.num(k.bend, t);
    const thumb = this.num(k.thumb, t);
    const s = spanAt(k.at, t, this.loop) as Span<ArmKey> | null;
    // the shoulder goes up with an arm that lifts
    const own = this.postureAt(t);
    // (the arm of a pose underneath hangs as it was carried there)
    this.carries = was ? null : own;
    const up = this.num(this.shoulders[S], t) + (own?.shrug ?? 0);
    const shoulder = (raise: number) => {
      rot[`shoulder.${S}`] = [rad(raise), 0, rad(-sideSign(S) * (own?.round ?? 0))];
      placeBone(b, posed, `shoulder.${S}`, rot[`shoulder.${S}`]);
    };
    const breath = 0.8 * this.life(t).k * this.life(t).breath;
    shoulder(up + breath);
    const root = () => headOf(frameUnder(b, posed, `upper_arm.${S}`));
    const aimNow = (): ArmAim => {
      if (!s) return { ...this.restAim(S, posed, was), bend: bend + (this.carries?.wrist ?? 0), thumb };
      const at = (x: Knot<ArmKey>) => this.armAim(S, x.v, posed, was, bend, thumb);
      if (s.b === s.c || s.u <= 0) return at(s.b);
      const [B, C] = [at(s.b), at(s.c)];
      const A = s.a === s.b ? B : at(s.a);
      const D = s.d === s.c ? C : at(s.d);
      const o = root();
      const rel = [A, B, C, D].map((x) => vsub(x.wrist, o));
      const mix = (f: (x: ArmAim) => Vec3) => betweenVec(s, f(A), f(B), f(C), f(D));
      const way = betweenVec(s, rel[0], rel[1], rel[2], rel[3]);
      // round the shoulder rather than straight through the body
      const long = betweenVec(
        s,
        [length3(rel[0]), 0, 0],
        [length3(rel[1]), 0, 0],
        [length3(rel[2]), 0, 0],
        [length3(rel[3]), 0, 0],
      )[0];
      const len = length3(way);
      const flat = B.flat + (C.flat - B.flat) * smooth(s.u);
      const wrist =
        len > 0.05 * b.armLen ? vadd(o, vscale(way, (0.7 * long + 0.3 * len) / len)) : vadd(o, way);
      const [m, n] = [B.mark, C.mark];
      const mark =
        m && n
          ? { ...(s.u < 0.5 ? m : n), at: vadd(m.at, vscale(vsub(n.at, m.at), smooth(s.u))) }
          : m
            ? { ...m, share: 1 - smooth(s.u) }
            : n && { ...n, share: smooth(s.u) };
      const pose = { wrist, pole: mix((x) => x.pole), palm: mix((x) => x.palm), bend, thumb, flat };
      return mark ? { ...pose, mark } : pose;
    };
    let aim = aimNow();
    const lift = (w: Vec3) => {
      const d = vsub(w, root());
      const r = length3(d);
      const e = r > 1e-6 ? Math.asin(clamp(d[2] / r, -1, 1)) / DEG : -90;
      return 17 * smooth((e + 10) / 85) * smooth(r / (0.6 * b.armLen));
    };
    const raise = lift(aim.wrist);
    if (raise > 0.3) {
      shoulder(up + breath + raise);
      aim = aimNow();
    }
    const lies = (k: ArmKey) => (typeof k.to === 'string' && k.to !== 'hang' && k.to !== 'free') || !!k.touch;
    const near = !!s && (lies(s.b.v) || lies(s.c.v));
    // a hand on the legs stays there however far the trunk bends over it
    const off = (k: ArmKey) => (typeof k.to === 'string' && LEG_PLACES.has(k.to) ? 0 : 1);
    const free = s ? off(s.b.v) + (off(s.c.v) - off(s.b.v)) * smooth(s.u) : 1;
    const clear = clearTrunk(b, posed, aim.wrist, (near ? 0.014 : 0.026) * b.height);
    aim.wrist = vadd(aim.wrist, vscale(vsub(clear, aim.wrist), free));
    aim.wrist[2] = Math.max(aim.wrist[2], 0.02 * b.height);
    const before = this.lay?.[S];
    if (before)
      aim = {
        ...aim,
        pole: slowed(before.elbow, aim.pole, vsub(aim.wrist, root()), FASTEST_ELBOW * this.step),
        was: before.turn,
        turn: [before.turn, FASTEST_TURN * this.step],
      };
    let turn = solveArm(b, posed, S, aim, rot);
    const give = aim.mark && pointAtMark(b, posed, S, aim.mark);
    if (give) {
      aim = { ...aim, bend: aim.bend + give.bend, thumb: aim.thumb + give.thumb };
      turn = solveArm(b, posed, S, aim, rot);
    }
    if (!near && raise > 3) {
      const hand = posed.get(`hand.${S}`)!;
      const along = (y: number) => transformPoint3(hand, [0, y * b.handLen, 0]);
      const push = clearHead(b, posed, S, [along(-0.4), along(0.1), along(0.6), along(1.05)]);
      if (length3(push) > 1e-5) turn = solveArm(b, posed, S, { ...aim, wrist: vadd(aim.wrist, push) }, rot);
    }
    turn = this.overTable(S, posed, rot, aim) ?? turn;
    if (this.lay) {
      const way = normalize3(vsub(headOf(posed.get(`hand.${S}`)!), root()));
      this.lay[S] = { turn, elbow: across(vsub(headOf(posed.get(`forearm.${S}`)!), root()), way) };
    }
  }

  private poseFingers(S: Side, t: number, rot: Record<string, Vec3>): void {
    const s = spanAt(this.fingers[S], t, this.loop);
    if (!s || !this.body.skeleton) return;
    const B = this.shapeOf(S, s.b.v.shape, s.b.v.amount);
    const C = this.shapeOf(S, s.c.v.shape, s.c.v.amount);
    const u = s.c.ease === 'jump' ? (s.u >= 1 ? 1 : 0) : smooth(s.u);
    for (const bone of Object.keys(B)) {
      const [x, y] = [B[bone], C[bone]];
      rot[bone] = [x[0] + (y[0] - x[0]) * u, x[1] + (y[1] - x[1]) * u, x[2] + (y[2] - x[2]) * u];
    }
  }

  // ---------------------------------------------------------------- whole poses

  /** Matrices of a pose. */
  posedOf(p: BodyPose): Map<string, Mat4> {
    return posedBody(this.body, p);
  }

  /** The body at a second of the clip, and where its wrists are. */
  at(t: number): BodyPose & { posed: Map<string, Mat4> } {
    const base = this.opts.base?.(t) ?? null;
    const was = base ? this.posedOf(base) : null;
    const posed = this.start();
    const rot: Record<string, Vec3> = {};
    let hips: Vec3;
    const legs = !!(this.clip.hips || this.clip.footL || this.clip.footR);
    if (base && (this.opts.upper || !legs)) {
      hips = [...base.hips] as Vec3;
      for (const [bone, r] of Object.entries(base.rot)) rot[bone] = r;
      for (const bone of [
        'hips',
        ...SIDES.flatMap((S) => [`thigh.${S}`, `shin.${S}`, `foot.${S}`, `toe.${S}`]),
      ])
        if (was!.has(bone)) posed.set(bone, was!.get(bone)!);
    } else hips = this.poseLegs(t, posed, rot);
    this.poseBack(t, posed, rot, base);
    this.poseHead(t, posed, rot, base ? { pose: base, posed: was! } : null);
    // a hand on the other elbow comes after it
    const order: Side[] = this.clip.armL?.some((k) => k.to === 'elbow') ? ['R', 'L'] : ['L', 'R'];
    for (const S of order) this.poseArm(S, t, posed, rot, was);
    for (const S of SIDES) this.poseFingers(S, t, rot);
    return { rot, hips, posed };
  }

  /** The body at evenly spaced times, with hands that trail behind what moves them. */
  sample(times: readonly number[], dt: number): BodyPose[] {
    this.lay = {};
    this.step = dt;
    const frames = times.map((t, i) => {
      this.now =
        i && times[i] === times[i - 1]
          ? (this.now ?? times[i - 1]) + dt
          : (this.now ?? t) + (i ? t - times[i - 1] : 0);
      return this.at(t);
    });
    this.now = null;
    this.lay = null;
    const b = this.body;
    for (const S of SIDES) {
      if (!this.clip[`arm${S}`]) continue;
      const wrists = frames.map((f) => headOf(f.posed.get(`hand.${S}`)!));
      const n = wrists.length;
      const speed = wrists.map((w, i): Vec3 => {
        const [p, q] = [wrists[Math.max(0, i - 1)], wrists[Math.min(n - 1, i + 1)]];
        const span = (Math.min(n - 1, i + 1) - Math.max(0, i - 1)) * dt;
        return span > 0 ? vscale(vsub(q, p), 1 / span) : [0, 0, 0];
      });
      let lag: Vec3 = [0, 0, 0];
      const keep = Math.exp(-dt / 0.055);
      frames.forEach((f, i) => {
        lag = vadd(vscale(lag, keep), vscale(speed[i], 1 - keep));
        const s = spanAt(this.arms[S].at, times[i], this.loop);
        const touches = (k?: Knot<ArmKey>) =>
          !!k && k.v.to !== 'hang' && k.v.to !== 'free' && (typeof k.v.to === 'string' || !!k.v.touch);
        const free = s && touches(s.b) && touches(s.c) ? 0.15 : s && (touches(s.c) || touches(s.b)) ? 0.6 : 1;
        const m = f.posed.get(`hand.${S}`)!;
        const sign = sideSign(S);
        const palm: Vec3 = vscale([m[0], m[1], m[2]], -sign);
        const thumb: Vec3 = vscale([m[8], m[9], m[10]], -1);
        const k = (free * 15) / b.height;
        const bend = clamp(-k * dot3(lag, palm), -26, 26);
        const dev = clamp(-0.6 * k * dot3(lag, thumb), -16, 16);
        if (Math.abs(bend) + Math.abs(dev) < 0.05) return;
        const bone = `hand.${S}`;
        f.rot[bone] = eulerOf(multiply4(rotEuler(f.rot[bone]), rotEuler([rad(-dev), 0, rad(sign * bend)])));
      });
    }
    return frames;
  }
}

/** Matrices of a pose (character space). */
export function posedBody(b: ActBody, p: BodyPose): Map<string, Mat4> {
  const posed = new Map<string, Mat4>();
  for (const [bone, parent] of b.parent) if (!parent) posed.set(bone, b.rest.get(bone)!);
  for (const bone of b.arm.bones) {
    if (posed.has(bone.name) || !b.parent.get(bone.name) || !posed.has(b.parent.get(bone.name)!)) continue;
    const loc = bone.name === 'hips' ? turnDir(b.inv.get('hips')!, p.hips) : ([0, 0, 0] as Vec3);
    placeBone(b, posed, bone.name, p.rot[bone.name] ?? [0, 0, 0], loc);
  }
  return posed;
}
