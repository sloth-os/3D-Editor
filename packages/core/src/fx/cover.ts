import type { Mat4 } from '../math/types';
import { meshBounds, type MeshData } from '../mesh/types';
import { surfaceTriangles } from '../instancing/sampling';
import type { CoverMap } from './types';

/*
 * What the scene covers, seen from where rain and snow come from: a grid with the highest surface on
 * every line parallel to their fall (CoverMap). It keeps weather out of roofs and rooms, tells splashes
 * where the ground is and lets particles land on whatever stands still.
 */

/** Most cells along a side of the grid, and their smallest size (m). */
const MAX_CELLS = 512;
const MIN_CELL = 0.03;
/** Longest side of a map (m): what is farther from the middle of the scene is left out. */
const MAX_EXTENT = 400;
/** Of things larger than this (m, and a third of it in height) only what faces up covers. */
const BACKDROP = 90;
/** Metres over an endless surface round the rest of the scene. */
const SHORE = 30;

export interface CoverItem {
  mesh: MeshData;
  matrix: Readonly<Mat4>;
  /** It goes on to the horizon (the sea): the map reaches a little way over it, not to its end. */
  endless?: boolean;
}

export interface CoverOptions {
  /** How far the particles move sideways per metre upwards. */
  slantX?: number;
  slantY?: number;
  /** Only what lies lower than this counts: the floor and the table of a room, not its ceiling. */
  below?: number;
  /** Only a square of the world counts: its middle and half its side (m). */
  area?: { x: number; y: number; r: number };
}

/** The world box of an item as [x0, y0, z0, x1, y1, z1], null for an empty or broken one. */
function worldBox({ mesh, matrix: M }: CoverItem): number[] | null {
  const b = meshBounds(mesh);
  if (!b) return null;
  const box = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  for (let c = 0; c < 8; c++) {
    const x = c & 1 ? b.max[0] : b.min[0];
    const y = c & 2 ? b.max[1] : b.min[1];
    const z = c & 4 ? b.max[2] : b.min[2];
    for (let a = 0; a < 3; a++) {
      const v = M[a] * x + M[a + 4] * y + M[a + 8] * z + M[a + 12];
      if (v < box[a]) box[a] = v;
      if (v > box[a + 3]) box[a + 3] = v;
    }
  }
  return box.every(Number.isFinite) ? box : null;
}

/** Whether something is so large that it may be a painted sky around the scene. */
const mayBeBackdrop = (b: number[]) =>
  Math.max(b[3] - b[0], b[4] - b[1]) > BACKDROP && b[5] - b[2] > BACKDROP / 3;

/**
 * The map of `items`, null when nothing of them counts. It reaches at most MAX_EXTENT metres, around
 * the middle of the items (or of `area`).
 */
export function coverMap(items: readonly CoverItem[], opts: CoverOptions = {}): CoverMap | null {
  const { slantX = 0, slantY = 0, below = Infinity, area } = opts;
  const parts: { p: Float64Array; tris: Int32Array; up: boolean; box: number[]; endless: boolean }[] = [];
  for (const item of items) {
    const { mesh, matrix: M } = item;
    const world = worldBox(item);
    if (!world || world[2] > below) continue;
    if (
      area &&
      !slantX &&
      !slantY &&
      (world[0] > area.x + area.r ||
        world[3] < area.x - area.r ||
        world[1] > area.y + area.r ||
        world[4] < area.y - area.r)
    )
      continue;
    const src = mesh.positions;
    const n = Math.floor(src.length / 3);
    const p = new Float64Array(n * 3);
    const box = [Infinity, Infinity, -Infinity, -Infinity];
    for (let i = 0; i < n; i++) {
      const x = src[i * 3];
      const y = src[i * 3 + 1];
      const z = src[i * 3 + 2];
      const wz = M[2] * x + M[6] * y + M[10] * z + M[14];
      const u = M[0] * x + M[4] * y + M[8] * z + M[12] - slantX * wz;
      const v = M[1] * x + M[5] * y + M[9] * z + M[13] - slantY * wz;
      p[i * 3] = u;
      p[i * 3 + 1] = v;
      p[i * 3 + 2] = wz;
      if (u < box[0]) box[0] = u;
      if (v < box[1]) box[1] = v;
      if (u > box[2]) box[2] = u;
      if (v > box[3]) box[3] = v;
    }
    if (box[2] > box[0] && box[3] > box[1] && box.every(Number.isFinite))
      parts.push({
        p,
        tris: surfaceTriangles(mesh).verts,
        up: mayBeBackdrop(world),
        box,
        endless: !!item.endless,
      });
  }
  if (!parts.length) return null;
  const ends = parts.filter((p) => !p.endless);
  const wide = ends.length < parts.length ? SHORE : 0;
  const range = (lo: 0 | 1): [number, number] => {
    if (area) return lo ? [area.y - area.r, area.y + area.r] : [area.x - area.r, area.x + area.r];
    if (!ends.length) return [-MAX_EXTENT / 4, MAX_EXTENT / 4];
    const mid = ends.map(({ box }) => (box[lo] + box[lo + 2]) / 2).sort((a, b) => a - b)[ends.length >> 1];
    const min = ends.reduce((m, { box }) => Math.min(m, box[lo]), Infinity) - wide;
    const max = ends.reduce((m, { box }) => Math.max(m, box[lo + 2]), -Infinity) + wide;
    return [Math.max(min, mid - MAX_EXTENT / 2), Math.min(max, mid + MAX_EXTENT / 2)];
  };
  const [x0, x1] = range(0);
  const [y0, y1] = range(1);
  const cell = Math.max(MIN_CELL, Math.max(x1 - x0, y1 - y0) / (MAX_CELLS - 1));
  const nx = Math.min(MAX_CELLS, Math.floor((x1 - x0) / cell) + 1);
  const ny = Math.min(MAX_CELLS, Math.floor((y1 - y0) / cell) + 1);
  const map: CoverMap = {
    x0,
    y0,
    cell,
    nx,
    ny,
    heights: new Float32Array(nx * ny).fill(-Infinity),
    slantX,
    slantY,
  };
  for (const { p, tris, up } of parts)
    for (let t = 0; t + 2 < tris.length; t += 3) raise(map, p, tris[t], tris[t + 1], tris[t + 2], below, up);
  return map;
}

/** Raises the cells whose centres lie under a triangle to it (`up`: only when it faces up). */
function raise(
  m: CoverMap,
  p: Float64Array,
  ia: number,
  ib: number,
  ic: number,
  below: number,
  up: boolean,
): void {
  const { heights, nx, ny, x0, y0, cell } = m;
  const a = ia * 3;
  const b = ib * 3;
  const c = ic * 3;
  // in cells from the centre of the first one
  const ax = (p[a] - x0) / cell - 0.5;
  const ay = (p[a + 1] - y0) / cell - 0.5;
  const bx = (p[b] - x0) / cell - 0.5;
  const by = (p[b + 1] - y0) / cell - 0.5;
  const cx = (p[c] - x0) / cell - 0.5;
  const cy = (p[c + 1] - y0) / cell - 0.5;
  const turn = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
  if (!(Math.abs(turn) > 1e-12) || !Number.isFinite(turn) || (up && turn < 0)) return;
  const i0 = Math.max(0, Math.ceil(Math.min(ax, bx, cx)));
  const i1 = Math.min(nx - 1, Math.floor(Math.max(ax, bx, cx)));
  const j0 = Math.max(0, Math.ceil(Math.min(ay, by, cy)));
  const j1 = Math.min(ny - 1, Math.floor(Math.max(ay, by, cy)));
  for (let j = j0; j <= j1; j++)
    for (let i = i0; i <= i1; i++) {
      const wb = ((i - ax) * (cy - ay) - (j - ay) * (cx - ax)) / turn;
      const wc = ((bx - ax) * (j - ay) - (by - ay) * (i - ax)) / turn;
      // (an edge shared by two triangles belongs to both)
      if (wb < -1e-9 || wc < -1e-9 || wb + wc > 1 + 1e-9) continue;
      const h = p[a + 2] + wb * (p[b + 2] - p[a + 2]) + wc * (p[c + 2] - p[a + 2]);
      const k = j * nx + i;
      if (h > heights[k] && h < below) heights[k] = h;
    }
}

/** The highest surface on the line that crosses z = 0 at (u, v); −Infinity where there is none. */
export function coverAt(m: CoverMap, u: number, v: number): number {
  const i = Math.floor((u - m.x0) / m.cell);
  const j = Math.floor((v - m.y0) / m.cell);
  return i >= 0 && j >= 0 && i < m.nx && j < m.ny ? m.heights[j * m.nx + i] : -Infinity;
}

/**
 * `coverAt`, evened out between the middles of the cells where the surface goes on from one to the next
 * (a slope), so that what lies on it does not stand on steps.
 */
export function smoothCoverAt(m: CoverMap, u: number, v: number): number {
  const at = coverAt(m, u, v);
  if (at === -Infinity) return at;
  const x = (u - m.x0) / m.cell - 0.5;
  const y = (v - m.y0) / m.cell - 0.5;
  const i = Math.floor(x);
  const j = Math.floor(y);
  if (i < 0 || j < 0 || i + 1 >= m.nx || j + 1 >= m.ny) return at;
  const k = j * m.nx + i;
  const a = m.heights[k];
  const b = m.heights[k + 1];
  const c = m.heights[k + m.nx];
  const d = m.heights[k + m.nx + 1];
  const most = 2 * m.cell;
  if (!(Math.max(a, b, c, d) - Math.min(a, b, c, d) < most)) return at;
  const fx = x - i;
  const fy = y - j;
  const lo = a + (b - a) * fx;
  const hi = c + (d - c) * fx;
  return lo + (hi - lo) * fy;
}

/** Heights at which the vertical line through (x, y) meets `items`, from the lowest to the highest. */
export function heightsAt(items: readonly CoverItem[], x: number, y: number): number[] {
  const out: number[] = [];
  for (const item of items) {
    const box = worldBox(item);
    if (!box || x < box[0] || x > box[3] || y < box[1] || y > box[4]) continue;
    const { mesh, matrix: M } = item;
    const p = mesh.positions;
    const up = mayBeBackdrop(box);
    const tris = surfaceTriangles(mesh).verts;
    const q = new Float64Array(9);
    for (let t = 0; t + 2 < tris.length; t += 3) {
      for (let k = 0; k < 3; k++) {
        const v = tris[t + k] * 3;
        q[k * 3] = M[0] * p[v] + M[4] * p[v + 1] + M[8] * p[v + 2] + M[12] - x;
        q[k * 3 + 1] = M[1] * p[v] + M[5] * p[v + 1] + M[9] * p[v + 2] + M[13] - y;
      }
      const wa = q[3] * q[7] - q[4] * q[6];
      const wb = q[6] * q[1] - q[7] * q[0];
      const wc = q[0] * q[4] - q[1] * q[3];
      if (!((wa >= 0 && wb >= 0 && wc >= 0) || (wa <= 0 && wb <= 0 && wc <= 0))) continue;
      const sum = wa + wb + wc;
      if (!(Math.abs(sum) > 1e-14) || (up && sum < 0)) continue;
      for (let k = 0; k < 3; k++) {
        const v = tris[t + k] * 3;
        q[k * 3 + 2] = M[2] * p[v] + M[6] * p[v + 1] + M[10] * p[v + 2] + M[14];
      }
      out.push((wa * q[2] + wb * q[5] + wc * q[8]) / sum);
    }
  }
  return out.sort((a, b) => a - b);
}

/** Room above a point (m) that things on it may take without being its ceiling. */
const HEADROOM = 1.2;

/** The height of what is over a point like a roof or a ceiling, Infinity under the open sky. */
export function ceilingOver(items: readonly CoverItem[], x: number, y: number, z: number): number {
  return heightsAt(items, x, y).find((h) => h > z + HEADROOM) ?? Infinity;
}
