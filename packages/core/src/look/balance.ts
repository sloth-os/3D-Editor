/*
 * White balance: a look's temperature and tint as a 3 × 3 matrix on scene-linear Rec.709 light. The
 * temperature moves the white point along the daylight curve in equal steps of mired (what the eye takes
 * for equal steps), the tint across it; the Bradford transform adapts the picture from the standard white
 * to that one. The brightness of white stays.
 */

/** Mired (a million divided by the colour temperature) of the standard white, and of a full step either way. */
const WHITE_MIRED = 1e6 / 6504;
const WARM_MIRED = 96; // to about 4000 K
const COOL_MIRED = 106; // to about 21000 K
/** How far a full tint moves across the daylight curve, in CIE 1960 (u, v). */
const TINT_DUV = 0.022;

/** Chromaticity (x, y) of the standard white, D65. */
const D65: readonly [number, number] = [0.3127, 0.329];

type Matrix3 = readonly number[];

/** Linear Rec.709 → CIE XYZ (D65), and back. */
const RGB_TO_XYZ: Matrix3 = [
  0.4123907993, 0.3575843394, 0.1804807884, 0.2126390059, 0.7151686788, 0.0721923154, 0.0193308187,
  0.1191947798, 0.9505321522,
];
const XYZ_TO_RGB: Matrix3 = [
  3.2409699419, -1.5373831776, -0.4986107603, -0.9692436363, 1.8759675015, 0.0415550574, 0.0556300797,
  -0.2039769589, 1.0569715142,
];
/** XYZ → the Bradford cone space, and back. */
const BRADFORD: Matrix3 = [0.8951, 0.2664, -0.1614, -0.7502, 1.7135, 0.0367, 0.0389, -0.0685, 1.0296];
const BRADFORD_INVERSE: Matrix3 = [
  0.9869929055, -0.1470542564, 0.1599626517, 0.4323052697, 0.5183602715, 0.0492912282, -0.0085286646,
  0.0400428217, 0.9684866958,
];

function times(a: Matrix3, b: Matrix3): number[] {
  const out: number[] = [];
  for (let r = 0; r < 3; r++)
    for (let c = 0; c < 3; c++) out.push(a[r * 3] * b[c] + a[r * 3 + 1] * b[3 + c] + a[r * 3 + 2] * b[6 + c]);
  return out;
}

const apply = (m: Matrix3, x: number, y: number, z: number): [number, number, number] => [
  m[0] * x + m[1] * y + m[2] * z,
  m[3] * x + m[4] * y + m[5] * z,
  m[6] * x + m[7] * y + m[8] * z,
];

/** CIE daylight of a colour temperature (4000…25000 K) in CIE 1960 (u, v). */
function daylightUV(kelvin: number): [number, number] {
  const t = 1000 / kelvin;
  const x =
    kelvin <= 7000
      ? ((-4.607 * t + 2.9678) * t + 0.09911) * t + 0.244063
      : ((-2.0064 * t + 1.9018) * t + 0.24748) * t + 0.23704;
  return toUV(x, (-3 * x + 2.87) * x - 0.275);
}

function toUV(x: number, y: number): [number, number] {
  const d = -2 * x + 12 * y + 3;
  return [(4 * x) / d, (6 * y) / d];
}

/** White (X, Y, Z) with Y = 1 at a CIE 1960 (u, v). */
function whiteXYZ(u: number, v: number): [number, number, number] {
  const d = 2 * u - 8 * v + 4;
  const x = (3 * u) / d;
  const y = (2 * v) / d;
  return [x / y, 1, (1 - x - y) / y];
}

/**
 * The matrix (row by row) that gives a picture a temperature (−1 cool … 1 warm) and a tint (−1 green …
 * 1 magenta), null for neither. Its entries are rounded to 32 bits, so every machine has the same ones.
 */
export function whiteBalanceMatrix(temperature: number, tint: number): Float32Array | null {
  if (!temperature && !tint) return null;
  const mired = (s: number) => WHITE_MIRED + s * (s > 0 ? WARM_MIRED : COOL_MIRED);
  const at = (m: number) => daylightUV(1e6 / Math.min(250, Math.max(40, m)));
  const here = at(mired(temperature));
  // the direction of the curve here, and across it
  const a = at(mired(temperature) - 4);
  const b = at(mired(temperature) + 4);
  const length = Math.sqrt((b[0] - a[0]) ** 2 + (b[1] - a[1]) ** 2);
  const across = [(b[1] - a[1]) / length, -(b[0] - a[0]) / length];
  const white = at(WHITE_MIRED);
  const [u0, v0] = toUV(D65[0], D65[1]);
  const to = whiteXYZ(
    u0 + here[0] - white[0] + tint * TINT_DUV * across[0],
    v0 + here[1] - white[1] + tint * TINT_DUV * across[1],
  );
  const from = apply(BRADFORD, D65[0] / D65[1], 1, (1 - D65[0] - D65[1]) / D65[1]);
  const cone = apply(BRADFORD, to[0], to[1], to[2]);
  const scale = [cone[0] / from[0], 0, 0, 0, cone[1] / from[1], 0, 0, 0, cone[2] / from[2]];
  return new Float32Array(
    times(XYZ_TO_RGB, times(BRADFORD_INVERSE, times(scale, times(BRADFORD, RGB_TO_XYZ)))),
  );
}
