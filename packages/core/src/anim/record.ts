import type { Keyframe } from '../doc/types';
import { fitKeys } from './keys';

/*
 * A take: values recorded while the film plays, at the moments the screen was drawn, made into motion.
 * First one value for each frame, then the tremble of the hand taken out, then as few keys as follow it.
 */

/** Values at a moment, in frames (with fractions). */
export interface TakeSample {
  frame: number;
  values: readonly number[];
}

/**
 * The value of each channel at every whole frame from `from` to `to`: between the samples on a line, before
 * the first and after the last as they are. Samples may come in any order; of two at one moment the later counts.
 */
export function resampleTake(samples: readonly TakeSample[], from: number, to: number): Float64Array[] {
  const list = samples
    .map((s, i) => ({ s, i }))
    .sort((a, b) => a.s.frame - b.s.frame || a.i - b.i)
    .map(({ s }) => s);
  const channels = list[0]?.values.length ?? 0;
  const n = Math.max(0, Math.round(to - from) + 1);
  const out = Array.from({ length: channels }, () => new Float64Array(n));
  let at = 0;
  for (let i = 0; i < n; i++) {
    const f = from + i;
    while (at + 1 < list.length && list[at + 1].frame <= f) at++;
    const a = list[at];
    const b = list[at + 1];
    const t = !b || f <= a.frame ? 0 : (f - a.frame) / (b.frame - a.frame);
    for (let c = 0; c < channels; c++)
      out[c][i] = t ? a.values[c] + (b.values[c] - a.values[c]) * t : a.values[c];
  }
  return out;
}

/** Angles without jumps: each within half a turn of the one before. */
export function unwrapAngles(values: Float64Array): Float64Array {
  const turn = Math.PI * 2;
  for (let i = 1; i < values.length; i++) values[i] -= Math.round((values[i] - values[i - 1]) / turn) * turn;
  return values;
}

/**
 * The slow part of a motion: a bell-shaped mean over about `radius` frames on both sides, so nothing
 * comes later than it was. The ends stay where they are (the values are continued point-symmetrically).
 */
export function smoothTake(values: ArrayLike<number>, radius: number): Float64Array {
  const n = values.length;
  const out = Float64Array.from(values);
  if (!(radius > 0) || n < 3) return out;
  const reach = Math.min(n - 1, Math.ceil(radius * 2));
  const weight = Array.from({ length: reach + 1 }, (_, i) =>
    Math.exp(-0.5 * (i / Math.max(0.3, radius * 0.7)) ** 2),
  );
  const at = (i: number) =>
    i < 0 ? 2 * values[0] - values[-i] : i >= n ? 2 * values[n - 1] - values[2 * (n - 1) - i] : values[i];
  for (let i = 0; i < n; i++) {
    let sum = values[i];
    let all = 1;
    for (let k = 1; k <= reach; k++) {
      sum += weight[k] * (at(i - k) + at(i + k));
      all += 2 * weight[k];
    }
    out[i] = sum / all;
  }
  return out;
}

/** One value a frame as few keys, within `tolerance` of the smoothed motion. */
export function takeKeys(
  values: ArrayLike<number>,
  start: number,
  smooth: number,
  tolerance: number,
): Keyframe[] {
  return fitKeys(smoothTake(values, smooth), start, tolerance);
}
