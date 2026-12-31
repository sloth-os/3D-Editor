import type { Vec3 } from '../../math/types';
import type { SolidCaster } from '../space';
import type { BuiltProp } from './index';

/*
 * What a prop needs that somebody puts into a scene by hand, where no planner of a set thinks for them: the lamp
 * that burns in it (a glowing material lights nothing by itself), and for what hangs on a wall its height and
 * the wall.
 */

/** Height over the floor at which the origin of what hangs on a wall hangs (m). */
const HANGS: Readonly<Record<string, number>> = {
  torch: 1.75,
  banner: 3.4,
  picture: 1.6,
  wall_clock: 2.1,
  wall_shelf: 1.5,
  tool_board: 1.1,
  neon_sign: 3.4,
};
export const hangingHeight = (model: string): number | null => HANGS[model] ?? null;

export interface PropLight {
  /** In the prop's own coordinates. */
  at: Vec3;
  /** Watts. */
  energy: number;
  color: string;
  size: number;
}

interface Burning {
  /** What glows: its middle is where the lamp is. */
  slots: readonly string[];
  watts: number | ((params: Record<string, unknown>) => number);
  /** Absent: the colour of what glows. */
  color?: string;
  /** Radius of the lamp (m), and how far it stands before what glows, off the wall behind that. */
  size: number;
  before?: number;
}

const FIRE = '#ffa050';
const FLAME = '#ffb25e';
const BULB = '#ffc27a';
const LAMP_WATTS: Readonly<Record<string, number>> = {
  FLOOR: 55,
  TABLE: 32,
  HANGING: 60,
  DESK: 30,
  BULB: 40,
};
const sizeOf = (p: Record<string, unknown>): number => (typeof p.size === 'number' ? p.size : 1);

const BURNS: Readonly<Record<string, Burning>> = {
  torch: { slots: ['fire', 'fire_hot'], watts: 90, color: FIRE, size: 0.1, before: 0.2 },
  brazier: { slots: ['fire', 'fire_hot'], watts: 160, color: FIRE, size: 0.18 },
  campfire: { slots: ['fire', 'fire_hot'], watts: 220, color: '#ff9440', size: 0.25 },
  lantern_post: { slots: ['lamp'], watts: 70, color: FLAME, size: 0.1 },
  street_lamp: { slots: ['lamp'], watts: 200, color: BULB, size: 0.12 },
  city_lamp: { slots: ['lamp'], watts: 480, color: BULB, size: 0.2 },
  mine_frame: { slots: ['lamp'], watts: 110, color: FLAME, size: 0.12 },
  lamp: { slots: ['lamp'], watts: (p) => LAMP_WATTS[String(p.form)] ?? 40, color: '#ffb163', size: 0.08 },
  thing: { slots: ['lamp'], watts: (p) => (p.item === 'LANTERN' ? 26 : 0), color: '#ffae5e', size: 0.04 },
  neon_sign: { slots: ['neon', 'neon_b', 'neon_c'], watts: 90, size: 0.3, before: 0.2 },
  crystals: { slots: ['crystal', 'crystal_b'], watts: (p) => 90 * sizeOf(p), size: 0.3 },
  jellyfish: { slots: ['jelly', 'jelly_b'], watts: (p) => 100 * sizeOf(p), size: 0.4 },
};

/**
 * The lamp of a prop that burns; null for one that does not, or is not lit. `colorOf`: the colour of what glows.
 */
export function propLight(
  model: string,
  params: Record<string, unknown>,
  built: Pick<BuiltProp, 'mesh' | 'slots' | 'min' | 'max'>,
  colorOf: (slot: string) => string,
): PropLight | null {
  const burning = BURNS[model];
  if (!burning || params.lit === false) return null;
  const energy = typeof burning.watts === 'number' ? burning.watts : burning.watts(params);
  const glows = built.slots.map((t) => burning.slots.includes(t));
  const { positions, faces, faceMaterials } = built.mesh;
  const low: Vec3 = [Infinity, Infinity, Infinity];
  const high: Vec3 = [-Infinity, -Infinity, -Infinity];
  let slot = -1;
  faces.forEach((f, i) => {
    const m = faceMaterials[i];
    if (!glows[m]) return;
    if (slot < 0) slot = m;
    for (const v of f)
      for (let k = 0; k < 3; k++) {
        low[k] = Math.min(low[k], positions[3 * v + k]);
        high[k] = Math.max(high[k], positions[3 * v + k]);
      }
  });
  if (slot < 0 || !(energy > 0)) return null;
  const at = low.map((v, k) => (v + high[k]) / 2) as Vec3;
  at[1] -= burning.before ?? 0;
  return { at, energy, color: burning.color ?? colorOf(built.slots[slot]), size: burning.size };
}

/** How far off a wall is looked for (m), and in how many directions. */
const WALL_WITHIN_M = 20;
const ROUND = 36;
/** Something so uneven behind what hangs there (m) is no wall: a pillar, a crystal, a curtain before a window. */
const UNEVEN_M = 0.6;
/** One metre of that counts as so many metres farther off: rock is taken where no smooth wall is near. */
const UNEVEN_COSTS = 10;
/** A surface that leans more than this (its normal's part upwards) is no wall. */
const LEANS = 0.6;
/** From so far off a wall it is looked at whether it is one (m). */
const OFF_M = 0.5;

/**
 * The wall nearest to a place: the point on it, and the turn of what hangs there with its back to it. `size`: how
 * much of it that covers across and up, from its origin.
 */
export function nearestWall(
  rays: SolidCaster,
  from: Readonly<Vec3>,
  size: { half: number; below: number; above: number },
): { at: Vec3; yaw: number } | null {
  let best: { at: Vec3; yaw: number; cost: number } | null = null;
  const half = Math.max(0.15, size.half);
  for (let i = 0; i < ROUND; i++) {
    const d = (i * 2 * Math.PI) / ROUND;
    const hit = rays.cast(from, [Math.cos(d), Math.sin(d), 0], WALL_WITHIN_M);
    if (!hit || Math.abs(hit.normal[2]) > LEANS) continue;
    // from a step before the wall, square to it; a little aside when it ends there
    const sign = hit.normal[0] * Math.cos(d) + hit.normal[1] * Math.sin(d) > 0 ? -1 : 1;
    const out = Math.atan2(sign * hit.normal[1], sign * hit.normal[0]);
    const [nx, ny] = [Math.cos(out), Math.sin(out)];
    for (const aside of [0, half + 0.15, -half - 0.15]) {
      const x = hit.point[0] + nx * OFF_M - ny * aside;
      const y = hit.point[1] + ny * OFF_M + nx * aside;
      const far = [0, half, -half].flatMap((side) =>
        [0, size.above, -size.below].map(
          (up) =>
            rays.cast([x - ny * side, y + nx * side, from[2] + up], [-nx, -ny, 0], OFF_M + UNEVEN_M)
              ?.distance ?? Infinity,
        ),
      );
      const near = Math.min(...far);
      const uneven = Math.max(...far) - near;
      const cost = hit.distance + Math.abs(aside) + UNEVEN_COSTS * uneven;
      if (near < 0.05 || !(uneven <= UNEVEN_M) || (best && cost > best.cost - 1e-6)) continue;
      // before what stands out most behind it; its back to the wall
      best = { at: [x - nx * near, y - ny * near, from[2]], yaw: out + Math.PI / 2, cost };
    }
  }
  return best && { at: best.at, yaw: Math.atan2(Math.sin(best.yaw), Math.cos(best.yaw)) };
}
