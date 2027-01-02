import { triangulateMesh } from '../../mesh/triangulate';
import type { MeshData } from '../../mesh/types';
import type { Mat4 } from '../../math/types';
import { closestPointOnTriangle } from '../../modifiers/bvh';

/*
 * Moving meshes that cloth, ropes and soft things lie against. Their triangles stay the same from frame to
 * frame while their points move: a tree over them is made once and its boxes follow the points.
 */

const LEAF = 4;
/** Sharp corners a collider knows, at most; a mesh with more is round enough where it matters. */
const MOST_SPIKES = 64;

export class MeshCollider {
  readonly tris: Int32Array;
  /** Its points at the frame before, at the frame that is worked out, and between the two. */
  from: Float64Array;
  to: Float64Array;
  readonly now: Float64Array;
  private readonly normals: Float64Array;
  private readonly order: Int32Array;
  /** Nodes: first triangle and count of a leaf, or its children (count 0); boxes of six numbers. */
  private readonly first: number[] = [];
  private readonly count: number[] = [];
  private readonly left: number[] = [];
  private readonly right: number[] = [];
  private readonly boxes: Float64Array;
  /** Its sharp corners, as at a box: for each the points that lie there. */
  readonly spikes: readonly (readonly number[])[];
  /** The box of the whole. */
  readonly box = new Float64Array(6);

  /** `parts`: meshes that act as one, each with its place. `sharp`: whether its sharp corners are to be known. */
  constructor(parts: readonly { mesh: MeshData; matrix: Mat4 }[], sharp = true) {
    const tris: number[] = [];
    let base = 0;
    for (const p of parts) {
      for (const i of triangulateMesh(p.mesh).indices) tris.push(base + i);
      base += p.mesh.positions.length / 3;
    }
    this.tris = Int32Array.from(tris);
    this.from = placed(parts);
    this.to = this.from;
    this.now = this.from.slice();
    this.normals = new Float64Array(this.now.length);
    const n = this.tris.length / 3;
    this.order = Int32Array.from({ length: n }, (_, i) => i);
    this.build(0, n);
    this.boxes = new Float64Array(this.first.length * 6);
    this.refit();
    this.spikes = sharp ? this.corners() : [];
  }

  /** Points where all faces lean far away from the way out: a cloth between its own points lets them through. */
  private corners(): number[][] {
    const { now, tris } = this;
    const at = new Map<string, { points: Set<number>; faces: number[][] }>();
    for (let t = 0; t < tris.length; t += 3) {
      const [a, b, c] = [tris[t] * 3, tris[t + 1] * 3, tris[t + 2] * 3];
      const u = [0, 1, 2].map((k) => now[b + k] - now[a + k]);
      const v = [0, 1, 2].map((k) => now[c + k] - now[a + k]);
      const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
      const l = Math.hypot(...n);
      if (l < 1e-12) continue;
      for (const i of [a, b, c]) {
        const key = [0, 1, 2].map((k) => Math.round(now[i + k] * 1e4)).join();
        let e = at.get(key);
        if (!e) at.set(key, (e = { points: new Set(), faces: [] }));
        e.points.add(i / 3);
        e.faces.push(n.map((x) => x / l));
      }
    }
    const out: number[][] = [];
    for (const { points, faces } of at.values()) {
      // the faces' directions, each once
      const own = faces.filter((f, i) => !faces.slice(0, i).some((g) => dot(f, g) > 0.99));
      if (own.length < 3) continue;
      const sum = [0, 1, 2].map((k) => own.reduce((q, f) => q + f[k], 0));
      const l = Math.hypot(...sum) || 1;
      if (own.every((f) => dot(f, sum) / l < 0.75)) out.push([...points]);
      if (out.length > MOST_SPIKES) return [];
    }
    return out;
  }

  /** Where a sharp corner is and which way it points (unit), into `out`. */
  spike(k: number, out: Float64Array): void {
    const { now, normals } = this;
    out.fill(0);
    for (const i of this.spikes[k]) for (let a = 0; a < 3; a++) out[3 + a] += normals[i * 3 + a];
    const l = Math.hypot(out[3], out[4], out[5]) || 1;
    for (let a = 0; a < 3; a++) {
      out[a] = now[this.spikes[k][0] * 3 + a];
      out[3 + a] /= l;
    }
  }

  /** The number of points these parts have together; another number means another collider. */
  fits(parts: readonly { mesh: MeshData; matrix: Mat4 }[]): boolean {
    return parts.reduce((n, p) => n + p.mesh.positions.length, 0) === this.now.length;
  }

  private build(s: number, e: number): number {
    const node = this.first.length;
    this.first.push(s);
    this.count.push(e - s);
    this.left.push(-1);
    this.right.push(-1);
    if (e - s <= LEAF) return node;
    const { now, tris, order } = this;
    const lo = [Infinity, Infinity, Infinity];
    const hi = [-Infinity, -Infinity, -Infinity];
    const mid = (t: number, a: number) =>
      now[tris[t * 3] * 3 + a] + now[tris[t * 3 + 1] * 3 + a] + now[tris[t * 3 + 2] * 3 + a];
    for (let i = s; i < e; i++)
      for (let a = 0; a < 3; a++) {
        const c = mid(order[i], a);
        lo[a] = Math.min(lo[a], c);
        hi[a] = Math.max(hi[a], c);
      }
    const size = [0, 1, 2].map((a) => hi[a] - lo[a]);
    const axis = size[0] >= size[1] && size[0] >= size[2] ? 0 : size[1] >= size[2] ? 1 : 2;
    const part = Array.from(order.subarray(s, e)).sort((a, b) => mid(a, axis) - mid(b, axis) || a - b);
    order.set(part, s);
    const m = (s + e) >> 1;
    this.count[node] = 0;
    const l = this.build(s, m);
    const r = this.build(m, e);
    this.left[node] = l;
    this.right[node] = r;
    return node;
  }

  /** The next frame's points. */
  move(parts: readonly { mesh: MeshData; matrix: Mat4 }[]): void {
    this.from = this.to;
    this.to = placed(parts);
  }

  /** Stands still where it is. */
  hold(): void {
    this.from = this.to;
  }

  /** Puts the points a share `t` of the way between the two frames. */
  at(t: number): void {
    const { from, to, now } = this;
    if (from === to) {
      if (this.stands === to) return;
      this.stands = to;
      now.set(to);
    } else {
      this.stands = null;
      for (let i = 0; i < now.length; i++) now[i] = from[i] + (to[i] - from[i]) * t;
    }
    this.refit();
  }
  private stands: Float64Array | null = null;

  private refit(): void {
    const { now, tris, order, boxes, normals, first, count, left, right } = this;
    normals.fill(0);
    for (let t = 0; t < tris.length; t += 3) {
      const [a, b, c] = [tris[t] * 3, tris[t + 1] * 3, tris[t + 2] * 3];
      const ux = now[b] - now[a];
      const uy = now[b + 1] - now[a + 1];
      const uz = now[b + 2] - now[a + 2];
      const vx = now[c] - now[a];
      const vy = now[c + 1] - now[a + 1];
      const vz = now[c + 2] - now[a + 2];
      const nx = uy * vz - uz * vy;
      const ny = uz * vx - ux * vz;
      const nz = ux * vy - uy * vx;
      for (const i of [a, b, c]) {
        normals[i] += nx;
        normals[i + 1] += ny;
        normals[i + 2] += nz;
      }
    }
    for (let i = 0; i < normals.length; i += 3) {
      const l = Math.sqrt(normals[i] ** 2 + normals[i + 1] ** 2 + normals[i + 2] ** 2) || 1;
      normals[i] /= l;
      normals[i + 1] /= l;
      normals[i + 2] /= l;
    }
    // children come after their parents
    for (let node = first.length - 1; node >= 0; node--) {
      const o = node * 6;
      for (let a = 0; a < 3; a++) {
        boxes[o + a] = Infinity;
        boxes[o + 3 + a] = -Infinity;
      }
      if (left[node] < 0) {
        for (let i = first[node]; i < first[node] + count[node]; i++)
          for (let k = 0; k < 3; k++) {
            const v = tris[order[i] * 3 + k] * 3;
            for (let a = 0; a < 3; a++) {
              if (now[v + a] < boxes[o + a]) boxes[o + a] = now[v + a];
              if (now[v + a] > boxes[o + 3 + a]) boxes[o + 3 + a] = now[v + a];
            }
          }
      } else
        for (const child of [left[node] * 6, right[node] * 6])
          for (let a = 0; a < 3; a++) {
            boxes[o + a] = Math.min(boxes[o + a], boxes[child + a]);
            boxes[o + 3 + a] = Math.max(boxes[o + 3 + a], boxes[child + 3 + a]);
          }
    }
    for (let a = 0; a < 6; a++) this.box[a] = boxes[a];
  }

  private away2(node: number, x: number, y: number, z: number): number {
    const b = this.boxes;
    const o = node * 6;
    const dx = x < b[o] ? b[o] - x : x > b[o + 3] ? x - b[o + 3] : 0;
    const dy = y < b[o + 1] ? b[o + 1] - y : y > b[o + 4] ? y - b[o + 4] : 0;
    const dz = z < b[o + 2] ? b[o + 2] - z : z > b[o + 5] ? z - b[o + 5] : 0;
    return dx * dx + dy * dy + dz * dz;
  }

  private readonly stack: number[] = [];
  private readonly q = [0, 0, 0];

  /**
   * The nearest point of its surface within `most` metres: the triangle's number, or −1. `hit` gets the point,
   * its weights on the triangle's corners and the smoothed normal there.
   */
  closest(x: number, y: number, z: number, most: number, hit: Float64Array): number {
    let best = most * most;
    let found = -1;
    const { now, tris, order, first, count, left, right, stack, q } = this;
    if (!first.length || this.away2(0, x, y, z) >= best) return -1;
    stack.length = 0;
    stack.push(0);
    while (stack.length) {
      const node = stack.pop()!;
      if (this.away2(node, x, y, z) >= best) continue;
      if (left[node] >= 0) {
        const [l, r] = [left[node], right[node]];
        const near = this.away2(l, x, y, z) <= this.away2(r, x, y, z);
        stack.push(near ? r : l, near ? l : r);
        continue;
      }
      for (let i = first[node]; i < first[node] + count[node]; i++) {
        const t = order[i];
        const [a, b, c] = [tris[t * 3] * 3, tris[t * 3 + 1] * 3, tris[t * 3 + 2] * 3];
        closestPointOnTriangle(
          x,
          y,
          z,
          now[a],
          now[a + 1],
          now[a + 2],
          now[b],
          now[b + 1],
          now[b + 2],
          now[c],
          now[c + 1],
          now[c + 2],
          q,
        );
        const d = (q[0] - x) ** 2 + (q[1] - y) ** 2 + (q[2] - z) ** 2;
        if (d < best) {
          best = d;
          found = t;
          hit[0] = q[0];
          hit[1] = q[1];
          hit[2] = q[2];
        }
      }
    }
    if (found >= 0) this.weigh(found, hit);
    return found;
  }

  /** How far (dx, dy, dz) leads away from the plane of triangle `t`. */
  facing(t: number, dx: number, dy: number, dz: number): number {
    const { now, tris } = this;
    const [a, b, c] = [tris[t * 3] * 3, tris[t * 3 + 1] * 3, tris[t * 3 + 2] * 3];
    const [ux, uy, uz] = [now[b] - now[a], now[b + 1] - now[a + 1], now[b + 2] - now[a + 2]];
    const [vx, vy, vz] = [now[c] - now[a], now[c + 1] - now[a + 1], now[c + 2] - now[a + 2]];
    const [nx, ny, nz] = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
    return (dx * nx + dy * ny + dz * nz) / (Math.hypot(nx, ny, nz) || 1);
  }

  private weigh(t: number, hit: Float64Array): void {
    const { now, tris, normals } = this;
    const [a, b, c] = [tris[t * 3] * 3, tris[t * 3 + 1] * 3, tris[t * 3 + 2] * 3];
    const e = (i: number, j: number) =>
      (now[i] - now[a]) * (now[j] - now[a]) +
      (now[i + 1] - now[a + 1]) * (now[j + 1] - now[a + 1]) +
      (now[i + 2] - now[a + 2]) * (now[j + 2] - now[a + 2]);
    const p = (j: number) =>
      (hit[0] - now[a]) * (now[j] - now[a]) +
      (hit[1] - now[a + 1]) * (now[j + 1] - now[a + 1]) +
      (hit[2] - now[a + 2]) * (now[j + 2] - now[a + 2]);
    const [bb, bc, cc, pb, pc] = [e(b, b), e(b, c), e(c, c), p(b), p(c)];
    const det = bb * cc - bc * bc;
    const v = det > 1e-18 ? Math.min(1, Math.max(0, (cc * pb - bc * pc) / det)) : 0;
    const w = det > 1e-18 ? Math.min(1 - v, Math.max(0, (bb * pc - bc * pb) / det)) : 0;
    const u = 1 - v - w;
    hit[3] = u;
    hit[4] = v;
    hit[5] = w;
    for (let k = 0; k < 3; k++) hit[6 + k] = u * normals[a + k] + v * normals[b + k] + w * normals[c + k];
    const l = Math.hypot(hit[6], hit[7], hit[8]);
    if (l > 1e-9) for (let k = 6; k < 9; k++) hit[k] /= l;
  }
}

const dot = (a: readonly number[], b: readonly number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** The points of parts in the world. */
export function placed(parts: readonly { mesh: MeshData; matrix: Mat4 }[]): Float64Array {
  const out = new Float64Array(parts.reduce((n, p) => n + p.mesh.positions.length, 0));
  let at = 0;
  for (const { mesh, matrix: m } of parts) {
    const p = mesh.positions;
    for (let i = 0; i < p.length; i += 3, at += 3) {
      const [x, y, z] = [p[i], p[i + 1], p[i + 2]];
      out[at] = m[0] * x + m[4] * y + m[8] * z + m[12];
      out[at + 1] = m[1] * x + m[5] * y + m[9] * z + m[13];
      out[at + 2] = m[2] * x + m[6] * y + m[10] * z + m[14];
    }
  }
  return out;
}
