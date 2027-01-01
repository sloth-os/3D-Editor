import { z } from 'zod';
import type { Vec3 } from '../../math/types';
import { cross3, dot3, normalize3 } from '../../math/vec3';
import {
  add,
  addIcoSphere,
  addLathe,
  addTube,
  clampNum,
  mix,
  scale,
  smoothstep,
  sub,
} from '../../generate/builder';
import { GradientNoise } from '../../generate/noise';
import { Rng } from '../../generate/random';
import { Shape, offset } from '../shape';
import type { LeafSpecies } from '../../paint/leaves';
import { addCard, addLeafWall } from './leafage';
import { addFoliage, type Detail } from './plants';
import { count, detail, flag, metres, prop, seed, share, twigs, type SetPropDef } from './define';

/*
 * What lies on the ground of the sets: stones cut like chiselled blocks, logs and stumps, mushrooms,
 * twigs, fallen leaves, pebbles, lily pads.
 */

const TAU = Math.PI * 2;

export interface RockOptions {
  /** Length, width and height (m). */
  size: readonly [number, number, number];
  /** How many flat cuts, 0 (a river stone) to 1 (split rock). */
  cuts: number;
  /** Share of the top that moss covers, 0..1. */
  moss: number;
  /** Share of the top that snow covers, 0..1. */
  snow?: number;
  detail: Detail;
  seed: number;
}

/** Slots of a rock: rock, moss, snow. It sits a little into the ground. */
export function buildRock(o: RockOptions): Shape {
  const b = new Shape();
  addRock(b, [0, 0, 0], o);
  return b;
}

/** A rock whose foot is at `at`, its lower quarter below the ground. */
export function addRock(b: Shape, at: Readonly<Vec3>, o: RockOptions): void {
  const rng = new Rng(o.seed, 0x726f);
  const noise = new GradientNoise(rng.int(0, 1 << 20));
  const [L, W, H] = o.size;
  const cuts: { n: Vec3; d: number }[] = [];
  const n = Math.round(4 + o.cuts * 9);
  for (let i = 0; i < n; i++) {
    const u = rng.unitVector();
    cuts.push({ n: normalize3([u[0], u[1], u[2] * 0.7 + 0.12]), d: rng.range(0.66, 0.92) - 0.12 * o.cuts });
  }
  const start = b.vertexCount;
  const f0 = b.faceCount;
  b.tint(1);
  addIcoSphere(b, [0, 0, 0], [1, 1, 1], o.detail === 0 ? 3 : o.detail === 1 ? 2 : 1, {
    mat: 0,
    smooth: false,
    displace: (d) => 1 + 0.24 * noise.noise3(d[0] * 1.3 + 3, d[1] * 1.3, d[2] * 1.3),
  });
  const P = b.positions;
  for (let v = start; v < b.vertexCount; v++) {
    let p: Vec3 = [P[v * 3], P[v * 3 + 1], P[v * 3 + 2]];
    // points beyond a cut fall onto its plane: flat facets with crisp edges
    for (const c of cuts) {
      const over = dot3(p, c.n) - c.d;
      if (over > 0) p = sub(p, scale(c.n, over));
    }
    P[v * 3] = at[0] + (p[0] * L) / 2;
    P[v * 3 + 1] = at[1] + (p[1] * W) / 2;
    P[v * 3 + 2] = at[2] + (p[2] + 0.5) * (H / 1.42);
  }
  b.paint(start, (p, i) => {
    const t = (p[2] - at[2]) / H;
    const s = (0.6 + 0.4 * smoothstep(-0.05, 0.75, t)) * (0.94 + 0.12 * new Rng(i, o.seed).next());
    return [s, s * 0.995, s * (1.03 - 0.05 * t)];
  });
  if (o.moss > 0 || (o.snow ?? 0) > 0)
    for (let f = f0; f < b.faceCount; f++) {
      const vs = b.faces[f];
      const c = faceNormalOf(b, vs);
      const m = b.position(vs[0]);
      const spot = 0.5 + 0.5 * noise.noise3((m[0] / L) * 3, (m[1] / W) * 3, 5.5);
      if ((o.snow ?? 0) > 0 && c[2] > 0.45 && spot < (o.snow ?? 0) + 0.15) b.faceMats[f] = 2;
      else if (c[2] > 0.3 && spot < o.moss) b.faceMats[f] = 1;
    }
}

function faceNormalOf(b: Shape, vs: readonly number[]): Vec3 {
  const p = b.position(vs[0]);
  return normalize3(cross3(sub(b.position(vs[1]), p), sub(b.position(vs[2]), p)));
}

/** Slots of a group of rocks: rock, moss, snow. One big, one medium, some small, as they fall. */
export function buildRockGroup(o: {
  size: number;
  moss: number;
  snow?: number;
  cuts: number;
  detail: Detail;
  seed: number;
}): Shape {
  const rng = new Rng(o.seed, 0x7267);
  const b = new Shape();
  const S = o.size;
  const turn = rng.range(0, TAU);
  const put = (d: number, a: number, s: number, k: number, detail: Detail): void => {
    addRock(b, [Math.cos(a) * d, Math.sin(a) * d, 0], {
      size: [s * rng.range(0.85, 1.15), s * rng.range(0.65, 0.9), s * rng.range(0.55, 0.85)],
      cuts: o.cuts,
      moss: o.moss,
      snow: o.snow,
      detail,
      seed: o.seed * 17 + k,
    });
  };
  put(0, 0, S * 0.72, 1, o.detail);
  put(S * 0.46, turn, S * 0.4, 2, (o.detail === 0 ? 1 : 2) as Detail);
  const n = o.detail === 2 ? 1 : 4;
  for (let i = 0; i < n; i++)
    put(S * rng.range(0.42, 0.62), turn + 1.4 + i * 1.1, S * rng.range(0.1, 0.2), 3 + i, 2);
  return b;
}

/** Slot of pebbles: rock. Flat stones strewn over a disc. */
export function buildPebbles(o: { radius: number; count: number; size: number; seed: number }): Shape {
  const rng = new Rng(o.seed, 0x7065);
  const b = new Shape();
  for (let i = 0; i < o.count; i++) {
    const a = rng.range(0, TAU);
    const r = o.radius * Math.sqrt(rng.next());
    const s = o.size * Math.pow(rng.range(0.35, 1), 1.6);
    const start = b.vertexCount;
    b.tint(rng.range(0.66, 1));
    addLathe(
      b,
      [
        [s * 0.5, -s * 0.12],
        [s * 0.46, s * 0.14],
        [s * 0.2, s * 0.26],
        [0, s * 0.27],
      ],
      6,
      { mat: 0, smooth: false },
    );
    b.place(start, [Math.cos(a) * r, Math.sin(a) * r, 0], rng.range(0, TAU), [1, rng.range(0.6, 0.9), 1]);
  }
  b.tint(1);
  return b;
}

/** Slots of a fallen log: bark, cut, moss, cap (mushrooms). It lies along X. */
export function buildLog(o: {
  length: number;
  radius: number;
  moss: number;
  mushrooms: boolean;
  detail: Detail;
  seed: number;
}): Shape {
  const rng = new Rng(o.seed, 0x6c6f);
  const b = new Shape();
  const sides = o.detail === 0 ? 10 : 6;
  const n = o.detail === 0 ? 7 : 3;
  const path: Vec3[] = [];
  const bend = rng.spread(0.12) * o.length;
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    path.push([
      (t - 0.5) * o.length,
      bend * Math.sin(Math.PI * t),
      o.radius * (0.82 + 0.06 * Math.sin(t * 9)),
    ]);
  }
  const start = b.vertexCount;
  const f0 = b.faceCount;
  addTube(b, path, (i) => o.radius * (1.05 - 0.22 * (i / n)) * (i % 2 ? 1.04 : 0.97), sides, {
    mat: 0,
    capMat: 1,
    smooth: true,
  });
  b.paint(start, (_, v) => ((v - start) % 2 ? 1 : 0.7));
  b.ground(start, 0.5, 0, o.radius * 1.5);
  const noise = new GradientNoise(rng.int(0, 9999));
  for (let f = f0; f < b.faceCount; f++) {
    if (b.faceMats[f] !== 0) continue;
    const c = b.position(b.faces[f][0]);
    if (c[2] > o.radius * 1.25 && 0.5 + 0.5 * noise.noise3(c[0] * 1.6, c[1] * 3, 1) < o.moss)
      b.faceMats[f] = 2;
  }
  // broken branches
  for (let i = 0; i < (o.detail === 2 ? 1 : 3); i++) {
    const t = rng.range(0.15, 0.85);
    const x = (t - 0.5) * o.length;
    const a = rng.range(0.3, Math.PI - 0.3);
    const l = o.radius * rng.range(1.1, 2.6);
    const y = bend * Math.sin(Math.PI * t);
    const st = b.vertexCount;
    addTube(
      b,
      [
        [x, y, o.radius * 0.85],
        [x + l * 0.25, y + Math.cos(a) * (o.radius + l), o.radius * 0.85 + Math.sin(a) * (o.radius + l)],
      ],
      (q) => o.radius * (0.24 - q * 0.08),
      5,
      { mat: 0, capMat: 1, smooth: true },
    );
    b.paint(st, () => 0.8);
  }
  if (o.mushrooms)
    for (let i = 0; i < 5; i++) {
      const x = o.length * rng.range(-0.35, 0.35);
      const r = o.radius * rng.range(0.24, 0.44);
      const st = b.vertexCount;
      b.tint(rng.range(0.85, 1));
      // shelf fungi: half discs on the flank
      addLathe(
        b,
        [
          [0, 0],
          [r, r * 0.12],
          [r * 0.8, r * 0.34],
          [0, r * 0.46],
        ],
        8,
        { mat: 3, smooth: true },
      );
      offset(b, st, [x, -o.radius * 0.9, o.radius * rng.range(0.9, 1.4)]);
      b.tint(1);
    }
  return b;
}

/** Slots of a stump: bark, cut, moss. */
export function buildStump(o: {
  radius: number;
  height: number;
  moss: number;
  detail: Detail;
  seed: number;
}): Shape {
  const rng = new Rng(o.seed, 0x7374);
  const b = new Shape();
  const sides = o.detail === 0 ? 14 : 8;
  const lobes = rng.int(4, 6);
  const phase = rng.range(0, TAU);
  const rings: number[][] = [];
  const prof: [number, number][] = [
    [2.1, -0.06],
    [1.45, 0.16],
    [1.12, 0.42],
    [1, 0.96],
    [0.93, 1],
  ];
  const start = b.vertexCount;
  for (const [r, z] of prof)
    rings.push(
      Array.from({ length: sides }, (_, k) => {
        const a = (TAU * k) / sides;
        const root = 1 + 0.32 * Math.max(0, Math.cos(a * lobes + phase)) * Math.max(0, r - 1);
        const wob = 1 + 0.06 * Math.sin(a * 3 + phase);
        const q = r * o.radius * root * wob;
        return b.vert([
          Math.cos(a) * q,
          Math.sin(a) * q,
          z * o.height + (z > 0.9 ? 0.05 * o.height * Math.sin(a + phase) : 0),
        ]);
      }),
    );
  for (let i = 0; i + 1 < rings.length; i++)
    for (let k = 0; k < sides; k++) {
      const j = (k + 1) % sides;
      b.face(
        [rings[i][k], rings[i][j], rings[i + 1][j], rings[i + 1][k]],
        i < 2 && rng.chance(o.moss) ? 2 : 0,
        true,
      );
    }
  b.paint(start, (p, v) => ((v - start) % 2 ? 1 : 0.74) * (0.6 + 0.4 * smoothstep(0, o.height * 0.5, p[2])));
  // the cut with its rings
  let outer = rings[rings.length - 1];
  for (const [k, r] of [0.78, 0.5, 0.22].entries()) {
    b.tint(k % 2 ? 0.98 : 0.8);
    const inner = outer.map((v) => {
      const p = b.position(v);
      const c = Math.hypot(p[0], p[1]) || 1;
      return b.vert([(p[0] / c) * o.radius * r, (p[1] / c) * o.radius * r, p[2] + 0.002]);
    });
    for (let q = 0; q < sides; q++)
      b.face([outer[q], outer[(q + 1) % sides], inner[(q + 1) % sides], inner[q]], 1, false);
    outer = inner;
  }
  b.face(outer, 1, false);
  b.tint(1);
  return b;
}

/** Slots of mushrooms: stem, cap, dot. A small family. */
export function buildMushrooms(o: { size: number; count: number; detail: Detail; seed: number }): Shape {
  const rng = new Rng(o.seed, 0x6d75);
  const b = new Shape();
  for (let i = 0; i < o.count; i++) {
    const a = i * 2.4 + rng.spread(0.4);
    const r = i === 0 ? 0 : o.size * rng.range(0.5, 1.1);
    const h = o.size * (i === 0 ? 1 : rng.range(0.4, 0.8));
    const c = h * rng.range(0.42, 0.56);
    const start = b.vertexCount;
    const lean = h * rng.spread(0.12);
    b.tint(0.92);
    addTube(
      b,
      [
        [0, 0, -0.01],
        [lean * 0.4, 0, h * 0.5],
        [lean, 0, h * 0.86],
      ],
      (q) => c * (0.32 - q * 0.05),
      o.detail === 0 ? 7 : 5,
      { mat: 0, smooth: true },
    );
    const st = b.vertexCount;
    b.tint(1);
    addLathe(
      b,
      [
        [c * 0.24, -c * 0.06],
        [c * 0.98, -c * 0.1],
        [c, c * 0.02],
        [c * 0.8, c * 0.36],
        [c * 0.42, c * 0.6],
        [0, c * 0.68],
      ],
      o.detail === 0 ? 10 : 7,
      { mat: 1, smooth: true },
    );
    b.paint(st, (p) => 0.62 + 0.38 * smoothstep(-c * 0.1, c * 0.45, p[2]));
    offset(b, st, [lean, 0, h * 0.82]);
    if (o.detail === 0)
      for (let k = 0; k < 6; k++) {
        const q = k * 2.4;
        const d = k === 0 ? 0 : k < 3 ? 0.42 : 0.72;
        const z = 0.68 - 0.5 * d * d;
        const u: Vec3 = [Math.cos(q) * c * d + lean, Math.sin(q) * c * d, h * 0.82 + c * z];
        addIcoSphere(b, u, [c * 0.1, c * 0.1, c * 0.05], 1, { mat: 2, smooth: true });
      }
    b.place(start, [Math.cos(a) * r, Math.sin(a) * r, 0], rng.range(0, TAU));
  }
  return b;
}

/** Slot of fallen leaves: leaf (and leaf_b on every third). They lie flat on a disc. */
export function buildLitter(o: { radius: number; count: number; size: number; seed: number }): Shape {
  const rng = new Rng(o.seed, 0x6c69);
  const b = new Shape();
  for (let i = 0; i < o.count; i++) {
    const a = rng.range(0, TAU);
    const r = o.radius * Math.sqrt(rng.next());
    const s = o.size * rng.range(0.7, 1.3);
    const h = rng.range(0, TAU);
    const c: Vec3 = [Math.cos(a) * r, Math.sin(a) * r, 0.012 + 0.012 * rng.next()];
    const f: Vec3 = [Math.cos(h) * s, Math.sin(h) * s, 0];
    const g: Vec3 = [-Math.sin(h) * s * 0.42, Math.cos(h) * s * 0.42, 0];
    const lift = s * rng.range(0.05, 0.4);
    const t = rng.range(0.7, 1);
    b.tint(t, t * rng.range(0.9, 1), t * 0.9);
    const m = i % 3 === 0 ? 1 : 0;
    const v0 = b.vert(sub(c, scale(f, 0.5)));
    const v2 = b.vert(add(add(c, scale(f, 0.5)), [0, 0, lift * 0.4]));
    const v1 = b.vert(add(add(c, g), [0, 0, lift]));
    const v3 = b.vert(add(sub(c, g), [0, 0, lift * 0.6]));
    b.face([v0, v3, v2], m, false);
    b.face([v0, v2, v1], m, false);
  }
  b.tint(1);
  return b;
}

/** Slot of twigs: bark. Dry sticks lying about. */
export function buildTwigs(o: { radius: number; count: number; seed: number }): Shape {
  const rng = new Rng(o.seed, 0x7477);
  const b = new Shape();
  for (let i = 0; i < o.count; i++) {
    const a = rng.range(0, TAU);
    const r = o.radius * Math.sqrt(rng.next());
    const h = rng.range(0, TAU);
    const l = rng.range(0.25, 0.75);
    const w = rng.range(0.007, 0.018);
    const c: Vec3 = [Math.cos(a) * r, Math.sin(a) * r, w + 0.006];
    const e: Vec3 = [Math.cos(h) * l, Math.sin(h) * l, 0.02];
    const start = b.vertexCount;
    addTube(
      b,
      [sub(c, scale(e, 0.5)), add(c, [e[1] * 0.08, -e[0] * 0.08, 0.02]), add(c, scale(e, 0.5))],
      (q) => w * (1 - q * 0.3),
      4,
      { mat: 0, smooth: true },
    );
    b.paint(start, () => rng.range(0.7, 1));
  }
  return b;
}

/** Slots of reeds: grass, cane (the brown heads). They stand in shallow water or on its bank. */
export function buildReeds(o: {
  radius: number;
  height: number;
  count: number;
  detail: Detail;
  seed: number;
  twigs?: LeafSpecies;
}): Shape {
  const rng = new Rng(o.seed, 0x7265);
  const b = new Shape();
  if (o.twigs) {
    for (let i = 0; i < o.count; i++) {
      const [a, r, q] = [rng.range(0, TAU), o.radius * Math.sqrt(rng.next()), rng.range(0, Math.PI)];
      const length = o.height * rng.range(0.75, 1.2) + 0.1;
      const s = rng.range(0.78, 1);
      addCard(b, {
        ...{ cell: i % 2 ? 1 : 0, foot: [Math.cos(a) * r, Math.sin(a) * r, -0.1] },
        ...{ dir: normalize3([rng.spread(0.14), rng.spread(0.14), 1]), side: [Math.cos(q), Math.sin(q), 0] },
        ...{ length, width: length * 0.5, droop: 0.02, cuts: 1, normal: normalize3([rng.spread(0.5), rng.spread(0.5), 1]) }, // prettier-ignore
        ...{ root: [0.5 * s, 0.56 * s, 0.54 * s], tip: [s, s, s * 0.95], mat: 0, mirrored: rng.chance(0.5) },
      });
    }
    return b;
  }
  for (let i = 0; i < o.count; i++) {
    const a = rng.range(0, TAU);
    const r = o.radius * Math.sqrt(rng.next());
    const x = Math.cos(a) * r;
    const y = Math.sin(a) * r;
    const h = o.height * rng.range(0.6, 1.1);
    const la = a + rng.spread(1);
    const out = h * rng.range(0.05, 0.34);
    const w = 0.014 + o.height * 0.006;
    const s = rng.range(0.8, 1);
    const side: Vec3 = [-Math.sin(la) * w, Math.cos(la) * w, 0];
    b.tint(0.42 * s, 0.5 * s, 0.44 * s);
    const v0 = b.vert([x - side[0], y - side[1], -0.25]);
    const v1 = b.vert([x + side[0], y + side[1], -0.25]);
    b.tint(0.8 * s);
    const m: Vec3 = [x + Math.cos(la) * out * 0.35, y + Math.sin(la) * out * 0.35, h * 0.62];
    const v2 = b.vert(add(m, scale(side, 0.85)));
    const v3 = b.vert(sub(m, scale(side, 0.85)));
    b.tint(s, s, s * 0.8);
    const t: Vec3 = [x + Math.cos(la) * out, y + Math.sin(la) * out, h];
    b.face([v0, v1, v2, v3], 0, false);
    b.face([v3, v2, b.vert(t)], 0, false);
    if (i % 4 === 0) {
      const top: Vec3 = [x + Math.cos(la) * out * 0.4, y + Math.sin(la) * out * 0.4, h * 1.02];
      const start = b.vertexCount;
      b.tint(0.7);
      addTube(b, [[x, y, -0.2], mix([x, y, 0], top, 0.6), top], w * 0.35, 3, { mat: 0, smooth: true });
      b.tint(1);
      addTube(
        b,
        [add(top, [0, 0, -0.02]), add(top, [0, 0, 0.02]), add(top, [0, 0, 0.18]), add(top, [0, 0, 0.21])],
        (q) => (q === 0 || q === 3 ? w * 0.7 : w * 1.5),
        o.detail === 0 ? 6 : 4,
        { mat: 1, smooth: true },
      );
      void start;
    }
  }
  b.tint(1);
  return b;
}

/** Slot of a mossy hummock or a heap of snow: `mat` 0. A soft low mound. */
export function buildMound(o: { size: number; height: number; detail: Detail; seed: number }): Shape {
  const rng = new Rng(o.seed, 0x6d6f);
  const b = new Shape();
  const noise = new GradientNoise(rng.int(0, 9999));
  const start = b.vertexCount;
  addIcoSphere(
    b,
    [0, 0, 0],
    [o.size / 2, (o.size / 2) * rng.range(0.7, 0.95), o.height],
    o.detail === 0 ? 3 : 2,
    {
      mat: 0,
      smooth: true,
      displace: (d) => 1 + 0.2 * noise.noise3(d[0] * 1.6, d[1] * 1.6, d[2] * 1.6),
    },
  );
  b.paint(start, (p) => 0.68 + 0.32 * clampNum(p[2] / o.height, 0, 1));
  return b;
}

/** Ivy of twigs with pictures: stems that fork up the wall, leaves thick in the middle and in tongues at the edge. */
function addCreeper(
  b: Shape,
  o: { width: number; height: number; detail: Detail; twigs: LeafSpecies },
  rng: Rng,
): Shape {
  const noise = new GradientNoise(rng.int(0, 1 << 20));
  const [w, h] = [o.width, o.height];
  /** How deep the leaves lie at a place of the wall (0 … 1 across and up), 0: none. */
  const on = (u: number, v: number): number => {
    const x = Math.abs(2 * u - 1);
    const reach = 1 - 0.5 * x ** 1.6 + 0.42 * noise.noise3(u * w * 1.3, 3.1, 0.5) + 0.2 * noise.noise3(u * w * 4, 7.7, 0.5); // prettier-ignore
    const side = 1.04 - x + 0.16 * noise.noise3(v * h * 1.6, 1.7, 9.5);
    const hole = noise.noise3(u * w * 1.9, v * h * 1.9, 4.5) + 0.62;
    const d = Math.min((reach - v) * 2.2, side * 3, hole * 2.4);
    return d <= 0 ? 0 : 0.35 + 0.65 * smoothstep(0, 0.8, d);
  };
  const stems = Math.max(2, Math.round(w * 1.8));
  for (let i = 0; i < stems; i++) {
    const u0 = (i + 0.5 + rng.spread(0.3)) / stems;
    const top = rng.range(0.55, 0.92) * (1 - 0.45 * Math.abs(2 * u0 - 1) ** 1.6);
    const path = Array.from({ length: 7 }, (_, k): Vec3 => {
      const t = k / 6;
      return [(u0 - 0.5) * w + (noise.noise3(i * 3.7, t * h * 0.9, 2.5) * 0.26 + rng.spread(0.02)) * Math.sqrt(t * h), -0.015, t * top * h]; // prettier-ignore
    });
    addTube(b, path, (q) => 0.016 * (1 - q * 0.13), o.detail === 0 ? 5 : 3, { mat: 0, smooth: true, caps: false }); // prettier-ignore
  }
  addLeafWall(b, {
    ...{ species: o.twigs, at: [-w / 2, 0, 0], u: [w, 0, 0], v: [0, 0, h], out: [0, -1, 0], layers: 2.3 },
    ...{ depth: 0.13, size: 0.72, up: -0.7, detail: o.detail, mat: 1, rng, on },
  });
  const P = b.positions;
  for (let i = 0; i < P.length; i += 3) {
    if (P[i + 1] > 0) P[i + 1] = 0;
    if (P[i + 2] < 0) P[i + 2] = 0;
  }
  return b;
}

/** Slots of ivy or a creeper that hangs on a wall: bark, leaf. It grows on the XZ plane, facing −Y. */
export function buildCreeper(o: {
  width: number;
  height: number;
  detail: Detail;
  seed: number;
  twigs?: LeafSpecies;
}): Shape {
  const rng = new Rng(o.seed, 0x6976);
  const b = new Shape();
  if (o.twigs) return addCreeper(b, { ...o, twigs: o.twigs }, rng);
  const n = Math.max(2, Math.round(o.width * 1.6));
  const lobes = [];
  for (let i = 0; i < n; i++) {
    const x = (i / Math.max(1, n - 1) - 0.5) * o.width * 0.8 + rng.spread(0.1);
    const h = o.height * rng.range(0.5, 1) * (1 - 0.5 * Math.abs((2 * i) / Math.max(1, n - 1) - 1));
    lobes.push({ c: [x, 0, h * 0.5] as Vec3, r: [(o.width / n) * 0.9, 0.12, h * 0.52] as Vec3 });
  }
  addFoliage(b, lobes, {
    rng: rng.fork(1),
    mat: 1,
    strokes: Math.round(o.width * o.height * (o.detail === 0 ? 70 : 24)),
    size: o.detail === 0 ? 0.17 : 0.3,
    levels: 2,
    hang: 0.9,
    core: 0.72,
  });
  return b;
}

const size3 = (def: [number, number, number], text: string) =>
  z
    .tuple([z.number().min(0.02).max(60), z.number().min(0.02).max(60), z.number().min(0.02).max(60)])
    .default(def)
    .describe(text);

/** What lies on the ground, for the catalogue. */
export const GROUND_PROPS: readonly SetPropDef[] = [
  prop({
    id: 'rock',
    name: 'Rock',
    category: 'GROUND',
    description: 'Boulder with chiselled facets, moss or snow on its top; it sits a little in the ground',
    params: {
      size: size3([1.6, 1.2, 1], 'Length, width and height (m)'),
      cuts: share(0.6, 'How many flat cuts: 0 a river stone, 1 split rock'),
      moss: share(0, 'Share of its top that moss covers'),
      snow: share(0, 'Share of its top that snow covers'),
      detail: detail(),
      seed: seed(),
    },
    slots: ['rock', 'moss', 'snow'],
    build: (p) => buildRock(p as RockOptions),
  }),
  prop({
    id: 'rock_group',
    name: 'Rocks',
    category: 'GROUND',
    description: 'One big, one medium and some small rocks as they fall',
    params: {
      size: metres(0.2, 30, 1.8, 'Width of the group'),
      cuts: share(0.6, 'How many flat cuts: 0 river stones, 1 split rock'),
      moss: share(0, 'Share of their tops that moss covers'),
      snow: share(0, 'Share of their tops that snow covers'),
      detail: detail(),
      seed: seed(),
    },
    slots: ['rock', 'moss', 'snow'],
    build: buildRockGroup,
  }),
  prop({
    id: 'pebbles',
    name: 'Pebbles',
    category: 'GROUND',
    description: 'Flat stones strewn over a disc',
    params: {
      radius: metres(0.05, 4, 0.7, 'Radius of the disc'),
      count: count(1, 200, 14, 'Number of stones'),
      size: metres(0.01, 1, 0.14, 'Size of the largest'),
      seed: seed(),
    },
    slots: ['stone'],
    build: buildPebbles,
  }),
  prop({
    id: 'log',
    name: 'Fallen Log',
    category: 'GROUND',
    description: 'Trunk on the ground along X, with broken branches, moss and shelf mushrooms',
    params: {
      length: metres(0.4, 15, 2.8, 'Length'),
      radius: metres(0.04, 1.2, 0.24, 'Radius'),
      moss: share(0.4, 'Share of its top that moss covers'),
      mushrooms: flag(false, 'Shelf mushrooms on its side'),
      detail: detail(),
      seed: seed(),
    },
    slots: ['bark', 'cut', 'moss', 'plaster_b'],
    build: buildLog,
  }),
  prop({
    id: 'stump',
    name: 'Tree Stump',
    category: 'GROUND',
    description: 'Sawn stump on its roots, with year rings',
    params: {
      radius: metres(0.05, 2, 0.3, 'Radius'),
      height: metres(0.05, 2, 0.42, 'Height'),
      moss: share(0.3, 'Share of its foot that moss covers'),
      detail: detail(),
      seed: seed(),
    },
    slots: ['bark', 'cut', 'moss'],
    build: buildStump,
  }),
  prop({
    id: 'mushrooms',
    name: 'Mushrooms',
    category: 'GROUND',
    description: 'Small family of mushrooms with dotted caps',
    params: {
      size: metres(0.03, 3, 0.2, 'Height of the tallest'),
      count: count(1, 12, 5, 'Number of mushrooms'),
      detail: detail(),
      seed: seed(),
    },
    slots: ['cloth_b', 'mushroom', 'cloth_b'],
    build: buildMushrooms,
  }),
  prop({
    id: 'litter',
    name: 'Fallen Leaves',
    category: 'GROUND',
    description: 'Leaves lying on a disc of ground',
    params: {
      radius: metres(0.05, 4, 0.7, 'Radius of the disc'),
      count: count(1, 300, 24, 'Number of leaves'),
      size: metres(0.01, 0.6, 0.12, 'Length of a leaf'),
      seed: seed(),
    },
    slots: ['litter', 'litter_b'],
    build: buildLitter,
  }),
  prop({
    id: 'twigs',
    name: 'Twigs',
    category: 'GROUND',
    description: 'Dry sticks lying about on a disc of ground',
    params: {
      radius: metres(0.05, 4, 0.6, 'Radius of the disc'),
      count: count(1, 60, 6, 'Number of sticks'),
      seed: seed(),
    },
    slots: ['bark'],
    build: buildTwigs,
  }),
  prop({
    id: 'reeds',
    sway: 0.28,
    name: 'Reeds',
    category: 'GROUND',
    description: 'Reeds with brown heads, for the edge of water',
    params: {
      radius: metres(0.05, 4, 0.4, 'Radius of the patch'),
      height: metres(0.2, 4, 1.3, 'Height'),
      count: count(3, 120, 24, 'Number of blades'),
      detail: detail(),
      seed: seed(),
      twigs: twigs(),
    },
    slots: ['grass', 'cane'],
    build: buildReeds,
  }),
  prop({
    id: 'mound',
    name: 'Mound',
    category: 'GROUND',
    description: 'Soft low hummock: moss, earth or a heap of snow, by the colour of its slot',
    params: {
      size: metres(0.1, 30, 1.6, 'Width'),
      height: metres(0.02, 10, 0.35, 'Height'),
      detail: detail(),
      seed: seed(),
    },
    slots: ['moss'],
    build: buildMound,
  }),
  prop({
    id: 'creeper',
    name: 'Creeper',
    category: 'PLANTS',
    description: 'Ivy on a wall: it grows on the plane y = 0 and faces −Y',
    params: {
      width: metres(0.2, 12, 1.2, 'Width'),
      height: metres(0.2, 12, 1.8, 'Height'),
      detail: detail(),
      seed: seed(),
      twigs: twigs(),
    },
    slots: ['bark', 'leaf_b'],
    build: buildCreeper,
  }),
];
