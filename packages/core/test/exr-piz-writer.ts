/*
 * Packs blocks of OpenEXR lines with PIZ, for the tests of the reader (io/openexr-piz.ts): the numbers that
 * occur counted through, a wavelet over the plane of each channel, Huffman's codes with runs. Files made
 * with it were read alike by ffmpeg.
 */

/** Spreads a plane of numbers: the opposite of the reader's `unwave`. */
function wave(a: Uint16Array, start: number, nx: number, ox: number, ny: number, oy: number, most: number) {
  const small = most < 1 << 14;
  const pair = (x: number, y: number): [number, number] => {
    if (small) {
      const p = (x << 16) >> 16;
      const q = (y << 16) >> 16;
      return [((p + q) >> 1) & 0xffff, (p - q) & 0xffff];
    }
    const ao = (x + 0x8000) & 0xffff;
    let m = (ao + y) >> 1;
    let d = ao - y;
    if (d < 0) m = (m + 0x8000) & 0xffff;
    d &= 0xffff;
    return [m, d];
  };
  const both = (i: number, j: number) => ([a[i], a[j]] = pair(a[i], a[j]));
  for (let half = 1, twice = 2; twice <= Math.min(nx, ny); half = twice, twice *= 2) {
    const right = ox * half;
    const down = oy * half;
    let y = 0;
    for (; y <= ny - twice; y += twice) {
      let i = start + y * oy;
      let x = 0;
      for (; x <= nx - twice; x += twice, i += ox * twice) {
        both(i, i + right);
        both(i + down, i + down + right);
        both(i, i + down);
        both(i + right, i + down + right);
      }
      if (nx & half) both(i, i + down);
    }
    if (ny & half)
      for (let x = 0, i = start + y * oy; x <= nx - twice; x += twice, i += ox * twice) both(i, i + right);
  }
}

/** Lengths of Huffman's codes for symbols that occur `counts` times. */
function codeLengths(counts: Map<number, number>): Map<number, number> {
  let nodes = [...counts].map(([symbol, n]) => ({ n, symbols: [symbol] }));
  const lengths = new Map([...counts.keys()].map((s) => [s, 0]));
  while (nodes.length > 1) {
    nodes.sort((x, y) => x.n - y.n || x.symbols[0] - y.symbols[0]);
    const [p, q] = nodes;
    const symbols = [...p.symbols, ...q.symbols];
    for (const s of symbols) lengths.set(s, lengths.get(s)! + 1);
    nodes = [{ n: p.n + q.n, symbols }, ...nodes.slice(2)];
  }
  return lengths;
}

class BitWriter {
  readonly bytes: number[] = [];
  private hold = 0;
  private held = 0;
  count = 0;

  put(value: number, bits: number): void {
    for (let i = bits - 1; i >= 0; i--) {
      this.hold = (this.hold << 1) | (Math.floor(value / 2 ** i) & 1);
      this.count++;
      if (++this.held === 8) this.flush();
    }
  }

  flush(): void {
    if (this.held) this.bytes.push((this.hold << (8 - this.held)) & 255);
    this.hold = this.held = 0;
  }
}

function huffman(a: Uint16Array): number[] {
  // equal numbers after one another become a run: [number, how often it comes again]
  const runs: [number, number][] = [];
  for (const v of a) {
    const last = runs[runs.length - 1];
    if (last && last[0] === v && last[1] < 255) last[1]++;
    else runs.push([v, 0]);
  }
  const counts = new Map<number, number>();
  const count = (s: number, n: number) => counts.set(s, (counts.get(s) ?? 0) + n);
  const first = a.reduce((m, v) => Math.min(m, v), 65536);
  const repeat = a.reduce((m, v) => Math.max(m, v), 0) + 1;
  count(repeat, 1);
  for (const [v, n] of runs) {
    count(v, n > 4 ? 1 : n + 1);
    if (n > 4) count(repeat, 1);
  }
  const lengths = codeLengths(counts);
  const many = new Array<number>(60).fill(0);
  for (const l of lengths.values()) many[l]++;
  const next = new Array<number>(60).fill(0);
  for (let l = 58, c = 0; l > 0; l--) {
    next[l] = c;
    c = Math.floor((c + many[l]) / 2);
  }
  const table = new BitWriter();
  const codes = new Map<number, [number, number]>();
  for (let s = first; s <= repeat;) {
    const l = lengths.get(s) ?? 0;
    if (l) {
      codes.set(s, [next[l]++, l]);
      table.put(l, 6);
      s++;
      continue;
    }
    let zeros = 0;
    while (s + zeros <= repeat && !lengths.get(s + zeros) && zeros < 255 + 6) zeros++;
    if (zeros >= 6) {
      table.put(63, 6);
      table.put(zeros - 6, 8);
    } else table.put(zeros >= 2 ? 59 + zeros - 2 : 0, 6);
    s += zeros;
  }
  table.flush();
  const data = new BitWriter();
  const put = (s: number) => data.put(...codes.get(s)!);
  for (const [v, n] of runs) {
    put(v);
    if (n > 4) {
      put(repeat);
      data.put(n, 8);
    } else for (let i = 0; i < n; i++) put(v);
  }
  const bits = data.count;
  data.flush();
  const head = new Uint8Array(20);
  const view = new DataView(head.buffer);
  [first, repeat, table.bytes.length, bits].forEach((v, i) => view.setUint32(4 * i, v, true));
  return [...head, ...table.bytes, ...data.bytes];
}

/**
 * Packs the bytes of a block (`lines` lines, in each the channels one after the other, `sizes` bytes a
 * value). `every` declares all 65,536 numbers as used, as if the block were a large one.
 */
export function packPiz(
  raw: Uint8Array,
  sizes: readonly number[],
  width: number,
  lines: number,
  every = false,
): Uint8Array {
  const values = new Uint16Array(raw.length / 2);
  let at = 0;
  let plane = 0;
  const planes = sizes.map((size) => {
    const start = plane;
    plane += (width * lines * size) / 2;
    return start;
  });
  for (let y = 0; y < lines; y++)
    sizes.forEach((size, c) => {
      const row = (width * size) / 2;
      for (let x = 0; x < row; x++, at += 2) values[planes[c] + y * row + x] = raw[at] | (raw[at + 1] << 8);
    });
  const used = new Uint8Array(65536).fill(every ? 1 : 0);
  for (const v of values) used[v] = 1;
  const index = new Uint16Array(65536);
  const bitmap = new Uint8Array(8192);
  let most = 0;
  for (let v = 1; v < 65536; v++)
    if (used[v]) {
      index[v] = ++most;
      bitmap[v >> 3] |= 1 << (v & 7);
    }
  const low = bitmap.findIndex((b) => b > 0);
  const high = bitmap.findLastIndex((b) => b > 0);
  const a = values.map((v) => index[v]);
  sizes.forEach((size, c) => {
    for (let k = 0; k < size / 2; k++)
      wave(a, planes[c] + k, width, size / 2, lines, (width * size) / 2, most);
  });
  const codes = huffman(a);
  const head = new Uint8Array(4);
  const some = low < 0 ? new Uint8Array(0) : bitmap.subarray(low, high + 1);
  new DataView(head.buffer).setUint16(0, low < 0 ? 8191 : low, true);
  new DataView(head.buffer).setUint16(2, low < 0 ? 0 : high, true);
  const length = new Uint8Array(4);
  new DataView(length.buffer).setInt32(0, codes.length, true);
  return Uint8Array.from([...head, ...some, ...length, ...codes]);
}
