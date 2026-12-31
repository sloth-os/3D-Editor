import { filmSample } from '../audio/mixer';
import type { SceneDoc } from '../doc/scene-doc';
import type { FilmFrameOptions } from '../film/frame';
import { filmTimecode, filmTimeline, type FilmShot, type FilmTimeline } from '../film/timeline';
import { ExportError } from './errors';
import { checkLayers } from './film-layers';
import { filmExportSize, type FilmExportParams, type FilmSubtitleMode } from './film-params';
import { MAX_EXPORT_FRAMES, slugify } from './plan';

/*
 * What a film export writes: which frames of the film, how large, from which sample of the mix on. Frame k
 * of the file is film frame `from` + k; its sound begins at the sample the mixer gives film frame `from`.
 */

/** A shot (or the part of it) in the file. */
export interface FilmExportShot {
  id: string;
  name: string;
  /** Frames of the file. */
  start: number;
  frames: number;
}

export interface FilmExportPlan {
  /** First and last film frame. */
  from: number;
  to: number;
  frames: number;
  fps: number;
  width: number;
  height: number;
  shots: FilmExportShot[];
  /** Samples of the film's mix (48 kHz): the first, and how many. */
  sampleFrom: number;
  samples: number;
  subtitles: FilmSubtitleMode;
  /** How every frame is asked for (`renderFilmFrame`). */
  options: Omit<FilmFrameOptions, 'shotPicture'>;
  /** Film frame of the poster. */
  poster: number;
  /** Base of the files' names: the film's title. */
  slug: string;
  warnings: string[];
}

function findShot(film: FilmTimeline, ref: string): FilmShot {
  const byId = film.shots.find((s) => s.shot.id === ref);
  if (byId) return byId;
  const named = film.shots.filter((s) => s.shot.name === ref);
  const loose = named.length
    ? named
    : film.shots.filter((s) => s.shot.name.trim().toLowerCase() === ref.trim().toLowerCase());
  if (loose.length === 1) return loose[0];
  if (loose.length > 1)
    throw new ExportError(`${loose.length} shots are named '${ref}': give the id of one`, 'INVALID_PARAMS');
  const names = film.shots.map((s) => s.shot.name);
  throw new ExportError(
    `The film has no shot '${ref}' (its shots: ${names.slice(0, 12).join(', ')}${names.length > 12 ? ', …' : ''}; disabled shots are not in it)`,
    'NOT_FOUND',
  );
}

/** The plan of an export of the film of `doc`. Throws an ExportError for what cannot be exported. */
export function planFilmExport(doc: SceneDoc, params: FilmExportParams): FilmExportPlan {
  const film = filmTimeline(doc);
  if (!film.shots.length)
    throw new ExportError(
      'The film has no shots: make some first (film.shots_from_script, desk.shot_add), or enable one',
      'INVALID_PARAMS',
    );
  const settings = doc.getFilm();
  const warnings: string[] = [];
  let from = params.range?.from ?? 0;
  let to = params.range?.to ?? film.length - 1;
  if (params.range?.shots) {
    const shots = params.range.shots.map((s) => findShot(film, s));
    from = Math.min(...shots.map((s) => s.start));
    to = Math.max(...shots.map((s) => s.start + s.length - 1));
  }
  if (from >= film.length || to < from)
    throw new ExportError(
      `The film has frames 0 to ${film.length - 1} (${filmTimecode(film.length, film.fps)} at ${film.fps} fps): from ${from} to ${to} is no part of it`,
      'INVALID_PARAMS',
    );
  if (to >= film.length) {
    warnings.push(`the film ends at frame ${film.length - 1}: range.to ${to} is past it`);
    to = film.length - 1;
  }
  const frames = to - from + 1;
  if (frames > MAX_EXPORT_FRAMES)
    throw new ExportError(
      `The export has ${frames} frames, more than ${MAX_EXPORT_FRAMES}: export it in parts (range)`,
      'INVALID_PARAMS',
    );
  const { width, height } = filmExportSize(doc.getRender(), params);
  const subtitles = params.subtitles ?? (settings.burn_subtitles ? 'BURN' : 'FILES');
  const shots = film.shots
    .map((s) => {
      const a = Math.max(from, s.start);
      const b = Math.min(to + 1, s.start + s.length);
      return { id: s.shot.id, name: s.shot.name, start: a - from, frames: b - a };
    })
    .filter((s) => s.frames > 0);
  if (params.layers.length) checkLayers(doc, shots);
  const longest = shots.reduce<FilmExportShot | null>((m, s) => (m && m.frames >= s.frames ? m : s), null);
  let poster = from + (longest ? longest.start + Math.floor(longest.frames / 2) : 0);
  if (params.poster_frame !== undefined) {
    poster = Math.min(to, Math.max(from, params.poster_frame));
    if (poster !== params.poster_frame)
      warnings.push(`poster_frame ${params.poster_frame} is not exported: the poster shows frame ${poster}`);
  }
  const bare = film.shots.filter(
    (s) => s.start <= to && s.start + s.length > from && !(s.shot.camera && doc.getObject(s.shot.camera)),
  );
  if (bare.length && params.boards === 'NEVER')
    throw new ExportError(
      `Shot '${bare[0].shot.name}' has no camera: give it one, or export with boards MISSING, which shows its storyboard or a slate`,
      'INVALID_PARAMS',
    );
  if (bare.length)
    warnings.push(
      `${bare.length === 1 ? 'a shot without a camera shows' : `${bare.length} shots without a camera show`} a storyboard panel or a slate: ${bare
        .slice(0, 12)
        .map((s) => s.shot.name)
        .join(', ')}${bare.length > 12 ? ', …' : ''}`,
    );
  const sampleFrom = filmSample(from, film.fps);
  return {
    from,
    to,
    frames,
    fps: film.fps,
    width,
    height,
    shots,
    sampleFrom,
    samples: filmSample(to + 1, film.fps) - sampleFrom,
    subtitles,
    options: {
      width,
      height,
      quality: params.quality,
      boards: params.boards,
      subtitles: subtitles === 'BURN',
    },
    poster,
    slug: slugify(settings.title) || 'film',
    warnings,
  };
}
