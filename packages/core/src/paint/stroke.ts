import { decodeFloat32, encodeFloat32 } from '../mesh/shape-keys';
import { blendTexel, bleedTexels, spaceNoise, type PaintBlend, type PaintPixels } from './pixels';
import type { SurfaceAtlas } from './surface';

/*
 * Brush strokes as data: the way of the brush over the surface, its size and pressure along it, and the
 * colour. Every program draws the same pixels from them. The way is a chain of straight pieces between
 * points; paint lies wherever the surface is nearer to it than the brush's radius, in space, on what faces
 * the brush: seams of the map do not matter, the other side of a thin wall stays clean.
 */

export interface PaintStroke {
  blend: PaintBlend;
  /** Linear RGB, 0 … 1. */
  color: [number, number, number];
  /** 0: soft from the middle, 1: a hard edge. */
  hardness: number;
  /** Uneven like chalk or a dry brush, 0 … 1. */
  grain?: number;
  /** Size of that unevenness in metres (without it: by the mean radius of the points). */
  cell?: number;
  /** Every point is a dab by itself: freckles, spatter. */
  dots?: boolean;
  /** Also mirrored at x = 0. */
  mirror?: boolean;
  /** Float32 per point: x, y, z (paint space), normal x, y, z, radius (metres), strength 0 … 1. */
  points: Uint8Array;
}

/** Numbers per point of a stroke. */
export const STROKE_POINT = 8;

export interface StrokePoint {
  at: readonly number[];
  normal: readonly number[];
  radius: number;
  strength: number;
}

export function packStrokePoints(points: readonly StrokePoint[]): Uint8Array {
  const out = new Float32Array(points.length * STROKE_POINT);
  points.forEach((p, i) => {
    out.set(
      [p.at[0]!, p.at[1]!, p.at[2]!, p.normal[0]!, p.normal[1]!, p.normal[2]!, p.radius, p.strength],
      i * 8,
    );
  });
  return encodeFloat32(out);
}

export function unpackStrokePoints(bytes: Uint8Array): StrokePoint[] {
  const f = decodeFloat32(bytes);
  const out: StrokePoint[] = [];
  for (let i = 0; i + STROKE_POINT <= f.length; i += STROKE_POINT)
    out.push({
      at: [f[i]!, f[i + 1]!, f[i + 2]!],
      normal: [f[i + 3]!, f[i + 4]!, f[i + 5]!],
      radius: f[i + 6]!,
      strength: f[i + 7]!,
    });
  return out;
}

/** Texels (places in the atlas's lists) that a brush touches, and how much of its paint each takes. */
export interface Coverage {
  index: Int32Array;
  amount: Float32Array;
}

/** What faces the brush: all that is not turned away, thinning out where it is. */
const FACING_NONE = -0.35;
const FACING_FULL = -0.05;

/** How much of the paint of a chain of points every texel takes: the most of any place on the way. */
export function strokeCoverage(
  atlas: SurfaceAtlas,
  points: Float32Array,
  stroke: Pick<PaintStroke, 'hardness' | 'grain' | 'cell' | 'dots'>,
  from = 0,
  to = points.length / STROKE_POINT,
): Coverage {
  const { ball, start, position: P } = atlas;
  const S = STROKE_POINT;
  const next = stroke.dots ? 0 : 1;
  const pieces = Math.max(1, to - from - next);
  const index: number[] = [];
  const amount: number[] = [];
  const near: number[] = [];
  let best = new Float64Array(1024);
  const hard = Math.min(1, Math.max(0, stroke.hardness));
  const grain = Math.min(1, Math.max(0, stroke.grain ?? 0));
  const reach = 1 / Math.max(1e-6, stroke.cell ?? meanRadius(points, from, to) * 0.6);
  const runs = runsOf(points, from, pieces, next, to);
  for (let t = 0; t + 1 < start.length; t++) {
    if (start[t] === start[t + 1]) continue;
    // the pieces that come near the triangle
    near.length = 0;
    const [bx, by, bz, br] = [ball[t * 4]!, ball[t * 4 + 1]!, ball[t * 4 + 2]!, ball[t * 4 + 3]!];
    for (let q = 0; q < runs.length; q += 4) {
      const [dx, dy, dz] = [runs[q]! - bx, runs[q + 1]! - by, runs[q + 2]! - bz];
      const all = runs[q + 3]! + br;
      if (dx * dx + dy * dy + dz * dz > all * all) continue;
      const last = Math.min(pieces, (q / 4 + 1) * RUN);
      for (let i = (q / 4) * RUN; i < last; i++) {
        const a = (from + i) * S;
        const b = Math.min(from + i + next, to - 1) * S;
        const r = Math.max(points[a + 6]!, points[b + 6]!) + br;
        if (distance2(points, a, b, bx, by, bz) < r * r) near.push(i);
      }
    }
    if (!near.length) continue;
    const first = start[t]!;
    const count = start[t + 1]! - first;
    if (best.length < count) best = new Float64Array(count);
    let low = count;
    let high = -1;
    for (const i of near) {
      const a = (from + i) * S;
      const b = Math.min(from + i + next, to - 1) * S;
      const rows = count > 64 ? rowsNear(atlas, t, points, a, b) : null;
      if (rows && !rows.length) continue;
      for (let q = 0; q < (rows ? rows.length : 2); q += 2) {
        const j0 = rows ? rows[q]! : 0;
        const j1 = rows ? rows[q + 1]! : count;
        for (let j = j0; j < j1; j++) {
          const v = cover(points, a, b, atlas, first + j, hard);
          if (!(v > best[j]!)) continue;
          best[j] = v;
          if (j < low) low = j;
          if (j > high) high = j;
        }
      }
    }
    for (let j = low; j <= high; j++) {
      let most = best[j]!;
      best[j] = 0;
      if (grain > 0 && most > 0) {
        const k = (first + j) * 3;
        const v = (most - grain * 1.1 * spaceNoise(P[k]!, P[k + 1]!, P[k + 2]!, reach * 5, 17)) / 0.25;
        const w = v <= 0 ? 0 : v >= 1 ? 1 : v * v * (3 - 2 * v);
        most *= 1 - grain + grain * w;
      }
      if (most > 0.001) {
        index.push(first + j);
        amount.push(Math.min(1, most));
      }
    }
  }
  return { index: Int32Array.from(index), amount: Float32Array.from(amount) };
}

/** Pieces of a stroke that are looked at together: far triangles are passed over at once. */
const RUN = 24;

/** The balls round every RUN pieces of a stroke: middle and radius. */
function runsOf(p: Float32Array, from: number, pieces: number, next: number, to: number): Float64Array {
  const out = new Float64Array(Math.ceil(pieces / RUN) * 4);
  for (let r = 0; r * RUN < pieces; r++) {
    const a = from + r * RUN;
    const b = Math.min(from + Math.min(pieces, (r + 1) * RUN) - 1 + next, to - 1);
    const lo = [Infinity, Infinity, Infinity];
    const hi = [-Infinity, -Infinity, -Infinity];
    let wide = 0;
    for (let i = a; i <= b; i++) {
      for (let k = 0; k < 3; k++) {
        lo[k] = Math.min(lo[k]!, p[i * STROKE_POINT + k]!);
        hi[k] = Math.max(hi[k]!, p[i * STROKE_POINT + k]!);
      }
      wide = Math.max(wide, p[i * STROKE_POINT + 6]!);
    }
    const half = [0, 1, 2].map((k) => (hi[k]! - lo[k]!) / 2);
    for (let k = 0; k < 3; k++) out[r * 4 + k] = lo[k]! + half[k]!;
    out[r * 4 + 3] =
      (Math.sqrt(half[0]! * half[0]! + half[1]! * half[1]! + half[2]! * half[2]!) + wide) * 1.0001 + 1e-6;
  }
  return out;
}

/** How much of the piece a … b of a stroke texel `k` of an atlas takes. */
function cover(
  points: Float32Array,
  a: number,
  b: number,
  atlas: SurfaceAtlas,
  k: number,
  hard: number,
): number {
  const { position: P, normal: N } = atlas;
  const x = P[k * 3]!;
  const y = P[k * 3 + 1]!;
  const z = P[k * 3 + 2]!;
  const s = along(points, a, b, x, y, z);
  const px = points[a]! + (points[b]! - points[a]!) * s - x;
  const py = points[a + 1]! + (points[b + 1]! - points[a + 1]!) * s - y;
  const pz = points[a + 2]! + (points[b + 2]! - points[a + 2]!) * s - z;
  const r = points[a + 6]! + (points[b + 6]! - points[a + 6]!) * s;
  const d2 = px * px + py * py + pz * pz;
  if (!(d2 < r * r)) return 0;
  const q = Math.sqrt(d2) / r;
  // (an edge is never harder than the texels can show)
  const soft = Math.max(1 - hard, Math.min(1, (1.4 * atlas.texel) / r));
  let v = (1 - q) / soft;
  v = v >= 1 ? 1 : v * v * (3 - 2 * v);
  const nx = points[a + 3]! + (points[b + 3]! - points[a + 3]!) * s;
  const ny = points[a + 4]! + (points[b + 4]! - points[a + 4]!) * s;
  const nz = points[a + 5]! + (points[b + 5]! - points[a + 5]!) * s;
  const l = Math.sqrt(nx * nx + ny * ny + nz * nz);
  if (l > 1e-6) {
    const facing = (nx * N[k * 3]! + ny * N[k * 3 + 1]! + nz * N[k * 3 + 2]!) / (127 * l);
    if (facing <= FACING_NONE) return 0;
    if (facing < FACING_FULL) v *= (facing - FACING_NONE) / (FACING_FULL - FACING_NONE);
  }
  return v * (points[a + 7]! + (points[b + 7]! - points[a + 7]!) * s);
}

/**
 * The runs of a triangle's texels (from, to: counted from its first) that a piece of a stroke can reach: the
 * box, on the map, round the piece's shadow on the triangle's plane. Null when the triangle has no plane.
 */
function rowsNear(
  atlas: SurfaceAtlas,
  t: number,
  points: Float32Array,
  a: number,
  b: number,
): number[] | null {
  const { corners: C, uv, size, texels, start } = atlas;
  const o = t * 9;
  const e = [C[o + 3]! - C[o]!, C[o + 4]! - C[o + 1]!, C[o + 5]! - C[o + 2]!] as const;
  const g = [C[o + 6]! - C[o]!, C[o + 7]! - C[o + 1]!, C[o + 8]! - C[o + 2]!] as const;
  const ee = e[0] * e[0] + e[1] * e[1] + e[2] * e[2];
  const gg = g[0] * g[0] + g[1] * g[1] + g[2] * g[2];
  const eg = e[0] * g[0] + e[1] * g[1] + e[2] * g[2];
  const det = ee * gg - eg * eg;
  if (!(det > 1e-12 * ee * gg)) return null;
  const u = t * 6;
  const box = [0, 0, 0, 0];
  for (let axis = 0; axis < 2; axis++) {
    // texel coordinate = at + grad · (place − corner), along the plane
    const sign = axis ? -size : size;
    const at = (axis ? 1 - uv[u + 1]! : uv[u]!) * size;
    const de = (uv[u + 2 + axis]! - uv[u + axis]!) * sign;
    const dg = (uv[u + 4 + axis]! - uv[u + axis]!) * sign;
    const p = (de * gg - dg * eg) / det;
    const q = (dg * ee - de * eg) / det;
    const G = [p * e[0] + q * g[0], p * e[1] + q * g[1], p * e[2] + q * g[2]] as const;
    const steep = Math.sqrt(G[0] * G[0] + G[1] * G[1] + G[2] * G[2]);
    let min = Infinity;
    let max = -Infinity;
    for (const i of [a, b]) {
      const c =
        at +
        G[0] * (points[i]! - C[o]!) +
        G[1] * (points[i + 1]! - C[o + 1]!) +
        G[2] * (points[i + 2]! - C[o + 2]!);
      const r = points[i + 6]! * steep + 1.5;
      min = Math.min(min, c - r);
      max = Math.max(max, c + r);
    }
    box[axis * 2] = Math.max(0, Math.floor(min));
    box[axis * 2 + 1] = Math.min(size - 1, Math.ceil(max));
  }
  const [x0, x1, y0, y1] = box as [number, number, number, number];
  const first = start[t]!;
  const end = start[t + 1]!;
  const seek = (value: number, from: number) => {
    let low = from;
    let high = end;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (texels[mid]! < value) low = mid + 1;
      else high = mid;
    }
    return low;
  };
  const out: number[] = [];
  let at = first;
  for (let y = Math.max(y0, Math.floor(texels[first]! / size)); y <= y1 && at < end && x0 <= x1; y++) {
    at = seek(y * size + x0, at);
    const to = seek(y * size + x1 + 1, at);
    if (to > at) out.push(at - first, to - first);
    at = to;
  }
  return out;
}

function meanRadius(p: Float32Array, from: number, to: number): number {
  let sum = 0;
  for (let i = from; i < to; i++) sum += p[i * STROKE_POINT + 6]!;
  return sum / Math.max(1, to - from);
}

/** Where on the piece a … b (0 … 1) a point is nearest. */
function along(p: Float32Array, a: number, b: number, x: number, y: number, z: number): number {
  const ux = p[b]! - p[a]!;
  const uy = p[b + 1]! - p[a + 1]!;
  const uz = p[b + 2]! - p[a + 2]!;
  const l = ux * ux + uy * uy + uz * uz;
  if (!(l > 0)) return 0;
  const s = ((x - p[a]!) * ux + (y - p[a + 1]!) * uy + (z - p[a + 2]!) * uz) / l;
  return s < 0 ? 0 : s > 1 ? 1 : s;
}

function distance2(p: Float32Array, a: number, b: number, x: number, y: number, z: number): number {
  const s = along(p, a, b, x, y, z);
  const dx = p[a]! + (p[b]! - p[a]!) * s - x;
  const dy = p[a + 1]! + (p[b + 1]! - p[a + 1]!) * s - y;
  const dz = p[a + 2]! + (p[b + 2]! - p[a + 2]!) * s - z;
  return dx * dx + dy * dy + dz * dz;
}

/** A stroke's points as numbers, mirrored at x = 0 when asked. */
function pointsOf(stroke: PaintStroke, mirrored: boolean): Float32Array {
  const p = decodeFloat32(stroke.points);
  if (!mirrored) return p;
  const out = Float32Array.from(p);
  for (let i = 0; i < out.length; i += STROKE_POINT) {
    out[i] = -out[i]!;
    out[i + 3] = -out[i + 3]!;
  }
  return out;
}

/**
 * Draws a stroke on a painting (in place); `touched` is told the places in the atlas's lists that change. The colours at the islands' edges must have been carried over
 * them (`bleedPaint`) before SOFTEN and SMEAR, which read their neighbours; both leave them so.
 */
export function drawStroke(
  p: PaintPixels,
  atlas: SurfaceAtlas,
  stroke: PaintStroke,
  touched?: (index: Int32Array) => void,
): void {
  if (stroke.points.byteLength < STROKE_POINT * 4) return;
  const ways = stroke.mirror ? [pointsOf(stroke, false), pointsOf(stroke, true)] : [pointsOf(stroke, false)];
  if (stroke.blend === 'SMEAR' || stroke.blend === 'SOFTEN') {
    // (point by point on both sides, as it was drawn)
    for (let i = 0; i < ways[0]!.length / STROKE_POINT; i++)
      for (const way of ways) walkBrush(p, atlas, way, i, i + 1, stroke, touched);
    return;
  }
  const covers = ways.map((w) => strokeCoverage(atlas, w, stroke));
  // (where the two halves of a mirrored stroke meet, paint lies once)
  const most = new Map<number, number>();
  const [first, second] = covers;
  if (second) second.index.forEach((k, i) => most.set(k, second.amount[i]!));
  const merged: Coverage = second
    ? {
        index: first!.index,
        amount: first!.amount.map((a, i) => Math.max(a, most.get(first!.index[i]!) ?? 0)),
      }
    : first!;
  if (second) for (const k of first!.index) most.delete(k);
  const rest: Coverage = { index: Int32Array.from(most.keys()), amount: Float32Array.from(most.values()) };
  for (const c of [merged, rest]) {
    layOn(p, atlas, c, stroke.blend, stroke.color);
    touched?.(c.index);
  }
}

/** Lays one colour on by a coverage. */
export function layOn(
  p: PaintPixels,
  atlas: Pick<SurfaceAtlas, 'texels'>,
  c: Coverage,
  blend: 'MIX' | 'MULTIPLY' | 'LIGHTEN' | 'ERASE',
  color: readonly number[],
): void {
  for (let i = 0; i < c.index.length; i++)
    blendTexel(p, atlas.texels[c.index[i]!]!, blend, color[0]!, color[1]!, color[2]!, c.amount[i]!);
}

/** Colours at a place between texels (x, y in texels), into `out`. */
function sample(p: PaintPixels, x: number, y: number, out: Float64Array): void {
  const s = p.size;
  const fx = Math.min(s - 1, Math.max(0, x - 0.5));
  const fy = Math.min(s - 1, Math.max(0, y - 0.5));
  const ix = Math.min(s - 2, Math.floor(fx));
  const iy = Math.min(s - 2, Math.floor(fy));
  const u = fx - ix;
  const v = fy - iy;
  const a = (iy * s + ix) * 3;
  const b = a + s * 3;
  for (let k = 0; k < 6; k++) {
    const f = k < 3 ? p.keep : p.add;
    const j = k % 3;
    out[k] =
      (f[a + j]! * (1 - u) + f[a + 3 + j]! * u) * (1 - v) + (f[b + j]! * (1 - u) + f[b + 3 + j]! * u) * v;
  }
}

/** Distance between dabs that move colours, in radii. */
const DAB_STEP = 0.25;

/**
 * Takes a brush that moves colours (SMEAR, SOFTEN) from point `from` to point `to` − 1 of its way, dab by dab:
 * going over a place again does more. The first point of a way is a dab by itself. `touched` is told the
 * places in the atlas's lists that a dab changed.
 */
export function walkBrush(
  p: PaintPixels,
  atlas: SurfaceAtlas,
  way: Float32Array,
  from: number,
  to: number,
  stroke: Pick<PaintStroke, 'blend' | 'hardness' | 'grain' | 'cell'>,
  touched?: (index: Int32Array) => void,
): void {
  const S = STROKE_POINT;
  const dab = (at: Float32Array, move: readonly number[], share: number) => {
    const c = strokeCoverage(atlas, at, stroke);
    if (!c.index.length) return;
    if (stroke.blend === 'SMEAR') drag(p, atlas, c, move);
    else soften(p, atlas, c, at[6]!, share);
    bleedTexels(p, atlas, c.index);
    touched?.(c.index);
  };
  if (stroke.blend === 'SOFTEN' && from === 0) dab(way.slice(0, S), [0, 0, 0], 1);
  for (let i = Math.max(0, from - 1); i + 1 < to; i++) {
    const a = way.subarray(i * S, i * S + S);
    const b = way.subarray((i + 1) * S, (i + 2) * S);
    // (the brush was lifted between them)
    if (!(a[6]! > 0) || !(b[6]! > 0)) continue;
    const d = [0, 1, 2].map((k) => b[k]! - a[k]!);
    const far = Math.sqrt(d[0]! ** 2 + d[1]! ** 2 + d[2]! ** 2) / (DAB_STEP * Math.min(a[6]!, b[6]!));
    const steps = Math.max(1, Math.min(64, Math.ceil(far)));
    const move = d.map((x) => x / steps);
    for (let j = 0; j < steps; j++) {
      const t = (j + 1) / steps;
      dab(
        a.map((v, k) => v + (b[k]! - v) * t),
        move,
        Math.min(1, far / steps),
      );
    }
  }
}

/** One dab that evens colours out with those around them. */
function soften(p: PaintPixels, atlas: SurfaceAtlas, c: Coverage, radius: number, share: number): void {
  const s = p.size;
  // (as wide as a part of the brush, at most what runs over the edges)
  const step = Math.min(4, Math.max(1, Math.round((radius * 0.12) / atlas.texel)));
  const next = new Float32Array(c.index.length * 6);
  for (let i = 0; i < c.index.length; i++) {
    const at = atlas.texels[c.index[i]!]!;
    const x = at % s;
    const y = (at - x) / s;
    for (let q = 0; q < 9; q++) {
      const nx = Math.min(s - 1, Math.max(0, x + ((q % 3) - 1) * step));
      const ny = Math.min(s - 1, Math.max(0, y + (Math.floor(q / 3) - 1) * step));
      const o = (ny * s + nx) * 3;
      for (let k = 0; k < 3; k++) {
        next[i * 6 + k]! += p.keep[o + k]!;
        next[i * 6 + 3 + k]! += p.add[o + k]!;
      }
    }
  }
  for (let i = 0; i < c.index.length; i++)
    mixIn(p, atlas.texels[c.index[i]!]! * 3, next, i * 6, 1 / 9, c.amount[i]! * share);
}

/** One dab that takes the colours a step along. */
function drag(p: PaintPixels, atlas: SurfaceAtlas, c: Coverage, d: readonly number[]): void {
  const s = p.size;
  const out = new Float64Array(6);
  const next = new Float32Array(c.index.length * 6);
  for (let q = 0; q < c.index.length; q++) {
    const k = c.index[q]!;
    const at = atlas.texels[k]!;
    const [du, dv] = onMap(atlas, atlas.tri[k]!, d[0]!, d[1]!, d[2]!);
    sample(p, (at % s) + 0.5 - du * s, Math.floor(at / s) + 0.5 + dv * s, out);
    next.set(out, q * 6);
  }
  for (let q = 0; q < c.index.length; q++)
    mixIn(p, atlas.texels[c.index[q]!]! * 3, next, q * 6, 1, c.amount[q]!);
}

/** Takes a texel towards six values (keep, add) × f. */
function mixIn(p: PaintPixels, o: number, from: Float32Array, i: number, f: number, amount: number): void {
  for (let k = 0; k < 3; k++) {
    p.keep[o + k] = p.keep[o + k]! * (1 - amount) + from[i + k]! * f * amount + 0.5;
    p.add[o + k] = p.add[o + k]! * (1 - amount) + from[i + 3 + k]! * f * amount + 0.5;
  }
}

/** A step in space as a step on the map, on one triangle. */
function onMap(atlas: SurfaceAtlas, t: number, x: number, y: number, z: number): [number, number] {
  const C = atlas.corners;
  const o = t * 9;
  const e = [C[o + 3]! - C[o]!, C[o + 4]! - C[o + 1]!, C[o + 5]! - C[o + 2]!];
  const g = [C[o + 6]! - C[o]!, C[o + 7]! - C[o + 1]!, C[o + 8]! - C[o + 2]!];
  const ee = e[0]! ** 2 + e[1]! ** 2 + e[2]! ** 2;
  const gg = g[0]! ** 2 + g[1]! ** 2 + g[2]! ** 2;
  const eg = e[0]! * g[0]! + e[1]! * g[1]! + e[2]! * g[2]!;
  const det = ee * gg - eg * eg;
  if (!(det > 0)) return [0, 0];
  const de = x * e[0]! + y * e[1]! + z * e[2]!;
  const dg = x * g[0]! + y * g[1]! + z * g[2]!;
  const a = (de * gg - dg * eg) / det;
  const b = (dg * ee - de * eg) / det;
  const U = atlas.uv;
  const q = t * 6;
  return [
    a * (U[q + 2]! - U[q]!) + b * (U[q + 4]! - U[q]!),
    a * (U[q + 3]! - U[q + 1]!) + b * (U[q + 5]! - U[q + 1]!),
  ];
}
