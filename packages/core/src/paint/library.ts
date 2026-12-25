import type { Recipe } from './recipe';
import { CLOTH_RECIPES, METAL_RECIPES } from './recipes-cloth';
import { GROUND_RECIPES } from './recipes-ground';
import { MASONRY_RECIPES } from './recipes-masonry';
import { WOOD_RECIPES } from './recipes-wood';

/* The material library: every texture that can be made by name. */

const ALL = { ...WOOD_RECIPES, ...MASONRY_RECIPES, ...GROUND_RECIPES, ...CLOTH_RECIPES, ...METAL_RECIPES };

export type TextureKind = keyof typeof ALL;

export const TEXTURE_KINDS = Object.keys(ALL) as [TextureKind, ...TextureKind[]];

export const TEXTURE_LIBRARY: Readonly<Record<TextureKind, Recipe>> = ALL;
