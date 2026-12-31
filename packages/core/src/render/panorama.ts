import { RGBE_STEP } from '../io/radiance';
import type { Vec3 } from '../math/types';
import { linearToSrgb } from './color';
import type { SampledTexture } from './raster';

/*
 * Round pictures of a place (equirectangular panoramas) as light and background: read in linear light
 * whether they are ordinary pictures or carry the full range (`encoding: 'rgbe'`, .hdr), and the sun in
 * them, which a renderer without paths of light has to know as a lamp: spread over the soft light of the
 * sky it would throw no shadow.
 *
 * Directions follow Cycles: u = 0.5 − atan2(y, x) / 2π (the middle of the picture faces +X), v rises from
 * the nadir (0) to the zenith (1); the first row of a picture is its zenith. They are the picture's own,
 * before the world turns it.
 */

const SRGB_LUT = new Float32Array(256).map((_, i) => {
  const c = i / 255;
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
});

const lum = (r: number, g: number, b: number) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

/** The linear colour of the pixel at byte `o`, into out. */
export function linearTexel(img: SampledTexture, o: number, out: Float64Array): void {
  const d = img.data;
  if (img.encoding === 'rgbe') {
    const step = RGBE_STEP[d[o + 3]!]!;
    out[0] = d[o]! * step;
    out[1] = d[o + 1]! * step;
    out[2] = d[o + 2]! * step;
  } else {
    out[0] = SRGB_LUT[d[o]!]!;
    out[1] = SRGB_LUT[d[o + 1]!]!;
    out[2] = SRGB_LUT[d[o + 2]!]!;
  }
}

/** The picture at (u, v), bilinear, × `k`, into out. */
export function samplePanorama(
  img: SampledTexture,
  u: number,
  v: number,
  k: number,
  out: Float64Array,
): void {
  const W = img.width;
  const H = img.height;
  if (!(u === u && v === v)) {
    out[0] = out[1] = out[2] = 0;
    return;
  }
  // row 0 of the image is the zenith
  const fx = u * W - 0.5;
  const fy = Math.min(H - 1, Math.max(0, (1 - v) * H - 0.5));
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const ax = fx - x0;
  const ay = fy - y0;
  const xa = ((x0 % W) + W) % W;
  const xb = xa + 1 === W ? 0 : xa + 1;
  const yb = Math.min(H - 1, y0 + 1);
  const d = img.data;
  const i00 = (y0 * W + xa) * 4;
  const i10 = (y0 * W + xb) * 4;
  const i01 = (yb * W + xa) * 4;
  const i11 = (yb * W + xb) * 4;
  let w00 = (1 - ax) * (1 - ay) * k;
  let w10 = ax * (1 - ay) * k;
  let w01 = (1 - ax) * ay * k;
  let w11 = ax * ay * k;
  if (img.encoding === 'rgbe') {
    w00 *= RGBE_STEP[d[i00 + 3]!]!;
    w10 *= RGBE_STEP[d[i10 + 3]!]!;
    w01 *= RGBE_STEP[d[i01 + 3]!]!;
    w11 *= RGBE_STEP[d[i11 + 3]!]!;
    for (let c = 0; c < 3; c++)
      out[c] = d[i00 + c]! * w00 + d[i10 + c]! * w10 + d[i01 + c]! * w01 + d[i11 + c]! * w11;
    return;
  }
  const L = SRGB_LUT;
  out[0] = L[d[i00]!]! * w00 + L[d[i10]!]! * w10 + L[d[i01]!]! * w01 + L[d[i11]!]! * w11;
  out[1] = L[d[i00 + 1]!]! * w00 + L[d[i10 + 1]!]! * w10 + L[d[i01 + 1]!]! * w01 + L[d[i11 + 1]!]! * w11;
  out[2] = L[d[i00 + 2]!]! * w00 + L[d[i10 + 2]!]! * w10 + L[d[i01 + 2]!]! * w01 + L[d[i11 + 2]!]! * w11;
}

// ---------------------------------------------------------------- the sun in a picture

/** The sun of a picture: what is taken out of its soft light and shines as a lamp instead. */
export interface PanoramaSun {
  /** Towards it (unit). */
  direction: Vec3;
  /** Light on a surface that faces it, linear red, green, blue (the picture's units × steradians). */
  irradiance: Vec3;
  /** Half of its angular size (radians). */
  angularRadius: number;
  /**
   * Its pixels: those brighter than `above` around the brightest place `at` (as near as the cosine
   * `within`). With their light taken out they show `sky`, the colour around them.
   */
  spot: { at: Vec3; within: number; above: number; sky: Vec3 };
}

const RAD = Math.PI / 180;
/** How far from the brightest place its light is gathered, and the ring that says how bright the sky is. */
const REACH = 5 * RAD;
const RING = [6 * RAD, 10 * RAD] as const;
/** Larger than this it is no sun but a window or a soft box (half of its angular size). */
const LARGEST = 4.5 * RAD;
/** The real one's: pictures cannot show it any smaller than their pixels. */
const SMALLEST = 0.265 * RAD;
/** How much brighter than the sky around it the pixels of the sun and its haze are. */
const BRIGHTER = 4;
/** What it has to give a surface that faces it, against all other light: less throws no shadow to speak of. */
const LEAST_SHARE = 0.2;
/** Width of the picture the brightest place is looked for in. */
const SEARCH_WIDTH = 512;

const suns = new WeakMap<SampledTexture, PanoramaSun | null>();

/**
 * The sun of a picture with the full range of light, or null: its brightest place, when it is small and
 * brings a good part of the light. (Any other picture has none: white is as bright as it gets.)
 */
export function panoramaSun(img: SampledTexture): PanoramaSun | null {
  if (img.encoding !== 'rgbe') return null;
  let sun = suns.get(img);
  if (sun === undefined) suns.set(img, (sun = findSun(img)));
  return sun;
}

function findSun(img: SampledTexture): PanoramaSun | null {
  const { width: W, height: H } = img;
  if (W < 16 || H < 8) return null;
  const w = Math.min(SEARCH_WIDTH, W);
  const h = Math.max(1, Math.min(w >> 1, H));
  const small = reducePanorama(img, w, h);
  let best = -1;
  let peak = 0;
  for (let i = 0; i < w * h; i++) {
    const l = lum(small[i * 3]!, small[i * 3 + 1]!, small[i * 3 + 2]!);
    if (l > peak) {
      peak = l;
      best = i;
    }
  }
  if (best < 0 || !Number.isFinite(peak)) return null;
  const px = new Float64Array(3);
  let seed = directionAt(((best % w) + 0.5) / w, (Math.floor(best / w) + 0.5) / h);
  // (a sun too bright for its camera is an even disc, and this any pixel of it: on to its middle)
  for (let k = 0; k < 3; k++) seed = middleOf(img, seed, peak / 2, px);

  // the sky around it, and the brightest pixel
  const ring = [0, 0, 0];
  let ringed = 0;
  let top = 0;
  const [near, far] = [Math.cos(RING[0]), Math.cos(RING[1])];
  const reach = Math.cos(REACH);
  aroundPlace(img, seed, RING[1], (o, omega, c) => {
    if (c < far) return;
    if (c < near) {
      linearTexel(img, o, px);
      for (let k = 0; k < 3; k++) ring[k]! += px[k]! * omega;
      ringed += omega;
    } else if (c >= reach) {
      linearTexel(img, o, px);
      top = Math.max(top, lum(px[0]!, px[1]!, px[2]!));
    }
  });
  if (!(ringed > 0)) return null;
  const sky: Vec3 = [ring[0]! / ringed, ring[1]! / ringed, ring[2]! / ringed];
  const around = lum(...sky);
  // (its haze goes with it: that light comes from there too)
  const above = Math.max(BRIGHTER * around, top * 1e-4);
  if (!(top > above)) return null;

  // its light: what these pixels have more than the sky around them
  const E = [0, 0, 0];
  const d = [0, 0, 0];
  let light = 0;
  const parts: [number, number, number, number][] = [];
  aroundPlace(img, seed, REACH, (o, omega, c, x, y, z) => {
    if (c < reach) return;
    linearTexel(img, o, px);
    const l = lum(px[0]!, px[1]!, px[2]!);
    if (!(l > above)) return;
    for (let k = 0; k < 3; k++) E[k]! += Math.max(0, px[k]! - sky[k]!) * omega;
    const more = (l - around) * omega;
    light += more;
    d[0]! += x * more;
    d[1]! += y * more;
    d[2]! += z * more;
    parts.push([more, x, y, z]);
  });
  const l = Math.hypot(d[0]!, d[1]!, d[2]!);
  if (!(light > 0) || !(l > 0)) return null;
  const direction: Vec3 = [d[0]! / l, d[1]! / l, d[2]! / l];
  // the size of an even disc half of whose light lies as near to its middle: the haze around the sun
  // counts little, however far it reaches
  const by = parts
    .map(([more, x, y, z]): [number, number] => [
      Math.acos(Math.min(1, x * direction[0] + y * direction[1] + z * direction[2])),
      more,
    ])
    .sort((a, b) => a[0] - b[0]);
  let gathered = 0;
  let half = 0;
  for (const [angle, more] of by) {
    gathered += more;
    half = angle;
    if (gathered >= light / 2) break;
  }
  const angularRadius = Math.max(SMALLEST, half * Math.SQRT2);
  if (angularRadius > LARGEST) return null;

  // all other light on a surface that faces it
  let rest = -light;
  for (let j = 0; j < h; j++) {
    const v = (j + 0.5) / h;
    const omega = ((2 * Math.PI) / w) * (Math.PI / h) * Math.cos(Math.PI * (v - 0.5));
    for (let i = 0; i < w; i++) {
      const at = directionAt((i + 0.5) / w, v);
      const c = at[0] * direction[0] + at[1] * direction[1] + at[2] * direction[2];
      if (c <= 0) continue;
      const o = (j * w + i) * 3;
      rest += lum(small[o]!, small[o + 1]!, small[o + 2]!) * omega * c;
    }
  }
  if (light < LEAST_SHARE * Math.max(0, rest)) return null;
  return {
    direction,
    irradiance: [E[0]!, E[1]!, E[2]!],
    angularRadius,
    spot: { at: seed, within: reach, above, sky },
  };
}

/** The middle of the pixels brighter than `above` within reach of a place, or the place itself. */
function middleOf(img: SampledTexture, from: Vec3, above: number, px: Float64Array): Vec3 {
  const sum = [0, 0, 0];
  const reach = Math.cos(REACH);
  aroundPlace(img, from, REACH, (o, omega, c, x, y, z) => {
    if (c < reach) return;
    linearTexel(img, o, px);
    if (!(lum(px[0]!, px[1]!, px[2]!) >= above)) return;
    sum[0]! += x * omega;
    sum[1]! += y * omega;
    sum[2]! += z * omega;
  });
  const l = Math.hypot(sum[0]!, sum[1]!, sum[2]!);
  return l > 0 ? [sum[0]! / l, sum[1]! / l, sum[2]! / l] : from;
}

/** The direction (unit) of a place in a picture. */
function directionAt(u: number, v: number): Vec3 {
  const phi = 2 * Math.PI * (0.5 - u);
  const el = Math.PI * (v - 0.5);
  const c = Math.cos(el);
  return [c * Math.cos(phi), c * Math.sin(phi), Math.sin(el)];
}

/**
 * Calls `see` for the pixels of a picture in the rows within `angle` of a direction: the pixel's first
 * byte, its solid angle, the cosine of its angle to the direction, and its own direction.
 */
function aroundPlace(
  img: SampledTexture,
  to: Readonly<Vec3>,
  angle: number,
  see: (o: number, omega: number, cos: number, x: number, y: number, z: number) => void,
): void {
  const { width: W, height: H } = img;
  const el = Math.asin(Math.min(1, Math.max(-1, to[2])));
  const row = (e: number) => ((Math.PI / 2 - e) / Math.PI) * H;
  const y0 = Math.max(0, Math.floor(row(el + angle)) - 1);
  const y1 = Math.min(H - 1, Math.ceil(row(el - angle)) + 1);
  for (let y = y0; y <= y1; y++) {
    const e = Math.PI * (0.5 - (y + 0.5) / H);
    const c = Math.cos(e);
    const z = Math.sin(e);
    const omega = ((2 * Math.PI) / W) * (Math.PI / H) * c;
    for (let x = 0; x < W; x++) {
      const phi = 2 * Math.PI * (0.5 - (x + 0.5) / W);
      const dx = c * Math.cos(phi);
      const dy = c * Math.sin(phi);
      see((y * W + x) * 4, omega, dx * to[0] + dy * to[1] + z * to[2], dx, dy, z);
    }
  }
}

/**
 * A picture averaged to `w` × `h` linear pixels, rows from the nadir up (red, green, blue floats). With
 * `sun` its place shows the sky around it.
 */
export function reducePanorama(
  img: SampledTexture,
  w: number,
  h: number,
  sun: PanoramaSun | null = null,
): Float32Array {
  const W = img.width;
  const H = img.height;
  const data = new Float32Array(w * h * 3);
  const px = new Float64Array(3);
  const spot = sun?.spot;
  for (let j = 0; j < h; j++) {
    const y0 = Math.floor((1 - (j + 1) / h) * H);
    const y1 = Math.max(y0 + 1, Math.floor((1 - j / h) * H));
    for (let i = 0; i < w; i++) {
      const x0 = Math.floor((i / w) * W);
      const x1 = Math.max(x0 + 1, Math.floor(((i + 1) / w) * W));
      let r = 0;
      let g = 0;
      let b = 0;
      let n = 0;
      for (let y = y0; y < y1 && y < H; y++)
        for (let x = x0; x < x1 && x < W; x++) {
          linearTexel(img, (y * W + x) * 4, px);
          if (spot && lum(px[0]!, px[1]!, px[2]!) > spot.above) {
            const d = directionAt((x + 0.5) / W, 1 - (y + 0.5) / H);
            if (d[0] * spot.at[0] + d[1] * spot.at[1] + d[2] * spot.at[2] >= spot.within) px.set(spot.sky);
          }
          r += px[0]!;
          g += px[1]!;
          b += px[2]!;
          n++;
        }
      if (n) {
        const o = (j * w + i) * 3;
        data[o] = r / n;
        data[o + 1] = g / n;
        data[o + 2] = b / n;
      }
    }
  }
  return data;
}

/**
 * A picture as a small one that a screen can show (red, green, blue, alpha; top row first): as bright as a
 * photograph would be exposed, the sun and lamps white.
 */
export function panoramaPreview(
  img: SampledTexture,
  width: number,
): { width: number; height: number; data: Uint8ClampedArray<ArrayBuffer> } {
  const w = Math.max(1, Math.min(img.width, Math.round(width)));
  const h = Math.max(1, Math.round((img.height * w) / img.width));
  const light = resizePanorama(img, w, h).data;
  let sum = 0;
  for (let i = 0; i < w * h; i++) {
    const l = lum(light[i * 3]!, light[i * 3 + 1]!, light[i * 3 + 2]!);
    sum += Math.log(1e-6 + (l > 0 ? l : 0));
  }
  const k = 0.5 / Math.exp(sum / (w * h));
  const data = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    for (let c = 0; c < 3; c++) data[i * 4 + c] = linearToSrgb(1 - Math.exp(-k * light[i * 3 + c]!)) * 255;
    data[i * 4 + 3] = 255;
  }
  return { width: w, height: h, data };
}

/** A smaller version of a picture as linear floats, top row first (every pixel the mean of its place). */
export function resizePanorama(
  img: SampledTexture,
  width: number,
  height: number,
): { width: number; height: number; data: Float32Array } {
  const up = reducePanorama(img, width, height);
  const data = new Float32Array(up.length);
  const row = width * 3;
  for (let y = 0; y < height; y++) data.set(up.subarray(y * row, (y + 1) * row), (height - 1 - y) * row);
  return { width, height, data };
}
