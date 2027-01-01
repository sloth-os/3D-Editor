import { Rng } from '../../generate/random';

/*
 * Round bumps of several sizes that repeat after one unit, as a cauliflower has them (one minus the distance to the
 * nearest of scattered points): what makes the skin of a cloud out of a heap of balls.
 */

const SIZE = 64;
const MASK = SIZE - 1;

let made: Float32Array | null = null;

/** One minus the distance to the nearest point, points one to a cell, `cells` cells to the unit. */
function bumps(out: Float32Array, cells: number, share: number, rng: Rng): void {
  const at = new Float32Array(cells ** 3 * 3);
  for (let i = 0; i < at.length; i++) at[i] = rng.next();
  const step = cells / SIZE;
  const wrap = (v: number) => (v + cells) % cells;
  for (let k = 0, o = 0; k < SIZE; k++)
    for (let j = 0; j < SIZE; j++)
      for (let i = 0; i < SIZE; i++, o++) {
        const x = (i + 0.5) * step;
        const y = (j + 0.5) * step;
        const z = (k + 0.5) * step;
        const cx = Math.floor(x);
        const cy = Math.floor(y);
        const cz = Math.floor(z);
        let best = 9;
        for (let c = cz - 1; c <= cz + 1; c++)
          for (let b = cy - 1; b <= cy + 1; b++)
            for (let a = cx - 1; a <= cx + 1; a++) {
              const q = 3 * ((wrap(c) * cells + wrap(b)) * cells + wrap(a));
              const dx = a + at[q] - x;
              const dy = b + at[q + 1] - y;
              const dz = c + at[q + 2] - z;
              const l = dx * dx + dy * dy + dz * dz;
              if (l < best) best = l;
            }
        out[o] += share * (1 - Math.sqrt(best));
      }
}

/** Mean of the bumps, taken off so that they move the skin in and out alike. */
let mean = 0;

function table(): Float32Array {
  if (made) return made;
  const rng = new Rng(0x636c6f75);
  const t = new Float32Array(SIZE ** 3);
  bumps(t, 4, 0.58, rng);
  bumps(t, 8, 0.28, rng);
  bumps(t, 16, 0.14, rng);
  mean = 0;
  for (const v of t) mean += v / t.length;
  for (let i = 0; i < t.length; i++) t[i] -= mean;
  return (made = t);
}

/** The bumps at a place, around 0 (about −0.5 … 0.4). */
export function billow(x: number, y: number, z: number): number {
  const t = made ?? table();
  const fx = x * SIZE;
  const fy = y * SIZE;
  const fz = z * SIZE;
  const ix = Math.floor(fx);
  const iy = Math.floor(fy);
  const iz = Math.floor(fz);
  const u = fx - ix;
  const v = fy - iy;
  const w = fz - iz;
  const i = ix & MASK;
  const i1 = (ix + 1) & MASK;
  const j = (iy & MASK) * SIZE;
  const j1 = ((iy + 1) & MASK) * SIZE;
  const k = (iz & MASK) * SIZE * SIZE;
  const k1 = ((iz + 1) & MASK) * SIZE * SIZE;
  const a = t[k + j + i] + u * (t[k + j + i1] - t[k + j + i]);
  const b = t[k + j1 + i] + u * (t[k + j1 + i1] - t[k + j1 + i]);
  const c = t[k1 + j + i] + u * (t[k1 + j + i1] - t[k1 + j + i]);
  const e = t[k1 + j1 + i] + u * (t[k1 + j1 + i1] - t[k1 + j1 + i]);
  const f = a + v * (b - a);
  return f + w * (c + v * (e - c) - f);
}
