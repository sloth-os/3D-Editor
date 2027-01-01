import type { Vec3 } from '../../math/types';
import type { MeshData } from '../types';
import { edgeKey, parseEdgeKey, vertexCount } from '../types';
import {
  cloneSelection,
  type MeshSelection,
  type SelectMode,
  selectedVertexSet,
  selectionFromEdges,
  selectionFromFaces,
  selectionFromVerts,
} from '../selection';
import { buildTopology, type Topology } from '../topology';
import { computeVertexNormals, faceArea, faceCenter, faceNormal } from '../normals';
import { edgeChains } from './chains';
import { completeSelection, pushTo, requireNonEmpty, selectedFaceList, UnionFind, vpos } from './util';

/*
 * Finding elements: like the selected ones, on the way between two, around or inside a loop, every nth,
 * along sharp edges, on a flat part, beside a plane.
 */

export type SimilarType =
  | 'NORMAL'
  | 'FACE'
  | 'EDGE'
  | 'LENGTH'
  | 'DIR'
  | 'FACE_ANGLE'
  | 'CREASE'
  | 'SEAM'
  | 'SHARP'
  | 'MATERIAL'
  | 'AREA'
  | 'SIDES'
  | 'PERIMETER'
  | 'COPLANAR'
  | 'SMOOTH';

/** What can be compared in each select mode; the first is taken when none is named. */
export const SIMILAR_TYPES: Readonly<Record<SelectMode, readonly SimilarType[]>> = {
  VERT: ['NORMAL', 'FACE', 'EDGE'],
  EDGE: ['LENGTH', 'DIR', 'FACE', 'FACE_ANGLE', 'CREASE', 'SEAM', 'SHARP'],
  FACE: ['MATERIAL', 'AREA', 'SIDES', 'PERIMETER', 'NORMAL', 'COPLANAR', 'SMOOTH'],
};

const dot = (a: Readonly<Vec3>, b: Readonly<Vec3>): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const angle = (a: Vec3, b: Vec3): number => Math.acos(Math.max(-1, Math.min(1, dot(a, b))));

/** Selects what is like one of the selected elements. Lengths, areas: within the share `threshold`. */
export function selectSimilar(
  m: MeshData,
  sel: MeshSelection,
  mode: SelectMode,
  opts: { type?: SimilarType; compare?: 'EQUAL' | 'GREATER' | 'LESS'; threshold?: number } = {},
): MeshSelection {
  const type = opts.type ?? SIMILAR_TYPES[mode][0];
  if (!SIMILAR_TYPES[mode].includes(type))
    throw new Error(`${type} cannot be compared in ${mode} mode: use ${SIMILAR_TYPES[mode].join(', ')}`);
  const compare = opts.compare ?? 'EQUAL';
  const threshold = opts.threshold ?? 0.01;
  const topo = buildTopology(m);
  const s = completeSelection(m, sel, topo);
  const ids = (count: number): number[] => Array.from({ length: count }, (_, i) => i);
  /** The ids whose number is like that of one of the chosen. */
  const likeNumber = (count: number, chosen: number[], value: (i: number) => number, slack = threshold) => {
    const spans = chosen
      .map(value)
      .map((b): [number, number] => {
        const s = slack * Math.max(Math.abs(b), 1e-9) + 1e-9;
        return [compare === 'LESS' ? -Infinity : b - s, compare === 'GREATER' ? Infinity : b + s];
      })
      .sort((a, b) => a[0] - b[0]);
    // spans that overlap as one: then a number is in the last that begins before it, or in none
    const joined: [number, number][] = [];
    for (const [a, b] of spans) {
      const last = joined[joined.length - 1];
      if (last && a <= last[1]) last[1] = Math.max(last[1], b);
      else joined.push([a, b]);
    }
    return ids(count).filter((i) => {
      const x = value(i);
      let [lo, hi] = [0, joined.length];
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (joined[mid][0] <= x) lo = mid + 1;
        else hi = mid;
      }
      return lo > 0 && x <= joined[lo - 1][1];
    });
  };
  /** The ids whose direction is like that of one of the chosen (a threshold of 1 is half a turn). */
  const likeDirection = (
    count: number,
    chosen: number[],
    value: (i: number) => Vec3,
    also: (i: number, c: number) => boolean = () => true,
  ) => {
    const least = threshold >= 1 ? -2 : Math.cos(threshold * Math.PI + 1e-6);
    const wanted = chosen.map((c) => ({ c, d: value(c) }));
    const own = new Set(chosen);
    return ids(count).filter((i) => {
      if (own.has(i)) return true;
      const x = value(i);
      return wanted.some((w) => dot(x, w.d) >= least && also(i, w.c));
    });
  };
  if (mode === 'VERT') {
    const chosen = [...s.verts];
    requireNonEmpty(chosen.length, 'vertices');
    const n = vertexCount(m);
    if (type === 'NORMAL') {
      const nr = computeVertexNormals(m);
      const at = (v: number): Vec3 => [nr[v * 3], nr[v * 3 + 1], nr[v * 3 + 2]];
      return selectionFromVerts(m, likeDirection(n, chosen, at), topo);
    }
    const of = type === 'FACE' ? topo.vertFaces : topo.vertEdges;
    return selectionFromVerts(
      m,
      likeNumber(n, chosen, (v) => of[v].length),
      topo,
    );
  }
  if (mode === 'EDGE') {
    const chosen = topo.edges.map((_, e) => e).filter((e) => s.edges.has(edgeKey(...topo.edges[e])));
    requireNonEmpty(chosen.length, 'edges');
    const vec = (e: number): Vec3 => {
      const [a, b] = topo.edges[e].map((v) => vpos(m, v));
      return [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    };
    const attr = (e: number) => m.edgeAttrs[edgeKey(...topo.edges[e])];
    const n = topo.edges.length;
    let found: number[];
    if (type === 'DIR') {
      const unit = (e: number): Vec3 => {
        const d = vec(e);
        const l = Math.hypot(...d) || 1;
        return [d[0] / l, d[1] / l, d[2] / l];
      };
      // an edge has no front: against the way of a chosen one is along it too
      const back = (e: number): Vec3 => unit(e).map((x) => -x) as Vec3;
      const along = likeDirection(2 * n, chosen, (e) => (e < n ? unit(e) : back(e - n)));
      found = [...new Set(along.map((e) => e % n))];
    } else {
      const value = (e: number): number => {
        if (type === 'LENGTH') return Math.hypot(...vec(e));
        if (type === 'FACE') return topo.edgeFaces[e].length;
        if (type === 'CREASE') return attr(e)?.crease ?? 0;
        if (type === 'SEAM') return attr(e)?.seam ? 1 : 0;
        if (type === 'SHARP') return attr(e)?.sharp ? 1 : 0;
        const [f, g] = topo.edgeFaces[e];
        return g === undefined ? 0 : angle(faceNormal(m, f), faceNormal(m, g));
      };
      found = likeNumber(n, chosen, value);
    }
    return selectionFromEdges(
      m,
      found.map((e) => edgeKey(...topo.edges[e])),
      topo,
    );
  }
  const chosen = selectedFaceList(m, s);
  requireNonEmpty(chosen.length, 'faces');
  const n = m.faces.length;
  if (type === 'NORMAL')
    return selectionFromFaces(
      m,
      likeDirection(n, chosen, (f) => faceNormal(m, f)),
    );
  if (type === 'COPLANAR') {
    const size = m.positions.reduce((s, x) => Math.max(s, Math.abs(x)), 1e-9);
    const normals = m.faces.map((_, f) => faceNormal(m, f));
    const heights = normals.map((u, f) => dot(u, faceCenter(m, f)));
    return selectionFromFaces(
      m,
      likeDirection(
        n,
        chosen,
        (f) => normals[f],
        (f, c) => Math.abs(heights[f] - heights[c]) <= threshold * size,
      ),
    );
  }
  const value = (f: number): number => {
    const face = m.faces[f];
    if (type === 'MATERIAL') return m.faceMaterials[f] ?? 0;
    if (type === 'SIDES') return face.length;
    if (type === 'SMOOTH') return m.faceSmooth[f] ? 1 : 0;
    if (type === 'AREA') return faceArea(m, f);
    let l = 0;
    face.forEach((v, i) => {
      const [a, b] = [vpos(m, v), vpos(m, face[(i + 1) % face.length])];
      l += Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
    });
    return l;
  };
  const exact = type === 'MATERIAL' || type === 'SIDES' || type === 'SMOOTH';
  return selectionFromFaces(m, likeNumber(n, chosen, value, exact ? 0 : threshold));
}

/** Shortest way in a graph from one node to another, or null. */
function shortestWay(
  from: number,
  to: number,
  next: (v: number) => { to: number; cost: number }[],
): number[] | null {
  const cost = new Map([[from, 0]]);
  const back = new Map<number, number>();
  // a binary heap of [cost, node]
  const heap: [number, number][] = [[0, from]];
  const less = (a: [number, number], b: [number, number]): boolean =>
    a[0] < b[0] || (a[0] === b[0] && a[1] < b[1]);
  const pop = (): [number, number] => {
    const top = heap[0];
    const last = heap.pop()!;
    if (heap.length) {
      heap[0] = last;
      for (let i = 0; ;) {
        let k = i;
        for (const c of [2 * i + 1, 2 * i + 2]) if (c < heap.length && less(heap[c], heap[k])) k = c;
        if (k === i) break;
        [heap[i], heap[k]] = [heap[k], heap[i]];
        i = k;
      }
    }
    return top;
  };
  while (heap.length) {
    const [c, v] = pop();
    if (c > cost.get(v)!) continue;
    if (v === to) {
      const way = [to];
      for (let x = to; x !== from;) way.push((x = back.get(x)!));
      return way.reverse();
    }
    for (const e of next(v)) {
      const d = c + e.cost;
      if (d < (cost.get(e.to) ?? Infinity) - 1e-12) {
        cost.set(e.to, d);
        back.set(e.to, v);
        heap.push([d, e.to]);
        for (let i = heap.length - 1; i > 0;) {
          const p = (i - 1) >> 1;
          if (!less(heap[i], heap[p])) break;
          [heap[i], heap[p]] = [heap[p], heap[i]];
          i = p;
        }
      }
    }
  }
  return null;
}

/** Selects the shortest way between two selected elements, by length or by the number of steps. */
export function shortestPathSelect(
  m: MeshData,
  sel: MeshSelection,
  mode: SelectMode,
  opts: { ends?: [number, number]; topology?: boolean } = {},
): MeshSelection {
  const topo = buildTopology(m);
  const step = (a: Vec3, b: Vec3): number =>
    opts.topology ? 1 : Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  const none = 'No way joins the two: they belong to separate parts';
  if (mode === 'FACE') {
    const ends = opts.ends ?? (selectedFaceList(m, sel) as [number, number]);
    if (ends.length !== 2)
      throw new Error(`Select exactly two faces (${ends.length} are selected), or name them`);
    const way = shortestWay(ends[0], ends[1], (f) =>
      topo.faceEdges[f].flatMap((e) =>
        topo.edgeFaces[e]
          .filter((g) => g !== f)
          .map((g) => ({ to: g, cost: step(faceCenter(m, f), faceCenter(m, g)) })),
      ),
    );
    if (!way) throw new Error(none);
    return selectionFromFaces(m, [...sel.faces, ...way]);
  }
  let ends = opts.ends as number[] | undefined;
  if (!ends) {
    ends = [...selectedVertexSet(m, sel)];
    if (ends.length !== 2 && sel.edges.size === 2) {
      // two edges: their nearest ends
      const [a, b] = [...sel.edges].map(parseEdgeKey);
      const pairs = a.flatMap((x) => b.map((y) => ({ x, y, d: step(vpos(m, x), vpos(m, y)) })));
      const near = pairs.sort((p, q) => p.d - q.d)[0];
      ends = [near.x, near.y];
    }
  }
  if (ends.length !== 2)
    throw new Error(`Select exactly two vertices (${ends.length} are selected), or name them`);
  const way = shortestWay(ends[0], ends[1], (v) =>
    topo.vertEdges[v].map((e) => {
      const w = topo.edges[e][0] + topo.edges[e][1] - v;
      return { to: w, cost: step(vpos(m, v), vpos(m, w)) };
    }),
  );
  if (!way) throw new Error(none);
  const edges = way.slice(1).map((v, i) => edgeKey(way[i], v));
  const out = selectionFromEdges(m, [...sel.edges, ...edges], topo);
  for (const v of way) out.verts.add(v);
  return out;
}

/** The border around the selected faces. */
export function regionToLoop(
  m: MeshData,
  sel: MeshSelection,
  topo: Topology = buildTopology(m),
): MeshSelection {
  const s = completeSelection(m, sel, topo);
  requireNonEmpty(s.faces.size, 'faces');
  const keys: string[] = [];
  topo.edges.forEach((e, i) => {
    const n = topo.edgeFaces[i].filter((f) => s.faces.has(f)).length;
    if (n > 0 && (n < topo.edgeFaces[i].length || topo.edgeFaces[i].length === 1)) keys.push(edgeKey(...e));
  });
  if (!keys.length) throw new Error('The selected faces form a closed body: it has no border');
  return { ...selectionFromEdges(m, keys, topo), faces: new Set() };
}

/**
 * The faces on the smaller side of the selected loops (the larger with `bigger`), in every connected body
 * by itself: a loop around one cup does not select the cup beside it.
 */
export function loopToRegion(m: MeshData, sel: MeshSelection, bigger = false): MeshSelection {
  requireNonEmpty(sel.edges.size, 'edges');
  const topo = buildTopology(m);
  const part = new Array<number>(m.faces.length).fill(-1);
  const sizes: number[] = [];
  for (let f = 0; f < m.faces.length; f++) {
    if (part[f] >= 0) continue;
    const line = [f];
    part[f] = sizes.length;
    for (const g of line)
      for (const e of topo.faceEdges[g]) {
        if (sel.edges.has(edgeKey(...topo.edges[e]))) continue;
        for (const h of topo.edgeFaces[e])
          if (part[h] < 0) {
            part[h] = sizes.length;
            line.push(h);
          }
      }
    sizes.push(line.length);
  }
  // the parts that meet at the loops belong to one body
  const bodies = new UnionFind(sizes.length);
  for (const k of sel.edges) {
    const e = topo.edgeIndex.get(k);
    const faces = e === undefined ? [] : topo.edgeFaces[e];
    for (const f of faces) bodies.union(part[faces[0]], part[f]);
  }
  const body = new Map<number, number[]>();
  sizes.forEach((_, i) => pushTo(body, bodies.find(i), i));
  const chosen = new Set<number>();
  for (const parts of body.values()) {
    if (parts.length < 2) continue;
    parts.sort((a, b) => sizes[a] - sizes[b] || a - b);
    // everything but the largest part, or only that
    for (const i of bigger ? parts.slice(-1) : parts.slice(0, -1)) chosen.add(i);
  }
  if (!chosen.size) throw new Error('The selected edges do not close around faces: select a whole loop');
  return selectionFromFaces(
    m,
    part.map((_, f) => f).filter((f) => chosen.has(part[f])),
  );
}

/** Thins out the selection in a rhythm: `nth` elements stay, the next `skip` go. */
export function selectNth(
  m: MeshData,
  sel: MeshSelection,
  mode: SelectMode,
  opts: { skip?: number; nth?: number; offset?: number } = {},
): MeshSelection {
  const stay = Math.max(1, Math.floor(opts.nth ?? 1));
  const skip = Math.max(1, Math.floor(opts.skip ?? 1));
  const keep = (i: number): boolean => {
    const k = i + Math.floor(opts.offset ?? 0);
    return ((k % (stay + skip)) + stay + skip) % (stay + skip) < stay;
  };
  if (mode === 'FACE') {
    // along the strip or patch: from the first face to its neighbours
    const topo = buildTopology(m);
    const depth = new Map<number, number>();
    for (const start of selectedFaceList(m, sel)) {
      if (depth.has(start)) continue;
      depth.set(start, 0);
      const line = [start];
      for (const f of line)
        for (const e of topo.faceEdges[f])
          for (const g of topo.edgeFaces[e])
            if (sel.faces.has(g) && !depth.has(g)) {
              depth.set(g, depth.get(f)! + 1);
              line.push(g);
            }
    }
    requireNonEmpty(depth.size, 'faces');
    return selectionFromFaces(
      m,
      [...depth].filter(([, d]) => keep(d)).map(([f]) => f),
    );
  }
  requireNonEmpty(sel.edges.size, 'edges in a row');
  const chains = edgeChains(sel.edges, 'the selection');
  if (mode === 'VERT') {
    const out = selectionFromVerts(
      m,
      chains.flatMap((c) => c.verts.filter((_, i) => keep(i))),
    );
    return out;
  }
  return selectionFromEdges(
    m,
    chains.flatMap((c) =>
      c.verts.flatMap((v, i) => {
        const w = c.verts[i + 1] ?? (c.closed ? c.verts[0] : undefined);
        return w !== undefined && keep(i) ? [edgeKey(v, w)] : [];
      }),
    ),
  );
}

/** Edges where the surface turns by more than `sharpness` (radians). */
export function selectSharpEdges(m: MeshData, sharpness: number): MeshSelection {
  const topo = buildTopology(m);
  const normals = m.faces.map((_, f) => faceNormal(m, f));
  const keys = topo.edges.flatMap((e, i) => {
    const [f, g] = topo.edgeFaces[i];
    return g !== undefined && angle(normals[f], normals[g]) > sharpness ? [edgeKey(...e)] : [];
  });
  return selectionFromEdges(m, keys, topo);
}

/** Grows the selected faces over neighbours that turn by less than `sharpness` (radians). */
export function selectLinkedFlat(m: MeshData, sel: MeshSelection, sharpness: number): MeshSelection {
  const stack = selectedFaceList(m, sel);
  requireNonEmpty(stack.length, 'faces');
  const topo = buildTopology(m);
  const normals = m.faces.map((_, f) => faceNormal(m, f));
  const seen = new Set(stack);
  while (stack.length) {
    const f = stack.pop()!;
    for (const e of topo.faceEdges[f])
      for (const g of topo.edgeFaces[e])
        if (!seen.has(g) && angle(normals[f], normals[g]) < sharpness) {
          seen.add(g);
          stack.push(g);
        }
  }
  return selectionFromFaces(m, seen);
}

/** Vertices on one side of a selected one along an axis; `at` gives the place of a vertex along it. */
export function selectAxisSide(
  m: MeshData,
  sel: MeshSelection,
  at: (p: Vec3) => number,
  opts: { sign: 'POS' | 'NEG' | 'ALIGN'; threshold: number; from?: number },
): MeshSelection {
  const verts = [...selectedVertexSet(m, sel)];
  if (opts.from === undefined) requireNonEmpty(verts.length, 'vertices');
  const values = verts.map((v) => at(vpos(m, v)));
  const line =
    opts.from ??
    values.reduce(
      (a, b) => (opts.sign === 'NEG' ? Math.max(a, b) : Math.min(a, b)),
      opts.sign === 'NEG' ? -Infinity : Infinity,
    );
  const found: number[] = [];
  for (let v = 0; v < vertexCount(m); v++) {
    const d = at(vpos(m, v)) - line;
    if (
      opts.sign === 'POS'
        ? d >= -opts.threshold
        : opts.sign === 'NEG'
          ? d <= opts.threshold
          : Math.abs(d) <= opts.threshold
    )
      found.push(v);
  }
  return selectionFromVerts(m, found);
}

export type SidesCompare = 'LESS' | 'EQUAL' | 'GREATER' | 'NOTEQUAL';

/** Faces by their number of corners. */
export function selectFacesBySides(
  m: MeshData,
  sel: MeshSelection,
  opts: { number: number; type: SidesCompare; extend: boolean },
): MeshSelection {
  const n = opts.number;
  const is: Record<SidesCompare, (k: number) => boolean> = {
    LESS: (k) => k < n,
    EQUAL: (k) => k === n,
    GREATER: (k) => k > n,
    NOTEQUAL: (k) => k !== n,
  };
  const found = m.faces.map((_, f) => f).filter((f) => is[opts.type](m.faces[f].length));
  return selectionFromFaces(m, opts.extend ? [...cloneSelection(sel).faces, ...found] : found);
}
