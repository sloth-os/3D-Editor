import type { Mat4, Vec3 } from '../math/types';
import type { SceneDoc } from '../doc/scene-doc';
import { dataAnimType } from '../anim/nla';
import type { AnimTargetType, CameraData, FCurve, Keyframe, ObjectData } from '../doc/types';
import { compose4, identity4, invert4, multiply4 } from '../math/mat4';
import { evaluateFCurve, sortedKeyframes } from '../anim/fcurve';
import { writeChannel } from '../anim/properties';
import { FrameState } from '../eval/frame-state';
import { shotSets, takenOut, wornIn, type TakenOut } from '../eval/shot-scene';
import { isTrimmable } from '../eval/trimmed';
import { liesAlways, liesAt, lyingThings, type LyingThings } from '../eval/still';
import { USUAL_OUTFIT, wornWith } from '../character/worn';
import { SceneRaycaster, type RaycastTarget } from '../generate/spatial';
import { collectionAncestry } from '../instancing/collections';
import { cameraFovY, orthoHalfExtents } from '../eval/camera';
import { RigidBodySimulator } from '../physics/rigid-body';
import { sanitizeRigidBodyWorld } from '../physics/settings';
import { sunDirection } from '../render/sky';
import {
  filmSetIds,
  isFilm,
  joinCasters,
  passing,
  readSetPieces,
  type SetPieces,
  type SetSpace,
  type SolidCaster,
} from '../sets/space';
import { HUMANOID_KINDS, actorInfo, isActor, type ActorKind } from './characters';
import { clipsMove, influencePath, isTie } from './aboard';
import { RIDE_PREFIX } from './characters/rig';
import { collapsedBox, hiddenByScale, maybeCollapsed } from './hide';
import { DESK_PROPS } from './props';
import { getDeskSettings, getShots } from './shots';
import { SEATED_HIPS, THIGH_DOWN, pointInside, type BodySeat } from './stand';

/*
 * Screen-space and scene-reading helpers of the director's desk, shared by the solver, plan
 * fitting, the line, camera moves and the checks.
 *
 * Coordinates: the editor is Z up with the front facing −Y; rideo (whose rules the desk follows) is
 * y up with z towards the audience. rideo (x, y, z) is editor (x, −z, y): a proper rotation, so
 * dot and cross products, distances and sides agree in both. The solver works in rideo coordinates
 * (toRideo / toEditor at its boundary) so that its formulas read like rideo's; everything else works
 * in editor coordinates.
 *
 * A DeskScene reads one state of the document: frame states (with the rigid body simulation where
 * the scene has one) share one reading of the objects, subjects and camera views are cached per
 * frame. An object that is just its own animated channels (no parent, constraints, rigid body or
 * drivers: a camera, an actor walking on its marks) is read from its own F-curves, as a frame state
 * evaluates it, without evaluating the scene. Make a new one after changing the document.
 */

/** A point or direction in rideo's coordinates (metres, y up, z towards the audience). */
export interface RVec {
  x: number;
  y: number;
  z: number;
}

export const toRideo = (v: Readonly<Vec3>): RVec => ({ x: v[0], y: v[2], z: -v[1] });
export const toEditor = (r: RVec): Vec3 => [r.x, -r.z, r.y];

/** Near plane of the desk's projections (m), as rideo's projectPoint. */
export const DESK_NEAR = 0.05;

/** The channels an object's world matrix is made of when nothing else moves it. */
const TRANSFORM_PATHS: ReadonlySet<string> = new Set(['location', 'rotation_euler', 'scale']);
/** Where each of them goes in DeskScene.ownTransform's location, rotation and scale. */
const TRANSFORM_SLOTS: ReadonlyMap<string, 0 | 1 | 2> = new Map([
  ['location', 0],
  ['rotation_euler', 1],
  ['scale', 2],
]);

/** rideo's default sun: azimuth 135° (front right), elevation 40°. */
export const DEFAULT_SUN_AZIMUTH_DEG = 135;
export const DEFAULT_SUN_ELEVATION_DEG = 40;

/**
 * Custom property naming a landmark's (or a model part's) shape as rideo's landmarks do; 'water'
 * lets cameras stand in it (rideo's landmark shape 'water': the rideo import sets it).
 */
export const DESK_SHAPE_PROP = 'desk_shape';

/** Custom property built-in store models give their parts (CATALOG: water surfaces are parts named `water`). */
export const STORE_PART_PROP = 'store_part';

/** Nouns that name open water: a landmark whose label ends in one is water when nothing marks its shape. */
const WATER_NOUNS: ReadonlySet<string> = new Set([
  'water',
  'waters',
  'sea',
  'ocean',
  'lake',
  'pond',
  'river',
  'pool',
  'stream',
  'bay',
  'lagoon',
  'creek',
  'brook',
  'canal',
  'puddle',
  'loch',
  'harbour',
  'harbor',
  'reservoir',
  'fjord',
  'estuary',
  'shallows',
  'surf',
  'waves',
]);

/** Words that start what qualifies a label's noun ("the pond by the barn", "a lake of fire"). */
const LABEL_QUALIFIERS: ReadonlySet<string> = new Set([
  'with',
  'by',
  'near',
  'of',
  'in',
  'on',
  'at',
  'behind',
  'beside',
  'next',
  'and',
  'under',
  'over',
  'from',
  'to',
  'for',
  'across',
  'along',
  'past',
  'beyond',
  'between',
]);

/**
 * Whether a landmark label names water: its head noun (the last word before a qualifier such as
 * "by the barn") is one of open water's (the lake, a swimming pool, the bay). Words that only start
 * with one do not count: the lakeside cabin, a pool table, the seats and the research hut are solid.
 */
export function isWaterLabel(label: string): boolean {
  const words = label.toLowerCase().match(/[a-z]+/g) ?? [];
  const cut = words.findIndex((w, i) => i > 0 && LABEL_QUALIFIERS.has(w));
  const head = (cut > 0 ? words.slice(0, cut) : words).at(-1);
  return !!head && WATER_NOUNS.has(head);
}

const EPS = 1e-9;
const NOTHING_OUT: ReadonlySet<string> = new Set();

/** How far below its soles (m) an actor's body must reach to rest on it (a lying animal, hooves up). */
const BODY_REST_M = 0.1;

/**
 * How far above the floor under it (m) the bottom of a prop must be for the prop to fly: a kite in
 * the sky, a ball high in its flight, a balloon (a cup on a table or a lamp on a shelf rests on them).
 */
export const AIRBORNE_M = 1;

/**
 * A following group without actors heads where it travels over this many seconds around a frame
 * (DeskScene.groupHeading), when it travels more than HEADING_MIN_M there.
 */
export const HEADING_WINDOW_S = 0.5;
export const HEADING_MIN_M = 0.05;

/** Whether an actor kind is an animal (any kind but a person's: framed by its body length too). */
export const isAnimalKind = (kind: string): boolean =>
  !!kind && !(HUMANOID_KINDS as readonly string[]).includes(kind as ActorKind);

export const v3add = (a: Readonly<Vec3>, b: Readonly<Vec3>): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const v3sub = (a: Readonly<Vec3>, b: Readonly<Vec3>): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const v3mul = (a: Readonly<Vec3>, k: number): Vec3 => [a[0] * k, a[1] * k, a[2] * k];
export const v3dot = (a: Readonly<Vec3>, b: Readonly<Vec3>): number =>
  a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const v3cross = (a: Readonly<Vec3>, b: Readonly<Vec3>): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
export const v3len = (a: Readonly<Vec3>): number => Math.hypot(a[0], a[1], a[2]);
/** Unit vector of `a` (`fallback` when it has no length). */
export function v3norm(a: Readonly<Vec3>, fallback: Readonly<Vec3> = [0, -1, 0]): Vec3 {
  const l = v3len(a);
  return l > EPS ? [a[0] / l, a[1] / l, a[2] / l] : [fallback[0], fallback[1], fallback[2]];
}
/** `a` on the floor (z = 0). */
export const v3flat = (a: Readonly<Vec3>): Vec3 => [a[0], a[1], 0];

const isRecord = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);

/** A custom property of an object as a string ('' when absent). */
export function deskProp(o: Pick<ObjectData, 'custom_props'> | null | undefined, key: string): string {
  const v = o && isRecord(o.custom_props) ? o.custom_props[key] : undefined;
  return typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '';
}

/**
 * Whether a set piece is water that cameras may stand in (rideo's landmark shape 'water'): its
 * desk_shape when it has one, else a built-in model's water part (store_part 'water'), else for a
 * piece that is not a model's part (`part` false) its label (desk_label, else its name) naming
 * water by its head noun ({@link isWaterLabel}).
 */
export function isWater(o: Pick<ObjectData, 'custom_props' | 'name'>, part = false): boolean {
  const shape = deskProp(o, DESK_SHAPE_PROP).trim().toLowerCase();
  if (shape) return shape === 'water';
  if (deskProp(o, STORE_PART_PROP) === 'water') return true;
  return !part && isWaterLabel(deskProp(o, DESK_PROPS.label) || o.name);
}

/** A numeric custom property (null when absent or not a finite number). */
export function deskNumber(
  o: Pick<ObjectData, 'custom_props'> | null | undefined,
  key: string,
): number | null {
  const v = o && isRecord(o.custom_props) ? o.custom_props[key] : undefined;
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : Number.NaN;
  return Number.isFinite(n) ? n : null;
}

/**
 * The aspect ratio (width / height) the desk solves and checks shots for: the desk setting, else the
 * render resolution's.
 */
export function deskAspect(doc: SceneDoc): number {
  const desk = getDeskSettings(doc);
  if (desk.aspect) return desk.aspect;
  const r = doc.getRender();
  const w = Number(r.resolution_x);
  const h = Number(r.resolution_y);
  return w > 0 && h > 0 ? w / h : 16 / 9;
}

/** rideo's sun direction (towards the sun) in editor coordinates, from its azimuth and elevation in degrees. */
export function rideoSunVector(azimuthDeg: number, elevationDeg: number): Vec3 {
  const az = (azimuthDeg * Math.PI) / 180;
  const el = (elevationDeg * Math.PI) / 180;
  return toEditor({ x: Math.sin(az) * Math.cos(el), y: Math.sin(el), z: Math.cos(az) * Math.cos(el) });
}

// ---------------------------------------------------------------- bounds

/** Axis-aligned box (world space). */
export interface Box {
  min: Vec3;
  max: Vec3;
}

const emptyBox = (): Box => ({ min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] });
const boxEmpty = (b: Box): boolean => !(b.min[0] <= b.max[0] && b.min[1] <= b.max[1] && b.min[2] <= b.max[2]);

function growBox(b: Box, p: Readonly<Vec3>): void {
  for (let k = 0; k < 3; k++) {
    if (p[k] < b.min[k]) b.min[k] = p[k];
    if (p[k] > b.max[k]) b.max[k] = p[k];
  }
}

function transform(m: Readonly<Mat4>, p: Readonly<Vec3>): Vec3 {
  return [
    m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12],
    m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13],
    m[2] * p[0] + m[6] * p[1] + m[10] * p[2] + m[14],
  ];
}

/** Grows `b` by the eight corners of the local box `local` placed by `m`. */
function growByCorners(b: Box, local: Box, m: Readonly<Mat4>): void {
  for (let c = 0; c < 8; c++)
    growBox(
      b,
      transform(m, [
        c & 1 ? local.max[0] : local.min[0],
        c & 2 ? local.max[1] : local.min[1],
        c & 4 ? local.max[2] : local.min[2],
      ]),
    );
}

// ---------------------------------------------------------------- subjects and cameras

/** A shot subject at one frame (editor coordinates): where it stands, its height and which way it faces. */
export interface DeskSubject {
  id: string;
  name: string;
  /** An actor (desk_role 'actor'): rideo's characters; other subjects are props and set pieces. */
  actor: boolean;
  /**
   * Its mark on the floor (rideo's mark): the actor object's origin, where locomotion puts the
   * actor, at the height its body rests on (its soles, or the body of one lying down); the bottom
   * centre of a prop's bounds.
   */
  feet: Vec3;
  eyes: Vec3;
  chest: Vec3;
  /** Top of the head (actors) or of the bounds. */
  head: Vec3;
  /** head − feet height (the posed height). */
  height: number;
  /** An actor's height standing, however it is posed (its desk_height_m, by its scale); others': their height. */
  stature: number;
  /**
   * Measured on its posed body (CHARACTERS' actorInfo): its chest, eyes and head are where the pose
   * puts them (a seated actor's face is ahead of its mark, a lying one's far from it). Otherwise
   * they stand straight over its feet, as rideo's figures do.
   */
  posed: boolean;
  /** Unit horizontal direction it faces (front = the object's −Y). */
  facing: Vec3;
  /** Unit horizontal direction its face looks (an actor's head turned with a look: ActorInfo face); absent: its facing. */
  face?: Vec3;
  /** World bounds of its geometry. */
  bounds: Box;
  center: Vec3;
  /**
   * An animal (an actor of any kind but a person's, by its desk_kind): long rather than tall, framed
   * by its body length as well as its height.
   */
  animal: boolean;
  /**
   * An animal's body along its facing: its front (nose) and back (tail) ends at the height of the
   * middle of its bounds, and the length between them; null for other subjects.
   */
  extent: { front: Vec3; back: Vec3; length: number } | null;
  /**
   * A prop flying: its bottom more than AIRBORNE_M above the floor under it (a kite, a ball high in
   * its flight). It is measured where it is, as every prop is: its feet are the bottom of its bounds.
   */
  airborne: boolean;
  /**
   * Put away at this frame: its world matrix collapsed by a hide key (hide.ts hiddenByScale; a kite
   * after desk.tether_fly's after: 'hide', an actor the rideo import hides in shots it is not cast
   * in), so nothing of it shows. Its points are where it was put away; the solver and the checks
   * leave it out at such frames.
   */
  hidden: boolean;
}

/** A camera at one frame: its basis (no roll for the desk's cameras) and the tangents of its half field of view. */
export interface CameraView {
  position: Vec3;
  forward: Vec3;
  right: Vec3;
  up: Vec3;
  lens: number;
  ortho: boolean;
  /** tan of half the horizontal and vertical field of view (perspective), or the half extents (ortho). */
  tanH: number;
  tanV: number;
}

/** Projection of a point: x right and y up in [−1, 1] inside the frame, depth along the view (NaN x/y behind it). */
export interface Projected {
  x: number;
  y: number;
  depth: number;
}

/** rideo's lens tangents: tan of half the field of view of a lens on its 36 mm wide sensor. */
export function lensTangents(lensMm: number, aspect: number): { tanH: number; tanV: number } {
  const tanH = 36 / 2 / Math.max(1, lensMm);
  return { tanH, tanV: tanH / Math.max(0.1, aspect) };
}

/**
 * The view of a camera at `position` looking at `target` with no roll (rideo's cameraBasis): straight
 * up or down, the top of the frame is the back of the set (+Y).
 */
export function viewFromPose(
  position: Readonly<Vec3>,
  target: Readonly<Vec3>,
  lens: number,
  aspect: number,
): CameraView {
  const forward = v3norm(v3sub(target, position), [0, 1, 0]);
  const right = Math.abs(forward[2]) > 0.999 ? ([1, 0, 0] as Vec3) : v3norm(v3cross(forward, [0, 0, 1]));
  const up = v3cross(right, forward);
  return { position: [...position], forward, right, up, lens, ortho: false, ...lensTangents(lens, aspect) };
}

/** rideo's projectPoint: x right and y up in [−1, 1] in the frame; NaN when not in front of the near plane. */
export function projectPoint(view: CameraView, p: Readonly<Vec3>): Projected {
  const d = v3sub(p, view.position);
  const depth = v3dot(d, view.forward);
  if (view.ortho) return { x: v3dot(d, view.right) / view.tanH, y: v3dot(d, view.up) / view.tanV, depth };
  if (depth <= DESK_NEAR) return { x: Number.NaN, y: Number.NaN, depth };
  return { x: v3dot(d, view.right) / (depth * view.tanH), y: v3dot(d, view.up) / (depth * view.tanV), depth };
}

/** Whether a projected point is in the picture (rideo's inPicture). */
export const inPicture = (p: Pick<Projected, 'x' | 'y'>, margin = 1): boolean =>
  Number.isFinite(p.x) && Math.abs(p.x) <= margin && Math.abs(p.y) <= margin;

/** An F-curve and its keyframes in frame order (anim/fcurve.ts sortedKeyframes). */
interface SortedCurve {
  fc: FCurve;
  keys: Keyframe[];
}

/** A solid volume a camera must not stand in: the oriented box of a mesh's stored geometry. */
interface Solid {
  /** The object carrying the desk role (a model's root) and its label. */
  owner: string;
  label: string;
  inverse: Mat4;
  local: Box;
}

/** Whether a piece of a set is a copy low enough to be trimmed before a lens. */
const trimmable = (t: RaycastTarget): boolean => !!t.instancer && isTrimmable(t.mesh, t.matrix);

/**
 * One reading of the document for the desk at any frame. Frames are evaluated as the viewport shows
 * them, with the rigid body simulation (from the document's shared cache) where the scene has one.
 *
 * A scene can take everything but its cameras from another, earlier reading (`subjects`): what the
 * solver writes while it places shots is camera keys, so a solve measures its subjects once and reads
 * each new camera pose afresh. Only valid while nothing else changed since that reading and nothing
 * but cameras depends on a camera ({@link DeskScene.camerasLeadNothing}).
 */
export class DeskScene {
  readonly aspect: number;
  /** The scene's objects as stored, by id. */
  readonly objects: ReadonlyMap<string, ObjectData>;
  private readonly frames = new Map<number, FrameState>();
  private base: FrameState | null = null;
  private readonly subjects = new Map<string, DeskSubject | null>();
  private readonly views = new Map<string, CameraView | null>();
  private readonly meshBoxes = new Map<string, Box | null>();
  private readonly solidLists = new Map<number, Solid[]>();
  private readonly rayLists = new Map<string, SolidRays>();
  private readonly viewLists = new Map<string, SolidRays>();
  private readonly clearedLists = new WeakMap<SolidRays, SolidRays>();
  /** What the film's sets put in the way: read by the sets that are shown, placed by frame. */
  private readonly setPieces = new Map<string, SetPieces | null>();
  private readonly setSpaces = new Map<string, SetSpace | null>();
  /** The film's set each collection belongs to, null for none. */
  private readonly setOf = new Map<string, string | null>();
  /**
   * The film's sets, and the frames of the shots with the sets each shows (null: all), what it leaves out, what its
   * people wear, and whether it looks through plants.
   */
  private setShots: {
    all: string[];
    shots: ({
      from: number;
      to: number;
      sets: string[] | null;
      through: boolean;
      wears: Record<string, string>;
    } & TakenOut)[];
  } | null = null;
  /** Datablocks' own F-curves (`type:id`; null: a driver writes the datablock too). */
  private readonly curveLists = new Map<string, SortedCurve[] | null>();
  /** Objects' own F-curves by `path:index` (null: a driver writes the object), see {@link channel}. */
  private readonly channelMaps = new Map<string, Map<string, SortedCurve> | null>();
  /** The datablocks drivers or clips write, or that are held on twos (`type:id`). */
  private driven: Set<string> | null = null;
  private childList: Map<string, string[]> | null = null;
  /** The last ownWorld of each object (its frame and matrix): readers ask for one object's at a frame several times in a row. */
  private readonly lastOwn = new Map<string, { frame: number; world: Mat4 | null }>();
  private readonly physics: boolean;
  private readonly sim = new RigidBodySimulator();
  /** Whether the scene is a film's, once asked. */
  private film: boolean | null = null;
  /** What lay still when this reading began (eval/still.ts). */
  private readonly lying: LyingThings | null;
  /** The reading subjects, set pieces and other objects than cameras come from (this one, or `subjects`). */
  private readonly reading: DeskScene;

  constructor(
    readonly doc: SceneDoc,
    o: { aspect?: number; physics?: boolean; subjects?: DeskScene } = {},
  ) {
    this.aspect = o.aspect ?? o.subjects?.aspect ?? deskAspect(doc);
    this.reading = o.subjects ? o.subjects.reading : this;
    this.lying = lyingThings(doc);
    // sharing a reading, only the cameras are read anew (in the document's order, by name)
    const from = this.reading !== this ? this.reading.objects : null;
    const list = from
      ? doc
          .objectIds()
          .map((id) => {
            const x = from.get(id);
            return x && x.type !== 'CAMERA' ? x : doc.getObject(id);
          })
          .filter((x): x is ObjectData => !!x)
          .sort((a, b) => a.name.localeCompare(b.name))
      : doc.listObjects();
    this.objects = new Map(list.map((x) => [x.id, x]));
    const world = sanitizeRigidBodyWorld(doc.getScene().rigidbody_world);
    this.physics =
      o.physics !== false && world.enabled && [...this.objects.values()].some((x) => !!x.rigid_body?.enabled);
  }

  /** Whether object `id` is read from the shared reading (everything but cameras, when there is one). */
  private shared(id: string): boolean {
    return this.reading !== this && this.objects.get(id)?.type !== 'CAMERA';
  }

  /**
   * Whether nothing but cameras depends on a camera: no other object is parented to one, constrained
   * to one (its own or its bones' constraints) or driven by one. Then a reading of the subjects stays
   * true while cameras are keyed (see the class comment).
   */
  camerasLeadNothing(): boolean {
    const cameras = [...this.objects.values()].filter((o) => o.type === 'CAMERA').map((o) => o.id);
    if (!cameras.length) return true;
    const names = new Set(cameras);
    const mentions = (v: unknown) => {
      const s = JSON.stringify(v ?? null);
      return cameras.some((id) => s.includes(id));
    };
    for (const o of this.objects.values()) {
      if (names.has(o.id)) continue;
      if (o.parent && names.has(o.parent)) return false;
      if (o.constraints?.some((c) => c.target && names.has(c.target))) return false;
      if (o.pose && mentions(o.pose)) return false;
    }
    return !mentions(this.doc.listDrivers().filter((d) => !names.has(d.target_id)));
  }

  /** The frame state of `frame` (cached; at most a few hundred kept). */
  frameState(frame: number): FrameState {
    const key = Number.isFinite(frame) ? frame : 0;
    let fs = this.frames.get(key);
    if (fs) return fs;
    const { lying } = this;
    const plain = new FrameState(this.doc, key, null, { lying, ...(this.base && { base: this.base }) });
    this.base ??= plain;
    fs = plain;
    if (this.physics) {
      const simulated = this.simulatedAt(key, plain);
      if (simulated) fs = new FrameState(this.doc, key, simulated, { base: plain, lying });
    }
    if (this.frames.size >= 256) this.frames.delete(this.frames.keys().next().value as number);
    this.frames.set(key, fs);
    return fs;
  }

  private simulatedAt(frame: number, fs: FrameState): Map<string, Mat4> | null {
    try {
      return this.sim.evaluate(this.doc, frame, {
        transformsAt: (f) =>
          new FrameState(this.doc, f, null, { base: fs, lying: this.lying }).allWorldMatrices(),
        meshOf: (id) => {
          const o = this.objects.get(id);
          return o?.type === 'MESH' && o.data ? this.doc.getMesh(o.data) : null;
        },
      });
    } catch {
      // a simulation the host refuses (memory) or that fails: the animated transforms
      return null;
    }
  }

  /** The world matrix of object `id` at `frame` (identity when it cannot be evaluated). */
  world(id: string, frame: number): Mat4 {
    if (this.shared(id)) return this.reading.world(id, frame);
    return this.ownWorld(id, frame) ?? this.frameState(frame).world(id) ?? identity4();
  }

  /**
   * A datablock's unmuted, keyed F-curves with their keys in frame order (found once: a curve is then
   * evaluated by binary search), or null when a driver or clips write it too.
   */
  private curvesOf(type: AnimTargetType, id: string): SortedCurve[] | null {
    const key = `${type}:${id}`;
    let out = this.curveLists.get(key);
    if (out === undefined) {
      this.driven ??= new Set(
        this.doc
          .listDrivers()
          .filter((d) => !d.mute)
          .map((d) => `${d.target_type}:${d.target_id}`),
      );
      // clips move what they play on as a driver does, and an object on twos holds its poses (hair and clothes that
      // swing are read from a frame state, as all bones are)
      for (const o of this.objects.values()) {
        const clips = clipsMove(this.doc, o);
        if (clips || (o.anim_step ?? 1) > 1) this.driven.add(`object:${o.id}`);
        const data = clips && o.data ? dataAnimType(o.type) : null;
        if (data) this.driven.add(`${data}:${o.data}`);
      }
      out = this.driven.has(key)
        ? null
        : this.doc
            .listFCurves(id)
            .filter((fc) => fc.target_type === type && !fc.mute && fc.keyframes.length > 0)
            .map((fc) => ({ fc, keys: sortedKeyframes(fc) }));
      this.curveLists.set(key, out);
    }
    return out;
  }

  /**
   * Object `id`'s own unmuted, keyed F-curves with their keys in frame order (read once per scene),
   * or null when a driver writes the object. Read only.
   */
  objectCurves(id: string): readonly { fc: FCurve; keys: readonly Keyframe[] }[] | null {
    if (this.shared(id)) return this.reading.objectCurves(id);
    return this.curvesOf('object', id);
  }

  /**
   * The value object `id`'s own F-curve gives its channel `path[index]` at `frame` (a location
   * component, a constraint's influence): undefined when the channel is not keyed, null when a driver
   * writes the object (read it from a frame state). The curves are read once per scene.
   */
  channel(id: string, path: string, index: number, frame: number): number | undefined | null {
    if (this.shared(id)) return this.reading.channel(id, path, index, frame);
    let map = this.channelMaps.get(id);
    if (map === undefined) {
      const curves = this.curvesOf('object', id);
      map = curves && new Map(curves.map((c) => [`${c.fc.path}:${c.fc.index}`, c]));
      this.channelMaps.set(id, map);
    }
    if (!map) return null;
    const c = map.get(`${path}:${index}`);
    return c ? evaluateFCurve(c.fc, Number.isFinite(frame) ? frame : 0, c.keys) : undefined;
  }

  /** Datablock `id` with its F-curves applied at `frame` (a frame state's animated value), or null when driven. */
  private ownValues<T>(
    type: AnimTargetType,
    id: string,
    raw: T,
    frame: number,
    paths?: ReadonlySet<string>,
  ): T | null {
    const curves = this.curvesOf(type, id);
    if (!curves) return null;
    const at = Number.isFinite(frame) ? frame : 0;
    const out = { ...raw } as Record<string, unknown>;
    for (const { fc, keys } of curves) {
      if (paths && !paths.has(fc.path)) continue;
      const v = evaluateFCurve(fc, at, keys);
      if (v !== undefined) writeChannel(out, fc.path, fc.index, v);
    }
    return out as T;
  }

  /**
   * The world matrix of an object that is just its own channels and its parents' at `frame`: no
   * constraints, waves, rigid body or drivers on it or on any parent, and no bone parent; its location,
   * rotation and scale as its F-curves give them, times its parent's world: what a frame state
   * evaluates for it, without evaluating the scene (a baked prop under its model's root, a lake's
   * water part). Null for other objects.
   */
  private ownWorld(id: string, frame: number, depth = 0): Mat4 | null {
    const last = this.lastOwn.get(id);
    if (last && last.frame === frame) return last.world;
    const world = this.ownWorldAt(id, frame, depth);
    this.lastOwn.set(id, { frame, world });
    return world;
  }

  /** Whether constraints may move an object at a frame: a tie to what somebody is aboard of counts only there. */
  private isHeld(o: ObjectData, frame: number): boolean {
    return !!o.constraints?.some(
      (c) => !isTie(c) || this.channel(o.id, influencePath(c.name), 0, frame) !== 0,
    );
  }

  /** ownWorld, worked out. */
  private ownWorldAt(id: string, frame: number, depth: number): Mat4 | null {
    const lies = this.lying && liesAt(this.lying, id, frame);
    if (lies) return lies;
    const o = this.objects.get(id);
    if (!o || o.float || this.isHeld(o, frame) || o.rigid_body?.enabled || depth > 64) return null;
    if (
      o.parent &&
      (o.parent === id || !this.objects.has(o.parent) || (o.parent_type === 'BONE' && o.parent_bone))
    )
      return null;
    const own = this.ownTransform(id, o, frame);
    if (!own) return null;
    const local = compose4(own[0], own[1], own[2]);
    if (!o.parent) return local;
    const parent = this.ownWorld(o.parent, frame, depth + 1);
    return parent && multiply4(parent, local);
  }

  /**
   * Object `o`'s location, rotation and scale with its own F-curves applied at `frame` (what
   * ownValues gives for those channels, without copying the object: the desk's checks read it for
   * every frame of a keyed body), or null when a driver writes the object.
   */
  private ownTransform(id: string, o: ObjectData, frame: number): [Vec3, Vec3, Vec3] | null {
    const curves = this.curvesOf('object', id);
    if (!curves) return null;
    const at = Number.isFinite(frame) ? frame : 0;
    const t: [Vec3, Vec3, Vec3] = [
      [o.location[0], o.location[1], o.location[2]],
      [o.rotation_euler[0], o.rotation_euler[1], o.rotation_euler[2]],
      [o.scale[0], o.scale[1], o.scale[2]],
    ];
    for (const { fc, keys } of curves) {
      const slot = TRANSFORM_SLOTS.get(fc.path);
      if (slot === undefined || !Number.isInteger(fc.index) || fc.index < 0 || fc.index > 2) continue;
      const v = evaluateFCurve(fc, at, keys);
      if (v !== undefined) t[slot][fc.index] = v;
    }
    return t;
  }

  /**
   * The frames between which object `id`'s own channels and its parents' move it: the first and last
   * keys of their location, rotation and scale curves ([Infinity, -Infinity] when none is keyed: it
   * stands still), held before and after (CONSTANT extrapolation). Null when more may move it: a
   * constraint, waves, a rigid body, a driver, a bone parent (see ownWorld), or a curve that cycles,
   * extrapolates or has modifiers.
   */
  motionSpan(id: string): [number, number] | null {
    if (this.shared(id)) return this.reading.motionSpan(id);
    let lo = Infinity;
    let hi = -Infinity;
    const seen = new Set<string>();
    for (let cur: string | null = id; cur && !liesAlways(this.lying, cur);) {
      // it lies still in some shots alone
      if (this.lying?.has(cur)) return null;
      const o = this.objects.get(cur);
      if (!o || seen.has(cur) || o.float || o.constraints?.length || o.rigid_body?.enabled) return null;
      if (o.parent && (!this.objects.has(o.parent) || (o.parent_type === 'BONE' && o.parent_bone)))
        return null;
      seen.add(cur);
      const curves = this.curvesOf('object', cur);
      if (!curves) return null;
      for (const { fc, keys } of curves) {
        if (!TRANSFORM_PATHS.has(fc.path)) continue;
        if (fc.extrapolation !== 'CONSTANT' || fc.modifiers?.length) return null;
        lo = Math.min(lo, keys[0].frame);
        hi = Math.max(hi, keys[keys.length - 1].frame);
      }
      cur = o.parent;
    }
    return [lo, hi];
  }

  /** The world position of object `id`'s origin at `frame`. */
  origin(id: string, frame: number): Vec3 {
    const m = this.world(id, frame);
    return [m[12], m[13], m[14]];
  }

  /**
   * Whether object `id` is put away at `frame` by a hide key (its own or its parents'): its world
   * matrix may be collapsed (hide.ts maybeCollapsed) and its geometry, as {@link bounds} gathers it,
   * is less than a micrometre across (collapsedBox), which tells a store model in very large units
   * shown a few centimetres across, at a tiny world scale, from one put away. Without geometry, its
   * world matrix alone decides (hiddenByScale), and so it does for a kite's string (desk_role
   * 'string', as tether.ts tells them): a string of 300 m put away is still a few micrometres long.
   * In a film, what the shots there are without is hidden too (eval/shot-scene.ts), and whoever belongs to a set they
   * do not show.
   */
  hidden(id: string, frame: number): boolean {
    if (this.shared(id)) return this.reading.hidden(id, frame);
    const o = this.objects.get(id);
    if (o && this.offStage(o, frame)) return true;
    const world = this.world(id, frame);
    if (!maybeCollapsed(world)) return false;
    if (deskProp(o, DESK_PROPS.role) === 'string') return hiddenByScale(world);
    const box = emptyBox();
    this.eachMesh(id, frame, (local, m) => growByCorners(box, local, m));
    return boxEmpty(box) ? hiddenByScale(world) : collapsedBox(box);
  }

  /**
   * The objects of `ids` that are here (not gone) and, while any of them is, shown at `frame` (not
   * put away by a hide key): a group a camera follows or frames leaves its hidden members out.
   */
  private shownOf(ids: readonly string[], frame: number): string[] {
    const here = ids.filter((id) => this.objects.has(id));
    const shown = here.filter((id) => !this.hidden(id, frame));
    return shown.length ? shown : here;
  }

  /**
   * Where a group of objects is at `frame` (the point following moves follow): across the floor the
   * mean of their origins (a ball rolling ahead of a dog pulls the camera along); in height the mean
   * of its actors' origins when it has actors, else of all of them, so a prop never lifts or drops
   * the camera that follows actors (a bouncing ball, a carried basket, a kite: they move it across
   * the floor only). One object's is its origin. Ids of objects that are gone are left out, and those
   * put away at `frame` (hidden) while others are shown; null for none.
   */
  groupCentre(ids: readonly string[], frame: number): Vec3 | null {
    const here = this.shownOf(ids, frame);
    if (here.length === 1) return this.origin(here[0], frame);
    if (!here.length) return null;
    const actors = here.filter((id) => this.isActor(id));
    const c: Vec3 = [0, 0, 0];
    let z = 0;
    for (const id of here) {
      const p = this.origin(id, frame);
      c[0] += p[0] / here.length;
      c[1] += p[1] / here.length;
      if (!actors.length) z += p[2] / here.length;
      else if (actors.includes(id)) z += p[2] / actors.length;
    }
    c[2] = z;
    return c;
  }

  /**
   * Which way a following group heads at `frame` (unit, on the floor; a steadicam turns with it): the
   * facing of its actors (their mean; the first one's when they face every way at once), so a prop's
   * spin never turns the camera; a group without actors heads where it travels from HEADING_WINDOW_S
   * before `frame` to as long after it (within `span`), else where it travels over the span, else
   * nowhere new (−Y: the camera does not turn). Ids of objects that are gone are left out, and actors
   * put away at `frame` (hidden) while others are shown.
   */
  groupHeading(
    ids: readonly string[],
    frame: number,
    span: { frame_start: number; frame_end: number },
  ): Vec3 {
    const here = ids.filter((id) => this.objects.has(id));
    const actors = this.shownOf(
      here.filter((id) => this.isActor(id)),
      frame,
    );
    if (actors.length) {
      if (actors.length === 1) return this.facing(actors[0], frame);
      const sum = actors.map((id) => this.facing(id, frame)).reduce(v3add, [0, 0, 0] as Vec3);
      return v3len(sum) > 1e-6 ? v3norm(sum) : this.facing(actors[0], frame);
    }
    if (!here.length) return [0, -1, 0];
    const lo = Math.min(span.frame_start, span.frame_end);
    const hi = Math.max(span.frame_start, span.frame_end);
    const travel = (a: number, b: number): Vec3 | null => {
      const p = this.groupCentre(here, a);
      const q = this.groupCentre(here, b);
      if (!p || !q) return null;
      const d: Vec3 = [q[0] - p[0], q[1] - p[1], 0];
      return v3len(d) > HEADING_MIN_M ? v3norm(d) : null;
    };
    const fps = Math.max(1, this.doc.getScene().fps || 24);
    const w = Math.max(1, Math.round(HEADING_WINDOW_S * fps));
    const at = (f: number) => Math.min(hi, Math.max(lo, f));
    return travel(at(frame - w), at(frame + w)) ?? travel(lo, hi) ?? [0, -1, 0];
  }

  /** Children of each object (stored parenting). */
  children(id: string): readonly string[] {
    if (!this.childList) {
      const map = new Map<string, string[]>();
      for (const o of this.objects.values()) {
        if (!o.parent) continue;
        let list = map.get(o.parent);
        if (!list) map.set(o.parent, (list = []));
        list.push(o.id);
      }
      this.childList = map;
    }
    return this.childList.get(id) ?? [];
  }

  /**
   * The actor that actor `id` rides at `frame`: the target of a 'Ride …' CHILD_OF on it (CHARACTERS'
   * desk.actor_mount seats a rider on its mount's saddle) holding it then (unmuted, influence at
   * least ½), or null.
   */
  mountOf(id: string, frame: number): string | null {
    if (this.shared(id)) return this.reading.mountOf(id, frame);
    const rides = (cs: ObjectData['constraints'] | undefined) =>
      (cs ?? []).filter((c) => c.type === 'CHILD_OF' && c.name.startsWith(RIDE_PREFIX) && !!c.target);
    const o = this.objects.get(id);
    if (!rides(o?.constraints).length) return null;
    // the influence of a ride is keyed (it seats and dismounts): read as evaluated at the frame
    const evaluated = this.frameState(frame).get<ObjectData>('object', id) ?? o;
    const ride = rides(evaluated?.constraints).find(
      (c) => !c.mute && (c.influence ?? 1) >= 0.5 && this.objects.has(c.target!),
    );
    return ride ? ride.target! : null;
  }

  /** Whether one of actors `a` and `b` rides the other at `frame` (a rider and her mount move as one). */
  rideTogether(a: string, b: string, frame: number): boolean {
    return this.mountOf(a, frame) === b || this.mountOf(b, frame) === a;
  }

  /** Whether object `id` is an actor (desk_role 'actor'; armatures built by CHARACTERS and stand-ins). */
  isActor(id: string): boolean {
    return deskProp(this.objects.get(id), DESK_PROPS.role) === 'actor';
  }

  /** Whether object `id` is a prop (desk_role 'prop': a sign, a footbridge; not a landmark of the set). */
  isProp(id: string): boolean {
    return deskProp(this.objects.get(id), DESK_PROPS.role) === 'prop';
  }

  /** The scene's actors (desk_role 'actor'), in the document's order. */
  actorIds(): string[] {
    return [...this.objects.values()]
      .filter((o) => deskProp(o, DESK_PROPS.role) === 'actor')
      .map((o) => o.id);
  }

  /** The name of object `id` (its id when it is gone). */
  name(id: string): string {
    return this.objects.get(id)?.name ?? id;
  }

  /** Local bounds of a mesh datablock's stored geometry (cached). */
  private meshBox(meshId: string): Box | null {
    const key = `${meshId}:${this.doc.meshVersion(meshId)}`;
    if (this.meshBoxes.has(key)) return this.meshBoxes.get(key)!;
    const mesh = this.doc.getMesh(meshId);
    let box: Box | null = null;
    if (mesh && mesh.positions.length >= 3) {
      box = emptyBox();
      const p = mesh.positions;
      for (let i = 0; i + 2 < p.length; i += 3) growBox(box, [p[i], p[i + 1], p[i + 2]]);
      if (boxEmpty(box)) box = null;
    }
    this.meshBoxes.set(key, box);
    return box;
  }

  /** The local box of object `id`'s own geometry (meshes only), or null. */
  private localBox(id: string): Box | null {
    const o = this.objects.get(id);
    return o?.type === 'MESH' && o.data ? this.meshBox(o.data) : null;
  }

  /**
   * Calls `fn` with each mesh of object `id` and its descendants (cameras, lights, strings and other
   * actors below it left out): the local box of its stored geometry and its world matrix at `frame`.
   */
  private eachMesh(id: string, frame: number, fn: (local: Box, world: Readonly<Mat4>) => void): void {
    // the frame state only when a mesh is placed by more than its own and its parents' channels
    let fs: FrameState | null = null;
    const visit = (oid: string, root: boolean) => {
      const o = this.objects.get(oid);
      if (!o) return;
      if (!root) {
        if (o.type === 'CAMERA' || o.type === 'LIGHT') return;
        const role = deskProp(o, DESK_PROPS.role);
        if (role === 'actor' || role === 'string' || role === 'camera' || this.takenOff(o, frame)) return;
      }
      const local = this.localBox(oid);
      if (local)
        fn(local, this.ownWorld(oid, frame) ?? (fs ??= this.frameState(frame)).world(oid) ?? identity4());
      for (const c of this.children(oid)) visit(c, false);
    };
    visit(id, true);
  }

  /**
   * The oriented boxes of object `id`'s meshes and its descendants' at `frame` (as {@link bounds}
   * gathers them: cameras, lights, strings and other actors below it left out), each the local box
   * of its stored geometry and the inverse of its world matrix: an actor's body part by part, what a
   * line of sight is tested against (moves.ts shotOcclusions). Meshes scaled to nothing are left out.
   */
  bodyBoxes(id: string, frame: number): { inverse: Mat4; local: Box }[] {
    if (this.shared(id)) return this.reading.bodyBoxes(id, frame);
    const out: { inverse: Mat4; local: Box }[] = [];
    this.eachMesh(id, frame, (local, m) => {
      const det =
        m[0] * (m[5] * m[10] - m[6] * m[9]) -
        m[4] * (m[1] * m[10] - m[2] * m[9]) +
        m[8] * (m[1] * m[6] - m[2] * m[5]);
      if (Math.abs(det) > 1e-12) out.push({ inverse: invert4(m as Mat4), local });
    });
    return out;
  }

  /**
   * World bounds of object `id` and its descendants at `frame`: the stored geometry of their meshes
   * (cameras, lights, strings and other actors below it left out), else the origin of `id`.
   */
  bounds(id: string, frame: number): Box {
    if (this.shared(id)) return this.reading.bounds(id, frame);
    const box = emptyBox();
    this.eachMesh(id, frame, (local, m) => growByCorners(box, local, m));
    if (boxEmpty(box)) {
      const p = this.origin(id, frame);
      return { min: [...p], max: [...p] };
    }
    return box;
  }

  /**
   * The ends of object `id`'s geometry (as {@link bounds} measures it) along the horizontal unit
   * `axis` at `frame`, at the height of the middle of `box`: an animal's nose and tail when `axis`
   * is its facing. Null without geometry.
   */
  private extentAlong(id: string, frame: number, axis: Readonly<Vec3>, box: Box): DeskSubject['extent'] {
    let lo = Infinity;
    let hi = -Infinity;
    this.eachMesh(id, frame, (local, m) => {
      for (let c = 0; c < 8; c++) {
        const d = v3dot(
          transform(m, [
            c & 1 ? local.max[0] : local.min[0],
            c & 2 ? local.max[1] : local.min[1],
            c & 4 ? local.max[2] : local.min[2],
          ]),
          axis,
        );
        if (d < lo) lo = d;
        if (d > hi) hi = d;
      }
    });
    if (!(hi >= lo)) return null;
    const mid = boxCenter(box);
    const at = v3dot(mid, axis);
    return {
      front: v3add(mid, v3mul(axis, hi - at)),
      back: v3add(mid, v3mul(axis, lo - at)),
      length: hi - lo,
    };
  }

  /** The horizontal direction object `id` faces at `frame`: its −Y axis on the floor. */
  facing(id: string, frame: number): Vec3 {
    const m = this.world(id, frame);
    return v3norm([-m[4], -m[5], 0], [0, -1, 0]);
  }

  /**
   * Which way somebody looks (its face, else its body) at most of `frames`, on the floor: the look nearest to all
   * the others. Null where nothing of it shows.
   */
  looks(id: string, frames: readonly number[]): Vec3 | null {
    const all = frames.flatMap((f) => {
      const s = this.subject(id, f);
      return s && !s.hidden ? [s.face ?? s.facing] : [];
    });
    const near = (a: Readonly<Vec3>): number => all.reduce((n, b) => n + v3dot(a, b), 0);
    return all.reduce<Vec3 | null>((best, a) => (best && near(best) >= near(a) - 1e-9 ? best : a), null);
  }

  /**
   * The height of the floor under point `p` at `frame`: the top of the highest solid set piece
   * below it (or around it) other than object `id`'s own pieces, else the ground (z = 0).
   */
  floorUnder(id: string, p: Readonly<Vec3>, frame: number): number {
    let floor = 0;
    for (const s of this.solids(frame)) {
      if (s.owner === id) continue;
      // a ray straight down from p in the solid's own space: where it enters the box
      const q = transform(s.inverse, p);
      const d: Vec3 = [-s.inverse[8], -s.inverse[9], -s.inverse[10]];
      let t0 = -Infinity;
      let t1 = Infinity;
      let hit = true;
      for (let k = 0; k < 3 && hit; k++) {
        if (Math.abs(d[k]) < EPS) {
          hit = q[k] >= s.local.min[k] && q[k] <= s.local.max[k];
          continue;
        }
        const a = (s.local.min[k] - q[k]) / d[k];
        const b = (s.local.max[k] - q[k]) / d[k];
        t0 = Math.max(t0, Math.min(a, b));
        t1 = Math.min(t1, Math.max(a, b));
      }
      if (!hit || t1 < Math.max(t0, 0)) continue;
      floor = Math.max(floor, p[2] - Math.max(t0, 0));
    }
    return floor;
  }

  /**
   * Where actor `id` sits at `frame` (stand.ts BodySeat): its hips (its 'hips' bone) when they rest lower over
   * its soles than SEATED_HIPS of its built height (sitting, crouching, kneeling, lying), else null. In a film also
   * when neither thigh points down: the feet of a child on a bench hang, its hips are as high as when it stands.
   */
  seat(id: string, frame: number): BodySeat | null {
    const sub = this.subject(id, frame);
    // (one nobody can measure stands straight)
    if (!sub?.actor || !sub.posed) return null;
    const state = this.frameState(frame);
    const hips = state.boneMatrix(id, 'hips')?.matrix;
    if (!hips) return null;
    const height = sub.stature;
    const at: Vec3 = [hips[12]!, hips[13]!, hips[14]!];
    if (!Number.isFinite(height) || height <= 0) return null;
    const low = at[2] - sub.feet[2] < SEATED_HIPS * height;
    this.film ??= isFilm(this.doc);
    return low || (this.film && this.thighsLevel(id, state)) ? { hips: at, height } : null;
  }

  private thighsLevel(id: string, state: FrameState): boolean {
    const thighs = ['thigh.L', 'thigh.R'].map((b) => state.boneMatrix(id, b)?.matrix);
    return thighs.every((m) => !!m && m[6]! > THIGH_DOWN * Math.hypot(m[4]!, m[5]!, m[6]!));
  }

  /**
   * Subject `id` at `frame`. Actors are measured by CHARACTERS' actorInfo (head, eyes, chest,
   * facing), standing on their mark: the armature object's origin (not the middle of their soles,
   * which a seated or lying pose puts well away from the body), at the height of their soles, or of
   * their body when it rests lower (a lying animal). When CHARACTERS cannot measure an actor (one
   * that is not an armature), it stands on its origin, as tall as its desk_height_m (else its parts'
   * bounds), facing its −Y. Other subjects stand on the bottom of their bounds and are as tall as
   * them. Null when the object is gone.
   */
  subject(id: string, frame: number): DeskSubject | null {
    if (this.shared(id)) return this.reading.subject(id, frame);
    const key = `${id}@${frame}`;
    if (this.subjects.has(key)) return this.subjects.get(key)!;
    const s = this.measure(id, frame);
    this.subjects.set(key, s);
    return s;
  }

  private measure(id: string, frame: number): DeskSubject | null {
    const o = this.objects.get(id);
    if (!o) return null;
    const actor = deskProp(o, DESK_PROPS.role) === 'actor';
    const hidden = this.hidden(id, frame);
    if (actor && isActor(this.doc, id)) {
      try {
        const info = actorInfo(this.frameState(frame), this.doc, id);
        const mark = this.origin(id, frame);
        // the floor under it: its soles, or its body when that rests lower (a lying animal's hooves
        // are in the air)
        const low = info.bounds.min[2];
        const floor = Number.isFinite(low) && low < info.feet[2] - BODY_REST_M ? low : info.feet[2];
        const height = info.head_top[2] - floor;
        if (Number.isFinite(height) && height > 0) {
          const bounds: Box = { min: [...info.bounds.min], max: [...info.bounds.max] };
          const facing = v3norm(v3flat(info.facing), this.facing(id, frame));
          const face = info.face ? v3norm(v3flat(info.face), facing) : facing;
          const animal = isAnimalKind(info.kind);
          return {
            id,
            name: o.name,
            actor,
            feet: [mark[0], mark[1], floor],
            eyes: [...info.eyes],
            chest: [...info.chest],
            head: [...info.head_top],
            height,
            stature: this.stature(o, frame) ?? height,
            posed: true,
            facing,
            face,
            bounds,
            center: boxCenter(bounds),
            animal,
            extent: animal ? this.extentAlong(id, frame, facing, bounds) : null,
            airborne: false,
            hidden,
          };
        }
      } catch {
        // CHARACTERS cannot measure it: the parts' bounds below
      }
    }
    const bounds = this.bounds(id, frame);
    const center = boxCenter(bounds);
    if (actor) {
      const at = this.origin(id, frame);
      const stored = deskNumber(o, DESK_PROPS.heightM);
      const measured = bounds.max[2] - bounds.min[2];
      const height = stored && stored > 0 ? stored : measured > 0.01 ? measured : 1.7;
      const feet: Vec3 = [at[0], at[1], at[2]];
      const facing = this.facing(id, frame);
      const animal = isAnimalKind(deskProp(o, DESK_PROPS.kind));
      return {
        id,
        name: o.name,
        actor,
        feet,
        eyes: [at[0], at[1], at[2] + 0.93 * height],
        chest: [at[0], at[1], at[2] + 0.72 * height],
        head: [at[0], at[1], at[2] + height],
        height,
        stature: height,
        posed: false,
        facing,
        bounds,
        center,
        animal,
        extent: animal ? this.extentAlong(id, frame, facing, bounds) : null,
        airborne: false,
        hidden,
      };
    }
    const height = Math.max(0, bounds.max[2] - bounds.min[2]);
    const feet: Vec3 = [center[0], center[1], bounds.min[2]];
    return {
      id,
      name: o.name,
      actor,
      feet,
      eyes: [feet[0], feet[1], feet[2] + 0.93 * height],
      chest: [feet[0], feet[1], feet[2] + 0.72 * height],
      head: [feet[0], feet[1], bounds.max[2]],
      height,
      stature: height,
      posed: false,
      facing: this.facing(id, frame),
      bounds,
      center,
      animal: false,
      extent: null,
      airborne: feet[2] - this.floorUnder(id, feet, frame) > AIRBORNE_M,
      hidden,
    };
  }

  /** How tall an actor stands (m), null where it does not say. */
  private stature(o: ObjectData, frame: number): number | null {
    const stored = deskNumber(o, DESK_PROPS.heightM);
    if (!(stored && stored > 0)) return null;
    const m = this.world(o.id, frame);
    const scale = Math.hypot(m[8], m[9], m[10]);
    return scale > 1e-3 ? stored * scale : null;
  }

  /**
   * Camera object `id` at `frame` as it renders (its evaluated matrix and lens; the scene's aspect),
   * or null when it is not a camera.
   */
  camera(id: string, frame: number): CameraView | null {
    const key = `${id}@${frame}`;
    if (this.views.has(key)) return this.views.get(key)!;
    const view = this.measureCamera(id, frame);
    this.views.set(key, view);
    return view;
  }

  private measureCamera(id: string, frame: number): CameraView | null {
    const o = this.objects.get(id);
    if (!o || o.type !== 'CAMERA' || !o.data) return null;
    const stored = this.doc.getCamera(o.data);
    const own = stored && this.ownValues('camera', o.data, stored, frame);
    const cam = own ?? this.frameState(frame).get<CameraData>('camera', o.data) ?? stored;
    if (!cam) return null;
    const m = this.world(id, frame);
    const right = v3norm([m[0], m[1], m[2]], [1, 0, 0]);
    const up = v3norm([m[4], m[5], m[6]], [0, 0, 1]);
    const forward = v3norm([-m[8], -m[9], -m[10]], [0, 1, 0]);
    const position: Vec3 = [m[12], m[13], m[14]];
    if (cam.type === 'ORTHO') {
      const { halfW, halfH } = orthoHalfExtents(cam, this.aspect);
      return { position, forward, right, up, lens: cam.lens, ortho: true, tanH: halfW, tanV: halfH };
    }
    const tanV = Math.tan(cameraFovY(cam, this.aspect) / 2);
    return { position, forward, right, up, lens: cam.lens, ortho: false, tanH: tanV * this.aspect, tanV };
  }

  /**
   * Unit direction towards the key light, editor coordinates: the SKY world's sun, else the first
   * sun lamp (the set's own first), else rideo's default sun.
   */
  sun(frame: number): Vec3 {
    const world = this.doc.getWorld();
    if (world.environment === 'SKY') return sunDirection(world);
    const suns = [...this.objects.values()].filter((o) => {
      if (o.type !== 'LIGHT' || !o.data || o.hide_render) return false;
      return this.doc.getLight(o.data)?.type === 'SUN';
    });
    suns.sort(
      (a, b) =>
        Number(deskProp(b, DESK_PROPS.role) === 'set') - Number(deskProp(a, DESK_PROPS.role) === 'set'),
    );
    if (suns.length) {
      const m = this.world(suns[0].id, frame);
      return v3norm([m[8], m[9], m[10]], [0, 0, 1]);
    }
    return rideoSunVector(DEFAULT_SUN_AZIMUTH_DEG, DEFAULT_SUN_ELEVATION_DEG);
  }

  /** Whether the set is an interior (desk setting). */
  get interior(): boolean {
    return getDeskSettings(this.doc).interior;
  }

  /** Landmarks (desk_role 'landmark', visible in renders) with their labels and bounds at `frame`. */
  landmarks(frame: number): { id: string; label: string; bounds: Box }[] {
    if (this.reading !== this) return this.reading.landmarks(frame);
    const out: { id: string; label: string; bounds: Box }[] = [];
    for (const o of this.objects.values()) {
      if (deskProp(o, DESK_PROPS.role) !== 'landmark' || o.hide_render || this.offStage(o, frame)) continue;
      out.push({
        id: o.id,
        label: deskProp(o, DESK_PROPS.label) || o.name,
        bounds: this.bounds(o.id, frame),
      });
    }
    return out;
  }

  /**
   * The solid set pieces at `frame` (desk_role landmark, prop or set; actors left out, and water
   * ({@link isWater}): a water landmark, or the water parts of a model such as a fountain's), each
   * part of a model as its own oriented box.
   */
  solids(frame: number): Solid[] {
    if (this.reading !== this) return this.reading.solids(frame);
    const cached = this.solidLists.get(frame);
    if (cached) return cached;
    const fs = this.frameState(frame);
    const out: Solid[] = [];
    this.solidLists.set(frame, out);
    for (const o of this.objects.values()) {
      const role = deskProp(o, DESK_PROPS.role);
      if (role !== 'landmark' && role !== 'prop' && role !== 'set') continue;
      const label = deskProp(o, DESK_PROPS.label) || o.name;
      if (o.hide_render || isWater(o) || this.offStage(o, frame)) continue;
      const visit = (id: string, root: boolean) => {
        const x = this.objects.get(id);
        if (!x) return;
        if (!root && (x.type === 'CAMERA' || x.type === 'LIGHT' || deskProp(x, DESK_PROPS.role))) return;
        if (!root && isWater(x, true)) return;
        const local = this.localBox(id);
        if (local) {
          const extent = v3sub(local.max, local.min);
          // planes (the ground, the walls of a room) have nothing to stand in
          if (Math.min(extent[0], extent[1], extent[2]) > 1e-4)
            out.push({ owner: o.id, label, inverse: invert4(fs.world(id) ?? identity4()), local });
        }
        for (const c of this.children(id)) visit(c, false);
      };
      visit(o.id, true);
    }
    return out;
  }

  /**
   * The meshes of the set pieces {@link solids} boxes, at `frame`, for rays: what the clear view, the
   * stand height and stands_inside (stand.ts) test against the geometry itself (an arched bridge's deck,
   * not its box; the room under a tree's crown, not the crown's box).
   */
  solidRays(frame: number): SolidRays {
    return this.reading.raysOf(frame, 'gone');
  }

  private raysOf(frame: number, without: keyof TakenOut): SolidRays {
    const key = `${frame} ${without}`;
    const cached = this.rayLists.get(key);
    if (cached) return cached;
    const out = this.leftOut(frame, without);
    const fs = this.frameState(frame);
    const targets: RaycastTarget[] = [];
    const owners = new Map<string, { owner: string; label: string }>();
    for (const o of this.objects.values()) {
      const role = deskProp(o, DESK_PROPS.role);
      if (role !== 'landmark' && role !== 'prop' && role !== 'set') continue;
      if (o.hide_render || isWater(o) || this.offStage(o, frame) || out.has(o.id)) continue;
      const label = deskProp(o, DESK_PROPS.label) || o.name;
      const visit = (id: string, root: boolean) => {
        const x = this.objects.get(id);
        if (!x) return;
        if (!root && (x.type === 'CAMERA' || x.type === 'LIGHT' || deskProp(x, DESK_PROPS.role))) return;
        if (!root && isWater(x, true)) return;
        // planes (the ground, the walls of a room) have nothing to stand in or on, as for solids
        const local = this.localBox(id);
        const solid =
          !!local && Math.min(...v3sub(local.max, local.min)) > 1e-4 && x.type === 'MESH' && !!x.data;
        const mesh = solid ? this.doc.getMesh(x.data!) : null;
        if (mesh) {
          targets.push({ id, objectId: id, instancer: null, mesh, matrix: fs.world(id) ?? identity4() });
          owners.set(id, { owner: o.id, label });
        }
        for (const c of this.children(id)) visit(c, false);
      };
      visit(o.id, true);
    }
    const rays: SolidRays = { rc: new SceneRaycaster(targets), owners };
    this.rayLists.set(key, rays);
    return rays;
  }

  /**
   * What the film's sets put in the way of people at `frame` (sets/space.ts): `sets`, else those of the shots
   * that cover the frame, at a frame no shot covers all of them. Null without any.
   */
  setSpace(frame: number, sets?: readonly string[]): SetSpace | null {
    return this.reading.spaceOf(frame, sets ?? this.reading.setsAt(frame), 'gone');
  }

  /** {@link setSpace} for a camera: without what the shots there are shown without. */
  viewSpace(frame: number): SetSpace | null {
    return this.reading.spaceOf(frame, this.reading.setsAt(frame), 'hidden');
  }

  private spaceOf(frame: number, sets: readonly string[], out: keyof TakenOut): SetSpace | null {
    if (!sets.length) return null;
    const without = this.leftOut(frame, out);
    const key = [...sets, ...(without.size ? ['without', ...without] : [])].join(' ');
    const at = `${frame} ${key}`;
    const was = this.setSpaces.get(at);
    if (was !== undefined) return was;
    let pieces = this.setPieces.get(key);
    if (pieces === undefined) {
      pieces = readSetPieces(this.doc, sets, frame, {
        moves: (id) => {
          const span = this.motionSpan(id);
          return !span || span[0] < span[1];
        },
        without,
      });
      this.setPieces.set(key, pieces);
    }
    const space = pieces?.at((id) => this.world(id, frame)) ?? null;
    this.setSpaces.set(at, space);
    return space;
  }

  /** The film's sets that are shown at `frame`, sorted. */
  private setsAt(frame: number): string[] {
    this.setShots ??= this.readSetShots();
    const { all, shots } = this.setShots;
    const on = shots.filter((s) => s.from <= frame && frame <= s.to);
    if (!all.length || !on.length || on.some((s) => !s.sets)) return all;
    const shown = new Set(on.flatMap((s) => s.sets!));
    return all.filter((id) => shown.has(id));
  }

  /** The things of the film's sets that all shots at `frame` are without (eval/shot-scene.ts). */
  private leftOut(frame: number, what: keyof TakenOut): ReadonlySet<string> {
    this.setShots ??= this.readSetShots();
    const on = this.setShots.shots.filter((s) => s.from <= frame && frame <= s.to);
    if (!on.length || on.some((s) => !s[what].size)) return NOTHING_OUT;
    return on.length === 1
      ? on[0][what]
      : new Set([...on[0][what]].filter((id) => on.every((s) => s[what].has(id))));
  }

  /** Whether an object is clothes of a character (character/worn.ts) that it does not wear in any shot at `frame`. */
  private takenOff(o: ObjectData, frame: number): boolean {
    const parts = wornWith(o.custom_props);
    if (!parts) return false;
    this.setShots ??= this.readSetShots();
    const actor = deskProp(o, DESK_PROPS.actor);
    const worn = this.setShots.shots
      .filter((s) => s.from <= frame && frame <= s.to)
      .map((s) => s.wears[String(actor)] ?? USUAL_OUTFIT);
    return !(worn.length ? worn : [USUAL_OUTFIT]).some((name) => parts.includes(name));
  }

  /**
   * Whether somebody is at another place of the film than the shots at `frame` show: in a set they do not show, or
   * left behind where the scene plays. Somebody put away by a hide key is not elsewhere.
   */
  elsewhere(id: string, frame: number): boolean {
    const o = this.objects.get(id);
    return !!o && this.offStage(o, frame);
  }

  /** Whether an object is in a set of the film that no shot at `frame` shows, or kept to other scenes. */
  private offStage(o: ObjectData, frame: number): boolean {
    this.setShots ??= this.readSetShots();
    const { all } = this.setShots;
    if (!all.length) return false;
    let set = this.setOf.get(o.collection);
    if (set === undefined) {
      set = collectionAncestry(this.doc, o.collection).find((id) => all.includes(id)) ?? null;
      this.setOf.set(o.collection, set);
    }
    return (!!set && !this.setsAt(frame).includes(set)) || this.leftOut(frame, 'gone').has(o.id);
  }

  private readSetShots(): NonNullable<DeskScene['setShots']> {
    const all = filmSetIds(this.doc).sort();
    const dressed = [...this.objects.values()].some((o) => wornWith(o.custom_props));
    if (!all.length && !dressed) return { all, shots: [] };
    const film = this.doc.getFilm();
    const shots = getShots(this.doc)
      .filter((s) => s.enabled)
      .map((s) => ({
        from: s.frame_start,
        to: s.frame_end,
        sets: shotSets(film, this.doc.getShotFilm(s.id)),
        through: !!this.doc.getShotFilm(s.id).through_plants,
        wears: wornIn(this.doc, film, this.doc.getShotFilm(s.id)),
        ...takenOut(this.doc, s.id),
      }));
    return { all, shots };
  }

  /** {@link solidRays} with the film's sets: everything somebody can stand on. */
  footRays(frame: number): SolidRays {
    return this.reading.joinedRays(frame, 'gone');
  }

  /**
   * The same for a camera: what can stand between it and somebody, without what is taken out for it and the plants
   * that are trimmed before a lens (eval/trimmed.ts), but where all shots there look through them.
   */
  viewRays(frame: number): SolidRays {
    return this.reading.clearedRays(frame);
  }

  /** The plants of the sets that are trimmed before the lens of a shot at `frame`; undefined: all stay. */
  trims(frame: number): ((t: RaycastTarget) => boolean) | undefined {
    return this.reading.trimsAt(frame);
  }

  private trimsAt(frame: number): ((t: RaycastTarget) => boolean) | undefined {
    this.setShots ??= this.readSetShots();
    const { all, shots } = this.setShots;
    const on = shots.filter((s) => s.from <= frame && frame <= s.to);
    return !all.length || (on.length && on.every((s) => s.through)) ? undefined : trimmable;
  }

  private clearedRays(frame: number): SolidRays {
    const rays = this.joinedRays(frame, 'hidden');
    const trimmed = this.trimsAt(frame);
    if (!trimmed) return rays;
    let cleared = this.clearedLists.get(rays);
    if (!cleared) {
      this.clearedLists.set(rays, (cleared = { rc: passing(rays.rc, trimmed), owners: rays.owners }));
    }
    return cleared;
  }

  private joinedRays(frame: number, what: keyof TakenOut): SolidRays {
    // nothing is taken out for the camera: the same rays
    const same = this.leftOut(frame, 'hidden').size === this.leftOut(frame, 'gone').size;
    const without = same ? 'gone' : what;
    const key = `${frame} ${without}`;
    const cached = this.viewLists.get(key);
    if (cached) return cached;
    const own = this.raysOf(frame, without);
    const space = this.spaceOf(frame, this.setsAt(frame), without);
    const out: SolidRays = space
      ? { rc: joinCasters(own.rc, space), owners: new Map([...own.owners, ...space.owners]) }
      : own;
    this.viewLists.set(key, out);
    return out;
  }

  /**
   * What a camera at `p` stands in at `frame`: a piece by its geometry (stand.ts pointInside, after its
   * box), or a piece or the ground of the film's sets; null in the open.
   */
  cameraIn(p: Readonly<Vec3>, frame: number): { owner: string; label: string } | null {
    const piece = this.insideSolid(p, frame) && pointInside(this.reading.raysOf(frame, 'hidden'), p);
    return piece || (this.viewSpace(frame)?.cameraIn(p, this.trims(frame)) ?? null);
  }

  /** The solid a point stands in at `frame` (see {@link solids}), or null. */
  insideSolid(
    p: Readonly<Vec3>,
    frame: number,
    solids = this.solids(frame),
  ): { owner: string; label: string } | null {
    for (const s of solids) {
      const q = transform(s.inverse, p);
      if (
        q[0] >= s.local.min[0] &&
        q[0] <= s.local.max[0] &&
        q[1] >= s.local.min[1] &&
        q[1] <= s.local.max[1] &&
        q[2] >= s.local.min[2] &&
        q[2] <= s.local.max[2]
      )
        return { owner: s.owner, label: s.label };
    }
    return null;
  }
}

/** The meshes of a scene's solid set pieces at a frame, for rays (DeskScene.solidRays). */
export interface SolidRays {
  rc: SolidCaster;
  /** The set piece each ray target (a mesh of it) belongs to: its id and label. */
  owners: ReadonlyMap<string, { owner: string; label: string }>;
}

export function boxCenter(b: Box): Vec3 {
  return [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, (b.min[2] + b.max[2]) / 2];
}
