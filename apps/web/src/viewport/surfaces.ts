import {
  SKY_KEYS,
  SET_PROPS_KEYS,
  SurfaceRays,
  normalize3,
  transformPoint3,
  type EvaluatedObject,
  type Mat4,
  type MeshData,
  type Vec3,
} from '@3d-editor/core';
import type { ViewportEngine } from './engine';

/*
 * The surfaces of the scene as they are shown, for what is put down on them: the magnet, the brush that strews.
 * Copies (grass, leaves) are no surface, nor is the sky of a set.
 */

/** What the magnet holds to: steps of the grid, or the surfaces, corners and edges of other things. */
export const SNAP_TARGETS = ['INCREMENT', 'SURFACE', 'VERTEX', 'EDGE'] as const;
export type SnapTarget = (typeof SNAP_TARGETS)[number];

export interface SurfacePlace {
  /** The object that has the surface. */
  id: string;
  point: Vec3;
  /** Of the face, on the side it is seen from. */
  normal: Vec3;
  /** A corner or an edge was found near the pointer. */
  on: 'SURFACE' | 'VERTEX' | 'EDGE';
}

interface Body {
  mesh: MeshData;
  matrix: Mat4;
  lo: Vec3;
  hi: Vec3;
  rays: SurfaceRays | null;
}

/** How near a corner or an edge must be to be taken, in pixels of the page. */
const NEAR = 26;
/** Where else one looks for them about the pointer: it may be beside the thing. */
const ROUND = [0, 1, 2, 3, 4, 5, 6, 7].flatMap((k) =>
  [9, 20].map((r): [number, number] => [Math.cos((k * Math.PI) / 4) * r, Math.sin((k * Math.PI) / 4) * r]),
);

/** Meshes that stand in the scene in place of what it shows: the one being edited, without what moves. */
export interface ExtraSurface {
  id: string;
  mesh: MeshData;
  matrix: Mat4;
}

export class ShownSurfaces {
  private readonly bodies = new Map<string, Body>();

  constructor(private readonly engine: Pick<ViewportEngine, 'ev' | 'rayAt' | 'project'>) {}

  private body(id: string, mesh: MeshData, matrix: Mat4): Body {
    const had = this.bodies.get(id);
    if (had && had.mesh === mesh && had.matrix === matrix) return had;
    const lo: Vec3 = [Infinity, Infinity, Infinity];
    const hi: Vec3 = [-Infinity, -Infinity, -Infinity];
    const P = mesh.positions;
    for (let i = 0; i + 2 < P.length; i += 3) {
      const p = transformPoint3(matrix, [P[i], P[i + 1], P[i + 2]]);
      for (let k = 0; k < 3; k++) {
        lo[k] = Math.min(lo[k], p[k]);
        hi[k] = Math.max(hi[k], p[k]);
      }
    }
    const made: Body = { mesh, matrix, lo, hi, rays: null };
    this.bodies.set(id, made);
    return made;
  }

  /** The first surface on a way; `not`: what is passed through. */
  cast(
    from: Readonly<Vec3>,
    direction: Readonly<Vec3>,
    far = Infinity,
    not: (id: string) => boolean = () => false,
    extra: ExtraSurface | null = null,
  ): (SurfacePlace & { face: number; body: Pick<Body, 'mesh' | 'matrix'> }) | null {
    let best: ReturnType<ShownSurfaces['cast']> = null;
    let near = far;
    const look = (id: string, b: Body): void => {
      if (!reaches(b, from, direction, near)) return;
      b.rays ??= new SurfaceRays(b.mesh, b.matrix);
      const h = b.rays.hit(from, direction);
      if (!h || h.distance > near) return;
      near = h.distance;
      best = { id, point: h.point, normal: h.normal, on: 'SURFACE', face: h.face, body: b };
    };
    for (const o of this.engine.ev?.objects ?? [])
      if (o.visible && o.mesh?.faces.length && !not(o.id) && !isBackdrop(o))
        look(o.id, this.body(o.id, o.mesh, o.worldMatrix));
    if (extra) look(extra.id, this.body(`${extra.id} extra`, extra.mesh, extra.matrix));
    return best;
  }

  /** What lies under a place of the picture; with VERTEX and EDGE the nearest corner or edge, where one is near. */
  under(
    x: number,
    y: number,
    target: Exclude<SnapTarget, 'INCREMENT'> = 'SURFACE',
    not?: (id: string) => boolean,
    extra?: ExtraSurface | null,
  ): SurfacePlace | null {
    const at = (dx: number, dy: number) => {
      const { ray } = this.engine.rayAt(x + dx, y + dy);
      return this.cast(ray.origin.toArray(), ray.direction.toArray(), Infinity, not, extra);
    };
    const hit = at(0, 0);
    const plain = hit && { id: hit.id, point: hit.point, normal: hit.normal, on: hit.on };
    if (target === 'SURFACE') return plain;
    let best: SurfacePlace | null = null;
    let near = NEAR;
    const seen = new Set<string>();
    for (const h of [hit, ...ROUND.map(([dx, dy]) => at(dx, dy))]) {
      const key = h && `${h.id} ${h.face}`;
      if (!h || seen.has(key!)) continue;
      seen.add(key!);
      const ring = h.body.mesh.faces[h.face].map((v): Vec3 => {
        const P = h.body.mesh.positions;
        return transformPoint3(h.body.matrix, [P[v * 3], P[v * 3 + 1], P[v * 3 + 2]]);
      });
      const flat = ring.map((p) => this.engine.project(p));
      ring.forEach((a, i) => {
        const j = (i + 1) % ring.length;
        const t = target === 'VERTEX' ? 0 : along(flat[i], flat[j], x, y);
        const point = a.map((v, k) => v + (ring[j][k] - v) * t) as Vec3;
        const q = this.engine.project(point);
        const d = Math.hypot(q.x - x, q.y - y);
        if (d >= near) return;
        near = d;
        best = { id: h.id, point, normal: normalize3(h.normal), on: target };
      });
    }
    return best ?? plain;
  }
}

/** How far along a line of the picture the place nearest to (x, y) is, 0 to 1. */
function along(a: { x: number; y: number }, b: { x: number; y: number }, x: number, y: number): number {
  const [dx, dy] = [b.x - a.x, b.y - a.y];
  const l = dx * dx + dy * dy;
  return l > 0 ? Math.min(1, Math.max(0, ((x - a.x) * dx + (y - a.y) * dy) / l)) : 0;
}

/** Whether a way comes through the box of a body before `far`. */
function reaches(b: Body, from: Readonly<Vec3>, dir: Readonly<Vec3>, far: number): boolean {
  let [t0, t1] = [0, far];
  for (let k = 0; k < 3; k++) {
    if (Math.abs(dir[k]) < 1e-12) {
      if (from[k] < b.lo[k] - 1e-6 || from[k] > b.hi[k] + 1e-6) return false;
      continue;
    }
    const [p, q] = [(b.lo[k] - 1e-6 - from[k]) / dir[k], (b.hi[k] + 1e-6 - from[k]) / dir[k]];
    t0 = Math.max(t0, Math.min(p, q));
    t1 = Math.min(t1, Math.max(p, q));
    if (t0 > t1) return false;
  }
  return true;
}

const isBackdrop = (o: EvaluatedObject): boolean => {
  const key = o.data.custom_props[SET_PROPS_KEYS.key];
  return typeof key === 'string' && SKY_KEYS.test(key);
};
