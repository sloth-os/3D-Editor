import type { SceneDoc } from '../doc/scene-doc';
import type { SetSwap } from '../doc/film-types';
import { invert4 } from '../math/mat4';
import type { Mat4, Vec3 } from '../math/types';
import { transformPoint3 } from '../math/vec3';
import { applyExtras, type PlanModels, type SetExtras } from './extras';
import {
  OWN,
  burns,
  modelsOf,
  readOwn,
  topOfModel,
  type BuildModel,
  type OwnAnchor,
  type OwnModel,
} from './own';
import { planSet, type SetRequest } from './plan';
import { buildProp, type BuiltProp } from './props';
import { SET_TOKENS, type SetToken } from './palette';
import { seatLevel } from './surfaces';
import { pieceMatrix } from './touch';
import type { SetPiece, SetPlan, SetScatter } from './types';
import { listSets, objectsOfSet, readSet, type SetInfo } from './write';

/*
 * Models of the film's own in the place of those of the catalogue. What takes whose place is kept as rules, with the
 * set (`SetExtras.swaps`) and for the whole film (`FilmSettings.set_swaps`), and applied to every plan: a piece keeps
 * its key, its place and its name, and its lamp, its seat and what stands on it go to where the own model has them.
 */

/** What hangs on walls or from above, by model: its own place is not at its foot. */
const MIDDLE_Z = new Set(['picture', 'wall_clock', 'wall_shelf', 'planet', 'ship_wheel', 'truss', 'torch']);
/** What stands with its back to a wall: another model of another depth keeps its back there. */
const BACKS = new Set([
  'sofa',
  'bed',
  'cabinet',
  'bookshelf',
  'kitchen_unit',
  'stove',
  'fridge',
  'fireplace',
  'shop_shelf',
  'workbench',
  'throne',
]);
/** Doors: they fill their frame. */
const DOORS = new Set(['room_door', 'room_door_leaf', 'door_leaf']);

/** Which place of a model the catalogue puts where a piece is. */
export function anchorOf(model: string, b: BuiltProp): OwnAnchor {
  const share = (k: 0 | 1 | 2): number => b.min[k] / Math.max(1e-6, b.max[k] - b.min[k]);
  return {
    x: share(0) > -0.06 ? 'EDGE' : 'MIDDLE',
    y: share(1) < -0.88 && share(2) > -1.2 && model !== 'jetty' && model !== 'pier' ? 'BACK' : 'MIDDLE',
    z: MIDDLE_Z.has(model) ? 'MIDDLE' : share(2) < -0.94 ? 'TOP' : 'FOOT',
  };
}

/** How a model is fitted when nobody says: a door into its frame, all else to the height of what stood there. */
export const usualFit = (model: string): SetSwap['fit'] => (DOORS.has(model) ? 'BOX' : 'HEIGHT');

/** Whether a rule is about a model with these parameters, or about a piece. */
function isMeant(
  rule: SetSwap,
  key: string,
  use: { model: string; params: Record<string, unknown> },
): boolean {
  if (rule.key !== undefined) return rule.key === key;
  return (
    rule.model === use.model &&
    Object.entries(rule.params ?? {}).every(([k, v]) => JSON.stringify(use.params[k]) === JSON.stringify(v))
  );
}

/** The rule that holds for a piece: what is said of a set goes before what is said of the film, the last before others. */
const ruleFor = (
  rules: readonly SetSwap[],
  key: string,
  use: { model: string; params: Record<string, unknown> },
): SetSwap | undefined =>
  rules.findLast((r) => r.key !== undefined && isMeant(r, key, use)) ??
  rules.findLast((r) => isMeant(r, key, use));

/** Whether something of a prop glows. */
function isLit(b: BuiltProp, tokens: Readonly<Record<string, string>> | undefined): boolean {
  const used = new Set(b.mesh.faceMaterials);
  return [...used].some((i) => {
    const t = b.slots[i];
    const token = (t && (tokens?.[t] ?? t)) as SetToken;
    return !!SET_TOKENS[token]?.glow;
  });
}

const sizeOf = (b: { min: Vec3; max: Vec3 }): Vec3 => [0, 1, 2].map((k) => b.max[k] - b.min[k]) as Vec3;
const vec = (s: number | Vec3): Vec3 => (typeof s === 'number' ? [s, s, s] : s);

/** How much larger an own model is shown, along its axes, in the place of a prop `s` times its size. */
export function fitOf(rule: Pick<SetSwap, 'fit' | 'size'>, was: BuiltProp, s: Vec3, now: BuiltProp): Vec3 {
  const old = sizeOf(was).map((v, k) => v * s[k]);
  const own = sizeOf(now).map((v) => Math.max(1e-4, v));
  const more = rule.size ?? 1;
  const all = (k: number): Vec3 => [k * more, k * more, k * more];
  if (rule.fit === 'AS_IS') return all(1);
  if (rule.fit === 'BOX') {
    const [x, z] = [old[0] / own[0], old[2] / own[2]];
    return [x * more, ((x + z) / 2) * more, z * more];
  }
  // what is flat has no height to go by
  const flat = rule.fit === 'HEIGHT' && (old[2] < 0.06 || own[2] < 0.02);
  return all(rule.fit === 'WIDTH' || flat ? old[0] / own[0] : old[2] / own[2]);
}

/** Names a height in a note of a place anew ("the seat is 0.5 m high"). */
const noteOf = (note: string, z: number): string =>
  note.replace(/the seat is [\d.]+ m high/, `the seat is ${Math.round(z * 100) / 100} m high`);

interface Box {
  min: Vec3;
  max: Vec3;
}
const isIn = (p: Readonly<Vec3>, b: Box, more: readonly number[]): boolean =>
  [0, 1, 2].every((k) => p[k] >= b.min[k] - more[k] && p[k] <= b.max[k] + more[k]);

/**
 * Puts the film's own models in the place of those the plan has, from piece `since.pieces` and scatter
 * `since.scatters` on. The plan is changed; what stood on a piece, its lamp, its seat and the parts of it that have
 * a name go along.
 */
export function swapPlan(
  plan: SetPlan,
  rules: readonly SetSwap[],
  own: (id: string) => OwnModel | null,
  since: { pieces: number; scatters: number } = { pieces: 0, scatters: 0 },
): void {
  if (!rules.length) return;
  const missing = new Set<string>();
  const wanted = (key: string, use: SetPiece | SetScatter): { rule: SetSwap; own: OwnModel } | null => {
    if (use.model.startsWith(OWN)) return null;
    const rule = ruleFor(rules, key, use);
    if (!rule?.own) return null;
    const model = own(rule.own);
    if (model) return { rule, own: model };
    missing.add(rule.model ?? rule.key ?? '');
    return null;
  };

  plan.scatters = plan.scatters.map((s, i) => {
    const w = i < since.scatters ? null : wanted(s.key, s);
    if (!w) return s;
    const was = buildProp(s.model, s.params);
    const [k] = fitOf(
      { ...w.rule, fit: w.rule.fit === 'BOX' ? 'HEIGHT' : w.rule.fit },
      was,
      [1, 1, 1],
      w.own.built,
    );
    const { tokens: _t, ...rest } = s;
    return {
      ...rest,
      model: OWN + w.own.id,
      params: {},
      size: s.size * k,
      instead: { model: s.model, params: s.params },
    };
  });

  for (let i = since.pieces; i < plan.pieces.length; i++) {
    const p = plan.pieces[i];
    const w = wanted(p.key, p);
    if (!w) continue;
    const { rule } = w;
    const was = buildProp(p.model, p.params);
    const now = w.own.built;
    const s = vec(p.scale);
    const scale = fitOf(rule, was, s, now);
    const turn = ((rule.turn_deg ?? 0) * Math.PI) / 180;
    const anchor = anchorOf(p.model, was);
    // in the axes of the piece: the back stays at the wall, what reaches below the ground goes on doing so
    const by: Vec3 = [0, 0, 0];
    const place = rule.place ?? (BACKS.has(p.model) && !turn ? 'BACK' : 'MIDDLE');
    if (anchor.y === 'MIDDLE' && place === 'BACK') by[1] = was.max[1] * s[1] - now.max[1] * scale[1];
    if (anchor.y === 'MIDDLE' && place === 'FRONT') by[1] = was.min[1] * s[1] - now.min[1] * scale[1];
    const high = was.max[2] - was.min[2];
    if (anchor.z === 'FOOT' && was.min[2] < -0.3 * high) by[2] = was.min[2] * s[2];
    if (anchor.z === 'MIDDLE') by[2] = ((was.min[2] + was.max[2]) / 2) * s[2];
    if (anchor.z === 'TOP') by[2] = was.max[2] * s[2];
    const old = pieceMatrix(p);
    const lit = !burns(w.own) || isLit(was, p.tokens);
    const { tokens: _t, ...rest } = p;
    const next: SetPiece = {
      ...rest,
      model: OWN + w.own.id,
      params: lit ? {} : { lit: false },
      at: transformPoint3(pieceMatrix({ ...p, scale: 1 }), by),
      yaw: p.yaw + turn,
      scale: scale[0] === scale[1] && scale[1] === scale[2] ? scale[0] : scale,
      instead: { model: p.model, params: p.params },
    };
    bumps(plan, i, p, was, next, now);
    plan.pieces[i] = next;
    carry(plan, i, p, next, { was, now: w.own, old, rule, scale });
  }
  for (const name of missing)
    plan.warnings.push(
      `The model of the film's own that stands for '${name}' is gone: the one of the catalogue is back (set.swap {remove: true} forgets it)`,
    );
}

/** The room a piece takes, along the axes of the set. */
function roomOf(p: SetPiece, b: BuiltProp): Box {
  const m = pieceMatrix(p);
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (let c = 0; c < 8; c++) {
    const q = transformPoint3(m, [
      c & 1 ? b.max[0] : b.min[0],
      c & 2 ? b.max[1] : b.min[1],
      c & 4 ? b.max[2] : b.min[2],
    ]);
    for (let k = 0; k < 3; k++) {
      min[k] = Math.min(min[k], q[k]);
      max[k] = Math.max(max[k], q[k]);
    }
  }
  return { min, max };
}

/** Warns when a broader model reaches into what its forerunner stood clear of. */
function bumps(
  plan: SetPlan,
  index: number,
  p: SetPiece,
  was: BuiltProp,
  next: SetPiece,
  now: BuiltProp,
): void {
  if (!['structures', 'dressing'].includes(p.layer)) return;
  const [a, b] = [roomOf(p, was), roomOf(next, now)];
  const meets = (x: Box, y: Box): boolean =>
    [0, 1, 2].every((k) => Math.min(x.max[k], y.max[k]) - Math.max(x.min[k], y.min[k]) > 0.08);
  const into = plan.pieces.find((q, i) => {
    if (i === index || q.layer === 'backdrop' || q.layer === 'ground' || q.model.startsWith(OWN))
      return false;
    const c = roomOf(q, buildProp(q.model, q.params));
    return meets(b, c) && !meets(a, c);
  });
  if (into)
    plan.warnings.push(
      `The own model at '${p.key}' takes more room than what stood there and reaches into '${into.key}': turn_deg, size or place help`,
    );
}

/** Takes what belongs to a piece to where the model in its place has it. */
function carry(
  plan: SetPlan,
  index: number,
  p: SetPiece,
  next: SetPiece,
  o: { was: BuiltProp; now: OwnModel; old: Mat4; rule: SetSwap; scale: Vec3 },
): void {
  const { was, now, rule, scale } = o;
  const inv = invert4(o.old);
  if (!inv) return;
  const s = vec(p.scale);
  const to = pieceMatrix(next);
  const size = sizeOf(was);
  const own = sizeOf(now.built);
  // metres about the piece, in its own axes
  const room = (m: number): number[] => s.map((v) => m / Math.max(1e-6, Math.abs(v)));
  /** From a place of the old model to the same share of the new one. */
  const share = (q: Readonly<Vec3>): Vec3 =>
    [0, 1, 2].map((k) =>
      size[k] < 1e-4 ? q[k] : now.built.min[k] + ((q[k] - was.min[k]) / size[k]) * own[k],
    ) as Vec3;
  const put = (q: Readonly<Vec3>): Vec3 =>
    transformPoint3(to, q).map((v) => Math.round(v * 1e4) / 1e4) as Vec3;
  const turned = next.yaw - p.yaw;

  // its light
  const burning = now.light_at ?? now.light;
  plan.lamps = plan.lamps.flatMap((l) => {
    const q = transformPoint3(inv, l.at);
    const mine =
      l.on === p.key ||
      (l.on === undefined && !l.fill && l.type !== 'SUN' && l.type !== 'AREA' && isIn(q, was, room(0.12)));
    if (!mine) return [l];
    if (rule.light === false) return [];
    return [
      { ...l, at: put(burning ?? share(q)), ...(turned ? { rotation: turnZ(l.rotation, turned) } : {}) },
    ];
  });
  plan.parts = plan.parts.map((q) => {
    const at = transformPoint3(inv, q.at);
    return isIn(at, was, room(0.05)) ? { ...q, at: put(share(at)) } : q;
  });

  // places on it: seats
  let seat: { z: number; at: readonly [number, number] } | null | undefined;
  plan.spots = plan.spots.map((q) => {
    if (q.kind !== 'mark' || q.radius !== 0) return q;
    const at = transformPoint3(inv, q.at);
    if (q.on === undefined ? !isIn(at, was, room(0.02)) || at[2] < 0.15 : q.on !== p.key) return q;
    if (seat === undefined) {
      const z = scale[2] || 1;
      seat = seatLevel(now.built.mesh, 0.22 / z, 0.85 / z);
      if (now.seat !== undefined) seat = { z: now.seat, at: seat?.at ?? [0, 0] };
    }
    const there = share(at);
    // several seats lie beside each other
    if (seat) {
      there[2] = seat.z;
      there[1] = Math.abs(at[1]) < 0.3 * size[1] ? seat.at[1] : there[1];
    }
    const now3 = put(there);
    return { ...q, at: now3, yaw: q.yaw + turned, note: noteOf(q.note, now3[2] - next.at[2]) };
  });

  // what stands on it
  if (size[2] * s[2] < 0.1) return;
  const top = topOfModel(was);
  const ownTop = topOfModel(now.built);
  const broad = size[0] * s[0] * size[1] * s[1];
  plan.pieces = plan.pieces.map((q, i) => {
    if (i === index || q.layer === 'backdrop' || q.on !== undefined) return q;
    const at = transformPoint3(inv, q.at);
    if (at[2] * s[2] < 0.15 || !isIn(at, was, [0, 0, room(0.04)[2]])) return q;
    if (q.model.startsWith(OWN)) {
      if (q === next) return q;
    } else {
      const b = sizeOf(buildProp(q.model, q.params));
      const k = vec(q.scale);
      if (b[0] * k[0] * b[1] * k[1] > broad) return q;
    }
    const there = share(at);
    if (Math.abs(at[2] - top) * s[2] < 0.04) there[2] = ownTop + (at[2] - top);
    return { ...q, at: put(there), yaw: q.yaw + turned };
  });
}

/** Turns a rotation (XYZ) about the vertical. */
const turnZ = (r: Readonly<Vec3>, by: number): Vec3 => [r[0], r[1], r[2] + by];

/** Ids of the own models that sets show or are to show. */
export function ownInUse(doc: SceneDoc): Set<string> {
  const out = new Set<string>();
  for (const s of [undefined, ...listSets(doc).map((q) => q.info.extras)]) {
    for (const r of s ? (s.swaps ?? []) : (doc.getFilm().set_swaps ?? [])) if (r.own) out.add(r.own);
    for (const d of s?.dress ?? [])
      for (const q of d.items ?? []) if (q.model.startsWith(OWN)) out.add(q.model.slice(OWN.length));
  }
  return out;
}

// ---------------------------------------------------------------- in another project

/**
 * The rules a set needs elsewhere, where the film's own are not: its own, and those of the film whose models it shows.
 */
export function swapsShown(doc: SceneDoc, collection: string): SetSwap[] {
  const set = readSet(doc, collection);
  if (!set) return [];
  const film = doc.getFilm().set_swaps ?? [];
  const shown = film.length ? new Set(objectsOfSet(doc, set.root).map((o) => o.data)) : null;
  return [
    ...film.filter((r) => r.own && shown!.has(doc.getObject(r.own)?.data ?? null)),
    ...(set.info.extras?.swaps ?? []),
  ];
}

/** The record of a set (JSON) with these rules as its own. */
export function withSwaps(text: string, swaps: readonly SetSwap[]): string {
  if (!swaps.length) return text;
  const info = JSON.parse(text) as SetInfo;
  return JSON.stringify({ ...info, extras: { ...info.extras, swaps } });
}

// ---------------------------------------------------------------- planning with them

/** The rules that hold in a set: the film's first, then its own. */
export const swapsOf = (doc: SceneDoc, extras: SetExtras | undefined): SetSwap[] => [
  ...(doc.getFilm().set_swaps ?? []),
  ...(extras?.swaps ?? []),
];

/** What a plan needs of the document: the film's own models and whose place they take. */
export function planModels(doc: SceneDoc, extras: SetExtras | undefined): PlanModels {
  const build: BuildModel = modelsOf(doc);
  const rules = swapsOf(doc, extras);
  const own = new Map<string, OwnModel | null>();
  const read = (id: string): OwnModel | null => {
    if (!own.has(id)) own.set(id, readOwn(doc, id));
    return own.get(id)!;
  };
  return { build, ...(rules.length ? { swap: (plan, since) => swapPlan(plan, rules, read, since) } : {}) };
}

/** The plan asked for last, before anything was done to it: stroke after stroke goes over one set. */
let last: { request: string; plan: SetPlan } | null = null;

function plainPlan(request: SetRequest): SetPlan {
  const key = JSON.stringify(request);
  if (last?.request !== key) last = { request: key, plan: planSet(request) };
  return last.plan;
}

/** Plans a set as the document has it written: its kind, what was done to it, and the film's own models. */
export const planFor = (doc: SceneDoc, request: SetRequest, extras: SetExtras | undefined): SetPlan =>
  // a plan is never changed once it is made, applyExtras copies what it changes
  applyExtras(plainPlan(request), extras, planModels(doc, extras));
