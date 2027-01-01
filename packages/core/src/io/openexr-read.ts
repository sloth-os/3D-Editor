import { Inflate } from 'fflate';
import { EXR_MAGIC } from './openexr';
import { unpackPiz } from './openexr-piz';
import { packRGBE, type RadianceImage } from './radiance';

/*
 * Reading OpenEXR pictures: one part of scan lines with channels of 16-bit or 32-bit floats or whole
 * numbers, unpacked or packed with RLE, ZIP, PIZ or PXR24. What else there is (tiles, several parts, deep
 * pictures, the lossy B44 and DWA) is refused in words. Files come from anyone: sizes are checked against
 * the file and the limit of the caller before anything is allocated. Writing: openexr.ts.
 */

export const OPENEXR_MIME = 'image/x-exr';

export interface ExrPicture {
  width: number;
  height: number;
  /** The channels asked for that the file has, one value per pixel, top row first. */
  channels: Record<string, Float32Array>;
  /** Names of all channels in the file. */
  names: string[];
  /** Attributes of the types string, int, float, rational, v2f, m44f and chromaticities. */
  attributes: Record<string, string | number | number[]>;
}

export interface ExrReadOptions {
  /** Which channels are wanted (default: all). */
  want?: (name: string) => boolean;
  maxPixels?: number;
}

const PACKINGS = ['NONE', 'RLE', 'ZIPS', 'ZIP', 'PIZ', 'PXR24', 'B44', 'B44A', 'DWAA', 'DWAB'] as const;
const LINES: Readonly<Record<string, number>> = { NONE: 1, RLE: 1, ZIPS: 1, ZIP: 16, PIZ: 32, PXR24: 16 };
/** No packing makes the bytes of a picture fewer than one in so many (zlib 1032, PXR24 a third more). */
const TIGHTEST = 1400;
/** Bytes the lines of a block may have unpacked. */
const MAX_BLOCK_BYTES = 2 ** 30;
const MAX_CHANNELS = 1024;
const MAX_ATTRIBUTES = 4096;

/** Whether a file begins like an OpenEXR picture. */
export const isOpenEXR = (b: Uint8Array): boolean =>
  b.length > 8 && new DataView(b.buffer, b.byteOffset, 4).getUint32(0, true) === EXR_MAGIC;

let halves: Float32Array | null = null;
/** The value of every 16-bit float, by its bits. */
function halfValues(): Float32Array {
  if (halves) return halves;
  halves = new Float32Array(65536);
  for (let i = 0; i < 65536; i++) {
    const e = (i >> 10) & 31;
    const m = i & 1023;
    const v = e === 0 ? m * 2 ** -24 : e === 31 ? (m ? NaN : Infinity) : (1024 + m) * 2 ** (e - 25);
    halves[i] = i & 0x8000 ? -v : v;
  }
  return halves;
}

interface Channel {
  name: string;
  /** 0 whole number, 1 half, 2 float. */
  type: number;
  bytes: number;
  out: Float32Array | null;
}

interface Header {
  width: number;
  height: number;
  /** First line of the data window. */
  top: number;
  packing: (typeof PACKINGS)[number];
  channels: Channel[];
  attributes: ExrPicture['attributes'];
  /** Where the table of blocks begins. */
  at: number;
}

const bad = (what: string): Error => new Error(`the OpenEXR file is damaged: ${what}`);

function readHeader(b: Uint8Array, view: DataView): Header {
  if (!isOpenEXR(b)) throw new Error('it does not begin like an OpenEXR picture');
  const version = view.getUint32(4, true);
  if ((version & 0xff) !== 2) throw new Error(`OpenEXR version ${version & 0xff} is not known`);
  if (version & 0x1800) throw new Error('OpenEXR files of several parts or with deep pixels are not read');
  if (version & 0x200) throw new Error('OpenEXR files of tiles are not read: save it in scan lines');
  const longest = version & 0x400 ? 255 : 31;
  let at = 8;
  const name = (end: number): string => {
    const from = at;
    while (at < end && b[at]) at++;
    if (at >= end || at - from > longest) throw bad('a name has no end');
    return new TextDecoder().decode(b.subarray(from, at++));
  };
  const channels: Channel[] = [];
  const attributes: ExrPicture['attributes'] = {};
  let window: number[] | null = null;
  let packing: Header['packing'] | null = null;
  for (let k = 0; ; k++) {
    if (at >= b.length || k > MAX_ATTRIBUTES) throw bad('its header has no end');
    if (!b[at]) {
      at++;
      break;
    }
    const key = name(b.length);
    const type = name(b.length);
    if (at + 4 > b.length) throw bad('its header has no end');
    const size = view.getInt32(at, true);
    at += 4;
    if (size < 0 || at + size > b.length) throw bad(`attribute '${key}' is longer than the file`);
    const start = at;
    const end = at + size;
    const floats = () => Array.from({ length: size >> 2 }, (_, i) => view.getFloat32(start + 4 * i, true));
    const ints = () => Array.from({ length: size >> 2 }, (_, i) => view.getInt32(start + 4 * i, true));
    if (key === 'channels' && type === 'chlist') {
      while (at < end && b[at]) {
        const n = name(end);
        if (at + 16 > end || channels.length >= MAX_CHANNELS) throw bad('its list of channels');
        const t = view.getInt32(at, true);
        if (t < 0 || t > 2) throw bad(`channel '${n}' has no type`);
        if (view.getInt32(at + 8, true) !== 1 || view.getInt32(at + 12, true) !== 1)
          throw new Error(`channel '${n}' of the OpenEXR file is smaller than the picture: that is not read`);
        channels.push({ name: n, type: t, bytes: t === 1 ? 2 : 4, out: null });
        at += 16;
      }
    } else if (key === 'compression' && size === 1) packing = PACKINGS[b[at]] ?? null;
    else if (key === 'dataWindow' && size === 16) window = ints();
    else if (type === 'string') attributes[key] = new TextDecoder().decode(b.subarray(start, end));
    else if (type === 'int' && size === 4) attributes[key] = ints()[0];
    else if (type === 'float' && size === 4) attributes[key] = floats()[0];
    else if (type === 'rational' && size === 8) attributes[key] = ints();
    else if (['v2f', 'm44f', 'chromaticities'].includes(type) && size <= 64) attributes[key] = floats();
    at = end;
  }
  if (!window || !channels.length || !packing) throw bad('its header misses what every picture needs');
  const width = window[2] - window[0] + 1;
  const height = window[3] - window[1] + 1;
  if (!(width > 0 && height > 0)) throw bad('its picture has no size');
  if (!LINES[packing])
    throw new Error(`the OpenEXR file is packed with ${packing}, which is not read: save it with ZIP or PIZ`);
  return { width, height, top: window[1], packing, channels, attributes, at };
}

/** The size and the channels of an OpenEXR file, without its pixels. */
export function openEXRInfo(b: Uint8Array): Pick<ExrPicture, 'width' | 'height' | 'names'> {
  const h = readHeader(b, new DataView(b.buffer, b.byteOffset, b.byteLength));
  return { width: h.width, height: h.height, names: h.channels.map((c) => c.name) };
}

/** The size of a file that begins like an OpenEXR picture, or null when it cannot be told from `b`. */
export function openEXRSize(b: Uint8Array): { width: number; height: number } | null {
  try {
    const { width, height } = openEXRInfo(b);
    return { width, height };
  } catch {
    return null;
  }
}

/** Unpacks zlib data of a known size; anything else than that many bytes is an error. */
function inflate(packed: Uint8Array, size: number): Uint8Array {
  const out = new Uint8Array(size);
  let n = 0;
  const stream = new Inflate((part) => {
    if (n + part.length > size) throw bad('a block is longer than its lines');
    out.set(part, n);
    n += part.length;
  });
  // the two bytes before and the four after are zlib's
  const from = 2;
  const to = packed.length - 4;
  try {
    for (let i = from; i < to; i += 65536)
      stream.push(packed.subarray(i, Math.min(to, i + 65536)), i + 65536 >= to);
  } catch (e) {
    throw (e as Error).message.startsWith('the OpenEXR') ? e : bad('a block cannot be unpacked');
  }
  if (n !== size) throw bad('a block is shorter than its lines');
  return out;
}

/** Runs of equal bytes, and stretches of different ones. */
function unrle(packed: Uint8Array, size: number): Uint8Array {
  const out = new Uint8Array(size);
  let n = 0;
  for (let i = 0; i < packed.length;) {
    const count = (packed[i++] << 24) >> 24;
    if (count < 0) {
      if (n - count > size || i - count > packed.length) throw bad('a run is longer than its line');
      out.set(packed.subarray(i, i - count), n);
      i -= count;
      n -= count;
    } else {
      if (n + count + 1 > size) throw bad('a run is longer than its line');
      out.fill(packed[i++], n, n + count + 1);
      n += count + 1;
    }
  }
  if (n !== size) throw bad('a block is shorter than its lines');
  return out;
}

/** Undoes the differences, and puts the bytes at even and odd places together again. */
function joinBytes(b: Uint8Array): Uint8Array {
  for (let i = 1; i < b.length; i++) b[i] += b[i - 1] - 128;
  const out = new Uint8Array(b.length);
  const high = (b.length + 1) >> 1;
  for (let i = 0; i < b.length; i++) out[i] = b[i & 1 ? high + (i >> 1) : i >> 1];
  return out;
}

/** PXR24: the bytes of a line's values by their weight, as differences; floats without their last byte. */
function unpxr(packed: Uint8Array, channels: readonly Channel[], width: number, lines: number): Uint8Array {
  const kept = (c: Channel) => (c.type === 2 ? 3 : c.bytes);
  const b = inflate(packed, channels.reduce((n, c) => n + kept(c), 0) * width * lines);
  const out = new Uint8Array(channels.reduce((n, c) => n + c.bytes, 0) * width * lines);
  let i = 0;
  let o = 0;
  for (let y = 0; y < lines; y++)
    for (const c of channels) {
      const planes = kept(c);
      let v = 0;
      for (let x = 0; x < width; x++) {
        let d = 0;
        for (let k = 0; k < planes; k++) d = (d << 8) | b[i + k * width + x];
        v = (v + (c.type === 2 ? d << 8 : d)) | 0;
        for (let k = 0; k < c.bytes; k++) out[o++] = v >>> (8 * k);
      }
      i += planes * width;
    }
  return out;
}

/** Decodes an OpenEXR file; throws an Error that says in words what is wrong with it. */
export function decodeOpenEXR(b: Uint8Array, opts: ExrReadOptions = {}): ExrPicture {
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const h = readHeader(b, view);
  const { width, height, channels, packing } = h;
  const pixels = width * height;
  if (pixels > (opts.maxPixels ?? 2 ** 28))
    throw new Error(`the OpenEXR picture has ${width} × ${height} pixels: too many`);
  const lines = LINES[packing];
  const count = Math.ceil(height / lines);
  // the table of blocks and a size for each must be there before anything of the picture's size is made
  if (h.at + 16 * count > b.length) throw bad('the picture is cut off');
  const line = channels.reduce((n, c) => n + c.bytes, 0) * width;
  if ((b.length - h.at) * TIGHTEST < line * height) throw bad('the picture is cut off');
  if (line * lines > MAX_BLOCK_BYTES)
    throw new Error(
      `the OpenEXR picture has ${width} pixels in ${channels.length} channels a line: too many`,
    );
  const out: Record<string, Float32Array> = {};
  for (const c of channels) if (opts.want?.(c.name) ?? true) out[c.name] = c.out = new Float32Array(pixels);
  const half = halfValues();
  for (let k = 0; k < count; k++) {
    const start = Number(view.getBigUint64(h.at + 8 * k, true));
    if (!(start >= h.at + 8 * count && start + 8 <= b.length)) throw bad('a block lies outside of the file');
    const y0 = view.getInt32(start, true) - h.top;
    const size = view.getInt32(start + 4, true);
    if (!(y0 >= 0 && y0 < height && y0 % lines === 0)) throw bad('a block has no place in the picture');
    if (!(size >= 0 && start + 8 + size <= b.length)) throw bad('the picture is cut off');
    const n = Math.min(lines, height - y0);
    const packed = b.subarray(start + 8, start + 8 + size);
    let raw: Uint8Array;
    if (size === line * n || packing === 'NONE') raw = packed;
    else if (packing === 'RLE') raw = joinBytes(unrle(packed, line * n));
    else if (packing === 'PIZ') raw = unpackPiz(packed, channels, width, n);
    else if (packing === 'PXR24') raw = unpxr(packed, channels, width, n);
    else raw = joinBytes(inflate(packed, line * n));
    if (raw.length !== line * n) throw bad('a block does not have the size of its lines');
    const rv = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
    let o = 0;
    for (let y = y0; y < y0 + n; y++)
      for (const c of channels) {
        if (c.out) {
          const at = y * width;
          if (c.type === 1)
            for (let x = 0; x < width; x++) c.out[at + x] = half[rv.getUint16(o + 2 * x, true)];
          else if (c.type === 2)
            for (let x = 0; x < width; x++) c.out[at + x] = rv.getFloat32(o + 4 * x, true);
          else for (let x = 0; x < width; x++) c.out[at + x] = rv.getUint32(o + 4 * x, true);
        }
        o += c.bytes * width;
      }
  }
  return { width, height, channels: out, names: channels.map((c) => c.name), attributes: h.attributes };
}

/** The largest 16-bit float: what is brighter, or infinite, becomes this. */
const BRIGHTEST = 65504;

/**
 * The picture of an OpenEXR file as the project keeps pictures with the full range of light: a Radiance
 * one. Its colours are the channels R, G and B, else those of a layer (`Combined.R` before others), else Y.
 */
export function radianceFromOpenEXR(b: Uint8Array, maxPixels?: number): RadianceImage {
  const { names } = openEXRInfo(b);
  const has = new Set(names);
  const layers = names
    .filter((n) => /(^|\.)R$/.test(n))
    .map((n) => n.slice(0, -1))
    .filter((l) => has.has(`${l}G`) && has.has(`${l}B`))
    .sort(
      (l, m) =>
        l.split('.').length - m.split('.').length ||
        Number(/combined/i.test(m)) - Number(/combined/i.test(l)),
    );
  const from = layers.length
    ? ['R', 'G', 'B'].map((c) => layers[0] + c)
    : has.has('Y')
      ? ['Y', 'Y', 'Y']
      : null;
  if (!from)
    throw new Error(`the OpenEXR file has no colours (R, G, B), only ${names.slice(0, 8).join(', ')}`);
  const { width, height, channels } = decodeOpenEXR(b, { want: (n) => from.includes(n), maxPixels });
  const [red, green, blue] = from.map((n) => channels[n]);
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++)
    packRGBE(
      Math.min(BRIGHTEST, red[i]),
      Math.min(BRIGHTEST, green[i]),
      Math.min(BRIGHTEST, blue[i]),
      data,
      i * 4,
    );
  return { width, height, data, encoding: 'rgbe' };
}
