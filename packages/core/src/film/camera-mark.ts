import { fcurveKey, type SceneDoc } from '../doc/scene-doc';
import type { CameraMarkData, CameraMarks, ShotData, ShotFilmData } from '../doc/types';
import { ContentHash } from '../util/content-hash';

/*
 * Whether a shot's camera still stands and moves as the program placed it: then it may be placed anew when what it
 * shows has changed. One that somebody has touched is theirs.
 */

/** A mark of how a camera stands, moves and sees; null when there is none. */
export function cameraMark(doc: SceneDoc, id: string | null): string | null {
  const o = id ? doc.getObject(id) : null;
  if (!o || o.type !== 'CAMERA' || !o.data) return null;
  const { id: _id, name: _name, ...lens } = doc.getCamera(o.data) ?? { id: '', name: '' };
  const h = new ContentHash()
    .value([o.location, o.rotation_euler, o.scale, o.parent ?? null])
    .value(o.constraints.map((c) => [c.type, c.target ?? null, c.influence, c.mute, c.params]))
    .value(lens);
  const curves = [...doc.listFCurves(o.id), ...doc.listFCurves(o.data)]
    .map((c) => ({ key: fcurveKey({ ...c, target_id: '' }), c }))
    .sort((a, b) => (a.key < b.key ? -1 : 1));
  for (const { key, c } of curves)
    h.value([
      key,
      c.extrapolation,
      c.modifiers?.length ?? 0,
      c.keyframes.map((k) => [k.frame, k.value, k.interpolation]),
    ]);
  return h.digest();
}

/** Notes in a shot's plan how the camera it was given stands now. */
export function markCamera(doc: SceneDoc, shot: { id: string; camera: string | null }): void {
  const { plan } = doc.getShotFilm(shot.id);
  const camera = cameraMark(doc, shot.camera);
  if (plan && camera) doc.updateShotFilm(shot.id, { plan: { ...plan, camera } });
}

/** Whether the camera of a shot is one the program placed and nobody has touched since. */
export function placedByProgram(doc: SceneDoc, shot: { id: string; camera: string | null }): boolean {
  const mark = doc.getShotFilm(shot.id).plan?.camera;
  return !!mark && cameraMark(doc, shot.camera) === mark;
}

/** Whether the camera of a shot still goes through its marks (camera-marks.ts) as it was laid. */
export function marksStand(doc: SceneDoc, shot: { id: string; camera: string | null }): boolean {
  const made = doc.getShotFilm(shot.id).camera_marks?.made;
  return !!made && cameraMark(doc, shot.camera) === made;
}

/**
 * Which marks of a camera a shot shows that lasts so many scene frames after its first one: from the one the camera is
 * at, or comes from, as the shot begins, up to the last one it sets off for. A trim or a cut can leave others outside;
 * they stay on record for a trim that brings them back.
 */
export function marksInSight(marks: readonly CameraMarkData[], length: number): [first: number, end: number] {
  let first = 0;
  while (first + 1 < marks.length && marks[first + 1].to <= 0) first++;
  let end = marks.length;
  while (end > first + 1 && marks[end - 1].from > length) end--;
  return [first, end];
}

/** A mark a shot shows. */
export interface SeenMark {
  /** Its number, from 1: the picture the shot begins with. */
  mark: number;
  /** Its place among all marks on record. */
  index: number;
  /** When the camera sets off for it and when it is there, scene frames from the shot's first one. */
  from: number;
  to: number;
  /** From when until when the camera is at it in the shot; null: the shot begins or ends on the way. */
  rests: [number, number] | null;
  /** What it says itself, but for words that are not in the shot, and the way to the one it begins with. */
  own: CameraMarkData;
}

/** The marks a shot shows, by their numbers. */
export function marksSeen(x: {
  shot: Pick<ShotData, 'frame_start' | 'frame_end'>;
  film: Pick<ShotFilmData, 'camera_marks'>;
}): SeenMark[] {
  const marks = x.film.camera_marks?.marks ?? [];
  const length = x.shot.frame_end - x.shot.frame_start;
  const [first, end] = marksInSight(marks, length);
  return marks.slice(first, end).map((all, k) => {
    const { on, lands, path, ...own } = all;
    const cue = lands ? all.to : all.from;
    if (k && on !== undefined && cue >= 0 && cue <= length) Object.assign(own, { on });
    if (k && lands) Object.assign(own, { lands });
    if (k && path) Object.assign(own, { path });
    const next = marks.at(first + k + 1);
    // however long the camera has been at the first one: there the shot begins
    const waits = !k && !(next && next.from < 0);
    const [from, to] = waits ? [0, 0] : [Math.round(own.from), Math.round(own.to)];
    const until = next ? Math.min(length, Math.round(next.from)) : length;
    const rests: SeenMark['rests'] =
      to > length || until < 0 ? null : [Math.max(0, to), Math.max(0, to, until)];
    return { mark: k + 1, index: first + k, from, to, rests, own };
  });
}

/** The marks of a camera in time that changed: `move` says where a scene frame of the shot, counted from its first, is. */
export function movedMarks(has: CameraMarks, move: (frame: number) => number): CameraMarks {
  const at = (f: number): number => Math.round(move(f));
  return {
    ...has,
    marks: has.marks.map((m) => ({ ...m, from: at(m.from), to: at(m.to) })),
    length: at(has.length),
  };
}

/**
 * Changes when or how a shot's camera moves, for a reason of the program's own, and keeps its marks with it: `move` as
 * for {@link movedMarks}; a camera that stood as its marks laid it still does.
 */
export function movingMarks<T>(
  doc: SceneDoc,
  shot: { id: string; camera: string | null },
  move: (frame: number) => number,
  change: () => T,
): T {
  const stood = marksStand(doc, shot);
  const out = change();
  const has = doc.getShotFilm(shot.id).camera_marks;
  if (has) {
    const now = movedMarks(has, move);
    doc.updateShotFilm(shot.id, {
      camera_marks: stood ? { ...now, made: cameraMark(doc, shot.camera) ?? '' } : now,
    });
  }
  return out;
}
