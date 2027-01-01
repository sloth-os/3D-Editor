import { NOISE_TILE, noiseTiles } from '../noise';

/*
 * Wakes: what boats leave on the water, as a map of height and foam seen from above. A boat's way over the
 * last seconds is a line of points with their age. Behind it lies a band of foam that widens and dissolves;
 * at both sides a crest runs out at the angle every wake has (about 19.5°), steeper the faster the boat.
 */

/**
 * Where a boat was: place in the water (a stream carries it along), age in seconds, speed (m/s), and its heading
 * there (unit vector).
 */
export interface WakePoint {
  x: number;
  y: number;
  age: number;
  speed: number;
  hx: number;
  hy: number;
}

export interface WakeTrack {
  /** Now first, then ever further back. */
  points: readonly WakePoint[];
  length: number;
  width: number;
}

export interface WakeMap {
  x0: number;
  y0: number;
  nx: number;
  ny: number;
  cell: number;
  height: Float32Array;
  foam: Float32Array;
}

/** Seconds a wake is seen. */
export const WAKE_SECONDS = 14;
/** Cells of the map along its longer side, at most, and their least size (m). */
const MOST = 512;
const CELL = 0.12;
/** Size of a grain of the lumps in the foam (m). */
const GRAIN = CELL / 3;
/** Half the angle of a wake, as the tangent. */
const SPREAD = 0.3536;

const smooth = (a: number, b: number, x: number): number => {
  const t = (x - a) / (b - a);
  return t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t);
};

/** The map of the wakes; null when no boat moves. */
export function wakeMap(tracks: readonly WakeTrack[]): WakeMap | null {
  const moving = tracks.filter((t) => t.points.some((p) => p.speed > 0.15));
  if (!moving.length) return null;
  let [minX, minY, maxX, maxY] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const t of moving)
    for (const p of t.points) {
      const r = t.width * 2.5 + reachOf(p) + t.length * 0.6;
      minX = Math.min(minX, p.x - r);
      minY = Math.min(minY, p.y - r);
      maxX = Math.max(maxX, p.x + r);
      maxY = Math.max(maxY, p.y + r);
    }
  // Sizes in steps, and cells at whole numbers of them: while the boat goes on they stay where they are in the water,
  // and what is drawn into them does not slide along with it.
  const least = Math.max(maxX - minX, maxY - minY) / (MOST - 2) / CELL;
  const cell = CELL * (least <= 1 ? 1 : 2 ** (Math.ceil(Math.log2(least) * 4) / 4));
  const x0 = Math.floor(minX / cell) * cell;
  const y0 = Math.floor(minY / cell) * cell;
  const nx = Math.ceil((maxX - x0) / cell) + 1;
  const ny = Math.ceil((maxY - y0) / cell) + 1;
  const map: WakeMap = {
    x0,
    y0,
    nx,
    ny,
    cell,
    height: new Float32Array(nx * ny),
    foam: new Float32Array(nx * ny),
  };
  for (const t of moving) lay(map, t);
  return map;
}

const reachOf = (p: WakePoint): number => Math.min(14, p.age * p.speed * SPREAD);

/** Adds the wake of one boat: every piece of its way draws the cells beside it. */
function lay(map: WakeMap, t: WakeTrack): void {
  const lumps = noiseTiles().lumps;
  const P = t.points;
  const done = new Float32Array(map.nx * map.ny).fill(Infinity);
  // what this boat makes of the water; the wakes of others are already in the map, and stay
  const height = new Float32Array(done.length);
  const foam = new Float32Array(done.length);
  for (let i = 0; i + 1 < P.length; i++) {
    const a = P[i];
    const b = P[i + 1];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const l2 = dx * dx + dy * dy;
    if (l2 < 1e-6) continue;
    const reach = t.width * 2.2 + reachOf(b) + 1;
    const i0 = Math.max(0, Math.floor((Math.min(a.x, b.x) - reach - map.x0) / map.cell));
    const i1 = Math.min(map.nx - 1, Math.ceil((Math.max(a.x, b.x) + reach - map.x0) / map.cell));
    const j0 = Math.max(0, Math.floor((Math.min(a.y, b.y) - reach - map.y0) / map.cell));
    const j1 = Math.min(map.ny - 1, Math.ceil((Math.max(a.y, b.y) + reach - map.y0) / map.cell));
    const first = i === 0;
    const last = i + 2 === P.length;
    for (let j = j0; j <= j1; j++)
      for (let k = i0; k <= i1; k++) {
        const x = map.x0 + k * map.cell;
        const y = map.y0 + j * map.cell;
        let u = ((x - a.x) * dx + (y - a.y) * dy) / l2;
        if ((u < 0 && !first) || (u > 1 && !last)) u = u < 0 ? 0 : 1;
        else if (u < 0 || u > 1) continue;
        const side = Math.hypot(x - a.x - u * dx, y - a.y - u * dy);
        if (side > reach) continue;
        const c = j * map.nx + k;
        // the nearest piece of the way speaks for a cell
        if (side >= done[c]) continue;
        const speed = a.speed + (b.speed - a.speed) * u;
        const age = a.age + (b.age - a.age) * u;
        const strong = smooth(0.2, 3.5, speed);
        if (strong <= 0) continue;
        done[c] = side;
        const old = smooth(WAKE_SECONDS, WAKE_SECONDS * 0.35, age);
        // the water its screw or its keel has stirred up
        const band = t.width * (0.36 + 0.1 * Math.min(5, age));
        const lump =
          lumps[
            (Math.round(y / GRAIN) & (NOISE_TILE - 1)) * NOISE_TILE +
              (Math.round(x / GRAIN) & (NOISE_TILE - 1))
          ];
        const wash = smooth(band, band * 0.25, side) * old * strong * (0.75 + 0.35 * lump);
        // the two arms, with a trough inside them and small crests following
        const arm = t.width * 0.45 + age * speed * SPREAD * 0.82;
        const off = side - arm;
        const wide = 0.35 + 0.1 * speed + 0.12 * age;
        const crest = Math.exp(-((off / wide) ** 2)) - 0.45 * Math.exp(-(((off + 1.6 * wide) / wide) ** 2));
        const arms = strong * Math.exp(-age / 5.5) * smooth(0, 0.5, age);
        height[c] = 0.09 * t.width * Math.sqrt(speed) * 0.6 * arms * crest - 0.03 * wash;
        foam[c] = Math.min(1, Math.max(0.9 * wash, 0.55 * arms * Math.max(0, crest) ** 2));
      }
  }
  for (let c = 0; c < done.length; c++) {
    map.height[c] += height[c];
    map.foam[c] = Math.max(map.foam[c], foam[c]);
  }
}

/** Height and foam of the wakes at a place in the water, into `out`. */
export function wakeAt(m: WakeMap, x: number, y: number, out: Float64Array): void {
  out[0] = 0;
  out[1] = 0;
  const u = (x - m.x0) / m.cell;
  const v = (y - m.y0) / m.cell;
  if (!(u >= 0 && v >= 0 && u < m.nx - 1 && v < m.ny - 1)) return;
  const i = Math.floor(u);
  const j = Math.floor(v);
  const fu = u - i;
  const fv = v - j;
  const c = j * m.nx + i;
  const a = (1 - fu) * (1 - fv);
  const b = fu * (1 - fv);
  const d = (1 - fu) * fv;
  const e = fu * fv;
  const { height, foam, nx } = m;
  out[0] = a * height[c] + b * height[c + 1] + d * height[c + nx] + e * height[c + nx + 1];
  out[1] = a * foam[c] + b * foam[c + 1] + d * foam[c + nx] + e * foam[c + nx + 1];
}
