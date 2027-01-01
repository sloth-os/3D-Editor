import { invert4 } from '../../math/mat4';
import type { Vec3 } from '../../math/types';
import { transformPoint3 } from '../../math/vec3';
import { SAME_KEY_FRAMES } from '../../anim/keys';
import { fcurveKey, type SceneDoc } from '../../doc/scene-doc';
import type { Keyframe, ObjectData } from '../../doc/types';
import { FrameState } from '../../eval/frame-state';
import { COLLAPSED_SCALE_MAX, hiddenScale } from '../hide';
import { DESK_PROPS } from '../props';
import { poseChannelPaths } from './actor';
import { bonePath, cutChannel, uncutChannel } from './keys';
import { blueprintOf, posedBones, requireBuiltKind } from './kinds';
import { yawOf } from './locomotion';
import { requireActor } from './rig';
import type { ActorKind } from './types';

/*
 * Actors between two scenes of a film: from one frame on somebody is elsewhere, in another pose, or put away,
 * and all they do before that frame stays as it is, whichever scene is animated first.
 */

export interface ActorCut {
  /** The first frame it holds at. */
  frame: number;
  /** World position of the feet and heading (radians, 0 looks along −Y); absent: they stay where they are. */
  at?: Readonly<Vec3>;
  yaw?: number;
  /** The whole body's pose; absent: it stays. */
  pose?: string;
  /** Whether it is seen; absent: as it is. */
  shown?: boolean;
}

/** The scale an object is shown at: what it is stored at, or, put away there, the largest it is keyed at. */
export function shownScale(doc: SceneDoc, o: ObjectData): Vec3 {
  return o.scale.map((stored, index) => {
    if (Math.abs(stored) >= COLLAPSED_SCALE_MAX) return stored;
    const fc = doc.getFCurve(fcurveKey({ target_type: 'object', target_id: o.id, path: 'scale', index }));
    const most = Math.max(0, ...(fc?.keyframes ?? []).map((k) => Math.abs(k.value)));
    return most >= COLLAPSED_SCALE_MAX ? most : 1;
  }) as Vec3;
}

/** Puts an actor elsewhere from a frame on; any other object too, without a pose. */
export function cutActor(doc: SceneDoc, id: string, cut: ActorCut): void {
  const o = doc.getObject(id);
  if (!o) return;
  const plays = o.type === 'ARMATURE' && !!o.data && o.custom_props?.[DESK_PROPS.role] === 'actor';
  const meta = plays ? requireActor(doc, id) : null;
  const { frame } = cut;
  const key = (path: string, index: number, value: number, stored: number) =>
    cutChannel(doc, id, path, index, { frame, value, stored });
  if (cut.at || cut.yaw !== undefined) {
    const parent = new FrameState(doc, frame).parent(id);
    if (cut.at) {
      const p = transformPoint3(invert4(parent), cut.at);
      for (let i = 0; i < 3; i++) key('location', i, p[i], o.location[i]);
    }
    if (cut.yaw !== undefined) {
      const turn = Math.hypot(parent[4], parent[5]) > 1e-9 ? yawOf([-parent[4], -parent[5], 0]) : 0;
      // an actor stands upright; how another object is tilted is its own affair
      for (let i = meta ? 0 : 2; i < 3; i++)
        key('rotation_euler', i, i === 2 ? cut.yaw - turn : 0, o.rotation_euler[i]);
    }
  }
  if (cut.shown !== undefined) {
    const scale = shownScale(doc, o);
    for (let i = 0; i < 3; i++) key('scale', i, cut.shown ? scale[i] : hiddenScale(scale[i]), o.scale[i]);
  }
  if (meta && cut.pose !== undefined) {
    const kind = requireBuiltKind(meta.kind) as ActorKind;
    const arm = doc.getArmature(meta.armature);
    if (!arm) return;
    const target = posedBones(kind, arm, blueprintOf(meta), cut.pose);
    for (const { bone, channel } of poseChannelPaths(Object.keys(target)))
      for (let i = 0; i < 3; i++)
        key(
          bonePath(bone, channel),
          i,
          (target[bone][channel] as Vec3 | undefined)?.[i] ?? 0,
          (o.pose.bones[bone]?.[channel] as Vec3 | undefined)?.[i] ?? 0,
        );
  }
}

const CUT_PATH = /^(location|rotation_euler|scale|pose\.bones\[(["']).+\2\]\.(location|rotation_euler))$/;

/** Has what the keys at a cut say hold from an earlier frame on, which lies behind all keys before the cut. */
export function cutEarlier(doc: SceneDoc, id: string, frame: number, from: number): void {
  for (const c of doc.listFCurves(id)) {
    const k =
      c.target_type === 'object' && CUT_PATH.test(c.path)
        ? c.keyframes.find((x) => Math.abs(x.frame - frame) < SAME_KEY_FRAMES)
        : null;
    if (!k) continue;
    const held: Keyframe = { frame: from, value: k.value, interpolation: 'CONSTANT' };
    const others = c.keyframes.filter((x) => Math.abs(x.frame - from) >= SAME_KEY_FRAMES);
    doc.setFCurve({ ...c, keyframes: [...others, held].sort((a, b) => a.frame - b.frame) });
  }
}

/** Takes the keys of a cut out of an actor again; `only`: those of one of its channels. */
export function uncutActor(doc: SceneDoc, actorId: string, frame: number, only?: 'scale'): number {
  const o = doc.getObject(actorId);
  if (!o) return 0;
  let gone = 0;
  for (const fc of doc.listFCurves(actorId)) {
    if (fc.target_type !== 'object' || (only ? fc.path !== only : !CUT_PATH.test(fc.path))) continue;
    if (uncutChannel(doc, actorId, fc.path, fc.index, { frame, stored: storedAt(o, fc.path, fc.index) }))
      gone++;
  }
  return gone;
}

function storedAt(o: ObjectData, path: string, index: number): number {
  if (path === 'location' || path === 'rotation_euler' || path === 'scale') return o[path][index];
  const m = /^pose\.bones\[(["'])(.+)\1\]\.(location|rotation_euler)$/.exec(path);
  const bone = m ? o.pose.bones[m[2]] : undefined;
  return (bone?.[m![3] as 'location' | 'rotation_euler'] as Vec3 | undefined)?.[index] ?? 0;
}
