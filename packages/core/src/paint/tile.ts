/*
 * Fields that repeat without a seam: the building blocks of the generated textures. A field is a square of
 * n × n numbers, row by row from the top; whatever is read beyond an edge comes from the opposite one. All
 * randomness comes from integer hashes of a seed and a cell.
 */

/** A square, tileable field. */
export type Field = Float32Array;

/** A hash of three integers and a seed, 0 … 1 (not included). */
export function hash01(a: number, b: number, seed: number): number {
  let h = Math.imul(a ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(b + 0x7f4a7c15, 0xc2b2ae35);
  h = Math.imul(h ^ (h >>> 15) ^ Math.imul(seed + 0x2545f491, 0x27d4eb2f), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  h ^= h >>> 16;
  return (h >>> 8) / 16777216;
}

/** Numbers one after the other from a seed. */
export function sequence(seed: number): () => number {
  let i = 0;
  return () => hash01(i++, 0x51ab, seed);
}

const DIRECTIONS = Array.from({ length: 32 }, (_, i) => [
  Math.cos((i * Math.PI) / 16) * 1.45,
  Math.sin((i * Math.PI) / 16) * 1.45,
]);

const mod = (a: number, n: number) => ((a % n) + n) % n;

/** Adds gradient noise with cx × cy cells to a field: about −1 … 1 times `gain`. */
function addNoise(out: Field, n: number, cx: number, cy: number, seed: number, gain: number, fold: number) {
  const gx = new Float32Array(cx + 1);
  const gy = new Float32Array(cx + 1);
  const hx = new Float32Array(cx + 1);
  const hy = new Float32Array(cx + 1);
  let row = -1;
  for (let y = 0; y < n; y++) {
    const v = ((y + 0.5) * cy) / n;
    const iy = Math.floor(v);
    const fy = v - iy;
    if (iy !== row) {
      row = iy;
      for (let i = 0; i <= cx; i++) {
        const a = DIRECTIONS[(hash01(i % cx, iy, seed) * 32) | 0]!;
        const b = DIRECTIONS[(hash01(i % cx, (iy + 1) % cy, seed) * 32) | 0]!;
        gx[i] = a[0]!;
        gy[i] = a[1]!;
        hx[i] = b[0]!;
        hy[i] = b[1]!;
      }
    }
    const sy = fy * fy * fy * (fy * (fy * 6 - 15) + 10);
    const o = y * n;
    for (let x = 0; x < n; x++) {
      const u = ((x + 0.5) * cx) / n;
      const i = u | 0;
      const fx = u - i;
      const sx = fx * fx * fx * (fx * (fx * 6 - 15) + 10);
      const a = gx[i]! * fx + gy[i]! * fy;
      const b = gx[i + 1]! * (fx - 1) + gy[i + 1]! * fy;
      const c = hx[i]! * fx + hy[i]! * (fy - 1);
      const d = hx[i + 1]! * (fx - 1) + hy[i + 1]! * (fy - 1);
      const p = a + (b - a) * sx;
      const q = c + (d - c) * sx;
      const w = p + (q - p) * sy;
      out[o + x]! += gain * (fold ? 1 - 2 * Math.abs(w) : w);
    }
  }
}

export interface NoiseOptions {
  /** Cells across and down of the coarsest octave. */
  cells: number | readonly [number, number];
  octaves?: number;
  /** Share of each octave of the one before (default 0.5). */
  gain?: number;
  /** Ridges instead of hills. */
  ridged?: boolean;
  seed: number;
}

/** Fractal noise, about −1 … 1 with mean near 0 (ridged: ridges at 1). */
export function noise(n: number, o: NoiseOptions): Field {
  const out = new Float32Array(n * n);
  let [cx, cy] = typeof o.cells === 'number' ? [o.cells, o.cells] : o.cells;
  const gain = o.gain ?? 0.5;
  let g = 1;
  let sum = 0;
  for (let k = 0; k < (o.octaves ?? 4); k++) {
    if (cx > n / 2 && cy > n / 2) break;
    addNoise(out, n, Math.min(cx, n), Math.min(cy, n), o.seed + k * 101, g, o.ridged ? 1 : 0);
    sum += g * g;
    g *= gain;
    cx *= 2;
    cy *= 2;
  }
  const s = 1 / Math.sqrt(sum || 1);
  for (let i = 0; i < out.length; i++) out[i]! *= s;
  return out;
}

/** A field read between its points, wrapping round. x and y in points. */
export function sample(f: Field, n: number, x: number, y: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const x0 = mod(ix, n);
  const y0 = mod(iy, n) * n;
  const x1 = x0 + 1 === n ? 0 : x0 + 1;
  const y1 = y0 + n === n * n ? 0 : y0 + n;
  const a = f[y0 + x0]! + (f[y0 + x1]! - f[y0 + x0]!) * fx;
  const b = f[y1 + x0]! + (f[y1 + x1]! - f[y1 + x0]!) * fx;
  return a + (b - a) * fy;
}

/** A field bent by two others, times `amount` (points). */
export function warp(f: Field, n: number, wx: Field, wy: Field, amount: number): Field {
  const out = new Float32Array(f.length);
  for (let y = 0, i = 0; y < n; y++)
    for (let x = 0; x < n; x++, i++) out[i] = sample(f, n, x + wx[i]! * amount, y + wy[i]! * amount);
  return out;
}

/** A soft blur (three box passes) of about `radius` points, wrapping round. */
export function blur(f: Field, n: number, radius: number, along: 'both' | 'x' | 'y' = 'both'): Field {
  const r = Math.min(Math.round(radius), (n >> 1) - 1);
  if (r < 1) return f.slice();
  let a = f.slice();
  let b = new Float32Array(f.length);
  const k = 1 / (2 * r + 1);
  const across = () => {
    for (let o = 0; o < n * n; o += n) {
      let sum = 0;
      for (let i = -r; i <= r; i++) sum += a[o + mod(i, n)]!;
      for (let i = 0; i < n; i++) {
        b[o + i] = sum * k;
        const add = i + r + 1;
        const sub = i - r;
        sum += a[o + (add >= n ? add - n : add)]! - a[o + (sub < 0 ? sub + n : sub)]!;
      }
    }
    [a, b] = [b, a];
  };
  // (row by row, all columns at once: memory is read in its order)
  const sums = new Float64Array(n);
  const down = () => {
    sums.fill(0);
    for (let i = -r; i <= r; i++) {
      const o = mod(i, n) * n;
      for (let x = 0; x < n; x++) sums[x]! += a[o + x]!;
    }
    for (let i = 0; i < n; i++) {
      const o = i * n;
      const add = mod(i + r + 1, n) * n;
      const sub = mod(i - r, n) * n;
      for (let x = 0; x < n; x++) {
        const s = sums[x]!;
        b[o + x] = s * k;
        sums[x] = s + a[add + x]! - a[sub + x]!;
      }
    }
    [a, b] = [b, a];
  };
  for (let p = 0; p < 3; p++) {
    if (along !== 'y') across();
    if (along !== 'x') down();
  }
  return a;
}

/** Cells round scattered points (Worley): distances in cells of the mean size. */
export interface Cells {
  /** Distance to the nearest point. */
  near: Field;
  /** Distance to the border between the nearest two cells. */
  edge: Field;
  /** Which cell: a number of its own for every cell. */
  id: Int32Array;
  /** Where in its cell, from its point (cells). */
  dx: Field;
  dy: Field;
}

export function cells(
  n: number,
  o: {
    cells: number | readonly [number, number];
    seed: number;
    /** 0 a grid … 1 wild. */
    jitter?: number;
    /** Shifts every other row by half a cell (rows down must be even). */
    stagger?: boolean;
    /** Bends the cells: fields and how far, in cells. */
    warp?: readonly [Field, Field, number];
  },
): Cells {
  const [cx, cy] = typeof o.cells === 'number' ? [o.cells, o.cells] : o.cells;
  const j = o.jitter ?? 0.9;
  const px = new Float32Array(cx * cy);
  const py = new Float32Array(cx * cy);
  for (let y = 0; y < cy; y++)
    for (let x = 0; x < cx; x++) {
      const shift = o.stagger && y % 2 ? 0.5 : 0;
      px[y * cx + x] = shift + 0.5 + (hash01(x, y, o.seed) - 0.5) * j;
      py[y * cx + x] = 0.5 + (hash01(x, y, o.seed + 7) - 0.5) * j;
    }
  const out: Cells = {
    near: new Float32Array(n * n),
    edge: new Float32Array(n * n),
    id: new Int32Array(n * n),
    dx: new Float32Array(n * n),
    dy: new Float32Array(n * n),
  };
  const wx = new Float64Array(25);
  const wy = new Float64Array(25);
  const reach = o.stagger ? 2 : 1;
  for (let y = 0, i = 0; y < n; y++)
    for (let x = 0; x < n; x++, i++) {
      let u = ((x + 0.5) * cx) / n;
      let v = ((y + 0.5) * cy) / n;
      if (o.warp) {
        u += o.warp[0][i]! * o.warp[2];
        v += o.warp[1][i]! * o.warp[2];
      }
      const iu = Math.floor(u);
      const iv = Math.floor(v);
      let best = 1e9;
      let bi = 0;
      let bx = 0;
      let by = 0;
      let k = 0;
      for (let b = -1; b <= 1; b++)
        for (let a = -reach; a <= reach; a++) {
          const c = mod(iv + b, cy) * cx + mod(iu + a, cx);
          const rx = iu + a + px[c]! - u;
          const ry = iv + b + py[c]! - v;
          wx[k] = rx;
          wy[k] = ry;
          k++;
          const d = rx * rx + ry * ry;
          if (d < best) {
            best = d;
            bi = c;
            bx = rx;
            by = ry;
          }
        }
      let edge = 1e9;
      for (let q = 0; q < k; q++) {
        const ex = wx[q]! - bx;
        const ey = wy[q]! - by;
        const l = ex * ex + ey * ey;
        if (l < 1e-8) continue;
        const d = ((wx[q]! + bx) * ex + (wy[q]! + by) * ey) / (2 * Math.sqrt(l));
        if (d < edge) edge = d;
      }
      out.near[i] = Math.sqrt(best);
      out.edge[i] = edge;
      out.id[i] = bi;
      out.dx[i] = -bx;
      out.dy[i] = -by;
    }
  return out;
}

/** Rows of blocks: bricks, boards, cut stones, tiles. */
export interface Courses {
  /** Distance to the nearest joint, in metres: rounded at the corners. */
  edge: Field;
  id: Int32Array;
  /** Place in the block: across −1 … 1, down −1 … 1. */
  u: Field;
  v: Field;
  /** Width of the blocks (metres). */
  width: Float32Array;
}

export function courses(
  n: number,
  o: {
    /** Metres of the whole field. */
    size: number;
    rows: number;
    /** Blocks in a row. */
    across: number;
    /** 0 all of one width … 0.8 very different. */
    vary?: number;
    /** Shift from row to row in blocks: 0.5 running bond; null: each row anywhere. */
    shift?: number | null;
    /** Different heights of the rows, 0 … 0.6. */
    varyRows?: number;
    corner?: number;
    seed: number;
    warp?: readonly [Field, Field, number];
  },
): Courses {
  const { rows, across, size, seed } = o;
  const count = rows * across;
  const out: Courses = {
    edge: new Float32Array(n * n),
    id: new Int32Array(n * n),
    u: new Float32Array(n * n),
    v: new Float32Array(n * n),
    width: new Float32Array(count),
  };
  const ys = splits(rows, o.varyRows ?? 0, seed + 3).map((v) => v * size);
  const xs = Array.from({ length: rows }, (_, r) => {
    const shift = o.shift === null ? hash01(r, 11, seed) : (o.shift ?? 0.5) * r;
    return splits(across, o.vary ?? 0, seed + 17 + r * 5).map((v) => (v + shift / across) * size);
  });
  const c = o.corner ?? 0;
  for (let y = 0, i = 0; y < n; y++)
    for (let x = 0; x < n; x++, i++) {
      let mx = ((x + 0.5) * size) / n;
      let my = ((y + 0.5) * size) / n;
      if (o.warp) {
        mx += o.warp[0][i]! * o.warp[2];
        my += o.warp[1][i]! * o.warp[2];
      }
      my = mod(my, size);
      let r = 0;
      while (r < rows - 1 && my >= ys[r + 1]!) r++;
      const line = xs[r]!;
      mx = mod(mx - line[0]!, size) + line[0]!;
      let k = 0;
      while (k < across - 1 && mx >= line[k + 1]!) k++;
      const x0 = line[k]!;
      const x1 = k + 1 < across ? line[k + 1]! : line[0]! + size;
      const y0 = ys[r]!;
      const y1 = r + 1 < rows ? ys[r + 1]! : size;
      const hw = (x1 - x0) / 2;
      const hh = (y1 - y0) / 2;
      const px = mx - x0 - hw;
      const py = my - y0 - hh;
      const qx = Math.abs(px) - hw + c;
      const qy = Math.abs(py) - hh + c;
      const outside = Math.sqrt(Math.max(qx, 0) ** 2 + Math.max(qy, 0) ** 2);
      out.edge[i] = c - outside - Math.min(Math.max(qx, qy), 0);
      out.u[i] = px / hw;
      out.v[i] = py / hh;
      const id = r * across + k;
      out.id[i] = id;
      out.width[id] = hw * 2;
    }
  return out;
}

/** Where `count` parts of 0 … 1 begin, unequal by `vary`. */
function splits(count: number, vary: number, seed: number): number[] {
  const w = Array.from({ length: count }, (_, i) => 1 + (hash01(i, 5, seed) - 0.5) * 2 * vary);
  const sum = w.reduce((a, b) => a + b, 0);
  let at = 0;
  return w.map((v) => {
    const from = at;
    at += v / sum;
    return from;
  });
}

export const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

/** 0 below a, 1 above b, smooth between. */
export function smooth(a: number, b: number, v: number): number {
  const t = clamp01((v - a) / (b - a));
  return t * t * (3 - 2 * t);
}

/** Calls `put` for every point a round or long spot covers: its place along and across (−1 … 1). */
export function stamp(
  n: number,
  s: { x: number; y: number; length: number; width: number; cos: number; sin: number },
  put: (i: number, along: number, across: number) => void,
): void {
  const ex = Math.abs(s.cos) * s.length + Math.abs(s.sin) * s.width;
  const ey = Math.abs(s.sin) * s.length + Math.abs(s.cos) * s.width;
  const x0 = Math.floor(s.x - ex);
  const x1 = Math.ceil(s.x + ex);
  const y0 = Math.floor(s.y - ey);
  const y1 = Math.ceil(s.y + ey);
  for (let y = y0; y <= y1; y++) {
    const o = mod(y, n) * n;
    const dy = y - s.y;
    for (let x = x0; x <= x1; x++) {
      const dx = x - s.x;
      const a = (dx * s.cos + dy * s.sin) / s.length;
      const c = (dy * s.cos - dx * s.sin) / s.width;
      if (a > -1 && a < 1 && c > -1 && c < 1) put(o + mod(x, n), a, c);
    }
  }
}

/** How brush strokes are laid (`brush`). */
export interface BrushOptions {
  /** Half the length and width of the largest strokes, in points at 1024 points a side. */
  length: number;
  width: number;
  /** Direction of a stroke at a point (radians); default: along what is painted there. */
  angle?: number | ((i: number) => number);
  /** How far directions stray (radians). */
  stray?: number;
  /** Change of lightness from stroke to stroke. */
  vary?: number;
  seed: number;
}

/**
 * Paints a picture over with brush strokes, large ones first and small ones where they miss something:
 * each takes the colour under its middle. `rgb` has three numbers per point and is changed in place.
 */
export function brush(rgb: Float32Array, n: number, o: BrushOptions): void {
  const from = rgb.slice();
  const k = n / 1024;
  const luma = new Float32Array(n * n);
  for (let i = 0; i < luma.length; i++)
    luma[i] = 0.3 * from[i * 3]! + 0.55 * from[i * 3 + 1]! + 0.15 * from[i * 3 + 2]!;
  const soft = blur(luma, n, 6 * k);
  const angleAt = (i: number) => {
    if (typeof o.angle === 'number') return o.angle;
    if (o.angle) return o.angle(i);
    const x = i % n;
    const y = (i / n) | 0;
    const d = Math.max(2, Math.round(3 * k));
    const gx = soft[y * n + mod(x + d, n)]! - soft[y * n + mod(x - d, n)]!;
    const gy = soft[mod(y + d, n) * n + x]! - soft[mod(y - d, n) * n + x]!;
    // where nothing leads it, a stroke follows the hand: from lower left to upper right
    return Math.atan2(gx + 0.004, -gy + 0.004);
  };
  const layers = [
    { scale: 1, cover: 1.6, miss: 0 },
    { scale: 0.5, cover: 1.4, miss: 0.045 },
    { scale: 0.24, cover: 1.2, miss: 0.06 },
  ];
  layers.forEach((layer, li) => {
    const length = Math.max(2.5, o.length * layer.scale * k);
    const width = Math.max(1.4, o.width * layer.scale * k);
    const count = Math.round((n * n * layer.cover) / (length * width * 2.2));
    const rnd = sequence(o.seed * 13 + li * 977 + 5);
    const side = Math.max(1, Math.round(Math.sqrt(count)));
    const total = side * side;
    // a scattered order without gaps: the places of a grid, moved about, visited by a stride
    let stride = Math.floor(total * 0.618) | 1;
    while (gcd(stride, total) !== 1) stride += 2;
    for (let q = 0; q < total; q++) {
      const at = (q * stride) % total;
      const x = (((at % side) + rnd()) / side) * n;
      const y = ((((at / side) | 0) + rnd()) / side) * n;
      const c = mod(Math.floor(y), n) * n + mod(Math.floor(x), n);
      const r = from[c * 3]!;
      const g = from[c * 3 + 1]!;
      const b = from[c * 3 + 2]!;
      const j = rnd();
      const v = rnd();
      const bristle = Math.floor(rnd() * 4096);
      if (layer.miss) {
        const e = Math.abs(rgb[c * 3]! - r) + Math.abs(rgb[c * 3 + 1]! - g) + Math.abs(rgb[c * 3 + 2]! - b);
        if (e < layer.miss * 3 * (0.4 + (r + g + b) / 3)) continue;
      }
      const angle = angleAt(c) + (j - 0.5) * 2 * (o.stray ?? 0.35);
      const lift = 1 + (v - 0.5) * 2 * (o.vary ?? 0.07) * (li === 0 ? 1 : 0.6);
      stamp(n, { x, y, length, width, cos: Math.cos(angle), sin: Math.sin(angle) }, (i, along, across) => {
        const hair = hash01(Math.floor((across + 1) * width * 0.9), bristle, 3);
        const end = 1 - along * along * along * along - across * across * 0.9;
        const cover = clamp01(end * 2.2 - hair * 0.9 * (0.35 + 0.65 * along * along)) * 0.92;
        if (!(cover > 0)) return;
        const l = lift * (1 + (hair - 0.5) * 0.05);
        rgb[i * 3]! += (r * l - rgb[i * 3]!) * cover;
        rgb[i * 3 + 1]! += (g * l - rgb[i * 3 + 1]!) * cover;
        rgb[i * 3 + 2]! += (b * l - rgb[i * 3 + 2]!) * cover;
      });
    }
  });
}

function gcd(a: number, b: number): number {
  while (b) [a, b] = [b, a % b];
  return a;
}
