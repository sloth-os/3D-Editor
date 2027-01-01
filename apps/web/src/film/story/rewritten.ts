import type { SceneChanges, ScriptChange, ScriptScene } from '@3d-editor/core';

/*
 * Where on the script page stands what the shots do not have yet (docs/film-interface.md, "What the shots do not
 * have yet"): the changes the core finds in a scene (film/script-changes.ts), as marks beside the lines.
 */

/** How a line of the page is marked. `other`: with an asterisk; `gone`: with a dash for what stood after it. */
export interface LineMark {
  kind: 'other' | 'gone';
  /** What the shots have instead. */
  note: string;
}

const quoted = (t: string): string => `“${t.length > 160 ? `${t.slice(0, 159)}…` : t}”`;

/** What a change says to whoever rests the pointer on it. */
export function changeNote(p: Pick<ScriptChange, 'is' | 'speaker' | 'text' | 'was'>): string {
  switch (p.is) {
    case 'NEW':
      return 'No shot has this yet';
    case 'REWORDED':
      return `The shots have ${quoted(p.was ?? '')}`;
    case 'GONE':
      return `Gone here, and still in the shots: ${p.speaker && `${p.speaker}: `}${quoted(p.text)}`;
    case 'MOVED':
      return 'The shots have this at another place';
    default:
      return '';
  }
}

/** The stretch of the script a line, a sentence of the action or a title stands in; null: it is gone. */
export function placeOf(text: string, scene: ScriptScene, p: ScriptChange): [number, number] | null {
  const part = p.part === null ? undefined : scene.parts[p.part];
  if (!part) return null;
  if (part.type === 'LINE') return [part.line.from, part.line.to];
  const words = p.title ? part.beat.super : p.text;
  const at = text.indexOf(words, part.from);
  return at >= 0 && at + words.length <= part.to ? [at, at + words.length] : [part.from, part.to];
}

/** The marks of a page by its lines, counted from 0. */
export function pageMarks(
  text: string,
  scenes: readonly { scene: ScriptScene; changes: SceneChanges }[],
): Map<number, LineMark> {
  const starts = [0];
  for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1)) starts.push(i + 1);
  const lineAt = (at: number): number => {
    let [a, b] = [0, starts.length - 1];
    while (a < b) {
      const m = (a + b + 1) >> 1;
      if (starts[m] <= at) a = m;
      else b = m - 1;
    }
    return a;
  };
  const out = new Map<number, LineMark>();
  const add = (line: number, kind: LineMark['kind'], note: string): void => {
    const was = out.get(line);
    if (!was) out.set(line, { kind, note });
    else if (!was.note.split('\n').includes(note))
      out.set(line, { kind: was.kind === 'other' ? 'other' : kind, note: `${was.note}\n${note}` });
  };
  for (const { scene, changes } of scenes) {
    let last = lineAt(scene.from);
    for (const p of changes.parts) {
      const at = placeOf(text, scene, p);
      if (!at) {
        add(last, 'gone', changeNote(p));
        continue;
      }
      const [first, end] = [lineAt(at[0]), lineAt(Math.max(at[0], at[1] - 1))];
      if (p.is !== 'KEPT') for (let i = first; i <= end; i++) add(i, 'other', changeNote(p));
      last = Math.max(last, end);
    }
  }
  return out;
}
