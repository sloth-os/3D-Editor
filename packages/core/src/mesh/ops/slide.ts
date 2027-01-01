import type { Vec3 } from '../../math/types';
import type { MeshData } from '../types';
import { cloneMesh } from '../types';
import { emptySelection, type MeshSelection, selectedVertexSet } from '../selection';
import { buildTopology } from '../topology';
import {
  chainSides,
  type ChainSide,
  type ChainVertex,
  edgeChains,
  positiveSide,
  selectedEdgeKeys,
} from './chains';
import { CutLines, cutFaces } from './face-cut';
import { meanValueWeights, planeView } from './planar';
import type { MeshOpResult } from './types';
import { directedEdgeFaces, dkey, faceRec, requireNonEmpty, setVpos, uvFrame, vpos } from './util';

/*
 * Sliding: edges and vertices move along the edges beside them, so the shape stays and only the lines on it
 * move. The texture stays in its place.
 */

/** Where a vertex goes: along the edge to `end`, or over a face. */
export interface VertexMove {
  to: Vec3;
  end: number;
  /** Share of the way to `end` (below 0: away from it). */
  t: number;
  face: number;
}

/** Moves vertices over the surface; with `correctUV` the texture keeps its place on it. */
export function moveOverSurface(
  src: MeshData,
  moves: ReadonlyMap<number, VertexMove>,
  correctUV: boolean,
): MeshData {
  const m = cloneMesh(src);
  for (const [v, mv] of moves) setVpos(m, v, mv.to);
  if (!correctUV || !src.uvs || !m.uvs) return m;
  const around = new Map<number, [number, number][]>();
  src.faces.forEach((face, f) =>
    face.forEach((v, c) => {
      if (!moves.has(v)) return;
      const l = around.get(v);
      if (l) l.push([f, c]);
      else around.set(v, [[f, c]]);
    }),
  );
  for (const [v, mv] of moves) {
    const at = around.get(v) ?? [];
    /** The texture at the new place, as the faces it moves over have it, with what they have at the old. */
    const over: { old: [number, number]; now: [number, number] }[] = [];
    const later: [number, number][] = [];
    for (const [f, c] of at) {
      const uv = src.uvs[f];
      const old: [number, number] = [uv[c * 2], uv[c * 2 + 1]];
      const face = src.faces[f];
      const e = mv.end >= 0 ? face.indexOf(mv.end) : -1;
      const n = face.length;
      let now: [number, number] | null = null;
      if (e >= 0 && ((e + 1) % n === c || (c + 1) % n === e))
        now = [old[0] + (uv[e * 2] - old[0]) * mv.t, old[1] + (uv[e * 2 + 1] - old[1]) * mv.t];
      else if (f === mv.face) {
        const view = planeView(face.map((x) => vpos(src, x)));
        if (view) {
          const w = meanValueWeights(view.pts, view.to(mv.to));
          now = [0, 0];
          for (let i = 0; i < n; i++) {
            now[0] += w[i] * uv[i * 2];
            now[1] += w[i] * uv[i * 2 + 1];
          }
        }
      }
      if (!now) {
        later.push([f, c]);
        continue;
      }
      over.push({ old, now });
      m.uvs[f][c * 2] = now[0];
      m.uvs[f][c * 2 + 1] = now[1];
    }
    for (const [f, c] of later) {
      const uv = src.uvs[f];
      const same = over.find((o) => Math.hypot(o.old[0] - uv[c * 2], o.old[1] - uv[c * 2 + 1]) < 1e-6);
      const now = same
        ? same.now
        : (uvFrame(src, faceRec(src, f))?.at(mv.to, c) ?? [uv[c * 2], uv[c * 2 + 1]]);
      m.uvs[f][c * 2] = now[0];
      m.uvs[f][c * 2 + 1] = now[1];
    }
  }
  return m;
}

export interface EdgeSlideOptions {
  /** −1…1: how far, as a share of the way to the next edges on each side. */
  value: number;
  /** Keep one distance to the neighbouring loop all along, instead of the same share. */
  even?: boolean;
  /** With `even`: measure from the other side. */
  flipped?: boolean;
  /** Do not go beyond the next edges. */
  clamp?: boolean;
  correctUV?: boolean;
}

export interface SlideResult extends MeshOpResult {
  /** Vertices moved, chains moved. */
  moved: number;
  chains: number;
  /** The direction of a positive value (mean over the first chain), or outwards for a flat loop. */
  towards: Vec3;
  outwards: boolean;
}

const lerp = (a: Vec3, b: Vec3, t: number): Vec3 => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
  a[2] + (b[2] - a[2]) * t,
];
const gap = (a: Vec3, b: Vec3): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/** Slides the selected edges along the faces beside them. */
export function edgeSlide(src: MeshData, sel: MeshSelection, opts: EdgeSlideOptions): SlideResult {
  const keys = selectedEdgeKeys(src, sel);
  requireNonEmpty(keys.length, 'edges');
  const chains = edgeChains(keys, 'the edges to slide');
  const dmap = directedEdgeFaces(src);
  const clamp = opts.clamp ?? true;
  const value = clamp ? Math.max(-1, Math.min(1, opts.value)) : opts.value;
  const moves = new Map<number, VertexMove>();
  let first: ReturnType<typeof positiveSide> | null = null;
  let distance: number | null = null;
  for (const chain of chains) {
    const sides = chainSides(src, chain, dmap);
    const pos = positiveSide(src, sides);
    first ??= pos;
    for (const s of sides) {
      const plus = pos.left ? s.left : s.right;
      const minus = pos.left ? s.right : s.left;
      const p = vpos(src, s.v);
      let mv: VertexMove | null = null;
      if (opts.even && plus && minus) {
        // one way from the end of the one side over the vertex to the end of the other
        const from = opts.flipped ? plus : minus;
        const onto = opts.flipped ? minus : plus;
        const a = gap(from.target, p);
        const b = gap(p, onto.target);
        const share = ((opts.flipped ? -value : value) + 1) / 2;
        distance ??= value === 0 ? a : share <= 0.5 ? a * share * 2 : a + b * (share * 2 - 1);
        const d = clamp ? Math.min(distance, a + b) : distance;
        mv = d <= a ? along(p, from, 1 - d / (a || 1)) : along(p, onto, (d - a) / (b || 1));
      } else {
        const side = value >= 0 ? plus : minus;
        const other = value >= 0 ? minus : plus;
        if (side) mv = along(p, side, Math.abs(value));
        else if (other && !clamp) mv = along(p, other, -Math.abs(value));
      }
      if (mv && gap(mv.to, p) > 0) moves.set(s.v, mv);
    }
  }
  const mesh = moveOverSurface(src, moves, opts.correctUV ?? true);
  return {
    mesh,
    selection: sel,
    moved: moves.size,
    chains: chains.length,
    towards: first!.towards,
    outwards: first!.outwards,
  };
}

function along(p: Vec3, side: ChainSide, t: number): VertexMove {
  return { to: lerp(p, side.target, t), end: side.end, t, face: side.over };
}

export interface VertSlideOptions {
  /** −1…1: share of the way along the edge. */
  value: number;
  /** The way a positive value goes: every vertex takes its edge that points most this way. */
  direction: Vec3;
  /** Move all by the same distance: the share of the shortest edge. */
  even?: boolean;
  clamp?: boolean;
  correctUV?: boolean;
}

/** Slides every selected vertex along one of its edges. */
export function vertSlide(
  src: MeshData,
  sel: MeshSelection,
  opts: VertSlideOptions,
): MeshOpResult & { moved: number } {
  const verts = selectedVertexSet(src, sel);
  requireNonEmpty(verts.size, 'vertices');
  const l = Math.hypot(...opts.direction);
  if (!(l > 1e-12)) throw new Error('The direction must not be zero');
  const sign = opts.value < 0 ? -1 : 1;
  const topo = buildTopology(src);
  const chosen: { v: number; p: Vec3; end: number; q: Vec3; len: number }[] = [];
  for (const v of verts) {
    const p = vpos(src, v);
    const ends = (topo.vertEdges[v] ?? []).map((e) => topo.edges[e][0] + topo.edges[e][1] - v);
    const free = ends.filter((x) => !verts.has(x));
    let best = 1e-6;
    let pick: (typeof chosen)[0] | null = null;
    for (const x of free.length ? free : ends) {
      const q = vpos(src, x);
      const len = gap(p, q);
      const d = [q[0] - p[0], q[1] - p[1], q[2] - p[2]];
      const s =
        (sign * (d[0] * opts.direction[0] + d[1] * opts.direction[1] + d[2] * opts.direction[2])) /
        (len * l || 1);
      if (s > best + 1e-9) {
        best = s;
        pick = { v, p, end: x, q, len };
      }
    }
    if (pick) chosen.push(pick);
  }
  if (!chosen.length)
    throw new Error('No edge of the selected vertices points that way: choose another direction or value');
  const shortest = chosen.reduce((s, c) => Math.min(s, c.len), Infinity);
  const amount = (opts.clamp ?? true) ? Math.min(1, Math.abs(opts.value)) : Math.abs(opts.value);
  const moves = new Map<number, VertexMove>();
  for (const c of chosen) {
    const t = opts.even ? (amount * shortest) / (c.len || 1) : amount;
    moves.set(c.v, { to: lerp(c.p, c.q, t), end: c.end, t, face: -1 });
  }
  return { mesh: moveOverSurface(src, moves, opts.correctUV ?? true), selection: sel, moved: moves.size };
}

export interface OffsetLoopsOptions {
  /** 0…1: share of the way from the edges to the next ones. */
  value: number;
  /** Instead of a share: the same distance on every edge, in the units of `measure`. */
  distance?: number;
  /** Length of a way in object space (default: as it is). */
  measure?: (way: Vec3) => number;
}

/** Adds an edge loop on both sides of the selected edges. */
export function offsetEdgeLoops(
  src: MeshData,
  sel: MeshSelection,
  opts: OffsetLoopsOptions,
): MeshOpResult & { cut: number; whole: number } {
  const keys = selectedEdgeKeys(src, sel);
  requireNonEmpty(keys.length, 'edges');
  const selected = new Set(keys);
  const dmap = directedEdgeFaces(src);
  const cuts = new CutLines();
  const measure = opts.measure ?? ((w: Vec3) => Math.hypot(w[0], w[1], w[2]));
  const share = (a: Vec3, b: Vec3): number => {
    const way = opts.distance === undefined ? 0 : measure([b[0] - a[0], b[1] - a[1], b[2] - a[2]]);
    const t = opts.distance === undefined ? opts.value : opts.distance / (way || 1);
    return Math.min(0.999, Math.max(0.001, t));
  };
  const overFace = (s: ChainVertex, side: ChainSide, tag: string): number => {
    const p = vpos(src, s.v);
    const co = side.corner
      ? side.corner.reduce((q, w) => {
          const t = share([0, 0, 0], w);
          return [q[0] + w[0] * t, q[1] + w[1] * t, q[2] + w[2] * t];
        }, p)
      : lerp(p, side.target, Math.min(0.9, share(p, side.target)));
    return cuts.point(`${tag}${s.v}`, { at: 'FACE', co });
  };
  /** The points beside a vertex on one side, in the order of the chain. */
  const stops = (s: ChainVertex, side: ChainSide, tag: string): number[] => {
    const p = vpos(src, s.v);
    if (!side.ends.length) return [overFace(s, side, tag)];
    return side.ends.map((x) => {
      // an edge between two selected loops is shared by both: no more than half of it for each
      const t = Math.min(share(p, vpos(src, x)), inLoop.has(x) ? 0.49 : 1);
      return cuts.point(`${s.v}>${x}`, { at: 'EDGE', a: s.v, b: x, t });
    });
  };
  const inLoop = new Set(keys.flatMap((k) => k.split(',').map(Number)));
  for (const chain of edgeChains(keys, 'the edges')) {
    const sides = chainSides(src, chain, dmap);
    const n = sides.length;
    for (const which of ['left', 'right'] as const) {
      const at = sides.map((s) => {
        const side = s[which];
        return side && stops(s, side, which);
      });
      sides.forEach((s, i) => {
        // across the faces between the edges at one vertex
        const side = s[which];
        const own = at[i];
        if (side && own && side.ends.length > 1)
          for (let k = 0; k + 1 < own.length; k++) {
            const f =
              which === 'left' ? dmap.get(dkey(side.ends[k], s.v)) : dmap.get(dkey(s.v, side.ends[k]));
            if (f === undefined) continue;
            if (f !== side.over) {
              cuts.piece(f, own[k], own[k + 1]);
              continue;
            }
            const corner = overFace(s, side, which);
            cuts.piece(f, own[k], corner);
            cuts.piece(f, corner, own[k + 1]);
          }
        const j = i + 1 < n ? i + 1 : chain.closed ? 0 : -1;
        const to = j < 0 ? null : at[j];
        if (!own || !to) return;
        const w = sides[j].v;
        const f = which === 'left' ? dmap.get(dkey(s.v, w)) : dmap.get(dkey(w, s.v));
        if (f !== undefined) cuts.piece(f, own[own.length - 1], to[0]);
      });
    }
  }
  const c = cutFaces(src, cuts);
  if (!c.cut) throw new Error('No loop fits beside the selected edges');
  const selection = emptySelection();
  for (const k of c.cutEdges)
    if (!selected.has(k)) {
      selection.edges.add(k);
      for (const v of k.split(',')) selection.verts.add(Number(v));
    }
  return { mesh: c.mesh, selection, cut: c.cut, whole: c.whole.length };
}
