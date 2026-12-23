import { fcurveKey, type SceneDoc } from '../doc/scene-doc';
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
