import type { Mat4, Vec3 } from '../../math/types';
import { invert4, multiply4 } from '../../math/mat4';
import { transformPoint3 } from '../../math/vec3';
import type { ObjectData } from '../../doc/types';
import type { SceneDoc } from '../../doc/scene-doc';
import { newId } from '../../util/id';
import { SET_PROPS_KEYS, type SetRecord } from '../../sets/write';
import { setAround } from '../home';
import { WATER_KINDS, type WaterKindName } from './presets';
import { oceanSchema, type OceanParams } from './settings';

/*
 * Waters in a document: an object with the modifier OCEAN, in the place of a set's still plane of water or on
 * its own, that knows what lies under it and stands in it (its shores, rocks and posts), and where it has to
 * be fine.
 */

/** Custom property of a water: how it was made (JSON of WaterRecord). */
export const WATER_PROP = 'water';

export interface WaterRecord {
  kind: WaterKindName;
  /** Root of the set it belongs to, and the still plane it stands for. */
  set: string | null;
  replaces: string | null;
}

export function waterRecord(o: Pick<ObjectData, 'custom_props'>): WaterRecord | null {
  const raw = o.custom_props?.[WATER_PROP];
  if (typeof raw !== 'string') return null;
  try {
    const r = JSON.parse(raw) as WaterRecord;
    return r && Object.hasOwn(WATER_KINDS, r.kind) ? r : null;
  } catch {
    return null;
  }
}

/** The still waters of a set: the objects and their levels in the set's space. */
export function setWaters(doc: SceneDoc, set: SetRecord): { object: ObjectData; level: number }[] {
  const list = (set.info as { waters?: { key: string; level: number }[] }).waters ?? [];
  const pieces = doc.listObjects().filter((o) => o.parent === set.root);
  return list.flatMap((w) => {
    const object = pieces.find((o) => o.custom_props[SET_PROPS_KEYS.key] === w.key);
    return object ? [{ object, level: w.level }] : [];
  });
}

interface Box {
  min: Vec3;
  max: Vec3;
}

/** World box of an object's stored mesh. */
function worldBox(doc: SceneDoc, o: ObjectData): Box | null {
  const mesh = o.type === 'MESH' && o.data ? doc.getMesh(o.data) : null;
  if (!mesh?.positions.length) return null;
  const m = doc.worldMatrix(o.id);
  const box: Box = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] };
  const p = mesh.positions;
  for (let i = 0; i < p.length; i += 3) {
    const w = transformPoint3(m, [p[i], p[i + 1], p[i + 2]]);
    for (let k = 0; k < 3; k++) {
      box.min[k] = Math.min(box.min[k], w[k]);
      box.max[k] = Math.max(box.max[k], w[k]);
    }
  }
  return box;
}

/** Objects a water may know as its ground, at most. */
const MOST_GROUND = 300;

/** What lies under a water at `level` or stands in it, near `about` if that is given. */
export function groundOf(
  doc: SceneDoc,
  level: number,
  without: ReadonlySet<string>,
  about: { x: number; y: number; r: number } | null,
  /** The set (collection) the water is in: what stands in another one is not there. */
  home: string | null = null,
): { ids: string[]; boxes: Map<string, Box>; left: number } {
  const all = doc.listObjects();
  const byId = new Map(all.map((o) => [o.id, o]));
  // what floats or is animated is no shore, nor what hangs from it
  const moves = new Map<string, boolean>();
  const moving = (id: string | null, depth = 0): boolean => {
    if (!id || depth > 60) return false;
    const known = moves.get(id);
    if (known !== undefined) return known;
    const o = byId.get(id);
    const m =
      !!o &&
      (!!o.float ||
        !!o.constraints?.length ||
        !!o.rigid_body ||
        o.type === 'ARMATURE' ||
        keyed.has(id) ||
        moving(o.parent, depth + 1));
    moves.set(id, m);
    return m;
  };
  const keyed = new Set(doc.listFCurves().flatMap((c) => (c.target_type === 'object' ? [c.target_id] : [])));
  const boxes = new Map<string, Box>();
  const found: { id: string; size: number }[] = [];
  for (const o of all) {
    if (o.type !== 'MESH' || without.has(o.id) || o.hide_render || moving(o.id)) continue;
    if (waterRecord(o) || o.modifiers.some((m) => m.type === 'OCEAN')) continue;
    const set = home && setAround(doc, o.collection);
    if (set && set !== home) continue;
    const b = worldBox(doc, o);
    if (!b || b.min[2] > level - 0.02 || b.max[2] < level - 25) continue;
    if (about) {
      const dx = Math.max(b.min[0] - about.x, about.x - b.max[0], 0);
      const dy = Math.max(b.min[1] - about.y, about.y - b.max[1], 0);
      if (Math.hypot(dx, dy) > about.r) continue;
    }
    boxes.set(o.id, b);
    found.push({ id: o.id, size: (b.max[0] - b.min[0]) * (b.max[1] - b.min[1]) });
  }
  found.sort((a, b) => b.size - a.size);
  const kept = found.slice(0, MOST_GROUND);
  return { ids: kept.map((f) => f.id), boxes, left: found.length - kept.length };
}

/** The rectangle in which a shore lies: where the ground is not far below the level. */
export function shoreArea(
  doc: SceneDoc,
  ids: readonly string[],
  world: Mat4,
): [number, number, number, number] | null {
  const inv = invert4(world) ?? world;
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const id of ids) {
    const o = doc.getObject(id);
    const mesh = o?.data ? doc.getMesh(o.data) : null;
    if (!o || !mesh) continue;
    const m = multiply4(inv, doc.worldMatrix(id));
    const p = mesh.positions;
    for (let i = 0; i < p.length; i += 3) {
      const [x, y, z] = transformPoint3(m, [p[i], p[i + 1], p[i + 2]]);
      if (z < -2.5) continue;
      x0 = Math.min(x0, x);
      y0 = Math.min(y0, y);
      x1 = Math.max(x1, x);
      y1 = Math.max(y1, y);
    }
  }
  return x0 <= x1 ? [(x0 + x1) / 2, (y0 + y1) / 2, (x1 - x0) / 2, (y1 - y0) / 2] : null;
}

const round = (v: number): number => Math.round(v * 100) / 100;

/** Fine areas for a water: its shore with a margin, and places a boat or a camera is at (its own space). */
export function fineAreas(
  shore: [number, number, number, number] | null,
  places: readonly { x: number; y: number; r: number }[],
): { areas: [number, number, number, number][]; cell: number } {
  const most = 75;
  const areas: [number, number, number, number][] = [];
  if (shore) {
    const [x, y, hx, hy] = shore;
    areas.push([round(x), round(y), round(Math.min(most, hx + 12)), round(Math.min(most, hy + 12))]);
  }
  for (const p of places) {
    const [a] = areas;
    if (a && Math.abs(p.x - a[0]) + p.r * 0.6 < a[2] && Math.abs(p.y - a[1]) + p.r * 0.6 < a[3]) continue;
    if (areas.length < 6) areas.push([round(p.x), round(p.y), p.r, p.r]);
  }
  if (!areas.length) areas.push([0, 0, 45, 45]);
  // about 45,000 cells in the areas
  const surface = areas.reduce((n, a) => n + 4 * a[2] * a[3], 0);
  return { areas, cell: round(Math.min(1.6, Math.max(0.18, Math.sqrt(surface / 38_000)))) };
}

/** Parameters of a water of a kind, with the changes of the caller. */
export function kindParams(kind: WaterKindName, over: Partial<OceanParams>): OceanParams {
  return oceanSchema.parse({ ...WATER_KINDS[kind].params, ...over });
}

/** Adds the object of a water at a place; `record` says what it stands for. */
export function addWater(
  doc: SceneDoc,
  o: {
    name: string;
    location: Vec3;
    parent: string | null;
    collection: string;
    record: WaterRecord;
    params: OceanParams;
    /** Mesh to move (shape MESH): else a small plane that is never seen. */
    mesh?: string | null;
  },
): string {
  const e = 1;
  const data =
    o.mesh ??
    doc.addMesh(o.name, {
      positions: [-e, -e, 0, e, -e, 0, e, e, 0, -e, e, 0],
      faces: [[0, 1, 2, 3]],
      faceMaterials: [0],
      faceSmooth: [true],
      uvs: null,
      colors: null,
      edgeAttrs: {},
      looseEdges: [],
    });
  return doc.addObject({
    type: 'MESH',
    name: o.name,
    data,
    location: o.location,
    parent: o.parent,
    collection: o.collection,
    material_slots: [waterMaterial(doc)],
    custom_props: { [WATER_PROP]: JSON.stringify(o.record) },
    modifiers: [oceanModifierData(o.params)],
  });
}

export function oceanModifierData(params: OceanParams) {
  return {
    id: newId(),
    name: 'Ocean',
    type: 'OCEAN',
    show_viewport: true,
    show_render: true,
    show_in_editmode: true,
    show_expanded: true,
    params: params as unknown as Record<string, unknown>,
  };
}

/** White and smooth: the colours come with the surface. */
function waterMaterial(doc: SceneDoc): string {
  const known = doc.listMaterials().find((m) => m.name === 'Moving Water');
  return (
    known?.id ??
    doc.addMaterial({
      name: 'Moving Water',
      base_color: [1, 1, 1, 1],
      roughness: 0.13,
      metallic: 0,
      ior: 1.333,
    })
  );
}
