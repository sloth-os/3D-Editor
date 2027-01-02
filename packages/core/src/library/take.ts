import { moverOf } from '../armature/surfaces';
import { FILM_STANCE_PROP } from '../clips/act/posture';
import { FILM_FACE_PROP } from '../character/face-curves';
import { LOOK_POINT_PROP } from '../character/face-actions';
import { applyPose, isActor } from '../desk/characters';
import { DESK_PROPS } from '../desk/props';
import { collectRecordRefs, mapDriverRefs, mapRecordRefs, type RefHit } from '../desk/units/refs';
import { BLOCK_KINDS, fcurveKey, SceneDoc } from '../doc/scene-doc';
import {
  ROOT_COLLECTION_ID,
  type AnimTargetType,
  type DatablockKind,
  type DriverData,
  type FCurve,
  type FilmSettings,
  type ObjectData,
} from '../doc/types';
import { ownScenes, SCENES_PROP } from '../eval/shot-scene';
import { crowdOf } from '../fx/crowd/data';
import type { Mat4 } from '../math/types';
import { decompose4 } from '../math/mat4';
import { HIDDEN_PROP } from '../fx/hiding';
import { filmSetIds } from '../sets/space';
import { RIG_PROP } from '../sets/light/rig-write';
import { isOwnModel } from '../sets/own';
import { swapsShown, withSwaps } from '../sets/swap';
import { SET_PROPS_KEYS } from '../sets/write';
import { idFor, idsIn, withIds } from './ids';
import type { Thing } from './kinds';
import { originOf, LIBRARY_PROP } from './origin';
import { addBlock } from './records';
import { Holdings, kindOfObject, LOOK_ID } from './things';

/*
 * Takes things out of a project: a small project of its own with only these, what belongs to them and what they
 * need. Ids stay as they are, so that the same thing taken again later can be recognised.
 *
 * What an object names is one of three things. Its own data, surfaces, pictures and clips, and the objects its
 * modifiers, emitters, instances, lamps and crowds are made with come along. Empties and curves a constraint aims
 * at are helpers: they come along too. Everything else it only had to do with there (what it hung from, who held
 * it, whom it looked at, the water it floated on) stays behind.
 */

export interface TakenThing extends Thing {
  /** The objects of it that hang from nothing else that was taken. */
  roots: string[];
}

export interface Taken {
  doc: SceneDoc;
  things: TakenThing[];
  warnings: string[];
}

export interface TakeThingsOptions {
  /** With the acting, the ways and the looks it has in this project. */
  motion?: boolean;
}

const TARGET_OF: Readonly<Partial<Record<DatablockKind, AnimTargetType>>> = {
  objects: 'object',
  materials: 'material',
  lights: 'light',
  cameras: 'camera',
  meshes: 'mesh',
  curves: 'curve',
};

/** Curves of the place a thing has, and of when it is seen. */
const OWN_PLACE = /^(?:location|rotation_euler|scale|hide_render|hide_viewport|constraints\[)/;

const SEEN = /^hide_(?:render|viewport)$/;

const isRecord = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);

class Taking {
  /** Datablocks that come along, by kind. */
  readonly blocks = new Map<DatablockKind, Set<string>>(BLOCK_KINDS.map((k) => [k, new Set<string>()]));
  /** What belongs to the things themselves; the other objects are only needed by them. */
  readonly own = new Set<string>();
  /** Single things begin anew: their own way and hour stay behind, unless they come with their movement. */
  readonly fresh = new Set<string>();
  readonly warnings = new Set<string>();
  /** Whom each thing looked at or moved with, of those that stay behind. */
  readonly missed = new Map<string, Set<string>>();
  /** The kind every id of the document has. */
  readonly kinds = new Map<string, DatablockKind>();
  private readonly waiting: string[] = [];

  constructor(
    readonly doc: SceneDoc,
    readonly h: Holdings,
    readonly motion: boolean,
  ) {
    for (const k of BLOCK_KINDS) for (const id of doc.map(k).keys()) this.kinds.set(id, k);
  }

  has(id: string): boolean {
    const k = this.kinds.get(id);
    return !!k && this.blocks.get(k)!.has(id);
  }

  name(id: string): string {
    const k = this.kinds.get(id);
    return k ? String(this.doc.map(k).get(id)?.get('name') ?? id) : id;
  }

  object(id: string, own = false): void {
    if (!this.h.byId.has(id)) return;
    if (own) this.own.add(id);
    const set = this.blocks.get('objects')!;
    if (set.has(id)) return;
    set.add(id);
    this.waiting.push(id);
  }

  collection(id: string): void {
    if (id !== ROOT_COLLECTION_ID && this.doc.getCollection(id)) this.blocks.get('collections')!.add(id);
  }

  /** A datablock that is no object, with what it names itself. */
  block(kind: DatablockKind, id: string): void {
    const set = this.blocks.get(kind);
    if (!set || set.has(id) || !this.doc.map(kind).has(id)) return;
    set.add(id);
    const record = this.doc.readRecord(kind, id)!;
    for (const r of collectRecordRefs(kind, record))
      if (r.kind === 'objects') this.aside(r.id, r.site === 'bevel_object');
      else this.block(r.kind, r.id);
  }

  /** An object that is named by something taken: it comes along when it is `needed`, or only a helper. */
  private aside(id: string, needed: boolean): void {
    const o = this.h.byId.get(id);
    if (o && !this.has(id) && (needed ? !this.somebody(o) : this.helper(o))) this.object(id);
  }

  /** People, places and what belongs to them do not come along because something named them. */
  private somebody(o: ObjectData): boolean {
    return (
      isActor(this.doc, o.id) ||
      typeof o.custom_props[DESK_PROPS.actor] === 'string' ||
      typeof o.custom_props[SET_PROPS_KEYS.info] === 'string'
    );
  }

  private helper(o: ObjectData): boolean {
    const p = o.custom_props;
    return (
      (o.type === 'EMPTY' || o.type === 'CURVE') &&
      !o.parent &&
      !this.somebody(o) &&
      kindOfObject(this.doc, o) === 'OBJECT' &&
      (this.motion || typeof p[LOOK_POINT_PROP] !== 'string') &&
      typeof p[SET_PROPS_KEYS.key] !== 'string' &&
      typeof p[RIG_PROP] !== 'string'
    );
  }

  /** Follows what was taken to all it needs. */
  follow(): void {
    for (let id = this.waiting.pop(); id; id = this.waiting.pop()) {
      const record = this.doc.readRecord('objects', id)!;
      for (const r of collectRecordRefs('objects', record)) this.reference(id, r);
      const o = this.h.byId.get(id)!;
      const more = [
        ...(o.effect ? [o.effect.light, ...o.effect.pieces] : []),
        ...(Array.isArray(o.swarm?.lights) ? (o.swarm.lights as string[]) : []),
        ...(crowdOf(o)?.bodies ?? []),
      ];
      for (const m of more) if (m) this.object(m, this.own.has(id));
      // materials, pictures and clips that stand in texts (the palette of a set)
      for (const other of idsIn(record.custom_props, this.kinds)) {
        const kind = this.kinds.get(other)!;
        if (kind !== 'objects' && kind !== 'collections' && kind !== 'actions') this.block(kind, other);
        // the film's own models that a set shows, or is to show
        else if (kind === 'objects' && isOwnModel(this.h.byId.get(other))) this.object(other);
      }
    }
  }

  private reference(from: string, r: RefHit): void {
    switch (r.site) {
      case 'data':
      case 'material':
        return this.block(r.kind, r.id);
      case 'nla_action':
        if (this.motion || !this.acts(from)) this.block('actions', r.id);
        return;
      case 'modifier':
      case 'particle_object':
      case 'particle_weight':
        return this.aside(r.id, true);
      case 'instance_collection':
      case 'particle_collection':
        for (const c of this.h.collections(r.id)) this.collection(c);
        for (const o of this.h.content(r.id)) this.object(o.id);
        return;
      case 'constraint':
      case 'constraint_param':
        // (the path of a way that stays behind)
        if (
          this.fresh.has(from) &&
          this.h.byId.get(from)!.constraints.some((c) => c.target === r.id && CARRIES.has(c.type))
        )
          return;
        return this.aside(r.id, false);
      case 'bone_constraint':
      case 'bone_constraint_param':
        return this.aside(r.id, false);
      case 'pin':
        // (a contact does not bring along what is touched)
        return;
      default:
    }
  }

  /** Whether an object is a person or a part of one: their movement is their acting. */
  acts(id: string): boolean {
    const o = this.h.byId.get(id);
    const actor = o?.custom_props[DESK_PROPS.actor];
    return !!o && (isActor(this.doc, id) || (typeof actor === 'string' && isActor(this.doc, actor)));
  }
}

/** What a set does not take along: who acts in it, and what is of single scenes. */
function belongsToSet(t: Taking, o: ObjectData, left: Set<string>): boolean {
  if (
    t.acts(o.id) ||
    o.custom_props[LOOK_POINT_PROP] !== undefined ||
    o.custom_props[DESK_PROPS.shot] !== undefined
  )
    return false;
  for (
    let up: ObjectData | undefined = o, n = 0;
    up && n < 64;
    up = up.parent ? t.h.byId.get(up.parent) : undefined, n++
  )
    if (ownScenes(up)) {
      left.add(up.id);
      return false;
    }
  return true;
}

function seed(t: Taking, thing: Thing): void {
  const { doc, h } = t;
  switch (thing.kind) {
    case 'SET': {
      if (!doc.getCollection(thing.id)) return h.family(thing.id).forEach((o) => t.object(o.id, true));
      const left = new Set<string>();
      for (const c of h.collections(thing.id)) t.collection(c);
      for (const o of h.content(thing.id)) if (belongsToSet(t, o, left)) t.object(o.id, true);
      for (const r of swapsShown(doc, thing.id)) if (r.own) t.object(r.own);
      for (const id of left)
        t.warnings.add(
          `'${t.name(id)}' is seen in scene ${ownScenes(h.byId.get(id)!)!.join(', ')} alone and stays behind; take it by its name to have it too`,
        );
      return;
    }
    case 'COLLECTION':
      for (const c of h.collections(thing.id)) t.collection(c);
      // a set hung from an object of it, a part in another collection: all that hangs from it
      for (const o of h.content(thing.id)) for (const f of h.family(o.id)) t.object(f.id, true);
      return;
    case 'MATERIAL':
      return t.block('materials', thing.id);
    case 'CLIP':
      return t.block('actions', thing.id);
    case 'SOUND':
      return t.block('sounds', thing.id);
    case 'LOOK':
      for (const id of idsIn(doc.getFilm().look, t.kinds)) t.block(t.kinds.get(id)!, id);
      return;
    default:
      for (const o of h.family(thing.id)) t.object(o.id, true);
  }
}

/** The objects a thing consists of in its project. */
function belongings(h: Holdings, thing: Thing): ObjectData[] {
  if (!thing.objects) return [];
  if (thing.kind === 'COLLECTION') return h.content(thing.id).flatMap((o) => h.family(o.id));
  return thing.kind === 'SET' && h.doc.getCollection(thing.id) ? h.content(thing.id) : h.family(thing.id);
}

/** A small project with these things of `doc` alone. */
export function takeThings(doc: SceneDoc, things: readonly Thing[], opts: TakeThingsOptions = {}): Taken {
  const h = new Holdings(doc);
  const t = new Taking(doc, h, !!opts.motion);
  if (!opts.motion)
    for (const thing of things)
      if (thing.kind !== 'SET' && thing.kind !== 'COLLECTION' && thing.objects) t.fresh.add(thing.id);
  for (const thing of things) seed(t, thing);
  t.follow();

  const objects = t.blocks.get('objects')!;
  // the mark somebody looks at goes along with a boat or a cart; it is nothing without their looking
  for (const id of [...objects]) {
    const whose = h.byId.get(id)?.custom_props[LOOK_POINT_PROP];
    if (typeof whose === 'string' && !(t.motion && objects.has(whose))) objects.delete(id);
  }
  const rootIds = new Set<string>();
  const came = new Map(
    things.map((thing) => {
      // somebody who stands in a place, or is of a scene of its own, stays behind
      const all = new Map(belongings(h, thing).map((o) => [o.id, o]));
      const mine = [...all.values()].filter((o) => objects.has(o.id));
      const roots = mine.filter((o) => !(o.parent && objects.has(o.parent))).map((o) => o.id);
      roots.forEach((id) => rootIds.add(id));
      return [thing, { objects: mine.length, roots }];
    }),
  );
  const { fresh } = t;
  const back = idsOfOrigin(t);
  const idOf = (id: string): string => back.get(id) ?? id;

  const out = SceneDoc.create({ empty: true, name: things.length === 1 ? things[0].name : 'Things' });
  const { fps, frame_start, frame_end } = doc.getScene();
  out.transact(() => {
    out.updateScene({ fps, frame_start, frame_end });
    // names first come, first served: what the things are called before what they need
    for (const kind of BLOCK_KINDS) {
      const ids = [...t.blocks.get(kind)!];
      for (const id of ids) {
        const record = doc.readRecord(kind, id)!;
        const mapped = kind === 'objects' ? objectOf(t, id, record, fresh, rootIds) : cut(t, kind, record);
        addBlock(out, kind, idOf(id), withIds(mapped, back));
      }
    }
    for (const kind of BLOCK_KINDS) {
      const type = TARGET_OF[kind];
      if (type) for (const id of t.blocks.get(kind)!) curvesOf(t, out, type, id, fresh, back);
    }
    film(t, out, things, idOf);
    if (!opts.motion) for (const id of objects) if (isActor(doc, id)) rest(out, idOf(id));
  });

  for (const [who, others] of t.missed) {
    const names = [...others].map((id) => `'${t.name(id)}'`);
    t.warnings.add(
      `The movement of '${t.name(who)}' has to do with ${names.join(', ')}: without ${names.length > 1 ? 'them' : 'it'} its looks and holds there are lost (take both to keep them)`,
    );
  }
  return {
    doc: out,
    things: things.map((thing) => ({
      ...thing,
      id: idOf(thing.id),
      objects: came.get(thing)!.objects,
      roots: came.get(thing)!.roots.map(idOf),
    })),
    warnings: [...t.warnings],
  };
}

/**
 * What was brought in from a library before has the ids it had there again. Of two copies of one thing only the
 * first can have them.
 */
function idsOfOrigin(t: Taking): Map<string, string> {
  const back = new Map<string, string>();
  const given = new Set<string>();
  for (const id of t.blocks.get('objects')!) {
    const from = originOf(t.h.byId.get(id)!);
    if (!from?.ids) continue;
    const pairs = from.ids.map((was) => [idFor(from.key, was), was] as const).filter(([now]) => t.has(now));
    if (pairs.some(([, was]) => given.has(was) || t.has(was))) continue;
    for (const [now, was] of pairs) {
      back.set(now, was);
      given.add(was);
    }
  }
  return back;
}

/** Somebody who comes without their acting stands there as they were made. */
function rest(out: SceneDoc, id: string): void {
  try {
    applyPose(out, id, 'stand');
  } catch {
    // a body that knows no such pose keeps the one it has
  }
}

/** A record without what it names and does not come along. */
function cut(t: Taking, kind: DatablockKind, record: Record<string, unknown>): Record<string, unknown> {
  const out = mapRecordRefs(kind, record, (_k, id) => (t.has(id) ? id : null));
  // a recording is a take of a line of its own script: in another film that place is somebody else's line
  if (kind === 'sounds') delete out.take;
  if (kind === 'lights' && Array.isArray(out.only)) {
    const only = (out.only as string[]).filter((id) => t.has(id));
    // a lamp for one figure alone, without that figure, lights whatever stands there
    if (only.length) out.only = only;
    else delete out.only;
  }
  return out;
}

/** A thing as it comes: without what it had to do with there, and, when it is to begin anew, without its acting. */
function objectOf(
  t: Taking,
  id: string,
  record: Record<string, unknown>,
  fresh: ReadonlySet<string>,
  roots: ReadonlySet<string>,
): Record<string, unknown> {
  const o = t.h.byId.get(id)!;
  const acts = !t.motion && t.acts(id);
  const lost = o.parent && !t.has(o.parent) ? o.parent : null;
  const out = cut(t, 'objects', record);
  const props = { ...(isRecord(out.custom_props) ? out.custom_props : {}) };
  delete props[LIBRARY_PROP];
  delete props[SCENES_PROP];
  if (acts) {
    delete props[FILM_FACE_PROP];
    delete props[FILM_STANCE_PROP];
    delete props[DESK_PROPS.inWater];
  }
  rigProp(t, props);
  if (typeof props[SET_PROPS_KEYS.info] === 'string')
    props[SET_PROPS_KEYS.info] = withSwaps(
      String(props[SET_PROPS_KEYS.info]),
      swapsShown(t.doc, o.collection),
    );
  out.custom_props = props;

  if (lost) {
    const at = decompose4(t.doc.worldMatrix(id) as Mat4);
    out.location = at.location;
    out.rotation_euler = at.rotation;
    out.scale = at.scale;
    if (t.own.has(id) && !fresh.has(id) && t.motion && moves(t.doc, id))
      t.warnings.add(`'${o.name}' hung from '${t.name(lost)}': its movement is now measured from the scene`);
  }
  // the hold of somebody's hand, a look, a place aboard: whatever an actor or a single thing had with others
  if ((fresh.has(id) || acts) && Array.isArray(o.constraints) && o.constraints.length)
    out.constraints = ownConstraints(t, out.constraints, id, acts);
  if (acts && isRecord(out.pose) && isRecord(out.pose.bones)) {
    const bones: Record<string, unknown> = {};
    for (const [name, b] of Object.entries(out.pose.bones))
      bones[name] = isRecord(b) ? { ...b, constraints: ownConstraints(t, b.constraints, id, true) } : b;
    // (corrections lie on its acting, which stays behind)
    const { pins, fixes: _fixes, ...pose } = out.pose;
    // held to a place of the world or to what stays behind, they would be drawn back to it
    const own = Array.isArray(pins) ? pins.filter((p) => isRecord(p) && p.object === id) : [];
    out.pose = { ...pose, bones, ...(own.length ? { pins: own } : {}) };
  }
  if (t.motion) lostTies(t, o);
  if (acts || fresh.has(id)) delete out.nla_tracks;
  // (what corrections did to its surface goes with them)
  const mover = o.type === 'MESH' ? moverOf(o) : null;
  if (mover && ((!t.motion && t.acts(mover)) || !t.has(mover))) delete out.surfaces;
  if (fresh.has(id)) {
    out.hide_render = false;
    out.hide_viewport = false;
  }

  // lists of objects in modifiers (the hulls in a water, the ground under it), and what floats
  if (Array.isArray(out.modifiers))
    out.modifiers = out.modifiers.map((m) =>
      isRecord(m) && isRecord(m.params) ? { ...m, params: onlyTaken(t, id, m.params) } : m,
    );
  if (isRecord(out.float) && !t.has(String(out.float.water))) {
    out.float = null;
    if (roots.has(id))
      t.warnings.add(`'${o.name}' floated on '${t.name(o.float!.water)}': let it float again with fx.float`);
  }
  if (isRecord(out.effect) && isRecord(out.effect.options)) {
    const options = Object.fromEntries(
      Object.entries(out.effect.options).map(([k, v]) => [
        k,
        typeof v === 'string' && t.kinds.get(v) === 'objects' && !t.has(v) ? null : v,
      ]),
    );
    out.effect = { ...out.effect, options };
  }
  return out;
}

/** Notes whom somebody who comes with their acting looked at, or moved with, and who stays behind. */
function lostTies(t: Taking, o: ObjectData): void {
  const ties = [o.constraints, ...Object.values(o.pose?.bones ?? {}).map((b) => b.constraints)];
  for (const c of ties.flatMap((l) => l ?? [])) {
    if (!c.target || t.has(c.target) || !t.h.byId.has(c.target)) continue;
    // a mark that only says where somebody looked names what it hangs on
    const mark = t.h.byId.get(c.target)!;
    const on = mark.custom_props[LOOK_POINT_PROP] !== undefined ? mark.parent : c.target;
    const top = on && t.h.top(on);
    if (!top || t.has(top)) continue;
    const who = t.h.top(o.id);
    t.missed.set(who, (t.missed.get(who) ?? new Set()).add(top));
  }
}

/** Whether keys move an object itself. */
const moves = (doc: SceneDoc, id: string): boolean =>
  doc
    .listFCurves(id)
    .some((c) => c.target_type === 'object' && /^(?:location|rotation_euler|scale)$/.test(c.path));

/** Constraints that take an object somewhere: its way, or who holds it. */
const CARRIES: ReadonlySet<string> = new Set(['CHILD_OF', 'FOLLOW_PATH', 'CLAMP_TO']);

/** The constraints a thing has with itself or its helpers: an actor's twist of the wrist, a lamp's aim. */
function ownConstraints(t: Taking, list: unknown, id: string, acts: boolean): unknown[] {
  if (!Array.isArray(list)) return [];
  return list.filter((c) => {
    if (!isRecord(c)) return false;
    const target = typeof c.target === 'string' ? c.target : '';
    if (!target) return !acts || c.type !== 'CHILD_OF';
    return target === id || (!acts && t.has(target) && !CARRIES.has(String(c.type)));
  });
}

/** Lists of ids, and of records with one (what the ends of a rope are tied to), without those that stay behind. */
function onlyTaken(t: Taking, id: string, params: Record<string, unknown>): Record<string, unknown> {
  const behind = (x: unknown): x is string => typeof x === 'string' && t.kinds.has(x) && !t.has(x);
  const tied = new Set<string>();
  let out = params;
  for (const [k, v] of Object.entries(params)) {
    if (!Array.isArray(v)) continue;
    const kept = v.filter((x) => {
      const lost = isRecord(x) ? Object.values(x).find(behind) : undefined;
      if (lost) tied.add(lost);
      return !lost && !behind(x);
    });
    if (kept.length < v.length) out = { ...out, [k]: kept };
  }
  if (tied.size) {
    const names = [...tied].map((x) => `'${t.name(x)}'`).join(', ');
    t.warnings.add(
      `'${t.name(id)}' was tied to ${names}: it is held where it hangs now (take both to keep it tied)`,
    );
  }
  return out;
}

/** A rig without its figures burns everywhere, and for whoever stands there. */
function rigProp(t: Taking, props: Record<string, unknown>): void {
  if (typeof props[RIG_PROP] !== 'string') return;
  try {
    const info = JSON.parse(props[RIG_PROP]) as { subjects?: string[]; camera?: string | null };
    props[RIG_PROP] = JSON.stringify({
      ...info,
      subjects: (info.subjects ?? []).filter((id) => t.has(id)),
      scenes: [],
      shots: [],
      camera: info.camera && t.has(info.camera) ? info.camera : null,
    });
  } catch {
    delete props[RIG_PROP];
  }
}

/** Copies the curves and drivers of a datablock that come along with it. */
function curvesOf(
  t: Taking,
  out: SceneDoc,
  type: AnimTargetType,
  id: string,
  fresh: ReadonlySet<string>,
  back: ReadonlyMap<string, string>,
): void {
  const owner = type === 'object' ? id : null;
  if (!t.motion && (owner ? t.acts(id) : t.h.objects.some((o) => o.data === id && t.acts(o.id)))) {
    drivers(t, out, type, id, back);
    return;
  }
  // what breaks or burns away is seen until then: that belongs to the effect it has
  const replaced = owner && t.h.byId.get(id)?.custom_props[HIDDEN_PROP] !== undefined;
  for (const c of t.doc.listFCurves(id)) {
    if (c.target_type !== type) continue;
    if (owner && fresh.has(id) && OWN_PLACE.test(c.path) && !(replaced && SEEN.test(c.path))) continue;
    out.setFCurve(withIds(c, back) as FCurve);
  }
  drivers(t, out, type, id, back);
}

function drivers(
  t: Taking,
  out: SceneDoc,
  type: AnimTargetType,
  id: string,
  back: ReadonlyMap<string, string>,
): void {
  for (const d of t.doc.listDrivers(id)) {
    if (d.target_type !== type) continue;
    const mapped = mapDriverRefs(d as unknown as Record<string, unknown>, (_k, x) => (t.has(x) ? x : null));
    if (mapped) out.setDriver(withIds(mapped, back) as unknown as DriverData);
    else t.warnings.add(`${fcurveKey(d)} was driven by something that stays behind`);
  }
}

/** What the film knew of the things: a character's role, that a collection is a set, the look. */
function film(t: Taking, out: SceneDoc, things: readonly Thing[], idOf: (id: string) => string): void {
  const src = t.doc.getFilm();
  const patch: Partial<FilmSettings> = {};
  const cast = src.cast
    .filter((r) => r.actor && t.has(r.actor))
    .map((r) => ({ ...r, actor: idOf(r.actor!) }));
  if (cast.length) patch.cast = cast;
  const sets = filmSetIds(t.doc).filter((id) => t.has(id));
  for (const s of things) if (s.kind === 'SET' && t.has(s.id) && !sets.includes(s.id)) sets.push(s.id);
  if (sets.length) patch.sets = sets.map(idOf);
  if (things.some((x) => x.kind === 'LOOK' && x.id === LOOK_ID)) patch.look = src.look;
  if (Object.keys(patch).length) out.updateFilm(patch);
}
