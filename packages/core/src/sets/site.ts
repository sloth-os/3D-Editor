import type { Vec2 } from '../math/types';
import { clampNum, smoothstep } from '../generate/builder';
import { GradientNoise } from '../generate/noise';
import { Rng, hash32 } from '../generate/random';
import { coverOf, type GroundSlot } from './ground-stuff';
import type { SetSurface, SetWay } from './types';

/*
 * The building site of an outdoor set while it is planned: the shape of the land (noise, forms, beds of
 * paths and streams, flat pads under houses), what already stands on it and what has to stay free, and
 * the ways to strew plants and stones over the rest. Everything is a pure function of the seed.
 */

const TAU = Math.PI * 2;

// ---------------------------------------------------------------- lines

/** A smooth line through control points (centripetal Catmull–Rom), about `step` metres between points. */
export function smoothLine(ctrl: readonly Vec2[], step: number): Vec2[] {
  if (ctrl.length < 3) return ctrl.length < 2 ? ctrl.map((p) => [p[0], p[1]]) : resample(ctrl, step);
  const out: Vec2[] = [];
  const P = [mirror(ctrl[1], ctrl[0]), ...ctrl, mirror(ctrl[ctrl.length - 2], ctrl[ctrl.length - 1])];
  for (let i = 1; i + 2 < P.length; i++) {
    const [a, b, c, d] = [P[i - 1], P[i], P[i + 1], P[i + 2]];
    const t0 = 0;
    const t1 = t0 + Math.sqrt(dist(a, b)) + 1e-9;
    const t2 = t1 + Math.sqrt(dist(b, c)) + 1e-9;
    const t3 = t2 + Math.sqrt(dist(c, d)) + 1e-9;
    const n = Math.max(2, Math.ceil(dist(b, c) / (step * 0.5)));
    for (let k = 0; k < n; k++) {
      const t = t1 + ((t2 - t1) * k) / n;
      const L = (p: Vec2, q: Vec2, u: number, v: number): Vec2 => [
        ((v - t) * p[0] + (t - u) * q[0]) / (v - u),
        ((v - t) * p[1] + (t - u) * q[1]) / (v - u),
      ];
      const a1 = L(a, b, t0, t1);
      const a2 = L(b, c, t1, t2);
      const a3 = L(c, d, t2, t3);
      const b1 = L(a1, a2, t0, t2);
      const b2 = L(a2, a3, t1, t3);
      out.push(L(b1, b2, t1, t2));
    }
  }
  out.push([ctrl[ctrl.length - 1][0], ctrl[ctrl.length - 1][1]]);
  return resample(out, step);
}

const mirror = (p: Vec2, about: Vec2): Vec2 => [2 * about[0] - p[0], 2 * about[1] - p[1]];
export const dist = (a: Readonly<Vec2>, b: Readonly<Vec2>): number => Math.hypot(a[0] - b[0], a[1] - b[1]);

/** The line with points every `step` metres (its ends kept). */
export function resample(line: readonly Vec2[], step: number): Vec2[] {
  const total = lineLength(line);
  const n = Math.max(1, Math.round(total / step));
  const out: Vec2[] = [];
  let seg = 0;
  let before = 0;
  for (let i = 0; i <= n; i++) {
    const want = (total * i) / n;
    while (seg + 2 < line.length && before + dist(line[seg], line[seg + 1]) < want) {
      before += dist(line[seg], line[seg + 1]);
      seg++;
    }
    const l = dist(line[seg], line[seg + 1]) || 1;
    const t = clampNum((want - before) / l, 0, 1);
    out.push([
      line[seg][0] + (line[seg + 1][0] - line[seg][0]) * t,
      line[seg][1] + (line[seg + 1][1] - line[seg][1]) * t,
    ]);
  }
  return out;
}

export function lineLength(line: readonly Vec2[]): number {
  let l = 0;
  for (let i = 1; i < line.length; i++) l += dist(line[i - 1], line[i]);
  return l;
}

/** Point and unit direction of a line at a share `t` of its length. */
export function lineAt(line: readonly Vec2[], t: number): { p: Vec2; dir: Vec2 } {
  const want = clampNum(t, 0, 1) * lineLength(line);
  let before = 0;
  for (let i = 0; i + 1 < line.length; i++) {
    const l = dist(line[i], line[i + 1]);
    if (before + l >= want || i + 2 === line.length) {
      const k = l > 0 ? clampNum((want - before) / l, 0, 1) : 0;
      return {
        p: [line[i][0] + (line[i + 1][0] - line[i][0]) * k, line[i][1] + (line[i + 1][1] - line[i][1]) * k],
        dir: l > 0 ? [(line[i + 1][0] - line[i][0]) / l, (line[i + 1][1] - line[i][1]) / l] : [0, 1],
      };
    }
    before += l;
  }
  return { p: [line[0][0], line[0][1]], dir: [0, 1] };
}

/**
 * Distance from a point to a line, the share of its length there, and the side (+1 left of it). A line
 * farther off than `within` is told as endlessly far, which is found out faster.
 */
export function nearLine(
  line: readonly Vec2[],
  x: number,
  y: number,
  within = Infinity,
): { d: number; t: number; side: number } {
  const { at, boxes, total } = lineIndex(line);
  const most = within * within;
  let best = most;
  let along = 0;
  let side = 1;
  for (let c = 0; c * CHUNK + 1 < line.length; c++) {
    // whole pieces of the line that lie farther off than what is known are skipped
    const ox = Math.max(boxes[c * 4] - x, 0, x - boxes[c * 4 + 1]);
    const oy = Math.max(boxes[c * 4 + 2] - y, 0, y - boxes[c * 4 + 3]);
    if (ox * ox + oy * oy >= best) continue;
    const end = Math.min(line.length - 1, (c + 1) * CHUNK);
    for (let i = c * CHUNK; i < end; i++) {
      const a = line[i];
      const b = line[i + 1];
      const dx = b[0] - a[0];
      const dy = b[1] - a[1];
      const px = x - a[0];
      const py = y - a[1];
      const l2 = dx * dx + dy * dy;
      const k = l2 > 0 ? clampNum((px * dx + py * dy) / l2, 0, 1) : 0;
      const d = (px - dx * k) ** 2 + (py - dy * k) ** 2;
      if (d < best) {
        best = d;
        along = at[i] + (at[i + 1] - at[i]) * k;
        side = dx * py - dy * px >= 0 ? 1 : -1;
      }
    }
  }
  return { d: best < most ? Math.sqrt(best) : Infinity, t: total > 0 ? along / total : 0, side };
}

const CHUNK = 12;

interface LineIndex {
  /** The line it was made for: its points and where it starts. */
  length: number;
  from: Vec2;
  /** Length of the line up to each point. */
  at: number[];
  /** Bounds of each piece of CHUNK segments: x0, x1, y0, y1. */
  boxes: number[];
  total: number;
}

const indexes = new WeakMap<readonly Vec2[], LineIndex>();

/** Lengths and bounds along a line, kept as long as the line; a line that was turned round gets new ones. */
function lineIndex(line: readonly Vec2[]): LineIndex {
  const known = indexes.get(line);
  if (known && known.length === line.length && known.from === line[0]) return known;
  const at = [0];
  for (let i = 1; i < line.length; i++) at.push(at[i - 1] + dist(line[i - 1], line[i]));
  const boxes: number[] = [];
  for (let c = 0; c * CHUNK + 1 < line.length; c++) {
    const box = [Infinity, -Infinity, Infinity, -Infinity];
    for (let i = c * CHUNK; i <= Math.min(line.length - 1, (c + 1) * CHUNK); i++) {
      box[0] = Math.min(box[0], line[i][0]);
      box[1] = Math.max(box[1], line[i][0]);
      box[2] = Math.min(box[2], line[i][1]);
      box[3] = Math.max(box[3], line[i][1]);
    }
    boxes.push(...box);
  }
  const index = { length: line.length, from: line[0], at, boxes, total: at[at.length - 1] };
  indexes.set(line, index);
  return index;
}

// ---------------------------------------------------------------- land

/** The bed of a way: how deep it lies and how wide its shoulders are. */
export interface Bed {
  way: SetWay;
  /** Depth of its middle under the land beside it (m). */
  depth: number;
  /** Width of the slope from the edge of the way up to the land (m). */
  shoulder: number;
  /** Height of the bed along the way, per point of the way. */
  z: number[];
}

/** A flat place: a disc or an oriented rectangle, with a soft shoulder. */
export interface Pad {
  at: Vec2;
  half: Vec2;
  yaw: number;
  round: boolean;
  z: number;
  shoulder: number;
  /** How far its edge runs in and out (m). */
  wavy?: number;
}

/** What stands on the site: a disc or an oriented rectangle with a height. */
export interface Solid {
  key: string;
  at: Vec2;
  half: Vec2;
  yaw: number;
  round: boolean;
  height: number;
  /** The ground under a crown is free for low plants: the part of `half` that is not. */
  foot?: number;
}

/** A place that stays free: a disc or a wedge in front of a camera. */
export interface Clear {
  at: Vec2;
  radius: number;
  /** Only things taller than this are kept out (a view over low plants) … */
  above: number;
  /** … and how much taller they may be at the far end of the wedge. */
  rise?: number;
  /** A wedge: direction, half angle and length. */
  dir?: Vec2;
  half_angle?: number;
  length?: number;
}

/** Distance from a point to the edge of a disc or oriented rectangle (negative inside). */
export function edgeDistance(
  s: { at: Readonly<Vec2>; half: Readonly<Vec2>; yaw: number; round: boolean },
  x: number,
  y: number,
): number {
  const dx = x - s.at[0];
  const dy = y - s.at[1];
  if (s.round) return Math.hypot(dx, dy) - s.half[0];
  const c = Math.cos(s.yaw);
  const n = Math.sin(s.yaw);
  const u = Math.abs(dx * c + dy * n) - s.half[0];
  const v = Math.abs(-dx * n + dy * c) - s.half[1];
  return u > 0 && v > 0 ? Math.hypot(u, v) : Math.max(u, v);
}

/** An oriented rectangle on the ground. */
export interface Rect {
  at: Vec2;
  half: Vec2;
  yaw: number;
}

/** Whether two oriented rectangles overlap (separating axes). */
export function rectsMeet(a: Rect, b: Rect): boolean {
  const d: Vec2 = [b.at[0] - a.at[0], b.at[1] - a.at[1]];
  const axes = [a, b].flatMap((r): Vec2[] => [
    [Math.cos(r.yaw), Math.sin(r.yaw)],
    [-Math.sin(r.yaw), Math.cos(r.yaw)],
  ]);
  const reach = (r: Rect, n: Vec2): number =>
    r.half[0] * Math.abs(Math.cos(r.yaw) * n[0] + Math.sin(r.yaw) * n[1]) +
    r.half[1] * Math.abs(-Math.sin(r.yaw) * n[0] + Math.cos(r.yaw) * n[1]);
  return axes.every((n) => Math.abs(d[0] * n[0] + d[1] * n[1]) < reach(a, n) + reach(b, n));
}

export interface SiteOptions {
  seed: number;
  /** Half width and depth of the playing area (m). */
  half: Vec2;
  /** Where the ground ends, from the middle (m). */
  reach: number;
  /** Size of the ground's cells in the playing area (m). */
  cell: number;
  /** The land before anything is dug into it. */
  land: (x: number, y: number) => number;
}

/** A colour painted on the ground: where and how strongly (0..1), the last one on top. */
export interface GroundPaint {
  token: string;
  /** What the land is there, when the name of the colour does not say it. */
  cover?: GroundSlot;
  mask: (x: number, y: number, z: number, slope: number) => number;
}

export class Site {
  readonly seed: number;
  readonly half: Vec2;
  readonly reach: number;
  readonly noise: GradientNoise;
  readonly beds: Bed[] = [];
  readonly pads: Pad[] = [];
  readonly solids: Solid[] = [];
  readonly clears: Clear[] = [];
  readonly ways: SetWay[] = [];
  private readonly land: SiteOptions['land'];
  private readonly cell: number;
  private xs: number[] = [];
  private ys: number[] = [];
  private zs: Float64Array | null = null;

  constructor(o: SiteOptions) {
    this.seed = o.seed;
    this.half = o.half;
    this.reach = o.reach;
    this.cell = o.cell;
    this.land = o.land;
    this.noise = new GradientNoise(hash32(o.seed ^ 0x51ed));
  }

  rng(salt: number): Rng {
    return new Rng(this.seed, salt);
  }

  /** Noise between 0 and 1 with features about `size` metres wide. */
  patch(x: number, y: number, size: number, salt = 0): number {
    return clampNum(
      0.5 + 0.72 * this.noise.fractal(x / size, y / size, salt * 3.7 + 0.5, { octaves: 2 }),
      0,
      1,
    );
  }

  // ------------------------------------------------------------- shaping

  /** Lays a way: its bed follows the land smoothly; `fall` makes it run downhill all along. */
  addWay(way: SetWay, o: { depth: number; shoulder: number; fall?: boolean; ease?: number }): Bed {
    const n = way.points.length;
    let z = way.points.map(([x, y]) => this.shape(x, y));
    const ease = Math.max(
      1,
      Math.round((o.ease ?? 6) / Math.max(0.1, lineLength(way.points) / Math.max(1, n - 1))),
    );
    for (let pass = 0; pass < 3; pass++)
      z = z.map((_, i) => {
        let sum = 0;
        let w = 0;
        for (let k = -ease; k <= ease; k++) {
          const j = clampNum(i + k, 0, n - 1);
          sum += z[j];
          w++;
        }
        return sum / w;
      });
    if (o.fall) {
      // water never climbs: from the higher end, each point at most as high as the one before
      if (z[0] < z[n - 1]) {
        way.points.reverse();
        z.reverse();
      }
      for (let i = 1; i < n; i++) z[i] = Math.min(z[i], z[i - 1] - 0.0005);
    }
    const bed: Bed = { way, depth: o.depth, shoulder: o.shoulder, z };
    this.beds.push(bed);
    this.ways.push(way);
    this.zs = null;
    return bed;
  }

  /** A flat place at the land's height in its middle (or at `z`). */
  addPad(p: Omit<Pad, 'z'> & { z?: number }): Pad {
    const pad: Pad = { ...p, z: p.z ?? this.shape(p.at[0], p.at[1]) };
    this.pads.push(pad);
    this.zs = null;
    return pad;
  }

  /** Height of a bed at a share of its length. */
  bedHeight(bed: Bed, t: number): number {
    const f = clampNum(t, 0, 1) * (bed.z.length - 1);
    const i = Math.min(bed.z.length - 2, Math.floor(f));
    return bed.z[i] + (bed.z[i + 1] - bed.z[i]) * (f - i);
  }

  /** −1..1: how the edge of a wavy pad runs in and out. */
  waves(x: number, y: number): number {
    return this.noise.fractal(x / 7, y / 7, 31, { octaves: 2 });
  }

  /** The land with its pads and beds. */
  private shape(x: number, y: number): number {
    let z = this.land(x, y);
    for (const p of this.pads) {
      const d = edgeDistance(p, x, y) + (p.wavy ? p.wavy * this.waves(x, y) : 0);
      if (d < p.shoulder) z = p.z + (z - p.z) * smoothstep(0, p.shoulder, d);
    }
    for (const b of this.beds) {
      const half = b.way.width / 2;
      const { d, t } = nearLine(b.way.points, x, y, half + b.shoulder + 1e-6);
      if (d > half + b.shoulder) continue;
      const h = this.bedHeight(b, t);
      const bank = z + (h - z) * (1 - smoothstep(half, half + b.shoulder, d));
      // the bed itself is a shallow trough
      z = bank - b.depth * (1 - smoothstep(half * 0.35, half + b.shoulder * 0.35, d));
    }
    return z;
  }

  private build(): Float64Array {
    if (this.zs) return this.zs;
    this.xs = gradedAxis(this.half[0], this.reach, this.cell);
    this.ys = gradedAxis(this.half[1], this.reach, this.cell);
    const zs = new Float64Array(this.xs.length * this.ys.length);
    for (let j = 0, k = 0; j < this.ys.length; j++)
      for (let i = 0; i < this.xs.length; i++, k++) zs[k] = this.shape(this.xs[i], this.ys[j]);
    return (this.zs = zs);
  }

  /** Height of the ground mesh at a point (what a foot stands on). */
  height(x: number, y: number): number {
    const zs = this.build();
    const [i, u] = locate(this.xs, x);
    const [j, v] = locate(this.ys, y);
    const W = this.xs.length;
    const a = zs[j * W + i];
    const b = zs[j * W + i + 1];
    const c = zs[(j + 1) * W + i + 1];
    const d = zs[(j + 1) * W + i];
    // the two triangles a renderer cuts a quad into (0 1 2, 0 2 3)
    return u >= v ? a + (b - a) * u + (c - b) * v : a + (c - d) * u + (d - a) * v;
  }

  /** Lowest ground under a disc: what must not float stands on it. */
  lowest(x: number, y: number, r: number): number {
    let z = this.height(x, y);
    for (let k = 0; k < 8; k++)
      z = Math.min(z, this.height(x + Math.cos((k * TAU) / 8) * r, y + Math.sin((k * TAU) / 8) * r));
    return z;
  }

  /** Steepness of the ground (rise over run). */
  slope(x: number, y: number, e = 0.6): number {
    return Math.hypot(
      (this.height(x + e, y) - this.height(x - e, y)) / (2 * e),
      (this.height(x, y + e) - this.height(x, y - e)) / (2 * e),
    );
  }

  // ------------------------------------------------------------- room

  /**
   * Distance to the edge of the nearest way (negative on it); `kinds` limits which. Whoever asks only
   * whether it is nearer than `within` is answered faster.
   */
  toWay(x: number, y: number, kinds?: readonly SetWay['kind'][], within = Infinity): number {
    let best = Infinity;
    for (const w of this.ways) {
      if (kinds && !kinds.includes(w.kind)) continue;
      best = Math.min(best, nearLine(w.points, x, y, within + w.width / 2).d - w.width / 2);
    }
    return best;
  }

  /** Whether a thing of radius `r` and height `h` may stand here. */
  free(
    x: number,
    y: number,
    r: number,
    h: number,
    o: { way?: number; gap?: number; crown?: number; views?: boolean } = {},
  ): boolean {
    // thin things (a lamp post) may stand in a view, but on no mark and not before a camera
    if (o.views === false) {
      if (this.clears.some((c) => Math.hypot(x - c.at[0], y - c.at[1]) < c.radius + r + (c.dir ? 1.5 : 0)))
        return false;
    } else if (!this.inView(x, y, Math.max(r, o.crown ?? 0), h, r)) return false;
    const gap = r + (o.way ?? 0.2);
    if (this.toWay(x, y, undefined, Math.max(0, gap)) < gap) return false;
    for (const s of this.solids) {
      // low plants may grow under a crown, up to its trunk
      const e = edgeDistance(s, x, y) + (s.foot !== undefined && h < 1.4 ? s.half[0] - s.foot : 0);
      if (e < r + (o.gap ?? 0)) return false;
    }
    return true;
  }

  /**
   * Whether a thing of height `h` leaves the marks and the views of the cameras open: `r` is its radius
   * up where a camera sees it, `foot` on the ground.
   */
  inView(x: number, y: number, r: number, h: number, foot = r): boolean {
    for (const c of this.clears) {
      if (h <= c.above) continue;
      const dx = x - c.at[0];
      const dy = y - c.at[1];
      const d = Math.hypot(dx, dy);
      if (d < c.radius + (c.dir ? r : foot)) return false;
      if (c.dir && c.length !== undefined && c.half_angle !== undefined && d < c.length + r) {
        if (h <= c.above + ((c.rise ?? 0) * d) / c.length) continue;
        const along = (dx * c.dir[0] + dy * c.dir[1]) / (d || 1);
        const widen = Math.asin(Math.min(1, r / Math.max(r, d)));
        if (Math.acos(clampNum(along, -1, 1)) < c.half_angle + widen) return false;
      }
    }
    return true;
  }

  addSolid(s: Solid): Solid {
    this.solids.push(s);
    return s;
  }

  keepFree(c: Clear): void {
    this.clears.push(c);
  }

  /**
   * Strews points over a region with at least `spacing` between them (denser places get more): a
   * jittered grid visited in a shuffled order, each point kept when `density` lets it live, `accept`
   * takes it and no kept point is too near.
   */
  strew(o: {
    salt: number;
    /** Half width and depth of the region about `mid`. */
    half: Readonly<Vec2>;
    mid?: Readonly<Vec2>;
    spacing: number;
    /** How likely a point lives; it may answer 0 as soon as the answer must fall below `luck`. */
    density?: (x: number, y: number, luck: number) => number;
    accept?: (x: number, y: number) => boolean;
    max?: number;
  }): Vec2[] {
    const mid = o.mid ?? [0, 0];
    const cell = o.spacing * 0.72;
    const nx = Math.min(700, Math.max(1, Math.ceil((2 * o.half[0]) / cell)));
    const ny = Math.min(700, Math.max(1, Math.ceil((2 * o.half[1]) / cell)));
    const order: [number, number, number][] = [];
    for (let j = 0; j < ny; j++)
      for (let i = 0; i < nx; i++)
        order.push([hash32(hash32(i * 73856093) ^ (j * 19349663) ^ hash32(this.seed + o.salt)), i, j]);
    order.sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]);
    const kept = new Map<number, Vec2[]>();
    const out: Vec2[] = [];
    const key = (x: number, y: number) => Math.floor(x / o.spacing) * 100003 + Math.floor(y / o.spacing);
    for (const [h, i, j] of order) {
      if (o.max !== undefined && out.length >= o.max) break;
      const r = new Rng(h, o.salt);
      const x = mid[0] - o.half[0] + (i + r.next()) * ((2 * o.half[0]) / nx);
      const y = mid[1] - o.half[1] + (j + r.next()) * ((2 * o.half[1]) / ny);
      const luck = o.density ? r.next() : 0;
      const cx = Math.floor(x / o.spacing);
      const cy = Math.floor(y / o.spacing);
      let near = false;
      for (let a = -1; a <= 1 && !near; a++)
        for (let b = -1; b <= 1 && !near; b++)
          for (const q of kept.get((cx + a) * 100003 + cy + b) ?? [])
            if (Math.hypot(q[0] - x, q[1] - y) < o.spacing) {
              near = true;
              break;
            }
      if (near || (o.density && luck > o.density(x, y, luck))) continue;
      if (o.accept && !o.accept(x, y)) continue;
      const k = key(x, y);
      const cellPoints = kept.get(k);
      if (cellPoints) cellPoints.push([x, y]);
      else kept.set(k, [[x, y]]);
      out.push([x, y]);
    }
    return out;
  }

  // ------------------------------------------------------------- ground

  /**
   * The ground as a surface: heights on a grid that is fine in the playing area and wide outside, and
   * the paints blended into one colour per vertex. The slots' colour is the lightest of all paints per
   * channel, so that every shade is at most 1. A face belongs to the slot of what covers most of it.
   */
  surface(o: {
    key: string;
    label: string;
    paints: readonly GroundPaint[];
    /** Colour of a token, linear RGB. */
    color: (token: string) => readonly [number, number, number];
    /** Shade of a place (0..1), for what darkens the ground: crowns, folds. */
    shade?: (x: number, y: number) => number;
    /** Leaves out cells (under water that is opaque, inside houses). */
    skip?: (x: number, y: number) => boolean;
    /** Where the rock is broken: its faces are cut in two and drawn flat, along a border that runs across cells. */
    broken?: (x: number, y: number) => boolean;
  }): { surface: SetSurface; base: [number, number, number] } {
    const zs = this.build();
    const W = this.xs.length;
    const H = this.ys.length;
    const colors = o.paints.map((p) => o.color(p.token));
    const base: [number, number, number] = [1e-4, 1e-4, 1e-4];
    for (const c of colors) for (let k = 0; k < 3; k++) base[k] = Math.max(base[k], c[k]);
    // (the first paint is the open ground, whatever its colour is called)
    const covers = o.paints.map((p, q) => (q === 0 ? 'ground' : (p.cover ?? coverOf(p.token))));
    const slots = [...new Set(covers)];
    const slotOf = covers.map((c) => slots.indexOf(c));
    const shares = new Float32Array(W * H * slots.length);
    const positions: number[] = [];
    const shades: number[] = [];
    for (let j = 0, n = 0; j < H; j++)
      for (let i = 0; i < W; i++, n++) {
        const x = this.xs[i];
        const y = this.ys[j];
        const z = zs[n];
        positions.push(x, y, z);
        const dx =
          (zs[n + (i + 1 < W ? 1 : 0)] - zs[n - (i > 0 ? 1 : 0)]) /
          Math.max(1e-6, this.xs[Math.min(W - 1, i + 1)] - this.xs[Math.max(0, i - 1)]);
        const dy =
          (zs[n + (j + 1 < H ? W : 0)] - zs[n - (j > 0 ? W : 0)]) /
          Math.max(1e-6, this.ys[Math.min(H - 1, j + 1)] - this.ys[Math.max(0, j - 1)]);
        const slope = Math.hypot(dx, dy);
        const c: [number, number, number] = [0, 0, 0];
        o.paints.forEach((p, q) => {
          const a = q === 0 ? 1 : clampNum(p.mask(x, y, z, slope), 0, 1);
          for (let k = 0; k < 3; k++) c[k] += (colors[q][k] - c[k]) * a;
          for (let k = 0; k < slots.length; k++) shares[n * slots.length + k] *= 1 - a;
          shares[n * slots.length + slotOf[q]] += a;
        });
        // broad and fine patches keep a large lawn from looking flat
        const mottle = 0.8 + 0.12 * this.patch(x, y, 9, 11) + 0.08 * this.patch(x, y, 1.7, 12);
        const s = clampNum(mottle * (o.shade?.(x, y) ?? 1), 0.05, 1);
        for (let k = 0; k < 3; k++) shades.push(clampNum((c[k] / base[k]) * s, 0, 1));
      }
    const slotAt = (q: readonly number[]): number => {
      let best = 0;
      let most = 0;
      for (let k = 0; k < slots.length; k++) {
        let sum = 0;
        for (const v of q) sum += shares[v * slots.length + k];
        if (sum > most + 1e-6) [best, most] = [k, sum];
      }
      return best;
    };
    const faces: number[][] = [];
    const faceSlots: number[] = [];
    const flat: boolean[] = [];
    const rock = o.broken && smoothed(this.xs, this.ys, o.broken);
    for (let j = 0; j + 1 < H; j++)
      for (let i = 0; i + 1 < W; i++) {
        const [x, y] = [(this.xs[i] + this.xs[i + 1]) / 2, (this.ys[j] + this.ys[j + 1]) / 2];
        if (o.skip?.(x, y)) continue;
        const n = j * W + i;
        const q = [n, n + 1, n + W + 1, n + W];
        const slot = slots.length > 1 ? slotAt(q) : 0;
        const hard = rock ? q.map((v) => rock[v]) : null;
        const count = hard ? hard[0] + hard[1] + hard[2] + hard[3] : 0;
        if (count < 3) {
          faces.push(q);
          faceSlots.push(slot);
          flat.push(false);
          continue;
        }
        // cut beside the corner that is no rock, else from edge to edge where the land falls least
        const soft = hard!.indexOf(0);
        const level = Math.abs(zs[q[0]] - zs[q[2]]) <= Math.abs(zs[q[1]] - zs[q[3]]);
        const k = soft >= 0 ? soft + 1 : level ? 0 : 1;
        const at = (m: number): number => q[(k + m) % 4];
        faces.push([at(0), at(1), at(2)], [at(0), at(2), at(3)]);
        faceSlots.push(slot, slot);
        flat.push(true, soft < 0);
      }
    return {
      base,
      surface: {
        key: o.key,
        label: o.label,
        layer: 'ground',
        positions,
        faces,
        face_slots: faceSlots,
        slots,
        shades,
        smooth: true,
        ...(o.broken ? { flat } : {}),
        uv: true,
      },
    };
  }
}

/** A yes or no at the points of a grid (1, 0), without single points and with its corners rounded. */
function smoothed(
  xs: readonly number[],
  ys: readonly number[],
  f: (x: number, y: number) => boolean,
): Uint8Array {
  const W = xs.length;
  const H = ys.length;
  let now = Uint8Array.from({ length: W * H }, (_, n) => (f(xs[n % W], ys[Math.floor(n / W)]) ? 1 : 0));
  for (let pass = 0; pass < 2; pass++) {
    const next = now.slice();
    for (let j = 1; j + 1 < H; j++)
      for (let i = 1; i + 1 < W; i++) {
        const n = j * W + i;
        let sum = 0;
        for (const d of [-W - 1, -W, -W + 1, -1, 1, W - 1, W, W + 1]) sum += now[n + d];
        if (sum <= 3) next[n] = 0;
        else if (sum >= 5) next[n] = 1;
      }
    now = next;
  }
  return now;
}

/** Grid lines of one axis: `cell` apart up to `half` from the middle, then wider and wider to `reach`. */
export function gradedAxis(half: number, reach: number, cell: number): number[] {
  const n = Math.max(1, Math.round(half / cell));
  const right: number[] = [];
  for (let i = 0; i <= n; i++) right.push((half * i) / n);
  let step = half / n;
  let x = half;
  while (x < reach) {
    step *= 1.16;
    x += step;
    right.push(x >= reach - step * 0.5 ? (x = reach) : x);
  }
  return [
    ...right
      .slice(1)
      .reverse()
      .map((v) => -v),
    ...right,
  ];
}

/** Cell and share within it of a coordinate (clamped to the grid). */
function locate(axis: readonly number[], v: number): [number, number] {
  let lo = 0;
  let hi = axis.length - 2;
  while (lo < hi) {
    const m = (lo + hi + 1) >> 1;
    if (axis[m] <= v) lo = m;
    else hi = m - 1;
  }
  return [lo, clampNum((v - axis[lo]) / (axis[lo + 1] - axis[lo]), 0, 1)];
}
