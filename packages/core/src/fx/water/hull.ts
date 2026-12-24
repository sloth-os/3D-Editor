import type { Mat4 } from '../../math/types';
import { invert4, multiply4 } from '../../math/mat4';
import { triangulateMesh } from '../../mesh/triangulate';
import type { MeshData } from '../../mesh/types';

/*
 * Boats keep the water out: no water is seen where the hull lies below it. A map of the lowest surface of
 * the hull, seen from above in its own space: over that surface is the inside.
 */

/** Points across the longer side of a map. */
const FINE = 96;

interface HullMap {
  x0: number;
  y0: number;
  cell: number;
  nx: number;
  ny: number;
  /** Lowest point of the hull over each cell; Infinity: none. */
  low: Float32Array;
  top: number;
}

const maps = new WeakMap<object, HullMap>();

function hullMap(mesh: MeshData): HullMap {
  const known = maps.get(mesh);
  if (known) return known;
  const p = mesh.positions;
  let [x0, y0, x1, y1, top] = [Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  for (let i = 0; i < p.length; i += 3) {
    x0 = Math.min(x0, p[i]);
    x1 = Math.max(x1, p[i]);
    y0 = Math.min(y0, p[i + 1]);
    y1 = Math.max(y1, p[i + 1]);
    top = Math.max(top, p[i + 2]);
  }
  const cell = Math.max(1e-6, Math.max(x1 - x0, y1 - y0) / FINE);
  x0 -= cell;
  y0 -= cell;
  const nx = Math.max(1, Math.ceil((x1 - x0) / cell) + 1);
  const ny = Math.max(1, Math.ceil((y1 - y0) / cell) + 1);
  const raw = new Float32Array(nx * ny).fill(Infinity);
  const t = p.length ? triangulateMesh(mesh).indices : [];
  for (let i = 0; i < t.length; i += 3) {
    const [a, b, c] = [t[i] * 3, t[i + 1] * 3, t[i + 2] * 3];
    const [ax, ay] = [(p[a] - x0) / cell, (p[a + 1] - y0) / cell];
    const [bx, by] = [(p[b] - x0) / cell, (p[b + 1] - y0) / cell];
    const [cx, cy] = [(p[c] - x0) / cell, (p[c + 1] - y0) / cell];
    const det = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    if (Math.abs(det) < 1e-12) continue;
    for (
      let j = Math.max(0, Math.floor(Math.min(ay, by, cy)));
      j <= Math.min(ny - 1, Math.max(ay, by, cy));
      j++
    )
      for (
        let k = Math.max(0, Math.floor(Math.min(ax, bx, cx)));
        k <= Math.min(nx - 1, Math.max(ax, bx, cx));
        k++
      ) {
        const [dx, dy] = [k + 0.5 - ax, j + 0.5 - ay];
        const s = (dx * (cy - ay) - dy * (cx - ax)) / det;
        const u = ((bx - ax) * dy - (by - ay) * dx) / det;
        if (s < -1e-6 || u < -1e-6 || s + u > 1 + 1e-6) continue;
        const z = p[a + 2] + s * (p[b + 2] - p[a + 2]) + u * (p[c + 2] - p[a + 2]);
        const at = j * nx + k;
        if (z < raw[at]) raw[at] = z;
      }
  }
  // the highest of the neighbours: what is thin and hangs outside (oars, fenders) holds no air
  const low = new Float32Array(nx * ny).fill(Infinity);
  for (let j = 1; j + 1 < ny; j++)
    for (let k = 1; k + 1 < nx; k++) {
      let z = -Infinity;
      for (let q = -1; q <= 1; q++) for (let r = -1; r <= 1; r++) z = Math.max(z, raw[(j + q) * nx + k + r]);
      low[j * nx + k] = z;
    }
  const map = { x0, y0, cell, nx, ny, low, top };
  maps.set(mesh, map);
  return map;
}

/** A hull at one moment. */
export interface Hull {
  map: HullMap;
  /** From the space of its water into its own. */
  inv: Mat4;
}

/** The hull of `mesh` that stands at `matrix` in the space of its water. */
export function hullAt(mesh: MeshData, matrix: Mat4): Hull | null {
  const inv = invert4(matrix);
  return inv && mesh.positions.length ? { map: hullMap(mesh), inv } : null;
}

/** Whether the point (x, y, z), given in the world, lies inside a hull; `toHull` from the world to it. */
export function inHull(map: HullMap, toHull: Mat4, x: number, y: number, z: number): boolean {
  const m = toHull;
  const u = Math.floor((m[0] * x + m[4] * y + m[8] * z + m[12] - map.x0) / map.cell);
  const v = Math.floor((m[1] * x + m[5] * y + m[9] * z + m[13] - map.y0) / map.cell);
  if (!(u >= 0 && v >= 0 && u < map.nx && v < map.ny)) return false;
  const h = m[2] * x + m[6] * y + m[10] * z + m[14];
  return h > map.low[v * map.nx + u] && h < map.top;
}

export const hullFrom = (h: Hull, waterInv: Mat4): Mat4 => multiply4(h.inv, waterInv);
