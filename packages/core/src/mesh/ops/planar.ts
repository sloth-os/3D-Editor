import type { Vec3 } from '../../math/types';
import { planeBasis, polygonNormal } from './util';

/*
 * Polygons in their own plane, for the tools that cut faces: the plane of a face, whether a point is
 * inside, mean value coordinates, and `splitPolygon`, which divides an outline along lines inside it.
 */

export type P2 = [number, number];

/** A face seen in its own plane, counter-clockwise. */
export interface PlaneView {
  normal: Vec3;
  pts: P2[];
  /** Longest side of the box around the face. */
  size: number;
  to(p: Readonly<Vec3>): P2;
}

/** The view of a polygon along its normal, or null when it has no area. */
export function planeView(pts: readonly Vec3[]): PlaneView | null {
  const n = polygonNormal(pts);
  const l = Math.hypot(n[0], n[1], n[2]);
  if (!(l > 1e-300)) return null;
  const normal: Vec3 = [n[0] / l, n[1] / l, n[2] / l];
  const [t, b] = planeBasis(normal);
  const o = pts[0];
  const to = (p: Readonly<Vec3>): P2 => {
    const x = p[0] - o[0];
    const y = p[1] - o[1];
    const z = p[2] - o[2];
    return [x * t[0] + y * t[1] + z * t[2], x * b[0] + y * b[1] + z * b[2]];
  };
  const flat = pts.map(to);
  const size = extent(flat);
  // a polygon much thinner than rounding can tell has no plane worth the name
  if (!(size > 0) || l < 1e-12 * size * size) return null;
  return { normal, pts: flat, size, to };
}

/** Longest side of the box around flat points. */
export function extent(pts: readonly P2[]): number {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const [x, y] of pts) {
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    if (y > y1) y1 = y;
  }
  return Math.max(x1 - x0, y1 - y0);
}

/** Even-odd test of a point against a polygon (points on the border may go either way). */
export function insidePolygon(poly: readonly P2[], x: number, y: number): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

export function signedArea(poly: readonly P2[]): number {
  let a = 0;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++)
    a += poly[j][0] * poly[i][1] - poly[i][0] * poly[j][1];
  return a / 2;
}

/**
 * Mean value coordinates of a point in a polygon: weights of the corners that add up to 1, give back
 * every linear function exactly and are linear along the edges, also for concave polygons.
 */
export function meanValueWeights(poly: readonly P2[], p: P2): number[] {
  const n = poly.length;
  const eps = 1e-9 * (extent(poly) || 1);
  const d = poly.map((q): P2 => [q[0] - p[0], q[1] - p[1]]);
  const r = d.map((q) => Math.hypot(q[0], q[1]));
  const out = new Array<number>(n).fill(0);
  for (let i = 0; i < n; i++)
    if (r[i] <= eps) {
      out[i] = 1;
      return out;
    }
  const tan = new Array<number>(n);
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const cross = d[i][0] * d[j][1] - d[i][1] * d[j][0];
    const dot = d[i][0] * d[j][0] + d[i][1] * d[j][1];
    const len = Math.hypot(d[j][0] - d[i][0], d[j][1] - d[i][1]);
    if (dot < 0 && Math.abs(cross) <= eps * len) {
      out[i] = r[j] / (r[i] + r[j]);
      out[j] = r[i] / (r[i] + r[j]);
      return out;
    }
    tan[i] = cross / (r[i] * r[j] + dot);
  }
  let sum = 0;
  for (let i = 0; i < n; i++) sum += out[i] = (tan[(i + n - 1) % n] + tan[i]) / r[i];
  if (Math.abs(sum) < 1e-300) return out.fill(1 / n);
  return out.map((w) => w / sum);
}

/** A point `splitPolygon` made where two lines cross: at `t` of the way from node `a` to node `b`. */
export interface CrossNode {
  a: number;
  b: number;
  t: number;
}

export interface PolygonSplit {
  /** The parts as loops of nodes, counter-clockwise. */
  loops: number[][];
  /** Nodes after the given ones: where lines cross. */
  added: CrossNode[];
  /** The pieces of the lines that are now edges between parts, or run along the outline. */
  used: [number, number][];
  /** Pieces that were dropped: dead ends and what is outside. */
  dropped: number;
}

/**
 * Divides a polygon along lines. `nodes` holds the outline (the first `outline` nodes, counter-clockwise)
 * and the points inside it; `lines` join nodes. Lines are split where they cross or touch each other, dead
 * ends are dropped, and closed lines that touch nothing are joined to the rest by two short edges, so that
 * no part has a hole. Returns null when the parts do not come out clean (a line leaves the polygon).
 */
export function splitPolygon(
  nodes: readonly P2[],
  outline: number,
  lines: readonly (readonly [number, number])[],
): PolygonSplit | null {
  const P: P2[] = nodes.slice();
  const poly = P.slice(0, outline);
  const size = extent(poly);
  const eps = 1e-7 * size;
  const added: CrossNode[] = [];
  const key = (a: number, b: number): number => (a < b ? a * 4194304 + b : b * 4194304 + a);
  const outlineEdge = new Set<number>();
  for (let i = 0; i < outline; i++) outlineEdge.add(key(i, (i + 1) % outline));

  // ---- the lines split at nodes they pass and where they cross each other
  const stops: { t: number; n: number }[][] = lines.map(([a, b]) => [
    { t: 0, n: a },
    { t: 1, n: b },
  ]);
  const onLine = (a: P2, b: P2, q: P2): number | null => {
    const ux = b[0] - a[0];
    const uy = b[1] - a[1];
    const l2 = ux * ux + uy * uy;
    if (l2 <= eps * eps) return null;
    const t = ((q[0] - a[0]) * ux + (q[1] - a[1]) * uy) / l2;
    if (t <= 0 || t >= 1) return null;
    const off = Math.hypot(a[0] + ux * t - q[0], a[1] + uy * t - q[1]);
    return off <= eps ? t : null;
  };
  lines.forEach(([a, b], k) => {
    for (let n = 0; n < nodes.length; n++) {
      if (n === a || n === b) continue;
      const t = onLine(P[a], P[b], P[n]);
      if (t !== null) stops[k].push({ t, n });
    }
  });
  const crossing = (a: P2, b: P2, c: P2, d: P2): [number, number] | null => {
    const rx = b[0] - a[0];
    const ry = b[1] - a[1];
    const sx = d[0] - c[0];
    const sy = d[1] - c[1];
    const den = rx * sy - ry * sx;
    if (Math.abs(den) <= 1e-14 * Math.hypot(rx, ry) * Math.hypot(sx, sy)) return null;
    const qx = c[0] - a[0];
    const qy = c[1] - a[1];
    const t = (qx * sy - qy * sx) / den;
    const u = (qx * ry - qy * rx) / den;
    return t > 0 && t < 1 && u > 0 && u < 1 ? [t, u] : null;
  };
  const near = (p: P2): number => {
    for (let n = 0; n < P.length; n++) if (Math.hypot(P[n][0] - p[0], P[n][1] - p[1]) <= eps) return n;
    return -1;
  };
  for (let i = 0; i < lines.length; i++) {
    const [a, b] = lines[i];
    for (let j = i + 1; j < lines.length; j++) {
      const [c, d] = lines[j];
      if (a === c || a === d || b === c || b === d) continue;
      const x = crossing(P[a], P[b], P[c], P[d]);
      if (!x) continue;
      const p: P2 = [P[a][0] + (P[b][0] - P[a][0]) * x[0], P[a][1] + (P[b][1] - P[a][1]) * x[0]];
      let n = near(p);
      if (n < 0) {
        n = P.length;
        P.push(p);
        added.push({ a, b, t: x[0] });
      }
      if (n !== a && n !== b && !stops[i].some((s) => s.n === n)) stops[i].push({ t: x[0], n });
      if (n !== c && n !== d && !stops[j].some((s) => s.n === n)) stops[j].push({ t: x[1], n });
    }
  }

  // ---- the pieces that lie inside
  const edges = new Map<number, [number, number]>();
  const along = new Map<number, [number, number]>();
  let dropped = 0;
  for (const s of stops) {
    s.sort((p, q) => p.t - q.t);
    for (let i = 0; i + 1 < s.length; i++) {
      const a = s[i].n;
      const b = s[i + 1].n;
      if (a === b) continue;
      const k = key(a, b);
      if (outlineEdge.has(k)) {
        along.set(k, [a, b]);
        continue;
      }
      let leaves = !insidePolygon(poly, (P[a][0] + P[b][0]) / 2, (P[a][1] + P[b][1]) / 2);
      for (let o = 0; o < outline && !leaves; o++) {
        const o2 = (o + 1) % outline;
        if (o !== a && o !== b && o2 !== a && o2 !== b) leaves = !!crossing(P[a], P[b], P[o], P[o2]);
      }
      if (leaves) dropped++;
      else edges.set(k, [a, b]);
    }
  }

  // ---- dead ends
  const degree = new Array<number>(P.length).fill(0);
  for (let i = 0; i < outline; i++) degree[i] = 2;
  for (const [a, b] of edges.values()) {
    degree[a]++;
    degree[b]++;
  }
  for (let again = true; again;) {
    again = false;
    for (const [k, [a, b]] of edges)
      if (degree[a] < 2 || degree[b] < 2) {
        edges.delete(k);
        degree[a]--;
        degree[b]--;
        dropped++;
        again = true;
      }
  }
  const result = (loops: number[][], used: [number, number][]): PolygonSplit => ({
    loops,
    added,
    used: [...used, ...along.values()],
    dropped,
  });
  const whole = Array.from({ length: outline }, (_, i) => i);
  if (!edges.size) return result([whole], []);
  const used = [...edges.values()];

  // ---- a line through the inside that crosses nothing, for closed lines that touch nothing
  const free = (a: number, b: number, region: readonly P2[]): boolean => {
    if (edges.has(key(a, b)) || outlineEdge.has(key(a, b))) return false;
    for (let n = 0; n < P.length; n++)
      if (n !== a && n !== b && degree[n] > 0 && onLine(P[a], P[b], P[n]) !== null) return false;
    for (let o = 0; o < outline; o++) {
      const o2 = (o + 1) % outline;
      if (o !== a && o !== b && o2 !== a && o2 !== b && crossing(P[a], P[b], P[o], P[o2])) return false;
    }
    for (const [c, d] of edges.values())
      if (c !== a && c !== b && d !== a && d !== b && crossing(P[a], P[b], P[c], P[d])) return false;
    return insidePolygon(region, (P[a][0] + P[b][0]) / 2, (P[a][1] + P[b][1]) / 2);
  };
  const dist = (a: number, b: number): number => Math.hypot(P[a][0] - P[b][0], P[a][1] - P[b][1]);
  /** Joins one of `from` to one of `to` by the cheapest free edge. */
  const join = (
    from: readonly number[],
    to: readonly number[],
    cost: (a: number, b: number) => number,
    region: readonly P2[],
  ): boolean => {
    const pairs: [number, number, number][] = [];
    for (const a of from) for (const b of to) if (a !== b) pairs.push([cost(a, b), a, b]);
    pairs.sort((x, y) => x[0] - y[0] || x[1] - y[1] || x[2] - y[2]);
    for (const [, a, b] of pairs)
      if (free(a, b, region)) {
        edges.set(key(a, b), [a, b]);
        degree[a]++;
        degree[b]++;
        return true;
      }
    return false;
  };
  for (;;) {
    const next = new Map<number, number[]>();
    const link = (a: number, b: number): void => {
      const l = next.get(a);
      if (l) l.push(b);
      else next.set(a, [b]);
    };
    for (const [a, b] of edges.values()) {
      link(a, b);
      link(b, a);
    }
    const reached = new Set<number>(whole);
    const stack = whole.slice();
    while (stack.length)
      for (const w of next.get(stack.pop()!) ?? [])
        if (!reached.has(w)) {
          reached.add(w);
          stack.push(w);
        }
    const apart = [...next.keys()].filter((v) => !reached.has(v));
    if (!apart.length) break;
    if (!join(apart, [...reached], dist, poly)) return null;
  }

  // ---- the parts, read off by walking around each with the inside on the left
  const total = signedArea(poly);
  for (let round = 0; round < 64; round++) {
    const out: { to: number; angle: number }[][] = P.map(() => []);
    const push = (a: number, b: number): void => {
      out[a].push({ to: b, angle: Math.atan2(P[b][1] - P[a][1], P[b][0] - P[a][0]) });
    };
    for (let i = 0; i < outline; i++) {
      push(i, (i + 1) % outline);
      push((i + 1) % outline, i);
    }
    for (const [a, b] of edges.values()) {
      push(a, b);
      push(b, a);
    }
    for (const list of out) list.sort((p, q) => p.angle - q.angle);
    const dir = (a: number, b: number): number => a * 4194304 + b;
    const outer = new Set<number>();
    for (let i = 0; i < outline; i++) outer.add(dir((i + 1) % outline, i));
    const starts: [number, number][] = [];
    for (let i = 0; i < outline; i++) starts.push([i, (i + 1) % outline]);
    for (const [a, b] of edges.values()) starts.push([a, b], [b, a]);
    const done = new Set<number>();
    const loops: number[][] = [];
    for (const [a0, b0] of starts) {
      if (done.has(dir(a0, b0))) continue;
      const loop: number[] = [];
      let a = a0;
      let b = b0;
      do {
        if (outer.has(dir(a, b)) || done.has(dir(a, b))) return null;
        done.add(dir(a, b));
        loop.push(a);
        const list = out[b];
        const back = list.findIndex((e) => e.to === a);
        const go = list[(back + list.length - 1) % list.length].to;
        a = b;
        b = go;
      } while (a !== a0 || b !== b0);
      loops.push(loop);
    }
    // a corner that a part passes twice: a closed line hangs on it
    let twice: { loop: number[]; at: number; i: number; j: number } | null = null;
    for (const loop of loops) {
      const first = new Map<number, number>();
      for (let i = 0; i < loop.length && !twice; i++) {
        const seen = first.get(loop[i]);
        if (seen !== undefined) twice = { loop, at: loop[i], i: seen, j: i };
        else first.set(loop[i], i);
      }
      if (twice) break;
    }
    if (twice) {
      const { loop, at, i, j } = twice;
      const times = new Map<number, number>();
      for (const v of loop) times.set(v, (times.get(v) ?? 0) + 1);
      const parts = [loop.slice(i + 1, j), [...loop.slice(j + 1), ...loop.slice(0, i)]].map((s) => {
        const once = s.filter((v) => times.get(v) === 1);
        return once.length ? once : s;
      });
      const region = loop.map((v) => P[v]);
      // as far as possible from where it hangs, and short
      const cost = (a: number, b: number): number => dist(a, b) - Math.min(dist(a, at), dist(b, at));
      if (!join(parts[0], parts[1], cost, region)) return null;
      continue;
    }
    let sum = 0;
    for (const loop of loops) {
      const a = signedArea(loop.map((v) => P[v]));
      if (loop.length < 3 || a < 1e-13 * size * size) return null;
      sum += a;
    }
    if (Math.abs(sum - total) > 1e-6 * size * size) return null;
    return result(loops, used);
  }
  return null;
}

/** The map from space onto the plane with unit normal `n` through `origin`. */
export function planeBasisView(n: Readonly<Vec3>, origin: Readonly<Vec3>): (p: Readonly<Vec3>) => P2 {
  const [t, b] = planeBasis(n);
  return (p) => {
    const x = p[0] - origin[0];
    const y = p[1] - origin[1];
    const z = p[2] - origin[2];
    return [x * t[0] + y * t[1] + z * t[2], x * b[0] + y * b[1] + z * b[2]];
  };
}
