import type { Vec3 } from '../../math/types';
import { billow } from './billows';
import { HEAP_REACH, heapAt, type Heap } from './heaps';

/*
 * One cloud as it is seen along a ray: how much of what is behind it comes through, and the light it throws towards
 * the eye. Sunlight is followed through the cloud on a coarse grid beforehand (`lightGrid`); light that bounces about inside
 * counts as the same light again, dimmed less and spread wider (after Wrenninge's "Art-directable multiple
 * volumetric scattering").
 */

export interface CloudPiece {
  heap: Heap;
  /** Where its foot stands, from the eye (km). */
  at: Vec3;
  /** Turn about Z; kilometres to a unit along its own axes. */
  yaw: number;
  size: Vec3;
  /** Width of the skin, from nothing to full, in units; how thick it is inside (optical depth of a unit). */
  soft: number;
  thick: number;
  /** How far the bumps move the skin, in units. */
  rough: number;
  /** Where in the bumps it lies. */
  salt: number;
}

/** The light clouds stand in, as radiance of a white wall in it. */
export interface CloudLight {
  /** Unit direction to the sun or moon. */
  sun: Vec3;
  direct: Vec3;
  /** From above, from the horizon, from below. */
  above: Vec3;
  below: Vec3;
}

const COARSE = 12;

/** A cloud ready to be looked at from one place, in one light. */
export class Cloud {
  /** Nearest distance to the eye (km), to sort by. */
  readonly near: number;
  /** Direction to the middle and the cosine of the half angle it is seen under. */
  readonly middle: Vec3;
  readonly cosWide: number;
  private readonly cos: number;
  private readonly sin: number;
  private readonly eye: Vec3;
  private depth: Float32Array | null = null;
  private gx = 0;
  private gy = 0;
  private gz = 0;

  constructor(
    readonly p: CloudPiece,
    private readonly light: CloudLight,
  ) {
    this.cos = Math.cos(p.yaw);
    this.sin = Math.sin(p.yaw);
    this.eye = this.inside(-p.at[0], -p.at[1], -p.at[2]);
    const h = p.heap;
    const mid: Vec3 = [
      h.min[0] + (h.nx - 1) / h.fine / 2,
      h.min[1] + (h.ny - 1) / h.fine / 2,
      h.min[2] + (h.nz - 1) / h.fine / 2,
    ];
    const half = Math.hypot(
      (mid[0] - h.min[0]) * p.size[0],
      (mid[1] - h.min[1]) * p.size[1],
      (mid[2] - h.min[2]) * p.size[2],
    );
    const x = mid[0] * p.size[0];
    const y = mid[1] * p.size[1];
    const c: Vec3 = [
      p.at[0] + this.cos * x - this.sin * y,
      p.at[1] + this.sin * x + this.cos * y,
      p.at[2] + mid[2] * p.size[2],
    ];
    const l = Math.hypot(...c) || 1e-9;
    this.middle = [c[0] / l, c[1] / l, c[2] / l];
    this.cosWide = l > half ? Math.sqrt(1 - (half / l) ** 2) : -1;
    this.near = Math.max(0, l - half);
  }

  /** A way in the world as one in the cloud's units. */
  private inside(x: number, y: number, z: number): Vec3 {
    const { size } = this.p;
    return [(this.cos * x + this.sin * y) / size[0], (this.cos * y - this.sin * x) / size[1], z / size[2]];
  }

  /** How much cloud lies between each place and the sun, in units of full density. */
  private lightGrid(): Float32Array {
    const { heap: h } = this.p;
    const s = this.inside(...this.light.sun);
    const l = Math.hypot(...s);
    const [sx, sy, sz] = [s[0] / l, s[1] / l, s[2] / l];
    const nx = (this.gx = Math.ceil(((h.nx - 1) / h.fine) * COARSE) + 1);
    const ny = (this.gy = Math.ceil(((h.ny - 1) / h.fine) * COARSE) + 1);
    const nz = (this.gz = Math.ceil(((h.nz - 1) / h.fine) * COARSE) + 1);
    const out = new Float32Array(nx * ny * nz);
    for (let k = 0, o = 0; k < nz; k++)
      for (let j = 0; j < ny; j++)
        for (let i = 0; i < nx; i++, o++) {
          const x = h.min[0] + i / COARSE;
          const y = h.min[1] + j / COARSE;
          const z = h.min[2] + k / COARSE;
          let sum = 0;
          let t = 0.03;
          let step = 0.06;
          for (let n = 0; n < 11; n++) {
            const d = heapAt(h, x + sx * t, y + sy * t, z + sz * t);
            if (d < 0) sum += step * Math.min(1, -d / 0.06);
            t += step;
            step *= 1.18;
          }
          out[o] = sum;
        }
    return out;
  }

  private shade(x: number, y: number, z: number): number {
    const g = this.depth!;
    const { min } = this.p.heap;
    const { gx: nx, gy: ny, gz: nz } = this;
    const fx = Math.max(0, Math.min(nx - 1.001, (x - min[0]) * COARSE));
    const fy = Math.max(0, Math.min(ny - 1.001, (y - min[1]) * COARSE));
    const fz = Math.max(0, Math.min(nz - 1.001, (z - min[2]) * COARSE));
    const i = fx | 0;
    const j = fy | 0;
    const k = fz | 0;
    const u = fx - i;
    const v = fy - j;
    const w = fz - k;
    const o = (k * ny + j) * nx + i;
    const p = o + nx * ny;
    const a = g[o] + u * (g[o + 1] - g[o]);
    const b = g[o + nx] + u * (g[o + nx + 1] - g[o + nx]);
    const c = g[p] + u * (g[p + 1] - g[p]);
    const e = g[p + nx] + u * (g[p + nx + 1] - g[p + nx]);
    const f = a + v * (b - a);
    return f + w * (c + v * (e - c) - f);
  }

  /**
   * Follows the ray (unit direction) through the cloud: `out` is [red, green, blue, what comes through], and light is
   * added behind what `out` holds already. `pixel`: width of a pixel (radians).
   */
  look(dx: number, dy: number, dz: number, pixel: number, out: Float64Array | number[]): void {
    const { heap: h, soft, thick, rough, salt } = this.p;
    const d = this.inside(dx, dy, dz);
    const e = this.eye;
    // in and out of the grid
    let t0 = 0;
    let t1 = Infinity;
    for (let a = 0; a < 3; a++) {
      const lo = h.min[a] - e[a];
      const hi = lo + ((a === 0 ? h.nx : a === 1 ? h.ny : h.nz) - 1) / h.fine;
      if (Math.abs(d[a]) < 1e-9) {
        if (lo > 0 || hi < 0) return;
        continue;
      }
      const p = lo / d[a];
      const q = hi / d[a];
      t0 = Math.max(t0, Math.min(p, q));
      t1 = Math.min(t1, Math.max(p, q));
    }
    if (!(t1 > t0)) return;
    if (!this.depth) this.depth = this.lightGrid();
    const speed = Math.hypot(d[0], d[1], d[2]);
    const { sun, direct, above, below } = this.light;
    const cos = dx * sun[0] + dy * sun[1] + dz * sun[2];
    const hg = (g: number) => (1 - g * g) / (1 + g * g - 2 * g * cos) ** 1.5;
    // straight light, and twice what has bounced: dimmed less, spread wider
    const p1 = 0.62 * hg(0.72) * 0.5 + 0.62 * hg(-0.25) * 0.62;
    const p2 = 0.3 * hg(0.4);
    const p3 = 0.2;
    const s = this.inside(...sun);
    const sl = Math.hypot(...s);
    const near = 0.045;
    const [nx, ny, nz] = [(s[0] / sl) * near, (s[1] / sl) * near, (s[2] / sl) * near];
    const fine = pixel * this.near * speed < 0.02;
    const reach = rough * 0.5;
    const f1 = 0.85;
    const f2 = 3.1;
    let T = out[3];
    let t = t0;
    let r = out[0];
    let g = out[1];
    let b = out[2];
    const skin = (x: number, y: number, z: number, sd: number): number => {
      let v = sd - rough * billow(x * f1 + salt, y * f1 + salt * 1.7, z * f1 * 1.1);
      if (fine && v < 0.05) v -= rough * 0.22 * billow(x * f2, y * f2 + salt, z * f2);
      return v;
    };
    for (let n = 0; n < 220 && t < t1; n++) {
      const x = e[0] + d[0] * t;
      const y = e[1] + d[1] * t;
      const z = e[2] + d[2] * t;
      const sd = heapAt(h, x, y, z);
      if (sd > reach + 0.012) {
        t += Math.max(0.012, (sd - reach) * 0.9) / speed;
        continue;
      }
      const v = skin(x, y, z, sd);
      if (v >= 0) {
        t += Math.max(0.01, v * 0.6) / speed;
        continue;
      }
      const full = Math.min(1, -v / soft);
      const density = full * full * (3 - 2 * full);
      const step = Math.min(0.05, 0.012 + 0.5 / (thick * (density + 0.05)));
      const through = Math.exp(-thick * density * step);
      // the sun: the coarse grid, and the near bumps themselves
      const sx = x + nx;
      const sy = y + ny;
      const sz = z + nz;
      const nv = skin(sx, sy, sz, heapAt(h, sx, sy, sz));
      const nd = nv < 0 ? Math.min(1, -nv / soft) : 0;
      const tau = thick * (this.shade(x, y, z) * 0.55 + nd * near * 0.6);
      const lit = p1 * Math.exp(-tau) + p2 * Math.exp(-tau * 0.3) + p3 * Math.exp(-tau * 0.08);
      // the light from all around: less in the folds and deep inside
      const open = heapAt(h, x, y, z + 0.16);
      const fold = Math.max(0, Math.min(1, 0.45 + open / 0.3));
      const up = Math.max(0, Math.min(1, z / (0.62 * Math.max(0.5, h.top))));
      const around = (0.32 + 0.68 * fold) * (0.34 + 0.66 * up);
      const floor = 0.55 * (1 - up);
      const k = T * (1 - through);
      r += k * (direct[0] * lit + above[0] * around + below[0] * floor);
      g += k * (direct[1] * lit + above[1] * around + below[1] * floor);
      b += k * (direct[2] * lit + above[2] * around + below[2] * floor);
      T *= through;
      if (T < 0.004) {
        T = 0;
        break;
      }
      t += step / speed;
    }
    out[0] = r;
    out[1] = g;
    out[2] = b;
    out[3] = T;
  }
}

export { HEAP_REACH };
