import type { HumanClip, Stance } from '../act/types';
import type { AnimalClip } from '../act/animals';
import { ANIMAL_CLIPS } from './animals';
import { IDLE_CLIPS } from './idles';
import { GESTURE_CLIPS } from './gestures';
import { TALK_CLIPS } from './talks';
import { FEELING_CLIPS } from './feelings';
import { STANCE_CLIPS } from './stances';
import { ACTION_CLIPS } from './actions';
import { STORY_CLIPS } from './story';
import { MORE_CLIPS } from './more';

/*
 * The motion library (docs/film-animation.md, "The motion library"): clips as data, each with the verbs
 * it stands for, so that a script can be acted out by looking its words up here.
 */

/** Every clip for figures on two legs. */
export const HUMAN_CLIPS: readonly HumanClip[] = [
  ...IDLE_CLIPS,
  ...TALK_CLIPS,
  ...GESTURE_CLIPS,
  ...FEELING_CLIPS,
  ...STANCE_CLIPS,
  ...ACTION_CLIPS,
  ...STORY_CLIPS,
  ...MORE_CLIPS,
];

export { ANIMAL_CLIPS };

const byId = new Map(HUMAN_CLIPS.map((c) => [c.id, c]));
const animalById = new Map(ANIMAL_CLIPS.map((c) => [c.id, c]));

type Named = Pick<HumanClip, 'id' | 'verbs' | 'tags' | 'about'> & { from?: string; group?: string };

/** A clip of the library by its id. */
export const libraryClip = (id: string): HumanClip | undefined => byId.get(id);
/** A clip for animals on four legs by its id. */
export const animalClip = (id: string): AnimalClip | undefined => animalById.get(id);

/** The plain form of a verb as clips list it: 'Looks around' and 'looked around' are 'look around'. */
function plainVerb(verb: string): string[] {
  const [first, ...rest] = verb
    .toLowerCase()
    .replace(/[^a-z\s'-]/g, ' ')
    .trim()
    .split(/\s+/);
  if (!first) return [];
  const forms = [first];
  const add = (s: string) => {
    if (s.length > 1) forms.push(s);
  };
  if (/ies$/.test(first)) add(first.replace(/ies$/, 'y'));
  if (/es$/.test(first)) add(first.slice(0, -2));
  if (/s$/.test(first)) add(first.slice(0, -1));
  for (const end of [/ing$/, /ed$/])
    if (end.test(first)) {
      const stem = first.replace(end, '');
      add(stem);
      add(`${stem}e`);
      if (/(.)\1$/.test(stem)) add(stem.slice(0, -1));
      if (end.source.startsWith('ed') && /i$/.test(stem)) add(`${stem.slice(0, -1)}y`);
    }
  const past = PAST[first];
  if (past) add(past);
  return forms.map((f) => [f, ...rest].join(' '));
}

const PAST: Readonly<Record<string, string>> = {
  sat: 'sit',
  stood: 'stand',
  knelt: 'kneel',
  lay: 'lie',
  lying: 'lie',
  slept: 'sleep',
  woke: 'wake',
  threw: 'throw',
  caught: 'catch',
  took: 'take',
  ate: 'eat',
  drank: 'drink',
  read: 'read',
  fell: 'fall',
  spoke: 'speak',
  told: 'tell',
  said: 'say',
  thought: 'think',
  wept: 'weep',
  shook: 'shake',
  rose: 'rise',
  crept: 'creep',
  leapt: 'leap',
  held: 'hold',
  heard: 'hear',
  froze: 'freeze',
  gave: 'give',
  begged: 'beg',
};

/**
 * Clips that act a verb out, the best first: clips that name it first in their list before clips that
 * only include it; with a stance, clips that begin in it before others.
 */
export const clipsForVerb = (verb: string, stance?: Stance): HumanClip[] => byVerb(HUMAN_CLIPS, verb, stance);
/** The same for animals on four legs. */
export const animalClipsForVerb = (verb: string, stance?: Stance): AnimalClip[] =>
  byVerb(ANIMAL_CLIPS, verb, stance);

function byVerb<T extends Named>(clips: readonly T[], verb: string, stance?: Stance): T[] {
  const forms = plainVerb(verb);
  const score = (c: T): number => {
    let best = Infinity;
    forms.forEach((f) => {
      const at = c.verbs.indexOf(f);
      if (at >= 0) best = Math.min(best, at);
    });
    if (best === Infinity) return best;
    return best + (stance && (c.from ?? 'stand') !== stance ? 100 : 0);
  };
  return clips
    .map((c) => ({ c, s: score(c) }))
    .filter((x) => x.s < Infinity)
    .sort((a, b) => a.s - b.s)
    .map((x) => x.c);
}

/** Clips whose id, verbs, tags or description hold every word asked for. */
export const searchClips = (words: string): HumanClip[] => matching(HUMAN_CLIPS, words);
export const searchAnimalClips = (words: string): AnimalClip[] => matching(ANIMAL_CLIPS, words);

function matching<T extends Named>(clips: readonly T[], words: string): T[] {
  const all = words.toLowerCase().split(/\s+/).filter(Boolean);
  return clips.filter((c) => {
    const text = [c.id, c.group ?? '', ...c.verbs, ...c.tags, c.about]
      .join(' ')
      .toLowerCase()
      .replace(/_/g, ' ');
    return all.every((w) => text.includes(w.replace(/_/g, ' ')));
  });
}
