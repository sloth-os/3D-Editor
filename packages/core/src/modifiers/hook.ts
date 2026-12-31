import { z } from 'zod';
import type { Mat4 } from '../math/types';
import { invert4, multiply4 } from '../math/mat4';
import { vertexCount } from '../mesh/types';
import { vertexGroupWeights } from '../mesh/shape-keys';
import type { ModifierDef } from './registry';
import { withPositions, zObjectRef } from './util';

const schema = z.object({
  object: zObjectRef('Object that moves the vertices (an empty)'),
  vertex_group: z.string().default('').describe('The vertices it moves, with their weights (empty: all)'),
  strength: z.number().min(0).max(1).default(1).describe('How much of the way the vertices follow'),
  falloff_type: z
    .enum(['NONE', 'SMOOTH', 'SPHERE', 'ROOT', 'SHARP', 'LINEAR', 'CONSTANT'])
    .default('SMOOTH')
    .describe('How the pull fades with the distance from the hook'),
  falloff_radius: z
    .number()
    .min(0)
    .max(10000)
    .default(0)
    .describe('Distance where the pull ends (0: it does not fade)'),
  matrix_inverse: z
    .array(z.number())
    .length(16)
    .nullable()
    .default(null)
    .describe('Where the mesh lay seen from the hook when it was bound (set by object.hook_add)'),
});

function fade(type: z.infer<typeof schema>['falloff_type'], t: number): number {
  const x = 1 - t;
  switch (type) {
    case 'NONE':
    case 'CONSTANT':
      return 1;
    case 'LINEAR':
      return x;
    case 'SHARP':
      return x * x;
    case 'ROOT':
      return Math.sqrt(x);
    case 'SPHERE':
      return Math.sqrt(Math.max(0, 1 - t * t));
    default:
      return 3 * x * x - 2 * x * x * x;
  }
}

export const hookModifier: ModifierDef<typeof schema> = {
  type: 'HOOK',
  label: 'Hook',
  category: 'DEFORM',
  description:
    'An object moves chosen vertices: move, turn and key it, and the vertices follow (a flag at its pole, a handle ' +
    'that is pressed, a mouth without a rig). Add it with object.hook_add in Edit Mode, which makes the vertex group ' +
    'and the empty and binds them.',
  schema,
  dependencies: (p) => (p.object ? [p.object] : []),
  disabled: (p, ctx) =>
    !p.object || ctx.objectType(p.object) === null
      ? 'has no object'
      : p.strength === 0
        ? 'has a strength of 0'
        : null,
  apply(mesh, p, ctx) {
    const n = vertexCount(mesh);
    const hook = p.object ? (ctx.getObjectMatrix?.(p.object) ?? null) : null;
    if (!n || !hook) return mesh;
    if (!p.matrix_inverse)
      throw new Error(
        'the hook is not bound to the mesh: use object.hook_add in Edit Mode with the vertices selected',
      );
    let weight: Float32Array | null = null;
    if (p.vertex_group) {
      const g = ctx.vertexGroups?.find((x) => x.name === p.vertex_group);
      if (!g) throw new Error(`vertex group '${p.vertex_group}' not found`);
      if (g.weights.byteLength >> 2 !== n)
        throw new Error(
          'the vertex group does not match the mesh: place the hook above modifiers that add vertices',
        );
      weight = vertexGroupWeights(g, n);
    }
    const bound = p.matrix_inverse as unknown as Mat4;
    const move = multiply4(multiply4(invert4(ctx.objectMatrix), hook), bound);
    if (move.every((x, i) => Math.abs(x - (i % 5 === 0 ? 1 : 0)) < 1e-12)) return mesh;
    const c = invert4(bound).slice(12, 15);
    const out = mesh.positions.slice();
    for (let v = 0; v < n; v++) {
      let w = p.strength * (weight ? weight[v] : 1);
      if (!w) continue;
      const [x, y, z] = [out[v * 3], out[v * 3 + 1], out[v * 3 + 2]];
      if (p.falloff_radius > 0 && p.falloff_type !== 'NONE') {
        const d = Math.hypot(x - c[0], y - c[1], z - c[2]) / p.falloff_radius;
        if (d >= 1) continue;
        w *= fade(p.falloff_type, d);
      }
      for (let k = 0; k < 3; k++) {
        const q = move[k] * x + move[4 + k] * y + move[8 + k] * z + move[12 + k];
        out[v * 3 + k] += (q - out[v * 3 + k]) * w;
      }
    }
    return withPositions(mesh, out);
  },
};
