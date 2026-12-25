import type { Vec3 } from '../math/types';
import { blank, type Recipe } from './recipe';
import { blur, cells, clamp01, hash01, noise, sample, sequence, smooth, stamp } from './tile';

/* Grass, earth, sand, snow, water: what lies on the ground. */

const grass: Recipe = {
  label: 'Grass',
  note: 'a meadow seen from above, blades over one another; blades that stand up are modelled',
  group: 'GROUND',
  size: 3,
  colors: [
    { name: 'grass', natural: '#6d7f3a', painted: '#86a03c' },
    { name: 'deep', natural: '#37441f', painted: '#4b6b2c' },
    { name: 'dry', natural: '#a1954f', painted: '#c0b552' },
  ],
  blend: 0.4,
  strokes: null,
  hollow: 0.6,
  make(o) {
    const { n, seed } = o;
    const s = blank(o, 0.88);
    const [main, deep, dry] = o.colors as [Vec3, Vec3, Vec3];
    const lean = noise(n, { cells: 4, octaves: 3, seed: seed + 1 });
    const patch = noise(n, { cells: 5, octaves: 4, seed: seed + 2 });
    const rnd = sequence(seed + 3);
    const k = n / 1024;
    for (let i = 0; i < s.height.length; i++) s.paint.set(i, deep);
    // blades from the lowest to the highest
    const count = o.painted ? 15000 : 32000;
    const length = (o.painted ? 26 : 20) * k;
    const width = (o.painted ? 3.6 : 1.9) * k;
    for (let q = 0; q < count; q++) {
      const x = rnd() * n;
      const y = rnd() * n;
      const c = Math.floor(y) * n + Math.floor(x);
      const a = (lean[c]! * 1.4 + (rnd() - 0.5) * 1.5 + 0.25) * Math.PI;
      const up = q / count;
      const tone = rnd();
      const t = clamp01(patch[c]! * 0.5 + (rnd() - 0.4) * 0.6) * (0.35 + o.wear);
      const l = length * (0.6 + 0.8 * rnd());
      stamp(
        n,
        { x, y, length: l, width: Math.max(0.9, width), cos: Math.cos(a), sin: Math.sin(a) },
        (i, u, v) => {
          const w = 0.95 * (1 - (u * 0.5 + 0.5) ** 2);
          const e = smooth(1, 0.55, Math.abs(v) / Math.max(0.05, w));
          if (!(e > 0)) return;
          const shine = (0.62 + 0.42 * up + 0.2 * (tone - 0.5)) * (0.72 + 0.32 * (u * 0.5 + 0.5)) + 0.1 * v;
          const b: Vec3 = [
            (main[0] + (dry[0] - main[0]) * t) * shine,
            (main[1] + (dry[1] - main[1]) * t) * shine,
            (main[2] + (dry[2] - main[2]) * t) * shine,
          ];
          s.paint.mix(i, b, e);
          s.height[i]! += (0.02 * up + 0.006 * (1 - v * v) - s.height[i]!) * e;
        },
      );
    }
    s.height = blur(s.height, n, 1);
    return s;
  },
};

const forest: Recipe = {
  label: 'Forest Floor',
  note: 'fallen leaves, needles and twigs on dark earth',
  group: 'GROUND',
  size: 2.4,
  colors: [
    { name: 'leaves', natural: '#8a6236', painted: '#a9713a' },
    { name: 'earth', natural: '#3a2d20', painted: '#46331f' },
    { name: 'moss', natural: '#65703a', painted: '#7f9240', fixed: true },
    { name: 'bright leaves', natural: '#ab8347', painted: '#d1993f' },
  ],
  blend: 0.4,
  strokes: null,
  make(o) {
    const { n, seed } = o;
    const s = blank(o, 0.9);
    const [leaf, earth, moss, bright] = o.colors as [Vec3, Vec3, Vec3, Vec3];
    const k = n / 1024;
    const soil = noise(n, { cells: 14, octaves: 5, gain: 0.6, seed: seed + 1 });
    const green = noise(n, { cells: 4, octaves: 4, seed: seed + 2 });
    const rnd = sequence(seed + 3);
    for (let i = 0; i < s.height.length; i++) {
      s.paint.set(i, earth);
      s.paint.mix(i, moss, 0.85 * smooth(0.1, 0.8, green[i]! + soil[i]! * 0.3));
      s.paint.mul(i, 1 + soil[i]! * 0.25);
      s.height[i] = 0.008 * soil[i]!;
    }
    const count = 2600;
    for (let q = 0; q < count; q++) {
      const twig = q % 9 === 0;
      const x = rnd() * n;
      const y = rnd() * n;
      const a = rnd() * Math.PI * 2;
      const tone = 0.62 + rnd() * 0.6;
      const mix = rnd() ** 2;
      const curl = (rnd() - 0.5) * 2;
      const length = (twig ? 40 + rnd() * 50 : 17 + rnd() * 14) * k;
      const width = (twig ? 2.2 : 0) * k + (twig ? 0 : length * (0.42 + rnd() * 0.2));
      const c: Vec3 = twig
        ? [earth[0] * 1.5, earth[1] * 1.45, earth[2] * 1.4]
        : [
            leaf[0] + (bright[0] - leaf[0]) * mix,
            leaf[1] + (bright[1] - leaf[1]) * mix,
            leaf[2] + (bright[2] - leaf[2]) * mix,
          ];
      const lift = 0.004 + 0.012 * (q / count);
      stamp(n, { x, y, length, width: Math.max(1, width), cos: Math.cos(a), sin: Math.sin(a) }, (i, u, v) => {
        const w = twig ? 0.9 : (1 - u * u) * (1.05 - 0.35 * u);
        const e = smooth(1, 0.86, Math.abs(v) / Math.max(0.02, w));
        if (!(e > 0)) return;
        const rib = twig ? 0 : Math.exp(-((v * 9) ** 2));
        const vein = twig ? 0 : 0.06 * Math.cos((u * 7 - Math.abs(v) * 6) * 3);
        const t = tone * (1 + 0.14 * curl * v - 0.22 * rib + vein);
        s.paint.mix(i, [c[0] * t, c[1] * t, c[2] * t], e);
        s.height[i]! += (lift + 0.004 * curl * v * v + 0.002 * rib - s.height[i]!) * e;
        s.rough[i] = 0.9 - 0.2 * e;
      });
    }
    s.height = blur(s.height, n, 1);
    return s;
  },
};

const soil: Recipe = {
  label: 'Soil',
  note: 'earth with clods and small stones: fields, paths, banks',
  group: 'GROUND',
  size: 2.4,
  colors: [
    { name: 'earth', natural: '#6b5239', painted: '#7d5a3a' },
    { name: 'damp', natural: '#38291c', painted: '#432c20' },
    { name: 'pebbles', natural: '#8f8474', painted: '#a8957d', fixed: true },
  ],
  blend: 0.4,
  strokes: { length: 22, width: 9, stray: 0.7, vary: 0.08 },
  make(o) {
    const { n, seed } = o;
    const s = blank(o, 0.95);
    const wx = noise(n, { cells: 12, octaves: 4, seed: seed + 1 });
    const wy = noise(n, { cells: 12, octaves: 4, seed: seed + 2 });
    const clod = cells(n, { cells: 22, jitter: 1, seed: seed + 3, warp: [wx, wy, 0.35] });
    const peb = cells(n, { cells: 34, jitter: 1, seed: seed + 4 });
    const big = noise(n, { cells: 5, octaves: 5, gain: 0.6, seed: seed + 5 });
    const [, damp, pebble] = o.colors as [Vec3, Vec3, Vec3];
    for (let i = 0; i < s.height.length; i++) {
      const a = hash01(clod.id[i]!, 1, seed);
      const dome = smooth(0, 0.5, clod.edge[i]!);
      const r = hash01(peb.id[i]!, 1, seed);
      const size = r > 0.8 ? 0.18 + (r - 0.8) * 1.2 : 0;
      const p = size ? 1 - smooth(size * 0.8, size, peb.near[i]! + wx[i]! * 0.04) : 0;
      const round = size ? Math.sqrt(Math.max(0, 1 - (peb.near[i]! / size) ** 2)) : 0;
      s.height[i] = 0.011 * dome * a + 0.009 * big[i]! + p * (0.003 + 0.011 * round);
      s.paint.mul(i, 1 + (a - 0.5) * 0.24 + wx[i]! * 0.08);
      s.paint.mix(i, damp, 0.55 * (1 - dome) + 0.35 * smooth(0, 1, -big[i]!));
      const t = 0.8 + 0.45 * hash01(peb.id[i]!, 2, seed);
      s.paint.mix(i, [pebble[0] * t, pebble[1] * t, pebble[2] * t], p);
      s.rough[i] = 0.96 - 0.16 * p;
    }
    return s;
  },
};

const gravel: Recipe = {
  label: 'Gravel',
  note: 'loose pebbles of many greys: drives, beaches, river banks',
  group: 'GROUND',
  size: 1.6,
  colors: [
    { name: 'pebbles', natural: '#8c857b', painted: '#a0958c', fixed: true },
    { name: 'between', natural: '#3d3831', painted: '#47393a' },
    { name: 'warm pebbles', natural: '#a08468', painted: '#c0946a', fixed: true },
  ],
  blend: 0.4,
  strokes: { length: 14, width: 6, stray: 0.5, vary: 0.06 },
  make(o) {
    const { n, seed } = o;
    const s = blank(o, 0.8);
    const [main, between, warmC] = o.colors as [Vec3, Vec3, Vec3];
    const wx = noise(n, { cells: 20, octaves: 3, seed: seed + 1 });
    const wy = noise(n, { cells: 20, octaves: 3, seed: seed + 2 });
    const small = cells(n, { cells: 44, jitter: 1, seed: seed + 3, warp: [wx, wy, 0.2] });
    const large = cells(n, { cells: 20, jitter: 1, seed: seed + 4, warp: [wy, wx, 0.12] });
    const grit = noise(n, { cells: 60, octaves: 3, seed: seed + 5 });
    for (let i = 0; i < s.height.length; i++) {
      const lay = (c: typeof small, salt: number, share: number, high: number, reach: number) => {
        const id = c.id[i]!;
        if (hash01(id, salt, seed) > share) return 0;
        const e = c.edge[i]!;
        const on = smooth(0.02, 0.07, e);
        if (!(on > 0)) return 0;
        const tone = 0.68 + 0.62 * hash01(id, salt + 1, seed);
        const w = hash01(id, salt + 2, seed) ** 2;
        const mix = (q: 0 | 1 | 2) =>
          (main[q] + (warmC[q] - main[q]) * w) * tone * (1 + grit[i]! * (o.painted ? 0.03 : 0.09));
        s.paint.mix(i, [mix(0), mix(1), mix(2)], on);
        s.height[i]! += (reach + high * Math.sqrt(smooth(0, 0.5, e)) - s.height[i]!) * on;
        return on;
      };
      s.paint.set(i, between);
      const a = lay(small, 10, 1, 0.012, 0);
      const b = lay(large, 20, 0.42, 0.02, 0.006);
      s.rough[i] = 0.95 - 0.2 * Math.max(a, b);
    }
    return s;
  },
};

const sand: Recipe = {
  label: 'Sand',
  note: 'sand with the ripples of the wind',
  group: 'GROUND',
  size: 3,
  colors: [
    { name: 'sand', natural: '#c9b083', painted: '#e0bf85' },
    { name: 'hollows', natural: '#9d8159', painted: '#bd9160' },
  ],
  blend: 0.5,
  strokes: { length: 44, width: 7, angle: 0.05, stray: 0.2, vary: 0.04 },
  make(o) {
    const { n, seed } = o;
    const s = blank(o, 0.95);
    const wx = noise(n, { cells: [3, 5], octaves: 4, gain: 0.45, seed: seed + 1 });
    const big = noise(n, { cells: 3, octaves: 3, seed: seed + 2 });
    const grit = noise(n, { cells: 200, octaves: 2, gain: 0.8, seed: seed + 3 });
    const forks = noise(n, { cells: [7, 5], octaves: 2, seed: seed + 4 });
    for (let y = 0, i = 0; y < n; y++)
      for (let x = 0; x < n; x++, i++) {
        const v = (y / n) * 32 + wx[i]! * 1.5 + 0.45 * forks[i]!;
        const p = v - Math.floor(v);
        // steep on the lee side
        const r = p < 0.68 ? smooth(0, 0.68, p) : 1 - smooth(0.68, 1, p);
        const k = 0.55 + 0.45 * smooth(-0.8, 0.8, big[i]!);
        s.height[i] = 0.007 * r * k + 0.006 * big[i]! + (o.painted ? 0.0001 : 0.0005) * grit[i]!;
        s.paint.mix(i, o.colors[1]!, 0.3 * (1 - r) * k);
        s.paint.mul(i, 1 + grit[i]! * (o.painted ? 0.02 : 0.08));
      }
    return s;
  },
};

const snow: Recipe = {
  label: 'Snow',
  note: 'fresh snow, softly blown, with blue in its hollows',
  group: 'GROUND',
  size: 4,
  colors: [
    { name: 'snow', natural: '#e9eef4', painted: '#e6eef8' },
    { name: 'hollows', natural: '#b7c7db', painted: '#a9c4e6' },
  ],
  blend: 0.5,
  strokes: { length: 60, width: 18, stray: 0.4, vary: 0.02 },
  hollow: 0.25,
  make(o) {
    const { n, seed } = o;
    const s = blank(o, 0.6);
    const drift = noise(n, { cells: [3, 6], octaves: 4, gain: 0.42, seed: seed + 1 });
    const crust = noise(n, { cells: 24, octaves: 4, gain: 0.6, seed: seed + 2 });
    const grain = noise(n, { cells: 240, octaves: 1, seed: seed + 3 });
    for (let i = 0; i < s.height.length; i++) {
      s.height[i] = 0.022 * drift[i]! + 0.0016 * crust[i]! + (o.painted ? 0.0001 : 0.0006) * grain[i]!;
      s.paint.mix(i, o.colors[1]!, 0.55 * smooth(0.2, 1.4, -drift[i]!) + 0.12 * clamp01(-crust[i]!));
      s.rough[i] = 0.62 + 0.12 * crust[i]!;
    }
    return s;
  },
};

const asphalt: Recipe = {
  label: 'Asphalt',
  note: 'road surface with grit, patches and cracks',
  group: 'GROUND',
  size: 3,
  colors: [
    { name: 'asphalt', natural: '#565658', painted: '#5f606a' },
    { name: 'grit', natural: '#8a8884', painted: '#8b8a92' },
    { name: 'cracks', natural: '#28282a', painted: '#2f2c38' },
  ],
  blend: 0.2,
  strokes: { length: 40, width: 12, stray: 0.7, vary: 0.05 },
  make(o) {
    const { n, seed } = o;
    const s = blank(o, 0.88);
    const grit = cells(n, { cells: 150, jitter: 1, seed: seed + 1 });
    const cloud = noise(n, { cells: 5, octaves: 5, seed: seed + 2 });
    const wx = noise(n, { cells: 6, octaves: 5, gain: 0.6, seed: seed + 3 });
    const wy = noise(n, { cells: 6, octaves: 5, gain: 0.6, seed: seed + 4 });
    const crack = cells(n, { cells: 4, jitter: 1, seed: seed + 5, warp: [wx, wy, 0.3] });
    const [, light, dark] = o.colors as [Vec3, Vec3, Vec3];
    for (let i = 0; i < s.height.length; i++) {
      const a = hash01(grit.id[i]!, 1, seed);
      const g = (1 - smooth(0.15, 0.5, grit.near[i]!)) * a;
      const open = o.wear * 1.4 * smooth(0.1, 0.7, cloud[i]! + 0.3);
      const c = clamp01(open) * (1 - smooth(0.003, 0.012, crack.edge[i]!));
      s.height[i] = 0.0016 * g + 0.003 * cloud[i]! - 0.006 * c;
      s.paint.mix(i, light, g * a * (o.painted ? 0.25 : 0.5));
      s.paint.mul(i, 1 + cloud[i]! * 0.09);
      s.paint.mix(i, dark, c * 0.9);
      s.rough[i] = 0.9 - 0.14 * g;
    }
    return s;
  },
};

const water: Recipe = {
  label: 'Water',
  note: 'small waves for ponds, harbours, puddles: bumps above all, for a smooth or see-through material',
  group: 'GROUND',
  size: 4,
  colors: [
    { name: 'water', natural: '#33565e', painted: '#3c7f8c' },
    { name: 'crests', natural: '#4d747a', painted: '#63aab0' },
  ],
  blend: 0.2,
  strokes: null,
  hollow: 0,
  edges: 0,
  make(o) {
    const { n, seed } = o;
    const s = blank(o, 0.06);
    const wx = noise(n, { cells: 5, octaves: 2, seed: seed + 1 });
    const wy = noise(n, { cells: 5, octaves: 2, seed: seed + 2 });
    const a = noise(n, { cells: [5, 8], octaves: 2, ridged: true, gain: 0.4, seed: seed + 3 });
    const b = noise(n, { cells: [13, 17], octaves: 2, gain: 0.4, seed: seed + 4 });
    const k = (n / 1024) * 34;
    for (let y = 0, i = 0; y < n; y++)
      for (let x = 0; x < n; x++, i++) {
        const u = x + wx[i]! * k;
        const v = y + wy[i]! * k;
        const h = 0.7 * sample(a, n, u, v) + 0.3 * sample(b, n, u, v);
        s.height[i] = 0.016 * h;
        s.paint.mix(i, o.colors[1]!, 0.6 * smooth(0, 1, h));
      }
    s.height = blur(s.height, n, (n / 1024) * 5);
    return s;
  },
};

export const GROUND_RECIPES = {
  GRASS: grass,
  FOREST_FLOOR: forest,
  SOIL: soil,
  GRAVEL: gravel,
  SAND: sand,
  SNOW: snow,
  ASPHALT: asphalt,
  WATER: water,
} as const satisfies Record<string, Recipe>;
