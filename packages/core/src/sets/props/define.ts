import { z } from 'zod';
import type { SetToken } from '../palette';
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
  'FURNITURE',
  'KITCHEN',
  'THINGS',
  'LAMPS',
] as const;
export type PropCategory = (typeof PROP_CATEGORIES)[number];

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
export const detail = () =>
  z
    .union([z.literal(0), z.literal(1), z.literal(2)])
    .default(0)
    .describe('0 near the camera, 1 in the middle distance, 2 far away');
