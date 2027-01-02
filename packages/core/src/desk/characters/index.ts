import type { Vec3 } from '../../math/types';
import type { SceneDoc } from '../../doc/scene-doc';
import type { FrameState } from '../../eval/frame-state';
import { OperatorError } from '../../operators/context';
import { filmGround } from '../../sets/footing';
import { DESK_PROPS } from '../props';
import { buildActor, keyPose } from './actor';
import { holdObject, lookAtObject, mountActor, refreshDismounts, refreshReleases } from './attach';
import { cutActor as cut, uncutActor as uncut, type ActorCut } from './cut';
import { attachedTo } from './estimate';
import { keypointsOf, measureActor } from './keypoints';
import { letGoOfCircles, letGoToWalk } from '../../clips/pins';
import type { Manner } from '../../clips/act/walks';
import { actorPosition, moveActor, turnActor, yawOf, type MoveResult } from './locomotion';
import type { ActorInfo, ActorKeypoints, CreateActorOptions, PoseLayer } from './types';

/*
 * Actors of the director's desk (CHARACTERS; spec §8): segmented mannequins (humanoids) and
 * quadrupeds, each an ARMATURE object (desk_role 'actor') with one mesh part per bone,
 * BONE-parented (desk_actor = the armature's id). Locomotion keys the armature OBJECT's location
 * and rotation_euler[2] (the `root` bone stays at rest), so the object's transform is the actor's
 * position for checks, layouts, subject tracks and rideo exports. Gaits are explicit keys for every
 * cycle of a move, planned from footsteps so planted feet stay put. Hold and mount use CHILD_OF on a
 * bone subtarget with influence keyed 0→1 at the grab (inverse set there) and 1→0 at the release;
 * a rider's dismount and a held prop's release are keyed again whenever what carries them moves,
 * turns or changes pose (through a mount to its riders' props, and so on).
 *
 * Modules: types (names and constants), rig (shared vocabulary), mannequin / quadruped (bodies),
 * kinds (registry), poses, actor (build, pose keys), layers (gestures over the legs' stance),
 * blend (hands kept out of the ground while a pose blends in), gait / locomotion (moves, turns),
 * attach (look, hold, ride), keypoints (measures), cut (elsewhere from a scene's first frame on).
 */

export * from './types';
export { BUILT_KINDS, defaultHeight as defaultActorHeight } from './kinds';
export { actorPosition } from './locomotion';
export { OPENPOSE18_KEYPOINTS, QUADRUPED_KEYPOINTS } from './keypoints';
export type { ActorCut } from './cut';
export {
  joinMixes,
  postureNumbers,
  styledGait,
  WALK_STYLE_DEFS,
  WALK_STYLES,
  type StyleMix,
  type WalkStyle,
  type WalkStyleDef,
} from './gait-styles';
export { habitOf, mixOf, walkMix, type Habit, type Styles } from './habit';
export { isGesture } from './layers';
export { MAX_ACTOR_HEIGHT, MIN_ACTOR_HEIGHT } from './actor';

/** Whether object `id` is an actor: an ARMATURE object with desk_role 'actor'. */
export function isActor(doc: SceneDoc, id: string): boolean {
  const y = doc.map('objects').get(id) as { get(key: string): unknown } | undefined;
  if (!y || typeof y.get !== 'function' || y.get('type') !== 'ARMATURE') return false;
  const props = y.get('custom_props') as Record<string, unknown> | undefined;
  return !!props && props[DESK_PROPS.role] === 'actor';
}

/**
 * Builds an actor (armature + parts) standing at `location` facing facing_deg, in `pose`
 * (unkeyed); returns the armature object, its parts and name. Heights: people to the top of the
 * head, animals at the withers.
 */
export function createActor(
  doc: SceneDoc,
  o: CreateActorOptions,
): { actor: string; parts: string[]; name: string } {
  return buildActor(doc, o);
}

/** The actor measured at the frame `fs` evaluates (world space). */
export function actorInfo(fs: FrameState, doc: SceneDoc, actorId: string): ActorInfo {
  return measureActor(fs, doc, actorId);
}

/**
 * Keypoints of the actor at the frame `fs` evaluates: OpenPose-18 for people, AP-10K's 17 for
 * quadrupeds (OPENPOSE18_KEYPOINTS, QUADRUPED_KEYPOINTS); nose, eyes and ears are fixed offsets on
 * the head bone.
 */
export function actorKeypoints(fs: FrameState, doc: SceneDoc, actorId: string): ActorKeypoints {
  return keypointsOf(fs, doc, actorId);
}

/**
 * Keys pose `pose` at `frame`, blended from the pose the actor has blend_frames earlier (default 6)
 * and held for hold_frames; without a frame the pose becomes the actor's unkeyed rest pose. `layer`
 * (default 'full'): 'full' keys the whole figure, as spec §8 has it and as rideo draws its mark
 * poses (the rideo import keys a 'point' mark after a 'sit' mark as a standing figure); 'auto' (the
 * default of desk.actor_pose) layers a gesture (HUMAN_GESTURES, ANIMAL_GESTURES) on an actor that
 * sits, kneels, crouches, lies, rides or moves its legs: only the spine, neck, head and the arms it
 * uses are keyed, and the actor keeps the hips and legs it has; 'upper' keys only the upper body.
 */
export function applyPose(
  doc: SceneDoc,
  actorId: string,
  pose: string,
  o?: { frame?: number; blend_frames?: number; hold_frames?: number; layer?: PoseLayer },
): void {
  keyPose(doc, actorId, pose, { ...o, layer: o?.layer ?? 'full' });
  refreshAttached(doc, actorId);
}

/**
 * Puts the actor elsewhere, in another pose or away from frame `c.frame` on, as a cut to another scene does:
 * all before that frame stays as it is, also when it is animated later.
 */
export function cutActor(doc: SceneDoc, actorId: string, c: ActorCut): void {
  cut(doc, actorId, c);
  refreshAttached(doc, actorId);
}

/** Takes the keys {@link cutActor} made at `frame` out again; `only`: 'scale', whether it is seen. */
export function uncutActor(doc: SceneDoc, actorId: string, frame: number, only?: 'scale'): void {
  if (uncut(doc, actorId, frame, only)) refreshAttached(doc, actorId);
}

/**
 * Keys again what depends on where an actor's bones are: its riders' dismounts and its props'
 * releases, then the same for each actor attached to it (a rider's props move with the mount).
 */
export function refreshAttached(doc: SceneDoc, actorId: string, seen = new Set<string>()): void {
  if (seen.has(actorId)) return;
  seen.add(actorId);
  refreshDismounts(doc, actorId);
  refreshReleases(doc, actorId);
  for (const id of attachedTo(doc, actorId)) if (isActor(doc, id)) refreshAttached(doc, id, seen);
}

/**
 * Keys the actor walking (running, trotting, galloping) from where it stands at frame_start through
 * `points`, at speed_mps or arriving at frame_end; returns the arrival frame and the length walked
 * (the path from where it stands, its corners rounded over a step or two).
 */
export function moveAlongPath(
  doc: SceneDoc,
  actorId: string,
  points: Vec3[],
  o: {
    frame_start: number;
    speed_mps?: number;
    frame_end?: number;
    gait?: string;
    face_path?: boolean;
    end_pose?: string;
  } & Manner,
): Pick<MoveResult, 'frame_end' | 'length_m' | 'frame_settled' | 'frame_closed'> & { let_go?: string[] } {
  const ground = filmGround(doc, o.frame_start);
  const r = moveActor(doc, actorId, points, { ...o, ...(ground && { ground }) });
  const gone = letGoToWalk(doc, actorId, o.frame_start, r.frame_settled);
  refreshAttached(doc, actorId);
  return {
    frame_end: r.frame_end,
    length_m: r.length_m,
    frame_settled: r.frame_settled,
    frame_closed: r.frame_closed,
    ...(gone.length ? { let_go: gone } : {}),
  };
}

/** Keys the actor turning on the spot to facing_deg, or towards `target`, ending at `frame` after turn_frames (default 8). */
export function faceTo(
  doc: SceneDoc,
  actorId: string,
  o: { facing_deg?: number; target?: Vec3; frame: number; turn_frames?: number },
): void {
  if (!Number.isFinite(o.frame)) throw new OperatorError('frame must be a number', 'INVALID_PARAMS');
  const turnFrames = Math.max(0, Math.round(o.turn_frames ?? 8));
  let yaw: number;
  if (o.target) {
    const at = actorPosition(doc, actorId, o.frame - turnFrames);
    const d: Vec3 = [o.target[0] - at[0], o.target[1] - at[1], 0];
    if (Math.hypot(d[0], d[1]) < 1e-6)
      throw new OperatorError('target is where the actor stands: give facing_deg instead', 'INVALID_PARAMS');
    yaw = yawOf(d);
  } else if (o.facing_deg !== undefined && Number.isFinite(o.facing_deg))
    yaw = (o.facing_deg * Math.PI) / 180;
  else throw new OperatorError('Give facing_deg or target', 'INVALID_PARAMS');
  turnActor(doc, actorId, { yaw, frame: o.frame, turnFrames });
  letGoToWalk(doc, actorId, o.frame - turnFrames, o.frame);
  refreshAttached(doc, actorId);
}

/** Keys the actor's head looking at object `target` (null: straight ahead again) from `frame`. */
export function lookAt(
  doc: SceneDoc,
  actorId: string,
  target: string | null,
  o: { frame: number; blend_frames?: number },
): void {
  lookAtObject(doc, actorId, target, o);
  refreshAttached(doc, actorId);
}

/**
 * Makes the actor hold `propId` from `frame` until release_frame: a CHILD_OF on the hand bone (an
 * animal's head), influence 0 → 1 over the frames before the grab with its inverse set there so the
 * prop glides into the hand, 1 → 0 at the release where its visual transform is keyed. A person
 * carries it in front of the body: the holding arm takes a carrying posture while it holds. Holding
 * the prop again with the same hand replaces the hold; another hand still holding it lets go at the
 * grab (a hand-off).
 */
export function holdProp(
  doc: SceneDoc,
  actorId: string,
  propId: string,
  o: { hand?: 'right' | 'left'; frame: number; release_frame?: number },
): void {
  holdObject(doc, actorId, propId, o);
  letGoOfCircles(doc, actorId, o.frame);
  refreshAttached(doc, actorId);
}

/**
 * Seats `riderId` on `mountId`'s saddle in the 'ride' pose from `frame` until dismount_frame (riding
 * the same mount again replaces the ride).
 */
export function mount(
  doc: SceneDoc,
  riderId: string,
  mountId: string,
  o: { frame: number; dismount_frame?: number },
): void {
  mountActor(doc, riderId, mountId, o);
  refreshAttached(doc, riderId);
}
