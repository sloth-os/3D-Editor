import { z } from 'zod';
import type { Vec3 } from '../math/types';
import type { MeshData } from '../mesh/types';
import { meshStats } from '../mesh/types';
import type { MeshSelection } from '../mesh/selection';
import { flushSelection } from '../mesh/selection';
import type { MeshOpResult } from '../mesh/ops/types';
import { OperatorError, type OperatorContext } from './context';
import { defineOperator, type OperatorRegistry } from './registry';
import {
  commitEdit,
  editingMesh,
  editTarget,
  pollEditMesh,
  worldDirToLocal,
  type EditTarget,
} from './helpers';

/*
 * How the tools of Edit Mode become operators: they read the edit mesh and the local edit selection, run a
 * pure function of `../mesh/ops`, and commit the result as one undo step.
 */

/** Result reported by every edit-mode operator. */
export interface MeshEditSummary {
  vertices: number;
  edges: number;
  faces: number;
  selected_verts: number;
  selected_edges: number;
  selected_faces: number;
}

export function meshEditSummary(mesh: MeshData, sel: MeshSelection): MeshEditSummary {
  const s = meshStats(mesh);
  return {
    vertices: s.vertices,
    edges: s.edges,
    faces: s.faces,
    selected_verts: sel.verts.size,
    selected_edges: sel.edges.size,
    selected_faces: sel.faces.size,
  };
}

/** What a mesh tool gives its operator: the mesh, the selection and what the answer tells besides. */
export type MeshToolResult = MeshOpResult & { info?: Record<string, unknown> };

export interface EditOpDef<S extends z.ZodType> {
  id: string;
  label: string;
  description: string;
  schema: S;
  category?: string;
  redoable?: boolean;
  poll?: (ctx: OperatorContext) => true | string;
  run(ctx: OperatorContext, t: EditTarget, p: z.infer<S>): MeshToolResult;
}

export interface SelectOpDef<S extends z.ZodType> {
  id: string;
  label: string;
  description: string;
  schema: S;
  poll?: (ctx: OperatorContext) => true | string;
  run(
    ctx: OperatorContext,
    t: EditTarget,
    p: z.infer<S>,
  ): MeshSelection | { selection: MeshSelection; info: Record<string, unknown> };
}

/** The tools of a registry that change a mesh, for previews. */
const tools = new WeakMap<OperatorRegistry, Map<string, EditOpDef<z.ZodType>>>();

/**
 * What the tool `id` would make of the edit mesh, without storing it: what a browser shows while a hand
 * guides the tool. Throws what the operator would refuse with.
 */
export function previewMeshTool(
  reg: OperatorRegistry,
  ctx: OperatorContext,
  id: string,
  params: Record<string, unknown> = {},
): MeshToolResult & { object: string } {
  const def = tools.get(reg)?.get(id);
  if (!def) throw new OperatorError(`'${id}' is no tool that changes a mesh`, 'NOT_FOUND');
  const ready = (def.poll ?? pollEditMesh)(ctx);
  if (ready !== true) throw new OperatorError(ready, 'POLL_FAILED');
  const t = editTarget(ctx);
  const p = def.schema.safeParse(params);
  if (!p.success) throw new OperatorError(p.error.issues[0]?.message ?? 'Invalid values', 'INVALID_PARAMS');
  return { ...def.run(ctx, t, p.data), object: t.object.id };
}

/** The two ways to register a tool of Edit Mode: one that changes the mesh, one that only selects. */
export function meshToolRegistrar(reg: OperatorRegistry) {
  /** Mesh-changing operator: one undo step, the result selection becomes the edit selection. */
  const edit = <S extends z.ZodType>(def: EditOpDef<S>) => {
    if (!tools.has(reg)) tools.set(reg, new Map());
    tools.get(reg)!.set(def.id, def as unknown as EditOpDef<z.ZodType>);
    reg.register(
      defineOperator({
        id: def.id,
        label: def.label,
        description: def.description,
        category: def.category ?? 'Mesh',
        redoable: def.redoable ?? true,
        schema: def.schema,
        poll: def.poll ?? pollEditMesh,
        execute(ctx, p) {
          const t = editTarget(ctx);
          const r = editingMesh(ctx.doc, t.meshId, t.mesh, () => def.run(ctx, t, p));
          commitEdit(ctx, t, r.mesh, r.selection);
          return { ...meshEditSummary(r.mesh, ctx.state.meshSelection), ...r.info };
        },
      }),
    );
  };

  /** Selection-only operator: changes the local edit selection, not the document. */
  const select = <S extends z.ZodType>(def: SelectOpDef<S>) =>
    reg.register(
      defineOperator({
        id: def.id,
        label: def.label,
        description: def.description,
        category: 'Select',
        undo: false,
        schema: def.schema,
        poll: def.poll ?? pollEditMesh,
        execute(ctx, p) {
          const t = editTarget(ctx);
          const r = def.run(ctx, t, p);
          const [selection, info] = 'selection' in r ? [r.selection, r.info] : [r, {}];
          ctx.state.meshSelection = flushSelection(t.mesh, selection, ctx.state.selectMode);
          return { ...meshEditSummary(t.mesh, ctx.state.meshSelection), ...info };
        },
      }),
    );
  return { edit, select };
}

export const edgePair = z.tuple([z.number().int().min(0), z.number().int().min(0)]);
export const WORLD = 'world space';

export const dirToLocal = (t: EditTarget, v: readonly number[]): Vec3 =>
  worldDirToLocal(t.matrix, [v[0], v[1], v[2]]);
