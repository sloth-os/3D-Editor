import type { Vec3 } from '../../math/types';
import type { FCurve, Interpolation, Keyframe, ObjectData, PoseBone } from '../../doc/types';
import { fcurveKey, type SceneDoc } from '../../doc/scene-doc';
import { createFCurve, keyframeHandle } from '../../anim/fcurve';
import { settleHandles, withKeysAt } from '../../anim/keys';
import { poseBonePath } from '../../armature/edit';
import { FrameState } from '../../eval/frame-state';

/*
 * Keyframe writing for the actor animations: keys are collected per channel and each F-curve is
 * rewritten once (an F-curve's keyframes are one last-writer-wins value in the document), with
 * the keys of a frame range cleared first so a new pose or move replaces what was there.
 */

const SAME_FRAME = 1e-3;

interface Channel {
  target: string;
  path: string;
  index: number;
  keys: Keyframe[];
  clear: [number, number][];
}

/** Collects keys of object channels (object F-curves) and writes them in one go. */
export class KeyWriter {
  private readonly channels = new Map<string, Channel>();

  private channel(target: string, path: string, index: number): Channel {
    const k = `${target}\u0000${path}\u0000${index}`;
    let c = this.channels.get(k);
    if (!c) this.channels.set(k, (c = { target, path, index, keys: [], clear: [] }));
    return c;
  }

  /** Adds (or replaces, at the same frame) a key of `target`'s channel `path[index]`. */
  key(
    target: string,
    path: string,
    index: number,
    frame: number,
    value: number,
    interp: Interpolation = 'BEZIER',
  ): void {
    if (!Number.isFinite(frame) || !Number.isFinite(value)) return;
    const c = this.channel(target, path, index);
    const i = c.keys.findIndex((k) => Math.abs(k.frame - frame) <= SAME_FRAME);
    const key: Keyframe = { frame, value, interpolation: interp };
    if (i >= 0) c.keys[i] = key;
    else c.keys.push(key);
  }

  /** Keys the three channels of a vector property. */
  key3(
    target: string,
    path: string,
    frame: number,
    value: Readonly<Vec3>,
    interp: Interpolation = 'BEZIER',
  ): void {
    for (let i = 0; i < 3; i++) this.key(target, path, i, frame, value[i], interp);
  }

  /** Removes the existing keys of the channel with a frame in (from, to] when written. */
  clear(target: string, path: string, index: number, from: number, to: number): void {
    this.channel(target, path, index).clear.push([from, to]);
  }

  clear3(target: string, path: string, from: number, to: number): void {
    for (let i = 0; i < 3; i++) this.clear(target, path, i, from, to);
  }

  /** Removes the existing key of the channel at `frame` (within SAME_FRAME) when written. */
  drop(target: string, path: string, index: number, frame: number): void {
    this.clear(target, path, index, frame - 2 * SAME_FRAME, frame);
  }

  /** Number of keys collected. */
  get size(): number {
    let n = 0;
    for (const c of this.channels.values()) n += c.keys.length;
    return n;
  }

  /** Whether a key or clear of the channel has been collected. */
  has(target: string, path: string, index: number): boolean {
    return this.channels.has(`${target}\u0000${path}\u0000${index}`);
  }

  /**
   * The F-curve the channel will have once written (its kept keys and the collected ones, in frame
   * order; CONSTANT extrapolation), to evaluate before committing; null when nothing was collected
   * for it or it will have no keys.
   */
  curve(doc: SceneDoc, target: string, path: string, index: number): FCurve | null {
    const c = this.channels.get(`${target}\u0000${path}\u0000${index}`);
    if (!c) return null;
    const fc = this.written(doc, c).fc;
    return fc.keyframes.length ? fc : null;
  }

  private written(doc: SceneDoc, c: Channel): { fc: FCurve; old: FCurve | null } {
    const base = { target_type: 'object' as const, target_id: c.target, path: c.path, index: c.index };
    const old = doc.getFCurve(fcurveKey(base));
    const fc: FCurve = old ?? createFCurve(base);
    const kept = fc.keyframes.filter(
      (k) =>
        !c.clear.some(([a, b]) => k.frame > a + SAME_FRAME && k.frame <= b + SAME_FRAME) &&
        !c.keys.some((n) => Math.abs(n.frame - k.frame) <= SAME_FRAME),
    );
    const keys = [...kept, ...c.keys].sort((a, b) => a.frame - b.frame);
    const held = holdBeforeCuts(fc.keyframes, keys, new Set(c.keys));
    return { fc: { ...fc, keyframes: held, extrapolation: 'CONSTANT' }, old };
  }

  /** Writes every channel (CONSTANT extrapolation); a channel left without keys loses its F-curve. */
  commit(doc: SceneDoc): void {
    for (const c of this.channels.values()) {
      const { fc, old } = this.written(doc, c);
      if (!fc.keyframes.length) {
        if (old) doc.removeFCurve(fcurveKey(fc));
        continue;
      }
      doc.setFCurve(fc);
    }
  }
}

/**
 * `keys` with the last of the `added` ones held where the channel jumped to an old key: a walk keyed after
 * the cut to the next scene ends where it ends, it does not drift towards the place it is cut to.
 */
function holdBeforeCuts(
  old: readonly Keyframe[],
  keys: Keyframe[],
  added: ReadonlySet<Keyframe>,
): Keyframe[] {
  const was = [...old].sort((a, b) => a.frame - b.frame);
  for (let i = 0; i + 1 < keys.length; i++) {
    const next = keys[i + 1];
    if (!added.has(keys[i]) || added.has(next)) continue;
    const before = was.filter((k) => k.frame < next.frame - SAME_FRAME).pop() ?? next;
    if (before.interpolation === 'CONSTANT') keys = heldAt(keys, i);
  }
  return keys;
}

/** `keys` with key `i` held up to the next one, and led to as if none came after it. */
function heldAt(keys: Keyframe[], i: number, was: Keyframe[] = keys.slice(0, i + 1)): Keyframe[] {
  const left = keyframeHandle(was, i, 'left');
  const out = keys.map((k, j) => (j === i ? { ...k, interpolation: 'CONSTANT' as const } : k));
  return settleHandles(out, [i], () => ({ left }));
}

/** The keys of an object channel, sorted by frame ([] when it has none). */
export function channelKeys(doc: SceneDoc, target: string, path: string, index: number): Keyframe[] {
  const fc = doc.getFCurve(fcurveKey({ target_type: 'object', target_id: target, path, index }));
  return fc ? [...fc.keyframes].sort((a, b) => a.frame - b.frame) : [];
}

/** The first key after `frame` of an object channel (null when none). */
export function nextKey(
  doc: SceneDoc,
  target: string,
  path: string,
  index: number,
  frame: number,
): Keyframe | null {
  const fc = doc.getFCurve(fcurveKey({ target_type: 'object', target_id: target, path, index }));
  if (!fc) return null;
  let best: Keyframe | null = null;
  for (const k of fc.keyframes) if (k.frame > frame + SAME_FRAME && (!best || k.frame < best.frame)) best = k;
  return best;
}

/** The actor object as animated at `frame` (location, rotation and pose channels). */
export function animatedObject(doc: SceneDoc, id: string, frame: number): ObjectData | null {
  return new FrameState(doc, frame).get<ObjectData>('object', id);
}

/** Animated pose bones of an armature object at `frame`. */
export function animatedPose(doc: SceneDoc, id: string, frame: number): Record<string, PoseBone> {
  return animatedObject(doc, id, frame)?.pose?.bones ?? {};
}

/** Path of a pose bone channel ("pose.bones[\"hips\"].rotation_euler"). */
export const bonePath = (bone: string, channel: 'rotation_euler' | 'location'): string =>
  poseBonePath(bone, channel);

const ALIKE = 1e-6;

/**
 * Keys a channel for a cut to another scene: `value` from `frame` on until its next key, and everything before
 * `frame` as it was, whatever is animated there later (KeyWriter holds the last key before a cut). `stored` is
 * what the channel is without keys. False: it has none and is `value` already, so nothing was keyed.
 */
export function cutChannel(
  doc: SceneDoc,
  target: string,
  path: string,
  index: number,
  o: { frame: number; value: number; stored: number },
): boolean {
  const base = { target_type: 'object' as const, target_id: target, path, index };
  const fc: FCurve = doc.getFCurve(fcurveKey(base)) ?? createFCurve(base);
  const keys = [...fc.keyframes].sort((a, b) => a.frame - b.frame);
  if (!keys.length && Math.abs(o.value - o.stored) < ALIKE) return false;
  const cut: Keyframe = { frame: o.frame, value: o.value, interpolation: 'CONSTANT' };
  const later = keys.findIndex((k) => k.frame > o.frame + SAME_FRAME);
  const after = later < 0 ? [] : keys.slice(later);
  const upTo = (list: Keyframe[]) => list.filter((k) => k.frame < o.frame - SAME_FRAME);
  // on its way over the cut it goes on as far as the last frame before it
  const way = upTo(keys).pop();
  const all =
    way && way.interpolation !== 'CONSTANT' && after.length ? withKeysAt(keys, [o.frame - 1]) : keys;
  const before = upTo(all);
  let out = [...before, cut, ...after];
  if (before.length) out = heldAt(out, before.length - 1, all);
  else if (doc.getScene().frame_start < o.frame)
    // what it was until now is held from the beginning, so that a walk of an earlier scene comes after it
    out.unshift({
      frame: doc.getScene().frame_start,
      value: keys[0]?.value ?? o.stored,
      interpolation: 'CONSTANT',
    });
  if (after.length) {
    const right = keyframeHandle(keys, later, 'right');
    out = settleHandles(out, [out.length - after.length], () => ({ right }));
  }
  doc.setFCurve({ ...fc, keyframes: out, extrapolation: 'CONSTANT' });
  return true;
}

/** Takes the key of a cut out of a channel; one that then only holds what it is without keys has none. */
export function uncutChannel(
  doc: SceneDoc,
  target: string,
  path: string,
  index: number,
  o: { frame: number; stored: number },
): boolean {
  const key = fcurveKey({ target_type: 'object', target_id: target, path, index });
  const fc = doc.getFCurve(key);
  const left = fc?.keyframes.filter((k) => Math.abs(k.frame - o.frame) > SAME_FRAME);
  if (!fc || !left || left.length === fc.keyframes.length) return false;
  if (left.every((k) => k.interpolation === 'CONSTANT' && Math.abs(k.value - o.stored) < ALIKE))
    doc.removeFCurve(key);
  else doc.setFCurve({ ...fc, keyframes: left });
  return true;
}
