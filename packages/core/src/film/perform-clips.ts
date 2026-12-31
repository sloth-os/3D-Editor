import type { ExpressionName } from '../character/face-controls';
import { animalClipsForVerb, clipsForVerb, libraryClip } from '../clips/library';
import type { ActClip, BodyStance } from './perform-stage';
import type { ScriptLine } from './scenes';

/*
 * Which movement of the library a scene's action means, by its verb, the words after it and how somebody is
 * held; what the hands do while somebody speaks, and what a body does that has nothing to do.
 */

/** Clips by the words after a verb, before the library is asked for the verb alone; '' has none. */
const BY_WORDS: readonly [verb: RegExp, rest: RegExp, clip: string][] = [
  [/^shake$/, /\bhead\b/i, 'shake_head'],
  [/^shake$/, /\b(?:hands?|fist)\b/i, 'talk_firm'],
  [/^stir$/, /./, 'stir_pot'],
  [/^(?:tap|knock|rap)$/, /./, 'tap_glass'],
  [
    /^(?:lift|raise|hold|swing|wave)$/,
    /(?=.*\b(?:lamps?|lanterns?|lights?|torch|candle)\b)(?=.*\b(?:high|aloft|over (?:his|her|their) heads?)\b)/i,
    'signal_lamp',
  ],
  [/^(?:lift|raise|hold)$/, /\b(?:lamps?|lanterns?|lights?|torch|candle)\b/i, 'lift_lamp'],
  [/^(?:lift|raise)$/, /\bhead\b/i, 'raise_head'],
  [/^(?:lift|raise|hold)$/, /\b(?:hands?|arms?|finger)\b/i, 'halt'],
  [/^(?:open|spread)$/, /\b(?:hands?|arms?|palms?)\b/i, 'open_hands'],
  [/^(?:fold|cross)$/, /\barms\b/i, 'pose:arms_crossed'],
  [/^(?:give|hand|offer|pass|hold|show)$/, /./, 'pose:offer_hand'],
  [/^(?:reach|stretch)$/, /\b(?:for|out|to|towards?)\b/i, 'pose:reach'],
  [/^(?:put|set|lay|place)$/, /\bhand\b/i, 'pose:reach'],
  [/^(?:touch|stroke|pat)$/, /./, 'pose:reach'],
  [/^(?:put|set|lay|place|hang)$/, /./, 'put_down'],
  [/^(?:turn|steer)$/, /\b(?:wheel|crank|handle)\b/i, 'turn_wheel'],
  [/^(?:clutch|hug|embrace|cuddle)$/, /./, 'hug'],
  // no movement of the hands shows these
  [/^(?:sigh|hold|freeze|stop|write|open|close|shut|smile|grin|drop|stretch)$/, /^\s*(?!out\b)/, ''],
];
/** The clips for doing nothing, by how one is; people who stand differ in it. */
const IDLES: Readonly<Partial<Record<BodyStance, readonly string[]>>> = {
  stand: ['idle', 'idle_shift'],
  sit: ['sit_idle'],
  kneel: ['kneel_idle'],
  lie: ['sleep'],
};
export const idleClip = (s: BodyStance, seed: number) => {
  const list = IDLES[s] ?? [];
  return list.length ? libraryClip(list[seed % list.length]) : undefined;
};
/** The clip that leads into a stance from standing, and out of it. */
export const INTO: Readonly<Partial<Record<BodyStance, string>>> = {
  sit: 'sit_down',
  kneel: 'kneel',
  lie: 'lie_down',
};
export const OUT_OF: Readonly<Partial<Record<BodyStance, string>>> = {
  sit: 'stand_up',
  kneel: 'rise',
  lie: 'wake_up',
  ground: 'stand_from_ground',
};
/** The desk's poses for what has no clip. */
const POSES: Readonly<Record<BodyStance, string>> = {
  stand: 'stand',
  sit: 'sit',
  ground: 'sit_ground',
  kneel: 'kneel',
  crouch: 'crouch',
  lie: 'lie',
};
const ANIMAL_POSES: Readonly<Record<BodyStance, string>> = {
  ...POSES,
  ground: 'sit',
  kneel: 'sit',
  crouch: 'lie',
};
export const poseOf = (person: boolean, s: BodyStance): string => (person ? POSES : ANIMAL_POSES)[s];

/** How a pose of the desk holds the body. */
export const STANCE_OF: Readonly<Record<string, BodyStance>> = {
  sit: 'sit',
  sit_ground: 'ground',
  kneel: 'kneel',
  crouch: 'crouch',
  half_crouch: 'crouch',
  lie: 'lie',
};
/** Seconds a pose of the desk takes and stays. */
const POSE_S = 1.6;

/** The clip for a verb and what follows it. */
export function clipFor(person: boolean, verb: string, rest: string, stance: BodyStance): ActClip | null {
  if (!person) {
    const c = animalClipsForVerb(verb)[0];
    return c
      ? {
          id: c.id,
          seconds: c.seconds,
          from: 'stand',
          to: 'stand',
          reach: null,
          holds: false,
          loops: !!c.loop,
        }
      : null;
  }
  const words = BY_WORDS.find(([v, r]) => v.test(verb) && r.test(rest))?.[2];
  if (words === '') return null;
  if (words?.startsWith('pose:'))
    return { id: words, seconds: POSE_S, from: 'stand', to: 'stand', reach: 0.5, holds: true, loops: false };
  const [particle] = rest.trim().split(/\s+/);
  const clip = words
    ? libraryClip(words)
    : (clipsForVerb(`${verb} ${particle}`, stanceOfClip(stance))[0] ??
      clipsForVerb(verb, stanceOfClip(stance))[0]);
  return clip ? asAct(clip) : null;
}

const stanceOfClip = (s: BodyStance) => (s === 'crouch' ? 'kneel' : s);

function asAct(c: NonNullable<ReturnType<typeof libraryClip>>): ActClip {
  const touch = c.hits?.find((h) => /grab|put down|let go|catch|kick|tap|rattle/.test(h.what));
  return {
    id: c.id,
    seconds: c.seconds,
    from: c.from ?? 'stand',
    to: c.to ?? c.from ?? 'stand',
    reach: touch?.t ?? null,
    holds: c.holdAt !== undefined,
    loops: !!c.loop,
  };
}

/** How somebody's hands talk. */
export function talkClip(l: ScriptLine, mood: ExpressionName | null): ActClip | null {
  const how = l.parenthetical;
  const id = /\bwhisper/i.test(how)
    ? 'whisper'
    : mood === 'anger' || mood === 'rage' || mood === 'determined'
      ? 'talk_firm'
      : /!/.test(l.text) || mood === 'joy' || mood === 'laugh'
        ? 'talk_excited'
        : 'talk';
  const clip = libraryClip(id);
  return clip ? asAct(clip) : null;
}
