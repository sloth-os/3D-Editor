import { z } from 'zod';
import type { SceneDoc } from '../doc/scene-doc';
import {
  CLIP_WINDOWS,
  MOVING_ENDS,
  type ClipKey,
  type ClipWindow,
  type StripClip,
  type StripData,
} from '../doc/types';
import { getShots } from '../desk/shots';
import { blockOf, colorParam, refuse, rgba, shotOf } from './params';

/*
 * What a CLIP strip is told with (film.strip_add, film.strip_update): the moving picture or the shot it shows, the window
 * it shows in, and its keys.
 */

const shareParam = (what: string, lo = -1, hi = 2) => z.number().min(lo).max(hi).describe(what);
const pair = z.tuple([z.number().min(-10).max(10), z.number().min(-10).max(10)]);

const windowParam = z
  .strictObject({
    shape: z
      .enum(CLIP_WINDOWS)
      .optional()
      .describe(
        'RECTANGLE or ELLIPSE: the picture is fitted into it and goes with it. LINE: one side of a line over the whole frame',
      ),
    x: shareParam('Its middle, 0 left … 1 right (default 0.5)').optional(),
    y: shareParam('Its middle, 0 top … 1 bottom (default 0.5)').optional(),
    width: shareParam('Share of the width of the frame (default 0.4)', 0, 3).optional(),
    height: shareParam('Share of the height of the frame (default 0.4)', 0, 3).optional(),
    angle: z
      .number()
      .min(-3600)
      .max(3600)
      .optional()
      .describe('Degrees counter-clockwise. LINE: the side that shows: 0 right of it, 180 left, 90 above'),
    soft: shareParam('Width of a soft edge, a share of the height (default 0)', 0, 1).optional(),
    line: shareParam('Width of a line along the edge, a share of the height (default 0)', 0, 0.2).optional(),
    line_color: colorParam('Colour of that line').optional(),
  })
  .describe('CLIP: the part of the frame it shows in');

const keyParam = z
  .strictObject({
    frame: z.number().min(-1_000_000).max(1_000_000).describe('Frame from the strip’s start'),
    scale: z.number().min(0.01).max(100).optional(),
    shift: pair.optional(),
    turn: z.number().min(-3600).max(3600).optional(),
    opacity: z.number().min(0).max(1).optional(),
    x: shareParam('Window').optional(),
    y: shareParam('Window').optional(),
    width: shareParam('Window', 0, 3).optional(),
    height: shareParam('Window', 0, 3).optional(),
    angle: z.number().min(-3600).max(3600).optional().describe('Window'),
  })
  .describe('What it is to be at that frame; what is not given goes on between the keys that say it');

/** The parameters of a CLIP strip, besides those it shares with an image. */
export const clipFields = {
  movie: z.string().max(200).optional().describe('CLIP: a moving picture of the project (name or id)'),
  source_shot: z
    .string()
    .max(200)
    .optional()
    .describe('CLIP: instead, a shot of this film (name or id), seen through its own camera'),
  end: z
    .enum(MOVING_ENDS)
    .optional()
    .describe(
      'CLIP: after its last picture that one stays (HOLD, default), it begins again, or nothing shows',
    ),
  turn: z.number().min(-3600).max(3600).optional().describe('CLIP: turned, degrees counter-clockwise'),
  window: windowParam.nullable().optional(),
  keys: z
    .array(keyParam)
    .max(200)
    .optional()
    .describe(
      'CLIP: places it goes through softly: [{frame: 0, x: 0.5}, {frame: 24, x: 1.1}] moves its window; replaces those it had',
    ),
};
type ClipParams = { [K in keyof typeof clipFields]?: z.infer<(typeof clipFields)[K]> };
export const CLIP_FIELDS = Object.keys(clipFields) as (keyof typeof clipFields)[];

const WINDOW: ClipWindow = {
  shape: 'RECTANGLE',
  x: 0.5,
  y: 0.5,
  width: 0.4,
  height: 0.4,
  angle: 0,
  soft: 0,
  line: 0,
  line_color: [1, 1, 1, 1],
};

export const movieOf = (doc: SceneDoc, ref: string): string =>
  blockOf(doc.listMovies(), ref, 'Moving picture', 'media_import brings films and numbered pictures in');

/** The clip of a strip after a change; undefined when nothing of it is given. */
export function clipPatch(doc: SceneDoc, p: ClipParams, old: StripClip | undefined): StripClip | undefined {
  if (!CLIP_FIELDS.some((k) => p[k] !== undefined)) return undefined;
  if (p.movie !== undefined && p.source_shot !== undefined)
    refuse('Give either movie or source_shot: a strip shows one of them');
  const out: StripClip = { ...(old ?? { end: 'HOLD', turn: 0 }) };
  if (p.movie !== undefined) {
    delete out.shot;
    out.movie = movieOf(doc, p.movie);
  }
  if (p.source_shot !== undefined) {
    delete out.movie;
    out.shot = shotOf(doc, p.source_shot).id;
  }
  if (p.end !== undefined) out.end = p.end;
  if (p.turn !== undefined) out.turn = p.turn;
  if (p.window === null) out.window = null;
  else if (p.window) {
    const { line_color, ...w } = p.window;
    out.window = { ...WINDOW, ...out.window, ...w, ...(line_color && { line_color: rgba(line_color) }) };
  }
  if (p.keys) {
    const keys: ClipKey[] = [...p.keys].sort((a, b) => a.frame - b.frame);
    if (!out.window && keys.some((k) => [k.x, k.y, k.width, k.height, k.angle].some((v) => v !== undefined)))
      refuse('x, y, width, height and angle of a key belong to a window: give window too');
    out.keys = keys;
  }
  return out;
}

/** Film frames a clip lasts when nobody says: to the end of what it shows. */
export function clipFrames(
  doc: SceneDoc,
  s: Pick<StripData, 'clip' | 'offset' | 'speed'>,
  fps: number,
): number {
  const m = s.clip?.movie ? doc.getMovie(s.clip.movie) : null;
  const shot = s.clip?.shot ? getShots(doc).find((x) => x.id === s.clip!.shot) : undefined;
  const seconds = m
    ? m.frames / m.fps
    : shot
      ? (shot.frame_end - shot.frame_start + 1) / (doc.getShotFilm(shot.id).speed || 1) / fps
      : 2;
  return Math.max(1, Math.round(((seconds - s.offset) / s.speed) * fps));
}

export function clipName(doc: SceneDoc, clip: StripClip | undefined): string | undefined {
  if (clip?.movie) return doc.getMovie(clip.movie)?.name;
  return clip?.shot ? getShots(doc).find((s) => s.id === clip.shot)?.name : undefined;
}
