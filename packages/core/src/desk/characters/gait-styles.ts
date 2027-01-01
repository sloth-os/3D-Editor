import type { Vec3 } from '../../math/types';
import { HABIT_STYLES, type HabitStyle } from '../../character/habit-spec';
import { DEG, SIDES, sideSign } from './rig';
import { HUMAN_GAITS, type BodyAt, type GaitBody, type GaitDef, type LegTiming } from './gait';

/*
 * How somebody walks: who they are and how they feel. A style is an entry of numbers laid over the walk and the run of
 * a film figure: what is multiplied (speed, length of the step, swing of the arms …) and what is added (lean, chin,
 * shoulders …), by an amount of 0 to 1.5; several go together (old and sad). The feet stay where the footsteps are:
 * all of this is solved by the legs like the plain walk (locomotion.ts). The same numbers without the steps are the
 * posture somebody stands and sits in (clips/act/posture.ts).
 */

export { HABIT_STYLES as WALK_STYLES };
export type WalkStyle = HabitStyle;

/** Styles that go together, each with its amount (0 to 1.5). */
export type StyleMix = Readonly<Partial<Record<WalkStyle, number>>>;

export const MOST_STYLE = 1.5;
/** The amounts of all styles of somebody together. */
const MOST_TOGETHER = 1.8;

/** The numbers of a walk a style can change, those of the legs and those of the body. */
type Numbers = Omit<LegTiming, 'arc' | 'toeOut' | 'duty' | 'mid' | 'heelEnd' | 'toeStart'> & {
  speed: number;
  stride: number;
  drop: number;
  width: number;
  toeOut: number;
  heelUp: number;
  arc: number;
  jitter: number;
  wander: number;
  /** Eighths of the cycle a foot stands longer. */
  stay: number;
} & Omit<GaitBody, 'heights'>;

export interface WalkStyleDef {
  /** What one sees. */
  about: string;
  /** Times what the plain walk has. */
  times: Partial<Numbers>;
  /** Added to it (degrees; lengths as fractions of the leg). */
  plus: Partial<Numbers>;
  /** Added to that on a seat, where the legs carry nothing. */
  seated?: Partial<Pick<GaitBody, 'tuck' | 'lean' | 'curl' | 'chin'>>;
  /** Standing about: how quickly the weight goes from leg to leg, and how far (1: as the clip has it). */
  idle: readonly [pace: number, size: number];
}

/** The body of a film figure in a plain walk: weight over each leg, shoulders against the hips, wrists that trail. */
const WALK_BODY: GaitBody = {
  shift: 0.026,
  list: 4.5,
  turn: 4.5,
  bounce: 0.012,
  twist: 7,
  roll: 1.6,
  tuck: 0,
  lean: 2.5,
  curl: 0,
  poke: 1,
  chin: 1,
  nod: 0.8,
  loll: 0,
  shrug: 0,
  round: 0,
  swing: 19,
  ahead: -1,
  out: 6,
  inward: 0,
  elbow: 13,
  pump: 14,
  wrist: 4,
  drag: 9,
  sway: 0,
  sore: 0,
};

const RUN_BODY: GaitBody = {
  ...WALK_BODY,
  shift: 0.012,
  list: 4,
  turn: 7,
  bounce: 0.035,
  twist: 12,
  roll: 2,
  lean: 10,
  poke: 3,
  swing: 36,
  ahead: -4,
  out: 9,
  inward: 12,
  elbow: 84,
  pump: 12,
  drag: 7,
};

export const WALK_STYLE_DEFS: Readonly<Record<WalkStyle, WalkStyleDef>> = {
  old: {
    about: 'Short steps on bent knees, the back round, the head forward, feet wide and hardly lifted.',
    times: {
      speed: 0.54,
      stride: 0.62,
      lift: 0.4,
      contactPitch: 0.35,
      liftPitch: 0.62,
      swing: 0.6,
      twist: 0.6,
    },
    plus: {
      drop: 0.07,
      width: 0.22,
      toeOut: 9,
      stay: 0.7,
      shift: 0.026,
      tuck: 9,
      lean: 11,
      curl: 25,
      poke: 24,
      chin: 0,
      round: 8,
      elbow: 20,
      ahead: 3,
      inward: 8,
      roll: 2.5,
      wrist: 6,
      jitter: 0.004,
      list: 2,
    },
    seated: { tuck: 7, lean: 4 },
    idle: [0.6, 0.8],
  },
  child: {
    about: 'Quick and springy, arms flying out, the head bobbing along.',
    times: { speed: 1.16, stride: 1.05, lift: 1.5, kick: 1.3, swing: 1.45, twist: 1.4, liftPitch: 1.05 },
    plus: {
      bounce: 0.036,
      width: 0.1,
      lean: 2,
      chin: -4,
      nod: 4,
      loll: 4.5,
      out: 16,
      elbow: 10,
      shrug: 2,
      jitter: 0.012,
      wrist: -12,
    },
    seated: { curl: 5 },
    idle: [1.7, 1.5],
  },
  tired: {
    about: 'Drags along: the weight falls onto each leg, arms dangle, the head hangs forward.',
    times: {
      speed: 0.6,
      stride: 0.74,
      lift: 0.5,
      contactPitch: 0.55,
      liftPitch: 0.85,
      swing: 0.75,
      twist: 0.8,
    },
    plus: {
      drop: 0.045,
      shift: 0.045,
      list: 5.5,
      bounce: 0.012,
      roll: 6.5,
      stay: 0.4,
      tuck: 5,
      lean: 8,
      curl: 15,
      poke: 12,
      chin: 17,
      nod: 2.5,
      loll: 4,
      shrug: -6,
      round: 12,
      ahead: 7,
      elbow: -8,
      drag: 14,
      width: 0.1,
    },
    seated: { tuck: 17, lean: 2, curl: 6 },
    idle: [0.65, 1.25],
  },
  sad: {
    about: 'Slow, folded in on itself: face to the ground, shoulders let go, arms that hardly swing.',
    times: {
      speed: 0.58,
      stride: 0.66,
      lift: 0.55,
      contactPitch: 0.6,
      liftPitch: 0.8,
      swing: 0.28,
      twist: 0.45,
    },
    plus: {
      drop: 0.028,
      bounce: -0.005,
      tuck: 4,
      lean: 3,
      curl: 20,
      poke: 10,
      chin: 30,
      shrug: -3,
      round: 16,
      ahead: 9,
      out: -3,
      elbow: -3,
      inward: 8,
      drag: -3,
      stay: 0.3,
    },
    seated: { tuck: 6, lean: 12, curl: 4 },
    idle: [0.55, 0.7],
  },
  proud: {
    about: 'Chest out, chin up, long unhurried steps, arms that take their room.',
    times: { speed: 0.92, stride: 1.08, swing: 1.2, twist: 1.35, contactPitch: 1.15 },
    plus: {
      tuck: -6,
      lean: -6,
      curl: -13,
      poke: -5,
      chin: -11,
      round: -12,
      shrug: -2,
      out: 13,
      elbow: 17,
      ahead: -6,
      toeOut: 8,
      bounce: 0.008,
      roll: 3,
      list: 1,
      wrist: -6,
      inward: 6,
    },
    seated: { tuck: -3 },
    idle: [0.8, 0.8],
  },
  angry: {
    about: 'Hard long steps, the head down between raised shoulders, bent arms that punch.',
    times: { speed: 1.42, stride: 1.1, swing: 1.35, twist: 1.7, lift: 1.3, liftPitch: 0.9, turn: 1.3 },
    plus: {
      width: 0.25,
      lean: 11,
      curl: 5,
      poke: 8,
      chin: 9,
      shrug: 11,
      round: 7,
      elbow: 40,
      out: 13,
      inward: 14,
      bounce: 0.01,
      nod: 1.5,
      drag: -5,
      wrist: 8,
      drop: 0.012,
      roll: 2.5,
    },
    seated: { lean: 9 },
    idle: [1.5, 1.1],
  },
  happy: {
    about: 'A spring in every step, up on the toes, chin up, loose swinging arms.',
    times: { speed: 1.1, stride: 1.04, swing: 1.55, twist: 1.3, lift: 1.25, liftPitch: 1.12, list: 1.25 },
    plus: {
      bounce: 0.04,
      lean: -2.5,
      curl: -7,
      poke: -2,
      chin: -9,
      loll: 7,
      nod: 1.5,
      round: -5,
      out: 10,
      elbow: 10,
      roll: 3,
      drag: 7,
      wrist: -6,
      heelUp: 5,
    },
    seated: { lean: 3 },
    idle: [1.35, 1.4],
  },
  sneaky: {
    about:
      'High careful steps on the toes with bent knees, the back bent forward, hands held before the chest.',
    times: { speed: 0.36, stride: 0.82, swing: 0.25, twist: 0.5, kick: 1, liftPitch: 0.8, turn: 0.6 },
    plus: {
      contactPitch: -44,
      heelUp: 17,
      lift: 0.3,
      drop: 0.1,
      lean: 18,
      curl: 13,
      poke: 20,
      chin: -2,
      shrug: 8,
      round: 8,
      ahead: 26,
      elbow: 62,
      pump: -8,
      inward: 16,
      out: 10,
      wrist: 38,
      bounce: 0.008,
      shift: 0.014,
      width: 0.1,
      kick: -0.3,
    },
    seated: { lean: 4 },
    idle: [1.1, 0.9],
  },
  limp: {
    about:
      'One leg hurts: quickly off it, the body dipping over it; the other one strides and takes the weight.',
    times: { speed: 0.64, stride: 0.78, swing: 0.75 },
    plus: { sore: 1.15, lean: 4, chin: 5, out: 4, elbow: 6, shrug: 1 },
    idle: [0.9, 1.3],
  },
  drunk: {
    about: 'Goes in waves: feet wide and anywhere, the body swaying after them, arms out for balance.',
    times: { speed: 0.72, stride: 0.88, twist: 1.2, swing: 0.9, liftPitch: 0.85 },
    plus: {
      wander: 0.11,
      jitter: 0.045,
      sway: 12,
      width: 0.55,
      toeOut: 11,
      shift: 0.035,
      arc: 0.07,
      loll: 5,
      chin: 7,
      poke: 7,
      curl: 5,
      out: 17,
      elbow: 12,
      drop: 0.03,
      drag: 12,
      roll: 4,
      round: 5,
      wrist: -8,
    },
    seated: { tuck: 12, lean: 4 },
    idle: [0.85, 2.4],
  },
  heavy: {
    about: 'Rolls from one wide-set foot to the other, leaning back against the weight in front.',
    times: { speed: 0.8, stride: 0.82, lift: 0.75, swing: 0.95, list: 0.5, liftPitch: 0.8 },
    plus: {
      width: 0.85,
      toeOut: 15,
      shift: 0.055,
      roll: 9,
      arc: 0.09,
      tuck: -5,
      lean: -7,
      curl: 2,
      chin: 4,
      poke: 2,
      out: 20,
      elbow: 12,
      inward: 14,
      bounce: 0.004,
      loll: 1.5,
      ahead: 2,
      drop: 0.012,
    },
    seated: { tuck: 8, lean: 4 },
    idle: [0.75, 1.2],
  },
  march: {
    about: 'In step: knees up, straight arms swung high, back and head like a post.',
    times: {
      speed: 1.02,
      stride: 0.84,
      kick: 1,
      twist: 0.35,
      shift: 0.5,
      list: 0.3,
      turn: 0.5,
      liftPitch: 0.7,
    },
    plus: {
      lift: 0.3,
      swing: 26,
      ahead: 7,
      elbow: -14,
      pump: -12,
      lean: -4,
      curl: -9,
      poke: -5,
      chin: -4,
      round: -10,
      drag: -10,
      wrist: -4,
      out: -2,
      bounce: 0.006,
      nod: -0.8,
      tuck: -2,
      kick: -0.34,
    },
    idle: [0.5, 0.3],
  },
  skip: {
    about: 'A hop on every step: one knee up, the body off the ground, arms swinging wide.',
    times: { swing: 1.9, twist: 1.5 },
    plus: {
      lean: 1,
      chin: -6,
      curl: -5,
      out: 18,
      elbow: 20,
      loll: 6,
      roll: 1.5,
      wrist: -8,
      drag: 6,
      list: -2,
    },
    idle: [1.5, 1.3],
  },
  light: {
    about: 'Set down one foot before the other, on the balls of the feet, narrow and upright like a dancer.',
    times: { speed: 0.98, stride: 0.94, contactPitch: 0.45, liftPitch: 1.1, swing: 0.95, twist: 0.9 },
    plus: {
      width: -0.55,
      list: 5.5,
      shift: 0.012,
      heelUp: 4,
      lean: -3,
      curl: -7,
      poke: -4,
      chin: -5,
      round: -7,
      out: 3,
      elbow: 5,
      drag: 8,
      wrist: -18,
      turn: 4,
      toeOut: 5,
      bounce: 0.006,
    },
    idle: [0.9, 1.1],
  },
  cold: {
    about: 'Small quick steps, arms wrapped round the body, chin in the collar, shoulders up.',
    times: {
      speed: 0.98,
      stride: 0.68,
      swing: 0.08,
      twist: 0.5,
      lift: 0.7,
      contactPitch: 0.6,
      liftPitch: 0.7,
    },
    plus: {
      width: -0.2,
      drop: 0.022,
      lean: 5,
      curl: 15,
      poke: 4,
      chin: 14,
      shrug: 15,
      round: 20,
      ahead: 21,
      out: -4,
      inward: 62,
      elbow: 84,
      pump: -14,
      drag: -9,
      wrist: 14,
      toeOut: -5,
    },
    seated: { lean: 9 },
    idle: [1.9, 0.8],
  },
  afraid: {
    about: 'Small steps ready to run back, drawn back and down, hands up before the chest.',
    times: {
      speed: 0.6,
      stride: 0.66,
      swing: 0.12,
      twist: 0.4,
      contactPitch: 0.2,
      liftPitch: 0.8,
      lift: 0.9,
    },
    plus: {
      drop: 0.085,
      width: -0.05,
      tuck: 8,
      lean: -9,
      curl: 20,
      poke: -2,
      chin: 2,
      shrug: 15,
      round: 16,
      ahead: 34,
      inward: 30,
      elbow: 96,
      pump: -14,
      wrist: -28,
      out: 3,
      heelUp: 5,
      sway: 2,
      stay: 0.4,
    },
    seated: { lean: 14, tuck: -6 },
    idle: [1.5, 0.6],
  },
};

/** What is known of a mix: styles there are, amounts within their limits, none of nothing. */
export function cleanMix(mix: StyleMix | null | undefined): StyleMix {
  const out: Partial<Record<WalkStyle, number>> = {};
  for (const s of HABIT_STYLES) {
    const a = mix?.[s];
    if (typeof a === 'number' && Number.isFinite(a) && a > 0.005) out[s] = Math.min(MOST_STYLE, a);
  }
  return out;
}

/** Styles over each other: each at the larger of its amounts, all together no more than a body carries. */
export function joinMixes(...mixes: readonly (StyleMix | null | undefined)[]): StyleMix {
  const out: Partial<Record<WalkStyle, number>> = {};
  for (const m of mixes)
    for (const [s, a] of Object.entries(cleanMix(m)))
      out[s as WalkStyle] = Math.max(out[s as WalkStyle] ?? 0, a);
  const all = Object.values(out).reduce((n, a) => n + a, 0);
  const k = all > MOST_TOGETHER ? MOST_TOGETHER / all : 1;
  return Object.fromEntries(Object.entries(out).map(([s, a]) => [s, a * k]));
}

/** Between two mixes. */
export function betweenMixes(a: StyleMix, b: StyleMix, u: number): StyleMix {
  return cleanMix(
    Object.fromEntries(HABIT_STYLES.map((s) => [s, (a[s] ?? 0) + ((b[s] ?? 0) - (a[s] ?? 0)) * u])),
  );
}

/** A number of the walk with the styles of a mix over it. */
function styledNumber(name: keyof Numbers, plain: number, mix: StyleMix): number {
  let times = 1;
  let plus = 0;
  for (const [s, a] of Object.entries(mix)) {
    const d = WALK_STYLE_DEFS[s as WalkStyle];
    times *= Math.pow(d.times[name] ?? 1, a);
    plus += a * (d.plus[name] ?? 0);
  }
  return plain * times + plus;
}

/** As far as a body bends, however many styles ask for it (degrees). */
function withinReach(b: GaitBody): GaitBody {
  return {
    ...b,
    lean: clamp(b.lean, -14, 26),
    curl: clamp(b.curl, -16, 34),
    poke: clamp(b.poke, -10, 30),
    chin: clamp(b.chin, -18, 40),
    shrug: clamp(b.shrug, -8, 20),
    round: clamp(b.round, -18, 30),
    tuck: clamp(b.tuck, -14, 30),
    swing: clamp(b.swing, 0, 62),
    inward: clamp(b.inward, -20, 75),
  };
}

const BODY_KEYS = Object.keys(WALK_BODY) as (keyof Omit<GaitBody, 'heights'>)[];

/** How somebody carries themself without steps: the body's numbers over a plain figure, and the legs they stand on. */
export interface PostureNumbers extends Omit<GaitBody, 'heights'> {
  drop: number;
  width: number;
  toeOut: number;
}

/** What posture a mix has standing (`seat` 0), on a seat (1), or between the two; null for somebody like anybody. */
export function postureNumbers(mix: StyleMix, seat = 0): PostureNumbers | null {
  const styles = Object.entries(cleanMix(mix)) as [WalkStyle, number][];
  if (!styles.length) return null;
  const over = (k: keyof Numbers): number =>
    styles.reduce((n, [s, a]) => n + a * (WALK_STYLE_DEFS[s].plus[k] ?? 0), 0);
  const on = (k: 'tuck' | 'lean' | 'curl' | 'chin'): number =>
    seat * styles.reduce((n, [s, a]) => n + a * (WALK_STYLE_DEFS[s].seated?.[k] ?? 0), 0);
  const body = Object.fromEntries(BODY_KEYS.map((k) => [k, over(k)])) as unknown as GaitBody;
  for (const k of ['tuck', 'lean', 'curl', 'chin'] as const) body[k] += on(k);
  // somebody who stands does not lean into where they go
  body.lean -= (1 - seat) * 0.35 * Math.max(0, body.lean);
  const fits = withinReach(body);
  return { ...fits, drop: clamp(0.6 * over('drop'), 0, 0.12), width: over('width'), toeOut: over('toeOut') };
}

/** How quickly and how far the weight of somebody who stands about goes from leg to leg. */
export function idleOf(mix: StyleMix): { pace: number; size: number } {
  let [pace, size] = [1, 1];
  for (const [s, a] of Object.entries(mix)) {
    pace *= Math.pow(WALK_STYLE_DEFS[s as WalkStyle].idle[0], a);
    size *= Math.pow(WALK_STYLE_DEFS[s as WalkStyle].idle[1], a);
  }
  return { pace: clamp(pace, 0.4, 2.2), size: clamp(size, 0.3, 2.6) };
}

const clamp = (v: number, a: number, b: number): number => Math.max(a, Math.min(b, v));

/** Half the width of a film figure's steps, as a share of the distance of its hip joints. */
const STEP_WIDTH = { walk: 0.58, run: 0.4 } as const;

/** The landings of somebody who skips: a step, a hop on the same foot, and on to the other (a cycle of 16). */
const SKIP_GRID = 16;
const SKIP: Partial<GaitDef> = {
  grid: SKIP_GRID,
  duty: 4 / 16,
  mid: 2 / 16,
  heelEnd: 0,
  toeStart: 1 / 16,
  contactPitch: -8 * DEG,
  liftPitch: 48 * DEG,
  lift: 0.42,
  kick: -0.28,
  drop: 0.012,
  heelUp: 8 * DEG,
  speed: 2.05,
  stride: 1.02,
  landings: [
    { at: 0, duty: 4 / 16, mid: 2 / 16 },
    { at: 7 / 16, duty: 3 / 16, mid: 1.5 / 16, lift: 0.05, kick: 0 },
  ],
};
/** Off the ground from the 4th to the 7th sixteenth, and again half a cycle on. */
const SKIP_HEIGHTS: readonly (readonly [number, number])[] = [0, 0.5].flatMap((p) => [
  [p + 1.3 / 16, -0.06] as const,
  [p + 5.5 / 16, 0.11] as const,
]);

/** A walk or a run with a mix of styles over it: what moveActor plans and keys. */
export function styledGait(plain: GaitDef, mix: StyleMix, seed = 0): GaitDef {
  if (plain.name !== 'walk' && plain.name !== 'run') return plain;
  const name = plain.name;
  const body0 = name === 'run' ? RUN_BODY : WALK_BODY;
  const n = (k: keyof Numbers, v: number) => styledNumber(k, v, mix);
  const skips = name === 'walk' ? Math.min(1, mix.skip ?? 0) : 0;
  const base: GaitDef = skips > 0 ? { ...plain, ...SKIP } : plain;
  const raw = { ...body0 };
  for (const k of BODY_KEYS) raw[k] = n(k, body0[k]);
  const body = withinReach(raw);
  body.elbow = clamp(body.elbow, 3, 125);
  if (skips > 0) body.heights = SKIP_HEIGHTS.map(([p, h]) => [p, h * (0.5 + 0.5 * skips)]);
  const g: GaitDef = {
    ...base,
    speed: n('speed', base.speed),
    stride: n('stride', base.stride),
    lift: clamp(n('lift', base.lift), 0.02, 0.5),
    kick: n('kick', base.kick),
    contactPitch: clamp(n('contactPitch', base.contactPitch / DEG), -32, 30) * DEG,
    liftPitch: clamp(n('liftPitch', base.liftPitch / DEG), 12, 70) * DEG,
    drop: clamp(n('drop', base.drop), 0, 0.17),
    bob: 0,
    width: clamp(n('width', STEP_WIDTH[name]), 0.08, 1.5),
    toeOut: clamp(n('toeOut', 5), -12, 32) * DEG,
    heelUp: clamp(n('heelUp', (base.heelUp ?? 0) / DEG), 0, 26) * DEG,
    arc: n('arc', 0),
    jitter: n('jitter', 0.002),
    wander: n('wander', 0),
    body,
    seed,
  };
  if (skips > 0) return g;
  // a foot of somebody slow stands for six eighths of the cycle
  const stay = n('stay', 0);
  if (name === 'walk' && stay >= 0.5) {
    g.duty = 6 / 8;
    g.mid = 0.3;
    g.toeStart = 4 / 8;
  }
  const sore = mix.limp ?? 0;
  if (name === 'walk' && sore > 0.25) {
    // the right leg stands half a cycle and no longer; the left one takes over an eighth early and keeps the weight
    g.offsets = { L: 7 / 8, R: 4 / 8 };
    g.legs = {
      L: { duty: 6 / 8, mid: 3 / 8, toeStart: 4 / 8 },
      R: {
        duty: 4 / 8,
        mid: 2 / 8,
        toeStart: 3 / 8,
        heelEnd: 0,
        contactPitch: 0,
        liftPitch: 0.45 * g.liftPitch,
        lift: 0.5 * g.lift,
        kick: 0,
        arc: (g.arc ?? 0) + 0.05 * sore,
        toeOut: (g.toeOut ?? 0) + 9 * sore * DEG,
      },
    };
  }
  return g;
}

/** What a leg of a gait does: the gait's numbers with its own over them. */
export const legGait = (g: GaitDef, leg: string): GaitDef => (g.legs?.[leg] ? { ...g, ...g.legs[leg] } : g);

const frac = (x: number): number => x - Math.floor(x);
/** A number of −1 … 1 for a whole number and a seed. */
export function dice(seed: number, i: number): number {
  let h = Math.imul((Math.floor(seed * 4294967296) ^ Math.imul(i | 0, 0x9e3779b1)) >>> 0, 0x85ebca6b) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35) >>> 0;
  return ((h ^ (h >>> 16)) >>> 0) / 2147483648 - 1;
}

/** Goes smoothly from one value of a cycle to the next: still at each. */
function wave(knots: readonly (readonly [number, number])[], phi: number): number {
  const p = frac(phi);
  const list = knots.map(([x, v]) => [frac(x), v] as const).sort((a, b) => a[0] - b[0]);
  const i = list.findLastIndex(([x]) => x <= p);
  const a = i < 0 ? list[list.length - 1] : list[i];
  const b = list[(i + 1) % list.length];
  const from = i < 0 ? a[0] - 1 : a[0];
  const to = b[0] > from ? b[0] : b[0] + 1;
  const u = to > from ? (p - from) / (to - from) : 0;
  return a[1] + (b[1] - a[1]) * 0.5 * (1 - Math.cos(Math.PI * u));
}

/** Whether the body goes by more than the few numbers of the plain gaits. */
export const hasBody = (g: GaitDef): boolean => !!(g.body ?? g.sampled);

/** How a figure's body goes at a phase of a gait with a body (GaitDef.body, or sampled from a clip). */
export function styledBody(g: GaitDef, phi: number): BodyAt {
  if (g.sampled) return g.sampled(phi);
  const b = g.body!;
  const seed = g.seed ?? 0;
  const [L, R] = ['L', 'R'].map((s) => {
    const d = legGait(g, s);
    const at = g.offsets[s] ?? 0;
    return { lands: at, middle: at + (g.landings ? 4.5 / SKIP_GRID : d.duty / 2) };
  });
  const turnings = (l: number, r: number, later = 0) =>
    wave(
      [
        [l + later, 1],
        [r + later, -1],
      ],
      phi,
    );
  /** 1: on the left leg, −1: on the right one. */
  const on = turnings(L.middle, R.middle, 0.02);
  const falls = turnings(L.middle, R.middle, -0.06);
  /** 1: the left leg ahead. */
  const ahead = (later: number) => turnings(L.lands, R.lands, later);
  const c = ahead(0);
  // no two steps are quite the same
  const step = Math.floor(2 * phi);
  const u = frac(2 * phi);
  const life = 1 + 0.07 * (dice(seed, step) * (1 - u) + dice(seed, step + 1) * u);
  const slow = (rate: number, k: number) => Math.sin(2 * Math.PI * (rate * phi + dice(seed, 900 + k)));
  const lurch = b.sway * (0.6 * slow(0.31, 1) + 0.4 * slow(0.53, 2));
  const pitchSway = b.sway * (0.35 * slow(0.27, 3) + 0.3 * slow(0.61, 4));
  // the sore leg takes the weight: down and over it, and quickly off again
  const sore =
    b.sore *
    wave(
      [
        [R.lands - 0.02, 0],
        [R.middle - 0.06, 1],
        [R.lands + 0.5, 0],
      ],
      phi,
    );

  const twice = wave(
    [
      [L.lands + 0.08, -1],
      [L.middle + 0.05, 1],
      [R.lands + 0.08, -1],
      [R.middle + 0.05, 1],
    ],
    phi,
  );
  const up = (b.heights ? wave(b.heights, phi) : b.bounce * twice * life) - 0.06 * sore;
  const side = b.shift * on + 0.006 * lurch - 0.02 * sore;

  const list = b.list * falls - 6 * sore;
  const turn = b.turn * c;
  const twist = b.twist * ahead(0.03) * life;
  // the shoulders lie lower over the leg that stands, and lag behind what the hips do
  const roll = b.roll * turnings(L.middle, R.middle, 0.05) + lurch - 10 * sore;
  const bend = 0.18 * b.nod * -twice;
  const lean = b.lean + pitchSway + 5 * sore;
  const curl = b.curl + bend;
  const rot: Record<string, Vec3> = {};
  const r = (x: number, y: number, z: number): Vec3 => [x * DEG, y * DEG, z * DEG];
  rot.hips = r(-b.tuck, -turn, -list);
  rot.spine = r(0.6 * lean + 0.15 * curl + 0.5 * b.tuck, 0.45 * (twist + turn), 0.55 * list + 0.4 * roll);
  rot.chest = r(0.4 * lean + 0.85 * curl, 0.55 * (twist + turn), 0.45 * list + 0.6 * roll);
  const pitch = lean + curl - 0.5 * b.tuck;
  // the face stays level and ahead whatever the back does, and then does what it does
  const face =
    b.chin +
    b.nod *
      wave(
        [
          [L.lands + 0.14, 1],
          [L.middle + 0.11, -1],
          [R.lands + 0.14, 1],
          [R.middle + 0.11, -1],
        ],
        phi,
      );
  const loll = b.loll * turnings(L.middle, R.middle, 0.12) + 0.7 * b.sway * slow(0.31, 1.2);
  rot.neck = r(b.poke - 0.25 * pitch, -0.4 * twist, -0.4 * 0.85 * roll + 0.4 * loll);
  rot.head = r(face - 0.75 * pitch - b.poke, -0.6 * twist, -0.6 * 0.85 * roll + 0.6 * loll);
  for (const s of SIDES) {
    const k = sideSign(s);
    // the arm goes ahead with the other leg; the forearm and the hand come after it
    const goes = (later: number) => -k * ahead(later);
    const off = b.sway * 0.8 * slow(0.47, s === 'L' ? 5 : 6);
    rot[`shoulder.${s}`] = r(b.shrug, 0, -k * (b.round + 0.16 * b.swing * goes(0.02)));
    rot[`upper_arm.${s}`] = r(
      -(b.swing * life * goes(0.03) + b.ahead) - 0.9 * pitch,
      k * b.inward,
      -k * (b.out + off) - 0.5 * roll,
    );
    const fore = Math.max(-0.35, goes(0.1));
    rot[`forearm.${s}`] = r(-Math.max(2, b.elbow + b.pump * fore), 0, 0);
    // what trails bends back as the arm swings on
    const speed = ahead(0.03 + 0.25 - 0.09) * -k;
    rot[`hand.${s}`] = r(-b.wrist + b.drag * speed, 0, 0);
  }
  return { rot, side, up };
}

/** The plain walk of a film figure. */
export const filmWalk = (seed = 0): GaitDef => styledGait(HUMAN_GAITS.walk, {}, seed);

/** How fast a mix walks, by the plain walk. */
export const walkPace = (mix: StyleMix): number => clamp(styledNumber('speed', 1, cleanMix(mix)), 0.3, 1.5);
