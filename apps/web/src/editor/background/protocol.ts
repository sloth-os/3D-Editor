import type { EditorState, OperatorError, ReportLevel } from '@3d-editor/core';
import type { DocPayload } from '../../render/protocol';

/* Messages between the page and the worker that runs operators for it (editor/background/run.ts). */

export type OperatorRequest = { id: number } & (
  { type: 'doc'; doc: DocPayload } | { type: 'run'; operator: string; params: unknown; state: EditorState }
);

/** What the operator is at now, while it runs (answers nothing). */
export interface OperatorProgress {
  about: string;
}

/** A run that came to an end. */
export interface OperatorOutcome {
  ok: boolean;
  /** With `ok: false`: why. What it had changed by then is not handed over. */
  error?: string;
  code?: OperatorError['code'];
  /** The parameters with their defaults filled in. */
  params: unknown;
  result: unknown;
  reports: { level: ReportLevel; message: string }[];
  /** What it changed in the document (a Yjs update); null: nothing. */
  update: Uint8Array | null;
  /** What it changed in the editor's state: the selection, the frame. */
  state: Partial<EditorState>;
  durationMs: number;
}
