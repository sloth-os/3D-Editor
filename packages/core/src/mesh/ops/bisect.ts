import type { Vec3 } from '../../math/types';
import type { MeshData } from '../types';
import { edgeKey, parseEdgeKey, vertexCount } from '../types';
import { faceNormalRaw } from '../normals';
import { emptySelection, isSelectionEmpty, type MeshSelection, selectedVertexSet } from '../selection';
import type { MeshOpResult } from './types';
import { capOpenings } from './cap';
import { CutLines, cutFaces, planeThroughFace } from './face-cut';
import { type FaceRec, faceRec, removeUnusedAmong, writeFaces } from './util';

export interface BisectOptions {
  /** A point of the plane and its normal (object space). */
  co: Vec3;
  no: Vec3;
  /** Close the opening with faces. */
  fill?: boolean;
  /** Remove what lies behind the plane (against its normal), and what lies in front of it. */
  clearInner?: boolean;
  clearOuter?: boolean;
  /** Vertices this close to the plane count as on it. */
  threshold?: number;
}

export interface BisectResult extends MeshOpResult {
  /** Faces divided, faces that could not be cut cleanly, faces removed, openings closed. */
  cut: number;
  whole: number;
  removed: number;
  closed: number;
  /** Openings that do not close (the mesh is open there) and got no face. */
  open: number;
}

/** Cuts the selected faces (all without a selection) with a plane; the cut is selected. */
export function bisect(src: MeshData, sel: MeshSelection, opts: BisectOptions): BisectResult {
  const len = Math.hypot(opts.no[0], opts.no[1], opts.no[2]);
  if (!(len > 1e-12)) throw new Error('The normal of the plane must not be zero');
  if (opts.clearInner && opts.clearOuter)
    throw new Error('Clearing both sides leaves nothing: choose clear_inner or clear_outer');
  const n: Vec3 = [opts.no[0] / len, opts.no[1] / len, opts.no[2] / len];
  const d0 = n[0] * opts.co[0] + n[1] * opts.co[1] + n[2] * opts.co[2];
  const threshold = Math.max(1e-9, opts.threshold ?? 1e-4);
  const nv = vertexCount(src);
  const all = isSelectionEmpty(sel);
  const inside = all ? null : selectedVertexSet(src, sel);
  const faces: number[] = [];
  for (let f = 0; f < src.faces.length; f++)
    if (all || sel.faces.has(f) || (!sel.faces.size && src.faces[f].every((v) => inside!.has(v))))
      faces.push(f);
  const wire: number[] = [];
  for (let i = 0; i + 1 < src.looseEdges.length; i += 2)
    if (!inside || (inside.has(src.looseEdges[i]) && inside.has(src.looseEdges[i + 1]))) wire.push(i);
  if (!faces.length && !wire.length)
    throw new Error('Select the faces to cut (or nothing, to cut the whole mesh)');

  const distances = (m: MeshData, from: number, into: number[]): number[] => {
    const p = m.positions;
    for (let v = from; v < vertexCount(m); v++) {
      const d = p[v * 3] * n[0] + p[v * 3 + 1] * n[1] + p[v * 3 + 2] * n[2] - d0;
      into[v] = Math.abs(d) <= threshold ? 0 : d;
    }
    return into;
  };
  const dist = distances(src, 0, new Array<number>(nv));
  const lines = new CutLines();
  for (const f of faces)
    for (const [p, q] of planeThroughFace(src, src.faces[f], dist, n))
      lines.piece(f, lines.point(p.id, p.point), lines.point(q.id, q.point));
  const wirePoints: number[] = [];
  for (const i of wire) {
    const a = Math.min(src.looseEdges[i], src.looseEdges[i + 1]);
    const b = Math.max(src.looseEdges[i], src.looseEdges[i + 1]);
    if ((dist[a] > 0 && dist[b] < 0) || (dist[a] < 0 && dist[b] > 0))
      wirePoints.push(lines.point(edgeKey(a, b), { at: 'EDGE', a, b, t: dist[a] / (dist[a] - dist[b]) }));
  }
  const clears = opts.clearInner || opts.clearOuter;
  const touched = new Set<number>();
  for (const f of faces) for (const v of src.faces[f]) touched.add(v);
  for (const i of wire) touched.add(src.looseEdges[i]).add(src.looseEdges[i + 1]);
  let lo = Infinity;
  let hi = -Infinity;
  for (const v of touched) {
    lo = Math.min(lo, dist[v]);
    hi = Math.max(hi, dist[v]);
  }
  if (!lines.pieces.size && !wirePoints.length) {
    const where =
      hi <= 0 ? `it ends ${fmt(-hi)} behind the plane` : `it begins ${fmt(lo)} in front of the plane`;
    if (!clears || (opts.clearOuter ? hi <= 0 : lo >= 0))
      throw new Error(`The plane does not cut the mesh: ${where}. Move plane_co`);
    throw new Error(
      `The whole mesh lies on the side to clear: ${where}. Move plane_co or clear the other side`,
    );
  }

  const c = cutFaces(src, lines, wirePoints);
  const m = c.mesh;
  distances(m, nv, dist);
  for (let i = 0; i < c.verts.length; i++) if (c.verts[i] >= 0) dist[c.verts[i]] = 0;
  const chosen = new Uint8Array(src.faces.length);
  for (const f of faces) chosen[f] = 1;
  /** 1 in front, −1 behind; a face in the plane belongs to the body whose skin it is. */
  const side = (f: number): number => {
    let far = 0;
    for (const v of m.faces[f]) if (Math.abs(dist[v]) > Math.abs(far)) far = dist[v];
    if (far) return Math.sign(far);
    const fn = faceNormalRaw(m, f);
    return fn[0] * n[0] + fn[1] * n[1] + fn[2] * n[2] > 0 ? -1 : 1;
  };
  const gone = opts.clearOuter ? 1 : opts.clearInner ? -1 : 0;
  const recs: FaceRec[] = [];
  const candidates = new Set<number>();
  let removed = 0;
  let cutEdges = c.cutEdges;
  /** Edges of the cut with the direction in which a face of the body that stays runs along them. */
  const bounds = new Map<string, { dir: [number, number]; faces: number; f: number }>();
  const onCut = new Set(cutEdges);
  const bodySide = opts.clearInner ? 1 : -1;
  for (let f = 0; f < m.faces.length; f++) {
    const s = chosen[c.faceFrom[f]] ? side(f) : 0;
    if (gone && s === gone) {
      removed++;
      for (const v of m.faces[f]) candidates.add(v);
      continue;
    }
    recs.push(faceRec(m, f));
    if (!opts.fill || (!gone && s !== bodySide)) continue;
    const face = m.faces[f];
    for (let i = 0; i < face.length; i++) {
      const a = face[i];
      const b = face[(i + 1) % face.length];
      if (dist[a] !== 0 || dist[b] !== 0) continue;
      const k = edgeKey(a, b);
      if (!onCut.has(k)) continue;
      const e = bounds.get(k);
      if (e) e.faces++;
      else bounds.set(k, { dir: [b, a], faces: 1, f });
    }
  }
  let closed = 0;
  let open = 0;
  if (opts.fill) {
    const border = [...bounds.values()].filter((e) => e.faces === 1);
    if (border.length) {
      const normal: Vec3 = bodySide < 0 ? n : [-n[0], -n[1], -n[2]];
      const cap = capOpenings(
        m,
        border.map((e) => e.dir),
        normal,
        border[0].f,
      );
      recs.push(...cap.faces);
      closed = cap.openings;
      open = cap.open;
    }
  }
  if (gone) {
    const kept: number[] = [];
    for (let i = 0; i + 1 < m.looseEdges.length; i += 2) {
      const a = m.looseEdges[i];
      const b = m.looseEdges[i + 1];
      const far = Math.abs(dist[a]) > Math.abs(dist[b]) ? dist[a] : dist[b];
      if (Math.sign(far) === gone && (!inside || a >= nv || b >= nv || (inside.has(a) && inside.has(b)))) {
        candidates.add(a).add(b);
      } else kept.push(a, b);
    }
    m.looseEdges = kept;
    if (all) for (let v = 0; v < nv; v++) if (Math.sign(dist[v]) === gone) candidates.add(v);
  }
  const capped = writeFaces(m, recs);
  const selection = emptySelection();
  let verts = c.verts.filter((v) => v >= 0);
  if (gone) {
    dropEdgeAttrs(m);
    const remap = removeUnusedAmong(m, candidates);
    cutEdges = cutEdges.flatMap((k) => {
      const [a, b] = parseEdgeKey(k).map((v) => remap[v]);
      return a >= 0 && b >= 0 ? [edgeKey(a, b)] : [];
    });
    verts = verts.map((v) => remap[v]).filter((v) => v >= 0);
  }
  for (const v of verts) selection.verts.add(v);
  for (const k of cutEdges) selection.edges.add(k);
  for (const f of capped) selection.faces.add(f);
  return { mesh: m, selection, cut: c.cut, whole: c.whole.length, removed, closed, open };
}

/** Forgets the marks of edges that no face and no wire has any more. */
function dropEdgeAttrs(m: MeshData): void {
  const marks = Object.keys(m.edgeAttrs);
  if (!marks.length) return;
  const there = new Set<string>();
  for (const f of m.faces) for (let i = 0; i < f.length; i++) there.add(edgeKey(f[i], f[(i + 1) % f.length]));
  for (let i = 0; i + 1 < m.looseEdges.length; i += 2)
    there.add(edgeKey(m.looseEdges[i], m.looseEdges[i + 1]));
  for (const k of marks) if (!there.has(k)) delete m.edgeAttrs[k];
}

const fmt = (x: number): string => String(Math.round(x * 10000) / 10000);
