import { z } from 'zod';
import type { ModifierData, ObjectData } from '../doc/types';
import { FrameState } from '../eval/frame-state';
import { invert4, multiply4 } from '../math/mat4';
import type { Mat4, Vec3 } from '../math/types';
import { transformPoint3 } from '../math/vec3';
import { encodeFloat32 } from '../mesh/shape-keys';
import { getModifierDef } from '../modifiers';
import { newId } from '../util/id';
import { uniqueName } from '../util/names';
import { meshTarget, targetVertices } from './armature';
import { defineOperator, type OperatorRegistry } from './registry';
import { OperatorError, type OperatorContext } from './context';

/*
 * Hooks: an empty (or another object) that moves chosen vertices of a mesh through a HOOK modifier.
 */

const meshRef = z.string().optional().describe('Mesh object, by name or id (default: active object)');

function worldOf(ctx: OperatorContext, id: string): Mat4 {
  return new FrameState(ctx.doc, ctx.state.frame).world(id) ?? ctx.doc.worldMatrix(id);
}

/** Where the mesh lies seen from the hook. */
function binding(ctx: OperatorContext, mesh: string, hook: string): number[] {
  const m = multiply4(invert4(worldOf(ctx, hook)), worldOf(ctx, mesh));
  if (!m.every(Number.isFinite))
    throw new OperatorError('The hook has a scale of 0 on an axis: give it a scale first', 'INVALID_PARAMS');
  return [...m];
}

function hookOf(o: ObjectData, name: string | undefined): ModifierData {
  const hooks = o.modifiers.filter((m) => m.type === 'HOOK');
  const found = name === undefined ? hooks[0] : hooks.find((m) => m.name === name || m.id === name);
  if (!found)
    throw new OperatorError(
      hooks.length
        ? `'${o.name}' has no hook '${name}' (hooks: ${hooks.map((m) => `'${m.name}'`).join(', ')})`
        : `'${o.name}' has no hook: make one with object.hook_add`,
      'NOT_FOUND',
    );
  return found;
}

export function registerMeshHookOperators(reg: OperatorRegistry): void {
  reg.register(
    defineOperator({
      id: 'object.hook_add',
      label: 'Hook',
      description:
        'Let an object move vertices of a mesh: makes a vertex group of the chosen vertices, an empty in their ' +
        'middle (or takes `hook`) and a bound HOOK modifier. Key the empty and the vertices follow. Vertices: ' +
        'the selection in Edit Mode, or `indices`. Returns the names of the hook, the group and the modifier.',
      category: 'Mesh',
      redoable: true,
      schema: z.object({
        object: meshRef,
        indices: z
          .array(z.number().int().min(0))
          .max(1_000_000)
          .optional()
          .describe('Vertex indices (default: the selection in Edit Mode)'),
        hook: z.string().optional().describe('Object that moves them, by name or id (default: a new empty)'),
        location: z
          .array(z.number())
          .length(3)
          .optional()
          .describe('World place of the new empty (default: the middle of the vertices)'),
        name: z.string().min(1).default('Hook').describe('Name of the empty, the group and the modifier'),
        falloff_radius: z
          .number()
          .min(0)
          .max(10000)
          .default(0)
          .describe('Distance from the hook where the pull ends (0: all vertices follow fully)'),
        falloff_type: z
          .enum(['NONE', 'SMOOTH', 'SPHERE', 'ROOT', 'SHARP', 'LINEAR', 'CONSTANT'])
          .default('SMOOTH')
          .describe('How the pull fades with the distance'),
      }),
      execute(ctx, p) {
        const { object, meshId, n } = meshTarget(ctx, p.object);
        const editing = ctx.state.mode === 'EDIT' && ctx.state.activeId === object.id;
        if (!p.indices && !editing)
          throw new OperatorError(
            'Say which vertices follow: select them in Edit Mode or pass `indices`',
            'INVALID_PARAMS',
          );
        const verts = targetVertices(ctx, object, n, p.indices);
        if (!verts.length)
          throw new OperatorError('No vertices are selected: select those that shall follow', 'POLL_FAILED');
        const given = p.hook === undefined ? null : ctx.doc.resolveObject(p.hook);
        if (p.hook !== undefined && !given)
          throw new OperatorError(`Object '${p.hook}' not found`, 'NOT_FOUND');
        if (given?.id === object.id)
          throw new OperatorError('A mesh cannot be its own hook: use another object', 'INVALID_PARAMS');
        for (let up = given; up; up = up.parent ? (ctx.doc.getObject(up.parent) ?? null) : null)
          if (up.parent === object.id)
            throw new OperatorError(
              `'${given!.name}' is a child of '${object.name}' and moves with it: clear its parent first`,
              'INVALID_PARAMS',
            );
        const mesh = ctx.doc.getMesh(meshId)!;
        const c: Vec3 = [0, 0, 0];
        for (const v of verts) for (let k = 0; k < 3; k++) c[k] += mesh.positions[v * 3 + k] / verts.length;
        const id =
          given?.id ??
          ctx.doc.addObject({
            type: 'EMPTY',
            name: p.name,
            empty_display_type: 'SPHERE',
            empty_display_size: Math.max(0.02, Math.min(1, spread(mesh.positions, verts, c) * 0.5)),
            location: (p.location as Vec3 | undefined) ?? transformPoint3(worldOf(ctx, object.id), c),
          });
        const groups = ctx.doc.getVertexGroups(meshId);
        const group = uniqueName(p.name, new Set(groups.map((g) => g.name)));
        const w = new Float32Array(n);
        for (const v of verts) w[v] = 1;
        ctx.doc.setVertexGroups(meshId, [...groups, { name: group, weights: encodeFloat32(w) }]);
        const mod: ModifierData = {
          id: newId(),
          name: uniqueName(p.name, new Set(object.modifiers.map((m) => m.name))),
          type: 'HOOK',
          show_viewport: true,
          show_render: true,
          show_in_editmode: true,
          show_expanded: true,
          params: {
            ...(getModifierDef('HOOK')!.schema.parse({}) as Record<string, unknown>),
            object: id,
            vertex_group: group,
            falloff_radius: p.falloff_radius,
            falloff_type: p.falloff_type,
            matrix_inverse: binding(ctx, object.id, id),
          },
        };
        // vertex groups fit the mesh only before modifiers that add vertices
        const at = object.modifiers.findIndex((m) => getModifierDef(m.type)?.category !== 'DEFORM');
        const place = at < 0 ? object.modifiers.length : at;
        ctx.doc.updateObject(object.id, {
          modifiers: [...object.modifiers.slice(0, place), mod, ...object.modifiers.slice(place)],
        });
        return {
          object: object.id,
          hook: id,
          hook_name: ctx.doc.getObject(id)!.name,
          vertex_group: group,
          modifier: mod.name,
          vertices: verts.length,
        };
      },
    }),
  );

  reg.register(
    defineOperator({
      id: 'object.hook_reset',
      label: 'Reset Hook',
      description:
        'Bind a hook anew where it is now: the vertices go back to their places in the mesh and follow from here.',
      category: 'Mesh',
      schema: z.object({
        object: meshRef,
        modifier: z.string().optional().describe('Name of the hook modifier (default: the first hook)'),
      }),
      execute(ctx, p) {
        const { object } = meshTarget(ctx, p.object);
        const mod = hookOf(object, p.modifier);
        const hook = mod.params?.object;
        if (typeof hook !== 'string' || !ctx.doc.getObject(hook))
          throw new OperatorError(
            `The hook '${mod.name}' has no object: set one with object.modifier_set`,
            'INVALID_PARAMS',
          );
        const params = { ...mod.params, matrix_inverse: binding(ctx, object.id, hook) };
        ctx.doc.updateObject(object.id, {
          modifiers: object.modifiers.map((m) => (m.id === mod.id ? { ...m, params } : m)),
        });
        return { object: object.id, modifier: mod.name };
      },
    }),
  );
}

function spread(p: readonly number[], verts: readonly number[], c: Vec3): number {
  let far = 0;
  for (const v of verts)
    far = Math.max(far, Math.hypot(p[v * 3] - c[0], p[v * 3 + 1] - c[1], p[v * 3 + 2] - c[2]));
  return far;
}
