import type { Mat4, Vec3 } from '../math/types';
import type { MeshData } from '../mesh/types';
import type { SceneIntersector } from '../render/pathtrace/intersect';
import { raysOn } from './bake';

/** Where a ray meets a mesh. */
export interface SurfaceHit {
  /** Face of the mesh, by index. */
  face: number;
  /** In the space the matrix leads to. */
  point: Vec3;
  /** Of the triangle hit, on the side the ray came from. */
  normal: Vec3;
  /** In lengths of the ray's direction. */
  distance: number;
}

/**
 * Rays against one mesh, as a brush needs them: many in a row, fast, with the face that was hit. For as long
 * as the mesh and its place stay the same.
 */
export class SurfaceRays {
  private readonly rays: SceneIntersector;
  /** Faces round every vertex: those of vertex v are `faces[start[v]] … faces[start[v + 1] − 1]`. */
  private readonly start: Int32Array;
  private readonly faces: Int32Array;

  constructor(
    readonly mesh: MeshData,
    readonly matrix: Mat4,
  ) {
    this.rays = raysOn([{ mesh, matrix }]);
    const n = mesh.positions.length / 3;
    this.start = new Int32Array(n + 1);
    for (const f of mesh.faces) for (const v of f) this.start[v + 1]!++;
    for (let v = 0; v < n; v++) this.start[v + 1]! += this.start[v]!;
    this.faces = new Int32Array(this.start[n]!);
    const next = this.start.slice();
    mesh.faces.forEach((f, i) => {
      for (const v of f) this.faces[next[v]!++] = i;
    });
  }

  hit(origin: Readonly<Vec3>, direction: Readonly<Vec3>): SurfaceHit | null {
    const { rays } = this;
    const [x, y, z] = direction;
    if (!rays.intersect(origin[0], origin[1], origin[2], x, y, z, Infinity)) return null;
    const g = rays.geometries[0]!;
    const c = [0, 1, 2].map((k) => g.vertexSource[g.vidx[rays.tri * 3 + k]!]!);
    let face = -1;
    for (let i = this.start[c[0]!]!; i < this.start[c[0]! + 1]!; i++) {
      const f = this.mesh.faces[this.faces[i]!]!;
      if (!f.includes(c[1]!) || !f.includes(c[2]!)) continue;
      face = this.faces[i]!;
      break;
    }
    if (face < 0) return null;
    const V = g.verts;
    const o = rays.tri * 9;
    const e = [V[o + 3]! - V[o]!, V[o + 4]! - V[o + 1]!, V[o + 5]! - V[o + 2]!];
    const h = [V[o + 6]! - V[o]!, V[o + 7]! - V[o + 1]!, V[o + 8]! - V[o + 2]!];
    const n = [e[1]! * h[2]! - e[2]! * h[1]!, e[2]! * h[0]! - e[0]! * h[2]!, e[0]! * h[1]! - e[1]! * h[0]!];
    const away = n[0]! * x + n[1]! * y + n[2]! * z > 0 ? -1 : 1;
    const l = (Math.sqrt(n[0]! ** 2 + n[1]! ** 2 + n[2]! ** 2) || 1) * away;
    const t = rays.t;
    return {
      face,
      point: [origin[0] + x * t, origin[1] + y * t, origin[2] + z * t],
      normal: [n[0]! / l, n[1]! / l, n[2]! / l],
      distance: t,
    };
  }
}
