import { createFCurve } from '../anim/fcurve';
import { curveValue, cutCurve, mapModifierTime, shiftCurve, unrollCycles } from '../anim/keys';
import { readChannel } from '../anim/properties';
import { fcurveKey, type SceneDoc } from '../doc/scene-doc';
import type { AnimTargetType, DatablockKind, FCurve, FModifierData, Keyframe } from '../doc/types';
import { sameFields } from '../library/records';

/*
 * A stretch of every curve of a document, put in the place of a stretch of the same curves in another state of it: what
 * a shot holds, and nothing before or after it. The curve holds its value over the seam on both sides, so that
 * neither part leans into the other.
 */

/** Two values that are as good as one. */
const ALIKE = 1e-6;
const NEAR = 1e-3;
/** A curve that goes on in a line, or round and round, is written out this far beyond what is looked at. */
const BEYOND = 1;
/** Further than any film goes, for the ranges of modifiers, which are numbers. */
const FOREVER = 1e7;

const BLOCK_OF: Readonly<Partial<Record<AnimTargetType, DatablockKind>>> = {
  object: 'objects',
  material: 'materials',
  light: 'lights',
  camera: 'cameras',
  mesh: 'meshes',
  curve: 'curves',
};

type Channel = Pick<FCurve, 'target_type' | 'target_id' | 'path' | 'index'>;

/** The record a curve is of; null when the document has none (any more). */
export function targetOfCurve(doc: SceneDoc, c: Channel): Record<string, unknown> | null {
  const kind = BLOCK_OF[c.target_type];
  if (kind) return doc.getBlock(kind, c.target_id);
  return (c.target_type === 'world' ? doc.getWorld() : doc.getScene()) as unknown as Record<string, unknown>;
}

/** What a channel is without its curve; what somebody is tied with that is not there holds nothing. */
function storedAt(target: Record<string, unknown> | null, c: Channel): number {
  return (target && readChannel(target, c.path, c.index)) ?? 0;
}

const hold = (frame: number, value: number): Keyframe => ({ frame, value, interpolation: 'CONSTANT' });

/** A curve without what goes on for ever, from `from` to `to`. */
function bounded(c: FCurve, from: number, to: number): FCurve {
  if (!c.keyframes.length || c.extrapolation === 'CONSTANT') return c;
  if (c.extrapolation === 'CYCLIC')
    return { ...c, keyframes: unrollCycles(c.keyframes, from, to), extrapolation: 'CONSTANT' };
  const [first, last] = [c.keyframes[0]!, c.keyframes.at(-1)!];
  const at = (frame: number): Keyframe => ({
    frame,
    value: curveValue(c, frame) ?? 0,
    interpolation: 'LINEAR',
  });
  return {
    ...c,
    keyframes: [
      ...(from < first.frame - NEAR ? [at(from)] : []),
      ...c.keyframes.slice(0, -1),
      { ...last, ...(to > last.frame + NEAR ? { interpolation: 'LINEAR' as const } : {}) },
      ...(to > last.frame + NEAR ? [at(to)] : []),
    ],
    extrapolation: 'CONSTANT',
  };
}

/** The keys of a curve between two frames: what it is there, with a key at the beginning. */
function between(c: FCurve | null, from: number, to: number, stored: number): Keyframe[] {
  if (!c?.keyframes.length) return [hold(from, stored)];
  const cut = cutCurve({ ...c, modifiers: undefined }, from, to).keyframes;
  const inside = cut.filter((k) => k.frame >= from - NEAR && k.frame <= to + NEAR);
  if (inside.length && inside[0]!.frame <= from + NEAR) return inside;
  // (before its first key a curve has the value of it: without a key here what comes before would hold on)
  return [hold(from, curveValue({ keyframes: cut }, from) ?? stored), ...inside];
}

/** Keys whose last one holds until the next stretch begins. */
function held(keys: Keyframe[]): Keyframe[] {
  const last = keys.at(-1)!;
  const before = keys.at(-2);
  const { easing: _e, ...rest } = last;
  const flat: Partial<Keyframe> =
    before?.interpolation === 'BEZIER' &&
    before.value !== last.value &&
    /^AUTO/.test(last.handle_left_type ?? 'AUTO_CLAMPED')
      ? { handle_left_type: 'FREE', handle_left: [(before.frame - last.frame) / 3, 0] }
      : {};
  return [...keys.slice(0, -1), { ...rest, ...flat, interpolation: 'CONSTANT' }];
}

const withoutEchoes = (keys: Keyframe[]): Keyframe[] =>
  keys.filter(
    (k, i) =>
      !i ||
      k.interpolation !== 'CONSTANT' ||
      keys[i - 1]!.interpolation !== 'CONSTANT' ||
      Math.abs(k.value - keys[i - 1]!.value) > ALIKE,
  );

type Range = [from: number, to: number];

const rangeOf = (m: FModifierData): Range =>
  m.params.use_restricted_range === true
    ? [Number(m.params.frame_start), Number(m.params.frame_end)]
    : [-Infinity, Infinity];

/** A modifier for some of its frames alone; null when it has none of them. Where it is cut it does not fade. */
function limited(m: FModifierData, from: number, to: number): FModifierData | null {
  const [a, b] = rangeOf(m);
  const [start, end] = [Math.max(a, from), Math.min(b, to)];
  if (start > end) return null;
  if (start === a && end === b) return m;
  const fade = (key: 'blend_in' | 'blend_out', cut: boolean) => (cut ? 0 : Number(m.params[key] ?? 0));
  return {
    ...m,
    params: {
      ...m.params,
      use_restricted_range: true,
      frame_start: start,
      frame_end: end,
      blend_in: fade('blend_in', start !== a),
      blend_out: fade('blend_out', end !== b),
    },
  };
}

const limitedAll = (mods: readonly FModifierData[], from: number, to: number): FModifierData[] =>
  mods.flatMap((m) => limited(m, from, to) ?? []);

/** Frames of the shot in the older state, and where they go in the document. */
export interface Stretch {
  from: number;
  to: number;
  /** Added to a frame of the older state. */
  by: number;
}

const sameKeys = (a: readonly Keyframe[], b: readonly Keyframe[]): boolean =>
  a.length === b.length && a.every((k, i) => sameFields(k, b[i]));

/** Whether two curves go the same way at every half frame: cut elsewhere, they have other keys all the same. */
function sameWay(a: FCurve | null, b: FCurve | null, sa: number, sb: number, s: Stretch): boolean {
  for (let f = s.from; f <= s.to; f += 0.5) {
    const x = a?.keyframes.length ? (curveValue({ ...a, modifiers: undefined }, f + s.by) ?? sa) : sa;
    const y = b?.keyframes.length ? (curveValue({ ...b, modifiers: undefined }, f) ?? sb) : sb;
    if (Math.abs(x - y) > ALIKE * Math.max(1, Math.abs(x))) return false;
  }
  return true;
}

/**
 * Writes the curve `then` had over the stretch into the one `doc` has, which stays as it is before and after it.
 * Returns whether anything of it was another.
 */
export function spliceCurve(
  doc: SceneDoc,
  channel: Channel,
  then: FCurve | null,
  was: Record<string, unknown> | null,
  s: Stretch,
  film: { from: number; to: number },
): boolean {
  const key = fcurveKey(channel);
  const have = doc.getFCurve(key);
  const target = targetOfCurve(doc, channel);
  const [stored, storedThen] = [storedAt(target, channel), storedAt(was, channel)];
  const [from, to] = [s.from + s.by, s.to + s.by];
  const mods = have?.modifiers ?? [];
  const sways = limitedAll(
    (then?.modifiers ?? []).map((m) => (s.by ? mapModifierTime(m, (f) => f + s.by, 0, s.by) : m)),
    from,
    to,
  );
  const sameMods = sameFields(limitedAll(mods, from, to), sways);
  const way = sameWay(have, then, stored, storedThen, s);
  if (way && sameMods) return false;

  const reach = { from: Math.min(film.from, from) - BEYOND, to: Math.max(film.to, to) + BEYOND };
  const now = have && bounded(have, reach.from, reach.to);
  const fresh = way
    ? null
    : held(
        between(
          then && shiftCurve(bounded(then, s.from - BEYOND, s.to + BEYOND), s.by),
          from,
          to,
          storedThen,
        ),
      );
  let keyframes = have?.keyframes ?? [];
  if (fresh) {
    const first = now?.keyframes[0]?.frame ?? Infinity;
    const last = now?.keyframes.at(-1)?.frame ?? -Infinity;
    const before = held(between(now, Math.min(first, from - 1), from - 1, stored));
    const after = between(now, to + 1, Math.max(to + 1, last), stored);
    keyframes = withoutEchoes([...before, ...fresh, ...after]);
  }
  const modifiers = sameMods
    ? mods
    : [
        ...mods.flatMap((m) => limited(m, -FOREVER, from - 1) ?? []),
        ...sways,
        ...mods.flatMap((m) => limited(m, to + 1, FOREVER) ?? []),
      ];
  if (
    !modifiers.length &&
    keyframes.every((k) => k.interpolation === 'CONSTANT' && Math.abs(k.value - stored) < ALIKE)
  ) {
    if (have) doc.removeFCurve(key);
    return !!have;
  }
  const base = have ?? (then ? { ...then, modifiers: undefined } : createFCurve(channel));
  const { modifiers: _m, ...curve } = base;
  const next: FCurve = {
    ...curve,
    ...(fresh ? { keyframes, extrapolation: 'CONSTANT' as const } : {}),
    ...(modifiers.length ? { modifiers } : {}),
  };
  if (have && sameKeys(have.keyframes, next.keyframes) && sameMods) return false;
  doc.setFCurve(next);
  return true;
}
