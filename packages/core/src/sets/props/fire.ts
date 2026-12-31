import type { Vec3 } from '../../math/types';
import { addLathe } from '../../generate/builder';
import type { Shape } from '../shape';

/* Fire as a shape: tongues of flame for torches, fire baskets, camp fires and hearths. */

const TAU = Math.PI * 2;

/**
 * One tongue of fire over a point, yellow at the foot and orange above, which leans by `lean` (m) at its tip.
 * `mats`: slots of its tip and of its hot foot.
 */
export function tongue(
  b: Shape,
  at: Readonly<Vec3>,
  h: number,
  r: number,
  lean: readonly [number, number],
  mats: readonly [number, number],
): void {
  const s = b.vertexCount;
  const ring = (z: number, w: number): [number, number] => [r * w, h * z];
  addLathe(b, [ring(0, 0), ring(0.07, 0.72), ring(0.22, 1), ring(0.4, 0.84)], 8, {
    mat: mats[1],
    smooth: true,
  });
  addLathe(b, [ring(0.4, 0.84), ring(0.62, 0.5), ring(0.82, 0.2), ring(1, 0)], 8, {
    mat: mats[0],
    smooth: true,
  });
  const P = b.positions;
  for (let i = s * 3; i < P.length; i += 3) {
    const k = (P[i + 2] / h) ** 2;
    P[i] += at[0] + lean[0] * k;
    P[i + 1] += at[1] + lean[1] * k;
    P[i + 2] += at[2];
  }
}

/** A fire over a point: one tall tongue among lower ones that curl about it. */
export function setFlame(b: Shape, at: Readonly<Vec3>, h: number, mats: readonly [number, number]): void {
  tongue(b, at, h, h * 0.17, [h * 0.05, -h * 0.03], mats);
  for (let i = 0; i < 5; i++) {
    const a = 0.4 + (i / 5) * TAU;
    const [c, n] = [Math.cos(a), Math.sin(a)];
    const q = h * [0.72, 0.5, 0.64, 0.44, 0.58][i];
    const foot: Vec3 = [at[0] + c * h * 0.14, at[1] + n * h * 0.14, at[2]];
    // they lean out and round
    tongue(b, foot, q, q * 0.17, [(0.5 * c - 0.6 * n) * h * 0.14, (0.5 * n + 0.6 * c) * h * 0.14], mats);
  }
}
