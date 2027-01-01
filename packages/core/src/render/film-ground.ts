import type { GroundState } from '../doc/types';
import type { MeshData } from '../mesh/types';
import type { Mat4 } from '../math/types';
import type { MirrorImage } from './water';
import { orthoView, type Bounds, type RenderView } from './view';

/*
 * What the weather has left on the surfaces of a film picture: stone, earth, wood and cloth that are dark and shine
 * because they are wet, puddles on level ground with the rings of falling drops in them, and snow on what looks up.
 *
 * Two maps of the scene from straight above tell where the sky is open: under a roof, an arch, a cart or a tree it is
 * dry, with a soft edge, and a wall is dry under its eaves and wet further down. The patterns are noise in world
 * coordinates, so they go on from one thing to the next and stay where they are when the camera moves; for the same
 * reason the squares of the maps lie at fixed places of the world.
 *
 * The rasterizer asks for every shaded point (`at`) and gets another colour, roughness and normal.
 */

/** Squares along a side of a map, and their size (m) near the camera and far from it. */
const SIZE = 1024;
const CELLS = [0.05, 0.4] as const;
/** The maps move with the camera in steps (m): whole numbers of squares. */
const STEPS = [8, 64] as const;
/** How far before the camera the middle of a map lies (m). */
const AHEAD = [4, 32] as const;
const MOST_AHEAD = [40, 160] as const;
/** What is as wide and as long as this (m) is land. */
const LAND = 12;
/** What is smaller than this keeps nothing dry, and plants smaller than that neither (radius, m). */
const LEAST = 0.15;
const LEAST_PLANT = 0.9;
/** Things larger than this (m), and a third of it in height, may be a painted sky: only what looks up covers. */
const BACKDROP = 90;
/** Room over a surface in which something may be before it is a roof (m). */
const HEADROOM = 0.16;

export interface GroundThing {
  mesh: MeshData;
  matrix: Readonly<Mat4>;
  /** Middle of its box and the radius round it. */
  ball: readonly [number, number, number, number];
  /** Extent of its box. */
  box: readonly [number, number, number];
  plant: boolean;
}

/** Draws the depths of things into keys (1 − z, larger is nearer); `back`: also what looks away from the view. */
export type GroundPass = (v: RenderView, size: number, which: readonly number[], keys: Float32Array) => void;

/** The highest surface over every square of a part of the world. */
export interface RainMap {
  x0: number;
  y1: number;
  cell: number;
  size: number;
  heights: Float32Array;
  /** What it was drawn from. */
  what: readonly unknown[];
  /** The land itself near the camera, without what stands on it; null: there is none. */
  land: Land | null;
}

/** The land of a map: its height between the stones, how much higher it lies around, and how steep it is. */
interface Land {
  base: Float32Array;
  around: Float32Array;
  slope: Float32Array;
  /** How open the sky is, smoothly (0 to 1). */
  open: Float32Array;
  /** The heights of everything. */
  heights: Float32Array;
}

/** The maps of a document's last picture. */
export type KeptMaps = Map<number, RainMap>;

export const groundMapBytes = (): number => 10 * SIZE * SIZE * 4;

const snap = (x: number, step: number) => Math.round(x / step) * step;

/** Whether something is so wide and long that it is land. */
export const isLand = (t: Pick<GroundThing, 'box'>): boolean => t.box[0] > LAND && t.box[1] > LAND;

/** The maps round a camera; those of the last picture where nothing in them has changed. */
export function rainMaps(
  view: Pick<RenderView, 'eye' | 'forward' | 'proj' | 'ortho'>,
  bounds: Bounds,
  things: readonly GroundThing[],
  draw: GroundPass,
  kept: KeptMaps,
): RainMap[] {
  const [e, f] = [view.eye, view.forward];
  const top = Math.ceil(bounds.max[2] + 1);
  const low = Math.floor(bounds.min[2] - 1);
  return CELLS.map((cell, k) => {
    const half = (cell * SIZE) / 2;
    // (a long lens looks farther away)
    const ahead = Math.min(MOST_AHEAD[k], AHEAD[k] * (view.ortho ? 4 : Math.max(2, view.proj[5])));
    const x = snap(e[0] + f[0] * ahead, STEPS[k]);
    const y = snap(e[1] + f[1] * ahead, STEPS[k]);
    const which: number[] = [];
    const what: unknown[] = [x, y, top, low];
    things.forEach((t, i) => {
      const [bx, by, , r] = t.ball;
      if (r < (t.plant ? LEAST_PLANT : LEAST) || r < cell) return;
      if (Math.abs(bx - x) > half + r || Math.abs(by - y) > half + r) return;
      which.push(i);
      what.push(t.mesh, ...t.matrix);
    });
    const old = kept.get(k);
    if (old && old.what.length === what.length && old.what.every((v, i) => Object.is(v, what[i]))) return old;
    const v = orthoView([x, y, top], [0, 0, -1], [0, 1, 0], {
      ...{ left: -half, right: half, bottom: -half, top: half },
      ...{ near: 0, far: top - low },
    });
    const heights = new Float32Array(SIZE * SIZE);
    const sky = which.filter((i) => {
      const [bx, by, bz] = things[i].box;
      return Math.max(bx, by) > BACKDROP && bz > BACKDROP / 3;
    });
    const rest = which.filter((i) => !sky.includes(i));
    draw(v, SIZE, rest, heights);
    if (sky.length) draw(v, SIZE, [-1, ...sky], heights);
    const deep = (top - low) / 2;
    const metres = (keys: Float32Array) => {
      for (let i = 0; i < keys.length; i++) keys[i] = keys[i] > 0 ? top - (2 - keys[i]) * deep : -Infinity;
      return keys;
    };
    metres(heights);
    const wide = k ? [] : which.filter((i) => isLand(things[i]));
    let land: Land | null = null;
    if (wide.length) {
      const keys = new Float32Array(SIZE * SIZE);
      draw(v, SIZE, [-1, ...wide], keys);
      land = landOf(metres(keys), heights, cell);
    }
    const map = { x0: x - half, y1: y + half, cell, size: SIZE, heights, what, land };
    kept.set(k, map);
    return map;
  });
}

/** `a` evened out over squares of 2r + 1, a few times. What is not finite stays out of it. */
function blurred(a: Float32Array, r: number, times: number): Float32Array {
  const n = SIZE;
  let from = a;
  for (let t = 0; t < times * 2; t++) {
    const to = new Float32Array(a.length);
    const [step, line] = t & 1 ? [n, 1] : [1, n];
    for (let l = 0; l < n; l++) {
      let sum = 0;
      let count = 0;
      const o = l * line;
      const add = (i: number, k: number) => {
        const v = i >= 0 && i < n ? from[o + i * step] : -Infinity;
        if (v === -Infinity) return;
        sum += v * k;
        count += k;
      };
      for (let i = -r; i < r; i++) add(i, 1);
      for (let i = 0; i < n; i++) {
        add(i + r, 1);
        to[o + i * step] = count > 0 ? sum / count : -Infinity;
        add(i - r, -1);
      }
    }
    from = to;
  }
  return from;
}

/** The lowest of `a` within r squares to all sides. */
function lowest(a: Float32Array, r: number): Float32Array {
  const n = SIZE;
  let from = a;
  for (const [step, line] of [
    [1, n],
    [n, 1],
  ]) {
    const to = new Float32Array(a.length);
    for (let l = 0; l < n; l++)
      for (let i = 0, o = l * line; i < n; i++) {
        let low = Infinity;
        for (let j = Math.max(0, i - r); j <= i + r && j < n; j++) {
          const v = from[o + j * step];
          if (v < low && v !== -Infinity) low = v;
        }
        to[o + i * step] = low === Infinity ? -Infinity : low;
      }
    from = to;
  }
  return from;
}

/** Radius in which the ground between stones is looked for, and that round which it runs together (m). */
const BETWEEN = 0.15;
const TOGETHER = 1.5;

function landOf(land: Float32Array, heights: Float32Array, cell: number): Land {
  const base = blurred(lowest(land, Math.round(BETWEEN / cell)), Math.round(0.2 / cell), 2);
  const around = blurred(base, Math.round(TOGETHER / cell), 1);
  const slope = new Float32Array(base.length);
  const clear = new Float32Array(base.length);
  const step = 4;
  for (let j = 0, i = 0; j < SIZE; j++)
    for (let x = 0; x < SIZE; x++, i++) {
      around[i] -= base[i];
      clear[i] = heights[i] > base[i] + 0.35 ? 0 : 1;
      const [a, b] = [x + step < SIZE ? step : -step, j + step < SIZE ? step * SIZE : -step * SIZE];
      const s = Math.hypot(base[i + a] - base[i], base[i + b] - base[i]) / (step * cell);
      slope[i] = s < 10 ? s : 10;
    }
  return { base, around, slope, heights, open: blurred(clear, Math.round(0.2 / cell), 2) };
}

/** How high the land lies where the lower part of a picture shows it; null: no land is near. */
export function landInView(map: RainMap, view: Pick<RenderView, 'eye' | 'forward' | 'proj'>): number | null {
  const { land, size, cell, x0, y1 } = map;
  if (!land) return null;
  const at = (x: number, y: number): number => {
    const i = Math.min(size - 1, Math.max(0, Math.floor((x - x0) / cell)));
    const j = Math.min(size - 1, Math.max(0, Math.floor((y1 - y) / cell)));
    return land.base[j * size + i];
  };
  const [ex, ey, ez] = view.eye;
  const [fx, fy, fz] = view.forward;
  const h = Math.hypot(fx, fy);
  if (h < 1e-3) return at(ex, ey);
  const over = Math.max(0.1, ez - at(ex, ey));
  const down = Math.atan2(-fz, h) + Math.atan(0.5 / view.proj[5]);
  const far = Math.min(24, Math.max(1, down > 0.01 ? over / Math.tan(down) : 24));
  const z = at(ex + (fx / h) * far, ey + (fy / h) * far);
  return Number.isFinite(z) ? z : null;
}

/* ------------------------------------------------------------------ noise */

const TILE = 256;
let table: Float32Array | null = null;

const hash = (x: number, y: number, s: number): number => {
  let h = Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ Math.imul(s, 2147483647);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
};

/** Soft noise that repeats, in five sizes, spread so that each value from 0 to 1 is as frequent as any other. */
function noiseTable(): Float32Array {
  if (table) return table;
  const t = new Float32Array(TILE * TILE);
  for (let n = 4, a = 1, s = 1; n <= 64; n *= 2, a *= 0.55, s++)
    for (let y = 0; y < TILE; y++)
      for (let x = 0; x < TILE; x++) {
        const fx = (x * n) / TILE;
        const fy = (y * n) / TILE;
        const [i, j] = [Math.floor(fx), Math.floor(fy)];
        let u = fx - i;
        let v = fy - j;
        u = u * u * (3 - 2 * u);
        v = v * v * (3 - 2 * v);
        const [k, l] = [(i + 1) % n, (j + 1) % n];
        const lo = hash(i, j, s) * (1 - u) + hash(k, j, s) * u;
        const hi = hash(i, l, s) * (1 - u) + hash(k, l, s) * u;
        t[y * TILE + x] += a * (lo * (1 - v) + hi * v);
      }
  const order = Float32Array.from(t).sort();
  const at = new Map<number, number>();
  order.forEach((v, i) => at.set(v, i / (order.length - 1)));
  for (let i = 0; i < t.length; i++) t[i] = at.get(t[i])!;
  return (table = t);
}

/** The table at (x, y) in its own widths, evened out between its squares. */
function noise(t: Float32Array, x: number, y: number): number {
  const fx = (x - Math.floor(x)) * TILE;
  const fy = (y - Math.floor(y)) * TILE;
  const i = fx | 0;
  const j = fy | 0;
  const u = fx - i;
  const v = fy - j;
  const r = (j & (TILE - 1)) * TILE;
  const s = ((j + 1) & (TILE - 1)) * TILE;
  const a = i & (TILE - 1);
  const b = (i + 1) & (TILE - 1);
  const lo = t[r + a] + (t[r + b] - t[r + a]) * u;
  const hi = t[s + a] + (t[s + b] - t[s + a]) * u;
  return lo + (hi - lo) * v;
}

const soft = (a: number, b: number, x: number): number => {
  const s = (x - a) / (b - a);
  const t = s > 0 ? (s < 1 ? s : 1) : 0;
  return t * t * (3 - 2 * t);
};

/* ------------------------------------------------------------------ shading */

/** What a surface is made of, as the weather sees it. */
export type Drinks = 'PLAIN' | 'LEAF' | 'SKIN' | 'HAIR';

/** Colour of snow (linear). */
const SNOW = [0.83, 0.87, 0.93] as const;
/** What the bottom of a puddle is darkened to. */
const DEEP = [0.022, 0.021, 0.019] as const;
/** Normal z of the side of a stone that may lie under water, and the slope of land on which none stands. */
const STANDS = 0.3;
const RUNS_OFF = 0.14;
/** Depth of the deepest puddles (m). */
const DEEPEST = 0.075;
/** The largest share of level ground that puddles take. */
const MOST_PUDDLES = 0.5;
/** Width of a drop's ring (m), the square one drop falls into, and the seconds a ring lasts. */
const RING = 0.011;
const RING_CELL = 0.3;
const RING_LASTS = 0.6;
/** Snow shows its glints up to this size of a pixel (m). */
const GLINTS_TO = 0.012;
const GLINT_CELL = 0.014;

/** Directions from a point of the ground at which the sky over it is looked up (parts of EDGE). */
const ROUND = [1, 0.35, -0.35, 1, -1, -0.35, 0.35, -1] as const;
const EDGE = 0.14;
/** The slants rain comes to a wall with (metres out per metre up), how much falls so, and where the way is looked at. */
const SLANTS = [0.07, 0.5, 0.2, 0.3, 0.5, 0.2] as const;
const UPS = [0.35, 1.1, 3, 7] as const;

export class GroundShade {
  /** The answer of `at`. */
  r = 0;
  g = 0;
  b = 0;
  rough = 0;
  metallic = 0;
  nx = 0;
  ny = 0;
  nz = 1;
  /** How much of the point is snow, and how much is standing water. */
  snow = 0;
  water = 0;
  /** The scene upside down in the puddles, and the height (m) it is mirrored at. */
  mirror: MirrorImage | null = null;
  level = 0;
  /** What is being drawn is the snow that lies on the land (`snowBlanket`). */
  blanket = false;
  /** What is being drawn moves: people, what they carry, carts. Snow does not lie on it for long. */
  moves = false;
  private readonly table = noiseTable();
  private readonly seconds: number;
  private readonly rain: number;

  constructor(
    readonly state: GroundState,
    private readonly maps: readonly RainMap[],
  ) {
    this.seconds = state.time ?? 0;
    this.rain = state.rain ?? 0;
  }

  /** Whether a surface of that kind is changed at all. */
  get people(): number {
    const { people = 0, wet } = this.state;
    return Math.max(people, this.rain > 0 ? wet : wet * 0.45);
  }

  /** The highest surface over a place, −Infinity where nothing was drawn. */
  height(x: number, y: number): number {
    for (const m of this.maps) {
      const i = Math.floor((x - m.x0) / m.cell);
      const j = Math.floor((m.y1 - y) / m.cell);
      if (i >= 0 && j >= 0 && i < m.size && j < m.size) return m.heights[j * m.size + i];
    }
    return -Infinity;
  }

  /** Whether the ground before a low face lies so little under a point of it that the snow reaches up to there. */
  private buried(x: number, y: number, z: number, ux: number, uy: number, snow: number): boolean {
    const m = this.maps[0];
    const i = Math.floor((x + ux * 0.11 - m.x0) / m.cell);
    const j = Math.floor((m.y1 - y - uy * 0.11) / m.cell);
    if (i < 0 || j < 0 || i >= m.size || j >= m.size) return false;
    const drop = z - m.heights[j * m.size + i];
    return drop > -0.1 && drop < 0.16 * snow;
  }

  /** How far the water of a puddle stands over a point (m); not above 0: it is none. */
  private puddleOver(x: number, y: number, z: number): number {
    const T = this.table;
    let m =
      0.72 * noise(T, x / 15.7 + 0.13, y / 15.7 + 0.59) +
      0.28 * noise(T, (x * 0.8 + y * 0.6) / 5.1, (y * 0.8 - x * 0.6) / 5.1);
    const map = this.maps[0];
    const land = map.land;
    const fx = (x - map.x0) / map.cell - 0.5;
    const fy = (map.y1 - y) / map.cell - 0.5;
    const i = Math.floor(fx);
    const j = Math.floor(fy);
    let over = 0;
    let runs = 0;
    if (land && i >= 0 && j >= 0 && i + 1 < map.size && j + 1 < map.size) {
      const k = j * map.size + i;
      const B = land.base;
      const [u, v] = [fx - i, fy - j];
      const lo = B[k] + (B[k + 1] - B[k]) * u;
      const hi = B[k + map.size] + (B[k + map.size + 1] - B[k + map.size]) * u;
      over = z - (lo + (hi - lo) * v);
      // (what stands on the land has no puddles; steps and kerbs neither)
      if (!(over > -0.3 && over < 0.14)) return -1;
      // where the ground around lies higher it runs together
      m += Math.max(-0.12, Math.min(0.12, land.around[k] * 4));
      runs = land.slope[k];
    }
    const deep =
      (m - 1 + MOST_PUDDLES * this.state.puddles) * 0.36 * (1 - soft(RUNS_OFF * 0.45, RUNS_OFF, runs));
    return Math.min(DEEPEST, deep) - Math.max(0, over);
  }

  /** How open the sky is over a point with the normal n, 0 to 1. */
  open(x: number, y: number, z: number, nx: number, ny: number, nz: number, leaf = false): number {
    const flat = Math.sqrt(nx * nx + ny * ny);
    // (a crown keeps little off its own leaves)
    if (leaf) return this.height(x, y) > z + 2.2 ? 0 : soft(2.2, 0.3, this.height(x, y) - z);
    if (nz > 0.5) {
      // (its own slope comes near it from the sides)
      const room = HEADROOM + (EDGE * 1.1 * flat) / nz;
      let clear = 0;
      for (let k = 0; k < 8; k += 2)
        if (this.height(x + nx * 0.05 + ROUND[k] * EDGE, y + ny * 0.05 + ROUND[k + 1] * EDGE) <= z + room)
          clear += 0.25;
      return clear;
    }
    if (flat < 1e-3) return 0;
    const ux = nx / flat;
    const uy = ny / flat;
    let clear = 0;
    for (let s = 0; s < 6; s += 2) {
      let hit = false;
      for (let k = 0; k < 4 && !hit; k++) {
        const up = UPS[k];
        const out = 0.09 + SLANTS[s] * up;
        hit = this.height(x + ux * out, y + uy * out) > z + up;
      }
      if (!hit) clear += SLANTS[s + 1];
    }
    // (what hangs over looks down: nothing falls on it)
    return clear * soft(-0.55, 0, nz);
  }

  /**
   * A point of a surface: where it is, the normal of the thing (u), the normal with its relief (n), colour,
   * roughness and metal, what kind of stuff it is, and how many metres a pixel covers there. False: it is as it was.
   */
  at(
    x: number,
    y: number,
    z: number,
    ux: number,
    uy: number,
    uz: number,
    nx: number,
    ny: number,
    nz: number,
    r: number,
    g: number,
    b: number,
    rough: number,
    metallic: number,
    drinks: Drinks,
    pixel: number,
    relief: number,
  ): boolean {
    this.snow = this.water = 0;
    const { state, table: T } = this;
    const { moves } = this;
    let wet = moves ? this.people : state.wet;
    const snow = this.blanket
      ? 1
      : moves
        ? drinks === 'SKIN'
          ? 0
          : Math.min(0.55, state.snowing ?? 0)
        : state.snow;
    // (the face of a low step, as tiles have them, is buried with it)
    const step =
      !moves && snow > 0 && uz < 0.5 && uz > -0.3 && !this.blanket && this.buried(x, y, z, ux, uy, snow);
    const lies = snow > 0 && (uz > 0.2 || this.blanket || step);
    if (!(wet > 0) && !lies) return false;
    const open = this.blanket || step ? 1 : this.open(x, y, z, ux, uy, uz, drinks === 'LEAF');
    if (this.blanket) wet = 0;
    if (moves) wet = Math.max(state.people ?? 0, wet * open);
    else if (uz < 0.5 && open < 1) {
      // what falls before a wall springs up at its foot
      const out = 0.3 / Math.max(0.2, Math.sqrt(ux * ux + uy * uy));
      const foot = z - this.height(x + ux * out, y + uy * out);
      wet *= Math.max(open, foot > -0.1 && foot < 0.45 ? soft(0.45, 0.05, foot) * 0.8 : 0);
    } else wet *= open;
    if (!(wet > 0.004) && !(lies && open > 0)) return false;

    // ------------------------------------------------------- wet
    const porous =
      (1 - metallic) *
      (drinks === 'LEAF' ? 0.3 : drinks === 'SKIN' ? 0.08 : drinks === 'HAIR' ? 1 : soft(0.28, 0.72, rough));
    if (wet > 0.004) {
      if (!moves) {
        // it dries in patches, and runs down a wall in streaks
        const wall = uz < 0.5;
        const n = wall
          ? noise(T, (x * uy - y * ux) / 2.3, z / 21 + 0.37)
          : noise(T, x / 7.3 + 0.21, y / 7.3 + 0.67);
        wet = soft(n * 0.75, n * 0.75 + 0.3, wet * 1.05) * (wall ? 0.72 + 0.28 * n : 1);
      }
      const k = porous * wet;
      const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      const more = 1 + 0.22 * k;
      const dark = 1 - 0.58 * k;
      r = Math.max(0, lum + (r - lum) * more) * dark;
      g = Math.max(0, lum + (g - lum) * more) * dark;
      b = Math.max(0, lum + (b - lum) * more) * dark;
      const shiny = drinks === 'SKIN' ? 0.34 : drinks === 'HAIR' ? 0.3 : 0.1 + 0.14 * rough;
      if (shiny < rough) rough += (shiny - rough) * wet;
      // (water fills the finest of the relief)
      const fill = 0.45 * wet;
      nx += (ux - nx) * fill;
      ny += (uy - ny) * fill;
      nz += (uz - nz) * fill;
      if (state.puddles > 0 && !moves && uz > STANDS && porous > 0.1) {
        const level = this.puddleOver(x, y, z);
        const water = soft(0, 0.012, level) * soft(0.4, 0.8, open);
        if (water > 0) {
          this.water = water;
          const d = water * (0.35 + 0.4 * soft(0, 0.05, level));
          r += (DEEP[0] - r) * d;
          g += (DEEP[1] - g) * d;
          b += (DEEP[2] - b) * d;
          rough += (0.03 - rough) * water;
          // level, with a breath of wind over it
          const sway = 0.006;
          let wx = (noise(T, x / 1.9 + this.seconds * 0.05, y / 1.9) - 0.5) * sway;
          let wy = (noise(T, x / 1.9, y / 1.9 + this.seconds * 0.06 + 0.4) - 0.5) * sway;
          if (this.rain > 0) {
            this.rings(x, y, pixel);
            wx += this.ringX;
            wy += this.ringY;
            rough += Math.min(0.09, pixel * 4) * this.rain;
          }
          nx += (wx - nx) * water;
          ny += (wy - ny) * water;
          nz += (1 - nz) * water;
        }
      }
    }

    // ------------------------------------------------------- snow
    if (lies && open > 0) {
      const n = moves ? 0.5 : noise(T, x / 9.1 + 0.4, y / 9.1 + 0.11);
      const fine = moves ? 0.5 : noise(T, x / 1.3 + 0.7 * z, y / 1.3 + 0.3 * z);
      const up = uz + (nz - uz) * 0.5 + (fine - 0.5) * 0.14;
      // the more there is the steeper it lies; little of it lies in patches
      const from = drinks === 'LEAF' ? 0.75 - 0.75 * snow : 0.9 - 0.52 * snow;
      const holds = soft(from, from + 0.13, up);
      const much = moves ? snow : soft(n * 0.7 + fine * 0.18, n * 0.7 + fine * 0.18 + 0.28, snow * 1.18);
      const s = this.blanket ? 1 : step ? much : holds * much * soft(0, 0.8, open);
      if (s > 0) {
        this.snow = s;
        r += (SNOW[0] - r) * s;
        g += (SNOW[1] - g) * s;
        b += (SNOW[2] - b) * s;
        metallic *= 1 - s;
        rough += (0.78 - rough) * s;
        this.water *= 1 - s;
        let [sx, sy] = [ux, uy];
        if (!moves) {
          // drifts, and the grain of the surface where it can be seen
          const e = 0.02;
          sx -= (noise(T, (x + 0.2) / 11, y / 11) - noise(T, x / 11, y / 11)) * 1.1;
          sy -= (noise(T, x / 11, (y + 0.2) / 11) - noise(T, x / 11, y / 11)) * 1.1;
          const grain = 0.22 * soft(0.05, 0.008, pixel);
          if (grain > 0) {
            const here = noise(T, x / 1.1, y / 1.1);
            sx -= (noise(T, (x + e) / 1.1, y / 1.1) - here) * grain;
            sy -= (noise(T, x / 1.1, (y + e) / 1.1) - here) * grain;
          }
          if (pixel < GLINTS_TO && s > 0.6) {
            const i = Math.floor(x / GLINT_CELL);
            const j = Math.floor(y / GLINT_CELL);
            if (hash(i, j, 91) > 0.93) {
              rough = 0.3;
              sx += (hash(i, j, 92) - 0.5) * 1.1;
              sy += (hash(i, j, 93) - 0.5) * 1.1;
            }
          }
        }
        nx += (sx - nx) * s;
        ny += (sy - ny) * s;
        nz += (uz - nz) * s;
      }
    }
    const l = 1 / (Math.sqrt(nx * nx + ny * ny + nz * nz) || 1);
    this.nx = nx * l;
    this.ny = ny * l;
    this.nz = nz * l;
    this.r = r;
    this.g = g;
    this.b = b;
    this.rough = rough;
    this.metallic = metallic;
    return true;
  }

  private ringX = 0;
  private ringY = 0;

  /** The slope of the rings of drops that fell into the water round (x, y). */
  private rings(x: number, y: number, pixel: number): void {
    this.ringX = this.ringY = 0;
    const seen = Math.min(1, (RING * 1.6) / Math.max(1e-6, pixel));
    if (seen < 0.08) return;
    for (let layer = 0; layer < 3; layer++) {
      const [lx, ly] =
        layer === 1 ? [x * 0.8 - y * 0.6, x * 0.6 + y * 0.8] : [x + layer * 0.137, y + layer * 0.071];
      const i = Math.floor(lx / RING_CELL);
      const j = Math.floor(ly / RING_CELL);
      const t = this.seconds / RING_LASTS + hash(i, j, 11 + layer);
      const turn = Math.floor(t);
      if (hash(i, j, turn * 7 + layer) > 0.25 + 0.75 * this.rain) continue;
      const phase = t - turn;
      const dx = lx - (i + 0.36 + 0.28 * hash(i, turn, j + 31)) * RING_CELL;
      const dy = ly - (j + 0.36 + 0.28 * hash(j, turn, i + 57)) * RING_CELL;
      const d = Math.sqrt(dx * dx + dy * dy) || 1e-6;
      const off = (d - phase * 0.1) / RING;
      if (off > 2.5 || off < -3.5) continue;
      const k =
        (Math.sin(off * 2.4) * Math.exp(-0.35 * off * off) * (1 - phase) * (1 - phase) * 0.42 * seen) / d;
      const [gx, gy] = layer === 1 ? [dx * 0.8 + dy * 0.6, dy * 0.8 - dx * 0.6] : [dx, dy];
      this.ringX += gx * k;
      this.ringY += gy * k;
    }
  }
}

/* ------------------------------------------------------------------ snow on the land */

/** The snow lies as a sheet of its own this far round the middle of the near map (m), in squares of so many of the map. */
const SHEET = 20;
const SHEET_STEP = 2;
/** Depth of much snow (m). */
const DEPTH = 0.11;

/** How deep the snow lies on the land at a place of the world, over the ground between its stones; below 0: none. */
export function snowDepth(snow: number, x: number, y: number): number {
  const T = noiseTable();
  const n = 0.65 * noise(T, x / 9.1 + 0.4, y / 9.1 + 0.11) + 0.35 * noise(T, x / 2.3, y / 2.3 + 0.3);
  return DEPTH * (snow * 1.25 - 0.13 - 0.45 * (1 - snow) * n + 0.15 * n) - 0.012;
}

/** What the sheet of snow is made of: an array of points and its squares. */
export interface SnowSheet {
  positions: number[];
  faces: number[][];
}

let found = 0;

/**
 * How much of the neighbourhood of a square belongs to the same surface, a roof or a table, as the share of it that snow
 * lies on, 0 at its edge and where it is steep; its height without tiles goes to `found`.
 */
function top(heights: Float32Array, size: number, cell: number, k: number): number {
  const reach = 3;
  const step = 2;
  const here = heights[k];
  const [x, y] = [k % size, Math.floor(k / size)];
  let sum = 0;
  let count = 0;
  let gx = 0;
  let gy = 0;
  for (let j = -reach; j <= reach; j++)
    for (let i = -reach; i <= reach; i++) {
      const [u, v] = [x + i * step, y + j * step];
      if (u < 0 || v < 0 || u >= size || v >= size) return 0;
      const h = heights[v * size + u] - here;
      if (!(Math.abs(h) < 0.1 + 1.25 * step * cell * Math.hypot(i, j))) continue;
      sum += h;
      gx += h * i;
      gy += h * j;
      count++;
    }
  const all = (2 * reach + 1) ** 2;
  found = here + sum / count;
  // (the squares of i over a whole neighbourhood)
  const squares = (all * reach * (reach + 1)) / 3;
  const slope = Math.hypot(gx, gy) / (squares * step * cell);
  return soft(0.66, 0.97, count / all) * soft(1.15, 0.8, slope);
}

/**
 * The snow on the land near the camera as a surface over it: it fills the joints between stones first, lies deeper
 * in some places than in others, thins out under roofs and trees and at its own edge. Null: none lies, or no land.
 */
export function snowSheet(map: RainMap, snow: number): SnowSheet | null {
  const { land, size, cell, x0, y1 } = map;
  if (!land || !(snow > 0)) return null;
  const n = Math.round((2 * SHEET) / (cell * SHEET_STEP));
  const first = Math.round((size - n * SHEET_STEP) / 2);
  const at = new Int32Array((n + 1) * (n + 1)).fill(-1);
  const deep = new Float32Array(at.length).fill(-1);
  const under = new Float32Array(at.length);
  for (let j = 0; j <= n; j++)
    for (let i = 0; i <= n; i++) {
      const k = (first + j * SHEET_STEP) * size + first + i * SHEET_STEP;
      const p = j * (n + 1) + i;
      const x = x0 + (first + i * SHEET_STEP + 0.5) * cell;
      const y = y1 - (first + j * SHEET_STEP + 0.5) * cell;
      const edge = soft(0, 4, Math.min(i, j, n - i, n - j) * SHEET_STEP * cell);
      let open = land.open[k];
      if (land.heights[k] > land.base[k] + 0.35 || land.base[k] === -Infinity) {
        // a roof, a wall, a table: as far as there is a surface round the place
        open = top(land.heights, size, cell, k);
        under[p] = found;
        if (!(open > 0)) continue;
      } else {
        if (land.slope[k] > 1.2) continue;
        under[p] = land.base[k];
      }
      deep[p] = (snowDepth(snow, x, y) + 0.05) * open * edge - 0.05;
    }
  const positions: number[] = [];
  const faces: number[][] = [];
  const point = (i: number, j: number): number => {
    const p = j * (n + 1) + i;
    if (at[p] >= 0) return at[p];
    positions.push(
      x0 + (first + i * SHEET_STEP + 0.5) * cell,
      y1 - (first + j * SHEET_STEP + 0.5) * cell,
      under[p] + Math.max(-0.05, deep[p]),
    );
    return (at[p] = positions.length / 3 - 1);
  };
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++) {
      const p = j * (n + 1) + i;
      if (Math.max(deep[p], deep[p + 1], deep[p + n + 1], deep[p + n + 2]) <= -0.02) continue;
      const near = [p, p + 1, p + n + 1, p + n + 2];
      if (near.some((q) => deep[q] === -1)) continue;
      // (not from a roof down to the street)
      const all = near.map((q) => under[q]);
      if (Math.max(...all) - Math.min(...all) > 0.3) continue;
      faces.push([point(i, j + 1), point(i + 1, j + 1), point(i + 1, j), point(i, j)]);
    }
  return faces.length ? { positions, faces } : null;
}
