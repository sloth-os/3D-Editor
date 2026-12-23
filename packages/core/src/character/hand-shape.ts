import type { Vec3 } from '../math/types';
import { SIDES, type Side } from '../desk/characters/rig';
import { fingerBone, type CharacterSkeleton, type Finger } from './skeleton';

/*
 * Shapes of the hand: how far each finger is curled at its three joints and spread sideways. At rest
 * the fingers hang in a relaxed curl; a shape is stored as angles from the straight finger and keyed
 * as the difference to it.
 */

interface FingerAngles {
  /** Bend at the three joints (degrees, 0 straight). */
  curl: Vec3;
  /** Turned towards the thumb's side (degrees). */
  side?: number;
}

export type HandAngles = Record<Finger, FingerAngles>;

const hand = (thumb: FingerAngles, ...four: [Vec3, Vec3, Vec3, Vec3]): HandAngles => ({
  thumb,
  index: { curl: four[0] },
  middle: { curl: four[1] },
  ring: { curl: four[2] },
  pinky: { curl: four[3] },
});

/** The angles of the relaxed hand at rest are the skeleton's own; `null` stands for them. */
export const HAND_SHAPES = {
  relaxed: null,
  open: hand({ curl: [-12, 0, 0], side: 6 }, [0, 4, 3], [0, 5, 3], [1, 5, 4], [2, 6, 4]),
  spread: {
    thumb: { curl: [-16, -4, 0], side: 18 },
    index: { curl: [-6, 2, 2], side: 13 },
    middle: { curl: [-6, 2, 2], side: 3 },
    ring: { curl: [-5, 2, 2], side: -8 },
    pinky: { curl: [-4, 3, 2], side: -20 },
  },
  flat: hand({ curl: [-4, 0, 0], side: -6 }, [2, 5, 3], [2, 6, 3], [2, 6, 3], [3, 7, 4]),
  soft: hand({ curl: [2, 14, 14] }, [28, 34, 20], [33, 38, 22], [37, 41, 23], [40, 42, 24]),
  fist: hand({ curl: [34, 34, 44], side: -26 }, [84, 100, 68], [86, 100, 68], [86, 100, 68], [84, 98, 66]),
  grip: hand({ curl: [30, 24, 26], side: -6 }, [48, 56, 34], [50, 58, 36], [53, 60, 36], [56, 60, 38]),
  point: hand({ curl: [32, 34, 42], side: -20 }, [0, 3, 2], [80, 88, 54], [82, 90, 56], [80, 88, 56]),
  two: {
    ...hand({ curl: [34, 34, 44], side: -22 }, [0, 3, 2], [0, 3, 2], [82, 90, 56], [80, 88, 56]),
    index: { curl: [0, 3, 2], side: 10 },
    middle: { curl: [0, 3, 2], side: -9 },
  },
  thumbs_up: hand({ curl: [-26, -4, -4], side: 24 }, [82, 90, 56], [82, 90, 56], [82, 90, 56], [80, 88, 56]),
  pinch: hand({ curl: [30, 22, 18], side: -4 }, [46, 44, 22], [30, 30, 18], [24, 26, 16], [18, 22, 14]),
} as const satisfies Record<string, HandAngles | null>;
export type HandShape = keyof typeof HAND_SHAPES;
export const HAND_SHAPE_NAMES = Object.keys(HAND_SHAPES) as [HandShape, ...HandShape[]];

/** The hands of the desk's poses and gaits (left, right); poses not named hang relaxed. */
const POSE_HANDS: Record<string, HandShape | [HandShape, HandShape]> = {
  run: 'fist',
  sit: 'flat',
  sit_ground: 'flat',
  crouch: 'soft',
  reach: ['relaxed', 'open'],
  freeze: 'spread',
  point: ['relaxed', 'point'],
  point_up: ['relaxed', 'point'],
  wave: ['relaxed', 'open'],
  talk: ['relaxed', 'open'],
  arms_crossed: 'flat',
  hands_on_hips: 'flat',
  carry: 'open',
  throw: ['relaxed', 'grip'],
  kick: 'soft',
  hug: 'open',
  offer_hand: ['relaxed', 'open'],
  stumble: 'spread',
  ride: 'grip',
};

/** Rotations (radians, by bone) that give a hand a shape, `amount` of the way from the relaxed one. */
export function handRotations(
  sk: CharacterSkeleton,
  side: Side,
  shape: HandShape,
  amount = 1,
): Record<string, Vec3> {
  return anglesToRotations(sk, side, HAND_SHAPES[shape], amount);
}

/** The rotations of the finger bones for angles from the straight hand (null: the relaxed hand). */
export function anglesToRotations(
  sk: CharacterSkeleton,
  side: Side,
  angles: HandAngles | null,
  amount: number,
): Record<string, Vec3> {
  const out: Record<string, Vec3> = {};
  const k = (amount * Math.PI) / 180;
  const s = side === 'L' ? 1 : -1;
  for (const f of sk.fingers)
    for (const i of [0, 1, 2] as const) {
      const a = angles?.[f.finger];
      out[fingerBone(f.finger, (i + 1) as 1 | 2 | 3, side)] = [
        a ? (a.curl[i] - (f.finger === 'thumb' && i === 0 ? 0 : f.curl[i])) * k : 0,
        0,
        a && i === 0 ? (a.side ?? 0) * k * s : 0,
      ];
    }
  return out;
}

/** Gives the hands of a pose or gait their shapes, unless the rotations already say something about them. */
export function poseHands(sk: CharacterSkeleton, pose: string, rot: Record<string, Vec3>): void {
  const of = POSE_HANDS[pose];
  if (!of) return;
  SIDES.forEach((S, i) => {
    const shape = typeof of === 'string' ? of : of[i];
    for (const [bone, r] of Object.entries(handRotations(sk, S, shape))) rot[bone] ??= r;
  });
}
