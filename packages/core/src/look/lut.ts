import type { SceneDoc } from '../doc/scene-doc';
import { decodePNG } from '../render/png';

/*
 * Look-up tables of colour: the `.cube` text other grading programs exchange (one curve per channel, a
 * cube, or a curve before a cube), and the strip image a project keeps them in (LookSettings.lut): n
 * slices of n × n pixels side by side, one per step of blue, red growing to the right in each and green
 * downwards. Tables take and give display values (sRGB, 0…1).
 */

/** A cube of colours: `size`³ rgb values, red fastest, then green, then blue. */
export interface LookLut {
  size: number;
  values: Float32Array;
}

/** What a `.cube` file holds. */
export interface CubeFile {
  title: string;
  /** Curves per channel, `size` rgb rows (null without). */
  curve: { size: number; values: Float64Array; min: number[]; max: number[] } | null;
  /** The cube, `size`³ rgb rows, red fastest (null without). */
  cube: { size: number; values: Float64Array; min: number[]; max: number[] } | null;
}

/** The largest and the smallest cube kept in a project; the usual size of one made from curves. */
export const MAX_LUT_SIZE = 64;
const MIN_LUT_SIZE = 2;
export const DEFAULT_LUT_SIZE = 33;

const MAX_CUBE_SIZE = 129;
const MAX_CURVE_SIZE = 65536;

/** A `.cube` text that cannot be read; the message says what is wrong with it. */
export class CubeError extends Error {}

/** Reads a `.cube` file: 1D, 3D, or both (the 1D table first), with domains or input ranges. */
export function parseCube(text: string): CubeFile {
  let title = '';
  let curveSize = 0;
  let cubeSize = 0;
  const domain = { min: [0, 0, 0], max: [1, 1, 1] };
  const range: { curve?: number[]; cube?: number[] } = {};
  const rows: number[] = [];
  let line = 0;
  const numbers = (words: string[], n: number, name: string): number[] => {
    const v = words.slice(1).map(Number);
    if (v.length !== n || !v.every(Number.isFinite))
      throw new CubeError(`line ${line}: ${name} takes ${n} number${n === 1 ? '' : 's'}`);
    return v;
  };
  const sizeOf = (words: string[], name: string, max: number): number => {
    const [n] = numbers(words, 1, name);
    if (!Number.isInteger(n) || n < 2 || n > max)
      throw new CubeError(`line ${line}: ${name} must be a whole number from 2 to ${max}`);
    return n;
  };
  for (const raw of text.split(/\r\n|\r|\n/)) {
    line++;
    const s = raw.trim();
    if (!s || s.startsWith('#')) continue;
    if (/^[+\-.\d]/.test(s)) {
      const v = s.split(/\s+/).map(Number);
      if (v.length !== 3 || !v.every(Number.isFinite))
        throw new CubeError(`line ${line}: a row of the table is three numbers, this is "${s.slice(0, 40)}"`);
      if (!curveSize && !cubeSize)
        throw new CubeError(`line ${line}: numbers before LUT_3D_SIZE or LUT_1D_SIZE`);
      rows.push(v[0], v[1], v[2]);
      continue;
    }
    const words = s.split(/\s+/);
    switch (words[0].toUpperCase()) {
      case 'TITLE':
        title = s.slice(5).trim().replace(/^"|"$/g, '');
        break;
      case 'LUT_1D_SIZE':
        curveSize = sizeOf(words, 'LUT_1D_SIZE', MAX_CURVE_SIZE);
        break;
      case 'LUT_3D_SIZE':
        cubeSize = sizeOf(words, 'LUT_3D_SIZE', MAX_CUBE_SIZE);
        break;
      case 'DOMAIN_MIN':
        domain.min = numbers(words, 3, 'DOMAIN_MIN');
        break;
      case 'DOMAIN_MAX':
        domain.max = numbers(words, 3, 'DOMAIN_MAX');
        break;
      case 'LUT_1D_INPUT_RANGE':
        range.curve = numbers(words, 2, 'LUT_1D_INPUT_RANGE');
        break;
      case 'LUT_3D_INPUT_RANGE':
        range.cube = numbers(words, 2, 'LUT_3D_INPUT_RANGE');
        break;
      default:
        // other programs write keywords of their own (LUT_IN_VIDEO_RANGE …); a table without them is still one
        break;
    }
  }
  if (!curveSize && !cubeSize)
    throw new CubeError('no LUT_3D_SIZE or LUT_1D_SIZE line: this is not a .cube file');
  const want = curveSize + cubeSize ** 3;
  if (rows.length / 3 !== want)
    throw new CubeError(`the table has ${rows.length / 3} rows, its size asks for ${want}`);
  const bounds = (r?: number[]) => (r ? { min: [r[0], r[0], r[0]], max: [r[1], r[1], r[1]] } : domain);
  const part = (from: number, count: number) => Float64Array.from(rows.slice(from * 3, (from + count) * 3));
  const checked = (b: { min: number[]; max: number[] }) => {
    if (b.min.some((v, i) => !(b.max[i] > v)))
      throw new CubeError('the domain of the table is empty: its maximum must be above its minimum');
    return b;
  };
  return {
    title,
    curve: curveSize
      ? { size: curveSize, values: part(0, curveSize), ...checked(bounds(range.curve)) }
      : null,
    cube: cubeSize
      ? { size: cubeSize, values: part(curveSize, cubeSize ** 3), ...checked(bounds(range.cube)) }
      : null,
  };
}

const clamp01 = (v: number) => (v > 0 ? (v < 1 ? v : 1) : 0);

/** A colour through a table of curves and a cube (either may be missing). */
function throughCube(file: CubeFile, rgb: number[]): number[] {
  let v = rgb;
  const { curve, cube } = file;
  if (curve)
    v = v.map((c, k) => {
      const t = clamp01((c - curve.min[k]) / (curve.max[k] - curve.min[k])) * (curve.size - 1);
      const i = Math.min(curve.size - 2, Math.floor(t));
      const a = curve.values[i * 3 + k];
      return a + (curve.values[(i + 1) * 3 + k] - a) * (t - i);
    });
  if (cube) {
    const t = v.map((c, k) => clamp01((c - cube.min[k]) / (cube.max[k] - cube.min[k])) * (cube.size - 1));
    v = tetrahedral(cube.values, cube.size, t);
  }
  return v;
}

/** A cube's colour at a position in its own steps (0 … size − 1 per axis). */
function tetrahedral(values: ArrayLike<number>, n: number, t: readonly number[]): number[] {
  const cell = t.map((v) => Math.min(n - 2, Math.floor(v)));
  const step = [3, 3 * n, 3 * n * n];
  const at = cell[0] * step[0] + cell[1] * step[1] + cell[2] * step[2];
  // from the cell's darkest corner along the axes, the longest way first, to its brightest
  const order = [0, 1, 2].sort((a, b) => t[b] - cell[b] - (t[a] - cell[a]) || a - b);
  const out = [0, 0, 0];
  let corner = at;
  let before = 1;
  for (let k = 0; k <= 3; k++) {
    const f = k < 3 ? t[order[k]] - cell[order[k]] : 0;
    for (let c = 0; c < 3; c++) out[c] += (before - f) * values[corner + c];
    before = f;
    if (k < 3) corner += step[order[k]];
  }
  return out;
}

/** The colour a table gives for display values, exactly as the grade reads it. */
export function sampleLut(lut: LookLut, rgb: readonly number[]): number[] {
  return tetrahedral(
    lut.values,
    lut.size,
    rgb.map((c) => clamp01(c) * (lut.size - 1)),
  );
}

/** A cube of `size` steps made by a function of display values. */
export function makeLut(size: number, colour: (rgb: number[]) => readonly number[]): LookLut {
  const values = new Float32Array(size ** 3 * 3);
  let o = 0;
  for (let b = 0; b < size; b++)
    for (let g = 0; g < size; g++)
      for (let r = 0; r < size; r++) {
        const c = colour([r / (size - 1), g / (size - 1), b / (size - 1)]);
        for (let k = 0; k < 3; k++) values[o++] = clamp01(c[k]);
      }
  return { size, values };
}

/**
 * The table a `.cube` file gives, over 0…1 and in display range: a cube within the size kept in projects
 * stays as it is, everything else (curves, a larger cube, another domain) is worked out anew.
 */
export function lutFromCube(file: CubeFile, size?: number): LookLut {
  const own = file.cube?.size ?? DEFAULT_LUT_SIZE;
  const n = Math.min(MAX_LUT_SIZE, Math.max(MIN_LUT_SIZE, Math.round(size ?? own)));
  return makeLut(n, (rgb) => throughCube(file, rgb));
}

/** The `.cube` text of a table. */
export function cubeText(lut: LookLut, title: string): string {
  const lines = [`TITLE "${title.replace(/["\r\n]/g, ' ').trim()}"`, `LUT_3D_SIZE ${lut.size}`];
  lines.push('DOMAIN_MIN 0.0 0.0 0.0', 'DOMAIN_MAX 1.0 1.0 1.0');
  for (let i = 0; i < lut.values.length; i += 3)
    lines.push([0, 1, 2].map((k) => lut.values[i + k].toFixed(6)).join(' '));
  return lines.join('\n') + '\n';
}

/** The strip image of a table. */
export function lutStrip(lut: LookLut): { width: number; height: number; data: Uint8ClampedArray } {
  const n = lut.size;
  const data = new Uint8ClampedArray(n * n * n * 4);
  for (let b = 0, i = 0; b < n; b++)
    for (let g = 0; g < n; g++)
      for (let r = 0; r < n; r++, i += 3) {
        const p = (g * n * n + b * n + r) * 4;
        for (let k = 0; k < 3; k++) data[p + k] = Math.round(lut.values[i + k] * 255);
        data[p + 3] = 255;
      }
  return { width: n * n, height: n, data };
}

/** Whether an image of this size can be a strip: its width is its height squared. */
export function isLutSize(image: { width: number; height: number }): boolean {
  const n = image.height;
  return n >= MIN_LUT_SIZE && n <= MAX_LUT_SIZE && image.width === n * n;
}

/** The table in a strip image (`lutStrip`), null when the image is none. */
export function lutFromStrip(image: {
  width: number;
  height: number;
  data: ArrayLike<number>;
}): LookLut | null {
  if (!isLutSize(image)) return null;
  const n = image.height;
  const values = new Float32Array(n * n * n * 3);
  for (let b = 0, i = 0; b < n; b++)
    for (let g = 0; g < n; g++)
      for (let r = 0; r < n; r++, i += 3) {
        const p = (g * n * n + b * n + r) * 4;
        for (let k = 0; k < 3; k++) values[i + k] = image.data[p + k] / 255;
      }
  return { size: n, values };
}

/** Tables read from images, by the image's bytes: a document hands out the same array until it changes. */
const decoded = new WeakMap<Uint8Array, LookLut | null>();

/** The look-up table a look names, null without one or when its image is missing or no table. */
export function lookLut(doc: SceneDoc, look: { lut: string | null }): LookLut | null {
  const info = look.lut ? doc.getImage(look.lut) : null;
  const bytes = look.lut ? doc.getImageBytes(look.lut) : null;
  if (!info || !bytes || !isLutSize(info)) return null;
  let lut = decoded.get(bytes);
  if (lut === undefined) {
    try {
      lut = lutFromStrip(decodePNG(bytes));
    } catch {
      lut = null;
    }
    decoded.set(bytes, lut);
  }
  return lut;
}
