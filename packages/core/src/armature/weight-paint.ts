import type { Vec3 } from '../math/types';
import type { MeshData } from '../mesh/types';

/*
 * Painting vertex weights: how a brush meets the vertices, what it does to a group, what happens to the
 * other bones of a vertex, and the colours weights are shown in. Plain arrays, one weight per vertex, so
 * that the browser shows a stroke with the same functions while it is drawn.
 */

/** A place of a brush on a mesh: position, direction of the surface, radius, strength. */
export interface WeightDab {
  at: Readonly<Vec3>;
  normal?: Readonly<Vec3>;
  radius: number;
  strength: number;
}

export const WEIGHT_BLENDS = ['MIX', 'ADD', 'SUBTRACT', 'SMOOTH'] as const;
export type WeightBlend = (typeof WEIGHT_BLENDS)[number];

/** Points of one stroke at most. */
export const MAX_WEIGHT_POINTS = 4000;

/** Unit normals of the vertices, in the space of the positions × scale. */
export function skinNormals(mesh: MeshData, scale: Vec3): Float32Array {
  const P = mesh.positions;
  const out = new Float32Array(P.length);
  const at = (v: number, k: number) => P[v * 3 + k]! * scale[k]!;
  for (const f of mesh.faces)
    for (let i = 1; i + 1 < f.length; i++) {
      const [a, b, c] = [f[0]!, f[i]!, f[i + 1]!];
      const e = [0, 1, 2].map((k) => at(b, k) - at(a, k));
      const g = [0, 1, 2].map((k) => at(c, k) - at(a, k));
      const n = [e[1]! * g[2]! - e[2]! * g[1]!, e[2]! * g[0]! - e[0]! * g[2]!, e[0]! * g[1]! - e[1]! * g[0]!];
      for (const v of [a, b, c]) for (let k = 0; k < 3; k++) out[v * 3 + k]! += n[k]!;
    }
  for (let i = 0; i < out.length; i += 3) {
    const l = Math.sqrt(out[i]! ** 2 + out[i + 1]! ** 2 + out[i + 2]! ** 2) || 1;
    out[i]! /= l;
    out[i + 1]! /= l;
    out[i + 2]! /= l;
  }
  return out;
}

/** Neighbours of every vertex along edges: those of vertex v are `list[start[v]] … list[start[v + 1] − 1]`. */
export interface VertexNeighbours {
  start: Uint32Array;
  list: Uint32Array;
}

export function vertexNeighbours(
  mesh: Pick<MeshData, 'positions' | 'faces' | 'looseEdges'>,
): VertexNeighbours {
  const n = mesh.positions.length / 3;
  const sets = Array.from({ length: n }, () => new Set<number>());
  const join = (a: number, b: number) => {
    if (a === b) return;
    sets[a]!.add(b);
    sets[b]!.add(a);
  };
  for (const f of mesh.faces) for (let i = 0; i < f.length; i++) join(f[i]!, f[(i + 1) % f.length]!);
  for (let i = 0; i + 1 < mesh.looseEdges.length; i += 2) join(mesh.looseEdges[i]!, mesh.looseEdges[i + 1]!);
  const start = new Uint32Array(n + 1);
  sets.forEach((s, v) => (start[v + 1] = start[v]! + s.size));
  const list = new Uint32Array(start[n]!);
  sets.forEach((s, v) =>
    list.set(
      [...s].sort((a, b) => a - b),
      start[v],
    ),
  );
  return { start, list };
}

/**
 * How much a brush that runs through `dabs` takes hold of every vertex, 0 … 1: by the distance in space,
 * and only where the surface faces the brush. `scale` turns positions into the space of the dabs.
 */
export function weightCoverage(
  positions: ArrayLike<number>,
  normals: ArrayLike<number> | null,
  dabs: readonly WeightDab[],
  hardness = 0,
  scale: Readonly<Vec3> = [1, 1, 1],
): Float32Array {
  const n = positions.length / 3;
  const out = new Float32Array(n);
  const soft = Math.max(1e-3, 1 - hardness);
  for (let v = 0; v < n; v++) {
    const x = positions[v * 3]! * scale[0];
    const y = positions[v * 3 + 1]! * scale[1];
    const z = positions[v * 3 + 2]! * scale[2];
    let most = 0;
    for (let i = 0; i < Math.max(1, dabs.length - 1); i++) {
      const a = dabs[i]!;
      const b = dabs[Math.min(i + 1, dabs.length - 1)]!;
      const ux = b.at[0] - a.at[0];
      const uy = b.at[1] - a.at[1];
      const uz = b.at[2] - a.at[2];
      const l = ux * ux + uy * uy + uz * uz;
      const along = (x - a.at[0]) * ux + (y - a.at[1]) * uy + (z - a.at[2]) * uz;
      const s = l > 0 ? Math.min(1, Math.max(0, along / l)) : 0;
      const dx = a.at[0] + ux * s - x;
      const dy = a.at[1] + uy * s - y;
      const dz = a.at[2] + uz * s - z;
      const r = a.radius + (b.radius - a.radius) * s;
      const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
      if (!(d < r)) continue;
      const q = Math.min(1, (1 - d / r) / soft);
      let k = q * q * (3 - 2 * q) * (a.strength + (b.strength - a.strength) * s);
      const m = s < 0.5 ? a.normal : b.normal;
      if (normals && m) {
        const facing = normals[v * 3]! * m[0] + normals[v * 3 + 1]! * m[1] + normals[v * 3 + 2]! * m[2];
        k *= Math.min(1, Math.max(0, (facing + 0.4) / 0.3));
      }
      if (k > most) most = k;
    }
    out[v] = Math.min(1, most);
  }
  return out;
}

/** One stroke on a group of weights: new weights, in a new array. */
export function strokeWeights(
  weights: Float32Array,
  coverage: ArrayLike<number>,
  weight: number,
  blend: WeightBlend,
  neighbours?: VertexNeighbours,
): Float32Array {
  if (blend === 'SMOOTH') {
    if (!neighbours) throw new Error('SMOOTH needs the neighbours of the vertices');
    return smoothWeights([weights], neighbours, 0.5, 4, coverage)[0]!;
  }
  const out = weights.slice();
  for (let v = 0; v < out.length; v++) {
    const k = coverage[v]!;
    if (!(k > 0)) continue;
    const w = out[v]!;
    const to = blend === 'MIX' ? w + (weight - w) * k : blend === 'ADD' ? w + weight * k : w - weight * k;
    out[v] = Math.min(1, Math.max(0, to));
  }
  return out;
}

/**
 * Weights evened out along the edges of a mesh: every round each vertex goes `factor` of the way to the mean of
 * its neighbours. All groups together keep the sum of a vertex when they all had it. New arrays.
 */
export function smoothWeights(
  groups: readonly Float32Array[],
  { start, list }: VertexNeighbours,
  factor: number,
  rounds: number,
  coverage?: ArrayLike<number>,
): Float32Array[] {
  return groups.map((g) => {
    let from = g.slice();
    let to = new Float32Array(g.length);
    for (let r = 0; r < rounds; r++) {
      for (let v = 0; v < from.length; v++) {
        const a = start[v]!;
        const b = start[v + 1]!;
        const k = factor * (coverage ? coverage[v]! : 1);
        if (!(k > 0) || a === b) {
          to[v] = from[v]!;
          continue;
        }
        let sum = 0;
        for (let i = a; i < b; i++) sum += from[list[i]!]!;
        to[v] = from[v]! + (sum / (b - a) - from[v]!) * k;
      }
      [from, to] = [to, from];
    }
    return from;
  });
}

/**
 * Makes the weights of each vertex add up to 1 by changing the groups other than `kept` (in place), so that
 * what was painted stays; `locked` ones keep theirs, and `kept` gets no more than they leave. A vertex that
 * no other group holds goes to `kept` alone; returns how many there were. Only vertices with coverage,
 * when that is given.
 */
export function shareRest(
  groups: readonly Float32Array[],
  kept: number,
  coverage?: ArrayLike<number>,
  locked: ReadonlySet<number> = new Set(),
): number {
  const own = groups[kept]!;
  let alone = 0;
  for (let v = 0; v < own.length; v++) {
    if (coverage && !(coverage[v]! > 0)) continue;
    let rest = 0;
    let room = 1;
    groups.forEach((g, i) => {
      if (locked.has(i)) room -= g[v]!;
      else if (i !== kept) rest += g[v]!;
    });
    room = Math.max(0, room);
    own[v] = Math.min(room, own[v]!);
    if (rest > 1e-6) {
      const f = Math.max(0, room - own[v]!) / rest;
      groups.forEach((g, i) => {
        if (i !== kept && !locked.has(i)) g[v]! *= f;
      });
    } else if (own[v]! > 0 && own[v]! < room) {
      own[v] = room;
      alone++;
    }
  }
  return alone;
}

/** Makes the weights of each vertex add up to 1 (in place); vertices without any stay so. */
export function normalizeWeights(groups: readonly Float32Array[]): void {
  const n = groups[0]?.length ?? 0;
  for (let v = 0; v < n; v++) {
    let sum = 0;
    for (const g of groups) sum += g[v]!;
    if (sum > 1e-9) for (const g of groups) g[v]! /= sum;
  }
}

/**
 * Leaves each vertex its `most` strongest groups and nothing below `least` (in place); what they lose goes to
 * the others in proportion. Returns the number of vertices changed.
 */
export function limitWeights(groups: readonly Float32Array[], most: number, least = 0): number {
  const n = groups[0]?.length ?? 0;
  let changed = 0;
  for (let v = 0; v < n; v++) {
    const on: number[] = [];
    let sum = 0;
    groups.forEach((g, i) => {
      if (!(g[v]! > 0)) return;
      on.push(i);
      sum += g[v]!;
    });
    on.sort((a, b) => groups[b]![v]! - groups[a]![v]! || a - b);
    // (the strongest stays, however weak)
    const keep = on.filter((i, k) => k < most && (k === 0 || groups[i]![v]! >= least));
    if (keep.length === on.length) continue;
    changed++;
    let left = 0;
    for (const i of keep) left += groups[i]![v]!;
    for (const i of on) groups[i]![v] = keep.includes(i) ? (groups[i]![v]! * sum) / left : 0;
  }
  return changed;
}

/** What a stroke does to a skin, besides where it goes. */
export interface SkinStroke {
  weight: number;
  blend: WeightBlend;
  /** Needed for SMOOTH. */
  neighbours?: VertexNeighbours;
  /** The groups that share a sum of 1 (those of bones); null: only the painted one changes. */
  share: readonly number[] | null;
  /** Of those, the ones that keep their weights. */
  locked?: ReadonlySet<number>;
}

/**
 * One stroke on one group of a skin: the groups after it (those it leaves as they were are the same arrays), and
 * how many vertices no other bone holds, which stay whole with this one.
 */
export function strokeSkin(
  groups: readonly Float32Array[],
  painted: number,
  coverage: ArrayLike<number>,
  o: SkinStroke,
): { groups: Float32Array[]; alone: number } {
  const out = [...groups];
  out[painted] = strokeWeights(groups[painted]!, coverage, o.weight, o.blend, o.neighbours);
  if (!o.share?.includes(painted)) return { groups: out, alone: 0 };
  for (const i of o.share) {
    const g = groups[i]!;
    if (i !== painted && g.some((w, v) => w > 0 && coverage[v]! > 0)) out[i] = g.slice();
  }
  const fixed = new Set(o.share.flatMap((i, k) => (i !== painted && o.locked?.has(i) ? [k] : [])));
  const alone = shareRest(
    o.share.map((i) => out[i]!),
    o.share.indexOf(painted),
    coverage,
    fixed,
  );
  return { groups: out, alone };
}

/** The same name on the other side of a body: `Arm.L` → `Arm.R`, `LeftHand` → `RightHand`; itself when it has no side. */
export function otherSide(name: string): string {
  const flip = (s: string): string => {
    const o = s.toLowerCase() === 'l' ? 'r' : s.toLowerCase() === 'r' ? 'l' : null;
    if (o) return s === s.toUpperCase() ? o.toUpperCase() : o;
    const word = s.toLowerCase() === 'left' ? 'right' : 'left';
    if (s === s.toUpperCase()) return word.toUpperCase();
    return s[0] === s[0]!.toUpperCase() ? word[0]!.toUpperCase() + word.slice(1) : word;
  };
  // a letter set off by a dot, dash, underscore or space, at the end (before a number) or the beginning
  let m = /^(.*[._\- ])([lr])(\.\d+|_\d+)?$/i.exec(name);
  if (m) return m[1]! + flip(m[2]!) + (m[3] ?? '');
  m = /^([lr])([._\- ].*)$/i.exec(name);
  if (m) return flip(m[1]!) + m[2]!;
  m = /^(left|right)(.*)$/i.exec(name) ?? /^(.*)(left|right)$/i.exec(name);
  if (m) return /^(left|right)$/i.test(m[1]!) ? flip(m[1]!) + m[2]! : m[1]! + flip(m[2]!);
  m = /^(.*)(Left|Right|_left_|_right_)(.*)$/.exec(name);
  if (m) return m[1]! + (m[2]![0] === '_' ? `_${flip(m[2]!.slice(1, -1))}_` : flip(m[2]!)) + m[3]!;
  return name;
}

/** The side a name tells of: 'L', 'R', or null. */
export function boneSide(name: string): 'L' | 'R' | null {
  if (otherSide(name) === name) return null;
  const m =
    /[._\- ]([lr])(?:\.\d+|_\d+)?$/i.exec(name) ??
    /^([lr])[._\- ]/i.exec(name) ??
    /^(left|right)/i.exec(name) ??
    /(left|right)$/i.exec(name) ??
    /(Left|Right|_left_|_right_)/.exec(name);
  return m ? (/^_?l/i.test(m[1]!) ? 'L' : 'R') : null;
}

/**
 * For every vertex the vertices that lie where its mirror image at x = 0 is, and their shares (3 each, −1:
 * none): the one there, or the three nearest within `reach`.
 */
export function mirroredVertices(
  positions: ArrayLike<number>,
  reach: number,
): { vertex: Int32Array; share: Float32Array } {
  const n = positions.length / 3;
  const cell = Math.max(reach, 1e-9);
  const grid = new Map<string, number[]>();
  const key = (x: number, y: number, z: number) => `${x},${y},${z}`;
  for (let v = 0; v < n; v++) {
    const k = key(
      Math.floor(positions[v * 3]! / cell),
      Math.floor(positions[v * 3 + 1]! / cell),
      Math.floor(positions[v * 3 + 2]! / cell),
    );
    const l = grid.get(k);
    if (l) l.push(v);
    else grid.set(k, [v]);
  }
  const vertex = new Int32Array(n * 3).fill(-1);
  const share = new Float32Array(n * 3);
  for (let v = 0; v < n; v++) {
    const p = [-positions[v * 3]!, positions[v * 3 + 1]!, positions[v * 3 + 2]!] as const;
    const c = p.map((x) => Math.floor(x / cell));
    const near: { v: number; d: number }[] = [];
    for (let i = -1; i <= 1; i++)
      for (let j = -1; j <= 1; j++)
        for (let k = -1; k <= 1; k++)
          for (const w of grid.get(key(c[0]! + i, c[1]! + j, c[2]! + k)) ?? []) {
            const d = Math.sqrt(
              (positions[w * 3]! - p[0]) ** 2 +
                (positions[w * 3 + 1]! - p[1]) ** 2 +
                (positions[w * 3 + 2]! - p[2]) ** 2,
            );
            if (d <= reach) near.push({ v: w, d });
          }
    near.sort((a, b) => a.d - b.d || a.v - b.v);
    if (!near.length) continue;
    const some = near[0]!.d < reach * 0.02 ? near.slice(0, 1) : near.slice(0, 3);
    const total = some.reduce((s, x) => s + 1 / (x.d + reach * 1e-3), 0);
    some.forEach((x, i) => {
      vertex[v * 3 + i] = x.v;
      share[v * 3 + i] = 1 / (x.d + reach * 1e-3) / total;
    });
  }
  return { vertex, share };
}

/** The colours of weights from 0 to 1: blue, cyan, green, yellow, red (linear light). */
const RAMP: readonly Vec3[] = [
  [0.004, 0.01, 0.16],
  [0.0, 0.25, 0.6],
  [0.02, 0.5, 0.08],
  [0.9, 0.6, 0.0],
  [0.75, 0.01, 0.005],
];

/** The colour of one weight, linear RGB. */
export function weightColour(w: number): Vec3 {
  const t = Math.min(1, Math.max(0, w)) * (RAMP.length - 1);
  const i = Math.min(RAMP.length - 2, Math.floor(t));
  const [a, b] = [RAMP[i]!, RAMP[i + 1]!];
  const f = t - i;
  return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f];
}

/**
 * The colours of a weight map, one RGBA (linear) per vertex as `MeshData.colors` holds them: for the viewport
 * and for pictures. Vertices that no group of `all` holds are grey: they do not follow any bone.
 */
export function weightColours(weights: ArrayLike<number>, all?: readonly ArrayLike<number>[]): number[] {
  const out = new Array<number>(weights.length * 4);
  for (let v = 0; v < weights.length; v++) {
    const loose = !!all && !all.some((g) => g[v]! > 0);
    const c = loose ? [0.18, 0.18, 0.18] : weightColour(weights[v]!);
    out[v * 4] = c[0]!;
    out[v * 4 + 1] = c[1]!;
    out[v * 4 + 2] = c[2]!;
    out[v * 4 + 3] = 1;
  }
  return out;
}

/** Every bone a colour of its own, mixed by the weights of each vertex: the whole skin at a glance. */
export function skinColours(groups: readonly ArrayLike<number>[]): number[] {
  const n = groups[0]?.length ?? 0;
  const own = groups.map((_, i) => {
    // (the golden ratio keeps neighbours in the list far apart on the colour wheel)
    const h = (i * 0.618033988749895) % 1;
    const at = (k: number) => Math.min(1, Math.max(0, Math.abs(((h * 6 + k) % 6) - 3) - 1));
    return [at(0), at(4), at(2)].map((c) => 0.04 + 0.7 * c * c) as Vec3;
  });
  const out = new Array<number>(n * 4);
  for (let v = 0; v < n; v++) {
    let sum = 0;
    const c = [0, 0, 0];
    groups.forEach((g, i) => {
      const w = g[v]!;
      if (!(w > 0)) return;
      sum += w;
      for (let k = 0; k < 3; k++) c[k]! += own[i]![k]! * w;
    });
    for (let k = 0; k < 3; k++) out[v * 4 + k] = sum > 0 ? c[k]! / sum : 0.18;
    out[v * 4 + 3] = 1;
  }
  return out;
}
