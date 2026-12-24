import { hash01, streamKey } from '../../instancing/random';

/*
 * The waves of open water: a sum of Gerstner waves drawn from a wind spectrum by a seed. A closed form of
 * place and time, so any frame stands alone. A wave moves what floats on it in circles: points draw
 * together at the crests (sharp) and apart in the troughs (flat).
 *
 *   phase = k·x0 − ωt + φ      z = Σ a cos(phase)      x = x0 − Σ q a k̂ sin(phase)      ω² = g|k|
 *
 * Waves shorter than SHORTEST are no part of the sum: ripples.ts gives them as a tile.
 */

export const GRAVITY = 9.81;
/** Waves of a sum, at most. */
export const WAVE_COUNT = 44;
/** The shortest wavelength of the sum (m). */
export const SHORTEST = 1.3;

/** What the waves of a water look like. */
export interface WaveSettings {
  /** Height of the higher waves from trough to crest (m). */
  height: number;
  /** Distance from crest to crest of the main waves (m). */
  length: number;
  /** Where they run to (radians from +X towards +Y). */
  heading: number;
  /** 0: all in one direction … 1: from everywhere. */
  spread: number;
  /** 0 round … 1 sharp crests. */
  chop: number;
  seed: number;
}

/** The waves of a sum, longest first. */
export interface WaveSet {
  n: number;
  /** k = 2π / length as a vector, in steps of the sine table per metre. */
  kx: Float64Array;
  ky: Float64Array;
  /** |k| (1/m) and the direction of each. */
  k: Float64Array;
  dx: Float64Array;
  dy: Float64Array;
  omega: Float64Array;
  amp: Float64Array;
  /** Horizontal movement: amp × sharpness. */
  push: Float64Array;
  phase: Float64Array;
  /** Wavelength, amp × k, and the mean square of its slope. */
  long: Float64Array;
  steep: Float64Array;
  slope2: Float64Array;
  /** Root mean square of the compression Σ push·k·cos: how sharp the crests are on the whole. */
  squeeze: number;
  height: number;
}

// ------------------------------------------------------------------------- sines from a table

const SINE_SIZE = 1 << 14;
const SINE_MASK = SINE_SIZE - 1;
export const QUARTER = SINE_SIZE >> 2;
const TO_TABLE = SINE_SIZE / (2 * Math.PI);
let sines: Float32Array | null = null;
/** Sines of a full turn in 16384 steps: index (angle · TO_TABLE) & mask, a quarter further on the cosine. */
export function sineTable(): Float32Array {
  if (!sines) {
    sines = new Float32Array(SINE_SIZE);
    for (let i = 0; i < SINE_SIZE; i++) sines[i] = Math.sin((i * 2 * Math.PI) / SINE_SIZE);
  }
  return sines;
}
export const SINE_INDEX_MASK = SINE_MASK;

// ------------------------------------------------------------------------- the spectrum

const kept = new Map<string, WaveSet>();

/** The waves of `s` (kept: a scene asks for the same ones at every frame). */
export function waveSet(s: WaveSettings): WaveSet {
  const key = [s.height, s.length, s.heading, s.spread, s.chop, s.seed].join();
  const known = kept.get(key);
  if (known) return known;
  const made = buildWaves(s);
  if (kept.size >= 16) kept.delete(kept.keys().next().value!);
  kept.set(key, made);
  return made;
}

function buildWaves(s: WaveSettings): WaveSet {
  const L = Math.max(0.5, s.length);
  const key = streamKey(s.seed, 0x0cea);
  const longest = 2.1 * L;
  const shortest = Math.min(SHORTEST, L * 0.45);
  const n = s.height > 0 ? WAVE_COUNT : 0;
  const zero = () => new Float64Array(n);
  const w: WaveSet = {
    n,
    kx: zero(),
    ky: zero(),
    k: zero(),
    dx: zero(),
    dy: zero(),
    omega: zero(),
    amp: zero(),
    push: zero(),
    phase: zero(),
    long: zero(),
    steep: zero(),
    slope2: zero(),
    squeeze: 0,
    height: s.height,
  };
  if (!n) return w;
  const peak = Math.sqrt((GRAVITY * 2 * Math.PI) / L);
  // more waves about the main length: where only a few carry the height, they would be seen one by one
  const spacing = (t: number) => 0.62 * t + 0.38 * (0.5 + 4 * (t - 0.5) ** 3);
  const at = (t: number) => longest * Math.pow(shortest / longest, spacing(t));
  let energy = 0;
  for (let i = 0; i < n; i++) {
    const t = (i + 0.15 + 0.7 * hash01(key, i, 0)) / n;
    const length = at(t);
    const share = Math.log(at(i / n) / at((i + 1) / n));
    const k = (2 * Math.PI) / length;
    const omega = Math.sqrt(GRAVITY * k);
    const r = omega / peak;
    const near = Math.exp(-((r - 1) ** 2) / (2 * (r <= 1 ? 0.07 : 0.09) ** 2));
    // JONSWAP over even steps of the logarithm of the frequency
    const power = Math.pow(r, -4) * Math.exp(-1.25 * Math.pow(r, -4)) * Math.pow(2.6, near) * share;
    // long waves go with the wind, short ones every way
    const wide = s.spread * (0.45 + 0.55 * Math.min(2.2, Math.abs(Math.log(r)) * 1.4));
    const gauss = hash01(key, i, 1) + hash01(key, i, 2) + hash01(key, i, 3) + hash01(key, i, 4) - 2; // −2…2, σ 0.58
    const a = s.heading + gauss * 1.7 * wide;
    w.dx[i] = Math.cos(a);
    w.dy[i] = Math.sin(a);
    w.k[i] = k;
    w.long[i] = length;
    w.kx[i] = k * w.dx[i] * TO_TABLE;
    w.ky[i] = k * w.dy[i] * TO_TABLE;
    w.omega[i] = omega;
    w.phase[i] = 2 * Math.PI * hash01(key, i, 5);
    w.amp[i] = Math.sqrt(power);
    energy += power / 2;
  }
  // the height of the higher waves is four standard deviations of the surface
  const scale = s.height / 4 / Math.sqrt(energy);
  let steep = 0;
  for (let i = 0; i < n; i++) {
    w.amp[i] *= scale;
    w.steep[i] = w.amp[i] * w.k[i];
    w.slope2[i] = w.steep[i] ** 2 / 2;
    steep += w.slope2[i];
  }
  // three standard deviations still leave the crests without loops
  const sharp = Math.min(1.25 * s.chop, 0.3 / Math.sqrt(steep));
  for (let i = 0; i < n; i++) w.push[i] = w.amp[i] * sharp;
  w.squeeze = Math.sqrt(steep) * sharp;
  return w;
}

/** The phases of the waves at a time (seconds), to be added to k·x0, in steps of the sine table. */
export function phasesAt(w: WaveSet, seconds: number, out: Float64Array): void {
  const turn = 2 * Math.PI;
  for (let i = 0; i < w.n; i++) {
    const p = (w.phase[i] - w.omega[i] * seconds) / turn;
    out[i] = (p - Math.floor(p)) * SINE_SIZE;
  }
}

/** Share of a wave of length `length` that a view of `size` metres per step still shows. */
export function carried(length: number, size: number): number {
  // nothing under two steps a wave, all from five
  const t = (length / size - 2) / 3;
  return t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t);
}
