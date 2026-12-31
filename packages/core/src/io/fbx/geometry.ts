import type { Mat4 } from '../../math/types';
import { determinant4 } from '../../math/mat4';
import { srgbToLinear } from '../../render/color';
import { createMesh, edgeKey, type EdgeAttr, type MeshData } from '../../mesh/types';
import { triangulateFaceCorners } from '../../mesh/triangulate';
import { FbxError, childOf, childrenOf, numberOf, numbersOf, textOf, type FbxNode } from './container';

/*
 * Shapes: the polygons of a Geometry with what its layers say about them. Vertices keep their places in the list, so
 * that skins and blend shapes find them again.
 */

export interface FbxMesh {
  mesh: MeshData;
  /** Subdivision the program showed it with. */
  subdivision: { preview: number; render: number } | null;
}

/** How a layer hands out its values: for a polygon, one of its corners, that corner's vertex. */
interface Layer {
  mapping: string;
  /** Place in the values for a corner; -1: none. */
  at: (polygon: number, corner: number, vertex: number) => number;
  values: ArrayLike<number>;
}

const LAYERS = {
  LayerElementNormal: ['Normals', 'NormalsIndex', 3],
  LayerElementUV: ['UV', 'UVIndex', 2],
  LayerElementColor: ['Colors', 'ColorIndex', 4],
  LayerElementMaterial: ['Materials', '', 1],
  LayerElementSmoothing: ['Smoothing', '', 1],
  LayerElementEdgeCrease: ['EdgeCrease', '', 1],
  LayerElementHole: ['Hole', '', 1],
} as const;

function layerOf(n: FbxNode, kind: keyof typeof LAYERS): Layer | null {
  // the one the first layer names, else the first there is
  const all = childrenOf(n, kind);
  const named = childrenOf(childrenOf(n, 'Layer')[0], 'LayerElement').find(
    (e) => textOf(childOf(e, 'Type')) === kind,
  );
  const index = numberOf(childOf(named, 'TypedIndex'));
  const e = all.find((x) => numberOf(x) === index) ?? all[0];
  if (!e) return null;
  const [data, list, size] = LAYERS[kind];
  const values = numbersOf(childOf(e, data));
  if (!values.length) return null;
  const mapping = textOf(childOf(e, 'MappingInformationType'));
  const index2 = list ? numbersOf(childOf(e, list)) : null;
  const indirect = !!index2?.length && textOf(childOf(e, 'ReferenceInformationType')) !== 'Direct';
  const count = Math.floor(values.length / size);
  const pick = (i: number): number => {
    const k = indirect ? (i < index2.length ? index2[i] : -1) : i;
    return k >= 0 && k < count ? k : -1;
  };
  const at: Layer['at'] =
    mapping === 'ByPolygonVertex'
      ? (_p, c) => pick(c)
      : mapping === 'ByVertice' || mapping === 'ByVertex'
        ? (_p, _c, v) => pick(v)
        : mapping === 'ByPolygon'
          ? (p) => pick(p)
          : mapping === 'AllSame'
            ? () => pick(0)
            : () => -1;
  return { mapping, at, values };
}

/** Corners of one direction: 0.26° for the same, what a polygon that is not quite flat has against its own. */
const SAME = 0.99999;
const NEAR_FLAT = Math.cos((2 * Math.PI) / 180);
/** An edge is sharp where its two sides differ by more than this. */
const EDGE = Math.cos((0.8 * Math.PI) / 180);

/**
 * A mesh of the file, its points multiplied with `place` (file units → the object's own space); mirrored places turn
 * the polygons round so that they still face outwards.
 */
export function meshOf(n: FbxNode, place: Readonly<Mat4>, warn: (m: string) => void): FbxMesh {
  const points = numbersOf(childOf(n, 'Vertices'));
  const count = Math.floor(points.length / 3);
  const m = place;
  const positions = new Array<number>(3 * count);
  let broken = 0;
  for (let i = 0; i < count; i++) {
    let [x, y, z] = [points[3 * i], points[3 * i + 1], points[3 * i + 2]];
    if (!(Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z))) {
      broken++;
      [x, y, z] = [0, 0, 0];
    }
    for (let k = 0; k < 3; k++) positions[3 * i + k] = m[k] * x + m[4 + k] * y + m[8 + k] * z + m[12 + k] + 0;
  }
  if (broken) warn(`${broken} vertices have no place in the file: they were put at the middle`);

  const loop = numbersOf(childOf(n, 'PolygonVertexIndex'));
  const flip = determinant4(place) < 0;
  const normals = layerOf(n, 'LayerElementNormal');
  const uv = layerOf(n, 'LayerElementUV');
  const paint = layerOf(n, 'LayerElementColor');
  const material = layerOf(n, 'LayerElementMaterial');
  const smoothing = layerOf(n, 'LayerElementSmoothing');
  const hole = layerOf(n, 'LayerElementHole');
  if (childrenOf(n, 'LayerElementUV').length > 1) warn('Only the first UV map of a mesh is taken');

  const faces: number[][] = [];
  /** The file's corner of every corner of a face. */
  const cornersOf: number[][] = [];
  const polygonOf: number[] = [];
  const loose: number[] = [];
  let odd = 0;
  let start = 0;
  let polygon = 0;
  for (let i = 0; i < loop.length; i++) {
    if (loop[i] >= 0) continue;
    const corners: number[] = [];
    for (let c = start; c <= i; c++) {
      const v = loop[c] < 0 ? -loop[c] - 1 : loop[c];
      if (v < count) corners.push(c);
      else odd++;
    }
    const vertexAt = (c: number) => (loop[c] < 0 ? -loop[c] - 1 : loop[c]);
    const p = polygon++;
    start = i + 1;
    // the same vertex twice in a row is one corner
    const kept = corners.filter(
      (c, k) => vertexAt(c) !== vertexAt(corners[(k + corners.length - 1) % corners.length]),
    );
    const own = kept.map(vertexAt);
    const unique = new Set(own).size;
    if (unique === 2) loose.push(...[...new Set(own)]);
    if (unique < 3) {
      if (unique !== 2) odd++;
      continue;
    }
    if (hole && hole.values[hole.at(p, kept[0], own[0])] > 0) continue;
    const put = (list: number[]) => {
      if (flip) list.reverse();
      faces.push(list.map((k) => own[k]));
      cornersOf.push(list.map((k) => kept[k]));
      polygonOf.push(p);
    };
    if (unique === own.length) put(own.map((_v, k) => k));
    else {
      // a polygon round a hole touches a vertex twice: it is cut into triangles
      const flat = createMesh({
        positions: own.flatMap((v) => positions.slice(3 * v, 3 * v + 3)),
        faces: [own.map((_v, k) => k)],
      });
      const t = triangulateFaceCorners(flat, 0);
      for (let k = 0; k + 2 < t.length; k += 3)
        if (new Set([own[t[k]], own[t[k + 1]], own[t[k + 2]]]).size === 3) put([t[k], t[k + 1], t[k + 2]]);
    }
  }
  if (odd) warn(`${odd} polygons or corners of a mesh are broken in the file and were left out`);
  if (loop.length && !faces.length && !loose.length)
    throw new FbxError('The file is damaged: none of the polygons of a mesh can be read');
  // a line: a chain of points
  const line = numbersOf(childOf(n, 'PointsIndex'));
  for (let i = 0; i + 1 < line.length; i++) {
    const v = line[i + 1] < 0 ? -line[i + 1] - 1 : line[i + 1];
    if (line[i] >= 0 && line[i] < count && v < count && v !== line[i]) loose.push(line[i], v);
  }

  const smooth = new Array<boolean>(faces.length).fill(false);
  const edgeAttrs: Record<string, EdgeAttr> = {};
  if (normals)
    shadeByNormals(positions, faces, cornersOf, polygonOf, normals, place, flip, smooth, edgeAttrs);
  else if (smoothing) shadeBySmoothing(n, loop, count, faces, polygonOf, smoothing, smooth, edgeAttrs);
  const crease = layerOf(n, 'LayerElementEdgeCrease');
  if (crease?.mapping === 'ByEdge')
    eachEdge(n, loop, count, (e, a, b) => {
      const v = crease.values[e];
      if (v > 0) edgeAttrs[edgeKey(a, b)] = { ...edgeAttrs[edgeKey(a, b)], crease: Math.min(1, v) };
    });

  const uvs = uv
    ? faces.map((f, k) =>
        f.flatMap((v, i) => {
          const at = uv.at(polygonOf[k], cornersOf[k][i], v);
          const [x, y] = at < 0 ? [0, 0] : [uv.values[2 * at], uv.values[2 * at + 1]];
          return [Number.isFinite(x) ? x : 0, Number.isFinite(y) ? y : 0];
        }),
      )
    : null;
  const slot = (k: number) => {
    if (!material) return 0;
    const at = material.at(polygonOf[k], cornersOf[k][0], faces[k][0]);
    return at < 0 ? 0 : Math.max(0, Math.trunc(material.values[at]) || 0);
  };
  const level = (name: string) => Math.max(0, Math.min(6, Math.round(numberOf(childOf(n, name)))));
  const divided = numberOf(childOf(n, 'Smoothness')) >= 2 && level('PreviewDivisionLevels') > 0;
  return {
    mesh: createMesh({
      positions,
      faces,
      faceMaterials: faces.map((_f, k) => slot(k)),
      faceSmooth: smooth,
      uvs,
      colors: paint ? colorsOf(paint, count, faces, cornersOf, polygonOf, warn) : null,
      edgeAttrs,
      looseEdges: loose,
    }),
    subdivision: divided
      ? { preview: level('PreviewDivisionLevels'), render: level('RenderDivisionLevels') }
      : null,
  };
}

/** Colours are kept for a vertex here, for a corner in the file: the mean of its corners. */
function colorsOf(
  paint: Layer,
  count: number,
  faces: readonly number[][],
  corners: readonly number[][],
  polygons: readonly number[],
  warn: (m: string) => void,
): number[] {
  const sum = new Float64Array(4 * count);
  const many = new Uint32Array(count);
  const first = new Int32Array(count).fill(-1);
  let mixed = false;
  faces.forEach((f, k) =>
    f.forEach((v, i) => {
      const at = paint.at(polygons[k], corners[k][i], v);
      if (at < 0) return;
      const c = [0, 1, 2, 3].map((j) => paint.values[4 * at + j]);
      if (!c.every(Number.isFinite)) return;
      for (let j = 0; j < 4; j++) sum[4 * v + j] += j < 3 ? srgbToLinear(Math.max(0, c[j])) : c[j];
      many[v]++;
      if (first[v] < 0) first[v] = at;
      else if (first[v] !== at && !mixed)
        mixed = c.some((x, j) => Math.abs(x - paint.values[4 * first[v] + j]) > 0.02);
    }),
  );
  if (mixed) warn('Colours that change at an edge of a mesh run into each other: they are kept for a vertex');
  return Array.from(sum, (x, i) => (many[i >> 2] ? x / many[i >> 2] : 1));
}

/** The edges a mesh lists, for what its layers say about edges: their number and their two vertices. */
function eachEdge(
  n: FbxNode,
  loop: ArrayLike<number>,
  count: number,
  fn: (edge: number, a: number, b: number) => void,
): void {
  const edges = numbersOf(childOf(n, 'Edges'));
  const starts = new Int32Array(loop.length);
  for (let i = 0, s = 0; i < loop.length; i++) {
    starts[i] = s;
    if (loop[i] < 0) s = i + 1;
  }
  const vertex = (i: number) => (loop[i] < 0 ? -loop[i] - 1 : loop[i]);
  for (let e = 0; e < edges.length; e++) {
    const c = edges[e];
    if (!(c >= 0 && c < loop.length)) continue;
    const [a, b] = [vertex(c), vertex(loop[c] < 0 ? starts[c] : c + 1)];
    if (a !== b && a < count && b < count) fn(e, a, b);
  }
}

type Attrs = Record<string, EdgeAttr>;

/** Smooth faces and sharp edges, as the normals of the file show them. */
function shadeByNormals(
  positions: readonly number[],
  faces: readonly number[][],
  corners: readonly number[][],
  polygons: readonly number[],
  normals: Layer,
  place: Readonly<Mat4>,
  flip: boolean,
  smooth: boolean[],
  attrs: Attrs,
): void {
  let total = 0;
  const first = faces.map((f) => (total += f.length) - f.length);
  const dirs = new Float32Array(3 * total);
  // normals turn with the inverse transpose of the place
  const [a, b, c, d, e, f, g, h, i] = [0, 1, 2, 4, 5, 6, 8, 9, 10].map((k) => place[k]);
  const way = flip ? -1 : 1;
  const co = [e * i - f * h, f * g - d * i, d * h - e * g, c * h - b * i, a * i - c * g, b * g - a * h];
  const cf = [...co, b * f - c * e, c * d - a * f, a * e - b * d];
  faces.forEach((face, k) =>
    face.forEach((v, j) => {
      const at = normals.at(polygons[k], corners[k][j], v);
      if (at < 0) return;
      const [x, y, z] = [normals.values[3 * at], normals.values[3 * at + 1], normals.values[3 * at + 2]];
      const n = [0, 1, 2].map((q) => way * (cf[q] * x + cf[3 + q] * y + cf[6 + q] * z));
      const l = Math.hypot(n[0], n[1], n[2]);
      if (l > 0 && Number.isFinite(l)) for (let q = 0; q < 3; q++) dirs[3 * (first[k] + j) + q] = n[q] / l;
    }),
  );
  const dot = (p: number, q: number) =>
    dirs[3 * p] * dirs[3 * q] + dirs[3 * p + 1] * dirs[3 * q + 1] + dirs[3 * p + 2] * dirs[3 * q + 2];
  const has = (p: number) => dirs[3 * p] !== 0 || dirs[3 * p + 1] !== 0 || dirs[3 * p + 2] !== 0;
  let any = false;
  faces.forEach((face, k) => {
    const at = first[k];
    if (!face.every((_v, j) => has(at + j))) return;
    if (face.some((_v, j) => dot(at, at + j) < SAME)) smooth[k] = true;
    else {
      const n = newell(positions, face);
      const against = n[0] * dirs[3 * at] + n[1] * dirs[3 * at + 1] + n[2] * dirs[3 * at + 2];
      smooth[k] = against !== 0 && against < NEAR_FLAT;
    }
    any ||= smooth[k];
  });
  if (!any) return;
  // edges by their smaller vertex; the two sides of each are compared at both ends
  const vertices = positions.length / 3;
  const begin = new Int32Array(vertices + 1);
  faces.forEach((face) => face.forEach((v, j) => begin[Math.min(v, face[(j + 1) % face.length]) + 1]++));
  for (let v = 0; v < vertices; v++) begin[v + 1] += begin[v];
  const fill = begin.slice(0, vertices);
  /** For every edge of a face: its other vertex, the corners at both ends, whether the face is smooth. */
  const list = new Int32Array(4 * total);
  faces.forEach((face, k) =>
    face.forEach((v, j) => {
      const next = (j + 1) % face.length;
      const [lo, hi] = v < face[next] ? [v, face[next]] : [face[next], v];
      const at = 4 * fill[lo]++;
      list[at] = hi;
      list[at + 1] = first[k] + (lo === v ? j : next);
      list[at + 2] = first[k] + (lo === v ? next : j);
      list[at + 3] = smooth[k] ? 1 : 0;
    }),
  );
  for (let lo = 0; lo < vertices; lo++)
    for (let p = begin[lo]; p < begin[lo + 1]; p++)
      for (let q = p + 1; q < begin[lo + 1]; q++) {
        if (list[4 * p] !== list[4 * q] || !(list[4 * p + 3] || list[4 * q + 3])) continue;
        const sharp = [1, 2].some((s) => {
          const [x, y] = [list[4 * p + s], list[4 * q + s]];
          return has(x) && has(y) && dot(x, y) < EDGE;
        });
        if (sharp) attrs[edgeKey(lo, list[4 * p])] = { sharp: true };
      }
}

function newell(p: readonly number[], face: readonly number[]): [number, number, number] {
  let [x, y, z] = [0, 0, 0];
  for (let i = 0; i < face.length; i++) {
    const [a, b] = [3 * face[i], 3 * face[(i + 1) % face.length]];
    x += (p[a + 1] - p[b + 1]) * (p[a + 2] + p[b + 2]);
    y += (p[a + 2] - p[b + 2]) * (p[a] + p[b]);
    z += (p[a] - p[b]) * (p[a + 1] + p[b + 1]);
  }
  const l = Math.hypot(x, y, z);
  return l > 0 ? [x / l, y / l, z / l] : [0, 0, 0];
}

/** Without normals: edges marked smooth or hard, or faces with smoothing groups (one bit each). */
function shadeBySmoothing(
  n: FbxNode,
  loop: ArrayLike<number>,
  count: number,
  faces: readonly number[][],
  polygons: readonly number[],
  s: Layer,
  smooth: boolean[],
  attrs: Attrs,
): void {
  if (s.mapping === 'ByEdge') {
    let soft = false;
    const hard: string[] = [];
    eachEdge(n, loop, count, (e, a, b) => {
      if (s.values[e]) soft = true;
      else hard.push(edgeKey(a, b));
    });
    if (!soft) return;
    smooth.fill(true);
    for (const k of hard) attrs[k] = { sharp: true };
    return;
  }
  const group = faces.map((f, k) => {
    const at = s.at(polygons[k], -1, f[0]);
    return at < 0 ? 0 : s.values[at] | 0;
  });
  group.forEach((g, k) => (smooth[k] = g !== 0));
  if (group.every((g) => g === group[0])) return;
  const seen = new Map<string, number>();
  faces.forEach((f, k) =>
    f.forEach((v, j) => {
      if (!group[k]) return;
      const key = edgeKey(v, f[(j + 1) % f.length]);
      const other = seen.get(key);
      if (other === undefined) seen.set(key, group[k]);
      else if (!(other & group[k])) attrs[key] = { sharp: true };
    }),
  );
}
