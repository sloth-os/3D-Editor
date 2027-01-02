import { createFCurve } from '../anim/fcurve';
import { isTie, tieTo } from '../desk/aboard';
import { DeskScene, projectPoint, viewFromPose, type CameraView, type DeskSubject } from '../desk/layout';
import { applyCameraMove, addDeskCamera, prepareDeskCamera, type CameraPose } from '../desk/moves';
import { getShots, setShots } from '../desk/shots';
import {
  COVERAGE_FIGURE_M,
  framedStature,
  DESK_SENSOR_WIDTH_MM,
  FOREGROUND_MOST,
  FRAMING_TABLE,
  inTheOpen,
} from '../desk/solver';
import { freeAmount } from '../desk/free-view';
import { movingFrames } from '../desk/moving';
import { hiddenBehind } from '../desk/stand';
import { fcurveKey, type SceneDoc } from '../doc/scene-doc';
import type { ConstraintData, DeskFraming, FCurve, Keyframe, ShotData } from '../doc/types';
import { whileStill } from '../eval/still';
import type { Mat4, Vec3 } from '../math/types';

/*
 * A shot's camera where a director says it is (film.camera): at a place, at one of the camera places of its set, or
 * round somebody; what it looks at lies where the picture wants it; the focus stays on it. And what the picture then
 * shows, told in numbers: who is in it, how large, where, and what is before them.
 */

const rad = (deg: number): number => (deg * Math.PI) / 180;

/** Where a camera stands round somebody. */
export interface RoundSomebody {
  /** Degrees from before their face: 90 is at their left hand, 180 behind them. */
  side: number;
  framing: DeskFraming | null;
  /** Metres from them; null: as the framing asks for with the lens. */
  distance: number | null;
  /** Metres of the camera over the floor they are on; null: as high as what it looks at. */
  height: number | null;
}

const lerp = (a: Readonly<Vec3>, b: Readonly<Vec3>, t: number): Vec3 =>
  [0, 1, 2].map((i) => a[i] + (b[i] - a[i]) * t) as Vec3;

/** What a picture of somebody is aimed at: the face, the breast, or the whole of them as they stand or sit. */
export function aimOf(p: DeskSubject, framing: DeskFraming | null): Vec3 {
  switch (framing) {
    case 'extreme_close_up':
    case 'close_up':
      return lerp(p.eyes, p.chest, 0.12);
    case 'medium_close':
    case 'over_shoulder':
    case null:
      return lerp(p.eyes, p.chest, 0.4);
    case 'medium':
      return [...p.chest];
    default:
      return lerp(p.feet, p.head, FRAMING_TABLE[framing].look);
  }
}

/** Metres a framing shows of somebody from top to bottom. */
export function coverOf(p: DeskSubject, framing: DeskFraming): number {
  const cover = (FRAMING_TABLE[framing].coverage_m * framedStature(p, framing)) / COVERAGE_FIGURE_M;
  // who sits or kneels is seen whole in a lower picture
  return framing === 'full' ? Math.min(cover, 1.25 * Math.max(p.height, 0.4 * p.stature)) : cover;
}

/** The framing whose picture shows as much of somebody as one `high` metres high. */
export function framingShown(p: DeskSubject, high: number): DeskFraming {
  const sizes = ['extreme_close_up', 'close_up', 'medium_close', 'medium', 'full', 'wide', 'extreme_wide'];
  const off = (f: string): number => Math.abs(Math.log(high / coverOf(p, f as DeskFraming)));
  return sizes.reduce((a, b) => (off(b) < off(a) ? b : a)) as DeskFraming;
}

/** Half the height of a picture per metre before the lens. */
const halfHigh = (lens: number, aspect: number): number => DESK_SENSOR_WIDTH_MM / 2 / lens / aspect;

/** The framing of somebody `far` metres from the lens. */
export const framingFrom = (p: DeskSubject, far: number, lens: number, aspect: number): DeskFraming =>
  framingShown(p, 2 * far * halfHigh(lens, aspect));

/** The place round somebody a camera is put at. */
export function placeRound(p: DeskSubject, o: RoundSomebody, lens: number, aspect: number): Vec3 {
  const aim = aimOf(p, o.framing);
  const far = o.distance ?? coverOf(p, o.framing ?? 'medium') / (2 * halfHigh(lens, aspect));
  const a = Math.atan2(p.facing[1], p.facing[0]) + rad(o.side);
  const z = o.height === null ? aim[2] : p.feet[2] + o.height;
  // so far through the air, not over the floor
  const flat = Math.sqrt(Math.max((0.3 * far) ** 2, far * far - (z - aim[2]) ** 2));
  return [aim[0] + Math.cos(a) * flat, aim[1] + Math.sin(a) * flat, z];
}

/**
 * What a camera at `position` has to look at so that `aim` lies at a place in its picture (`x` to the right, `y` up,
 * −1 … 1): it is turned, not moved.
 */
export function aimAside(
  position: Readonly<Vec3>,
  aim: Readonly<Vec3>,
  lens: number,
  aspect: number,
  [x, y]: readonly [number, number],
): Vec3 {
  const d = aim.map((v, i) => v - position[i]) as Vec3;
  const far = Math.hypot(...d);
  if ((!x && !y) || far < 1e-6) return [...aim];
  let [yaw, pitch] = [Math.atan2(d[1], d[0]), Math.asin(Math.max(-1, Math.min(1, d[2] / far)))];
  const target = (): Vec3 => [
    position[0] + far * Math.cos(pitch) * Math.cos(yaw),
    position[1] + far * Math.cos(pitch) * Math.sin(yaw),
    position[2] + far * Math.sin(pitch),
  ];
  for (let i = 0; i < 12; i++) {
    const v = viewFromPose(position, target(), lens, aspect);
    const p = projectPoint(v, aim);
    // (nearer than a camera sees, or behind it)
    if (!Number.isFinite(p.x)) break;
    // it lies too far to the right: the camera turns there
    yaw -= Math.atan(p.x * v.tanH) - Math.atan(x * v.tanH);
    pitch += Math.atan(p.y * v.tanV) - Math.atan(y * v.tanV);
    pitch = Math.max(-1.55, Math.min(1.55, pitch));
  }
  return target();
}

/** What a shot's picture shows of somebody at a frame. */
export interface SeenInShot {
  name: string;
  /** The scene frame. */
  frame: number;
  /** Share of the picture's height they would take standing. */
  size: number;
  /** Where the eyes are: across from −1 (left) to 1, up from −1 to 1. */
  eyes: [number, number];
  /** Whether the face is turned to the camera (degrees from it: 0 looks into the lens). */
  face_deg: number;
  /** What is before their eyes, before their breast. */
  hidden_by?: string;
}

const round = (v: number, n = 2): number => Math.round(v * 10 ** n) / 10 ** n;

/** Somebody in a view, null when they are not in the picture. */
export function seenIn(scene: DeskScene, v: CameraView, id: string, frame: number): SeenInShot | null {
  const p = scene.subject(id, frame);
  if (!p || p.hidden) return null;
  const eyes = projectPoint(v, p.eyes);
  const chest = projectPoint(v, p.chest);
  const inside = [eyes, chest].some((q) => q.depth > 0.05 && Math.abs(q.x) <= 1 && Math.abs(q.y) <= 1);
  if (!inside) return null;
  const rays = scene.viewRays(frame);
  const own = (at: Readonly<Vec3>): string | null => {
    const hit = hiddenBehind(rays, v.position, [at]);
    return hit && hit.owner !== id ? hit.label : null;
  };
  const before = own(p.eyes) ?? own(p.chest);
  const face = p.face ?? p.facing;
  const to = [v.position[0] - p.eyes[0], v.position[1] - p.eyes[1]];
  const turn = Math.atan2(face[0] * to[1] - face[1] * to[0], face[0] * to[0] + face[1] * to[1]);
  return {
    name: p.name,
    frame,
    size: round(p.stature / (2 * Math.max(0.05, chest.depth) * v.tanV)),
    eyes: [round(eyes.x), round(eyes.y)],
    face_deg: Math.round((turn * 180) / Math.PI),
    ...(before ? { hidden_by: before } : {}),
  };
}

/** What is wrong with where a camera stands, in words. */
export function cameraFaults(scene: DeskScene, v: CameraView, target: Vec3, frame: number): string[] {
  const space = scene.viewSpace(frame);
  if (!space) return [];
  const stands = space.cameraIn(v.position, scene.trims(frame));
  if (stands) return [`the camera stands in '${stands.label}'`];
  const at = { position: v.position, target, lens_mm: v.lens, end: null };
  return inTheOpen(scene, at, frame)
    ? []
    : [`something right before the lens covers more than ${FOREGROUND_MOST * 100} % of the picture`];
}

/** A camera so near to the middle of somebody is in them (m). */
const BODY_M = 0.35;

/** Whom or what a camera is in at a frame, by name; null: it is clear of everybody and everything. */
export function insideOf(
  scene: DeskScene,
  p: Readonly<Vec3>,
  frame: number,
  who: readonly string[] = scene.actorIds(),
): string | null {
  const solid = scene.viewSpace(frame)?.cameraIn(p, scene.trims(frame));
  if (solid) return `'${solid.label}'`;
  for (const id of who) {
    const x = scene.subject(id, frame);
    if (!x || x.hidden || p[2] < x.feet[2] || p[2] > x.head[2] + 0.2) continue;
    if (Math.hypot(p[0] - x.chest[0], p[1] - x.chest[1]) < BODY_M) return x.name;
  }
  return null;
}

/** Frames between the keys of a focus that follows somebody. */
export const FOCUS_STEP = 6;
/** A change of the distance smaller than this share of it is none to the eye. */
const FOCUS_SAME = 0.015;

/**
 * Keeps a shot's focus on something for as long as it lasts: `at` tells where it is. The distance is one value while
 * it stays the same, else keyed.
 */
export function holdFocus(
  doc: SceneDoc,
  s: Pick<ShotData, 'camera' | 'frame_start' | 'frame_end'>,
  at: (frame: number, scene: DeskScene) => Readonly<Vec3> | null,
  fstop: number | null,
): number | null {
  const data = s.camera ? doc.getObject(s.camera)?.data : null;
  if (!data) return null;
  const scene = new DeskScene(doc);
  const keys: { frame: number; value: number }[] = [];
  for (let f = s.frame_start; ; f = Math.min(s.frame_end, f + FOCUS_STEP)) {
    const v = scene.camera(s.camera!, f);
    const p = v && at(f, scene);
    if (p) keys.push({ frame: f, value: Math.max(0.05, projectPoint(v, p).depth) });
    if (f >= s.frame_end) break;
  }
  if (!keys.length) return null;
  const values = keys.map((k) => k.value);
  const still = Math.max(...values) - Math.min(...values) < FOCUS_SAME * values[0];
  const channel = { target_type: 'camera' as const, target_id: data, path: 'dof_focus_distance', index: 0 };
  doc.removeFCurve(fcurveKey(channel));
  doc.updateCamera(data, {
    dof_use: true,
    dof_focus_object: null,
    dof_focus_distance: round(values[Math.floor(values.length / 2)], 3),
    ...(fstop === null ? {} : { dof_aperture_fstop: fstop }),
  });
  if (!still)
    doc.setFCurve({
      ...createFCurve(channel),
      keyframes: keys.map((k): Keyframe => ({
        frame: k.frame,
        value: round(k.value, 3),
        interpolation: 'LINEAR',
      })),
    });
  return values[0];
}

/** The camera of a shot, one of its own: made when it has none or shares it with another. */
export function ownCamera(doc: SceneDoc, s: ShotData, lens: number): string {
  const has = s.camera ? doc.getObject(s.camera) : null;
  const shared = getShots(doc).some((x) => x.id !== s.id && x.camera === s.camera);
  if (has?.type === 'CAMERA' && !shared) {
    prepareDeskCamera(doc, has.id, s.id);
    return has.id;
  }
  return addDeskCamera(doc, { name: s.name, shotId: s.id, lens });
}

/** How a camera that looks some way is turned: about its own x and about the vertical (rotation_euler x and z). */
const anglesOf = ([x, y, z]: Readonly<Vec3>): [number, number] => [
  Math.atan2(z, Math.hypot(x, y)),
  Math.atan2(-x, y),
];

/**
 * Turns the camera of a shot from the way it looks to another picture from the same place, with another lens, and
 * leaves its way over the shot as it is, however it came by that. False: it cannot be turned by itself, for another
 * shot uses it too, or something else says how it looks.
 */
export function turnCamera(
  doc: SceneDoc,
  s: ShotData,
  now: Pick<CameraView, 'forward' | 'lens'>,
  pose: CameraPose,
): boolean {
  const shots = getShots(doc);
  const cam = s.camera ? doc.getObject(s.camera) : null;
  if (!cam?.data || cam.parent || !cam.constraints.every(isTie)) return false;
  if (shots.some((x) => x.id !== s.id && x.camera === s.camera)) return false;
  setShots(
    doc,
    shots.map((x) => (x.id === s.id ? s : x)),
  );
  ownCamera(doc, s, pose.lens);
  const was = anglesOf(now.forward);
  const is = anglesOf(pose.target.map((c, i) => c - pose.position[i]) as Vec3);
  const aside = is[1] - was[1];
  const by = [is[0] - was[0], 0, Math.atan2(Math.sin(aside), Math.cos(aside))];
  const change = (
    c: Pick<FCurve, 'target_type' | 'target_id' | 'path' | 'index'>,
    how: (k: Keyframe) => Keyframe,
  ) => {
    const curve = doc.getFCurve(fcurveKey(c));
    if (curve) doc.setFCurve({ ...curve, keyframes: curve.keyframes.map(how) });
  };
  for (const index of [0, 2])
    change({ target_type: 'object', target_id: cam.id, path: 'rotation_euler', index }, (k) => ({
      ...k,
      value: k.value + by[index],
    }));
  doc.updateObject(cam.id, { rotation_euler: cam.rotation_euler.map((v, i) => v + by[i]) as Vec3 });
  const zoom = pose.lens / now.lens;
  const longer = (h: Keyframe['handle_left']): typeof h => h && [h[0], h[1] * zoom];
  change({ target_type: 'camera', target_id: cam.data, path: 'lens', index: 0 }, (k) => ({
    ...k,
    value: k.value * zoom,
    ...(k.handle_left && { handle_left: longer(k.handle_left) }),
    ...(k.handle_right && { handle_right: longer(k.handle_right) }),
  }));
  doc.updateCamera(cam.data, { lens: doc.getCamera(cam.data)!.lens * zoom });
  return true;
}

/**
 * Puts a shot's camera to a pose and keys its move from there: as much of it as there is time and room for, or
 * `amount`. `aboard`: what it goes along with, and where that lies when the camera stands so. The answer: how much of
 * the move there is.
 */
export function putCamera(
  doc: SceneDoc,
  s: ShotData,
  pose: CameraPose,
  amount: number | null,
  aboard: { on: string; at: Mat4; level: boolean } | null = null,
): number {
  if (!aboard) return keyCamera(doc, s, pose, amount, []);
  const { on, at, level } = aboard;
  const tie = tieTo(doc, on, at, level);
  return whileStill(doc, new Map([[on, [{ at }]]]), () => keyCamera(doc, s, pose, amount, [tie]));
}

function keyCamera(
  doc: SceneDoc,
  s: ShotData,
  pose: CameraPose,
  amount: number | null,
  constraints: ConstraintData[],
): number {
  s.camera = ownCamera(doc, s, pose.lens);
  const shots = getShots(doc);
  setShots(
    doc,
    shots.map((x) => (x.id === s.id ? s : x)),
  );
  const strength = amount ?? freeAmount(new DeskScene(doc), s, pose);
  // any other constraint would turn it away from where it is put
  doc.updateObject(s.camera, { constraints });
  applyCameraMove(doc, s.camera, s.move, {
    frame_start: s.frame_start,
    frame_end: s.frame_end,
    amount: strength,
    moving: movingFrames(doc, s),
    seed: s.id,
    subjects: s.subjects,
    start: pose,
  });
  return strength;
}
