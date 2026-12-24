import type { MeshData } from '../../mesh/types';
import type { ClothBody } from './solver';

/*
 * What a mesh is as a cloth: its lengths, folds and masses, and which of its points are held.
 */

/** Which points of a sheet are held, by where they lie in its own space (x: right, z: up). */
export const PIN_PLACES = [
  'NONE',
  'TOP',
  'BOTTOM',
  'TOP_AND_BOTTOM',
  'LEFT',
  'RIGHT',
  'SIDES',
  'TOP_CORNERS',
  'CORNERS',
] as const;
export type PinPlace = (typeof PIN_PLACES)[number];

/** Share by which each point is held at a place of the mesh; `share`: how much of its size that is. */
export function pinned(mesh: MeshData, place: PinPlace, share: number): Float32Array {
  const p = mesh.positions;
  const n = p.length / 3;
  const out = new Float32Array(n);
  if (place === 'NONE' || !n) return out;
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < p.length; i++) {
    lo[i % 3] = Math.min(lo[i % 3], p[i]);
    hi[i % 3] = Math.max(hi[i % 3], p[i]);
  }
  // a sheet that lies flat has its top at +Y
  const up = hi[2] - lo[2] > 0.05 * (hi[1] - lo[1]) ? 2 : 1;
  const [w, h] = [hi[0] - lo[0] || 1, hi[up] - lo[up] || 1];
  const e = 1e-4;
  for (let i = 0; i < n; i++) {
    const x = (p[i * 3] - lo[0]) / w;
    const z = (p[i * 3 + up] - lo[up]) / h;
    const near = (d: number): number => (d <= share + e ? 1 : 0);
    const [top, bottom, left, right] = [near(1 - z), near(z), near(x), near(1 - x)];
    const corner = (a: number, b: number) => (a && b ? 1 : 0);
    out[i] =
      place === 'TOP'
        ? top
        : place === 'BOTTOM'
          ? bottom
          : place === 'TOP_AND_BOTTOM'
            ? Math.max(top, bottom)
            : place === 'LEFT'
              ? left
              : place === 'RIGHT'
                ? right
                : place === 'SIDES'
                  ? Math.max(left, right)
                  : place === 'TOP_CORNERS'
                    ? Math.max(corner(top, left), corner(top, right))
                    : Math.max(
                        corner(top, left),
                        corner(top, right),
                        corner(bottom, left),
                        corner(bottom, right),
                      );
  }
  return out;
}

/**
 * The cloth of a mesh. `rest`: its points where all lengths are right, in metres of the world; `weight`: kg for
 * a square metre; `slack`: how much longer than the lengths the cloth may get at its longest.
 */
export function clothBody(
  mesh: MeshData,
  rest: Float64Array,
  held: Float32Array,
  weight: number,
  size: number,
  line = { weight: 0, area: 0 },
  loads: readonly { point: number; kg: number; area: number }[] = [],
): ClothBody {
  const n = rest.length / 3;
  const length = (i: number, j: number) =>
    size *
    Math.hypot(
      rest[i * 3] - rest[j * 3],
      rest[i * 3 + 1] - rest[j * 3 + 1],
      rest[i * 3 + 2] - rest[j * 3 + 2],
    );
  const id = (i: number, j: number) => Math.min(i, j) * n + Math.max(i, j);
  const tris: number[] = [];
  const edges: number[] = [];
  const folds: number[] = [];
  const known = new Set<number>();
  const mass = new Float64Array(n);
  /** Faces at an edge, by the points before and after it. */
  const sides = new Map<number, [number, number, number, number]>();
  const add = (list: number[], i: number, j: number): void => {
    const k = id(i, j);
    if (i === j || known.has(k)) return;
    known.add(k);
    list.push(i, j);
  };
  for (const f of mesh.faces) for (let k = 0; k < f.length; k++) add(edges, f[k], f[(k + 1) % f.length]);
  for (const f of mesh.faces) {
    // across the face: keeps it from shearing
    if (f.length === 4) {
      add(edges, f[0], f[2]);
      add(edges, f[1], f[3]);
    } else for (let k = 2; k + 1 < f.length; k++) add(edges, f[0], f[k]);
    for (let k = 1; k + 1 < f.length; k++) {
      const t = [f[0], f[k], f[k + 1]];
      tris.push(...t);
      const [a, b, c] = t.map((i) => i * 3);
      const u = [0, 1, 2].map((q) => rest[b + q] - rest[a + q]);
      const v = [0, 1, 2].map((q) => rest[c + q] - rest[a + q]);
      const area =
        0.5 *
        size *
        size *
        Math.hypot(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]);
      for (const i of t) mass[i] += (area * weight) / 3;
    }
    // folds: the points next to an edge's ends on both of its faces
    for (let k = 0; k < f.length; k++) {
      const [i, j] = [f[k], f[(k + 1) % f.length]];
      const before = f[(k + f.length - 1) % f.length];
      const after = f[(k + 2) % f.length];
      const key = id(i, j);
      const other = sides.get(key);
      if (!other) sides.set(key, [i, j, before, after]);
      else {
        const [oi, , ob, oa] = other;
        // (the neighbour runs the same edge the other way round)
        const [mi, mj] = oi === i ? [ob, oa] : [oa, ob];
        add(folds, before, mi);
        if (f.length > 3) add(folds, after, mj);
      }
    }
  }
  // lines: ropes, strings, the threads of a net
  const hung: ClothBody['loads'] = [];
  const next: number[][] = [];
  for (let k = 0; k + 1 < mesh.looseEdges.length; k += 2) {
    const [i, j] = [mesh.looseEdges[k], mesh.looseEdges[k + 1]];
    add(edges, i, j);
    (next[i] ??= []).push(j);
    (next[j] ??= []).push(i);
    const l = length(i, j);
    for (const p of [i, j]) {
      mass[p] += (l * line.weight) / 2;
      if (line.area > 0) hung.push({ point: p, area: (l * line.area) / 2, gravity: 1 });
    }
  }
  next.forEach((ends) => {
    for (let a = 0; a < ends.length; a++)
      for (let b = a + 1; b < ends.length; b++) add(folds, ends[a], ends[b]);
  });
  for (const { point, kg, area } of loads) {
    if (!(point >= 0 && point < n)) continue;
    mass[point] += Math.abs(kg);
    hung.push({ point, area, gravity: kg < 0 ? -1 : 1 });
  }
  const heldNow = Float32Array.from(held);
  let total = 0;
  let count = 0;
  for (const m of mass) if (m > 0) [total, count] = [total + m, count + 1];
  const mean = count ? total / count : 1;
  for (let i = 0; i < n; i++) {
    // what belongs to no face is no cloth
    if (mass[i] <= 0) heldNow[i] = 1;
    mass[i] = Math.max(mass[i], mean * 0.2);
  }
  const { tether, tetherLength } = tethers(n, edges, length, heldNow);
  return {
    n,
    tris: Int32Array.from(tris),
    edges: Int32Array.from(edges),
    edgeLength: Float64Array.from({ length: edges.length / 2 }, (_, e) =>
      length(edges[e * 2], edges[e * 2 + 1]),
    ),
    folds: Int32Array.from(folds),
    foldLength: Float64Array.from({ length: folds.length / 2 }, (_, e) =>
      length(folds[e * 2], folds[e * 2 + 1]),
    ),
    tether,
    tetherLength,
    held: heldNow,
    mass,
    loads: hung,
  };
}

/** For each point the nearest held one along the cloth, and how far that is. */
function tethers(
  n: number,
  edges: readonly number[],
  length: (i: number, j: number) => number,
  held: Float32Array,
): Pick<ClothBody, 'tether' | 'tetherLength'> {
  const near: number[][] = Array.from({ length: n }, () => []);
  for (let e = 0; e < edges.length; e += 2) {
    near[edges[e]].push(edges[e + 1]);
    near[edges[e + 1]].push(edges[e]);
  }
  const tether = new Int32Array(n).fill(-1);
  const far = new Float64Array(n).fill(Infinity);
  // Dijkstra from all held points at once, with a heap of [distance, point]
  const heap: [number, number][] = [];
  const less = (a: number, b: number) =>
    heap[a][0] < heap[b][0] || (heap[a][0] === heap[b][0] && heap[a][1] < heap[b][1]);
  const swap = (a: number, b: number) => ([heap[a], heap[b]] = [heap[b], heap[a]]);
  const put = (d: number, i: number): void => {
    let k = heap.push([d, i]) - 1;
    while (k > 0 && less(k, (k - 1) >> 1)) {
      swap(k, (k - 1) >> 1);
      k = (k - 1) >> 1;
    }
  };
  const take = (): [number, number] => {
    const top = heap[0];
    const last = heap.pop()!;
    if (heap.length) {
      heap[0] = last;
      for (let k = 0; ;) {
        let c = 2 * k + 1;
        if (c >= heap.length) break;
        if (c + 1 < heap.length && less(c + 1, c)) c++;
        if (!less(c, k)) break;
        swap(k, c);
        k = c;
      }
    }
    return top;
  };
  for (let i = 0; i < n; i++)
    if (held[i] >= 1 - 1e-4) {
      far[i] = 0;
      tether[i] = i;
      put(0, i);
    }
  while (heap.length) {
    const [d, i] = take();
    if (d > far[i]) continue;
    for (const j of near[i]) {
      const e = d + length(i, j);
      if (e < far[j]) {
        far[j] = e;
        tether[j] = tether[i];
        put(e, j);
      }
    }
  }
  const tetherLength = new Float64Array(n);
  // (paths along the edges of a grid are longer than the cloth is; its diagonals keep that small)
  for (let i = 0; i < n; i++) {
    if (far[i] === Infinity || far[i] === 0) tether[i] = -1;
    else tetherLength[i] = far[i] * 1.01;
  }
  return { tether, tetherLength };
}
