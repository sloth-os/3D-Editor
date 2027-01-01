import type { Vec3 } from '../../math/types';
import type { MeshData } from '../types';
import { cloneMesh, edgeKey, parseEdgeKey } from '../types';
import { type MeshSelection, selectedVertexSet } from '../selection';
import { type EdgeChain, edgeChains, selectedEdgeKeys } from './chains';
import type { MeshOpResult } from './types';
import { bestFitNormal, centroid, planeBasis, pushTo, requireNonEmpty, setVpos, vpos } from './util';

/*
 * Tidying loops: a round one (`loopCircle`), a flat one, a smooth one, one with even steps. Each works on
 * the chains of the selected edges; when faces are selected, on the border around them, and what lies
 * inside goes along.
 */

interface LoopWork {
  chains: EdgeChain[];
  /** Selected vertices that lie on no chain. */
  inside: Set<number>;
}

function loopsOf(m: MeshData, sel: MeshSelection): LoopWork {
  let keys: string[];
  const inside = new Set<number>();
  if (sel.faces.size) {
    const times = new Map<string, number>();
    for (const f of sel.faces) {
      const face = m.faces[f] ?? [];
      for (const [i, v] of face.entries()) {
        inside.add(v);
        const k = edgeKey(v, face[(i + 1) % face.length]);
        times.set(k, (times.get(k) ?? 0) + 1);
      }
    }
    keys = [...times].filter(([, n]) => n === 1).map(([k]) => k);
  } else {
    keys = selectedEdgeKeys(m, sel);
    for (let i = 0; i + 1 < m.looseEdges.length; i += 2) {
      const k = edgeKey(m.looseEdges[i], m.looseEdges[i + 1]);
      if (sel.edges.has(k)) keys.push(k);
    }
  }
  requireNonEmpty(keys.length, 'edges in a row (or faces with a border)');
  const chains = edgeChains(keys, 'the loops');
  for (const c of chains) for (const v of c.verts) inside.delete(v);
  return { chains, inside };
}

/**
 * Gives the vertices inside the chains a way of their own: each the mean of its neighbours' ways, so that
 * they go with the border as a rubber sheet does.
 */
function spreadInwards(
  m: MeshData,
  sel: MeshSelection,
  inside: ReadonlySet<number>,
  shift: Map<number, Vec3>,
): void {
  const ids = [...inside, ...shift.keys()];
  const at = new Map(ids.map((v, i) => [v, i]));
  const n = inside.size;
  const next: number[][] = Array.from({ length: n }, () => []);
  for (const f of sel.faces) {
    const face = m.faces[f] ?? [];
    face.forEach((v, i) => {
      const k = at.get(v)!;
      if (k < n) next[k].push(at.get(face[(i + 1) % face.length])!, at.get(face.at(i - 1)!)!);
    });
  }
  const way = new Float64Array(ids.length * 3);
  for (let i = n; i < ids.length; i++) way.set(shift.get(ids[i])!, i * 3);
  // successive over-relaxation: a sheet of k vertices across settles in some 6 k rounds
  const across = Math.sqrt(n) + 1;
  const over = 2 / (1 + Math.sin(Math.PI / (across + 1)));
  const rounds = Math.min(1000, Math.ceil(20 + 6 * across));
  for (let r = 0; r < rounds; r++)
    for (let i = 0; i < n; i++) {
      const l = next[i];
      for (let k = 0; k < 3; k++) {
        let sum = 0;
        for (const w of l) sum += way[w * 3 + k];
        way[i * 3 + k] += (sum / l.length - way[i * 3 + k]) * over;
      }
    }
  for (let i = 0; i < n; i++) shift.set(ids[i], [way[i * 3], way[i * 3 + 1], way[i * 3 + 2]]);
}

/** Moves the chains, and what lies inside them by the way of its surroundings. */
function apply(
  src: MeshData,
  sel: MeshSelection,
  work: LoopWork,
  to: ReadonlyMap<number, Vec3>,
  influence: number,
): MeshOpResult & { moved: number; loops: number } {
  const m = cloneMesh(src);
  const shift = new Map<number, Vec3>();
  for (const [v, p] of to) {
    const q = vpos(src, v);
    shift.set(v, [(p[0] - q[0]) * influence, (p[1] - q[1]) * influence, (p[2] - q[2]) * influence]);
  }
  if (work.inside.size) spreadInwards(src, sel, work.inside, shift);
  let moved = 0;
  for (const [v, d] of shift) {
    if (Math.hypot(...d) < 1e-12) continue;
    const q = vpos(src, v);
    setVpos(m, v, [q[0] + d[0], q[1] + d[1], q[2] + d[2]]);
    moved++;
  }
  return { mesh: m, selection: sel, moved, loops: work.chains.length };
}

const dist = (a: Vec3, b: Vec3): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

export interface LoopCircleOptions {
  influence?: number;
  /** Radius (object space); absent: the mean distance of the loop to its middle. */
  radius?: number;
  /** Same steps all round (else every vertex keeps its direction from the middle). */
  regular?: boolean;
  /** Put the circle into the plane of the loop (else only the distance to the axis changes). */
  flatten?: boolean;
}

/** Makes every selected loop a circle. */
export function loopCircle(src: MeshData, sel: MeshSelection, opts: LoopCircleOptions = {}) {
  const work = loopsOf(src, sel);
  const to = new Map<number, Vec3>();
  for (const c of work.chains) {
    if (c.verts.length < 3) continue;
    const pts = c.verts.map((v) => vpos(src, v));
    const mid = loopCentre(pts, c.closed);
    const n = bestFitNormal(pts);
    const [t, b] = planeBasis(n);
    const flat = pts.map((p) => {
      const d = [p[0] - mid[0], p[1] - mid[1], p[2] - mid[2]];
      return [
        d[0] * t[0] + d[1] * t[1] + d[2] * t[2],
        d[0] * b[0] + d[1] * b[1] + d[2] * b[2],
        d[0] * n[0] + d[1] * n[1] + d[2] * n[2],
      ];
    });
    const r = opts.radius ?? flat.reduce((s, p) => s + Math.hypot(p[0], p[1]), 0) / flat.length;
    const angle = flat.map((p) => Math.atan2(p[1], p[0]));
    const k = angle.length;
    if ((opts.regular ?? true) && c.closed) {
      let area = 0;
      flat.forEach((p, i) => (area += p[0] * flat[(i + 1) % k][1] - p[1] * flat[(i + 1) % k][0]));
      const step = ((area < 0 ? -1 : 1) * 2 * Math.PI) / k;
      // the turn that moves the vertices least
      let x = 0;
      let y = 0;
      angle.forEach((a, i) => {
        x += Math.cos(a - i * step);
        y += Math.sin(a - i * step);
      });
      const turn = Math.atan2(y, x);
      for (let i = 0; i < k; i++) angle[i] = turn + i * step;
    }
    c.verts.forEach((v, i) => {
      const [x, y] = [r * Math.cos(angle[i]), r * Math.sin(angle[i])];
      const h = (opts.flatten ?? true) ? 0 : flat[i][2];
      to.set(v, [0, 1, 2].map((j) => mid[j] + x * t[j] + y * b[j] + h * n[j]) as Vec3);
    });
  }
  if (!to.size) throw new Error('A circle needs a loop of three or more vertices');
  return apply(src, sel, work, to, opts.influence ?? 1);
}

/** Middle of a loop, weighted by length so that many vertices on one side do not pull it there. */
function loopCentre(pts: Vec3[], closed: boolean): Vec3 {
  const c: Vec3 = [0, 0, 0];
  let total = 0;
  for (let i = 0; i + (closed ? 0 : 1) < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    const l = dist(a, b);
    total += l;
    for (let k = 0; k < 3; k++) c[k] += ((a[k] + b[k]) / 2) * l;
  }
  return total > 0 ? [c[0] / total, c[1] / total, c[2] / total] : centroid(pts);
}

/** Puts the selected vertices into one plane: each connected part its own best one, or one with `normal`. */
export function loopFlatten(
  src: MeshData,
  sel: MeshSelection,
  opts: { influence?: number; normal?: Vec3 } = {},
): MeshOpResult & { moved: number; loops: number } {
  const verts = selectedVertexSet(src, sel);
  if (verts.size < (opts.normal ? 1 : 4)) throw new Error('Select at least four vertices to flatten');
  const next = new Map<number, number[]>();
  for (const k of sel.edges) {
    const [a, b] = parseEdgeKey(k);
    pushTo(next, a, b);
    pushTo(next, b, a);
  }
  const parts: number[][] = [];
  const seen = new Set<number>();
  for (const v of verts) {
    if (seen.has(v)) continue;
    const part = [v];
    seen.add(v);
    for (const x of part)
      for (const w of next.get(x) ?? [])
        if (!seen.has(w)) {
          seen.add(w);
          part.push(w);
        }
    parts.push(part);
  }
  // vertices that no edge joins lie in one plane together
  const groups = parts.some((p) => p.length < 3) ? [[...verts]] : parts;
  const to = new Map<number, Vec3>();
  for (const g of groups) {
    const pts = g.map((v) => vpos(src, v));
    const l = opts.normal ? Math.hypot(...opts.normal) : 0;
    const n: Vec3 = opts.normal && l > 1e-12 ? (opts.normal.map((x) => x / l) as Vec3) : bestFitNormal(pts);
    const c = centroid(pts);
    g.forEach((v, i) => {
      const d = (pts[i][0] - c[0]) * n[0] + (pts[i][1] - c[1]) * n[1] + (pts[i][2] - c[2]) * n[2];
      to.set(v, [pts[i][0] - d * n[0], pts[i][1] - d * n[1], pts[i][2] - d * n[2]]);
    });
  }
  return apply(
    src,
    sel,
    { chains: groups.map((verts) => ({ verts, closed: false })), inside: new Set() },
    to,
    opts.influence ?? 1,
  );
}

/** Smooths the selected loops along themselves; they keep their size, open ends stay. */
export function loopRelax(
  src: MeshData,
  sel: MeshSelection,
  opts: { influence?: number; iterations?: number } = {},
) {
  const work = loopsOf(src, sel);
  const to = new Map<number, Vec3>();
  for (const c of work.chains) {
    let pts = c.verts.map((v) => vpos(src, v));
    const n = pts.length;
    if (n < 3) continue;
    const pass = (amount: number): void => {
      pts = pts.map((p, i) => {
        if (!c.closed && (i === 0 || i === n - 1)) return p;
        const a = pts[(i + n - 1) % n];
        const b = pts[(i + 1) % n];
        return [0, 1, 2].map((k) => p[k] + ((a[k] + b[k]) / 2 - p[k]) * amount) as Vec3;
      });
    };
    // smoothing shrinks a loop, the pass outwards after it gives the size back (Taubin)
    for (let i = 0; i < (opts.iterations ?? 3); i++) {
      pass(0.5);
      pass(-0.53);
      pass(0.3);
      pass(-0.31);
    }
    c.verts.forEach((v, i) => to.set(v, pts[i]));
  }
  return apply(src, sel, work, to, opts.influence ?? 1);
}

/** Spreads the vertices of the selected loops evenly along them; open ends stay. */
export function loopSpace(src: MeshData, sel: MeshSelection, opts: { influence?: number } = {}) {
  const work = loopsOf(src, sel);
  const to = new Map<number, Vec3>();
  for (const c of work.chains) {
    const pts = c.verts.map((v) => vpos(src, v));
    const line = c.closed ? [...pts, pts[0]] : pts;
    const at = [0];
    for (let i = 0; i + 1 < line.length; i++) at.push(at[i] + dist(line[i], line[i + 1]));
    const total = at[at.length - 1];
    if (!(total > 0) || pts.length < 3) continue;
    let k = 0;
    c.verts.forEach((v, i) => {
      const s = (total * i) / (line.length - 1);
      while (k + 2 < line.length && at[k + 1] < s) k++;
      const t = (s - at[k]) / (at[k + 1] - at[k] || 1);
      const [a, b] = [line[k], line[k + 1]];
      to.set(v, [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]);
    });
  }
  return apply(src, sel, work, to, opts.influence ?? 1);
}
