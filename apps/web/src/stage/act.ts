import { runResult as runShown } from '../editor/editor';
import { runInBackground } from '../editor/background/run';
import { lastOperator } from '../editor/runner';
import type { ProjectSession } from '../project/session';

/*
 * Operators run by the panels of this folder. What an operator was given is changed in the panel itself, so
 * the form of the last operation does not open over the viewport.
 */

export function runResult(id: string, params?: unknown): ReturnType<typeof runShown> {
  const r = runShown(id, params);
  if (r?.ok) lastOperator.value = null;
  return r;
}

export const run = (id: string, params?: unknown): boolean => runResult(id, params)?.ok ?? false;

/** One that takes long: in the background, and null when it was stopped. */
export async function runLong(
  s: ProjectSession,
  id: string,
  params?: unknown,
): ReturnType<typeof runInBackground> {
  const r = await runInBackground(s, id, params);
  if (r?.ok) lastOperator.value = null;
  return r;
}
