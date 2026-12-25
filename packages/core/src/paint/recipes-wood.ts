import type { Vec3 } from '../math/types';
import { blank, type Recipe, type RecipeInput } from './recipe';
import { blur, cells, clamp01, courses, hash01, noise, sample, smooth, stamp, type Field } from './tile';

/* Wood and what is made of it. The grain runs along u (across the picture). */

interface Grain {
  /** 0 light early wood … 1 dark late wood. */
  ring: Field;
  /** Fine fibres, −1 … 1. */
  fibre: Field;
  /** 1 in the middle of a knot. */
  knot: Field;
}

/** The figure of sawn wood over a field `size` metres wide. */
function grain(o: RecipeInput, k: { rings: number; knots: number; wild: number }): Grain {
  const { n, seed, painted } = o;
  const slow = noise(n, { cells: [1, 3], octaves: 2, seed: seed + 1 });
  const wave = noise(n, { cells: [3, 9], octaves: 2, seed: seed + 2 });
  const fibre = noise(n, {
    cells: painted ? [5, 60] : [7, 110],
    octaves: painted ? 2 : 3,
    gain: 0.7,
    seed: seed + 3,
  });
  const push = new Float32Array(n * n);
  const knot = new Float32Array(n * n);
  for (let q = 0; q < k.knots; q++) {
    const x = hash01(q, 1, seed) * n;
    const y = hash01(q, 2, seed) * n;
    const r = (0.012 + 0.012 * hash01(q, 3, seed)) * (n / o.size);
    // the rings part round a knot and close behind it
    stamp(n, { x, y, length: r * 13, width: r * 6, cos: 1, sin: 0 }, (i, a, c) => {
      const d = 1 - Math.min(1, a * a + c * c);
      push[i]! += (c < 0 ? -1 : 1) * d * d * d * Math.exp(-Math.abs(c) * 3) * 2.6;
    });
    stamp(n, { x, y, length: r * 1.5, width: r, cos: 1, sin: 0 }, (i, a, c) => {
      const d = Math.sqrt(a * a + c * c);
      knot[i] = Math.max(knot[i]!, 1 - smooth(0.55, 1, d + fibre[i]! * 0.08));
    });
  }
  const ring = new Float32Array(n * n);
  for (let y = 0, i = 0; y < n; y++)
    for (let x = 0; x < n; x++, i++) {
      const v = (y / n) * k.rings + slow[i]! * 2.4 * k.wild + wave[i]! * 0.5 * k.wild + push[i]!;
      const p = v - Math.floor(v);
      ring[i] = smooth(0.2, 0.86, p) * (1 - smooth(0.88, 1, p));
    }
  return { ring, fibre, knot };
}

const WOOD_SHADES = [
  { name: 'wood', natural: '#a87f55', painted: '#b98755' },
  { name: 'dark grain', natural: '#6f4c2e', painted: '#7e4c2c' },
] as const;

const wood: Recipe = {
  label: 'Wood',
  note: 'the sawn face of one board: beams, furniture, handles, boards that are modelled one by one',
  group: 'WOOD',
  size: 1.2,
  colors: WOOD_SHADES,
  grain: true,
  blend: 0,
  strokes: { length: 46, width: 4.5, angle: 0, stray: 0.06, vary: 0.08 },
  make(o) {
    const s = blank(o, 0.62);
    const g = grain(o, { rings: o.painted ? 17 : 26, knots: 3, wild: 1 });
    const tone = noise(o.n, { cells: [2, 7], octaves: 2, seed: o.seed + 9 });
    const dark = o.colors[1]!;
    for (let i = 0; i < s.height.length; i++) {
      const f = g.fibre[i]!;
      const r = g.ring[i]!;
      s.paint.mix(i, dark, r * (o.painted ? 0.5 : 0.42) + Math.max(0, f) * (o.painted ? 0.1 : 0.22));
      s.paint.mix(i, dark, g.knot[i]! * 0.85);
      s.paint.mul(i, 1 + tone[i]! * 0.09 - g.knot[i]! * 0.25);
      s.paint.warm(i, tone[i]! * 0.03);
      s.height[i] = -0.0004 * r - 0.0005 * Math.max(0, f) - 0.0006 * g.knot[i]!;
      s.rough[i] = 0.6 + 0.14 * r + 0.08 * f;
    }
    return s;
  },
};

/** Boards side by side: the figure of the wood is another on every board. */
function boards(
  o: RecipeInput,
  k: { rows: number; across: number; gap: number; nails: boolean; rough: number },
) {
  const { n, size, seed } = o;
  const s = blank(o, k.rough);
  const per = n / size;
  const c = courses(n, {
    size,
    rows: k.rows,
    across: k.across,
    vary: 0.25,
    shift: null,
    varyRows: 0.18,
    corner: 0.002,
    seed: seed + 31,
  });
  const g = grain(o, { rings: Math.round(k.rows * (o.painted ? 1.6 : 2.6)), knots: k.rows + 3, wild: 0.8 });
  const dark = o.colors[1]!;
  const wide = size / k.rows;
  const cup = noise(n, { cells: [2, k.rows], octaves: 1, seed: seed + 5 });
  for (let y = 0, i = 0; y < n; y++)
    for (let x = 0; x < n; x++, i++) {
      const id = c.id[i]!;
      const a = hash01(id, 1, seed);
      const b = hash01(id, 2, seed);
      const sx = x + a * n;
      const sy = y + b * n;
      const ring = sample(g.ring, n, sx, sy);
      const f = sample(g.fibre, n, sx, sy);
      const knot = sample(g.knot, n, sx, sy);
      const tone = hash01(id, 3, seed) - 0.5;
      s.paint.mix(i, dark, ring * 0.38 + Math.max(0, f) * (o.painted ? 0.08 : 0.2) + knot * 0.75);
      s.paint.mul(i, 1 + tone * (o.painted ? 0.3 : 0.26));
      s.paint.warm(i, (hash01(id, 4, seed) - 0.5) * 0.12);
      const e = c.edge[i]!;
      const open = 1 - smooth(k.gap * 0.35, k.gap * 0.35 + 0.0035, e);
      s.height[i] =
        0.0012 * tone +
        0.0008 * cup[i]! -
        0.0009 * c.v[i]! * c.v[i]! -
        0.0004 * ring -
        0.0004 * Math.max(0, f) -
        0.007 * open;
      s.paint.mul(i, 1 - 0.6 * open);
      s.rough[i] = k.rough + 0.1 * ring + 0.06 * f + 0.2 * open;
      if (k.nails) {
        const half = c.width[id]! / 2;
        const from = half * (1 - Math.abs(c.u[i]!)) - 0.028;
        const off = (Math.abs(c.v[i]!) - 0.55) * (wide / 2);
        const d = Math.sqrt(from * from + off * off);
        const head = 1 - smooth(0.0035, 0.0055, d);
        const ringed = 1 - smooth(0.005, 0.014, d);
        s.paint.mix(i, [0.2, 0.19, 0.19], head * 0.85);
        s.paint.mul(i, 1 - 0.3 * ringed * (1 - head));
        s.height[i]! -= 0.0015 * ringed - 0.0008 * head;
      }
    }
  return { ...s, c, g, per };
}

const planks: Recipe = {
  label: 'Planks',
  note: 'boards side by side with nails: floors, walls, decks, piers, doors; boards run across (rotation π/2: upright)',
  group: 'WOOD',
  size: 2.4,
  colors: WOOD_SHADES,
  blend: 0,
  strokes: { length: 40, width: 4, angle: 0, stray: 0.07, vary: 0.07 },
  make(o) {
    const s = boards(o, { rows: 14, across: 2, gap: 0.004, nails: true, rough: 0.66 });
    const stain = noise(o.n, { cells: [3, 6], octaves: 4, seed: o.seed + 77 });
    for (let i = 0; i < s.height.length; i++) {
      const w = o.wear * smooth(0.1, 0.9, stain[i]!);
      s.paint.mul(i, 1 - 0.35 * w);
      s.rough[i]! += 0.12 * w;
    }
    return s;
  },
};

const paintedWood: Recipe = {
  label: 'Painted Wood',
  note: 'boards under old paint that chips at the edges and along the grain: boats, fences, doors, shutters, signs',
  group: 'WOOD',
  size: 1.6,
  colors: [
    { name: 'paint', natural: '#4f7f8c', painted: '#3f8796' },
    { name: 'bare wood', natural: '#8f7355', painted: '#a57a4d', fixed: true },
    { name: 'under-coat', natural: '#cfc7b4', painted: '#e3d6b8', fixed: true },
  ],
  grain: true,
  blend: 0,
  strokes: { length: 40, width: 5, angle: 0, stray: 0.08, vary: 0.05 },
  make(o) {
    const { n, seed } = o;
    const s = blank(o, 0.5);
    const g = grain(o, { rings: 20, knots: 3, wild: 1 });
    const patch = noise(n, { cells: [3, 7], octaves: 5, gain: 0.62, seed: seed + 41 });
    const streak = noise(n, { cells: [4, 38], octaves: 3, gain: 0.6, seed: seed + 42 });
    const marks = noise(n, { cells: [3, 90], octaves: 2, seed: seed + 43 });
    const fade = noise(n, { cells: 3, octaves: 3, seed: seed + 44 });
    const [, bare, under] = o.colors as [Vec3, Vec3, Vec3];
    // how much of the paint is gone: hardly any … most of it
    const limit = 1.08 - 1.3 * o.wear;
    for (let i = 0; i < s.height.length; i++) {
      const v = patch[i]! * 0.75 + streak[i]! * 0.6 + g.ring[i]! * 0.25;
      const gone = smooth(limit, limit + 0.07, v);
      const thin = smooth(limit - 0.16, limit - 0.02, v) * (1 - gone);
      s.paint.mul(i, 1 + marks[i]! * 0.05 + fade[i]! * 0.07);
      s.paint.mix(i, [1, 1, 1], 0.06 * clamp01(fade[i]!));
      s.paint.mix(i, under, thin * 0.75);
      if (gone > 0) {
        const w: Vec3 = [bare[0], bare[1], bare[2]];
        const k = 1 - 0.32 * g.ring[i]! - 0.22 * Math.max(0, g.fibre[i]!) - 0.4 * g.knot[i]!;
        s.paint.mix(i, [w[0] * k, w[1] * k, w[2] * k], gone);
      }
      const film = (1 - gone) * 0.0009;
      s.height[i] =
        film + marks[i]! * 0.00012 * (1 - gone) - gone * 0.0005 * (g.ring[i]! + Math.max(0, g.fibre[i]!));
      s.rough[i] = 0.46 + 0.05 * marks[i]! + 0.32 * gone + 0.12 * thin;
    }
    return s;
  },
};

const bark: Recipe = {
  label: 'Bark',
  note: 'furrowed bark; the furrows run along the trunk',
  group: 'WOOD',
  size: 1.5,
  colors: [
    { name: 'ridges', natural: '#857360', painted: '#94704f' },
    { name: 'furrows', natural: '#3a2f27', painted: '#46301f' },
    { name: 'moss', natural: '#6b7440', painted: '#7f8f3c', fixed: true },
  ],
  grain: true,
  strokes: { length: 24, width: 6, angle: 0, stray: 0.25, vary: 0.1 },
  make(o) {
    const { n, seed } = o;
    const s = blank(o, 0.92);
    const wx = noise(n, { cells: [4, 9], octaves: 3, seed: seed + 1 });
    const wy = noise(n, { cells: [3, 6], octaves: 3, seed: seed + 2 });
    const c = cells(n, { cells: [5, 15], jitter: 1, seed: seed + 3, warp: [wx, wy, 0.42] });
    const d = cells(n, { cells: [13, 21], jitter: 1, seed: seed + 4, warp: [wy, wx, 0.3] });
    const fine = noise(n, { cells: [10, 60], octaves: 3, gain: 0.6, seed: seed + 5 });
    const green = noise(n, { cells: 3, octaves: 4, seed: seed + 6 });
    const [, furrow, moss] = o.colors as [Vec3, Vec3, Vec3];
    for (let i = 0; i < s.height.length; i++) {
      const id = c.id[i]!;
      const plate = smooth(0.015, 0.3, c.edge[i]!);
      const flake = smooth(0.01, 0.14, d.edge[i]!);
      const up = hash01(id, 1, seed);
      s.height[i] = 0.013 * plate * (0.75 + 0.4 * up) + 0.0025 * flake * plate + 0.0007 * fine[i]! * plate;
      s.paint.mix(i, furrow, 1 - plate * (0.75 + 0.25 * flake));
      s.paint.mul(i, 1 + (up - 0.5) * 0.22 + fine[i]! * (o.painted ? 0.05 : 0.12));
      s.paint.warm(i, (hash01(id, 2, seed) - 0.5) * 0.08);
      s.paint.mix(i, moss, o.wear * 1.3 * smooth(0.25, 1, green[i]!) * (0.4 + 0.6 * plate));
      s.rough[i] = 0.95 - 0.08 * plate;
    }
    return s;
  },
};

const shingles: Recipe = {
  label: 'Wooden Shingles',
  note: 'split shingles in overlapping rows, for roofs and gables',
  group: 'WOOD',
  size: 2,
  colors: [
    { name: 'shingle', natural: '#8a7a68', painted: '#8d6f56' },
    { name: 'dark', natural: '#4a3d32', painted: '#4b3226' },
    { name: 'moss', natural: '#707a48', painted: '#83913f', fixed: true },
  ],
  upright: true,
  blend: 0,
  strokes: { length: 24, width: 5, angle: Math.PI / 2, stray: 0.1, vary: 0.08 },
  make: (o) => shed(o, { rows: 10, across: 14, vary: 0.45, lift: 0.014, round: 0, rough: 0.88 }),
};

/** Rows that lie on one another like scales: shingles, flat roof tiles. */
export function shed(
  o: RecipeInput,
  k: { rows: number; across: number; vary: number; lift: number; round: number; rough: number },
) {
  const { n, size, seed } = o;
  const s = blank(o, k.rough);
  const c = courses(n, { size, rows: k.rows, across: k.across, vary: k.vary, shift: 0.5, seed: seed + 3 });
  const fibre = noise(n, { cells: [90, 6], octaves: 3, gain: 0.6, seed: seed + 4 });
  const mottle = noise(n, { cells: 9, octaves: 4, seed: seed + 5 });
  const green = noise(n, { cells: 3, octaves: 4, seed: seed + 6 });
  const [, dark, moss] = o.colors as [Vec3, Vec3, Vec3];
  const rowH = size / k.rows;
  for (let i = 0; i < s.height.length; i++) {
    const id = c.id[i]!;
    const a = hash01(id, 1, seed);
    // v runs down the picture: −1 under the row above, 1 at the free lower edge
    const uneven = (a - 0.5) * 0.18;
    const v = (c.v[i]! + 1) / 2;
    const low = 1 - (1 - v + uneven * 0.5) * 1;
    const arc = k.round * c.u[i]! * c.u[i]!;
    const free = 1 - arc * 0.3 - Math.max(0, uneven) * 0.5;
    const beyond = smooth(free - 0.012, free + 0.012, v);
    const half = c.width[id]! / 2;
    const side = half * (1 - Math.abs(c.u[i]!));
    const gap = 1 - smooth(0.002, 0.006, side);
    const under = Math.max(beyond, gap);
    const shade = Math.exp((-v * rowH) / 0.022);
    s.height[i] =
      k.lift * (0.25 + 0.75 * clamp01(low)) * (1 - under) +
      0.002 * (a - 0.5) +
      (k.round ? 0.002 * (1 - c.u[i]! * c.u[i]!) : 0.0009 * fibre[i]!);
    const wood = k.round ? mottle[i]! * 0.8 : fibre[i]!;
    s.paint.mul(i, 1 + (a - 0.5) * 0.36 + wood * (o.painted ? 0.07 : 0.13));
    s.paint.warm(i, (hash01(id, 2, seed) - 0.5) * 0.14);
    s.paint.mix(i, dark, 0.85 * under + 0.5 * shade * (1 - under));
    s.paint.mix(i, moss, o.wear * 1.2 * smooth(0.3, 1.1, green[i]! + 0.5 * shade) * (1 - under * 0.6));
    s.rough[i] = k.rough + 0.06 * mottle[i]!;
  }
  return s;
}

const thatch: Recipe = {
  label: 'Thatch',
  note: 'straw or reed in layers, for roofs',
  group: 'WOOD',
  size: 1.8,
  colors: [
    { name: 'straw', natural: '#b59a68', painted: '#cda65f' },
    { name: 'shade', natural: '#5f4a30', painted: '#70502c' },
  ],
  upright: true,
  strokes: { length: 34, width: 3, angle: Math.PI / 2, stray: 0.14, vary: 0.12 },
  make(o) {
    const { n, seed } = o;
    const s = blank(o, 0.95);
    const sway = noise(n, { cells: 5, octaves: 2, seed: seed + 1 });
    const straw = noise(n, { cells: [130, 9], octaves: 2, gain: 0.7, seed: seed + 2 });
    const tuft = noise(n, { cells: [30, 6], octaves: 3, seed: seed + 3 });
    const rows = 5;
    for (let y = 0, i = 0; y < n; y++)
      for (let x = 0; x < n; x++, i++) {
        const f = sample(straw, n, x + sway[i]! * 14, y);
        const v = (y / n) * rows + tuft[i]! * 0.16;
        const p = v - Math.floor(v);
        const shade = Math.exp(-p * 9);
        s.height[i] = 0.014 * p * (1 - smooth(0.96, 1, p)) + 0.003 * f + 0.003 * tuft[i]!;
        s.paint.mul(i, 1 + f * 0.22 + tuft[i]! * 0.08);
        s.paint.mix(i, o.colors[1]!, 0.6 * shade + 0.35 * clamp01(-f - 0.35));
      }
    return s;
  },
};

const paper: Recipe = {
  label: 'Paper',
  note: 'paper and card with fibres and faint creases',
  group: 'OTHER',
  size: 0.6,
  colors: [
    { name: 'paper', natural: '#ece4d2', painted: '#f2e6c9' },
    { name: 'stain', natural: '#b99c6b', painted: '#c79f62', fixed: true },
  ],
  blend: 0,
  strokes: { length: 40, width: 14, vary: 0.02 },
  make(o) {
    const { n, seed } = o;
    const s = blank(o, 0.92);
    const pulp = noise(n, { cells: 60, octaves: 3, gain: 0.7, seed: seed + 1 });
    const cloud = noise(n, { cells: 4, octaves: 4, seed: seed + 2 });
    const c = cells(n, { cells: 5, jitter: 1, seed: seed + 3 });
    for (let i = 0; i < s.height.length; i++) {
      const crease = Math.exp(-c.edge[i]! * 120) * o.wear * smooth(0, 0.5, cloud[i]!);
      s.height[i] =
        0.00005 * pulp[i]! - 0.0002 * crease + 0.0012 * o.wear * (hash01(c.id[i]!, 1, seed) - 0.5) * c.dx[i]!;
      s.paint.mul(i, 1 + pulp[i]! * 0.025 + crease * 0.05);
      s.paint.mix(i, o.colors[1]!, o.wear * 0.7 * smooth(0.1, 1.2, cloud[i]!));
    }
    s.height = blur(s.height, n, 1);
    return s;
  },
};

export const WOOD_RECIPES = {
  WOOD: wood,
  PLANKS: planks,
  PAINTED_WOOD: paintedWood,
  BARK: bark,
  SHINGLES: shingles,
  THATCH: thatch,
  PAPER: paper,
} as const satisfies Record<string, Recipe>;
