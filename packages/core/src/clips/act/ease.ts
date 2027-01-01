import { eulerFromQuat, multiplyQuat, quatFromEuler, slerpQuat } from '../../math/quat';
import type { Quat, Vec3 } from '../../math/types';
import { DEG } from './body';

/*
 * Arms are solved frame by frame. Where two ways to hold one lie close together (a forearm turned in or out), the
 * answer goes from one to the other at once, which the eye sees as a pop: such a step is spread over the frames
 * beside it.
 */

/** A turn from one frame to the next that no arm makes at once (degrees), and so many times what is beside it. */
const SNAP_DEG = 15;
const TIMES = 2.2;
/** Faster than this (degrees a second) none turns, whatever is beside it. */
const FASTEST = 1150;
/** Seconds on either side it is spread over. */
const SPREAD_S = 0.14;

const angleOf = (q: Readonly<Quat>): number => 2 * Math.acos(Math.min(1, Math.abs(q[3])));
const inverse = (q: Readonly<Quat>): Quat => [-q[0], -q[1], -q[2], q[3]];
const NONE: Quat = [0, 0, 0, 1];

/** The bones of an arm, without its fingers. */
export const isArmBone = (bone: string): boolean => /^(?:upper_arm|forearm|hand)\.[LR]$/.test(bone);

/** Spreads the steps in how arms turn in poses `dt` seconds apart; changes the poses. The first and the last stay. */
export function easeSnaps(poses: readonly { rot: Record<string, Vec3> }[], dt: number): void {
  const reach = Math.max(1, Math.round(SPREAD_S / dt));
  const least = SNAP_DEG * DEG * Math.min(2, Math.max(0.5, dt * 24));
  const last = poses.length - 1;
  if (last < 3) return;
  for (const bone of Object.keys(poses[0].rot).filter(isArmBone)) {
    if (poses.some((p) => !p.rot[bone])) continue;
    const q = poses.map((p) => quatFromEuler(p.rot[bone]));
    const step = (i: number): Quat => multiplyQuat(inverse(q[i - 1]), q[i]);
    const turn = (i: number): number => (i < 1 || i > last ? 0 : angleOf(step(i)));
    const changed = new Set<number>();
    for (let round = 0; round < 6; round++) {
      let worst = 0;
      for (let i = 1; i <= last; i++)
        if (
          turn(i) > least &&
          (turn(i) > FASTEST * DEG * dt || turn(i) > TIMES * Math.max(turn(i - 1), turn(i + 1))) &&
          turn(i) > (worst ? turn(worst) : 0)
        )
          worst = i;
      if (!worst) break;
      const jump = step(worst);
      const back = inverse(jump);
      // as many frames on either side as there are, and the first and the last pose stay as they are
      const [before, after] = [Math.min(reach, worst - 1), Math.min(reach, last - worst)];
      const first = before + after ? before / (before + after) : 0;
      for (let k = 0; k < before; k++) {
        const i = worst - 1 - k;
        q[i] = multiplyQuat(q[i], slerpQuat(NONE, jump, first * (1 - k / before)));
        changed.add(i);
      }
      for (let k = 0; k < after; k++) {
        const i = worst + k;
        q[i] = multiplyQuat(q[i], slerpQuat(NONE, back, (1 - first) * (1 - k / after)));
        changed.add(i);
      }
      if (!before && !after) break;
    }
    for (const i of changed) poses[i].rot[bone] = eulerFromQuat(q[i]);
  }
}
