import type { BoneData } from '../doc/types';
import type { Vec3 } from '../math/types';
import { dot3, length3, sub3 } from '../math/vec3';

/* What of a skeleton is a limb, told by the names of its bones and how they hang on each other. */

/** Bones that only carry what swings, and not a part of the body. */
export const SWINGS = /chain|hair|cape|skirt|scarf|tail|hood|coat|cloth/i;
const SIDE = /[._-](?:l|r|left|right)$|^(?:left|right)/i;
const OF_THE_TRUNK = /shoulder|clavicle|collar|breast|hip|pelvis|cheek|brow|eye|gaze|ear|lid|lip/i;
const LEG = /thigh|leg|femur/i;

/** Whether a bone is one of two by its name. */
export const onOneSide = (bone: string): boolean => SIDE.test(bone);
export const ofALeg = (bone: string): boolean => LEG.test(bone);

/**
 * The limb each bone belongs to, called after its uppermost bone; '' for the trunk, the head, and what hangs on them
 * as a single bone. Bones of what swings go with what it hangs from.
 */
export function limbsOfBones(bones: readonly Pick<BoneData, 'name' | 'parent'>[]): Map<string, string> {
  const by = new Map(bones.map((b) => [b.name, b]));
  const out = new Map<string, string>();
  const size = new Map<string, number>();
  for (const { name } of bones) {
    const above: string[] = [];
    for (let at = by.get(name); at && above.length < bones.length; at = by.get(at.parent ?? ''))
      above.push(at.name);
    const top = above.filter((n) => SIDE.test(n) && !SWINGS.test(n) && !OF_THE_TRUNK.test(n)).pop() ?? '';
    out.set(name, top);
    size.set(top, (size.get(top) ?? 0) + 1);
  }
  for (const [name, top] of out) if (size.get(top)! < 2) out.set(name, '');
  return out;
}

/** The nearest point to `p` on the way from `a` to `b`, and where on it: 0 at `a`, 1 at `b`, beyond them less or more. */
export function onBone(
  p: Readonly<Vec3>,
  a: Readonly<Vec3>,
  b: Readonly<Vec3>,
): { at: Vec3; t: number; far: number } {
  const d = sub3(b, a);
  const t = dot3(sub3(p, a), d) / (dot3(d, d) || 1);
  const u = Math.min(1, Math.max(0, t));
  const at: Vec3 = [a[0] + d[0] * u, a[1] + d[1] * u, a[2] + d[2] * u];
  return { at, t, far: length3(sub3(p, at)) };
}

/** The bone of a body nearest to a place, as the figure is made; null: it has none but what swings. */
export function nearestBone<B extends Pick<BoneData, 'name' | 'head' | 'tail'>>(
  p: Readonly<Vec3>,
  bones: readonly B[],
): B | null {
  let [far, found]: [number, B | null] = [Infinity, null];
  for (const b of bones) {
    const d = onBone(p, b.head, b.tail).far;
    if (d < far) [far, found] = [d, b];
  }
  return found;
}
