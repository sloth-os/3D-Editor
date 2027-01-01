import {
  SceneDoc,
  createEditorState,
  createOperatorRegistry,
  type EditorState,
  type OperatorRegistry,
} from '@3d-editor/core';
import * as Y from 'yjs';
import type { Answer } from '../../playback/doc-thread';
import type { OperatorOutcome, OperatorProgress, OperatorRequest } from './protocol';

/*
 * The work of the operator worker: runs an operator on its own copy of the document and hands back what
 * changed. A run that failed leaves a copy that is no longer the page's: it is thrown away.
 */

/** Serves the requests that come to the worker (or to its stand-in on the page), one after the other. */
export function serveOperators(
  post: (r: Answer | OperatorProgress, transfer: Transferable[]) => void,
): (r: OperatorRequest) => void {
  let doc: SceneDoc | null = null;
  let key = '';
  let registry: OperatorRegistry | null = null;

  const perform = (r: Extract<OperatorRequest, { type: 'run' }>): OperatorOutcome => {
    if (!doc) throw new Error('No document yet');
    registry ??= createOperatorRegistry();
    const state = createEditorState(r.state);
    const updates: Uint8Array[] = [];
    const keep = (u: Uint8Array) => updates.push(u);
    doc.ydoc.on('update', keep);
    const res = registry.run(
      {
        doc,
        state,
        origin: doc.origin,
        source: 'ui',
        report: () => undefined,
        progress: (about) => post({ about }, []),
      },
      r.operator,
      r.params,
    );
    doc.ydoc.off('update', keep);
    if (!res.ok) doc = null;
    const changed = Object.entries(state).filter(([k, v]) => v !== r.state[k as keyof EditorState]);
    return {
      ok: res.ok,
      error: res.error,
      code: res.code,
      params: res.params,
      result: res.result,
      reports: res.reports,
      update: res.ok && updates.length ? Y.mergeUpdates(updates) : null,
      state: res.ok ? (Object.fromEntries(changed) as Partial<EditorState>) : {},
      durationMs: res.durationMs,
    };
  };

  return (r) => {
    try {
      if (r.type === 'doc') {
        if (r.doc.kind === 'full') {
          doc = SceneDoc.fromUpdate(r.doc.update);
          key = r.doc.key;
        } else if (doc && r.doc.key === key) Y.applyUpdate(doc.ydoc, r.doc.update);
        else throw new Error('The document is needed whole');
        return post({ id: r.id, ok: true, result: null }, []);
      }
      const result = perform(r);
      post({ id: r.id, ok: true, result }, result.update ? [result.update.buffer] : []);
    } catch (e) {
      post({ id: r.id, ok: false, error: e instanceof Error ? e.message : String(e) }, []);
    }
  };
}
