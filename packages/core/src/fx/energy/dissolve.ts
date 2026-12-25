import { z } from 'zod';
import type { Vec3 } from '../../math/types';
import { streamKey } from '../../instancing/random';
import type { MeshData } from '../../mesh/types';
import type { ModifierContext } from '../../modifiers/registry';
import { gradientNoise } from '../noise';

/*
 * Something burns away or comes into being along an uneven front. Each point of the surface has a moment at
 * which the front passes it: noise, mixed with how high it lies or how far from a place. What the front has
 * passed is cut off, exactly along the line, and a narrow band before the line takes a glowing material.
 */

export const DISSOLVE_WAYS = ['SPOTS', 'UP', 'DOWN', 'FROM'] as const;
const vec = z.array(z.number()).length(3);
export const dissolveSchema = z.object({
  /** It comes into being instead of going. */
  appear: z.boolean().default(false),
  frame: z.number().default(1),
  length: z.number().min(1).default(48),
  way: z.enum(DISSOLVE_WAYS).default('SPOTS'),
  /** FROM: where it begins, in the space of the object. */
  from: vec.default([0, 0, 0]),
  /** The box the front runs through, in the space of the object: of all parts of a thing together. */
  min: vec.default([0, 0, 0]),
  max: vec.default([0, 0, 0]),
  /** Size of the spots (m), and how uneven the front of the other ways is. */
  size: z.number().min(0.001).max(100).default(0.2),
  rough: z.number().min(0).max(1).default(0.35),
  /** Width of the glowing band (m), and the slot of its material. */
  edge: z.number().min(0).max(10).default(0.02),
  slot: z.number().int().min(0).default(0),
  /** How dark it is scorched beside the band: 0 not at all. */
  char: z.number().min(0).max(1).default(0),
  seed: z.number().int().default(0),
});
export type DissolveParams = z.infer<typeof dissolveSchema>;

/** Most faces the surface is made finer to. */
const MOST = 160_000;
const smooth = (a: number, b: number, x: number) => {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

export function dissolved(mesh: MeshData, p: DissolveParams, ctx: ModifierContext): MeshData {
  const share = (ctx.frame - p.frame) / p.length;
  // how much of it the front has passed, from the end where it begins
  const passed = p.appear ? 1 - share : share;
  if (passed <= 0 || !mesh.faces.length) return mesh;
  if (passed >= 1) return { ...mesh, positions: [], faces: [], faceMaterials: [], faceSmooth: [], uvs: null, colors: null, edgeAttrs: {}, looseEdges: [] }; // prettier-ignore
  const rest = ctx.history?.rest();
  const still = rest?.positions.length === mesh.positions.length ? rest.positions : mesh.positions;
  const box = [0, 1, 2].map((a) => [p.min[a], p.max[a]]);
  const size: Vec3 = [0, 1, 2].map((a) => Math.max(1e-6, box[a][1] - box[a][0])) as Vec3;
  const key = streamKey(p.seed, 0xd15);
  const g = new Float64Array(4);
  // (things seldom fill the corners of their box)
  const reach =
    0.8 *
    Math.max(
      1e-6,
      ...Array.from({ length: 8 }, (_, k) =>
        Math.hypot(...[0, 1, 2].map((a) => box[a][(k >> a) & 1] - p.from[a])),
      ),
    );
  const field = (q: readonly number[]): number => {
    let n = 0;
    let sum = 0;
    for (const [f, k] of [
      [1, 1],
      [2.3, 0.45],
      [5.1, 0.2],
    ]) {
      gradientNoise((q[0] * f) / p.size, (q[1] * f) / p.size, (q[2] * f) / p.size, key, g);
      n += g[0] * k;
      sum += k;
    }
    const spots = Math.max(0, Math.min(1, 0.5 + (n / sum) * 0.95));
    if (p.way === 'SPOTS') return spots;
    const along =
      p.way === 'FROM'
        ? Math.min(1, Math.hypot(q[0] - p.from[0], q[1] - p.from[1], q[2] - p.from[2]) / reach)
        : p.way === 'UP'
          ? (q[2] - box[2][0]) / size[2]
          : (box[2][1] - q[2]) / size[2];
    return along * (1 - p.rough) + spots * p.rough;
  };

  // ------------------------------------------------ triangles, fine enough for the spots
  const pos = mesh.positions.slice();
  const was = still === mesh.positions ? pos : still.slice();
  const col = mesh.colors ? mesh.colors.slice() : null;
  let tris: number[] = [];
  let uv: number[] | null = mesh.uvs ? [] : null;
  let of: number[] = [];
  mesh.faces.forEach((f, i) => {
    for (let k = 1; k + 1 < f.length; k++) {
      tris.push(f[0], f[k], f[k + 1]);
      of.push(i);
      const u = mesh.uvs?.[i];
      if (uv) for (const c of [0, k, k + 1]) uv.push(u?.[c * 2] ?? 0, u?.[c * 2 + 1] ?? 0);
    }
  });
  const fine = Math.max(p.size * 0.22, Math.hypot(...size) / 400);
  const V = 1e8;
  for (let pass = 0; pass < 9 && of.length < MOST; pass++) {
    const mids = new Map<number, number>();
    const mid = (a: number, b: number): number => {
      const d = Math.hypot(
        was[a * 3] - was[b * 3],
        was[a * 3 + 1] - was[b * 3 + 1],
        was[a * 3 + 2] - was[b * 3 + 2],
      );
      if (d <= fine) return -1;
      const k = a < b ? a * V + b : b * V + a;
      let m = mids.get(k);
      if (m === undefined) {
        m = pos.length / 3;
        mids.set(k, m);
        for (let e = 0; e < 3; e++) pos.push((pos[a * 3 + e] + pos[b * 3 + e]) / 2);
        if (was !== pos) for (let e = 0; e < 3; e++) was.push((was[a * 3 + e] + was[b * 3 + e]) / 2);
        if (col) for (let e = 0; e < 4; e++) col.push((col[a * 4 + e] + col[b * 4 + e]) / 2);
      }
      return m;
    };
    const next: number[] = [];
    const nextUV: number[] | null = uv ? [] : null;
    const nextOf: number[] = [];
    for (let t = 0; t < of.length; t++) {
      const v = [tris[t * 3], tris[t * 3 + 1], tris[t * 3 + 2]];
      const m = [mid(v[0], v[1]), mid(v[1], v[2]), mid(v[2], v[0])];
      const T = uv ? [0, 1, 2].map((k) => [uv![(t * 3 + k) * 2], uv![(t * 3 + k) * 2 + 1]]) : null;
      const half = (k: number) => [(T![k][0] + T![(k + 1) % 3][0]) / 2, (T![k][1] + T![(k + 1) % 3][1]) / 2];
      // corners 0…2, middles of the sides 3…5
      const put = (...c: number[]) => {
        for (const k of c) {
          next.push(k < 3 ? v[k] : m[k - 3]);
          if (nextUV) nextUV.push(...(k < 3 ? T![k] : half(k - 3)));
        }
        nextOf.push(of[t]);
      };
      const cuts = m.filter((x) => x >= 0).length;
      if (!cuts) put(0, 1, 2);
      else if (cuts === 3) {
        put(0, 3, 5);
        put(3, 1, 4);
        put(5, 4, 2);
        put(3, 4, 5);
      } else {
        // turned so that the first side is cut and the last is not
        const r = [0, 1, 2].find((k) => m[k] >= 0 && m[(k + 2) % 3] < 0)!;
        const c = (k: number) => (k + r) % 3;
        if (cuts === 1) {
          put(c(0), 3 + c(0), c(2));
          put(3 + c(0), c(1), c(2));
        } else {
          put(c(0), 3 + c(0), c(2));
          put(3 + c(0), 3 + c(1), c(2));
          put(3 + c(0), c(1), 3 + c(1));
        }
      }
    }
    const done = next.length === tris.length;
    tris = next;
    uv = nextUV;
    of = nextOf;
    if (done) break;
  }

  // ------------------------------------------------ cut along the front, and along the band before it
  const n0 = pos.length / 3;
  const F = new Float64Array(n0);
  let steep = 0;
  for (let v = 0; v < n0; v++) F[v] = field([was[v * 3], was[v * 3 + 1], was[v * 3 + 2]]);
  for (let t = 0; t < Math.min(of.length, 4000); t++) {
    const [a, b] = [tris[t * 3], tris[t * 3 + 1]];
    const d = Math.hypot(
      was[a * 3] - was[b * 3],
      was[a * 3 + 1] - was[b * 3 + 1],
      was[a * 3 + 2] - was[b * 3 + 2],
    );
    if (d > 0) steep += Math.abs(F[a] - F[b]) / d / Math.min(of.length, 4000);
  }
  // the band is as wide as asked for on average; the front begins and ends outside of what there is
  const band = p.edge * steep;
  const level = passed * (1.001 + band) - band;
  const values = [...F];
  const positions = pos;
  const colors = col;
  const cutAt = new Map<string, number>();
  const between = (a: number, b: number, at: number): number => {
    const [x, y] = a < b ? [a, b] : [b, a];
    const k = `${x},${y},${at}`;
    let v = cutAt.get(k);
    if (v === undefined) {
      const u = (at - values[x]) / (values[y] - values[x]);
      v = positions.length / 3;
      cutAt.set(k, v);
      for (let e = 0; e < 3; e++)
        positions.push(positions[x * 3 + e] + (positions[y * 3 + e] - positions[x * 3 + e]) * u);
      if (colors)
        for (let e = 0; e < 4; e++)
          colors.push(colors[x * 4 + e] + (colors[y * 4 + e] - colors[x * 4 + e]) * u);
      values.push(at);
    }
    return v;
  };
  type Poly = { v: number[]; t: number[][] | null };
  /** The part of a polygon on one side of a level. */
  const clip = (g: Poly, at: number, above: boolean): Poly => {
    const out: Poly = { v: [], t: g.t && [] };
    g.v.forEach((a, k) => {
      const l = (k + 1) % g.v.length;
      const b = g.v[l];
      const inA = above ? values[a] > at : values[a] <= at;
      const inB = above ? values[b] > at : values[b] <= at;
      if (inA || values[a] === at) {
        out.v.push(a);
        out.t?.push(g.t![k]);
      }
      if (inA !== inB && values[a] !== values[b] && values[a] !== at && values[b] !== at) {
        const u = (at - values[a]) / (values[b] - values[a]);
        out.v.push(between(a, b, at));
        out.t?.push([0, 1].map((e) => g.t![k][e] + (g.t![l][e] - g.t![k][e]) * u));
      }
    });
    return out;
  };
  const faces: number[][] = [];
  const faceMaterials: number[] = [];
  const faceSmooth: boolean[] = [];
  const uvs: number[][] | null = uv ? [] : null;
  const add = (g: Poly, slot: number, i: number) => {
    if (g.v.length < 3) return;
    faces.push(g.v);
    faceMaterials.push(slot);
    faceSmooth.push(mesh.faceSmooth[i]);
    uvs?.push(g.t!.flat());
  };
  for (let t = 0; t < of.length; t++) {
    const v = [tris[t * 3], tris[t * 3 + 1], tris[t * 3 + 2]];
    const low = Math.min(values[v[0]], values[v[1]], values[v[2]]);
    const high = Math.max(values[v[0]], values[v[1]], values[v[2]]);
    if (high <= level) continue;
    let g: Poly = { v, t: uv && [0, 1, 2].map((k) => [uv![(t * 3 + k) * 2], uv![(t * 3 + k) * 2 + 1]]) };
    const i = of[t];
    if (low <= level) g = clip(g, level, true);
    if (low > level + band || band <= 0) add(g, mesh.faceMaterials[i], i);
    else if (high <= level + band) add(g, p.slot, i);
    else {
      add(clip(g, level + band, false), p.slot, i);
      add(clip(g, level + band, true), mesh.faceMaterials[i], i);
    }
  }
  let shades = colors;
  if (p.char > 0) {
    shades ??= new Array<number>((positions.length / 3) * 4).fill(1);
    for (let v = 0; v < values.length; v++) {
      const k = 1 - p.char * (1 - smooth(level + band, level + band * 5, values[v]));
      for (let e = 0; e < 3; e++) shades[v * 4 + e] *= k;
    }
  }
  return { positions, faces, faceMaterials, faceSmooth, uvs, colors: shades, edgeAttrs: {}, looseEdges: [] };
}
