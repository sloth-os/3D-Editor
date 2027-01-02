import { getShots } from '../desk/shots';
import type { SceneDoc } from '../doc/scene-doc';
import type { ShotData, ShotPlan, StripData } from '../doc/types';
import { spokenKey } from './breakdown';
import type { ScriptScene } from './scenes';

/*
 * What became of a scene's lines and sentences since its shots were made. The shots keep which of them they have, in
 * the words the script had then (ShotFilmData.plan); laid beside the script of today, each of them is kept, reworded,
 * moved, new or gone. conform.ts brings the shots up to date by it, film.check and the script page tell it.
 */

/**
 * KEPT: word for word the same. REWORDED: other words in its place. NEW: no shot has it. GONE: the script does not have
 * it anymore. MOVED: the same words at another place among the others.
 */
export type ScriptChangeKind = 'KEPT' | 'REWORDED' | 'NEW' | 'GONE' | 'MOVED';

/** A line, or a sentence of the action, in a shot. */
export interface ScriptPartPlace {
  shot: string;
  /** Its place among the lines, or the beats, of the shot's plan. */
  entry: number;
  /** Scene frames: its first one, and the first one after it. */
  from: number;
  to: number;
  /** Scene frames of a line that are heard in shots before. */
  skip: number;
  /** The words of it that belong to this shot. */
  text: string;
}

export interface ScriptChange {
  what: 'LINE' | 'BEAT';
  is: ScriptChangeKind;
  /** Its place among the scene's lines, or among its sentences of action, now; null: gone. */
  index: number | null;
  /** Its place among all parts of the scene now; null: gone. */
  part: number | null;
  /** Who says it; '' for action. */
  speaker: string;
  /** Its words now, or those it had when it is gone. */
  text: string;
  /** The words its shots know, where they are others. */
  was?: string;
  /** It is no action but words on the picture ('SUPER: Three years later'). */
  title?: true;
  /** The shots have it in another order than the script and know that: it was told once. */
  aside?: true;
  /** Where shots have it, the first one first; empty: nowhere. */
  places: ScriptPartPlace[];
}

export interface SceneChanges {
  number: string;
  /** In the order of the script; what is gone stands where it stood. */
  parts: ScriptChange[];
  /** Whether anything is not as the shots know it. */
  changed: boolean;
}

/** A part of the script as the shots know it. */
interface Known {
  index: number;
  speaker: string;
  text: string;
  key: string;
  places: ScriptPartPlace[];
}

/** A shot of a scene with what it knows of the script, and its place in the cut. */
interface PlannedShot {
  shot: ShotData;
  plan: ShotPlan | null;
  cut: number;
}

/** The shots of a scene that are in the film, in the order of their time. */
function plannedShots(doc: SceneDoc, number: string, all: readonly ShotData[]): PlannedShot[] {
  return all
    .flatMap((shot, cut) => {
      const film = doc.getShotFilm(shot.id);
      return shot.enabled && film.scene === number ? [{ shot, plan: film.plan ?? null, cut }] : [];
    })
    .sort((a, b) => a.shot.frame_start - b.shot.frame_start);
}

/** What shots know of a scene's lines and action; `beats` null: they know of the lines only. Null: they know nothing. */
function knownParts(shots: readonly PlannedShot[]): { lines: Known[]; beats: Known[] | null } | null {
  if (!shots.some(({ plan: p }) => p && (p.purpose || p.lines.length || p.beats))) return null;
  const lines: Known[] = [];
  const beats: Known[] = [];
  for (const { shot, plan } of shots) {
    const place = (
      entry: number,
      x: { frame: number; length: number; text: string },
      skip: number,
    ): ScriptPartPlace => {
      const from = shot.frame_start + x.frame;
      return { shot: shot.id, entry, from, to: from + Math.max(1, x.length), skip, text: x.text };
    };
    plan?.lines.forEach((l, i) => {
      const at = place(i, l, l.skip);
      // over several pictures it is one line; another one that begins under the same number is not
      const was = lines.find(
        (k) =>
          k.index === l.line &&
          k.speaker === l.speaker &&
          (l.skip > 1 || k.places.every((p) => p.skip > 1 || p.text === l.text)),
      );
      if (was) was.places.push(at);
      else lines.push({ index: l.line, speaker: l.speaker, text: '', key: '', places: [at] });
    });
    plan?.beats?.forEach((b, i) => {
      const key = spokenKey('', b.text);
      const was = beats.find((k) => k.index === b.beat && k.key === key);
      if (was) was.places.push(place(i, b, 0));
      else beats.push({ index: b.beat, speaker: '', text: b.text, key, places: [place(i, b, 0)] });
    });
  }
  for (const l of lines) {
    l.text = wholeText(l.places);
    l.key = spokenKey(l.speaker, l.text);
  }
  const inOrder = (a: Known, b: Known) => a.index - b.index || a.places[0].from - b.places[0].from;
  return {
    lines: lines.sort(inOrder),
    beats: shots.some((s) => s.plan?.beats) ? beats.sort(inOrder) : null,
  };
}

/** Whether a shot's plan tells of a sentence without having any time for it; a piece of one it has is another one. */
function tellsOnly(plan: ShotPlan, text: string): boolean {
  const times = (all: string) =>
    ` ${all.replaceAll(' ', '  ')} `.split(` ${text.replaceAll(' ', '  ')} `).length - 1;
  return times(plan.text) > (plan.beats ?? []).reduce((n, b) => n + times(b.text), 0);
}

const CAPTION = 'Caption: ';
/** How the strip of a text on the picture is called; the texts are longer than a name. */
export const captionName = (text: string): string => `${CAPTION}${text.replaceAll('\n', ' / ').slice(0, 40)}`;

/** The strips that write texts of the script on the picture. */
export const captionStrips = (strips: readonly StripData[]): StripData[] =>
  strips.filter((s) => s.type === 'TITLE' && s.name.startsWith(CAPTION));
/** Those no plan knows of: of shots that were made before plans had them. */
export function looseCaptions(doc: SceneDoc): StripData[] {
  const strips = captionStrips(doc.listStrips());
  if (!strips.length) return strips;
  const planned = new Set(doc.shotFilmIds().flatMap((id) => doc.getShotFilm(id).plan?.caption ?? []));
  return strips.filter((s) => !planned.has(s.text));
}

/** The texts of the script on the picture of a shot, one under the other; `loose`: looseCaptions. */
export const captionsOf = (
  shot: string,
  plan: ShotPlan | null | undefined,
  loose: readonly StripData[],
): string[] =>
  (plan?.caption ?? loose.find((s) => s.shot === shot)?.text ?? '').split('\n').filter((text) => text.trim());

/** The texts on the pictures of a scene that came from its script. */
const knownTitles = (shots: readonly PlannedShot[], loose: readonly StripData[]): Known[] =>
  shots.flatMap(({ shot, plan }, index) =>
    captionsOf(shot.id, plan, loose).map((text) => {
      const from = shot.frame_start;
      const places = [{ shot: shot.id, entry: -1, from, to: from + 1, skip: 0, text }];
      return { index, speaker: '', text, key: spokenKey('', text), places };
    }),
  );

/** The words of a line from its parts; one that two shots show from two sides counts once. */
function wholeText(places: readonly ScriptPartPlace[]): string {
  const out: ScriptPartPlace[] = [];
  for (const p of [...places].sort((a, b) => a.skip - b.skip))
    if (!out.some((x) => x.text === p.text && Math.abs(x.skip - p.skip) <= 1)) out.push(p);
  return out.map((p) => p.text).join(' ');
}

/** Words of a text that are compared with another's; of a speech only so many of its first ones. */
const MOST_WORDS = 80;
/** Words that every sentence of an action has: two that share no others tell of something else. */
const EVERYWHERE =
  /^(?:an?|the|and|or|but|then|in|into|on|onto|at|of|off|to|from|by|up|down|with|over|for|its?|he|she|they|his|her|their|him|them|is|are|was|as)$/;
function wordsOf(key: string, action: boolean): string[] {
  const words = key
    .slice(key.indexOf('|') + 1)
    .split(' ')
    .filter(Boolean)
    .slice(0, MOST_WORDS);
  const telling = action ? words.filter((w) => !EVERYWHERE.test(w)) : words;
  return telling.length ? telling : words;
}

/** How much two texts have in common, 0 to 1: the words they have in the same order. */
export function alikeWords(a: readonly string[], b: readonly string[]): number {
  if (!a.length || !b.length) return 0;
  let row = new Uint16Array(b.length + 1);
  for (const w of a) {
    const next = new Uint16Array(b.length + 1);
    for (let j = 0; j < b.length; j++) next[j + 1] = w === b[j] ? row[j] + 1 : Math.max(row[j + 1], next[j]);
    row = next;
  }
  return (2 * row[b.length]) / (a.length + b.length);
}

/** What a new part, or one that is gone, counts when two lists are laid beside each other. */
const ALONE = 1;

/**
 * Lays two lists beside each other in their order so that the least is left over: pairs of their places. `cost` of a
 * pair: 0 for the same, null for two that are none.
 */
function pairs(
  olds: number,
  news: number,
  cost: (old: number, now: number) => number | null,
): [number, number][] {
  const out: [number, number][] = [];
  let first = 0;
  while (first < olds && first < news && cost(first, first) === 0) {
    out.push([first, first]);
    first++;
  }
  let [a, b] = [olds, news];
  const ends: [number, number][] = [];
  while (a > first && b > first && cost(a - 1, b - 1) === 0) ends.unshift([--a, --b]);
  const [n, m] = [a - first, b - first];
  if (n && m) {
    const w = m + 1;
    const best = new Float64Array((n + 1) * w);
    const pair = new Float64Array((n + 1) * w).fill(Infinity);
    for (let i = 0; i <= n; i++)
      for (let j = 0; j <= m; j++) {
        if (!i || !j) {
          best[i * w + j] = (i + j) * ALONE;
          continue;
        }
        const c = cost(first + i - 1, first + j - 1);
        if (c !== null) pair[i * w + j] = best[(i - 1) * w + j - 1] + c;
        best[i * w + j] = Math.min(
          pair[i * w + j],
          best[(i - 1) * w + j] + ALONE,
          best[i * w + j - 1] + ALONE,
        );
      }
    const middle: [number, number][] = [];
    for (let i = n, j = m; i && j;) {
      if (pair[i * w + j] <= best[i * w + j]) middle.unshift([first + --i, first + --j]);
      else if (best[(i - 1) * w + j] + ALONE <= best[i * w + j]) i--;
      else j--;
    }
    out.push(...middle);
  }
  return [...out, ...ends];
}

/** A sentence of the action that shares fewer of its words with an old one is another one. */
const SAME_ACTION = 0.4;

/**
 * What became of a scene's lines and action since its shots were made; null: it has no shots, or they were made by
 * hand and know nothing of the script.
 */
export function sceneChanges(
  doc: SceneDoc,
  scene: ScriptScene,
  all: readonly ShotData[] = getShots(doc),
): SceneChanges | null {
  const shots = plannedShots(doc, scene.number, all);
  const known = knownParts(shots);
  if (!known) return null;
  const beatAt = new Map(scene.beats.map((b, i) => [b, i]));
  const parts = scene.parts.flatMap((p, part): ScriptChange[] => {
    const made = { is: 'NEW', part, places: [] as ScriptPartPlace[] } as const;
    if (p.type === 'LINE') {
      const { index, speaker, text } = p.line;
      return [{ ...made, what: 'LINE', index, speaker, text }];
    }
    const { beat } = p;
    const own = { ...made, what: 'BEAT', index: beatAt.get(beat)!, speaker: '' } as const;
    return [
      // words on the picture take no time of their own: the shots keep them beside the action
      ...(beat.seconds || !beat.super ? [{ ...own, text: beat.text }] : []),
      ...(beat.super ? [{ ...own, places: [], text: `SUPER: ${beat.super}`, title: true as const }] : []),
    ];
  });
  const lines = parts.filter((p) => p.what === 'LINE');
  const titles = parts.filter((p) => p.title);
  const beats = parts.filter((p) => p.what === 'BEAT' && !p.title);
  // what stands between two sentences parts them: a line before it and one after it are not the same one
  const passes = passesOver(shots);
  const done = standing(known.beats ?? [], beats);
  const gone = laid('LINE', known.lines, lines, (was, now, alike) =>
    // the same voice in the same place says something else: that is this line, rewritten
    was.speaker === now.speaker && !passes(was, now, done) ? 0.3 + 1.2 * (1 - alike()) : null,
  );
  const said = known.lines.flatMap((k): Standing => {
    const now = lines.find((p) => p.places === k.places);
    return now ? [[k, now]] : [];
  });
  if (known.beats)
    gone.push(
      ...laid('BEAT', known.beats, beats, (was, now, alike) => {
        const same = alike();
        // (never as good as the same words: those stand, and who changed places with them is new there)
        return same >= SAME_ACTION && !passes(was, now, said) ? 0.05 + 1.55 * (1 - same) : null;
      }),
    );
  else for (const b of beats) b.is = 'KEPT';
  // a long picture has no time for the last ones it tells of: as long as it shows something of the others
  const stays = new Set(parts.flatMap((p) => p.places.map((x) => x.shot)));
  for (const b of beats)
    if (b.is === 'NEW' && shots.some((s) => stays.has(s.shot.id) && s.plan && tellsOnly(s.plan, b.text)))
      b.is = 'KEPT';
  gone.push(
    ...laid(
      'BEAT',
      knownTitles(shots, titles.length ? looseCaptions(doc) : []),
      titles,
      (_was, _now, alike) => 0.3 + 1.2 * (1 - alike()),
      (p) => spokenKey('', scene.beats[p.index!].super),
    ).map((g) => ({ ...g, text: `SUPER: ${g.text}`, title: true as const })),
  );
  // what was taken out at one place and put in at another
  const left = gone.filter((g) => {
    const key = spokenKey(g.speaker, g.text);
    const now = parts.find(
      (p) => p.is === 'NEW' && p.what === g.what && spokenKey(p.speaker, p.text) === key,
    );
    if (now) Object.assign(now, { is: 'KEPT', places: g.places });
    return !now;
  });
  const other = !sameOrder(known.lines, lines) || (!!known.beats && !sameOrder(known.beats, beats));
  if (other || titles.length) outOfOrder(parts, shots, other);
  if (titles.length) strayTitles(parts, shots);
  for (const g of left) {
    // where it stood: after the last one that is heard or done before it
    const after = parts.findLastIndex((p) => p.places.length > 0 && p.places[0].from <= g.places[0].from);
    parts.splice(after + 1, 0, g);
  }
  return { number: scene.number, parts, changed: parts.some((p) => p.is !== 'KEPT') };
}

type Standing = readonly (readonly [Known, ScriptChange])[];

/** What is there word for word, in the same order. */
function standing(olds: readonly Known[], now: readonly ScriptChange[]): Standing {
  const keys = now.map((p) => spokenKey(p.speaker, p.text));
  return pairs(olds.length, now.length, (i, j) => (olds[i].key === keys[j] ? 0 : null)).map(
    ([i, j]) => [olds[i], now[j]] as const,
  );
}

/** Tells whether something that stands was before an old part and is after a new one, or the other way round. */
function passesOver(
  shots: readonly PlannedShot[],
): (was: Known, now: ScriptChange, others: Standing) => boolean {
  const cut = new Map(shots.map((s) => [s.shot.id, s.cut]));
  // a scene that is told otherwise than it happens goes by its cut
  const inTime = shots.every((s, i) => !i || s.cut > shots[i - 1].cut);
  const place = ({ places: [p] }: Known) => p.from + (inTime ? 0 : 1e7 * (cut.get(p.shot) ?? 0));
  return (was, now, others) =>
    others.some(([o, n]) => Math.sign(place(o) - place(was)) * Math.sign(n.part! - now.part!) < 0);
}

/** Whether the script has, word for word and in the same order, what its shots know. */
const sameOrder = (olds: readonly Known[], now: readonly ScriptChange[]): boolean =>
  olds.length === now.length && olds.every((o, i) => o.key === spokenKey(now[i].speaker, now[i].text));

/** Finds the old parts among those of the script, and writes into these what became of them; gives those that are gone. */
function laid(
  what: ScriptChange['what'],
  olds: readonly Known[],
  now: readonly ScriptChange[],
  cost: (was: Known, now: ScriptChange, alike: () => number) => number | null,
  keyOf = (p: ScriptChange): string => spokenKey(p.speaker, p.text),
): ScriptChange[] {
  const keys = now.map(keyOf);
  const words = { old: new Map<number, string[]>(), now: new Map<number, string[]>() };
  const wordsAt = (m: Map<number, string[]>, i: number, key: string): string[] => {
    let w = m.get(i);
    if (!w) m.set(i, (w = wordsOf(key, what === 'BEAT')));
    return w;
  };
  const taken = new Set<number>();
  for (const [i, j] of pairs(olds.length, now.length, (i, j) =>
    olds[i].key === keys[j]
      ? 0
      : cost(olds[i], now[j], () =>
          alikeWords(wordsAt(words.old, i, olds[i].key), wordsAt(words.now, j, keys[j])),
        ),
  )) {
    taken.add(i);
    const same = olds[i].key === keys[j];
    Object.assign(now[j], {
      is: same ? 'KEPT' : 'REWORDED',
      places: olds[i].places,
      ...(same ? {} : { was: olds[i].text }),
    });
  }
  return olds
    .filter((_o, i) => !taken.has(i))
    .map(({ speaker, text, places }) => ({
      what,
      is: 'GONE',
      index: null,
      part: null,
      speaker,
      text,
      places,
    }));
}

/**
 * Tells as moved what the shots have in another order than the script, the fewest that are: in the order of their time
 * and, where a scene is told otherwise than it happens, in that of the cut. `tell`: false when the shots know this order
 * already: then no title goes by their pictures, and that is all.
 */
function outOfOrder(parts: readonly ScriptChange[], shots: readonly PlannedShot[], tell: boolean): void {
  const cut = new Map(shots.map((s) => [s.shot.id, s.cut]));
  const placed = parts.filter((p) => p.places.length > 0 && !p.title);
  const time = aside(placed.map((p) => [p.places[0].from, 0]));
  const told = aside(placed.map((p) => [cut.get(p.places[0].shot) ?? 0, p.places[0].from]));
  for (const i of told.length < time.length ? told : time)
    if (placed[i].is === 'KEPT') {
      const p = placed[i] as ScriptChange;
      if (tell) p.is = 'MOVED';
      else p.aside = true;
    }
}

/** What a title stands between in the script: the parts beside it that have a picture. */
export function besideTitle(
  parts: readonly ScriptChange[],
  at: number,
  has: (p: ScriptChange) => boolean,
): { before: ScriptChange | undefined; after: ScriptChange | undefined } {
  const stands = (p: ScriptChange) => !p.title && p.is !== 'MOVED' && p.is !== 'GONE' && !p.aside && has(p);
  // the words on the picture of a sentence stay with it, wherever it is
  const own = parts[at - 1];
  const with_ = own?.what === 'BEAT' && !own.title && own.index === parts[at].index && has(own);
  return {
    before: with_ ? own : parts.slice(0, at).findLast(stands),
    after: parts.slice(at + 1).find(stands),
  };
}

/**
 * Whether the picture of a title is none between what comes before it in the script and what comes after, or one beside
 * these: one that found no room on a picture is on the next that began (film/coverage.ts). `turns`: the first and the
 * last picture of a part, as places in the order of the scene's `count`.
 */
export function strayTitle(
  parts: readonly ScriptChange[],
  at: number,
  turns: (p: ScriptChange) => readonly [number, number] | null,
  count: number,
): boolean {
  const own = turns(parts[at])?.[0];
  if (own === undefined) return false;
  const { before, after } = besideTitle(parts, at, (p) => turns(p) !== null);
  const [first, next] = (before && turns(before)) ?? [0, 0];
  const end = after ? turns(after)![1] : count;
  return own < first - 1 || own > Math.max(next + 1, end);
}

/** The picture a title goes on: what comes before it in the script, unless that has one and what comes after has none. */
export const titlePicture = (
  before: string | undefined,
  after: string | undefined,
  taken: ReadonlySet<string>,
): string | undefined =>
  before !== undefined && after !== undefined && taken.has(before) && !taken.has(after)
    ? after
    : (before ?? after);

/** Tells titles as moved whose picture is elsewhere than they are in the script. */
function strayTitles(parts: readonly ScriptChange[], shots: readonly PlannedShot[]): void {
  const turn = new Map(shots.map((s, i) => [s.shot.id, i]));
  const turns = ({ places }: ScriptChange) =>
    places.length ? ([turn.get(places[0].shot)!, turn.get(places[places.length - 1].shot)!] as const) : null;
  parts.forEach((p, i) => {
    if (p.title && p.is === 'KEPT' && strayTitle(parts, i, turns, shots.length)) p.is = 'MOVED';
  });
}

/** The places of a list that do not belong to its longest rising run. */
function aside(at: readonly (readonly [number, number])[]): number[] {
  const best: number[] = [];
  const before: number[] = [];
  at.forEach(([a, b], i) => {
    best[i] = 1;
    before[i] = -1;
    for (let j = 0; j < i; j++)
      if ((at[j][0] < a || (at[j][0] === a && at[j][1] <= b)) && best[j] + 1 > best[i]) {
        best[i] = best[j] + 1;
        before[i] = j;
      }
  });
  const run = new Set<number>();
  for (let i = best.indexOf(Math.max(0, ...best)); i >= 0; i = before[i]) run.add(i);
  return at.flatMap((_x, i) => (run.has(i) ? [] : [i]));
}

/** So little of what its shots show is left of a scene that is no longer the same one, of at least so many parts. */
const ANOTHER_SCENE = 0.15;
const ENOUGH_PARTS = 4;
/** A line or sentence that reads otherwise is still the same when it shares so many of its words. */
const SAME_WORDS = 0.5;

/** Whether a scene is hardly the one its shots were made for: another one that got its number, more likely. */
export function looksLikeAnother({ parts }: SceneChanges): boolean {
  const known = parts.filter((p) => !p.title && p.is !== 'NEW');
  // (one that was emptied is no other one)
  if (known.length < ENOUGH_PARTS || parts.every((p) => p.index === null)) return false;
  const words = (text: string, p: ScriptChange) => wordsOf(spokenKey('', text), p.what === 'BEAT');
  const left = known.filter(
    (p) =>
      p.is === 'KEPT' ||
      p.is === 'MOVED' ||
      (p.is === 'REWORDED' && alikeWords(words(p.was ?? p.text, p), words(p.text, p)) >= SAME_WORDS),
  );
  return left.length < ANOTHER_SCENE * known.length;
}

/** The scenes that have a number another one has too. */
export const sharedNumbers = (scenes: readonly ScriptScene[]): ReadonlyMap<string, ScriptScene[]> => {
  const by = new Map<string, ScriptScene[]>();
  for (const s of scenes) by.set(s.number, [...(by.get(s.number) ?? []), s]);
  return new Map([...by].filter(([, list]) => list.length > 1));
};

/** What a rewritten scene lacks, as film.check and the steps of a film tell it. */
export interface SceneLack {
  scene: ScriptScene;
  changes: SceneChanges;
  /** Lines that no shot has: nobody hears them. */
  unheard: ScriptChange[];
  /** What else is not as the script has it now; a scene that only tells it in another order lacks nothing. */
  other: ScriptChange[];
  /**
   * Why its shots are not to be fitted to it as it stands: two scenes have its number, or it looks like another scene
   * than theirs.
   */
  doubt?: 'TWICE' | 'ANOTHER';
}

export function lackingScenes(
  doc: SceneDoc,
  scenes: readonly ScriptScene[],
  all: readonly ShotData[] = getShots(doc),
): SceneLack[] {
  const twice = sharedNumbers(scenes);
  return rewrittenScenes(doc, scenes, all).flatMap(({ scene, changes }) => {
    const doubt = twice.has(scene.number)
      ? ({ doubt: 'TWICE' } as const)
      : looksLikeAnother(changes)
        ? ({ doubt: 'ANOTHER' } as const)
        : {};
    const unheard = changes.parts.filter((p) => p.what === 'LINE' && p.is === 'NEW');
    const other = changes.parts.filter(
      (p) => p.is !== 'KEPT' && (p.is !== 'MOVED' || p.title) && !unheard.includes(p),
    );
    return unheard.length || other.length ? [{ scene, changes, unheard, other, ...doubt }] : [];
  });
}

/** What of a scene became otherwise, counted: "2 lines and 1 action read otherwise, 1 line is gone". */
export function rewrittenWords(parts: readonly ScriptChange[]): string {
  const count = (list: readonly ScriptChange[], one: string) =>
    list.length ? [`${list.length} ${one}${list.length > 1 ? 's' : ''}`] : [];
  const told = (is: ScriptChangeKind, [one, many]: readonly [string, string]): string[] => {
    const all = parts.filter((p) => p.is === is);
    const kinds = [
      ...count(
        all.filter((p) => p.what === 'LINE'),
        'line',
      ),
      ...count(
        all.filter((p) => p.what === 'BEAT' && !p.title),
        'action',
      ),
      ...count(
        all.filter((p) => p.title),
        'title',
      ),
    ];
    if (!kinds.length) return [];
    const names = [kinds.slice(0, -1).join(', '), kinds[kinds.length - 1]].filter(Boolean).join(' and ');
    return [`${names} ${all.length > 1 ? many : one}`];
  };
  return [
    ...told('REWORDED', ['reads otherwise', 'read otherwise']),
    ...told('NEW', ['is new', 'are new']),
    ...told('GONE', ['is gone', 'are gone']),
    ...told('MOVED', ['stands elsewhere', 'stand elsewhere']),
  ].join(', ');
}

/** The scenes whose lines or action are not what their shots know, in the order of the script. */
export function rewrittenScenes(
  doc: SceneDoc,
  scenes: readonly ScriptScene[],
  all: readonly ShotData[] = getShots(doc),
): { scene: ScriptScene; changes: SceneChanges }[] {
  return scenes.flatMap((scene) => {
    const changes = sceneChanges(doc, scene, all);
    return changes?.changed ? [{ scene, changes }] : [];
  });
}
