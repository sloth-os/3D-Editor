import type { SceneDoc } from '../doc/scene-doc';
import type { ActionChannel, ActionData, NlaStripData, NlaTrackData, ObjectData } from '../doc/types';
import { nlaStripActionFrame, nlaStripLength, type ActionSource } from '../anim/nla';
import { newId } from '../util/id';

/*
 * Strips and tracks as data: how long a strip is, cutting it, moving it in time, finding room for it,
 * and what an object's tracks play. Everything returns new values; the evaluation is anim/nla.ts.
 *
 * What an object's keys say of its motion is only half of it once it plays clips: whoever asks whether,
 * how or until when an object moves asks {@link playedChannels} and {@link clipsRange} too.
 */

const EPS = 1e-6;

/** Frames one round of the action takes on the timeline. */
export function stripRound(s: NlaStripData): number {
  return Math.max(0, s.action_frame_end - s.action_frame_start) * Math.max(0, s.scale);
}

/** The strip with the end its scale and repeats give it. */
export function withStripLength(s: NlaStripData): NlaStripData {
  return { ...s, frame_end: s.frame_start + nlaStripLength(s) };
}

export function shiftStrip(s: NlaStripData, d: number): NlaStripData {
  return d ? { ...s, frame_start: s.frame_start + d, frame_end: s.frame_end + d } : s;
}

/** A strip whose ends go where `map` takes them, playing slower or faster to fit. */
export function mapStripTime(s: NlaStripData, map: (frame: number) => number): NlaStripData {
  const start = map(s.frame_start);
  const end = map(s.frame_end);
  const old = s.frame_end - s.frame_start;
  const k = old > EPS ? (end - start) / old : 1;
  return {
    ...s,
    frame_start: start,
    frame_end: end,
    ...(Math.abs(k - 1) > 1e-12
      ? { scale: s.scale * k, blend_in: s.blend_in * k, blend_out: s.blend_out * k }
      : {}),
  };
}

/**
 * The strip cut at a frame inside it: pieces that together play what it played. A strip cut in the
 * middle of a round has three: what was played, the rest of that round, and the rounds left. The first
 * keeps the id. Fades stay with the ends; a fade that reaches over the cut goes on from there.
 */
export function splitNlaStrip(s: NlaStripData, frame: number): NlaStripData[] {
  if (!(frame > s.frame_start + EPS && frame < s.frame_end - EPS)) return [s];
  const round = stripRound(s);
  const into = frame - s.frame_start;
  const first: NlaStripData = { ...s, frame_end: frame, blend_out: 0 };
  const late = s.blend_in - into;
  const rest: NlaStripData = {
    ...s,
    id: newId(),
    frame_start: frame,
    blend_in: late > EPS ? late : 0,
  };
  if (!(round > EPS) || into >= nlaStripLength(s) - EPS) {
    // it stands still from here on
    const at = nlaStripActionFrame(s, frame);
    return [
      into >= nlaStripLength(s) - EPS ? first : { ...first, repeat: into / Math.max(round, EPS) },
      { ...rest, action_frame_start: at, action_frame_end: at, repeat: 1 },
    ];
  }
  const done = Math.floor(into / round + EPS);
  const r = into - done * round;
  first.repeat = into / round;
  if (r < EPS * Math.max(1, round)) {
    first.repeat = done;
    return [first, { ...rest, repeat: s.repeat - done }];
  }
  const roundEnd = Math.min(s.frame_end, s.frame_start + (done + 1) * round);
  const from = r / s.scale;
  const to = Math.min(round, roundEnd - (s.frame_start + done * round)) / s.scale;
  const middle: NlaStripData = {
    ...rest,
    frame_end: roundEnd,
    repeat: 1,
    ...(s.use_reverse
      ? { action_frame_start: s.action_frame_end - to, action_frame_end: s.action_frame_end - from }
      : { action_frame_start: s.action_frame_start + from, action_frame_end: s.action_frame_start + to }),
  };
  const left = s.repeat - (done + 1);
  if (roundEnd >= s.frame_end - EPS || left <= EPS) return [first, middle];
  return [
    first,
    { ...middle, blend_out: 0 },
    { ...rest, id: newId(), frame_start: roundEnd, blend_in: 0, repeat: left },
  ];
}

/** Tracks with strips moved by frames and, with `track`, onto it; the others stay as they are. */
export function movedTracks(
  tracks: readonly NlaTrackData[],
  strips: ReadonlySet<string>,
  delta: number,
  track: string | null = null,
): NlaTrackData[] {
  const moved = tracks.flatMap((t) =>
    t.strips.filter((s) => strips.has(s.id)).map((s) => ({ to: track ?? t.id, strip: shiftStrip(s, delta) })),
  );
  return tracks.map((t) => ({
    ...t,
    strips: [
      ...t.strips.filter((s) => !strips.has(s.id)),
      ...moved.filter((m) => m.to === t.id).map((m) => m.strip),
    ],
  }));
}

const byStart = (a: NlaStripData, b: NlaStripData) => a.frame_start - b.frame_start;

/** A track with its strips in the order they start. */
export function sortedTrack(t: NlaTrackData): NlaTrackData {
  return { ...t, strips: [...t.strips].sort(byStart) };
}

/** Tracks moved in time by `map`, strips cut at the frames of `cuts` first, where the map has corners. */
export function mapTracksTime(
  tracks: readonly NlaTrackData[],
  map: (frame: number) => number,
  cuts: readonly number[],
): NlaTrackData[] {
  return tracks.map((t) => ({
    ...t,
    strips: t.strips
      .flatMap((s) =>
        cuts.reduce<NlaStripData[]>((parts, c) => parts.flatMap((p) => splitNlaStrip(p, c)), [s]),
      )
      .map((s) => mapStripTime(s, map)),
  }));
}

/** How a strip lies among others of a track: clear of them, over an end (to fade), or in or around one. */
export function stripFit(
  track: NlaTrackData,
  s: NlaStripData,
): { fit: 'FREE' | 'OVERLAPS' | 'BLOCKED'; by?: NlaStripData } {
  let over: NlaStripData | undefined;
  for (const o of track.strips) {
    if (o.id === s.id || o.frame_end <= s.frame_start + EPS || o.frame_start >= s.frame_end - EPS) continue;
    const beside =
      (o.frame_start < s.frame_start - EPS && o.frame_end < s.frame_end - EPS) ||
      (o.frame_start > s.frame_start + EPS && o.frame_end > s.frame_end + EPS);
    if (!beside) return { fit: 'BLOCKED', by: o };
    over = o;
  }
  return over ? { fit: 'OVERLAPS', by: over } : { fit: 'FREE' };
}

// ------------------------------------------------------------------ what plays

export interface PlayingStrip {
  track: NlaTrackData;
  strip: NlaStripData;
  action: ActionData;
}

/** The strips of an object's tracks that play: unmuted, on tracks that are not silenced, with a clip. */
export function playingStrips(
  tracks: readonly NlaTrackData[] | null | undefined,
  action: ActionSource,
): PlayingStrip[] {
  if (!Array.isArray(tracks) || !tracks.length) return [];
  const list = tracks as readonly NlaTrackData[];
  const solo = list.some((t) => t.solo && !t.mute);
  const out: PlayingStrip[] = [];
  for (const track of list) {
    if (track.mute || (solo && !track.solo)) continue;
    for (const strip of track.strips) {
      if (strip.mute || !(strip.influence > 0)) continue;
      const a = action(strip.action);
      if (a?.channels.length) out.push({ track, strip, action: a });
    }
  }
  return out;
}

/** Reads an action once however often it is asked for (SceneDoc.getAction copies it). */
export function actionSource(doc: SceneDoc): ActionSource {
  const seen = new Map<string, ActionData | null>();
  return (id) => {
    let a = seen.get(id);
    if (a === undefined) seen.set(id, (a = doc.getAction(id)));
    return a;
  };
}

/** Whether an object's strips play any channel that `match` accepts (default: any channel). */
export function playsClips(
  tracks: readonly NlaTrackData[] | null | undefined,
  action: ActionSource,
  match: (c: ActionChannel) => boolean = () => true,
): boolean {
  if (!Array.isArray(tracks) || !tracks.length) return false;
  return playingStrips(tracks, action).some((p) => p.action.channels.some(match));
}

/** A channel that places the object itself: its location, rotation or scale. */
export const isTransformChannel = (c: Pick<ActionChannel, 'target' | 'path'>): boolean =>
  c.target === 'OBJECT' && (c.path === 'location' || c.path === 'rotation_euler' || c.path === 'scale');

/** First and last frame of the strips that play channels `match` accepts, null when none do. */
export function clipsRange(
  tracks: readonly NlaTrackData[] | null | undefined,
  action: ActionSource,
  match: (c: ActionChannel) => boolean = () => true,
): [number, number] | null {
  let range: [number, number] | null = null;
  for (const { strip, action: a } of playingStrips(tracks, action)) {
    if (!a.channels.some(match)) continue;
    range = range
      ? [Math.min(range[0], strip.frame_start), Math.max(range[1], strip.frame_end)]
      : [strip.frame_start, strip.frame_end];
  }
  return range;
}

/** A datablock that strips move, and the frames of the first and the last of them. */
export interface ClipMotion {
  type: 'object' | 'data';
  /** The object, or the id of the data its strips animate (a light, a mesh's shape keys). */
  id: string;
  object: ObjectData;
  range: [number, number];
}

/**
 * What the strips of a scene move, for whoever looks through its F-curves to learn what is animated:
 * objects whose strips play channels of the object that `match` accepts (default: any), and data.
 */
export function clipMotions(
  doc: SceneDoc,
  match: (c: ActionChannel) => boolean = () => true,
  objects?: readonly ObjectData[],
): ClipMotion[] {
  if (!doc.map('actions').size) return [];
  const action = actionSource(doc);
  const out: ClipMotion[] = [];
  for (const o of objects ?? doc.listObjects()) {
    if (!Array.isArray(o.nla_tracks) || !o.nla_tracks.length) continue;
    const own = clipsRange(o.nla_tracks, action, (c) => c.target === 'OBJECT' && match(c));
    if (own) out.push({ type: 'object', id: o.id, object: o, range: own });
    const data = o.data && clipsRange(o.nla_tracks, action, (c) => c.target === 'DATA' && match(c));
    if (data) out.push({ type: 'data', id: o.data!, object: o, range: data });
  }
  return out;
}

/**
 * Tracks with `delta` frames put in after `after`: strips beyond move, one that plays across it stands
 * still meanwhile. The same list when nothing changes.
 */
export function insertTrackTime(tracks: NlaTrackData[], after: number, delta: number): NlaTrackData[] {
  if (!tracks.some((t) => t.strips.some((s) => s.frame_end > after + EPS))) return tracks;
  return tracks.map((t) => ({
    ...t,
    strips: t.strips.flatMap((s) => {
      if (s.frame_end <= after + EPS) return [s];
      if (s.frame_start >= after - EPS) return [shiftStrip(s, delta)];
      return splitNlaStrip(s, after).map((p, i) =>
        i
          ? shiftStrip(p, delta)
          : {
              ...p,
              extrapolation: p.extrapolation === 'NOTHING' ? ('HOLD_FORWARD' as const) : p.extrapolation,
            },
      );
    }),
  }));
}

/** Tracks without the frames `from` to `to`: what played in them goes, what comes after moves up. */
export function deleteTrackTime(tracks: NlaTrackData[], from: number, to: number): NlaTrackData[] {
  if (!tracks.some((t) => t.strips.some((s) => s.frame_end > from - 1 + EPS))) return tracks;
  const n = to - from + 1;
  return tracks.map((t) => ({
    ...t,
    strips: t.strips.flatMap((s) =>
      splitNlaStrip(s, from - 1)
        .flatMap((p) => splitNlaStrip(p, to + 1))
        .flatMap((p) => {
          if (p.frame_end <= from - 1 + EPS) return [p];
          if (p.frame_start >= to + 1 - EPS) return [shiftStrip(p, -n)];
          // a pose of one frame, or what lay wholly inside
          return [];
        }),
    ),
  }));
}
