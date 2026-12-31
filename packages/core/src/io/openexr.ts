import { zlibSync } from 'fflate';

/*
 * Writing OpenEXR pictures (openexr.com, "Technical Introduction to OpenEXR"): one part of scan lines,
 * packed with ZIP in blocks of 16 lines, any number of channels of 16-bit or 32-bit floats or whole
 * numbers, and attributes. That is what compositing programs read most widely. Everything is little-endian.
 * Deterministic: the same picture gives the same file. Reading: openexr-read.ts.
 */

export type ExrPixelType = 'HALF' | 'FLOAT' | 'UINT';

/** A channel of a picture, one value per pixel, top row first. */
export interface ExrChannel {
  /** `R`, `Z`, or with its layer: `N.X`. */
  name: string;
  type: ExrPixelType;
  data: ArrayLike<number>;
  /** Values from one pixel to the next in `data`, and before the first (interleaved channels). */
  stride?: number;
  offset?: number;
  /** What the numbers of `data` stand for: the value is `table[data[i]]`. */
  table?: ArrayLike<number>;
}

/** What a header can hold beside what every file needs. */
export type ExrAttribute =
  | { type: 'string'; value: string }
  | { type: 'int'; value: number }
  | { type: 'float'; value: number }
  | { type: 'rational'; value: readonly [number, number] }
  | { type: 'v2f' | 'm44f' | 'chromaticities'; value: readonly number[] };

export interface ExrImage {
  width: number;
  height: number;
  channels: readonly ExrChannel[];
  attributes?: Readonly<Record<string, ExrAttribute>>;
}

export const EXR_MAGIC = 20000630;
/** Bit of the version field: names of more than 31 bytes. */
export const EXR_LONG_NAMES = 0x400;
export const EXR_ZIP = 3;
/** Scan lines of a block packed with ZIP. */
const ZIP_LINES = 16;
/** The primaries and white point of Rec. 709: red, green, blue, white, each x and y. */
export const REC709_CHROMATICITIES: readonly number[] = [0.64, 0.33, 0.3, 0.6, 0.15, 0.06, 0.3127, 0.329];

const F32 = new Float32Array(1);
const BITS = new Uint32Array(F32.buffer);

/** The 16-bit float nearest to `v`, as its bits; what is too large becomes the largest one, not infinity. */
export function halfBits(v: number): number {
  F32[0] = v;
  const x = BITS[0];
  const sign = (x >>> 16) & 0x8000;
  const e = ((x >>> 23) & 0xff) - 112;
  const m = x & 0x7fffff;
  if (e === 143) return m ? 0x7e00 : sign | 0x7bff;
  if (e >= 31) return sign | 0x7bff;
  if (e <= 0) {
    if (e < -10) return sign;
    const shift = 14 - e;
    const full = m | 0x800000;
    const r = full >>> shift;
    const rest = full & ((1 << shift) - 1);
    const half = 1 << (shift - 1);
    return sign | (rest > half || (rest === half && r & 1) ? r + 1 : r);
  }
  const r = (e << 10) | (m >>> 13);
  const rest = m & 0x1fff;
  return sign | Math.min(0x7bff, rest > 0x1000 || (rest === 0x1000 && r & 1) ? r + 1 : r);
}

/** Grows as it is written; little-endian. */
class Bytes {
  private data = new Uint8Array(1024);
  length = 0;

  private room(n: number): number {
    const at = this.length;
    this.length += n;
    if (this.length > this.data.length) {
      const more = new Uint8Array(Math.max(this.length, this.data.length * 2));
      more.set(this.data.subarray(0, at));
      this.data = more;
    }
    return at;
  }

  byte(v: number): void {
    const at = this.room(1);
    this.data[at] = v;
  }

  raw(bytes: Uint8Array): void {
    const at = this.room(bytes.length);
    this.data.set(bytes, at);
  }

  int(v: number): void {
    const at = this.room(4);
    new DataView(this.data.buffer).setInt32(at, v, true);
  }

  uint(v: number): void {
    const at = this.room(4);
    new DataView(this.data.buffer).setUint32(at, v, true);
  }

  float(v: number): void {
    const at = this.room(4);
    new DataView(this.data.buffer).setFloat32(at, v, true);
  }

  /** Text that ends with a zero byte. */
  name(s: string): void {
    this.raw(new TextEncoder().encode(s));
    this.byte(0);
  }

  done(): Uint8Array {
    return this.data.slice(0, this.length);
  }
}

const TYPE_NUMBER: Readonly<Record<ExrPixelType, number>> = { UINT: 0, HALF: 1, FLOAT: 2 };

function writeAttribute(out: Bytes, name: string, type: string, write: (b: Bytes) => void): void {
  const b = new Bytes();
  write(b);
  const value = b.done();
  out.name(name);
  out.name(type);
  out.int(value.length);
  out.raw(value);
}

/** Channels as they are stored: by name, in the order of their bytes. */
const byName = (a: { name: string }, b: { name: string }): number =>
  a.name < b.name ? -1 : a.name > b.name ? 1 : 0;

function header(img: ExrImage, channels: readonly ExrChannel[]): Uint8Array {
  const own = Object.entries(img.attributes ?? {});
  const longest = Math.max(...channels.map((c) => c.name.length), ...own.map(([n]) => n.length));
  const out = new Bytes();
  out.int(EXR_MAGIC);
  out.int(2 | (longest > 31 ? EXR_LONG_NAMES : 0));
  const box = (b: Bytes) => [0, 0, img.width - 1, img.height - 1].forEach((v) => b.int(v));
  writeAttribute(out, 'channels', 'chlist', (b) => {
    for (const c of channels) {
      b.name(c.name);
      b.int(TYPE_NUMBER[c.type]);
      b.int(0);
      b.int(1);
      b.int(1);
    }
    b.byte(0);
  });
  writeAttribute(out, 'compression', 'compression', (b) => b.byte(EXR_ZIP));
  writeAttribute(out, 'dataWindow', 'box2i', box);
  writeAttribute(out, 'displayWindow', 'box2i', box);
  writeAttribute(out, 'lineOrder', 'lineOrder', (b) => b.byte(0));
  writeAttribute(out, 'pixelAspectRatio', 'float', (b) => b.float(1));
  writeAttribute(out, 'screenWindowCenter', 'v2f', (b) => [0, 0].forEach((v) => b.float(v)));
  writeAttribute(out, 'screenWindowWidth', 'float', (b) => b.float(1));
  for (const [name, a] of own)
    writeAttribute(out, name, a.type, (b) => {
      if (a.type === 'string') b.raw(new TextEncoder().encode(a.value));
      else if (a.type === 'int') b.int(a.value);
      else if (a.type === 'float') b.float(a.value);
      else if (a.type === 'rational') {
        b.int(a.value[0]);
        b.uint(a.value[1]);
      } else a.value.forEach((v) => b.float(v));
    });
  out.byte(0);
  return out.done();
}

/** Fills `out` with the lines [y0, y1) as they are packed: low bytes first, then high ones, as differences. */
function packLines(
  out: Uint8Array,
  bits: Uint32Array,
  channels: readonly ExrChannel[],
  width: number,
  y0: number,
  y1: number,
): void {
  // every value has an even number of bytes, so that bytes at even places are the first and third of each
  const high = out.length / 2;
  let o = 0;
  const floats = new Float32Array(bits.buffer);
  for (let y = y0; y < y1; y++)
    for (const c of channels) {
      const { data, stride = 1, offset = 0, table } = c;
      let i = y * width * stride + offset;
      if (c.type === 'HALF')
        for (let x = 0; x < width; x++, i += stride, o++) {
          const v = halfBits(table ? table[data[i]] : data[i]);
          out[o] = v;
          out[high + o] = v >>> 8;
        }
      else {
        const into = c.type === 'FLOAT' ? floats : bits;
        if (table) for (let x = 0; x < width; x++, i += stride) into[x] = table[data[i]];
        else for (let x = 0; x < width; x++, i += stride) into[x] = data[i];
        for (let x = 0; x < width; x++) {
          const v = bits[x];
          out[o] = v;
          out[high + o++] = v >>> 8;
          out[o] = v >>> 16;
          out[high + o++] = v >>> 24;
        }
      }
    }
  let before = out[0];
  for (let i = 1; i < out.length; i++) {
    const v = out[i];
    out[i] = v - before + 128;
    before = v;
  }
}

/** The same lines as they are kept when packing does not make them smaller. */
function plainLines(packed: Uint8Array): Uint8Array {
  const out = new Uint8Array(packed.length);
  const high = packed.length / 2;
  let v = 0;
  for (let i = 0; i < packed.length; i++) {
    v = i ? (v + packed[i] - 128) & 255 : packed[0];
    out[i < high ? 2 * i : 2 * (i - high) + 1] = v;
  }
  return out;
}

export interface ExrWriteOptions {
  /** Packs a block (zlib format); a host with a faster one than fflate's gives it. */
  deflate?: (bytes: Uint8Array) => Uint8Array;
}

/** Encodes the picture as an OpenEXR file. */
export function encodeOpenEXR(img: ExrImage, opts: ExrWriteOptions = {}): Uint8Array {
  const { width, height } = img;
  if (!(width > 0 && height > 0) || !Number.isInteger(width) || !Number.isInteger(height))
    throw new Error(`An OpenEXR picture cannot be ${width} × ${height} pixels`);
  if (!img.channels.length) throw new Error('An OpenEXR picture needs a channel');
  const channels = [...img.channels].sort(byName);
  channels.forEach((c, i) => {
    if (!c.name || c.name.length > 255) throw new Error(`'${c.name}' cannot name an OpenEXR channel`);
    if (channels[i + 1]?.name === c.name) throw new Error(`Two OpenEXR channels are named '${c.name}'`);
    if (c.data.length < (width * height - 1) * (c.stride ?? 1) + (c.offset ?? 0) + 1)
      throw new Error(`OpenEXR channel '${c.name}' has too few values`);
  });
  const deflate = opts.deflate ?? ((b: Uint8Array) => zlibSync(b, { level: 4 }));
  const line = channels.reduce((n, c) => n + (c.type === 'HALF' ? 2 : 4), 0) * width;
  const head = header(img, channels);
  const blocks: Uint8Array[] = [];
  const bits = new Uint32Array(width);
  const buffer = new Uint8Array(line * Math.min(ZIP_LINES, height));
  for (let y = 0; y < height; y += ZIP_LINES) {
    const end = Math.min(height, y + ZIP_LINES);
    const raw = buffer.subarray(0, line * (end - y));
    packLines(raw, bits, channels, width, y, end);
    const packed = deflate(raw);
    blocks.push(packed.length < raw.length ? packed : plainLines(raw));
  }
  const table = head.length + 8 * blocks.length;
  const out = new Uint8Array(blocks.reduce((n, b) => n + 8 + b.length, table));
  const view = new DataView(out.buffer);
  out.set(head, 0);
  let at = table;
  blocks.forEach((b, i) => {
    view.setBigUint64(head.length + 8 * i, BigInt(at), true);
    view.setInt32(at, i * ZIP_LINES, true);
    view.setInt32(at + 4, b.length, true);
    out.set(b, at + 8);
    at += 8 + b.length;
  });
  return out;
}
