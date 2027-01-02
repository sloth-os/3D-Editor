import type { Vec3 } from '../math/types';
import { cross3, normalize3 } from '../math/vec3';
import { chance, ease, type HairHold, type HairSurface } from './hair-lock';
import { DENSE, LOOSE, STRAND_COLUMNS, WISPS } from './strand-pictures';

/*
 * Ribbons with pictures of strands: long tapered cards that lie on a lock, a plait or a skin and bear some
 * fifteen to thirty hairs each. The thing under them stays as the dark layer one sees between the hairs. Every
 * ribbon has a rank (chance): the renderer draws the first share of them for a head that is small in the
 * picture (render/strand-cover.ts), so they are kept in that order.
 */

/** One place along a ribbon: the middle of its width, which way it is wide (unit), how it is lit, how bright. */
export interface RibbonRow {
  p: Vec3;
  wide: Vec3;
  /** Half its width (m). */
  half: number;
  normal: Vec3;
  shade: number;
  hold?: HairHold;
  root?: Vec3;
  /** Its colour, over the material's (linear; white if left out). */
  tint?: Vec3;
  /** What it is part of, for who lays it down. */
  tag?: object;
}

interface Ribbon {
  rank: number;
  rows: RibbonRow[];
  column: number;
  /** Turned over: the same picture looks like another. */
  flip: boolean;
  /** Where along the picture it begins and ends (1 the roots, 0 the tips). */
  from: number;
  to: number;
  /** How far its normals lean to both sides at its edges. */
  round: number;
}

/** How much brighter the ribbons are than their colour says: the picture of the strands is darker than white. */
const AGAINST_PICTURE = 1.7;

export class Ribbons {
  private readonly list: Ribbon[] = [];
  private serial = 0;
  constructor(readonly seed: number) {}

  /** 0 … 1 */
  get u(): number {
    return chance(this.seed ^ 0x3c6e, this.serial++);
  }
  /** −1 … 1 */
  get j(): number {
    return 2 * this.u - 1;
  }

  add(
    rows: RibbonRow[],
    o: { column: number; from?: number; to?: number; round?: number; rank?: number } = { column: 0 },
  ): void {
    if (rows.length < 2) return;
    this.list.push({
      rank: o.rank ?? this.u,
      rows,
      column: o.column,
      flip: this.u < 0.5,
      from: o.from ?? 1,
      to: o.to ?? 0,
      round: o.round ?? 0.3,
    });
  }

  get count(): number {
    return this.list.length;
  }

  /** Lays them down at the end of a surface, in the order of their rank. */
  into(
    h: HairSurface & { roots?: (Vec3 | null)[]; tags?: (object | null)[] },
    slot: number,
    /** Keeps the edges of a ribbon out of the skin, all but its root. */
    clear: (p: Vec3) => Vec3 = (p) => p,
  ): void {
    const s = h.surface;
    h.normals ??= [];
    while (h.normals.length < s.positions.length) h.normals.push(0);
    for (const r of [...this.list].sort((a, b) => a.rank - b.rank)) {
      const first = s.positions.length / 3;
      const u0 = r.column / STRAND_COLUMNS;
      const n = r.rows.length - 1;
      r.rows.forEach((k, i) => {
        for (const e of [-1, 1]) {
          const lean = normalize3([0, 1, 2].map((d) => k.normal[d] + e * r.round * k.wide[d]) as Vec3);
          const edge = [0, 1, 2].map((d) => k.p[d] + e * k.half * k.wide[d]) as Vec3;
          s.positions.push(...(i ? clear(edge) : edge));
          h.normals!.push(...lean);
          const c = Math.max(0, k.shade * AGAINST_PICTURE);
          h.colors.push(...(k.tint ? k.tint.map((x) => x * c) : [c, c, c]), 1);
          const u = u0 + (e > 0 !== r.flip ? 1 : 0) / STRAND_COLUMNS;
          h.along?.push(u, r.from + ((r.to - r.from) * i) / n);
          h.holds.push(k.hold ?? null);
          if (h.roots) h.roots.push(k.root ?? (h.tags ? null : k.p));
          h.tags?.push(k.tag ?? null);
        }
      });
      for (let i = 0; i < n; i++) {
        const a = first + 2 * i;
        s.faces.push([a, a + 1, a + 3, a + 2]);
        s.materials.push(slot);
      }
    }
  }
}

/** A place along a strand of a lock: a slice of a round or flat body. */
export interface TubeRow {
  /** Along the lock, 0 the root … 1 the tip. */
  t: number;
  p: Vec3;
  /** Across it along the head, and away from the head (units). */
  side: Vec3;
  up: Vec3;
  /** Half its width, and how high it is over `p`. */
  half: number;
  high: number;
  hold: HairHold;
  root?: Vec3;
}

export interface TubeDress {
  /** Ribbons on it, and how much of its round they lie on (1: all round, 0.5: the side away from the head). */
  count: number;
  round: number;
  /** Half the width of a ribbon (m). */
  half: number;
  /** How far tips go past the end of the body, and how far they part (shares of its length, of its width). */
  over: number;
  part: number;
  /** Hairs that leave it: how many ribbons (a share is a chance), and how far they go (m). */
  stray: number;
  away: number;
  shade: number;
  /** Dark at the roots (0 … 1). */
  roots: number;
  /** The most rows a ribbon has (12). */
  rows?: number;
  /** Keeps a place out of the skin and the clothes. */
  clear?: (p: Vec3, gap: number) => Vec3;
  /** The least room it keeps to them (m). */
  gap: number;
}

const mix3 = (a: Readonly<Vec3>, b: Readonly<Vec3>, u: number): Vec3 => [
  a[0] + (b[0] - a[0]) * u,
  a[1] + (b[1] - a[1]) * u,
  a[2] + (b[2] - a[2]) * u,
];

/** The place at `u` between `b` and `c` on a smooth way through all four. */
const bend = (a: Vec3, b: Vec3, c: Vec3, e: Vec3, u: number): Vec3 =>
  [0, 1, 2].map(
    (d) =>
      b[d] +
      0.5 *
        u *
        (c[d] - a[d] + u * (2 * a[d] - 5 * b[d] + 4 * c[d] - e[d] + u * (3 * (b[d] - c[d]) + e[d] - a[d]))),
  ) as Vec3;

/** Lays ribbons along the strand of a lock that `tube` describes. */
export function dressTube(out: Ribbons, tube: readonly TubeRow[], o: TubeDress): void {
  const last = tube.length - 1;
  const [a, b] = [tube[Math.max(0, last - 1)], tube[last]];
  let long = 0;
  for (let i = 1; i <= last; i++)
    long += Math.hypot(...([0, 1, 2].map((d) => tube[i].p[d] - tube[i - 1].p[d]) as Vec3));
  const most = Math.max(...tube.map((r) => r.half));
  const thick = Math.max(...tube.map((r) => r.high));
  const way = normalize3([0, 1, 2].map((d) => b.p[d] - a.p[d]) as Vec3);
  /** The body of the strand at `t`, which may lie a little past its end. */
  const at = (t: number): TubeRow => {
    const g = Math.min(last, Math.max(0, t * last));
    const i = Math.min(last - 1, Math.floor(g));
    const u = g - i;
    const [p, q] = [tube[i], tube[i + 1]];
    const past = Math.max(0, t - 1) * long;
    return {
      t,
      p: bend(tube[Math.max(0, i - 1)].p, p.p, q.p, tube[Math.min(last, i + 2)].p, u).map(
        (x, d) => x + way[d] * past,
      ) as Vec3,
      side: normalize3(mix3(p.side, q.side, u)),
      up: normalize3(mix3(p.up, q.up, u)),
      half: p.half + (q.half - p.half) * u,
      high: p.high + (q.high - p.high) * u,
      hold: u < 0.5 ? p.hold : q.hold,
      root: u < 0.5 ? p.root : q.root,
    };
  };
  const strays = Math.floor(o.stray) + (out.u < o.stray % 1 ? 1 : 0);
  for (let i = 0; i < o.count + strays; i++) {
    const loose = i >= o.count;
    // evenly round it, the last ones over the first
    const layer = loose ? 2 : i % 3 === 2 ? 1 : 0;
    const place = ((i * 0.618 + 0.13 * out.j) % 1) * 2 - 1;
    const turn = Math.PI / 2 + place * Math.PI * o.round + (loose ? 0.4 * out.j : 0);
    const drift = 0.35 * out.j;
    const begin = (loose ? 0.1 + 0.45 * out.u : layer ? 0.22 * out.u : 0.03 * out.u) + 0.02;
    const end = 1 + o.over * (loose ? 0.7 * out.u + 0.3 : out.j * 0.8);
    const column = loose
      ? out.u < 0.6
        ? WISPS
        : LOOSE[Math.floor(out.u * 2)]
      : layer && out.u < 0.4
        ? LOOSE[Math.floor(out.u * 2)]
        : DENSE[Math.floor(out.u * 4)];
    const tone = o.shade * (0.86 + 0.26 * out.u) * (layer ? 1.04 : 0.95);
    const off = (0.05 + 0.16 * layer + 0.05 * out.u) * thick;
    const lift = loose ? o.away * (0.15 + 0.85 * out.u ** 2) : 0;
    const drawn = loose ? 1.6 * o.away * out.j : 0;
    const n = Math.max(3, Math.min(o.rows ?? 12, Math.round(last * (end - begin))));
    const rows: RibbonRow[] = [];
    for (let r = 0; r <= n; r++) {
      const s = r / n;
      const t = begin + (end - begin) * s;
      const k = at(t);
      const f = turn + drift * s;
      const [c, z] = [Math.cos(f), Math.sin(f)];
      // towards the tip the body draws to a point, its hairs do not
      const keep = ease(0.55, 1, t);
      const half = Math.max(k.half, most * (0.34 + 0.34 * o.part) * keep);
      const x = c * (half + 0.6 * off) * (1 + o.part * keep) + drawn * s * s;
      const y = z * (z > 0 ? k.high : 0.7 * k.high) + Math.max(0.25, z) * off + lift * s ** 1.6;
      let p = [0, 1, 2].map((d) => k.p[d] + k.side[d] * x + k.up[d] * y) as Vec3;
      if (o.clear) p = o.clear(p, o.gap + 0.5 * off);
      const wide = normalize3(
        [0, 1, 2].map(
          (d) => -k.side[d] * Math.max(0.25, Math.abs(z)) * (z < 0 ? -1 : 1) + k.up[d] * c * 0.8,
        ) as Vec3,
      );
      const normal = normalize3(
        [0, 1, 2].map((d) => k.up[d] * (0.75 + 0.5 * Math.max(0, z)) + k.side[d] * c * 0.7) as Vec3,
      );
      rows.push({
        p,
        wide,
        half: o.half * (loose ? 0.9 : 1) * (0.7 + 0.3 * ease(0, 0.25, s)) * (1 - 0.3 * ease(0.6, 1, s)),
        normal,
        shade:
          tone *
          (1 - o.roots * (1 - ease(0, 0.3, t))) *
          (0.94 + 0.16 * ease(0.4, 1, t)) *
          (0.8 + 0.2 * Math.max(0, z)),
        hold: k.hold,
        root: k.root,
      });
    }
    out.add(rows, { column });
  }
}

/** The frame of a ribbon that lies on a surface: across its way and the surface's normal. */
export const across = (way: Readonly<Vec3>, normal: Readonly<Vec3>): Vec3 =>
  normalize3(cross3(way as Vec3, normal as Vec3));

/** A short ribbon that grows out of a skin or a soft body. */
export interface Tuft {
  /** Where it begins, the normal there, and the way it lies (they need not be square to each other). */
  p: Vec3;
  n: Vec3;
  way: Vec3;
  /** Its length, half its width, and how high its tip stands over the skin (m). */
  long: number;
  half: number;
  rise: number;
  /** How far it winds round its line (m), and how often. */
  curl?: { r: number; turns: number };
  column: number;
  shade: number;
  /** Dark at the root (0 … 1). */
  roots: number;
  rows?: number;
  rank?: number;
  hold?: HairHold;
  root?: Vec3;
  tint?: Vec3;
  tag?: object;
  /** Brings a place back to the skin it lies on: a place without its height. */
  onto?: (p: Vec3) => { p: Vec3; n: Vec3 };
}

export function addTuft(out: Ribbons, k: Tuft): void {
  const n = k.rows ?? 4;
  const d3 = [0, 1, 2] as const;
  const rows: RibbonRow[] = [];
  let up = k.n;
  let foot = k.p;
  let way = k.way;
  const turn = k.curl ? 2 * Math.PI * out.u : 0;
  for (let i = 0; i <= n; i++) {
    const s = i / n;
    if (i) {
      foot = d3.map((d) => foot[d] + (way[d] * k.long) / n) as Vec3;
      if (k.onto) ({ p: foot, n: up } = k.onto(foot));
    }
    const c = way[0] * up[0] + way[1] * up[1] + way[2] * up[2];
    const flat = normalize3(d3.map((d) => way[d] - up[d] * c) as Vec3);
    const wide = normalize3(cross3(flat, up));
    // out of the skin at once, then over it
    const high = k.rise * Math.sin(0.5 * Math.PI * s) - (i ? 0 : 0.12 * k.rise + 0.06 * k.half);
    const w = k.curl ? turn + 2 * Math.PI * k.curl.turns * s : 0;
    const r = k.curl ? k.curl.r * ease(0, 0.4, s) : 0;
    rows.push({
      p: d3.map((d) => foot[d] + up[d] * (high + r * (1 + Math.sin(w))) + wide[d] * r * Math.cos(w)) as Vec3,
      wide,
      half: k.half * (1 - 0.35 * ease(0.5, 1, s)),
      normal: normalize3(d3.map((d) => up[d] + 0.25 * flat[d] * s) as Vec3),
      shade: k.shade * (1 - k.roots * (1 - ease(0, 0.6, s))),
      hold: k.hold,
      root: k.root,
      tint: k.tint,
      tag: k.tag,
    });
    if (k.onto) way = flat;
  }
  out.add(rows, { column: k.column, rank: k.rank });
}
