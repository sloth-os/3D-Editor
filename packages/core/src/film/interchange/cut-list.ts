import type { SceneDoc } from '../../doc/scene-doc';
import type { StripData, TransitionData } from '../../doc/types';
import { filmStrips, filmTimeline, type FilmTimeline } from '../timeline';

/*
 * The cut as other programs see it: pieces of picture files one after the other. The files are the film as it is
 * exported (FILM: one file, every shot a piece of it, titles and transitions in the picture already) or one file for
 * each shot (SHOTS: named after it, each from its first frame).
 */

export const CUT_MEDIA = ['FILM', 'SHOTS'] as const;
export type CutMedia = (typeof CUT_MEDIA)[number];

/** A stretch of the film: a shot, or what lies between shots (a card, a breath, the credits). */
export interface CutPiece {
  kind: 'SHOT' | 'BETWEEN';
  /** The shot's id ('' between shots). */
  id: string;
  name: string;
  scene: string;
  /** Where it lies in the film and how long, in film frames. */
  start: number;
  length: number;
  /** The file it comes from (null: black, with a file for each shot) and its first frame there. */
  file: string | null;
  source: number;
  /** All frames that file has. */
  available: number;
  sceneFrames: [number, number] | null;
  camera: string;
  transition: TransitionData | null;
  ending: TransitionData | null;
  /** What the script wants to see in it. */
  text: string;
}

export interface CutSound {
  strip: StripData;
  start: number;
  length: number;
}

export interface CutList {
  title: string;
  fps: number;
  length: number;
  media: CutMedia;
  /** The film's own file (FILM). */
  file: string;
  pieces: CutPiece[];
  sounds: CutSound[];
}

/** A name that every file system takes. */
export const fileName = (name: string): string =>
  name
    .replace(/[\\/:*?"<>|\p{Cc}]+/gu, '_')
    .replace(/^[\s.]+|[\s.]+$/g, '')
    .slice(0, 120) || 'film';

/** The shots of the film as pieces of files. `file`: the film's file; SHOTS: its {shot} is the shot's name. */
export function cutList(
  doc: SceneDoc,
  o: { media?: CutMedia; file?: string } = {},
  film: FilmTimeline = filmTimeline(doc),
): CutList {
  const title = doc.getFilm().title.trim() || 'Untitled';
  const media = o.media ?? 'FILM';
  const file = o.file ?? (media === 'FILM' ? `${fileName(title)}.mp4` : '{shot}.mp4');
  const pieces: CutPiece[] = [];
  const between = (name: string, start: number, length: number) => {
    if (length > 0)
      pieces.push({
        ...{ kind: 'BETWEEN', id: '', name, scene: '', start, length },
        ...{ file: media === 'FILM' ? file : null, source: media === 'FILM' ? start : 0 },
        ...{ available: media === 'FILM' ? film.length : length },
        ...{ sceneFrames: null, camera: '', transition: null, ending: null, text: '' },
      });
  };
  for (const s of film.shots) {
    between(`before ${s.shot.name}`, s.start - s.gap, s.gap);
    pieces.push({
      kind: 'SHOT',
      id: s.shot.id,
      name: s.shot.name,
      scene: s.film.scene,
      start: s.start,
      length: s.length,
      file: media === 'FILM' ? file : file.replace(/\{shot\}/g, fileName(s.shot.name)),
      source: media === 'FILM' ? s.start : 0,
      available: media === 'FILM' ? film.length : s.length,
      sceneFrames: [s.shot.frame_start, s.shot.frame_end],
      camera: (s.shot.camera && doc.getObject(s.shot.camera)?.name) || '',
      transition: s.transition,
      ending: s.ending,
      text: s.film.plan?.text ?? '',
    });
  }
  between('end', film.length - film.tail, film.tail);
  const sounds = filmStrips(doc, film).flatMap(({ strip, start, length }): CutSound[] => {
    if (strip.type !== 'SOUND' || strip.mute) return [];
    const from = Math.max(0, start);
    const to = Math.min(film.length, start + length);
    return to > from ? [{ strip, start: from, length: to - from }] : [];
  });
  return { title, fps: film.fps, length: film.length, media, file, pieces, sounds };
}
