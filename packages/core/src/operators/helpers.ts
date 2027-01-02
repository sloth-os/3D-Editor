import { z } from 'zod';
import type { Mat4, Vec3 } from '../math/types';
import { invert4, multiply4 } from '../math/mat4';
import { transformDirection3, transformPoint3 } from '../math/vec3';
import type { SceneDoc } from '../doc/scene-doc';
import type { ObjectData } from '../doc/types';
import { decodeFloat32, encodeFloat32 } from '../mesh/shape-keys';
import type { MeshData } from '../mesh/types';
import { vertexCount } from '../mesh/types';
import type { MeshSelection } from '../mesh/selection';
import { flushSelection, selectedVertexSet } from '../mesh/selection';
import { carryVertexLayers, tracingVertices, vertexTraceOf } from '../mesh/trace';
import { DESK_PROPS, FILM_CHARACTER_PROP } from '../desk/props';
import { FrameState } from '../eval/frame-state';
import type { EditorMode, OperatorContext } from './context';
import { OperatorError } from './context';

export const vec3 = z.tuple([z.number(), z.number(), z.number()]);
export const vec4 = z.tuple([z.number(), z.number(), z.number(), z.number()]);
export const optionalVec3 = vec3.optional();

/** Existing selected objects (in selection order). */
export function selectedObjects(ctx: OperatorContext): ObjectData[] {
  const out: ObjectData[] = [];
  for (const id of ctx.state.selectedIds) {
    const o = ctx.doc.getObject(id);
    if (o) out.push(o);
  }
  return out;
}

/** Custom property of a lamp that is a part of the prop it hangs under: it is copied and deleted with it. */
export const PART_LAMP = 'part_lamp';

/**
 * Objects and what is a part of them: the lamps of a prop, the body and the clothes of a film character, with
 * `actors` also the limbs of the desk's own figures.
 */
export function withParts(doc: SceneDoc, ids: readonly string[], actors = false): string[] {
  const all = new Set(ids);
  const objects = doc.listObjects();
  const figures = new Set(
    objects
      .filter((o) => all.has(o.id) && (actors || o.custom_props?.[FILM_CHARACTER_PROP] !== undefined))
      .map((o) => o.id),
  );
  for (const o of objects)
    if (o.parent && figures.has(o.parent) && o.custom_props?.[DESK_PROPS.actor] === o.parent) all.add(o.id);
  for (const o of objects)
    if (o.type === 'LIGHT' && o.custom_props?.[PART_LAMP] && o.parent && all.has(o.parent)) all.add(o.id);
  return [...all];
}

export function activeObject(ctx: OperatorContext): ObjectData | null {
  return ctx.state.activeId ? ctx.doc.getObject(ctx.state.activeId) : null;
}

/** Replaces the selection (and active object). */
export function setSelection(
  ctx: OperatorContext,
  ids: string[],
  active: string | null = ids[ids.length - 1] ?? null,
): void {
  ctx.state.selectedIds = [...new Set(ids)];
  ctx.state.activeId = active;
}

/** Resolves ids or names to object ids; throws for unknown references. */
export function resolveObjectIds(ctx: OperatorContext, refs: string[] | undefined): string[] {
  if (!refs || refs.length === 0) return selectedObjects(ctx).map((o) => o.id);
  // many references: one name index instead of a scan of the scene per name (the first object of a
  // name wins, as in SceneDoc.findObjectByName)
  let byName: Map<string, string> | null = null;
  if (refs.length > 16) {
    byName = new Map();
    for (const o of ctx.doc.listObjects()) if (!byName.has(o.name)) byName.set(o.name, o.id);
  }
  return refs.map((r) => {
    const id = byName ? (ctx.doc.getObject(r)?.id ?? byName.get(r)) : ctx.doc.resolveObject(r)?.id;
    if (!id) throw new OperatorError(`Object '${r}' not found`, 'NOT_FOUND');
    return id;
  });
}

/** Modes that hold nothing which is not stored: operators on objects work in them as in Object Mode. */
const STORED_MODES: ReadonlySet<EditorMode> = new Set([
  'OBJECT',
  'POSE',
  'TEXTURE_PAINT',
  'WEIGHT_PAINT',
  'EDIT_ARMATURE',
]);

export function pollObjectMode(ctx: OperatorContext): true | string {
  return STORED_MODES.has(ctx.state.mode) ? true : 'Operator requires Object Mode';
}

export function pollHasSelection(ctx: OperatorContext): true | string {
  return selectedObjects(ctx).length > 0 ? true : 'No objects selected';
}

export function pollEditMesh(ctx: OperatorContext): true | string {
  if (ctx.state.mode !== 'EDIT') return 'Operator requires Edit Mode';
  const o = activeObject(ctx);
  if (!o || o.type !== 'MESH' || !o.data) return 'Active object is not a mesh';
  return true;
}

export interface EditTarget {
  object: ObjectData;
  meshId: string;
  /** Immutable current mesh (clone before modifying). */
  mesh: MeshData;
  selection: MeshSelection;
  /**
   * Object world matrix where the scene shows the object at the current frame (animation, a bone
   * or another parent, poses and constraints included), as Blender's Edit Mode tools use it.
   */
  matrix: Mat4;
}

/** The mesh being edited in edit mode. Throws OperatorError if not in mesh edit mode. */
export function editTarget(ctx: OperatorContext): EditTarget {
  const p = pollEditMesh(ctx);
  if (p !== true) throw new OperatorError(p, 'POLL_FAILED');
  const object = activeObject(ctx)!;
  const mesh = ctx.doc.getMesh(object.data!);
  if (!mesh) throw new OperatorError('Mesh data missing', 'FAILED');
  let matrix: Mat4 | null = null;
  return {
    object,
    meshId: object.data!,
    mesh,
    selection: ctx.state.meshSelection,
    // evaluated once, when a tool needs it
    get matrix(): Mat4 {
      return (matrix ??=
        new FrameState(ctx.doc, ctx.state.frame).world(object.id) ?? ctx.doc.worldMatrix(object.id));
    },
  };
}

/**
 * Runs a tool on the mesh of a datablock; when the datablock has weights or shape keys, the tool's result
 * knows where its vertices come from (mesh/trace.ts) and `setEditedMesh` takes them over.
 */
export function editingMesh<T>(doc: SceneDoc, meshId: string, mesh: MeshData, run: () => T): T {
  return doc.hasVertexLayers(meshId) ? tracingVertices(mesh, run) : run();
}

/** Stores the result of a tool, with the weights and shape keys its vertices take over. */
export function setEditedMesh(doc: SceneDoc, meshId: string, before: MeshData, mesh: MeshData): void {
  const layers = layersFor(doc, meshId, before, mesh);
  doc.setMesh(meshId, mesh);
  layers(meshId);
}

/**
 * Stores a mesh whose vertices were moved and are the same ones otherwise: its shape keys keep their distance to it, as
 * in Blender, so that an expression changes a sculpted face by as much as it changed the one before.
 */
export function setMovedMesh(doc: SceneDoc, meshId: string, mesh: MeshData): void {
  const before = doc.getMesh(meshId)!.positions;
  const by = before.length === mesh.positions.length ? mesh.positions.map((x, i) => x - before[i]) : [];
  const keys = by.some((d) => d !== 0) ? doc.getShapeKeys(meshId) : [];
  doc.transact(() => {
    doc.setMesh(meshId, mesh);
    if (!keys.length) return;
    doc.setShapeKeys(
      meshId,
      keys.map((k) => {
        const at = decodeFloat32(k.data);
        return at.length === by.length ? { ...k, data: encodeFloat32(at.map((x, i) => x + by[i])) } : k;
      }),
    );
  });
}

/** Stores a part a tool took off a mesh as a mesh of its own, with its weights and shape keys. */
export function addPartMesh(
  doc: SceneDoc,
  name: string,
  from: string,
  before: MeshData,
  part: MeshData,
): string {
  const layers = layersFor(doc, from, before, part);
  const id = doc.addMesh(name, part);
  layers(id);
  return id;
}

/** Reads what the vertices of a tool's result take over from the mesh `from`; the function writes it. */
function layersFor(doc: SceneDoc, from: string, before: MeshData, after: MeshData): (to: string) => void {
  const trace = vertexTraceOf(after);
  if (!trace) return () => {};
  const layers = { groups: doc.getVertexGroups(from), keys: doc.getShapeKeys(from) };
  const next = carryVertexLayers(layers, before, after, trace);
  return (to) => {
    if (next.groups.length) doc.setVertexGroups(to, next.groups);
    if (next.keys.length) doc.setShapeKeys(to, next.keys);
  };
}

/** Writes an edited mesh back to the document and updates the (flushed) edit selection. */
export function commitEdit(
  ctx: OperatorContext,
  target: EditTarget,
  mesh: MeshData,
  selection: MeshSelection,
): void {
  setEditedMesh(ctx.doc, target.meshId, target.mesh, mesh);
  ctx.state.meshSelection = flushSelection(mesh, selection, ctx.state.selectMode);
}

/** World-space positions of the selected vertices of the edit mesh. */
export function selectedWorldVerts(target: EditTarget): Vec3[] {
  const out: Vec3[] = [];
  const m = target.mesh;
  for (const v of selectedVertexSet(m, target.selection)) {
    if (v >= vertexCount(m)) continue;
    out.push(
      transformPoint3(target.matrix, [m.positions[v * 3], m.positions[v * 3 + 1], m.positions[v * 3 + 2]]),
    );
  }
  return out;
}

/** Converts a world-space point into an object's local space. */
export function worldToLocal(matrix: Mat4, p: Vec3): Vec3 {
  return transformPoint3(invert4(matrix), p);
}

export function worldDirToLocal(matrix: Mat4, d: Vec3): Vec3 {
  return transformDirection3(invert4(matrix), d);
}

/** World matrix of `objWorld` expressed relative to `parentWorld` (local = P⁻¹·W). */
export function relativeTo(parentWorld: Mat4, world: Mat4): Mat4 {
  return multiply4(invert4(parentWorld), world);
}
