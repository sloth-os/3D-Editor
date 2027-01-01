import type { Vec3 } from '../../math/types';
import type { MeshData } from '../types';
import { edgeKey, vertexCount } from '../types';
import { emptySelection, isSelectionEmpty, type MeshSelection, selectedVertexSet } from '../selection';
import { triangulateMesh } from '../triangulate';
import type { MeshOpResult } from './types';
import { CutLines, cutFaces, planeThroughFace, pointPos, type CutPoint } from './face-cut';
import { polygonNormal, vpos } from './util';

/*
 * The knife: a line drawn over a mesh becomes edges. Seen from a point or along a direction, every
 * piece of the line is a plane through the eye; what the plane meets within the piece is cut, only what
 * is seen or everything behind it too. Without a view the line runs straight over the surface from point
 * to point. `traceKnife` finds where the line passes and is quick enough to run while the line is drawn;
 * `knifeCut` divides the faces.
 */

export interface KnifeLine {
  points: Vec3[];
  cyclic?: boolean;
  /**
   * Where each point was drawn from, when the view was turned in between: one per point, in place of
   * `eye` and `direction`. A piece is seen from where its second point was drawn.
   */
  eyes?: Vec3[];
}

export interface KnifeOptions {
  /** The place the line is seen from, as a perspective view has it. */
  eye?: Vec3;
  /** The direction the line is looked at, as a parallel view has it. */
  direction?: Vec3;
  /** Cut everything behind the line, not only what is seen. */
  through?: boolean;
  /** Only these faces are cut (all when it is absent). */
  faces?: ReadonlySet<number>;
  /** Distance within which a point goes to a corner or an edge; absent: 1% of the edge. */
  snap?: number;
}

/** Where a point of the line lies on the surface. */
export interface KnifeAnchor {
  /** The face it was found on, −1 when it lies beside the mesh. */
  face: number;
  co: Vec3;
  on: 'VERT' | 'EDGE' | 'FACE' | 'NOTHING';
  point: CutPoint | null;
}

export interface KnifeTrace {
  cuts: CutLines;
  /** One per point of every line. */
  anchors: KnifeAnchor[][];
  /** Where the line crosses corners and edges. */
  crossings: Vec3[];
  /** Pieces for which there is no way over the surface (only without a view). */
  lost: number;
  /** Pieces that are partly hidden and were left out. */
  hidden: number;
}

// ---------------------------------------------------------------------------------- the surface

/** A mesh made ready for rays, kept as long as the mesh. */
interface Surface {
  mesh: MeshData;
  tris: number[];
  triFace: number[];
  centre: Float64Array;
  radius: Float64Array;
  size: number;
  /** Faces at each vertex, built when it is asked for. */
  vertFaces?: number[][];
}

const surfaces = new WeakMap<MeshData, Surface>();

function surfaceOf(mesh: MeshData): Surface {
  let s = surfaces.get(mesh);
  if (s) return s;
  const { indices, triFace } = triangulateMesh(mesh);
  const F = mesh.faces.length;
  const centre = new Float64Array(F * 3);
  const radius = new Float64Array(F);
  const p = mesh.positions;
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < p.length; i++) {
    lo[i % 3] = Math.min(lo[i % 3], p[i]);
    hi[i % 3] = Math.max(hi[i % 3], p[i]);
  }
  mesh.faces.forEach((face, f) => {
    let x = 0;
    let y = 0;
    let z = 0;
    for (const v of face) {
      x += p[v * 3] / face.length;
      y += p[v * 3 + 1] / face.length;
      z += p[v * 3 + 2] / face.length;
    }
    centre.set([x, y, z], f * 3);
    for (const v of face)
      radius[f] = Math.max(radius[f], Math.hypot(p[v * 3] - x, p[v * 3 + 1] - y, p[v * 3 + 2] - z));
  });
  const size = p.length ? Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) : 0;
  s = { mesh, tris: indices, triFace, centre, radius, size };
  surfaces.set(mesh, s);
  return s;
}

/** The first face a ray meets (both sides count), with the place. */
function rayHit(s: Surface, o: Vec3, d: Vec3): { face: number; co: Vec3 } | null {
  const l = Math.hypot(d[0], d[1], d[2]);
  if (!(l > 0)) return null;
  const [dx, dy, dz] = [d[0] / l, d[1] / l, d[2] / l];
  const { centre, radius, tris, triFace, mesh } = s;
  const p = mesh.positions;
  let best = Infinity;
  let face = -1;
  const slack = 1e-9 * s.size;
  for (let k = 0, i = 0; i < tris.length; i += 3, k++) {
    const f = triFace[k];
    const cx = centre[f * 3] - o[0];
    const cy = centre[f * 3 + 1] - o[1];
    const cz = centre[f * 3 + 2] - o[2];
    const t0 = cx * dx + cy * dy + cz * dz;
    const r = radius[f] + slack;
    if (t0 + r < 0 || t0 - r > best) continue;
    if (cx * cx + cy * cy + cz * cz - t0 * t0 > r * r * 1.0001) continue;
    const a = tris[i] * 3;
    const b = tris[i + 1] * 3;
    const c = tris[i + 2] * 3;
    const e1x = p[b] - p[a];
    const e1y = p[b + 1] - p[a + 1];
    const e1z = p[b + 2] - p[a + 2];
    const e2x = p[c] - p[a];
    const e2y = p[c + 1] - p[a + 1];
    const e2z = p[c + 2] - p[a + 2];
    const hx = dy * e2z - dz * e2y;
    const hy = dz * e2x - dx * e2z;
    const hz = dx * e2y - dy * e2x;
    const det = e1x * hx + e1y * hy + e1z * hz;
    if (Math.abs(det) < 1e-14 * radius[f] * radius[f]) continue;
    const sx = o[0] - p[a];
    const sy = o[1] - p[a + 1];
    const sz = o[2] - p[a + 2];
    const u = (sx * hx + sy * hy + sz * hz) / det;
    if (u < -1e-9 || u > 1 + 1e-9) continue;
    const qx = sy * e1z - sz * e1y;
    const qy = sz * e1x - sx * e1z;
    const qz = sx * e1y - sy * e1x;
    const v = (dx * qx + dy * qy + dz * qz) / det;
    if (v < -1e-9 || u + v > 1 + 1e-9) continue;
    const t = (e2x * qx + e2y * qy + e2z * qz) / det;
    if (t > slack && t < best) {
      best = t;
      face = f;
    }
  }
  return face < 0 ? null : { face, co: [o[0] + dx * best, o[1] + dy * best, o[2] + dz * best] };
}

/** The point of the surface nearest to `q`. */
function nearestOn(s: Surface, q: Vec3): { face: number; co: Vec3; distance: number } | null {
  const { centre, radius, tris, triFace, mesh } = s;
  let best = Infinity;
  let face = -1;
  let co: Vec3 = q;
  for (let k = 0, i = 0; i < tris.length; i += 3, k++) {
    const f = triFace[k];
    const r =
      Math.hypot(centre[f * 3] - q[0], centre[f * 3 + 1] - q[1], centre[f * 3 + 2] - q[2]) - radius[f];
    if (r > best) continue;
    const c = nearestInTriangle(q, vpos(mesh, tris[i]), vpos(mesh, tris[i + 1]), vpos(mesh, tris[i + 2]));
    const d = Math.hypot(c[0] - q[0], c[1] - q[1], c[2] - q[2]);
    if (d < best) {
      best = d;
      face = f;
      co = c;
    }
  }
  return face < 0 ? null : { face, co, distance: best };
}

const sub = (a: Readonly<Vec3>, b: Readonly<Vec3>): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: Readonly<Vec3>, b: Readonly<Vec3>): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Readonly<Vec3>, b: Readonly<Vec3>): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const len = (a: Readonly<Vec3>): number => Math.hypot(a[0], a[1], a[2]);
const mix = (a: Readonly<Vec3>, b: Readonly<Vec3>, t: number): Vec3 => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
  a[2] + (b[2] - a[2]) * t,
];
const unit = (a: Readonly<Vec3>): Vec3 | null => {
  const l = len(a);
  return l > 1e-12 ? [a[0] / l, a[1] / l, a[2] / l] : null;
};

function nearestInTriangle(p: Vec3, a: Vec3, b: Vec3, c: Vec3): Vec3 {
  const ab = sub(b, a);
  const ac = sub(c, a);
  const ap = sub(p, a);
  const d1 = dot(ab, ap);
  const d2 = dot(ac, ap);
  if (d1 <= 0 && d2 <= 0) return a;
  const bp = sub(p, b);
  const d3 = dot(ab, bp);
  const d4 = dot(ac, bp);
  if (d3 >= 0 && d4 <= d3) return b;
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) return mix(a, b, d1 / (d1 - d3 || 1));
  const cp = sub(p, c);
  const d5 = dot(ab, cp);
  const d6 = dot(ac, cp);
  if (d6 >= 0 && d5 <= d6) return c;
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) return mix(a, c, d2 / (d2 - d6 || 1));
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) return mix(b, c, (d4 - d3) / (d4 - d3 + (d5 - d6) || 1));
  const den = 1 / (va + vb + vc || 1);
  const v = vb * den;
  const w = vc * den;
  return [a[0] + ab[0] * v + ac[0] * w, a[1] + ab[1] * v + ac[1] * w, a[2] + ab[2] * v + ac[2] * w];
}

/** Moves a place on a face to a corner or an edge that is near enough. */
function snapOnFace(m: MeshData, f: number, co: Vec3, snap?: number): KnifeAnchor {
  const face = m.faces[f];
  const pts = face.map((v) => vpos(m, v));
  let corner = -1;
  let near = Infinity;
  for (let i = 0; i < face.length; i++) {
    const d = len(sub(pts[i], co));
    const before = len(sub(pts[(i + face.length - 1) % face.length], pts[i]));
    const after = len(sub(pts[(i + 1) % face.length], pts[i]));
    if (d <= (snap ?? 0.01 * Math.min(before, after)) && d < near) {
      near = d;
      corner = i;
    }
  }
  if (corner >= 0) return { face: f, co: pts[corner], on: 'VERT', point: { at: 'VERT', v: face[corner] } };
  let edge = -1;
  let t = 0;
  near = Infinity;
  for (let i = 0; i < face.length; i++) {
    const a = pts[i];
    const e = sub(pts[(i + 1) % face.length], a);
    const l2 = dot(e, e);
    if (!(l2 > 0)) continue;
    const u = Math.min(1, Math.max(0, dot(sub(co, a), e) / l2));
    const d = len(sub(co, mix(a, pts[(i + 1) % face.length], u)));
    if (d <= (snap ?? 0.01 * Math.sqrt(l2)) && d < near) {
      near = d;
      edge = i;
      t = u;
    }
  }
  if (edge >= 0) {
    const [a, b] = [face[edge], face[(edge + 1) % face.length]];
    const point: CutPoint = { at: 'EDGE', a: Math.min(a, b), b: Math.max(a, b), t: a < b ? t : 1 - t };
    return { face: f, co: pointPos(m, point), on: 'EDGE', point };
  }
  return { face: f, co, on: 'FACE', point: { at: 'FACE', co } };
}

// ---------------------------------------------------------------------------------- the line

/** Finds where lines drawn over a mesh pass (object space). */
export function traceKnife(mesh: MeshData, lines: readonly KnifeLine[], opts: KnifeOptions = {}): KnifeTrace {
  const s = surfaceOf(mesh);
  const dir = opts.direction && unit(opts.direction);
  if (opts.direction && !dir) throw new Error('The direction must not be zero');
  const out: KnifeTrace = { cuts: new CutLines(), anchors: [], crossings: [], lost: 0, hidden: 0 };
  lines.forEach((line, l) => {
    const kept = line.points
      .map((p, i) => i)
      .filter((i) => i === 0 || len(sub(line.points[i], line.points[i - 1])) > 1e-9 * s.size);
    const end = () => line.points[kept[kept.length - 1]];
    if (line.cyclic && kept.length > 2 && len(sub(line.points[kept[0]], end())) <= 1e-9 * s.size) kept.pop();
    const pts = kept.map((i) => line.points[i]);
    const eyeOf = (i: number): Vec3 | undefined => line.eyes?.[kept[i]] ?? opts.eye;
    if (pts.length < 2) throw new Error('A cut needs at least two points in different places');
    const anchors = pts.map((p, i): KnifeAnchor => {
      let hit: { face: number; co: Vec3 } | null;
      const eye = eyeOf(i);
      if (eye) hit = rayHit(s, eye, sub(p, eye));
      else if (dir) {
        const back =
          dot(sub(p, [s.centre[0] ?? 0, s.centre[1] ?? 0, s.centre[2] ?? 0]), dir) + 2 * s.size + 1;
        hit = rayHit(s, [p[0] - dir[0] * back, p[1] - dir[1] * back, p[2] - dir[2] * back], dir);
      } else hit = nearestOn(s, p);
      if (!hit) return { face: -1, co: p, on: 'NOTHING', point: null };
      return snapOnFace(mesh, hit.face, hit.co, opts.snap);
    });
    out.anchors.push(anchors);
    const last = line.cyclic && pts.length > 2 ? pts.length : pts.length - 1;
    for (let i = 0; i < last; i++) {
      const j = (i + 1) % pts.length;
      // (the piece that closes the line is seen from where the last point was drawn)
      const eye = eyeOf(Math.max(i, j));
      if (eye) seenPiece(s, out, `${l}:${i}`, `${l}:${j}`, anchors[i], anchors[j], { ...opts, eye }, null);
      else if (dir) seenPiece(s, out, `${l}:${i}`, `${l}:${j}`, anchors[i], anchors[j], opts, dir);
      else if (!surfacePiece(s, out, `${l}:${i}`, `${l}:${j}`, anchors[i], anchors[j], opts.faces))
        out.lost++;
    }
  });
  const seen = new Set<string>();
  out.cuts.points.forEach((p) => {
    if (p.at === 'FACE') return;
    const co = pointPos(mesh, p);
    const k = p.at === 'VERT' ? `${p.v}` : `${p.a},${p.b},${p.t.toFixed(9)}`;
    if (!seen.has(k)) out.crossings.push(co);
    seen.add(k);
  });
  return out;
}

const idOf = (p: CutPoint, own: string): string =>
  p.at === 'VERT' ? `v${p.v}` : p.at === 'EDGE' ? `e${p.a},${p.b}@${p.t}` : own;

const sameEdge = (p: CutPoint, q: CutPoint | null): boolean =>
  !!q && p.at === 'EDGE' && q.at === 'EDGE' && p.a === q.a && p.b === q.b;

/** Distances of all vertices to a plane; what is as good as on it, and `zero`, is on it. */
function planeDistances(s: Surface, o: Vec3, n: Vec3, zero: (CutPoint | null)[]): Float64Array {
  const p = s.mesh.positions;
  const out = new Float64Array(p.length / 3);
  const eps = 1e-6 * s.size;
  const d0 = dot(o, n);
  for (let v = 0, i = 0; v < out.length; v++, i += 3) {
    const d = p[i] * n[0] + p[i + 1] * n[1] + p[i + 2] * n[2] - d0;
    out[v] = d <= eps && d >= -eps ? 0 : d;
  }
  for (const z of zero) if (z?.at === 'VERT') out[z.v] = 0;
  return out;
}

/** A piece of a face in the plane of the view: its ends as shares of the two rays that bound the view. */
interface Shadow {
  f: number;
  p: CutPoint;
  q: CutPoint;
  pc: Vec3;
  qc: Vec3;
  /** Shares (α, β) of the rays through both ends: the picture place is β / (α + β), the depth α + β. */
  a0: number;
  b0: number;
  a1: number;
  b1: number;
  lo: number;
  hi: number;
}

function seenPiece(
  s: Surface,
  out: KnifeTrace,
  idA: string,
  idB: string,
  A: KnifeAnchor,
  B: KnifeAnchor,
  opts: KnifeOptions,
  dir: Vec3 | null,
): void {
  const m = s.mesh;
  let shares: (x: Vec3) => [number, number];
  let n: Vec3 | null;
  const o = opts.eye ?? A.co;
  if (opts.eye) {
    const ri = sub(A.co, o);
    const rj = sub(B.co, o);
    n = unit(cross(ri, rj));
    const ii = dot(ri, ri);
    const ij = dot(ri, rj);
    const jj = dot(rj, rj);
    const det = ii * jj - ij * ij;
    if (!n || det < 1e-18 * ii * jj) return;
    shares = (x) => {
      const w = sub(x, o);
      const wi = dot(w, ri);
      const wj = dot(w, rj);
      return [(wi * jj - wj * ij) / det, (wj * ii - wi * ij) / det];
    };
  } else {
    const along = sub(B.co, A.co);
    const up = dot(along, dir!);
    const u: Vec3 = [along[0] - dir![0] * up, along[1] - dir![1] * up, along[2] - dir![2] * up];
    const l2 = dot(u, u);
    n = unit(cross(dir!, u));
    if (!n || l2 < 1e-18 * s.size * s.size) return;
    shares = (x) => {
      const t = dot(sub(x, o), u) / l2;
      return [1 - t, t];
    };
  }
  const depthOf = (x: Vec3): number => (dir ? dot(sub(x, o), dir) : 0);
  const dist = planeDistances(s, o, n, [A.point, B.point]);
  const shadows: Shadow[] = [];
  const tol = 1e-6;
  for (let f = 0; f < m.faces.length; f++) {
    const face = m.faces[f];
    // most faces lie on one side: told without a function call
    let up = false;
    let down = false;
    let on = 0;
    for (let i = 0; i < face.length; i++) {
      const d = dist[face[i]];
      if (d > 0) up = true;
      else if (d < 0) down = true;
      else on++;
    }
    if (!(up && down) && on < 2) continue;
    for (const [p, q] of planeThroughFace(m, face, dist, n)) {
      let [a0, b0] = shares(p.co);
      let [a1, b1] = shares(q.co);
      if (a0 + b0 <= 1e-9 || a1 + b1 <= 1e-9) continue;
      let [P, Q] = [p, q];
      if (b0 / (a0 + b0) > b1 / (a1 + b1)) {
        [P, Q] = [q, p];
        [a0, b0, a1, b1] = [a1, b1, a0, b0];
      }
      const s0 = b0 / (a0 + b0);
      const s1 = b1 / (a1 + b1);
      if (s1 <= tol || s0 >= 1 - tol) continue;
      // seen edge-on: nothing to see, but `through` goes over it
      if (s1 - s0 < 1e-12 && !opts.through) continue;
      shadows.push({
        f,
        p: P.point,
        q: Q.point,
        pc: P.co,
        qc: Q.co,
        a0,
        b0,
        a1,
        b1,
        lo: Math.max(0, s0),
        hi: Math.min(1, s1),
      });
    }
  }
  /** How far along a piece (0…1) the picture place `x` is. */
  const at = (w: Shadow, x: number): number => {
    const v0 = w.b0 * (1 - x) - w.a0 * x;
    const v1 = w.b1 * (1 - x) - w.a1 * x;
    return v0 === v1 ? 0 : Math.min(1, Math.max(0, v0 / (v0 - v1)));
  };
  const depth = (w: Shadow, x: number): number => {
    const t = at(w, x);
    if (dir) return depthOf(mix(w.pc, w.qc, t));
    return w.a0 + w.b0 + (w.a1 + w.b1 - w.a0 - w.b0) * t;
  };
  // depth in the view from a point counts in shares of the distance to the points
  const near = dir ? 1e-5 * s.size : 1e-5;
  const byStart = opts.through ? shadows : shadows.slice().sort((x, y) => x.lo - y.lo || x.f - y.f);
  for (const w of shadows) {
    if (opts.faces && !opts.faces.has(w.f)) continue;
    if (!opts.through) {
      let covered = false;
      for (const v of byStart) {
        if (v.lo >= w.hi) break;
        const lo = Math.max(v.lo, w.lo);
        const hi = Math.min(v.hi, w.hi);
        if (v === w || hi - lo <= 1e-5 * (w.hi - w.lo)) continue;
        const x = (lo + hi) / 2;
        if (depth(v, x) < depth(w, x) - near) {
          covered = true;
          break;
        }
      }
      if (covered) {
        out.hidden++;
        continue;
      }
    }
    const s0 = w.b0 / (w.a0 + w.b0);
    const s1 = w.b1 / (w.a1 + w.b1);
    const cutsShort = s0 < -tol || s1 > 1 + tol;
    // a piece along an edge is there already
    if (cutsShort && w.p.at === 'VERT' && w.q.at === 'VERT' && neighbours(m.faces[w.f], w.p.v, w.q.v))
      continue;
    const end = (p: CutPoint, beyond: boolean, x: number, anchor: KnifeAnchor, own: string): number => {
      if (!beyond) {
        const q = sameEdge(p, anchor.point) ? anchor.point! : p;
        return out.cuts.point(idOf(q, own), q);
      }
      const co = anchor.on === 'FACE' && anchor.face === w.f ? anchor.co : mix(w.pc, w.qc, at(w, x));
      return out.cuts.point(`f${own}|${w.f}`, { at: 'FACE', co });
    };
    out.cuts.piece(w.f, end(w.p, s0 < -tol, 0, A, idA), end(w.q, s1 > 1 + tol, 1, B, idB));
  }
}

const neighbours = (face: readonly number[], a: number, b: number): boolean => {
  const i = face.indexOf(a);
  return face[(i + 1) % face.length] === b || face[(i + face.length - 1) % face.length] === b;
};

// ---------------------------------------------------------------------------------- straight over the surface

function normalAt(s: Surface, a: KnifeAnchor): Vec3 {
  const m = s.mesh;
  let faces = [a.face];
  if (a.point && a.point.at !== 'FACE') {
    if (!s.vertFaces) {
      s.vertFaces = Array.from({ length: vertexCount(m) }, () => []);
      m.faces.forEach((face, f) => face.forEach((v) => s.vertFaces![v].push(f)));
    }
    const p = a.point;
    const at = p.at === 'VERT' ? s.vertFaces[p.v] : s.vertFaces[p.a].filter((f) => m.faces[f].includes(p.b));
    if (at.length) faces = at;
  }
  const n: Vec3 = [0, 0, 0];
  for (const f of faces) {
    const u = unit(polygonNormal(m.faces[f].map((v) => vpos(m, v))));
    if (u) for (let k = 0; k < 3; k++) n[k] += u[k];
  }
  return unit(n) ?? [0, 0, 1];
}

/**
 * Adds the shortest way from one point of the surface to another in a plane that stands on it. Returns
 * false when no such way leads there.
 */
function surfacePiece(
  s: Surface,
  out: Pick<KnifeTrace, 'cuts'>,
  idA: string,
  idB: string,
  A: KnifeAnchor,
  B: KnifeAnchor,
  only?: ReadonlySet<number>,
): boolean {
  const m = s.mesh;
  if (!A.point || !B.point) return false;
  const along = sub(B.co, A.co);
  const nA = normalAt(s, A);
  const nB = normalAt(s, B);
  const ups = [[nA[0] + nB[0], nA[1] + nB[1], nA[2] + nB[2]] as Vec3, nA, nB];
  for (const up of ups) {
    const n = unit(cross(along, up));
    if (!n) continue;
    const dist = planeDistances(s, A.co, n, [A.point, B.point]);
    const links = new Map<string, { to: string; cost: number; f: number; p: CutPoint; q: CutPoint }[]>();
    const link = (
      p: CutPoint,
      pid: string,
      pc: Vec3,
      q: CutPoint,
      qid: string,
      qc: Vec3,
      f: number,
    ): void => {
      const cost = len(sub(pc, qc));
      for (const [a, b, x, y] of [
        [pid, qid, p, q],
        [qid, pid, q, p],
      ] as [string, string, CutPoint, CutPoint][]) {
        const l = links.get(a);
        if (l) l.push({ to: b, cost, f, p: x, q: y });
        else links.set(a, [{ to: b, cost, f, p: x, q: y }]);
      }
    };
    const start = idOf(A.point, `f${idA}`);
    const goal = idOf(B.point, `f${idB}`);
    for (let f = 0; f < m.faces.length; f++) {
      if (only && !only.has(f)) continue;
      for (const [p, q] of planeThroughFace(m, m.faces[f], dist, n)) {
        const ends = [p, q].map((e) => {
          for (const X of [A, B]) if (sameEdge(e.point, X.point)) return { point: X.point!, co: X.co };
          return { point: e.point, co: e.co };
        });
        const inner = [A, B]
          .map((X, k) => ({ X, id: k ? goal : start }))
          .filter(({ X }) => {
            if (X.on !== 'FACE' || X.face !== f) return false;
            const t = between(ends[0].co, ends[1].co, X.co);
            return (
              t > -1e-6 && t < 1 + 1e-6 && len(sub(mix(ends[0].co, ends[1].co, t), X.co)) < 1e-3 * s.size
            );
          })
          .map(({ X, id }) => ({ point: X.point!, co: X.co, id, t: between(ends[0].co, ends[1].co, X.co) }))
          .sort((x, y) => x.t - y.t);
        const chain = [
          { ...ends[0], id: idOf(ends[0].point, '') },
          ...inner,
          { ...ends[1], id: idOf(ends[1].point, '') },
        ];
        for (let i = 0; i + 1 < chain.length; i++)
          link(
            chain[i].point,
            chain[i].id,
            chain[i].co,
            chain[i + 1].point,
            chain[i + 1].id,
            chain[i + 1].co,
            f,
          );
      }
    }
    // the shortest way
    const cost = new Map<string, number>([[start, 0]]);
    const from = new Map<string, { id: string; f: number; p: CutPoint; q: CutPoint }>();
    const open = new Set<string>([start]);
    while (open.size) {
      let id = '';
      let c = Infinity;
      for (const x of open)
        if (cost.get(x)! < c) {
          c = cost.get(x)!;
          id = x;
        }
      open.delete(id);
      if (id === goal) break;
      for (const e of links.get(id) ?? []) {
        const d = c + e.cost;
        if (d < (cost.get(e.to) ?? Infinity) - 1e-12) {
          cost.set(e.to, d);
          from.set(e.to, { id, f: e.f, p: e.p, q: e.q });
          open.add(e.to);
        }
      }
    }
    if (!cost.has(goal)) continue;
    for (let id = goal; id !== start;) {
      const e = from.get(id)!;
      out.cuts.piece(e.f, out.cuts.point(e.id, e.p), out.cuts.point(id, e.q));
      id = e.id;
    }
    return true;
  }
  return false;
}

function between(a: Vec3, b: Vec3, x: Vec3): number {
  const e = sub(b, a);
  const l2 = dot(e, e);
  return l2 > 0 ? dot(sub(x, a), e) / l2 : 0;
}

// ---------------------------------------------------------------------------------- operations

export interface KnifeResult extends MeshOpResult {
  /** Faces divided, and faces that could not be cut cleanly. */
  cut: number;
  whole: number;
  /** Pieces of the line that ended inside a face, that were partly hidden, and that found no way. */
  dead_ends: number;
  hidden: number;
  lost: number;
  /** Points of the lines that lie beside the mesh. */
  beside: number;
}

/** The faces a cut is limited to, or undefined for all. */
export function facesOfSelection(m: MeshData, sel: MeshSelection): Set<number> | undefined {
  if (isSelectionEmpty(sel)) return undefined;
  if (sel.faces.size) return new Set(sel.faces);
  const verts = selectedVertexSet(m, sel);
  return new Set(m.faces.map((_, f) => f).filter((f) => m.faces[f].every((v) => verts.has(v))));
}

/** Cuts along lines drawn over the surface (object space). The cut is selected. */
export function knifeCut(src: MeshData, lines: readonly KnifeLine[], opts: KnifeOptions = {}): KnifeResult {
  if (!src.faces.length) throw new Error('The mesh has no faces to cut');
  const t = traceKnife(src, lines, opts);
  const beside = t.anchors.flat().filter((a) => a.on === 'NOTHING').length;
  if (!t.cuts.pieces.size) {
    if (t.lost)
      throw new Error(
        'No straight way over the surface joins the points: put more points between them, or give eye or direction',
      );
    throw new Error(
      opts.faces
        ? 'The line does not pass over the selected faces'
        : 'The line does not pass over the mesh: check the points and eye or direction',
    );
  }
  const c = cutFaces(src, t.cuts);
  const selection = emptySelection();
  for (const k of c.cutEdges) selection.edges.add(k);
  if (!c.cut && !c.whole.length && !c.cutEdges.length)
    throw new Error(
      'The line ends inside a face and divides nothing: let it run from edge to edge, or close it (cyclic)',
    );
  for (const v of c.verts) if (v >= vertexCount(src)) selection.verts.add(v);
  for (const k of c.cutEdges) for (const v of k.split(',')) selection.verts.add(Number(v));
  return {
    mesh: c.mesh,
    selection,
    cut: c.cut,
    whole: c.whole.length,
    dead_ends: c.deadEnds,
    hidden: t.hidden,
    lost: t.lost,
    beside,
  };
}

/** Joins two vertices straight over the faces between them (Blender's J). */
export function connectVertexPath(src: MeshData, verts: readonly number[]): MeshOpResult & { cut: number } {
  if (verts.length < 2) throw new Error('Select the vertices to connect, in order (at least two)');
  const s = surfaceOf(src);
  const cuts = new CutLines();
  const used = new Set(src.faces.flat());
  for (let i = 0; i + 1 < verts.length; i++) {
    const ends = [verts[i], verts[i + 1]].map((v): KnifeAnchor => {
      if (!used.has(v)) throw new Error(`Vertex ${v} belongs to no face`);
      return {
        face: src.faces.findIndex((f) => f.includes(v)),
        co: vpos(src, v),
        on: 'VERT',
        point: { at: 'VERT', v },
      };
    });
    if (!surfacePiece(s, { cuts }, '', '', ends[0], ends[1]))
      throw new Error(
        `No straight way over the faces joins vertices ${verts[i]} and ${verts[i + 1]}: choose nearer ones`,
      );
  }
  const c = cutFaces(src, cuts);
  if (!c.cut)
    throw new Error(
      c.whole.length
        ? 'The faces between the vertices cannot be cut cleanly'
        : 'The vertices are connected already',
    );
  const selection = emptySelection();
  for (const k of c.cutEdges) {
    selection.edges.add(k);
    for (const v of k.split(',')) selection.verts.add(Number(v));
  }
  return { mesh: c.mesh, selection, cut: c.cut };
}

/** Joins the selected corners of every face that has two or more of them (they must not be neighbours). */
export function connectVertices(src: MeshData, verts: ReadonlySet<number>): MeshOpResult & { cut: number } {
  const cuts = new CutLines();
  src.faces.forEach((face, f) => {
    const n = face.length;
    const at = face.map((_, i) => i).filter((i) => verts.has(face[i]));
    if (at.length < 2) return;
    const pairs = at.length === 2 ? 1 : at.length;
    for (let k = 0; k < pairs; k++) {
      const i = at[k];
      const j = at[(k + 1) % at.length];
      if ((i + 1) % n === j || (j + 1) % n === i) continue;
      const [a, b] = [face[i], face[j]];
      cuts.piece(f, cuts.point(`v${a}`, { at: 'VERT', v: a }), cuts.point(`v${b}`, { at: 'VERT', v: b }));
    }
  });
  if (!cuts.pieces.size)
    throw new Error('Select two or more corners of the same face that are not neighbours');
  const c = cutFaces(src, cuts);
  if (!c.cut) throw new Error('The line between the corners leaves the face: use mesh.knife_cut');
  const selection = emptySelection();
  for (const v of verts) selection.verts.add(v);
  for (const k of c.cutEdges) selection.edges.add(k);
  return { mesh: c.mesh, selection, cut: c.cut };
}

/**
 * The outline of a mesh seen along a direction: its open borders and wires, and for closed parts the edges
 * between what faces the viewer and what does not. Chains of edges, closed where they close.
 */
export function outlineOf(m: MeshData, dir: Vec3): KnifeLine[] {
  const edges = new Map<string, { a: number; b: number; front: number; back: number }>();
  for (const face of m.faces) {
    const n = polygonNormal(face.map((v) => vpos(m, v)));
    const front = dot(n, dir) < -1e-9 * len(n);
    for (let i = 0; i < face.length; i++) {
      const a = face[i];
      const b = face[(i + 1) % face.length];
      const k = edgeKey(a, b);
      let e = edges.get(k);
      if (!e) edges.set(k, (e = { a, b, front: 0, back: 0 }));
      if (front) e.front++;
      else e.back++;
    }
  }
  const next = new Map<number, number[]>();
  const add = (a: number, b: number): void => {
    for (const [p, q] of [
      [a, b],
      [b, a],
    ]) {
      const l = next.get(p);
      if (l) l.push(q);
      else next.set(p, [q]);
    }
  };
  for (const e of edges.values()) if (e.front + e.back === 1 || (e.front > 0 && e.back > 0)) add(e.a, e.b);
  for (let i = 0; i + 1 < m.looseEdges.length; i += 2) add(m.looseEdges[i], m.looseEdges[i + 1]);
  const lines: KnifeLine[] = [];
  const walk = (start: number): void => {
    const chain = [start];
    let v = start;
    for (;;) {
      const w = next.get(v)?.shift();
      if (w === undefined) break;
      const back = next.get(w)!;
      back.splice(back.indexOf(v), 1);
      v = w;
      if (v === start) break;
      chain.push(v);
    }
    const cyclic = v === start && chain.length > 2;
    if (chain.length > 1) lines.push({ points: chain.map((x) => vpos(m, x)), cyclic });
  };
  // open chains from their ends first
  for (const [v, l] of next) if (l.length % 2 === 1) walk(v);
  for (const v of next.keys()) while (next.get(v)!.length) walk(v);
  return lines;
}
