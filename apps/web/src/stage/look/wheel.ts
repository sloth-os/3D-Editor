import type { Vec3 } from '@3d-editor/core';

/*
 * The colour wheels of a grade: red, green and blue of lift, gamma or gain as one brightness and a point
 * on a wheel. The colours lie as on a vectorscope: red at the upper left, blue at the right, green below.
 */

const ANGLES = [103, 241, 347].map((d) => (d * Math.PI) / 180);
// the three directions lie nearly 120° apart; made exactly so that the way back is exact
const EVEN = [0, 1, 2].map((i) => ANGLES[0] + (i * 2 * Math.PI) / 3);

export interface WheelPoint {
  /** −1 … 1, upwards positive. */
  x: number;
  y: number;
  /** The mean of the channels. */
  level: number;
}

/** Where the channels lie on a wheel whose rim is `reach` away from the mean. */
export function toWheel(v: Readonly<Vec3>, reach: number): WheelPoint {
  const level = (v[0] + v[1] + v[2]) / 3;
  let x = 0;
  let y = 0;
  for (let c = 0; c < 3; c++) {
    x += (2 / 3) * (v[c] - level) * Math.cos(EVEN[c]);
    y += (2 / 3) * (v[c] - level) * Math.sin(EVEN[c]);
  }
  return { x: x / reach, y: y / reach, level };
}

/** The channels of a point on the wheel, points outside put on the rim. */
export function fromWheel(p: WheelPoint, reach: number, min: number, max: number): Vec3 {
  const far = Math.max(1, Math.hypot(p.x, p.y));
  return [0, 1, 2].map((c) => {
    const v = p.level + (reach * (p.x * Math.cos(EVEN[c]) + p.y * Math.sin(EVEN[c]))) / far;
    return Math.round(Math.min(max, Math.max(min, v)) * 10000) / 10000;
  }) as Vec3;
}

/** The colour of a direction on the wheel, for its rim (display values 0…255). */
export function rimColour(angle: number): Vec3 {
  const v = EVEN.map((a) => Math.cos(angle - a));
  const lo = Math.min(...v);
  const hi = Math.max(...v);
  return v.map((c) => Math.round(50 + (170 * (c - lo)) / (hi - lo))) as Vec3;
}
