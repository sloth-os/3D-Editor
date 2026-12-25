import type { Vec3 } from '../math/types';
import { fillOutline, emptyMask, type Mask } from '../film/raster';
import type { Typeface } from '../film/fonts/face';
import type { PNGImage } from '../render/png';
import { clamp01, cells, hash01, noise, sequence, smooth, stamp, type Field } from './tile';

/*
 * The pictures of decals: shapes and letters in paint, and what time and weather leave on things. Colour with
 * alpha; those of bands and tops repeat across (and tops in both directions).
 */

/** Painted shapes. */
export const DECAL_SHAPES = ['STRIPE', 'CIRCLE', 'RING', 'STAR', 'HEART', 'ARROW', 'CROSS'] as const;
export type DecalShape = (typeof DECAL_SHAPES)[number];

/** What nature leaves. */
export const DECAL_STAINS = {
  GRIME: {
    where: 'LOWER_EDGE',
    color: '#5a4a38',
    height: 0.6,
    note: 'splashed dirt that rises from the ground',
  },
  DAMP: { where: 'LOWER_EDGE', color: '#4a4438', height: 0.5, note: 'dark, wet wall above the ground' },
  MOSS: { where: 'LOWER_EDGE', color: '#6f8038', height: 0.45, note: 'moss that grows up from the ground' },
  RUST_RUNS: { where: 'UPPER_EDGE', color: '#a1501f', height: 0.9, note: 'rust that rain has washed down' },
  SOOT: { where: 'PATCH', color: '#1d1a18', height: 0.8, note: 'the black above a fire or a lamp' },
  STAIN: { where: 'PATCH', color: '#6b5236', height: 0.5, note: 'a dried stain with a dark rim' },
  SPLASH: { where: 'PATCH', color: '#b8402f', height: 0.6, note: 'a splash of paint or mud with drops' },
  CRACK: { where: 'PATCH', color: '#2a2521', height: 1.2, note: 'a crack that branches' },
  SCRATCHES: { where: 'PATCH', color: '#d8d0c0', height: 0.4, note: 'scratches side by side' },
  SNOW: { where: 'TOP', color: '#eef4fb', height: 0, note: 'snow on all that looks up' },
  DUST: { where: 'TOP', color: '#b3a68f', height: 0, note: 'dust on all that looks up' },
  LEAVES: { where: 'TOP', color: '#b9742f', height: 0, note: 'fallen leaves lying about' },
} as const satisfies Record<
  string,
  { where: 'PATCH' | 'LOWER_EDGE' | 'UPPER_EDGE' | 'TOP'; color: string; height: number; note: string }
>;
export type DecalStain = keyof typeof DECAL_STAINS;

export interface StainOptions {
  color: Vec3;
  /** 0 a trace … 1 thick. */
  amount: number;
  seed: number;
  /** Metres of the picture: across, up. */
  size: readonly [number, number];
  resolution: number;
}

function canvas(w: number, h: number): PNGImage {
  return { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) };
}

/** Writes colour (times `k`) and alpha; what is clear keeps the colour, so that edges stay clean. */
function put(img: PNGImage, i: number, c: Readonly<Vec3>, k: number, alpha: number): void {
  for (let q = 0; q < 3; q++) img.data[i * 4 + q] = clamp01(c[q]! * k) * 255;
  img.data[i * 4 + 3] = clamp01(alpha) * 255;
}

/** The picture of a stain. */
export function stainPicture(kind: DecalStain, o: StainOptions): PNGImage {
  const n = o.resolution;
  const { seed, color, amount } = o;
  const img = canvas(n, n);
  // as many cells across as make them round in metres
  const wide = Math.max(1, Math.round((o.size[0] / Math.max(1e-6, o.size[1])) * 3));
  const field = (cx: number, cy: number, octaves: number, salt: number, gain = 0.55): Field =>
    noise(n, {
      cells: [Math.max(1, Math.round(cx)), Math.max(1, Math.round(cy))],
      octaves,
      gain,
      seed: seed + salt,
    });
  const each = (f: (i: number, u: number, v: number) => void) => {
    for (let y = 0, i = 0; y < n; y++)
      for (let x = 0; x < n; x++, i++) f(i, (x + 0.5) / n, 1 - (y + 0.5) / n);
  };
  switch (kind) {
    case 'GRIME': {
      const big = field(wide, 2, 5, 1);
      const grit = field(wide * 9, 26, 3, 2, 0.7);
      const line = field(wide, 1, 4, 3);
      const spots = cells(n, { cells: [wide * 8, 24], jitter: 1, seed: seed + 4 });
      each((i, _u, v) => {
        const top = 0.42 + 0.35 * amount + line[i]! * 0.3;
        const body = smooth(top, top * 0.15, v + big[i]! * 0.12);
        const far = hash01(spots.id[i]!, 1, seed);
        const drop =
          far > 0.35 + 0.6 * v ? 1 - smooth(0.1 + 0.16 * far, 0.16 + 0.2 * far, spots.near[i]!) : 0;
        const a = Math.max(body * (0.75 + 0.25 * grit[i]!), drop * 0.6 * (1 - v)) * smooth(1, 0.8, v);
        put(img, i, color, 1 + grit[i]! * 0.16 + big[i]! * 0.1, a * (0.45 + 0.45 * amount));
      });
      break;
    }
    case 'DAMP': {
      const line = field(wide, 1, 5, 1);
      const soft = field(wide * 2, 6, 4, 2);
      each((i, _u, v) => {
        const top = 0.55 + line[i]! * 0.36;
        const body = smooth(top + 0.03, top - 0.16, v);
        const rim = Math.exp(-(((v - top) / 0.025) ** 2));
        put(img, i, color, 1 + 0.1 * soft[i]! + 0.5 * rim, (body * 0.5 + 0.22 * rim) * (0.4 + 0.75 * amount));
      });
      break;
    }
    case 'MOSS': {
      const big = field(wide * 1.5, 4, 5, 1);
      const tuft = cells(n, { cells: [wide * 14, 44], jitter: 1, seed: seed + 2 });
      const tone = field(wide * 4, 12, 3, 3);
      each((i, _u, v) => {
        const g = 1 - smooth(0.1, 0.75, tuft.near[i]!);
        const d = big[i]! * 0.8 + 0.75 * amount - v * 1.35 + 0.12 * g;
        const a = smooth(0.1, 0.24, d + (g - 0.5) * 0.2);
        const t = hash01(tuft.id[i]!, 1, seed);
        put(img, i, [color[0] * (1 + 0.25 * tone[i]!), color[1], color[2]], 0.55 + 0.5 * g + 0.25 * t, a);
      });
      break;
    }
    case 'RUST_RUNS': {
      const runs = field(wide * 7, 1, 3, 1, 0.65);
      const fine = field(wide * 26, 2, 2, 2, 0.7);
      const long = field(wide * 4, 1, 2, 3);
      const bloom = field(wide * 3, 8, 4, 4);
      each((i, _u, v) => {
        const down = 1 - v;
        const reach = 0.35 + 0.55 * amount + long[i]! * 0.6;
        const run = smooth(0.02 - 0.4 * amount, 0.6 - 0.35 * amount, runs[i]! + 0.3 * fine[i]!);
        const fade = smooth(reach, reach * 0.1, down);
        const rim = Math.exp(-down * 16) * smooth(-0.3, 0.6, bloom[i]!);
        const a = clamp01(run * fade * (0.8 + 0.2 * fine[i]!) + rim * 0.7);
        put(
          img,
          i,
          [color[0], color[1] * (1 + 0.25 * run * down), color[2]],
          0.85 + 0.35 * run + 0.15 * bloom[i]!,
          a * 0.9,
        );
      });
      break;
    }
    case 'SOOT': {
      const cloud = field(3, 3, 5, 1);
      each((i, u, v) => {
        const x = (u - 0.5) * 2;
        const w = 0.3 + 0.6 * v;
        const body = Math.exp(-((x / w) ** 2) * 2.2) * smooth(0, 0.12, v) * smooth(1, 0.25, v);
        const edge = smooth(1, 0.75, Math.abs(x));
        put(
          img,
          i,
          color,
          1 + 0.2 * cloud[i]!,
          body * edge * (0.75 + 0.5 * cloud[i]!) * (0.4 + 0.7 * amount),
        );
      });
      break;
    }
    case 'STAIN': {
      const bend = field(3, 3, 4, 1);
      const inside = field(5, 5, 4, 2);
      each((i, u, v) => {
        const d = Math.hypot(u - 0.5, v - 0.5) * 2 + bend[i]! * 0.22;
        const body = smooth(0.84, 0.76, d);
        const rim = Math.exp(-(((d - 0.78) / 0.035) ** 2));
        put(
          img,
          i,
          color,
          1 - 0.25 * rim + 0.12 * inside[i]!,
          (body * (0.4 + 0.2 * inside[i]!) + 0.4 * rim) * (0.4 + 0.7 * amount),
        );
      });
      break;
    }
    case 'SPLASH': {
      const rnd = sequence(seed + 9);
      const cover = new Float32Array(n * n);
      const blob = (x: number, y: number, length: number, width: number, angle: number) =>
        stamp(
          n,
          {
            x: x * n,
            y: y * n,
            length: length * n,
            width: width * n,
            cos: Math.cos(angle),
            sin: Math.sin(angle),
          },
          (i, a, c) =>
            (cover[i] = Math.max(cover[i]!, smooth(1, 1 - 0.02 / Math.max(0.02, width), Math.hypot(a, c)))),
        );
      const rays = 11 + Math.floor(amount * 14);
      const bend = field(4, 4, 3, 1);
      each((i, u, v) => {
        cover[i] = smooth(0.36, 0.34, Math.hypot(u - 0.5, v - 0.5) + bend[i]! * 0.05 + 0.13 - 0.1 * amount);
      });
      for (let k = 0; k < rays; k++) {
        const a = ((k + rnd()) / rays) * Math.PI * 2;
        const far = 0.24 + rnd() * 0.2;
        const w = 0.008 + rnd() * 0.02;
        const x = (d: number) => 0.5 + Math.cos(a) * d;
        const y = (d: number) => 0.5 + Math.sin(a) * d;
        blob(x(far * 0.6), y(far * 0.6), far * 0.5, w, a);
        blob(x(far), y(far), w * 1.5, w * 1.25, a);
        if (rnd() < 0.6) blob(x(far + 0.05), y(far + 0.05), w * 0.7, w * 0.6, a);
      }
      each((i, _u, v) => put(img, i, color, 0.92 + 0.12 * bend[i]! + 0.06 * v, cover[i]!));
      break;
    }
    case 'CRACK': {
      const rnd = sequence(seed + 5);
      const depth = new Float32Array(n * n);
      const walk = (x: number, y: number, a: number, width: number, length: number, level: number) => {
        const steps = Math.floor(length * 90);
        const home = a;
        for (let k = 0; k < steps; k++) {
          const w = width * (1 - k / steps) ** 0.7;
          stamp(
            n,
            {
              x: x * n,
              y: y * n,
              length: 0.012 * n,
              width: Math.max(0.0016, w) * n,
              cos: Math.cos(a),
              sin: Math.sin(a),
            },
            (i, u, c) => {
              depth[i] = Math.max(depth[i]!, (1 - Math.abs(c)) * smooth(1, 0.6, Math.abs(u)));
            },
          );
          x += Math.cos(a) * 0.0105;
          y += Math.sin(a) * 0.0105;
          a += (rnd() - 0.5) * 0.9 + (home - a) * 0.09;
          if (x < 0.02 || x > 0.98 || y < 0.02 || y > 0.98) return;
          if (level < 3 && rnd() < 0.05 + 0.06 * amount)
            walk(x, y, a + (rnd() < 0.5 ? -1 : 1) * (0.5 + rnd() * 0.7), w * 0.6, length * 0.45, level + 1);
        }
      };
      walk(0.5 + (rnd() - 0.5) * 0.2, 0.03, Math.PI / 2, 0.006 + 0.008 * amount, 1, 0);
      each((i) => put(img, i, color, 0.7 + 0.4 * (1 - depth[i]!), smooth(0.05, 0.5, depth[i]!) * 0.92));
      break;
    }
    case 'SCRATCHES': {
      const rnd = sequence(seed + 5);
      const cover = new Float32Array(n * n);
      const count = 5 + Math.round(amount * 18);
      const base = rnd() * 0.6 - 0.3;
      for (let k = 0; k < count; k++) {
        const a = base + (rnd() - 0.5) * 0.35;
        const l = 0.08 + rnd() * 0.24;
        stamp(
          n,
          {
            x: (0.5 + (rnd() - 0.5) * 0.4) * n,
            y: (0.5 + (rnd() - 0.5) * 0.7) * n,
            length: l * n,
            width: (0.0016 + rnd() * 0.0025) * n,
            cos: Math.cos(a),
            sin: Math.sin(a),
          },
          (i, u, c) => (cover[i] = Math.max(cover[i]!, (1 - u * u) * (1 - c * c) * 0.9)),
        );
      }
      each((i) => put(img, i, color, 1, cover[i]!));
      break;
    }
    case 'SNOW':
    case 'DUST': {
      const big = field(3, 3, 5, 1);
      const fine = field(24, 24, 3, 2, 0.7);
      const isSnow = kind === 'SNOW';
      const open = isSnow ? 0.95 - 1.7 * amount : 0.7 - 1.6 * amount;
      each((i) => {
        const h = big[i]! + 0.16 * fine[i]!;
        const a = isSnow ? smooth(open, open + 0.16, h) : 0.8 * smooth(open - 0.3, open + 0.9, h);
        put(img, i, color, 1 + (isSnow ? 0.05 : 0.1) * fine[i]! - (isSnow ? 0.05 * clamp01(-big[i]!) : 0), a);
      });
      break;
    }
    case 'LEAVES': {
      const rnd = sequence(seed + 5);
      const cover = new Float32Array(n * n);
      const rgb = new Float32Array(n * n * 3);
      for (let i = 0; i < n * n; i++) rgb.set([color[0] * 0.7, color[1] * 0.7, color[2] * 0.7], i * 3);
      const count = Math.round((8 + 150 * amount * amount) * o.size[0] * o.size[1] * 0.4);
      const per = n / o.size[0];
      for (let k = 0; k < count; k++) {
        const a = rnd() * Math.PI * 2;
        const l = (0.03 + rnd() * 0.03) * per;
        const tone = 0.7 + rnd() * 0.65;
        const red = (rnd() - 0.4) * 0.35;
        const bend = (rnd() - 0.5) * 0.7;
        stamp(
          n,
          { x: rnd() * n, y: rnd() * n, length: l, width: l * 0.62, cos: Math.cos(a), sin: Math.sin(a) },
          (i, u, c) => {
            const v = c + bend * (1 - u * u) * 0.4;
            const w = (1 - u * u) * (0.95 - 0.3 * u) * (1 + 0.12 * Math.cos(u * 16));
            const e = smooth(1, 0.9, Math.abs(v) / Math.max(0.03, w * 0.85));
            const stem = u < -0.6 && Math.abs(v) < 0.05 ? 1 : 0;
            const on = Math.max(e, stem);
            if (!(on > 0.02)) return;
            const rib = Math.exp(-((v * 14) ** 2)) * 0.25;
            const t = tone * (1 - rib + 0.1 * v);
            cover[i] = Math.max(cover[i]!, on);
            rgb[i * 3]! += (color[0] * t * (1 + red * 0.4) - rgb[i * 3]!) * on;
            rgb[i * 3 + 1]! += (color[1] * t * (1 - red * 0.6) - rgb[i * 3 + 1]!) * on;
            rgb[i * 3 + 2]! += (color[2] * t - rgb[i * 3 + 2]!) * on;
          },
        );
      }
      each((i) => put(img, i, [rgb[i * 3]!, rgb[i * 3 + 1]!, rgb[i * 3 + 2]!], 1, cover[i]!));
      break;
    }
  }
  return img;
}

/** Distance to the edge of a shape (inside positive), on −1 … 1 up and −aspect … aspect across. */
function inside(shape: DecalShape, x: number, y: number, aspect: number): number {
  const r = Math.hypot(x, y);
  switch (shape) {
    case 'STRIPE':
      return Math.min(aspect - Math.abs(x), 1 - Math.abs(y));
    case 'CIRCLE':
      return 0.98 - r;
    case 'RING':
      return Math.min(0.98 - r, r - 0.72);
    case 'CROSS':
      return Math.max(
        Math.min(0.3 - Math.abs(x), 0.98 - Math.abs(y)),
        Math.min(0.98 - Math.abs(x), 0.3 - Math.abs(y)),
      );
    case 'STAR': {
      // the five lines of a pentagram: a point of the star is beyond one of them at most
      const d = [0, 1, 2, 3, 4]
        .map((k) => {
          const a = ((k * 72 + 90) * Math.PI) / 180;
          return 0.31 - Math.cos(a) * x - Math.sin(a) * y;
        })
        .sort((p, q) => p - q);
      return Math.min(d[1]!, 1.2 - r);
    }
    case 'HEART': {
      // (x² + y² − 1)³ = x² y³, its value over its slope
      const f = (u: number, v: number) => u * u * v * v * v - (u * u + v * v - 1) ** 3;
      const u = x * 1.18;
      const v = y * 1.12 + 0.12;
      const e = 0.002;
      const slope = Math.hypot(f(u + e, v) - f(u - e, v), f(u, v + e) - f(u, v - e)) / (2 * e);
      return f(u, v) / Math.max(0.05, slope);
    }
    case 'ARROW': {
      const shaft = Math.min(0.28 - Math.abs(y), aspect * 0.98 + x, aspect * 0.98 - 0.9 - x + 0.02);
      const head = Math.min((aspect * 0.98 - x - Math.abs(y) * 0.95) * 0.72, x - (aspect * 0.98 - 0.95));
      return Math.max(shaft, head);
    }
  }
}

export interface MarkOptions {
  color: Vec3;
  /** 0 fresh … 1 mostly gone. */
  wear: number;
  seed: number;
  width: number;
  height: number;
}

/** A shape in paint. */
export function shapePicture(shape: DecalShape, o: MarkOptions): PNGImage {
  const { width, height } = o;
  const cover = new Float32Array(width * height);
  const aspect = width / height;
  const px = 2 / height;
  // the empty row round the picture keeps its edges clean where it is cut
  const room = shape === 'STRIPE' ? 1 + 3 * px : 1 + 4 * px;
  for (let y = 0, i = 0; y < height; y++)
    for (let x = 0; x < width; x++, i++) {
      const u = (((x + 0.5) / width) * 2 - 1) * aspect * room;
      const v = (1 - ((y + 0.5) / height) * 2) * room;
      cover[i] = clamp01(inside(shape, u, v, aspect) / px + 0.5);
    }
  return paintMark(cover, o);
}

/** The shape of a line of text: width over height of its picture. */
export function textAspect(text: string, face: Typeface): number {
  return textMask(text, face, null).aspect;
}

function textMask(text: string, face: Typeface, height: number | null) {
  const lines = text.split('\n').map((l) => l.trim());
  const letters = lines.map((line) => {
    let x = 0;
    let before = '';
    const out = Array.from(line).map((ch) => {
      if (before && face.kern) x += face.kern(before, ch);
      const at = x;
      x += face.advance(ch);
      before = ch;
      return { ch, x: at };
    });
    return { out, width: x };
  });
  const em = face.units_per_em;
  const leading = 1.02;
  const wide = Math.max(0.2, ...letters.map((l) => l.width / em)) + 0.12;
  const high = lines.length * leading + 0.08;
  const aspect = wide / high;
  if (height === null) return { aspect, mask: null };
  const px = height / high;
  const mask: Mask = emptyMask(0, 0, Math.max(1, Math.round(height * aspect)), height);
  letters.forEach((l, row) => {
    const left = (wide - l.width / em) / 2;
    for (const c of l.out)
      fillOutline(mask, face.outline(c.ch), (left + c.x / em) * px, (row * leading + 0.82) * px, px / em);
  });
  return { aspect, mask };
}

/** Letters in paint. */
export function textPicture(text: string, face: Typeface, o: Omit<MarkOptions, 'width'>): PNGImage {
  const { mask } = textMask(text, face, o.height);
  return paintMark(
    Float32Array.from(mask!.data, (v) => v / 255),
    { ...o, width: mask!.w },
  );
}

/** Paint where `cover` is, with the marks of the brush, gone where it is worn. */
function paintMark(cover: Float32Array, o: MarkOptions): PNGImage {
  const { width, height, seed } = o;
  const img = canvas(width, height);
  const n = 512;
  const patch = noise(n, { cells: 5, octaves: 5, gain: 0.62, seed: seed + 1 });
  const streak = noise(n, { cells: [6, 70], octaves: 2, gain: 0.6, seed: seed + 2 });
  const limit = 1.15 - 1.55 * o.wear;
  for (let y = 0, i = 0; y < height; y++)
    for (let x = 0; x < width; x++, i++) {
      const s = Math.floor((y / height) * n) * n + (Math.floor((x / height) * n) % n);
      const gone = o.wear > 0 ? smooth(limit - 0.03, limit + 0.05, patch[s]! + 0.35 * streak[s]!) : 0;
      put(img, i, o.color, 1 + 0.06 * streak[s]! + 0.05 * patch[s]!, cover[i]! * (1 - gone));
    }
  return img;
}
