import type { TableBefore } from '../clips/act/perform';
import type { Side } from '../desk/characters/rig';
import type { Vec3 } from '../math/types';
import type { SolidCaster } from '../sets/space';

/*
 * What somebody has before them that hands lie on: a table, a desk, a counter. Found by rays from above, so that it is
 * the thing as it is built, whoever built it and however it stands.
 */

/** Whose table is looked for. */
export interface AtTable {
  /** Where they are, and the way they face. */
  at: Readonly<Vec3>;
  yaw: number;
  /** A table is higher than this and lower than that (world, m). */
  low: number;
  high: number;
  height: number;
  /** From the middle to a shoulder, and the length of an arm to the wrist (m). */
  shoulder: number;
  arm: number;
}

/** Steps of the grid that is looked at, and half its width, in metres. */
const STEP = 0.03;
const WIDE = 0.56;
/** Two heights are one top (m); what stands higher on it than this is in a hand's way. */
const SAME = 0.012;
/** How far one leans forward for the hands to lie on it (degrees). */
const LEANS = [0, 5, 10, 15, 20];

/** The table before somebody, by their own place and way; null when there is none near enough for the hands. */
export function tableBefore(
  rays: Pick<SolidCaster, 'cast'>,
  o: AtTable,
): (TableBefore & { lean: number }) | null {
  const [c, s] = [Math.cos(o.yaw), Math.sin(o.yaw)];
  const reach = 0.95 * o.arm;
  const near = 0.06 * o.height;
  const rows = Math.ceil((reach + 0.24 * o.height - near) / STEP);
  const half = Math.ceil(WIDE / STEP);
  const heights = new Map<string, number>();
  const counts = new Map<number, number>();
  // (the left of somebody who faces −Y is +X)
  const probe = (x: number, ahead: number): number | null => {
    const hit = rays.cast(
      [o.at[0] + c * x + s * ahead, o.at[1] + s * x - c * ahead, o.high],
      [0, 0, -1],
      o.high - o.low,
    );
    return hit ? hit.point[2] : null;
  };
  for (let j = 0; j < rows; j++)
    for (let i = -half; i <= half; i++) {
      const z = probe(i * STEP, near + j * STEP);
      if (z === null) continue;
      heights.set(`${i},${j}`, z);
      const bin = Math.round(z / 0.02);
      counts.set(bin, (counts.get(bin) ?? 0) + 1);
    }
  if (heights.size < 12) return null;
  const [bin, n] = [...counts].reduce((a, b) => (b[1] > a[1] ? b : a));
  const own = [...heights.values()].filter((z) => Math.abs(z / 0.02 - bin) < 1).sort((a, b) => a - b);
  const top = own[own.length >> 1];
  if (n < 12) return null;
  const is = (i: number, j: number): boolean => Math.abs((heights.get(`${i},${j}`) ?? -99) - top) < SAME;
  /** Nothing stands within so much of a place, and the table goes on. */
  const clear = (x: number, ahead: number, r: number): boolean => {
    const [u, v] = [x / STEP, (ahead - near) / STEP];
    const far = r / STEP + 0.5;
    for (let i = Math.ceil(u - far); i <= u + far; i++)
      for (let j = Math.ceil(v - far); j <= v + far; j++)
        if (Math.hypot(i - u, j - v) <= far && !is(i, j)) return false;
    return true;
  };
  const firsts: number[] = [];
  for (let i = -2; i <= 2; i++)
    for (let j = 0; j < rows; j++)
      if (is(i, j)) {
        firsts.push(j);
        break;
      }
  if (firsts.length < 3) return null;
  const edge = near + (Math.min(...firsts) - 0.5) * STEP;
  const wide = (to: -1 | 1): number => {
    const j = Math.round((edge + 0.12 - near) / STEP);
    let i = 0;
    while (Math.abs(i + to) <= half && (heights.get(`${i + to},${j}`) ?? -99) > top - SAME) i += to;
    return i * STEP + (Math.abs(i) >= half ? to * 2 : 0);
  };
  const hand = 0.1 * o.height;
  // (a shoulder is a little lower than where the rays begin)
  const drop = o.high - 0.06 * o.height - top;
  /** Where a hand lies with the trunk so far forward. */
  const place = (side: Side, lean: number, room: number): [number, number] | null => {
    const sign = side === 'L' ? 1 : -1;
    const wish: [number, number] = [sign * 0.78 * o.shoulder, edge + 0.3 * o.arm];
    const forward = 0.26 * o.height * Math.sin((lean * Math.PI) / 180);
    let best: { at: [number, number]; far: number } | null = null;
    for (let i = -half; i <= half; i++)
      for (let j = 0; j < rows; j++) {
        const [x, ahead] = [i * STEP, near + j * STEP];
        // no arm crosses the other, and none is stretched
        if (sign * x < 0.05 * o.height || ahead < edge + 0.02 * o.height) continue;
        if (Math.hypot(x - sign * o.shoulder, Math.max(0, ahead - forward), drop) > 0.96 * o.arm) continue;
        // (the fingers point inward a little)
        if (![0, 0.5, 1].every((u) => clear(x * (1 - 0.15 * u), ahead + u * hand, 0.032 * o.height * room)))
          continue;
        const far = Math.hypot(x - wish[0], ahead - wish[1]);
        if (!best || far < best.far) best = { at: [x, ahead], far };
      }
    return best && best.at;
  };
  // whose arms are too short for it leans over it
  // (and puts up with less room beside a plate)
  for (const room of [1, 0.4])
    for (const lean of LEANS) {
      const [L, R] = [place('L', lean, room), place('R', lean, room)];
      if (L && R) return { top, edge, deep: 3, right: wide(-1), left: wide(1), lies: { L, R }, lean };
    }
  return null;
}

/** Where a table may be for somebody who is at a place: `at` is the top of the seat, or the ground they stand on. */
export const tableHeights = (
  at: Readonly<Vec3>,
  height: number,
  sits: boolean,
): { low: number; high: number } =>
  sits
    ? { low: at[2] + 0.07 * height, high: at[2] + 0.35 * height }
    : { low: at[2] + 0.42 * height, high: at[2] + 0.78 * height };
