import type { Rng } from '../../generate/random';
import { biquad, calm, runBiquad, runOnePole } from '../dsp/filters';
import { SOUND_RATE } from '../pcm';

/*
 * What instruments are built of: ringing partials, bowed and blown waves with a vibrato of their own, and
 * bodies that colour them.
 */

export const samples = (seconds: number): number => Math.max(1, Math.round(seconds * SOUND_RATE));

/** A tone that dies away: Hz, level, seconds to fall by 60 dB. */
export type Partial_ = readonly [number, number, number];

/** Adds partials that ring from the start of `x`. */
export function ring(x: Float32Array, partials: readonly Partial_[], rng: Rng, attack = 0.0008): void {
  const n = x.length;
  for (const [freq, level, t60] of partials) {
    if (freq > 19000 || Math.abs(level) < 1e-5) continue;
    const w = (2 * Math.PI * freq) / SOUND_RATE;
    const r = 10 ** (-3 / (t60 * SOUND_RATE));
    const c = Math.cos(w) * r;
    const s = Math.sin(w) * r;
    // a struck thing starts at rest: phases near a sine's
    const phase = rng.spread(0.35);
    let re = Math.cos(phase) * level;
    let im = Math.sin(phase) * level;
    const until = Math.min(
      n,
      Math.ceil((t60 * SOUND_RATE * Math.max(1, 80 + 20 * Math.log10(Math.abs(level)))) / 60),
    );
    for (let i = 0; i < until; i++) {
      x[i] += im;
      const next = re * c - im * s;
      im = re * s + im * c;
      re = next;
    }
  }
  const a = Math.max(2, Math.round(attack * SOUND_RATE));
  for (let i = 0; i < a && i < n; i++) x[i] *= 0.5 - 0.5 * Math.cos((Math.PI * (i + 0.5)) / a);
}

/** One turn of a wave with given levels of its overtones, without any above half the sample rate. */
const TABLE = 2048;
export function waveTable(
  freq: number,
  level: (harmonic: number, hertz: number) => number,
  rng: Rng,
): Float32Array {
  const out = new Float64Array(TABLE + 1);
  const most = Math.min(220, Math.floor(17500 / freq));
  for (let h = 1; h <= most; h++) {
    const a = level(h, h * freq);
    if (Math.abs(a) < 1e-5) continue;
    // phases that do not line up: a rounder wave, less buzz
    const phase = h === 1 ? 0 : rng.next() * 2 * Math.PI;
    for (let i = 0; i < TABLE; i++) out[i] += a * Math.sin((2 * Math.PI * ((h * i) % TABLE)) / TABLE + phase);
  }
  out[TABLE] = out[0];
  return Float32Array.from(out);
}

export interface Player {
  /** Cents off the pitch, seconds late. */
  off: number;
  late: number;
  /** Vibrato: cents, turns a second, seconds until it is there, share of the level it moves. */
  depth: number;
  rate: number;
  after: number;
  shake?: number;
  /** Cents the note begins below its pitch (a finger that finds it). */
  scoop?: number;
}

/**
 * Plays a wave as one player does: with vibrato, small wanderings of the pitch, and a level. `level` gives
 * the loudness at a time (seconds from the note's start).
 */
export function play(
  out: Float32Array,
  table: Float32Array,
  freq: number,
  p: Player,
  level: (t: number) => number,
  rng: Rng,
  bright?: { table: Float32Array; share: (t: number) => number },
): void {
  const from = Math.round(p.late * SOUND_RATE);
  let phase = rng.next();
  const wave = rng.next();
  let wander = 0;
  let aim = rng.spread(1);
  const hop = 64;
  let l0 = level(0);
  let b0 = bright ? bright.share(0) : 0;
  for (let i = from; i < out.length; i += hop) {
    const t = (i - from) / SOUND_RATE;
    if ((((i - from) / hop) | 0) % 60 === 0) aim = rng.spread(1);
    wander += 0.02 * (aim - wander);
    const turn = Math.sin(2 * Math.PI * (p.rate * t + wave) + wander * 1.5);
    const grown = Math.min(1, Math.max(0, (t - p.after) / 0.35));
    const cents = p.off + p.depth * grown * turn + 5 * wander - (p.scoop ?? 0) * Math.exp(-t / 0.035);
    const step = (freq * 2 ** (cents / 1200)) / SOUND_RATE;
    const l1 = level(t + hop / SOUND_RATE) * (1 + (p.shake ?? 0) * grown * turn);
    const b1 = bright ? bright.share(t + hop / SOUND_RATE) : 0;
    const m = Math.min(hop, out.length - i);
    for (let j = 0; j < m; j++) {
      const x = j / hop;
      const at = phase * TABLE;
      const k = at | 0;
      const f = at - k;
      let v = table[k] + (table[k + 1] - table[k]) * f;
      if (bright) {
        const w = bright.table[k] + (bright.table[k + 1] - bright.table[k]) * f;
        v += (w - v) * (b0 + (b1 - b0) * x);
      }
      out[i + j] += v * (l0 + (l1 - l0) * x);
      phase += step;
      if (phase >= 1) phase -= 1;
    }
    l0 = l1;
    b0 = b1;
  }
}

/** Noise through a band, with a level over time: bow, breath, felt. */
export function rub(
  out: Float32Array,
  rng: Rng,
  freq: number,
  q: number,
  gain: number,
  level: (t: number) => number,
): void {
  const x = new Float32Array(out.length);
  for (let i = 0; i < x.length; i++) x[i] = rng.next() * 2 - 1;
  runBiquad(x, biquad('band', freq, q));
  let a = level(0);
  for (let i = 0; i < x.length; i += 64) {
    const b = level((i + 64) / SOUND_RATE);
    for (let j = 0; j < 64 && i + j < x.length; j++) out[i + j] += x[i + j] * gain * (a + ((b - a) * j) / 64);
    a = b;
  }
}

/** Peaks of a body: [Hz, dB, q]. */
export function body(x: Float32Array, peaks: readonly (readonly [number, number, number])[]): void {
  for (const [f, db, q] of peaks) runBiquad(x, biquad('peak', f, q, db));
}
export const lowpass = (x: Float32Array, f: number, q?: number): void => runBiquad(x, biquad('low', f, q));
export const highpass = (x: Float32Array, f: number, q?: number): void => runBiquad(x, biquad('high', f, q));
export const soften = (x: Float32Array, f: number): void => runOnePole(x, f, false);

/** How a held note goes: evenly, growing and giving way, trembling, or dying away to its end. */
export type Way = 'SWELL' | 'TREMBLE' | 'FADE';

/** The level of a note that is held: up, there, down after its end. */
export function held(
  seconds: number,
  attack: number,
  release: number,
  way?: Way,
  sag = 0.12,
): (t: number) => number {
  return (t) => {
    if (t <= 0) return 0;
    const up = t < attack ? 0.5 - 0.5 * Math.cos((Math.PI * t) / attack) : 1;
    const down = t > seconds ? Math.max(0, 1 - (t - seconds) / release) ** 2 : 1;
    const x = Math.min(1, t / seconds);
    // a phrase of a bow: it grows to the middle and gives way
    const line =
      way === 'SWELL'
        ? 0.62 + 0.38 * Math.sin(Math.PI * Math.min(1, x * 0.95 + 0.05))
        : way === 'FADE'
          ? (1 - 0.97 * Math.max(0, (x - 0.22) / 0.78)) ** 1.7
          : 1 - sag * x;
    return up * down * line;
  };
}

export { calm };
