import { isPhone, isVowel, type PhoneName } from './phones';
import { sayByRule } from './letters';
import { listedWord, type WordSound } from './words';

/*
 * What is said when a line is read aloud: the text cut into words, numbers and abbreviations written out,
 * every word as phones with their stress, and the pauses and tones the punctuation asks for.
 */

export interface SaidPhone {
  name: PhoneName;
  /** Of a vowel: 0 none, 1 main, 2 lighter. */
  stress: 0 | 1 | 2;
}

/** How the melody ends before a pause. */
export type Tone = 'FALL' | 'RISE' | 'HOLD' | 'EXCLAIM' | 'TRAIL' | 'CUT';

export interface SaidWord {
  /** Index of the written word it belongs to (numbers make several). */
  token: number;
  /** The word that is said, in lower case. */
  word: string;
  phones: SaidPhone[];
  /** A small word without an accent of its own. */
  light: boolean;
  /** Written in capitals or between asterisks. */
  strong: boolean;
  /** How many times longer its vowel is drawn ('Nooo'). */
  stretch: number;
  /** Seconds of silence after it at an ordinary pace; 0 goes on. */
  pause: number;
  /** The melody before the pause. */
  tone: Tone | null;
  /** Begins a sentence. */
  first: boolean;
}

export interface SaidText {
  /** The words as they are written, with their punctuation (for subtitles). */
  tokens: string[];
  words: SaidWord[];
}

/** The most letters a line may have. */
export const SPEECH_LETTERS = 1500;

// ------------------------------------------------------------------------------------ numbers

const ONES =
  'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split(
    ' ',
  );
const TENS = '- - twenty thirty forty fifty sixty seventy eighty ninety'.split(' ');
const ORDINALS: Readonly<Record<string, string>> = {
  one: 'first',
  two: 'second',
  three: 'third',
  five: 'fifth',
  eight: 'eighth',
  nine: 'ninth',
  twelve: 'twelfth',
};

function numberWords(n: number): string[] {
  if (n < 20) return [ONES[n]];
  if (n < 100) return [TENS[Math.floor(n / 10)], ...(n % 10 ? [ONES[n % 10]] : [])];
  if (n < 1000)
    return [ONES[Math.floor(n / 100)], 'hundred', ...(n % 100 ? ['and', ...numberWords(n % 100)] : [])];
  for (const [size, name] of [
    [1e9, 'billion'],
    [1e6, 'million'],
    [1e3, 'thousand'],
  ] as const)
    if (n >= size)
      return [...numberWords(Math.floor(n / size)), name, ...(n % size ? numberWords(n % size) : [])];
  return [];
}

function ordinalWords(n: number): string[] {
  const w = numberWords(n);
  const last = w[w.length - 1];
  w[w.length - 1] = ORDINALS[last] ?? (last.endsWith('y') ? `${last.slice(0, -1)}ieth` : `${last}th`);
  return w;
}

/** A number as people say it: years in pairs, times, money, percent, ordinals, long ones by digits. */
function sayNumber(text: string): string[] | null {
  let m = /^(\d{1,2}):(\d\d)$/.exec(text);
  if (m) {
    const minutes = Number(m[2]);
    return [
      ...numberWords(Number(m[1])),
      ...(minutes ? [...(minutes < 10 ? ['oh'] : []), ...numberWords(minutes)] : ["o'clock"]),
    ];
  }
  m = /^([$€£]?)(\d[\d,]*)(?:\.(\d+))?(%|st|nd|rd|th|s)?$/i.exec(text);
  if (!m) return null;
  const [, money, whole, digits, end = ''] = m;
  const n = Number(whole.replace(/,/g, ''));
  const spell = (s: string) => [...s].map((d) => ONES[Number(d)]);
  if (whole.replace(/,/g, '').length > 12) return spell(whole.replace(/,/g, ''));
  if (/^(?:st|nd|rd|th)$/i.test(end)) return ordinalWords(n);
  const year = !money && !digits && !end && /^(?:1[1-9]|20)\d\d$/.test(whole) && !(n >= 2000 && n < 2010);
  const out = year
    ? [
        ...numberWords(Math.floor(n / 100)),
        ...(n % 100 === 0
          ? ['hundred']
          : n % 100 < 10
            ? ['oh', ...numberWords(n % 100)]
            : numberWords(n % 100)),
      ]
    : numberWords(n);
  if (digits) out.push('point', ...spell(digits.slice(0, 6)));
  if (money) out.push(money === '$' ? 'dollars' : money === '€' ? 'euros' : 'pounds');
  if (end === '%') out.push('percent');
  return out;
}

const SHORT_FORMS: Readonly<Record<string, string>> = {
  mr: 'mister',
  mrs: 'missus',
  ms: 'miss',
  dr: 'doctor',
  st: 'saint',
  vs: 'versus',
  etc: 'et cetera',
  no: 'no',
  capt: 'captain',
  prof: 'professor',
  '&': 'and',
  '+': 'plus',
  '=': 'is',
  '@': 'at',
};
const LETTER_NAMES =
  'ay bee see dee ee eff jee aitch eye jay kay ell em en oh pee cue are ess tee you vee doubleyou ex why zee'.split(
    ' ',
  );
const LETTER_SOUNDS: readonly string[] =
  'EY1|B IY1|S IY1|D IY1|IY1|EH1 F|JH IY1|EY1 CH|AY1|JH EY1|K EY1|EH1 L|EH1 M|EH1 N|OW1|P IY1|K Y UW1|AA1 R|EH1 S|T IY1|Y UW1|V IY1|D AH1 B AX L Y UW2|EH1 K S|W AY1|Z IY1'.split(
    '|',
  );

// ------------------------------------------------------------------------------------ words

const VOICELESS = new Set(['P', 'T', 'K', 'F', 'TH', 'S', 'SH', 'CH', 'HH']);
const HISSING = new Set(['S', 'Z', 'SH', 'ZH', 'CH', 'JH']);
const nameOf = (phone: string): string => phone.replace(/\d$/, '');

/** Endings and how they sound after a word. */
function ending(base: readonly string[], end: string): string[] {
  const last = nameOf(base[base.length - 1]);
  switch (end) {
    case 's':
      return HISSING.has(last) ? ['IX', 'Z'] : [VOICELESS.has(last) ? 'S' : 'Z'];
    case 'd':
      return last === 'T' || last === 'D' ? ['IX', 'D'] : [VOICELESS.has(last) ? 'T' : 'D'];
    case 'ing':
      return ['IX', 'NG'];
    case 'in':
      return ['IX', 'N'];
    case 'er':
      return ['ER'];
    case 'est':
      return ['IX', 'S', 'T'];
    case 'ly':
      return last === 'L' ? ['IY'] : ['L', 'IY'];
    case 'ness':
      return ['N', 'AX', 'S'];
    case 'less':
      return ['L', 'AX', 'S'];
    case 'ful':
      return ['F', 'AX', 'L'];
    case 'y':
      return ['IY'];
    default:
      return [];
  }
}

/** What a word may be without its ending: the words to look for, and the ending. */
function* bases(word: string): Generator<[string, string]> {
  const m = /^(.{2,}?)('s|s'|es|s|ed|d|ing|in'|er|est|ly|ness|less|ful|y)$/.exec(word);
  if (!m) return;
  for (const [suffix, end] of [
    ["'s", 's'],
    ["s'", 's'],
    ['es', 's'],
    ['s', 's'],
    ['ed', 'd'],
    ['d', 'd'],
    ['ing', 'ing'],
    ["in'", 'in'],
    ['er', 'er'],
    ['est', 'est'],
    ['ly', 'ly'],
    ['ness', 'ness'],
    ['less', 'less'],
    ['ful', 'ful'],
    ['y', 'y'],
  ] as const) {
    if (!word.endsWith(suffix) || word.length - suffix.length < 2) continue;
    const base = word.slice(0, -suffix.length);
    yield [base, end];
    if (end !== 's' || suffix === 'es') {
      if (base.endsWith('i')) yield [`${base.slice(0, -1)}y`, end];
      if (/([bdgklmnprt])\1$/.test(base)) yield [base.slice(0, -1), end];
      if (end !== 'ly' && end !== 'ness' && end !== 'less') yield [`${base}e`, end];
    }
    if (end === 'ly' && base.length > 2) yield [`${base}le`, end];
  }
}

const cache = new Map<string, WordSound>();

/** A word (lower case letters and apostrophes) as phones: from the list, from its parts, by the rules. */
export function wordSound(word: string): WordSound {
  const known = cache.get(word) ?? listedWord(word);
  if (known) return known;
  const found = fromParts(word) ?? { full: sayByRule(word.replace(/[^a-z]/g, '')) };
  if (cache.size > 5000) cache.clear();
  cache.set(word, found);
  return found;
}

function fromParts(word: string): WordSound | null {
  for (const [base, end] of bases(word)) {
    const known = listedWord(base);
    if (known) return { full: [...known.full, ...ending(known.full, end)] };
  }
  // two words in one: moonbeam, treehouse
  for (let i = word.length - 3; i >= 3; i--) {
    const a = listedWord(word.slice(0, i));
    const b = listedWord(word.slice(i)) ?? inflected(word.slice(i));
    if (a && b && !a.light && !b.light)
      return { full: [...a.full, ...b.full.map((p) => p.replace('1', '2'))] };
  }
  if (word.startsWith('un') && word.length > 5) {
    const base = listedWord(word.slice(2)) ?? inflected(word.slice(2));
    if (base) return { full: ['AH2', 'N', ...base.full] };
  }
  return null;
}

function inflected(word: string): WordSound | null {
  for (const [base, end] of bases(word)) {
    const known = listedWord(base);
    if (known) return { full: [...known.full, ...ending(known.full, end)] };
  }
  return null;
}

function saidPhones(phones: readonly string[]): SaidPhone[] {
  const out: SaidPhone[] = [];
  for (const p of phones) {
    const name = nameOf(p);
    // two of the same consonant are one: 'running' by the rules
    if (!isPhone(name) || (!isVowel(name) && out[out.length - 1]?.name === name)) continue;
    out.push({ name, stress: p.endsWith('1') ? 1 : p.endsWith('2') ? 2 : 0 });
  }
  return out;
}

// ------------------------------------------------------------------------------------ the line

const ASKS = new Set('what who whose whom where when why which how'.split(' '));
/** Seconds the punctuation stands for. */
const PAUSES = { COMMA: 0.2, DASH: 0.3, DOTS: 0.6, STOP: 0.45 } as const;

/** Letters of a word drawn out: 'Nooo' is 'no', twice as long. */
function drawn(word: string): { word: string; stretch: number } {
  const runs = word.match(/([a-z])\1{2,}/g);
  if (!runs) return { word, stretch: 1 };
  const extra = runs.reduce((n, r) => n + r.length - 1, 0);
  const once = word.replace(/([a-z])\1{2,}/g, '$1');
  const twice = word.replace(/([a-z])\1{2,}/g, '$1$1');
  return {
    word: !listedWord(once) && listedWord(twice) ? twice : once,
    stretch: Math.min(3, 1 + extra / 3),
  };
}

/** Reads a line. Letters of other scripts than the Latin one are left out: BABBLE can speak those lines. */
export function readLine(text: string): SaidText {
  const plain = text
    // what is said of the line, not in it
    .replace(/\([^)]*\)|\[[^\]]*\]/g, ' ')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/ß/g, 'ss')
    .replace(/[‘’`´]/g, "'")
    .replace(/[“”«»„]/g, '"')
    .replace(/…/g, '...')
    .replace(/(\w)\s*[–—]+|(\w)\s*--+/g, '$1$2 – ');
  const written = plain.split(/\s+/).filter(Boolean);
  const letters = plain.replace(/[^A-Za-z]/g, '');
  // a line all in capitals has no word that stands out
  const shouted = letters.length > 3 && letters === letters.toUpperCase();
  const tokens: string[] = [];
  const words: SaidWord[] = [];
  let first = true;
  let asks = false;

  const close = (pause: number, tone: Tone) => {
    const last = words[words.length - 1];
    if (!last || last.pause >= pause) return;
    last.pause = pause;
    last.tone = tone;
  };
  for (const raw of written) {
    if (/^[–—-]+$/.test(raw)) {
      if (tokens.length) tokens[tokens.length - 1] += ' –';
      close(PAUSES.DASH, 'CUT');
      continue;
    }
    if (/^[.?!]+["')]*$/.test(raw) && words.length) {
      tokens[tokens.length - 1] += raw;
      close(raw.startsWith('..') ? PAUSES.DOTS : PAUSES.STOP, raw.startsWith('..') ? 'TRAIL' : 'FALL');
      first = !raw.startsWith('..');
      continue;
    }
    const strong = /^["'(]*\*.*\*\W*$/.test(raw) || /^["'(]*_.*_\W*$/.test(raw);
    const core = raw.replace(/^[^\p{L}\p{N}$€£&+=@]+|[^\p{L}\p{N}%]+$/gu, '');
    const after = raw.slice(raw.lastIndexOf(core) + core.length);
    const apostrophe = /in$/i.test(core) && after.startsWith("'") ? "'" : '';
    const saying = sayToken(core + apostrophe, shouted);
    if (!saying.length) {
      if (core && tokens.length) tokens[tokens.length - 1] += ` ${raw}`;
      continue;
    }
    const token = tokens.push(raw.replace(/[*_]/g, '')) - 1;
    for (const s of saying) {
      if (first) asks = ASKS.has(s.word);
      words.push({
        token,
        word: s.word,
        phones: saidPhones(s.sound.full),
        light: !!s.sound.light,
        strong: strong || s.strong,
        stretch: s.stretch,
        pause: 0,
        tone: null,
        first,
      });
      first = false;
    }
    const dotted = SHORT_FORMS[core.toLowerCase()] !== undefined && /^\.$/.test(after);
    if (/\.\.\.?/.test(after)) {
      close(PAUSES.DOTS, 'TRAIL');
      first = false;
    } else if (/[?]/.test(after)) {
      close(PAUSES.STOP, asks && !after.includes('??') ? 'FALL' : 'RISE');
      first = true;
    } else if (/!/.test(after)) {
      close(PAUSES.STOP, 'EXCLAIM');
      first = true;
    } else if (/\./.test(after) && !dotted) {
      close(PAUSES.STOP, 'FALL');
      first = true;
    } else if (/[,;:]/.test(after)) close(/;|:/.test(after) ? PAUSES.DASH : PAUSES.COMMA, 'HOLD');
  }
  const last = words[words.length - 1];
  if (last) {
    // nothing follows: the line ends as its punctuation says, without a pause of its own
    last.tone ??= 'FALL';
    last.pause = 0;
  }
  // small words are said in full where a phrase ends on them, and when they are meant
  words.forEach((w, i) => {
    const next = words[i + 1];
    if (!w.light) return;
    if (!next || w.pause || w.strong || words.length === 1) {
      w.light = false;
      return;
    }
    const sound = listedWord(w.word);
    if (!sound?.light) return;
    // the apple, the end
    const vowelNext = isVowel(next.phones[0]?.name ?? 'P');
    w.phones = saidPhones(w.word === 'the' && vowelNext ? ['DH', 'IY'] : sound.light);
  });
  return { tokens, words };
}

interface Saying {
  word: string;
  sound: WordSound;
  strong: boolean;
  stretch: number;
}

/** A written word as the words that are said for it. */
function sayToken(core: string, shouted: boolean): Saying[] {
  const say = (word: string, strong = false, stretch = 1): Saying => ({
    word,
    sound: wordSound(word),
    strong,
    stretch,
  });
  const number = sayNumber(core);
  if (number) return number.map((w) => say(w));
  const out: Saying[] = [];
  for (const part of core.split(/[-/_*]+|(?<=[a-z])(?=\d)|(?<=\d)(?=[a-z])/i).filter(Boolean)) {
    const n = sayNumber(part);
    if (n) {
      out.push(...n.map((w) => say(w)));
      continue;
    }
    const lower = part.toLowerCase().replace(/[^a-z'&+=@]/g, '');
    if (!/[a-z&+=@]/.test(lower)) continue;
    const long = SHORT_FORMS[lower];
    if (long && lower !== 'no') {
      out.push(...long.split(' ').map((w) => say(w)));
      continue;
    }
    const letters = part.replace(/[^A-Za-z]/g, '');
    const capitals = letters.length > 1 && letters === letters.toUpperCase();
    const spelled =
      (capitals && !shouted && !listedWord(lower) && !fromParts(lower) && letters.length <= 4) ||
      (letters.length > 1 && !/[aeiouy]/i.test(letters) && !listedWord(drawn(lower).word));
    if (spelled && letters.length <= 6) {
      for (const c of lower.replace(/[^a-z]/g, '')) {
        const i = c.charCodeAt(0) - 97;
        out.push({
          word: LETTER_NAMES[i],
          sound: { full: LETTER_SOUNDS[i].split(' ') },
          strong: false,
          stretch: 1,
        });
      }
      continue;
    }
    const { word, stretch } = drawn(lower);
    if (word.replace(/[^a-z]/g, '')) out.push(say(word, capitals && !shouted, stretch));
  }
  return out;
}
