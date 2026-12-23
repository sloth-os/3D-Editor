import {
  armatureOf,
  channelKey,
  hiddenChannels,
  livesOn,
  movedTracks,
  objectCurves,
  retimedStrip,
  stripFit,
  tracksOf,
  type ActionData,
  type NlaStripData,
  type NlaTrackData,
  type ObjectData,
  type SceneDoc,
  type StripTiming,
} from '@3d-editor/core';

/*
 * The rows of the Clip editor and what its gestures stand for, without a page. A gesture gives the
 * parameters of nla.strip_move or nla.strip_update, and the tracks as those operators will store them,
 * made by the functions the operators use: what is shown is what is stored.
 */

/** How the keys of an object lie over its clips. */
export interface OverClips {
  /** Strips that keys hide, by id: wholly, or on some of their channels. */
  strips: ReadonlyMap<string, 'ALL' | 'SOME'>;
  /** Curves that hide them. */
  curves: number;
}

export type ClipRow =
  | {
      kind: 'object';
      id: string;
      object: ObjectData;
      /** Frames of its own keys, in order. */
      keys: number[];
      over: OverClips;
    }
  | {
      kind: 'track';
      id: string;
      object: ObjectData;
      track: NlaTrackData;
      /** Muted, or another one plays solo. */
      silent: boolean;
      /** Whether keys of the object hide a strip of it. */
      over: (strip: string) => 'ALL' | 'SOME' | undefined;
    };

/** The objects whose clips show: those selected (a character for its parts), else all that play some. */
export function clipOwners(doc: SceneDoc, selected: readonly string[]): ObjectData[] {
  const out = new Map<string, ObjectData>();
  for (const id of selected) {
    const o = doc.getObject(id);
    // (what a character wears or holds leads to the character, unless it moves by itself)
    const still = o && !tracksOf(o).length && !objectCurves(doc, o).some(livesOn);
    const owner = still ? (armatureOf(doc, o) ?? o) : o;
    if (owner) out.set(owner.id, owner);
  }
  if (!out.size) for (const o of doc.listObjects()) if (tracksOf(o).length) out.set(o.id, o);
  return [...out.values()];
}

/** The rows from the top: each object with its own keys, under it its tracks, the one that wins first. */
export function clipRows(doc: SceneDoc, owners: readonly ObjectData[]): ClipRow[] {
  return owners.flatMap((object): ClipRow[] => {
    const own = objectCurves(doc, object).filter(livesOn);
    const frames = new Set(own.flatMap((c) => c.fc.keyframes.map((k) => k.frame)));
    const hidden = hiddenChannels(doc, object);
    const tracks = tracksOf(object);
    const solo = tracks.some((t) => t.solo);
    const over: OverClips = {
      strips: new Map(
        hidden.strips.map((h) => [
          h.playing.strip.id,
          h.channels.length === h.playing.action.channels.length ? 'ALL' : 'SOME',
        ]),
      ),
      curves: hidden.curves.length,
    };
    return [
      { kind: 'object', id: object.id, object, keys: [...frames].sort((a, b) => a - b), over },
      ...[...tracks].reverse().map(
        (track): ClipRow => ({
          kind: 'track',
          id: `${object.id}/${track.id}`,
          object,
          track,
          silent: track.mute || (solo && !track.solo),
          over: (id) => over.strips.get(id),
        }),
      ),
    ];
  });
}

/** What a gesture stores, and the tracks it leads to; `blocked`: the strip in the way. */
export interface StripChange {
  tracks: NlaTrackData[];
  blocked: NlaStripData | null;
}

/** Id of the track that is not there yet while strips are dragged onto a new one. */
export const NEW_TRACK = 'new-track';

/** The tracks of an object with strips moved by frames, and to a track. */
export function moveStrips(
  tracks: readonly NlaTrackData[],
  ids: ReadonlySet<string>,
  delta: number,
  track: string | null,
): StripChange {
  const with0: NlaTrackData[] =
    track === NEW_TRACK
      ? [...tracks, { id: NEW_TRACK, name: 'New track', mute: false, solo: false, strips: [] }]
      : [...tracks];
  const next = movedTracks(with0, ids, delta, track);
  for (const t of next)
    for (const s of t.strips) {
      if (!ids.has(s.id)) continue;
      const { fit, by } = stripFit(t, s);
      if (fit === 'BLOCKED') return { tracks: next, blocked: by! };
    }
  return { tracks: next, blocked: null };
}

/** The tracks of an object with one strip played in another way. */
export function retimeStrip(tracks: readonly NlaTrackData[], id: string, p: StripTiming): StripChange {
  let blocked: NlaStripData | null = null;
  const next = tracks.map((t) => {
    const at = t.strips.findIndex((s) => s.id === id);
    if (at < 0) return t;
    const s = retimedStrip(t.strips[at], p);
    const { fit, by } = stripFit(t, s);
    if (fit === 'BLOCKED') blocked = by!;
    return { ...t, strips: t.strips.map((x) => (x.id === id ? s : x)) };
  });
  return { tracks: next, blocked };
}

/** Frames a strip keeps at least. */
const SHORTEST = 1;

/**
 * What an end of a strip dragged to a frame stands for. The right end plays less of the clip, or goes on
 * and repeats it; the left end cuts away from the start, or gives back what was cut. `stretch` plays the
 * same faster or slower.
 */
export function dragEnd(
  s: NlaStripData,
  clip: Pick<ActionData, 'frame_start' | 'frame_end'> | null,
  side: 'left' | 'right',
  frame: number,
  stretch: boolean,
): StripTiming {
  const scale = s.scale > 0 ? s.scale : 1;
  if (side === 'right') {
    const end = Math.max(s.frame_start + SHORTEST, frame);
    if (!stretch) return { until: end };
    const k = (end - s.frame_start) / Math.max(1e-6, s.frame_end - s.frame_start);
    return { scale: clampScale(s.scale * k) };
  }
  let start = Math.min(s.frame_end - SHORTEST, frame);
  if (stretch) {
    const k = (s.frame_end - start) / Math.max(1e-6, s.frame_end - s.frame_start);
    const to = clampScale(s.scale * k);
    const length = ((s.frame_end - s.frame_start) * to) / s.scale;
    return { frame: s.frame_end - length, scale: to };
  }
  // of a repeating strip whole rounds go or come: where it starts, a round starts
  if (s.repeat > 1 + 1e-6) return { frame: start, until: s.frame_end };
  if (!s.use_reverse) {
    const least = clip ? Math.min(clip.frame_start, s.action_frame_start) : s.action_frame_start;
    start = Math.max(start, s.frame_start - (s.action_frame_start - least) * scale);
    const from = s.action_frame_start + (start - s.frame_start) / scale;
    return { frame: start, action_from: from, until: s.frame_end };
  }
  const most = clip ? Math.max(clip.frame_end, s.action_frame_end) : s.action_frame_end;
  start = Math.max(start, s.frame_start - (most - s.action_frame_end) * scale);
  return {
    frame: start,
    action_to: s.action_frame_end - (start - s.frame_start) / scale,
    until: s.frame_end,
  };
}

const clampScale = (k: number) => Math.min(20, Math.max(0.05, k));

/** A fade dragged to a length: the two together are never longer than the strip. */
export function dragFade(s: NlaStripData, side: 'left' | 'right', frames: number): StripTiming {
  const other = side === 'left' ? s.blend_out : s.blend_in;
  const v = Math.round(Math.max(0, Math.min(s.frame_end - s.frame_start - other, frames)) * 100) / 100;
  return side === 'left' ? { blend_in: v } : { blend_out: v };
}

/** Frames other things of the tracks start and end at: where a dragged strip stops. */
export function stripStops(tracks: readonly NlaTrackData[], but: ReadonlySet<string>): number[] {
  return tracks.flatMap((t) =>
    t.strips.filter((s) => !but.has(s.id)).flatMap((s) => [s.frame_start, s.frame_end]),
  );
}

/** Whether an object has keys that a clip would lie under. */
export function keysOverClip(doc: SceneDoc, o: ObjectData, clip: Pick<ActionData, 'channels'>): boolean {
  const played = new Set(clip.channels.map(channelKey));
  return objectCurves(doc, o).some((c) => livesOn(c) && played.has(channelKey(c)));
}

/** What a strip says about itself: its name, how often and how fast it plays. */
export function stripText(s: NlaStripData): string {
  const times = Math.abs(s.repeat - 1) > 1e-3 && s.repeat > 1 ? ` ×${+s.repeat.toFixed(2)}` : '';
  const speed = Math.abs(s.scale - 1) > 1e-3 ? ` ${Math.round(100 / s.scale)} %` : '';
  return `${s.use_reverse ? '◂ ' : ''}${s.name}${times}${speed}`;
}
