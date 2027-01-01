import type { SampledTexture } from '../render/raster';
import { encodePNG } from '../render/png';
import { srgbToLinear } from '../render/color';
import { decodeImage } from './decode';
import { hash01 } from './tile';
import type { SurfaceAtlas } from './surface';

/*
 * The pixels of a painting. What is painted lies over whatever the material shows there, so a texel does
 * not hold a colour but what it does to one, per colour channel of linear light:
 *
 *     shown = below × keep + add
 *
 * Paint that covers (keep 0), a glaze that tints (keep a colour, add 0), light laid on, soot rubbed in and
 * baked shade are all of this form, and one after the other they are again of this form: strokes and layers
 * merge without knowing what lies below.
 *
 * Whole numbers of 16 bits, reckoned with + − × ÷ only: every program gets the same ones.
 */

export interface PaintPixels {
  size: number;
  /** Three per texel, 0 … 65535 for 0 … 1, rows from the top. */
  keep: Uint16Array;
  add: Uint16Array;
}

/** How colour is laid on; SOFTEN and SMEAR move what is there. */
export const PAINT_BLENDS = ['MIX', 'MULTIPLY', 'LIGHTEN', 'ERASE', 'SOFTEN', 'SMEAR'] as const;
export type PaintBlend = (typeof PAINT_BLENDS)[number];
/** Those that go texel by texel. */
export type FlatBlend = 'MIX' | 'MULTIPLY' | 'LIGHTEN' | 'ERASE';

const FULL = 65535;

/** A picture nothing is painted on. */
export function blankPaint(size: number): PaintPixels {
  return { size, keep: new Uint16Array(size * size * 3).fill(FULL), add: new Uint16Array(size * size * 3) };
}

export function copyPaint(p: PaintPixels): PaintPixels {
  return { size: p.size, keep: p.keep.slice(), add: p.add.slice() };
}

/** Lays a colour (linear, 0 … 1) on a texel; `amount` 0 … 1. */
export function blendTexel(
  p: PaintPixels,
  texel: number,
  blend: FlatBlend,
  r: number,
  g: number,
  b: number,
  amount: number,
): void {
  if (!(amount > 0)) return;
  const a = amount < 1 ? amount : 1;
  const o = texel * 3;
  const { keep, add } = p;
  for (let k = 0; k < 3; k++) {
    const c = k === 0 ? r : k === 1 ? g : b;
    const i = o + k;
    if (blend === 'MIX') {
      keep[i] = keep[i]! * (1 - a) + 0.5;
      add[i] = add[i]! * (1 - a) + c * a * FULL + 0.5;
    } else if (blend === 'MULTIPLY') {
      const f = 1 - a * (1 - c);
      keep[i] = keep[i]! * f + 0.5;
      add[i] = add[i]! * f + 0.5;
    } else if (blend === 'LIGHTEN') {
      const f = 1 - a * c;
      keep[i] = keep[i]! * f + 0.5;
      add[i] = add[i]! * f + a * c * FULL + 0.5;
    } else {
      keep[i] = keep[i]! + (FULL - keep[i]!) * a + 0.5;
      add[i] = add[i]! * (1 - a) + 0.5;
    }
  }
}

/** Carries the colours of the islands' edges out over them, so that no seam shows. */
export function bleedPaint(p: PaintPixels, atlas: Pick<SurfaceAtlas, 'bleedTo' | 'bleedFrom'>): void {
  const { bleedTo, bleedFrom } = atlas;
  for (let i = 0; i < bleedTo.length; i++) {
    const to = bleedTo[i]! * 3;
    const from = bleedFrom[i]! * 3;
    for (let k = 0; k < 3; k++) {
      p.keep[to + k] = p.keep[from + k]!;
      p.add[to + k] = p.add[from + k]!;
    }
  }
}

/** For every covered texel of an atlas (its place in the lists) the texels that take over its colour. */
export interface BleedTargets {
  start: Int32Array;
  to: Int32Array;
}
const targets = new WeakMap<object, BleedTargets>();

export function bleedTargets(
  atlas: Pick<SurfaceAtlas, 'texels' | 'bleedTo' | 'bleedFrom' | 'size'>,
): BleedTargets {
  let t = targets.get(atlas);
  if (t) return t;
  const { texels, bleedTo, bleedFrom, size } = atlas;
  const place = new Int32Array(size * size).fill(-1);
  for (let k = 0; k < texels.length; k++) place[texels[k]!] = k;
  const start = new Int32Array(texels.length + 1);
  for (const from of bleedFrom) start[place[from]! + 1]!++;
  for (let k = 0; k < texels.length; k++) start[k + 1]! += start[k]!;
  const to = new Int32Array(bleedTo.length);
  const next = start.slice();
  for (let i = 0; i < bleedTo.length; i++) to[next[place[bleedFrom[i]!]!]!++] = bleedTo[i]!;
  targets.set(atlas, (t = { start, to }));
  return t;
}

/** `bleedPaint` for some covered texels only (places in the atlas's lists). */
export function bleedTexels(
  p: PaintPixels,
  atlas: Pick<SurfaceAtlas, 'texels' | 'bleedTo' | 'bleedFrom' | 'size'>,
  index: Int32Array,
): void {
  const { start, to } = bleedTargets(atlas);
  for (const k of index) {
    const from = atlas.texels[k]! * 3;
    for (let i = start[k]!; i < start[k + 1]!; i++) {
      const o = to[i]! * 3;
      for (let c = 0; c < 3; c++) {
        p.keep[o + c] = p.keep[from + c]!;
        p.add[o + c] = p.add[from + c]!;
      }
    }
  }
}

/** sRGB byte → 16 bits of linear light, and back (the nearest byte). */
const TO_LINEAR = Uint16Array.from({ length: 256 }, (_, i) => Math.round(srgbToLinear(i / 255) * FULL));
let toByte: Uint8Array | null = null;
/** The nearest sRGB byte of 16 bits of linear light. */
export function byteTable(): Uint8Array {
  if (toByte) return toByte;
  toByte = new Uint8Array(FULL + 1);
  let b = 0;
  for (let v = 0; v <= FULL; v++) {
    while (b < 255 && v * 2 > TO_LINEAR[b]! + TO_LINEAR[b + 1]!) b++;
    toByte[v] = b;
  }
  return toByte;
}

/** A painting as a PNG file: `keep` above `add`, sRGB coded. */
export function encodePaint(p: PaintPixels): Uint8Array {
  const n = p.size * p.size;
  const data = new Uint8ClampedArray(n * 8);
  const table = byteTable();
  for (let half = 0; half < 2; half++) {
    const from = half ? p.add : p.keep;
    for (let i = 0; i < n; i++) {
      const o = (half * n + i) * 4;
      data[o] = table[from[i * 3]!]!;
      data[o + 1] = table[from[i * 3 + 1]!]!;
      data[o + 2] = table[from[i * 3 + 2]!]!;
      data[o + 3] = 255;
    }
  }
  return encodePNG({ width: p.size, height: p.size * 2, data });
}

/** The painting of such a file; a blank one when it is damaged. */
export function decodePaint(bytes: Uint8Array | undefined, size: number): PaintPixels {
  const out = blankPaint(size);
  const image = bytes ? decodeImage(bytes) : null;
  if (!image || image.height !== image.width * 2) return out;
  const s = image.width;
  const n = s * s;
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      // (of another size: the nearest texel)
      const from = Math.floor(((y + 0.5) * s) / size) * s + Math.floor(((x + 0.5) * s) / size);
      const to = (y * size + x) * 3;
      for (let k = 0; k < 3; k++) {
        out.keep[to + k] = TO_LINEAR[image.data[from * 4 + k]!]!;
        out.add[to + k] = TO_LINEAR[image.data[(n + from) * 4 + k]!]!;
      }
    }
  return out;
}

/** The two pictures renderers read: sRGB coded, opaque; colours run on between the islands. */
export interface PaintPictures {
  keep: SampledTexture;
  add: SampledTexture;
}

/** The pictures of a painting. The texels between the islands take the colours around them: reductions mix them. */
export function paintPictures(
  p: PaintPixels,
  atlas: Pick<SurfaceAtlas, 'texels' | 'bleedTo'>,
): PaintPictures {
  const table = byteTable();
  const n = p.size * p.size;
  const picture = (from: Uint16Array): SampledTexture => {
    const data = new Uint8ClampedArray(n * 4);
    for (const list of [atlas.texels, atlas.bleedTo])
      for (const t of list) {
        data[t * 4] = table[from[t * 3]!]!;
        data[t * 4 + 1] = table[from[t * 3 + 1]!]!;
        data[t * 4 + 2] = table[from[t * 3 + 2]!]!;
        data[t * 4 + 3] = 255;
      }
    fillHoles(data, p.size);
    return { width: p.size, height: p.size, data };
  };
  return { keep: picture(p.keep), add: picture(p.add) };
}

/** Gives clear pixels the colours around them, from ever coarser means, and makes all opaque. */
export function fillHoles(data: Uint8ClampedArray, size: number): void {
  const levels: { size: number; rgbw: Float32Array }[] = [];
  let level = { size, rgbw: Float32Array.from(data) };
  while (level.size > 1) {
    levels.push(level);
    const s = level.size >> 1;
    const half = new Float32Array(s * s * 4);
    for (let y = 0; y < s; y++)
      for (let x = 0; x < s; x++) {
        let [r, g, b, w] = [0, 0, 0, 0];
        for (let k = 0; k < 4; k++) {
          const from = ((y * 2 + (k >> 1)) * level.size + x * 2 + (k & 1)) * 4;
          if (!(level.rgbw[from + 3]! > 0)) continue;
          r += level.rgbw[from]!;
          g += level.rgbw[from + 1]!;
          b += level.rgbw[from + 2]!;
          w++;
        }
        if (w) half.set([r / w, g / w, b / w, 255], (y * s + x) * 4);
      }
    level = { size: s, rgbw: half };
  }
  levels.push(level);
  for (let i = levels.length - 2; i >= 0; i--) {
    const { size: s, rgbw } = levels[i]!;
    const up = levels[i + 1]!;
    for (let y = 0; y < s; y++)
      for (let x = 0; x < s; x++) {
        const o = (y * s + x) * 4;
        if (rgbw[o + 3]! > 0) continue;
        const from = (Math.min(up.size - 1, y >> 1) * up.size + Math.min(up.size - 1, x >> 1)) * 4;
        rgbw.set(up.rgbw.subarray(from, from + 4), o);
      }
  }
  const out = levels[0]!.rgbw;
  for (let i = 0; i < data.length; i++) data[i] = i % 4 === 3 ? 255 : out[i]!;
}

/** Smooth noise in space, 0 … 1, about `cells` hills a metre; the same for the same place everywhere. */
export function spaceNoise(x: number, y: number, z: number, cells: number, seed: number): number {
  let sum = 0;
  let gain = 0.5;
  let f = cells;
  for (let octave = 0; octave < 3; octave++) {
    // (turned, a little more each time: walls and boards lie along the axes, and its grid would show)
    [x, y, z] = [
      (2 * x - 10 * y + 11 * z) / 15,
      (14 * x + 5 * y + 2 * z) / 15,
      (10 * y - 5 * x + 10 * z) / 15,
    ];
    sum += gain * valueNoise(x * f, y * f, z * f, seed + octave * 101);
    gain *= 0.5;
    f *= 2.03;
  }
  // (sums of noise crowd round the middle: drawn apart, there are bare and full places)
  const v = (sum / 0.875 - 0.5) * 2.1 + 0.5;
  return v <= 0 ? 0 : v >= 1 ? 1 : v;
}

function valueNoise(x: number, y: number, z: number, seed: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const iz = Math.floor(z);
  const fade = (t: number) => t * t * (3 - 2 * t);
  const fx = fade(x - ix);
  const fy = fade(y - iy);
  const fz = fade(z - iz);
  let sum = 0;
  for (let k = 0; k < 8; k++) {
    const a = k & 1;
    const b = (k >> 1) & 1;
    const c = k >> 2;
    const w = (a ? fx : 1 - fx) * (b ? fy : 1 - fy) * (c ? fz : 1 - fz);
    if (w > 0) sum += w * hash01(ix + a, iy + b, seed + Math.imul(iz + c, 7919));
  }
  return sum;
}
