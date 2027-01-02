import type { HairStyle } from './spec';
import type { StrandKind } from './strand-pictures';
import { chance, ease, type Lock, type LockPoint } from './hair-lock';

/*
 * The cuts: where each lock begins, how it runs and where it ends. Angles in degrees round the head
 * (0 the front, 90 the character's left, ±180 the back) and up from the horizon through its middle;
 * lengths in head heights, `z` over the chin (see LockPoint).
 */

/** The hairline: heights over the chin (head heights) by the angle round the head, 0 front … 180 back. */
export type Hairline = readonly (readonly [number, number])[];

/** The picture of strands that goes with a cut. */
export function strandKindOf(style: HairStyle): StrandKind {
  switch (style) {
    case 'afro':
      return 'FRIZZY';
    case 'curls':
      return 'CURLY';
    case 'tousled':
    case 'wreath':
      return 'WAVY';
    default:
      return 'STRAIGHT';
  }
}

export interface HairPlan {
  /** The layer under the locks: where it ends below and (a bald crown) above, how thick it is, how bright. */
  cap: { line: Hairline; top?: Hairline; room: number; shade: number; shaved?: boolean } | null;
  locks: Lock[];
  /** Balls of hair the locks lie on or the whole cut is made of: middle and radii (head heights over the chin). */
  masses?: { c: readonly [number, number, number]; r: readonly [number, number, number] }[];
  /** Plaits: their line, half their width at both ends. */
  plaits?: { path: LockPoint[]; width: [number, number]; chain: string; hold: number }[];
  /** Bands that hold hair together: middle, direction, radius and thickness. */
  ties?: {
    at: LockPoint;
    way: readonly [number, number, number];
    r: number;
    thick: number;
    chain?: string;
  }[];
}

export const LINE: Hairline = [
  [0, 0.86],
  [22, 0.83],
  [36, 0.75],
  [54, 0.66],
  [72, 0.45],
  [85, 0.44],
  [94, 0.53],
  [108, 0.45],
  [126, 0.24],
  [180, 0.17],
];
/** Higher over the forehead and at the temples. */
const RECEDED: Hairline = [
  [0, 0.92],
  [18, 0.93],
  [34, 0.9],
  [50, 0.78],
  [66, 0.55],
  [85, 0.46],
  [94, 0.53],
  [108, 0.45],
  [126, 0.25],
  [180, 0.18],
];

export function lineHeight(line: Hairline, deg: number): number {
  const a = Math.abs(((((deg + 180) % 360) + 360) % 360) - 180);
  let i = 0;
  while (i + 2 < line.length && line[i + 1][0] < a) i++;
  const u = (a - line[i][0]) / (line[i + 1][0] - line[i][0]);
  return line[i][1] + (line[i + 1][1] - line[i][1]) * u * u * (3 - 2 * u);
}

/** Elevation of a height over the chin at the side of the head, degrees. */
export const upOf = (z: number): number => (Math.atan2(z - 0.6, 0.41) * 180) / Math.PI;
const mix = (a: number, b: number, t: number): number => a + (b - a) * t;

class Dice {
  private n = 0;
  constructor(private readonly seed: number) {}
  /** −1 … 1 */
  get j(): number {
    return (chance(this.seed, this.n++) - 0.5) * 2;
  }
  get u(): number {
    return chance(this.seed, this.n++);
  }
}

interface Layer {
  /** Locks in it, evenly over its angles. */
  count: number;
  from: number;
  to: number;
  /** How far down from the parting to the tip it begins (0 at the parting). */
  begin: number;
  /** The way after the root: at the angle `a`. */
  ends: (a: number, d: Dice) => LockPoint[];
  width: number;
  thick: number;
  /** Lift half-way over the head. */
  body: number;
  more?: Partial<Lock> | ((a: number) => Partial<Lock>);
}

interface Parting {
  /** Angle of the parting at the hairline, null: hair falls from the crown to all sides. */
  part: number | null;
  /** How low the parting begins over the forehead (degrees up). */
  low?: number;
}

/** Where hair that falls to the angle `a` has its root: on the parting, or round the crown. */
function rootOf(o: Parting, a: number): { a: number; up: number } {
  if (o.part === null) return { a: 180 + 0.55 * (a - Math.sign(a || 1) * 180), up: 76 };
  const p = o.part;
  // from the front end of the parting (0) to the crown (1)
  const left = a >= p;
  const u = left ? (a - p) / (180 - p) : (p - a) / (p + 180);
  const back = Math.min(1, u * (left ? 1.5 : 1.35));
  const low = o.low ?? 40;
  const side = left ? 1.5 : -1.5;
  // over the top of the head the angle turns quickly: walk along the parting's own line
  const x = Math.sin((p * Math.PI) / 180) * Math.cos((low * Math.PI) / 180) * (1 - 0.55 * back);
  const y = mix(-Math.cos((p * Math.PI) / 180) * Math.cos((low * Math.PI) / 180), 0.42, back);
  const r = Math.min(0.99, Math.hypot(x, y));
  return { a: (Math.atan2(x, -y) * 180) / Math.PI + side, up: (Math.acos(r) * 180) / Math.PI };
}

/** A place on the way between two directions over the head. */
function between(
  p: { a: number; up: number },
  q: { a: number; up: number },
  t: number,
): { a: number; up: number } {
  const v = (k: { a: number; up: number }) => {
    const [a, u] = [(k.a * Math.PI) / 180, (k.up * Math.PI) / 180];
    return [Math.cos(u) * Math.sin(a), -Math.cos(u) * Math.cos(a), Math.sin(u)];
  };
  const [a, b] = [v(p), v(q)];
  const w = Math.acos(Math.min(1, Math.max(-1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2])));
  if (w < 1e-3) return { ...p };
  const [x, y] = [Math.sin((1 - t) * w) / Math.sin(w), Math.sin(t * w) / Math.sin(w)];
  const c = [0, 1, 2].map((k) => a[k] * x + b[k] * y);
  return {
    a: (Math.atan2(c[0], -c[1]) * 180) / Math.PI,
    up: (Math.asin(Math.min(1, Math.max(-1, c[2]))) * 180) / Math.PI,
  };
}

function cut(d: Dice, o: Parting, layers: readonly Layer[], vol: number): Lock[] {
  const out: Lock[] = [];
  for (const l of layers)
    for (let i = 0; i < l.count; i++) {
      const a = mix(l.from, l.to, (i + 0.5) / l.count) + (d.j * 0.22 * (l.to - l.from)) / l.count;
      const top = rootOf(o, a);
      const ends = l.ends(a, d);
      const first = ends[0];
      const aim =
        'up' in first
          ? { a: first.a, up: first.up }
          : 'r' in first
            ? { a: first.a, up: upOf(first.z) }
            : { a, up: 0 };
      const root = between(top, aim, l.begin);
      const lift = vol * l.body * (1 + 0.18 * d.j);
      const more = typeof l.more === 'function' ? l.more(a) : l.more;
      out.push({
        path: [
          { ...root, lift: 0.014 },
          { ...between(root, aim, 0.33), lift },
          { ...between(root, aim, 0.7), lift: lift * 0.95 },
          ...ends,
        ],
        width: l.width * (1 + 0.12 * d.j),
        thick: l.thick,
        shade: 1 + 0.09 * d.j,
        ...more,
      });
    }
  return out;
}

export interface HairDials {
  seed: number;
  /** −1 short … 1 long, −1 flat … 1 full. */
  length: number;
  volume: number;
}

const sideChain = (a: number): string => (a >= 0 ? 'L' : 'R');

/** The chain a lock at the angle `a` swings with: at the sides or at the back, mixed between them. */
const swings = (a: number): NonNullable<Lock['chain']> => {
  const S = sideChain(a);
  const back = ease(95, 150, Math.abs(a));
  return [
    { name: `hair_side.${S}`, share: 1 - back },
    { name: `hair_back.${S}`, share: back },
  ].filter((x) => x.share > 0.01);
};
const tossed = (): NonNullable<Lock['chain']> => [{ name: 'hair_top', share: 0.8 }];
const forehead = (): NonNullable<Lock['chain']> => [{ name: 'hair_fringe', share: 0.8 }];

const shortEnds =
  (off = 0, flick = 0.018) =>
  (a: number, d: Dice): LockPoint[] => [
    { a: a + 4 * d.j, up: upOf(lineHeight(LINE, a)) + off + 5 * d.j, lift: 0.03 + flick * d.u },
  ];

type Make = (d: Dice, o: { long: number; vol: number }) => HairPlan;

/** Sides and back of a short cut, two layers over each other. */
const shortBack = (vol: number, d: Dice, from = 48): Lock[] =>
  [1, -1].flatMap((s) =>
    cut(
      d,
      { part: null },
      [
        {
          count: 7,
          from: s * from,
          to: s * 180,
          begin: 0.3,
          ends: shortEnds(-3),
          width: 0.1,
          thick: 0.032,
          body: 0.045,
        },
        {
          count: 6,
          from: s * (from + 6),
          to: s * 186,
          begin: 0.05,
          ends: shortEnds(17),
          width: 0.115,
          thick: 0.038,
          body: 0.075,
        },
      ],
      vol,
    ),
  );

const STYLES: Record<Exclude<HairStyle, 'none'>, Make> = {
  /** Parted at the side, combed over the top. */
  side_part: (d, { vol }) => {
    const o: Parting = { part: 27, low: 41 };
    const line = LINE;
    const over: Layer = {
      count: 8,
      from: -22,
      to: -128,
      begin: 0,
      ends: (a, k) => [{ a: a + 3 * k.j, up: upOf(lineHeight(line, a)) + 6 + 4 * k.j, lift: 0.045 }],
      width: 0.125,
      thick: 0.05,
      body: 0.1,
    };
    const near: Layer = { ...over, count: 5, from: 40, to: 125, body: 0.05, thick: 0.036, width: 0.1 };
    const front: Lock[] = [0, 1, 2, 3].map((i) => ({
      path: [
        { ...between(rootOf(o, 20), rootOf(o, -60), i / 3), lift: 0.02 },
        { a: 8 - 5 * i, up: 43 + 6 * i, lift: vol * (0.1 - 0.005 * i) },
        { a: -22 - 7 * i, up: 36 + 4 * i, lift: vol * 0.09 },
        { a: -42 - 9 * i + 3 * d.j, up: 20 + 4 * d.j - 2 * i, lift: 0.045 + 0.02 * d.u },
      ],
      width: 0.085,
      thick: 0.05,
      chain: forehead(),
      hold: 0.45,
      shade: 1.03 + 0.06 * d.j,
    }));
    return {
      cap: { line, room: 0.02, shade: 0.8 },
      locks: [...shortBack(vol, d, 60), ...edgeLocks(d, 27, -62), ...cut(d, o, [near, over], vol), ...front],
    };
  },
  /** Close-cropped all over, a little longer on top. */
  short: (d, { vol }) => ({
    cap: { line: LINE, room: 0.024, shade: 0.85 },
    locks: [
      ...shortBack(0.75 * vol, d, 52),
      ...frontRow(d, 9, 58, 0.04),
      ...cut(
        d,
        { part: null },
        [
          {
            count: 11,
            from: -58,
            to: 58,
            begin: 0.22,
            ends: (a, k) => [{ a: a * 0.86 + 5 * k.j, up: 42 + 3 * k.j, lift: 0.055 + 0.02 * k.u }],
            width: 0.088,
            thick: 0.042,
            body: 0.06,
          },
          {
            count: 8,
            from: -80,
            to: 80,
            begin: 0,
            ends: (a, k) => [{ a: a + 6 * k.j, up: 58 + 4 * k.j, lift: 0.075 + 0.02 * k.u }],
            width: 0.095,
            thick: 0.044,
            body: 0.075,
          },
        ],
        vol,
      ),
    ],
  }),
  /** Short and unruly: a fringe falling to one side, tips that stand off at the nape and over the ears. */
  tousled: (d, { vol, long }) => {
    const o: Parting = { part: 20, low: 46 };
    const tips =
      (drop: number, out: number) =>
      (a: number, k: Dice): LockPoint[] => {
        const b = Math.abs(a);
        // in front of the ears down to the cheek, over the ears, to the nape
        const z = mix(0.42, 0.2, ease(100, 160, b)) - 0.1 * long + drop + 0.05 * k.j;
        const s = Math.sign(a);
        // close to the neck at the back
        const nape = 0.1 * ease(115, 165, b) * ease(0.1, -0.05, drop);
        return [
          { a: a + 3 * k.j, r: 0.5 - 0.5 * nape, z: z + 0.16 },
          { a: a + s * (5 + 6 * k.u), r: 0.485 - nape + out * (0.6 + 0.8 * k.u), z: z - 0.8 * nape },
        ];
      };
    const swing = (a: number): Partial<Lock> => ({ chain: swings(a), hold: 0.45, fan: 0.32 });
    const locks = cut(
      d,
      o,
      [
        // the lowest layer, the nape and in front of the ears
        {
          count: 5,
          from: 74,
          to: 180,
          begin: 0.35,
          ends: tips(-0.05, 0.02),
          width: 0.1,
          thick: 0.04,
          body: 0.05,
          more: swing,
        },
        {
          count: 5,
          from: -74,
          to: -180,
          begin: 0.35,
          ends: tips(-0.05, 0.02),
          width: 0.1,
          thick: 0.04,
          body: 0.05,
          more: swing,
        },
        {
          count: 5,
          from: 58,
          to: 186,
          begin: 0.12,
          ends: tips(0.09, 0.055),
          width: 0.115,
          thick: 0.045,
          body: 0.085,
          more: swing,
        },
        {
          count: 6,
          from: -58,
          to: -186,
          begin: 0.12,
          ends: tips(0.09, 0.055),
          width: 0.115,
          thick: 0.045,
          body: 0.085,
          more: swing,
        },
        // the top
        {
          count: 4,
          from: 50,
          to: 170,
          begin: 0,
          ends: tips(0.26, 0.085),
          width: 0.12,
          thick: 0.05,
          body: 0.11,
          more: swing,
        },
        {
          count: 5,
          from: -62,
          to: -175,
          begin: 0,
          ends: tips(0.26, 0.085),
          width: 0.12,
          thick: 0.05,
          body: 0.12,
          more: swing,
        },
      ],
      vol,
    );
    const root = (t: number) => between(rootOf(o, 14), rootOf(o, -120), t);
    // the fringe: thick locks swept over the forehead to the right, the shortest at the parting
    const fringe: [number, number, number][] = [
      [2, 17, 0],
      [-17, 11, 0.12],
      [-36, 7, 0.24],
      [-55, -3, 0.36],
    ];
    for (const [a, up, r] of fringe)
      locks.push({
        path: [
          { ...root(r), lift: 0.02 },
          { ...between(root(r), { a: a * 0.6 + 6, up: 40 }, 0.6), lift: vol * 0.115 },
          { a: a * 0.8, up: up + 17, lift: 0.095 },
          { a: a - 9 + 4 * d.j, up: up + 3 * d.j, lift: 0.055 + 0.015 * d.u },
        ],
        width: 0.115,
        thick: 0.05,
        fan: 0.29,
        chain: forehead(),
        hold: 0.4,
        shade: 1.02 + 0.07 * d.j,
      });
    // the other side of the parting
    locks.push(...partingEnd(d, o, 1, 60));
    for (const [a, up] of [
      [31, 20],
      [50, 6],
    ])
      locks.push({
        path: [
          { ...rootOf(o, a - 8), lift: 0.02 },
          { a: a - 4, up: up + 24, lift: vol * 0.085 },
          { a: a + 8 + 3 * d.j, up: up + 3 * d.j, lift: 0.05 },
        ],
        width: 0.078,
        thick: 0.042,
        fan: 0.29,
        chain: forehead(),
        hold: 0.4,
        shade: 1 + 0.07 * d.j,
      });
    // some that will not lie down
    for (const [a, up, x, z] of [
      [165, 66, -0.03, 1.2],
      [-150, 62, -0.14, 1.17],
      [120, 64, 0.1, 1.16],
    ])
      locks.push({
        path: [
          { a, up, lift: 0.06 },
          { a: a + 8, up: up + 4, lift: 0.13 },
          { p: [x + 0.04 * d.j, 0.2 + 0.06 * d.j, z] },
        ],
        width: 0.042,
        thick: 0.03,
        strands: 2,
        chain: tossed(),
        hold: 0.2,
      });
    return { cap: { line: LINE, room: 0.03, shade: 0.7 }, locks };
  },
  /** To the jaw, turned in at the ends, with a fringe. */
  bob: (d, { vol, long }) => {
    const o: Parting = { part: -24, low: 44 };
    const z0 = 0.04 - 0.16 * long;
    const ends =
      (up: number, out: number) =>
      (a: number, k: Dice): LockPoint[] => [
        { a, r: 0.53 + out, z: 0.42 },
        { a: a * 0.99, r: 0.55 + out, z: mix(z0, 0.42, 0.42) + up },
        { a: a - Math.sign(a) * 2 + 2 * k.j, r: 0.49 + out, z: z0 + 0.05 + up },
        { a: a - Math.sign(a) * 5 + 3 * k.j, r: 0.385 + out, z: z0 + up + 0.02 * k.j },
      ];
    const more = (a: number): Partial<Lock> => ({ chain: swings(a), hold: 0.35, tip: 0.12, fan: 0.1 });
    const locks = cut(
      d,
      o,
      [
        {
          count: 6,
          from: 66,
          to: 180,
          begin: 0.3,
          ends: ends(-0.01, -0.03),
          width: 0.13,
          thick: 0.045,
          body: 0.06,
          more,
        },
        {
          count: 6,
          from: -66,
          to: -180,
          begin: 0.3,
          ends: ends(-0.01, -0.03),
          width: 0.13,
          thick: 0.045,
          body: 0.06,
          more,
        },
        {
          count: 7,
          from: 56,
          to: 184,
          begin: 0,
          ends: ends(0.03, 0.01),
          width: 0.13,
          thick: 0.05,
          body: 0.09,
          more,
        },
        {
          count: 7,
          from: -52,
          to: -184,
          begin: 0,
          ends: ends(0.03, 0.01),
          width: 0.13,
          thick: 0.05,
          body: 0.09,
          more,
        },
      ],
      vol,
    );
    locks.push(...sweptFringe(d, o, vol, 1));
    return { cap: { line: LINE, room: 0.03, shade: 0.7 }, locks };
  },
  /** A straight fringe over the brows, the rest to the nape. */
  fringe: (d, { vol, long }) => {
    const o: Parting = { part: null };
    const z0 = 0.2 - 0.14 * long;
    const ends =
      (up: number, out: number) =>
      (a: number, k: Dice): LockPoint[] => [
        { a, r: 0.5 + out, z: 0.45 },
        { a, r: 0.5 + out, z: z0 + 0.08 + up },
        {
          a: a + 2 * k.j,
          r: 0.43 + out - 0.06 * ease(110, 170, Math.abs(a)),
          z: z0 - 0.05 * ease(110, 170, Math.abs(a)) + up + 0.02 * k.j,
        },
      ];
    const more = (a: number): Partial<Lock> => ({ chain: swings(a), hold: 0.4, tip: 0.12, fan: 0.15 });
    const sides = [1, -1].flatMap((s) =>
      cut(
        d,
        o,
        [
          {
            count: 6,
            from: s * 58,
            to: s * 180,
            begin: 0.3,
            ends: ends(0, -0.015),
            width: 0.115,
            thick: 0.045,
            body: 0.06,
            more,
          },
          {
            count: 6,
            from: s * 52,
            to: s * 184,
            begin: 0,
            ends: ends(0.05, 0.015),
            width: 0.12,
            thick: 0.05,
            body: 0.085,
            more,
          },
        ],
        vol,
      ),
    );
    const front: Lock[] = [];
    for (const [n, from, up, lift] of [
      [6, 0.25, 3, 0.045],
      [5, 0, 7, 0.07],
    ] as const)
      for (let i = 0; i < n; i++) {
        const a = mix(-50, 50, (i + 0.5) / n) + 2 * d.j;
        const root = { a: 180 + 0.5 * (a - Math.sign(a || 1) * 180), up: 80 };
        front.push({
          path: [
            { ...between(root, { a, up: 40 }, from), lift: 0.02 },
            { a: a * 0.95, up: 58, lift: vol * lift * 1.3 },
            { a, up: 36, lift: lift + 0.035 },
            { a: a + 2 * d.j, up: up + 2.5 * d.j, lift: 0.045 },
          ],
          width: 0.118,
          thick: 0.045,
          tip: 0.12,
          fan: 0.13,
          chain: forehead(),
          hold: 0.5,
          shade: 1 + 0.08 * d.j,
        });
      }
    return { cap: { line: LINE, room: 0.03, shade: 0.7 }, locks: [...sides, ...front] };
  },
  /** Long and loose, over the shoulders to the shoulder blades. */
  long: (d, { vol, long }) => {
    const o: Parting = { part: 18, low: 43 };
    const z0 = -0.5 - 0.35 * long;
    const ends =
      (up: number, out: number) =>
      (a: number, k: Dice): LockPoint[] => {
        const b = Math.abs(a);
        const s = Math.sign(a);
        // what falls in front of the ear stays in front of the shoulder
        const front = 1 - ease(80, 105, b);
        const wave = 0.03 * Math.sin(k.u * 6.3);
        const to = front ? s * mix(68, 44, front) : s * Math.max(b, 118);
        return [
          { a, r: 0.52 + out, z: 0.42 },
          { a: mix(a, to, 0.5), r: 0.5 + out + wave, z: 0.05 },
          { a: to + 3 * k.j, r: mix(0.47, 0.44, front) + out - wave, z: mix(z0, 0.05, 0.45) },
          {
            a: to + s * 3 + 4 * k.j,
            r: mix(0.43, 0.42, front) + out,
            z: z0 + up + 0.25 * front + 0.06 * k.j,
          },
        ];
      };
    const more = (a: number): Partial<Lock> => ({
      chain: swings(a),
      hold: 0.3,
      tip: 0.08,
      fan: 0.17,
      belly: 0.55,
    });
    const locks = cut(
      d,
      o,
      [
        {
          count: 6,
          from: 70,
          to: 180,
          begin: 0.3,
          ends: ends(-0.02, -0.03),
          width: 0.13,
          thick: 0.05,
          body: 0.06,
          more,
        },
        {
          count: 6,
          from: -70,
          to: -180,
          begin: 0.3,
          ends: ends(-0.02, -0.03),
          width: 0.13,
          thick: 0.05,
          body: 0.06,
          more,
        },
        {
          count: 7,
          from: 54,
          to: 184,
          begin: 0,
          ends: ends(0.07, 0.01),
          width: 0.13,
          thick: 0.055,
          body: 0.09,
          more,
        },
        {
          count: 7,
          from: -56,
          to: -184,
          begin: 0,
          ends: ends(0.07, 0.01),
          width: 0.13,
          thick: 0.055,
          body: 0.09,
          more,
        },
      ],
      vol,
    );
    locks.push(...sweptFringe(d, o, vol, -1));
    return { cap: { line: LINE, room: 0.03, shade: 0.7 }, locks };
  },
  ponytail: (d, { vol, long }) => {
    const knot = { a: 180, up: 34 };
    const tail: Lock[] = [];
    const z = 0.05 - 0.4 * long;
    for (const [i, x, y, low] of [
      [0, 0, 0.62, 0],
      [1, 0.07, 0.58, 0.07],
      [2, -0.07, 0.58, 0.05],
      [3, 0.035, 0.68, 0.13],
      [4, -0.04, 0.68, 0.16],
    ])
      tail.push({
        path: [
          { p: [x * 0.3, 0.43, 0.83] },
          { p: [x * 0.9, y, 0.83 + 0.015 * i] },
          { p: [x * 1.5, y + 0.08, 0.55] },
          { p: [x * 1.3 + 0.02 * d.j, y + 0.03, z + 0.25 + low] },
          { p: [x * 0.6 + 0.03 * d.j, y + 0.07, z + low] },
        ],
        width: 0.1,
        thick: 0.085,
        flat: 0.2,
        root: 0.35,
        belly: 0.4,
        tip: 0.03,
        fan: 0.21,
        chain: [{ name: 'hair_pony', share: 1 }],
        hold: 0,
        shade: 1 + 0.08 * d.j,
      });
    return {
      cap: { line: LINE, room: 0.024, shade: 0.75 },
      locks: [...combedTo(d, knot, 0.055 * vol, 15), ...looseTemples(d), ...tail],
      ties: [
        { at: { p: [0, 0.47, 0.845] }, way: [0, 0.9, 0.12], r: 0.062, thick: 0.024, chain: 'hair_pony' },
      ],
    };
  },
  /** Combed up into a knot. */
  bun: (d, { vol }) => {
    const c: [number, number, number] = [0, 0.3, 1.04];
    const locks = combedTo(d, { a: 180, up: 58 }, 0.055 * vol, 16);
    // wound round the knot
    for (let i = 0; i < 5; i++) {
      const t = (i / 5) * 2 * Math.PI + 0.4 * d.j;
      const [e1, e2]: [number[], number[]] = [
        [1, 0, 0],
        [0, -0.75, 0.66],
      ];
      const path: LockPoint[] = [];
      for (let k = 0; k <= 5; k++) {
        const w = t + (k / 5) * 2.7;
        const r = 0.175 * (1 - 0.12 * k * 0.5);
        const up = -0.05 + 0.034 * k;
        path.push({
          p: [
            c[0] + r * (Math.cos(w) * e1[0] + Math.sin(w) * e2[0]),
            c[1] + r * Math.sin(w) * e2[1] + up * 0.66,
            c[2] + r * Math.sin(w) * e2[2] + up * 0.75,
          ],
        });
      }
      locks.push({
        path,
        width: 0.075,
        thick: 0.05,
        flat: 0.3,
        strands: 2,
        fan: 0.08,
        tip: 0.2,
        root: 0.3,
        shade: 1 + 0.08 * d.j,
      });
    }
    return {
      cap: { line: LINE, room: 0.024, shade: 0.75 },
      locks: [...locks, ...looseTemples(d)],
      masses: [{ c, r: [0.155, 0.15, 0.145] }],
      ties: [{ at: { p: [0, 0.225, 0.96] }, way: [0, 0.66, 0.75], r: 0.12, thick: 0.022 }],
    };
  },
  /** Small ringlets all over. */
  curls: (d, { vol, long }) => {
    const locks: Lock[] = [];
    const n = 100;
    for (let i = 0; i < n; i++) {
      // evenly over the head by the golden angle, from the crown down
      const z = 1 - (1.42 * (i + 0.5)) / n;
      const up = (Math.asin(Math.max(-1, z)) * 180) / Math.PI;
      const a = ((i * 137.508 + 180) % 360) - 180;
      const line = upOf(lineHeight(LINE, a));
      const b = Math.abs(a);
      // over the forehead they begin a little higher
      if (up < line - (b < 60 ? -3 : 0)) continue;
      const fall = 17 + 9 * long;
      const low = ease(40, -5, up);
      locks.push({
        path: [
          { a, up: up + 4, lift: 0.02 },
          { a: a + 5 * d.j, up, lift: vol * (0.1 + 0.02 * d.u) },
          { a: a + 9 * d.j, up: up - fall * 0.6, lift: vol * (0.105 + 0.02 * d.u) },
          { a: a + 14 * d.j, up: up - fall * (1 + 0.3 * low), lift: vol * 0.07 },
        ],
        width: 0.046,
        thick: 0.042,
        flat: 0.1,
        strands: 1,
        fan: 0.17,
        root: 0.7,
        tip: 0.25,
        belly: 0.5,
        curl: { r: 0.042, turns: 1.5, phase: d.u },
        dress: { count: 4, half: 0.024, stray: 1, over: 0.15 },
        shade: 1 + 0.12 * d.j,
        ...(up < 45 ? { chain: b < 60 ? forehead() : swings(a), hold: 0.4 } : {}),
      });
    }
    // under the curls that hang free lie smaller ones: one looks into hair, not at the head
    const masses = curlBalls(d, 120, 0.045 * vol, [0.055, 0.03], [4, 9, 4]);
    return { cap: { line: LINE, room: 0.03, shade: 0.7 }, locks, masses };
  },
  /** A round cloud. */
  afro: (d, { vol, long }) => ({
    cap: { line: LINE, room: 0.05, shade: 0.6 },
    locks: [],
    masses: curlBalls(d, 120, 0.14 * vol + 0.07 * long, [0.075, 0.05], [7, 12, 6]),
  }),
  /** Two plaits, parted in the middle. */
  braids: (d, { vol, long }) => {
    const o: Parting = { part: 0, low: 38 };
    const locks: Lock[] = [1, -1].map((s) => {
      const up = (a: number, off: number) => ({ a: s * a, up: upOf(lineHeight(LINE, a)) + off });
      return {
        path: [
          { ...up(1, 4), lift: 0.014 },
          { ...up(20, 4), lift: 0.034 },
          { ...up(44, 6), lift: 0.036 },
          { ...up(68, 12), lift: 0.036 },
          { a: s * 100, up: 2, lift: 0.04 },
        ],
        width: 0.075,
        thick: 0.03,
        fan: 0,
        tip: 0.4,
      };
    });
    for (const s of [1, -1])
      for (let i = 0; i < 10; i++) {
        const t = (i + 0.5) / 10;
        const a = s * mix(1, 172, t);
        const root = rootOf(o, a);
        locks.push({
          path: [
            { ...root, lift: 0.016 },
            { ...between(root, { a: s * 104, up: -8 }, 0.35), lift: 0.055 * vol },
            { ...between(root, { a: s * 104, up: -8 }, 0.72), lift: 0.055 * vol },
            { a: s * 108, up: -14, lift: 0.05 },
          ],
          width: 0.095,
          thick: 0.036,
          tip: 0.45,
          fan: 0.04,
          shade: 1 + 0.08 * d.j,
        });
      }
    // from the parting at the back
    for (const s of [1, -1])
      for (let i = 0; i < 6; i++) {
        const root = { a: s * 178, up: 62 - 17 * i };
        const to = { a: s * 116, up: -8 - 2.5 * i };
        locks.push({
          path: [
            { ...root, lift: 0.014 },
            { ...between(root, to, 0.35), lift: 0.05 * vol },
            { ...between(root, to, 0.72), lift: 0.05 * vol },
            { ...to, lift: 0.045 },
          ],
          width: 0.095,
          thick: 0.034,
          tip: 0.45,
          fan: 0,
          shade: 1 + 0.08 * d.j,
        });
      }
    const z = -0.42 - 0.3 * long;
    const plaits = [1, -1].map((s) => ({
      path: [
        { a: s * 106, r: 0.45, z: 0.44 },
        { a: s * 96, r: 0.5, z: 0.28 },
        { a: s * 72, r: 0.47, z: 0.0 },
        { a: s * 52, r: 0.46, z: mix(z, 0, 0.45) },
        { a: s * 46, r: 0.46, z },
      ] as LockPoint[],
      width: [0.07, 0.05] as [number, number],
      chain: `hair_braid.${s > 0 ? 'L' : 'R'}`,
      hold: 0.1,
    }));
    return {
      cap: { line: LINE, room: 0.024, shade: 0.7 },
      locks: [...locks, ...looseTemples(d)],
      plaits,
    };
  },
  /** Shaved at the sides, long on top and combed back to one side. */
  undercut: (d, { vol }) => {
    const locks: Lock[] = [];
    for (const [n, back, lift, low] of [
      [8, 0, 0.13, 26],
      [7, 9, 0.17, 38],
    ] as const)
      for (let i = 0; i < n; i++) {
        const t = (i + 0.5) / n;
        const x = mix(42, -42, t);
        const y = Math.sin(Math.PI * t);
        locks.push({
          path: [
            { a: x, up: upOf(lineHeight(LINE, x)) + 5 + back, lift: 0.018 },
            { a: x * 0.95 - 4, up: 50 + back, lift: vol * lift * (1.15 - 0.4 * t) },
            { a: mix(64, 282, t), up: 68 + 14 * y, lift: vol * lift },
            { a: mix(118, 236, t) + 5 * d.j, up: low + 3 * d.j, lift: 0.045 + 0.02 * d.u },
          ],
          width: 0.1,
          thick: 0.05,
          fan: 0.3,
          chain: tossed(),
          hold: 0.35,
          shade: 1 + 0.08 * d.j,
        });
      }
    return { cap: { line: LINE, room: 0.012, shade: 1, shaved: true }, locks };
  },
  /** Tufts that stand up. */
  spiky: (d, { vol, long }) => {
    const locks: Lock[] = [];
    const n = 46;
    for (let i = 0; i < n; i++) {
      const z = 1 - (1.36 * (i + 0.5)) / n;
      const up = (Math.asin(Math.max(-1, z)) * 180) / Math.PI;
      const a = ((i * 137.508 + 180) % 360) - 180;
      const line = upOf(lineHeight(LINE, a));
      if (up < line + 3) continue;
      const top = ease(5, 55, up);
      const h = vol * (0.1 + 0.17 * top + 0.06 * long) * (1 + 0.25 * d.j);
      const front = Math.abs(a) < 60 && up < 60;
      locks.push({
        path: [
          { a, up, lift: 0.0 },
          { a: a + 3 * d.j, up: up - 7 * (1 - top) - (front ? -4 : 3), lift: h * 0.62 },
          { a: a + 9 * d.j, up: up - 20 * (1 - top) + (front ? 12 : -6 * top), lift: h * 1.1 },
        ],
        width: 0.1,
        thick: 0.07,
        flat: 0.3,
        root: 0.9,
        belly: 0.15,
        tip: 0.02,
        strands: 2,
        fan: 0.15,
        shade: 1 + 0.1 * d.j,
      });
    }
    // shorter ones that lie between them: one looks into hair, not at the head
    const m = 90;
    for (let i = 0; i < m; i++) {
      const up = (Math.asin(Math.max(-1, 1 - (1.42 * (i + 0.5)) / m)) * 180) / Math.PI;
      const a = ((i * 137.508 + 60) % 360) - 180;
      if (up < upOf(lineHeight(LINE, a)) + 1) continue;
      const front = Math.abs(a) < 60 && up < 60;
      const h = vol * 0.055 * (1 + 0.25 * d.j);
      locks.push({
        path: [
          { a, up: up + 5, lift: 0.012 },
          { a: a + 4 * d.j, up: up - (front ? 1 : 4), lift: h },
          { a: a + 12 * d.j, up: up - (front ? 6 : 14), lift: 0.8 * h },
        ],
        width: 0.082,
        thick: 0.04,
        flat: 0.6,
        root: 0.7,
        belly: 0.4,
        tip: 0.05,
        strands: 1,
        shade: 0.88 + 0.08 * d.j,
      });
    }
    return { cap: { line: LINE, room: 0.03, shade: 0.7 }, locks };
  },
  /** An elder's: bald on top, a wreath from ear to ear. */
  wreath: (d, { vol }) => {
    const top: Hairline = [
      [0, 0.4],
      [60, 0.55],
      [80, 0.7],
      [120, 0.8],
      [180, 0.84],
    ];
    const locks = [1, -1].flatMap((s) => {
      const out: Lock[] = [];
      for (const [n, from, len, lift] of [
        [6, 0.55, -3, 0.05],
        [6, 1, 10, 0.06],
      ] as const)
        for (let i = 0; i < n; i++) {
          const a = s * (mix(74, 178, (i + 0.5) / n) + 3 * d.j);
          const hi = upOf(lineHeight(top, a)) * from + (1 - from) * upOf(lineHeight(LINE, a));
          const lo = upOf(lineHeight(LINE, a)) + len * (from < 1 ? 1 : 0.6);
          out.push({
            path: [
              { a, up: hi, lift: 0.01 },
              { a: a + s * 4, up: mix(hi, lo, 0.45), lift: vol * lift * 1.3 },
              { a: a + s * (9 + 4 * d.j), up: lo + 3 * d.j, lift: 0.05 + 0.035 * d.u },
            ],
            width: 0.088,
            thick: 0.045,
            fan: 0.29,
            shade: 1 + 0.07 * d.j,
          });
        }
      return out;
    });
    return {
      cap: { line: LINE.map(([a, z]) => [a, a < 60 ? 1.2 : z] as const), top, room: 0.014, shade: 0.9 },
      locks,
    };
  },
  /** Thin and grey: receding, combed back. */
  combed_back: (d, { vol }) => {
    // what is combed over the head falls to the nape
    const locks: Lock[] = shortBack(0.85 * vol, d, 100);
    for (const [n, start, stop, lift] of [
      [11, 0.0, 0.62, 0.05],
      [9, 0.28, 1, 0.075],
    ] as const)
      for (let i = 0; i < n; i++) {
        const t = (i + 0.5) / n;
        const a = mix(-88, 88, t) + 2 * d.j;
        const edge = { a, up: upOf(lineHeight(RECEDED, a)) + 2 };
        const back = t < 0.5 ? mix(-122, -178, 2 * t) : mix(178, 122, 2 * t - 1);
        // not farther round than half the head: the way there leads over the top
        const end = { a: back, up: Math.max(-26, upOf(lineHeight(LINE, back))) };
        const p = (u: number) => between(edge, end, u);
        const f = mix(start, stop, 0.5);
        locks.push({
          path: [
            // (what begins at the hairline grows out of the skin: no blunt end shows)
            { ...p(start), lift: start ? 0.012 : -0.022 },
            { ...p(mix(start, f, 0.6)), lift: vol * lift * 1.2 },
            { ...p(mix(f, stop, 0.4)), lift: vol * lift },
            { ...p(stop - 0.05 * d.u), lift: 0.035 + 0.02 * d.u },
          ],
          width: 0.1,
          thick: 0.036,
          fan: 0.19,
          shade: 1 + 0.08 * d.j,
        });
      }
    return { cap: { line: RECEDED, room: 0.02, shade: 0.75 }, locks };
  },
};

/**
 * Balls of hair over the head like the seeds of a sunflower, `out` over the skull, down to `over` degrees above the
 * hairline, and along it smaller ones that end it in small curls: no bare edge of a cap shows.
 */
function curlBalls(
  d: Dice,
  n: number,
  out: number,
  size: readonly [number, number],
  over: readonly [number, number, number],
): NonNullable<HairPlan['masses']> {
  const balls: NonNullable<HairPlan['masses']> = [];
  const put = (a: number, up: number, r: number, s: number) => {
    const [t, e] = [(a * Math.PI) / 180, (up * Math.PI) / 180];
    balls.push({
      c: [Math.cos(e) * Math.sin(t) * r, 0.04 - Math.cos(e) * Math.cos(t) * r, 0.6 + Math.sin(e) * r],
      r: [s, s, s],
    });
  };
  for (let i = 0; i < n; i++) {
    const a = ((i * 137.508 + 180) % 360) - 180;
    const up = (Math.asin(Math.max(-1, 1 - (1.5 * (i + 0.5)) / n)) * 180) / Math.PI;
    const b = Math.abs(a);
    if (up < upOf(lineHeight(LINE, a)) + (b < 70 ? over[0] : b < 105 ? over[1] : over[2])) continue;
    put(a, up, 0.43 + out + 0.03 * d.j, size[0] + size[1] * d.u);
  }
  for (let i = -8; i <= 8; i++) {
    const a = 8.5 * i + 1.5 * d.j;
    put(a, upOf(lineHeight(LINE, a)) + 5 + 2 * d.j, 0.455, 0.05 + 0.012 * d.u);
  }
  return balls;
}

/** Short locks that fall on the hairline over the forehead. */
function frontRow(d: Dice, n: number, to: number, lift: number): Lock[] {
  return Array.from({ length: n }, (_, i): Lock => {
    const a = mix(-to, to, (i + 0.5) / n) + 2 * d.j;
    const up = upOf(lineHeight(LINE, a));
    return {
      path: [
        { a: a * 0.9, up: up + 21, lift: 0.02 },
        { a: a * 0.95 + 2 * d.j, up: up + 11, lift },
        { a: a + 5 * d.j, up: up - 1 + 3 * d.j, lift: 0.85 * lift },
      ],
      width: 0.075,
      thick: 0.036,
      strands: 2,
      shade: 1 + 0.07 * d.j,
    };
  });
}

/** Small locks that run along the hairline over the forehead, so that hair begins there and not a cap. */
function edgeLocks(d: Dice, from: number, to: number): Lock[] {
  const n = 5;
  return Array.from({ length: n }, (_, i): Lock => {
    const a = mix(from, to, i / n);
    const b = mix(from, to, (i + 1.5) / n);
    const up = (x: number, off: number) => upOf(lineHeight(LINE, x)) + off;
    return {
      path: [
        { a, up: up(a, 5), lift: 0.012 },
        { a: mix(a, b, 0.5), up: up(mix(a, b, 0.5), 5), lift: 0.036 },
        { a: b, up: up(b, 1 + 2 * d.j), lift: 0.03 },
      ],
      width: 0.06,
      thick: 0.034,
      strands: 2,
      shade: 0.96 + 0.06 * d.j,
    };
  });
}

/**
 * Small locks that fall from the front end of a parting to the hairline on its side `way`, close to the head:
 * between the first long lock and the forehead one would look into the parting else, down to the cap.
 */
function partingEnd(d: Dice, o: Parting, way: 1 | -1, to = 56): Lock[] {
  const p = o.part ?? 0;
  const n = 6;
  return Array.from({ length: n }, (_, i): Lock => {
    const root = rootOf(o, p + way * (2 + 9 * i));
    const a = p + way * mix(-3, to, i / (n - 1));
    const z = lineHeight(LINE, a);
    return {
      path: [
        { ...root, lift: 0.012 },
        { ...between(root, { a, up: upOf(z) }, 0.5), lift: 0.05 },
        { a: a + way * 3, at: z + 0.02, lift: 0.046 },
        { a: a + way * (8 + 2 * d.j), at: z - 0.045 + 0.01 * d.j, lift: 0.028 },
      ],
      width: 0.085,
      thick: 0.034,
      root: 0.6,
      belly: 0.55,
      tip: 0.12,
      strands: 2,
      shade: 0.95 + 0.06 * d.j,
    };
  });
}

/** A fringe swept from the parting to one side of the forehead. */
function sweptFringe(d: Dice, o: Parting, vol: number, way: 1 | -1): Lock[] {
  const p = o.part ?? 0;
  const out: Lock[] = [];
  for (const [a, up, back] of [
    [12, 19, 0],
    [32, 12, 0.12],
    [52, 2, 0.26],
    [66, -10, 0.4],
  ]) {
    const root = between(rootOf(o, p + way * 6), rootOf(o, p + way * 110), back);
    out.push({
      path: [
        { ...root, lift: 0.02 },
        { ...between(root, { a: p + way * a * 0.7, up: 42 }, 0.55), lift: vol * 0.105 },
        { a: p + way * a * 0.86, up: up + 20, lift: 0.09 },
        { a: p + way * (a + 9) + 2 * d.j, up: up + 3 * d.j, lift: 0.055 },
      ],
      width: 0.118,
      thick: 0.05,
      tip: 0.06,
      fan: 0.21,
      chain: forehead(),
      hold: 0.45,
      shade: 1.02 + 0.06 * d.j,
    });
  }
  // the short side of the parting
  out.push(...partingEnd(d, o, way === 1 ? -1 : 1));
  for (const [a, up] of [
    [24, 22],
    [40, 4],
  ]) {
    const root = rootOf(o, p - way * (a - 10));
    out.push({
      path: [
        { ...root, lift: 0.02 },
        { a: p - way * a * 0.8, up: up + 24, lift: vol * 0.08 },
        { a: p - way * (a + 8) + 2 * d.j, up: up + 3 * d.j, lift: 0.055 },
      ],
      width: 0.085,
      thick: 0.042,
      fan: 0.21,
      chain: forehead(),
      hold: 0.45,
      shade: 1 + 0.06 * d.j,
    });
  }
  return out;
}

/** Hair combed from all of the hairline to one place on the head. */
function combedTo(d: Dice, knot: { a: number; up: number }, lift: number, n: number): Lock[] {
  const out: Lock[] = [];
  for (let i = 0; i < 2 * n; i++) {
    const a = mix(-180, 180, (i + 0.5) / (2 * n)) + 2 * d.j;
    const edge = { a, up: upOf(lineHeight(LINE, a)) + 3 };
    const over = i % 2;
    out.push({
      path: [
        { ...edge, lift: 0.008 },
        { ...between(edge, knot, 0.3), lift: lift * (0.9 + 0.3 * over) },
        { ...between(edge, knot, 0.65), lift: lift * (0.9 + 0.3 * over) },
        { ...between(edge, knot, 0.95), lift: 0.03 },
      ],
      width: 0.082,
      thick: 0.032,
      root: 0.6,
      tip: 0.3,
      belly: 0.35,
      fan: 0,
      shade: 1 + 0.09 * d.j,
    });
  }
  return out;
}

/** Thin strands that came loose in front of the ears. */
function looseTemples(d: Dice): Lock[] {
  return [1, -1].map((s) => ({
    path: [
      { a: s * 58, up: 12, lift: 0.02 },
      { a: s * 63, up: -8, lift: 0.055 },
      { a: s * (60 + 4 * d.u), r: 0.42, z: 0.27 },
      { a: s * (54 + 5 * d.u), r: 0.425, z: 0.13 + 0.05 * d.u },
    ],
    width: 0.032,
    thick: 0.024,
    strands: 2,
    fan: 0.25,
    chain: [{ name: `hair_side.${s > 0 ? 'L' : 'R'}`, share: 1 }],
    hold: 0.15,
  }));
}

/** The locks of a cut, or null for a bald head. */
export function hairPlan(style: HairStyle, dials: HairDials): HairPlan | null {
  if (style === 'none') return null;
  return STYLES[style](new Dice(dials.seed), { long: dials.length, vol: 1 + 0.4 * dials.volume });
}
