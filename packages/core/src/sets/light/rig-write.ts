import type { FCurve, LightData, ObjectData, ShotObject } from '../../doc/types';
import { fcurveKey, type SceneDoc } from '../../doc/scene-doc';
import { hash01 } from '../../instancing/random';
import type { Vec3 } from '../../math/types';
import { newId } from '../../util/id';
import { SET_PROPS_KEYS } from '../write';
import type { Flicker, LaidLamp, RigRole } from './rigs';

/*
 * A rig in the document: an empty at the face of the figure, which follows the figure, with the lamps hanging from
 * it. A rig for certain scenes or shots of a film is hidden in the document; the records of those scenes and shots
 * show it (eval/shot-scene.ts), so that it burns nowhere else, and not in the viewport either.
 */

/** Custom property of a rig's empty: how it was made (JSON). */
export const RIG_PROP = 'light_rig';
/** Custom property of its lamps: key and role in the rig, and the strength and place they were given (JSON). */
const LAMP_PROP = 'light_rig_lamp';
/** Collection of a film's rigs. */
const LIGHTS = 'Light Rigs';

export interface RigInfo {
  /** Id of LIGHT_RIGS, or 'AUTO' for the light of light_rig.auto. */
  rig: string;
  /** The figures it lights (objects). */
  subjects: string[];
  /** Where it burns: scenes by number and shots by id; both empty: everywhere, in the viewport too. */
  scenes: string[];
  shots: string[];
  /** The camera the sides were chosen for. */
  camera: string | null;
  side: 1 | -1;
  intensity: number;
  warmth: number;
  distance: number;
  figure_only: boolean | null;
  follow: boolean;
}

export interface RigRecord {
  root: string;
  name: string;
  info: RigInfo;
  lamps: RigLampRecord[];
}

export interface RigLampRecord {
  id: string;
  key: string;
  role: RigRole;
  light: LightData;
  /** Whether somebody has changed its strength, colour or place since it was made. */
  changed: boolean;
}

const r4 = (v: number): number => Math.round(v * 1e4) / 1e4;
const parse = <T>(v: unknown): T | null => {
  if (typeof v !== 'string') return null;
  try {
    return JSON.parse(v) as T;
  } catch {
    return null;
  }
};

/** What a lamp was given: strength, colour, place. */
const givenOf = (l: LightData, o: Pick<ObjectData, 'location' | 'rotation_euler'>): number[] =>
  [l.energy, ...l.color, ...o.location, ...o.rotation_euler].map(r4);

function recordOf(doc: SceneDoc, o: ObjectData): RigRecord | null {
  const info = parse<RigInfo>(o.custom_props[RIG_PROP]);
  if (!info) return null;
  const lamps: RigLampRecord[] = [];
  for (const c of doc.listObjects()) {
    if (c.parent !== o.id || c.type !== 'LIGHT' || !c.data) continue;
    const mine = parse<{ key: string; role: RigRole; given: number[] }>(c.custom_props[LAMP_PROP]);
    const light = doc.getLight(c.data);
    if (!mine || !light) continue;
    const now = givenOf(light, c);
    lamps.push({
      id: c.id,
      key: mine.key,
      role: mine.role,
      light,
      changed: now.some((v, i) => Math.abs(v - mine.given[i]) > 2e-3 * Math.max(1, Math.abs(v))),
    });
  }
  return { root: o.id, name: o.name, info, lamps };
}

/** Every light rig of the document. */
export function listRigs(doc: SceneDoc): RigRecord[] {
  return doc
    .listObjects()
    .filter((o) => typeof o.custom_props[RIG_PROP] === 'string')
    .flatMap((o) => recordOf(doc, o) ?? []);
}

/** The rig an object belongs to: its empty or one of its lamps. */
export function rigOf(doc: SceneDoc, id: string): RigRecord | null {
  const o = doc.getObject(id);
  const root = o && typeof o.custom_props[RIG_PROP] !== 'string' && o.parent ? doc.getObject(o.parent) : o;
  return root ? recordOf(doc, root) : null;
}

function lightsCollection(doc: SceneDoc): string {
  const has = doc.listCollections().find((c) => c.name === LIGHTS);
  return has?.id ?? doc.addCollection({ name: LIGHTS });
}

export interface RigPlace {
  name: string;
  /** Where the empty is: the face of the figure. */
  at: Vec3;
  /** The object it goes along with, and where that object is now; null: it stays. */
  follows: { id: string; at: Vec3 } | null;
}

/** Share of a figure that has to be oilcloth or varnish before the lamp behind it is made gentler (boots: 0.13). */
const SHINY_SHARE = 0.2;
/** How much larger that lamp is then, and how much of it shows in highlights. */
const GENTLE_RIM = { size: 2.2, glint: 0.3 };

/** The share of a figure's surface with a clear coat, or so smooth that a lamp mirrors itself in it. */
export function shinyShare(doc: SceneDoc, figure: string): number {
  const shiny = new Map<string | null, boolean>([[null, false]]);
  const isShiny = (id: string | null): boolean => {
    const known = shiny.get(id);
    if (known !== undefined) return known;
    const m = doc.getMaterial(id!);
    const is =
      !!m && m.metallic < 0.5 && (m.roughness < 0.3 || (m.coat_weight >= 0.3 && m.coat_roughness <= 0.4));
    shiny.set(id, is);
    return is;
  };
  let all = 0;
  let bright = 0;
  for (const id of [figure, ...doc.childIds(figure)]) {
    const o = doc.getObject(id);
    const mesh = o?.type === 'MESH' && o.data ? doc.getMesh(o.data) : null;
    if (!mesh) continue;
    const slots = o!.material_slots.map(isShiny);
    // (ribbons of hair and fur lie over each other many times: their faces tell nothing of how large they are)
    const strands = o!.material_slots.map((m) => !!m && doc.getMaterial(m)?.strands === true);
    const p = mesh.positions;
    mesh.faces.forEach((f, i) => {
      if (strands[mesh.faceMaterials[i] ?? 0]) return;
      let area = 0;
      for (let k = 1; k + 1 < f.length; k++) {
        const [a, b, c] = [f[0] * 3, f[k] * 3, f[k + 1] * 3];
        const [ux, uy, uz] = [p[b] - p[a], p[b + 1] - p[a + 1], p[b + 2] - p[a + 2]];
        const [vx, vy, vz] = [p[c] - p[a], p[c + 1] - p[a + 1], p[c + 2] - p[a + 2]];
        area += Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx);
      }
      all += area;
      if (slots[mesh.faceMaterials[i] ?? 0]) bright += area;
    });
  }
  return all > 0 ? bright / all : 0;
}

/** Makes a rig of lamps laid in the world, or makes `into` again. */
export function writeRig(
  doc: SceneDoc,
  info: RigInfo,
  lamps: readonly LaidLamp[],
  place: RigPlace,
  into?: RigRecord,
): RigRecord {
  const scoped = info.scenes.length + info.shots.length > 0;
  const away = { hide_render: scoped, hide_viewport: scoped };
  const follows = info.follow ? place.follows : null;
  const at = (follows ? place.at.map((v, i) => v - follows.at[i]) : place.at).map(r4) as Vec3;
  const base = {
    location: at,
    constraints: follows
      ? [
          {
            id: newId(),
            name: 'Follow',
            type: 'COPY_LOCATION' as const,
            mute: false,
            influence: 1,
            target: follows.id,
            subtarget: '',
            show_expanded: false,
            params: { use_offset: true },
          },
        ]
      : [],
    ...away,
  };
  let root = into?.root;
  if (root) {
    unscope(doc, root);
    doc.updateObject(root, {
      ...base,
      name: place.name,
      custom_props: { ...doc.getObject(root)!.custom_props, [RIG_PROP]: JSON.stringify(info) },
    });
  } else
    root = doc.addObject({
      type: 'EMPTY',
      name: place.name,
      collection: lightsCollection(doc),
      empty_display_type: 'SPHERE',
      empty_display_size: 0.2,
      custom_props: { [RIG_PROP]: JSON.stringify(info) },
      ...base,
    });
  const old = new Map(into?.lamps.map((l) => [l.key, l]) ?? []);
  const collection = doc.getObject(root)!.collection;
  // a small lamp behind somebody in a raincoat is seen in the wet cloth as a white patch
  const gentle =
    lamps.some((l) => l.role === 'RIM') && info.subjects.some((id) => shinyShare(doc, id) > SHINY_SHARE);
  for (const l of lamps) {
    const soft = gentle && l.role === 'RIM';
    const size = r4(l.size * (soft ? GENTLE_RIM.size : 1));
    const light: Partial<LightData> & { type: LightData['type'] } = {
      name: `${place.name} ${l.label}`,
      type: l.type,
      energy: r4(l.energy),
      color: l.color.map(r4) as Vec3,
      use_shadow: l.shadow,
      ...(l.type === 'AREA' ? { shape: 'DISK' as const, size } : { shadow_soft_size: size }),
      ...(soft ? { specular_factor: GENTLE_RIM.glint } : {}),
      ...(l.cone ? { spot_size: r4((l.cone * Math.PI) / 180), spot_blend: 0.5 } : {}),
      ...(l.figure_only ? { only: [...info.subjects] } : {}),
      ...(l.pattern ? { pattern: l.pattern } : {}),
    };
    const where = {
      location: l.at.map((v, i) => r4(v - place.at[i])) as Vec3,
      rotation_euler: l.rotation.map(r4) as Vec3,
    };
    const was = old.get(l.key);
    if (was) removeLamp(doc, was.id);
    const data = doc.addLight(light);
    doc.addObject({
      type: 'LIGHT',
      name: `${place.name} ${l.label}`,
      data,
      parent: root,
      collection,
      ...where,
      ...away,
      custom_props: {
        [LAMP_PROP]: JSON.stringify({
          key: l.key,
          role: l.role,
          given: givenOf(doc.getLight(data)!, where),
        }),
      },
    });
    old.delete(l.key);
    if (l.flicker) doc.setFCurve(flickerCurve(doc, data, light.energy!, l.flicker, `${place.name} ${l.key}`));
  }
  for (const l of old.values()) removeLamp(doc, l.id);
  scope(doc, root, info);
  return recordOf(doc, doc.getObject(root)!)!;
}

/** Lets a rig burn in one shot more. */
export function alsoInShot(doc: SceneDoc, r: RigRecord, shot: string): RigRecord {
  const info = { ...r.info, shots: [...r.info.shots, shot] };
  doc.updateObject(r.root, {
    custom_props: { ...doc.getObject(r.root)!.custom_props, [RIG_PROP]: JSON.stringify(info) },
  });
  scope(doc, r.root, { scenes: [], shots: [shot] });
  return { ...r, info };
}

const ENERGY = { target_type: 'light', path: 'energy', index: 0 } as const;

/** The uneven burning of a lamp: noise over its strength, the same at a frame however one gets there. */
function flickerCurve(doc: SceneDoc, data: string, watts: number, f: Flicker, seed: string): FCurve {
  const second = doc.getScene().fps || 24;
  let n = 0;
  for (let i = 0; i < seed.length; i++) n = (Math.imul(n, 31) + seed.charCodeAt(i)) | 0;
  return {
    ...ENERGY,
    target_id: data,
    mute: false,
    extrapolation: 'CONSTANT',
    keyframes: [{ frame: 1, value: watts, interpolation: 'LINEAR' }],
    modifiers: [
      {
        type: 'NOISE',
        params: {
          blend_type: 'REPLACE',
          scale: Math.max(1.2, f.seconds * second),
          strength: watts * f.share * 3,
          phase: 1 + hash01(n, 0, 0) * 990,
          depth: 1,
        },
      },
      { type: 'LIMITS', params: { use_min_y: true, min_y: 0 } },
    ],
  };
}

function removeLamp(doc: SceneDoc, id: string): void {
  const data = doc.getObject(id)?.data;
  doc.removeObjects([id]);
  if (data && !doc.getLight(data)) doc.removeFCurve(fcurveKey({ ...ENERGY, target_id: data }));
}

/** Removes rigs with their lamps and everything scenes and shots say of them. */
export function removeRigs(doc: SceneDoc, rigs: readonly RigRecord[]): void {
  if (!rigs.length) return;
  for (const r of rigs) for (const l of r.lamps) removeLamp(doc, l.id);
  doc.removeObjects(rigs.map((r) => r.root));
  unscope(doc, ...rigs.flatMap((r) => [r.root, ...r.lamps.map((l) => l.id)]));
  const empty = doc.listCollections().find((c) => c.name === LIGHTS);
  if (empty && !doc.listObjects().some((o) => o.collection === empty.id)) doc.removeCollection(empty.id);
}

const without = <T>(
  r: Record<string, T> | undefined,
  ids: ReadonlySet<string>,
): Record<string, T> | undefined => {
  if (!r || !Object.keys(r).some((k) => ids.has(k))) return r;
  return Object.fromEntries(Object.entries(r).filter(([k]) => !ids.has(k)));
};

/** Takes objects out of the records of all scenes and shots. */
export function unscope(doc: SceneDoc, ...ids: string[]): void {
  const gone = new Set(ids);
  const film = doc.getFilm();
  const scenes = { ...film.scenes };
  let any = false;
  for (const [n, s] of Object.entries(scenes)) {
    const [objects, lights] = [without(s.objects, gone), without(s.lights, gone)!];
    if (objects === s.objects && lights === s.lights) continue;
    scenes[n] = { ...s, objects, lights };
    any = true;
  }
  if (any) doc.updateFilm({ scenes });
  for (const id of doc.shotFilmIds()) {
    const s = doc.getShotFilm(id);
    const [objects, lights] = [without(s.objects, gone), without(s.lights, gone)!];
    if (objects !== s.objects || lights !== s.lights) doc.updateShotFilm(id, { objects, lights }, true);
  }
}

/** Shows a rig in the scenes and shots it is for. */
function scope(doc: SceneDoc, root: string, info: Pick<RigInfo, 'scenes' | 'shots'>): void {
  const on: ShotObject = { hide: false };
  if (info.scenes.length) {
    const film = doc.getFilm();
    const scenes = { ...film.scenes };
    for (const n of info.scenes)
      if (scenes[n]) scenes[n] = { ...scenes[n], objects: { ...scenes[n].objects, [root]: on } };
    doc.updateFilm({ scenes });
  }
  for (const id of info.shots)
    doc.updateShotFilm(id, { objects: { ...doc.getShotFilm(id).objects, [root]: on } });
}

/** Whether an object is a lamp of a rig (and not of a set or an effect). */
export const isRigLamp = (o: Pick<ObjectData, 'custom_props'>): boolean =>
  typeof o.custom_props[LAMP_PROP] === 'string';

/** Whether a lamp belongs to a set. */
export const isSetLamp = (o: Pick<ObjectData, 'custom_props'>): boolean =>
  typeof o.custom_props[SET_PROPS_KEYS.key] === 'string';
