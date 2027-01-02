import type { SceneDoc } from '../doc/scene-doc';
import type {
  ActionChannel,
  ActionData,
  ArmatureData,
  FCurve,
  Keyframe,
  NlaTrackData,
  ObjectData,
} from '../doc/types';
import type { Vec3 } from '../math/types';
import { quatFromEuler, slerpQuat, eulerFromQuat } from '../math/quat';
import { poseBoneOfPath } from '../armature/edit';
import { fixedChannels } from '../armature/fixes';
import { pinnedChannels } from '../armature/pins';
import { ANIMATABLE, isAnimatable, readChannel } from '../anim/properties';
import { actionChannelValue, decodeSamples, encodeSamples, nearestEuler } from '../anim/nla';
import { cutCurve, loopSeam, mapKeyTimes, mapModifierTime, reverseKeys, shiftCurve } from '../anim/keys';
import { mirrorChannel, mirrorKeys } from '../anim/mirror';
import { FrameState, withoutFixes } from '../eval/frame-state';
import { OperatorError } from '../operators/context';
import {
  clipData,
  clipDataBlock,
  normalPath,
  objectChannels,
  objectCurves,
  pickChannels,
  type ChannelPicker,
  type ChannelRef,
  type ObjectCurve,
} from './channels';
import { actionSource, playingStrips } from './strips';

/*
 * Clips from what objects do, and clips from clips: cutting a range out of an object's curves, sampling
 * what it shows, mirroring, reversing, slowing down. Everything returns the data of an action; storing
 * it is the caller's (SceneDoc.addAction).
 */

export type ActionInit = Omit<ActionData, 'id'>;

/** Channels a clip of an object takes when none are named: an armature's pose, everything of others. */
export function defaultClipChannels(o: Pick<ObjectData, 'type'>): string[] {
  return o.type === 'ARMATURE' ? ['pose'] : ['all'];
}

const isAngle = (path: string) => /(^|\.)rotation_euler$/.test(path);
const TURN = 2 * Math.PI;

/** A name for a channel within an object: what is on it, its path and index. */
export const channelKey = (c: ChannelRef): string => `${c.target}:${normalPath(c.path)}:${c.index}`;

/** How high the hips of an armature are at rest (its own units), undefined when nothing looks like hips. */
export function rigSize(arm: Pick<ArmatureData, 'bones'> | null): number | undefined {
  const hips =
    arm?.bones.find((b) => /(^|[^a-z])(hips?|pelvis)([^a-z]|$)/i.test(b.name)) ??
    arm?.bones.find((b) => /hips$|pelvis$/i.test(b.name));
  const h = hips?.head[2] ?? 0;
  return h > 1e-4 ? h : undefined;
}

/** What kind of rig an armature is, for ActionData.rig: 'humanoid', 'quadruped', or '' for others. */
export function rigKind(arm: Pick<ArmatureData, 'bones'> | null): string {
  if (!arm) return '';
  const names = arm.bones.map((b) => b.name.toLowerCase());
  const has = (re: RegExp) => names.some((n) => re.test(n));
  if (has(/\.(fl|bl)$/) && has(/\.(fr|br)$/)) return 'quadruped';
  if (has(/upper_?arm|leftarm|l_?arm/) && has(/thigh|up_?leg/) && has(/head/)) return 'humanoid';
  return '';
}

/** The rig fields of a clip made on an object. */
export function rigOf(doc: SceneDoc, o: ObjectData): Pick<ActionInit, 'rig' | 'rig_size'> {
  const arm = o.type === 'ARMATURE' && o.data ? doc.getArmature(o.data) : null;
  const size = rigSize(arm);
  return { rig: rigKind(arm), ...(size ? { rig_size: size } : {}) };
}

/** What a sampling takes of a body: as it is seen, or (`beneath`) the motion its corrections lie on. */
export interface SampleOptions {
  beneath?: boolean;
}

export interface ClipOptions extends SampleOptions {
  name?: string;
  /** Which channels (clips/channels.ts); absent: the pose of an armature, everything of another object. */
  channels?: readonly string[];
  loop?: boolean;
  rig?: string;
  tags?: string[];
  description?: string;
}

const clipInit = (
  doc: SceneDoc,
  o: ObjectData,
  frames: number,
  channels: ActionChannel[],
  opts: ClipOptions,
): ActionInit => ({
  name: opts.name ?? `${o.name} clip`,
  channels,
  frame_start: 1,
  frame_end: 1 + frames,
  use_cyclic: opts.loop ?? false,
  ...rigOf(doc, o),
  ...(opts.rig !== undefined ? { rig: opts.rig } : {}),
  tags: opts.tags ?? [],
  description: opts.description ?? '',
});

const target = (doc: SceneDoc, ref: string | ObjectData): ObjectData => {
  const o = typeof ref === 'string' ? doc.resolveObject(ref) : ref;
  if (!o) throw new OperatorError(`Object '${String(ref)}' not found`, 'NOT_FOUND');
  return o;
};

const checkRange = (from: number, to: number) => {
  if (!(to >= from))
    throw new OperatorError(`'to' (${to}) must not be before 'from' (${from})`, 'INVALID_PARAMS');
};

/** A live curve that has something to play. */
export const livesOn = (c: ObjectCurve): boolean => !c.fc.mute && c.fc.keyframes.length > 0;

/** A curve as a channel of a clip that starts at frame 1 where the curve is at `from`. */
export function curveChannel(c: ObjectCurve, from: number, to: number): ActionChannel {
  const cut = shiftCurve(cutCurve(c.fc, from, to), 1 - from);
  return {
    target: c.target,
    path: c.path,
    index: c.index,
    keyframes: cut.keyframes,
    extrapolation: cut.extrapolation,
    ...(cut.modifiers?.length ? { modifiers: cut.modifiers } : {}),
  };
}

/**
 * The part from `from` to `to` of an object's own keys as a clip, exact at every frame between them. The
 * clip starts at frame 1. What strips and drivers add is not in it: see {@link bakeAction}. Refuses
 * (INVALID_PARAMS) when the object has no keys on the channels.
 */
export function actionFromFCurves(
  doc: SceneDoc,
  object: string | ObjectData,
  from: number,
  to: number,
  opts: ClipOptions = {},
): ActionInit {
  const o = target(doc, object);
  checkRange(from, to);
  const pick = pickChannels(opts.channels, objectChannels(doc, o), defaultClipChannels(o));
  const curves = objectCurves(doc, o).filter((c) => livesOn(c) && pick(c));
  if (!curves.length)
    throw new OperatorError(
      `'${o.name}' has no keys on ${opts.channels?.length ? opts.channels.join(', ') : defaultClipChannels(o)[0] === 'pose' ? 'its bones' : 'any channel'}; ` +
        "'bake' samples what it shows, also without keys of its own",
      'INVALID_PARAMS',
    );
  return clipInit(
    doc,
    o,
    to - from,
    curves.map((c) => curveChannel(c, from, to)),
    opts,
  );
}

// ------------------------------------------------------------------ sampling

/** The channels an object has: those of its transform, bones, custom numbers and data, animated or not. */
export function ownChannels(doc: SceneDoc, o: ObjectData, pick: ChannelPicker): ChannelRef[] {
  const out = new Map<string, ChannelRef>();
  const add = (c: ChannelRef) => {
    if (!pick(c)) return;
    const k = channelKey(c);
    if (!out.has(k)) out.set(k, c);
  };
  const vec = (path: string) => {
    for (let index = 0; index < 3; index++) add({ target: 'OBJECT', path, index });
  };
  for (const p of ['location', 'rotation_euler', 'scale']) vec(p);
  for (const b of Object.keys(o.type === 'ARMATURE' ? (o.pose?.bones ?? {}) : {}))
    for (const p of ['location', 'rotation_euler', 'scale'])
      vec(normalPath(`pose.bones[${JSON.stringify(b)}].${p}`));
  for (const [k, v] of Object.entries(o.custom_props ?? {}))
    if (typeof v === 'number' && !k.startsWith('desk_'))
      add({ target: 'OBJECT', path: normalPath(`custom_props[${JSON.stringify(k)}]`), index: 0 });
  const d = clipData(o);
  const block = d && clipDataBlock(doc, o);
  if (d && block) {
    if (d.type === 'mesh')
      for (const k of doc.getShapeKeys(d.id).slice(1))
        add({ target: 'DATA', path: normalPath(`shape_keys[${JSON.stringify(k.name)}].value`), index: 0 });
    else
      for (const [path, n] of Object.entries(ANIMATABLE[d.type]))
        for (let index = 0; index < n; index++)
          if (readChannel(block, path, index) !== undefined) add({ target: 'DATA', path, index });
  }
  for (const c of animatedChannels(doc, o)) add(c);
  return [...out.values()];
}

/** The channels of an object that keys, strips or drivers move. */
export function animatedChannels(doc: SceneDoc, o: ObjectData): ChannelRef[] {
  const out = new Map<string, ChannelRef>();
  const add = ({ target: t, path, index }: ChannelRef) => {
    const k = channelKey({ target: t, path, index });
    if (!out.has(k)) out.set(k, { target: t, path: normalPath(path), index });
  };
  for (const c of objectCurves(doc, o)) if (livesOn(c)) add(c);
  for (const { action } of playingStrips(o.nla_tracks, actionSource(doc)))
    for (const c of action.channels) {
      add(c);
      // a rotation fades as a whole: one angle of a clip moves the other two then
      if (isAngle(c.path)) for (let index = 0; index < 3; index++) add({ ...c, index });
    }
  for (const d of doc.listDrivers(o.id))
    if (d.target_type === 'object') add({ target: 'OBJECT', path: d.path, index: d.index });
  const data = clipData(o);
  if (data)
    for (const d of doc.listDrivers(data.id))
      if (d.target_type === data.type) add({ target: 'DATA', path: d.path, index: d.index });
  return [...out.values()];
}

/** The animated channels of an object, and those its pins and corrections move. */
function movingChannels(doc: SceneDoc, o: ObjectData, { beneath }: SampleOptions): ChannelRef[] {
  const out = animatedChannels(doc, o);
  const { pins = [], fixes = [] } = o.pose ?? {};
  const arm = (pins.length || fixes.length) && o.data ? doc.getArmature(o.data) : null;
  if (!arm) return out;
  const had = new Set(out.map(channelKey));
  for (const c of [...pinnedChannels(arm, pins), ...(beneath ? [] : fixedChannels(fixes))])
    for (let index = 0; index < 3; index++) {
      const ref: ChannelRef = { target: 'OBJECT', path: normalPath(c), index };
      if (had.has(channelKey(ref))) continue;
      had.add(channelKey(ref));
      out.push(ref);
    }
  return out;
}

/** Which channels a sampling takes: those named, animated or not, else the animated ones of the default. */
export function sampledChannels(
  doc: SceneDoc,
  o: ObjectData,
  channels: readonly string[] | undefined,
  options: SampleOptions = {},
): ChannelRef[] {
  const pick = pickChannels(channels, objectChannels(doc, o), defaultClipChannels(o));
  if (!channels?.length) return movingChannels(doc, o, options).filter(pick);
  // named: whatever moves of it, or, where nothing does, the pose it stands in
  const moving = movingChannels(doc, o, options).filter(pick);
  const named = channels.some((e) => ['all', 'pose', 'props', 'data'].includes(e.trim()));
  return moving.length && named ? moving : ownChannels(doc, o, pick);
}

/** One channel's values, one a frame. */
export interface SampledChannel extends ChannelRef {
  values: Float64Array;
}

/**
 * What an object shows on some channels at the whole frames `from`, `from` + 1 … (at least one): its
 * strips, keys and drivers together. Angles go on without jumping by whole turns. An object animated on
 * twos (anim_step) gives the motion between its held poses, so that it holds the same ones when it plays
 * the samples.
 */
export function sampleChannels(
  doc: SceneDoc,
  o: ObjectData,
  from: number,
  frames: number,
  channels: readonly ChannelRef[],
  { beneath }: SampleOptions = {},
): SampledChannel[] {
  const n = Math.max(1, Math.round(frames) + 1);
  const out: SampledChannel[] = channels.map(({ target: t, path, index }) => ({
    target: t,
    path,
    index,
    values: new Float64Array(n),
  }));
  const data = clipData(o);
  const options = beneath ? { preview: withoutFixes(o.id) } : {};
  for (let i = 0; i < n; i++) {
    const state = new FrameState(doc, from + i, null, options);
    const plain = state.get<Record<string, unknown>>('object', o.id);
    // (with what corrections and pins do to the pose)
    const own =
      plain && (o.pose?.pins?.length || o.pose?.fixes?.length)
        ? { ...plain, pose: { ...(plain.pose as object), bones: state.posedBones(o.id) } }
        : plain;
    const other = data ? state.get<Record<string, unknown>>(data.type, data.id) : null;
    for (const c of out) {
      const block = c.target === 'OBJECT' ? own : other;
      c.values[i] = (block && readChannel(block, c.path, c.index)) ?? (i ? c.values[i - 1] : 0);
    }
  }
  const step = o.anim_step ?? 1;
  if (step > 1) for (const c of out) if (c.target === 'OBJECT') betweenHolds(c.values, from, step, c.path);
  for (const [x, y, z] of angleTriples(out)) smoothAngles(x.values, y.values, z.values);
  return out;
}

/** Straight lines between the poses held every `step` frames, instead of the steps between them. */
function betweenHolds(values: Float64Array, from: number, step: number, path: string): void {
  if (/^hide_/.test(path)) return;
  const held: number[] = [];
  for (let i = 0; i < values.length; i++) {
    const at = (from + i) / step;
    if (Math.abs(at - Math.round(at)) < 1e-6) held.push(i);
  }
  for (let h = 0; h + 1 < held.length; h++) {
    const a = held[h];
    const b = held[h + 1];
    const [va, vb] = [values[a], values[b]];
    for (let i = a + 1; i < b; i++) values[i] = va + ((vb - va) * (i - a)) / (b - a);
  }
}

/** The channels of rotations of which all three angles are there, in the order x, y, z. */
export function angleTriples<T extends ChannelRef>(channels: readonly T[]): [T, T, T][] {
  const by = new Map<string, (T | undefined)[]>();
  for (const c of channels) {
    if (!isAngle(c.path) || c.index > 2) continue;
    const k = `${c.target}:${normalPath(c.path)}`;
    const t = by.get(k) ?? [undefined, undefined, undefined];
    t[c.index] = c;
    by.set(k, t);
  }
  return [...by.values()].filter((t): t is [T, T, T] => t.every((c) => c !== undefined));
}

/** Angles whose jumps between two frames are only another way to write the same turn, written on. */
function smoothAngles(x: Float64Array, y: Float64Array, z: Float64Array): void {
  let near: Vec3 = [x[0], y[0], z[0]];
  for (let i = 1; i < x.length; i++) {
    let e: Vec3 = [x[i], y[i], z[i]];
    if (Math.max(...e.map((v, k) => Math.abs(v - near[k]))) > Math.PI / 2) {
      e = nearestEuler(e, near);
      [x[i], y[i], z[i]] = e;
    }
    near = e;
  }
}

/** Sampled values as a channel of a clip: one key where they stand still, else packed samples. */
export function samplesChannel(c: SampledChannel): ActionChannel {
  const base = { target: c.target, path: c.path, index: c.index, extrapolation: 'CONSTANT' as const };
  const first = c.values[0];
  return c.values.every((v) => Math.abs(v - first) < 1e-9)
    ? { ...base, keyframes: [{ frame: 1, value: first, interpolation: 'LINEAR' }] }
    : { ...base, keyframes: [], samples: encodeSamples(c.values) };
}

/** What an object shows from `from` to `to` as a clip with one value a frame, starting at frame 1. */
export function bakeAction(
  doc: SceneDoc,
  object: string | ObjectData,
  from: number,
  to: number,
  opts: ClipOptions = {},
): ActionInit {
  const o = target(doc, object);
  checkRange(from, to);
  const channels = sampledChannels(doc, o, opts.channels, opts);
  if (!channels.length)
    throw new OperatorError(
      `Nothing moves ${o.type === 'ARMATURE' ? 'the bones of ' : ''}'${o.name}'; name the 'channels' to keep the pose it stands in`,
      'INVALID_PARAMS',
    );
  const frames = Math.round(to - from);
  const sampled = sampleChannels(doc, o, from, frames, channels, opts);
  return clipInit(doc, o, frames, sampled.map(samplesChannel), opts);
}

// ------------------------------------------------------------------ clips from clips

/** A clip seen in the mirror: left and right of the body change places. */
export function mirrorAction<T extends Pick<ActionData, 'channels'>>(a: T): T {
  return {
    ...a,
    channels: a.channels.map((c): ActionChannel => {
      if (!c.samples) return mirrorKeys(c);
      const { path, factor } = mirrorChannel(c.path, c.index);
      return { ...c, path, ...(factor < 0 ? { samples: scaled(c.samples, -1) } : {}) };
    }),
  };
}

function scaled(samples: string, factor: number): string {
  return encodeSamples(decodeSamples(samples).map((v) => v * factor));
}

/** Values of a channel at the whole frames of its clip, `at` giving which frame each comes from. */
function resampled(
  a: ActionInit,
  c: ActionChannel,
  frames: number,
  at: (i: number) => number,
): ActionChannel {
  const values = new Float64Array(Math.round(frames) + 1).map(
    (_v, i) => actionChannelValue(a, c, at(i)) ?? 0,
  );
  return {
    ...c,
    keyframes: [],
    samples: encodeSamples(values),
    extrapolation: 'CONSTANT',
    modifiers: undefined,
  };
}

/** A clip played backwards. */
export function reverseAction<T extends ActionInit>(a: T): T {
  const frames = a.frame_end - a.frame_start;
  return {
    ...a,
    channels: a.channels.map((c) =>
      c.samples || c.modifiers?.length
        ? clean(resampled(a, c, frames, (i) => a.frame_end - i))
        : { ...c, keyframes: reverseKeys(c.keyframes, a.frame_start, a.frame_end) },
    ),
  };
}

const clean = (c: ActionChannel): ActionChannel => {
  const { modifiers, ...rest } = c;
  return modifiers ? c : rest;
};

/** A clip that takes `k` times as long. */
export function scaleAction<T extends ActionInit>(a: T, k: number): T {
  if (k === 1) return a;
  const map = (f: number) => a.frame_start + (f - a.frame_start) * k;
  const frames = (a.frame_end - a.frame_start) * k;
  return {
    ...a,
    frame_end: a.frame_start + frames,
    channels: a.channels.map((c) =>
      c.samples
        ? clean(resampled(a, c, Math.ceil(frames - 1e-9), (i) => a.frame_start + i / k))
        : {
            ...c,
            keyframes: mapKeyTimes(c.keyframes, map),
            ...(c.modifiers?.length
              ? { modifiers: c.modifiers.map((m) => mapModifierTime(m, map, a.frame_start)) }
              : {}),
          },
    ),
  };
}

// ------------------------------------------------------------------ what a clip is

export interface ChannelSummary {
  /** A bone's name, or the data path. */
  on: string;
  channels: string[];
  keys: number;
  sampled: boolean;
  /** The lowest and highest value over all its channels, and the furthest one of them goes. */
  low: number;
  high: number;
  moves: number;
}

export interface SeamSummary {
  /** The worst gap between end and start, in the unit of its channel, and where it is. */
  gap: number;
  /** The worst change of speed over the seam, per frame. */
  kink: number;
  at: string | null;
  closes: boolean;
}

const nameOf = (c: ChannelRef) => poseBoneOfPath(c.path) ?? `${c.target === 'DATA' ? 'data.' : ''}${c.path}`;

/** Values at the frames of a clip, at most 400 of them. */
function valuesOf(a: ActionInit, c: ActionChannel): number[] {
  const span = a.frame_end - a.frame_start;
  const n = Math.min(400, Math.max(1, Math.ceil(span)));
  return Array.from(
    { length: n + 1 },
    (_, i) => actionChannelValue(a, c, a.frame_start + (span * i) / n) ?? 0,
  );
}

/** What a clip moves, by bone and property. */
export function describeChannels(a: ActionInit): ChannelSummary[] {
  const out = new Map<string, ChannelSummary>();
  for (const c of a.channels) {
    const on = nameOf(c);
    let s = out.get(on);
    if (!s)
      out.set(
        on,
        (s = { on, channels: [], keys: 0, sampled: false, low: Infinity, high: -Infinity, moves: 0 }),
      );
    const property = poseBoneOfPath(c.path) ? c.path.slice(c.path.lastIndexOf('.') + 1) : c.path;
    s.channels.push(`${property}:${c.index}`);
    s.keys += c.keyframes?.length ?? 0;
    s.sampled ||= !!c.samples;
    const v = valuesOf(a, c);
    const [low, high] = [Math.min(...v), Math.max(...v)];
    s.low = Math.min(s.low, low);
    s.high = Math.max(s.high, high);
    s.moves = Math.max(s.moves, high - low);
  }
  return [...out.values()];
}

/** How well the end of a clip leads back into its start. */
export function clipSeam(a: ActionInit): SeamSummary {
  const out: SeamSummary = { gap: 0, kink: 0, at: null, closes: true };
  if (!(a.frame_end > a.frame_start)) return out;
  let worst = 0;
  for (const c of a.channels) {
    const seam = loopSeam(
      (f) => actionChannelValue(a, c, f) ?? 0,
      a.frame_start,
      a.frame_end,
      isAngle(c.path) ? TURN : 0,
    );
    out.gap = Math.max(out.gap, Math.abs(seam.gap));
    out.kink = Math.max(out.kink, Math.abs(seam.kink));
    const bad = Math.abs(seam.gap) + Math.abs(seam.kink);
    if (bad > worst) {
      worst = bad;
      out.at = channelKey(c)
        .replace(/^OBJECT:/, '')
        .replace(/^DATA:/, 'data.');
    }
  }
  // half a degree, half a centimetre; a change of speed of as much a frame
  out.closes = out.gap < 0.01 && out.kink < 0.02;
  return out;
}

// ------------------------------------------------------------------ mixing poses

/** Between two sets of angles the short way round, also beyond them (`t` under 0 or over 1). */
export function mixEuler(a: Vec3, b: Vec3, t: number): Vec3 {
  // more than half a turn is meant as such: a wheel, a pirouette
  if (a.some((v, i) => Math.abs(b[i] - v) > Math.PI)) return a.map((v, i) => v + (b[i] - v) * t) as Vec3;
  if (t === 0) return a;
  if (t === 1) return b;
  const near = a.map((v, i) => v + (b[i] - v) * t) as Vec3;
  return nearestEuler(eulerFromQuat(slerpQuat(quatFromEuler(a), quatFromEuler(b), t)), near);
}

/** Whether keys can be put on a channel of an object. */
export function canKey(o: ObjectData, c: ChannelRef): boolean {
  const type = c.target === 'OBJECT' ? 'object' : clipData(o)?.type;
  return !!type && isAnimatable(type, c.path);
}

/** A curve of its own for a channel, without keys. */
export function emptyCurve(t: Pick<FCurve, 'target_type' | 'target_id' | 'path' | 'index'>): FCurve {
  return { ...t, keyframes: [], extrapolation: 'CONSTANT', mute: false };
}

/** A key with the interpolation its channel takes: values that switch hold until the next key. */
export function plainKey(path: string, frame: number, value: number): Keyframe {
  return { frame, value, interpolation: /(^|\.)(hide_|use_|show_)\w+$/.test(path) ? 'CONSTANT' : 'BEZIER' };
}

/** An object's tracks, [] when it has none. */
export const tracksOf = (o: ObjectData): NlaTrackData[] => (Array.isArray(o.nla_tracks) ? o.nla_tracks : []);
