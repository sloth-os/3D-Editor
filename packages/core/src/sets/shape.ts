import type { Mat4, Vec2, Vec3 } from '../math/types';
import { compose4 } from '../math/mat4';
import { transformPoint3 } from '../math/vec3';
import type { MeshData } from '../mesh/types';
import {
  MeshBuilder,
  addBoxBetween,
  addLathe,
  addPrism,
  addRingSurface,
  markSharpEdges,
  smoothstep,
  type LatheOpts,
  type SurfaceOpts,
} from '../generate/builder';

/*
 * What the props of sets are shaped with: the generators' mesh builder with a colour per vertex. The
 * colours are shades between 0 and 1 that multiply the material's colour (dark in folds and near the
 * ground, light at tips and edges), so a prop keeps its modelling when its material is given another
 * colour. All shapes stand on z = 0 with their front towards −Y, in metres.
 */

export class Shape extends MeshBuilder {
  /** RGBA per vertex. */
  readonly shades: number[] = [];
  private shade: Vec3 = [1, 1, 1];
  private opacity = 1;
  private bent: Vec3 = [0, 0, 0];
  /** Shading normals per vertex; 0, 0, 0 where the faces give them. */
  private readonly normals: number[] = [];
  /** Cards of leaves: the mesh keeps its texture coordinates and the normals it was given. */
  cards = false;

  /** The shade of the vertices added from now on. */
  tint(r: number, g = r, b = r): this {
    this.shade = [r, g, b];
    return this;
  }

  /** How opaque the vertices added from now on are, for materials one sees through (a beam that fades). */
  fade(opacity: number): this {
    this.opacity = opacity;
    return this;
  }

  /** The shading normal of the vertices added from now on (unit length); none: what the faces give. */
  lean(n: Readonly<Vec3> | null): this {
    this.bent = n ? [n[0], n[1], n[2]] : [0, 0, 0];
    return this;
  }

  override vert(p: Readonly<Vec3>): number {
    const i = super.vert(p);
    this.normals.push(this.bent[0], this.bent[1], this.bent[2]);
    this.shades.push(this.shade[0], this.shade[1], this.shade[2], this.opacity);
    return i;
  }

  /** Multiplies the shades of the vertices added since `start` by what `f` gives for each. */
  paint(start: number, f: (p: Vec3, i: number) => number | Readonly<Vec3>): this {
    for (let i = start; i < this.vertexCount; i++) {
      const s = f(this.position(i), i);
      for (let k = 0; k < 3; k++) this.shades[i * 4 + k] *= typeof s === 'number' ? s : s[k];
    }
    return this;
  }

  /** Darkens what was added since `start` towards the ground: `low` at z0, 1 from z1 up. */
  ground(start: number, low: number, z0: number, z1: number): this {
    return this.paint(start, (p) => low + (1 - low) * smoothstep(z0, z1, p[2]));
  }

  /** Moves the vertices added since `start` by the matrix. */
  move(start: number, m: Mat4): this {
    const P = this.positions;
    for (let i = start * 3; i < P.length; i += 3) {
      const q = transformPoint3(m, [P[i], P[i + 1], P[i + 2]]);
      P[i] = q[0];
      P[i + 1] = q[1];
      P[i + 2] = q[2];
    }
    const N = this.normals;
    if (this.cards)
      for (let i = start * 3; i < N.length; i += 3) {
        const [x, y, z] = [N[i], N[i + 1], N[i + 2]];
        if (!(x || y || z)) continue;
        const q = [0, 1, 2].map((k) => m[k] * x + m[k + 4] * y + m[k + 8] * z);
        const l = Math.hypot(...q) || 1;
        for (let k = 0; k < 3; k++) N[i + k] = q[k] / l;
      }
    return this;
  }

  /** Turns about Z and moves the vertices added since `start`. */
  place(start: number, at: Readonly<Vec3>, yaw = 0, size: number | Vec3 = 1): this {
    return this.move(
      start,
      compose4([at[0], at[1], at[2]], [0, 0, yaw], typeof size === 'number' ? [size, size, size] : size),
    );
  }

  /** The mesh: smooth faces keep creases sharper than `crease` radians; `uv` keeps texture coordinates. */
  finish(opts: { crease?: number; uv?: boolean } = {}): MeshData {
    const mesh = this.build();
    if (!opts.uv && !this.cards) mesh.uvs = null;
    if (this.cards) mesh.normals = this.normals.slice();
    mesh.colors = this.shades.map((v) => (v < 0 ? 0 : v > 1 ? 1 : v));
    if (opts.crease !== undefined && mesh.faceSmooth.some((s) => s)) markSharpEdges(mesh, opts.crease);
    return mesh;
  }
}

/** A box with chamfered edges (one facet of width `c` along every edge), as worked wood and stone have. */
export function addBevelBox(
  b: MeshBuilder,
  min: Readonly<Vec3>,
  max: Readonly<Vec3>,
  c: number,
  opts: SurfaceOpts = {},
): void {
  const half = Math.min(max[0] - min[0], max[1] - min[1], max[2] - min[2]) / 2;
  const e = Math.max(1e-4, Math.min(c, half * 0.98));
  const ring = (inset: number, z: number): Vec3[] => {
    const [x0, x1, y0, y1] = [min[0] + inset, max[0] - inset, min[1] + inset, max[1] - inset];
    const k = e - inset;
    // an octagon: the vertical edges are cut by the same chamfer
    return [
      [x0 + k, y0, z],
      [x1 - k, y0, z],
      [x1, y0 + k, z],
      [x1, y1 - k, z],
      [x1 - k, y1, z],
      [x0 + k, y1, z],
      [x0, y1 - k, z],
      [x0, y0 + k, z],
    ];
  };
  addRingSurface(
    b,
    [ring(e * 0.999, min[2]), ring(0, min[2] + e), ring(0, max[2] - e), ring(e * 0.999, max[2])],
    {
      ...opts,
      capStart: true,
      capEnd: true,
    },
  );
}

/** A chamfered beam from p0 to p1 with a `width` × `height` section. */
export function addBeam(
  b: MeshBuilder,
  p0: Readonly<Vec3>,
  p1: Readonly<Vec3>,
  width: number,
  height: number,
  opts: SurfaceOpts & { up?: Vec3 } = {},
): void {
  addBoxBetween(b, p0, p1, width, height, opts.up ?? [0, 0, 1], { mat: opts.mat, smooth: opts.smooth });
}

/** Closed cylinder or cone frustum along Z at (x, y), with a small chamfer at both rims. */
export function addDrum(
  b: MeshBuilder,
  at: Readonly<Vec3>,
  r0: number,
  r1: number,
  height: number,
  segments: number,
  opts: SurfaceOpts & { chamfer?: number; angle0?: number } = {},
): void {
  const c = Math.min(opts.chamfer ?? 0, height * 0.45, Math.min(r0, r1) * 0.45);
  const prof: Vec2[] =
    c > 0
      ? [
          [0, 0],
          [r0 - c, 0],
          [r0, c],
          [r1, height - c],
          [r1 - c, height],
          [0, height],
        ]
      : [
          [0, 0],
          [r0, 0],
          [r1, height],
          [0, height],
        ];
  const start = b.vertexCount;
  addLathe(b, prof, segments, { smooth: true, ...opts });
  offset(b, start, at);
}

/** Sides of a round thing: enough that its outline looks round when the camera comes close to it. */
export const roundSides = (radius: number): number =>
  Math.min(36, Math.max(8, Math.ceil(Math.PI / Math.acos(1 - 0.0005 / Math.max(radius, 0.002)))));

/** A profile with its gentle bends rounded: a belly is no polygon, and an edge stays an edge. */
export function softBends(profile: readonly Vec2[]): Vec2[] {
  const out: Vec2[] = [];
  profile.forEach((p, i) => {
    const [a, c] = [profile[i - 1], profile[i + 1]];
    const before = a ? Math.hypot(p[0] - a[0], p[1] - a[1]) : 0;
    const after = c ? Math.hypot(c[0] - p[0], c[1] - p[1]) : 0;
    const short = Math.min(before, after);
    const turn =
      short > 0
        ? Math.acos(
            Math.max(
              -1,
              Math.min(1, ((p[0] - a[0]) * (c[0] - p[0]) + (p[1] - a[1]) * (c[1] - p[1])) / (before * after)),
            ),
          )
        : 0;
    if (short < 0.004 || turn < 0.15 || turn > 0.95) {
      out.push([p[0], p[1]]);
      return;
    }
    const cut = 0.4 * short;
    const from: Vec2 = [p[0] - ((p[0] - a[0]) / before) * cut, p[1] - ((p[1] - a[1]) / before) * cut];
    const to: Vec2 = [p[0] + ((c[0] - p[0]) / after) * cut, p[1] + ((c[1] - p[1]) / after) * cut];
    out.push(from, [(from[0] + 2 * p[0] + to[0]) / 4, (from[1] + 2 * p[1] + to[1]) / 4], to);
  });
  return out;
}

/** A turned thing around the local Z axis: as round as it has to be, its gentle bends rounded. */
export function addTurned(b: MeshBuilder, profile: readonly Vec2[], opts: LatheOpts = {}): void {
  addLathe(b, softBends(profile), roundSides(Math.max(...profile.map((p) => p[0]))), {
    smooth: true,
    ...opts,
  });
}

/** Moves the vertices added since `start` by `d`. */
export function offset(b: MeshBuilder, start: number, d: Readonly<Vec3>): void {
  const P = b.positions;
  for (let i = start * 3; i < P.length; i += 3) {
    P[i] += d[0];
    P[i + 1] += d[1];
    P[i + 2] += d[2];
  }
}

/** Extrudes an outline drawn in the XZ plane (x to the right, y up) from y0 to y1. */
export function addPanel(
  b: MeshBuilder,
  outline: readonly Vec2[],
  y0: number,
  y1: number,
  opts: SurfaceOpts & { capMat?: number; edgeMat?: (i: number) => number } = {},
): void {
  // the prism's Z becomes −Y: its top cap (z1) faces the front
  const m: Mat4 = [1, 0, 0, 0, 0, 0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1];
  addPrism(b, outline, -Math.max(y0, y1), -Math.min(y0, y1), { ...opts, matrix: m });
}

/** Points of an arc from a0 to a1 (radians) about (cx, cy). */
export function arc(cx: number, cy: number, r: number, a0: number, a1: number, n: number, ry = r): Vec2[] {
  const out: Vec2[] = [];
  for (let i = 0; i <= n; i++) {
    const a = a0 + ((a1 - a0) * i) / n;
    out.push([cx + r * Math.cos(a), cy + ry * Math.sin(a)]);
  }
  return out;
}

/** Triangles of a mesh. */
export function trianglesOf(m: MeshData): number {
  let t = 0;
  for (const f of m.faces) t += f.length - 2;
  return t;
}
