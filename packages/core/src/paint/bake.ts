import type { MeshData } from '../mesh/types';
import type { Mat4, Vec3 } from '../math/types';
import { buildBVH } from '../render/pathtrace/bvh';
import { SceneIntersector } from '../render/pathtrace/intersect';
import { meshGeometry } from '../render/pathtrace/geometry';
import { hash01 } from './tile';
import type { SurfaceAtlas } from './surface';

/*
 * What rays find out about a surface, texel by texel of its painting: how much of the sky each place
 * sees, how deep it lies in a hollow, how near it is to an outer edge. Baked shade and the masks for dirt
 * and wear come from here.
 */

/** What `surfaceField` can measure. */
export type FieldKind = 'OCCLUSION' | 'HOLLOWS' | 'EDGES';

/** How far the rays of each look unless told otherwise, in shares of the object's size. */
export const REACH: Record<FieldKind, number> = { OCCLUSION: 0.25, HOLLOWS: 0.04, EDGES: 0.015 };

export interface FieldOptions {
  /** Rays per texel. */
  samples: number;
  /** How far they look (metres). */
  distance: number;
  /** Other things that stand in the way, and where (their object space → the atlas's). */
  others?: readonly { mesh: MeshData; matrix: Mat4 }[];
}

const IDENTITY = [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0];

/** Rays against meshes, each under a matrix that is already in it: all in one space. */
export function raysOn(meshes: readonly { mesh: MeshData; matrix: Mat4 }[]): SceneIntersector {
  const geometries = meshes.map(({ mesh, matrix: m }) => {
    const P = mesh.positions;
    const positions = new Array<number>(P.length);
    for (let i = 0; i < P.length; i += 3)
      for (let k = 0; k < 3; k++)
        positions[i + k] = m[k]! * P[i]! + m[k + 4]! * P[i + 1]! + m[k + 8]! * P[i + 2]! + m[k + 12]!;
    // (what is painted on it, and its colours, do not matter to a ray)
    return meshGeometry({ ...mesh, positions, uvs: null, colors: null, paint: undefined });
  });
  const n = geometries.length;
  const boxes = new Float64Array(n * 6);
  geometries.forEach((g, i) => boxes.set(g.bounds, i * 6));
  const same = Float64Array.from({ length: n * 12 }, (_, i) => IDENTITY[i % 12]!);
  return new SceneIntersector(
    geometries,
    {
      count: n,
      geom: Int32Array.from({ length: n }, (_, i) => i),
      xform: same,
      inv: same,
      filtered: new Uint8Array(n),
    },
    buildBVH(boxes, n, 1),
  );
}

/** The matrix that lays a mesh in its atlas's space. */
export const atlasMatrix = (scale: Readonly<Vec3>): Mat4 => [
  ...[scale[0], 0, 0, 0],
  ...[0, scale[1], 0, 0],
  ...[0, 0, scale[2], 0],
  ...[0, 0, 0, 1],
];

/** Directions over a half sphere round z, more of them near it (cosine), evenly spread. */
export function hemisphere(n: number): Float64Array {
  const out = new Float64Array(n * 3);
  for (let i = 0; i < n; i++) {
    const r = Math.sqrt((i + 0.5) / n);
    const a = i * 2.399963229728653;
    out[i * 3] = r * Math.cos(a);
    out[i * 3 + 1] = r * Math.sin(a);
    out[i * 3 + 2] = Math.sqrt(Math.max(0, 1 - r * r));
  }
  return out;
}

/** Two directions square to n and each other. */
export function frameOf(x: number, y: number, z: number): [number, number, number, number, number, number] {
  const s = z >= 0 ? 1 : -1;
  const a = -1 / (s + z);
  const b = x * y * a;
  return [1 + s * x * x * a, s * b, -s * x, b, s + y * y * a, -y];
}

/**
 * One number, 0 … 1, for every texel of a picture of the atlas's size (0 where no surface is):
 * OCCLUSION and HOLLOWS how much of what is above a place is closed, EDGES how much of what is below it is
 * open to the side.
 */
export function surfaceField(
  atlas: SurfaceAtlas,
  mesh: MeshData,
  kind: FieldKind,
  o: FieldOptions,
): Float32Array {
  // (parts wound inside out are turned, so that going in and out of them means what it should)
  const inside = atlas.turned.some((x) => x)
    ? new Set(Array.from(atlas.face).filter((_, t) => atlas.turned[t]))
    : null;
  const faces = inside ? mesh.faces.map((f, i) => (inside.has(i) ? [...f].reverse() : f)) : mesh.faces;
  const rays = raysOn([
    { mesh: { ...mesh, faces }, matrix: atlasMatrix(atlas.scale) },
    ...(kind === 'OCCLUSION' ? (o.others ?? []) : []),
  ]);
  const out = new Float32Array(atlas.size * atlas.size);
  const dirs = hemisphere(o.samples);
  const { position: P, normal: N, texels } = atlas;
  const R = rays.ray;
  const lift = Math.max(atlas.texel * 0.05, o.distance * 1e-3, 1e-6);
  const side = kind === 'EDGES' ? -1 : 1;
  for (let k = 0; k < texels.length; k++) {
    const l = Math.sqrt(N[k * 3]! ** 2 + N[k * 3 + 1]! ** 2 + N[k * 3 + 2]! ** 2) || 1;
    const nx = N[k * 3]! / l;
    const ny = N[k * 3 + 1]! / l;
    const nz = N[k * 3 + 2]! / l;
    const [ax, ay, az, bx, by, bz] = frameOf(nx, ny, nz);
    const turn = hash01(k, 77, 5) * 6.283185307179586;
    const c = Math.cos(turn);
    const s = Math.sin(turn);
    let sum = 0;
    for (let i = 0; i < o.samples; i++) {
      const u = dirs[i * 3]! * c - dirs[i * 3 + 1]! * s;
      const v = dirs[i * 3]! * s + dirs[i * 3 + 1]! * c;
      const w = dirs[i * 3 + 2]! * side;
      R[0] = P[k * 3]! + nx * lift * side;
      R[1] = P[k * 3 + 1]! + ny * lift * side;
      R[2] = P[k * 3 + 2]! + nz * lift * side;
      R[3] = u * ax + v * bx + w * nx;
      R[4] = u * ay + v * by + w * ny;
      R[5] = u * az + v * bz + w * nz;
      R[6] = o.distance;
      if (!rays.intersectRay()) continue;
      let part = 1 - rays.t / o.distance;
      if (kind === 'EDGES') {
        // (the far side of a thin board is no edge: it faces away from here)
        const V = rays.geometries[rays.inst]!.verts;
        const q = rays.tri * 9;
        const e = [V[q + 3]! - V[q]!, V[q + 4]! - V[q + 1]!, V[q + 5]! - V[q + 2]!];
        const g = [V[q + 6]! - V[q]!, V[q + 7]! - V[q + 1]!, V[q + 8]! - V[q + 2]!];
        const fx = e[1]! * g[2]! - e[2]! * g[1]!;
        const fy = e[2]! * g[0]! - e[0]! * g[2]!;
        const fz = e[0]! * g[1]! - e[1]! * g[0]!;
        // (going into another part that sticks in this one: a joint, where nothing wears)
        if (R[3]! * fx + R[4]! * fy + R[5]! * fz < 0) continue;
        const fl = Math.sqrt(fx * fx + fy * fy + fz * fz) || 1;
        part *= 1 - Math.min(1, Math.abs(fx * nx + fy * ny + fz * nz) / fl);
      } else part = Math.sqrt(part);
      sum += part;
    }
    out[texels[k]!] = Math.min(1, sum / o.samples);
  }
  smoothField(out, atlas, 2);
  return out;
}

/** Evens a field out over neighbouring texels of the surface, and carries it over the islands' edges. */
export function smoothField(f: Float32Array, atlas: SurfaceAtlas, rounds: number): void {
  const n = atlas.size;
  const on = new Uint8Array(n * n);
  for (const t of atlas.texels) on[t] = 1;
  for (let r = 0; r < rounds; r++) {
    const from = f.slice();
    for (const t of atlas.texels) {
      const x = t % n;
      const y = (t - x) / n;
      let sum = 0;
      let count = 0;
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++) {
          if (x + dx < 0 || y + dy < 0 || x + dx >= n || y + dy >= n) continue;
          const at = t + dy * n + dx;
          if (!on[at]) continue;
          sum += from[at]!;
          count++;
        }
      f[t] = sum / count;
    }
  }
  const { bleedTo, bleedFrom } = atlas;
  for (let i = 0; i < bleedTo.length; i++) f[bleedTo[i]!] = f[bleedFrom[i]!]!;
}

/** The value of a field of `n`² at a texel of another picture of the same map, between its texels. */
export function fieldAt(f: Float32Array, n: number, texel: number, size: number): number {
  if (n === size) return f[texel]!;
  const x = (((texel % size) + 0.5) * n) / size - 0.5;
  const y = ((Math.floor(texel / size) + 0.5) * n) / size - 0.5;
  const ix = Math.max(0, Math.min(n - 2, Math.floor(x)));
  const iy = Math.max(0, Math.min(n - 2, Math.floor(y)));
  const u = Math.min(1, Math.max(0, x - ix));
  const v = Math.min(1, Math.max(0, y - iy));
  const o = iy * n + ix;
  return (f[o]! * (1 - u) + f[o + 1]! * u) * (1 - v) + (f[o + n]! * (1 - u) + f[o + n + 1]! * u) * v;
}
