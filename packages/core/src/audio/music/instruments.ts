import { Rng } from '../../generate/random';
import { pluck } from '../dsp/string';
import { Wave } from '../dsp/wave';
import { SOUND_RATE } from '../pcm';
import { hertz } from './theory';
import {
  body,
  held,
  highpass,
  lowpass,
  play,
  ring,
  rub,
  samples,
  soften,
  waveTable,
  type Partial_,
  type Way,
} from './voices-of';

/*
 * The instruments of the score, every one made here: struck, plucked, bowed, blown and sung. Each plays a
 * note from its pitch, length and force; loudness is brought to the force afterwards (perform.ts), so that
 * here only the colour depends on it.
 */

export interface Struck {
  pitch: number;
  /** Seconds the note is held. */
  seconds: number;
  /** 0…1. */
  force: number;
  way?: Way;
  rng: Rng;
}

export interface Instrument {
  label: string;
  /** Lowest and highest pitch (MIDI); none: a drum. */
  range?: readonly [number, number];
  /** Whether its notes last as long as they are held. */
  holds: boolean;
  /** Level against the others (dB), place (−1…1), and share of the hall in it (0…1). */
  db: number;
  pan: number;
  hall: number;
  /** One channel, or two when it is wide in itself. */
  make(n: Struck): Wave | [Wave, Wave];
}

/** A solo player shapes every long note. */
const breathing = (way: Way | undefined, seconds: number): Way | undefined =>
  way ?? (seconds > 0.9 ? 'SWELL' : undefined);

const wave = (seconds: number): Wave => new Wave(new Float32Array(samples(seconds)));

// ------------------------------------------------------------------------------------ struck

/** A grand piano with soft hammers: stiff strings in pairs, a quick and a slow decay, felt and wood. */
function piano({ pitch, seconds, force, rng }: Struck): Wave {
  const f = hertz(pitch);
  // the pedal lets notes run into each other a little
  const lasts = Math.min(9, seconds + 0.45);
  const damp = pitch > 88 ? 1.5 : 0.28;
  const w = wave(lasts + damp);
  const x = w.data;
  const stiff = 0.00012 * 2 ** (((pitch - 36) / 12) * 0.95);
  const t60 = Math.max(0.9, 11 * 2 ** (-(pitch - 48) / 17));
  const soft = 500 + 2600 * force ** 1.4 + f * 0.9;
  const partials: Partial_[] = [];
  for (let k = 1; k <= 28; k++) {
    const at = k * f * Math.sqrt(1 + stiff * k * k);
    if (at > 11000) break;
    // struck at an eighth of its length: the eighth partial is missing
    const place = Math.abs(Math.sin((Math.PI * k) / 8.2)) + 0.05;
    const level = (place * Math.exp(-at / soft)) / k ** 0.35;
    const long = t60 / (1 + 0.32 * (k - 1) + (at / 3800) ** 2);
    const apart = rng.range(0.00018, 0.0005);
    partials.push(
      [at * (1 + apart), level * 0.62, long * 0.42],
      [at * (1 - apart), level * 0.38, long * 1.25],
    );
  }
  ring(x, partials, rng, 0.0016 + 0.0025 * (1 - force));
  const top = w.top() || 1;
  // the hammer's felt and the wood behind it
  const knock = new Wave(0.09)
    .white(rng)
    .low(240 + 500 * force)
    .high(60)
    .percuss(0.002, 0.07);
  w.add(knock.level(top * (0.05 + 0.1 * force)));
  const hold = Math.round(lasts * SOUND_RATE);
  for (let i = hold; i < x.length; i++) x[i] *= Math.max(0, 1 - (i - hold) / (x.length - hold)) ** 2.5;
  body(x, [
    [180, 1.5, 1],
    [420, -2, 0.9],
    [2400, 1.5, 0.8],
  ]);
  return w;
}

/** The comb of a music box: clamped teeth, a pure tone with a glassy ping, in a small wooden case. */
function musicBox({ pitch, force, rng }: Struck): Wave {
  const f = hertz(pitch) * 2 ** ((((pitch * 7919) % 9) - 4) / 1200);
  const t60 = 3.4 * 2 ** (-(pitch - 72) / 16);
  const w = wave(Math.min(4.5, t60 * 1.15));
  ring(
    w.data,
    [
      [f, 1, t60],
      [f * 1.0016, 0.3, t60 * 1.2],
      [f * 2.003, 0.045, t60 * 0.4],
      [f * 6.27, 0.13 + 0.12 * force, 0.2],
      [f * 17.5, 0.05 * force, 0.035],
    ],
    rng,
    0.0006,
  );
  // the pin lets go of the tooth
  w.add(
    new Wave(0.012)
      .white(rng)
      .band(5200, 0.8)
      .percuss(0.0003, 0.008)
      .level(0.05 + 0.08 * force),
  );
  body(w.data, [
    [620, 2.5, 1.2],
    [1250, 2, 1.5],
  ]);
  return w;
}

function celesta({ pitch, force, rng }: Struck): Wave {
  const f = hertz(pitch);
  const t60 = 3.2 * 2 ** (-(pitch - 72) / 22);
  const w = wave(Math.min(4, t60 * 1.1));
  ring(
    w.data,
    [
      [f, 1, t60],
      [f * 2.0, 0.08, t60 * 0.6],
      [f * 3.98, 0.12 * (0.4 + force), t60 * 0.22],
      [f * 10.2, 0.05 * force, 0.07],
    ],
    rng,
    0.0018,
  );
  w.add(new Wave(0.03).white(rng).band(900, 0.7).percuss(0.001, 0.02).level(0.05));
  return w;
}

function marimba({ pitch, force, rng }: Struck): Wave {
  const f = hertz(pitch);
  const t60 = 1.5 * 2 ** (-(pitch - 55) / 15);
  const w = wave(Math.min(2.5, t60 * 1.2 + 0.1));
  ring(
    w.data,
    [
      [f, 1, t60],
      [f * 3.93, 0.2 * (0.35 + force), t60 * 0.24],
      [f * 9.4, 0.09 * force, t60 * 0.08],
    ],
    rng,
    0.0012,
  );
  w.add(
    new Wave(0.04)
      .white(rng)
      .band(420, 0.7)
      .percuss(0.0008, 0.025)
      .level(0.1 + 0.08 * force),
  );
  return w;
}

/** The rims of glasses under a wet finger. */
function glass({ pitch, seconds, way, rng }: Struck): [Wave, Wave] {
  const f = hertz(pitch);
  const level = held(seconds, Math.min(0.7, seconds * 0.4), 0.9, way, 0.05);
  const table = waveTable(f, (h) => [0, 1, 0.09, 0.03, 0.008][h] ?? 0, rng);
  const side = (): Wave => {
    const w = wave(seconds + 0.9);
    play(
      w.data,
      table,
      f,
      { off: rng.spread(4), late: 0.02, depth: 3, rate: 4.4, after: 0.2, shake: 0.14 },
      level,
      rng,
    );
    rub(w.data, rng, Math.min(9000, f * 3.2), 1.5, 0.05, level);
    return w;
  };
  return [side(), side()];
}

// ------------------------------------------------------------------------------------ plucked

function harp({ pitch, force, rng }: Struck): Wave {
  const f = hertz(pitch);
  const t60 = Math.max(0.7, 5.2 * 2 ** (-(pitch - 48) / 20));
  const w = pluck(rng, {
    freq: f,
    seconds: Math.min(4.5, t60 * 0.95),
    t60,
    bright: 0.22 + 0.42 * force,
    damp: 0.42,
    at: 0.36,
  });
  // the soundboard and the soft side of the finger
  lowpass(w.data, Math.min(9000, 1500 + f * 4 + 2500 * force), 0.6);
  body(w.data, [
    [210, 3, 1],
    [480, 1.5, 1.2],
  ]);
  highpass(w.data, Math.min(400, f * 0.6));
  w.fade(0.0008, 0.3);
  return w;
}

function guitar({ pitch, seconds, force, rng }: Struck): Wave {
  const f = hertz(pitch);
  const t60 = Math.max(0.6, 3.4 * 2 ** (-(pitch - 45) / 18));
  const w = pluck(rng, {
    freq: f,
    seconds: Math.min(t60, seconds + 1.1),
    t60,
    bright: 0.16 + 0.35 * force,
    damp: 0.55,
    at: 0.2,
  });
  body(w.data, [
    [105, 5, 2],
    [205, 4, 2],
    [410, 2, 2],
    [2600, 2, 1],
  ]);
  soften(w.data, 5200);
  w.add(
    new Wave(0.02)
      .white(rng)
      .band(1800, 0.6)
      .percuss(0.0005, 0.012)
      .level(0.03 * w.top()),
  );
  w.fade(0.0008, Math.min(0.35, w.seconds * 0.4));
  return w;
}

function pizzicato({ pitch, force, rng }: Struck): [Wave, Wave] {
  const f = hertz(pitch);
  const side = (): Wave => {
    const w = wave(1);
    for (let i = 0; i < 3; i++) {
      const p = pluck(rng, {
        freq: f * 2 ** (rng.spread(7) / 1200),
        seconds: 0.9,
        t60: Math.max(0.24, 0.85 * 2 ** (-(pitch - 45) / 18)),
        bright: 0.15 + 0.35 * force,
        damp: 0.6,
        at: 0.22,
      });
      w.add(p, rng.range(0, 0.011), rng.range(0.7, 1));
    }
    body(w.data, [
      [270, 4, 1.4],
      [480, 3, 1.4],
      [1200, -3, 1],
    ]);
    lowpass(w.data, 2800 + 2200 * force);
    w.fade(0.0008, 0.2);
    return w;
  };
  return [side(), side()];
}

function bassGuitar({ pitch, seconds, force, rng }: Struck): Wave {
  const f = hertz(pitch);
  const w = pluck(rng, {
    freq: f,
    seconds: seconds + 0.12,
    t60: 4,
    bright: 0.2 + 0.25 * force,
    damp: 0.6,
    at: 0.18,
  });
  lowpass(w.data, 900 + 900 * force, 0.8);
  w.level(1).drive(1.4);
  w.fade(0.002, Math.min(0.1, w.seconds * 0.4));
  return w;
}

// ------------------------------------------------------------------------------------ bowed

/** The case of a violin family instrument over the octave it sounds in. */
const VIOLIN: readonly (readonly [number, number, number])[] = [
  [285, 3.5, 2],
  [480, 3, 1.8],
  [780, -3, 1.4],
  [1150, 2, 1.6],
  [2600, 4, 0.9],
];
const CELLO: readonly (readonly [number, number, number])[] = [
  [98, 3, 2.2],
  [190, 4, 2],
  [330, 2.5, 1.8],
  [620, -3.5, 1.2],
  [1500, 2.5, 1.2],
  [2300, 3, 1],
];

interface Section {
  players: number;
  attack: number;
  release: number;
  noise: number;
  depth: number;
  low: number;
  /** Hz below which the case gives nothing back; default: just under the note. */
  above?: number;
  case: readonly (readonly [number, number, number])[];
}

/** A section of players: each with a pitch, a vibrato and a moment of its own; two sides of the stage. */
function bowed(n: Struck, s: Section): [Wave, Wave] {
  const { pitch, seconds, force, way, rng } = n;
  const f = hertz(pitch);
  const attack = Math.min(s.attack, seconds * 0.45);
  const level = held(seconds, attack, s.release, way);
  // Helmholtz' sawtooth, a little darker, and dark when it is soft
  const tables = [0, 1].map(() =>
    waveTable(f, (h, hz) => (1 / h ** 1.08) * (1 / (1 + (hz / s.low) ** 2)), rng),
  );
  const side = (left: boolean): Wave => {
    const w = wave(seconds + s.release + 0.05);
    const own = Math.ceil(s.players / 2);
    for (let i = 0; i < own; i++) {
      const strokes = rng.range(12, 15.5);
      const turn = rng.next();
      const shaken =
        way === 'TREMBLE'
          ? (t: number) => {
              const x = (strokes * t + turn) % 1;
              return level(t) * (0.35 + 0.65 * Math.sin(Math.PI * x) ** 0.6);
            }
          : level;
      play(
        w.data,
        tables[i % 2],
        f,
        {
          off: rng.spread(8),
          late: rng.range(0, way ? 0.03 : 0.022),
          depth: s.depth * rng.range(0.7, 1.2),
          rate: rng.range(5, 6.3),
          after: rng.range(0.05, 0.25),
          shake: 0.05,
        },
        shaken,
        rng,
      );
    }
    w.gain(1 / Math.sqrt(own));
    rub(
      w.data,
      rng,
      left ? 2100 : 2700,
      0.6,
      s.noise * (0.5 + 0.8 * force) * (way === 'TREMBLE' ? 1.8 : 1),
      level,
    );
    body(w.data, s.case);
    lowpass(w.data, 2000 + 5200 * force ** 1.2, 0.6);
    highpass(w.data, s.above ?? f * 0.7);
    return w;
  };
  return [side(true), side(false)];
}

function solo(n: Struck): Wave {
  const { pitch, seconds, force, way, rng } = n;
  const f = hertz(pitch);
  const attack = Math.min(0.11 - 0.05 * force, seconds * 0.4);
  const level = held(seconds, attack, 0.22, breathing(way, seconds), 0.1);
  const w = wave(seconds + 0.25);
  const dark = waveTable(f, (h, hz) => 1 / h ** 1.35 / (1 + (hz / 2200) ** 2), rng);
  const bright = waveTable(f, (h, hz) => 1 / h ** 0.95 / (1 + (hz / 4200) ** 2), rng);
  play(
    w.data,
    dark,
    f,
    {
      off: 0,
      late: 0,
      depth: 19 + 8 * force,
      rate: rng.range(5.1, 5.7),
      after: 0.16,
      shake: 0.09,
      scoop: 16,
    },
    level,
    rng,
    { table: bright, share: (t) => level(t) * (0.25 + 0.65 * force) },
  );
  // the bow bites, then draws
  rub(w.data, rng, 1900, 0.7, 0.05, (t) => level(t) * (1 + 3 * Math.exp(-t / 0.03)));
  body(w.data, CELLO);
  highpass(w.data, f * 0.75);
  return w;
}

// ------------------------------------------------------------------------------------ blown

function flute({ pitch, seconds, force, way, rng }: Struck): Wave {
  const f = hertz(pitch);
  const attack = Math.min(0.07, seconds * 0.35);
  const level = held(seconds, attack, 0.12, breathing(way, seconds), 0.08);
  const w = wave(seconds + 0.15);
  const soft = waveTable(f, (h) => [0, 1, 0.22, 0.07, 0.02, 0.008][h] ?? 0, rng);
  const full = waveTable(f, (h) => [0, 1, 0.62, 0.3, 0.12, 0.06, 0.03, 0.012][h] ?? 0, rng);
  play(
    w.data,
    soft,
    f,
    { off: 0, late: 0, depth: 9, rate: rng.range(4.8, 5.4), after: 0.22, shake: 0.13, scoop: 12 },
    level,
    rng,
    {
      table: full,
      share: (t) => level(t) * (0.2 + 0.75 * force),
    },
  );
  // breath over the edge: most at the start
  const air = (t: number) => level(t) * (0.55 + 2.4 * Math.exp(-t / 0.035));
  rub(w.data, rng, f, 6, 0.09, air);
  rub(w.data, rng, Math.min(11000, f * 2.6 + 1500), 0.7, 0.028, air);
  return w;
}

function clarinet({ pitch, seconds, force, way, rng }: Struck): Wave {
  const f = hertz(pitch);
  const attack = Math.min(0.045, seconds * 0.35);
  const level = held(seconds, attack, 0.09, breathing(way, seconds), 0.06);
  const w = wave(seconds + 0.12);
  // a pipe shut at one end: the even overtones are weak in the low register
  const of = (low: number) =>
    waveTable(
      f,
      (h, hz) =>
        (h % 2 ? 1 : h < 6 ? 0.07 + 0.012 * Math.max(0, pitch - 60) : 0.4) /
        h ** 1.02 /
        (1 + (hz / low) ** 3),
      rng,
    );
  play(
    w.data,
    of(1700),
    f,
    { off: 0, late: 0, depth: 2.5, rate: 4.8, after: 0.4, shake: 0.03, scoop: 6 },
    level,
    rng,
    {
      table: of(3600),
      share: (t) => level(t) * (0.1 + 0.8 * force),
    },
  );
  rub(w.data, rng, 2500, 0.7, 0.012, (t) => level(t) * (1 + 4 * Math.exp(-t / 0.02)));
  soften(w.data, 9000);
  return w;
}

/** Horns and trombones: soft they are round, loud they shine; the shine comes with the level. */
function brass(n: Struck, players: number, peak: number, shine: number): [Wave, Wave] {
  const { pitch, seconds, force, way, rng } = n;
  const f = hertz(pitch);
  const attack = Math.min(way === 'SWELL' ? 0.4 : 0.075, seconds * 0.35);
  const level = held(seconds, attack, 0.16, way, 0.18);
  const of = (low: number, fall: number) =>
    waveTable(
      f,
      (h, hz) =>
        (1 + 1.4 * Math.exp(-(((hz - peak) / (peak * 0.6)) ** 2))) / h ** fall / (1 + (hz / low) ** 3),
      rng,
    );
  const dark = of(1000, 1.1);
  const bright = of(shine, 0.55);
  const side = (): Wave => {
    const w = wave(seconds + 0.2);
    const own = Math.ceil(players / 2);
    for (let i = 0; i < own; i++)
      play(
        w.data,
        dark,
        f,
        {
          off: rng.spread(6),
          late: rng.range(0, 0.012),
          depth: 4,
          rate: rng.range(4.6, 5.4),
          after: 0.4,
          shake: 0.03,
          scoop: 22,
        },
        level,
        rng,
        // a brass tone opens as it speaks
        { table: bright, share: (t) => level(t) ** 2 * force ** 1.4 * (0.85 + 0.4 * Math.exp(-t / 0.09)) },
      );
    w.gain(1 / Math.sqrt(own));
    rub(w.data, rng, 1200, 0.6, 0.012, (t) => level(t) * (1 + 5 * Math.exp(-t / 0.02)));
    return w;
  };
  return [side(), side()];
}

// ------------------------------------------------------------------------------------ sung, held

/** Resonances of singers: 'ah' and 'oo' of women above middle C, of men below. */
const AH = {
  high: [
    [800, 0, 90],
    [1200, -5, 110],
    [2850, -20, 160],
    [3900, -24, 200],
  ],
  low: [
    [630, 0, 80],
    [1080, -6, 90],
    [2600, -18, 140],
    [3000, -20, 160],
  ],
} as const;
const OO = {
  high: [
    [370, 0, 70],
    [780, -14, 90],
    [2750, -34, 160],
    [3800, -38, 200],
  ],
  low: [
    [330, 0, 60],
    [680, -14, 80],
    [2400, -32, 140],
    [2900, -34, 160],
  ],
} as const;

/** The level of an overtone through a set of resonances. */
function through(set: readonly (readonly [number, number, number])[], hz: number): number {
  let sum = 0;
  for (const [f, db, width] of set) {
    const x = (hz - f) / (width * 0.75);
    sum += 10 ** (db / 20) / Math.sqrt(1 + x * x);
  }
  return sum;
}

function choir({ pitch, seconds, force, way, rng }: Struck): [Wave, Wave] {
  const f = hertz(pitch);
  const attack = Math.min(0.32, seconds * 0.4);
  const level = held(seconds, attack, 0.5, way, 0.06);
  const set = pitch >= 60 ? 'high' : 'low';
  const open = Math.min(1, 0.15 + 1.1 * force);
  // every singer's mouth is a little different
  const tables = [0.96, 1, 1.05].map((size) =>
    waveTable(
      f,
      (h, hz) =>
        ((1 - open) * through(OO[set], hz * size) * 1.3 + open * through(AH[set], hz * size)) / h ** 0.95,
      rng,
    ),
  );
  const side = (): Wave => {
    const w = wave(seconds + 0.55);
    for (let i = 0; i < 5; i++)
      play(
        w.data,
        tables[i % 3],
        f,
        {
          off: rng.spread(13),
          late: rng.range(0, 0.07),
          depth: rng.range(12, 30),
          rate: rng.range(4.9, 6.2),
          after: rng.range(0.15, 0.6),
          shake: 0.1,
          scoop: rng.range(10, 45),
        },
        level,
        rng,
      );
    w.gain(1 / Math.sqrt(5));
    for (const [hz, db] of AH[set]) rub(w.data, rng, hz, 4, 0.035 * 10 ** (db / 40), level);
    return w;
  };
  return [side(), side()];
}

/** A warm carpet: slow, soft waves that drift against each other. */
function warm({ pitch, seconds, force, way, rng }: Struck): [Wave, Wave] {
  const f = hertz(pitch);
  const level = held(seconds, Math.min(0.6, seconds * 0.4), 0.9, way, 0.04);
  const table = waveTable(f, (h, hz) => 1 / h ** 1.25 / (1 + (hz / (650 + 900 * force)) ** 2.5), rng);
  const side = (): Wave => {
    const w = wave(seconds + 0.95);
    for (let i = 0; i < 3; i++)
      play(
        w.data,
        table,
        f,
        { off: rng.spread(9), late: 0, depth: 5, rate: rng.range(0.6, 1.4), after: 0, shake: 0.1 },
        level,
        rng,
      );
    return w;
  };
  return [side(), side()];
}

// ------------------------------------------------------------------------------------ drums

function timpani({ pitch, force, rng }: Struck): Wave {
  const f = hertz(pitch);
  const w = wave(2.6);
  ring(
    w.data,
    [
      [f, 1, 2.3],
      [f * 1.505, 0.55, 1.5],
      [f * 1.985, 0.32, 1.1],
      [f * 2.44, 0.2, 0.8],
      [f * 0.86, 0.35, 0.25],
      [f * 3.4, 0.12 * force, 0.4],
    ],
    rng,
    0.003,
  );
  w.add(
    new Wave(0.06)
      .white(rng)
      .low(700 + 900 * force)
      .percuss(0.001, 0.04)
      .level(0.3 * w.top()),
  );
  return w.fade(0, 0.4);
}

function taiko({ force, rng }: Struck): Wave {
  const w = wave(1.7);
  const f = 68 * (1 + rng.spread(0.015));
  const thump = new Wave(1.7);
  const n = thump.length;
  let phase = 0;
  for (let i = 0; i < n; i++) {
    const t = i / SOUND_RATE;
    phase += (f * (1 + 0.5 * Math.exp(-t / 0.018))) / SOUND_RATE;
    thump.data[i] = Math.sin(2 * Math.PI * phase) * Math.exp(-t / 0.24);
  }
  w.add(thump.fade(0.0015, 0.2));
  ring(
    w.data,
    [
      [f * 1.59, 0.42, 0.7],
      [f * 2.14, 0.3, 0.5],
      [f * 2.92, 0.2 * (0.4 + force), 0.32],
      [f * 4.1, 0.12 * force, 0.2],
    ],
    rng,
    0.0015,
  );
  w.add(
    new Wave(0.08)
      .white(rng)
      .low(1500 + 2600 * force)
      .high(180)
      .percuss(0.0006, 0.05)
      .level(0.35 * w.top()),
  );
  return w;
}

function snare({ force, rng }: Struck): Wave {
  const w = wave(0.32);
  ring(
    w.data,
    [
      [186, 0.8, 0.14],
      [332, 0.5, 0.1],
    ],
    rng,
  );
  w.add(
    new Wave(0.32)
      .white(rng)
      .high(1400)
      .low(7500)
      .percuss(0.0008, 0.16 + 0.1 * force)
      .level(0.8),
  );
  return w.fade(0, 0.05);
}

/** Partials of a cymbal: too many and too close to be a tone. */
function metal(x: Float32Array, rng: Rng, low: number, high: number, count: number, t60: number): void {
  const partials: Partial_[] = [];
  for (let i = 0; i < count; i++) {
    const f = low * (high / low) ** ((i + rng.next()) / count);
    partials.push([f, rng.range(0.3, 1) / Math.sqrt(count), t60 * rng.range(0.5, 1.2) * (low / f) ** 0.25]);
  }
  ring(x, partials, rng);
}

function cymbal({ force, rng }: Struck): [Wave, Wave] {
  const side = (): Wave => {
    const w = wave(3.2);
    metal(w.data, rng, 380, 9000, 70, 2.6);
    w.add(
      new Wave(3.2)
        .white(rng)
        .high(3200)
        .percuss(0.002, 1.7 + 0.8 * force)
        .level(0.55 * w.top()),
    );
    return w.high(420).fade(0.001, 1);
  };
  return [side(), side()];
}

/** Soft mallets on a cymbal, growing to the end of the note. */
function swell({ seconds, rng }: Struck): [Wave, Wave] {
  const side = (): Wave => {
    const w = wave(seconds + 0.7);
    const n = Math.round(seconds * SOUND_RATE);
    const metalPart = new Wave(new Float32Array(w.length));
    metal(metalPart.data, rng, 420, 7000, 40, 40);
    w.white(rng, 0.5).high(2600);
    w.add(metalPart.level(0.5));
    for (let i = 0; i < w.length; i++) {
      const x = i / n;
      w.data[i] *= x < 1 ? x ** 3 : Math.exp(-(i - n) / (0.16 * SOUND_RATE));
    }
    return w.high(500).fade(0.01, 0.2);
  };
  return [side(), side()];
}

const triangle = ({ rng }: Struck): Wave => {
  const w = wave(1.8);
  ring(
    w.data,
    [
      [1620, 0.3, 1.2],
      [4180, 1, 1.7],
      [6230, 0.7, 1.3],
      [8860, 0.6, 1],
      [11900, 0.4, 0.7],
    ],
    rng,
  );
  return w.fade(0, 0.4);
};
const shaker = ({ force, rng }: Struck): Wave =>
  new Wave(0.11)
    .white(rng)
    .band(6800, 0.8)
    .shape(
      [
        [0, 0],
        [0.022, 1],
        [0.05, 0.5 + 0.2 * force],
        [0.11, 0],
      ],
      2,
    );
const brush = ({ force, rng }: Struck): Wave =>
  new Wave(0.2)
    .white(rng)
    .band(4200, 0.5)
    .shape(
      [
        [0, 0],
        [0.006, 1],
        [0.06, 0.45 + 0.2 * force],
        [0.2, 0],
      ],
      2,
    );
const woodblock = ({ pitch, rng }: Struck): Wave => {
  const w = wave(0.16);
  const f = 820 * 2 ** ((pitch - 60) / 12);
  ring(
    w.data,
    [
      [f, 1, 0.09],
      [f * 1.52, 0.5, 0.06],
      [f * 2.9, 0.2, 0.03],
    ],
    rng,
    0.0005,
  );
  return w;
};

// ------------------------------------------------------------------------------------ the list

const drum = (
  label: string,
  db: number,
  pan: number,
  hall: number,
  make: Instrument['make'],
): Instrument => ({
  label,
  holds: false,
  db,
  pan,
  hall,
  make,
});

const NAMES = {
  PIANO: { label: 'Piano', range: [28, 98], holds: false, db: 0, pan: -0.05, hall: 0.22, make: piano },
  HARP: { label: 'Harp', range: [34, 98], holds: false, db: -2.5, pan: 0.32, hall: 0.35, make: harp },
  GUITAR: {
    label: 'Nylon guitar',
    range: [40, 81],
    holds: false,
    db: -1,
    pan: -0.22,
    hall: 0.18,
    make: guitar,
  },
  MUSIC_BOX: {
    label: 'Music box',
    range: [67, 100],
    holds: false,
    db: -3,
    pan: 0.06,
    hall: 0.24,
    make: musicBox,
  },
  CELESTA: { label: 'Celesta', range: [60, 103], holds: false, db: -4, pan: 0.18, hall: 0.35, make: celesta },
  MARIMBA: { label: 'Marimba', range: [45, 91], holds: false, db: -1, pan: 0.24, hall: 0.25, make: marimba },
  GLASS: { label: 'Glasses', range: [60, 96], holds: true, db: -7, pan: 0, hall: 0.5, make: glass },
  PIZZICATO: {
    label: 'Plucked strings',
    range: [31, 86],
    holds: false,
    db: -1,
    pan: -0.1,
    hall: 0.3,
    make: pizzicato,
  },
  STRINGS: {
    label: 'Strings',
    range: [43, 96],
    holds: true,
    db: -3,
    pan: -0.12,
    hall: 0.45,
    make: (n) =>
      bowed(n, { players: 8, attack: 0.2, release: 0.32, noise: 0.05, depth: 13, low: 4200, case: VIOLIN }),
  },
  SPICCATO: {
    label: 'Short strings',
    range: [36, 88],
    holds: false,
    db: -3,
    pan: -0.08,
    hall: 0.32,
    make: (n) => {
      const pair = bowed(
        { ...n, seconds: 0.07 },
        { players: 6, attack: 0.012, release: 0.16, noise: 0.16, depth: 2, low: 4200, case: VIOLIN },
      );
      return pair;
    },
  },
  BASSES: {
    label: 'Double basses',
    range: [26, 50],
    holds: true,
    db: -5,
    pan: 0.15,
    hall: 0.3,
    make: (n) =>
      bowed(n, {
        players: 4,
        attack: 0.13,
        release: 0.24,
        noise: 0.05,
        depth: 7,
        low: 1500,
        above: 82,
        case: [
          [110, 3, 1.6],
          [240, 2, 1.6],
          [900, 2, 1],
        ],
      }),
  },
  CELLO: { label: 'Solo cello', range: [36, 76], holds: true, db: 0, pan: 0.12, hall: 0.3, make: solo },
  FLUTE: { label: 'Flute', range: [60, 96], holds: true, db: -1.5, pan: -0.15, hall: 0.35, make: flute },
  CLARINET: { label: 'Clarinet', range: [50, 89], holds: true, db: -2, pan: 0.15, hall: 0.3, make: clarinet },
  HORN: {
    label: 'Horn',
    range: [41, 77],
    holds: true,
    db: -1,
    pan: -0.25,
    hall: 0.45,
    make: (n) => brass(n, 2, 420, 2100),
  },
  BRASS: {
    label: 'Low brass',
    range: [34, 72],
    holds: true,
    db: -3,
    pan: 0.2,
    hall: 0.4,
    make: (n) => brass(n, 4, 620, 3600),
  },
  CHOIR: { label: 'Choir', range: [45, 81], holds: true, db: -4, pan: 0, hall: 0.55, make: choir },
  WARM: { label: 'Soft pad', range: [36, 84], holds: true, db: -5, pan: 0, hall: 0.3, make: warm },
  BASS: {
    label: 'Electric bass',
    range: [28, 55],
    holds: false,
    db: -3,
    pan: 0,
    hall: 0.05,
    make: bassGuitar,
  },
  TIMPANI: { ...drum('Timpani', -2, 0.12, 0.4, timpani), range: [38, 57] },
  TAIKO: drum('Large drum', -3, 0, 0.4, taiko),
  SNARE: drum('Snare drum', -7, -0.12, 0.3, snare),
  CYMBAL: drum('Cymbal', -9, 0.1, 0.3, cymbal),
  SWELL: drum('Cymbal roll', -9, 0, 0.3, swell),
  TRIANGLE: drum('Triangle', -14, 0.25, 0.3, triangle),
  SHAKER: drum('Shaker', -14, 0.28, 0.15, shaker),
  BRUSH: drum('Brushes', -13, -0.15, 0.15, brush),
  WOODBLOCK: drum('Wood block', -11, 0.2, 0.25, woodblock),
} as const satisfies Record<string, Instrument>;

export type InstrumentName = keyof typeof NAMES;
export const INSTRUMENTS: Readonly<Record<InstrumentName, Instrument>> = NAMES;
/** Instruments that can have the melody. */
export const LEADS = [
  'PIANO',
  'HARP',
  'GUITAR',
  'MUSIC_BOX',
  'CELESTA',
  'MARIMBA',
  'STRINGS',
  'CELLO',
  'FLUTE',
  'CLARINET',
  'HORN',
  'CHOIR',
] as const satisfies readonly InstrumentName[];
