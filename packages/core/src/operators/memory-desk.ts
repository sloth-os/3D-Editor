import type { SceneDoc } from '../doc/scene-doc';
import type { ShotData } from '../doc/types';
import { MAX_SHOT_FRAME, findShotIndex, getShots } from '../desk/shots';
import { cameraMoveKeys, isDeskMove } from '../desk/moves';
import { actorOf, attachedTo, faceKeyBound, lookKeyBound, moveKeyBound } from '../desk/characters/estimate';
import { setRayBytes } from '../sets/ray-cost';
import { getCatalogEntry } from '../store/catalog';
import {
  briefFrames,
  elementDigest,
  readBriefRecord,
  shotCameraDigest,
  type BriefRecord,
} from '../desk/brief/record';
import type { SceneBrief } from '../desk/brief/schema';
import {
  deskBakeEstimate,
  deskReleaseEstimate,
  deskTetherEstimate,
  deskVehicleEstimate,
} from '../desk/physics/estimate';
import type { OperatorContext } from './context';
import {
  OPERATOR_FIXED_BYTES,
  decodedFaces,
  keyframeEstimate,
  withObjects,
  type Estimator,
  type OperatorEstimate,
} from './memory-base';
import { frameSamplingBytes, newKeyframesWrites, type KeyframeWrites } from './memory-keyframes';
import type { NewObjects } from './memory-objects';

/*
 * Memory estimates of the director's desk and model store operators (operators/desk-shots.ts,
 * desk-actors.ts, desk-motion.ts, store.ts), spread into operators/memory.ts OPERATOR_ESTIMATES,
 * UNESTIMATED_OPERATORS and BOUNDED_GROWTH_PARAMETERS. Each workstream owns its table here
 * (DESK-CORE the shots, CHARACTERS the actors, MOTION the physics, CATALOG the store) and tunes it
 * as it implements its operators. store.insert_files is an import and is estimated next to the
 * import_* operators in memory.ts. This module imports nothing of memory.ts (memory-base.ts holds
 * what they share), so that memory.ts can spread these tables without an import cycle.
 *
 * Not measured yet: the constants below are upper bounds of what the spec describes (actors of 22
 * bones with a mesh part per bone, built-in models of up to 30 parts, gaits keyed about five times a
 * cycle, camera moves keyed every frame when they follow a subject), and the costs per keyframe, per
 * face and per sampled frame are those measured for keyframe bakes (memory-keyframes.ts) and
 * generated objects (memory.ts GENERATOR_BYTES_PER_FACE). An operator's owner measures it with
 * --trace-gc (test/operator-memory-child.ts) and lowers what errs too far on the safe side.
 */

/** Objects an actor adds at most: its armature, a mesh part per bone (22 bones) and a nose or visor. */
export const DESK_ACTOR_MAX_OBJECTS = 24;

/** Faces of an actor's mesh parts at most (low-poly segmented mannequins). */
export const DESK_ACTOR_MAX_FACES = 16_000;

/**
 * Channels an actor's animation keys at most: the rotation of each of its 22 bones (four quaternion
 * channels), the hips' location, and the armature object's location and rotation.
 */
export const DESK_ACTOR_MAX_CHANNELS = 22 * 4 + 3 + 6;

/** Keyframes per channel and second of a gait: about five per cycle (spec §8), up to 2.5 cycles a second. */
export const DESK_GAIT_KEYS_PER_SECOND = 12.5;

/** Keyframes per channel a pose writes at most: the blend into it, the pose, its hold and the way out. */
export const DESK_POSE_KEYS = 4;

/** Speed (m/s) assumed for a path with neither speed_mps nor frame_end: slower than any default gait. */
export const DESK_SLOWEST_MPS = 1;

/**
 * Peak heap per face of the parts an actor or a built-in model builds, beyond their decoded size: what
 * a generated object takes (memory.ts GENERATOR_BYTES_PER_FACE).
 */
export const DESK_BUILD_BYTES_PER_FACE = 1_100;

/** Objects a built-in store model adds at most: its EMPTY root and named parts (body, wheels, pivots …). */
export const STORE_MODEL_MAX_OBJECTS = 30;

/** Faces of a built-in store model at most (its size parameters included). */
export const STORE_MODEL_MAX_FACES = 50_000;

/** Materials an actor or a built-in model adds at most. */
export const DESK_MAX_MATERIALS = 4;

/** Channels a shot's camera keys at most: location, rotation, the lens and the focus distance. */
export const DESK_CAMERA_CHANNELS = 8;

/** Frames a check, a solve or an export of the blocking evaluates per shot: its first, middle and last. */
export const DESK_FRAMES_PER_SHOT = 3;

/** Objects a tether adds at most: the string and the segments of the tail. */
export const DESK_TETHER_MAX_OBJECTS = 12;

/** Channels a tether keys on every frame: the location and rotation of the flyer and of each object it adds. */
export const DESK_TETHER_CHANNELS = 6 * (DESK_TETHER_MAX_OBJECTS + 1);

/** Channels a drive keys on every frame: the vehicle's location and rotation, the wheels' spin and steering. */
export const DESK_VEHICLE_CHANNELS = 6 + 4 + 2;

/** Objects desk.set_build adds at most: the ground, four walls and (without a sky) the sun lamp. */
export const DESK_SET_MAX_OBJECTS = 6;

/** Moves that key the camera on every frame of the shot (they follow its first subject). */
const PER_FRAME_MOVES: ReadonlySet<string> = new Set(['tracking_follow', 'steadicam_walk']);

/** Length of a shot that gives neither frame_end nor duration_s (spec §4), and of an unknown range. */
const DEFAULT_SHOT_SECONDS = 5;

// ---------------------------------------------------------------- helpers

const num = (v: unknown, fallback: number): number =>
  typeof v === 'number' && Number.isFinite(v) ? v : fallback;

const length = (v: unknown): number => (Array.isArray(v) ? v.length : 0);

const record = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};

/** Frames of a range: at least 1, at most a shot's longest (MAX_SHOT_FRAME). */
const clampFrames = (frames: number): number =>
  Math.min(MAX_SHOT_FRAME, Math.max(1, Math.ceil(Number.isFinite(frames) ? frames : 1)));

/** The scene's frame rate. */
function fps(doc: SceneDoc): number {
  return Math.max(1, num(doc.getScene().fps, 24));
}

/**
 * Frames of a range given as frame_start and frame_end (frame_end alone: from the scene's start), else
 * as duration_s (default `seconds`) at the scene's frame rate.
 */
function rangeFrames(doc: SceneDoc, p: Record<string, unknown>, seconds = DEFAULT_SHOT_SECONDS): number {
  if (typeof p.frame_end === 'number') {
    const start = num(p.frame_start, Math.min(p.frame_end, doc.getScene().frame_start));
    return clampFrames(p.frame_end - start + 1);
  }
  return clampFrames(num(p.duration_s, seconds) * fps(doc));
}

/** The id of the object `ref` names (an id or a name), or null. */
function objectId(ctx: OperatorContext, ref: unknown): string | null {
  if (typeof ref !== 'string') return null;
  return (ctx.doc.getObject(ref) ?? ctx.doc.resolveObject(ref))?.id ?? null;
}

/** The stored shot `ref` names (an id or a name), or null. */
function storedShot(doc: SceneDoc, ref: unknown): ShotData | null {
  if (typeof ref !== 'string') return null;
  const shots = getShots(doc);
  const i = findShotIndex(shots, ref);
  return i >= 0 ? shots[i] : null;
}

/** The shots `refs` names (each once), or every enabled shot without any. */
function targetShots(doc: SceneDoc, refs: unknown): ShotData[] {
  const shots = getShots(doc);
  if (!Array.isArray(refs) || !refs.length) return shots.filter((s) => s.enabled);
  const out: ShotData[] = [];
  const seen = new Set<string>();
  for (const ref of refs) {
    const i = findShotIndex(shots, String(ref));
    if (i < 0 || seen.has(shots[i].id)) continue;
    seen.add(shots[i].id);
    out.push(shots[i]);
  }
  return out;
}

/** Keyframes the F-curves of objects `ids` hold (an operator that keys their channels rewrites them). */
function keysOf(doc: SceneDoc, ids: Iterable<string | null | undefined>): number {
  const want = new Set<string>();
  for (const id of ids) if (id) want.add(id);
  if (!want.size) return 0;
  let keys = 0;
  for (const v of doc.map('fcurves').values()) {
    const fc = v as { target_type?: unknown; target_id?: unknown; keyframes?: unknown } | null;
    if (fc?.target_type === 'object' && want.has(String(fc.target_id)) && Array.isArray(fc.keyframes))
      keys += fc.keyframes.length;
  }
  return keys;
}

/**
 * Keyframes of a shot's camera over `frames` frames as desk/moves.ts keys them (cameraMoveKeys): the
 * start pose and the hold at the end of its channels and the move's own keys, every frame for the
 * moves that follow a subject; `amount` scales an orbit's arc and so its keys.
 */
function cameraKeys(move: unknown, frames: number, amount?: unknown): number {
  return cameraMoveKeys(isDeskMove(move) ? move : null, frames, num(amount, 1)).keys;
}

/** Frames a solve evaluates for a shot of `frames` frames: three, and each frame of a move that follows a subject. */
function solveFrames(move: unknown, frames: number): number {
  return DESK_FRAMES_PER_SHOT + (typeof move === 'string' && PER_FRAME_MOVES.has(move) ? frames : 0);
}

/** Frames of a move along `p.points` from where object `from` stands, at speed_mps or until frame_end. */
function pathFrames(ctx: OperatorContext, p: Record<string, unknown>, from: string | null): number {
  if (typeof p.frame_end === 'number' && typeof p.frame_start === 'number')
    return clampFrames(p.frame_end - p.frame_start + 1);
  let prev: readonly number[] | null = (from ? ctx.doc.getObject(from)?.location : null) ?? null;
  let metres = 0;
  for (const q of Array.isArray(p.points) ? p.points : []) {
    if (!Array.isArray(q) || q.length !== 3 || !q.every((x) => typeof x === 'number' && Number.isFinite(x)))
      continue;
    if (prev) metres += Math.hypot(q[0] - prev[0], q[1] - prev[1], q[2] - prev[2]);
    prev = q as number[];
  }
  const speed = Math.max(1e-3, num(p.speed_mps, DESK_SLOWEST_MPS));
  return clampFrames((metres / speed) * fps(ctx.doc));
}

/** What an operator of the desk takes and adds. */
interface DeskCost {
  /** The keyframes it writes (memory-keyframes.ts newKeyframesWrites). */
  keys?: KeyframeWrites | null;
  /** Faces of the meshes it builds (an actor's parts, a model's), counted as a generated object's. */
  faces?: number;
  /** Peak heap besides (frames it samples). */
  extra?: number;
  /** The objects and datablocks it adds. */
  adds?: NewObjects;
  lower: string;
}

/** The estimate of a {@link DeskCost}; null when it builds, samples, keys and adds nothing. */
function deskEstimate(c: DeskCost): OperatorEstimate | null {
  const faces = Math.max(0, Math.ceil(c.faces ?? 0));
  const stored = faces ? decodedFaces(faces) : 0;
  const k = c.keys ?? null;
  const extra = Math.max(0, c.extra ?? 0);
  const base: OperatorEstimate | null =
    k || faces || extra
      ? {
          ...(k ? keyframeEstimate(k) : null),
          bytes: OPERATOR_FIXED_BYTES + (k?.bytes ?? 0) + DESK_BUILD_BYTES_PER_FACE * faces + stored + extra,
          faces,
          addedStoredBytes: (k?.stored ?? 0) + stored,
          addedSaveBytes: k?.save ?? 0,
          lower: c.lower,
        }
      : null;
  return c.adds ? withObjects(base, c.adds, c.lower) : base;
}

/** Peak heap of reading the scene at `frames` frames (frame states: memory-keyframes.ts), nothing added. */
function sampling(doc: SceneDoc, frames: number, lower: string): OperatorEstimate | null {
  if (!(frames > 0)) return null;
  return {
    bytes: OPERATOR_FIXED_BYTES + frameSamplingBytes(doc, frames) + setRayBytes(doc),
    faces: 0,
    addedStoredBytes: 0,
    lower,
  };
}

// ---------------------------------------------------------------- shots (DESK-CORE)

const SHOT_LOWER =
  'the length of the shot (frame_start to frame_end, or duration_s), or a move that keys every frame (tracking_follow, steadicam_walk)';
const SOLVE_LOWER = 'the number of shots (shots), or their moves that key every frame';
const IMPORT_LOWER = 'the number of shots, cast members and props of the blocking';

/** A shot's camera keyed over its range (desk.shot_add, desk.shot_update, desk.camera_move). */
/**
 * Keys that hold the views of the other shots on camera `camera` while a shot (`except`) or a range
 * is keyed on it (desk/moves.ts cameraHolds): at most every channel at each one's first and last
 * frame.
 */
function holdKeys(doc: SceneDoc, camera: string | null | undefined, except?: string | null): number {
  if (!camera) return 0;
  const others = getShots(doc).filter((s) => s.camera === camera && s.id !== except).length;
  return 2 * DESK_CAMERA_CHANNELS * others;
}

function shotCamera(
  ctx: OperatorContext,
  move: unknown,
  frames: number,
  camera: string | null | undefined,
  solve: boolean,
  lower: string,
  amount?: unknown,
  except?: string | null,
): DeskCost {
  return {
    keys: newKeyframesWrites(
      cameraKeys(move, frames, amount) + holdKeys(ctx.doc, camera, except),
      DESK_CAMERA_CHANNELS,
      lower,
      keysOf(ctx.doc, [camera]),
    ),
    extra: solve ? frameSamplingBytes(ctx.doc, solveFrames(move, frames)) : 0,
    lower,
  };
}

export const DESK_SHOT_ESTIMATES: Readonly<Record<string, Estimator>> = {
  /** A camera (unless `camera` names one), keyed over the shot; a solve samples the shot's frames. */
  'desk.shot_add': (ctx, p) =>
    deskEstimate({
      ...shotCamera(
        ctx,
        p.move,
        rangeFrames(ctx.doc, p),
        objectId(ctx, p.camera),
        p.solve !== false,
        SHOT_LOWER,
      ),
      adds: p.camera === undefined ? { objects: 1, datablocks: { cameras: 1 } } : undefined,
    }),
  /** The shot's camera keyed again over its (new) range. */
  'desk.shot_update': (ctx, p) => {
    const shot = storedShot(ctx.doc, p.shot);
    const range =
      p.frame_end !== undefined || p.duration_s !== undefined
        ? {
            frame_start: p.frame_start ?? shot?.frame_start,
            frame_end: p.frame_end,
            duration_s: p.duration_s,
          }
        : { frame_start: p.frame_start ?? shot?.frame_start, frame_end: shot?.frame_end };
    const camera = typeof p.camera === 'string' ? objectId(ctx, p.camera) : shot?.camera;
    return deskEstimate(
      shotCamera(
        ctx,
        p.move !== undefined ? p.move : shot?.move,
        rangeFrames(ctx.doc, range),
        camera,
        p.resolve !== false,
        SHOT_LOWER,
        undefined,
        shot?.id,
      ),
    );
  },
  /** Every shot solved: its camera keyed (a new one when it has none) and its frames sampled. */
  'desk.shot_solve': (ctx, p) => {
    const shots = targetShots(ctx.doc, p.shots);
    if (!shots.length) return null;
    let keys = 0;
    let frames = 0;
    let cameras = 0;
    for (const s of shots) {
      const n = clampFrames(s.frame_end - s.frame_start + 1);
      keys += cameraKeys(s.move, n) + holdKeys(ctx.doc, s.camera, s.id);
      frames += solveFrames(s.move, n);
      if (!s.camera) cameras++;
    }
    return deskEstimate({
      keys: newKeyframesWrites(
        keys,
        DESK_CAMERA_CHANNELS * shots.length,
        SOLVE_LOWER,
        keysOf(
          ctx.doc,
          shots.map((s) => s.camera),
        ),
      ),
      extra: frameSamplingBytes(ctx.doc, frames) + setRayBytes(ctx.doc),
      adds: cameras ? { objects: cameras, datablocks: { cameras } } : undefined,
      lower: SOLVE_LOWER,
    });
  },
  /** Reads the scene at three frames of every shot it checks. */
  'desk.check': (ctx, p) =>
    sampling(
      ctx.doc,
      DESK_FRAMES_PER_SHOT * targetShots(ctx.doc, p.shots).length,
      'the number of shots checked (shots)',
    ),
  /** The ground (two materials), four walls (one material) when interior, a sun lamp without a sky. */
  'desk.set_build': (_ctx, p) => {
    const walls = p.interior === true ? 4 : 0;
    const lamp = p.sky === false ? 1 : 0;
    return deskEstimate({
      adds: {
        objects: 1 + walls + lamp,
        datablocks: { meshes: 1 + walls, lights: lamp, materials: 2 + (walls ? 1 : 0) },
      },
      lower: '',
    });
  },
  /** The camera keyed over the range (the shot's, else the scene's). */
  'desk.camera_move': (ctx, p) => {
    const shot = storedShot(ctx.doc, p.shot);
    const scene = ctx.doc.getScene();
    const frames = rangeFrames(ctx.doc, {
      frame_start: p.frame_start ?? shot?.frame_start ?? scene.frame_start,
      frame_end: p.frame_end ?? shot?.frame_end ?? scene.frame_end,
    });
    const camera = typeof p.camera === 'string' ? objectId(ctx, p.camera) : shot?.camera;
    return deskEstimate(
      shotCamera(
        ctx,
        p.move,
        frames,
        camera,
        typeof p.move === 'string' && PER_FRAME_MOVES.has(p.move),
        'the frame range (frame_start to frame_end), or a move that does not key every frame',
        p.amount,
        shot?.id,
      ),
    );
  },
  /**
   * The whole blocking: an actor per cast member (each walking through every shot), a store model
   * per prop (a tether for kites and balloons), a primitive per landmark, a camera per shot, the set,
   * and three sampled frames per shot.
   */
  'desk.import_rideo_blocking': (ctx, p) => {
    const blocking = record(p.blocking);
    const props = Array.isArray(blocking.props) ? blocking.props : [];
    const actors = Math.max(length(blocking.actors), length(p.characters));
    const landmarks = length(record(blocking.set).landmarks);
    const shots = Array.isArray(p.shots) ? p.shots : [];
    const rate = Math.max(1, num(record(p.settings).fps, fps(ctx.doc)));
    const preRoll = Math.max(0, num(p.pre_roll_frames, 12));
    let frames = 0;
    let cameraKeyCount = 0;
    for (const s of shots) {
      const n = clampFrames(num(record(s).duration_s, DEFAULT_SHOT_SECONDS) * rate);
      frames += n + preRoll;
      // a camera imported with an end or a move from the shot's spec: keyed as a move
      cameraKeyCount += cameraKeys(record(s).move ?? 'push_in', n);
    }
    const kites = props.filter((pr) => /kite|balloon/i.test(String(record(pr).label ?? ''))).length;
    const seconds = frames / rate;
    const keys =
      actors *
        DESK_ACTOR_MAX_CHANNELS *
        (Math.ceil(DESK_GAIT_KEYS_PER_SECOND * seconds) + DESK_POSE_KEYS * Math.max(1, shots.length)) +
      cameraKeyCount +
      kites * DESK_TETHER_CHANNELS * (frames + 1);
    const fcurves =
      actors * DESK_ACTOR_MAX_CHANNELS + shots.length * DESK_CAMERA_CHANNELS + kites * DESK_TETHER_CHANNELS;
    const objects =
      actors * DESK_ACTOR_MAX_OBJECTS +
      props.length * STORE_MODEL_MAX_OBJECTS +
      kites * DESK_TETHER_MAX_OBJECTS +
      landmarks +
      shots.length +
      DESK_SET_MAX_OBJECTS;
    return deskEstimate({
      keys: newKeyframesWrites(keys, fcurves, IMPORT_LOWER),
      faces: actors * DESK_ACTOR_MAX_FACES + props.length * STORE_MODEL_MAX_FACES,
      extra: frameSamplingBytes(ctx.doc, DESK_FRAMES_PER_SHOT * shots.length + kites * frames),
      adds: {
        objects,
        datablocks: {
          meshes: Math.max(0, objects - actors - shots.length),
          armatures: actors,
          cameras: shots.length,
          lights: 1,
          materials: DESK_MAX_MATERIALS * (actors + props.length) + landmarks + 2,
        },
      },
      lower: IMPORT_LOWER,
    });
  },
  /** Reads the scene at the first and last frame of every enabled shot. */
  'desk.export_rideo_blocking': (ctx) =>
    sampling(ctx.doc, 2 * targetShots(ctx.doc, null).length, 'the number of shots'),
  /** A brief's staging: its cast standing on their marks, its shots' cameras, its props and set (briefEstimate). */
  'desk.stage_brief': (ctx, p) => briefEstimate(ctx, p.brief, null, p.blocking),
  /**
   * An update stages what the brief changed since the record of the one staged (briefUpdateScope),
   * then checks every shot it keeps of the brief, as desk.check does (briefEstimate).
   */
  'desk.update_from_brief': (ctx, p) => {
    const b = record(p.brief);
    const r = readBriefRecord(ctx.doc);
    return briefEstimate(ctx, b, r && r.sceneId === b.id ? briefUpdateScope(r, b) : null);
  },
  /** Reads the scene at the first and last frame of every enabled shot (the checks sample a few more). */
  'desk.shot_results': (ctx) =>
    sampling(ctx.doc, (DESK_FRAMES_PER_SHOT + 2) * targetShots(ctx.doc, null).length, 'the number of shots'),
};

// ---------------------------------------------------------------- briefs (desk/brief)

/** What a brief can lower when the server refuses it for memory (its frames drive cameras and kites). */
const BRIEF_LOWER =
  "the number and length of the brief's shots (or its frame rate), and the number of its cast members, kites and balloons";

/**
 * Keys an actor writes per shot a brief stages, at most: where it stands (location and rotation, two
 * keys each) and whether it is shown (its scale, three keys a channel). Without a host blocking a
 * brief's cast stands on its marks: nobody walks, so no gait is keyed (blockingKeys counts a
 * blocking's marks and walks).
 */
const BRIEF_ACTOR_KEYS_PER_SHOT = 6 * 2 + 3 * 3;

/**
 * Keys a host's blocking adds to a brief's staging (desk/brief/blocking.ts; the blocking unvalidated,
 * as given): per mark of a shot, its actor keyed on it in its whole-body pose (two keys a channel: the
 * frame before and the mark's), and per walk the gait over the shot, as desk.actor_move counts a move
 * of the shot's frames. Marks of shots the brief does not have count nothing (the staging refuses
 * them).
 */
function blockingKeys(raw: unknown, b: Record<string, unknown>, rate: number): number {
  const frames = new Map(
    items(b.shots).map((s) => [String(s.id), clampFrames(num(s.durationSec, DEFAULT_SHOT_SECONDS) * rate)]),
  );
  let keys = 0;
  for (const [id, marks] of Object.entries(record(record(raw).shots))) {
    const n = frames.get(id);
    if (n === undefined) continue;
    for (const m of Object.values(record(marks))) {
      const mark = record(m);
      keys += 2 * DESK_ACTOR_MAX_CHANNELS;
      if (typeof mark.toX === 'number' && typeof mark.toZ === 'number')
        keys +=
          DESK_ACTOR_MAX_CHANNELS *
          (Math.min(n + 1, Math.ceil((DESK_GAIT_KEYS_PER_SECOND * n) / rate)) + 2 * DESK_POSE_KEYS);
    }
  }
  return keys;
}

/** Objects a brief's set adds besides desk.set_build's: its water and landmarks. */
const BRIEF_LANDMARKS = 2;

/** What an update stages of a brief (the rest stays as staged): host shot, cast and element ids. */
interface BriefScope {
  shots: ReadonlySet<string>;
  cast: ReadonlySet<string>;
  elements: ReadonlySet<string>;
}

const items = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.map(record) : []);

/** A brief shot's cast as the desk stages it: its castIds and the members its layout names. */
const shotCastIds = (s: Record<string, unknown>): string[] => [
  ...new Set([
    ...(Array.isArray(s.castIds) ? s.castIds.map(String) : []),
    ...items(s.layout).map((e) => String(e.castId)),
  ]),
];

/**
 * What an update to brief `b` stages, by record `r` of the brief staged before (desk/brief
 * record.ts, as changes.ts compares them): shots new to it or whose frame count, cast or camera plan
 * changed; new cast members; new or changed elements.
 */
function briefUpdateScope(r: BriefRecord, b: Record<string, unknown>): BriefScope {
  const rate = num(b.fps, r.fps);
  const before = new Map(r.shots.map((s) => [s.id, s]));
  const shots = new Set<string>();
  for (const s of items(b.shots)) {
    const o = before.get(String(s.id));
    const cast = shotCastIds(s);
    if (
      !o ||
      o.frames !== briefFrames(num(s.durationSec, 0), rate) ||
      o.castIds.length !== cast.length ||
      o.castIds.some((id) => !cast.includes(id)) ||
      o.camera !== shotCameraDigest(s as unknown as SceneBrief['shots'][number])
    )
      shots.add(String(s.id));
  }
  const cast = new Set(r.cast.map((c) => c.id));
  const elements = new Map(r.elements.map((e) => [e.id, e.digest]));
  return {
    shots,
    cast: new Set(
      items(b.cast)
        .map((c) => String(c.id))
        .filter((id) => !cast.has(id)),
    ),
    elements: new Set(
      items(b.elements)
        .filter(
          (e) => elements.get(String(e.id)) !== elementDigest(e as unknown as SceneBrief['elements'][number]),
        )
        .map((e) => String(e.id)),
    ),
  };
}

/**
 * A brief's staging (desk/brief stage.ts; the brief unvalidated, as given): an actor per cast member,
 * keyed once in its pose and in each shot where it stands and whether it is shown (nobody walks but
 * where a host's `blocking` says: blockingKeys); a camera per shot, keyed as its move; a built-in model
 * per prop, a held kite or balloon flown on every frame of the shots; the set and its water; three
 * frames sampled per shot by the solve and the checks. `scope`: only what an update stages (null: the
 * whole brief); an update solves only those
 * shots, but checks every shot of the brief the desk holds afterwards (update.ts runs the checks
 * over all of them), three frames each as desk.check counts them, on the staged document.
 */
function briefEstimate(
  ctx: OperatorContext,
  raw: unknown,
  scope: BriefScope | null,
  blocking?: unknown,
): OperatorEstimate | null {
  const b = record(raw);
  const allCast = items(b.cast);
  const cast = scope ? allCast.filter((c) => scope.cast.has(String(c.id))) : allCast;
  const shots = items(b.shots).filter((s) => !scope || scope.shots.has(String(s.id)));
  const props = items(b.elements).filter((e) => e.kind !== 'location');
  const staged = scope ? props.filter((e) => scope.elements.has(String(e.id))) : props;
  const flies = (e: Record<string, unknown>) => /kite|balloon/i.test(String(e.name ?? ''));
  const kites = props.filter(flies).length;
  const rate = Math.max(1, num(b.fps, fps(ctx.doc)));
  let frames = 0;
  let cameraKeyCount = 0;
  // an update's checks: every shot of the brief it keeps (at most all of them), as desk.check's
  let sampled = scope ? DESK_FRAMES_PER_SHOT * items(b.shots).length : 0;
  for (const s of shots) {
    const n = clampFrames(num(s.durationSec, DEFAULT_SHOT_SECONDS) * rate);
    frames += n;
    cameraKeyCount += cameraKeys(s.move ?? 'push_in', n);
    sampled += solveFrames(s.move, n);
  }
  const keys =
    cast.length * DESK_ACTOR_MAX_CHANNELS * DESK_POSE_KEYS +
    allCast.length * BRIEF_ACTOR_KEYS_PER_SHOT * shots.length +
    cameraKeyCount +
    (shots.length ? kites * DESK_TETHER_CHANNELS * (frames + 1) : 0) +
    (blocking === undefined ? 0 : blockingKeys(blocking, b, rate));
  const fcurves =
    cast.length * DESK_ACTOR_MAX_CHANNELS +
    allCast.length * 3 +
    shots.length * DESK_CAMERA_CHANNELS +
    kites * DESK_TETHER_CHANNELS;
  const set = scope ? 0 : DESK_SET_MAX_OBJECTS + BRIEF_LANDMARKS;
  const objects =
    cast.length * DESK_ACTOR_MAX_OBJECTS +
    staged.length * STORE_MODEL_MAX_OBJECTS +
    staged.filter(flies).length * DESK_TETHER_MAX_OBJECTS +
    shots.length +
    set;
  return deskEstimate({
    keys: newKeyframesWrites(keys, fcurves, BRIEF_LOWER),
    faces: cast.length * DESK_ACTOR_MAX_FACES + staged.length * STORE_MODEL_MAX_FACES,
    extra: frameSamplingBytes(ctx.doc, sampled + (shots.length ? kites * frames : 0)),
    adds: {
      objects,
      datablocks: {
        meshes: Math.max(0, objects - cast.length - shots.length),
        armatures: cast.length,
        cameras: shots.length,
        lights: scope ? 0 : 1,
        materials: DESK_MAX_MATERIALS * (cast.length + staged.length) + (scope ? 0 : BRIEF_LANDMARKS + 2),
      },
    },
    lower: BRIEF_LOWER,
  });
}

// ---------------------------------------------------------------- actors (CHARACTERS)

const POSE_LOWER = "the actor's animation (a pose rewrites the actor's keyframes)";

/**
 * Keyframes an actor operator copies and stores again: the actor's own, and those of the objects
 * attached to it (props it holds, riders) whose releases and dismounts it keys again at their frames.
 */
const actorKeys = (ctx: OperatorContext, actor: string | null): number =>
  keysOf(ctx.doc, [actor, ...attachedTo(ctx.doc, actor)]);

/** Keys of a hold: the CHILD_OF influence (3), the prop's transform at the grab and the release (2 × 9), the arm's carrying posture (2 bones × 4). */
const DESK_HOLD_KEYS = 3 + 2 * 9 + 2 * 4;

export const DESK_ACTOR_ESTIMATES: Readonly<Record<string, Estimator>> = {
  /** An armature and its parts, posed unkeyed (no keys). */
  'desk.actor_add': () =>
    deskEstimate({
      faces: DESK_ACTOR_MAX_FACES,
      adds: {
        objects: DESK_ACTOR_MAX_OBJECTS,
        datablocks: { meshes: DESK_ACTOR_MAX_OBJECTS - 1, armatures: 1, materials: DESK_MAX_MATERIALS },
      },
      lower: '',
    }),
  /**
   * A pose keyed on every channel (blend, pose, hold; a gesture layered over the legs keys only
   * the upper body's; an arm lifted out of the ground in the blend one more key on an elbow and a
   * shoulder, within the fourth rotation channel the bound counts per bone); the actor's keys
   * rewritten.
   */
  'desk.actor_pose': (ctx, p) =>
    deskEstimate({
      keys: newKeyframesWrites(
        DESK_ACTOR_MAX_CHANNELS * (DESK_POSE_KEYS + (p.hold_frames !== undefined ? 1 : 0)),
        DESK_ACTOR_MAX_CHANNELS,
        POSE_LOWER,
        actorKeys(ctx, actorOf(ctx.doc, objectId(ctx, p.actor))),
      ),
      lower: POSE_LOWER,
    }),
  /**
   * The gait's channels keyed on every cycle of the move as the move times it (desk/characters/
   * estimate.ts: on its grid, and once more in each grid step a leg swings through), its turns on the
   * spot step by step, and the end pose on every channel; for an object that is not an actor (the
   * move fails), a gait keyed DESK_GAIT_KEYS_PER_SECOND times a second over the path. A part names
   * its actor.
   */
  'desk.actor_move': (ctx, p) => {
    const actor = actorOf(ctx.doc, objectId(ctx, p.actor));
    const lower = 'the length of the move (a shorter path walks fewer gait cycles)';
    const bound = actor ? moveKeyBound(ctx.doc, actor, p) : null;
    let keys: number;
    if (bound) keys = bound.keys + 2 * DESK_ACTOR_MAX_CHANNELS;
    else {
      const frames = pathFrames(ctx, p, actor);
      const perChannel =
        Math.min(frames + 1, Math.ceil((DESK_GAIT_KEYS_PER_SECOND * frames) / fps(ctx.doc))) +
        2 * DESK_POSE_KEYS;
      keys = DESK_ACTOR_MAX_CHANNELS * perChannel;
    }
    return deskEstimate({
      keys: newKeyframesWrites(keys, DESK_ACTOR_MAX_CHANNELS, lower, actorKeys(ctx, actor)),
      lower,
    });
  },
  /**
   * A turn: an actor standing on its feet steps round (the gait's channels keyed through each step of
   * a turn on the spot, desk/characters/estimate.ts faceKeyBound); one that does not has its heading
   * keyed before and after it.
   */
  'desk.actor_face': (ctx, p) => {
    const actor = actorOf(ctx.doc, objectId(ctx, p.actor));
    return deskEstimate({
      keys: newKeyframesWrites(
        faceKeyBound(ctx.doc, actor),
        DESK_ACTOR_MAX_CHANNELS,
        POSE_LOWER,
        actorKeys(ctx, actor),
      ),
      lower: POSE_LOWER,
    });
  },
  /** Neck and head constraints with their influence ramped, and the actor's other looks ramped out. */
  'desk.actor_look_at': (ctx, p) => {
    const actor = actorOf(ctx.doc, objectId(ctx, p.actor));
    const keys = lookKeyBound(ctx.doc, actor);
    return deskEstimate({
      keys: newKeyframesWrites(keys, keys / 2, '', keysOf(ctx.doc, attachedTo(ctx.doc, actor))),
      lower: '',
    });
  },
  /**
   * A CHILD_OF constraint on the prop (influence keyed), its transform keyed at the grab and its
   * visual transform at the release, and the arm's carrying posture (two bone constraints, their
   * influence keyed).
   */
  'desk.actor_hold': (ctx, p) =>
    deskEstimate({
      keys: newKeyframesWrites(
        DESK_HOLD_KEYS,
        1 + 9 + 2,
        "the prop's animation",
        keysOf(ctx.doc, [objectId(ctx, p.prop)]) + actorKeys(ctx, actorOf(ctx.doc, objectId(ctx, p.actor))),
      ),
      lower: "the prop's animation",
    }),
  /**
   * The rider's CHILD_OF on the saddle (influence keyed), its transform and the ride pose keyed; at a
   * dismount, its transform and the stand pose keyed again.
   */
  'desk.actor_mount': (ctx, p) => {
    const poses = DESK_POSE_KEYS + (p.dismount_frame !== undefined ? 2 : 0);
    return deskEstimate({
      keys: newKeyframesWrites(
        DESK_ACTOR_MAX_CHANNELS * poses + 4 + 6 * 3,
        DESK_ACTOR_MAX_CHANNELS + 1 + 6,
        POSE_LOWER,
        actorKeys(ctx, actorOf(ctx.doc, objectId(ctx, p.rider))),
      ),
      lower: POSE_LOWER,
    });
  },
};

// ---------------------------------------------------------------- physics (MOTION)

/** desk/physics/estimate.ts counts what each preset keys, simulates and adds. */
export const DESK_MOTION_ESTIMATES: Readonly<Record<string, Estimator>> = {
  /** Rigid bodies, a ground collider, and the simulation of the world until they have come to rest. */
  'desk.physics_setup': (ctx, p) => deskReleaseEstimate(ctx, 'setup', p),
  /** The bodies released at `frame` and simulated until they rest; a lift rewrites their location keys. */
  'desk.physics_drop': (ctx, p) => deskReleaseEstimate(ctx, 'drop', p),
  'desk.physics_throw': (ctx, p) => deskReleaseEstimate(ctx, 'throw', p),
  'desk.physics_push': (ctx, p) => deskReleaseEstimate(ctx, 'push', p),
  /** Location and rotation keyed on every frame of each baked body (from its release or hold). */
  'desk.physics_bake': (ctx, p) => deskBakeEstimate(ctx, p),
  /** The flyer, its string and its tail keyed on every frame of the flight. */
  'desk.tether_fly': (ctx, p) => deskTetherEstimate(ctx, p),
  /** The vehicle, its wheels' spin and its steering keyed on every frame of the drive. */
  'desk.vehicle_drive': (ctx, p) => deskVehicleEstimate(ctx, p),
};

// ---------------------------------------------------------------- store (CATALOG)

/**
 * Margin on a built-in model's declared triangles (those of its default parameters, within ±30% of
 * what it builds: the catalog tests check it).
 */
export const STORE_TRIANGLES_MARGIN = 1.5;

/**
 * Growth of a model with parameters (seats, floors, lengths, steps…) over its default triangles that
 * its estimate allows, up to STORE_MODEL_MAX_FACES: the largest parameter ranges are about 8× their
 * default (a 50 m fence of 6 m by default).
 */
export const STORE_PARAMS_GROWTH = 10;

/**
 * Growth over their default triangles of the models whose parameters grow them more than
 * STORE_PARAMS_GROWTH at their schema maximums, measured: a 500 m road of six lanes has 105 times
 * the triangles of the 10 m two-lane default, a 500 m by 10 m sidewalk 48 times its 10 m by 2 m one.
 * The store estimate test builds every model with parameters at its maximums (every value of its
 * other parameters) against its estimate, so a model that grows more fails it until it is listed.
 */
export const STORE_PARAMS_GROWTH_BY_MODEL: Readonly<Record<string, number>> = {
  road: 120,
  sidewalk: 60,
};

/** Faces a built-in model is estimated at, at least (small models: what the build takes regardless). */
export const STORE_MODEL_MIN_FACES = 1_000;

/** Materials a built-in model adds at most (a flower bed: 11). */
export const STORE_MODEL_MAX_MATERIALS = 12;

/**
 * Faces store.add of a model is estimated at: its declared triangles with their margins (the growth
 * its parameters allow, `growth` for a model of STORE_PARAMS_GROWTH_BY_MODEL), bounded.
 */
export function storeModelFaces(
  triangles: number,
  parametric: boolean,
  growth = STORE_PARAMS_GROWTH,
): number {
  const t = Number.isFinite(triangles) && triangles > 0 ? triangles : STORE_MODEL_MAX_FACES;
  const faces = Math.ceil(t * STORE_TRIANGLES_MARGIN * (parametric ? growth : 1));
  return Math.min(STORE_MODEL_MAX_FACES, Math.max(STORE_MODEL_MIN_FACES, faces));
}

export const STORE_ESTIMATES: Readonly<Record<string, Estimator>> = {
  /**
   * A built-in model: its root and parts from its catalog entry's triangles (the parts it has are
   * known once built: STORE_MODEL_MAX_OBJECTS); a person or animal as desk.actor_add counts an actor.
   * An unknown model is refused before anything is built (store.insert_files: memory.ts, an import).
   */
  'store.add': (_ctx, p) => {
    const entry = typeof p.model === 'string' ? getCatalogEntry(p.model) : null;
    if (!entry) return null;
    if (entry.rig === 'actor') {
      const params = p.params && typeof p.params === 'object' ? (p.params as Record<string, unknown>) : {};
      return deskEstimate({
        faces: DESK_ACTOR_MAX_FACES,
        keys:
          params.pose !== undefined
            ? newKeyframesWrites(DESK_ACTOR_MAX_CHANNELS, DESK_ACTOR_MAX_CHANNELS, '')
            : null,
        adds: {
          objects: DESK_ACTOR_MAX_OBJECTS,
          datablocks: { meshes: DESK_ACTOR_MAX_OBJECTS - 1, armatures: 1, materials: DESK_MAX_MATERIALS },
        },
        lower: '',
      });
    }
    const parametric = !!entry.params;
    return deskEstimate({
      faces: storeModelFaces(
        entry.triangles,
        parametric,
        STORE_PARAMS_GROWTH_BY_MODEL[entry.id] ?? STORE_PARAMS_GROWTH,
      ),
      adds: {
        objects: STORE_MODEL_MAX_OBJECTS,
        datablocks: { meshes: STORE_MODEL_MAX_OBJECTS - 1, materials: STORE_MODEL_MAX_MATERIALS },
      },
      lower: parametric ? "the model's size parameters (params)" : '',
    });
  },
};

/** Desk and store operators without an estimate, and why (see memory.ts UNESTIMATED_OPERATORS). */
export const DESK_UNESTIMATED_OPERATORS: readonly { match: string; reason: string }[] = [
  { match: 'desk.shot_remove', reason: 'removes the shots it names (and with delete_cameras their cameras)' },
  { match: 'desk.shot_move', reason: 'moves a shot in the cut: the same shots, stored again' },
  { match: 'store.search', reason: 'reads the built-in catalog, changes nothing' },
];

/**
 * Parameters of {@link DESK_UNESTIMATED_OPERATORS} whose names say they count something, and why
 * they stay small (see memory.ts BOUNDED_GROWTH_PARAMETERS); none so far.
 */
export const DESK_BOUNDED_GROWTH_PARAMETERS: Readonly<Record<string, string>> = {};
