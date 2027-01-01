import type { Vec3 } from '../../math/types';
import { cross3, normalize3 } from '../../math/vec3';
import { add, clampNum, mix, scale, smoothstep, sub } from '../../generate/builder';
import { GradientNoise } from '../../generate/noise';
import { Rng } from '../../generate/random';
import { BOUGH, LEAF_CELLS, LEAF_KINDS, type LeafSpecies } from '../../paint/leaves';
import type { Shape } from '../shape';

/*
 * Leaves as cards with pictures of twigs (paint/leaves.ts): near the camera every twig is a card on its bough, in the
 * middle distance a card is a whole bough with leaves of the same size, far away a few large boughs do. The cards
 * of a crown carry the normals of the crown, so that it is lit as one round thing and not as a heap of planes.
 */

export type Detail = 0 | 1 | 2;

/** A lobe of a crown: an ellipsoid with half axes `r`. */
export interface Lobe {
  c: Vec3;
  r: Vec3;
}

/** Most cards of a crown by its detail: near 20,000 triangles, in the middle distance 3,000, far 300. */
export const CROWN_CARDS: readonly [number, number, number] = [5000, 1300, 130];

/** How deep a point lies in a lobe: below 1 inside. */
export function depthIn(l: Lobe, p: Readonly<Vec3>): number {
  return Math.hypot((p[0] - l.c[0]) / l.r[0], (p[1] - l.c[1]) / l.r[1], (p[2] - l.c[2]) / l.r[2]);
}

const TAU = Math.PI * 2;
const TWIG = 0;
const WHOLE = 2;
/** Share of a cut-out's width and height that stays clear round it. */
const MARGIN = 0.012;

interface Card {
  /** Which cut-out of the picture. */
  cell: 0 | 1 | 2;
  /** Foot of the twig, and which way it grows. */
  foot: Vec3;
  dir: Vec3;
  /** Across the card. */
  side: Vec3;
  length: number;
  width: number;
  /** How far the tip hangs, as a share of the length. */
  droop: number;
  /** Pieces along it. */
  cuts: number;
  normal: Vec3;
  root: Vec3;
  tip: Vec3;
  mat: number;
  mirrored: boolean;
}

/** One card, bent along its length. */
export function addCard(b: Shape, c: Card): void {
  b.cards = true;
  const [u0, u1] = LEAF_CELLS[c.cell];
  const gap = (u1 - u0) * MARGIN;
  const [a, z] = c.mirrored ? [u1 - gap, u0 + gap] : [u0 + gap, u1 - gap];
  const half = scale(c.side, c.width / 2);
  const rows: number[][] = [];
  for (let k = 0; k <= c.cuts; k++) {
    const t = k / c.cuts;
    const p = add(c.foot, scale(c.dir, c.length * t));
    p[2] -= c.length * c.droop * t * t;
    b.tint(...mix(c.root, c.tip, t));
    // (a card that hangs over looks up a little more at its tip)
    b.lean(normalize3(add(c.normal, [0, 0, c.droop * t * 0.6])));
    rows.push([b.vert(sub(p, half)), b.vert(add(p, half))]);
  }
  for (let k = 0; k < c.cuts; k++) {
    const v0 = (k / c.cuts) * (1 - MARGIN);
    const v1 = ((k + 1) / c.cuts) * (1 - MARGIN);
    const [q, r] = [rows[k], rows[k + 1]];
    b.face([q[0], q[1], r[1], r[0]], c.mat, true, [a, v0, z, v0, z, v1, a, v1]);
  }
  b.lean(null);
}

/** The densest part of the bough in the picture: its lowest u and v, and how far it reaches from there. */
const DENSE = [0.66, 0.5, 0.18] as const;

/** The inside of a crown: a ball in the shade that shows the densest part of a bough. */
function addCore(b: Shape, l: Lobe, size: number, mat: number, shade: number): void {
  b.cards = true;
  const ring = (z: number, r: number) =>
    Array.from({ length: 6 }, (_, k) => {
      const a = (TAU * (k + (z > 0 ? 0.5 : 0))) / 6;
      const d: Vec3 = [Math.cos(a) * r, Math.sin(a) * r, z];
      b.tint(shade * (1 + 0.25 * z));
      b.lean(normalize3(d));
      return b.vert([0, 1, 2].map((i) => l.c[i] + d[i] * l.r[i] * size) as Vec3);
    });
  b.tint(shade * 0.7);
  b.lean([0, 0, -1]);
  const low = b.vert([l.c[0], l.c[1], l.c[2] - l.r[2] * size]);
  const [q, r] = [ring(-0.45, 0.9), ring(0.45, 0.9)];
  b.tint(shade * 1.3);
  b.lean([0, 0, 1]);
  const high = b.vert([l.c[0], l.c[1], l.c[2] + l.r[2] * size]);
  const [u, v, w] = DENSE;
  const face = (f: number[], uv: number[]) => b.face(f, mat, true, uv.map((t, i) => (i % 2 ? v : u) + t * w)); // prettier-ignore
  for (let k = 0; k < 6; k++) {
    const j = (k + 1) % 6;
    face([low, q[j], q[k]], [0.5, 0, 1, 1, 0, 1]);
    face([q[k], q[j], r[k]], [0, 0, 1, 0, 0.5, 1]);
    face([q[j], r[j], r[k]], [0.5, 0, 1, 1, 0, 1]);
    face([r[k], r[j], high], [0, 0, 1, 0, 0.5, 1]);
  }
  b.lean(null);
}

/** A box of leaves in the shade, behind those of a clipped hedge. */
export function addDarkBox(b: Shape, lo: Vec3, hi: Vec3, mat: number): void {
  b.cards = true;
  const mid = scale(add(lo, hi), 0.5);
  for (const [axis, sign] of [
    [0, -1],
    [0, 1],
    [1, -1],
    [1, 1],
    [2, 1],
  ] as const) {
    // prettier-ignore
    const [p, q] = [(axis + 1) % 3, (axis + 2) % 3];
    const [m, n] = [p, q].map((k) => Math.max(1, Math.round((hi[k] - lo[k]) / 0.55)));
    const grid = Array.from({ length: (m + 1) * (n + 1) }, (_, i) => {
      const at: Vec3 = [0, 0, 0];
      at[axis] = sign > 0 ? hi[axis] : lo[axis];
      at[p] = lo[p] + ((hi[p] - lo[p]) * (i % (m + 1))) / m;
      at[q] = lo[q] + ((hi[q] - lo[q]) * Math.floor(i / (m + 1))) / n;
      b.tint(0.34 + 0.2 * smoothstep(lo[2], hi[2], at[2]));
      b.lean(normalize3(sub(at, mid)));
      return b.vert(at);
    });
    for (let y = 0; y < n; y++)
      for (let x = 0; x < m; x++) {
        const k = y * (m + 1) + x;
        const f = [grid[k], grid[k + 1], grid[k + m + 2], grid[k + m + 1]];
        // (every other one turned round, so that the leaves do not stand in rows)
        const uv = (x + y) % 2 ? [1, 1, 0, 1, 0, 0, 1, 0] : [0, 0, 1, 0, 1, 1, 0, 1];
        const at = uv.map((t, i) => (i % 2 ? DENSE[1] : DENSE[0]) + t * DENSE[2]);
        const back = [6, 7, 4, 5, 2, 3, 0, 1].map((i) => at[i]);
        b.face(sign > 0 ? f : f.slice().reverse(), mat, false, sign > 0 ? at : back);
      }
  }
  b.lean(null);
}

/** Snow on a twig: the same twig once more, white and a little above it. */
function addSnow(b: Shape, c: Card, mat: number, depth: number): void {
  const side = Math.abs(c.side[2]) > 0.6 ? c.side : normalize3([c.side[0], c.side[1], c.side[2] * 0.4]);
  addCard(b, {
    ...{ ...c, mat, side, foot: add(c.foot, [0, 0, depth]), normal: normalize3(add(scale(c.normal, 0.4), [0, 0, 1])) }, // prettier-ignore
    ...{ root: [0.9, 0.94, 1], tip: [1, 1, 1], length: c.length * 0.97 },
  });
}

/** How much the twigs of a kind hang. */
const HANG: Partial<Record<LeafSpecies, number>> = { BIRCH: 1, WILLOW: 1.7, OLIVE: 0.05, MAPLE: 0.3, IVY: 0.9, BLOSSOM: 0.05 }; // prettier-ignore

export interface CrownOptions {
  species: LeafSpecies;
  rng: Rng;
  detail: Detail;
  /** Slot of the leaves. */
  mat: number;
  /** Slot of snow that lies on them. */
  snow?: number;
  /** How full, 0 … 1. */
  full: number;
  /** Size of the leaves against the kind's own (small shrubs: below 1). */
  size?: number;
  /** Most twigs (or boughs) it has (default: CROWN_CARDS). */
  most?: number;
}

/** A crown of lobes, its twigs on the skin and some within. */
export function addLeafCrown(b: Shape, lobes: readonly Lobe[], o: CrownOptions): void {
  const { rng, detail } = o;
  const kind = LEAF_KINDS[o.species];
  const noise = new GradientNoise(rng.int(0, 1 << 20));
  const near = detail === 0;
  let size = kind.twig * (o.size ?? 1) * (near ? 1 : detail === 1 ? 0.72 * BOUGH : 1.15 * BOUGH);
  const [top, foot] = [Math.max(...lobes.map((l) => l.c[2] + l.r[2])), Math.min(...lobes.map((l) => l.c[2] - l.r[2]))]; // prettier-ignore
  const mid = lobes.reduce<Vec3>((s, l) => add(s, scale(l.c, 1 / lobes.length)), [0, 0, 0]);
  const skin = lobes.map((l) => (4 * Math.PI * (l.r[0] * l.r[1] + l.r[0] * l.r[2] + l.r[1] * l.r[2])) / 3);
  const all = skin.reduce((a, v) => a + v, 0);
  // no card larger than the lobe it grows on
  const least = Math.min(...lobes.map((l) => Math.min(...l.r)));
  size = Math.min(size, Math.max(0.12, least * (near ? 0.9 : 1.5)));
  const layers = (near ? 2 : 2.4) * (0.35 + 0.65 * o.full) * Math.min(1, o.full * 3);
  const most = o.most ?? CROWN_CARDS[detail];
  let twigs = near;
  const needed = () => (all * 0.7 * layers) / (size * size * (twigs ? 0.5 * 0.4 : 0.55));
  let count = needed();
  if (near && count > 1.6 * most) {
    // (a great tree: small boughs, with leaves of half to full size, as many as it may have)
    twigs = false;
    size *= BOUGH;
    size *= clampNum(Math.sqrt(needed() / most), 0.55, 1);
    count = needed();
  }
  const wide = twigs ? 0.5 : 1;
  if (count > most) {
    // a crown too large for its twigs has somewhat larger ones, then fewer
    size *= Math.min(1.5, Math.sqrt(count / most));
    count = most;
  }
  const hang = HANG[o.species] ?? 0.4;
  /** Light from above, less inside the other lobes. */
  const lit = (p: Readonly<Vec3>, own: number): number => {
    let s = 0.66 + 0.34 * smoothstep(foot, top, p[2]);
    lobes.forEach((l, i) => {
      if (i !== own) s *= 0.7 + 0.3 * smoothstep(0.7, 1.1, depthIn(l, p));
    });
    return s;
  };
  if (!near && o.full > 0.5) for (const l of lobes) addCore(b, l, detail === 1 ? 0.7 : 0.8, o.mat, 0.66);
  const each = near ? 3 : 1;
  lobes.forEach((l, i) => {
    const n = Math.max(1, Math.round((count * skin[i]) / all / each));
    for (let k = 0; k < n; k++) {
      const z = clampNum(1 - (2 * (k + 0.5)) / n + rng.spread(0.6 / Math.sqrt(n)), -1, 1);
      const a = k * 2.39996 + rng.spread(0.5);
      const w = Math.sqrt(Math.max(0, 1 - z * z));
      const d: Vec3 = [w * Math.cos(a), w * Math.sin(a), z];
      const swell = noise.noise3(d[0] * 1.9 + i * 7.1, d[1] * 1.9, d[2] * 1.9 + i);
      // gaps, through which one sees the boughs and the sky
      if (near && noise.noise3(d[0] * 3.1 + i * 3.7, d[1] * 3.1 + 9, d[2] * 3.1) < -0.34 - 0.2 * o.full)
        continue;
      const within = near && k % 4 === 3;
      const deep = within ? rng.range(0.5, 0.74) : rng.range(0.84, 1) + 0.24 * swell;
      const p = [0, 1, 2].map((q) => l.c[q] + d[q] * l.r[q] * deep) as Vec3;
      if (lobes.some((q, j) => j !== i && depthIn(q, p) < (within ? 0.5 : 0.78))) continue;
      const out = normalize3([d[0] / l.r[0], d[1] / l.r[1], d[2] / l.r[2]]);
      const away = normalize3(sub(p, mid));
      const turn = rng.range(0, TAU);
      for (let e = 0; e < (within ? 1 : each); e++) {
        // the twigs of one bough spread from it
        const q = turn + (TAU * e) / each;
        const t1 = normalize3(Math.abs(out[2]) > 0.9 ? cross3(out, [1, 0, 0]) : cross3(out, [0, 0, 1]));
        const t2 = cross3(out, t1);
        const fan = add(scale(t1, Math.cos(q)), scale(t2, Math.sin(q)));
        let dir = add(
          add(scale(out, near ? rng.range(0.25, 0.75) : rng.range(0.05, 0.5)), scale(fan, near ? 0.8 : 0.9)),
          scale(away, 0.25),
        );
        dir[2] -= hang * rng.range(0.6, 1.2) * (near ? 1 : 0.7);
        dir = normalize3(dir);
        // the card shows its face outwards, turned about its twig by chance
        let side = cross3(out, dir);
        side = Math.hypot(...side) < 0.05 ? t1 : normalize3(side);
        const roll = rng.spread(near ? 0.95 : 0.6);
        const over = cross3(dir, side);
        side = normalize3(add(scale(side, Math.cos(roll)), scale(over, Math.sin(roll))));
        const length = size * rng.range(0.82, 1.18);
        const normal = normalize3(
          add(add(scale(out, 0.85), scale(away, 0.4)), add(scale(dir, 0.22), rng.unitVector().map((v) => v * 0.14) as Vec3)), // prettier-ignore
        );
        const s = clampNum(lit(p, i) * (within ? 0.62 : 0.78 + 0.22 * smoothstep(0.84, 1.1, deep)) * rng.range(0.88, 1.06), 0.1, 1); // prettier-ignore
        const warm = rng.spread(0.05);
        const card: Card = {
          ...{
            cell: twigs ? (rng.chance(0.5) ? TWIG : 1) : WHOLE,
            foot: sub(p, scale(dir, length * 0.42)),
            dir,
            side,
          },
          ...{ length, width: length * wide, droop: 0.1 + 0.16 * hang * rng.next(), cuts: near ? 2 : 1 },
          ...{ normal, mat: o.mat, mirrored: rng.chance(0.5) },
          root: [s * 0.74, s * 0.78, s * 0.8],
          tip: [Math.min(1, s * (1.02 + warm)), s, s * (0.94 - warm)],
        };
        addCard(b, card);
        if (near && !twigs && !within) {
          // loose twigs break the outline of the bough
          const loose = add(add(dir, scale(out, 0.5)), scale(rng.unitVector() as Vec3, 0.7));
          const long = kind.twig * (o.size ?? 1) * rng.range(0.8, 1.1);
          addCard(b, {
            ...{
              ...card,
              cell: rng.chance(0.5) ? TWIG : 1,
              dir: normalize3(loose),
              length: long,
              width: long / 2,
            },
            ...{ foot: add(p, scale(dir, length * rng.range(0.1, 0.4))), cuts: 1, root: card.tip },
          });
        }
        if (o.snow !== undefined && out[2] > 0.1 && rng.chance(0.75))
          addSnow(b, card, o.snow, 0.02 + 0.05 * size);
      }
    }
  });
  b.tint(1);
}

/** The boughs of a fir or a pine: whorls that droop, with twigs that hang from them. */
export function addConiferBoughs(
  b: Shape,
  o: {
    species: LeafSpecies;
    height: number;
    /** Height of the lowest boughs and how far they reach (m). */
    from: number;
    radius: number;
    age: number;
    detail: Detail;
    snow: number;
    mat: number;
    snowMat: number;
    rng: Rng;
  },
): void {
  const { rng, mat } = o;
  // (a young tree has so few boughs that it always gets them all)
  const detail = o.detail === 1 && o.height < 3 ? 0 : o.detail;
  const crown = o.height - o.from;
  const kind = LEAF_KINDS[o.species];
  const spray = kind.twig * BOUGH;
  const near = detail === 0;
  const tiers = [clampNum(Math.round(crown / 0.36), 10, 28), clampNum(Math.round(crown / 0.55), 9, 17), 9][
    detail
  ];
  if (!near) {
    // what stands behind the boughs: a cone of needles in the shade
    b.cards = true;
    const r = o.radius * (detail === 1 ? 0.38 : 0.42);
    const ring = (t: number, k: number) => {
      const a = (TAU * k) / 6;
      b.tint(0.36 + 0.25 * t);
      b.lean(normalize3([Math.cos(a), Math.sin(a), 0.25]));
      return b.vert([
        Math.cos(a) * r * (1 - t),
        Math.sin(a) * r * (1 - t),
        o.from + crown * (0.03 + 0.92 * t),
      ]);
    };
    const rows = [0, 0.45, 0.95].map((t) => Array.from({ length: 6 }, (_, k) => ring(t, k)));
    const [u, v, w] = DENSE;
    for (const i of [0, 1])
      for (let k = 0; k < 6; k++) {
        const j = (k + 1) % 6;
        b.face([rows[i][k], rows[i][j], rows[i + 1][j], rows[i + 1][k]], mat, true, [u, v, u + w, v, u + w, v + w, u, v + w]); // prettier-ignore
      }
    b.lean(null);
  }
  let heading = rng.range(0, TAU);
  for (let i = 0; i < tiers; i++) {
    const t = (i + rng.range(0.2, 0.8)) / tiers;
    const z = o.from + crown * t * 0.97;
    const reach = Math.max(
      0.14 * o.radius,
      o.radius * Math.pow(1 - t, 0.82) * (1 + rng.spread(0.1 + 0.14 * o.age)),
    );
    const arms = Math.max(5, Math.round((near ? 9 : detail === 1 ? 9 : 7) * (1 - 0.35 * t)));
    heading += 1.9 + rng.spread(0.4);
    for (let k = 0; k < arms; k++) {
      if (near && rng.chance(0.22 * o.age)) continue;
      const a = heading + (TAU * (k + rng.spread(0.26))) / arms;
      const r = reach * rng.range(0.8, 1.14);
      const [c, s] = [Math.cos(a), Math.sin(a)];
      // high ones rise, low ones hang and turn up at their tips
      const rise = r * (-0.34 + 0.95 * t);
      const sag = r * 0.34 * (1 - t);
      const at = (q: number): Vec3 => [
        c * r * q,
        s * r * q,
        z + rise * q - sag * q + sag * q * q * (0.9 + 0.3 * o.age),
      ];
      const light = rng.range(0.86, 1.06) * (0.78 + 0.22 * smoothstep(0, 0.8, t));
      const shade = (q: number): Vec3 => {
        const v = clampNum(light * (0.5 + 0.5 * q), 0.08, 1);
        return [v, v, v * 0.97];
      };
      const turned = (dir: Vec3, roll: number): Vec3 => {
        const flat = normalize3(cross3(dir, [0, 0, 1]));
        const up = cross3(flat, dir);
        return normalize3(add(scale(flat, Math.cos(roll)), scale(up, Math.sin(roll))));
      };
      const face = (q: number, dir: Vec3): Vec3 =>
        normalize3([c * 0.8 + dir[0] * 0.25, s * 0.8 + dir[1] * 0.25, 0.42 + 0.2 * t + q * 0.1]);
      const snowy = o.snow > 0 && rng.chance(0.4 + 0.6 * o.snow);
      const bough = (q0: number, q1: number, roll: number, wide: number): void => {
        const [from, to] = [at(q0), at(q1)];
        const dir = normalize3(sub(to, from));
        const length = Math.hypot(...sub(to, from));
        const card: Card = {
          ...{
            cell: WHOLE,
            foot: from,
            dir,
            side: turned(dir, roll),
            length,
            width: length * wide,
            droop: 0.06,
          },
          ...{ cuts: near ? 2 : 1, normal: face(q1, dir), root: shade(q0), tip: shade(q1), mat },
          mirrored: rng.chance(0.5),
        };
        addCard(b, card);
        if (snowy) addSnow(b, { ...card, side: turned(dir, roll * 0.5) }, o.snowMat, 0.05);
      };
      if (!near) {
        bough(0.12, 1.06, rng.spread(0.5), 0.85);
        // its twigs hang like a curtain
        for (let e = 0; e < (detail === 1 ? 2 : 1); e++) {
          const q = detail === 1 ? 0.48 + 0.4 * e + rng.spread(0.08) : 0.74;
          const dir = normalize3([c * 0.5, s * 0.5, -0.8]);
          const length = Math.min(r * 0.56, detail === 1 ? 0.95 : 1.5);
          const side = normalize3([-s + c * rng.spread(0.5), c + s * rng.spread(0.5), 0]);
          addCard(b, {
            ...{ cell: WHOLE, foot: at(q - 0.1), dir, side, length, width: length * 1.3, droop: 0, cuts: 1 },
            ...{ normal: face(q, dir), mat, root: shade(0.35 + 0.3 * e), tip: shade(0.7 + 0.3 * e) },
            mirrored: rng.chance(0.5),
          });
        }
      } else {
        // sprays of their own size one behind the other along the bough
        const steps = Math.max(1, Math.round(r / (spray * 0.75)));
        for (let q = 0; q < steps; q++) {
          const q0 = steps === 1 ? 0.06 : (q / steps) * 0.92;
          bough(q0, Math.min(1.08, q0 + Math.max(0.5, 1.5 / steps)), rng.spread(0.55), 0.8);
        }
        const twigs = Math.round(clampNum(r / 0.15, 4, 15));
        for (let q = 0; q < twigs; q++) {
          const w = 0.16 + (0.84 * (q + rng.next())) / twigs;
          const l = kind.twig * rng.range(0.75, 1.15) * clampNum(r / 1.1, 0.5, 1);
          const sway = (q % 2 ? 1 : -1) * rng.range(0.25, 0.8);
          const dir = normalize3([c * 0.55 - s * sway, s * 0.55 + c * sway, -rng.range(0.35, 1)]);
          const yaw = rng.spread(0.8);
          const across: Vec3 = [
            -s * Math.cos(yaw) + c * Math.sin(yaw),
            c * Math.cos(yaw) + s * Math.sin(yaw),
            0,
          ];
          const d = across[0] * dir[0] + across[1] * dir[1];
          const card: Card = {
            ...{ cell: q % 2 ? 1 : 0, foot: at(w), dir, side: normalize3(sub(across, scale(dir, d))), length: l, width: l * 0.5 }, // prettier-ignore
            ...{ droop: 0.08, cuts: 1, normal: face(w, dir), root: shade(w * 0.7), tip: shade(w), mat },
            mirrored: rng.chance(0.5),
          };
          addCard(b, card);
          if (snowy && q % 3 === 0) addSnow(b, card, o.snowMat, 0.03);
        }
      }
    }
  }
  // the leader
  if (detail < 2) {
    const l = Math.min(crown * 0.16, kind.twig * 1.6);
    for (let k = 0; k < 2; k++)
      addCard(b, {
        ...{
          cell: k ? 1 : 0,
          foot: [0, 0, o.height - l * 0.95],
          dir: [0, 0, 1],
          side: k ? [0, 1, 0] : [1, 0, 0],
        },
        ...{ length: l, width: l * 0.5, droop: 0, cuts: 1, normal: [0, 0, 1], root: [0.8, 0.8, 0.8], tip: [1, 1, 0.97] }, // prettier-ignore
        ...{ mat, mirrored: k === 1 },
      });
  }
  b.tint(1);
}

/** Leaves over a flat side: a clipped hedge, ivy on a wall. `on` says where there are any (and how far out). */
export function addLeafWall(
  b: Shape,
  o: {
    species: LeafSpecies;
    /** A corner of the side and its two edges. */
    at: Vec3;
    u: Vec3;
    v: Vec3;
    /** Which way it looks. */
    out: Vec3;
    /** Leaves lie in so many layers. */
    layers: number;
    /** How far the twigs stand off. */
    depth: number;
    size?: number;
    /** Which way the twigs point in the side: −1 down, 1 up. */
    up: number;
    detail: Detail;
    mat: number;
    rng: Rng;
    on?: (u: number, v: number) => number;
  },
): void {
  const { rng } = o;
  const near = o.detail === 0;
  const size = LEAF_KINDS[o.species].twig * (o.size ?? 1) * (near ? 1 : BOUGH * 0.8);
  const [lu, lv] = [Math.hypot(...o.u), Math.hypot(...o.v)];
  const [eu, ev] = [scale(o.u, 1 / lu), scale(o.v, 1 / lv)];
  const n = Math.round((lu * lv * o.layers) / (size * size * (near ? 0.5 * 0.42 : 0.58)));
  for (let i = 0; i < n; i++) {
    const u = (i * 0.6180339887 + rng.spread(0.03) + 2) % 1;
    const v = (i + rng.next()) / n;
    const deep = o.on ? o.on(u, v) : 1;
    if (deep <= 0) continue;
    const a = rng.spread(1.25);
    const lift = rng.range(0.06, 0.4);
    const run = add(add(scale(ev, Math.cos(a) * o.up), scale(eu, Math.sin(a))), scale(o.out, lift));
    const dir = normalize3(run);
    const roll = rng.spread(0.45);
    const flat = normalize3(cross3(o.out, dir));
    const side = normalize3(add(scale(flat, Math.cos(roll)), scale(o.out, Math.sin(roll))));
    const length = size * rng.range(0.8, 1.2);
    const p = add(add(o.at, scale(o.u, u)), scale(o.v, v));
    const layer = i % 3;
    const foot = add(sub(p, scale(dir, length * 0.45)), scale(o.out, o.depth * deep * (0.25 + 0.3 * layer) * rng.range(0.7, 1.1))); // prettier-ignore
    const s = clampNum((0.72 + 0.28 * v) * (0.66 + 0.16 * layer) * rng.range(0.9, 1.08), 0.1, 1);
    addCard(b, {
      ...{ cell: near ? (i % 2 ? 1 : 0) : WHOLE, foot, dir, side, length, width: length * (near ? 0.5 : 1) },
      ...{ droop: 0.05, cuts: near ? 2 : 1, mat: o.mat, mirrored: rng.chance(0.5) },
      normal: normalize3(add(add(o.out, [0, 0, 0.3]), rng.unitVector().map((q) => q * 0.24) as Vec3)),
      root: [s * 0.8, s * 0.82, s * 0.84],
      tip: [s, s, s * 0.95],
    });
  }
  b.tint(1);
}

/** A long leaf along a line, folded along its rib: the frond of a fern or a palm. `width`: at its widest (m). */
export function addRibbon(
  b: Shape,
  path: readonly Vec3[],
  o: { cell: 0 | 1; width: number; fold: number; mat: number; root: Vec3; tip: Vec3; out: Vec3 },
): void {
  b.cards = true;
  const [u0, u1] = LEAF_CELLS[o.cell];
  const gap = (u1 - u0) * MARGIN;
  const us = [u0 + gap, (u0 + u1) / 2, u1 - gap];
  const n = path.length - 1;
  const flat = normalize3(cross3(o.out, [0, 0, 1]));
  const rows = path.map((p, i) => {
    const t = i / n;
    const dir = normalize3(sub(path[Math.min(n, i + 1)], path[Math.max(0, i - 1)]));
    const up = normalize3(cross3(flat, dir));
    b.tint(...mix(o.root, o.tip, t));
    return [-1, 0, 1].map((k) => {
      b.lean(normalize3(add(add(up, scale(flat, k * 0.45)), [0, 0, 0.35])));
      const over = add(scale(flat, (k * o.width) / 2), scale(up, -Math.abs(k) * o.fold * o.width * 0.5));
      return b.vert(add(p, over));
    });
  });
  for (let i = 0; i < n; i++)
    for (const k of [0, 1]) {
      const [v0, v1] = [(i / n) * (1 - MARGIN), ((i + 1) / n) * (1 - MARGIN)];
      const [q, r] = [rows[i], rows[i + 1]];
      b.face([q[k], q[k + 1], r[k + 1], r[k]], o.mat, true, [us[k], v0, us[k + 1], v0, us[k + 1], v1, us[k], v1]); // prettier-ignore
    }
  b.lean(null);
  b.tint(1);
}
