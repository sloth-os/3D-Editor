import { BLOCK_KINDS, type SceneDoc } from '../doc/scene-doc';
import {
  ROOT_COLLECTION_ID,
  type ConstraintData,
  type DatablockKind,
  type DriverData,
  type FCurve,
  type FilmRole,
  type ObjectData,
} from '../doc/types';
import { defaultRole, defaultSceneInfo } from '../doc/film-defaults';
import { collectRecordRefs } from '../desk/units/refs';
import { filmScenes } from '../film/breakdown';
import { MAX_ROLES } from '../film/edit';
import { ownWorld, withSet } from '../film/scene-set';
import { homeOf, keepToScenes } from '../fx/home';
import { FrameState } from '../eval/frame-state';
import { identity4, invert4, multiply4, compose4 } from '../math/mat4';
import { transformPoint3 } from '../math/vec3';
import type { Mat4, Vec3 } from '../math/types';
import { OperatorError } from '../operators/context';
import { listSets, readSet, skyOfSet } from '../sets/write';
import { meshWorldBounds } from '../store/builtin/kit';
import { newId } from '../util/id';
import { idFor, idsIn, withIds } from './ids';
import type { Thing, ThingKind } from './kinds';
import { originProp } from './origin';
import { addBlock, Same, SHARED_KINDS } from './records';
import { Holdings, LOOK_ID } from './things';

/*
 * Brings things of a small project (take.ts) into a document: with ids of their own, names that are free, at a
 * place, in a set, cast in a role.
 */

export interface PutOptions {
  /** Where they come to stand; null: where they stood in their project. */
  at?: Readonly<Vec3> | null;
  /** They keep their height above the ground of `at`: lamps, effects. */
  keepHeight?: boolean;
  /** Turn about the vertical (radians). */
  rotation?: number;
  /** Another name, for one thing. */
  name?: string;
  /** The set they belong to: its name or id, null for none, undefined for the one they stand in. */
  set?: string | null;
  /** Numbers of the script scenes they are seen in alone; for a set, the scene that plays in it. */
  scenes?: readonly string[];
  /** The role a character plays; null: none, undefined: the one it had, or the one of its name. */
  role?: string | null;
  /** Whose sky a set brings: see `library.append`. */
  world?: 'AUTO' | 'KEEP' | 'SCENE' | 'PROJECT';
  frame?: number;
  from?: { project?: string; item?: string; revision?: number };
}

export interface PutThing {
  kind: ThingKind;
  /** As for {@link Thing}: here. */
  id: string;
  name: string;
  /** Its name where it is from. */
  was: string;
  objects: number;
  /** The role it plays now. */
  role?: string;
  /** The set it belongs to; null: none. */
  set?: string | null;
}

export interface Put {
  things: PutThing[];
  /** What to select: the objects the things begin with. */
  roots: string[];
  warnings: string[];
}

/** The objects of a thing that hang from nothing. */
export function rootsOf(h: Holdings, thing: Thing): ObjectData[] {
  if (thing.kind === 'COLLECTION' || (thing.kind === 'SET' && h.doc.getCollection(thing.id)))
    return h.content(thing.id).filter((o) => !o.parent || !h.byId.has(o.parent));
  const o = h.byId.get(thing.id);
  return o ? [o] : [];
}

/** The place of a thing its new place is measured by: where it stands at a frame. */
function anchorOf(asset: SceneDoc, h: Holdings, thing: Thing, frame: number, state: FrameState): Vec3 | null {
  const roots = rootsOf(h, thing);
  if (!roots.length) return null;
  const places = roots.map((o) => {
    const m = state.world(o.id);
    return m ? [m[12], m[13], m[14]] : o.location;
  });
  const mean = [0, 1, 2].map((k) => places.reduce((s, p) => s + p[k], 0) / places.length) as Vec3;
  if (thing.kind !== 'OBJECT' && thing.kind !== 'COLLECTION') return mean;
  const all = roots.flatMap((o) => h.family(o.id)).map((o) => o.id);
  const box = meshWorldBounds(asset, all, frame);
  if (!box) return mean;
  return thing.kind === 'OBJECT'
    ? [mean[0], mean[1], box.min[2]]
    : [(box.min[0] + box.max[0]) / 2, (box.min[1] + box.max[1]) / 2, box.min[2]];
}

/** Where an object names what belongs beside it: the cutter of a hole, the mirror, the point a lamp is aimed at. */
const BESIDE: ReadonlySet<string> = new Set([
  'modifier',
  'constraint',
  'constraint_param',
  'bone_constraint',
  'bone_constraint_param',
]);

/** The roots of `things`, and of the helpers they are made with, which keep their place beside them. */
function movedRoots(asset: SceneDoc, h: Holdings, things: readonly Thing[], stay: readonly Thing[]) {
  const staying = new Set(stay.flatMap((t) => rootsOf(h, t)).map((o) => o.id));
  const out = new Set(things.flatMap((t) => rootsOf(h, t)).map((o) => o.id));
  // grows while it is walked
  for (const id of out)
    for (const o of h.family(id)) {
      // (a part that hangs from nothing: the pole of a flag)
      if (!o.parent || !h.byId.has(o.parent)) out.add(o.id);
      for (const r of collectRecordRefs('objects', asset.readRecord('objects', o.id)!)) {
        if (!BESIDE.has(r.site) || !h.byId.has(r.id)) continue;
        const root = h.top(r.id);
        if (!staying.has(root)) out.add(root);
      }
    }
  return out;
}

/** A name none of `taken` has: 'Lamp Room 2'. */
function freeName(taken: ReadonlySet<string>, base: string): string {
  if (!taken.has(base)) return base;
  for (let i = 2; ; i++) if (!taken.has(`${base} ${i}`)) return `${base} ${i}`;
}

const nameSet = (doc: SceneDoc): Set<string> =>
  new Set([...listSets(doc).map((s) => s.name), ...doc.listCollections().map((c) => c.name)]);

/** Kinds of things that stand somewhere, and are moved to a place. */
const PLACED: ReadonlySet<ThingKind> = new Set(['CHARACTER', 'OBJECT', 'EFFECT', 'LIGHT', 'COLLECTION']);

/** Curves that move an object as a whole. */
const PLACE_PATH = /^(?:location|rotation_euler)$/;

export function putThings(
  doc: SceneDoc,
  asset: SceneDoc,
  things: readonly Thing[],
  opts: PutOptions = {},
): Put {
  const h = new Holdings(asset);
  const frame = opts.frame ?? asset.getScene().frame_start;
  const warnings = new Set<string>();
  const key = newId();
  if (opts.name && things.length !== 1)
    throw new OperatorError('`name` is for one thing: bring them in one after the other', 'INVALID_PARAMS');
  if (opts.role && (things.length !== 1 || things[0].kind !== 'CHARACTER'))
    throw new OperatorError(
      things.length > 1
        ? '`role` is for one character: bring them in one after the other, or leave it out (they keep the roles they had)'
        : `'${things[0].name}' is no character: only characters play a role (leave out \`role\`)`,
      'INVALID_PARAMS',
    );

  // ---- where they go
  const placed = things.filter((t) => PLACED.has(t.kind));
  const state = new FrameState(asset, frame);
  const anchors = placed.map((t) => anchorOf(asset, h, t, frame, state)).filter((a): a is Vec3 => !!a);
  const alone = things.length === 1 && things[0].kind === 'SET' ? rootsOf(h, things[0])[0]?.location : null;
  const from: Vec3 | null = alone
    ? [...alone]
    : anchors.length
      ? [
          anchors.reduce((s, a) => s + a[0], 0) / anchors.length,
          anchors.reduce((s, a) => s + a[1], 0) / anchors.length,
          Math.min(...anchors.map((a) => a[2])),
        ]
      : null;
  const turn = opts.rotation ?? 0;
  const at =
    opts.at && from && opts.keepHeight
      ? [opts.at[0], opts.at[1], opts.at[2] + from[2]]
      : (opts.at ?? (turn ? from : null));
  const shift =
    at && from
      ? multiply4(
          compose4([...at] as Vec3, [0, 0, turn], [1, 1, 1]),
          compose4([-from[0], -from[1], -from[2]], [0, 0, 0], [1, 1, 1]),
        )
      : null;
  const moved = shift
    ? alone
      ? movedRoots(asset, h, things, [])
      : movedRoots(
          asset,
          h,
          placed,
          things.filter((t) => !PLACED.has(t.kind)),
        )
    : new Set<string>();
  if (turn)
    for (const id of moved)
      if (asset.listFCurves(id).some((c) => c.target_type === 'object' && PLACE_PATH.test(c.path)))
        throw new OperatorError(
          `'${h.byId.get(id)!.name}' comes with its own way: it can be put elsewhere, but not be turned (leave out rotation_deg or motion)`,
          'INVALID_PARAMS',
        );

  // ---- names
  const renamed: [from: string, to: string][] = [];
  const names = nameSet(doc);
  for (const t of things) {
    const to = t.kind === 'SET' ? freeName(names, opts.name ?? t.name) : (opts.name ?? t.name);
    names.add(to);
    if (to !== t.name) renamed.push([t.name, to]);
  }
  const nameOf = (name: string): string => {
    for (const [a, b] of renamed)
      if (name === a || (name.startsWith(a) && /^[ .]/.test(name.slice(a.length))))
        return b + name.slice(a.length);
    return name;
  };

  // ---- ids: what is there already is used again
  const to = new Map<string, string>();
  const there = new Set<string>();
  const same = new Same(doc);
  for (const kind of BLOCK_KINDS)
    for (const id of asset.map(kind).keys()) {
      const has = SHARED_KINDS.includes(kind) ? same.find(kind, asset.readRecord(kind, id)!) : null;
      if (has) there.add(id);
      to.set(id, has ?? idFor(key, id));
    }
  const here = (id: string): string => to.get(id) ?? id;

  const out: PutThing[] = [];
  const roots: string[] = [];
  doc.transact(() => {
    // ---- sets and homes first: what lies in them is written with their ids
    const home = homes(doc, h, things, opts, shift, frame, warnings);
    for (const kind of BLOCK_KINDS)
      for (const id of asset.map(kind).keys()) {
        if (there.has(id)) continue;
        const record = asset.readRecord(kind, id)!;
        if (kind === 'objects') place(record, id, moved, shift, turn);
        if (kind === 'objects' && !home.kept.has(id))
          record.collection = home.of.get(id) ?? ROOT_COLLECTION_ID;
        if (kind === 'collections' && home.of.has(id)) record.parent = home.of.get(id);
        const fields = withIds(record, to);
        addBlock(doc, kind, here(id), { ...fields, name: nameOf(String(record.name ?? '')) });
      }
    const by: Vec3 = shift ? [shift[12], shift[13], shift[14]] : [0, 0, 0];
    for (const c of asset.listFCurves()) {
      const curve =
        shift &&
        !turn &&
        c.target_type === 'object' &&
        moved.has(c.target_id) &&
        c.path === 'location' &&
        !onPath(asset.readRecord('objects', c.target_id)!)
          ? raised(c, by[c.index ?? 0] ?? 0)
          : c;
      if (!there.has(c.target_id)) doc.setFCurve(withIds(curve, to));
    }
    for (const d of asset.listDrivers())
      if (!there.has(d.target_id)) doc.setDriver(withIds(d, to) as DriverData);

    for (const t of things) {
      const id = t.id === LOOK_ID ? LOOK_ID : here(t.id);
      const mine = rootsOf(h, t).map((o) => here(o.id));
      roots.push(...mine);
      const entry: PutThing = { kind: t.kind, id, name: t.name, was: t.name, objects: t.objects };
      if (mine.length) {
        mark(doc, asset, h, t, things, here, key, opts);
        if (t.kind !== 'SET' && t.kind !== 'COLLECTION' && opts.scenes?.length)
          keepToScenes(doc, id, opts.scenes);
        if (t.kind !== 'SET') entry.set = home.names.get(t.id) ?? null;
      }
      if (t.kind === 'SET') entry.name = enterSet(doc, id, t, opts, warnings);
      else if (t.kind === 'LOOK') doc.updateFilm({ look: withIds(asset.getFilm().look, to) });
      else entry.name = String(blockOf(doc, t.kind, id) ?? t.name);
      if (t.kind === 'CHARACTER') {
        const role = castAs(doc, asset, t, id, opts.role, warnings);
        if (role) entry.role = role;
      }
      if (there.has(t.id))
        warnings.add(`'${entry.name}' is in the project already, exactly the same: it is used again`);
      out.push(entry);
    }
    physics(doc, asset);
  });
  const fps = [asset.getScene().fps, doc.getScene().fps];
  if (fps[0] !== fps[1] && (asset.listFCurves().length || asset.listActions().length))
    warnings.add(
      `It moves at ${fps[0]} frames a second and this project has ${fps[1]}: its movement is ${fps[1] > fps[0] ? 'faster' : 'slower'} here`,
    );
  return { things: out, roots, warnings: [...warnings] };
}

const KIND_BLOCKS: Readonly<Partial<Record<ThingKind, DatablockKind>>> = {
  COLLECTION: 'collections',
  MATERIAL: 'materials',
  CLIP: 'actions',
  SOUND: 'sounds',
};

const blockOf = (doc: SceneDoc, kind: ThingKind, id: string): unknown =>
  doc
    .map(KIND_BLOCKS[kind] ?? 'objects')
    .get(id)
    ?.get('name');

/** Whether a path carries an object: its own place is measured from the path, which is moved with it. */
const onPath = (record: Readonly<Record<string, unknown>>): boolean =>
  Array.isArray(record.constraints) &&
  (record.constraints as ConstraintData[]).some((c) => c.type === 'FOLLOW_PATH' && c.target);

/** Moves the record of a root, and what `CHILD_OF` remembers of where things were. */
function place(
  record: Record<string, unknown>,
  id: string,
  moved: ReadonlySet<string>,
  shift: Mat4 | null,
  turn: number,
): void {
  if (!shift || !moved.size) return;
  if (moved.has(id) && !onPath(record)) {
    record.location = transformPoint3(shift, (record.location as Vec3 | undefined) ?? [0, 0, 0]);
    if (turn) {
      const r = (record.rotation_euler as Vec3 | undefined) ?? [0, 0, 0];
      record.rotation_euler = [r[0], r[1], r[2] + turn];
    }
  }
  const back = invert4(shift);
  if (!back || !Array.isArray(record.constraints)) return;
  record.constraints = (record.constraints as ConstraintData[]).map((c) =>
    c.type === 'CHILD_OF' && c.target
      ? {
          ...c,
          params: {
            ...c.params,
            inverse_matrix: multiply4((c.params?.inverse_matrix as Mat4 | undefined) ?? identity4(), back),
          },
        }
      : c,
  );
}

/** A curve of a channel that is measured from elsewhere now. */
const raised = (c: FCurve, by: number): FCurve =>
  by ? { ...c, keyframes: c.keyframes.map((k) => ({ ...k, value: k.value + by })) } : c;

interface Homes {
  /** Objects that keep the collection they have (it comes along). */
  kept: Set<string>;
  /** The collection here of the other objects, and of the topmost collections that come along. */
  of: Map<string, string>;
  /** The name of the set of each thing. */
  names: Map<string, string | null>;
}

/** Whether the script speaks of a thing in scenes that do not all play in one set. */
function goesAbout(doc: SceneDoc, name: string): boolean {
  const word = name.replace(/\.\d{3,}$/, '').toLowerCase();
  const text = doc.getScript();
  if (!text.toLowerCase().includes(word)) return false;
  const words = (t: string) => ` ${t.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ')} `;
  const { scenes } = doc.getFilm();
  const named = filmScenes(doc).filter((s) => words(text.slice(s.from, s.to)).includes(words(word)));
  return new Set(named.map((s) => scenes[s.number]?.set ?? null)).size > 1;
}

/** Which set each thing belongs to. */
function homes(
  doc: SceneDoc,
  h: Holdings,
  things: readonly Thing[],
  opts: PutOptions,
  shift: Mat4 | null,
  frame: number,
  warnings: Set<string>,
): Homes {
  const out: Homes = { kept: new Set(), of: new Map(), names: new Map() };
  for (const o of h.objects)
    if (o.collection !== ROOT_COLLECTION_ID && h.doc.getCollection(o.collection)) out.kept.add(o.id);
  for (const t of things) {
    if (!t.objects || t.kind === 'SET') continue;
    const [root] = rootsOf(h, t);
    if (!root) continue;
    const at = shift ? transformPoint3(shift, root.location) : root.location;
    // people go from place to place, and so does what the script has in several of them
    const roams =
      opts.set === undefined &&
      !opts.scenes?.length &&
      (t.kind === 'CHARACTER' || (t.kind === 'OBJECT' && goesAbout(doc, t.name)));
    const home = homeOf(doc, roams ? null : opts.set, { at, frame, scenes: opts.scenes });
    for (const w of home.warnings) warnings.add(w);
    out.names.set(t.id, home.set);
    if (!home.collection) continue;
    if (t.kind === 'COLLECTION') out.of.set(t.id, home.collection);
    // what only this one needs goes with it: the lamps of a swarm, the bodies of a crowd
    const mine = new Set<string>();
    const queue = h.family(root.id).map((o) => o.id);
    for (const id of queue) {
      if (mine.has(id)) continue;
      mine.add(id);
      for (const other of idsIn(h.doc.readRecord('objects', id), h.byId)) queue.push(other);
    }
    for (const id of mine) if (!out.of.has(id)) out.of.set(id, home.collection);
  }
  return out;
}

/** Remembers where a thing is from. */
function mark(
  doc: SceneDoc,
  asset: SceneDoc,
  h: Holdings,
  t: Thing,
  things: readonly Thing[],
  here: (id: string) => string,
  key: string,
  opts: PutOptions,
): void {
  const set = t.kind === 'SET' && readSet(asset, t.id);
  const root = set ? set.root : rootsOf(h, t)[0].id;
  const id = here(root);
  const o = doc.getObject(id);
  if (!o) return;
  const whole = t.kind !== 'SET' && t.kind !== 'COLLECTION';
  doc.updateObject(id, {
    custom_props: {
      ...o.custom_props,
      ...originProp({
        key,
        kind: t.kind,
        name: t.name,
        ...(opts.from?.project ? { project: opts.from.project } : {}),
        ...(opts.from?.item ? { item: opts.from.item } : {}),
        ...(opts.from?.item && opts.from.revision ? { revision: opts.from.revision } : {}),
        at: new Date().toISOString(),
        ...(whole ? { ids: idsOfThing(asset, h, t, things) } : {}),
      }),
    },
  });
}

/**
 * Every datablock a thing with one root consists of (what is stored once for all is left out). `beside`: the things
 * it came with; a lamp names whom it lights, and they are no part of it.
 */
export function idsOfThing(asset: SceneDoc, h: Holdings, t: Thing, beside: readonly Thing[] = [t]): string[] {
  const others = new Set(
    beside.flatMap((x) =>
      x.id === t.id ? [] : rootsOf(h, x).flatMap((o) => h.family(o.id).map((m) => m.id)),
    ),
  );
  const kinds = new Map<string, DatablockKind>();
  for (const k of BLOCK_KINDS)
    if (!SHARED_KINDS.includes(k) && k !== 'collections')
      for (const id of asset.map(k).keys()) kinds.set(id, k);
  const out = new Set(h.family(t.id).map((o) => o.id));
  // grows while it is walked
  for (const id of out)
    for (const other of idsIn(asset.readRecord(kinds.get(id)!, id), kinds))
      if (!others.has(other) || out.has(other)) out.add(other);
  return [...out];
}

/** Enters a set in the film, as `set.create` does with a new one; its name. */
function enterSet(doc: SceneDoc, id: string, t: Thing, opts: PutOptions, warnings: Set<string>): string {
  const record = readSet(doc, id);
  const isCollection = !!doc.getCollection(id);
  const others = doc.getFilm().sets.filter((x) => doc.getCollection(x));
  if (isCollection) doc.updateFilm({ sets: [...others, id] });
  const sky = record && skyOfSet(doc, record);
  const scene = opts.scenes?.[0];
  const world = opts.world ?? 'AUTO';
  if (world === 'SCENE' && !scene)
    throw new OperatorError("world 'SCENE' needs `scene`, the number of the script scene", 'INVALID_PARAMS');
  if (opts.scenes?.length && isCollection) {
    const scenes = { ...doc.getFilm().scenes };
    for (const n of opts.scenes) {
      const was = scenes[n] ?? defaultSceneInfo();
      scenes[n] =
        world === 'KEEP' || world === 'PROJECT'
          ? { ...was, set: id, world: ownWorld(doc, was) }
          : world === 'SCENE' && sky
            ? { ...was, set: id, world: { ...ownWorld(doc, was), ...sky } }
            : withSet(doc, was, id);
    }
    doc.updateFilm({ scenes });
  }
  // the first place of a project lights it; later ones are seen in the scenes that play in them
  if (sky && (world === 'PROJECT' || (world === 'AUTO' && !scene && !others.length))) doc.updateWorld(sky);
  if (!record && !isCollection) warnings.add(`'${t.name}' has lost its root and comes as single objects`);
  return record?.name ?? doc.getCollection(id)?.name ?? t.name;
}

/** Casts a character in the role it had, or in one named after it; the role's name. */
function castAs(
  doc: SceneDoc,
  asset: SceneDoc,
  t: Thing,
  actor: string,
  ref: string | null | undefined,
  warnings: Set<string>,
): string | null {
  if (ref === null) return null;
  const film = doc.getFilm();
  const had = asset.getFilm().cast.find((r) => r.actor === t.id);
  const name = (ref ?? had?.name ?? doc.getObject(actor)!.name.replace(/\.\d{3,}$/, '')).trim().toUpperCase();
  const i = film.cast.findIndex((r) => r.name.toUpperCase() === name);
  const now = film.cast[i]?.actor;
  if (now && now !== actor && doc.getObject(now)) {
    if (ref === undefined)
      warnings.add(
        `${film.cast[i].name} is played by '${doc.getObject(now)!.name}' already: film.role {name: '${film.cast[i].name}', actor} casts this one`,
      );
    else warnings.add(`'${doc.getObject(now)!.name}' no longer plays ${film.cast[i].name}`);
    if (ref === undefined) return null;
  }
  // a figure without a role that the script does not know either stays what it is
  if (i < 0 && !had && ref === undefined) return null;
  if (i < 0 && film.cast.length >= MAX_ROLES)
    throw new OperatorError(`A film has at most ${MAX_ROLES} roles`, 'INVALID_PARAMS');
  const was: FilmRole = i < 0 ? defaultRole(name) : film.cast[i];
  const role: FilmRole = {
    ...was,
    ...(had ? { voice: had.voice, color: i < 0 ? had.color : was.color, notes: was.notes || had.notes } : {}),
    actor,
  };
  doc.updateFilm({ cast: i < 0 ? [...film.cast, role] : film.cast.map((r, k) => (k === i ? role : r)) });
  return role.name;
}

/** Things that fall and roll need the world of rigid bodies they had. */
function physics(doc: SceneDoc, asset: SceneDoc): void {
  const world = asset.getScene().rigidbody_world;
  if (!asset.listObjects().some((o) => o.rigid_body) || doc.getScene().rigidbody_world.enabled) return;
  if (world.enabled)
    doc.updateScene({ rigidbody_world: { ...doc.getScene().rigidbody_world, enabled: true } });
}
