import type { Rng } from '../../generate/random';
import { SOUND_RATE } from '../pcm';

/*
 * Curves over time that drive levels, pitches and filters, one value per sample.
 */

/** A value over time: [seconds, value], in the order of time. */
export type Points = readonly (readonly [number, number])[];

/** A value that stays, or one per sample. */
export type Control = number | Float32Array;

/** Samples of `s` seconds, at least one. */
export const samplesOf = (s: number): number => Math.max(1, Math.round(s * SOUND_RATE));

/** Curves are worked out every HOP samples and run straight in between. */
const HOP = 16;

/** Fills one value per sample from `f(sample)`, asked every HOP samples. */
export function controlOf(n: number, f: (sample: number) => number): Float32Array {
  const out = new Float32Array(n);
  let v = f(0);
  for (let i = 0; i < n; i += HOP) {
    const next = f(i + HOP);
    const step = (next - v) / HOP;
    for (let k = 0, m = Math.min(HOP, n - i); k < m; k++) out[i + k] = v + step * k;
    v = next;
  }
  return out;
}

/** How a curve runs between its points: straight, eased at both, or in equal ratios (pitches). */
export type Shape = 'linear' | 'smooth' | 'ratio';

/** The value of a curve at `t` seconds; before the first point and after the last it stays there. */
export function curveAt(points: Points, t: number, shape: Shape = 'linear'): number {
  const last = points[points.length - 1];
  if (!last) return 0;
  if (t >= last[0]) return last[1];
  if (t <= points[0][0]) return points[0][1];
  let i = 1;
  while (points[i][0] < t) i++;
  const [ta, a] = points[i - 1];
  const [tb, b] = points[i];
  let x = tb > ta ? (t - ta) / (tb - ta) : 1;
  if (shape === 'smooth') x = x * x * (3 - 2 * x);
  if (shape === 'ratio' && a > 0 && b > 0) return a * (b / a) ** x;
  return a + (b - a) * x;
}

/** A curve as one value per sample over `n` samples. */
export function curve(n: number, points: Points, shape: Shape = 'linear'): Float32Array {
  return controlOf(n, (i) => curveAt(points, i / SOUND_RATE, shape));
}

/**
 * A smooth random curve between −1 and 1 that turns about `hz` times a second: gusts, flutter, a hand
 * that is not steady. With `loop` its end leads into its start.
 */
export function drift(n: number, rng: Rng, hz: number, loop = false): Float32Array {
  const spans = Math.max(loop ? 3 : 1, Math.round((n / SOUND_RATE) * hz));
  const knots = Array.from({ length: spans + 4 }, () => rng.next() * 2 - 1);
  const knot = (i: number) => knots[loop ? (i + spans) % spans : Math.min(spans + 3, i + 1)];
  const scale = spans / n;
  let [at, a, b, c, d] = [-1, 0, 0, 0, 0];
  return controlOf(n, (i) => {
    const x = i * scale;
    const k = Math.floor(x);
    const t = x - k;
    if (k !== at) {
      at = k;
      a = knot(k - 1);
      b = knot(k);
      c = knot(k + 1);
      d = knot(k + 2);
    }
    // a cubic B-spline: no corners, and never outside the values it runs between
    const v =
      ((1 - t) ** 3 * a +
        (3 * t * t * t - 6 * t * t + 4) * b +
        (-3 * t * t * t + 3 * t * t + 3 * t + 1) * c +
        t * t * t * d) /
      6;
    // the spline draws the values towards their mean: 1.5 gives about the range back
    return Math.max(-1, Math.min(1, v * 1.5));
  });
}
