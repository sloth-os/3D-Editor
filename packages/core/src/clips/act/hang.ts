import type { Vec3 } from '../../math/types';
import type { PostureNumbers } from '../../desk/characters/gait-styles';
import { DEG } from './body';

/** Where the wrist of a hanging arm is beside where it hangs: [out, forward, up] in arm lengths. */
export function hangsBeside(p: PostureNumbers): Vec3 {
  const [upper, fore] = [0.53, 0.47];
  const a = p.ahead * DEG;
  const bent = Math.max(0, p.elbow) * DEG;
  const turned = p.inward * DEG;
  const flat = fore * Math.sin(a + bent);
  const out = 0.75 * p.out * DEG;
  return [
    Math.sin(out) - flat * Math.sin(Math.max(0, turned)),
    upper * Math.sin(a) + flat * Math.cos(turned),
    upper * (1 - Math.cos(a)) + fore * (1 - Math.cos(a + bent)),
  ];
}
