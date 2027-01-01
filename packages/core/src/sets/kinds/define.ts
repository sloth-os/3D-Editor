import { z } from 'zod';
import type { Palette } from '../palette';
import { SEASONS, type Planner, type Season } from '../planner';
import type { SetPlan } from '../types';
import { clearViews } from '../views';

/*
 * A kind of set: what it is called, its variants, its own parameters and the function that plans it.
 * What all kinds take (size, season, density …) is read by plan.ts and handed over in `SetBasics`.
 */

/** What every kind is planned from. */
export interface SetBasics {
  variant: string;
  seed: number;
  /** Width of the playing area (m). */
  size: number;
  season: Season;
  /** How much grows, lies and stands about: 1 as usual. */
  density: number;
  /** 0 new and tidy, 1 old, overgrown, worn. */
  age: number;
  /** 0 clear air, 1 thick fog. */
  mist: number;
  /** Name of a palette or key colours. */
  palette: string | readonly string[];
}

export interface SetVariant {
  note: string;
  /** What the variant changes of the shared parameters' defaults. */
  basics?: Partial<Omit<SetBasics, 'variant' | 'seed'>>;
  /** … and of the kind's own. */
  params?: Record<string, unknown>;
}

export interface SetKindDef {
  id: string;
  name: string;
  description: string;
  /** The first is the default. */
  variants: Readonly<Record<string, SetVariant>>;
  basics: Omit<SetBasics, 'variant' | 'seed' | 'palette'>;
  /** Smallest and largest playing area (m). */
  size: readonly [number, number];
  /** The seasons it knows (all, unless it says so). */
  seasons: readonly Season[];
  /** Why no other sky can stand over it, and which of its parameters light it. */
  own_sky?: string;
  schema: z.ZodObject<z.ZodRawShape>;
  plan(basics: SetBasics, params: Record<string, unknown>): SetPlan;
}

export function setKind<S extends z.ZodRawShape>(d: {
  id: string;
  name: string;
  description: string;
  variants: Readonly<Record<string, SetVariant>>;
  basics: SetKindDef['basics'];
  size: readonly [number, number];
  seasons?: readonly Season[];
  own_sky?: string;
  params: S;
  plan: (basics: SetBasics, params: z.output<z.ZodObject<S>>) => SetPlan;
}): SetKindDef {
  return {
    ...d,
    seasons: d.seasons ?? SEASONS,
    schema: z.strictObject(d.params) as unknown as SetKindDef['schema'],
    plan: (b, p) => d.plan(b, p as z.output<z.ZodObject<S>>),
  };
}

/** The colours a season gives to what grows. */
export function seasonColors(season: Season): Palette {
  switch (season) {
    case 'SPRING':
      return {
        ground: '#93a65a',
        ground_b: '#aab268',
        leaf: '#b5d068',
        leaf_b: '#9cc25c',
        leaf_c: '#f2bccb',
        needle: '#7fa85c',
        needle_b: '#699558',
        grass: '#a9cb5c',
        fern: '#98bf54',
        moss: '#93b34c',
        litter: '#b79a62',
        petal: '#fff6ea',
        petal_b: '#f3a9bd',
        petal_c: '#9b93e6',
        broad: '#7fae48',
      };
    case 'AUTUMN':
      return {
        ground: '#a48d4e',
        ground_b: '#b9a058',
        leaf: '#e39a38',
        leaf_b: '#cf6b32',
        leaf_c: '#edc34c',
        needle: '#6e8a4c',
        needle_b: '#5f7d50',
        grass: '#bfa955',
        fern: '#c08a3c',
        moss: '#96994a',
        litter: '#db8f3a',
        litter_b: '#b3552e',
        petal: '#efe2c4',
        petal_b: '#c65a3c',
        petal_c: '#8d6fae',
        broad: '#b99a42',
        vine: '#a5603a',
      };
    case 'WINTER':
      return {
        ground: '#eef3f8',
        ground_b: '#dfe8f0',
        path: '#cdd3d8',
        leaf: '#8e7a58',
        leaf_b: '#8a6f50',
        leaf_c: '#9c8560',
        needle: '#5f8262',
        needle_b: '#527560',
        grass: '#c9b98c',
        fern: '#a88f5e',
        moss: '#8f9c74',
        litter: '#a88a62',
        litter_b: '#8a6a4c',
        water: '#7fa9b8',
        bank: '#c9cfd4',
        seed: '#cdbb8c',
      };
    case 'SUMMER':
      return {};
  }
}

/** The plan as data. */
export function finish(
  pl: Planner,
  b: SetBasics,
  own: Record<string, unknown>,
  palette: Palette,
  size: [number, number],
  world: SetPlan['world'],
): SetPlan {
  // rooms place their cameras by what stands in them
  if (pl.site) clearViews(pl);
  return {
    kind: '',
    variant: b.variant,
    seed: b.seed,
    params: {
      size: b.size,
      season: b.season,
      density: b.density,
      age: b.age,
      mist: b.mist,
      palette: b.palette,
      ...own,
    },
    size,
    palette,
    surfaces: pl.surfaces,
    pieces: pl.pieces,
    scatters: pl.scatters,
    lamps: pl.lamps,
    spots: pl.spots,
    parts: pl.parts,
    ways: pl.site?.ways ?? [],
    waters: pl.waters,
    // (what the place before it had in its sky goes)
    world:
      world.environment === 'SKY'
        ? { ...world, clouds: pl.clouds, sun_pattern: world.sun_pattern ?? null }
        : world,
    warnings: pl.warnings,
  };
}

/** Rounds what goes into a prop's parameters: equal ones share a mesh. */
export const r2 = (v: number): number => Math.round(v * 100) / 100;
