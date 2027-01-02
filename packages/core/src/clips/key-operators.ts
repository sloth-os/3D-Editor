import { z } from 'zod';
import { KEYFRAME_HANDLE_TYPES } from '../doc/types';
import type { ActionChannel, ActionData, FCurve, FModifierData, Keyframe, ObjectData } from '../doc/types';
import type { Vec3 } from '../math/types';
import type { BoneChannels, PoseChannels } from '../armature/pose-transform';
import { fcurveKey, type SceneDoc } from '../doc/scene-doc';
import { defaultNlaTrack } from '../doc/film-defaults';
import { FrameState } from '../eval/frame-state';
import { inFrameOrder, keyframeHandle } from '../anim/fcurve';
import { isAnimatable, readChannel } from '../anim/properties';
import {
  closeLoop,
  curveValue,
  freezeHandles,
  keyIndexAt,
  mapKeyTimes,
  mapKeyValues,
  mapModifierTime,
  mergeKeys,
  reverseKeys,
  splitKeys,
  unrollCycles,
  withKeysAt,
} from '../anim/keys';
import { mirrorChannel, mirroredName, mirrorKeys } from '../anim/mirror';
import { nearestEuler } from '../anim/nla';
import type { OperatorContext } from '../operators/context';
import { OperatorError } from '../operators/context';
import { nameList } from '../operators/datablocks';
import { defineOperator, type OperatorRegistry } from '../operators/registry';
import { newId } from '../util/id';
import {
  angleTriples,
  animatedChannels,
  canKey,
  channelKey,
  defaultClipChannels,
  emptyCurve,
  livesOn,
  mixEuler,
  ownChannels,
  plainKey,
  rigOf,
  tracksOf,
} from './action';
import { mirrorWarning, storeAction } from './action-operators';
import {
  channelName,
  clipDataBlock,
  curveTarget,
  listChannels,
  normalPath,
  objectChannels,
  objectCurves,
  actionChannels,
  pickChannels,
  type ChannelPicker,
  type ChannelRef,
  type ObjectCurve,
} from './channels';
import { poseLayers } from './fixes';
import { hiddenChannels, hiddenWarning } from './hidden';
import {
  channelsParam,
  findAction,
  findObject,
  findObjects,
  frameNumber,
  freeName,
  KEY_EASINGS,
  KEY_INTERPOLATIONS,
  objectRef,
  objectRefs,
  round3,
  storeTracks,
  Warnings,
} from './lookup';
import { missingChannels, placeStrip } from './place';
import { actionSource, mapTracksTime, playingStrips, playsClips, stripFit } from './strips';
import {
  isShake,
  shakeChannels,
  shakeModifiers,
  shakeOn,
  SHAKES,
  type ShakePreset,
  type ShakeTime,
} from './shake';

/* Operators of keys (docs/film-animation.md, "Keys"): anim.* beyond inserting and deleting, pose.copy. */

type Block = Record<string, unknown>;
const TURN = 2 * Math.PI;
const isAngle = (path: string) => /(^|\.)rotation_euler$/.test(path);
const EPS = 1e-3;

/** Writes a curve; one without keys is removed. */
function storeCurve(doc: SceneDoc, fc: FCurve): void {
  if (fc.keyframes.length) doc.setFCurve(fc);
  else doc.removeFCurve(fcurveKey(fc));
}

/** Warns when keys hide strips of an object, for operators that write keys. */
export function warnHidden(ctx: OperatorContext, w: Warnings, id: string): void {
  const o = ctx.doc.getObject(id)!;
  w.add(hiddenWarning(o, hiddenChannels(ctx.doc, o)));
}

const objectBlock = (doc: SceneDoc, o: ObjectData, c: ChannelRef): Block | null =>
  c.target === 'OBJECT' ? (o as unknown as Block) : clipDataBlock(doc, o);

/** What a channel of an object shows at a frame. */
function shownValue(doc: SceneDoc, fs: FrameState, o: ObjectData, c: ChannelRef): number | undefined {
  const t = curveTarget(o, c);
  const shown = t && fs.get<Block>(t.target_type, t.target_id);
  const stored = objectBlock(doc, o, c);
  return (
    (shown && readChannel(shown, c.path, c.index)) ??
    (stored ? readChannel(stored, c.path, c.index) : undefined)
  );
}

// ------------------------------------------------------------------ editing single keys

const keyEdit = z.object({
  curve: z
    .string()
    .describe(
      "Curve: '<type>:<object name or id>:<path>:<index>' as tools list it, or with 'object' or 'action' only " +
        "'<path>:<index>': 'location:2', 'data.energy:0', 'pose.bones[\"head\"].rotation_euler:0'",
    ),
  frame: frameNumber.describe('Frame of the key; without a key there one is added'),
  to_frame: frameNumber.optional().describe('Move the key to this frame'),
  value: z.number().optional().describe('New value; a key added without one keeps the curve as it is'),
  interpolation: z.enum(KEY_INTERPOLATIONS).optional().describe('How it goes on to the next key'),
  easing: z.enum(KEY_EASINGS).optional().describe('At which end an easing equation acts'),
  handle_left_type: z.enum(KEYFRAME_HANDLE_TYPES).optional(),
  handle_right_type: z.enum(KEYFRAME_HANDLE_TYPES).optional(),
  handle_left: z
    .tuple([z.number().max(0), z.number()])
    .optional()
    .describe('[frames, value] from the key'),
  handle_right: z
    .tuple([z.number().min(0), z.number()])
    .optional()
    .describe('[frames, value] from the key'),
  back: z.number().min(0).max(100).optional().describe('BACK: how far it overshoots (1.7)'),
  amplitude: z.number().min(0).max(100).optional().describe('ELASTIC: height of its swings'),
  period: z.number().min(0).max(10).optional().describe('ELASTIC: their length, as a share of the segment'),
  remove: z.boolean().optional().describe('Remove the key'),
});
export type KeyEdit = z.output<typeof keyEdit>;

/** The keys of one curve or clip channel with edits applied; frames that no key is at are added. */
export function editKeys(
  stored: Keyframe[],
  edits: readonly KeyEdit[],
  path: string,
  name: string,
): { keys: Keyframe[]; added: number; removed: number } {
  let keys = inFrameOrder(stored);
  let added = 0;
  let removed = 0;
  for (const e of edits) {
    if (keyIndexAt(keys, e.frame) >= 0) continue;
    if (e.remove) throw new OperatorError(`No key on ${name} at frame ${e.frame} to remove`, 'NOT_FOUND');
    if (e.value !== undefined) keys = mergeKeys(keys, [plainKey(path, e.frame, e.value)]);
    else {
      const split = keys.length ? splitKeys(keys, e.frame) : null;
      const v = curveValue({ keyframes: keys, extrapolation: 'CONSTANT' }, e.frame);
      if (split && keyIndexAt(split, e.frame) >= 0) keys = split;
      else if (v !== undefined) keys = mergeKeys(keys, [plainKey(path, e.frame, v)]);
      else throw new OperatorError(`${name} has no keys yet: give a 'value'`, 'INVALID_PARAMS');
    }
    added++;
  }
  // all edited keys leave first, so that keys may trade places
  const out: Keyframe[] = [];
  const taken = new Set<number>();
  for (const e of edits) {
    const i = keyIndexAt(keys, e.frame);
    if (taken.has(i))
      throw new OperatorError(`The key of ${name} at frame ${e.frame} is edited twice`, 'INVALID_PARAMS');
    taken.add(i);
    if (e.remove) {
      removed++;
      continue;
    }
    const { curve: _c, frame: _f, to_frame, value, remove: _r, ...rest } = e;
    let k: Keyframe = {
      ...keys[i],
      ...Object.fromEntries(Object.entries(rest).filter(([, v]) => v !== undefined)),
    };
    for (const side of ['left', 'right'] as const) {
      const type = `handle_${side}_type` as const;
      const at = `handle_${side}` as const;
      if (e[at] && !e[type]) k[type] = 'FREE';
      if (e[type] && !e[at]) {
        // a handle freed stays where it is; an automatic one forgets where it was
        if (e[type] === 'FREE') k[at] = keyframeHandle(keys, i, side);
        else if (e[type] === 'ALIGNED') {
          if (e[side === 'left' ? 'handle_right' : 'handle_left']) delete k[at];
          else k[at] = keyframeHandle(keys, i, side);
        } else delete k[at];
      }
    }
    k = { ...k, frame: to_frame ?? k.frame, value: value ?? k.value };
    if (keyIndexAt(out, k.frame) >= 0)
      throw new OperatorError(`Two keys of ${name} would lie on frame ${k.frame}`, 'INVALID_PARAMS');
    out.push(k);
    out.sort((a, b) => a.frame - b.frame);
  }
  return {
    keys: mergeKeys(
      keys.filter((_k, i) => !taken.has(i)),
      out,
    ),
    added,
    removed,
  };
}

/** `path:index` with or without `data.` in front. */
function parseChannel(text: string): ChannelRef | null {
  const m = /^(data\.)?(.+):(\d+)$/.exec(text) ?? (/^(data\.)?([^:]+)$/.exec(text) as RegExpExecArray | null);
  return m ? { target: m[1] ? 'DATA' : 'OBJECT', path: normalPath(m[2]), index: Number(m[3] ?? 0) } : null;
}

/** The F-curve a name stands for: stored, or one that keys can be put on. */
function namedCurve(ctx: OperatorContext, name: string, object: ObjectData | null): FCurve {
  const { doc } = ctx;
  const direct = doc.getFCurve(name);
  if (direct) return direct;
  let o = object;
  let channel = o ? parseChannel(name) : null;
  if (!o) {
    const m = /^(\w+):(.+)$/.exec(name);
    // names may hold colons: the longest object name that fits
    for (let i = m ? m[2].lastIndexOf(':') : -1; m && i > 0; i = m[2].lastIndexOf(':', i - 1)) {
      const found = doc.resolveObject(m[2].slice(0, i));
      const c = found && parseChannel(m[2].slice(i + 1));
      if (!found || !c) continue;
      o = found;
      channel = m[1] === 'object' ? c : { ...c, target: 'DATA' };
      break;
    }
    if (!o)
      throw new OperatorError(
        `No curve '${name}'. Name it '<type>:<object>:<path>:<index>', as 'object:Ball:location:2'`,
        'NOT_FOUND',
      );
  }
  const t = channel && curveTarget(o, channel);
  const block = channel && objectBlock(doc, o, channel);
  if (
    !t ||
    !block ||
    !isAnimatable(t.target_type, t.path) ||
    readChannel(block, t.path, t.index) === undefined
  )
    throw new OperatorError(`'${o.name}' has nothing to animate at '${name}'`, 'INVALID_PARAMS');
  return doc.getFCurve(fcurveKey(t)) ?? emptyCurve(t);
}

// ------------------------------------------------------------------ copying ranges

/** The keys of a curve from `from` to `to`, with one at each end, its handles written out. */
function rangeKeys(c: Pick<FCurve, 'keyframes' | 'extrapolation'>, from: number, to: number): Keyframe[] {
  let keys = inFrameOrder(c.keyframes);
  if (!keys.length) return [];
  const plain = { keyframes: keys, extrapolation: c.extrapolation };
  if (to - from < EPS) {
    const i = keyIndexAt(keys, from);
    return [{ ...(i >= 0 ? keys[i] : plainKey('', from, curveValue(plain, from)!)), frame: from }];
  }
  if (c.extrapolation === 'CYCLIC') keys = unrollCycles(keys, from, to);
  keys = withKeysAt(keys, [from, to]);
  const inside = keys
    .map((k, i) => (k.frame >= from - EPS && k.frame <= to + EPS ? freezeHandles(keys, i) : null))
    .filter((k) => k !== null);
  const ends = [from, to]
    .filter((f) => keyIndexAt(inside, f) < 0)
    .map((f): Keyframe => ({
      frame: f,
      value: curveValue(plain, f)!,
      interpolation: c.extrapolation === 'LINEAR' ? 'LINEAR' : 'BEZIER',
    }));
  return mergeKeys(inside, ends);
}

/** Keys one after another `times` times, each going on from the value the last ended with. */
function repeatOnward(keys: Keyframe[], times: number): Keyframe[] {
  const out = [...keys];
  const span = keys[keys.length - 1].frame - keys[0].frame;
  const step = keys[keys.length - 1].value - keys[0].value;
  for (let r = 1; r < times; r++) {
    const next = mapKeyValues(keys, 1, step * r).map((k) => ({ ...k, frame: k.frame + span * r }));
    const last = out[out.length - 1];
    out[out.length - 1] = {
      ...next[0],
      handle_left_type: last.handle_left_type,
      handle_left: last.handle_left,
    };
    out.push(...next.slice(1));
  }
  return out;
}

/** Outer handles of a run of keys follow what they are put between. */
function openEnds(keys: Keyframe[]): Keyframe[] {
  if (!keys.length) return keys;
  const out = [...keys];
  const open = (i: number, side: 'left' | 'right') => {
    const {
      [`handle_${side}`]: _h,
      [`handle_${side}_type`]: _t,
      ...k
    } = out[i] as Keyframe & Record<string, unknown>;
    const other = side === 'left' ? 'handle_right_type' : 'handle_left_type';
    out[i] = (k[other] === 'ALIGNED' ? { ...k, [other]: 'FREE' } : k) as unknown as Keyframe;
  };
  open(0, 'left');
  open(out.length - 1, 'right');
  return out;
}

/**
 * Keys the pose of an armature at the last keyed pose before `frame` on the bone channels that have no
 * key up to there. Without it a bone first keyed at `frame` would stand in that pose from the start.
 */
export function keyPoseBefore(doc: SceneDoc, o: ObjectData, channels: ChannelRef[], frame: number): void {
  const curves = objectCurves(doc, o).filter((c) => c.path.startsWith('pose.'));
  let before = -Infinity;
  const started = new Set<string>();
  for (const c of curves)
    for (const k of c.fc.keyframes)
      if (k.frame < frame - EPS) {
        before = Math.max(before, k.frame);
        started.add(channelKey(c));
      }
  if (!Number.isFinite(before)) return;
  const played = new Set(
    playingStrips(o.nla_tracks, actionSource(doc)).flatMap((s) => s.action.channels.map(channelKey)),
  );
  const at = new FrameState(doc, before);
  const own = new Map(curves.map((c) => [channelKey(c), c]));
  for (const c of channels) {
    const key = channelKey(c);
    if (!c.path.startsWith('pose.') || started.has(key) || (played.has(key) && !own.has(key))) continue;
    const v = shownValue(doc, at, o, c);
    if (v !== undefined) pasteKeys(doc, o, c, [plainKey(c.path, before, v)], before, before);
  }
}

export interface PoseMix {
  /** Factor on locations: the target's size against that of the figure the pose is from. */
  ratio?: number;
  mirror?: boolean;
  /** How much of it: 1 all, 0.5 halfway from what is there. */
  blend?: number;
}

/**
 * What is to be keyed on an armature so that bones are seen in a pose at a frame, all of it or by a share mixed with
 * what is there: corrections that lie on them are taken off.
 */
export function poseValues(
  doc: SceneDoc,
  to: ObjectData,
  pose: PoseChannels,
  names: readonly string[],
  at: number,
  o: PoseMix = {},
): { bones: number; keys: (ChannelRef & { value: number })[] } {
  const [ratio, blend] = [o.ratio ?? 1, o.blend ?? 1];
  const { motion, seen, under } = poseLayers(doc, to, at);
  const animated = new Set(animatedChannels(doc, to).map(channelKey));
  let bones = 0;
  const keys: (ChannelRef & { value: number })[] = [];
  for (const from of names) {
    const name = o.mirror ? mirroredName(from) : from;
    if (!motion[name]) continue;
    bones++;
    /** What is to be seen of the bone: the pose, or a share of the way there. */
    const wanted = (property: keyof BoneChannels): Vec3 => {
      const source = `pose.bones[${JSON.stringify(from)}].${property}`;
      const goal = pose[from][property].map((v, i) => {
        const m = o.mirror ? mirrorChannel(source, i).factor * v : v;
        return property === 'location' ? m * ratio : m;
      }) as Vec3;
      const is = seen[name][property];
      if (property !== 'rotation_euler') return goal.map((v, i) => is[i] + (v - is[i]) * blend) as Vec3;
      return blend === 1 ? nearestEuler(goal, is) : mixEuler(is, nearestEuler(goal, is), blend);
    };
    const [rotation_euler, location, scale] = (['rotation_euler', 'location', 'scale'] as const).map(wanted);
    const keyed = under(name, { location, rotation_euler, scale });
    for (const property of ['rotation_euler', 'location', 'scale'] as const) {
      const path = normalPath(`pose.bones[${JSON.stringify(name)}].${property}`);
      const value = keyed[property];
      const is = motion[name][property];
      const refs = value.map((_v, index): ChannelRef => ({ target: 'OBJECT', path, index }));
      // a bone that never moves or grows needs no keys that say so
      const rest = property === 'scale' ? 1 : 0;
      const plain =
        property !== 'rotation_euler' &&
        value.every((v, i) => Math.abs(v - rest) < 1e-9 && Math.abs(is[i] - rest) < 1e-9);
      if (plain && !refs.some((r) => animated.has(channelKey(r)))) continue;
      keys.push(...refs.map((r) => ({ ...r, value: value[r.index] })));
    }
  }
  return { bones, keys };
}

/** Keys bones of a pose at a frame, and the pose before where it was not keyed. Gives how many bones it has. */
export function keyPose(
  doc: SceneDoc,
  to: ObjectData,
  pose: PoseChannels,
  names: readonly string[],
  at: number,
  o: PoseMix = {},
): number {
  const { bones, keys } = poseValues(doc, to, pose, names, at, o);
  if (!bones) return 0;
  keyPoseBefore(doc, to, keys, at);
  for (const k of keys) pasteKeys(doc, to, k, [plainKey(k.path, at, k.value)], at, at);
  return bones;
}

/** Puts keys on a channel of an object in place of those it has from `from` to `to`. */
export function pasteKeys(
  doc: SceneDoc,
  o: ObjectData,
  c: ChannelRef,
  keys: Keyframe[],
  from: number,
  to: number,
): void {
  const t = curveTarget(o, c)!;
  const old = doc.getFCurve(fcurveKey(t));
  let kept = inFrameOrder(old?.keyframes ?? []);
  if (old?.extrapolation === 'CYCLIC' && kept.length > 1) {
    const scene = doc.getScene();
    kept = unrollCycles(kept, Math.min(from, scene.frame_start), Math.max(to, scene.frame_end));
  }
  doc.setFCurve({
    ...(old ?? emptyCurve(t)),
    ...(old?.extrapolation === 'CYCLIC' ? { extrapolation: 'CONSTANT' as const } : {}),
    mute: false,
    keyframes: mergeKeys(
      kept.filter((k) => k.frame < from - EPS || k.frame > to + EPS),
      keys,
    ),
  });
}

// ------------------------------------------------------------------ retiming

interface Retime {
  from: number;
  to: number;
  newFrom: number;
  newTo: number;
  ripple: boolean;
}

function retimeMap(r: Retime): (f: number) => number {
  const k = (r.newTo - r.newFrom) / (r.to - r.from);
  const after = r.ripple ? r.newTo - r.to : 0;
  return (f) => (f < r.from - 1e-9 ? f : f > r.to + 1e-9 ? f + after : r.newFrom + (f - r.from) * k);
}

/** The first frame outside the stretch that the new stretch would run over, null when none is. */
function overrun(frames: readonly number[], r: Retime): number | null {
  for (const f of frames) {
    if (f < r.from - EPS && f >= r.newFrom - EPS) return f;
    if (!r.ripple && f > r.to + EPS && f <= r.newTo + EPS) return f;
  }
  return null;
}

function retimeCurve(doc: SceneDoc, fc: FCurve, r: Retime): FCurve {
  let keys = inFrameOrder(fc.keyframes);
  let { extrapolation } = fc;
  if (extrapolation === 'CYCLIC') {
    const scene = doc.getScene();
    keys = unrollCycles(keys, Math.min(r.from, scene.frame_start), Math.max(r.to, scene.frame_end));
    extrapolation = 'CONSTANT';
  }
  keys = withKeysAt(keys, [r.from, r.to]);
  const map = retimeMap(r);
  // a segment keeps its shape when the map moves both its ends by the same straight piece
  const rigid = (a: Keyframe, b: Keyframe) => {
    if (b.frame < r.from - EPS || a.frame > r.to + EPS) return true;
    if (b.frame <= r.from + EPS) return Math.abs(r.newFrom - r.from) < 1e-9;
    if (a.frame >= r.to - EPS) return r.ripple || Math.abs(r.newTo - r.to) < 1e-9;
    return true;
  };
  const modifiers = fc.modifiers?.map((m) => mapModifierTime(m, map, Number(m.params.frame_start ?? r.from)));
  const { modifiers: _m, ...rest } = fc;
  return {
    ...rest,
    extrapolation,
    keyframes: mapKeyTimes(keys, map, rigid),
    ...(modifiers ? { modifiers } : {}),
  };
}

// ------------------------------------------------------------------ shaking

interface ShakeParams {
  preset: ShakePreset;
  strength: number;
  seed: number;
  channels?: string[];
  time: ShakeTime;
}

/** Shakes one object; returns the channels shaken and the name of the strip that does it, if one does. */
function shakeObject(ctx: OperatorContext, o: ObjectData, p: ShakeParams, w: Warnings) {
  const { doc } = ctx;
  const entries =
    p.channels ??
    shakeChannels(p.preset, o.type === 'ARMATURE' ? 'ARMATURE' : o.type === 'LIGHT' ? 'LIGHT' : 'OTHER');
  if (p.preset === 'flicker' && !p.channels && o.type !== 'LIGHT')
    throw new OperatorError(
      `'${o.name}' is no light: name the 'channels' that shall flicker`,
      'INVALID_PARAMS',
    );
  const pick = pickChannels(entries, objectChannels(doc, o));
  const fs = new FrameState(doc, p.time.range?.[0] ?? doc.getScene().frame_start);
  const curves = new Map(objectCurves(doc, o).map((c) => [channelKey(c), c.fc]));
  const action = actionSource(doc);
  const track = `Shake ${p.preset}`;

  // what an earlier shake of the range left goes
  let removed = 0;
  for (const c of objectCurves(doc, o)) {
    if (!pick(c) || !c.fc.modifiers?.some((m) => isShake(m, p.time.range))) continue;
    const { modifiers, ...rest } = c.fc;
    const left = modifiers!.filter((m) => !isShake(m, p.time.range));
    const next: FCurve = left.length ? { ...rest, modifiers: left } : rest;
    doc.setFCurve(next);
    curves.set(channelKey(c), next);
    removed++;
  }
  const mine = tracksOf(o).find((t) => t.name === track);
  if (mine) {
    const [from, to] = p.time.range ?? [-Infinity, Infinity];
    const strips = mine.strips.filter((s) => {
      if (s.frame_start < from - EPS || s.frame_end > to + EPS) return true;
      removed++;
      return false;
    });
    if (strips.length < mine.strips.length) {
      const gone = mine.strips.filter((s) => !strips.includes(s)).map((s) => s.action);
      o = storeTracks(
        doc,
        o,
        tracksOf(o)
          .map((t) => (t.id === mine.id ? { ...t, strips } : t))
          .filter((t) => t.strips.length),
      );
      const used = new Set(
        doc.listObjects().flatMap((x) => tracksOf(x).flatMap((t) => t.strips.map((s) => s.action))),
      );
      for (const a of gone) if (!used.has(a)) doc.removeAction(a);
    }
  }
  if (!(p.strength > 0)) return { object: o.name, channels: 0, removed };

  const added: ActionChannel[] = [];
  const on: ChannelRef[] = [];
  for (const c of ownChannels(doc, o, pick)) {
    if (!canKey(o, c)) continue;
    const value = shownValue(doc, fs, o, c) ?? 0;
    const s = shakeOn(p.preset, c, value, !!p.channels);
    if (!s) continue;
    const name = channelKey(c);
    const mods: FModifierData[] = shakeModifiers(
      p.preset,
      { ...s, strength: s.strength * p.strength },
      p.time,
      `${o.name}:${name}`,
      p.seed,
    );
    on.push(c);
    const fc = curves.get(name);
    if (fc && livesOn({ ...c, fc })) doc.setFCurve({ ...fc, modifiers: [...(fc.modifiers ?? []), ...mods] });
    else if (playsClips(o.nla_tracks, action, (x) => channelKey(x) === name))
      added.push({ ...c, keyframes: [plainKey(c.path, 1, 0)], extrapolation: 'CONSTANT', modifiers: mods });
    else {
      const t = curveTarget(o, c)!;
      const start = p.time.range?.[0] ?? doc.getScene().frame_start;
      const stored = readChannel(objectBlock(doc, o, c)!, c.path, c.index) ?? value;
      doc.setFCurve({ ...emptyCurve(t), keyframes: [plainKey(c.path, start, stored)], modifiers: mods });
    }
  }
  if (!on.length)
    throw new OperatorError(
      `'${p.preset}' has nothing to shake on '${o.name}'${p.channels ? '' : ": name the 'channels'"}`,
      'INVALID_PARAMS',
    );
  let strip: string | undefined;
  if (added.length) {
    // played by strips: a clip that adds to them, on a track of its own
    const scene = doc.getScene();
    const [from, to] = p.time.range ?? [scene.frame_start, scene.frame_end];
    const shift = 1 - from;
    const a = storeAction(ctx, {
      name: freeName(new Set(doc.listActions().map((x) => x.name)), `${o.name} ${p.preset}`),
      channels: added.map((c) => ({
        ...c,
        modifiers: c.modifiers!.map((m) => mapModifierTime(m, (f) => f + shift, 0, shift)),
      })),
      frame_start: 1,
      frame_end: 1 + to - from,
      use_cyclic: false,
      ...rigOf(doc, o),
      tags: ['shake'],
      description: '',
    });
    let t = tracksOf(o).find((x) => x.name === track);
    if (!t) {
      t = defaultNlaTrack(newId(), track);
      o = storeTracks(doc, o, [...tracksOf(o), t]);
    }
    const placed = placeStrip(doc, o, a, { frame: from, track: t.id, blend_type: 'ADD', blend_in: 0 });
    strip = placed.strip.name;
    placed.warnings.forEach((x) => w.add(x));
  }
  return {
    object: o.name,
    channels: on.length,
    on: listChannels(on, 12),
    removed,
    ...(strip ? { strip } : {}),
  };
}

// ------------------------------------------------------------------ registration

export function registerKeyOperators(reg: OperatorRegistry): void {
  reg.register(
    defineOperator({
      id: 'anim.keyframes_edit',
      label: 'Edit Keyframes',
      description:
        'Change single keys of many curves in one step: move them in time (to_frame) and value, add them (a ' +
        'frame without a key gets one), remove them, set interpolation, easing, Bezier handles and the numbers ' +
        'of BACK and ELASTIC. With `action` the keys of a clip. Keys may trade places; a moved key replaces one ' +
        'that is not edited.',
      category: 'Animation',
      schema: z.object({
        keys: z.array(keyEdit).min(1).max(20_000),
        object: z
          .string()
          .optional()
          .describe('Object the curves are on; they then need no type and object name'),
        action: z.string().optional().describe('Clip whose keys are edited (name or id)'),
      }),
      execute(ctx, p) {
        const { doc } = ctx;
        let added = 0;
        let removed = 0;
        let curves = 0;
        const w = new Warnings(ctx);
        if (p.action !== undefined) {
          const a: ActionData = findAction(doc, p.action);
          const channels = [...a.channels];
          const groups = new Map<string, { ref: ChannelRef; edits: KeyEdit[] }>();
          for (const e of p.keys) {
            const ref = parseChannel(e.curve);
            if (!ref)
              throw new OperatorError(
                `'${e.curve}' is no channel: name it '<path>:<index>'`,
                'INVALID_PARAMS',
              );
            const g = groups.get(channelKey(ref)) ?? { ref, edits: [] };
            g.edits.push(e);
            groups.set(channelKey(ref), g);
          }
          for (const [key, { ref, edits }] of groups) {
            let i = channels.findIndex((c) => channelKey(c) === key);
            if (i < 0) {
              if (ref.target === 'OBJECT' && !isAnimatable('object', ref.path))
                throw new OperatorError(`'${channelName(ref)}' cannot be animated`, 'INVALID_PARAMS');
              i = channels.push({ ...ref, keyframes: [], extrapolation: 'CONSTANT' }) - 1;
            }
            const c = channels[i];
            if (c.samples)
              throw new OperatorError(
                `'${channelName(c)}' of '${a.name}' holds a value a frame, no keys: give it keys with action.update`,
                'INVALID_PARAMS',
              );
            const r = editKeys(c.keyframes, edits, c.path, `'${channelName(c)}'`);
            channels[i] = { ...c, keyframes: r.keys };
            added += r.added;
            removed += r.removed;
            curves++;
          }
          const left = channels.filter((c) => c.samples || c.keyframes.length);
          if (!left.length) throw new OperatorError(`Nothing would be left of '${a.name}'`, 'INVALID_PARAMS');
          doc.updateAction(a.id, { channels: left });
          const late = left
            .flatMap((c) => c.keyframes)
            .filter((k) => k.frame > a.frame_end + EPS || k.frame < a.frame_start - EPS);
          if (late.length)
            w.add(
              `${late.length} key(s) lie outside the range of '${a.name}' (${round3(a.frame_start)} to ${round3(a.frame_end)}): action.update {"from", "to"} widens it`,
            );
          return {
            action: a.name,
            curves,
            edited: p.keys.length - added - removed,
            added,
            removed,
            ...w.result,
          };
        }
        const object = p.object !== undefined ? findObject(ctx, p.object) : null;
        const groups = new Map<string, { fc: FCurve; edits: KeyEdit[] }>();
        const names = new Map<string, FCurve>();
        for (const e of p.keys) {
          let fc = names.get(e.curve);
          if (!fc) names.set(e.curve, (fc = namedCurve(ctx, e.curve, object)));
          const g = groups.get(fcurveKey(fc)) ?? { fc, edits: [] };
          g.edits.push(e);
          groups.set(fcurveKey(fc), g);
        }
        const touched = new Set<string>();
        for (const { fc, edits } of groups.values()) {
          const r = editKeys(fc.keyframes, edits, fc.path, `'${fc.path}:${fc.index}'`);
          storeCurve(doc, { ...fc, keyframes: r.keys });
          added += r.added;
          removed += r.removed;
          curves++;
          if (fc.target_type === 'object') touched.add(fc.target_id);
        }
        for (const id of touched) if (doc.getObject(id)?.nla_tracks) warnHidden(ctx, w, id);
        return { curves, edited: p.keys.length - added - removed, added, removed, ...w.result };
      },
    }),
  );
  reg.register(
    defineOperator({
      id: 'anim.interpolation_type',
      label: 'Set Interpolation',
      description:
        'Set how the keys of objects lead to the next one: all keys, or those of some channels in a range. BACK ' +
        'overshoots, BOUNCE bounces, ELASTIC swings; EXPO, CIRC, QUINT … ease harder than SINE and QUAD.',
      category: 'Animation',
      schema: z.object({
        type: z.enum(KEY_INTERPOLATIONS).default('BEZIER'),
        easing: z.enum(KEY_EASINGS).optional().describe('At which end an easing equation acts'),
        handles: z.enum(KEYFRAME_HANDLE_TYPES).optional().describe('Handles of the keys (BEZIER)'),
        objects: objectRefs,
        channels: channelsParam("Default: all the object's own keys"),
        from: frameNumber.optional().describe('Only keys from this frame on'),
        to: frameNumber.optional().describe('Only keys up to this frame'),
      }),
      execute(ctx, p) {
        let n = 0;
        const objects = p.objects?.length
          ? findObjects(ctx, p.objects)
          : ctx.state.selectedIds.map((id) => ctx.doc.getObject(id)).filter((o) => o !== null);
        for (const o of objects) {
          const pick = p.channels?.length ? pickChannels(p.channels, objectChannels(ctx.doc, o)) : null;
          for (const c of objectCurves(ctx.doc, o)) {
            if (pick ? !pick(c) : c.target !== 'OBJECT') continue;
            const keys = inFrameOrder(c.fc.keyframes);
            const next = keys.map((k, i) => {
              if (k.frame < (p.from ?? -Infinity) - EPS || k.frame > (p.to ?? Infinity) + EPS) return k;
              n++;
              const out: Keyframe = {
                ...(p.handles === 'FREE' || p.handles === 'ALIGNED' ? freezeHandles(keys, i) : k),
              };
              out.interpolation = p.type;
              if (p.easing) out.easing = p.easing;
              if (p.handles) {
                out.handle_left_type = out.handle_right_type = p.handles;
                if (p.handles !== 'FREE' && p.handles !== 'ALIGNED') {
                  delete out.handle_left;
                  delete out.handle_right;
                }
              }
              return out;
            });
            ctx.doc.setFCurve({ ...c.fc, keyframes: next });
          }
        }
        return { keys: n };
      },
    }),
  );
  reg.register(
    defineOperator({
      id: 'anim.keys_copy',
      label: 'Copy Keys',
      description:
        'Copy what an object’s keys do between two frames to another time, to other objects, or both; mirrored ' +
        'left to right, backwards, several times in a row, or going on from where the object is then (`offset`: ' +
        'a step that travels). Keys that are in the way there are replaced. For an armature: its pose unless ' +
        '`channels` says otherwise.',
      category: 'Animation',
      schema: z.object({
        object: objectRef,
        from: frameNumber.describe('First frame to copy'),
        to: frameNumber.describe('Last frame to copy'),
        frame: frameNumber
          .optional()
          .describe('Where the copy starts (default: the same frame, for other objects)'),
        to_objects: z
          .array(z.string())
          .max(200)
          .optional()
          .describe('Objects that get the keys (default: the object itself)'),
        channels: channelsParam("Default: 'pose' for an armature, 'all' for others"),
        mirror: z.boolean().default(false).describe('Swap the left and the right side of the body'),
        reverse: z.boolean().default(false).describe('Backwards'),
        times: z.number().int().min(1).max(500).default(1).describe('How often, one after the other'),
        offset: z
          .boolean()
          .default(false)
          .describe("The object's own location, rotation and scale go on from the value they have there"),
      }),
      execute(ctx, p) {
        const { doc } = ctx;
        const o = findObject(ctx, p.object);
        if (p.to < p.from) throw new OperatorError("'to' must not be before 'from'", 'INVALID_PARAMS');
        if (p.frame === undefined && !p.to_objects?.length)
          throw new OperatorError("Say where the copy goes: 'frame', 'to_objects' or both", 'INVALID_PARAMS');
        const span = p.to - p.from;
        if (p.times > 1 && !(span > 0))
          throw new OperatorError('One frame cannot repeat: copy a range', 'INVALID_PARAMS');
        const w = new Warnings(ctx);
        const frame = p.frame ?? p.from;
        const pick = pickChannels(p.channels, objectChannels(doc, o), defaultClipChannels(o));
        const curves = objectCurves(doc, o).filter((c) => livesOn(c) && pick(c));
        if (!curves.length)
          throw new OperatorError(
            `'${o.name}' has no keys on ${(p.channels ?? defaultClipChannels(o)).join(', ')}`,
            'INVALID_PARAMS',
          );
        if (p.mirror) w.add(mirrorWarning(doc, o, curves));
        if (curves.some((c) => c.fc.modifiers?.length))
          w.add('Shakes and other modifiers of the curves are not copied');
        const pieces = curves.map((c) => {
          let keys = rangeKeys(c.fc, p.from, p.to);
          if (p.reverse && span > 0) keys = reverseKeys(keys, p.from, p.to);
          const m = p.mirror
            ? mirrorKeys({ path: c.path, index: c.index, keyframes: keys })
            : { path: c.path, index: c.index, keyframes: keys };
          return { target: c.target, path: normalPath(m.path), index: m.index, keys: m.keyframes };
        });
        const end = frame + span * p.times;
        const objects = p.to_objects?.length ? findObjects(ctx, p.to_objects) : [o];
        const result = objects.map((to) => {
          const missing = new Set(
            missingChannels(doc, to, { channels: pieces as unknown as ActionChannel[] }).map(channelKey),
          );
          const fit = pieces.filter((c) => !missing.has(channelKey(c)));
          if (!fit.length)
            throw new OperatorError(`'${to.name}' has none of these channels`, 'INVALID_PARAMS');
          if (missing.size) w.add(`'${to.name}' lacks ${missing.size} of the ${pieces.length} channels`);
          const at = new FrameState(doc, frame);
          keyPoseBefore(doc, to, fit, frame);
          let n = 0;
          for (const c of fit) {
            const onward =
              p.offset && c.target === 'OBJECT' && /^(location|rotation_euler|scale)$/.test(c.path);
            let keys = c.keys;
            if (onward) {
              const now = shownValue(doc, at, to, c) ?? keys[0].value;
              keys = repeatOnward(mapKeyValues(keys, 1, now - keys[0].value), p.times);
            } else if (p.times > 1)
              keys = keys.length > 1 ? unrollCycles(keys, p.from, p.from + span * p.times) : keys;
            keys = openEnds(keys.map((k) => ({ ...k, frame: k.frame + frame - p.from })));
            pasteKeys(doc, to, c, keys, frame, end);
            n += keys.length;
          }
          if (to.nla_tracks) warnHidden(ctx, w, to.id);
          return { object: to.name, curves: fit.length, keys: n };
        });
        return { from: round3(frame), to: round3(end), objects: result, ...w.result };
      },
    }),
  );
  reg.register(
    defineOperator({
      id: 'pose.copy',
      label: 'Copy Pose',
      description:
        'Key the pose an armature shows at one frame at another frame, on other armatures, or on the other side ' +
        'of the body (mirror), all of it or by a share (`blend`) mixed with the pose that is there. Only bones ' +
        'both have; hips move by the ratio of the bodies’ sizes. The object’s own place and heading stay.',
      category: 'Animation',
      schema: z.object({
        object: objectRef.describe('Armature that shows the pose'),
        frame: frameNumber.optional().describe('Frame of the pose (default: the current one)'),
        to_frame: frameNumber.optional().describe('Frame to key it at (default: the same)'),
        to_objects: z
          .array(z.string())
          .max(200)
          .optional()
          .describe('Armatures that get it (default: the same one)'),
        bones: z
          .array(z.string())
          .max(500)
          .optional()
          .describe('Only these bones of the pose (default: all)'),
        mirror: z.boolean().default(false).describe('Swap the left and the right side of the body'),
        blend: z
          .number()
          .min(0)
          .max(2)
          .default(1)
          .describe('How much of it: 0.5 is halfway from the pose there'),
      }),
      execute(ctx, p) {
        const { doc } = ctx;
        const o = findObject(ctx, p.object);
        if (o.type !== 'ARMATURE') throw new OperatorError(`'${o.name}' is no armature`, 'INVALID_PARAMS');
        const frame = p.frame ?? ctx.state.frame;
        const at = p.to_frame ?? frame;
        if (p.to_frame === undefined && !p.to_objects?.length && !p.mirror)
          throw new OperatorError(
            "Say where the pose goes: 'to_frame', 'to_objects' or 'mirror'",
            'INVALID_PARAMS',
          );
        const pose = new FrameState(doc, frame).posedBones(o.id);
        const unknown = (p.bones ?? []).filter((b) => !pose[b]);
        if (unknown.length)
          throw new OperatorError(
            `'${o.name}' has no bone ${nameList(unknown, 5)}. It has ${nameList(Object.keys(pose), 60)}`,
            'NOT_FOUND',
          );
        const names = p.bones?.length ? p.bones : Object.keys(pose);
        const w = new Warnings(ctx);
        if (p.mirror)
          w.add(
            mirrorWarning(
              doc,
              o,
              names.map((b) => ({ path: `pose.bones[${JSON.stringify(b)}].location` })),
            ),
          );
        const size = rigOf(doc, o).rig_size;
        const objects = p.to_objects?.length ? findObjects(ctx, p.to_objects) : [o];
        const result = objects.map((to) => {
          if (to.type !== 'ARMATURE')
            throw new OperatorError(`'${to.name}' is no armature`, 'INVALID_PARAMS');
          const own = rigOf(doc, to).rig_size;
          const bones = keyPose(doc, to, pose, names, at, {
            ratio: size && own ? own / size : 1,
            mirror: p.mirror,
            blend: p.blend,
          });
          if (!bones) throw new OperatorError(`'${to.name}' has none of these bones`, 'INVALID_PARAMS');
          if (to.nla_tracks) warnHidden(ctx, w, to.id);
          return { object: to.name, bones };
        });
        return { frame: at, objects: result, ...w.result };
      },
    }),
  );
  reg.register(
    defineOperator({
      id: 'anim.tween',
      label: 'Tween',
      description:
        'Key a pose between the pose before and the pose after a frame: `bias` 0.5 is the middle, 0.8 is close ' +
        'to the coming pose, below 0 anticipates, above 1 overshoots. The three angles of a rotation turn ' +
        'together, the short way.',
      category: 'Animation',
      schema: z.object({
        objects: objectRefs,
        frame: frameNumber.optional().describe('Frame to key (default: the current one)'),
        bias: z.number().min(-2).max(3).default(0.5).describe('0 is the pose before, 1 the pose after'),
        channels: channelsParam('Default: everything keyed'),
      }),
      execute(ctx, p) {
        const { doc } = ctx;
        const frame = p.frame ?? ctx.state.frame;
        const result = findObjects(ctx, p.objects).map((o) => {
          const pick = pickChannels(p.channels, objectChannels(doc, o));
          const groups = new Map<string, ObjectCurve[]>();
          for (const c of objectCurves(doc, o)) {
            if (!livesOn(c) || !pick(c)) continue;
            const k = `${c.target}:${normalPath(c.path)}`;
            groups.set(k, [...(groups.get(k) ?? []), c]);
          }
          let keys = 0;
          let before = Infinity;
          let after = -Infinity;
          for (const curves of groups.values()) {
            // the poses on both sides of this property, whichever of its curves holds them
            let a = -Infinity;
            let b = Infinity;
            for (const { fc } of curves)
              for (const k of fc.keyframes)
                if (k.frame < frame - EPS) a = Math.max(a, k.frame);
                else if (k.frame > frame + EPS) b = Math.min(b, k.frame);
            if (!Number.isFinite(a) || !Number.isFinite(b)) continue;
            before = Math.min(before, a);
            after = Math.max(after, b);
            const at = (c: ObjectCurve, f: number) =>
              curveValue({ keyframes: c.fc.keyframes, extrapolation: c.fc.extrapolation }, f)!;
            const values = new Map(curves.map((c) => [c, at(c, a) + (at(c, b) - at(c, a)) * p.bias]));
            for (const triple of angleTriples(curves)) {
              const mixed = mixEuler(
                triple.map((c) => at(c, a)) as Vec3,
                triple.map((c) => at(c, b)) as Vec3,
                p.bias,
              );
              triple.forEach((c, i) => values.set(c, mixed[i]));
            }
            for (const [c, v] of values) {
              doc.setFCurve({ ...c.fc, keyframes: mergeKeys(c.fc.keyframes, [plainKey(c.path, frame, v)]) });
              keys++;
            }
          }
          if (!keys)
            throw new OperatorError(
              `'${o.name}' has no keys on both sides of frame ${frame}${p.channels ? ' on these channels' : ''}`,
              'INVALID_PARAMS',
            );
          return { object: o.name, keys, between: [round3(before), round3(after)] };
        });
        return { frame, objects: result };
      },
    }),
  );
  reg.register(
    defineOperator({
      id: 'anim.keys_retime',
      label: 'Retime Keys',
      description:
        'Stretch, squeeze or move a stretch of time of objects: their keys, the ranges of their shakes and their ' +
        'strips together, so that the feet of a walk stay planted. Give `scale`, or `new_from` and `new_to`. ' +
        '`ripple` moves everything after it along; without it later keys stay, and a stretch that would run ' +
        'over them is refused. The motion keeps its shape; only its timing changes.',
      category: 'Animation',
      schema: z.object({
        objects: objectRefs,
        from: frameNumber.describe('First frame of the stretch'),
        to: frameNumber.describe('Last frame of the stretch'),
        scale: z
          .number()
          .min(0.01)
          .max(100)
          .optional()
          .describe('Time taken: 2 is half as fast, 0.5 twice as fast'),
        new_from: frameNumber.optional().describe('New first frame (default: the same)'),
        new_to: frameNumber.optional().describe('New last frame'),
        ripple: z.boolean().default(false).describe('Move what comes after by as much as the end moves'),
        channels: channelsParam(
          'Default: everything, strips included; named channels leave the strips alone',
        ),
      }),
      execute(ctx, p) {
        const { doc } = ctx;
        if (!(p.to > p.from)) throw new OperatorError("'to' must lie after 'from'", 'INVALID_PARAMS');
        if (p.scale === undefined && p.new_from === undefined && p.new_to === undefined)
          throw new OperatorError("Give 'scale', or 'new_from' and 'new_to'", 'INVALID_PARAMS');
        if (p.scale !== undefined && p.new_to !== undefined)
          throw new OperatorError(
            "'scale' and 'new_to' both say where the end goes: give one",
            'INVALID_PARAMS',
          );
        const newFrom = p.new_from ?? p.from;
        const newTo = p.new_to ?? newFrom + (p.to - p.from) * (p.scale ?? 1);
        if (!(newTo > newFrom))
          throw new OperatorError(
            `The stretch would end (${newTo}) before it starts (${newFrom})`,
            'INVALID_PARAMS',
          );
        const r: Retime = { from: p.from, to: p.to, newFrom, newTo, ripple: p.ripple };
        const map = retimeMap(r);
        const w = new Warnings(ctx);
        const data = new Set<string>();
        const result = findObjects(ctx, p.objects).map((o) => {
          const pick: ChannelPicker = pickChannels(p.channels, objectChannels(doc, o));
          const curves = objectCurves(doc, o).filter((c) => c.fc.keyframes.length && pick(c));
          const strips = !p.channels?.length ? tracksOf(o) : [];
          const at = overrun(
            curves.flatMap((c) =>
              c.fc.extrapolation === 'CYCLIC' ? [] : c.fc.keyframes.map((k) => k.frame),
            ),
            r,
          );
          if (at !== null)
            throw new OperatorError(
              at < r.from
                ? `'${o.name}' has keys at frame ${round3(at)}, before the stretch, where it would now begin (${round3(newFrom)}): start later, or take them in with 'from'`
                : `'${o.name}' has keys at frame ${round3(at)}, which the stretch would run over (it would end at ${round3(newTo)}): set 'ripple' to move them along`,
              'INVALID_PARAMS',
            );
          let keys = 0;
          for (const c of curves) {
            // data two of the objects share moves once
            if (data.has(fcurveKey(c.fc))) continue;
            data.add(fcurveKey(c.fc));
            if (c.fc.extrapolation === 'CYCLIC')
              w.add(`Repeating keys of '${o.name}' were written out over the scene's range`);
            const next = retimeCurve(doc, c.fc, r);
            keys += next.keyframes.filter(
              (k) => k.frame >= newFrom - EPS && (p.ripple || k.frame <= newTo + EPS),
            ).length;
            doc.setFCurve(next);
          }
          let moved = 0;
          if (strips.length) {
            const next = mapTracksTime(strips, map, [r.from, r.to]);
            for (const t of next)
              for (const s of t.strips) {
                const { fit, by } = stripFit(t, s);
                if (fit === 'BLOCKED' || (fit === 'OVERLAPS' && !p.ripple && newlyOver(strips, s.id, by!.id)))
                  throw new OperatorError(
                    `Strip '${s.name}' of '${o.name}' would run over '${by!.name}': set 'ripple' to move what comes after along`,
                    'INVALID_PARAMS',
                  );
              }
            moved = next.reduce((n, t) => n + t.strips.filter((s) => s.frame_end > newFrom).length, 0);
            storeTracks(doc, o, next);
          }
          return { object: o.name, curves: curves.length, keys, ...(moved ? { strips: moved } : {}) };
        });
        if (!result.some((x) => x.curves || x.strips))
          throw new OperatorError('Nothing is keyed there', 'INVALID_PARAMS');
        return { from: round3(newFrom), to: round3(newTo), objects: result, ...w.result };
      },
    }),
  );
  reg.register(
    defineOperator({
      id: 'anim.loop',
      label: 'Make Loop',
      description:
        'Make a stretch of an object’s keys, or a clip, repeat without a jolt: the gap between its end and its ' +
        'start is spread over the last `blend` frames, both ends get one speed, and the curves then repeat for ' +
        'ever. Keys outside the stretch go. Of an armature only the pose, unless `channels` says otherwise.',
      category: 'Animation',
      schema: z.object({
        objects: objectRefs,
        action: z.string().optional().describe('Loop this clip instead of objects (name or id)'),
        from: frameNumber.optional().describe('First frame (default: the first key; of a clip its start)'),
        to: frameNumber
          .optional()
          .describe('Last frame, which shows the same as the first (default: the last key)'),
        channels: channelsParam("Default: 'pose' for an armature, everything for others and for clips"),
        blend: z
          .number()
          .min(0)
          .max(100_000)
          .optional()
          .describe('Frames over which the gap closes (default: a quarter of the length)'),
      }),
      execute(ctx, p) {
        const { doc } = ctx;
        const w = new Warnings(ctx);
        const span = (from: number, to: number) => {
          if (!(to > from))
            throw new OperatorError(
              `A loop needs a length: it would go from ${from} to ${to}`,
              'INVALID_PARAMS',
            );
          return Math.min(to - from, p.blend ?? (to - from) / 4);
        };
        if (p.action !== undefined) {
          const a = findAction(doc, p.action);
          const from = p.from ?? a.frame_start;
          const to = p.to ?? a.frame_end;
          const blend = span(from, to);
          const pick = pickChannels(p.channels, actionChannels(a));
          const sampled = a.channels.filter((c) => c.samples && pick(c));
          if (sampled.length)
            throw new OperatorError(
              `'${a.name}' holds a value a frame, no keys: play it with nla.strip_add and nla.bake it into keys first`,
              'INVALID_PARAMS',
            );
          let gap = 0;
          const channels = a.channels.map((c) => {
            if (!pick(c)) return c;
            const r = closeLoop(c, from, to, blend, isAngle(c.path) ? TURN : 0);
            gap = Math.max(gap, Math.abs(r.gap));
            return { ...c, keyframes: r.keyframes };
          });
          doc.updateAction(a.id, { channels, frame_start: from, frame_end: to, use_cyclic: true });
          return {
            action: a.name,
            from: round3(from),
            to: round3(to),
            length: round3(to - from),
            closed_gap: round3(gap),
          };
        }
        const result = findObjects(ctx, p.objects).map((o) => {
          const pick = pickChannels(p.channels, objectChannels(doc, o), defaultClipChannels(o));
          const curves = objectCurves(doc, o).filter((c) => livesOn(c) && pick(c));
          if (!curves.length) throw new OperatorError(`'${o.name}' has no keys to loop`, 'INVALID_PARAMS');
          const all = curves.flatMap((c) => [c.fc.keyframes[0].frame, c.fc.keyframes.at(-1)!.frame]);
          const from = p.from ?? all.reduce((x, y) => Math.min(x, y));
          const to = p.to ?? all.reduce((x, y) => Math.max(x, y));
          const blend = span(from, to);
          let gap = 0;
          for (const c of curves) {
            const r = closeLoop(c.fc, from, to, blend, isAngle(c.path) ? TURN : 0);
            gap = Math.max(gap, Math.abs(r.gap));
            doc.setFCurve({ ...c.fc, keyframes: r.keyframes, extrapolation: 'CYCLIC' });
          }
          if (curves.some((c) => c.fc.modifiers?.some((m) => m.type === 'NOISE')))
            w.add(`Shakes on '${o.name}' repeat with the loop and may jump at its seam`);
          return {
            object: o.name,
            curves: curves.length,
            from: round3(from),
            to: round3(to),
            length: round3(to - from),
            closed_gap: round3(gap),
          };
        });
        return { objects: result, ...w.result };
      },
    }),
  );
  reg.register(
    defineOperator({
      id: 'anim.step',
      label: 'Animate on Twos',
      description:
        'Hold each pose of objects for `step` frames, as drawn animation does: 2 is on twos, 3 on threes, 1 on ' +
        'every frame. Keys and strips stay as they are; cameras are best left on ones.',
      category: 'Animation',
      schema: z.object({
        objects: objectRefs,
        step: z.number().int().min(1).max(24).default(2).describe('Frames each pose is held'),
      }),
      execute(ctx, p) {
        const objects = findObjects(ctx, p.objects);
        for (const o of objects)
          if (p.step > 1) ctx.doc.updateObject(o.id, { anim_step: p.step });
          else ctx.doc.clearFields('objects', o.id, ['anim_step']);
        return { step: p.step, objects: objects.map((o) => o.name) };
      },
    }),
  );
  reg.register(
    defineOperator({
      id: 'anim.noise',
      label: 'Shake',
      description:
        'Shake, tremble, sway or flicker any channels of objects for a time: handheld (a camera on a shoulder), ' +
        'rumble (an engine), earthquake, impact (a blow that dies away), tremble (cold, fear), alive (the unrest ' +
        'of a body standing still), sway (a tree, a lamp), float (adrift), flicker (a flame; on lights). It goes ' +
        'over the keys without changing them, the same at every playback. Again on the same range replaces it; ' +
        'strength 0 takes it away.',
      category: 'Animation',
      schema: z.object({
        objects: objectRefs,
        preset: z.enum(SHAKES).default('handheld'),
        strength: z
          .number()
          .min(0)
          .max(100)
          .default(1)
          .describe('Times the size of the preset; 0 removes the shake'),
        speed: z.number().min(0.05).max(20).default(1).describe('Times its frequency'),
        channels: channelsParam('Default: what the preset is made for'),
        from: frameNumber.optional().describe('First frame (default: always)'),
        to: frameNumber.optional().describe('Last frame'),
        fade_in: z
          .number()
          .min(0)
          .max(10_000)
          .optional()
          .describe('Frames to grow over (default: a few; impact at once)'),
        fade_out: z
          .number()
          .min(0)
          .max(10_000)
          .optional()
          .describe('Frames to die away over (default: a few)'),
        seed: z.number().int().min(0).max(1_000_000).default(0).describe('Another number, another pattern'),
      }),
      execute(ctx, p) {
        const scene = ctx.doc.getScene();
        const bounded = p.from !== undefined || p.to !== undefined || p.preset === 'impact';
        const from = p.from ?? scene.frame_start;
        const to =
          p.to ??
          (p.preset === 'impact' && p.from !== undefined
            ? from + Math.round(scene.fps * 0.8)
            : scene.frame_end);
        if (bounded && !(to > from))
          throw new OperatorError(`'to' (${to}) must lie after 'from' (${from})`, 'INVALID_PARAMS');
        const few = Math.min(Math.round(scene.fps / 4), (to - from) / 3);
        const time: ShakeTime = {
          fps: scene.fps,
          speed: p.speed,
          range: bounded ? [from, to] : null,
          fadeIn: p.fade_in ?? (p.preset === 'impact' ? 0 : few),
          fadeOut: p.fade_out ?? few,
        };
        if (bounded && time.fadeIn + time.fadeOut > to - from + 1e-6)
          throw new OperatorError(
            `The fades are longer than the ${to - from} frames it lasts`,
            'INVALID_PARAMS',
          );
        const w = new Warnings(ctx);
        const objects = findObjects(ctx, p.objects).map((o) => shakeObject(ctx, o, { ...p, time }, w));
        return { preset: p.preset, ...(bounded ? { from, to } : { always: true }), objects, ...w.result };
      },
    }),
  );
}

/** Whether two strips did not lie over each other before. */
function newlyOver(tracks: ReturnType<typeof tracksOf>, a: string, b: string): boolean {
  const all = tracks.flatMap((t) => t.strips);
  const [x, y] = [all.find((s) => s.id === a), all.find((s) => s.id === b)];
  return !x || !y || x.frame_end <= y.frame_start + EPS || y.frame_end <= x.frame_start + EPS;
}
