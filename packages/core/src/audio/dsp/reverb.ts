import { SOUND_RATE } from '../pcm';
import { calm } from './filters';

/*
 * Rooms: a few early echoes of the walls, then a dense tail from a network of eight delays that feed one
 * another. Any part of the tail depends only on the sound before it, and a loop is run in until its end
 * leads into its start.
 */

export interface Room {
  /** Seconds the tail takes to fall by 60 dB. */
  seconds: number;
  /** How large it sounds: scales the delays (1 = a large room). */
  size: number;
  /** Share of the tail's length its high tones have. */
  bright: number;
  /** Seconds before the tail begins. */
  before: number;
  /** Early echoes: [seconds, level] each, alternating left and right. */
  early: readonly (readonly [number, number])[];
  /** Level of the tail against the early echoes. */
  tail: number;
}

export const ROOMS = {
  small: {
    seconds: 0.35,
    size: 0.32,
    bright: 0.55,
    before: 0.002,
    early: [
      [0.0031, 0.5],
      [0.0047, 0.44],
      [0.0083, 0.34],
      [0.0109, 0.3],
      [0.0158, 0.2],
    ],
    tail: 0.7,
  },
  room: {
    seconds: 0.6,
    size: 0.6,
    bright: 0.5,
    before: 0.006,
    early: [
      [0.0058, 0.5],
      [0.0083, 0.45],
      [0.0139, 0.36],
      [0.0193, 0.28],
      [0.0274, 0.22],
      [0.0331, 0.17],
    ],
    tail: 0.75,
  },
  hall: {
    seconds: 1.8,
    size: 1.25,
    bright: 0.45,
    before: 0.02,
    early: [
      [0.0171, 0.4],
      [0.0239, 0.36],
      [0.0353, 0.3],
      [0.0471, 0.25],
      [0.0633, 0.2],
      [0.0781, 0.15],
    ],
    tail: 0.9,
  },
  church: {
    seconds: 3.6,
    size: 1.7,
    bright: 0.35,
    before: 0.03,
    early: [
      [0.0279, 0.3],
      [0.0391, 0.28],
      [0.0577, 0.25],
      [0.0797, 0.2],
      [0.1033, 0.16],
    ],
    tail: 1,
  },
  cave: {
    seconds: 3,
    size: 1.9,
    bright: 0.28,
    before: 0.018,
    early: [
      [0.0213, 0.5],
      [0.0397, 0.42],
      [0.0691, 0.36],
      [0.1123, 0.3],
      [0.1637, 0.22],
      [0.2411, 0.15],
    ],
    tail: 0.9,
  },
  plate: { seconds: 1.3, size: 0.45, bright: 0.75, before: 0.001, early: [], tail: 1 },
  outdoors: {
    seconds: 1.1,
    size: 2.3,
    bright: 0.2,
    before: 0.09,
    early: [
      [0.0613, 0.16],
      [0.1171, 0.14],
      [0.1931, 0.1],
      [0.2857, 0.07],
    ],
    tail: 0.35,
  },
} as const satisfies Record<string, Room>;
export type RoomName = keyof typeof ROOMS;

/** Delays of the network in samples (primes, so that their echoes do not fall together). */
const LINES = [1433, 1601, 1867, 2053, 2251, 2399, 2617, 2797];
/** Delays that blur the sound before it enters the network, for each side. */
const BLUR = [
  [142, 379, 107, 277],
  [151, 353, 113, 293],
];

/** The echo of a room to a sound of one or two channels, as many samples and channels as it has. */
export function reverb(input: readonly Float32Array[], room: Room, loop = false): Float32Array[] {
  const n = input[0].length;
  const sides = input.length > 1 ? 2 : 1;
  const out = input.slice(0, sides).map(() => new Float32Array(n));
  const warm = loop ? Math.min(n, Math.ceil((room.seconds * 1.3 + 0.3) * SOUND_RATE)) : 0;
  const count = LINES.length;
  const lines = LINES.map((d) => new Float64Array(Math.max(16, Math.round(d * room.size))));
  const at = new Int32Array(count);
  const damp = new Float64Array(count);
  const gain = new Float64Array(count);
  const pole = new Float64Array(count);
  lines.forEach((line, i) => {
    gain[i] = 10 ** ((-3 * line.length) / (room.seconds * SOUND_RATE));
    // high tones die sooner: a one-pole filter in every delay
    const high = gain[i] ** (1 / Math.max(0.1, room.bright));
    const g = high / gain[i];
    pole[i] = (1 - g) / (1 + g);
  });
  const blur = BLUR.map((list) =>
    list.map((d) => ({ line: new Float64Array(Math.max(4, Math.round(d * (0.5 + room.size / 2)))), at: 0 })),
  );
  const before = Math.round(room.before * SOUND_RATE);
  const early = room.early.map(([t, level], i) => ({ d: Math.round(t * SOUND_RATE), level, side: i % 2 }));
  const read = new Float64Array(count);
  const scale = Math.sqrt(1 - 10 ** (-6 * 0.045 * (room.size / room.seconds))) * room.tail * 0.9;

  const sample = (x: Float32Array, i: number): number => (i >= 0 ? x[i] : loop ? x[i + n] : 0);
  const enter = new Float64Array(2);
  for (let i = -warm; i < n; i++) {
    for (let s = 0; s < 2; s++) {
      const x = input[Math.min(s, sides - 1)];
      let v = sample(x, i - before);
      // four all-passes in a row
      for (const b of blur[s]) {
        const old = b.line[b.at];
        const w = v + 0.6 * old;
        b.line[b.at] = calm(w);
        v = old - 0.6 * w;
        if (++b.at === b.line.length) b.at = 0;
      }
      enter[s] = v;
    }
    let sum = 0;
    for (let k = 0; k < count; k++) {
      const v = lines[k][at[k]];
      damp[k] += (1 - pole[k]) * (v - damp[k]);
      read[k] = damp[k] * gain[k];
      sum += read[k];
    }
    sum *= 2 / count;
    for (let k = 0; k < count; k++) {
      lines[k][at[k]] = calm(read[k] - sum + (k & 1 ? enter[1] : enter[0]) * (k & 2 ? -1 : 1));
      if (++at[k] === lines[k].length) at[k] = 0;
    }
    if (i < 0) continue;
    const l = read[0] - read[2] + read[4] - read[6];
    const r = read[1] - read[3] + read[5] - read[7];
    if (sides === 1) out[0][i] = (l + r) * 0.5 * scale;
    else {
      out[0][i] = l * scale;
      out[1][i] = r * scale;
    }
  }
  for (const { d, level, side } of early)
    for (let s = 0; s < sides; s++) {
      // an echo is stronger on its own side and reaches the other one from there
      const own = sides === 1 || s === side;
      const x = input[Math.min(side, sides - 1)];
      const y = out[s];
      const g = level * (own ? 1 : 0.45);
      const late = own ? d : d + 13;
      if (loop) for (let i = 0; i < n; i++) y[i] += g * x[(((i - late) % n) + n) % n];
      else for (let i = late; i < n; i++) y[i] += g * x[i - late];
    }
  return out;
}
