import * as THREE from 'three';
import { invert4, transformPoint3, type Mat4, type Vec3 } from '@3d-editor/core';
import type { ViewportEngine } from '../../viewport/engine';
import { EYES } from '../record/movers';

/** How high a step may be that is climbed: more is a table or a wall. */
const STEP = 0.5;

/** Whether a surface can be stood on: the underside of a box one walks through is no floor. */
function facesUp({ face, object }: THREE.Intersection): boolean {
  if (!face) return true;
  return face.normal.clone().transformDirection(object.matrixWorld).z > 0.2;
}

/**
 * The height of the floor under a place, for who walks there with the eyes at that place: of what is shown,
 * or the ground plane. Places are in the space `parent` gives (the world's without one).
 */
export function floorOf(engine: ViewportEngine, parent: Mat4 | null = null): (at: Vec3) => number | null {
  const down = new THREE.Vector3(0, 0, -1);
  const back = parent && invert4(parent);
  let last: { x: number; y: number; z: number; when: number; floor: number } | null = null;
  return (at) => {
    const p = parent ? transformPoint3(parent, at) : at;
    const now = performance.now();
    // (the scene is asked again when one has gone on, or after a moment)
    const same =
      last &&
      Math.hypot(last.x - p[0], last.y - p[1]) < 0.04 &&
      Math.abs(last.z - p[2]) < 0.2 &&
      now - last.when < 500;
    if (!same) {
      const rc = new THREE.Raycaster(new THREE.Vector3(...p), down);
      const feet = p[2] - EYES;
      const hit = rc
        .intersectObjects(engine.objects.pickables(), false)
        .find((h) => !h.object.userData.pickProxy && h.point.z <= feet + STEP && facesUp(h));
      last = { x: p[0], y: p[1], z: p[2], when: now, floor: hit?.point.z ?? 0 };
    }
    const { floor } = last!;
    return back ? transformPoint3(back, [p[0], p[1], floor])[2] : floor;
  };
}
