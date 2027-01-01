import type { SceneDoc } from './scene-doc';
import type { ImageData, LightData, MaterialData, TextureSlot } from './types';
import type { MovieData, MovingEnd, MovingPicture, MovingSource } from './film-types';
import { getShots } from '../desk/shots';
import { base64Decode } from '../util/json';
import { srgbToLinear } from '../render/color';

/*
 * Moving pictures (docs/film-editing.md "Moving pictures"): which picture of one shows at a moment, and how the
 * editor gets at it. Their files lie beside the project under the folder each movie names (MovieData.files):
 *
 *   <folder>/000000.jpg|png        the picture, display colours
 *   <folder>/000000.small.jpg|png  the same at most 640 pixels wide, for playing (absent where it is that small)
 *   <folder>/000000.exr            its scene-linear light, when it came with it
 *
 * The core never reads a file: the host sets SceneDoc.movieFiles. To everybody who draws, a picture of a movie is
 * an image with the id `movie:<movie>:<number>`, and the picture of a shot inside another one `shot:<shot>:<scene
 * frame>`: SceneDoc.getImage and getImageBytes answer for both, so a renderer needs to know nothing of them, and the
 * key of a picture (film/picture-key.ts) counts the bytes of the one it shows.
 *
 * Times are reckoned from the beginning at every frame, never added up: a picture of 29.97 a second stays in step
 * with a film of 24 for as long as it lasts.
 */

/** Which file of a picture: as it is, small, or its light. */
export type MovieFile = 'FULL' | 'SMALL' | 'LIGHT';

/**
 * The bytes of a picture of a movie. null: there is no such file. undefined: it is not here yet; the host sees to
 * it that the picture is drawn again when it has come. A host that cannot wait throws {@link PictureAway}.
 */
export type MovieFiles = (
  movie: Pick<MovieData, 'files' | 'type' | 'width'>,
  picture: number,
  file: MovieFile,
) => Uint8Array | null | undefined;

/** The picture of a shot that another one shows. */
export interface DrawnShot {
  /** A PNG file. */
  bytes: Uint8Array;
  width: number;
  height: number;
  /** Its mean colour, linear. */
  mean: [number, number, number];
}

/** A picture is asked for that the host has to fetch first: fetch it and do the work again. */
export class PictureAway extends Error {
  constructor(
    readonly files: string,
    readonly picture: number,
    readonly file: MovieFile,
    readonly type: MovieData['type'],
  ) {
    super(`Picture ${picture} of a movie is not here yet`);
    this.name = 'PictureAway';
  }
}

/** Widest small copy of a picture. */
export const SMALL_MOVIE_WIDTH = 640;
/** Most pictures of one movie: ten minutes of 24 a second. */
export const MAX_MOVIE_FRAMES = 14_400;

/** The name of a picture's file in the folder of its movie. */
export function movieFileName(
  m: Pick<MovieData, 'type' | 'width'>,
  picture: number,
  file: MovieFile = 'FULL',
): string {
  const ending = file === 'LIGHT' ? 'exr' : m.type === 'PNG' ? 'png' : 'jpg';
  const small = file === 'SMALL' && m.width > SMALL_MOVIE_WIDTH ? '.small' : '';
  return `${String(picture).padStart(6, '0')}${small}.${ending}`;
}

// ---------------------------------------------------------------------------- which picture

/** A hair's breadth of a picture: a time that falls on one may come out just before it. */
const HAIR = 1e-4;

/** The place at `at` of a row of `count`, by what happens beyond its ends; null where nothing shows. */
export function placeInRow(at: number, count: number, end: MovingEnd): number | null {
  const n = Math.floor(at + HAIR);
  if (count < 1) return null;
  if (n >= 0 && n < count) return n;
  if (end === 'BLANK') return null;
  return end === 'LOOP' ? ((n % count) + count) % count : n < 0 ? 0 : count - 1;
}

/** The number of a movie's picture at `seconds` from its first one. */
export const moviePictureAt = (
  m: Pick<MovieData, 'frames' | 'fps'>,
  seconds: number,
  end: MovingEnd = 'HOLD',
): number | null => placeInRow(seconds * m.fps, m.frames, end);

/** What a moving picture shows at `seconds` of it, as the id of an image; null: nothing. */
export function movingImageId(doc: SceneDoc, from: MovingSource, seconds: number): string | null {
  if (from.movie) {
    const m = doc.getMovie(from.movie);
    const n = m && moviePictureAt(m, seconds, from.end);
    return n === null ? null : `movie:${from.movie}:${n}`;
  }
  const shot = from.shot ? getShots(doc).find((s) => s.id === from.shot) : undefined;
  if (!shot) return null;
  const { fps } = doc.getScene();
  const speed = doc.getShotFilm(shot.id).speed || 1;
  // (at the film's own rate: a picture a film frame, as the shot itself is seen)
  const first = Math.round(shot.frame_start);
  const last = Math.round(shot.frame_end);
  const count = Math.max(1, Math.round((last - first + 1) / speed));
  const n = placeInRow(seconds * fps, count, from.end);
  return n === null ? null : `shot:${shot.id}:${Math.min(last, first + n * speed)}`;
}

/** The same on a surface at a scene frame. */
export const movingImageAt = (doc: SceneDoc, m: MovingPicture, frame: number, fps: number): string | null =>
  movingImageId(doc, m, m.offset + ((frame - m.start) / fps) * m.speed);

/** What such an id names. */
export function parseMovingId(
  id: string,
): { movie: string; picture: number } | { shot: string; frame: number } | null {
  const at = id.indexOf(':');
  if (at < 0) return null;
  const cut = id.lastIndexOf(':');
  const kind = id.slice(0, at);
  const number = Number(id.slice(cut + 1));
  if (cut === at || !Number.isFinite(number)) return null;
  const name = id.slice(at + 1, cut);
  return kind === 'movie'
    ? { movie: name, picture: number }
    : kind === 'shot'
      ? { shot: name, frame: number }
      : null;
}

// ---------------------------------------------------------------------------- as images

const MIME = { JPEG: 'image/jpeg', PNG: 'image/png' } as const;

/** SceneDoc.getImage for the ids of this module. */
export function movingImage(doc: SceneDoc, id: string): ImageData | null {
  const at = parseMovingId(id);
  if (!at) return null;
  if ('shot' in at) {
    const d = doc.drawnShots.get(id);
    return d ? { id, name: id, mime: 'image/png', width: d.width, height: d.height } : null;
  }
  const m = doc.getMovie(at.movie);
  if (!m || at.picture < 0 || at.picture >= m.frames) return null;
  return { id, name: `${m.name} ${at.picture + 1}`, mime: MIME[m.type], width: m.width, height: m.height };
}

/** SceneDoc.getImageBytes for the ids of this module. */
export function movingImageBytes(doc: SceneDoc, id: string): Uint8Array | null {
  const at = parseMovingId(id);
  if (!at) return null;
  if ('shot' in at) return doc.drawnShots.get(id)?.bytes ?? null;
  const m = doc.movieFiles && doc.getMovie(at.movie);
  if (!m || at.picture < 0 || at.picture >= m.frames) return null;
  return doc.movieFiles!(m, at.picture, 'FULL') ?? null;
}

// ---------------------------------------------------------------------------- mean colours

const packed = new Map<string, Uint8Array>();

/** The mean colour of a movie's picture, linear. */
export function movieMean(m: Pick<MovieData, 'files' | 'means'>, picture: number): [number, number, number] {
  let b = packed.get(m.files);
  if (!b) {
    if (packed.size > 64) packed.clear();
    packed.set(m.files, (b = base64Decode(m.means)));
  }
  const at = picture * 3;
  const v = (k: number) => srgbToLinear((b[at + k] ?? 128) / 255);
  return [v(0), v(1), v(2)];
}

/** The mean colour of what such an id names; null when it is not known (yet). */
export function movingMean(doc: SceneDoc, id: string): [number, number, number] | null {
  const at = parseMovingId(id);
  if (!at) return null;
  if ('shot' in at) return doc.drawnShots.get(id)?.mean ?? null;
  const m = doc.getMovie(at.movie);
  return m && movieMean(m, at.picture);
}

/** What a moving picture is called; undefined when it is gone. */
export const movingName = (doc: SceneDoc, m: MovingSource): string | undefined =>
  m.movie ? doc.getMovie(m.movie)?.name : getShots(doc).find((s) => s.id === m.shot)?.name;

// ---------------------------------------------------------------------------- at a frame

/** What a lamp shines with while the colour of its picture is not known. */
const UNKNOWN: readonly [number, number, number] = [0.18, 0.2, 0.24];

/** A material with the pictures its moving ones show at a scene frame (the same one when it has none). */
export function materialAt<T extends Pick<MaterialData, 'textures'>>(
  doc: SceneDoc,
  m: T,
  frame: number,
  fps: () => number,
): T {
  let textures: Record<string, TextureSlot | null | undefined> | null = null;
  for (const [channel, slot] of Object.entries(m.textures ?? {}) as [string, TextureSlot | null][]) {
    if (!slot?.moving) continue;
    textures ??= { ...m.textures };
    textures[channel] = { ...slot, image: movingImageAt(doc, slot.moving, frame, fps()) ?? '' };
  }
  return textures ? { ...m, textures } : m;
}

/** A lamp in the colour its moving picture has at a scene frame. */
export function lightAt<T extends Pick<LightData, 'color' | 'shows'>>(
  doc: SceneDoc,
  l: T,
  frame: number,
  fps: () => number,
): T {
  if (!l.shows) return l;
  const id = movingImageAt(doc, l.shows, frame, fps());
  const mean = id ? (movingMean(doc, id) ?? UNKNOWN) : [0, 0, 0];
  return { ...l, color: l.color.map((v, k) => v * mean[k]) as [number, number, number] };
}

// ---------------------------------------------------------------------------- who shows what

/** The moving pictures that surfaces and lamps show. */
export function movingOnSurfaces(
  doc: SceneDoc,
): { of: 'MATERIAL' | 'LIGHT'; id: string; name: string; moving: MovingPicture }[] {
  const out: ReturnType<typeof movingOnSurfaces> = [];
  for (const m of doc.listMaterials())
    for (const slot of Object.values(m.textures ?? {}))
      if (slot?.moving) out.push({ of: 'MATERIAL', id: m.id, name: m.name, moving: slot.moving });
  for (const l of doc.listLights())
    if (l.shows) out.push({ of: 'LIGHT', id: l.id, name: l.name, moving: l.shows });
  return out;
}
