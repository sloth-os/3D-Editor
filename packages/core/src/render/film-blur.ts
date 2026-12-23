import { pooledFloat32, pooledFloat64, pooledUint32 } from './buffers';

/*
 * What a film camera does to a sharp picture: the blur of things in motion while its shutter is open, and
 * the discs of light of what is out of focus (`SoftwareRenderOptions.shutter`, `lensBlur`).
 *
 * The picture is rendered once. Every pixel then hands out its light (it is scattered, not gathered): to
 * the pixels along the way the point it shows takes while the shutter is open, and to the disc its point
 * makes on the film. A bright dot becomes a disc with a crisp edge, no light is lost or made, and there
 * is no noise that could flicker.
 *
 * What lies in front has to cover what lies behind. The pixels are sorted into thin layers by distance
 * (finer where the blur changes quickly), and the layers are laid over each other from the back to the
 * front, each covering as much as it hands out. Behind something blurred the picture knows nothing: a
 * pixel that receives less light than one pixel's (`missing`) lost it to a blur, and shows for the rest
 * the colours around it that lie farther away (a pyramid of ever smaller pictures), so that a fast arm is
 * as transparent in its middle as at its edges.
 *
 * A disc or a streak is written as the changes at the two ends of each of its rows, and one running sum
 * over the rows makes the picture of a layer: a disc costs its height, not its area. Where discs are large,
 * squares of 2 × 2 or 4 × 4 pixels hand out their light together.
 */

/** One picture to blur: scene-linear colour premultiplied by how much it covers, four floats a pixel. */
export interface BlurPicture {
  film: Float32Array;
  /** Distance from the camera plane of what each pixel shows (metres; Infinity: the sky). */
  depth: Float32Array;
  /** Where the point is seen when the shutter opens and when it closes, from the pixel (x, y each). */
  motion: Float32Array | null;
}

/** Out-of-focus discs: a point at depth d has the radius `scale` × |1 / d − 1 / focus| pixels. */
export interface LensBlur {
  scale: number;
  focus: number;
}

/** Radius (share of the picture's height) no disc goes past. */
export const MAX_DISC = 0.045;
/** Way (share of the picture's width) no streak goes past. */
export const MAX_STREAK = 0.4;
/** Radii up to this many pixels, and ways up to this many, are taken for sharp. */
const SHARP_RADIUS = 0.36;
const SHARP_WAY = 0.5;
/** Radii from which 2 × 2 and 4 × 4 pixels hand out their light together. */
const PAIR_RADIUS = 3;
const QUAD_RADIUS = 8;
/** Thickness of a layer: share of the distance, and pixels of disc radius near the focus. */
const LAYER_DEPTH = 0.09;
const LAYER_RADIUS = 1.2;
/** A layer that covers more than this has no holes worth filling. */
const FULL = 0.985;
/** A pixel covered by more than this knows its own colour. */
const KNOWN = 0.04;
/** Least share of a pixel that is a hole. */
const LOST = 0.05;
/** Share from there on that is a hole for certain. */
const SURE = 0.12;
/** Layers whose holes are filled from one pyramid of what is behind the first of them. */
const FILL_LAYERS = 4;

// ---------------------------------------------------------------------------------- discs

/** A disc as changes along its rows: `dy`, `dx` (from its centre) and the change in weight; the sum is 1. */
interface Disc {
  dy: Int16Array;
  dx: Int16Array;
  w: Float64Array;
}

/** Steps of radius the discs are made in, per pixel of radius: finer for small ones. */
const radiusIndex = (r: number) => (r < 8 ? Math.round(r * 16) : 64 + Math.round(r * 8));
const indexRadius = (i: number) => (i < 128 ? i / 16 : (i - 64) / 8);
/** By radius index; the second for discs centred on a pixel's corner (squares of pixels). */
const discs: [(Disc | undefined)[], (Disc | undefined)[]] = [[], []];

/** The disc of radius index `i`; `corner`: its centre is the corner before pixel 0 instead of its middle. */
function discOf(i: number, corner: 0 | 1): Disc {
  let d = discs[corner][i];
  if (d) return d;
  const r = indexRadius(i);
  const c = corner ? -0.5 : 0;
  const reach = Math.ceil(r + 1);
  const dy: number[] = [];
  const dx: number[] = [];
  const w: number[] = [];
  const FINE = 8;
  const row = new Float64Array(2 * reach + 3);
  for (let y = -reach; y <= reach; y++) {
    row.fill(0);
    let any = false;
    for (let s = 0; s < FINE; s++) {
      const v = y - c + (s + 0.5) / FINE - 0.5;
      const h2 = r * r - v * v;
      if (h2 <= 0) continue;
      any = true;
      const half = Math.sqrt(h2);
      for (let x = -reach; x <= reach; x++) {
        const m = x - c;
        const cover = Math.min(m + 0.5, half) - Math.max(m - 0.5, -half);
        if (cover > 0) row[x + reach] += cover;
      }
    }
    if (!any) continue;
    let before = 0;
    for (let x = -reach; x <= reach + 1; x++) {
      const now = x <= reach ? row[x + reach] : 0;
      if (Math.abs(now - before) > 1e-9) {
        dy.push(y);
        dx.push(x);
        w.push(now - before);
      }
      before = now;
    }
  }
  // (each row's changes add up to 0: the sum of the weights is that of the running sums)
  let sum = 0;
  for (let k = 0; k < w.length; k++) sum -= w[k] * dx[k];
  d = { dy: Int16Array.from(dy), dx: Int16Array.from(dx), w: Float64Array.from(w, (v) => v / sum) };
  discs[corner][i] = d;
  return d;
}

// ---------------------------------------------------------------------------------- pixels → items

/** Sizes of what hands out its light together, in the upper bits of an item (the lower: its pixel). */
const ITEM_SIZE = 0x4000000;
const ONE = 0;
const TWO = 1;
const FOUR = 2;
const COLUMN = 3;
/** Pixels of a COLUMN (long ways up or down). */
const COLUMN_PIXELS = 6;

/** The layer of what is `d` away: grows with the distance. */
function layerOf(d: number, lens: LensBlur | null): number {
  const far = d < 1e5 ? (d > 1e-3 ? d : 1e-3) : 1e5;
  let l = (Math.log(far) + 7) / LAYER_DEPTH;
  if (lens) {
    const c = lens.scale * (1 / lens.focus - 1 / far);
    // a layer is LAYER_RADIUS thick at the focus and grows with the discs
    l += ((c < 0 ? -1 : 1) * Math.log(1 + Math.abs(c) / 3) * 3) / LAYER_RADIUS + 60;
  }
  return l | 0;
}

/** The buffers of a blur, padded so that no disc leaves them. */
interface Canvas {
  w: number;
  h: number;
  pad: number;
  /** Floats of a row of `change` / 4. */
  stride: number;
  /** Changes along the rows: colour and cover. */
  change: Float64Array;
  /** Columns written in each row. */
  from: Int32Array;
  to: Int32Array;
  /** How far the light of the whole picture goes across and up or down. */
  reachX: number;
  reachY: number;
}

/** Bytes of the pooled buffers `blurFilm` works in for a picture. */
export function blurBufferBytes(width: number, height: number, motion: boolean, air: boolean): number {
  const n = width * height;
  const pad = Math.ceil(MAX_DISC * height) + 4;
  const layers = air ? 2 : 1;
  return (
    (width + 2 * pad) * (height + 2 * pad) * 32 +
    n * 16 +
    // items and their layers; the pyramid that fills holes
    n * 4 * 3 * layers +
    n * 4 +
    (width + 2 * pad) * (height + 2 * pad) * 8 +
    Math.ceil(n * 16 * 0.34) +
    (motion ? n * 16 * layers : 0)
  );
}

/** Whether the way at `o` goes far up or down and hardly to a side. */
function upright(motion: Float32Array, o: number): boolean {
  const y = Math.abs(motion[o + 3] - motion[o + 1]);
  return y > 5 * COLUMN_PIXELS && Math.abs(motion[o + 2] - motion[o]) * COLUMN_PIXELS < y;
}

/** Sorts the pixels of a picture into items by layer: `items` from the farthest to the nearest. */
function makeItems(
  p: BlurPicture,
  width: number,
  height: number,
  lens: LensBlur | null,
  air: boolean,
  role: string,
): { items: Uint32Array; starts: Uint32Array; count: number } {
  const n = width * height;
  const { film, depth, motion } = p;
  const layer = pooledUint32(`blur:${role}layer`, n);
  const raw = pooledUint32(`blur:${role}raw`, n);
  let layers = 0;
  for (let i = 0; i < n; i++) {
    if (air && film[i * 4 + 3] === 0 && !(film[i * 4] + film[i * 4 + 1] + film[i * 4 + 2] > 0)) {
      layer[i] = 0;
      continue;
    }
    const l = layerOf(depth[i], lens) + 1;
    layer[i] = l;
    if (l > layers) layers = l;
  }
  const counts = new Uint32Array(layers + 2);
  const maxR = MAX_DISC * height;
  const radius = (i: number) => {
    const r = lens ? lens.scale * Math.abs(1 / depth[i] - 1 / lens.focus) : 0;
    return r < maxR ? r : maxR;
  };
  let m = 0;
  const put = (i: number, size: number) => {
    raw[m++] = i + size * ITEM_SIZE;
    counts[layers - layer[i]]++;
  };
  /** Whether a square of pixels from i on lies in one layer, all blurred by `least` at least. */
  const same = (i: number, size: number, least: number) => {
    const l = layer[i];
    for (let y = 0, a = i; y < size; y++, a += width)
      for (let x = 0; x < size; x++) if (layer[a + x] !== l) return false;
    // (the corners say it for the inside: a layer is thin)
    const last = size - 1;
    return radius(i + last) >= least && radius(i + last * width) >= least;
  };
  if (!lens) {
    // streaks: long ways up or down are handed out by columns
    for (let y = 0; y < height; y += COLUMN_PIXELS) {
      const rows = Math.min(COLUMN_PIXELS, height - y);
      for (let x = 0; x < width; x++) {
        const i = y * width + x;
        let whole = rows === COLUMN_PIXELS && !!motion && layer[i] > 0;
        if (whole)
          for (let k = 0, a = i; k < rows; k++, a += width)
            if (layer[a] !== layer[i] || !upright(motion!, a * 4)) {
              whole = false;
              break;
            }
        if (whole) put(i, COLUMN);
        else for (let k = 0, a = i; k < rows; k++, a += width) if (layer[a]) put(a, ONE);
      }
    }
  } else
    for (let y = 0; y < height; y += 4)
      for (let x = 0; x < width; x += 4) {
        const i = y * width + x;
        if (x + 4 <= width && y + 4 <= height) {
          if (layer[i] && radius(i) >= QUAD_RADIUS && same(i, 4, QUAD_RADIUS)) {
            put(i, FOUR);
            continue;
          }
        }
        for (let v = y; v < Math.min(height, y + 4); v += 2)
          for (let u = x; u < Math.min(width, x + 4); u += 2) {
            const j = v * width + u;
            const fits = u + 2 <= width && v + 2 <= height;
            if (fits && layer[j] && radius(j) >= PAIR_RADIUS && same(j, 2, PAIR_RADIUS)) {
              put(j, TWO);
              continue;
            }
            for (let b = v; b < Math.min(height, v + 2); b++)
              for (let a = u; a < Math.min(width, u + 2); a++)
                if (layer[b * width + a]) put(b * width + a, ONE);
          }
      }
  // farthest first
  const starts = new Uint32Array(layers + 2);
  for (let l = 0, sum = 0; l <= layers; l++) {
    starts[l] = sum;
    sum += counts[l];
    starts[l + 1] = sum;
  }
  const at = starts.slice();
  const items = pooledUint32(`blur:${role}items`, n);
  for (let k = 0; k < m; k++) {
    const i = raw[k] % ITEM_SIZE;
    items[at[layers - layer[i]]++] = raw[k];
  }
  return { items, starts, count: layers };
}

// ---------------------------------------------------------------------------------- layers

/** Lays what `change` holds over the picture `out` (premultiplied, with its cover) and clears it. */
function layDown(c: Canvas, out: Float32Array, solid: boolean): void {
  const { w, h, pad, stride, change, from, to } = c;
  for (let y = 0; y < h + 2 * pad; y++) {
    const x0 = from[y];
    const x1 = to[y];
    if (x1 < x0) continue;
    from[y] = stride;
    to[y] = -1;
    const start = (y * stride + x0) * 4;
    const end = (y * stride + x1 + 1) * 4;
    const row = y - pad;
    if (row >= 0 && row < h) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      let o = (row * w + x0 - pad) * 4;
      const first = row * w * 4;
      const last = first + w * 4;
      for (let k = start; k < end; k += 4, o += 4) {
        r += change[k];
        g += change[k + 1];
        b += change[k + 2];
        a += change[k + 3];
        if (o < first || o >= last || !(a > 1e-6 || (!solid && r + g + b > 1e-9))) continue;
        // more than a whole pixel of a layer is its mean; less covers so much of what is behind
        const s = a > 1 ? 1 / a : 1;
        const t = a > 1 ? 0 : 1 - a;
        out[o] = out[o] * t + (r > 0 ? r * s : 0);
        out[o + 1] = out[o + 1] * t + (g > 0 ? g * s : 0);
        out[o + 2] = out[o + 2] * t + (b > 0 ? b * s : 0);
        out[o + 3] = out[o + 3] * t + (a > 1 ? 1 : a);
      }
    }
    change.fill(0, start, end);
  }
}

/** The pixels of a layer that miss light (`missing`) and the part of the picture they lie in. */
function holesOf(
  items: Uint32Array,
  start: number,
  end: number,
  w: number,
  missing: Float32Array,
): { pixels: number[]; part: [number, number, number, number] } | null {
  const pixels: number[] = [];
  const part: [number, number, number, number] = [w, Infinity, -1, -1];
  for (let n = start; n < end; n++) {
    const size = (items[n] / ITEM_SIZE) | 0;
    const first = items[n] - size * ITEM_SIZE;
    const across = size === TWO ? 2 : size === FOUR ? 4 : 1;
    const down = size === COLUMN ? COLUMN_PIXELS : across;
    for (let v = 0; v < down; v++)
      for (let u = 0; u < across; u++) {
        const p = first + v * w + u;
        if (!(missing[p] > LOST)) continue;
        pixels.push(p);
        const x = p % w;
        const y = (p - x) / w;
        if (x < part[0]) part[0] = x;
        if (y < part[1]) part[1] = y;
        if (x > part[2]) part[2] = x;
        if (y > part[3]) part[3] = y;
      }
  }
  return pixels.length ? { pixels, part } : null;
}

/** The colour (rgba into `to`) that fills the pixel at (x, y) of the picture. */
type Filling = (x: number, y: number, to: Float32Array) => void;

/**
 * What the holes of `out` inside a part of the picture are filled with: the colours around them, as means
 * over squares of 2, 4, 8 … pixels, the smallest that knows something.
 */
function fillingOf(out: Float32Array, w: number, h: number, part: [number, number, number, number]): Filling {
  // some room around the holes, for the colours that fill them
  const room = 24 + Math.min(80, (Math.max(part[2] - part[0], part[3] - part[1]) / 2) | 0);
  const x0 = Math.max(0, part[0] - room) & ~1;
  const y0 = Math.max(0, part[1] - room) & ~1;
  const pw = Math.min(w, part[2] + room + 1) - x0;
  const ph = Math.min(h, part[3] + room + 1) - y0;
  const levels: { w: number; h: number; o: number }[] = [];
  let size = 0;
  for (let a = (pw + 1) >> 1, b = (ph + 1) >> 1; ; a = (a + 1) >> 1, b = (b + 1) >> 1) {
    levels.push({ w: a, h: b, o: size });
    size += a * b * 4;
    if (a <= 1 && b <= 1) break;
  }
  const P = size <= PYRAMID.length ? PYRAMID : (PYRAMID = new Float32Array(size));
  // down: sums, of which a full square counts as one
  const down = (
    src: Float32Array,
    so: number,
    sw: number,
    sh: number,
    sx: number,
    row: number,
    d: number,
  ) => {
    const l = levels[d];
    for (let y = 0, o = l.o; y < l.h; y++) {
      const top = so + (2 * y * row + sx) * 4;
      // (an odd last row or column stands for two)
      const low = 2 * y + 1 < sh ? row * 4 : 0;
      for (let x = 0; x < l.w; x++, o += 4) {
        const k = top + x * 8;
        const e = 2 * x + 1 < sw ? 4 : 0;
        const a = src[k + 3] + src[k + e + 3] + src[k + low + 3] + src[k + low + e + 3];
        if (a === 0) {
          P[o] = P[o + 1] = P[o + 2] = P[o + 3] = 0;
          continue;
        }
        const s = a > 1 ? 1 / a : 1;
        P[o] = (src[k] + src[k + e] + src[k + low] + src[k + low + e]) * s;
        P[o + 1] = (src[k + 1] + src[k + e + 1] + src[k + low + 1] + src[k + low + e + 1]) * s;
        P[o + 2] = (src[k + 2] + src[k + e + 2] + src[k + low + 2] + src[k + low + e + 2]) * s;
        P[o + 3] = a * s;
      }
    }
  };
  down(out, y0 * w * 4, pw, ph, x0, w, 0);
  for (let d = 1; d < levels.length; d++)
    down(P, levels[d - 1].o, levels[d - 1].w, levels[d - 1].h, 0, levels[d - 1].w, d);
  /** Completes the colour at `o`, which is (x, y) in twice the size of level `d`, from that level. */
  const complete = (dst: Float32Array, o: number, x: number, y: number, d: number) => {
    const a = dst[o + 3];
    if (a > FULL) return;
    if (a > KNOWN) {
      const s = 1 / a;
      dst[o] *= s;
      dst[o + 1] *= s;
      dst[o + 2] *= s;
      dst[o + 3] = 1;
      return;
    }
    const l = levels[d];
    const fx = (x - 0.5) / 2;
    const fy = (y - 0.5) / 2;
    const u0 = Math.max(0, Math.floor(fx));
    const v0 = Math.max(0, Math.floor(fy));
    const u1 = Math.min(l.w - 1, u0 + 1);
    const v1 = Math.min(l.h - 1, v0 + 1);
    const tu = Math.min(1, Math.max(0, fx - u0));
    const tv = Math.min(1, Math.max(0, fy - v0));
    const k00 = l.o + (v0 * l.w + u0) * 4;
    const k10 = l.o + (v0 * l.w + u1) * 4;
    const k01 = l.o + (v1 * l.w + u0) * 4;
    const k11 = l.o + (v1 * l.w + u1) * 4;
    const w00 = (1 - tu) * (1 - tv);
    const w10 = tu * (1 - tv);
    const w01 = (1 - tu) * tv;
    const w11 = tu * tv;
    const c = w00 * P[k00 + 3] + w10 * P[k10 + 3] + w01 * P[k01 + 3] + w11 * P[k11 + 3];
    if (!(c > 1e-6)) return;
    for (let q = 0; q < 3; q++)
      dst[o + q] = (w00 * P[k00 + q] + w10 * P[k10 + q] + w01 * P[k01 + q] + w11 * P[k11 + q]) / c;
    dst[o + 3] = 1;
  };
  for (let d = levels.length - 2; d >= 0; d--) {
    const l = levels[d];
    for (let y = 0, o = l.o; y < l.h; y++) for (let x = 0; x < l.w; x++, o += 4) complete(P, o, x, y, d + 1);
  }
  return (x, y, to) => {
    // (a pixel that is known in part is filled with its own colour)
    const o = (y * w + x) * 4;
    for (let q = 0; q < 4; q++) to[q] = out[o + q];
    complete(to, 0, x - x0, y - y0, 0);
  };
}
let PYRAMID = new Float32Array(0);

/**
 * Blurs `base` (opaque: a film of a render, its fourth value is 1) as the lens and the shutter do, with
 * what floats in the air before it (`air`, premultiplied: smoke, sparks, rain), into `base.film`.
 */
export function blurFilm(
  base: BlurPicture,
  air: BlurPicture | null,
  width: number,
  height: number,
  lens: LensBlur | null,
): void {
  const n = width * height;
  const pad = Math.ceil(MAX_DISC * height) + 4;
  const stride = width + 2 * pad;
  const lines = height + 2 * pad;
  const canvas: Canvas = {
    w: width,
    h: height,
    pad,
    stride,
    change: pooledFloat64('blur:change', stride * lines * 4),
    from: new Int32Array(lines).fill(stride),
    to: new Int32Array(lines).fill(-1),
    reachX: 0,
    reachY: 0,
  };
  const out = pooledFloat32('blur:out', n * 4);
  const solid = makeItems(base, width, height, lens, false, '');
  const loose = air ? makeItems(air, width, height, lens, true, 'air ') : null;
  const missing = missingOf(base, solid.items, solid.starts[solid.count + 1], canvas, lens);
  // layers are numbered from the farthest: `count - l` is the layer's number from the camera's side
  const top = Math.max(solid.count, loose?.count ?? 0);
  let filling: Filling | null = null;
  let fillUntil = 0;
  for (let l = top; l >= 0; l--) {
    const k = solid.count - l;
    if (k >= 0 && solid.starts[k + 1] > solid.starts[k]) {
      const blurred = scatter(base, solid.items, solid.starts[k], solid.starts[k + 1], canvas, lens, out);
      if (blurred) {
        // what fills the holes this layer leaves is seen behind it: taken from what is farther away
        const holes = holesOf(solid.items, solid.starts[k], solid.starts[k + 1], width, missing);
        let fill: Float32Array | null = null;
        if (holes) {
          if (!filling || k >= fillUntil) {
            fillUntil = Math.min(k + FILL_LAYERS, solid.count + 1);
            const all = holesOf(solid.items, solid.starts[k], solid.starts[fillUntil], width, missing);
            filling = fillingOf(out, width, height, (all ?? holes).part);
          }
          const one = new Float32Array(4);
          fill = new Float32Array(holes.pixels.length * 4);
          for (let n = 0; n < holes.pixels.length; n++) {
            const x = holes.pixels[n] % width;
            filling(x, (holes.pixels[n] - x) / width, one);
            fill.set(one, n * 4);
          }
        }
        layDown(canvas, out, true);
        if (holes && fill)
          for (let n = 0; n < holes.pixels.length; n++) {
            const share = missing[holes.pixels[n]];
            for (let q = 0; q < 4; q++) out[holes.pixels[n] * 4 + q] += fill[n * 4 + q] * share;
          }
      }
    }
    if (!loose || !air) continue;
    const j = loose.count - l;
    if (j >= 0 && loose.starts[j + 1] > loose.starts[j]) {
      scatter(air, loose.items, loose.starts[j], loose.starts[j + 1], canvas, lens, null);
      layDown(canvas, out, false);
    }
  }
  // what is still not covered (the rim of a blurred picture) shows the mean of what is there
  const film = base.film;
  for (let p = 0; p < n * 4; p += 4) {
    const a = out[p + 3];
    if (a > 0) {
      const s = 1 / a;
      film[p] = out[p] * s;
      film[p + 1] = out[p + 1] * s;
      film[p + 2] = out[p + 2] * s;
    }
  }
}

/**
 * How much of what lies farther away each pixel shows because its own light went elsewhere (0…1). A pixel
 * misses light for one of two reasons: what it shows moved away or is spread over its surroundings, which
 * uncovers what is behind; or it is part of something blurred that goes on behind a nearer thing, and then
 * its own light stands for the hidden part. The pixels in reach of its blur tell which: whether they are
 * farther away or nearer. At the rim the light came from outside the picture.
 */
function missingOf(p: BlurPicture, items: Uint32Array, count: number, c: Canvas, lens: LensBlur | null) {
  const { w, h, pad, stride } = c;
  const cover = pooledFloat64('blur:cover', stride * (h + 2 * pad));
  const missing = pooledFloat32('blur:missing', w * h);
  if (!scatter(p, items, 0, count, c, lens, null, cover)) return missing;
  for (let y = 0; y < h; y++) {
    const rimY = c.reachY > 0 ? Math.min(1, (Math.min(y, h - 1 - y) + 0.5) / c.reachY - 0.5) : 1;
    let a = 0;
    let k = (y + pad) * stride;
    for (let x = -pad; x < 0; x++) a += cover[k++];
    for (let x = 0, o = y * w; x < w; x++, o++) {
      a += cover[k++];
      if (!(a < 1 - LOST) || !(rimY > 0)) continue;
      const share = uncovered(p, o, x, y, w, h, lens);
      if (!(share > 0)) continue;
      const rimX = c.reachX > 0 ? Math.min(1, (Math.min(x, w - 1 - x) + 0.5) / c.reachX - 0.5) : 1;
      const lost = 1 - (a > 0 ? a : 0);
      // (a few hundredths are the rounding of the discs)
      const sure = Math.min(1, (lost - LOST) / SURE);
      if (rimX > 0) missing[o] = lost * sure * share * rimX * rimY;
    }
  }
  return missing;
}

/** Of the pixels in reach of the blur of the pixel at (x, y) that are not as far away: the farther share. */
function uncovered(
  p: BlurPicture,
  i: number,
  x: number,
  y: number,
  w: number,
  h: number,
  lens: LensBlur | null,
): number {
  const { depth, motion } = p;
  const d = depth[i];
  let nearer = 0;
  let farther = 0;
  const look = (dx: number, dy: number) => {
    const u = Math.round(x + dx);
    const v = Math.round(y + dy);
    if (u < 0 || v < 0 || u >= w || v >= h) return;
    const e = depth[v * w + u];
    if (e < d * 0.96) nearer++;
    else if (e * 0.96 > d) farther++;
  };
  if (motion) {
    const o = i * 4;
    for (let k = 1; k <= 4; k++) {
      look((motion[o] * k) / 4, (motion[o + 1] * k) / 4);
      look((motion[o + 2] * k) / 4, (motion[o + 3] * k) / 4);
    }
  }
  if (lens) {
    const r = Math.min(MAX_DISC * h, lens.scale * Math.abs(1 / d - 1 / lens.focus));
    if (r >= SHARP_RADIUS)
      for (let k = 0; k < 12; k++) {
        const s = (k & 1 ? 0.5 : 1) * Math.max(1, r);
        look(RING[k * 2] * s, RING[k * 2 + 1] * s);
      }
  }
  return farther > 0 ? farther / (farther + nearer) : 0;
}

/** Twelve directions (x, y). */
const RING = Array.from({ length: 24 }, (_, k) =>
  k & 1 ? Math.sin(((k - 1) * Math.PI) / 12) : Math.cos((k * Math.PI) / 12),
);

/**
 * Hands out the light of the items from…to into the canvas. Sharp pixels go straight into `sharp` (when
 * given). Returns whether anything went into the canvas. With `cover` only the share each pixel gets is
 * written, there, for all.
 */
function scatter(
  p: BlurPicture,
  items: Uint32Array,
  start: number,
  end: number,
  c: Canvas,
  lens: LensBlur | null,
  sharp: Float32Array | null,
  cover: Float64Array | null = null,
): boolean {
  const { film, depth, motion } = p;
  const { w: width, h: height, pad, stride, change, from, to } = c;
  const maxR = MAX_DISC * height;
  const maxWay = MAX_STREAK * width;
  const right = width + pad;
  const bottom = height + pad;
  let any = false;
  if (cover) c.reachX = c.reachY = 0;
  /** A disc of radius index `disc` around pixel (x, y) (or the corner before it) with the light r, g, b, a. */
  const stamp = (d: Disc, x: number, y: number, r: number, g: number, b: number, a: number) => {
    if (x < 0 || y < 0 || x > width || y > height) return;
    const { dy, dx, w } = d;
    let row = -1e9;
    for (let k = 0; k < w.length; k++) {
      const v = y + pad + dy[k];
      const u = x + pad + dx[k];
      const f = w[k];
      if (cover) {
        cover[v * stride + u] += a * f;
        continue;
      }
      const o = (v * stride + u) * 4;
      change[o] += r * f;
      change[o + 1] += g * f;
      change[o + 2] += b * f;
      change[o + 3] += a * f;
      if (v !== row) {
        row = v;
        if (u < from[v]) from[v] = u;
        // (a disc's rows are symmetrical but for the corner: its last change is as far right)
        const e = x + pad - dx[k] + 1;
        if (e > to[v]) to[v] = e < stride ? e : stride - 1;
      }
    }
  };
  /** Light spread evenly over x0…x1 of row v (pixel columns, their middles at whole numbers). */
  const run = (v: number, x0: number, x1: number, r: number, g: number, b: number, a: number) => {
    v += pad;
    if (v < 0 || v >= bottom + pad) return;
    // from edge to edge of the pixels at its ends
    let e0 = x0 + 0.5 + pad;
    let e1 = x1 + 1.5 + pad;
    const s = 1 / (e1 - e0);
    if (e1 <= 0 || e0 >= right) return;
    if (e0 < 0) e0 = 0;
    if (e1 > stride - 2) e1 = stride - 2;
    const i0 = Math.floor(e0);
    const f0 = e0 - i0;
    const i1 = Math.floor(e1);
    const f1 = e1 - i1;
    let o0 = v * stride + i0;
    let o1 = v * stride + i1;
    const p0 = (1 - f0) * s;
    const q0 = f0 * s;
    const p1 = (1 - f1) * s;
    const q1 = f1 * s;
    if (cover) {
      cover[o0] += a * p0;
      cover[o0 + 1] += a * q0;
      cover[o1] -= a * p1;
      cover[o1 + 1] -= a * q1;
      return;
    }
    o0 *= 4;
    o1 *= 4;
    change[o0] += r * p0;
    change[o0 + 1] += g * p0;
    change[o0 + 2] += b * p0;
    change[o0 + 3] += a * p0;
    change[o0 + 4] += r * q0;
    change[o0 + 5] += g * q0;
    change[o0 + 6] += b * q0;
    change[o0 + 7] += a * q0;
    change[o1] -= r * p1;
    change[o1 + 1] -= g * p1;
    change[o1 + 2] -= b * p1;
    change[o1 + 3] -= a * p1;
    change[o1 + 4] -= r * q1;
    change[o1 + 5] -= g * q1;
    change[o1 + 6] -= b * q1;
    change[o1 + 7] -= a * q1;
    if (i0 < from[v]) from[v] = i0;
    if (i1 + 1 > to[v]) to[v] = i1 + 1;
  };
  for (let n = start; n < end; n++) {
    const item = items[n];
    const size = (item / ITEM_SIZE) | 0;
    const i = item - size * ITEM_SIZE;
    const x = i % width;
    const y = (i - x) / width;
    let radius = 0;
    if (lens) {
      radius = lens.scale * Math.abs(1 / depth[i] - 1 / lens.focus);
      if (radius > maxR) radius = maxR;
    }
    let ax = 0;
    let ay = 0;
    let bx = 0;
    let by = 0;
    let way = 0;
    if (motion) {
      ax = motion[i * 4];
      ay = motion[i * 4 + 1];
      bx = motion[i * 4 + 2];
      by = motion[i * 4 + 3];
      way = Math.sqrt(ax * ax + ay * ay) + Math.sqrt(bx * bx + by * by);
      if (way > maxWay) {
        const s = maxWay / way;
        ax *= s;
        ay *= s;
        bx *= s;
        by *= s;
        way = maxWay;
      }
    }
    let r: number;
    let g: number;
    let b: number;
    let a: number;
    let o = i * 4;
    if (size === ONE) {
      r = film[o];
      g = film[o + 1];
      b = film[o + 2];
      a = film[o + 3];
      if (radius < SHARP_RADIUS && way < SHARP_WAY) {
        if (cover) {
          cover[(y + pad) * stride + x + pad] += a;
          cover[(y + pad) * stride + x + pad + 1] -= a;
          continue;
        }
        if (sharp) {
          sharp[o] = r;
          sharp[o + 1] = g;
          sharp[o + 2] = b;
          sharp[o + 3] = 1;
          continue;
        }
        radius = 0;
        way = 0;
      }
    } else {
      r = g = b = a = 0;
      const across = size === TWO ? 2 : size === FOUR ? 4 : 1;
      const down = size === COLUMN ? COLUMN_PIXELS : across;
      for (let v = 0; v < down; v++, o += (width - across) * 4)
        for (let u = 0; u < across; u++, o += 4) {
          r += film[o];
          g += film[o + 1];
          b += film[o + 2];
          a += film[o + 3];
        }
    }
    any = true;
    if (cover) {
      const w = radius + Math.max(Math.abs(ax), Math.abs(bx));
      const h = radius + Math.max(Math.abs(ay), Math.abs(by));
      if (w > c.reachX) c.reachX = w;
      if (h > c.reachY) c.reachY = h;
    }
    const cy = size === COLUMN ? y + (COLUMN_PIXELS - 1) / 2 : y;
    // the way as a parabola through its three places: p(s) = q s² + v s, s from −1 to 1
    const vx = (bx - ax) / 2;
    const vy = (by - ay) / 2;
    const qx = (bx + ax) / 2;
    const qy = (by + ay) / 2;
    if (radius >= 1.5 || (radius >= SHARP_RADIUS && way < 1.5)) {
      const corner = size === TWO || size === FOUR ? 1 : 0;
      const shift = size === FOUR ? 2 : size === TWO ? 1 : 0;
      const d = discOf(radiusIndex(radius), corner);
      const steps = way < 1 ? 1 : Math.ceil(way / Math.max(1, 0.5 * radius)) + 1;
      const f = 1 / steps;
      r *= f;
      g *= f;
      b *= f;
      a *= f;
      for (let k = 0; k < steps; k++) {
        const s = steps > 1 ? ((k + 0.5) * 2) / steps - 1 : 0;
        const px = steps > 1 ? Math.round(qx * s * s + vx * s) : 0;
        const py = steps > 1 ? Math.round(qy * s * s + vy * s) : 0;
        stamp(d, x + shift + px, y + shift + py, r, g, b, a);
      }
      continue;
    }
    // a streak: pieces of the way no higher than a row, each shared by the two rows it lies between
    const high = Math.abs(ay) + Math.abs(by);
    const bend = Math.abs(qx) + Math.abs(qy);
    const steps = Math.max(bend > 0.75 ? 4 : 1, Math.ceil(high));
    const f = 1 / steps;
    r *= f;
    g *= f;
    b *= f;
    a *= f;
    let sx = way > 0 ? qx - vx : 0;
    let sy = way > 0 ? qy - vy : 0;
    for (let k = 1; k <= steps; k++) {
      const s = (2 * k) / steps - 1;
      const ex = way > 0 ? qx * s * s + vx * s : 0;
      const ey = way > 0 ? qy * s * s + vy * s : 0;
      const x0 = x + (sx < ex ? sx : ex);
      const x1 = x + (sx < ex ? ex : sx);
      const at = cy + (sy + ey) / 2;
      const v = Math.floor(at);
      const t = at - v;
      if (t < 0.999) run(v, x0 - 0.5, x1 - 0.5, r * (1 - t), g * (1 - t), b * (1 - t), a * (1 - t));
      if (t > 0.001) run(v + 1, x0 - 0.5, x1 - 0.5, r * t, g * t, b * t, a * t);
      sx = ex;
      sy = ey;
    }
  }
  return any;
}
