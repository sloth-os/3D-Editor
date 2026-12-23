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
  }
  // the words are there already where the second half begins
  if (s.type === 'TITLE' && s.style.animation !== 'NONE' && s.style.animation !== 'FADE')
    b.style = { ...s.style, animation: 'NONE' };
  return [a, b];
}
