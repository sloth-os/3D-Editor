import type { ActionData } from '../doc/types';
import type { Vec3 } from '../math/types';
import type { SceneDoc } from '../doc/scene-doc';
import { FrameState, type FramePreview } from '../eval/frame-state';
import { applyAction, nearestEuler } from '../anim/nla';
import { mirroredName } from '../anim/mirror';
import { REST_CHANNELS, type BoneChannels, type PoseChannels } from '../armature/pose-transform';
import { mixEuler } from './action';
import { objectCurves } from './channels';

/*
 * Poses as data: read from an armature at a frame or from a clip, mixed, mirrored, compared. What the
 * pose tools show while a pose is mixed is what pose.transforms_set then stores.
 */

const copy = (c: Partial<BoneChannels> | undefined): BoneChannels => ({
  location: [...(c?.location ?? REST_CHANNELS.location)] as Vec3,
  rotation_euler: [...(c?.rotation_euler ?? REST_CHANNELS.rotation_euler)] as Vec3,
  scale: [...(c?.scale ?? REST_CHANNELS.scale)] as Vec3,
});

const own = <T>(rec: Readonly<Record<string, T>>, key: string): T | undefined =>
  Object.hasOwn(rec, key) ? rec[key] : undefined;

/** The channels of every bone an armature shows at a frame, or would show with something else in its place. */
export function poseAt(
  doc: SceneDoc,
  object: string,
  frame: number,
  preview: FramePreview | null = null,
): PoseChannels {
  const bones = new FrameState(doc, frame, undefined, { preview }).posedBones(object);
  return Object.fromEntries(Object.entries(bones).map(([n, b]) => [n, copy(b)]));
}

/** A pose seen in the mirror: left and right change places. Exact for rigs symmetrical at rest. */
export function mirroredPose(pose: PoseChannels): PoseChannels {
  return Object.fromEntries(
    Object.entries(pose).map(([name, { location: l, rotation_euler: r, scale }]) => [
      mirroredName(name),
      {
        location: [-l[0] || 0, l[1], l[2]] as Vec3,
        rotation_euler: [r[0], -r[1] || 0, -r[2] || 0] as Vec3,
        scale: [...scale] as Vec3,
      },
    ]),
  );
}

/**
 * Between two poses: 0 is `from`, 1 is `to`; beyond them the change goes on. Rotations turn the short way.
 * The bones of `to` that `from` has, or those of them named.
 */
export function blendPoses(
  from: PoseChannels,
  to: PoseChannels,
  t: number,
  bones?: ReadonlySet<string>,
): PoseChannels {
  const out: Record<string, BoneChannels> = {};
  for (const [name, b] of Object.entries(to)) {
    const a = own(from, name);
    if (!a || (bones && !bones.has(name))) continue;
    const lerp = (x: Vec3, y: Vec3) => x.map((v, i) => v + (y[i] - v) * t) as Vec3;
    out[name] = {
      location: lerp(a.location, b.location),
      rotation_euler: mixEuler(a.rotation_euler, nearestEuler(b.rotation_euler, a.rotation_euler), t),
      scale: lerp(a.scale, b.scale),
    };
  }
  return out;
}

/** The bones of `to` that differ from `from`, with the channels that do. */
export function poseChanges(
  from: PoseChannels,
  to: PoseChannels,
  eps = 1e-7,
): Record<string, Partial<BoneChannels>> {
  const out: Record<string, Partial<BoneChannels>> = {};
  for (const [name, b] of Object.entries(to)) {
    const a = own(from, name) ?? REST_CHANNELS;
    const part: Partial<BoneChannels> = {};
    for (const k of ['location', 'rotation_euler', 'scale'] as const)
      if (b[k].some((v, i) => Math.abs(v - a[k][i]) > eps)) part[k] = [...b[k]] as Vec3;
    if (Object.keys(part).length) out[name] = part;
  }
  return out;
}

/** The frames at which bones of an armature (all, or some) have keys of their own, in order. */
export function poseKeyFrames(doc: SceneDoc, object: string, bones?: ReadonlySet<string>): number[] {
  const o = doc.getObject(object);
  if (!o) return [];
  const frames = new Set<number>();
  for (const c of objectCurves(doc, o)) {
    const bone = /^pose\.bones\[(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)')\]/.exec(c.path);
    if (!bone || c.fc.mute) continue;
    if (bones && !bones.has((bone[1] ?? bone[2]).replace(/\\(.)/g, '$1'))) continue;
    for (const k of c.fc.keyframes) frames.add(k.frame);
  }
  return [...frames].sort((a, b) => a - b);
}

/** The keyed poses on both sides of a frame (null: none there). */
export function posesAround(
  doc: SceneDoc,
  object: string,
  frame: number,
  bones?: ReadonlySet<string>,
): { before: number | null; after: number | null } {
  let before: number | null = null;
  let after: number | null = null;
  for (const f of poseKeyFrames(doc, object, bones))
    if (f < frame - 1e-3) before = f;
    else if (f > frame + 1e-3) {
      after ??= f;
    }
  return { before, after };
}

/** The pose a clip shows at one of its frames (default: its first), over the pose given. */
export function clipPose(
  action: Pick<ActionData, 'channels' | 'frame_start'>,
  frame = action.frame_start,
  over: PoseChannels = {},
): PoseChannels {
  const bones: Record<string, BoneChannels> = Object.fromEntries(
    Object.entries(over).map(([n, b]) => [n, copy(b)]),
  );
  for (const c of action.channels) {
    const m = c.target === 'OBJECT' && /^pose\.bones\[(["'])((?:\\.|(?!\1).)*)\1\]/.exec(c.path);
    const name = m ? m[2].replace(/\\(.)/g, '$1') : null;
    if (name && !Object.hasOwn(bones, name)) bones[name] = copy(undefined);
  }
  const block = { pose: { bones } };
  applyAction(block, action as ActionData, frame);
  return block.pose.bones;
}
