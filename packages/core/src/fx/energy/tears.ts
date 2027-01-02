import { z } from 'zod';
import { invert4, multiply4 } from '../../math/mat4';
import type { Vec3 } from '../../math/types';
import { transformPoint3 } from '../../math/vec3';
import { computeVertexNormals } from '../../mesh/normals';
import { createMesh, type MeshData } from '../../mesh/types';
import type { ModifierContext } from '../../modifiers/registry';

/*
 * Tears on a face: drops that well up under the eye, run down the cheek with small halts and leave a wet line that
 * dries. Their way is given as places on the faces of the head's mesh (character/tears.ts finds it), so they stay on
 * the skin whatever the face does. Where they are follows from the seconds since the first and the seed alone.
 */

const way = z.array(z.array(z.number()).length(6)).max(128);
export const tearsSchema = z.object({
  /** The mesh of the face. */
  target: z.string().nullable().default(null),
  /** The ways down, one a side: three vertices of the target and their shares, from the eye to the jaw. */
  left: way.default([]),
  right: way.default([]),
  /** How many vertices the target had when the ways were found. */
  vertices: z.number().int().min(0).default(0),
  /** Radius of a drop (m). */
  size: z.number().min(0.0001).max(0.2).default(0.003),
  amount: z.number().min(0).max(1).default(0.5),
  seed: z.number().int().default(1),
  /** Scene frames of the first tear and of the last that wells up (null: they go on). */
  frame: z.number().default(1),
  end: z.number().nullable().default(null),
});
export type TearsParams = z.infer<typeof tearsSchema>;

/** Seconds a drop hangs under the eye, and the wet line takes to dry. */
const WELLS = 1;
const DRIES = 5;
const AROUND = 10;

const hash = (n: number, seed: number): number => {
  let h = Math.imul(n + 17, 374761393) ^ Math.imul(seed + 5, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
};
const soft = (a: number, b: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

interface Tear {
  /** Seconds after the first at which it wells up, seconds of its way down, its size. */
  at: number;
  runs: number;
  size: number;
  /** When it halts, 0 to 1. */
  halt: number;
}

/** The tears of one eye that have welled up by `t` seconds, as far back as their wet line lasts. */
function tearsBy(p: TearsParams, side: number, t: number, last: number): Tear[] {
  const out: Tear[] = [];
  const gap = 6 - 4.4 * p.amount;
  for (let n = 0; n < 10_000; n++) {
    const s = p.seed * 7 + side * 1013;
    const at = gap * (n + (n || side ? 0.15 + 0.5 * hash(n, s) : 0));
    if (at > t || at > last) break;
    const runs = (3.4 - 1.6 * p.amount) * (0.8 + 0.5 * hash(n, s + 1));
    if (t - at > WELLS + runs + DRIES + 1) continue;
    out.push({ at, runs, size: 0.75 + 0.45 * hash(n, s + 2), halt: hash(n, s + 3) });
  }
  return out;
}

/** How far down its way a tear is after `u` of its run: it goes in spurts. */
const gone = (u: number, halt: number): number => {
  const x = Math.min(1, Math.max(0, u));
  const e = x * x * (1.6 - 0.6 * x);
  return Math.min(1, e - 0.045 * (Math.sin(12.566 * (e + halt)) - Math.sin(12.566 * halt)) * (1 - e));
};

export function tearsMesh(_mesh: MeshData, p: TearsParams, ctx: ModifierContext): MeshData {
  const positions: number[] = [];
  const faces: number[][] = [];
  const done = () => {
    const mesh = createMesh({ positions, faces });
    mesh.faceSmooth = faces.map(() => true);
    return mesh;
  };
  const fps = ctx.fps ?? 24;
  const t = (ctx.frame - p.frame) / fps;
  if (!p.target || !(p.amount > 0) || t < 0) return done();
  const face = ctx.getObjectMesh(p.target);
  if (!face || face.mesh.positions.length / 3 !== p.vertices) return done();
  const last = p.end === null ? Infinity : Math.max(0, (p.end - p.frame) / fps);
  const P = face.mesh.positions;
  let N: ArrayLike<number> | null = null;
  const own = multiply4(invert4(ctx.objectMatrix), face.matrix);
  const origin = transformPoint3(own, [0, 0, 0]);

  [p.left, p.right].forEach((path, side) => {
    if (path.length < 4) return;
    const tears = tearsBy(p, side, t, last);
    if (!tears.length) return;
    N ??= computeVertexNormals(face.mesh);
    const normals = N;
    const mix = (from: ArrayLike<number>, q: readonly number[]): Vec3 =>
      [0, 1, 2].map(
        (k) => from[q[0] * 3 + k] * q[3] + from[q[1] * 3 + k] * q[4] + from[q[2] * 3 + k] * q[5],
      ) as Vec3;
    const at = path.map((q) => transformPoint3(own, mix(P, q)));
    const up = path.map((q) => {
      const d = transformPoint3(own, mix(normals, q)).map((v, k) => v - origin[k]);
      const l = Math.hypot(...d) || 1;
      return d.map((v) => v / l) as Vec3;
    });
    const long = [0];
    for (let i = 1; i < at.length; i++)
      long.push(long[i - 1] + Math.hypot(...([0, 1, 2] as const).map((k) => at[i][k] - at[i - 1][k])));
    const all = long[long.length - 1];
    if (!(all > 0)) return;
    /** A place `s` metres down the way: where it is, out of the skin, down it, and across. */
    const place = (s: number) => {
      let i = 0;
      while (i < at.length - 2 && long[i + 1] < s) i++;
      const f = Math.min(1.5, Math.max(-0.5, (s - long[i]) / Math.max(1e-9, long[i + 1] - long[i])));
      const g = Math.min(1, Math.max(0, f));
      const o = [0, 1, 2].map((k) => at[i][k] + (at[i + 1][k] - at[i][k]) * f);
      const n = [0, 1, 2].map((k) => up[i][k] + (up[i + 1][k] - up[i][k]) * g);
      const [a, b] = [at[Math.max(0, i - 1)], at[Math.min(at.length - 1, i + 2)]];
      let d = [0, 1, 2].map((k) => b[k] - a[k]);
      const along = d[0] * n[0] + d[1] * n[1] + d[2] * n[2];
      const nn = n[0] * n[0] + n[1] * n[1] + n[2] * n[2] || 1;
      d = d.map((v, k) => v - (along / nn) * n[k]);
      const l = Math.hypot(...d) || 1;
      d = d.map((v) => v / l);
      const m = Math.sqrt(nn);
      const u = n.map((v) => v / m);
      const c = [u[1] * d[2] - u[2] * d[1], u[2] * d[0] - u[0] * d[2], u[0] * d[1] - u[1] * d[0]];
      return { o, u, d, c };
    };
    const point = (q: ReturnType<typeof place>, along: number, across: number, out: number): number => {
      for (let k = 0; k < 3; k++) positions.push(q.o[k] + q.d[k] * along + q.c[k] * across + q.u[k] * out);
      return positions.length / 3 - 1;
    };

    // the wet line: as wide as the last drop left it, narrower as it dries
    const wide = at.map((_, i) => {
      let w = 0;
      for (const x of tears) {
        const since = t - x.at - WELLS;
        if (since <= 0 || gone(since / x.runs, x.halt) * all < long[i]) continue;
        let [a, b] = [0, 1];
        for (let m = 0; m < 12; m++)
          if (gone((a + b) / 2, x.halt) * all < long[i]) a = (a + b) / 2;
          else b = (a + b) / 2;
        w = Math.max(w, x.size * soft(DRIES, DRIES * 0.25, since - b * x.runs));
      }
      return (
        w * p.size * 0.5 * (0.8 + 0.3 * Math.sin(i * 1.9 + side * 2)) * soft(0, 0.05 * all, all - long[i])
      );
    });
    let before: number[] | null = null;
    for (let i = 0; i < at.length; i++) {
      if (!(wide[i] > p.size * 0.02) && !(wide[i + 1] > p.size * 0.02)) {
        before = null;
        continue;
      }
      const q = place(long[i]);
      const w = Math.max(wide[i], p.size * 0.01);
      const row = [-1, -0.5, 0, 0.5, 1].map((x) => point(q, 0, x * w, 0.0002 + w * 0.34 * (1 - x * x)));
      if (before) for (let k = 0; k < 4; k++) faces.push([before[k], row[k], row[k + 1], before[k + 1]]);
      before = row;
    }

    // the drops
    for (const x of tears) {
      const since = t - x.at;
      const u = (since - WELLS) / x.runs;
      if (u >= 1) continue;
      const s = gone(u, x.halt) * all;
      const grown = soft(0, WELLS, since) * soft(1, 0.93, u);
      if (!(grown > 0.02)) continue;
      const r = p.size * x.size * grown;
      const runs = soft(0, 0.12, u);
      // it lies broad along the lid first, then it runs: round below, drawn out above
      const shape = (a: number, k: number): [number, number] => {
        const c = Math.cos(a) * k;
        const e = Math.sin(a) * k;
        return [
          c * r * (c < 0 ? 1 + 1.1 * runs : 1),
          e * r * (1.5 - 0.6 * runs) * (c < 0 ? 1 + 0.35 * runs * c : 1),
        ];
      };
      const rings = [1, 0.86, 0.6, 0.3].map((k) =>
        Array.from({ length: AROUND }, (_, n) => {
          const [along, across] = shape((n / AROUND) * 2 * Math.PI, k);
          return point(place(s + along), 0, across, 0.0002 + r * 0.72 * Math.sqrt(1 - k * k));
        }),
      );
      const top = point(place(s), 0, 0, 0.0002 + r * 0.72);
      rings.forEach((ring, k) => {
        for (let n = 0; n < AROUND; n++) {
          const m = (n + 1) % AROUND;
          const inner = rings[k + 1];
          faces.push(inner ? [ring[n], ring[m], inner[m], inner[n]] : [ring[n], ring[m], top]);
        }
      });
    }
  });
  return done();
}
