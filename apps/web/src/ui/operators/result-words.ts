import { getShots, type SceneDoc } from '@3d-editor/core';

/*
 * What an operator answers, in words. Operators return plain data an agent can go on with (ids, names,
 * numbers, warnings); the forms show the same data to a person: a line for each part, things by their
 * names, warnings apart. Pure.
 */

export interface ResultLine {
  label: string;
  value: string;
}

export interface ResultWords {
  /** The answer in a sentence, when it is one. */
  text: string | null;
  lines: ResultLine[];
  /** Parts of the answer that are left out of the lines. */
  more: number;
  warnings: string[];
}

const WARNINGS = new Set([
  'warnings',
  'warning',
  'problems',
  'hint',
  'hints',
  'note',
  'to_do',
  'acting_to_do',
]);
const MOST_LINES = 9;
const MOST_ITEMS = 5;
const MOST_LETTERS = 160;

type Names = (id: string) => string | null;

/** The names of what ids stand for in a project. */
export function namesOf(doc: SceneDoc): Names {
  let shots: Map<string, string> | null = null;
  return (id) => {
    shots ??= new Map(getShots(doc).map((x) => [x.id, x.name]));
    const o = doc.getObject(id);
    return (
      o?.name ??
      shots.get(id) ??
      doc.getMaterial(id)?.name ??
      doc.getCollection(id)?.name ??
      doc.getImage(id)?.name ??
      doc.getSound(id)?.name ??
      doc.getStrip(id)?.name ??
      doc.getAction(id)?.name ??
      doc.getFont(id)?.name ??
      doc.getMarker(id)?.name ??
      null
    );
  };
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v);

function label(key: string): string {
  return key.replace(/_/g, ' ').replace(/^\p{L}/u, (c) => c.toUpperCase());
}

function clip(text: string): string {
  return text.length > MOST_LETTERS ? `${text.slice(0, MOST_LETTERS - 1).trimEnd()}…` : text;
}

function number(n: number): string {
  return Number.isInteger(n) ? String(n) : String(+n.toFixed(Math.abs(n) < 1 ? 3 : 2));
}

function words(v: unknown, names: Names, depth: number): string {
  if (v === null || v === undefined) return 'none';
  if (typeof v === 'boolean') return v ? 'yes' : 'no';
  if (typeof v === 'number') return number(v);
  if (typeof v === 'string') return names(v) ?? v;
  if (Array.isArray(v)) {
    if (!v.length) return 'none';
    if (v.length <= 4 && v.every((x) => typeof x === 'number')) return `(${v.map(number).join(', ')})`;
    const shown = v.slice(0, MOST_ITEMS).map((x) => words(x, names, depth + 1));
    const rest = v.length - shown.length;
    return `${shown.join(depth === 0 && v.some(isRecord) ? '; ' : ', ')}${rest > 0 ? ` and ${rest} more` : ''}`;
  }
  if (!isRecord(v)) return '';
  const name = v.name ?? v.label ?? v.title;
  if (depth > 0 && typeof name === 'string' && name) {
    return name;
  }
  return Object.entries(v)
    .filter(([, x]) => x !== null && x !== undefined && (depth === 0 || !isRecord(x)))
    .slice(0, MOST_ITEMS)
    .map(([k, x]) => `${k.replace(/_/g, ' ')} ${words(x, names, depth + 1)}`)
    .join(', ');
}

/** An operator's answer for a person. */
export function resultWords(result: unknown, names: Names = () => null): ResultWords {
  const out: ResultWords = { text: null, lines: [], more: 0, warnings: [] };
  if (result === null || result === undefined || result === true) return { ...out, text: 'Done' };
  if (!isRecord(result)) {
    const text = Array.isArray(result)
      ? result.length
        ? words(result, names, 0)
        : 'Nothing found'
      : words(result, names, 0);
    return { ...out, text: clip(text) };
  }
  const said = new Set<string>();
  for (const [key, v] of Object.entries(result)) {
    if (WARNINGS.has(key)) {
      const list = Array.isArray(v) ? v : [v];
      for (const x of list) {
        const text =
          typeof x === 'string' ? x : isRecord(x) ? String(x.message ?? x.text ?? words(x, names, 0)) : '';
        if (text) out.warnings.push(text);
      }
      continue;
    }
    // what is not there needs no line
    if (v === null || v === undefined || v === '' || (Array.isArray(v) && !v.length)) continue;
    if (isRecord(v) && Object.values(v).every((x) => x === null || x === undefined)) continue;
    if (Array.isArray(v) && v.every((x) => x === null || x === undefined)) continue;
    const value = clip(words(v, names, 0));
    // an id beside the name of the same thing says nothing new
    if (typeof v === 'string' && said.has(value)) continue;
    said.add(value);
    if (out.lines.length < MOST_LINES) out.lines.push({ label: label(key), value });
    else out.more++;
  }
  if (!out.lines.length && !out.warnings.length) out.text = 'Done';
  return out;
}

/** The objects an answer names, for selecting them: `created` first, then what its ids stand for. */
export function objectsIn(result: unknown, doc: SceneDoc, created: readonly string[] = []): string[] {
  const found = new Set(created.filter((id) => doc.getObject(id)));
  if (found.size) return [...found];
  const look = (v: unknown, depth: number) => {
    if (typeof v === 'string') {
      if (doc.getObject(v)) found.add(v);
    } else if (depth < 3 && Array.isArray(v)) v.slice(0, 100).forEach((x) => look(x, depth + 1));
    else if (depth < 3 && isRecord(v)) Object.values(v).forEach((x) => look(x, depth + 1));
  };
  look(result, 0);
  return [...found];
}
