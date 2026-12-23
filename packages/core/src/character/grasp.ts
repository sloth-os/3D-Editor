import type { Vec3 } from '../math/types';
import type { Side } from '../desk/characters/rig';
import { anglesToRotations, type HandAngles } from './hand-shape';
import type { CharacterSkeleton, FingerPlan } from './skeleton';

/*
 * A hand closed round a prop. The prop is taken as a round bar of its own thickness that lies across
 * the palm; every finger bends at each of its joints until it touches the bar.
 */

/** How far the palm's surface lies from the middle of the hand (hand lengths). */
const PALM = 0.07;
const DEG = Math.PI / 180;
/** Largest bend of the three joints (degrees). */
const MOST: Vec3 = [82, 100, 66];

export interface Grasp {
  /** Where the prop touches the palm: along the hand bone, and out of the palm (metres). */
  along: number;
  off: number;
  /** Rotations of the finger bones (radians). */
  rot: Record<string, Vec3>;
}

/** Bends a finger round a circle (centre and radius in hand lengths, in the plane of the finger). */
function wrap(f: FingerPlan, at: [number, number], r: number): Vec3 {
  const curl: Vec3 = [0, 0, 0];
  let [x, y] = [f.base[0], f.base[2]];
  let sum = 0;
  for (let i = 0; i < 3; i++) {
    const thick = f.radius[0] + (f.radius[1] - f.radius[0]) * ((i + 0.5) / 3);
    const need = r + thick;
    const len = f.lengths[i];
    /** How far the bar is from this part of the finger when the joint bends to `a`. */
    const gap = (a: number): number => {
      const [dx, dy] = [Math.cos((sum + a) * DEG), Math.sin((sum + a) * DEG)];
      const t = Math.min(len, Math.max(0, (at[0] - x) * dx + (at[1] - y) * dy));
      return Math.hypot(at[0] - x - t * dx, at[1] - y - t * dy) - need;
    };
    let a = 0;
    while (a < MOST[i] && gap(a + 1) > 0) a++;
    curl[i] = a;
    sum += a;
    x += len * Math.cos(sum * DEG);
    y += len * Math.sin(sum * DEG);
  }
  return curl;
}

/**
 * How a hand holds a prop that reaches `palm` metres from its middle towards the palm and `finger`
 * metres along the fingers: a wide flat one lies on the open hand.
 */
export function graspOf(sk: CharacterSkeleton, S: Side, palm: number, finger: number): Grasp {
  const L = sk.hands[S].length;
  const r = Math.max(0.03, palm / L, finger / L);
  const middle = sk.fingers.find((f) => f.finger === 'middle')!;
  // a thin bar lies in the bent fingers, a thick one at their roots
  const first = Math.min(64, Math.max(6, 70 - 135 * r)) * DEG;
  const reach = r + middle.radius[0];
  const across = middle.base[0] + ((PALM + r) * Math.cos(first) - reach) / Math.sin(first);
  const at: [number, number] = [Math.min(0.56, Math.max(0.36, across)), PALM + r];
  const open = Math.min(1, Math.max(0, (r - 0.06) / 0.3));
  const mix = (a: number, b: number) => a + (b - a) * open;
  const angles = {
    thumb: { curl: [mix(34, 2), mix(30, 8), mix(38, 8)], side: mix(-16, 10) },
  } as HandAngles;
  for (const f of sk.fingers) if (f.finger !== 'thumb') angles[f.finger] = { curl: wrap(f, at, r) };
  return { along: at[0] * L, off: PALM * L, rot: anglesToRotations(sk, S, angles, 1) };
}
