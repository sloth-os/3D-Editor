import type { WorldSettings } from '../../doc/types';
import type { Vec2 } from '../../math/types';
import { sunDirection } from '../../render/sky';
import { clampNum, smoothstep } from '../../generate/builder';
import { GradientNoise } from '../../generate/noise';
import type { Planner } from '../planner';
import { dist, lineAt, lineLength, type Site } from '../site';
import type { SetPiece, SetPlan } from '../types';
import { r2 } from './define';
import type { SetLight } from './light';

/*
 * What sets in open country share: grass and flowers that are densest where cameras and actors stand,
 * fences that follow the land, water with a shore, mountains on the horizon.
 */

/** 1 near a camera or a mark, falling to 0 with the distance. */
export function nearness(pl: Planner, reach: number): (x: number, y: number) => number {
  const at = pl.spots.map((s): [number, number, number] => {
    // in front of a camera more than behind it
    if (s.kind === 'camera' && s.look) {
      const d = dist([s.at[0], s.at[1]], [s.look[0], s.look[1]]) || 1;
      const k = Math.min(reach * 0.55, d * 0.4) / d;
      return [s.at[0] + (s.look[0] - s.at[0]) * k, s.at[1] + (s.look[1] - s.at[1]) * k, 1];
    }
    return [s.at[0], s.at[1], 0.6];
  });
  return (x, y) =>
    at.reduce(
      (m, [a, b, w]) => Math.max(m, w * Math.exp(-(((x - a) ** 2 + (y - b) ** 2) / (reach * reach)))),
      0,
    );
}

/** A slow function of the place, looked up in cells of `step` metres. */
export function coarse(f: (x: number, y: number) => number, step: number): (x: number, y: number) => number {
  const known = new Map<number, number>();
  return (x, y) => {
    const [i, j] = [Math.round(x / step), Math.round(y / step)];
    const key = i * 65537 + j;
    let v = known.get(key);
    if (v === undefined) known.set(key, (v = f(i * step, j * step)));
    return v;
  };
}

export interface GrasslandOptions {
  /** Height of the grass (m). */
  height: number;
  /** How thick it stands: 1 as usual. */
  density: number;
  /** Where it grows, 0..1. */
  lush: (x: number, y: number) => number;
  /** 0..1: how many flowers. */
  flowers: number;
  forms: readonly { form: 'DAISY' | 'BELL' | 'SPIKE' | 'POPPY'; token?: string; label: string }[];
  /** Share of the tufts with dry seed heads. */
  seeds: number;
}

/** Grass in tufts, a turf under it, and flowers in drifts. */
export function grassland(pl: Planner, options: GrasslandOptions): void {
  const o = { ...options, lush: coarse(options.lush, 0.45) };
  const site = pl.site!;
  const [hx, hy] = site.half;
  const near = nearness(pl, 9);
  const h = o.height;
  const low = (x: number, y: number, r: number, t: number): boolean => site.free(x, y, r, t, { way: 0.06 });
  const tufts = site.strew({
    salt: 143,
    half: [hx * 1.1, hy * 1.1],
    spacing: 0.44,
    density: (x, y, luck) => {
      const close = o.density * (0.1 + 0.9 * near(x, y));
      if (close < luck) return 0;
      const thick = close * o.lush(x, y);
      return thick < luck ? 0 : thick * (0.4 + 0.6 * smoothstep(0.3, 0.6, site.patch(x, y, 3.2, 9)));
    },
    accept: (x, y) => low(x, y, 0.16, h),
    max: 4200,
  });
  pl.scatterMix(
    'grass',
    [0, 1, 2, 3].map((v) => ({
      model: 'grass',
      params: {
        radius: 0.42,
        height: r2(h * [0.85, 1.05, 0.68, 1.25][v]),
        blades: 32,
        width: 0.026,
        stalks: v === 3 || (v === 1 && o.seeds > 0.5) ? 2 + Math.round(5 * o.seeds) : 0,
        seed: 5 + v,
        detail: v === 0 ? 0 : 1,
      },
    })),
    tufts,
    { label: 'Grass', size: 1.15, size_random: 0.45, sink: 0.02 },
  );
  const turf = site.strew({
    salt: 149,
    half: [hx, hy],
    spacing: 0.6,
    density: (x, y) => clampNum(o.lush(x, y) * 1.4, 0, 1) * (0.12 + 0.88 * near(x, y)),
    accept: (x, y) => low(x, y, 0.1, 0.14),
    max: 2600,
  });
  pl.scatterMix(
    'turf',
    [0, 1].map((v) => ({
      model: 'grass',
      params: {
        radius: 0.55,
        height: r2(Math.min(0.15, h * 0.5)),
        blades: 34,
        width: 0.03,
        seed: 15 + v,
        detail: 1,
      },
    })),
    turf,
    { label: 'Turf', size: 1.1, size_random: 0.3, sink: 0.01 },
  );
  // farther off: few, broad tufts that break up the slopes
  const far = site.strew({
    salt: 151,
    half: [hx * 2.2, hy * 2.2],
    spacing: 1.9,
    density: (x, y) => o.density * o.lush(x, y) * (1 - near(x, y)) * 0.85,
    accept: (x, y) => low(x, y, 0.5, h),
    max: 1500,
  });
  pl.scatterMix(
    'far_grass',
    [0, 1].map((v) => ({
      model: 'grass',
      params: {
        radius: 1.1,
        height: r2(h * 1.15),
        blades: 40,
        width: 0.06,
        stalks: 0,
        seed: 25 + v,
        detail: 2,
      },
    })),
    far,
    { label: 'Far Grass', size: 1.1, size_random: 0.4, sink: 0.03 },
  );
  if (o.flowers <= 0) return;
  o.forms.forEach((f, i) => {
    const bloom = (x: number, y: number): number =>
      smoothstep(0.74 - 0.42 * o.flowers, 0.92 - 0.36 * o.flowers, site.patch(x, y, 6.5, 20 + i));
    const count = Math.round(70 + 300 * o.flowers);
    const drift = site.strew({
      salt: 160 + i,
      half: [hx * 1.05, hy * 1.05],
      spacing: 0.62,
      density: (x, y) => bloom(x, y) * o.lush(x, y) * (0.12 + 0.88 * near(x, y)) * (0.35 + 0.65 * o.flowers),
      accept: (x, y) => low(x, y, 0.3, h * 1.1),
      max: count,
    });
    pl.scatter(
      'flowers',
      'flowers',
      {
        radius: 0.42,
        height: r2(f.form === 'SPIKE' ? h * 1.7 + 0.12 : h * 1.15 + 0.06),
        count: 9,
        form: f.form,
        seed: 7 + i,
        detail: 0,
      },
      drift,
      { label: f.label, size: 1.1, size_random: 0.35, tokens: f.token ? { petal: f.token } : undefined },
    );
    const wide = site.strew({
      salt: 170 + i,
      half: [hx * 1.9, hy * 1.9],
      spacing: 1.5,
      density: (x, y) => bloom(x, y) * o.lush(x, y) * o.flowers * (1 - near(x, y)),
      accept: (x, y) => low(x, y, 0.4, h * 1.1),
      max: Math.round(90 + 330 * o.flowers),
    });
    pl.scatter(
      'far_flowers',
      'flowers',
      { radius: 1, height: r2(h * 1.25 + 0.06), count: 16, form: f.form, seed: 17 + i, detail: 2 },
      wide,
      {
        label: `Far ${f.label}`,
        size: 1.15,
        size_random: 0.35,
        tokens: f.token ? { petal: f.token } : undefined,
      },
    );
  });
}

/** A fence along a line, piece by piece, each leaning with the land; it leaves ways and marks open. */
export function fence(
  pl: Planner,
  o: {
    key: string;
    label: string;
    line: readonly Vec2[];
    kind: 'RAIL' | 'STONE' | 'PICKET';
    age: number;
    snow: number;
    open?: (x: number, y: number) => boolean;
  },
): SetPiece[] {
  const site = pl.site!;
  const total = lineLength(o.line);
  const step = o.kind === 'STONE' ? 2.4 : o.kind === 'PICKET' ? 3 : 4;
  const n = Math.max(1, Math.round(total / step));
  const out: SetPiece[] = [];
  // looked at before the first piece stands, or every piece would keep the next one away
  const open = Array.from({ length: n }, (_, i) => {
    const a = lineAt(o.line, i / n).p;
    const c = lineAt(o.line, (i + 1) / n).p;
    return [0.05, 0.25, 0.5, 0.75, 0.95].every((t) => {
      const q: Vec2 = [a[0] + (c[0] - a[0]) * t, a[1] + (c[1] - a[1]) * t];
      return (
        (!o.open || o.open(q[0], q[1])) &&
        site.toWay(q[0], q[1]) > 0.35 &&
        site.free(q[0], q[1], 0.18, 1, { views: false, way: 0.1, gap: 0.05 })
      );
    });
  });
  for (let i = 0; i < n; i++) {
    const a = lineAt(o.line, i / n).p;
    const c = lineAt(o.line, (i + 1) / n).p;
    const m: Vec2 = [(a[0] + c[0]) / 2, (a[1] + c[1]) / 2];
    const l = dist(a, c);
    if (!open[i]) continue;
    const [za, zc] = [site.height(a[0], a[1]), site.height(c[0], c[1])];
    const yaw = Math.atan2(c[1] - a[1], c[0] - a[0]);
    const model = { RAIL: 'rail_fence', STONE: 'stone_wall', PICKET: 'picket_fence' }[o.kind];
    const seed = 1 + (i % 4);
    const length = r2(Math.ceil(l * 10) / 10 + (o.kind === 'STONE' ? 0.12 : 0));
    const params =
      o.kind === 'RAIL'
        ? {
            length,
            height: 1.05,
            rails: 2 + (o.age < 0.5 ? 1 : 0),
            age: r2(o.age),
            gap: r2(Math.max(0, o.age - 0.35) * 0.35),
            seed,
          }
        : o.kind === 'STONE'
          ? { length, height: 0.82, age: r2(o.age), snow: o.snow, seed }
          : { length, height: 0.95, age: r2(o.age * 0.7), seed };
    const mid = Math.min((za + zc) / 2, site.height(m[0], m[1]));
    out.push(
      pl.put(o.key, model, params, m[0], m[1], {
        label: o.label,
        layer: 'structures',
        yaw,
        z: mid - (o.kind === 'STONE' ? 0.08 : 0.02),
        tilt: [0, -Math.atan2(zc - za, l)],
        solid: { half: [l / 2, 0.22] },
        height: 1,
      }),
    );
  }
  return out;
}

/** Still water: a disc or ellipse at a level, darker in its middle; the land has to lie lower there. */
export function lake(
  pl: Planner,
  o: { key: string; label: string; at: Vec2; half: Vec2; yaw?: number; level: number },
): void {
  const rings = 8;
  const n = 48;
  const positions: number[] = [o.at[0], o.at[1], o.level];
  const shades: number[] = [0.6, 0.6, 0.6];
  const faces: number[][] = [];
  const noise = new GradientNoise(pl.rng(0x6c61).int(0, 1 << 20));
  const [cs, sn] = [Math.cos(o.yaw ?? 0), Math.sin(o.yaw ?? 0)];
  for (let j = 1; j <= rings; j++)
    for (let i = 0; i < n; i++) {
      const a = (Math.PI * 2 * i) / n;
      const [u, v] = [(Math.cos(a) * o.half[0] * j) / rings, (Math.sin(a) * o.half[1] * j) / rings];
      const [x, y] = [o.at[0] + u * cs - v * sn, o.at[1] + u * sn + v * cs];
      positions.push(x, y, o.level + 0.006 * noise.noise3(x * 0.9, y * 0.9, 1));
      const s = clampNum(
        0.6 + 0.4 * smoothstep(0.45, 1, j / rings) + 0.08 * noise.noise3(x * 0.25, y * 0.6, 4),
        0,
        1,
      );
      shades.push(s, s, s);
    }
  for (let i = 0; i < n; i++) faces.push([0, 1 + i, 1 + ((i + 1) % n)]);
  for (let j = 1; j < rings; j++)
    for (let i = 0; i < n; i++) {
      const [a, b] = [1 + (j - 1) * n, 1 + j * n];
      const k = (i + 1) % n;
      faces.push([a + i, b + i, b + k, a + k]);
    }
  const key = pl.key(o.key);
  pl.waters.push({ key, level: o.level });
  pl.surfaces.push({
    key,
    label: o.label,
    layer: 'ground',
    positions,
    faces,
    face_slots: faces.map(() => 0),
    slots: ['water'],
    shades,
    smooth: true,
  });
}

/** Things at the edge of water: stones and reeds. `edge` gives the distance to the shore line. */
export function shore(
  pl: Planner,
  o: {
    edge: (x: number, y: number) => number;
    mid: Vec2;
    half: Vec2;
    reeds: number;
    stones: number;
    winter: boolean;
  },
): void {
  const site = pl.site!;
  const stones = site.strew({
    salt: 181,
    mid: o.mid,
    half: o.half,
    spacing: 0.9,
    density: (x, y) => {
      const d = o.edge(x, y);
      return d > -0.5 && d < 0.9 ? o.stones * (0.2 + 0.6 * smoothstep(0.4, 0.7, site.patch(x, y, 4, 16))) : 0;
    },
    accept: (x, y) => site.toWay(x, y, ['path', 'road']) > 0.6 && site.free(x, y, 0, 0.3, { way: -9 }),
    max: 240,
  });
  pl.scatterMix(
    'shore_stones',
    [0, 1, 2].map((v) => ({
      model: 'rock_group',
      params: {
        size: [0.62, 0.42, 0.95][v],
        cuts: 0.2,
        moss: o.winter ? 0 : 0.3,
        snow: o.winter ? 0.6 : 0,
        seed: 6 + v,
        detail: 2,
      },
    })),
    stones,
    { label: 'Shore Stones', size: 1.1, size_random: 0.6, sink: 0.05 },
  );
  if (o.reeds <= 0 || o.winter) return;
  const reeds = site.strew({
    salt: 183,
    mid: o.mid,
    half: o.half,
    spacing: 0.7,
    density: (x, y) => {
      const d = o.edge(x, y);
      return d > -0.55 && d < 0.25 ? o.reeds * smoothstep(0.42, 0.62, site.patch(x, y, 5, 15)) : 0;
    },
    accept: (x, y) => site.toWay(x, y, ['path', 'road']) > 1.2 && site.free(x, y, 0.2, 1, { way: -9 }),
    max: 130,
  });
  pl.scatterMix(
    'reeds',
    [0, 1].map((v) => ({ model: 'reeds', params: { radius: 0.34, height: 1.15, count: 20, seed: 1 + v } })),
    reeds,
    { label: 'Reeds', size: 1.05, size_random: 0.4 },
  );
}

/** Trees of a wood in the distance, as instances; `where` gives how thick they stand. */
export function woods(
  pl: Planner,
  o: {
    key: string;
    label: string;
    salt: number;
    half: Vec2;
    spacing: number;
    max: number;
    size: number;
    where: (x: number, y: number) => number;
    trees: readonly {
      model: string;
      params: Record<string, unknown>;
      tokens?: Record<string, string>;
      size?: number;
    }[];
    layer?: 'scatter' | 'backdrop';
  },
): void {
  const site = pl.site!;
  const points = site.strew({
    salt: o.salt,
    half: o.half,
    spacing: o.spacing,
    density: o.where,
    accept: (x, y) =>
      Math.max(Math.abs(x) / site.half[0], Math.abs(y) / site.half[1]) > 1.02 &&
      site.free(x, y, 0.8, 8, { way: 1.4, crown: 2 }),
    max: o.max,
  });
  pl.scatterMix(o.key, o.trees, points, {
    label: o.label,
    size: o.size,
    size_random: 0.32,
    sink: 0.25,
    foot: 0.4,
    layer: o.layer ?? 'backdrop',
  });
}

/**
 * Mountains behind the set: a piece of land in a ring about it, with ridges that run down from peaks,
 * rock on what is steep, snow on what is high, dark woods on the feet.
 */
export function mountains(
  pl: Planner,
  o: {
    key: string;
    label: string;
    salt: number;
    from: number;
    to: number;
    /** Middle and half of the arc, radians about Z from +Y towards +X. */
    arc: readonly [number, number];
    height: number;
    /** Where the highest peak stands (radians), and how much it towers. */
    peak: number;
    /** Where the range sinks to a saddle (radians), over which a low sun looks into the land. */
    saddle?: number;
    snow: number;
    sharp: number;
    wood: 'needle_b' | 'far' | 'ground';
    /** Steps around and across. */
    mesh?: readonly [number, number];
  },
): void {
  const noise = new GradientNoise(pl.rng(o.salt).int(0, 1 << 20));
  const [mid, half] = o.arc;
  const mean = (o.from + o.to) / 2;
  const [n, m] = o.mesh ?? [170, 20];
  const wave = (o.to - o.from) * 0.62;
  const ridged = (x: number, y: number): number => {
    let sum = 0;
    let amp = 0.5;
    let f = 1;
    let carry = 1;
    for (let k = 0; k < 5; k++) {
      const v = (1 - Math.abs(noise.noise3(x * f, y * f, 3.1 + k * 7)) * 1.6) ** 2;
      sum += v * amp * carry;
      carry = clampNum(v * 1.5, 0, 1);
      amp *= 0.5;
      f *= 2.07;
    }
    return sum;
  };
  const positions: number[] = [];
  const zs: number[] = [];
  for (let j = 0; j <= m; j++)
    for (let i = 0; i <= n; i++) {
      const t = j / m;
      const a = mid - half + (2 * half * (i + 0.35 * Math.sin(i * 12.9898 + j * 78.233))) / n;
      const r = o.from + (o.to - o.from) * (t + (j > 0 && j < m ? 0.012 * Math.sin(i * 39.3 + j * 11.1) : 0));
      const [x, y] = [Math.sin(a) * r, Math.cos(a) * r];
      const rise = smoothstep(0, 0.62, t) * (1 - 0.35 * smoothstep(0.72, 1, t));
      const hero =
        0.62 * Math.exp(-((((a - o.peak) * mean) / (o.height * 1.1)) ** 2) - ((t - 0.62) / 0.3) ** 2);
      const end =
        smoothstep(0, 0.2, (a - mid + half) / (2 * half)) *
        smoothstep(0, 0.2, 1 - (a - mid + half) / (2 * half));
      const k = ridged(x / wave, y / wave);
      const saddle = o.saddle === undefined ? 1 : 1 - 0.8 * Math.exp(-(((a - o.saddle) / 0.3) ** 2));
      const z =
        o.height *
        saddle *
        rise *
        (0.35 + 0.65 * end) *
        (0.3 +
          0.62 *
            (k * o.sharp +
              (0.5 + 0.5 * noise.fractal(x / wave, y / wave, 9, { octaves: 3 })) * (1 - o.sharp)) +
          hero * (0.65 + 0.5 * k));
      positions.push(x, y, z - 3);
      zs.push(z);
    }
  const W = n + 1;
  const faces: number[][] = [];
  const slots: number[] = [];
  const shades = new Array<number>(positions.length).fill(1);
  const tri = (a: number, b: number, c: number): void => {
    const P = (q: number, k: number) => positions[q * 3 + k];
    const u = [P(b, 0) - P(a, 0), P(b, 1) - P(a, 1), P(b, 2) - P(a, 2)];
    const v = [P(c, 0) - P(a, 0), P(c, 1) - P(a, 1), P(c, 2) - P(a, 2)];
    const nz = u[0] * v[1] - u[1] * v[0];
    const nx = u[1] * v[2] - u[2] * v[1];
    const ny = u[2] * v[0] - u[0] * v[2];
    const up = nz / (Math.hypot(nx, ny, nz) || 1);
    const h = (zs[a] + zs[b] + zs[c]) / 3 / o.height;
    const wild = 0.1 * noise.noise3(P(a, 0) / 30, P(a, 1) / 30, 5);
    faces.push([a, b, c]);
    slots.push(h + wild > o.snow && up > 0.42 + 0.25 * (1 - h) ? 1 : h + wild < 0.24 && up > 0.5 ? 2 : 0);
  };
  for (let j = 0; j < m; j++)
    for (let i = 0; i < n; i++) {
      const a = j * W + i;
      // the diagonal that follows the ridge
      if (Math.abs(zs[a] - zs[a + W + 1]) < Math.abs(zs[a + 1] - zs[a + W])) {
        tri(a, a + 1, a + W + 1);
        tri(a, a + W + 1, a + W);
      } else {
        tri(a, a + 1, a + W);
        tri(a + 1, a + W + 1, a + W);
      }
    }
  for (let i = 0; i < zs.length; i++) {
    const s = clampNum(0.86 + 0.14 * noise.noise3(positions[i * 3] / 22, positions[i * 3 + 1] / 22, 2), 0, 1);
    shades[i * 3] = shades[i * 3 + 1] = shades[i * 3 + 2] = s;
  }
  pl.surfaces.push({
    key: pl.key(o.key),
    label: o.label,
    layer: 'backdrop',
    positions,
    faces,
    face_slots: slots,
    slots: ['cliff', 'snow', o.wood],
    shades,
    smooth: false,
  });
}

/** Darker ground around what stands on it. */
export function footShade(site: Site): (x: number, y: number) => number {
  return (x, y) => {
    let c = 1;
    for (const l of site.solids) {
      if (l.height < 1.2) continue;
      const d = Math.hypot(x - l.at[0], y - l.at[1]) - Math.max(l.half[0], l.half[1]);
      if (d < 1.6) c = Math.min(c, 0.72 + 0.28 * smoothstep(-0.8, 1.6, d));
    }
    return c;
  };
}

/** Heaps of fair weather and the heavy bank of a storm: heights over the horizon and sizes by turns, for a distance of 1. */
const FAIR = { up: [0.17, 0.3, 0.42], size: [0.16, 0.26, 0.36], flat: 13, turn: 0.35 };
const HEAVY = { up: [0.16, 0.27, 0.4, 0.56, 0.21, 0.33, 0.48], size: [0.42, 0.55, 0.7], flat: 24, turn: 0.2 };

/**
 * Clouds in the sky: heaps with a flat foot, in a ring before `arc` (radians about Z from +Y). In a storm they are
 * large and flat and lie over one another.
 */
export function clouds(
  pl: Planner,
  o: { amount: number; distance: number; arc: readonly [number, number]; salt: number; light?: SetLight },
): void {
  if (o.amount <= 0) return;
  const rng = pl.rng(o.salt);
  const storm = o.light === 'STORM';
  const like = storm ? HEAVY : FAIR;
  const n = Math.round(storm ? 14 + 16 * o.amount : 3 + 9 * o.amount);
  for (let i = 0; i < n; i++) {
    const a = o.arc[0] - o.arc[1] + (2 * o.arc[1] * (i + rng.range(0.15, 0.85))) / n;
    const d = o.distance * rng.range(0.85, 1.25);
    // the lower they stand over the horizon, the smaller they look
    const up = like.up[i % like.up.length] * rng.range(0.85, 1.15);
    const size = d * like.size[i % like.size.length] * rng.range(0.8, 1.25);
    pl.put('cloud', 'cloud', { size: 10, seed: 1 + (i % 4) }, Math.sin(a) * d, Math.cos(a) * d, {
      layer: 'backdrop',
      label: 'Cloud',
      z: d * up,
      yaw: -a + rng.spread(like.turn),
      scale: [size / 10, size / 13, size / like.flat],
    });
  }
}

/** Puts a cloud before the sun of a covered sky that has clouds: nobody sees its disc in a storm. */
export function coverSun(plan: SetPlan, light: unknown): void {
  const cloud = plan.pieces.find((p) => p.layer === 'backdrop' && p.model === 'cloud');
  if (!cloud || (light !== 'STORM' && light !== 'OVERCAST') || plan.world.environment !== 'SKY') return;
  const to = sunDirection(plan.world as WorldSettings);
  const d = Math.hypot(...cloud.at);
  const size = 0.5 * d;
  plan.pieces.push({
    ...cloud,
    key: 'cloud_99',
    at: [to[0] * d, to[1] * d, to[2] * d - 0.14 * size],
    yaw: Math.atan2(-to[0], to[1]),
    scale: [size / 10, size / 13, size / 13],
  });
}
