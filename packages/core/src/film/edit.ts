import type { SceneDoc } from '../doc/scene-doc';
import type { StripData, StripType } from '../doc/types';
import { filmStrips, filmTimeline, type FilmStrip, type FilmTimeline } from './timeline';

/*
 * The arithmetic of the edit: which channel is free, and what the two halves of a cut strip are, so
 * that nothing is seen or heard of the cut.
 */

/** The highest channel, and the most strips of a film. */
export const MAX_CHANNEL = 64;
export const MAX_STRIPS = 2000;
export const MAX_MARKERS = 2000;
export const MAX_ROLES = 200;
export const MAX_NOTES = 200;
/** Answers to one of them. */
export const MAX_ANSWERS = 50;
/** Lines drawn on one note. */
export const MAX_NOTE_STROKES = 60;

const kindOf = (type: StripType): string =>
  type === 'SOUND' || type === 'SUBTITLE' || type === 'TITLE' ? type : 'PICTURE';

/**
 * The lowest channel where a strip of a type has room for its frames, among strips of its own kind:
 * sounds, titles, subtitles and other pictures each get tracks of their own. Pictures go under the
 * titles that stand at the same time, or they would cover them.
 */
export function freeStripChannel(
  doc: SceneDoc,
  type: StripType,
  at: { start: number; length: number },
  film: FilmTimeline = filmTimeline(doc),
  strips: readonly FilmStrip[] = filmStrips(doc, film, { muted: true }),
): number {
  const other = new Set<number>();
  const taken = new Set<number>();
  let below = Infinity;
  for (const s of strips) {
    if (kindOf(s.strip.type) !== kindOf(type)) other.add(s.strip.channel);
    else if (s.start < at.start + at.length && at.start < s.start + s.length) taken.add(s.strip.channel);
    if (s.strip.type === 'TITLE' && s.start < at.start + at.length && at.start < s.start + s.length)
      below = Math.min(below, s.strip.channel);
  }
  if (kindOf(type) === 'PICTURE' && below <= MAX_CHANNEL) {
    for (let c = 1; c < below; c++) if (!taken.has(c) && !other.has(c)) return c;
    for (let c = below - 1; c > 0; c--) if (!taken.has(c)) return c;
  }
  for (let c = 1; c <= MAX_CHANNEL; c++) if (!taken.has(c) && !other.has(c)) return c;
  for (let c = 1; c <= MAX_CHANNEL; c++) if (!taken.has(c)) return c;
  return MAX_CHANNEL;
}

/** The level of an envelope `at` frames into its strip (dB), as the mix reads it: linear between its points. */
export function envelopeAt(envelope: readonly [number, number][], at: number): number {
  if (!envelope.length) return 0;
  const p = [...envelope].sort((a, b) => a[0] - b[0]);
  if (at <= p[0][0]) return p[0][1];
  for (let i = 1; i < p.length; i++)
    if (at <= p[i][0]) {
      const [a, b] = [p[i - 1], p[i]];
      return b[0] > a[0] ? a[1] + ((b[1] - a[1]) * (at - a[0])) / (b[0] - a[0]) : b[1];
    }
  return p[p.length - 1][1];
}

/** What the two halves of a strip of `length` frames change when it is cut `at` frames after its start. */
export function splitStrip(
  s: StripData,
  at: number,
  length: number,
  o: { fps: number; sound_seconds?: number },
): [Partial<StripData>, Partial<StripData>] {
  const rest = Number.isFinite(length) ? length - at : 0;
  const a: Partial<StripData> = { frame_length: at, fade_out: 0, fade_in: Math.min(s.fade_in, at) };
  const b: Partial<StripData> = {
    frame_start: s.frame_start + at,
    // a sound that runs to its end goes on doing so
    frame_length: s.type === 'SOUND' && s.frame_length === 0 ? 0 : rest,
    fade_in: 0,
    fade_out: Number.isFinite(length) ? Math.min(s.fade_out, rest) : s.fade_out,
  };
  if (s.type === 'SOUND') {
    let offset = s.offset + (at / o.fps) * s.speed;
    if (s.loop && o.sound_seconds) offset %= o.sound_seconds;
    b.offset = offset;
    if (s.envelope.length) {
      const level = envelopeAt(s.envelope, at);
      a.envelope = [...s.envelope.filter((p) => p[0] < at), [at, level]];
      b.envelope = [
        [0, level],
        ...s.envelope.filter((p) => p[0] > at).map((p) => [p[0] - at, p[1]] as [number, number]),
      ];
    }
    if (s.pan_curve?.length) b.pan_curve = cutEnvelope(s.pan_curve, at);
  }
  if (s.type === 'CLIP') Object.assign(b, clipLater(s, at, o.fps));
  // the words are there already where the second half begins
  if (s.type === 'TITLE' && s.style.animation !== 'NONE' && s.style.animation !== 'FADE')
    b.style = { ...s.style, animation: 'NONE' };
  return [a, b];
}

/** How far an end of a strip can be dragged, and what the strip then is. */
export interface TrimmedStrip {
  /** Frames the end really moved. */
  by: number;
  patch: Partial<StripData>;
}

/**
 * A strip of `length` frames whose first frame moves by `by` (positive: later, it gets shorter). A sound
 * goes on being heard at the same moments: more or less of its beginning is left out. Fades and levels
 * stay where they are in time.
 */
export function trimStripStart(s: StripData, by: number, length: number, o: { fps: number }): TrimmedStrip {
  let d = Math.min(Math.round(by), Number.isFinite(length) ? Math.max(0, Math.ceil(length) - 1) : Infinity);
  // nothing of a sound lies before its beginning
  if (s.type === 'SOUND' && !s.loop) d = Math.max(d, -Math.floor((s.offset * o.fps) / s.speed + 1e-6));
  if (!d) return { by: 0, patch: {} };
  const patch: Partial<StripData> = { frame_start: s.frame_start + d };
  if (s.frame_length > 0) patch.frame_length = Math.max(1, s.frame_length - d);
  const left = Number.isFinite(length) ? length - d : Infinity;
  if (s.fade_in > left) patch.fade_in = Math.max(0, Math.floor(left));
  if (s.type === 'SOUND') {
    patch.offset = Math.max(0, s.offset + (d / o.fps) * s.speed);
    if (s.envelope.length) patch.envelope = cutEnvelope(s.envelope, d);
    if (s.pan_curve?.length) patch.pan_curve = cutEnvelope(s.pan_curve, d);
  } else if (s.type === 'CLIP') Object.assign(patch, clipLater(s, d, o.fps));
  return { by: d, patch };
}

/** A clip that begins `by` frames later: it goes on showing what it showed at every moment, where it stood. */
function clipLater(s: StripData, by: number, fps: number): Partial<StripData> {
  const { clip } = s;
  const offset = s.offset + (by / fps) * s.speed;
  if (!clip?.keys?.length) return { offset };
  return { offset, clip: { ...clip, keys: clip.keys.map((k) => ({ ...k, frame: k.frame - by })) } };
}

/** An envelope counted from `at` frames later: what lies before is left out, the level there kept. */
function cutEnvelope(envelope: readonly [number, number][], at: number): [number, number][] {
  const moved = envelope.map((p): [number, number] => [p[0] - at, p[1]]);
  if (moved.every((p) => p[0] >= 0)) return moved;
  return [[0, envelopeAt(envelope, at)], ...moved.filter((p) => p[0] > 0)];
}

/**
 * A strip of `length` frames whose last frame moves by `by` (negative: earlier, it gets shorter). A sound
 * that does not go round ends where it has no more to play.
 */
export function trimStripEnd(
  s: StripData,
  by: number,
  length: number,
  o: { fps: number; sound_seconds?: number },
): TrimmedStrip {
  const from = Number.isFinite(length) ? length : 0;
  const all =
    s.type === 'SOUND' && !s.loop && o.sound_seconds
      ? Math.max(1, ((o.sound_seconds - s.offset) / s.speed) * o.fps)
      : Infinity;
  const want = Math.max(1, Math.round(from + by));
  const next = Math.min(want, all);
  if (Math.abs(next - from) < 1e-6) return { by: 0, patch: {} };
  // 0: to the end of the sound, also when it is changed later
  const patch: Partial<StripData> = { frame_length: next >= all - 0.5 ? 0 : next };
  if (s.fade_out > next) patch.fade_out = Math.max(0, Math.floor(next));
  if (s.fade_in > next) patch.fade_in = Math.max(0, Math.floor(next));
  return { by: next - from, patch };
}
