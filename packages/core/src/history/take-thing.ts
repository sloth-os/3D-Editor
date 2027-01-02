import { LOOK_POINT_PROP } from '../character/face-actions';
import { DESK_PROPS } from '../desk/props';
import { getShots, setShots } from '../desk/shots';
import { BLOCK_KINDS, fcurveKey, type SceneDoc } from '../doc/scene-doc';
import type { ConstraintData, DatablockKind, ObjectData } from '../doc/types';
import { idsIn } from '../library/ids';
import type { Thing } from '../library/kinds';
import { replaceBlock, sameFields } from '../library/records';
import { findThing, type Holdings } from '../library/things';
import { SET_PROPS_KEYS } from '../sets/write';
import { some, type Bringing, type Told } from './bringing';

/* Single things of an older state as they were: people with their acting, sets, props, lamps, surfaces. */

const OBJECT_KINDS: ReadonlySet<string> = new Set([
  'CHARACTER',
  'OBJECT',
  'EFFECT',
  'LIGHT',
  'LIGHT_RIG',
  'SET',
  'COLLECTION',
]);

/** Whose records the objects of `doc` outside of `mine` use: what is stored once for several things. */
function usedElsewhere(doc: SceneDoc, mine: ReadonlySet<string>): Set<string> {
  const kinds = new Map<string, DatablockKind>();
  for (const k of BLOCK_KINDS)
    if (k !== 'objects' && k !== 'collections') for (const id of doc.map(k).keys()) kinds.set(id, k);
  const out = new Set<string>();
  for (const id of doc.objectIds()) if (!mine.has(id)) idsIn(doc.readRecord('objects', id), kinds, out);
  for (const id of out) idsIn(doc.readRecord(kinds.get(id)!, id), kinds, out);
  return out;
}

const isPerson = (o: ObjectData): boolean => o.custom_props[DESK_PROPS.role] === 'actor';

/** Somebody with what they wear and hold, and what they look at: they hang from a boat and are no part of it. */
function goesWithSomebody(h: Holdings, o: ObjectData, thing: string): boolean {
  const seen = new Set<string>();
  for (let x: ObjectData | undefined = o; x && x.id !== thing && !seen.has(x.id);) {
    if (isPerson(x) || x.custom_props[LOOK_POINT_PROP] !== undefined) return true;
    seen.add(x.id);
    const up = h.holder(x);
    x = up ? h.byId.get(up) : undefined;
  }
  return false;
}

const isPlace = (b: Bringing, t: Thing): boolean =>
  (t.kind === 'SET' || t.kind === 'COLLECTION') && !!b.old.getCollection(t.id);

/** The objects a thing is made of in a state: a place without the people in it, a boat without those on board. */
const partsOf = (b: Bringing, h: Holdings, t: Thing): ObjectData[] =>
  (isPlace(b, t) ? h.content(t.id) : h.family(t.id)).filter((o) => !goesWithSomebody(h, o, t.id));

/** What is the thing's alone, by id: its objects, their data, and no surface that others have too. */
export function theirOwn(b: Bringing, now: Holdings, t: Thing): Set<string> {
  const mine = b.ownOf(partsOf(b, b.then, t).map((o) => o.id));
  const shared = usedElsewhere(b.doc, new Set([...mine, ...partsOf(b, now, t).map((o) => o.id)]));
  return new Set([...mine].filter((id) => !shared.has(id)));
}

export function takeThing(b: Bringing, now: Holdings, t: Thing, out: Told): void {
  const { doc, old } = b;
  if (!OBJECT_KINDS.has(t.kind)) return takeLoose(b, t, out);
  const place = isPlace(b, t);
  const holder = place ? undefined : b.holders(t.id).find((id) => isPerson(b.then.byId.get(id)!));
  if (holder && !b.has(holder)) {
    // (somebody comes back whole, and what they wear and hold with them)
    takeThing(b, now, findThing(old, holder, b.then, b.things), out);
    out.taken.push(t.name);
    return;
  }
  const places = place ? b.then.collections(t.id) : [];
  const parts = [...places, ...partsOf(b, b.then, t).map((o) => o.id)];
  const mine = b.ownOf(parts);
  const ids = b.withNeeds([...parts, ...(place ? [] : b.then.family(t.id).map((o) => o.id))]);
  for (const id of mine) ids.add(id);
  const objects = new Set(
    [...ids].filter((id) => b.kinds.get(id) === 'objects' && (mine.has(id) || !b.has(id))),
  );

  // what it is made of now and was not then: clothes put on since, pieces a set was given anew
  const own = (o: ObjectData): boolean =>
    !b.then.byId.has(o.id) &&
    (place
      ? typeof o.custom_props[SET_PROPS_KEYS.key] === 'string'
      : o.custom_props[DESK_PROPS.actor] === t.id || t.kind !== 'CHARACTER');
  const extra = partsOf(b, now, t).filter((o) => !objects.has(o.id) && o.id !== t.id);
  const going = extra.filter(own);
  const staying = extra.filter((o) => !own(o) && !(o.parent && extra.some((x) => x.id === o.parent)));
  if (going.length) {
    out.removed.push(...going.map((o) => o.name));
    doc.removeObjects(going.map((o) => o.id));
  }
  if (staying.length)
    out.left.push(
      `${some(staying.map((o) => o.name))} came to ${t.name} since and ${staying.length > 1 ? 'stay' : 'stays'}`,
    );

  const here = new Set([...objects, ...partsOf(b, now, t).map((o) => o.id)]);
  const shared = usedElsewhere(doc, here);
  const fresh = new Set([...ids].filter((id) => !b.has(id)));
  const kept: string[] = [];
  b.addMissing(ids, true);
  for (const id of mine) {
    if (fresh.has(id)) continue;
    const kind = b.kinds.get(id)!;
    const record = b.record(id);
    if (kind !== 'objects' && kind !== 'collections' && shared.has(id)) {
      if (!sameFields(record, doc.readRecord(kind, id))) kept.push(String(record.name));
      continue;
    }
    if (kind === 'objects') {
      if (!doc.getCollection(String(record.collection))) record.collection = doc.getObject(id)!.collection;
    }
    replaceBlock(doc, kind, id, record);
    b.curves(id);
  }
  for (const id of objects) letGo(b, now, id, out);
  if (kept.length)
    out.left.push(
      `${some(kept)} ${kept.length > 1 ? 'are' : 'is'} used by others too and ${kept.length > 1 ? 'stay as they are' : 'stays as it is'} now`,
    );
  ties(b, objects);
  inFilm(b, t, place);
  out.taken.push(t.name);
}

/**
 * What an object hung from may be gone, as the boat somebody was on: it is back without that, on what it hangs from
 * by now, else where it stood.
 */
function letGo(b: Bringing, now: Holdings, id: string, out: Told): void {
  const { doc, old } = b;
  const o = doc.getObject(id)!;
  if (!o.parent || doc.has('objects', o.parent)) return;
  const was = b.then.byId.get(o.parent)?.name ?? 'something';
  const is = now.byId.get(id);
  const on = is?.parent ? doc.getObject(is.parent) : null;
  const at = on ? is! : { parent: null, parent_type: 'OBJECT' as const, parent_bone: '' };
  doc.updateObject(id, { parent: at.parent, parent_type: at.parent_type, parent_bone: at.parent_bone });
  if (on)
    doc.updateObject(id, { location: is!.location, rotation_euler: is!.rotation_euler, scale: is!.scale });
  else doc.setWorldMatrix(id, old.worldMatrix(id));
  const moves = old.listFCurves(id).some((c) => /^(location|rotation_euler)$/.test(c.path));
  out.left.push(
    `${was}, which ${o.name} hung from, is gone: ${o.name} ${on ? `stays on ${on.name}` : 'is back where it was without it'}` +
      (moves ? `, and its keys of place and turn are still counted from ${was}` : ''),
  );
}

/** A surface, a clip, a sound, the look: records without a place. */
function takeLoose(b: Bringing, t: Thing, out: Told): void {
  const { doc, old } = b;
  if (t.kind === 'LOOK') {
    doc.updateFilm({ look: old.getFilm().look });
    b.addMissing(b.withNeeds(idsIn(old.getFilm().look, b.kinds)), false);
  } else {
    b.addMissing(b.withNeeds([t.id]), true);
    replaceBlock(doc, b.kinds.get(t.id)!, t.id, b.record(t.id));
    b.curves(t.id);
  }
  out.taken.push(t.name);
}

const constraintPath = (bone: string, name: string): string =>
  `${bone && `pose.bones[${JSON.stringify(bone)}].`}constraints[${JSON.stringify(name)}].influence`;

/** Who looked at, held or followed what came back does so again: deleting it had taken that away. */
function ties(b: Bringing, back: ReadonlySet<string>): void {
  const { doc, old } = b;
  for (const id of doc.objectIds()) {
    const was = back.has(id) ? null : old.getObject(id);
    if (!was) continue;
    const o = doc.getObject(id)!;
    const again = (bone: string, had: ConstraintData[], have: ConstraintData[]): ConstraintData[] | null => {
      const missing = had.filter((c) => {
        if (!c.target || !back.has(c.target)) return false;
        const now = have.find((x) => x.name === c.name);
        return !now || (!now.target && now.type === c.type);
      });
      if (!missing.length) return null;
      for (const c of missing) {
        const curve = old.getFCurve(
          fcurveKey({ target_type: 'object', target_id: id, path: constraintPath(bone, c.name), index: 0 }),
        );
        if (curve && !doc.getFCurve(fcurveKey(curve))) doc.setFCurve(curve);
      }
      // in the order they had
      const names = new Set(missing.map((c) => c.name));
      const all = [...have.filter((c) => !names.has(c.name)), ...missing];
      const at = (c: ConstraintData) => had.findIndex((x) => x.name === c.name);
      return all.sort((x, y) => (at(x) < 0 || at(y) < 0 ? 0 : at(x) - at(y)));
    };
    const patch: Partial<ObjectData> = {};
    const own = again('', was.constraints, o.constraints);
    if (own) patch.constraints = own;
    const bones = { ...(o.pose?.bones ?? {}) };
    let some = false;
    for (const [name, p] of Object.entries(was.pose?.bones ?? {})) {
      const have = bones[name];
      const list = again(name, p.constraints ?? [], have?.constraints ?? []);
      if (!list) continue;
      bones[name] = { ...(have ?? p), constraints: list };
      some = true;
    }
    if (some) patch.pose = { ...o.pose, bones };
    if (o.parent === null && was.parent && back.has(was.parent)) {
      // it was let go where it stood when what it hung from was deleted
      patch.parent = was.parent;
      for (const k of ['parent_type', 'parent_bone', 'location', 'rotation_euler', 'scale'] as const)
        (patch as Record<string, unknown>)[k] = was[k];
    }
    if (Object.keys(patch).length) doc.updateObject(id, patch);
  }
}

/** The film knows it again: its role, its places in the scenes, the shots it is in, the scenes that play in it. */
function inFilm(b: Bringing, t: Thing, isPlace: boolean): void {
  const { doc, old } = b;
  const [was, film] = [old.getFilm(), doc.getFilm()];
  if (isPlace) {
    if (was.sets.includes(t.id) && !film.sets.includes(t.id)) doc.updateFilm({ sets: [...film.sets, t.id] });
  } else {
    const roles = was.cast.filter((r) => r.actor === t.id);
    let cast = film.cast;
    for (const r of roles) {
      const i = cast.findIndex((x) => x.name === r.name);
      if (i < 0) cast = [...cast, r];
      else if (!cast[i]!.actor || !doc.getObject(cast[i]!.actor!))
        cast = cast.map((x, k) => (k === i ? { ...x, actor: t.id } : x));
    }
    if (cast !== film.cast) doc.updateFilm({ cast });
  }
  const scenes = { ...film.scenes };
  let other = false;
  for (const [n, s] of Object.entries(was.scenes)) {
    const now = scenes[n];
    if (!now) continue;
    const gone = now.set === null || !doc.getCollection(now.set);
    if (isPlace && s.set === t.id && gone) {
      scenes[n] = { ...now, set: t.id };
      other = true;
    }
    const wore = s.wears?.[t.id];
    if (wore !== undefined && now.wears?.[t.id] === undefined) {
      scenes[n] = { ...scenes[n]!, wears: { ...now.wears, [t.id]: wore } };
      other = true;
    }
    const mine = s.staging?.places.filter((p) => p.actor === t.id) ?? [];
    if (now.staging && mine.length && !now.staging.places.some((p) => p.actor === t.id)) {
      scenes[n] = {
        ...scenes[n]!,
        staging: { ...now.staging, places: [...now.staging.places, ...mine] },
      };
      other = true;
    }
  }
  if (other) doc.updateFilm({ scenes });
  const before = new Map(getShots(old).map((s) => [s.id, s]));
  const shots = getShots(doc);
  const next = shots.map((s) => {
    const had = before.get(s.id);
    return had?.subjects.includes(t.id) && !s.subjects.includes(t.id)
      ? { ...s, subjects: had.subjects.filter((x) => x === t.id || s.subjects.includes(x)) }
      : s;
  });
  if (next.some((s, i) => s !== shots[i])) setShots(doc, next);
  for (const s of shots) {
    const wore = before.has(s.id) ? old.getShotFilm(s.id).wears?.[t.id] : undefined;
    const now = doc.getShotFilm(s.id).wears;
    if (wore !== undefined && now?.[t.id] === undefined)
      doc.updateShotFilm(s.id, { wears: { ...now, [t.id]: wore } }, true);
  }
}
