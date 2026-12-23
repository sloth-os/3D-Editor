import { hash01, streamKey } from '../instancing/random';

/*
 * Noise of the effects. In space: a gradient noise hashed from its lattice points, with its gradient,
 * and a flow without sources or sinks made of two of them (smoke that swirls by it neither piles up nor
 * tears holes). In pictures: two tiles from which smoke, mist and flames take their torn, lumpy edges.
 * Every number is a function of integers (lattice point, seed), so any frame on any machine sees the
 * same.
 */

/** Gradients of the lattice points: the middles of a cube's edges (four of them twice). */
const GRADIENTS = new Float64Array([
  1, 1, 0, -1, 1, 0, 1, -1, 0, -1, -1, 0, 1, 0, 1, -1, 0, 1, 1, 0, -1, -1, 0, -1, 0, 1, 1, 0, -1, 1, 0, 1, -1,
  0, -1, -1, 1, 1, 0, 0, -1, 1, -1, 1, 0, 0, -1, -1,
]);

/** Where in GRADIENTS the gradient of a lattice point starts. */
function gradientAt(ix: number, iy: number, iz: number, seed: number): number {
  let h = Math.imul(ix, 0x8da6b343) ^ Math.imul(iy, 0xd8163841) ^ Math.imul(iz, 0xcb1ab31f) ^ seed;
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
  h = Math.imul(h ^ (h >>> 12), 0x297a2d39);
  return ((h ^ (h >>> 15)) & 15) * 3;
}

/**
 * Gradient noise at a point, about −1…1, into `out`: its value, then its gradient (4 numbers).
 * `seed` is a 32-bit integer (instancing/random.ts streamKey).
 */
export function gradientNoise(x: number, y: number, z: number, seed: number, out: Float64Array): void {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fy = y - iy;
  const fz = z - iz;
  const u = fx * fx * fx * (fx * (fx * 6 - 15) + 10);
  const v = fy * fy * fy * (fy * (fy * 6 - 15) + 10);
  const w = fz * fz * fz * (fz * (fz * 6 - 15) + 10);
  const du = 30 * fx * fx * (fx * (fx - 2) + 1);
  const dv = 30 * fy * fy * (fy * (fy - 2) + 1);
  const dw = 30 * fz * fz * (fz * (fz - 2) + 1);
  let value = 0;
  let gx = 0;
  let gy = 0;
  let gz = 0;
  for (let c = 0; c < 8; c++) {
    const cx = c & 1;
    const cy = (c >> 1) & 1;
    const cz = c >> 2;
    const g = gradientAt(ix + cx, iy + cy, iz + cz, seed);
    const ax = GRADIENTS[g];
    const ay = GRADIENTS[g + 1];
    const az = GRADIENTS[g + 2];
    const dot = ax * (fx - cx) + ay * (fy - cy) + az * (fz - cz);
    const wx = cx ? u : 1 - u;
    const wy = cy ? v : 1 - v;
    const wz = cz ? w : 1 - w;
    const weight = wx * wy * wz;
    value += weight * dot;
    gx += weight * ax + (cx ? du : -du) * wy * wz * dot;
    gy += weight * ay + (cy ? dv : -dv) * wx * wz * dot;
    gz += weight * az + (cz ? dw : -dw) * wx * wy * dot;
  }
  out[0] = value;
  out[1] = gx;
  out[2] = gy;
  out[3] = gz;
}

const A = new Float64Array(4);
const B = new Float64Array(4);
/** Brings the mean square of `swirl` to 1 (measured over 100,000 points). */
const SWIRL_SCALE = 0.824;

/**
 * A flow that turns and folds without sources or sinks, its strength 1 (root mean square), into `out`
 * (3 numbers): the cross product of the gradients of two noises. `t` changes it slowly, about once per
 * unit.
 */
export function swirl(x: number, y: number, z: number, t: number, seed: number, out: Float64Array): void {
  gradientNoise(x + 0.31 * t, y - 0.23 * t, z + t, seed, A);
  gradientNoise(x + 17.31, y - 9.73 + 0.27 * t, z + 5.17 - 0.9 * t, seed ^ 0x51ed2701, B);
  out[0] = (A[2] * B[3] - A[3] * B[2]) * SWIRL_SCALE;
  out[1] = (A[3] * B[1] - A[1] * B[3]) * SWIRL_SCALE;
  out[2] = (A[1] * B[2] - A[2] * B[1]) * SWIRL_SCALE;
}

/** Pixels along a side of the noise tiles. */
export const NOISE_TILE = 256;

export interface NoiseTiles {
  /** Round lumps with creases between them, as on cauliflower and thick smoke: 0 in the creases. */
  lumps: Float32Array;
  /** Soft drifting wisps. */
  wisps: Float32Array;
}

let tiles: NoiseTiles | null = null;

/**
 * The tiles (NOISE_TILE² values each, repeating in both directions), made once. Their values are
 * spread evenly over 0…1, so that a threshold t cuts away a share t of the surface.
 */
export function noiseTiles(): NoiseTiles {
  if (tiles) return tiles;
  const n = NOISE_TILE;
  const lumps = new Float32Array(n * n);
  addLumps(lumps, 5, 0.56, 1);
  addLumps(lumps, 11, 0.28, 2);
  addLumps(lumps, 23, 0.16, 3);
  const wisps = new Float32Array(n * n);
  addWisps(wisps, 4, 1, 4);
  addWisps(wisps, 8, 0.5, 5);
  addWisps(wisps, 16, 0.25, 6);
  addWisps(wisps, 32, 0.12, 7);
  tiles = { lumps: spread(lumps), wisps: spread(wisps) };
  return tiles;
}

/** Adds round lumps around `cells`² scattered points of the tile (1 at a point, 0 far from all). */
function addLumps(out: Float32Array, cells: number, weight: number, seed: number): void {
  const n = NOISE_TILE;
  const key = streamKey(seed, 0x1a3b);
  const px = new Float64Array(cells * cells);
  const py = new Float64Array(cells * cells);
  for (let i = 0; i < cells * cells; i++) {
    px[i] = hash01(key, i, 0);
    py[i] = hash01(key, i, 1);
  }
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++) {
      const u = (x * cells) / n;
      const v = (y * cells) / n;
      const iu = Math.floor(u);
      const iv = Math.floor(v);
      let best = 8;
      for (let dv = -1; dv <= 1; dv++)
        for (let du = -1; du <= 1; du++) {
          const c = ((iv + dv + cells) % cells) * cells + ((iu + du + cells) % cells);
          const ex = iu + du + px[c] - u;
          const ey = iv + dv + py[c] - v;
          const d = ex * ex + ey * ey;
          if (d < best) best = d;
        }
      const h = 1 - best * 0.9;
      out[y * n + x] += weight * (h > 0 ? Math.sqrt(h) : 0);
    }
}

/** Directions of the wisps' gradients, a quarter turn in four steps (the rest by symmetry). */
const TURN = [1, 0, 0.92388, 0.382683, 0.707107, 0.707107, 0.382683, 0.92388];

/** Adds a gradient noise that repeats after `cells` lattice steps. */
function addWisps(out: Float32Array, cells: number, weight: number, seed: number): void {
  const n = NOISE_TILE;
  const key = streamKey(seed, 0x77e1);
  // one of 16 directions per lattice point
  const gx = new Float64Array(cells * cells);
  const gy = new Float64Array(cells * cells);
  for (let i = 0; i < cells * cells; i++) {
    const h = Math.floor(hash01(key, i, 0) * 16);
    const a = TURN[(h & 3) * 2];
    const b = TURN[(h & 3) * 2 + 1];
    const quarter = h >> 2;
    gx[i] = quarter === 0 ? a : quarter === 1 ? -b : quarter === 2 ? -a : b;
    gy[i] = quarter === 0 ? b : quarter === 1 ? a : quarter === 2 ? -b : -a;
  }
  const dot = (i: number, j: number, x: number, y: number) => {
    const c = (j % cells) * cells + (i % cells);
    return gx[c] * x + gy[c] * y;
  };
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++) {
      const u = (x * cells) / n;
      const v = (y * cells) / n;
      const i = Math.floor(u);
      const j = Math.floor(v);
      const fx = u - i;
      const fy = v - j;
      const sx = fx * fx * fx * (fx * (fx * 6 - 15) + 10);
      const sy = fy * fy * fy * (fy * (fy * 6 - 15) + 10);
      const a = dot(i, j, fx, fy);
      const b = dot(i + 1, j, fx - 1, fy);
      const c = dot(i, j + 1, fx, fy - 1);
      const d = dot(i + 1, j + 1, fx - 1, fy - 1);
      const lo = a + (b - a) * sx;
      const hi = c + (d - c) * sx;
      out[y * n + x] += weight * (lo + (hi - lo) * sy);
    }
}

/** Replaces every value by its rank among all of them, 0…1. */
function spread(a: Float32Array): Float32Array {
  const sorted = Float32Array.from(a).sort();
  const steps = 1024;
  const lo = sorted[0];
  const hi = sorted[sorted.length - 1];
  // the rank at evenly spaced values, looked up with interpolation: smooth, and no search per value
  const rank = new Float32Array(steps + 2);
  for (let i = 0, k = 0; i <= steps; i++) {
    const v = lo + ((hi - lo) * i) / steps;
    while (k < sorted.length && sorted[k] < v) k++;
    rank[i] = k / sorted.length;
  }
  rank[steps + 1] = 1;
  for (let i = 0; i < a.length; i++) {
    const f = ((a[i] - lo) / (hi - lo)) * steps;
    const k = Math.floor(f);
    a[i] = rank[k] + (rank[k + 1] - rank[k]) * (f - k);
  }
  return a;
}
