import type { Vec3 } from '../../math/types';
import type { MeshData } from '../types';
import { cloneMesh, edgeKey, parseEdgeKey, pruneEdgeData, vertexCount } from '../types';
import type { MeshSelection } from '../selection';
import { selectionFromFaces } from '../selection';
import { buildTopology } from '../topology';
import type { MeshOpResult } from './types';
import { cutFaces, linesInPlane } from './face-cut';
import {
  addVertexFrom,
  allFaceRecs,
  completeSelection,
  type FaceRec,
  pushTo,
  removeUnusedAmong,
  reverseFace,
  UnionFind,
  vpos,
  writeFaces,
} from './util';

export type SymmetrizeDirection =
  'NEGATIVE_X' | 'POSITIVE_X' | 'NEGATIVE_Y' | 'POSITIVE_Y' | 'NEGATIVE_Z' | 'POSITIVE_Z';

/**
 * The faces in the mirror plane less those that close the source half there: between both halves they
 * would be a wall inside the body.
 */
function withoutCaps(inPlane: readonly FaceRec[], source: readonly FaceRec[]): FaceRec[] {
  const edgesOf = (r: FaceRec): string[] => r.v.map((v, i) => edgeKey(v, r.v[(i + 1) % r.v.length]));
  const half = new Set(source.flatMap(edgesOf));
  const parts = new UnionFind(inPlane.length);
  const at = new Map<string, number[]>();
  inPlane.forEach((r, i) => edgesOf(r).forEach((k) => pushTo(at, k, i)));
  for (const l of at.values()) for (const i of l) parts.union(l[0], i);
  const stands = new Set<number>();
  for (const [k, l] of at) if (l.length === 1 && !half.has(k)) stands.add(parts.find(l[0]));
  return inPlane.filter((_, i) => stands.has(parts.find(i)));
}

/**
 * Symmetrize (Blender Mesh › Symmetrize): the selected faces (all faces when none are selected)
 * are cut at the mirror plane through the object origin, the half on the target side is deleted
 * and replaced by a mirrored copy of the source half (NEGATIVE_X copies −X onto +X, ...).
 * Vertices within `threshold` of the plane are snapped onto it and shared by both halves. A half that is
 * closed in the plane is opened there, so the body is closed without a wall inside.
 */
export function symmetrize(
  src: MeshData,
  sel: MeshSelection,
  direction: SymmetrizeDirection,
  threshold = 1e-4,
): MeshOpResult {
  const axis = direction.endsWith('X') ? 0 : direction.endsWith('Y') ? 1 : 2;
  const sign = direction.startsWith('NEGATIVE') ? -1 : 1;
  const topo = buildTopology(src);
  const s = completeSelection(src, sel, topo);
  const useAll = s.faces.size === 0;
  const inSel = (f: number) => useAll || s.faces.has(f);
  const coord = (v: number) => src.positions[v * 3 + axis] * sign;
  const side = (v: number) => (coord(v) > threshold ? 1 : coord(v) < -threshold ? -1 : 0);
  const touched = new Set<number>();
  for (let f = 0; f < src.faces.length; f++) if (inSel(f)) for (const v of src.faces[f]) touched.add(v);
  const nv = vertexCount(src);
  // (vertices the cut adds lie on selected wires and faces)
  const wireSel = (a: number, b: number) =>
    useAll || ((a >= nv || s.verts.has(a)) && (b >= nv || s.verts.has(b)));
  const wires: number[] = [];
  for (let i = 0; i + 1 < src.looseEdges.length; i += 2)
    if (wireSel(src.looseEdges[i], src.looseEdges[i + 1])) {
      wires.push(i);
      touched.add(src.looseEdges[i]).add(src.looseEdges[i + 1]);
    }
  // Vertices near the plane go onto it, and what crosses it is cut there.
  const snapped = cloneMesh(src);
  for (const v of touched) if (side(v) === 0) snapped.positions[v * 3 + axis] = 0;
  const normal: Vec3 = [0, 0, 0];
  normal[axis] = sign;
  const chosen = src.faces.map((_, f) => f).filter(inSel);
  const dist = Array.from({ length: nv }, (_, v) => (side(v) ? coord(v) : 0));
  const { lines, wirePoints } = linesInPlane(snapped, chosen, wires, dist, normal);
  const { mesh: m, faceFrom } = cutFaces(snapped, lines, wirePoints);
  for (let v = nv; v < vertexCount(m); v++) m.positions[v * 3 + axis] = 0;
  const sideNow = (v: number) => (v < nv ? side(v) : 0);
  const out: FaceRec[] = [];
  const sourceFaces: FaceRec[] = [];
  /** Faces in the mirror plane: there once, without an image. */
  const inPlane: FaceRec[] = [];
  allFaceRecs(m).forEach((rec, f) => {
    if (!inSel(faceFrom[f])) {
      out.push(rec);
      return;
    }
    // (a face that could not be cut goes where most of it is)
    const at = Math.sign(rec.v.reduce((sum, v) => sum + (v < nv ? dist[v] : 0), 0));
    if (at < 0) return;
    (rec.v.some((v) => sideNow(v) !== 0) ? sourceFaces : inPlane).push({ ...rec, sel: true });
  });
  out.push(...sourceFaces, ...withoutCaps(inPlane, sourceFaces));
  // Mirror the source half. With a partial selection, mirrored vertices that land on vertices of
  // the remaining (unselected) geometry on the target side are welded to them.
  const cell = Math.max(threshold * 2, 1e-6);
  const cellKey = (p: readonly number[]) => p.map((x) => Math.floor(x / cell)).join(',');
  const keep = new Map<string, number[]>();
  if (!useAll)
    for (const r of out) {
      if (r.sel) continue;
      for (const v of r.v) if (sideNow(v) < 0) pushTo(keep, cellKey(vpos(m, v)), v);
    }
  const taken = new Set<number>();
  /** The nearest of them, each for one mirrored vertex only: two in the same place would fold a face. */
  const existingAt = (p: readonly number[]): number | undefined => {
    const c = p.map((x) => Math.floor(x / cell));
    let best: number | undefined;
    let least = threshold;
    for (let dx = -1; dx <= 1; dx++)
      for (let dy = -1; dy <= 1; dy++)
        for (let dz = -1; dz <= 1; dz++)
          for (const v of keep.get(`${c[0] + dx},${c[1] + dy},${c[2] + dz}`) ?? []) {
            const q = vpos(m, v);
            const d = Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2]);
            if (d > least || (d === least && best !== undefined) || taken.has(v)) continue;
            least = d;
            best = v;
          }
    if (best !== undefined) taken.add(best);
    return best;
  };
  const mirror = new Map<number, number>();
  const mirrorOf = (v: number): number => {
    if (Math.abs(m.positions[v * 3 + axis]) <= 0) return v;
    let w = mirror.get(v);
    if (w === undefined) {
      const p: [number, number, number] = [
        m.positions[v * 3],
        m.positions[v * 3 + 1],
        m.positions[v * 3 + 2],
      ];
      p[axis] = -p[axis];
      w = existingAt(p) ?? addVertexFrom(m, p, [v]);
      mirror.set(v, w);
    }
    return w;
  };
  for (const r of sourceFaces) {
    out.push(reverseFace({ ...r, v: r.v.map(mirrorOf), uv: r.uv ? r.uv.slice() : null, sel: true }));
  }
  // Wire edges: keep the source half and mirror it.
  const loose: number[] = [];
  for (let i = 0; i + 1 < m.looseEdges.length; i += 2) {
    const a = m.looseEdges[i];
    const b = m.looseEdges[i + 1];
    if (!wireSel(a, b)) {
      loose.push(a, b);
      continue;
    }
    if (sideNow(a) + sideNow(b) < 0) continue;
    loose.push(a, b);
    const ma = mirrorOf(a);
    const mb = mirrorOf(b);
    if (ma !== a || mb !== b) loose.push(ma, mb);
  }
  m.looseEdges = loose;
  // Mirror edge attributes of the source half.
  for (const k of Object.keys(m.edgeAttrs)) {
    const [a, b] = parseEdgeKey(k);
    const ma = mirror.get(a) ?? a;
    const mb = mirror.get(b) ?? b;
    if (ma !== a || mb !== b) m.edgeAttrs[edgeKey(ma, mb)] = { ...m.edgeAttrs[k] };
  }
  const selected = writeFaces(m, out);
  pruneEdgeData(m);
  removeUnusedAmong(m, touched);
  return { mesh: m, selection: selectionFromFaces(m, selected) };
}
