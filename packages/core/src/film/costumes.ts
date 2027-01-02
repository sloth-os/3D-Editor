import { CLOTHES } from '../character/clothes-words';
import { tradeClothes } from '../character/described';
import { READY_OUTFITS, readyOutfitIn } from '../character/ready-outfits';
import { CLOTHES_SLOT, type ClothesSlot } from '../character/spec';
import { USUAL_OUTFIT } from '../character/worn';
import type { NameBook } from './beats';
import { headingHour, type ScriptScene } from './scenes';
import { scriptWords } from './script-words';

/*
 * What the script has people wear: 'MILA (8), in her nightgown', 'Grandpa pulls on his boots', 'She takes off her coat'.
 * Somebody keeps on what was said of them while the story goes on at the same time of day; in a scene at another hour
 * they are in their usual clothes again.
 */

/** What somebody has on in a scene, or from a moment of it on. */
export interface ScriptCostume {
  scene: string;
  who: string;
  /**
   * In words an outfit is made from: 'pyjamas', 'pyjamas, red coat'; 'usual' for the clothes they always wear. From a
   * moment on it is what is new over what they have on at the beginning of the scene: 'red coat', 'without hat'.
   */
  wears: string;
  /** The beat of the scene after which they have it on (an index into its beats); null: from its beginning. */
  after: number | null;
  /** The sentence that says so, and the number of its scene. */
  text: string;
  said: string;
}

const READY = READY_OUTFITS.map((o) => o.words).join('|');
const GARMENTS = CLOTHES.map(([names]) => names).join('|');
const SMALL = 'an?|the|her|his|their|its|some|only|just|nothing but|a pair of';
/** Words that do not stand between a garment and what is said of it. */
const ENDS =
  'an?|the|his|her|their|its|in|into|with|and|or|of|at|on|off|for|who|that|to|by|from|over|under|as|is|are|has|have|then';
const ADJECTIVES = `(?:(?!(?:${ENDS})\\b)[a-z'-]+,?\\s+){0,4}?`;
/** What makes a garment a part of something else: a coat pocket is no coat. */
const NO_MORE =
  "(?!\\s*(?:pocket|sleeve|button|shop|store|rack|hook|box|drawer|closet|collar|hood|lining|rental|department|rehearsal|stand|brim)s?\\b|['’]s\\b)";
const ONE = `(?:(?:${SMALL})\\s+)*${ADJECTIVES}(?:${READY}|${GARMENTS})(?:e?s)?\\b${NO_MORE}`;
const LIST = `(${ONE}(?:\\s*(?:,\\s*(?:and|with|but)?|\\band|\\bwith|\\bover|\\bunder|\\bbut)\\s+(?:(?:no|without)\\s+)?${ONE})*)`;

/** What somebody has on already. */
const WEARS = new RegExp(
  `\\b(?:wear(?:s|ing)?|dressed(?: up)? (?:in|as)|(?:clad|wrapped) in|has on)\\s+${LIST}`,
  'gi',
);
/** In the clothes of a trade: 'dressed as a knight'. */
const AS = new RegExp(`\\bdressed(?: up)? as\\s+((?:(?:${SMALL})\\s+)?[a-z'-]+(?:\\s+[a-z'-]+)?)`, 'gi');
const IS_IN = new RegExp(`\\bin\\s+${LIST}`, 'gi');
/** What is in there is no person: 'hides the letter in his coat'. */
const HIDES =
  /\b(?:hid|bur(?:y|ie)|wrap|tuck|stuff|stick|stuck|rummag|fumbl|search|dig|dug|find|found|feel|felt|put|drop|keep|kept|look|carr|catch|caught|tangl)\w*\b[^,;]*$/i;
/** What they have on from then on. */
const PUTS_ON = [
  new RegExp(
    `\\b(?:(?:put|pull|throw|slip|draw|tie|button|get|drag|haul)(?:s|ting|ping|ing)? on|(?:slip|get|climb|wriggle|step|struggle)(?:s|ping|ting|ing)? into|chang(?:es|ing) into)\\s+${LIST}`,
    'gi',
  ),
  new RegExp(
    `\\b(?:put|pull|throw|slip|drag|haul)(?:s|ting|ping|ing)?\\s+${LIST}\\s+(?:back\\s+)?on\\b`,
    'gi',
  ),
];
const TAKES_OFF = [
  new RegExp(
    `\\b(?:(?:tak|pull|strip|kick|slip|throw|peel|shak)(?:es?|s|ping|ing) off|sheds?|shedding|(?:slip|get|climb|wriggle|step)(?:s|ping|ting|ing)? out of)\\s+${LIST}`,
    'gi',
  ),
  new RegExp(`\\b(?:tak|pull|strip|kick|slip|throw|peel)(?:es?|s|ping|ing)\\s+${LIST}\\s+off\\b`, 'gi'),
];
const DRESSES = /\b(?:gets?|getting) dressed\b/gi;
const BARE =
  /\b(?:bare ?foot(?:ed)?|in (?:(?:his|her|their) )?bare feet|bare ?headed|in (?:(?:his|her|their) )?socks)\b/gi;
const ALL = /^(?:they|both|all|everyone|everybody|the two|the (?:children|kids|others))\b/i;

/** A garment somebody has on over the rest, or has taken off. */
interface Piece {
  slot: ClothesSlot;
  words: string;
  off: boolean;
}
/** What is known of somebody's clothes: an outfit there is one word for (null: the usual ones), and what goes over it. */
interface Worn {
  whole: string | null;
  pieces: Piece[];
  text: string;
  said: string;
}

const inWords = (w: Worn): string =>
  [w.whole, ...w.pieces.map((p) => (p.off ? `without ${p.words}` : p.words))].filter(Boolean).join(', ') ||
  USUAL_OUTFIT;

/** What is new since the beginning of a scene. */
function newIn(start: Worn | undefined, now: Worn): string {
  const had = start?.pieces ?? [];
  const pieces = now.pieces.filter((p) => !had.includes(p));
  const whole = now.whole === (start?.whole ?? null) ? null : (now.whole ?? USUAL_OUTFIT);
  return inWords({ ...now, whole, pieces });
}

const bare = (words: string): string =>
  words
    .toLowerCase()
    .replace(/’/g, "'")
    .replace(new RegExp(`^(?:(?:${SMALL})\\s+)+`), '')
    .trim();

/** 'swimsuits' as one of several people wears one: 'swimsuit'. */
const PAIRS =
  'pyjama|pajama|pj|trouser|pant|jean|legging|short|dungaree|overall|boot|welly|wellington|shoe|sneaker|trainer|slipper|sandal|sock|glove|mitten|glass|spectacle|clothe|trunk';
const MANY = new RegExp(`\\b(?!(?:${PAIRS})(?:e?s)?$)(${READY}|${GARMENTS})e?s$`, 'i');

/** The garments of a list one by one, each with the part of the body it covers. */
function garmentsIn(list: string): { ready: string | null; pieces: Piece[] } {
  const pieces: Piece[] = [];
  let ready: string | null = null;
  const parts = list.split(/\s*,\s*(?:and|with|but)?\s*|\s+(?:and|with|over|under|but)\s+/i).filter(Boolean);
  for (const part of parts) {
    const off = /^(?:no|without)\s+/i.exec(part)?.[0];
    const words = bare(off ? part.slice(off.length) : part).replace(MANY, '$1');
    if (!off && readyOutfitIn(words)) {
      ready = words;
      continue;
    }
    const item = CLOTHES.find(([names]) => new RegExp(`\\b(?:${names})$`, 'i').test(words))?.[1];
    if (item) pieces.push({ slot: CLOTHES_SLOT[item], words, off: !!off });
  }
  return { ready, pieces };
}

/** When a scene plays. */
type Hour = Pick<ScriptScene, 'daytime'> & { morning: boolean };

const MORNING = /(?<!\p{L})(?:MORNING|MORGEN|VORMITTAG|MATIN|MAÑANA)(?!\p{L})/iu;

/** When a scene plays: where it tells nothing of it, or LATER, as the scene before. */
function hourOf(scene: ScriptScene, before: Hour | null): Hour {
  const told = headingHour(scene.time);
  if (before && (told === null || told === 'SAME')) return before;
  return { daytime: scene.daytime, morning: MORNING.test(scene.time) };
}

/** Whether a scene plays on at the same time of day: nobody has changed in between unless it is said. */
function goesOn(was: Hour, now: Hour, scene: ScriptScene): boolean {
  if (
    /\b(?:NEXT|FOLLOWING|ANOTHER)\b|\b(?:DAYS?|WEEKS?|MONTHS?|YEARS?)\s+(?:LATER|AFTER|EARLIER|AGO|BEFORE)\b|\bFLASH ?BACK\b|\bDREAM\b/i.test(
      `${scene.time} ${scene.heading}`,
    )
  )
    return false;
  // (a morning after any other hour is that of another day)
  if (now.morning && !was.morning) return false;
  return was.daytime === now.daytime || (was.daytime === 'DUSK' && now.daytime === 'NIGHT');
}

/**
 * Whom a phrase speaks of: the last one named before it whom 'his' or 'her' in it fits, all of them for 'their', else
 * who does the sentence.
 */
function whose(book: NameBook, before: string, phrase: string, by: string | null): string[] {
  const own = /\b(?:her|his)\b/i.exec(phrase)?.[0].toLowerCase();
  const sex = own === 'her' ? 'she' : own === 'his' ? 'he' : null;
  const fits = (name: string): boolean => {
    const called = book.called.get(name);
    return !sex || !called || called === sex;
  };
  const named = book.find(scriptWords(before).map((w) => w.word)).filter((h) => !h.owns);
  if (/\btheir\b/i.test(phrase) && named.length) return [...new Set(named.map((h) => h.name))];
  const last = named.reverse().find((h) => fits(h.name));
  return last ? [last.name] : by && fits(by) ? [by] : [];
}

/** What the people of a script have on, scene by scene: what the script says, and what goes on from the scenes before. */
export function scriptCostumes(scenes: readonly ScriptScene[], book: NameBook): ScriptCostume[] {
  const out: ScriptCostume[] = [];
  let worn = new Map<string, Worn>();
  let last: Hour | null = null;
  for (const scene of scenes) {
    const hour = hourOf(scene, last);
    if (last && !goesOn(last, hour, scene)) worn = new Map();
    last = hour;
    /** What is said of somebody before anything happens to their clothes holds from the beginning of the scene. */
    const first = new Map<string, Worn>();
    for (const [who, w] of worn) if (scene.characters.includes(who)) first.set(who, w);
    const later: ScriptCostume[] = [];
    const changed = new Set<string>();
    scene.beats.forEach((beat, i) => {
      const text = beat.text.replace(/\s+/g, ' ');
      type Hit = { at: number; phrase: string; list: string; how: 'HAS' | 'ON' | 'OFF' | 'DRESSED' };
      const hits: Hit[] = [];
      const find = (re: RegExp, how: Hit['how'], fit: (at: number) => boolean = () => true): void => {
        for (const m of text.matchAll(re))
          if (
            fit(m.index) &&
            !hits.some((h) => m.index < h.at + h.phrase.length && h.at < m.index + m[0].length)
          )
            hits.push({ at: m.index, phrase: m[0], list: m[1] ?? m[0], how });
      };
      for (const re of TAKES_OFF) find(re, 'OFF');
      for (const re of PUTS_ON) find(re, 'ON');
      find(DRESSES, 'DRESSED');
      find(WEARS, 'HAS');
      find(AS, 'HAS');
      find(IS_IN, 'HAS', (at) => !HIDES.test(text.slice(0, at)));
      find(BARE, 'HAS');
      for (const h of hits.sort((a, b) => a.at - b.at)) {
        const before = text.slice(0, h.at);
        const people =
          ALL.test(text) && !book.find(scriptWords(before).map((w) => w.word)).length
            ? scene.characters.filter((c) => !scene.voices.includes(c))
            : whose(book, before, h.phrase, beat.by);
        for (const who of people) {
          const was = worn.get(who) ?? { whole: null, pieces: [], text, said: scene.number };
          const now = dressed(was, h.how, h.list);
          if (!now) continue;
          const next = { ...now, text, said: scene.number };
          worn.set(who, next);
          if (h.how === 'HAS' && !changed.has(who)) first.set(who, next);
          else {
            changed.add(who);
            const wears = newIn(first.get(who), next);
            later.push({ scene: scene.number, who, wears, after: i, text, said: scene.number });
          }
        }
      }
    });
    for (const [who, w] of first)
      out.push({ scene: scene.number, who, wears: inWords(w), after: null, text: w.text, said: w.said });
    out.push(...later);
  }
  // (what is usual from the beginning needs no word)
  return out.filter((c) => c.after !== null || c.wears !== USUAL_OUTFIT);
}

/** What somebody has on after a phrase; null when it says nothing new. */
function dressed(was: Worn, how: 'HAS' | 'ON' | 'OFF' | 'DRESSED', list: string): Worn | null {
  if (how === 'DRESSED') return { ...was, whole: null, pieces: [] };
  if (/^(?:bare|in )/i.test(list)) {
    const slot: ClothesSlot = /head/i.test(list) ? 'head' : 'feet';
    return {
      ...was,
      pieces: [
        ...was.pieces.filter((p) => p.slot !== slot),
        { slot, words: slot === 'head' ? 'hat' : 'shoes', off: true },
      ],
    };
  }
  const said = garmentsIn(list);
  const { pieces } = said;
  const ready = said.ready ?? (!pieces.length && tradeClothes(list.toLowerCase()) ? bare(list) : null);
  if (!ready && !pieces.length) return null;
  if (how === 'OFF') {
    if (ready) return { ...was, whole: null, pieces: [] };
    const off = new Set(pieces.map((p) => p.slot));
    return {
      ...was,
      pieces: [...was.pieces.filter((p) => !off.has(p.slot)), ...pieces.map((p) => ({ ...p, off: true }))],
    };
  }
  const on = new Set(pieces.map((p) => p.slot));
  return {
    ...was,
    whole: ready ?? was.whole,
    pieces: [...(ready ? [] : was.pieces.filter((p) => !on.has(p.slot))), ...pieces],
  };
}
