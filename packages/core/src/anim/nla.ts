import { eulerFromQuat, quatFromEuler, slerpQuat } from '../math/quat';
import type { Quat, Vec3 } from '../math/types';
import { newId } from '../util/id';
import { base64Decode, base64Encode } from '../util/json';
import type {
  ActionChannel,
  ActionData,
  AnimTargetType,
  FCurve,
  Keyframe,
  NlaStripData,
  NlaTrackData,
  ObjectType,
} from '../doc/types';
import { evaluateFCurve, sortedKeyframes } from './fcurve';
import { readChannel, writeChannel } from './properties';

/*
 * Animation clips playing on objects (Blender's NLA): each object's tracks are evaluated from the
 * lowest up, each strip mixing its action's values into what is below it, and the result is what the
 * object's own F-curves and drivers then change (eval/frame-state.ts). An object without tracks costs
 * nothing.
 *
 * A channel no strip reaches at a frame keeps its stored value. The rest value a strip mixes with is
 * the stored one too, so a strip fading in starts from the pose the object was left in.
 */

/** The action with an id, null when there is none. */
export type ActionSource = (id: string) => ActionData | null;

/** The kind of datablock whose channels an object's 'DATA' channels animate (null: none has any). */
export function dataAnimType(type: ObjectType): Exclude<AnimTargetType, 'object'> | null {
  switch (type) {
    case 'MESH':
      return 'mesh';
    case 'CURVE':
    case 'FONT':
      return 'curve';
    case 'LIGHT':
      return 'light';
    case 'CAMERA':
      return 'camera';
    default:
      return null;
  }
}

/** Copies of an object's tracks for another object: ids of their own, the same actions. */
export function copyNlaTracks(tracks: readonly NlaTrackData[]): NlaTrackData[] {
  return tracks.map((t) => ({ ...t, id: newId(), strips: t.strips.map((s) => ({ ...s, id: newId() })) }));
}

// ------------------------------------------------------------------ channels

interface PreparedChannel {
  curve: FCurve | null;
  keys: Keyframe[];
  samples: Float32Array | null;
}

/** What evaluating a stored channel needs, found once (stored values are never changed in place). */
const prepared = new WeakMap<ActionChannel, PreparedChannel>();

/** The values of packed samples (ActionChannel.samples). */
export function decodeSamples(packed: string): Float32Array {
  const bytes = base64Decode(packed);
  const n = bytes.byteLength >> 2;
  const out = new Float32Array(n);
  const view = new DataView(bytes.buffer, bytes.byteOffset, n * 4);
  for (let i = 0; i < n; i++) out[i] = view.getFloat32(i * 4, true);
  return out;
}

export function encodeSamples(values: ArrayLike<number>): string {
  const out = new Uint8Array(values.length * 4);
  const view = new DataView(out.buffer);
  for (let i = 0; i < values.length; i++) view.setFloat32(i * 4, values[i], true);
  return base64Encode(out);
}

function prepare(ch: ActionChannel): PreparedChannel {
  let p = prepared.get(ch);
  if (!p) {
    const samples = ch.samples ? decodeSamples(ch.samples) : null;
    const curve: FCurve = {
      target_type: 'object',
      target_id: '',
      path: ch.path,
      index: ch.index,
      keyframes: ch.keyframes ?? [],
      extrapolation: ch.extrapolation ?? 'CONSTANT',
      mute: false,
      modifiers: ch.modifiers,
    };
    p = { curve: samples ? null : curve, keys: samples ? [] : sortedKeyframes(curve), samples };
    prepared.set(ch, p);
  }
  return p;
}

/** Value of a channel at a frame of its action (undefined when it has neither keys nor samples). */
export function actionChannelValue(
  action: Pick<ActionData, 'frame_start'>,
  ch: ActionChannel,
  frame: number,
): number | undefined {
  const { curve, keys, samples } = prepare(ch);
  if (samples) {
    const t = Math.min(samples.length - 1, Math.max(0, frame - action.frame_start));
    const i = Math.floor(t);
    const f = t - i;
    return f > 0 ? samples[i] + (samples[i + 1] - samples[i]) * f : samples[i];
  }
  return curve ? evaluateFCurve(curve, frame, keys) : undefined;
}

// ------------------------------------------------------------------ strips

const smooth = (t: number) => {
  const x = Math.min(1, Math.max(0, t));
  return x * x * (3 - 2 * x);
};

/** Frames a strip needs to play its part of the action `repeat` times. */
export function nlaStripLength(
  s: Pick<NlaStripData, 'action_frame_start' | 'action_frame_end' | 'scale' | 'repeat'>,
): number {
  return (
    Math.max(0, s.action_frame_end - s.action_frame_start) * Math.max(0, s.scale) * Math.max(0, s.repeat)
  );
}

/** The frame of its action a strip shows at a scene frame (clamped to the strip). */
export function nlaStripActionFrame(s: NlaStripData, frame: number): number {
  const len = s.action_frame_end - s.action_frame_start;
  if (!(len > 0)) return s.action_frame_start;
  const at = Math.min(s.frame_end, Math.max(s.frame_start, frame)) - s.frame_start;
  const total = len * Math.max(0, s.repeat);
  const t = Math.min(total, at / (s.scale > 0 ? s.scale : 1));
  // a whole number of rounds ends on the action's last frame, not on its first again
  const round = t >= total - 1e-6 && Math.abs(total / len - Math.round(total / len)) < 1e-6 && total > 0;
  const r = round ? len : t % len;
  return s.use_reverse ? s.action_frame_end - r : s.action_frame_start + r;
}

/** How much a strip counts at a scene frame: its influence, eased in and out over its blends. */
export function nlaStripInfluence(s: NlaStripData, frame: number): number {
  let w = Math.min(1, Math.max(0, s.influence));
  if (s.blend_in > 0) w *= smooth((frame - s.frame_start) / s.blend_in);
  if (s.blend_out > 0) w *= smooth((s.frame_end - frame) / s.blend_out);
  return w;
}

/** How far a strip has come in at a scene frame, by its fade alone (1 when it has none). */
const fadedIn = (s: NlaStripData, frame: number): number =>
  s.blend_in > 0 ? smooth((frame - s.frame_start) / s.blend_in) : 1;

/** Whether a strip follows the one before it at once: they share a frame, or play on frames in a row. */
const follows = (s: NlaStripData, before: NlaStripData): boolean =>
  s.frame_start - before.frame_end <= 1 + 1e-6;

/**
 * The strips of a track that count at a frame, in the order they are applied, each with the frame it
 * is evaluated at: those the frame is in (they may overlap to blend into one another), else the one
 * before it, held at its end, or the first one held at its start. While a strip fades in, the one before
 * it is still held under it, also one that shows nothing after its end when the two follow each other at
 * once: the pose goes from the end of one clip into the next.
 */
export function nlaStripsAt(track: NlaTrackData, frame: number): { strip: NlaStripData; frame: number }[] {
  const inside: NlaStripData[] = [];
  let before: NlaStripData | null = null;
  let after: NlaStripData | null = null;
  for (const s of track.strips) {
    if (s.mute || !s.action) continue;
    if (frame >= s.frame_start && frame <= s.frame_end) inside.push(s);
    else if (s.frame_end < frame) {
      if (!before || s.frame_end > before.frame_end) before = s;
    } else if (!after || s.frame_start < after.frame_start) after = s;
  }
  const held = before && { strip: before, frame: before.frame_end };
  if (inside.length) {
    const now = inside.sort((a, b) => a.frame_start - b.frame_start).map((strip) => ({ strip, frame }));
    const first = now[0].strip;
    if (!held || fadedIn(first, frame) >= 1) return now;
    return held.strip.extrapolation !== 'NOTHING' || follows(first, held.strip) ? [held, ...now] : now;
  }
  if (held) return held.strip.extrapolation === 'NOTHING' ? [] : [held];
  return after?.extrapolation === 'HOLD' ? [{ strip: after, frame: after.frame_start }] : [];
}

// ------------------------------------------------------------------ evaluation

const isScale = (path: string) => /(^|\.)scale$/.test(path);
const isEuler = (path: string) => /(^|\.)rotation_euler$/.test(path);

/** Turns an Euler triple into the equal one nearest to `near`, so that later sums stay continuous. */
export function nearestEuler(e: Vec3, near: readonly number[]): Vec3 {
  const turn = 2 * Math.PI;
  const wrap = (v: number, n: number) => v + turn * Math.round((n - v) / turn);
  const a: Vec3 = [wrap(e[0], near[0]), wrap(e[1], near[1]), wrap(e[2], near[2])];
  // the other Euler triple of the same rotation
  const b: Vec3 = [
    wrap(e[0] + Math.PI, near[0]),
    wrap(Math.PI - e[1], near[1]),
    wrap(e[2] + Math.PI, near[2]),
  ];
  const d = (v: Vec3) => Math.abs(v[0] - near[0]) + Math.abs(v[1] - near[1]) + Math.abs(v[2] - near[2]);
  return d(b) < d(a) - 1e-9 ? b : a;
}

/** The channels a clip has (`path:index`), by what they are on. */
const names = new WeakMap<ActionChannel[], Record<ActionChannel['target'], Set<string>>>();

function channelNames(action: ActionData, target: ActionChannel['target']): ReadonlySet<string> {
  let p = names.get(action.channels);
  if (!p) {
    p = { OBJECT: new Set(), DATA: new Set() };
    for (const ch of action.channels) p[ch.target]?.add(`${ch.path}:${ch.index}`);
    names.set(action.channels, p);
  }
  return p[target];
}

const NO_CHANNELS: ReadonlySet<string> = new Set();

/**
 * Applies the strips that play at `frame` to `block`, a copy of what the target stores: the object's
 * own fields (`target` 'OBJECT') or its data's ('DATA'). `block` is written (writeChannel copies what
 * it nests).
 *
 * A strip that fades in takes the track over from the one before it: channels both clips have go from
 * one to the other, those the coming clip has no value for fade to what is below the track. `own`: see
 * writeChannel.
 */
export function applyNla(
  block: Record<string, unknown>,
  tracks: readonly NlaTrackData[],
  frame: number,
  target: ActionChannel['target'],
  action: ActionSource,
  own?: Set<object>,
): void {
  const solo = tracks.some((t) => t.solo && !t.mute);
  for (const track of tracks) {
    if (track.mute || (solo && !track.solo)) continue;
    const playing = nlaStripsAt(track, frame);
    for (let i = 0; i < playing.length; i++) {
      const { strip, frame: at } = playing[i];
      const w = nlaStripInfluence(strip, at);
      const act = w > 0 ? action(strip.action) : null;
      if (!act) continue;
      const next = playing[i + 1]?.strip;
      let leaving: Leaving | undefined;
      if (next && next.blend_in > 0) {
        const to = next.blend_type === 'REPLACE' ? action(next.action) : null;
        leaving = { kept: to ? channelNames(to, target) : NO_CHANNELS, left: 1 - fadedIn(next, frame) };
      }
      applyStrip(block, act, nlaStripActionFrame(strip, at), strip, w, target, leaving, own);
    }
  }
}

/** Mixes the values of `action` at `frame` into `block`, by a blend and an influence 0…1. */
export function applyAction(
  block: Record<string, unknown>,
  action: ActionData,
  frame: number,
  target: ActionChannel['target'] = 'OBJECT',
  influence = 1,
): void {
  applyStrip(block, action, frame, { blend_type: 'REPLACE' }, influence, target);
}

/** How a strip gives way to the next one of its track: `kept` channels stay (the next one mixes over them). */
interface Leaving {
  kept: ReadonlySet<string>;
  /** Share of the other channels that is left. */
  left: number;
}

const isBoneLocation = (path: string) => path.startsWith('pose.bones[') && path.endsWith('.location');

function applyStrip(
  block: Record<string, unknown>,
  action: ActionData,
  frame: number,
  strip: Pick<NlaStripData, 'blend_type' | 'location_scale'>,
  influence: number,
  target: ActionChannel['target'],
  leaving?: Leaving,
  own?: Set<object>,
): void {
  const blend = strip.blend_type;
  const size = strip.location_scale ?? 1;
  /** Rotations mixed as a whole, by path and influence: the action's angles (undefined: a channel it lacks). */
  let turns: Map<string, { path: string; angles: (number | undefined)[]; w: number }> | null = null;
  for (const ch of action.channels) {
    if (ch.target !== target) continue;
    let v = actionChannelValue(action, ch, frame);
    if (v === undefined || !Number.isFinite(v)) continue;
    if (size !== 1 && isBoneLocation(ch.path)) v *= size;
    const w = leaving && !leaving.kept.has(`${ch.path}:${ch.index}`) ? influence * leaving.left : influence;
    if (!(w > 0)) continue;
    if (blend === 'REPLACE' && w < 1 && isEuler(ch.path)) {
      turns ??= new Map();
      const key = w === influence ? ch.path : `${ch.path} ${w}`;
      let t = turns.get(key);
      if (!t) turns.set(key, (t = { path: ch.path, angles: [undefined, undefined, undefined], w }));
      t.angles[ch.index] = v;
      continue;
    }
    if (blend === 'REPLACE' && w >= 1) {
      writeChannel(block, ch.path, ch.index, v, own);
      continue;
    }
    const base = readChannel(block, ch.path, ch.index);
    if (base === undefined) continue;
    let out: number;
    if (blend === 'REPLACE') out = base + (v - base) * w;
    else if (blend === 'COMBINE' && isScale(ch.path)) out = base * (v > 0 ? v ** w : 1 + (v - 1) * w);
    else out = base + v * w;
    writeChannel(block, ch.path, ch.index, out, own);
  }
  if (!turns) return;
  for (const { path, angles: e, w } of turns.values()) {
    const base = [0, 1, 2].map((i) => readChannel(block, path, i) ?? 0) as Vec3;
    const to: Vec3 = [e[0] ?? base[0], e[1] ?? base[1], e[2] ?? base[2]];
    const q: Quat = slerpQuat(quatFromEuler(base), quatFromEuler(to), w);
    const mixed = nearestEuler(eulerFromQuat(q), base);
    for (let i = 0; i < 3; i++) writeChannel(block, path, i, mixed[i], own);
  }
}
