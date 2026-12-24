import { invert4 } from '../math/mat4';
import { clothAt, clothSchema } from '../fx/cloth/simulate';
import type { ModifierDef } from './registry';

/*
 * Cloth: what comes before it in the stack is the shape it is held in, what it gives hangs, lies and flies
 * (fx/cloth/).
 */
export const clothModifier: ModifierDef<typeof clothSchema> = {
  type: 'CLOTH',
  label: 'Cloth',
  category: 'DEFORM',
  description: 'Cloth that hangs from where it is held, lies on things and flies in the wind',
  schema: clothSchema,
  timeDependent: true,
  dependencies: (p) => [...p.colliders, ...p.wearer, ...p.follow.map((f) => f.object)],
  history: (p) => ({
    objects: [...p.colliders, ...p.wearer, ...p.follow.map((f) => f.object)],
    input: true,
    air: true,
  }),
  apply(mesh, p, ctx) {
    const at = clothAt(mesh, p, ctx);
    const m = at && invert4(ctx.objectMatrix);
    if (!at || !m) return mesh;
    const positions = new Array<number>(at.length);
    for (let i = 0; i < at.length; i += 3) {
      const [x, y, z] = [at[i], at[i + 1], at[i + 2]];
      positions[i] = m[0] * x + m[4] * y + m[8] * z + m[12];
      positions[i + 1] = m[1] * x + m[5] * y + m[9] * z + m[13];
      positions[i + 2] = m[2] * x + m[6] * y + m[10] * z + m[14];
    }
    return { ...mesh, positions };
  },
};
