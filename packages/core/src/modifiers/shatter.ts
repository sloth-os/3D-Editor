import { shatterSchema, shattered } from '../fx/shatter/simulate';
import type { ModifierDef } from './registry';

/** The pieces of a broken thing, from the frame it breaks (fx/shatter/). */
export const shatterModifier: ModifierDef<typeof shatterSchema> = {
  type: 'SHATTER',
  label: 'Shatter',
  category: 'DEFORM',
  description: 'Pieces of a mesh that fly, fall and come to rest from a frame on',
  schema: shatterSchema,
  timeDependent: true,
  dependencies: (p) => p.touches,
  history: (p) => ({ objects: p.touches, input: true, air: true }),
  apply: shattered,
};
