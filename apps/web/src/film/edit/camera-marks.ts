import {
  filmShotAt,
  marksSeen,
  saidOf,
  thingIn,
  type CameraMarkData,
  type FilmShot,
  type MarkRow,
  type SceneDoc,
  type SeenMark,
  type Vec3,
} from '@3d-editor/core';
import { toast } from '../../app/store';
import { run, runResult } from '../../editor/editor';
import { transportOf } from '../../playback/transport';
import type { ProjectSession } from '../../project/session';
import { currentShotView } from '../../ui/director/ShotList';
import { viewFromCamera } from '../../ui/director/shots';
import { goTo } from '../review/go';
import { lastFrame } from './model';
import { chooseMark, editStateOf } from './state';

/*
 * The marks a shot's camera goes through (docs/film-editing.md "Several pictures in one shot"), as the edit
 * timeline and the panel Clip show them: when they are in the film, what they say in a few words, and what is
 * done to one of them. Every change is film.camera_mark.
 */

/** Scene frames of a shot that go by in a second of the film. */
const perSecond = (s: Pick<ProjectSession, 'doc'>, shot: FilmShot): number =>
  s.doc.getScene().fps * shot.speed;

/** The film frame at which a shot shows a frame of its scene, counted from its first one. */
const filmFrame = (shot: FilmShot, at: number): number =>
  Math.min(shot.start + shot.length - 1, Math.round(shot.start + at / shot.speed));

/**
 * How many scene frames into a shot one is: at the film's playhead, or, while one looks round in the scene, at the
 * frame it shows; null outside the shot. A frame that is held is its last one.
 */
export function framesIn(s: ProjectSession, shot: FilmShot): number | null {
  const last = lastFrame(shot);
  if (s.view.filmView.peek()) {
    const at = transportOf(s).frame.peek() - shot.start;
    return at < 0 || at >= shot.length ? null : Math.min(last, Math.round(at * shot.speed));
  }
  const at = s.state.frame - shot.shot.frame_start;
  return at < 0 || at > last ? null : at;
}

// ---------------------------------------------------------------- in a few words

/** What a word of a mark that names something is called in the film. */
export function calledIn(doc: SceneDoc, ref: string): string {
  const o = doc.getObject(ref);
  if (!o) return ref;
  return doc.getFilm().cast.find((r) => r.actor === ref)?.name ?? o.name;
}

/** The name a mark gives somebody or something: what the script calls them, else the object's own. */
export function nameFor(doc: SceneDoc, shot: FilmShot, object: string): string {
  const said = saidOf(doc, shot.film);
  const names = [
    ...doc
      .getFilm()
      .cast.filter((r) => r.actor === object)
      .map((r) => r.name),
    doc.getObject(object)?.name ?? object,
  ];
  return names.find((n) => thingIn(doc, n, said) === object) ?? object;
}

/** Where a camera stands round somebody: 0 before their face, 90 at their left hand. */
export function sideWords(deg: number): string {
  const d = Math.abs(deg);
  const hand = deg > 0 ? 'left' : 'right';
  if (d < 15) return 'from the front';
  if (d < 70) return `from the front, their ${hand}`;
  if (d <= 110) return `their ${hand} side`;
  return d < 165 ? `from behind, their ${hand}` : 'from behind';
}

const point = (p: Readonly<Vec3>): string => `a point (${p.map((v) => +v.toFixed(1)).join(', ')})`;
export const placeWords = (doc: SceneDoc, v: string | Readonly<Vec3>): string =>
  typeof v === 'string' ? calledIn(doc, v) : point(v);

/** What a mark says of its picture: the first one all of it, those after it what is new at them. */
export function markWords(doc: SceneDoc, row: MarkRow): string {
  const m: CameraMarkData = row.mark === 1 ? row.all : row.own;
  const whom = typeof row.all.look === 'string' ? row.all.look : row.all.who;
  const words = [
    ...(m.who ? [calledIn(doc, m.who)] : []),
    ...(m.spot ? [`from ${m.spot}`] : []),
    // (from a view: whom it shows says more than where it is)
    ...(m.at && typeof m.look !== 'string' ? ['a place of its own'] : []),
    ...(m.look !== undefined && m.look !== m.who
      ? [m.at && typeof m.look === 'string' ? calledIn(doc, m.look) : `looks at ${placeWords(doc, m.look)}`]
      : []),
    ...(m.framing ? [m.framing.replace(/_/g, ' ')] : []),
    ...(m.distance ? [`${+m.distance.toFixed(1)} m off`] : []),
    ...(m.side_deg !== undefined && (row.mark > 1 || Math.abs(m.side_deg) >= 15)
      ? [sideWords(m.side_deg)]
      : []),
    ...(m.lens_mm ? [`${Math.round(m.lens_mm)} mm`] : []),
    ...(m.focus !== undefined
      ? [`sharp on ${typeof m.focus === 'number' ? `${+m.focus.toFixed(1)} m` : placeWords(doc, m.focus)}`]
      : []),
    ...(m.then === 'FOLLOW' ? [`goes along${whom ? ` with ${calledIn(doc, whom)}` : ''}`] : []),
  ];
  return words.join(', ') || 'as before';
}

/** When a mark is, in the film's seconds from the shot's beginning. */
export function markTimes(row: MarkRow): string {
  const s = (v: number) => String(+v.toFixed(1));
  if (row.mark === 1) return 'begins';
  return `${s(row.leaves_s)} → ${s(row.there_s)} s`;
}

// ---------------------------------------------------------------- changing them

interface Answer {
  mark: number | null;
}

/** One change of a shot's marks; the one it was is chosen then. */
function change(s: ProjectSession, shot: FilmShot, params: Record<string, unknown>): boolean {
  const r = runResult('film.camera_mark', { shot: shot.shot.id, ...params }, 'ui');
  if (!r?.ok) return false;
  // (0: one was taken out, and none of the others is chosen; X pressed twice must not take the shot out)
  const { mark } = r.result as Answer;
  editStateOf(s).chosen.value = chooseMark(shot.shot.id, mark ?? 0);
  return true;
}

const markNow = (s: ProjectSession, shot: FilmShot, mark: number): SeenMark | undefined =>
  marksSeen({ shot: shot.shot, film: s.doc.getShotFilm(shot.shot.id) })[mark - 1];

/** The frame of the film at which the camera is at a mark. */
export function frameAtMark(s: ProjectSession, shot: FilmShot, mark: number): number {
  const m = markNow(s, shot, mark);
  return filmFrame(shot, m?.to ?? 0);
}

/** Chooses a mark and goes to the moment the camera is there. */
export function goToMark(s: ProjectSession, shot: FilmShot, mark: number): void {
  editStateOf(s).chosen.value = chooseMark(shot.shot.id, mark);
  transportOf(s).seek(frameAtMark(s, shot, mark));
}

/** A mark with other words; the playhead stays with it when its moment changes. */
export function setMark(
  s: ProjectSession,
  shot: FilmShot,
  mark: number,
  params: Record<string, unknown>,
): boolean {
  const t = transportOf(s);
  const with_ = Math.abs(t.frame.peek() - frameAtMark(s, shot, mark)) <= 1;
  if (!change(s, shot, { mark, ...params })) return false;
  if (with_) t.seek(frameAtMark(s, shot, mark));
  return true;
}

/** The camera comes to a mark at another moment (scene frames from the shot's first one), its way with it. */
export const moveMark = (s: ProjectSession, shot: FilmShot, mark: number, at: number): boolean =>
  setMark(s, shot, mark, { time: at / perSecond(s, shot) });

/** Seconds a way takes, as the operators count them. */
const SHORTEST_WAY = 0.05;

/** The camera sets off for a mark earlier or later, and is there when it was. */
export function leaveAt(s: ProjectSession, shot: FilmShot, mark: number, from: number): boolean {
  const m = markNow(s, shot, mark);
  if (!m) return false;
  const k = perSecond(s, shot);
  return setMark(s, shot, mark, {
    travel: Math.max(SHORTEST_WAY, (m.to - from) / k),
    ...(m.own.lands ? {} : { time: from / k }),
  });
}

/** It is there earlier or later, and sets off when it did. */
export function arriveAt(s: ProjectSession, shot: FilmShot, mark: number, to: number): boolean {
  const m = markNow(s, shot, mark);
  if (!m) return false;
  const k = perSecond(s, shot);
  return setMark(s, shot, mark, {
    travel: Math.max(SHORTEST_WAY, (to - m.from) / k),
    ...(m.own.lands ? { time: to / k } : {}),
  });
}

const TURN_FIRST = 'Look round from the film first, for the picture you want';

/** The shot one is in: at the film's playhead, or, while one looks round, the one with the scene's frame. */
export function shotHere(s: ProjectSession): FilmShot | null {
  const t = transportOf(s);
  if (s.view.filmView.peek()) return t.shotNow();
  const at = t.frameOfScene(s.state.frame);
  return at === null ? null : (filmShotAt(t.film, at) ?? null);
}

/**
 * The camera is there at the playhead: with the picture the viewport shows, turned by hand, or with the one the film
 * shows, which it then keeps.
 */
export function markHere(s: ProjectSession, shot: FilmShot | null = shotHere(s)): void {
  if (!shot) return toast('Move the playhead into a shot first');
  const at = framesIn(s, shot);
  if (at === null) return toast(`Move the playhead into ${shot.shot.name} first`);
  const { camera, frame_start } = shot.shot;
  const view = s.view.filmView.peek()
    ? camera && viewFromCamera(s.doc, camera, frame_start + at)
    : currentShotView(s);
  if (!view) return toast(TURN_FIRST);
  if (change(s, shot, { time: at / perSecond(s, shot), lands: true, from_view: view }))
    goTo(s, filmFrame(shot, at));
}

/** A mark that is there gets the picture the viewport shows. */
export function markFromView(s: ProjectSession, shot: FilmShot, mark: number): void {
  const view = s.view.filmView.peek() ? null : currentShotView(s);
  if (!view) return toast(TURN_FIRST);
  if (change(s, shot, { mark, from_view: view })) goTo(s, frameAtMark(s, shot, mark));
}

export const takeMarkOut = (s: ProjectSession, shot: FilmShot, mark: number): boolean =>
  change(s, shot, { mark, remove: true });

/** The camera goes to its marks anew, where people stand and walk by now. */
export const layMarksAgain = (shot: FilmShot): boolean =>
  run('film.camera', { shot: shot.shot.id, marks: 'AGAIN' }, 'ui');

/** The first words of the lines and actions of a shot: a mark can go by them. */
export function cueWords(shot: FilmShot): { words: string; of: string }[] {
  const { lines = [], beats = [] } = shot.film.plan ?? {};
  const first = (text: string) =>
    text
      .replace(/\s+/g, ' ')
      .trim()
      .split(' ')
      .slice(0, 5)
      .join(' ')
      .replace(/[.,;:!?…]+$/, '');
  const all = [
    ...lines.map((l) => ({ at: l.frame, words: first(l.text), of: l.speaker })),
    ...beats.map((b) => ({ at: b.frame, words: first(b.text), of: '' })),
  ];
  const seen = new Set<string>();
  return all
    .sort((a, b) => a.at - b.at)
    .filter((x) => x.words && !seen.has(x.words) && seen.add(x.words))
    .map(({ words, of }) => ({ words, of }));
}
