import { z } from 'zod';
import type { Vec3 } from '../../math/types';
import type { WaterSettings } from './surface';

/*
 * The parameters of a water (the modifier OCEAN, modifiers/ocean.ts).
 */

const colour = z.tuple([z.number().min(0).max(4), z.number().min(0).max(4), z.number().min(0).max(4)]);

export const oceanSchema = z.object({
  shape: z
    .enum(['OPEN', 'MESH'])
    .default('OPEN')
    .describe('OPEN: its own surface out to `reach`; MESH: moves the surface it is given (pond, river)'),
  height: z.number().min(0).max(20).default(0.6).describe('Height of the higher waves, trough to crest (m)'),
  length: z
    .number()
    .min(0.5)
    .max(400)
    .default(12)
    .describe('Distance between the crests of the main waves (m)'),
  heading: z.number().default(90).describe('Where the waves run to (degrees from +X towards +Y)'),
  spread: z.number().min(0).max(1).default(0.5).describe('0: all one way … 1: from everywhere'),
  chop: z.number().min(0).max(1).default(0.7).describe('How sharp the crests are'),
  ripples: z.number().min(0).max(1).default(0.5).describe('Strength of the small ripples'),
  foam: z.number().min(0).max(1).default(0.3).describe('How much of it breaks into foam'),
  speed: z.number().min(0).max(5).default(1).describe('How fast time runs for it'),
  surf: z.number().min(0).max(4).default(0).describe('Height of the surf that runs onto shores (m)'),
  flow_x: z.number().min(-10).max(10).default(0).describe('Stream along x (m/s)'),
  flow_y: z.number().min(-10).max(10).default(0).describe('Stream along y (m/s)'),
  seed: z.number().int().min(0).max(1e6).default(0),
  deep: colour.default([0.006, 0.028, 0.04]).describe('Colour of the deep water (linear)'),
  shallow: colour
    .default([0.05, 0.2, 0.19])
    .describe('Colour over shallow ground and in thin crests (linear)'),
  foam_color: colour.default([0.82, 0.86, 0.87]).describe('Colour of the foam (linear)'),
  clarity: z.number().min(0.05).max(40).default(2.5).describe('Depth at which the ground is not seen (m)'),
  reach: z.number().min(5).max(20000).default(4000).describe('OPEN: how far it goes from its middle (m)'),
  cell: z.number().min(0.05).max(20).default(0.7).describe('OPEN: size of the mesh cells in the areas (m)'),
  areas: z
    .array(z.tuple([z.number(), z.number(), z.number().min(0), z.number().min(0)]))
    .max(6)
    .default([[0, 0, 40, 40]])
    .describe('OPEN: where it is fine: [x, y, half width, half depth]; the cells grow away from there'),
  ground: z.array(z.string()).max(400).default([]).describe('Objects that lie under it or stand in it'),
  wakes: z.array(z.string()).max(12).default([]).describe('Boats that leave a wake'),
  wake_sizes: z
    .array(z.tuple([z.number().min(0.05), z.number().min(0.05)]))
    .max(12)
    .default([])
    .describe('Length and width of each of them (m)'),
  hulls: z.array(z.string()).max(12).default([]).describe('Boats that keep the water out of their inside'),
});
export type OceanParams = z.infer<typeof oceanSchema>;

/** The settings of the surface as its parameters give them. */
export function waterSettings(p: OceanParams): WaterSettings {
  return {
    height: p.height,
    length: p.length,
    heading: (p.heading * Math.PI) / 180,
    spread: p.spread,
    chop: p.chop,
    ripples: p.ripples,
    foam: p.foam,
    speed: p.speed,
    surf: p.surf,
    flow: [p.flow_x, p.flow_y],
    seed: p.seed,
    deep: p.deep as Vec3,
    shallow: p.shallow as Vec3,
    foam_color: p.foam_color as Vec3,
    clarity: p.clarity,
  };
}
