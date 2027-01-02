import { boltMesh, boltSchema } from '../fx/energy/bolt';
import { dissolved, dissolveSchema } from '../fx/energy/dissolve';
import { trailMesh, trailSchema } from '../fx/energy/trail';
import { tearsMesh, tearsSchema } from '../fx/energy/tears';
import type { ModifierDef } from './registry';

/** Lightning, an arc or a beam in the place of the mesh (fx/energy/bolt.ts). */
export const boltModifier: ModifierDef<typeof boltSchema> = {
  type: 'BOLT',
  label: 'Bolt',
  category: 'GENERATE',
  description: 'Lightning, an arc of electricity or a beam to a place or an object, in the place of the mesh',
  schema: boltSchema,
  timeDependent: true,
  dependencies: (p) => (p.target ? [p.target] : []),
  apply: boltMesh,
};

/** Light behind something that moves, in the place of the mesh (fx/energy/trail.ts). */
export const trailModifier: ModifierDef<typeof trailSchema> = {
  type: 'TRAIL',
  label: 'Trail',
  category: 'GENERATE',
  description: 'A trail of light where the object was in the moments before, in the place of the mesh',
  schema: trailSchema,
  timeDependent: true,
  history: () => ({ objects: [], input: true }),
  apply: trailMesh,
};

/** Drops that run down a face, in the place of the mesh (fx/energy/tears.ts). */
export const tearsModifier: ModifierDef<typeof tearsSchema> = {
  type: 'TEARS',
  label: 'Tears',
  category: 'GENERATE',
  description:
    'Tears that run down the mesh of a face along given ways, in the place of the mesh (character.tears)',
  schema: tearsSchema,
  timeDependent: true,
  dependencies: (p) => (p.target ? [p.target] : []),
  objectTypes: { target: ['MESH'] },
  apply: tearsMesh,
};

/** Something that burns away or appears along an uneven front (fx/energy/dissolve.ts). */
export const dissolveModifier: ModifierDef<typeof dissolveSchema> = {
  type: 'DISSOLVE',
  label: 'Dissolve',
  category: 'DEFORM',
  description: 'Burns the mesh away, or has it appear, along an uneven glowing front',
  schema: dissolveSchema,
  timeDependent: true,
  history: () => ({ objects: [], input: false }),
  apply: dissolved,
};
