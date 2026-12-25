import type { Vec3 } from '../math/types';
import { blank, type Recipe, type RecipeInput } from './recipe';
import { blur, cells, clamp01, hash01, noise, sequence, smooth, stamp } from './tile';

/* Cloth, leather, fur and metal: what people wear and hold. */

/** Threads over and under each other. `twill`: diagonal ribs instead of a plain weave. */
function woven(o: RecipeInput, k: { threads: number; twill: boolean; slub: number; rough: number }) {
  const { n, seed } = o;
  const s = blank(o, k.rough);
  const t = k.threads;
  const pull = noise(n, { cells: 7, octaves: 3, seed: seed + 1 });
  const pull2 = noise(n, { cells: 7, octaves: 3, seed: seed + 2 });
  const fuzz = noise(n, { cells: 128, octaves: 2, gain: 0.7, seed: seed + 3 });
  const worn = noise(n, { cells: 4, octaves: 4, seed: seed + 4 });
  const [, shade, light] = o.colors as [Vec3, Vec3, Vec3];
  const wrap = (v: number) => ((v % t) + t) % t;
  for (let y = 0, i = 0; y < n; y++)
    for (let x = 0; x < n; x++, i++) {
      const u = (x / n) * t + pull[i]! * 0.35;
      const v = (y / n) * t + pull2[i]! * 0.35;
      const iu = Math.floor(u);
      const iv = Math.floor(v);
      const fu = u - iu - 0.5;
      const fv = v - iv - 0.5;
      const over = k.twill ? wrap(iu + iv) % 4 < 2 : wrap(iu + iv) % 2 === 0;
      const a = hash01(wrap(iu), 1, seed);
      const b = hash01(wrap(iv), 2, seed);
      const cu = Math.sqrt(Math.max(0, 1 - (2.1 * fu) ** 2));
      const cv = Math.sqrt(Math.max(0, 1 - (2.1 * fv) ** 2));
      const warpUp = cu * (0.62 + 0.38 * Math.cos(fv * Math.PI));
      const weftUp = cv * (0.62 + 0.38 * Math.cos(fu * Math.PI));
      const h = over ? Math.max(warpUp, weftUp * 0.42) : Math.max(weftUp, warpUp * 0.42);
      const tone = over ? a : b;
      s.height[i] = ((o.size / t) * 0.55 * h) as number;
      s.paint.mix(i, shade, 0.72 * (1 - h));
      s.paint.mul(i, 1 + (tone - 0.5) * k.slub + fuzz[i]! * 0.06);
      s.paint.mix(i, light, 0.18 * h * h + o.wear * 0.5 * smooth(0, 1.1, worn[i]!) * h);
      s.rough[i] = k.rough;
    }
  return s;
}

const CLOTH_SHADES = [
  { name: 'cloth', natural: '#7d8a92', painted: '#6f97a6' },
  { name: 'between the threads', natural: '#3f474d', painted: '#3c5463' },
  { name: 'worn', natural: '#a9b1b5', painted: '#a9c4c6' },
] as const;

const linen: Recipe = {
  label: 'Linen',
  note: 'a plain weave with uneven threads: shirts, sheets, curtains, sails, sacks; large enough to be seen',
  group: 'CLOTH',
  size: 0.3,
  colors: CLOTH_SHADES,
  blend: 0.3,
  strokes: null,
  hollow: 0.5,
  make: (o) => woven(o, { threads: o.painted ? 80 : 112, twill: false, slub: 0.2, rough: 0.92 }),
};

const denim: Recipe = {
  label: 'Twill',
  note: 'diagonal ribs: denim, work trousers, wool coats, upholstery',
  group: 'CLOTH',
  size: 0.3,
  colors: [
    { name: 'cloth', natural: '#45566e', painted: '#466b94' },
    { name: 'between the threads', natural: '#232c3a', painted: '#26395a' },
    { name: 'worn', natural: '#8f9cac', painted: '#96b3c8' },
  ],
  blend: 0.3,
  strokes: null,
  hollow: 0.5,
  make: (o) => woven(o, { threads: o.painted ? 80 : 112, twill: true, slub: 0.14, rough: 0.88 }),
};

const knit: Recipe = {
  label: 'Knitting',
  note: 'plain stitches of thick wool: sweaters, scarves, caps, blankets',
  group: 'CLOTH',
  size: 0.24,
  colors: [
    { name: 'wool', natural: '#a8564a', painted: '#c45a48' },
    { name: 'between the stitches', natural: '#4d2623', painted: '#62282b' },
    { name: 'fluff', natural: '#c98f83', painted: '#e39a80' },
  ],
  upright: true,
  blend: 0.3,
  strokes: null,
  hollow: 0.8,
  make(o) {
    const { n, seed } = o;
    const s = blank(o, 0.95);
    const across = o.painted ? 20 : 26;
    const down = o.painted ? 28 : 36;
    const pull = noise(n, { cells: 6, octaves: 2, seed: seed + 1 });
    const pull2 = noise(n, { cells: 6, octaves: 2, seed: seed + 2 });
    const fuzz = noise(n, { cells: 110, octaves: 2, gain: 0.8, seed: seed + 3 });
    const [, shade, fluff] = o.colors as [Vec3, Vec3, Vec3];
    const at = (v: number, m: number) => ((v % m) + m) % m;
    for (let y = 0, i = 0; y < n; y++)
      for (let x = 0; x < n; x++, i++) {
        const u = (x / n) * across + pull[i]! * 0.12;
        const v = (y / n) * down + pull2[i]! * 0.12;
        const iu = Math.floor(u);
        const fu = u - iu - 0.5;
        const side = fu < 0 ? -1 : 1;
        const w = Math.abs(fu) * 2;
        // the two legs of a stitch lean towards its middle and meet lower down: a chain of Vs
        const q = v + 0.95 * w;
        const iq = Math.floor(q);
        const fq = q - iq - 0.5;
        const leg = Math.sqrt(Math.max(0, 1 - (1.95 * fq) ** 2));
        const body = Math.sqrt(Math.max(0, 1 - ((w - 0.5) * 1.9) ** 2));
        const h = leg * (0.35 + 0.65 * body);
        const strand = 0.5 + 0.5 * Math.cos((fq * 3.2 + side * w * 1.6) * Math.PI * 2);
        const tone = hash01(at(iu, across) * 2 + (side > 0 ? 1 : 0), at(iq, down), seed);
        s.height[i] = (o.size / across) * (0.42 * h + 0.03 * strand * h);
        s.paint.mix(i, shade, 0.9 * (1 - smooth(0.05, 0.75, h)));
        s.paint.mul(i, 1 + (tone - 0.5) * 0.14 + (strand - 0.5) * 0.12 * h + fuzz[i]! * 0.06);
        s.paint.mix(i, fluff, 0.24 * smooth(0.6, 1, h) + 0.12 * clamp01(fuzz[i]!));
      }
    return s;
  },
};

const leather: Recipe = {
  label: 'Leather',
  note: 'grained leather with creases, lighter where it is worn',
  group: 'CLOTH',
  size: 0.4,
  colors: [
    { name: 'leather', natural: '#7c4a2d', painted: '#97562f' },
    { name: 'creases', natural: '#3a2115', painted: '#472317' },
    { name: 'worn', natural: '#ad7c52', painted: '#c78a51' },
  ],
  blend: 0.35,
  strokes: { length: 26, width: 9, stray: 0.6, vary: 0.05 },
  make(o) {
    const { n, seed } = o;
    const s = blank(o, 0.5);
    const wx = noise(n, { cells: 8, octaves: 3, seed: seed + 1 });
    const wy = noise(n, { cells: 8, octaves: 3, seed: seed + 2 });
    const pore = cells(n, { cells: 105, jitter: 1, seed: seed + 3, warp: [wx, wy, 0.4] });
    const crease = cells(n, { cells: [7, 9], jitter: 1, seed: seed + 4, warp: [wy, wx, 0.6] });
    const worn = noise(n, { cells: 4, octaves: 4, seed: seed + 5 });
    const [, dark, pale] = o.colors as [Vec3, Vec3, Vec3];
    for (let i = 0; i < s.height.length; i++) {
      const g = smooth(0, 0.32, pore.edge[i]!);
      const f = Math.exp(-crease.edge[i]! * 26) * (0.35 + 0.65 * o.wear);
      s.height[i] = 0.0005 * g - 0.0011 * f;
      s.paint.mix(i, dark, 0.4 * (1 - g) + 0.55 * f);
      s.paint.mix(i, pale, (0.15 + 0.7 * o.wear) * smooth(0.1, 1.1, worn[i]!) * g);
      s.paint.mul(i, 1 + wx[i]! * 0.06);
      s.rough[i] = 0.44 + 0.22 * (1 - g) + 0.14 * f + 0.1 * worn[i]!;
    }
    return s;
  },
};

const oilskin: Recipe = {
  label: 'Oilskin',
  note: 'waxed or rubbered cloth with soft creases and a wet sheen: rain coats, tarpaulins, boots',
  group: 'CLOTH',
  size: 0.7,
  colors: [
    { name: 'oilskin', natural: '#cf9a24', painted: '#eeb02a' },
    { name: 'creases', natural: '#8a5c16', painted: '#b8701e' },
  ],
  blend: 0.4,
  strokes: { length: 46, width: 13, stray: 0.4, vary: 0.035 },
  hollow: 0.25,
  edges: 0.4,
  make(o) {
    const { n, seed } = o;
    const s = blank(o, 0.32);
    const wx = noise(n, { cells: 4, octaves: 3, seed: seed + 1 });
    const wy = noise(n, { cells: 4, octaves: 3, seed: seed + 2 });
    const fold = noise(n, { cells: [3, 5], octaves: 2, gain: 0.35, ridged: true, seed: seed + 3 });
    const crack = cells(n, { cells: [6, 8], jitter: 1, seed: seed + 4, warp: [wx, wy, 0.6] });
    const drop = noise(n, { cells: 20, octaves: 3, seed: seed + 5 });
    for (let i = 0; i < s.height.length; i++) {
      const c = Math.exp(-crack.edge[i]! * 22) * (0.25 + 0.75 * o.wear);
      const f = smooth(0.35, 1, fold[i]!);
      s.height[i] = 0.0045 * f + 0.003 * wx[i]! - 0.0005 * c;
      s.paint.mix(i, o.colors[1]!, 0.4 * c + 0.16 * smooth(0, 1.2, -wx[i]!));
      s.paint.mul(i, 1 + 0.05 * f);
      s.rough[i] = 0.3 + 0.1 * drop[i]! + 0.25 * c;
    }
    return s;
  },
};

const fur: Recipe = {
  label: 'Fur',
  note: 'short fur that lies down the body; hairs that stand up are modelled',
  group: 'CLOTH',
  size: 0.5,
  colors: [
    { name: 'fur', natural: '#8f6b47', painted: '#b07f4d' },
    { name: 'under', natural: '#4a3423', painted: '#5f3d27' },
    { name: 'tips', natural: '#c0a075', painted: '#dfb47a' },
  ],
  upright: true,
  blend: 0.5,
  strokes: null,
  hollow: 0.7,
  make(o) {
    const { n, seed } = o;
    const s = blank(o, 0.8);
    const [main, under, tip] = o.colors as [Vec3, Vec3, Vec3];
    const lean = noise(n, { cells: 5, octaves: 3, seed: seed + 1 });
    const tuft = noise(n, { cells: [16, 9], octaves: 2, seed: seed + 2 });
    const rnd = sequence(seed + 3);
    const k = n / 1024;
    for (let i = 0; i < s.height.length; i++) s.paint.set(i, under);
    const count = o.painted ? 14000 : 26000;
    for (let q = 0; q < count; q++) {
      const x = rnd() * n;
      const y = rnd() * n;
      const c = Math.floor(y) * n + Math.floor(x);
      const a = Math.PI / 2 + lean[c]! * 0.6 + tuft[c]! * 0.35 + (rnd() - 0.5) * 0.25;
      const up = q / count;
      const tone = 0.72 + 0.3 * up + (rnd() - 0.5) * 0.2 + 0.1 * tuft[c]!;
      const length = (o.painted ? 34 : 30) * k * (0.7 + 0.6 * rnd());
      const width = Math.max(0.8, (o.painted ? 3.4 : 1.8) * k);
      stamp(n, { x, y, length, width, cos: Math.cos(a), sin: Math.sin(a) }, (i, u, v) => {
        const w = 1 - (u * 0.5 + 0.5) ** 3;
        const e = smooth(1, 0.4, Math.abs(v) / Math.max(0.05, w)) * smooth(-1, -0.6, u);
        if (!(e > 0)) return;
        const t = 0.5 * clamp01(u) * up;
        const mix = (g: 0 | 1 | 2) => (main[g] + (tip[g] - main[g]) * t) * tone * (0.82 + 0.2 * u);
        s.paint.mix(i, [mix(0), mix(1), mix(2)], e * 0.9);
        s.height[i]! += (0.002 * up + 0.0007 * (1 - v * v) + 0.0009 * tuft[c]! - s.height[i]!) * e;
      });
    }
    s.height = blur(s.height, n, 1);
    return s;
  },
};

// ---------------------------------------------------------------- metal

const brushed: Recipe = {
  label: 'Brushed Metal',
  note: 'fine lines along the metal: steel, aluminium, brass fittings',
  group: 'METAL',
  size: 0.8,
  colors: [
    { name: 'metal', natural: '#b4b6b8', painted: '#b9c0c6' },
    { name: 'stains', natural: '#7d7a76', painted: '#7f7b83', fixed: true },
  ],
  grain: true,
  blend: 0,
  strokes: null,
  hollow: 0.2,
  edges: 0.3,
  make(o) {
    const { n, seed } = o;
    const s = blank(o, 0.34);
    s.metal = new Float32Array(n * n).fill(1);
    const line = noise(n, { cells: [3, 200], octaves: 2, gain: 0.8, seed: seed + 1 });
    const cloud = noise(n, { cells: 5, octaves: 4, seed: seed + 2 });
    for (let i = 0; i < s.height.length; i++) {
      const w = o.wear * smooth(0.1, 1.1, cloud[i]!);
      s.height[i] = 0.00002 * line[i]!;
      s.paint.mul(i, 1 + line[i]! * 0.06 + cloud[i]! * 0.03);
      s.paint.mix(i, o.colors[1]!, 0.6 * w);
      s.rough[i] = 0.32 + 0.09 * line[i]! + 0.05 * cloud[i]! + 0.25 * w;
    }
    return s;
  },
};

const forged: Recipe = {
  label: 'Old Metal',
  note: 'cast or hammered metal, dark in the hollows and bright where hands touch it: brass, copper, iron, bells',
  group: 'METAL',
  size: 0.9,
  colors: [
    { name: 'metal', natural: '#b08a4a', painted: '#cf9c47' },
    { name: 'tarnish', natural: '#4b3a22', painted: '#5b3c24' },
    { name: 'patina', natural: '#5f8373', painted: '#5d9c86', fixed: true },
  ],
  blend: 0.35,
  strokes: { length: 26, width: 9, stray: 0.7, vary: 0.05 },
  make(o) {
    const { n, seed } = o;
    const s = blank(o, 0.38);
    const metal = new Float32Array(n * n);
    s.metal = metal;
    const wx = noise(n, { cells: 6, octaves: 4, seed: seed + 1 });
    const dent = cells(n, { cells: 22, jitter: 1, seed: seed + 2, warp: [wx, wx, 0.15] });
    const stain = noise(n, { cells: 5, octaves: 6, gain: 0.6, seed: seed + 3 });
    const pit = noise(n, { cells: 60, octaves: 3, gain: 0.7, seed: seed + 4 });
    const [, tarnish, patina] = o.colors as [Vec3, Vec3, Vec3];
    for (let i = 0; i < s.height.length; i++) {
      const bowl = Math.min(1, dent.near[i]!) ** 2;
      const t = clamp01(0.25 + 0.5 * stain[i]! + 0.35 * (o.wear - 0.3) + 0.12 * pit[i]!);
      const g = o.wear * smooth(0.45, 1, stain[i]! + 0.2 * pit[i]!);
      s.height[i] = 0.0013 * bowl + 0.0004 * wx[i]! - 0.0002 * clamp01(pit[i]!);
      s.paint.mix(i, tarnish, 0.62 * t);
      s.paint.mix(i, patina, 0.8 * g);
      s.rough[i] = 0.3 + 0.3 * t + 0.3 * g;
      metal[i] = 1 - 0.25 * t - 0.7 * g;
    }
    return s;
  },
};

/** Where rust has come through. */
function rustPatch(o: RecipeInput) {
  const big = noise(o.n, { cells: 4, octaves: 7, gain: 0.6, seed: o.seed + 21 });
  const grit = noise(o.n, { cells: 48, octaves: 4, gain: 0.7, seed: o.seed + 22 });
  const run = noise(o.n, { cells: [30, 3], octaves: 3, seed: o.seed + 23 });
  return { big, grit, run };
}

const rust: Recipe = {
  label: 'Rust',
  note: 'iron rusted through: orange bloom, dark scale, pits',
  group: 'METAL',
  size: 1.2,
  colors: [
    { name: 'rust', natural: '#8a4a28', painted: '#a8522a', fixed: true },
    { name: 'dark scale', natural: '#3d2620', painted: '#452530' },
    { name: 'fresh rust', natural: '#b96f36', painted: '#dd8237' },
  ],
  blend: 0.35,
  strokes: { length: 20, width: 8, stray: 0.8, vary: 0.08 },
  make(o) {
    const s = blank(o, 0.92);
    const { big, grit } = rustPatch(o);
    const [, scale, fresh] = o.colors as [Vec3, Vec3, Vec3];
    for (let i = 0; i < s.height.length; i++) {
      s.paint.mix(i, scale, 0.85 * smooth(0, 1, big[i]!));
      s.paint.mix(i, fresh, 0.8 * smooth(0.15, 1.1, -big[i]! + grit[i]! * 0.4));
      s.paint.mul(i, 1 + grit[i]! * 0.13);
      s.height[i] = 0.0015 * smooth(-0.1, 0.2, big[i]!) + 0.0011 * grit[i]!;
      s.rough[i] = 0.9 + 0.08 * grit[i]!;
    }
    return s;
  },
};

const paintedMetal: Recipe = {
  label: 'Painted Metal',
  note: 'thick paint on iron with chips and rust that runs down: ships, railings, doors, machines, towers',
  group: 'METAL',
  size: 2,
  colors: [
    { name: 'paint', natural: '#a83e34', painted: '#c94535' },
    { name: 'rust', natural: '#7d4326', painted: '#9c4d27', fixed: true },
    { name: 'primer', natural: '#7c7a74', painted: '#8d8480', fixed: true },
  ],
  upright: true,
  blend: 0.2,
  strokes: { length: 34, width: 11, angle: Math.PI / 2, stray: 0.4, vary: 0.04 },
  make(o) {
    const { n, seed } = o;
    const s = blank(o, 0.4);
    const { big, grit, run } = rustPatch(o);
    const orange = noise(n, { cells: 30, octaves: 2, seed: seed + 1 });
    const fade = noise(n, { cells: 3, octaves: 4, seed: seed + 2 });
    const [, rustC, primer] = o.colors as [Vec3, Vec3, Vec3];
    const limit = 1 - 1.15 * o.wear;
    const open = new Float32Array(n * n);
    for (let i = 0; i < open.length; i++) open[i] = smooth(limit, limit + 0.05, big[i]! + 0.16 * grit[i]!);
    // what the rain washes out of a chip runs down below it
    const wet = new Float32Array(n * n);
    const keep = 1 - 5 / n;
    for (let x = 0; x < n; x++) {
      let w = 0;
      for (let y = 0; y < n * 2; y++) {
        const i = (y % n) * n + x;
        w = Math.max(w * keep, open[i]!);
        if (y >= n) wet[i] = w;
      }
    }
    const streak = blur(wet, n, (n / 1024) * 2.5, 'x');
    for (let i = 0; i < s.height.length; i++) {
      const g = open[i]!;
      const rim = smooth(limit - 0.09, limit, big[i]! + 0.16 * grit[i]!) * (1 - g);
      s.paint.mul(i, 1 + fade[i]! * 0.07 + orange[i]! * 0.02);
      s.paint.mix(i, primer, rim * 0.6);
      const k = 1 + grit[i]! * 0.22 - 0.25 * smooth(0, 0.5, big[i]! - limit);
      s.paint.mix(i, rustC, streak[i]! * (0.32 + 0.3 * clamp01(run[i]! + 0.3)) * (1 - g));
      s.paint.mix(i, [rustC[0] * k, rustC[1] * k, rustC[2] * k], g);
      s.height[i] = 0.0011 * (1 - g) + 0.00012 * orange[i]! + g * 0.0005 * grit[i]!;
      s.rough[i] = 0.36 + 0.03 * orange[i]! + 0.22 * streak[i]! * (1 - g) + 0.5 * g;
    }
    return s;
  },
};

export const CLOTH_RECIPES = {
  LINEN: linen,
  TWILL: denim,
  KNIT: knit,
  LEATHER: leather,
  OILSKIN: oilskin,
  FUR: fur,
} as const satisfies Record<string, Recipe>;

export const METAL_RECIPES = {
  BRUSHED_METAL: brushed,
  OLD_METAL: forged,
  PAINTED_METAL: paintedMetal,
  RUST: rust,
} as const satisfies Record<string, Recipe>;
