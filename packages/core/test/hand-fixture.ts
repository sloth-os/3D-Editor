import * as Y from 'yjs';
import { SceneDoc, createEditorState, createOperatorRegistry, type OperatorContext } from '../src';

/** An empty project with operators run by hand, each one step to undo. */
export function handSession() {
  const doc = SceneDoc.create({ empty: true });
  const um = new Y.UndoManager(doc.sharedTypes(), { trackedOrigins: new Set([doc.origin]) });
  const registry = createOperatorRegistry();
  const ctx = {
    doc,
    state: createEditorState(),
    origin: doc.origin,
    source: 'test',
    report: () => {},
  } as unknown as OperatorContext;
  const run = (id: string, params?: unknown) => {
    um.stopCapturing();
    return registry.run<any>(ctx, id, params);
  };
  const ok = (id: string, params?: unknown) => {
    const r = run(id, params);
    if (!r.ok) throw new Error(`${id}: ${r.error}`);
    return r.result;
  };
  return { doc, um, ctx, run, ok };
}
