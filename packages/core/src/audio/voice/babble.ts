import { hash32 } from '../../generate/random';
import type { SaidPhone, SaidText } from './text';
import { isVowel, type PhoneName } from './phones';
import { syllables } from '../../film/script-words';

/*
 * A tongue nobody speaks: every word of a line is replaced by a made-up one with as many syllables and the
 * same stress, so the rhythm and the melody of the line stay. The same word is always the same word, and
 * each tongue has a small stock of sounds of its own.
 */

const ONSETS: readonly PhoneName[] = [
  'B',
  'D',
  'G',
  'M',
  'N',
  'P',
  'T',
  'K',
  'L',
  'W',
  'Y',
  'F',
  'S',
  'SH',
  'V',
  'Z',
  'JH',
  'CH',
  'HH',
  'R',
];
const HEARTS: readonly PhoneName[] = ['AA', 'IY', 'UW', 'OW', 'EH', 'AH', 'EY', 'AO', 'IH', 'AY'];
const CODAS: readonly PhoneName[] = ['N', 'M', 'L', 'NG', 'S', 'P', 'K', 'SH'];

/** The stock of sounds of a tongue. */
function stockOf(tongue: number) {
  const take = <T>(from: readonly T[], n: number, salt: number): T[] =>
    from
      .map((v, i) => ({ v, key: hash32(tongue * 977 + salt * 131 + i * 7919) }))
      .sort((a, b) => a.key - b.key)
      .slice(0, n)
      .map((x) => x.v);
  return { onsets: take(ONSETS, 9, 1), hearts: take(HEARTS, 5, 2), codas: take(CODAS, 3, 3) };
}

const keyOf = (word: string): number => [...word].reduce((h, c) => hash32(h ^ c.codePointAt(0)!), 0x51ed270b);

/** A made-up word for one of `count` syllables, with the stress on syllable `main`. */
function madeUp(word: string, count: number, main: number, stressed: boolean, tongue: number): SaidPhone[] {
  const stock = stockOf(tongue);
  const out: SaidPhone[] = [];
  let h = keyOf(word) ^ hash32(tongue + 17);
  const pick = <T>(from: readonly T[]): T => {
    h = hash32(h + 0x9e3779b9);
    return from[h % from.length];
  };
  let before: PhoneName | null = null;
  for (let i = 0; i < count; i++) {
    // no sound twice in a row: mouths like to move
    let onset = pick(stock.onsets);
    if (onset === before) onset = pick(stock.onsets);
    before = onset;
    if (i || h % 7) out.push({ name: onset, stress: 0 });
    const heart = pick(stock.hearts);
    out.push({ name: heart, stress: i === main && stressed ? 1 : 0 });
    if (i === count - 1 && h % 3 === 0) out.push({ name: pick(stock.codas), stress: 0 });
  }
  return out;
}

/** The line in a made-up tongue; the pauses, the stress and the tones stay. */
export function babbled(said: SaidText, tongue: number): SaidText {
  return {
    tokens: said.tokens,
    words: said.words.map((w) => {
      const vowels = w.phones.filter((p) => isVowel(p.name));
      const main = Math.max(
        0,
        vowels.findIndex((p) => p.stress === 1),
      );
      return {
        ...w,
        phones: madeUp(w.word, Math.max(1, vowels.length), main, !w.light, tongue),
      };
    }),
  };
}

/** A line in letters the rules cannot read, as words of made-up syllables. */
export function babbledText(text: string, tongue: number): SaidText {
  const tokens = text.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w));
  return {
    tokens,
    words: tokens.map((token, i) => {
      const word = token.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
      const count = Math.min(14, Math.max(1, syllables(word)));
      const end = /[?？]\W*$/.test(token)
        ? 'RISE'
        : /[!！]\W*$/.test(token)
          ? 'EXCLAIM'
          : /[.。…]\W*$/.test(token)
            ? 'FALL'
            : /[,，、;:]\W*$/.test(token)
              ? 'HOLD'
              : null;
      const last = i === tokens.length - 1;
      return {
        token: i,
        word,
        phones: madeUp(word, count, 0, count > 1 || word.length > 3, tongue),
        light: count === 1 && word.length < 4 && !last,
        strong: false,
        stretch: 1,
        pause: last ? 0 : end === 'HOLD' ? 0.2 : end ? 0.45 : 0,
        tone: end ?? (last ? 'FALL' : null),
        first: i === 0 || /[.!?。！？]\W*$/.test(tokens[i - 1]),
      };
    }),
  };
}
