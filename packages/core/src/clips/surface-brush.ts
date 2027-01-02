import type { Vec3 } from '../math/types';
import { cross3, dot3, length3, sub3 } from '../math/vec3';
import { computeVertexNormals } from '../mesh/normals';
import { brushFalloff, vertexAdjacency } from '../mesh/sculpt';
import type { MeshData } from '../mesh/types';
import { Bvh } from '../modifiers/bvh';
import { trianglesOf, type PosedSurface } from './surfaces';

/*
 * A brush on the surface of a mesh as it is seen at a frame (docs/film-animation.md, "Surfaces"): moves it, pushes it
 * out or in, evens it out. It goes along the surface, so that a sleeve is not caught by a brush on the coat behind it,
 * and takes both sides of one piece of cloth along.
 */

/** What a brush does, in the world. */
export interface SurfaceStroke {
  /** Places it goes over: the surface nearest to each. */
  at: readonly Readonly<Vec3>[];
  /** How far round each of them it works (m). */
  radius: number;
  /** Where the surface goes (m). */
  move?: Readonly<Vec3>;
  /** How far it goes outwards, or, less than 0, inwards (m). */
  push?: number;
  /** How much it is evened out: 0 … 1. */
  smooth?: number;
}

/** Both sides of one piece of cloth are no farther apart than this, of the size of the mesh. */
const FOLD = 0.02;
/** What is folded in at an edge is no wider than this, of the size of the mesh. */
const HEM = 0.1;
/** A piece that lies on the rest is smaller than this share of the largest one. */
const SMALL = 0.4;
/** Of so many of the largest pieces it is asked whether something lies on them. */
const MOST_UNDER = 12;
/** A mesh of more pieces than those is a head of hair when the largest of them has no more than this share of it. */
const LOCK = 0.3;
/** Rounds of evening out: each goes a step in and a smaller one out again, so that nothing shrinks. */
const ROUNDS = 12;
const IN = 0.5;
const OUT = -0.526;

const vecAt = (a: ArrayLike<number>, v: number): Vec3 => [a[3 * v], a[3 * v + 1], a[3 * v + 2]];

export class SurfaceBrush {
  private readonly beside: readonly (readonly number[])[];
  private readonly other: Int32Array;
  /** The vertex each goes along with: most with themselves. */
  private readonly leads: Int32Array;
  /** Hundreds of locks, none of which is what the others lie on: all of them in the ring are meant. */
  private readonly locks: boolean;
  private faces: { x: readonly number[]; tris: Uint32Array; bvh: Bvh } | null = null;
  private normals: number[] | null = null;
  private readonly seen: Int32Array;
  private turn = 0;

  constructor(private readonly s: PosedSurface) {
    this.beside = vertexAdjacency(s.mesh);
    this.other = otherSides(s.rest, computeVertexNormals({ ...s.mesh, positions: [...s.rest] }));
    const { piece, pieces } = piecesOf(this.beside);
    this.locks = pieces.length > MOST_UNDER && pieces.every((p) => p.length < LOCK * piece.length);
    this.leads = leadersOf(s.mesh, s.rest, this.beside, this.other, piece, this.locks ? [] : pieces);
    this.seen = new Int32Array(s.rest.length / 3);
  }

  /** How far the surface is from a place (m). */
  distance(p: Readonly<Vec3>, from: readonly number[] = this.s.mesh.positions): number {
    return this.nearest(p, from).far;
  }

  /** Of the face that lies at a place the vertex nearest to it: one of what lies beneath may be nearer. */
  private nearest(p: Readonly<Vec3>, x: readonly number[]): { v: number; far: number } {
    if (this.faces?.x !== x) {
      const tris = trianglesOf(this.s.mesh);
      this.faces = { x, tris, bvh: new Bvh(x, tris, 3) };
    }
    const { tris, bvh } = this.faces;
    const hit = tris.length ? bvh.closest(p[0], p[1], p[2]) : null;
    if (!hit) return { v: -1, far: Infinity };
    const to = (v: number) => length3(sub3(vecAt(x, v), p));
    const v = [0, 1, 2].map((c) => tris[3 * hit.prim + c]).reduce((a, b) => (to(b) < to(a) ? b : a));
    return { v, far: Math.sqrt(hit.dist2) };
  }

  /** How much each vertex is meant by a stroke, and the one whose way it goes. */
  private meant(
    stroke: SurfaceStroke,
    x: readonly number[],
  ): { share: Float64Array; like: Int32Array; met: number[] } {
    const n = x.length / 3;
    const share = new Float64Array(n);
    const like = Int32Array.from({ length: n }, (_, v) => v);
    for (const p of stroke.at) {
      const { v: met } = this.nearest(p, x);
      if (met < 0) continue;
      const first = this.leads[met];
      const far = length3(sub3(vecAt(x, first), p));
      if (this.locks) {
        for (let v = 0; v < n; v++) {
          const w = brushFalloff(Math.max(0, length3(sub3(vecAt(x, v), p)) - far), stroke.radius);
          if (w) share[v] = Math.max(share[v], w);
        }
        continue;
      }
      this.turn++;
      const open = [first];
      this.seen[first] = this.turn;
      while (open.length) {
        const v = open.pop()!;
        // (a place inside a sleeve means all of the sleeve round it)
        const w = brushFalloff(Math.max(0, length3(sub3(vecAt(x, v), p)) - far), stroke.radius);
        if (!w) continue;
        share[v] = Math.max(share[v], w);
        for (const u of this.beside[v])
          if (this.seen[u] !== this.turn) {
            this.seen[u] = this.turn;
            open.push(u);
          }
      }
    }
    const reached = share.slice();
    for (let v = 0; v < n; v++) {
      const o = this.other[v];
      if (o < 0 || reached[o] <= share[v]) continue;
      share[v] = reached[o];
      like[v] = o;
    }
    const met: number[] = [];
    for (let v = 0; v < n; v++) {
      const u = this.leads[v];
      if (u !== v) share[v] = share[u];
      like[v] = u !== v ? u : this.leads[like[v]];
      if (share[v]) met.push(v);
    }
    return { share, like, met };
  }

  /** Directions out of the surface, evened out so that a fold does not split where it is pushed. */
  private outwards(x: readonly number[]): number[] {
    const { leads } = this;
    // (what is folded in looks the other way, the edge itself to the side, and a button all round)
    const faces = this.s.mesh.faces.filter((f) => f.every((v) => leads[v] === v));
    let n = computeVertexNormals({ ...this.s.mesh, faces, positions: [...x] });
    const all = computeVertexNormals({ ...this.s.mesh, positions: [...x] });
    for (let i = 0; i < n.length; i += 3)
      if (Math.hypot(n[i], n[i + 1], n[i + 2]) < 0.5) for (let k = 0; k < 3; k++) n[i + k] = all[i + k];
    for (let round = 0; round < 3; round++) {
      const next = n.slice();
      for (let v = 0; v < n.length / 3; v++) {
        for (const u of this.beside[v])
          if (leads[u] === u) for (let k = 0; k < 3; k++) next[3 * v + k] += n[3 * u + k];
        const l = Math.hypot(next[3 * v], next[3 * v + 1], next[3 * v + 2]) || 1;
        for (let k = 0; k < 3; k++) next[3 * v + k] /= l;
      }
      n = next;
    }
    return n;
  }

  /**
   * Does a stroke to the surface, and tells how many vertices it met. `from`: the places it starts from (default: as
   * they are): a stroke that is still being drawn starts from the same ones again and again.
   */
  apply(stroke: SurfaceStroke, from?: readonly number[]): number {
    const { mesh } = this.s;
    const x = from ?? mesh.positions;
    const { share, like, met } = this.meant(stroke, x);
    const to = x.slice();
    if (stroke.push) {
      if (!this.normals || !from) this.normals = this.outwards(x);
      const n = this.normals;
      for (const v of met)
        for (let k = 0; k < 3; k++) to[3 * v + k] += stroke.push * share[v] * n[3 * like[v] + k];
    }
    if (stroke.move)
      for (const v of met) for (let k = 0; k < 3; k++) to[3 * v + k] += stroke.move[k] * share[v];
    if (stroke.smooth) this.even(to, met, share, stroke.smooth);
    mesh.positions = to;
    return met.length;
  }

  /** What was drawn stays: the next stroke starts from it. */
  done(): void {
    this.normals = null;
  }

  private even(x: number[], met: readonly number[], share: Float64Array, much: number): void {
    const step = (by: number) => {
      const was = x.slice();
      for (const v of met) {
        const beside = this.beside[v];
        if (!beside.length) continue;
        for (let k = 0; k < 3; k++) {
          let mean = 0;
          for (const u of beside) mean += was[3 * u + k];
          x[3 * v + k] += by * much * share[v] * (mean / beside.length - was[3 * v + k]);
        }
      }
    };
    for (let round = 0; round < ROUNDS; round++) {
      step(IN);
      step(OUT);
    }
  }
}

/** The size of a mesh: its longest side. */
function sizeOf(x: readonly number[]): number {
  const [lo, hi] = [
    [Infinity, Infinity, Infinity],
    [-Infinity, -Infinity, -Infinity],
  ];
  for (let i = 0; i < x.length; i++) {
    lo[i % 3] = Math.min(lo[i % 3], x[i]);
    hi[i % 3] = Math.max(hi[i % 3], x[i]);
  }
  return Math.max(0, hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);
}

/** What of a mesh is joined: the piece each vertex belongs to, and the vertices of each. */
function piecesOf(beside: readonly (readonly number[])[]): { piece: Int32Array; pieces: number[][] } {
  const piece = new Int32Array(beside.length).fill(-1);
  const pieces: number[][] = [];
  for (let v = 0; v < beside.length; v++) {
    if (piece[v] >= 0) continue;
    const list = [v];
    piece[v] = pieces.length;
    for (let i = 0; i < list.length; i++)
      for (const u of beside[list[i]])
        if (piece[u] < 0) {
          piece[u] = pieces.length;
          list.push(u);
        }
    pieces.push(list);
  }
  return { piece, pieces };
}

/** The vertex each one of a mesh goes along with: itself, unless it is folded in or lies on the rest as a piece. */
function leadersOf(
  mesh: MeshData,
  x: readonly number[],
  beside: readonly (readonly number[])[],
  other: Int32Array,
  piece: Int32Array,
  pieces: readonly (readonly number[])[],
): Int32Array {
  const leads = Int32Array.from({ length: piece.length }, (_, v) => v);
  const ofOnePiece = other.map((o, v) => (o >= 0 && piece[o] === piece[v] ? o : -1));
  foldedIn(mesh.faces, x, beside, ofOnePiece, leads);
  lyingOn(mesh, x, piece, pieces, leads);
  return leads;
}

/**
 * Clothes are one wall whose edges are folded in, at a hem, a cuff or down the front: of the two sides of such a fold
 * the one that soon ends is the inner one. It goes along with the outer one, and so does what lies between them.
 */
function foldedIn(
  faces: readonly (readonly number[])[],
  x: readonly number[],
  beside: readonly (readonly number[])[],
  other: Int32Array,
  leads: Int32Array,
): void {
  const n = x.length / 3;
  const most = HEM * sizeOf(x);
  const step = (v: number, u: number) => length3(sub3(vecAt(x, v), vecAt(x, u)));
  // the edges of one face only, and how far it is to them along the surface
  const sides = new Map<number, number>();
  for (const f of faces)
    f.forEach((v, i) => {
      const u = f[(i + 1) % f.length];
      const key = Math.min(v, u) * n + Math.max(v, u);
      sides.set(key, (sides.get(key) ?? 0) + 1);
    });
  const far = new Float64Array(n).fill(Infinity);
  for (const [key, of] of sides) if (of === 1) far[Math.floor(key / n)] = far[key % n] = 0;
  for (let open = [...far.keys()].filter((v) => !far[v]); open.length;) {
    const next = new Set<number>();
    for (const v of open)
      for (const u of beside[v]) {
        const d = far[v] + step(v, u);
        if (d > most || d >= far[u] - 1e-9) continue;
        far[u] = d;
        next.add(u);
      }
    open = [...next];
  }
  const inner = (v: number) => other[v] >= 0 && far[v] < far[other[v]];
  const outer = new Set<number>();
  for (let v = 0; v < n; v++) {
    if (!inner(v) || inner(other[v])) continue;
    leads[v] = other[v];
    outer.add(other[v]);
  }
  // what lies between them: all that is nearer to the end than the outer side it is met from
  for (let from = [...outer]; from.length;) {
    const next: number[] = [];
    for (const v of from)
      for (const u of beside[v]) {
        if (leads[u] !== u || outer.has(u) || far[u] >= far[v]) continue;
        leads[u] = leads[v];
        next.push(u);
      }
    from = next;
  }
}

/** What is not joined to the rest and lies on it, as a button, a pocket, a cuff or the band down the front. */
function lyingOn(
  mesh: MeshData,
  x: readonly number[],
  piece: Int32Array,
  pieces: readonly (readonly number[])[],
  leads: Int32Array,
): void {
  if (pieces.length < 2) return;
  const tris: number[][] = pieces.map(() => []);
  const areas = pieces.map(() => 0);
  const all = trianglesOf(mesh);
  for (let t = 0; t < all.length; t += 3) {
    const [a, b, c] = [all[t], all[t + 1], all[t + 2]];
    const i = piece[a];
    tris[i].push(a, b, c);
    areas[i] += length3(cross3(sub3(vecAt(x, b), vecAt(x, a)), sub3(vecAt(x, c), vecAt(x, a)))) / 2;
  }
  const order = pieces.map((_, i) => i).sort((a, b) => areas[b] - areas[a]);
  const near = FOLD * sizeOf(x);
  const under: { tris: number[]; bvh: Bvh }[] = [];
  for (const i of order) {
    const list = pieces[i];
    const far = new Float64Array(list.length).fill(Infinity);
    const on = new Int32Array(list.length);
    if (areas[i] < SMALL * areas[order[0]])
      list.forEach((v, k) => {
        const p = vecAt(x, v);
        for (const { tris: of, bvh } of under) {
          const hit = bvh.closest(p[0], p[1], p[2]);
          if (!hit || Math.sqrt(hit.dist2) >= far[k]) continue;
          far[k] = Math.sqrt(hit.dist2);
          const to = (u: number) => length3(sub3(vecAt(x, u), p));
          on[k] = [0, 1, 2].map((c) => of[3 * hit.prim + c]).reduce((a, b) => (to(b) < to(a) ? b : a));
        }
      });
    const lies = far.filter((d) => d <= near).length >= list.length / 2 && far.every((d) => d <= 2 * near);
    if (lies) list.forEach((v, k) => (leads[v] = leads[on[k]]));
    else if (tris[i].length && under.length < MOST_UNDER)
      under.push({ tris: tris[i], bvh: new Bvh(x, Uint32Array.from(tris[i]), 3) });
  }
}

/** Of each vertex of a mesh the nearest one on the other side of the same piece of cloth, back to back with it; −1: none. */
function otherSides(x: readonly number[], normals: readonly number[]): Int32Array {
  const n = x.length / 3;
  const out = new Int32Array(n).fill(-1);
  const fold = FOLD * sizeOf(x);
  if (!(fold > 0)) return out;
  const cells = new Map<string, number[]>();
  const cell = (v: number, k: number) => Math.floor(x[3 * v + k] / fold);
  for (let v = 0; v < n; v++) {
    const key = `${cell(v, 0)},${cell(v, 1)},${cell(v, 2)}`;
    const list = cells.get(key);
    if (list) list.push(v);
    else cells.set(key, [v]);
  }
  for (let v = 0; v < n; v++) {
    const [p, a] = [vecAt(x, v), vecAt(normals, v)];
    let best = fold;
    for (let i = -1; i <= 1; i++)
      for (let j = -1; j <= 1; j++)
        for (let k = -1; k <= 1; k++)
          for (const u of cells.get(`${cell(v, 0) + i},${cell(v, 1) + j},${cell(v, 2) + k}`) ?? []) {
            const d = sub3(vecAt(x, u), p);
            const far = length3(d);
            if (far >= best || far < 1e-9) continue;
            const b = vecAt(normals, u);
            // (back to back: each lies behind the other, and not before it as an arm beside the body)
            if (dot3(a, b) > -0.5 || dot3(d, a) > -0.5 * far || dot3(d, b) < 0.5 * far) continue;
            [best, out[v]] = [far, u];
          }
  }
  return out;
}
