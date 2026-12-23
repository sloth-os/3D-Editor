import type {
  Easing,
  EasingInterpolation,
  FCurve,
  Interpolation,
  Keyframe,
  KeyframeHandleType,
} from '../doc/types';
import { ease } from './easing';
import { applyFModifiers } from './fmodifiers';

/*
 * Animation curve evaluation. Bezier segments use automatically computed, clamped handles
 * (Blender's default "Auto Clamped" handle type): extremes and plateaus get flat tangents, so
 * curves never overshoot neighbouring key values. Keys may place their handles instead
 * (Keyframe.handle_left_type / handle_right_type), or ease by an equation (anim/easing.ts).
 */

/** What evaluating a curve reads of it: F-curves have it, and so do the channels of clips. */
export type KeyedCurve = Pick<FCurve, 'keyframes' | 'extrapolation' | 'modifiers'>;

/** `keys` in frame order: the list itself when it is, else a sorted copy. */
export function inFrameOrder(keys: Keyframe[]): Keyframe[] {
  for (let i = 1; i < keys.length; i++)
    if (keys[i].frame < keys[i - 1].frame) return [...keys].sort((a, b) => a.frame - b.frame);
  return keys;
}

/**
 * The keyframes of `fc` in frame order: `fc.keyframes` itself when they are (as SceneDoc stores
 * them), else a sorted copy. Checking the order reads every key: callers evaluating a curve at many
 * frames find them once and pass them to {@link evaluateFCurve}.
 */
export function sortedKeyframes(fc: FCurve): Keyframe[] {
  return inFrameOrder(fc.keyframes);
}

/** Auto-clamped tangent (slope dv/dframe) at key i. */
function autoSlope(keys: Keyframe[], i: number): number {
  const k = keys[i];
  const prev = keys[i - 1];
  const next = keys[i + 1];
  if (!prev && !next) return 0;
  if (!prev) return 0;
  if (!next) return 0;
  // Clamp: local extremum or plateau → flat
  if ((k.value >= prev.value && k.value >= next.value) || (k.value <= prev.value && k.value <= next.value))
    return 0;
  return (next.value - prev.value) / (next.frame - prev.frame);
}

export type HandleSide = 'left' | 'right';

/**
 * A key's Bezier handle as an offset from the key, [frames, value]: the left one's frames ≤ 0, the
 * right one's ≥ 0. A handle of a key without a neighbour on its side is flat, as long as the other.
 */
export function keyframeHandle(keys: Keyframe[], i: number, side: HandleSide): [number, number] {
  const k = keys[i];
  const right = side === 'right';
  const near = keys[right ? i + 1 : i - 1];
  const far = keys[right ? i - 1 : i + 1];
  const sign = right ? 1 : -1;
  const span = near ? Math.abs(near.frame - k.frame) : far ? Math.abs(far.frame - k.frame) : 1;
  const h = (sign * span) / 3;
  const type: KeyframeHandleType = (right ? k.handle_right_type : k.handle_left_type) ?? 'AUTO_CLAMPED';
  const own = right ? k.handle_right : k.handle_left;
  if (type === 'VECTOR') return [h, near ? (near.value - k.value) / 3 : 0];
  if (type === 'AUTO') {
    const a = keys[i - 1] ?? k;
    const b = keys[i + 1] ?? k;
    return [h, b.frame > a.frame ? ((b.value - a.value) / (b.frame - a.frame)) * h : 0];
  }
  if ((type === 'FREE' || type === 'ALIGNED') && own) {
    const dx = sign * Math.max(0, sign * own[0]);
    // no longer than the way to the neighbour: the curve stays one value per frame
    const f = near && Math.abs(dx) > span ? span / Math.abs(dx) : 1;
    return [dx * f, own[1] * f];
  }
  if (type === 'ALIGNED') {
    // in line with the key's other handle
    const [ox, oy] = (right ? k.handle_left : k.handle_right) ?? [0, 0];
    if (ox !== 0) return [h, (oy / ox) * h];
  }
  return [h, autoSlope(keys, i) * h];
}

function cubicBezier(p0: number, p1: number, p2: number, p3: number, t: number): number {
  const it = 1 - t;
  return it * it * it * p0 + 3 * it * it * t * p1 + 3 * it * t * t * p2 + t * t * t * p3;
}

/** Solves the bezier x(t) = x for t in [0, 1] (x monotonic in t for valid handles). */
function solveBezierT(x0: number, x1: number, x2: number, x3: number, x: number): number {
  let lo = 0;
  let hi = 1;
  let t = (x - x0) / (x3 - x0 || 1);
  for (let i = 0; i < 30; i++) {
    const xt = cubicBezier(x0, x1, x2, x3, t);
    if (Math.abs(xt - x) < 1e-7) break;
    if (xt < x) lo = t;
    else hi = t;
    t = (lo + hi) / 2;
  }
  return t;
}

function easeValue(t: number, easing: Easing | undefined): number {
  switch (easing) {
    case 'EASE_IN':
      return t * t;
    case 'EASE_OUT':
      return 1 - (1 - t) * (1 - t);
    case 'EASE_IN_OUT':
      return t < 0.5 ? 2 * t * t : 1 - 2 * (1 - t) * (1 - t);
    default:
      return t;
  }
}

/**
 * Evaluates a curve at a (possibly fractional) frame: keyframes, extrapolation (CYCLIC repeats
 * the keyed range) and F-curve modifiers. Returns undefined for curves without keyframes. `keys`:
 * the curve's keyframes in frame order (sortedKeyframes(fc)) when the caller has found them already,
 * to evaluate a curve at many frames: the segment is found by binary search, so a frame then costs
 * O(log n) in the keys instead of the O(n) check of their order, with the same result.
 */
export function evaluateFCurve(
  fc: KeyedCurve,
  frame: number,
  keys: Keyframe[] = inFrameOrder(fc.keyframes),
): number | undefined {
  if (keys.length === 0) return undefined;
  const cycle = fc.extrapolation === 'CYCLIC' ? cycleTime(keys) : undefined;
  const v = evaluateKeys(fc, keys, cycle ? cycle(frame) : frame);
  // time modifiers (STEPPED, LIMITS x) resample the unmodified curve at another frame; value
  // modifiers see the cycled time, so they repeat with the keys (Blender's Cycles modifier)
  const sample = (t: number) => evaluateFCurve({ ...fc, keyframes: keys, modifiers: [] }, t, keys) ?? v;
  return fc.modifiers?.length ? applyFModifiers(fc.modifiers, frame, v, sample, cycle) : v;
}

/**
 * Maps frames into the keyed range that CYCLIC extrapolation repeats (undefined: no range). Like
 * Blender's Cycles modifier, a frame an exact number of cycles after the last key maps to the last
 * key (before the first key: to the first key), so non-seamless curves keep their end value there.
 */
function cycleTime(keys: Keyframe[]): ((frame: number) => number) | undefined {
  const a = keys[0].frame;
  const span = keys[keys.length - 1].frame - a;
  if (!(span > 0)) return undefined;
  return (f) => {
    if (f >= a && f <= a + span) return f;
    const r = (((f - a) % span) + span) % span;
    if (r === 0) return f > a ? a + span : a;
    return a + r;
  };
}

function evaluateKeys(fc: KeyedCurve, keys: Keyframe[], frame: number): number {
  const first = keys[0];
  const last = keys[keys.length - 1];
  if (frame <= first.frame) {
    if (fc.extrapolation === 'LINEAR' && keys.length > 1 && first.interpolation !== 'CONSTANT') {
      const s = (keys[1].value - first.value) / (keys[1].frame - first.frame);
      return first.value + s * (frame - first.frame);
    }
    return first.value;
  }
  if (frame >= last.frame) {
    if (fc.extrapolation === 'LINEAR' && keys.length > 1) {
      const p = keys[keys.length - 2];
      if (p.interpolation === 'CONSTANT') return last.value;
      const s = (last.value - p.value) / (last.frame - p.frame);
      return last.value + s * (frame - last.frame);
    }
    return last.value;
  }
  // binary search for the segment
  let lo = 0;
  let hi = keys.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (keys[mid].frame <= frame) lo = mid;
    else hi = mid;
  }
  const a = keys[lo];
  const b = keys[hi];
  const span = b.frame - a.frame;
  if (span <= 0) return b.value;
  switch (a.interpolation) {
    case 'CONSTANT':
      return a.value;
    case 'LINEAR': {
      const t = easeValue((frame - a.frame) / span, a.easing);
      return a.value + (b.value - a.value) * t;
    }
    case 'BEZIER': {
      const [ax, ay] = keyframeHandle(keys, lo, 'right');
      const [bx, by] = keyframeHandle(keys, hi, 'left');
      const t = solveBezierT(a.frame, a.frame + ax, b.frame + bx, b.frame, frame);
      return cubicBezier(a.value, a.value + ay, b.value + by, b.value, t);
    }
    default:
      return (
        a.value +
        (b.value - a.value) *
          ease(a.interpolation as EasingInterpolation, (frame - a.frame) / span, a.easing, a)
      );
  }
}

/** Inserts or replaces a keyframe (keys within 0.001 frames are considered the same). */
export function insertKeyframe(
  fc: FCurve,
  frame: number,
  value: number,
  interpolation: Interpolation = 'BEZIER',
): FCurve {
  const keys = fc.keyframes.filter((k) => Math.abs(k.frame - frame) > 1e-3);
  // a key set again keeps how it leaves for the next one: its interpolation, easing and handles
  const existing = fc.keyframes.find((k) => Math.abs(k.frame - frame) <= 1e-3);
  keys.push(
    existing
      ? { ...existing, frame, value, easing: existing.easing }
      : { frame, value, interpolation, easing: undefined },
  );
  keys.sort((x, y) => x.frame - y.frame);
  return { ...fc, keyframes: keys };
}

export function removeKeyframe(fc: FCurve, frame: number): FCurve {
  return { ...fc, keyframes: fc.keyframes.filter((k) => Math.abs(k.frame - frame) > 1e-3) };
}

export function hasKeyframeAt(fc: FCurve, frame: number): boolean {
  return fc.keyframes.some((k) => Math.abs(k.frame - frame) <= 1e-3);
}

export function createFCurve(init: Pick<FCurve, 'target_type' | 'target_id' | 'path' | 'index'>): FCurve {
  return { ...init, keyframes: [], extrapolation: 'CONSTANT', mute: false };
}
