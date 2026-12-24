import { WordIndex, type OperatorInfo } from '@3d-editor/core';

/*
 * Finding an operator among several hundred by plain words, and telling its parameters in little room: a
 * JSON schema of all of them takes more than most clients let a tool answer with.
 */

const indexes = new WeakMap<readonly OperatorInfo[], WordIndex<OperatorInfo>>();

/** What an operator does, in one sentence. */
export const firstSentence = (text: string): string => /^.*?[.:](?=\s|$)/s.exec(text)?.[0] ?? text;

function indexOf(list: readonly OperatorInfo[]): WordIndex<OperatorInfo> {
  let index = indexes.get(list);
  if (!index) {
    index = new WordIndex(list, (o) => {
      const first = firstSentence(o.description);
      return [
        [o.id.replace(/[._]/g, ' '), 10],
        [o.label, 8],
        [o.category, 4],
        [first, 3],
        [o.description.slice(first.length), 1.5],
        [
          Object.keys((o.parameters as Schema).properties ?? {})
            .join(' ')
            .replace(/_/g, ' '),
          2,
        ],
      ] as const;
    });
    indexes.set(list, index);
  }
  return index;
}

/** How well a text as it stands meets an operator: its id, the start of a word, somewhere in a word. */
function meets(o: OperatorInfo, phrase: string): number {
  const id = o.id.toLowerCase();
  if (id === phrase) return 100;
  // 'rain' is a word of its own, and no part of constraint_add; 'bevel' begins bevel_depth
  const from = (text: string): boolean => {
    for (let at = text.indexOf(phrase); at >= 0; at = text.indexOf(phrase, at + 1))
      if (at === 0 || !/[\p{L}\p{N}]/u.test(text[at - 1])) return true;
    return false;
  };
  const label = o.label.toLowerCase();
  const about = o.description.toLowerCase();
  if (from(id)) return 12;
  if (from(label)) return 8;
  if (from(about)) return 1;
  return id.includes(phrase) || label.includes(phrase) || about.includes(phrase) ? 0.05 : 0;
}

/**
 * The operators that answer `text`, the best first: those that have its words, those that hold it as it
 * stands, and `named`, the ones that bring in what the words name (libraryOperators). `all`: the whole
 * catalogue (its index is kept).
 */
export function searchOperators(
  all: readonly OperatorInfo[],
  text: string,
  o: {
    among?: (o: OperatorInfo) => boolean;
    named?: readonly { operator: string; score: number }[];
  } = {},
): OperatorInfo[] {
  const among = o.among ?? (() => true);
  const phrase = text.trim().toLowerCase();
  if (!phrase) return all.filter(among);
  const scores = new Map(
    indexOf(all)
      .search(text, among)
      .map((x) => [x.item, x.score]),
  );
  for (const x of all) {
    const at = among(x) ? meets(x, phrase) : 0;
    if (at) scores.set(x, (scores.get(x) ?? 0) + at);
  }
  // a thing that is called what is asked for says more than a description, and the first of them most
  o.named?.forEach(({ operator, score }, i) => {
    const x = all.find((y) => y.id === operator && among(y));
    if (x) scores.set(x, (scores.get(x) ?? 0) + score * Math.max(0.5, 1.5 - 0.2 * i));
  });
  return [...scores].sort((a, b) => b[1] - a[1]).map(([x]) => x);
}

interface Schema {
  type?: string | string[];
  properties?: Record<string, Schema>;
  required?: string[];
  items?: Schema | false;
  prefixItems?: Schema[];
  additionalProperties?: Schema | boolean;
  anyOf?: Schema[];
  oneOf?: Schema[];
  enum?: unknown[];
  const?: unknown;
  default?: unknown;
}

/** Choices told of an enum: the rest is counted. */
const MAX_CHOICES = 60;

function typeOf(s: Schema): string {
  if (s.const !== undefined) return JSON.stringify(s.const);
  if (s.enum) {
    const told = s.enum.slice(0, MAX_CHOICES).map((v) => String(v));
    if (s.enum.length > told.length) told.push(`… ${s.enum.length - told.length} more`);
    return told.join('|');
  }
  const either = s.anyOf ?? s.oneOf;
  if (either) return [...new Set(either.map(typeOf))].join(' or ');
  if (s.prefixItems) return `[${s.prefixItems.map(typeOf).join(', ')}]`;
  if (s.type === 'array') return `${s.items ? wrapped(typeOf(s.items)) : 'any'}[]`;
  if (s.type === 'object' || s.properties) {
    if (s.properties && Object.keys(s.properties).length) return `{${fields(s)}}`;
    const v = s.additionalProperties;
    return v && typeof v === 'object' ? `{name: ${typeOf(v)}}` : 'object';
  }
  if (Array.isArray(s.type)) return s.type.join(' or ');
  return s.type ?? 'any';
}

const wrapped = (t: string): string => (/[| ]/.test(t) && !/^[[{]/.test(t) ? `(${t})` : t);

function fields(s: Schema): string {
  const needed = new Set(s.required ?? []);
  return Object.entries(s.properties ?? {})
    .map(([name, v]) => {
      const set = v.default !== undefined && typeof v.default !== 'object' ? ` = ${String(v.default)}` : '';
      // a parameter with a default need not be given, though its schema lists it as there
      return `${name}${needed.has(name) && v.default === undefined ? '' : '?'}: ${typeOf(v)}${set}`;
    })
    .join(', ');
}

/** Parameters in one line: names, types, choices and defaults, `?` after what may be left out. */
export const operatorSignature = (parameters: unknown): string => fields((parameters ?? {}) as Schema);
