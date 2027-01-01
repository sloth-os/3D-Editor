import type { Vec3 } from '../../math/types';
import type { MeshData } from '../types';
import { cloneMesh, edgeKey, pruneEdgeData, vertexCount } from '../types';
import {
  insidePolygon,
  meanValueWeights,
  planeView,
  splitPolygon,
  type P2,
  type PolygonSplit,
} from './planar';
import { addVertexFrom, copyEdgeAttr, vpos } from './util';

/*
 * The engine that cuts faces: bisect, knife, connect and the offset loops say where a cut line passes
 * (points at corners, on edges and inside faces) and which points it joins in which face; `cutFaces`
 * replaces each of these faces by its parts. Points on edges go into the outline of every face at the
 * edge, so nothing cracks. A face that cannot be divided cleanly stays whole and is counted.
 */

/** A place on the surface where a cut line passes. */
export type CutPoint =
  | { at: 'VERT'; v: number }
  /** `t` of the way from vertex `a` to vertex `b`. */
  | { at: 'EDGE'; a: number; b: number; t: number }
  | { at: 'FACE'; co: Vec3 };

export interface FaceCuts {
  points: CutPoint[];
  /** For each face the pieces of the line that run through it, as pairs of points. */
  pieces: Map<number, [number, number][]>;
}

export interface FaceCutResult {
  mesh: MeshData;
  /** The vertex of every point, −1 for a point no part uses. */
  verts: number[];
  /** Edges of the mesh along the cut line. */
  cutEdges: string[];
  /** For every face of the result the face it was cut from. */
  faceFrom: number[];
  /** Faces that are now in parts, and faces that could not be cut cleanly. */
  cut: number;
  whole: number[];
  /** Pieces that ended inside a face and were dropped. */
  deadEnds: number;
}

interface FaceWork {
  f: number;
  /** Corners and edge points: a point number (≥ 0) or −1 − corner. */
  outline: number[];
  /** Points inside, as point numbers. */
  inner: number[];
  split: PolygonSplit | null;
}

/**
 * Adds the points of a cut to a mesh and divides the faces it runs through. Points no part needs are left
 * out, those in `keep` (cuts through wire edges) are not.
 */
export function cutFaces(src: MeshData, cuts: FaceCuts, keep: readonly number[] = []): FaceCutResult {
  const { pieces } = cuts;
  const nv = vertexCount(src);
  // points on one edge in order; points in the same place become one
  const alias = cuts.points.map((_, i) => i);
  const points = cuts.points.map((p): CutPoint => {
    if (p.at !== 'EDGE') return p;
    if (p.t <= 1e-9) return { at: 'VERT', v: p.a };
    if (p.t >= 1 - 1e-9) return { at: 'VERT', v: p.b };
    return p.a < p.b ? p : { at: 'EDGE', a: p.b, b: p.a, t: 1 - p.t };
  });
  const onEdge = new Map<string, { t: number; p: number }[]>();
  const atVert = new Map<number, number>();
  points.forEach((p, i) => {
    if (p.at === 'VERT') {
      const first = atVert.get(p.v);
      if (first === undefined) atVert.set(p.v, i);
      else alias[i] = first;
    } else if (p.at === 'EDGE') {
      const k = edgeKey(p.a, p.b);
      const list = onEdge.get(k);
      if (list) list.push({ t: p.t, p: i });
      else onEdge.set(k, [{ t: p.t, p: i }]);
    }
  });
  const marked = new Uint8Array(nv);
  for (const [k, list] of onEdge) {
    list.sort((x, y) => x.t - y.t || x.p - y.p);
    const kept: typeof list = [];
    for (const e of list) {
      const last = kept[kept.length - 1];
      if (last && e.t - last.t <= 1e-7) alias[e.p] = last.p;
      else kept.push(e);
    }
    onEdge.set(k, kept);
    const p = points[kept[0].p] as { a: number; b: number };
    marked[p.a] = marked[p.b] = 1;
  }

  // ---- the parts of every face
  const work: FaceWork[] = [];
  const used = new Uint8Array(points.length);
  for (const p of keep) used[alias[p]] = 1;
  const whole: number[] = [];
  let deadEnds = 0;
  for (let f = 0; f < src.faces.length; f++) {
    const face = src.faces[f];
    const lines = pieces.get(f);
    let hasPoints = false;
    if (onEdge.size)
      for (let i = 0; i < face.length && !hasPoints; i++) {
        const a = face[i];
        const b = face[(i + 1) % face.length];
        hasPoints = !!(marked[a] && marked[b]) && onEdge.has(edgeKey(a, b));
      }
    if (!hasPoints && !lines) continue;
    const outline: number[] = [];
    const place = new Map<number, number>();
    for (let i = 0; i < face.length; i++) {
      const a = face[i];
      const b = face[(i + 1) % face.length];
      const at = atVert.get(a);
      if (at !== undefined) place.set(at, outline.length);
      outline.push(-1 - i);
      const list = marked[a] && marked[b] ? onEdge.get(edgeKey(a, b)) : undefined;
      if (!list) continue;
      for (const e of a < b ? list : list.slice().reverse()) {
        place.set(e.p, outline.length);
        outline.push(e.p);
      }
    }
    const w: FaceWork = { f, outline, inner: [], split: null };
    work.push(w);
    if (!lines) continue;
    const segments: [number, number][] = [];
    const nodeOf = (p0: number): number => {
      const p = alias[p0];
      let n = place.get(p);
      if (n === undefined && points[p].at === 'FACE') {
        n = outline.length + w.inner.length;
        w.inner.push(p);
        place.set(p, n);
      }
      return n ?? -1;
    };
    for (const [p, q] of lines) {
      const a = nodeOf(p);
      const b = nodeOf(q);
      if (a >= 0 && b >= 0 && a !== b) segments.push([a, b]);
    }
    if (!segments.length) continue;
    const view = planeView(face.map((v) => vpos(src, v)));
    const co = (n: number): P2 => {
      const p = n < outline.length ? outline[n] : w.inner[n - outline.length];
      return p < 0 ? view!.pts[-1 - p] : view!.to(pointPos(src, points[p]));
    };
    const nodes = view && Array.from({ length: outline.length + w.inner.length }, (_, n) => co(n));
    w.split = nodes && splitPolygon(nodes, outline.length, segments);
    if (!w.split) {
      whole.push(f);
      continue;
    }
    deadEnds += w.split.dropped;
    const nodesUsed = new Set(w.split.used.flat());
    for (const n of nodesUsed) {
      const p = n < outline.length ? outline[n] : (w.inner[n - outline.length] ?? -1);
      if (p >= 0) used[p] = 1;
    }
  }

  // ---- the new mesh
  const m = cloneMesh(src);
  const verts = new Array<number>(points.length).fill(-1);
  const edgePoint = (p: CutPoint, i: number): void => {
    if (p.at === 'EDGE' && used[i]) verts[i] = addVertexFrom(m, pointPos(src, p), [p.a, p.b], [1 - p.t, p.t]);
  };
  points.forEach((p, i) => {
    if (alias[i] !== i) return;
    if (p.at === 'VERT') verts[i] = p.v;
    else edgePoint(p, i);
  });
  let loose = m.looseEdges;
  for (const list of onEdge.values()) {
    const mid = list.filter((e) => used[e.p]).map((e) => verts[e.p]);
    if (!mid.length) continue;
    const { a, b } = points[list[0].p] as { a: number; b: number };
    const chain = [a, ...mid, b];
    for (let i = 0; i + 1 < chain.length; i++) copyEdgeAttr(m, a, b, chain[i], chain[i + 1]);
    delete m.edgeAttrs[edgeKey(a, b)];
    for (let i = 0; i + 1 < loose.length; i += 2)
      if (edgeKey(loose[i], loose[i + 1]) === edgeKey(a, b)) {
        const parts: number[] = [];
        for (let j = 0; j + 1 < chain.length; j++) parts.push(chain[j], chain[j + 1]);
        loose = [...loose.slice(0, i), ...parts, ...loose.slice(i + 2)];
        break;
      }
  }
  m.looseEdges = loose;
  const faceFrom = src.faces.map((_, f) => f);
  const cutEdges = new Set<string>();
  let cut = 0;
  for (const w of work) {
    const face = src.faces[w.f];
    const n = face.length;
    const uv = src.uvs?.[w.f] ?? null;
    const outlineUV = (i: number): [number, number] => {
      if (!uv) return [0, 0];
      const p = w.outline[i];
      if (p < 0) return [uv[(-1 - p) * 2], uv[(-1 - p) * 2 + 1]];
      const e = points[p] as { a: number; t: number };
      let k = i;
      while (w.outline[k] >= 0) k--;
      const c = -1 - w.outline[k];
      const d = (c + 1) % n;
      const t = face[c] === e.a ? e.t : 1 - e.t;
      return [uv[c * 2] + (uv[d * 2] - uv[c * 2]) * t, uv[c * 2 + 1] + (uv[d * 2 + 1] - uv[c * 2 + 1]) * t];
    };
    const vertOf = (i: number): number => {
      const p = w.outline[i];
      return p < 0 ? face[-1 - p] : verts[p];
    };
    const vs = w.outline.map((_, i) => vertOf(i));
    const uvs = w.outline.map((_, i) => outlineUV(i));
    const split = w.split;
    if (split && split.loops.length > 1) {
      const view = planeView(face.map((v) => vpos(src, v)))!;
      const inside = (co: Vec3): void => {
        const wts = meanValueWeights(view.pts, view.to(co));
        vs.push(addVertexFrom(m, co, face, wts));
        const q: [number, number] = [0, 0];
        if (uv)
          wts.forEach((x, i) => {
            q[0] += x * uv[i * 2];
            q[1] += x * uv[i * 2 + 1];
          });
        uvs.push(q);
      };
      const spots = [
        ...w.outline.map((p) => pointPos(src, p < 0 ? { at: 'VERT', v: face[-1 - p] } : points[p])),
        ...w.inner.map((p) => pointPos(src, points[p])),
      ];
      for (const p of w.inner) {
        if (!used[p]) {
          vs.push(-1);
          uvs.push([0, 0]);
          continue;
        }
        inside((points[p] as { co: Vec3 }).co);
        verts[p] = vs[vs.length - 1];
      }
      const inUse = new Set(split.used.flat());
      for (const [i, x] of split.added.entries()) {
        const [a, b] = [spots[x.a], spots[x.b]];
        const co: Vec3 = [0, 1, 2].map((k) => a[k] + (b[k] - a[k]) * x.t) as Vec3;
        spots.push(co);
        if (inUse.has(w.outline.length + w.inner.length + i)) inside(co);
        else {
          vs.push(-1);
          uvs.push([0, 0]);
        }
      }
      split.loops.forEach((loop, k) => {
        const l = loop.filter((i) => vs[i] >= 0);
        const lv = l.map((i) => vs[i]);
        const lu = l.flatMap((i) => uvs[i]);
        if (k === 0) {
          m.faces[w.f] = lv;
          if (m.uvs) m.uvs[w.f] = lu;
          return;
        }
        m.faces.push(lv);
        m.faceMaterials.push(src.faceMaterials[w.f] ?? 0);
        m.faceSmooth.push(src.faceSmooth[w.f] ?? false);
        if (m.uvs) m.uvs.push(lu);
        faceFrom.push(w.f);
      });
      cut++;
    } else {
      const l = w.outline.map((_, i) => i).filter((i) => vs[i] >= 0);
      m.faces[w.f] = l.map((i) => vs[i]);
      if (m.uvs) m.uvs[w.f] = l.flatMap((i) => uvs[i]);
    }
    if (split)
      for (const [a, b] of split.used) if (vs[a] >= 0 && vs[b] >= 0) cutEdges.add(edgeKey(vs[a], vs[b]));
  }
  alias.forEach((p, i) => {
    if (p !== i) verts[i] = verts[p];
  });
  // a wire edge between two corners that a cut joined is a face edge now
  if (m.looseEdges.length) pruneEdgeData(m);
  return { mesh: m, verts, cutEdges: [...cutEdges], faceFrom, cut, whole, deadEnds };
}

/** Where a point of a cut is. */
export function pointPos(m: MeshData, p: CutPoint): Vec3 {
  if (p.at === 'FACE') return p.co;
  if (p.at === 'VERT') return vpos(m, p.v);
  const a = vpos(m, p.a);
  const b = vpos(m, p.b);
  return [a[0] + (b[0] - a[0]) * p.t, a[1] + (b[1] - a[1]) * p.t, a[2] + (b[2] - a[2]) * p.t];
}

// ---------------------------------------------------------------------------------- planes through faces

/** Where a plane meets the outline of a face. */
export interface PlaneStop {
  point: CutPoint;
  /** The same for every face that shares the corner or the edge. */
  id: string;
  co: Vec3;
  /** Place along the line in which the plane meets the face. */
  along: number;
}

/**
 * The parts of a face's outline where a plane passes, given the distance of every corner to it (0: on it),
 * as pieces of line that run through the face. `n` is the normal of the plane.
 */
export function planeThroughFace(
  m: MeshData,
  face: readonly number[],
  dist: ArrayLike<number>,
  n: Readonly<Vec3>,
): [PlaneStop, PlaneStop][] {
  const count = face.length;
  let above = 0;
  let below = 0;
  let on = 0;
  for (let i = 0; i < count; i++) {
    const d = dist[face[i]];
    if (d > 0) above++;
    else if (d < 0) below++;
    else on++;
  }
  if (!(above && below) && on < 2) return [];
  if (on === count) return [];
  const pts = face.map((v) => vpos(m, v));
  const stops: PlaneStop[] = [];
  const corner: number[] = [];
  for (let i = 0; i < count; i++) {
    const a = face[i];
    const j = (i + 1) % count;
    const b = face[j];
    if (dist[a] === 0) {
      stops.push({ point: { at: 'VERT', v: a }, id: `${a}`, co: pts[i], along: 0 });
      corner.push(i);
    }
    if ((dist[a] > 0 && dist[b] < 0) || (dist[a] < 0 && dist[b] > 0)) {
      const lo = Math.min(a, b);
      const hi = Math.max(a, b);
      const point: CutPoint = { at: 'EDGE', a: lo, b: hi, t: dist[lo] / (dist[lo] - dist[hi]) };
      stops.push({ point, id: edgeKey(a, b), co: pointPos(m, point), along: 0 });
      corner.push(i + 0.5);
    }
  }
  if (stops.length < 2) return [];
  const view = planeView(pts);
  if (!view) return [];
  const fn = view.normal;
  const L: Vec3 = [fn[1] * n[2] - fn[2] * n[1], fn[2] * n[0] - fn[0] * n[2], fn[0] * n[1] - fn[1] * n[0]];
  const l = Math.hypot(L[0], L[1], L[2]);
  if (l < 1e-9) return [];
  for (const s of stops) s.along = (s.co[0] * L[0] + s.co[1] * L[1] + s.co[2] * L[2]) / l;
  if (stops.length === 2 && above && below) {
    if (stops[0].along > stops[1].along) stops.reverse();
    return [[stops[0], stops[1]]];
  }
  const order = stops.map((_, i) => i).sort((i, j) => stops[i].along - stops[j].along || i - j);
  const out: [PlaneStop, PlaneStop][] = [];
  for (let k = 0; k + 1 < order.length; k++) {
    const p = stops[order[k]];
    const q = stops[order[k + 1]];
    const gap = Math.abs(corner[order[k]] - corner[order[k + 1]]);
    const neighbours = gap === 1 || gap === count - 1;
    if (!(neighbours && p.point.at === 'VERT' && q.point.at === 'VERT')) {
      const c = view.to([(p.co[0] + q.co[0]) / 2, (p.co[1] + q.co[1]) / 2, (p.co[2] + q.co[2]) / 2]);
      if (!insidePolygon(view.pts, c[0], c[1])) continue;
    }
    out.push([p, q]);
  }
  return out;
}

/** Collects the points and pieces of a cut, each place once. */
export class CutLines implements FaceCuts {
  points: CutPoint[] = [];
  pieces = new Map<number, [number, number][]>();
  private readonly ids = new Map<string, number>();

  point(id: string, p: CutPoint): number {
    let i = this.ids.get(id);
    if (i === undefined) {
      i = this.points.length;
      this.points.push(p);
      this.ids.set(id, i);
    }
    return i;
  }

  piece(f: number, a: number, b: number): void {
    if (a === b) return;
    const list = this.pieces.get(f);
    if (!list) this.pieces.set(f, [[a, b]]);
    else if (!list.some(([p, q]) => (p === a && q === b) || (p === b && q === a))) list.push([a, b]);
  }
}

/**
 * The cut of a plane through faces and wire edges (given by their places in `looseEdges`), from the
 * distance of every vertex to it (0: on it) and its normal `n`. `wirePoints` are the points on wires:
 * `cutFaces` has to keep them.
 */
export function linesInPlane(
  m: MeshData,
  faces: readonly number[],
  wires: readonly number[],
  dist: ArrayLike<number>,
  n: Readonly<Vec3>,
): { lines: CutLines; wirePoints: number[] } {
  const lines = new CutLines();
  for (const f of faces)
    for (const [p, q] of planeThroughFace(m, m.faces[f], dist, n))
      lines.piece(f, lines.point(p.id, p.point), lines.point(q.id, q.point));
  const wirePoints: number[] = [];
  for (const i of wires) {
    const a = Math.min(m.looseEdges[i], m.looseEdges[i + 1]);
    const b = Math.max(m.looseEdges[i], m.looseEdges[i + 1]);
    if ((dist[a] > 0 && dist[b] < 0) || (dist[a] < 0 && dist[b] > 0))
      wirePoints.push(lines.point(edgeKey(a, b), { at: 'EDGE', a, b, t: dist[a] / (dist[a] - dist[b]) }));
  }
  return { lines, wirePoints };
}
