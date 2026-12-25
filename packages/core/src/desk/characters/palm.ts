import type { SceneDoc } from '../../doc/scene-doc';
import type { FrameState } from '../../eval/frame-state';
import type { Vec3 } from '../../math/types';
import { normalize3, transformDirection3, transformPoint3 } from '../../math/vec3';
import { requireActor, type Side } from './rig';

/*
 * Where something is that lies or hovers in somebody's hands: a firefly, a spark, a snowflake. The bone of a hand
 * begins at the wrist; its palm is half way to the knuckles and faces the bone's +X (right) or -X (left).
 */

/** Which hand: one, or both together. */
export const PALMS = { 'palm.L': ['L'], 'palm.R': ['R'], palms: ['L', 'R'] } as const satisfies Record<
  string,
  readonly Side[]
>;
export type PalmName = keyof typeof PALMS;

export const isPalm = (name: string): name is PalmName => Object.hasOwn(PALMS, name);

/** How far over an open palm it is, as a share of the figure's height: 7 cm for a grown-up. */
const OVER = 0.04;

/**
 * The place in a hand, or between both: over the palm where it is open, and among the palms where they are closed
 * over each other. Null for who has no hands (animals).
 */
export function inPalms(doc: SceneDoc, fs: FrameState, actor: string, which: PalmName): Vec3 | null {
  const meta = requireActor(doc, actor);
  const sides = PALMS[which];
  const sum: Vec3 = [0, 0, 0];
  for (const side of sides) {
    const hand = fs.boneMatrix(meta.id, `hand.${side}`);
    if (!hand) return null;
    const s = side === 'L' ? -1 : 1;
    const middle = transformPoint3(hand.matrix, [s * 0.012 * meta.height, 0.55 * hand.length, 0]);
    // palms that face each other leave nothing over, open ones side by side add up
    const out = normalize3(transformDirection3(hand.matrix, [s, 0, 0]));
    for (let k = 0; k < 3; k++) sum[k] += (middle[k] + out[k] * OVER * meta.height) / sides.length;
  }
  return sum;
}
