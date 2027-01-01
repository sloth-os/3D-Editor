import { zlibSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import {
  decodeOpenEXR,
  decodeRadiance,
  encodeOpenEXR,
  encodeRadiance,
  isOpenEXR,
  openEXRInfo,
  radianceFromOpenEXR,
  type ExrImage,
} from '../src';
import { halfBits } from '../src/io/openexr';
import { packPiz } from './exr-piz-writer';

const valueOf = (h: number): number => {
  const e = (h >> 10) & 31;
  const m = h & 1023;
  return (h & 0x8000 ? -1 : 1) * (e ? (1024 + m) * 2 ** (e - 25) : m * 2 ** -24);
};
const asHalf = (v: number): number => valueOf(halfBits(v));

/** A picture with every kind of channel: colours in one array, a depth, whole numbers. */
function sample(width: number, height: number): ExrImage & { light: Float32Array; depth: Float32Array } {
  const n = width * height;
  const light = new Float32Array(n * 4);
  for (let i = 0; i < n; i++) {
    const x = i % width;
    const flat = x > width / 2 && i < n / 2;
    light[i * 4] = flat ? 0.25 : Math.sin(i / 7) + 1.2;
    light[i * 4 + 1] = flat ? 0.5 : (i % 13) / 3;
    light[i * 4 + 2] = i % 41 ? (x * x) / 90 : 4000;
    light[i * 4 + 3] = 1;
  }
  const depth = Float32Array.from({ length: n }, (_, i) => (i % 9 ? 1 + i * 0.37 : 1e10));
  return {
    width,
    height,
    light,
    depth,
    channels: [
      ...['R', 'G', 'B', 'A'].map((name, offset) => ({
        name,
        type: 'HALF' as const,
        data: light,
        stride: 4,
        offset,
      })),
      { name: 'Z', type: 'FLOAT', data: depth },
      { name: 'id.n', type: 'UINT', data: Uint32Array.from({ length: n }, (_, i) => i * 70001) },
    ],
  };
}

const SIZES: Record<string, number> = { HALF: 2, FLOAT: 4, UINT: 4 };
const NUMBER: Record<string, number> = { NONE: 0, RLE: 1, ZIPS: 2, PIZ: 4, PXR24: 5, DWAA: 8 };

/** The file of `img` with its lines packed otherwise: `pack` gets the bytes of a block. */
function repacked(
  img: ExrImage,
  packing: string,
  lines: number,
  pack: (raw: Uint8Array, lines: number) => Uint8Array,
): Uint8Array {
  const zip = encodeOpenEXR(img);
  const text = new TextDecoder('latin1').decode(zip.subarray(0, 2000));
  const at = text.indexOf('compression\0compression\0') + 'compression\0compression\0'.length + 4;
  // the header ends where the first block of the table begins: 8 bytes that point behind the table
  const table = Number(new DataView(zip.buffer).getBigUint64(headerEnd(zip), true));
  const head = zip.slice(0, table - 8 * Math.ceil(img.height / 16));
  head[at] = NUMBER[packing];
  const names = img.channels.map((c) => c.name).sort();
  const channels = names.map((n) => img.channels.find((c) => c.name === n)!);
  const line = channels.reduce((n, c) => n + SIZES[c.type], 0) * img.width;
  const blocks: Uint8Array[] = [];
  for (let y = 0; y < img.height; y += lines) {
    const n = Math.min(lines, img.height - y);
    const raw = new Uint8Array(line * n);
    const v = new DataView(raw.buffer);
    let o = 0;
    for (let k = y; k < y + n; k++)
      for (const c of channels)
        for (let x = 0; x < img.width; x++, o += SIZES[c.type]) {
          const value = c.data[(k * img.width + x) * (c.stride ?? 1) + (c.offset ?? 0)];
          if (c.type === 'HALF') v.setUint16(o, halfBits(value), true);
          else if (c.type === 'FLOAT') v.setFloat32(o, value, true);
          else v.setUint32(o, value, true);
        }
    blocks.push(pack(raw, n));
  }
  const out = new Uint8Array(blocks.reduce((n, b) => n + 16 + b.length, head.length));
  const view = new DataView(out.buffer);
  out.set(head);
  let to = head.length + 8 * blocks.length;
  blocks.forEach((b, i) => {
    view.setBigUint64(head.length + 8 * i, BigInt(to), true);
    view.setInt32(to, i * lines, true);
    view.setInt32(to + 4, b.length, true);
    out.set(b, to + 8);
    to += 8 + b.length;
  });
  return out;
}

/** Where the header of a file ends: behind the zero byte after its last attribute. */
function headerEnd(b: Uint8Array): number {
  const v = new DataView(b.buffer);
  let at = 8;
  while (b[at]) {
    for (let k = 0; k < 2; k++) at = b.indexOf(0, at) + 1;
    at += 4 + v.getInt32(at, true);
  }
  return at + 1;
}

/** Splits bytes at even and odd places and takes differences, as RLE and ZIP blocks are prepared. */
function split(raw: Uint8Array): Uint8Array {
  const high = (raw.length + 1) >> 1;
  const t = new Uint8Array(raw.length);
  raw.forEach((v, i) => (t[i & 1 ? high + (i >> 1) : i >> 1] = v));
  for (let i = t.length - 1; i > 0; i--) t[i] = t[i] - t[i - 1] + 128;
  return t;
}

function rle(t: Uint8Array): Uint8Array {
  const out: number[] = [];
  for (let i = 0; i < t.length;) {
    let n = 1;
    while (n < 128 && t[i + n] === t[i]) n++;
    if (n > 2) out.push(n - 1, t[i]);
    else {
      n = Math.min(100, t.length - i);
      out.push(256 - n, ...t.subarray(i, i + n));
    }
    i += n;
  }
  return Uint8Array.from(out);
}

function expectSame(file: Uint8Array, img: ReturnType<typeof sample>, close = 0): void {
  const got = decodeOpenEXR(file);
  expect([got.width, got.height]).toEqual([img.width, img.height]);
  const n = img.width * img.height;
  let wrong = 0;
  for (let i = 0; i < n; i++) {
    ['R', 'G', 'B', 'A'].forEach((c, k) => {
      if (got.channels[c][i] !== asHalf(img.light[i * 4 + k])) wrong++;
    });
    if (Math.abs(got.channels.Z[i] - img.depth[i]) > close * img.depth[i]) wrong++;
    if (got.channels['id.n'][i] !== Math.fround(i * 70001)) wrong++;
  }
  expect(wrong).toBe(0);
}

describe('16-bit floats', () => {
  it('keep every number they have', () => {
    let wrong = 0;
    for (let h = 0; h < 65536; h++) if (((h >> 10) & 31) !== 31 && halfBits(valueOf(h)) !== h) wrong++;
    // (−0 counts as itself: Math.fround keeps its sign)
    expect(wrong).toBe(0);
  });

  it('take the nearest, the even one of two, and the largest for what is larger', () => {
    expect(halfBits(1)).toBe(0x3c00);
    expect(halfBits(1 + 2 ** -11)).toBe(0x3c00);
    expect(halfBits(1 + 3 * 2 ** -11)).toBe(0x3c02);
    expect(halfBits(1 + 2 ** -11 + 2 ** -20)).toBe(0x3c01);
    expect(halfBits(2 ** -25)).toBe(0);
    expect(halfBits(1.5 * 2 ** -25)).toBe(1);
    expect([65504, 65520, 1e20, Infinity].map(halfBits)).toEqual([0x7bff, 0x7bff, 0x7bff, 0x7bff]);
    expect([-2, -Infinity].map(halfBits)).toEqual([0xc000, 0xfbff]);
    expect(halfBits(NaN)).toBe(0x7e00);
  });
});

describe('writing', () => {
  it.each([
    [101, 37],
    [16, 16],
    [1, 1],
    [3, 49],
  ])('a picture of %i × %i pixels comes back as it was', (w, h) => {
    expectSame(encodeOpenEXR(sample(w, h)), sample(w, h));
  });

  it('has what every reader looks for, and the attributes given', () => {
    const view = Array.from({ length: 16 }, (_, i) => i / 4);
    const file = encodeOpenEXR({
      ...sample(20, 20),
      attributes: {
        owner: { type: 'string', value: 'Zoë' },
        framesPerSecond: { type: 'rational', value: [24000, 1001] },
        worldToCamera: { type: 'm44f', value: view },
        focus: { type: 'float', value: 2.5 },
        shot: { type: 'int', value: -7 },
      },
    });
    expect([...file.subarray(0, 8)]).toEqual([0x76, 0x2f, 0x31, 0x01, 2, 0, 0, 0]);
    const { names, attributes } = decodeOpenEXR(file);
    expect(names).toEqual(['A', 'B', 'G', 'R', 'Z', 'id.n']);
    expect(attributes).toMatchObject({
      owner: 'Zoë',
      framesPerSecond: [24000, 1001],
      worldToCamera: view,
      focus: 2.5,
      shot: -7,
      pixelAspectRatio: 1,
    });
    expect(openEXRInfo(file)).toEqual({ width: 20, height: 20, names });
  });

  it('says in its version when a name is long', () => {
    const name = `${'a'.repeat(40)}.R`;
    const file = encodeOpenEXR({
      width: 2,
      height: 1,
      channels: [{ name, type: 'HALF', data: [1, 2] }],
    });
    expect(new DataView(file.buffer).getUint32(4, true)).toBe(2 | 0x400);
    expect([...decodeOpenEXR(file).channels[name]]).toEqual([1, 2]);
  });

  it('keeps a block as it is when packing makes it larger, and takes the packer of the host', () => {
    const img = sample(64, 40);
    const plain = encodeOpenEXR(img, { deflate: (b) => new Uint8Array(b.length + 1) });
    expectSame(plain, img);
    let blocks = 0;
    const packed = encodeOpenEXR(img, { deflate: (b) => (blocks++, zlibSync(b, { level: 9 })) });
    expect(blocks).toBe(3);
    expect(packed.length).toBeLessThan(plain.length);
    expectSame(packed, img);
  });

  it('looks numbers up in a table', () => {
    const file = encodeOpenEXR({
      width: 3,
      height: 1,
      channels: [
        { name: 'id.r', type: 'FLOAT', data: [2, 0, 1], table: [0, 1.5, -3e9] },
        {
          name: 'id.g',
          type: 'HALF',
          data: [9, 1, 9, 2, 9, 0],
          stride: 2,
          offset: 1,
          table: [0, 0.25, 0.75],
        },
        { name: 'id.n', type: 'UINT', data: [0, 1, 1], table: [7, 4e9] },
      ],
    });
    const { channels } = decodeOpenEXR(file);
    expect([...channels['id.r']]).toEqual([-3e9, 0, 1.5]);
    expect([...channels['id.g']]).toEqual([0.25, 0.75, 0]);
    expect([...channels['id.n']]).toEqual([7, 4e9, 4e9]);
  });

  it('refuses what is no picture', () => {
    const c = { name: 'R', type: 'HALF' as const, data: [1, 2, 3, 4] };
    expect(() => encodeOpenEXR({ width: 0, height: 4, channels: [c] })).toThrow(/0 × 4/);
    expect(() => encodeOpenEXR({ width: 2, height: 2, channels: [] })).toThrow(/needs a channel/);
    expect(() => encodeOpenEXR({ width: 2, height: 2, channels: [c, c] })).toThrow(/Two .* 'R'/);
    expect(() => encodeOpenEXR({ width: 3, height: 2, channels: [c] })).toThrow(/too few/);
  });
});

describe('reading', () => {
  const img = sample(37, 45);
  const sizes = ['A', 'B', 'G', 'R', 'Z', 'id.n'].map((n) => (n.length > 1 || n === 'Z' ? 4 : 2));

  it('lines that are not packed, and packed by RLE or ZIP line by line', () => {
    expectSame(
      repacked(img, 'NONE', 1, (b) => b),
      img,
    );
    expectSame(
      repacked(img, 'RLE', 1, (b) => rle(split(b))),
      img,
    );
    expectSame(
      repacked(img, 'ZIPS', 1, (b) => zlibSync(split(b))),
      img,
    );
  });

  it.each([false, true])('PIZ, as libraries of environment pictures have it (all numbers: %s)', (every) => {
    const file = repacked(img, 'PIZ', 32, (b, n) => packPiz(b, sizes, img.width, n, every));
    expectSame(file, img);
    const even = sample(64, 64);
    expectSame(
      repacked(even, 'PIZ', 32, (b, n) => packPiz(b, sizes, 64, n, every)),
      even,
    );
  });

  it('PXR24, which rounds floats to 24 bits', () => {
    const file = repacked(img, 'PXR24', 16, (raw, n) => {
      const out: number[] = [];
      const v = new DataView(raw.buffer);
      let at = 0;
      for (let y = 0; y < n; y++)
        for (const [c, size] of sizes.entries()) {
          const float = c === 4;
          const planes = float ? 3 : size;
          const rows = Array.from({ length: planes }, () => [] as number[]);
          let before = 0;
          for (let x = 0; x < img.width; x++, at += size) {
            const value = size === 2 ? v.getUint16(at, true) : v.getUint32(at, true) >>> (float ? 8 : 0);
            const d = value - before;
            before = value;
            rows.forEach((r, k) => r.push((d >> (8 * (planes - 1 - k))) & 255));
          }
          out.push(...rows.flat());
        }
      return zlibSync(Uint8Array.from(out));
    });
    expectSame(file, img, 2 ** -15);
  });

  it('only the channels that are wanted', () => {
    const got = decodeOpenEXR(encodeOpenEXR(img), { want: (n) => n === 'Z' });
    expect(Object.keys(got.channels)).toEqual(['Z']);
    expect(got.names).toHaveLength(6);
  });

  it('says in words what it does not read', () => {
    const file = encodeOpenEXR(img);
    const version = (bits: number) => {
      const b = file.slice();
      new DataView(b.buffer).setUint32(4, 2 | bits, true);
      return b;
    };
    expect(() => decodeOpenEXR(version(0x200))).toThrow(/tiles are not read/);
    expect(() => decodeOpenEXR(version(0x1000))).toThrow(/several parts/);
    expect(() => decodeOpenEXR(repacked(img, 'DWAA', 32, (b) => b))).toThrow(/packed with DWAA.*ZIP or PIZ/);
    expect(() => decodeOpenEXR(file, { maxPixels: 100 })).toThrow(/37 × 45 pixels: too many/);
    expect(() => decodeOpenEXR(new TextEncoder().encode('#?RADIANCE\n\n'))).toThrow(/does not begin/);
    expect(isOpenEXR(file)).toBe(true);
    expect(isOpenEXR(file.subarray(0, 3))).toBe(false);
  });

  it('reserves no memory for what a small file cannot hold', () => {
    // 1000 channels of 8192 × 8192 numbers: the header says so, and a table of blocks is there
    const channels = ['R', 'G', 'B', ...Array.from({ length: 997 }, (_, i) => `c${i}`)];
    const file = encodeOpenEXR({
      width: 1,
      height: 1,
      channels: channels.map((name) => ({ name, type: 'FLOAT', data: [1] })),
    });
    const text = new TextDecoder('latin1').decode(file);
    const window = text.indexOf('dataWindow\0box2i\0') + 'dataWindow\0box2i\0'.length + 4;
    for (const [width, height] of [
      [8192, 8192],
      [8192 * 8192, 1],
    ]) {
      const b = new Uint8Array(file.length + 16 * 512);
      b.set(file);
      const v = new DataView(b.buffer);
      v.setInt32(window + 8, width - 1, true);
      v.setInt32(window + 12, height - 1, true);
      expect(() => radianceFromOpenEXR(b)).toThrow(/^the OpenEXR file is damaged: the picture is cut off$/);
    }
    // one that is as empty as can be packs well below that
    const dark = encodeOpenEXR({
      ...{ width: 512, height: 256 },
      channels: ['R', 'G', 'B'].map((name) => ({ name, type: 'FLOAT', data: new Float32Array(512 * 256) })),
    });
    expect(radianceFromOpenEXR(dark).data.every((n) => n === 0)).toBe(true);
  });

  it('ends damaged files with one sentence, whatever is wrong', () => {
    const small = sample(24, 34);
    const files = [
      encodeOpenEXR(small),
      repacked(small, 'RLE', 1, (b) => rle(split(b))),
      repacked(small, 'PIZ', 32, (b, n) => packPiz(b, sizes, 24, n)),
    ];
    let seed = 11;
    const next = (n: number) => ((seed = (seed * 1103515245 + 12345) >>> 0) >>> 8) % n;
    let refused = 0;
    for (const file of files)
      for (let k = 0; k < 150; k++) {
        const b = k % 3 ? file.slice() : file.slice(0, next(file.length));
        if (k % 3) for (let i = 0; i < 1 + (k % 4); i++) b[next(k % 2 ? 700 : b.length)] = next(256);
        try {
          decodeOpenEXR(b, { maxPixels: 1 << 20 });
        } catch (e) {
          refused++;
          expect((e as Error).constructor).toBe(Error);
          expect((e as Error).message).toMatch(/OpenEXR/);
        }
      }
    expect(refused).toBeGreaterThan(200);
  });
});

describe('as a picture of a place', () => {
  const three = (names: string[], r = [1, 2, 500, 0.25]) =>
    encodeOpenEXR({
      width: 2,
      height: 2,
      channels: names.map((name, k) => ({ name, type: 'HALF', data: r.map((v) => v * (k + 1)) })),
    });
  const seen = (file: Uint8Array) => {
    const { data } = radianceFromOpenEXR(file);
    return Array.from({ length: 4 }, (_, i) =>
      [0, 1, 2].map((k) => (data[i * 4 + 3] ? data[i * 4 + k] * 2 ** (data[i * 4 + 3] - 136) : 0)),
    );
  };

  it('its colours keep their light in a Radiance file', () => {
    const file = three(['R', 'G', 'B']);
    seen(file).forEach((c, i) =>
      c.forEach((v, k) => expect(v / ([1, 2, 500, 0.25][i] * (k + 1))).toBeCloseTo(1, 1)),
    );
    const again = decodeRadiance(encodeRadiance(radianceFromOpenEXR(file)));
    expect(again.data).toEqual(radianceFromOpenEXR(file).data);
  });

  it('are found in a file of layers, or grey', () => {
    const layered = three([
      'ViewLayer.Combined.R',
      'ViewLayer.Combined.G',
      'ViewLayer.Combined.B',
      'Diffuse.x.R',
    ]);
    expect(seen(layered)[0]).toEqual([1, 2, 3]);
    expect(seen(three(['Y']))[1]).toEqual([2, 2, 2]);
    expect(() => radianceFromOpenEXR(three(['N.X', 'N.Y']))).toThrow(
      /no colours \(R, G, B\), only N\.X, N\.Y/,
    );
  });

  it('darkness below zero is black, and what has no end is bright', () => {
    const c = seen(three(['R', 'G', 'B'], [-1, NaN, Infinity, 0]));
    expect(c[0]).toEqual([0, 0, 0]);
    expect(c[3]).toEqual([0, 0, 0]);
    expect(c[2][0]).toBeGreaterThan(60000);
    expect(c[2][0]).toBeLessThan(70000);
  });
});
