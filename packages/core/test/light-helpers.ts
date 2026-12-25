import { expect } from 'vitest';
import { createEditorState, createOperatorRegistry, type OperatorContext } from '../src/operators';
import { SceneDoc } from '../src/doc/scene-doc';

const registry = createOperatorRegistry();

/** An empty project and its operators: `run` gives the result, `fail` what was wrong. */
export function setup() {
  const doc = SceneDoc.create({ empty: true });
  const reports: string[] = [];
  const ctx: OperatorContext = {
    doc,
    state: createEditorState(),
    origin: { type: 'test' },
    source: 'test',
    report: (_level, message) => reports.push(message),
  };
  const run = (id: string, params: unknown = {}): any => {
    const r = registry.run(ctx, id, params);
    if (!r.ok) throw new Error(`${id}: ${r.error}`);
    return r.result;
  };
  const fail = (id: string, params: unknown) => {
    const r = registry.run(ctx, id, params);
    expect(r.ok, JSON.stringify(params)).toBe(false);
    return { code: r.code, error: r.error! };
  };
  return { doc, ctx, run, fail, reports };
}
