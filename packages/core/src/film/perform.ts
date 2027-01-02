import { setStanceEvents, stanceEvents } from '../clips/act/posture';
import { habitOf } from '../desk/characters/habit';
import { bodyOfScene } from './manner';
import { isActor } from '../desk/characters';
import { isHumanoidKind } from '../desk/characters/kinds';
import { requireActor, type ActorMeta } from '../desk/characters/rig';
import { DeskScene } from '../desk/layout';
import { defaultSceneInfo } from '../doc/film-defaults';
import { IN_HAND_M } from './perform-hands';
import type { SceneDoc } from '../doc/scene-doc';
import type { SceneActing, ScenePlace } from '../doc/types';
import { swarmBox, swarmLamp, swarmOf, type SwarmData } from '../fx/swarm';
import { whileStill } from '../eval/still';
import { emittersOf } from '../fx/tracks';
import type { Mat4, Vec3 } from '../math/types';
import { transformPoint3 } from '../math/vec3';
import { ContentHash } from '../util/content-hash';
import { Carriers, carriedBy, tieAboard, worldFrom } from './aboard';
import { filmBreakdown } from './breakdown';
import { clearSceneFollow } from '../clips/follow-track';
import { doorPlace } from '../clips/act/door';
import { togetherPlace } from '../clips/act/together';
import { toldOfScene } from './directions';
import { clipFor, clipNamed, poseOf, STANCE_OF } from './perform-clips';
import { planPerformance } from './perform-plan';
import { tableBefore, tableHeights } from './perform-table';
import { lineWords } from './spoken-words';
import type { ActingFault, SceneDirection } from '../doc/film-types';
import type { Act, LateAct, NotActed, Performer, PerformThing } from './perform-stage';
import { DOOR_DEG, PerformWriter } from './perform-write';
import {
  changesIn,
  clearSpan,
  doneInSpan,
  dropUnused,
  sceneSpan,
  workInScene,
  type SceneSpan,
} from './scene-keys';
import type { ScriptScene } from './scenes';
import { sceneTimes, type SceneTimes } from './scene-times';
import { heardLines, type HeardLine } from './script-lines';
import { sunOfScene } from './scene-set';
import { headNoun, wholeOf } from './script-words';
import { fitsWords, isCalled, mainMark } from './stage-marks';
import type { StageThing } from './stage-plan';
import { floorOf, stageRoom } from './stage-room';
import { thingBox, thingNamed } from './stage-shots';
import { stageMarks } from './set-marks';
import { sceneCast, stageBody } from './staging';
import { filmTimeline } from './timeline';

/*
 * Has the people of a script scene act it: what perform-plan.ts plans becomes walks, clips, looks, expressions and
 * lip-sync on the characters (perform-write.ts), as keys anybody can change afterwards. What was written is marked
 * in the scene (FilmSceneInfo.acting): whoever was animated or changed by hand keeps what they do.
 */

/** How the scene is acted. */
export interface PerformOptions {
  /** Whoever was animated by hand acts anew as well. */
  replace: boolean;
  /** Only these people, by the script's names (absent: everybody). */
  who?: readonly string[];
  /** false: nothing is written. */
  apply: boolean;
  /** The version of the acting (absent: the one that counts in this scene). */
  take?: number;
  /** What its people were told (absent: what is kept with the scene). */
  directions?: readonly SceneDirection[];
  /** Lines are when a sound says them; false: when the shots have them (while shots are being made). */
  heard?: boolean;
}

export interface PerformedScene {
  number: string;
  /** First and last frame of its shots. */
  start: number;
  end: number;
  acts: Act[];
  not: NotActed[];
  late: LateAct[];
  /** By the place of a sentence among the scene's: the seconds its people need for it, where that is known. */
  needs: Map<number, number>;
  /** By the place of a sentence with a way: the seconds after its beginning at which they are there. */
  arrives: Map<number, number>;
  /** Who is in the scene, by the script's names, with the objects that play them. */
  cast: { who: string; actor: string }[];
  /** Who was left as they are, and why. */
  left: { who: string; why: string }[];
  faults: ActingFault[];
}

/** The parts of an earlier performance whose keys nobody has touched since. */
export function untouchedActing(
  doc: SceneDoc,
  acting: SceneActing | undefined,
  span: SceneSpan,
): Set<string> {
  const parts = acting?.parts ?? [];
  return new Set(parts.filter((p) => doneInSpan(doc, p.object, span) === p.mark).map((p) => p.object));
}

/** Plans, and unless told otherwise writes, how a scene is acted; null while it has no shots. */
export function performScene(doc: SceneDoc, scene: ScriptScene, o: PerformOptions): PerformedScene | null {
  const info = doc.getFilm().scenes[scene.number];
  const by = new Carriers(doc, info?.set ?? null);
  if (by.none) return performOnGround(doc, scene, o);
  const places = info?.staging?.places ?? [];
  const span = sceneSpan(doc, scene.number);
  // as they see it who are on what goes somewhere: that lies still, and the world goes about it
  const desk = new DeskScene(doc, { physics: false });
  const sails = span && worldFrom(desk, by, places, span.from, span.to);
  const out = whileStill(doc, by.lying(places), () => performOnGround(doc, scene, o, by, sails));
  if (out && o.apply) tieAboard(doc);
  return out;
}

/** What everybody of a scene is aboard of, and where a point of the world is for them at a frame. */
type Sails = { on: string; world(frame: number): Mat4 } | null;

function performOnGround(
  doc: SceneDoc,
  scene: ScriptScene,
  o: PerformOptions,
  by: Carriers | null = null,
  sails: Sails = null,
): PerformedScene | null {
  const heard = o.heard === false ? new Map<number, HeardLine>() : heardLines(doc, scene);
  const times = sceneTimes(doc, scene, heard);
  const span = sceneSpan(doc, scene.number);
  if (!times || !span) return null;
  const out: PerformedScene = {
    number: scene.number,
    start: times.start,
    end: times.end,
    acts: [],
    not: [],
    late: [],
    needs: new Map(),
    arrives: new Map(),
    cast: [],
    left: [],
    faults: [],
  };
  const info = doc.getFilm().scenes[scene.number];
  const ours = untouchedActing(doc, info?.acting, span);
  /** Whether what an object does in the scene may be written anew; else why not. */
  const kept = (id: string): string | null => {
    if (o.replace || ours.has(id) || doneInSpan(doc, id, span) === null) return null;
    return info?.acting?.parts.some((p) => p.object === id)
      ? 'was changed by hand since'
      : 'is animated already';
  };

  const desk = new DeskScene(doc, { physics: false });
  const people: Performer[] = [];
  const metas = new Map<string, ActorMeta>();
  /** Those whose acts are written. */
  const plays = new Set<string>();
  for (const { who, actor } of sceneCast(doc, scene)) {
    const asked = !o.who || o.who.includes(who);
    if (!actor || !isActor(doc, actor)) {
      if (asked)
        out.left.push({ who, why: actor ? 'is played by a thing, not an actor' : 'nobody plays them' });
      continue;
    }
    const why = kept(actor);
    if (asked && why) out.left.push({ who, why });
    else if (asked) plays.add(who);
    const meta = requireActor(doc, actor);
    metas.set(who, meta);
    const place = info?.staging?.places.find((p) => p.actor === actor);
    const aboard = place && by ? (by.byMark(place.mark) ?? by.under(place.at)) : null;
    if (asked) out.cast.push({ who, actor });
    people.push({ ...performerOf(doc, desk, who, meta, times, place), ...(aboard && { aboard }) });
  }
  const sets = info?.set ? [info.set] : undefined;
  const solid = (frame: number) => desk.setSpace(frame, sets);
  const mood = bodyOfScene(info?.mood ?? '');
  const asked = toldOfScene(scene, o.directions ?? info?.directions ?? [], times);
  const plan = planPerformance({
    scene,
    times,
    people,
    ...placeOf(doc, desk, scene, info?.set ?? null, times, ours, sails),
    sun: sunOfScene(doc, scene.number),
    mood,
    clip: (who, verb, rest, stance) => clipFor(isHumanoidKind(metas.get(who)!.kind), verb, rest, stance),
    door: (id, who, from, how) =>
      doorPlace(doc, metas.get(who)!.id, id, times.start, from, { ...how, angle: DOOR_DEG }),
    meet: (who, other, what, from, to) =>
      togetherPlace(doc, metas.get(who)!.id, metas.get(other)!.id, what, times.start, from, to),
    seed: scene.number,
    take: o.take ?? info?.take ?? 1,
    direction: asked.direction,
    told: asked.told,
    named: clipNamed,
    words: (l, t) => lineWords(doc, l.text, t, heard.get(l.index)?.strip ?? null, times.fps),
    table: (who, at, yaw, stance) => {
      const p = people.find((x) => x.who === who);
      const rays = p && solid(times.start);
      if (!rays) return false;
      const { height } = p;
      const arm = { shoulder: 0.11 * height, arm: 0.31 * height };
      return !!tableBefore(rays, { at, yaw, height, ...arm, ...tableHeights(at, height, stance === 'sit') });
    },
  });
  /** Things that stay as they are. */
  const stays = new Set<string>();
  const moved = (a: Act): string | null =>
    a.type === 'HOLD' || a.type === 'FLY' ? a.thing : a.type === 'DOOR' ? a.door : null;
  for (const a of plan.acts) {
    const thing = plays.has(a.who) ? moved(a) : null;
    if (!thing || stays.has(thing)) continue;
    const why = kept(thing);
    if (!why) continue;
    stays.add(thing);
    out.left.push({ who: 'what' in a ? a.what : a.who, why });
  }
  out.acts = plan.acts.filter(
    (a) => plays.has(a.who) && !stays.has(moved(a) ?? '') && (a.type !== 'TOGETHER' || plays.has(a.with)),
  );
  out.not = plan.not;
  for (const d of asked.lost)
    out.not.push({
      text: (d.line ?? d.beat)!.text,
      frame: times.start,
      why: `direction ${d.id} is about words the script does not have any more`,
    });
  out.late = plan.late;
  out.needs = plan.needs;
  out.arrives = plan.arrives;
  if (!o.apply || !plays.size) return out;

  const parts = new Map<string, string>();
  for (const p of people) if (plays.has(p.who)) parts.set(p.actor, p.who);
  for (const a of out.acts) if (moved(a)) parts.set(moved(a)!, a.who);
  doc.transact(() => {
    const before = (info?.acting?.parts ?? []).filter((p) => plays.has(p.who) && ours.has(p.object));
    const ids = [...new Set([...parts.keys(), ...before.map((p) => p.object)])];
    for (const id of ids) clearSpan(doc, id, span);
    for (const id of ids) dropUnused(doc, id);
    const restore = workInScene(doc, ids, span);
    const spoken = (line: number) => heard.get(line)?.strip ?? null;
    const writer = new PerformWriter(doc, times, span, spoken, out.faults, scene.number, mood, (frame) => {
      const space = solid(frame);
      return space ?? { cast: () => null };
    });
    const mine = (p: Performer) => out.acts.filter((a) => a.who === p.who);
    const cast = people.filter((p) => plays.has(p.who));
    writer.bodies(
      cast.map((p) => ({ p, meta: metas.get(p.who)! })),
      out.acts,
    );
    writer.things(
      out.acts.flatMap((a) => {
        const p = cast.find((x) => x.who === a.who);
        return p && (a.type === 'HOLD' || a.type === 'FLY') ? [{ p, a }] : [];
      }),
      out.acts,
    );
    // eyes and faces once everybody is where they are
    for (const p of cast) writer.face(p, mine(p));
    writer.pin();
    restore();
    const faults = [
      ...(info?.acting?.faults ?? []).filter((f) => f.who && !plays.has(f.who)),
      ...out.faults,
      ...out.not.map((n) => ({ ...n, who: '' })),
    ].sort((a, b) => a.frame - b.frame);
    record(doc, scene.number, {
      made_from: actingMadeFrom(doc, scene, times),
      parts: [
        ...(info?.acting?.parts ?? []).filter((p) => !plays.has(p.who) && !parts.has(p.object)),
        ...[...parts].map(([object, who]) => ({ who, object, mark: doneInSpan(doc, object, span) ?? '' })),
      ],
      touches: [
        ...(info?.acting?.touches ?? []).filter((t) => !plays.has(t.who)),
        ...writer.touches.sort((a, b) => a.frame - b.frame),
      ],
      ...(faults.length ? { faults } : {}),
    });
  });
  return out;
}

function record(doc: SceneDoc, number: string, acting: SceneActing | null): void {
  const { scenes } = doc.getFilm();
  const { acting: _before, ...info } = scenes[number] ?? defaultSceneInfo();
  doc.updateFilm({ scenes: { ...scenes, [number]: acting ? { ...info, acting } : info } });
}

/**
 * Takes back what the people of a scene were made to do, where nobody has changed it since: its shots are about to be
 * others. They stand where they began. The answer: whose acting is gone.
 */
export function clearActing(doc: SceneDoc, number: string): string[] {
  const { acting } = doc.getFilm().scenes[number] ?? {};
  const span = acting && sceneSpan(doc, number);
  if (!span) return [];
  const ours = untouchedActing(doc, acting, span);
  if (!ours.size) return [];
  doc.transact(() => {
    clearSceneFollow(doc, number);
    for (const id of ours) {
      clearSpan(doc, id, span);
      const o = doc.getObject(id);
      if (o)
        setStanceEvents(
          doc,
          id,
          stanceEvents(o).filter((e) => e.scene !== number),
        );
    }
    for (const id of ours) dropUnused(doc, id);
    const parts = acting.parts.filter((p) => !ours.has(p.object));
    const touches = acting.touches?.filter((t) => !ours.has(t.object));
    record(doc, number, parts.length ? { ...acting, parts, ...(touches ? { touches } : {}) } : null);
  });
  return [...new Set(acting.parts.flatMap((p) => (ours.has(p.object) ? [p.who] : [])))];
}

/** Somebody as the scene finds them. */
function performerOf(
  doc: SceneDoc,
  desk: DeskScene,
  who: string,
  meta: ActorMeta,
  times: SceneTimes,
  place?: Pick<ScenePlace, 'at' | 'yaw' | 'floor' | 'pose' | 'from'>,
): Performer {
  const m = desk.world(meta.id, times.start);
  const stance = place ? (STANCE_OF[place.pose] ?? 'stand') : 'stand';
  const usual = poseOf(isHumanoidKind(meta.kind), stance);
  return {
    ...stageBody(doc, desk, who, meta.id, times.start),
    face: !!meta.film,
    habit: habitOf(meta).walk,
    at: place ? [...place.at] : [m[12], m[13], m[14]],
    yaw: place?.yaw ?? Math.atan2(-m[4], m[5]),
    floor: place?.floor ?? null,
    stance,
    ...(place && place.pose !== usual ? { pose: place.pose } : {}),
    frame: place && place.from > 0 ? times.start + Math.round(place.from * times.fps) : null,
  };
}

/** How far over the ground an effect is looked at that is all around the viewer (fireflies, snow), in metres. */
const AROUND_M = 1.1;

/** The box round a box that is carried elsewhere. */
function boxFrom(by: Mat4, b: { min: Vec3; max: Vec3 }): { min: Vec3; max: Vec3 } {
  const corners = [0, 1, 2, 3, 4, 5, 6, 7].map((k) =>
    transformPoint3(by, [0, 1, 2].map((i) => (k & (1 << i) ? b.max[i] : b.min[i])) as Vec3),
  );
  const side = (f: (...v: number[]) => number) =>
    [0, 1, 2].map((i) => f(...corners.map((c) => c[i]))) as Vec3;
  return { min: side(Math.min), max: side(Math.max) };
}

/** Whether two readings are of one thing: by its object, else by where it is. */
const sameThing = (a: PerformThing, b: PerformThing): boolean => {
  const [x, y] = [a.id ?? a.touch, b.id ?? b.touch];
  return x && y ? x === y : a.label === b.label && a.min.every((v, i) => Math.abs(v - b.min[i]) < 0.05);
};

/** The set of a scene as its people find it: marks, room, and the things the script calls by a word. */
function placeOf(
  doc: SceneDoc,
  desk: DeskScene,
  scene: ScriptScene,
  set: string | null,
  times: SceneTimes,
  /** What the scene's people were made to move before: it goes nowhere by itself. */
  ours: ReadonlySet<string>,
  sails: Sails,
) {
  const marks = stageMarks(doc, set);
  const room = stageRoom(doc, desk, set, times.start, mainMark(scene, marks)?.at ?? null);
  const objects = doc.listObjects().filter((x) => x.type === 'MESH' && !x.hide_render);
  const boxAt = (id: string, from: number, to: number) => {
    const box = thingBox(desk, id, { ...times.shots[0], frame_start: from, frame_end: to });
    return box?.min.every(Number.isFinite) ? box : null;
  };
  /** Where something that goes about by itself is at a frame, undefined for what stands still in this scene. */
  const goes = (id: string): PerformThing['moves'] => {
    if (sails && !carriedBy(doc, id, sails.on))
      return (frame) => {
        const box = boxAt(id, frame, frame);
        return box && { ...boxFrom(sails.world(frame), box), id };
      };
    const span = ours.has(id) ? [0, 0] : desk.motionSpan(id);
    const still = span && !(span[0] < span[1] && span[0] < times.end && span[1] > times.start);
    return still
      ? undefined
      : (frame) => {
          const box = boxAt(id, frame, frame);
          return box && { min: box.min, max: box.max, id };
        };
  };
  const deck = sails && desk.bounds(sails.on, times.start);
  /** Whether a piece of the set no object stands for is not on what goes somewhere with everybody. */
  const ashore = (t: StageThing): boolean =>
    !!deck &&
    [0, 1].some((i) => (t.min[i] + t.max[i]) / 2 < deck.min[i] || (t.min[i] + t.max[i]) / 2 > deck.max[i]);
  const passes =
    (t: StageThing): PerformThing['moves'] =>
    (frame) => ({ ...boxFrom(sails!.world(frame), t), id: null });
  /** How far what carries everybody goes: as far as the world goes about its ends. */
  const carries =
    (t: StageThing): PerformThing['carries'] =>
    (from, to) => {
      const [was, is] = [from, to].map((f) => sails!.world(f));
      return Math.max(
        ...[t.min, t.max].map((c) => {
          const [a, b] = [transformPoint3(was, c), transformPoint3(is, c)];
          return Math.hypot(...a.map((v, i) => v - b[i]));
        }),
      );
    };
  const thing = (t: StageThing, id: string | null): PerformThing => {
    const small = Math.max(...[0, 1, 2].map((i) => t.max[i] - t.min[i])) < IN_HAND_M;
    const moves = id ? goes(id) : ashore(t) ? passes(t) : undefined;
    // what stands still is looked at in its middle, what moves where it is
    const follow = id && (small || moves || doc.listFCurves(id).length) ? id : null;
    const touch = id ? { touch: id } : {};
    if (sails && id === sails.on) return { ...t, id, ...touch, small, carries: carries(t) };
    const changes = (from: number, to: number) => !!id && !ours.has(id) && changesIn(doc, id, from, to);
    return { ...t, id: follow, ...touch, small, changes, ...(moves && { moves }) };
  };
  /** A swarm of lights: eyes follow the lamp that goes with it. */
  const swarm = (id: string, label: string, s: SwarmData): PerformThing => {
    const moves = (frame: number) => {
      const m = desk.world(id, frame);
      const box = swarmBox(s, frame, times.fps);
      const [a, b] = [transformPoint3(m, box.min), transformPoint3(m, box.max)];
      const side = (f: (...v: number[]) => number) => [0, 1, 2].map((i) => f(a[i], b[i])) as Vec3;
      return { min: side(Math.min), max: side(Math.max), id: swarmLamp({ swarm: s }) };
    };
    const first = moves(times.start);
    return { label, ...first, floor: first.min[2], small: false, effect: true, moves };
  };
  const fitsHand = (id: string): boolean => {
    const box = boxAt(id, times.start, times.start);
    const size = box ? Math.max(...[0, 1, 2].map((i) => box.max[i] - box.min[i])) : 0;
    // (a mark has a name and no body)
    return size > 0 && size < IN_HAND_M;
  };
  /** What somebody made and named so: an object, or an effect. `small`: a thing for the hand alone. */
  const named = (word: string, small = false): PerformThing[] => {
    const id = thingNamed(doc, word, set, scene.number, small ? fitsHand : undefined);
    if (!id || desk.isActor(id)) return [];
    const o = doc.getObject(id)!;
    const lights = swarmOf(o);
    if (lights) return [swarm(id, o.name, lights)];
    const effect = emittersOf(o).length > 0;
    const box = boxAt(id, times.start, times.end);
    const m = desk.world(id, times.start);
    const at: Vec3 = [m[12], m[13], m[14]];
    if (!box)
      return [
        {
          label: o.name,
          min: at,
          max: [at[0], at[1], at[2] + 2 * AROUND_M],
          floor: at[2],
          id: null,
          small: false,
          effect,
        },
      ];
    // (on what goes somewhere the ground is not what they stand on)
    const space = sails ? null : desk.setSpace(times.start, set ? [set] : undefined);
    const floor = space ? floorOf(space, box.min, box.max) : box.min[2];
    const t = thing({ label: o.name, min: box.min, max: box.max, floor }, id);
    return [effect ? { ...t, effect } : t];
  };
  const found = new Map<string, PerformThing[]>();
  const all = (word: string): PerformThing[] => {
    let hit = found.get(word);
    if (!hit) {
      hit = (room.things?.(word) ?? []).map((t) =>
        thing(t, objects.find((x) => x.name === t.label && isCalled(x.name, word) === 2)?.id ?? null),
      );
      // what somebody made and named so is there next to what the set has of that kind
      const add = (more: readonly PerformThing[]): void => {
        const known = hit!;
        hit = [...known, ...more.filter((t) => !known.some((x) => sameThing(x, t)))];
      };
      add(named(word));
      // the lantern on its post is not the one somebody carries
      if (hit.length && !hit.some((t) => t.small && t.id)) add(named(word, true));
      found.set(word, hit);
    }
    return hit;
  };
  const far = (t: PerformThing, p: Readonly<Vec3>): number =>
    Math.hypot((t.min[0] + t.max[0]) / 2 - p[0], (t.min[1] + t.max[1]) / 2 - p[1]);
  return {
    marks,
    room,
    things: (what: string, near: Readonly<Vec3>): PerformThing[] => {
      const own = all(headNoun(what));
      const whole = own.length ? null : wholeOf(what);
      return [...(whole ? all(headNoun(whole)) : own)].sort(
        (a, b) => fitsWords(b.label, what) - fitsWords(a.label, what) || far(a, near) - far(b, near),
      );
    },
  };
}

/** A mark of what a scene's acting is made from. */
export function actingMadeFrom(doc: SceneDoc, scene: ScriptScene, times: SceneTimes): string {
  const info = doc.getFilm().scenes[scene.number];
  const hash = new ContentHash()
    .value(scene.beats.map((b) => b.text))
    .value(scene.lines.map((l) => [l.speaker, l.parenthetical, l.text]))
    .value([times.start, times.end, times.beats, times.lines, times.shots.map((s) => [s.start, s.end])])
    .value([
      info?.set ?? null,
      (info?.staging?.places ?? []).map((p) => [p.actor, p.at, p.yaw, p.pose, p.from]),
    ]);
  // (a scene nobody was directed in counts as it did before there were directions)
  if (info?.directions?.length || (info?.take ?? 1) > 1)
    hash.value([
      info?.take ?? 1,
      (info?.directions ?? []).map(({ paused: _paused, note: _note, ...d }) => d),
    ]);
  return hash.digest();
}

/** Numbers of the scenes whose script, shots or places changed since their people were told to act. */
export function outdatedActing(doc: SceneDoc): string[] {
  const { scenes } = doc.getFilm();
  if (!Object.values(scenes).some((s) => s.acting)) return [];
  const film = filmTimeline(doc);
  return filmBreakdown(doc).scenes.flatMap((scene) => {
    const { acting } = scenes[scene.number] ?? {};
    const times = acting && sceneTimes(doc, scene, heardLines(doc, scene, film));
    return times && actingMadeFrom(doc, scene, times) !== acting.made_from ? [scene.number] : [];
  });
}

/**
 * Changes the cut without touching what people do at its frames (a trim, a shot parted in two): a scene that was
 * acted by its script, shots and places before still counts as such.
 */
export function leavingActing<T>(doc: SceneDoc, change: () => T): T {
  if (!Object.values(doc.getFilm().scenes).some((s) => s.acting)) return change();
  const before = new Set(outdatedActing(doc));
  const out = change();
  markActing(doc, before);
  return out;
}

/**
 * Marks the acting of all scenes but those in `outdated` as made from what they are made from now. `parts` gives
 * what each of them does, in all scenes, as it is to be kept.
 */
export function markActing(
  doc: SceneDoc,
  outdated: ReadonlySet<string>,
  parts: (scene: string, parts: SceneActing['parts']) => SceneActing['parts'] = (_, p) => p,
): void {
  const { scenes } = doc.getFilm();
  const film = filmTimeline(doc);
  const next = { ...scenes };
  for (const scene of filmBreakdown(doc).scenes) {
    const info = scenes[scene.number];
    if (!info?.acting) continue;
    const times = outdated.has(scene.number) ? null : sceneTimes(doc, scene, heardLines(doc, scene, film));
    const acting = {
      ...info.acting,
      ...(times && { made_from: actingMadeFrom(doc, scene, times) }),
      parts: parts(scene.number, info.acting.parts),
    };
    if (acting.made_from !== info.acting.made_from || acting.parts !== info.acting.parts)
      next[scene.number] = { ...info, acting };
  }
  if (Object.keys(next).some((n) => next[n] !== scenes[n])) doc.updateFilm({ scenes: next });
}

/** Numbers of the scenes with shots of people in which nobody does anything yet. */
export function scenesWithoutActing(doc: SceneDoc, scenes: readonly ScriptScene[]): string[] {
  return scenes.flatMap((scene) => {
    const span = sceneSpan(doc, scene.number);
    const actors = span ? sceneCast(doc, scene).flatMap((c) => c.actor ?? []) : [];
    const people = actors.filter((id) => isActor(doc, id));
    return people.length && people.every((id) => doneInSpan(doc, id, span!) === null) ? [scene.number] : [];
  });
}
