/*
 * Radiance pictures (.hdr, .pic; "RGBE"): three mantissas and a shared exponent per pixel, which hold the
 * brightness of the sun beside that of the shade. The format is Greg Ward's (Radiance "File Formats",
 * color.c): a text header, a line with the size and the order of the pixels, and scanlines that are flat,
 * run-length coded per pixel (old) or per channel (new).
 *
 * Decoded pictures keep the four bytes of the file: as much memory as any other picture. Files come from
 * anyone: every read is checked against the end of the file, and what is allocated against its length.
 */

export const RADIANCE_MIME = 'image/vnd.radiance';

/** The pixels of a Radiance picture: red, green, blue and their exponent, top row first. */
export interface RadianceImage {
  width: number;
  height: number;
  data: Uint8ClampedArray;
  encoding: 'rgbe';
}

/** 2^(e − 136), what one step of a mantissa is worth with the exponent byte `e` (0: black). */
export const RGBE_STEP = new Float64Array(256).map((_, e) => (e ? 2 ** (e - 136) : 0));

/** A header longer than this belongs to no picture. */
const MAX_HEADER_BYTES = 65536;
/** Scanlines of these lengths may be coded per channel. */
const MIN_CODED = 8;
const MAX_CODED = 32767;

const TEXT = (b: Uint8Array, from: number, to: number) => String.fromCharCode(...b.subarray(from, to));

/** Whether a file begins like a Radiance picture. */
export function isRadiance(b: Uint8Array): boolean {
  if (b[0] !== 0x23 || b[1] !== 0x3f) return false; // #?
  return /^#\?(RADIANCE|RGBE)[\s]/.test(TEXT(b, 0, Math.min(b.length, 12)));
}

interface Layout {
  width: number;
  height: number;
  /** Scanlines, and pixels in each. */
  lines: number;
  length: number;
  /** The byte of the first pixel of scanline 0 in the upright picture, and the steps from there. */
  start: number;
  lineStep: number;
  pixelStep: number;
  /** Where the pixels begin in the file. */
  at: number;
}

/** Reads the header; throws an Error that says in words what is wrong with it. */
function readHeader(b: Uint8Array): Layout {
  if (!isRadiance(b)) throw new Error('it does not begin like a Radiance picture (#?RADIANCE)');
  let at = 0;
  const line = (): string => {
    const from = at;
    while (at < b.length && b[at] !== 0x0a) {
      if (++at > MAX_HEADER_BYTES) throw new Error('its header has no end');
    }
    if (at >= b.length) throw new Error('it ends in its header');
    const to = at++;
    return TEXT(b, from, Math.min(to, from + 512)).replace(/\r$/, '');
  };
  for (let s = line(); s.trim() !== ''; s = line()) {
    const format = /^FORMAT\s*=\s*(\S+)/.exec(s)?.[1];
    if (format === '32-bit_rle_xyze')
      throw new Error('its colours are XYZE: save it with RGB colours (32-bit_rle_rgbe)');
    if (format && format !== '32-bit_rle_rgbe') throw new Error(`its format '${format}' is unknown`);
  }
  const size = /^([+-])([XY])\s+(\d{1,9})\s+([+-])([XY])\s+(\d{1,9})\s*$/.exec(line());
  if (!size || size[2] === size[5]) throw new Error('it does not say how large the picture is');
  const [, s1, axis, n1, s2, , n2] = size;
  const lines = Number(n1);
  const length = Number(n2);
  if (!(lines > 0) || !(length > 0)) throw new Error('it has no pixels');
  const byRows = axis === 'Y';
  const width = byRows ? length : lines;
  const height = byRows ? lines : length;
  // Y counts from below: −Y runs down the picture; X runs to the right
  const xDown = (byRows ? s2 : s1) === '-';
  const yUp = (byRows ? s1 : s2) === '+';
  const dx = xDown ? -4 : 4;
  const dy = (yUp ? -4 : 4) * width;
  return {
    width,
    height,
    lines,
    length,
    start: (xDown ? (width - 1) * 4 : 0) + (yUp ? (height - 1) * width * 4 : 0),
    lineStep: byRows ? dy : dx,
    pixelStep: byRows ? dx : dy,
    at,
  };
}

/** The size of a Radiance picture, or null when its header cannot be read. */
export function radianceSize(b: Uint8Array): { width: number; height: number } | null {
  try {
    const { width, height } = readHeader(b);
    return { width, height };
  } catch {
    return null;
  }
}

/** Decodes a Radiance picture, upright; throws an Error that says in words why it cannot. */
export function decodeRadiance(b: Uint8Array, maxPixels = Infinity): RadianceImage {
  const h = readHeader(b);
  if (h.width * h.height > maxPixels)
    throw new Error(`it has ${h.width} × ${h.height} pixels: too many to be read`);
  // (a scanline takes 8 bytes at the very least: one pixel and how often it repeats)
  if (b.length - h.at < h.lines * Math.min(8, h.length * 4)) throw new Error('it is cut off');
  const data = new Uint8ClampedArray(h.width * h.height * 4);
  const scan = new Uint8Array(h.length * 4);
  let at = h.at;
  for (let y = 0; y < h.lines; y++) {
    at = readScanline(b, at, h.length, scan);
    let to = h.start + y * h.lineStep;
    for (let i = 0; i < scan.length; i += 4, to += h.pixelStep) {
      data[to] = scan[i]!;
      data[to + 1] = scan[i + 1]!;
      data[to + 2] = scan[i + 2]!;
      data[to + 3] = scan[i + 3]!;
    }
  }
  return { width: h.width, height: h.height, data, encoding: 'rgbe' };
}

/** Reads one scanline into `out` (four bytes per pixel) and returns where the next one begins. */
function readScanline(b: Uint8Array, at: number, length: number, out: Uint8Array): number {
  const coded =
    length >= MIN_CODED &&
    length <= MAX_CODED &&
    b[at] === 2 &&
    b[at + 1] === 2 &&
    ((b[at + 2]! << 8) | b[at + 3]!) === length;
  if (!coded) return readPixels(b, at, length, out);
  at += 4;
  for (let c = 0; c < 4; c++) {
    let i = 0;
    while (i < length) {
      if (at + 1 >= b.length) throw new Error('it is cut off');
      let n = b[at++]!;
      if (n > 128) {
        n -= 128;
        if (i + n > length) throw new Error('it is damaged: a run is longer than its line');
        const v = b[at++]!;
        for (; n > 0; n--) out[i++ * 4 + c] = v;
      } else {
        if (n === 0 || i + n > length) throw new Error('it is damaged: a run is longer than its line');
        if (at + n > b.length) throw new Error('it is cut off');
        for (; n > 0; n--) out[i++ * 4 + c] = b[at++]!;
      }
    }
  }
  return at;
}

/** A scanline of whole pixels, in which (1, 1, 1, n) repeats the one before n times (old run lengths). */
function readPixels(b: Uint8Array, at: number, length: number, out: Uint8Array): number {
  let i = 0;
  let shift = 0;
  while (i < length) {
    if (at + 4 > b.length) throw new Error('it is cut off');
    const r = b[at]!;
    const g = b[at + 1]!;
    const bl = b[at + 2]!;
    const e = b[at + 3]!;
    at += 4;
    if (r === 1 && g === 1 && bl === 1) {
      const n = shift < 24 ? e * 2 ** shift : Infinity;
      if (i === 0 || i + n > length) throw new Error('it is damaged: a run is longer than its line');
      for (let k = 0; k < n; k++, i++) out.copyWithin(i * 4, (i - 1) * 4, i * 4);
      shift += 8;
      continue;
    }
    shift = 0;
    out[i * 4] = r;
    out[i * 4 + 1] = g;
    out[i * 4 + 2] = bl;
    out[i * 4 + 3] = e;
    i++;
  }
  return at;
}

/** Packs a linear colour into four bytes at `o` (values below 0 and no numbers count as 0). */
export function packRGBE(r: number, g: number, b: number, out: Uint8Array | Uint8ClampedArray, o: number) {
  const [x, y, z] = [r > 0 ? r : 0, g > 0 ? g : 0, b > 0 ? b : 0];
  const top = Math.max(x, y, z);
  if (!(top > 1e-38) || !Number.isFinite(top)) {
    out[o] = out[o + 1] = out[o + 2] = top === Infinity ? 255 : 0;
    out[o + 3] = top === Infinity ? 255 : 0;
    return;
  }
  // top = m · 2^e with m in [0.5, 1)
  let e = Math.floor(Math.log2(top)) + 1;
  let step = 2 ** (8 - e);
  // (rounded up to 256: the next exponent)
  if (Math.round(top * step) > 255) step = 2 ** (8 - ++e);
  const E = Math.min(255, Math.max(1, e + 128));
  out[o] = Math.min(255, Math.round(x * step));
  out[o + 1] = Math.min(255, Math.round(y * step));
  out[o + 2] = Math.min(255, Math.round(z * step));
  out[o + 3] = E;
}

/** Writes a Radiance picture: from decoded pixels as they are, or from linear red, green, blue floats. */
export function encodeRadiance(img: {
  width: number;
  height: number;
  data: Uint8ClampedArray | Uint8Array | Float32Array;
}): Uint8Array {
  const { width, height, data } = img;
  let pixels: Uint8ClampedArray | Uint8Array;
  if (data instanceof Float32Array) {
    pixels = new Uint8Array(width * height * 4);
    for (let i = 0; i < width * height; i++)
      packRGBE(data[i * 3]!, data[i * 3 + 1]!, data[i * 3 + 2]!, pixels, i * 4);
  } else pixels = data;
  const head = `#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y ${height} +X ${width}\n`;
  const coded = width >= MIN_CODED && width <= MAX_CODED;
  // (literal runs of 128 at worst: one byte more for each)
  const line = coded ? 4 + 4 * (width + Math.ceil(width / 128) + 1) : width * 4;
  const out = new Uint8Array(head.length + height * line);
  let at = 0;
  for (; at < head.length; at++) out[at] = head.charCodeAt(at);
  for (let y = 0; y < height; y++) {
    const row = y * width * 4;
    if (!coded) {
      out.set(pixels.subarray(row, row + width * 4), at);
      at += width * 4;
      continue;
    }
    out[at++] = 2;
    out[at++] = 2;
    out[at++] = width >> 8;
    out[at++] = width & 255;
    for (let c = 0; c < 4; c++) at = writeChannel(pixels, row + c, width, out, at);
  }
  return out.slice(0, at);
}

/** Run-length codes every fourth byte from `from` on (`n` of them) and returns the end of what it wrote. */
function writeChannel(
  p: Uint8ClampedArray | Uint8Array,
  from: number,
  n: number,
  out: Uint8Array,
  at: number,
): number {
  const same = (i: number) => {
    let k = 1;
    while (i + k < n && k < 127 && p[from + (i + k) * 4] === p[from + i * 4]) k++;
    return k;
  };
  let i = 0;
  while (i < n) {
    const run = same(i);
    if (run >= 4) {
      out[at++] = 128 + run;
      out[at++] = p[from + i * 4]!;
      i += run;
      continue;
    }
    // bytes as they are, up to the next run worth its two bytes
    let k = i + run;
    while (k < n && k - i < 128 && same(k) < 4) k++;
    k = Math.min(k, i + 128);
    out[at++] = k - i;
    for (; i < k; i++) out[at++] = p[from + i * 4]!;
  }
  return at;
}
