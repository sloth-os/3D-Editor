import type { ExpressionName } from '../character/face-controls';
import { moodMix } from '../clips/act/moods';
import { joinMixes, walkPace, type StyleMix } from '../desk/characters/gait-styles';
import { moodOf, type ScriptDeed } from './deeds';

/*
 * In what manner somebody goes and stands, by the words of the script (docs/film-editing.md, "Acting the script"):
 * the verb, what is said of the way, and how they feel; their habit comes under it where the walk is made.
 */

/** Manners that verbs of going have by themselves. */
const BY_VERB: Readonly<Record<string, StyleMix>> = {
  stroll: { happy: 0.3 },
  saunter: { happy: 0.3, proud: 0.4 },
  amble: { happy: 0.25 },
  march: { march: 1 },
  storm: { angry: 1.15 },
  stomp: { angry: 0.9, heavy: 0.5 },
  strut: { proud: 1.1 },
  swagger: { proud: 1.1, heavy: 0.3 },
  stride: { proud: 0.6 },
  prance: { happy: 1, light: 0.5 },
  skip: { skip: 1 },
  bounce: { happy: 1.1 },
  sneak: { sneaky: 1 },
  creep: { sneaky: 1.1 },
  slink: { sneaky: 0.9 },
  prowl: { sneaky: 0.8 },
  tiptoe: { sneaky: 0.8, light: 0.4 },
  stagger: { drunk: 1.1 },
  lurch: { drunk: 1.1 },
  wobble: { drunk: 0.9 },
  stumble: { drunk: 0.6, tired: 0.4 },
  totter: { old: 0.7, drunk: 0.4 },
  limp: { limp: 1 },
  hobble: { limp: 0.9, old: 0.5 },
  shuffle: { old: 0.6, tired: 0.4 },
  shamble: { tired: 0.8, old: 0.3 },
  trudge: { tired: 1, heavy: 0.3 },
  slog: { tired: 0.9, heavy: 0.5 },
  plod: { heavy: 0.8, tired: 0.5 },
  lumber: { heavy: 1.1 },
  waddle: { heavy: 1 },
  flee: { afraid: 0.5 },
  scurry: { afraid: 0.4 },
  scamper: { child: 0.6, happy: 0.4 },
};

/** What is said of the way somebody goes or stands. */
const BY_WORDS: readonly (readonly [RegExp, StyleMix])[] = [
  [/\b(?:limp|limping|a (?:bad|sore|stiff) leg)\b/i, { limp: 1 }],
  [/\b(?:tiptoe|tiptoes|tiptoeing|stealthily|furtively|sneaking|creeping)\b/i, { sneaky: 0.9 }],
  [/\b(?:quietly|silently|carefully|cautiously|noiselessly|without a sound)\b/i, { sneaky: 0.4 }],
  [/\b(?:drunk|drunkenly|tipsy|unsteadily|dizzy|dizzily|reeling|swaying)\b/i, { drunk: 1 }],
  [/\b(?:heavily|heavy|ponderously|laboriously)\b/i, { heavy: 0.8 }],
  [/\b(?:stiffly|hunched|stooped|with (?:a|his|her|their) (?:stick|cane))\b/i, { old: 0.7 }],
  [/\b(?:shivering|shivers?|freezing|frozen|chilled)\b/i, { cold: 1 }],
  [/\b(?:lightly|gracefully|nimbly|daintily)\b/i, { light: 0.9 }],
  [
    /\bhead (?:down|low|bowed|hanging)\b|\bshoulders (?:slumped|hanging|low)\b|\bdejected(?:ly)?\b/i,
    { sad: 0.9 },
  ],
  [/\bchin up\b|\bchest out\b|\bhead (?:held )?high\b|\blike a (?:king|queen|hero)\b/i, { proud: 1 }],
  [/\blike a soldier\b|\bin step\b/i, { march: 1 }],
  [/\bdrag(?:s|ging)? (?:his|her|their) feet\b/i, { tired: 1 }],
  [/\b(?:a spring in (?:his|her|their) step|bouncing|bouncily)\b/i, { happy: 1 }],
];

/** What verbs say of a body that stays where it is. */
const STAYING: Readonly<Record<string, StyleMix>> = {
  shiver: { cold: 1 },
  tremble: { afraid: 0.9 },
  cower: { afraid: 1.3 },
  cringe: { afraid: 1 },
  slump: { tired: 1.2 },
  sag: { tired: 1 },
  limp: { limp: 0.6 },
};

/** The styles that what is said of somebody's way asks for. */
export function mannerInWords(text: string): StyleMix {
  return joinMixes(...BY_WORDS.filter(([re]) => re.test(text)).map(([, mix]) => mix));
}

/** The styles a deed of the script goes in: its verb, and what is said of the way. */
export const mannerOfDeed = (d: Pick<ScriptDeed, 'verb' | 'rest'>): StyleMix =>
  joinMixes(Object.hasOwn(BY_VERB, d.verb) ? BY_VERB[d.verb] : null, mannerInWords(d.rest));

/** The styles somebody stands in from a deed on, null when it says nothing of that. */
export function stayingManner(d: Pick<ScriptDeed, 'verb'>): StyleMix | null {
  return Object.hasOwn(STAYING, d.verb) ? STAYING[d.verb] : null;
}

/** How much of a feeling goes from the face into the body. */
const IN_BODY = 0.85;
/** How much the mood of a whole scene is in everybody of it. */
const IN_AIR = 0.45;

/** The styles of a feeling as the script words it. */
export const bodyOfMood = (mood: { expression: ExpressionName; amount: number }): StyleMix =>
  moodMix(mood.expression, IN_BODY * mood.amount);

/** The styles that what a scene feels like (film.scene {mood}) gives everybody in it. */
export function bodyOfScene(words: string): StyleMix {
  const mood = moodOf(words);
  return mood ? moodMix(mood.expression, IN_AIR * mood.amount) : {};
}

/** How much faster or slower than the verb has it somebody goes by their habit and feelings. */
export const paceOfStyles = (mix: StyleMix): number => walkPace(mix) ** 0.7;
