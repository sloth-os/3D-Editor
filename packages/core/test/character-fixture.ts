import * as Y from 'yjs';
import { FOLLOW_PROP } from '../src/clips/follow';
import { SceneDoc } from '../src/doc/scene-doc';
import { createEditorState, createOperatorRegistry, type OperatorContext } from '../src/operators';

/** An empty scene with the operators, for tests of film characters. */
export function scene() {
  const doc = SceneDoc.create({ empty: true });
  const reg = createOperatorRegistry();
  const reports: string[] = [];
  const ctx: OperatorContext = {
    doc,
    state: createEditorState(),
    origin: doc.origin,
    source: 'test',
    report: (level, message) => void reports.push(`${level}: ${message}`),
  };
  const run = (id: string, p: unknown = {}): any => {
    const r = reg.run(ctx, id, p);
    if (!r.ok) throw new Error(`${id}: ${r.error}`);
    return r.result;
  };
  const create = (p: Record<string, unknown> = {}) =>
    run('character.create', { detail: 0, location: [0, 0, 0], ...p });
  const undo = () =>
    new Y.UndoManager(doc.sharedTypes(), { trackedOrigins: new Set([doc.origin]), captureTimeout: 0 });
  return { doc, ctx, reports, run, create, undo };
}

/** What is wrong with the chains a character lists for the follow-through, or null. */
export function followProblem(doc: SceneDoc, id: string): string | null {
  const o = doc.getObject(id)!;
  const bones = new Map(doc.getArmature(o.data!)!.bones.map((b) => [b.name, b]));
  const listed = o.custom_props?.[FOLLOW_PROP];
  const chains: { name: string; bones: string[]; stiffness: number }[] = listed
    ? JSON.parse(String(listed))
    : [];
  const swinging = [...bones.keys()].filter((n) => /^(hair_|ear_tip|tail_swing|scarf_|cape_|coat_)/.test(n));
  if (swinging.length && !chains.length) return 'bones that swing, and no chains';
  for (const c of chains) {
    if (!(c.stiffness > 0)) return `${c.name}: no stiffness`;
    for (const [i, name] of c.bones.entries()) {
      const b = bones.get(name);
      if (!b) return `${c.name}: no bone '${name}'`;
      if (i && b.parent !== c.bones[i - 1]) return `${name} does not hang from ${c.bones[i - 1]}`;
    }
  }
  return null;
}
