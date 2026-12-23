import { pooledFloat32 } from '../render/buffers';

/*
 * Light that spreads: the bloom around bright areas, the red halation of photographic film and the
 * diffusion of a mist filter, in scene-linear light.
 *
 * All of it comes from blurs of very different widths, made in a pyramid of pictures of half, a quarter,
 * an eighth … of the size: each level is the one before it through a 6 × 6 binomial filter (the footprint
 * of the usual 13-tap filter, in two passes), and going up each is enlarged with a 4 × 4 tent and added to
 * the next. The widths are given as shares of the picture's height and laid over the levels by their
 * variance, so a small preview glows like the large picture.
 */

/** Blur widths (standard deviation, a share of the picture's height) and how much each counts (sum 1). */
export type GlowKernel = readonly (readonly [sigma: number, weight: number])[];

/** The most levels a pyramid has: the tenth is 1/1024 of the size. */
const MAX_LEVELS = 10;

/**
 * Bloom: what a bright area gives to its surroundings falls off over six octaves below the look's
 * radius, each counting a little less than the one twice as wide.
 */
export function bloomKernel(radius: number): GlowKernel {
  const falloff = 0.86;
  const out: [number, number][] = [];
  let sum = 0;
  for (let i = 0, w = 1; i < 6; i++, w *= falloff) {
    out.push([radius / (1 << i), w]);
    sum += w;
  }
  return out.map(([s, w]) => [s, w / sum]);
}

const HALATION_KERNEL: GlowKernel = [
  [0.0035, 0.35],
  [0.0105, 0.65],
];
/** What the halation gives to red, green and blue. */
export const HALATION_COLOR: readonly [number, number, number] = [1, 0.26, 0.06];

const DIFFUSION_KERNEL: GlowKernel = [
  [0.005, 0.25],
  [0.022, 0.35],
  [0.09, 0.4],
];

/** Brightness that no highlight goes past before it is spread: a sun disc would white out the picture. */
const HIGHLIGHT_CAP = 24;

/** How a look spreads light in a picture of one height. */
export interface GlowPlan {
  /** Brightness (largest channel) the bloom and the halation start at, and half the width of the soft start. */
  threshold: number;
  knee: number;
  cap: number;
  /** Share of the light above the threshold that the bloom takes, and how much of it all is spread. */
  bloomTaken: number;
  bloom: number;
  halation: number;
  /** Share of the whole picture's light that is scattered. */
  diffusion: number;
  /**
   * How much each blur counts: [0] the picture itself (blurs narrower than a pixel), [i + 1] level i of
   * the pyramid. Null for an effect that is not used.
   */
  bloomLevels: Float32Array | null;
  halationLevels: Float32Array | null;
  diffusionLevels: Float32Array | null;
}

/** Variance, in pixels of the full picture, of what level `i` shows when it is back at full size. */
const levelVariance = (i: number) => (4 * (4 ** (i + 1) - 1)) / 3;

/** A kernel laid over the levels of a picture `height` pixels high (GlowPlan.bloomLevels). */
export function glowLevels(kernel: GlowKernel, height: number): Float32Array {
  const out = new Float64Array(MAX_LEVELS + 1);
  let used = 1;
  for (const [sigma, weight] of kernel) {
    const variance = (sigma * height) ** 2;
    let i = -1;
    while (i < MAX_LEVELS - 1 && levelVariance(i + 1) <= variance) i++;
    const share =
      i === MAX_LEVELS - 1 ? 0 : (variance - levelVariance(i)) / (levelVariance(i + 1) - levelVariance(i));
    out[i + 1] += weight * (1 - share);
    if (share > 0) out[i + 2] += weight * share;
    used = Math.max(used, share > 0 ? i + 3 : i + 2);
  }
  return new Float32Array(out.subarray(0, used));
}

export function planGlow(
  look: { bloom: number; bloom_threshold: number; bloom_radius: number; halation: number; diffusion: number },
  height: number,
): GlowPlan | null {
  if (!(look.bloom > 0 || look.halation > 0 || look.diffusion > 0)) return null;
  return {
    threshold: look.bloom_threshold,
    knee: look.bloom_threshold * 0.5,
    cap: HIGHLIGHT_CAP,
    // a strong bloom spreads more than it takes: the lamp stays bright in its glow
    bloomTaken: look.bloom * 0.5,
    bloom: look.bloom * (0.7 + 0.9 * look.bloom),
    halation: look.halation * 0.8,
    diffusion: look.diffusion * 0.5,
    bloomLevels: look.bloom > 0 ? glowLevels(bloomKernel(look.bloom_radius), height) : null,
    halationLevels: look.halation > 0 ? glowLevels(HALATION_KERNEL, height) : null,
    diffusionLevels: look.diffusion > 0 ? glowLevels(DIFFUSION_KERNEL, height) : null,
  };
}

/** Share of a pixel's light that is above the threshold, its largest channel being `peak` (> 0). */
function brightShare(peak: number, threshold: number, knee: number, cap: number): number {
  const over = peak - threshold + knee;
  if (!(over > 0)) return 0;
  const excess = over < 2 * knee ? (over * over) / (4 * knee) : peak - threshold;
  return (excess * cap) / ((cap + excess) * peak);
}

const half = (n: number) => (n + 1) >> 1;

/** Pyramid levels below the full picture that the plan needs for each source. */
function levelCounts(plan: GlowPlan): { bright: number; veil: number } {
  return {
    bright: Math.max((plan.bloomLevels?.length ?? 1) - 1, (plan.halationLevels?.length ?? 1) - 1),
    veil: (plan.diffusionLevels?.length ?? 1) - 1,
  };
}

/** Values (floats) of `levels` pyramid levels with `channels` channels. */
function pyramidLength(width: number, height: number, levels: number, channels: number): number {
  let n = 0;
  for (let i = 0, w = half(width), h = half(height); i < levels; i++, w = half(w), h = half(h)) n += w * h;
  return n * channels;
}

/** Bytes of the pooled buffers `addGlow` works in. */
export function glowBufferBytes(plan: GlowPlan | null, width: number, height: number): number {
  if (!plan) return 0;
  const { bright, veil } = levelCounts(plan);
  const red = (plan.halationLevels?.length ?? 1) - 1;
  return (
    4 *
    (pyramidLength(width, height, bright, 3) +
      pyramidLength(width, height, veil, 3) +
      pyramidLength(width, height, red, 1))
  );
}

/** A pyramid in one pooled buffer: its levels, half the picture's size first. */
interface Pyramid {
  levels: Float32Array[];
}

function pyramid(role: string, width: number, height: number, levels: number, channels: number): Pyramid {
  const all = pooledFloat32(role, pyramidLength(width, height, levels, channels));
  const out: Float32Array[] = [];
  for (let i = 0, at = 0, w = half(width), h = half(height); i < levels; i++, w = half(w), h = half(h)) {
    out.push(all.subarray(at, at + w * h * channels));
    at += w * h * channels;
  }
  return { levels: out };
}

/** One row of rgb pixels to half its length: the binomial filter across. */
function halveRow(src: Float32Array, width: number, out: Float32Array, outWidth: number): void {
  const last = (width - 1) * 3;
  for (let x = 0; x < outWidth; x++) {
    let c = x * 6;
    if (c > last) c = last;
    const d = c + 3 > last ? last : c + 3;
    const b = c < 3 ? 0 : c - 3;
    const a = c < 6 ? 0 : c - 6;
    const e = c + 6 > last ? last : c + 6;
    const f = c + 9 > last ? last : c + 9;
    const o = x * 3;
    out[o] = 0.3125 * (src[c] + src[d]) + 0.15625 * (src[b] + src[e]) + 0.03125 * (src[a] + src[f]);
    out[o + 1] =
      0.3125 * (src[c + 1] + src[d + 1]) +
      0.15625 * (src[b + 1] + src[e + 1]) +
      0.03125 * (src[a + 1] + src[f + 1]);
    out[o + 2] =
      0.3125 * (src[c + 2] + src[d + 2]) +
      0.15625 * (src[b + 2] + src[e + 2]) +
      0.03125 * (src[a + 2] + src[f + 2]);
  }
}

/** The binomial filter down the rows: row offsets 2y − 2 … 2y + 3 of target row y. */
const BINOMIAL = [0.03125, 0.15625, 0.3125, 0.3125, 0.15625, 0.03125];

/** Adds a halved source row `s` to the target rows it counts for. */
function addRow(row: Float32Array, s: number, out: Float32Array, outWidth: number, outHeight: number): void {
  const n = outWidth * 3;
  for (let j = s & 1; j < 6; j += 2) {
    const y = (s + 2 - j) >> 1;
    if (y < 0 || y >= outHeight) continue;
    const w = BINOMIAL[j];
    const at = y * n;
    for (let i = 0; i < n; i++) out[at + i] += w * row[i];
  }
}

/** The next level of a pyramid (zeroed) from the one before it. */
function halveLevel(src: Float32Array, width: number, height: number, out: Float32Array): void {
  const w = half(width);
  const h = half(height);
  const row = new Float32Array(w * 3);
  for (let s = -2, done = -1; s <= 2 * h + 1; s++) {
    const y = s < 0 ? 0 : s >= height ? height - 1 : s;
    if (y !== done) halveRow(src.subarray(y * width * 3, (y + 1) * width * 3), width, row, w);
    done = y;
    addRow(row, s, out, w, h);
  }
}

/** The tent that doubles a level: source offsets and weights of an even and an odd target row or column. */
const TENT_EVEN = [1 / 16, 5 / 16, 7 / 16, 3 / 16]; // −2 … 1
const TENT_ODD = [3 / 16, 7 / 16, 5 / 16, 1 / 16]; // −1 … 2

/** Row `y` of a level enlarged to twice its size, `out` being `outWidth` wide; `row` is scratch. */
function doubledRow(
  src: Float32Array,
  width: number,
  height: number,
  channels: number,
  y: number,
  row: Float32Array,
  out: Float32Array,
  outWidth: number,
): void {
  const n = width * channels;
  const odd = y & 1;
  const w = odd ? TENT_ODD : TENT_EVEN;
  const first = (y >> 1) - (odd ? 1 : 2);
  const at = (k: number) => Math.min(height - 1, Math.max(0, first + k)) * n;
  const [a, b, c, d] = [at(0), at(1), at(2), at(3)];
  const [wa, wb, wc, wd] = w;
  for (let i = 0; i < n; i++) row[i] = wa * src[a + i] + wb * src[b + i] + wc * src[c + i] + wd * src[d + i];
  const last = width - 1;
  for (let x = 0; x < outWidth; x++) {
    const i = x >> 1;
    const m = i * channels;
    const l = i > 0 ? m - channels : 0;
    const r = i < last ? m + channels : last * channels;
    const o = x * channels;
    if (x & 1) {
      const rr = i + 1 < last ? r + channels : last * channels;
      for (let k = 0; k < channels; k++)
        out[o + k] = (3 * row[l + k] + 7 * row[m + k] + 5 * row[r + k] + row[rr + k]) * 0.0625;
    } else {
      const ll = i > 1 ? l - channels : 0;
      for (let k = 0; k < channels; k++)
        out[o + k] = (row[ll + k] + 5 * row[l + k] + 7 * row[m + k] + 3 * row[r + k]) * 0.0625;
    }
  }
}

/** Adds each level of a pyramid, enlarged, to the one above it: the first then holds the sum of all. */
function collapse(p: Pyramid, width: number, height: number, channels: number): void {
  const sizes = [[half(width), half(height)]];
  for (let i = 1; i < p.levels.length; i++) sizes.push(sizes[i - 1].map(half));
  for (let i = p.levels.length - 2; i >= 0; i--) {
    const [w, h] = sizes[i];
    const [sw, sh] = sizes[i + 1];
    const out = p.levels[i];
    const row = new Float32Array(sw * channels);
    const line = new Float32Array(w * channels);
    for (let y = 0; y < h; y++) {
      doubledRow(p.levels[i + 1], sw, sh, channels, y, row, line, w);
      const at = y * w * channels;
      for (let k = 0; k < line.length; k++) out[at + k] += line[k];
    }
  }
}

/**
 * Spreads the light of a picture (scene-linear rgb, four floats a pixel, the fourth left alone) in place.
 * The diffusion gives to the surroundings what it takes from a pixel, so the picture's light stays the
 * same; the bloom gives up to three times what it takes; the halation only adds.
 */
export function addGlow(film: Float32Array, width: number, height: number, plan: GlowPlan): void {
  const { threshold, knee, cap, bloom, halation, diffusion } = plan;
  const { bloomLevels, halationLevels, diffusionLevels } = plan;
  const counts = levelCounts(plan);
  const useBright = !!(bloomLevels || halationLevels);
  const useVeil = !!diffusionLevels;
  const w = half(width);
  const h = half(height);
  const bright = pyramid('look bright', width, height, counts.bright, 3);
  const veil = pyramid('look veil', width, height, counts.veil, 3);
  const red = pyramid('look red', width, height, (halationLevels?.length ?? 1) - 1, 1);

  // the first level, from the picture itself
  const rowB = new Float32Array(width * 3);
  const rowV = new Float32Array(width * 3);
  const halfB = new Float32Array(w * 3);
  const halfV = new Float32Array(w * 3);
  if (counts.bright || counts.veil)
    for (let s = -2, done = -1; s <= 2 * h + 1; s++) {
      const y = s < 0 ? 0 : s >= height ? height - 1 : s;
      if (y !== done) {
        for (let x = 0, p = y * width * 4, o = 0; x < width; x++, p += 4, o += 3) {
          const r = film[p];
          const g = film[p + 1];
          const b = film[p + 2];
          const peak = r > g ? (r > b ? r : b) : g > b ? g : b;
          const on = peak > 0;
          if (useBright) {
            const k = on ? brightShare(peak, threshold, knee, cap) : 0;
            rowB[o] = r * k;
            rowB[o + 1] = g * k;
            rowB[o + 2] = b * k;
          }
          if (useVeil) {
            const k = on ? cap / (cap + peak) : 0;
            rowV[o] = r * k;
            rowV[o + 1] = g * k;
            rowV[o + 2] = b * k;
          }
        }
        if (counts.bright) halveRow(rowB, width, halfB, w);
        if (counts.veil) halveRow(rowV, width, halfV, w);
        done = y;
      }
      if (counts.bright) addRow(halfB, s, bright.levels[0], w, h);
      if (counts.veil) addRow(halfV, s, veil.levels[0], w, h);
    }
  for (const p of [bright, veil])
    for (let i = 1, pw = w, ph = h; i < p.levels.length; i++, pw = half(pw), ph = half(ph))
      halveLevel(p.levels[i - 1], pw, ph, p.levels[i]);

  // the halation's own levels, in one channel, before the bloom's are weighted
  const [hr, hg, hb] = HALATION_COLOR;
  const sum = 1 / (hr + hg + hb);
  for (let i = 0; i < red.levels.length; i++) {
    const src = bright.levels[i];
    const out = red.levels[i];
    const k = halationLevels![i + 1];
    for (let p = 0, o = 0; p < out.length; p++, o += 3)
      out[p] = k * (hr * src[o] + hg * src[o + 1] + hb * src[o + 2]) * sum;
  }
  for (const [p, levels, amount] of [
    [bright, bloomLevels, bloom],
    [veil, diffusionLevels, diffusion],
  ] as const)
    p.levels.forEach((level, i) => {
      const k = levels ? (levels[i + 1] ?? 0) * amount : 0;
      for (let o = 0; o < level.length; o++) level[o] *= k;
    });
  if (bloomLevels && bright.levels.length > 1) collapse(bright, width, height, 3);
  if (veil.levels.length > 1) collapse(veil, width, height, 3);
  if (red.levels.length > 1) collapse(red, width, height, 1);

  // back onto the picture: what each effect takes from a pixel, and the blurs it gives
  const bloomSelf = bloomLevels ? bloom * bloomLevels[0] - plan.bloomTaken : 0;
  const veilSelf = diffusionLevels ? diffusion * (diffusionLevels[0] - 1) : 0;
  const redSelf = halationLevels ? halationLevels[0] - 1 : 0;
  const lineB = new Float32Array(width * 3);
  const lineV = new Float32Array(width * 3);
  const lineR = new Float32Array(width);
  const scratch = new Float32Array(w * 3);
  for (let y = 0; y < height; y++) {
    if (bloomLevels && counts.bright) doubledRow(bright.levels[0], w, h, 3, y, scratch, lineB, width);
    if (counts.veil) doubledRow(veil.levels[0], w, h, 3, y, scratch, lineV, width);
    if (red.levels.length) doubledRow(red.levels[0], w, h, 1, y, scratch, lineR, width);
    for (let x = 0, p = y * width * 4, o = 0; x < width; x++, p += 4, o += 3) {
      const r = film[p];
      const g = film[p + 1];
      const b = film[p + 2];
      const peak = r > g ? (r > b ? r : b) : g > b ? g : b;
      const share = useBright && peak > 0 ? brightShare(peak, threshold, knee, cap) : 0;
      const k = 1 + bloomSelf * share + (useVeil && peak > 0 ? (veilSelf * cap) / (cap + peak) : 0);
      let red1 = 0;
      if (halationLevels) {
        // only where the glow is brighter than what is there: a bright area keeps its colour
        const e = lineR[x] + redSelf * share * (hr * r + hg * g + hb * b) * sum;
        red1 = e > 0 ? e * halation : 0;
      }
      film[p] = r * k + lineB[o] + lineV[o] + red1 * hr;
      film[p + 1] = g * k + lineB[o + 1] + lineV[o + 1] + red1 * hg;
      film[p + 2] = b * k + lineB[o + 2] + lineV[o + 2] + red1 * hb;
    }
  }
}
