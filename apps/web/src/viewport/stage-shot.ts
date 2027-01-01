import * as THREE from 'three';
import { shotScene, shotSets, type SceneDoc } from '@3d-editor/core';
import type { ProjectSession } from '../project/session';
import { followedShot, shotPin, shotsOf } from './follow-shots';
import type { ViewPose } from './navigation';

/*
 * The places of a film stand in one scene, often at the same spot: a harbour and the cave under it. The
 * viewport shows those of the shot at the frame (docs/film-interface.md, "What the viewport shows of the
 * film"); the button All sets shows every one.
 */

/** Whether the film has places a view could show one at a time. */
export const hasSets = (doc: SceneDoc): boolean => doc.getFilm().sets.length > 1;

/**
 * The shot whose places the scene is shown with at a frame; null for everything: between the shots, or when
 * `active`, the object being worked on, is in a place that shot does not see.
 */
export function stageShot(
  doc: SceneDoc,
  frame: number,
  pin: string | null,
  active: string | null,
): string | null {
  if (!hasSets(doc)) return null;
  const shot = followedShot(doc, frame, pin);
  if (!shot) return null;
  const o = active ? doc.getObject(active) : null;
  return o && shotScene(doc, shot.id)?.hides(o) ? null : shot.id;
}

/** Makes one place of the film seen: at the frame of the first shot in it, with every place where there is none. */
export function showSet(s: Pick<ProjectSession, 'doc' | 'state' | 'view'>, set: string): void {
  const { doc, state, view } = s;
  const film = doc.getFilm();
  const sees = (id: string): boolean => shotSets(film, doc.getShotFilm(id))?.includes(set) ?? true;
  if (view.everySet.value || !hasSets(doc)) return;
  const now = followedShot(doc, state.frame, shotPin(view).value);
  if (!now || sees(now.id)) return;
  const shot = shotsOf(doc).find((x) => x.enabled && sees(x.id));
  if (shot) state.frame = shot.frame_start;
  else view.everySet.value = true;
}

/** How far before the camera the view turns round when nothing says it better (m). */
const TURNS_AT = 8;

/** The view from where a camera stands, to look round from there; `about`: how far before it what it turns round is. */
export function poseFromCamera(matrix: readonly number[], fovY: number, about?: number): ViewPose {
  const m = new THREE.Matrix4().fromArray(matrix as number[]);
  const at = new THREE.Vector3().setFromMatrixPosition(m);
  const back = new THREE.Vector3().setFromMatrixColumn(m, 2).normalize();
  // where it looks at the ground, when that is near
  const ground = back.z > 0.01 ? at.z / back.z : 0;
  const distance = about ?? (ground > 1 && ground < 40 ? ground : TURNS_AT);
  return {
    target: at.clone().addScaledVector(back, -distance),
    distance,
    yaw: Math.atan2(back.x, -back.y),
    pitch: Math.asin(THREE.MathUtils.clamp(back.z, -1, 1)),
    ortho: false,
    fovY,
  };
}
