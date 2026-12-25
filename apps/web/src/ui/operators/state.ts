import { signal } from '@preact/signals';
import { registry } from '../../editor/editor';
import type { ProjectSession } from '../../project/session';
import { requiredParams } from './schemas';

/*
 * The operator window's state (OperatorWindow.tsx draws it), and what was typed into the forms of the
 * operators in a project: kept while the project is open, so that a form comes back as it was left.
 */

export interface OperatorRequest {
  id: string;
  /** Values the form starts with. */
  params?: Record<string, unknown>;
  /** New for each request, so that asking again for the same operator starts its form anew. */
  serial: number;
}

/** The operator whose window is open; null: none. */
export const operatorWindow = signal<OperatorRequest | null>(null);
let serial = 0;

/** Opens the window of an operator with its form, whether it can run now or not. */
export function openOperator(id: string, params?: Record<string, unknown>): void {
  if (registry.has(id)) operatorWindow.value = { id, params, serial: ++serial };
}

export function closeOperator(): void {
  operatorWindow.value = null;
}

/** Whether running `id` without parameters cannot do: it needs some that have no default. */
export function needsParams(id: string): boolean {
  return requiredParams(id).length > 0;
}

/** What was last given in a project's forms, by operator (`panel:operator` for a panel's own). */
const drafts = new WeakMap<object, Map<string, Record<string, unknown>>>();

export function draftsOf(s: ProjectSession): Map<string, Record<string, unknown>> {
  let of = drafts.get(s.view);
  if (!of) drafts.set(s.view, (of = new Map()));
  return of;
}

/** The operators used last from the search and the window, the latest first. */
const recentOf = new WeakMap<object, string[]>();
const MOST_RECENT = 8;

export function recentOperators(s: ProjectSession | null): readonly string[] {
  return (s && recentOf.get(s.view)) ?? [];
}

export function usedOperator(s: ProjectSession, id: string): void {
  recentOf.set(s.view, [id, ...recentOperators(s).filter((x) => x !== id)].slice(0, MOST_RECENT));
}

/**
 * The last run that was made from a form: which operation, and how long it took. The Adjust Last
 * Operation panel stays away from it, for the form changes it itself, also one opened anew.
 */
export const formRun = signal<{ serial: number; ms: number } | null>(null);
