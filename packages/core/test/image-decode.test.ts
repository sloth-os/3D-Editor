import { zlibSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { base64Decode, decodeImage, decodePNG, encodePNG, readImagePixels } from '../src';
import { crc32 } from '../src/render/png';
import { CMYK_JPEG, FFMPEG_JPEGS, JPEGS, WEBP } from './image-fixtures';

/*
 * decodeImage (paint/decode.ts): PNG and JPEG files to pixels, and what it does with files that are
 * damaged, cut off or made to hurt.
 */

/** The RGB bytes of a picture, and that it is opaque. */
function rgbOf(data: Uint8ClampedArray): Uint8Array {
  const out = new Uint8Array((data.length / 4) * 3);
  for (let i = 0, k = 0; i < data.length; i += 4) {
    out[k++] = data[i];
    out[k++] = data[i + 1];
    out[k++] = data[i + 2];
    if (data[i + 3] !== 255) throw new Error('not opaque');
  }
  return out;
}

/** A PNG chunk, and a file of an IHDR (8-bit RGBA) and `idat`. */
function chunk(type: string, body: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + body.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, body.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(body, 8);
  dv.setUint32(8 + body.length, crc32(out, 4, 8 + body.length));
  return out;
}
function pngFile(width: number, height: number, idat: Uint8Array): Uint8Array {
  const ihdr = new Uint8Array(13);
  const dv = new DataView(ihdr.buffer);
  dv.setUint32(0, width);
  dv.setUint32(4, height);
  ihdr.set([8, 6], 8);
  const parts = [
    Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a),
    chunk('IHDR', ihdr),
    chunk('IDAT', idat),
    chunk('IEND', new Uint8Array(0)),
  ];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

describe('JPEG files', () => {
  it.each(Object.entries(FFMPEG_JPEGS))('%s give the pixels ffmpeg gives, within 3 steps', (_name, f) => {
    const img = decodeImage(base64Decode(f.jpeg))!;
    const want = base64Decode(f.rgb);
    expect([img.width, img.height]).toEqual([24, 16]);
    const got = rgbOf(img.data);
    let worst = 0;
    for (let i = 0; i < got.length; i++) worst = Math.max(worst, Math.abs(got[i] - want[i]));
    expect(worst).toBeLessThanOrEqual(3);
  });

  it.each(Object.entries(JPEGS))('%s: the same bytes as other programs', (_name, f) => {
    const img = decodeImage(base64Decode(f.jpeg))!;
    expect([img.width, img.height]).toEqual([f.width, f.height]);
    expect(crc32(rgbOf(img.data))).toBe(f.crc);
  });

  it('that cannot be read say why, and decodeImage gives null', () => {
    const cmyk = base64Decode(CMYK_JPEG);
    expect(() => readImagePixels(cmyk)).toThrow(/CMYK/);
    expect(decodeImage(cmyk)).toBeNull();
    const twelveBit = base64Decode(FFMPEG_JPEGS['4:4:4'].jpeg);
    const sof = twelveBit.findIndex((v, i) => v === 0xff && twelveBit[i + 1] === 0xc0);
    twelveBit[sof + 4] = 12;
    expect(() => readImagePixels(twelveBit)).toThrow(/12 bits/);
    const lossless = base64Decode(FFMPEG_JPEGS['4:4:4'].jpeg);
    lossless[sof + 1] = 0xc3;
    expect(() => readImagePixels(lossless)).toThrow(/lossless/);
  });

  it('cut off after most of their rows still show them; cut off early they are refused', () => {
    const whole = base64Decode(JPEGS.grey.jpeg);
    const img = decodeImage(whole)!;
    const scan = whole.findIndex((v, i) => v === 0xff && whole[i + 1] === 0xda);
    expect(decodeImage(whole.slice(0, scan + 14))).toBeNull();
    expect(decodeImage(whole.slice(0, 40))).toBeNull();
    // without its end marker and last bytes: the first rows are unharmed
    const cut = decodeImage(whole.slice(0, whole.length - 8))!;
    expect(cut.data.slice(0, 40 * 8 * 4)).toEqual(img.data.slice(0, 40 * 8 * 4));
  });

  it('damaged at random never throw anything but words, and never take long', () => {
    const files = [...Object.values(JPEGS), ...Object.values(FFMPEG_JPEGS)].map((f) => base64Decode(f.jpeg));
    let seed = 99;
    const rnd = (n: number) => {
      seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
      return (seed >>> 10) % n;
    };
    const started = performance.now();
    let decoded = 0;
    for (let i = 0; i < 1500; i++) {
      let b = files[i % files.length].slice();
      if (i % 3 === 0) b = b.slice(0, rnd(b.length));
      else for (let k = 0; k <= rnd(6); k++) b[rnd(b.length)] = rnd(256);
      const img = decodeImage(b);
      if (img) {
        decoded++;
        expect(img.data).toHaveLength(img.width * img.height * 4);
      }
    }
    expect(decoded).toBeGreaterThan(100);
    expect(performance.now() - started).toBeLessThan(20_000);
  });

  it('that promise more than they hold allocate nothing', () => {
    const b = base64Decode(FFMPEG_JPEGS['4:2:0'].jpeg);
    const sof = b.findIndex((v, i) => v === 0xff && b[i + 1] === 0xc0);
    b.set([0x1f, 0xf0, 0x1f, 0xf0], sof + 5); // 8176 × 8176
    expect(() => readImagePixels(b)).toThrow(/too early/);
    b.set([0xff, 0xff, 0xff, 0xff], sof + 5); // 65535 × 65535
    expect(() => readImagePixels(b)).toThrow(/too many/);
  });
});

describe('PNG files', () => {
  const w = 37;
  const h = 21;
  const data = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < data.length; i++) data[i] = (i * 7919) % 251;
  const file = encodePNG({ width: w, height: h, data });

  it('decode as decodePNG decodes them', () => {
    expect(decodeImage(file)).toEqual({ width: w, height: h, data });
    expect(decodePNG(file)).toEqual({ width: w, height: h, data });
  });

  it('that expand to far more than their size are cut short', () => {
    // 64 MB of zeros behind the header of a 16 × 16 picture
    const bomb = pngFile(16, 16, zlibSync(new Uint8Array(64 << 20), { level: 9 }));
    const started = performance.now();
    const img = decodeImage(bomb)!;
    expect(img.data).toEqual(new Uint8ClampedArray(16 * 16 * 4));
    expect(performance.now() - started).toBeLessThan(2000);
  });

  it('that promise more than they hold are refused before anything is made', () => {
    const little = zlibSync(new Uint8Array(1000));
    expect(decodeImage(pngFile(60000, 60000, little))).toBeNull();
    expect(() => readImagePixels(pngFile(8000, 8000, little))).toThrow(/truncated/);
    expect(decodeImage(pngFile(40, 40, little))).toBeNull();
    expect(decodeImage(file.slice(0, file.length - 30))).toBeNull();
  });
});

describe('other files', () => {
  it('are refused with null, and in words', () => {
    expect(decodeImage(base64Decode(WEBP))).toBeNull();
    expect(() => readImagePixels(base64Decode(WEBP))).toThrow(/WEBP/);
    expect(decodeImage(new Uint8Array(0))).toBeNull();
    expect(decodeImage(new TextEncoder().encode('GIF89a and so on'))).toBeNull();
    expect(() => readImagePixels(new TextEncoder().encode('hello'))).toThrow(/neither/);
  });
});
