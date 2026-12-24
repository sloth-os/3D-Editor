import type { Manner } from './feelings';
import { isVowel, PHONES, type Consonant, type PhoneName } from './phones';
import type { SaidText, SaidWord, Tone } from './text';

/*
 * When every sound of a line is made: lengths by the rules of Klatt (1979): each phone has a length of
 * its own and one it cannot go below; stress, the place in word and phrase and the neighbours squeeze it
 * between the two.
 */

/** One sound of a line. */
export interface Segment {
  /** Null: silence. */
  phone: PhoneName | null;
  start: number;
  seconds: number;
  /** Of a stop: seconds at its end in which it is open (the burst, and the breath before the voice). */
  open: number;
  stress: 0 | 1 | 2;
  /** Index into words (−1: silence). */
  word: number;
  /** 0…1: how clearly it is said. */
  weight: number;
}

export interface TimedLine {
  seconds: number;
  segments: Segment[];
  /** Phrases between pauses: words from..to, in seconds, and how their melody ends. */
  phrases: { from: number; to: number; start: number; end: number; tone: Tone; first: boolean }[];
}

/** Silence before the first sound, and after the last for the room to die away. */
export const LEAD_IN = 0.03;
export const LEAD_OUT = 0.16;

/** Words a minute the lengths of the phones belong to. */
const TABLE_RATE = 174;

const voiceless = (p: PhoneName): boolean => !isVowel(p) && !(PHONES[p] as Consonant).voiced;
const kindOf = (p: PhoneName) => (isVowel(p) ? 'VOWEL' : (PHONES[p] as Consonant).kind);

/** Seconds between a stop's release and the voice. */
const VOICE_ONSET: Partial<Record<PhoneName, number>> = {
  P: 0.055,
  T: 0.065,
  K: 0.075,
  B: 0.01,
  D: 0.015,
  G: 0.022,
};

/** The phones of a line with the small changes of fluent speech. */
function fluent(words: readonly SaidWord[]): { phone: PhoneName; stress: 0 | 1 | 2; word: number }[] {
  const out: { phone: PhoneName; stress: 0 | 1 | 2; word: number }[] = [];
  words.forEach((w, word) => w.phones.forEach((p) => out.push({ phone: p.name, stress: p.stress, word })));
  return out.map((s, i) => {
    const before = out[i - 1];
    const after = out[i + 1];
    // water, little, pretty: a touch of the tongue
    const tap =
      (s.phone === 'T' || s.phone === 'D') &&
      before?.word === s.word &&
      after?.word === s.word &&
      (isVowel(before.phone) || before.phone === 'R') &&
      isVowel(after.phone) &&
      !after.stress &&
      s.word === after.word;
    return tap ? { ...s, phone: 'DX' as const } : s;
  });
}

export function timeLine(said: SaidText, rate: number, manner: Manner): TimedLine {
  const { words } = said;
  const phones = fluent(words);
  const speed = (rate * manner.pace) / TABLE_RATE;
  const segments: Segment[] = [];
  const phrases: TimedLine['phrases'] = [];
  let t = LEAD_IN;
  const silence = (seconds: number) => {
    segments.push({ phone: null, start: t, seconds, open: 0, stress: 0, word: -1, weight: 0 });
    t += seconds;
  };
  segments.push({ phone: null, start: 0, seconds: LEAD_IN, open: 0, stress: 0, word: -1, weight: 0 });
  let from = 0;
  let began = t;
  phones.forEach((s, i) => {
    const w = words[s.word];
    const inWord = phones.filter((p) => p.word === s.word);
    const vowels = inWord.filter((p) => isVowel(p.phone)).length;
    const place = i - phones.findIndex((p) => p.word === s.word);
    const lastVowel = inWord.reduce((at, p, k) => (isVowel(p.phone) ? k : at), -1);
    const ends = !!w.tone;
    /** In the last syllable of the phrase. */
    const final = ends && place >= lastVowel;
    const before = phones[i - 1];
    const next = phones[i + 1];
    const goesOn = !!next && !(ends && next.word !== s.word);
    const phone = PHONES[s.phone];
    let share = 1;
    let open = 0;
    let weight: number;
    if (phone.type === 'VOWEL') {
      if (!final) share *= 0.56;
      if (place !== lastVowel) share *= 0.86;
      if (vowels > 1) share *= 0.88;
      if (!s.stress || w.light) share *= 0.62;
      else if (s.stress === 2) share *= 0.85;
      if (w.strong && s.stress === 1) share *= 1.4;
      const coda = next?.word === s.word ? next.phone : null;
      const by = !coda
        ? 1.12
        : isVowel(coda)
          ? 0.9
          : kindOf(coda) === 'FRICATIVE'
            ? voiceless(coda)
              ? 0.95
              : 1.3
            : kindOf(coda) === 'STOP' || kindOf(coda) === 'AFFRICATE'
              ? voiceless(coda)
                ? 0.78
                : 1.18
              : 1;
      // next to a voiceless consonant a vowel is short, most of all at the end
      share *= final ? by : 1 + (by - 1) * 0.5;
      weight = w.light ? 0.55 : s.stress === 1 ? (w.strong ? 1.15 : 1) : s.stress === 2 ? 0.85 : 0.68;
    } else {
      const starts = place === 0 || (next?.word === s.word && next.stress === 1 && isVowel(next.phone));
      if (!starts) share *= 0.9;
      if (w.light) share *= 0.75;
      const cluster =
        (before?.word === s.word && !isVowel(before.phone)) ||
        (next?.word === s.word && !isVowel(next.phone));
      if (cluster) share *= 0.85;
      if (final && place > lastVowel) share *= 1.3;
      if (w.strong) share *= 1.12;
      // the line begins with its first sound
      if (!before || words[before.word].tone) share *= 0.9;
      weight = w.light ? 0.7 : starts ? 1 : 0.85;
      if (phone.kind === 'STOP') {
        const vowelNext = goesOn && (isVowel(next.phone) || kindOf(next.phone) === 'SMOOTH');
        const afterS = before?.word === s.word && before.phone === 'S';
        open = VOICE_ONSET[s.phone]!;
        if (!phone.voiced) {
          if (afterS) open = 0.016;
          else if (!vowelNext) open = goesOn ? 0.012 : 0.05;
          else if (!(next.stress && next.word === s.word) || w.light) open *= 0.6;
        } else if (!goesOn) open = 0.025;
      }
      if (phone.kind === 'AFFRICATE') open = (phone.voiced ? 0.055 : 0.085) * (starts ? 1 : 0.85);
    }
    const squeezed = phone.least + (phone.long - phone.least) * share;
    let seconds = Math.max(phone.least * 0.8, squeezed);
    if (phone.type === 'VOWEL' && (s.stress === 1 || vowels < 2)) seconds *= w.stretch;
    // a hummed word lives on its nasal
    if (!vowels && phone.type === 'CONSONANT' && (phone.kind === 'NASAL' || phone.kind === 'FRICATIVE'))
      seconds *= 2.6 * w.stretch;
    // vowels give way to a quick pace more than consonants do
    const by = speed ** (phone.type === 'VOWEL' ? 1.08 : 0.85);
    seconds /= by;
    open /= speed ** 0.6;
    if (phone.type === 'CONSONANT' && phone.kind === 'AFFRICATE') seconds = Math.max(seconds, open + 0.03);
    else seconds += open;
    segments.push({ phone: s.phone, start: t, seconds, open, stress: s.stress, word: s.word, weight });
    t += seconds;
    if (ends && (!next || next.word !== s.word)) {
      phrases.push({
        from,
        to: s.word,
        start: began,
        end: t,
        tone: w.tone!,
        first: words[from].first,
      });
      from = s.word + 1;
      if (next) {
        silence((w.pause * manner.pauses) / speed ** 0.7);
        began = t;
      }
    }
  });
  silence(LEAD_OUT);
  return { seconds: t, segments, phrases };
}
