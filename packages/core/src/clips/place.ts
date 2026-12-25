import type { SceneDoc } from '../doc/scene-doc';
import type { ActionData, NlaBlend, NlaStripData, NlaTrackData, ObjectData } from '../doc/types';
import { defaultNlaStrip, defaultNlaTrack } from '../doc/film-defaults';
import { readChannel } from '../anim/properties';
import { fcurveKey } from '../doc/scene-doc';
import { OperatorError } from '../operators/context';
import { getShots } from '../desk/shots';
import { newId } from '../util/id';
import { actionFromFCurves, channelKey, livesOn, rigOf, tracksOf, type ActionInit } from './action';
import { clipDataBlock, listChannels, objectCurves, type ChannelPicker, type ObjectCurve } from './channels';
import { hiddenChannels, hiddenWarning } from './hidden';
import { freeName, freeStripName, storeTracks } from './lookup';
import { shiftStrip, stripFit, stripRound, withStripLength } from './strips';
import { actionChannelValue } from '../anim/nla';

/*
 * Putting clips on objects: where a new strip goes, how it fades, and turning keys into strips. Other
 * departments call placeStrip and pushDownKeys; the operators nla.strip_add and nla.push_down are these.
 */

export const OWN_KEYS = ['KEEP', 'PUSH_DOWN', 'REMOVE'] as const;

export interface PlaceStripOptions {
  /** Scene frame it starts at. */
  frame: number;
  name?: string;
  /** Track id; absent: the top track when there is room, else a new one on top. */
  track?: string;
  repeat?: number;
  /** Repeat until this frame; overrides `repeat`. */
  until?: number;
  scale?: number;
  action_from?: number;
  action_to?: number;
  blend_type?: NlaBlend;
  influence?: number;
  blend_in?: number;
  blend_out?: number;
  extrapolation?: NlaStripData['extrapolation'];
  reverse?: boolean;
  /** What to do with the object's own keys on the clip's channels. */
  own_keys?: (typeof OWN_KEYS)[number];
}

export interface PlacedStrip {
  object: ObjectData;
  track: NlaTrackData;
  strip: NlaStripData;
  warnings: string[];
}

/** How many times a strip repeats to end at a frame. */
export function repeatsUntil(s: NlaStripData, until: number): number {
  const round = stripRound(s);
  if (!(until > s.frame_start))
    throw new OperatorError(
      `'until' (${until}) must lie after the strip's start (${s.frame_start})`,
      'INVALID_PARAMS',
    );
  if (!(round > 0)) throw new OperatorError('A clip of one frame has no length to repeat', 'INVALID_PARAMS');
  return (until - s.frame_start) / round;
}

/** What changes how a strip plays; what is left out stays. */
export interface StripTiming {
  /** Where it starts. */
  frame?: number;
  /** The part of its clip it plays. */
  action_from?: number;
  action_to?: number;
  repeat?: number;
  /** Instead of repeat: it goes on until this frame. */
  until?: number;
  scale?: number;
  blend_in?: number;
  blend_out?: number;
}

/** A strip played in another way: its end follows, and fades nobody asked for shrink with it. */
export function retimedStrip(strip: NlaStripData, p: StripTiming): NlaStripData {
  let s = { ...strip };
  if (p.frame !== undefined) s = shiftStrip(s, p.frame - s.frame_start);
  if (p.action_from !== undefined) s.action_frame_start = p.action_from;
  if (p.action_to !== undefined) s.action_frame_end = p.action_to;
  if (p.repeat !== undefined) s.repeat = p.repeat;
  if (p.scale !== undefined) s.scale = p.scale;
  if (p.until !== undefined) s.repeat = repeatsUntil(s, p.until);
  if ([p.repeat, p.until, p.scale, p.action_from, p.action_to].some((v) => v !== undefined))
    s = withStripLength(s);
  if (p.blend_in !== undefined) s.blend_in = p.blend_in;
  if (p.blend_out !== undefined) s.blend_out = p.blend_out;
  const len = s.frame_end - s.frame_start;
  const fades = s.blend_in + s.blend_out;
  if (fades > len && p.blend_in === undefined && p.blend_out === undefined) {
    s.blend_in *= len / fades;
    s.blend_out *= len / fades;
  }
  return s;
}

/** The size of an armature against that of the one a clip was made on (NlaStripData.location_scale). */
function sizeRatio(doc: SceneDoc, o: ObjectData, a: Pick<ActionData, 'rig_size'>): number | undefined {
  const own = rigOf(doc, o).rig_size;
  if (!own || !a.rig_size) return undefined;
  const k = own / a.rig_size;
  return Math.abs(k - 1) > 0.01 ? k : undefined;
}

/** Channels of a clip an object does not have. */
export function missingChannels(doc: SceneDoc, o: ObjectData, a: Pick<ActionData, 'channels'>) {
  const data = clipDataBlock(doc, o);
  return a.channels.filter((c) => {
    const block = c.target === 'OBJECT' ? (o as unknown as Record<string, unknown>) : data;
    return !block || readChannel(block, c.path, c.index) === undefined;
  });
}

/** How different two clips' poses are where one ends and the other starts (radians, metres). */
function poseGap(before: { strip: NlaStripData; action: ActionData }, a: ActionData, at: number): number {
  const ends = new Map(before.action.channels.map((c) => [channelKey(c), c]));
  const end = before.strip.use_reverse ? before.strip.action_frame_start : before.strip.action_frame_end;
  let gap = 0;
  for (const c of a.channels) {
    const e = ends.get(channelKey(c));
    if (!e) return 1;
    gap = Math.max(
      gap,
      Math.abs((actionChannelValue(a, c, at) ?? 0) - (actionChannelValue(before.action, e, end) ?? 0)),
    );
  }
  return gap;
}

/** Puts a clip on an object's tracks and stores them. */
export function placeStrip(
  doc: SceneDoc,
  object: ObjectData,
  a: ActionData,
  opts: PlaceStripOptions,
): PlacedStrip {
  let o = object;
  const warnings: string[] = [];
  const missing = missingChannels(doc, o, a);
  if (missing.length === a.channels.length)
    throw new OperatorError(
      `'${o.name}' has none of what '${a.name}' moves (${listChannels(a.channels)})${a.skeleton ? ': it was recorded on a skeleton of its own, mocap.retarget carries it over' : a.rig ? `: it was made for a ${a.rig} rig` : ''}`,
      'INVALID_PARAMS',
    );
  if (missing.length)
    warnings.push(`'${o.name}' has no ${listChannels(missing)}: that part of '${a.name}' does nothing`);

  const own = opts.own_keys ?? 'KEEP';
  if (own !== 'KEEP') {
    const played = new Set(a.channels.map(channelKey));
    const curves = objectCurves(doc, o).filter((c) => livesOn(c) && played.has(channelKey(c)));
    if (curves.length && own === 'PUSH_DOWN') {
      // whole objects or whole bones, so that nothing of a pose is left behind on top
      const paths = new Set(curves.map((c) => `${c.target}:${c.path}`));
      // below the track the strip goes on, else it would go on hiding it
      const at = opts.track !== undefined ? tracksOf(o).findIndex((t) => t.id === opts.track) : -1;
      const pushed = pushDownKeys(doc, o, {
        pick: (c) => paths.has(`${c.target}:${c.path}`),
        ...(at >= 0 ? { index: at } : {}),
      });
      o = pushed.object;
      warnings.push(...pushed.warnings);
    } else for (const c of curves) doc.removeFCurve(fcurveKey(c.fc));
    o = doc.getObject(o.id)!;
  }

  let tracks = tracksOf(o);
  const first = opts.action_from ?? a.frame_start;
  const last = opts.action_to ?? a.frame_end;
  if (last < first) throw new OperatorError("'action_to' lies before 'action_from'", 'INVALID_PARAMS');
  let s: NlaStripData = withStripLength({
    ...defaultNlaStrip(newId(), freeStripName(tracks, opts.name ?? a.name), a.id),
    frame_start: opts.frame,
    action_frame_start: first,
    action_frame_end: last,
    scale: opts.scale ?? 1,
    repeat: opts.repeat ?? 1,
    use_reverse: opts.reverse ?? false,
    blend_type: opts.blend_type ?? 'REPLACE',
    influence: opts.influence ?? 1,
    blend_out: opts.blend_out ?? 0,
  });
  const ratio = sizeRatio(doc, o, a);
  if (ratio) s.location_scale = ratio;
  if (opts.until !== undefined) s = withStripLength({ ...s, repeat: repeatsUntil(s, opts.until) });

  let track = opts.track !== undefined ? tracks.find((t) => t.id === opts.track) : tracks.at(-1);
  if (opts.track !== undefined && track) checkFit(track, s);
  else if (!track || track.mute || stripFit(track, s).fit !== 'FREE') track = undefined;
  if (!track) {
    track = defaultNlaTrack(newId(), freeName(new Set(tracks.map((t) => t.name)), a.name));
    tracks = [...tracks, track];
  }
  const lowest = tracks[0].id === track.id;
  s.extrapolation = opts.extrapolation ?? (lowest && s.blend_type === 'REPLACE' ? 'HOLD' : 'NOTHING');

  // what plays right before it on its track
  const len = s.frame_end - s.frame_start;
  const before = track.strips
    .filter((x) => !x.mute && x.frame_start < s.frame_start && x.frame_end >= s.frame_start - 1 - 1e-6)
    .sort((x, y) => y.frame_end - x.frame_end)[0];
  if (opts.blend_in !== undefined) s.blend_in = opts.blend_in;
  else if (before && before.frame_end > s.frame_start + 1e-6)
    s.blend_in = Math.min(len, before.frame_end - s.frame_start);
  else if (before && s.blend_type === 'REPLACE') {
    const act = doc.getAction(before.action);
    const start = s.use_reverse ? last : first;
    if (act && poseGap({ strip: before, action: act }, a, start) > 0.02)
      s.blend_in = Math.min(len / 2, Math.max(1, Math.round(doc.getScene().fps / 4)));
  }
  checkFades(s);

  const id = track.id;
  o = storeTracks(
    doc,
    o,
    tracks.map((t) => (t.id === id ? { ...t, strips: [...t.strips, s] } : t)),
  );
  const hidden = hiddenWarning(o, hiddenChannels(doc, o, new Set([s.id])));
  if (hidden) warnings.push(hidden);
  if (track.mute) warnings.push(`Track '${track.name}' is muted: the strip does not play`);
  const solo = tracks.find((t) => t.solo && !t.mute && t.id !== id);
  if (solo && !track.solo) warnings.push(`Track '${solo.name}' plays solo: the strip does not play`);
  return { object: o, track: tracksOf(o).find((t) => t.id === id)!, strip: s, warnings };
}

export function checkFades(s: NlaStripData): void {
  const len = s.frame_end - s.frame_start;
  if (s.blend_in + s.blend_out > len + 1e-6)
    throw new OperatorError(
      `The fades (${s.blend_in} and ${s.blend_out} frames) are longer than the strip (${Math.round(len * 100) / 100} frames)`,
      'INVALID_PARAMS',
    );
}

/** Refuses a strip that lies in or around another one of a track. */
export function checkFit(track: NlaTrackData, s: NlaStripData): void {
  const { fit, by } = stripFit(track, s);
  if (fit === 'BLOCKED')
    throw new OperatorError(
      `On track '${track.name}' frames ${s.frame_start} to ${s.frame_end} are taken by '${by!.name}' (${by!.frame_start} to ${by!.frame_end}); ` +
        'strips may overlap at an end to fade into each other, not lie in one another: use another track',
      'INVALID_PARAMS',
    );
}

export interface PushedKeys {
  object: ObjectData;
  action: ActionData;
  track: NlaTrackData;
  strip: NlaStripData;
  curves: number;
  warnings: string[];
}

/** Frames beyond which nobody looks: the scene's, its shots' with their lead-in, and those strips play in. */
function sceneReach(doc: SceneDoc): [number, number] {
  const scene = doc.getScene();
  let [lo, hi] = [scene.frame_start, scene.frame_end];
  for (const s of getShots(doc)) {
    lo = Math.min(lo, s.frame_start - s.pre_roll);
    hi = Math.max(hi, s.frame_end);
  }
  return [lo - 50, hi + 50];
}

/**
 * Turns an object's own keys into a clip on a new track, which shows what the keys showed. `index`: where
 * the track goes (0: below all others; absent: on top, where the picture stays as it is).
 */
export function pushDownKeys(
  doc: SceneDoc,
  o: ObjectData,
  opts: { name?: string; pick?: ChannelPicker; index?: number },
): PushedKeys {
  const warnings: string[] = [];
  const shared = !!o.data && doc.dataUsers(o.data) > 1;
  const live = objectCurves(doc, o).filter((c) => livesOn(c) && (opts.pick?.(c) ?? true));
  const curves: ObjectCurve[] = shared ? live.filter((c) => c.target === 'OBJECT') : live;
  if (curves.length < live.length)
    warnings.push(`Other objects share the data of '${o.name}': the keys on it stay keys`);
  if (!curves.length)
    throw new OperatorError(
      `'${o.name}' has no keys ${opts.pick ? 'on those channels ' : ''}to push down`,
      'INVALID_PARAMS',
    );
  let lo = Infinity;
  let hi = -Infinity;
  let beyond = false;
  for (const { fc } of curves) {
    for (const k of fc.keyframes) {
      lo = Math.min(lo, k.frame);
      hi = Math.max(hi, k.frame);
    }
    beyond ||= fc.extrapolation !== 'CONSTANT' || !!fc.modifiers?.length;
  }
  if (beyond) {
    // curves that go on beyond their keys: the clip reaches as far as anything is shown
    const [a, b] = sceneReach(doc);
    lo = Math.min(lo, a);
    hi = Math.max(hi, b);
    warnings.push(`Keys that repeat, run on or shake are in the clip from frame ${lo} to ${hi}`);
  }
  const keys = new Set(curves);
  const names = new Set(doc.listActions().map((a) => a.name));
  const init: ActionInit = {
    ...actionFromFCurves(doc, o, lo, hi, {
      name: freeName(names, opts.name ?? `${o.name} keys`),
      channels: ['all'],
    }),
  };
  const wanted = new Set([...keys].map(channelKey));
  init.channels = init.channels.filter((c) => wanted.has(channelKey(c)));
  const action = doc.getAction(doc.addAction(init))!;
  for (const c of curves) doc.removeFCurve(fcurveKey(c.fc));
  const tracks = tracksOf(o);
  const strip: NlaStripData = withStripLength({
    ...defaultNlaStrip(newId(), freeStripName(tracks, action.name), action.id),
    frame_start: lo,
    action_frame_start: action.frame_start,
    action_frame_end: action.frame_end,
    extrapolation: 'HOLD',
  });
  const track: NlaTrackData = {
    ...defaultNlaTrack(newId(), freeName(new Set(tracks.map((t) => t.name)), action.name)),
    strips: [strip],
  };
  const at = Math.min(tracks.length, Math.max(0, opts.index ?? tracks.length));
  // a strip that holds its pose beyond its frames did so as the lowest: now it would cover the clip
  const covers = new Set<string>();
  const above = tracks.slice(at).map((t) => ({
    ...t,
    strips: t.strips.map((x): NlaStripData => {
      if (x.extrapolation === 'NOTHING' || x.blend_type !== 'REPLACE') return x;
      if (!doc.getAction(x.action)?.channels.some((c) => wanted.has(channelKey(c)))) return x;
      covers.add(x.name);
      return { ...x, extrapolation: 'NOTHING' };
    }),
  }));
  if (covers.size)
    warnings.push(
      `${[...covers]
        .slice(0, 6)
        .map((n) => `'${n}'`)
        .join(
          ', ',
        )} no longer hold${covers.size > 1 ? '' : 's'} its pose outside its frames: the keys show there`,
    );
  const next = storeTracks(doc, o, [...tracks.slice(0, at), track, ...above]);
  return { object: next, action, track, strip, curves: curves.length, warnings };
}
