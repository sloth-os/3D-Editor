import type { ExpressionName } from '../character/face-controls';
import { scriptWords, type ActKind } from './script-words';

/*
 * What a sentence of the action has somebody do, verb by verb, for the acting (perform-plan.ts): what the
 * verb acts on, where it goes, with whom, and in what mood: 'Mira runs towards him and stops, shy' is a run
 * to GRANDPA, then a stop with a shy face.
 */

/** Where somebody goes, looks or puts something: how it lies to a thing, a place or somebody. */
export interface DeedWay {
  how: WayHow;
  /** The thing or place in the script's words, '' when it is somebody or nothing ('away'). */
  where: string;
  /** The character it is, null when it is none. */
  who: string | null;
}

export const WAY_HOWS = [
  'to',
  'from',
  'up',
  'down',
  'across',
  'along',
  'around',
  'past',
  'through',
  'after',
  'away',
  'back',
  'in',
  'out',
  'on',
  'off',
  'over',
  'behind',
  'before',
  'by',
  'under',
  'with',
] as const;
export type WayHow = (typeof WAY_HOWS)[number];

/** One thing somebody does in a sentence. */
export interface ScriptDeed {
  /** Base form of its verb; '' where a word alone tells how somebody feels ('Fear.'). */
  verb: string;
  kind: ActKind;
  /** The words after the verb, up to the next one. */
  rest: string;
  /** What it is done to: 'the paper boat', '' without. */
  object: string;
  /** To or with whom, null without. */
  partner: string | null;
  /** The small word the verb goes with: 'down' of 'sits down', '' without. */
  particle: string;
  /** Where to, from, past what, in the order of the words. */
  ways: DeedWay[];
  /** What shows in the face. */
  mood: { expression: ExpressionName; amount: number } | null;
}

/** Prepositions as the ways they mean. */
const PREPOSITIONS: Readonly<Record<string, WayHow>> = {
  to: 'to',
  towards: 'to',
  toward: 'to',
  at: 'to',
  for: 'to',
  into: 'in',
  in: 'in',
  inside: 'in',
  within: 'in',
  onto: 'on',
  on: 'on',
  upon: 'on',
  atop: 'on',
  from: 'from',
  up: 'up',
  down: 'down',
  across: 'across',
  along: 'along',
  around: 'around',
  round: 'around',
  about: 'around',
  past: 'past',
  through: 'through',
  after: 'after',
  over: 'over',
  behind: 'behind',
  before: 'before',
  opposite: 'before',
  beside: 'by',
  by: 'by',
  near: 'by',
  against: 'by',
  between: 'by',
  under: 'under',
  beneath: 'under',
  below: 'under',
  with: 'with',
  off: 'off',
  out: 'out',
};
/** Words that say a way alone, with nothing after them. */
const ALONE: Readonly<Record<string, WayHow>> = {
  away: 'away',
  off: 'away',
  back: 'back',
  home: 'away',
  up: 'up',
  down: 'down',
  out: 'out',
  outside: 'out',
  in: 'in',
  inside: 'in',
  over: 'to',
  around: 'around',
  round: 'around',
  past: 'past',
  forward: 'to',
  forwards: 'to',
  along: 'along',
  upwards: 'up',
  downwards: 'down',
};
const PARTICLES = new Set([
  'up',
  'down',
  'out',
  'in',
  'off',
  'on',
  'over',
  'around',
  'away',
  'back',
  'apart',
]);
const PRONOUN = /^(?:him|her|them|each|one|herself|himself|themselves|it|itself)$/;
const SELF = /^(?:herself|himself|themselves|itself|it)$/;
const DETERMINER = /^(?:the|an?|his|her|its|their|my|your|our)$/;
/** What a deed is done to when those who do it do it to one another. */
export const EACH_OTHER = 'each other';
/** What hands do with a small word before the thing: 'picks up the cup', 'blows out the candle'. */
const HANDS_ON: ReadonlySet<ActKind> = new Set(['HANDLE', 'TOUCH']);
/** Words that end what a preposition or a verb goes with. */
const ENDS = /^(?:and|but|while|as|who|which|that|then|so|because|until|when|again|like|if|where|with)$/;
const ADVERB =
  /^(?:(?!(?:fire|butter|dragon|house|drag|may|gad)?fly$|(?:fam|l|bel|jel|dol|bul|hol|al|gul|tel|ral|ug|cur|love|friend|lone|sil|wool)i?ly$)\w{2,}ly|again|together|alone|there|here|now|still|once|twice|too|very|all|at)$/;

/** What shows in a face when a word says how somebody feels: the expression and how strong. */
const MOODS: Readonly<Record<string, readonly [ExpressionName, number]>> = {};
const mood = (expression: ExpressionName, amount: number, words: string): void => {
  for (const w of words.split(' ')) (MOODS as Record<string, unknown>)[w] = [expression, amount];
};
mood(
  'joy',
  0.9,
  'joy happy happily joyful delighted delight cheerful cheerfully beaming thrilled excited excitedly',
);
mood(
  'content',
  1,
  'content contented calm calmly peaceful peacefully gentle gently warm warmly kind kindly friendly',
);
mood('content', 1, 'hopeful hope grateful gratefully tenderly tender');
mood('content', 0.35, 'softly');
mood(
  'sad',
  1,
  'sad sadly sadness sorrow unhappy disappointed gloomy heartbroken lonely forlorn grief tears tearful',
);
mood('anger', 1, 'angry angrily anger furious furiously fury annoyed cross crossly grim grimly irritated');
mood('fear', 1, 'fear afraid scared frightened anxious anxiously nervous nervously worried worry fearful');
mood('terror', 0.9, 'terror terrified horror horrified panic panicked');
mood('surprise', 1, 'surprise surprised startled shocked shock stunned astonished baffled speechless');
mood('wonder', 1, 'wonder awe amazed amazement enchanted spellbound fascinated');
mood('shy', 1, 'shy shyly bashful bashfully timid timidly');
mood('embarrassed', 1, 'embarrassed ashamed sheepish sheepishly guilty guiltily');
mood('proud', 1, 'proud proudly triumphant triumphantly');
mood(
  'determined',
  1,
  'determined determination resolute resolutely bravely brave firm firmly serious seriously',
);
mood('confused', 1, 'puzzled confused puzzlement');
mood('doubt', 1, 'sceptical skeptical doubtful suspicious suspiciously wary warily');
mood('tired', 1, 'tired exhausted weary wearily worn');
mood('sleepy', 1, 'sleepy sleepily drowsy');
mood('bored', 1, 'bored');
mood('relief', 1, 'relieved relief');
mood('mischief', 1, 'mischievous mischievously sly slyly');
mood('love', 1, 'lovingly fondly');

/** What verbs show in a face by themselves. */
const FACES: Readonly<Record<string, readonly [ExpressionName, number]>> = {
  smile: ['joy', 0.7],
  grin: ['joy', 1],
  beam: ['joy', 1],
  laugh: ['laugh', 1],
  giggle: ['laugh', 0.7],
  chuckle: ['laugh', 0.5],
  cheer: ['joy', 1],
  cry: ['crying', 1],
  weep: ['crying', 1],
  sob: ['crying', 1],
  frown: ['doubt', 0.8],
  scowl: ['anger', 0.8],
  glare: ['anger', 1],
  sigh: ['sad', 0.5],
  gasp: ['surprise', 1],
  wince: ['pain', 0.8],
  yawn: ['yawn', 1],
  pout: ['sad', 0.7],
  think: ['thinking', 0.9],
  ponder: ['thinking', 1],
  consider: ['thinking', 0.8],
  wonder: ['wonder', 0.8],
  hope: ['content', 0.8],
  relax: ['relief', 0.8],
  exhale: ['relief', 0.7],
  smirk: ['smug', 1],
  grimace: ['pain', 0.7],
  tremble: ['fear', 0.8],
  shiver: ['fear', 0.4],
  freeze: ['surprise', 0.7],
  flinch: ['fear', 0.8],
  hesitate: ['doubt', 0.6],
  realize: ['surprise', 0.7],
  realise: ['surprise', 0.7],
  remember: ['thinking', 0.7],
  stare: ['wonder', 0.4],
  marvel: ['wonder', 1],
  scream: ['terror', 1],
  yell: ['rage', 0.7],
  kiss: ['kiss', 1],
  hug: ['love', 0.7],
  embrace: ['love', 0.7],
  sleep: ['asleep', 1],
  doze: ['asleep', 1],
  blush: ['embarrassed', 0.8],
};

/** What the words of a text say of a face, null when they say nothing. */
export function moodOf(text: string): ScriptDeed['mood'] {
  const words = scriptWords(text).map((w) => w.word.toLowerCase());
  for (let i = 0; i < words.length; i++) {
    // 'not afraid', 'nothing happy'
    if (/^(?:not|no|never|without|nothing|hardly|un)$/.test(words[i - 1] ?? '')) continue;
    const hit = Object.hasOwn(MOODS, words[i]) ? MOODS[words[i]] : null;
    // 'a warm coat' is no feeling; 'a warm smile' is one
    if (
      !hit ||
      (/^(?:a|an|the|his|her|its|their)$/.test(words[i - 1] ?? '') && !FEELS.test(words[i + 1] ?? ''))
    )
      continue;
    return { expression: hit[0], amount: hit[1] };
  }
  return null;
}
const FEELS = /^(?:|smile|grin|face|look|eyes|laugh|voice|nod|wave)$/;

/** What one does with a thing for somebody, whom the sentence may name before it. */
const GIVES = /^(?:give|hand|pass|offer|bring|show|lend|fetch|throw|toss|lob|fling|slide)$/;

/** Somebody named in a sentence, by the place of the word. */
interface Somebody {
  name: string;
  at: number;
  to: number;
  owns: boolean;
}

/**
 * What a verb does in its sentence. `words`: the sentence's; `at`: the verb's place; `end`: where the next verb
 * is; `people`: the characters named, pronouns too; `by`: who does it.
 */
export function readDeed(
  text: string,
  words: readonly { word: string; at: number }[],
  verb: { base: string; kind: ActKind; at: number },
  end: number,
  people: readonly Somebody[],
  by: string | null = null,
): ScriptDeed {
  const until = words[end]?.at ?? text.length;
  const from = words[verb.at] ? words[verb.at].at + words[verb.at].word.length : text.length;
  const rest = text
    .slice(from, until)
    .replace(/[\s,;:–—-]*\b(?:and|then|and then|but|while|as|who|which)?\s*$/i, '')
    .replace(/[\s.!?…"”]+$/, '')
    .trim();
  const low = (i: number): string => (i < end ? (words[i]?.word.toLowerCase() ?? '') : '');
  /** Whether something else than blanks lies between two words. */
  const gap = (i: number): boolean =>
    i > verb.at &&
    /[,;:.!?…–—(]/.test(text.slice(words[i - 1].at + words[i - 1].word.length, words[i]?.at ?? 0));
  const named = (i: number): Somebody | undefined => people.find((p) => p.at === i);
  const out: ScriptDeed = {
    verb: verb.base,
    kind: verb.kind,
    rest,
    object: '',
    partner: null,
    particle: '',
    ways: [],
    mood: null,
  };
  const partner = (name: string): void => {
    if (name !== by) out.partner ??= name;
  };
  let i = verb.at + 1;
  /** Reads what a preposition or the verb goes with: somebody, or a thing. */
  const phrase = (): { where: string; who: string | null; owner: string | null } => {
    const who = named(i);
    if (who && !who.owns) {
      const name = who.name;
      i = who.to;
      return { where: '', who: name, owner: null };
    }
    const owner = who?.owns ? who.name : null;
    const begin = i;
    while (i < end && i < begin + 7) {
      const w = low(i);
      if (i > begin && (gap(i) || ENDS.test(w) || PREPOSITIONS[w] || (w === 'next' && low(i + 1) === 'to')))
        break;
      // 'puts the cup back', but not 'leans his back against the wall'
      if (i > begin && ALONE[w] && !(w === 'back' && DETERMINER.test(low(i - 1)))) break;
      if (ENDS.test(w) || (i > begin && ADVERB.test(w))) break;
      if (i === begin && !owner && PRONOUN.test(w)) {
        i++;
        // 'at each other', 'next to one another'
        if (/^(?:each|one)$/.test(w) && /^(?:other|another)$/.test(low(i))) {
          i++;
          return { where: EACH_OTHER, who: null, owner: null };
        }
        return { where: '', who: null, owner: null };
      }
      i++;
    }
    // 'the edge of the pier'
    while (i < end && low(i) === 'of' && !gap(i)) {
      i++;
      while (i < end && !gap(i) && !ENDS.test(low(i)) && !PREPOSITIONS[low(i)]) i++;
    }
    if (i === begin) return { where: '', who: null, owner };
    const last = words[i - 1];
    return { where: text.slice(words[begin].at, last.at + last.word.length), who: null, owner };
  };
  let first = true;
  while (i < end) {
    const w = low(i);
    const aside = gap(i);
    if (aside) first = false;
    if (ADVERB.test(w) && w !== 'at') {
      i++;
      continue;
    }
    const next = low(i + 1);
    const closes = i + 1 >= end || gap(i + 1) || ENDS.test(next) || ADVERB.test(next);
    // 'gets up', 'sits down by the fire', 'looks up at the lamp', 'goes over to him'
    if (
      Object.hasOwn(ALONE, w) &&
      (closes || (PREPOSITIONS[next] && next !== 'of') || w === 'away' || w === 'back')
    ) {
      if (first && !out.particle && PARTICLES.has(w)) out.particle = w;
      out.ways.push({ how: ALONE[w], where: '', who: null });
      i++;
      continue;
    }
    // 'picks up a cup', 'takes off his hat', 'switches on the lamp'
    if (
      i === verb.at + 1 &&
      PARTICLES.has(w) &&
      next !== 'of' &&
      (HANDS_ON.has(verb.kind) || /^(?:turn|switch)$/.test(verb.base)) &&
      !/^(?:fall|climb|step|jump|lean|reach|press|knock|tap|hide)$/.test(verb.base)
    ) {
      out.particle = w;
      i++;
      const what = phrase();
      if (what.who) partner(what.who);
      if (what.owner) partner(what.owner);
      if (what.where) out.object = what.where;
      first = false;
      continue;
    }
    if (Object.hasOwn(PREPOSITIONS, w)) {
      let how = PREPOSITIONS[w];
      i++;
      // 'out of the door', 'in front of the house', 'next to her', 'up to him', 'out from behind the tree'
      if (low(i) === 'of') i++;
      if (w === 'in' && low(i) === 'front') {
        i += low(i + 1) === 'of' ? 2 : 1;
        how = 'before';
      }
      if (how === 'out') how = 'from';
      const at = phrase();
      // 'looks around her'
      const self = at.who !== null && at.who === by;
      if (at.where || at.who) out.ways.push({ how, where: at.where, who: self ? null : at.who });
      if (at.who) partner(at.who);
      if (at.owner && !at.who) partner(at.owner);
      first = false;
      continue;
    }
    if (w === 'next' && next === 'to') {
      i += 2;
      const at = phrase();
      if (at.where || at.who) out.ways.push({ how: 'by', where: at.where, who: at.who });
      if (at.who) partner(at.who);
      continue;
    }
    if (ENDS.test(w)) {
      i++;
      continue;
    }
    const before = i;
    const what = phrase();
    if (first) {
      if (what.who) {
        partner(what.who);
        // 'gives Anna the lamp', 'throws him a rope'
        if (GIVES.test(verb.base) && !gap(i) && DETERMINER.test(low(i))) {
          const thing = phrase();
          if (thing.where) {
            Object.assign(out, { object: thing.where, kind: 'HANDLE' });
            if (what.who !== by) out.ways.push({ how: 'to', where: '', who: what.who });
          }
        }
      } else if (what.where && !SELF.test(what.where.toLowerCase())) out.object = what.where;
      if (what.owner) partner(what.owner);
    }
    // 'He sits by the window, his back to them': what is said of something else goes on to the next comma
    else if (aside) while (i < end && !gap(i)) i++;
    first = false;
    if (i === before) i++;
  }
  // 'follows her with his eyes'
  if (out.ways.some((w) => w.how === 'with' && /\b(?:eyes|gaze)\b/i.test(w.where))) out.kind = 'LOOK';
  out.mood = Object.hasOwn(FACES, verb.base)
    ? { expression: FACES[verb.base][0], amount: FACES[verb.base][1] }
    : moodOf(rest);
  return out;
}

/** What a word alone tells of whom was spoken of: 'Fear.' Null when it tells nothing. */
export function moodDeed(text: string): ScriptDeed | null {
  const m = moodOf(text);
  return (
    m && { verb: '', kind: 'FACE', rest: text, object: '', partner: null, particle: '', ways: [], mood: m }
  );
}
