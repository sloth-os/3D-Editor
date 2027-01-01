import { Rng } from '../../generate/random';
import type { Vec3 } from '../../math/types';

/*
 * The shapes clouds are made of: distances to the skin of a heap of balls, on a grid. A heap stands on a flat foot
 * of radius 1 at z = 0 (x is its long axis); the same few heaps stand in the whole sky, turned and stretched. What is
 * finer than a cell comes from the noise the distance is shifted with when a cloud is drawn (billows.ts).
 */

/** Distance a grid knows outside (and inside) the skin. */
export const HEAP_REACH = 0.22;
/** Cells to a unit. */
const FINE = 30;

export interface Heap {
  nx: number;
  ny: number;
  nz: number;
  /** Corner of the grid, and the cells to a unit. */
  min: Vec3;
  fine: number;
  /** Distance to the skin, negative inside. */
  d: Float32Array;
  /** Highest point of the balls. */
  top: number;
}

interface Ball {
  x: number;
  y: number;
  z: number;
  r: number;
}

/** Balls piled up: `tall` 0 (a loaf) … 1 (towers on a foot). */
function pile(rng: Rng, tall: number): Ball[] {
  const balls: Ball[] = [];
  const feet = 5 + Math.round(rng.range(0, 3));
  for (let i = 0; i < feet; i++) {
    const u = (i + 0.5) / feet - 0.5;
    const x = 1.45 * u + rng.spread(0.06);
    const r = (0.42 - 0.34 * Math.abs(u)) * rng.range(0.85, 1.12);
    balls.push({ x, y: rng.spread(0.2), z: r * rng.range(0.25, 0.45), r });
  }
  // two or three columns of different height that widen to a head
  if (tall > 0.5)
    for (let i = 0, n = 2 + Math.round(rng.next()); i < n; i++) {
      const at = ((i + rng.range(0.25, 0.75)) / n - 0.5) * 1.05;
      const high = tall * rng.range(0.45, 1) * (1.15 - 0.7 * Math.abs(at));
      const steps = Math.max(2, Math.round(high / 0.2));
      let y = rng.spread(0.12);
      let x = at;
      for (let k = 1; k <= steps; k++) {
        const t = k / steps;
        x += rng.spread(0.05);
        y += rng.spread(0.05);
        balls.push({
          x,
          y,
          z: 0.15 + t * high,
          r: (0.25 + 0.07 * Math.sin(Math.PI * t)) * rng.range(0.9, 1.1),
        });
      }
    }
  let last = balls.slice();
  const levels = tall > 0.5 ? 2 : 3;
  for (let level = 0; level < levels; level++) {
    const next: Ball[] = [];
    for (const b of last) {
      const n = level === 0 ? 3 : 2 + (rng.next() < 0.4 ? 1 : 0);
      for (let k = 0; k < n; k++) {
        const a = rng.range(0, 2 * Math.PI);
        // towers grow upwards, loaves to the sides as well
        const up = rng.range(tall > 0.5 ? -0.15 : 0.1, 1);
        const flat = Math.sqrt(1 - up * up);
        const r = b.r * rng.range(0.5, 0.76);
        const at = b.r * 0.8;
        next.push({
          x: b.x + Math.cos(a) * flat * at,
          y: b.y + Math.sin(a) * flat * at,
          z: b.z + up * at * 0.9,
          r,
        });
      }
    }
    balls.push(...next);
    last = next;
  }
  return balls;
}

/** The smaller of two distances, rounded where they meet over a width of `k`. */
const melt = (a: number, b: number, k: number): number => {
  const h = Math.max(0, k - Math.abs(a - b)) / k;
  return Math.min(a, b) - h * h * k * 0.25;
};

export function makeHeap(seed: number, tall: number): Heap {
  const balls = pile(new Rng(seed), tall);
  const lo: Vec3 = [Infinity, Infinity, 0];
  const hi: Vec3 = [-Infinity, -Infinity, 0];
  for (const b of balls) {
    lo[0] = Math.min(lo[0], b.x - b.r);
    lo[1] = Math.min(lo[1], b.y - b.r);
    hi[0] = Math.max(hi[0], b.x + b.r);
    hi[1] = Math.max(hi[1], b.y + b.r);
    hi[2] = Math.max(hi[2], b.z + b.r);
  }
  const m = HEAP_REACH;
  const min: Vec3 = [lo[0] - m, lo[1] - m, -m];
  const nx = Math.ceil((hi[0] + m - min[0]) * FINE) + 1;
  const ny = Math.ceil((hi[1] + m - min[1]) * FINE) + 1;
  const nz = Math.ceil((hi[2] + m - min[2]) * FINE) + 1;
  const d = new Float32Array(nx * ny * nz).fill(HEAP_REACH);
  const cell = (v: number, o: number) => (v - min[o]) * FINE;
  for (const b of balls) {
    const R = b.r + m;
    const x0 = Math.max(0, Math.floor(cell(b.x - R, 0)));
    const x1 = Math.min(nx - 1, Math.ceil(cell(b.x + R, 0)));
    const y0 = Math.max(0, Math.floor(cell(b.y - R, 1)));
    const y1 = Math.min(ny - 1, Math.ceil(cell(b.y + R, 1)));
    const z0 = Math.max(0, Math.floor(cell(b.z - R, 2)));
    const z1 = Math.min(nz - 1, Math.ceil(cell(b.z + R, 2)));
    for (let k = z0; k <= z1; k++) {
      const dz = min[2] + k / FINE - b.z;
      for (let j = y0; j <= y1; j++) {
        const dy = min[1] + j / FINE - b.y;
        const o = (k * ny + j) * nx;
        for (let i = x0; i <= x1; i++) {
          const dx = min[0] + i / FINE - b.x;
          const v = Math.sqrt(dx * dx + dy * dy + dz * dz) - b.r;
          if (v < m) d[o + i] = melt(d[o + i], v, 0.05);
        }
      }
    }
  }
  // the flat foot
  for (let k = 0; k < nz; k++) {
    const under = -(min[2] + k / FINE);
    for (let i = k * nx * ny; i < (k + 1) * nx * ny; i++) d[i] = -melt(-d[i], -under, 0.08);
  }
  return { nx, ny, nz, min, fine: FINE, d, top: hi[2] };
}

/** The distance at a place of a heap (`HEAP_REACH` outside the grid). */
export function heapAt(h: Heap, x: number, y: number, z: number): number {
  const { nx, ny, nz, min, fine, d } = h;
  const fx = (x - min[0]) * fine;
  const fy = (y - min[1]) * fine;
  const fz = (z - min[2]) * fine;
  if (!(fx >= 0 && fy >= 0 && fz >= 0) || fx >= nx - 1 || fy >= ny - 1 || fz >= nz - 1) return HEAP_REACH;
  const i = fx | 0;
  const j = fy | 0;
  const k = fz | 0;
  const u = fx - i;
  const v = fy - j;
  const w = fz - k;
  const o = (k * ny + j) * nx + i;
  const p = o + nx * ny;
  const a = d[o] + u * (d[o + 1] - d[o]);
  const b = d[o + nx] + u * (d[o + nx + 1] - d[o + nx]);
  const c = d[p] + u * (d[p + 1] - d[p]);
  const e = d[p + nx] + u * (d[p + nx + 1] - d[p + nx]);
  const f = a + v * (b - a);
  return f + w * (c + v * (e - c) - f);
}
