import type { PNGImage } from '../render/png';

/*
 * Writes baseline JPEG files (4:4:4, the standard's Huffman tables): the form in which generated textures are
 * kept in a project, a fifth of the size of a PNG. Integer arithmetic after the cosine table.
 */

const ZIGZAG = [
  0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5, 12, 19, 26, 33, 40, 48, 41, 34, 27, 20, 13, 6, 7,
  14, 21, 28, 35, 42, 49, 56, 57, 50, 43, 36, 29, 22, 15, 23, 30, 37, 44, 51, 58, 59, 52, 45, 38, 31, 39, 46,
  53, 60, 61, 54, 47, 55, 62, 63,
];
const LUMA_STEPS = [
  16, 11, 10, 16, 24, 40, 51, 61, 12, 12, 14, 19, 26, 58, 60, 55, 14, 13, 16, 24, 40, 57, 69, 56, 14, 17, 22,
  29, 51, 87, 80, 62, 18, 22, 37, 56, 68, 109, 103, 77, 24, 35, 55, 64, 81, 104, 113, 92, 49, 64, 78, 87, 103,
  121, 120, 101, 72, 92, 95, 98, 112, 100, 103, 99,
];
const CHROMA_STEPS = [
  17, 18, 24, 47, 99, 99, 99, 99, 18, 21, 26, 66, 99, 99, 99, 99, 24, 26, 56, 99, 99, 99, 99, 99, 47, 66, 99,
  99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99,
  99, 99, 99, 99, 99, 99, 99, 99, 99, 99,
];

interface Codes {
  /** How many codes have 1 … 16 bits, and what they stand for. */
  counts: number[];
  values: number[];
}

const DC_LUMA: Codes = {
  counts: [0, 1, 5, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0],
  values: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
};
const DC_CHROMA: Codes = {
  counts: [0, 3, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0],
  values: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
};
const hex = (s: string) => s.match(/../g)!.map((v) => Number.parseInt(v, 16));
const AC_LUMA: Codes = {
  counts: [0, 2, 1, 3, 3, 2, 4, 3, 5, 5, 4, 4, 0, 0, 1, 0x7d],
  values: hex(
    '01020300041105122131410613516107227114328191a1082342b1c11552d1f02433627282090a161718191a25262728292a3435363738393a434445464748494a535455565758595a636465666768696a737475767778797a838485868788898a92939495969798999aa2a3a4a5a6a7a8a9aab2b3b4b5b6b7b8b9bac2c3c4c5c6c7c8c9cad2d3d4d5d6d7d8d9dae1e2e3e4e5e6e7e8e9eaf1f2f3f4f5f6f7f8f9fa',
  ),
};
const AC_CHROMA: Codes = {
  counts: [0, 2, 1, 2, 4, 4, 3, 4, 7, 5, 4, 4, 0, 1, 2, 0x77],
  values: hex(
    '0001020311040521310612415107617113223281081442 91a1b1c109233352f0156272d10a162434e125f11718191a262728292a35363738393a434445464748494a535455565758595a636465666768696a737475767778797a82838485868788898a92939495969798999aa2a3a4a5a6a7a8a9aab2b3b4b5b6b7b8b9bac2c3c4c5c6c7c8c9cad2d3d4d5d6d7d8d9dae2e3e4e5e6e7e8e9eaf2f3f4f5f6f7f8f9fa'.replace(
      ' ',
      '',
    ),
  ),
};

/** Symbol → [code, bits]. */
function codeTable(c: Codes): { code: Uint16Array; bits: Uint8Array } {
  const code = new Uint16Array(256);
  const bits = new Uint8Array(256);
  let next = 0;
  let k = 0;
  c.counts.forEach((count, i) => {
    for (let j = 0; j < count; j++) {
      code[c.values[k]!] = next++;
      bits[c.values[k++]!] = i + 1;
    }
    next <<= 1;
  });
  return { code, bits };
}

/** Half the cosines of k·π/16. */
const HALF = Array.from({ length: 8 }, (_, k) => Math.cos((k * Math.PI) / 16) / 2);
const [, H1, H2, H3, H4, H5, H6, H7] = HALF as [
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
];

/** The cosine transform of the 8 values from `i` on with `step` between them, in place. */
function transform(b: Float64Array, i: number, step: number): void {
  const i1 = i + step;
  const i2 = i1 + step;
  const i3 = i2 + step;
  const i4 = i3 + step;
  const i5 = i4 + step;
  const i6 = i5 + step;
  const i7 = i6 + step;
  const a0 = b[i]! + b[i7]!;
  const a1 = b[i1]! + b[i6]!;
  const a2 = b[i2]! + b[i5]!;
  const a3 = b[i3]! + b[i4]!;
  const d0 = b[i]! - b[i7]!;
  const d1 = b[i1]! - b[i6]!;
  const d2 = b[i2]! - b[i5]!;
  const d3 = b[i3]! - b[i4]!;
  const e0 = a0 + a3;
  const e1 = a1 + a2;
  const f0 = a0 - a3;
  const f1 = a1 - a2;
  b[i] = (e0 + e1) * H4;
  b[i4] = (e0 - e1) * H4;
  b[i2] = f0 * H2 + f1 * H6;
  b[i6] = f0 * H6 - f1 * H2;
  b[i1] = d0 * H1 + d1 * H3 + d2 * H5 + d3 * H7;
  b[i3] = d0 * H3 - d1 * H7 - d2 * H1 - d3 * H5;
  b[i5] = d0 * H5 - d1 * H1 + d2 * H7 + d3 * H3;
  b[i7] = d0 * H7 - d1 * H5 + d2 * H3 - d3 * H1;
}

/** A JPEG file of a picture (its alpha is left out). `quality` 1 … 100. */
export function encodeJPEG(img: PNGImage, quality = 90): Uint8Array {
  const { width, height, data } = img;
  if (width < 1 || height < 1 || width > 65535 || height > 65535)
    throw new Error('JPEG pictures have 1 to 65535 pixels a side');
  const q = Math.min(100, Math.max(1, Math.round(quality)));
  const scale = q < 50 ? 5000 / q : 200 - q * 2;
  const steps = [LUMA_STEPS, CHROMA_STEPS].map((t) =>
    t.map((v) => Math.min(255, Math.max(1, Math.floor((v * scale + 50) / 100)))),
  );
  let out = new Uint8Array(Math.max(4096, (width * height) >> 1));
  let at = 0;
  const need = (n: number) => {
    if (at + n <= out.length) return;
    const more = new Uint8Array(out.length * 2 + n);
    more.set(out);
    out = more;
  };
  const put = (...v: number[]) => {
    need(v.length);
    for (const b of v) out[at++] = b;
  };
  const segment = (marker: number, body: readonly number[]) => {
    const l = body.length + 2;
    put(0xff, marker, l >> 8, l & 255, ...body);
  };
  put(0xff, 0xd8);
  segment(0xe0, [0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]);
  steps.forEach((t, i) => segment(0xdb, [i, ...ZIGZAG.map((z) => t[z]!)]));
  segment(0xc0, [
    ...[8, height >> 8, height & 255, width >> 8, width & 255, 3],
    ...[1, 0x11, 0, 2, 0x11, 1, 3, 0x11, 1],
  ]);
  const codes = [DC_LUMA, AC_LUMA, DC_CHROMA, AC_CHROMA];
  [0x00, 0x10, 0x01, 0x11].forEach((id, i) => segment(0xc4, [id, ...codes[i]!.counts, ...codes[i]!.values]));
  segment(0xda, [3, 1, 0, 2, 0x11, 3, 0x11, 0, 63, 0]);

  const tables = codes.map(codeTable);
  let acc = 0;
  let held = 0;
  const bitsOut = (value: number, count: number) => {
    acc = (acc << count) | (value & ((1 << count) - 1));
    held += count;
    while (held >= 8) {
      const b = (acc >> (held - 8)) & 255;
      out[at++] = b;
      if (b === 255) out[at++] = 0;
      held -= 8;
    }
    acc &= (1 << held) - 1;
  };
  const block = new Float64Array(64);
  const shares = steps.map((t) => Float64Array.from(t, (v) => 1 / v));
  const coded = new Int32Array(64);
  const last = [0, 0, 0];
  const size = (v: number) => 32 - Math.clz32(Math.abs(v));
  const writeBlock = (c: number) => {
    const share = shares[c ? 1 : 0]!;
    const dc = tables[c ? 2 : 0]!;
    const ac = tables[c ? 3 : 1]!;
    for (let y = 0; y < 64; y += 8) transform(block, y, 1);
    for (let x = 0; x < 8; x++) transform(block, x, 8);
    for (let k = 0; k < 64; k++) coded[k] = Math.round(block[k]! * share[k]!);
    need(1024);
    const diff = coded[0]! - last[c]!;
    last[c] = coded[0]!;
    const n = size(diff);
    bitsOut(dc.code[n]!, dc.bits[n]!);
    if (n) bitsOut(diff < 0 ? diff - 1 : diff, n);
    let zeros = 0;
    for (let k = 1; k < 64; k++) {
      const v = coded[ZIGZAG[k]!]!;
      if (!v) {
        zeros++;
        continue;
      }
      for (; zeros > 15; zeros -= 16) bitsOut(ac.code[0xf0]!, ac.bits[0xf0]!);
      const m = size(v);
      const sym = (zeros << 4) | m;
      bitsOut(ac.code[sym]!, ac.bits[sym]!);
      bitsOut(v < 0 ? v - 1 : v, m);
      zeros = 0;
    }
    if (zeros) bitsOut(ac.code[0]!, ac.bits[0]!);
  };
  for (let by = 0; by < height; by += 8)
    for (let bx = 0; bx < width; bx += 8)
      for (let c = 0; c < 3; c++) {
        for (let y = 0; y < 8; y++) {
          const row = Math.min(height - 1, by + y) * width;
          for (let x = 0; x < 8; x++) {
            const o = (row + Math.min(width - 1, bx + x)) * 4;
            const r = data[o]!;
            const g = data[o + 1]!;
            const b = data[o + 2]!;
            block[y * 8 + x] =
              c === 0
                ? ((19595 * r + 38470 * g + 7471 * b + 32768) >> 16) - 128
                : c === 1
                  ? (-11059 * r - 21709 * g + 32768 * b + 32768) >> 16
                  : (32768 * r - 27439 * g - 5329 * b + 32768) >> 16;
          }
        }
        writeBlock(c);
      }
  if (held) bitsOut(0x7f, 8 - held);
  put(0xff, 0xd9);
  return out.slice(0, at);
}
