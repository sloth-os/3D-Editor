import { ropeMesh, ropeSchema } from '../fx/cloth/rope';
import type { ModifierDef } from './registry';

/** Ropes, chains and hanging bridges drawn on the lines of a mesh (fx/cloth/rope.ts). */
export const ropeModifier: ModifierDef<typeof ropeSchema> = {
  type: 'ROPE',
  label: 'Rope',
  category: 'GENERATE',
  description: 'Draws the lines of a mesh as ropes, chains or a hanging bridge, with a thing at the end',
  schema: ropeSchema,
  dependencies: (p) => (p.load ? [p.load] : []),
  apply: (mesh, p, ctx) => ropeMesh(mesh, p, p.load ? (ctx.getObjectMesh(p.load)?.mesh ?? null) : null),
};
