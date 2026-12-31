import type { Vec3 } from '../math/types';
import type { MeshData } from './types';
import { cloneMesh, edgeKey, ensureUVs } from './types';
import { triangulateFaceCorners } from './triangulate';
import { DisjointSets, countTriangle, edgeUses, type EdgeUse } from './uv-islands';
import { borderEdges, chartStretch, flattenChart, type FlatChart } from './uv-flatten';
import { packIslands, packedPoint } from './uv-pack';

/*
 * Unwrapping: cutting a surface open so that it lies flat, as a tailor would.
 *
 *  1. The faces are divided into regions along the marked seams, or where none are marked along the
 *     sharp edges (the rim of a lid, the edges of a box).
 *  2. Each region is cut until it is one piece with one border: closed ones open, tubes along their
 *     length. Cuts run along the cheapest path: short, along creases, at the back and underneath.
 *  3. It is flattened (uv-flatten.ts). Where that squeezes or stretches it too much, a cut runs from the
 *     worst place to the border and it is flattened again: a head opens up the back, a glove along the
 *     fingers. What still lies on itself is divided in two.
 *  4. Flat neighbours unfold together again (the six sides of a box to one cross), and all islands are
 *     packed at one scale.
 */

export interface UnwrapOptions {
  /** Room between islands, as a part of the unit square (default 1/256). */
  margin?: number;
  /** AUTO: along the marked seams, else by itself. SEAMS: only there (and where it cannot lie flat otherwise). */
  seams?: 'AUTO' | 'SEAMS';
  /** The object's scale: sizes are kept against the surface as it is seen. */
  scale?: Vec3;
  /** How much stretch is let be before another cut, 1 (much) … 0 (little); default 0.5. */
  tolerance?: number;
  /** Islands may be turned by quarter turns to fit better (default true). */
  rotate?: boolean;
  /** Give up a little of the angles to keep sizes (default true). */
  relax?: boolean;
}

export interface UnwrapResult {
  mesh: MeshData;
  /** Islands made. */
  islands: number;
  /** UV units per metre. */
  density: number;
  /** Faces that would not lie flat and were laid down by projection. */
  projected: number;
}

/** Sharper than this between flat faces divides regions by itself (cosine). */
const SHARP_FLAT = Math.cos((50 * Math.PI) / 180);
/** The same between faces that are shaded smooth. */
const SHARP_SMOOTH = Math.cos((75 * Math.PI) / 180);
/** Cuts made in one region to take stretch out of it at most. */
const MAX_CUTS = 9;
/** Halvings of a region that lies on itself at most. */
const MAX_HALVINGS = 10;

interface Edge extends EdgeUse {
  length: number;
  /** Cosine of the angle between its two faces. */
  cos: number;
  /** What a cut along it costs. */
  cost: number;
  /** Two faces that go round the same way meet here, and no seam is marked. */
  open: boolean;
}

/** The surface being unwrapped: positions in metres, coincident border vertices taken as one. */
interface Surface {
  mesh: MeshData;
  P: Float64Array;
  /** Loops of welded vertices. */
  loops: number[][];
  normals: Float64Array;
  edges: Edge[];
  /** Edges of every face, by corner. */
  edgeAt: number[][];
}

/** A region with its cuts, flattened. */
interface Piece {
  faces: number[];
  /** u, v per corner of every face, in metres. */
  uv: Map<number, number[]>;
  /** 1 = nothing is drawn out. */
  stretch: number;
  projected: boolean;
}

/** Unwraps the faces (all when none are given) and packs them into the unit square. */
export function unwrapMesh(
  src: MeshData,
  only: ReadonlySet<number> | null = null,
  opts: UnwrapOptions = {},
): UnwrapResult {
  const m = cloneMesh(src);
  const uvs = ensureUVs(m);
  const faces = m.faces.map((_, f) => f).filter((f) => m.faces[f]!.length >= 3 && (!only || only.has(f)));
  if (!faces.length) return { mesh: m, islands: 0, density: 1, projected: 0 };
  const s = readSurface(m, faces, opts);
  const tolerance = 1.06 + 0.3 * Math.min(1, Math.max(0, opts.tolerance ?? 0.5));
  let pieces = regionsOf(s, faces).flatMap((r) =>
    openUp(s, r, { tolerance, steps: opts.relax === false ? 0 : 8 }, 0),
  );
  if (opts.seams !== 'SEAMS' && !hasSeams(s)) pieces = unfold(s, pieces);
  for (const p of pieces) standUp(s, p);
  const packed = packIslands(
    pieces.map((p) => trianglesOf(s, p)),
    { margin: opts.margin ?? 1 / 256, rotate: opts.rotate ?? true },
  );
  pieces.forEach((p, i) => {
    for (const [f, c] of p.uv) {
      const out = c.slice();
      for (let k = 0; k < c.length; k += 2) {
        const [u, v] = packedPoint(c[k]!, c[k + 1]!, packed.scale, packed.islands[i]!);
        out[k] = Math.min(1, Math.max(0, u));
        out[k + 1] = Math.min(1, Math.max(0, v));
      }
      uvs[f] = out;
    }
  });
  return {
    mesh: m,
    islands: pieces.length,
    density: packed.scale,
    projected: pieces.reduce((n, p) => n + (p.projected ? p.faces.length : 0), 0),
  };
}

function hasSeams(s: Surface): boolean {
  return s.edges.some((e) => s.mesh.edgeAttrs[edgeKey(e.a, e.b)]?.seam);
}

// ---------------------------------------------------------------- the surface

function readSurface(mesh: MeshData, faces: number[], opts: UnwrapOptions): Surface {
  const sc = opts.scale ?? [1, 1, 1];
  const n = mesh.positions.length / 3;
  const P = new Float64Array(n * 3);
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  for (const f of faces)
    for (const v of mesh.faces[f]!)
      for (let k = 0; k < 3; k++) {
        const x = mesh.positions[v * 3 + k]! * (sc[k] || 1);
        P[v * 3 + k] = Number.isFinite(x) ? x : 0;
        lo[k] = Math.min(lo[k]!, P[v * 3 + k]!);
        hi[k] = Math.max(hi[k]!, P[v * 3 + k]!);
      }
  const size = Math.max(1e-9, Math.hypot(hi[0]! - lo[0]!, hi[1]! - lo[1]!, hi[2]! - lo[2]!));
  const chosen = new Set(faces);
  const loops: number[][] = mesh.faces.map(() => []);
  for (const f of faces) loops[f] = mesh.faces[f]!;
  // vertices of open borders that lie on each other are one (a flat-shaded import has each face apart)
  const border = new Set<number>();
  for (const e of edgeUses(loops, chosen))
    if (e.faces.length === 1) {
      border.add(e.a);
      border.add(e.b);
    }
  const same = new Map<string, number>();
  const weld = new Map<number, number>();
  const cell = size * 1e-5;
  for (const v of [...border].sort((a, b) => a - b)) {
    const key = [0, 1, 2].map((k) => Math.round(P[v * 3 + k]! / cell)).join();
    const first = same.get(key);
    if (first === undefined) same.set(key, v);
    else weld.set(v, first);
  }
  if (weld.size) for (const f of faces) loops[f] = loops[f]!.map((v) => weld.get(v) ?? v);
  const normals = new Float64Array(mesh.faces.length * 3);
  for (const f of faces) {
    const loop = loops[f]!;
    let [x, y, z] = [0, 0, 0];
    for (let i = 0; i < loop.length; i++) {
      const a = loop[i]! * 3;
      const b = loop[(i + 1) % loop.length]! * 3;
      x += (P[a + 1]! - P[b + 1]!) * (P[a + 2]! + P[b + 2]!);
      y += (P[a + 2]! - P[b + 2]!) * (P[a]! + P[b]!);
      z += (P[a]! - P[b]!) * (P[a + 1]! + P[b + 1]!);
    }
    const l = Math.hypot(x, y, z) || 1;
    normals.set([x / l, y / l, z / l], f * 3);
  }
  const edgeAt: number[][] = mesh.faces.map((_, f) =>
    chosen.has(f) ? new Array(loops[f]!.length).fill(-1) : [],
  );
  const mid = [(lo[0]! + hi[0]!) / 2, (lo[1]! + hi[1]!) / 2, (lo[2]! + hi[2]!) / 2];
  // marks are kept by the vertices they were set on
  const marks = new Map<string, { seam: boolean; sharp: boolean }>();
  for (const [key, a] of Object.entries(mesh.edgeAttrs)) {
    if (!a.seam && !a.sharp) continue;
    const [p, q] = key.split(',').map(Number) as [number, number];
    marks.set(edgeKey(weld.get(p) ?? p, weld.get(q) ?? q), { seam: !!a.seam, sharp: !!a.sharp });
  }
  const edges = edgeUses(loops, chosen).map((e, i): Edge => {
    e.faces.forEach((f, k) => (edgeAt[f]![e.corners[k]!] = i));
    const a = e.a * 3;
    const b = e.b * 3;
    const length = Math.hypot(P[a]! - P[b]!, P[a + 1]! - P[b + 1]!, P[a + 2]! - P[b + 2]!);
    const [f, g] = e.faces;
    const two = e.faces.length === 2;
    const cos = two
      ? normals[f! * 3]! * normals[g! * 3]! +
        normals[f! * 3 + 1]! * normals[g! * 3 + 1]! +
        normals[f! * 3 + 2]! * normals[g! * 3 + 2]!
      : 1;
    // two faces that go round the same way run along their edge in opposite directions
    const agree = two && loops[f!]![e.corners[0]!] !== loops[g!]![e.corners[1]!];
    const mark = marks.get(edgeKey(e.a, e.b));
    // seen from the front (−Y) and from above it costs more, at the back and underneath less
    const ny = two ? (normals[f! * 3 + 1]! + normals[g! * 3 + 1]!) / 2 : 0;
    const nz = two ? (normals[f! * 3 + 2]! + normals[g! * 3 + 2]!) / 2 : 0;
    const off = Math.abs((P[a]! + P[b]!) / 2 - mid[0]!) / size;
    const seen = 1 + 3 * Math.max(0, -ny) - 0.45 * Math.max(0, ny) + 0.3 * nz + 0.6 * off;
    const crease = mark?.sharp ? 0.25 : cos < 0.94 ? 0.35 + 0.65 * Math.max(0, cos) : 1;
    return {
      ...e,
      length,
      cos,
      cost: length * Math.max(0.2, seen) * crease,
      open: agree && !mark?.seam,
    };
  });
  return { mesh, P, loops, normals, edges, edgeAt };
}

/** Regions: faces that hang together without crossing a seam, or a sharp edge when no seams are marked. */
function regionsOf(s: Surface, faces: number[]): number[][] {
  const sets = new DisjointSets(s.loops.length);
  const seams = hasSeams(s);
  for (const e of s.edges) {
    if (!e.open) continue;
    const [f, g] = e.faces as [number, number];
    if (!seams) {
      const smooth = s.mesh.faceSmooth[f] && s.mesh.faceSmooth[g];
      if (s.mesh.edgeAttrs[edgeKey(e.a, e.b)]?.sharp || e.cos < (smooth ? SHARP_SMOOTH : SHARP_FLAT))
        continue;
    }
    sets.join(f, g);
  }
  return group(faces, (f) => sets.find(f));
}

function group(faces: number[], key: (f: number) => number): number[][] {
  const out = new Map<number, number[]>();
  for (const f of faces) {
    const k = key(f);
    const list = out.get(k);
    if (list) list.push(f);
    else out.set(k, [f]);
  }
  return [...out.values()];
}

// ---------------------------------------------------------------- one region

/** A region cut along some of its edges, on vertices of its own. */
interface Sheet {
  chart: FlatChart;
  /** The face of every triangle. */
  faceOf: Int32Array;
  /** First corner number of every face, and the chart's vertex of every corner. */
  first: Map<number, number>;
  vertexAt: Int32Array;
  /** The surface's vertex of every vertex of the chart. */
  source: number[];
  /** Borders, as loops of the chart's vertices. */
  borders: number[][];
  /** Vertices − edges + faces: 1 for a disc. */
  euler: number;
}

function sheetOf(s: Surface, faces: number[], cuts: ReadonlySet<number>): Sheet {
  const inside = new Set(faces);
  const first = new Map<number, number>();
  let corners = 0;
  for (const f of faces) {
    first.set(f, corners);
    corners += s.loops[f]!.length;
  }
  const sets = new DisjointSets(corners);
  const cornerOf = (f: number, v: number, near: number) => {
    const loop = s.loops[f]!;
    const i = loop[near] === v ? near : (near + 1) % loop.length;
    return first.get(f)! + i;
  };
  let edges = 0;
  const seen = new Set<number>();
  for (const f of faces)
    for (const i of s.edgeAt[f]!) {
      const e = s.edges[i]!;
      const whole = e.open && !cuts.has(i) && inside.has(e.faces[0]!) && inside.has(e.faces[1]!);
      if (!whole) {
        edges++;
        continue;
      }
      if (seen.has(i)) continue;
      seen.add(i);
      edges++;
      for (const v of [e.a, e.b])
        sets.join(cornerOf(e.faces[0]!, v, e.corners[0]!), cornerOf(e.faces[1]!, v, e.corners[1]!));
    }
  const id = new Map<number, number>();
  const vertexAt = new Int32Array(corners);
  const source: number[] = [];
  for (const f of faces)
    s.loops[f]!.forEach((v, i) => {
      const c = first.get(f)! + i;
      const r = sets.find(c);
      let k = id.get(r);
      if (k === undefined) {
        id.set(r, (k = source.length));
        source.push(v);
      }
      vertexAt[c] = k;
    });
  const positions = new Float64Array(source.length * 3);
  source.forEach((v, i) => {
    for (let k = 0; k < 3; k++) positions[i * 3 + k] = s.P[v * 3 + k]!;
  });
  const tris: number[] = [];
  const faceOf: number[] = [];
  for (const f of faces) {
    const c = triangulateFaceCorners(s.mesh, f);
    for (let t = 0; t < c.length; t += 3) {
      const [x, y, z] = [0, 1, 2].map((k) => vertexAt[first.get(f)! + c[t + k]!]!) as [
        number,
        number,
        number,
      ];
      if (x === y || y === z || z === x) continue;
      tris.push(x, y, z);
      faceOf.push(f);
    }
  }
  const chart = { positions, tris: Int32Array.from(tris) };
  // (a vertex where two parts of the border touch belongs to both: the loops are followed by edges)
  const next = new Map<number, number[]>();
  for (const [a, b] of borderEdges(chart.tris, source.length)) {
    const list = next.get(a);
    if (list) list.push(b);
    else next.set(a, [b]);
  }
  const borders: number[][] = [];
  for (const start of next.keys())
    while (next.get(start)?.length) {
      const loop: number[] = [];
      for (let v = start; next.get(v)?.length;) {
        loop.push(v);
        v = next.get(v)!.pop()!;
      }
      borders.push(loop);
    }
  return {
    chart,
    faceOf: Int32Array.from(faceOf),
    first,
    vertexAt,
    source,
    borders,
    euler: source.length - edges + faces.length,
  };
}

/** Cheapest path along open edges of a region from some vertices to others, as edges; null when there is none. */
function cheapestPath(
  s: Surface,
  graph: Map<number, [number, number][]>,
  from: Iterable<number>,
  to: ReadonlySet<number>,
  cost: (edge: number) => number,
): number[] | null {
  const best = new Map<number, number>();
  const via = new Map<number, [number, number]>();
  const heap = new Heap();
  for (const v of from) {
    best.set(v, 0);
    heap.push(v, 0);
  }
  for (let top = heap.pop(); top; top = heap.pop()) {
    const [v, d] = top;
    if (d > best.get(v)!) continue;
    if (to.has(v)) {
      const path: number[] = [];
      for (let at = v; via.has(at);) {
        const [edge, back] = via.get(at)!;
        path.push(edge);
        at = back;
      }
      return path;
    }
    for (const [w, edge] of graph.get(v) ?? []) {
      const next = d + cost(edge);
      if (next < (best.get(w) ?? Infinity)) {
        best.set(w, next);
        via.set(w, [edge, v]);
        heap.push(w, next);
      }
    }
  }
  return null;
}

/** Distance along edges from some vertices. */
function distances(
  s: Surface,
  graph: Map<number, [number, number][]>,
  from: Iterable<number>,
): Map<number, number> {
  const best = new Map<number, number>();
  const heap = new Heap();
  for (const v of from) {
    best.set(v, 0);
    heap.push(v, 0);
  }
  for (let top = heap.pop(); top; top = heap.pop()) {
    const [v, d] = top;
    if (d > best.get(v)!) continue;
    for (const [w, edge] of graph.get(v) ?? []) {
      const next = d + s.edges[edge]!.length;
      if (next < (best.get(w) ?? Infinity)) {
        best.set(w, next);
        heap.push(w, next);
      }
    }
  }
  return best;
}

/** Vertices by their distance, nearest first (of equal ones the smaller number). */
class Heap {
  private readonly v: number[] = [];
  private readonly d: number[] = [];
  private less(i: number, j: number): boolean {
    return this.d[i]! < this.d[j]! || (this.d[i] === this.d[j] && this.v[i]! < this.v[j]!);
  }
  private swap(i: number, j: number): void {
    [this.v[i], this.v[j]] = [this.v[j]!, this.v[i]!];
    [this.d[i], this.d[j]] = [this.d[j]!, this.d[i]!];
  }
  push(v: number, d: number): void {
    let i = this.v.push(v) - 1;
    this.d.push(d);
    for (let up = (i - 1) >> 1; i > 0 && this.less(i, up); i = up, up = (i - 1) >> 1) this.swap(i, up);
  }
  pop(): [number, number] | null {
    if (!this.v.length) return null;
    this.swap(0, this.v.length - 1);
    const out: [number, number] = [this.v.pop()!, this.d.pop()!];
    for (let i = 0; ;) {
      const l = 2 * i + 1;
      if (l >= this.v.length) return out;
      const k = l + 1 < this.v.length && this.less(l + 1, l) ? l + 1 : l;
      if (!this.less(k, i)) return out;
      this.swap(i, k);
      i = k;
    }
  }
}

/** The region's vertices and the edges between them. */
function graphOf(s: Surface, faces: number[]): Map<number, [number, number][]> {
  const graph = new Map<number, [number, number][]>();
  const seen = new Set<number>();
  for (const f of faces)
    for (const i of s.edgeAt[f]!) {
      if (seen.has(i)) continue;
      seen.add(i);
      const e = s.edges[i]!;
      for (const [v, w] of [
        [e.a, e.b],
        [e.b, e.a],
      ] as const) {
        const list = graph.get(v);
        if (list) list.push([w, i]);
        else graph.set(v, [[w, i]]);
      }
    }
  return graph;
}

function farthest(d: Map<number, number>): number {
  let best = -1;
  let far = -1;
  for (const [v, x] of d)
    if (x > far || (x === far && v < best)) {
      far = x;
      best = v;
    }
  return best;
}

/** The pieces a region is unwrapped in. */
function openUp(
  s: Surface,
  faces: number[],
  how: { tolerance: number; steps: number },
  depth: number,
): Piece[] {
  const { tolerance } = how;
  const cuts = new Set<number>();
  const graph = graphOf(s, faces);
  const cost = (e: number) => (cuts.has(e) ? 0 : s.edges[e]!.cost);
  let sheet = sheetOf(s, faces, cuts);
  if (!sheet.borders.length) {
    const halves = thinHalves(s, faces);
    if (halves) return halves.flatMap((h) => openUp(s, h, how, depth + 1));
    // a closed one opens between two places far apart
    const a = farthest(distances(s, graph, [sheet.source[0]!]));
    const b = farthest(distances(s, graph, [a]));
    for (const e of cheapestPath(s, graph, [a], new Set([b]), cost) ?? []) cuts.add(e);
    sheet = sheetOf(s, faces, cuts);
  }
  // a tube along its length: every other border is joined to the first
  for (let guard = 0; sheet.borders.length > 1 && guard < 400; guard++) {
    const loops = sheet.borders.map((l) => l.map((v) => sheet.source[v]!));
    const from = new Set(loops[0]);
    const rest = new Set(loops.slice(1).flat());
    // (loops that touch in a point are joined there already as far as cuts can tell)
    for (const v of from) rest.delete(v);
    if (!rest.size) break;
    const path = cheapestPath(s, graph, from, rest, cost);
    const fresh = path?.filter((e) => !cuts.has(e));
    if (!fresh?.length) break;
    for (const e of fresh) cuts.add(e);
    sheet = sheetOf(s, faces, cuts);
  }
  if (sheet.euler !== 1 || sheet.borders.length !== 1) {
    for (const e of handleCuts(s, faces, cuts)) cuts.add(e);
    sheet = sheetOf(s, faces, cuts);
  }
  let best: { sheet: Sheet; uv: Float64Array; score: number } | null = null;
  let without = 0;
  for (let round = 0; ; round++) {
    const uv = flattenChart(sheet.chart, how.steps);
    if (!uv) break;
    const { score, worst } = judge(sheet, uv);
    if (!best || score < best.score * 0.985) {
      best = { sheet, uv, score };
      without = 0;
    } else if (++without > 2) break;
    if (score <= tolerance || round >= MAX_CUTS || worst < 0) break;
    const border = new Set(sheet.borders.flat().map((v) => sheet.source[v]!));
    const path = cheapestPath(s, graph, [sheet.source[worst]!], border, cost);
    if (!path?.length) break;
    for (const e of path) cuts.add(e);
    sheet = sheetOf(s, faces, cuts);
  }
  if (!best) return [projectPiece(s, faces)];
  const piece = pieceOf(best.sheet, faces, s, best.uv, best.score);
  if (
    depth < MAX_HALVINGS &&
    faces.length > 1 &&
    (best.score > tolerance * 1.18 || overlapOf(trianglesOf(s, piece)) > 0.004)
  ) {
    const parts = divide(s, faces, graph);
    if (parts.length > 1) return parts.flatMap((h) => openUp(s, h, how, depth + 1));
  }
  return [piece];
}

/** Flat closed things (a stone, a cushion, a leaf) come apart into their two sides. */
function thinHalves(s: Surface, faces: number[]): number[][] | null {
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  for (const f of faces)
    for (const v of s.loops[f]!)
      for (let k = 0; k < 3; k++) {
        lo[k] = Math.min(lo[k]!, s.P[v * 3 + k]!);
        hi[k] = Math.max(hi[k]!, s.P[v * 3 + k]!);
      }
  const size = [0, 1, 2].map((k) => hi[k]! - lo[k]!);
  const thin = size.indexOf(Math.min(...size));
  const middle = [...size].sort((a, b) => a - b)[1]!;
  if (!(size[thin]! < 0.4 * middle)) return null;
  const sides = splitRegion(s, faces, (f) => (s.normals[f * 3 + thin]! >= 0 ? 0 : 1));
  // (crumbs, where the surface is uneven, would make more islands than they are worth)
  return sides.length === 2 ? sides : null;
}

/** Parts of a region by a number given to each face, without crumbs: those join their larger neighbour. */
function splitRegion(s: Surface, faces: number[], side: (f: number) => number): number[][] {
  const sides = new Map(faces.map((f) => [f, side(f)]));
  for (let round = 0; ; round++) {
    const sets = new DisjointSets(s.loops.length);
    const inside = new Set(faces);
    for (const f of faces)
      for (const i of s.edgeAt[f]!) {
        const e = s.edges[i]!;
        if (!e.open) continue;
        const g = e.faces[0] === f ? e.faces[1]! : e.faces[0]!;
        if (inside.has(g) && sides.get(f) === sides.get(g)) sets.join(f, g);
      }
    const parts = group(faces, (f) => sets.find(f));
    const crumbs = parts.filter((p) => p.length < Math.max(2, faces.length * 0.02));
    if (!crumbs.length || crumbs.length === parts.length || round > 3) return parts;
    for (const p of crumbs) for (const f of p) sides.set(f, 1 - sides.get(f)!);
  }
}

/**
 * Two parts of a region, divided where it is narrow: a sleeve from its coat at the armhole, a hand from its
 * arm. Of the lines at equal distance from one of its ends, the one that is short for what it divides.
 */
function divide(s: Surface, faces: number[], graph: Map<number, [number, number][]>): number[][] {
  const start = s.loops[faces[0]!]![0]!;
  const a = farthest(distances(s, graph, [start]));
  const b = farthest(distances(s, graph, [a]));
  const inside = new Set(faces);
  let best: { near: Set<number>; score: number } | null = null;
  const area = new Map(faces.map((f) => [f, loopArea(s, f)]));
  const total = [...area.values()].reduce((n, x) => n + x, 0);
  for (const end of [a, b]) {
    const d = distances(s, graph, [end]);
    const far = new Map(faces.map((f) => [f, middle(s, f, d)]));
    const order = [...faces].sort((f, g) => far.get(f)! - far.get(g)! || f - g);
    const near = new Set<number>();
    let line = 0;
    let part = 0;
    let at = -1;
    let least = Infinity;
    order.forEach((f, k) => {
      near.add(f);
      part += area.get(f)!;
      for (const i of s.edgeAt[f]!) {
        const e = s.edges[i]!;
        if (!e.open) continue;
        const g = e.faces[0] === f ? e.faces[1]! : e.faces[0]!;
        if (!inside.has(g)) continue;
        // (along a crease a line costs less, as a cut does)
        line += (near.has(g) ? -1 : 1) * (e.length * 0.5 + e.cost * 0.5);
      }
      const share = Math.min(part, total - part) / total;
      if (share < 0.06 || k === order.length - 1) return;
      const score = line / Math.sqrt(share);
      if (score < least) {
        least = score;
        at = k;
      }
    });
    if (at >= 0 && (!best || least < best.score))
      best = { near: new Set(order.slice(0, at + 1)), score: least };
  }
  if (!best) return [faces];
  const near = best.near;
  // the line without its teeth: a face goes over when more of its edges lie on the other side
  for (let round = 0; round < 6; round++) {
    let turned = 0;
    for (const f of faces) {
      let same = 0;
      let other = 0;
      for (const i of s.edgeAt[f]!) {
        const e = s.edges[i]!;
        if (!e.open) continue;
        const g = e.faces[0] === f ? e.faces[1]! : e.faces[0]!;
        if (!inside.has(g)) continue;
        if (near.has(g) === near.has(f)) same += e.length;
        else other += e.length;
      }
      if (other > same * 1.001) {
        if (near.has(f)) near.delete(f);
        else near.add(f);
        turned++;
      }
    }
    if (!turned) break;
  }
  const parts = splitRegion(s, faces, (f) => (near.has(f) ? 0 : 1));
  if (parts.length > 1) return parts;
  // (nothing narrow: what is nearer to the one end, and what to the other)
  const da = distances(s, graph, [a]);
  const db = distances(s, graph, [b]);
  return splitRegion(s, faces, (f) => (middle(s, f, da) <= middle(s, f, db) ? 0 : 1));
}

function middle(s: Surface, f: number, d: Map<number, number>): number {
  const loop = s.loops[f]!;
  return loop.reduce((n, v) => n + Math.min(1e9, d.get(v) ?? 1e9), 0) / loop.length;
}

function loopArea(s: Surface, f: number): number {
  const loop = s.loops[f]!;
  let area = 0;
  const p = (v: number, k: number) => s.P[v * 3 + k]! - s.P[loop[0]! * 3 + k]!;
  for (let i = 1; i + 1 < loop.length; i++) {
    const [a, b] = [loop[i]!, loop[i + 1]!];
    area += Math.hypot(
      p(a, 1) * p(b, 2) - p(a, 2) * p(b, 1),
      p(a, 2) * p(b, 0) - p(a, 0) * p(b, 2),
      p(a, 0) * p(b, 1) - p(a, 1) * p(b, 0),
    );
  }
  return area / 2;
}

/** Cuts through the handles of a region (the hole of a ring): what a spanning tree of its faces leaves over. */
function handleCuts(s: Surface, faces: number[], cuts: ReadonlySet<number>): number[] {
  const inside = new Set(faces);
  const inner = new Set<number>();
  for (const f of faces)
    for (const i of s.edgeAt[f]!) {
      const e = s.edges[i]!;
      if (e.open && !cuts.has(i) && inside.has(e.faces[0]!) && inside.has(e.faces[1]!)) inner.add(i);
    }
  // faces are joined over the dearest edges first: the cheap ones are left to be cut
  const sets = new DisjointSets(s.loops.length);
  const left = new Set<number>();
  for (const i of [...inner].sort((p, q) => s.edges[q]!.cost - s.edges[p]!.cost || p - q)) {
    const [f, g] = s.edges[i]!.faces as [number, number];
    if (sets.find(f) === sets.find(g)) left.add(i);
    else sets.join(f, g);
  }
  // twigs that end in the middle of the surface cut nothing
  const at = new Map<number, Set<number>>();
  for (const i of left)
    for (const v of [s.edges[i]!.a, s.edges[i]!.b]) {
      const set = at.get(v);
      if (set) set.add(i);
      else at.set(v, new Set([i]));
    }
  const held = new Set<number>();
  for (const f of faces)
    for (const i of s.edgeAt[f]!)
      if (!inner.has(i)) {
        held.add(s.edges[i]!.a);
        held.add(s.edges[i]!.b);
      }
  const ends = [...at.keys()].filter((v) => at.get(v)!.size === 1 && !held.has(v));
  while (ends.length) {
    const v = ends.pop()!;
    const [i] = at.get(v)!;
    if (i === undefined) continue;
    left.delete(i);
    const e = s.edges[i]!;
    for (const w of [e.a, e.b]) {
      at.get(w)!.delete(i);
      if (w !== v && at.get(w)!.size === 1 && !held.has(w)) ends.push(w);
    }
  }
  return [...left];
}

/**
 * How badly a flattened sheet is drawn out (1 = not at all): the mean of the stretch, weighed towards the
 * worst places; and the vertex where a cut would help most (−1: none).
 */
function judge(sheet: Sheet, uv: Float64Array): { score: number; worst: number } {
  const { chart } = sheet;
  const st = chartStretch(chart, uv);
  const n = chart.positions.length / 3;
  let area = 0;
  let sum = 0;
  let value = new Float64Array(n);
  const weight = new Float64Array(n);
  for (let t = 0; t < st.area.length; t++) {
    const drawn = Math.min(12, Math.max(st.max[t]!, 1 / st.min[t]!));
    const a = st.area[t]!;
    area += a;
    sum += a * drawn * drawn;
    for (let k = 0; k < 3; k++) {
      const v = chart.tris[t * 3 + k]!;
      value[v]! += a * (drawn - 1);
      weight[v]! += a;
    }
  }
  if (!(area > 0)) return { score: 1, worst: -1 };
  for (let v = 0; v < n; v++) if (weight[v]! > 0) value[v]! /= weight[v]!;
  // the worst place, not the worst sliver: smoothed over the neighbours
  for (let round = 0; round < 3; round++) {
    const next = value.slice();
    const count = new Float64Array(n).fill(1);
    for (let t = 0; t < chart.tris.length; t += 3)
      for (let k = 0; k < 3; k++) {
        const v = chart.tris[t + k]!;
        const w = chart.tris[t + ((k + 1) % 3)]!;
        next[v]! += value[w]!;
        next[w]! += value[v]!;
        count[v]!++;
        count[w]!++;
      }
    value = next.map((x, i) => x / count[i]!);
  }
  const border = new Set(sheet.borders.flat());
  let worst = -1;
  for (let v = 0; v < n; v++)
    if (!border.has(v) && (worst < 0 || value[v]! > value[worst]! + 1e-9)) worst = v;
  const flips = st.flipped / Math.max(1, st.area.length);
  return { score: Math.sqrt(sum / area) + Math.min(1, flips * 20), worst };
}

function pieceOf(sheet: Sheet, faces: number[], s: Surface, uv: Float64Array, stretch: number): Piece {
  const out = new Map<number, number[]>();
  for (const f of faces) {
    const c: number[] = [];
    for (let i = 0; i < s.loops[f]!.length; i++) {
      const v = sheet.vertexAt[sheet.first.get(f)! + i]!;
      c.push(uv[v * 2]!, uv[v * 2 + 1]!);
    }
    out.set(f, c);
  }
  return { faces, uv: out, stretch, projected: false };
}

/** Faces no map was found for, each laid flat along their mean normal. */
function projectPiece(s: Surface, faces: number[]): Piece {
  const n = [0, 0, 0];
  for (const f of faces) for (let k = 0; k < 3; k++) n[k]! += s.normals[f * 3 + k]!;
  let l = Math.hypot(n[0]!, n[1]!, n[2]!);
  if (!(l > 1e-6)) {
    for (let k = 0; k < 3; k++) n[k] = s.normals[faces[0]! * 3 + k]!;
    l = Math.hypot(n[0]!, n[1]!, n[2]!) || 1;
  }
  const z = n.map((x) => x / l);
  const up = Math.abs(z[2]!) < 0.9 ? [0, 0, 1] : [0, 1, 0];
  const x = [
    up[1]! * z[2]! - up[2]! * z[1]!,
    up[2]! * z[0]! - up[0]! * z[2]!,
    up[0]! * z[1]! - up[1]! * z[0]!,
  ];
  const xl = Math.hypot(x[0]!, x[1]!, x[2]!) || 1;
  const y = [z[1]! * x[2]! - z[2]! * x[1]!, z[2]! * x[0]! - z[0]! * x[2]!, z[0]! * x[1]! - z[1]! * x[0]!];
  const uv = new Map<number, number[]>();
  for (const f of faces)
    uv.set(
      f,
      s.loops[f]!.flatMap((v) => {
        const p = [0, 1, 2].map((k) => s.P[v * 3 + k]!);
        return [
          (p[0]! * x[0]! + p[1]! * x[1]! + p[2]! * x[2]!) / xl,
          (p[0]! * y[0]! + p[1]! * y[1]! + p[2]! * y[2]!) / xl,
        ];
      }),
    );
  return { faces, uv, stretch: 2, projected: true };
}

function trianglesOf(s: Surface, p: Piece): Float64Array {
  const out: number[] = [];
  for (const f of p.faces) {
    const uv = p.uv.get(f)!;
    for (const c of triangulateFaceCorners(s.mesh, f)) out.push(uv[c * 2]!, uv[c * 2 + 1]!);
  }
  return Float64Array.from(out);
}

/** The part of an island's own area where it lies on itself. */
function overlapOf(tris: Float64Array): number {
  const N = 192;
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (let i = 0; i < tris.length; i += 2) {
    x0 = Math.min(x0, tris[i]!);
    x1 = Math.max(x1, tris[i]!);
    y0 = Math.min(y0, tris[i + 1]!);
    y1 = Math.max(y1, tris[i + 1]!);
  }
  const k = N / Math.max(x1 - x0, y1 - y0, 1e-12);
  const count = new Uint8Array(N * N);
  // (a little within the square: the grid begins again at its border)
  const at = (i: number) => 0.001 + (0.998 * k * (tris[i]! - (i % 2 ? y0 : x0))) / N;
  for (let i = 0; i < tris.length; i += 6)
    countTriangle(count, N, at(i), at(i + 1), at(i + 2), at(i + 3), at(i + 4), at(i + 5));
  let once = 0;
  let twice = 0;
  for (const c of count) {
    if (c) once++;
    if (c > 1) twice++;
  }
  return once ? twice / once : 0;
}

/** Turns a piece so that what is up on the object is up in the map; a level one lies along its box. */
function standUp(s: Surface, p: Piece): void {
  // the direction in the map in which height rises, summed over the edges of the faces
  let u = 0;
  let v = 0;
  let sum = 0;
  for (const f of p.faces) {
    const loop = s.loops[f]!;
    const c = p.uv.get(f)!;
    for (let i = 0; i < loop.length; i++) {
      const j = (i + 1) % loop.length;
      const dz = s.P[loop[j]! * 3 + 2]! - s.P[loop[i]! * 3 + 2]!;
      const du = c[j * 2]! - c[i * 2]!;
      const dv = c[j * 2 + 1]! - c[i * 2 + 1]!;
      u += dz * du;
      v += dz * dv;
      sum += du * du + dv * dv;
    }
  }
  const rise = Math.hypot(u, v);
  const turn = rise > 0.12 * sum ? Math.PI / 2 - Math.atan2(v, u) : boxTurn(trianglesOf(s, p));
  const co = Math.cos(turn);
  const si = Math.sin(turn);
  for (const [f, c] of p.uv) {
    const out = c.slice();
    for (let k = 0; k < c.length; k += 2) {
      out[k] = co * c[k]! - si * c[k + 1]!;
      out[k + 1] = si * c[k]! + co * c[k + 1]!;
    }
    p.uv.set(f, out);
  }
}

/** The turn that gives points the smallest box, tried in steps of 5 degrees. */
function boxTurn(tris: Float64Array): number {
  let best = 0;
  let least = Infinity;
  for (let d = 0; d < 90; d += 5) {
    const co = Math.cos((d * Math.PI) / 180);
    const si = Math.sin((d * Math.PI) / 180);
    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    for (let i = 0; i < tris.length; i += 2) {
      const x = co * tris[i]! - si * tris[i + 1]!;
      const y = si * tris[i]! + co * tris[i + 1]!;
      x0 = Math.min(x0, x);
      x1 = Math.max(x1, x);
      y0 = Math.min(y0, y);
      y1 = Math.max(y1, y);
    }
    const area = (x1 - x0) * (y1 - y0);
    if (area < least * 0.999) {
      least = area;
      best = (d * Math.PI) / 180;
    }
  }
  return best;
}

// ---------------------------------------------------------------- unfolding

/** Pieces above which nothing is unfolded (it takes the square of their number). */
const MAX_UNFOLD = 400;

/** Joins flat pieces along edges they share, as long as nothing lies on itself by it. */
function unfold(s: Surface, pieces: Piece[]): Piece[] {
  if (pieces.length < 2 || pieces.length > MAX_UNFOLD) return pieces;
  const list: (Piece | null)[] = pieces.slice();
  const owner = new Map<number, number>();
  pieces.forEach((p, i) => p.faces.forEach((f) => owner.set(f, i)));
  const sets = new DisjointSets(pieces.length);
  const around = pieces.map(() => 0);
  /** The edges two pieces share. */
  const shared = new Map<string, number[]>();
  s.edges.forEach((e, i) => {
    const own = [...new Set(e.faces.map((f) => owner.get(f)!))];
    if (own.length === 1 && e.faces.length === 2) return;
    for (const p of own) around[p]! += e.length;
    if (!e.open || own.length !== 2) return;
    const key = own.sort((a, b) => a - b).join();
    const run = shared.get(key);
    if (run) run.push(i);
    else shared.set(key, [i]);
  });
  const runs = [...shared].map(([key, edges]) => {
    const [a, b] = key.split(',').map(Number) as [number, number];
    return { a, b, edges, length: edges.reduce((n, i) => n + s.edges[i]!.length, 0) };
  });
  // longest first; by how it lies when equal: the front and the sides hang together, the rest joins them
  runs.sort((p, q) => q.length - p.length || p.a - q.a || p.b - q.b);
  for (const r of runs) {
    if (r.length < 0.17 * Math.min(around[r.a]!, around[r.b]!)) continue;
    const i = sets.find(r.a);
    const j = sets.find(r.b);
    if (i === j) continue;
    const joint = join(s, list[i]!, list[j]!, r.edges);
    if (!joint) continue;
    sets.join(i, j);
    const at = sets.find(i);
    list[at] = joint;
    list[at === i ? j : i] = null;
  }
  return list.filter((p): p is Piece => p !== null);
}

/** Piece `b` laid against piece `a` along edges both have; null when it does not fit there. */
function join(s: Surface, a: Piece, b: Piece, edges: number[]): Piece | null {
  if (a.projected || b.projected || a.stretch > 1.08 || b.stretch > 1.08) return null;
  const corner = (p: Piece, e: Edge, v: number): [number, number] => {
    const k = p.uv.has(e.faces[0]!) ? 0 : 1;
    const loop = s.loops[e.faces[k]!]!;
    const c = loop[e.corners[k]!] === v ? e.corners[k]! : (e.corners[k]! + 1) % loop.length;
    const uv = p.uv.get(e.faces[k]!)!;
    return [uv[c * 2]!, uv[c * 2 + 1]!];
  };
  // where b's ends of the edges come to lie on a's: the best turn and shift
  const fit = (use: number[]) => {
    const pairs = use.flatMap((i) => {
      const e = s.edges[i]!;
      return [e.a, e.b].map((v) => [corner(a, e, v), corner(b, e, v)] as const);
    });
    const n = pairs.length;
    const m = [0, 0, 0, 0];
    for (const [p, q] of pairs) [p[0], p[1], q[0], q[1]].forEach((x, k) => (m[k]! += x / n));
    let co = 0;
    let si = 0;
    for (const [p, q] of pairs) {
      const [px, py, qx, qy] = [p[0] - m[0]!, p[1] - m[1]!, q[0] - m[2]!, q[1] - m[3]!];
      co += qx * px + qy * py;
      si += qx * py - qy * px;
    }
    const l = Math.hypot(co, si) || 1;
    co /= l;
    si /= l;
    const move = (x: number, y: number): [number, number] => [
      co * (x - m[2]!) - si * (y - m[3]!) + m[0]!,
      si * (x - m[2]!) + co * (y - m[3]!) + m[1]!,
    ];
    const length = use.reduce((x, i) => x + s.edges[i]!.length, 0);
    const off = Math.max(...pairs.map(([p, q]) => Math.hypot(...move(...q).map((x, k) => x - p[k]!))));
    return { move, off: off / Math.max(length, 1e-12), use };
  };
  let best = fit(edges);
  if (best.off > 0.01) {
    // round a corner: only along the longest straight part
    const longest = edges.reduce((p, q) => (s.edges[q]!.length > s.edges[p]!.length ? q : p));
    best = fit([longest]);
    const total = edges.reduce((x, i) => x + s.edges[i]!.length, 0);
    if (best.off > 0.01 || s.edges[longest]!.length < 0.3 * total) return null;
  }
  const uv = new Map(a.uv);
  for (const [f, c] of b.uv) {
    const out = c.slice();
    for (let k = 0; k < c.length; k += 2) [out[k], out[k + 1]] = best.move(c[k]!, c[k + 1]!);
    uv.set(f, out);
  }
  // the shared corners become one place (every corner of b there moves, so that b stays whole)
  const moved = new Map<number, { was: [number, number]; at: [number, number] }[]>();
  for (const i of best.use) {
    const e = s.edges[i]!;
    for (const v of [e.a, e.b]) {
      const one = { was: corner(b, e, v), at: corner(a, e, v) };
      const list = moved.get(v);
      if (list) list.push(one);
      else moved.set(v, [one]);
    }
  }
  for (const f of b.faces)
    s.loops[f]!.forEach((v, c) => {
      const from = b.uv.get(f)!;
      const to = moved
        .get(v)
        ?.find(({ was }) => Math.abs(from[c * 2]! - was[0]) + Math.abs(from[c * 2 + 1]! - was[1]) < 1e-9);
      if (to) uv.get(f)!.splice(c * 2, 2, ...to.at);
    });
  const joint: Piece = {
    faces: [...a.faces, ...b.faces].sort((x, y) => x - y),
    uv,
    stretch: Math.max(a.stretch, b.stretch),
    projected: false,
  };
  const tris = trianglesOf(s, joint);
  if (overlapOf(tris) > 0.002 || fill(tris) < 0.38) return null;
  return joint;
}

/** The part of its box that an island covers. */
function fill(tris: Float64Array): number {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  let area = 0;
  const turn = boxTurn(tris);
  const co = Math.cos(turn);
  const si = Math.sin(turn);
  for (let i = 0; i < tris.length; i += 2) {
    const x = co * tris[i]! - si * tris[i + 1]!;
    const y = si * tris[i]! + co * tris[i + 1]!;
    x0 = Math.min(x0, x);
    x1 = Math.max(x1, x);
    y0 = Math.min(y0, y);
    y1 = Math.max(y1, y);
  }
  for (let i = 0; i < tris.length; i += 6)
    area += Math.abs(
      (tris[i + 2]! - tris[i]!) * (tris[i + 5]! - tris[i + 1]!) -
        (tris[i + 3]! - tris[i + 1]!) * (tris[i + 4]! - tris[i]!),
    );
  return area / 2 / Math.max((x1 - x0) * (y1 - y0), 1e-18);
}
