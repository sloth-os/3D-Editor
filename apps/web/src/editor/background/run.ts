import { signal } from '@preact/signals';
import * as Y from 'yjs';
import { createEditorState, type EditorState, type OperatorSource, type RunResult } from '@3d-editor/core';
import { session as openSession, toast } from '../../app/store';
import { DocThread, pageWorker, type Answer, type WorkerLike } from '../../playback/doc-thread';
import type { ProjectSession } from '../../project/session';
import { registry } from '../editor';
import { logInfo, runOperator } from '../runner';
import { serveOperators } from './engine';
import type { OperatorOutcome, OperatorProgress, OperatorRequest } from './protocol';

/*
 * Operators that take seconds or minutes run in a worker, on a copy of the document
 * (docs/film-interface.md, "What takes long"): the page goes on meanwhile, says what is being done, and can
 * stop it. What the operator changed comes back in one piece and is one step of the undo, as if it had run
 * here. Changes made meanwhile stay, as with somebody else's.
 */

/** Operators that can take longer than a page may stand still. */
const SLOW: ReadonlySet<string> = new Set([
  'anim.fix_surface',
  'film.quickstart',
  'film.conform',
  'film.costume',
  'film.perform',
  'film.take_use',
  'film.shots_from_script',
  'film.check',
  'light_rig.auto',
  'look.exposure_check',
  'look.match',
  'set.create',
  'set.update',
  'sound.design',
  'sound.foley',
  'texture.bake',
  'texture.decal',
  'texture.dress',
  'texture.generate',
]);

export const isSlow = (id: string): boolean => SLOW.has(id);

export interface BackgroundRun {
  operator: string;
  label: string;
  /** What it is at now. */
  about: string;
  /** When it began (performance.now). */
  since: number;
  stop(): void;
}

/** The operator that runs in the background now; one at a time. */
export const backgroundRun = signal<BackgroundRun | null>(null);

type Message = Answer | OperatorProgress;

export const operatorWorker = (): WorkerLike<Message> =>
  typeof Worker === 'function'
    ? new Worker(new URL('./operator.worker.ts', import.meta.url), { type: 'module', name: 'operators' })
    : pageWorker<OperatorRequest, Message>((post) => serveOperators((r) => post(r)));

class Stopped extends Error {}

/** The parts of the editor's state an operator can read. */
function plainState(s: EditorState): EditorState {
  const keys = Object.keys(createEditorState()) as (keyof EditorState)[];
  return Object.fromEntries(keys.map((k) => [k, s[k]])) as unknown as EditorState;
}

/**
 * Runs an operator in the worker. Resolves with what `runOperator` would have given, or with null when it
 * was stopped, or when another one is running (which it says).
 */
export async function runInBackground(
  s: ProjectSession,
  id: string,
  params?: unknown,
  source: OperatorSource = 'ui',
  worker: () => WorkerLike<Message> = operatorWorker,
): Promise<RunResult | null> {
  const other = backgroundRun.peek();
  if (other) {
    toast(`${other.label} is still at work: wait for it, or stop it`, 'warning');
    return null;
  }
  const label = registry.get(id)?.label ?? id;
  const thread = new DocThread<OperatorRequest, OperatorProgress>(worker, ({ about }) => {
    const now = backgroundRun.peek();
    if (now) backgroundRun.value = { ...now, about };
  });
  const stop = () => thread.stop(new Stopped());
  backgroundRun.value = { operator: id, label, about: '', since: performance.now(), stop };
  // (the project can be closed meanwhile)
  const off = openSession.subscribe((now) => now !== s && now !== null && stop());
  try {
    thread.send(s.doc, s.revision.peek());
    const done = await thread.ask<OperatorOutcome>({
      type: 'run',
      operator: id,
      params,
      state: plainState(s.state),
    });
    return runOperator(s, registry, id, params, source, undefined, (ctx) => {
      for (const r of done.reports) ctx.report(r.level, r.message);
      if (done.update) Y.applyUpdate(s.doc.ydoc, done.update, s.doc.origin);
      Object.assign(s.state, done.state);
      const { ok, error, code, result, reports, durationMs } = done;
      return { ok, result, error, ...(code ? { code } : {}), reports, durationMs, params: done.params };
    });
  } catch (e) {
    if (e instanceof Stopped) return null;
    const error = `${label} could not be done: ${e instanceof Error ? e.message : String(e)}`;
    logInfo('ERROR', error, id);
    toast(error, 'error');
    return { ok: false, error, reports: [], durationMs: 0, params };
  } finally {
    off();
    thread.stop();
    backgroundRun.value = null;
  }
}
