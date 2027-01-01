import type { SceneDoc } from '../doc/scene-doc';
import { tellsLine } from './breakdown';
import { filmNotes, noteMeant, noteWords, type FilmNote, type OpenNotes } from './notes';
import { MAX_SHEET_FRAMES, filmSheetFrames, type SheetFrame } from './overview';
import {
  filmPictureAt,
  filmStrips,
  filmTimeline,
  sceneFrameOf,
  type FilmStrip,
  type FilmTimeline,
} from './timeline';
import { titlePlain } from './title-layout';

/*
 * Which pictures of a film are looked at, and what each is to show: whoever judges a picture has to know what
 * it was made for.
 */

/** What is asked to be seen. Several of these together: all of it. Nothing: every shot. */
export interface FilmPick {
  /** Numbers of script scenes: their shots. */
  scenes?: readonly string[];
  /** Ids or names of shots. */
  shots?: readonly string[];
  /** Pictures of every shot, evenly inside it (default 1: its middle). */
  per_shot?: number;
  /** Single film frames. */
  frames?: readonly number[];
  /** A stretch of the film, a picture at every `every`-th frame (default: 12 pictures). */
  range?: { from: number; to: number; every?: number };
  /** The frames open notes of the review stand at, of these shots and scenes or of the whole film. */
  notes?: OpenNotes;
}

/** A picture to look at. */
export interface FilmLook extends SheetFrame {
  /** Number of its script scene, and the frame of the scene's own time it shows; null between the shots. */
  scene: string | null;
  scene_frame: number | null;
  /** Seconds into its shot, and the shot's length. */
  into: number;
  seconds: number;
  /** Size and movement of the picture, and what the shot is to show, in the script's words. */
  picture: string;
  shows: string;
  who: string[];
  /** Who says what at this moment. */
  says: string[];
  /** Titles, subtitles and other layers that lie over it. */
  over: string[];
  /** With `notes`: the open notes that stand at this frame. */
  notes?: FilmNote[];
}

/** Pictures of a stretch without `every`. */
const STRETCH = 12;

/** The pictures asked for, in the order of the film, each once; and shots that there are not. */
export function filmLooks(doc: SceneDoc, pick: FilmPick = {}): { looks: FilmLook[]; unknown: string[] } {
  const film = filmTimeline(doc);
  const unknown: string[] = [];
  const at = new Map<number, SheetFrame>();
  const take = (list: readonly SheetFrame[]): void => {
    for (const f of list) if (!at.has(f.frame)) at.set(f.frame, f);
  };
  const wanted = new Set<string>();
  for (const ref of pick.shots ?? []) {
    const hit = film.shots.filter((s) => s.shot.id === ref || s.shot.name === ref);
    if (!hit.length) unknown.push(`shot ${ref}`);
    for (const s of hit) wanted.add(s.shot.id);
  }
  for (const n of pick.scenes ?? []) {
    const hit = film.shots.filter((s) => s.film.scene === n);
    if (!hit.length) unknown.push(`scene ${n}`);
    for (const s of hit) wanted.add(s.shot.id);
  }
  const frames = [...(pick.frames ?? [])];
  if (pick.range) {
    const from = Math.max(0, Math.round(pick.range.from));
    const to = Math.min(film.length - 1, Math.round(pick.range.to));
    const every = Math.max(1, Math.round(pick.range.every ?? Math.max(1, (to - from) / (STRETCH - 1))));
    for (let f = from; f <= to && frames.length < MAX_SHEET_FRAMES; f += every) frames.push(f);
  }
  const which = pick.notes;
  const notes = which
    ? filmNotes(film).filter((n) => noteMeant(n, which) && (!wanted.size || wanted.has(n.shot.id)))
    : [];
  frames.push(...new Set(notes.map((n) => n.frame)));
  const inside = frames.filter((f) => f >= 0 && f < film.length);
  if (inside.length < frames.length)
    unknown.push(...frames.filter((f) => !(f >= 0 && f < film.length)).map((f) => `film frame ${f}`));
  if (inside.length) take(filmSheetFrames(doc, { frames: inside }));
  if (!pick.notes && (wanted.size || (!pick.shots && !pick.scenes && !pick.frames && !pick.range)))
    take(
      filmSheetFrames(doc, { per_shot: pick.per_shot ?? 1, ...(wanted.size ? { shots: [...wanted] } : {}) }),
    );
  const strips = filmStrips(doc, film);
  return {
    looks: [...at.values()]
      .sort((a, b) => a.frame - b.frame)
      .map((f) => {
        const here = notes.filter((n) => n.frame === f.frame);
        return { ...lookOf(doc, film, strips, f), ...(here.length ? { notes: here } : {}) };
      }),
    unknown,
  };
}

function lookOf(doc: SceneDoc, film: FilmTimeline, strips: readonly FilmStrip[], f: SheetFrame): FilmLook {
  const s = film.shots.find((x) => x.shot.id === f.shot);
  const mix = filmPictureAt(film, f.frame)?.mix;
  const now = strips.filter((x) => x.start <= f.frame && x.start + x.length > f.frame);
  const plan = s?.film.plan;
  const words = (v: string | null | undefined): string => (v ?? '').replace(/_/g, ' ');
  const says = now.flatMap(({ strip }) => {
    const speech = strip.type === 'SOUND' && strip.sound ? doc.getSound(strip.sound)?.speech : null;
    return speech?.text ? [`${speech.speaker || strip.speaker || 'Somebody'}: ${speech.text}`] : [];
  });
  return {
    ...f,
    scene: s?.film.scene || null,
    scene_frame: s ? Math.round(sceneFrameOf(s, f.frame)) : null,
    into: s ? round((f.frame - s.start) / film.fps) : 0,
    seconds: s ? round(s.length / film.fps) : 0,
    picture: [
      words(s?.shot.framing),
      s?.shot.move === 'locked_off' ? '' : words(s?.shot.move),
      s && !s.shot.camera ? 'no camera' : '',
      mix ? `${words(mix.transition.type.toLowerCase())}, ${Math.round(mix.t * 100)} %` : '',
    ]
      .filter(Boolean)
      .join(', '),
    shows: (plan?.text || s?.shot.notes || '').replace(/\s+/g, ' ').trim(),
    who: plan?.who ?? s?.shot.subjects.flatMap((id) => doc.getObject(id)?.name ?? []) ?? [],
    says,
    over: now.flatMap(({ strip }) =>
      strip.type === 'SOUND' ? [] : [strip.text ? titlePlain(strip.text).replace(/\s+/g, ' ') : strip.name],
    ),
  };
}

const round = (v: number): number => Math.round(v * 100) / 100;

/**
 * A picture in one line: its number on the sheet, when it is, and what it is to show. `again`: another
 * picture of a shot that has been told already, so only what is new.
 */
export function lookLine(x: FilmLook, n: number, again = false): string {
  const when = x.shot ? `${x.name}, ${x.into.toFixed(1)} of ${x.seconds.toFixed(1)} s` : 'between the shots';
  return (
    `${n}. ${when} (film frame ${x.frame}, ${x.timecode})${x.picture && !again ? `, ${x.picture}` : ''}` +
    `${x.shows && !again ? `: ${x.shows.slice(0, 220)}` : ''}${x.says.map((t) => ` [${speaks(x.shows, t)}]`).join('')}` +
    `${x.over.map((t) => ` [over it: ${t.slice(0, 80)}]`).join('')}` +
    (x.notes ?? []).map((m) => ` [${noteWords(m)}, id ${m.note.id}]`).join('')
  );
}

/** Who speaks at this moment, with the words where the shot's description does not hold them. */
function speaks(shows: string, said: string): string {
  const [, who, words] = /^(.*?): (.*)$/s.exec(said) ?? ['', 'Somebody', said];
  return tellsLine(shows, words) ? `${who} speaks` : `${who} says: ${words}`;
}
