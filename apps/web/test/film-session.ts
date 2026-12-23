import * as Y from 'yjs';
import { signal } from '@preact/signals';
import { SceneDoc, SceneEvaluator } from '@3d-editor/core';
import { EditorStateSignals, ViewState } from '../src/editor/state';
import type { ProjectSession } from '../src/project/session';

/** A project session on `doc` without storage, sync or presence, with undo like the editor's. */
export function filmSession(doc: SceneDoc = SceneDoc.create()): ProjectSession {
  const undo = new Y.UndoManager(doc.sharedTypes(), {
    trackedOrigins: new Set([doc.origin]),
    captureTimeout: 0,
  });
  const revision = signal(0);
  doc.onChange(() => revision.value++);
  return {
    id: 'film-test',
    doc,
    undo,
    state: new EditorStateSignals(),
    view: new ViewState(),
    evaluator: new SceneEvaluator(doc),
    revision,
    undoRevision: signal(0),
    peers: signal([]),
    title: signal('The Kite'),
    provider: null,
    webdav: null,
    currentOperator: null,
    schedulePresence: () => undefined,
    sceneStats: () => ({ objects: 3, vertices: 8, faces: 6, triangles: 12 }),
  } as unknown as ProjectSession;
}

/**
 * Stands in for window.matchMedia: every query matches while `narrow`; set() tells the listeners, as a
 * browser does when the window is resized or turned.
 */
export function fakeMatchMedia() {
  const listeners = new Set<() => void>();
  const media = {
    narrow: false,
    set(narrow: boolean) {
      media.narrow = narrow;
      for (const l of [...listeners]) l();
    },
    matchMedia: (query: string) =>
      ({
        get matches() {
          return media.narrow;
        },
        media: query,
        addEventListener: (_: string, l: () => void) => listeners.add(l),
        removeEventListener: (_: string, l: () => void) => listeners.delete(l),
      }) as unknown as MediaQueryList,
  };
  return media;
}
