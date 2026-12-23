import type { SceneDoc } from '../doc/scene-doc';
import { collectionMembers } from '../instancing/collections';

/*
 * Heap the ray structures over the sets of a film take (sets/space.ts, generate/spatial.ts meshBvh): they are
 * built once for each mesh, however many copies stand in the set, and kept with it.
 */

/** Bytes of a ray structure per triangle, with the boxes it is built from (measured: 260 to 310 in the sets there are). */
export const RAY_BYTES_PER_TRIANGLE = 330;

/** Heap the ray structures of the film's sets take (bytes); 0 for a film without sets. */
export function setRayBytes(doc: SceneDoc): number {
  const sets = doc.getFilm().sets;
  if (!sets.length) return 0;
  const meshes = new Set<string>();
  for (const id of sets)
    for (const o of collectionMembers(doc, id)) if (o.type === 'MESH' && o.data) meshes.add(o.data);
  let triangles = 0;
  for (const id of meshes) {
    const c = doc.meshCounts(id);
    if (c) triangles += Math.max(0, c.corners - 2 * c.faces);
  }
  return triangles * RAY_BYTES_PER_TRIANGLE;
}
