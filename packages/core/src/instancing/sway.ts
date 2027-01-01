import type { Mat4 } from '../math/types';
import type { MeshData } from '../mesh/types';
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

/**
 * A tree that stands by itself and bears leaves (`MeshData.normals`) has `sway` too: how much of the wind it
 * takes. It moves at three speeds: the crown leans with the gusts, the boughs rise and sink, the leaves
 * flutter. Only what the camera sees of it moves (a few centimetres). Lamps and the light of the sky see it
 * upright, as they do whatever bends in the wind (`RenderItem.upright`).
 */
export interface Breeze {
  /** 0 … 1. */
  strength: number;
  yaw: number;
  seconds: number;
}

/** The air about a tree; null: it stands still. `parent`: the custom properties of the root of its set. */
export function breezeOf(
  item: { mesh: MeshData; instance: boolean; data: { custom_props?: Props } },
  parent: Props | null | undefined,
  seconds: number,
): Breeze | null {
  if (item.instance || !item.mesh.normals || item.data.custom_props?.[SWAY_PROP] === undefined) return null;
  const wind = windOf(item.data.custom_props, parent);
  return wind && { strength: wind.lean, yaw: wind.yaw, seconds };
}

/** The custom properties of what an item hangs from: the root of a set says how the wind blows. */
export const parentProps = (
  scene: { byId: ReadonlyMap<string, { data: { custom_props?: Props } }> },
  item: { data: { parent?: string | null } },
): Props | null => (item.data.parent ? (scene.byId.get(item.data.parent)?.data.custom_props ?? null) : null);

/** Metres sideways per metre of height, squared, at full wind; how far boughs and leaves go (m). */
const LEAN = 0.0024;
const BOUGH_SWING = 0.03;
const FLUTTER = 0.035;

/**
 * Bends the vertices of a tree, xyz in the world, in place. `foot`: where it stands; `tip`: how near each vertex
 * is to the tip of its leaves (0 … 1), 0 for wood. A closed form of place and time, as `leanAt`.
 */
export function blow(at: Float64Array, foot: readonly number[], tip: Float32Array, b: Breeze): void {
  const [c, s] = [Math.cos(b.yaw), Math.sin(b.yaw)];
  const quick = 1 + 1.4 * b.strength;
  const t = b.seconds * quick;
  const own = Math.sin(foot[0] * 12.9 + foot[1] * 78.2);
  const gust = leanAt(
    { lean: 1, yaw: b.yaw, strength: b.strength },
    foot[0],
    foot[1],
    b.seconds,
    0.5 + 0.5 * own,
  );
  for (let i = 0, n = 0; i < at.length; i += 3, n++) {
    const x = at[i]! - foot[0]!;
    const y = at[i + 1]! - foot[1]!;
    const z = Math.max(0, at[i + 2]! - foot[2]!);
    const lean = b.strength * LEAN * Math.min(z * z, 225) * gust;
    const arm = Math.min(3.5, Math.sqrt(x * x + y * y));
    const wave = Math.sin(t * 1.9 + x * 0.9 + y * 1.1 - z * 0.7 + own * 6);
    // (the foot of the trunk stays in the ground)
    const swing = b.strength * BOUGH_SWING * arm * Math.min(1, z / 2.5) ** 2 * wave * (0.6 + 0.8 * gust);
    at[i]! += (lean + 0.5 * swing) * c;
    at[i + 1]! += (lean + 0.5 * swing) * s;
    at[i + 2]! += 0.7 * swing;
    if (tip[n]! > 0) {
      const f = b.strength * FLUTTER * tip[n]! * (0.5 + gust);
      const p = x * 5.3 + y * 6.1 + z * 4.7 + own * 9;
      at[i]! += f * Math.sin(t * 8.3 + p);
      at[i + 1]! += f * Math.sin(t * 9.7 + p * 1.3 + 2);
      at[i + 2]! += f * Math.sin(t * 7.1 + p * 0.8 + 4);
    }
  }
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
