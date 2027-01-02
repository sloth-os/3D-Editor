import type { Mat4, Vec3, Vec4 } from '../math/types';
import type { SceneDoc } from '../doc/scene-doc';
import type { MaterialData, ObjectData, WorldSettings } from '../doc/types';
import { isOfHour, SET_HOUR } from '../eval/shot-scene';
import type { MeshData } from '../mesh/types';
import { createMesh } from '../mesh/types';
import { compose4, decompose4, invert4, multiply4 } from '../math/mat4';
import { transformPoint3 } from '../math/vec3';
import { SET_TOKENS, hexLinear, type SetToken, type TokenDef } from './palette';
import type { SetExtras } from './extras';
import { SET_PROPS, propKey } from './props';
import { isOwnEntry, modelsOf, ownMaterial } from './own';
import { SWAY_PROP } from '../instancing/sway';
import { layMissing } from '../paint/lay';
import { swayOf, tokenOf, withLeaves } from './leaves';
import { cameraRotation, titleOf } from './planner';
import {
  SET_LAYERS,
  SKY_KEYS,
  type SetLamp,
  type SetLayer,
  type SetPiece,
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
  /** Lamps and camera spots: the same for them, a lamp's strength and colour with it (JSON). */
  given: 'set_given',
  /** What the object was made from, as a short number: the same, and an update leaves it alone. */
  made: 'set_made',
  /** The root: the keys of everything that was written (JSON): one that is missing was deleted by hand. */
  keys: 'set_keys',
  /** What a set has at another hour alone (sets/light/hours.ts): what it is and was made from. Such objects have no `key`. */
  hour: SET_HOUR,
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
  /** An update: what stayed as somebody had put it, what was deleted by hand and stays away, what went. */
  kept: string[];
  left_out: string[];
  removed: string[];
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
  /** What was done to it after it was planned: ground works, layers of dressing, another sky. */
  extras?: SetExtras;
  /** Its sky, sun and mist, with the sun where it stands in the set's own coordinates. */
  world?: Partial<WorldSettings>;
}

/** A short number of anything that is data. */
export function markOf(v: unknown): string {
  const s = JSON.stringify(v);
  let [a, b] = [0x811c9dc5, 0x9e3779b9];
  for (let i = 0; i < s.length; i++) {
    a = Math.imul(a ^ s.charCodeAt(i), 0x01000193);
    b = Math.imul(b ^ s.charCodeAt(i), 0x85ebca6b) + a;
  }
  return (a >>> 0).toString(36) + (b >>> 0).toString(36);
}

/** How thick a crown of leaves or a tuft of grass may be for some light to come through (metres). */
const THROUGH = 0.12;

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
    ...(def.through ? { translucency: def.through, subsurface_radius: THROUGH } : {}),
    ...(def.alpha !== undefined ? { alpha: def.alpha, blend_method: 'BLEND' as const } : {}),
    ...(def.glow ? { emission_color: c, emission_strength: def.glow } : {}),
  };
}

/** The material of an entry of a set: that of a token, with the pictures of its leaves where it has any. */
export const entryMaterial = (
  doc: SceneDoc,
  prefix: string,
  entry: string,
  palette: Readonly<Record<string, string>>,
): Partial<MaterialData> =>
  withLeaves(doc, entry, tokenMaterial(prefix, tokenOf(entry), palette[tokenOf(entry)]));

export function writeSet(
  doc: SceneDoc,
  plan: SetPlan,
  o: {
    name: string;
    location?: Vec3;
    yaw?: number;
    cameras?: boolean;
    extras?: SetExtras;
    /** Writes over this set: what is the same stays, what somebody moved keeps its place. */
    into?: SetRecord;
    /** Brings back what somebody deleted, and puts everything back to its place. */
    reset?: boolean;
  },
): WrittenSet {
  const into = o.into;
  const collection = into?.collection ?? doc.addCollection({ name: o.name });
  const layers = new Map<SetLayer, string>();
  if (into)
    for (const c of doc.listCollections())
      if (c.parent === collection)
        for (const l of SET_LAYERS) if (c.name.endsWith(` ${LAYER_NAMES[l]}`)) layers.set(l, c.id);
  /** The objects of the set as it was, by key. */
  const old = new Map<string, ObjectData>();
  if (into)
    for (const q of objectsOfSet(doc, into.root)) {
      const key = q.custom_props[SET_PROPS_KEYS.key];
      if (typeof key === 'string') old.set(key, q);
    }
  const oldKeys = new Set(
    into ? (parse<string[]>(doc.getObject(into.root)?.custom_props[SET_PROPS_KEYS.keys]) ?? []) : [],
  );
  const kept: string[] = [];
  const leftOut: string[] = [];
  const written: string[] = [];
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
  /** The material a set already has for a token, in its colour of now unless somebody gave it another. */
  const renewed = (entry: string): string | null => {
    const token = tokenOf(entry);
    const id = into?.materials[entry];
    const has = id ? doc.getMaterial(id) : null;
    if (!id || !has) return null;
    const was = tokenMaterial(o.name, token, into!.info.palette[token]);
    const now = tokenMaterial(o.name, token, plan.palette[token]);
    const own = has.base_color.some((v, i) => Math.abs(v - was.base_color![i]) > 1e-4);
    if (!own && now.base_color!.some((v, i) => Math.abs(v - has.base_color[i]) > 1e-4))
      doc.updateMaterial(id, {
        base_color: now.base_color,
        ...(now.emission_color ? { emission_color: now.emission_color } : {}),
      });
    return id;
  };
  const material = (token: string): string => {
    let id = materials.get(token);
    if (!id) {
      id = renewed(token) ?? doc.addMaterial(entryMaterial(doc, o.name, token, plan.palette));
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
      id =
        renewed(`${token}|front`) ??
        doc.addMaterial({ ...fields, name: `${from.name} Front`, use_backface_culling: true });
      oneSided.set(token, id);
      materials.set(`${token}|front`, id);
    }
    return id;
  };
  const build = modelsOf(doc);
  const slotsOf = (slots: readonly string[], swap?: TokenSwap): (string | null)[] =>
    slots.map((s) => (isOwnEntry(s) ? ownMaterial(doc, s) : material(swap?.[s] ?? s)));

  const root =
    into?.root ??
    doc.addObject({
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
    made: string,
    parent: string = root,
  ): string => {
    const was = old.get(key);
    // what stands in the sky takes no light off the people, and the clouds pass before it
    if (l === 'backdrop' && SKY_KEYS.test(key))
      init = { ...init, visible_shadow: false, behind_clouds: true };
    const props = { [SET_PROPS_KEYS.key]: key, [SET_PROPS_KEYS.made]: made, ...init.custom_props };
    let id: string;
    if (was) {
      id = was.id;
      const { location, rotation_euler, scale, ...rest } = init;
      const moved = !o.reset && isMoved(was);
      if (moved) kept.push(key);
      const data = was.data;
      doc.updateObject(id, {
        ...(moved ? init : { ...rest, parent, location, rotation_euler, ...(scale ? { scale } : {}) }),
        ...(moved ? { location: was.location, rotation_euler: was.rotation_euler, scale: was.scale } : {}),
        collection: l ? layer(l) : collection,
        custom_props: { ...was.custom_props, ...props },
      });
      if (data && init.data && data !== init.data && doc.dataUsers(data) === 0) {
        if (was.type === 'MESH') doc.removeMesh(data);
      }
      old.delete(key);
    } else
      id = doc.addObject({
        ...init,
        parent,
        collection: l ? layer(l) : collection,
        custom_props: props,
      });
    objects.push(id);
    return id;
  };
  /** Whether an object needs no writing: it is there and was made from the same, or was deleted by hand. */
  const settled = (key: string, made: string): boolean => {
    written.push(key);
    const was = old.get(key);
    if (!was) {
      if (!into || o.reset || !oldKeys.has(key)) return false;
      leftOut.push(key);
      return true;
    }
    if (was.custom_props[SET_PROPS_KEYS.made] !== made) return false;
    if (isMoved(was)) {
      if (o.reset) return false;
      kept.push(key);
    }
    old.delete(key);
    objects.push(was.id);
    return true;
  };

  for (const s of plan.surfaces) {
    const made = markOf([s, s.slots]);
    faces += s.faces.length;
    for (const t of s.slots)
      if (s.one_sided) frontOnly(t);
      else material(t);
    if (settled(s.key, made)) continue;
    const id = doc.addMesh(`${o.name} ${s.label}`, surfaceMesh(s));
    hang(
      {
        type: 'MESH',
        name: s.key === 'river' || s.key === 'stream' ? s.label : `${o.name} ${s.label}`,
        data: id,
        material_slots: s.slots.map((t) => (s.one_sided ? frontOnly(t) : material(t))),
      },
      s.key,
      s.layer,
      made,
    );
  }

  const meshes = new Map<string, string>();
  const meshOf = (model: string, params: Record<string, unknown>, label: string): string => {
    const k = propKey(model, params);
    let id = meshes.get(k);
    if (!id) {
      const built = build(model, params);
      id = built.data ?? doc.addMesh(`${o.name} ${label}`, built.mesh);
      meshes.set(k, id);
    }
    return id;
  };
  const counted = new Set<string>();
  const countFaces = (model: string, params: Record<string, unknown>): void => {
    const built = build(model, params);
    const k = built.data ?? propKey(model, params);
    if (counted.has(k)) return;
    counted.add(k);
    faces += built.mesh.faces.length;
  };
  /** What lamps can hang from: the pieces that are there, by key. */
  const holders = new Map<string, { id: string; piece: SetPiece }>();
  for (const p of plan.pieces) {
    const built = build(p.model, p.params);
    countFaces(p.model, p.params);
    const slots = slotsOf(built.slots, p.tokens);
    const made = markOf(p);
    const there = old.get(p.key)?.id;
    if (settled(p.key, made)) {
      if (there) holders.set(p.key, { id: there, piece: p });
      continue;
    }
    const sway = swayOf((p.instead ?? p).model, (p.instead ?? p).params);
    const holder = p.on === undefined ? undefined : holders.get(p.on);
    const place = holder ? placeUnder(placeOfPiece(p), holder.piece) : placeOfPiece(p);
    const id = hang(
      {
        type: 'MESH',
        name: p.label,
        data: meshOf(p.model, p.params, p.label),
        material_slots: slots,
        ...place,
        custom_props: {
          [SET_PROPS_KEYS.placed]: JSON.stringify([
            ...place.location,
            ...place.rotation_euler,
            ...place.scale,
          ]),
          ...(sway ? { [SWAY_PROP]: sway } : {}),
        },
      },
      p.key,
      p.layer,
      made,
      holder?.id,
    );
    holders.set(p.key, { id, piece: p });
  }

  for (const s of plan.scatters) {
    const built = build(s.model, s.params);
    const count = s.points.length / 3;
    countFaces(s.model, s.params);
    const slots = slotsOf(built.slots, s.tokens);
    const made = markOf(s);
    instances += count;
    const known = settled(`${s.key}:source`, made);
    if (settled(s.key, made) && known) continue;
    const source = hang(
      {
        type: 'MESH',
        name: `${s.label} Source`,
        data: meshOf(s.model, s.params, s.label),
        material_slots: slots,
        hide_render: true,
        hide_viewport: true,
      },
      `${s.key}:source`,
      s.layer,
      made,
    );
    hang(scatterObject(doc, o.name, s, source), s.key, s.layer, made);
  }

  for (const l of plan.lamps) {
    const made = markOf(l);
    if (settled(l.key, made)) continue;
    const holder = l.on === undefined ? undefined : holders.get(l.on);
    const place = placeOfLamp(l, holder?.piece);
    const was = old.get(l.key);
    const wasLight = was?.type === 'LIGHT' && was.data ? doc.getLight(was.data) : null;
    const init = lightOfLamp(l, o.name);
    let data = was?.data ?? null;
    if (!wasLight) data = doc.addLight(init);
    else {
      // a light somebody has changed keeps its strength and colour
      const given = parse<number[]>(was!.custom_props[SET_PROPS_KEYS.given]);
      const now = [wasLight.energy, ...wasLight.color];
      if (o.reset || !given || now.every((v, i) => Math.abs(v - given[6 + i]) < 1e-3))
        doc.updateLight(data!, init);
      else kept.push(l.key);
    }
    hang(
      {
        type: 'LIGHT',
        name: l.label,
        data: data!,
        ...place,
        custom_props: {
          [SET_PROPS_KEYS.given]: JSON.stringify([
            ...place.location,
            ...place.rotation_euler,
            l.energy,
            ...l.color,
          ]),
        },
      },
      l.key,
      'structures',
      made,
      holder?.id,
    );
  }

  for (const p of plan.parts) {
    const made = markOf(p);
    if (settled(p.key, made)) continue;
    const location = roundVec(p.at);
    hang(
      {
        type: 'EMPTY',
        name: p.label,
        location,
        empty_display_type: 'SPHERE',
        empty_display_size: r4(p.radius),
        custom_props: { [SET_PROPS_KEYS.placed]: JSON.stringify([...location, 0, 0, 0, 1, 1, 1]) },
      },
      p.key,
      'structures',
      made,
    );
  }

  const cameras: string[] = [];
  if (o.cameras)
    for (const s of plan.spots) {
      if (s.kind !== 'camera' || !s.look) continue;
      const made = markOf(s);
      const key = `camera:${s.name}`;
      if (settled(key, made)) {
        if (!leftOut.includes(key)) cameras.push(objects[objects.length - 1]);
        continue;
      }
      const was = old.get(key);
      const init = {
        name: `${o.name} ${titleOf(s.name)}`,
        lens: s.lens ?? 35,
        clip_start: 0.05,
        clip_end: 2000,
      };
      const place = {
        location: roundVec(s.at),
        rotation_euler: roundVec(cameraRotation(s.at, s.look)),
      };
      const data = was?.data && doc.getCamera(was.data) ? was.data : doc.addCamera(init);
      if (was && (o.reset || !isMoved(was))) doc.updateCamera(data, { lens: init.lens });
      cameras.push(
        hang(
          {
            type: 'CAMERA',
            name: `${o.name} ${titleOf(s.name)}`,
            data,
            ...place,
            custom_props: {
              [SET_PROPS_KEYS.given]: JSON.stringify([...place.location, ...place.rotation_euler]),
            },
          },
          key,
          null,
          made,
        ),
      );
    }

  // what the plan no longer has goes, unless somebody has given it a place of its own
  const gone: string[] = [];
  for (const [key, was] of old) {
    if (!o.cameras && was.type === 'CAMERA') continue;
    if (!o.reset && isMoved(was)) kept.push(key);
    else gone.push(key);
  }
  if (gone.length) doc.removeObjects(gone.map((k) => old.get(k)!.id));

  const info: SetInfo = {
    kind: plan.kind,
    variant: plan.variant,
    seed: plan.seed,
    params: plan.params,
    size: plan.size,
    ...(plan.waters.length ? { waters: plan.waters } : {}),
    ...(o.extras && Object.keys(o.extras).length ? { extras: o.extras } : {}),
    ...(Object.keys(plan.world).length ? { world: plan.world } : {}),
    palette: Object.fromEntries(
      [...new Set([...materials.keys()].map(tokenOf))].map((t) => [t, plan.palette[t]]),
    ),
  };
  doc.updateObject(root, {
    custom_props: {
      ...(into ? doc.getObject(root)!.custom_props : {}),
      [SET_PROPS_KEYS.keys]: JSON.stringify(written),
      [SET_PROPS_KEYS.info]: JSON.stringify(info),
      [SET_PROPS_KEYS.spots]: JSON.stringify(plan.spots.map(roundSpot)),
      // those that only other hours of it use are kept
      [SET_PROPS_KEYS.materials]: JSON.stringify({
        ...Object.fromEntries(Object.entries(into?.materials ?? {}).filter(([, id]) => doc.getMaterial(id))),
        ...Object.fromEntries(materials),
      }),
    },
  });
  // boards made anew take the grain of their dressed material (paint/lay.ts)
  layMissing(doc, objects);
  return { collection, root, objects, cameras, faces, instances, kept, left_out: leftOut, removed: gone };
}

/** Where the object of a piece is put in the set. */
export const placeOfPiece = (p: SetPiece): Pick<ObjectData, 'location' | 'rotation_euler' | 'scale'> => ({
  location: roundVec(p.at),
  rotation_euler: roundVec([p.tilt?.[0] ?? 0, p.tilt?.[1] ?? 0, p.yaw]),
  scale: roundVec(typeof p.scale === 'number' ? [p.scale, p.scale, p.scale] : p.scale),
});

/** The light a lamp of the set `set` is. */
export function lightOfLamp(l: SetLamp, set: string) {
  return {
    name: `${set} ${l.label}`,
    type: l.type,
    energy: l.energy,
    color: [...l.color] as Vec3,
    ...(l.type === 'AREA' ? { size: l.size } : { shadow_soft_size: l.size }),
    ...(l.spot_deg ? { spot_size: (l.spot_deg * Math.PI) / 180 } : {}),
    ...(l.shadow === false || l.fill ? { use_shadow: false } : {}),
    ...(l.fill ? { specular_factor: 0 } : {}),
  };
}

/** Where the object of a lamp is put: in the set, or as seen from the piece it burns in. */
export function placeOfLamp(
  l: SetLamp,
  piece: SetPiece | undefined,
): Pick<ObjectData, 'location' | 'rotation_euler' | 'scale'> {
  const place: Place = { location: [...l.at], rotation_euler: [...l.rotation], scale: [1, 1, 1] };
  return placeUnder(place, piece);
}

type Place = Pick<ObjectData, 'location' | 'rotation_euler' | 'scale'>;

/** A place of the set as seen from the piece something hangs from. */
function placeUnder(at: Place, piece: SetPiece | undefined): Place {
  const p = piece && placeOfPiece(piece);
  if (!p || p.scale.some((v) => Math.abs(v) < 1e-6))
    return {
      location: roundVec(at.location),
      rotation_euler: roundVec(at.rotation_euler),
      scale: roundVec(at.scale),
    };
  const from = invert4(compose4(p.location, p.rotation_euler, p.scale));
  const seen = decompose4(multiply4(from, compose4(at.location, at.rotation_euler, at.scale)));
  return {
    location: roundVec(seen.location),
    rotation_euler: roundVec(seen.rotation),
    // what hangs from a large piece is no larger for it
    scale: roundVec(seen.scale),
  };
}

/** What carries the copies of something strewn: a point for each, and the object that is copied there. */
export function scatterObject(
  doc: SceneDoc,
  set: string,
  s: SetScatter,
  source: string,
): Partial<ObjectData> & { type: 'MESH' } {
  const sway = SET_PROPS.get((s.instead ?? s).model)?.sway;
  return {
    type: 'MESH',
    name: s.label,
    data: doc.addMesh(`${set} ${s.label} Points`, pointMesh(s)),
    particle_systems: [
      {
        id: 'scatter',
        name: 'Scatter',
        show_viewport: true,
        show_render: true,
        settings: {
          count: s.points.length / 3,
          seed: s.seed,
          emit_from: 'VERT',
          distribution: 'JITTERED',
          instance_type: 'OBJECT',
          instance_object: source,
          particle_size: s.size,
          size_random: s.size_random,
          phase_factor_random: 2,
          rotation_mode: 'GLOBAL_Z',
          ...(s.frames ? { frames: s.frames } : {}),
        },
      },
    ],
    ...(sway ? { custom_props: { [SWAY_PROP]: sway } } : {}),
  };
}

/** Whether somebody has moved, turned or scaled an object since it was written. */
export function isMoved(o: ObjectData): boolean {
  const at =
    parse<number[]>(o.custom_props[SET_PROPS_KEYS.placed]) ??
    parse<number[]>(o.custom_props[SET_PROPS_KEYS.given])?.slice(0, 6);
  if (!at) return false;
  return [...o.location, ...o.rotation_euler, ...o.scale].some(
    (v, i) => i < at.length && Math.abs(v - at[i]) > 1e-3,
  );
}

export const roundVec = (v: Readonly<Vec3>): Vec3 => [r4(v[0]), r4(v[1]), r4(v[2])];
const r4 = (v: number): number => Math.round(v * 1e4) / 1e4;
const roundSpot = (s: SetSpot): SetSpot => ({
  ...s,
  at: roundVec(s.at),
  yaw: r4(s.yaw),
  ...(s.look ? { look: roundVec(s.look) } : {}),
});

export function surfaceMesh(s: SetSurface): MeshData {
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
/** Whether an object was written for a set: one of its parts, or what stands for one at another hour. */
const isPart = (o: ObjectData): boolean =>
  typeof o.custom_props[SET_PROPS_KEYS.key] === 'string' || isOfHour(o);

/**
 * The objects of a set: what hangs from its root, and the parts of it that hang from one of these, as the
 * light of a lamp hangs from the lamp. A set that somebody has hung from another is none of its parts.
 */
export function objectsOfSet(doc: SceneDoc, root: string): ObjectData[] {
  const under = new Map<string, ObjectData[]>();
  for (const o of doc.listObjects()) {
    if (!o.parent || isRoot(o)) continue;
    const list = under.get(o.parent);
    if (list) list.push(o);
    else under.set(o.parent, [o]);
  }
  const out = [...(under.get(root) ?? [])];
  // grows while it is walked
  for (const o of out) if (isPart(o)) for (const q of under.get(o.id) ?? []) if (isPart(q)) out.push(q);
  return out;
}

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
    return {
      ...s,
      at: transformPoint3(by, s.at),
      yaw: s.yaw + Math.atan2(by[1], by[0]),
      ...(s.look ? { look: transformPoint3(by, s.look) } : {}),
    };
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

const TURN = Math.PI * 2;

/** The sky, sun and mist a set brings, as it stands in the scene: the sun turns with it. Null without any. */
export function skyOfSet(doc: SceneDoc, set: SetRecord): Partial<WorldSettings> | null {
  return set.info.world ? skyInScene(doc, set, set.info.world) : null;
}

/** A sky in a set's own coordinates as it stands in the scene. */
export function skyInScene(
  doc: SceneDoc,
  set: SetRecord,
  world: Partial<WorldSettings>,
): Partial<WorldSettings> {
  const m = doc.worldMatrix(set.root);
  return {
    ...world,
    ...(world.sun_rotation === undefined
      ? {}
      : { sun_rotation: (((world.sun_rotation + Math.atan2(m[1], m[0])) % TURN) + TURN) % TURN }),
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
  return objectsOfSet(doc, root).find((o) => o.custom_props[SET_PROPS_KEYS.key] === key);
}

/** Every set of the document that set.create made. */
export function listSets(doc: SceneDoc): SetRecord[] {
  return doc
    .listObjects()
    .filter(isRoot)
    .map((o) => recordOf(doc, o))
    .filter((r): r is SetRecord => r !== null);
}

const WATER = /\b(water|sea|ocean|lake|pond|river|pool|stream|lagoon|creek|brook|canal)\b/i;
const GROUND =
  /\b(ground|floor|terrain|street|road|path|paving|pavement|lawn|sand|beach|field|deck|snow|dirt|yard)\b/i;

/** What a part of a set is to those who go about in it. */
export type SurfaceKind = 'GROUND' | 'WATER' | 'SOLID';

export function surfaceOf(o: ObjectData): SurfaceKind {
  const key = o.custom_props[SET_PROPS_KEYS.key];
  // single things of a set stand on its ground; the surfaces made for it are named for what they are
  if (typeof key === 'string' && o.custom_props[SET_PROPS_KEYS.placed] !== undefined) return 'SOLID';
  const name = `${typeof key === 'string' ? key.replace(/_/g, ' ') : ''} ${o.name}`;
  if (WATER.test(name)) return 'WATER';
  return GROUND.test(name) ? 'GROUND' : 'SOLID';
}

/**
 * Height of a set's ground at a place given in the scene's coordinates, of its pavement where one lies over the road;
 * null: there is no ground.
 */
export function groundHeight(doc: SceneDoc, set: SetRecord, x: number, y: number): number | null {
  const heights = doc
    .listObjects()
    .filter((o) => o.parent === set.root && o.type === 'MESH' && surfaceOf(o) === 'GROUND')
    .flatMap((o) => heightOn(doc, o, x, y) ?? []);
  return heights.length ? Math.max(...heights) : null;
}

/** The highest point of an object over or under a place, null when it has nothing there. */
function heightOn(doc: SceneDoc, ground: ObjectData, x: number, y: number): number | null {
  const mesh = ground.data ? doc.getMesh(ground.data) : null;
  if (!mesh) return null;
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
