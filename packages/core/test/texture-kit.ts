import { expect } from 'vitest';
import * as Y from 'yjs';
import { SceneDoc, createEditorState, createOperatorRegistry } from '../src';
import type { OperatorContext } from '../src/operators';

/** A project with its operators, for the tests of the texture library. */
export function setup() {
  const doc = SceneDoc.create({ empty: true });
  const reg = createOperatorRegistry();
  const reports: string[] = [];
  const state = createEditorState();
  const ctx = {
    doc,
    state,
    origin: doc.origin,
    source: 'mcp',
    report: (level: string, message: string) => reports.push(`${level} ${message}`),
  } as unknown as OperatorContext;
  const ok = (id: string, p?: unknown): any => {
    const r = reg.run(ctx, id, p);
    if (!r.ok) throw new Error(`${id}: ${r.error}`);
    return r.result;
  };
  const fail = (id: string, p?: unknown): string => {
    const r = reg.run(ctx, id, p);
    expect(r.ok, `${id} should be refused`).toBe(false);
    return (r as { error: string }).error;
  };
  /** A box with a material of its own; its id. */
  const box = (name: string, at: number[], scale: number[], color = '#c04030'): string => {
    ok('mesh.primitive_cube_add', { size: 1, location: at });
    const id = state.activeId!;
    const material = doc.addMaterial({
      name: `${name} Stuff`,
      base_color: [parseInt(color.slice(1, 3), 16) / 255, 0.2, 0.1, 1],
    });
    doc.updateObject(id, { name, scale: scale as [number, number, number], material_slots: [material] });
    return id;
  };
  /** An undo stack like the editor's: one step per operator. */
  const history = () =>
    new Y.UndoManager(doc.sharedTypes(), { trackedOrigins: new Set([doc.origin]), captureTimeout: 0 });
  return { doc, ok, fail, box, reports, state, ctx, reg, history };
}
