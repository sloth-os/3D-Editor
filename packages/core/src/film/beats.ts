import type { FountainElement } from './fountain';
import { fountainPlain, isCapitals } from './fountain';
import {
  actionSeconds,
  actionVerbs,
  bodyPart,
  cameraHint,
  CAMERA_WORDS,
  isMovingThing,
  isSoundWord,
  isVerbWord,
  scriptWords,
  verbObject,
  type ActKind,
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
  /** Seconds it takes on screen. */
  seconds: number;
  /** Who does it: a character's name, null when it is no character (a gull, the wind, a place). */
  by: string | null;
  /** The other characters it names. */
  others: string[];
  /** What does it when no character does, as the script has it ('The boat'). */
  subject: string;
  /** What is looked at, taken, touched ('the paper boat'), '' without. */
  object: string;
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

/** The names of a script's characters: of the cues, and of those the action introduces. */
export function nameBook(elements: readonly FountainElement[]): NameBook {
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
      const verb = actionVerbs(s)[0];
      const first = capitals(s)[0];
      if (!verb || !first || first.at > 3) continue;
      const own = first.words.filter((w) => !CAMERA_WORDS.test(w));
      const name = own.join(' ');
      if (!name || own.length !== first.words.length || first.at + own.length !== verb.at) continue;
      if (isSoundWord(own[own.length - 1]) || isMovingThing(own[own.length - 1]) || own.some(isVerbWord))
        continue;
      if (['LOOK', 'FACE', 'SPEAK', 'HANDLE', 'POSE', 'MOVE', 'ENTER', 'EXIT', 'TOUCH'].includes(verb.kind))
        add(name);
    }
  }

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
    const words = scriptWords(s).map((w) => w.word);
    const who = [...new Set(find(words).map((x) => x.name))];
    const low = words.map((w) => w.toLowerCase());
    const she = low.some((w) => w === 'she' || w === 'her' || w === 'herself' || w === 'hers');
    const he = low.some((w) => w === 'he' || w === 'his' || w === 'him' || w === 'himself');
    const one = who.length === 1 ? who[0] : !who.length && /^(?:he|she|his|her)$/.test(low[0]) ? last : null;
    if (one && she !== he) votes.set(one, (votes.get(one) ?? 0) + (she ? 1 : -1));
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
/** Whether a verb makes a picture of its own, and not a sound or a state that belongs to the one before. */
const acts = (v: { kind: ActKind }): boolean => v.kind !== 'SOUND' && v.kind !== 'STATE';
const SUPER = /^(?:SUPER|TITLE|CAPTION|CHYRON|TITLE CARD|TEXT ON SCREEN|ON SCREEN)\s*:\s*(.+)$/i;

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

  constructor(private readonly book: NameBook) {}

  /** Somebody speaks: 'he' may be him next. */
  meet(name: string): void {
    if (!this.book.names.includes(name)) return;
    if (!this.seen.includes(name)) this.seen.push(name);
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
        if (on) on.super = said;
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
          const { things, sounds } = this.named(sentence, []);
          before.things.push(...things);
          before.sounds.push(...sounds);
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
    const verbAt = verbs[0]?.at ?? words.length;
    const named = this.book.find(plain);
    const people: { name: string; at: number; owns: boolean }[] = named.map((n) => ({ ...n }));
    plain.forEach((w, i) => {
      const p = w.toLowerCase();
      const g = p === 'he' || p === 'him' || p === 'his' ? 'he' : p === 'she' || p === 'her' ? 'she' : null;
      if (g) {
        // of those already named, the one who is called so; else whoever was named last
        const earlier = people.filter((x) => x.at < i && this.book.called.get(x.name) === g).pop()?.name;
        const name =
          earlier ?? this.lastOf.get(g) ?? (this.book.called.get(this.last ?? '') ? null : this.last);
        if (name && !named.some((n) => i >= n.at && i < n.to))
          people.push({ name, at: i, owns: p === 'his' || (p === 'her' && i < verbAt) });
      } else if (/^(?:they|them|both|everyone|everybody|all)$/.test(p) && this.seen.length) {
        const two = p === 'both' || this.seen.length <= 2 ? this.seen.slice(-2) : this.seen;
        for (const name of p === 'all' && !/^(?:look|watch|turn|run|laugh|stand|sit)/.test(plain[i + 1] ?? '')
          ? []
          : two)
          people.push({ name, at: i, owns: false });
      }
    });
    people.sort((a, b) => a.at - b.at);
    // who does it stands before the verb and owns nothing: 'Otto's boat' is not Otto acting
    let by = people.find((p) => p.at < verbAt && !p.owns)?.name ?? null;
    let subject = text.slice(0, words[verbAt]?.at ?? 0).trim();
    // … but what his eyes or his hand do, he does
    const noun = plain[verbAt - 1] ?? '';
    const part = !by && verbs.length ? bodyPart(noun) : null;
    if (part) by = people.filter((p) => p.at < verbAt && p.owns).pop()?.name ?? null;
    if (!by && verbAt === 0) by = this.last;
    const others = [...new Set(people.map((p) => p.name))].filter((n) => n !== by);
    if (/^(?:nothing|everything|only|there|here|suddenly|then|now|outside|inside)$/i.test(subject))
      subject = '';
    if (/^its?\b/i.test(subject) && this.thing) subject = this.thing;

    const { things, sounds } = this.named(text, named);
    let kinds = verbs.map((v) => v.kind);
    if (!by) kinds = kinds.map((k) => (LIVING.has(k) ? 'STATE' : k));
    // what somebody breaks or slams is work of the hands
    else kinds = kinds.map((k, i) => (k === 'IMPACT' && verbObject(text, verbs[i]) ? 'HANDLE' : k));
    if (part && by) kinds = [part, ...kinds.filter((k) => k !== 'STATE' && k !== 'IMPACT')];
    if (!kinds.length)
      kinds = [sounds.length ? 'SOUND' : /\b(?:beat|pause|silence)\b/i.test(text) ? 'WAIT' : 'STATE'];
    const kind = RANK.find((k) => kinds.includes(k)) ?? 'STATE';
    const main = verbs[Math.min(verbs.length - 1, kinds.indexOf(kind))];
    const object = main ? verbObject(text, main) : '';
    let seconds = actionSeconds(text, kinds[0]);
    // what follows in the same sentence overlaps with what began it
    for (const k of kinds.slice(1, 3)) if (k !== 'STATE') seconds += 0.6 * actionSeconds('', k);
    // 'Far behind them, between the trunks, a third light.': the last thing it tells of
    const told = verbs.length ? '' : (/\b(?:an?|the) [^,.:;!?]{2,40}(?=[.!?]*$)/i.exec(text)?.[0] ?? '');
    this.thing = object || things[0] || (by ? '' : subject) || told || this.thing;

    for (const p of people) this.meet(p.name);
    if (by) this.meet(by);
    return {
      text,
      kind,
      kinds: kinds.slice(0, 4),
      seconds,
      by,
      others,
      subject: by ? '' : subject,
      object,
      things,
      sounds,
      camera: cameraHint(text),
      super: '',
      paragraph,
    };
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
