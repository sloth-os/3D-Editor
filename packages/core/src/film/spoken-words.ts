import { speechCues } from '../character/speech-text';
import type { SceneDoc } from '../doc/scene-doc';
import type { SpeechCue, SpeechWord } from '../doc/types';

/*
 * The words of a line at the frames they are said, which of them carry the weight, and what they mean for the hands.
 * The times are those of the sound that says the line; of a line nobody has spoken yet, those its mouth moves by.
 */

/** A word of a line as the hands hear it. */
export interface LineWord {
  /** As it is written, with its marks, and in small letters without them. */
  text: string;
  plain: string;
  /** Scene frames (may be fractional); `at`: the middle of its stressed vowel. */
  from: number;
  to: number;
  at: number;
  /** 0 a word nobody hears by itself … 1 one with an accent … 2 and more: what the sentence is about. */
  weight: number;
  /** The phrase it is in, from 0, and whether it ends it. */
  phrase: number;
  ends: boolean;
  /** How the sentence it belongs to ends. */
  tone: '.' | '?' | '!' | '…';
}

/** Words that are said lightly. */
const LIGHT = new Set(
  (
    "a an the and or but so as at by for from in into of off on onto out over to up with than that this these those there's it its it's " +
    "he she we they him her us them his their our your my i you me i'm you're he's she's we're they're i'll you'll we'll he'll she'll they'll " +
    "i've you've we've they've i'd you'd he'd she'd we'd is are was were am be been being do does did have has had will would can could shall should may might must " +
    'if when while because just then there here who what which how why where oh well yes some any one'
  ).split(' '),
);
const DENIES = /^(?:no|not|never|nothing|nobody|none|nowhere|neither|\w+n't|cannot|without)$/;
const NUMBER =
  /^(?:\d+|two|three|four|five|six|seven|eight|nine|ten|twelve|twenty|hundred|thousand|million|once|twice|first|second|third|every|all|everything|everybody|always)$/;

export const plainWord = (w: string): string =>
  w
    .toLowerCase()
    .replace(/’/g, "'")
    .replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');

const VOWEL = new Set(['AI', 'E', 'O', 'U']);
/** So long after a vowel begins it is at its height (s), at most half of it. */
const PEAK_S = 0.06;
/** A silence this long ends a phrase, also where nothing is written (s). */
const SILENCE_S = 0.16;

/** The second at which a word is stressed. */
function peakOf(
  w: Pick<SpeechWord, 'start' | 'end'>,
  cues: readonly SpeechCue[],
): { at: number; clear: number } {
  let best: { at: number; clear: number } | null = null;
  cues.forEach((c, i) => {
    if (!VOWEL.has(c.viseme) || c.time < w.start - 0.02 || c.time >= w.end - 0.005) return;
    const next = Math.min(cues[i + 1]?.time ?? w.end, w.end);
    if (best && c.strength <= best.clear + 0.01) return;
    best = { at: c.time + Math.min(PEAK_S, Math.max(0, next - c.time) / 2), clear: c.strength };
  });
  return best ?? { at: w.start + 0.35 * (w.end - w.start), clear: 0 };
}

/** The words of a text as it is written, over the sounding words of it. */
function written(text: string, words: readonly SpeechWord[]): SpeechWord[] {
  const out: SpeechWord[] = [];
  let k = 0;
  for (const token of text.split(/\s+/)) {
    const n = token.match(/[\p{L}\p{N}'’]+/gu)?.length ?? 0;
    const own = words.slice(k, k + n);
    k += n;
    if (own.length) out.push({ text: token, start: own[0].start, end: own[own.length - 1].end });
  }
  return out;
}

/** The words of a line with the seconds they are said at, weighed. */
export function weighWords(
  text: string,
  said: { words: readonly SpeechWord[]; cues: readonly SpeechCue[] },
): (Omit<LineWord, 'from' | 'to' | 'at'> & { start: number; end: number; peak: number })[] {
  // a recording that was fitted to its words has them without their marks
  const marked = said.words.some((w) => /[^\p{L}\p{N}'’]$/u.test(w.text));
  const words = marked ? said.words : written(text, said.words);
  let phrase = 0;
  const out = words.map((w, i) => {
    const next = words[i + 1];
    const ends = !next || /[,.;:!?…—–]["')*]*$/.test(w.text) || next.start - w.end > SILENCE_S;
    const plain = plainWord(w.text);
    const { at, clear } = peakOf(w, said.cues);
    const light = LIGHT.has(plain);
    const loud =
      /^["'(]*[*_].*[*_]\W*$/.test(w.text) ||
      (plain.length > 2 && /^[\p{Lu}'’]+$/u.test(w.text.replace(/[^\p{L}'’]/gu, '')));
    const weight =
      (light ? 0.25 : 1) +
      (loud ? 1.5 : 0) +
      (DENIES.test(plain) ? 0.9 : 0) +
      (NUMBER.test(plain) ? 0.5 : 0) +
      (light ? 0 : 0.25 * clear + Math.min(0.2, 0.03 * plain.length));
    const mine = phrase;
    if (ends) phrase++;
    return {
      text: w.text,
      plain,
      start: w.start,
      end: w.end,
      peak: at,
      weight,
      phrase: mine,
      ends,
      tone: '.' as LineWord['tone'],
    };
  });
  // the last word with an accent is what a phrase comes to
  for (let p = 0; p < phrase; p++) {
    const own = out.filter((w) => w.phrase === p);
    const last = own.findLast((w) => w.weight >= 1) ?? own[own.length - 1];
    if (last) last.weight += last.weight >= 1 ? 0.6 : 0.5;
  }
  let tone: LineWord['tone'] = '.';
  for (const w of [...out].reverse()) {
    const mark = /([.?!…])["')*]*$/.exec(w.text)?.[1];
    if (mark) tone = mark as LineWord['tone'];
    w.tone = tone;
  }
  return out;
}

/** The words of a line at its frames; `strip`: the sound strip that says it, null while nobody does. */
export function lineWords(
  doc: SceneDoc,
  text: string,
  time: { from: number; to: number },
  strip: string | null,
  fps: number,
): LineWord[] {
  const s = strip ? doc.getStrip(strip) : null;
  const sound = s?.sound ? doc.getSound(s.sound) : null;
  const speech = sound?.speech?.words.length ? sound.speech : null;
  const seconds = (time.to - time.from) / fps;
  const said = speech ?? speechCues(text, seconds);
  // (a strip may begin inside its sound, and play faster)
  const rate = speech && s ? fps / (s.speed > 0 ? s.speed : 1) : fps;
  const offset = speech && s ? s.offset : 0;
  const frame = (t: number): number => time.from + (t - offset) * rate;
  return weighWords(text, said)
    .map(({ start, end, peak, ...w }) => ({ ...w, from: frame(start), to: frame(end), at: frame(peak) }))
    .filter((w) => w.at >= time.from - 1 && w.at <= time.to + 1);
}
