import type { Easing, FModifierData, Interpolation, Keyframe, KeyframeHandleType } from '../doc/types';
import type {
  EnvelopeFModifierParams,
  GeneratorFModifierParams,
  LimitsFModifierParams,
  SteppedFModifierParams,
} from './fmodifiers';
import { evaluateFCurve, inFrameOrder, keyframeHandle, type KeyedCurve } from './fcurve';
import { autoEasing } from './easing';

/*
 * Editing the keys of a curve without changing what it draws: keys put into a curve, parts cut out of
 * it, moved, stretched, turned round, repeated, closed into loops and found for sampled motion.
 * Everything works on lists of keys (F-curves and the channels of clips have the same), returns new
 * lists and leaves the ones it is given alone.
 *
 * Automatic handles hang on a key's neighbours, so a key whose neighbours change would bend the curve
 * beside it. Where that happens the handles are written out (ALIGNED while both lie on one line, else
 * FREE); where the automatic ones still give the same curve they stay automatic, which is what a person
 * goes on editing with.
 */

/** Keys closer than this many frames are one key (insertKeyframe has the same limit). */
export const SAME_KEY_FRAMES = 1e-3;

/** How far apart two keys are put where a curve jumps from one value to another. */
const JUMP_FRAMES = 2 * SAME_KEY_FRAMES;

type Handle = [number, number];

/** The index of the key at `frame`, −1 when there is none. */
export function keyIndexAt(keys: readonly Keyframe[], frame: number): number {
  return keys.findIndex((k) => Math.abs(k.frame - frame) <= SAME_KEY_FRAMES);
}

/** The value of keys with their extrapolation and modifiers at a frame (undefined without keys). */
export function curveValue(
  c: { keyframes: Keyframe[] } & Partial<KeyedCurve>,
  frame: number,
  keys?: Keyframe[],
): number | undefined {
  return evaluateFCurve({ extrapolation: 'CONSTANT', ...c }, frame, keys);
}

/** `keys` with `fresh` among them; a fresh key replaces the one at its frame. */
export function mergeKeys(keys: readonly Keyframe[], fresh: readonly Keyframe[]): Keyframe[] {
  if (!fresh.length) return [...keys];
  const added = [...fresh].sort((a, b) => a.frame - b.frame);
  const out: Keyframe[] = [];
  let i = 0;
  for (const k of [...keys].sort((a, b) => a.frame - b.frame)) {
    while (i < added.length && added[i].frame < k.frame - SAME_KEY_FRAMES) out.push(added[i++]);
    if (i < added.length && Math.abs(added[i].frame - k.frame) <= SAME_KEY_FRAMES) continue;
    out.push(k);
  }
  return [...out, ...added.slice(i)].sort((a, b) => a.frame - b.frame);
}

// ------------------------------------------------------------------ handles

const isBezier = (k: Keyframe | undefined) => k?.interpolation === 'BEZIER';
/** A key that leads to the next one in a straight line: LINEAR without an easing. */
const isStraight = (k: Keyframe) =>
  k.interpolation === 'LINEAR' && (k.easing === undefined || k.easing === 'AUTO');

const sameHandle = (a: Handle, b: Handle) =>
  Math.abs(a[0] - b[0]) < 1e-6 && Math.abs(a[1] - b[1]) < 1e-7 * Math.max(1, Math.abs(a[1]), Math.abs(b[1]));

/** Whether two handles of a key lie on one line through it. */
function inLine(l: Handle, r: Handle): boolean {
  const cross = l[0] * r[1] - l[1] * r[0];
  return Math.abs(cross) <= 1e-6 * Math.max(1e-9, Math.hypot(...l) * Math.hypot(...r));
}

/**
 * Key `i` of `keys` with handles that are where `wanted` says, on the sides given: automatic handles
 * that already are there stay automatic; otherwise the side is written out, and with it the other one
 * when both make a straight line (ALIGNED), so that the key stays smooth when it is edited.
 */
function withHandles(keys: Keyframe[], i: number, wanted: { left?: Handle; right?: Handle }): Keyframe {
  const k = keys[i];
  const now = { left: keyframeHandle(keys, i, 'left'), right: keyframeHandle(keys, i, 'right') };
  const off =
    (wanted.left && !sameHandle(wanted.left, now.left)) ||
    (wanted.right && !sameHandle(wanted.right, now.right));
  if (!off) return k;
  const left = wanted.left ?? now.left;
  const right = wanted.right ?? now.right;
  if (wanted.left && wanted.right && inLine(left, right))
    return {
      ...k,
      handle_left_type: 'ALIGNED',
      handle_right_type: 'ALIGNED',
      handle_left: left,
      handle_right: right,
    };
  // a side nobody asked for stays automatic, but an ALIGNED one would follow the other
  const out: Keyframe = { ...k };
  if (wanted.left || k.handle_left_type === 'ALIGNED') {
    out.handle_left_type = 'FREE';
    out.handle_left = left;
  }
  if (wanted.right || k.handle_right_type === 'ALIGNED') {
    out.handle_right_type = 'FREE';
    out.handle_right = right;
  }
  return out;
}

/** Key `i` with the handles it has now written out, so that they stay when its neighbours change. */
export function freezeHandles(keys: Keyframe[], i: number): Keyframe {
  const left = keyframeHandle(keys, i, 'left');
  const right = keyframeHandle(keys, i, 'right');
  const type: KeyframeHandleType = inLine(left, right) ? 'ALIGNED' : 'FREE';
  return {
    ...keys[i],
    handle_left_type: type,
    handle_right_type: type,
    handle_left: left,
    handle_right: right,
  };
}

/**
 * Writes handles into keys that were moved or got other neighbours: `wanted(i)` says where the handles
 * of key `i` have to be. Only sides that a BEZIER segment uses are looked at.
 */
export function settleHandles(
  keys: Keyframe[],
  at: Iterable<number>,
  wanted: (i: number) => { left?: Handle; right?: Handle },
): Keyframe[] {
  const out = [...keys];
  for (const i of at) {
    if (!keys[i]) continue;
    const w = wanted(i);
    out[i] = withHandles(keys, i, {
      ...(w.left && isBezier(keys[i - 1]) ? { left: w.left } : {}),
      ...(w.right && isBezier(keys[i]) && i < keys.length - 1 ? { right: w.right } : {}),
    });
  }
  return out;
}

function withoutEasing(k: Keyframe): Keyframe {
  const { easing: _e, back: _b, amplitude: _a, period: _p, ...rest } = k;
  return rest;
}

// ------------------------------------------------------------------ cutting

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

/** Where a cubic Bezier that never runs backwards in time reaches `x` (0…1), to full precision. */
function bezierT(x0: number, x1: number, x2: number, x3: number, x: number): number {
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 60; i++) {
    const t = (lo + hi) / 2;
    const u = 1 - t;
    const xt = u * u * u * x0 + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t * t * t * x3;
    if (xt < x) lo = t;
    else hi = t;
  }
  return (lo + hi) / 2;
}

/**
 * The keys with one more at `frame`, the curve between the first and the last key unchanged. The same
 * list when there is a key at the frame or the frame is outside the keys. Null when the segment cannot
 * be told in two pieces: one eased by an equation, or a Bezier whose handles would then pass beyond the
 * new key (see {@link sampleSegment}).
 */
export function splitKeys(keys: Keyframe[], frame: number): Keyframe[] | null {
  const n = keys.length;
  if (!n || frame <= keys[0].frame || frame >= keys[n - 1].frame || keyIndexAt(keys, frame) >= 0) return keys;
  const i = keys.findIndex((k) => k.frame > frame);
  const a = keys[i - 1];
  const b = keys[i];
  const aLeft = keyframeHandle(keys, i - 1, 'left');
  const aRight = keyframeHandle(keys, i - 1, 'right');
  const bLeft = keyframeHandle(keys, i, 'left');
  const bRight = keyframeHandle(keys, i, 'right');
  let value: number;
  const inner: { aRight?: Handle; left?: Handle; right?: Handle; bLeft?: Handle } = {};
  if (a.interpolation === 'CONSTANT') value = a.value;
  else if (isStraight(a)) value = lerp(a.value, b.value, (frame - a.frame) / (b.frame - a.frame));
  else if (isBezier(a)) {
    // de Casteljau's construction, at the time the curve reaches the frame
    const p0: Handle = [a.frame, a.value];
    const p1: Handle = [a.frame + aRight[0], a.value + aRight[1]];
    const p2: Handle = [b.frame + bLeft[0], b.value + bLeft[1]];
    const p3: Handle = [b.frame, b.value];
    const t = bezierT(p0[0], p1[0], p2[0], p3[0], frame);
    const mid = (p: Handle, q: Handle): Handle => [lerp(p[0], q[0], t), lerp(p[1], q[1], t)];
    const p01 = mid(p0, p1);
    const p12 = mid(p1, p2);
    const p23 = mid(p2, p3);
    const p012 = mid(p01, p12);
    const p123 = mid(p12, p23);
    value = mid(p012, p123)[1];
    if (p01[0] > frame + 1e-6 || p23[0] < frame - 1e-6) return null;
    inner.aRight = [Math.min(p01[0], frame) - p0[0], p01[1] - p0[1]];
    inner.left = [p012[0] - frame, p012[1] - value];
    inner.right = [p123[0] - frame, p123[1] - value];
    inner.bLeft = [Math.max(p23[0], frame) - p3[0], p23[1] - p3[1]];
  } else return null;
  const fresh: Keyframe = { frame, value, interpolation: a.interpolation };
  const out = [...keys.slice(0, i), fresh, ...keys.slice(i)];
  return settleHandles(out, [i - 1, i, i + 1], (at) =>
    at === i
      ? { left: inner.left, right: inner.right }
      : at < i
        ? { left: aLeft, right: inner.aRight }
        : { left: inner.bLeft, right: bRight },
  );
}

/**
 * The keys with the segment around `frame` written as one straight piece per whole frame (and one key at
 * `frame`): what {@link splitKeys} cannot cut keeps its value at every whole frame this way.
 */
export function sampleSegment(keys: Keyframe[], frame: number): Keyframe[] {
  const i = keys.findIndex((k) => k.frame > frame);
  if (i <= 0 || keyIndexAt(keys, frame) >= 0) return keys;
  const a = keys[i - 1];
  const b = keys[i];
  const frames = [frame];
  for (let f = Math.floor(a.frame) + 1; f < b.frame; f++)
    if (Math.min(f - a.frame, b.frame - f, Math.abs(f - frame)) > SAME_KEY_FRAMES) frames.push(f);
  const aLeft = keyframeHandle(keys, i - 1, 'left');
  const bRight = keyframeHandle(keys, i, 'right');
  const between: Keyframe[] = frames
    .sort((x, y) => x - y)
    .map((f) => ({ frame: f, value: curveValue({ keyframes: keys }, f, keys)!, interpolation: 'LINEAR' }));
  const out: Keyframe[] = [
    ...keys.slice(0, i - 1),
    withoutEasing({ ...a, interpolation: 'LINEAR' }),
    ...between,
    ...keys.slice(i),
  ];
  const last = i + between.length;
  return settleHandles(out, [i - 1, last], (at) => (at === last ? { right: bRight } : { left: aLeft }));
}

/**
 * The keys with one at every frame of `frames` that lies between the first and the last key, the curve
 * unchanged: everywhere where its segments can be cut, else at every whole frame.
 */
export function withKeysAt(keys: Keyframe[], frames: readonly number[]): Keyframe[] {
  let out = keys;
  for (const f of frames) out = splitKeys(out, f) ?? sampleSegment(out, f);
  return out;
}

/** The keys from index `a` to `b`, the curve between them unchanged. */
function sliceKeys(keys: Keyframe[], a: number, b: number): Keyframe[] {
  if (a <= 0 && b >= keys.length - 1) return keys;
  const part = keys.slice(a, b + 1);
  return settleHandles(part, new Set([0, part.length - 1]), (i) => ({
    left: keyframeHandle(keys, a + i, 'left'),
    right: keyframeHandle(keys, a + i, 'right'),
  }));
}

/** The keys with one at `frame` when that is outside them, where the extrapolation takes the curve. */
function extendKeys(keys: Keyframe[], extrapolation: KeyedCurve['extrapolation'], frame: number): Keyframe[] {
  const n = keys.length;
  const before = frame < keys[0].frame - SAME_KEY_FRAMES;
  if (!before && !(frame > keys[n - 1].frame + SAME_KEY_FRAMES)) return keys;
  const near = before ? 0 : n - 1;
  const value = curveValue({ keyframes: keys, extrapolation }, frame, keys)!;
  const leads: Interpolation = value === keys[near].value ? 'BEZIER' : 'LINEAR';
  const fresh: Keyframe = { frame, value, interpolation: before ? leads : 'BEZIER' };
  const reach = Math.abs(frame - keys[near].frame) / 3;
  const wanted = before
    ? { left: [-reach, 0] as Handle, right: keyframeHandle(keys, near, 'right') }
    : { left: keyframeHandle(keys, near, 'left'), right: [reach, 0] as Handle };
  const out = before
    ? [fresh, ...keys]
    : [...keys.slice(0, -1), withoutEasing({ ...keys[near], interpolation: leads }), fresh];
  return settleHandles(out, [before ? 1 : n - 1], () => wanted);
}

/** Whether a curve has modifiers that read it at other frames than the one it is evaluated at. */
function resamplesTime(mods: readonly FModifierData[] | undefined): boolean {
  return !!mods?.some(
    (m) =>
      !m.mute &&
      (m.type === 'STEPPED' || (m.type === 'LIMITS' && !!(m.params.use_min_x || m.params.use_max_x))),
  );
}

/**
 * The part of a curve from `from` to `to`: it gives the same value at every frame between them. Keys
 * outside are left out where the curve can be cut at the ends; it keeps the key beyond an end that lies
 * in a segment eased by an equation, and all of them when the curve repeats, goes on in a line beyond
 * its keys within the range, or has modifiers that read it at other frames.
 */
export function cutCurve(c: KeyedCurve, from: number, to: number): KeyedCurve {
  const keys = inFrameOrder(c.keyframes);
  const mods = c.modifiers?.length ? { modifiers: c.modifiers } : {};
  if (!keys.length) return { keyframes: [], extrapolation: c.extrapolation, ...mods };
  const first = keys[0].frame;
  const last = keys[keys.length - 1].frame;
  const whole =
    c.extrapolation === 'CYCLIC' ||
    resamplesTime(c.modifiers) ||
    (c.extrapolation === 'LINEAR' && keys.length > 1 && (from < first || to > last));
  if (whole) return { keyframes: keys, extrapolation: c.extrapolation, ...mods };
  if (to <= first) return { keyframes: [keys[0]], extrapolation: 'CONSTANT', ...mods };
  if (from >= last) return { keyframes: [keys[keys.length - 1]], extrapolation: 'CONSTANT', ...mods };
  let k = splitKeys(keys, from) ?? keys;
  k = splitKeys(k, to) ?? k;
  let a = 0;
  while (a + 1 < k.length && k[a + 1].frame <= from + SAME_KEY_FRAMES) a++;
  let b = k.length - 1;
  while (b > a && k[b - 1].frame >= to - SAME_KEY_FRAMES) b--;
  return { keyframes: sliceKeys(k, a, b), extrapolation: 'CONSTANT', ...mods };
}

/** Most rounds {@link unrollCycles} writes out. */
const MAX_ROUNDS = 2000;

/**
 * The keys of a curve that repeats (CYCLIC), written out as often as it takes to reach from `from` to
 * `to`: the same curve there with nothing repeated any more. Where the end does not meet the start the
 * two values stand next to each other.
 */
export function unrollCycles(keys: Keyframe[], from: number, to: number): Keyframe[] {
  const n = keys.length;
  const a = keys[0]?.frame;
  const span = n ? keys[n - 1].frame - a : 0;
  if (!(span > 0)) return keys;
  const first = Math.max(-MAX_ROUNDS, Math.min(0, Math.floor((from - a) / span + 1e-9)));
  const last = Math.min(MAX_ROUNDS, Math.max(0, Math.ceil((to - a) / span - 1e-9) - 1));
  if (first === 0 && last === 0) return keys;
  const out: Keyframe[] = [];
  const move = (k: Keyframe, round: number): Keyframe => ({ ...k, frame: k.frame + round * span });
  if (Math.abs(keys[0].value - keys[n - 1].value) < 1e-9) {
    const left = keyframeHandle(keys, n - 1, 'left');
    const right = keyframeHandle(keys, 0, 'right');
    const seam = placeHandles(keys[0], left, right);
    for (let r = first; r <= last; r++) {
      out.push(move(r === first ? keys[0] : seam, r));
      for (let i = 1; i < n - 1; i++) out.push(move(keys[i], r));
    }
    out.push(move(keys[n - 1], last));
    return out;
  }
  // A seam after the keys shows the end's value and one before them the start's (evaluateFCurve): the
  // round on the other side of it begins, or stops, that little bit away from it.
  const near = JUMP_FRAMES / span;
  /** The keys from index `i` to `j`, the handles of both ends written out: other keys follow on them. */
  const round = (list: Keyframe[], i: number, j: number) => [
    freezeHandles(list, i),
    ...list.slice(i + 1, j),
    { ...freezeHandles(list, j), interpolation: list[j].interpolation },
  ];
  const lateKeys = splitKeys(keys, a + JUMP_FRAMES);
  const earlyKeys = splitKeys(keys, a + span - JUMP_FRAMES);
  const whole = round(keys, 0, n - 1);
  const late = lateKeys ? round(lateKeys, 1, n) : [move(whole[0], near), ...whole.slice(1)];
  const early = earlyKeys ? round(earlyKeys, 0, n - 1) : [...whole.slice(0, -1), move(whole[n - 1], -near)];
  for (let r = first; r <= last; r++) {
    const part = (r > 0 ? late : r < 0 ? early : whole).map((k) => move(k, r));
    if (r === first) part[0] = move(r === 0 ? keys[0] : (earlyKeys ?? keys)[0], r);
    if (r < last) part.push({ ...withoutEasing(part.pop()!), interpolation: 'CONSTANT' });
    else if (r >= 0) part[part.length - 1] = move(keys[n - 1], r);
    out.push(...part);
  }
  return out;
}

// ------------------------------------------------------------------ time and value

/**
 * A modifier moved in time: `map` gives where a frame goes. Ranges, limits and envelope points go along;
 * a noise keeps its own speed and shifts by as much as `anchor` does; a GENERATOR keeps its values only
 * when everything moves by the same distance (`shift`).
 */
export function mapModifierTime(
  m: FModifierData,
  map: (frame: number) => number,
  anchor: number,
  shift = 0,
): FModifierData {
  const p: Record<string, unknown> = {};
  const raw = m.params as Record<string, unknown>;
  if (raw.use_restricted_range) {
    const start = Number(raw.frame_start ?? 1);
    const end = Number(raw.frame_end ?? 250);
    p.frame_start = map(start);
    p.frame_end = map(end);
    const ratio = end > start ? (map(end) - map(start)) / (end - start) : 1;
    for (const blend of ['blend_in', 'blend_out'])
      if (Number(raw[blend] ?? 0) > 0) p[blend] = Math.max(0, Number(raw[blend]) * ratio);
  }
  switch (m.type) {
    case 'NOISE':
      p.offset = Number(raw.offset ?? 0) + (map(anchor) - anchor);
      break;
    case 'STEPPED': {
      const s = raw as unknown as SteppedFModifierParams;
      p.frame_offset = map(s.frame_offset ?? 0);
      if (s.use_frame_start) p.frame_start = map(s.frame_start);
      if (s.use_frame_end) p.frame_end = map(s.frame_end);
      break;
    }
    case 'LIMITS': {
      const l = raw as unknown as LimitsFModifierParams;
      if (l.use_min_x) p.min_x = map(l.min_x);
      if (l.use_max_x) p.max_x = map(l.max_x);
      break;
    }
    case 'ENVELOPE': {
      const e = raw as unknown as EnvelopeFModifierParams;
      p.control_points = (e.control_points ?? []).map((q) => ({ ...q, frame: map(q.frame) }));
      break;
    }
    case 'GENERATOR':
      if (shift) p.coefficients = shiftedPolynomial(raw as unknown as GeneratorFModifierParams, shift);
      break;
  }
  return { ...m, params: { ...m.params, ...p } } as FModifierData;
}

/** The coefficients of a GENERATOR that gives at t what it gave at t − d. */
function shiftedPolynomial(g: GeneratorFModifierParams, d: number): number[] {
  const c = [...(g.coefficients ?? [0, 1])];
  if (g.mode === 'POLYNOMIAL_FACTORISED') {
    // (c0 (t − d) + c1) (c2 (t − d) + c3) …
    for (let i = 0; i + 1 < c.length; i += 2) c[i + 1] -= c[i] * d;
    return c;
  }
  // Horner's scheme, repeated: the polynomial's coefficients about −d
  for (let i = 0; i < c.length - 1; i++) for (let j = c.length - 2; j >= i; j--) c[j] -= c[j + 1] * d;
  return c;
}

/** A curve moved by `d` frames, modifiers included. */
export function shiftCurve<T extends KeyedCurve>(c: T, d: number): T {
  if (!d) return c;
  const modifiers = c.modifiers?.map((m) => mapModifierTime(m, (f) => f + d, 0, d));
  return {
    ...c,
    keyframes: c.keyframes.map((k) => ({ ...k, frame: k.frame + d })),
    ...(modifiers ? { modifiers } : {}),
  };
}

/**
 * Keys moved in time by `map`, which must rise with the frame. Handles stretch with the time they reach
 * over. Between two keys for which `rigid` is true (both moved by the same straight piece of the map)
 * the curve keeps its shape, also beside a part that is stretched differently.
 */
export function mapKeyTimes(
  keys: Keyframe[],
  map: (frame: number) => number,
  rigid: (a: Keyframe, b: Keyframe) => boolean = () => true,
): Keyframe[] {
  const stretch = (k: Keyframe, h: Handle): Handle => [map(k.frame + h[0]) - map(k.frame), h[1]];
  const moved = keys.map((k) => {
    const out: Keyframe = { ...k, frame: map(k.frame) };
    if (k.handle_left) out.handle_left = stretch(k, k.handle_left);
    if (k.handle_right) out.handle_right = stretch(k, k.handle_right);
    // stretched differently on its two sides the key has a corner now
    if (out.handle_left && out.handle_right && !inLine(out.handle_left, out.handle_right)) {
      if (out.handle_left_type === 'ALIGNED') out.handle_left_type = 'FREE';
      if (out.handle_right_type === 'ALIGNED') out.handle_right_type = 'FREE';
    }
    return out;
  });
  return settleHandles(moved, moved.keys(), (i) => ({
    ...(i > 0 && rigid(keys[i - 1], keys[i])
      ? { left: stretch(keys[i], keyframeHandle(keys, i, 'left')) }
      : {}),
    ...(i < keys.length - 1 && rigid(keys[i], keys[i + 1])
      ? { right: stretch(keys[i], keyframeHandle(keys, i, 'right')) }
      : {}),
  }));
}

/** Keys whose values become `factor · value + add`; handles follow. */
export function mapKeyValues(keys: readonly Keyframe[], factor: number, add = 0): Keyframe[] {
  return keys.map((k) => {
    const out: Keyframe = { ...k, value: k.value * factor + add };
    if (k.handle_left) out.handle_left = [k.handle_left[0], k.handle_left[1] * factor];
    if (k.handle_right) out.handle_right = [k.handle_right[0], k.handle_right[1] * factor];
    return out;
  });
}

/**
 * A modifier whose curve's values are multiplied by `factor`: with it the curve gives the values it gave
 * before, multiplied too.
 */
export function mapModifierValues(m: FModifierData, factor: number): FModifierData {
  const raw = m.params as Record<string, unknown>;
  const p: Record<string, unknown> = {};
  switch (m.type) {
    case 'NOISE':
      if (raw.blend_type !== 'MULTIPLY') p.strength = Number(raw.strength ?? 1) * factor;
      break;
    case 'GENERATOR': {
      const g = raw as unknown as GeneratorFModifierParams;
      const c = g.coefficients ?? [0, 1];
      // of a product only one factor may take it
      const all = g.mode !== 'POLYNOMIAL_FACTORISED';
      p.coefficients = c.map((v, i) => (all || i < 2 ? v * factor : v));
      break;
    }
    case 'LIMITS': {
      const l = raw as unknown as LimitsFModifierParams;
      const min = { use: l.use_min_y, at: (l.min_y ?? 0) * factor };
      const max = { use: l.use_max_y, at: (l.max_y ?? 0) * factor };
      const [low, high] = factor < 0 ? [max, min] : [min, max];
      Object.assign(p, { use_min_y: !!low.use, min_y: low.at, use_max_y: !!high.use, max_y: high.at });
      break;
    }
    case 'ENVELOPE': {
      const e = raw as unknown as EnvelopeFModifierParams;
      const order = (lo: number, hi: number) =>
        factor < 0 ? [hi * factor, lo * factor] : [lo * factor, hi * factor];
      const [dmin, dmax] = order(e.default_min ?? -1, e.default_max ?? 1);
      p.reference_value = (e.reference_value ?? 0) * factor;
      p.default_min = dmin;
      p.default_max = dmax;
      p.control_points = (e.control_points ?? []).map((q) => {
        const [min, max] = order(q.min, q.max);
        return { frame: q.frame, min, max };
      });
      break;
    }
  }
  return { ...m, params: { ...m.params, ...p } } as FModifierData;
}

function reversedEasing(type: Interpolation, e: Easing | undefined): Easing | undefined {
  if (type === 'CONSTANT' || type === 'BEZIER') return e;
  // AUTO stands for a direction with the equations, for none with LINEAR
  const now = (e === undefined || e === 'AUTO') && type !== 'LINEAR' ? autoEasing(type) : e;
  return now === 'EASE_IN' ? 'EASE_OUT' : now === 'EASE_OUT' ? 'EASE_IN' : now;
}

/**
 * Keys played backwards: the first becomes the last, about the middle of `from`…`to`. How a key leads to
 * the next one goes to the key at the other end of that stretch, so the curve is the same read from the
 * end; a value that was held until the next key is held from there on.
 */
export function reverseKeys(keys: readonly Keyframe[], from: number, to: number): Keyframe[] {
  const n = keys.length;
  const out: Keyframe[] = [];
  for (let i = n - 1; i >= 0; i--) {
    const k = keys[i];
    // read backwards, the stretch this key starts is the one before it
    const seg = keys[i - 1] ?? k;
    const next: Keyframe = { frame: from + to - k.frame, value: k.value, interpolation: seg.interpolation };
    const easing = reversedEasing(seg.interpolation, seg.easing);
    if (easing) next.easing = easing;
    for (const p of ['back', 'amplitude', 'period'] as const) if (seg[p] !== undefined) next[p] = seg[p];
    if (k.handle_right_type) next.handle_left_type = k.handle_right_type;
    if (k.handle_left_type) next.handle_right_type = k.handle_left_type;
    if (k.handle_right) next.handle_left = [-k.handle_right[0], k.handle_right[1]];
    if (k.handle_left) next.handle_right = [-k.handle_left[0], k.handle_left[1]];
    if (i > 0 && seg.interpolation === 'CONSTANT' && seg.value !== k.value) {
      if (i < n - 1 && k.interpolation !== 'CONSTANT') {
        // a moving stretch leads to this key: it arrives before the held value takes over
        out.push(next, { frame: next.frame + JUMP_FRAMES, value: seg.value, interpolation: 'CONSTANT' });
        continue;
      }
      next.value = seg.value;
    }
    out.push(next);
  }
  return out;
}

// ------------------------------------------------------------------ loops

const smoothstep = (t: number) => {
  const x = Math.min(1, Math.max(0, t));
  return x * x * (3 - 2 * x);
};

/** What is left of a difference of two values when a whole `turn` counts as none (0: no turns). */
const withoutTurns = (d: number, turn: number) => (turn > 0 ? d - Math.round(d / turn) * turn : d);

/** How well the end of a loop leads back into its start. */
export interface LoopSeam {
  /** The value at the end minus the one at the start (angles: without whole turns). */
  gap: number;
  /** Change per frame after the seam minus the one before it: 0 when the motion runs on. */
  kink: number;
}

/** The seam of a loop from `from` to `to` of whatever `value` gives. `turn` as in {@link closeLoop}. */
export function loopSeam(value: (frame: number) => number, from: number, to: number, turn = 0): LoopSeam {
  const h = Math.min(0.02, (to - from) / 4);
  return {
    gap: withoutTurns(value(to) - value(from), turn),
    kink: (value(from + h) - value(from) - (value(to) - value(to - h))) / h,
  };
}

/**
 * Keys from `from` to `to` whose end leads back into their start. The gap between the last value and the
 * first is spread over the last `blend` frames. At the seam both ends get one slope, so that the curve
 * neither stops nor kinks there: the one it had, where it went on beyond the range, else the one an
 * automatic handle gives between the neighbours from both ends. `turn`: the size of a whole turn for
 * angles, which counts as no gap. Returns the gap there was.
 */
export function closeLoop(
  c: KeyedCurve,
  from: number,
  to: number,
  blend: number,
  turn = 0,
): { keyframes: Keyframe[]; gap: number } {
  const span = to - from;
  let keys = inFrameOrder(c.keyframes);
  if (!keys.length || !(span > 0)) return { keyframes: keys, gap: 0 };
  if (c.extrapolation === 'CYCLIC') keys = unrollCycles(keys, from, to);
  const beyond = c.extrapolation === 'LINEAR' ? 'LINEAR' : 'CONSTANT';
  keys = extendKeys(extendKeys(withKeysAt(keys, [from, to]), beyond, from), beyond, to);
  const a = keyIndexAt(keys, from);
  const z = keyIndexAt(keys, to);
  /** The slope at an end where the curve knows one: it went on there, or the handle was placed. */
  const known = (i: number, side: 'left' | 'right'): number | null => {
    const k = keys[i];
    const type = side === 'left' ? k.handle_left_type : k.handle_right_type;
    const placed = type !== undefined && type !== 'AUTO_CLAMPED' && type !== 'AUTO';
    if (!placed && !keys[side === 'left' ? i + 1 : i - 1]) return null;
    if (!isBezier(side === 'left' ? keys[i - 1] : k)) return null;
    const h = keyframeHandle(keys, i, side);
    return h[0] !== 0 ? h[1] / h[0] : null;
  };
  const slopes = [known(a, 'right'), known(z, 'left')].filter((s) => s !== null);
  const gap = withoutTurns(keys[z].value - keys[a].value, turn);
  keys = sliceKeys(keys, a, z);
  if (Math.abs(gap) > 1e-9) {
    const width = Math.min(span, Math.max(SAME_KEY_FRAMES, blend));
    // the way back needs a key where it begins, else the whole segment around that frame would bend
    if (width < span - SAME_KEY_FRAMES) keys = withKeysAt(keys, [to - width]);
    keys = keys.map((k) => {
      const x = (k.frame - (to - width)) / width;
      if (x <= 0) return k;
      const rise = (6 * x * (1 - x)) / width;
      const bent = (h: Handle): Handle => [h[0], h[1] - gap * rise * h[0]];
      return {
        ...k,
        value: k.value - gap * smoothstep(x),
        ...(k.handle_left ? { handle_left: bent(k.handle_left) } : {}),
        ...(k.handle_right ? { handle_right: bent(k.handle_right) } : {}),
      };
    });
  }
  const n = keys.length;
  if (n < 2) return { keyframes: keys, gap };
  const first = keys[0];
  const last = keys[n - 1];
  const after = keys[1];
  const before = keys[n - 2];
  if (!isBezier(first) && !isBezier(before)) return { keyframes: keys, gap };
  let slope: number;
  if (slopes.length) slope = slopes.reduce((s, v) => s + v, 0) / slopes.length;
  else {
    // the neighbours of the seam as if the loop had gone round already
    const prev = { frame: before.frame - span, value: before.value - (last.value - first.value) };
    const v = first.value;
    const flat = (v >= prev.value && v >= after.value) || (v <= prev.value && v <= after.value);
    slope = flat ? 0 : (after.value - prev.value) / (after.frame - prev.frame);
  }
  const ahead = (after.frame - first.frame) / 3;
  const back = (last.frame - before.frame) / 3;
  const left: Handle = [-back, -back * slope];
  const right: Handle = [ahead, ahead * slope];
  /** The key at an end with the slope of the seam, when it does not have it by itself. */
  const joined = (k: Keyframe, there: boolean): Keyframe =>
    there
      ? k
      : {
          ...k,
          handle_left_type: 'ALIGNED',
          handle_right_type: 'ALIGNED',
          handle_left: left,
          handle_right: right,
        };
  return {
    keyframes: [
      joined(first, sameHandle(keyframeHandle(keys, 0, 'right'), right)),
      ...keys.slice(1, -1),
      joined(last, sameHandle(keyframeHandle(keys, n - 1, 'left'), left)),
    ],
    gap,
  };
}

// ------------------------------------------------------------------ samples to keys

/** The cubic from one sample to another by its inner Bezier points, a third of the way from each end. */
interface FitPiece {
  p1: number;
  p2: number;
  /** Largest distance from the samples in between. */
  off: number;
}

function pieceError(v: ArrayLike<number>, a: number, b: number, p1: number, p2: number): number {
  const span = b - a;
  let off = 0;
  for (let i = a + 1; i < b; i++) {
    const t = (i - a) / span;
    const u = 1 - t;
    const at = u * u * u * v[a] + 3 * u * u * t * p1 + 3 * u * t * t * p2 + t * t * t * v[b];
    const d = Math.abs(at - v[i]);
    if (d > off) off = d;
  }
  return off;
}

/**
 * The cubic from sample `a` to `b` closest to those between them (least squares): with the slope it
 * starts at given (`slope` per frame), else with both ends free.
 */
function fitPiece(v: ArrayLike<number>, a: number, b: number, slope: number | null): FitPiece {
  const span = b - a;
  const va = v[a];
  const vb = v[b];
  if (span === 1)
    return { p1: slope === null ? va + (vb - va) / 3 : va + slope / 3, p2: vb - (vb - va) / 3, off: 0 };
  if (span === 2 && slope === null) {
    // one sample in between: the parabola through all three
    const q = 2 * v[a + 1] - (va + vb) / 2;
    return { p1: va + (2 / 3) * (q - va), p2: vb + (2 / 3) * (q - vb), off: 0 };
  }
  let s11 = 0;
  let s12 = 0;
  let s22 = 0;
  let r1 = 0;
  let r2 = 0;
  for (let i = a + 1; i < b; i++) {
    const t = (i - a) / span;
    const u = 1 - t;
    const b1 = 3 * u * u * t;
    const b2 = 3 * u * t * t;
    const r = v[i] - u * u * u * va - t * t * t * vb;
    s11 += b1 * b1;
    s12 += b1 * b2;
    s22 += b2 * b2;
    r1 += b1 * r;
    r2 += b2 * r;
  }
  const det = s11 * s22 - s12 * s12;
  const p1 = slope === null ? (r1 * s22 - r2 * s12) / det : va + (slope * span) / 3;
  const p2 = (r2 - s12 * p1) / s22;
  return { p1, p2, off: pieceError(v, a, b, p1, p2) };
}

/** The last sample up to which a straight line from sample `a` stays within `tol` of all between. */
function straightReach(v: ArrayLike<number>, a: number, tol: number): number {
  let lo = -Infinity;
  let hi = Infinity;
  let best = a + 1;
  for (let b = a + 1; b < v.length; b++) {
    const d = b - a;
    const s = (v[b] - v[a]) / d;
    if (s >= lo && s <= hi) best = b;
    lo = Math.max(lo, (v[b] - tol - v[a]) / d);
    hi = Math.min(hi, (v[b] + tol - v[a]) / d);
    if (lo > hi) break;
  }
  return best;
}

/** The last sample up to which `ok` holds, looked for in growing steps from `a + 1`, where it does. */
function longestReach(a: number, n: number, ok: (b: number) => boolean): number {
  let good = a + 1;
  let bad = n;
  for (let step = 1; good + step < n; step *= 2) {
    if (!ok(good + step)) {
      bad = good + step;
      break;
    }
    good += step;
  }
  while (bad - good > 1) {
    const mid = (good + bad) >> 1;
    if (ok(mid)) good = mid;
    else bad = mid;
  }
  return good;
}

/**
 * Few keys that follow `values` (one per frame from `start` on) to within `tolerance` at every frame:
 * Bezier keys, smooth where the motion is, with a corner where it turns sharply (a foot that lands), and
 * straight stretches where it stands or goes evenly. `held`: values that jump (visibility) become keys
 * that hold until the next change.
 */
export function fitKeys(
  values: ArrayLike<number>,
  start: number,
  tolerance: number,
  held = false,
): Keyframe[] {
  const n = values.length;
  if (!n) return [];
  if (held) {
    const out: Keyframe[] = [];
    for (let i = 0; i < n; i++)
      if (!i || values[i] !== values[i - 1])
        out.push({ frame: start + i, value: values[i], interpolation: 'CONSTANT' });
    return out;
  }
  let lo = values[0];
  let hi = values[0];
  for (let i = 1; i < n; i++) {
    if (values[i] < lo) lo = values[i];
    if (values[i] > hi) hi = values[i];
  }
  const tol = Math.max(1e-9, tolerance);
  if (hi - lo <= tol) return [{ frame: start, value: values[0], interpolation: 'BEZIER' }];
  const keys: Keyframe[] = [];
  /** The handle the piece before gives the key it ends at. */
  let left: Handle | null = null;
  let slope: number | null = null;
  for (let a = 0; a < n - 1;) {
    const straight = straightReach(values, a, tol);
    const free = longestReach(a, n, (b) => fitPiece(values, a, b, null).off <= tol);
    let b = Math.max(straight, free);
    let from: number | null = null;
    if (straight < b && slope !== null) {
      // go on at the slope the last piece ends with, unless that is far from what the motion does
      const smooth = longestReach(a, n, (x) => fitPiece(values, a, x, slope).off <= tol);
      if (2 * (smooth - a) >= b - a) {
        b = smooth;
        from = slope;
      }
    }
    const v = values[a];
    const third = (b - a) / 3;
    const key: Keyframe = { frame: start + a, value: v, interpolation: straight >= b ? 'LINEAR' : 'BEZIER' };
    let right: Handle | null = null;
    let ends: Handle | null = null;
    if (straight >= b) slope = (values[b] - v) / (b - a);
    else {
      const p = fitPiece(values, a, b, from);
      right = [third, p.p1 - v];
      ends = [-third, p.p2 - values[b]];
      slope = (values[b] - p.p2) / third;
    }
    keys.push(placeHandles(key, left, right));
    left = ends;
    a = b;
  }
  keys.push(
    placeHandles({ frame: start + n - 1, value: values[n - 1], interpolation: 'BEZIER' }, left, null),
  );
  return keys;
}

/** A key with the handles given; one that is missing lies in line with the other. */
function placeHandles(k: Keyframe, left: Handle | null, right: Handle | null): Keyframe {
  if (!left && !right) return k;
  const l: Handle = left ?? [-right![0], -right![1]];
  const r: Handle = right ?? [-left![0], -left![1]];
  const type: KeyframeHandleType = inLine(l, r) ? 'ALIGNED' : 'FREE';
  return { ...k, handle_left_type: type, handle_right_type: type, handle_left: l, handle_right: r };
}
