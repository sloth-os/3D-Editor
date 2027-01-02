import {
  FrameState,
  blendPoses,
  fcurveKey,
  mirroredName,
  mirroredPose,
  poseAt,
  poseBonePath,
  poseChanges,
  rigSize,
  type ArmatureData,
  type BoneChannels,
  type ObjectData,
  type PoseChannels,
  type Vec3,
} from '@3d-editor/core';
import { run } from '../editor/editor';
import { toast } from '../app/store';
import type { ProjectSession } from '../project/session';
import { roleOf } from './bone-shapes';
import { clearOnTop, isOnTop, layOnTop, setFixHere, unsetFixHere } from './on-top';
import { poseClipboard, poseStateOf } from './pose-state';

/*
 * What the shortcuts and the Pose panel do with a pose: key, clear, copy, paste, mix. Each is one operator
 * and one undo step, and stores what the viewport showed.
 */

/** The armature being posed or, outside Pose Mode, the one that is active. */
export function posedRig(s: ProjectSession): { object: ObjectData; arm: ArmatureData } | null {
  const id = s.state.$activeId.value;
  const object = id ? s.doc.getObject(id) : null;
  const arm = object?.type === 'ARMATURE' && object.data ? s.doc.getArmature(object.data) : null;
  return object && arm ? { object, arm } : null;
}

/**
 * Bones with those that carry them: a hand or a foot is placed by its arm or leg, so what is keyed, copied
 * or mixed of a hand is the whole arm.
 */
export function withLimbs(arm: Pick<ArmatureData, 'bones'>, bones: readonly string[]): string[] {
  const parent = new Map(arm.bones.map((b) => [b.name, b.parent]));
  const out = new Set(bones);
  for (const b of bones) {
    if (roleOf(b) !== 'end') continue;
    const lower = parent.get(b);
    const upper = lower && parent.get(lower);
    for (const x of [lower, upper]) if (x && roleOf(x) === 'limb') out.add(x);
  }
  return [...out];
}

/** The bones an action is about: the chosen ones with their limbs; without any, all of them. */
export function chosenBones(s: ProjectSession, rig: { arm: ArmatureData }): string[] {
  const names = new Set(rig.arm.bones.map((b) => b.name));
  const chosen = poseStateOf(s).bones.value.filter((b) => names.has(b));
  return chosen.length ? withLimbs(rig.arm, chosen) : [...names];
}

const now = (s: ProjectSession) => Math.round(s.state.$frame.peek() * 1000) / 1000;

/**
 * The step that stores what shows of some bones at the current frame: keys or stored channels, or a correction on
 * top of the motion. `held`: the bones somebody took hold of, when others only followed.
 */
export function storing(
  s: ProjectSession,
  object: string,
  pose: Readonly<Record<string, Partial<BoneChannels>>>,
  held: readonly string[] = [],
  keyframe: boolean = s.state.$autoKeying.peek(),
): { operator: string; params: Record<string, unknown> } {
  const o = s.doc.getObject(object);
  if (o && isOnTop(s, o, Object.keys(pose))) return layOnTop(s, o, pose, held, now(s));
  return {
    operator: 'pose.transforms_set',
    params: { object, bones: pose, keyframe, ...(keyframe ? { frame: now(s) } : {}) },
  };
}

/** Stores a pose: the channels that differ from what shows, or all those given. */
export function setPose(
  s: ProjectSession,
  object: string,
  pose: Readonly<Record<string, Partial<BoneChannels>>>,
  keyframe?: boolean,
): boolean {
  if (!Object.keys(pose).length) return false;
  const { operator, params } = storing(s, object, pose, poseStateOf(s).bones.peek(), keyframe);
  return run(operator, params, 'ui');
}

/** The channels worth a key: turns always, places and sizes where they differ from rest or are animated. */
function worthKeying(s: ProjectSession, object: string, pose: PoseChannels, bones: readonly string[]) {
  const animated = (bone: string, channel: string) =>
    [0, 1, 2].some((index) => {
      const key = {
        target_type: 'object' as const,
        target_id: object,
        path: poseBonePath(bone, channel),
        index,
      };
      return !!s.doc.getFCurve(fcurveKey(key))?.keyframes.length;
    });
  const out: Record<string, Partial<BoneChannels>> = {};
  for (const b of bones) {
    const c = pose[b];
    if (!c) continue;
    out[b] = { rotation_euler: c.rotation_euler };
    if (c.location.some((v) => Math.abs(v) > 1e-6) || animated(b, 'location')) out[b].location = c.location;
    if (c.scale.some((v) => Math.abs(v - 1) > 1e-6) || animated(b, 'scale')) out[b].scale = c.scale;
  }
  return out;
}

/** Whether what is done to the chosen bones lies on top of the motion. */
export const posesOnTop = (s: ProjectSession, rig: { object: ObjectData; arm: ArmatureData }): boolean =>
  isOnTop(s, rig.object, chosenBones(s, rig));

/**
 * I: keys the chosen bones (all without a choice) as they show at the current frame. On top of motion it sets the
 * correction at hand here.
 */
export function keyPose(s: ProjectSession): boolean {
  const rig = posedRig(s);
  if (!rig) return false;
  if (posesOnTop(s, rig)) return setFixHere(s, rig.object, now(s));
  const pose = poseAt(s.doc, rig.object.id, now(s));
  // helpers that only follow other bones by constraints have nothing of their own to key
  const bones = chosenBones(s, rig).filter((b) => !rig.object.pose?.bones[b]?.constraints?.length);
  return setPose(s, rig.object.id, worthKeying(s, rig.object.id, pose, bones), true);
}

/** Alt+I: takes the keys of the chosen bones at the current frame away, or what a correction was set to there. */
export function unkeyPose(s: ProjectSession): boolean {
  const rig = posedRig(s);
  if (!rig) return false;
  const f = now(s);
  if (posesOnTop(s, rig)) return unsetFixHere(s, rig.object, f);
  const keys = chosenBones(s, rig).flatMap((b) =>
    ['location', 'rotation_euler', 'scale'].flatMap((c) =>
      [0, 1, 2].flatMap((index) => {
        const fcurve = fcurveKey({
          target_type: 'object',
          target_id: rig.object.id,
          path: poseBonePath(b, c),
          index,
        });
        const key = s.doc.getFCurve(fcurve)?.keyframes.find((k) => Math.abs(k.frame - f) < 1e-3);
        return key ? [{ fcurve, frame: key.frame }] : [];
      }),
    ),
  );
  if (!keys.length) {
    toast(`No keys on these bones at frame ${f}`);
    return false;
  }
  return run('anim.keyframes_remove', { keys }, 'hotkey');
}

/** Alt+G, Alt+R, Alt+S: back to rest, or to the motion under a correction. */
export function clearPose(s: ProjectSession, channel: keyof BoneChannels | 'all'): boolean {
  const rig = posedRig(s);
  if (!rig) return false;
  if (posesOnTop(s, rig)) return clearOnTop(s, rig.object, chosenBones(s, rig), channel, now(s));
  const rest: BoneChannels = { location: [0, 0, 0], rotation_euler: [0, 0, 0], scale: [1, 1, 1] };
  const part = channel === 'all' ? rest : { [channel]: rest[channel] };
  const shown = poseAt(s.doc, rig.object.id, now(s));
  const goal = Object.fromEntries(chosenBones(s, rig).map((b) => [b, { ...shown[b], ...part }]));
  return setPose(s, rig.object.id, poseChanges(shown, goal as PoseChannels));
}

export function copyPose(s: ProjectSession): boolean {
  const rig = posedRig(s);
  if (!rig) return false;
  const pose = poseAt(s.doc, rig.object.id, now(s));
  const chosen = new Set(chosenBones(s, rig));
  poseClipboard.value = {
    pose: Object.fromEntries(Object.entries(pose).filter(([b]) => chosen.has(b))),
    size: rigSize(rig.arm),
    from: `${rig.object.name}, frame ${now(s)}`,
  };
  toast(`Copied the pose of ${chosen.size} bone${chosen.size === 1 ? '' : 's'}`);
  return true;
}

/** A pose for a rig of another size: how far the hips go down follows the size of the body. */
export function fitPose(pose: PoseChannels, from: number | undefined, to: number | undefined): PoseChannels {
  const k = from && to ? to / from : 1;
  if (Math.abs(k - 1) < 1e-6) return pose;
  return Object.fromEntries(
    Object.entries(pose).map(([n, c]) => [n, { ...c, location: c.location.map((v) => v * k) as Vec3 }]),
  );
}

/** Ctrl+V, Ctrl+Shift+V: the copied pose, on the chosen bones or on all it has, also mirrored. */
export function pastePose(s: ProjectSession, flipped = false): boolean {
  const rig = posedRig(s);
  const clip = poseClipboard.value;
  if (!rig) return false;
  if (!clip) {
    toast('Copy a pose first (Ctrl+C)');
    return false;
  }
  const fitted = fitPose(clip.pose, clip.size, rigSize(rig.arm));
  return mixPose(s, rig.object.id, flipped ? mirroredPose(fitted) : fitted, 1);
}

/** The pose that shows when a share `t` of `goal` is mixed in; on the chosen bones when there are any. */
export function mixedPose(s: ProjectSession, object: string, goal: PoseChannels, t: number): PoseChannels {
  const shown = poseAt(s.doc, object, now(s));
  const arm = s.doc.getArmature(s.doc.getObject(object)?.data ?? '');
  const chosen = withLimbs(arm ?? { bones: [] }, poseStateOf(s).bones.peek()).filter((b) => goal[b]);
  return blendPoses(shown, goal, t, chosen.length ? new Set(chosen) : undefined);
}

export function mixPose(s: ProjectSession, object: string, goal: PoseChannels, t: number): boolean {
  const shown = poseAt(s.doc, object, now(s));
  const changes = poseChanges(shown, mixedPose(s, object, goal, t));
  if (!Object.keys(changes).length) return false;
  return setPose(s, object, changes);
}

/** Alt+A, A, Ctrl+I; the bones the others only follow are never chosen. */
export function chooseBones(
  s: ProjectSession,
  action: 'ALL' | 'NONE' | 'INVERT' | 'MIRROR' | 'PARENT' | 'CHILD',
) {
  const rig = posedRig(s);
  const state = poseStateOf(s);
  if (!rig) return;
  const names = rig.arm.bones
    .map((b) => b.name)
    .filter((b) => !rig.object.pose?.bones[b]?.constraints?.length);
  const now = state.bones.peek();
  const up = (b: string) => rig.arm.bones.find((x) => x.name === b)?.parent;
  const one = {
    ALL: () => names,
    NONE: () => [],
    INVERT: () => names.filter((b) => !now.includes(b)),
    MIRROR: () => now.map(mirroredName).filter((b) => names.includes(b)),
    PARENT: () => [...new Set(now.map((b) => up(b) || b))],
    CHILD: () => [...new Set(now.map((b) => names.find((n) => up(n) === b && /^(?!shoulder)/.test(n)) ?? b))],
  };
  state.bones.value = one[action]();
}

/** The world place of a bone's head and tail at a frame (tests, spots of the overlay). */
export function boneAt(s: ProjectSession, object: string, bone: string, frame = now(s)) {
  return new FrameState(s.doc, frame).boneMatrix(object, bone);
}
