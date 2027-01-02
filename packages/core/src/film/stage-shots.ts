import type { SceneDoc } from '../doc/scene-doc';
import { CHARACTER_PART_PROP } from '../character/parts';
import type { Mat4, Vec3 } from '../math/types';
import { transformPoint3 } from '../math/vec3';
import type { DeskAngle, DeskFraming, ShotData, ShotPlan, TransitionData } from '../doc/types';
import { ROOT_COLLECTION_ID } from '../doc/types';
import { defaultTransition } from '../doc/film-defaults';
import { lyingInShots, tieCamera } from '../desk/aboard';
import { jumpCut } from '../desk/checks';
import { freeAmount, outsideIn } from '../desk/free-view';
import { movingFrames } from '../desk/moving';
import {
  boxCenter,
  DeskScene,
  deskProp,
  inPicture,
  projectPoint,
  viewFromPose,
  type Box,
  type CameraView,
} from '../desk/layout';
import {
  crossesLine,
  goesAside,
  linePointsAt,
  lineOfAction,
  lineOfShot,
  looksAway,
  type LineOfAction,
} from '../desk/line';
import {
  addDeskCamera,
  applyCameraMove,
  movePoseAt,
  prepareDeskCamera,
  type CameraPose,
} from '../desk/moves';
import { DESK_PROPS } from '../desk/props';
import { isActor } from '../desk/characters/index';
import { hiddenBehind } from '../desk/stand';
import { getDeskSettings, getShots, newShotId, setDeskSettings, setShots } from '../desk/shots';
import {
  ANGLE_DEG,
  COMPOSED_THREE_QUARTER_DEG,
  COVERAGE_FIGURE_M,
  DESK_SENSOR_WIDTH_MM,
  FOLLOW_MOVES,
  FRAMING_TABLE,
  GOES_M,
  NEAR_FRAMINGS,
  inTheOpen,
  lineSide,
  shotSamples,
} from '../desk/solver';
import { SceneEvaluator } from '../eval/evaluate';
import { keptFrom, ownScenes } from '../eval/shot-scene';
import { whileStill } from '../eval/still';
import { effectBody } from '../fx/seen';
import { swarmBox, swarmOf, type SwarmData } from '../fx/swarm';
import { emittersOf } from '../fx/tracks';
import { collectionAncestry } from '../instancing/collections';
import type { OperatorContext } from '../operators/context';
import { filmSolve, solveShotCameras } from '../operators/desk-shots';
import { listSets, readSet } from '../sets/write';
import type { CoverageShot, ShotPurpose } from './coverage';
import type { ScriptBeat } from './beats';
import { aboardOf, cameraRide, Carriers, carrierOfShot, rideOn } from './aboard';
import { actorNamed } from './breakdown';
import { markCamera } from './camera-mark';
import { presenceOf } from './going';
import { sceneTimes } from './scene-times';
import type { ScriptScene } from './scenes';
import { sunOfScene } from './scene-set';
import { headNoun, scriptWords } from './script-words';
import { isOverhead, isSun, isVast, openness, outlook, skyView, sunView, vastSpot } from './outlook';
import { levelled, lyingOff, movedTo, spotCarriers, stageMarks } from './set-marks';
import { headingMark, isCalled, type StageMark } from './stage-marks';

/*
 * From a plan in names and seconds (coverage.ts) to shots of the scene: who plays the names, which
 * object is the thing in capitals, which scene frames, and a camera for each shot whose people stand in
 * the scene. The cameras are the desk's (operators/desk-shots.ts solveShotCameras); this module only
 * tells it which of its angles keeps to the scene's side of the line, and where in the frame a face
 * needs room to look into.
 */

/** What a planned shot shows, as objects of the scene. */
export interface StagedCast {
  /** Actors in the order of the plan's names. */
  actors: string[];
  /** Names nobody plays, or whose actor is not in the scene at that frame. */
  absent: string[];
  /** The object that is the thing the shot shows, null without one. */
  thing: string | null;
}

/** The actor object that plays a character: as cast, else the actor of its name. */
export function roleActor(doc: SceneDoc, name: string): string | null {
  const role = doc.getFilm().cast.find((r) => r.name.toUpperCase() === name.toUpperCase());
  if (role?.actor && doc.has('objects', role.actor)) return role.actor;
  return actorNamed(doc, name);
}

const NOISE = new Set(['a', 'an', 'the', 'his', 'her', 'its', 'their', 'of', 'on', 'in', 'at', 'to']);
const wordsOf = (text: string): string[] =>
  scriptWords(text.replace(/[_.\d]+/g, ' '))
    .map((w) => w.word.toLowerCase().replace(/['’]s$/, ''))
    .filter((w) => w && !NOISE.has(w));

/** After what a thing is, where it is: 'the hollow behind the tower' is no tower. */
const WHERE_IT_IS =
  /\s+(?:behind|beside|before|in front of|next to|near|under|beneath|below|above|over|between|among|by|at|on|in|from|with)\s+/i;

/**
 * The object the script means by a thing: 'the PAPER BOAT' is 'Paper Boat', 'Boat.002' or a landmark
 * labelled 'paper boat'. `set`: the set of its scene: an object of it is preferred, and those of other sets
 * do not show there. `scene`: the script scene: what was made for it is preferred, what is kept to others is not
 * there. What is only named after its set (the walls of a living room) is not what is called so: that is the place.
 * `fits`: what alone will do. Null when none fits.
 */
export function thingNamed(
  doc: SceneDoc,
  thing: string,
  set: string | null = null,
  scene?: string,
  fits?: (id: string) => boolean,
): string | null {
  const want = wordsOf(thing);
  if (!want.length) return null;
  // 'a box of flour' is a box; 'the glass of the lamp' is part of one
  const what = thing.split(WHERE_IT_IS)[0].replace(/\s+of\s+(?!(?:the|an?|his|her|its|their)\s).*$/i, '');
  const last = wordsOf(what).pop() ?? want[want.length - 1];
  const sets = doc.getFilm().sets.filter((id) => doc.getCollection(id));
  const named = new Map(sets.map((id) => [id, new Set(wordsOf(doc.getCollection(id)!.name))]));
  const roots = new Set(listSets(doc).map((r) => r.root));
  const objects = doc.listObjects();
  const byId = new Map(objects.map((o) => [o.id, o]));
  let best: { id: string; score: number } | null = null;
  for (const o of objects) {
    if (o.type === 'CAMERA' || o.type === 'LIGHT' || o.hide_render || roots.has(o.id)) continue;
    // the apron somebody wears is none to take
    if (o.custom_props?.[CHARACTER_PART_PROP]) continue;
    if (scene !== undefined && keptFrom(byId, o.id, scene)) continue;
    const label = deskProp(o, DESK_PROPS.label) ?? '';
    const has = new Set([...wordsOf(o.name), ...wordsOf(label)]);
    // 'the fire' is the fireplace where nothing else is called so
    const same = has.has(last);
    // a boat shed has the word, and is a shed
    const is = [o.name, label].some((n) => isCalled(n.replace(/[_.\d]+/g, ' ').trim(), last) === 2);
    if (!same && !is) continue;
    const own = sets.length ? collectionAncestry(doc, o.collection).find((id) => named.has(id)) : undefined;
    if (own && set && own !== set) continue;
    const told = want.filter((w) => has.has(w));
    const place = own ? named.get(own)! : null;
    if (
      place &&
      same &&
      told.every((w) => place.has(w)) &&
      (has.size > told.length || has.size === place.size)
    )
      continue;
    // a part of a model is no thing of its own when the whole one fits as well
    const score =
      (told.length + (same ? 0 : 0.5)) * 4 -
      (has.size - told.length) * 0.5 -
      (is ? 0 : 3) -
      (o.parent ? 1 : 0) +
      (own && own === set ? 1 : 0) +
      (scene !== undefined && ownScenes(o)?.includes(scene) ? 1 : 0);
    if ((!best || score > best.score) && (!fits || fits(o.id))) best = { id: o.id, score };
  }
  return best?.id ?? null;
}

/** Whether a script's words mean the place itself: 'the living room' in the set, or the scene, of that name. */
function isPlace(doc: SceneDoc, words: string, set: string | null, place: string): boolean {
  const want = wordsOf(words);
  const names = [place, (set && doc.getCollection(set)?.name) || ''].map((n) => new Set(wordsOf(n)));
  return want.length > 0 && names.some((has) => want.every((w) => has.has(w)));
}

/** What a shot of a thing is to show, when no object is called so and it is not the place itself; else null. */
export function missingThing(
  doc: SceneDoc,
  s: Pick<ShotData, 'subjects'>,
  plan: Pick<ShotPlan, 'purpose' | 'who' | 'what'>,
  o: { set: string | null; place: string; scene?: string },
): string | null {
  if (plan.purpose !== 'INSERT' || !plan.what || s.subjects.some((id) => !isActor(doc, id))) return null;
  return thingNamed(doc, plan.what, o.set, o.scene) || isPlace(doc, plan.what, o.set, o.place)
    ? null
    : plan.what;
}

function inCollection(doc: SceneDoc, id: string, set: string): boolean {
  const seen = new Set<string>();
  for (let cur: string | null = id; cur && cur !== ROOT_COLLECTION_ID && !seen.has(cur);) {
    if (cur === set) return true;
    seen.add(cur);
    cur = doc.getCollection(cur)?.parent ?? null;
  }
  return false;
}

/** Who and what of a plan is in the scene. `scene`: a reading of it, `frame`: when, `number`: the script scene. */
export function castPlan(
  doc: SceneDoc,
  plan: Pick<ShotPlan, 'who' | 'what'>,
  o: { set?: string | null; scene?: DeskScene; frame?: number; number?: string } = {},
): StagedCast {
  const out: StagedCast = { actors: [], absent: [], thing: null };
  for (const name of plan.who) {
    const id = roleActor(doc, name);
    const away = !!id && !!o.scene && (doc.getObject(id)!.hide_render || o.scene.hidden(id, o.frame ?? 0));
    if (!id || away) out.absent.push(name);
    else if (!out.actors.includes(id)) out.actors.push(id);
  }
  if (plan.what) out.thing = thingNamed(doc, plan.what, o.set ?? null, o.number);
  return out;
}

/** Shots of one script scene, to be put in the cut and in the scene's timeline. */
export interface StagedScene {
  number: string;
  /** The scene's action, as the plan counts it. */
  beats: readonly Pick<ScriptBeat, 'text'>[];
  plan: readonly CoverageShot[];
  /** First scene frame. */
  start: number;
  names: readonly string[];
  /** The ids of its shots, when they have any (else new ones). */
  ids?: readonly string[];
}

/** Frames of planned shots: their ends are rounded from the scene's start, so nothing adds up. */
export function planFrames(plan: readonly CoverageShot[], fps: number): { start: number; frames: number }[] {
  const out: { start: number; frames: number }[] = [];
  let t = 0;
  let at = 0;
  for (const p of plan) {
    t += p.seconds;
    const end = Math.max(at + 1, Math.round(t * fps));
    out.push({ start: at, frames: end - at });
    at = end;
  }
  return out;
}

const PURPOSES: Readonly<Record<CoverageShot['purpose'], string>> = {
  ESTABLISH: 'Establishing shot',
  MASTER: 'Master',
  TWO_SHOT: 'Two-shot',
  OVER_SHOULDER: 'Over the shoulder',
  SINGLE: 'Single',
  REACTION: 'Reaction',
  INSERT: 'Insert',
  POV: 'Point of view',
  ACTION: 'Action',
};

/** A planned shot in words, for its notes. */
export function describePlan(p: Pick<ShotPlan, 'purpose' | 'who' | 'what' | 'text'>): string {
  const who = p.who.join(' and ');
  const shows = [who, p.what && p.purpose !== 'ESTABLISH' ? p.what : ''].filter(Boolean).join(', ');
  const purpose = PURPOSES[p.purpose as CoverageShot['purpose']] ?? 'Shot';
  return `${purpose}${shows ? ` (${shows})` : ''}. ${p.text}`.trim().slice(0, 2000);
}

/** A plan's transition in film frames, an even number of them. */
export function planTransition(p: CoverageShot, fps: number): TransitionData | null {
  if (!p.transition) return null;
  return {
    ...defaultTransition(p.transition.type),
    length: Math.max(2, Math.round((p.transition.seconds * fps) / 2) * 2),
    color: p.transition.color,
  };
}

/** The shots of a planned scene, without cameras, and what the film knows of each. */
export function shotsOfPlan(
  s: StagedScene,
  fps: number,
): { shot: ShotData; plan: ShotPlan; transition: TransitionData | null; planned: CoverageShot }[] {
  const frames = planFrames(s.plan, fps);
  return s.plan.map((p, i) => ({
    planned: p,
    transition: planTransition(p, fps),
    plan: {
      purpose: p.purpose,
      who: [...p.who],
      what: p.what,
      text: p.text,
      lines: p.lines.map((l) => ({
        line: l.line,
        speaker: l.speaker,
        text: l.text,
        frame: Math.round(l.at * fps),
        length: Math.max(1, Math.round(l.length * fps)),
        skip: Math.round(l.skip * fps),
      })),
      beats: p.beats.map((b) => ({
        beat: b.beat,
        text: s.beats[b.beat]?.text ?? '',
        frame: Math.round(b.at * fps),
        length: Math.max(1, Math.round(b.length * fps)),
      })),
      ...(p.caption ? { caption: p.caption } : {}),
    },
    shot: {
      id: s.ids?.[i] ?? newShotId(),
      name: s.names[i],
      enabled: true,
      camera: null,
      frame_start: s.start + frames[i].start,
      frame_end: s.start + frames[i].start + frames[i].frames - 1,
      notes: describePlan(p),
      framing: p.framing,
      angle: p.angle === 'toward' ? null : p.angle,
      height: p.height,
      move: p.move,
      lens_mm: null,
      subjects: [],
      layout: [],
      // the action goes on over the cuts of a scene
      continuity: i ? 'continuous' : 'cut',
      pre_roll: 0,
      external: null,
    },
  }));
}

/** What the effects of a scene take up while a shot shows them, by object and frames. */
const effectBoxes = new WeakMap<DeskScene, Map<string, Box | null>>();
/** When in a shot an effect is looked at: it may begin in it, or burst and be gone. */
const EFFECT_LOOKS = [0.2, 0.5, 0.8];
const framesLooked = (s: Pick<ShotData, 'frame_start' | 'frame_end'>): number[] => {
  const long = s.frame_end - s.frame_start;
  return long > 0
    ? [...new Set(EFFECT_LOOKS.map((u) => Math.round(s.frame_start + u * long)))]
    : [s.frame_start];
};

/** Empties shown so stand for the room they show: a part of something larger, by its own name. */
const SHOWN_ROOM: ReadonlySet<string> = new Set(['SPHERE', 'CUBE']);

/** The room the lights of a swarm fly through in a shot. */
function swarmRoom(
  scene: DeskScene,
  id: string,
  lights: SwarmData,
  s: Pick<ShotData, 'frame_start' | 'frame_end'>,
): Box {
  const fps = scene.doc.getScene().fps || 24;
  const room: Box = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] };
  for (const f of framesLooked(s)) {
    const m = scene.world(id, f);
    const { min, max } = swarmBox(lights, f, fps);
    for (let k = 0; k < 8; k++) {
      const p = transformPoint3(m, [
        k & 1 ? max[0] : min[0],
        k & 2 ? max[1] : min[1],
        k & 4 ? max[2] : min[2],
      ]);
      for (let a = 0; a < 3; a++) {
        room.min[a] = Math.min(room.min[a], p[a]);
        room.max[a] = Math.max(room.max[a], p[a]);
      }
    }
  }
  return room;
}

/**
 * The room a thing takes up in a shot: its geometry, the particles of its effect (a fire, a splash), the lights of a
 * swarm, or the sphere or cube an empty is shown as. Null for an effect that is all around the viewer (rain, fireflies) or shows
 * nothing then.
 */
export function thingBox(
  scene: DeskScene,
  id: string,
  s: Pick<ShotData, 'id' | 'frame_start' | 'frame_end'>,
): Box | null {
  const { doc } = scene;
  const box = scene.bounds(id, s.frame_start);
  const o = doc.getObject(id);
  if (!o || box.max.some((v, a) => v - box.min[a] > 0.001)) return box;
  const lights = swarmOf(o);
  if (lights) return swarmRoom(scene, id, lights, s);
  if (!emittersOf(o).length) {
    if (o.type !== 'EMPTY' || !SHOWN_ROOM.has(o.empty_display_type)) return box;
    const m = scene.world(id, s.frame_start);
    const half = [0, 1, 2].map((a) => o.empty_display_size * Math.hypot(m[a], m[a + 4], m[a + 8]));
    const side = (k: number): Vec3 => [0, 1, 2].map((a) => m[12 + a] + k * half[a]) as Vec3;
    return { min: side(-1), max: side(1) };
  }
  let known = effectBoxes.get(scene);
  if (!known) effectBoxes.set(scene, (known = new Map()));
  const key = `${id}:${s.frame_start}:${s.frame_end}`;
  if (!known.has(key)) {
    const eye = new SceneEvaluator(doc);
    known.set(
      key,
      effectBody(
        framesLooked(s).map((f) => eye.evaluate(f, { forRender: true, shot: s.id })),
        id,
      ),
    );
  }
  return known.get(key)!;
}

/**
 * Where somebody or something is at a frame of a shot, as something to look at: a face, the middle of a thing, or of
 * what an effect shows then (a swarm is where its lights are); one that shows nothing then, where it is in the shot.
 */
export function lookedAt(
  scene: DeskScene,
  id: string,
  frame: number,
  s: Pick<ShotData, 'id' | 'frame_start' | 'frame_end'>,
): Vec3 | null {
  if (isActor(scene.doc, id)) return scene.subject(id, frame)?.eyes ?? null;
  const box =
    thingBox(scene, id, { id: s.id, frame_start: frame, frame_end: frame }) ??
    thingBox(scene, id, { id: s.id, frame_start: frame, frame_end: Math.max(frame, s.frame_end) }) ??
    thingBox(scene, id, s);
  if (box?.min.every(Number.isFinite)) return boxCenter(box);
  const m = scene.world(id, frame);
  return [m[12], m[13], m[14]];
}

/**
 * Where that lies in the picture of a camera, in shares from the left and from the top (outside of 0 to 1: beside the
 * picture); null when nobody sees it: behind the camera, away in the scene, no such camera.
 */
export function placeInPicture(
  scene: DeskScene,
  camera: string,
  id: string,
  frame: number,
  s: Pick<ShotData, 'id' | 'frame_start' | 'frame_end'>,
): [number, number] | null {
  const eye = scene.camera(camera, frame);
  const at = eye && lookedAt(scene, id, frame, s);
  if (!at) return null;
  const p = projectPoint(eye, at);
  return p.depth > 0 && Number.isFinite(p.x) && Number.isFinite(p.y) ? [(p.x + 1) / 2, (1 - p.y) / 2] : null;
}

/** Metres of the scene a picture must be high to hold a whole thing with some air round it. */
export function heightOfBox(b: Box): number {
  const wide = Math.hypot(b.max[0] - b.min[0], b.max[1] - b.min[1]) / 1.6;
  const size = Math.max(wide, b.max[2] - b.min[2]) * 1.65;
  return Number.isFinite(size) ? Math.max(0.12, size) : FRAMING_TABLE.insert.coverage_m;
}

/** The size of a shot of something so large: a table fills an insert's frame, a ship is a wide shot. */
const framingOfHeight = (high: number): DeskFraming =>
  high <= 2.4 ? 'insert' : high <= 7 ? 'wide' : 'extreme_wide';

/** The size of a shot that shows a thing of the script whole; null when no object is it. */
export function framingOfThing(
  scene: DeskScene,
  thing: string,
  set: string | null,
  number?: string,
): DeskFraming | null {
  const { doc } = scene;
  const id = thingNamed(doc, thing, set, number);
  // how large an effect is shows when its shot is there
  if (!id || scene.isActor(id)) return null;
  const o = doc.getObject(id)!;
  if (emittersOf(o).length || swarmOf(o)) return null;
  return framingOfHeight(heightOfBox(scene.bounds(id, doc.getScene().frame_start)));
}

/** The crown of somebody who lies is no higher over their chest than this (a share of their height standing). */
const LYING = 0.12;

/** Turned farther from the camera than this, a face is no more seen (degrees). */
const FACE_LOST_DEG = 85;

/**
 * The three-quarter angle of one figure that keeps to the scene's side of the line, or, without a line,
 * that lies on the side its partner is on; and where in the picture its face leaves room to look into. With
 * `frames`, a near picture's, round from where the face looks at most of them.
 */
export function towardAngle(
  scene: DeskScene,
  id: string,
  partner: string | null,
  frame: number,
  line: { a: readonly number[]; b: readonly number[]; side: 1 | -1 } | null,
  frames: readonly number[] = [],
): { angle: DeskAngle; place: number } {
  const s = scene.subject(id, frame);
  if (!s) return { angle: 'three_quarter_left', place: 0.5 };
  const other = partner ? scene.subject(partner, frame) : null;
  const [fx, fy] = scene.looks(id, frames) ?? s.facing;
  const turned = (deg: number): [number, number] => {
    const r = (deg * Math.PI) / 180;
    return [fx * Math.cos(r) - fy * Math.sin(r), fx * Math.sin(r) + fy * Math.cos(r)];
  };
  const score = (deg: number): number => {
    const [dx, dy] = turned(deg);
    const at = [s.feet[0] + dx * 2, s.feet[1] + dy * 2, 1.5] as [number, number, number];
    let v = 0;
    if (line) v += lineSide(line.a as never, line.b as never, at) === line.side ? 10 : 0;
    if (other) {
      const [ox, oy] = [other.feet[0] - s.feet[0], other.feet[1] - s.feet[1]];
      const l = Math.hypot(ox, oy);
      if (l > 0.05) v += (dx * ox + dy * oy) / l;
    }
    // else from the front of the set, where its light and its open side are
    return v - dy * 0.1;
  };
  // who lies is seen from the side, not over the soles of the feet
  if (s.posed && s.head[2] - s.chest[2] < LYING * s.stature)
    return { angle: score(90) >= score(-90) ? 'profile_left' : 'profile_right', place: 0.5 };
  const left = score(COMPOSED_THREE_QUARTER_DEG) >= score(-COMPOSED_THREE_QUARTER_DEG);
  /** How far from the camera at an angle the face is turned at most over the shot (degrees). */
  const turnedAway = (deg: number): number => {
    const [dx, dy] = turned(deg);
    const off = frames.map((f) => {
      const look = scene.looks(id, [f]);
      return look ? (Math.acos(Math.max(-1, Math.min(1, look[0] * dx + look[1] * dy))) * 180) / Math.PI : 0;
    });
    return Math.max(0, ...off);
  };
  // who turns the head away in the shot is filmed from the front, when that keeps more of the face
  const most = turnedAway(left ? COMPOSED_THREE_QUARTER_DEG : -COMPOSED_THREE_QUARTER_DEG);
  if (most > FACE_LOST_DEG && turnedAway(0) < most - 15) return { angle: 'front', place: left ? 0.55 : 0.45 };
  // seen from its left, a figure looks to the left of the picture
  return { angle: left ? 'three_quarter_left' : 'three_quarter_right', place: left ? 0.58 : 0.42 };
}

/** So often a shot is looked at to choose its angle. */
const FACES_AT = 9;
/** Past the lens so far, a face begins to be lost (degrees); at a right angle half of it is, from behind all. */
const FACE_WHOLE_DEG = 55;
/** The angles somebody may be filmed from, and how much each is liked when they show as much. */
const LIKED: readonly (readonly [DeskAngle, number])[] = [
  ['three_quarter_left', 0.25],
  ['three_quarter_right', 0.25],
  ['front', 0.05],
  ['profile_left', 0],
  ['profile_right', 0],
  ['back', -0.15],
];

/** How far from where a shot finds somebody it leaves them, on the floor. */
function wayIn(scene: DeskScene, id: string, s: Pick<ShotData, 'frame_start' | 'frame_end'>): Vec3 {
  const [a, b] = [scene.subject(id, s.frame_start), scene.subject(id, s.frame_end)];
  return a && b && !a.hidden && !b.hidden ? [b.feet[0] - a.feet[0], b.feet[1] - a.feet[1], 0] : [0, 0, 0];
}

/**
 * The angles for a picture of somebody alone who moves in it, the best first: what sees most of the face over the
 * whole shot, wherever they go and turn; of what sees as much, the side of the line, where the partner is, and
 * where the scene is seen from (`audience`, a way on the floor).
 */
export function anglesOver(
  scene: DeskScene,
  id: string,
  s: Pick<ShotData, 'frame_start' | 'frame_end' | 'framing' | 'move'>,
  o: {
    partner?: string | null;
    line?: { a: readonly number[]; b: readonly number[]; side: 1 | -1 } | null;
    audience?: readonly [number, number] | null;
  } = {},
): DeskAngle[] {
  const seen = Array.from({ length: FACES_AT }, (_, i) =>
    Math.round(s.frame_start + ((s.frame_end - s.frame_start) * i) / (FACES_AT - 1)),
  ).flatMap((f) => {
    const x = scene.subject(id, f);
    return x && !x.hidden ? [x] : [];
  });
  if (!seen.length) return LIKED.map(([a]) => a);
  const way = wayIn(scene, id, s);
  const goes = Math.hypot(way[0], way[1]);
  const [fx, fy] = goes >= GOES_M ? [way[0] / goes, way[1] / goes] : seen[0].facing;
  const quarter = goes >= GOES_M ? ANGLE_DEG.three_quarter_left! : COMPOSED_THREE_QUARTER_DEG;
  // as the solver places it: before the middle of where they are, as far off as the picture is wide
  const [x0, x1, y0, y1] = [
    Math.min(...seen.map((x) => x.feet[0])),
    Math.max(...seen.map((x) => x.feet[0])),
    Math.min(...seen.map((x) => x.feet[1])),
    Math.max(...seen.map((x) => x.feet[1])),
  ];
  const { coverage_m, lens_mm } = FRAMING_TABLE[s.framing ?? 'full'];
  const tan = DESK_SENSOR_WIDTH_MM / 2 / lens_mm / scene.aspect;
  const off = Math.max((coverage_m * (seen[0].stature / COVERAGE_FIGURE_M)) / 2 / tan, goes);
  const follows = !!s.move && FOLLOW_MOVES.has(s.move);
  const other = o.partner ? scene.subject(o.partner, s.frame_start) : null;
  const score = ([angle, liked]: readonly [DeskAngle, number]): number => {
    const deg = ANGLE_DEG[angle]!;
    const r =
      ((Math.abs(deg) === ANGLE_DEG.three_quarter_left ? Math.sign(deg) * quarter : deg) * Math.PI) / 180;
    const [dx, dy] = [fx * Math.cos(r) - fy * Math.sin(r), fx * Math.sin(r) + fy * Math.cos(r)];
    const lost = seen.reduce((n, x) => {
      const [cx, cy] = follows
        ? [dx * off, dy * off]
        : [(x0 + x1) / 2 + dx * off - x.feet[0], (y0 + y1) / 2 + dy * off - x.feet[1]];
      const look = x.face ?? x.facing;
      const l = Math.hypot(cx, cy) * Math.hypot(look[0], look[1]) || 1;
      const past = (Math.acos(Math.max(-1, Math.min(1, (look[0] * cx + look[1] * cy) / l))) * 180) / Math.PI;
      return n + Math.max(0, past - FACE_WHOLE_DEG) / (180 - FACE_WHOLE_DEG) / seen.length;
    }, 0);
    let v = liked - 3 * lost - dy * 0.05;
    const at = [seen[0].feet[0] + dx * 2, seen[0].feet[1] + dy * 2, 1.5] as [number, number, number];
    if (o.line) v += lineSide(o.line.a as never, o.line.b as never, at) === o.line.side ? 10 : 0;
    if (other) {
      const [px, py] = [other.feet[0] - seen[0].feet[0], other.feet[1] - seen[0].feet[1]];
      v += (0.3 * (dx * px + dy * py)) / (Math.hypot(px, py) || 1);
    }
    if (o.audience) v += 0.3 * (dx * o.audience[0] + dy * o.audience[1]);
    return v;
  };
  return LIKED.map((x) => ({ angle: x[0], v: score(x) }))
    .sort((a, b) => b.v - a.v)
    .map((x) => x.angle);
}

/** Metres on the floor between two subjects (Infinity when one is not there). */
function distance(scene: DeskScene, a: string, b: string, frame: number): number {
  const p = scene.subject(a, frame);
  const q = scene.subject(b, frame);
  if (!p || !q || p.hidden || q.hidden) return Infinity;
  return Math.hypot(p.feet[0] - q.feet[0], p.feet[1] - q.feet[1]);
}

// ---------------------------------------------------------------------------- the place

/** A place of a set a camera shows it from. */
export interface CameraSpot {
  name: string;
  pose: CameraPose;
  /** Size of the shot it is meant for. */
  shot: string;
  note: string;
  /** The object it belongs to. */
  on?: string;
}

/**
 * The camera places a set came with (set.create), as the set stands now; with `seen`, those that belong to something
 * that goes somewhere where they are at that frame: on it, or beside it, where they do not rock with it.
 */
export function setCameraSpots(
  doc: SceneDoc,
  set: string | null,
  seen?: { scene: DeskScene; frame: number },
): CameraSpot[] {
  const record = set && doc.getCollection(set) ? readSet(doc, set) : null;
  if (!record) return [];
  const carrier = spotCarriers(doc, record.root);
  const gone = new Map<string, (at: Vec3) => Mat4 | null>();
  const by = (on: string): ((at: Vec3) => Mat4 | null) => {
    if (!seen) {
      const off = lyingOff(doc, on);
      return () => off;
    }
    const whole = movedTo(doc, on, seen.scene.world(on, seen.frame));
    const level = levelled(doc, on, whole);
    const { min, max } = seen.scene.bounds(on, seen.frame);
    return (at) => {
      const p = transformPoint3(whole, at);
      return [0, 1].every((i) => p[i] > min[i] - 0.3 && p[i] < max[i] + 0.3) ? whole : level;
    };
  };
  return record.spots.flatMap((s) => {
    if (s.kind !== 'camera' || !s.look) return [];
    const on = carrier(s.on);
    if (on && !gone.has(on)) gone.set(on, by(on));
    const m = on ? gone.get(on)!(s.at) : null;
    const at = (p: Vec3): Vec3 => (m ? transformPoint3(m, p) : p);
    return [
      {
        name: s.name,
        pose: { position: at(s.at), target: at(s.look), lens: s.lens ?? 32 },
        shot: s.shot ?? 'WIDE',
        note: s.note,
        ...(on ? { on } : {}),
      },
    ];
  });
}

/**
 * Whether a shot shows its place only because the thing it is to show was not there yet, and it is now: its
 * camera still stands where stageCameras put it then.
 */
export function thingHasCome(doc: SceneDoc, s: ShotData, set: string | null): boolean {
  const { plan, scene: number } = doc.getShotFilm(s.id);
  if (plan?.purpose !== 'INSERT' || !s.camera || s.subjects.some((id) => !isActor(doc, id))) return false;
  const thing = thingNamed(doc, plan.what, set, number);
  if (!thing) return false;
  const scene = new DeskScene(doc);
  const at = scene.camera(s.camera, s.frame_start)?.position;
  const spots = at ? setCameraSpots(doc, set, { scene, frame: s.frame_start }) : [];
  const unmoved = spots.some((v) => Math.hypot(...v.pose.position.map((p, i) => p - at![i])) < 0.02);
  return unmoved && !!thingBox(scene, thing, s);
}

/** How a place is shown each time it is established anew. */
const PLACE_VIEWS = ['WIDE', 'HIGH', 'LOW', 'REVERSE'];
/** … for something in it that is all around: weather, fireflies. */
const AROUND_VIEWS = ['LOW', 'WIDE', 'REVERSE', 'HIGH'];
/** … for a thing the script shows and nobody has made. */
const DETAIL_VIEWS = ['DETAIL', 'LOW', 'REVERSE', 'MEDIUM', 'WIDE', 'HIGH'];

/** What a place is shown with its sky for, and its horizon. */
const OF_SKY =
  /\b(?:sky|stars?|moon|sun(?:rise|set)?|clouds?|lightning|thunder\w*|storm|rainbow|aurora|comet)\b/i;
const OF_HORIZON = /\b(?:sea|ocean|horizon|distance|far (?:off|out|away))\b/i;
/** How a place is shown then: not from above. */
const SKY_VIEWS = ['WIDE', 'REVERSE', 'LOW', 'MEDIUM', 'HIGH'];

/** The camera places of a set for a picture of its sky or its horizon: the farther they see, the sooner. */
function farSpots(scene: DeskScene, spots: readonly CameraSpot[], text: string, frame: number): CameraSpot[] {
  const rank = (v: CameraSpot): number => SKY_VIEWS.indexOf(v.shot);
  const far = (v: CameraSpot): number => {
    if (!OF_HORIZON.test(text)) return 0;
    const [x, y] = [0, 1].map((i) => v.pose.target[i] - v.pose.position[i]);
    const l = Math.hypot(x, y);
    return l < 0.1 ? 0 : Math.round(3 * openness(scene, v.pose.position, [x / l, y / l], v.pose.lens, frame));
  };
  return spots
    .filter((v) => rank(v) >= 0)
    .map((v) => ({ v, far: v.shot === 'HIGH' ? -1 : far(v) }))
    .sort((a, b) => b.far - a.far || rank(a.v) - rank(b.v))
    .map(({ v }) => v);
}

/** The least of the picture's height somebody would take standing, to be seen doing something. */
const SEEN_DOING = 0.13;
/** How far from the middle of the picture (its half) they may be then. */
const LOOKED_AT = 0.62;

/** How much of a picture's height somebody would take standing; 0 where they are not seen from the chest up. */
function figureIn(scene: DeskScene, pose: CameraPose, id: string, frame: number, margin = 0.95): number {
  const p = scene.subject(id, frame);
  if (!p || p.hidden) return 0;
  const view = viewFromPose(pose.position, pose.target, pose.lens, scene.aspect);
  const chest = projectPoint(view, p.chest);
  if (![projectPoint(view, p.eyes), chest].every((x) => inPicture(x, 0.95) && Math.abs(x.x) <= margin))
    return 0;
  const rays = scene.viewRays(frame);
  const hips = p.feet.map((v, i) => (v + p.chest[i]) / 2) as Vec3;
  if (hiddenBehind(rays, pose.position, [p.eyes, p.chest])) return 0;
  if (hiddenBehind(rays, pose.position, [p.head, p.chest, hips])) return 0;
  return p.stature / (2 * chest.depth * view.tanV);
}

/** Points of a body: how far down from the eyes to the feet. */
const BODY_PARTS = [0, 0.2, 0.45, 0.72, 1] as const;
/** More of somebody than this is not behind crates, when another side shows them better by so much. */
const COVERED_MOST = 0.22;
const COVERED_LESS = 0.15;

/** How much of what a shot shows of somebody stands behind the set (0–1), over its length. */
function coveredShare(scene: DeskScene, s: ShotData, id: string): number {
  let [all, covered] = [0, 0];
  for (const f of new Set([s.frame_start, Math.round((s.frame_start + s.frame_end) / 2), s.frame_end])) {
    const p = scene.subject(id, f);
    const v = s.camera ? scene.camera(s.camera, f) : null;
    if (!p || p.hidden || !v) continue;
    const rays = scene.viewRays(f);
    for (const down of BODY_PARTS) {
      const at = p.eyes.map((e, i) => e + (p.feet[i] - e) * down) as Vec3;
      if (!inPicture(projectPoint(v, at), 1)) continue;
      all++;
      if (hiddenBehind(rays, v.position, [at])) covered++;
    }
  }
  return all ? covered / all : 0;
}

/** Somebody this tall, standing where a scene plays, is seen well enough at this share of a picture's height. */
const SOMEBODY_M = 1.6;
const SEEN_WELL = 0.13;

/** Whether a picture shows somebody who stands at a place, less than `aside` (of its half) from its middle. */
export function showsPlace(
  scene: DeskScene,
  v: CameraView,
  at: Readonly<Vec3>,
  aside: number,
  frame: number,
) {
  const chest: Vec3 = [at[0], at[1], at[2] + 0.7 * SOMEBODY_M];
  const p = projectPoint(v, chest);
  if (!(p.depth > 0.5 && Math.abs(p.x) < aside && Math.abs(p.y) < 0.8)) return false;
  if (SOMEBODY_M / (2 * p.depth * v.tanV) < SEEN_WELL) return false;
  return !hiddenBehind(scene.viewRays(frame), v.position, [chest]);
}

/**
 * The place the shot `s` shows its set from: the first way no other shot of the film shows it, in which those
 * of `people` are seen doing what they do. Null when they are in none. `there`: the ways that show the part of
 * the set the scene's heading names: they come first, and rather one of them again than another. `order`: the
 * kinds of views in the order they are tried, null for the spots as they come.
 */
function placeSpot(
  scene: DeskScene,
  spots: readonly CameraSpot[],
  s: ShotData,
  people: readonly string[],
  chosen: readonly CameraSpot[],
  order: readonly string[] | null = PLACE_VIEWS,
  there: readonly CameraSpot[] = [],
): CameraSpot | null {
  const seen = (order ? order.flatMap((v) => spots.filter((x) => x.shot === v)) : [...spots]).filter((v) =>
    people.every((id) => figureIn(scene, v.pose, id, s.frame_start, LOOKED_AT) >= SEEN_DOING),
  );
  const best = seen.filter((v) => there.includes(v));
  const views = best.length ? best : seen;
  const taken = getShots(scene.doc).flatMap((x) => {
    const c = x.camera && x.id !== s.id ? scene.camera(x.camera, x.frame_start) : null;
    return c ? [c.position] : [];
  });
  taken.push(...chosen.map((x) => x.pose.position));
  const free = views.find((v) =>
    taken.every((p) => Math.hypot(...p.map((x, i) => x - v.pose.position[i])) > 0.3),
  );
  return free ?? views[0] ?? null;
}

/** Shows the place from one of its set's own camera places; the shot is about those of `people` who show in it. */
function placeView(
  ctx: OperatorContext,
  scene: DeskScene,
  s: ShotData,
  spot: CameraSpot,
  people: readonly string[],
): void {
  const { pose } = spot;
  const amount = freeAmount(scene, s, pose);
  // a camera that moves in leaves out who stands at the edge
  const last = s.move ? movePoseAt(pose, s.move, 1, scene.aspect, amount) : pose;
  s.subjects = people.filter((id) => [pose, last].every((p) => figureIn(scene, p, id, s.frame_start) > 0));
  prepareDeskCamera(ctx.doc, s.camera!, s.id);
  applyCameraMove(ctx.doc, s.camera!, s.move, {
    frame_start: s.frame_start,
    frame_end: s.frame_end,
    amount,
    moving: movingFrames(ctx.doc, s),
    seed: s.id,
    subjects: s.subjects,
    start: pose,
  });
}

// ---------------------------------------------------------------------------- things

/** How much stands before what a camera shows: 0 nothing; a piece of the set counts more than somebody passing. */
const hidden = (r: {
  blocked?: unknown;
  occluded: readonly { frames: readonly number[]; body_frames: readonly number[] }[];
}): number =>
  (r.blocked ? 100 : 0) + r.occluded.reduce((n, x) => n + x.frames.length + 0.5 * x.body_frames.length, 0);

/** The angles to film from when something stands before the planned one, the best first. */
const OTHER_ANGLES: readonly (DeskAngle | null)[] = [
  null,
  'three_quarter_left',
  'three_quarter_right',
  'profile_left',
  'profile_right',
  'front',
];

/** Turns round a thing, nearest first (degrees from the front of the set's side), until one sees it. */
const THING_TURNS = [25, -25, 0, 50, -50, 80, -80] as const;
/** Looked down at more steeply than it asks for (degrees), and from nearer with a wider lens, where no turn does. */
const THING_DOWNS = [0, 15, 30] as const;
const THING_NEARER = [1, 0.75, 0.55] as const;

/** The height a building or a tree is looked at from, over the ground (m), and from how much nearer. */
const EYE_M = 1.6;
/** What hangs so high is over people's heads (m), and is looked up at: from its height, beams are in the way. */
const OVERHEAD_M = 1.8;
const BUILDING_NEARER = [1, 0.8, 0.65, 0.5] as const;

/**
 * A picture of a thing, `high` metres of the scene high: from the side the scene is filmed from, a little
 * round its corner; what lies flat is looked down at, what stands tall is met at its height, and what hangs over
 * their heads or is larger than people is looked up at.
 */
function thingView(
  ctx: OperatorContext,
  scene: DeskScene,
  s: ShotData,
  b: Box,
  high: number,
  line: LineOfAction | null,
  people: readonly string[],
): void {
  if (!s.camera) return;
  const c: Vec3 = [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, (b.min[2] + b.max[2]) / 2];
  const space = scene.setSpace(s.frame_start);
  const lens = high < 0.7 ? 85 : high < 1.6 ? 50 : 35;
  const reach = (high * lens * scene.aspect) / DESK_SENSOR_WIDTH_MM;
  const [bx, by] = audienceSide(scene, line, s.frame_start) ?? [0, -1];
  const [wide, deep, tall] = [0, 1, 2].map((i) => b.max[i] - b.min[i]);
  // a letter is looked down at, a lantern or a jug is seen from its side
  const flat = tall < 0.4 * Math.max(wide, deep);
  const down = b.min[2] > OVERHEAD_M ? -14 : b.min[2] > 1.2 ? 4 : high > 1.6 ? 12 : flat ? 36 : 16;
  const around = (deg: number, steeper: number, nearer: number): CameraPose => {
    const r = (deg * Math.PI) / 180;
    const e = (Math.min(75, down + steeper) * Math.PI) / 180;
    const [x, y] = [bx * Math.cos(r) - by * Math.sin(r), bx * Math.sin(r) + by * Math.cos(r)];
    const position: Vec3 = [
      c[0] + x * Math.cos(e) * reach * nearer,
      c[1] + y * Math.cos(e) * reach * nearer,
      c[2] + Math.sin(e) * reach * nearer,
    ];
    // a set's ground may lie anywhere: the view says whether a camera stands in it
    if (!space) position[2] = Math.max(0.12, position[2]);
    return { position, target: c, lens: nearer === 1 ? lens : Math.max(18, Math.round(lens * nearer)) };
  };
  /** The same from the ground there. */
  const standing = (deg: number, nearer: number): CameraPose[] => {
    const at = around(deg, -down, nearer);
    const ground = space?.hasGround ? space.groundAt(at.position[0], at.position[1], true) : 0;
    if (ground === null) return [];
    const z = ground + EYE_M;
    // from far below, it is seen no more
    return z < b.max[2] ? [{ ...at, position: [at.position[0], at.position[1], z] }] : [];
  };
  const large = framingOfHeight(high) !== 'insert' && b.min[2] < c[2] - 1;
  const poses = [
    ...(large ? BUILDING_NEARER.flatMap((k) => THING_TURNS.flatMap((deg) => standing(deg, k))) : []),
    ...THING_NEARER.flatMap((k) => THING_DOWNS.flatMap((d) => THING_TURNS.map((deg) => around(deg, d, k)))),
  ];
  const bodies = people.flatMap((id): Vec3[] => {
    const f = s.subjects.includes(id) ? null : scene.subject(id, s.frame_start);
    return f && !f.hidden ? [f.feet, f.chest, f.eyes, f.head] : [];
  });
  /** Whether nobody else stands in the picture, half cut off at its edge. */
  const alone = ({ position: p, lens: mm }: CameraPose): boolean => {
    const f: Vec3 = [c[0] - p[0], c[1] - p[1], c[2] - p[2]];
    const l = Math.hypot(...f) || 1;
    const reachX = (DESK_SENSOR_WIDTH_MM / 2 / mm) * 1.15;
    return bodies.every((q) => {
      const d: Vec3 = [q[0] - p[0], q[1] - p[1], q[2] - p[2]];
      const depth = (d[0] * f[0] + d[1] * f[1] + d[2] * f[2]) / l;
      const across = (d[0] * f[1] - d[1] * f[0]) / (Math.hypot(f[0], f[1]) || 1);
      const up = Math.sqrt(Math.max(0, d[0] ** 2 + d[1] ** 2 + d[2] ** 2 - depth ** 2 - across ** 2));
      return depth < 0 || Math.abs(across) > reachX * depth || up > (reachX / scene.aspect) * depth;
    });
  };
  let first: CameraPose | null = null;
  let best: CameraPose | null = null;
  // where no view shows enough of it, the one that shows most
  let most = { p: poses[0], seen: 0 };
  for (const p of poses) {
    const at = { position: p.position, target: p.target, lens_mm: p.lens, end: null };
    if (!inTheOpen(scene, at, s.frame_start)) continue;
    const seen = thingSeen(scene, p.position, b, s.frame_start);
    if (seen > most.seen) most = { p, seen };
    if (seen < THING_SEEN) continue;
    first ??= p;
    const view = viewFromPose(p.position, p.target, p.lens, scene.aspect);
    if (alone(p) && outsideIn(scene, view, p.target, s.frame_start) < 0.02) {
      best = p;
      break;
    }
  }
  startAt(ctx, scene, s, best ?? first ?? most.p, b);
}

/** Gives the camera of a shot of a thing a start, with as much of its move as there is time and room for. */
function startAt(ctx: OperatorContext, scene: DeskScene, s: ShotData, start: CameraPose, b: Box): void {
  const sees = (eye: Readonly<Vec3>): boolean => thingSeen(scene, eye, b, s.frame_end) >= THING_SEEN;
  applyCameraMove(ctx.doc, s.camera!, s.move, {
    frame_start: s.frame_start,
    frame_end: s.frame_end,
    amount: freeAmount(scene, s, start, sees),
    moving: movingFrames(ctx.doc, s),
    seed: s.id,
    subjects: s.subjects,
    start,
  });
}

/** The least of a thing (thingSeen) a picture of it shows. */
const THING_SEEN = 0.6;

/** How much of a thing (0 … 1) is seen from a point: its middle, and places about it. */
function thingSeen(scene: DeskScene, eye: Readonly<Vec3>, b: Box, frame: number): number {
  const { rc } = scene.viewRays(frame);
  const at = (x: number, y: number, z: number): Vec3 =>
    [x, y, z].map((k, i) => (b.min[i] + b.max[i]) / 2 + (k * (b.max[i] - b.min[i])) / 2) as Vec3;
  const own = (p: Readonly<Vec3>): boolean => p.every((v, i) => v > b.min[i] - 0.05 && v < b.max[i] + 0.05);
  const points = [at(0, 0, 0), at(0, 0, 0.7), at(0, 0, -0.5)];
  for (const x of [-0.6, 0.6]) for (const y of [-0.6, 0.6]) points.push(at(x, y, 0.1));
  const seen = points.filter((p) => {
    const d: Vec3 = [p[0] - eye[0], p[1] - eye[1], p[2] - eye[2]];
    const hit = rc.cast(eye, d, Math.hypot(...d));
    return !hit || own(hit.point);
  });
  return seen.length / points.length;
}

/** The longest lens for what somebody sees, and the shortest: with a shorter one they are too near to see it (mm). */
const EYE_LENS_MM = [16, 50] as const;

/** What somebody sees of a thing from where they are; null where they do not see it, or not the whole of it. */
function eyesOn(scene: DeskScene, viewer: string, b: Box, frame: number): CameraPose | null {
  const s = scene.subject(viewer, frame);
  if (!s || s.hidden) return null;
  const target = b.min.map((v, i) => (v + b.max[i]) / 2) as Vec3;
  const [x, y] = [target[0] - s.eyes[0], target[1] - s.eyes[1]];
  const l = Math.hypot(x, y) || 1;
  const position: Vec3 = [s.eyes[0] + (x / l) * 0.25, s.eyes[1] + (y / l) * 0.25, s.eyes[2]];
  const far = Math.hypot(...target.map((v, i) => v - position[i]));
  const lens = (DESK_SENSOR_WIDTH_MM * far) / (heightOfBox(b) * scene.aspect);
  if (!(lens >= EYE_LENS_MM[0]) || thingSeen(scene, position, b, frame) < 0.5) return null;
  return { position, target, lens: Math.min(EYE_LENS_MM[1], Math.round(lens)) };
}

/** The side of the line the scene is filmed from, as a direction on the floor; null without a line. */
function audienceSide(scene: DeskScene, line: LineOfAction | null, frame: number): [number, number] | null {
  const pts = linePointsAt(scene, line, frame);
  if (!pts) return null;
  const [ux, uy] = [pts.b[0] - pts.a[0], pts.b[1] - pts.a[1]];
  const l = Math.hypot(ux, uy);
  if (l < 0.05) return null;
  const [x, y] = [-uy / l, ux / l];
  const at: Vec3 = [pts.a[0] + x * 3, pts.a[1] + y * 3, 0];
  return lineSide(pts.a, pts.b, at) === pts.side ? [x, y] : [-x, -y];
}

/** The way to what a shot is to show when it stands in the sky, a planet of the set: larger than any picture, over the eyes. */
function planetAt(doc: SceneDoc, scene: DeskScene, s: ShotData, eyes: Readonly<Vec3>): Vec3 | null {
  const { scene: number, plan } = doc.getShotFilm(s.id);
  const id = plan?.what ? thingNamed(doc, plan.what, doc.getFilm().scenes[number]?.set, number) : null;
  const box = id ? thingBox(scene, id, s) : null;
  if (!box || !isVast(box) || box.min[2] < eyes[2]) return null;
  const to = eyes.map((v, i) => (box.min[i] + box.max[i]) / 2 - v);
  return to.map((v) => v / Math.hypot(...to)) as Vec3;
}

/**
 * What somebody sees who looks at something far away that no object stands for (the horizon, the sky above): the way they
 * look when they act already, else past the others, to the side of the line where the background of the scene's
 * shots is; where nothing is far away there, wherever it is (outlook.ts).
 */
function farView(ctx: OperatorContext, scene: DeskScene, s: ShotData, line: LineOfAction | null): void {
  const eyes = s.camera ? scene.subject(s.subjects[0], s.frame_start) : null;
  if (!eyes) return;
  const flat = (v: Readonly<Vec3>): [number, number] => {
    const l = Math.hypot(v[0], v[1]) || 1;
    return [v[0] / l, v[1] / l];
  };
  const from = audienceSide(scene, line, s.frame_start);
  const likely: [number, number][] = [
    ...(from ? [[-from[0], -from[1]] as [number, number]] : []),
    flat(eyes.facing),
  ];
  const acts = !!ctx.doc.getFilm().scenes[ctx.doc.getShotFilm(s.id).scene]?.acting;
  const looks = acts ? scene.looks(s.subjects[0], shotSamples(s)) : null;
  if (looks) likely.unshift(flat(looks));
  const lens = FRAMING_TABLE.pov.lens_mm;
  const seen = [scene, eyes.eyes, likely, lens, s.frame_start] as const;
  const { scene: number, plan } = ctx.doc.getShotFilm(s.id);
  const what = plan?.what ?? '';
  const sun = isSun(what) ? sunOfScene(ctx.doc, number) : planetAt(ctx.doc, scene, s, eyes.eyes);
  const up = sun ? sunView(eyes.eyes, sun, lens, scene.aspect) : isOverhead(what) ? skyView(...seen) : null;
  applyCameraMove(ctx.doc, s.camera!, s.move, {
    frame_start: s.frame_start,
    frame_end: s.frame_end,
    moving: movingFrames(ctx.doc, s),
    seed: s.id,
    subjects: [],
    start: up ?? outlook(...seen),
  });
}

/** Notes that a shot became one of another kind than was planned. */
function replan(doc: SceneDoc, s: ShotData, as: { purpose: ShotPurpose; who: string[] }): void {
  const plan = { ...doc.getShotFilm(s.id).plan!, ...as };
  doc.updateShotFilm(s.id, { plan });
  s.notes = describePlan(plan);
}

/** The farthest two stand apart of whom one is seen past the other's shoulder (m). */
const SHOULDER_MOST_M = 6;

/** So near to those who do something somebody stands with them (m). */
const COMPANY_M = 5;
/** Over a longer way than this the camera goes along with somebody (m). */
const FOLLOWED_M = 1.6;

/** How far from where a shot finds somebody they get in it (m). */
function goesIn(scene: DeskScene, id: string, s: Pick<ShotData, 'frame_start' | 'frame_end'>): number {
  const at = shotSamples(s).flatMap((f) => {
    const x = scene.subject(id, f);
    return x && !x.hidden ? [x.feet] : [];
  });
  return Math.max(0, ...at.map((p) => Math.hypot(p[0] - at[0][0], p[1] - at[0][1])));
}

/** What became of the shots given to stageCameras. */
export interface StagedCameras {
  /**
   * Shots that have a camera now. `blocked`: none near its own sees them past what stands there; `missing`:
   * the thing it was to show that no object is, so that it shows the place.
   */
  solved: { id: string; name: string; blocked?: boolean; missing?: string }[];
  /** Shots left without a camera, and why. */
  planned: { id: string; name: string; why: string }[];
}

/**
 * Gives the shots `ids` of one script scene their subjects and cameras. Only the shots of the scene
 * count for the line of action and for jump cuts: other scenes play elsewhere.
 */
export function stageCameras(ctx: OperatorContext, ids: readonly string[], o: CameraScene): StagedCameras {
  const { doc } = ctx;
  const mine = getShots(doc).filter((s) => ids.includes(s.id));
  for (const s of mine) if (s.camera) tieCamera(doc, s.camera, null);
  const before = new DeskScene(doc);
  const boats = new Carriers(doc, o.set).marked;
  // who is on a boat is seen from the boat: that lies still for such a camera, and the world goes about it
  const riding = new Map<string, string | null>();
  for (const s of mine) {
    const who = (doc.getShotFilm(s.id).plan?.who ?? []).flatMap((w) => roleActor(doc, w) ?? []);
    const shows = { framing: s.framing, subjects: who.length ? who : s.subjects };
    riding.set(s.id, carrierOfShot(before, shows, s.frame_start));
  }
  const lying = lyingInShots(doc, mine, (s) => riding.get(s.id) ?? null);
  const [out, tied] = whileStill(doc, lying, () => {
    const placed = placeCameras(ctx, ids, o);
    const scene = new DeskScene(doc);
    const rides = new Set<string>();
    for (const s of getShots(doc)) {
      const at = placed.solved.some((x) => x.id === s.id) && scene.camera(s.camera!, s.frame_start)?.position;
      if (!at) continue;
      const on = riding.get(s.id);
      const ride = on ? rideOn(scene, on, at, s.frame_start) : cameraRide(scene, s, at, s.frame_start, boats);
      if (!ride) continue;
      tieCamera(doc, s.camera!, { ...ride, at: scene.world(ride.on, s.frame_start) });
      rides.add(s.id);
    }
    return [placed, rides];
  });
  const scene = new DeskScene(doc);
  for (const s of getShots(doc)) {
    if (!out.solved.some((x) => x.id === s.id)) continue;
    if (!tied.has(s.id)) keepInPicture(scene, s);
    markCamera(doc, s);
  }
  return out;
}

/** Has a camera that sees somebody's boat go from far off go along with it if it would lose them before the shot ends. */
function keepInPicture(scene: DeskScene, s: ShotData): void {
  const on = s.subjects.length ? aboardOf(scene, s.subjects[0], s.frame_start) : null;
  if (!on) return;
  const seen = (frame: number): boolean => {
    const [p, view] = [scene.subject(s.subjects[0], frame), scene.camera(s.camera!, frame)];
    return !!p && !!view && inPicture(projectPoint(view, p.chest), 0.95);
  };
  if (seen(s.frame_start) && !seen(s.frame_end))
    tieCamera(scene.doc, s.camera!, { on, at: scene.world(on, s.frame_start), level: true });
}

/** What is known of the script scene whose shots get cameras. */
export interface CameraScene {
  set: string | null;
  /** Whom it has, by the script's names, without voices. */
  everybody: readonly string[];
  /** The scene frames at which those come in who are away when it begins. */
  comeIn?: ReadonlyMap<string, number>;
  place?: string;
  /** Where in the set it plays, when its heading names a part of it. */
  plays?: Pick<StageMark, 'at' | 'on'> | null;
}

/** Gives shots of a script scene their cameras, by what the script and the film say of it. */
export function camerasOfScene(ctx: OperatorContext, s: ScriptScene, ids: readonly string[]): StagedCameras {
  const set = ctx.doc.getFilm().scenes[s.number]?.set ?? null;
  const times = sceneTimes(ctx.doc, s);
  const comeIn = new Map(
    s.characters.flatMap((who): [string, number][] => {
      const beat = presenceOf(s).comes(who);
      const at = beat === null ? undefined : times?.beats[beat]?.from;
      return at === undefined ? [] : [[who, at]];
    }),
  );
  return stageCameras(ctx, ids, {
    set,
    everybody: s.characters.filter((n) => !s.voices.includes(n)),
    comeIn,
    place: s.place,
    plays: headingMark(s, stageMarks(ctx.doc, set)),
  });
}

function placeCameras(ctx: OperatorContext, ids: readonly string[], o: CameraScene): StagedCameras {
  const { doc } = ctx;
  const all = getShots(doc);
  const number = ids.length ? doc.getShotFilm(ids[0]).scene : '';
  const mine = all.filter((s) => s.enabled && (ids.includes(s.id) || doc.getShotFilm(s.id).scene === number));
  const scene = new DeskScene(doc);
  const out: StagedCameras = { solved: [], planned: [] };
  const free = new Set(ids);
  const partners = new Map<string, string | null>();
  const toward = new Set<string>();
  /** Shots of a thing: the room it takes up, and how many metres of the scene their pictures are high. */
  const things = new Map<string, { box: Box; high: number }>();
  /** Shots of what somebody sees: the object that is it and its room, or none is. */
  const watched = new Map<string, { id: string; box: Box }>();
  const views = new Set<string>();
  /** Shots of the place, and the camera place of its set each is shown from. */
  const places = new Map<string, CameraSpot>();
  /** The camera places of the set at a frame, and those that show the part of it the scene's heading names. */
  const viewsAt = (frame: number): { spots: CameraSpot[]; there: CameraSpot[] } => {
    const spots = setCameraSpots(doc, o.set, { scene, frame });
    const plays = o.plays?.on
      ? transformPoint3(movedTo(doc, o.plays.on, scene.world(o.plays.on, frame)), o.plays.at)
      : o.plays?.at;
    const there = spots.filter(({ pose }) => {
      const view = viewFromPose(pose.position, pose.target, pose.lens, scene.aspect);
      return !!plays && showsPlace(scene, view, plays, 0.7, frame);
    });
    return { spots, there };
  };
  const atFirst = viewsAt(mine[0]?.frame_start ?? 0);
  const afloat = atFirst.spots.some(({ on }) => {
    const span = on ? scene.motionSpan(on) : [0, 0];
    return !span || span[0] < span[1];
  });
  /** Shots of a thing nobody has made, which show the place. */
  const missing = new Map<string, string>();

  for (const s of mine) {
    if (!free.has(s.id)) continue;
    const { plan, scene: number } = doc.getShotFilm(s.id);
    if (!plan) continue;
    const { spots, there } = afloat ? viewsAt(s.frame_start) : atFirst;
    const cast = castPlan(doc, plan, { set: o.set, scene, frame: s.frame_start, number });
    // the Harbour Inn is not the harbour
    if (cast.thing && isPlace(doc, plan.what, o.set, o.place ?? ''))
      if (isCalled(doc.getObject(cast.thing)!.name, headNoun(plan.what)) !== 2) cast.thing = null;
    const why = (text: string) => {
      free.delete(s.id);
      out.planned.push({ id: s.id, name: s.name, why: text });
    };
    const box = cast.thing ? thingBox(scene, cast.thing, s) : null;
    const ofThing = plan.purpose === 'INSERT' || (!plan.who.length && !!plan.what);
    const vast = !!box && isVast(box);
    const over = ofThing && vast ? vastSpot(scene, spots, cast.thing!, s.frame_start, there) : null;
    if (over) {
      places.set(s.id, over);
      s.subjects = [];
      s.angle = null;
      continue;
    }
    if (ofThing && cast.thing && box) {
      s.subjects = [cast.thing];
      s.angle = null;
      const high = heightOfBox(box);
      if (plan.purpose === 'INSERT') s.framing = framingOfHeight(high);
      // it does something: seen whole, with the place it does it in
      things.set(s.id, { box, high: plan.purpose === 'INSERT' ? high : Math.min(high * 3, 60) });
      continue;
    }
    const around = ofThing && !!cast.thing;
    // a wide master of a room is one of the views its set was made with: a camera as far off stands outside
    const wide = plan.purpose === 'MASTER' && s.framing === 'wide' && cast.actors.length > 0;
    const isThere =
      plan.purpose === 'ESTABLISH' ||
      wide ||
      (!plan.who.length && isPlace(doc, plan.what, o.set, o.place ?? ''));
    const absent = plan.purpose === 'INSERT' && !around && !isThere;
    // the place as its set shows it, when those who do something in it are seen there; else a wide shot of them
    const order = around ? AROUND_VIEWS : absent ? DETAIL_VIEWS : PLACE_VIEWS;
    const chosen = [...places.values()];
    const sky = !absent && !cast.actors.length && (OF_SKY.test(plan.text) || OF_HORIZON.test(plan.text));
    const spot =
      isThere || around || absent
        ? sky
          ? placeSpot(scene, farSpots(scene, spots, plan.text, s.frame_start), s, [], chosen, null)
          : placeSpot(scene, spots, s, isThere ? cast.actors : [], chosen, order, there)
        : null;
    if (absent && spot) missing.set(s.id, plan.what);
    if (spot) {
      places.set(s.id, spot);
      s.subjects = [];
      s.angle = null;
      if (s.framing === 'insert' && spot.shot !== 'DETAIL') s.framing = 'wide';
      continue;
    }
    if (absent) {
      why(`no object is called '${plan.what}'`);
      continue;
    }
    if (cast.absent.length && plan.purpose !== 'ESTABLISH') {
      why(`${cast.absent.join(' and ')} ${cast.absent.length > 1 ? 'are' : 'is'} not in the scene`);
      continue;
    }
    let subjects = cast.actors;
    const here = o.everybody.filter((n) => (o.comeIn?.get(n) ?? -Infinity) <= s.frame_end);
    const everybody = (): string[] =>
      castPlan(doc, { who: here, what: '' }, { scene, frame: s.frame_start }).actors;
    // who stands by those who do something is in a wide picture too, and not cut off by its edge
    if (plan.purpose === 'ESTABLISH' && subjects.length) {
      const near = (id: string) => subjects.some((x) => distance(scene, x, id, s.frame_start) < COMPANY_M);
      subjects = [...subjects, ...everybody().filter((id) => !subjects.includes(id) && near(id))];
    }
    if (!subjects.length) {
      // the place, or something no object stands for: everybody who is there gives it its scale
      subjects = everybody();
      if (s.framing !== 'extreme_wide') s.framing = 'wide';
      if (!subjects.length)
        subjects = scene
          .landmarks(s.frame_start)
          .filter((l) => !o.set || inCollection(doc, doc.getObject(l.id)?.collection ?? '', o.set))
          .slice(0, 3)
          .map((l) => l.id);
      if (!subjects.length) {
        why('nobody and nothing it could be framed on is in the scene');
        continue;
      }
    }
    s.subjects = subjects;
    if (plan.purpose === 'POV') {
      if (cast.thing && box && !vast) {
        s.subjects = [...subjects, cast.thing];
        watched.set(s.id, { id: cast.thing, box });
      } else if (plan.what) views.add(s.id);
    }
    if (subjects.length === 1 && plan.purpose !== 'POV') {
      // its partner: whom it is in the picture with most often
      const other = here.find((n) => !plan.who.includes(n));
      const partner = other ? roleActor(doc, other) : null;
      partners.set(s.id, partner);
      // the whole of one who stands beside the other shows both: better both whole than one cut in half,
      // and closer on the one where the shot before shows both whole already
      if (partner && s.framing === 'full' && distance(scene, subjects[0], partner, s.frame_start) < 2) {
        const before = mine[mine.indexOf(s) - 1];
        if (before?.framing === 'full' && before.subjects.length > 1) {
          s.framing = 'medium';
          toward.add(s.id);
        } else {
          s.subjects = [...subjects, partner];
          // from the front or behind of one of them is along the line, or across it
          if (s.angle === 'front' || s.angle === 'back') s.angle = null;
        }
      } else if (!s.angle || s.angle === 'front') toward.add(s.id);
    } else if (subjects.length > 1 && s.angle === 'front') s.angle = null;
  }

  const people = o.everybody.flatMap((n) => roleActor(doc, n) ?? []);
  const solve = mine.filter((s) => free.has(s.id) && s.subjects.length);
  if (!solve.length && !places.size) return out;
  // the place first: who shows in its picture counts for the line of the scene
  for (const s of mine) {
    const spot = places.get(s.id);
    if (!spot) continue;
    s.camera ??= addDeskCamera(doc, { name: s.name, shotId: s.id, lens: spot.pose.lens });
    placeView(ctx, scene, s, spot, people);
    const thing = missing.get(s.id);
    out.solved.push({ id: s.id, name: s.name, ...(thing ? { missing: thing } : {}) });
  }
  const pairs = getDeskSettings(doc).main_pair;
  const foreign = !!pairs && !pairs.every((id) => mine.some((s) => s.subjects.includes(id)));
  // the desk's solver sees the shots of this scene alone, as cuts: it turns a camera off a jump cut
  const kept = new Map(mine.map((s) => [s.id, s.continuity]));
  const line = lineOfAction(scene, mine);
  const place: Record<string, number> = {};
  /** Turns a picture past a shoulder into one of whom it looks at, alone. */
  const without = (s: ShotData): void => {
    partners.set(s.id, s.subjects[0]);
    s.subjects = [s.subjects[1]];
    s.framing = 'medium_close';
    single(s);
    replan(doc, s, { purpose: 'SINGLE', who: doc.getShotFilm(s.id).plan!.who.slice(1, 2) });
  };
  /** The angles for a shot whose one goes somewhere or turns in it, the best first. */
  const ranked = new Map<string, DeskAngle[]>();
  /** Films a single from the side it looks to its partner on. */
  const single = (s: ShotData): void => {
    const [id] = s.subjects;
    // who looks into the fire is not filmed as if it looked at the other
    const away = !!line && (looksAway(scene, line, id, s) || goesAside(scene, line, id, s));
    const partner = away ? null : (partners.get(s.id) ?? null);
    const pts = away ? null : linePointsAt(scene, line, s.frame_start);
    const near = NEAR_FRAMINGS.has(s.framing ?? 'medium');
    const t = towardAngle(scene, id, partner, s.frame_start, pts, near ? shotSamples(s) : []);
    s.angle = t.angle;
    const moves = !near || Math.hypot(...wayIn(scene, id, s)) >= GOES_M;
    if (moves && !t.angle.startsWith('profile')) {
      const audience = audienceSide(scene, line, s.frame_start);
      const angles = anglesOver(scene, id, s, { partner, line: pts, audience });
      ranked.set(s.id, angles);
      s.angle = angles[0];
    }
    const close = !!partner && distance(scene, id, partner, s.frame_start) < 1.6;
    // room to look into, but not so much that the one beside it comes into the picture's edge
    if (s.framing === 'medium' || s.framing === 'medium_close' || s.framing === 'close_up')
      place[s.id] = s.framing === 'medium' && close ? 0.5 : t.place;
  };
  for (const s of mine) {
    const goer = free.has(s.id) && s.subjects.length === 1 && !views.has(s.id) ? s.subjects[0] : null;
    const still = !s.move || !FOLLOW_MOVES.has(s.move);
    // who goes somewhere in a near picture would leave it: it shows them whole, where they go
    if (goer && still && isActor(doc, goer) && NEAR_FRAMINGS.has(s.framing ?? 'medium')) {
      const goes = goesIn(scene, goer, s);
      if (goes > GOES_M) {
        s.framing = 'full';
        // and over a longer way the camera goes along, where there is room for it
        if (goes > FOLLOWED_M && (!s.move || s.move === 'locked_off')) s.move = 'tracking_follow';
        toward.add(s.id);
      }
    }
    if (toward.has(s.id)) single(s);
    // past the shoulder of somebody far away the other is a speck
    if (free.has(s.id) && s.framing === 'over_shoulder' && s.subjects.length > 1)
      if (distance(scene, s.subjects[0], s.subjects[1], s.frame_start) > SHOULDER_MOST_M) without(s);
    s.continuity = 'cut';
  }
  if (foreign) setDeskSettings(doc, { main_pair: null });
  /** What the solver warned of, held back until the shots are what they stay. */
  let said: Parameters<OperatorContext['report']>[] = [];
  const quiet: OperatorContext = { ...ctx, report: (...x) => void said.push(x) };
  try {
    setShots(doc, mine);
    const how = { enforce_line: true, fit_plan: false, keep_lens: false, ...filmSolve(doc), place };
    const solved = new Map(
      solveShotCameras(
        quiet,
        solve.map((s) => s.id),
        how,
      ).map((s) => [s.id, s]),
    );
    // no room behind a shoulder, no view past it, or a picture like that of the two before: the one looked at, alone
    const now = new DeskScene(doc);
    const shots = getShots(doc);
    const alone = shots.filter((s, i) => {
      const r = solved.get(s.id);
      if (!r || s.framing !== 'over_shoulder' || s.subjects.length < 2) return false;
      // or a third one stands between the two
      if (r.blocked || r.occluded.some((x) => x.subject === s.subjects[1])) return true;
      if (i && jumpCut(now, shots[i - 1], s) !== null) return true;
      const own = lineOfShot(now, line, shots, s);
      return crossesLine(now, own, s, linePointsAt(now, own, s.frame_start));
    });
    if (alone.length) {
      for (const s of alone) without(s);
      setShots(doc, shots);
      said = said.filter(([, text]) => !alone.some((s) => text.startsWith(`Shot '${s.name}'`)));
      const again = alone.map((s) => s.id);
      for (const s of solveShotCameras(quiet, again, how)) solved.set(s.id, s);
    }
    // no way for a camera to go along with them (between the furniture, along a wall): one that stands sees them go
    const stuck = getShots(doc).filter(
      (s) => solved.get(s.id)?.blocked && !!s.move && FOLLOW_MOVES.has(s.move) && !!s.subjects.length,
    );
    if (stuck.length) {
      const ids = new Set(stuck.map((s) => s.id));
      setShots(
        doc,
        getShots(doc).map((s) => (ids.has(s.id) ? { ...s, move: null } : s)),
      );
      said = said.filter(([, text]) => !stuck.some((s) => text.startsWith(`Shot '${s.name}'`)));
      for (const s of solveShotCameras(quiet, [...ids], how)) solved.set(s.id, s);
    }
    // a piece of the set, or somebody else, stands before what is shown from the angle it was planned with, or
    // before most of it: from another then, or from the one that shows the most
    const before = new DeskScene(doc);
    for (const s of getShots(doc)) {
      if (s.framing === 'over_shoulder' || !s.subjects.length || s.subjects.length > 2) continue;
      if (views.has(s.id) || things.has(s.id) || watched.has(s.id)) continue;
      const first = solved.get(s.id);
      if (!first) continue;
      /** What stands before them (`hides`), and how much of the one it covers most, when that is too much. */
      const seen = (r: typeof first, scene?: DeskScene) => {
        const now = scene ?? new DeskScene(doc);
        const shot = getShots(doc).find((x) => x.id === s.id)!;
        const share = r.blocked
          ? 0
          : Math.max(...s.subjects.map((id) => (isActor(doc, id) ? coveredShare(now, shot, id) : 0)));
        return { r, hides: hidden(r), covered: share > COVERED_MOST ? share : 0 };
      };
      const from = (angle: DeskAngle | null, move: ShotData['move']) => {
        setShots(
          doc,
          getShots(doc).map((x) => (x.id === s.id ? { ...x, angle, move } : x)),
        );
        const tells: typeof said = [];
        const [r] = solveShotCameras({ ...ctx, report: (...x) => void tells.push(x) }, [s.id], how);
        return { angle, move, tells, ...seen(r) };
      };
      let best: ReturnType<typeof from> = { angle: s.angle, move: s.move, tells: [], ...seen(first, before) };
      if (!best.hides && !best.covered) continue;
      let last = best;
      const others: readonly (DeskAngle | null)[] = ranked.get(s.id) ?? OTHER_ANGLES;
      const ways = others.filter((a) => a !== s.angle).map((a) => [a, s.move] as const);
      // a camera that goes along may get behind somebody: one that stands
      const stands = !!s.move && FOLLOW_MOVES.has(s.move);
      for (const [angle, move] of [
        ...ways,
        ...(stands ? [s.angle, ...others].map((a) => [a, null] as const) : []),
      ]) {
        last = from(angle, move);
        if (
          last.hides < best.hides ||
          (last.hides === best.hides && last.covered < best.covered - COVERED_LESS)
        )
          best = last;
        if (!best.hides && !best.covered) break;
      }
      if (last.r === first) continue;
      if (last !== best) best = from(best.angle, best.move);
      solved.set(s.id, best.r);
      said = [...said.filter(([, text]) => !text.startsWith(`Shot '${s.name}'`)), ...best.tells];
    }
    for (const s of solved.values())
      out.solved.push({
        id: s.id,
        name: s.name,
        ...(s.blocked && !views.has(s.id) && !things.has(s.id) && !watched.has(s.id)
          ? { blocked: true }
          : {}),
      });
    const made = getShots(doc);
    for (const s of made) {
      const thing = watched.get(s.id);
      if (!thing || !s.camera) continue;
      const pose = eyesOn(scene, s.subjects[0], thing.box, s.frame_start);
      if (pose) {
        startAt(ctx, scene, s, pose, thing.box);
        continue;
      }
      // it cannot be seen from where they stand: the thing itself then
      const high = heightOfBox(thing.box);
      things.set(s.id, { box: thing.box, high });
      s.subjects = [thing.id];
      s.framing = framingOfHeight(high);
      s.angle = null;
      replan(doc, s, { purpose: 'INSERT', who: [] });
    }
    for (const s of made) {
      if (!free.has(s.id)) continue;
      const thing = things.get(s.id);
      if (views.has(s.id)) farView(ctx, scene, s, line);
      else if (thing) thingView(ctx, scene, s, thing.box, thing.high, line, people);
    }
    setShots(doc, made);
    // what a set's own view or a thing's shows is not what the solver looked at
    said = said.filter(([, text]) => {
      const own = made.find((s) => text.startsWith(`Shot '${s.name}'`));
      return !own || !(views.has(own.id) || things.has(own.id) || watched.has(own.id));
    });
  } finally {
    for (const x of said) ctx.report(...x);
    const done = new Map(getShots(doc).map((s) => [s.id, s]));
    setShots(
      doc,
      all.map((s) => {
        const d = done.get(s.id);
        return d ? { ...d, continuity: kept.get(s.id) ?? d.continuity } : s;
      }),
    );
    if (foreign) setDeskSettings(doc, { main_pair: pairs });
  }
  return out;
}
