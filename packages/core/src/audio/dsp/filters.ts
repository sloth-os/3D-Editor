import { SOUND_RATE } from '../pcm';

/*
 * Filter coefficients (Robert Bristow-Johnson's cookbook, https://www.w3.org/TR/audio-eq-cookbook/) and
 * the loops that run filters over samples in place. With `warm`, a filter first runs over the last
 * `warm` samples, so that a loop's end leads into its start.
 */

/** b0 b1 b2 a1 a2, divided by a0. */
export type Biquad = readonly [number, number, number, number, number];

const limit = (f: number): number => Math.min(0.49 * SOUND_RATE, Math.max(1, f));

type Kind = 'low' | 'high' | 'band' | 'notch' | 'peak' | 'lowshelf' | 'highshelf';

export function biquad(kind: Kind, freq: number, q = Math.SQRT1_2, db = 0): Biquad {
  const w = (2 * Math.PI * limit(freq)) / SOUND_RATE;
  const c = Math.cos(w);
  const s = Math.sin(w);
  const alpha = s / (2 * Math.max(0.05, q));
  const a = 10 ** (db / 40);
  const of = (b0: number, b1: number, b2: number, a0: number, a1: number, a2: number): Biquad => [
    b0 / a0,
    b1 / a0,
    b2 / a0,
    a1 / a0,
    a2 / a0,
  ];
  switch (kind) {
    case 'low':
      return of((1 - c) / 2, 1 - c, (1 - c) / 2, 1 + alpha, -2 * c, 1 - alpha);
    case 'high':
      return of((1 + c) / 2, -(1 + c), (1 + c) / 2, 1 + alpha, -2 * c, 1 - alpha);
    case 'band':
      return of(alpha, 0, -alpha, 1 + alpha, -2 * c, 1 - alpha);
    case 'notch':
      return of(1, -2 * c, 1, 1 + alpha, -2 * c, 1 - alpha);
    case 'peak':
      return of(1 + alpha * a, -2 * c, 1 - alpha * a, 1 + alpha / a, -2 * c, 1 - alpha / a);
    case 'lowshelf': {
      const r = 2 * Math.sqrt(a) * alpha;
      return of(
        a * (a + 1 - (a - 1) * c + r),
        2 * a * (a - 1 - (a + 1) * c),
        a * (a + 1 - (a - 1) * c - r),
        a + 1 + (a - 1) * c + r,
        -2 * (a - 1 + (a + 1) * c),
        a + 1 + (a - 1) * c - r,
      );
    }
    case 'highshelf': {
      const r = 2 * Math.sqrt(a) * alpha;
      return of(
        a * (a + 1 + (a - 1) * c + r),
        -2 * a * (a - 1 + (a + 1) * c),
        a * (a + 1 + (a - 1) * c - r),
        a + 1 - (a - 1) * c + r,
        2 * (a - 1 - (a + 1) * c),
        a + 1 - (a - 1) * c - r,
      );
    }
  }
}

/** Numbers that have died away are set to 0: numbers near the smallest there are take a hundred times as long. */
export const calm = (v: number): number => (v > 1e-18 || v < -1e-18 ? v : 0);

/** Runs a biquad over `x` in place. */
export function runBiquad(x: Float32Array, [b0, b1, b2, a1, a2]: Biquad, warm = 0): void {
  let s1 = 0;
  let s2 = 0;
  const n = x.length;
  for (let i = Math.max(0, n - warm); i < n; i++) {
    const v = x[i];
    const y = b0 * v + s1;
    s1 = b1 * v - a1 * y + s2;
    s2 = b2 * v - a2 * y;
  }
  for (let from = 0; from < n; from += 512) {
    const to = Math.min(n, from + 512);
    for (let i = from; i < to; i++) {
      const v = x[i];
      const y = b0 * v + s1;
      s1 = b1 * v - a1 * y + s2;
      s2 = b2 * v - a2 * y;
      x[i] = y;
    }
    s1 = calm(s1);
    s2 = calm(s2);
  }
}

/** Runs a one-pole filter (6 dB per octave) over `x` in place. */
export function runOnePole(x: Float32Array, freq: number, high: boolean, warm = 0): void {
  const a = 1 - Math.exp((-2 * Math.PI * limit(freq)) / SOUND_RATE);
  let y = 0;
  const n = x.length;
  for (let i = Math.max(0, n - warm); i < n; i++) y += a * (x[i] - y);
  for (let i = 0; i < n; i++) {
    const v = x[i];
    y += a * (v - y);
    x[i] = high ? v - y : y;
    if ((i & 511) === 0) y = calm(y);
  }
}

export type SweepMode = 'low' | 'band' | 'high';

/**
 * A state variable filter whose frequency moves (one value per sample), stable however fast it moves.
 * `band` has a gain of 1 at its frequency.
 */
export function runSweep(x: Float32Array, freq: Float32Array, q: number, mode: SweepMode, warm = 0): void {
  const n = x.length;
  const k = 1 / Math.max(0.05, q);
  const hop = 16;
  const g = (i: number) => Math.tan((Math.PI * limit(freq[Math.min(n - 1, i)])) / SOUND_RATE);
  let s1 = 0;
  let s2 = 0;
  const run = (from: number, to: number, write: boolean) => {
    let ga = g(from);
    for (let i = from; i < to; i += hop) {
      const gb = g(i + hop);
      const step = (gb - ga) / hop;
      let gi = ga;
      for (let j = i, end = Math.min(to, i + hop); j < end; j++, gi += step) {
        const a1 = 1 / (1 + gi * (gi + k));
        const v0 = x[j];
        const v3 = v0 - s2;
        const v1 = a1 * (s1 + gi * v3);
        const v2 = s2 + gi * v1;
        s1 = 2 * v1 - s1;
        s2 = 2 * v2 - s2;
        if (write) x[j] = mode === 'low' ? v2 : mode === 'band' ? k * v1 : v0 - k * v1 - v2;
      }
      s1 = calm(s1);
      s2 = calm(s2);
      ga = gb;
    }
  };
  if (warm) run(Math.max(0, n - warm), n, false);
  run(0, n, true);
}
