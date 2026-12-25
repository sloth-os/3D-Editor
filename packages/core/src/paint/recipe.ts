import type { Vec3 } from '../math/types';
import { clamp01, type Field } from './tile';

/*
 * What a recipe of the material library is given and what it gives back. Recipes work with real measures:
 * heights in metres on a field `size` metres wide, so that the slopes of the normal map are right.
 */

export interface RecipeInput {
  /** Points a side. */
  n: number;
  /** Metres a side. */
  size: number;
  seed: number;
  /** Hand-painted: fewer, larger forms and no fine grain; else as in nature. */
  painted: boolean;
  /** 0 new … 1 old: chips, stains, moss. */
  wear: number;
  /** The colours of the recipe, in display values (0 … 1). */
  colors: readonly Vec3[];
}

export interface RecipeSurface {
  /** Metres. */
  height: Field;
  /** Display colours, three numbers per point. */
  rgb: Float32Array;
  /** Roughness 0 … 1. */
  rough: Field;
  /** Metal 0 … 1; absent: none. */
  metal?: Field;
}

export interface RecipeColor {
  /** What it is for. */
  name: string;
  natural: string;
  painted: string;
  /** Stays what it is when the first colour is changed: rust, moss, bare wood. */
  fixed?: boolean;
}

export type RecipeGroup = 'WOOD' | 'MASONRY' | 'GROUND' | 'CLOTH' | 'METAL' | 'OTHER';

export interface Recipe {
  label: string;
  /** What it looks like and what it is for. */
  note: string;
  group: RecipeGroup;
  /** Metres that one repeat covers. */
  size: number;
  /** Its colours: what each is for, and the colour for each style (natural, painted). */
  colors: readonly RecipeColor[];
  /** Runs along something (boards, trunks): laid along the longest side of each part of a mesh. */
  grain?: boolean;
  /** Has an up and a down on a wall or a roof (bricks, roof tiles, knitting). */
  upright?: boolean;
  /** Lies soft: BOX sides run into each other this much (default 0.35; 0 for what has straight lines). */
  blend?: number;
  /** Brush strokes of the painted style: half length and width at 1024 points; null: none. */
  strokes?: { length: number; width: number; angle?: number; stray?: number; vary?: number } | null;
  /** How strongly hollows darken the colour (default 1). */
  hollow?: number;
  /** How strongly edges are lit in the painted style (default 1). */
  edges?: number;
  /** Share of large light and dark patches that is taken out so that repeats do not show (default 0.75). */
  level?: number;
  make(o: RecipeInput): RecipeSurface;
}

/** A picture being coloured: display colours. */
export class Colours {
  readonly rgb: Float32Array;
  constructor(points: number, c: Readonly<Vec3>) {
    this.rgb = new Float32Array(points * 3);
    for (let i = 0; i < points; i++) this.set(i, c);
  }
  set(i: number, c: Readonly<Vec3>): void {
    this.rgb[i * 3] = c[0];
    this.rgb[i * 3 + 1] = c[1];
    this.rgb[i * 3 + 2] = c[2];
  }
  /** Towards another colour by k (0 … 1). */
  mix(i: number, c: Readonly<Vec3>, k: number): void {
    const t = clamp01(k);
    this.rgb[i * 3]! += (c[0] - this.rgb[i * 3]!) * t;
    this.rgb[i * 3 + 1]! += (c[1] - this.rgb[i * 3 + 1]!) * t;
    this.rgb[i * 3 + 2]! += (c[2] - this.rgb[i * 3 + 2]!) * t;
  }
  /** Lighter or darker. */
  mul(i: number, k: number): void {
    this.rgb[i * 3]! *= k;
    this.rgb[i * 3 + 1]! *= k;
    this.rgb[i * 3 + 2]! *= k;
  }
  /** Warmer (k > 0: more red, less blue) or cooler. */
  warm(i: number, k: number): void {
    this.rgb[i * 3]! *= 1 + k;
    this.rgb[i * 3 + 2]! *= 1 - k;
  }
}

/** A recipe's empty surface: flat, of one colour and roughness. */
export function blank(o: RecipeInput, rough: number): RecipeSurface & { paint: Colours } {
  const points = o.n * o.n;
  const paint = new Colours(points, o.colors[0]!);
  return {
    height: new Float32Array(points),
    rgb: paint.rgb,
    rough: new Float32Array(points).fill(rough),
    paint,
  };
}
