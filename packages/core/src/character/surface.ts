import type { Mat4, Vec3 } from '../math/types';
import { cross3, normalize3, transformPoint3 } from '../math/vec3';

/*
 * Work on the polygon surfaces a character is made of: cutting them along a line, finding the edges a
 * cut leaves, finishing those edges with a band (a hem, a collar, a cuff) and sewing two surfaces of
 * different fineness together.
 */

export interface Surface {
  positions: number[];
  faces: number[][];
  /** Material slot of every face. */
  materials: number[];
}

/** Puts a point back onto the surface a cut runs over. */
export type OntoSurface = (p: Vec3) => Vec3;

const at = (p: readonly number[], v: number): Vec3 => [p[v * 3], p[v * 3 + 1], p[v * 3 + 2]];

/** A surface of faces that all take material `mat`. */
export const surfaceOf = (positions: number[], faces: number[][], mat = 0): Surface => ({
  positions,
  faces,
  materials: faces.map(() => mat),
});

export interface Cut {
  /** The faces where `g` is positive, and where it is negative, over the same vertices. */
  positive: number[];
  negative: number[];
}

/**
 * Splits the faces of a surface along the line where `g` is zero, in place: vertices close to the line
 * move onto it, the edges that still cross it are divided. Returns which faces lie on which side.
 */
export function splitAlong(s: Surface, g: (p: Readonly<Vec3>) => number, onto?: OntoSurface): Cut {
  const n = s.positions.length / 3;
  const value = new Float64Array(n);
  for (let v = 0; v < n; v++) value[v] = g(at(s.positions, v));
  const cross = (a: number, b: number): Vec3 => {
    // the place on the edge where g is zero, then on the surface (twice: the surface moves it off the line)
    let [pa, pb] = [at(s.positions, a), at(s.positions, b)];
    let [ga, gb] = [value[a], value[b]];
    let p = pa;
    for (let i = 0; i < 4; i++) {
      const t = ga / (ga - gb);
      p = [pa[0] + (pb[0] - pa[0]) * t, pa[1] + (pb[1] - pa[1]) * t, pa[2] + (pb[2] - pa[2]) * t];
      if (onto) p = onto(p);
      const gp = g(p);
      if (Math.abs(gp) < 1e-7) break;
      if (gp > 0 === ga > 0) [pa, ga] = [p, gp];
      else [pb, gb] = [p, gp];
    }
    return p;
  };
  // vertices within a quarter of an edge of the line are drawn onto it, the closest crossing first
  const near = new Map<number, { t: number; to: Vec3 }>();
  const edges = new Set<number>();
  for (const f of s.faces)
    for (let i = 0; i < f.length; i++) {
      const [a, b] = [f[i], f[(i + 1) % f.length]];
      if (value[a] === 0 || value[b] === 0 || value[a] > 0 === value[b] > 0) continue;
      const key = Math.min(a, b) * n + Math.max(a, b);
      if (edges.has(key)) continue;
      edges.add(key);
      const t = value[a] / (value[a] - value[b]);
      const [v, d] = t < 0.5 ? [a, t] : [b, 1 - t];
      if (d > 0.27) continue;
      const known = near.get(v);
      if (!known || d < known.t) near.set(v, { t: d, to: cross(a, b) });
    }
  for (const [v, { to }] of near) {
    s.positions[v * 3] = to[0];
    s.positions[v * 3 + 1] = to[1];
    s.positions[v * 3 + 2] = to[2];
    value[v] = 0;
  }
  const divided = new Map<number, number>();
  const middle = (a: number, b: number): number => {
    const key = Math.min(a, b) * n + Math.max(a, b);
    let v = divided.get(key);
    if (v === undefined) {
      const p = cross(Math.min(a, b), Math.max(a, b));
      v = s.positions.length / 3;
      s.positions.push(p[0], p[1], p[2]);
      divided.set(key, v);
    }
    return v;
  };
  const cut: Cut = { positive: [], negative: [] };
  const faces: number[][] = [];
  const materials: number[] = [];
  const put = (f: number[], mat: number, side: number[]) => {
    if (f.length < 3) return;
    side.push(faces.length);
    faces.push(f);
    materials.push(mat);
  };
  s.faces.forEach((f, i) => {
    const pos = f.some((v) => value[v] > 0);
    const neg = f.some((v) => value[v] < 0);
    if (!pos || !neg) {
      put(f, s.materials[i], neg ? cut.negative : cut.positive);
      return;
    }
    const over: number[] = [];
    const under: number[] = [];
    for (let k = 0; k < f.length; k++) {
      const [a, b] = [f[k], f[(k + 1) % f.length]];
      // of two corners on the line in a row, the one beside the lower part is that part's alone
      const before = f[(k + f.length - 1) % f.length];
      if (value[a] > 0 || (value[a] === 0 && Math.max(value[before], value[b]) > 0)) over.push(a);
      if (value[a] <= 0) under.push(a);
      if (value[a] !== 0 && value[b] !== 0 && value[a] > 0 !== value[b] > 0) {
        const m = middle(a, b);
        over.push(m);
        under.push(m);
      }
    }
    put(over, s.materials[i], cut.positive);
    put(under, s.materials[i], cut.negative);
  });
  s.faces = faces;
  s.materials = materials;
  return cut;
}

/** The surface left when only `keep` of its faces stay: unused vertices are dropped, the order kept. */
export function keepFaces(s: Surface, keep: readonly number[]): Surface {
  const map = new Int32Array(s.positions.length / 3).fill(-1);
  const used = new Uint8Array(map.length);
  for (const i of keep) for (const v of s.faces[i]) used[v] = 1;
  const positions: number[] = [];
  used.forEach((u, v) => {
    if (!u) return;
    map[v] = positions.length / 3;
    positions.push(s.positions[v * 3], s.positions[v * 3 + 1], s.positions[v * 3 + 2]);
  });
  return {
    positions,
    faces: keep.map((i) => s.faces[i].map((v) => map[v])),
    materials: keep.map((i) => s.materials[i]),
  };
}

/**
 * Where parts of a surface touch along an edge, more than two faces share it: past the first on either side of the
 * edge they get corners of their own there, in the same place. Whatever works on meshes wants no more than two.
 */
export function partCrowded(s: Surface): void {
  const n = s.positions.length / 3;
  const taken = new Set<number>();
  s.faces.forEach((f, i) => {
    const own = new Map<number, number>();
    f.forEach((a, k) => {
      const b = f[(k + 1) % f.length];
      // (two faces that lie against each other run along their edge in opposite directions)
      if (!taken.has(a * n + b)) taken.add(a * n + b);
      else
        for (const v of [a, b]) if (!own.has(v)) own.set(v, s.positions.push(...at(s.positions, v)) / 3 - 1);
    });
    if (own.size) s.faces[i] = f.map((v) => own.get(v) ?? v);
  });
}

/** Cuts away the part of a surface where `g` is negative. */
export function trimSurface(s: Surface, g: (p: Readonly<Vec3>) => number, onto?: OntoSurface): Surface {
  return keepFaces(s, splitAlong(s, g, onto).positive);
}

/** Closed loops of the surface's open edges, each running with the surface on its left (seen from outside). */
export function openLoops(s: Surface): number[][] {
  const n = s.positions.length / 3;
  const halves = new Set<number>();
  for (const f of s.faces) for (let i = 0; i < f.length; i++) halves.add(f[i] * n + f[(i + 1) % f.length]);
  const next = new Map<number, number>();
  for (const h of halves) {
    const [a, b] = [Math.floor(h / n), h % n];
    if (!halves.has(b * n + a)) next.set(a, b);
  }
  const loops: number[][] = [];
  for (const start of [...next.keys()].sort((a, b) => a - b)) {
    if (!next.has(start)) continue;
    const loop: number[] = [];
    let v = start;
    while (next.has(v)) {
      loop.push(v);
      const w = next.get(v)!;
      next.delete(v);
      v = w;
    }
    if (loop.length > 2) loops.push(loop);
  }
  return loops;
}

/** Points of a closed line spaced evenly, about `step` apart, starting where the line does. */
export function evenLoop(points: readonly Vec3[], step: number): Vec3[] {
  const n = points.length;
  const len: number[] = [0];
  for (let i = 0; i < n; i++) {
    const [a, b] = [points[i], points[(i + 1) % n]];
    len.push(len[i] + Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]));
  }
  const total = len[n];
  const count = Math.max(6, Math.round(total / step));
  const out: Vec3[] = [];
  let k = 0;
  for (let i = 0; i < count; i++) {
    const at1 = (total * i) / count;
    while (k + 1 < n && len[k + 1] < at1) k++;
    const t = (at1 - len[k]) / Math.max(1e-12, len[k + 1] - len[k]);
    const [a, b] = [points[k], points[(k + 1) % n]];
    out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]);
  }
  return out;
}

export interface Band {
  /** The band's section, from the outside of the surface round its edge to the inside: distance past the
   *  edge (negative: back over the surface) and out from the surface (m). */
  profile: readonly (readonly [number, number])[];
  /** Material slot. */
  mat: number;
  /** Knitted in ribs: how much lower every other row stands (0 … 1). */
  ribs?: number;
}

/**
 * Adds a band along an open edge: its section swept round the line. `normal` gives the surface's
 * direction outwards. With `onto`, what reaches back over the surface follows its curve instead of
 * lying flat, so that neither side of the band comes through it.
 */
export function addBand(
  s: Surface,
  line: readonly Vec3[],
  normal: (p: Readonly<Vec3>) => Vec3,
  band: Band,
  onto?: (p: Vec3) => Vec3,
): void {
  const n = line.length;
  const m = band.profile.length;
  const first = s.positions.length / 3;
  for (let i = 0; i < n; i++) {
    const p = line[i];
    const a = line[(i + n - 1) % n];
    const b = line[(i + 1) % n];
    const t = normalize3([b[0] - a[0], b[1] - a[1], b[2] - a[2]]);
    const out = normal(p);
    // past the edge: the surface lies to the left of the line
    const past = normalize3(cross3(t, out));
    const up = cross3(past, t);
    for (const [u, v] of band.profile) {
      let q: Vec3 = [p[0] + past[0] * u, p[1] + past[1] * u, p[2] + past[2] * u];
      let away = up;
      if (onto && u < 0) {
        q = onto(q);
        away = normal(q);
      }
      const w = i % 2 && v > 0 ? v * (1 - (band.ribs ?? 0)) : v;
      s.positions.push(q[0] + away[0] * w, q[1] + away[1] * w, q[2] + away[2] * w);
    }
  }
  for (let i = 0; i < n; i++)
    for (let k = 0; k + 1 < m; k++) {
      const j = (i + 1) % n;
      s.faces.push([first + i * m + k, first + i * m + k + 1, first + j * m + k + 1, first + j * m + k]);
      s.materials.push(band.mat);
    }
}

/** Adds `b` to `a`; returns the number `b`'s first vertex got. */
export function mergeSurface(a: Surface, b: Surface): number {
  const first = a.positions.length / 3;
  for (const x of b.positions) a.positions.push(x);
  for (const f of b.faces) a.faces.push(f.map((v) => v + first));
  a.materials.push(...b.materials);
  return first;
}

/**
 * Sews two open edges of one surface that run along each other: triangles and quads across the gap,
 * whichever keeps them shortest. Both loops as `openLoops` gives them (the gap on their right).
 */
export function sewLoops(s: Surface, a: readonly number[], b: readonly number[], mat: number): void {
  const p = s.positions;
  const dist = (v: number, w: number) =>
    Math.hypot(p[v * 3] - p[w * 3], p[v * 3 + 1] - p[w * 3 + 1], p[v * 3 + 2] - p[w * 3 + 2]);
  // the other loop runs the opposite way round the gap
  const back = [...b].reverse();
  let start = 0;
  back.forEach((v, i) => {
    if (dist(a[0], v) < dist(a[0], back[start])) start = i;
  });
  const [n, m] = [a.length, back.length];
  const A = (i: number) => a[i % n];
  const B = (j: number) => back[(start + j) % m];
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    const da = i < n ? dist(A(i + 1), B(j)) : Infinity;
    const db = j < m ? dist(A(i), B(j + 1)) : Infinity;
    if (i < n && j < m) {
      const both = dist(A(i + 1), B(j + 1));
      // a quad where both loops step along together
      if (both <= Math.min(da, db) * 1.02) {
        s.faces.push([A(i + 1), A(i), B(j), B(j + 1)]);
        s.materials.push(mat);
        i++;
        j++;
        continue;
      }
    }
    if (da <= db) {
      s.faces.push([A(i + 1), A(i), B(j)]);
      i++;
    } else {
      s.faces.push([A(i), B(j), B(j + 1)]);
      j++;
    }
    s.materials.push(mat);
  }
}

/** Moves the vertices of a surface from `first` on. */
export function moveSurface(s: Surface, m: Readonly<Mat4>, first = 0): Surface {
  const p = s.positions;
  for (let v = first * 3; v < p.length; v += 3) {
    const q = transformPoint3(m, [p[v], p[v + 1], p[v + 2]]);
    p[v] = q[0];
    p[v + 1] = q[1];
    p[v + 2] = q[2];
  }
  return s;
}

/**
 * Adds a strip lying on a surface along an open line: a flattened, tapering roll with closed ends (a
 * brow, a lace, a mouth). `size(t)` gives half its width and half its thickness at t = 0 … 1.
 */
export function addRoll(
  s: Surface,
  line: readonly Vec3[],
  normal: (p: Readonly<Vec3>) => Vec3,
  size: (t: number) => readonly [number, number],
  mat: number,
  around = 8,
): void {
  const n = line.length;
  const first = s.positions.length / 3;
  for (let i = 0; i < n; i++) {
    const [a, b] = [line[Math.max(0, i - 1)], line[Math.min(n - 1, i + 1)]];
    const t = normalize3([b[0] - a[0], b[1] - a[1], b[2] - a[2]]);
    const side = normalize3(cross3(t, normal(line[i])));
    const up = cross3(side, t);
    const [w, h] = size(i / (n - 1));
    for (let k = 0; k < around; k++) {
      const c = Math.cos((2 * Math.PI * k) / around) * w;
      const d = Math.sin((2 * Math.PI * k) / around) * h;
      s.positions.push(...([0, 1, 2].map((j) => line[i][j] + side[j] * c + up[j] * d) as Vec3));
    }
  }
  const put = (f: number[]) => {
    s.faces.push(f);
    s.materials.push(mat);
  };
  for (let i = 0; i + 1 < n; i++)
    for (let k = 0; k < around; k++) {
      const [a, b] = [first + i * around, first + (i + 1) * around];
      const q = (k + 1) % around;
      put([a + k, b + k, b + q, a + q]);
    }
  const end = first + (n - 1) * around;
  put(Array.from({ length: around }, (_, k) => first + k));
  put(Array.from({ length: around }, (_, k) => end + around - 1 - k));
}

/** The open edge of a surface that runs closest to where `g` is zero, or null. */
export function loopAt(s: Surface, g: (p: Readonly<Vec3>) => number, within: number): number[] | null {
  let best: number[] | null = null;
  for (const loop of openLoops(s)) {
    if (!loop.every((v) => Math.abs(g(at(s.positions, v))) < within)) continue;
    if (!best || loop.length > best.length) best = loop;
  }
  return best;
}

/** Adds `b` to `a` and sews the edge of each that `g` names (a's stops short of b's by a small gap). */
export function sewOn(a: Surface, b: Surface, g: (p: Readonly<Vec3>) => number, within: number): void {
  const la = loopAt(a, g, within);
  const lb = loopAt(b, g, within);
  const mat = b.materials[0] ?? 0;
  const first = mergeSurface(a, b);
  if (la && lb)
    sewLoops(
      a,
      la,
      lb.map((v) => v + first),
      mat,
    );
}
