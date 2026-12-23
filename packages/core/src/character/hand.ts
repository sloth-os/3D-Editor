import type { Vec3 } from '../math/types';
import { transformPoint3 } from '../math/vec3';
import { surfaceNet } from '../generate/surface-nets';
import type { Side } from '../desk/characters/rig';
import { ShapeField, ellipsoidShape, loftShape, sectionAt, type Shape } from './field';
import { fingerJoints, handDirection, handPoint, type FingerPlan, type HandFrame } from './skeleton';
import type { BodyShape } from './shape';
import { surfaceOf, trimSurface, type Surface } from './surface';

/*
 * The hand: a palm with the balls of the thumb and of the little finger, and fingers of three joints
 * each, modelled straight and spread in the frame the skeleton lays it out in. It is a finer surface
 * than the body's, sewn to the arm just above the wrist.
 */

/** Where the hand is sewn to the arm: this far above the wrist (hand lengths). */
export const HAND_SEAM = 0.16;

/** A finger as a shape, straight and spread, in the hand's frame at rest. */
export function fingerShape(hand: HandFrame, plan: FingerPlan): Shape {
  const j = fingerJoints(plan, 'model');
  const L = hand.length;
  const [r0, r1] = plan.radius;
  const len = plan.lengths[0] + plan.lengths[1] + plan.lengths[2];
  const [k1, k2] = [plan.lengths[0] / len, (plan.lengths[0] + plan.lengths[1]) / len];
  const r = (t: number, more = 1) => (r0 + (r1 - r0) * t) * L * more;
  const thumb = plan.finger === 'thumb';
  // the rounded tip lies inside the finger's length
  const tip = r1 * L;
  const from = handPoint(hand, j.points[0]);
  const dir = handDirection(hand, j.dirs[0]);
  const reach = len * L - tip * 0.9;
  const to: Vec3 = [from[0] + dir[0] * reach, from[1] + dir[1] * reach, from[2] + dir[2] * reach];
  const s = (t: number, more: number, flat: number) => ({
    t,
    w: r(t, more),
    f: r(t, more * flat),
    b: r(t, more * flat * 0.97),
  });
  return loftShape(
    { from, to, front: handDirection(hand, j.towards[0]) },
    [
      s(0, thumb ? 1.05 : 1.02, 1),
      s(k1 * 0.55, 0.96, 0.97),
      s(k1, 1.02, 0.98),
      s((k1 + k2) / 2, 0.96, 0.96),
      s(k2, 1, 0.94),
      s(0.93, 1, 0.86),
      s(1, 0.93, 0.78),
    ],
    [r(0) * 0.9, tip * 0.9],
  );
}

/** The field of a hand in its frame at rest, with the end of the forearm it grows out of. */
export function handField(shape: BodyShape, S: Side): ShapeField {
  const hand = shape.skeleton.hands[S];
  const L = hand.length;
  const at = (along: number, across: number, palm: number): Vec3 => handPoint(hand, [along, across, palm]);
  const m = shape.skeleton.marks;
  const axes: [Vec3, Vec3, Vec3] = [hand.along, hand.across, hand.palm];
  const wide = shape.design.build.fingers === 3 ? 0.97 : 1;
  // forearm and palm in one: the arm's own sections down to the wrist, then the palm's, its front
  // towards the thumb and its side towards the palm on one hand and away from it on the other
  const [top, end] = [-0.45, 0.46];
  const place = (along: number) => (along - top) / (end - top);
  const arm = shape.arm[S].sections;
  const armLength = m.shZ - m.wristZ;
  const forearm = [top, -0.3, -HAND_SEAM, -0.05].map((along) => ({
    ...sectionAt(arm, 1 + (along * L) / armLength),
    t: place(along),
  }));
  const palmSide = -hand.palm[0];
  const palm = (along: number, w: number, inner: number, back: number) => ({
    t: place(along),
    w: ((inner + back) / 2) * L,
    f: w * L,
    b: w * L,
    x: (palmSide * (inner - back) * L) / 2,
  });
  const wrist = arm[arm.length - 1];
  const f = new ShapeField().add(
    loftShape(
      { from: at(top, 0, 0), to: at(end, 0.004, 0), front: hand.across },
      [
        ...forearm,
        palm(0.09, Math.max(wrist.f / L, 0.135), 0.07, 0.066),
        palm(0.27, 0.178 * wide, 0.072, 0.068),
        palm(end, 0.196 * wide, 0.058, 0.062),
      ],
      [0.03 * L, 0.045 * L],
    ),
    0,
  );
  // the balls of the thumb and of the little finger
  f.add(ellipsoidShape(at(0.235, 0.098, 0.062), [0.17 * L, 0.082 * L, 0.066 * L], axes), 0.06 * L);
  f.add(ellipsoidShape(at(0.26, -0.125, 0.04), [0.17 * L, 0.066 * L, 0.055 * L], axes), 0.05 * L);
  for (const plan of shape.skeleton.fingers)
    f.add(fingerShape(hand, plan), plan.finger === 'thumb' ? 0.055 * L : 0.016 * L);
  return f;
}

/** A hand's surface in the modelling pose, open at the arm. */
export function handSurface(shape: BodyShape, S: Side, cell: number): Surface {
  const hand = shape.skeleton.hands[S];
  const f = handField(shape, S);
  const L = hand.length;
  const lo = handPoint(hand, [-HAND_SEAM - 0.12, -0.5, -0.35]);
  const hi = handPoint(hand, [1.12, 0.62, 0.35]);
  const net = surfaceNet(f, {
    min: [0, 1, 2].map((k) => Math.min(lo[k], hi[k])) as Vec3,
    max: [0, 1, 2].map((k) => Math.max(lo[k], hi[k])) as Vec3,
    cell,
  });
  const top = hand.origin[2] + HAND_SEAM * L;
  const s = trimSurface(surfaceOf(net.positions, net.quads), (p) => top - p[2]);
  const out = shape.skeleton.model.get(`hand.${S}`)!;
  const p = s.positions;
  for (let v = 0; v < p.length; v += 3) {
    const q = transformPoint3(out, [p[v], p[v + 1], p[v + 2]]);
    p[v] = q[0];
    p[v + 1] = q[1];
    p[v + 2] = q[2];
  }
  return s;
}
