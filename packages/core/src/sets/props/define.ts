import { z } from 'zod';
import type { Vec3 } from '../../math/types';
import type { SetToken } from '../palette';
import { LEAF_SPECIES } from '../../paint/leaves';
import type { Shape } from '../shape';

/*
 * A prop of the sets as the catalogue lists it: a model that is built from a few parameters, with the
 * palette tokens of its material slots. Props stand on z = 0, front towards −Y, in metres.
 */

export const PROP_CATEGORIES = [
  'PLANTS',
  'GROUND',
  'BUILDINGS',
  'STREET',
  'COUNTRY',
  'SEA',
  'FURNITURE',
  'KITCHEN',
  'THINGS',
  'LAMPS',
  'SPACE',
  'STAGE',
  'SKY',
] as const;
export type PropCategory = (typeof PROP_CATEGORIES)[number];

/** A place on a prop where somebody can stand (`radius` > 0) or sit (0: the middle of the seat's top). */
export interface PropPlace {
  name: string;
  at: Vec3;
  /** Which way somebody there faces (radians about Z; 0: −Y). */
  yaw: number;
  radius: number;
  note: string;
}

export interface SetPropDef {
  id: string;
  name: string;
  category: PropCategory;
  description: string;
  /** Its parameters, all with defaults; unknown ones are refused. */
  schema: z.ZodObject<z.ZodRawShape>;
  /** Palette token of each material slot. */
  slots: readonly SetToken[];
  /** Tokens that its parameters change (a thatched roof is not red). */
  recolor?: (params: Record<string, unknown>) => Readonly<Record<string, string>>;
  /** Smooth faces keep edges that bend more than this (radians). */
  crease: number;
  /** Keeps texture coordinates. */
  uv: boolean;
  /** Where one can stand and sit on it, in its own coordinates. */
  places?: (params: Record<string, unknown>) => PropPlace[];
  /** How far copies of it lean in the wind, as a share of their height (instancing/sway.ts). */
  sway?: number;
  /** Builds it from parameters the schema has parsed. */
  build(params: Record<string, unknown>): Shape;
}

/** Declares a prop: `build` gets the parsed parameters. */
export function prop<S extends z.ZodRawShape>(d: {
  id: string;
  name: string;
  category: PropCategory;
  description: string;
  params: S;
  slots: readonly SetToken[];
  recolor?: (p: z.output<z.ZodObject<S>>) => Readonly<Record<string, string>>;
  crease?: number;
  uv?: boolean;
  places?: (p: z.output<z.ZodObject<S>>) => PropPlace[];
  sway?: number;
  build: (p: z.output<z.ZodObject<S>>) => Shape;
}): SetPropDef {
  const schema = z.strictObject(d.params);
  return {
    id: d.id,
    name: d.name,
    category: d.category,
    description: d.description,
    schema: schema as unknown as SetPropDef['schema'],
    slots: d.slots,
    ...(d.recolor ? { recolor: (p) => d.recolor!(p as z.output<z.ZodObject<S>>) } : {}),
    crease: d.crease ?? 0.7,
    uv: d.uv ?? false,
    ...(d.places ? { places: (p) => d.places!(p as z.output<z.ZodObject<S>>) } : {}),
    ...(d.sway ? { sway: d.sway } : {}),
    build: (params) => d.build(params as z.output<z.ZodObject<S>>),
  };
}

/** Metres, within limits. */
export const metres = (min: number, max: number, def: number, text: string) =>
  z.number().min(min).max(max).default(def).describe(`${text} (m)`);
/** A share between 0 and 1. */
export const share = (def: number, text: string) => z.number().min(0).max(1).default(def).describe(text);
export const count = (min: number, max: number, def: number, text: string) =>
  z.number().int().min(min).max(max).default(def).describe(text);
export const flag = (def: boolean, text: string) => z.boolean().default(def).describe(text);
export const choice = <T extends readonly [string, ...string[]]>(values: T, def: T[number], text: string) =>
  z
    .enum(values)
    .default(def as never)
    .describe(text);
/** Every model with chance in it takes a seed. */
export const seed = () => z.number().int().min(0).max(1_000_000).default(1).describe('Which of its shapes');
/** Pictures of leaves on cards in place of strokes; what is left out stays out of what a set stores. */
export const twigs = () =>
  z
    .enum(LEAF_SPECIES)
    .optional()
    .describe('Leaves of this species, drawn and cut out, in place of brush strokes; default: strokes');
export const detail = () =>
  z
    .union([z.literal(0), z.literal(1), z.literal(2)])
    .default(0)
    .describe('0 near the camera, 1 in the middle distance, 2 far away');
