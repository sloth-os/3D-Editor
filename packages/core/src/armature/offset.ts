import type { Mat4, Quat, Vec3 } from '../math/types';
import { compose4, fromQuat4, multiply4 } from '../math/mat4';
import { eulerFromQuat, multiplyQuat, normalizeQuat, quatFromAxisAngle, quatFromEuler } from '../math/quat';
import { length3, scale3, transformDirection3 } from '../math/vec3';
import { matrixToStoredEuler } from '../constraints/math';
import type { BoneChannels } from './pose-transform';

/*
 * What is laid on top of a posed bone: a turn that goes on from how the bone is turned (base · offset, about its own
 * axes), a shift along the axes of its rest, and factors of its size.
 */

export interface BoneOffset {
  /** Metres along the axes of the bone's rest, as its location. */
  move: Vec3;
  turn: Quat;
  /** Factors of its size. */
  size: Vec3;
}

export const NO_OFFSET: Readonly<BoneOffset> = Object.freeze({
  move: [0, 0, 0] as Vec3,
  turn: [0, 0, 0, 1] as Quat,
  size: [1, 1, 1] as Vec3,
});

/** A turn given as its axis times its angle, as a quaternion. */
export function turnQuat(v: Readonly<Vec3>): Quat {
  const angle = length3(v);
  return angle > 1e-12 ? quatFromAxisAngle(scale3(v, 1 / angle), angle) : [0, 0, 0, 1];
}

/** A turn as its axis times its angle: the short way round. */
export function turnVector(q: Readonly<Quat>): Vec3 {
  const [x, y, z, w] = normalizeQuat(q[3] < 0 ? (q.map((v) => -v) as Quat) : q);
  const s = Math.hypot(x, y, z);
  const k = s > 1e-9 ? (2 * Math.atan2(s, w)) / s : 2;
  return [x * k, y * k, z * k];
}

const back = ([x, y, z, w]: Readonly<Quat>): Quat => [-x, -y, -z, w];

/** One offset after another. */
export const together = (a: Readonly<BoneOffset>, b: Readonly<BoneOffset>): BoneOffset => ({
  move: a.move.map((v, i) => v + b.move[i]) as Vec3,
  turn: multiplyQuat(a.turn, b.turn),
  size: a.size.map((v, i) => v * b.size[i]) as Vec3,
});

/** The offset that undoes one. */
export const undone = (o: Readonly<BoneOffset>): BoneOffset => ({
  move: o.move.map((v) => 0 - v) as Vec3,
  turn: back(o.turn),
  size: o.size.map((v) => 1 / Math.max(1e-6, v)) as Vec3,
});

/** Channels with an offset on top of them. */
export function offsetChannels(c: Readonly<BoneChannels>, o: Readonly<BoneOffset>): BoneChannels {
  const q = multiplyQuat(quatFromEuler(c.rotation_euler), o.turn);
  return {
    location: c.location.map((v, i) => v + o.move[i]) as Vec3,
    rotation_euler: matrixToStoredEuler(fromQuat4(normalizeQuat(q)), c.rotation_euler),
    scale: c.scale.map((v, i) => v * o.size[i]) as Vec3,
  };
}

/** The offset that, laid on `c`, gives `wanted`. */
export const offsetBetween = (c: Readonly<BoneChannels>, wanted: Readonly<BoneChannels>): BoneOffset => ({
  move: wanted.location.map((v, i) => v - c.location[i]) as Vec3,
  turn: normalizeQuat(
    multiplyQuat(back(quatFromEuler(c.rotation_euler)), quatFromEuler(wanted.rotation_euler)),
  ),
  size: wanted.scale.map((v, i) => (Math.abs(c.scale[i]) > 1e-9 ? v / c.scale[i] : 1)) as Vec3,
});

/** A posed bone (armature space) with an offset on top; `frame`: its rest carried along by its parent. */
export function offsetMatrix(m: Readonly<Mat4>, frame: Readonly<Mat4>, o: Readonly<BoneOffset>): Mat4 {
  const out = multiply4(m, compose4([0, 0, 0], eulerFromQuat(o.turn), o.size));
  const by = transformDirection3(frame, o.move);
  for (let i = 0; i < 3; i++) out[12 + i] += by[i];
  return out;
}
