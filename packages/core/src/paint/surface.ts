import type { Vec3 } from '../math/types';
import type { MeshData } from '../mesh/types';
import { triangulateFaceCorners } from '../mesh/triangulate';

/*
 * The surface of a mesh as the pixels of its painting: for every texel that a face covers, where on the
 * object it lies and which way it faces. Brushes, masks and bakes work on this list, in space, and never
 * see the seams of the map.
 *
 * Only + − × ÷ and square roots are used, so that every program finds the same texels.
 */

export interface SurfaceAtlas {
  /** Side of the picture in texels. */
  size: number;
  /** Covered texels (row from the top × size + column), triangle by triangle. */
  texels: Int32Array;
  /** Their places (xyz, object space × scale: metres) and unit normals (× 127). */
  position: Float32Array;
  normal: Int8Array;
  /** The triangle of each. */
  tri: Int32Array;
  /** Where the texels of each triangle begin in the lists (one more than there are triangles). */
  start: Int32Array;
  /** Per triangle: its corners in space (9), in the map (6: u, v), its ball (middle and radius). */
  corners: Float32Array;
  uv: Float32Array;
  ball: Float32Array;
  /** The mesh's face, and vertices, of every triangle. */
  face: Int32Array;
  vertices: Int32Array;
  /** Texels beside the covered ones that take over a covered one's colour, nearest first, and from which. */
  bleedTo: Int32Array;
  bleedFrom: Int32Array;
  /** Side of a texel on the surface in metres (mean). */
  texel: number;
  /** Box of the surface. */
  min: Vec3;
  max: Vec3;
  scale: Vec3;
}

/** How far colours run over the edge of an island, in texels. */
export const BLEED = 6;

/** Per-corner UVs of all faces one after the other, as the painting keeps them. */
export function flatUVs(uvs: readonly (readonly number[])[]): Float32Array {
  let n = 0;
  for (const u of uvs) n += u.length;
  const out = new Float32Array(n);
  let o = 0;
  for (const u of uvs) {
    out.set(u, o);
    o += u.length;
  }
  return out;
}

/** Number of corners of a mesh. */
export function cornerCount(faces: readonly (readonly number[])[]): number {
  let n = 0;
  for (const f of faces) n += f.length;
  return n;
}

/** Unit normals per corner: smooth faces round their vertices, flat ones as they are. */
function cornerNormals(mesh: MeshData, scale: Vec3): Float32Array {
  const P = mesh.positions;
  const faceN = new Float64Array(mesh.faces.length * 3);
  const vertexN = new Float64Array(P.length);
  mesh.faces.forEach((loop, f) => {
    let x = 0;
    let y = 0;
    let z = 0;
    for (let i = 0; i < loop.length; i++) {
      const a = loop[i]! * 3;
      const b = loop[(i + 1) % loop.length]! * 3;
      const [ax, ay, az] = [P[a]! * scale[0], P[a + 1]! * scale[1], P[a + 2]! * scale[2]];
      const [bx, by, bz] = [P[b]! * scale[0], P[b + 1]! * scale[1], P[b + 2]! * scale[2]];
      x += (ay - by) * (az + bz);
      y += (az - bz) * (ax + bx);
      z += (ax - bx) * (ay + by);
    }
    // (a mirrored object turns its faces inside out: they face as they are seen)
    const turn = scale[0] * scale[1] * scale[2] < 0 ? -1 : 1;
    faceN[f * 3] = x * turn;
    faceN[f * 3 + 1] = y * turn;
    faceN[f * 3 + 2] = z * turn;
    if (mesh.faceSmooth[f])
      for (const v of loop) {
        vertexN[v * 3]! += x * turn;
        vertexN[v * 3 + 1]! += y * turn;
        vertexN[v * 3 + 2]! += z * turn;
      }
  });
  const out = new Float32Array(cornerCount(mesh.faces) * 3);
  let o = 0;
  mesh.faces.forEach((loop, f) => {
    for (const v of loop) {
      const from = mesh.faceSmooth[f] ? vertexN : faceN;
      const k = (mesh.faceSmooth[f] ? v : f) * 3;
      const l = Math.sqrt(from[k]! ** 2 + from[k + 1]! ** 2 + from[k + 2]! ** 2) || 1;
      out[o++] = from[k]! / l;
      out[o++] = from[k + 1]! / l;
      out[o++] = from[k + 2]! / l;
    }
  });
  return out;
}

/** Lays the surface out in the texels of a picture of `size`² by per-corner UVs (`flatUVs`). */
export function surfaceAtlas(
  mesh: MeshData,
  uvs: Float32Array,
  size: number,
  scale: Vec3 = [1, 1, 1],
): SurfaceAtlas {
  const P = mesh.positions;
  const N = cornerNormals(mesh, scale);
  const taken = new Uint8Array(size * size);
  const corners: number[] = [];
  const uv: number[] = [];
  const ball: number[] = [];
  const face: number[] = [];
  const vertices: number[] = [];
  const start: number[] = [0];
  let room = Math.max(1024, size * size);
  let texels = new Int32Array(room);
  let position = new Float32Array(room * 3);
  let normal = new Int8Array(room * 3);
  let tri = new Int32Array(room);
  let count = 0;
  let area = 0;
  let flat = 0;
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  let first = 0;
  mesh.faces.forEach((loop, f) => {
    const c = loop.length >= 3 ? triangulateFaceCorners(mesh, f) : [];
    for (let t = 0; t < c.length; t += 3) {
      const id = face.length;
      face.push(f);
      const p: number[] = [];
      const w: number[] = [];
      const n: number[] = [];
      for (let k = 0; k < 3; k++) {
        const corner = c[t + k]!;
        const v = loop[corner]!;
        vertices.push(v);
        for (let d = 0; d < 3; d++) {
          const x = P[v * 3 + d]! * scale[d]!;
          p.push(x);
          n.push(N[(first + corner) * 3 + d]!);
          if (x < min[d]!) min[d] = x;
          if (x > max[d]!) max[d] = x;
        }
        w.push(uvs[(first + corner) * 2]!, uvs[(first + corner) * 2 + 1]!);
      }
      corners.push(...p);
      uv.push(...w);
      const mid = [0, 1, 2].map((d) => (p[d]! + p[d + 3]! + p[d + 6]!) / 3);
      let far = 0;
      for (let k = 0; k < 9; k += 3)
        far = Math.max(far, (p[k]! - mid[0]!) ** 2 + (p[k + 1]! - mid[1]!) ** 2 + (p[k + 2]! - mid[2]!) ** 2);
      ball.push(mid[0]!, mid[1]!, mid[2]!, Math.sqrt(far));
      const ex = p[3]! - p[0]!;
      const ey = p[4]! - p[1]!;
      const ez = p[5]! - p[2]!;
      const gx = p[6]! - p[0]!;
      const gy = p[7]! - p[1]!;
      const gz = p[8]! - p[2]!;
      area += Math.sqrt((ey * gz - ez * gy) ** 2 + (ez * gx - ex * gz) ** 2 + (ex * gy - ey * gx) ** 2) / 2;
      // in texels, rows from the top
      const x0 = w[0]! * size;
      const y0 = (1 - w[1]!) * size;
      const x1 = w[2]! * size;
      const y1 = (1 - w[3]!) * size;
      const x2 = w[4]! * size;
      const y2 = (1 - w[5]!) * size;
      const det = (x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0);
      if (det !== 0 && Number.isFinite(det)) {
        flat += Math.abs(det) / 2;
        const ya = Math.max(0, Math.ceil(Math.min(y0, y1, y2) - 0.5));
        const yb = Math.min(size - 1, Math.floor(Math.max(y0, y1, y2) - 0.5));
        const xa = Math.max(0, Math.ceil(Math.min(x0, x1, x2) - 0.5));
        const xb = Math.min(size - 1, Math.floor(Math.max(x0, x1, x2) - 0.5));
        for (let y = ya; y <= yb; y++)
          for (let x = xa; x <= xb; x++) {
            const at = y * size + x;
            if (taken[at]) continue;
            const px = x + 0.5 - x0;
            const py = y + 0.5 - y0;
            const b = (px * (y2 - y0) - (x2 - x0) * py) / det;
            const d = ((x1 - x0) * py - px * (y1 - y0)) / det;
            const a = 1 - b - d;
            if (a < -1e-9 || b < -1e-9 || d < -1e-9) continue;
            taken[at] = 1;
            if (count === room) {
              room *= 2;
              const grow = <T extends Int32Array | Float32Array | Int8Array>(from: T, to: T): T => {
                to.set(from);
                return to;
              };
              texels = grow(texels, new Int32Array(room));
              position = grow(position, new Float32Array(room * 3));
              normal = grow(normal, new Int8Array(room * 3));
              tri = grow(tri, new Int32Array(room));
            }
            texels[count] = at;
            tri[count] = id;
            let nx = a * n[0]! + b * n[3]! + d * n[6]!;
            let ny = a * n[1]! + b * n[4]! + d * n[7]!;
            let nz = a * n[2]! + b * n[5]! + d * n[8]!;
            const l = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
            nx /= l;
            ny /= l;
            nz /= l;
            for (let k = 0; k < 3; k++) position[count * 3 + k] = a * p[k]! + b * p[k + 3]! + d * p[k + 6]!;
            normal[count * 3] = Math.round(nx * 127);
            normal[count * 3 + 1] = Math.round(ny * 127);
            normal[count * 3 + 2] = Math.round(nz * 127);
            count++;
          }
      }
      start.push(count);
    }
    first += loop.length;
  });
  const list = texels.slice(0, count);
  return {
    size,
    texels: list,
    position: position.slice(0, count * 3),
    normal: normal.slice(0, count * 3),
    tri: tri.slice(0, count),
    start: Int32Array.from(start),
    corners: Float32Array.from(corners),
    uv: Float32Array.from(uv),
    ball: Float32Array.from(ball),
    face: Int32Array.from(face),
    vertices: Int32Array.from(vertices),
    ...bleedOf(list, taken, size),
    texel: flat > 0 ? Math.sqrt(area / flat) : 1,
    min,
    max,
    scale,
  };
}

/** The texels around the covered ones, ring by ring, each with the covered one it copies. */
function bleedOf(
  covered: Int32Array,
  taken: Uint8Array,
  size: number,
): { bleedTo: Int32Array; bleedFrom: Int32Array } {
  const source = new Int32Array(size * size).fill(-1);
  for (const t of covered) source[t] = t;
  const to: number[] = [];
  const from: number[] = [];
  let ring: number[] = Array.from(covered);
  for (let step = 0; step < BLEED && ring.length; step++) {
    const next: number[] = [];
    for (const t of ring) {
      const x = t % size;
      const y = (t - x) / size;
      for (let k = 0; k < 4; k++) {
        const nx = x + (k === 0 ? 1 : k === 1 ? -1 : 0);
        const ny = y + (k === 2 ? 1 : k === 3 ? -1 : 0);
        if (nx < 0 || ny < 0 || nx >= size || ny >= size) continue;
        const at = ny * size + nx;
        if (taken[at]) continue;
        taken[at] = 1;
        source[at] = source[t]!;
        to.push(at);
        from.push(source[t]!);
        next.push(at);
      }
    }
    ring = next;
  }
  return { bleedTo: Int32Array.from(to), bleedFrom: Int32Array.from(from) };
}

/** The place on the surface nearest to a point (atlas space): which triangle, where, its normal. */
export function nearestOnSurface(
  atlas: Pick<SurfaceAtlas, 'corners' | 'ball' | 'face'>,
  p: readonly number[],
  facing?: readonly number[],
): { tri: number; point: Vec3; weights: Vec3; normal: Vec3; distance: number } | null {
  const { corners: C, ball } = atlas;
  let best: { tri: number; point: Vec3; weights: Vec3; normal: Vec3; distance: number } | null = null;
  let least = Infinity;
  for (let t = 0; t < atlas.face.length; t++) {
    const dx = p[0]! - ball[t * 4]!;
    const dy = p[1]! - ball[t * 4 + 1]!;
    const dz = p[2]! - ball[t * 4 + 2]!;
    const reach = Math.sqrt(least) + ball[t * 4 + 3]!;
    if (dx * dx + dy * dy + dz * dz > reach * reach) continue;
    const o = t * 9;
    const w = nearestWeights(C, o, p);
    const q: Vec3 = [0, 0, 0];
    for (let d = 0; d < 3; d++) q[d] = w[0] * C[o + d]! + w[1] * C[o + 3 + d]! + w[2] * C[o + 6 + d]!;
    const far = (q[0] - p[0]!) ** 2 + (q[1] - p[1]!) ** 2 + (q[2] - p[2]!) ** 2;
    if (far >= least) continue;
    const n = triangleNormal(C, o);
    if (facing && n[0] * facing[0]! + n[1] * facing[1]! + n[2] * facing[2]! < 0) continue;
    least = far;
    best = { tri: t, point: q, weights: w, normal: n, distance: Math.sqrt(far) };
  }
  return best;
}

function triangleNormal(C: Float32Array, o: number): Vec3 {
  const ex = C[o + 3]! - C[o]!;
  const ey = C[o + 4]! - C[o + 1]!;
  const ez = C[o + 5]! - C[o + 2]!;
  const gx = C[o + 6]! - C[o]!;
  const gy = C[o + 7]! - C[o + 1]!;
  const gz = C[o + 8]! - C[o + 2]!;
  const x = ey * gz - ez * gy;
  const y = ez * gx - ex * gz;
  const z = ex * gy - ey * gx;
  const l = Math.sqrt(x * x + y * y + z * z) || 1;
  return [x / l, y / l, z / l];
}

/** Weights of a triangle's corners at its point nearest to p. */
function nearestWeights(C: Float32Array, o: number, p: readonly number[]): Vec3 {
  const at = (k: number, d: number) => C[o + k * 3 + d]!;
  const dot = (a: number[], b: number[]) => a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;
  const ab = [0, 1, 2].map((d) => at(1, d) - at(0, d));
  const ac = [0, 1, 2].map((d) => at(2, d) - at(0, d));
  const ap = [0, 1, 2].map((d) => p[d]! - at(0, d));
  const d1 = dot(ab, ap);
  const d2 = dot(ac, ap);
  if (d1 <= 0 && d2 <= 0) return [1, 0, 0];
  const bp = [0, 1, 2].map((d) => p[d]! - at(1, d));
  const d3 = dot(ab, bp);
  const d4 = dot(ac, bp);
  if (d3 >= 0 && d4 <= d3) return [0, 1, 0];
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const v = d1 / (d1 - d3 || 1);
    return [1 - v, v, 0];
  }
  const cp = [0, 1, 2].map((d) => p[d]! - at(2, d));
  const d5 = dot(ab, cp);
  const d6 = dot(ac, cp);
  if (d6 >= 0 && d5 <= d6) return [0, 0, 1];
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const w = d2 / (d2 - d6 || 1);
    return [1 - w, 0, w];
  }
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const w = (d4 - d3) / (d4 - d3 + (d5 - d6) || 1);
    return [0, 1 - w, w];
  }
  const s = va + vb + vc || 1;
  return [va / s, vb / s, vc / s];
}
