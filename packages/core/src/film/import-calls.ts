/*
 * What brings files into a project, as calls of operators that follow one another: whoever took the files apart (the
 * server) says what is to be done, and whoever holds the project (an agent's session, a browser with its own undo) does it.
 */

export interface ImportCall {
  operator: string;
  /** A value `$<name>` stands for the id the call of that name gave. */
  params: Record<string, unknown>;
  /** The name by which later calls speak of what this one makes, and the field of its result with its id. */
  as?: string;
  id?: string;
}

/** Runs the calls one after the other; their results. `run` throws when one fails. */
export function runImportCalls(
  calls: readonly ImportCall[],
  run: (operator: string, params: Record<string, unknown>) => unknown,
): unknown[] {
  const made = new Map<string, unknown>();
  const filled = (v: unknown): unknown =>
    typeof v === 'string' && v.startsWith('$') && made.has(v.slice(1))
      ? made.get(v.slice(1))
      : Array.isArray(v)
        ? v.map(filled)
        : v && typeof v === 'object'
          ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, filled(x)]))
          : v;
  return calls.map((c) => {
    const result = run(c.operator, filled(c.params) as Record<string, unknown>);
    if (c.as) made.set(c.as, (result as Record<string, unknown> | undefined)?.[c.id ?? 'id']);
    return result;
  });
}
