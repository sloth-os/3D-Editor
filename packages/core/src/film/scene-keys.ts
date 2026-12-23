import { createFCurve } from '../anim/fcurve';
import { cutCurve } from '../anim/keys';
import { readChannel } from '../anim/properties';
import { clearFace } from '../character/face-actions';
import { faceEvents } from '../character/face-curves';
import { fcurveKey, type SceneDoc } from '../doc/scene-doc';
import type { FCurve, FModifierData, Keyframe } from '../doc/types';
import { ContentHash } from '../util/content-hash';

/*
 * The keys of one scene among those of a film. All scenes lie one after the other in one timeline, so what somebody
 * does in one of them has to begin and end with it: whatever writes keys into a scene (walks clear the keys after
 * them, clips blend with those before) leaves the others as they were.
 */

/** The frames of a scene; `first`/`last`: nothing of the film comes before or after them. */
export interface SceneSpan {
  from: number;
  to: number;
  first: boolean;
  last: boolean;
}

/** What a scene's action moves: places, bones, and how much looks and hands hold. */
const ACTED =
  /^(?:location|rotation_euler|scale|pose\.bones\[.+\]\.(?:location|rotation_euler)|(?:pose\.bones\[.+\]\.)?constraints\[.+\]\.influence)$/;
/** Farther apart than this two values differ. */
const ALIKE = 1e-6;
const NEAR = 1e-3;

type Base = Pick<FCurve, 'target_type' | 'target_id' | 'path' | 'index'>;

const actedCurves = (doc: SceneDoc, id: string): FCurve[] =>
  doc.listFCurves(id).filter((c) => c.target_type === 'object' && ACTED.test(c.path));

/** What a channel is without keys. */
function storedAt(doc: SceneDoc, c: Base): number {
  const o = doc.getObject(c.target_id);
  return (o && readChannel(o as unknown as Record<string, unknown>, c.path, c.index)) ?? 0;
}

const hold = (frame: number, value: number): Keyframe => ({ frame, value, interpolation: 'CONSTANT' });

/** The keys of a curve between two frames, with one at each end; without a curve: what the channel is. */
function part(c: FCurve | null, from: number, to: number, stored: number): Keyframe[] {
  const keys = c?.keyframes ?? [];
  if (!keys.length) return [hold(from, stored)];
  const cut = cutCurve(c!, from, to).keyframes;
  const inside = cut.filter((k) => k.frame >= from - NEAR && k.frame <= to + NEAR);
  if (inside.length) return inside;
  // before the first key or after the last one, where the curve stands still
  return [hold(from, cut[cut.length - 1].value)];
}

/** Has the last key of a part hold until the next part begins. */
function held(keys: Keyframe[]): Keyframe[] {
  const last = keys[keys.length - 1];
  const { easing: _e, ...rest } = last;
  return [...keys.slice(0, -1), { ...rest, interpolation: 'CONSTANT' }];
}

/** Takes out keys that say again what the one before them holds. */
function plain(keys: Keyframe[]): Keyframe[] {
  return keys.filter(
    (k, i) =>
      !i ||
      k.interpolation !== 'CONSTANT' ||
      keys[i - 1].interpolation !== 'CONSTANT' ||
      Math.abs(k.value - keys[i - 1].value) > ALIKE,
  );
}

/** Writes a curve that is `now` in the scene and `was` before and after it. */
function splice(doc: SceneDoc, base: Base, was: FCurve | null, now: Keyframe[], s: SceneSpan): void {
  const stored = storedAt(doc, base);
  const all: Keyframe[] = [];
  if (!s.first)
    all.push(
      ...held(part(was, Math.min(s.from - 1, was?.keyframes[0]?.frame ?? Infinity), s.from - 1, stored)),
    );
  all.push(...held(now));
  if (!s.last)
    all.push(...part(was, s.to + 1, Math.max(s.to + 1, was?.keyframes.at(-1)?.frame ?? 0), stored));
  const keyframes = plain(all);
  const have = doc.getFCurve(fcurveKey(base));
  const mods = have?.modifiers ?? was?.modifiers;
  if (
    !mods?.length &&
    keyframes.every((k) => k.interpolation === 'CONSTANT' && Math.abs(k.value - stored) < ALIKE)
  ) {
    if (have) doc.removeFCurve(fcurveKey(base));
    return;
  }
  doc.setFCurve({
    ...(have ?? was ?? createFCurve(base)),
    ...base,
    keyframes,
    extrapolation: 'CONSTANT',
    ...(mods?.length ? { modifiers: mods } : {}),
  });
}

const sameKeys = (a: readonly Keyframe[], b: readonly Keyframe[]): boolean =>
  a.length === b.length && a.every((k, i) => k.frame === b[i].frame && k.value === b[i].value);

/**
 * Remembers what objects do outside a scene; the function it gives puts that back once the scene's keys are
 * written.
 */
export function keepOutside(doc: SceneDoc, ids: readonly string[], span: SceneSpan): () => void {
  const before = new Map(ids.flatMap((id) => actedCurves(doc, id)).map((c) => [fcurveKey(c), c]));
  return () => {
    const after = new Map(ids.flatMap((id) => actedCurves(doc, id)).map((c) => [fcurveKey(c), c]));
    for (const key of new Set([...before.keys(), ...after.keys()])) {
      const [was, now] = [before.get(key) ?? null, after.get(key) ?? null];
      const base = (now ?? was)!;
      if (was?.extrapolation === 'CYCLIC' || (was && now && sameKeys(was.keyframes, now.keyframes))) continue;
      splice(doc, base, was, part(now, span.from, span.to, storedAt(doc, base)), span);
    }
  };
}

/** A sway of idling that lies within some frames. */
const swaysIn = (m: FModifierData, s: SceneSpan): boolean =>
  m.type === 'NOISE' &&
  m.params.use_restricted_range === true &&
  Number(m.params.frame_start) >= s.from - 1 &&
  Number(m.params.frame_end) <= s.to + 1;

/** Takes what somebody does in a scene out: they stay as its first frame has them, looking at nothing. */
export function clearSpan(doc: SceneDoc, id: string, span: SceneSpan): void {
  for (const c of actedCurves(doc, id)) {
    if (c.extrapolation === 'CYCLIC') continue;
    const sways = c.modifiers?.filter((m) => swaysIn(m, span)) ?? [];
    if (sways.length) doc.setFCurve({ ...c, modifiers: c.modifiers!.filter((m) => !sways.includes(m)) });
    if (
      !c.keyframes.some((k) => k.frame > span.from + NEAR && k.frame <= span.to + NEAR) &&
      !/influence$/.test(c.path)
    )
      continue;
    const value = /influence$/.test(c.path) ? 0 : part(c, span.from, span.to, 0)[0].value;
    splice(doc, c, c, [hold(span.from, value)], span);
  }
  if (faceEvents(doc.getObject(id)).some((e) => e.frame >= span.from && e.frame <= span.to))
    clearFace(doc, id, { from: span.from, to: span.to });
}

/** What somebody does after the first frame of a scene: a mark of it, null when it is nothing. */
export function doneInSpan(doc: SceneDoc, id: string, span: SceneSpan): string | null {
  const h = new ContentHash();
  let some = false;
  const curves = actedCurves(doc, id).sort((a, b) => (fcurveKey(a) < fcurveKey(b) ? -1 : 1));
  for (const c of curves) {
    const keys = c.keyframes.filter((k) => k.frame > span.from + NEAR && k.frame <= span.to + NEAR);
    if (!keys.length) continue;
    if (keys.some((k) => Math.abs(k.value - keys[0].value) > ALIKE)) some = true;
    h.value(c.path).value(c.index);
    for (const k of keys) h.value(k.frame - span.from).value(k.value);
  }
  for (const e of faceEvents(doc.getObject(id))) {
    if (e.frame < span.from || e.frame > span.to) continue;
    some = true;
    h.value({ ...e, frame: e.frame - span.from });
  }
  return some ? h.digest() : null;
}
