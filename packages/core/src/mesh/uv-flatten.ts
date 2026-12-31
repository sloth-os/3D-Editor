import { SparseLDL, nestedDissectionOrder } from '../armature/sparse';

/*
 * Flattening one chart of a surface (a disc: one border, no holes): a least-squares conformal map, which
 * keeps the angles, then a few as-rigid-as-possible steps, which give up a little of them to keep the
 * sizes. Coordinates come out in the unit of the positions (metres), counter-clockwise like the faces.
 */

/** Triangles of a chart on vertices of their own (a vertex on a cut is there once for each side). */
export interface FlatChart {
  /** xyz per vertex. */
  positions: Float64Array;
  /** Three vertices per triangle, counter-clockwise. */
  tris: Int32Array;
}

/** How a triangle is drawn out: its scales along and across the direction of the greatest stretch. */
export interface Stretch {
  /** Largest and smallest scale per triangle (1 = true size). */
  max: Float64Array;
  min: Float64Array;
  /** Area on the surface per triangle. */
  area: Float64Array;
  /** Triangles that came out turned over. */
  flipped: number;
}

/** Local plane coordinates of every triangle: corner 0 at the origin, corner 1 at (x1, 0), corner 2 at (x2, y2). */
function planeCoords(c: FlatChart): Float64Array {
  const { positions: P, tris: T } = c;
  const out = new Float64Array(T.length);
  for (let t = 0; t < T.length; t += 3) {
    const a = T[t]! * 3;
    const b = T[t + 1]! * 3;
    const d = T[t + 2]! * 3;
    const ux = P[b]! - P[a]!;
    const uy = P[b + 1]! - P[a + 1]!;
    const uz = P[b + 2]! - P[a + 2]!;
    const vx = P[d]! - P[a]!;
    const vy = P[d + 1]! - P[a + 1]!;
    const vz = P[d + 2]! - P[a + 2]!;
    const l = Math.sqrt(ux * ux + uy * uy + uz * uz);
    if (!(l > 0)) continue;
    const x2 = (ux * vx + uy * vy + uz * vz) / l;
    const nx = uy * vz - uz * vy;
    const ny = uz * vx - ux * vz;
    const nz = ux * vy - uy * vx;
    out[t] = l;
    out[t + 1] = x2;
    out[t + 2] = Math.sqrt(nx * nx + ny * ny + nz * nz) / l;
  }
  return out;
}

/** Half cotangents of the corners of every triangle (opposite to the edges 12, 20, 01). */
function cotangents(plane: Float64Array): Float64Array {
  const out = new Float64Array(plane.length);
  for (let t = 0; t < plane.length; t += 3) {
    const x1 = plane[t]!;
    const x2 = plane[t + 1]!;
    // (a sliver is taken for a little thicker than it is)
    const y2 = Math.max(plane[t + 2]!, 1e-4 * x1);
    if (!(x1 > 0)) continue;
    const twice = x1 * y2;
    const l02 = x2 * x2 + y2 * y2;
    out[t] = (0.5 * (x1 * x2)) / twice;
    out[t + 1] = (0.5 * (x1 * x1 - x1 * x2)) / twice;
    out[t + 2] = (0.5 * (l02 - x1 * x2)) / twice;
  }
  return out;
}

/** Rows of a symmetric matrix, summed up entry by entry. */
class Rows {
  private readonly at: Map<number, number>[];
  readonly diag: Float64Array;
  constructor(readonly n: number) {
    this.at = Array.from({ length: n }, () => new Map());
    this.diag = new Float64Array(n);
  }
  add(i: number, j: number, v: number): void {
    if (i === j) {
      this.diag[i]! += v;
      return;
    }
    this.at[i]!.set(j, (this.at[i]!.get(j) ?? 0) + v);
    this.at[j]!.set(i, (this.at[j]!.get(i) ?? 0) + v);
  }
  factor(positions: Float64Array): SparseLDL | null {
    const rowStart = new Int32Array(this.n + 1);
    for (let i = 0; i < this.n; i++) rowStart[i + 1] = rowStart[i]! + this.at[i]!.size;
    const cols = new Int32Array(rowStart[this.n]!);
    const vals = new Float64Array(rowStart[this.n]!);
    let o = 0;
    for (const row of this.at)
      for (const [j, v] of row) {
        cols[o] = j;
        vals[o++] = v;
      }
    const m = { rowStart, cols, vals, diag: this.diag };
    return SparseLDL.factor(m, nestedDissectionOrder(m, positions, this.n));
  }
}

/** Directed edges that one triangle alone uses: the border, with the surface on its left. */
export function borderEdges(tris: Int32Array, vertices: number): [number, number][] {
  const seen = new Set<number>();
  for (let t = 0; t < tris.length; t += 3)
    for (let k = 0; k < 3; k++) seen.add(tris[t + k]! * vertices + tris[t + ((k + 1) % 3)]!);
  const out: [number, number][] = [];
  for (const e of seen) {
    const a = Math.floor(e / vertices);
    const b = e % vertices;
    if (!seen.has(b * vertices + a)) out.push([a, b]);
  }
  return out;
}

/** Two vertices of the border that lie far apart. */
function farPair(P: Float64Array, verts: number[]): [number, number] {
  const far = (from: number) => {
    let best = from;
    let d = -1;
    for (const v of verts) {
      const x = P[v * 3]! - P[from * 3]!;
      const y = P[v * 3 + 1]! - P[from * 3 + 1]!;
      const z = P[v * 3 + 2]! - P[from * 3 + 2]!;
      const l = x * x + y * y + z * z;
      if (l > d) {
        d = l;
        best = v;
      }
    }
    return best;
  };
  const a = far(verts[0]!);
  const b = far(a);
  return [a, b];
}

/**
 * The least-squares conformal map of a chart, scaled to its true area: u, v per vertex; null when the
 * equations cannot be solved.
 *
 * Its energy is the Dirichlet energy of both coordinates less the area they enclose: the cotangent
 * matrix in u and in v, coupled along the border only.
 */
export function conformalMap(c: FlatChart): Float64Array | null {
  const n = c.positions.length / 3;
  const T = c.tris;
  const border = borderEdges(T, n);
  if (!border.length) return null;
  const cot = cotangents(planeCoords(c));
  const [p0, p1] = farPair(
    c.positions,
    border.map((e) => e[0]),
  );
  if (p0 === p1) return null;
  // unknowns: u then v of every vertex that is not held
  const slot = new Int32Array(n).fill(-1);
  let free = 0;
  for (let v = 0; v < n; v++) if (v !== p0 && v !== p1) slot[v] = free++;
  const held = new Map([
    [p0, [0, 0]],
    [p1, [Math.hypot(...[0, 1, 2].map((k) => c.positions[p1 * 3 + k]! - c.positions[p0 * 3 + k]!)), 0]],
  ]);
  const M = new Rows(free * 2);
  const rhs = new Float64Array(free * 2);
  /** Adds w·x_i·x_j to the energy's matrix, x being coordinate ci of vertex i and cj of vertex j. */
  const couple = (i: number, ci: number, j: number, cj: number, w: number) => {
    const a = slot[i]!;
    const b = slot[j]!;
    if (a >= 0 && b >= 0) M.add(a + ci * free, b + cj * free, w);
    else if (a >= 0) rhs[a + ci * free]! -= w * held.get(j)![cj]!;
    else if (b >= 0) rhs[b + cj * free]! -= w * held.get(i)![ci]!;
  };
  for (let t = 0; t < T.length; t += 3)
    for (let k = 0; k < 3; k++) {
      const i = T[t + ((k + 1) % 3)]!;
      const j = T[t + ((k + 2) % 3)]!;
      const w = cot[t + k]!;
      for (let d = 0; d < 2; d++) {
        if (slot[i]! >= 0) M.diag[slot[i]! + d * free]! += w;
        if (slot[j]! >= 0) M.diag[slot[j]! + d * free]! += w;
        couple(i, d, j, d, -w);
      }
    }
  for (const [i, j] of border) {
    couple(i, 0, j, 1, -0.5);
    couple(j, 0, i, 1, 0.5);
  }
  const where = new Float64Array(free * 6);
  let mean = 0;
  for (let i = 0; i < free * 2; i++) mean += Math.abs(M.diag[i]!) / (free * 2);
  for (let v = 0; v < n; v++)
    if (slot[v]! >= 0)
      for (let d = 0; d < 2; d++) {
        const s = slot[v]! + d * free;
        M.diag[s]! += mean * 1e-9;
        for (let k = 0; k < 3; k++) where[s * 3 + k] = c.positions[v * 3 + k]!;
      }
  const x = free ? M.factor(where)?.solve(rhs) : new Float64Array(0);
  if (!x || !x.every(Number.isFinite)) return null;
  const uv = new Float64Array(n * 2);
  for (let v = 0; v < n; v++)
    for (let d = 0; d < 2; d++) uv[v * 2 + d] = slot[v]! >= 0 ? x[slot[v]! + d * free]! : held.get(v)![d]!;
  return toTrueArea(c, uv);
}

function toTrueArea(c: FlatChart, uv: Float64Array): Float64Array {
  const plane = planeCoords(c);
  let area = 0;
  let flat = 0;
  for (let t = 0; t < c.tris.length; t += 3) {
    area += plane[t]! * plane[t + 2]!;
    flat += twiceArea(c.tris, t, uv);
  }
  if (!(Math.abs(flat) > 0)) return uv;
  const s = Math.sqrt(area / Math.abs(flat));
  return uv.map((x) => x * s);
}

function twiceArea(T: Int32Array, t: number, uv: Float64Array): number {
  const a = T[t]! * 2;
  const b = T[t + 1]! * 2;
  const d = T[t + 2]! * 2;
  return (uv[b]! - uv[a]!) * (uv[d + 1]! - uv[a + 1]!) - (uv[b + 1]! - uv[a + 1]!) * (uv[d]! - uv[a]!);
}

/** As-rigid-as-possible steps from a map (Liu et al. 2008, local/global): sizes come closer to the true ones. */
export function relaxMap(c: FlatChart, start: Float64Array, steps: number): Float64Array {
  const n = c.positions.length / 3;
  const T = c.tris;
  const plane = planeCoords(c);
  const cot = cotangents(plane).map((w) => Math.max(w, 0.02));
  const M = new Rows(n);
  for (let t = 0; t < T.length; t += 3)
    for (let k = 0; k < 3; k++) {
      const i = T[t + ((k + 1) % 3)]!;
      const j = T[t + ((k + 2) % 3)]!;
      M.diag[i]! += cot[t + k]!;
      M.diag[j]! += cot[t + k]!;
      M.add(i, j, -cot[t + k]!);
    }
  M.diag[0]! += 1;
  for (let i = 0; i < n; i++) if (!(M.diag[i]! > 0)) M.diag[i] = 1;
  const solver = M.factor(c.positions);
  if (!solver) return start;
  let uv = start;
  const bu = new Float64Array(n);
  const bv = new Float64Array(n);
  for (let step = 0; step < steps; step++) {
    bu.fill(0);
    bv.fill(0);
    for (let t = 0; t < T.length; t += 3) {
      const xs = [0, plane[t]!, plane[t + 1]!];
      const ys = [0, 0, plane[t + 2]!];
      // the turn that comes closest to what the map does with the triangle
      let co = 0;
      let si = 0;
      for (let k = 0; k < 3; k++) {
        const i = (k + 1) % 3;
        const j = (k + 2) % 3;
        const ex = xs[i]! - xs[j]!;
        const ey = ys[i]! - ys[j]!;
        const fu = uv[T[t + i]! * 2]! - uv[T[t + j]! * 2]!;
        const fv = uv[T[t + i]! * 2 + 1]! - uv[T[t + j]! * 2 + 1]!;
        const w = cot[t + k]!;
        co += w * (ex * fu + ey * fv);
        si += w * (ex * fv - ey * fu);
      }
      const l = Math.sqrt(co * co + si * si);
      if (!(l > 0)) continue;
      co /= l;
      si /= l;
      for (let k = 0; k < 3; k++) {
        const i = (k + 1) % 3;
        const j = (k + 2) % 3;
        const ex = xs[i]! - xs[j]!;
        const ey = ys[i]! - ys[j]!;
        const w = cot[t + k]!;
        const ru = w * (co * ex - si * ey);
        const rv = w * (si * ex + co * ey);
        bu[T[t + i]!]! += ru;
        bu[T[t + j]!]! -= ru;
        bv[T[t + i]!]! += rv;
        bv[T[t + j]!]! -= rv;
      }
    }
    const u = solver.solve(bu);
    const v = solver.solve(bv);
    const next = new Float64Array(n * 2);
    for (let i = 0; i < n; i++) {
      next[i * 2] = u[i]!;
      next[i * 2 + 1] = v[i]!;
    }
    if (!next.every(Number.isFinite)) return uv;
    uv = next;
  }
  return uv;
}

/** How every triangle of a chart is drawn out by a map. */
export function chartStretch(c: FlatChart, uv: Float64Array): Stretch {
  const plane = planeCoords(c);
  const count = c.tris.length / 3;
  const out: Stretch = {
    max: new Float64Array(count).fill(1),
    min: new Float64Array(count).fill(1),
    area: new Float64Array(count),
    flipped: 0,
  };
  for (let t = 0; t < count; t++) {
    const o = t * 3;
    const x1 = plane[o]!;
    const x2 = plane[o + 1]!;
    const y2 = plane[o + 2]!;
    const a = c.tris[o]! * 2;
    const b = c.tris[o + 1]! * 2;
    const d = c.tris[o + 2]! * 2;
    out.area[t] = (x1 * y2) / 2;
    if (!(y2 > 1e-6 * x1)) continue;
    // derivatives of u and v along the triangle's own axes
    const ux = (uv[b]! - uv[a]!) / x1;
    const vx = (uv[b + 1]! - uv[a + 1]!) / x1;
    const uy = (uv[d]! - uv[a]! - ux * x2) / y2;
    const vy = (uv[d + 1]! - uv[a + 1]! - vx * x2) / y2;
    const det = ux * vy - uy * vx;
    if (det <= 0) out.flipped++;
    const s = ux * ux + uy * uy + vx * vx + vy * vy;
    const p = Math.sqrt(s + 2 * Math.abs(det));
    const q = Math.sqrt(Math.max(0, s - 2 * Math.abs(det)));
    out.max[t] = (p + q) / 2;
    out.min[t] = Math.max(1e-9, (p - q) / 2);
  }
  return out;
}

/** The map of a chart: conformal, then relaxed as far as nothing turns over by it. */
export function flattenChart(c: FlatChart, steps = 8): Float64Array | null {
  const first = conformalMap(c);
  if (!first || !steps) return first;
  const relaxed = relaxMap(c, first, steps);
  if (relaxed === first) return first;
  return chartStretch(c, relaxed).flipped > chartStretch(c, first).flipped ? first : relaxed;
}
