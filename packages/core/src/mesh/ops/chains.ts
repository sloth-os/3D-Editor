import type { Vec3 } from '../../math/types';
import type { MeshData } from '../types';
import { edgeKey, parseEdgeKey } from '../types';
import type { MeshSelection } from '../selection';
import { directedEdgeFaces, dkey, pushTo, vpos } from './util';

/*
 * Selected edges as chains and loops, and what lies on both sides of them: the edges a loop slides along,
 * the faces beside it. Slide, offset loops and rip read the same picture, so "left" means the same all
 * along a loop.
 */

export interface EdgeChain {
  /** In order; a closed chain does not repeat its first vertex. */
  verts: number[];
  closed: boolean;
}

/** The selected edges as chains. Throws where more than two of them meet. */
export function edgeChains(edges: Iterable<string>, what = 'the edges'): EdgeChain[] {
  const next = new Map<number, number[]>();
  for (const k of edges) {
    const [a, b] = parseEdgeKey(k);
    pushTo(next, a, b);
    pushTo(next, b, a);
  }
  for (const [v, l] of next)
    if (l.length > 2)
      throw new Error(
        `Vertex ${v} has ${l.length} selected edges: ${what} must form chains or loops that do not branch`,
      );
  const seen = new Set<number>();
  const chains: EdgeChain[] = [];
  const walk = (start: number): void => {
    const verts = [start];
    seen.add(start);
    let v = start;
    for (;;) {
      const w = next.get(v)!.find((x) => !seen.has(x));
      if (w === undefined) break;
      seen.add(w);
      verts.push(w);
      v = w;
    }
    chains.push({
      verts,
      closed: verts.length > 2 && next.get(v)!.includes(start) && next.get(start)!.length === 2,
    });
  };
  for (const [v, l] of next) if (l.length === 1 && !seen.has(v)) walk(v);
  for (const v of next.keys()) if (!seen.has(v)) walk(v);
  return chains;
}

/** What lies at one side of a vertex of a chain. */
export interface ChainSide {
  /** The other ends of the edges on this side, in order along the chain (none in the corner of one face). */
  ends: number[];
  /** The faces on this side, in order along the chain. */
  faces: number[];
  /** Where the vertex arrives when it goes all the way to this side. */
  target: Vec3;
  /** The end the vertex slides to, −1 when it goes over the face `over`. */
  end: number;
  over: number;
  /** Over a face: the ways of the two edges there, which add up to the way of the vertex. */
  corner?: [Vec3, Vec3];
}

export interface ChainVertex {
  v: number;
  left: ChainSide | null;
  right: ChainSide | null;
}

/** Both sides of every vertex of a chain (null where the mesh ends). */
export function chainSides(m: MeshData, chain: EdgeChain, dmap = directedEdgeFaces(m)): ChainVertex[] {
  const { verts, closed } = chain;
  const n = verts.length;
  return verts.map((v, i) => {
    const before = i > 0 ? verts[i - 1] : closed ? verts[n - 1] : -1;
    const after = i + 1 < n ? verts[i + 1] : closed ? verts[0] : -1;
    return {
      v,
      left: sideOf(m, dmap, v, before, after, false),
      // the right side is the left one of the chain walked backwards
      right: sideOf(m, dmap, v, after, before, true),
    };
  });
}

function sideOf(
  m: MeshData,
  dmap: Map<number, number>,
  v: number,
  before: number,
  after: number,
  reversed: boolean,
): ChainSide | null {
  const ends: number[] = [];
  const faces: number[] = [];
  if (before >= 0) {
    // around the vertex from the edge it is reached by to the edge it is left by
    let f = dmap.get(dkey(before, v));
    const seen = new Set<number>();
    while (f !== undefined && !seen.has(f)) {
      seen.add(f);
      faces.push(f);
      const face = m.faces[f];
      const x = face[(face.indexOf(v) + 1) % face.length];
      if (x === after) break;
      ends.push(x);
      // an open end of a chain takes the first edge only
      if (after < 0) break;
      f = dmap.get(dkey(x, v));
    }
  } else {
    const f = dmap.get(dkey(v, after));
    if (f !== undefined) {
      const face = m.faces[f];
      faces.push(f);
      ends.push(face[(face.indexOf(v) + face.length - 1) % face.length]);
    }
  }
  if (!faces.length) return null;
  const p = vpos(m, v);
  let end = -1;
  let target: Vec3;
  let corner: [Vec3, Vec3] | undefined;
  let over = -1;
  if (ends.length % 2) {
    end = ends[(ends.length - 1) / 2];
    target = vpos(m, end);
  } else if (ends.length) {
    // an outer corner: the vertex goes over the face in the middle, as far as both its edges do
    const i = ends.length / 2;
    over = faces[i];
    const [a, b] = (corner = [ends[i - 1], ends[i]].map((x) => {
      const q = vpos(m, x);
      return [q[0] - p[0], q[1] - p[1], q[2] - p[2]];
    }) as [Vec3, Vec3]);
    target = [p[0] + a[0] + b[0], p[1] + a[1] + b[1], p[2] + a[2] + b[2]];
  } else {
    // both edges belong to one face: the corner moves as the two edges do
    over = faces[0];
    const face = m.faces[over];
    const k = face.length;
    const c = face.indexOf(v);
    const at = (i: number): Vec3 => vpos(m, face[(c + i + k * 2) % k]);
    const [pp, q, qq, r] = [at(-2), at(-1), at(1), at(2)];
    if (k === 3) target = [(q[0] + qq[0]) / 2, (q[1] + qq[1]) / 2, (q[2] + qq[2]) / 2];
    else {
      const [a, b] = (corner = [
        [pp[0] - q[0], pp[1] - q[1], pp[2] - q[2]],
        [r[0] - qq[0], r[1] - qq[1], r[2] - qq[2]],
      ]);
      target = [p[0] + a[0] + b[0], p[1] + a[1] + b[1], p[2] + a[2] + b[2]];
    }
  }
  if (reversed) {
    ends.reverse();
    faces.reverse();
  }
  return { ends, faces, target, end, over, corner };
}

/**
 * Whether the left side of a chain is its positive one, and in which direction that is: the side farther
 * along the axis in which the sides differ most, for a loop that lies flat the outer side.
 */
export function positiveSide(
  m: MeshData,
  sides: readonly ChainVertex[],
): { left: boolean; towards: Vec3; outwards: boolean } {
  const mean: Vec3 = [0, 0, 0];
  const centre: Vec3 = [0, 0, 0];
  let size = 0;
  for (const s of sides) {
    const p = vpos(m, s.v);
    for (let k = 0; k < 3; k++) centre[k] += p[k] / sides.length;
    const l = s.left ? s.left.target : p;
    const r = s.right ? s.right.target : p;
    const d = [l[0] - r[0], l[1] - r[1], l[2] - r[2]];
    size += Math.hypot(d[0], d[1], d[2]) / sides.length;
    for (let k = 0; k < 3; k++) mean[k] += d[k] / sides.length;
  }
  const l = Math.hypot(mean[0], mean[1], mean[2]);
  if (l > 0.2 * size) {
    let axis = 0;
    for (let k = 1; k < 3; k++) if (Math.abs(mean[k]) > Math.abs(mean[axis]) + 1e-9 * size) axis = k;
    const left = mean[axis] > 0;
    const s = left ? 1 / l : -1 / l;
    return { left, towards: [mean[0] * s, mean[1] * s, mean[2] * s], outwards: false };
  }
  let out = 0;
  for (const s of sides) {
    const p = vpos(m, s.v);
    const a = s.left ? s.left.target : p;
    const b = s.right ? s.right.target : p;
    for (let k = 0; k < 3; k++) out += (a[k] - b[k]) * (p[k] - centre[k]);
  }
  return { left: out >= 0, towards: [0, 0, 0], outwards: true };
}

/** The selected edges, or those between selected vertices. */
export function selectedEdgeKeys(m: MeshData, sel: MeshSelection): string[] {
  const all = new Set<string>();
  const wanted = sel.edges;
  if (!wanted.size) return [];
  for (const f of m.faces)
    for (let i = 0; i < f.length; i++) {
      const k = edgeKey(f[i], f[(i + 1) % f.length]);
      if (wanted.has(k)) all.add(k);
    }
  return [...all];
}
