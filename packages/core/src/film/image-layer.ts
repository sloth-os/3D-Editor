import type { StripData } from '../doc/types';
import type { PNGImage } from '../render/png';
import type { Layer, PixelRect } from './compose';

/*
 * An image as a layer of the film's picture: a storyboard, a card, a photograph under a slow zoom. The
 * image is halved until it is less than twice too large and then resampled along rows and columns with
 * weights that follow its place to a fraction of a pixel, so that slow moves glide.
 */

/** An image with its halves, quarters …, colours multiplied by alpha. */
export interface ImageLevels {
  width: number;
  height: number;
  levels: { w: number; h: number; data: Uint8Array }[];
  bytes: number;
}

export function imageLevels(image: PNGImage): ImageLevels {
  const { width, height } = image;
  const data = new Uint8Array(width * height * 4);
  for (let p = 0; p < data.length; p += 4) {
    const a = image.data[p + 3];
    data[p + 3] = a;
    for (let k = 0; k < 3; k++)
      data[p + k] = a === 255 ? image.data[p + k] : ((image.data[p + k] * a + 127) / 255) | 0;
  }
  return { width, height, levels: [{ w: width, h: height, data }], bytes: data.length };
}

/** The image halved `n` times (made when it is first asked for). */
function level(im: ImageLevels, n: number): ImageLevels['levels'][number] {
  while (im.levels.length <= n) {
    const s = im.levels[im.levels.length - 1];
    if (s.w < 2 || s.h < 2) return s;
    const [w, h] = [(s.w + 1) >> 1, (s.h + 1) >> 1];
    const data = new Uint8Array(w * h * 4);
    for (let y = 0; y < h; y++) {
      const r0 = y * 2 * s.w * 4;
      const r1 = Math.min(s.h - 1, y * 2 + 1) * s.w * 4;
      for (let x = 0; x < w; x++) {
        const c0 = x * 8;
        const c1 = Math.min(s.w - 1, x * 2 + 1) * 4;
        const o = (y * w + x) * 4;
        for (let k = 0; k < 4; k++)
          data[o + k] =
            (s.data[r0 + c0 + k] + s.data[r0 + c1 + k] + s.data[r1 + c0 + k] + s.data[r1 + c1 + k] + 2) >> 2;
      }
    }
    im.levels.push({ w, h, data });
    im.bytes += data.length;
  }
  return im.levels[n];
}

const ONE = 1 << 14;

/** For every pixel from `lo` to `hi`: the first source pixel, its weights, and how much of it the image covers. */
function taps(lo: number, hi: number, from: number, size: number, n: number) {
  const scale = n / size;
  const shrinks = scale > 1;
  const reach = shrinks ? scale : 2;
  const width = Math.ceil(reach * 2) + 1;
  const count = hi - lo;
  const first = new Int32Array(count);
  const weights = new Int32Array(count * width);
  const cover = new Int32Array(count);
  const w = new Float64Array(width);
  for (let i = 0; i < count; i++) {
    const x = lo + i;
    cover[i] = Math.round(Math.max(0, Math.min(x + 1, from + size) - Math.max(x, from)) * 256);
    const c = (x + 0.5 - from) * scale - 0.5;
    const f = Math.ceil(c - reach);
    first[i] = f;
    let sum = 0;
    for (let k = 0; k < width; k++) {
      const d = Math.abs(f + k - c);
      // a tent when it gets smaller; a cubic that keeps edges crisp when it gets larger
      const v = shrinks
        ? Math.max(0, 1 - d / scale)
        : d < 1
          ? 1 + d * d * (1.5 * d - 2.5)
          : d < 2
            ? 2 + d * (-4 + d * (2.5 - 0.5 * d))
            : 0;
      w[k] = v;
      sum += v;
    }
    let left = ONE;
    let most = 0;
    for (let k = 0; k < width; k++) {
      const v = Math.round((w[k] / sum) * ONE);
      weights[i * width + k] = v;
      left -= v;
      if (w[k] > w[most]) most = k;
    }
    weights[i * width + most] += left;
  }
  return { first, weights, cover, width };
}

export interface ImagePlace {
  fit: StripData['fit'];
  scale: number;
  /** Right and up, shares of the frame's height. */
  shift: readonly [number, number];
}

/**
 * An image in the picture `rect` of a frame `height` pixels high, fitted into `box` (default: that picture).
 * Null when nothing of it shows.
 */
export function imageLayer(
  im: ImageLevels,
  at: ImagePlace,
  rect: PixelRect,
  height: number,
  box: PixelRect = rect,
): Layer | null {
  const [W, H] = [box.x1 - box.x0, box.y1 - box.y0];
  let w = W;
  let h = H;
  if (at.fit !== 'STRETCH') {
    const [kx, ky] = [W / im.width, H / im.height];
    const k = at.fit === 'COVER' ? Math.max(kx, ky) : Math.min(kx, ky);
    w = im.width * k;
    h = im.height * k;
  }
  w *= at.scale;
  h *= at.scale;
  // a hair off the full size would leave a seam at the edges
  const x = (box.x0 + box.x1 - w) / 2 + at.shift[0] * height;
  const y = (box.y0 + box.y1 - h) / 2 - at.shift[1] * height;
  const x0 = Math.max(rect.x0, Math.floor(x + 1e-6));
  const y0 = Math.max(rect.y0, Math.floor(y + 1e-6));
  const x1 = Math.min(rect.x1, Math.ceil(x + w - 1e-6));
  const y1 = Math.min(rect.y1, Math.ceil(y + h - 1e-6));
  if (!(x1 > x0 && y1 > y0)) return null;
  let n = 0;
  while (im.width / 2 ** (n + 1) >= w && im.height / 2 ** (n + 1) >= h && n < 14) n++;
  const src = level(im, n);
  const X = taps(x0, x1, x, w, src.w);
  const Y = taps(y0, y1, y, h, src.h);
  const [ow, oh] = [x1 - x0, y1 - y0];
  const out = new Uint8ClampedArray(ow * oh * 4);
  // rows of the source, resampled across, kept as long as they are needed
  const rows = new Map<number, Int32Array>();
  const row = (sy: number): Int32Array => {
    let r = rows.get(sy);
    if (r) return r;
    r = new Int32Array(ow * 4);
    const base = sy * src.w * 4;
    for (let i = 0; i < ow; i++) {
      let [a, b, c, d] = [0, 0, 0, 0];
      for (let k = 0; k < X.width; k++) {
        const v = X.weights[i * X.width + k];
        if (!v) continue;
        const sx = X.first[i] + k;
        const p = base + (sx < 0 ? 0 : sx >= src.w ? src.w - 1 : sx) * 4;
        a += v * src.data[p];
        b += v * src.data[p + 1];
        c += v * src.data[p + 2];
        d += v * src.data[p + 3];
      }
      r[i * 4] = a >> 6;
      r[i * 4 + 1] = b >> 6;
      r[i * 4 + 2] = c >> 6;
      r[i * 4 + 3] = d >> 6;
    }
    rows.set(sy, r);
    return r;
  };
  const sum = new Float64Array(ow * 4);
  for (let j = 0; j < oh; j++) {
    sum.fill(0);
    for (const k of rows.keys()) if (k < Math.min(src.h - 1, Y.first[j])) rows.delete(k);
    for (let k = 0; k < Y.width; k++) {
      const v = Y.weights[j * Y.width + k];
      if (!v) continue;
      const r = row(Math.min(src.h - 1, Math.max(0, Y.first[j] + k)));
      for (let i = 0; i < sum.length; i++) sum[i] += v * r[i];
    }
    for (let i = 0; i < ow; i++) {
      const cover = (X.cover[i] * Y.cover[j]) / 65536;
      const o = (j * ow + i) * 4;
      const a = Math.min(255, Math.max(0, Math.round((sum[i * 4 + 3] / 4194304) * cover)));
      out[o + 3] = a;
      // a cubic may ring over the alpha: a colour is never more than it
      for (let k = 0; k < 3; k++) out[o + k] = Math.min(a, Math.round((sum[i * 4 + k] / 4194304) * cover));
    }
  }
  return { x: x0, y: y0, w: ow, h: oh, data: out };
}

/** How far a slow pan or zoom is at a share of its strip: it sets off and arrives softly. */
export function driftAt(t: number): number {
  const v = Math.min(1, Math.max(0, t));
  return 0.5 * v + 0.5 * v * v * (3 - 2 * v);
}

/** Where an image strip's image stands at a share of the strip's time. */
export function imagePlaceAt(
  s: Pick<StripData, 'fit' | 'scale' | 'shift' | 'motion'>,
  t: number,
): ImagePlace {
  if (!s.motion) return { fit: s.fit, scale: s.scale, shift: s.shift };
  const p = driftAt(t);
  // equal shares of size in equal times; on a grid, for powers differ in their last bit
  const scale = Math.round(s.scale * Math.pow(s.motion.scale / s.scale, p) * 1e6) / 1e6;
  return {
    fit: s.fit,
    scale,
    shift: [
      s.shift[0] + (s.motion.shift[0] - s.shift[0]) * p,
      s.shift[1] + (s.motion.shift[1] - s.shift[1]) * p,
    ],
  };
}
