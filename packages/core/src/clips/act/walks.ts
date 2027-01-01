import type { SceneDoc } from '../../doc/scene-doc';
import type { PoseBone } from '../../doc/types';
import { OperatorError } from '../../operators/context';
import { joinMixes, type StyleMix } from '../../desk/characters/gait-styles';
import { mixOf, walkMix, type Styles } from '../../desk/characters/habit';
import { isHumanoidKind } from '../../desk/characters/kinds';
import type { ActorMeta } from '../../desk/characters/rig';
import { actBody } from './body';
import { stancesOf, standingBones } from './posture';

/** What a movement says of the manner it is made in. */
export interface Manner {
  /** Over the habit of who moves (people only). */
  style?: Styles;
  /** 0: without any, also without the habit. */
  style_amount?: number;
}

export interface Mannered {
  /** The styles to go in. */
  mix?: StyleMix;
  /** The bones to end in, in place of the pose `stand`: somebody's own way to stand. */
  end_bones?: Readonly<Record<string, PoseBone>>;
}

/**
 * How somebody goes: their habit with what the movement asks for over it, and the way they stand once they are there
 * (at `frame`), so that nobody straightens up for a moment where a walk ends.
 */
export function mannered(
  doc: SceneDoc,
  meta: ActorMeta,
  m: Manner & { end_pose?: string; steps?: unknown },
  frame: number,
): Mannered {
  if (!isHumanoidKind(meta.kind)) {
    if (Object.keys(mixOf(m.style)).length)
      throw new OperatorError(
        `Styles of walking are for people: '${meta.name}' is a ${meta.kind} (its gait and speed say how it goes)`,
        'INVALID_PARAMS',
      );
    return {};
  }
  if (m.steps && Object.keys(mixOf(m.style, m.style_amount)).length)
    throw new OperatorError(
      "Give 'style' or a clip as 'gait', not both: a clip goes in its own manner",
      'INVALID_PARAMS',
    );
  const mix = walkMix(meta, m.style, m.style_amount);
  const arm = doc.getArmature(meta.armature);
  if (!arm || (m.end_pose && m.end_pose !== 'stand')) return { mix };
  const stands = stancesOf(doc, meta)?.(frame) ?? {};
  const after = joinMixes(stands, m.style_amount === 0 ? {} : mixOf(m.style, m.style_amount));
  const end_bones = Object.keys(after).length ? standingBones(actBody(meta, arm), after) : null;
  return { mix, ...(end_bones ? { end_bones } : {}) };
}
