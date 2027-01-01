import type { ArmKey, HandKey } from '../act/types';

/*
 * How a stroke is written down: one short movement of the hands, the head or the chest that falls on a word.
 * It has four parts, as gestures have: the hand gets ready, strikes, stays a moment and goes back. Places are
 * those of the clips (clips/act/types.ts): by the body's own measure, so that they fit a child and a giant.
 * Written for the right hand leading; the other hand gets the mirror image.
 */

/** Where a hand is at one point of a stroke. */
export type StrokePlace = Omit<ArmKey, 't' | 'ground'>;

export interface StrokeHand {
  /** Where it gets ready; absent: it comes straight. */
  ready?: StrokePlace;
  /** Where it is on the word. */
  at: StrokePlace;
  /** Where it goes while it stays, for a stroke that goes on: in and out of `at` and here. */
  on?: StrokePlace;
  shape?: HandKey['shape'];
  amount?: number;
}

/** What the trunk and the head do on the word, in degrees (the signs of the clips, for the right hand leading). */
export interface StrokeBody {
  nod?: number;
  turn?: number;
  tilt?: number;
  poke?: number;
  lean?: number;
  side?: number;
  twist?: number;
  shrug?: number;
}

/** In what temper one does it. */
export type StrokeTemper = 'calm' | 'firm' | 'warm' | 'low';

export interface Stroke {
  id: string;
  label: string;
  /** What is seen, in one sentence. */
  about: string;
  /** NONE: head and chest alone. */
  hands: 'ONE' | 'BOTH' | 'NONE';
  lead?: StrokeHand;
  /** The other hand, of a stroke of both. */
  other?: StrokeHand;
  body?: StrokeBody;
  /** Seconds from setting off to the word, how long it stays there, and back. */
  comes: number;
  stays: number;
  goes: number;
  /** It strikes: late and hard. */
  hard?: boolean;
  /** It goes on as long as wanted (arms crossed), or is done again and again meanwhile (wringing hands). */
  kept?: boolean;
  /** Goes to and fro this many times on the word before it is over (a shaken head). */
  times?: number;
  tempers: readonly StrokeTemper[];
  /** Only for who stands, or who sits; absent: for both. */
  only?: 'stand' | 'sit';
  /** Needs a table, or the like, before them; on one it is heard. */
  table?: boolean;
  /** How parentheses and the action of a script, or a director, call it. */
  words?: RegExp;
}
