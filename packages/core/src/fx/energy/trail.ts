import { z } from 'zod';
import type { Mat4, Vec3 } from '../../math/types';
import { transformPoint3 } from '../../math/vec3';
import type { MeshData } from '../../mesh/types';
import type { ModifierContext } from '../../modifiers/registry';
import { StrandMesh } from './strands';

/*
 * The trail of light behind something that moves: where a line of the object (the edge of a blade) or its
 * middle (a comet, a wand) was in the moments before the frame. The places are read at whole frames (and
 * the middles between them for a blade) and joined by a curve; what an object does in one jump (a cut) breaks the trail.
 */

const vec = z.array(z.number()).length(3);
export const trailSchema = z.object({
  /** BLADE: a band between `from` and `to`; ROUND: a line of light with a glow, `width` thick. */
  shape: z.enum(['BLADE', 'ROUND']).default('ROUND'),
  /** Points of the object's own space. */
  from: vec.default([0, 0, 0]),
  to: vec.default([0, 0, 1]),
  /** Radius of a ROUND one (m). */
  width: z.number().min(0.001).max(50).default(0.06),
  seconds: z.number().min(0.04).max(8).default(0.5),
  /** Frames between which it is made (null: always). */
  frame: z.number().nullable().default(null),
  end: z.number().nullable().default(null),
  /** A move of more than this in one frame is a cut (m). */
  jump: z.number().min(0.01).default(8),
});
export type TrailParams = z.infer<typeof trailSchema>;

const MOST_FRAMES = 200;
/** Parts between two frames. */
const PARTS = 6;

export function trailMesh(_mesh: MeshData, p: TrailParams, ctx: ModifierContext): MeshData {
  const out = new StrandMesh();
  const own = ctx.objectMatrix;
  const past = ctx.history;
  if (!past) return out.mesh(own);
  const fps = ctx.fps ?? 24;
  const back = Math.min(MOST_FRAMES, p.seconds * fps);
  const first = Math.max(ctx.frame - back, past.frameStart, p.frame ?? -Infinity);
  // newest first; the row of whole frames goes one beyond the end, so that the tail shrinks evenly
  const frames = [ctx.frame];
  // (a blade turns far in one frame)
  const step = p.shape === 'BLADE' && back <= 24 ? 0.5 : 1;
  for (let f = (Math.ceil(ctx.frame / step) - 1) * step; f > first - step && f >= past.frameStart; f -= step)
    frames.push(f);
  const line = (q: readonly number[]): Vec3[] => {
    const places: Vec3[] = [];
    for (const f of frames) {
      const m: Mat4 | null = f === ctx.frame ? ctx.objectMatrix : past.worldAt(null, f);
      if (!m) break;
      const w = transformPoint3(m, q as Vec3);
      const at: Vec3 = [w[0] - own[12], w[1] - own[13], w[2] - own[14]];
      const last = places[places.length - 1];
      if (last && Math.hypot(at[0] - last[0], at[1] - last[1], at[2] - last[2]) > p.jump) break;
      places.push(at);
    }
    return places;
  };
  const one = line(p.from);
  const other = p.shape === 'BLADE' ? line(p.to) : one;
  const n = Math.min(one.length, other.length);
  if (n < 2) return out.mesh(own);
  const at: Vec3[] = [];
  const too: Vec3[] = [];
  const age: number[] = [];
  const spline = (l: readonly Vec3[], i: number, u: number): Vec3 => {
    const [a, b, c, d] = [l[Math.max(0, i - 1)], l[i], l[i + 1], l[Math.min(n - 1, i + 2)]];
    return [0, 1, 2].map(
      (k) =>
        b[k] +
        0.5 *
          u *
          (c[k] - a[k] + u * (2 * a[k] - 5 * b[k] + 4 * c[k] - d[k] + u * (3 * (b[k] - c[k]) + d[k] - a[k]))),
    ) as Vec3;
  };
  for (let i = 0; i + 1 < n; i++)
    for (let k = 0; k < PARTS; k++) {
      const u = k / PARTS;
      const f = frames[i] + (frames[i + 1] - frames[i]) * u;
      if (f < first) break;
      at.push(spline(one, i, u));
      if (other !== one) too.push(spline(other, i, u));
      age.push((ctx.frame - f) / back);
    }
  // what hardly moves leaves no trail
  let long = 0;
  for (let i = 1; i < at.length; i++) {
    const [a, b] = other === one ? [at[i], at[i - 1]] : [too[i], too[i - 1]];
    long += Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  }
  if (long < 1e-3) return out.mesh(own);
  const moves = Math.min(1, long / (4 * p.width));
  const over = p.end === null ? 1 : Math.max(0, 1 - Math.max(0, ctx.frame - p.end) / back);
  const strong = age.map((a) => Math.max(0, 1 - a) ** 1.6 * over * moves);
  if (p.shape === 'BLADE') {
    // the outer edge leads and is bright, the inner one fades sooner
    out.band(
      at,
      too,
      strong.map((s) => s * 0.85),
    );
    out.add(
      too.map((q, i) => ({ p: q, r: p.width * 0.12 * (1 - age[i]) + 1e-4, a: strong[i] })),
      0,
      0,
    );
  } else
    out.add(
      at.map((q, i) => ({ p: q, r: p.width * (0.25 + 0.75 * (1 - age[i])) * (i ? 1 : 0.6), a: strong[i] })),
      5,
      0.45,
    );
  return out.mesh(own);
}
