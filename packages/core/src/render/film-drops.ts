import type { PaneDrops } from '../doc/types';

/*
 * Drops on window panes in pictures of a film (WorldSettings.ground.panes): beads that gather, and runs that wander
 * down and take them along. All of it is a function of the place on the pane, the seed and the seconds since the first
 * drop, in metres of the world, so panes side by side have other drops and no frame needs the one before.
 */

/** Materials that are panes by their name; the glass of lamps, lenses and bottles is none. */
const PANE = /glass|pane|window/i;
const ROUND = /(lamp|lens|lantern|bottle|bulb|jar|drinking|eye|sun|spectacle)s?[ _-]*glass/i;
export const isPane = (name: string | undefined): boolean => !!name && PANE.test(name) && !ROUND.test(name);

/** Two numbers from 0 to 1 for a cell. */
function hash(i: number, j: number, k: number, out: Float64Array): void {
  let h = Math.imul(i | 0, 0x1f1f1f1f) ^ Math.imul(j | 0, 0x5f356495) ^ Math.imul(k | 0, 0x2c1b3c6d);
  for (let n = 0; n < 4; n++) {
    h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
    h ^= h >>> 12;
    out[n] = (h >>> 0) / 4294967296;
  }
}

const soft = (a: number, b: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** Cells the beads lie in, one each, and their radii (m). */
const BEADS = [
  { cell: 0.019, least: 0.002, most: 0.0052 },
  { cell: 0.052, least: 0.005, most: 0.0125 },
] as const;
/** Width of the strip a run wanders in, and the height after which the next follows it (m). */
const STRIP = 0.085;
const DROP = 1.5;

/** How much of a place is under a drop, and where in the drop it is. */
export class PaneShade {
  /** Cover, 0 to 1. */
  cover = 0;
  /** Place in the drop from its middle, along the pane and up, −1 to 1. */
  across = 0;
  up = 0;
  private readonly h = new Float64Array(4);
  private readonly amount: number;
  private readonly seconds: number;
  private readonly seed: number;

  constructor(p: PaneDrops) {
    this.amount = Math.min(1, Math.max(0, p.amount));
    this.seconds = Math.max(0, p.seconds ?? 600);
    this.seed = Math.round(p.seed);
  }

  /** Looks at a place of a pane with the level normal (ux, uy); `pixel`: metres of a pixel there. */
  at(x: number, y: number, z: number, ux: number, uy: number, pixel: number): boolean {
    this.cover = this.across = this.up = 0;
    const l = Math.sqrt(ux * ux + uy * uy);
    if (l < 0.5 || !(this.seconds > 0)) return false;
    // both faces of a pane have the same drops
    const turn = ux < -1e-3 || (Math.abs(ux) <= 1e-3 && uy < 0) ? -1 / l : 1 / l;
    const s = (y * ux - x * uy) * turn;
    const side = Math.round(Math.atan2(uy * turn, ux * turn) * 8) * 977 + this.seed * 131;
    const { amount, seconds, h } = this;

    // the run of this strip and of its neighbour, the one in front counts
    let wiped = 0;
    for (const shift of [0, 0.5]) {
      const strip = Math.floor(s / STRIP + shift);
      hash(strip, side + (shift ? 17 : 0), 7, h);
      if (h[0] > amount * 0.75) continue;
      const speed = 0.05 + 0.13 * h[1];
      const way = speed * (seconds + 1.6 * h[2] * Math.sin(seconds * (0.7 + h[3]) + 6 * h[1])) + DROP * h[3];
      // how far over the head of its run a place is; the run before is DROP further down
      const over = z + way - DROP * Math.floor((z + way) / DROP);
      const run = Math.floor((z + way) / DROP);
      if (way - DROP * h[3] < over - 0.01) continue;
      hash(strip, side + run, 11, h);
      const middle = (strip - shift + 0.5 + 0.3 * (h[0] - 0.5)) * STRIP;
      const bend = Math.sin(z * (9 + 6 * h[1]) + 6.3 * h[2]) * 0.007 + Math.sin(z * 37 + h[3] * 9) * 0.0018;
      const d = s - middle - bend;
      const r = 0.006 + 0.005 * h[3];
      // (small at the top of its way, and gone at its end)
      const size = r * soft(DROP, DROP - 0.1, over + 0.02);
      const above = over > DROP / 2 ? over - DROP : over;
      if (above > -size && above < size * 1.9) {
        const v = above > 0 ? above / (size * 1.9) : above / size;
        const u = d / (size * (above > 0 ? 1 - 0.45 * v : 1));
        this.take(u, v, size, pixel);
      } else if (over < 0.85) {
        const thin = r * (0.62 - 0.6 * over) * (0.75 + 0.25 * Math.sin(z * 120 + h[1] * 20));
        if (thin > 0.0004 && Math.abs(d) < thin) this.take(d / thin, 0, thin, pixel, 0.6);
      }
      wiped = Math.max(wiped, soft(0.011, 0.006, Math.abs(d)) * soft(0.9, 0.3, over));
    }

    for (let n = 0; n < BEADS.length; n++) {
      const b = BEADS[n];
      const i0 = Math.floor(s / b.cell);
      const j0 = Math.floor(z / b.cell);
      hash(i0, j0, side + n * 53, h);
      const comes = h[0] / (0.1 + 0.7 * amount);
      if (comes > 1) continue;
      // each comes at its own time, and then grows a little
      const since = seconds - comes * 14;
      if (since <= 0) continue;
      hash(i0, j0, side + n * 53 + 29, h);
      const r =
        (b.least + (b.most - b.least) * h[0] * h[0]) * (0.45 + 0.55 * soft(0, 9, since)) * (1 - wiped);
      if (r < b.least * 0.3) continue;
      const room = b.cell / 2 - r;
      const u = (s - (i0 + 0.5) * b.cell - (h[1] - 0.5) * 2 * room) / r;
      const v = (z - (j0 + 0.5) * b.cell - (h[2] - 0.5) * 2 * room) / r;
      // (heavier below)
      this.take(u * (1 + 0.16 * v), v, r, pixel);
    }
    return this.cover > 0.01;
  }

  /** A drop at u, v (1 at its rim): the one that covers most counts. */
  private take(u: number, v: number, radius: number, pixel: number, most = 1): void {
    const d = Math.sqrt(u * u + v * v);
    const edge = Math.min(1.2, pixel / radius);
    const k = soft(1 + edge * 0.5, 1 - 0.12 - edge * 0.5, d) * most;
    if (k <= this.cover) return;
    this.cover = k;
    const n = d > 1 ? 1 / d : 1;
    // (what is smaller than a pixel has no sides one could see)
    const seen = Math.min(1, radius / Math.max(1e-6, pixel * 0.6));
    this.across = u * n * seen;
    this.up = v * n * seen;
  }
}
