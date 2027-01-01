import type { Vec2, Vec3 } from '../../math/types';
import { cross3, normalize3 } from '../../math/vec3';
import {
  add,
  addBox,
  addIcoSphere,
  addTube,
  clampNum,
  mix,
  scale,
  smoothstep,
  sub,
} from '../../generate/builder';
import { GradientNoise } from '../../generate/noise';
import { Rng } from '../../generate/random';
import { choice, count, detail, metres, prop, seed, share, twigs, type SetPropDef } from './define';
import { Shape } from '../shape';
import type { LeafSpecies } from '../../paint/leaves';
import {
  addCard,
  addConiferBoughs,
  addDarkBox,
  addLeafCrown,
  addLeafWall,
  addRibbon,
  depthIn,
  type Detail,
  type Lobe,
} from './leafage';

/*
 * Plants of the sets. Trees and bushes are built as a painter blocks them in: a dark mass, then a skin
 * of leaf strokes that follows the mass (so light and shade model the crown) and breaks its outline.
 * Every plant comes in three levels of detail: 0 stands in front of the camera, 1 in the middle of the
 * set, 2 in its far rings.
 */

export type { Detail, Lobe };

const TAU = Math.PI * 2;

export interface FoliageOptions {
  rng: Rng;
  /** Slot of the leaves. */
  mat: number;
  /** Leaf strokes over all lobes (0: the masses alone). */
  strokes: number;
  /** Length of a stroke (m). */
  size: number;
  /** Detail of the masses (icosphere levels: 1 = 20 triangles, 2 = 80). */
  levels: number;
  /** Slot of the snow on top of the strokes, when it lies. */
  snow?: number;
  /** How much the strokes hang (0 stand off the crown, 1 hang down like shingles). */
  hang?: number;
  /** Size of the masses under the strokes (default 0.84); the smaller, the airier the crown. */
  core?: number;
  /** How far into the lobe strokes grow, as a share of its radius (default 0: a skin). */
  depth?: number;
  /** Twigs with pictures of this species in place of strokes. */
  twigs?: LeafSpecies;
  detail?: Detail;
  /** Twigs: how full the crown is (default 1), size of the leaves against their own, most cards. */
  full?: number;
  leaf?: number;
  most?: number;
}

/** A crown of lobes: masses shaded by depth, and leaf strokes over them. */
export function addFoliage(b: Shape, lobes: readonly Lobe[], o: FoliageOptions): void {
  if (o.twigs)
    return addLeafCrown(b, lobes, {
      ...{ species: o.twigs, rng: o.rng, detail: o.detail ?? 0, mat: o.mat, snow: o.snow },
      ...{ full: o.full ?? 1, size: o.leaf, most: o.most },
    });
  const { rng } = o;
  const noise = new GradientNoise(rng.int(0, 1 << 20));
  let zMin = Infinity;
  let zMax = -Infinity;
  const mid: Vec3 = [0, 0, 0];
  for (const l of lobes) {
    zMin = Math.min(zMin, l.c[2] - l.r[2]);
    zMax = Math.max(zMax, l.c[2] + l.r[2]);
    for (let k = 0; k < 3; k++) mid[k] += l.c[k] / lobes.length;
  }
  const span = Math.max(1e-3, zMax - zMin);
  /** Light a point of the crown gets: from above, less inside the other lobes. */
  const lit = (p: Readonly<Vec3>, own: number): number => {
    let s = 0.42 + 0.58 * smoothstep(0, 0.85, (p[2] - zMin) / span);
    lobes.forEach((l, i) => {
      if (i !== own) s *= 0.55 + 0.45 * smoothstep(0.7, 1.15, depthIn(l, p));
    });
    return s;
  };
  const bare = o.strokes <= 0;
  lobes.forEach((l, i) => {
    const start = b.vertexCount;
    b.tint(1);
    addIcoSphere(b, l.c, l.r, o.levels, {
      mat: o.mat,
      smooth: true,
      displace: (d) =>
        (bare ? 1 : (o.core ?? 0.84)) +
        0.2 * noise.noise3(d[0] * 1.7 + i * 7.1, d[1] * 1.7, d[2] * 1.7 + i) +
        (bare ? 0.1 * noise.noise3(d[0] * 4 + i, d[1] * 4, d[2] * 4) : 0),
    });
    b.paint(start, (p) => {
      const s = lit(p, i) * (bare ? 1 : 0.62);
      return [s * 0.92, s, s * (1.12 - 0.12 * s)];
    });
  });
  if (bare) return;
  const area = lobes.map((l) => l.r[0] * l.r[1] + l.r[0] * l.r[2] + l.r[1] * l.r[2]);
  const total = area.reduce((a, c) => a + c, 0);
  const hang = o.hang ?? 0.5;
  lobes.forEach((l, i) => {
    const n = Math.round((o.strokes * area[i]) / total);
    for (let k = 0; k < n; k++) {
      // evenly over the lobe: a spiral with jitter, so that no bald patches show
      const z = clampNum(1 - (2 * (k + 0.5)) / n + rng.spread(0.7 / Math.sqrt(n)), -1, 1);
      const a = k * 2.39996 + rng.spread(0.5);
      const w = Math.sqrt(Math.max(0, 1 - z * z));
      const d: Vec3 = [w * Math.cos(a), w * Math.sin(a), z];
      const out =
        0.95 +
        0.2 * noise.noise3(d[0] * 1.7 + i * 7.1, d[1] * 1.7, d[2] * 1.7 + i) +
        rng.spread(0.05) -
        (o.depth ?? 0) * rng.next();
      const p: Vec3 = [
        l.c[0] + d[0] * l.r[0] * out,
        l.c[1] + d[1] * l.r[1] * out,
        l.c[2] + d[2] * l.r[2] * out,
      ];
      if (lobes.some((q, j) => j !== i && depthIn(q, p) < 0.8)) continue;
      const n0 = normalize3([d[0] / l.r[0], d[1] / l.r[1], d[2] / l.r[2]]);
      // the stroke runs outwards from the crown's middle and hangs
      const away = normalize3(sub(p, mid));
      let run: Vec3 = [
        away[0] + rng.spread(0.7),
        away[1] + rng.spread(0.7),
        away[2] * 0.4 - hang + rng.spread(0.5),
      ];
      const lean = rng.range(0.05, 0.42);
      run = normalize3(sub(run, scale(n0, run[0] * n0[0] + run[1] * n0[1] + run[2] * n0[2] - lean)));
      const side = normalize3(cross3(n0, run));
      const len = o.size * rng.range(0.7, 1.35);
      const wide = len * rng.range(0.36, 0.52);
      const lift = scale(n0, len * 0.1);
      const s = clampNum(lit(p, i) * rng.range(0.78, 1.08) * (0.86 + 0.14 * d[2]), 0.12, 1);
      const warm = rng.range(-0.06, 0.06);
      const tip: Vec3 = [Math.min(1, s * (1.04 + warm)), Math.min(1, s * 1.02), s * (0.9 - warm)];
      const root: Vec3 = [s * 0.7, s * 0.76, s * 0.8];
      b.tint(...root);
      const v0 = b.vert(sub(p, scale(run, len * 0.45)));
      b.tint(...tip);
      const v1 = b.vert(add(add(p, scale(side, wide)), lift));
      const v3 = b.vert(add(sub(p, scale(side, wide)), lift));
      const v2 = b.vert(add(p, scale(run, len * 0.6)));
      const m = o.snow !== undefined && n0[2] > 0.35 && rng.chance(0.75) ? o.snow : o.mat;
      b.face([v0, v3, v2], m, false);
      b.face([v0, v2, v1], m, false);
    }
  });
  b.tint(1);
}

/** The same of twigs with pictures: they stand up the sides, over a dark core. */
function addTwigSkin(
  b: Shape,
  min: Readonly<Vec3>,
  max: Readonly<Vec3>,
  o: { mat: number; twigs: LeafSpecies; detail?: Detail },
  rng: Rng,
): void {
  const depth = Math.min(0.12, (max[1] - min[1]) * 0.2);
  const [lo, hi] = [add([...min], [depth, depth, 0]), sub([...max], [depth, depth, depth])];
  const [x, y, z] = [hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]];
  addDarkBox(b, lo, hi, o.mat);
  const side = (at: Vec3, u: Vec3, v: Vec3, out: Vec3) =>
    addLeafWall(b, {
      ...{ species: o.twigs, at, u, v, out, layers: 1.7, depth, size: 0.55, up: 1 },
      ...{ detail: o.detail ?? 0, mat: o.mat, rng },
    });
  side(lo, [x, 0, 0], [0, 0, z], [0, -1, 0]);
  side([hi[0], hi[1], lo[2]], [-x, 0, 0], [0, 0, z], [0, 1, 0]);
  side([lo[0], hi[1], lo[2]], [0, -y, 0], [0, 0, z], [-1, 0, 0]);
  side([hi[0], lo[1], lo[2]], [0, y, 0], [0, 0, z], [1, 0, 0]);
  side([lo[0], lo[1], hi[2]], [x, 0, 0], [0, y, 0], [0, 0, 1]);
}

/** A box covered with leaves: a clipped hedge, ivy on a wall, a planted trough. */
export function addLeafSkin(
  b: Shape,
  min: Readonly<Vec3>,
  max: Readonly<Vec3>,
  o: { mat: number; leaf: number; density: number; seed: number; twigs?: LeafSpecies; detail?: Detail },
): void {
  const rng = new Rng(o.seed, 0x6c73);
  if (o.twigs) return addTwigSkin(b, min, max, { ...o, twigs: o.twigs }, rng);
  const inset = o.leaf * 0.35;
  const foot = b.vertexCount;
  b.tint(0.5);
  addBox(b, [min[0] + inset, min[1] + inset, min[2]], [max[0] - inset, max[1] - inset, max[2] - inset], {
    mat: o.mat,
  });
  b.ground(foot, 0.7, min[2], max[2]);
  const size: Vec3 = [max[0] - min[0], max[1] - min[1], max[2] - min[2]];
  for (const [axis, sign] of [
    [0, -1],
    [0, 1],
    [1, -1],
    [1, 1],
    [2, 1],
  ] as const) {
    const [u, v] = axis === 0 ? [1, 2] : axis === 1 ? [0, 2] : [0, 1];
    const n = Math.round(size[u] * size[v] * o.density);
    for (let i = 0; i < n; i++) {
      const p: Vec3 = [0, 0, 0];
      p[u] = min[u] + size[u] * ((i * 0.6180339887 + rng.spread(0.03) + 2) % 1);
      p[v] = min[v] + size[v] * ((i + rng.next()) / n);
      p[axis] = (sign > 0 ? max[axis] : min[axis]) - sign * rng.range(0, inset);
      const up = smoothstep(min[2], max[2], p[2]);
      const s = (0.5 + 0.5 * up) * rng.range(0.74, 1);
      const a = rng.range(0, TAU);
      const l = o.leaf * rng.range(0.7, 1.25);
      const d: Vec3 = [0, 0, 0];
      const e: Vec3 = [0, 0, 0];
      d[u] = Math.cos(a) * l;
      d[v] = Math.sin(a) * l;
      e[u] = -Math.sin(a) * l * 0.45;
      e[v] = Math.cos(a) * l * 0.45;
      const out: Vec3 = [0, 0, 0];
      out[axis] = sign * l * rng.range(0.1, 0.35);
      b.tint(s * 0.72, s * 0.76, s * 0.8);
      const q0 = b.vert([p[0] - d[0] * 0.5, p[1] - d[1] * 0.5, Math.max(0, p[2] - d[2] * 0.5)]);
      b.tint(s * 1.02, s, s * 0.88);
      const at = (k: number, w: number): number =>
        b.vert([
          p[0] + d[0] * k + e[0] * w + out[0],
          p[1] + d[1] * k + e[1] * w + out[1],
          Math.max(0, p[2] + d[2] * k + e[2] * w + out[2]),
        ]);
      const f = [q0, at(0.05, 1), at(0.6, 0), at(0.05, -1)];
      // counter-clockwise seen from outside
      const flip = (axis === 1) === sign > 0;
      b.face(flip ? f : f.reverse(), o.mat, false);
    }
  }
  b.tint(1);
}

export interface TrunkOptions {
  height: number;
  radius: number;
  /** Radius at the top as a share of the foot's. */
  taper?: number;
  /** How far the top leans off the foot, sideways (m). */
  lean?: number;
  /** Width of the root flare as a multiple of the radius. */
  flare?: number;
  sides: number;
  rings: number;
  mat: number;
  rng: Rng;
}

/** A trunk with a root flare and a gentle bend; returns the points of its middle line. */
export function addTrunk(b: Shape, o: TrunkOptions): Vec3[] {
  const { rng } = o;
  const heading = rng.range(0, TAU);
  const lean = (o.lean ?? 0) * rng.range(0.6, 1.2);
  const wob = o.radius * 0.5;
  const phase = rng.range(0, TAU);
  const path: Vec3[] = [];
  for (let i = 0; i <= o.rings; i++) {
    // rings closer together at the foot, where the flare bends
    const t = Math.pow(i / o.rings, 1.35);
    path.push([
      Math.cos(heading) * lean * t * t + wob * Math.sin(phase + t * 4) * t,
      Math.sin(heading) * lean * t * t + wob * Math.cos(phase + t * 3.1) * t,
      t * o.height,
    ]);
  }
  const flare = o.flare ?? 1.6;
  const start = b.vertexCount;
  addTube(
    b,
    path,
    (i) => {
      const t = path[i][2] / o.height;
      const foot = Math.exp(-(path[i][2] / (o.radius * 2.2)));
      return o.radius * (1 - (1 - (o.taper ?? 0.35)) * t) * (1 + (flare - 1) * foot);
    },
    o.sides,
    { mat: o.mat, smooth: true, caps: false },
  );
  // ribs of the bark and the roots: every other column of the tube stands out a little
  const P = b.positions;
  for (let v = start; v < b.vertexCount; v++) {
    const i = Math.floor((v - start) / o.sides);
    const k = (v - start) % o.sides;
    const c = path[Math.min(i, path.length - 1)];
    const foot = Math.exp(-(c[2] / (o.radius * 1.6)));
    const f = 1 + (k % 2 ? 0.05 + 0.28 * foot * rng.range(0.3, 1) : -0.04);
    P[v * 3] = c[0] + (P[v * 3] - c[0]) * f;
    P[v * 3 + 1] = c[1] + (P[v * 3 + 1] - c[1]) * f;
  }
  b.paint(start, (p, v) => (((v - start) % o.sides) % 2 ? 1 : 0.72));
  b.ground(start, 0.55, -0.05, o.radius * 5);
  return path;
}

export interface ConiferOptions {
  height: number;
  /** Radius of the lowest branches (m). */
  radius: number;
  /** Height of the lowest branches as a share of the height. */
  crown: number;
  /** Share of the branches that hold snow, 0..1. */
  snow?: number;
  /** How ragged: gaps between tiers and uneven tips, 0..1. */
  age?: number;
  detail: Detail;
  seed: number;
  twigs?: LeafSpecies;
}

/** Slots of a conifer: bark, needle, snow. */
export function buildConifer(o: ConiferOptions): Shape {
  const rng = new Rng(o.seed, 0x7069);
  const b = new Shape();
  const { height: H, detail } = o;
  const age = o.age ?? 0.3;
  const z0 = H * o.crown;
  const R = o.radius;
  const trunkR = Math.max(0.05, H * 0.016 + 0.03);
  addTrunk(b, {
    height: H * 0.93,
    radius: trunkR,
    taper: 0.22,
    lean: H * 0.012,
    flare: 1.75,
    sides: detail === 0 ? 8 : detail === 1 ? 5 : 3,
    rings: detail === 0 ? 6 : detail === 1 ? 3 : 1,
    mat: 0,
    rng,
  });
  const crownH = H - z0;
  if (o.twigs) {
    addConiferBoughs(b, {
      ...{ species: o.twigs, height: H, from: z0, radius: R, age, detail, snow: o.snow ?? 0 },
      ...{ mat: 1, snowMat: 2, rng: rng.fork(7) },
    });
    return b;
  }
  const tiers = detail === 0 ? Math.round(clampNum(crownH * 1.15, 7, 13)) : detail === 1 ? 7 : 4;
  let heading = rng.range(0, TAU);
  for (let i = 0; i < tiers; i++) {
    const t = i / tiers;
    // a slender cone whose flanks swell a little, with one tier in a few pulled in or out
    const profile = Math.pow(1 - t, 0.88) * (1 + rng.spread(0.06 + 0.1 * age));
    const r = Math.max(R * 0.09, R * profile);
    const tier = (crownH / tiers) * (1.75 - 0.35 * t);
    const base = z0 + crownH * t + rng.spread(0.12 * tier * age);
    const top = Math.min(H, base + tier * (i === tiers - 1 ? 1.35 : 1));
    const tips = Math.max(4, Math.round((detail === 0 ? 12 : detail === 1 ? 8 : 6) * (1 - 0.45 * t)));
    heading += 1.3 + rng.spread(0.4);
    const start = b.vertexCount;
    const cx = Math.sin(i * 1.7 + o.seed) * R * 0.03;
    const cy = Math.cos(i * 2.3 + o.seed) * R * 0.03;
    b.tint(0.5, 0.56, 0.62);
    const apex = b.vert([cx * 0.4, cy * 0.4, top]);
    b.tint(0.26, 0.32, 0.38);
    const under = b.vert([cx, cy, base + r * 0.24]);
    const ring: number[] = [];
    const mids: number[] = [];
    const n = tips * 2;
    const droop = r * (0.2 + 0.14 * age);
    for (let k = 0; k < n; k++) {
      const tip = k % 2 === 0;
      const a = heading + (TAU * (k + rng.spread(tip ? 0.32 : 0.14))) / n;
      const reach =
        r * (tip ? rng.range(0.9, 1.12) * (rng.chance(0.12 * age) ? 0.72 : 1) : rng.range(0.6, 0.72));
      const drop = tip ? droop * rng.range(0.8, 1.25) : -droop * 0.25;
      if (detail < 2) {
        const m = tip ? 0.55 : 0.48;
        b.tint(...((tip ? [0.8, 0.84, 0.82] : [0.52, 0.6, 0.64]) as Vec3));
        mids.push(
          b.vert([
            cx + Math.cos(a) * reach * m,
            cy + Math.sin(a) * reach * m,
            base + (top - base) * (tip ? 0.47 : 0.36),
          ]),
        );
      }
      const light = rng.range(0.9, 1);
      b.tint(...((tip ? [light, light, light * 0.86] : [0.6, 0.68, 0.7]) as Vec3));
      ring.push(b.vert([cx + Math.cos(a) * reach, cy + Math.sin(a) * reach, base - drop]));
    }
    const snowy = (k: number) =>
      (o.snow ?? 0) > 0 && hashShare(o.seed, i, Math.floor(k / 2)) < (o.snow ?? 0) ? 2 : 1;
    for (let k = 0; k < n; k++) {
      const j = (k + 1) % n;
      if (detail < 2) {
        b.face([apex, mids[k], mids[j]], 1);
        // each branch folds along its rib: two facets from the notch to the tip
        if (k % 2 === 0) {
          b.face([mids[k], ring[k], ring[j]], snowy(k));
          b.face([mids[k], ring[j], mids[j]], 1);
        } else {
          b.face([mids[k], ring[k], mids[j]], 1);
          b.face([ring[k], ring[j], mids[j]], snowy(j));
        }
      } else b.face([apex, ring[k], ring[j]], snowy(k));
      if (detail < 2 || k % 2 === 0) b.face([under, ring[j], ring[k]], 1);
    }
    if (detail === 2) b.face([under, ring[0], ring[n - 1]], 1);
    // lower tiers stand in the shade of those above
    b.paint(start, () => 0.74 + 0.26 * smoothstep(0, 0.75, t));
  }
  return b;
}

/** A share in 0..1 from three integers. */
function hashShare(a: number, b: number, c: number): number {
  return new Rng(a * 7919 + b * 104729 + c, 0x73).next();
}

export interface BroadleafOptions {
  height: number;
  /** Radius of the crown (m). */
  radius: number;
  /** Height of the lowest leaves as a share of the height. */
  crown: number;
  /** Radius of the trunk at its foot (m). */
  trunk: number;
  /** How full the crown is, 0..1 (0: bare branches). */
  leaves: number;
  /** ROUND a wide crown, TALL a slender one, FLAT an umbrella. */
  habit: 'ROUND' | 'TALL' | 'FLAT';
  snow?: number;
  detail: Detail;
  seed: number;
  twigs?: LeafSpecies;
}

/** Where the lobes of a crown sit: a big one, a ring round it and smaller ones on top. */
function crownLobes(o: BroadleafOptions, rng: Rng, top: Readonly<Vec3>): Lobe[] {
  const z0 = o.height * o.crown;
  const h = o.height - z0;
  const R = o.radius;
  const lobes: Lobe[] = [];
  const at = (x: number, y: number, z: number, r: number, squash: number): void => {
    lobes.push({
      c: [top[0] + x, top[1] + y, z],
      r: [r * rng.range(0.92, 1.1), r * rng.range(0.92, 1.1), r * squash],
    });
  };
  const turn = rng.range(0, TAU);
  if (o.habit === 'TALL') {
    // a loose spindle: lobes overlap along the trunk, the widest a third of the way up
    const n = o.detail === 2 ? 3 : o.detail === 1 ? 4 : 6;
    for (let i = 0; i < n; i++) {
      const t = i / (n - 1);
      const w = Math.sin(Math.PI * (0.2 + 0.68 * Math.pow(t, 0.85)));
      const r = R * (0.34 + 0.5 * w) * (i % 2 ? 0.86 : 1.06);
      const off = R * 0.42 * (1 - 0.7 * t);
      const a = turn + i * 2.4;
      const z = z0 + h * (0.14 + 0.72 * t);
      lobes.push({
        c: [top[0] * t + Math.cos(a) * off, top[1] * t + Math.sin(a) * off, z],
        r: [r, r * rng.range(0.9, 1.1), Math.max(r * 0.95, (h / n) * 1.05)],
      });
    }
    return lobes;
  }
  const flat = o.habit === 'FLAT';
  const n = o.detail === 2 ? 2 : o.detail === 1 ? 4 : 6;
  at(
    0,
    0,
    z0 + h * (flat ? 0.62 : 0.55),
    R * (flat ? 0.6 : 0.68),
    flat ? 0.42 : Math.min(0.95, (h * 0.42) / (R * 0.68)),
  );
  for (let i = 0; i < n; i++) {
    const a = turn + (TAU * i) / n + rng.spread(0.35);
    const r = R * rng.range(0.42, 0.56) * (flat ? 1.05 : 1);
    const off = (R - r * 0.9) * rng.range(0.92, 1.05);
    at(
      Math.cos(a) * off,
      Math.sin(a) * off,
      z0 + h * (flat ? rng.range(0.4, 0.62) : rng.range(0.26, 0.5)),
      r,
      flat ? 0.42 : 0.8,
    );
  }
  const m = o.detail === 0 ? (flat ? 2 : 4) : flat ? 1 : 2;
  for (let i = 0; i < m; i++) {
    const a = turn + 1 + (TAU * i) / m + rng.spread(0.3);
    const r = R * rng.range(0.36, 0.48);
    at(
      Math.cos(a) * R * 0.36,
      Math.sin(a) * R * 0.36,
      z0 + h * (flat ? 0.8 : rng.range(0.74, 0.84)),
      r,
      flat ? 0.45 : 0.8,
    );
  }
  return lobes;
}

/** How full a crown of twigs is: bare trees keep their twigs, with the last leaves on them. */
const fullOf = (leaves: number): number => Math.max(0.5, leaves);

/** Slots of a broadleaf tree: bark, leaf, snow. */
export function buildBroadleaf(o: BroadleafOptions): Shape {
  const rng = new Rng(o.seed, 0x6f61);
  const b = new Shape();
  const { detail } = o;
  const z0 = o.height * o.crown;
  const trunkTop = o.habit === 'TALL' ? o.height * 0.9 : z0 + (o.height - z0) * 0.45;
  const path = addTrunk(b, {
    height: trunkTop,
    radius: o.trunk,
    taper: o.habit === 'TALL' ? 0.18 : 0.5,
    lean: o.height * 0.03,
    flare: 1.9,
    sides: detail === 0 ? 10 : detail === 1 ? 6 : 4,
    rings: detail === 0 ? 8 : detail === 1 ? 4 : 1,
    mat: 0,
    rng: rng.fork(1),
  });
  const top = path[path.length - 1];
  const lobes = crownLobes(o, rng.fork(2), [top[0] * 0.7, top[1] * 0.7, 0]);
  // limbs from the trunk into the lobes
  if (detail < 2) {
    const limbs = rng.fork(3);
    const bare = o.leaves < 0.15;
    lobes.forEach((l, i) => {
      if (o.habit !== 'TALL' && i === 0) return;
      const t =
        o.habit === 'TALL'
          ? clampNum((l.c[2] - l.r[2] * 0.9) / trunkTop, 0.25, 0.9)
          : limbs.range(0.55, 0.95);
      const k = Math.min(path.length - 2, Math.floor(t * (path.length - 1)));
      const from = mix(path[k], path[k + 1], t * (path.length - 1) - k);
      const start = b.vertexCount;
      const end = mix(from, l.c, bare ? 1.15 : 0.95);
      const bend: Vec3 = [
        mix(from, end, 0.5)[0],
        mix(from, end, 0.5)[1],
        from[2] + (end[2] - from[2]) * 0.32,
      ];
      const r0 = o.trunk * (o.habit === 'TALL' ? 0.3 : 0.46) * limbs.range(0.8, 1.15);
      addTube(
        b,
        [from, mix(from, bend, 0.6), mix(bend, end, 0.35), end],
        (j) => r0 * (1 - j * 0.24),
        detail === 0 ? 6 : 4,
        {
          mat: 0,
          smooth: true,
          caps: false,
        },
      );
      b.paint(start, () => 0.72);
      if (!bare && detail > 0) return;
      // twigs, seen between the leaves and in winter
      for (let j = 0; j < (o.twigs ? 7 : bare ? 5 : 2); j++) {
        const s = mix(bend, end, limbs.range(0.15, 0.9));
        const u = limbs.unitVector();
        const tip = add(s, [u[0] * l.r[0] * 0.85, u[1] * l.r[1] * 0.85, Math.abs(u[2]) * l.r[2] * 0.8 + 0.1]);
        const st = b.vertexCount;
        addTube(b, [s, add(mix(s, tip, 0.5), [0, 0, l.r[2] * 0.08]), tip], (q) => r0 * (0.3 - q * 0.11), 3, {
          mat: 0,
          smooth: true,
          caps: false,
        });
        b.paint(st, () => 0.66);
      }
    });
  }
  if (o.leaves >= 0.15 || o.twigs) {
    const area = o.radius * (o.height - z0);
    const size = clampNum(o.radius * 0.23, 0.24, 0.85);
    addFoliage(b, lobes, {
      rng: rng.fork(4),
      mat: 1,
      strokes:
        detail === 0
          ? Math.round(clampNum((area / (size * size)) * 26 * o.leaves, 200, 1500))
          : detail === 1
            ? Math.round(300 * o.leaves)
            : Math.round(64 * o.leaves),
      size: detail === 0 ? size : detail === 1 ? size * 1.7 : size * 3.2,
      levels: detail === 2 ? 1 : 2,
      hang: o.habit === 'FLAT' ? 0.15 : 0.45,
      ...(o.snow ? { snow: 2 } : {}),
      ...{ twigs: o.twigs, detail, full: fullOf(o.leaves) },
    });
  }
  return b;
}

export interface BirchOptions {
  height: number;
  radius: number;
  crown: number;
  leaves: number;
  detail: Detail;
  seed: number;
  twigs?: LeafSpecies;
}

/** Slots of a birch: bark, leaf, mark (the dark scars of the bark). */
export function buildBirch(o: BirchOptions): Shape {
  const rng = new Rng(o.seed, 0x6269);
  const b = new Shape();
  const { detail } = o;
  const H = o.height * 0.95;
  const r0 = 0.045 + o.height * 0.0085;
  const sides = detail === 0 ? 8 : detail === 1 ? 5 : 4;
  const heading = rng.range(0, TAU);
  const lean = o.height * rng.range(0.015, 0.05);
  const at = (z: number): Vec3 => {
    const t = z / H;
    return [
      Math.cos(heading) * lean * t * t + 0.06 * Math.sin(t * 5 + o.seed),
      Math.sin(heading) * lean * t * t + 0.06 * Math.cos(t * 4 + o.seed),
      z,
    ];
  };
  // rings of the trunk: plain stretches between thin bands that carry the scars
  const zs: number[] = [0, 0.12];
  const scars: number[] = [];
  let z = 0.35;
  while (z < H * 0.9 && detail < 2) {
    const band = rng.range(0.03, 0.09);
    zs.push(z, z + band);
    scars.push(zs.length - 2);
    z += band + rng.range(0.25, 0.75) * (detail === 0 ? 1 : 1.9);
  }
  zs.push(H);
  const start = b.vertexCount;
  const rings = zs.map((h) => {
    const c = at(h);
    const t = h / H;
    const r = r0 * (1 - 0.72 * t) * (1 + 0.7 * Math.exp(-h / 0.16));
    return Array.from({ length: sides }, (_, k) => {
      const a = (TAU * k) / sides;
      return b.vert([c[0] + r * Math.cos(a), c[1] + r * Math.sin(a), h]);
    });
  });
  for (let i = 0; i + 1 < rings.length; i++) {
    const scar = scars.includes(i);
    const from = rng.int(0, sides - 1);
    const width = rng.int(1, Math.max(1, sides - 5));
    for (let k = 0; k < sides; k++) {
      const j = (k + 1) % sides;
      const marked = i === 0 || (scar && (k - from + sides) % sides < width);
      b.face([rings[i][k], rings[i][j], rings[i + 1][j], rings[i + 1][k]], marked ? 2 : 0, true);
    }
  }
  b.ground(start, 0.7, 0, 0.5);
  const lobes: Lobe[] = [];
  const z0 = o.height * o.crown;
  const h = o.height - z0;
  const n = detail === 0 ? 9 : detail === 1 ? 5 : 3;
  const turn = rng.range(0, TAU);
  for (let i = 0; i < n; i++) {
    const t = i / (n - 1);
    const w = Math.sin(Math.PI * (0.24 + 0.66 * t));
    const r = o.radius * (0.26 + 0.34 * w) * rng.range(0.82, 1.18);
    const a = turn + i * 2.4;
    const off = o.radius * 0.5 * w;
    const c = at(z0 + h * (0.08 + 0.8 * t));
    // hanging twigs: each lobe is taller than wide and reaches down
    lobes.push({
      c: [c[0] + Math.cos(a) * off, c[1] + Math.sin(a) * off, c[2] - r * 0.3],
      r: [r, r, Math.max(r * 1.35, (h / n) * 1.25)],
    });
  }
  if (detail < 2)
    lobes.forEach((l, i) => {
      const from = at(Math.max(z0 * 0.8, l.c[2] - l.r[2] * 1.3));
      const st = b.vertexCount;
      const r1 = r0 * 0.34;
      const end = add(l.c, [0, 0, l.r[2] * 0.4]);
      addTube(
        b,
        [from, add(mix(from, end, 0.5), [0, 0, -0.1 * l.r[2]]), end],
        (q) => r1 * (1 - q * 0.36),
        detail === 0 ? 5 : 3,
        {
          mat: i % 3 ? 0 : 2,
          smooth: true,
          caps: false,
        },
      );
      b.paint(st, () => 0.75);
      if (o.leaves < 0.15)
        for (let j = 0; j < 4; j++) {
          const u = rng.unitVector();
          const s = mix(from, end, rng.range(0.4, 0.95));
          addTube(
            b,
            [s, add(s, [u[0] * l.r[0], u[1] * l.r[1], Math.abs(u[2]) * l.r[2]])],
            (q) => r1 * (0.35 - q * 0.25),
            3,
            {
              mat: 2,
              smooth: true,
              caps: false,
            },
          );
        }
    });
  if (o.leaves >= 0.15 || o.twigs) {
    const size = detail === 0 ? 0.36 : detail === 1 ? 0.62 : 1.15;
    addFoliage(b, lobes, {
      rng: rng.fork(4),
      mat: 1,
      strokes: Math.round((detail === 0 ? 820 : detail === 1 ? 240 : 60) * o.leaves),
      size: size * clampNum(o.radius / 1.6, 0.6, 1.4),
      levels: detail === 2 ? 1 : 2,
      hang: 1.1,
      core: 0.58,
      depth: 0.36,
      ...{ twigs: o.twigs, detail, full: fullOf(o.leaves) * 0.8 },
    });
  }
  return b;
}

/** A leaf blade: a strip along `path` with a fold along its rib; `width(t)` across. */
export function addLeafBlade(
  b: Shape,
  path: readonly Vec3[],
  width: (t: number) => number,
  mat: number,
  o: { up?: Vec3; fold?: number; root: Vec3; tip: Vec3; notch?: number } = {
    root: [0.6, 0.6, 0.6],
    tip: [1, 1, 1],
  },
): void {
  const n = path.length;
  const up = o.up ?? [0, 0, 1];
  const mid: number[] = [];
  const left: number[] = [];
  const right: number[] = [];
  for (let i = 0; i < n; i++) {
    const t = i / (n - 1);
    const dir = normalize3(sub(path[Math.min(n - 1, i + 1)], path[Math.max(0, i - 1)]));
    let side = cross3(dir, up);
    if (Math.hypot(...side) < 1e-4) side = [1, 0, 0];
    side = normalize3(side);
    const nrm = normalize3(cross3(side, dir));
    const w = width(t) * (o.notch && i % 2 ? 1 - o.notch : 1);
    const c = mix(o.root, o.tip, t);
    b.tint(c[0] * 0.86, c[1] * 0.86, c[2] * 0.86);
    mid.push(b.vert(path[i]));
    if (i === n - 1 || w < 1e-5) {
      left.push(mid[i]);
      right.push(mid[i]);
      continue;
    }
    b.tint(...c);
    const lift = scale(nrm, w * (o.fold ?? 0.35));
    left.push(b.vert(add(add(path[i], scale(side, -w)), lift)));
    right.push(b.vert(add(add(path[i], scale(side, w)), lift)));
  }
  for (let i = 0; i + 1 < n; i++) {
    b.face([mid[i], mid[i + 1], left[i + 1], left[i]], mat, false);
    b.face([mid[i], right[i], right[i + 1], mid[i + 1]], mat, false);
  }
  b.tint(1);
}

/** Points of a stem that rises along `heading` and bends over: `rise` up, `reach` out. */
export function archPath(
  from: Readonly<Vec3>,
  heading: number,
  reach: number,
  rise: number,
  fall: number,
  n: number,
): Vec3[] {
  const out: Vec3[] = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const z = rise * Math.sin(Math.min(1, t * 1.05) * Math.PI * 0.62) - fall * t * t * t;
    out.push([from[0] + Math.cos(heading) * reach * t, from[1] + Math.sin(heading) * reach * t, from[2] + z]);
  }
  return out;
}

/** Leaflets on both sides of a stem: `width(t)` long, the stem itself a thin ridge. */
export function addFrond(
  b: Shape,
  path: readonly Vec3[],
  width: (t: number) => number,
  mat: number,
  o: { root: Vec3; tip: Vec3; sweep?: number; droop?: number; share?: number },
): void {
  const n = path.length - 1;
  for (let i = 0; i < n; i++) {
    const t = (i + 0.4) / n;
    const from = path[i];
    const to = path[i + 1];
    const dir = normalize3(sub(to, from));
    let side = cross3(dir, [0, 0, 1]);
    side = Math.hypot(...side) < 1e-4 ? [1, 0, 0] : normalize3(side);
    const w = width(t);
    const c = mix(o.root, o.tip, t);
    const end = mix(from, to, o.share ?? 0.72);
    for (const sgn of [-1, 1]) {
      b.tint(c[0] * 0.8, c[1] * 0.8, c[2] * 0.8);
      const v0 = b.vert(from);
      const v1 = b.vert(end);
      b.tint(...c);
      const v2 = b.vert(
        add(
          add(from, scale(side, sgn * w)),
          add(scale(dir, w * (o.sweep ?? 0.5)), [0, 0, -w * (o.droop ?? 0.18)]),
        ),
      );
      if (sgn < 0) b.face([v0, v1, v2], mat, false);
      else b.face([v0, v2, v1], mat, false);
    }
  }
  b.tint(1);
}

/** Slot of a fern: fern. A rosette of arching fronds, `size` across. */
export function buildFern(o: {
  size: number;
  fronds: number;
  detail: Detail;
  seed: number;
  twigs?: LeafSpecies;
}): Shape {
  const rng = new Rng(o.seed, 0x6665);
  const b = new Shape();
  const n = o.detail === 0 ? o.fronds : Math.max(5, Math.round(o.fronds * 0.7));
  const seg = o.detail === 0 ? 10 : 5;
  for (let i = 0; i < n; i++) {
    const a = (TAU * (i + rng.spread(0.3))) / n;
    const inner = i % 3 === 0;
    const reach = (o.size / 2) * rng.range(0.85, 1.1) * (inner ? 0.7 : 1);
    const rise = o.size * (inner ? 0.52 : 0.34) * rng.range(0.85, 1.15);
    const path = archPath([0, 0, 0.01], a, reach, rise, o.size * 0.16, seg);
    const s = rng.range(0.8, 1);
    const wide = o.size * 0.17;
    if (o.twigs) {
      const lead = archPath([0, 0, 0.01], a, reach, rise, o.size * 0.16, o.detail === 0 ? 5 : 2);
      addRibbon(b, lead, {
        ...{
          cell: i % 2 ? 1 : 0,
          width: o.size * 0.34,
          fold: 0.22,
          mat: 0,
          out: [Math.cos(a), Math.sin(a), 0],
        },
        ...{ root: [0.55 * s, 0.6 * s, 0.58 * s], tip: [s, s, 0.94 * s] },
      });
      continue;
    }
    addFrond(
      b,
      path,
      (t) => wide * Math.sin(Math.PI * clampNum(0.18 + t * 0.82, 0, 1)) * (1.1 - 0.35 * t),
      0,
      {
        root: [0.4 * s, 0.5 * s, 0.46 * s],
        tip: [s, s, 0.8 * s],
      },
    );
  }
  return b;
}

/** Slots of a bush: bark, leaf, snow, berry. */
export function buildBush(o: {
  size: number;
  height: number;
  detail: Detail;
  berries?: number;
  snow?: number;
  seed: number;
  twigs?: LeafSpecies;
}): Shape {
  const rng = new Rng(o.seed, 0x6275);
  const b = new Shape();
  const R = o.size / 2;
  const n = o.detail === 0 ? 5 : o.detail === 1 ? 3 : 2;
  const lobes: Lobe[] = [];
  const turn = rng.range(0, TAU);
  for (let i = 0; i < n; i++) {
    const a = turn + (TAU * i) / n + rng.spread(0.4);
    const r = R * rng.range(0.46, 0.66);
    const off = i === 0 ? 0 : R * 0.52;
    const rz = o.height * (i === 0 ? 0.5 : rng.range(0.32, 0.42));
    lobes.push({ c: [Math.cos(a) * off, Math.sin(a) * off, rz * 0.82], r: [r, r, rz] });
  }
  const size = clampNum(R * 0.34, 0.1, 0.42) * (o.detail === 0 ? 1 : o.detail === 1 ? 1.6 : 2.6);
  addFoliage(b, lobes, {
    rng: rng.fork(1),
    mat: 1,
    strokes: o.detail === 0 ? 260 : o.detail === 1 ? 90 : 30,
    size,
    levels: o.detail === 0 ? 2 : 1,
    hang: 0.1,
    ...(o.snow ? { snow: 2 } : {}),
    ...{ twigs: o.twigs, detail: o.detail, leaf: 0.55, most: [900, 130, 36][o.detail] },
  });
  for (let i = 0; i < Math.round((o.berries ?? 0) * (o.detail === 0 ? 26 : 8)); i++) {
    const l = rng.pick(lobes);
    const u = rng.unitVector();
    const r = clampNum(R * 0.035, 0.014, 0.035) * (o.detail === 0 ? 1 : 1.8);
    addIcoSphere(
      b,
      [l.c[0] + u[0] * l.r[0] * 1.02, l.c[1] + u[1] * l.r[1] * 1.02, l.c[2] + Math.abs(u[2]) * l.r[2]],
      [r, r, r],
      1,
      { mat: 3, smooth: true },
    );
  }
  // nothing of a bush hangs below its foot
  const P = b.positions;
  for (let i = 2; i < P.length; i += 3) if (P[i] < 0) P[i] = 0;
  return b;
}

export interface GrassOptions {
  /** Radius of the patch (m). */
  radius: number;
  height: number;
  blades: number;
  /** Width of a blade at its foot (m). */
  width: number;
  detail: Detail;
  seed: number;
}

/** Slots of a patch of grass: grass, seed (dry stalks). Blades grow in tufts and lean outwards. */
export function buildGrass(o: GrassOptions & { stalks?: number }): Shape {
  const rng = new Rng(o.seed, 0x6772);
  const b = new Shape();
  const tufts = Math.max(1, Math.round(o.blades / 7));
  for (let i = 0; i < o.blades; i++) {
    const tuft = new Rng(o.seed * 131 + (i % tufts), 0x7475);
    const ta = tuft.range(0, TAU);
    const tr = o.radius * Math.sqrt(tuft.next());
    const size = tuft.range(0.7, 1.15);
    const a = rng.range(0, TAU);
    const r = 0.06 * size;
    const x = Math.cos(ta) * tr + Math.cos(a) * r;
    const y = Math.sin(ta) * tr + Math.sin(a) * r;
    const h = o.height * size * rng.range(0.6, 1.1);
    const out = h * rng.range(0.25, 0.75);
    const w = o.width * rng.range(0.7, 1.2);
    const side: Vec3 = [-Math.sin(a) * w * 0.5, Math.cos(a) * w * 0.5, 0];
    const s = rng.range(0.78, 1);
    const root: Vec3 = [0.36 * s, 0.44 * s, 0.4 * s];
    const top: Vec3 = [s, s, s * rng.range(0.68, 0.95)];
    b.tint(...root);
    const v0 = b.vert([x - side[0], y - side[1], -0.02]);
    const v1 = b.vert([x + side[0], y + side[1], -0.02]);
    if (o.detail === 0) {
      const m: Vec3 = [x + Math.cos(a) * out * 0.35, y + Math.sin(a) * out * 0.35, h * 0.62];
      b.tint(...mix(root, top, 0.6));
      const v2 = b.vert([m[0] + side[0] * 0.8, m[1] + side[1] * 0.8, m[2]]);
      const v3 = b.vert([m[0] - side[0] * 0.8, m[1] - side[1] * 0.8, m[2]]);
      b.tint(...top);
      const v4 = b.vert([x + Math.cos(a) * out, y + Math.sin(a) * out, h]);
      b.face([v0, v1, v2, v3], 0, false);
      b.face([v3, v2, v4], 0, false);
    } else {
      b.tint(...top);
      b.face([v0, v1, b.vert([x + Math.cos(a) * out, y + Math.sin(a) * out, h])], 0, false);
    }
  }
  for (let i = 0; i < (o.stalks ?? 0); i++) {
    const a = rng.range(0, TAU);
    const r = o.radius * Math.sqrt(rng.next());
    const h = o.height * rng.range(1.2, 1.7);
    const lean = rng.range(0.05, 0.22) * h;
    const x = Math.cos(a) * r;
    const y = Math.sin(a) * r;
    const w = o.width * 0.28;
    b.tint(0.6);
    const v0 = b.vert([x - w, y, 0]);
    const v1 = b.vert([x + w, y, 0]);
    const t: Vec3 = [x + Math.cos(a) * lean, y + Math.sin(a) * lean, h];
    b.tint(1);
    const v2 = b.vert(t);
    b.face([v0, v1, v2], 1, false);
    // the ear: a small lozenge
    const e = o.width * 0.75;
    const l = b.vert([t[0] - e, t[1], t[2] - 0.02]);
    const q = b.vert([t[0] + e, t[1], t[2] - 0.02]);
    const u = b.vert([t[0] + Math.cos(a) * 0.03, t[1] + Math.sin(a) * 0.03, t[2] + h * 0.16]);
    const d = b.vert([t[0], t[1], t[2] - h * 0.06]);
    b.face([d, q, u, l], 1, false);
  }
  b.tint(1);
  return b;
}

/**
 * Slots of tall grass: grass, seed. Blades as high as a child rise from a tuft and bend over at their
 * tips, with feathery heads between them. `detail` 2 is a sheaf of a few broad blades for the distance.
 */
export function buildTallGrass(o: {
  height: number;
  radius: number;
  blades: number;
  heads: number;
  lean: number;
  detail: Detail;
  seed: number;
}): Shape {
  const rng = new Rng(o.seed, 0x7467);
  const b = new Shape();
  const cuts = o.detail === 0 ? 4 : o.detail === 1 ? 3 : 2;
  const n = Math.round(o.blades * [1, 0.7, 0.36][o.detail]);
  const fat = [1, 1.35, 2.6][o.detail];
  /** Height of a stem that bends over, and how far it has gone out, at `t` along it. */
  const bow = (t: number, rise: number, out: number): Vec2 => [out * t ** 2.1, rise * (t - 0.2 * t ** 4)];
  for (let i = 0; i < n; i++) {
    const a = rng.range(0, TAU);
    const r = o.radius * Math.sqrt(rng.next());
    const [x, y] = [Math.cos(a) * r, Math.sin(a) * r];
    // the outer blades lean out, all of them a little one way
    const h = a + rng.spread(0.9);
    const rise = o.height * rng.range(0.55, 1.05);
    const out = rise * (0.12 + 0.5 * (r / o.radius) * rng.range(0.4, 1.2)) + rise * o.lean * 0.5;
    const dir: Vec2 = [
      Math.cos(h) * (1 - o.lean) + o.lean * 0.94,
      Math.sin(h) * (1 - o.lean) + o.lean * 0.34,
    ];
    const w = 0.011 * fat * rng.range(0.75, 1.3) * (0.6 + 0.4 * o.height);
    // turned any way about its stem, so that some show their edge
    const turn = h + Math.PI / 2 + rng.spread(0.9);
    const side: Vec2 = [Math.cos(turn) * w, Math.sin(turn) * w];
    const s = rng.range(0.74, 1);
    const root: Vec3 = [0.3 * s, 0.38 * s, 0.34 * s];
    const top: Vec3 = [s, s, s * rng.range(0.66, 0.96)];
    let last: number[] | null = null;
    for (let k = 0; k <= cuts; k++) {
      const t = k / cuts;
      const [u, z] = bow(t, rise, out);
      const q = 1 - 0.72 * t;
      const p: Vec3 = [x + dir[0] * u, y + dir[1] * u, z - (k ? 0 : 0.04)];
      b.tint(...mix(root, top, smoothstep(0, 0.8, t)));
      if (k === cuts) {
        b.face([last![0], last![1], b.vert(p)], 0, true);
        break;
      }
      const row = [
        b.vert([p[0] - side[0] * q, p[1] - side[1] * q, p[2]]),
        b.vert([p[0] + side[0] * q, p[1] + side[1] * q, p[2]]),
      ];
      if (last) b.face([last[0], last[1], row[1], row[0]], 0, true);
      last = row;
    }
  }
  const heads = Math.round(o.heads * (o.detail === 2 ? 0.6 : 1));
  for (let i = 0; i < heads; i++) {
    const a = rng.range(0, TAU);
    const r = o.radius * 0.8 * Math.sqrt(rng.next());
    const rise = o.height * rng.range(0.98, 1.3);
    const out = rise * (0.1 + 0.24 * rng.next() + o.lean * 0.45);
    const dir: Vec2 = [
      Math.cos(a) * (1 - o.lean) + o.lean * 0.94,
      Math.sin(a) * (1 - o.lean) + o.lean * 0.34,
    ];
    const at = (t: number): Vec3 => {
      const [u, z] = bow(t, rise, out);
      return [Math.cos(a) * r + dir[0] * u, Math.sin(a) * r + dir[1] * u, z];
    };
    const w = 0.004 * fat;
    b.tint(0.62);
    const [p0, p1, p2] = [at(0), at(0.5), at(0.82)];
    const v = [p0, p1, p2].map((p) => [b.vert([p[0] - w, p[1], p[2]]), b.vert([p[0] + w, p[1], p[2]])]);
    b.face([v[0][0], v[0][1], v[1][1], v[1][0]], 1, true);
    b.face([v[1][0], v[1][1], v[2][1], v[2][0]], 1, true);
    // the head: a plume of two crossed leaves
    const [q0, q1, q2] = [at(0.76), at(0.9), at(1.02)];
    const f = 0.011 * [1, 1.3, 2.6][o.detail] * (0.7 + 0.5 * o.height);
    for (const [cx, cy] of [
      [f, 0],
      [0, f],
    ]) {
      b.tint(0.82);
      const foot = b.vert(q0);
      b.tint(1);
      const l = b.vert([q1[0] - cx, q1[1] - cy, q1[2]]);
      const m = b.vert([q1[0] + cx, q1[1] + cy, q1[2]]);
      b.face([foot, m, b.vert(q2), l], 1, false);
    }
  }
  b.tint(1);
  return b;
}

/** Slots of a palm: bark, palm, snow (unused), nut. */
export function buildPalm(o: {
  height: number;
  reach: number;
  fronds: number;
  lean: number;
  detail: Detail;
  seed: number;
  twigs?: LeafSpecies;
}): Shape {
  const rng = new Rng(o.seed, 0x7061);
  const b = new Shape();
  const heading = rng.range(0, TAU);
  const r0 = 0.08 + o.height * 0.017;
  const rings = o.detail === 0 ? 14 : o.detail === 1 ? 6 : 2;
  const path: Vec3[] = [];
  for (let i = 0; i <= rings; i++) {
    const t = i / rings;
    const out = o.lean * o.height * (t * t * 0.7 + 0.3 * t);
    path.push([Math.cos(heading) * out, Math.sin(heading) * out, t * o.height]);
  }
  const start = b.vertexCount;
  const sides = o.detail === 0 ? 8 : 5;
  addTube(
    b,
    path,
    (i) => r0 * (1 - 0.42 * (i / rings)) * (1 + 0.6 * Math.exp(-(path[i][2] / 0.45))) * (i % 2 ? 1.07 : 0.95),
    sides,
    { mat: 0, smooth: false, caps: false },
  );
  b.paint(start, (_, v) => (Math.floor((v - start) / sides) % 2 ? 1 : 0.68));
  const top = path[path.length - 1];
  const n = o.detail === 0 ? o.fronds : Math.max(6, Math.round(o.fronds * 0.7));
  const seg = o.twigs ? [8, 5, 3][o.detail] : o.detail === 0 ? 13 : o.detail === 1 ? 6 : 3;
  for (let i = 0; i < n; i++) {
    const a = (TAU * (i + rng.spread(0.35))) / n;
    const young = i % 3 === 0;
    const reach = o.reach * rng.range(0.85, 1.1) * (young ? 0.78 : 1);
    const p = archPath(
      top,
      a,
      reach,
      reach * (young ? 0.62 : 0.32) * rng.range(0.8, 1.2),
      reach * (young ? 0.25 : 0.55),
      seg,
    );
    const s = rng.range(0.82, 1);
    if (o.twigs) {
      addRibbon(b, p, {
        ...{
          cell: i % 2 ? 1 : 0,
          width: o.reach * 0.42,
          fold: 0.75,
          mat: 1,
          out: [Math.cos(a), Math.sin(a), 0],
        },
        ...{ root: [0.6 * s, 0.66 * s, 0.6 * s], tip: [s, s, 0.9 * s] },
      });
      continue;
    }
    addFrond(b, p, (t) => o.reach * 0.27 * Math.sin(Math.PI * clampNum(0.12 + t * 0.84, 0, 1)), 1, {
      root: [0.5 * s, 0.6 * s, 0.5 * s],
      tip: [s, s, 0.82 * s],
      sweep: 0.7,
      droop: 0.55,
      share: 0.8,
    });
  }
  if (o.detail === 0)
    for (let i = 0; i < 4; i++) {
      const a = (TAU * i) / 4 + rng.spread(0.4);
      addIcoSphere(
        b,
        [top[0] + Math.cos(a) * 0.16, top[1] + Math.sin(a) * 0.16, top[2] - 0.12],
        [0.13, 0.13, 0.15],
        2,
        {
          mat: 3,
          smooth: true,
        },
      );
    }
  return b;
}

/** Slots of a jungle giant: bark, leaf, snow (unused), vine. A tall trunk on root fins under an umbrella. */
export function buildGiant(o: {
  height: number;
  radius: number;
  detail: Detail;
  seed: number;
  twigs?: LeafSpecies;
}): Shape {
  const b = buildBroadleaf({
    height: o.height,
    radius: o.radius,
    crown: 0.68,
    trunk: 0.16 + o.height * 0.021,
    leaves: 1,
    habit: 'FLAT',
    detail: o.detail,
    seed: o.seed,
    twigs: o.twigs,
  });
  if (o.detail === 2) return b;
  const rng = new Rng(o.seed, 0x6a67);
  const r0 = 0.16 + o.height * 0.021;
  const fins = o.detail === 0 ? 5 : 3;
  for (let i = 0; i < fins; i++) {
    const a = (TAU * (i + rng.spread(0.25))) / fins;
    const reach = r0 * rng.range(3, 4.6);
    const h = r0 * rng.range(4.2, 6.5);
    const wob = rng.spread(0.35);
    const start = b.vertexCount;
    const P = (d: number, z: number, side: number): Vec3 => {
      const bend = a + wob * (d / reach);
      const w = side * r0 * 0.16 * (1 - (0.5 * d) / reach);
      return [Math.cos(bend) * d - Math.sin(bend) * w, Math.sin(bend) * d + Math.cos(bend) * w, z];
    };
    const steps = o.detail === 0 ? 5 : 3;
    const row = (side: number) =>
      Array.from({ length: steps + 1 }, (_, k) => {
        const t = k / steps;
        const d = r0 * 0.5 + (reach - r0 * 0.5) * t;
        return [b.vert(P(d, -0.1, side)), b.vert(P(d, h * Math.pow(1 - t, 1.9) + 0.04, side))];
      });
    const L = row(-1);
    const R = row(1);
    for (let k = 0; k < steps; k++) {
      b.face([L[k][0], L[k][1], L[k + 1][1], L[k + 1][0]], 0, true);
      b.face([R[k][0], R[k + 1][0], R[k + 1][1], R[k][1]], 0, true);
      b.face([L[k][1], R[k][1], R[k + 1][1], L[k + 1][1]], 0, false);
    }
    b.face([L[steps][0], L[steps][1], R[steps][1], R[steps][0]], 0, false);
    b.paint(start, (p) => 0.6 + 0.4 * smoothstep(0, h * 0.6, p[2]));
  }
  if (o.detail === 0)
    for (let i = 0; i < 6; i++) {
      // lianas hang from the umbrella
      const a = rng.range(0, TAU);
      const d = o.radius * rng.range(0.35, 0.85);
      const z = o.height * 0.74;
      const len = o.height * rng.range(0.22, 0.52);
      const start = b.vertexCount;
      const sway = rng.range(0.1, 0.5);
      const line: Vec3[] = [];
      for (let k = 0; k <= 5; k++)
        line.push([
          Math.cos(a) * d + Math.sin(k * 1.3 + i) * sway * 0.3,
          Math.sin(a) * d + Math.cos(k * 1.1 + i) * sway * 0.3,
          z - (len * k) / 5,
        ]);
      addTube(b, line, 0.025, 3, { mat: 3, smooth: true, caps: false });
      b.paint(start, () => 0.8);
      for (let k = 1; k < 9; k++) {
        const c = mix(
          line[Math.floor((k * 5) / 9)],
          line[Math.floor((k * 5) / 9) + 1] ?? line[5],
          ((k * 5) / 9) % 1,
        );
        const h = rng.range(0, TAU);
        if (o.twigs) {
          addCard(b, {
            ...{ cell: k % 2 ? 1 : 0, foot: c, dir: [Math.cos(h) * 0.45, Math.sin(h) * 0.45, -0.89], side: [-Math.sin(h), Math.cos(h), 0] }, // prettier-ignore
            ...{ length: 0.5, width: 0.25, droop: 0, cuts: 1, normal: [Math.cos(h) * 0.9, Math.sin(h) * 0.9, 0.43], mat: 1 }, // prettier-ignore
            ...{ root: [0.7, 0.72, 0.7], tip: [0.95, 1, 0.9], mirrored: k % 4 > 1 },
          });
          continue;
        }
        const q = 0.2;
        const e: Vec3 = [Math.cos(h) * q, Math.sin(h) * q, -q * 0.5];
        const f: Vec3 = [-Math.sin(h) * q * 0.4, Math.cos(h) * q * 0.4, -q * 0.3];
        b.tint(0.9, 1, 0.8);
        b.face(
          [
            b.vert(c),
            b.vert(add(c, add(scale(e, 0.6), f))),
            b.vert(add(c, scale(e, 1.3))),
            b.vert(add(c, sub(scale(e, 0.6), f))),
          ],
          1,
          false,
        );
        b.tint(1);
      }
    }
  return b;
}

/** Slots of a plant with big leaves (banana, taro): stem, broad. */
export function buildBroadPlant(o: {
  height: number;
  leaves: number;
  width: number;
  detail: Detail;
  seed: number;
}): Shape {
  const rng = new Rng(o.seed, 0x6270);
  const b = new Shape();
  const turn = rng.range(0, TAU);
  const n = o.detail === 0 ? o.leaves : Math.max(4, Math.round(o.leaves * 0.7));
  const seg = o.detail === 0 ? 7 : 3;
  for (let i = 0; i < n; i++) {
    const a = turn + i * 2.4 + rng.spread(0.2);
    const t = i / n;
    const len = o.height * rng.range(0.62, 0.85) * (1 - 0.25 * t);
    const base: Vec3 = [Math.cos(a) * 0.04, Math.sin(a) * 0.04, 0];
    const knee: Vec3 = [Math.cos(a) * len * 0.16, Math.sin(a) * len * 0.16, o.height * (0.28 + 0.4 * t)];
    const r = 0.012 + o.height * 0.009;
    const st = b.vertexCount;
    addTube(b, [base, mix(base, knee, 0.55), knee], (q) => r * (1.3 - q * 0.35), o.detail === 0 ? 5 : 3, {
      mat: 0,
      smooth: true,
      caps: false,
    });
    b.ground(st, 0.55, 0, o.height * 0.4);
    const path = archPath(knee, a, len * 0.75, len * (0.34 + 0.32 * t), len * 0.42, seg);
    const s = rng.range(0.8, 1);
    addLeafBlade(
      b,
      path,
      (u) => o.width * 0.5 * Math.pow(Math.sin(Math.PI * clampNum(0.1 + u * 0.9, 0, 1)), 0.7),
      1,
      {
        root: [0.52 * s, 0.6 * s, 0.56 * s],
        tip: [s, s, 0.84 * s],
        fold: 0.4,
        notch: o.detail === 0 ? 0.13 : 0,
      },
    );
  }
  return b;
}

export interface FlowerOptions {
  /** Radius of the patch (m). */
  radius: number;
  height: number;
  count: number;
  /** DAISY open discs, BELL hanging bells, SPIKE tall spires, POPPY cups. */
  form: 'DAISY' | 'BELL' | 'SPIKE' | 'POPPY';
  detail: Detail;
  seed: number;
}

/** Slots of a patch of flowers: stem, petal, heart. */
export function buildFlowers(o: FlowerOptions): Shape {
  const rng = new Rng(o.seed, 0x666c);
  const b = new Shape();
  for (let i = 0; i < o.count; i++) {
    const a = i * 2.39996 + rng.spread(0.5);
    const r = o.radius * Math.sqrt((i + 0.5) / o.count) * rng.range(0.85, 1.1);
    const x = Math.cos(a) * r;
    const y = Math.sin(a) * r;
    const h = o.height * rng.range(0.7, 1.15);
    const lean = rng.range(0.03, 0.2) * h;
    const la = rng.range(0, TAU);
    const top: Vec3 = [x + Math.cos(la) * lean, y + Math.sin(la) * lean, h];
    const w = 0.004 + o.height * 0.012;
    b.tint(0.5, 0.55, 0.5);
    const v0 = b.vert([x - w, y, -0.02]);
    const v1 = b.vert([x + w, y, -0.02]);
    b.tint(0.9);
    b.face([v0, v1, b.vert(add(top, [w * 0.5, 0, 0])), b.vert(add(top, [-w * 0.5, 0, 0]))], 0, false);
    // two leaves at the foot of the stem
    if (o.detail === 0)
      for (const s of [0, 2.6]) {
        const q = la + s;
        const l = h * 0.42;
        b.tint(0.5, 0.58, 0.5);
        const f = b.vert([x, y, 0]);
        b.tint(0.95, 1, 0.85);
        const u = b.vert([x + Math.cos(q) * l, y + Math.sin(q) * l, l * 0.45]);
        const c1 = b.vert([x + Math.cos(q - 0.3) * l * 0.5, y + Math.sin(q - 0.3) * l * 0.5, l * 0.42]);
        const c2 = b.vert([x + Math.cos(q + 0.3) * l * 0.5, y + Math.sin(q + 0.3) * l * 0.5, l * 0.42]);
        b.face([f, c1, u, c2], 0, false);
      }
    const size = o.height * 0.19 * rng.range(0.8, 1.2) * (o.detail === 0 ? 1 : 1.35);
    const s = rng.range(0.84, 1);
    if (o.form === 'SPIKE') {
      const n = o.detail === 0 ? 7 : 4;
      for (let k = 0; k < n; k++) {
        const z = h * (0.62 + (0.44 * k) / n);
        const e = size * 0.62 * (1 - (0.7 * k) / n);
        const start = b.vertexCount;
        b.tint(s * (0.72 + (0.28 * k) / n));
        const ring = [0, 1, 2, 3].map((q) =>
          b.vert([top[0] + Math.cos(q * 1.571 + k) * e, top[1] + Math.sin(q * 1.571 + k) * e, z]),
        );
        const up = b.vert([top[0], top[1], z + h * 0.09]);
        for (let q = 0; q < 4; q++) b.face([ring[q], ring[(q + 1) % 4], up], 1, false);
        void start;
      }
      continue;
    }
    const petals = o.form === 'DAISY' ? (o.detail === 0 ? 7 : 5) : o.form === 'POPPY' ? 5 : 5;
    const face = normalize3([Math.cos(la) * 0.45, Math.sin(la) * 0.45 - 0.35, 1]);
    const e1 = normalize3(cross3(face, [0.3, 1, 0.1]));
    const e2 = cross3(face, e1);
    const cup = o.form === 'DAISY' ? 0.12 : o.form === 'POPPY' ? 0.62 : -1.1;
    b.tint(s * 0.72);
    const hub = b.vert(o.form === 'BELL' ? add(top, scale(face, size * 0.4)) : top);
    b.tint(s);
    const rim: number[] = [];
    for (let k = 0; k < petals * 2; k++) {
      const q = (TAU * k) / (petals * 2);
      const d = size * (k % 2 ? 0.5 : 1) * (o.form === 'POPPY' ? 0.9 : 1) * (o.form === 'BELL' ? 0.6 : 1);
      rim.push(
        b.vert(
          add(
            top,
            add(
              add(scale(e1, Math.cos(q) * d), scale(e2, Math.sin(q) * d)),
              scale(face, size * cup * (k % 2 ? 0.6 : 1)),
            ),
          ),
        ),
      );
    }
    for (let k = 0; k < rim.length; k++) b.face([hub, rim[k], rim[(k + 1) % rim.length]], 1, false);
    if (o.form !== 'BELL') {
      b.tint(1);
      const c = add(top, scale(face, size * 0.16));
      const hh = [0, 1, 2, 3].map((k) =>
        b.vert(
          add(
            c,
            add(scale(e1, Math.cos(k * 1.571) * size * 0.26), scale(e2, Math.sin(k * 1.571) * size * 0.26)),
          ),
        ),
      );
      const t = b.vert(add(c, scale(face, size * 0.16)));
      for (let k = 0; k < 4; k++) b.face([hh[k], hh[(k + 1) % 4], t], 2, false);
    }
  }
  b.tint(1);
  return b;
}

const HABITS = ['ROUND', 'TALL', 'FLAT'] as const;

/** The plants of the catalogue. */
export const PLANT_PROPS: readonly SetPropDef[] = [
  prop({
    id: 'tall_grass',
    sway: 0.42,
    name: 'Tall Grass',
    category: 'PLANTS',
    description: 'A sheaf of grass that reaches to the hips, its blades bent over, with feathery heads',
    params: {
      height: metres(0.3, 2.4, 1.05, 'Height'),
      radius: metres(0.1, 1.2, 0.34, 'Radius of the tuft'),
      blades: count(4, 120, 46, 'Blades'),
      heads: count(0, 30, 5, 'Feathery heads'),
      lean: share(0.15, 'How much all of it leans to +X, as grass at the sea does'),
      detail: detail(),
      seed: seed(),
    },
    slots: ['grass', 'seed'],
    crease: 3,
    build: (p) => buildTallGrass(p as Parameters<typeof buildTallGrass>[0]),
  }),
  prop({
    id: 'conifer',
    sway: 0.025,
    name: 'Conifer',
    category: 'PLANTS',
    description: 'Spruce or pine with hanging tiers of branches; age makes it ragged, snow lies on it',
    params: {
      height: metres(0.4, 40, 10, 'Height'),
      radius: metres(0.15, 10, 2.1, 'Radius of the lowest branches'),
      crown: share(0.16, 'Height of the lowest branches as a share of the height'),
      snow: share(0, 'Share of the branches that hold snow'),
      age: share(0.3, 'How ragged it is'),
      detail: detail(),
      seed: seed(),
      twigs: twigs(),
    },
    slots: ['bark', 'needle', 'snow'],
    build: buildConifer,
  }),
  prop({
    id: 'broadleaf',
    sway: 0.035,
    name: 'Broadleaf Tree',
    category: 'PLANTS',
    description: 'Tree with a leafy crown on branches: round (oak, lime), tall (poplar) or flat (umbrella)',
    params: {
      height: metres(0.8, 40, 8, 'Height'),
      radius: metres(0.3, 14, 3, 'Radius of the crown'),
      crown: share(0.32, 'Height of the lowest leaves as a share of the height'),
      trunk: metres(0.03, 2, 0.24, 'Radius of the trunk at its foot'),
      leaves: share(1, 'How full the crown is; 0: bare branches'),
      habit: choice(HABITS, 'ROUND', 'Shape of the crown'),
      snow: share(0, 'Share of the leaves that hold snow'),
      detail: detail(),
      seed: seed(),
      twigs: twigs(),
    },
    slots: ['bark', 'leaf', 'snow'],
    build: buildBroadleaf,
  }),
  prop({
    id: 'birch',
    sway: 0.05,
    name: 'Birch',
    category: 'PLANTS',
    description: 'Slender white trunk with dark scars and an airy hanging crown',
    params: {
      height: metres(1, 25, 9, 'Height'),
      radius: metres(0.3, 5, 1.6, 'Radius of the crown'),
      crown: share(0.36, 'Height of the lowest leaves as a share of the height'),
      leaves: share(1, 'How full the crown is; 0: bare branches'),
      detail: detail(),
      seed: seed(),
      twigs: twigs(),
    },
    slots: ['bark_b', 'leaf', 'mark'],
    build: buildBirch,
  }),
  prop({
    id: 'palm',
    sway: 0.06,
    name: 'Palm',
    category: 'PLANTS',
    description: 'Leaning ringed trunk with a head of feathered fronds',
    params: {
      height: metres(1, 20, 7, 'Height of the trunk'),
      reach: metres(0.5, 6, 2.6, 'Length of the fronds'),
      fronds: count(5, 30, 13, 'Number of fronds'),
      lean: share(0.2, 'How far it leans, as a share of its height'),
      detail: detail(),
      seed: seed(),
      twigs: twigs(),
    },
    slots: ['bark', 'broad', 'snow', 'wood_b'],
    build: buildPalm,
  }),
  prop({
    id: 'giant',
    name: 'Jungle Giant',
    category: 'PLANTS',
    description: 'Tall rainforest tree on root fins under a flat crown, with lianas',
    params: {
      height: metres(5, 45, 16, 'Height'),
      radius: metres(1, 16, 5, 'Radius of the crown'),
      detail: detail(),
      seed: seed(),
      twigs: twigs(),
    },
    slots: ['bark', 'leaf', 'snow', 'vine'],
    build: buildGiant,
  }),
  prop({
    id: 'bush',
    sway: 0.06,
    name: 'Bush',
    category: 'PLANTS',
    description: 'Leafy shrub, with berries or snow if wanted',
    params: {
      size: metres(0.2, 6, 1.4, 'Width'),
      height: metres(0.15, 4, 1, 'Height'),
      berries: share(0, 'How many berries it bears'),
      snow: share(0, 'Share of the leaves that hold snow'),
      detail: detail(),
      seed: seed(),
      twigs: twigs(),
    },
    slots: ['bark', 'leaf_b', 'snow', 'berry'],
    build: buildBush,
  }),
  prop({
    id: 'fern',
    sway: 0.12,
    name: 'Fern',
    category: 'PLANTS',
    description: 'Rosette of arching fronds',
    params: {
      size: metres(0.2, 4, 1, 'Width'),
      fronds: count(4, 24, 11, 'Number of fronds'),
      detail: detail(),
      seed: seed(),
      twigs: twigs(),
    },
    slots: ['fern'],
    build: buildFern,
  }),
  prop({
    id: 'broad_plant',
    sway: 0.1,
    name: 'Broad-leaved Plant',
    category: 'PLANTS',
    description: 'Banana- or taro-like plant with big folded leaves',
    params: {
      height: metres(0.2, 5, 1.6, 'Height'),
      leaves: count(3, 20, 9, 'Number of leaves'),
      width: metres(0.05, 1.5, 0.5, 'Width of a leaf'),
      detail: detail(),
      seed: seed(),
    },
    slots: ['fern', 'broad'],
    build: buildBroadPlant,
  }),
  prop({
    id: 'grass',
    sway: 0.3,
    name: 'Grass Tuft',
    category: 'PLANTS',
    description: 'Patch of bent blades, with dry seed stalks if wanted',
    params: {
      radius: metres(0.05, 2, 0.5, 'Radius of the patch'),
      height: metres(0.05, 2, 0.35, 'Height of the blades'),
      blades: count(3, 200, 30, 'Number of blades'),
      width: metres(0.004, 0.2, 0.028, 'Width of a blade'),
      stalks: count(0, 20, 0, 'Number of seed stalks'),
      detail: detail(),
      seed: seed(),
    },
    slots: ['grass', 'seed'],
    build: buildGrass,
  }),
  prop({
    id: 'flowers',
    sway: 0.32,
    name: 'Flowers',
    category: 'PLANTS',
    description: 'Patch of flowers: daisies, poppies, bells or tall spikes',
    params: {
      radius: metres(0.05, 2, 0.45, 'Radius of the patch'),
      height: metres(0.08, 2, 0.36, 'Height'),
      count: count(1, 80, 11, 'Number of flowers'),
      form: choice(['DAISY', 'BELL', 'SPIKE', 'POPPY'] as const, 'DAISY', 'Kind of flower'),
      detail: detail(),
      seed: seed(),
    },
    slots: ['grass', 'petal', 'heart'],
    build: buildFlowers,
  }),
];
