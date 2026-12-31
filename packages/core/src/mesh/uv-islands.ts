import type { Vec3 } from '../math/types';
import type { MeshData } from './types';
import { cloneMesh } from './types';
import { triangulateFaceCorners } from './triangulate';
import { packIslands, packedPoint, type PackOptions } from './uv-pack';

/*
 * What a UV map is made of: its islands (faces that hang together in it), its seams, how much it
 * stretches the surface, where it lies on itself, and how finely it draws. All functions are pure;
 * `mesh` is not changed.
 */

/** Two corners closer than this in the map are the same place. */
const SAME_UV = 1e-6;

/** Edges by their two vertices: the faces and corners that use them. */
export interface EdgeUse {
  a: number;
  b: number;
  /** Faces, and which corner of each the edge starts at. */
  faces: number[];
  corners: number[];
}

export function edgeUses(faces: readonly (readonly number[])[], only?: ReadonlySet<number>): EdgeUse[] {
  let top = 0;
  for (const f of faces) for (const v of f) if (v > top) top = v;
  const W = top + 1;
  const uses = new Map<number, EdgeUse>();
  for (let f = 0; f < faces.length; f++) {
    if (only && !only.has(f)) continue;
    const loop = faces[f]!;
    for (let i = 0; i < loop.length; i++) {
      const v = loop[i]!;
      const w = loop[(i + 1) % loop.length]!;
      const a = v < w ? v : w;
      const b = v < w ? w : v;
      const key = a * W + b;
      let e = uses.get(key);
      if (!e) uses.set(key, (e = { a, b, faces: [], corners: [] }));
      e.faces.push(f);
      e.corners.push(i);
    }
  }
  return [...uses.values()];
}

/** Whether two faces that share an edge lie side by side along it in the map too. */
function joined(mesh: MeshData, uvs: readonly number[][], e: EdgeUse, i: number, j: number): boolean {
  const at = (n: number, v: number) => {
    const f = e.faces[n]!;
    const loop = mesh.faces[f]!;
    const c = loop[e.corners[n]!] === v ? e.corners[n]! : (e.corners[n]! + 1) % loop.length;
    return [uvs[f]![c * 2]!, uvs[f]![c * 2 + 1]!];
  };
  for (const v of [e.a, e.b]) {
    const p = at(i, v);
    const q = at(j, v);
    if (Math.abs(p[0]! - q[0]!) > SAME_UV || Math.abs(p[1]! - q[1]!) > SAME_UV) return false;
  }
  return true;
}

/** Sets that are joined again and again. */
export class DisjointSets {
  readonly up: Int32Array;
  constructor(n: number) {
    this.up = Int32Array.from({ length: n }, (_, i) => i);
  }
  find(x: number): number {
    while (this.up[x] !== x) x = this.up[x] = this.up[this.up[x]!]!;
    return x;
  }
  join(a: number, b: number): void {
    const x = this.find(a);
    const y = this.find(b);
    // (the smaller number stands for the set: the order does not depend on how it came about)
    if (x < y) this.up[y] = x;
    else this.up[x] = y;
  }
}

/** The islands of a mesh's UV map, as lists of faces (in the order of their first face). */
export function uvIslands(mesh: MeshData): number[][] {
  const uvs = mesh.uvs;
  if (!uvs) return [];
  const sets = new DisjointSets(mesh.faces.length);
  for (const e of edgeUses(mesh.faces))
    for (let j = 1; j < e.faces.length; j++)
      for (let i = 0; i < j; i++) if (joined(mesh, uvs, e, i, j)) sets.join(e.faces[i]!, e.faces[j]!);
  const out = new Map<number, number[]>();
  mesh.faces.forEach((_, f) => {
    const r = sets.find(f);
    const list = out.get(r);
    if (list) list.push(f);
    else out.set(r, [f]);
  });
  return [...out.values()];
}

/** The edges where the UV map is cut (and the borders of open surfaces), as pairs of vertices. */
export function uvSeamEdges(mesh: MeshData): [number, number][] {
  const uvs = mesh.uvs;
  if (!uvs) return [];
  return edgeUses(mesh.faces)
    .filter((e) => e.faces.length !== 2 || !joined(mesh, uvs, e, 0, 1))
    .map((e) => [e.a, e.b]);
}

/** The triangles of faces in the UV map: u, v of three corners each. */
export function uvTriangles(mesh: MeshData, faces: readonly number[]): Float64Array {
  const uvs = mesh.uvs!;
  const out: number[] = [];
  for (const f of faces)
    for (const c of triangulateFaceCorners(mesh, f)) out.push(uvs[f]![c * 2]!, uvs[f]![c * 2 + 1]!);
  return Float64Array.from(out);
}

export interface UVMove {
  move?: [number, number];
  /** Radians, counter-clockwise. */
  rotate?: number;
  scale?: [number, number];
  mirror?: 'U' | 'V' | 'NONE';
  /** The point that stays where it is under rotate, scale and mirror (default: the middle of the faces). */
  pivot?: [number, number];
}

/** Box of faces in the UV map: [u min, v min, u max, v max]. */
export function uvBounds(
  uvs: readonly (readonly number[])[],
  faces: readonly number[],
): [number, number, number, number] {
  const b: [number, number, number, number] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const f of faces)
    for (let i = 0; i < uvs[f]!.length; i += 2) {
      b[0] = Math.min(b[0], uvs[f]![i]!);
      b[1] = Math.min(b[1], uvs[f]![i + 1]!);
      b[2] = Math.max(b[2], uvs[f]![i]!);
      b[3] = Math.max(b[3], uvs[f]![i + 1]!);
    }
  return b;
}

/** The UVs with some faces moved: mirrored, scaled and turned about the pivot, then moved. */
export function transformUVs(
  uvs: readonly (readonly number[])[],
  faces: readonly number[],
  by: UVMove,
): number[][] {
  const b = uvBounds(uvs, faces);
  const [px, py] = by.pivot ?? [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2];
  const sx = (by.scale?.[0] ?? 1) * (by.mirror === 'U' ? -1 : 1);
  const sy = (by.scale?.[1] ?? 1) * (by.mirror === 'V' ? -1 : 1);
  const co = Math.cos(by.rotate ?? 0);
  const si = Math.sin(by.rotate ?? 0);
  const [mx, my] = by.move ?? [0, 0];
  const out = uvs.map((u) => u as number[]);
  for (const f of faces) {
    const c = uvs[f]!.slice();
    for (let i = 0; i < c.length; i += 2) {
      const x = (c[i]! - px) * sx;
      const y = (c[i + 1]! - py) * sy;
      c[i] = co * x - si * y + px + mx;
      c[i + 1] = si * x + co * y + py + my;
    }
    out[f] = c;
  }
  return out;
}

/** Twice the area of faces on the surface (positions × scale) and in the map. */
function areas(mesh: MeshData, faces: readonly number[], scale: Vec3): { area: number; flat: number } {
  let area = 0;
  let flat = 0;
  const P = mesh.positions;
  for (const f of faces) {
    const loop = mesh.faces[f]!;
    const uv = mesh.uvs![f]!;
    const c = triangulateFaceCorners(mesh, f);
    for (let t = 0; t < c.length; t += 3) {
      const [i, j, k] = [c[t]!, c[t + 1]!, c[t + 2]!];
      const e = [0, 1, 2].map((d) => (P[loop[j]! * 3 + d]! - P[loop[i]! * 3 + d]!) * scale[d]!);
      const g = [0, 1, 2].map((d) => (P[loop[k]! * 3 + d]! - P[loop[i]! * 3 + d]!) * scale[d]!);
      area += Math.hypot(
        e[1]! * g[2]! - e[2]! * g[1]!,
        e[2]! * g[0]! - e[0]! * g[2]!,
        e[0]! * g[1]! - e[1]! * g[0]!,
      );
      flat += Math.abs(
        (uv[j * 2]! - uv[i * 2]!) * (uv[k * 2 + 1]! - uv[i * 2 + 1]!) -
          (uv[j * 2 + 1]! - uv[i * 2 + 1]!) * (uv[k * 2]! - uv[i * 2]!),
      );
    }
  }
  return { area, flat };
}

/**
 * The mesh with the islands of its map packed into the unit square; `even` first gives all of them the
 * same size against the surface (positions × scale).
 */
export function packUVIslands(
  mesh: MeshData,
  opts: PackOptions & { even: boolean; scale?: Vec3; faces?: ReadonlySet<number> },
): MeshData {
  const m = cloneMesh(mesh);
  const uvs = m.uvs;
  if (!uvs) return m;
  let islands = uvIslands(mesh);
  if (opts.faces) islands = islands.filter((list) => list.some((f) => opts.faces!.has(f)));
  if (!islands.length) return m;
  if (opts.even)
    for (const list of islands) {
      const a = areas(mesh, list, opts.scale ?? [1, 1, 1]);
      const s = a.flat > 1e-18 && a.area > 0 ? Math.sqrt(a.area / a.flat) : 1;
      for (const f of list) uvs[f] = uvs[f]!.map((x) => x * s);
    }
  const packed = packIslands(
    islands.map((list) => uvTriangles(m, list)),
    opts,
  );
  islands.forEach((list, i) => {
    for (const f of list) {
      const c = uvs[f]!;
      for (let k = 0; k < c.length; k += 2) {
        const [u, v] = packedPoint(c[k]!, c[k + 1]!, packed.scale, packed.islands[i]!);
        c[k] = u;
        c[k + 1] = v;
      }
    }
  });
  return m;
}

export interface UVReport {
  islands: { faces: number[]; area: number; bounds: [number, number, number, number] }[];
  /** Part of the unit square that is covered. */
  covered: number;
  /** Part of the covered places where more than one face lies. */
  overlap: number;
  /** Part of the map's faces (by area) that lie outside the unit square. */
  outside: number;
  /** How far the map draws the surface out: mean and 95 % value of max(largest scale, 1 / smallest); 1 = not at all. */
  stretch: number;
  stretch95: number;
  /** UV units per metre: the mean, and its spread between the 5 % and 95 % finest places (1 = even). */
  density: number;
  densitySpread: number;
}

/** Side of the grid overlaps are counted on. */
const OVERLAP_GRID = 1024;

/** Measures a mesh's UV map; positions are multiplied by `scale` (the object's) for metres. */
export function describeUVs(mesh: MeshData, scale: Vec3 = [1, 1, 1]): UVReport | null {
  if (!mesh.uvs) return null;
  const P = mesh.positions;
  const lists = uvIslands(mesh);
  const N = OVERLAP_GRID;
  const count = new Uint8Array(N * N);
  let outside = 0;
  let total = 0;
  /** Area, stretch and density of every triangle. */
  const rows: { area: number; max: number; min: number }[] = [];
  const islands = lists.map((faces) => {
    let islandArea = 0;
    for (const f of faces) {
      const loop = mesh.faces[f]!;
      const uv = mesh.uvs![f]!;
      const c = triangulateFaceCorners(mesh, f);
      for (let t = 0; t < c.length; t += 3) {
        const [i, j, k] = [c[t]!, c[t + 1]!, c[t + 2]!];
        const e = [0, 1, 2].map((d) => (P[loop[j]! * 3 + d]! - P[loop[i]! * 3 + d]!) * scale[d]!);
        const g = [0, 1, 2].map((d) => (P[loop[k]! * 3 + d]! - P[loop[i]! * 3 + d]!) * scale[d]!);
        const x1 = Math.hypot(e[0]!, e[1]!, e[2]!);
        if (!(x1 > 0)) continue;
        const x2 = (e[0]! * g[0]! + e[1]! * g[1]! + e[2]! * g[2]!) / x1;
        const y2 = Math.sqrt(Math.max(0, g[0]! ** 2 + g[1]! ** 2 + g[2]! ** 2 - x2 * x2));
        const area = (x1 * y2) / 2;
        islandArea += area;
        total += area;
        const [u0, v0] = [uv[i * 2]!, uv[i * 2 + 1]!];
        const [u1, v1] = [uv[j * 2]!, uv[j * 2 + 1]!];
        const [u2, v2] = [uv[k * 2]!, uv[k * 2 + 1]!];
        const mid = [(u0 + u1 + u2) / 3, (v0 + v1 + v2) / 3];
        if (mid.some((x) => x < 0 || x > 1)) outside += area;
        countTriangle(count, N, u0, v0, u1, v1, u2, v2);
        if (!(y2 > 1e-5 * x1)) continue;
        const ux = (u1 - u0) / x1;
        const vx = (v1 - v0) / x1;
        const uy = (u2 - u0 - ux * x2) / y2;
        const vy = (v2 - v0 - vx * x2) / y2;
        const det = Math.abs(ux * vy - uy * vx);
        const s = ux * ux + uy * uy + vx * vx + vy * vy;
        const p = Math.sqrt(s + 2 * det);
        const q = Math.sqrt(Math.max(0, s - 2 * det));
        rows.push({ area, max: (p + q) / 2, min: Math.max(1e-12, (p - q) / 2) });
      }
    }
    return { faces, area: islandArea, bounds: uvBounds(mesh.uvs!, faces) };
  });
  let covered = 0;
  let twice = 0;
  for (const c of count) {
    if (c) covered++;
    if (c > 1) twice++;
  }
  const area = rows.reduce((n, r) => n + r.area, 0) || 1;
  const density = Math.sqrt(rows.reduce((n, r) => n + r.area * r.max * r.min, 0) / area);
  /** The value below which a part of the area lies. */
  const part = (value: (r: (typeof rows)[number]) => number, share: number) => {
    const sorted = rows.map((r) => [value(r), r.area] as const).sort((a, b) => a[0] - b[0]);
    let sum = 0;
    for (const [v, a] of sorted) if ((sum += a) >= share * area) return v;
    return sorted.at(-1)?.[0] ?? 1;
  };
  const drawn = (r: (typeof rows)[number]) => (density > 0 ? Math.max(r.max / density, density / r.min) : 1);
  const fine = (r: (typeof rows)[number]) => Math.sqrt(r.max * r.min);
  const low = part(fine, 0.05);
  return {
    islands,
    covered: covered / count.length,
    overlap: covered ? twice / covered : 0,
    outside: total ? outside / total : 0,
    stretch: rows.reduce((n, r) => n + r.area * Math.min(100, drawn(r)), 0) / area,
    stretch95: part(drawn, 0.95),
    density,
    densitySpread: low > 0 ? part(fine, 0.95) / low : Infinity,
  };
}

/**
 * Counts a triangle at the cells whose middle it covers (a middle on an edge belongs to one of the two
 * faces beside it). The map repeats, so what lies outside the square counts where it comes back in.
 */
export function countTriangle(
  count: Uint8Array,
  N: number,
  ...[u0, v0, u1, v1, u2, v2]: [number, number, number, number, number, number]
): void {
  const area = (u1 - u0) * (v2 - v0) - (u2 - u0) * (v1 - v0);
  if (area === 0 || !Number.isFinite(area)) return;
  if (area < 0) [u1, v1, u2, v2] = [u2, v2, u1, v1];
  const x0 = Math.max(Math.ceil(Math.min(u0, u1, u2) * N - 0.5), -4 * N);
  const x1 = Math.min(Math.floor(Math.max(u0, u1, u2) * N - 0.5), 5 * N);
  const y0 = Math.max(Math.ceil(Math.min(v0, v1, v2) * N - 0.5), -4 * N);
  const y1 = Math.min(Math.floor(Math.max(v0, v1, v2) * N - 0.5), 5 * N);
  const inside = (ax: number, ay: number, bx: number, by: number, x: number, y: number) => {
    const w = (bx - ax) * (y - ay) - (by - ay) * (x - ax);
    return w > 0 || (w === 0 && (by > ay || (by === ay && bx < ax)));
  };
  for (let y = y0; y <= y1; y++)
    for (let x = x0; x <= x1; x++) {
      const px = (x + 0.5) / N;
      const py = (y + 0.5) / N;
      if (
        !inside(u0, v0, u1, v1, px, py) ||
        !inside(u1, v1, u2, v2, px, py) ||
        !inside(u2, v2, u0, v0, px, py)
      )
        continue;
      const at = (((y % N) + N) % N) * N + (((x % N) + N) % N);
      if (count[at]! < 255) count[at]!++;
    }
}

/**
 * Whether a map can be painted on: every place of the surface has one of its own in the unit square, and
 * none is drawn out or squeezed too much.
 */
export function usableForPaint(report: UVReport | null): boolean {
  return (
    !!report &&
    report.covered > 0.15 &&
    report.overlap < 0.004 &&
    report.outside < 0.001 &&
    report.stretch95 < 4 &&
    report.densitySpread < 6
  );
}
