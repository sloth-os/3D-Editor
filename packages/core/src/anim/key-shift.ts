import type { Keyframe } from '../doc/types';

/*
 * Moving keyframes in time: a shift, a stretch about a frame, or both. The operator
 * (anim.keyframes_move) and the editor that shows where the keys will land while they are dragged use
 * the same functions, so that what is shown is what is stored.
 */

/** How keys move: scaled about `pivot`, then shifted by `delta`. */
export interface KeyShift {
  delta?: number;
  /** Factor of the time between a key and the pivot (more than 0). */
  scale?: number;
  pivot?: number;
  /** Puts them on whole frames. */
  round?: boolean;
}

/** Where a key at `frame` lands. */
export function shiftedFrame(frame: number, s: KeyShift): number {
  const scale = s.scale ?? 1;
  const delta = s.delta ?? 0;
  const pivot = s.pivot ?? 0;
  // (a plain shift is `frame + delta`, without what a pivot would lose in rounding)
  const at = scale === 1 ? frame + delta : pivot + (frame - pivot) * scale + delta;
  return s.round ? Math.round(at) : at;
}

/** Keys are told apart by their frame to a thousandth, as the key operators address them. */
const slot = (frame: number): number => Math.round(frame * 1000);

/** The key with its own handles as long as the time around it became. */
function stretched(k: Keyframe, scale: number): Keyframe {
  if (scale === 1 || (!k.handle_left && !k.handle_right)) return k;
  const handle = (h: [number, number]): [number, number] => [h[0] * scale, h[1]];
  const out = { ...k };
  if (k.handle_left) out.handle_left = handle(k.handle_left);
  if (k.handle_right) out.handle_right = handle(k.handle_right);
  return out;
}

/**
 * The keyframes of a curve after those at `frames` have moved, in frame order. A key that is not moved
 * gives way to one that lands on its frame. Moved keys that land on the same frame become one: the last
 * of them, with the mean of their values. Handles set by hand stretch with the time.
 */
export function shiftKeyframes(
  keys: readonly Keyframe[],
  frames: Iterable<number>,
  shift: KeyShift,
): { keyframes: Keyframe[]; moved: number; merged: number } {
  const chosen = new Set<number>();
  for (const f of frames) chosen.add(slot(f));
  const landed = new Map<number, { key: Keyframe; sum: number; n: number }>();
  let moved = 0;
  for (const k of keys) {
    if (!chosen.has(slot(k.frame))) continue;
    moved++;
    const key = { ...stretched(k, shift.scale ?? 1), frame: shiftedFrame(k.frame, shift) };
    const at = landed.get(slot(key.frame));
    if (at) Object.assign(at, { key, sum: at.sum + key.value, n: at.n + 1 });
    else landed.set(slot(key.frame), { key, sum: key.value, n: 1 });
  }
  const rest = keys.filter((k) => !chosen.has(slot(k.frame)) && !landed.has(slot(k.frame)));
  const put = [...landed.values()].map(({ key, sum, n }) => (n > 1 ? { ...key, value: sum / n } : key));
  return {
    keyframes: [...rest, ...put].sort((a, b) => a.frame - b.frame),
    moved,
    merged: moved - put.length,
  };
}
