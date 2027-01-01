import type { Vec3 } from '../../math/types';
import type { MeshData } from '../types';
import { cloneMesh, pruneEdgeData } from '../types';
import { convexHull } from '../../physics/quickhull';
import { type MeshSelection, selectedVertexSet, selectionFromFaces } from '../selection';
import { faceNormalRaw } from '../normals';
import { buildTopology } from '../topology';
import { textureScale } from './cap';
import { edgeChains } from './chains';
import { trisToQuads } from './tris';
import type { MeshOpResult } from './types';
import {
  addVertexFrom,
  allFaceRecs,
  directedEdgeFaces,
  type FaceRec,
  makeFace,
  orientationVote,
  planeBasis,
  polygonNormal,
  pushTo,
  removeUnusedAmong,
  requireNonEmpty,
  vpos,
  writeFaces,
} from './util';

/*
 * New faces from selected edges and vertices: a grid of quads between borders, and the convex hull.
 */

export interface GridFillOptions {
  /** Edges along the first side of a loop (0: the corners are found). */
  span?: number;
  /** Turns the corners along the loop by this many vertices. */
  offset?: number;
  /** Plain straight lines between the two long sides, instead of a surface that follows all four. */
  simple?: boolean;
}

/** Grid Fill: quads between two chains with the same number of vertices, or inside a closed loop. */
export function gridFill(
  src: MeshData,
  sel: MeshSelection,
  opts: GridFillOptions = {},
): MeshOpResult & { quads: number } {
  const topo = buildTopology(src);
  const open = [...sel.edges].filter((k) => {
    const e = topo.edgeIndex.get(k);
    return e !== undefined && topo.edgeFaces[e].length < 2;
  });
  requireNonEmpty(open.length, 'border edges');
  const chains = edgeChains(open, 'the border');
  /** The four sides: bottom and top run the same way, left and right from bottom to top. */
  let bottom: number[];
  let top: number[];
  let left: number[] | null = null;
  let right: number[] | null = null;
  if (chains.length === 1 && chains[0].closed) {
    const loop = chains[0].verts;
    const n = loop.length;
    if (n < 4 || n % 2)
      throw new Error(`The loop has ${n} vertices: a grid needs an even number, at least 4`);
    const half = n / 2;
    const wanted = Math.floor(opts.span ?? 0);
    if (wanted >= half) throw new Error(`span must be smaller than half of the loop: 1…${half - 1}`);
    const sharp = loop.map((v, i) =>
      turn(vpos(src, loop[(i + n - 1) % n]), vpos(src, v), vpos(src, loop[(i + 1) % n])),
    );
    const middle = Math.max(1, Math.round(half / 2));
    let best = { score: -Infinity, start: 0, span: wanted || middle };
    for (let span = wanted || 1; span <= (wanted || half - 1); span++)
      for (let s = 0; s < half; s++) {
        const corners = [s, s + span, s + half, s + half + span].map((i) => sharp[i % n]);
        // four sharp corners; among equals the squarest grid
        const score = corners.reduce((x, y) => x + y, 0) - (0.05 * Math.abs(span - half / 2)) / half;
        if (score > best.score + 1e-6) best = { score, start: s, span };
      }
    const start = (((best.start + Math.floor(opts.offset ?? 0)) % n) + n) % n;
    const at = (i: number): number => loop[(start + i) % n];
    const range = (a: number, b: number): number[] => Array.from({ length: b - a + 1 }, (_, i) => at(a + i));
    bottom = range(0, best.span);
    right = range(best.span, half);
    top = range(half, half + best.span).reverse();
    left = range(half + best.span, n).reverse();
  } else {
    if (chains.length !== 2 || chains.some((c) => c.closed))
      throw new Error('Select one closed border loop, or two open chains with the same number of vertices');
    bottom = chains[0].verts;
    top = chains[1].verts;
    if (bottom.length !== top.length)
      throw new Error(
        `The two chains have ${bottom.length} and ${top.length} vertices: they must have the same number`,
      );
    const d = (a: number, b: number): number => dist(vpos(src, a), vpos(src, b));
    const e = top.length - 1;
    if (d(bottom[0], top[0]) + d(bottom[e], top[e]) > d(bottom[0], top[e]) + d(bottom[e], top[0]) + 1e-9)
      top = top.slice().reverse();
  }
  const cols = bottom.length;
  let rows: number;
  if (left && right) rows = left.length;
  else {
    // as many rows as make the quads about square
    const mid = Math.floor((cols - 1) / 2);
    let along = 0;
    for (let i = 0; i + 1 < cols; i++)
      along += dist(vpos(src, bottom[i]), vpos(src, bottom[i + 1])) / (cols - 1);
    const across = dist(vpos(src, bottom[mid]), vpos(src, top[mid]));
    rows = Math.min(200, Math.max(1, Math.round(across / (along || 1)))) + 1;
  }
  // (two sides of one face are no opening)
  const loop4 = rows === 2 && cols === 2 ? cornerKey([...bottom, ...top]) : null;
  if (loop4 && src.faces.some((f) => f.length === 4 && cornerKey(f) === loop4))
    throw new Error('A face fills this loop already: select the border of an opening');
  const m = cloneMesh(src);
  const p = (v: number): Vec3 => vpos(src, v);
  const grid: number[][] = [];
  for (let r = 0; r < rows; r++) {
    const row: number[] = [];
    const v = r / (rows - 1);
    for (let c = 0; c < cols; c++) {
      const u = c / (cols - 1);
      if (r === 0) row.push(bottom[c]);
      else if (r === rows - 1) row.push(top[c]);
      else if (left && c === 0) row.push(left[r]);
      else if (right && c === cols - 1) row.push(right[r]);
      else {
        const src4: [number, number][] =
          !left || !right || opts.simple
            ? [
                [bottom[c], 1 - v],
                [top[c], v],
              ]
            : [
                // a Coons patch: both pairs of sides less what the corners count twice
                [bottom[c], 1 - v],
                [top[c], v],
                [left[r], 1 - u],
                [right[r], u],
                [bottom[0], -(1 - u) * (1 - v)],
                [bottom[cols - 1], -u * (1 - v)],
                [top[0], -(1 - u) * v],
                [top[cols - 1], -u * v],
              ];
        const q: Vec3 = [0, 0, 0];
        for (const [x, w] of src4) for (let k = 0; k < 3; k++) q[k] += p(x)[k] * w;
        row.push(
          addVertexFrom(
            m,
            q,
            src4.map((x) => x[0]),
            src4.map((x) => x[1]),
          ),
        );
      }
    }
    grid.push(row);
  }
  const quads: number[][] = [];
  for (let r = 0; r + 1 < rows; r++)
    for (let c = 0; c + 1 < cols; c++)
      quads.push([grid[r][c], grid[r][c + 1], grid[r + 1][c + 1], grid[r + 1][c]]);
  const border = [...bottom, ...grid.slice(1).map((r) => r[cols - 1]), ...top.slice(0, -1).reverse()];
  for (let r = rows - 2; r > 0; r--) border.push(grid[r][0]);
  const flip = orientationVote(directedEdgeFaces(src), border) < 0;
  const likeFace = bottom.map((v) => topo.vertFaces[v][0]).find((f) => f !== undefined) ?? null;
  const recs = allFaceRecs(src);
  const like = likeFace === null ? null : recs[likeFace];
  const uvAt = flatTexture(m, border, likeFace, flip);
  const added = quads.map((q) => {
    const loop = flip ? q.slice().reverse() : q;
    return makeFace(m, loop, like, loop.flatMap(uvAt), true);
  });
  const selected = writeFaces(m, [...recs, ...added]);
  pruneEdgeData(m);
  return { mesh: m, selection: selectionFromFaces(m, selected), quads: quads.length };
}

/** The same for faces with the same corners. */
const cornerKey = (f: readonly number[]): string =>
  f
    .slice()
    .sort((a, b) => a - b)
    .join();

const dist = (a: Vec3, b: Vec3): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/** How sharply a border turns at a vertex: 0 straight on, 1 at a right angle, 2 back. */
function turn(a: Vec3, b: Vec3, c: Vec3): number {
  const l = dist(a, b) * dist(b, c);
  if (!(l > 0)) return 0;
  const d =
    ((b[0] - a[0]) * (c[0] - b[0]) + (b[1] - a[1]) * (c[1] - b[1]) + (b[2] - a[2]) * (c[2] - b[2])) / l;
  return 1 - d;
}

/** Texture places for new faces: laid flat on the plane of their border, as large as on the face beside. */
function flatTexture(
  m: MeshData,
  border: readonly number[],
  like: number | null,
  flip: boolean,
): (v: number) => [number, number] {
  const n = polygonNormal(border.map((v) => vpos(m, v)));
  const l = Math.hypot(...n) || 1;
  const s = flip ? -1 / l : 1 / l;
  const [t, b] = planeBasis([n[0] * s, n[1] * s, n[2] * s]);
  const scale = textureScale(m, like);
  const o = vpos(m, border[0]);
  return (v) => {
    const q = vpos(m, v);
    const d = [q[0] - o[0], q[1] - o[1], q[2] - o[2]];
    return [
      (d[0] * t[0] + d[1] * t[1] + d[2] * t[2]) * scale,
      (d[0] * b[0] + d[1] * b[1] + d[2] * b[2]) * scale,
    ];
  };
}

export interface HullOptions {
  /** Delete selected vertices inside the hull that nothing else uses, and the selected faces that are not on it. */
  deleteUnused?: boolean;
  /** Join triangles in pairs to quads and flat ones to larger faces. */
  joinTriangles?: boolean;
}

/**
 * Convex Hull: closed convex skin around the selected vertices, on these vertices. Faces that lie on it
 * already stay as they are, with their texture and material.
 */
export function convexHullOf(
  src: MeshData,
  sel: MeshSelection,
  opts: HullOptions = {},
): MeshOpResult & { hull_faces: number } {
  const verts = [...selectedVertexSet(src, sel)].sort((a, b) => a - b);
  if (verts.length < 4) throw new Error('A convex hull needs at least four selected vertices');
  const at = new Map<string, number>();
  const key = (p: Vec3): string => p.map((x) => x + 0).join(',');
  const cloud: number[] = [];
  for (const v of verts) {
    const p = vpos(src, v);
    if (!at.has(key(p))) at.set(key(p), v);
    cloud.push(...p);
  }
  const hull = convexHull(cloud);
  if (!hull || hull.dimension < 3)
    throw new Error('The selected vertices lie in one plane: they enclose no space');
  const number = hull.faces.map((f) =>
    f.map((i) => at.get(key([hull.points[i * 3], hull.points[i * 3 + 1], hull.points[i * 3 + 2]]))),
  );
  if (number.some((f) => f.some((v) => v === undefined)))
    throw new Error('The hull could not be built on the vertices');
  const skin = number as number[][];
  const skinAt = new Map<number, number[]>();
  skin.forEach((f, h) => f.forEach((v) => pushTo(skinAt, v, h)));
  /** The faces of the hull that a face of the mesh covers, also as triangles of a bent quad; else none. */
  const coveredBy = (face: readonly number[]): number[] => {
    const corners = new Set(face);
    const found = [...new Set(face.flatMap((v) => skinAt.get(v) ?? []))].filter((h) =>
      skin[h].every((v) => corners.has(v)),
    );
    return found.reduce((n, h) => n + skin[h].length - 2, 0) === face.length - 2 ? found : [];
  };
  let base = cloneMesh(src);
  const chosen = new Set(verts);
  const used = new Set(skin.flat());
  let keep = new Map<number, number>(verts.map((v) => [v, v]));
  const tidy = opts.deleteUnused ?? true;
  /** Faces of the mesh that are faces of the hull, and the hull's faces that are not needed for it. */
  const there = new Set<number>();
  const covered = new Set<number>();
  src.faces.forEach((f, i) => {
    const on = f.every((v) => chosen.has(v)) ? coveredBy(f) : [];
    if (!on.length) return;
    const n = faceNormalRaw(src, i);
    const out = hull.normals[on[0]];
    // (one that looks inwards is replaced)
    if (tidy && n[0] * out[0] + n[1] * out[1] + n[2] * out[2] <= 0) return;
    if (tidy && on.some((h) => covered.has(h))) return;
    there.add(i);
    for (const h of on) covered.add(h);
  });
  const likeSrc = src.faces.findIndex((f) => f.every((v) => chosen.has(v)));
  if (tidy) {
    // faces, wires and vertices of the selection that the hull replaces
    const recs = allFaceRecs(base).filter((r, f) => there.has(f) || !r.v.every((v) => chosen.has(v)));
    writeFaces(base, recs);
    const wires: number[] = [];
    for (let i = 0; i + 1 < base.looseEdges.length; i += 2)
      if (!(chosen.has(base.looseEdges[i]) && chosen.has(base.looseEdges[i + 1])))
        wires.push(base.looseEdges[i], base.looseEdges[i + 1]);
    base.looseEdges = wires;
    const remap = removeUnusedAmong(
      base,
      verts.filter((v) => !used.has(v)),
    );
    keep = new Map(verts.map((v) => [v, remap[v]]));
  }
  const loops = skin.filter((_, h) => !covered.has(h)).map((f) => f.map((v) => keep.get(v)!));
  const like =
    likeSrc < 0 ? null : { mat: src.faceMaterials[likeSrc] ?? 0, smooth: src.faceSmooth[likeSrc] ?? false };
  const scale = textureScale(src, likeSrc < 0 ? null : likeSrc);
  const stayed = new Set([...there].map((i) => cornerKey(src.faces[i].map((v) => keep.get(v)!))));
  const recs = allFaceRecs(base).map((r) => (stayed.has(cornerKey(r.v)) ? { ...r, sel: true } : r));
  const faces: FaceRec[] = [];
  for (const loop of loops) {
    const n = polygonNormal(loop.map((v) => vpos(base, v)));
    const l = Math.hypot(...n) || 1;
    const [t, b] = planeBasis([n[0] / l, n[1] / l, n[2] / l]);
    const uv = loop.flatMap((v) => {
      const q = vpos(base, v);
      return [
        (q[0] * t[0] + q[1] * t[1] + q[2] * t[2]) * scale,
        (q[0] * b[0] + q[1] * b[1] + q[2] * b[2]) * scale,
      ];
    });
    faces.push(makeFace(base, loop, like, uv, true));
  }
  let added = writeFaces(base, [...recs, ...faces]);
  pruneEdgeData(base);
  let selection = selectionFromFaces(base, added);
  if (opts.joinTriangles ?? true) {
    const joined = trisToQuads(base, selection, {});
    base = joined.mesh;
    selection = joined.selection;
    added = [...selection.faces];
  }
  return { mesh: base, selection, hull_faces: added.length };
}
