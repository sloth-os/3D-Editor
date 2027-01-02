import type { ObjectData } from '../doc/types';
import type { MeshData } from '../mesh/types';
import { moverOf, surfacesAt, withSurfaces, type SurfaceShare } from '../armature/surfaces';
import { heldFrame, type FrameState } from './frame-state';

/* What corrections of its armature do to the surface of a mesh, before its modifiers (armature/surfaces.ts). */

/** The surfaces of a mesh that show at a frame, each with its share. */
export function surfacesOf(fs: FrameState, o: ObjectData, frame: number): SurfaceShare[] {
  if (!o.surfaces) return [];
  const by = moverOf(o);
  const arm = by ? fs.get<ObjectData>('object', by) : null;
  return surfacesAt(o.surfaces, arm?.pose?.fixes, frame, heldFrame(frame, arm?.anim_step));
}

/** A mesh with its surfaces on it. `own`: the places it is stored with, by which they are found on it. */
export function surfaced(
  mesh: MeshData,
  own: readonly number[] | undefined,
  o: ObjectData,
  shares: readonly SurfaceShare[],
): MeshData {
  if (!shares.length) return mesh;
  const by = own?.length === mesh.positions.length ? own : mesh.positions;
  return { ...mesh, positions: withSurfaces(mesh.positions, by, o.surfaces!, shares) };
}
