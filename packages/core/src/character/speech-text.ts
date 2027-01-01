import type { SpeechCue, SpeechWord, Viseme } from '../doc/film-types';

/*
 * Mouth shapes of a line nobody has recorded yet: read off its letters, with the time a voice would
 * take. Good for animatics and for silent mouths far away; a sound with cues of its own is better.
 */

/** Letters that make one shape together, longest first. */
const GROUPS: readonly (readonly [string, Viseme, boolean])[] = [
  ['eau', 'O', true],
  ['igh', 'AI', true],
  ['ough', 'O', true],
  ['sch', 'U', false],
  ['oo', 'U', true],
  ['ou', 'O', true],
  ['ow', 'O', true],
  ['oa', 'O', true],
  ['au', 'O', true],
  ['aw', 'O', true],
  ['ee', 'E', true],
  ['ea', 'E', true],
  ['ie', 'E', true],
  ['ei', 'AI', true],
  ['ai', 'AI', true],
  ['ay', 'AI', true],
  ['ph', 'FV', false],
  ['th', 'L', false],
  ['sh', 'U', false],
  ['ch', 'U', false],
  ['qu', 'U', false],
  ['wh', 'U', false],
  ['ck', 'ETC', false],
  ['ng', 'ETC', false],
];
const LETTERS: Readonly<Record<string, Viseme>> = {
  a: 'AI',
  ä: 'E',
  à: 'AI',
  á: 'AI',
  i: 'AI',
  í: 'E',
  e: 'E',
  é: 'E',
  è: 'E',
  o: 'O',
  ö: 'O',
  ó: 'O',
  u: 'U',
  ü: 'U',
  ú: 'U',
  y: 'E',
  m: 'MBP',
  b: 'MBP',
  p: 'MBP',
  f: 'FV',
  v: 'FV',
  l: 'L',
  w: 'U',
  j: 'U',
};
const SOUNDED = new Set('aäàáiíeéèoöóuüúy');

/** Seconds of the sounds and rests of speech at an ordinary pace. */
const TIME = { vowel: 0.125, consonant: 0.065, word: 0.035, comma: 0.22, stop: 0.42 } as const;

/** The most letters a line may have. */
export const SPOKEN_TEXT_LIMIT = 5000;

/** The mouth shapes of a text and how long it takes to say (seconds), or stretched to `seconds`. */
export function speechCues(
  text: string,
  seconds?: number,
): { cues: SpeechCue[]; words: SpeechWord[]; duration: number } {
  const cues: SpeechCue[] = [];
  const words: SpeechWord[] = [];
  let t = 0;
  const add = (viseme: Viseme, strength: number, long: number) => {
    const last = cues[cues.length - 1];
    if (last?.viseme === viseme) last.strength = Math.max(last.strength, strength);
    else cues.push({ time: t, viseme, strength });
    t += long;
  };
  for (const token of text.toLowerCase().match(/[\p{L}\p{N}'’]+|[^\p{L}\p{N}'’\s]+/gu) ?? []) {
    if (!/[\p{L}\p{N}]/u.test(token)) {
      const stop = /[.!?…:—]/.test(token);
      if (stop || /[,;–-]/.test(token)) add('REST', 1, stop ? TIME.stop : TIME.comma);
      continue;
    }
    const word = token.replace(/['’]/g, '');
    const begins = t;
    let stressed = false;
    for (let i = 0; i < word.length;) {
      const group = GROUPS.find(([g]) => word.startsWith(g, i));
      const letter = word[i];
      const size = group ? group[0].length : 1;
      const silent = letter === 'e' && size === 1 && i === word.length - 1 && word.length > 3 && stressed;
      const known = group?.[1] ?? LETTERS[letter];
      // other writing: a vowel after every consonant
      const vowel = group ? group[2] : known ? SOUNDED.has(letter) : !/[a-zß]/.test(letter) && i % 2 === 1;
      if (!silent) {
        const strong = vowel && !stressed && word.length > 2;
        const strength = vowel ? (strong ? (word.length > 3 ? 0.95 : 0.8) : 0.6) : 0.7;
        add(
          known ?? (vowel ? 'AI' : 'ETC'),
          strength,
          vowel ? TIME.vowel * (strong ? 1.25 : 1) : TIME.consonant,
        );
        if (vowel) stressed = true;
      }
      i += size;
    }
    words.push({ text: token, start: begins, end: t });
    t += TIME.word;
  }
  if (cues.length && cues[cues.length - 1].viseme !== 'REST')
    cues.push({ time: t, viseme: 'REST', strength: 1 });
  const k = seconds && t > 0 ? seconds / t : 1;
  const round = (v: number): number => Math.round(v * k * 1000) / 1000;
  return {
    cues: cues.map((c) => ({ ...c, time: round(c.time) })),
    words: words.map((w) => ({ ...w, start: round(w.start), end: round(w.end) })),
    duration: Math.round(t * k * 1000) / 1000,
  };
}
