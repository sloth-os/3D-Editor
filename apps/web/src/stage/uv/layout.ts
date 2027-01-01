import { triangulateFaceCorners, uvIslands, type MeshData, type Vec3 } from '@3d-editor/core';

/*
 * A UV map as the editor handles it: what lies where, which faces belong together, how much each is drawn
 * out, and the box with handles round what is chosen. u goes right, v up, both 0 … 1 in the picture.
 */

export type UV = [number, number];
export type FaceUVs = readonly (readonly number[])[];
export type Box = [number, number, number, number];

export interface Islands {
  /** Faces of every island. */
  list: number[][];
  /** The island of every face. */
  of: Int32Array;
}

const islands = new WeakMap<MeshData, Islands>();

export function islandsOf(mesh: MeshData): Islands {
  let r = islands.get(mesh);
  if (!r) {
    const list = uvIslands(mesh);
    const of = new Int32Array(mesh.faces.length).fill(-1);
    list.forEach((faces, i) => {
      for (const f of faces) of[f] = i;
    });
    islands.set(mesh, (r = { list, of }));
  }
  return r;
}

function inside(c: readonly number[], u: number, v: number): boolean {
  let on = false;
  for (let i = 0, j = c.length - 2; i < c.length; j = i, i += 2) {
    const [x, y, p, q] = [c[i], c[i + 1], c[j], c[j + 1]];
    if (y > v !== q > v && u < ((p - x) * (v - y)) / (q - y) + x) on = !on;
  }
  return on;
}

/**
 * The face at a place of the map, or beside it by no more than `reach` (a line between two faces belongs to
 * one of them); of several that lie over each other the next one after `last`.
 */
export function faceAt(uvs: FaceUVs, u: number, v: number, last = -1, reach = 0): number {
  const hit = faceUnder(uvs, u, v, last);
  if (hit >= 0 || !reach) return hit;
  for (const [x, y] of [
    [1, 0.7],
    [-1, 0.7],
    [0.7, -1],
    [-0.7, -1],
  ]) {
    const f = faceUnder(uvs, u + x * reach, v + y * reach, last);
    if (f >= 0) return f;
  }
  return -1;
}

function faceUnder(uvs: FaceUVs, u: number, v: number, last: number): number {
  let first = -1;
  for (let f = 0; f < uvs.length; f++) {
    if (!inside(uvs[f], u, v)) continue;
    if (f > last) return f;
    if (first < 0) first = f;
  }
  return first;
}

/** The faces with a corner in a box, or whose middle lies in it. */
export function facesIn(uvs: FaceUVs, b: Box): number[] {
  const out: number[] = [];
  uvs.forEach((c, f) => {
    let [mu, mv] = [0, 0];
    let hit = false;
    for (let i = 0; i < c.length; i += 2) {
      mu += c[i];
      mv += c[i + 1];
      if (c[i] >= b[0] && c[i] <= b[2] && c[i + 1] >= b[1] && c[i + 1] <= b[3]) hit = true;
    }
    const n = c.length / 2;
    if (hit || (mu / n >= b[0] && mu / n <= b[2] && mv / n >= b[1] && mv / n <= b[3])) out.push(f);
  });
  return out;
}

/** Every face of the islands that these faces lie on. */
export function wholeIslands(mesh: MeshData, faces: Iterable<number>): number[] {
  const { list, of } = islandsOf(mesh);
  const some = new Set<number>();
  for (const f of faces) if (of[f] >= 0) some.add(of[f]);
  return [...some].sort((a, b) => a - b).flatMap((i) => list[i]);
}

/**
 * How much larger (above 0) or smaller (below 0) each face is on the map than the surface asks for, as the
 * power of two of the length: 0 fits the rest of the map, 1 has twice the texels, −1 half of them. A face
 * drawn out in one direction only counts by the direction that is worse.
 */
export function stretchOf(mesh: MeshData, scale: Readonly<Vec3>): Float32Array {
  const uvs = mesh.uvs;
  const n = mesh.faces.length;
  const out = new Float32Array(n);
  if (!uvs) return out;
  const P = mesh.positions;
  const low = new Float64Array(n);
  const high = new Float64Array(n);
  let [area, flat] = [0, 0];
  for (let f = 0; f < n; f++) {
    const loop = mesh.faces[f];
    const c = uvs[f];
    let [lo, hi] = [Infinity, 0];
    const t = triangulateFaceCorners(mesh, f);
    for (let k = 0; k + 2 < t.length; k += 3) {
      const [i, a, b] = [t[k], t[k + 1], t[k + 2]];
      const side = (j: number) => [0, 1, 2].map((d) => (P[loop[j] * 3 + d] - P[loop[i] * 3 + d]) * scale[d]);
      const [p, q] = [side(a), side(b)];
      const len = Math.hypot(...p) || 1e-12;
      const x = (p[0] * q[0] + p[1] * q[1] + p[2] * q[2]) / len;
      const y = Math.sqrt(Math.max(1e-24, q[0] ** 2 + q[1] ** 2 + q[2] ** 2 - x * x));
      // the flat triangle (0,0) (len,0) (x,y) → the map: J = [u; v] per metre
      const [u1, v1] = [c[a * 2] - c[i * 2], c[a * 2 + 1] - c[i * 2 + 1]];
      const [u2, v2] = [c[b * 2] - c[i * 2], c[b * 2 + 1] - c[i * 2 + 1]];
      const [ux, vx] = [u1 / len, v1 / len];
      const [uy, vy] = [(u2 - ux * x) / y, (v2 - vx * x) / y];
      const e = ux * ux + vx * vx + uy * uy + vy * vy;
      const det = Math.abs(ux * vy - uy * vx);
      const root = Math.sqrt(Math.max(0, e * e - 4 * det * det));
      hi = Math.max(hi, Math.sqrt((e + root) / 2));
      lo = Math.min(lo, Math.sqrt(Math.max(0, (e - root) / 2)));
      area += (len * y) / 2;
      flat += (det * len * y) / 2;
    }
    low[f] = lo;
    high[f] = hi;
  }
  const mean = Math.sqrt(flat / (area || 1)) || 1;
  for (let f = 0; f < n; f++) {
    const a = Math.log2(Math.max(high[f], 1e-9) / mean);
    const b = Math.log2(Math.max(low[f], 1e-9) / mean);
    out[f] = Math.max(-3, Math.min(3, Math.abs(a) > Math.abs(b) ? a : b));
  }
  return out;
}

/** Blue where the map gives a face too little room, green where it fits, red where it gives too much. */
export function stretchColour(x: number): string {
  const t = Math.max(-1, Math.min(1, x / 1.5));
  const [c, far] = [t < 0 ? [60, 110, 230] : [225, 60, 50], Math.abs(t)];
  const mid = [70, 165, 95];
  return `rgb(${mid.map((m, i) => Math.round(m + (c[i] - m) * Math.sqrt(far))).join()})`;
}

// ------------------------------------------------------------------ moving

export type UVKind = 'move' | 'rotate' | 'scale';

/** What a gesture has come to: about its pivot first scaled and turned, then moved. */
export interface UVGesture {
  move: UV;
  rotate: number;
  scale: UV;
}
export const STILL: Readonly<UVGesture> = { move: [0, 0], rotate: 0, scale: [1, 1] };

/** From a movement of the pointer (places of the map) to what it does. */
export function gesture(
  kind: UVKind,
  pivot: Readonly<UV>,
  from: Readonly<UV>,
  to: Readonly<UV>,
  o: { axis?: 'U' | 'V' | null; snap?: boolean; fine?: boolean; typed?: number | null } = {},
): UVGesture {
  const { axis, typed } = o;
  const slow = o.fine ? 0.1 : 1;
  const snap = (x: number, step: number) => (o.snap ? Math.round(x / step) * step : x);
  if (kind === 'move') {
    const d = [0, 1].map((i) => snap((to[i] - from[i]) * slow, 1 / 32)) as UV;
    if (typed != null) return { ...STILL, move: axis === 'V' ? [0, typed] : [typed, 0] };
    return { ...STILL, move: [axis === 'V' ? 0 : d[0], axis === 'U' ? 0 : d[1]] };
  }
  const a = [from[0] - pivot[0], from[1] - pivot[1]];
  const b = [to[0] - pivot[0], to[1] - pivot[1]];
  if (kind === 'rotate') {
    if (typed != null) return { ...STILL, rotate: (typed * Math.PI) / 180 };
    const turn = Math.atan2(a[0] * b[1] - a[1] * b[0], a[0] * b[0] + a[1] * b[1]) * slow;
    return { ...STILL, rotate: snap(turn, Math.PI / 12) };
  }
  const far = Math.hypot(a[0], a[1]) || 1e-6;
  const s = typed ?? snap(1 + (Math.hypot(b[0], b[1]) / far - 1) * slow, 0.1);
  const k = Math.max(1e-3, Math.abs(s)) * (s < 0 ? -1 : 1);
  return { ...STILL, scale: [axis === 'V' ? 1 : k, axis === 'U' ? 1 : k] };
}

/** The gesture as a matrix of the map: [a, b, c, d, e, f] of u' = a u + c v + e, v' = b u + d v + f. */
export function matrixOf(
  g: Readonly<UVGesture>,
  p: Readonly<UV>,
): [number, number, number, number, number, number] {
  const [c, s] = [Math.cos(g.rotate), Math.sin(g.rotate)];
  const [a, b] = [c * g.scale[0], s * g.scale[0]];
  const [k, d] = [-s * g.scale[1], c * g.scale[1]];
  return [a, b, k, d, p[0] - a * p[0] - k * p[1] + g.move[0], p[1] - b * p[0] - d * p[1] + g.move[1]];
}

export const isStill = (g: Readonly<UVGesture>): boolean =>
  g.move[0] === 0 && g.move[1] === 0 && g.rotate === 0 && g.scale[0] === 1 && g.scale[1] === 1;
