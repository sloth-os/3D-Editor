import type { Mat4 } from '../math/types';
import type { EvaluatedInstance } from './types';

/*
 * Plants that move in the wind: an emitter with the custom property `sway` (how far its copies lean at most,
 * as a share of their height) has them lean, each about its own foot, by a wave that runs over the ground with
 * the wind. A closed form of place and time: any frame, in any order, gives the same picture.
 *
 * The strength of the wind comes from `wind` on the emitter's parent (the root of a set; 1 when it has none),
 * its direction from `wind_yaw` there (radians from +X towards +Y).
 */

export const SWAY_PROP = 'sway';
export const WIND_PROP = 'wind';
export const WIND_YAW_PROP = 'wind_yaw';

export interface Wind {
  /** Largest lean: metres sideways per metre of height. */
  lean: number;
  /** Where it blows to (radians). */
  yaw: number;
  /** Strength 0..1: a strong wind has quicker, longer waves and holds the grass down. */
  strength: number;
}

type Props = Readonly<Record<string, string | number | boolean>>;

const numberOf = (v: unknown, fallback: number): number =>
  typeof v === 'number' && Number.isFinite(v) ? v : fallback;

/** The wind that moves the copies of an emitter; null: they stand still. */
export function windOf(emitter: Props, parent: Props | null | undefined): Wind | null {
  const sway = Math.min(1, Math.max(0, numberOf(emitter[SWAY_PROP], 0)));
  if (sway === 0) return null;
  const strength = Math.min(1, Math.max(0, numberOf(parent?.[WIND_PROP], 1)));
  if (strength === 0) return null;
  return { lean: sway * strength, yaw: numberOf(parent?.[WIND_YAW_PROP], 0), strength };
}

/** How far something leans with the wind at a place and time, −0.4..1 of the largest lean. */
export function leanAt(w: Wind, x: number, y: number, seconds: number, own: number): number {
  const [c, s] = [Math.cos(w.yaw), Math.sin(w.yaw)];
  const along = x * c + y * s;
  const across = y * c - x * s;
  const speed = 1 + 1.4 * w.strength;
  // gusts that travel, a wave within them, and the tremble of the single plant
  const gust = 0.5 + 0.5 * Math.sin(along * 0.23 + 0.6 * Math.sin(across * 0.17) - seconds * 0.9 * speed);
  const wave = Math.sin(along * 0.8 + 1.3 * Math.sin(across * 0.31) - seconds * 2.1 * speed);
  const tremble = Math.sin(seconds * (3.4 + 1.7 * own) * speed + own * 6.283);
  return 0.25 * w.strength + 0.45 * gust + (0.22 * gust + 0.08) * wave + 0.07 * tremble;
}

const last = new WeakMap<readonly EvaluatedInstance[], { key: string; list: EvaluatedInstance[] }>();

/** The copies as the wind bends them at a time. */
export function swayed(list: EvaluatedInstance[], wind: Wind | null, seconds: number): EvaluatedInstance[] {
  if (!wind || !list.length) return list;
  const key = `${wind.lean}|${wind.yaw}|${wind.strength}|${seconds}`;
  const known = last.get(list);
  if (known?.key === key) return known.list;
  const [dx, dy] = [Math.cos(wind.yaw), Math.sin(wind.yaw)];
  const out = list.map((inst, i): EvaluatedInstance => {
    const m = inst.matrix;
    const own = (Math.imul(i + 1, 0x9e3779b1) >>> 0) / 4294967296;
    const side = (own - 0.5) * 0.5;
    const l = wind.lean * leanAt(wind, m[12], m[13], seconds, own) * Math.hypot(m[8], m[9], m[10]);
    const bent = [...m] as Mat4;
    bent[8] += l * (dx - dy * side);
    bent[9] += l * (dy + dx * side);
    // what leans is not longer than before
    bent[10] *= 1 - 0.35 * Math.min(1, Math.abs(l) / (Math.hypot(m[8], m[9], m[10]) || 1)) ** 2;
    return { ...inst, matrix: bent, upright: m };
  });
  last.set(list, { key, list: out });
  return out;
}
