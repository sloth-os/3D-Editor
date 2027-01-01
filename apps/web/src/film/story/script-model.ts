import { isCapitals, type FountainScript, type FountainType, type ScriptScene } from '@3d-editor/core';

/*
 * What the script page knows of a screenplay while it is typed (docs/film-interface.md, "The script"):
 * what each line is, what Enter and Tab make of it, and which names, places and hours it proposes. Pure:
 * texts and places in, texts and places out.
 */

/** What a line is on the page; TITLE: the title page; BLANK: nothing stands in it. */
export type LineKind = FountainType | 'TITLE' | 'BLANK';

/** The kinds a line can be turned into. */
export const LINE_KINDS = [
  { value: 'SCENE_HEADING', label: 'Scene heading' },
  { value: 'ACTION', label: 'Action' },
  { value: 'CHARACTER', label: 'Character' },
  { value: 'PARENTHETICAL', label: 'How it is said' },
  { value: 'DIALOGUE', label: 'Dialogue' },
  { value: 'TRANSITION', label: 'Transition' },
] as const;
export type SetKind = (typeof LINE_KINDS)[number]['value'];

/** `to` is not included; `at`: where the caret stands afterwards, in the new text. */
export interface ScriptEdit {
  from: number;
  to: number;
  text: string;
  at: number;
}

export const applyEdit = (text: string, e: ScriptEdit): string =>
  text.slice(0, e.from) + e.text + text.slice(e.to);

/** What each line of the text is. */
export function lineKinds({ source, elements }: FountainScript): LineKind[] {
  const out: LineKind[] = [];
  let e = 0;
  let from = 0;
  const first = elements[0]?.from ?? source.length;
  for (const line of source.split('\n')) {
    while (e < elements.length && (elements[e].to ?? 0) <= from && e + 1 < elements.length) e++;
    if (!line.trim() && elements[e]?.type !== 'BONEYARD') out.push('BLANK');
    else out.push(from < first ? 'TITLE' : (elements[e]?.type ?? 'ACTION'));
    from += line.length + 1;
  }
  return out;
}

/** The line a place is in: its number from 0, where it begins and what stands in it. */
export function lineAt(text: string, at: number): { index: number; from: number; to: number; text: string } {
  const from = text.lastIndexOf('\n', at - 1) + 1;
  const next = text.indexOf('\n', at);
  const to = next < 0 ? text.length : next;
  let index = 0;
  for (let i = text.indexOf('\n'); i >= 0 && i < from; i = text.indexOf('\n', i + 1)) index++;
  return { index, from, to, text: text.slice(from, to) };
}

/**
 * Enter: a cue and a bracket are followed by what is said, right under them; everything else by an empty
 * line, as Fountain wants it. In an empty line, and with Shift, it is one line.
 */
export function enter(text: string, from: number, to: number, kind: LineKind, plain = false): ScriptEdit {
  const line = lineAt(text, from);
  // the bracket that closes how a line is said stays with it
  if (kind === 'PARENTHETICAL' && from === to && text.slice(from, line.to).trim() === ')')
    from = to = line.to;
  const one =
    plain ||
    !line.text.trim() ||
    kind === 'CHARACTER' ||
    kind === 'PARENTHETICAL' ||
    kind === 'TITLE' ||
    kind === 'BONEYARD' ||
    // in the middle of what somebody says
    (kind === 'DIALOGUE' && from < line.to);
  const put = one ? '\n' : '\n\n';
  return { from, to, text: put, at: from + put.length };
}

const HEAD = /^\s*(?:int|ext|est|int\.?\/ext|i\/e)[. ]/i;
export const isHeading = (line: string): boolean => HEAD.test(line) || /^\.[^.]/.test(line);

/** A line without the marks that force what it is. */
const bare = (line: string, kind: LineKind): string => {
  const t = line.trim();
  if (kind === 'PARENTHETICAL') return t.replace(/^\(/, '').replace(/\)$/, '');
  if (kind === 'TRANSITION') return t.replace(/^>\s*/, '');
  return t.replace(/^[!@]/, '').replace(/^\.(?=[^.])/, '');
};

/** Turns the line at a place into another kind of line, with the empty lines it needs around it. */
export function setKind(text: string, at: number, was: LineKind, kind: SetKind): ScriptEdit {
  const line = lineAt(text, at);
  const words = bare(line.text, was);
  const above = line.from > 0 ? lineAt(text, line.from - 1).text : '';
  const under = line.to < text.length ? lineAt(text, line.to + 1).text : '';
  let now = words;
  let caret: number | null = null;
  switch (kind) {
    case 'SCENE_HEADING':
      now = words.toUpperCase();
      if (!HEAD.test(now)) now = `INT. ${now}`;
      break;
    case 'CHARACTER':
      now = words.toUpperCase();
      if (now && !isCapitals(now)) now = `@${words}`;
      break;
    case 'TRANSITION':
      now = words.toUpperCase();
      if (!/TO:$/.test(now)) now = `> ${now}`;
      break;
    case 'PARENTHETICAL':
      now = `(${words})`;
      caret = now.length - 1;
      break;
    case 'ACTION':
      // (capitals under an empty line would read as a name)
      if (isHeading(words) || (isCapitals(words) && under.trim()) || /TO:$/.test(words)) now = `!${words}`;
      break;
    case 'DIALOGUE':
      break;
  }
  const inSpeech = kind === 'DIALOGUE' || kind === 'PARENTHETICAL';
  // what is said stands right under its name
  if (inSpeech && !above.trim() && line.from > 1) {
    const over = lineAt(text, line.from - 2);
    if (isCapitals(over.text))
      return { from: over.to, to: line.to, text: `\n${now}`, at: over.to + 1 + (caret ?? now.length) };
  }
  const before = !inSpeech && above.trim() ? '\n' : '';
  const after = !inSpeech && kind !== 'CHARACTER' && under.trim() ? '\n' : '';
  return {
    from: line.from,
    to: line.to,
    text: before + now + after,
    at: line.from + before.length + (caret ?? now.length),
  };
}

export const HOURS = [
  'DAY',
  'NIGHT',
  'MORNING',
  'EVENING',
  'DAWN',
  'DUSK',
  'CONTINUOUS',
  'LATER',
  'MOMENTS LATER',
];

export interface Suggestions {
  /** The stretch of the text a choice replaces. */
  from: number;
  to: number;
  options: string[];
}

/** The words the script page proposes at a place; null: none. */
export function suggest(
  text: string,
  at: number,
  /** What the line is, or is meant to become. */
  kind: LineKind,
  known: { names: readonly string[]; places: readonly string[]; scenes: readonly ScriptScene[] },
): Suggestions | null {
  const line = lineAt(text, at);
  if (at !== line.to) return null;
  const typed = line.text;
  const of = (from: number, part: string, all: readonly string[]): Suggestions | null => {
    const p = part.toUpperCase();
    const options = [...new Set(all)].filter((x) => x.toUpperCase().startsWith(p) && x.toUpperCase() !== p);
    return options.length ? { from, to: line.to, options: options.slice(0, 8) } : null;
  };
  if (kind === 'SCENE_HEADING') {
    const m = /^(\s*(?:INT\.?\/EXT|I\/E|INT|EXT|EST)\.? +)(.*)$/i.exec(typed);
    if (!m) return of(line.from, typed, ['INT. ', 'EXT. ', 'INT./EXT. ']);
    const dash = m[2].lastIndexOf(' - ');
    if (dash >= 0) return of(line.from + m[1].length + dash + 3, m[2].slice(dash + 3), HOURS);
    return of(line.from + m[1].length, m[2], known.places);
  }
  const above = line.from > 0 ? lineAt(text, line.from - 1).text : '';
  const cue = kind === 'CHARACTER' || (!above.trim() && typed.length > 1 && isCapitals(typed));
  if (!cue) return null;
  const open = typed.lastIndexOf('(');
  if (open > 0) return of(line.from + open, typed.slice(open), ['(V.O.)', '(O.S.)', "(CONT'D)"]);
  // whoever spoke before the last one comes first: people answer each other
  const scene = known.scenes.find((x) => x.from <= line.from && line.from <= x.to);
  const spoke = (scene?.lines ?? []).map((l) => l.speaker).reverse();
  const last = spoke[0];
  const order = [
    ...spoke.filter((n) => n !== last),
    ...(scene?.characters ?? []).filter((n) => n !== last),
    ...known.names,
  ];
  return of(line.from, typed, last ? [...order.filter((n) => n !== last), last] : order);
}

/** The scene a place of the script is in. */
export const sceneAt = (scenes: readonly ScriptScene[], at: number): ScriptScene | null =>
  scenes.find((x) => at >= x.from && at < x.to) ??
  (scenes.length && at >= scenes[scenes.length - 1].from ? scenes[scenes.length - 1] : null);

/** A length on the page as film people write it: '2 3/8'. */
export function pagesOf(eighths: number): string {
  const whole = Math.floor(eighths / 8);
  const rest = Math.round(eighths - whole * 8);
  if (!whole) return `${Math.max(1, rest)}/8`;
  return rest ? `${whole} ${rest}/8` : String(whole);
}

export const minutesOf = (seconds: number): string => {
  const t = Math.round(seconds);
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`;
};
