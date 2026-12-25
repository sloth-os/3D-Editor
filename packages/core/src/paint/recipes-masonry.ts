import type { Vec3 } from '../math/types';
import { blank, type Recipe } from './recipe';
import { shed } from './recipes-wood';
import { cells, clamp01, courses, hash01, noise, smooth, stamp } from './tile';

/* Brick, stone, plaster, concrete, tiles: what buildings and streets are made of. */

const brick: Recipe = {
  label: 'Brick',
  note: 'a brick wall in running bond with mortar',
  group: 'MASONRY',
  size: 2,
  colors: [
    { name: 'brick', natural: '#9c5a42', painted: '#b8603f' },
    { name: 'mortar', natural: '#a69c8c', painted: '#b8a88e' },
    { name: 'burnt bricks', natural: '#5e3a33', painted: '#7a3a38' },
  ],
  upright: true,
  blend: 0,
  strokes: { length: 26, width: 9, angle: 0.15, stray: 0.4, vary: 0.07 },
  make(o) {
    const { n, size, seed } = o;
    const s = blank(o, 0.88);
    const wx = noise(n, { cells: 14, octaves: 3, seed: seed + 1 });
    const wy = noise(n, { cells: 14, octaves: 3, seed: seed + 2 });
    const c = courses(n, {
      ...{ size, rows: 26, across: 8, vary: 0.06, shift: 0.5, seed: seed + 3, corner: 0.012 },
      warp: [wx, wy, o.painted ? 0.0045 : 0.0025],
    });
    const pit = noise(n, { cells: 60, octaves: 3, gain: 0.65, seed: seed + 4 });
    const soot = noise(n, { cells: 4, octaves: 4, seed: seed + 5 });
    const [, mortar, burnt] = o.colors as [Vec3, Vec3, Vec3];
    for (let i = 0; i < s.height.length; i++) {
      const id = c.id[i]!;
      const a = hash01(id, 1, seed);
      const b = hash01(id, 2, seed);
      const on = smooth(0.0035, 0.0085, c.edge[i]! + pit[i]! * 0.0008);
      s.paint.mix(i, burnt, b > 0.82 ? 0.65 : b * 0.28);
      s.paint.mul(i, 1 + (a - 0.5) * 0.3 + pit[i]! * (o.painted ? 0.04 : 0.1));
      s.paint.warm(i, (hash01(id, 3, seed) - 0.5) * 0.14);
      const m: Vec3 = [mortar[0], mortar[1], mortar[2]];
      const k = 1 + pit[i]! * 0.09;
      s.paint.mix(i, [m[0] * k, m[1] * k, m[2] * k], 1 - on);
      s.paint.mul(i, 1 - 0.3 * o.wear * smooth(0, 1, soot[i]!));
      s.height[i] =
        0.007 * on + 0.002 * (a - 0.5) * on + 0.0011 * c.u[i]! * (b - 0.5) * on + 0.0009 * pit[i]!;
      s.rough[i] = 0.92 - 0.1 * on;
    }
    return s;
  },
};

const blocks: Recipe = {
  label: 'Cut Stone',
  note: 'large cut blocks in rows of different height: castles, bridges, quays, churches',
  group: 'MASONRY',
  size: 3.2,
  colors: [
    { name: 'stone', natural: '#a39b8b', painted: '#b3a78d' },
    { name: 'joints', natural: '#5d574d', painted: '#6a5c50' },
    { name: 'lichen', natural: '#8b8d5c', painted: '#9da05a', fixed: true },
  ],
  upright: true,
  blend: 0,
  strokes: { length: 34, width: 11, stray: 0.5, vary: 0.07 },
  make(o) {
    const { n, size, seed } = o;
    const s = blank(o, 0.86);
    const wx = noise(n, { cells: 11, octaves: 4, seed: seed + 1 });
    const wy = noise(n, { cells: 11, octaves: 4, seed: seed + 2 });
    const c = courses(n, {
      ...{ size, rows: 9, across: 5, vary: 0.42, varyRows: 0.3, shift: null, seed: seed + 3, corner: 0.03 },
      warp: [wx, wy, 0.008],
    });
    const rock = noise(n, { cells: 16, octaves: 5, gain: 0.55, seed: seed + 4 });
    const hewn = noise(n, { cells: [40, 26], octaves: 2, seed: seed + 6 });
    const green = noise(n, { cells: 4, octaves: 4, seed: seed + 5 });
    const [, joint, lichen] = o.colors as [Vec3, Vec3, Vec3];
    for (let i = 0; i < s.height.length; i++) {
      const id = c.id[i]!;
      const a = hash01(id, 1, seed);
      const on = smooth(0.004, 0.02, c.edge[i]!);
      const pillow = smooth(0, 0.09, c.edge[i]!);
      s.paint.mul(i, 1 + (a - 0.5) * 0.24 + rock[i]! * (o.painted ? 0.06 : 0.12));
      s.paint.warm(i, (hash01(id, 2, seed) - 0.5) * 0.12);
      s.paint.mix(i, joint, 0.9 * (1 - on));
      s.paint.mix(i, lichen, o.wear * 1.1 * smooth(0.35, 1.05, green[i]! + (1 - pillow) * 0.35));
      s.height[i] =
        0.012 * on + 0.007 * pillow + 0.007 * (a - 0.5) * on + 0.0035 * rock[i]! + 0.0012 * hewn[i]!;
      s.rough[i] = 0.9 - 0.08 * on + 0.04 * rock[i]!;
    }
    return s;
  },
};

const stoneWall: Recipe = {
  label: 'Rubble Wall',
  note: 'a wall of field stones of all sizes: cottages, garden walls, cellars, harbour walls',
  group: 'MASONRY',
  size: 2.6,
  colors: [
    { name: 'stones', natural: '#94897a', painted: '#a3927c' },
    { name: 'mortar', natural: '#5b5246', painted: '#5f5044' },
    { name: 'moss', natural: '#6e7646', painted: '#84913f', fixed: true },
  ],
  upright: true,
  blend: 0.15,
  strokes: { length: 28, width: 10, stray: 0.5, vary: 0.08 },
  make(o) {
    const { n, seed } = o;
    const s = blank(o, 0.88);
    const wx = noise(n, { cells: 8, octaves: 4, seed: seed + 1 });
    const wy = noise(n, { cells: 8, octaves: 4, seed: seed + 2 });
    const c = cells(n, { cells: [8, 14], stagger: true, jitter: 0.72, seed: seed + 3, warp: [wx, wy, 0.13] });
    const rock = noise(n, { cells: 18, octaves: 5, gain: 0.55, seed: seed + 4 });
    const green = noise(n, { cells: 4, octaves: 4, seed: seed + 5 });
    const [, mortar, moss] = o.colors as [Vec3, Vec3, Vec3];
    for (let i = 0; i < s.height.length; i++) {
      const id = c.id[i]!;
      const a = hash01(id, 1, seed);
      const b = hash01(id, 2, seed);
      const e = c.edge[i]! + rock[i]! * 0.01;
      const on = smooth(0.045, 0.1, e);
      const dome = smooth(0.03, 0.42, e);
      s.paint.mul(i, 1 + (a - 0.5) * 0.42 + rock[i]! * (o.painted ? 0.06 : 0.12) + dome * 0.06);
      s.paint.warm(i, (b - 0.5) * 0.24);
      s.paint.mix(i, mortar, 1 - on);
      s.paint.mix(i, moss, o.wear * 1.2 * smooth(0.3, 1.1, green[i]! + (1 - dome) * 0.45));
      s.height[i] =
        0.02 * on * (0.5 + 0.5 * dome) +
        0.014 * dome +
        0.006 * on * ((a - 0.5) * c.dx[i]! + (b - 0.5) * c.dy[i]!) * 2 +
        0.0035 * rock[i]!;
      s.rough[i] = 0.94 - 0.1 * on;
    }
    return s;
  },
};

const cobble: Recipe = {
  label: 'Cobbles',
  note: 'rounded paving stones with sand and grass between them',
  group: 'MASONRY',
  size: 2,
  colors: [
    { name: 'stones', natural: '#87817a', painted: '#968c86' },
    { name: 'joints', natural: '#4d463b', painted: '#54483f' },
    { name: 'grass in the joints', natural: '#5f6a3a', painted: '#77853c', fixed: true },
  ],
  blend: 0.2,
  strokes: { length: 20, width: 8, stray: 0.5, vary: 0.08 },
  make(o) {
    const { n, seed } = o;
    const s = blank(o, 0.8);
    const wx = noise(n, { cells: 9, octaves: 3, seed: seed + 1 });
    const wy = noise(n, { cells: 9, octaves: 3, seed: seed + 2 });
    const c = cells(n, { cells: [16, 18], stagger: true, jitter: 0.42, seed: seed + 3, warp: [wx, wy, 0.1] });
    const rock = noise(n, { cells: 30, octaves: 4, gain: 0.55, seed: seed + 4 });
    const green = noise(n, { cells: 5, octaves: 4, seed: seed + 5 });
    const [, joint, grass] = o.colors as [Vec3, Vec3, Vec3];
    for (let i = 0; i < s.height.length; i++) {
      const id = c.id[i]!;
      const a = hash01(id, 1, seed);
      const b = hash01(id, 2, seed);
      const e = c.edge[i]! + rock[i]! * 0.012;
      const on = smooth(0.05, 0.11, e);
      const dome = Math.sqrt(smooth(0.03, 0.55, e));
      s.paint.mul(i, 1 + (a - 0.5) * 0.36 + rock[i]! * (o.painted ? 0.05 : 0.11) + 0.1 * dome);
      s.paint.warm(i, (b - 0.5) * 0.16);
      s.paint.mix(i, joint, 1 - on);
      s.paint.mix(i, grass, (1 - on) * smooth(0.55 - o.wear, 1.1 - o.wear, green[i]! + 0.2));
      s.height[i] =
        0.024 * dome * on +
        0.006 * (a - 0.5) * on +
        0.008 * on * ((a - 0.5) * c.dx[i]! + (b - 0.5) * c.dy[i]!) +
        0.0018 * rock[i]!;
      s.rough[i] = 0.92 - 0.24 * dome;
    }
    return s;
  },
};

const stone: Recipe = {
  label: 'Stone',
  note: 'the plain face of one stone: for blocks, steps and statues that are modelled one by one',
  group: 'MASONRY',
  size: 1.8,
  colors: [
    { name: 'stone', natural: '#a09888', painted: '#b0a48e' },
    { name: 'stains', natural: '#69614f', painted: '#76685a', fixed: true },
    { name: 'lichen', natural: '#93945f', painted: '#a6a65e', fixed: true },
  ],
  blend: 0.35,
  strokes: { length: 36, width: 12, stray: 0.6, vary: 0.06 },
  make(o) {
    const { n, seed } = o;
    const s = blank(o, 0.86);
    const big = noise(n, { cells: 5, octaves: 6, gain: 0.55, seed: seed + 1 });
    const pits = cells(n, { cells: 70, jitter: 1, seed: seed + 2 });
    const chips = noise(n, { cells: 9, octaves: 3, ridged: true, seed: seed + 3 });
    const green = noise(n, { cells: 6, octaves: 5, gain: 0.6, seed: seed + 4 });
    const [, stain, lichen] = o.colors as [Vec3, Vec3, Vec3];
    for (let i = 0; i < s.height.length; i++) {
      const hole = hash01(pits.id[i]!, 1, seed) > 0.8 ? 1 - smooth(0.08, 0.3, pits.near[i]!) : 0;
      s.height[i] = 0.006 * big[i]! - 0.0009 * hole - 0.0015 * smooth(0.8, 1, chips[i]!);
      s.paint.mix(i, stain, 0.24 * smooth(-0.2, 1.4, -big[i]!) + hole * 0.14);
      s.paint.mul(i, 1 + big[i]! * 0.08);
      s.paint.mix(i, lichen, o.wear * smooth(0.55, 0.95, green[i]!) * 0.8);
      s.rough[i] = 0.86 + 0.06 * big[i]!;
    }
    return s;
  },
};

const rock: Recipe = {
  label: 'Rock',
  note: 'raw rock with ledges and cracks: cliffs, boulders, caves; with little roughness it is wet',
  group: 'GROUND',
  size: 4,
  colors: [
    { name: 'rock', natural: '#857d74', painted: '#8f8784' },
    { name: 'cracks', natural: '#3f3a36', painted: '#433a45' },
    { name: 'light veins', natural: '#aaa08f', painted: '#bfae98' },
  ],
  blend: 0.45,
  strokes: { length: 44, width: 13, stray: 0.35, vary: 0.08 },
  make(o) {
    const { n, seed } = o;
    const s = blank(o, 0.84);
    const wx = noise(n, { cells: 4, octaves: 5, gain: 0.55, seed: seed + 1 });
    const wy = noise(n, { cells: 4, octaves: 5, gain: 0.55, seed: seed + 2 });
    const big = cells(n, { cells: [4, 6], jitter: 1, seed: seed + 3, warp: [wx, wy, 0.4] });
    const small = cells(n, { cells: [9, 15], jitter: 1, seed: seed + 4, warp: [wy, wx, 0.5] });
    const grit = noise(n, { cells: 30, octaves: 5, gain: 0.6, seed: seed + 5 });
    const [, crack, vein] = o.colors as [Vec3, Vec3, Vec3];
    for (let i = 0; i < s.height.length; i++) {
      const p = big.id[i]!;
      const q = small.id[i]!;
      // every piece is a facet that leans its own way
      const lean =
        (hash01(p, 1, seed) - 0.5) * big.dx[i]! +
        (hash01(p, 2, seed) - 0.5) * big.dy[i]! +
        0.35 * ((hash01(q, 1, seed) - 0.5) * small.dx[i]! + (hash01(q, 2, seed) - 0.5) * small.dy[i]!);
      const open = smooth(-0.15, 0.45, wy[i]!);
      const cut = open * (1 - smooth(0, 0.035, big.edge[i]!));
      const line = (1 - open) * (1 - smooth(0, 0.05, small.edge[i]!));
      s.height[i] = 0.24 * lean + 0.05 * wx[i]! - 0.025 * cut - 0.008 * line + 0.006 * grit[i]!;
      s.paint.mul(i, 1 + lean * 0.5 + (hash01(q, 3, seed) - 0.5) * 0.14 + grit[i]! * 0.07);
      s.paint.mix(i, vein, 0.4 * smooth(0.2, 1, wy[i]!));
      s.paint.mix(i, crack, 0.7 * cut + 0.25 * line);
      s.rough[i] = 0.86 + 0.06 * grit[i]!;
    }
    return s;
  },
};

const plaster: Recipe = {
  label: 'Plaster',
  note: 'lime plaster put on by hand: house walls, rooms, whitewash; with wear it is stained and cracked',
  group: 'MASONRY',
  size: 3,
  colors: [
    { name: 'plaster', natural: '#ddd1ba', painted: '#ecdcb8' },
    { name: 'stains', natural: '#a08c6c', painted: '#b8925f', fixed: true },
  ],
  blend: 0.3,
  strokes: { length: 60, width: 18, stray: 0.9, vary: 0.035 },
  hollow: 0.5,
  level: 0.85,
  make(o) {
    const { n, seed } = o;
    const s = blank(o, 0.92);
    const wide = noise(n, { cells: 5, octaves: 4, seed: seed + 1 });
    const grit = noise(n, { cells: 90, octaves: 2, gain: 0.7, seed: seed + 2 });
    const stain = noise(n, { cells: [5, 3], octaves: 5, gain: 0.55, seed: seed + 3 });
    const wx = noise(n, { cells: 7, octaves: 4, seed: seed + 4 });
    const c = cells(n, { cells: 5, jitter: 1, seed: seed + 5, warp: [wx, wide, 0.3] });
    const where = noise(n, { cells: 4, octaves: 2, seed: seed + 6 });
    const stainC = o.colors[1]!;
    // the marks of the trowel: shallow arcs over one another
    const trowel = new Float32Array(n * n);
    const k = n / 1024;
    for (let q = 0; q < 420; q++) {
      const a = hash01(q, 1, seed) * Math.PI;
      const tilt = hash01(q, 5, seed) - 0.5;
      const from = hash01(q, 4, seed) * 0.6 + 0.4;
      const spot = {
        x: hash01(q, 2, seed) * n,
        y: hash01(q, 3, seed) * n,
        length: 95 * k,
        width: 30 * k,
        cos: Math.cos(a),
        sin: Math.sin(a),
      };
      stamp(n, spot, (i, u, v) => {
        const w = v + 0.4 * u * u;
        const e = clamp01((1 - u * u) * 2) * smooth(1, 0.8, Math.abs(w)) * from;
        trowel[i] = trowel[i]! * (1 - e) + e * (tilt * w + 0.25 * smooth(0.6, 0.95, w));
      });
    }
    for (let i = 0; i < s.height.length; i++) {
      const crack =
        clamp01(o.wear * 1.6 - 0.35) * smooth(0.2, 0.6, where[i]!) * (1 - smooth(0.004, 0.012, c.edge[i]!));
      s.height[i] =
        0.0028 * wide[i]! + 0.0034 * trowel[i]! + (o.painted ? 0.0002 : 0.0005) * grit[i]! - 0.0025 * crack;
      s.paint.mul(i, 1 + wide[i]! * 0.03 + trowel[i]! * 0.05 + grit[i]! * (o.painted ? 0.008 : 0.025));
      s.paint.mix(i, stainC, o.wear * 0.75 * smooth(0, 1.2, stain[i]!) + crack * 0.7);
      s.rough[i] = 0.92 - 0.05 * trowel[i]!;
    }
    return s;
  },
};

const concrete: Recipe = {
  label: 'Concrete',
  note: 'cast concrete with pores, stains and the joints of its boards',
  group: 'MASONRY',
  size: 3,
  colors: [
    { name: 'concrete', natural: '#9b978f', painted: '#a8a29a' },
    { name: 'stains', natural: '#5f5b55', painted: '#6b6264', fixed: true },
  ],
  upright: true,
  blend: 0.1,
  strokes: { length: 50, width: 15, angle: 0, stray: 0.25, vary: 0.05 },
  hollow: 0.7,
  make(o) {
    const { n, size, seed } = o;
    const s = blank(o, 0.86);
    const cloud = noise(n, { cells: 5, octaves: 6, gain: 0.58, seed: seed + 1 });
    const run = noise(n, { cells: [26, 3], octaves: 3, seed: seed + 2 });
    const pores = cells(n, { cells: 58, jitter: 1, seed: seed + 3 });
    const c = courses(n, { size, rows: 3, across: 2, shift: 0, seed: seed + 4 });
    const stain = o.colors[1]!;
    for (let i = 0; i < s.height.length; i++) {
      const r = hash01(pores.id[i]!, 1, seed);
      const pore = r > 0.8 ? 1 - smooth(0.1 + (r - 0.8) * 0.5, 0.16 + (r - 0.8) * 0.8, pores.near[i]!) : 0;
      const joint = 1 - smooth(0.003, 0.011, c.edge[i]!);
      s.height[i] = 0.0014 * cloud[i]! - 0.003 * pore - 0.004 * joint;
      s.paint.mul(i, 1 + cloud[i]! * 0.09);
      s.paint.mix(i, stain, 0.5 * pore + 0.55 * joint + o.wear * 0.6 * smooth(0.2, 1.3, run[i]! + cloud[i]!));
      s.rough[i] = 0.86 + 0.05 * cloud[i]!;
    }
    return s;
  },
};

const roofTiles: Recipe = {
  label: 'Roof Tiles',
  note: 'clay tiles with round ends in overlapping rows',
  group: 'MASONRY',
  size: 2,
  colors: [
    { name: 'tile', natural: '#a55f43', painted: '#c06442' },
    { name: 'shade', natural: '#4c2d25', painted: '#5b2b2c' },
    { name: 'moss', natural: '#73784a', painted: '#8b913f', fixed: true },
  ],
  upright: true,
  blend: 0,
  strokes: { length: 22, width: 7, angle: Math.PI / 2, stray: 0.3, vary: 0.08 },
  make: (o) => shed(o, { rows: 12, across: 12, vary: 0.05, lift: 0.016, round: 0.55, rough: 0.8 }),
};

const tiles: Recipe = {
  label: 'Glazed Tiles',
  note: 'square glazed tiles with light joints: kitchens, baths, floors in two colours',
  group: 'MASONRY',
  size: 1.2,
  colors: [
    { name: 'tiles', natural: '#d9dcd4', painted: '#e8e6d6' },
    { name: 'joints', natural: '#8f8a80', painted: '#a0937f' },
    { name: 'second colour', natural: '#d2d6cf', painted: '#dfe0d2' },
  ],
  upright: true,
  blend: 0,
  strokes: null,
  make(o) {
    const { n, size, seed } = o;
    const s = blank(o, 0.22);
    const c = courses(n, { size, rows: 8, across: 8, shift: 0, corner: 0.006, seed: seed + 1 });
    const glaze = noise(n, { cells: 14, octaves: 3, seed: seed + 2 });
    const dirt = noise(n, { cells: 6, octaves: 5, seed: seed + 3 });
    const [, joint, second] = o.colors as [Vec3, Vec3, Vec3];
    for (let i = 0; i < s.height.length; i++) {
      const id = c.id[i]!;
      const a = hash01(id, 1, seed);
      const b = hash01(id, 2, seed);
      if ((id + ((id / 8) | 0)) % 2) s.paint.set(i, second);
      const on = smooth(0.0014, 0.0045, c.edge[i]!);
      s.paint.mul(i, 1 + (a - 0.5) * 0.1 + glaze[i]! * 0.03);
      s.paint.mix(i, joint, 1 - on);
      s.paint.mul(i, 1 - 0.35 * o.wear * smooth(0, 1.1, dirt[i]! + (1 - on)));
      s.height[i] =
        0.0024 * smooth(0.001, 0.009, c.edge[i]!) +
        0.0007 * ((a - 0.5) * c.u[i]! + (b - 0.5) * c.v[i]!) +
        0.0002 * glaze[i]!;
      s.rough[i] = 0.9 - 0.7 * on + 0.05 * glaze[i]!;
    }
    return s;
  },
};

const marble: Recipe = {
  label: 'Marble',
  note: 'polished marble with veins',
  group: 'MASONRY',
  size: 2.4,
  colors: [
    { name: 'marble', natural: '#e4e0d8', painted: '#efe6da' },
    { name: 'veins', natural: '#7d7a78', painted: '#8b7a86' },
    { name: 'clouds', natural: '#c4bfb6', painted: '#d3c2b4' },
  ],
  blend: 0.15,
  strokes: null,
  level: 0.5,
  make(o) {
    const { n, seed } = o;
    const s = blank(o, 0.16);
    const wx = noise(n, { cells: 3, octaves: 5, gain: 0.42, seed: seed + 1 });
    const wy = noise(n, { cells: 3, octaves: 5, gain: 0.42, seed: seed + 2 });
    const big = cells(n, { cells: [3, 4], jitter: 1, seed: seed + 3, warp: [wx, wy, 0.75] });
    const small = cells(n, { cells: [8, 9], jitter: 1, seed: seed + 4, warp: [wy, wx, 0.8] });
    const [, vein, cloud] = o.colors as [Vec3, Vec3, Vec3];
    for (let i = 0; i < s.height.length; i++) {
      const w = 0.4 + 0.6 * smooth(-0.6, 0.8, wy[i]!);
      const a = Math.exp(-big.edge[i]! / (0.012 + 0.05 * w)) * w;
      const b = Math.exp(-small.edge[i]! / 0.02) * 0.4 * smooth(-0.1, 0.9, wx[i]!);
      s.paint.mix(i, cloud, 0.7 * smooth(-0.6, 1.1, wx[i]!) + 0.3 * Math.exp(-big.edge[i]! * 7));
      s.paint.mix(i, vein, clamp01(a * 0.85 + b));
      s.height[i] = -0.00005 * a;
      s.rough[i] = 0.14 + 0.05 * a;
    }
    return s;
  },
};

export const MASONRY_RECIPES = {
  BRICK: brick,
  CUT_STONE: blocks,
  RUBBLE_WALL: stoneWall,
  COBBLES: cobble,
  STONE: stone,
  ROCK: rock,
  PLASTER: plaster,
  CONCRETE: concrete,
  ROOF_TILES: roofTiles,
  TILES: tiles,
  MARBLE: marble,
} as const satisfies Record<string, Recipe>;
