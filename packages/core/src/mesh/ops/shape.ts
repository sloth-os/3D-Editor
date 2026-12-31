import type { Vec3 } from '../../math/types';
import type { MeshData } from '../types';
import { vertexCount } from '../types';
import type { MeshSelection } from '../selection';
import { faceNormalRaw } from '../normals';

/*
 * Moves of single vertices for the shaping transforms. Each is a function of the place of a vertex in the
 * world; operators/mesh-shape.ts applies it to the selection, with proportional editing.
 */

export type VertexShape = (p: Vec3, v: number) => Vec3;

/**
 * The directions in which shrink/fatten moves the vertices: the normal of the selected faces at a vertex,
 * or of all faces there when none is selected. With `even` they are longer at corners, so that faces move
 * by the same distance.
 */
export function fattenDirections(m: MeshData, sel: MeshSelection, even: boolean): Float64Array {
  const n = vertexCount(m);
  const out = new Float64Array(n * 3);
  const some = new Float64Array(n * 3);
  const picked = new Uint8Array(n);
  const units: Vec3[] = [];
  m.faces.forEach((face, f) => {
    const r = faceNormalRaw(m, f);
    const l = Math.hypot(...r) || 1;
    units.push([r[0] / l, r[1] / l, r[2] / l]);
    const mine = sel.faces.has(f);
    face.forEach((v, i) => {
      const w = cornerAngle(m, face, i);
      for (let k = 0; k < 3; k++) out[v * 3 + k] += (r[k] / l) * w;
      if (!mine) return;
      picked[v] = 1;
      for (let k = 0; k < 3; k++) some[v * 3 + k] += (r[k] / l) * w;
    });
  });
  for (let v = 0; v < n; v++) {
    const from = picked[v] ? some : out;
    const l = Math.hypot(from[v * 3], from[v * 3 + 1], from[v * 3 + 2]);
    for (let k = 0; k < 3; k++) out[v * 3 + k] = l > 1e-12 ? from[v * 3 + k] / l : 0;
  }
  if (!even) return out;
  const sum = new Float64Array(n);
  const count = new Float64Array(n);
  m.faces.forEach((face, f) => {
    face.forEach((v, i) => {
      if (picked[v] && !sel.faces.has(f)) return;
      const u = units[f];
      const w = cornerAngle(m, face, i);
      sum[v] += w * (u[0] * out[v * 3] + u[1] * out[v * 3 + 1] + u[2] * out[v * 3 + 2]);
      count[v] += w;
    });
  });
  for (let v = 0; v < n; v++) {
    const s = count[v] ? 1 / Math.max(0.2, sum[v] / count[v]) : 1;
    for (let k = 0; k < 3; k++) out[v * 3 + k] *= s;
  }
  return out;
}

function cornerAngle(m: MeshData, face: readonly number[], i: number): number {
  const p = m.positions;
  const v = face[i] * 3;
  const a = face[(i + 1) % face.length] * 3;
  const b = face[(i + face.length - 1) % face.length] * 3;
  const x = [p[a] - p[v], p[a + 1] - p[v + 1], p[a + 2] - p[v + 2]];
  const y = [p[b] - p[v], p[b + 1] - p[v + 1], p[b + 2] - p[v + 2]];
  const l = Math.hypot(...x) * Math.hypot(...y);
  if (!(l > 0)) return 0;
  return Math.acos(Math.max(-1, Math.min(1, (x[0] * y[0] + x[1] * y[1] + x[2] * y[2]) / l)));
}

/** Away from the pivot (towards it with a negative distance, no farther than it). */
export function pushPull(pivot: Vec3, distance: number): VertexShape {
  return (p) => {
    const d: Vec3 = [p[0] - pivot[0], p[1] - pivot[1], p[2] - pivot[2]];
    const l = Math.hypot(...d);
    if (!(l > 1e-9)) return p;
    const s = Math.max(0, l + distance) / l;
    return [pivot[0] + d[0] * s, pivot[1] + d[1] * s, pivot[2] + d[2] * s];
  };
}

/** Towards a ball around the pivot with the mean distance of `points` as radius. */
export function toSphere(pivot: Vec3, points: readonly Vec3[], factor: number, radius?: number): VertexShape {
  const mean =
    points.reduce((s, p) => s + Math.hypot(p[0] - pivot[0], p[1] - pivot[1], p[2] - pivot[2]), 0) /
    (points.length || 1);
  const r = radius ?? mean;
  return (p) => {
    const d: Vec3 = [p[0] - pivot[0], p[1] - pivot[1], p[2] - pivot[2]];
    const l = Math.hypot(...d);
    if (!(l > 1e-9)) return p;
    const s = 1 + (r / l - 1) * factor;
    return [pivot[0] + d[0] * s, pivot[1] + d[1] * s, pivot[2] + d[2] * s];
  };
}

/** Moves along `axis` by `value` for every unit of distance from the pivot along `ortho`. */
export function shear(pivot: Vec3, axis: Vec3, ortho: Vec3, value: number): VertexShape {
  return (p) => {
    const h =
      ((p[0] - pivot[0]) * ortho[0] + (p[1] - pivot[1]) * ortho[1] + (p[2] - pivot[2]) * ortho[2]) * value;
    return [p[0] + axis[0] * h, p[1] + axis[1] * h, p[2] + axis[2] * h];
  };
}

export interface BendOptions {
  /** The way the bent piece runs, and the way it is bent to (unit, at right angles). */
  along: Vec3;
  toward: Vec3;
  /** Turn of the far end (radians). */
  angle: number;
  /** Where the bend begins and ends, measured along `along`. */
  from: number;
  to: number;
  /** The line that keeps its length, measured along `toward`. */
  neutral: number;
}

/** Bends a stretch into an arc; what lies beyond its end goes on straight. */
export function bend(o: BendOptions): VertexShape {
  const length = o.to - o.from;
  return (p) => {
    const s = p[0] * o.along[0] + p[1] * o.along[1] + p[2] * o.along[2];
    const h = p[0] * o.toward[0] + p[1] * o.toward[1] + p[2] * o.toward[2] - o.neutral;
    if (s <= o.from || Math.abs(o.angle) < 1e-9 || !(length > 0)) return p;
    const inside = Math.min(s, o.to) - o.from;
    const beyond = Math.max(0, s - o.to);
    const a = (o.angle * inside) / length;
    const r = length / o.angle;
    const [sin, cos] = [Math.sin(a), Math.cos(a)];
    const ds = o.from + (r - h) * sin + beyond * cos - s;
    const dh = r - (r - h) * cos + beyond * sin - h;
    return [0, 1, 2].map((k) => p[k] + o.along[k] * ds + o.toward[k] * dh) as Vec3;
  };
}

/** A value of −1…1 from whole numbers, the same on every machine. */
function noise(a: number, b: number, c: number): number {
  let h =
    Math.imul(a ^ 0x9e3779b9, 0x85ebca6b) ^
    Math.imul(b + 0x7f4a7c15, 0xc2b2ae35) ^
    Math.imul(c + 1, 0x27d4eb2f);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return ((h ^ (h >>> 16)) >>> 0) / 2147483648 - 1;
}

/**
 * Random moves up to `offset`: `uniform` 0 gives every length from none to all, 1 the same length to all;
 * `normal` 0 any direction, 1 along the normal.
 */
export function randomMoves(
  offset: number,
  uniform: number,
  normal: number,
  seed: number,
  normalOf: (v: number) => Vec3,
): VertexShape {
  return (p, v) => {
    // a point in a ball, by trying: the hash gives as many as are needed
    let d: Vec3 = [0, 0, 1];
    for (let i = 0; i < 16; i++) {
      d = [noise(v, seed, i * 4), noise(v, seed, i * 4 + 1), noise(v, seed, i * 4 + 2)];
      const l = Math.hypot(...d);
      if (l <= 1 && l > 1e-3) {
        d = [d[0] / l, d[1] / l, d[2] / l];
        break;
      }
    }
    const length = offset * (uniform + (1 - uniform) * (noise(v, seed, 97) * 0.5 + 0.5));
    const n = normalOf(v);
    const s = d[0] * n[0] + d[1] * n[1] + d[2] * n[2] < 0 ? -1 : 1;
    const w = d.map((x, k) => x + (n[k] * s - x) * normal);
    const l = Math.hypot(...w) || 1;
    return [p[0] + (w[0] / l) * length, p[1] + (w[1] / l) * length, p[2] + (w[2] / l) * length];
  };
}
