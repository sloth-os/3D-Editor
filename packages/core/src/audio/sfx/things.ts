import { z } from 'zod';
import type { Rng } from '../../generate/random';
import { controlOf, curve, drift } from '../dsp/control';
import { rub, slips } from '../dsp/friction';
import { moments, takes, uneven } from '../dsp/grains';
import { GLASS, Body, blow, ring, thud, type BodyOptions, type Material, type Mode } from '../dsp/modes';
import type { RoomName } from '../dsp/reverb';
import type { Stage } from '../dsp/stage';
import { Wave } from '../dsp/wave';
import { count, defineSound, kind, lerp, ratio, seconds, share, type SoundGenerator } from './define';

/*
 * Things that are opened, switched, struck, dropped, broken and rubbed.
 */

const upper = <T extends string>(m: T): Lowercase<T> => m.toLowerCase() as Lowercase<T>;

/** Tones of creaking wood, of a dry hinge, of a rope under load. */
const CREAKS: Readonly<
  Record<'WOOD' | 'METAL' | 'ROPE', { modes: readonly Mode[]; rate: readonly [number, number]; hiss: number }>
> = {
  WOOD: {
    modes: [
      { f: 290, t60: 0.05, level: 0.7 },
      { f: 540, t60: 0.045, level: 1 },
      { f: 930, t60: 0.035, level: 0.9 },
      { f: 1480, t60: 0.025, level: 0.6 },
      { f: 2350, t60: 0.016, level: 0.35 },
      { f: 3600, t60: 0.01, level: 0.16 },
    ],
    rate: [26, 95],
    hiss: 0.02,
  },
  METAL: {
    modes: [
      { f: 780, t60: 0.012, level: 0.4 },
      { f: 1390, t60: 0.014, level: 0.8 },
      { f: 2260, t60: 0.013, level: 1 },
      { f: 3310, t60: 0.01, level: 0.7 },
      { f: 4870, t60: 0.006, level: 0.35 },
    ],
    rate: [240, 780],
    hiss: 0.03,
  },
  ROPE: {
    modes: [
      { f: 210, t60: 0.05, level: 0.8 },
      { f: 430, t60: 0.05, level: 1 },
      { f: 760, t60: 0.03, level: 0.7 },
      { f: 1250, t60: 0.02, level: 0.35 },
    ],
    rate: [14, 48],
    hiss: 0.05,
  },
};

/** A creak of `length` seconds: it starts, stops and changes its pitch with the movement. */
export function creaking(rng: Rng, of: keyof typeof CREAKS, length: number, pitch = 1): Wave {
  const { modes, rate, hiss } = CREAKS[of];
  const n = new Wave(length).length;
  const way = drift(n, rng, 2.2);
  const shake = drift(n, rng, 14);
  const force = drift(n, rng, 3.4);
  const speed = controlOf(n, (i) => {
    const k = Math.min(n - 1, i);
    return ratio(rate[0], rate[1], 0.5 + 0.42 * way[k] + 0.1 * shake[k]) * pitch;
  });
  const driver = slips(rng, length, speed, of === 'METAL' ? 0.05 : 0.42);
  // it lets go now and then
  for (let i = 0; i < n; i++) driver.data[i] *= Math.max(0, 0.35 + 0.75 * force[i]);
  const own = modes.map((m) => ({ ...m, f: m.f * (0.7 + 0.3 * pitch) * rng.range(0.94, 1.06) }));
  return rub(rng, driver, own, hiss).fade(Math.min(0.03, length / 5), Math.min(0.12, length / 3));
}

// ------------------------------------------------------------------------------------ doors

interface Door {
  panel: BodyOptions;
  /** Pitch of the push of the whole door. */
  low: number;
  latch: BodyOptions;
  /** Loudness of panel, push and latch (dB). */
  mix: readonly [number, number, number];
  hinge: 'WOOD' | 'METAL';
  /** How much things on it shake after it falls shut. */
  loose: number;
  room: readonly [RoomName, number];
  loud: number;
}

const DOORS = {
  WOOD: {
    panel: { material: 'wood', size: 0.88, hollow: 0.55, damped: 0.3 },
    low: 88,
    latch: { material: 'metal', size: 0.12, damped: 0.85 },
    mix: [-3, -3, -6],
    hinge: 'WOOD',
    loose: 0.35,
    room: ['room', 0.3],
    loud: 0,
  },
  HEAVY: {
    panel: { material: 'wood', size: 1, hollow: 0.25, damped: 0.15 },
    low: 56,
    latch: { material: 'metal', size: 0.42, damped: 0.75 },
    mix: [-4, -1, -6],
    hinge: 'WOOD',
    loose: 0.25,
    room: ['hall', 0.4],
    loud: 3,
  },
  METAL: {
    panel: { material: 'metal', size: 0.95, hollow: 0.5, damped: 0.72 },
    low: 74,
    latch: { material: 'metal', size: 0.3, damped: 0.7 },
    mix: [-2, -4, -5],
    hinge: 'METAL',
    loose: 0.5,
    room: ['hall', 0.25],
    loud: 3,
  },
  GLASS: {
    panel: { material: 'glass', size: 1, damped: 0.75 },
    low: 92,
    latch: { material: 'metal', size: 0.2, damped: 0.8 },
    mix: [-8, -4, -5],
    hinge: 'METAL',
    loose: 0.6,
    room: ['room', 0.35],
    loud: -1,
  },
  CAR: {
    panel: { material: 'metal', size: 0.98, hollow: 0.2, damped: 0.93 },
    low: 68,
    latch: { material: 'metal', size: 0.28, damped: 0.86 },
    mix: [-6, 0, -7],
    hinge: 'METAL',
    loose: 0.15,
    room: ['outdoors', 0.2],
    loud: 1,
  },
  CUPBOARD: {
    panel: { material: 'wood', size: 0.55, hollow: 0.6, damped: 0.4 },
    low: 150,
    latch: { material: 'wood', size: 0.1 },
    mix: [-2, -5, -8],
    hinge: 'WOOD',
    loose: 0.2,
    room: ['small', 0.3],
    loud: -6,
  },
  GATE: {
    panel: { material: 'metal', size: 0.8, damped: 0.55 },
    low: 96,
    latch: { material: 'metal', size: 0.34, damped: 0.5 },
    mix: [-3, -7, -3],
    hinge: 'METAL',
    loose: 0.8,
    room: ['outdoors', 0.2],
    loud: 0,
  },
} as const satisfies Record<string, Door>;
const DOOR_KINDS = Object.keys(DOORS) as [keyof typeof DOORS, ...(keyof typeof DOORS)[]];

const doorTail = (p: { action: string; kind: string }): number =>
  p.action === 'OPEN' ? 0.45 : p.kind === 'HEAVY' ? 1.9 : p.kind === 'METAL' ? 1.5 : 1.1;

const door = defineSound({
  id: 'sfx.door',
  label: 'Door',
  group: 'Doors, switches and tools',
  about:
    'A door that opens, closes or is slammed, with its latch, its hinges and the room. The accent is the moment it opens or falls shut.',
  words: 'open close slam latch hinge gate cupboard car locker house entrance',
  params: {
    kind: kind(
      DOOR_KINDS,
      'WOOD',
      'WOOD: a room door; HEAVY: a castle or a church; METAL: a locker or a safe room; GLASS: a shop',
    ),
    action: kind(['OPEN', 'CLOSE', 'SLAM'], 'CLOSE', 'What happens'),
    creak: share(0.25, 'How much the hinges are heard: 0 oiled … 1 a haunted house'),
    seconds: seconds(0.8, 0.1, 8, 'Seconds the door swings: before it falls shut, or after it was opened'),
  },
  seconds: (p) => (p.action === 'SLAM' ? Math.min(p.seconds, 0.35) : p.seconds) + doorTail(p),
  level: (p) => ({ OPEN: -26, CLOSE: -22, SLAM: -15 })[p.action] + DOORS[p.kind].loud,
  make(stage, p, rng) {
    const d: Door = DOORS[p.kind];
    const panel = new Body(rng.fork(1), d.panel);
    const latch = new Body(rng.fork(2), d.latch);
    const swing = p.action === 'SLAM' ? Math.min(p.seconds, 0.35) : p.seconds;
    const [panelDb, lowDb, latchDb] = d.mix;
    const shut = p.action === 'OPEN' ? 0.1 : swing;
    if (p.creak > 0) {
      const long = p.action === 'OPEN' ? swing : swing * 0.94;
      const w = creaking(
        rng.fork(3),
        d.hinge,
        long,
        p.kind === 'HEAVY' ? 0.6 : p.kind === 'CUPBOARD' ? 1.4 : 1,
      );
      stage.add(w.loud(-24 + 17 * p.creak), p.action === 'OPEN' ? shut + 0.06 : 0);
    }
    if (p.action === 'OPEN') {
      // the handle, the bolt that comes out, the door that lets go of its frame
      stage.add(latch.hit(rng, 0.35, 0.2).loud(latchDb - 7), 0);
      stage.add(latch.hit(rng, 0.6).loud(latchDb), 0.055 + rng.range(0, 0.02));
      stage.add(panel.hit(rng, 0.4, 0.5).loud(panelDb - 5), shut);
      stage.add(thud(rng, d.low * 1.4, 0.06, 0.2).loud(lowDb - 8), shut);
      stage.add(swinging(rng, swing, 0.3).loud(-19), shut);
      stage.room(d.room[0], d.room[1] * 0.7);
      return shut;
    }
    const force = p.action === 'SLAM' ? 1 : 0.55;
    stage.add(swinging(rng, swing, 0.9).loud(p.action === 'SLAM' ? -14 : -20), 0);
    // the bolt touches the plate, the door hits the frame, the bolt springs into its hole
    if (p.action === 'CLOSE') stage.add(latch.hit(rng, 0.4).loud(latchDb - 6), Math.max(0, shut - 0.022));
    stage.add(panel.hit(rng, force, p.action === 'SLAM' ? 0.12 : 0.35).loud(panelDb), shut);
    stage.add(thud(rng, d.low, p.action === 'SLAM' ? 0.17 : 0.11, 0.35).loud(lowDb), shut);
    stage.add(new Wave(0.1).white(rng).band(900, 0.5).percuss(0.0008, 0.045).loud(-6), shut);
    stage.add(latch.hit(rng, 0.8).loud(latchDb), shut + rng.range(0.016, 0.03));
    const shakes = Math.round((p.action === 'SLAM' ? 9 : 3) * d.loose + 1);
    for (let i = 0, t = shut + 0.04; i < shakes; i++) {
      t += rng.range(0.018, 0.05);
      stage.add(latch.hit(rng, 0.3, 0.1).loud(latchDb - 9 - 2.2 * i), t);
    }
    stage.room(d.room[0], d.room[1] * (p.action === 'SLAM' ? 1.2 : 0.8));
    return shut;
  },
});

/** Air moved by something flat; the peak is at `top` of its length. */
function swinging(rng: Rng, length: number, top: number): Wave {
  const w = new Wave(Math.max(0.05, length)).pink(rng);
  const at = length * top;
  return w
    .sweep(
      curve(w.length, [
        [0, 160],
        [at, 520],
        [length, 200],
      ]),
      0.8,
    )
    .shape([
      [0, 0],
      [at, 1],
      [length, 0],
    ]);
}

const creak = defineSound({
  id: 'sfx.creak',
  label: 'Creak',
  group: 'Doors, switches and tools',
  about: 'Old wood, a dry hinge or a rope under load: stairs, ships, swings, haunted houses.',
  words: 'squeak hinge floorboard stairs ship swing haunted strain bend chair',
  params: {
    material: kind(['WOOD', 'METAL', 'ROPE'], 'WOOD', 'What creaks'),
    seconds: seconds(1.2, 0.1, 15),
    pitch: share(0.5, '0 large and deep … 1 small and high'),
  },
  seconds: (p) => p.seconds + 0.3,
  level: -26,
  make(stage, p, rng) {
    stage.add(creaking(rng, p.material, p.seconds, ratio(0.45, 2.2, p.pitch)));
    stage.room('room', 0.25);
    return p.seconds * 0.4;
  },
});

const knock = defineSound({
  id: 'sfx.knock',
  label: 'Knock',
  group: 'Doors, switches and tools',
  about: 'Knuckles, a fist or a hammer on a door, a table or a pipe.',
  words: 'door visitor hammer rap tap bang',
  params: {
    on: kind(['WOOD', 'METAL', 'GLASS'], 'WOOD', 'What is knocked on'),
    with: kind(['KNUCKLES', 'FIST', 'HAMMER'], 'KNUCKLES', 'What knocks'),
    knocks: count(3, 30, 'How many'),
    pace: z.number().min(0.5).max(12).default(4).describe('Knocks a second'),
    force: share(0.5, '0 shy … 1 the police'),
  },
  seconds: (p) => (p.knocks - 1) / p.pace + (p.on === 'METAL' ? 1.4 : 0.8),
  level: (p) => -23 + 8 * (p.force - 0.5) + (p.with === 'HAMMER' ? 3 : 0),
  make(stage, p, rng) {
    const body = new Body(rng.fork(1), { material: upper(p.on), size: 0.62, hollow: 0.45, damped: 0.3 });
    const soft = { KNUCKLES: 0.2, FIST: 0.62, HAMMER: 0 }[p.with];
    for (let i = 0; i < p.knocks; i++) {
      const at = i ? i / p.pace + rng.spread(0.05 / p.pace) : 0;
      const f = (0.55 + 0.45 * p.force) * (i % 2 ? 0.86 : 1) * rng.range(0.88, 1.05);
      stage.add(body.hit(rng, f, soft).loud(0), at, f);
      stage.add(thud(rng, p.with === 'FIST' ? 95 : 165, 0.05, 0.4).loud(p.with === 'FIST' ? 0 : -10), at, f);
      stage.add(
        new Wave(0.03)
          .white(rng)
          .band(p.with === 'HAMMER' ? 3200 : 1150, 0.8)
          .percuss(0.0004, 0.014)
          .loud(-5),
        at,
        f,
      );
    }
    stage.room('room', 0.28);
  },
});

/** What a small mechanism does: [seconds, body, force, softness, dB]. */
type Click = readonly [number, BodyOptions, number, number, number];
const small = (material: Material, size: number, damped = 0.6): BodyOptions => ({ material, size, damped });
const SWITCHES: Readonly<Record<string, { clicks: readonly Click[]; loud: number }>> = {
  LIGHT: {
    clicks: [
      [0, small('plastic', 0.3), 0.5, 0.1, -5],
      [0.009, small('plastic', 0.55), 0.8, 0, 0],
      [0.013, small('metal', 0.1, 0.9), 0.4, 0, -11],
    ],
    loud: -29,
  },
  BUTTON: {
    clicks: [
      [0, small('plastic', 0.4), 0.5, 0.35, -2],
      [0.004, small('plastic', 0.15), 0.6, 0, -3],
      [0.105, small('plastic', 0.25), 0.4, 0.2, -6],
    ],
    loud: -30,
  },
  TOGGLE: {
    clicks: [
      [0, small('metal', 0.08, 0.86), 0.6, 0, -3],
      [0.007, small('metal', 0.2, 0.86), 0.8, 0, 0],
      [0.012, small('plastic', 0.6), 0.6, 0.1, -4],
    ],
    loud: -27,
  },
  LEVER: {
    clicks: [
      [0, small('metal', 0.3, 0.8), 0.4, 0.1, -10],
      [0.05, small('metal', 0.25, 0.8), 0.4, 0.1, -12],
      [0.1, small('metal', 0.28, 0.8), 0.4, 0.1, -11],
      [0.15, small('metal', 0.62, 0.72), 1, 0.05, -2],
      [0.158, small('wood', 0.7, 0.4), 0.9, 0.3, 0],
      [0.21, small('metal', 0.4, 0.7), 0.5, 0.1, -9],
    ],
    loud: -20,
  },
  LOCK: {
    clicks: [
      [0, small('metal', 0.1, 0.8), 0.4, 0, -8],
      [0.06, small('metal', 0.14, 0.8), 0.4, 0, -9],
      [0.13, small('metal', 0.12, 0.8), 0.4, 0, -8],
      [0.25, small('metal', 0.36, 0.78), 0.9, 0, 0],
      [0.262, small('wood', 0.6, 0.5), 0.7, 0.2, -2],
      [0.33, small('metal', 0.16, 0.8), 0.3, 0, -10],
    ],
    loud: -25,
  },
  CAMERA: {
    clicks: [
      [0, small('plastic', 0.35), 0.7, 0.05, -1],
      [0.006, small('metal', 0.16, 0.88), 0.6, 0, -4],
      [0.062, small('plastic', 0.45), 0.8, 0.05, 0],
      [0.071, small('metal', 0.1, 0.88), 0.5, 0, -7],
    ],
    loud: -28,
  },
  MOUSE: {
    clicks: [
      [0, small('plastic', 0.12), 0.6, 0, 0],
      [0.085, small('plastic', 0.06), 0.4, 0, -5],
    ],
    loud: -33,
  },
};
const SWITCH_KINDS = ['LIGHT', 'BUTTON', 'TOGGLE', 'LEVER', 'LOCK', 'CAMERA', 'MOUSE'] as const;

const switches = defineSound({
  id: 'sfx.switch',
  label: 'Switch',
  group: 'Doors, switches and tools',
  about:
    'Small mechanisms: a light switch, a button, a toggle, a big lever, a key in a lock, a camera, a mouse.',
  words: 'click light button lever lock key camera shutter mouse press toggle',
  params: { kind: kind(SWITCH_KINDS, 'LIGHT', 'Which one') },
  seconds: (p) => (p.kind === 'LEVER' ? 1 : 0.6),
  level: (p) => SWITCHES[p.kind].loud,
  make(stage, p, rng) {
    const { clicks } = SWITCHES[p.kind];
    clicks.forEach(([t, options, force, soft, db], i) =>
      stage.add(new Body(rng.fork(i), options).hit(rng, force, soft).loud(db), t * rng.range(0.92, 1.08)),
    );
    stage.room('small', p.kind === 'LEVER' ? 0.5 : 0.25);
    return p.kind === 'LEVER' ? 0.15 : p.kind === 'LOCK' ? 0.25 : 0;
  },
});

const JINGLES = {
  KEYS: { body: { material: 'metal', size: 0.04, damped: 0.55 }, rate: 44, kinds: 7, db: 0 },
  COINS: { body: { material: 'metal', size: 0.1, damped: 0.3 }, rate: 26, kinds: 6, db: 0 },
  CHAIN: { body: { material: 'metal', size: 0.26, damped: 0.8 }, rate: 60, kinds: 9, db: 2 },
  CUTLERY: { body: { material: 'metal', size: 0.17, damped: 0.5 }, rate: 24, kinds: 7, db: 2 },
  DISHES: { body: { material: 'ceramic', size: 0.45, damped: 0.15 }, rate: 14, kinds: 8, db: 2 },
  GLASSES: { body: { material: 'glass', size: 0.42, damped: 0.3 }, rate: 9, kinds: 5, db: 2 },
} as const satisfies Record<string, { body: BodyOptions; rate: number; kinds: number; db: number }>;

const jingle = defineSound({
  id: 'sfx.jingle',
  label: 'Jingle and clatter',
  group: 'Doors, switches and tools',
  about: 'Many small hard things against one another: keys, coins, a chain, cutlery, dishes, glasses.',
  words: 'keys coins money chain cutlery dishes plates cups kitchen rattle armour tableware clink toast',
  params: {
    kind: kind(['KEYS', 'COINS', 'CHAIN', 'CUTLERY', 'DISHES', 'GLASSES'], 'KEYS', 'What it is'),
    seconds: seconds(0.8, 0, 20, 'Seconds it goes on; 0: a single clink'),
    energy: share(0.5, '0 moved with care … 1 shaken or dropped'),
  },
  seconds: (p) => p.seconds + 0.7,
  level: (p) => -27 + JINGLES[p.kind].db + 8 * (p.energy - 0.5),
  make(stage, p, rng) {
    const k = JINGLES[p.kind];
    const things = Array.from({ length: k.kinds }, (_, i) => {
      const r = rng.fork(40 + i);
      return new Body(r, { ...k.body, size: k.body.size * r.range(0.6, 1.5) });
    });
    const hits = things.flatMap((b) => [b.hit(rng, 0.5 + 0.4 * p.energy).loud(0), b.hit(rng, 0.8).loud(0)]);
    const shake = drift(new Wave(p.seconds + 0.01).length, rng, 6);
    const rate = k.rate * (0.5 + 1.1 * p.energy);
    const at = [
      0,
      ...moments(
        rng,
        p.seconds,
        (t) => rate * Math.max(0.1, 0.55 + 0.45 * shake[Math.floor(t * 48000)]),
        rate,
      ),
    ];
    for (const t of at) stage.add(rng.pick(hits), t, t ? 0.9 * uneven(rng, 1.2) : 0.9);
    stage.room('small', 0.2);
  },
});

// ------------------------------------------------------------------------------------ impacts

export const IMPACT_MATERIALS = ['WOOD', 'METAL', 'GLASS', 'CERAMIC', 'STONE', 'PLASTIC', 'SOFT'] as const;

const impactTail = (p: { material: string; size: number }): number =>
  p.material === 'METAL'
    ? lerp(1.1, 3, p.size)
    : p.material === 'GLASS'
      ? lerp(0.7, 1.5, p.size)
      : lerp(0.45, 0.9, p.size);

/** Moments and forces of a thing that bounces: each fall is a little shorter than the one before. */
function bounceTimes(rng: Rng, bounces: number, size: number, material: string): [number, number][] {
  const back =
    { SOFT: 0.3, WOOD: 0.45, STONE: 0.35, METAL: 0.55, PLASTIC: 0.66, GLASS: 0.5, CERAMIC: 0.45 }[material] ??
    0.5;
  const out: [number, number][] = [[0, 1]];
  let gap = lerp(0.24, 0.36, size) * rng.range(0.9, 1.1);
  let force = 1;
  let t = 0;
  for (let i = 0; i < bounces; i++) {
    t += gap;
    force *= back * rng.range(1.05, 1.3);
    out.push([t, force]);
    gap *= back * rng.range(1.1, 1.35);
  }
  return out;
}

const bouncing = (p: { bounces: number; size: number }): number =>
  p.bounces ? 0.4 + 0.45 * p.bounces ** 0.5 : 0;

const impact = defineSound({
  id: 'sfx.impact',
  label: 'Impact',
  group: 'Impacts and breaking',
  about:
    'One thing hits another: a dropped box, a pan, a stone, a cup put down, a pillow. Material and size decide the tone; the same seed is the same thing.',
  words: 'hit bang bump thud crash drop collision knock clang bonk metal wood stone punch box',
  params: {
    material: kind(IMPACT_MATERIALS, 'WOOD', 'What it is made of; SOFT: a cushion, a sack, a body'),
    size: share(0.4, '0 fits in a hand … 0.5 a chair … 1 a car or a gate'),
    force: share(0.6, '0 put down … 1 thrown'),
    hollow: share(0, '0 solid … 1 a box, a barrel, a tank'),
    damped: share(0, '0 rings freely … 1 lies on something that stops it'),
    bounces: z.number().int().min(0).max(12).default(0).describe('How often it bounces after the first hit'),
  },
  seconds: (p) => impactTail(p) + bouncing(p),
  level: (p) => -21 + 10 * (p.force - 0.6) + 5 * (p.size - 0.4) + (p.material === 'SOFT' ? -3 : 0),
  make(stage, p, rng) {
    const body = new Body(rng.fork(1), {
      material: upper(p.material),
      size: p.size,
      hollow: p.hollow,
      damped: p.damped,
    });
    for (const [t, f] of bounceTimes(rng, p.bounces, p.size, p.material)) {
      const force = p.force * f;
      stage.add(body.hit(rng, force).loud(0), t, f);
      if (p.material === 'SOFT')
        stage.add(thud(rng, ratio(190, 58, p.size), 0.05 + 0.1 * p.size, 0.6).loud(-2), t, f);
    }
    stage.room('room', 0.18);
  },
});

/** A splinter of glass: a few high tones that die at once. */
function splinter(rng: Rng, low: number, high: number, long: number): Wave {
  const f = ratio(low, high, rng.next());
  const t60 = long * rng.range(0.4, 1.4) * (3000 / f) ** 0.5;
  const w = new Wave(t60 * 1.1 + 0.01);
  const modes = GLASS.slice(0, 4).map((r, i) => ({
    f: f * r ** 0.8 * rng.range(0.95, 1.05),
    t60: t60 / (1 + 0.5 * i),
    level: rng.range(0.4, 1) / (1 + 0.6 * i),
  }));
  ring(w.data, modes, blow(0.00025), 1);
  w.add(new Wave(0.004).white(rng).high(3500).percuss(0.0002, 0.003), 0, 0.12);
  return w.level();
}

const glassBreak = defineSound({
  id: 'sfx.glass_break',
  label: 'Breaking glass',
  group: 'Impacts and breaking',
  about:
    'A window, a bottle or a drinking glass breaks: the crack, the shards that fall, the last splinters.',
  words: 'window bottle shatter smash shards crash mirror vase',
  params: {
    kind: kind(['WINDOW', 'BOTTLE', 'GLASS'], 'WINDOW', 'What breaks'),
    size: share(0.5, '0 small … 1 a shop window'),
    fall: z.number().min(0).max(3).default(1).describe('Metres the shards fall to the floor'),
  },
  channels: 2,
  seconds: (p) => 1.3 + 0.9 * p.size + Math.sqrt((2 * p.fall) / 9.8),
  level: (p) => -18 + 6 * (p.size - 0.5) + (p.kind === 'WINDOW' ? 0 : -3),
  make(stage, p, rng) {
    const big = p.kind === 'WINDOW' ? 1 : 0.45;
    const pane = new Body(rng.fork(1), {
      material: 'glass',
      size: p.kind === 'GLASS' ? 0.25 : lerp(0.5, 1, p.size),
      damped: 0.6,
    });
    stage.add(pane.hit(rng, 1).loud(-5));
    // the crack runs through the pane: three or four tears within a few hundredths of a second
    for (let i = 0, t = 0; i < 4; i++, t += rng.range(0.006, 0.022))
      stage.add(
        new Wave(0.07)
          .white(rng)
          .high(1300)
          .percuss(0.0003, rng.range(0.02, 0.06))
          .loud(-3 - 2.5 * i),
        t,
        1,
        rng.spread(0.4),
      );
    if (p.kind !== 'GLASS') stage.add(thud(rng, 140, 0.07, 0.8).loud(-10));
    const shards = takes(rng.fork(2), 26, (r) => splinter(r, p.kind === 'WINDOW' ? 2300 : 2800, 11000, 0.09));
    const number = Math.round(lerp(120, 520, p.size) * big);
    const land = Math.sqrt((2 * p.fall) / 9.8);
    const tinkle = (at: number, length: number, many: number, db: number) => {
      const w = [new Wave(length + 0.3), new Wave(length + 0.3)];
      for (let i = 0; i < many; i++) {
        const t = length * rng.next() ** 2.1;
        const shard = rng.pick(shards);
        const g = uneven(rng, 3.2) * (1 - 0.55 * (t / length));
        const side = rng.next();
        w[0].add(shard, t, g * Math.sqrt(1 - side));
        w[1].add(shard, t, g * Math.sqrt(side));
      }
      const scale = 10 ** (db / 20) / Math.max(1e-6, 10 ** (loudest(w[0]) / 20));
      stage.pair(w[0], w[1], at, scale);
    };
    tinkle(0.004, 0.3, Math.round(number * 0.4), -3);
    if (p.fall > 0) tinkle(land * 0.92, 0.55 + 0.45 * p.size, Math.round(number * 0.6), -1);
    tinkle(land * 0.92 + 0.12, 0.9 + 0.7 * p.size, Math.round(number * 0.12), -13);
    stage.room('room', 0.22);
  },
});

const loudest = (w: Wave): number => {
  const copy = w.copy();
  const before = copy.top();
  copy.loud(0);
  return before > 0 ? 20 * Math.log10(before / copy.top()) : -200;
};

const debris = defineSound({
  id: 'sfx.debris',
  label: 'Falling debris',
  group: 'Impacts and breaking',
  about:
    'Stones, planks, scrap or crystals come down and settle: after an explosion, a collapse, a clumsy moment in a workshop.',
  words: 'rubble rocks avalanche collapse crumble stones planks scrap wreck ruin pile clatter',
  params: {
    material: kind(['STONE', 'WOOD', 'METAL', 'GLASS', 'CERAMIC'], 'STONE', 'What falls'),
    amount: share(0.5, '0 a handful … 1 a wall'),
    size: share(0.45, '0 crumbs … 1 boulders'),
    seconds: seconds(2, 0.3, 15, 'Seconds until the last piece has landed'),
  },
  channels: 2,
  seconds: (p) => p.seconds + 1,
  level: (p) => -19 + 7 * (p.amount - 0.5) + 4 * (p.size - 0.45),
  make(stage, p, rng) {
    const things = Array.from({ length: 12 }, (_, i) => {
      const r = rng.fork(60 + i);
      // most pieces are small
      const s = p.size * (0.12 + 0.88 * (i / 11) ** 1.6);
      return {
        size: s,
        body: new Body(r, { material: upper(p.material), size: s, damped: r.range(0.3, 0.7) }),
      };
    });
    const hits = things.map(({ size, body }) => ({
      size,
      waves: [0, 1, 2].map(() => body.hit(rng, rng.range(0.4, 1)).loud(-12 + 16 * size)),
    }));
    const rate = lerp(9, 130, p.amount);
    const falls = (t: number) =>
      rate * (t < p.seconds * 0.12 ? 1 : (1 - (t - p.seconds * 0.12) / (p.seconds * 0.88)) ** 1.8);
    for (const t of moments(rng, p.seconds, falls, rate)) {
      const k = Math.min(11, Math.floor(12 * rng.next() ** 1.7));
      stage.add(rng.pick(hits[k].waves), t, 0.25 + 0.75 * uneven(rng, 1.5), rng.spread(0.8));
      if (hits[k].size > 0.4)
        stage.add(
          thud(rng, ratio(120, 50, hits[k].size), 0.12, 0.3).loud(-13 + 12 * hits[k].size),
          t,
          1,
          rng.spread(0.3),
        );
    }
    // dust and crumbs under it all
    const bed = [0, 1].map(() => {
      const w = new Wave(p.seconds + 0.6);
      w.dust(
        rng,
        curve(w.length, [
          [0, 900],
          [p.seconds * 0.3, 1400],
          [p.seconds + 0.6, 40],
        ]),
        1,
      );
      return w
        .band(p.material === 'WOOD' ? 1500 : 2600, 0.5)
        .shape(
          [
            [0, 0.6],
            [p.seconds * 0.2, 1],
            [p.seconds, 0.35],
            [p.seconds + 0.6, 0],
          ],
          1,
        )
        .loud(-13);
    });
    stage.pair(bed[0], bed[1]);
    stage.room('outdoors', 0.3);
  },
});

const scrape = defineSound({
  id: 'sfx.scrape',
  label: 'Scrape',
  group: 'Impacts and breaking',
  about: 'Something is dragged or scratched along: a chair, a stone lid, a sword on a wall, a sledge.',
  words: 'drag slide grind scratch chair furniture stone lid sword friction',
  params: {
    material: kind(['WOOD', 'STONE', 'METAL', 'PLASTIC', 'CERAMIC'], 'WOOD', 'What is dragged'),
    size: share(0.5, '0 a knife … 1 a stone slab'),
    seconds: seconds(1.2, 0.1, 20),
    pressure: share(0.5, '0 light and hissing … 1 heavy, it judders and squeals'),
  },
  seconds: (p) => p.seconds + 0.35,
  level: (p) => -24 + 6 * (p.pressure - 0.5) + 4 * (p.size - 0.5),
  make(stage, p, rng) {
    const length = p.seconds;
    const body = new Body(rng.fork(1), { material: upper(p.material), size: p.size, damped: 0.6 });
    const w = new Wave(length);
    const n = w.length;
    const move = drift(n, rng, 1.6);
    const speed = controlOf(n, (i) => Math.max(0.1, 0.8 + 0.4 * move[Math.min(n - 1, i)]));
    // the unevenness that is run over: the larger the thing, the slower
    const bumps = new Wave(length).dust(
      rng,
      controlOf(n, (i) => ratio(2600, 500, p.size) * speed[Math.min(n - 1, i)]),
      1.6,
    );
    bumps.add(
      slips(
        rng,
        length,
        controlOf(n, (i) => ratio(150, 34, p.size) * speed[Math.min(n - 1, i)]),
        0.5,
      ),
      0,
      0.2 + 1.6 * p.pressure ** 2,
    );
    const rung = rub(
      rng,
      bumps,
      body.modes.map((m) => ({ ...m, t60: Math.min(m.t60, 0.12) })),
      0.25,
    );
    const grain = new Wave(length).white(rng).band(ratio(4200, 1100, p.size), 0.6);
    const rough = drift(n, rng, 40);
    for (let i = 0; i < n; i++) {
      rung.data[i] *= speed[i] ** 1.5;
      grain.data[i] *= speed[i] * (0.6 + 0.4 * rough[i]);
    }
    stage.add(rung.loud(0));
    stage.add(grain.loud(-6 - 6 * p.pressure));
    if (p.size > 0.4)
      stage.add(
        new Wave(length)
          .brown(rng)
          .high(35)
          .low(190)
          .loud(-16 + 12 * p.size),
      );
    stage.each((x) =>
      x.shape(
        [
          [0, 0],
          [Math.min(0.06, length / 4), 1],
          [length * 0.88, 0.9],
          [length, 0],
        ],
        1,
      ),
    );
    stage.room('room', 0.2);
  },
});

export const THING_SOUNDS: readonly SoundGenerator[] = [
  door,
  creak,
  knock,
  switches,
  jingle,
  impact,
  glassBreak,
  debris,
  scrape,
];
