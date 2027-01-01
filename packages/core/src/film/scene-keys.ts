import { createFCurve } from '../anim/fcurve';
import { curveValue, cutCurve } from '../anim/keys';
import { readChannel } from '../anim/properties';
import { clearFace, LOOK_POINT_PROP } from '../character/face-actions';
import { clearPins, pinsOf } from '../clips/pins';
import { faceCurveKeys, faceEvents } from '../character/face-curves';
import { fcurveKey, type SceneDoc } from '../doc/scene-doc';
import type { ConstraintData, FCurve, FModifierData, Keyframe, ObjectData } from '../doc/types';
import { getShots } from '../desk/shots';
import { ContentHash } from '../util/content-hash';
import { sceneFrames } from './staging';

/*
 * The keys of one scene among those of a film. All scenes lie one after the other in one timeline, so what somebody
 * does in one of them has to begin and end with it: whatever writes keys into a scene (walks clear the keys after
 * them, clips blend with those before) leaves the others as they were.
 */

/** The frames of a scene; `first`/`last`: nothing of the film comes before or after them. */
export interface SceneSpan {
  from: number;
  to: number;
  /** The first and the last of them that can be seen: those of its shots, and half a second more at both ends. */
  seen: [number, number];
  first: boolean;
  last: boolean;
  /** Who comes in later than the scene begins, by their places in it: the frame they are shown from. */
  comes: ReadonlyMap<string, number>;
}

/** Seconds beyond its shots in which a scene's people still move: it may come and go by a dissolve, or be held. */
const AFTER_S = 0.5;

/** The frames a script scene has for itself: from the cut to it up to the cut to the next; null without shots. */
export function sceneSpan(doc: SceneDoc, number: string): SceneSpan | null {
  const own = sceneFrames(doc, number);
  if (!own) return null;
  const others = getShots(doc).filter((s) => s.enabled && doc.getShotFilm(s.id).scene !== number);
  const first = !others.some((s) => s.frame_end < own.start);
  const fps = doc.getScene().fps || 24;
  const places = doc.getFilm().scenes[number]?.staging?.places ?? [];
  const comes = new Map(
    places.flatMap((p) =>
      p.from > 0 ? [[p.actor, own.start + Math.max(1, Math.round(p.from * fps))] as const] : [],
    ),
  );
  const more = Math.round(AFTER_S * fps);
  const seen = (to: number): [number, number] => [
    Math.max(own.frame, own.rolls - more),
    Math.min(to, own.end + more),
  ];
  const next = others.filter((s) => s.frame_start > own.end).sort((a, b) => a.frame_start - b.frame_start)[0];
  if (!next) {
    const to = own.end + more;
    return { from: own.frame, to, seen: seen(to), first, last: true, comes };
  }
  const { scene } = doc.getShotFilm(next.id);
  const cut = scene ? sceneFrames(doc, scene)!.frame : 0;
  const to = Math.max(own.end, cut > own.end ? cut - 1 : next.frame_start - next.pre_roll - 1);
  return { from: own.frame, to, seen: seen(to), first, last: false, comes };
}

/** Whether anything about an object changes between two frames: its place, its light, its colours, or what hangs from it. */
export function changesIn(doc: SceneDoc, id: string, from: number, to: number): boolean {
  const o = doc.getObject(id);
  if (!o) return false;
  const own = [id, ...(o.data ? [o.data] : []), ...o.material_slots.flatMap((m) => m ?? [])];
  const changes = own.some((x) =>
    doc.listFCurves(x).some((c) => {
      if (c.modifiers?.some((m) => !m.mute)) return true;
      const at = c.keyframes.flatMap((k) => (k.frame > from && k.frame < to ? [k.frame] : []));
      const values = [from, ...at, to].map((f) => curveValue(c, f) ?? 0);
      return values.some((v) => Math.abs(v - values[0]) > 1e-4);
    }),
  );
  return changes || doc.childrenOf(id).some((c) => changesIn(doc, c.id, from, to));
}

/** What a scene's action moves: places, bones, and how much looks and hands hold. */
const ACTED =
  /^(?:location|rotation_euler|scale|pose\.bones\[.+\]\.(?:location|rotation_euler)|(?:pose\.bones\[.+\]\.)?constraints\[.+\]\.influence)$/;
/** How much somebody is tied to what they are aboard of: aboard.ts tells, by where they go. */
const TIED = /^constraints\["Aboard /;
/** So long before a scene looks and holds may come up that it begins with (s). */
const AHEAD_S = 3;
/** Farther apart than this two values differ. */
const ALIKE = 1e-6;
const NEAR = 1e-3;
/** How often in a second, and how finely, curves are looked at to tell whether somebody changed them. */
const LOOKS_PER_S = 8;
const MARKS = 1e4;

type Base = Pick<FCurve, 'target_type' | 'target_id' | 'path' | 'index'>;

/** The curves of what an object does; those of a face are made from its events, which are kept by themselves. */
function actedCurves(doc: SceneDoc, id: string): FCurve[] {
  const face = faceCurveKeys(doc, id);
  return doc
    .listFCurves(id)
    .filter((c) => c.target_type === 'object' && ACTED.test(c.path) && !TIED.test(c.path))
    .filter((c) => !face.has(fcurveKey(c)));
}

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
  const before = keys[keys.length - 2];
  const { easing: _e, ...rest } = last;
  // it comes to rest there, whichever way the next part goes on: a handle of its own accord would lean towards it
  const flat: Partial<Keyframe> =
    before?.interpolation === 'BEZIER' &&
    before.value !== last.value &&
    /^AUTO/.test(last.handle_left_type ?? 'AUTO_CLAMPED')
      ? { handle_left_type: 'FREE', handle_left: [(before.frame - last.frame) / 3, 0] }
      : {};
  return [...keys.slice(0, -1), { ...rest, ...flat, interpolation: 'CONSTANT' }];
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

const isInfluence = (path: string): boolean => path.endsWith('.influence');

/** Writes a curve that is `now` in the scene and `was` before and after it. */
function splice(doc: SceneDoc, base: Base, was: FCurve | null, now: Keyframe[], s: SceneSpan): void {
  // a look or a hold that is of this scene has none elsewhere
  const stored = !was && isInfluence(base.path) ? 0 : storedAt(doc, base);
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
 * Takes what objects do outside a scene away while its keys are written, so that nothing blends into other
 * scenes; the function it gives puts that back round what the scene has by then.
 */
export function workInScene(doc: SceneDoc, ids: readonly string[], span: SceneSpan): () => void {
  const all = () =>
    new Map(
      ids
        .flatMap((id) => actedCurves(doc, id))
        .filter((c) => c.extrapolation !== 'CYCLIC')
        .map((c) => [fcurveKey(c), c]),
    );
  const before = all();
  const ahead = Math.round(AHEAD_S * (doc.getScene().fps || 24));
  for (const c of before.values()) {
    if (!c.keyframes.length) continue;
    // without a key at the scene's end that only says again what holds: it would outlast what is written
    const keys = plain(part(c, span.from, span.to, 0));
    // a look that is there when the picture begins comes up before it: nothing may hold it down then
    const still = isInfluence(c.path) && keys.every((k) => Math.abs(k.value - keys[0].value) <= ALIKE);
    const keyframes = still ? [hold(span.from - ahead, keys[0].value)] : keys;
    doc.setFCurve({ ...c, keyframes, extrapolation: 'CONSTANT' });
  }
  const empty = all();
  return () => {
    const after = all();
    for (const key of new Set([...before.keys(), ...after.keys()])) {
      const [was, now] = [before.get(key) ?? null, after.get(key) ?? null];
      const base = (now ?? was)!;
      const left = empty.get(key);
      const mods = (c: FCurve) => JSON.stringify(c.modifiers ?? []);
      if (was && now && left && sameKeys(left.keyframes, now.keyframes) && mods(was) === mods(now))
        doc.setFCurve(was);
      else splice(doc, base, was, part(now, span.from, span.to, storedAt(doc, base)), span);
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
      !isInfluence(c.path)
    )
      continue;
    const value = isInfluence(c.path) ? 0 : part(c, span.from, span.to, 0)[0].value;
    splice(doc, c, c, [hold(span.from, value)], span);
  }
  clearPins(doc, id, span.from, span.to);
  if (faceEvents(doc.getObject(id)).some((e) => e.frame >= span.from && e.frame <= span.to))
    clearFace(doc, id, { from: span.from, to: span.to });
}

/**
 * What somebody does after the first frame of a scene: a mark of it, null when it is nothing. By where the curves
 * go, not by their keys: writing the scene after this one puts keys at its end that change nothing.
 */
export function doneInSpan(doc: SceneDoc, id: string, span: SceneSpan): string | null {
  const h = new ContentHash();
  let some = false;
  const step = Math.max(1, Math.round((doc.getScene().fps || 24) / LOOKS_PER_S));
  const curves = actedCurves(doc, id).sort((a, b) => (fcurveKey(a) < fcurveKey(b) ? -1 : 1));
  for (const c of curves) {
    const later = c.keyframes.filter((k) => k.frame > span.from + NEAR && k.frame <= span.to + NEAR);
    if (!later.length) continue;
    // that they come in is of their place in the scene
    if (c.path === 'scale' && later.every((k) => Math.abs(k.frame - (span.comes.get(id) ?? NaN)) < NEAR))
      continue;
    // without its modifiers: a sway goes by the frame, and the scene may lie elsewhere by then
    const { keyframes } = c;
    const values: number[] = [];
    for (let f = span.from; f <= span.to; f += step)
      values.push(Math.round((curveValue({ keyframes }, f) ?? 0) * MARKS) / MARKS);
    if (values.every((v) => Math.abs(v - values[0]) <= 1 / MARKS)) continue;
    some = true;
    h.value(c.path).value(c.index).value(values);
  }
  for (const e of faceEvents(doc.getObject(id))) {
    if (e.frame < span.from || e.frame > span.to) continue;
    some = true;
    h.value({ ...e, frame: e.frame - span.from });
  }
  for (const { id: _id, from, until, ...p } of pinsOf(doc.getObject(id))) {
    if (until <= span.from || from > span.to) continue;
    some = true;
    h.value({ ...p, from: from - span.from, until: until - span.from });
  }
  return some ? h.digest() : null;
}

/** The constraints of looks and holds, whose keyed influence says when they count. */
const LENT = /^(?:Look|Gaze|Hold) (?!Limit$)/;

/** Takes the looks and holds off an object that no scene uses any more, and the points nobody looks at. */
export function dropUnused(doc: SceneDoc, id: string): void {
  const o = doc.getObject(id);
  if (!o) return;
  const unused = (c: ConstraintData, path: string): boolean => {
    if (!LENT.test(c.name) || c.influence !== 0) return false;
    const key = fcurveKey({ target_type: 'object', target_id: id, path, index: 0 });
    const curve = doc.getFCurve(key);
    if (curve?.keyframes.some((k) => Math.abs(k.value) > ALIKE)) return false;
    if (curve) doc.removeFCurve(key);
    return true;
  };
  const at = (bone: string, name: string): string =>
    `${bone && `pose.bones[${JSON.stringify(bone)}].`}constraints[${JSON.stringify(name)}].influence`;
  const constraints = o.constraints.filter((c) => !unused(c, at('', c.name)));
  const change: Partial<ObjectData> = constraints.length < o.constraints.length ? { constraints } : {};
  const bones = { ...o.pose.bones };
  let fewer = false;
  for (const [bone, pb] of Object.entries(bones)) {
    const list = pb.constraints?.filter((c) => !unused(c, at(bone, c.name)));
    if (!list || list.length === pb.constraints!.length) continue;
    bones[bone] = { ...pb, constraints: list };
    fewer = true;
  }
  if (fewer) change.pose = { ...o.pose, bones };
  if (Object.keys(change).length) doc.updateObject(id, change);
  const seen = new Set(Object.values(bones).flatMap((pb) => (pb.constraints ?? []).map((c) => c.target)));
  for (const p of doc.listObjects())
    if (p.custom_props?.[LOOK_POINT_PROP] === id && !seen.has(p.id)) doc.removeObject(p.id);
}
