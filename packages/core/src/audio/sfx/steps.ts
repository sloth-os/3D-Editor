import { z } from 'zod';
import type { Rng } from '../../generate/random';
import { curve, drift } from '../dsp/control';
import { moments, takes, uneven } from '../dsp/grains';
import { Body, thud, thump, type BodyOptions } from '../dsp/modes';
import type { RoomName } from '../dsp/reverb';
import { Stage } from '../dsp/stage';
import { Wave } from '../dsp/wave';
import { count, defineSound, kind, lerp, seconds, share, type SoundGenerator } from './define';

/*
 * Feet, clothes and bodies. A step is what a floor answers (its tones, the thud of the weight), the
 * knock of the sole, and what lies on the floor and is pressed or pushed; the tables say how much of
 * each there is.
 */

export const STEP_SURFACES = [
  'WOOD',
  'STONE',
  'TILE',
  'CARPET',
  'GRAVEL',
  'GRASS',
  'LEAVES',
  'SNOW',
  'SAND',
  'MUD',
  'WATER',
  'METAL',
] as const;
export type StepSurface = (typeof STEP_SURFACES)[number];

/** Small things under a foot. */
interface Grains {
  /** How many are heard in a step, and over how many seconds. */
  number: number;
  seconds: number;
  /** Lowest and highest pitch (Hz), how tonal they are, how long each one sounds. */
  low: number;
  high: number;
  q: number;
  ring: number;
  /** Loudness of all of them (dB). */
  db: number;
}

/** What a floor adds to a step. All `db` are loudnesses against the whole step (0). */
interface Surface {
  /** Loudness of the steps against a wooden floor. */
  loud: number;
  /** The floor's own tones. */
  floor?: BodyOptions & { db: number };
  /** The knock of the sole: pitch, dB. */
  tap: readonly [number, number];
  /** The weight: pitch, dB. */
  thud: readonly [number, number];
  grains?: Grains;
  /** Soft noise of what is pressed: lowest and highest pitch, seconds, dB. */
  brush?: readonly [number, number, number, number];
  room?: readonly [RoomName, number];
}

const SURFACES: Readonly<Record<StepSurface, Surface>> = {
  WOOD: {
    loud: 0,
    floor: { material: 'wood', size: 0.7, hollow: 0.35, damped: 0.35, db: -4 },
    tap: [1300, -4],
    thud: [96, -5],
    grains: { number: 5, seconds: 0.09, low: 1400, high: 4200, q: 2, ring: 0.005, db: -22 },
    brush: [1200, 4200, 0.07, -24],
    room: ['room', 0.12],
  },
  STONE: {
    loud: 0,
    floor: { material: 'stone', size: 0.8, db: -13 },
    tap: [2100, -2],
    thud: [115, -8],
    grains: { number: 16, seconds: 0.11, low: 2600, high: 7500, q: 1.4, ring: 0.004, db: -14 },
    brush: [2200, 7000, 0.09, -17],
    room: ['outdoors', 0.12],
  },
  TILE: {
    loud: 1,
    floor: { material: 'ceramic', size: 0.75, damped: 0.72, db: -9 },
    tap: [2500, -1.5],
    thud: [125, -9],
    brush: [2500, 7500, 0.06, -20],
    room: ['room', 0.3],
  },
  CARPET: {
    loud: -6,
    tap: [520, -8],
    thud: [82, -1.5],
    brush: [700, 3200, 0.12, -12],
  },
  GRAVEL: {
    loud: 3,
    tap: [900, -14],
    thud: [100, -11],
    grains: { number: 150, seconds: 0.21, low: 1300, high: 6800, q: 3.2, ring: 0.007, db: -1.5 },
    brush: [700, 4200, 0.17, -7],
  },
  GRASS: {
    loud: -4,
    tap: [330, -12],
    thud: [88, -5],
    grains: { number: 38, seconds: 0.2, low: 1500, high: 6000, q: 1.2, ring: 0.004, db: -10 },
    brush: [900, 5200, 0.21, -4],
  },
  LEAVES: {
    loud: 2,
    tap: [330, -16],
    thud: [92, -9],
    grains: { number: 95, seconds: 0.27, low: 1300, high: 7500, q: 1.1, ring: 0.0045, db: -1.5 },
    brush: [1500, 7500, 0.25, -7],
  },
  SNOW: {
    loud: 0,
    tap: [330, -18],
    thud: [92, -7],
    brush: [700, 4200, 0.2, -12],
  },
  SAND: {
    loud: -4,
    tap: [300, -14],
    thud: [80, -4.5],
    grains: { number: 60, seconds: 0.2, low: 1200, high: 5000, q: 0.8, ring: 0.003, db: -10 },
    brush: [600, 4000, 0.22, -3.5],
  },
  MUD: {
    loud: 0,
    tap: [420, -9],
    thud: [86, -5],
    brush: [500, 3200, 0.16, -9],
  },
  WATER: {
    loud: 3,
    tap: [600, -14],
    thud: [105, -9],
    brush: [700, 6500, 0.13, -5],
  },
  METAL: {
    loud: 3,
    floor: { material: 'metal', size: 0.62, damped: 0.74, db: -2.5 },
    tap: [2000, -7],
    thud: [110, -8],
    grains: { number: 6, seconds: 0.12, low: 1700, high: 5200, q: 7, ring: 0.02, db: -16 },
    room: ['room', 0.16],
  },
};

export const STEP_SHOES = ['BAREFOOT', 'SNEAKER', 'SHOE', 'BOOT', 'HEELS', 'PAWS', 'HOOVES'] as const;
export type StepShoe = (typeof STEP_SHOES)[number];

interface Shoe {
  loud: number;
  /** 0 bare skin … 1 a steel tip. */
  hard: number;
  /** Shifts the pitch of the knock. */
  pitch: number;
  /** What it adds to the knock and to the weight (dB). */
  tap: number;
  thud: number;
  /** Tones of the sole or hoof itself: pitch, seconds, level; and their loudness (dB). */
  tones: readonly (readonly [number, number, number])[];
  db: number;
}

const SHOES: Readonly<Record<StepShoe, Shoe>> = {
  BAREFOOT: {
    loud: -5,
    hard: 0.15,
    pitch: 0.5,
    tap: -5,
    thud: 0,
    tones: [
      [310, 0.03, 1],
      [620, 0.02, 0.7],
    ],
    db: -8,
  },
  SNEAKER: {
    loud: -3,
    hard: 0.26,
    pitch: 0.62,
    tap: -5,
    thud: 0,
    tones: [
      [210, 0.04, 1],
      [480, 0.025, 0.6],
    ],
    db: -9,
  },
  SHOE: {
    loud: 0,
    hard: 0.66,
    pitch: 1,
    tap: 0,
    thud: 0,
    tones: [
      [340, 0.045, 1],
      [910, 0.02, 0.8],
      [1900, 0.012, 0.5],
    ],
    db: -7,
  },
  BOOT: {
    loud: 2,
    hard: 0.5,
    pitch: 0.75,
    tap: -1,
    thud: 2.5,
    tones: [
      [170, 0.07, 1],
      [380, 0.04, 0.8],
      [850, 0.02, 0.5],
    ],
    db: -5,
  },
  HEELS: {
    loud: 1,
    hard: 1,
    pitch: 1.3,
    tap: 2,
    thud: -6,
    tones: [
      [1250, 0.022, 1],
      [2700, 0.012, 0.85],
      [4300, 0.007, 0.5],
    ],
    db: -5,
  },
  PAWS: { loud: -9, hard: 0.22, pitch: 0.8, tap: -6, thud: -2, tones: [[260, 0.025, 1]], db: -9 },
  HOOVES: {
    loud: 4,
    hard: 0.9,
    pitch: 0.8,
    tap: -3,
    thud: 0,
    tones: [
      [640, 0.055, 1],
      [1180, 0.035, 0.75],
      [2350, 0.015, 0.4],
    ],
    db: 0,
  },
};

export const STEP_GAITS = ['WALK', 'RUN', 'SNEAK', 'STOMP', 'LAND', 'SHUFFLE'] as const;
export type StepGait = (typeof STEP_GAITS)[number];

/** Steps a second, force, loudness, and the contacts of one step: [seconds, share of the force, softness]. */
const GAITS: Readonly<
  Record<
    StepGait,
    {
      pace: number;
      force: number;
      loud: number;
      contacts: readonly (readonly [number, number, number])[];
      scuff: number;
    }
  >
> = {
  WALK: {
    pace: 1.85,
    force: 0.5,
    loud: 0,
    contacts: [
      [0, 1, 0],
      [0.095, 0.55, 0.35],
    ],
    scuff: 0.32,
  },
  RUN: {
    pace: 2.9,
    force: 0.8,
    loud: 4,
    contacts: [
      [0, 1, 0.1],
      [0.035, 0.75, 0.25],
    ],
    scuff: 0.45,
  },
  SNEAK: {
    pace: 1.05,
    force: 0.18,
    loud: -9,
    contacts: [
      [0, 0.7, 0.75],
      [0.2, 0.6, 0.8],
    ],
    scuff: 0.2,
  },
  STOMP: {
    pace: 1.5,
    force: 1,
    loud: 7,
    contacts: [
      [0, 1, 0],
      [0.012, 0.9, 0.1],
    ],
    scuff: 0.25,
  },
  LAND: {
    pace: 0.8,
    force: 0.95,
    loud: 6,
    contacts: [
      [0, 1, 0.05],
      [0.026, 0.9, 0.05],
      [0.11, 0.45, 0.4],
    ],
    scuff: 0.8,
  },
  SHUFFLE: { pace: 1.4, force: 0.25, loud: -4, contacts: [[0, 0.6, 0.6]], scuff: 2.6 },
};

/** Moments of the steps: even for two feet, in groups of three for hooves and paws that run. */
function stepTimes(rng: Rng, steps: number, pace: number, gallop: boolean): number[] {
  const out: number[] = [];
  const gap = 1 / pace;
  for (let i = 0, t = 0; i < steps; i++) {
    out.push(i ? Math.max(0, t + rng.spread(0.035 * gap)) : 0);
    t += gallop ? (i % 3 === 2 ? 1.5 : 0.75) * gap : gap;
  }
  return out;
}

const galloping = (p: { gait: string; shoe: string }): boolean =>
  p.gait === 'RUN' && (p.shoe === 'HOOVES' || p.shoe === 'PAWS');

/** Everything that stays the same from step to step: the floor, its small things, the shoe. */
class Ground {
  private readonly body: Body | null;
  private readonly bits: Wave[];
  readonly surface: Surface;

  constructor(
    rng: Rng,
    readonly name: StepSurface,
  ) {
    this.surface = SURFACES[name];
    const { floor, grains } = this.surface;
    this.body = floor ? new Body(rng.fork(1), floor) : null;
    this.bits = grains
      ? takes(rng.fork(2), 14, (r) => {
          const hz = lerp(Math.log(grains.low), Math.log(grains.high), r.next());
          return new Wave(grains.ring * 3 + 0.002)
            .white(r)
            .band(Math.exp(hz), grains.q)
            .percuss(0.0003, grains.ring * r.range(0.7, 1.6))
            .level();
        })
      : [];
  }

  /** What the floor and the things on it answer to a contact. */
  press(stage: Stage, rng: Rng, at: number, force: number, soft: number, shoe: Shoe, weight: number): void {
    const s = this.surface;
    const [hz, db] = s.thud;
    const f = hz * (1.3 - 0.6 * weight) * rng.range(0.94, 1.06);
    const give = Math.min(1, soft * 0.6 + (1 - shoe.hard) * 0.4);
    stage.add(
      thud(rng, f, 0.07 + 0.06 * weight, 0.5 * (1 - give)).loud(db + shoe.thud + 5 * (weight - 0.5)),
      at,
      force,
    );
    if (this.body && s.floor)
      stage.add(this.body.hit(rng, force, give * 0.7).loud(s.floor.db + rng.spread(1.2)), at, force);
    this.stir(stage, rng, at, 1, force);
    const wet = (db + 60) / 60;
    if (this.name === 'SNOW') stage.add(crunch(rng, 0.24, force, weight).loud(-2), at, force);
    if (this.name === 'MUD') stage.add(squelch(rng, 0.2 + 0.1 * weight).loud(-3), at, force * wet);
    if (this.name === 'WATER') splashes(stage, rng, at, force);
  }

  /** The things on the floor pushed about: `amount` of a whole step. */
  stir(stage: Stage, rng: Rng, at: number, amount: number, force: number): void {
    const { grains, brush } = this.surface;
    const less = 7 * Math.log2(Math.max(0.05, amount));
    if (brush) {
      const [low, high, length, db] = brush;
      const n = length * (0.8 + 0.4 * force) * (0.6 + 0.4 * amount);
      stage.add(brushing(rng, low, high, n).loud(db + less), at, force);
    }
    if (!grains) return;
    const number = Math.max(
      1,
      Math.round(grains.number * amount * (0.55 + 0.75 * force) * rng.range(0.85, 1.15)),
    );
    const all = new Wave(grains.seconds * 2 + 0.05);
    for (let i = 0; i < number; i++) {
      // most of them at once, some that trickle on
      const t = grains.seconds * (0.72 * rng.next() ** 1.6 + (rng.chance(0.12) ? rng.next() * 0.9 : 0));
      all.add(rng.pick(this.bits), t, uneven(rng, 3) * (1 - 0.6 * Math.min(1, t / grains.seconds)));
    }
    stage.add(all.loud(grains.db + less), at, force);
  }
}

/** Noise of soft things pressed or stroked: it swells and dies and is never quite even. */
function brushing(rng: Rng, low: number, high: number, length: number): Wave {
  const w = new Wave(length).white(rng).high(low, 0.6).low(high, 0.6);
  const rough = drift(w.length, rng, 45);
  for (let i = 0; i < w.length; i++) w.data[i] *= 0.62 + 0.38 * rough[i];
  return w.shape(
    [
      [0, 0],
      [length * 0.14, 1],
      [length * 0.45, 0.62],
      [length, 0],
    ],
    1.6,
  );
}

/** Snow that is pressed together: a dry creak of very many small breaks. */
function crunch(rng: Rng, length: number, force: number, weight: number): Wave {
  const out = new Wave(length);
  const n = out.length;
  const rate = curve(n, [
    [0, 700],
    [length * 0.25, 1500],
    [length, 350],
  ]);
  const grit = new Wave(length).dust(rng, rate, 1);
  const pitch = (1.12 - 0.3 * weight) * rng.range(0.93, 1.08);
  for (const [f, q, g] of [
    [820, 3.2, 1],
    [1650, 3.6, 0.85],
    [2900, 3, 0.42],
    [4700, 2, 0.16],
  ]) {
    // the more it is packed, the higher it creaks
    const rise = curve(n, [
      [0, f * pitch],
      [length, f * pitch * 1.22],
    ]);
    out.add(grit.copy().sweep(rise, q), 0, g * 3);
  }
  const rough = drift(n, rng, 60);
  for (let i = 0; i < n; i++) out.data[i] *= 0.55 + 0.45 * rough[i];
  return out
    .add(new Wave(length).white(rng).high(1800).low(6500), 0, 0.07)
    .shape(
      [
        [0, 0],
        [0.018, 0.9],
        [length * 0.35, 1],
        [length * 0.7, 0.5],
        [length, 0],
      ],
      1.5,
    )
    .level(0.5 + 0.5 * force);
}

/** Wet ground: it gives way with a smack, sucks, and lets go. */
export function squelch(rng: Rng, length: number): Wave {
  const out = new Wave(length + 0.12);
  const wet = new Wave(length).white(rng).soften(2500);
  const path = curve(wet.length, [
    [0, 900 * rng.range(0.8, 1.2)],
    [length * 0.35, 330],
    [length, 620 * rng.range(0.8, 1.3)],
  ]);
  const flutter = drift(wet.length, rng, 32);
  for (let i = 0; i < wet.length; i++) wet.data[i] *= 0.45 + 0.55 * flutter[i];
  out.add(
    wet.sweep(path, 2.6).shape([
      [0, 0],
      [0.012, 1],
      [length * 0.4, 0.55],
      [length, 0],
    ]),
    0,
    2.4,
  );
  for (const t of moments(rng, length, 42))
    out.add(bubble(rng, rng.range(0.0022, 0.0075)), t, 0.5 * uneven(rng, 2));
  // the foot comes loose
  out.add(bubble(rng, 0.011).percuss(0.004, 0.09), length * 0.85, 0.5);
  return out.level(0.9);
}

/**
 * A bubble of `radius` metres that closes under water: a tone that rises a little while it dies (Minnaert
 * f = 3/r; van den Doel, "Physically based models for liquid sounds").
 */
export function bubble(rng: Rng, radius: number, rise = 0.12): Wave {
  const f = 3 / radius;
  const d = 0.13 / radius + 0.0072 * radius ** -1.5;
  const length = Math.min(0.4, 6.5 / d + 0.002);
  const w = new Wave(length);
  const x = w.data;
  let turn = 0;
  const k = Math.exp(-d / 48000);
  let e = rng.range(0.85, 1);
  for (let i = 0; i < x.length; i++) {
    x[i] = Math.sin(2 * Math.PI * turn) * e * Math.min(1, (i + 1) / 24);
    turn += (f * (1 + (rise * d * i) / 48000)) / 48000;
    e *= k;
  }
  return w;
}

/** Water thrown up by something that steps into it: a sheet, then drops. */
function splashes(stage: Stage, rng: Rng, at: number, force: number): void {
  const spray = new Wave(0.26).white(rng).high(900).low(7500);
  const rough = drift(spray.length, rng, 38);
  for (let i = 0; i < spray.length; i++) spray.data[i] *= 0.6 + 0.4 * rough[i];
  stage.add(
    spray
      .shape([
        [0, 0],
        [0.012, 1],
        [0.07, 0.6],
        [0.26, 0],
      ])
      .loud(-3),
    at,
    force,
  );
  const drops = new Wave(0.6);
  for (let i = Math.round(40 * (0.5 + force)); i > 0; i--) {
    const t = 0.015 + 0.42 * rng.next() ** 1.4;
    drops.add(bubble(rng, 0.0008 + 0.0045 * rng.next() ** 2.2, 0.04), t, uneven(rng, 2.5));
  }
  stage.add(drops.loud(-5), at, force);
}

/** One step: contacts, the sole's own sound, and the foot leaving the ground. */
function footfall(
  stage: Stage,
  rng: Rng,
  at: number,
  ground: Ground,
  shoe: Shoe,
  gait: (typeof GAITS)[StepGait],
  weight: number,
  foot: number,
): void {
  const side = foot ? 1.035 : 0.97;
  const level = (foot ? 0.93 : 1) * rng.range(0.84, 1.08);
  const force = Math.min(1, gait.force * (0.75 + 0.5 * weight) * rng.range(0.85, 1.15));
  const { surface } = ground;
  gait.contacts.forEach(([dt, part, soft], i) => {
    const t = at + dt * rng.range(0.8, 1.2);
    const f = force * part * level;
    ground.press(stage, rng, t, f, soft, shoe, weight);
    const hard = shoe.hard * (1 - soft);
    const [hz, db] = surface.tap;
    const contact = lerp(0.0075, 0.0011, hard);
    const pitch = hz * shoe.pitch * side * (i ? 0.86 : 1) * rng.range(0.93, 1.07);
    const tap = new Wave(0.06)
      .white(rng)
      .band(pitch, 0.75)
      .percuss(contact * 0.35, contact * 9);
    stage.add(tap.loud(db + shoe.tap - 5 * soft + rng.spread(1.5)), t, f);
    const ringing = new Wave(0.12);
    for (const [tone, time, l] of shoe.tones)
      ringing.add(
        new Wave(time * 2).sine(tone * side * rng.range(0.96, 1.04), l).percuss(contact * 0.5, time * 1.6),
      );
    stage.add(ringing.loud(shoe.db + Math.min(0, db + 5) - 5 * soft), t, f);
  });
  if (gait.scuff) {
    const last = gait.contacts[gait.contacts.length - 1][0];
    const slide = gait.scuff > 2;
    const leaves = slide ? 0.03 : last + rng.range(0.2, 0.26) / Math.max(1, gait.pace / 1.85);
    ground.stir(stage, rng, at + leaves, gait.scuff * 0.55, force * 0.5);
    if (slide)
      stage.add(
        brushing(rng, 500 + 900 * shoe.hard, 3500 + 3000 * shoe.hard, 0.28).loud(-6),
        at + 0.02,
        force,
      );
  }
}

const footsteps = defineSound({
  id: 'sfx.footsteps',
  label: 'Footsteps',
  group: 'Footsteps and movement',
  about:
    'Steps of a person or an animal on a floor. The first step is at the very start; one step each, with a seed of its own, lets every contact of a walk have its sound.',
  words: 'walk run feet foley sneak stomp jump landing hooves gallop paws heels boots',
  params: {
    surface: kind(STEP_SURFACES, 'WOOD', 'What is walked on'),
    shoe: kind(STEP_SHOES, 'SHOE', 'What is on the feet; PAWS and HOOVES are animals'),
    gait: kind(
      STEP_GAITS,
      'WALK',
      'How: WALK, RUN, SNEAK (soft, the toes first), STOMP, LAND (both feet after a jump), SHUFFLE (sliding)',
    ),
    steps: count(4, 200, 'How many steps'),
    pace: z
      .number()
      .min(0)
      .max(8)
      .default(0)
      .describe('Steps a second; 0: as the gait has it (WALK 1.85, RUN 2.9, SNEAK 1.05, STOMP 1.5)'),
    weight: share(0.5, '0 a child or a cat … 0.5 a grown-up … 1 a giant'),
  },
  seconds: (p) => {
    const pace = p.pace || GAITS[p.gait].pace;
    return ((p.steps - 1) / pace) * (galloping(p) ? 1.02 : 1.01) + (p.surface === 'METAL' ? 1 : 0.75);
  },
  level: (p) =>
    -27 + SURFACES[p.surface].loud + SHOES[p.shoe].loud + GAITS[p.gait].loud + 5 * (p.weight - 0.5),
  make(stage, p, rng) {
    const gait = GAITS[p.gait];
    const pace = p.pace || gait.pace;
    const ground = new Ground(rng.fork(1), p.surface);
    const shoe = SHOES[p.shoe];
    stepTimes(rng.fork(2), p.steps, pace, galloping(p)).forEach((t, i) =>
      footfall(stage, rng.fork(10 + i), t, ground, shoe, { ...gait, pace }, p.weight, i % 2),
    );
    const { room } = ground.surface;
    if (room) stage.room(room[0], room[1]);
  },
});

const LONGEST_TRACK = 60;
const moment = (what: string) => z.number().min(0).max(LONGEST_TRACK).describe(what);

/** dB of a step against one of its kind with the usual force. */
const forced = (force: number): number => 20 * Math.log10(0.5 + force);
const strideDb = (s: { gait: StepGait; force: number }): number => GAITS[s.gait].loud + forced(s.force);

const stepsInTime = defineSound({
  id: 'sfx.steps_in_time',
  label: 'Steps to the picture',
  group: 'Footsteps and movement',
  about:
    'The steps of one person at given moments: every foot is heard when it comes down. sound.foley makes it from ' +
    'what the feet in the picture do.',
  words: 'foley walk run sync contacts feet',
  params: {
    surface: kind(STEP_SURFACES, 'WOOD', 'What is walked on'),
    shoe: kind(STEP_SHOES, 'SHOE', 'What is on the feet; PAWS and HOOVES are animals'),
    weight: share(0.5, '0 a child or a cat … 0.5 a grown-up … 1 a giant'),
    steps: z
      .array(
        z.strictObject({
          at: moment('Seconds from the start of the sound'),
          gait: z.enum(STEP_GAITS).default('WALK').describe('How the foot comes down'),
          force: z.number().min(0).max(1).default(0.5).describe('How hard, 0.5 as usual'),
          foot: z.number().int().min(0).max(3).default(0).describe('0 the left, 1 the right'),
        }),
      )
      .min(1)
      .max(400)
      .default([
        { at: 0, gait: 'WALK', force: 0.5, foot: 0 },
        { at: 0.54, gait: 'WALK', force: 0.5, foot: 1 },
        { at: 1.08, gait: 'WALK', force: 0.5, foot: 0 },
      ])
      .describe('The steps in the order of time'),
  },
  seconds: (p) => Math.max(...p.steps.map((s) => s.at)) + (p.surface === 'METAL' ? 1 : 0.75),
  level: (p) =>
    -27 +
    SURFACES[p.surface].loud +
    SHOES[p.shoe].loud +
    Math.max(...p.steps.map(strideDb)) +
    5 * (p.weight - 0.5),
  make(stage, p, rng) {
    const ground = new Ground(rng.fork(1), p.surface);
    const shoe = SHOES[p.shoe];
    p.steps.forEach((s, i) => {
      const gait = GAITS[s.gait];
      const force = gait.force * (0.5 + s.force);
      footfall(stage, rng.fork(10 + i), s.at, ground, shoe, { ...gait, force }, p.weight, s.foot % 2);
    });
    const { room } = ground.surface;
    if (room) stage.room(room[0], room[1]);
    return p.steps[0].at;
  },
});

/** Pitch range and roughness of a cloth, and how loud its crackle and creak are (dB; 0: none). */
const FABRICS = {
  COTTON: { low: 600, high: 4200, rough: 0.45, crackle: -14, creak: 0 },
  SILK: { low: 1800, high: 8500, rough: 0.25, crackle: -18, creak: 0 },
  COAT: { low: 260, high: 2300, rough: 0.5, crackle: -14, creak: 0 },
  JACKET: { low: 1500, high: 9000, rough: 0.75, crackle: -2, creak: 0 },
  LEATHER: { low: 350, high: 2600, rough: 0.6, crackle: -9, creak: -3 },
} as const;

/**
 * Cloth on cloth: very many tiny catches of the threads, in strokes as the folds slide over one another,
 * with the crackle and creak of the fabric.
 */
export function rustle(rng: Rng, fabric: keyof typeof FABRICS, length: number, energy = 0.5): Wave {
  const f = FABRICS[fabric];
  const n = new Wave(length).length;
  // strokes: a movement is made of several, each a little apart
  const strokes = new Float32Array(n);
  for (let t = -0.05; t < length; t += rng.range(0.06, 0.2) / (0.6 + 0.8 * energy)) {
    const width = rng.range(0.05, 0.17);
    const height = rng.range(0.2, 1);
    const a = Math.max(0, Math.round((t - width) * 48000));
    const b = Math.min(n, Math.round((t + width) * 48000));
    for (let i = a; i < b; i++)
      strokes[i] += height * (0.5 + 0.5 * Math.cos((Math.PI * (i / 48000 - t)) / width)) ** 1.5;
  }
  const thread = drift(n, rng, 55);
  const rate = new Float32Array(n);
  for (let i = 0; i < n; i++) rate[i] = 600 + 5200 * Math.min(1.5, strokes[i]);
  const out = new Wave(length).dust(rng, rate, 2.2).white(rng, 0.25);
  out.high(f.low, 0.55).low(f.high * (0.6 + 0.5 * energy), 0.55);
  for (let i = 0; i < n; i++)
    out.data[i] *= (0.04 + Math.min(1.6, strokes[i])) * (1 - f.rough * (0.5 + 0.5 * thread[i]));
  out.loud(0);
  if (f.crackle) {
    const bits = takes(rng.fork(3), 8, (r) =>
      new Wave(0.012)
        .white(r)
        .band(r.range(f.low * 1.6, f.high * 0.8), 1.4)
        .percuss(0.0003, r.range(0.002, 0.008))
        .level(),
    );
    const crackles = new Wave(length);
    for (const t of moments(rng, length, (s) => 170 * Math.min(1, strokes[Math.floor(s * 48000)] ?? 0), 170))
      crackles.add(rng.pick(bits), t, uneven(rng, 2.5));
    out.add(crackles.loud(f.crackle), 0, 1);
  }
  if (f.creak) {
    const slips = new Wave(length);
    for (let t = 0.01; t < length; t += rng.range(0.006, 0.02))
      slips.add(
        new Wave(0.02).white(rng).percuss(0.0004, 0.004),
        t,
        uneven(rng, 1.5) * Math.min(1, strokes[Math.floor(t * 48000)] ?? 0),
      );
    out.add(
      slips
        .band(720 * rng.range(0.85, 1.2), 5)
        .drive(1.5)
        .loud(f.creak),
      0,
      1,
    );
  }
  return out;
}

const cloth = defineSound({
  id: 'sfx.cloth',
  label: 'Cloth',
  group: 'Footsteps and movement',
  about:
    'Clothes that move with a body, a cape, a flag: under steps and gestures it makes characters feel present.',
  words: 'clothes rustle fabric foley cape flag jacket leather gesture sleeve',
  params: {
    fabric: kind(
      ['COTTON', 'SILK', 'COAT', 'JACKET', 'LEATHER'],
      'COTTON',
      'What it is made of; JACKET is thin plastic cloth',
    ),
    move: kind(
      ['RUSTLE', 'SWISH', 'FLAP'],
      'RUSTLE',
      'RUSTLE: small movements; SWISH: one swing of an arm or a skirt; FLAP: a cape or flag in the wind',
    ),
    seconds: seconds(0.8, 0.1, 20),
    energy: share(0.5, '0 a slow gesture … 1 a fight'),
  },
  seconds: (p) => p.seconds,
  level: (p) => (p.move === 'FLAP' ? -26 : p.move === 'SWISH' ? -29 : -31) + 8 * (p.energy - 0.5),
  make(stage, p, rng) {
    const { seconds: length, energy } = p;
    if (p.move === 'RUSTLE') {
      stage.add(rustle(rng, p.fabric, length, energy).fade(Math.min(0.06, length / 4), length * 0.3));
      return length * 0.3;
    }
    if (p.move === 'SWISH') {
      const w = rustle(rng, p.fabric, length, 0.6 + 0.4 * energy);
      const top = length * 0.42;
      stage.add(
        w.shape([
          [0, 0.1],
          [top, 1],
          [length, 0],
        ]),
      );
      const air = new Wave(length).pink(rng).sweep(
        curve(w.length, [
          [0, 250],
          [top, 900 + 900 * energy],
          [length, 300],
        ]),
        1.1,
      );
      stage.add(
        air
          .shape([
            [0, 0],
            [top, 1],
            [length, 0],
          ])
          .loud(-5),
      );
      return top;
    }
    // flaps: the cloth is pulled tight again and again
    stage.add(rustle(rng, p.fabric, length, energy).fade(0.05), 0, 0.35);
    for (let t = 0.01; t < length - 0.12; t += rng.range(0.7, 1.5) / (4 + 7 * energy)) {
      const strong = rng.range(0.4, 1);
      const snap = new Wave(0.16)
        .white(rng)
        .band(FABRICS[p.fabric].low * rng.range(1.2, 2), 0.7)
        .percuss(0.004, 0.07);
      stage.add(snap, t, 0.9 * strong);
      stage.add(thump(190, 95, 0.05), t, 0.35 * strong);
    }
    return 0;
  },
});

const bodyFall = defineSound({
  id: 'sfx.body_fall',
  label: 'Body fall',
  group: 'Footsteps and movement',
  about: 'Someone falls down: knees, the body, an arm, with clothes. The accent is the body.',
  words: 'fall drop collapse tumble trip faint landing',
  params: {
    surface: kind(STEP_SURFACES, 'WOOD', 'What is fallen on'),
    weight: share(0.5, '0 a small child or a toy … 0.5 a grown-up … 1 a giant'),
    force: share(0.6, '0 sinking down … 1 thrown to the ground'),
  },
  seconds: (p) => 1.3 + 0.5 * p.weight,
  level: (p) => -22 + 6 * (p.force - 0.5) + 6 * (p.weight - 0.5) + SURFACES[p.surface].loud * 0.4,
  make(stage, p, rng) {
    const ground = new Ground(rng.fork(1), p.surface);
    const shoe = { ...SHOES.BAREFOOT, thud: 2 };
    const slow = 1.5 - 0.8 * p.force;
    const main = 0.19 * slow;
    // knees, hip, body, elbow, hand and head: when, how hard
    const parts: [number, number][] = [
      [0, 0.4],
      [0.1 * slow, 0.5],
      [main, 1],
      [main + 0.075 * slow, 0.42],
      [main + 0.17 * slow, 0.32],
      [main + 0.29 * slow, 0.16],
    ];
    parts.forEach(([t, part], i) => {
      const r = rng.fork(20 + i);
      const f = part * (0.45 + 0.55 * p.force);
      const at = t * r.range(0.95, 1.05);
      ground.press(stage, r, at, f, 0.55, shoe, p.weight);
      const low = lerp(125, 56, p.weight) * r.range(0.9, 1.1);
      stage.add(thud(r, low, 0.1 + 0.09 * p.weight, 0.5).loud(2), at, f);
      // skin and clothes against the floor
      stage.add(
        new Wave(0.11)
          .white(r)
          .band(560 * r.range(0.8, 1.25), 0.6)
          .percuss(0.002, 0.07)
          .loud(-1),
        at,
        f,
      );
    });
    stage.add(
      rustle(rng, 'COTTON', main + 0.55, 0.9)
        .fade(0.02, 0.35)
        .loud(-13),
      0,
      0.5 + 0.5 * p.force,
    );
    const { room } = ground.surface;
    if (room) stage.room(room[0], room[1]);
    return main;
  },
});

const movesInTime = defineSound({
  id: 'sfx.moves_in_time',
  label: 'Clothes to the picture',
  group: 'Footsteps and movement',
  about:
    'The clothes of one person as they move at given moments. sound.foley makes it from what the body in the picture does.',
  words: 'foley cloth rustle gesture sync',
  params: {
    fabric: kind(['COTTON', 'SILK', 'COAT', 'JACKET', 'LEATHER'], 'COTTON', 'What the clothes are made of'),
    moves: z
      .array(
        z.strictObject({
          at: moment('Seconds from the start of the sound'),
          seconds: z.number().min(0.1).max(4).default(0.6).describe('How long the movement takes'),
          energy: z.number().min(0).max(1).default(0.4).describe('0 a slow gesture … 1 a fight'),
        }),
      )
      .min(1)
      .max(200)
      .default([{ at: 0, seconds: 0.6, energy: 0.4 }])
      .describe('The movements in the order of time'),
  },
  seconds: (p) => Math.max(...p.moves.map((m) => m.at + m.seconds)) + 0.1,
  level: (p) => -31 + 8 * (Math.max(...p.moves.map((m) => m.energy)) - 0.5),
  make(stage, p, rng) {
    const most = Math.max(...p.moves.map((m) => m.energy));
    p.moves.forEach((m, i) => {
      const w = rustle(rng.fork(10 + i), p.fabric, m.seconds, m.energy);
      stage.add(w.fade(m.seconds * 0.25, m.seconds * 0.4), m.at, 10 ** ((10 * (m.energy - most)) / 20));
    });
    return p.moves[0].at;
  },
});

const CROWD_SECONDS = 9;

const crowdSteps = defineSound({
  id: 'sfx.crowd_steps',
  label: 'Steps of many',
  group: 'Footsteps and movement',
  about:
    'Many people who walk, run or march by: each with a pace, a place and shoes of their own. Goes round without a seam.',
  words: 'crowd group people feet walking marching soldiers parade procession running',
  params: {
    surface: kind(STEP_SURFACES, 'STONE', 'What is walked on'),
    shoe: kind(STEP_SHOES, 'SHOE', 'What most of them wear'),
    gait: kind(['WALK', 'RUN', 'MARCH'], 'WALK', 'MARCH: all of them in step'),
    many: share(0.4, '0 three or four … 1 more than can be told apart'),
    weight: share(0.5, '0 children … 0.5 grown-ups … 1 giants'),
  },
  seconds: () => CROWD_SECONDS,
  channels: 2,
  loops: true,
  level: (p) =>
    -27 +
    SURFACES[p.surface].loud +
    SHOES[p.shoe].loud +
    7 * p.many +
    (p.gait === 'WALK' ? 0 : 4) +
    5 * (p.weight - 0.5),
  make(stage, p, rng) {
    const march = p.gait === 'MARCH';
    const gait = GAITS[march ? 'STOMP' : p.gait === 'RUN' ? 'RUN' : 'WALK'];
    const people = Math.round(3 + 17 * p.many);
    for (let k = 0; k < people; k++) {
      const own = rng.fork(100 + k);
      const ground = new Ground(own.fork(1), p.surface);
      // a whole number of steps, and an even one: left follows right over the seam too
      const steps = 2 * Math.round(((march ? 1.9 : gait.pace * own.range(0.9, 1.12)) * CROWD_SECONDS) / 2);
      const pace = steps / CROWD_SECONDS;
      const begins = march ? own.range(0, 0.035) : own.range(0, CROWD_SECONDS);
      const walker = new Stage(CROWD_SECONDS, false, true);
      const shoe =
        SHOES[
          own.next() < 0.7 || p.shoe === 'PAWS' || p.shoe === 'HOOVES'
            ? p.shoe
            : own.pick(['SHOE', 'SNEAKER', 'BOOT'] as const)
        ];
      const weight = Math.max(0, Math.min(1, p.weight + own.spread(0.15)));
      for (let i = 0; i < steps; i++)
        footfall(
          walker,
          own.fork(10 + i),
          (begins + i / pace + own.spread(0.02) + CROWD_SECONDS) % CROWD_SECONDS,
          ground,
          shoe,
          { ...gait, pace },
          weight,
          i % 2,
        );
      // those in front are heard one by one, the others are what is round them
      const near = 1 / (1 + 0.16 * k);
      stage.add(walker.left, 0, near, own.spread(0.85));
    }
    const { room } = SURFACES[p.surface];
    if (room) stage.room(room[0], room[1]);
  },
});

export const STEP_SOUNDS: readonly SoundGenerator[] = [
  footsteps,
  crowdSteps,
  cloth,
  bodyFall,
  stepsInTime,
  movesInTime,
];
