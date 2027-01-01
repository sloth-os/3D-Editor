import type { Mat4, Vec3 } from '../math/types';
import { invert4, multiply4 } from '../math/mat4';
import { cross3, dot3, normalize3, transformDirection3, transformPoint3 } from '../math/vec3';
import {
  SIDES,
  eulerOf,
  rotEuler,
  sideSign,
  vadd,
  vlen,
  vscale,
  vsub,
  type Side,
} from '../desk/characters/rig';
import { clothOnLap } from './chains';
import { sectionAt } from './field';
import { bodyField, type BodyShape } from './shape';

/*
 * Arms that touch the character's own body. The desk's poses are angles, made for a mannequin: on
 * another build folded arms pass through the chest and hands hover over the lap. For the poses that
 * touch or frame the body, the arms are solved to places on this character's chest and thighs.
 */

/** Where a wrist goes and how the hand lies there, at rest in the space of the bone it rests on. */
interface HandPlace {
  on: 'chest' | 'hips' | 'thigh';
  wrist: Vec3;
  /** Direction of the fingers, and the way the palm faces. */
  fingers: Vec3;
  palm: Vec3;
  /** Which way the elbow points (from the line between shoulder and wrist). */
  elbow: Vec3;
}

/** How far the trunk reaches to the front (−Y) and to the side (+X) at a place, without clothes. */
function reachOf(shape: BodyShape) {
  const f = bodyField(shape);
  /** Where the field changes from outside at `a` to inside at 0. */
  const edge = (a: number, inside: (v: number) => boolean): number => {
    let b = 0;
    for (let i = 0; i < 24; i++) {
      const mid = (a + b) / 2;
      if (inside(mid)) b = mid;
      else a = mid;
    }
    return b;
  };
  return {
    front: (x: number, z: number) => edge(-0.35 * shape.h, (y) => f.value(x, y, z) < 0),
    side: (y: number, z: number) => edge(0.2 * shape.h, (x) => f.value(x, y, z) < 0),
  };
}

function places(shape: BodyShape): Record<string, (S: Side) => HandPlace> {
  const m = shape.skeleton.marks;
  const h = shape.h;
  const { front, side } = reachOf(shape);
  const up = (k: number) => m.hipZ + k * m.T;
  const L = m.wristZ - m.tipZ;
  // from the skin to the middle of a wrist lying on the clothes over it
  const lie = 0.03 * h;
  const cloth = clothOnLap(shape.design);
  return {
    arms_crossed: (S) => {
      const s = sideSign(S);
      const over = S === 'R';
      const x = -s * (over ? 0.035 : 0.015) * h;
      const z = up(0.6) + (over ? 0.012 : -0.014) * h;
      const y = Math.min(front(0, z), front(x, z), front(-x, z)) - lie - (over ? 0.034 * h : 0);
      return {
        on: 'chest',
        wrist: [x, y, z],
        fingers: [-s, over ? 0.42 : 0.12, over ? 0.12 : 0.3],
        palm: [0, 1, 0],
        elbow: [s * 0.7, -0.15, -1],
      };
    },
    hug: (S) => {
      const s = sideSign(S);
      const z = up(0.66);
      return {
        on: 'chest',
        wrist: [s * 0.085 * h, front(0, z) - 0.15 * h, z],
        fingers: [-s * 0.75, -0.7, 0.05],
        palm: [-s * 0.7, 0.75, 0],
        elbow: [s, 0, -0.45],
      };
    },
    carry: (S) => {
      const s = sideSign(S);
      const z = up(0.34);
      return {
        on: 'chest',
        wrist: [s * 0.075 * h, Math.min(front(0, z), front(s * 0.06 * h, z)) - 0.1 * h, z],
        fingers: [-s * 0.35, -1, 0.12],
        palm: [-s * 0.45, 0, 1],
        elbow: [s * 0.45, 0.4, -1],
      };
    },
    hands_on_hips: (S) => {
      const s = sideSign(S);
      // the middle of the palm lies on the side of the waist, the hand along the slope it has there
      const [y, z] = [-0.3 * L, up(0.34)];
      const e = 0.3 * L;
      const slopeY = (side(y + e, z) - side(y - e, z)) / (2 * e);
      const slopeZ = (side(y, z + e) - side(y, z - e)) / (2 * e);
      const out = normalize3([s, -slopeY, -slopeZ]);
      const fingers = normalize3([-s * (slopeY + 0.22 * slopeZ), -1, -0.22]);
      const palm: Vec3 = [s * side(y, z), y, z];
      return {
        on: 'hips',
        wrist: vadd(vadd(palm, vscale(out, 0.036 * h)), vscale(fingers, -0.5 * L)),
        fingers,
        palm: vscale(out, -1),
        elbow: [s, 0.45, -0.1],
      };
    },
    sit: (S) => {
      const s = sideSign(S);
      const t = 0.56;
      const down = m.hipZ - t * (m.hipZ - m.kneeZ);
      const leg = sectionAt(shape.leg[S].sections, (m.hipZ - down) / (m.hipZ - m.ankleZ));
      return {
        on: 'thigh',
        wrist: [s * (m.hipX + 0.006 * h), -(leg.f + (0.012 + cloth) * h + 0.085 * L), down],
        // a coat is thickest at the waist: the fingers go down to where it lies on the leg
        fingers: [-s * 0.22, 0.1 + 6 * cloth, -1],
        palm: [0, 1, 0],
        elbow: [s * 0.8, -0.2, 0.5],
      };
    },
  };
}

/** Solves the arms of the poses that touch the body: `rot` (radians, by bone) is changed in place. */
export function bodyArms(shape: BodyShape): (pose: string, rot: Record<string, Vec3>) => void {
  let table: Record<string, (S: Side) => HandPlace> | null = null;
  const sk = shape.skeleton;
  const parent = new Map(sk.bones.map((b) => [b.name, b.parent]));
  return (pose, rot) => {
    table ??= places(shape);
    const at = Object.hasOwn(table, pose) ? table[pose] : null;
    if (!at) return;
    const posed = new Map<string, Mat4>();
    /** The frame a bone has before its own rotation. */
    const base = (bone: string): Mat4 => {
      const rest = sk.rest.get(bone)!;
      const p = parent.get(bone);
      if (!p) return rest;
      return multiply4(frame(p), multiply4(invert4(sk.rest.get(p)!), rest));
    };
    const frame = (bone: string): Mat4 => {
      let f = posed.get(bone);
      if (!f) posed.set(bone, (f = multiply4(base(bone), rotEuler(rot[bone] ?? [0, 0, 0]))));
      return f;
    };
    /** Turns a bone so that its frame has these axes. */
    const turn = (bone: string, x: Vec3, y: Vec3): void => {
      const z = cross3(x, y);
      const want: Mat4 = [x[0], x[1], x[2], 0, y[0], y[1], y[2], 0, z[0], z[1], z[2], 0, 0, 0, 0, 1];
      const b = base(bone);
      const own = multiply4(invert4([...b.slice(0, 12), 0, 0, 0, 1] as Mat4), want);
      rot[bone] = eulerOf(own);
      posed.delete(bone);
    };
    /** `d` made square to the unit vector `n`. */
    const square = (d: Readonly<Vec3>, n: Readonly<Vec3>): Vec3 => normalize3(vsub(d, vscale(n, dot3(d, n))));
    for (const S of SIDES) {
      const s = sideSign(S);
      const place = at(S);
      const on = place.on === 'thigh' ? `thigh.${S}` : place.on;
      const carry = multiply4(frame(on), invert4(sk.rest.get(on)!));
      const wrist = transformPoint3(carry, place.wrist);
      const dir = (d: Vec3) => normalize3(transformDirection3(carry, d));
      const [upper, fore, hand] = ['upper_arm', 'forearm', 'hand'].map((b) => `${b}.${S}`);
      const len = (b: string) => {
        const bone = sk.bones.find((x) => x.name === b)!;
        return vlen(vsub(bone.tail, bone.head));
      };
      const b0 = base(upper);
      const shoulder: Vec3 = [b0[12], b0[13], b0[14]];
      const [a, c] = [len(upper), len(fore)];
      const to = vsub(wrist, shoulder);
      const line = normalize3(to);
      const d = Math.min(0.985 * (a + c), Math.max(1.05 * Math.abs(a - c), vlen(to)));
      const along = (a * a - c * c + d * d) / (2 * d);
      const off = Math.sqrt(Math.max(0, a * a - along * along));
      const elbow = vadd(vscale(line, along), vscale(square(dir(place.elbow), line), off));
      const u1 = normalize3(elbow);
      const u2 = normalize3(vsub(vscale(line, d), elbow));
      const hinge = normalize3(cross3(u2, u1));
      turn(upper, hinge, u1);
      // the hand's turn about the arm: half of it is made by the forearm
      const y = dir(place.fingers);
      const x = square(vscale(dir(place.palm), -s), y);
      const twist = square(x, u2);
      const angle = Math.atan2(dot3(cross3(hinge, twist), u2), dot3(hinge, twist)) / 2;
      const across = cross3(u2, hinge);
      turn(fore, vadd(vscale(hinge, Math.cos(angle)), vscale(across, Math.sin(angle))), u2);
      turn(hand, x, y);
    }
  };
}
