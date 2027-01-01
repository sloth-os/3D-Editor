import type { ScriptScene } from '../../film/scenes';
import type { MoodName } from './moods';

/*
 * The mood a scene of a script has by what happens in it, for a score nobody has given moods to. Every word
 * counts for the mood it belongs to, once; a scene that says too little has none, and the music goes on as
 * it was.
 */

/** Words of a mood, and how much one of them says. */
const SIGNS: readonly (readonly [MoodName, number, RegExp])[] = [
  [
    'CHASE',
    2,
    /\b(?:chases?|flees?|escapes?|pursu\w+|runs? (?:after|for (?:his|her|their) li\w+)|races? (?:after|down|through))\b/gi,
  ],
  [
    'SAD',
    2,
    /\b(?:cries|weeps?|tears|sobs?|funeral|grave|mourns?|farewell|goodbye|lonely|all alone|heartbroken|died)\b/gi,
  ],
  [
    'TENSE',
    1,
    /\b(?:storm\w*|thunder\w*|lightning|flood\w*|danger\w*|afraid|scared|fear|terrified|screams?|sirens?|trapped|sinks?|knife|gun|explo\w+|flames|alarm|shouting|trembl\w+|darkness|flickers?)\b/gi,
  ],
  [
    'MYSTERIOUS',
    1,
    /\b(?:mist\w*|fog\w*|shadows?|creeps?|whisper\w*|secret\w*|strange|candle|owl|moonlight|footsteps|hidden|by itself|cave|tiptoes?)\b/gi,
  ],
  [
    'WONDER',
    1,
    /\b(?:wonder\w*|glow\w*|magic\w*|stars|fireflies|firefly|shimmer\w*|sparkl\w*|amazed|marvels?|rainbow|golden|swarm of lights?)\b/gi,
  ],
  [
    'COMIC',
    1.5,
    /\b(?:trips (?:over|on)|slips|falls over|bumps into|clumsy|sneezes|stuck|topples|splat|banana|hiccups?)\b/gi,
  ],
  [
    'PLAYFUL',
    1,
    /\b(?:laughs?|giggles?|jokes?|plays|dances?|skips|tickles?|grins?|games?|toys?|puppy|kitten)\b/gi,
  ],
  ['LULLABY', 1.5, /\b(?:falls asleep|asleep|cradle|tucks|lullaby|bedtime|yawns?)\b/gi],
  [
    'TENDER',
    1,
    /\b(?:hugs?|embrac\w+|kiss\w*|holds (?:his|her|their) hand|smiles?|strokes|gently|softly|love\w*|home)\b/gi,
  ],
  [
    'PASTORAL',
    1,
    /\b(?:birds|birdsong|sunshine|sunny|sun|meadow|fields?|cows?|sheep|garden|flowers|brook|butterfl\w+|bees)\b/gi,
  ],
  [
    'ADVENTUROUS',
    1.5,
    /\b(?:sets? off|climbs?|sails? (?:out|away|off)|journey|map|treasure|leaps?|flies over|expedition)\b/gi,
  ],
  ['TRIUMPHANT', 1.5, /\b(?:cheers?|wins|won|trophy|medal|victory|applau\w+|finish line)\b/gi],
  ['BUSY', 1, /\b(?:crowd\w*|market|traffic|hurr(?:y|ies)|factory|machines?|typing|workers|rush\w*)\b/gi],
  ['EERIE', 2, /\b(?:ghosts?|haunted|skeletons?|graveyard|monsters?|creepy|eyes in the dark)\b/gi],
  ['DREAMY', 1.5, /\b(?:dreams?|floats?|underwater|clouds|weightless|memories)\b/gi],
];
/** What a mood needs before the music follows it. */
const ENOUGH = 2;

export interface SceneMood {
  mood: MoodName;
  /** The words it was read from. */
  by: string[];
}

export function sceneMood(
  scene: Pick<ScriptScene, 'action' | 'lines' | 'daytime' | 'heading'>,
): SceneMood | null {
  const text = [scene.heading, ...scene.action, ...scene.lines.map((l) => l.parenthetical)]
    .join('\n')
    // what is over, or is not there, makes no mood
    .replace(
      /[^.!?\n]*\b(?:(?:is|has|have|are) (?:over|gone|passed|stopped|ended)|no longer)\b[^.!?\n]*/gi,
      '',
    );
  let best: (SceneMood & { weight: number }) | null = null;
  for (const [mood, each, re] of SIGNS) {
    const by = [...new Set([...text.matchAll(re)].map((m) => m[0].toLowerCase()))];
    let weight = by.length * each;
    if (by.length && scene.daytime === 'NIGHT' && /^(?:MYSTERIOUS|TENSE|EERIE)$/.test(mood)) weight += 0.5;
    if (by.length && /^(?:DAWN|DAY)$/.test(scene.daytime) && /^(?:PASTORAL|PLAYFUL)$/.test(mood)) weight += 1;
    if (weight >= ENOUGH && (!best || weight > best.weight)) best = { mood, by, weight };
  }
  return best && { mood: best.mood, by: best.by };
}
