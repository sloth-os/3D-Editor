import type { Vec3 } from '../math/types';
import type { ScriptBeat } from './beats';
import type { ScriptDeed } from './deeds';
import { deedShares, DOOR, getsUp, goesSomewhere, presenceOf, type PresenceScene, wakes } from './going';
import type { ScriptScene } from './scenes';
import { headNoun, scriptWords, type ActKind } from './script-words';

/*
 * What the script says about where somebody is when a scene begins: at which mark of its set ("Anna sets the
 * lantern on the bench"), sitting or kneeling, and with whom they talk. Marks are told apart by their names
 * and by the words that describe them.
 */

/** A place of a set where somebody can be. */
export interface StageMark {
  name: string;
  /** Feet on it; of a seat, the middle of its top. */
  at: Vec3;
  /** Which way somebody there faces (radians about Z; 0: towards −Y). */
  yaw: number;
  /** Free room round it (m); 0: a seat. */
  radius: number;
  /** Where it is, in words. */
  note: string;
  /** The object it belongs to: it is where that goes. */
  on?: string;
}

export const isSeat = (m: StageMark): boolean => m.radius === 0;

/** Words of names and notes that tell no place. */
const PLAIN = new Set(
  (
    'the a an of its is it and or with where what one two this that his her their some somebody room free floor front side ' +
    'middle center centre high way back audience foot open out comes come looking look looks facing lying sitting half up ' +
    'close far seat sides all m mark place spot there here down old new small big little'
  ).split(' '),
);

/** Things called by several names, as the marks of sets call them. */
const CALLED: Readonly<Record<string, string>> = {
  couch: 'sofa',
  settee: 'sofa',
  fireplace: 'fire',
  hearth: 'fire',
  chimney: 'fire',
  stove: 'worktop',
  cooker: 'worktop',
  sink: 'worktop',
  till: 'counter',
  workbench: 'bench',
  blackboard: 'board',
  chalkboard: 'board',
  footbridge: 'bridge',
  doorway: 'door',
  doorstep: 'door',
  threshold: 'door',
  entrance: 'door',
  hilltop: 'hill',
  brook: 'stream',
  creek: 'stream',
};

/** What things of a set are kinds of, where the script may use the wider word. */
const KINDS: Readonly<Record<string, readonly string[]>> = {
  pine: ['tree'],
  fir: ['tree'],
  spruce: ['tree'],
  oak: ['tree'],
  birch: ['tree'],
  boulder: ['rock', 'stone'],
  rock: ['stone', 'boulder'],
  stone: ['rock', 'boulder'],
  cabin: ['hut', 'house'],
  farmhouse: ['house', 'farm'],
  barn: ['shed'],
  crate: ['box'],
  trunk: ['chest'],
  cooker: ['stove', 'oven'],
  refrigerator: ['fridge'],
  wardrobe: ['closet', 'cupboard'],
  sideboard: ['cupboard'],
  dresser: ['cupboard'],
  cupboard: ['cabinet'],
  lamp: ['lantern', 'lamppost'],
  sofa: ['couch', 'settee'],
  earth: ['planet'],
  phone: ['telephone'],
  telephone: ['phone'],
};

/** Where somebody is to a thing of the set, in the words of the script. */
export type ThingWay = 'behind' | 'before' | 'by' | 'on' | 'under';

export interface ScriptedThing {
  way: ThingWay;
  /** The noun of the script. */
  word: string;
}

/** What a name says after what something is: the rest of 'House with Bakery', 'Firefly on the Rock'. */
const MORE_OF_IT =
  / (?:with|of|behind|around|for|on|in|at|by|under|near|beside|before|from|over|above|below|next to|in front of) /i;

/**
 * How well a piece of a set, by its label, is what the script calls by a noun: 2 when that is what it is
 * ('lamp': 'Street Lamp 3'), 1 when it only has to do with it ('bakery': 'House with Bakery'), 0 not at all.
 */
export function isCalled(label: string, word: string): 0 | 1 | 2 {
  const names = (text: string): string[] =>
    text
      .toLowerCase()
      .split(/[^\p{L}]+/u)
      .filter((w) => w.length > 1);
  const asked = [word, singular(word), plainWord(word)];
  const same = (name: string): boolean => {
    const one = plainWord(name);
    return [name, one, singular(name), ...(KINDS[one] ?? [])].some((w) => asked.includes(w));
  };
  const [head, ...rest] = label.split(MORE_OF_IT).map(names);
  if (head.length && same(head[head.length - 1])) return 2;
  return [...head.slice(0, -1), ...rest.flat()].some(same) ? 1 : 0;
}

/** Words of a phrase that tell no thing from another. */
const TELLS_NOTHING = /^(?:.{1,2}|the|his|her|its|their|our|your|this|that|and|with|from)$/;

/**
 * How many words besides its noun a label shares with what the script says: of two lamps 'a hand lamp' is the
 * one called 'Hand Lamp'.
 */
export function describedAs(label: string, what: string): number {
  const words = (text: string): string[] =>
    text
      .toLowerCase()
      .split(/[^\p{L}]+/u)
      .filter((w) => !TELLS_NOTHING.test(w));
  const has = new Set(words(label).map(plainWord));
  const noun = plainWord(headNoun(what));
  return new Set(
    words(what)
      .map(plainWord)
      .filter((w) => w !== noun && has.has(w)),
  ).size;
}

/**
 * How well a label is what the script says, to choose among things of one kind: the more of its words the better, and
 * what has the very noun before what is only of that kind: 'the lantern' is the 'Paper Lantern', not the 'Hanging Lamp'.
 */
export function fitsWords(label: string, what: string): number {
  const noun = singular(headNoun(what));
  const own = label
    .toLowerCase()
    .split(/[^\p{L}]+/u)
    .some((w) => singular(w) === noun);
  return describedAs(label, what) + (own ? 0.5 : 0);
}

/** How well a mark, by its name, is what the script calls by a noun: 'seat_chair_2' is a chair. */
export const markCalled = (m: Pick<StageMark, 'name'>, word: string): 0 | 1 | 2 =>
  isCalled(m.name.replace(/_\d+$|_/g, ' ').trim(), word);

/** Where one is under the open sky, by the name or the note of a mark. */
const OPEN_AIR = /\b(?:outside|outdoors?|balcony|terrace|veranda|porch)\b/i;

/**
 * The mark a scene plays at that says nothing else: the one its heading names, else the one with the most room; a scene
 * that plays inside (INT.) does so at one that is, if there is any.
 */
export function mainMark(
  scene: Pick<ScriptScene, 'place' | 'area'> & Partial<Pick<ScriptScene, 'int_ext'>>,
  marks: readonly StageMark[],
): StageMark | null {
  const standing = marks.filter((m) => !isSeat(m));
  const named = headingMark(scene, standing);
  if (named) return named;
  const inside = standing.filter((m) => !OPEN_AIR.test(`${m.name.replace(/_/g, ' ')} ${m.note}`));
  const there = scene.int_ext === 'INT' && inside.length ? inside : standing;
  return there.reduce<StageMark | null>((a, m) => (!a || m.radius > a.radius ? m : a), null);
}

/** How a place is said to lie to a thing. */
const HOW: Readonly<Record<string, string>> = {
  behind: 'behind',
  before: 'before',
  beside: 'by',
  by: 'by',
  near: 'by',
  next: 'by',
  along: 'on',
  on: 'on',
  onto: 'on',
  upon: 'on',
  atop: 'on',
  at: 'at',
  against: 'at',
  between: 'at',
  around: 'at',
  under: 'under',
  below: 'under',
  beneath: 'under',
  in: 'in',
  inside: 'in',
  within: 'in',
  into: 'to',
  to: 'to',
  toward: 'to',
  towards: 'to',
  for: 'to',
  from: 'from',
  over: 'over',
  across: 'over',
  through: 'through',
};

interface PlaceWord {
  word: string;
  /** The same as the text has it. */
  said: string;
  /** How somebody lies to it (HOW), '' when nothing says. */
  how: string;
}

/** One of several: 'bushes', 'crates', 'berries'. */
function singular(w: string): string {
  const x = w.toLowerCase().replace(/['’]s?$/, '');
  if (x.length < 4 || !x.endsWith('s') || x.endsWith('ss')) return x;
  if (/(?:shel|lea|loa)ves$/.test(x)) return `${x.slice(0, -3)}f`;
  if (/(?:ch|sh|x|ss)es$/.test(x)) return x.slice(0, -2);
  return x.length > 5 && x.endsWith('ies') ? `${x.slice(0, -3)}y` : x.slice(0, -1);
}

const plainWord = (w: string): string => {
  const one = singular(w);
  return CALLED[one] ?? one;
};

/** The middle of a place: the only word that tells no thing and yet a mark, one that has no other name. */
const MIDDLE = /^(?:middle|cent(?:er|re))$/;

/** The things a text names, each with how one lies to it; `look`: what is only looked at is left out. */
function placeWords(text: string, look = false): PlaceWord[] {
  const out: PlaceWord[] = [];
  let how = '';
  const words = scriptWords(text).map((w) => w.word.toLowerCase());
  words.forEach((w, i) => {
    const h = w === 'front' && words[i - 1] === 'in' ? 'before' : w === 'out' ? 'from' : HOW[w];
    // 'out of the window', 'next to the fire'
    if (h && !(w === 'to' && words[i - 1] === 'next')) how = h;
    else if (MIDDLE.test(w) && how === 'in') out.push({ word: 'middle', said: w, how });
    else if (w === 'and' || w === 'then') how = '';
    else if (!h && !PLAIN.has(w) && !PLAIN.has(plainWord(w))) {
      if (how === 'to' || (look && !['from', 'through', 'on', 'in', 'by', 'behind', 'under'].includes(how)))
        return;
      out.push({ word: plainWord(w), said: w, how });
    }
  });
  return out;
}

/** The words of a mark's name that tell a place. */
const nameWords = (m: Pick<StageMark, 'name'>): string[] =>
  m.name.split(/[^\p{L}]+/u).filter((w) => w && !PLAIN.has(w.toLowerCase()));

/** The words of a mark with what each weighs: its name's, then what the note names first. */
function markWords(m: StageMark): Map<string, { weight: number; how: string }> {
  const out = new Map<string, { weight: number; how: string }>();
  const noted = placeWords(m.note.split(/[;(]/)[0]).filter((w) => w.word !== 'middle');
  noted.forEach(({ word, how }, i) => {
    if (!out.has(word)) out.set(word, { weight: i ? 1 : 1.5, how });
  });
  if (MIDDLE.test(m.name.toLowerCase())) out.set('middle', { weight: 2, how: 'in' });
  const name = nameWords(m);
  // 'at the door' is only half of the mark 'church_door'
  for (const w of name) {
    const word = plainWord(w);
    out.set(word, { weight: 3 / Math.sqrt(name.length), how: out.get(word)?.how ?? '' });
  }
  return out;
}

/** How well a mark fits the things a text names; 0: not at all. */
function fit(m: StageMark, words: readonly PlaceWord[]): number {
  let score = 0;
  for (const [word, at] of markWords(m)) {
    const hit = words.find((w) => w.word === word);
    if (!hit) continue;
    score += at.weight;
    if (hit.how && at.how === hit.how) score += 0.5;
    else if (at.how && [hit.how, at.how].sort().join() === 'before,behind') score -= 1.4;
  }
  return score;
}

/** Sitting, by its verb or by what one is on: 'waits on a bench'. */
const SITTING =
  /\b(?:sit|sits|sitting|seated|sat|perch|perches|perched|slumps?|slumped)\b|\b(?:waits?|waiting|reads?|reading|rests?|resting|dozes?|dozing|writes?|writing|knits?|knitting|eats?|eating)\b[^.;]{0,25}? on (?:an?|the|his|her|their) (?:\w+ )?(?:bench|chair|armchair|stool|sofa|couch|log|stump|swing|throne|seat)\b/i;
const LYING = /\b(?:lie|lies|lying|sleep|sleeps|sleeping|asleep|naps?|napping)\b/i;
/** Sat or lain on, not in: no seat is meant. */
const ON_THE_FLOOR =
  /\b(?:on|onto|in) (?:(?:the|a|his|her|their) )?(?:\w+ )?(?:floor|ground|grass|rug|carpet|sand|snow|moss|lawn|leaves|mat)\b|\bcross-legged\b/i;
const POSES: readonly [RegExp, string][] = [
  [LYING, 'lie'],
  [SITTING, 'sit'],
  [/\b(?:kneel|kneels|kneeling)\b/i, 'kneel'],
  [/\b(?:crouch|crouches|crouching|crouched|squats?|squatting)\b/i, 'crouch'],
];

/**
 * The mark a text puts somebody at. `sits`: they sit or lie; `look`: what they look at is elsewhere; `far`: how
 * much a mark is out of the way.
 */
function markIn(
  text: string,
  marks: readonly StageMark[],
  o: { look: boolean; sits: boolean; far?: (m: StageMark) => number },
): { mark: StageMark; score: number } | null {
  const words = placeWords(text, o.look);
  if (!words.length) return null;
  let best: { mark: StageMark; score: number } | null = null;
  for (const mark of marks) {
    let score = fit(mark, words) - (o.far?.(mark) ?? 0);
    if (score < 1) continue;
    if (isSeat(mark)) {
      // 'beside the bed' is not in it; without a word of sitting one is in the armchair, not dusting it
      const of = markWords(mark);
      const on = words.filter((x) => of.has(x.word) && !/^(?:by|behind|before|under|over|from)$/.test(x.how));
      if (!on.length) continue;
      if (o.sits) score += 2;
      else if (!on.some((x) => of.get(x.word)!.weight > 1.5 && /^(?:in|on)$/.test(x.how))) continue;
    }
    if (!best || score > best.score + 1e-9) best = { mark, score };
  }
  return best;
}

const EVERYBODY = /^\s*(?:they|both|all|the (?:two|three|four|others|group|friends))\b/i;

/** Whether a beat says what `who` does: alone, or with others ('Mila and Otto sit on the bench'). */
const doesIt = (b: ScriptBeat, who: string): boolean =>
  b.by === who || b.with.includes(who) || EVERYBODY.test(b.text);

/** Who steers a boat is at its wheel, whatever the script calls the boat. */
const STEERS =
  /\b(?:steers?|steering|steered|(?:at|turns?|takes?|spins?|grips?|holds?) the (?:steering )?(?:helm|wheel|tiller))\b/i;
const HELM = /\b(?:helm|tiller|steering wheel)\b/i;

const LEAVES: ReadonlySet<ActKind> = new Set(['MOVE', 'ENTER', 'EXIT']);

/** The wheel somebody is at from the start, who steers before they go anywhere. */
function helmOf(scene: PresenceScene, who: string, marks: readonly StageMark[]): StageMark | null {
  const wheel = marks.find((m) => !isSeat(m) && HELM.test(m.name.replace(/_/g, ' ')));
  if (!wheel) return null;
  for (const b of scene.beats) {
    if (!doesIt(b, who)) continue;
    if (STEERS.test(b.text)) return wheel;
    if (b.kinds.some((k) => LEAVES.has(k))) return null;
  }
  return null;
}

/** What lets somebody be on a thing instead of at it: 'puts a coin on the counter' is at the counter. */
const ON_TOP =
  /\b(?:sit|lie|stand|perch|climb|jump|kneel|crouch|lean|danc|balanc|sleep|slump|sat|asleep)\w*\b/i;

const WAYS: Readonly<Record<string, ThingWay>> = {
  behind: 'behind',
  before: 'before',
  by: 'by',
  at: 'by',
  over: 'by',
  under: 'under',
};

/** The first thing of a text that somebody is at, and that there is. */
function thingIn(
  text: string,
  look: boolean,
  there: (word: string, on: boolean) => boolean,
): ScriptedThing | null {
  for (const { said, how } of placeWords(text, look)) {
    const way = how === 'on' ? (ON_TOP.test(text) ? 'on' : 'by') : WAYS[how];
    if (way && there(said, way === 'on')) return { way, word: said };
  }
  return null;
}

/** A way somebody goes: by which words, and the seconds the script has for it. */
export interface ScriptedWay {
  deed: ScriptDeed;
  seconds: number;
}

/** How somebody is when a scene begins, as its action tells. */
export interface ScriptedStart {
  mark: StageMark | null;
  /** The thing of the set they are at, where no mark is meant. */
  thing: ScriptedThing | null;
  /** They come in: before that they are not there. */
  enters: boolean;
  /** Where the first thing they do leads, when it leads somewhere: they begin some way off it. */
  goes: ScriptedWay | null;
  /** How well the mark fits. */
  score: number;
  /** The pose, null when nothing says. */
  pose: string | null;
  /** The first they do is get up, or wake: they begin on a seat or in a bed, near what they do next. */
  up: { from: 'sit' | 'lie'; text: string } | null;
  /** They have to do with something at the mark, and with nobody. */
  busy: boolean;
  /** The sentence that says so. */
  text: string;
}

/** A mark that fits this well is meant by its own words: 'before the counter', not only near what is named. */
const MEANT = 2;

/**
 * Reads from the action of a scene where and how `who` begins it. `far`: how much a mark is out of the way for
 * them (1 outweighs a word of its note, 3 its name); `there`: whether the set has something the script calls so,
 * to be `on` it one that is just that;
 * `byDoor`: whether who comes in comes by the door of the set (default: yes).
 */
export function scriptedStart(
  scene: PresenceScene,
  who: string,
  marks: readonly StageMark[],
  o: {
    far?: (m: StageMark) => number;
    there?: (word: string, on: boolean) => boolean;
    byDoor?: boolean;
  } = {},
): ScriptedStart {
  const out: ScriptedStart = {
    mark: null,
    thing: null,
    enters: presenceOf(scene).comes(who) !== null,
    goes: null,
    score: 0,
    pose: null,
    up: null,
    busy: false,
    text: '',
  };
  let first = true;
  const wheel = helmOf(scene, who, marks);
  for (const b of scene.beats) {
    if (!doesIt(b, who)) {
      if (inTouch(b, who)) return out;
      continue;
    }
    const kind = b.kinds[0] ?? b.kind;
    const [deed] = b.deeds;
    if (first && deed && b.by === who && (getsUp(deed) || wakes(deed)) && !ON_THE_FLOOR.test(b.text)) {
      out.up = { from: wakes(deed) ? 'lie' : 'sit', text: b.text };
      out.text = b.text;
      // 'gets up from the chair'
      const from = deed.ways.find((w) => w.where && /^(?:from|off|out)$/.test(w.how))?.where;
      const seat = from && markIn(`sits on ${from}`, marks, { look: false, sits: true, far: o.far });
      if (seat && isSeat(seat.mark)) return { ...out, ...seat, pose: out.up.from };
      first = false;
      if (b.deeds.length > 1) return out;
      continue;
    }
    if (first && deed && goesSomewhere(deed)) {
      out.goes = { deed, seconds: b.seconds * deedShares(b.deeds)[0] };
      out.text = b.text;
    }
    if (kind === 'EXIT') return out;
    if (first && !LEAVES.has(kind)) {
      out.pose = POSES.find(([re]) => re.test(b.text))?.[1] ?? null;
      if (out.pose === 'sit' && ON_THE_FLOOR.test(b.text)) out.pose = 'sit_ground';
      if (out.pose) out.text = b.text;
    }
    first = false;
    const sits = (out.pose === 'sit' || out.pose === 'lie') && !ON_THE_FLOOR.test(b.text);
    let hit: (Pick<ScriptedStart, 'mark' | 'score'> & { thing?: ScriptedThing }) | null = wheel
      ? { mark: wheel, score: MEANT }
      : markIn(b.text, marks, { look: kind === 'LOOK', sits, far: o.far });
    if (o.there && !(hit?.mark && (isSeat(hit.mark) || hit.score >= MEANT))) {
      const thing = thingIn(b.text, kind === 'LOOK', o.there) ?? inHand(scene, b, who, o.there);
      if (thing) hit = { mark: null, thing, score: MEANT };
    }
    if (!hit && out.enters && o.byDoor !== false && !SIDE.test(b.text)) {
      const mark = marks.find((m) => DOOR.test(`${m.name.replace(/_/g, ' ')} ${m.note}`));
      if (mark) hit = { mark, score: 1 };
    }
    // 'walks up the pier' leads along it to its mark: they begin some way off
    if (hit?.mark && out.goes?.deed === deed && leadsAlong(deed, hit.mark)) return out;
    const alone = b.others.every((n) => b.with.includes(n));
    // a mark is turned to what one looks at there; at a thing one looks about
    const busy = alone && b.kinds.some((k) => k === 'HANDLE' || (k === 'LOOK' && !hit?.thing));
    if (hit) return { ...out, ...hit, busy, text: b.text };
    // from here on they are elsewhere than where they began, or with somebody
    if (b.kinds.some((k) => LEAVES.has(k)) || inTouch(b, who)) return out;
  }
  return out;
}

/** The words for a way along something: a pier, a street, a stair. */
export const ALONG = /^(?:up|down|along)$/;

/** Whether a deed goes along what a mark is called by. */
const leadsAlong = (deed: ScriptDeed, mark: StageMark): boolean =>
  deed.ways.some((w) => ALONG.test(w.how) && !!w.where && markCalled(mark, headNoun(w.where)) > 0);

/** Whether somebody gives another something or touches them, so that both are at one place. */
const inTouch = (b: ScriptBeat, who: string): boolean =>
  b.deeds.some(
    (d) => (d.kind === 'HANDLE' || d.kind === 'TOUCH') && !!d.partner && (b.by === who || d.partner === who),
  );

/** From a side of the picture one comes in, not by a door. */
const SIDE = /\bfrom (?:the )?(left|right)\b/i;
/** The side of the picture somebody comes from by the words of a text: −1 left, 1 right, 0 none. */
export const sideOf = (text: string): -1 | 0 | 1 => {
  const side = SIDE.exec(text)?.[1].toLowerCase();
  return side === 'left' ? -1 : side === 'right' ? 1 : 0;
};

/** What one has in the hand when the script first tells of it, wherever one is. */
const HELD = /^(?:hold|carry|clutch|catch|wave|swing)$/;

/** The thing somebody takes, when it is there and nobody had it before: 'picks up the ball' is beside the ball. */
function inHand(
  scene: Pick<ScriptScene, 'beats'>,
  b: ScriptBeat,
  who: string,
  there: (word: string, on: boolean) => boolean,
): ScriptedThing | null {
  const [deed] = b.deeds;
  if (deed?.kind !== 'HANDLE' || !deed.object || HELD.test(deed.verb)) return null;
  const word = headNoun(deed.object);
  const had = scene.beats
    .slice(0, scene.beats.indexOf(b))
    .some((x) => x.deeds.some((d) => d.kind === 'HANDLE' && headNoun(d.object) === word));
  return !had && there(word, false) ? { way: 'by', word } : null;
}

/**
 * The mark the heading of a scene names ('EXT. VILLAGE - CHURCH DOOR'), null when it names none. It does so by what
 * the place is, or by the name of the mark: a lamp room is not the shelf 'with the hand lamp' in it.
 */
export function headingMark(
  scene: Pick<ScriptScene, 'place' | 'area'>,
  marks: readonly StageMark[],
): StageMark | null {
  for (const text of [scene.area, scene.place]) {
    if (!text) continue;
    const is = plainWord(headNoun(text));
    const words = new Set(placeWords(text).map((w) => w.word));
    const named = marks.filter(
      (m) => !isSeat(m) && (markWords(m).has(is) || nameWords(m).some((w) => words.has(plainWord(w)))),
    );
    const mark = markIn(text, named, { look: false, sits: false });
    if (mark) return mark.mark;
  }
  return null;
}

/**
 * Whether who comes into a scene comes by a door of its set: not into the hollow behind a tower or the bridge
 * over a brook, which the heading names and which lie under the open sky.
 */
export function comesByDoor(
  scene: Pick<ScriptScene, 'place' | 'area' | 'int_ext'>,
  marks: readonly StageMark[],
): boolean {
  if (scene.int_ext !== 'EXT') return true;
  const mark = headingMark(scene, marks);
  return !mark || DOOR.test(`${mark.name.replace(/_/g, ' ')} ${mark.note}`);
}

/** How often two of a scene answer each other. */
export function linesBetween(scene: Pick<ScriptScene, 'lines'>): (a: string, b: string) => number {
  return talkedTo({ lines: scene.lines, beats: [] });
}

/** How much two of a scene have to do with each other: lines that answer each other, things done to the other. */
export function talkedTo(scene: Pick<ScriptScene, 'lines' | 'beats'>): (a: string, b: string) => number {
  const count = new Map<string, number>();
  const add = (a: string, b: string, n: number) => {
    if (a === b) return;
    const key = [a, b].sort().join('\n');
    count.set(key, (count.get(key) ?? 0) + n);
  };
  scene.lines.forEach((l, i) => {
    const next = scene.lines[i + 1];
    if (next) add(l.speaker, next.speaker, 1);
  });
  for (const b of scene.beats) if (b.by) for (const o of b.others) add(b.by, o, 0.5);
  return (a, b) => count.get([a, b].sort().join('\n')) ?? 0;
}
