import type { Vec3 } from '../math';
import type { LookLut } from './lut';

/*
 * The grade: what a colourist does to the finished light, in display values (0…1, after the view
 * transform). First a curve per channel (lift, gamma, gain, contrast), then the colours (saturation,
 * vibrance, split toning), the fade, the look-up table. Everything runs into black and white softly: no
 * setting clips a gradient on its own.
 */

/** Steps of the channel curves. */
const CURVE_STEPS = 1024;
/** Display value of middle grey, which contrast turns about, in every view transform. */
const MIDDLE = 0.461;

export interface GradePlan {
  /** Curve of red, green and blue one after the other, `CURVE_STEPS + 2` values each; null when straight. */
  curve: Float32Array | null;
  saturation: number;
  vibrance: number;
  /** What the shadows and the highlights are moved by at full weight (no change of brightness). */
  shadows: Vec3 | null;
  highlights: Vec3 | null;
  /** Grey that black is lifted to. */
  fade: number;
  lut: LookLut | null;
  lutAmount: number;
}

export interface GradeSettings {
  contrast: number;
  saturation: number;
  vibrance: number;
  lift: Vec3;
  gamma: Vec3;
  gain: Vec3;
  shadow_color: Vec3;
  shadow_amount: number;
  highlight_color: Vec3;
  highlight_amount: number;
  fade: number;
  lut_amount: number;
}

/** Lift, gamma, gain and contrast of one display value (0…1). */
export function gradeCurve(x: number, lift: number, gamma: number, gain: number, contrast: number): number {
  let v = Math.min(1, Math.max(0, x));
  // above 1 the gain bends into white instead of clipping before it
  if (gain > 1) v = (v * gain) / (1 + (gain - 1) * Math.pow(v, Math.min(4, gain / (gain - 1))));
  else v *= gain;
  // below 0 the lift bends into black
  if (lift >= 0) v += lift * (1 - v);
  else v = (v * v * (1 - lift)) / (v - lift);
  if (gamma !== 1) v = Math.pow(v, 1 / gamma);
  if (contrast !== 1)
    v =
      v < MIDDLE
        ? MIDDLE * Math.pow(v / MIDDLE, contrast)
        : 1 - (1 - MIDDLE) * Math.pow((1 - v) / (1 - MIDDLE), contrast);
  return Math.min(1, Math.max(0, v));
}

/** The hue and saturation of a colour as a shift that leaves the brightness alone, its largest part ≤ 0.25. */
function toneShift(color: Readonly<Vec3>, amount: number): Vec3 | null {
  const [r, g, b] = color;
  const hi = Math.max(r, g, b);
  const lo = Math.min(r, g, b);
  if (!(amount > 0) || !(hi > lo)) return null;
  const l = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  const far = Math.max(hi - l, l - lo);
  const k = (amount * 0.25 * (hi - lo)) / (hi * far);
  return [(r - l) * k, (g - l) * k, (b - l) * k];
}

const straight = (v: Readonly<Vec3>, at: number) => v.every((c) => c === at);

/** What a look's grade does, null when it does nothing. */
export function planGrade(look: GradeSettings, lut: LookLut | null = null): GradePlan | null {
  let curve: Float32Array | null = null;
  if (look.contrast !== 1 || !straight(look.lift, 0) || !straight(look.gamma, 1) || !straight(look.gain, 1)) {
    const n = CURVE_STEPS + 2;
    curve = new Float32Array(3 * n);
    for (let c = 0; c < 3; c++)
      for (let i = 0; i < n; i++)
        curve[c * n + i] = gradeCurve(
          i / CURVE_STEPS,
          look.lift[c],
          look.gamma[c],
          look.gain[c],
          look.contrast,
        );
  }
  const plan: GradePlan = {
    curve,
    saturation: look.saturation,
    vibrance: look.vibrance,
    shadows: toneShift(look.shadow_color, look.shadow_amount),
    highlights: toneShift(look.highlight_color, look.highlight_amount),
    fade: look.fade * 0.2,
    lut: lut && look.lut_amount > 0 ? lut : null,
    lutAmount: look.lut_amount,
  };
  return plan.curve ||
    plan.saturation !== 1 ||
    plan.vibrance ||
    plan.shadows ||
    plan.highlights ||
    plan.fade ||
    plan.lut
    ? plan
    : null;
}

/** Grades `count` pixels of display values (four floats each, 0…1, the fourth left alone) in place. */
export function applyGrade(px: Float32Array, count: number, plan: GradePlan): void {
  const { curve, saturation, vibrance, shadows, highlights, fade, lut, lutAmount } = plan;
  const N = CURVE_STEPS + 2;
  const tone = !!(shadows || highlights);
  const [sr, sg, sb] = shadows ?? [0, 0, 0];
  const [hr, hg, hb] = highlights ?? [0, 0, 0];
  const colour = saturation !== 1 || vibrance !== 0;
  for (let p = 0, end = count * 4; p < end; p += 4) {
    let r = px[p];
    let g = px[p + 1];
    let b = px[p + 2];
    if (curve) {
      let t = r * CURVE_STEPS;
      let i = t | 0;
      r = curve[i] + (curve[i + 1] - curve[i]) * (t - i);
      t = g * CURVE_STEPS;
      i = t | 0;
      g = curve[N + i] + (curve[N + i + 1] - curve[N + i]) * (t - i);
      t = b * CURVE_STEPS;
      i = t | 0;
      b = curve[2 * N + i] + (curve[2 * N + i + 1] - curve[2 * N + i]) * (t - i);
    }
    if (colour) {
      const l = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      const hi = r > g ? (r > b ? r : b) : g > b ? g : b;
      const lo = r < g ? (r < b ? r : b) : g < b ? g : b;
      if (hi > lo) {
        let s = saturation;
        if (vibrance !== 0) {
          const pale = lo / hi;
          let w = pale * Math.sqrt(pale);
          // skin lies between red and yellow: it gets less than half of it
          if (r > g && g > b) {
            const hue = ((g - b) / (r - b) - 0.42) / 0.42;
            if (hue < 1 && hue > -1) w *= 1 - 0.6 * (1 - hue * hue);
          }
          s *= 1 + vibrance * w;
        }
        if (s > 1) {
          // towards the most saturated colour of this hue and brightness, never past it
          const up = (1 - l) / (hi - l);
          const down = l / (l - lo);
          const room = (up < down ? up : down) - 1;
          const more = s - 1;
          s = room > 0 ? 1 + (more * room) / Math.sqrt(more * more + room * room) : 1;
        }
        r = l + (r - l) * s;
        g = l + (g - l) * s;
        b = l + (b - l) * s;
      }
    }
    if (tone) {
      const l = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      const dark = ((1 - l) * (1 - l) * l) / (l + 0.06);
      const light = l * l;
      r += dark * sr + light * hr;
      g += dark * sg + light * hg;
      b += dark * sb + light * hb;
    }
    if (fade > 0) {
      let q = 1 - r;
      r += fade * q * q * q;
      q = 1 - g;
      g += fade * q * q * q;
      q = 1 - b;
      b += fade * q * q * q;
    }
    r = r > 0 ? (r < 1 ? r : 1) : 0;
    g = g > 0 ? (g < 1 ? g : 1) : 0;
    b = b > 0 ? (b < 1 ? b : 1) : 0;
    if (lut) {
      // tetrahedral: the cell is cut along its grey diagonal, so greys stay smooth
      const n = lut.size;
      const V = lut.values;
      const m = n - 1;
      const x = r * m;
      const y = g * m;
      const z = b * m;
      const i = x < m ? x | 0 : m - 1;
      const j = y < m ? y | 0 : m - 1;
      const k = z < m ? z | 0 : m - 1;
      const u = x - i;
      const v = y - j;
      const w = z - k;
      const o = (i + n * (j + n * k)) * 3;
      const e = o + 3 * (1 + n + n * n);
      const X = 3;
      const Y = 3 * n;
      const Z = 3 * n * n;
      let a: number;
      let c: number;
      let f0: number;
      let f1: number;
      let f2: number;
      if (u >= v) {
        if (v >= w) {
          a = o + X;
          c = o + X + Y;
          f0 = u;
          f1 = v;
          f2 = w;
        } else if (u >= w) {
          a = o + X;
          c = o + X + Z;
          f0 = u;
          f1 = w;
          f2 = v;
        } else {
          a = o + Z;
          c = o + X + Z;
          f0 = w;
          f1 = u;
          f2 = v;
        }
      } else if (w >= v) {
        a = o + Z;
        c = o + Y + Z;
        f0 = w;
        f1 = v;
        f2 = u;
      } else if (w >= u) {
        a = o + Y;
        c = o + Y + Z;
        f0 = v;
        f1 = w;
        f2 = u;
      } else {
        a = o + Y;
        c = o + X + Y;
        f0 = v;
        f1 = u;
        f2 = w;
      }
      const w0 = 1 - f0;
      const w1 = f0 - f1;
      const w2 = f1 - f2;
      const lr = w0 * V[o] + w1 * V[a] + w2 * V[c] + f2 * V[e];
      const lg = w0 * V[o + 1] + w1 * V[a + 1] + w2 * V[c + 1] + f2 * V[e + 1];
      const lb = w0 * V[o + 2] + w1 * V[a + 2] + w2 * V[c + 2] + f2 * V[e + 2];
      r += (lr - r) * lutAmount;
      g += (lg - g) * lutAmount;
      b += (lb - b) * lutAmount;
    }
    px[p] = r;
    px[p + 1] = g;
    px[p + 2] = b;
  }
}

/** How much a full sharpen exaggerates an edge, and the most it moves a value. */
const SHARPEN_GAIN = 1.4;
const SHARPEN_LIMIT = 0.09;

/** The blur an edge is compared with: its width goes with the height of the picture (1.1 pixels at 1080). */
export function sharpenKernel(height: number): Float32Array {
  const sigma = (1.1 * height) / 1080;
  const reach = Math.min(16, Math.ceil(sigma * 2.5));
  const out = new Float32Array(reach + 1);
  let sum = 0;
  for (let i = 0; i <= reach; i++) {
    const w = Math.exp((-i * i) / (2 * sigma * sigma));
    out[i] = w;
    sum += i ? 2 * w : w;
  }
  return out.map((w) => w / sum);
}

/**
 * Sharpens a picture of display values (four floats a pixel) in place: its brightness against a slightly
 * blurred one. `luma` and `soft` are scratch of a value per pixel.
 */
export function applySharpen(
  px: Float32Array,
  width: number,
  height: number,
  amount: number,
  luma: Float32Array,
  soft: Float32Array,
): void {
  const K = sharpenKernel(height);
  const reach = K.length - 1;
  for (let i = 0, p = 0; i < width * height; i++, p += 4)
    luma[i] = 0.2126 * px[p] + 0.7152 * px[p + 1] + 0.0722 * px[p + 2];
  const row = new Float32Array(width);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) row[x] = K[0] * luma[y * width + x];
    for (let k = 1; k <= reach; k++) {
      const a = Math.max(0, y - k) * width;
      const b = Math.min(height - 1, y + k) * width;
      const w = K[k];
      for (let x = 0; x < width; x++) row[x] += w * (luma[a + x] + luma[b + x]);
    }
    const at = y * width;
    for (let x = 0; x < width; x++) {
      let v = K[0] * row[x];
      for (let k = 1; k <= reach; k++)
        v += K[k] * (row[x >= k ? x - k : 0] + row[x + k < width ? x + k : width - 1]);
      soft[at + x] = v;
    }
  }
  const gain = amount * SHARPEN_GAIN;
  for (let i = 0, p = 0; i < width * height; i++, p += 4) {
    let d = (luma[i] - soft[i]) * gain;
    d = d > SHARPEN_LIMIT ? SHARPEN_LIMIT : d < -SHARPEN_LIMIT ? -SHARPEN_LIMIT : d;
    px[p] += d;
    px[p + 1] += d;
    px[p + 2] += d;
  }
}
