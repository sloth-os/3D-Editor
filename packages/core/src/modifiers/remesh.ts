import { z } from 'zod';
import type { Vec3 } from '../math/types';
import type { MeshData } from '../mesh/types';
import { triangulateMesh } from '../mesh/triangulate';
import { faceNormal } from '../mesh/normals';
import type { ModifierDef } from './registry';
import { smoothPositions } from './smooth';
import { SurfaceNet, closeTouching } from './surface-net';
import { withPositions } from './util';

/*
 * Remesh (voxel): one closed skin of even quads around everything the mesh encloses, so parts that overlap
 * become one body. For every line of the grid along each axis the places where it enters and leaves the
 * parts are collected; a point is inside when at least two of the three directions say so, which forgives
 * small holes.
 */

/** Most points of the grid, and most faces, of a remesh. */
export const REMESH_MAX_POINTS = 24_000_000;
export const REMESH_MAX_FACES = 1_500_000;

const schema = z.object({
  voxel_size: z
    .number()
    .min(0.0001)
    .max(1000)
    .default(0.1)
    .describe('Size of the quads in object units: what is thinner than it gets lost'),
  use_sharp: z.boolean().default(false).describe('Keep edges and corners instead of rounding them'),
  smooth_iterations: z.number().int().min(0).max(50).default(1).describe('Smoothing steps afterwards'),
  use_smooth_shade: z.boolean().default(true).describe('Shade the result smooth'),
});

/** Where the lines of the grid along one axis meet the surface. */
interface Lines {
  head: Int32Array;
  next: number[];
  place: number[];
  tri: number[];
  up: boolean[];
}

export function voxelRemesh(m: MeshData, p: z.infer<typeof schema>): MeshData {
  const h = p.voxel_size;
  const lo: Vec3 = [Infinity, Infinity, Infinity];
  const hi: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const face of m.faces)
    for (const v of face)
      for (let k = 0; k < 3; k++) {
        lo[k] = Math.min(lo[k], m.positions[v * 3 + k]);
        hi[k] = Math.max(hi[k], m.positions[v * 3 + k]);
      }
  if (!(hi[0] >= lo[0])) return m;
  // off the round numbers modellers use, so that hardly a line runs along a face
  const o: Vec3 = [lo[0] - h * 1.3719, lo[1] - h * 1.4133, lo[2] - h * 1.3517];
  const n = [0, 1, 2].map((k) => Math.ceil((hi[k] - o[k]) / h) + 2);
  const total = n[0] * n[1] * n[2];
  if (total > REMESH_MAX_POINTS) {
    const least = h * Math.cbrt(total / REMESH_MAX_POINTS);
    throw new Error(
      `voxel_size ${h} is too small for this mesh: use at least ${Number(least.toPrecision(2)) * 1.1}`,
    );
  }
  const { indices, triFace } = triangulateMesh(m);
  const lines = [0, 1, 2].map((axis) => linesAlong(m, indices, axis, o, h, n));
  const votes = new Uint8Array(total);
  const stride = [1, n[0], n[0] * n[1]];
  lines.forEach((l, axis) => {
    const b = (axis + 1) % 3;
    const c = (axis + 2) % 3;
    for (let j = 0; j < n[c]; j++)
      for (let i = 0; i < n[b]; i++) {
        const hits = hitsOf(l, j * n[b] + i);
        let depth = 0;
        for (let e = 0; e + 1 < hits.length; e++) {
          depth += l.up[hits[e]] ? -1 : 1;
          if (depth <= 0) continue;
          const from = Math.ceil(l.place[hits[e]]);
          const to = Math.min(n[axis] - 1, Math.floor(l.place[hits[e + 1]]));
          const base = i * stride[b] + j * stride[c];
          for (let k = Math.max(0, from); k <= to; k++) votes[base + k * stride[axis]]++;
        }
      }
  });
  const mixed: number[] = [];
  for (let z = 0; z + 1 < n[2]; z++)
    for (let y = 0; y + 1 < n[1]; y++)
      for (let x = 0; x + 1 < n[0]; x++) {
        const i = x + y * stride[1] + z * stride[2];
        const first = votes[i] >= 2;
        for (let c = 1; c < 8; c++)
          if (votes[i + (c & 1) + ((c >> 1) & 1) * stride[1] + (c >> 2) * stride[2]] >= 2 !== first) {
            mixed.push(x, y, z);
            break;
          }
      }
  const at3 = (x: number, y: number, z: number): number => x + y * stride[1] + z * stride[2];
  closeTouching(
    {
      inside: (x, y, z) => votes[at3(x, y, z)] >= 2,
      distance: (x, y, z) => 3 - votes[at3(x, y, z)],
      add: (x, y, z) => {
        votes[at3(x, y, z)] = 3;
      },
    },
    mixed,
  );
  const net = new SurfaceNet(o, h, p.use_sharp);
  const normals = new Map<number, Vec3>();
  const normalOf = (f: number): Vec3 => {
    let v = normals.get(f);
    if (!v) normals.set(f, (v = faceNormal(m, f)));
    return v;
  };
  for (let z = 0; z < n[2]; z++)
    for (let y = 0; y < n[1]; y++)
      for (let x = 0; x < n[0]; x++) {
        const i = x + y * stride[1] + z * stride[2];
        const inside = votes[i] >= 2;
        const at = [x, y, z];
        for (let axis = 0 as 0 | 1 | 2; axis < 3; axis++) {
          if (at[axis] + 1 >= n[axis]) continue;
          if (votes[i + stride[axis]] >= 2 === inside) continue;
          const l = lines[axis];
          const b = (axis + 1) % 3;
          const c = (axis + 2) % 3;
          let place = at[axis] + 0.5;
          let tri = -1;
          let depth = 0;
          for (const e of hitsOf(l, at[c] * n[b] + at[b])) {
            const was = depth > 0;
            depth += l.up[e] ? -1 : 1;
            if (l.place[e] < at[axis] || l.place[e] > at[axis] + 1) continue;
            // the place where the line really goes in or out, not one inside another part
            if (depth > 0 !== was || tri < 0) {
              place = l.place[e];
              tri = l.tri[e];
            }
          }
          const q: Vec3 = [o[0] + x * h, o[1] + y * h, o[2] + z * h];
          q[axis] = o[axis] + place * h;
          const f = tri < 0 ? -1 : triFace[tri];
          net.cross(
            x,
            y,
            z,
            axis,
            q,
            inside,
            f < 0 ? null : normalOf(f),
            f < 0 ? 0 : (m.faceMaterials[f] ?? 0),
          );
          if (net.faces > REMESH_MAX_FACES)
            throw new Error(`voxel_size ${h} gives more than ${REMESH_MAX_FACES} faces: use a larger one`);
        }
      }
  const out = net.build(p.use_smooth_shade);
  if (!out.faces.length)
    throw new Error(
      'nothing is thick enough for this voxel_size, or the mesh is open: close it or use a smaller one',
    );
  return p.smooth_iterations && !p.use_sharp
    ? withPositions(out, smoothPositions(out, 0.5, p.smooth_iterations, [true, true, true]))
    : out;
}

function hitsOf(l: Lines, column: number): number[] {
  const out: number[] = [];
  for (let e = l.head[column]; e >= 0; e = l.next[e]) out.push(e);
  return out.length > 1 ? out.sort((a, b) => l.place[a] - l.place[b] || a - b) : out;
}

function linesAlong(
  m: MeshData,
  tris: readonly number[],
  axis: number,
  o: Vec3,
  h: number,
  n: number[],
): Lines {
  const b = (axis + 1) % 3;
  const c = (axis + 2) % 3;
  const l: Lines = { head: new Int32Array(n[b] * n[c]).fill(-1), next: [], place: [], tri: [], up: [] };
  const p = m.positions;
  // twice the area of (q → r, point), the same number with the other sign for the edge walked back
  const side = (q: number, r: number, x: number, y: number): number => {
    const [s, t] = q < r ? [q, r] : [r, q];
    const v =
      (p[t * 3 + b] - p[s * 3 + b]) * (y - p[s * 3 + c]) - (p[t * 3 + c] - p[s * 3 + c]) * (x - p[s * 3 + b]);
    return q < r ? v : -v;
  };
  for (let t = 0; t * 3 < tris.length; t++) {
    const v = [tris[t * 3], tris[t * 3 + 1], tris[t * 3 + 2]];
    const xs = v.map((i) => p[i * 3 + b]);
    const ys = v.map((i) => p[i * 3 + c]);
    const area = side(v[0], v[1], xs[2], ys[2]);
    if (!area) continue;
    const i0 = Math.max(0, Math.ceil((Math.min(...xs) - o[b]) / h));
    const i1 = Math.min(n[b] - 1, Math.floor((Math.max(...xs) - o[b]) / h));
    const j0 = Math.max(0, Math.ceil((Math.min(...ys) - o[c]) / h));
    const j1 = Math.min(n[c] - 1, Math.floor((Math.max(...ys) - o[c]) / h));
    for (let j = j0; j <= j1; j++)
      for (let i = i0; i <= i1; i++) {
        const x = o[b] + i * h;
        const y = o[c] + j * h;
        const w0 = side(v[1], v[2], x, y);
        const w1 = side(v[2], v[0], x, y);
        const w2 = side(v[0], v[1], x, y);
        // a point on an edge belongs to the triangle on one side of it
        if (area > 0 ? w0 < 0 || w1 < 0 || w2 < 0 : w0 >= 0 || w1 >= 0 || w2 >= 0) continue;
        const z =
          (w0 * p[v[0] * 3 + axis] + w1 * p[v[1] * 3 + axis] + w2 * p[v[2] * 3 + axis]) /
          (w0 + w1 + w2 || area);
        const k = j * n[b] + i;
        l.next.push(l.head[k]);
        l.head[k] = l.place.length;
        l.place.push((z - o[axis]) / h);
        l.tri.push(t);
        // seen along the axis the corners run counter-clockwise: the face looks along it
        l.up.push(area > 0);
      }
  }
  return l;
}

export const remeshModifier: ModifierDef<typeof schema> = {
  type: 'REMESH',
  label: 'Remesh',
  category: 'GENERATE',
  description:
    'Makes one closed skin of even quads around the whole mesh: parts that overlap grow into one body (a handle and ' +
    'its jug, a creature out of balls), ready to be smoothed, sculpted and deformed. The mesh has to be closed. ' +
    'Materials are kept, texture maps are not: use textures with projection BOX.',
  schema,
  apply: (mesh, p) => (mesh.faces.length ? voxelRemesh(mesh, p) : mesh),
};
