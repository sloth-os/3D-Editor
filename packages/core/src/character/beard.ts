import type { Vec3 } from '../math/types';
import type { ShapeField } from './field';
import { addLock, chance, ease, Scalp, type HairSurface, type Lock, type LockPoint } from './hair-lock';
import type { BodyShape } from './shape';
import { Ribbons } from './strand-cards';
import type { BeardStyle } from './spec';
import { surfaceOf } from './surface';

/*
 * Beards and moustaches: locks like those of the hair, rooted in the skin of the face. They are part of
 * the head's mesh, and each lock moves as the skin under it does, so a smile lifts the moustache and an
 * open mouth takes the beard along.
 */

/** Upper edge of a beard on the cheeks: height over the chin (head heights) by the angle from the front. */
const CHEEK: readonly (readonly [number, number])[] = [
  [0, 0.095],
  [13, 0.095],
  [22, 0.13],
  [31, 0.215],
  [46, 0.25],
  [62, 0.32],
  [84, 0.52],
];
/** Where the face turns under the jaw. */
const JAW: readonly (readonly [number, number])[] = [
  [0, 0.025],
  [25, 0.035],
  [45, 0.07],
  [68, 0.15],
  [86, 0.27],
];

function along(line: readonly (readonly [number, number])[], deg: number): number {
  const a = Math.abs(deg);
  let i = 0;
  while (i + 2 < line.length && line[i + 1][0] < a) i++;
  const u = Math.min(1, (a - line[i][0]) / (line[i + 1][0] - line[i][0]));
  return line[i][1] + (line[i + 1][1] - line[i][1]) * u;
}

const mix = (a: number, b: number, t: number): number => a + (b - a) * t;

/** Hair on the face as locks. The mouth is at `mouth` (height, half its width, upper lip; head heights). */
function beardLocks(
  style: BeardStyle,
  seed: number,
  length: number,
  mouth: { z: number; half: number; upper: number },
): { locks: Lock[]; lip: number } {
  const locks: Lock[] = [];
  let n = 0;
  const j = () => (chance(seed + 77, n++) - 0.5) * 2;
  const whole = style === 'short' || style === 'full' || style === 'long';
  const long =
    (style === 'short' ? 0.06 : style === 'full' ? 0.2 : style === 'long' ? 0.56 : 0.11) * (1 + 0.4 * length);
  const loose = style === 'full' || style === 'long';
  /** How far down the hair hangs at an angle: the longest at the chin. */
  const hangAt = (b: number) => long * mix(1, loose ? 0.2 : 0.32, ease(6, 74, b));
  const swing = (b: number): Partial<Lock> =>
    loose ? { chain: [{ name: 'hair_beard', share: 1 - ease(30, 75, b) }], hold: 0.35 } : {};
  if (whole) {
    // ---- under the jaw: a full layer that hangs straight and closes the shape from below
    const n = 11;
    for (let i = 0; i < n; i++) {
      const a = mix(-80, 80, (i + 0.5) / n) + 2 * j();
      const b = Math.abs(a);
      const root = along(JAW, a) + 0.05;
      const tip = root - 0.07 - 0.86 * hangAt(b);
      const r = mix(0.42, 0.4, ease(20, 80, b)) + 0.1 * long;
      locks.push({
        path: [
          { a, at: root, lift: -0.005 },
          { a: a * 0.96, r: r + 0.01, z: mix(root, tip, 0.5) },
          { a: a * mix(1, 0.72, Math.min(1, 2 * long)), r: r - 0.07 - 0.08 * long, z: tip },
        ],
        width: 0.098,
        thick: loose ? 0.055 : 0.032,
        root: 0.6,
        belly: 0.4,
        fan: 0.2,
        shade: 0.93 + 0.05 * j(),
        ...swing(b),
      });
    }
    // ---- down the cheeks: long locks that sweep forward along the jaw towards the chin
    for (const s of [1, -1])
      for (const [k, starts, low, out] of [
        [0, [80, 66, 53, 41, 30], 0.62, 0.012],
        [1, [85, 73, 60, 47, 36, 26], 1, 0.024],
      ] as const)
        for (const [i, b0] of starts.entries()) {
          const b = b0 + 1.6 * j();
          const [jaw, cheek] = [along(JAW, b), along(CHEEK, b)];
          const root = mix(jaw, cheek, low) - 0.014;
          // each ends farther in front than it began
          const end = b * mix(0.8, 0.6, ease(30, 80, b)) + 2 * j();
          const tip = along(JAW, end) - (0.9 + 0.12 * j()) * hangAt(end) * (k ? 0.8 : 1);
          const r = mix(0.445, 0.425, ease(20, 80, b)) + out + (loose ? 0.02 + 0.12 * long : 0);
          const path: LockPoint[] = [
            { a: s * b, at: root, lift: -0.012 },
            {
              a: s * mix(b, end, 0.22),
              at: mix(root, Math.max(0.04, tip), 0.36),
              lift: 0.022 + out + (loose ? 0.014 : 0),
            },
          ];
          if (loose || tip < 0.03)
            path.push(
              { a: s * mix(b, end, 0.62), r: r + 0.012, z: mix(root, tip, 0.72) },
              { a: s * end, r: r - 0.035 - 0.1 * long, z: tip },
            );
          else path.push({ a: s * end, at: tip, lift: 0.024 + out });
          locks.push({
            path,
            width: (loose ? 0.1 : 0.085) - 0.004 * i,
            thick: loose ? 0.055 : 0.032,
            root: 0.32,
            belly: 0.5,
            fan: 0.24,
            shade: 1 + 0.05 * k + 0.05 * j(),
            ...swing(end),
          });
        }
  }
  if (whole || style === 'goatee') {
    // from under the lower lip over the chin
    const m = style === 'goatee' ? 7 : 6;
    for (let i = 0; i < m; i++) {
      const t = (i + 0.5) / m;
      const a = (style === 'goatee' ? 17 : 23) * (2 * t - 1);
      const hang = long * (1 - 0.5 * Math.abs(2 * t - 1));
      locks.push({
        path: [
          { a, at: 0.092 - 0.01 * Math.abs(2 * t - 1), lift: 0.004 },
          { a: a * 0.98, at: 0.055, lift: 0.035 },
          { a: a * 0.85, r: 0.465 + 0.12 * hang, z: -0.015 - 0.3 * hang },
          { a: a * 0.55 + j(), r: 0.44 + 0.02 * j(), z: -0.02 - hang * 0.93 },
        ],
        width: style === 'goatee' ? 0.058 : loose ? 0.088 : 0.07,
        thick: loose ? 0.058 : 0.042,
        root: 0.55,
        fan: 0.25,
        shade: 1.03 + 0.06 * j(),
        ...(style === 'full' || style === 'long'
          ? { chain: [{ name: 'hair_beard', share: 1 }], hold: 0.35 }
          : {}),
      });
    }
  }
  const lip = locks.length;
  if (whole || style === 'goatee' || style === 'moustache') {
    const big = style === 'moustache' || style === 'full' || style === 'long' ? 1 : 0.72;
    const top = mouth.z + mouth.upper;
    // over the lip: from under the nose to beyond the corners of the mouth, three locks to a side
    const corner = (Math.asin(Math.min(0.9, mouth.half / 0.42)) * 180) / Math.PI;
    for (const s of [1, -1])
      for (const [i, from, to, rise, drop, w] of [
        [0, 3, 1.0, 0.03, 0.005, 0.034],
        [1, 2, 1.32, 0.045, -0.035, 0.04],
        [2, 5, 1.5, 0.062, -0.01, 0.034],
      ] as const)
        locks.push({
          path: [
            { a: s * from, at: top + rise - 0.004, lift: 0.004 },
            { a: s * corner * 0.5, at: top + rise * 0.72 + 0.002, lift: 0.034 * big + 0.006 * i },
            {
              a: s * corner * 0.95 * mix(1, to, 0.4),
              at: top + rise * 0.3 - 0.006 + 0.3 * drop,
              lift: 0.034 * big,
            },
            { a: s * corner * to + 1.5 * j(), at: top + drop * (0.8 + big) - 0.02 * i, lift: 0.024 * big },
          ],
          width: w * mix(0.8, 1.1, big),
          thick: 0.036 * big,
          root: 0.7,
          belly: 0.4,
          tip: 0.05,
          strands: 2,
          fan: 0.2,
          shade: 1.05 + 0.05 * j(),
        });
  }
  return { locks, lip };
}

/** How ribbons of strands lie on the locks of a beard, and on those over the lip, which keep together (head heights). */
const BEARD_HAIR: NonNullable<Lock['dress']> = {
  count: 4,
  rows: 5,
  stray: 0.7,
  away: 0.035,
  roots: 0.25,
  over: 0.1,
};
const LIP_HAIR: NonNullable<Lock['dress']> = {
  count: 7,
  rows: 5,
  stray: 0.25,
  away: 0.012,
  roots: 0.25,
  over: 0.02,
  part: 0.2,
};

/** The beard's locks and, for every vertex, the place of the skin it moves with; null without a beard. */
export function beardSurface(
  shape: BodyShape,
  clothes: readonly { field: ShapeField; gap: number }[] = [],
): (HairSurface & { roots: Vec3[] }) | null {
  const { beard, length } = shape.design.hair;
  if (beard === 'none' || beard === 'stubble') return null;
  const { H, mouth, chin } = shape.skeleton.face;
  const { locks, lip } = beardLocks(beard, shape.design.seed, length, {
    z: (mouth.z - chin) / H,
    half: mouth.half / H,
    upper: mouth.upper / H,
  });
  const scalp = new Scalp(shape, clothes);
  const strandy = shape.design.hair.look === 'STRANDS';
  const h: HairSurface & { roots: Vec3[] } = {
    surface: surfaceOf([], []),
    colors: [],
    holds: [],
    roots: [],
    ...(strandy && { along: [], ribbons: new Ribbons(shape.design.seed + 31) }),
  };
  const grain = [
    { across: 5, along: 11 },
    { across: 7, along: 17 },
    { across: 10, along: 28 },
  ][strandy ? 0 : shape.design.detail];
  locks.forEach((lock, i) => {
    const k: Lock = strandy ? { ...lock, dress: i >= lip ? LIP_HAIR : BEARD_HAIR } : lock;
    let root: Vec3 | null = null;
    addLock(h, scalp, k, grain, (p) => {
      const over = scalp.over(p);
      if (!root || over < 0.09 * H) {
        const n = scalp.out(p);
        root = [p[0] - n[0] * over, p[1] - n[1] * over, p[2] - n[2] * over];
        // the ends of the moustache stay with the upper lip
        if (i >= lip) root[2] = Math.max(root[2], mouth.z + 0.02 * H);
      }
      return root;
    });
  });
  return h;
}

/** How much hair grows on the face at a place (0…1): its shade on the skin. */
export function beardArea(shape: BodyShape): (p: Readonly<Vec3>) => number {
  const { beard } = shape.design.hair;
  if (beard === 'none') return () => 0;
  const { H, chin, mouth } = shape.skeleton.face;
  const cheeks = beard !== 'moustache' && beard !== 'goatee';
  return (p) => {
    if (p[1] > 0.12 * H) return 0;
    const a = (Math.atan2(Math.abs(p[0]), 0.03 * H - p[1]) * 180) / Math.PI;
    const z = (p[2] - chin) / H;
    const top = (mouth.z + mouth.upper - chin) / H;
    const corner = mouth.half / 0.42 / H;
    const lip =
      beard === 'goatee' && a > 26
        ? 0
        : ease(top - 0.004, top + 0.012, z) *
          ease(top + 0.075, top + 0.05, z + 0.0022 * a) *
          ease(65 * corner, 48 * corner, a);
    if (beard === 'moustache') return lip;
    const line = along(CHEEK, a);
    let low = ease(line + 0.015, line - 0.02, z) * ease(-0.1, -0.02, z) * ease(88, 80, a);
    if (!cheeks) low *= ease(24, 15, a);
    return Math.max(low, lip);
  };
}
