import { thrownSchema, thrownWater } from '../fx/water/thrown';
import type { ModifierDef } from './registry';

/** Water thrown up: the crown of a splash, the jets of a fountain (fx/water/thrown.ts). */
export const thrownWaterModifier: ModifierDef<typeof thrownSchema> = {
  type: 'THROWN_WATER',
  label: 'Thrown Water',
  category: 'GENERATE',
  description: 'Water in the air: the crown of a splash or the jets of a fountain, in the place of the mesh',
  schema: thrownSchema,
  timeDependent: true,
  dependencies: () => [],
  apply: (_mesh, p, ctx) => thrownWater(p, ctx.frame, ctx.fps ?? 24),
};
