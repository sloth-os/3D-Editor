/*
 * Fountain 1.1, the plain-text screenplay format the film's script is kept in (docs/film-editing.md): a
 * parser and a writer. Fountain says what a line is by how it looks: a heading begins with INT. or EXT.,
 * a character's name stands in capitals over what it says, everything else is action.
 *
 * Nothing is lost: each piece keeps the exact text it was read from (`raw`), and the pieces cover the
 * whole script, so writing a script that was only read gives it back character by character. A piece a
 * program made or changed has no `raw` and is written in the standard form, with a forcing mark where the
 * line would read as something else.
 *
 * Any text can be read, in time proportional to its length. Where Fountain's rules would turn common
 * slips into nonsense the parser is lenient: a heading needs no blank line around it, a name that is a
 * character elsewhere starts a cue without one, and a note or a boneyard that is never closed is plain
 * text.
 */

export const FOUNTAIN_TYPES = [
  'SCENE_HEADING',
  'ACTION',
  'CHARACTER',
  'DIALOGUE',
  'PARENTHETICAL',
  'LYRICS',
  'TRANSITION',
  'CENTERED',
  'PAGE_BREAK',
  'SECTION',
  'SYNOPSIS',
  'NOTE',
  'BONEYARD',
] as const;
export type FountainType = (typeof FOUNTAIN_TYPES)[number];

/** A piece of the script: a heading, a paragraph of action, a character's cue, what it says … */
export interface FountainElement {
  type: FountainType;
  /**
   * Its text without the marks that say what it is; line breaks are \n. Emphasis marks stay
   * (fountainPlain takes them off). CHARACTER: the name alone.
   */
  text: string;
  /** SCENE_HEADING: the number between # marks, null without one. */
  scene_number?: string | null;
  /** CHARACTER: what stands in parentheses after the name: 'V.O.', 'O.S.', "CONT'D". */
  extensions?: string[];
  /** CHARACTER: spoken at the same time as the cue before it (a ^ after the name). */
  dual?: boolean;
  /** SECTION: how deep it is, 1 for an act. */
  depth?: number;
  /** Notes standing inside the piece ([[ … ]]), which its text leaves out. */
  notes?: string[];
  /** Where it stands in the text it was read from: first character, the one after its last, and line from 1. */
  from?: number;
  to?: number;
  line?: number;
  /**
   * The exact text it was read from, up to the next piece. Remove it when you change the piece: the
   * writer then writes it anew.
   */
  raw?: string;
}

/** An entry of the title page: 'Title', 'Author', 'Draft date' … A value may have several lines. */
export interface FountainField {
  key: string;
  value: string;
  raw?: string;
}

export interface FountainScript {
  title_page: FountainField[];
  elements: FountainElement[];
  /** The text it was read from ('' for one a program made). */
  source: string;
}

/** Capitals: at least one letter that has a case, and none in lower case (ß has no capital of its own). */
export function isCapitals(text: string): boolean {
  const t = text.includes('ß') ? text.replace(/ß/g, 'S') : text;
  return t === t.toUpperCase() && t !== t.toLowerCase();
}

const HEADING = /^(?:INT\.?\s?\/\s?EXT|EXT\.?\s?\/\s?INT|I\s?\/\s?E|E\s?\/\s?I|INT|EXT)[. ]\s*\S/i;
/** EST alone is a word of several languages, INNEN and AUSSEN are German ones: in capitals, with the dot. */
const HEADING_CAPS = /^(?:EST|INNEN|AU(?:SS|ß)EN|INNEN\s?\/\s?AU(?:SS|ß)EN|I\s?\/\s?A)\.\s*\S/;
const SCENE_NUMBER = /\s*#\s*([\p{L}\p{N}][\p{L}\p{N}.-]*)\s*#\s*$/u;
/** Transitions people write without the TO: Fountain asks for. */
const TRANSITION =
  /^(?:[^a-z]*\bTO:|FADE (?:IN|OUT|UP|AWAY)[.:]?|(?:FADE|CUT|SMASH CUT|SLOW FADE|DISSOLVE) TO (?:BLACK|WHITE)[.:]?|IRIS (?:IN|OUT)[.:]?)$/;
const EXTENSIONS = /(?:\s*\([^()]*\))+\s*$/;
/** A title page is one when a key of it is one of these. */
const TITLE_KEYS =
  /^(?:title|credit|authors?|written by|source|draft(?: date)?|date|contact(?: info)?|copyright|notes?|revision|format|logline|episode|series|production|company|genre|font|titel|autor(?:in)?|titre|auteur|autrice|título)$/i;
const TITLE_KEY = /^([\p{L}\p{N}][^:\n]{0,40}?)\s*:(?:\s+(.*)|\s*)$/u;

/** Longer lines are neither headings nor transitions nor names: they are not searched for them. */
const MAX_HEADING = 300;
const MAX_NAME = 80;

const isHeading = (s: string): boolean =>
  s.length <= MAX_HEADING && (HEADING.test(s) || HEADING_CAPS.test(s));
const isTransition = (s: string): boolean => s.length <= MAX_NAME && isCapitals(s) && TRANSITION.test(s);
const isForcedHeading = (s: string): boolean => s.length <= MAX_HEADING && /^\.[\p{L}\p{N}]/u.test(s);

/** Lines in capitals that head a part of a scene: never a character. */
const NOT_NAMES =
  /^(?:(?:A )?(?:MOMENTS?|LITTLE|HOURS?|DAYS?|WEEKS?|MONTHS?|YEARS?) LATER|LATER|CONTINUOUS|(?:BEGIN |END (?:OF )?)?(?:MONTAGE|FLASHBACK|INTERCUT|DREAM)|SERIES OF SHOTS|BACK TO (?:SCENE|PRESENT)|THE END|TITLE(?: CARD)?|SUPER|INSERT|CLOSE ON|ANGLE ON|SILENCE)\b/;

/** What a cue line says: the name, what stands in parentheses after it, and whether it is dual dialogue. */
function readCue(line: string): { name: string; extensions: string[]; dual: boolean } {
  let s = line.trim();
  if (s.startsWith('@')) s = s.slice(1).trim();
  const dual = s.endsWith('^');
  if (dual) s = s.replace(/\s*\^+$/, '');
  const ext = EXTENSIONS.exec(s);
  const extensions: string[] = [];
  if (ext && ext.index > 0) {
    for (const m of ext[0].matchAll(/\(([^()]*)\)/g)) if (m[1].trim()) extensions.push(m[1].trim());
    s = s.slice(0, ext.index);
  }
  // 'ANNA:' is a slip for the cue ANNA
  return { name: s.replace(/\s*:$/, '').trim(), extensions, dual };
}

/** Whether a line by itself can be a character's cue: a name in capitals, or a forced one. */
function isCueLine(s: string): boolean {
  if (s.length > MAX_NAME) return false;
  if (s.startsWith('@')) return s.length > 1 && s !== '@^';
  if (s.startsWith('!')) return false;
  const { name } = readCue(s);
  // a name does not end like a shout or a list: 'BOOM!' over a line of action is action
  return (
    isCapitals(name) &&
    !/^\(|[!?…,;"”]$|\.\.\.$/.test(name) &&
    !NOT_NAMES.test(name) &&
    name.split(/\s+/).length <= 6
  );
}

// ---------------------------------------------------------------------------- what is hidden

interface Hidden {
  type: 'NOTE' | 'BONEYARD';
  from: number;
  to: number;
  text: string;
}

/** The notes and boneyards of a text, in order, never one inside another. */
function hiddenParts(source: string): Hidden[] {
  const out: Hidden[] = [];
  // an empty line ends a note that is not closed; one with two spaces in it does not
  const blanks: number[] = [];
  for (const m of source.matchAll(/\n(?=[ \t]?\r?\n)/g)) blanks.push(m.index);
  let blank = 0;
  let noBone = false;
  let noNote = false;
  for (const m of source.matchAll(/\/\*|\[\[/g)) {
    const from = m.index;
    if (out.length && from < out[out.length - 1].to) continue;
    if (m[0] === '/*') {
      const end = noBone ? -1 : source.indexOf('*/', from + 2);
      if (end < 0) noBone = true;
      else out.push({ type: 'BONEYARD', from, to: end + 2, text: source.slice(from + 2, end) });
    } else {
      const end = noNote ? -1 : source.indexOf(']]', from + 2);
      if (end < 0) {
        noNote = true;
        continue;
      }
      while (blank < blanks.length && blanks[blank] < from) blank++;
      if (blank < blanks.length && blanks[blank] < end) continue;
      out.push({ type: 'NOTE', from, to: end + 2, text: source.slice(from + 2, end).trim() });
    }
  }
  return out;
}

/** The text without its hidden parts, and where each part of it stood. */
interface Shown {
  text: string;
  /** Starts of the kept stretches in `text`, and in the source. */
  at: number[];
  from: number[];
}

/**
 * Leaves out the hidden parts. One that fills its lines takes their line breaks with it: it neither
 * parts a paragraph nor ends what a character says.
 */
function showText(source: string, hidden: readonly Hidden[]): Shown {
  const at: number[] = [];
  const from: number[] = [];
  let text = '';
  let done = 0;
  const keep = (to: number) => {
    if (to <= done) return;
    at.push(text.length);
    from.push(done);
    text += source.slice(done, to);
  };
  for (let i = 0; i < hidden.length;) {
    // parts with only spaces between them go together
    let j = i;
    while (j + 1 < hidden.length && /^[ \t]*$/.test(source.slice(hidden[j].to, hidden[j + 1].from))) j++;
    let a = hidden[i].from;
    let b = hidden[j].to;
    let lineStart = a;
    while (lineStart > 0 && /[ \t]/.test(source[lineStart - 1])) lineStart--;
    let lineEnd = b;
    while (lineEnd < source.length && /[ \t]/.test(source[lineEnd])) lineEnd++;
    const opens = lineStart === 0 || source[lineStart - 1] === '\n';
    const ends = lineEnd === source.length || /[\r\n]/.test(source[lineEnd]);
    if (opens && ends) {
      a = Math.max(done, lineStart);
      b = lineEnd + (source.startsWith('\r\n', lineEnd) ? 2 : lineEnd < source.length ? 1 : 0);
    } else if (a > 0 && source[a - 1] === ' ' && (source[b] === ' ' || ends)) a--;
    keep(a);
    done = Math.max(done, b);
    i = j + 1;
  }
  keep(source.length);
  return { text, at, from };
}

/** Maps places of the shown text to the source; they must be asked for in rising order. */
function sourcePlaces(s: Shown): (shown: number) => number {
  let k = 0;
  return (shown) => {
    while (k + 1 < s.at.length && s.at[k + 1] <= shown) k++;
    return s.at.length ? s.from[k] + (shown - s.at[k]) : 0;
  };
}

// ---------------------------------------------------------------------------- reading

interface Line {
  text: string;
  from: number;
  /** After its last character other than spaces. */
  to: number;
  blank: boolean;
}

function linesOf(text: string): Line[] {
  const out: Line[] = [];
  const push = (from: number, to: number) => {
    const t = text.slice(from, to);
    const end = t.trimEnd().length;
    out.push({ text: t, from, to: from + end, blank: end === 0 });
  };
  let from = 0;
  for (const m of text.matchAll(/\r\n|\n|\r/g)) {
    push(from, m.index);
    from = m.index + m[0].length;
  }
  push(from, text.length);
  return out;
}

/** The lines of the title page: from the first line with something in it to the one after its last. */
function titlePageLines(lines: readonly Line[]): [number, number] | null {
  let a = 0;
  while (a < lines.length && lines[a].blank) a++;
  let known = false;
  let b = a;
  for (; b < lines.length && !lines[b].blank; b++) {
    const s = lines[b].text.replace(/^\uFEFF/, '');
    if (b > a && /^(?:\t| {2,})/.test(s)) continue;
    const m = TITLE_KEY.exec(s);
    if (!m) {
      // a heading right under the title page belongs to the script; other lines go on with a value
      if (b === a || isHeading(s.trim())) break;
      continue;
    }
    if (TITLE_KEYS.test(m[1])) known = true;
  }
  return known && b > a ? [a, b] : null;
}

/** Reads a script. Never fails: what fits no rule is action. */
export function parseFountain(source: string): FountainScript {
  const hidden = hiddenParts(source);
  const shown = showText(source, hidden);
  const lines = linesOf(shown.text);
  const names = cueNames(lines);

  interface Piece {
    from: number;
    to: number;
    element?: FountainElement;
    field?: FountainField;
  }
  const pieces: Piece[] = [];
  let i = 0;

  const page = titlePageLines(lines);
  if (page) {
    let field: Piece | null = null;
    for (i = page[0]; i < page[1]; i++) {
      const s = lines[i].text.replace(/^\uFEFF/, '');
      const m: RegExpExecArray | null = field && /^(?:\t| {2,})/.test(s) ? null : TITLE_KEY.exec(s);
      if (m) {
        field = {
          from: lines[i].from,
          to: lines[i].to,
          field: { key: m[1].trim(), value: (m[2] ?? '').trim() },
        };
        pieces.push(field);
      } else if (field) {
        const f = field.field!;
        f.value = f.value ? `${f.value}\n${s.trim()}` : s.trim();
        field.to = lines[i].to;
      }
    }
  }

  /** The first line of the script itself: nothing before it counts as an empty line. */
  const first = i;
  let last: Piece | null = null;
  /** Whether what comes is said by the last character: until an empty line. */
  let speaking = false;
  const add = (a: number, b: number, element: FountainElement): Piece & { element: FountainElement } => {
    const piece = { from: lines[a].from, to: lines[b].to, element };
    pieces.push(piece);
    return piece;
  };
  const blankAt = (k: number) => k < first || k >= lines.length || lines[k].blank;

  for (; i < lines.length; i++) {
    const l = lines[i];
    const s = l.text.trim().replace(/^\uFEFF/, '');
    /** The piece this line goes on with: one of the same kind, no empty line between them. */
    const open: Piece | null = last;
    const goesOn = (type: FountainType): FountainElement | null =>
      open?.element?.type === type ? open.element : null;
    if (l.blank) {
      // an empty line with two spaces in it goes on with what is said
      if (speaking && l.text.length >= 2 && !blankAt(i + 1)) {
        const said = goesOn('DIALOGUE');
        if (said) said.text += '\n';
        continue;
      }
      speaking = false;
      last = null;
      continue;
    }
    const before = blankAt(i - 1);
    const after = blankAt(i + 1);
    const transition = isTransition(s);
    if (speaking) {
      const cue = !after && isCueLine(s) && names.has(readCue(s).name);
      if (!cue && !(isHeading(s) && isCapitals(s)) && !(transition && after)) {
        if (s.startsWith('(') && (s.endsWith(')') || closesBelow(lines, i))) {
          let b = i;
          let text = s.slice(1);
          while (!text.endsWith(')')) text += `\n${lines[++b].text.trim()}`;
          last = add(i, b, { type: 'PARENTHETICAL', text: text.slice(0, -1).trim() });
          i = b;
          continue;
        }
        const type = s.startsWith('~') ? 'LYRICS' : 'DIALOGUE';
        const text = type === 'LYRICS' ? s.slice(1).trim() : s;
        const said = goesOn(type);
        if (said && open) {
          said.text += `\n${text}`;
          open.to = l.to;
        } else last = add(i, i, { type, text });
        continue;
      }
      speaking = false;
    }
    if (/^={3,}$/.test(s)) last = add(i, i, { type: 'PAGE_BREAK', text: '' });
    else if (/^=(?!=)/.test(s)) last = add(i, i, { type: 'SYNOPSIS', text: s.slice(1).trim() });
    else if (/^#+\s*[^#\s]/.test(s)) {
      const depth = /^#+/.exec(s)![0].length;
      last = add(i, i, { type: 'SECTION', text: s.slice(depth).trim(), depth });
    } else if (s.startsWith('~')) {
      const song = goesOn('LYRICS');
      if (song && open) {
        song.text += `\n${s.slice(1).trim()}`;
        open.to = l.to;
      } else last = add(i, i, { type: 'LYRICS', text: s.slice(1).trim() });
    } else if (/^>.*<$/.test(s)) last = add(i, i, { type: 'CENTERED', text: s.slice(1, -1).trim() });
    else if (s.startsWith('>')) last = add(i, i, { type: 'TRANSITION', text: s.slice(1).trim() });
    else if (isForcedHeading(s) || (isHeading(s) && (before || isCapitals(s.replace(SCENE_NUMBER, ''))))) {
      const text = s.startsWith('.') ? s.slice(1).trim() : s;
      const number = SCENE_NUMBER.exec(text);
      last = add(i, i, {
        type: 'SCENE_HEADING',
        text: number ? text.slice(0, number.index).trim() : text,
        scene_number: number ? number[1] : null,
      });
    } else if (transition && (before || after)) last = add(i, i, { type: 'TRANSITION', text: s });
    else if (isCueLine(s) && (s.startsWith('@') || (!after && (before || names.has(readCue(s).name))))) {
      const cue = readCue(s);
      last = add(i, i, { type: 'CHARACTER', text: cue.name, extensions: cue.extensions, dual: cue.dual });
      speaking = !after;
    } else {
      const text = (s.startsWith('!') ? l.text.replace('!', '') : l.text)
        .replace(/^\uFEFF/, '')
        .replace(/\t/g, '    ')
        .trimEnd();
      const action = goesOn('ACTION');
      if (action && open) {
        action.text += `\n${text}`;
        open.to = l.to;
      } else last = add(i, i, { type: 'ACTION', text });
    }
  }

  // back to places in the source: the pieces come in order, and so do the hidden parts
  const place = sourcePlaces(shown);
  for (const p of pieces) {
    p.from = place(p.from);
    p.to = p.to > 0 ? place(p.to - 1) + 1 : 0;
  }
  const all: Piece[] = [];
  let h = 0;
  const alone = (x: Hidden) => all.push({ from: x.from, to: x.to, element: { type: x.type, text: x.text } });
  for (const p of pieces) {
    for (; h < hidden.length && hidden[h].from < p.from; h++) {
      // on the piece's own line it is the piece's
      const gap = source.slice(hidden[h].to, p.from);
      if (hidden[h].to <= p.from && /^[ \t]*$/.test(gap)) {
        p.from = hidden[h].from;
        if (hidden[h].type === 'NOTE' && p.element) (p.element.notes ??= []).push(hidden[h].text);
      } else alone(hidden[h]);
    }
    const lineEnd = endOfLine(source, p.to);
    for (; h < hidden.length && hidden[h].from < Math.max(p.to, lineEnd); h++) {
      if (hidden[h].type === 'NOTE' && p.element) (p.element.notes ??= []).push(hidden[h].text);
      p.to = Math.max(p.to, hidden[h].to);
    }
    all.push(p);
  }
  for (; h < hidden.length; h++) alone(hidden[h]);

  const script: FountainScript = { title_page: [], elements: [], source };
  let line = 1;
  let counted = 0;
  all.forEach((p, k) => {
    const a = k === 0 ? 0 : startOfLine(source, p.from, all[k - 1].to);
    const b = k + 1 < all.length ? startOfLine(source, all[k + 1].from, p.to) : source.length;
    const raw = source.slice(a, b);
    for (; counted < p.from; counted++) if (source[counted] === '\n') line++;
    if (p.field) script.title_page.push({ ...p.field, raw });
    else script.elements.push({ ...p.element!, from: p.from, to: p.to, line, raw });
  });
  return script;
}

/** Whether a parenthetical begun at line `i` closes before what is said ends. */
function closesBelow(lines: readonly Line[], i: number): boolean {
  for (let k = i; k < Math.min(lines.length, i + 4) && !lines[k].blank; k++) {
    const s = lines[k].text.trimEnd();
    if (s.endsWith(')')) return k > i;
    if (s.includes(')')) return false;
  }
  return false;
}

function endOfLine(source: string, at: number): number {
  let e = at;
  while (e < source.length && source[e] !== '\n' && source[e] !== '\r') e++;
  return e;
}

/** The start of the line `at` is on, or `min` when that lies on the same line. */
function startOfLine(source: string, at: number, min: number): number {
  let a = at;
  while (a > min && source[a - 1] !== '\n') a--;
  return a;
}

/**
 * The names that are characters whatever stands around them: those with a proper cue somewhere, and
 * lines in capitals over a line of text that come at least twice.
 */
function cueNames(lines: readonly Line[]): Set<string> {
  const proper = new Set<string>();
  const often = new Map<string, number>();
  lines.forEach((l, i) => {
    if (l.blank || i + 1 >= lines.length || lines[i + 1].blank) return;
    const s = l.text.trim();
    if (/^[.!>=#~([]/.test(s) || !isCueLine(s) || isHeading(s) || isTransition(s)) return;
    const { name } = readCue(s);
    if (i === 0 || lines[i - 1].blank) proper.add(name);
    else often.set(name, (often.get(name) ?? 0) + 1);
  });
  for (const [name, n] of often) if (n > 1) proper.add(name);
  return proper;
}

// ---------------------------------------------------------------------------- writing

/** Whether a line of action would be read as something else, and needs its mark. */
function readsAsOther(line: string, followed: boolean): boolean {
  const s = line.trim();
  if (!s) return false;
  if (/^[=#~>!@]/.test(s) || isForcedHeading(s) || isHeading(s)) return true;
  return isTransition(s) || (followed && isCueLine(s));
}

/** An element in the standard form, without the empty lines around it. */
function writeElement(e: FountainElement): string {
  const notes = (e.notes ?? []).map((n) => ` [[${n}]]`).join('');
  const oneLine = (t: string) => t.replace(/\s*\n\s*/g, ' ').trim();
  switch (e.type) {
    case 'SCENE_HEADING': {
      const text = oneLine(e.text);
      const number = e.scene_number ? ` #${e.scene_number}#` : '';
      return `${isHeading(text) ? '' : '.'}${text}${number}${notes}`;
    }
    case 'CHARACTER': {
      const name = oneLine(e.text);
      const ext = (e.extensions ?? []).map((x) => ` (${x})`).join('');
      return `${isCueLine(name) ? '' : '@'}${name}${ext}${e.dual ? ' ^' : ''}${notes}`;
    }
    case 'DIALOGUE':
      // an empty line would end what is said: two spaces keep it
      return (
        e.text
          .split('\n')
          .map((l) => l.trim() || '  ')
          .join('\n') + notes
      );
    case 'PARENTHETICAL':
      return `(${e.text.replace(/^\(|\)$/g, '')})${notes}`;
    case 'LYRICS':
      return (
        e.text
          .split('\n')
          .map((l) => `~${l}`)
          .join('\n') + notes
      );
    case 'TRANSITION': {
      const text = oneLine(e.text);
      return `${isTransition(text) && text.endsWith('TO:') ? '' : '> '}${text}${notes}`;
    }
    case 'CENTERED':
      return `> ${oneLine(e.text)} <${notes}`;
    case 'PAGE_BREAK':
      return '===';
    case 'SECTION':
      return `${'#'.repeat(Math.max(1, e.depth ?? 1))} ${oneLine(e.text)}${notes}`;
    case 'SYNOPSIS':
      return `= ${oneLine(e.text)}${notes}`;
    case 'NOTE':
      return `[[${e.text}]]`;
    case 'BONEYARD':
      return `/*${e.text}*/`;
    default: {
      // an empty line would part the paragraph
      const rows = e.text.split('\n').filter((l) => l.trim());
      return rows.map((l, i) => (readsAsOther(l, i + 1 < rows.length) ? `!${l}` : l)).join('\n') + notes;
    }
  }
}

/** Types that go on with what a character says, without an empty line before them. */
const SPOKEN: ReadonlySet<FountainType> = new Set(['DIALOGUE', 'PARENTHETICAL', 'LYRICS']);

/**
 * Writes a script: pieces that were only read come back exactly as they were, the others in standard
 * form with an empty line between them.
 */
export function writeFountain(script: Pick<FountainScript, 'elements'> & Partial<FountainScript>): string {
  const title = script.title_page ?? [];
  if (!title.length && !script.elements.length) return script.source ?? '';
  let out = '';
  /** Makes the text end with `n` line breaks. */
  const breaks = (n: number) => {
    if (!out) return;
    const have = /(?:\r?\n)*$/.exec(out)![0].replace(/\r/g, '').length;
    out += '\n'.repeat(Math.max(0, n - have));
  };
  for (const f of title) {
    if (f.raw !== undefined) out += f.raw;
    else {
      breaks(1);
      const rows = f.value.split('\n');
      out +=
        rows.length > 1 ? `${f.key}:\n${rows.map((r) => `    ${r}`).join('\n')}` : `${f.key}: ${f.value}`;
      out += '\n';
    }
  }
  let read = title.every((f) => f.raw !== undefined);
  /** Whether a character is speaking: what it says follows without an empty line. */
  let speaking = false;
  for (const e of script.elements) {
    const said: boolean = speaking && SPOKEN.has(e.type);
    speaking = said || e.type === 'CHARACTER';
    // two pieces that were read one after the other keep what stood between them
    if (e.raw !== undefined && read) out += e.raw;
    else {
      breaks(said ? 1 : 2);
      out += e.raw !== undefined ? e.raw.replace(/^(?:[ \t]*\r?\n)+/, '') : `${writeElement(e)}\n`;
    }
    read = e.raw !== undefined;
  }
  return out;
}

// ---------------------------------------------------------------------------- emphasis

/** A stretch of text in one style. */
export interface FountainSpan {
  text: string;
  bold: boolean;
  italic: boolean;
  underline: boolean;
}

/**
 * The text of an element in its styles: *italic*, **bold**, ***both*** and _underlined_, within a line;
 * a backslash before a mark makes it an ordinary character, and a mark without its partner is one too.
 */
export function fountainSpans(text: string): FountainSpan[] {
  const out: FountainSpan[] = [];
  text.split('\n').forEach((line, i) => {
    if (i) push(out, '\n', 0);
    spansOfLine(line, out);
  });
  return out;
}

const BOLD = 1;
const ITALIC = 2;
const UNDERLINE = 4;

function push(out: FountainSpan[], text: string, style: number): void {
  if (!text) return;
  const bold = !!(style & BOLD);
  const italic = !!(style & ITALIC);
  const underline = !!(style & UNDERLINE);
  const l = out[out.length - 1];
  if (l && l.bold === bold && l.italic === italic && l.underline === underline) l.text += text;
  else out.push({ text, bold, italic, underline });
}

interface Token {
  text: string;
  /** Styles it switches (0: it is text). */
  marks: number;
  opens: boolean;
  closes: boolean;
}

function spansOfLine(line: string, out: FountainSpan[]): void {
  const tokens: Token[] = [];
  const word = (c: string | undefined) => !!c && /[\p{L}\p{N}]/u.test(c);
  const space = (c: string | undefined) => !c || /\s/.test(c);
  for (const m of line.matchAll(/\\[*_\\]|\*+|_+|[^\\*_]+|\\/g)) {
    const t = m[0];
    const prev = line[m.index - 1];
    const next = line[m.index + t.length];
    if (t[0] === '\\' && t.length === 2) tokens.push({ text: t[1], marks: 0, opens: false, closes: false });
    else if (t[0] === '*' && t.length <= 3)
      tokens.push({
        text: t,
        marks: t.length === 1 ? ITALIC : t.length === 2 ? BOLD : BOLD | ITALIC,
        opens: !space(next),
        closes: !space(prev),
      });
    else if (t === '_')
      // within a word an underscore is part of it
      tokens.push({
        text: t,
        marks: UNDERLINE,
        opens: !space(next) && !word(prev),
        closes: !space(prev) && !word(next),
      });
    else tokens.push({ text: t, marks: 0, opens: false, closes: false });
  }
  // which marks have a partner: the token that opened each style, until one closes it
  const used = new Array<number>(tokens.length).fill(0);
  const open: Record<number, number> = {};
  tokens.forEach((t, i) => {
    for (const style of [ITALIC, BOLD, UNDERLINE]) {
      if (!(t.marks & style)) continue;
      const from = open[style];
      if (t.closes && from !== undefined) {
        used[from] |= style;
        used[i] |= style;
        delete open[style];
      } else if (t.opens) open[style] = i;
    }
  });
  let style = 0;
  tokens.forEach((t, i) => {
    if (!t.marks) return push(out, t.text, style);
    const literal = t.marks & ~used[i];
    style ^= used[i];
    if (!literal) return;
    push(
      out,
      literal === UNDERLINE ? '_' : '*'.repeat((literal & BOLD ? 2 : 0) + (literal & ITALIC ? 1 : 0)),
      style,
    );
  });
}

/** The text of an element without emphasis marks and escapes. */
export function fountainPlain(text: string): string {
  return /[*_\\]/.test(text)
    ? fountainSpans(text)
        .map((s) => s.text)
        .join('')
    : text;
}
