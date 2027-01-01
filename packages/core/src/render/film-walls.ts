import type { Vec3 } from '../math/types';
import { cornersOf, orthoView, type Bounds, type RenderView } from './view';

/*
 * Where the walls are, for the light that comes back from what is lit (film-bounce.ts): two nests of cells
 * around the camera, a fine one and a wide one, each cell solid or not. They are filled from a few depth
 * pictures out of the sky, which see every house, wall and hill from outside. That is enough to tell that
 * the sunlit street does not light the inside of a barn; what is smaller than a cell lets light pass.
 */

/** Cells along an edge of a nest, and half of that edge (metres). */
const CELLS = 128;
export const WALL_REACH = [8, 40];
/** Pixels of a side of a depth picture. */
const VIEW = 288;
/** How much farther than the wall a ray meets something may lie that is seen (metres, in cells of the nest at least two). */
const INTO = 0.5;
/** Farthest a ray is followed (metres). */
const FAR = 48;
/** Most corners whose ways are kept. */
const KEPT = 40000;

/** Depth keys of what stands still in the scene, seen through a view. */
export type WallPass = (view: RenderView, size: number) => Float32Array;

/** Most bytes the walls of a picture take with the ways kept for `n` directions. */
export const wallBytes = (n: number): number => WALL_REACH.length * CELLS ** 3 + KEPT * n * 4;

export class Walls {
  private readonly nests: { at: Vec3; cell: number; solid: Uint8Array }[];
  /** The ways found from each corner of the lattice of the light that comes back (−1: not looked yet). */
  private readonly found = new Map<number, Float32Array>();

  constructor(middles: readonly Vec3[], directions: readonly Vec3[], bounds: Bounds, pass: WallPass) {
    this.nests = middles.map((m, k) => {
      const reach = WALL_REACH[k];
      const cell = (2 * reach) / CELLS;
      const solid = new Uint8Array(CELLS ** 3);
      const at = m.map((v) => v - reach) as Vec3;
      for (const to of directions) {
        const F: Vec3 = [-to[0], -to[1], -to[2]];
        const depths = cornersOf(bounds).map((c) => c[0] * F[0] + c[1] * F[1] + c[2] * F[2]);
        const away = m[0] * F[0] + m[1] * F[1] + m[2] * F[2];
        // (the corners of the nest stick out of a picture as wide as the nest)
        const half = reach * 1.3;
        const view = orthoView(m, F, Math.abs(F[2]) > 0.99 ? [0, 1, 0] : [0, 0, 1], {
          left: -half,
          right: half,
          bottom: -half,
          top: half,
          near: Math.min(...depths) - away - 1,
          far: Math.max(...depths) - away + 1,
        });
        const keys = pass(view, VIEW);
        const { right: R, up: U, near, far } = view;
        const texel = (2 * half) / VIEW;
        for (let y = 0, i = 0; y < VIEW; y++)
          for (let x = 0; x < VIEW; x++, i++) {
            if (!(keys[i] > 0)) continue;
            const d = far - (keys[i] * (far - near)) / 2;
            const a = (x + 0.5 - VIEW / 2) * texel;
            const b = (VIEW / 2 - y - 0.5) * texel;
            const cx = Math.floor((m[0] + F[0] * d + R[0] * a + U[0] * b - at[0]) / cell);
            const cy = Math.floor((m[1] + F[1] * d + R[1] * a + U[1] * b - at[1]) / cell);
            const cz = Math.floor((m[2] + F[2] * d + R[2] * a + U[2] * b - at[2]) / cell);
            if (cx < 0 || cy < 0 || cz < 0 || cx >= CELLS || cy >= CELLS || cz >= CELLS) continue;
            solid[(cz * CELLS + cy) * CELLS + cx] = 1;
          }
      }
      return { at, cell, solid };
    });
  }

  /**
   * The ways in `n` directions of a corner of the lattice with this many cells, for the caller to fill in (−1) and
   * find again.
   */
  ways(ix: number, iy: number, iz: number, step: number, cells: number, n: number): Float32Array {
    const lattice = cells * 32 + (step & 31);
    const key = (((ix & 4095) * 4096 + (iy & 4095)) * 4096 + (iz & 4095)) * 4096 + lattice;
    let w = this.found.get(key);
    if (!w) {
      if (this.found.size >= KEPT) this.found.clear();
      this.found.set(key, (w = new Float32Array(n).fill(-1)));
    }
    return w;
  }

  /**
   * How far something can be that is seen from (x, y, z) in a direction (unit): the way to the first wall and
   * a little into it, Infinity when there is none.
   */
  way(x: number, y: number, z: number, dx: number, dy: number, dz: number): number {
    let t = 0;
    for (const { at, cell, solid } of this.nests) {
      const step = cell * 0.6;
      // (what is right beside the place is the face it lies on; and close to the ground every ray would run
      // through the cells of the ground: it starts from above them)
      if (t === 0) t = cell * 1.2;
      z += cell;
      for (; t < FAR; t += step) {
        const cx = Math.floor((x + dx * t - at[0]) / cell);
        const cy = Math.floor((y + dy * t - at[1]) / cell);
        const cz = Math.floor((z + dz * t - at[2]) / cell);
        if (cx < 0 || cy < 0 || cz < 0 || cx >= CELLS || cy >= CELLS || cz >= CELLS) break;
        if (solid[(cz * CELLS + cy) * CELLS + cx]) return t + Math.max(INTO, cell * 2);
      }
    }
    return Infinity;
  }
}
