import type { SceneDoc } from '../doc/scene-doc';
import type { ObjectData } from '../doc/types';
import { hasUVMap } from './assign';
import { pieceCoordinates, type PieceLay } from './piece-uv';

/* Coordinates of generated textures on the meshes of the project: which objects have them, and writing them. */

/** Marks the objects whose UV map was made by `layPieces` (it may be made again). */
export const PIECES_PROP = 'texture_pieces';

const meshObjects = (doc: SceneDoc, mesh: string): ObjectData[] =>
  doc.listObjects().filter((o) => o.type === 'MESH' && o.data === mesh);

/** Whether a mesh object may be given a UV map: it has none, or one of ours. */
export function mayLayPieces(doc: SceneDoc, o: ObjectData): boolean {
  if (o.type !== 'MESH' || !o.data) return false;
  // (cards of leaves keep their own places: only the other faces of their mesh are laid out)
  if (doc.getMesh(o.data)?.normals) return true;
  return !hasUVMap(doc, o) || meshObjects(doc, o.data).some((x) => x.custom_props[PIECES_PROP] !== undefined);
}

/**
 * Gives a mesh object coordinates in metres (pieceCoordinates): `lays` says how each material lies; what the
 * object's marks say of other materials is kept.
 */
export function layPieces(
  doc: SceneDoc,
  o: ObjectData,
  lays: ReadonlyMap<string, { lay: PieceLay; repeat: number }>,
): void {
  const mesh = doc.getMesh(o.data!);
  if (!mesh) return;
  const marks = marksOf(o);
  for (const [id, l] of lays) if (o.material_slots.includes(id)) marks[id] = [l.lay, l.repeat];
  for (const id of Object.keys(marks)) if (!o.material_slots.includes(id)) delete marks[id];
  const repeats = Object.values(marks).map((m) => m[1]);
  const uvs = pieceCoordinates(mesh, {
    scale: o.scale,
    repeat: repeats[0] ?? 1,
    lay: (slot) => marks[o.material_slots[slot] ?? '']?.[0] ?? null,
  });
  const own = mesh.normals ? mesh.uvs : null;
  if (own)
    mesh.faceMaterials.forEach((slot, f) => {
      if (!marks[o.material_slots[slot] ?? ''] && own[f]) uvs[f] = own[f].slice();
    });
  doc.setMesh(o.data!, { ...mesh, uvs });
  doc.updateObject(o.id, { custom_props: { ...o.custom_props, [PIECES_PROP]: JSON.stringify(marks) } });
}

/** What an object remembers of its materials: how each lies, and metres per repeat. */
function marksOf(o: ObjectData): Record<string, [PieceLay, number]> {
  try {
    const was = o.custom_props[PIECES_PROP];
    if (typeof was === 'string') return JSON.parse(was) as Record<string, [PieceLay, number]>;
  } catch {
    // (somebody has written something else there)
  }
  return {};
}

/**
 * Gives coordinates to those of the objects that have none and wear a material that needs them, as it lies on
 * other objects: for meshes made anew (a set that was changed), and for new things in dressed materials.
 */
export function layMissing(doc: SceneDoc, ids: readonly string[]): void {
  const known = new Map<string, { lay: PieceLay; repeat: number }>();
  for (const o of doc.listObjects())
    if (o.custom_props[PIECES_PROP] !== undefined)
      for (const [id, [lay, repeat]] of Object.entries(marksOf(o))) known.set(id, { lay, repeat });
  if (!known.size) return;
  for (const id of ids) {
    const o = doc.getObject(id);
    if (o?.type !== 'MESH' || !o.data || !o.material_slots.some((m) => m && known.has(m))) continue;
    const mesh = doc.getMesh(o.data);
    if (mesh?.uvs && !(mesh.normals && o.custom_props[PIECES_PROP] === undefined)) continue;
    layPieces(doc, o, known);
  }
}
