import { sexOf, sexOfName } from '../character/he-she';
import { moodDeed, readDeed, type ScriptDeed } from './deeds';
import type { FountainElement } from './fountain';
import { fountainPlain, isCapitals } from './fountain';
import {
  actionSeconds,
  actionVerbs,
  bodyPart,
  cameraHint,
  CAMERA_WORDS,
  isBeing,
  isLively,
  isMovingThing,
  isSoundWord,
  beginsWithPlace,
  isSurrounding,
  isVerbWord,
  scriptWords,
  shownOfWhoever,
  shownThing,
  standsStill,
  unknownVerb,
  verbObject,
  whatHappens,
  type ActKind,
  type BodyPart,
  type CameraHint,
} from './script-words';

/*
 * The action of a script as beats: one for each sentence, with who does it, what kind of action it is,
 * what is named in capitals and what it asks of the camera. The people are found by their names; a
 * pronoun is whoever was last named and is called so elsewhere in the script.
 */

/** One thing that happens: a sentence of the action. */
export interface ScriptBeat {
  text: string;
  kind: ActKind;
  /** All kinds of action in it, in order ('She kneels and sets the boat down': POSE, HANDLE). */
  kinds: ActKind[];
  /** What somebody does in it, verb by verb. */
  deeds: ScriptDeed[];
  /** Seconds it takes on screen. */
  seconds: number;
  /** Who does it: a character's name, null when it is no character (a gull, the wind, a place). */
  by: string | null;
  /** Who does it together with them ('ANNA, GUS and TOM sit'). */
  with: string[];
  /** The other characters it names, those of `with` too. */
  others: string[];
  /** What does it when no character does, as the script has it ('The boat'). */
  subject: string;
  /** What is looked at, taken, touched ('the paper boat'), '' without. */
  object: string;
  /** What 'it' and 'its' stand for in it, '' without. */
  about: string;
  /** What moves or changes in it when nobody does it, and has to be made to: 'The gate opens'. '' without. */
  happens: string;
  /** At whose body it happens, when nobody does it: 'A firefly drifts past her face'. */
  near: { name: string; part: BodyPart } | null;
  /** Things named in capitals. */
  things: string[];
  /** Sounds named in capitals. */
  sounds: string[];
  camera: CameraHint | null;
  /** A text the picture shows ('SUPER: Ten years later'). */
  super: string;
  /** Paragraph of the scene's action it stands in, from 0: writers begin one where the picture changes. */
  paragraph: number;
}

/** The characters of a script: how the action calls them. */
export interface NameBook {
  /** Every character's name, in the order they appear. */
  names: string[];
  /** The characters a sentence names, in order, with the place of the word (pronouns are not in it). */
  find(words: readonly string[]): { name: string; at: number; to: number; owns: boolean }[];
  /** 'he' or 'she' where the script calls a character so. */
  called: ReadonlyMap<string, 'he' | 'she'>;
}

/** Words of names that say nothing alone: 'the old man' is OLD MAN, but 'old' is not. */
const TITLES = new Set(
  (
    'mr mrs ms miss dr doctor sir madam lady lord king queen prince princess captain old young little big the a an first ' +
    'second third of and voice'
  ).split(' '),
);
/** Cues that name nobody in particular. */
const GROUPS = /^(?:ALL|EVERYBODY|EVERYONE|BOTH|CROWD|CHORUS|VOICES|TOGETHER|OTHERS|ALLE|BEIDE|TOUS|TODOS)$/;
/** Those who are never seen, whatever stands after their name. */
const UNSEEN = /^(?:NARRATOR|NARRATION|VOICE ?OVER|ERZÄHLER(?:IN)?|NARRATEUR|NARRATRICE|NARRADORA?)$/;

/** Whether a cue's name stands for a group: it has no voice and no actor of its own. */
export const isGroupName = (name: string): boolean => GROUPS.test(name);
/** Whether a cue's name is a voice that tells the story. */
export const isNarratorName = (name: string): boolean => UNSEEN.test(name);

/** 'ANNA & BEN' or 'ANNA AND BEN' as its parts, a single name as itself. */
export function cueSpeakers(cue: string): string[] {
  const parts = cue.split(/\s*(?:&|\/|\+|,|\bAND\b|\bUND\b|\bET\b|\bY\b)\s*/).filter(Boolean);
  return parts.length > 1 ? parts : [cue];
}

/** A sentence's end: not after a title or an initial. */
const ABBREVIATION = /(?:^|[\s(])(?:Mr|Mrs|Ms|Dr|St|No|Prof|Capt|Sgt|Lt|vs|etc|e\.g|i\.e|\p{Lu})\.$/u;

/** The sentences of a paragraph of action. */
export function actionSentences(text: string): string[] {
  const out: string[] = [];
  const flat = text.replace(/\s*\n\s*/g, ' ').trim();
  let from = 0;
  for (const m of flat.matchAll(/(?:[.!?…]+["”'’)\]]*|\s[-–—]{1,2})\s+(?=["“'‘([¿¡]*[\p{Lu}\p{N}])/gu)) {
    const end = m.index + m[0].trimEnd().length;
    if (ABBREVIATION.test(flat.slice(from, end))) continue;
    const s = flat.slice(from, end).replace(/\s[-–—]{1,2}$/, '');
    // an open bracket goes on: 'MILA (9. Small.) runs'
    if ((s.match(/\(/g) ?? []).length > (s.match(/\)/g) ?? []).length) continue;
    if (s.trim()) out.push(s.trim());
    from = m.index + m[0].length;
  }
  const rest = flat.slice(from).trim();
  if (rest) out.push(rest);
  return out;
}

const INTRODUCED =
  /(\p{Lu}[\p{Lu}'’.-]+(?:\s+\p{Lu}[\p{Lu}'’.-]+){0,3})\s*(?:\(\s*(?:\d|[^)]*\b(?:\d0s|years?|teens?|early|mid|late|old|young|small|tall|age)\b)[^)]*\)|,\s*\d{1,2}\b)/gu;

/** 'OTTO, a keeper, sits', 'BEN, in the doorway, waves': what stands between a name and what it does. */
const APPOSITION =
  /^(\W*(?:(?:an?|the)\s+)?(?:\p{Lu}[\p{Lu}'’.-]+\s+){0,3}\p{Lu}[\p{Lu}'’.-]+),\s*(?:an?|the|his|her|their|its|in|on|at|by|with|behind|under|beside|near|wearing|dressed|still|now)\b[^,.;:]*,\s*/u;

/** What a sentence names in capitals: runs of words, with the place of the first one. */
function capitals(text: string): { words: string[]; at: number }[] {
  const out: { words: string[]; at: number }[] = [];
  const words = scriptWords(text);
  let open: { words: string[]; at: number; end: number } | null = null;
  words.forEach(({ word, at }, i) => {
    const own = word.replace(/['’]S?$/i, '');
    const big = own.length > 1 && isCapitals(own) && !/^\d/.test(own) && !/^[IVX]+$/.test(own);
    if (!big) {
      // 'MODEL of the BOAT' are two things; 'PIER 7' is one
      if (open && /^\d+$/.test(word) && text.slice(open.end, at).trim() === '') open.words.push(word);
      else open = null;
      return;
    }
    if (open && /^\s+$/.test(text.slice(open.end, at))) {
      open.words.push(own);
      open.end = at + word.length;
    } else {
      open = { words: [own], at: i, end: at + word.length };
      out.push(open);
    }
    if (own !== word) open = null;
  });
  return out;
}

/**
 * Who begins a sentence, in capitals: 'A ROBOT', 'MILA and OTTO', 'MILA, OTTO and IDA'; and the word after them.
 * `called`: by what they are, with an article.
 */
function opening(s: string): { names: string[][]; to: number; called: boolean } | null {
  const all = capitals(s);
  if (!all.length || all[0].at > 3) return null;
  const words = scriptWords(s);
  // 'the old BAKER', but not 'a bird, PIP'
  const before = s.slice(0, words[all[0].at].at);
  const called = /\b(?:an?|the|one|another|his|her|their|its|my)\b[^,]*$/i.test(before);
  const names = [all[0].words];
  let to = all[0].at + all[0].words.length;
  for (const next of all.slice(1)) {
    // with a comma, or an 'and', and nothing else between them: 'A FOX and a CROW'
    const gap = s.slice(words[to - 1].at + words[to - 1].word.length, words[next.at].at);
    if (!/^\s*(?:,|(?:,\s*)?(?:and|&))\s*(?:(?:the|an?|his|her)\s+)?$/i.test(gap)) break;
    names.push(next.words);
    to = next.at + next.words.length;
  }
  return { names, to, called };
}

/**
 * The names of a script's characters: of the cues, of those the action introduces, and of those of `cast` (the
 * film's) it speaks of.
 */
export function nameBook(elements: readonly FountainElement[], cast: readonly string[] = []): NameBook {
  const names: string[] = [];
  const known = new Set<string>();
  const add = (n: string) => {
    if (n && !known.has(n)) {
      known.add(n);
      names.push(n);
    }
  };
  const cues = new Set<string>();
  for (const e of elements)
    if (e.type === 'CHARACTER') for (const n of cueSpeakers(e.text.toUpperCase())) cues.add(n);
  const sentences: string[] = [];
  for (const e of elements) {
    if (e.type === 'CHARACTER') {
      for (const n of cueSpeakers(e.text.toUpperCase())) if (!isGroupName(n)) add(n);
      continue;
    }
    if (e.type !== 'ACTION') continue;
    const text = fountainPlain(e.text);
    for (const m of text.matchAll(INTRODUCED)) add(m[1].replace(/\s+/g, ' ').replace(/^(?:A|AN|THE) /, ''));
    for (const s of actionSentences(text)) {
      sentences.push(s);
      if (isCapitals(s)) continue;
      // 'A ROBOT looks up': what looks, laughs or takes is somebody
      const bare = s.replace(/\s*\([^()]*\)/g, '').replace(APPOSITION, '$1 ');
      const verb = actionVerbs(bare)[0];
      const who = verb && opening(bare);
      if (!who || who.to !== verb.at) continue;
      // … what only is there, or falls, may be a thing; but not when it is there together with somebody
      const company = who.names.some((n) => known.has(n.join(' ')) || cues.has(n.join(' ')));
      if (!company && ['STATE', 'SOUND', 'IMPACT'].includes(verb.kind)) continue;
      // 'An old LANTERN lies there' is no character, 'LUCY lies there' and 'A FOX lies there' are
      const thing = who.called && !who.names.some((n) => n.some(isBeing));
      if (!company && thing && !isLively(verb)) continue;
      for (const own of who.names) {
        const last = own[own.length - 1];
        if (own.some((w) => CAMERA_WORDS.test(w) || isVerbWord(w))) continue;
        if (isSoundWord(last) || isMovingThing(last) || bodyPart(last)) continue;
        add(own.join(' '));
      }
    }
  }
  for (const n of cast) if (!isGroupName(n.toUpperCase())) add(n.toUpperCase());

  // by their first word, the longest name first
  const by = new Map<string, { words: string[]; name: string; alone: boolean }[]>();
  const short = new Map<string, string | null>();
  for (const name of names) {
    const words = scriptWords(name).map((w) => w.word.toLowerCase());
    if (!words.length) continue;
    const list = by.get(words[0]) ?? [];
    list.push({ words, name, alone: words.length === 1 });
    by.set(words[0], list);
    if (words.length > 1)
      for (const w of words) if (w.length > 2 && !TITLES.has(w)) short.set(w, short.has(w) ? null : name);
  }
  for (const [w, name] of short) {
    if (!name || by.has(w)) continue;
    by.set(w, [{ words: [w], name, alone: true }]);
  }
  for (const list of by.values()) list.sort((a, b) => b.words.length - a.words.length);

  const article = /^(?:the|a|an|his|her|their|little|old|young|another|both)$/;
  const find: NameBook['find'] = (words) => {
    const out: { name: string; at: number; to: number; owns: boolean }[] = [];
    const low = words.map((w) => w.toLowerCase().replace(/’/g, "'"));
    for (let i = 0; i < words.length; i++) {
      const bare = low[i].replace(/'s?$/, '');
      const list = by.get(low[i]) ?? by.get(bare);
      if (!list) continue;
      const hit = list.find((n) =>
        n.words.every((w, k) => {
          const x = low[i + k];
          return x === w || (k === n.words.length - 1 && x?.replace(/'s?$/, '') === w);
        }),
      );
      if (!hit) continue;
      // a name has a capital, or an article: 'the guard' is GUARD, but 'will' is not WILL
      if (!/^\p{Lu}/u.test(words[i]) && !article.test(low[i - 1] ?? '')) continue;
      const to = i + hit.words.length;
      out.push({ name: hit.name, at: i, to, owns: /'s?$/.test(low[to - 1]) });
      i = to - 1;
    }
    return out;
  };

  // who is called he, who she: from sentences about one of them alone
  const votes = new Map<string, number>();
  let last: string | null = null;
  for (const s of sentences) {
    const read = scriptWords(s);
    const words = read.map((w) => w.word);
    const hits = find(words);
    const who = [...new Set(hits.map((x) => x.name))];
    // in 'NORA stares at him' he is somebody else than Nora
    const acts = hits.length && !hits[0].owns ? (actionVerbs(s).find((v) => v.at >= hits[0].to)?.at ?? 0) : 0;
    const low = words.map((w, i) => {
      const p = w.toLowerCase();
      return acts && i > acts && isObject(p, words, i, s, read) ? '' : p;
    });
    const she = low.some((w) => w === 'she' || w === 'her' || w === 'herself' || w === 'hers');
    const he = low.some((w) => w === 'he' || w === 'his' || w === 'him' || w === 'himself');
    // 'She runs to BEN and hugs him': she is who was named before, and nothing is told of Ben but that he is another
    const opens = /^s?he$/.exec(low[0] ?? '')?.[0];
    if (opens && hits.length) {
      if (last && !who.includes(last)) votes.set(last, (votes.get(last) ?? 0) + (opens === 'she' ? 1 : -1));
      last = who[0];
      continue;
    }
    const one = who.length === 1 ? who[0] : !who.length && /^(?:he|she|his|her)$/.test(low[0]) ? last : null;
    // 'BEN wipes her face', after ANNA who is called she: that tells nothing of BEN
    const own = low.some((w) => /^(?:s?he|himself|herself)$/.test(w));
    const hers = !own && last && last !== one && (votes.get(last) ?? 0) * (she ? 1 : -1) > 0;
    if (one && she !== he && !hers) votes.set(one, (votes.get(one) ?? 0) + (she ? 1 : -1));
    // 'JONAS (30) and his daughter IDA': the one named right before it
    else if (who.length > 1 && (she || he))
      for (const hit of find(words)) {
        const near = low.slice(hit.to, hit.to + 4).find((w) => /^(?:he|his|him|she|her)$/.test(w));
        if (near) votes.set(hit.name, (votes.get(hit.name) ?? 0) + (/^(?:she|her)$/.test(near) ? 1 : -1));
      }
    if (who.length) last = who[0];
  }
  const called = new Map<string, 'he' | 'she'>();
  for (const [name, n] of votes) if (n) called.set(name, n > 0 ? 'she' : 'he');
  // nobody says he or she of them: what they are introduced as, 'PIM, 9, a boy in a yellow coat', 'OLD WOMAN', or
  // what most who are named so are
  for (const name of names) {
    if (called.has(name)) continue;
    const kind =
      sexOf(name) ??
      sentences.reduce<'he' | 'she' | null>((known, s) => {
        if (known) return known;
        const words = scriptWords(s);
        const hit = find(words.map((w) => w.word)).find((x) => x.name === name && !x.owns);
        if (!hit) return null;
        const last = words[hit.to - 1];
        const after = /^\s*(?:\([^)]*\)|,\s*\d+)?\s*,\s*(?:\d+,\s*)?(?:an?|the)\s+([^,.;:]+)/i.exec(
          s.slice(last.at + last.word.length),
        );
        // 'the old woman HALDA'
        const before = /\b(?:an?|the)\s+([^,.;:]+)$/i.exec(s.slice(0, words[hit.at].at).trimEnd());
        return sexOf((after?.[1] ?? before?.[1] ?? '').split(/\s+(?:in|with|of|who|from|and)\s+/i)[0]);
      }, null) ??
      sexOfName(name);
    if (kind) called.set(name, kind);
  }
  return { names, find, called };
}

/** Kinds of action nothing without life does: of the wind, 'takes the sail' is how things are. */
const LIVING: ReadonlySet<ActKind> = new Set(['LOOK', 'HANDLE', 'POSE', 'FACE', 'SPEAK', 'TOUCH', 'WAIT']);
/** Which kind a sentence with several is shown as: the one that needs to be seen most. */
const RANK: readonly ActKind[] = [
  'TOUCH',
  'IMPACT',
  'HANDLE',
  'ENTER',
  'EXIT',
  'MOVE',
  'LOOK',
  'FACE',
  'POSE',
  'SPEAK',
  'SOUND',
  'WAIT',
  'STATE',
];
/** Somebody a sentence names: the words of the name, or the pronoun. */
interface Named {
  name: string;
  at: number;
  to: number;
  owns: boolean;
}

/** Who does it together with `by`: 'ANNA (9), GUS and TOM', 'They'; not who stands behind, or is looked at. */
function together(
  text: string,
  words: readonly { word: string; at: number }[],
  people: readonly Named[],
  by: string,
  verbAt: number,
): string[] {
  const doing = people.filter((p) => p.at < verbAt && !p.owns);
  let last = doing.find((p) => p.name === by);
  if (!last) return [];
  const out: string[] = [];
  let and = false;
  for (const p of doing.slice(doing.indexOf(last) + 1)) {
    if (p.at !== last.at) {
      const end = words[last.to - 1];
      const gap = text.slice(end.at + end.word.length, words[p.at].at).replace(/\([^()]*\)/g, '');
      if (!/^\s*(?:,|(?:,\s*)?(?:and|&))\s*(?:(?:the|an?|his|her|little|old|young)\s+)*$/i.test(gap)) break;
      and ||= /and|&/i.test(gap);
    } else and = true;
    if (p.name !== by && !out.includes(p.name)) out.push(p.name);
    last = p;
  }
  // 'Behind ANNA, GUS laughs' is no company
  return and ? out : [];
}

/** The word after those a sentence begins with, 0 when it begins with something else: 'MILA (9) and OTTO wave.' */
function afterNames(
  text: string,
  words: readonly { word: string; at: number }[],
  named: readonly Named[],
): number {
  const first = named[0];
  if (!first || first.owns) return 0;
  if (
    first.at &&
    !/^(?:(?:the|an?|his|her|their|little|old|young) )+$/i.test(text.slice(0, words[first.at].at))
  )
    return 0;
  let { to } = first;
  for (const n of named.slice(1)) {
    const end = words[to - 1];
    const gap = text.slice(end.at + end.word.length, words[n.at].at).replace(/\([^()]*\)/g, '');
    if (n.owns || !/^\s*(?:,|(?:,\s*)?(?:and|&))\s*(?:(?:the|an?|his|her)\s+)?$/i.test(gap)) break;
    to = n.to;
  }
  return to;
}

/** A place, or company, a sentence begins with, and a time. */
const PLACE_FIRST =
  /^(?:behind|beside|next to|near|by|opposite|around|past|over|above|below|under|beneath|between|among|against|with|without|like|unlike|across from|in front of|at|to|from|for)\b/i;
const TIME_FIRST = /^(?:before|after|until|since)\b/i;

/**
 * Who does something, `verbAt` its verb: named before it, and not only as where it is done ('Behind ANNA, GUS
 * laughs', 'Behind ANNA stands GUS').
 */
function doer(
  text: string,
  words: readonly { word: string; at: number }[],
  people: readonly Named[],
  verbAt: number,
): string | null {
  const opens = PLACE_FIRST.exec(text)?.[0] ?? '';
  const comma = text.indexOf(',');
  // a comma after the verb ends another clause
  const until = (opens || TIME_FIRST.test(text)) && comma < (words[verbAt]?.at ?? text.length) ? comma : -1;
  const next = opens ? opens.split(' ').length : -1;
  const there = (p: Named): boolean => p.at === next || words[p.at].at < until;
  const free = people.filter((p) => !p.owns && !there(p));
  const by = free.find((p) => p.at < verbAt);
  return (by ?? (opens ? free.find((p) => p.at === verbAt + 1) : undefined))?.name ?? null;
}

/** What the people of a scene are called together: 'The friends', 'The two brothers'. */
const GROUP_NOUN =
  /^(?:friends|children|kids|boys|girls|brothers|sisters|siblings|twins|pair|couple|family|trio|companions)$/;

/** Whether 'him' or 'her' is whom something is done to: 'hugs her', but not 'lifts her head'. */
function isObject(
  p: string,
  plain: readonly string[],
  i: number,
  text: string,
  words: readonly { word: string; at: number }[],
): boolean {
  if (p !== 'her') return p === 'him';
  const next = plain[i + 1]?.toLowerCase();
  if (!next || /[,;:.!?…–—(]/.test(text.slice(words[i].at + 3, words[i + 1].at))) return true;
  return /^(?:an?|the|and|but|as|while|to|at|in|into|on|onto|up|down|out|off|over|from|with|by|for|back|away|through|across|again|hard|gently|tightly|\w{3,}ly|until|before|after|then|something|his|its)$/.test(
    next,
  );
}

/** What eyes do when they look at something. */
const GAZE = /^(?:eyes?|gaze|head)$/i;
const LOOKS =
  /^(?:follow|wander|search|find|fall|move|travel|turn|drift|dart|meet|settle|rest|rise|go|see|watch)$/;

/** Whether a verb makes a picture of its own, and not a sound or a state that belongs to the one before. */
const acts = (v: { kind: ActKind }): boolean => v.kind !== 'SOUND' && v.kind !== 'STATE';
const SUPER = /^(?:SUPER|TITLE|CAPTION|CHYRON|TITLE CARD|TEXT ON SCREEN|ON SCREEN)\s*:\s*(.+)$/i;

/** What a thing does without going anywhere. */
const SHOWS_UP = /^(?:appear|emerge|disappear|vanish)$/;
const COMES_OUT = /\bout (?:of|from)\b/i;
const COMES_BY = /\bout(?:side)?\b/i;
/** Out of the picture into something farther on. */
const OUT_TO = /\bout (?:to|into|onto|through|over|across|towards?)\b/i;
const lastOf = (text: string): string => scriptWords(text).pop()?.word ?? '';

/** Reads the action of a scene paragraph by paragraph. */
export class BeatReader {
  /** Who was named last, and last as he, as she. */
  private last: string | null = null;
  private lastOf = new Map<'he' | 'she', string>();
  private paragraph = 0;
  /** The thing named last: what 'it' is. */
  private thing = '';
  /** Who has been seen in the scene. */
  readonly seen: string[] = [];
  /** The same, whoever was spoken of last at the end. */
  private recent: string[] = [];

  /** `outside`: the scene plays in the open. */
  constructor(
    private readonly book: NameBook,
    private readonly outside = false,
  ) {}

  /** Somebody speaks: 'he' may be him next. */
  meet(name: string): void {
    if (!this.book.names.includes(name)) return;
    if (!this.seen.includes(name)) this.seen.push(name);
    this.recent = [...this.recent.filter((n) => n !== name), name];
    this.last = name;
    const g = this.book.called.get(name);
    if (g) this.lastOf.set(g, name);
  }

  read(paragraph: string): ScriptBeat[] {
    const out: ScriptBeat[] = [];
    const text = fountainPlain(paragraph);
    const at = this.paragraph++;
    for (const line of text.split('\n').some((l) => SUPER.test(l.trim())) ? text.split('\n') : [text]) {
      const s = SUPER.exec(line.trim());
      if (s) {
        const said = s[1].replace(/^["“'‘]|["”'’.]*$/g, '').trim();
        const on = out[out.length - 1];
        if (on && !on.super) on.super = said;
        else out.push({ ...this.beat('', at), text: line.trim(), seconds: 0, super: said });
        continue;
      }
      for (const sentence of actionSentences(line)) {
        const words = scriptWords(sentence);
        const before = out[out.length - 1];
        // 'Once. Twice.' goes on with what was said before
        if (before && words.length <= 2 && !cameraHint(sentence) && !actionVerbs(sentence).some(acts)) {
          before.text += ` ${sentence}`;
          before.seconds += 0.6;
          const mood = moodDeed(sentence);
          if (mood) before.deeds.push(mood);
          const { things, sounds } = this.named(sentence, []);
          before.things.push(...things);
          before.sounds.push(...sounds);
          this.thing = shownThing(sentence) || this.thing;
          continue;
        }
        if (words.length) out.push(this.beat(sentence, at));
      }
    }
    return out;
  }

  private beat(text: string, paragraph: number): ScriptBeat {
    const words = scriptWords(text);
    const plain = words.map((w) => w.word);
    const verbs = actionVerbs(text);
    const named = this.book.find(plain);
    // 'Mira waters the plants': what stands right after who does it is the verb, known or not
    const front = /^(?:he|she|they|it)$/i.test(plain[0] ?? '') ? 1 : afterNames(text, words, named);
    if (front && !verbs.some((v) => v.at <= front)) {
      const several = /^they$/i.test(plain[0]) || (named.length > 0 && front > named[0].to);
      const verb = unknownVerb(text, front, several);
      if (verb && !verbs.some((v) => v.at <= verb.at)) verbs.unshift(verb);
    }
    const verbAt = verbs[0]?.at ?? words.length;
    const people: Named[] = named.map((n) => ({ ...n }));
    plain.forEach((w, i) => {
      const p = w.toLowerCase();
      const g = p === 'he' || p === 'him' || p === 'his' ? 'he' : p === 'she' || p === 'her' ? 'she' : null;
      if (g) {
        // 'Ben hugs him' is somebody else than Ben
        const not =
          i > verbAt && isObject(p, plain, i, text, words) ? doer(text, words, people, verbAt) : null;
        // of those already named, the one who is called so; else whoever was named last
        const earlier = people
          .filter((x) => x.at < i && x.name !== not && this.book.called.get(x.name) === g)
          .pop()?.name;
        const lately = not
          ? [...this.recent].reverse().find((n) => n !== not && this.book.called.get(n) === g)
          : this.lastOf.get(g);
        // 'runs to BEN and hugs him', when nothing else tells what Ben is called
        const beside = not
          ? people.filter((x) => x.at < i && x.name !== not && !this.book.called.get(x.name)).pop()?.name
          : undefined;
        const one = this.last === not || this.book.called.get(this.last ?? '') ? null : this.last;
        const name = earlier ?? beside ?? lately ?? one;
        if (name && !named.some((n) => i >= n.at && i < n.to))
          people.push({
            name,
            at: i,
            to: i + 1,
            owns: p === 'his' || (p === 'her' && (i < verbAt || !!bodyPart(plain[i + 1] ?? ''))),
          });
      } else if (
        this.seen.length &&
        (/^(?:they|them|everyone|everybody|all)$/.test(p) ||
          // 'Both kneel', but not 'with both hands'
          (p === 'both' && !/s$/i.test(plain[i + 1] ?? '')) ||
          (this.seen.length > 1 &&
            GROUP_NOUN.test(p) &&
            /^(?:the|both|two|three|four|five)$/i.test(plain[i - 1] ?? '')))
      ) {
        const pair = p === 'both' || /^(?:two|both)$/i.test(plain[i - 1] ?? '') || this.seen.length <= 2;
        // those two who were spoken of last
        const lately = this.recent.slice(-2);
        const between = /^between$/i.test(plain[i - 1] ?? '');
        const two = pair || between ? this.seen.filter((n) => lately.includes(n)) : this.seen;
        for (const name of p === 'all' && !/^(?:look|watch|turn|run|laugh|stand|sit)/.test(plain[i + 1] ?? '')
          ? []
          : two)
          people.push({ name, at: i, to: i + 1, owns: false });
      }
    });
    people.sort((a, b) => a.at - b.at);
    // who does it stands before the verb and owns nothing: 'Otto's boat' is not Otto acting
    let by = doer(text, words, people, verbAt);
    // 'Far away, a ship crosses': the ship does it
    let subject = text
      .slice(0, words[verbAt]?.at ?? 0)
      .replace(
        /^(?!(?:an?|the)\b)[^,]*,\s*(?=(?:an?|the|his|her|their|its|one|two|three|some|many|more|dozens|hundreds|thousands)\b)/i,
        '',
      )
      .replace(/^(?:then|now|and|suddenly|slowly|again|finally|at last)\s+(?=\S)/i, '')
      .trim();
    // … but what his eyes or his hands do, he does: 'Her eyes widen and she runs'
    const limb = this.limb(plain, people);
    const part =
      limb && (!by || (by === limb.name && verbAt > limb.at + 1)) ? bodyPart(plain[limb.at]) : null;
    if (part) by = limb!.name;
    if (!by && verbAt === 0) by = this.last;
    const others = [...new Set(people.map((p) => p.name))].filter((n) => n !== by);
    const company = by ? together(text, words, people, by, verbAt) : [];
    if (/^(?:nothing|everything|only|there|here|suddenly|then|now|outside|inside)$/i.test(subject))
      subject = '';
    // what 'it' and 'its' stand for here
    const about = this.thing && /\bits?\b/i.test(text) ? this.thing : '';
    if (/^its?\b/i.test(subject) && about) subject = about;

    // 'past her face', 'on Otto's hand'
    const at = by ? undefined : people.find((p) => p.owns && p.at > verbAt && bodyPart(plain[p.to] ?? ''));
    const near = at ? { name: at.name, part: bodyPart(plain[at.to])! } : null;

    const { things, sounds } = this.named(text, named);
    let kinds = verbs.map((v) => v.kind);
    if (!by)
      kinds = kinds.map((k, i) =>
        LIVING.has(k) || SHOWS_UP.test(verbs[i].base) || standsStill(subject)
          ? 'STATE'
          : k === 'ENTER' || k === 'EXIT'
            ? 'MOVE'
            : k,
      );
    // what somebody breaks or slams is work of the hands
    else kinds = kinds.map((k, i) => (k === 'IMPACT' && verbObject(text, verbs[i]) ? 'HANDLE' : k));
    // … and what the hands do to somebody is seen with both of them
    if (by)
      kinds = kinds.map((k, i) =>
        (k === 'HANDLE' || k === 'FACE') &&
        people.some(
          (p) => p.at === verbs[i].at + 1 && p.name !== by && (!p.owns || !!bodyPart(plain[p.to] ?? '')),
        )
          ? 'TOUCH'
          : k,
      );
    // what each verb has him do, for the acting
    let doing = verbs.map((v, i) => ({ ...v, kind: kinds[i] }));
    if (part && by) {
      const own = people.find((p) => p.at > limb!.at && !p.owns && p.name === by)?.at ?? words.length;
      const does = verbs[0]?.at === limb!.at + 1 ? verbs[0].base : (plain[limb!.at + 1] ?? '').toLowerCase();
      const looks = GAZE.test(plain[limb!.at]) && LOOKS.test(does);
      const kind = looks ? 'LOOK' : part;
      doing = [
        { base: does, at: limb!.at + 1, kind },
        ...doing.filter((v) => v.at > own && v.kind !== 'STATE'),
      ];
      kinds = doing.map((v) => v.kind);
    }
    // 'She steps out of the door', first seen in the yard: she comes
    if (by && this.outside && kinds[0] === 'EXIT' && !this.seen.includes(by) && COMES_OUT.test(text))
      kinds[0] = doing[0].kind = 'ENTER';
    // 'Nora comes out': wherever the scene plays, that is towards us
    else if (by && kinds[0] === 'EXIT' && !this.seen.includes(by) && COMES_BY.test(text)) {
      const comes = doing[0].base === 'come' || (this.outside && !OUT_TO.test(text));
      if (comes) kinds[0] = doing[0].kind = 'ENTER';
    }
    if (!kinds.length)
      kinds = [sounds.length ? 'SOUND' : /\b(?:beat|pause|silence)\b/i.test(text) ? 'WAIT' : 'STATE'];
    const kind = RANK.find((k) => kinds.includes(k)) ?? 'STATE';
    const main = verbs[Math.min(verbs.length - 1, kinds.indexOf(kind))];
    const object = main ? verbObject(text, main) : '';
    let seconds = actionSeconds(text, kinds[0]);
    // what follows in the same sentence overlaps with what began it
    for (const k of kinds.slice(1, 3)) if (k !== 'STATE') seconds += 0.6 * actionSeconds('', k);
    if (!by) {
      // 'Far behind them, between the trunks, a third light.'
      if (!verbs.length && this.seen.length) subject = shownThing(text);
      // 'On the table lies a MAP'
      else if (beginsWithPlace(subject) && object) subject = object;
    }
    // who or what does it is not said: 'Something scratches at the door'
    const does = subject;
    subject = (by ? null : shownOfWhoever(text, subject)) ?? subject;
    // what it tells of is 'it' in the next sentence: what is taken or seen, or what does something by itself
    const own = by || isSurrounding(lastOf(subject)) ? '' : subject;
    this.thing = own || object || things[0] || (verbs.length ? '' : shownThing(text)) || this.thing;

    for (const p of people) this.meet(p.name);
    if (by) this.meet(by);
    return {
      text,
      kind,
      kinds: kinds.slice(0, 4),
      deeds: by
        ? doing.map((v, i) => readDeed(text, words, v, doing[i + 1]?.at ?? words.length, people, by))
        : [],
      seconds,
      by,
      with: company,
      others,
      subject: by ? '' : subject,
      object,
      about,
      happens: by
        ? ''
        : kind === 'MOVE' || kind === 'IMPACT'
          ? does || things[0] || ''
          : whatHappens(text, verbs, subject),
      near,
      things,
      sounds,
      camera: cameraHint(text),
      super: '',
      paragraph,
    };
  }

  /** The part of somebody's body a sentence is about: 'Her small hands hold the cup', 'Ben's fingers drum'. */
  private limb(plain: readonly string[], people: readonly Named[]): { name: string; at: number } | null {
    const owner = people.find((p) => p.owns);
    if (!owner || owner.at > 1) return null;
    for (let i = owner.to; i < Math.min(plain.length - 1, owner.to + 3); i++)
      if (bodyPart(plain[i])) return { name: owner.name, at: i };
    return null;
  }

  /** What a sentence names in capitals, without its characters and the words for the camera. */
  private named(
    text: string,
    people: readonly { at: number; to: number }[],
  ): { things: string[]; sounds: string[] } {
    const things: string[] = [];
    const sounds: string[] = [];
    if (scriptWords(text).length > 2 && isCapitals(text)) return { things, sounds };
    for (const c of capitals(text)) {
      const own = c.words.filter((w) => !CAMERA_WORDS.test(w));
      if (!own.length || people.some((n) => c.at < n.to && c.at + c.words.length > n.at)) continue;
      if (isSoundWord(own[own.length - 1])) sounds.push(own.join(' '));
      else if (own.length > 1 || !isVerbWord(own[0])) things.push(own.join(' '));
    }
    return { things, sounds };
  }
}
