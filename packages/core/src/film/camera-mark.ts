import { fcurveKey, type SceneDoc } from '../doc/scene-doc';
import type { CameraMarks } from '../doc/types';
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
