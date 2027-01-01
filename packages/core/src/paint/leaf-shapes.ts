import { Rng } from '../generate/random';
import type { Vec3 } from '../math/types';
import { clamp01, smooth } from './tile';

/*
 * The leaves of the trees: outlines with their lobes, teeth and veins, and the canvas they are laid on, one over
 * the other. A leaf lies along +x of its own coordinates, its foot at 0 and its tip at 1; `t` is the way across.
 * Colours are shares of the colour of the foliage (1: that colour), so that one picture serves every palette.
 */

/** How far a point of a leaf lies inside its outline (in leaf lengths; below 0: outside). */
export type Outline = (s: number, t: number) => number;

const bump = (v: number, p: number) => Math.pow(Math.max(0, Math.sin(Math.PI * clamp01(v))), p);
/** Teeth that point to the tip: 0 … 1. */
const saw = (v: number) => {
  const f = v - Math.floor(v);
  return f < 0.82 ? f / 0.82 : (1 - f) / 0.18;
};
/** One leaf of half width `w(s)`; nothing before its foot and behind its tip. */
const blade =
  (w: (s: number, a: number) => number): Outline =>
  (s, t) =>
    s <= 0 || s >= 1 ? -Math.max(-s, s - 1, 1e-3) - Math.abs(t) * 0.3 : w(s, Math.abs(t)) - Math.abs(t);

/** Leaflets that spread from one point like the fingers of a hand: [angle, length], and the shape of each. */
const fingers = (
  at: number,
  list: readonly (readonly [number, number])[],
  shape: Outline,
  heart = 0,
): Outline => {
  const turned = list.flatMap(([a, l]) =>
    a === 0
      ? [[1, 0, l] as const]
      : [[Math.cos(a), Math.sin(a), l] as const, [Math.cos(a), -Math.sin(a), l] as const],
  );
  return (s, t) => {
    const x = s - at;
    let best = heart - Math.hypot(x, t);
    for (const [c, n, l] of turned) {
      const d = shape((x * c + t * n) / l, (t * c - x * n) / l) * l;
      if (d > best) best = d;
    }
    return best;
  };
};

const lobed: Outline = blade((s, a) => {
  // the lobes of an oak point forwards, and are widest beyond the middle
  const f = (s - 0.42 * a) * 4.3 + 0.1;
  const wave = 0.5 + 0.5 * Math.cos(2 * Math.PI * f);
  const env = 0.335 * bump(Math.pow(s, 1.25), 0.72);
  return env * (1 - 0.5 * Math.pow(wave, 1.5) * smooth(0.02, 0.2, s) * (1 - smooth(0.86, 1, s)));
});
const birch: Outline = blade((s, a) => {
  const w =
    s < 0.3 ? 0.37 * Math.sin((Math.PI / 2) * Math.pow(s / 0.3, 0.7)) : 0.37 * Math.pow((1 - s) / 0.7, 0.86);
  return w + 0.02 * saw((s - 0.6 * a) * 13) + 0.01 * saw((s - 0.6 * a) * 31) - 0.014;
});
const beech: Outline = blade(
  (s, a) => 0.3 * bump(Math.pow(s, 0.9), 0.82) + 0.008 * Math.sin((s - 0.5 * a) * 62),
);
const willow: Outline = blade((s) => 0.088 * bump(Math.pow(s, 0.8), 0.75));
const olive: Outline = blade((s) => 0.125 * bump(Math.pow(s, 0.95), 0.72));
const mapleLobe: Outline = blade((s, a) => {
  const w = 0.25 * bump(0.16 + 0.84 * Math.pow(s, 1.05), 0.8);
  const f = (s - 0.75 * a) * 3.1 + 0.25;
  return w * (0.66 + 0.62 * saw(f) * smooth(0.18, 0.45, s)) * (1 - 0.3 * smooth(0.7, 1, s));
});
const maple = fingers(0.2, [[0, 0.8], [0.78, 0.66], [1.72, 0.4]], mapleLobe, 0.17); // prettier-ignore
const ivyLobe: Outline = blade((s) => 0.3 * bump(0.24 + 0.76 * s, 0.9));
const ivy = fingers(0.24, [[0, 0.76], [0.86, 0.52], [1.9, 0.36]], ivyLobe, 0.2); // prettier-ignore
const chestnutLeaflet: Outline = blade(
  (s, a) => 0.165 * bump(Math.pow(s, 2.1), 0.66) * (1 + 0.1 * saw((s - 0.6 * a) * 17)) + 0.004,
);
const chestnut = fingers(0.3, [[0, 0.7], [0.62, 0.66], [1.3, 0.52], [2.0, 0.34]], chestnutLeaflet, 0.02); // prettier-ignore
const needle: Outline = blade((s) => 0.03 * Math.min(1, s * 9, (1 - s) * 5));
/** Needles on both sides of a shoot: a comb, its teeth pointing forwards. */
const comb =
  (n: number, width: number, slant: number, duty: number): Outline =>
  (s, t) => {
    const a = Math.abs(t);
    const along = s - slant * a;
    const env = width * (0.55 + 0.45 * smooth(0, 0.12, s)) * Math.min(1, (1.02 - s) * 4.5);
    if (s < -0.01 || s > 1.02) return -Math.max(-s, s - 1) - a;
    const stem = 0.012 * (1.2 - s) - a;
    const f = along * n + (t > 0 ? 0.5 : 0);
    const w = f - Math.floor(f) - 0.5;
    const q = a / env;
    const tooth = Math.min((duty * (1 - 0.55 * q) - Math.abs(w)) / n, env - a);
    return Math.max(stem, along < 0 ? -1 : tooth);
  };
const spruce = comb(40, 0.078, 0.6, 0.36);
/** A leaflet of a fern: lobes that nearly reach its rib. */
const pinna = comb(13, 0.13, 0.25, 0.47);
const petal: Outline = (s, t) => {
  // five round petals about the middle of the leaf's own square
  const x = s - 0.5;
  const r = Math.hypot(x, t);
  const a = Math.atan2(t, x);
  const f = Math.abs((((((a / (2 * Math.PI)) * 5) % 1) + 1.5) % 1) - 0.5) * 2;
  return 0.47 * (0.5 + 0.5 * Math.pow(f, 0.5) - 0.07 * smooth(0.9, 1, f)) - r;
};
const grass: Outline = blade((s) => 0.017 * Math.min(1, s * 6 + 0.55) * Math.pow(1 - s, 0.55) + 0.0012);

export const OUTLINES = {
  lobed, birch, beech, willow, olive, maple, ivy, chestnut, needle, spruce, pinna, petal, grass,
} as const; // prettier-ignore
export type OutlineName = keyof typeof OUTLINES;
/** Half of the widest place of each, in leaf lengths. */
const WIDE: Readonly<Record<OutlineName, number>> = {
  lobed: 0.36, birch: 0.42, beech: 0.33, willow: 0.1, olive: 0.14, maple: 0.66, ivy: 0.54, chestnut: 0.68,
  needle: 0.04, spruce: 0.1, pinna: 0.15, petal: 0.5, grass: 0.03,
}; // prettier-ignore

/** Where the veins of a leaf run: the distance to the nearest (0: on it), in leaf lengths. */
function veins(name: OutlineName, s: number, t: number): number {
  const a = Math.abs(t);
  const ribs = (x: number, y: number, n: number, slant: number) => {
    const f = (x - slant * Math.abs(y)) * n;
    return Math.min(Math.abs(y) * 0.9, (Math.abs(f - Math.round(f)) / n) * 1.5);
  };
  switch (name) {
    case 'maple':
    case 'ivy':
    case 'chestnut': {
      const at = name === 'maple' ? 0.2 : name === 'ivy' ? 0.24 : 0.3;
      const angles = name === 'maple' ? [0, 0.78, 1.72] : name === 'ivy' ? [0, 0.86, 1.9] : [0, 0.62, 1.3, 2];
      let best = 1;
      for (const g of angles) {
        const [c, n] = [Math.cos(g), Math.sin(g)];
        const x = (s - at) * c + a * n;
        const y = a * c - (s - at) * n;
        if (x > 0) best = Math.min(best, name === 'chestnut' ? ribs(x, y, 20, 0.7) : Math.abs(y));
      }
      return best;
    }
    case 'lobed':
      return ribs(s + 0.02, t, 4.3, 0.55);
    case 'birch':
      return ribs(s, t, 8, 0.7);
    case 'beech':
      return ribs(s, t, 10, 0.75);
    case 'willow':
    case 'olive':
    case 'grass':
      return a;
    default:
      return 1;
  }
}

/**
 * A leaf worked out once, and looked up for every copy of it: how deep a point lies inside the outline, and how far
 * from the next vein.
 */
interface Pattern {
  /** Points along (from −0.1 to 1.1) and across (from −half to half). */
  n: number;
  m: number;
  half: number;
  deep: Float32Array;
  vein: Float32Array;
}
const AROUND = 0.1;
const patterns = new Map<OutlineName, Pattern>();

function patternOf(name: OutlineName): Pattern {
  let p = patterns.get(name);
  if (p) return p;
  const n = name === 'spruce' || name === 'pinna' ? 720 : name === 'needle' || name === 'grass' ? 160 : 420;
  const half = WIDE[name] + AROUND;
  const m = Math.max(24, Math.round((2 * half * n) / (1 + 2 * AROUND)) * (WIDE[name] < 0.05 ? 3 : 1));
  const deep = new Float32Array(n * m);
  const vein = new Float32Array(n * m);
  const outline = OUTLINES[name];
  for (let j = 0; j < m; j++)
    for (let i = 0; i < n; i++) {
      const s = -AROUND + ((1 + 2 * AROUND) * i) / (n - 1);
      const t = half * ((2 * j) / (m - 1) - 1);
      deep[j * n + i] = outline(s, t);
      vein[j * n + i] = veins(name, s, t);
    }
  p = { n, m, half, deep, vein };
  patterns.set(name, p);
  return p;
}

/** A picture being laid leaf by leaf; y points up, from the foot of the twig. */
export class LeafCanvas {
  readonly rgb: Float32Array;
  readonly alpha: Float32Array;
  /** How the surface leans, across and up (shares of its height). */
  readonly slope: Float32Array;
  readonly rough: Float32Array;
  constructor(
    readonly width: number,
    readonly height: number,
  ) {
    const n = width * height;
    this.rgb = new Float32Array(n * 3).fill(0.8);
    this.alpha = new Float32Array(n);
    this.slope = new Float32Array(n * 2);
    this.rough = new Float32Array(n).fill(0.6);
  }
}

/** A part of a canvas, `size` pixels high: its origin is the foot of a twig. */
export interface Patch {
  canvas: LeafCanvas;
  /** Pixels: the foot of the twig, from the left and from the top. */
  x: number;
  y: number;
  /** Pixels of one unit. */
  size: number;
  /** What is laid down stays inside these columns and rows. */
  box: readonly [number, number, number, number];
}

export interface LeafLook {
  shape: OutlineName;
  /** Where its foot is, which way it points (radians, 0: right, a quarter turn: up), and its length. */
  at: readonly [number, number];
  angle: number;
  length: number;
  /** Shares of the colour of the foliage. */
  tint: Readonly<Vec3>;
  /** Narrower than it is: a leaf seen from the side. */
  turned?: number;
  /** How far its rib bends sideways. */
  bend?: number;
  /** Length of its stalk, in leaf lengths. */
  stalk?: number;
  /** How its surface leans: across and up. */
  lean?: readonly [number, number];
  /** Brown spots and holes, 0 … 1. */
  worn?: number;
  /** How dark its shade is on what lies under it. */
  shade?: number;
  /** Dry and curled: no gloss, darker folds. */
  dry?: boolean;
  /** Veins and folds show this much. */
  drawn?: number;
  /** The heart of a flower. */
  heart?: Readonly<Vec3>;
  seed: number;
}

/** Lays one leaf; where it would be cut off at the side it is turned towards the tip and made smaller. */
export function layLeaf(p: Patch, leaf: LeafLook): void {
  let l = leaf;
  for (let k = 0; k < 7 && !lay(p, l); k++) {
    const off = Math.PI / 2 - l.angle;
    const angle = l.angle + (Math.abs(off) < 2.2 ? off * 0.16 : 0);
    const length = l.length * 0.9;
    // (the end of its stalk stays on the twig)
    const [a, b] = [(l.stalk ?? 0) * l.length, (l.stalk ?? 0) * length];
    const at: [number, number] = [
      l.at[0] - Math.cos(l.angle) * a + Math.cos(angle) * b,
      l.at[1] - Math.sin(l.angle) * a + Math.sin(angle) * b,
    ];
    l = { ...l, length, angle, at };
  }
}

/** Lays one leaf over what is there, with a soft shade beside it; false: there is no room for it. */
function lay(p: Patch, l: LeafLook): boolean {
  const { canvas: cv } = p;
  const W = cv.width;
  const len = l.length * p.size;
  if (len < 1.2) return true;
  const pattern = patternOf(l.shape);
  const { n: pn, m: pm, deep, vein } = pattern;
  const perS = (pn - 1) / (1 + 2 * AROUND);
  const perT = (pm - 1) / (2 * pattern.half);
  const across = 1 / Math.max(0.18, l.turned ?? 1);
  const stalk = l.stalk ?? 0;
  const [cos, sin] = [Math.cos(l.angle), Math.sin(l.angle)];
  const fx = p.x + l.at[0] * p.size;
  const fy = p.y - l.at[1] * p.size;
  const shade = l.shade ?? 0.34;
  const reach = Math.max(2, Math.min(0.07 * len, 0.03 * p.size));
  // what is no further from the rib than this can be leaf, or in its shade
  const wide = Math.max(WIDE[l.shape], stalk ? 0.02 : 0) / across + (reach + 1) / len;
  // the corners of the leaf on the canvas
  const bendy = Math.abs(l.bend ?? 0) * 0.5;
  const xs: number[] = [];
  const ys: number[] = [];
  for (const s of [-stalk, 1])
    for (const t of [-wide - bendy, wide + bendy]) {
      xs.push(fx + (s * cos - t * sin) * len);
      ys.push(fy - (s * sin + t * cos) * len);
    }
  // a leaf that would be cut off at the side is left out
  if (Math.min(...xs) < p.box[0] - 2 || Math.max(...xs) > p.box[2] + 2 || Math.min(...ys) < p.box[1] - 2)
    return false;
  const x0 = Math.max(p.box[0], Math.floor(Math.min(...xs) - reach));
  const x1 = Math.min(p.box[2] - 1, Math.ceil(Math.max(...xs) + reach));
  const y0 = Math.max(p.box[1], Math.floor(Math.min(...ys) - reach));
  const y1 = Math.min(p.box[3] - 1, Math.ceil(Math.max(...ys) + reach));
  const rng = new Rng(l.seed, 0x6c66);
  const spots = Array.from({ length: l.worn ? 2 + Math.round(l.worn * 5) : 0 }, () => ({
    s: rng.range(0.12, 0.95),
    t: rng.spread(0.3),
    r: rng.range(0.02, 0.07) * (0.6 + (l.worn ?? 0)),
    hole: rng.next() < 0.3 * (l.worn ?? 0),
  }));
  const grow = rng.range(0, 6.28);
  const [leanX, leanY] = l.lean ?? [0, 0];
  // (veins finer than the pixels are left out)
  const drawn = (l.drawn ?? 1) * clamp01((len - 12) / 30);
  const gloss = l.dry ? 0.85 : l.shape === 'ivy' || l.shape === 'beech' ? 0.4 : 0.52;
  const fold = l.shape === 'petal' ? 0 : l.dry ? 0.5 : 0.3;
  const { rgb, alpha, slope, rough } = cv;
  for (let y = y0; y <= y1; y++)
    for (let x = x0; x <= x1; x++) {
      const dx = (x + 0.5 - fx) / len;
      const dy = (fy - y - 0.5) / len;
      const s = dx * cos + dy * sin;
      if (s < -stalk - 0.2 || s > 1.2) continue;
      let t = dy * cos - dx * sin;
      if (l.bend && s > 0) t -= l.bend * s * s * 0.5;
      if (t > wide || t < -wide) continue;
      t *= across;
      const gs = (s + AROUND) * perS;
      const gt = (t + pattern.half) * perT;
      let d = -0.1;
      let v = 1;
      if (gs >= 0 && gt >= 0 && gs < pn - 1 && gt < pm - 1) {
        const i0 = gs | 0;
        const j0 = gt | 0;
        const u = gs - i0;
        const w = gt - j0;
        const o = j0 * pn + i0;
        const q0 = (1 - u) * (1 - w);
        const q1 = u * (1 - w);
        const q2 = (1 - u) * w;
        const q3 = u * w;
        d = deep[o]! * q0 + deep[o + 1]! * q1 + deep[o + pn]! * q2 + deep[o + pn + 1]! * q3;
        if (drawn) v = vein[o]! * q0 + vein[o + 1]! * q1 + vein[o + pn]! * q2 + vein[o + pn + 1]! * q3;
      }
      if (stalk && s < 0.06)
        d = Math.max(d, s < -stalk ? -1 : 0.011 + 0.006 * smooth(-0.3, 0, -s) - Math.abs(t));
      let edge = d * len;
      let brown = 0;
      for (const q of spots) {
        const r = Math.hypot(s - q.s, t - q.t) * (1 + 0.14 * Math.sin((s + 1.7 * t) * 60 + grow));
        if (q.hole) edge = Math.min(edge, (r - q.r * 0.8) * len);
        brown = Math.max(brown, 1 - smooth(q.r * 0.7, q.r * (q.hole ? 1.9 : 1.25), r));
      }
      const c = clamp01(edge + 0.5);
      const i = y * W + x;
      const under = alpha[i]!;
      if (under > 0 && edge < reach && c < 1 && shade) {
        // the shade a leaf throws on those it lies on
        const k = 1 - shade * (1 - clamp01(-edge / reach)) ** 2;
        rgb[i * 3]! *= k;
        rgb[i * 3 + 1]! *= k;
        rgb[i * 3 + 2]! *= 1 - (1 - k) * 0.8;
      }
      if (c <= 0) continue;
      const thin = 0.5 / len;
      const rib = drawn * (1 - smooth(0.007 + thin, 0.02 + thin, v));
      const pillow = drawn * smooth(0.02, 0.07, v);
      const side = t > 0 ? 1 : -1;
      let k = 0.9 + 0.1 * smooth(0, 0.9, s) + 0.035 * side * drawn + 0.05 * (pillow - 0.5);
      k *= 1 - 0.1 * (1 - clamp01(d / 0.05)) * drawn;
      let r = l.tint[0] * k;
      let g = l.tint[1] * k;
      let b = l.tint[2] * k;
      r += (1.06 - r) * 0.34 * rib;
      g += (1.05 - g) * 0.3 * rib;
      b += (0.86 - b) * 0.24 * rib;
      if (s < 0 && stalk) {
        r *= 0.9;
        g *= 0.8;
        b *= 0.68;
      }
      if (brown) {
        r += (0.66 - r) * brown * 0.85;
        g += (0.42 - g) * brown * 0.85;
        b += (0.26 - b) * brown * 0.85;
      }
      if (l.shape === 'petal') {
        const q = Math.hypot(s - 0.5, t);
        const f = 0.86 + 0.14 * smooth(0.04, 0.3, q);
        r = l.tint[0] * f;
        g = l.tint[1] * f;
        b = l.tint[2] * f;
        const h = l.heart;
        if (h) {
          const m = 1 - smooth(0.05, 0.11, q);
          r += (h[0] - r) * m;
          g += (h[1] - g) * m;
          b += (h[2] - b) * m;
        }
      }
      // across: two halves that rise from the rib; along: the tip hangs
      const ax = side * fold * Math.min(1, Math.abs(t) * 12) * drawn + leanX;
      const al = 0.35 * smooth(0.45, 1, s) * (l.shape === 'petal' ? 0 : 1);
      const nx = al * cos - ax * sin;
      const ny = al * sin + ax * cos + leanY;
      const out = c + under * (1 - c);
      const m = c / out;
      rgb[i * 3]! += (r - rgb[i * 3]!) * m;
      rgb[i * 3 + 1]! += (g - rgb[i * 3 + 1]!) * m;
      rgb[i * 3 + 2]! += (b - rgb[i * 3 + 2]!) * m;
      slope[i * 2]! += (nx - slope[i * 2]!) * m;
      slope[i * 2 + 1]! += (ny - slope[i * 2 + 1]!) * m;
      rough[i]! += (gloss + 0.12 * rib + 0.3 * brown - rough[i]!) * m;
      alpha[i] = out;
    }
  return true;
}

/** Lays a twig along points: thickness from foot to tip, in units. */
export function layStem(
  p: Patch,
  path: readonly (readonly [number, number])[],
  from: number,
  to: number,
  tint: Readonly<Vec3>,
): void {
  const { rgb, alpha, slope, rough, width: W } = p.canvas;
  const total = path.length - 1;
  for (let k = 0; k < total; k++) {
    const [ax, ay] = [p.x + path[k]![0] * p.size, p.y - path[k]![1] * p.size];
    const [bx, by] = [p.x + path[k + 1]![0] * p.size, p.y - path[k + 1]![1] * p.size];
    const r0 = Math.max(0.45, ((from + ((to - from) * k) / total) * p.size) / 2);
    const r1 = Math.max(0.45, ((from + ((to - from) * (k + 1)) / total) * p.size) / 2);
    const m = Math.max(r0, r1) + 1;
    const l2 = (bx - ax) ** 2 + (by - ay) ** 2 || 1;
    for (
      let y = Math.max(p.box[1], Math.floor(Math.min(ay, by) - m));
      y <= Math.min(p.box[3] - 1, Math.max(ay, by) + m);
      y++
    )
      // prettier-ignore
      for (let x = Math.max(p.box[0], Math.floor(Math.min(ax, bx) - m)); x <= Math.min(p.box[2] - 1, Math.max(ax, bx) + m); x++) { // prettier-ignore
        const q = clamp01(((x + 0.5 - ax) * (bx - ax) + (y + 0.5 - ay) * (by - ay)) / l2);
        const ox = x + 0.5 - ax - (bx - ax) * q;
        const oy = y + 0.5 - ay - (by - ay) * q;
        const r = r0 + (r1 - r0) * q;
        const c = clamp01(r - Math.hypot(ox, oy) + 0.5);
        if (c <= 0) continue;
        const i = y * W + x;
        const under = alpha[i]!;
        const out = c + under * (1 - c);
        const w = c / out;
        const lit = 0.8 + (0.35 * -(ox + oy)) / (r + 1);
        for (let j = 0; j < 3; j++) rgb[i * 3 + j]! += (tint[j]! * lit - rgb[i * 3 + j]!) * w;
        slope[i * 2]! += ((0.6 * ox) / (r + 1) - slope[i * 2]!) * w;
        slope[i * 2 + 1]! += ((-0.6 * oy) / (r + 1) - slope[i * 2 + 1]!) * w;
        rough[i]! += (0.85 - rough[i]!) * w;
        alpha[i] = out;
      }
  }
}
