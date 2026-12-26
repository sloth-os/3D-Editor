import { spaceNoise } from './pixels';
import type { SurfaceAtlas } from './surface';

/*
 * Masks for paint that goes over a whole surface: how much of it each place takes, 0 … 1. Every part of a
 * mask is a number of its own, and all of them together are multiplied: "low down, more in the hollows,
 * ragged at the edge".
 */

/** A mask in the atlas's space (metres; `up` a unit vector). */
export interface Mask {
  /** Only these faces of the mesh. */
  faces?: ReadonlySet<number>;
  /** What lies higher (or lower) than a height along `up`, over a soft edge as wide as `soft`. */
  up?: readonly number[];
  above?: number;
  below?: number;
  soft?: number;
  /** What faces a direction: 1 for that itself, 0 from `spread` (cosine) on. */
  facing?: { direction: readonly number[]; spread: number };
  /** What is within a distance of a place. */
  near?: { at: readonly number[]; radius: number };
  /** Fields measured on the surface (bake.ts), and how strongly they count. */
  hollows?: { at: (texel: number) => number; gain: number };
  edges?: { at: (texel: number) => number; gain: number };
  /** Uneven, in hills of a size (metres); `amount` 0 … 1 how much of it is taken away. */
  noise?: { size: number; amount: number; seed: number };
}

const ramp = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x));

/** How much of the paint every covered texel takes, in the order of `atlas.texels`. */
export function maskOf(atlas: SurfaceAtlas, m: Mask): Float32Array {
  const out = new Float32Array(atlas.texels.length);
  const { position: P, normal: N, tri, face, texels } = atlas;
  const up = m.up ?? [0, 0, 1];
  const soft = Math.max(m.soft ?? 0, atlas.texel);
  for (let k = 0; k < out.length; k++) {
    if (m.faces && !m.faces.has(face[tri[k]!]!)) continue;
    const x = P[k * 3]!;
    const y = P[k * 3 + 1]!;
    const z = P[k * 3 + 2]!;
    let v = 1;
    const h = x * up[0]! + y * up[1]! + z * up[2]!;
    if (m.above !== undefined) v *= ramp((h - m.above) / soft + 0.5);
    if (m.below !== undefined) v *= ramp((m.below - h) / soft + 0.5);
    if (m.facing) {
      const d = m.facing.direction;
      const c = (N[k * 3]! * d[0]! + N[k * 3 + 1]! * d[1]! + N[k * 3 + 2]! * d[2]!) / 127;
      v *= ramp((c - m.facing.spread) / Math.max(0.02, 1 - m.facing.spread));
    }
    if (m.near) {
      const a = m.near.at;
      const d = Math.sqrt((x - a[0]!) ** 2 + (y - a[1]!) ** 2 + (z - a[2]!) ** 2);
      v *= ramp(1 - d / m.near.radius);
    }
    if (m.hollows) v *= ramp(m.hollows.at(texels[k]!) * m.hollows.gain);
    if (m.edges) v *= ramp(m.edges.at(texels[k]!) * m.edges.gain);
    if (m.noise && v > 0) {
      const n = spaceNoise(x, y, z, 1 / m.noise.size, m.noise.seed);
      // (it moves the borders of the other parts to and fro, and leaves whole what is well inside them)
      v = ramp((v - 1.35 * m.noise.amount * n) / (1 - 0.7 * Math.sqrt(m.noise.amount)));
    }
    out[k] = v;
  }
  return out;
}

/** Several masks of which the strongest counts. */
export function anyMask(list: readonly Float32Array[]): Float32Array {
  const out = list[0]!.slice();
  for (const m of list.slice(1)) for (let i = 0; i < out.length; i++) out[i] = Math.max(out[i]!, m[i]!);
  return out;
}
