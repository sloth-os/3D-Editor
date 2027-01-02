import type { SceneDoc } from '../doc/scene-doc';
import type { FilmSceneInfo, ObjectData, ScenePlace, SceneStaging } from '../doc/types';
import { defaultSceneInfo } from '../doc/film-defaults';
import { cutActor, isActor, uncutActor } from '../desk/characters';
import { cutEarlier } from '../desk/characters/cut';
import { isHumanoidKind } from '../desk/characters/kinds';
import { yawOf } from '../desk/characters/locomotion';
import { requireActor } from '../desk/characters/rig';
import { DeskScene } from '../desk/layout';
import { getShots } from '../desk/shots';
import { evaluateScene } from '../eval/evaluate';
import { FrameState } from '../eval/frame-state';
import { whileStill, type LyingThings } from '../eval/still';
import { SceneRaycaster, type RaycastTarget } from '../generate/spatial';
import { collectionMembers } from '../instancing/collections';
import type { Vec3 } from '../math/types';
import { readSet } from '../sets/write';
import { isGroupName, isNarratorName } from './beats';
import { filmBreakdown } from './breakdown';
import { Carriers, tieAboard } from './aboard';
import type { ScriptScene } from './scenes';
import { presenceOf } from './going';
import { sceneTimes, type SceneTimes } from './scene-times';
import { stageMarks } from './set-marks';
import { mainMark, type StageMark } from './stage-marks';
import { planPlaces, type GivenPlace, type PlannedPlace, type StageBody, type StageRoom } from './stage-plan';
import { stageRoom } from './stage-room';
import { roleActor } from './stage-shots';

/*
 * Who stands where when a scene of the script begins (docs/film-editing.md, "Who stands where"): the places
 * are planned (stage-plan.ts), kept with the scene (FilmSceneInfo.staging) and keyed as a cut in the free
 * frames before its first shot, so that no scene's walks run into the next one's places, whichever of them is
 * animated first.
 */

/** The frames of a script scene in the scene's timeline. */
export interface SceneFrames {
  /** Its first and last shot frame; and where its first shot begins with its pre-roll. */
  start: number;
  rolls: number;
  end: number;
  /** Where its places are keyed: in the middle of the free frames before it, so a dissolve finds everybody there. */
  frame: number;
  /** The last frame of what is shown before it in the scene's time, null for nothing. */
  before: number | null;
}

/** The frames of script scene `number`, null while it has no shots. */
export function sceneFrames(doc: SceneDoc, number: string): SceneFrames | null {
  const shots = getShots(doc).filter((s) => s.enabled);
  const mine = shots.filter((s) => doc.getShotFilm(s.id).scene === number);
  if (!mine.length) return null;
  const start = Math.min(...mine.map((s) => s.frame_start));
  const rolls = Math.min(...mine.map((s) => s.frame_start - s.pre_roll));
  const before = Math.max(
    -Infinity,
    ...shots.filter((s) => !mine.includes(s) && s.frame_end < start).map((s) => s.frame_end),
  );
  const frame = Number.isFinite(before)
    ? Math.max(before + 1, Math.min(rolls, start - Math.floor((start - before - 1) / 2)))
    : Math.min(rolls, doc.getScene().frame_start);
  return {
    start,
    rolls,
    end: Math.max(...mine.map((s) => s.frame_end)),
    frame,
    before: Number.isFinite(before) ? before : null,
  };
}

/** Free frames after what is shown before that are enough for any dissolve out of it. */
const ROOM_FRAMES = 12;

/**
 * The frames of a scene with its places where they are keyed already, as long as that is before its first picture
 * and well after the last one before it: shots that are trimmed leave them there, and those who come in later come
 * at the frame they came at.
 */
function asKeyed(t: SceneFrames, now: SceneStaging | null): SceneFrames {
  if (!now || now.frame === null || now.start === null || now.frame > t.start) return t;
  if (t.before !== null && now.frame - t.before < Math.min(t.frame - t.before, ROOM_FRAMES)) return t;
  return { ...t, frame: now.frame, start: now.start };
}

/** Who plays a character, and the room it needs. */
export function stageBody(
  doc: SceneDoc,
  scene: DeskScene,
  who: string,
  actor: string,
  frame: number,
): StageBody {
  if (!isActor(doc, actor)) {
    const b = scene.bounds(actor, frame);
    const [w, d, h] = [0, 1, 2].map((i) => Math.max(0.1, b.max[i] - b.min[i]));
    return { who, actor, person: false, height: h, radius: Math.min(w, d) / 2, front: d / 2, back: d / 2 };
  }
  const { kind, height, armature } = requireActor(doc, actor);
  const bones = doc.getArmature(armature)?.bones ?? [];
  if (isHumanoidKind(kind)) {
    const [hip, knee] = ['thigh.L', 'shin.L'].map((n) => bones.find((b) => b.name === n)?.head);
    const thigh = hip && knee ? Math.hypot(...hip.map((v, i) => v - knee[i])) : undefined;
    return { who, actor, person: true, height, radius: 0.16 * height, front: 0, back: 0, thigh };
  }
  let [front, back, side] = [0, 0, 0];
  for (const b of bones)
    for (const p of [b.head, b.tail]) {
      front = Math.max(front, -p[1]);
      back = Math.max(back, p[1]);
      side = Math.max(side, Math.abs(p[0]));
    }
  return { who, actor, person: false, height, radius: Math.max(0.12, side * 1.2), front, back };
}

/** What a scene is staged with. */
export interface StageOptions {
  /** Places by hand. */
  given?: readonly GivenPlace[];
  /** The mark everybody gathers at. */
  gather?: StageMark | null;
  distance?: number;
  /** Who has a place keeps it. */
  keep: boolean;
  /** Who was given a place in another scene just now, not keyed yet: where they stand is no place of theirs. */
  placed?: ReadonlySet<string>;
  /** The scene had its shots, and its script was changed. */
  rewritten?: Rewritten;
}

/** What those of a scene did before its script was changed. */
export interface Rewritten {
  /** Who was in it: wherever they stand without a place of it, somebody has put them there. */
  was(who: string): boolean;
  /** Who came in later by a sentence that is gone: they are there from the beginning now. */
  came(who: string): boolean;
  /** Who was there from the beginning and comes by a sentence nobody changed: what was put before it lets them stay. */
  stays(who: string): boolean;
}

/** Somebody of a scene in what was planned. */
export interface StagedSomebody extends PlannedPlace {
  /** It had this place already. */
  kept?: boolean;
  /** What goes somewhere with them on it. */
  aboard?: string;
}

export interface StagedPlaces {
  number: string;
  set: string | null;
  marks: StageMark[];
  frames: SceneFrames | null;
  places: StagedSomebody[];
  /** Who is in the scene, animated or placed by hand, and left there. */
  left: { who: string; actor: string }[];
  /** Names nobody plays. */
  missing: string[];
}

/** Who comes in so soon after a cut is there with it (s). */
const WITH_CUT_S = 0.6;

/** The people of a scene who are seen, with the objects that play them. */
export function sceneCast(
  doc: SceneDoc,
  scene: Pick<ScriptScene, 'characters' | 'voices'>,
): { who: string; actor: string | null }[] {
  const used = new Set<string>();
  return scene.characters
    .filter((n) => !scene.voices.includes(n) && !isNarratorName(n) && !isGroupName(n))
    .flatMap((who) => {
      const actor = roleActor(doc, who);
      if (actor && used.has(actor)) return [];
      if (actor) used.add(actor);
      return [{ who, actor }];
    });
}

/** When somebody comes in: with the picture that is cut to them, else with the sentence that says so. */
function comesWith(
  scene: ScriptScene,
  times: SceneTimes | null,
  who: string,
): { shot: string; from: number } | null {
  const beat = presenceOf(scene).comes(who);
  const at = beat === null ? undefined : times?.beats[beat]?.from;
  if (!times || at === undefined) return null;
  const shot = times.shots.find((s) => at >= s.start && at <= s.end);
  const cut = shot && at - shot.start <= WITH_CUT_S * times.fps ? shot : null;
  return { shot: cut?.id ?? '', from: ((cut?.start ?? at) - times.start) / times.fps };
}

/** The scene frame somebody comes in at who is away when the scene begins. */
const comesIn = (doc: SceneDoc, start: number, p: Pick<ScenePlace, 'from'>): number =>
  start + Math.max(1, Math.round(p.from * (doc.getScene().fps || 24)));

/** The frames at which places are keyed, in any scene. */
function stagedFrames(doc: SceneDoc): Set<number> {
  const out = new Set<number>();
  for (const { staging: s } of Object.values(doc.getFilm().scenes)) {
    if (!s || s.frame === null || s.start === null) continue;
    out.add(s.frame);
    for (const p of s.places) if (p.from > 0) out.add(comesIn(doc, s.start, p));
  }
  return out;
}

/** The frames somebody is keyed at, those of places left out. */
function ownKeys(doc: SceneDoc, id: string, paths: readonly string[], ours: ReadonlySet<number>): number[] {
  return doc
    .listFCurves(id)
    .filter((c) => c.target_type === 'object' && paths.includes(c.path))
    .flatMap((c) => c.keyframes.map((k) => k.frame).filter((f) => !ours.has(f)));
}

/** Whether nobody has moved an object yet from where new actors are put. */
function justMade(doc: SceneDoc, id: string): boolean {
  const o = doc.getObject(id);
  return !!o && Math.hypot(o.location[0], o.location[1]) < 1e-4 && !doc.listFCurves(id).length;
}

/** Whether somebody is in the scene already: animated there, on a mount, or put on a free place of its set by hand. */
function standsThere(
  doc: SceneDoc,
  scene: DeskScene,
  room: StageRoom,
  b: StageBody,
  t: SceneFrames,
  others: readonly StageBody[],
): boolean {
  const keys = ownKeys(doc, b.actor, ['location', 'scale'], stagedFrames(doc));
  if (keys.some((f) => f >= t.frame && f <= t.end)) return true;
  if (isActor(doc, b.actor) && scene.mountOf(b.actor, t.start)) return true;
  const o = doc.getObject(b.actor);
  // where an earlier scene left them is no place of this one
  if (!o || o.hide_render || doc.listFCurves(b.actor).some((c) => c.path === 'location')) return false;
  if (scene.hidden(b.actor, t.start)) return false;
  const m = scene.world(b.actor, t.start);
  const at: Vec3 = [m[12], m[13], m[14]];
  // where new actors are put, whatever is there
  if (Math.hypot(at[0], at[1]) < 1e-4) return false;
  const z = room.stand(at[0], at[1], at);
  const yaw = yawOf([-m[4], -m[5], 0]);
  if (z === null || Math.abs(z - at[2]) > 0.3 || room.taken(at, yaw, { ...b, radius: b.radius * 0.7 }))
    return false;
  return !others.some((x) => {
    const p = scene.world(x.actor, t.start);
    return x.actor !== b.actor && Math.hypot(p[12] - at[0], p[13] - at[1]) < 0.7 * (b.radius + x.radius);
  });
}

/**
 * Plans who stands where in a scene; nothing is changed. Who has a place on something that goes somewhere has it as that
 * lies for them (aboard.ts).
 */
export function planStaging(doc: SceneDoc, scene: ScriptScene, o: StageOptions): StagedPlaces {
  const info = doc.getFilm().scenes[scene.number];
  const by = new Carriers(doc, info?.set ?? null);
  if (by.none) return planOnGround(doc, scene, o);
  const at = sceneFrames(doc, scene.number)?.start ?? doc.getScene().frame_start;
  const desk = new DeskScene(doc, { physics: false });
  const given = (o.given ?? []).map((g) => (g.at ? { ...g, at: by.onBoard(desk, g.at, at) } : g));
  const has = [...(info?.staging?.places ?? []), ...given.flatMap((g) => (g.at ? [{ at: g.at }] : []))];
  return whileStill(doc, by.lying(has), () => {
    const plan = planOnGround(doc, scene, { ...o, given });
    const places = plan.places.map((p) => {
      const aboard = by.byMark(p.mark) ?? by.under(p.at);
      return aboard ? { ...p, aboard } : p;
    });
    return { ...plan, places };
  });
}

function planOnGround(doc: SceneDoc, scene: ScriptScene, o: StageOptions): StagedPlaces {
  const info = doc.getFilm().scenes[scene.number] ?? defaultSceneInfo();
  const frames = sceneFrames(doc, scene.number);
  const given = o.given ?? [];
  const out: StagedPlaces = {
    number: scene.number,
    set: info.set,
    marks: stageMarks(doc, info.set),
    frames,
    places: [],
    left: [],
    missing: [],
  };
  const cast = sceneCast(doc, scene);
  for (const g of given)
    if (!cast.some((c) => c.who === g.who)) cast.push({ who: g.who, actor: roleActor(doc, g.who) });
  const desk = new DeskScene(doc, { physics: false });
  const at = frames?.start ?? doc.getScene().frame_start;
  const bodies: StageBody[] = [];
  for (const c of cast)
    if (c.actor) bodies.push(stageBody(doc, desk, c.who, c.actor, at));
    else out.missing.push(c.who);
  if (!bodies.length) return out;

  const plays = mainMark(scene, out.marks)?.at ?? centreOf(doc, desk, info.set, at);
  const room = stageRoom(doc, desk, info.set, at, plays);
  // places found in another set are none of this one
  const keep = o.keep && (!info.staging || info.staging.set === info.set);
  const had = new Map((info.staging?.places ?? []).map((p) => [p.who, p]));
  const standing: { place: ScenePlace; body: StageBody }[] = [];
  const open: StageBody[] = [];
  for (const b of bodies) {
    const was = had.get(b.who);
    if (given.some((g) => g.who === b.who)) open.push(b);
    else if (keep && was && was.actor === b.actor) {
      standing.push({ place: was, body: b });
      out.places.push({ ...was, why: 'has this place already', kept: true });
    } else if (
      keep &&
      !was &&
      frames &&
      !o.placed?.has(b.actor) &&
      // (somebody new to a scene that has its shots comes from where the scene has them come from)
      !(o.rewritten && !o.rewritten.was(b.who) && presenceOf(scene).comes(b.who) !== null) &&
      (standsThere(doc, desk, room, b, frames, bodies) ||
        (o.rewritten?.was(b.who) && !justMade(doc, b.actor)))
    ) {
      const m = desk.world(b.actor, at);
      const place = { who: b.who, actor: b.actor, floor: null, mark: '', pose: 'stand', from: 0 };
      standing.push({
        body: b,
        place: { ...place, at: [m[12], m[13], m[14]], yaw: yawOf([-m[4], -m[5], 0]) },
      });
      out.left.push({ who: b.who, actor: b.actor });
    } else open.push(b);
  }
  const record = info.set ? readSet(doc, info.set) : null;
  const m = record ? doc.worldMatrix(record.root) : null;
  const l = m ? Math.hypot(m[4], m[5]) || 1 : 1;
  const times = sceneTimes(doc, scene);
  const comes = (who: string) => comesWith(scene, times, who);
  // places from before the scene had shots: who comes in does so with their shot
  out.places = out.places.map((p) => {
    if (p.kept && p.from > 0 && o.rewritten?.came(p.who)) {
      const { shot: _with, ...rest } = p;
      return { ...rest, from: 0, kept: false };
    }
    const enters =
      p.kept &&
      !p.shot &&
      p.from === 0 &&
      presenceOf(scene).comes(p.who) !== null &&
      !o.rewritten?.stays(p.who);
    const with_ = enters ? comes(p.who) : null;
    return with_ ? { ...p, ...with_, kept: false } : p;
  });
  const planned = planPlaces({
    scene,
    comes,
    bodies: open,
    marks: out.marks,
    room,
    audience: toAudience(m ? [-m[4] / l, -m[5] / l] : [0, -1], plays, room.camera),
    centre: centreOf(doc, desk, info.set, at),
    standing,
    given: given.map((g) => (g.at ? { ...g, at: onGround(desk, info.set, at, g.at) } : g)),
    gather: o.gather ?? null,
    distance: o.distance,
  });
  const order = new Map(cast.map((c, i) => [c.who, i]));
  out.places = [...out.places, ...planned].sort((a, b) => order.get(a.who)! - order.get(b.who)!);
  return out;
}

/** A camera this much off a set's front (degrees) is where the audience is instead. */
const OFF_FRONT_DEG = 25;

/** The way to the audience on the floor: a set's front, or the camera that shows where the scene plays. */
function toAudience(
  front: readonly [number, number],
  plays: Readonly<Vec3>,
  camera: Readonly<Vec3> | null,
): [number, number] {
  const [x, y] = camera ? [camera[0] - plays[0], camera[1] - plays[1]] : front;
  const l = Math.hypot(x, y);
  if (l < 1 || (x * front[0] + y * front[1]) / l > Math.cos((OFF_FRONT_DEG * Math.PI) / 180))
    return [...front];
  return [x / l, y / l];
}

/** The middle of a set's ground, where a scene plays that has no marks. */
function centreOf(doc: SceneDoc, desk: DeskScene, set: string | null, frame: number): Vec3 {
  const space = set ? desk.setSpace(frame, [set]) : null;
  const box = { min: [Infinity, Infinity], max: [-Infinity, -Infinity] };
  for (const o of set ? collectionMembers(doc, set) : []) {
    if (o.type !== 'MESH') continue;
    const b = desk.bounds(o.id, frame);
    for (const i of [0, 1]) {
      box.min[i] = Math.min(box.min[i], b.min[i]);
      box.max[i] = Math.max(box.max[i], b.max[i]);
    }
  }
  const [x, y] = [0, 1].map((i) => (box.max[i] >= box.min[i] ? (box.min[i] + box.max[i]) / 2 : 0));
  return [x, y, space?.groundAt(x, y) ?? 0];
}

/** A point given by hand with its feet on the ground: NaN stands for a height nobody gave. */
function onGround(desk: DeskScene, set: string | null, frame: number, at: Readonly<Vec3>): Vec3 {
  if (Number.isFinite(at[2])) return [at[0], at[1], at[2]];
  const space = desk.setSpace(frame, set ? [set] : undefined);
  return [at[0], at[1], space?.groundAt(at[0], at[1]) ?? 0];
}

// ---------------------------------------------------------------------------- keys

const NOBODY: ReadonlySet<string> = new Set();

/** Takes the keys out that the places of a scene were given; `but`: who keeps them. */
function unkeyStaging(doc: SceneDoc, s: SceneStaging, but = NOBODY): void {
  if (s.frame === null || s.start === null) return;
  for (const p of s.places) {
    if (but.has(p.actor)) continue;
    uncutActor(doc, p.actor, s.frame);
    if (p.from > 0) uncutActor(doc, p.actor, comesIn(doc, s.start, p), 'scale');
  }
  for (const id of [...s.away, ...s.back]) if (!but.has(id)) uncutActor(doc, id, s.frame, 'scale');
}

/** Keys the places of a scene as a cut at their frame; `but`: who has the keys already. */
function keyStaging(doc: SceneDoc, s: SceneStaging, but = NOBODY): void {
  if (s.frame === null || s.start === null) return;
  const places = s.places.filter((p) => !but.has(p.actor));
  for (const p of places) {
    const cut = { frame: s.frame, at: p.at, yaw: p.yaw, shown: p.from <= 0 };
    cutActor(doc, p.actor, isActor(doc, p.actor) ? { ...cut, pose: p.pose } : cut);
    if (p.from > 0) cutActor(doc, p.actor, { frame: comesIn(doc, s.start, p), shown: true });
  }
  for (const id of s.away) if (!but.has(id)) cutActor(doc, id, { frame: s.frame, shown: false });
  for (const id of s.back) if (!but.has(id)) cutActor(doc, id, { frame: s.frame, shown: true });
  settle(doc, places, s.frame);
}

/**
 * Has a scene begin `by` frames earlier, with a picture that came before its first one, as it began: who was there at
 * the cut to it, and in what pose, is so from the new first picture on. Whatever they do later stays where it is.
 */
export function openEarlier(doc: SceneDoc, number: string, by: number): void {
  const film = doc.getFilm();
  const info = film.scenes[number];
  const t = sceneFrames(doc, number);
  const s = info?.staging;
  // with free frames before the scene the cut lies in them, and stays there
  if (!t || !s || s.frame === null || s.start === null || s.frame <= t.start) return;
  for (const id of new Set([...s.places.map((p) => p.actor), ...s.away, ...s.back]))
    cutEarlier(doc, id, s.frame, t.frame);
  const later = by / (doc.getScene().fps || 24);
  const places = s.places.map((p) => (p.from > 0 ? { ...p, from: p.from + later } : p));
  const staging = { ...s, places, frame: t.frame, start: t.start };
  doc.updateFilm({ scenes: { ...film.scenes, [number]: { ...info, staging } } });
}

/** How low under its hips a body ends, as a share of its height, where that cannot be measured. */
const UNDER_HIPS = 0.07;

/** Moves those who sit so that they rest on their seats, their feet not in the floor; and things onto the ground. */
function settle(doc: SceneDoc, places: readonly ScenePlace[], frame: number): void {
  const things = places.filter((p) => !isActor(doc, p.actor) && p.from <= 0);
  if (things.length) {
    const scene = new DeskScene(doc, { physics: false });
    for (const p of things) {
      const low = scene.bounds(p.actor, frame).min[2];
      const world = scene.world(p.actor, frame);
      if (Math.abs(low - p.at[2]) > 1e-4)
        cutActor(doc, p.actor, { frame, at: [p.at[0], p.at[1], world[14] + p.at[2] - low] });
    }
  }
  const seated = places.filter((p) => p.floor !== null && isActor(doc, p.actor));
  if (!seated.length) return;
  const state = new FrameState(doc, frame);
  for (const p of seated) {
    const hips = state.boneMatrix(p.actor, 'hips')?.matrix;
    const world = state.world(p.actor);
    if (!hips || !world) continue;
    const { height } = requireActor(doc, p.actor);
    const low = underside(doc, state, p.actor, [hips[12], hips[13], hips[14]], height);
    cutActor(doc, p.actor, {
      frame,
      at: [
        world[12] + p.at[0] - hips[12],
        world[13] + p.at[1] - hips[13],
        Math.max(p.floor!, world[14] + p.at[2] - low),
      ],
    });
  }
}

/** Height of the underside of a body below its hips. */
function underside(
  doc: SceneDoc,
  state: FrameState,
  id: string,
  hips: Readonly<Vec3>,
  height: number,
): number {
  const parts: ObjectData[] = [];
  const collect = (of: string): void => {
    for (const child of doc.childIds(of)) {
      const o = doc.getObject(child);
      if (o?.type === 'MESH' && o.data) parts.push(o);
      if (o) collect(child);
    }
  };
  collect(id);
  // a skin follows the bones, parts are stiff
  const skinned = parts.some((o) => o.modifiers.some((m) => m.type === 'ARMATURE'));
  const ev = skinned ? evaluateScene(doc, state.frame, { noPhysics: true }) : null;
  const targets = parts.flatMap((o): RaycastTarget[] => {
    const mesh = ev ? ev.byId.get(o.id)?.mesh : doc.getMesh(o.data!);
    const matrix = state.world(o.id);
    return mesh && matrix ? [{ id: o.id, objectId: o.id, instancer: null, mesh, matrix }] : [];
  });
  const from: Vec3 = [hips[0], hips[1], hips[2] - 0.4 * height];
  const hit = new SceneRaycaster(targets).cast(from, [0, 0, 1], 0.4 * height);
  return hit ? hit.point[2] : hips[2] - UNDER_HIPS * height;
}

// ---------------------------------------------------------------------------- the places of the whole film

interface WantedStaging {
  number: string;
  now: SceneStaging | null;
  want: SceneStaging | null;
}

/**
 * How the places of the scenes should be keyed now: where their shots are; who is not in a scene is put away
 * in it, and comes back in the next one they are in, with a place there or without.
 */
function wantedStagings(doc: SceneDoc): WantedStaging[] {
  const film = doc.getFilm();
  const script = filmBreakdown(doc).scenes;
  const has = (id: string): boolean => doc.has('objects', id);
  const out: WantedStaging[] = [];
  const list = script.map((scene) => ({
    number: scene.number,
    here: new Set(sceneCast(doc, scene).flatMap((c) => c.actor ?? [])),
    t: sceneFrames(doc, scene.number),
  }));
  const cast = new Set([
    ...list.flatMap((s) => [...s.here]),
    ...film.cast.flatMap((r) => roleActor(doc, r.name) ?? []),
  ]);
  // scenes the script has no longer: their shots may still be there
  for (const [number, { staging }] of Object.entries(film.scenes))
    if (staging && !list.some((s) => s.number === number))
      list.push({
        number,
        here: new Set([...staging.back, ...staging.places.map((p) => p.actor)]),
        t: sceneFrames(doc, number),
      });
  const ours = stagedFrames(doc);
  /** Who was given a place in any scene: before the first one their keys hold them there, after the last one too. */
  const moved = new Set(
    list.flatMap((s) => (film.scenes[s.number]?.staging?.places ?? []).map((p) => p.actor)).filter(has),
  );
  const within = (id: string, path: string, t: SceneFrames): boolean =>
    ownKeys(doc, id, [path], ours).some((f) => f >= t.frame && f <= t.end);
  let hidden = new Set<string>();
  for (const { number, here, t: frames } of list.sort(
    (a, b) => (a.t?.frame ?? Infinity) - (b.t?.frame ?? Infinity),
  )) {
    const now = film.scenes[number]?.staging ?? null;
    const t = frames && asKeyed(frames, now);
    const places = (now?.places ?? []).filter((p) => has(p.actor)).map((p) => withShot(doc, p, t));
    const placed = new Set(places.map((p) => p.actor));
    let [away, back]: string[][] = [[], []];
    if (t) {
      // somebody the script does not name here, but who does something, stays; and where nobody was given a
      // place, only those are put away who have one in another scene
      away = [...(places.length ? cast : moved)].filter(
        (id) => !here.has(id) && !placed.has(id) && !within(id, 'location', t),
      );
      back = [...here].filter((id) => !placed.has(id) && hidden.has(id) && !within(id, 'scale', t));
      hidden = new Set([...hidden, ...away].filter((id) => !placed.has(id) && !back.includes(id)));
    }
    const want =
      places.length || back.length || away.length
        ? { set: now?.set ?? null, places, away, back, frame: t?.frame ?? null, start: t?.start ?? null }
        : null;
    out.push({ number, now, want });
  }
  return out;
}

/** Somebody who comes in with a shot does so where it begins now, or since the picture before it. */
function withShot(doc: SceneDoc, p: ScenePlace, t: SceneFrames | null): ScenePlace {
  const shots = p.shot && t ? getShots(doc) : [];
  const s = shots.find((x) => x.id === p.shot);
  if (!s) return p;
  const from = Math.max(0, (s.frame_start - t!.start) / (doc.getScene().fps || 24));
  if (from === p.from) return p;
  const at = p.from > 0 ? comesIn(doc, t!.start, p) : t!.start;
  const unseen =
    at <= s.frame_start &&
    !shots.some((x) => x.enabled && x.id !== s.id && x.frame_end >= at && x.frame_start < s.frame_start);
  return unseen ? p : { ...p, from };
}

const alike = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** Numbers of the scenes whose places are not keyed as they should be: their shots were moved, or their cast changed. */
export function outdatedStagings(doc: SceneDoc): string[] {
  if (!Object.values(doc.getFilm().scenes).some((s) => s.staging)) return [];
  return wantedStagings(doc)
    .filter((w) => !alike(w.now && inOrder(w.now), w.want && inOrder(w.want)))
    .map((w) => w.number);
}

/** A place, and a staging, with its fields and lists in one order, to compare. */
const placeInOrder = (p: ScenePlace) => [p.who, p.actor, p.at, p.yaw, p.floor, p.mark, p.pose, p.from];
const inOrder = (s: SceneStaging) => [
  s.set,
  s.frame,
  s.start,
  [...s.away].sort(),
  [...s.back].sort(),
  s.places.map(placeInOrder),
];

/** Who was given a place just now that is not keyed yet, by scene; the others of these scenes have their keys. */
type FreshPlaces = ReadonlyMap<string, ReadonlySet<string>>;

/** Who of a scene has the keys already that they should have: others came into it, or are away in it now. */
function keyedRight({ now, want }: WantedStaging, fresh = NOBODY): Set<string> {
  if (!now || !want || now.frame === null) return new Set();
  if (now.frame !== want.frame || now.start !== want.start) return new Set();
  const same = (p: ScenePlace) =>
    !fresh.has(p.actor) &&
    want.places.some((x) => x.actor === p.actor && alike(placeInOrder(p), placeInOrder(x)));
  return new Set([
    ...now.places.filter(same).map((p) => p.actor),
    ...now.away.filter((id) => want.away.includes(id)),
    ...now.back.filter((id) => want.back.includes(id)),
  ]);
}

/** Keys the places of all scenes as they should be; the numbers of the scenes that changed. */
export function refreshStaging(doc: SceneDoc, fresh: FreshPlaces = new Map()): string[] {
  if (!Object.values(doc.getFilm().scenes).some((s) => s.staging)) {
    tieAboard(doc);
    return [];
  }
  const changed = wantedStagings(doc).filter(
    (w) => fresh.has(w.number) || !alike(w.now && inOrder(w.now), w.want && inOrder(w.want)),
  );
  const stay = new Map(changed.map((w) => [w.number, keyedRight(w, fresh.get(w.number))]));
  whileStill(doc, lyingFor(doc, changed), () => {
    for (const w of changed) if (w.now) unkeyStaging(doc, w.now, stay.get(w.number));
    const film = doc.getFilm();
    const scenes = { ...film.scenes };
    for (const w of changed) scenes[w.number] = withStaging(scenes[w.number] ?? defaultSceneInfo(), w.want);
    if (changed.length) doc.updateFilm({ scenes });
    for (const w of changed) if (w.want) keyStaging(doc, w.want, stay.get(w.number));
  });
  tieAboard(doc);
  return changed.map((w) => w.number);
}

/** What carries somebody in some scenes, where it lies for them. */
function lyingFor(doc: SceneDoc, scenes: readonly WantedStaging[]): LyingThings {
  const sets = new Map<string | null, Carriers>();
  return new Map(
    scenes.flatMap(({ now, want }) =>
      [now, want].flatMap((s) => {
        if (!s?.places.length) return [];
        let by = sets.get(s.set);
        if (!by) sets.set(s.set, (by = new Carriers(doc, s.set)));
        return by.none ? [] : [...by.lying(s.places)];
      }),
    ),
  );
}

function withStaging(info: FilmSceneInfo, staging: SceneStaging | null): FilmSceneInfo {
  const { staging: _gone, ...rest } = info;
  return staging ? { ...rest, staging } : rest;
}

/** Gives a scene new places, not keyed yet (null: none); refreshStaging keys them. `kept`: who keeps their keys. */
function replacePlaces(
  doc: SceneDoc,
  number: string,
  set: string | null,
  places: readonly ScenePlace[],
  kept = NOBODY,
): void {
  const film = doc.getFilm();
  const info = film.scenes[number] ?? defaultSceneInfo();
  const was = info.staging;
  const not = (list: readonly string[]) => list.filter((id) => !places.some((p) => p.actor === id));
  const next: SceneStaging =
    was && kept.size
      ? { ...was, set, places: [...places], away: not(was.away), back: not(was.back) }
      : { set, places: [...places], away: [], back: [], frame: null, start: null };
  if (was) unkeyStaging(doc, was, kept.size ? new Set([...kept, ...next.away, ...next.back]) : kept);
  doc.updateFilm({
    scenes: { ...film.scenes, [number]: withStaging(info, places.length ? next : null) },
  });
}

/** Gives the scenes the places that were planned for them, and keys them; `gently`: only those nobody had yet. */
export function writeStaging(doc: SceneDoc, plans: readonly StagedPlaces[], gently = false): void {
  const fresh = new Map<string, Set<string>>();
  for (const p of plans) {
    const kept = new Set(gently ? p.places.flatMap((x) => (x.kept ? [x.actor] : [])) : []);
    if (kept.size)
      fresh.set(p.number, new Set(p.places.flatMap((x) => (kept.has(x.actor) ? [] : [x.actor]))));
    replacePlaces(
      doc,
      p.number,
      p.set,
      p.places.map(({ who, actor, at, yaw, floor, mark, pose, from, shot }) => ({
        who,
        actor,
        at,
        yaw,
        floor,
        mark,
        pose,
        from,
        ...(shot ? { shot } : {}),
      })),
      kept,
    );
  }
  refreshStaging(doc, fresh);
}

/** Forgets the places of a scene, with their keys; false when it has none. */
export function clearStaging(doc: SceneDoc, number: string): boolean {
  if (!doc.getFilm().scenes[number]?.staging) return false;
  replacePlaces(doc, number, null, []);
  refreshStaging(doc);
  return true;
}

/**
 * Places for shots made from the script: in each scene, those of its people who are not there yet are placed;
 * without marks to stand on only where people would stand in each other. Places given before are keyed where
 * the shots are now. `rewritten`: scenes that had their shots when their script was changed; who was there keeps
 * their keys.
 */
export function stageForShots(
  doc: SceneDoc,
  scenes: readonly ScriptScene[],
  rewritten?: (scene: ScriptScene) => Rewritten,
): StagedPlaces[] {
  const plans: StagedPlaces[] = [];
  const placed = new Set<string>();
  const everybody = new Set(doc.getFilm().cast.flatMap((r) => roleActor(doc, r.name) ?? []));
  for (const scene of scenes) for (const c of sceneCast(doc, scene)) if (c.actor) everybody.add(c.actor);
  for (const scene of scenes) {
    const set = doc.getFilm().scenes[scene.number]?.set ?? null;
    if (!sceneFrames(doc, scene.number)) continue;
    if (everybody.size < 2 && !(set && stageMarks(doc, set).length)) continue;
    const plan = planStaging(doc, scene, { keep: true, placed, rewritten: rewritten?.(scene) });
    if (plan.places.some((p) => !p.kept)) plans.push(plan);
    for (const p of plan.places) placed.add(p.actor);
  }
  writeStaging(doc, plans, !!rewritten);
  return plans;
}

/**
 * Has those who come into scenes do so with the shots as they are, after these were planned anew: whom `found` tells
 * of, whose places were found and not given, and who came in with a shot. refreshStaging keys them.
 */
export function comeWithShots(
  doc: SceneDoc,
  scenes: readonly ScriptScene[],
  found: (scene: string, who: string) => boolean,
): void {
  for (const scene of scenes) {
    const { staging } = doc.getFilm().scenes[scene.number] ?? {};
    if (!staging) continue;
    const times = sceneTimes(doc, scene);
    const places = staging.places.map((p) => {
      const now = p.shot || found(scene.number, p.who) ? comesWith(scene, times, p.who) : null;
      if (!now || (now.from === p.from && now.shot === (p.shot ?? ''))) return p;
      const { shot: _before, ...rest } = p;
      return { ...rest, from: now.from, ...(now.shot ? { shot: now.shot } : {}) };
    });
    if (places.some((p, i) => p !== staging.places[i])) replacePlaces(doc, scene.number, staging.set, places);
  }
}

/** The way somebody faces, in degrees as the desk counts them: 0 towards −Y, 90 towards +X. */
export const facingDeg = (yaw: number): number =>
  Math.round((Math.atan2(Math.sin(yaw), Math.cos(yaw)) * 1800) / Math.PI) / 10;
