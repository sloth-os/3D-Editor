/*
 * PIZ, the packing most libraries of environment pictures use for OpenEXR: the 16-bit numbers that occur
 * are counted through, spread by a wavelet over the plane of each channel, and written with Huffman's
 * codes. The format is described by the OpenEXR project ("Technical Introduction", wavelet compression).
 * Only reading; every place is checked against the end of the data.
 */

interface PizChannel {
  /** Bytes of a value: 2 or 4. */
  bytes: number;
}

const bad = (what: string): Error => new Error(`the OpenEXR file is damaged: ${what}`);

/** Symbols there can be: the 16-bit numbers, and one that repeats the last. */
const SYMBOLS = 65537;
const MAX_LENGTH = 58;
/** Codes up to this length are found with one look. */
const QUICK = 12;
/** Longer codes occur only among billions of numbers. */
const LONGEST = 32;
const SHORT_RUN = 59;
const LONG_RUN = 63;

/** Bits from the highest of each byte on. */
class Bits {
  private hold = 0;
  private count = 0;

  constructor(
    private readonly b: Uint8Array,
    public at: number,
  ) {}

  read(n: number): number {
    while (this.count < n) {
      if (this.at >= this.b.length) throw bad('its codes are cut off');
      this.hold = ((this.hold << 8) | this.b[this.at++]) & 0xffffff;
      this.count += 8;
    }
    this.count -= n;
    return (this.hold >>> this.count) & ((1 << n) - 1);
  }
}

/** The numbers of a block, by Huffman's codes: `count` of them. */
function huffman(b: Uint8Array, count: number): Uint16Array {
  if (b.length < 20) throw bad('its codes are cut off');
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const first = view.getUint32(0, true);
  const last = view.getUint32(4, true);
  const bitCount = view.getUint32(12, true);
  if (first >= SYMBOLS || last >= SYMBOLS) throw bad('its codes name no numbers');
  // the length of every code, runs of zeros shortened
  const lengths = new Uint8Array(SYMBOLS);
  const table = new Bits(b, 20);
  for (let s = first; s <= last; s++) {
    const l = table.read(6);
    if (l < SHORT_RUN) {
      lengths[s] = l;
      continue;
    }
    const zeros = l === LONG_RUN ? table.read(8) + LONG_RUN - SHORT_RUN + 2 : l - SHORT_RUN + 2;
    if (s + zeros > last + 1) throw bad('its codes name no numbers');
    s += zeros - 1;
  }
  // codes of one length follow each other, the longest begin with zeros
  const many = new Uint32Array(MAX_LENGTH + 2);
  for (let s = first; s <= last; s++) if (lengths[s]) many[lengths[s]]++;
  const base = new Float64Array(MAX_LENGTH + 1);
  for (let l = MAX_LENGTH, c = 0; l > 0; l--) {
    base[l] = c;
    c = Math.floor((c + many[l]) / 2);
    if (l > LONGEST && many[l]) throw new Error('the codes of the OpenEXR file are longer than is read');
  }
  const from = new Uint32Array(MAX_LENGTH + 2);
  for (let l = 1; l <= MAX_LENGTH; l++) from[l + 1] = from[l] + many[l];
  const place = from.slice();
  const symbols = new Uint32Array(from[MAX_LENGTH + 1]);
  for (let s = first; s <= last; s++) if (lengths[s]) symbols[place[lengths[s]]++] = s;
  // what the next bits say at once: the symbol × 64 + the length of its code
  const quick = new Uint32Array(1 << QUICK);
  for (let l = 1; l <= QUICK; l++)
    for (let i = 0; i < many[l]; i++) {
      const code = (base[l] + i) * 2 ** (QUICK - l);
      quick.fill(symbols[from[l] + i] * 64 + l, code, code + 2 ** (QUICK - l));
    }

  const out = new Uint16Array(count);
  let n = 0;
  let at = table.at;
  // bits left that belong to the codes, and the next of them (as many as `held`, the highest first)
  let left = bitCount;
  let hold = 0;
  let held = 0;
  const more = () => {
    while (held <= 24 && at < b.length) {
      hold = (hold | (b[at++] << (24 - held))) >>> 0;
      held += 8;
    }
  };
  const drop = (bits: number) => {
    if (bits > held || bits > left) throw bad('its codes are cut off');
    hold = bits === 32 ? 0 : (hold << bits) >>> 0;
    held -= bits;
    left -= bits;
  };
  while (n < count) {
    if (left <= 0) throw bad('a block is shorter than its lines');
    more();
    const q = quick[hold >>> (32 - QUICK)];
    let symbol: number;
    if (q) {
      symbol = q >>> 6;
      drop(q & 63);
    } else {
      // bit by bit: the first length whose codes reach up to what is there
      let code = 0;
      let l = 0;
      for (;;) {
        if (++l > LONGEST) throw bad('a code that means nothing');
        more();
        code = code * 2 + (hold >>> 31);
        drop(1);
        if (many[l] && code >= base[l] && code - base[l] < many[l]) break;
      }
      symbol = symbols[from[l] + code - base[l]];
    }
    if (symbol !== last) {
      out[n++] = symbol;
      continue;
    }
    // the last symbol repeats the number before it
    more();
    const repeat = hold >>> 24;
    drop(8);
    if (!n || n + repeat > count) throw bad('a run is longer than its block');
    out.fill(out[n - 1], n, n + repeat);
    n += repeat;
  }
  return out;
}

/** Undoes the wavelet of a plane of `nx` × `ny` numbers, `ox` and `oy` apart, none above `most`. */
function unwave(a: Uint16Array, start: number, nx: number, ox: number, ny: number, oy: number, most: number) {
  const small = most < 1 << 14;
  // of a mean and a difference, the two numbers
  let p = 0;
  let q = 0;
  const pair = (l: number, h: number) => {
    if (small) {
      const hi = (h << 16) >> 16;
      const v = ((l << 16) >> 16) + (hi & 1) + (hi >> 1);
      p = v & 0xffff;
      q = (v - hi) & 0xffff;
    } else {
      q = (l - (h >> 1)) & 0xffff;
      p = (h + q - 0x8000) & 0xffff;
    }
  };
  const n = Math.min(nx, ny);
  let step = 1;
  while (step <= n) step *= 2;
  step /= 2;
  for (let twice = step, half = step / 2; half >= 1; twice = half, half /= 2) {
    const right = ox * half;
    const down = oy * half;
    let y = 0;
    for (; y <= ny - twice; y += twice) {
      let i = start + y * oy;
      let x = 0;
      for (; x <= nx - twice; x += twice, i += ox * twice) {
        pair(a[i], a[i + down]);
        const top = p;
        const bottom = q;
        pair(a[i + right], a[i + down + right]);
        const bottomRight = q;
        pair(top, p);
        a[i] = p;
        a[i + right] = q;
        pair(bottom, bottomRight);
        a[i + down] = p;
        a[i + down + right] = q;
      }
      if (nx & half) {
        pair(a[i], a[i + down]);
        a[i] = p;
        a[i + down] = q;
      }
    }
    if (ny & half)
      for (let x = 0, i = start + y * oy; x <= nx - twice; x += twice, i += ox * twice) {
        pair(a[i], a[i + right]);
        a[i] = p;
        a[i + right] = q;
      }
  }
}

/** The bytes of a block's lines, as a file without packing has them. */
export function unpackPiz(
  b: Uint8Array,
  channels: readonly PizChannel[],
  width: number,
  lines: number,
): Uint8Array {
  const shorts = (channels.reduce((n, c) => n + c.bytes, 0) / 2) * width * lines;
  if (b.length < 8) throw bad('a block is cut off');
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  // which numbers occur: a bit for each, without the zeros before and after
  const low = view.getUint16(0, true);
  const high = view.getUint16(2, true);
  let at = 4;
  const numbers = new Uint16Array(65536);
  let most = 0;
  if (high >= 8192) throw bad('its numbers');
  const some = low <= high ? high - low + 1 : 0;
  if (at + some + 4 > b.length) throw bad('a block is cut off');
  for (let i = 1; i < 65536; i++) {
    const byte = i >> 3;
    if (byte >= low && byte <= high && b[at + byte - low] & (1 << (i & 7))) numbers[++most] = i;
  }
  at += some;
  const length = view.getInt32(at, true);
  at += 4;
  if (length < 0 || at + length > b.length) throw bad('a block is cut off');
  const a = huffman(b.subarray(at, at + length), shorts);
  let plane = 0;
  for (const c of channels) {
    const size = c.bytes / 2;
    for (let k = 0; k < size; k++) unwave(a, plane + k, width, size, lines, width * size, most);
    plane += width * lines * size;
  }
  const out = new Uint8Array(shorts * 2);
  let o = 0;
  for (let y = 0; y < lines; y++) {
    let start = 0;
    for (const c of channels) {
      const row = (width * c.bytes) / 2;
      for (let i = start + y * row, end = i + row; i < end; i++) {
        const v = numbers[a[i]];
        out[o++] = v;
        out[o++] = v >> 8;
      }
      start += row * lines;
    }
  }
  return out;
}
