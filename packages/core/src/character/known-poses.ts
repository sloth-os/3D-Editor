import type { BoneChannels, PoseChannels } from '../armature/pose-transform';
import { cachedPose } from '../desk/characters/layers';
import { blueprintOf, posesOf, requireBuiltKind } from '../desk/characters/kinds';
import { requireActor } from '../desk/characters/rig';
import { isActor } from '../desk/characters';
import type { PoseBone, SceneDoc } from '../doc';
import type { Vec3 } from '../math';
import { bodyShape } from './shape';
import { requireCharacter } from './character';
import { HAND_SHAPE_NAMES, handRotations } from './hand-shape';
import { resolveCharacter } from './spec';

/** A pose a figure knows by itself, for a pose library. */
export interface KnownPose {
  /** 'wave', 'sit'; of a hand 'fist'. */
  name: string;
  part: 'BODY' | 'HANDS';
  pose: PoseChannels;
}

const channels = (b: PoseBone | undefined): BoneChannels => ({
  location: [...(b?.location ?? [0, 0, 0])] as Vec3,
  rotation_euler: [...(b?.rotation_euler ?? [0, 0, 0])] as Vec3,
  scale: [...(b?.scale ?? [1, 1, 1])] as Vec3,
});

/**
 * The poses the desk's figure of an armature object knows (those of desk.actor_pose, standing on the
 * floor), and the shapes its hands can take; none for any other armature.
 */
export function knownPoses(doc: SceneDoc, object: string): KnownPose[] {
  if (!isActor(doc, object)) return [];
  const meta = requireActor(doc, object);
  const o = doc.getObject(meta.id);
  const arm = o?.data ? doc.getArmature(o.data) : null;
  if (!o || !arm) return [];
  const kind = requireBuiltKind(meta.kind);
  const bp = blueprintOf(meta);
  const out: KnownPose[] = posesOf(kind).map((name) => ({
    name,
    part: 'BODY',
    pose: Object.fromEntries(
      Object.entries(cachedPose(kind, arm, bp, name)).map(([b, p]) => [b, channels(p)]),
    ),
  }));
  if (!meta.film) return out;
  const sk = bodyShape(resolveCharacter(requireCharacter(doc, meta.id).spec)).skeleton;
  for (const name of HAND_SHAPE_NAMES) {
    const turned = { ...handRotations(sk, 'L', name), ...handRotations(sk, 'R', name) };
    out.push({
      name,
      part: 'HANDS',
      pose: Object.fromEntries(
        Object.entries(turned).map(([b, r]) => [b, { ...channels(undefined), rotation_euler: r }]),
      ),
    });
  }
  return out;
}
