import type { VoiceSettings } from '../../doc/film-types';
import type { Delivery, Feeling } from './feelings';
import { planLine, type LineOptions } from './speak';
import { SPEECH_LETTERS } from './text';

/*
 * How a line of the script is said: with the voice of its role, as the words in its brackets ask for, and
 * how long that takes. The scenes are timed by it, so that a shot is as long as what is said in it.
 */

/** Words a script puts in brackets before a line, and what they mean for the voice. */
const MANNER_WORDS: readonly (readonly [RegExp, { feeling?: Feeling; delivery?: Delivery }])[] = [
  [/whisper|under (his|her|their) breath|breath(ed|ing)? the word/, { delivery: 'WHISPER' }],
  [/shout|yell|scream|call(s|ing)? (out|over)|bellow|roar/, { delivery: 'SHOUT' }],
  [/soft|quiet|low voice|murmur|mutter|mumbl/, { delivery: 'SOFT' }],
  [/plead|beg(s|ging)?\b|implor|desperate/, { feeling: 'PLEADING' }],
  [/excit|thrill|eager|breathless|amazed|astonish|in awe/, { feeling: 'EXCITED' }],
  [/happ|glad|joy|cheer|laugh|smil|grin|delight|amused|proud/, { feeling: 'HAPPY' }],
  [/sad|cry|crie|tear|weep|sob|grie|mourn|broken|disappoint|hurt/, { feeling: 'SAD' }],
  [/angr|furious|mad\b|snap|growl|annoy|irritat|stern|cold(ly)?\b/, { feeling: 'ANGRY' }],
  [/afraid|scared|fear|terrif|frighten|trembl|nervous|panick?|worried|anxious/, { feeling: 'AFRAID' }],
  [/tender|gentl|lovin|kind|warm|comfort|sooth/, { feeling: 'TENDER' }],
  [/tired|weary|exhaust|yawn|sleep|weak/, { feeling: 'TIRED' }],
];

/** What '(whispering, scared)' asks of a voice. */
export function mannerOfWords(words: string): { feeling: Feeling; delivery: Delivery } {
  const text = words.toLowerCase();
  let feeling: Feeling | undefined;
  let delivery: Delivery | undefined;
  for (const [pattern, m] of MANNER_WORDS)
    if (pattern.test(text)) {
      feeling ??= m.feeling;
      delivery ??= m.delivery;
    }
  return { feeling: feeling ?? 'NEUTRAL', delivery: delivery ?? 'NORMAL' };
}

/** How strongly a feeling is felt when nobody says so. */
export const FELT = 0.6;

/** The tongue of a speaker: everybody of one name babbles alike, and others differently. */
export const tongueOf = (name: string): number =>
  1 + ([...name].reduce((h, c) => (Math.imul(h, 31) + c.charCodeAt(0)) >>> 0, 7) % 9999);

/** What a line is said with, in somebody's voice. */
export const lineOptions = (
  text: string,
  v: VoiceSettings,
  how: { feeling: Feeling; strength: number; delivery: Delivery; tongue: number },
): LineOptions => ({
  text,
  style: v.style,
  pitch: v.pitch,
  size: v.size,
  rate: v.rate,
  breath: v.breath,
  expression: v.expression,
  rough: v.rough ?? 0,
  ...how,
});

const timed = new Map<string, number | null>();

/**
 * Seconds a line of the script takes in a voice, `how` being the words in its brackets; null when the voice
 * cannot read it (another alphabet, nothing but signs, more than a sound may say).
 */
export function lineSeconds(v: VoiceSettings, speaker: string, text: string, how = ''): number | null {
  if (text.length > SPEECH_LETTERS) return null;
  const key = [v.style, v.rate, v.style === 'BABBLE' ? speaker : '', how, text].join('|');
  const known = timed.get(key);
  if (known !== undefined) return known;
  const { words, seconds } = planLine(
    lineOptions(text, v, { ...mannerOfWords(how), strength: FELT, tongue: tongueOf(speaker) }),
  );
  const s = words.length ? seconds : null;
  timed.set(key, s);
  // the lines of a long film
  if (timed.size > 6000) timed.delete(timed.keys().next().value!);
  return s;
}
