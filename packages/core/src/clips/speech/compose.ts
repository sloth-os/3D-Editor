import { faceChance } from '../../character/face-track';
import type { Side } from '../../desk/characters/rig';
import type { Vec3 } from '../../math/types';
import type { ArmKey, ChestKey, HandKey, HeadKey, HumanClip, ShoulderKey } from '../act/types';
import { strokeOf } from './strokes';
import type { Stroke, StrokeBody, StrokeHand, StrokePlace } from './types';

/*
 * Strokes at their seconds become one clip: a hand that has nothing to do lies where the pose under it has it, goes
 * from one stroke to the next without coming down when that follows at once, and head and chest go along with all of
 * them. The clip is made for one moment of one figure and is played like those of the library.
 */

/** A stroke and the second its word is said at. */
export interface StrokeAt {
  stroke: string;
  /** Seconds from the start of the clip to the word. */
  t: number;
  /** The hand that leads. */
  hand: Side;
  /** How large (1 as written) and how quick. */
  size?: number;
  tempo?: number;
  /** Seconds it stays, instead of its own. */
  stays?: number;
  /** Where it points: [out, forward, up] from the shoulder of the hand that leads, any length. */
  way?: Vec3;
  /** Fingers that are counted. */
  count?: number;
}

export interface SpeechClipOptions {
  seconds: number;
  /** There is a table before them. */
  table?: boolean;
  /** How the fingers are while a hand lies still. */
  rest?: HandKey['shape'];
  /** Farther than this from the shoulder no hand goes (arm lengths): somebody, or something, is there. */
  reach?: number;
}

/** What a stroke of this size starts from: a hand held low before the body. */
const LOW: Vec3 = [0.14, 0.34, -0.58];
const clamp = (v: number, a: number, b: number): number => Math.max(a, Math.min(b, v));
/** Two strokes of a hand nearer than this go over into each other (s). */
const GOES_ON_S = 0.75;
/** A hand that is going back is off its place for so long at least (s). */
const LEAST_S = 0.12;
/** Seconds between two turns of what is done again and again. */
const ROUND_S = 0.55;
/** Seconds between the keys of head and chest. */
const STEP_S = 1 / 12;

interface Times {
  from: number;
  ready: number;
  at: number;
  leaves: number;
  to: number;
}

/** When a stroke sets off, is ready, strikes, leaves and is over. */
export function strokeTimes(s: Stroke, b: Pick<StrokeAt, 't' | 'tempo' | 'stays'>): Times {
  const k = 1 / clamp(b.tempo ?? 1, 0.5, 2);
  const comes = s.comes * k;
  const stays = b.stays ?? s.stays * k;
  return {
    // what strikes hard is lifted without haste before it
    from: b.t - comes - (s.hard ? 0.12 : 0),
    ready: b.t - Math.max(s.hard ? 0.2 : 0.13, comes * 0.5),
    at: b.t,
    leaves: b.t + stays,
    to: b.t + stays + s.goes * k,
  };
}

/** Over a table the hands play so much higher (arm lengths). */
const OVER_TABLE = 0.09;

function sized(p: StrokePlace, size: number, reach: number, up: number): StrokePlace {
  if (typeof p.to === 'string' || !p.to) {
    const [x, y, z] = (p.by ?? [0, 0, 0]).map((v) => v * size);
    return p.by || (up && p.to === 'middle') ? { ...p, by: [x, y, z + (p.to === 'middle' ? up : 0)] } : p;
  }
  const to = p.to.map((v, i) => LOW[i] + (v - LOW[i]) * size) as Vec3;
  to[2] += up;
  const far = Math.hypot(...to);
  const k = far > reach ? reach / far : 1;
  return { ...p, to: to.map((v) => v * k) as Vec3 };
}

const FINGERS: readonly HandKey['shape'][] = ['point', 'point', 'two', 'spread', 'spread', 'spread'];

/** The stroke as it is done here: toward what it points at, on the table there is, with so many fingers. */
function asDone(s: Stroke, b: StrokeAt, table: boolean): { lead?: StrokeHand; other?: StrokeHand } {
  let { lead } = s;
  if (!lead) return {};
  if (b.way) {
    const d = Math.hypot(...b.way) || 1;
    const far = typeof lead.at.to === 'object' ? Math.hypot(...lead.at.to) : 0.8;
    // a hand does not point behind the back or straight up through the head
    const way: Vec3 = [
      clamp(b.way[0] / d, -0.62, 0.95),
      Math.max(0.3, b.way[1] / d),
      clamp(b.way[2] / d, -0.6, 0.5),
    ];
    const long = Math.hypot(...way);
    // the hand is held lower than the line to it: one sees whom one shows
    lead = {
      ...lead,
      at: { ...lead.at, to: [way[0], way[1], way[2] - 0.1].map((v) => (v / long) * far) as Vec3 },
    };
  }
  if (b.count) lead = { ...lead, shape: FINGERS[Math.min(5, b.count)] };
  if (table && (s.id === 'flat_down' || s.id === 'fist_beat')) {
    const at: StrokePlace = { to: 'table', by: [0.03, 0.1, s.id === 'fist_beat' ? 0.05 : 0], elbow: 50 };
    lead = { ...lead, at };
  }
  return { lead, other: s.other };
}

interface Move {
  times: Times;
  stroke: Stroke;
  hand: StrokeHand;
  size: number;
}

/** The keys of one arm and its fingers through all its strokes. */
function armKeys(moves: readonly Move[], o: SpeechClipOptions): { arm: ArmKey[]; hand: HandKey[] } | null {
  if (!moves.length) return null;
  const rest = o.rest ?? 'relaxed';
  const reach = o.reach ?? 0.96;
  const arm: ArmKey[] = [{ t: 0, to: 'hang', bend: 0, thumb: 0 }];
  const hand: HandKey[] = [{ t: 0, shape: rest }];
  /** When the hand came to where it is now. */
  let last = 0;
  moves.forEach((m, i) => {
    const { times, stroke } = m;
    const before = moves[i - 1];
    const goesOn = !!before && times.from - before.times.leaves < GOES_ON_S;
    const key = (t: number, p: StrokePlace, more: Partial<ArmKey> = {}): void => {
      const k = {
        bend: 0,
        thumb: 0,
        ...sized(p, m.size, reach, o.table ? OVER_TABLE : 0),
        ...more,
        t: Math.max(last + 0.04, t),
      };
      arm.push(k);
      last = k.t;
    };
    if (!goesOn) key(Math.max(last + LEAST_S, times.from), { to: 'hang' });
    // who is late for it goes straight there
    const ready = Math.max(times.ready, last + 0.1);
    if (m.hand.ready && ready < times.at - 0.1) key(ready, m.hand.ready);
    // (a hand that strikes swings on a moment: it is stopped when the word is there)
    key(times.at - (stroke.hard ? 0.04 : 0), m.hand.at, stroke.hard ? { ease: 'hit' } : {});
    const shape = {
      shape: m.hand.shape ?? rest,
      ...(m.hand.amount === undefined ? {} : { amount: m.hand.amount }),
    };
    hand.push({ t: Math.max((hand.at(-1)?.t ?? 0) + 0.04, times.at - 0.16), ...shape });
    const next = moves[i + 1];
    const until = next ? Math.min(times.leaves, next.times.from) : times.leaves;
    if (m.hand.on) {
      for (let k = 1; times.at + k * ROUND_S < until + 0.1; k++)
        key(times.at + k * ROUND_S, k % 2 ? m.hand.on : m.hand.at);
    } else if (until > times.at + 0.12 && typeof m.hand.at.to === 'object') {
      // nothing that is held in the air stands still: it sinks a little
      const [x, y, z] = m.hand.at.to;
      const sinks = Math.min(0.05, 0.05 * (until - times.at));
      key(until, { ...m.hand.at, to: [x, y - 0.01, z - sinks] });
    } else if (until > times.at + 0.12) key(until, m.hand.at);
    if (next && next.times.from - times.leaves < GOES_ON_S) return;
    key(times.to, { to: 'hang' });
    hand.push({ t: Math.max((hand.at(-1)?.t ?? 0) + 0.05, until + 0.1), ...shape });
    hand.push({ t: Math.max((hand.at(-1)?.t ?? 0) + 0.15, times.to - 0.05), shape: rest });
  });
  return { arm, hand };
}

const smooth = (u: number): number => {
  const x = clamp(u, 0, 1);
  return x * x * (3 - 2 * x);
};

/** How much of what head and chest do on a word is there at a second. */
function share(s: Stroke, m: Times, t: number): number {
  if (t <= m.from || t >= m.to) return 0;
  // the chest and the head are ahead of the hand a little
  const top = Math.max(m.from + 0.1, m.at - (s.hands === 'NONE' ? 0 : 0.04));
  if (t < top) return smooth((t - m.from) / (top - m.from));
  if (t <= m.leaves) return 1;
  return 1 - smooth((t - m.leaves) / (m.to - m.leaves));
}

/** A clip of strokes. Keys of theirs that lie before its start or after its end are drawn in. */
export function speechClip(list: readonly StrokeAt[], o: SpeechClipOptions): HumanClip {
  const arms: Record<Side, Move[]> = { L: [], R: [] };
  const bodies: { s: Stroke; times: Times; body: StrokeBody; sign: number; size: number }[] = [];
  const end = Math.max(0.2, o.seconds);
  for (const b of [...list].sort((a, c) => a.t - c.t)) {
    const s = strokeOf(b.stroke);
    if (!s) continue;
    const size = clamp(b.size ?? 1, 0.25, 1.4);
    const own = strokeTimes(s, b);
    const times: Times = {
      from: Math.max(0, own.from),
      ready: Math.max(0.1, own.ready),
      at: clamp(own.at, 0.15, end),
      leaves: Math.min(own.leaves, end - 0.2),
      to: Math.min(own.to, end),
    };
    times.leaves = Math.max(times.at, times.leaves);
    times.to = Math.max(times.leaves + 0.1, times.to);
    const done = asDone(s, b, !!o.table);
    const other: Side = b.hand === 'R' ? 'L' : 'R';
    if (done.lead) arms[b.hand].push({ times, stroke: s, hand: done.lead, size });
    // (the second hand comes a moment later: two that do all the same at once are a machine's)
    if (done.other) {
      const late = s.kept || s.hard ? 0 : 0.04;
      arms[other].push({
        times: { ...times, ready: times.ready + late, from: times.from + late },
        stroke: s,
        hand: done.other,
        size,
      });
    }
    if (s.body) bodies.push({ s, times, body: s.body, sign: b.hand === 'R' ? 1 : -1, size });
  }
  const chest: ChestKey[] = [];
  const head: HeadKey[] = [];
  const shoulders: ShoulderKey[] = [];
  const n = Math.max(2, Math.ceil(end / STEP_S));
  for (let i = 0; i <= n && bodies.length; i++) {
    const t = (i * end) / n;
    const sum: Required<StrokeBody> = {
      nod: 0,
      turn: 0,
      tilt: 0,
      poke: 0,
      lean: 0,
      side: 0,
      twist: 0,
      shrug: 0,
    };
    for (const b of bodies) {
      const k = share(b.s, b.times, t) * Math.sqrt(b.size) * (b.s.hands === 'NONE' ? Math.sqrt(b.size) : 1);
      if (!k) continue;
      // (to one side and to the other, ending where it began)
      if (b.s.times) {
        const u = clamp((t - b.times.from) / (b.times.to - b.times.from), 0, 1);
        const wave = Math.sin(2 * Math.PI * b.s.times * u) * Math.sin(Math.PI * u) ** 0.5;
        for (const x of ['turn', 'twist'] as const) sum[x] += wave * b.size * b.sign * (b.body[x] ?? 0);
        sum.nod += k * (b.body.nod ?? 0);
        continue;
      }
      for (const x of Object.keys(b.body) as (keyof StrokeBody)[]) {
        const aside = x === 'turn' || x === 'tilt' || x === 'side' || x === 'twist';
        sum[x] += k * (b.body[x] ?? 0) * (aside ? b.sign : 1);
      }
    }
    chest.push({
      t,
      lean: clamp(sum.lean, -12, 14),
      side: clamp(sum.side, -8, 8),
      turn: clamp(sum.twist, -12, 12),
    });
    head.push({
      t,
      nod: clamp(sum.nod, -14, 18),
      turn: clamp(sum.turn, -22, 22),
      tilt: clamp(sum.tilt, -13, 13),
      poke: clamp(sum.poke, -4, 10),
    });
    shoulders.push({ t, up: clamp(sum.shrug, -3, 16) });
  }
  const [L, R] = [armKeys(arms.L, o), armKeys(arms.R, o)];
  // a hand that lies on the table does so while the trunk moves
  const lies: ArmKey[] | null = o.table ? [{ t: 0, to: 'hang' }] : null;
  return {
    id: 'speech',
    family: 'humanoid',
    about: 'Strokes on the words of a line.',
    group: 'talk',
    verbs: [],
    tags: [],
    seconds: end,
    life: 0,
    ...(bodies.length ? { chest, head, shoulders } : {}),
    ...(L ? { armL: L.arm, handL: L.hand } : lies ? { armL: lies } : {}),
    ...(R ? { armR: R.arm, handR: R.hand } : lies ? { armR: lies } : {}),
  };
}

/** Hands that lie on a table, or in one another on it, for a while: what strokes come from and go back to. */
export function tableClip(seconds: number, seed: number, lean = 0): HumanClip {
  const arm = (side: number): ArmKey[] => {
    const keys: ArmKey[] = [];
    let t = 0;
    for (let k = 0; k < 400 && t < seconds; k++) {
      const r = (n: number): number => faceChance(seed * 7 + side, k * 5 + n);
      const by: Vec3 = [(r(0) - 0.5) * 0.07, (r(1) - 0.5) * 0.07, 0];
      const place: StrokePlace = { to: 'table', by, palm: [-0.25 * r(2), 0, -1] };
      const lasts = 4 + 7 * r(3);
      keys.push({ t, ...place });
      keys.push({ t: Math.max(t + 0.5, t + lasts - 0.7), ...place });
      t += lasts;
    }
    return keys;
  };
  return {
    id: 'hands_on_table',
    family: 'humanoid',
    about: 'The hands lie on the table.',
    group: 'talk',
    verbs: [],
    tags: [],
    seconds,
    life: 0,
    ...(lean ? { chest: [{ t: 0, lean }], head: [{ t: 0, nod: -0.6 * lean }] } : {}),
    armL: arm(1),
    armR: arm(2),
    handL: [{ t: 0, shape: 'soft', amount: 0.5 }],
    handR: [{ t: 0, shape: 'soft', amount: 0.4 }],
  };
}
