import { curveValue } from '../anim/keys';
import { movedMeshes } from '../armature/surfaces';
import { surfacesFitted } from '../character/refit';
import { moveFaceEvents, LOOK_POINT_PROP } from '../character/face-actions';
import { faceEvents, madeFaceCurves } from '../character/face-curves';
import { DESK_PROPS } from '../desk/props';
import { getShots, setShots } from '../desk/shots';
import { ApprovedError, approvedMessage, keepApprovedFilm, keepApprovedShots } from '../doc/approved';
import { BLOCK_KINDS, SHOT_FILM_MAP, fcurveKey, type SceneDoc } from '../doc/scene-doc';
import type {
  ConstraintData,
  DatablockKind,
  FCurve,
  NlaTrackData,
  ObjectData,
  ShotData,
  ShotFilmData,
  StripData,
} from '../doc/types';
import { keepSurfaces } from '../clips/surfaces';
import { cameraMark, markCamera, marksStand } from '../film/camera-mark';
import { movedPlan } from '../film/cut';
import { freeStripChannel } from '../film/edit';
import { keepingMarks, rippleFilm } from '../film/ripple';
import { shownChange, shownParts } from '../film/shown';
import { filmStrips, filmTimeline, type FilmStrip, type FilmTimeline } from '../film/timeline';
import { idsIn } from '../library/ids';
import type { Thing } from '../library/kinds';
import { addBlock, replaceBlock, sameFields } from '../library/records';
import { findThing, Holdings, listThings } from '../library/things';
import { OperatorError } from '../operators/context';
import { SET_PROPS_KEYS } from '../sets/write';
import { newId } from '../util/id';
import { cloneJson } from '../util/json';
import { uniqueName } from '../util/names';
import { suggestNames } from '../operators/params-check';
import { spliceFaceEvents } from './face';
import { diffDocs, type DocPatch } from './patch';
import { spliceCurve, targetOfCurve, type Stretch } from './stretch';

/*
 * Going back to an older state of a project (docs/storage-and-sync.md "Versions"): all of it, some things as they
 * were, or some shots. What comes back is written into a copy of the document, and the difference is what the caller
 * gets: whoever works on the project keeps everything else. Both documents are of one project, so a person, a shot
 * and a lamp go by the same ids in them; that is what makes this another thing than bringing something from the
 * library (library/put.ts).
 */

/** What an answer tells of what came back. */
export interface Told {
  /** What was put back, by name. */
  taken: string[];
  /** What was there and had to go. */
  removed: string[];
  /** What could not come back, or is still otherwise, in words. */
  left: string[];
  /** Approved shots whose approval or contents go with it. */
  approved: string[];
}

const told = (): Told => ({ taken: [], removed: [], left: [], approved: [] });

/** Makes a document of its stored state (SceneDoc.fromUpdate). */
type Open = (update: Uint8Array) => SceneDoc;

/** More names than this are counted. */
const NAMES = 8;
const some = (names: readonly string[]): string =>
  names.length > NAMES
    ? `${names.slice(0, NAMES).join(', ')} and ${names.length - NAMES} more`
    : names.join(', ');

// ---------------------------------------------------------------- all of it

/** The approved shots of `now` of which `then` has something else than was approved. */
export function settledOtherwise(now: SceneDoc, then: SceneDoc): { id: string; name: string; why: string }[] {
  const out: { id: string; name: string; why: string }[] = [];
  const [shots, next] = [getShots(now), getShots(then)];
  for (const [id, a] of now.approvedShots()) {
    const s = shots.find((x) => x.id === id);
    if (!s) continue;
    try {
      keepApprovedShots(new Map([[id, a]]), shots, next);
      const film = now.getShotFilm(id);
      // (a field that one of them does not have is none there)
      const none = Object.fromEntries(Object.keys(film).map((k) => [k, null]));
      keepApprovedFilm(s.name, a, film, { ...none, ...then.getShotFilm(id) } as Partial<ShotFilmData>);
    } catch (err) {
      if (!(err instanceof ApprovedError)) throw err;
      out.push({ id, name: s.name, why: err.message });
    }
  }
  return out;
}

/**
 * Makes `now` what `then` was. An approval given since stays while the shot is the same; where it is not, the whole is
 * refused, unless `approved` says that they may go.
 */
export function restoreState(
  now: SceneDoc,
  then: SceneDoc,
  o: { approved?: boolean } = {},
): { patch: DocPatch; told: Told } {
  const out = told();
  const other = settledOtherwise(now, then);
  if (other.length && !o.approved)
    throw new OperatorError(
      `${some(other.map((s) => s.name))} ${other.length > 1 ? 'are' : 'is'} approved and ${other.length > 1 ? 'were' : 'was'} otherwise in that state: ` +
        'take single shots or things from it, or say `approved: true` to let the approvals go',
      'POLL_FAILED',
    );
  out.approved = other.map((s) => s.name);
  const patch = diffDocs(now, then);
  // an approval of what is the same stays, and so do the cuts somebody has put aside since
  const gone = new Set(other.map((s) => s.id));
  const c = patch.keys[SHOT_FILM_MAP];
  const film = patch.keys.film;
  if (film) {
    film.clear = film.clear.filter((k) => !k.startsWith('cut:'));
    if (!film.clear.length && !Object.keys(film.set).length) delete patch.keys.film;
  }
  if (c) {
    const mine = (k: string) => k.endsWith(':approved') && !gone.has(k.slice(0, k.indexOf(':')));
    const kept = new Set(getShots(then).map((s) => `${s.id}:approved`));
    c.clear = c.clear.filter((k) => !(mine(k) && kept.has(k) && now.map(SHOT_FILM_MAP).get(k)));
    if (!c.clear.length && !Object.keys(c.set).length) delete patch.keys[SHOT_FILM_MAP];
  }
  return { patch, told: out };
}

// ---------------------------------------------------------------- what single things and shots need

/** Puts datablocks of an older state into a copy of the document. */
class Bringing {
  readonly kinds = new Map<string, DatablockKind>();
  readonly then: Holdings;
  readonly things: Thing[];
  /** Whose part an object is, of the things of the older state. */
  private readonly owner = new Map<string, string>();

  constructor(
    readonly doc: SceneDoc,
    readonly old: SceneDoc,
    readonly open: Open,
  ) {
    for (const k of BLOCK_KINDS) for (const id of old.map(k).keys()) this.kinds.set(id, k);
    this.then = new Holdings(old);
    this.things = listThings(old, this.then);
  }

  /** The thing an object of the older state is a part of: a person, a set, else the topmost object it hangs from. */
  ownerOf(id: string): string {
    if (!this.owner.size)
      for (const t of this.things)
        if (t.kind === 'CHARACTER' || t.kind === 'EFFECT')
          for (const o of this.then.family(t.id)) if (!this.owner.has(o.id)) this.owner.set(o.id, t.id);
    return this.owner.get(id) ?? this.then.top(id);
  }

  record(id: string): Record<string, unknown> {
    return this.old.readRecord(this.kinds.get(id)!, id)!;
  }

  has(id: string): boolean {
    const k = this.kinds.get(id);
    return !!k && this.doc.has(k, id);
  }

  /** Datablocks these name that are no objects, and the objects that are only there for them. */
  withNeeds(ids: Iterable<string>): Set<string> {
    const out = new Set<string>();
    for (const id of ids) if (this.kinds.has(id)) out.add(id);
    const mine = new Set([...out].map((id) => this.ownerOf(id)));
    // grows while it is walked
    for (const id of out)
      for (const other of idsIn(this.record(id), this.kinds)) {
        if (out.has(other)) continue;
        if (this.kinds.get(other) !== 'objects') out.add(other);
        else if (mine.has(this.ownerOf(other)) || this.helps(other)) out.add(other);
      }
    return out;
  }

  /** A point somebody looks at, or an empty or a way that is nothing by itself. */
  private helps(id: string): boolean {
    const o = this.then.byId.get(id)!;
    return (
      (o.type === 'EMPTY' || o.type === 'CURVE') &&
      (typeof o.custom_props[LOOK_POINT_PROP] === 'string' ||
        (!o.parent && !this.things.some((t) => t.id === id && t.kind !== 'OBJECT')))
    );
  }

  /** Adds what the document does not have; the names of the objects that came. */
  addMissing(ids: Iterable<string>, curves: boolean): string[] {
    const names: string[] = [];
    const all = [...ids].filter((id) => !this.has(id));
    for (const kind of BLOCK_KINDS)
      for (const id of all) {
        if (this.kinds.get(id) !== kind) continue;
        addBlock(this.doc, kind, id, this.record(id));
        if (kind === 'objects') names.push(this.then.byId.get(id)!.name);
      }
    if (curves) for (const id of all) this.curves(id);
    return names;
  }

  /** Gives a datablock the curves and drivers it had, and no others. */
  curves(id: string): void {
    const had = this.old.listFCurves(id);
    const keys = new Set(had.map(fcurveKey));
    for (const c of this.doc.listFCurves(id))
      if (!keys.has(fcurveKey(c))) this.doc.removeFCurve(fcurveKey(c));
    for (const c of had) if (!sameFields(this.doc.getFCurve(fcurveKey(c)), c)) this.doc.setFCurve(c);
    const drivers = this.old.listDrivers(id);
    const driven = new Set(drivers.map(fcurveKey));
    for (const d of this.doc.listDrivers(id))
      if (!driven.has(fcurveKey(d))) this.doc.removeDriver(fcurveKey(d));
    for (const d of drivers) if (!sameFields(this.doc.getDriver(fcurveKey(d)), d)) this.doc.setDriver(d);
  }
}

// ---------------------------------------------------------------- things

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

function takeThing(b: Bringing, now: Holdings, t: Thing, out: Told): void {
  const { doc, old } = b;
  if (!OBJECT_KINDS.has(t.kind)) return takeLoose(b, t, out);
  const isPlace = (t.kind === 'SET' || t.kind === 'COLLECTION') && !!old.getCollection(t.id);
  const acts = (h: Holdings, o: ObjectData): boolean => {
    const up = h.byId.get(h.top(o.id));
    return (
      !!up && (up.custom_props[DESK_PROPS.role] === 'actor' || up.custom_props[LOOK_POINT_PROP] !== undefined)
    );
  };
  const partsOf = (h: Holdings): ObjectData[] =>
    isPlace ? h.content(t.id).filter((o) => !acts(h, o)) : h.family(t.id);
  const parts = partsOf(b.then).map((o) => o.id);
  const ids = b.withNeeds([...(isPlace ? b.then.collections(t.id) : []), ...parts]);
  const objects = new Set([...ids].filter((id) => b.kinds.get(id) === 'objects'));

  // what it is made of now and was not then: clothes put on since, pieces a set was given anew
  const own = (o: ObjectData): boolean =>
    isPlace
      ? typeof o.custom_props[SET_PROPS_KEYS.key] === 'string'
      : o.custom_props[DESK_PROPS.actor] === t.id || t.kind !== 'CHARACTER';
  const extra = partsOf(now).filter((o) => !objects.has(o.id) && o.id !== t.id);
  const going = extra.filter(own);
  const staying = extra.filter((o) => !own(o) && !(o.parent && extra.some((x) => x.id === o.parent)));
  if (going.length) {
    out.removed.push(...going.map((o) => o.name));
    doc.removeObjects(going.map((o) => o.id));
  }
  if (staying.length) out.left.push(`${some(staying.map((o) => o.name))} came to ${t.name} since and stay`);

  const here = new Set([...objects, ...partsOf(now).map((o) => o.id)]);
  const shared = usedElsewhere(doc, here);
  const fresh = new Set([...ids].filter((id) => !b.has(id)));
  const kept: string[] = [];
  b.addMissing(ids, true);
  for (const id of ids) {
    if (fresh.has(id)) continue;
    const kind = b.kinds.get(id)!;
    const record = b.record(id);
    if (kind !== 'objects' && kind !== 'collections' && shared.has(id)) {
      if (!sameFields(record, doc.readRecord(kind, id))) kept.push(String(record.name));
      continue;
    }
    if (kind === 'objects') {
      // (what it hangs from may be gone)
      const parent = record.parent as string | null;
      if (parent && !doc.has('objects', parent)) continue;
      if (!doc.getCollection(String(record.collection))) record.collection = doc.getObject(id)!.collection;
    }
    replaceBlock(doc, kind, id, record);
    b.curves(id);
  }
  if (kept.length)
    out.left.push(
      `${some(kept)} ${kept.length > 1 ? 'are' : 'is'} used by others too and ${kept.length > 1 ? 'stay as they are' : 'stays as it is'} now`,
    );
  ties(b, objects);
  inFilm(b, t, isPlace);
  out.taken.push(t.name);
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

// ---------------------------------------------------------------- shots

const sameScene = (a: ShotFilmData, b: ShotFilmData): boolean =>
  a.scene.toUpperCase() === b.scene.toUpperCase();

/** The shot of `doc` that stands where `was` stood: itself, or the one that has its name in its scene since. */
function successor(doc: SceneDoc, old: SceneDoc, was: ShotData): ShotData | null {
  const shots = getShots(doc);
  const film = old.getShotFilm(was.id);
  return (
    shots.find((s) => s.id === was.id) ??
    shots.find((s) => s.name === was.name && sameScene(doc.getShotFilm(s.id), film)) ??
    null
  );
}

function findShot(old: SceneDoc, ref: string): ShotData {
  const shots = getShots(old);
  const lower = ref.trim().toLowerCase();
  const found =
    shots.find((s) => s.id === ref) ??
    shots.find((s) => s.name === ref) ??
    shots.find((s) => s.name.toLowerCase() === lower);
  if (found) return found;
  const near = suggestNames(
    ref,
    shots.map((s) => s.name),
  );
  throw new OperatorError(
    `That state has no shot '${ref}'${near.length ? ` (did you mean ${near.join(' or ')}?)` : ''}. Its shots: ${some(shots.map((s) => s.name)) || 'none'}`,
    'NOT_FOUND',
  );
}

/**
 * Puts time into the scene, or takes it out, and everything beside it moves as it did: a curve whose keys are pulled
 * apart would lean otherwise on both sides.
 */
function giveTime(doc: SceneDoc, open: Open, after: number, delta: number): void {
  const before = open(doc.encodeState());
  try {
    rippleFilm(doc, { after, delta });
    const shots = getShots(before);
    const ends = shots.flatMap((s) => [Math.round(s.frame_start), Math.round(s.frame_end)]);
    const scene = before.getScene();
    const [first, last] = [Math.min(scene.frame_start, ...ends), Math.max(scene.frame_end, ...ends)];
    const film = { from: first, to: last + delta };
    const faces = new Set(
      doc
        .objectIds()
        .flatMap((id) => (doc.getObject(id)?.type === 'ARMATURE' ? madeFaceCurves(doc, id) : [])),
    );
    for (const c of before.listFCurves()) {
      if (faces.has(fcurveKey(c)) || !targetOfCurve(doc, c)) continue;
      const was = targetOfCurve(before, c);
      if (after > first) spliceCurve(doc, c, c, was, { from: first, to: after, by: 0 }, film);
      if (last > after) spliceCurve(doc, c, c, was, { from: after + 1, to: last, by: delta }, film);
    }
  } finally {
    before.destroy();
  }
}

const frames = (s: ShotData): number => Math.round(s.frame_end) - Math.round(s.frame_start);

/** Whether no other shot shows frames of a stretch, or lies on the wrong side of it. */
function isFree(shots: readonly ShotData[], index: number, from: number, to: number): boolean {
  return shots.every((s, i) => (i === index ? true : s.frame_end < from || s.frame_start > to));
}

/**
 * Where in the scene's time a shot goes that stands there already: where it was, when nobody else is there, else where
 * it is. Time is put in only when it was longer than there is room for; frames that are left over are shown by no shot.
 */
function placeIn(open: Open, doc: SceneDoc, was: ShotData, now: ShotData): number {
  const shots = getShots(doc);
  const index = shots.findIndex((s) => s.id === now.id);
  const [from, to] = [Math.round(was.frame_start), Math.round(was.frame_end)];
  const near = from <= now.frame_end && to >= now.frame_start;
  if (near && isFree(shots, index, from, to)) return from;
  const start = Math.round(now.frame_start);
  const more = frames(was) - frames(now);
  if (more > 0 && !isFree(shots, index, start, start + frames(was))) {
    giveTime(doc, open, Math.round(now.frame_end), more);
  }
  return start;
}

/** Makes room in the scene's time for a shot that is gone, after the shot it came after; where it begins. */
function makeRoom(open: Open, doc: SceneDoc, old: SceneDoc, was: ShotData): { frame: number; index: number } {
  const order = getShots(old);
  const here = getShots(doc);
  const own = Math.round(was.frame_start);
  const at = order.findIndex((s) => s.id === was.id);
  let index = 0;
  let after: ShotData | null = null;
  for (let i = at - 1; i >= 0 && !after; i--) {
    after = successor(doc, old, order[i]!);
    if (after) index = here.findIndex((s) => s.id === after!.id) + 1;
  }
  // the frames it had, when they lie behind the shot before it and no other shot shows them
  if ((!after || after.frame_end < own) && isFree(here, -1, own, Math.round(was.frame_end)))
    return { frame: own, index };
  let frame = after
    ? Math.round(after.frame_end)
    : Math.min(...here.map((s) => Math.round(s.frame_start)), Infinity) - 1;
  if (!Number.isFinite(frame)) return { frame: Math.round(was.frame_start), index: 0 };
  // not in the middle of another shot that shows the same frames
  for (let moved = true; moved;) {
    moved = false;
    for (const s of here)
      if (s.frame_start <= frame && s.frame_end > frame) {
        frame = Math.round(s.frame_end);
        moved = true;
      }
  }
  if (here.some((s) => s.frame_end > frame)) giveTime(doc, open, frame, frames(was) + 1);
  return { frame: frame + 1, index };
}

const CONSTRAINT = /^(?:pose\.bones\[("(?:[^"\\]|\\.)*")\]\.)?constraints\[("(?:[^"\\]|\\.)*")\]\./;

/** Whether two constraints tie to the same thing in the same way, whatever they are called. */
const sameTie = (a: ConstraintData, b: ConstraintData): boolean =>
  a.type === b.type && a.target === b.target && a.subtarget === b.subtarget;

const tiesOf = (o: ObjectData | null, bone: string): ConstraintData[] =>
  (bone ? o?.pose?.bones?.[bone]?.constraints : o?.constraints) ?? [];

/**
 * The constraints the curves of an older state are about, found in the document: a look or a hold that was made anew
 * since has the name of another one, and one that is gone is lent again, holding nothing but where it is told to.
 */
class Ties {
  private readonly names = new Map<string, string>();

  constructor(private readonly b: Bringing) {}

  private static split(c: FCurve): { bone: string; name: string; head: string; rest: string } | null {
    const m = c.target_type === 'object' ? CONSTRAINT.exec(c.path) : null;
    if (!m) return null;
    return {
      bone: m[1] ? (JSON.parse(m[1]) as string) : '',
      name: JSON.parse(m[2]!) as string,
      head: m[1] ? `pose.bones[${m[1]}].` : '',
      rest: c.path.slice(m[0].length),
    };
  }

  /** Whether what a curve of the document is about was there in the older state under the same name. */
  known(c: FCurve): boolean {
    const t = Ties.split(c);
    if (!t) return true;
    const now = tiesOf(this.b.doc.getObject(c.target_id), t.bone).find((x) => x.name === t.name);
    const was = tiesOf(this.b.old.getObject(c.target_id), t.bone).find((x) => x.name === t.name);
    return !now || (!!was && sameTie(now, was));
  }

  /** The channel of the document a curve of the older state goes to; null: it held nothing in the stretch. */
  channel(c: FCurve, s: Stretch): FCurve | null {
    const t = Ties.split(c);
    if (!t) return c;
    const { doc, old } = this.b;
    const o = doc.getObject(c.target_id);
    const was = old.getObject(c.target_id);
    const had = tiesOf(was, t.bone).find((x) => x.name === t.name);
    if (!o || !was || !had) return c;
    const list = tiesOf(o, t.bone);
    const named = (name: string): FCurve => ({
      ...c,
      path: `${t.head}constraints[${JSON.stringify(name)}].${t.rest}`,
    });
    const same = list.find((x) => x.name === t.name && sameTie(x, had));
    if (same) return c;
    const other = list.find((x) => sameTie(x, had));
    if (other) return named(other.name);
    if (t.rest === 'influence' && !holds(c, s)) return null;
    // the same name for all the bones that look there together
    const key = `${o.id} ${t.name}`;
    let name = this.names.get(key);
    if (name === undefined) {
      const taken = new Set(
        [o.constraints, ...Object.values(o.pose?.bones ?? {}).map((x) => x.constraints ?? [])]
          .flat()
          .map((x) => x.name),
      );
      this.names.set(key, (name = uniqueName(t.name, taken)));
    }
    if (had.target && !this.b.has(had.target)) this.b.addMissing(this.b.withNeeds([had.target]), true);
    // before what came after it: limits come last
    const order = tiesOf(was, t.bone);
    const later = new Set(order.slice(order.indexOf(had) + 1).map((x) => x.name));
    const at = list.findIndex((x) => later.has(x.name));
    const next = [...list];
    next.splice(at < 0 ? next.length : at, 0, { ...had, name, influence: 0 });
    if (!t.bone) doc.updateObject(o.id, { constraints: next });
    else {
      const p = o.pose.bones[t.bone] ?? was.pose.bones[t.bone]!;
      doc.updateObject(o.id, {
        pose: { ...o.pose, bones: { ...o.pose.bones, [t.bone]: { ...p, constraints: next } } },
      });
    }
    return named(name);
  }
}

/** Whether a curve is anything but 0 in a stretch of the older state. */
function holds(c: FCurve, s: Stretch): boolean {
  for (let f = s.from; f <= s.to; f += 0.5) if (Math.abs(curveValue(c, f) ?? 0) > 1e-6) return true;
  return false;
}

/** The clips that play within a stretch. */
function clips(b: Bringing, id: string, s: Stretch): void {
  const [was, now] = [b.old.getObject(id)?.nla_tracks ?? [], b.doc.getObject(id)?.nla_tracks ?? []];
  if (!was.length && !now.length) return;
  const [from, to] = [s.from + s.by, s.to + s.by];
  const back = was.map((t) => ({
    ...t,
    strips: t.strips
      .filter((x) => x.frame_start >= s.from - NEXT && x.frame_end <= s.to + NEXT)
      .map((x) => ({ ...x, frame_start: x.frame_start + s.by, frame_end: x.frame_end + s.by })),
  }));
  const tracks: NlaTrackData[] = now.map((t) => ({
    ...t,
    strips: t.strips.filter((x) => !(x.frame_start >= from - NEXT && x.frame_end <= to + NEXT)),
  }));
  for (const t of back) {
    if (!t.strips.length) continue;
    const i = tracks.findIndex((x) => x.id === t.id);
    if (i < 0) tracks.push(t);
    else
      tracks[i] = {
        ...tracks[i]!,
        strips: [...tracks[i]!.strips, ...t.strips].sort((x, y) => x.frame_start - y.frame_start),
      };
  }
  if (sameFields(tracks, now)) return;
  b.addMissing(b.withNeeds(back.flatMap((t) => t.strips.map((x) => x.action))), false);
  b.doc.updateObject(id, { nla_tracks: tracks });
}
/** A clip of a shot may begin or end this many frames beside it. */
const NEXT = 1;

/** What holds from a frame to a frame and comes and goes round it: a pin, a correction. */
interface Held {
  id: string;
  from: number;
  until: number;
  ease_in: number;
  ease_out: number;
}

/**
 * What holds within a stretch as it did in the older state, and beside it as it does now: what reaches over an end of
 * the stretch is cut there, unless it is the same within it in both states.
 */
function spans<T extends Held>(was: readonly T[], now: readonly T[], s: Stretch, moved: (x: T) => T): T[] {
  const [from, to] = [s.from + s.by, s.to + s.by];
  const over = (x: T) => x.from <= to && x.until >= from;
  const within = (x: T): T => {
    const [a, b] = [Math.max(from, x.from), Math.min(to, x.until)];
    return {
      ...x,
      from: a,
      until: b,
      ease_in: Math.min(x.ease_in, a - from),
      ease_out: Math.min(x.ease_out, to - b),
    };
  };
  const back = new Map(was.map(moved).flatMap((x) => (over(x) ? [[x.id, within(x)] as const] : [])));
  const beside = now.flatMap((x): T[] => {
    if (!over(x)) return [x];
    const same = back.get(x.id);
    if (same && sameFields(within(x), same)) {
      back.delete(x.id);
      return [x];
    }
    const before = x.from < from ? [{ ...x, until: from - 1, ease_out: 0 }] : [];
    const after = x.until > to ? [{ ...x, from: to + 1, ease_in: 0 }] : [];
    return [...before, ...after];
  });
  const ids = new Set<string>();
  return [...beside, ...back.values()].map((x) => {
    const id = ids.has(x.id) ? newId() : x.id;
    ids.add(id);
    return id === x.id ? x : { ...x, id };
  });
}

/** What pins hold and what corrections do within a stretch. */
function layers(b: Bringing, id: string, s: Stretch): void {
  const [was, now] = [b.old.getObject(id)?.pose, b.doc.getObject(id)?.pose];
  if (!was || !now || ![was, now].some((p) => p.pins?.length || p.fixes?.length)) return;
  const at = <T extends Held>(x: T): T => ({ ...x, from: x.from + s.by, until: x.until + s.by });
  const pins = spans(was.pins ?? [], now.pins ?? [], s, at);
  const names = new Set<string>();
  const fixes = spans(was.fixes ?? [], now.fixes ?? [], s, (f) => ({
    ...at(f),
    keys: f.keys.map((k) => ({ ...k, frame: k.frame + s.by })),
  })).map((f) => {
    const name = uniqueName(f.name, names);
    names.add(name);
    return name === f.name ? f : { ...f, name };
  });
  if (sameFields([pins, fixes], [now.pins ?? [], now.fixes ?? []])) return;
  const held = pins.flatMap((p) => (p.object && !b.has(p.object) ? p.object : []));
  if (held.length) b.addMissing(b.withNeeds(held), true);
  const { pins: _pins, fixes: _fixes, ...pose } = now;
  b.doc.updateObject(id, {
    pose: { ...pose, ...(pins.length ? { pins } : {}), ...(fixes.length ? { fixes } : {}) },
  });
  // (the surfaces a correction asks for are kept with the meshes, and fitted to the body as it is now)
  const fit = surfacesFitted(b.doc, id, b.old.getArmature(b.old.getObject(id)?.data ?? '')?.bones ?? []);
  for (const o of movedMeshes(b.doc, id)) {
    const then = b.old.getObject(o.id)?.surfaces;
    keepSurfaces(b.doc, o.id, then ? { ...(fit?.(o, then) ?? then), ...o.surfaces } : o.surfaces, fixes);
  }
}

/** Everybody does in the frames of a shot what they did; whoever `only` names alone. */
function takeKeys(b: Bringing, s: Stretch, only: ReadonlySet<string> | null): void {
  const { doc, old } = b;
  const scene = doc.getScene();
  const film = { from: scene.frame_start, to: scene.frame_end };
  const mine = (c: Pick<FCurve, 'target_id'>): boolean => !only || only.has(c.target_id);
  const faces = doc.listObjects().flatMap((o) => {
    if (o.type !== 'ARMATURE' || !mine({ target_id: o.id })) return [];
    const was = old.getObject(o.id);
    if (!was) return [];
    const events = spliceFaceEvents(faceEvents(o), faceEvents(was), s);
    if (!events) return [];
    const wasMade = new Set(madeFaceCurves(old, o.id));
    return [{ id: o.id, events, made: madeFaceCurves(doc, o.id).filter((k) => wasMade.has(k)) }];
  });
  const ties = new Ties(b);
  const done = new Set<string>();
  const put = (channel: FCurve, then: FCurve | null, was: Record<string, unknown> | null): void => {
    done.add(fcurveKey(channel));
    spliceCurve(doc, channel, then, was, s, film);
  };
  for (const c of old.listFCurves()) {
    if (!mine(c) || !targetOfCurve(doc, c)) continue;
    const channel = ties.channel(c, s);
    if (channel) put(channel, c, targetOfCurve(old, c));
  }
  for (const c of doc.listFCurves()) {
    if (!mine(c) || done.has(fcurveKey(c))) continue;
    // somebody who came to the film since did nothing in that state: they stay as they are
    const was = targetOfCurve(old, c);
    if (was) put(c, null, ties.known(c) ? was : null);
  }
  for (const id of doc.objectIds())
    if (mine({ target_id: id })) {
      clips(b, id, s);
      layers(b, id, s);
    }
  for (const f of faces) moveFaceEvents(doc, f.id, f.events, f.made);
}

/** The strips that belong to a shot: those that move with it, and those that lie within it. */
function stripsOf(doc: SceneDoc, film: FilmTimeline, id: string): FilmStrip[] {
  const shot = film.shots.find((s) => s.shot.id === id);
  return filmStrips(doc, film, { muted: true }).filter(
    (s) =>
      s.strip.shot === id ||
      (!s.strip.shot && !!shot && s.start >= shot.start && s.start + s.length <= shot.start + shot.length),
  );
}

function takeStrips(
  b: Bringing,
  was: ShotData,
  had: readonly FilmStrip[],
  film: FilmTimeline,
  out: Told,
): void {
  const { doc, old } = b;
  const before = filmTimeline(old);
  const back = stripsOf(old, before, was.id);
  const by =
    (film.shots.find((s) => s.shot.id === was.id)?.start ?? 0) -
    (before.shots.find((s) => s.shot.id === was.id)?.start ?? 0);
  const keep = new Set(back.map((s) => s.strip.id));
  for (const s of had)
    if (!keep.has(s.strip.id) && doc.has('strips', s.strip.id)) {
      out.removed.push(s.strip.name);
      doc.removeStrip(s.strip.id);
    }
  for (const s of back) {
    const record = b.record(s.strip.id) as Partial<StripData>;
    if (!s.strip.shot) record.frame_start = s.strip.frame_start + by;
    b.addMissing(
      [...b.withNeeds(idsIn(record, b.kinds))].filter((id) => b.kinds.get(id) !== 'objects'),
      false,
    );
    if (doc.has('strips', s.strip.id)) {
      replaceBlock(doc, 'strips', s.strip.id, record as Record<string, unknown>);
      continue;
    }
    addBlock(doc, 'strips', s.strip.id, record as Record<string, unknown>);
    const start = s.start + by;
    const strips = filmStrips(doc, film, { muted: true });
    const inWay = strips.some(
      (x) =>
        x.strip.id !== s.strip.id &&
        x.strip.channel === s.strip.channel &&
        x.start < start + s.length &&
        start < x.start + x.length,
    );
    if (inWay)
      doc.updateStrip(s.strip.id, {
        channel: freeStripChannel(
          doc,
          s.strip.type,
          { start, length: s.length },
          film,
          strips.filter((x) => x.strip.id !== s.strip.id),
        ),
      });
  }
}

/** What the film keeps of a shot, as it was: without the approval, and with the notes of both. */
function takeShotFilm(b: Bringing, was: ShotData, by: number, notesOf: string): void {
  const { doc, old } = b;
  const film = old.getShotFilm(was.id);
  const notes = new Map([...film.notes, ...doc.getShotFilm(notesOf).notes].map((n) => [n.id, n]));
  const sets = film.sets?.filter((id) => doc.getCollection(id)) ?? null;
  const { approved: _a, ...rest } = cloneJson(film);
  doc.removeShotFilm(was.id);
  doc.updateShotFilm(was.id, {
    ...rest,
    sets: sets?.length ? sets : null,
    notes: [...notes.values()],
    ...movedPlan(film, by),
  });
  const needs = idsIn([film.board, film.look, film.materials], b.kinds);
  b.addMissing(
    [...b.withNeeds(needs)].filter((id) => b.kinds.get(id) !== 'objects'),
    false,
  );
}

/** The camera of a shot, standing as it stood: wholly when no other shot sees through it. */
function takeCamera(b: Bringing, was: ShotData): void {
  const { doc, old } = b;
  const o = was.camera ? old.getObject(was.camera) : null;
  if (!o) return;
  const ids = [...b.withNeeds([o.id])];
  b.addMissing(ids, false);
  if (getShots(doc).some((s) => s.camera === o.id && s.id !== was.id)) return;
  for (const id of ids) {
    const kind = b.kinds.get(id)!;
    if (id !== o.id && id !== o.data) continue;
    const record = b.record(id);
    if (kind === 'objects') {
      if (record.parent && !doc.has('objects', String(record.parent))) continue;
      record.collection = doc.getObject(id)!.collection;
    }
    replaceBlock(doc, kind, id, record);
  }
}

function takeShot(b: Bringing, was: ShotData, out: Told): void {
  const { doc, old } = b;
  const now = successor(doc, old, was);
  const approval = now && doc.approvedShots().get(now.id);
  if (approval) throw new ApprovedError(approvedMessage(now.name, approval, 'nothing is taken back into it'));
  const shots = getShots(doc);
  const mark = old.getShotFilm(was.id).plan?.camera;
  const placed = !!mark && cameraMark(old, was.camera) === mark;
  const had = now ? stripsOf(doc, filmTimeline(doc), now.id) : [];
  let frame: number;
  let index: number;
  if (now) {
    index = shots.findIndex((s) => s.id === now.id);
    frame = placeIn(b.open, doc, was, now);
    if (now.id !== was.id) out.removed.push(`shot ${now.name} as it is now`);
  } else ({ frame, index } = makeRoom(b.open, doc, old, was));

  const by = frame - Math.round(was.frame_start);
  takeCamera(b, was);
  const entry: ShotData = {
    ...was,
    frame_start: frame,
    frame_end: frame + frames(was),
    subjects: was.subjects.filter((id) => doc.has('objects', id)),
    layout: was.layout.filter((l) => !('subject' in l) || doc.has('objects', String(l.subject))),
  };
  const list: ShotData[] = getShots(doc);
  list.splice(index, now ? 1 : 0, entry);
  setShots(doc, list);
  takeShotFilm(b, was, by, now?.id ?? was.id);
  if (now && now.id !== was.id) {
    for (const s of doc.listStrips()) if (s.shot === now.id) doc.updateStrip(s.id, { shot: was.id });
    doc.removeShotFilm(now.id);
  }
  const scene = doc.getScene();
  if (scene.frame_end < entry.frame_end) doc.updateScene({ frame_end: entry.frame_end });

  takeKeys(b, { from: Math.round(was.frame_start), to: Math.round(was.frame_end), by }, null);
  takeStrips(b, was, had, filmTimeline(doc), out);
  for (const m of old.listMarkers()) {
    if (doc.has('markers', m.id) || m.space !== 'SCENE') continue;
    if (m.frame >= was.frame_start && m.frame <= was.frame_end)
      addBlock(doc, 'markers', m.id, { ...b.record(m.id), frame: m.frame + by });
  }
  if (placed) markCamera(doc, entry);
  const { camera_marks } = doc.getShotFilm(was.id);
  if (camera_marks && marksStand(old, was))
    doc.updateShotFilm(was.id, {
      camera_marks: { ...camera_marks, made: cameraMark(doc, entry.camera) ?? '' },
    });

  const together = getShots(doc).filter(
    (s) =>
      s.id !== entry.id && s.enabled && s.frame_start <= entry.frame_end && s.frame_end >= entry.frame_start,
  );
  if (together.length)
    out.left.push(
      `${some(together.map((s) => s.name))} shows the same frames as ${was.name}: it changed with it`,
    );
  out.taken.push(`shot ${was.name}`);
}

/** What of a shot is still not as it was, in words; null: nothing that is seen. */
function stillOtherwise(doc: SceneDoc, old: SceneDoc, was: ShotData): string | null {
  const now = getShots(doc).find((s) => s.id === was.id);
  if (!now) return null;
  const c = shownChange(shownParts(old, was), shownParts(doc, now));
  const parts = [
    c.changed.length ? `${some(c.changed)} ${c.changed.length > 1 ? 'are' : 'is'} otherwise` : '',
    c.gone.length ? `${some(c.gone)} ${c.gone.length > 1 ? 'are' : 'is'} missing` : '',
    c.fresh.length ? `${some(c.fresh)} ${c.fresh.length > 1 ? 'are' : 'is'} there now` : '',
  ].filter(Boolean);
  return parts.length ? `In ${was.name} ${parts.join(', ')}` : null;
}

// ---------------------------------------------------------------- both

export interface TakeBack {
  /** Names, ids or KIND:name of things. */
  things?: readonly string[];
  /** Names or ids of shots. With `things`: only what these do in them. */
  shots?: readonly string[];
}

/**
 * Takes some things and shots back from an older state `old` of the document `now`. `open` makes a document of its
 * stored state (SceneDoc.fromUpdate): the work is done on a copy.
 */
export function takeBack(
  now: SceneDoc,
  old: SceneDoc,
  what: TakeBack,
  open: Open,
): { patch: DocPatch; told: Told } {
  const [things, shots] = [what.things ?? [], what.shots ?? []];
  if (!things.length && !shots.length)
    throw new OperatorError(
      'Say what to take back: `things` (people, sets, props) or `shots`',
      'INVALID_PARAMS',
    );
  const out = told();
  const doc = open(now.encodeState());
  try {
    doc.transact(() => {
      const b = new Bringing(doc, old, open);
      const found = things.map((r) => findThing(old, r, b.then, b.things));
      const wanted = [...new Map(shots.map((r) => findShot(old, r)).map((s) => [s.id, s])).values()];
      const order = new Map(getShots(old).map((s, i) => [s.id, i]));
      wanted.sort((x, y) => order.get(x.id)! - order.get(y.id)!);
      if (found.length && wanted.length) return theirPart(b, found, wanted, out);
      for (const t of found) takeThing(b, new Holdings(doc), t, out);
      keepingMarks(doc, () => {
        for (const s of wanted) takeShot(b, s, out);
      });
      for (const s of wanted) {
        const other = stillOtherwise(doc, old, s);
        if (other) out.left.push(other);
      }
    });
    return { patch: diffDocs(now, doc), told: out };
  } catch (err) {
    if (err instanceof ApprovedError) throw new OperatorError(err.message, 'POLL_FAILED');
    throw err;
  } finally {
    doc.destroy();
  }
}

/** What some things did in some shots, which stay as they are otherwise. */
function theirPart(b: Bringing, things: readonly Thing[], shots: readonly ShotData[], out: Told): void {
  const ids = new Set<string>();
  for (const t of things) {
    if (!b.has(t.id))
      throw new OperatorError(
        `'${t.name}' is no longer in the project: take it back first, without \`shots\``,
        'NOT_FOUND',
      );
    for (const id of b.withNeeds(b.then.family(t.id).map((o) => o.id))) ids.add(id);
  }
  for (const was of shots) {
    const now = successor(b.doc, b.old, was);
    if (!now)
      throw new OperatorError(
        `The film no longer has shot ${was.name}: take the shot back itself`,
        'NOT_FOUND',
      );
    const approval = b.doc.approvedShots().get(now.id);
    if (approval?.what === 'ALL')
      throw new ApprovedError(approvedMessage(now.name, approval, 'nothing is taken back into it'));
    if (frames(now) !== frames(was))
      out.left.push(
        `${was.name} lasted ${frames(was) + 1} frames and lasts ${frames(now) + 1} now: as much as fits came back`,
      );
    const from = Math.round(was.frame_start);
    takeKeys(
      b,
      { from, to: from + Math.min(frames(was), frames(now)), by: Math.round(now.frame_start) - from },
      ids,
    );
    out.taken.push(`${some(things.map((t) => t.name))} in ${was.name}`);
  }
}
