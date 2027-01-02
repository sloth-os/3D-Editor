import type { PrintGround, PrintShape, PrintTrail } from '../doc/types';

/*
 * The prints of feet in snow, sand and mud, in pictures of a film (WorldSettings.ground.prints; fx/footprints.ts finds
 * where they are). A print is a hollow in the form of a sole with a rim round it. No surface is changed: the way of
 * the eye is followed into the hollow, and what it meets there is shaded with the slope and the light it has.
 */

/** Cells the prints lie in, by where they are (m). */
const CELL = 0.5;
/** A print belongs to surfaces this near over and under the foot (m): snow lies over what a foot stands on. */
const OVER = 0.24;
const UNDER = 0.12;
const STEPS = 7;
/** How roundly the parts of a sole run into one another, in lengths of the foot. */
const SMOOTH = 0.03;

const soft = (a: number, b: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/**
 * What a foot does to the ground: how deep it goes (m, a grown-up walking), how wide its edge falls and its rim
 * stands (m), how high the rim is against the depth, and what the light and the colour are in it.
 */
const GROUNDS: Record<
  PrintGround,
  { deep: number; edge: number; rim: number; high: number; tint: [number, number, number]; rough: number }
> = {
  SNOW: { deep: 0.075, edge: 0.013, rim: 0.03, high: 0.2, tint: [0.45, 0.57, 0.78], rough: 0 },
  SAND: { deep: 0.028, edge: 0.018, rim: 0.03, high: 0.4, tint: [0.54, 0.51, 0.49], rough: 0 },
  MUD: { deep: 0.022, edge: 0.01, rim: 0.016, high: 0.4, tint: [0.55, 0.53, 0.52], rough: -0.35 },
};

/** Ellipses a sole is made of: where along the foot and beside it, its half length and width, in lengths of the foot. */
const SHAPES: Record<PrintShape, readonly (readonly [number, number, number, number])[]> = {
  SHOE: [
    [0.16, 0, 0.2, 0.165],
    [0.42, 0.01, 0.34, 0.14],
    [0.7, -0.015, 0.32, 0.205],
  ],
  BARE: [
    [0.15, 0, 0.15, 0.12],
    [0.42, 0.035, 0.25, 0.075],
    [0.67, -0.01, 0.17, 0.16],
    [0.93, -0.085, 0.085, 0.055],
    [0.93, 0.015, 0.055, 0.035],
    [0.89, 0.075, 0.05, 0.032],
    [0.84, 0.125, 0.045, 0.03],
  ],
  PAW: [
    [0.38, 0, 0.26, 0.3],
    [0.76, -0.27, 0.14, 0.1],
    [0.92, -0.1, 0.15, 0.1],
    [0.92, 0.1, 0.15, 0.1],
    [0.76, 0.27, 0.14, 0.1],
  ],
  HOOF: [
    [0.5, -0.2, 0.5, 0.17],
    [0.5, 0.2, 0.5, 0.17],
  ],
};

interface Print {
  x: number;
  y: number;
  z: number;
  /** Along the foot. */
  c: number;
  s: number;
  length: number;
  side: number;
  deep: number;
  reach: number;
  parts: (typeof SHAPES)[PrintShape];
  on: (typeof GROUNDS)[PrintGround];
}

export class PrintShade {
  /** The answer of `at`: the slope of what is met, its share of the light and colour, and its roughness. */
  slopeX = 0;
  slopeY = 0;
  r = 1;
  g = 1;
  b = 1;
  rough = 0;

  /** The way to the sun (a unit vector); null: there is none. */
  sun: readonly [number, number, number] | null = null;

  private readonly cells = new Map<number, Print[]>();
  private near: readonly Print[] = [];
  private hollow = 0;
  private met: Print | null = null;

  /** `snowing`: how hard it snows now, which fills them. */
  constructor(trails: readonly PrintTrail[], snowing = 0) {
    for (const t of trails) {
      const on = GROUNDS[t.on];
      for (const [age, x, y, z, yaw, length, side, press] of t.steps) {
        const filled = (snowing * age) / 45 + (t.fades ? age / t.fades : 0);
        const deep = on.deep * press * Math.max(0, 1 - soft(0, 1, filled));
        if (!(deep > 0.001)) continue;
        const reach = length * 0.62 + on.rim * 2.5;
        const c = Math.cos(yaw);
        const s = Math.sin(yaw);
        const p: Print = { x, y, z, c, s, length, side, deep, reach, parts: SHAPES[t.shape], on };
        const mx = x + (c * length) / 2;
        const my = y + (s * length) / 2;
        for (let i = Math.floor((mx - reach) / CELL); i <= Math.floor((mx + reach) / CELL); i++)
          for (let j = Math.floor((my - reach) / CELL); j <= Math.floor((my + reach) / CELL); j++) {
            const k = this.key(i, j);
            const list = this.cells.get(k);
            if (list) list.push(p);
            else this.cells.set(k, [p]);
          }
      }
    }
  }

  private key(i: number, j: number): number {
    return (i + 1_048_576) * 2_097_152 + j + 1_048_576;
  }

  /** How far the ground at a place lies over (rims) or under (soles) where it lay before. */
  private height(x: number, y: number): number {
    let low = 0;
    let rim = 0;
    this.hollow = 0;
    for (const p of this.near) {
      const dx = x - p.x;
      const dy = y - p.y;
      const u = (dx * p.c + dy * p.s) / p.length;
      const v = ((dy * p.c - dx * p.s) * p.side) / p.length;
      if (u < -0.6 || u > 1.6 || v < -0.9 || v > 0.9) continue;
      // how far outside the sole (m), less than 0 in it
      let out = 9;
      for (const [cu, cv, a, b] of p.parts) {
        const e = (u - cu) / a;
        const f = (v - cv) / b;
        const r = Math.sqrt(e * e + f * f);
        // (the distance to an ellipse, near enough beside it)
        const d = r < 1e-6 ? -b : ((r - 1) * r) / Math.sqrt((e * e) / (a * a) + (f * f) / (b * b));
        // (one runs into the next)
        const t = Math.max(0, SMOOTH - Math.abs(out - d));
        out = Math.min(out, d) - (t * t) / (4 * SMOOTH);
      }
      out *= p.length;
      const { edge, rim: wide, high } = p.on;
      if (out < 0) {
        const k = soft(0, edge, -out);
        // the heel and the ball press deepest
        const press = 0.82 + 0.18 * Math.cos((u - 0.12) * 9);
        const h = -p.deep * k * press;
        if (h < low) {
          low = h;
          this.hollow = k;
          this.met = p;
        }
      }
      const q = (out - wide * 0.35) / wide;
      if (out > -edge && q < 2.5) {
        // crumbs, higher behind the toes than beside the foot
        const crumb =
          0.85 + 0.15 * Math.sin(x * 61 + 1.7 * Math.sin(y * 47)) * Math.sin(y * 53 + 1.3 * Math.sin(x * 59));
        const h = p.deep * high * Math.exp(-q * q * 1.6) * crumb * (0.75 + 0.35 * Math.abs(u - 0.45));
        if (h > rim) {
          rim = h;
          this.met ??= p;
        }
      }
    }
    return low < 0 ? low + rim * (1 - this.hollow) : rim;
  }

  /**
   * Looks at a point of the ground with the normal (ux, uy, uz), seen along (dx, dy, dz); `pixel`: metres of a pixel
   * there. False: no foot has been near it.
   */
  at(
    x: number,
    y: number,
    z: number,
    ux: number,
    uy: number,
    uz: number,
    dx: number,
    dy: number,
    dz: number,
    pixel: number,
  ): boolean {
    const list = this.cells.get(this.key(Math.floor(x / CELL), Math.floor(y / CELL)));
    if (!list || uz < 0.5) return false;
    this.near = list.filter((p) => z - p.z < OVER && z - p.z > -UNDER && pixel < p.length * 0.7);
    if (!this.near.length) return false;
    this.met = null;
    // how fast the eye's ray goes down against the ground
    const sinks = -(dx * ux + dy * uy + dz * uz);
    let px = x;
    let py = y;
    let h = this.height(px, py);
    if (h < 0 && sinks > 0.02) {
      const most = Math.min(0.3, 0.07 / sinks);
      let before = 0;
      for (let n = 1; n <= STEPS; n++) {
        const t = (most * n) / STEPS;
        if (-sinks * t <= this.height(x + dx * t, y + dy * t)) {
          let [a, b] = [before, t];
          for (let m = 0; m < 5; m++) {
            const c = (a + b) / 2;
            if (-sinks * c > this.height(x + dx * c, y + dy * c)) a = c;
            else b = c;
          }
          const at = (a + b) / 2;
          px = x + dx * at;
          py = y + dy * at;
          break;
        }
        before = t;
        px = x + dx * t;
        py = y + dy * t;
      }
      h = this.height(px, py);
    }
    if (!this.met) return false;
    const met = this.met as Print;
    const hollow = this.hollow;
    const e = Math.max(0.003, pixel * 0.6);
    const east = this.height(px + e, py);
    const west = this.height(px - e, py);
    const north = this.height(px, py + e);
    const south = this.height(px, py - e);
    this.slopeX = (east - west) / (2 * e);
    this.slopeY = (north - south) / (2 * e);
    if (h === 0 && this.slopeX === 0 && this.slopeY === 0) return false;
    // less light comes down to the bottom, least at the foot of its wall
    const down = Math.min(1, Math.max(0, -h / met.on.deep));
    const wall = Math.min(1, Math.sqrt(this.slopeX * this.slopeX + this.slopeY * this.slopeY) * 0.5);
    const shade = Math.max(hollow * 0.6, down) * (0.8 + 0.2 * wall);
    // the edge throws its shadow into the hollow
    let lit = 1;
    const { sun } = this;
    if (sun && h < -0.002) {
      const up = Math.max(0.15, sun[2]);
      const far = -h / up;
      for (let n = 1; n <= 4 && lit > 0; n++) {
        const t = (far * n) / 4;
        const over = h + t * up - this.height(px + sun[0] * t, py + sun[1] * t);
        lit = Math.min(lit, soft(-0.006, 0.003, over));
      }
      lit = 1 - 0.38 * (1 - lit);
    }
    const [r, g, b] = met.on.tint;
    this.r = (1 + (r - 1) * shade) * lit;
    this.g = (1 + (g - 1) * shade) * lit;
    this.b = (1 + (b - 1) * shade) * (1 + lit) * 0.5;
    this.rough = met.on.rough * shade;
    return true;
  }
}
