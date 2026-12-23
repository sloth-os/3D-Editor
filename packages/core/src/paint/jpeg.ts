/*
 * JPEG decoder (ITU-T T.81): baseline, extended sequential and progressive Huffman coding with 8-bit
 * samples, one (grey) or three components (YCbCr or RGB) in any whole-number subsampling, restart
 * markers, and the EXIF orientation.
 *
 * The arithmetic is the integer arithmetic most decoders share, browsers included (the accurate
 * integer inverse DCT, triangle-filtered chroma for 2:1 subsampling, 16-bit fixed-point colour
 * conversion), so a picture has the same bytes here, in a browser and in other programs.
 *
 * Files are not trusted: sizes are checked before anything is allocated (the entropy-coded data must
 * be long enough for the blocks the header promises), every loop ends with the file or with a block
 * count, and the work progressive scans may ask for is limited.
 */

export interface JpegImage {
  width: number;
  height: number;
  /** RGBA8 pixels, row-major, top row first, opaque. */
  data: Uint8ClampedArray;
}

/** A JPEG file that cannot be decoded; the message says why, in words for whoever chose the file. */
export class JpegError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'JpegError';
  }
}

/** Natural (row by row) position of the k-th coefficient in zigzag order. */
const ZIGZAG = new Uint8Array([
  0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5, 12, 19, 26, 33, 40, 48, 41, 34, 27, 20, 13, 6, 7,
  14, 21, 28, 35, 42, 49, 56, 57, 50, 43, 36, 29, 22, 15, 23, 30, 37, 44, 51, 58, 59, 52, 45, 38, 31, 39, 46,
  53, 60, 61, 54, 47, 55, 62, 63,
]);

/** Scans a file may have, and the coefficient visits they may ask for per block (a hostile file's many). */
const MAX_SCANS = 128;
const MAX_VISITS_PER_BLOCK = 64 * 14;

/** Bits the Huffman lookup table resolves at once; longer codes are searched by length. */
const FAST_BITS = 9;

interface HuffmanTable {
  /** By the next FAST_BITS bits: code length << 8 | symbol; 0 for longer codes. */
  fast: Uint16Array;
  /** By code length: the first 16-bit window value above its codes. */
  limit: Int32Array;
  /** By code length: what turns a code into its place in `symbols`. */
  delta: Int32Array;
  symbols: Uint8Array;
}

interface Component {
  id: number;
  /** Sampling factors and quantization table. */
  h: number;
  v: number;
  tq: number;
  /** Size in samples, in blocks, and in blocks with the padding of whole MCUs. */
  width: number;
  height: number;
  blocksX: number;
  blocksY: number;
  strideX: number;
  strideY: number;
  /** Samples, `strideX · 8` per row. */
  samples: Uint8Array;
  /** Progressive: coefficients of every block, natural order. */
  coef: Int16Array | null;
  /** Its quantization table when its first scan began. */
  quant: Int32Array | null;
}

function huffmanTable(counts: Uint8Array, symbols: Uint8Array): HuffmanTable {
  const fast = new Uint16Array(1 << FAST_BITS);
  const limit = new Int32Array(18);
  const delta = new Int32Array(17);
  let code = 0;
  let k = 0;
  for (let len = 1; len <= 16; len++) {
    delta[len] = k - code;
    for (let i = 0; i < counts[len - 1]; i++, code++, k++) {
      if (code >= 1 << len) throw new JpegError('its Huffman tables are damaged');
      if (len <= FAST_BITS) {
        const from = code << (FAST_BITS - len);
        fast.fill((len << 8) | symbols[k], from, from + (1 << (FAST_BITS - len)));
      }
    }
    limit[len] = code << (16 - len);
    code <<= 1;
  }
  limit[17] = 0x7fffffff;
  return { fast, limit, delta, symbols };
}

/** Orientation (1–8) of an EXIF block, 1 when it has none. */
function exifOrientation(b: Uint8Array, start: number, end: number): number {
  // "Exif\0\0", then a TIFF header: byte order, 42, offset of the first directory
  if (end - start < 14 || b[start] !== 0x45 || b[start + 1] !== 0x78 || b[start + 2] !== 0x69) return 1;
  const t = start + 6;
  const little = b[t] === 0x49;
  const u16 = (o: number) => (little ? b[o] | (b[o + 1] << 8) : (b[o] << 8) | b[o + 1]);
  const u32 = (o: number) => (little ? u16(o) + u16(o + 2) * 65536 : u16(o) * 65536 + u16(o + 2));
  const dir = t + u32(t + 4);
  if (dir + 2 > end) return 1;
  const n = u16(dir);
  for (let i = 0; i < n; i++) {
    const e = dir + 2 + i * 12;
    if (e + 12 > end) break;
    if (u16(e) !== 0x0112) continue;
    const v = u16(e + 8);
    return v >= 1 && v <= 8 ? v : 1;
  }
  return 1;
}

/** Decodes a JPEG file of at most `maxPixels` pixels. Throws a JpegError on files it cannot read. */
export function decodeJPEG(bytes: Uint8Array, maxPixels = 8192 * 8192): JpegImage {
  return new Decoder(bytes, maxPixels).run();
}

class Decoder {
  private readonly quant: (Int32Array | null)[] = [null, null, null, null];
  private readonly dc: (HuffmanTable | null)[] = [null, null, null, null];
  private readonly ac: (HuffmanTable | null)[] = [null, null, null, null];
  private comps: Component[] = [];
  private width = 0;
  private height = 0;
  private maxH = 1;
  private maxV = 1;
  private mcusX = 0;
  private mcusY = 0;
  private progressive = false;
  private restart = 0;
  private orientation = 1;
  private jfif = false;
  /** Colour transform an Adobe marker names (0 RGB, 1 YCbCr), −1 without one. */
  private adobe = -1;
  private scans = 0;
  private visits = 0;
  private visitLimit = 0;
  /** Blocks that had to be left out because the data ended, and those there should be (first scans). */
  private missing = 0;

  // entropy-coded data of the current scan without byte stuffing, cut at its restart markers
  private clean: Uint8Array | null = null;
  private readonly cuts: number[] = [];

  // bit reader: `count` low bits of `bits` are the next ones; zeros follow the end of a segment
  private bits = 0;
  private count = 0;
  private at = 0;
  private end = 0;
  /** Zero bytes fed after the segment's end. */
  private padding = 0;
  /** Blocks that still belong to a run of blocks without coefficients in this band (progressive). */
  private eobRun = 0;

  private readonly block = new Int32Array(64);
  private readonly work = new Int32Array(64);

  constructor(
    private readonly b: Uint8Array,
    private readonly maxPixels: number,
  ) {}

  run(): JpegImage {
    const b = this.b;
    if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) throw new JpegError('it is not a JPEG file');
    let o = 2;
    for (;;) {
      // markers may be preceded by fill bytes; anything else between segments is skipped
      while (o < b.length && b[o] !== 0xff) o++;
      while (o < b.length && b[o] === 0xff) o++;
      if (o >= b.length) break;
      const marker = b[o++];
      if (marker === 0xd9) break;
      if (marker === 0 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) continue;
      if (o + 2 > b.length) break;
      const len = (b[o] << 8) | b[o + 1];
      const start = o + 2;
      const end = o + len;
      if (len < 2 || end > b.length) {
        if (this.scans) break;
        throw new JpegError('the file ends too early');
      }
      o = end;
      if (marker === 0xdb) this.readQuantization(start, end);
      else if (marker === 0xc4) this.readHuffman(start, end);
      else if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2)
        this.readFrame(start, end, marker === 0xc2);
      else if (marker > 0xc2 && marker <= 0xcf && marker !== 0xc8 && marker !== 0xcc)
        throw new JpegError(
          marker === 0xc3 || marker === 0xc7 || marker === 0xcb || marker === 0xcf
            ? 'lossless JPEG is not supported: save it as an ordinary JPEG or a PNG'
            : 'its coding is not supported: save it as an ordinary JPEG or a PNG',
        );
      else if (marker === 0xdd) this.restart = end - start >= 2 ? (b[start] << 8) | b[start + 1] : 0;
      else if (marker === 0xe0 && end - start >= 5 && b[start] === 0x4a && b[start + 1] === 0x46)
        this.jfif = true;
      else if (marker === 0xe1) this.orientation = exifOrientation(b, start, end);
      else if (marker === 0xee && end - start >= 12 && b[start] === 0x41 && b[start + 1] === 0x64)
        this.adobe = b[start + 11];
      else if (marker === 0xda) o = this.readScan(start, end);
    }
    if (!this.comps.length || !this.scans) throw new JpegError('it holds no picture');
    if (this.comps.some((c) => !c.quant)) throw new JpegError('a colour channel of it is missing');
    // a file that lacks its last rows is still a picture; one that lacks more is a broken upload
    if (this.missing > this.mcuBlocks() * this.mcusX) throw new JpegError('the file ends too early');
    if (this.progressive) for (const c of this.comps) this.reconstruct(c);
    return this.picture();
  }

  // -------------------------------------------------------------------- segments

  private readQuantization(o: number, end: number): void {
    const b = this.b;
    while (o < end) {
      const wide = b[o] >> 4;
      const id = b[o] & 15;
      o++;
      if (id > 3 || wide > 1 || o + (wide ? 128 : 64) > end)
        throw new JpegError('its quantization tables are damaged');
      const q = new Int32Array(64);
      for (let k = 0; k < 64; k++, o += wide ? 2 : 1) q[k] = wide ? (b[o] << 8) | b[o + 1] : b[o];
      this.quant[id] = q;
    }
  }

  private readHuffman(o: number, end: number): void {
    const b = this.b;
    while (o + 17 <= end) {
      const kind = b[o] >> 4;
      const id = b[o] & 15;
      const counts = b.subarray(o + 1, o + 17);
      let n = 0;
      for (const c of counts) n += c;
      o += 17;
      if (kind > 1 || id > 3 || n > 256 || o + n > end) throw new JpegError('its Huffman tables are damaged');
      const symbols = b.slice(o, o + n);
      // (a DC symbol is a number of bits, at most 11 with 8-bit samples)
      if (kind === 0 && symbols.some((s) => s > 15)) throw new JpegError('its Huffman tables are damaged');
      (kind ? this.ac : this.dc)[id] = huffmanTable(counts, symbols);
      o += n;
    }
  }

  private readFrame(o: number, end: number, progressive: boolean): void {
    const b = this.b;
    if (this.comps.length) throw new JpegError('it holds several pictures');
    if (end - o < 6) throw new JpegError('its header is damaged');
    if (b[o] !== 8) throw new JpegError(`it has ${b[o]} bits per channel: save it with 8`);
    this.height = (b[o + 1] << 8) | b[o + 2];
    this.width = (b[o + 3] << 8) | b[o + 4];
    const n = b[o + 5];
    if (n === 4) throw new JpegError('it is a CMYK picture for print: save it in RGB');
    if ((n !== 1 && n !== 3) || end - o < 6 + n * 3) throw new JpegError('its header is damaged');
    const { width, height } = this;
    if (!width || !height) throw new JpegError('its header is damaged');
    if (width * height > this.maxPixels)
      throw new JpegError(`${width} × ${height} pixels are too many: scale it down`);
    const comps: Omit<
      Component,
      'width' | 'height' | 'blocksX' | 'blocksY' | 'strideX' | 'strideY' | 'samples'
    >[] = [];
    for (let i = 0; i < n; i++) {
      const p = o + 6 + i * 3;
      const h = b[p + 1] >> 4;
      const v = b[p + 1] & 15;
      if (h < 1 || h > 4 || v < 1 || v > 4 || b[p + 2] > 3) throw new JpegError('its header is damaged');
      comps.push({ id: b[p], h, v, tq: b[p + 2], coef: null, quant: null });
      this.maxH = Math.max(this.maxH, h);
      this.maxV = Math.max(this.maxV, v);
    }
    const { maxH, maxV } = this;
    if (comps.some((c) => maxH % c.h || maxV % c.v))
      throw new JpegError('its colour subsampling is not supported: save it as 4:4:4 or 4:2:0');
    this.progressive = progressive;
    this.mcusX = Math.ceil(width / (8 * maxH));
    this.mcusY = Math.ceil(height / (8 * maxV));
    const blocks = this.mcusX * this.mcusY * comps.reduce((s, c) => s + c.h * c.v, 0);
    // every block takes at least two bits (one in a progressive file's first scan): a header that
    // promises more than the file can hold allocates nothing
    if (blocks > b.length * (progressive ? 8 : 4)) throw new JpegError('the file ends too early');
    this.visitLimit = blocks * MAX_VISITS_PER_BLOCK;
    this.comps = comps.map((c) => {
      const w = Math.ceil((width * c.h) / maxH);
      const h = Math.ceil((height * c.v) / maxV);
      const strideX = this.mcusX * c.h;
      const strideY = this.mcusY * c.v;
      return {
        ...c,
        width: w,
        height: h,
        blocksX: Math.ceil(w / 8),
        blocksY: Math.ceil(h / 8),
        strideX,
        strideY,
        samples: new Uint8Array(strideX * strideY * 64),
        coef: progressive ? new Int16Array(strideX * strideY * 64) : null,
      };
    });
  }

  /** Blocks of one MCU. */
  private mcuBlocks(): number {
    return this.comps.reduce((s, c) => s + c.h * c.v, 0);
  }

  /** Reads a scan's header and its entropy-coded data; returns where the next segment starts. */
  private readScan(o: number, end: number): number {
    const b = this.b;
    if (!this.comps.length) throw new JpegError('its header is damaged');
    if (++this.scans > MAX_SCANS) throw new JpegError('it has too many scans');
    const n = b[o];
    if (n < 1 || n > 4 || end - o < 4 + n * 2) throw new JpegError('a scan of it is damaged');
    const comps: Component[] = [];
    const dc: (HuffmanTable | null)[] = [];
    const ac: (HuffmanTable | null)[] = [];
    for (let i = 0; i < n; i++) {
      const c = this.comps.find((x) => x.id === b[o + 1 + i * 2]);
      const t = b[o + 2 + i * 2];
      if (!c || comps.includes(c) || t >> 4 > 3 || (t & 15) > 3)
        throw new JpegError('a scan of it is damaged');
      comps.push(c);
      dc.push(this.dc[t >> 4]);
      ac.push(this.ac[t & 15]);
    }
    const ss = b[o + 1 + n * 2];
    const se = b[o + 2 + n * 2];
    const ah = b[o + 3 + n * 2] >> 4;
    const al = b[o + 3 + n * 2] & 15;
    const next = this.unstuff(end);
    // whether this scan is the first to touch its blocks (what is missing of it is missing altogether)
    const first = this.progressive ? ss === 0 && ah === 0 : comps.every((c) => !c.quant);
    for (const c of comps) {
      c.quant ??= this.quant[c.tq];
      if (!c.quant) throw new JpegError('its quantization tables are missing');
    }
    let decode: (c: Component, i: number, bx: number, by: number) => void;
    const pred = new Int32Array(n);
    if (!this.progressive) {
      if (dc.includes(null) || ac.includes(null)) throw new JpegError('its Huffman tables are missing');
      decode = (c, i, bx, by) => {
        pred[i] = this.sequentialBlock(dc[i]!, ac[i]!, c.quant!, pred[i]);
        this.inverseDCT(c.samples, by * c.strideX * 64 + bx * 8, c.strideX * 8);
      };
    } else {
      if (ss > se || se > 63 || al > 13 || (ss === 0 && se > 0) || (ss > 0 && n > 1))
        throw new JpegError('a scan of it is damaged');
      if (ss === 0) {
        if (ah === 0) {
          if (dc.includes(null)) throw new JpegError('its Huffman tables are missing');
          decode = (c, i, bx, by) => {
            this.fill();
            const s = this.symbol(dc[i]!);
            if (s) pred[i] += this.signed(s);
            c.coef![(by * c.strideX + bx) * 64] = pred[i] << al;
          };
        } else
          decode = (c, _i, bx, by) => {
            if (this.bit()) c.coef![(by * c.strideX + bx) * 64] |= 1 << al;
          };
      } else {
        const t = ac[0];
        if (!t) throw new JpegError('its Huffman tables are missing');
        decode =
          ah === 0
            ? (c, _i, bx, by) => this.firstBand(t, c.coef!, (by * c.strideX + bx) * 64, ss, se, al)
            : (c, _i, bx, by) => this.refineBand(t, c.coef!, (by * c.strideX + bx) * 64, ss, se, al);
      }
    }
    // one component: its own blocks row by row; several: MCUs, each with its blocks
    const single = n === 1 ? comps[0] : null;
    const unitsX = single ? single.blocksX : this.mcusX;
    const units = unitsX * (single ? single.blocksY : this.mcusY);
    const perUnit = single ? 1 : comps.reduce((s, c) => s + c.h * c.v, 0);
    this.visits += units * perUnit * (this.progressive ? se - ss + 1 : 1);
    if (this.visits > this.visitLimit) throw new JpegError('it has too many scans');
    const interval = this.restart || units;
    let unit = 0;
    for (let cut = 0; unit < units; cut++) {
      const stop = Math.min(units, unit + interval);
      if (cut + 1 >= this.cuts.length) {
        if (first) this.missing += (units - unit) * perUnit;
        break;
      }
      this.at = this.cuts[cut];
      this.end = this.cuts[cut + 1];
      this.bits = this.count = this.padding = this.eobRun = 0;
      pred.fill(0);
      for (; unit < stop; unit++) {
        const x = unit % unitsX;
        const y = (unit / unitsX) | 0;
        if (single) decode(single, 0, x, y);
        else
          for (let i = 0; i < n; i++) {
            const c = comps[i];
            for (let v = 0; v < c.v; v++)
              for (let h = 0; h < c.h; h++) decode(c, i, x * c.h + h, y * c.v + v);
          }
        // bits were read that the segment does not hold: the rest of it is lost
        if (this.padding * 8 > this.count) {
          if (first) this.missing += (stop - unit - 1) * perUnit;
          unit = stop;
          break;
        }
      }
    }
    return next;
  }

  /**
   * Copies the entropy-coded data from `o` on without its byte stuffing into `clean`, noting where its
   * restart markers cut it (`cuts`: the start of every segment, then the end). Returns the position of
   * the marker that ends it.
   */
  private unstuff(o: number): number {
    const b = this.b;
    const out = (this.clean ??= new Uint8Array(b.length));
    const cuts = this.cuts;
    cuts.length = 0;
    cuts.push(0);
    let w = 0;
    const n = b.length;
    while (o < n) {
      const v = b[o];
      if (v !== 0xff) {
        out[w++] = v;
        o++;
        continue;
      }
      let m = o + 1;
      while (m < n && b[m] === 0xff) m++;
      if (m >= n) {
        o = n;
        break;
      }
      if (b[m] === 0) {
        out[w++] = 0xff;
        o = m + 1;
      } else if (b[m] >= 0xd0 && b[m] <= 0xd7) {
        cuts.push(w);
        o = m + 1;
      } else break;
    }
    cuts.push(w);
    return o;
  }

  // -------------------------------------------------------------------- bits and blocks

  /** Makes at least 25 bits available. */
  private fill(): void {
    let { bits, count, at } = this;
    const d = this.clean!;
    while (count <= 24) {
      if (at < this.end) bits = (bits << 8) | d[at++];
      else {
        bits <<= 8;
        this.padding++;
      }
      count += 8;
    }
    this.bits = bits;
    this.count = count;
    this.at = at;
  }

  private bit(): number {
    if (this.count < 1) this.fill();
    this.count--;
    return (this.bits >>> this.count) & 1;
  }

  /** The next Huffman symbol (after `fill`). */
  private symbol(t: HuffmanTable): number {
    const e = t.fast[(this.bits >>> (this.count - FAST_BITS)) & ((1 << FAST_BITS) - 1)];
    if (e) {
      this.count -= e >> 8;
      return e & 255;
    }
    const w = (this.bits >>> (this.count - 16)) & 0xffff;
    let len = FAST_BITS + 1;
    while (len <= 16 && w >= t.limit[len]) len++;
    if (len > 16) {
      // no such code: damaged data; read on as a zero
      this.count -= 16;
      return 0;
    }
    this.count -= len;
    return t.symbols[(w >> (16 - len)) + t.delta[len]] ?? 0;
  }

  /** The next `n` bits (at most 16). */
  private take(n: number): number {
    if (this.count < n) this.fill();
    this.count -= n;
    return (this.bits >>> this.count) & ((1 << n) - 1);
  }

  /** A signed value of `n` bits (T.81 "extend"). */
  private signed(n: number): number {
    const v = this.take(n);
    return v < 1 << (n - 1) ? v - (1 << n) + 1 : v;
  }

  /**
   * Decodes a block of a sequential scan into `block` (dequantized, natural order) and returns its DC
   * value. (The bit reader is written out here: this is where a picture's decoding time goes.)
   */
  private sequentialBlock(dc: HuffmanTable, ac: HuffmanTable, q: Int32Array, pred: number): number {
    const out = this.block;
    out.fill(0);
    this.fill();
    const s = this.symbol(dc);
    if (s) pred += this.signed(s);
    out[0] = pred * q[0];
    const d = this.clean!;
    const end = this.end;
    const fast = ac.fast;
    let { bits, count, at } = this;
    for (let k = 1; k < 64; k++) {
      while (count <= 24) {
        if (at < end) bits = (bits << 8) | d[at++];
        else {
          bits <<= 8;
          this.padding++;
        }
        count += 8;
      }
      let rs = fast[(bits >>> (count - FAST_BITS)) & ((1 << FAST_BITS) - 1)];
      if (rs) {
        count -= rs >> 8;
        rs &= 255;
      } else {
        this.bits = bits;
        this.count = count;
        rs = this.symbol(ac);
        count = this.count;
      }
      const n = rs & 15;
      if (!n) {
        if (rs !== 0xf0) break;
        k += 15;
        continue;
      }
      k += rs >> 4;
      if (k > 63) break;
      while (count < n) {
        if (at < end) bits = (bits << 8) | d[at++];
        else {
          bits <<= 8;
          this.padding++;
        }
        count += 8;
      }
      count -= n;
      const v = (bits >>> count) & ((1 << n) - 1);
      out[ZIGZAG[k]] = (v < 1 << (n - 1) ? v - (1 << n) + 1 : v) * q[k];
    }
    this.bits = bits;
    this.count = count;
    this.at = at;
    return pred;
  }

  /** Progressive: the first bits of a band of coefficients of the block at `o`. */
  private firstBand(t: HuffmanTable, coef: Int16Array, o: number, ss: number, se: number, al: number): void {
    if (this.eobRun > 0) {
      this.eobRun--;
      return;
    }
    for (let k = ss; k <= se; k++) {
      this.fill();
      const rs = this.symbol(t);
      const r = rs >> 4;
      const n = rs & 15;
      if (n) {
        k += r;
        const v = this.signed(n);
        if (k > 63) break;
        coef[o + ZIGZAG[k]] = v << al;
      } else if (r === 15) k += 15;
      else {
        this.eobRun = (1 << r) - 1;
        if (r) this.eobRun += this.take(r);
        break;
      }
    }
  }

  /** Progressive: one more bit of a band of coefficients of the block at `o`. */
  private refineBand(t: HuffmanTable, coef: Int16Array, o: number, ss: number, se: number, al: number): void {
    const plus = 1 << al;
    const minus = -1 << al;
    let k = ss;
    if (this.eobRun === 0) {
      for (; k <= se; k++) {
        this.fill();
        const rs = this.symbol(t);
        let r = rs >> 4;
        let value = 0;
        if (rs & 15) value = this.bit() ? plus : minus;
        else if (r !== 15) {
          this.eobRun = 1 << r;
          if (r) this.eobRun += this.take(r);
          break;
        }
        // skips r coefficients that are still zero; those that are not get their next bit
        for (; k <= se; k++) {
          const p = o + ZIGZAG[k];
          const c = coef[p];
          if (c !== 0) {
            if (this.bit() && (c & plus) === 0) coef[p] = c + (c >= 0 ? plus : minus);
          } else if (r-- === 0) break;
        }
        if (value && k <= se) coef[o + ZIGZAG[k]] = value;
      }
    }
    if (this.eobRun > 0) {
      for (; k <= se; k++) {
        const p = o + ZIGZAG[k];
        const c = coef[p];
        if (c !== 0 && this.bit() && (c & plus) === 0) coef[p] = c + (c >= 0 ? plus : minus);
      }
      this.eobRun--;
    }
  }

  /** Progressive: turns a component's coefficients into samples. */
  private reconstruct(c: Component): void {
    const block = this.block;
    const coef = c.coef!;
    // natural order, like the coefficients
    const q = new Int32Array(64);
    for (let k = 0; k < 64; k++) q[ZIGZAG[k]] = c.quant![k];
    for (let by = 0; by < c.blocksY; by++)
      for (let bx = 0; bx < c.blocksX; bx++) {
        const o = (by * c.strideX + bx) * 64;
        for (let i = 0; i < 64; i++) block[i] = coef[o + i] * q[i];
        this.inverseDCT(c.samples, by * c.strideX * 64 + bx * 8, c.strideX * 8);
      }
    c.coef = null;
  }

  /**
   * Inverse DCT of `block` into 8 × 8 samples at `o` (Loeffler, Ligtenberg and Moschytz's algorithm
   * in 13-bit fixed point, columns first, two extra bits kept between the passes).
   */
  private inverseDCT(out: Uint8Array, o: number, stride: number): void {
    const b = this.block;
    const w = this.work;
    for (let i = 0; i < 8; i++) {
      const c1 = b[i + 8];
      const c2 = b[i + 16];
      const c3 = b[i + 24];
      const c4 = b[i + 32];
      const c5 = b[i + 40];
      const c6 = b[i + 48];
      const c7 = b[i + 56];
      if ((c1 | c2 | c3 | c4 | c5 | c6 | c7) === 0) {
        const v = b[i] << 2;
        w[i] = w[i + 8] = w[i + 16] = w[i + 24] = w[i + 32] = w[i + 40] = w[i + 48] = w[i + 56] = v;
        continue;
      }
      const e = (c2 + c6) * 4433;
      const e2 = e - c6 * 15137;
      const e3 = e + c2 * 6270;
      const s0 = (b[i] + c4) * 8192;
      const s1 = (b[i] - c4) * 8192;
      const a0 = s0 + e3 + 1024;
      const a3 = s0 - e3 + 1024;
      const a1 = s1 + e2 + 1024;
      const a2 = s1 - e2 + 1024;
      const z5 = (c7 + c3 + c5 + c1) * 9633;
      const z3 = z5 - (c7 + c3) * 16069;
      const z4 = z5 - (c5 + c1) * 3196;
      const z1 = (c7 + c1) * -7373;
      const z2 = (c5 + c3) * -20995;
      const t0 = c7 * 2446 + z1 + z3;
      const t1 = c5 * 16819 + z2 + z4;
      const t2 = c3 * 25172 + z2 + z3;
      const t3 = c1 * 12299 + z1 + z4;
      w[i] = (a0 + t3) >> 11;
      w[i + 56] = (a0 - t3) >> 11;
      w[i + 8] = (a1 + t2) >> 11;
      w[i + 48] = (a1 - t2) >> 11;
      w[i + 16] = (a2 + t1) >> 11;
      w[i + 40] = (a2 - t1) >> 11;
      w[i + 24] = (a3 + t0) >> 11;
      w[i + 32] = (a3 - t0) >> 11;
    }
    // (the rounding of the last shift and the samples' offset of 128 in one)
    const round = (1 << 17) + (128 << 18);
    for (let i = 0; i < 64; i += 8, o += stride) {
      const c0 = w[i];
      const c1 = w[i + 1];
      const c2 = w[i + 2];
      const c3 = w[i + 3];
      const c4 = w[i + 4];
      const c5 = w[i + 5];
      const c6 = w[i + 6];
      const c7 = w[i + 7];
      const e = (c2 + c6) * 4433;
      const e2 = e - c6 * 15137;
      const e3 = e + c2 * 6270;
      const s0 = (c0 + c4) * 8192 + round;
      const s1 = (c0 - c4) * 8192 + round;
      const a0 = s0 + e3;
      const a3 = s0 - e3;
      const a1 = s1 + e2;
      const a2 = s1 - e2;
      const z5 = (c7 + c3 + c5 + c1) * 9633;
      const z3 = z5 - (c7 + c3) * 16069;
      const z4 = z5 - (c5 + c1) * 3196;
      const z1 = (c7 + c1) * -7373;
      const z2 = (c5 + c3) * -20995;
      const t0 = c7 * 2446 + z1 + z3;
      const t1 = c5 * 16819 + z2 + z4;
      const t2 = c3 * 25172 + z2 + z3;
      const t3 = c1 * 12299 + z1 + z4;
      out[o] = clampByte((a0 + t3) >> 18);
      out[o + 7] = clampByte((a0 - t3) >> 18);
      out[o + 1] = clampByte((a1 + t2) >> 18);
      out[o + 6] = clampByte((a1 - t2) >> 18);
      out[o + 2] = clampByte((a2 + t1) >> 18);
      out[o + 5] = clampByte((a2 - t1) >> 18);
      out[o + 3] = clampByte((a3 + t0) >> 18);
      out[o + 4] = clampByte((a3 - t0) >> 18);
    }
  }

  // -------------------------------------------------------------------- picture

  /** Row `y` of a component at the picture's resolution (at least `width` samples). */
  private upsampledRow(c: Component, y: number, out: Uint8Array): Uint8Array {
    const ex = this.maxH / c.h;
    const ey = this.maxV / c.v;
    const s = c.samples;
    const stride = c.strideX * 8;
    if (ex === 1 && ey === 1) return s.subarray(y * stride, y * stride + stride);
    const row = (y / ey) | 0;
    const w = c.width;
    // the row's nearer neighbour above or below (triangle filter; the picture's edge repeats)
    const other = Math.min(c.height - 1, Math.max(0, y % 2 ? row + 1 : row - 1));
    const p = row * stride;
    const n = other * stride;
    if (ex === 1 && ey === 2) {
      const bias = y % 2 ? 2 : 1;
      for (let x = 0; x < w; x++) out[x] = (s[p + x] * 3 + s[n + x] + bias) >> 2;
    } else if (ex === 2 && ey === 1 && w > 2) {
      out[0] = s[p];
      out[1] = (s[p] * 3 + s[p + 1] + 2) >> 2;
      for (let x = 1; x < w - 1; x++) {
        const v = s[p + x] * 3;
        out[x * 2] = (v + s[p + x - 1] + 1) >> 2;
        out[x * 2 + 1] = (v + s[p + x + 1] + 2) >> 2;
      }
      out[w * 2 - 2] = (s[p + w - 1] * 3 + s[p + w - 2] + 1) >> 2;
      out[w * 2 - 1] = s[p + w - 1];
    } else if (ex === 2 && ey === 2 && w > 2) {
      let last = s[p] * 3 + s[n];
      let cur = last;
      let next = s[p + 1] * 3 + s[n + 1];
      out[0] = (cur * 4 + 8) >> 4;
      out[1] = (cur * 3 + next + 7) >> 4;
      for (let x = 1; x < w - 1; x++) {
        last = cur;
        cur = next;
        next = s[p + x + 1] * 3 + s[n + x + 1];
        out[x * 2] = (cur * 3 + last + 8) >> 4;
        out[x * 2 + 1] = (cur * 3 + next + 7) >> 4;
      }
      out[w * 2 - 2] = (next * 3 + cur + 8) >> 4;
      out[w * 2 - 1] = (next * 4 + 7) >> 4;
    } else for (let x = 0; x < w; x++) out.fill(s[p + x], x * ex, x * ex + ex);
    return out;
  }

  /** The finished picture: chroma at full resolution, RGB, upright. */
  private picture(): JpegImage {
    const { width, height, comps } = this;
    const data = new Uint8ClampedArray(width * height * 4);
    const px = new Uint32Array(data.buffer);
    // where pixel (x, y) of the file goes in the upright picture: start, step per pixel, step per row
    const o = this.orientation;
    const turned = o > 4;
    const W = turned ? height : width;
    const H = turned ? width : height;
    const last = W * H - 1;
    const [start, dx, dy] = [
      [0, 1, W],
      [W - 1, -1, W],
      [last, -1, -W],
      [W * (H - 1), 1, -W],
      [0, W, 1],
      [W - 1, W, -1],
      [last, -W, -1],
      [W * (H - 1), -W, 1],
    ][o - 1];
    // little-endian machines have red in the lowest byte of a pixel's 32 bits
    const little = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;
    const shift = little ? [0, 8, 16, 24] : [24, 16, 8, 0];
    const [sr, sg, sb, sa] = shift;
    const opaque = 255 << sa;
    const buf = comps.map((c) => new Uint8Array(c.width * (this.maxH / c.h) + 8));
    if (comps.length === 1) {
      const c = comps[0];
      const stride = c.strideX * 8;
      for (let y = 0; y < height; y++)
        for (let x = 0, q = start + y * dy; x < width; x++, q += dx) {
          const v = c.samples[y * stride + x];
          px[q] = (v << sr) | (v << sg) | (v << sb) | opaque;
        }
      return { width: W, height: H, data };
    }
    const [r, g, b] = comps.map((c) => c.id);
    const rgb = this.jfif ? false : this.adobe >= 0 ? this.adobe === 0 : r === 82 && g === 71 && b === 66;
    for (let y = 0; y < height; y++) {
      const a = this.upsampledRow(comps[0], y, buf[0]);
      const cb = this.upsampledRow(comps[1], y, buf[1]);
      const cr = this.upsampledRow(comps[2], y, buf[2]);
      let q = start + y * dy;
      if (rgb)
        for (let x = 0; x < width; x++, q += dx)
          px[q] = (a[x] << sr) | (cb[x] << sg) | (cr[x] << sb) | opaque;
      else
        for (let x = 0; x < width; x++, q += dx) {
          const l = a[x];
          px[q] =
            (clampByte(l + CR_R[cr[x]]) << sr) |
            (clampByte(l + ((CB_G[cb[x]] + CR_G[cr[x]]) >> 16)) << sg) |
            (clampByte(l + CB_B[cb[x]]) << sb) |
            opaque;
        }
    }
    return { width: W, height: H, data };
  }
}

function clampByte(v: number): number {
  return v < 0 ? 0 : v > 255 ? 255 : v;
}

/** JFIF's YCbCr → RGB in 16-bit fixed point, by chroma sample. */
const fixed = (v: number) => Math.floor(v * 65536 + 0.5);
const chroma = (f: (c: number) => number) => Int32Array.from({ length: 256 }, (_, i) => f(i - 128));
const CR_R = chroma((c) => (fixed(1.402) * c + 32768) >> 16);
const CB_B = chroma((c) => (fixed(1.772) * c + 32768) >> 16);
const CR_G = chroma((c) => -fixed(0.71414) * c);
const CB_G = chroma((c) => -fixed(0.34414) * c + 32768);
