import { ditherThreshold } from '../render/color';

/*
 * Film grain, and the last step from display values to bytes. The grain is a field of random numbers
 * drawn from the film frame and the pixel alone (integer hashes, no state), softened to the size of the
 * grain and scaled so that its strength does not depend on that size. Most of it is the same for the three
 * colours, a part is their own, as in the layers of colour film; it is strongest in the midtones and
 * leaves black and white clean.
 */

export interface GrainPlan {
  /** Standard deviation at middle grey, in display values, and the part of it that is coloured (0…1). */
  strength: number;
  colour: number;
  /** Half of the softening filter, middle first (length 1: none). */
  kernel: Float32Array;
  seed: number;
}

/** Standard deviation of the grain at an amount of 1. */
const FULL_GRAIN = 0.075;

/**
 * How a look's grain falls in a picture `height` pixels high at a film frame. Grain smaller than a pixel
 * averages out: a small preview shows less of it.
 */
export function planGrain(
  look: { grain: number; grain_size: number; saturation: number },
  height: number,
  filmFrame: number,
): GrainPlan | null {
  if (!(look.grain > 0)) return null;
  const size = (look.grain_size * height) / 1080;
  const sigma = 0.45 * size;
  const reach = size > 0.4 ? Math.min(12, Math.ceil(sigma * 2.2)) : 0;
  const raw: number[] = [];
  for (let i = 0; i <= reach; i++) raw.push(Math.exp((-i * i) / (2 * sigma * sigma)));
  // the filter is applied across and down: with a sum of squares of 1 it keeps the variance
  const power = Math.sqrt(raw.reduce((s, w, i) => s + (i ? 2 : 1) * w * w, 0));
  return {
    strength: FULL_GRAIN * look.grain * Math.min(1, size),
    colour: 0.45 * Math.min(1, look.saturation),
    kernel: Float32Array.from(raw, (w) => w / power),
    seed: Math.floor(Number.isFinite(filmFrame) ? filmFrame : 0) | 0,
  };
}

/** A well mixed 32-bit number of a pixel of a frame. */
function grainHash(x: number, y: number, seed: number): number {
  let h = Math.imul(x, 0x27d4eb2f) ^ Math.imul(y, 0x165667b1) ^ Math.imul(seed, 0x3c6ef35f);
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
  h = Math.imul(h ^ (h >>> 12), 0x297a2d39);
  return h ^ (h >>> 15);
}

/** Standard deviations of the sum of two random bytes, and of one, about their middle. */
const BYTE_PAIR = Math.sqrt((256 * 256 - 1) / 6);
const BYTE = Math.sqrt((256 * 256 - 1) / 12);

/**
 * The grain of one picture row by row: `row(y)` is its three numbers per pixel (standard deviation 1), red,
 * green and blue; ask for the rows in order, top down.
 */
export function grainRows(width: number, height: number, plan: GrainPlan): (y: number) => Float32Array {
  const { kernel, seed } = plan;
  const reach = kernel.length - 1;
  const lines = 2 * reach + 1;
  const n = width * 3;
  // the softened rows around the one asked for, in a ring
  const ring = new Float32Array(lines * n);
  const raw = new Float32Array((width + 2 * reach) * 3);
  const out = new Float32Array(n);
  let next = -reach;
  const shared = Math.sqrt(1 - plan.colour * plan.colour);
  const own = plan.colour;
  const slot = (y: number) => (((y % lines) + lines) % lines) * n;
  const fill = (y: number) => {
    for (let x = -reach, o = 0; x < width + reach; x++, o += 3) {
      const h = grainHash(x, y, seed);
      const all = (shared * ((h & 255) + ((h >>> 8) & 255) - 255)) / BYTE_PAIR;
      const one = ((h >>> 16) & 255) - 127.5;
      const two = (h >>> 24) - 127.5;
      // two random numbers give three colours of equal strength, a third of a turn apart
      raw[o] = all + (own * one) / BYTE;
      raw[o + 1] = all + (own * (-0.5 * one + 0.8660254 * two)) / BYTE;
      raw[o + 2] = all + (own * (-0.5 * one - 0.8660254 * two)) / BYTE;
    }
    const at = slot(y);
    const c = reach * 3;
    const k0 = kernel[0];
    for (let o = 0; o < n; o++) {
      let v = k0 * raw[c + o];
      for (let k = 1; k <= reach; k++) v += kernel[k] * (raw[c + o - 3 * k] + raw[c + o + 3 * k]);
      ring[at + o] = v;
    }
  };
  return (y) => {
    while (next <= Math.min(y + reach, height - 1 + reach)) fill(next++);
    const mid = slot(y);
    for (let o = 0; o < n; o++) out[o] = kernel[0] * ring[mid + o];
    for (let k = 1; k <= reach; k++) {
      const a = slot(y - k);
      const b = slot(y + k);
      const w = kernel[k];
      for (let o = 0; o < n; o++) out[o] += w * (ring[a + o] + ring[b + o]);
    }
    return out;
  };
}

/**
 * Display values (four floats a pixel, 0…1, straight alpha in the fourth) → bytes: grain, then the
 * renderer's ordered dither. Pixels of no alpha stay clear black.
 */
export function displayToBytes(
  px: Float32Array,
  width: number,
  height: number,
  grain: GrainPlan | null,
  out: Uint8ClampedArray,
): void {
  const noise = grain ? grainRows(width, height, grain) : null;
  const strength = grain?.strength ?? 0;
  for (let y = 0; y < height; y++)
    rowToBytes(px, y * width * 4, width, y, noise ? noise(y) : null, strength, out);
}

/** Row `y` of `displayToBytes`, from `at` on in `px`; `noise` is its row of the grain. */
export function rowToBytes(
  px: Float32Array,
  at: number,
  width: number,
  y: number,
  noise: Float32Array | null,
  strength: number,
  out: Uint8ClampedArray,
): void {
  const n = noise;
  for (let x = 0, o = 0, p = at, q = y * width * 4; x < width; x++, p += 4, q += 4, o += 3) {
    const a = px[p + 3];
    if (!(a > 0)) {
      out[q] = out[q + 1] = out[q + 2] = out[q + 3] = 0;
      continue;
    }
    const t = ditherThreshold(x, y);
    let r = px[p];
    let g = px[p + 1];
    let b = px[p + 2];
    if (n) {
      const l = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      const m = l > 0 ? (l < 1 ? 4 * l * (1 - l) : 0) : 0;
      // broad over the midtones, gone at black and white
      const s = strength * m * (1.6 - 0.6 * m);
      r += s * n[o];
      g += s * n[o + 1];
      b += s * n[o + 2];
    }
    // (the clamped array clamps to 0..255 and maps NaN to 0)
    out[q] = Math.floor(r * 255 + t);
    out[q + 1] = Math.floor(g * 255 + t);
    out[q + 2] = Math.floor(b * 255 + t);
    out[q + 3] = Math.round(a * 255);
  }
}
