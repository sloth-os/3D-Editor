import type { Vec3 } from '../../math/types';
import type { MeshData } from '../types';
import { cloneMesh, edgeKey, parseEdgeKey, pruneEdgeData } from '../types';
import { emptySelection, type MeshSelection, selectedVertexSet, selectionFromEdges } from '../selection';
import { chainSides, edgeChains, selectedEdgeKeys } from './chains';
import type { MeshOpResult } from './types';
import {
  addVertexFrom,
  directedEdgeFaces,
  dkey,
  pushTo,
  requireNonEmpty,
  setVpos,
  UnionFind,
  vpos,
} from './util';

/*
 * Opening a surface along edges: both borders get vertices of their own. `edgeSplit` leaves them where they
 * are, `rip` moves one of them away.
 */

/** Faces at `v`, grouped by whether edges that are not in `cut` join them. */
function groupsAt(m: MeshData, v: number, faces: readonly number[], cut: ReadonlySet<string>): number[][] {
  const uf = new UnionFind(faces.length);
  const byEnd = new Map<number, number>();
  faces.forEach((f, i) => {
    const face = m.faces[f];
    const c = face.indexOf(v);
    for (const x of [face[(c + 1) % face.length], face[(c + face.length - 1) % face.length]]) {
      if (cut.has(edgeKey(v, x))) continue;
      const other = byEnd.get(x);
      if (other === undefined) byEnd.set(x, i);
      else uf.union(other, i);
    }
  });
  const groups = new Map<number, number[]>();
  faces.forEach((f, i) => pushTo(groups, uf.find(i), f));
  return [...groups.values()];
}

/** Gives groups of faces vertices of their own; the first group of each vertex keeps the old one. */
function separate(src: MeshData, own: ReadonlyMap<number, readonly (readonly number[])[]>) {
  const m = cloneMesh(src);
  /** face → vertex → its new vertex */
  const copyOf = new Map<number, Map<number, number>>();
  const copies: { v: number; copy: number; faces: readonly number[] }[] = [];
  for (const [v, groups] of own)
    for (const g of groups) {
      const copy = addVertexFrom(m, vpos(src, v), [v]);
      copies.push({ v, copy, faces: g });
      for (const f of g) {
        let map = copyOf.get(f);
        if (!map) copyOf.set(f, (map = new Map()));
        map.set(v, copy);
      }
    }
  for (const [f, map] of copyOf) {
    const face = src.faces[f];
    m.faces[f] = face.map((v) => map.get(v) ?? v);
    for (let i = 0; i < face.length; i++) {
      const a = face[i];
      const b = face[(i + 1) % face.length];
      const attr = src.edgeAttrs[edgeKey(a, b)];
      if (attr) m.edgeAttrs[edgeKey(map.get(a) ?? a, map.get(b) ?? b)] = { ...attr };
    }
  }
  pruneEdgeData(m);
  return { mesh: m, copies };
}

const facesAround = (m: MeshData, verts: ReadonlySet<number>): Map<number, number[]> => {
  const out = new Map<number, number[]>();
  m.faces.forEach((face, f) => face.forEach((v) => verts.has(v) && pushTo(out, v, f)));
  return out;
};

/** Edge Split: every selected edge inside the surface becomes two edges in the same place. */
export function edgeSplit(src: MeshData, sel: MeshSelection): MeshOpResult & { split: number } {
  const keys = selectedEdgeKeys(src, sel);
  requireNonEmpty(keys.length, 'edges');
  const cut = new Set(keys);
  const verts = new Set(keys.flatMap(parseEdgeKey));
  const own = new Map<number, number[][]>();
  for (const [v, faces] of facesAround(src, verts)) {
    const groups = groupsAt(src, v, faces, cut);
    if (groups.length > 1) own.set(v, groups.slice(1));
  }
  if (!own.size)
    throw new Error(
      'Nothing comes apart: a single edge inside a surface keeps both ends joined. Select two or more edges in a row, or a loop',
    );
  const { mesh, copies } = separate(src, own);
  const edges = new Set(keys);
  const copyAt = new Map<string, number>();
  for (const c of copies) for (const f of c.faces) copyAt.set(`${f}:${c.v}`, c.copy);
  src.faces.forEach((face, f) =>
    face.forEach((a, i) => {
      const b = face[(i + 1) % face.length];
      if (cut.has(edgeKey(a, b)))
        edges.add(edgeKey(copyAt.get(`${f}:${a}`) ?? a, copyAt.get(`${f}:${b}`) ?? b));
    }),
  );
  return { mesh, selection: selectionFromEdges(mesh, edges), split: copies.length };
}

export interface RipOptions {
  /** How far the loose border moves (object space). */
  value: Vec3;
  /** Which border moves: the one on this side (default: the side `value` points to). */
  side?: Vec3;
}

/**
 * Rip: opens the surface along the selected edges, or at single selected vertices, and moves the border on
 * one side. The moved border is selected.
 */
export function rip(src: MeshData, sel: MeshSelection, opts: RipOptions): MeshOpResult & { ripped: number } {
  const keys = selectedEdgeKeys(src, sel);
  const verts = selectedVertexSet(src, sel);
  requireNonEmpty(verts.size, 'vertices or edges');
  const given = opts.side && Math.hypot(...opts.side) > 1e-12 ? opts.side : opts.value;
  const l = Math.hypot(...given);
  if (!(l > 1e-12)) throw new Error('Give value or side: which border comes loose');
  const way: Vec3 = [given[0] / l, given[1] / l, given[2] / l];
  const dmap = directedEdgeFaces(src);
  const around = facesAround(src, verts);
  const own = new Map<number, number[][]>();
  if (keys.length) {
    const cut = new Set(keys);
    for (const chain of edgeChains(keys, 'the edges to rip')) {
      const sides = chainSides(src, chain, dmap);
      let left = 0;
      for (const s of sides) {
        const p = vpos(src, s.v);
        const a = s.left?.target ?? p;
        const b = s.right?.target ?? p;
        for (let k = 0; k < 3; k++) left += (a[k] - b[k]) * way[k];
      }
      for (let i = 0; i < sides.length; i++) {
        const { v } = sides[i];
        const groups = groupsAt(src, v, around.get(v) ?? [], cut);
        if (groups.length < 2) continue;
        const j = (i + 1) % sides.length;
        const h = (i + sides.length - 1) % sides.length;
        // the faces beside the chain's edges on the side that moves
        const beside = [
          [v, sides[j].v],
          [sides[h].v, v],
        ].flatMap(([a, b]) => dmap.get(left >= 0 ? dkey(a, b) : dkey(b, a)) ?? []);
        const moving = groups.filter((g) => g.some((f) => beside.includes(f)));
        if (moving.length && moving.length < groups.length) own.set(v, [moving.flat()]);
      }
    }
    if (!own.size)
      throw new Error(
        'Nothing comes loose: a single edge inside a surface keeps both ends joined. Select two or more edges in a row, or one vertex',
      );
  } else {
    for (const v of verts) {
      const faces = around.get(v) ?? [];
      if (faces.length < 2) continue;
      const p = vpos(src, v);
      let best = -Infinity;
      let pick = -1;
      for (const f of faces) {
        const face = src.faces[f];
        const c = face.indexOf(v);
        let s = 0;
        for (const x of [face[(c + 1) % face.length], face[(c + face.length - 1) % face.length]]) {
          const q = vpos(src, x);
          const d = Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2]) || 1;
          s += ((q[0] - p[0]) * way[0] + (q[1] - p[1]) * way[1] + (q[2] - p[2]) * way[2]) / d;
        }
        if (s > best + 1e-9) {
          best = s;
          pick = f;
        }
      }
      own.set(v, [[pick]]);
    }
    if (!own.size) throw new Error('The selected vertices belong to fewer than two faces: nothing to rip');
  }
  const { mesh, copies } = separate(src, own);
  const selection = emptySelection();
  const copyOf = new Map(copies.map((c) => [c.v, c.copy]));
  for (const c of copies) {
    const p = vpos(src, c.v);
    setVpos(mesh, c.copy, [p[0] + opts.value[0], p[1] + opts.value[1], p[2] + opts.value[2]]);
    selection.verts.add(c.copy);
  }
  for (const k of keys) {
    const [a, b] = parseEdgeKey(k).map((v) => copyOf.get(v) ?? v);
    if (copyOf.size && (selection.verts.has(a) || selection.verts.has(b))) selection.edges.add(edgeKey(a, b));
  }
  return { mesh, selection, ripped: copies.length };
}
