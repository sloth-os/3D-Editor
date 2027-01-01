import type { RenderedImage } from '../render';

/*
 * The light of a shot's picture as it is kept and passed on: what the renderer drew before any finish, in
 * numbers of 16 bits, with what a correction can be tied to: how far everything is, and what every pixel
 * shows by shares. A film's pictures are finished from this, whether they were drawn a moment ago or a
 * month, so both ways give the same bytes.
 *
 * Light is stored by its logarithm in steps of 1/512 of a stop (0.14 %), straight towards black, without a
 * limit that light reaches. A picture of 8 bits has steps of about 1/40 of a stop in the middle, so a grade
 * can pull the light by many stops before its steps could show (docs/film-export.md "Pictures that are
 * kept" has the numbers). Coding what was decoded gives the same codes.
 */

/** Steps of light per stop. */
const LIGHT_STEPS = 512;
/** Light below 1/LIGHT_TOE of a white surface is stored in even steps. */
const LIGHT_TOE = 4096;
/** Steps of distance per doubling, and the distance (1/DEPTH_TOE metres) below which they are even. */
const DEPTH_STEPS = 256;
const DEPTH_TOE = 64;
/** Things a pixel can tell apart: those that cover it most. */
export const MATTE_RANKS = 4;

/** For every pixel the things that cover it most, by number (0: nothing), and by how many samples each. */
export interface Ranks {
  thing: Uint16Array | Uint32Array;
  count: Uint8Array;
}

export interface KeptLight {
  width: number;
  height: number;
  /** Codes of red, green and blue, `width × height × 3`. */
  rgb: Uint16Array;
  /** Cover (0…65535); null where the whole picture is covered. */
  alpha: Uint16Array | null;
  /** Codes of the distance from the camera's plane (`keptDepths`), 0: nothing is there. */
  depth: Uint16Array | null;
  things: KeptThings | null;
}

export interface KeptThings extends Ranks {
  /** Names of the objects by number; the first is ''. */
  names: string[];
  /** Samples of a pixel. */
  samples: number;
}

const bitsOf = new Uint32Array(1);
const floatOf = new Float32Array(bitsOf.buffer);

/** Logarithm of 1 … 2 by the first 12 bits of the fraction, in steps of light. */
let fraction: Uint16Array | null = null;
/** Light by its code. */
let lights: Float32Array | null = null;
/** Light without limits would spread over the whole picture as soon as it glows. */
const LIGHT_LIMIT = 1e9;

function fractions(): Uint16Array {
  return (fraction ??= Uint16Array.from({ length: 4096 }, (_, m) =>
    Math.round(LIGHT_STEPS * Math.log2(1 + (m + 0.5) / 4096)),
  ));
}

function lightTable(): Float32Array {
  return (lights ??= Float32Array.from({ length: 65536 }, (_, c) =>
    Math.min(LIGHT_LIMIT, (Math.pow(2, c / LIGHT_STEPS) - 1) / LIGHT_TOE),
  ));
}

/** The codes of a premultiplied film of four values a pixel. */
export function codeLight(
  film: Float32Array,
  width: number,
  height: number,
): Pick<KeptLight, 'rgb' | 'alpha'> {
  const T = fractions();
  const n = width * height;
  const rgb = new Uint16Array(n * 3);
  let whole = true;
  for (let i = 0, p = 0, q = 0; i < n; i++, p += 4, q += 3) {
    for (let c = 0; c < 3; c++) {
      const x = film[p + c];
      if (!(x > 0)) continue;
      floatOf[0] = 1 + (x < LIGHT_LIMIT ? x : LIGHT_LIMIT) * LIGHT_TOE;
      const b = bitsOf[0];
      // (below the first half step the middle of the table's first part would round up)
      rgb[q + c] = b < 0x3f800000 + 2048 ? 0 : ((b >>> 23) - 127) * LIGHT_STEPS + T[(b >>> 11) & 4095];
    }
    if (film[p + 3] < 1) whole = false;
  }
  if (whole) return { rgb, alpha: null };
  const alpha = new Uint16Array(n);
  for (let i = 0; i < n; i++) alpha[i] = Math.round(Math.min(1, Math.max(0, film[i * 4 + 3])) * 65535);
  return { rgb, alpha };
}

/** The film of kept light, into `out` (four values a pixel, premultiplied). */
export function filmOfLight(light: KeptLight, out: Float32Array): Float32Array {
  const T = lightTable();
  const { rgb, alpha } = light;
  for (let i = 0, p = 0, q = 0, n = light.width * light.height; i < n; i++, p += 4, q += 3) {
    out[p] = T[rgb[q]];
    out[p + 1] = T[rgb[q + 1]];
    out[p + 2] = T[rgb[q + 2]];
    out[p + 3] = alpha ? alpha[i] / 65535 : 1;
  }
  return out;
}

/** The code of a distance in metres: 0 where nothing is. */
export const depthCode = (z: number): number =>
  z > 0 && z < 1e10 ? Math.min(65535, 1 + Math.round(DEPTH_STEPS * Math.log2(1 + z * DEPTH_TOE))) : 0;

/** The distance of a code; Infinity for 0. */
export const codedDepth = (c: number): number =>
  c ? (Math.pow(2, (c - 1) / DEPTH_STEPS) - 1) / DEPTH_TOE : Infinity;

/**
 * Counts the samples of every pixel (`side` × `side`, rows of `width × side`) by what they show;
 * `of` puts the samples' numbers together to those of the things asked for.
 */
export function rankSamples(
  samples: { side: number; object: Uint32Array },
  width: number,
  height: number,
  of: ArrayLike<number>,
  things: number,
): Ranks {
  const { side, object } = samples;
  const n = width * height * MATTE_RANKS;
  const thing = things > 0xffff ? new Uint32Array(n) : new Uint16Array(n);
  const count = new Uint8Array(n);
  const row = width * side;
  const all = side * side;
  const seen = new Uint32Array(all);
  const times = new Uint8Array(all);
  for (let y = 0, p = 0; y < height; y++)
    for (let x = 0; x < width; x++, p += MATTE_RANKS) {
      const first = y * side * row + x * side;
      let found = 0;
      for (let sy = 0; sy < side; sy++)
        for (let s = first + sy * row, end = s + side; s < end; s++) {
          const v = of[object[s]];
          let k = 0;
          while (k < found && seen[k] !== v) k++;
          if (k === found) {
            seen[found++] = v;
            times[k] = 1;
          } else times[k]++;
        }
      if (found === 1) {
        if (seen[0]) {
          thing[p] = seen[0];
          count[p] = all;
        }
        continue;
      }
      for (let r = 0; r < MATTE_RANKS; r++) {
        let best = -1;
        for (let k = 0; k < found; k++)
          if (seen[k] && times[k] && (best < 0 || times[k] > times[best])) best = k;
        if (best < 0) break;
        thing[p + r] = seen[best];
        count[p + r] = times[best];
        times[best] = 0;
      }
    }
  return { thing, count };
}

/**
 * The light of a picture drawn with `linear`, and its distances and things where the passes `depth` and
 * `samples` were asked for. `nameOf` tells an object's name by its id. Nothing of the renderer's own
 * buffers is held.
 */
export function keepLight(image: RenderedImage, nameOf: (id: string) => string): KeptLight {
  const { width, height, film, aovs } = image;
  const coded = codeLight(film!, width, height);
  const n = width * height;
  let depth: Uint16Array | null = null;
  if (aovs?.depth) {
    depth = new Uint16Array(n);
    for (let i = 0; i < n; i++) depth[i] = depthCode(aovs.depth[i]);
  }
  let things: KeptThings | null = null;
  if (aovs?.samples) {
    const { samples, objectTable = [''] } = aovs;
    // only what shows, in the order of the names, so that the same picture is the same file
    const seen = new Uint8Array(objectTable.length);
    for (let i = 0; i < samples.object.length; i++) seen[samples.object[i]] = 1;
    const names = objectTable.map((id, i) => (i && seen[i] ? nameOf(id) : ''));
    const shown = ['', ...[...new Set(names.filter((x) => x))].sort()];
    const number = new Map(shown.map((name, i) => [name, i]));
    const of = Uint32Array.from(names, (name) => number.get(name)!);
    things = {
      names: shown,
      samples: samples.side * samples.side,
      ...rankSamples(samples, width, height, of, shown.length),
    };
  }
  return { width, height, ...coded, depth, things };
}

// ---------------------------------------------------------------------------- as bytes

/** What of kept light is not a plane of bytes. */
export interface LightHead {
  width: number;
  height: number;
  alpha: boolean;
  depth: boolean;
  things: Pick<KeptThings, 'names' | 'samples'> | null;
}

const planesOf = (h: LightHead): number =>
  6 + (h.alpha ? 2 : 0) + (h.depth ? 2 : 0) + (h.things ? 3 * MATTE_RANKS : 0);

/** Bytes of the planes of kept light before they are packed. */
export const lightBytes = (h: LightHead): number => planesOf(h) * h.width * h.height;

/** What the median predictor of lossless JPEG expects beside `left`, under `above`, after `corner`. */
function guess(left: number, above: number, corner: number): number {
  const low = left < above ? left : above;
  const high = left < above ? above : left;
  return corner >= high ? low : corner <= low ? high : left + above - corner;
}

/** One of several numbers of 16 bits a pixel; `less` (−1: none) is taken off: red and blue follow green. */
interface Plane {
  v: Uint16Array;
  at: number;
  step: number;
  less: number;
}

/**
 * Two planes of bytes, the low ones and the high ones, of what numbers differ by from what their
 * neighbours let expect: what is even becomes runs of small numbers. All of it counts round 2^16.
 */
function toPlane({ v, at, step, less }: Plane, w: number, h: number, out: Uint8Array, to: number): void {
  const n = w * h;
  const row = new Int32Array(w);
  for (let y = 0, i = at, o = to; y < h; y++) {
    let left = row[0];
    let corner = left;
    const dy = less < 0 ? 0 : less - at;
    for (let x = 0; x < w; x++, i += step, o++) {
      const value = ((less < 0 ? v[i] : v[i] - v[i + dy]) << 16) >> 16;
      const above = y ? row[x] : left;
      const d = ((value - guess(left, above, y ? corner : left)) << 16) >> 16;
      const z = (d << 1) ^ (d >> 31);
      out[o] = z;
      out[o + n] = z >> 8;
      corner = above;
      row[x] = left = value;
    }
  }
}

function fromPlane({ v, at, step, less }: Plane, w: number, h: number, from: Uint8Array, o0: number): void {
  const n = w * h;
  const row = new Int32Array(w);
  for (let y = 0, i = at, o = o0; y < h; y++) {
    let left = row[0];
    let corner = left;
    const dy = less < 0 ? 0 : less - at;
    for (let x = 0; x < w; x++, i += step, o++) {
      const z = from[o] | (from[o + n] << 8);
      const above = y ? row[x] : left;
      const value = ((guess(left, above, y ? corner : left) + ((z >>> 1) ^ -(z & 1))) << 16) >> 16;
      v[i] = less < 0 ? value : value + v[i + dy];
      corner = above;
      row[x] = left = value;
    }
  }
}

/** The numbers of 16 bits of kept light, in the order they are written: green first. */
function planes(l: Pick<KeptLight, 'rgb' | 'alpha' | 'depth'>): Plane[] {
  const colour = (at: number, less: number): Plane => ({ v: l.rgb, at, step: 3, less });
  const single = (v: Uint16Array | null): Plane[] => (v ? [{ v, at: 0, step: 1, less: -1 }] : []);
  return [colour(1, -1), colour(0, 1), colour(2, 1), ...single(l.alpha), ...single(l.depth)];
}

/** Kept light as bytes that pack well, and what has to be known to read them. */
export function lightToBytes(l: KeptLight): { head: LightHead; body: Uint8Array } {
  const { width: w, height: h, things } = l;
  const n = w * h;
  const head: LightHead = {
    width: w,
    height: h,
    alpha: !!l.alpha,
    depth: !!l.depth,
    things: things && { names: things.names, samples: things.samples },
  };
  const body = new Uint8Array(lightBytes(head));
  let to = 0;
  for (const p of planes(l)) {
    toPlane(p, w, h, body, to);
    to += 2 * n;
  }
  if (things)
    for (let r = 0; r < MATTE_RANKS; r++, to += 3 * n)
      for (let i = 0, q = r; i < n; i++, q += MATTE_RANKS) {
        body[to + i] = things.thing[q];
        body[to + n + i] = things.thing[q] >> 8;
        body[to + 2 * n + i] = things.count[q];
      }
  return { head, body };
}

/** Reads what `lightToBytes` wrote; throws when it is of another size. */
export function lightFromBytes(head: LightHead, body: Uint8Array): KeptLight {
  const { width: w, height: h } = head;
  const n = w * h;
  if (!(n > 0) || body.length !== lightBytes(head)) throw new Error('light of another size');
  const l: KeptLight = {
    width: w,
    height: h,
    rgb: new Uint16Array(n * 3),
    alpha: head.alpha ? new Uint16Array(n) : null,
    depth: head.depth ? new Uint16Array(n) : null,
    things: head.things && {
      ...head.things,
      thing: new Uint16Array(n * MATTE_RANKS),
      count: new Uint8Array(n * MATTE_RANKS),
    },
  };
  let from = 0;
  for (const p of planes(l)) {
    fromPlane(p, w, h, body, from);
    from += 2 * n;
  }
  if (l.things)
    for (let r = 0; r < MATTE_RANKS; r++, from += 3 * n)
      for (let i = 0, q = r; i < n; i++, q += MATTE_RANKS) {
        l.things.thing[q] = body[from + i] | (body[from + n + i] << 8);
        l.things.count[q] = body[from + 2 * n + i];
      }
  return l;
}

/** Bytes light takes at most while it is kept: its numbers, and the same as planes of bytes. */
export const keptLightBytes = (width: number, height: number): number =>
  2 * width * height * (10 + 3 * MATTE_RANKS);
