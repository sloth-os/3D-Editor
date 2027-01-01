import { z } from 'zod';
import type { Vec3 } from '../math/types';
import type { MeshData } from '../mesh/types';
import { edgeKey, parseEdgeKey, vertexCount } from '../mesh/types';
import type { ModifierDef } from './registry';
import { smoothPositions } from './smooth';
import { SurfaceNet, closeTouching } from './surface-net';
import { withPositions } from './util';

/*
 * Skin: a round body around a skeleton of edges, for branches, roots, cables, creatures. The edges are
 * joined to lines that run through vertices with two edges; every line is a tube with the radii of its
 * vertices, and where lines meet they grow into each other.
 */

export const SKIN_MAX_POINTS = 1_500_000;

const schema = z.object({
  radius: z
    .number()
    .positive()
    .max(1000)
    .default(0.1)
    .describe('Radius of the tube at the root (object units)'),
  tip_radius: z
    .number()
    .min(0)
    .max(1000)
    .nullable()
    .default(null)
    .describe(
      'Radius at the free ends: the tubes grow thinner from the root to them (null: the same everywhere)',
    ),
  root: z.number().int().min(0).default(0).describe('Vertex where the thinning begins (the foot of a trunk)'),
  radii: z
    .array(z.number().min(0).max(1000))
    .max(100_000)
    .default([])
    .describe('Radius of every vertex, by its number, instead of radius and tip_radius'),
  curve_steps: z
    .number()
    .int()
    .min(1)
    .max(16)
    .default(4)
    .describe('Parts of each edge: more than 1 lets the tubes run in curves through the vertices'),
  blend: z
    .number()
    .min(0)
    .max(2)
    .default(0.6)
    .describe('How softly the tubes grow into each other, in radii'),
  resolution: z
    .number()
    .min(0)
    .max(100)
    .default(0)
    .describe('Size of the quads in object units (0: a third of the smallest radius)'),
  use_smooth_shade: z.boolean().default(true).describe('Shade the result smooth'),
});

interface Node {
  p: Vec3;
  r: number;
}

/** The lines of a skeleton: from branch or end to branch or end. */
function linesOf(m: MeshData): { lines: number[][]; next: number[][] } {
  const keys = new Set<string>();
  for (const f of m.faces) f.forEach((v, i) => keys.add(edgeKey(v, f[(i + 1) % f.length])));
  for (let i = 0; i + 1 < m.looseEdges.length; i += 2)
    keys.add(edgeKey(m.looseEdges[i], m.looseEdges[i + 1]));
  const next: number[][] = Array.from({ length: vertexCount(m) }, () => []);
  for (const k of keys) {
    const [a, b] = parseEdgeKey(k);
    next[a].push(b);
    next[b].push(a);
  }
  const done = new Set<string>();
  const lines: number[][] = [];
  const walk = (a: number, b: number): void => {
    const line = [a, b];
    done.add(edgeKey(a, b));
    while (next[b].length === 2) {
      const c = next[b][0] === a ? next[b][1] : next[b][0];
      if (done.has(edgeKey(b, c))) break;
      done.add(edgeKey(b, c));
      line.push(c);
      [a, b] = [b, c];
    }
    lines.push(line);
  };
  next.forEach((l, v) => {
    if (l.length !== 2) for (const w of l) if (!done.has(edgeKey(v, w))) walk(v, w);
  });
  next.forEach((l, v) => {
    for (const w of l) if (!done.has(edgeKey(v, w))) walk(v, w);
  });
  return { lines, next };
}

/** The radius of every vertex: from the root to the free ends by the length of the way. */
function radiiOf(m: MeshData, next: number[][], p: z.infer<typeof schema>): number[] {
  const n = vertexCount(m);
  if (p.radii.length) {
    if (p.radii.length !== n) throw new Error(`radii has ${p.radii.length} values, the mesh ${n} vertices`);
    return p.radii;
  }
  if (p.tip_radius === null) return new Array<number>(n).fill(p.radius);
  const at = (v: number): Vec3 => [m.positions[v * 3], m.positions[v * 3 + 1], m.positions[v * 3 + 2]];
  const far = new Array<number>(n).fill(-1);
  const from = new Array<number>(n).fill(-1);
  const order: number[] = [];
  for (const start of [Math.min(p.root, n - 1), ...next.keys()]) {
    if (far[start] >= 0) continue;
    far[start] = 0;
    const line = [start];
    for (const v of line)
      for (const w of next[v])
        if (far[w] < 0) {
          const [a, b] = [at(v), at(w)];
          far[w] = far[v] + Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
          from[w] = v;
          line.push(w);
        }
    for (const v of line) order.push(v);
  }
  // how far it is from the root to the farthest end beyond each vertex
  const end = far.slice();
  for (const v of order.reverse()) if (from[v] >= 0) end[from[v]] = Math.max(end[from[v]], end[v]);
  return far.map((d, v) => p.radius + (p.tip_radius! - p.radius) * (end[v] > 0 ? d / end[v] : 0));
}

/** A line made finer: a curve through its vertices. */
function curved(nodes: Node[], steps: number, closed: boolean): Node[] {
  if (steps === 1 || nodes.length < 3) return nodes;
  const n = nodes.length;
  const at = (i: number): Node =>
    closed ? nodes[(i + n - 1) % (n - 1)] : nodes[Math.min(n - 1, Math.max(0, i))];
  const out: Node[] = [];
  for (let i = 0; i + 1 < n; i++) {
    const [a, b, c, d] = [at(i - 1), nodes[i], nodes[i + 1], at(i + 2)];
    for (let s = 0; s < steps; s++) {
      const t = s / steps;
      const w = [
        -0.5 * t * t * t + t * t - 0.5 * t,
        1.5 * t * t * t - 2.5 * t * t + 1,
        -1.5 * t * t * t + 2 * t * t + 0.5 * t,
        0.5 * t * t * t - 0.5 * t * t,
      ];
      out.push({
        p: [0, 1, 2].map((k) => a.p[k] * w[0] + b.p[k] * w[1] + c.p[k] * w[2] + d.p[k] * w[3]) as Vec3,
        r: b.r + (c.r - b.r) * t,
      });
    }
  }
  out.push(nodes[n - 1]);
  return out;
}

export function skinMesh(m: MeshData, p: z.infer<typeof schema>): MeshData {
  const { lines, next } = linesOf(m);
  if (!lines.length) throw new Error('the mesh has no edges to put a skin on');
  const radii = radiiOf(m, next, p).map((r) => Math.max(1e-6, r));
  const inUse = lines.flat().map((v) => radii[v]);
  const least = inUse.reduce((a, b) => Math.min(a, b));
  const most = inUse.reduce((a, b) => Math.max(a, b));
  const h = p.resolution || Math.max(least / 3, most / 12);
  // thinner than the grid a tube would fall to pieces
  const thin = 0.9 * h;
  const tubes = lines.map((l) =>
    curved(
      l.map((v) => ({
        p: [m.positions[v * 3], m.positions[v * 3 + 1], m.positions[v * 3 + 2]] as Vec3,
        r: Math.max(thin, radii[v]),
      })),
      p.curve_steps,
      l[0] === l[l.length - 1],
    ),
  );
  const lo: Vec3 = [Infinity, Infinity, Infinity];
  for (const t of tubes) for (const q of t) for (let k = 0; k < 3; k++) lo[k] = Math.min(lo[k], q.p[k] - q.r);
  const o: Vec3 = [lo[0] - 3.37 * h, lo[1] - 3.41 * h, lo[2] - 3.35 * h];
  const key = (x: number, y: number, z: number): number => (z * 65536 + y) * 65536 + x;
  /** Distance to the body near it, by point of the grid. */
  const field = new Map<number, number>();
  for (const tube of tubes) {
    const own = new Map<number, number>();
    let radius = 0;
    for (let i = 0; i + 1 < tube.length || i === 0; i++) {
      const a = tube[i];
      const b = tube[i + 1] ?? a;
      const e: Vec3 = [b.p[0] - a.p[0], b.p[1] - a.p[1], b.p[2] - a.p[2]];
      const l2 = e[0] * e[0] + e[1] * e[1] + e[2] * e[2];
      const r = Math.max(a.r, b.r);
      radius = Math.max(radius, r);
      const reach = r + 2 * h + p.blend * r;
      const box = [0, 1, 2].map((k) => [
        Math.floor((Math.min(a.p[k], b.p[k]) - reach - o[k]) / h),
        Math.ceil((Math.max(a.p[k], b.p[k]) + reach - o[k]) / h),
      ]);
      const room = box.reduce((v, s) => v * (s[1] - s[0]), 1);
      if (room > 10 * SKIN_MAX_POINTS || box.some((s) => s[1] > 65000))
        throw new Error(`resolution ${h} is too small for this skeleton: use a larger one`);
      for (let z = Math.max(0, box[2][0]); z <= box[2][1]; z++)
        for (let y = Math.max(0, box[1][0]); y <= box[1][1]; y++)
          for (let x = Math.max(0, box[0][0]); x <= box[0][1]; x++) {
            const dx = o[0] + x * h - a.p[0];
            const dy = o[1] + y * h - a.p[1];
            const dz = o[2] + z * h - a.p[2];
            const t = l2 > 0 ? Math.min(1, Math.max(0, (dx * e[0] + dy * e[1] + dz * e[2]) / l2)) : 0;
            const d =
              Math.sqrt((dx - e[0] * t) ** 2 + (dy - e[1] * t) ** 2 + (dz - e[2] * t) ** 2) -
              (a.r + (b.r - a.r) * t);
            if (d > reach - r) continue;
            const k = key(x, y, z);
            const old = own.get(k);
            if (old === undefined || d < old) own.set(k, d);
          }
      if (own.size + field.size > SKIN_MAX_POINTS)
        throw new Error(`resolution ${h} is too small for this skeleton: use a larger one`);
    }
    const soft = p.blend * radius;
    for (const [k, d] of own) {
      const old = field.get(k);
      if (old === undefined) field.set(k, d);
      else {
        const w = soft > 0 ? Math.max(0, soft - Math.abs(old - d)) / soft : 0;
        field.set(k, Math.min(old, d) - (w * w * soft) / 4);
      }
    }
  }
  const cells: number[] = [];
  for (const [k, d] of field)
    if (d < 0) {
      const [x, y, z] = [k % 65536, Math.floor(k / 65536) % 65536, Math.floor(k / 4294967296)];
      // deep inside there is nothing to look at
      if (d > -2 * h) for (let c = 0; c < 8; c++) cells.push(x - (c & 1), y - ((c >> 1) & 1), z - (c >> 2));
    }
  closeTouching(
    {
      inside: (x, y, z) => (field.get(key(x, y, z)) ?? 1) < 0,
      distance: (x, y, z) => field.get(key(x, y, z)) ?? Infinity,
      add: (x, y, z) => field.set(key(x, y, z), -0.05 * h),
    },
    cells,
  );
  const net = new SurfaceNet(o, h);
  const mat = m.faceMaterials[0] ?? 0;
  const step = [1, 65536, 65536 * 65536];
  for (const [k, d] of field)
    for (let axis = 0 as 0 | 1 | 2; axis < 3; axis++) {
      const far = field.get(k + step[axis]);
      if (far === undefined || d < 0 === far < 0) continue;
      const at = [k % 65536, Math.floor(k / 65536) % 65536, Math.floor(k / 4294967296)];
      const q: Vec3 = [o[0] + at[0] * h, o[1] + at[1] * h, o[2] + at[2] * h];
      q[axis] += (d / (d - far)) * h;
      net.cross(at[0], at[1], at[2], axis, q, d < 0, null, mat);
    }
  const out = net.build(p.use_smooth_shade);
  return withPositions(out, smoothPositions(out, 0.5, 2, [true, true, true]));
}

/**
 * The radius the Skin modifier gives every vertex of a skeleton; null when `radii` was written for
 * another number of vertices. A panel starts from it when single vertices get a radius of their own.
 */
export function skinRadii(m: MeshData, params: Record<string, unknown>): number[] | null {
  const p = schema.parse(params);
  if (p.radii.length && p.radii.length !== vertexCount(m)) return null;
  return [...radiiOf(m, linesOf(m).next, p)];
}

export const skinModifier: ModifierDef<typeof schema> = {
  type: 'SKIN',
  label: 'Skin',
  category: 'GENERATE',
  description:
    'Puts a round body around the edges of the mesh, with branches that grow into each other: trees, roots, corals, ' +
    'cables, stick figures that become creatures. Draw the skeleton by extruding vertices; radius, tip_radius or ' +
    'radii say how thick it is.',
  schema,
  apply: (mesh, p) => (vertexCount(mesh) ? skinMesh(mesh, p) : mesh),
};
