import { z } from 'zod';
import type { MeshData } from '../mesh/types';
import { vertexCount } from '../mesh/types';
import { vertexGroupWeights } from '../mesh/shape-keys';
import type { ModifierDef } from './registry';
import { withPositions } from './util';

/*
 * Corrective Smooth: smooths what a pose did to a mesh, and gives back the detail the mesh has at rest, so
 * that elbows, knees and shoulders bend softly and keep their volume. For every corner of a face the way
 * from the smoothed to the real vertex is kept at rest in the axes of the smoothed face, and added again in
 * the axes the smoothed face has in the pose.
 */

const schema = z.object({
  factor: z.number().min(0).max(1).default(0.5).describe('Strength of each smoothing step'),
  iterations: z.number().int().min(0).max(200).default(5).describe('Smoothing steps: more reach farther'),
  scale: z.number().min(0).max(10).default(1).describe('How much of the detail of the rest shape comes back'),
  smooth_type: z
    .enum(['SIMPLE', 'LENGTH_WEIGHTED'])
    .default('SIMPLE')
    .describe('LENGTH_WEIGHTED minds the lengths of the edges, for meshes with very uneven faces'),
  use_only_smooth: z
    .boolean()
    .default(false)
    .describe('Smooth without giving the detail back (to see what it does)'),
  use_pin_boundary: z
    .boolean()
    .default(false)
    .describe('Leave vertices at open borders where the pose has them'),
  vertex_group: z.string().default('').describe('Vertex group that says where it works (empty: everywhere)'),
  invert_vertex_group: z.boolean().default(false).describe('Work where the group has no weight'),
});
type Params = z.infer<typeof schema>;

/** What the smoothing needs of the faces, kept as long as they are. */
interface Net {
  start: Int32Array;
  next: Int32Array;
  border: Uint8Array;
}
const nets = new WeakMap<number[][], Net>();

function netOf(m: MeshData): Net {
  let net = nets.get(m.faces);
  const n = vertexCount(m);
  if (net && net.border.length === n) return net;
  const links: number[][] = Array.from({ length: n }, () => []);
  const times = new Map<number, number>();
  for (const face of m.faces)
    for (let i = 0; i < face.length; i++) {
      const a = face[i];
      const b = face[(i + 1) % face.length];
      const k = a < b ? a * 67108864 + b : b * 67108864 + a;
      const t = times.get(k) ?? 0;
      times.set(k, t + 1);
      if (!t) {
        links[a].push(b);
        links[b].push(a);
      }
    }
  const border = new Uint8Array(n);
  for (const [k, t] of times)
    if (t === 1) {
      border[Math.floor(k / 67108864)] = 1;
      border[k % 67108864] = 1;
    }
  const start = new Int32Array(n + 1);
  for (let v = 0; v < n; v++) start[v + 1] = start[v] + links[v].length;
  net = { start, next: Int32Array.from(links.flat()), border };
  nets.set(m.faces, net);
  return net;
}

function smoothed(
  positions: ArrayLike<number>,
  net: Net,
  p: Params,
  weight: Float32Array | null,
): Float64Array {
  let cur = Float64Array.from(positions);
  let out = new Float64Array(cur.length);
  const n = net.border.length;
  for (let it = 0; it < p.iterations; it++) {
    for (let v = 0; v < n; v++) {
      const i = v * 3;
      const from = net.start[v];
      const to = net.start[v + 1];
      const f = net.border[v] && p.use_pin_boundary ? 0 : p.factor * (weight ? weight[v] : 1);
      if (from === to || !f) {
        out[i] = cur[i];
        out[i + 1] = cur[i + 1];
        out[i + 2] = cur[i + 2];
        continue;
      }
      let x = 0;
      let y = 0;
      let z = 0;
      let sum = 0;
      for (let e = from; e < to; e++) {
        const w = net.next[e] * 3;
        const dx = cur[w] - cur[i];
        const dy = cur[w + 1] - cur[i + 1];
        const dz = cur[w + 2] - cur[i + 2];
        const s = p.smooth_type === 'SIMPLE' ? 1 : Math.hypot(dx, dy, dz);
        x += dx * s;
        y += dy * s;
        z += dz * s;
        sum += s;
      }
      const k = sum > 0 ? f / sum : 0;
      out[i] = cur[i] + x * k;
      out[i + 1] = cur[i + 1] + y * k;
      out[i + 2] = cur[i + 2] + z * k;
    }
    [cur, out] = [out, cur];
  }
  return cur;
}

/** Axes of a corner (tangent, bitangent, normal in `out`) and its angle; 0 when the corner has no area. */
function cornerAxes(p: Float64Array, a: number, v: number, b: number, out: Float64Array): number {
  const i = v * 3;
  let ax = p[a * 3] - p[i];
  let ay = p[a * 3 + 1] - p[i + 1];
  let az = p[a * 3 + 2] - p[i + 2];
  let bx = p[b * 3] - p[i];
  let by = p[b * 3 + 1] - p[i + 1];
  let bz = p[b * 3 + 2] - p[i + 2];
  const la = Math.sqrt(ax * ax + ay * ay + az * az);
  const lb = Math.sqrt(bx * bx + by * by + bz * bz);
  if (!(la > 0) || !(lb > 0)) return 0;
  ax /= la;
  ay /= la;
  az /= la;
  bx /= lb;
  by /= lb;
  bz /= lb;
  const nx = by * az - bz * ay;
  const ny = bz * ax - bx * az;
  const nz = bx * ay - by * ax;
  const s = Math.sqrt(nx * nx + ny * ny + nz * nz);
  if (s < 1e-9) return 0;
  // the tangent lies between both edges, so both count alike when the pose shears the corner
  let tx = ax + bx;
  let ty = ay + by;
  let tz = az + bz;
  let lt = Math.sqrt(tx * tx + ty * ty + tz * tz);
  if (lt < 1e-9) {
    tx = ax;
    ty = ay;
    tz = az;
    lt = 1;
  }
  out[0] = tx / lt;
  out[1] = ty / lt;
  out[2] = tz / lt;
  out[6] = nx / s;
  out[7] = ny / s;
  out[8] = nz / s;
  out[3] = out[7] * out[2] - out[8] * out[1];
  out[4] = out[8] * out[0] - out[6] * out[2];
  out[5] = out[6] * out[1] - out[7] * out[0];
  return Math.atan2(s, ax * bx + ay * by + az * bz);
}

/** The detail of the rest shape in the axes of every corner. */
const details = new WeakMap<ArrayLike<number>, { key: string; delta: Float32Array }>();

function restDetail(
  m: MeshData,
  rest: MeshData,
  net: Net,
  p: Params,
  weight: Float32Array | null,
): Float32Array {
  const key = `${p.factor}|${p.iterations}|${p.smooth_type}|${p.use_pin_boundary}|${p.vertex_group}|${p.invert_vertex_group}`;
  const known = details.get(rest.positions);
  // weights are read from outside: with them the detail is made anew
  if (known?.key === key && !weight) return known.delta;
  const soft = smoothed(rest.positions, net, p, weight);
  let corners = 0;
  for (const f of m.faces) corners += f.length;
  const delta = new Float32Array(corners * 3);
  const axes = new Float64Array(9);
  const P = rest.positions;
  let c = 0;
  for (const face of m.faces)
    for (let i = 0; i < face.length; i++, c += 3) {
      const v = face[i];
      const n = face.length;
      if (!cornerAxes(soft, face[(i + n - 1) % n], v, face[(i + 1) % n], axes)) continue;
      const dx = P[v * 3] - soft[v * 3];
      const dy = P[v * 3 + 1] - soft[v * 3 + 1];
      const dz = P[v * 3 + 2] - soft[v * 3 + 2];
      for (let k = 0; k < 3; k++)
        delta[c + k] = axes[k * 3] * dx + axes[k * 3 + 1] * dy + axes[k * 3 + 2] * dz;
    }
  details.set(rest.positions, { key, delta });
  return delta;
}

export function correctiveSmooth(
  m: MeshData,
  rest: MeshData,
  p: Params,
  weight: Float32Array | null,
): number[] {
  const net = netOf(m);
  const soft = smoothed(m.positions, net, p, weight);
  if (p.use_only_smooth) return Array.from(soft);
  const delta = restDetail(m, rest, net, p, weight);
  const n = net.border.length;
  const add = new Float64Array(n * 3);
  const sum = new Float64Array(n);
  const axes = new Float64Array(9);
  let c = 0;
  for (const face of m.faces)
    for (let i = 0; i < face.length; i++, c += 3) {
      const v = face[i];
      const k = face.length;
      const w = cornerAxes(soft, face[(i + k - 1) % k], v, face[(i + 1) % k], axes);
      if (!w) continue;
      sum[v] += w;
      for (let j = 0; j < 3; j++)
        add[v * 3 + j] += w * (axes[j] * delta[c] + axes[3 + j] * delta[c + 1] + axes[6 + j] * delta[c + 2]);
    }
  const out = new Array<number>(n * 3);
  for (let v = 0; v < n; v++)
    for (let j = 0; j < 3; j++)
      out[v * 3 + j] = soft[v * 3 + j] + (sum[v] > 0 ? (add[v * 3 + j] / sum[v]) * p.scale : 0);
  return out;
}

export const correctiveSmoothModifier: ModifierDef<typeof schema> = {
  type: 'CORRECTIVE_SMOOTH',
  label: 'Smooth Corrective',
  category: 'DEFORM',
  description:
    'Smooths what an armature did to the mesh and keeps the detail and the volume of the rest shape: elbows, knees ' +
    'and shoulders bend without collapsing. Place it directly after the Armature modifier, before Subdivision ' +
    'Surface. The rest shape is the mesh as it comes into the armature, shape keys included.',
  schema,
  disabled: (p) => (p.iterations === 0 || p.factor === 0 ? 'has no iterations or a factor of 0' : null),
  apply(mesh, p, ctx) {
    const n = vertexCount(mesh);
    if (!n || !mesh.faces.length) return mesh;
    const rest = ctx.restMesh;
    if (!p.use_only_smooth) {
      // applied by itself, not in a stack: nothing has posed the mesh
      if (rest === undefined) return mesh;
      if (!rest || rest.positions.length !== mesh.positions.length)
        throw new Error(
          'the mesh has other vertices than at rest: place Smooth Corrective directly after the Armature modifier, ' +
            'before modifiers that add or remove vertices',
        );
      // not posed: exactly the rest shape
      if (rest.positions === mesh.positions) return mesh;
    }
    let weight: Float32Array | null = null;
    if (p.vertex_group) {
      const g = ctx.vertexGroups?.find((x) => x.name === p.vertex_group);
      if (!g) throw new Error(`vertex group '${p.vertex_group}' not found`);
      weight = vertexGroupWeights(g, n);
      if (p.invert_vertex_group) weight = weight.map((w) => 1 - w);
    }
    return withPositions(mesh, correctiveSmooth(mesh, rest ?? mesh, p, weight));
  },
};
