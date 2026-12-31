import { encodePNG } from '../render/png';

/*
 * Targa pictures (.tga), which models carry and nothing here shows: read for being stored as PNG. True colour,
 * grey and with a palette, plain or packed in runs.
 */

/** Whether bytes are a Targa picture: it has no mark of its own, so its head has to make sense. */
export function isTga(b: Uint8Array): boolean {
  if (b.length < 19) return false;
  const [type, depth] = [b[2], b[16]];
  if (b[1] > 1 || ![1, 2, 3, 9, 10, 11].includes(type)) return false;
  if (((type & 3) === 1) !== (b[1] === 1)) return false;
  const width = b[12] | (b[13] << 8);
  const height = b[14] | (b[15] << 8);
  const depths = { 1: [8, 16], 2: [15, 16, 24, 32], 3: [8, 16] }[type & 3]!;
  return width > 0 && height > 0 && depths.includes(depth) && (b[17] & 0xc0) === 0;
}

/** The picture as a PNG file; null when it is cut off, or has more than `most` pixels. */
export function pngFromTga(b: Uint8Array, most = 64_000_000): Uint8Array | null {
  if (!isTga(b)) return null;
  const type = b[2] & 3;
  const packed = b[2] > 8;
  const width = b[12] | (b[13] << 8);
  const height = b[14] | (b[15] << 8);
  if (width * height > most) return null;
  const bytes = Math.ceil(b[16] / 8);
  // how many bits of a pixel say how solid it is
  const alphaBits = b[17] & 15;
  const first = b[3] | (b[4] << 8);
  const colors = b[1] ? b[5] | (b[6] << 8) : 0;
  const colorBytes = Math.ceil(b[7] / 8);
  const palette = 18 + b[0];
  let at = palette + colors * colorBytes;
  // (a packed picture has at least a run for every 128 pixels)
  if (b.length < at + (packed ? ((width * height) / 128) * (bytes + 1) : width * height * bytes)) return null;

  const data = new Uint8ClampedArray(width * height * 4);
  const color = (from: number, size: number, o: number, alpha: boolean) => {
    if (size === 1) data.fill(b[from], o, o + 3);
    else if (size === 2) {
      const v = b[from] | (b[from + 1] << 8);
      data[o] = Math.round((((v >> 10) & 31) * 255) / 31);
      data[o + 1] = Math.round((((v >> 5) & 31) * 255) / 31);
      data[o + 2] = Math.round(((v & 31) * 255) / 31);
    } else {
      data[o] = b[from + 2];
      data[o + 1] = b[from + 1];
      data[o + 2] = b[from];
    }
    data[o + 3] = alpha && size === 4 ? b[from + 3] : 255;
  };
  const upward = (b[17] & 0x20) === 0;
  const leftward = (b[17] & 0x10) !== 0;
  const put = (n: number, from: number) => {
    const x = n % width;
    const y = Math.floor(n / width);
    const o = 4 * ((upward ? height - 1 - y : y) * width + (leftward ? width - 1 - x : x));
    if (type === 1) {
      const index = (bytes === 2 ? b[from] | (b[from + 1] << 8) : b[from]) - first;
      if (index >= 0 && index < colors) color(palette + index * colorBytes, colorBytes, o, alphaBits > 0);
      else data[o + 3] = 255;
    } else if (type === 3) {
      data.fill(b[from], o, o + 3);
      data[o + 3] = bytes === 2 ? b[from + 1] : 255;
    } else color(from, bytes, o, alphaBits > 0);
  };
  const total = width * height;
  if (!packed) for (let n = 0; n < total; n++, at += bytes) put(n, at);
  else
    for (let n = 0; n < total;) {
      if (at >= b.length) return null;
      const head = b[at++];
      const run = (head & 127) + 1;
      const same = head > 127;
      if (at + (same ? bytes : run * bytes) > b.length) return null;
      for (let k = 0; k < run && n < total; k++, n++) put(n, same ? at : at + k * bytes);
      at += same ? bytes : run * bytes;
    }
  return encodePNG({ width, height, data });
}
