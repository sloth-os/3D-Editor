import type { Vec3 } from '../../math/types';
import type { MeshData } from '../../mesh/types';
import { createMesh } from '../../mesh/types';
import { triangulatePolygon } from '../../curve/fill';
import { hash01, streamKey } from '../../instancing/random';
import { solidifyMesh, solidifyModifier } from '../../modifiers/solidify';
import { triangulateFaceCorners } from '../../mesh/triangulate';
import { gradientNoise } from '../noise';

/*
 * A mesh broken into pieces. Every piece is what lies of the mesh inside one cell, a convex room between
 * planes: halfway to the neighbouring seeds (CHUNKS, SPLINTERS, RADIAL) or the sides of a stone in a wall
 * (BRICKS). The mesh is cut by one plane after the other, and every cut is closed by an inner face, so that
 * a piece is a solid body again. Neighbours are cut by the same plane, so that together the pieces are the
 * mesh they come from. Pure functions of the mesh and a seed.
 */

export const SHATTER_PATTERNS = ['CHUNKS', 'SPLINTERS', 'RADIAL', 'BRICKS'] as const;
export type ShatterPattern = (typeof SHATTER_PATTERNS)[number];

export interface FractureOptions {
  pattern: ShatterPattern;
  /** Pieces to aim for. */
  pieces: number;
  seed: number;
  /** Where it is hit, in the space of the mesh: the pieces are smaller there. */
  impact: Readonly<Vec3>;
  /** How uneven the inner faces are, as a share of a piece's size. */
  rough: number;
  /** Material index of the inner faces. */
  inside: number;
  /** Thickness given to a mesh that is no closed body (its own units). */
  thickness: number;
}

export interface Fracture {
  /** All pieces side by side: the vertices of piece i are those from starts[i] to starts[i + 1]. */
  mesh: MeshData;
  starts: number[];
}

type Vec2 = [number, number];

/** One side of a cell: what fulfils n · x ≤ c is inside. */
interface Plane {
  n: Vec3;
  c: number;
}

/** Convex faces that share vertices, with what every corner carries. */
interface Soup {
  /** xyz of the vertices. */
  p: number[];
  /** rgba of the vertices, or null. */
  color: number[] | null;
  faces: number[][];
  /** uv of the corners of every face, or null. */
  uv: number[][] | null;
  material: number[];
  smooth: boolean[];
  /** Per face: −1 on the outer surface, else the number of the cut it closes. */
  cut: number[];
}

const empty = (like: Soup): Soup => ({
  p: [],
  color: like.color ? [] : null,
  faces: [],
  uv: like.uv ? [] : null,
  material: [],
  smooth: [],
  cut: [],
});

/** Whether a face is flat and has no corner that points inwards. */
function plain(p: readonly number[], f: readonly number[], size: number): boolean {
  if (f.length === 3) return true;
  const at = (i: number): Vec3 => [p[f[i] * 3], p[f[i] * 3 + 1], p[f[i] * 3 + 2]];
  const o = at(0);
  let n: Vec3 | null = null;
  for (let i = 0; i < f.length; i++) {
    const [a, b, c] = [at(i), at((i + 1) % f.length), at((i + 2) % f.length)];
    const x = cross([b[0] - a[0], b[1] - a[1], b[2] - a[2]], [c[0] - b[0], c[1] - b[1], c[2] - b[2]]);
    if (Math.hypot(...x) < size * size * 1e-12) continue;
    if (!n) n = unit(x);
    else if (x[0] * n[0] + x[1] * n[1] + x[2] * n[2] <= 0) return false;
  }
  if (!n) return false;
  for (let i = 1; i < f.length; i++) {
    const a = at(i);
    if (Math.abs((a[0] - o[0]) * n[0] + (a[1] - o[1]) * n[1] + (a[2] - o[2]) * n[2]) > size * 1e-5)
      return false;
  }
  return true;
}

function soupOf(m: MeshData): Soup {
  const out: Soup = {
    p: m.positions.slice(),
    color: m.colors ? m.colors.slice() : null,
    faces: [],
    uv: m.uvs ? [] : null,
    material: [],
    smooth: [],
    cut: [],
  };
  const size = extent(m.positions);
  m.faces.forEach((f, i) => {
    const add = (corners: readonly number[]) => {
      out.faces.push(corners.map((c) => f[c]));
      out.uv?.push(corners.flatMap((c) => [m.uvs![i][c * 2], m.uvs![i][c * 2 + 1]]));
      out.material.push(m.faceMaterials[i]);
      out.smooth.push(m.faceSmooth[i]);
      out.cut.push(-1);
    };
    if (plain(m.positions, f, size)) add(f.map((_, c) => c));
    else {
      const corners = triangulateFaceCorners(m, i);
      for (let t = 0; t + 2 < corners.length; t += 3) add([corners[t], corners[t + 1], corners[t + 2]]);
    }
  });
  return out;
}

const volumeOf = (s: Soup): number => {
  let v = 0;
  const { p } = s;
  for (const f of s.faces)
    for (let k = 1; k + 1 < f.length; k++) {
      const [a, b, c] = [f[0] * 3, f[k] * 3, f[k + 1] * 3];
      v +=
        p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1]) +
        p[a + 1] * (p[b + 2] * p[c] - p[b] * p[c + 2]) +
        p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c]);
    }
  return v / 6;
};

/** Edges with a face on one side alone, as a share of all. */
function openShare(m: MeshData): number {
  const sides = new Map<number, number>();
  const n = m.positions.length / 3 + 1;
  for (const f of m.faces)
    f.forEach((a, i) => {
      const b = f[(i + 1) % f.length];
      const k = a < b ? a * n + b : b * n + a;
      sides.set(k, (sides.get(k) ?? 0) + 1);
    });
  let open = 0;
  for (const s of sides.values()) if (s === 1) open++;
  return sides.size ? open / sides.size : 1;
}

/** The mesh as solid bodies whose faces look outwards, with vertices at one place made one. */
function solid(m: MeshData, thickness: number): MeshData {
  // welded: the parts of a mesh often only touch (a cube with a vertex for each corner of each side)
  const at = new Map<string, number>();
  const size = extent(m.positions);
  const grid = Math.max(1e-7, size * 1e-6);
  const to: number[] = [];
  const positions: number[] = [];
  const colors: number[] | null = m.colors ? [] : null;
  for (let i = 0; i < m.positions.length; i += 3) {
    const k = [0, 1, 2].map((c) => Math.round(m.positions[i + c] / grid)).join();
    let v = at.get(k);
    if (v === undefined) {
      at.set(k, (v = positions.length / 3));
      positions.push(m.positions[i], m.positions[i + 1], m.positions[i + 2]);
      colors?.push(...m.colors!.slice((i / 3) * 4, (i / 3) * 4 + 4));
    }
    to.push(v);
  }
  const keep = m.faces.map((f) => {
    const g = f.map((v) => to[v]);
    return new Set(g).size === g.length;
  });
  let out = createMesh({
    positions,
    colors,
    faces: m.faces.filter((_, i) => keep[i]).map((f) => f.map((v) => to[v])),
    faceMaterials: m.faceMaterials.filter((_, i) => keep[i]),
    faceSmooth: m.faceSmooth.filter((_, i) => keep[i]),
    uvs: m.uvs ? m.uvs.filter((_, i) => keep[i]) : null,
  });
  if (openShare(out) > 0.002 && thickness > 0)
    out = solidifyMesh(out, solidifyModifier.schema.parse({ thickness, offset: 0 }));
  else if (volumeOf(soupOf(out)) < 0)
    out = {
      ...out,
      faces: out.faces.map((f) => f.slice().reverse()),
      uvs: out.uvs && out.uvs.map((u) => u.map((_, i) => u[u.length - 2 - (i & ~1) + (i & 1)])),
    };
  return out;
}

function extent(p: ArrayLike<number>): number {
  const { min, max } = box(p);
  return Math.max(max[0] - min[0], max[1] - min[1], max[2] - min[2], 0);
}

function box(p: ArrayLike<number>): { min: Vec3; max: Vec3 } {
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < p.length; i++) {
    const k = i % 3;
    if (p[i] < min[k]) min[k] = p[i];
    if (p[i] > max[k]) max[k] = p[i];
  }
  return { min, max };
}

// ---------------------------------------------------------------------------- cutting

/** The part of `s` on the inner side of a plane, closed where it was cut; null: nothing is left. */
function clip(s: Soup, plane: Plane, cut: number, inside: number, size: number): Soup | null {
  const { n, c } = plane;
  const count = s.p.length / 3;
  const d = new Float64Array(count);
  const eps = size * 1e-7;
  let outer = 0;
  for (let i = 0; i < count; i++) {
    const v = n[0] * s.p[i * 3] + n[1] * s.p[i * 3 + 1] + n[2] * s.p[i * 3 + 2] - c;
    // (what lies in the plane counts as inside, so that no face is cut at its corner)
    d[i] = Math.abs(v) < eps ? -eps : v;
    if (d[i] > 0) outer++;
  }
  if (!outer) return s;
  if (outer === count) return null;
  const out = empty(s);
  const to = new Int32Array(count).fill(-1);
  const whole = (i: number): number => {
    if (to[i] < 0) {
      to[i] = out.p.length / 3;
      out.p.push(s.p[i * 3], s.p[i * 3 + 1], s.p[i * 3 + 2]);
      if (out.color) for (let k = 0; k < 4; k++) out.color.push(s.color![i * 4 + k]);
    }
    return to[i];
  };
  const crossed = new Map<number, number>();
  const between = (a: number, b: number): number => {
    const [lo, hi] = a < b ? [a, b] : [b, a];
    const key = lo * count + hi;
    let v = crossed.get(key);
    if (v === undefined) {
      crossed.set(key, (v = out.p.length / 3));
      const t = d[lo] / (d[lo] - d[hi]);
      for (let k = 0; k < 3; k++) out.p.push(s.p[lo * 3 + k] + (s.p[hi * 3 + k] - s.p[lo * 3 + k]) * t);
      if (out.color)
        for (let k = 0; k < 4; k++)
          out.color.push(s.color![lo * 4 + k] + (s.color![hi * 4 + k] - s.color![lo * 4 + k]) * t);
    }
    return v;
  };
  const ways = new Map<number, number[]>();
  s.faces.forEach((face, t) => {
    const n = face.length;
    let outside = 0;
    for (const v of face) if (d[v] > 0) outside++;
    if (outside === n) return;
    const uv = s.uv && s.uv[t];
    const poly: number[] = [];
    const uvs: number[] = [];
    let leaves = -1;
    let enters = -1;
    for (let k = 0; k < n; k++) {
      const a = face[k];
      const l = (k + 1) % n;
      const b = face[l];
      if (d[a] < 0) {
        poly.push(whole(a));
        if (uv) uvs.push(uv[k * 2], uv[k * 2 + 1]);
      }
      if (d[a] < 0 !== d[b] < 0) {
        const v = between(a, b);
        const f = d[a] / (d[a] - d[b]);
        poly.push(v);
        if (uv) for (let e = 0; e < 2; e++) uvs.push(uv[k * 2 + e] + (uv[l * 2 + e] - uv[k * 2 + e]) * f);
        if (d[a] < 0) leaves = v;
        else enters = v;
      }
    }
    if (poly.length > 2) {
      out.faces.push(poly);
      out.uv?.push(uvs);
      out.material.push(s.material[t]);
      out.smooth.push(s.smooth[t]);
      out.cut.push(s.cut[t]);
    }
    // the edge along the cut runs the other way round in the face that closes it
    if (leaves >= 0 && enters >= 0 && leaves !== enters) {
      const list = ways.get(enters);
      if (list) list.push(leaves);
      else ways.set(enters, [leaves]);
    }
  });
  if (!out.faces.length) return null;
  close(out, ways, n, cut, inside, size);
  return out;
}

/** Closes a cut: `ways` leads from each point of its outline to the next. */
function close(s: Soup, ways: Map<number, number[]>, n: Vec3, cut: number, inside: number, size: number) {
  const loops: number[][] = [];
  const loose: number[][] = [];
  // where a way begins that nothing leads to comes first: an outline with a gap is one way, not two
  const into = new Set([...ways.values()].flat());
  const starts = [...ways.keys()].sort((a, b) => Number(into.has(a)) - Number(into.has(b)));
  for (const first of starts)
    for (;;) {
      const list = ways.get(first);
      if (!list?.length) break;
      const loop = [first];
      for (let at = list.pop()!; at !== first;) {
        loop.push(at);
        const next = ways.get(at);
        if (!next?.length) {
          loose.push(loop.splice(0));
          break;
        }
        at = next.pop()!;
      }
      if (loop.length > 2) loops.push(loop);
    }
  if (loose.length) loops.push(...joined(loose, s.p));
  if (!loops.length) return;
  // two axes in the plane, so that u × v = n
  const k = Math.abs(n[0]) < 0.6 ? 0 : Math.abs(n[1]) < 0.6 ? 1 : 2;
  const u = unit(cross(n, [k === 0 ? 1 : 0, k === 1 ? 1 : 0, k === 2 ? 1 : 0]));
  const v = cross(n, u);
  const flat = loops.map((l) =>
    l.map((i): Vec2 => [
      u[0] * s.p[i * 3] + u[1] * s.p[i * 3 + 1] + u[2] * s.p[i * 3 + 2],
      v[0] * s.p[i * 3] + v[1] * s.p[i * 3 + 1] + v[2] * s.p[i * 3 + 2],
    ]),
  );
  const areas = flat.map(area);
  const tiny = size * size * 1e-12;
  const rims = loops.map((_, i) => i).filter((i) => areas[i] > tiny);
  const holes = new Map<number, number[]>();
  areas.forEach((a, i) => {
    if (a >= -tiny) return;
    // the smallest outline around it
    let best = -1;
    for (const r of rims)
      if (areas[r] > -a * 0.999 && (best < 0 || areas[r] < areas[best]) && contains(flat[r], flat[i][0]))
        best = r;
    if (best >= 0) holes.set(best, [...(holes.get(best) ?? []), i]);
  });
  for (const r of rims) {
    const own = holes.get(r) ?? [];
    const ids = [loops[r], ...own.map((h) => loops[h])].flat();
    const add = (f: number[]) => {
      s.faces.push(f);
      s.uv?.push(
        f.flatMap((i) => [
          u[0] * s.p[i * 3] + u[1] * s.p[i * 3 + 1] + u[2] * s.p[i * 3 + 2],
          v[0] * s.p[i * 3] + v[1] * s.p[i * 3 + 1] + v[2] * s.p[i * 3 + 2],
        ]),
      );
      s.material.push(inside);
      s.smooth.push(false);
      s.cut.push(cut);
    };
    if (!own.length && convex(flat[r], tiny)) {
      add(ids);
      continue;
    }
    const tris = triangulatePolygon(
      flat[r],
      own.map((h) => flat[h]),
    );
    for (let t = 0; t + 2 < tris.length; t += 3) add([ids[tris[t]], ids[tris[t + 1]], ids[tris[t + 2]]]);
  }
}

/** Outlines of a surface with gaps: each open way goes on where the nearest other one starts. */
function joined(ways: number[][], p: readonly number[]): number[][] {
  const out: number[][] = [];
  const rest = ways.slice();
  while (rest.length) {
    const loop = rest.shift()!;
    for (;;) {
      const end = loop[loop.length - 1];
      const far = (i: number) =>
        Math.hypot(p[end * 3] - p[i * 3], p[end * 3 + 1] - p[i * 3 + 1], p[end * 3 + 2] - p[i * 3 + 2]);
      let best = -1;
      let least = far(loop[0]);
      rest.forEach((w, i) => {
        const f = far(w[0]);
        if (f < least) [least, best] = [f, i];
      });
      if (best < 0) break;
      loop.push(...rest.splice(best, 1)[0]);
    }
    if (loop.length > 2) out.push(loop);
  }
  return out;
}

const cross = (a: Readonly<Vec3>, b: Readonly<Vec3>): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
function unit(a: Vec3): Vec3 {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
}
function area(l: readonly Vec2[]): number {
  let a = 0;
  for (let i = 0; i < l.length; i++) {
    const [p, q] = [l[i], l[(i + 1) % l.length]];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return a / 2;
}
function convex(l: readonly Vec2[], tiny: number): boolean {
  for (let i = 0; i < l.length; i++) {
    const [a, b, c] = [l[i], l[(i + 1) % l.length], l[(i + 2) % l.length]];
    if ((b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]) < -tiny) return false;
  }
  return true;
}
function contains(l: readonly Vec2[], p: Vec2): boolean {
  let inside = false;
  for (let i = 0, j = l.length - 1; i < l.length; j = i++)
    if (l[i][1] > p[1] !== l[j][1] > p[1]) {
      const x = l[i][0] + ((p[1] - l[i][1]) / (l[j][1] - l[i][1])) * (l[j][0] - l[i][0]);
      if (p[0] < x) inside = !inside;
    }
  return inside;
}

// ---------------------------------------------------------------------------- cells

/** Points in the mesh and on it to choose seeds from. */
function candidates(s: Soup, key: number, want: number, b: { min: Vec3; max: Vec3 }): Vec3[] {
  const out: Vec3[] = [];
  const tris = s.faces.flatMap((f) => f.slice(2).flatMap((c, k) => [f[0], f[k + 1], c]));
  const n = tris.length / 3;
  // inside: an odd number of faces lies above
  const tries = Math.min(want * 3, Math.ceil(4_000_000 / Math.max(1, n)));
  for (let i = 0; i < tries && out.length < want * 0.7; i++) {
    const q = [0, 1, 2].map((k) => b.min[k] + (b.max[k] - b.min[k]) * hash01(key, i, 10 + k)) as Vec3;
    let above = 0;
    for (let t = 0; t < n; t++) {
      const [a, c, d] = [tris[t * 3] * 3, tris[t * 3 + 1] * 3, tris[t * 3 + 2] * 3];
      const { p } = s;
      const e0 = (p[c] - p[a]) * (q[1] - p[a + 1]) - (p[c + 1] - p[a + 1]) * (q[0] - p[a]);
      const e1 = (p[d] - p[c]) * (q[1] - p[c + 1]) - (p[d + 1] - p[c + 1]) * (q[0] - p[c]);
      const e2 = (p[a] - p[d]) * (q[1] - p[d + 1]) - (p[a + 1] - p[d + 1]) * (q[0] - p[d]);
      if (e0 >= 0 !== e1 >= 0 || e1 >= 0 !== e2 >= 0) continue;
      const w = e0 + e1 + e2;
      if (w && (e1 * p[a + 2] + e2 * p[c + 2] + e0 * p[d + 2]) / w > q[2]) above++;
    }
    if (above % 2) out.push(q);
  }
  // on the surface, evenly over its area
  const sums = new Float64Array(n);
  let sum = 0;
  for (let t = 0; t < n; t++) {
    const [a, c, d] = [0, 1, 2].map((k) => {
      const i = tris[t * 3 + k] * 3;
      return [s.p[i], s.p[i + 1], s.p[i + 2]] as Vec3;
    });
    const x = cross([c[0] - a[0], c[1] - a[1], c[2] - a[2]], [d[0] - a[0], d[1] - a[1], d[2] - a[2]]);
    sums[t] = sum += Math.hypot(...x);
  }
  for (let i = 0; out.length < want; i++) {
    const at = hash01(key, i, 1) * sum;
    let [lo, hi] = [0, n - 1];
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (sums[mid] < at) lo = mid + 1;
      else hi = mid;
    }
    let [f, g] = [hash01(key, i, 2), hash01(key, i, 3)];
    if (f + g > 1) [f, g] = [1 - f, 1 - g];
    const [a, c, d] = [tris[lo * 3] * 3, tris[lo * 3 + 1] * 3, tris[lo * 3 + 2] * 3];
    out.push([0, 1, 2].map((k) => s.p[a + k] * (1 - f - g) + s.p[c + k] * f + s.p[d + k] * g) as Vec3);
  }
  return out;
}

/** Seeds spread over the mesh, closer to each other near the impact. */
function scattered(s: Soup, o: FractureOptions, stretch: Vec3): Vec3[] {
  const b = box(s.p);
  const key = streamKey(o.seed, 0x5a17);
  const all = candidates(s, key, Math.min(9000, o.pieces * 24), b).map(
    (q) => q.map((v, k) => v * stretch[k]) as Vec3,
  );
  const hit = o.impact.map((v, k) => v * stretch[k]);
  const reach = Math.max(1e-9, extent(all.flat()));
  // how large a piece may be at each place, as a weight on distances
  const weight = all.map(
    (q) => 1 / (0.3 + Math.min(1.2, (1.7 * Math.hypot(q[0] - hit[0], q[1] - hit[1], q[2] - hit[2])) / reach)),
  );
  const far = new Float64Array(all.length).fill(Infinity);
  const out: Vec3[] = [];
  // the first at the impact, each next where the others are farthest, of a random share of the candidates
  let next = 0;
  all.forEach((_, i) => {
    if (weight[i] > weight[next]) next = i;
  });
  for (let i = 0; i < Math.min(o.pieces, all.length); i++) {
    const q = all[next];
    out.push(q);
    let best = -1;
    let most = 0;
    for (let j = 0; j < all.length; j++) {
      const dist = Math.hypot(all[j][0] - q[0], all[j][1] - q[1], all[j][2] - q[2]) * weight[j];
      if (dist < far[j]) far[j] = dist;
      const worth = far[j] * (hash01(key, i * 9001 + j, 7) < 0.25 ? 1 : 0.45);
      if (worth > most) [most, best] = [worth, j];
    }
    if (best < 0) break;
    next = best;
  }
  return out;
}

/** Seeds of a pane that is hit: rings round the impact, each with as many as the first, so that long shards meet there. */
function radial(s: Soup, o: FractureOptions): Vec3[] {
  const b = box(s.p);
  const dims = [0, 1, 2].map((k) => b.max[k] - b.min[k]);
  const thin = dims.indexOf(Math.min(...dims));
  const [u, v] = [0, 1, 2].filter((k) => k !== thin);
  const key = streamKey(o.seed, 0x91a5);
  const reach = Math.max(
    ...[b.min, b.max].flatMap((x) =>
      [b.min, b.max].map((y) => Math.hypot(x[u] - o.impact[u], y[v] - o.impact[v])),
    ),
  );
  const spokes = Math.max(7, Math.min(19, Math.round(Math.sqrt(o.pieces * 2.6))));
  const rings = Math.max(2, Math.round(o.pieces / spokes));
  const out: Vec3[] = [];
  const mid = (b.min[thin] + b.max[thin]) / 2;
  // (each spoke keeps its direction from ring to ring: cracks run outwards)
  const turn = Array.from({ length: spokes }, (_, i) => (i + 0.75 * (hash01(key, i, 1) - 0.5)) / spokes);
  const inner = 0.055;
  for (let r = 0; r < rings; r++)
    for (let i = 0; i < spokes; i++) {
      const at =
        reach * inner * Math.pow(1 / inner, (r + 0.55 * (hash01(key, r * 64 + i, 2) - 0.5)) / (rings - 0.6));
      const a = 2 * Math.PI * (turn[i] + (0.22 * (hash01(key, r * 64 + i, 3) - 0.5)) / spokes);
      const q: Vec3 = [0, 0, 0];
      q[u] = o.impact[u] + Math.cos(a) * at;
      q[v] = o.impact[v] + Math.sin(a) * at;
      q[thin] = mid;
      if (
        q[u] > b.min[u] - reach * 0.1 &&
        q[u] < b.max[u] + reach * 0.1 &&
        q[v] > b.min[v] - reach * 0.1 &&
        q[v] < b.max[v] + reach * 0.1
      )
        out.push(q);
    }
  return out;
}

/** A cell: its sides one after the other, `done` once the farther ones cannot reach what is left. */
interface Cell {
  sides: Iterable<Plane>;
  done(left: Soup, next: number): boolean;
}

/** The cell of each seed: the planes halfway to the others, nearest first. */
function* voronoi(seeds: readonly Vec3[], stretch: Vec3): Generator<Cell> {
  for (let i = 0; i < seeds.length; i++) {
    const a = seeds[i];
    const near = seeds
      .map((b, j) => ({ j, d: Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]) }))
      .filter((x) => x.j !== i && x.d > 0)
      .sort((x, y) => x.d - y.d || x.j - y.j);
    yield {
      sides: near.map(({ j, d }) => {
        const b = seeds[j];
        // back from the stretched space: x' = S x, n' · S x ≤ c
        const n = [0, 1, 2].map((k) => ((b[k] - a[k]) / d) * stretch[k]) as Vec3;
        const c = [0, 1, 2].reduce((sum, k) => sum + ((b[k] - a[k]) / d) * ((a[k] + b[k]) / 2), 0);
        const l = Math.hypot(...n);
        return { n: [n[0] / l, n[1] / l, n[2] / l], c: c / l };
      }),
      done(left, next) {
        if (next >= near.length) return true;
        let r = 0;
        for (let v = 0; v < left.p.length; v += 3) {
          const x = left.p[v] * stretch[0] - a[0];
          const y = left.p[v + 1] * stretch[1] - a[1];
          const z = left.p[v + 2] * stretch[2] - a[2];
          r = Math.max(r, x * x + y * y + z * z);
        }
        return near[next].d ** 2 / 4 > r;
      },
    };
  }
}

/** Stones of a wall in courses, every other one shifted by half a stone. */
function* bricks(s: Soup, o: FractureOptions): Generator<Cell> {
  const b = box(s.p);
  const dims = [0, 1, 2].map((k) => Math.max(1e-6, b.max[k] - b.min[k])) as Vec3;
  const along = dims[0] >= dims[1] ? 0 : 1;
  const deep = 1 - along;
  // stones twice as long as high, about as deep as long at most
  const volume = dims[0] * dims[1] * dims[2];
  let h = Math.cbrt(volume / o.pieces / 3.36);
  if (dims[deep] < h * 1.6) h = Math.sqrt((dims[along] * dims[2]) / o.pieces / 2.1);
  const layers = Math.max(1, Math.round(dims[deep] / (h * 1.6)));
  const courses = Math.max(1, Math.round(dims[2] / h));
  const row = Math.max(1, Math.round(dims[along] / (dims[2] / courses) / 2.1));
  const key = streamKey(o.seed, 0xb41c);
  const step = [0, 0, 0];
  step[along] = dims[along] / row;
  step[deep] = dims[deep] / layers;
  step[2] = dims[2] / courses;
  const side = (axis: number, sign: number, at: number): Plane => {
    const n: Vec3 = [0, 0, 0];
    n[axis] = sign;
    return { n, c: at * sign };
  };
  for (let z = 0; z < courses; z++)
    for (let y = 0; y < layers; y++) {
      const shift = (z + y) % 2 ? 0.5 : 0;
      // (an uneven joint: both stones of it take the same number)
      const joint = (i: number) =>
        i <= 0 || i - shift >= row
          ? i <= 0
            ? -1
            : row + 1
          : i - shift + 0.16 * (hash01(key, (z * 64 + y) * 512 + i, 1) - 0.5);
      for (let i = 0; i < row + (shift ? 1 : 0); i++) {
        const sides: Plane[] = [];
        sides.push(side(along, -1, b.min[along] + joint(i) * step[along]));
        sides.push(side(along, 1, b.min[along] + joint(i + 1) * step[along]));
        if (z > 0) sides.push(side(2, -1, b.min[2] + z * step[2]));
        if (z + 1 < courses) sides.push(side(2, 1, b.min[2] + (z + 1) * step[2]));
        if (y > 0) sides.push(side(deep, -1, b.min[deep] + y * step[deep]));
        if (y + 1 < layers) sides.push(side(deep, 1, b.min[deep] + (y + 1) * step[deep]));
        yield { sides, done: () => false };
      }
    }
}

// ---------------------------------------------------------------------------- pieces

/** What of a cut mesh hangs together: parts that touch each other's box stay one piece. */
function partsOf(s: Soup, size: number): Soup[] {
  const count = s.p.length / 3;
  const up = new Int32Array(count).map((_, i) => i);
  const root = (i: number): number => {
    while (up[i] !== i) i = up[i] = up[up[i]];
    return i;
  };
  for (const f of s.faces) for (let k = 1; k < f.length; k++) up[root(f[k])] = root(f[0]);
  const boxes = new Map<number, { min: Vec3; max: Vec3 }>();
  for (const i of s.faces.flat()) {
    const r = root(i);
    let b = boxes.get(r);
    if (!b)
      boxes.set(r, (b = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] }));
    for (let k = 0; k < 3; k++) {
      b.min[k] = Math.min(b.min[k], s.p[i * 3 + k]);
      b.max[k] = Math.max(b.max[k], s.p[i * 3 + k]);
    }
  }
  if (boxes.size === 1) return [s];
  const ids = [...boxes.keys()];
  const gap = size * 1e-4;
  const group = new Map(ids.map((i) => [i, i]));
  for (let again = true; again;) {
    again = false;
    for (let i = 0; i < ids.length; i++)
      for (let j = i + 1; j < ids.length; j++) {
        const [g, h] = [group.get(ids[i])!, group.get(ids[j])!];
        if (g === h) continue;
        const [a, b] = [boxes.get(g)!, boxes.get(h)!];
        if ([0, 1, 2].some((k) => a.min[k] > b.max[k] + gap || b.min[k] > a.max[k] + gap)) continue;
        for (const id of ids) if (group.get(id) === h) group.set(id, g);
        for (let k = 0; k < 3; k++) {
          a.min[k] = Math.min(a.min[k], b.min[k]);
          a.max[k] = Math.max(a.max[k], b.max[k]);
        }
        again = true;
      }
  }
  const parts = new Map<number, Soup>();
  s.faces.forEach((f, t) => {
    const g = group.get(root(f[0]))!;
    let part = parts.get(g);
    if (!part) parts.set(g, (part = { ...empty(s), p: s.p, color: s.color }));
    part.faces.push(f);
    part.uv?.push(s.uv![t]);
    part.material.push(s.material[t]);
    part.smooth.push(s.smooth[t]);
    part.cut.push(s.cut[t]);
  });
  return [...parts.values()];
}

/** Makes the inner faces of a piece uneven: finer triangles, moved along the cut by a noise both sides share. */
function roughen(s: Soup, planes: readonly Plane[], cell: number, amount: number, seed: number): void {
  const most = Math.max(cell * 0.42, 1e-9);
  /** Vertices that may move, with their cut: the rim of a cut stays where it is, the outer surface ends there. */
  const loose = new Map<number, number>();
  const groups = new Map<number, number[][]>();
  s.faces.forEach((f, t) => {
    if (s.cut[t] < 0) return;
    let list = groups.get(s.cut[t]);
    if (!list) groups.set(s.cut[t], (list = []));
    // round a point in its middle, which has its place in the noise
    if (f.length > 3) {
      const m = s.p.length / 3;
      for (let c = 0; c < 3; c++) s.p.push(f.reduce((sum, v) => sum + s.p[v * 3 + c], 0) / f.length);
      if (s.color) s.color.push(1, 1, 1, 1);
      loose.set(m, s.cut[t]);
      f.forEach((v, k) => list.push([v, f[(k + 1) % f.length], m]));
    } else list.push(f.slice());
  });
  const inside = s.material[s.cut.findIndex((c) => c >= 0)];
  const outer = s.cut.map((c) => c < 0);
  for (const k of ['faces', 'material', 'smooth', 'uv', 'cut'] as const) {
    const list = s[k] as unknown[] | null;
    if (list) (s as unknown as Record<string, unknown>)[k] = list.filter((_, i) => outer[i]);
  }
  const big = 0x4000000;
  for (const [cut, first] of groups) {
    let tris = first;
    for (let pass = 0; pass < 2; pass++) {
      const sides = new Map<number, number>();
      const keyOf = (a: number, b: number): number => (a < b ? a * big + b : b * big + a);
      for (const f of tris)
        for (let k = 0; k < 3; k++) {
          const e = keyOf(f[k], f[(k + 1) % 3]);
          sides.set(e, (sides.get(e) ?? 0) + 1);
        }
      const middle = new Map<number, number>();
      const mid = (a: number, b: number): number => {
        const [x, y] = [a * 3, b * 3];
        if (Math.hypot(s.p[x] - s.p[y], s.p[x + 1] - s.p[y + 1], s.p[x + 2] - s.p[y + 2]) <= most) return -1;
        const e = keyOf(a, b);
        // (the rim is not divided: the outer surface would not follow)
        if (sides.get(e) !== 2) return -1;
        let v = middle.get(e);
        if (v === undefined) {
          middle.set(e, (v = s.p.length / 3));
          for (let c = 0; c < 3; c++) s.p.push((s.p[x + c] + s.p[y + c]) / 2);
          if (s.color) s.color.push(1, 1, 1, 1);
          loose.set(v, cut);
        }
        return v;
      };
      const next: number[][] = [];
      for (const v of tris) {
        const m = [mid(v[0], v[1]), mid(v[1], v[2]), mid(v[2], v[0])];
        const split = m.filter((x) => x >= 0).length;
        if (split === 0) next.push(v);
        else if (split === 3)
          next.push([v[0], m[0], m[2]], [m[0], v[1], m[1]], [m[2], m[1], v[2]], [m[0], m[1], m[2]]);
        else if (split === 2) {
          // the corner opposite the whole side is cut off
          const k = m.findIndex((x) => x < 0);
          const [a, b, c] = [v[k], v[(k + 1) % 3], v[(k + 2) % 3]];
          const [bc, ca] = [m[(k + 1) % 3], m[(k + 2) % 3]];
          next.push([a, b, bc], [a, bc, ca], [ca, bc, c]);
        } else {
          const k = m.findIndex((x) => x >= 0);
          const [a, b, c] = [v[k], v[(k + 1) % 3], v[(k + 2) % 3]];
          next.push([a, m[k], c], [m[k], b, c]);
        }
      }
      if (next.length === tris.length) break;
      tris = next;
    }
    const { n } = planes[cut];
    const flat = Math.abs(n[2]) > 0.6 ? 2 : Math.abs(n[1]) > 0.6 ? 1 : 0;
    const [e, f] = [0, 1, 2].filter((x) => x !== flat);
    for (const t of tris) {
      s.faces.push(t);
      s.uv?.push(t.flatMap((i) => [s.p[i * 3 + e], s.p[i * 3 + f]]));
      s.material.push(inside);
      s.smooth.push(false);
      s.cut.push(cut);
    }
  }
  const out = new Float64Array(4);
  const f = 1.1 / Math.max(1e-9, cell);
  for (const [v, cut] of loose) {
    const { n } = planes[cut];
    // both sides of a cut look at the same side of its plane
    const sign = n[0] + n[1] * 1.618 + n[2] * 2.414 < 0 ? -1 : 1;
    const [x, y, z] = [s.p[v * 3] * f, s.p[v * 3 + 1] * f, s.p[v * 3 + 2] * f];
    gradientNoise(x, y, z, seed, out);
    let h = out[0];
    gradientNoise(x * 2.7, y * 2.7, z * 2.7, seed ^ 77, out);
    h = (h + 0.45 * out[0]) * amount * cell * sign;
    for (let c = 0; c < 3; c++) s.p[v * 3 + c] += n[c] * h;
  }
}

/** Breaks a mesh into pieces; null when it has no body that could break. */
export function fracture(mesh: MeshData, o: FractureOptions): Fracture | null {
  if (mesh.faces.length < 1) return null;
  const s = soupOf(solid(mesh, o.thickness));
  const size = extent(s.p);
  const total = Math.abs(volumeOf(s));
  if (!(size > 0) || !(total > 0)) return null;
  const b = box(s.p);
  const dims = [0, 1, 2].map((k) => Math.max(1e-9, b.max[k] - b.min[k]));
  const stretch: Vec3 = [1, 1, 1];
  if (o.pattern === 'SPLINTERS') stretch[dims.indexOf(Math.max(...dims))] = 0.16;
  const cells: Iterable<Cell> =
    o.pattern === 'BRICKS'
      ? bricks(s, o)
      : voronoi(o.pattern === 'RADIAL' ? radial(s, o) : scattered(s, o, stretch), stretch);
  const pieces: { soup: Soup; planes: Plane[]; volume: number }[] = [];
  for (const cell of cells) {
    let left: Soup | null = s;
    const planes: Plane[] = [];
    let next = 0;
    for (const plane of cell.sides) {
      const cut: Soup | null = clip(left!, plane, planes.length, o.inside, size);
      const same = cut === left;
      left = cut;
      next++;
      planes.push(plane);
      if (!left || (!same && cell.done(left, next))) break;
    }
    if (!left) continue;
    for (const part of partsOf(left, size)) {
      const volume = Math.abs(volumeOf(part));
      if (volume > (total / o.pieces) * 2e-3) pieces.push({ soup: part, planes, volume });
    }
  }
  if (!pieces.length) return null;
  const out = createMesh({ uvs: s.uv ? [] : null, colors: s.color ? [] : null });
  const starts = [0];
  const seed = streamKey(o.seed, 0x70c4);
  for (const { soup, planes, volume } of pieces) {
    if (o.rough > 0) {
      soup.p = soup.p.slice();
      if (soup.color) soup.color = soup.color.slice();
      roughen(soup, planes, Math.cbrt(volume), o.rough, seed);
    }
    append(out, soup);
    starts.push(out.positions.length / 3);
  }
  return { mesh: out, starts };
}

/** Adds a piece to a mesh. The outer surface and every cut have their own vertices, so that edges are sharp. */
function append(out: MeshData, s: Soup): void {
  const to = new Map<string, number>();
  s.faces.forEach((f, t) => {
    const face = f.map((i) => {
      const key = `${i},${s.cut[t]}`;
      let v = to.get(key);
      if (v === undefined) {
        to.set(key, (v = out.positions.length / 3));
        out.positions.push(s.p[i * 3], s.p[i * 3 + 1], s.p[i * 3 + 2]);
        // (inner faces do not take the paint of the surface)
        if (out.colors) for (let c = 0; c < 4; c++) out.colors.push(s.cut[t] < 0 ? s.color![i * 4 + c] : 1);
      }
      return v;
    });
    out.faces.push(face);
    out.faceMaterials.push(s.material[t]);
    out.faceSmooth.push(s.smooth[t]);
    out.uvs?.push(s.uv![t]);
  });
}
