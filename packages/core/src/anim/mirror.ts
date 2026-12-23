import type { ArmatureData, FModifierData, Keyframe } from '../doc/types';
import type { Vec3 } from '../math/types';
import { boneRestMatrix } from '../armature/bone-math';
import { mapKeyValues, mapModifierValues } from './keys';
import { parseDataPath } from './path';

/*
 * Mirroring animation from one side of a body to the other. A bone whose name says its side trades its
 * channels with the bone on the other side; a bone in the middle keeps its own. Seen in the mirror a
 * turn about the bone's x axis (the body's left-right axis) stays, turns about y and z go the other way
 * round, and a shift along x changes its sign. The order of the angles stays, so mirrored Euler angles
 * are exact, not an approximation, as long as the rest pose is symmetrical.
 */

/** Side marks at the end of a name, after a separator: thigh.L, hand_r, upper_leg.FL, wheel.RR. */
const SUFFIX = /([._\- ])([FBRH]?)([LR])((?:\.\d+)?)$/i;
/** Side marks at its start: L_arm, r.foot. */
const PREFIX = /^([LR])([._\- ])/i;
/** Words of their own, as motion capture skeletons have them: LeftArm, mixamorig:RightFoot, arm_left. */
const WORD =
  /(?<![A-Za-z])(?:left|right)(?![a-z])|(?<![A-Z])(?:Left|Right)(?![a-z])|(?<![A-Za-z])(?:LEFT|RIGHT)(?![A-Za-z])/;

function otherSide(mark: string): string {
  const swap: Record<string, string> = { l: 'r', r: 'l', left: 'right', right: 'left' };
  const to = swap[mark.toLowerCase()];
  if (mark === mark.toUpperCase()) return to.toUpperCase();
  return mark[0] === mark[0].toUpperCase() ? to[0].toUpperCase() + to.slice(1) : to;
}

/** The name on the other side of the body; the name itself when it says no side. */
export function mirroredName(name: string): string {
  const s = SUFFIX.exec(name);
  if (s) return `${name.slice(0, s.index)}${s[1]}${s[2]}${otherSide(s[3])}${s[4]}`;
  const p = PREFIX.exec(name);
  if (p) return otherSide(p[1]) + name.slice(1);
  return name.replace(WORD, otherSide);
}

/** Where a mirrored channel goes, and what its values are multiplied by. */
export interface MirroredChannel {
  path: string;
  factor: 1 | -1;
}

const cache = new Map<string, { path: string; property: string }>();

/**
 * The channel `path`[`index`] of an armature object seen in the mirror. Names in quotes that say a side
 * (bones, face controls, shape keys) become the other side's; pose rotations and locations change sign
 * where the mirror turns them over. The object's own location and rotation stay as they are.
 */
export function mirrorChannel(path: string, index: number): MirroredChannel {
  let m = cache.get(path);
  if (!m) {
    const quoted = path.replace(
      /\["((?:[^"\\]|\\.)*)"\]|\['((?:[^'\\]|\\.)*)'\]/g,
      (_all, a?: string, b?: string) => {
        const name = (a ?? b ?? '').replace(/\\(.)/g, '$1');
        return `[${JSON.stringify(mirroredName(name))}]`;
      },
    );
    const segs = parseDataPath(path);
    const last = segs[segs.length - 1];
    const ofBone = path.startsWith('pose.bones[') && segs.length === 4;
    m = { path: quoted, property: ofBone && last.kind === 'prop' ? last.name : '' };
    if (cache.size > 2000) cache.clear();
    cache.set(path, m);
  }
  const turned = (m.property === 'rotation_euler' && index > 0) || (m.property === 'location' && index === 0);
  return { path: m.path, factor: turned ? -1 : 1 };
}

/** A channel's keys and modifiers seen in the mirror. */
export function mirrorKeys<
  T extends { path: string; index: number; keyframes: Keyframe[]; modifiers?: FModifierData[] },
>(c: T): T {
  const { path, factor } = mirrorChannel(c.path, c.index);
  if (factor === 1) return { ...c, path };
  return {
    ...c,
    path,
    keyframes: mapKeyValues(c.keyframes, -1),
    ...(c.modifiers ? { modifiers: c.modifiers.map((m) => mapModifierValues(m, -1)) } : {}),
  };
}

/**
 * Bones with a side whose rest pose is not the mirror image of the bone on the other side, or that have
 * none there: mirrored motion comes out turned on them. `tolerance`: share of the rig's size.
 */
export function unmirroredBones(arm: Pick<ArmatureData, 'bones'>, tolerance = 0.02): string[] {
  const byName = new Map(arm.bones.map((b) => [b.name, b]));
  let size = 0;
  for (const b of arm.bones) for (const v of [...b.head, ...b.tail]) size = Math.max(size, Math.abs(v));
  const off: string[] = [];
  const image = (v: Vec3): Vec3 => [-v[0], v[1], v[2]];
  for (const b of arm.bones) {
    const other = mirroredName(b.name);
    if (other === b.name) continue;
    const o = byName.get(other);
    if (!o) {
      off.push(b.name);
      continue;
    }
    const far = (p: Vec3, q: Vec3) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
    const a = boneRestMatrix(b.head, b.tail, b.roll).matrix;
    const m = boneRestMatrix(o.head, o.tail, o.roll).matrix;
    // the mirror image of the bone's axes: x turns over in the body and in the bone
    const axes = [0, 1, 2].map((c) => {
      const s = c === 0 ? -1 : 1;
      return far([-a[c * 4] * s, a[c * 4 + 1] * s, a[c * 4 + 2] * s], [m[c * 4], m[c * 4 + 1], m[c * 4 + 2]]);
    });
    if (
      far(image(b.head), o.head) > tolerance * size ||
      far(image(b.tail), o.tail) > tolerance * size ||
      Math.max(...axes) > 0.1
    )
      off.push(b.name);
  }
  return off;
}
