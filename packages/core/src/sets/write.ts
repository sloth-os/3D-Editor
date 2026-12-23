import type { Mat4, Vec3, Vec4 } from '../math/types';
import type { SceneDoc } from '../doc/scene-doc';
import type { MaterialData, ObjectData } from '../doc/types';
import type { MeshData } from '../mesh/types';
import { createMesh } from '../mesh/types';
import { compose4, invert4, multiply4 } from '../math/mat4';
import { transformPoint3 } from '../math/vec3';
import { SET_TOKENS, hexLinear, type SetToken, type TokenDef } from './palette';
import { buildProp, propKey } from './props';
import { cameraRotation, titleOf } from './planner';
import {
  SET_LAYERS,
  type SetLayer,
  type SetPlan,
  type SetScatter,
  type SetSpot,
  type SetSurface,
  type SetWater,
  type TokenSwap,
} from './types';

/*
 * Turns a plan into objects. Everything a set consists of lies in its collection and hangs from one
 * empty, its root; the root keeps what the set was made from, its places and the material of every
 * colour, so that a set can be read back from the document alone.
 */

/** Custom properties of a set's root and pieces. */
export const SET_PROPS_KEYS = {
  /** The root: kind and everything it was made from (JSON). */
  info: 'set_info',
  /** The root: its places (JSON). */
  spots: 'set_spots',
  /** The root: material id of every palette token (JSON). */
  materials: 'set_materials',
  /** Every object of a set: its key in the plan. */
  key: 'set_key',
  /** The transform it was given (JSON): another one now means that somebody moved it. */
  placed: 'set_placed',
} as const;

export interface WrittenSet {
  collection: string;
  root: string;
  /** Every object of the set, the root first. */
  objects: string[];
  cameras: string[];
  /** Faces stored in its meshes. */
  faces: number;
  instances: number;
}

const LAYER_NAMES: Record<SetLayer, string> = {
  ground: 'Ground',
  structures: 'Structures',
  dressing: 'Dressing',
  scatter: 'Scatter',
  backdrop: 'Backdrop',
};

/** What a set keeps about itself. */
export interface SetInfo {
  kind: string;
  variant: string;
  seed: number;
  params: Record<string, unknown>;
  size: [number, number];
  palette: Record<string, string>;
  /** Its sea, lakes and ponds: the key of the plane and its level (m, in the set's own coordinates). */
  waters?: SetWater[];
}

/** The material of a palette token: its colour (default: the token's own) and how its surface behaves. */
export function tokenMaterial(prefix: string, token: string, color?: string): Partial<MaterialData> {
  const def: TokenDef = SET_TOKENS[token as SetToken] ?? {
    label: titleOf(token),
    color: '#808080',
    roughness: 0.8,
  };
  const c = hexLinear(color ?? def.color);
  return {
    name: `${prefix} ${def.label}`,
    base_color: [c[0], c[1], c[2], 1] as Vec4,
    roughness: def.roughness,
    metallic: def.metallic ?? 0,
    ...(def.transmission ? { transmission: def.transmission } : {}),
    ...(def.alpha !== undefined ? { alpha: def.alpha, blend_method: 'BLEND' as const } : {}),
    ...(def.glow ? { emission_color: c, emission_strength: def.glow } : {}),
  };
}

export function writeSet(
  doc: SceneDoc,
  plan: SetPlan,
  o: { name: string; location?: Vec3; yaw?: number; cameras?: boolean },
): WrittenSet {
  const collection = doc.addCollection({ name: o.name });
  const layers = new Map<SetLayer, string>();
  const layer = (l: SetLayer): string => {
    let id = layers.get(l);
    if (!id)
      layers.set(l, (id = doc.addCollection({ name: `${o.name} ${LAYER_NAMES[l]}`, parent: collection })));
    return id;
  };
  // the sub-collections in their usual order, those that hold something
  const used = new Set<SetLayer>([
    ...plan.surfaces.map((s) => s.layer),
    ...plan.pieces.map((p) => p.layer),
    ...plan.scatters.map((s) => s.layer),
    ...(plan.lamps.length ? (['structures'] as const) : []),
  ]);
  for (const l of SET_LAYERS) if (used.has(l)) layer(l);

  const materials = new Map<string, string>();
  const material = (token: string): string => {
    let id = materials.get(token);
    if (!id) {
      id = doc.addMaterial(tokenMaterial(o.name, token, plan.palette[token]));
      materials.set(token, id);
    }
    return id;
  };
  const oneSided = new Map<string, string>();
  /** A material that is seen from its front only. */
  const frontOnly = (token: string): string => {
    let id = oneSided.get(token);
    if (!id) {
      const from = doc.getMaterial(material(token))!;
      const { id: _id, ...fields } = from;
      id = doc.addMaterial({ ...fields, name: `${from.name} Front`, use_backface_culling: true });
      oneSided.set(token, id);
      materials.set(`${token}|front`, id);
    }
    return id;
  };
  const slotsOf = (slots: readonly string[], swap?: TokenSwap): string[] =>
    slots.map((s) => material(swap?.[s] ?? s));

  const root = doc.addObject({
    type: 'EMPTY',
    name: o.name,
    collection,
    location: o.location ?? [0, 0, 0],
    rotation_euler: [0, 0, o.yaw ?? 0],
    empty_display_size: 1,
  });
  const objects: string[] = [root];
  let faces = 0;
  let instances = 0;
  const hang = (
    init: Partial<ObjectData> & { type: ObjectData['type'] },
    key: string,
    l: SetLayer | null,
  ): string => {
    const id = doc.addObject({
      ...init,
      parent: root,
      collection: l ? layer(l) : collection,
      custom_props: { [SET_PROPS_KEYS.key]: key, ...init.custom_props },
    });
    objects.push(id);
    return id;
  };

  for (const s of plan.surfaces) {
    const id = doc.addMesh(`${o.name} ${s.label}`, surfaceMesh(s));
    faces += s.faces.length;
    hang(
      {
        type: 'MESH',
        name: s.key === 'river' || s.key === 'stream' ? s.label : `${o.name} ${s.label}`,
        data: id,
        material_slots: s.slots.map((t) => (s.one_sided ? frontOnly(t) : material(t))),
      },
      s.key,
      s.layer,
    );
  }

  const meshes = new Map<string, string>();
  const meshOf = (model: string, params: Record<string, unknown>, label: string): string => {
    const k = propKey(model, params);
    let id = meshes.get(k);
    if (!id) {
      const built = buildProp(model, params);
      id = doc.addMesh(`${o.name} ${label}`, built.mesh);
      faces += built.mesh.faces.length;
      meshes.set(k, id);
    }
    return id;
  };
  for (const p of plan.pieces) {
    const built = buildProp(p.model, p.params);
    const place = {
      location: roundVec(p.at),
      rotation_euler: roundVec([p.tilt?.[0] ?? 0, p.tilt?.[1] ?? 0, p.yaw]),
      scale: roundVec(typeof p.scale === 'number' ? [p.scale, p.scale, p.scale] : p.scale),
    };
    hang(
      {
        type: 'MESH',
        name: p.label,
        data: meshOf(p.model, p.params, p.label),
        material_slots: slotsOf(built.slots, p.tokens),
        ...place,
        custom_props: {
          [SET_PROPS_KEYS.placed]: JSON.stringify([
            ...place.location,
            ...place.rotation_euler,
            ...place.scale,
          ]),
        },
      },
      p.key,
      p.layer,
    );
  }

  for (const s of plan.scatters) {
    const built = buildProp(s.model, s.params);
    const count = s.points.length / 3;
    const source = hang(
      {
        type: 'MESH',
        name: `${s.label} Source`,
        data: meshOf(s.model, s.params, s.label),
        material_slots: slotsOf(built.slots, s.tokens),
        hide_render: true,
        hide_viewport: true,
      },
      `${s.key}:source`,
      s.layer,
    );
    hang(
      {
        type: 'MESH',
        name: s.label,
        data: doc.addMesh(`${o.name} ${s.label} Points`, pointMesh(s)),
        particle_systems: [
          {
            id: 'scatter',
            name: 'Scatter',
            show_viewport: true,
            show_render: true,
            settings: {
              count,
              seed: s.seed,
              emit_from: 'VERT',
              distribution: 'JITTERED',
              instance_type: 'OBJECT',
              instance_object: source,
              particle_size: s.size,
              size_random: s.size_random,
              phase_factor_random: 2,
              rotation_mode: 'GLOBAL_Z',
            },
          },
        ],
      },
      s.key,
      s.layer,
    );
    instances += count;
  }

  for (const l of plan.lamps) {
    const data = doc.addLight({
      name: `${o.name} ${l.label}`,
      type: l.type,
      energy: l.energy,
      color: l.color,
      ...(l.type === 'AREA' ? { size: l.size } : { shadow_soft_size: l.size }),
      ...(l.spot_deg ? { spot_size: (l.spot_deg * Math.PI) / 180 } : {}),
      ...(l.shadow === false ? { use_shadow: false } : {}),
    });
    hang(
      { type: 'LIGHT', name: l.label, data, location: roundVec(l.at), rotation_euler: roundVec(l.rotation) },
      l.key,
      'structures',
    );
  }

  const cameras: string[] = [];
  if (o.cameras)
    for (const s of plan.spots) {
      if (s.kind !== 'camera' || !s.look) continue;
      const data = doc.addCamera({
        name: `${o.name} ${titleOf(s.name)}`,
        lens: s.lens ?? 35,
        clip_start: 0.05,
        clip_end: 2000,
      });
      cameras.push(
        hang(
          {
            type: 'CAMERA',
            name: `${o.name} ${titleOf(s.name)}`,
            data,
            location: roundVec(s.at),
            rotation_euler: roundVec(cameraRotation(s.at, s.look)),
          },
          `camera:${s.name}`,
          null,
        ),
      );
    }

  const info: SetInfo = {
    kind: plan.kind,
    variant: plan.variant,
    seed: plan.seed,
    params: plan.params,
    size: plan.size,
    ...(plan.waters.length ? { waters: plan.waters } : {}),
    palette: Object.fromEntries(
      [...materials.keys()].filter((t) => !t.includes('|')).map((t) => [t, plan.palette[t]]),
    ),
  };
  doc.updateObject(root, {
    custom_props: {
      [SET_PROPS_KEYS.info]: JSON.stringify(info),
      [SET_PROPS_KEYS.spots]: JSON.stringify(plan.spots.map(roundSpot)),
      [SET_PROPS_KEYS.materials]: JSON.stringify(Object.fromEntries(materials)),
    },
  });
  return { collection, root, objects, cameras, faces, instances };
}

const roundVec = (v: Readonly<Vec3>): Vec3 => [r4(v[0]), r4(v[1]), r4(v[2])];
const r4 = (v: number): number => Math.round(v * 1e4) / 1e4;
const roundSpot = (s: SetSpot): SetSpot => ({
  ...s,
  at: roundVec(s.at),
  yaw: r4(s.yaw),
  ...(s.look ? { look: roundVec(s.look) } : {}),
});

function surfaceMesh(s: SetSurface): MeshData {
  const mesh = createMesh();
  mesh.positions = s.positions.slice();
  mesh.faces = s.faces.map((f) => f.slice());
  mesh.faceMaterials = s.face_slots.slice();
  mesh.faceSmooth = s.faces.map((_, i) => s.smooth && !s.flat?.[i]);
  const n = s.positions.length / 3;
  const colors = new Array<number>(n * 4);
  for (let i = 0; i < n; i++) {
    colors[i * 4] = s.shades[i * 3];
    colors[i * 4 + 1] = s.shades[i * 3 + 1];
    colors[i * 4 + 2] = s.shades[i * 3 + 2];
    colors[i * 4 + 3] = s.opacity?.[i] ?? 1;
  }
  mesh.colors = colors;
  mesh.uvs = s.uv ? s.faces.map((f) => f.flatMap((v) => [s.positions[v * 3], s.positions[v * 3 + 1]])) : null;
  return mesh;
}

/** A mesh of points alone: every one carries a copy. */
function pointMesh(s: SetScatter): MeshData {
  const mesh = createMesh();
  mesh.positions = s.points.slice();
  return mesh;
}

// ---------------------------------------------------------------- reading a set back

/** A set as the document holds it. */
export interface SetRecord {
  collection: string;
  root: string;
  name: string;
  info: SetInfo;
  /** Places in the scene's coordinates. */
  spots: SetSpot[];
  materials: Record<string, string>;
}

/** The root of a set, by its collection's or its own id. */
export function readSet(doc: SceneDoc, id: string): SetRecord | null {
  const col = doc.getCollection(id);
  const root = col ? doc.listObjects().find((o) => o.collection === id && isRoot(o)) : doc.getObject(id);
  if (!root || !isRoot(root)) return null;
  return recordOf(doc, root);
}

const isRoot = (o: ObjectData): boolean => typeof o.custom_props[SET_PROPS_KEYS.info] === 'string';

function recordOf(doc: SceneDoc, root: ObjectData): SetRecord | null {
  const info = parse<SetInfo>(root.custom_props[SET_PROPS_KEYS.info]);
  if (!info || typeof info.kind !== 'string') return null;
  const m = doc.worldMatrix(root.id);
  const turn = Math.atan2(m[1], m[0]);
  const carriers = new Map<string, Mat4 | null>();
  const spots = (parse<SetSpot[]>(root.custom_props[SET_PROPS_KEYS.spots]) ?? []).map((s) => {
    if (s.on === undefined)
      return {
        ...s,
        at: transformPoint3(m, s.at),
        yaw: s.yaw + turn,
        ...(s.look ? { look: transformPoint3(m, s.look) } : {}),
      };
    // a place on a piece goes where the piece has been moved
    if (!carriers.has(s.on)) carriers.set(s.on, movedBy(doc, root, s.on));
    const by = carriers.get(s.on) ?? m;
    return { ...s, at: transformPoint3(by, s.at), yaw: s.yaw + Math.atan2(by[1], by[0]) };
  });
  return {
    collection: root.collection,
    root: root.id,
    name: root.name,
    info,
    spots,
    materials: parse<Record<string, string>>(root.custom_props[SET_PROPS_KEYS.materials]) ?? {},
  };
}

/** From the set's own coordinates to the scene, by way of a piece: as if it still stood where it was put. */
function movedBy(doc: SceneDoc, root: ObjectData, key: string): Mat4 | null {
  const o = pieceOf(doc, root.id, key);
  const at = o && parse<number[]>(o.custom_props[SET_PROPS_KEYS.placed]);
  if (!o || !at) return null;
  const was = invert4(compose4([at[0], at[1], at[2]], [at[3], at[4], at[5]], [at[6], at[7], at[8]]));
  return was && multiply4(doc.worldMatrix(o.id), was);
}

/** The object of a set that has a key of its plan. */
export function pieceOf(doc: SceneDoc, root: string, key: string): ObjectData | undefined {
  return doc.listObjects().find((o) => o.parent === root && o.custom_props[SET_PROPS_KEYS.key] === key);
}

/** Every set of the document that set.create made. */
export function listSets(doc: SceneDoc): SetRecord[] {
  return doc
    .listObjects()
    .filter(isRoot)
    .map((o) => recordOf(doc, o))
    .filter((r): r is SetRecord => r !== null);
}

/** Height of a set's ground at a place given in the scene's coordinates; null: there is no ground. */
export function groundHeight(doc: SceneDoc, set: SetRecord, x: number, y: number): number | null {
  const ground = doc
    .listObjects()
    .find(
      (o) =>
        o.parent === set.root && ['ground', 'floor'].includes(String(o.custom_props[SET_PROPS_KEYS.key])),
    );
  const mesh = ground?.data ? doc.getMesh(ground.data) : null;
  if (!ground || !mesh) return null;
  const m = doc.worldMatrix(ground.id);
  const inv = invert4(m);
  if (!inv) return null;
  const p = transformPoint3(inv, [x, y, 0]);
  let best: number | null = null;
  const P = mesh.positions;
  for (const f of mesh.faces)
    for (let k = 1; k + 1 < f.length; k++) {
      const [a, b, c] = [f[0] * 3, f[k] * 3, f[k + 1] * 3];
      const [ux, uy, vx, vy] = [P[b] - P[a], P[b + 1] - P[a + 1], P[c] - P[a], P[c + 1] - P[a + 1]];
      const det = ux * vy - uy * vx;
      if (Math.abs(det) < 1e-12) continue;
      const [dx, dy] = [p[0] - P[a], p[1] - P[a + 1]];
      const s = (dx * vy - dy * vx) / det;
      const t = (ux * dy - uy * dx) / det;
      if (s < -1e-6 || t < -1e-6 || s + t > 1 + 1e-6) continue;
      const z = P[a + 2] + s * (P[b + 2] - P[a + 2]) + t * (P[c + 2] - P[a + 2]);
      if (best === null || z > best) best = z;
    }
  return best === null ? null : transformPoint3(m, [p[0], p[1], best])[2];
}

function parse<T>(v: unknown): T | null {
  if (typeof v !== 'string') return null;
  try {
    return JSON.parse(v) as T;
  } catch {
    return null;
  }
}
