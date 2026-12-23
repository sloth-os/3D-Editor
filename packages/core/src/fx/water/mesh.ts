import { meshBounds, type MeshData } from '../../mesh/types';
import { setWater, type OpenWater } from './surface';

/*
 * The mesh of a water: for open water a grid of its own, even where it is seen from near and with cells that
 * grow out to the horizon; for a pond or a river the surface that is given. The grid stands still, only its
 * points move with the waves: every frame has the same points in the same order.
 */

export interface WaterArea {
  x: number;
  y: number;
  hx: number;
  hy: number;
}

export interface WaterGrid {
  xs: Float64Array;
  ys: Float64Array;
  /** Rectangle round all fine areas. */
  area: WaterArea;
  faces: number[][];
  faceMaterials: number[];
  faceSmooth: boolean[];
}

/** Cells of a grid, at most. */
export const MOST_WATER_CELLS = 110_000;
/** Each cell away from the fine areas is this much larger than its neighbour. */
const GROWTH = 0.18;

const grids = new Map<string, WaterGrid>();

/** The grid that is fine (cells of `cell` metres) in `areas` and reaches `reach` metres from their middle. */
export function waterGrid(
  areas: readonly (readonly [number, number, number, number])[],
  cell: number,
  reach: number,
): WaterGrid {
  const key = JSON.stringify([areas, cell, reach]);
  const known = grids.get(key);
  if (known) return known;
  const list = areas.length ? areas : ([[0, 0, 20, 20]] as const);
  let size = cell;
  let xs: Float64Array;
  let ys: Float64Array;
  for (;;) {
    xs = axis(
      list.map((a) => [a[0], a[2]]),
      size,
      reach,
    );
    ys = axis(
      list.map((a) => [a[1], a[3]]),
      size,
      reach,
    );
    if ((xs.length - 1) * (ys.length - 1) <= MOST_WATER_CELLS) break;
    size *= 1.15;
  }
  const W = xs.length;
  const faces: number[][] = [];
  for (let j = 0; j + 1 < ys.length; j++)
    for (let i = 0; i + 1 < W; i++) {
      const a = j * W + i;
      // the diagonal changes from cell to cell, so that no direction is favoured
      faces.push((i + j) & 1 ? [a, a + 1, a + W + 1, a + W] : [a + 1, a + W + 1, a + W, a]);
    }
  const minX = Math.min(...list.map((a) => a[0] - a[2]));
  const maxX = Math.max(...list.map((a) => a[0] + a[2]));
  const minY = Math.min(...list.map((a) => a[1] - a[3]));
  const maxY = Math.max(...list.map((a) => a[1] + a[3]));
  const grid: WaterGrid = {
    xs,
    ys,
    area: {
      x: (minX + maxX) / 2,
      y: (minY + maxY) / 2,
      hx: (maxX - minX) / 2 + 6,
      hy: (maxY - minY) / 2 + 6,
    },
    faces,
    faceMaterials: new Array<number>(faces.length).fill(0),
    faceSmooth: new Array<boolean>(faces.length).fill(true),
  };
  if (grids.size >= 4) grids.delete(grids.keys().next().value!);
  grids.set(key, grid);
  return grid;
}

/** Points of one axis: `cell` apart within the stretches (middle, half), further and further apart outside. */
function axis(stretches: [number, number][], cell: number, reach: number): Float64Array {
  const lo = Math.min(...stretches.map(([m, h]) => m - h));
  const hi = Math.max(...stretches.map(([m, h]) => m + h));
  const mid = (lo + hi) / 2;
  const from = Math.min(lo - cell, mid - reach);
  const to = Math.max(hi + cell, mid + reach);
  const stepAt = (x: number): number => {
    let away = Infinity;
    for (const [m, h] of stretches) away = Math.min(away, Math.max(0, Math.abs(x - m) - h));
    return cell + away * GROWTH;
  };
  const up = [mid];
  for (let x = mid; x < to;) up.push((x = Math.min(to, x + stepAt(x + stepAt(x) / 2))));
  const down: number[] = [];
  for (let x = mid; x > from;) down.push((x = Math.max(from, x - stepAt(x - stepAt(x) / 2))));
  return Float64Array.from([...down.reverse(), ...up]);
}

/** Cells a grid has, without making it (for estimates). */
export function waterCells(
  areas: readonly (readonly [number, number, number, number])[],
  cell: number,
  reach: number,
): number {
  const list = areas.length ? areas : ([[0, 0, 20, 20]] as const);
  const along = (m: 0 | 1) => {
    const inside = list.reduce((n, a) => n + (2 * a[m + 2]) / cell + 1, 0);
    return inside + (2 * list.length * Math.log(1 + (reach * GROWTH) / cell)) / Math.log(1 + GROWTH) + 2;
  };
  return Math.min(MOST_WATER_CELLS, Math.ceil(along(0) * along(1)));
}

const P = new Float64Array(5);

/** Colours for renderers that do not shade the water by themselves: foam over water. */
function tint(s: OpenWater['s'], depthLight: number, foam: number, out: number[], at: number): void {
  for (let k = 0; k < 3; k++) {
    const water = s.deep[k] + (s.shallow[k] - s.deep[k]) * depthLight;
    out[at + k] = water + (s.foam_color[k] - water) * foam * 0.85;
  }
  out[at + 3] = 1;
}

/** The water on its grid. */
export function waterMesh(grid: WaterGrid, water: OpenWater): MeshData {
  const { xs, ys } = grid;
  const n = xs.length * ys.length;
  const positions = new Array<number>(n * 3);
  const colors = new Array<number>(n * 4);
  const rest = new Float32Array(n * 3);
  const height = Math.max(0.1, water.s.height);
  let c = 0;
  for (let j = 0; j < ys.length; j++) {
    const sy = Math.max(ys[Math.min(j + 1, ys.length - 1)] - ys[j], ys[j] - ys[Math.max(0, j - 1)]);
    for (let i = 0; i < xs.length; i++, c += 3) {
      const sx = Math.max(xs[Math.min(i + 1, xs.length - 1)] - xs[i], xs[i] - xs[Math.max(0, i - 1)]);
      water.move(xs[i], ys[j], Math.max(sx, sy), P, true);
      positions[c] = P[0];
      positions[c + 1] = P[1];
      positions[c + 2] = P[2];
      rest[c] = xs[i];
      rest[c + 1] = ys[j];
      rest[c + 2] = P[3];
      const crest = Math.min(1, Math.max(0, P[2] / height)) * 0.35;
      tint(water.s, Math.min(1, crest + water.shoal(P[4])), P[3], colors, (c / 3) * 4);
    }
  }
  const mesh: MeshData = {
    positions,
    faces: grid.faces,
    faceMaterials: grid.faceMaterials,
    faceSmooth: grid.faceSmooth,
    uvs: null,
    colors,
    edgeAttrs: {},
    looseEdges: [],
  };
  setWater(mesh, water, rest);
  return mesh;
}

/** The waves on a surface that is given: its points move, its edge stays where it is. */
export function movedMesh(base: MeshData, waterFor: (area: WaterArea) => OpenWater): MeshData {
  const b = meshBounds(base);
  if (!b) return base;
  const area: WaterArea = {
    x: (b.min[0] + b.max[0]) / 2,
    y: (b.min[1] + b.max[1]) / 2,
    hx: (b.max[0] - b.min[0]) / 2 + 1,
    hy: (b.max[1] - b.min[1]) / 2 + 1,
  };
  const water = waterFor(area);
  const p = base.positions;
  const n = p.length / 3;
  const { edge, cell } = edgesOf(base);
  const positions = new Array<number>(p.length);
  const colors = new Array<number>(n * 4);
  const rest = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    const c = i * 3;
    water.move(p[c], p[c + 1], cell[i], P, true);
    const free = edge[i] ? 0 : 1;
    positions[c] = p[c] + (P[0] - p[c]) * free;
    positions[c + 1] = p[c + 1] + (P[1] - p[c + 1]) * free;
    positions[c + 2] = p[c + 2] + P[2] * free;
    rest[c] = p[c];
    rest[c + 1] = p[c + 1];
    rest[c + 2] = P[3];
    tint(water.s, water.shoal(P[4]), P[3], colors, i * 4);
  }
  const mesh: MeshData = { ...base, positions, colors, faceSmooth: base.faces.map(() => true) };
  setWater(mesh, water, rest);
  return mesh;
}

const edges = new WeakMap<number[][], { edge: Uint8Array; cell: Float32Array }>();

/** Which points of a surface lie at its edge, and the longest edge at each. */
function edgesOf(m: MeshData): { edge: Uint8Array; cell: Float32Array } {
  const known = edges.get(m.faces);
  if (known) return known;
  const n = m.positions.length / 3;
  const seen = new Map<number, number>();
  const cell = new Float32Array(n);
  const p = m.positions;
  for (const f of m.faces)
    f.forEach((a, k) => {
      const b = f[(k + 1) % f.length];
      const id = Math.min(a, b) * n + Math.max(a, b);
      seen.set(id, (seen.get(id) ?? 0) + 1);
      const l = Math.hypot(p[a * 3] - p[b * 3], p[a * 3 + 1] - p[b * 3 + 1]);
      cell[a] = Math.max(cell[a], l);
      cell[b] = Math.max(cell[b], l);
    });
  const edge = new Uint8Array(n);
  for (const [id, count] of seen)
    if (count === 1) {
      edge[id % n] = 1;
      edge[Math.floor(id / n)] = 1;
    }
  const out = { edge, cell };
  edges.set(m.faces, out);
  return out;
}
