import { createFCurve } from '../anim/fcurve';
import { curveValue } from '../anim/keys';
import { drivenWhole, goesByItself, influencePath, isTie, tieTo } from '../desk/aboard';
import { isActor } from '../desk/characters';
import { DeskScene } from '../desk/layout';
import { fcurveKey, type SceneDoc } from '../doc/scene-doc';
import type { ConstraintData, Keyframe, ObjectData, ScenePlace } from '../doc/types';
import { liesAlways, lyingThings, type LyingThings } from '../eval/still';
import { SceneRaycaster, type RaycastTarget } from '../generate/spatial';
import { collectionMembers } from '../instancing/collections';
import { invert4, multiply4 } from '../math/mat4';
import type { Mat4, Vec3 } from '../math/types';
import { transformPoint3 } from '../math/vec3';
import { stageMarks } from './set-marks';

/*
 * People on what goes somewhere: a boat on the waves, a cart that is pulled, a lift (docs/film-editing.md, "On board").
 * Where they stand on it and what they do there is planned and written while it lies where it did when somebody was
 * first placed on it; a tie (desk/aboard.ts) that counts as long as they stand on it brings them along with it.
 */

/** Feet reach the ground they stand on within this much above and below them (m). */
const OVER_M = 0.35;
const UNDER_M = 0.25;
/** So near to where a scene finds somebody they still are there (m). */
const SAME_M = 0.3;
/** Frames of a step from one ground onto another. */
const STEP = 6;
/** Two frames of a walk lie so far apart at most when its ground is looked at. */
const LOOK_EVERY = 2;

/** Whether something can have people on it at all. */
const carries = (doc: SceneDoc, o: ObjectData): boolean =>
  o.type !== 'CAMERA' && o.type !== 'LIGHT' && !o.hide_render && !isActor(doc, o.id);

/** What of a set goes somewhere by itself; without a set, what of the scene does. */
function moversOf(doc: SceneDoc, set: string | null): Set<string> {
  const driven = drivenWhole(doc);
  const list = set && doc.getCollection(set) ? collectionMembers(doc, set) : doc.listObjects();
  return new Set(list.filter((o) => carries(doc, o) && goesByItself(doc, o, driven)).map((o) => o.id));
}

/** The first of some things an object is, or hangs from. */
function carrierOf(doc: SceneDoc, id: string | null | undefined, among: ReadonlySet<string>): string | null {
  for (let o = id ? doc.getObject(id) : null; o; o = o.parent ? doc.getObject(o.parent) : null)
    if (among.has(o.id)) return o.id;
  return null;
}

/** Where a thing lies for those who are aboard of it: where it did when the first of them was. */
function lies(doc: SceneDoc, on: string): Mat4 {
  for (const { actor } of doc.getFilm().cast) {
    const c = actor ? doc.getObject(actor)?.constraints.find((x) => isTie(x) && x.target === on) : undefined;
    if (c) return invert4([...(c.params.inverse_matrix as number[])]);
  }
  return doc.worldMatrix(on);
}

/** What carries people in a set, each where it lies for them. */
export class Carriers {
  private readonly movers: ReadonlySet<string>;
  private readonly marks = new Map<string, string>();
  private rays: SceneRaycaster | null = null;
  private readonly places = new Map<string, Mat4>();

  constructor(
    private readonly doc: SceneDoc,
    set: string | null,
  ) {
    this.movers = moversOf(doc, set);
    if (!this.movers.size) return;
    for (const m of stageMarks(doc, set)) {
      const on = carrierOf(doc, m.on, this.movers);
      if (on) this.marks.set(m.name, on);
    }
  }

  get none(): boolean {
    return !this.movers.size;
  }

  at(on: string): Mat4 {
    let m = this.places.get(on);
    if (!m) this.places.set(on, (m = liesAlways(lyingThings(this.doc), on) ?? lies(this.doc, on)));
    return m;
  }

  /** What has marks of the set on it. */
  get marked(): string[] {
    return [...new Set(this.marks.values())];
  }

  /** What somebody at a mark is aboard of. */
  byMark(name: string): string | null {
    return this.marks.get(name) ?? null;
  }

  /** What is under the feet of somebody at a place, null for ground that stays where it is. */
  under(at: Readonly<Vec3>): string | null {
    if (this.none) return null;
    const from: Vec3 = [at[0], at[1], at[2] + OVER_M];
    const hit = (this.rays ??= this.solid()).cast(from, [0, 0, -1], OVER_M + UNDER_M);
    return hit ? carrierOf(this.doc, hit.target.objectId, this.movers) : null;
  }

  /** The meshes of what goes somewhere, where it lies. */
  private solid(): SceneRaycaster {
    const { doc } = this;
    const targets: RaycastTarget[] = [];
    const add = (id: string, matrix: Mat4): void => {
      const o = doc.getObject(id);
      const mesh = o?.type === 'MESH' && o.data && !o.hide_render ? doc.getMesh(o.data) : null;
      if (mesh) targets.push({ id, objectId: id, instancer: null, mesh, matrix });
      for (const child of doc.childIds(id))
        if (!this.movers.has(child) && !isActor(doc, child))
          add(child, multiply4(matrix, doc.localMatrix(doc.getObject(child)!)));
    };
    for (const id of this.movers) add(id, this.at(id));
    return new SceneRaycaster(targets);
  }

  /** What has marks of the set on it, or one of some places, each where it lies for those aboard. */
  lying(places: readonly Pick<ScenePlace, 'at'>[]): LyingThings {
    const ids = new Set(this.marks.values());
    for (const p of places) {
      const on = this.under(p.at);
      if (on) ids.add(on);
    }
    return new Map([...ids].map((id) => [id, [{ at: this.at(id) }]]));
  }

  /**
   * A point of the scene at a frame as it is on what is under it then, while that lies still; the point itself where
   * the ground stays where it is.
   */
  onBoard(desk: DeskScene, at: Readonly<Vec3>, frame: number): Vec3 {
    for (const id of this.movers) {
      const back = transformPoint3(multiply4(this.at(id), invert4(desk.world(id, frame))), [...at]);
      if (this.under(back) === id) return back;
    }
    return [...at];
  }
}

const at0 = (c: Keyframe['frame'], value: number): Keyframe => ({
  frame: c,
  value,
  interpolation: 'CONSTANT',
});

/** What somebody is aboard of from some frames on, null for nothing. */
type Rides = { frame: number; on: string | null }[];

/** What is under somebody in a scene, from its beginning to `to`, as they go about in it. */
function ridesIn(
  doc: SceneDoc,
  by: Carriers,
  p: Pick<ScenePlace, 'actor' | 'mark' | 'at'>,
  from: number,
  to: number,
): Rides {
  const o = doc.getObject(p.actor)!;
  const start = by.byMark(p.mark) ?? by.under(p.at);
  const out: Rides = [{ frame: from, on: start }];
  const curves = [0, 1, 2].map((index) =>
    doc.getFCurve(fcurveKey({ target_type: 'object', target_id: o.id, path: 'location', index })),
  );
  const keys = curves.flatMap(
    (c) => c?.keyframes.map((k) => k.frame).filter((f) => f > from && f <= to) ?? [],
  );
  if (!keys.length) return out;
  const parent = o.parent ? doc.worldMatrix(o.parent) : null;
  const place = (f: number): Vec3 => {
    const v = curves.map((c, i) => (c ? curveValue(c, f) : undefined) ?? o.location[i]) as Vec3;
    return parent ? transformPoint3(parent, v) : v;
  };
  const first = place(from);
  const last = Math.max(...keys);
  let before = first;
  for (let f = Math.min(...keys) - LOOK_EVERY; f <= last + LOOK_EVERY; f += LOOK_EVERY) {
    if (f <= from) continue;
    const now = place(Math.min(f, last));
    if (now.every((v, i) => Math.abs(v - before[i]) < 1e-3)) continue;
    before = now;
    const on = Math.hypot(...now.map((v, i) => v - first[i])) < SAME_M ? start : by.under(now);
    if (on !== out[out.length - 1].on) out.push({ frame: f, on });
  }
  return out;
}

/** So far something goes, or turns (radians), before those aboard see the world move (m). */
const GOES_M = 0.5;
const TURNS = 0.1;

/**
 * How the world goes about what everybody of a scene is aboard of, frame by frame, for them; null when they are not all
 * on one thing, or it only rocks where it lies.
 */
export function worldFrom(
  desk: DeskScene,
  by: Carriers,
  places: readonly Pick<ScenePlace, 'mark' | 'at'>[],
  from: number,
  to: number,
): { on: string; world(frame: number): Mat4 } | null {
  const all = new Set(places.map((p) => by.byMark(p.mark) ?? by.under(p.at)));
  const [on] = all;
  if (all.size !== 1 || !on) return null;
  const lies = by.at(on);
  const known = new Map<number, Mat4>();
  const world = (frame: number): Mat4 => {
    let m = known.get(frame);
    if (!m) known.set(frame, (m = multiply4(lies, invert4(desk.world(on, frame)))));
    return m;
  };
  const step = Math.max(1, (to - from) / 12);
  for (let f = from; f <= to; f += step) {
    const m = desk.world(on, Math.round(f));
    const gone = Math.hypot(m[12] - lies[12], m[13] - lies[13]);
    const turn = Math.atan2(m[1], m[0]) - Math.atan2(lies[1], lies[0]);
    if (gone > GOES_M || Math.abs(Math.atan2(Math.sin(turn), Math.cos(turn))) > TURNS) return { on, world };
  }
  return null;
}

/** How much somebody is tied to one thing, as keys: over a step where they come or go, else from a cut on. */
function influences(rides: readonly (Rides[number] & { cut: boolean })[], on: string): Keyframe[] {
  const out: Keyframe[] = [];
  for (const r of rides) {
    const value = r.on === on ? 1 : 0;
    const was = out[out.length - 1];
    if (was?.value === value) continue;
    if (r.cut || !was) out.push(at0(r.frame, value));
    else {
      out.push({ ...at0(Math.max(was.frame + 1, r.frame - STEP / 2), was.value), interpolation: 'LINEAR' });
      out.push(at0(r.frame + STEP / 2, value));
    }
  }
  return out;
}

/** What somebody is aboard of from scene to scene, and where it lies for them. */
interface AllRides {
  rides: Map<string, (Rides[number] & { cut: boolean; scene: string })[]>;
  places: Map<string, Mat4>;
}

function allRides(doc: SceneDoc): AllRides {
  const scenes = Object.entries(doc.getFilm().scenes)
    .flatMap(([number, { staging: s }]) =>
      s && s.frame !== null ? [{ number, set: s.set, places: s.places, frame: s.frame }] : [],
    )
    .sort((a, b) => a.frame - b.frame);
  const sets = new Map<string | null, Carriers>();
  const rides: AllRides['rides'] = new Map();
  const known = new Map<string, Mat4>();
  scenes.forEach((s, i) => {
    let by = sets.get(s.set);
    if (!by) sets.set(s.set, (by = new Carriers(doc, s.set)));
    for (const p of s.places) {
      if (!doc.has('objects', p.actor)) continue;
      const all = rides.get(p.actor) ?? [];
      const own = by.none
        ? [{ frame: s.frame, on: null }]
        : ridesIn(doc, by, p, s.frame, (scenes[i + 1]?.frame ?? Infinity) - 1);
      for (const r of own) if (r.on) known.set(r.on, by.at(r.on));
      rides.set(p.actor, [...all, ...own.map((r, k) => ({ ...r, cut: !k, scene: s.number }))]);
    }
  });
  return { rides, places: known };
}

/** Whether somebody goes along with a thing already: they hang from it, or are held to it by hand. */
const isHeldTo = (doc: SceneDoc, o: ObjectData, on: string): boolean =>
  carrierOf(doc, o.parent, new Set([on])) !== null ||
  o.constraints.some((c) => !isTie(c) && !c.mute && c.target === on);

/** Ties everybody who has a place in a scene to what they stand on there, as long as they do, and to nothing else. */
export function tieAboard(doc: SceneDoc): void {
  const { rides, places } = allRides(doc);
  // whoever has a place no more is tied to nothing
  for (const { actor } of doc.getFilm().cast) if (actor && !rides.has(actor)) rides.set(actor, []);
  for (const [id, list] of rides) tieAs(doc, id, list, places);
}

/** Who stands on something that goes somewhere without them, and in which scene. */
export function leftBehind(doc: SceneDoc): { actor: string; on: string; scene: string }[] {
  const out: { actor: string; on: string; scene: string }[] = [];
  for (const [actor, list] of allRides(doc).rides) {
    const o = doc.getObject(actor)!;
    for (const { on, scene } of list) {
      if (!on || out.some((x) => x.actor === actor && x.on === on)) continue;
      if (!isHeldTo(doc, o, on) && !o.constraints.some((c) => isTie(c) && c.target === on))
        out.push({ actor, on, scene });
    }
  }
  return out;
}

function tieAs(
  doc: SceneDoc,
  id: string,
  rides: readonly (Rides[number] & { cut: boolean })[],
  places: ReadonlyMap<string, Mat4>,
): void {
  const o = doc.getObject(id);
  if (!o) return;
  const have = o.constraints.filter(isTie);
  const want = [...new Set(rides.flatMap((r) => r.on ?? []))].filter((on) => !isHeldTo(doc, o, on));
  if (!want.length && !have.length) return;
  const ties = want.map(
    (on): ConstraintData => have.find((c) => c.target === on) ?? tieTo(doc, on, places.get(on)!),
  );
  const base = (c: ConstraintData) => ({
    target_type: 'object' as const,
    target_id: id,
    path: influencePath(c.name),
    index: 0,
  });
  for (const c of have) if (!ties.includes(c)) doc.removeFCurve(fcurveKey(base(c)));
  if (ties.length !== have.length || ties.some((c) => !have.includes(c)))
    doc.updateObject(id, { constraints: [...ties, ...o.constraints.filter((c) => !isTie(c))] });
  for (const c of ties) {
    const keyframes = influences(rides, c.target!);
    const now = doc.getFCurve(fcurveKey(base(c)));
    if (JSON.stringify(now?.keyframes) !== JSON.stringify(keyframes))
      doc.setFCurve({ ...createFCurve(base(c)), keyframes });
  }
}

/** Whether an object is a thing, or hangs from it. */
export const carriedBy = (doc: SceneDoc, id: string, on: string): boolean =>
  carrierOf(doc, id, new Set([on])) !== null;

/** What somebody, or a thing, is aboard of at a frame, or is itself a part of: null for what stays where it is. */
export function aboardOf(desk: DeskScene, id: string, frame: number): string | null {
  const { doc } = desk;
  const o = desk.objects.get(id);
  if (!o) return null;
  for (const c of o.constraints) {
    if (!isTie(c)) continue;
    let held = desk.channel(id, influencePath(c.name), 0, frame);
    if (held === null) {
      const now = desk.frameState(frame).get<ObjectData>('object', id);
      held = now?.constraints.find((x) => x.id === c.id)?.influence;
    }
    if ((held ?? c.influence) >= 0.5) return c.target;
  }
  if (isActor(doc, id)) return null;
  const up: string[] = [];
  for (let x = o; x.parent && desk.objects.has(x.parent) && up.length < 64; x = desk.objects.get(x.parent)!)
    up.push(x.parent);
  const driven = drivenWhole(doc);
  return (
    up.find((x) => carries(doc, desk.objects.get(x)!) && goesByItself(doc, desk.objects.get(x)!, driven)) ??
    null
  );
}

/** Pictures of people so close that they go out of them with their boat. */
const CLOSE = new Set<string | null>([
  'full',
  'medium',
  'medium_close',
  'close_up',
  'extreme_close_up',
  'over_shoulder',
  'insert',
]);

/** What a camera goes along with, and whether it does so level (desk/aboard.ts). */
export interface CameraRide {
  on: string;
  level: boolean;
}

/** So far over a raft a camera on it may be: somebody holds it up (m). */
const HELD_UP_M = 2.5;

/** Whether a camera at a point is on something. */
function isOver(desk: DeskScene, on: string, at: Readonly<Vec3>, frame: number): boolean {
  const { min, max } = desk.bounds(on, frame);
  const [x, y, z] = at;
  if (x < min[0] || x > max[0] || y < min[1] || y > max[1]) return false;
  return z > min[2] && z < max[2] + HELD_UP_M;
}

/** What carries the people a shot shows close enough to lose them when their boat goes. */
export const carrierOfShot = (
  desk: DeskScene,
  shot: { subjects: readonly string[]; framing: string | null },
  frame: number,
): string | null =>
  CLOSE.has(shot.framing)
    ? (shot.subjects.flatMap((id) => aboardOf(desk, id, frame) ?? [])[0] ?? null)
    : null;

/** How a camera at a place goes along with a thing: it rocks with it when it is on it. */
export const rideOn = (desk: DeskScene, on: string, at: Readonly<Vec3>, frame: number): CameraRide => ({
  on,
  level: !isOver(desk, on, at, frame),
});

/**
 * What a camera at a place goes along with: with a boat when it is on it, or, beside it, close to those who are; one
 * that looks at the boat from farther off stays where it is and sees it go.
 */
export function cameraRide(
  desk: DeskScene,
  shot: { subjects: readonly string[]; framing: string | null },
  at: Readonly<Vec3>,
  frame: number,
  boats: readonly string[],
): CameraRide | null {
  const theirs = shot.subjects.flatMap((id) => aboardOf(desk, id, frame) ?? []);
  const under = [...theirs, ...boats].find((on) => isOver(desk, on, at, frame));
  if (under) return { on: under, level: false };
  const on = carrierOfShot(desk, shot, frame);
  return on ? { on, level: true } : null;
}
