import type { Rng } from '../../generate/random';
import type { Wave } from './wave';

/*
 * Sounds made of many small ones: gravel, fire, rain, applause, a wood full of birds.
 */

/**
 * Moments of a random process with `rate` events a second (which may change over time) within `seconds`,
 * in order of time.
 */
export function moments(
  rng: Rng,
  seconds: number,
  rate: number | ((t: number) => number),
  most = typeof rate === 'number' ? rate : 0,
): number[] {
  const out: number[] = [];
  if (!(most > 0)) return out;
  for (let t = 0; ;) {
    t -= Math.log(1 - rng.next()) / most;
    if (t >= seconds) return out;
    // events of a changing rate are drawn at the highest one and thinned out
    if (typeof rate === 'number' || rng.next() * most < rate(t)) out.push(t);
  }
}

/** Moments at about equal distances: `spread` 0 is a machine, 0.3 a hand, 1 no order at all. */
export function beats(rng: Rng, seconds: number, every: number, spread: number, from = 0): number[] {
  const out: number[] = [];
  const count = Math.max(1, Math.round((seconds - from) / every));
  const gap = (seconds - from) / count;
  for (let i = 0; i < count; i++) out.push(from + (i + rng.spread(spread * 0.5)) * gap);
  return out;
}

/** A level between 0 and 1 where small values are common and large ones rare, as in nature. */
export const uneven = (rng: Rng, power = 3): number => 0.06 + 0.94 * rng.next() ** power;

/** A few takes of a small sound to choose from: thousands of grains need no thousand syntheses. */
export const takes = (rng: Rng, count: number, make: (rng: Rng, i: number) => Wave): Wave[] =>
  Array.from({ length: count }, (_, i) => make(rng.fork(i + 1), i));
