import { isActor } from '../desk/characters';
import { DESK_PROPS } from '../desk/props';
import { defaultLook } from '../doc/film-defaults';
import type { SceneDoc } from '../doc/scene-doc';
import { ROOT_COLLECTION_ID, type ObjectData } from '../doc/types';
import { LOOK_POINT_PROP } from '../character/face-actions';
import { effectPreset } from '../fx/effects';
import { CLOTH_PART_PROP } from '../fx/cloth/operators';
import { crowdBodyOf, crowdOf } from '../fx/crowd/data';
import { hasEmitters } from '../fx/evaluate';
import { DUST_PROP } from '../fx/shatter/operators';
import { LOOK_PRESETS } from '../look/presets';
import { OperatorError } from '../operators/context';
import { suggestNames } from '../operators/params-check';
import { filmSetIds } from '../sets/space';
import { listRigs, RIG_PROP } from '../sets/light/rig-write';
import { SET_KINDS } from '../sets/plan';
import { isOwnModel } from '../sets/own';
import { listSets, readSet, SET_PROPS_KEYS } from '../sets/write';
import { THING_KINDS, type Thing, type ThingKind } from './kinds';

/*
 * What a project offers to others: the things somebody would name. Not every object is one: the parts of a
 * character, the pieces of a set, the lamps of a rig, the points people look at and the cameras of shots are
 * found by their names, but not listed.
 */

/** The id the look of the film goes by. */
export const LOOK_ID = 'look';

const words = (id: string): string => id.toLowerCase().replace(/_/g, ' ');

/** The objects of a document by what they hang from and by collection, read once. */
export class Holdings {
  readonly objects: readonly ObjectData[];
  readonly byId: ReadonlyMap<string, ObjectData>;
  private readonly under = new Map<string, ObjectData[]>();
  private readonly inside = new Map<string, ObjectData[]>();
  private readonly below = new Map<string, string[]>();
  /** The pieces of what breaks by the dust they throw up, which lies beside them. */
  private readonly dustOf: ReadonlyMap<string, string>;
  /** Collections of the film's sets, and those below them. */
  readonly ofSets = new Set<string>();
  readonly sets: ReadonlySet<string>;

  constructor(readonly doc: SceneDoc) {
    this.objects = doc.listObjects();
    this.byId = new Map(this.objects.map((o) => [o.id, o]));
    this.dustOf = new Map(
      this.objects.flatMap((o) => {
        const dust = o.custom_props[DUST_PROP];
        return typeof dust === 'string' ? [[dust, o.id] as const] : [];
      }),
    );
    const add = <T>(m: Map<string, T[]>, k: string, v: T) => {
      const l = m.get(k);
      if (l) l.push(v);
      else m.set(k, [v]);
    };
    for (const o of this.objects) {
      const holder = this.holder(o);
      if (holder) add(this.under, holder, o);
      add(this.inside, o.collection, o);
    }
    for (const c of doc.listCollections()) if (c.parent) add(this.below, c.parent, c.id);
    this.sets = new Set([
      ...listSets(doc).map((s) => s.collection),
      ...filmSetIds(doc).filter((id) => id !== ROOT_COLLECTION_ID && doc.getCollection(id)),
    ]);
    this.sets.forEach((id) => {
      if (id !== ROOT_COLLECTION_ID) for (const c of this.collections(id)) this.ofSets.add(c);
    });
  }

  /** What an object hangs from, or is a part of without hanging from it: the pole of a flag. */
  holder(o: ObjectData): string | null {
    if (o.parent && this.byId.has(o.parent)) return o.parent;
    const whole = o.custom_props[CLOTH_PART_PROP] ?? this.dustOf.get(o.id);
    return typeof whole === 'string' && whole !== o.id && this.byId.has(whole) ? whole : null;
  }

  children(id: string): readonly ObjectData[] {
    return this.under.get(id) ?? [];
  }

  /** An object and all that hangs from it. */
  family(id: string): ObjectData[] {
    const root = this.byId.get(id);
    if (!root) return [];
    const out = [root];
    const seen = new Set([id]);
    // grows while it is walked
    for (const o of out)
      for (const c of this.children(o.id))
        if (!seen.has(c.id)) {
          seen.add(c.id);
          out.push(c);
        }
    return out;
  }

  /** The whole an object is a part of. */
  top(id: string): string {
    const seen = new Set<string>();
    for (let o = this.byId.get(id); o && !seen.has(o.id);) {
      seen.add(o.id);
      const up = this.holder(o);
      if (!up) break;
      o = this.byId.get((id = up));
    }
    return id;
  }

  /** A collection and those below it. */
  collections(id: string): string[] {
    const out = [id];
    const seen = new Set(out);
    for (const c of out)
      for (const b of this.below.get(c) ?? [])
        if (!seen.has(b)) {
          seen.add(b);
          out.push(b);
        }
    return out;
  }

  /** Everything that lies in a collection or below it. */
  content(collection: string): ObjectData[] {
    return this.collections(collection).flatMap((c) => this.inside.get(c) ?? []);
  }
}

/** Whether an object is only there for others: a mark of the acting, a body of a crowd, a model the sets show, a camera, a string of the desk. */
const isHelper = (o: ObjectData): boolean =>
  typeof o.custom_props[LOOK_POINT_PROP] === 'string' ||
  !!crowdBodyOf(o) ||
  isOwnModel(o) ||
  o.type === 'CAMERA' ||
  o.custom_props[DESK_PROPS.role] === 'string';

const hasWater = (o: ObjectData): boolean => o.modifiers.some((m) => m.type === 'OCEAN');

/** Whether an object is an effect by itself: particles, a swarm, a crowd, a water, a wind. */
const isEffect = (o: ObjectData): boolean =>
  !!o.effect || !!o.swarm || !!crowdOf(o) || !!o.force_field || (o.type === 'EMPTY' && hasEmitters([o]));

export function kindOfObject(doc: SceneDoc, o: ObjectData): ThingKind {
  if (isActor(doc, o.id)) return 'CHARACTER';
  if (typeof o.custom_props[SET_PROPS_KEYS.info] === 'string') return 'SET';
  if (typeof o.custom_props[RIG_PROP] === 'string' || o.type === 'LIGHT') return 'LIGHT';
  return isEffect(o) || hasWater(o) ? 'EFFECT' : 'OBJECT';
}

function aboutObject(doc: SceneDoc, o: ObjectData, kind: ThingKind, h: Holdings): string {
  if (kind === 'CHARACTER') {
    const p = o.custom_props;
    const role = doc.getFilm().cast.find((r) => r.actor === o.id);
    const height = Number(p[DESK_PROPS.heightM]);
    return [
      words(String(p[DESK_PROPS.kind] ?? 'figure')),
      ...(height > 0 ? [`${Math.round(height * 100) / 100} m`] : []),
      ...(role ? [`role ${role.name}`] : []),
    ].join(', ');
  }
  if (kind === 'LIGHT') {
    const lamps = h.family(o.id).filter((x) => x.type === 'LIGHT').length;
    const light = o.data && o.type === 'LIGHT' ? doc.getLight(o.data) : null;
    return light
      ? `${words(light.type)} lamp, ${Math.round(light.energy * 100) / 100} W`
      : `rig of ${lamps} lamps`;
  }
  if (o.effect) return effectPreset(o.effect)?.label.toLowerCase() ?? words(o.effect.preset);
  if (o.swarm) return `swarm of ${Number(o.swarm.count) || 0} lights`;
  const crowd = crowdOf(o);
  if (crowd) return `crowd of ${crowd.count}`;
  if (hasWater(o)) return 'moving water';
  if (o.force_field) return `${words(o.force_field.type)} field`;
  const n = h.family(o.id).length - 1;
  return `${words(o.type)}${n ? ` with ${n} parts` : ''}`;
}

function objectThing(doc: SceneDoc, o: ObjectData, h: Holdings): Thing {
  const kind = kindOfObject(doc, o);
  if (kind === 'SET') return setThing(doc, o.collection === ROOT_COLLECTION_ID ? o.id : o.collection, h);
  return {
    kind,
    id: o.id,
    name: o.name,
    about: aboutObject(doc, o, kind, h),
    objects: h.family(o.id).length,
  };
}

function setThing(doc: SceneDoc, id: string, h: Holdings): Thing {
  const s = readSet(doc, id);
  const kind = s && SET_KINDS[s.info.kind];
  return {
    kind: 'SET',
    id,
    name: s?.name ?? doc.getCollection(id)?.name ?? doc.getObject(id)?.name ?? id,
    about: s
      ? `${kind ? kind.name.toLowerCase() : words(s.info.kind)}, ${words(s.info.variant)}`
      : 'place made by hand',
    objects: doc.getCollection(id) ? h.content(id).length : h.family(id).length,
  };
}

const seconds = (s: number): string => `${Math.round(s * 10) / 10} s`;

/** Everything a project offers, by kind and name. */
export function listThings(doc: SceneDoc, h = new Holdings(doc)): Thing[] {
  const out: Thing[] = [];
  for (const id of h.sets) out.push(setThing(doc, id, h));
  const rigged = new Set(listRigs(doc).flatMap((r) => r.lamps.map((l) => l.id)));
  const effects = new Set(h.objects.flatMap((o) => (o.effect ? [o.effect.light, ...o.effect.pieces] : [])));
  const isMade = (o: ObjectData): boolean =>
    rigged.has(o.id) || effects.has(o.id) || isHelper(o) || typeof o.custom_props[RIG_PROP] === 'string';
  for (const o of h.objects) {
    const kind = kindOfObject(doc, o);
    if (kind === 'SET' || rigged.has(o.id) || effects.has(o.id) || isHelper(o)) continue;
    const up = h.holder(o);
    // people are found wherever they stand; the rest where nothing holds it
    if (kind !== 'CHARACTER' && (up || h.ofSets.has(o.collection))) continue;
    out.push(objectThing(doc, o, h));
  }
  for (const c of doc.listCollections()) {
    if (c.id === ROOT_COLLECTION_ID || h.ofSets.has(c.id)) continue;
    // (a drawer for the rigs of a film, or for what crowds and effects are made with, is no thing)
    const content = h.content(c.id).filter((o) => !isMade(o));
    const n = content.length;
    if (n)
      out.push({
        kind: 'COLLECTION',
        id: c.id,
        name: c.name,
        about: `${n} object${n > 1 ? 's' : ''}`,
        objects: h.content(c.id).length,
      });
  }
  for (const m of doc.listMaterials()) {
    const maps = Object.values(m.textures ?? {}).filter((t) => t?.image).length;
    out.push({
      kind: 'MATERIAL',
      id: m.id,
      name: m.name,
      about: maps ? `surface with ${maps} picture${maps > 1 ? 's' : ''}` : 'surface',
      objects: 0,
    });
  }
  const { fps } = doc.getScene();
  for (const a of doc.listActions())
    out.push({
      kind: 'CLIP',
      id: a.id,
      name: a.name,
      about: `${a.rig ? `${a.rig} movement` : 'movement'}, ${seconds((a.frame_end - a.frame_start) / (fps || 24))}`,
      objects: 0,
    });
  for (const s of doc.listSounds())
    out.push({
      kind: 'SOUND',
      id: s.id,
      name: s.name,
      about: `${s.speech ? 'spoken line' : s.source === 'RECIPE' ? 'generated sound' : 'recording'}, ${seconds(s.duration)}`,
      objects: 0,
    });
  const look = lookThing(doc);
  if (look) out.push(look);
  const order = new Map(THING_KINDS.map((k, i) => [k, i]));
  return out.sort((a, b) => order.get(a.kind)! - order.get(b.kind)! || a.name.localeCompare(b.name));
}

/** The look of the film, when it has one of its own. */
function lookThing(doc: SceneDoc): Thing | null {
  const { look } = doc.getFilm();
  const plain = defaultLook();
  const keys = new Set([...Object.keys(look), ...Object.keys(plain)]) as Set<keyof typeof look>;
  if ([...keys].every((k) => JSON.stringify(look[k]) === JSON.stringify(plain[k]))) return null;
  return {
    kind: 'LOOK',
    id: LOOK_ID,
    name: LOOK_PRESETS.find((p) => p.id === look.preset)?.label ?? 'Look',
    about: 'look of the film picture',
    objects: 0,
  };
}

/**
 * The things an object belongs to, the one somebody most likely means first: the whole figure for a part of it, a rig
 * for its lamp, an effect for its light, the object everything hangs from, and the place it lies in; for what was
 * made with a place, the place first.
 */
export function thingsAround(doc: SceneDoc, id: string, h = new Holdings(doc)): Thing[] {
  const o = h.byId.get(id);
  if (!o) return [];
  const out: Thing[] = [];
  const add = (t: Thing) => {
    if (!out.some((x) => x.id === t.id)) out.push(t);
  };
  const actor = o.custom_props[DESK_PROPS.actor];
  let top = o;
  let person = typeof actor === 'string' && isActor(doc, actor) ? (h.byId.get(actor) ?? null) : null;
  for (const seen = new Set([o.id]); ;) {
    if (!person && isActor(doc, top.id)) person = top;
    const holder = h.holder(top);
    const up = holder ? h.byId.get(holder) : undefined;
    if (!up || seen.has(up.id) || kindOfObject(doc, up) === 'SET') break;
    seen.add(up.id);
    top = up;
  }
  const effect = h.objects.find((e) => e.effect && [e.effect.light, ...e.effect.pieces].includes(o.id));
  const set = [...h.sets].find((s) => s !== ROOT_COLLECTION_ID && h.collections(s).includes(o.collection));
  if (person) add(objectThing(doc, person, h));
  else if (effect) add(objectThing(doc, effect, h));
  else if (kindOfObject(doc, o) !== 'SET') {
    const made = typeof top.custom_props[SET_PROPS_KEYS.key] === 'string';
    if (made && set) add(setThing(doc, set, h));
    if (!isHelper(top)) add(objectThing(doc, top, h));
  } else add(objectThing(doc, o, h));
  if (set) add(setThing(doc, set, h));
  return out;
}

const NAMED = /^([A-Z]+):\s*(.+)$/;

/**
 * The thing `ref` names: an id, a name, or KIND:name. What the list leaves out (a piece of a set, a part of
 * something) is found by its name too.
 */
export function findThing(
  doc: SceneDoc,
  ref: string,
  h = new Holdings(doc),
  all = listThings(doc, h),
): Thing {
  const text = ref.trim();
  const m = NAMED.exec(text);
  const kind = m && (THING_KINDS as readonly string[]).includes(m[1]) ? (m[1] as ThingKind) : null;
  const name = kind ? m![2] : text;
  const mine = kind ? all.filter((t) => t.kind === kind) : all;
  const byId = mine.find((t) => t.id === name);
  if (byId) return byId;
  const lower = name.toLowerCase();
  let found = mine.filter((t) => t.name === name);
  if (!found.length) found = mine.filter((t) => t.name.toLowerCase() === lower);
  if (!found.length) {
    const o = h.byId.get(name) ?? h.objects.find((x) => x.name === name) ?? null;
    const t = o && objectThing(doc, o, h);
    if (t && (!kind || t.kind === kind)) return t;
  }
  // a thing and its surface, or the clip and the sound made for it, go by one name: the thing is meant
  if (found.length > 1 && !kind && found.some((t) => t.objects)) found = found.filter((t) => t.objects);
  // a place and its collection, a person and their material may share a name: the first kind of the list is meant
  if (found.length > 1 && !kind) {
    const first = found[0].kind;
    if (first === 'CHARACTER' || first === 'SET') found = found.filter((t) => t.kind === first);
  }
  if (found.length === 1) return found[0];
  if (found.length > 1)
    throw new OperatorError(
      `'${ref}' may be several things: ${found
        .slice(0, 8)
        .map((t) => `${t.kind}:${t.name} (${t.id})`)
        .join(', ')}. Give one of them`,
      'INVALID_PARAMS',
    );
  const near = suggestNames(
    name,
    mine.map((t) => t.name),
  );
  throw new OperatorError(
    `There is no ${kind ? words(kind) : 'thing'} '${name}'${near.length ? ` (did you mean ${near.join(' or ')}?)` : ''}. library.things lists what there is`,
    'NOT_FOUND',
  );
}
