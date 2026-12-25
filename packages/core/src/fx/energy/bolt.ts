import { z } from 'zod';
import type { Vec3 } from '../../math/types';
import { transformPoint3 } from '../../math/vec3';
import { hash01, streamKey } from '../../instancing/random';
import type { MeshData } from '../../mesh/types';
import type { ModifierContext } from '../../modifiers/registry';
import { StrandMesh, squareTo, type StrandPoint } from './strands';

/*
 * Lightning, arcs of electricity and beams from the origin of an object to a place or another object. All of
 * it follows from the frame: a stroke grows down its channel, flares and flares up again in the same channel;
 * an arc jumps to another shape a dozen times a second; a beam stands and breathes.
 */

export const BOLT_KINDS = ['LIGHTNING', 'ARC', 'BEAM'] as const;

const vec = z.array(z.number()).length(3);
export const boltSchema = z.object({
  kind: z.enum(BOLT_KINDS).default('LIGHTNING'),
  /** Where it goes, in the space of the object; with `target` metres from that object along the world's axes. */
  to: vec.default([0, 0, -10]),
  target: z.string().nullable().default(null),
  /** Frame it begins, and how many frames it lasts (null: for good); lightning strikes `strikes` times in them. */
  frame: z.number().default(1),
  length: z.number().nullable().default(null),
  strikes: z.number().int().min(1).max(60).default(1),
  /** How far beside each other the strikes of a storm go down (m). */
  scatter: z.number().min(0).default(0),
  /** Radius of the core (m). */
  radius: z.number().min(0.0005).max(20).default(0.03),
  glow: z.number().min(0).max(60).default(9),
  /** How far it strays from the straight line (1: as lightning does). */
  jag: z.number().min(0).max(4).default(1),
  branches: z.number().int().min(0).max(24).default(8),
  strands: z.number().int().min(1).max(8).default(1),
  seed: z.number().int().default(0),
});
export type BoltParams = z.infer<typeof boltSchema>;

/** Seconds a stroke takes to the ground, and until nothing is left of its flashes. */
const GROWS = 0.05;
export const STROKE_SECONDS = 0.65;

const clamp01 = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x);

/** The frame each strike begins at. */
export function strikeFrames(p: BoltParams, fps: number): number[] {
  const key = streamKey(p.seed, 0xb017);
  const room = Math.max(0, (p.length ?? 0) - STROKE_SECONDS * fps);
  return Array.from({ length: p.strikes }, (_, i) =>
    // (one after another, at uneven distances)
    Math.round(p.frame + (i ? ((i + 0.7 * (hash01(key, i, 1) - 0.5)) / p.strikes) * room : 0)),
  );
}

/** How bright a stroke is `t` seconds after it began, 0…1, and how far down it has come. */
function stroke(key: number, t: number): { light: number; way: number } {
  if (t < 0 || t > STROKE_SECONDS) return { light: 0, way: 0 };
  if (t < GROWS) return { light: 0.35, way: clamp01((t + 0.012) / GROWS) };
  // it flares once more or twice, never as bright as the first time
  const flares = [
    [GROWS, 1],
    [0.15 + 0.08 * hash01(key, 2, 1), 0.45 + 0.4 * hash01(key, 2, 2)],
    [0.3 + 0.12 * hash01(key, 2, 3), hash01(key, 2, 4) < 0.6 ? 0.55 : 0],
  ];
  let light = 0;
  for (const [at, k] of flares) if (t >= at) light = Math.max(light, k * Math.exp(-(t - at) / 0.055));
  return { light: light > 0.02 ? light : 0, way: 1 };
}

/** How strongly a bolt shines at a frame, 0…1: its lamp follows it. */
export function boltLight(p: BoltParams, frame: number, fps: number): number {
  if (p.kind === 'LIGHTNING') {
    let light = 0;
    strikeFrames(p, fps).forEach((f, i) => {
      light = Math.max(light, stroke(streamKey(p.seed, i), (frame - f) / fps).light);
    });
    return light;
  }
  const { on } = steady(p, frame, fps);
  if (!on || p.kind === 'BEAM') return on;
  return (
    on * (0.55 + 0.45 * hash01(streamKey(p.seed, 0xa7c), Math.floor(((frame - p.frame) / fps) * RATE), 9))
  );
}

/** Shapes an arc takes in a second. */
const RATE = 14;

/** Arcs and beams: how strong it is, and how far it has reached. */
function steady(p: BoltParams, frame: number, fps: number): { on: number; way: number } {
  const t = (frame - p.frame) / fps;
  if (t < 0) return { on: 0, way: 0 };
  const left = p.length === null ? 1 : (p.length - (frame - p.frame)) / fps;
  if (left <= 0) return { on: 0, way: 0 };
  return { on: clamp01(left / 0.12), way: clamp01((t + 0.02) / 0.09) };
}

/** A jagged line from a to b of 2^levels parts: the middle of each part is moved aside, less and less. */
function jagged(a: Vec3, b: Vec3, levels: number, amount: number, key: number, channel: number): Vec3[] {
  let line: Vec3[] = [a, b];
  let size = amount * Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
  let n = 0;
  for (let l = 0; l < levels; l++) {
    const next: Vec3[] = [line[0]];
    for (let i = 0; i + 1 < line.length; i++) {
      const [p, q] = [line[i], line[i + 1]];
      const d: Vec3 = [q[0] - p[0], q[1] - p[1], q[2] - p[2]];
      const long = Math.hypot(...d) || 1;
      const s = squareTo([d[0] / long, d[1] / long, d[2] / long]);
      const u: Vec3 = [
        (d[1] * s[2] - d[2] * s[1]) / long,
        (d[2] * s[0] - d[0] * s[2]) / long,
        (d[0] * s[1] - d[1] * s[0]) / long,
      ];
      const w = hash01(key, n, channel) * 2 * Math.PI;
      const r = size * (0.35 + 0.65 * hash01(key, n++, channel + 1));
      const k = 0.5 + 0.16 * (hash01(key, n, channel + 2) - 0.5);
      next.push(
        [0, 1, 2].map((e) => p[e] + d[e] * k + (s[e] * Math.cos(w) + u[e] * Math.sin(w)) * r) as Vec3,
        q,
      );
    }
    line = next;
    size *= 0.54;
  }
  return line;
}

/** Points with their widths and strengths along a line, up to a share `way` of it. */
function drawn(line: readonly Vec3[], r: number, end: number, a: number, way: number): StrandPoint[] {
  const n = line.length - 1;
  return line.map((p, i) => {
    const u = i / n;
    return { p, r: r * (1 + (end - 1) * u), a: u <= way ? a : 0 };
  });
}

export function boltMesh(mesh: MeshData, p: BoltParams, ctx: ModifierContext): MeshData {
  void mesh;
  const fps = ctx.fps ?? 24;
  const out = new StrandMesh();
  const own = ctx.objectMatrix;
  let end = transformPoint3(own, p.to as Vec3);
  if (p.target) {
    const at = ctx.getObjectMatrix?.(p.target);
    if (!at) return out.mesh(own);
    end = [at[12] + p.to[0], at[13] + p.to[1], at[14] + p.to[2]];
  }
  const to: Vec3 = [end[0] - own[12], end[1] - own[13], end[2] - own[14]];
  const long = Math.hypot(...to);
  if (!(long > 1e-6)) return out.mesh(ctx.objectMatrix);

  if (p.kind === 'LIGHTNING') {
    strikeFrames(p, fps).forEach((f, i) => {
      const key = streamKey(p.seed, i);
      const { light, way } = stroke(key, (ctx.frame - f) / fps);
      if (!light) return;
      const off = i ? p.scatter : 0;
      const end: Vec3 = [
        to[0] + (hash01(key, 0, 5) - 0.5) * 2 * off,
        to[1] + (hash01(key, 0, 6) - 0.5) * 2 * off,
        to[2],
      ];
      const begin: Vec3 = [(hash01(key, 0, 7) - 0.5) * off, (hash01(key, 0, 8) - 0.5) * off, 0];
      const line = jagged(begin, end, 8, 0.15 * p.jag, key, 10);
      const r = p.radius * (0.45 + 0.55 * light);
      out.add(drawn(line, r, 0.75, clamp01(light * 1.6), way), p.glow, 0.34 * light);
      for (let b = 0; b < p.branches; b++) {
        const at = 0.08 + 0.75 * hash01(key, b, 20);
        const from = Math.floor(at * (line.length - 1));
        if (at > way) continue;
        const base = line[from];
        // away from the channel, but on downwards
        const far = long * (0.12 + 0.3 * hash01(key, b, 21)) * (1 - at * 0.6);
        const w = hash01(key, b, 22) * 2 * Math.PI;
        const lean = 0.45 + 0.75 * hash01(key, b, 23);
        const dir: Vec3 = [
          (end[0] - begin[0]) / long,
          (end[1] - begin[1]) / long,
          (end[2] - begin[2]) / long,
        ];
        const s = squareTo(dir);
        const u: Vec3 = [
          dir[1] * s[2] - dir[2] * s[1],
          dir[2] * s[0] - dir[0] * s[2],
          dir[0] * s[1] - dir[1] * s[0],
        ];
        const tip = [0, 1, 2].map(
          (e) =>
            base[e] +
            far * (dir[e] * Math.cos(lean) + (s[e] * Math.cos(w) + u[e] * Math.sin(w)) * Math.sin(lean)),
        ) as Vec3;
        const twig = jagged(base, tip, 5, 0.12 * p.jag, key, 40 + b * 3);
        // the side branches are out before the channel is
        const a = clamp01(light * 1.5 - 0.35);
        out.add(drawn(twig, r * 0.5, 0.15, a, 1), p.glow * 0.8, 0.22 * light);
        if (b % 2 === 0) {
          const k = Math.floor(twig.length * (0.3 + 0.4 * hash01(key, b, 24)));
          const q = twig[k];
          const tip2 = q.map(
            (v, e) => v + (tip[e] - base[e]) * 0.35 + (hash01(key, b, 25 + e) - 0.5) * far * 0.5,
          ) as Vec3;
          out.add(drawn(jagged(q, tip2, 4, 0.13 * p.jag, key, 200 + b * 3), r * 0.3, 0.1, a * 0.8, 1), 0, 0);
        }
      }
    });
    return out.mesh(ctx.objectMatrix);
  }

  const { on, way } = steady(p, ctx.frame, fps);
  if (!on) return out.mesh(ctx.objectMatrix);
  const t = (ctx.frame - p.frame) / fps;
  if (p.kind === 'BEAM') {
    const n = 24;
    const line = Array.from({ length: n + 1 }, (_, i): StrandPoint => {
      const u = i / n;
      // thick places run along it
      const breath = 1 + 0.1 * Math.sin(u * long * 1.7 - t * 22) + 0.06 * Math.sin(t * 31 + p.seed);
      return {
        p: [to[0] * u * way, to[1] * u * way, to[2] * u * way],
        r: p.radius * breath * (0.6 + 0.4 * on),
        a: on,
      };
    });
    out.add(line, p.glow, 0.4 * on);
    return out.mesh(ctx.objectMatrix);
  }
  for (let s = 0; s < p.strands; s++) {
    // the strands jump at different moments
    const at = t * RATE + s / p.strands;
    const key = streamKey(p.seed + s * 7919, Math.floor(at) + 1);
    const bright = on * (0.55 + 0.45 * hash01(key, 0, 9)) * (1 - 0.35 * (at - Math.floor(at)));
    const line = jagged([0, 0, 0], to, 6, 0.17 * p.jag, key, 10);
    const thin = p.radius * (s ? 0.55 : 1);
    out.add(drawn(line, thin, 0.9, clamp01(bright * 1.4), way), p.glow, 0.3 * bright);
    for (let b = 0; b < Math.min(p.branches, 6); b++) {
      const base = line[Math.floor((0.1 + 0.8 * hash01(key, b, 20)) * (line.length - 1))];
      const far = long * (0.06 + 0.1 * hash01(key, b, 21));
      const tip = base.map(
        (v, e) => v + (hash01(key, b, 22 + e) - 0.5) * 2 * far + (to[e] / long) * far * 0.5,
      ) as Vec3;
      out.add(
        drawn(jagged(base, tip, 4, 0.14 * p.jag, key, 40 + b * 3), thin * 0.5, 0.1, bright, 1),
        p.glow * 0.6,
        0.15,
      );
    }
  }
  return out.mesh(ctx.objectMatrix);
}
