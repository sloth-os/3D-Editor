import type { Mat4 } from '../../math/types';
import type { MeshData } from '../../mesh/types';
import { triangulateMesh } from '../../mesh/triangulate';

/*
 * What lies under a water and stands in it, as a map seen from above: how deep it is, and how far it is to
 * the next thing that rises out of it (a shore, a rock, a post of a pier). Whether something solid fills a
 * place at the water's level is told by the surfaces above it: one over a point of land or in a post, two
 * (top and underside) over a point below a pier's planks, which the water runs under.
 */

export interface SeabedMap {
  /** Centre of the first cell, cells along x and y, their size (m). */
  x0: number;
  y0: number;
  nx: number;
  ny: number;
  cell: number;
  /** Depth of the water (m), at most DEEP; 0 where something solid is. */
  depth: Float32Array;
  /** Distance to the nearest solid thing at the level (m), at most FAR. */
  shore: Float32Array;
}

export const DEEP = 40;
export const FAR = 60;
/** Cells along a side of the map, at most. */
const MOST = 640;

/** Things under and in a water: their surface, and the matrix into the water's space (its level at z = 0). */
export interface SeabedItem {
  mesh: MeshData;
  matrix: Mat4;
}

const kept: { key: string; map: SeabedMap | null }[] = [];
const ids = new WeakMap<MeshData, number>();
let next = 0;
const idOf = (m: MeshData): number => {
  let id = ids.get(m);
  if (id === undefined) ids.set(m, (id = next++));
  return id;
};

/** The map of the rectangle about (cx, cy); null without anything in it. */
export function seabedMap(
  items: readonly SeabedItem[],
  area: { x: number; y: number; hx: number; hy: number },
): SeabedMap | null {
  if (!items.length) return null;
  const key =
    [area.x, area.y, area.hx, area.hy].join() +
    items.map((i) => `|${idOf(i.mesh)}:${i.matrix.map((v) => v.toFixed(4)).join()}`).join('');
  const known = kept.findIndex((k) => k.key === key);
  if (known >= 0) {
    const [k] = kept.splice(known, 1);
    kept.push(k);
    return k.map;
  }
  const map = build(items, area);
  kept.push({ key, map });
  if (kept.length > 4) kept.shift();
  return map;
}

function build(
  items: readonly SeabedItem[],
  area: { x: number; y: number; hx: number; hy: number },
): SeabedMap | null {
  const cell = Math.max(0.12, (2 * Math.max(area.hx, area.hy)) / MOST);
  const nx = Math.max(2, Math.ceil((2 * area.hx) / cell));
  const ny = Math.max(2, Math.ceil((2 * area.hy) / cell));
  const x0 = area.x - area.hx + cell / 2;
  const y0 = area.y - area.hy + cell / 2;
  const above = new Uint8Array(nx * ny);
  const floor = new Float32Array(nx * ny).fill(-DEEP);
  let any = false;
  for (const { mesh, matrix: M } of items) {
    const p = mesh.positions;
    const n = p.length / 3;
    // in cells
    const X = new Float64Array(n);
    const Y = new Float64Array(n);
    const Z = new Float64Array(n);
    let top = -Infinity;
    for (let i = 0; i < n; i++) {
      const [x, y, z] = [p[i * 3], p[i * 3 + 1], p[i * 3 + 2]];
      X[i] = (M[0] * x + M[4] * y + M[8] * z + M[12] - x0) / cell;
      Y[i] = (M[1] * x + M[5] * y + M[9] * z + M[13] - y0) / cell;
      Z[i] = M[2] * x + M[6] * y + M[10] * z + M[14];
      if (Z[i] > top) top = Z[i];
    }
    if (top < -DEEP) continue;
    const { indices } = triangulateMesh(mesh);
    for (let t = 0; t < indices.length; t += 3) {
      const [a, b, c] = [indices[t], indices[t + 1], indices[t + 2]];
      const minX = Math.max(0, Math.ceil(Math.min(X[a], X[b], X[c])));
      const maxX = Math.min(nx - 1, Math.floor(Math.max(X[a], X[b], X[c])));
      const minY = Math.max(0, Math.ceil(Math.min(Y[a], Y[b], Y[c])));
      const maxY = Math.min(ny - 1, Math.floor(Math.max(Y[a], Y[b], Y[c])));
      if (minX > maxX || minY > maxY) continue;
      const i0 = a;
      let [i1, i2] = [b, c];
      let area2 = (X[i1] - X[i0]) * (Y[i2] - Y[i0]) - (X[i2] - X[i0]) * (Y[i1] - Y[i0]);
      if (area2 === 0) continue;
      if (area2 < 0) {
        [i1, i2] = [i2, i1];
        area2 = -area2;
      }
      for (let y = minY; y <= maxY; y++)
        for (let x = minX; x <= maxX; x++) {
          const w0 = edge(X[i1], Y[i1], X[i2], Y[i2], x, y);
          const w1 = edge(X[i2], Y[i2], X[i0], Y[i0], x, y);
          const w2 = edge(X[i0], Y[i0], X[i1], Y[i1], x, y);
          if (w0 < 0 || w1 < 0 || w2 < 0) continue;
          // a cell on the common edge of two triangles counts for one of them
          if (
            (w0 === 0 && !owns(X[i1], Y[i1], X[i2], Y[i2])) ||
            (w1 === 0 && !owns(X[i2], Y[i2], X[i0], Y[i0])) ||
            (w2 === 0 && !owns(X[i0], Y[i0], X[i1], Y[i1]))
          )
            continue;
          const z = (w0 * Z[i0] + w1 * Z[i1] + w2 * Z[i2]) / area2;
          const i = y * nx + x;
          any = true;
          if (z >= 0) above[i] ^= 1;
          else if (z > floor[i]) floor[i] = z;
        }
    }
  }
  if (!any) return null;
  const depth = new Float32Array(nx * ny);
  const shore = new Float32Array(nx * ny);
  for (let i = 0; i < nx * ny; i++) {
    depth[i] = above[i] ? 0 : -floor[i];
    shore[i] = above[i] ? 0 : 1e12;
  }
  distances(shore, nx, ny);
  for (let i = 0; i < nx * ny; i++) shore[i] = Math.min(FAR, Math.sqrt(shore[i]) * cell);
  return { x0, y0, nx, ny, cell, depth, shore };
}

const edge = (ax: number, ay: number, bx: number, by: number, x: number, y: number): number =>
  (bx - ax) * (y - ay) - (by - ay) * (x - ax);
const owns = (ax: number, ay: number, bx: number, by: number): boolean =>
  by - ay < 0 || (by === ay && bx - ax > 0);

/** Squared distances (in cells) to the nearest 0, along rows, then columns (lower envelope of parabolas). */
function distances(f: Float32Array, nx: number, ny: number): void {
  const most = Math.max(nx, ny);
  const v = new Int32Array(most);
  const z = new Float64Array(most + 1);
  const g = new Float64Array(most);
  const line = (start: number, step: number, n: number) => {
    for (let i = 0; i < n; i++) g[i] = f[start + i * step];
    let k = 0;
    v[0] = 0;
    z[0] = -Infinity;
    z[1] = Infinity;
    for (let q = 1; q < n; q++) {
      let s = (g[q] + q * q - g[v[k]] - v[k] * v[k]) / (2 * q - 2 * v[k]);
      while (s <= z[k]) {
        k--;
        s = (g[q] + q * q - g[v[k]] - v[k] * v[k]) / (2 * q - 2 * v[k]);
      }
      k++;
      v[k] = q;
      z[k] = s;
      z[k + 1] = Infinity;
    }
    k = 0;
    for (let q = 0; q < n; q++) {
      while (z[k + 1] < q) k++;
      f[start + q * step] = (q - v[k]) ** 2 + g[v[k]];
    }
  };
  for (let y = 0; y < ny; y++) line(y * nx, 1, nx);
  for (let x = 0; x < nx; x++) line(x, nx, ny);
}

/** Depth and distance to the shore at a place, into `out`; deep and far outside the map. */
export function seabedAt(m: SeabedMap | null, x: number, y: number, out: Float64Array): void {
  out[0] = DEEP;
  out[1] = FAR;
  if (!m) return;
  const u = (x - m.x0) / m.cell;
  const v = (y - m.y0) / m.cell;
  if (!(u >= 0 && v >= 0 && u < m.nx - 1 && v < m.ny - 1)) return;
  const i = Math.floor(u);
  const j = Math.floor(v);
  const fu = u - i;
  const fv = v - j;
  const c = j * m.nx + i;
  const { depth, shore, nx } = m;
  out[0] =
    (depth[c] * (1 - fu) + depth[c + 1] * fu) * (1 - fv) +
    (depth[c + nx] * (1 - fu) + depth[c + nx + 1] * fu) * fv;
  out[1] =
    (shore[c] * (1 - fu) + shore[c + 1] * fu) * (1 - fv) +
    (shore[c + nx] * (1 - fu) + shore[c + nx + 1] * fu) * fv;
  // towards the edge of the map everything becomes deep, so that no seam is seen
  const e = Math.min(u, v, m.nx - 1 - u, m.ny - 1 - v) * m.cell;
  if (e < 6) {
    const t = e / 6;
    out[0] = Math.max(out[0], out[0] + (DEEP - out[0]) * (1 - t));
    out[1] = Math.max(out[1], out[1] + (FAR - out[1]) * (1 - t));
  }
}
