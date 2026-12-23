import type { Rng } from '../../generate/random';
import { SOUND_RATE } from '../pcm';
import { samplesOf } from './control';
import { calm } from './filters';
import { loudestOf } from './level';
import { Wave } from './wave';

/*
 * Things that ring when they are struck: a sum of tones that die away (modes), started by a short push
 * whose length says how hard the two things are. A body keeps its tones from blow to blow and only their
 * mixture changes, so a knock on a door is the same door each time.
 */

/** One tone of a body: its pitch, the seconds it takes to fall by 60 dB, and its level. */
export interface Mode {
  f: number;
  t60: number;
  level: number;
}

/**
 * Adds the tones of a body driven by `blow` (a force over time). A blow of area 1 makes a tone far slower
 * than the blow ring at its level; tones faster than the blow stay quiet, as on real things.
 */
export function ring(out: Float32Array, modes: readonly Mode[], blow: Float32Array, gain = 1): void {
  const n = out.length;
  const m = Math.min(n, blow.length);
  for (const { f, t60, level } of modes) {
    if (!(f > 10 && f < 0.42 * SOUND_RATE) || !(level > 0)) continue;
    const w = (2 * Math.PI * f) / SOUND_RATE;
    const r = 10 ** (-3 / (Math.max(0.002, t60) * SOUND_RATE));
    const a = 2 * r * Math.cos(w);
    const b = r * r;
    const g = Math.sin(w) * level * gain;
    let y1 = 0;
    let y2 = 0;
    for (let i = 0; i < m; i++) {
      const y = g * blow[i] + a * y1 - b * y2;
      y2 = y1;
      y1 = y;
      out[i] += y;
    }
    // then it rings by itself until it is 90 dB down
    const end = Math.min(n, m + Math.ceil(1.5 * t60 * SOUND_RATE));
    for (let i = m; i < end; i++) {
      const y = a * y1 - b * y2;
      y2 = y1;
      y1 = y;
      out[i] += y;
    }
    y1 = calm(y1);
  }
}

/** The push of a blow: `seconds` long, area 1; `rough` breaks it up, as uneven surfaces do. */
export function blow(seconds: number, rng: Rng | null = null, rough = 0): Float32Array {
  const n = Math.max(2, samplesOf(seconds));
  const out = new Float32Array(n);
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const v = 0.5 - 0.5 * Math.cos((2 * Math.PI * (i + 0.5)) / n);
    out[i] = rng && rough ? v * (1 + rough * (rng.next() * 4 - 2)) : v;
    sum += v;
  }
  for (let i = 0; i < n; i++) out[i] /= sum;
  return out;
}

/** Pitches of a bar that is free at both ends (xylophones, planks, dropped sticks). */
export const BAR = [1, 2.756, 5.404, 8.933, 13.34, 18.64];
/** Pitches of a drinking glass, a bowl or a jar on its rim. */
export const GLASS = [1, 2.32, 4.25, 6.63, 9.38, 12.22];

/** Pitches of a plate or panel whose sides are 1 : `aspect`, the lowest first, as ratios to the lowest. */
export function plate(aspect: number, count: number): number[] {
  const out: number[] = [];
  const most = Math.ceil(Math.sqrt(count)) * 2 + 2;
  for (let m = 1; m <= most; m++) for (let k = 1; k <= most; k++) out.push(m * m + (k * aspect) ** 2);
  out.sort((a, b) => a - b);
  return out.slice(0, count).map((v) => v / out[0]);
}

export const MATERIALS = ['wood', 'metal', 'glass', 'ceramic', 'stone', 'plastic', 'soft'] as const;
export type Material = (typeof MATERIALS)[number];

interface MaterialSound {
  /** Lowest pitch of the smallest and of the largest thing (Hz). */
  low: readonly [number, number];
  /** Share of a turn's energy it loses: how fast high tones die. */
  loss: number;
  /** The longest it rings, for the smallest and the largest thing (s). */
  longest: readonly [number, number];
  /** Length of a middling blow (ms), for the smallest and the largest thing. */
  contact: readonly [number, number];
  /** The crack of the surfaces themselves: pitch, and loudness against its tones (dB). */
  crack: readonly [number, number];
  /** Loudness of the push into the floor and the air (dB), for the smallest and the largest thing. */
  push: readonly [number, number];
  partials: number;
  /** How the level falls towards the higher tones (power of the ratio). */
  fall: number;
}

const SOUNDS: Readonly<Record<Material, MaterialSound>> = {
  wood: {
    low: [980, 110],
    loss: 0.034,
    longest: [0.09, 0.3],
    contact: [0.8, 2.2],
    crack: [2300, -5],
    push: [-18, -7],
    partials: 18,
    fall: 0.4,
  },
  metal: {
    low: [1500, 170],
    loss: 0.0011,
    longest: [0.9, 3.2],
    contact: [0.2, 0.6],
    crack: [5000, -9],
    push: [-26, -11],
    partials: 28,
    fall: 0.3,
  },
  glass: {
    low: [2900, 780],
    loss: 0.0028,
    longest: [0.5, 1.5],
    contact: [0.14, 0.3],
    crack: [6500, -8],
    push: [-34, -20],
    partials: 6,
    fall: 0.55,
  },
  ceramic: {
    low: [2200, 620],
    loss: 0.011,
    longest: [0.14, 0.36],
    contact: [0.18, 0.4],
    crack: [5200, -5],
    push: [-24, -14],
    partials: 10,
    fall: 0.5,
  },
  stone: {
    low: [2300, 420],
    loss: 0.04,
    longest: [0.04, 0.1],
    contact: [0.3, 0.7],
    crack: [2600, 1],
    push: [-16, -8],
    partials: 12,
    fall: 0.35,
  },
  plastic: {
    low: [1250, 260],
    loss: 0.06,
    longest: [0.05, 0.13],
    contact: [0.6, 1.5],
    crack: [2900, -4],
    push: [-18, -10],
    partials: 11,
    fall: 0.45,
  },
  soft: {
    low: [240, 70],
    loss: 0.4,
    longest: [0.05, 0.09],
    contact: [6, 14],
    crack: [620, 0],
    push: [-4, -1],
    partials: 2,
    fall: 1,
  },
};

const mix = (range: readonly [number, number], t: number): number => range[0] + (range[1] - range[0]) * t;

export interface BodyOptions {
  material: Material;
  /** 0 fits in a hand … 1 as large as a door or a car. */
  size: number;
  /** 0 solid … 1 a box, a barrel, a tank. */
  hollow?: number;
  /** 0 hangs free … 1 held so that it only clacks. */
  damped?: number;
}

/** A thing that can be struck. The same seed makes the same thing. */
export class Body {
  readonly modes: Mode[] = [];
  private readonly sound: MaterialSound;
  private readonly size: number;

  constructor(
    rng: Rng,
    readonly options: BodyOptions,
  ) {
    const s = (this.sound = SOUNDS[options.material]);
    const size = (this.size = Math.min(1, Math.max(0, options.size)));
    const low = s.low[0] * (s.low[1] / s.low[0]) ** size * (1 + rng.spread(0.06));
    const hollow = options.hollow ?? 0;
    const longest = Math.max(0.006, mix(s.longest, size) * (1 - 0.97 * (options.damped ?? 0)) ** 1.5);
    const ratios =
      options.material === 'glass'
        ? GLASS
        : options.material === 'wood' && size < 0.25
          ? [...BAR.slice(0, 4), ...plate(1.9, 6).map((r) => r * 1.7)]
          : plate(0.55 + rng.next() * 0.35, s.partials);
    for (const r of ratios) {
      const f = low * r ** (options.material === 'metal' ? 0.92 : 0.97) * (1 + rng.spread(0.03));
      const t60 = 1 / (1 / longest + (s.loss * f) / 2.2);
      // no two things weigh their tones alike, and the lowest is seldom the loudest
      const level = r ** -s.fall * rng.range(0.3, 1);
      this.modes.push({ f, t60, level });
      // a ring that is not quite round has each tone twice: it shimmers
      if (s.loss < 0.004 && f < 6000)
        this.modes.push({
          f: f * (1 + rng.range(0.0012, 0.004)),
          t60: t60 * rng.range(0.7, 1),
          level: level * 0.6,
        });
    }
    // the air in it
    const cavity = (900 * 0.12 ** size + 40) * (1 + rng.spread(0.1));
    if (hollow > 0)
      for (const [r, l] of [
        [1, 1.5],
        [1.93, 0.7],
        [2.81, 0.4],
      ])
        this.modes.push({ f: cavity * r, t60: 0.07 + 0.2 * size, level: l * hollow });
  }

  /**
   * The sound of a blow of `force` 0…1 somewhere on it. `soft` 0…1 is what strikes it: a hammer, a shoe, a
   * fist, a pillow.
   */
  hit(rng: Rng, force = 0.6, soft = 0, seconds?: number): Wave {
    const s = this.sound;
    const contact = (mix(s.contact, this.size) / 1000) * (1.45 - 0.75 * force) * (1 + 9 * soft);
    const longest = Math.max(...this.modes.map((m) => m.t60));
    const out = new Wave(seconds ?? Math.min(6, Math.max(0.1, longest * 1.15)));
    // another place on it: the same tones in another mixture
    const modes = this.modes.map((m) => ({ ...m, level: m.level * rng.range(0.5, 1.1) }));
    ring(out.data, modes, blow(contact, rng, 0.5 * (1 - soft)), 1);
    out.loud(0);
    // the crack of the surfaces: a short burst, brighter the harder the blow
    const [pitch, crack] = s.crack;
    out.add(
      new Wave(0.004 + contact * 9)
        .white(rng)
        .band(pitch * (0.75 + 0.5 * force) * (1 - 0.7 * soft) * rng.range(0.9, 1.1), 0.7)
        .percuss(0.0002 + 0.002 * soft, 0.003 + contact * 8)
        .loud(crack + 8 * (force - 0.6) - 12 * soft),
    );
    const low = 160 * 0.42 ** this.size;
    out.add(thump(low * 1.7, low, 0.04 + 0.08 * this.size).loud(mix(s.push, this.size) + 4 * soft));
    return out.gain(0.25 + 0.75 * force);
  }
}

/**
 * Something heavy lands: a dull push with the overtones and the breath of noise that make it heard on
 * small loudspeakers too. `hard` 0…1.
 */
export function thud(rng: Rng, hz: number, seconds: number, hard = 0.3): Wave {
  const out = thump(hz * 1.8, hz, seconds).drive(1.6 + hard);
  out.add(
    new Wave(seconds)
      .white(rng)
      .low(hz * (3 + 5 * hard), 0.8)
      .high(hz * 0.8)
      .percuss(0.0015, seconds * 0.75)
      .loud(-3),
    0,
    // as loud as the push itself, or a little below it
    10 ** (loudestOf(out.data) / 20) * (0.8 + 0.5 * hard),
  );
  return out;
}

/** A dull push: a low tone that falls from `from` to `to` and dies in `seconds`. */
export function thump(from: number, to: number, seconds: number): Wave {
  const out = new Wave(seconds * 1.6);
  const x = out.data;
  const fall = 6 / (seconds * SOUND_RATE);
  const k = 10 ** (-3 / (seconds * 1.4 * SOUND_RATE));
  let turn = 0;
  let e = 1;
  const rise = Math.max(1, Math.round(0.0025 * SOUND_RATE));
  for (let i = 0; i < x.length; i++) {
    x[i] = Math.sin(2 * Math.PI * turn) * e * (i < rise ? i / rise : 1);
    turn += (to + (from - to) * Math.exp(-fall * i)) / SOUND_RATE;
    e *= k;
  }
  return out;
}
