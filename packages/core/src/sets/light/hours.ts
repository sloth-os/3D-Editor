import type { SceneDoc } from '../../doc/scene-doc';
import type { SceneHour } from '../../doc/film-types';
import type {
  LookSettings,
  ObjectData,
  ShotLight,
  ShotMaterial,
  ShotObject,
  WorldSettings,
} from '../../doc/types';
import { jsonEqual } from '../../util/json';
import { skyFor, type SetExtras } from '../extras';
import { LIGHTS, isDark, type SetLight } from '../kinds/light';
import { SET_KINDS, type SetRequest } from '../plan';
import { daylight } from '../planner';
import { SWAY_PROP } from '../../instancing/sway';
import { SET_PROPS } from '../props';
import { isOwnEntry, modelsOf, ownMaterial } from '../own';
import { planFor } from '../swap';
import { tokenOf } from '../leaves';
import { requestOf } from '../request';
import type { SetLamp, SetLayer, SetPiece, SetPlan, SetScatter, SetSurface } from '../types';
import {
  SET_PROPS_KEYS,
  lightOfLamp,
  markOf,
  objectsOfSet,
  placeOfLamp,
  placeOfPiece,
  readSet,
  skyInScene,
  surfaceMesh,
  entryMaterial,
  isMoved,
  scatterObject,
  tokenMaterial,
  type SetRecord,
} from '../write';
import { TIMES_OF_DAY, worldAt, type HourWish, type TimeOfDay } from './times';

/*
 * One set at several hours. The set is planned a second time, for the other hour, and laid beside the plan it was
 * written from. What differs becomes a record of the scene (or shot) that plays then, and the set itself stays as it
 * is: colours of its materials, strength and colour of its lamps, its sky. What has another shape then (a
 * house whose windows are lit, the stars, the moon) is written once as an object of its own, hidden in the document
 * and shown by the scene in the place of the other; all scenes of that hour share it.
 */

/** Which hour, and what else is asked of it. */
export interface HourRequest extends HourWish, YearWish {
  /** Id of TIMES_OF_DAY, or OWN_HOUR. */
  time: string;
  /** Parameters of the set's kind that differ then. */
  params?: Record<string, unknown>;
}

/** The hour of a scene that has the light of its set, and only another season or year. */
export const OWN_HOUR = 'SET';

/** Another time of the year, another year; what is absent is as the set has it. */
export interface YearWish {
  season?: SetRequest['season'];
  age?: number;
  density?: number;
  /** Names of the layers of set.dress that are there. */
  dressing?: string[];
}

const YEAR = ['season', 'age', 'density', 'dressing'] as const;

/** What an hour says of season and year. */
export const yearOf = (h: YearWish | SceneHour | null | undefined): YearWish =>
  Object.fromEntries(YEAR.flatMap((k) => (h?.[k] === undefined ? [] : [[k, h[k]]])));

export type HourTarget = { scene: string } | { shot: string };

/** The light a set was planned with; null for a kind that has a sky of its own. */
export function lightOfSet(set: SetRecord): SetLight | null {
  const { extras, params, kind } = set.info;
  const own = SET_KINDS[kind];
  if (!own || own.own_sky) return null;
  if (extras?.hour) return TIMES_OF_DAY[extras.hour.time]?.light ?? null;
  if (extras?.sky) return extras.sky.light;
  if ('light' in own.schema.shape)
    return (params.light as SetLight | undefined) ?? (own.schema.parse({}).light as SetLight);
  return params.evening ? 'DUSK' : 'DAY';
}

/** What a set is planned from for an hour; `scene`: whose, for the dressing it has alone. */
export function requestAt(
  set: SetRecord,
  hour: HourRequest,
  scene?: string,
): { request: SetRequest; extras: SetExtras } {
  const t = TIMES_OF_DAY[hour.time];
  const { season, age, density, dressing } = hour;
  const request: ReturnType<typeof requestOf> = {
    ...requestOf(set),
    ...(season === undefined ? {} : { season }),
    ...(age === undefined ? {} : { age }),
    ...(density === undefined ? {} : { density }),
  };
  const kind = SET_KINDS[request.kind];
  const { hour: own, ...rest } = set.info.extras ?? {};
  const had: SetExtras = { ...rest };
  if (rest.dress)
    had.dress = rest.dress.flatMap(({ scenes, ...layer }) =>
      (scenes ? scene !== undefined && scenes.includes(scene) : !dressing || dressing.includes(layer.name))
        ? [layer]
        : [],
    );
  if (kind.own_sky || !t)
    return {
      request: { ...request, params: { ...request.params, ...hour.params } },
      extras: { ...had, ...(own && !t ? { hour: own } : {}) },
    };
  const byHour = 'light' in kind.schema.shape;
  const lit: Record<string, unknown> = {
    ...(byHour ? { light: t.light } : {}),
    ...('evening' in kind.schema.shape ? { evening: isDark(t.light) } : {}),
  };
  const { time, azimuth, elevation, mist, brightness } = hour;
  const was = had.sky;
  const sky =
    !was && (byHour || t.light === 'DAY')
      ? undefined
      : {
          ...skyFor(t.light, set.info.size[0]),
          ...(was
            ? {
                mist: was.mist,
                clouds: was.clouds,
                ...(was.cloud_kind && was.light === t.light ? { cloud_kind: was.cloud_kind } : {}),
              }
            : {}),
        };
  return {
    request: { ...request, params: { ...request.params, ...lit, ...hour.params } },
    extras: {
      ...had,
      ...(sky ? { sky } : {}),
      hour: {
        time,
        ...(azimuth === undefined ? {} : { azimuth }),
        ...(elevation === undefined ? {} : { elevation }),
        ...(mist === undefined ? {} : { mist }),
        ...(brightness === undefined ? {} : { brightness }),
      },
    },
  };
}

const planOf = (doc: SceneDoc, r: ReturnType<typeof requestAt>): SetPlan => planFor(doc, r.request, r.extras);

/** The sky of an hour where there is no set to bring one. */
export function openSky(t: TimeOfDay, wish: HourWish): Partial<WorldSettings> {
  const r = LIGHTS[t.light];
  return worldAt(
    daylight({
      azimuth: 60,
      elevation: r.elevation,
      sun: r.sun,
      zenith: r.zenith,
      horizon: r.horizon,
      ground: r.ground,
      intensity: r.intensity,
      ambient: r.ambient,
      mist: 0.0006 * r.haze + r.floor,
    }),
    t,
    wish,
  );
}

/** What a scene or shot says of an hour. */
interface HourState {
  lights: Record<string, ShotLight>;
  objects: Record<string, ShotObject>;
  materials: Record<string, ShotMaterial>;
}

/** The parts of a set in the document. */
interface SetParts {
  byKey: Map<string, ObjectData>;
  /** What was written for other hours, by key and mark. */
  hours: Map<string, ObjectData>;
  layers: Map<string, string>;
}

const LAYERS: Record<SetLayer, string> = {
  ground: ' Ground',
  structures: ' Structures',
  dressing: ' Dressing',
  scatter: ' Scatter',
  backdrop: ' Backdrop',
};

function partsOf(doc: SceneDoc, set: SetRecord): SetParts {
  const byKey = new Map<string, ObjectData>();
  const hours = new Map<string, ObjectData>();
  for (const o of objectsOfSet(doc, set.root)) {
    const { [SET_PROPS_KEYS.key]: key, [SET_PROPS_KEYS.hour]: hour } = o.custom_props;
    if (typeof key === 'string') byKey.set(key, o);
    if (typeof hour === 'string') hours.set(hour, o);
  }
  const layers = new Map<string, string>();
  for (const c of doc.listCollections())
    if (c.parent === set.collection)
      for (const [l, name] of Object.entries(LAYERS)) if (c.name.endsWith(name)) layers.set(l, c.id);
  return { byKey, hours, layers };
}

const alike = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
const near = (a: readonly number[], b: readonly number[], d = 1e-3): boolean =>
  a.length === b.length && a.every((v, i) => Math.abs(v - b[i]) <= d);
const parse = <T>(v: unknown): T | null => {
  try {
    return typeof v === 'string' ? (JSON.parse(v) as T) : null;
  } catch {
    return null;
  }
};

/** Writes what a set has at an hour alone, and says how it differs from the set as it stands. */
function differ(
  doc: SceneDoc,
  set: SetRecord,
  base: SetPlan,
  then: SetPlan,
  label: string,
  year: boolean,
): HourState {
  const parts = partsOf(doc, set);
  const out: HourState = { lights: {}, objects: {}, materials: {} };
  const materials = { ...set.materials };
  let grown = false;

  // colours: the materials the set has are changed for the scene, those it never needed are added
  const build = modelsOf(doc);
  const material = (token: string): string | null => {
    if (isOwnEntry(token)) return ownMaterial(doc, token);
    let id = materials[token];
    if (!id || !doc.getMaterial(id)) {
      id = materials[token] = doc.addMaterial(entryMaterial(doc, set.name, token, then.palette));
      grown = true;
    }
    return id;
  };
  for (const [entry, id] of Object.entries(set.materials)) {
    const token = tokenOf(entry);
    const has = doc.getMaterial(id);
    if (!has || then.palette[token] === undefined) continue;
    const now = tokenMaterial(set.name, token, then.palette[token]);
    const was = tokenMaterial(set.name, token, set.info.palette[token] ?? then.palette[token]);
    const isNow = near(has.base_color, now.base_color!, 1e-4);
    // a colour somebody has given it stays
    if (isNow || !near(has.base_color, was.base_color!, 1e-4)) continue;
    const [r, g, b] = now.base_color!;
    out.materials[id] = {
      color: [r, g, b],
      ...(now.emission_color ? { glow_color: now.emission_color } : {}),
    };
  }

  /** The object that stands for a part of the set at this hour, in the place of another or hung from one. */
  const twin = (
    key: string,
    part: unknown,
    layer: SetLayer,
    make: () => Partial<ObjectData> & { type: ObjectData['type'] },
    follows?: ObjectData,
    under: string = set.root,
  ): string => {
    const mark = `${key}@${markOf([part, follows ? follows.id : ''])}`;
    let o = parts.hours.get(mark);
    if (!o) {
      const init = make();
      const id = doc.addObject({
        ...init,
        ...(follows ? { location: [0, 0, 0], rotation_euler: [0, 0, 0], scale: [1, 1, 1] } : {}),
        name: `${init.name} (${label})`,
        parent: follows?.id ?? under,
        collection: follows?.collection ?? parts.layers.get(layer) ?? set.collection,
        hide_render: true,
        hide_viewport: true,
        custom_props: { ...init.custom_props, [SET_PROPS_KEYS.hour]: mark },
      });
      o = doc.getObject(id)!;
      parts.hours.set(mark, o);
    }
    out.objects[o.id] = { hide: false };
    return o.id;
  };
  /** Takes a part of the set away for this hour, unless the document does not show it anyway. */
  const away = (o: ObjectData | undefined): void => {
    if (o && !o.hide_render) out.objects[o.id] = { hide: true };
  };

  const surfaces = new Map(base.surfaces.map((s) => [s.key, s]));
  for (const s of then.surfaces) {
    const b = surfaces.get(s.key);
    surfaces.delete(s.key);
    if (b && alike(b, s)) continue;
    const o = parts.byKey.get(s.key);
    // hidden, or deleted: something else has its place, as a moving sea has
    if (b && (!o || o.hide_render)) continue;
    twin(s.key, s, s.layer, () => surfaceObject(doc, set, s, material), o);
    away(o);
  }
  for (const key of surfaces.keys()) away(parts.byKey.get(key));

  const pieces = new Map(base.pieces.map((p) => [p.key, p]));
  /** What lamps hang from at this hour, by key. */
  const holders = new Map<string, { id: string; piece: SetPiece }>();
  for (const p of then.pieces) {
    const b = pieces.get(p.key);
    pieces.delete(p.key);
    const o = parts.byKey.get(p.key);
    if (o) holders.set(p.key, { id: o.id, piece: b ?? p });
    if (b && alike(b, p)) continue;
    if (b && (!o || o.hide_render)) continue;
    // (what somebody has put somewhere else stands there in every season)
    const placed = year && !!o && isMoved(o);
    const stands = placed || (b && alike([b.at, b.yaw, b.tilt, b.scale], [p.at, p.yaw, p.tilt, p.scale]));
    if (year && o && b && stands && p.model === b.model && alike(b.params, p.params)) {
      // the same shape in other colours: no second object
      const { slots } = build(p.model, p.params);
      const had = slots.map((t) => set.materials[b.tokens?.[t] ?? t] ?? null);
      if (alike(had, o.material_slots))
        out.objects[o.id] = { materials: slots.map((t) => material(p.tokens?.[t] ?? t)) };
      continue;
    }
    const id = twin(
      p.key,
      [p.model, p.params, p.tokens, stands ? 0 : [p.at, p.yaw, p.tilt, p.scale]],
      p.layer,
      () => pieceObject(doc, set, p, material),
      stands ? o : undefined,
    );
    if (!stands) holders.set(p.key, { id, piece: p });
    away(o);
  }
  for (const key of pieces.keys()) {
    const o = parts.byKey.get(key);
    if (!(year && o && isMoved(o))) away(o);
  }

  const lamps = new Map(base.lamps.map((l) => [l.key, l]));
  for (const l of then.lamps) {
    const b = lamps.get(l.key);
    lamps.delete(l.key);
    if (b && alike(b, l)) continue;
    const o = parts.byKey.get(l.key);
    if (b && !o) continue;
    const { energy: _e, color: _c, ...body } = l;
    const { energy: _f, color: _d, ...was } = b ?? l;
    if (o?.data && b && alike(body, was)) {
      const light = doc.getLight(o.data)!;
      const given = parse<number[]>(o.custom_props[SET_PROPS_KEYS.given])?.slice(6);
      // a lamp somebody has set stays as it is while it burns
      if (given && !near([light.energy, ...light.color], given) && light.energy > 0 && l.energy > 0) continue;
      out.lights[o.id] = { energy: l.energy, ...(near(light.color, l.color) ? {} : { color: [...l.color] }) };
    } else {
      const holder = l.on === undefined ? undefined : holders.get(l.on);
      twin(
        l.key,
        holder ? [l, holder.id] : l,
        'structures',
        () => lampObject(doc, set, l, holder?.piece),
        undefined,
        holder?.id,
      );
      if (o) out.lights[o.id] = { energy: 0 };
    }
  }
  for (const key of lamps.keys()) {
    const o = parts.byKey.get(key);
    if (o) out.lights[o.id] = { energy: 0 };
  }

  // models that are strewn: other colours, and where they lie elsewhere or are others, other ones
  const strewn = new Map(base.scatters.map((s) => [s.key, s]));
  for (const s of then.scatters) {
    const b = strewn.get(s.key);
    strewn.delete(s.key);
    if (b && alike(b, s)) continue;
    const o = parts.byKey.get(s.key);
    const source = parts.byKey.get(`${s.key}:source`);
    if (b && !source) continue;
    const { tokens: _t, ...now } = s;
    const { tokens: _s, ...was } = b ?? s;
    if (b && (!year || alike(now, was))) {
      if (alike(b.tokens, s.tokens)) continue;
      out.objects[source!.id] = {
        materials: build(s.model, s.params).slots.map((t) => material(s.tokens?.[t] ?? t)),
      };
      continue;
    }
    if (b && (!o || o.hide_render)) continue;
    const model = twin(`${s.key}:source`, [s.model, s.params, s.tokens], s.layer, () =>
      sourceObject(doc, set, s, material),
    );
    // (it is drawn by what carries it alone)
    out.objects[model] = { hide: true };
    twin(s.key, [s, model], s.layer, () => scatterObject(doc, set.name, s, model), o);
    away(o);
  }
  if (year) for (const key of strewn.keys()) away(parts.byKey.get(key));

  if (grown)
    doc.updateObject(set.root, {
      custom_props: {
        ...doc.getObject(set.root)!.custom_props,
        [SET_PROPS_KEYS.materials]: JSON.stringify(materials),
      },
    });
  return out;
}

function surfaceObject(
  doc: SceneDoc,
  set: SetRecord,
  s: SetSurface,
  material: (token: string) => string | null,
): Partial<ObjectData> & { type: 'MESH' } {
  const slots = s.slots.map((t) => (s.one_sided && set.materials[`${t}|front`]) || material(t));
  return {
    type: 'MESH',
    name: `${set.name} ${s.label}`,
    data: doc.addMesh(`${set.name} ${s.label}`, surfaceMesh(s)),
    material_slots: slots,
  };
}

function pieceObject(
  doc: SceneDoc,
  set: SetRecord,
  p: SetPiece,
  material: (token: string) => string | null,
): Partial<ObjectData> & { type: 'MESH' } {
  const built = modelsOf(doc)(p.model, p.params);
  const sway = SET_PROPS.get((p.instead ?? p).model)?.sway;
  return {
    type: 'MESH',
    name: p.label,
    data: built.data ?? doc.addMesh(`${set.name} ${p.label}`, built.mesh),
    material_slots: built.slots.map((t) => material(p.tokens?.[t] ?? t)),
    ...placeOfPiece(p),
    ...(sway ? { custom_props: { [SWAY_PROP]: sway } } : {}),
  };
}

function sourceObject(
  doc: SceneDoc,
  set: SetRecord,
  s: SetScatter,
  material: (token: string) => string | null,
): Partial<ObjectData> & { type: 'MESH' } {
  const built = modelsOf(doc)(s.model, s.params);
  return {
    type: 'MESH',
    name: `${s.label} Source`,
    data: built.data ?? doc.addMesh(`${set.name} ${s.label}`, built.mesh),
    material_slots: built.slots.map((t) => material(s.tokens?.[t] ?? t)),
  };
}

function lampObject(
  doc: SceneDoc,
  set: SetRecord,
  l: SetLamp,
  piece: SetPiece | undefined,
): Partial<ObjectData> & { type: 'LIGHT' } {
  return {
    type: 'LIGHT',
    name: l.label,
    data: doc.addLight(lightOfLamp(l, set.name)),
    ...placeOfLamp(l, piece),
  };
}

// ---------------------------------------------------------------- the records of scenes and shots

interface Fields {
  world: Partial<WorldSettings> | null;
  look: Partial<LookSettings> | null;
  lights: Record<string, ShotLight>;
  objects?: Record<string, ShotObject>;
  materials?: Record<string, ShotMaterial>;
  hour?: SceneHour | null;
}

function read(doc: SceneDoc, t: HourTarget): Fields | null {
  return 'shot' in t ? doc.getShotFilm(t.shot) : (doc.getFilm().scenes[t.scene] ?? null);
}

function write(doc: SceneDoc, t: HourTarget, f: Fields): void {
  const { world, look, lights, objects, materials, hour } = f;
  const patch = {
    world,
    look,
    lights,
    objects: objects ?? {},
    materials: materials ?? {},
    hour: hour ?? null,
  };
  if ('shot' in t) doc.updateShotFilm(t.shot, patch);
  else {
    const { scenes } = doc.getFilm();
    doc.updateFilm({ scenes: { ...scenes, [t.scene]: { ...scenes[t.scene], ...patch } } });
  }
}

const omit = <T extends object>(from: T | null | undefined, keys: readonly string[]): T | null => {
  const rest = Object.entries(from ?? {}).filter(([k]) => !keys.includes(k));
  return rest.length ? (Object.fromEntries(rest) as T) : null;
};

/** A record without what an hour wrote into it. */
function strip(f: Fields): Fields {
  const w = f.hour?.wrote;
  if (!w) return { ...f, hour: null };
  const lights = { ...f.lights };
  for (const entry of w.lights) {
    const [id, part] = entry.split(':');
    const { energy: _e, ...rest } = lights[id] ?? {};
    if (part === 'color') delete rest.color;
    if (Object.keys(rest).length) lights[id] = rest;
    else delete lights[id];
  }
  return {
    world: omit(f.world, w.world),
    look: omit(f.look, w.look),
    lights,
    objects: omit(f.objects, w.objects) ?? {},
    materials: omit(f.materials, w.materials) ?? {},
    hour: null,
  };
}

export interface WrittenHour {
  time: string;
  light: string;
  set: string | null;
  /** Objects that only this hour shows, and lamps and materials it changes. */
  shows: number;
  lamps: number;
  materials: number;
  world: Partial<WorldSettings>;
}

/**
 * Gives a scene or a shot its hour, in the place of the one it has; null: that of its set (a shot: of its scene).
 * What somebody has said of the light there himself stays, above the hour's.
 */
export function writeHour(
  doc: SceneDoc,
  target: HourTarget,
  asked: HourRequest | null,
  setId: string | null,
): WrittenHour | null {
  const has = read(doc, target);
  if (!has) return null;
  const set = setId ? readSet(doc, setId) : null;
  const scene = 'shot' in target ? doc.getShotFilm(target.shot).scene : target.scene;
  // what is dressed for this scene alone is a difference too
  const kept = !!set?.info.extras?.dress?.some((d) => d.scenes?.includes(scene));
  const { time, params: other, ...wishes } = asked ?? { time: OWN_HOUR };
  const plain = time === OWN_HOUR && !Object.keys({ ...wishes, ...other }).length;
  const hour = plain ? (kept && 'scene' in target ? { time: OWN_HOUR } : null) : asked;
  const clean = strip(has);
  if (!hour) {
    if (has.hour) {
      // a scene plays under the sky of its set again
      const home = 'scene' in target ? doc.getFilm().scenes[target.scene].set : null;
      const record = home ? readSet(doc, home) : null;
      const sky = record?.info.world ? skyInScene(doc, record, record.info.world) : null;
      write(doc, target, { ...clean, world: sky ? { ...sky, ...clean.world } : clean.world });
    }
    sweepHours(doc);
    return null;
  }
  const t: TimeOfDay | null = TIMES_OF_DAY[hour.time] ?? null;
  const year = yearOf(hour);
  let state: HourState = { lights: {}, objects: {}, materials: {} };
  let world: Partial<WorldSettings>;
  if (set) {
    const base = planOf(doc, { request: requestOf(set), extras: set.info.extras ?? {} });
    const then = planOf(doc, requestAt(set, hour, scene));
    const label = [year.season?.toLowerCase(), t?.label].filter(Boolean).join(', ') || `scene ${scene}`;
    state = differ(doc, set, base, then, label, kept || Object.keys(year).length > 0);
    world = skyInScene(doc, set, then.world);
  } else world = t ? openSky(t, hour) : {};
  if ('shot' in target) neutral(doc, doc.getFilm().scenes[doc.getShotFilm(target.shot).scene], state);

  const wrote: SceneHour['wrote'] = { lights: [], objects: [], materials: [], world: [], look: [] };
  const lights = { ...clean.lights };
  for (const [id, l] of Object.entries(state.lights)) {
    const own = lights[id];
    const color = l.color && !own?.color ? l.color : undefined;
    lights[id] = { ...own, energy: l.energy, ...(color ? { color } : {}) };
    wrote.lights.push(color ? `${id}:color` : id);
  }
  const over = <T extends object>(own: T | null | undefined, now: T, list: string[]): T => {
    for (const k of Object.keys(now)) if (!own || !(k in own)) list.push(k);
    return { ...now, ...own };
  };
  const { params } = hour;
  write(doc, target, {
    // the sky of the set that a scene has is not somebody's own
    world: over(
      'scene' in target && !has.hour ? ownFields(doc, clean.world, set) : clean.world,
      world,
      wrote.world,
    ),
    look: t?.look ? over(clean.look, t.look, wrote.look) : clean.look,
    lights,
    objects: over(clean.objects, state.objects, wrote.objects),
    materials: over(clean.materials, state.materials, wrote.materials),
    hour: {
      time: hour.time,
      set: set?.collection ?? null,
      ...year,
      ...(hour.azimuth === undefined ? {} : { sun_azimuth: hour.azimuth }),
      ...(hour.elevation === undefined ? {} : { sun_elevation: hour.elevation }),
      ...(hour.mist === undefined ? {} : { mist: hour.mist }),
      ...(hour.brightness === undefined ? {} : { brightness: hour.brightness }),
      ...(params && Object.keys(params).length ? { params } : {}),
      wrote,
    },
  });
  sweepHours(doc);
  return {
    time: hour.time,
    light: t?.light ?? (set ? lightOfSet(set) : null) ?? 'DAY',
    set: set?.collection ?? null,
    shows: Object.values(state.objects).filter((o) => o.hide === false).length,
    lamps: Object.keys(state.lights).length,
    materials: Object.keys(state.materials).length,
    world,
  };
}

/** What of a scene's world is not simply its set's. */
function ownFields(
  doc: SceneDoc,
  world: Partial<WorldSettings> | null,
  set: SetRecord | null,
): Partial<WorldSettings> | null {
  const sky = set?.info.world ? skyInScene(doc, set, set.info.world) : null;
  if (!world || !sky) return world;
  const same = (a: unknown, b: unknown): boolean =>
    typeof a === 'number' && typeof b === 'number'
      ? Math.abs(a - b) < 1e-6
      : Array.isArray(a) && Array.isArray(b)
        ? a.every((v, i) => same(v, b[i]))
        : jsonEqual(a, b);
  return omit(
    world,
    Object.keys(world).filter((k) => same(world[k as keyof WorldSettings], sky[k as keyof WorldSettings])),
  );
}

/** What the scene of a shot has changed and the shot's own hour does not, as the set has it. */
function neutral(doc: SceneDoc, scene: Pick<Fields, 'hour'> | undefined, state: HourState): void {
  const w = scene?.hour?.wrote;
  if (!w) return;
  for (const entry of w.lights) {
    const id = entry.split(':')[0];
    const o = doc.getObject(id);
    const l = o?.data ? doc.getLight(o.data) : null;
    if (l) state.lights[id] = { energy: l.energy, color: l.color, ...state.lights[id] };
  }
  for (const id of w.objects) {
    const o = doc.getObject(id);
    if (o) state.objects[id] = { hide: o.hide_render, materials: o.material_slots, ...state.objects[id] };
  }
  for (const id of w.materials) {
    const m = doc.getMaterial(id);
    if (!m) continue;
    const [r, g, b] = m.base_color;
    state.materials[id] = { color: [r, g, b], glow_color: m.emission_color, ...state.materials[id] };
  }
}

/** What was asked of the hour of a scene or shot. */
export function askedOf(h: SceneHour): HourRequest {
  return {
    time: h.time,
    ...yearOf(h),
    ...(h.sun_azimuth === undefined ? {} : { azimuth: h.sun_azimuth }),
    ...(h.sun_elevation === undefined ? {} : { elevation: h.sun_elevation }),
    ...(h.mist === undefined ? {} : { mist: h.mist }),
    ...(h.brightness === undefined ? {} : { brightness: h.brightness }),
    ...(h.params ? { params: h.params } : {}),
  };
}

/** Every scene and shot with an hour of its own, the scenes first. */
export function listHours(doc: SceneDoc): { target: HourTarget; hour: SceneHour }[] {
  const scenes = Object.entries(doc.getFilm().scenes).flatMap(([scene, s]) =>
    s.hour ? [{ target: { scene }, hour: s.hour }] : [],
  );
  const shots = doc.shotFilmIds().flatMap((shot) => {
    const { hour } = doc.getShotFilm(shot);
    return hour ? [{ target: { shot }, hour }] : [];
  });
  return [...scenes, ...shots];
}

/** Makes the hours of a set again after the set has changed. */
export function renewHours(doc: SceneDoc, set: string): void {
  for (const { target, hour } of listHours(doc))
    if (hour.set === set && (TIMES_OF_DAY[hour.time] || hour.time === OWN_HOUR))
      writeHour(doc, target, askedOf(hour), set);
}

/** Removes what no scene and no shot shows any more. */
export function sweepHours(doc: SceneDoc): void {
  const used = new Set(listHours(doc).flatMap(({ hour }) => hour.wrote.objects));
  const gone = doc
    .listObjects()
    .filter((o) => typeof o.custom_props[SET_PROPS_KEYS.hour] === 'string' && !used.has(o.id));
  if (gone.length) doc.removeObjects(gone.map((o) => o.id));
}
