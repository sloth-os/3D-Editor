import type { Vec2, Vec3 } from '../math/types';
import type { MeshData } from '../mesh/types';

/*
 * The level faces of a model: what things stand on, and what people sit on.
 */

/** Level faces at one height of a mesh. */
export interface Level {
  z: number;
  area: number;
  lo: Vec2;
  hi: Vec2;
  /** Their middle, each face counted by its area. */
  at: Vec2;
}

/** How fine heights are told apart (parts of a metre). */
const STEPS = 50;

/** The faces of a mesh that look up and are level, gathered by height (2 cm), the lowest first. */
export function levelsOf(mesh: Pick<MeshData, 'positions' | 'faces'>): Level[] {
  const P = mesh.positions;
  const levels = new Map<number, Level>();
  for (const f of mesh.faces) {
    let [nx, ny, nz] = [0, 0, 0];
    for (let k = 0; k < f.length; k++) {
      const [a, b] = [f[k] * 3, f[(k + 1) % f.length] * 3];
      nx += (P[a + 1] - P[b + 1]) * (P[a + 2] + P[b + 2]);
      ny += (P[a + 2] - P[b + 2]) * (P[a] + P[b]);
      nz += (P[a] - P[b]) * (P[a + 1] + P[b + 1]);
    }
    const l = Math.hypot(nx, ny, nz);
    if (l < 1e-9 || nz / l < 0.97) continue;
    const mean: Vec3 = [0, 0, 0];
    for (const v of f) for (let k = 0; k < 3; k++) mean[k] += P[v * 3 + k] / f.length;
    const key = Math.round(mean[2] * STEPS);
    let e = levels.get(key);
    if (!e)
      levels.set(
        key,
        (e = { z: 0, area: 0, lo: [Infinity, Infinity], hi: [-Infinity, -Infinity], at: [0, 0] }),
      );
    const area = l / 2;
    e.z += (mean[2] - e.z) * (area / (e.area + area));
    e.at[0] += (mean[0] - e.at[0]) * (area / (e.area + area));
    e.at[1] += (mean[1] - e.at[1]) * (area / (e.area + area));
    e.area += area;
    for (const v of f)
      for (const k of [0, 1] as const) {
        e.lo[k] = Math.min(e.lo[k], P[v * 3 + k]);
        e.hi[k] = Math.max(e.hi[k], P[v * 3 + k]);
      }
  }
  return [...levels.values()].sort((a, b) => a.z - b.z);
}

/** What things stand on: the highest level with about as much room as the broadest. */
export function topLevel(mesh: Pick<MeshData, 'positions' | 'faces'>): Level | null {
  const levels = levelsOf(mesh);
  const most = Math.max(0, ...levels.map((e) => e.area));
  return levels.filter((e) => e.area > most * 0.55).at(-1) ?? null;
}

/**
 * What one sits on: the broadest level between `low` and `high`. Cushions are not level: where nothing is, the
 * height under which most of the faces that look up lie.
 */
export function seatLevel(
  mesh: Pick<MeshData, 'positions' | 'faces'>,
  low: number,
  high: number,
): { z: number; at: Vec2 } | null {
  const best = levelsOf(mesh)
    .filter((e) => e.z >= low && e.z <= high)
    .reduce<Level | null>((a, b) => (a && a.area >= b.area ? a : b), null);
  if (best && best.area > 0.02) return { z: best.z, at: best.at };
  const P = mesh.positions;
  let [area, x, y] = [0, 0, 0];
  const heights: [z: number, area: number][] = [];
  for (const f of mesh.faces)
    for (let k = 1; k + 1 < f.length; k++) {
      const [a, b, c] = [f[0] * 3, f[k] * 3, f[k + 1] * 3];
      const up = ((P[b] - P[a]) * (P[c + 1] - P[a + 1]) - (P[b + 1] - P[a + 1]) * (P[c] - P[a])) / 2;
      const z = (P[a + 2] + P[b + 2] + P[c + 2]) / 3;
      if (up <= 0 || z < low || z > high) continue;
      area += up;
      x += (up * (P[a] + P[b] + P[c])) / 3;
      y += (up * (P[a + 1] + P[b + 1] + P[c + 1])) / 3;
      heights.push([z, up]);
    }
  if (area < 0.02) return null;
  heights.sort((a, b) => a[0] - b[0]);
  let sum = 0;
  for (const [z, up] of heights) if ((sum += up) >= area * 0.7) return { z, at: [x / area, y / area] };
  return null;
}
