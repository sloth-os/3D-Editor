import type { Vec3 } from '../math/types';
import type { GarmentWork } from './clothes';
import { addAround, addButton, addPanel, addStrip, evenLine } from './trims';
import { ease } from './hair-lock';

/*
 * What makes a garment what it is: collars, plackets, buttons, pockets, hoods. Measures in heights of
 * the character, so that they keep their proportions on a child and on a giant.
 */

/** Slots, as in clothes.ts. */
const CLOTH = 0;
const TRIM = 1;

const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;

/** Where the neckline lies at an angle (0 the front, 90 the left). */
function neckline(w: GarmentWork): (deg: number) => Vec3 {
  const { drape, garment, shape } = w;
  const z = shape.skeleton.marks.neckBase + 0.05 * shape.h;
  return (deg) => {
    const [x, y] = garment.neckAt(deg);
    return drape.top(x, y, z);
  };
}

/** Places down the front of a garment at x = `x` from the height `from` to `to`. */
function downFront(w: GarmentWork, x: number, from: number, to: number, back = false): Vec3[] {
  const steps = Math.max(4, Math.round((from - to) / (1.3 * w.drape.cell)));
  const line = Array.from({ length: 2 * steps + 1 }, (_, i) =>
    w.drape.front(x, lerp(from, to, i / (2 * steps)), back),
  );
  return evenLine(line, steps);
}

/** A collar that stands up from the neckline and folds over. */
function foldedCollar(w: GarmentWork, o: { high: number; gap: number; point: number; mat: number }): void {
  // under a scarf it lies flat
  if (w.shape.design.clothes.some((c) => c.item === 'scarf')) return;
  const { h } = w.shape;
  const u = o.high * h;
  addAround(w.surface, w.drape, {
    from: o.gap,
    to: 360 - o.gap,
    steps: Math.round((9 * (360 - 2 * o.gap)) / 360) * 4,
    base: neckline(w),
    room: 0.0008 * h,
    mat: o.mat,
    fine: 2,
    profile: (deg) => {
      const end = Math.min(deg - o.gap, 360 - o.gap - deg);
      // the points of the collar in front, the stand higher at the back
      const tip = 1 + o.point * ease(38, 0, end);
      const high = lerp(0.72, 1, ease(20, 140, Math.min(deg, 360 - deg)));
      return (
        [
          [0.06, -0.1],
          [-0.14, 0.55 * high],
          [-0.12, 0.86 * high],
          [0.06, 1.0 * high],
          [0.3, 0.86 * high],
          [0.62 * tip, 0.36 * high],
          [0.98 * tip, -0.12 * tip],
          [0.9 * tip, -0.24 * tip],
          [0.42, 0.2 * high],
          [0.14, 0.4 * high],
          [0.14, 0.05],
        ] as const
      ).map(([x, z]) => [x * u, z * u] as const);
    },
  });
}

/** A hood that hangs down the back: a thick roll round the neck and a pouch behind it. */
function loweredHood(w: GarmentWork, size: number): void {
  const { h } = w.shape;
  const u = 0.05 * h * size;
  addAround(w.surface, w.drape, {
    from: 26,
    to: 334,
    steps: 44,
    base: neckline(w),
    room: 0.0015 * h,
    mat: CLOTH,
    fine: 3,
    profile: (deg) => {
      const d = Math.min(deg, 360 - deg);
      const back = ease(50, 165, d);
      // thin where it is sewn on in front, a few folds round the back
      const full = 0.34 + 0.66 * ease(26, 78, d);
      const fold = 1 + 0.07 * Math.sin((deg * Math.PI) / 21) * back;
      const p: [number, number][] = [
        [0.02, -0.06],
        [0.03, 0.34 * full],
        [0.12, 0.64 * full + 0.1 * back],
        [0.36, 0.86 * full + 0.16 * back],
        [0.66 + 0.08 * back, 0.78 * full + 0.14 * back],
        [0.92 + 0.34 * back, 0.42 * full],
        [1.02 + 0.5 * back, -0.02 - 0.42 * back],
        [0.94 + 0.44 * back, -0.3 - 1.0 * back],
        [0.62 + 0.3 * back, -0.42 - 1.32 * back],
        [0.4, -0.34 - 0.9 * back],
        [0.2, -0.2],
      ];
      return p.map(([x, z]) => [x * u * full * fold, z * u] as const);
    },
  });
}

/** A pocket on the garment, `x` to the side and at the height `z`, seen from the front. */
function pocket(
  w: GarmentWork,
  o: { x: number; z: number; wide: number; high: number; flap?: number; button?: number; mat?: number },
): void {
  const { h } = w.shape;
  // laid at an angle round the trunk, so that a pocket at the side turns with it
  const at = (u: number, v: number): Vec3 => {
    const z = o.z + v * o.high;
    const c = w.drape.front(o.x, z);
    const deg = (Math.atan2(c[0], -c[1]) * 180) / Math.PI;
    const r = Math.hypot(c[0], c[1]);
    return w.drape.around(deg + ((u * o.wide) / r) * 57.3, z);
  };
  addPanel(w.surface, w.drape, at, { nu: 5, nv: 5, thick: 0.0034 * h, mat: o.mat ?? CLOTH, round: 0.22 });
  const flap = o.flap;
  if (flap) {
    const low = o.z + o.high - 2 * flap;
    addPanel(w.surface, w.drape, (u, v) => at(1.07 * u, (low + (v + 1) * 1.12 * flap - o.z) / o.high), {
      nu: 5,
      nv: 3,
      thick: 0.0078 * h,
      mat: o.mat ?? CLOTH,
      round: 0.3,
    });
    if (o.button)
      addButton(w.surface, w.drape, at(0, (low + 0.55 * flap - o.z) / o.high), o.button, TRIM, 0.0072 * h);
  }
}

export function shirtDetails(w: GarmentWork): void {
  const { shape, garment: g, surface: s, drape } = w;
  const { h } = shape;
  const top = neckline(w)(0)[2];
  addStrip(s, drape, downFront(w, 0, top - 0.004 * h, g.hem + 0.004 * h), 0.0115 * h, 0.0018 * h, CLOTH);
  for (let i = 0; i < 5; i++)
    addButton(
      s,
      drape,
      drape.front(0, lerp(top - 0.022 * h, g.hem + 0.03 * h, i / 4)),
      0.0048 * h,
      TRIM,
      0.0018 * h,
    );
  foldedCollar(w, { high: 0.027, gap: 9, point: 0.45, mat: CLOTH });
}

export function hoodieDetails(w: GarmentWork): void {
  const { shape, garment: g, surface: s, drape } = w;
  const { h } = shape;
  loweredHood(w, 0.95);
  // one pocket for both hands
  const z = g.hem + 0.055 * h;
  addPanel(
    s,
    drape,
    (u, v) => {
      const wide = 0.052 * h * (1 - 0.3 * ease(-0.2, 1, v));
      return drape.front(u * wide, z + v * 0.032 * h);
    },
    { nu: 9, nv: 6, thick: 0.0036 * h, mat: CLOTH, round: 0.12 },
  );
  const neck = neckline(w);
  for (const x of [-1, 1]) {
    const from = neck(x * 21);
    const low = from[2] - 0.056 * h - 0.006 * h * x;
    addStrip(s, drape, downFront(w, from[0], from[2] - 0.004 * h, low), 0.0026 * h, 0.0042 * h, TRIM);
    addButton(s, drape, drape.front(from[0], low), 0.0042 * h, TRIM, 0.002 * h);
  }
}

export function dressDetails(w: GarmentWork): void {
  const { shape, surface: s, drape } = w;
  const { h } = shape;
  const m = shape.skeleton.marks;
  const z = m.hipZ + 0.36 * m.T;
  const line = Array.from({ length: 41 }, (_, i) => drape.around(i * 9, z));
  addStrip(s, drape, line, 0.0125 * h, 0.0028 * h, TRIM);
  foldedCollar(w, { high: 0.021, gap: 6, point: 0.1, mat: TRIM });
}

export function jacketDetails(w: GarmentWork): void {
  const { shape, garment: g } = w;
  const { h } = shape;
  foldedCollar(w, { high: 0.03, gap: 27, point: 0.25, mat: TRIM });
  for (const x of [-1, 1])
    pocket(w, {
      x: x * 0.058 * h,
      z: g.hem + 0.05 * h,
      wide: 0.022 * h,
      high: 0.024 * h,
      flap: 0.0075 * h,
      button: 0.004 * h,
    });
}

/** A heavy coat: a wide collar, two rows of buttons, a half-belt at the back. */
export function coatDetails(w: GarmentWork): void {
  const { shape, garment: g, surface: s, drape } = w;
  const { h } = shape;
  const m = shape.skeleton.marks;
  const top = neckline(w)(0)[2];
  // the edge of the upper half, from the neck down to the hem
  addStrip(
    s,
    drape,
    downFront(w, -0.026 * h, top - 0.012 * h, g.hem + 0.003 * h),
    0.0035 * h,
    0.0022 * h,
    CLOTH,
  );
  for (let i = 0; i < 3; i++)
    for (const x of [-1, 1])
      addButton(
        s,
        drape,
        drape.front(
          x * (0.0255 - 0.002 * i) * h + 0.002 * h,
          lerp(m.hipZ + 0.62 * m.T, m.hipZ + 0.02 * h, i / 2),
        ),
        0.0068 * h,
        TRIM,
        0.0018 * h,
      );
  for (const x of [-1, 1])
    pocket(w, {
      x: x * 0.062 * h,
      z: m.hipZ - 0.022 * h,
      wide: 0.026 * h,
      high: 0.011 * h,
      flap: 0.0098 * h,
    });
  const z = m.hipZ + 0.3 * m.T;
  addStrip(
    s,
    drape,
    Array.from({ length: 13 }, (_, i) => drape.around(132 + 8 * i, z)),
    0.0105 * h,
    0.0032 * h,
    CLOTH,
  );
  for (const deg of [140, 220]) addButton(s, drape, drape.around(deg, z), 0.0058 * h, TRIM, 0.003 * h);
  foldedCollar(w, { high: 0.041, gap: 11, point: 0.4, mat: CLOTH });
}

/** An oilskin: a hood, a wide flap with snaps, big pockets with flaps, straps at the cuffs. */
export function raincoatDetails(w: GarmentWork): void {
  const { shape, garment: g, surface: s, drape } = w;
  const { h } = shape;
  const m = shape.skeleton.marks;
  const top = neckline(w)(0)[2];
  const edge = g.hem + 0.022 * h;
  addStrip(
    s,
    drape,
    downFront(w, 0.004 * h, top - 0.01 * h, edge),
    (t) => (0.0175 + 0.003 * t) * h,
    0.0036 * h,
    CLOTH,
  );
  const n = 4;
  for (let i = 0; i < n; i++)
    addButton(
      s,
      drape,
      drape.front(0.004 * h, lerp(m.hipZ + 0.72 * m.T, edge + 0.045 * h, i / (n - 1))),
      0.0062 * h,
      TRIM,
      0.0036 * h,
    );
  for (const x of [-1, 1])
    pocket(w, {
      x: x * 0.064 * h,
      z: m.hipZ - 0.045 * h,
      wide: 0.03 * h,
      high: 0.034 * h,
      flap: 0.0115 * h,
      button: 0.0046 * h,
    });
  // the seam of the yoke
  loweredHood(w, 1.12);
}

/** The bib of dungarees with its pocket and the straps over the shoulders. */
export function dungareeDetails(w: GarmentWork): void {
  const { shape, surface: s, drape } = w;
  const { h } = shape;
  const m = shape.skeleton.marks;
  const low = m.hipZ + 0.3 * m.T;
  const high = m.hipZ + 0.74 * m.T;
  const wide = (v: number) => lerp(0.062, 0.043, (v + 1) / 2) * h;
  addPanel(s, drape, (u, v) => drape.front(u * wide(v), lerp(low, high, (v + 1) / 2)), {
    nu: 10,
    nv: 9,
    thick: 0.0034 * h,
    mat: CLOTH,
    round: 0.16,
  });
  addPanel(s, drape, (u, v) => drape.front(u * 0.022 * h, lerp(low, high, 0.56) + v * 0.02 * h), {
    nu: 5,
    nv: 4,
    thick: 0.0062 * h,
    mat: CLOTH,
    round: 0.2,
  });
  // beside the neck, on the shoulders
  const by = shape.neck.sections[0].w + 0.024 * h;
  for (const x of [-1, 1]) {
    const sx = 0.036 * h;
    const front = Array.from({ length: 9 }, (_, i) =>
      drape.front(x * lerp(sx, by, (i / 8) ** 1.5), lerp(high - 0.012 * h, m.shZ - 0.014 * h, i / 8)),
    );
    const over = [0.022, 0.008, -0.006, -0.02, -0.034].map((y) =>
      drape.top(x * by, -y * h, m.shZ + 0.08 * h),
    );
    const back = Array.from({ length: 12 }, (_, i) => {
      const t = (i + 1) / 12;
      return drape.front(x * lerp(by, 0.016 * h, t), lerp(m.shZ - 0.018 * h, low, t), true);
    });
    const line = [...front, ...over, ...back];
    addStrip(s, drape, evenLine(line, 40), 0.0095 * h, 0.003 * h, CLOTH);
    addButton(s, drape, drape.front(x * sx, high - 0.012 * h), 0.0062 * h, TRIM, 0.004 * h);
  }
}
