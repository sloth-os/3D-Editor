import type { Vec3 } from '../math/types';
import { linearToSrgb, srgbToLinear } from '../render/color';
import type { PNGImage } from '../render/png';
import { fromLab, hexRgb, toLab } from '../sets/palette';
import { blur, brush, clamp01, hash01, type Field } from './tile';
import type { Recipe, RecipeSurface } from './recipe';

/*
 * From a recipe to the pictures of a material: colour, normals, and occlusion, roughness and metal packed
 * into one. What makes a surface look painted by hand happens here, for all recipes alike: hollows go dark
 * and cool, edges catch light, brush strokes follow the forms. Large light and dark patches are evened out,
 * since they are what the eye finds when a picture repeats.
 */

export type TextureStyle = 'PAINTED' | 'NATURAL';

export interface TextureSetOptions {
  style: TextureStyle;
  seed: number;
  /** Points a side. */
  resolution: number;
  /** 0 new … 1 old (default 0.35). */
  wear?: number;
  /** '#rrggbb' per colour of the recipe; those that follow the first keep their distance to it. */
  colors?: readonly (string | null | undefined)[];
  /** Near white: the picture multiplies a colour of the material instead of bringing its own. */
  tint?: boolean;
}

export interface TextureSetImages {
  color: PNGImage;
  normal: PNGImage;
  /** Occlusion (red), roughness (green), metal (blue). */
  packed: PNGImage;
  /** Whether any of it is metal. */
  metal: boolean;
  /** Mean colour, '#rrggbb'. */
  average: string;
  /** Mean roughness. */
  roughness: number;
}

/** What a tint is made round: a light grey. */
const TINT_GREY: Vec3 = [0.7, 0.7, 0.7];

/** The colours a recipe works with, in display values. */
export function recipeColors(recipe: Recipe, o: TextureSetOptions): Vec3[] {
  const own = recipe.colors.map((c) => hexRgb(o.style === 'PAINTED' ? c.painted : c.natural));
  const lab = (c: Vec3) => toLab([srgbToLinear(c[0]), srgbToLinear(c[1]), srgbToLinear(c[2])]);
  const given = o.colors?.[0];
  const first = o.tint ? TINT_GREY : given ? hexRgb(given) : null;
  const was = lab(own[0]!);
  const now = first ? lab(first) : was;
  return own.map((c, i) => {
    const own = o.colors?.[i];
    if (i === 0) return first ?? c;
    if (own && !o.tint) return hexRgb(own);
    if (!first || (recipe.colors[i]!.fixed && !o.tint)) return c;
    // the others keep their distance to the first colour: as much darker, half as far in hue
    const l = lab(c);
    const dark = Math.max(0.05, Math.min(1.1, l[0] / Math.max(0.1, was[0])));
    const p = fromLab([
      now[0] * dark,
      now[1] * dark + (l[1] - was[1] * dark) * 0.7,
      now[2] * dark + (l[2] - was[2] * dark) * 0.7,
    ]);
    return [linearToSrgb(clamp01(p[0])), linearToSrgb(clamp01(p[1])), linearToSrgb(clamp01(p[2]))] as Vec3;
  });
}

const FINE = 0.006;
const BROAD = 0.03;

/** Makes the pictures of a recipe. */
export function makeTextureSet(recipe: Recipe, o: TextureSetOptions): TextureSetImages {
  const n = o.resolution;
  const painted = o.style === 'PAINTED';
  const s: RecipeSurface = recipe.make({
    n,
    size: recipe.size,
    seed: o.seed,
    painted,
    wear: clamp01(o.wear ?? 0.35),
    colors: recipeColors(recipe, o),
  });
  const points = n * n;
  const per = n / recipe.size;
  const { height, rgb, rough } = s;

  // hollows and edges, from what the height is above its surroundings
  const fine = blur(height, n, Math.max(1.5, Math.min(n * 0.02, FINE * per * Math.sqrt(recipe.size))));
  const broad = blur(height, n, Math.max(3, Math.min(n * 0.05, BROAD * per * Math.sqrt(recipe.size))));
  // a surface that is nearly flat has nearly no hollows
  const spread = deviation(height, broad) + recipe.size * 0.0003;
  const occlusion = new Float32Array(points);
  const hollow = recipe.hollow ?? 1;
  const edges = (recipe.edges ?? 1) * (painted ? 1 : 0.3);
  const cool: Vec3 = painted ? [0.5, 0.46, 0.56] : [0.42, 0.4, 0.4];
  for (let i = 0; i < points; i++) {
    const a = spread > 0 ? (broad[i]! - height[i]!) / (spread * 3) : 0;
    const b = spread > 0 ? (fine[i]! - height[i]!) / (spread * 2) : 0;
    const dark = clamp01(a * 0.7 + b * 0.5);
    occlusion[i] = 1 - 0.75 * dark * Math.min(1, hollow);
    const k = dark * hollow * (painted ? 0.7 : 0.45);
    const lit = clamp01(-b - 0.15) * edges * 0.35;
    for (let c = 0; c < 3; c++) {
      const v = rgb[i * 3 + c]!;
      rgb[i * 3 + c] = v * (1 - k * (1 - cool[c]!)) + (1 - v) * lit * 0.5;
    }
  }
  if (painted && recipe.strokes !== null)
    brush(rgb, n, { length: 34, width: 8, seed: o.seed + 5, ...recipe.strokes });
  level(rgb, n, recipe.level ?? 0.75);
  if (o.tint) whiten(rgb);

  const color = picture(n);
  const normal = picture(n);
  const packed = picture(n);
  let metal = false;
  const mean = [0, 0, 0];
  let meanRough = 0;
  // painted forms are softer: their fine unevenness goes into the picture, not into the light
  const relief = painted ? blur(height, n, Math.max(1, n / 700)) : height;
  let hi = 0;
  if (o.tint) for (let i = 0; i < points; i++) hi = Math.max(hi, rough[i]!);
  for (let y = 0, i = 0; y < n; y++) {
    const up = (y ? y - 1 : n - 1) * n;
    const down = (y + 1 < n ? y + 1 : 0) * n;
    for (let x = 0; x < n; x++, i++) {
      const p = i * 4;
      // half a step of noise: soft gradients keep their softness in eight bits
      const grain = (hash01(x, y, 91) - 0.5) * 1.2;
      for (let c = 0; c < 3; c++) {
        const v = clamp01(rgb[i * 3 + c]!) * 255 + grain;
        color.data[p + c] = v;
        mean[c]! += v;
      }
      const left = relief[y * n + (x ? x - 1 : n - 1)]!;
      const right = relief[y * n + (x + 1 < n ? x + 1 : 0)]!;
      const dx = ((right - left) * per) / 2;
      const dy = ((relief[up + x]! - relief[down + x]!) * per) / 2;
      const l = 1 / Math.sqrt(dx * dx + dy * dy + 1);
      normal.data[p] = 127.5 - dx * l * 127.5;
      normal.data[p + 1] = 127.5 - dy * l * 127.5;
      normal.data[p + 2] = 127.5 + l * 127.5;
      const m = s.metal ? clamp01(s.metal[i]!) : 0;
      if (m > 0) metal = true;
      const r = clamp01(rough[i]!);
      meanRough += r;
      packed.data[p] = occlusion[i]! * 255;
      packed.data[p + 1] = (o.tint && hi > 0 ? r / Math.min(1, hi) : Math.max(0.03, r)) * 255;
      packed.data[p + 2] = m * 255;
    }
  }
  return {
    color,
    normal,
    packed,
    metal,
    average: `#${mean
      .map((v) =>
        Math.round(v / points)
          .toString(16)
          .padStart(2, '0'),
      )
      .join('')}`,
    roughness: Math.round((meanRough / points) * 100) / 100,
  };
}

function picture(n: number): PNGImage {
  const data = new Uint8ClampedArray(n * n * 4);
  for (let i = 3; i < data.length; i += 4) data[i] = 255;
  return { width: n, height: n, data };
}

/** How far a field strays from its surroundings (root mean square). */
function deviation(f: Field, g: Field): number {
  let s = 0;
  for (let i = 0; i < f.length; i++) s += (f[i]! - g[i]!) ** 2;
  return Math.sqrt(s / f.length);
}

/** Evens out what is lighter or darker over a wide stretch by `share`. */
function level(rgb: Float32Array, n: number, share: number): void {
  const points = n * n;
  const luma = new Float32Array(points);
  let mean = 0;
  for (let i = 0; i < points; i++) {
    luma[i] = 0.3 * rgb[i * 3]! + 0.55 * rgb[i * 3 + 1]! + 0.15 * rgb[i * 3 + 2]! + 0.02;
    mean += luma[i]!;
  }
  mean /= points;
  const wide = blur(luma, n, n / 11);
  for (let i = 0; i < points; i++) {
    const k = 1 + (mean / wide[i]! - 1) * share;
    for (let c = 0; c < 3; c++) rgb[i * 3 + c]! *= k;
  }
}

/** Lifts a picture so that all but its lightest twentieth is below white. */
function whiten(rgb: Float32Array): void {
  const count = new Uint32Array(512);
  for (let i = 0; i < rgb.length; i++) count[Math.min(511, Math.max(0, Math.round(rgb[i]! * 256)))]!++;
  let left = rgb.length * 0.06;
  let top = 511;
  while (top > 1 && (left -= count[top]!) > 0) top--;
  const k = 256 / top;
  for (let i = 0; i < rgb.length; i++) {
    const v = rgb[i]! * k;
    // what is above bends softly towards white
    rgb[i] = v > 0.9 ? 0.9 + 0.1 * (1 - Math.exp(-(v - 0.9) / 0.1)) : v;
  }
}
