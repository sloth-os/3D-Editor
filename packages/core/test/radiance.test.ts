import { describe, expect, it } from 'vitest';
import { decodeRadiance, encodeRadiance, isRadiance, readImageInfo, sniffImageMime } from '../src/io';
import { RGBE_STEP, packRGBE, radianceSize } from '../src/io/radiance';
import { seeded } from './render-desk-helpers';

/** A file: the header as text, then bytes. */
function file(head: string, ...bytes: number[]): Uint8Array {
  return Uint8Array.from([...[...head].map((c) => c.charCodeAt(0)), ...bytes]);
}

const HEAD = '#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n';
/** Four bytes of a pixel that tells its number. */
const px = (n: number) => [n, 100 + n, 200 - n, 128];
const reds = (d: Uint8ClampedArray) => [...d].filter((_, i) => i % 4 === 0);

describe('Radiance pictures', () => {
  it('keep the whole range of light through a file', () => {
    const random = seeded(7);
    const [width, height] = [37, 11];
    // from a night's shade to the sun, in every channel
    const data = Float32Array.from(
      { length: width * height * 3 },
      (_, i) => 10 ** (random() * 14 - 6) * (i % 7 ? 1 : 0),
    );
    const bytes = encodeRadiance({ width, height, data });
    const back = decodeRadiance(bytes);
    expect([back.width, back.height, back.encoding]).toEqual([width, height, 'rgbe']);
    for (let i = 0; i < width * height; i++) {
      const step = RGBE_STEP[back.data[i * 4 + 3]];
      const top = Math.max(data[i * 3], data[i * 3 + 1], data[i * 3 + 2]);
      for (let c = 0; c < 3; c++)
        expect(Math.abs(back.data[i * 4 + c] * step - data[i * 3 + c])).toBeLessThanOrEqual(top / 255);
    }
    // what was read is written again to the byte
    expect(encodeRadiance(back)).toEqual(bytes);
    expect(decodeRadiance(encodeRadiance(back)).data).toEqual(back.data);
  });

  it('pack black, no numbers and what no exponent can hold', () => {
    const out = new Uint8Array(4);
    const pack = (r: number, g: number, b: number) => (packRGBE(r, g, b, out, 0), [...out]);
    expect(pack(0, 0, 0)).toEqual([0, 0, 0, 0]);
    expect(pack(NaN, -3, 0)).toEqual([0, 0, 0, 0]);
    expect(pack(1, 0.5, 0)).toEqual([128, 64, 0, 129]);
    // rounding up to the next power of two does not wrap around
    expect(pack(0.9999, 0, 0)).toEqual([128, 0, 0, 129]);
    expect(pack(Infinity, 1, 1)[3]).toBe(255);
  });

  it('are read with flat pixels, old and new run lengths', () => {
    // three pixels, too few for runs per channel
    expect([...decodeRadiance(file(`${HEAD}-Y 1 +X 3\n`, ...px(1), ...px(2), ...px(3))).data]).toEqual([
      ...px(1),
      ...px(2),
      ...px(3),
    ]);
    // (1, 1, 1, n): the pixel before n times more; a second one counts 256 times as much
    const old = decodeRadiance(file(`${HEAD}-Y 1 +X 262\n`, ...px(5), 1, 1, 1, 4, 1, 1, 1, 1, ...px(9))).data;
    expect(reds(old)).toEqual([...Array(261).fill(5), 9]);
    // per channel: runs above 128, bytes as they are below
    const coded = [2, 2, 0, 8, 128 + 8, 7, 3, 1, 2, 3, 128 + 5, 4, 128 + 8, 9, 128 + 8, 130];
    const d = decodeRadiance(file(`${HEAD}-Y 1 +X 8\n`, ...coded)).data;
    expect(reds(d)).toEqual(Array(8).fill(7));
    expect([...d].filter((_, i) => i % 4 === 1)).toEqual([1, 2, 3, 4, 4, 4, 4, 4]);
    expect([...d].filter((_, i) => i % 4 === 3)).toEqual(Array(8).fill(130));
  });

  it('stand upright whichever way their pixels run', () => {
    // 3 wide, 2 high: 0 1 2 / 3 4 5
    const as = (size: string, order: number[]) => {
      const img = decodeRadiance(file(`${HEAD}${size}\n`, ...order.flatMap(px)));
      expect([img.width, img.height]).toEqual([3, 2]);
      return reds(img.data);
    };
    const upright = [0, 1, 2, 3, 4, 5];
    expect(as('-Y 2 +X 3', [0, 1, 2, 3, 4, 5])).toEqual(upright);
    expect(as('-Y 2 -X 3', [2, 1, 0, 5, 4, 3])).toEqual(upright);
    expect(as('+Y 2 +X 3', [3, 4, 5, 0, 1, 2])).toEqual(upright);
    expect(as('+Y 2 -X 3', [5, 4, 3, 2, 1, 0])).toEqual(upright);
    expect(as('+X 3 -Y 2', [0, 3, 1, 4, 2, 5])).toEqual(upright);
    expect(as('+X 3 +Y 2', [3, 0, 4, 1, 5, 2])).toEqual(upright);
    expect(as('-X 3 -Y 2', [2, 5, 1, 4, 0, 3])).toEqual(upright);
    expect(as('-X 3 +Y 2', [5, 2, 4, 1, 3, 0])).toEqual(upright);
  });

  it('say in words why they cannot be read', () => {
    const why = (b: Uint8Array, most?: number) => {
      try {
        decodeRadiance(b, most);
      } catch (e) {
        return (e as Error).message;
      }
      return 'was read';
    };
    expect(why(file('P6\n1 1\n255\n'))).toMatch(/does not begin like a Radiance picture/);
    expect(why(file('#?RADIANCE\nFORMAT=32-bit_rle_xyze\n\n-Y 1 +X 1\n', ...px(1)))).toMatch(/XYZE/);
    expect(why(file('#?RADIANCE\nFORMAT=other\n\n-Y 1 +X 1\n', ...px(1)))).toMatch(/format 'other'/);
    expect(why(file('#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n'))).toMatch(/ends in its header/);
    expect(why(file(`${HEAD}-Y 1 +Y 1\n`, ...px(1)))).toMatch(/how large/);
    expect(why(file(`${HEAD}-Y 0 +X 4\n`))).toMatch(/no pixels/);
    expect(why(file(`${HEAD}-Y 1 +X 3\n`, ...px(1), ...px(2)))).toMatch(/cut off/);
    expect(why(file(`${HEAD}-Y 1 +X 8\n`, 2, 2, 0, 8, 128 + 9, 7, 0, 0))).toMatch(/damaged/);
    expect(why(file(`${HEAD}-Y 1 +X 8\n`, 2, 2, 0, 8, 0, 7, 0, 0))).toMatch(/damaged/);
    expect(why(file(`${HEAD}-Y 1 +X 3\n`, 1, 1, 1, 2, ...px(1), ...px(2)))).toMatch(/damaged/);
    expect(why(file(`${HEAD}-Y 2 +X 3\n`, ...Array(6).fill(px(1)).flat()), 5)).toMatch(/too many/);
    // a header that promises more than the file can hold makes nobody reserve memory for it
    expect(why(file(`${HEAD}-Y 99999 +X 99999\n`, ...px(1)))).toMatch(/cut off/);
  });

  it('are known by their first bytes and give their size without being read', () => {
    const b = encodeRadiance({ width: 16, height: 8, data: new Float32Array(16 * 8 * 3).fill(0.5) });
    expect(isRadiance(b)).toBe(true);
    expect(isRadiance(file('#?RGBE\n\n-Y 1 +X 1\n', ...px(1)))).toBe(true);
    expect(isRadiance(file('#?RADIANCESOMETHING\n'))).toBe(false);
    expect(sniffImageMime(b)).toBe('image/vnd.radiance');
    expect(readImageInfo(b)).toMatchObject({ mime: 'image/vnd.radiance', width: 16, height: 8 });
    expect(radianceSize(file('#?RADIANCE\n'))).toBeNull();
  });
});
