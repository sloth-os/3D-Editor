import {
  editKeys,
  evaluateFCurve,
  keyframeHandle,
  sortedKeyframes,
  type AnimChannel,
  type ChannelGroup,
  type FCurve,
  type HandleSide,
  type KeyEdit,
  type Keyframe,
} from '@3d-editor/core';
import type { KeySelection } from '../../ui/time/dope-rows';
import type { FrameRange } from '../../ui/time/time-view';

/*
 * What the Graph Editor shows and changes, without a page: the scale of the values, places of keys and
 * handles, and the edits a gesture stands for. The edits are those of anim.keyframes_edit, and a curve in
 * a preview is made by the function that operator uses: what is shown is what is stored.
 */

/** The part of the values that shows: the value in the middle of the canvas, and pixels per unit. */
export interface ValueView {
  mid: number;
  ppv: number;
}

/** How a curve's values stand on the scale: `value * scale + offset`. */
export interface Norm {
  scale: number;
  offset: number;
}

const PLAIN: Norm = { scale: 1, offset: 0 };

export interface GraphCurve {
  channel: AnimChannel;
  fc: Readonly<FCurve>;
  color: string;
  norm: Norm;
  locked: boolean;
}

const VECTORS: Record<string, readonly string[]> = {
  location: ['#ff5d5d', '#86d64a', '#4f9bff'],
  rotation_euler: ['#ff9a80', '#c6e36b', '#7cc6ff'],
  scale: ['#d8608f', '#5fb589', '#8d7bea'],
};
const OTHERS = ['#e8c34a', '#4fd0c0', '#d68bf0', '#f0934d', '#9fb4c9', '#e87fa5', '#a8d45f'];

/** The colour of a channel: red, green and blue for x, y and z, others by their place in the list. */
export function channelColor(c: Pick<AnimChannel, 'path' | 'index'>, place: number): string {
  const last = /([a-z_]+)$/.exec(c.path)?.[1] ?? '';
  return VECTORS[last]?.[c.index] ?? OTHERS[place % OTHERS.length];
}

/** Whether a channel is an angle, shown in degrees. */
export const isAngle = (path: string): boolean => /(^|\.)rotation(_euler)?$|angle|_yaw$|_pitch$/.test(path);

// ---------------------------------------------------------------- which channels

/** Channels up to this many all show at once; of more those of bones wait until they are asked for. */
const MANY = 14;

const count = (groups: readonly ChannelGroup[]): number =>
  groups.reduce((n, g) => n + g.channels.length + count(g.groups), 0);

/** The groups with the bones named only (null: all), empty ones left out. */
export function ofBones(groups: readonly ChannelGroup[], bones: ReadonlySet<string> | null): ChannelGroup[] {
  if (!bones) return [...groups];
  return groups.flatMap((g) => {
    if (g.kind === 'bone') return bones.has(g.label) ? [g] : [];
    const inner = ofBones(g.groups, bones);
    return inner.length ? [{ ...g, channels: [], groups: inner }] : [];
  });
}

/**
 * Which channels show. What a person switched counts (`by`: ids of groups, keys of channels), the nearest
 * first; else all of a few, and of many those that belong to no bone.
 */
export function shownChannels(
  groups: readonly ChannelGroup[],
  by: ReadonlyMap<string, boolean>,
): Set<string> {
  const few = count(groups) <= MANY;
  const out = new Set<string>();
  const walk = (list: readonly ChannelGroup[], above: boolean | undefined) => {
    for (const g of list) {
      const own = by.get(g.id) ?? above;
      for (const c of g.channels)
        if (c.curve && (by.get(c.key) ?? own ?? (few || g.kind !== 'bone'))) out.add(c.key);
      walk(g.groups, own);
    }
  };
  walk(groups, undefined);
  return out;
}

/** Channels under a lock of their own or of a group. */
export function lockedChannels(
  groups: readonly ChannelGroup[],
  by: ReadonlyMap<string, boolean>,
): Set<string> {
  const out = new Set<string>();
  const walk = (list: readonly ChannelGroup[], above: boolean) => {
    for (const g of list) {
      const own = by.get(g.id) ?? above;
      for (const c of g.channels) if (by.get(c.key) ?? own) out.add(c.key);
      walk(g.groups, own);
    }
  };
  walk(groups, false);
  return out;
}

// ---------------------------------------------------------------- the scale

/** The lowest and highest value of a curve over a range of frames: at its keys, their handles and between. */
export function valueRange(fc: Readonly<FCurve>, range?: FrameRange): { lo: number; hi: number } | null {
  const keys = sortedKeyframes(fc as FCurve);
  if (!keys.length) return null;
  const from = range?.start ?? keys[0].frame;
  const to = range?.end ?? keys[keys.length - 1].frame;
  let lo = Infinity;
  let hi = -Infinity;
  const add = (v: number | undefined) => {
    if (v === undefined || !Number.isFinite(v)) return;
    lo = Math.min(lo, v);
    hi = Math.max(hi, v);
  };
  for (const k of keys) if (k.frame >= from && k.frame <= to) add(k.value);
  const n = Math.min(400, Math.max(1, Math.ceil(to - from)));
  for (let i = 0; i <= n; i++) add(evaluateFCurve(fc as FCurve, from + ((to - from) * i) / n, keys));
  return lo <= hi ? { lo, hi } : null;
}

/** The scale that puts a curve between −1 and 1. */
export function normOf(fc: Readonly<FCurve>): Norm {
  const r = valueRange(fc);
  if (!r) return PLAIN;
  const half = (r.hi - r.lo) / 2;
  const scale = half > 1e-9 ? 1 / half : 1;
  return { scale, offset: -((r.hi + r.lo) / 2) * scale };
}

export const toScale = (n: Norm, value: number): number => value * n.scale + n.offset;
export const fromScale = (n: Norm, v: number): number => (v - n.offset) / n.scale;

/** The view that shows curves whole, with a margin; `least`: units it shows at least. */
export function fitValues(
  curves: readonly GraphCurve[],
  height: number,
  range?: FrameRange,
  least = 1e-3,
): ValueView {
  let lo = Infinity;
  let hi = -Infinity;
  for (const c of curves) {
    const r = valueRange(c.fc, range);
    if (!r) continue;
    lo = Math.min(lo, toScale(c.norm, r.lo));
    hi = Math.max(hi, toScale(c.norm, r.hi));
  }
  if (!(lo <= hi)) return { mid: 0, ppv: Math.max(1, height) / 2.4 };
  // a curve that holds one value lies in the middle of a scale of its own size
  const span = Math.max(hi - lo, least, Math.abs(hi) < 1e-9 || hi - lo > 1e-6 ? 0 : Math.abs(hi) * 0.5);
  return { mid: (lo + hi) / 2, ppv: (Math.max(40, height) * 0.8) / span };
}

/** Values to rule lines at, some 44 pixels apart: 1, 2 or 5 times a power of ten (15, 45, 90 for angles). */
export function valueTicks(
  view: ValueView,
  height: number,
  degrees: boolean,
): { value: number; label: string }[] {
  const k = degrees ? 180 / Math.PI : 1;
  const least = (44 / view.ppv) * k;
  const base = 10 ** Math.floor(Math.log10(least));
  const steps =
    degrees && least > 5 ? [15, 30, 45, 90, 180, 360, 720, 1440] : [1, 2, 5, 10].map((x) => x * base);
  const step =
    steps.find((x) => x >= least) ?? steps[steps.length - 1] * Math.ceil(least / steps[steps.length - 1]);
  const lo = (view.mid - height / 2 / view.ppv) * k;
  const hi = (view.mid + height / 2 / view.ppv) * k;
  const digits = Math.max(0, -Math.floor(Math.log10(step) + 1e-9));
  const out: { value: number; label: string }[] = [];
  for (let i = Math.ceil(lo / step); i * step <= hi && out.length < 100; i++) {
    const v = i * step;
    out.push({ value: v / k, label: `${(v || 0).toFixed(Math.min(6, digits))}${degrees ? '°' : ''}` });
  }
  return out;
}

// ---------------------------------------------------------------- handles

/** Whether the handle of a key on a side bends the curve: the stretch there is a Bezier one. */
export const bends = (keys: readonly Keyframe[], i: number, side: HandleSide): boolean =>
  side === 'right'
    ? i < keys.length - 1 && keys[i].interpolation === 'BEZIER'
    : i > 0 && keys[i - 1].interpolation === 'BEZIER';

/** Frames a handle keeps from its key at least, so that it always has a direction. */
const SHORTEST = 0.05;

/**
 * The edit for a handle dragged to `at` ([frames, value] from its key). An automatic handle becomes an
 * aligned one: the other side follows its direction and keeps its length. `free` parts them.
 */
export function handleEdit(
  fc: Readonly<FCurve>,
  frame: number,
  side: HandleSide,
  at: readonly [number, number],
  free = false,
): KeyEdit | null {
  const keys = sortedKeyframes(fc as FCurve);
  const i = keys.findIndex((k) => k.frame === frame);
  if (i < 0) return null;
  const k = keys[i];
  const own: [number, number] = [
    side === 'right' ? Math.max(SHORTEST, at[0]) : Math.min(-SHORTEST, at[0]),
    at[1],
  ];
  const apart = free || (k.handle_left_type === 'FREE' && k.handle_right_type === 'FREE');
  const other: HandleSide = side === 'right' ? 'left' : 'right';
  const there = keyframeHandle(keys, i, other);
  const follow: [number, number] = apart ? there : [there[0], (own[1] / own[0]) * there[0]];
  const type = apart ? 'FREE' : 'ALIGNED';
  const [left, right] = side === 'left' ? [own, follow] : [follow, own];
  return {
    curve: '',
    frame,
    handle_left: [Math.min(0, left[0]), left[1]],
    handle_right: [Math.max(0, right[0]), right[1]],
    handle_left_type: type,
    handle_right_type: type,
  };
}

// ---------------------------------------------------------------- moving and scaling keys

export interface KeyChange {
  /** Frames, and units of the scale (not of the curve). */
  delta?: readonly [number, number];
  /** Factors in time and value about a pivot, given on the scale. */
  scale?: readonly [number, number];
  pivot?: readonly [number, number];
  /** Leaves frames between the whole ones as they come. */
  between?: boolean;
}

const near = (f: number) => Math.round(f * 100) / 100;

/** The edits that move or scale the chosen keys of the curves. */
export function changeEdits(
  curves: readonly GraphCurve[],
  sel: KeySelection,
  { delta = [0, 0], scale = [1, 1], pivot = [0, 0], between = false }: KeyChange,
): KeyEdit[] {
  const out: KeyEdit[] = [];
  for (const { fc, channel, norm, locked } of curves) {
    const chosen = sel.get(channel.key);
    if (!chosen || locked) continue;
    const place = (f: number) => pivot[0] + (f - pivot[0]) * scale[0] + delta[0];
    const keys = fc.keyframes.filter((k) => chosen.has(k.frame));
    // whole frames, unless two keys would share one
    const whole = keys.map((k) => Math.round(place(k.frame)));
    const exact = between || new Set(whole).size < whole.length || (scale[0] === 1 && delta[0] === 0);
    keys.forEach((k, i) => {
      const v = pivot[1] + (toScale(norm, k.value) - pivot[1]) * scale[1] + delta[1];
      const own = (h: readonly [number, number]): [number, number] => [h[0] * scale[0], h[1] * scale[1]];
      const kept = scale[0] !== 1 || scale[1] !== 1;
      const e: KeyEdit = { curve: channel.key, frame: k.frame };
      const frame = exact ? near(place(k.frame)) : whole[i];
      if (frame !== k.frame && delta[0] + Math.abs(scale[0] - 1) !== 0) e.to_frame = frame;
      if (delta[1] !== 0 || scale[1] !== 1) e.value = fromScale(norm, v);
      if (kept && k.handle_left && placed(k.handle_left_type)) {
        e.handle_left = own(k.handle_left);
        e.handle_left_type = k.handle_left_type;
      }
      if (kept && k.handle_right && placed(k.handle_right_type)) {
        e.handle_right = own(k.handle_right);
        e.handle_right_type = k.handle_right_type;
      }
      if (Object.keys(e).length > 2) out.push(e);
    });
  }
  return out;
}

const placed = (t: Keyframe['handle_left_type']) => t === 'FREE' || t === 'ALIGNED';

/** The curves with edits applied, by key: what a preview shows, and what the operator stores. */
export function editedCurves(
  curves: readonly { channel: AnimChannel; fc: Readonly<FCurve> }[],
  edits: readonly KeyEdit[],
): Map<string, FCurve> {
  const by = new Map<string, KeyEdit[]>();
  for (const e of edits) by.set(e.curve, [...(by.get(e.curve) ?? []), e]);
  const out = new Map<string, FCurve>();
  for (const { channel, fc } of curves) {
    const own = by.get(channel.key);
    if (own)
      out.set(channel.key, {
        ...(fc as FCurve),
        keyframes: editKeys(fc.keyframes as Keyframe[], own, fc.path, channel.label).keys,
      });
  }
  return out;
}

/** Where edited keys stand afterwards, chosen as before. */
export function editedSelection(sel: KeySelection, edits: readonly KeyEdit[]): KeySelection {
  const moved = new Map(edits.map((e) => [`${e.curve}@${e.frame}`, e.to_frame ?? e.frame]));
  return new Map(
    [...sel].map(([key, frames]) => [key, new Set([...frames].map((f) => moved.get(`${key}@${f}`) ?? f))]),
  );
}

// ---------------------------------------------------------------- finding

export interface KeyAt {
  curve: GraphCurve;
  key: Keyframe;
}

/** The box round the chosen keys on the scale; null when they are fewer than two places. */
export function boxOf(
  curves: readonly GraphCurve[],
  sel: KeySelection,
): { f0: number; f1: number; v0: number; v1: number; keys: number } | null {
  let [f0, f1, v0, v1, keys] = [Infinity, -Infinity, Infinity, -Infinity, 0];
  for (const { fc, channel, norm } of curves)
    for (const k of fc.keyframes) {
      if (!sel.get(channel.key)?.has(k.frame)) continue;
      const v = toScale(norm, k.value);
      f0 = Math.min(f0, k.frame);
      f1 = Math.max(f1, k.frame);
      v0 = Math.min(v0, v);
      v1 = Math.max(v1, v);
      keys++;
    }
  return keys ? { f0, f1, v0, v1, keys } : null;
}

/** Points of a curve to draw between two frames: as many as pixels need, steps kept sharp. */
export function samplesOf(
  fc: Readonly<FCurve>,
  from: number,
  to: number,
  ppf: number,
): { frame: number; value: number }[] {
  const keys = sortedKeyframes(fc as FCurve);
  const step = Math.max(2 / ppf, (to - from) / 4000);
  const at: number[] = [];
  for (let f = from; f < to; f += step) at.push(f);
  at.push(to);
  for (const k of keys)
    if (k.frame > from && k.frame < to) {
      at.push(k.frame);
      // the end of a held stretch, just before the next key
      at.push(k.frame - 1e-4);
    }
  at.sort((a, b) => a - b);
  const out: { frame: number; value: number }[] = [];
  for (const frame of at) {
    const value = evaluateFCurve(fc as FCurve, frame, keys);
    if (value !== undefined) out.push({ frame, value });
  }
  return out;
}
