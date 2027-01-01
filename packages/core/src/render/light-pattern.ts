import type { LightData, LightPattern, LightPatternKind, WorldSettings } from '../doc/types';
import { Rng } from '../generate/random';
import type { MipTexture } from './textures';

/*
 * What a lamp shines through (`LightData.pattern`): leaves, blinds, a window, moving water, a picture. A
 * pattern is one more factor of the light beside its shadow, asked for the place that is lit. It lies in the
 * lamp's own axes: across the rays of a sun, across the way of a spot or an area light, around a point light.
 *
 * Slats, bars and windows are worked out by themselves, evened out over as wide a stretch as one pixel covers,
 * so that they never shimmer in the distance. All others are read from tiles that are drawn once and kept. The
 * net of light under water is followed ray by ray through a surface that moves, for every frame.
 *
 * A pattern is plain data (the path tracer hands its scene to workers); `patternAt` reads it.
 */

/** So far from a lamp that is no sun the pieces of its pattern have the size they are given (metres). */
export const PATTERN_AT = 3;

interface KindFacts {
  /** What one piece of it is, for people who choose its size. */
  piece: string;
  /** One thing in the middle of the light instead of many everywhere. */
  single: boolean;
  /** What it is unless told otherwise. */
  usual: { size: number; softness: number; speed: number };
  says: string;
}

export const LIGHT_PATTERNS: Record<LightPatternKind, KindFacts> = {
  LEAVES: {
    piece: 'a spot of light',
    single: false,
    usual: { size: 0.35, softness: 0.3, speed: 1 },
    says: 'Round spots of sun between the leaves of a tree, which dance in the wind',
  },
  BRANCHES: {
    piece: 'the reach of a branch',
    single: false,
    usual: { size: 1.2, softness: 0.2, speed: 1 },
    says: 'The shadow of bare branches: moonlight on a bedroom wall',
  },
  BLINDS: {
    piece: 'a slat with its gap',
    single: false,
    usual: { size: 0.14, softness: 0.25, speed: 0 },
    says: 'Stripes of light between slats: an office at night',
  },
  BARS: {
    piece: 'a bar with its gap',
    single: false,
    usual: { size: 0.35, softness: 0.15, speed: 0 },
    says: 'Upright bars: a cell, a fence, a stair rail',
  },
  GRID: {
    piece: 'a mesh',
    single: false,
    usual: { size: 0.3, softness: 0.15, speed: 0 },
    says: 'Bars both ways: a lattice, a wire fence, a factory window',
  },
  WINDOW: {
    piece: 'the height of the window',
    single: true,
    usual: { size: 2, softness: 0.1, speed: 0 },
    says: 'One window of two by three panes, thrown on a wall or a floor',
  },
  GLASS: {
    piece: 'the height of the window',
    single: true,
    usual: { size: 3, softness: 0.1, speed: 0 },
    says: 'A church window: coloured glass in lead, with a rose above',
  },
  WATER: {
    piece: 'a mesh of the net',
    single: false,
    usual: { size: 0.6, softness: 0.1, speed: 1 },
    says: 'The moving net of light that waves throw on the ground under them, or a pool on the ceiling',
  },
  CLOUDS: {
    piece: 'a cloud',
    single: false,
    usual: { size: 60, softness: 0.4, speed: 1 },
    says: 'Shadows of clouds that pass over the land (for a sun)',
  },
  STARS: {
    piece: 'the way from star to star',
    single: false,
    usual: { size: 0.5, softness: 0.05, speed: 0 },
    says: 'Small stars: the night light of a nursery',
  },
  SPOTS: {
    piece: 'the way from spot to spot',
    single: false,
    usual: { size: 0.5, softness: 0.1, speed: 1 },
    says: 'Rows of spots that wander: a mirror ball',
  },
  IMAGE: {
    piece: 'the height of the picture',
    single: true,
    usual: { size: 2, softness: 0, speed: 0 },
    says: 'A picture of the project, as a projector throws it',
  },
};

/** The pattern of a lamp for one moment, ready to be read. */
export interface LampPattern {
  kind: LightPatternKind;
  /** SUN across its rays, AHEAD from a place through a plane, AROUND to all sides. */
  way: 'SUN' | 'AHEAD' | 'AROUND';
  /** The lamp: its place, and its axes to the right, up and back. */
  o: [number, number, number];
  x: [number, number, number];
  y: [number, number, number];
  z: [number, number, number];
  /** Pieces a metre (SUN) or a unit of the way ahead; pieces around an AROUND lamp are whole ones. */
  scale: number;
  /** Turned about the lamp's axis. */
  turn: number;
  cos: number;
  sin: number;
  strength: number;
  /** Width over which slats and bars are evened out (pieces). */
  soft: number;
  /** Where the layers of a pattern have moved to (pieces). */
  moved: number[];
  /** The second layer of a pattern of two: its tile turned and made larger, as cosine and sine times 1 / size. */
  second: [number, number];
  /** Width of the tile that says where the crown of a tree is thin (pieces). */
  crown: number;
  tiles: PatternTile[];
  picture: MipTexture | null;
}

/** A square picture that goes on without a seam, and its reductions, each half as wide. */
export interface PatternTile {
  size: number;
  channels: 1 | 3;
  /** Pieces of the pattern along a side. */
  pieces: number;
  levels: Float32Array[];
}

const smooth = (a: number, b: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
const fract = (x: number): number => x - Math.floor(x);

// ------------------------------------------------------------------------------------------ tiles

function withLevels(base: Float32Array, size: number, channels: 1 | 3, pieces: number): PatternTile {
  const levels = [base];
  for (let n = size; n > 1; n >>= 1) {
    const from = levels[levels.length - 1];
    const m = n >> 1;
    const to = new Float32Array(m * m * channels);
    for (let j = 0; j < m; j++)
      for (let i = 0; i < m; i++)
        for (let c = 0; c < channels; c++) {
          const p = (2 * j * n + 2 * i) * channels + c;
          to[(j * m + i) * channels + c] =
            (from[p] + from[p + channels] + from[p + n * channels] + from[p + (n + 1) * channels]) / 4;
        }
    levels.push(to);
  }
  return { size, channels, pieces, levels };
}

/** Evens a tile out by about `radius` texels (a bell curve), around its edges. */
function softened(data: Float32Array, n: number, channels: 1 | 3, radius: number): Float32Array {
  if (radius < 0.3) return data;
  const reach = Math.min(n >> 1, Math.ceil(radius * 2.5));
  const weights = Array.from({ length: 2 * reach + 1 }, (_, k) =>
    Math.exp(-0.5 * ((k - reach) / radius) ** 2),
  );
  const all = weights.reduce((a, b) => a + b, 0);
  const pass = (from: Float32Array, step: number, line: number): Float32Array => {
    const to = new Float32Array(from.length);
    for (let j = 0; j < n; j++)
      for (let i = 0; i < n; i++)
        for (let c = 0; c < channels; c++) {
          let sum = 0;
          for (let k = -reach; k <= reach; k++)
            sum += from[(j * line + ((((i + k) % n) + n) % n) * step) * channels + c] * weights[k + reach];
          to[(j * line + i * step) * channels + c] = sum / all;
        }
    return to;
  };
  return pass(pass(data, 1, n), n, 1);
}

/** Lays round or star-shaped openings over a tile; `edge` is the distance to the rim (texels, inside above 0). */
function stamp(
  data: Float32Array,
  n: number,
  x: number,
  y: number,
  reach: number,
  light: number,
  edge: (dx: number, dy: number) => number,
): void {
  for (let j = Math.floor(y - reach - 1); j <= y + reach + 1; j++)
    for (let i = Math.floor(x - reach - 1); i <= x + reach + 1; i++) {
      const inside = Math.min(1, Math.max(0, edge(i + 0.5 - x, j + 0.5 - y) + 0.5));
      if (!inside) continue;
      const p = ((((j % n) + n) % n) * n + (((i % n) + n) % n)) | 0;
      data[p] = 1 - (1 - data[p]) * (1 - light * inside);
    }
}

const TILE = 256;

/** Openings between leaves: each throws a small round picture of the sun, and they lie over each other. */
function leaves(rng: Rng): Float32Array {
  const data = new Float32Array(TILE * TILE);
  const piece = TILE / 8;
  for (let k = 0; k < 150; k++) {
    // (many small ones, a few that two or three leaves leave between them)
    const r = piece * (0.14 + 0.44 * rng.next() ** 2.2);
    stamp(
      data,
      TILE,
      rng.next() * TILE,
      rng.next() * TILE,
      r,
      rng.range(0.35, 1),
      (dx, dy) => r - Math.hypot(dx, dy),
    );
  }
  return data;
}

/** Lumps of all sizes that go on without a seam, spread over 0 … 1. */
function lumps(rng: Rng, n: number, most: number, octaves: number): Float32Array {
  const data = new Float32Array(n * n);
  for (let o = 0, cells = most, share = 1; o < octaves; o++, cells *= 2, share *= 0.55) {
    const grid = Float32Array.from({ length: cells * cells }, () => rng.next());
    for (let j = 0; j < n; j++)
      for (let i = 0; i < n; i++) {
        const x = (i / n) * cells;
        const y = (j / n) * cells;
        const [x0, y0] = [Math.floor(x), Math.floor(y)];
        const [fx, fy] = [smooth(0, 1, x - x0), smooth(0, 1, y - y0)];
        const g = (a: number, b: number) => grid[(b % cells) * cells + (a % cells)];
        const top = g(x0, y0) + (g(x0 + 1, y0) - g(x0, y0)) * fx;
        const low = g(x0, y0 + 1) + (g(x0 + 1, y0 + 1) - g(x0, y0 + 1)) * fx;
        data[j * n + i] += share * (top + (low - top) * fy);
      }
  }
  let [least, greatest] = [Infinity, -Infinity];
  for (const v of data) [least, greatest] = [Math.min(least, v), Math.max(greatest, v)];
  return data.map((v) => (v - least) / (greatest - least || 1));
}

/** Bare branches: every one forks, and its twigs get thinner. What is left of the light between them. */
function branches(rng: Rng, n: number): Float32Array {
  const dark = new Float32Array(n * n);
  const line = (x0: number, y0: number, x1: number, y1: number, w0: number, w1: number): void => {
    const [dx, dy] = [x1 - x0, y1 - y0];
    const l2 = dx * dx + dy * dy || 1;
    stamp(dark, n, (x0 + x1) / 2, (y0 + y1) / 2, Math.sqrt(l2) / 2 + w0, 1, (ax, ay) => {
      const t = Math.min(1, Math.max(0, (ax * dx + ay * dy) / l2 + 0.5));
      return w0 + (w1 - w0) * t - Math.hypot(ax - (t - 0.5) * dx, ay - (t - 0.5) * dy);
    });
  };
  const PARTS = 7;
  const grow = (x: number, y: number, angle: number, long: number, wide: number, left: number): void => {
    let [px, py, a, w] = [x, y, angle, wide];
    const bow = rng.range(-0.09, 0.09);
    for (let k = 1; k <= PARTS; k++) {
      a += bow + rng.range(-0.16, 0.16);
      const [qx, qy] = [px + (Math.cos(a) * long) / PARTS, py - (Math.sin(a) * long) / PARTS];
      const thinner = w * (1 - 0.72 / PARTS);
      line(px, py, qx, qy, w, thinner);
      [px, py, w] = [qx, qy, thinner];
      if (left > 0 && k > 1 && k % 2 === 0)
        grow(
          px,
          py,
          a + (k % 4 ? 1 : -1) * rng.range(0.45, 0.95),
          long * rng.range(0.4, 0.62) * (1.15 - k / (2 * PARTS)),
          w * rng.range(0.5, 0.66),
          left - 1,
        );
    }
  };
  for (let k = 0; k < 5; k++) {
    const left = k % 2 === 1;
    grow(
      rng.next() * n,
      ((k + rng.range(0.1, 0.9)) / 5) * n,
      (left ? Math.PI : 0) + (left ? -1 : 1) * rng.range(-0.25, 0.7),
      n * rng.range(0.35, 0.7),
      (n / 512) * rng.range(5, 10.5),
      3,
    );
  }
  return dark.map((v) => 1 - v);
}

/** Five-pointed stars in a loose order, each turned its own way. */
function stars(rng: Rng, n: number): Float32Array {
  const data = new Float32Array(n * n);
  const piece = n / 8;
  for (let j = 0; j < 8; j++)
    for (let i = 0; i < 8; i++) {
      const r = piece * rng.range(0.17, 0.34);
      const turn = rng.range(0, Math.PI);
      const x = (i + 0.5 + rng.range(-0.22, 0.22)) * piece;
      const y = (j + 0.5 + rng.range(-0.22, 0.22)) * piece;
      const half = Math.PI / 5;
      // the edge from a point (r, 0°) to the notch beside it (0.42 r, 36°), as a line
      const [bx, by] = [0.42 * r * Math.cos(half), 0.42 * r * Math.sin(half)];
      const l = Math.hypot(bx - r, by);
      const [ex, ey] = [by / l, (r - bx) / l];
      stamp(data, n, x, y, r, 1, (dx, dy) => {
        const a = Math.atan2(dy, dx) + turn;
        const b = Math.abs(a - Math.round(a / (2 * half)) * 2 * half);
        const d = Math.hypot(dx, dy);
        return ex * r - (ex * d * Math.cos(b) + ey * d * Math.sin(b));
      });
    }
  return data;
}

/** The spots of a mirror ball: rows, every other one moved by half a step. */
function spots(rng: Rng): Float32Array {
  const data = new Float32Array(TILE * TILE);
  const piece = TILE / 8;
  for (let j = 0; j < 8; j++)
    for (let i = 0; i < 8; i++) {
      const [w, h] = [piece * rng.range(0.19, 0.25), piece * rng.range(0.19, 0.25)];
      stamp(
        data,
        TILE,
        (i + (j % 2) / 2 + 0.25 + rng.range(-0.05, 0.05)) * piece,
        (j + 0.5 + rng.range(-0.05, 0.05)) * piece,
        Math.max(w, h),
        rng.range(0.55, 1),
        (dx, dy) => (1 - (Math.abs(dx / w) ** 3 + Math.abs(dy / h) ** 3) ** (1 / 3)) * Math.min(w, h),
      );
    }
  return data;
}

/** What coloured glass lets through (linear). */
const GLASS: readonly (readonly [number, number, number])[] = [
  [0.86, 0.035, 0.045],
  [0.045, 0.14, 0.95],
  [0.05, 0.55, 0.16],
  [1, 0.5, 0.05],
  [0.4, 0.07, 0.72],
  [0.1, 0.55, 0.85],
];
const PALE: readonly (readonly [number, number, number])[] = [
  [1, 0.88, 0.62],
  [0.85, 0.95, 0.8],
  [0.95, 0.75, 0.5],
];

/** A window with a pointed arch: a rose above, two lights of lozenges below, a coloured border round all. */
function churchWindow(rng: Rng, n: number): Float32Array {
  const data = new Float32Array(n * n * 3);
  const first = rng.int(0, GLASS.length - 1);
  const colour = (k: number) => GLASS[(((first + k) % GLASS.length) + GLASS.length) % GLASS.length];
  const lozenge = new Map<number, readonly [number, number, number]>();
  const [W, SPRING, LEAD] = [0.25, 0.055, 1.1 / n];
  /** How far a place lies inside the arch: straight sides, above them two arcs that meet in a point. */
  const inside = (x: number, y: number): number => {
    const side = W - Math.abs(x);
    if (y <= SPRING) return Math.min(side, y + 0.47);
    const r = 2 * W * 0.985;
    return Math.min(side, r - Math.hypot(Math.abs(x) + r - W, y - SPRING));
  };
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++) {
      const x = (i + 0.5) / n - 0.5;
      const y = 0.5 - (j + 0.5) / n;
      const d = inside(x, y);
      if (d <= 0) continue;
      let c: readonly [number, number, number];
      /** Way to the next lead. */
      let lead: number;
      const [rx, ry] = [x, y - 0.125];
      const ring = Math.hypot(rx, ry);
      if (d < 0.034) {
        const along = (Math.abs(x) > W - 0.05 && y < SPRING ? y : Math.atan2(y - SPRING, x) * W) * 15;
        c = colour(Math.floor(along) % 2 ? 0 : 1);
        lead = Math.min(d, 0.034 - d, Math.min(fract(along), 1 - fract(along)) / 15);
      } else if (ring < 0.15) {
        const petal = (Math.atan2(rx, ry) / (2 * Math.PI)) * 8;
        const p = Math.round(petal);
        const off = Math.abs(petal - p) * 2 * Math.PI * (ring / 8);
        const gap = Math.PI * (ring / 8) - off;
        if (ring < 0.027) [c, lead] = [colour(3), 0.027 - ring];
        else if (ring < 0.105) [c, lead] = [colour(p % 2 ? 0 : 1), Math.min(ring - 0.027, 0.105 - ring, gap)];
        else [c, lead] = [colour(p % 2 ? 3 : 2), Math.min(ring - 0.105, 0.15 - ring, gap)];
      } else {
        const [a, b] = [(x + y * 0.62) / 0.062, (x - y * 0.62) / 0.062];
        const key = Math.floor(a) * 64 + Math.floor(b);
        let own = lozenge.get(key);
        if (!own) lozenge.set(key, (own = rng.chance(0.3) ? rng.pick(GLASS) : rng.pick(PALE)));
        c = own;
        const to = (v: number) => Math.min(fract(v), 1 - fract(v)) * 0.062 * 0.85;
        lead = Math.min(to(a), to(b), d - 0.034, ring - 0.15);
        // the stone between the two lights
        if (y < SPRING) lead = Math.min(lead, Math.abs(x) - 0.009);
      }
      const k = smooth(LEAD, 2.4 * LEAD, lead);
      // (glass blown by hand is thicker here and thinner there)
      const uneven = 0.86 + 0.14 * Math.sin(41 * x + 17 * Math.sin(23 * y)) * Math.cos(37 * y);
      for (let q = 0; q < 3; q++) data[(j * n + i) * 3 + q] = c[q] * k * uneven;
    }
  return data;
}

/** Waves over the ground: whole waves along a tile, so that it goes on without a seam. */
function waterNet(rng: Rng, seconds: number, n: number): Float32Array {
  const count = 11;
  const waves = Array.from({ length: count }, (_, k) => {
    const long = 2.2 + (k / (count - 1)) * 4.6;
    const angle = k * 2.399963 + rng.range(-0.3, 0.3);
    const [kx, ky] = [Math.round(Math.cos(angle) * long), Math.round(Math.sin(angle) * long)];
    const k2 = kx * kx + ky * ky || 1;
    // each bends the light about as much as the others: small waves are low
    return {
      kx,
      ky,
      lift: 1 / k2,
      phase: rng.range(0, 2 * Math.PI) + 1.05 * Math.sqrt(Math.sqrt(k2)) * seconds,
    };
  });
  // so deep that the rays just begin to cross: a net of fine lines
  const depth = (1.15 * Math.SQRT2) / Math.sqrt(count) / (2 * Math.PI);
  const rays = 2 * n;
  const data = new Float32Array(n * n);
  const turn = (2 * Math.PI) / rays;
  const c = new Float64Array(count);
  const s = new Float64Array(count);
  const steps = waves.map((w) => [Math.cos(w.kx * turn), Math.sin(w.kx * turn)]);
  for (let j = 0; j < rays; j++) {
    for (let k = 0; k < count; k++) {
      const a = waves[k].ky * turn * j + waves[k].phase;
      c[k] = Math.cos(a);
      s[k] = Math.sin(a);
    }
    for (let i = 0; i < rays; i++) {
      let [gx, gy] = [0, 0];
      for (let k = 0; k < count; k++) {
        const w = waves[k];
        gx += w.kx * w.lift * c[k];
        gy += w.ky * w.lift * c[k];
        const next = c[k] * steps[k][0] - s[k] * steps[k][1];
        s[k] = s[k] * steps[k][0] + c[k] * steps[k][1];
        c[k] = next;
      }
      const x = (i / rays + gx * depth) * n + n;
      const y = (j / rays + gy * depth) * n + n;
      const [x0, y0] = [Math.floor(x), Math.floor(y)];
      const [fx, fy] = [x - x0, y - y0];
      const [a0, a1, b0, b1] = [x0 % n, (x0 + 1) % n, (y0 % n) * n, ((y0 + 1) % n) * n];
      data[b0 + a0] += (1 - fx) * (1 - fy) * 0.25;
      data[b0 + a1] += fx * (1 - fy) * 0.25;
      data[b1 + a0] += (1 - fx) * fy * 0.25;
      data[b1 + a1] += fx * fy * 0.25;
    }
  }
  return data;
}

/** Tiles drawn lately, by what they show. */
const kept = new Map<string, PatternTile>();
const KEEP = 24;

function tileOf(key: string, make: () => PatternTile): PatternTile {
  const old = kept.get(key);
  if (old) {
    kept.delete(key);
    kept.set(key, old);
    return old;
  }
  const made = make();
  kept.set(key, made);
  if (kept.size > KEEP) kept.delete(kept.keys().next().value!);
  return made;
}

/**
 * The tiles of a pattern: the one that tells, and for some a second that hides that it repeats. `coarse`:
 * water, which needs another one for every frame, in a quarter of the time.
 */
function tilesOf(p: LightPattern, seconds: number, coarse: boolean): PatternTile[] {
  const soft = Math.round(Math.min(1, Math.max(0, p.softness)) * 64) / 64;
  const seed = Math.trunc(p.seed) || 0;
  /** A tile of `pieces` by `pieces`, evened out over `blur` of a piece at a softness of 1. */
  const made = (
    salt: number,
    size: number,
    pieces: number,
    blur: number,
    draw: (rng: Rng, size: number) => Float32Array,
  ): PatternTile =>
    tileOf(`${p.kind}:${salt}:${size}:${seed}:${blur ? soft : 0}`, () =>
      withLevels(
        softened(draw(new Rng(seed, salt), size), size, 1, (soft * blur * size) / pieces),
        size,
        1,
        pieces,
      ),
    );
  switch (p.kind) {
    case 'LEAVES':
      return [made(1, TILE, 8, 0.34, leaves), made(2, TILE / 2, 9, 0, (rng, n) => lumps(rng, n, 3, 3))];
    case 'BRANCHES':
      return [made(3, 512, 4, 0.1, branches)];
    case 'CLOUDS':
      return [made(4, TILE, 4, 0.12, (rng, n) => lumps(rng, n, 4, 4))];
    case 'STARS':
      return [made(5, 512, 8, 0.16, stars)];
    case 'SPOTS':
      return [made(6, TILE, 8, 0.2, spots)];
    case 'GLASS': {
      const n = 512;
      return [
        tileOf(`glass:${seed}:${soft}`, () =>
          withLevels(softened(churchWindow(new Rng(seed, 7), n), n, 3, soft * 0.06 * n), n, 3, 1),
        ),
      ];
    }
    case 'WATER': {
      const n = coarse ? 128 : 256;
      const t = Math.round(seconds * 1000) / 1000;
      return [
        tileOf(`water:${seed}:${soft}:${t}:${n}`, () =>
          withLevels(
            softened(waterNet(new Rng(seed, 8), t, n), n, 1, (0.03 + soft * 0.34) * (n / 6)),
            n,
            1,
            6,
          ),
        ),
      ];
    }
    default:
      return [];
  }
}

// ------------------------------------------------------------------------------------------ the pattern of a lamp

/** Where the layers of a pattern are after `t` seconds, in pieces. */
function movedTo(p: LightPattern, t: number): number[] {
  const phase = (Math.trunc(p.seed) || 0) * 1.7;
  const s = (f: number, a: number) => Math.sin(f * t + a + phase);
  switch (p.kind) {
    case 'LEAVES': {
      // gusts move the crown, and the leaves of each twig tremble on their own
      const gust = 0.16 * s(0.52, 0) + 0.1 * s(0.83, 2);
      return [
        gust + 0.07 * s(2.3, 1),
        0.5 * gust + 0.05 * s(2.9, 4),
        1.25 * gust + 0.09 * s(1.9, 5),
        0.35 * gust + 0.06 * s(3.3, 3),
        0.5 * gust,
        0.3 * gust,
      ];
    }
    case 'BRANCHES':
      return [0.035 * s(0.7, 0) + 0.018 * s(1.9, 1), 0.02 * s(0.9, 2) + 0.01 * s(2.6, 3)];
    case 'CLOUDS':
      // (metres a second, whatever their size)
      return [(-5 * t) / p.size, (-1.5 * t) / p.size];
    case 'STARS':
    case 'SPOTS':
      return [-0.35 * t, 0];
    default:
      return [];
  }
}

/** How the second layer of a pattern lies over the first (`LampPattern.second`). */
const SECOND: Partial<Record<LightPatternKind, [number, number]>> = {
  LEAVES: [0.58, 0.44],
  BRANCHES: [0.47, 0.36],
  CLOUDS: [0.41, 0.23],
  WATER: [0.74, 0.29],
};
const CROWN = 21;

const unit = (M: ArrayLike<number>, k: number): [number, number, number] => {
  const l = Math.hypot(M[k], M[k + 1], M[k + 2]) || 1;
  return [M[k] / l, M[k + 1] / l, M[k + 2] / l];
};

/**
 * The pattern of an evaluated lamp, or null when nothing stands in its light. `picture` gives an image of the
 * project with its reductions; `coarse` is for a view that plays.
 */
export function lampPattern(
  light: Pick<LightData, 'type' | 'pattern'>,
  worldMatrix: ArrayLike<number>,
  picture: (image: string) => MipTexture | null,
  coarse = false,
): LampPattern | null {
  const p = light.pattern;
  if (!p || !(p.strength > 0) || !(p.size > 0) || !LIGHT_PATTERNS[p.kind]) return null;
  const image = p.kind === 'IMAGE' && p.image ? picture(p.image) : null;
  if (p.kind === 'IMAGE' && !image) return null;
  const { single } = LIGHT_PATTERNS[p.kind];
  const way = light.type === 'SUN' ? 'SUN' : light.type === 'POINT' && !single ? 'AROUND' : 'AHEAD';
  const seconds = (Number.isFinite(p.time) ? p.time! : 0) * p.speed;
  const tiles = tilesOf(p, seconds, coarse);
  let scale = way === 'SUN' ? 1 / p.size : PATTERN_AT / p.size;
  let second = SECOND[p.kind] ?? [0, 0];
  let crown = CROWN;
  if (way === 'AROUND') {
    // whole tiles of every layer around the lamp, so that no seam shows
    const pieces = tiles[0]?.pieces ?? 1;
    const tilesAround = Math.max(1, Math.round((2 * Math.PI * scale) / pieces));
    const around = tilesAround * pieces;
    scale = around / (2 * Math.PI);
    second = [
      Math.max(1, Math.round(second[0] * tilesAround)) / tilesAround,
      Math.round(second[1] * tilesAround) / tilesAround,
    ];
    crown = around / Math.max(1, Math.round(around / CROWN));
  }
  const turn = Number.isFinite(p.turn) ? p.turn : 0;
  return {
    kind: p.kind,
    way,
    o: [worldMatrix[12], worldMatrix[13], worldMatrix[14]],
    x: unit(worldMatrix, 0),
    y: unit(worldMatrix, 4),
    z: unit(worldMatrix, 8),
    scale,
    turn,
    cos: Math.cos(turn),
    sin: Math.sin(turn),
    strength: Math.min(1, p.strength),
    soft: Math.min(1, Math.max(0, p.softness)),
    moved: movedTo(p, seconds),
    second,
    crown,
    tiles,
    picture: image,
  };
}

// ------------------------------------------------------------------------------------------ reading it

const got = new Float64Array(3);

/** Which of its reductions shows a tile evened out over `wide` of its sides (with a share of the next). */
const levelOf = (levels: number, size: number, wide: number): number =>
  Math.min(levels - 1, Math.max(0, Math.log2(Math.max(1e-9, wide * size))));

/** Reads a tile of one channel, which goes on for ever, at a place given in its own sides. */
function readTile(t: PatternTile, u: number, v: number, wide: number): number {
  const level = levelOf(t.levels.length, t.size, wide);
  const first = Math.floor(level);
  const rest = level - first;
  const [fu, fv] = [fract(u), fract(v)];
  let value = 0;
  for (let k = first; ; k++) {
    const n = t.size >> k;
    const data = t.levels[k];
    const x = fu * n - 0.5;
    const y = fv * n - 0.5;
    const x0 = Math.floor(x);
    const y0 = Math.floor(y);
    const fx = x - x0;
    // (the size of a tile is a power of two)
    const i0 = x0 & (n - 1);
    const i1 = (x0 + 1) & (n - 1);
    const j0 = (y0 & (n - 1)) * n;
    const j1 = ((y0 + 1) & (n - 1)) * n;
    const top = data[j0 + i0] + (data[j0 + i1] - data[j0 + i0]) * fx;
    const low = data[j1 + i0] + (data[j1 + i1] - data[j1 + i0]) * fx;
    const here = top + (low - top) * (y - y0);
    if (k > first) return value + rest * here;
    if (!rest) return here;
    value = (1 - rest) * here;
  }
}

/** Reads a tile of three channels that shows one thing and is dark around it; into `got`. */
function readSingle(t: PatternTile, u: number, v: number, wide: number): void {
  got[0] = got[1] = got[2] = 0;
  const level = levelOf(t.levels.length, t.size, wide);
  const first = Math.floor(level);
  const rest = level - first;
  for (let k = first; k <= first + (rest > 0 ? 1 : 0); k++) {
    const n = t.size >> k;
    const data = t.levels[k];
    const x = u * n - 0.5;
    const y = v * n - 0.5;
    const x0 = Math.floor(x);
    const y0 = Math.floor(y);
    for (let q = 0; q < 4; q++) {
      const i = x0 + (q & 1);
      const j = y0 + (q >> 1);
      if (i < 0 || j < 0 || i >= n || j >= n) continue;
      const w =
        (k === first ? 1 - rest : rest) * (q & 1 ? x - x0 : 1 - x + x0) * (q >> 1 ? y - y0 : 1 - y + y0);
      for (let c = 0; c < 3; c++) got[c] += w * data[(j * n + i) * 3 + c];
    }
  }
}

/** Reads a picture (0 … 1 both ways, y down), evened out over `wide` of its height; into `got`. */
function readPicture(t: MipTexture, u: number, v: number, wide: number): void {
  got[0] = got[1] = got[2] = 0;
  if (u < 0 || v < 0 || u > 1 || v > 1) return;
  const level = levelOf(t.levels.length, t.levels[0].height, wide);
  const first = Math.floor(level);
  const rest = level - first;
  for (let k = first; k <= first + (rest > 0 ? 1 : 0); k++) {
    const share = k === first ? 1 - rest : rest;
    const { width, height, data } = t.levels[k];
    const x = u * width - 0.5;
    const y = v * height - 0.5;
    const x0 = Math.floor(x);
    const y0 = Math.floor(y);
    for (let q = 0; q < 4; q++) {
      const i = x0 + (q & 1);
      const j = y0 + (q >> 1);
      if (i < 0 || j < 0 || i >= width || j >= height) continue;
      const w = share * (q & 1 ? x - x0 : 1 - x + x0) * (q >> 1 ? y - y0 : 1 - y + y0);
      const p = (j * width + i) * 4;
      // (what is see-through in the picture lets no light through the projector)
      const a = (w * data[p + 3]) / 255;
      for (let c = 0; c < 3; c++) got[c] += a * t.table[data[p + c]];
    }
  }
}

/** Share of a stretch of width `w` around x that lies in the gaps of a row of bars (one a piece; 0 lies in a gap). */
function gaps(at: number, open: number, w: number): number {
  const x = at + 0.5;
  const from = (1 - open) / 2;
  if (w < 1e-4) {
    const f = fract(x);
    return f >= from && f < from + open ? 1 : 0;
  }
  const upTo = (v: number) => Math.floor(v) * open + Math.min(open, Math.max(0, fract(v) - from));
  return Math.max(0, (upTo(x + w / 2) - upTo(x - w / 2)) / w);
}

/** The same for the panes of one window that is `wide` across: `count` of them, `bar` between, `frame` outside. */
function panes(x: number, wide: number, count: number, frame: number, bar: number, w: number): number {
  const pane = (wide - 2 * frame - (count - 1) * bar) / count;
  const stretch = Math.max(1e-4, w);
  let open = 0;
  for (let k = 0; k < count; k++) {
    const a = -wide / 2 + frame + k * (pane + bar);
    open += Math.max(0, Math.min(x + stretch / 2, a + pane) - Math.max(x - stretch / 2, a));
  }
  return Math.min(1, open / stretch);
}

/**
 * How much of a lamp's light its pattern lets through to a place, for each colour, into out. `grain`: the
 * size of what is looked at there at once (metres): a pixel, or a step along a beam.
 */
export function patternAt(
  p: LampPattern,
  px: number,
  py: number,
  pz: number,
  grain: number,
  out: Float64Array,
): void {
  const dx = px - p.o[0];
  const dy = py - p.o[1];
  const dz = pz - p.o[2];
  let a = dx * p.x[0] + dy * p.x[1] + dz * p.x[2];
  let b = dx * p.y[0] + dy * p.y[1] + dz * p.y[2];
  let wide = grain * p.scale;
  if (p.way === 'AHEAD') {
    const ahead = -(dx * p.z[0] + dy * p.z[1] + dz * p.z[2]);
    if (!(ahead > 1e-6)) {
      out[0] = out[1] = out[2] = 1 - p.strength;
      return;
    }
    a /= ahead;
    b /= ahead;
    wide /= ahead;
  } else if (p.way === 'AROUND') {
    // around the lamp's upright axis; up and down as on a seaman's map, so that stars stay stars
    const c = -(dx * p.z[0] + dy * p.z[1] + dz * p.z[2]);
    const flat = Math.max(1e-6, Math.hypot(a, c));
    wide /= flat;
    b = Math.asinh(b / flat);
    a = Math.atan2(a, c) + p.turn;
  }
  a *= p.scale;
  b *= p.scale;
  const u = p.way === 'AROUND' ? a : a * p.cos + b * p.sin;
  const v = p.way === 'AROUND' ? b : b * p.cos - a * p.sin;
  const m = p.moved;
  const k = p.tiles.length ? 1 / p.tiles[0].pieces : 1;
  const [turned, across] = p.second;
  const larger = Math.hypot(turned, across);
  /** What all three colours get alike; the coloured ones fill `got`. */
  let all = -1;
  switch (p.kind) {
    case 'BLINDS':
      all = gaps(v, 0.56, p.soft * 0.9 + wide);
      break;
    case 'BARS':
      all = gaps(u, 0.78, p.soft * 0.9 + wide);
      break;
    case 'GRID': {
      const w = p.soft * 0.9 + wide;
      all = gaps(u, 0.84, w) * gaps(v, 0.84, w);
      break;
    }
    case 'WINDOW': {
      const w = p.soft * 0.3 + wide;
      all = panes(u, 0.68, 2, 0.012, 0.035, w) * panes(v, 1, 3, 0.012, 0.03, w);
      break;
    }
    case 'GLASS':
      readSingle(p.tiles[0], u + 0.5, 0.5 - v, wide);
      break;
    case 'IMAGE': {
      const t = p.picture!.levels[0];
      readPicture(p.picture!, (u * t.height) / t.width + 0.5, 0.5 - v, p.soft * 0.5 + wide);
      break;
    }
    case 'LEAVES': {
      const t = p.tiles[0];
      const near = readTile(t, (u + m[0]) * k, (v + m[1]) * k, wide * k);
      // the same openings once more, turned and larger: from higher up in the tree
      const far = readTile(
        t,
        (u * turned - v * across + m[2]) * k + 0.37,
        (v * turned + u * across + m[3]) * k + 0.61,
        (wide + 0.12) * larger * k,
      );
      const crown = readTile(p.tiles[1], (u + m[4]) / p.crown, (v + m[5]) / p.crown, wide / p.crown);
      const thin = smooth(0.2, 0.8, crown);
      all = 1 - Math.exp(-1.9 * (near * (0.3 + 0.9 * thin) + 0.55 * far * thin * thin));
      break;
    }
    case 'BRANCHES': {
      const t = p.tiles[0];
      const near = readTile(t, (u + m[0]) * k, (v + m[1]) * k, wide * k);
      // others farther from what they fall on: larger, softer and paler
      const far = readTile(
        t,
        (u * turned - v * across - 0.6 * m[0]) * k + 0.43,
        (v * turned + u * across + 0.7 * m[1]) * k + 0.19,
        (wide + 0.07) * larger * k,
      );
      all = near * (0.35 + 0.65 * far);
      break;
    }
    case 'CLOUDS': {
      const t = p.tiles[0];
      const one = readTile(t, (u + m[0]) * k, (v + m[1]) * k, wide * k);
      const two = readTile(
        t,
        ((u + m[0]) * turned - (v + m[1]) * across) * k + 0.3,
        ((v + m[1]) * turned + (u + m[0]) * across) * k + 0.7,
        wide * larger * k,
      );
      const edge = 0.02 + 0.22 * p.soft;
      all = 1 - 0.86 * smooth(0.54 - edge, 0.54 + edge, 0.56 * one + 0.44 * two);
      break;
    }
    case 'WATER': {
      const t = p.tiles[0];
      const one = readTile(t, u * k, v * k, wide * k);
      // (a second net across the first hides that it repeats)
      const two = readTile(
        t,
        (u * turned - v * across) * k + 0.41,
        (v * turned + u * across) * k + 0.23,
        wide * larger * k,
      );
      all = 0.62 * one + 0.38 * two;
      break;
    }
    default:
      all = readTile(p.tiles[0], (u + m[0]) * k, (v + m[1]) * k, wide * k);
  }
  if (all >= 0) {
    out[0] = out[1] = out[2] = 1 + (all - 1) * p.strength;
    return;
  }
  for (let c = 0; c < 3; c++) out[c] = 1 + (got[c] - 1) * p.strength;
}

/** What the sun of the world shines through (`WorldSettings.sun_pattern`): its rays come from `toSun`. */
export function sunPattern(
  world: Pick<WorldSettings, 'sun_pattern'>,
  toSun: ArrayLike<number>,
  picture: (image: string) => MipTexture | null,
  coarse = false,
): LampPattern | null {
  if (!world.sun_pattern) return null;
  const [x, y, z] = [toSun[0], toSun[1], toSun[2]];
  // level to the right, and up across the rays; under a sun straight above, as on a map
  const flat = Math.hypot(x, y);
  const r = flat > 1e-4 ? [-y / flat, x / flat, 0] : [1, 0, 0];
  const u = [y * r[2] - z * r[1], z * r[0] - x * r[2], x * r[1] - y * r[0]];
  return lampPattern(
    { type: 'SUN', pattern: world.sun_pattern },
    [...r, 0, ...u, 0, x, y, z, 0, 0, 0, 0, 1],
    picture,
    coarse,
  );
}

/**
 * Share of a lamp's light that its pattern lets through in the mean: of one window or picture within its
 * outline. Null when there is none to be shown.
 */
export function letThrough(
  light: Pick<LightData, 'type' | 'pattern'>,
  picture: (image: string) => MipTexture | null,
): number | null {
  const p = lampPattern({ ...light, type: 'SUN' }, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], picture);
  if (!p) return null;
  const { single } = LIGHT_PATTERNS[p.kind];
  const image = p.picture?.levels[0];
  const wide = p.kind === 'WINDOW' ? 0.68 : p.kind === 'GLASS' ? 0.5 : image ? image.width / image.height : 1;
  const n = 32;
  // (many pieces, in steps that meet a row of slats at every place; each stands for what lies around it)
  const reach = (single ? 1 : 0.618 * n) / p.scale;
  const c = new Float64Array(3);
  let sum = 0;
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++) {
      const u = ((i + 0.5) / n - 0.5) * reach * (single ? wide : 1);
      const v = ((j + 0.5) / n - 0.5) * reach;
      patternAt(p, u * p.cos - v * p.sin, u * p.sin + v * p.cos, 0, reach / n, c);
      sum += 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
    }
  return sum / (n * n);
}
