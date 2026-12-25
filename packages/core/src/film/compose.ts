import type { StripBlend, TransitionData } from '../doc/types';

/*
 * Pictures over pictures, in display values and whole numbers, so that the browser and the server put
 * the same bytes together: layers with their blends, the transitions between two shots, fades and the
 * bars of the film's shape. Pictures are opaque RGBA8; a layer's colours are already multiplied by its
 * alpha. Weights go from 0 to 256.
 */

/** An opaque picture. */
export interface FilmImage {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

/** A piece of picture to lay over another: premultiplied RGBA, its first pixel at (x, y). */
export interface Layer {
  x: number;
  y: number;
  w: number;
  h: number;
  data: Uint8ClampedArray;
}

/** A part of the picture in whole pixels: from (x0, y0) up to but without (x1, y1). */
export interface PixelRect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

const byte = (v: number): number => Math.min(255, Math.max(0, Math.round(v * 255)));
export const colorBytes = (c: readonly number[]): [number, number, number] => [
  byte(c[0]),
  byte(c[1]),
  byte(c[2]),
];
/** A share of 0…1 as a weight of 0…256. */
export const weight = (v: number): number => Math.min(256, Math.max(0, Math.round(v * 256)));

export function flatPicture(width: number, height: number, color: readonly number[]): FilmImage {
  const data = new Uint8ClampedArray(width * height * 4);
  fillPicture(data, color);
  return { width, height, data };
}

function fillPicture(data: Uint8ClampedArray, color: readonly number[]): void {
  const [r, g, b] = colorBytes(color);
  data[0] = r;
  data[1] = g;
  data[2] = b;
  data[3] = 255;
  for (let n = 4; n < data.length; n *= 2) data.copyWithin(n, 0, Math.min(n, data.length - n));
}

/** Lays a layer over a picture, at a weight. */
export function blendLayer(into: FilmImage, layer: Layer, share: number, blend: StripBlend = 'OVER'): void {
  const { width: W, height: H, data: d } = into;
  const s = layer.data;
  const x0 = Math.max(0, layer.x);
  const x1 = Math.min(W, layer.x + layer.w);
  const y1 = Math.min(H, layer.y + layer.h);
  if (share <= 0) return;
  for (let y = Math.max(0, layer.y); y < y1; y++) {
    let p = (y * W + x0) * 4;
    let q = ((y - layer.y) * layer.w + (x0 - layer.x)) * 4;
    for (let x = x0; x < x1; x++, p += 4, q += 4) {
      if (!s[q + 3]) continue;
      const a = (s[q + 3] * share + 128) >> 8;
      for (let k = 0; k < 3; k++) {
        const c = (s[q + k] * share + 128) >> 8;
        const v = d[p + k];
        let m: number;
        if (blend === 'OVER') m = c * 255 + v * (255 - a);
        else if (blend === 'ADD') m = (v + c) * 255;
        else if (blend === 'MULTIPLY') m = v * (255 - a + c);
        else m = v * 255 + c * (255 - v);
        d[p + k] = ((m + 127) / 255) | 0;
      }
    }
  }
}

/** Lays one colour over the whole picture. */
export function blendColor(
  into: FilmImage,
  color: readonly number[],
  share: number,
  blend: StripBlend = 'OVER',
): void {
  if (share <= 0) return;
  const d = into.data;
  if (blend === 'OVER' && share >= 256) return fillPicture(d, color);
  const c = colorBytes(color);
  // what each value becomes, once
  const tables = c.map((col) => {
    const t = new Uint8Array(256);
    for (let v = 0; v < 256; v++) {
      const b =
        blend === 'OVER'
          ? col
          : blend === 'ADD'
            ? Math.min(255, v + col)
            : blend === 'MULTIPLY'
              ? Math.round((v * col) / 255)
              : 255 - Math.round(((255 - v) * (255 - col)) / 255);
      t[v] = (v * (256 - share) + b * share + 128) >> 8;
    }
    return t;
  });
  const [r, g, b] = tables;
  for (let p = 0; p < d.length; p += 4) {
    d[p] = r[d[p]];
    d[p + 1] = g[d[p + 1]];
    d[p + 2] = b[d[p + 2]];
  }
}

/** Lays a layer over a picture that is itself a layer: premultiplied, clear where nothing is. */
export function coverLayer(into: FilmImage, layer: Layer, share: number): void {
  const { width: W, height: H, data: d } = into;
  const s = layer.data;
  const [x0, x1] = [Math.max(0, layer.x), Math.min(W, layer.x + layer.w)];
  const y1 = Math.min(H, layer.y + layer.h);
  if (share <= 0) return;
  for (let y = Math.max(0, layer.y); y < y1; y++) {
    let p = (y * W + x0) * 4;
    let q = ((y - layer.y) * layer.w + (x0 - layer.x)) * 4;
    for (let x = x0; x < x1; x++, p += 4, q += 4) {
      if (!s[q + 3]) continue;
      const rest = 255 - ((s[q + 3] * share + 128) >> 8);
      for (let k = 0; k < 4; k++)
        d[p + k] = ((((s[q + k] * share + 128) >> 8) * 255 + d[p + k] * rest + 127) / 255) | 0;
    }
  }
}

/** Lays one colour over a premultiplied picture. */
export function coverColor(into: FilmImage, color: readonly number[], share: number): void {
  if (share <= 0) return;
  const c = [...colorBytes(color), 255];
  const d = into.data;
  for (let p = 0; p < d.length; p += 4)
    for (let k = 0; k < 4; k++) d[p + k] = (d[p + k] * (256 - share) + c[k] * share + 128) >> 8;
}

/** Premultiplied to straight alpha, in place: what a canvas takes. */
export function straighten(p: FilmImage): void {
  const d = p.data;
  for (let i = 0; i < d.length; i += 4) {
    const a = d[i + 3];
    if (a === 0 || a === 255) continue;
    for (let k = 0; k < 3; k++) d[i + k] = Math.round((d[i + k] * 255) / a);
  }
}

/** Mixes `b` into `a`, in place. */
export function mixInto(a: FilmImage, b: FilmImage, share: number): void {
  const [d, s] = [a.data, b.data];
  if (share <= 0) return;
  if (share >= 256) return d.set(s);
  const rest = 256 - share;
  for (let p = 0; p < d.length; p += 4) {
    d[p] = (d[p] * rest + s[p] * share + 128) >> 8;
    d[p + 1] = (d[p + 1] * rest + s[p + 1] * share + 128) >> 8;
    d[p + 2] = (d[p + 2] * rest + s[p + 2] * share + 128) >> 8;
  }
}

/** Slow at both ends. */
export const smooth = (t: number): number => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));
/** Slower still at both ends, and faster between. */
const smoother = (t: number): number => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * t * (t * (t * 6 - 15) + 10));

/** A weight for every pixel: `of(x, y)` gives 0…1 from the pixel's middle. Mixes `b` into `a` by it. */
function mixBy(a: FilmImage, b: FilmImage, r: PixelRect, of: (x: number, y: number) => number): void {
  const [d, s] = [a.data, b.data];
  for (let y = r.y0; y < r.y1; y++)
    for (let x = r.x0, p = (y * a.width + r.x0) * 4; x < r.x1; x++, p += 4) {
      const v = of(x + 0.5, y + 0.5);
      if (v <= 0) continue;
      const w = v >= 1 ? 256 : Math.round(v * 256);
      const rest = 256 - w;
      d[p] = (d[p] * rest + s[p] * w + 128) >> 8;
      d[p + 1] = (d[p + 1] * rest + s[p + 1] * w + 128) >> 8;
      d[p + 2] = (d[p + 2] * rest + s[p + 2] * w + 128) >> 8;
    }
}

/** A circle round `at` (pixels; the middle) that opens `b` over `a`: `open` 0 shut … 1 all of the picture. */
export function irisInto(
  a: FilmImage,
  b: FilmImage,
  open: number,
  softness: number,
  r: PixelRect,
  at: readonly [number, number] | null = null,
): void {
  const [cx, cy] = at ?? [(r.x0 + r.x1) / 2, (r.y0 + r.y1) / 2];
  // to the farthest corner
  const [hx, hy] = [Math.max(cx - r.x0, r.x1 - cx), Math.max(cy - r.y0, r.y1 - cy)];
  const soft = Math.max(1.5, softness * (r.y1 - r.y0));
  const edge = open * (Math.sqrt(hx * hx + hy * hy) + soft);
  if (open <= 0) return;
  mixBy(a, b, r, (x, y) => {
    const dx = x - cx;
    const dy = y - cy;
    return smooth((edge - Math.sqrt(dx * dx + dy * dy)) / soft);
  });
}

function wipeInto(
  a: FilmImage,
  b: FilmImage,
  t: number,
  angle: number,
  softness: number,
  r: PixelRect,
): void {
  // on a grid, for the last bit of a cosine differs between machines
  const c = Math.round(Math.cos(angle) * 16384) / 16384;
  const s = -Math.round(Math.sin(angle) * 16384) / 16384;
  const [hx, hy] = [(r.x1 - r.x0) / 2, (r.y1 - r.y0) / 2];
  const half = Math.abs(c) * hx + Math.abs(s) * hy;
  const soft = Math.max(1.5, softness * 2 * half);
  const edge = -half + t * (2 * half + soft);
  const [cx, cy] = [(r.x0 + r.x1) / 2, (r.y0 + r.y1) / 2];
  mixBy(a, b, r, (x, y) => smooth((edge - ((x - cx) * c + (y - cy) * s)) / soft));
}

/**
 * Pictures that stand in a row and move past, blurred by how fast they go: from `a` to `b` by `steps`
 * widths of the picture (between them, mirrored ones), `at` of the way, `speed` of the way a frame.
 */
function slideInto(
  a: FilmImage,
  b: FilmImage,
  angle: number,
  steps: number,
  at: number,
  speed: number,
  r: PixelRect,
): void {
  const c = Math.cos(angle);
  const s = -Math.sin(angle);
  const across = Math.abs(c) >= Math.abs(s) - 1e-9;
  const forward = across ? c >= 0 : s >= 0;
  const W = a.width;
  const n = across ? r.x1 - r.x0 : r.y1 - r.y0;
  const lanes = across ? r.y1 - r.y0 : r.x1 - r.x0;
  if (n < 1 || lanes < 1) return;
  const way = steps * n;
  // half a frame's way is what a shutter sees
  const length = Math.max(1, Math.min(way, Math.abs(speed) * way * 0.5));
  // in the row, `a` stands at 0 and `b` at −way (moving forward) or +way
  const from = (forward ? -at * way : at * way) - (length - 1) / 2;
  const first = Math.floor(from);
  const count = n + Math.ceil(length) + 2;
  const which = new Uint8Array(count);
  const place = new Int32Array(count);
  const stride = across ? 4 : W * 4;
  for (let i = 0; i < count; i++) {
    const u = first + i;
    let k = Math.floor(u / n);
    let v = u - k * n;
    k = Math.abs(k);
    if ((forward && u > n - 1) || (!forward && u < 0)) {
      // beyond the ends there is more of the same picture, mirrored
      k = 0;
      v = forward ? 2 * n - 1 - u : -1 - u;
      v = Math.min(n - 1, Math.max(0, v));
    } else if (k > steps) {
      k = steps;
      v = 0;
    }
    const isB = k * 2 > steps;
    // every second picture is mirrored, so that no edge shows; the two ends stand right
    const turned = steps > 1 && (isB ? steps - k : k) % 2 === 1;
    which[i] = isB ? 1 : 0;
    place[i] = (turned ? n - 1 - v : v) * stride;
  }
  const src = [a.data, b.data];
  const out = new Uint8ClampedArray(n * 3);
  const sums = [new Float64Array(count + 1), new Float64Array(count + 1), new Float64Array(count + 1)];
  const f0 = from - first;
  for (let l = 0; l < lanes; l++) {
    const base = across ? ((r.y0 + l) * W + r.x0) * 4 : (r.y0 * W + r.x0 + l) * 4;
    for (let k = 0; k < 3; k++) {
      const P = sums[k];
      for (let i = 0; i < count; i++) P[i + 1] = P[i] + src[which[i]][base + place[i] + k];
      for (let i = 0; i < n; i++) {
        const lo = f0 + i;
        const hi = lo + length;
        const li = Math.floor(lo);
        const hj = Math.floor(hi);
        const sum =
          P[hj] + (hi - hj) * (P[Math.min(count, hj + 1)] - P[hj]) - P[li] - (lo - li) * (P[li + 1] - P[li]);
        out[i * 3 + k] = Math.round(sum / length);
      }
    }
    for (let i = 0, p = base; i < n; i++, p += stride) {
      a.data[p] = out[i * 3];
      a.data[p + 1] = out[i * 3 + 1];
      a.data[p + 2] = out[i * 3 + 2];
    }
  }
}

/** Widths of the picture a whip passes. */
const WHIP_STEPS = 3;

/**
 * Takes picture `a` to picture `b` by a transition that is `t` of its way (0…1), in place in `a`;
 * `b` is left as it is. Null stands for the transition's colour. `rect`: where the film's picture is.
 */
export function transitionInto(
  a: FilmImage,
  b: FilmImage,
  tr: TransitionData,
  t: number,
  rect: PixelRect,
  /** Whether `a` or `b` is nothing but the colour: a transition out of or into a gap. */
  alone: 'A' | 'B' | null = null,
  /** The middle of an iris in pixels (null: that of the picture). */
  center: readonly [number, number] | null = null,
): void {
  const step = 1 / Math.max(1, alone ? tr.length / 2 : tr.length);
  switch (tr.type) {
    case 'DIP': {
      if (alone) return mixInto(a, b, weight(smooth(t)));
      const flat = flatPicture(a.width, a.height, tr.color);
      if (t < 0.5) return mixInto(a, flat, weight(smooth(t * 2)));
      mixInto(a, b, 256);
      return mixInto(a, flat, weight(smooth(2 - 2 * t)));
    }
    case 'WIPE':
      return wipeInto(a, b, 0.35 * t + 0.65 * smooth(t), tr.angle, tr.softness, rect);
    case 'IRIS': {
      const e = smooth(t);
      if (alone !== 'B') return irisInto(a, b, e, tr.softness, rect, center);
      // into nothing: the circle closes over what was there
      const was: FilmImage = { ...a, data: new Uint8ClampedArray(a.data) };
      a.data.set(b.data);
      return irisInto(a, was, 1 - e, tr.softness, rect, center);
    }
    case 'PUSH':
      return slideInto(a, b, tr.angle, 1, smoother(t), smoother(t + step / 2) - smoother(t - step / 2), rect);
    case 'WHIP':
      return slideInto(
        a,
        b,
        tr.angle,
        WHIP_STEPS,
        smoother(t),
        1.6 * (smoother(t + step / 2) - smoother(t - step / 2)),
        rect,
      );
    default:
      return mixInto(a, b, weight(t));
  }
}

/** Covers what lies outside the film's picture with black. */
export function drawBars(into: FilmImage, r: PixelRect): void {
  const { width: W, height: H, data } = into;
  const black = new Uint32Array(data.buffer, data.byteOffset, W * H);
  const ink = new Uint32Array(new Uint8Array([0, 0, 0, 255]).buffer)[0];
  black.fill(ink, 0, r.y0 * W);
  black.fill(ink, r.y1 * W, H * W);
  if (r.x0 > 0 || r.x1 < W)
    for (let y = r.y0; y < r.y1; y++) {
      black.fill(ink, y * W, y * W + r.x0);
      black.fill(ink, y * W + r.x1, (y + 1) * W);
    }
}
