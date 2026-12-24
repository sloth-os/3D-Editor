import { z } from 'zod';
import type { SoundBus } from '../../doc/film-types';
import type { Rng } from '../../generate/random';
import type { Stage } from '../dsp/stage';

/*
 * What a sound generator is. Each file of this folder holds a group of them; generators.ts lists them
 * all, checks parameters, renders and levels the result.
 */

export const SOUND_GROUPS = [
  'Footsteps and movement',
  'Doors, switches and tools',
  'Impacts and breaking',
  'Whooshes',
  'Cartoon',
  'Magic and screens',
  'Machines and vehicles',
  'Blasts and fire',
  'Water',
  'Weather',
  'Animals',
  'People',
  'Household',
  'Places',
  'Voices',
  'Music',
] as const;
export type SoundGroup = (typeof SOUND_GROUPS)[number];

/** A generator: makes a sound from parameters and a seed. */
export interface SoundGenerator {
  /** 'sfx.…' for things that happen, 'ambience.…' for beds that go round. */
  id: string;
  label: string;
  group: SoundGroup;
  /** What it sounds like and what to use it for, in one or two sentences. */
  about: string;
  /** More words people look for it by. */
  words: string;
  /** The bus its strips go to unless told otherwise. */
  bus: SoundBus;
  /** Its parameters, each with a default, limits and a description. */
  params: z.ZodObject;
  /** Seconds the sound lasts with these parameters. */
  seconds(params: Record<string, unknown>): number;
  /** Whether its end leads into its start with these parameters, so that it can go round. */
  loops(params: Record<string, unknown>): boolean;
  channels(params: Record<string, unknown>): 1 | 2;
  /**
   * How loud it is next to speech (−20): the loudest 0.4 seconds of an event, the mean of a sound that
   * goes round (LUFS).
   */
  level(params: Record<string, unknown>): number;
  /** Puts the sound together; gives the seconds to the moment it is about (default 0). */
  make(stage: Stage, params: Record<string, unknown>, rng: Rng): number | void;
}

type Of<P, T> = T | ((params: P) => T);

interface Definition<S extends z.ZodRawShape> {
  id: string;
  label: string;
  group: SoundGroup;
  about: string;
  words?: string;
  bus?: SoundBus;
  params: S;
  seconds: Of<z.output<z.ZodObject<S>>, number>;
  loops?: Of<z.output<z.ZodObject<S>>, boolean>;
  channels?: Of<z.output<z.ZodObject<S>>, 1 | 2>;
  level: Of<z.output<z.ZodObject<S>>, number>;
  make(stage: Stage, params: z.output<z.ZodObject<S>>, rng: Rng): number | void;
}

/** A generator from its definition: parameters have their types inside, and everything a default. */
export function defineSound<S extends z.ZodRawShape>(d: Definition<S>): SoundGenerator {
  type P = z.output<z.ZodObject<S>>;
  const of =
    <T>(v: Of<P, T>) =>
    (p: Record<string, unknown>): T =>
      typeof v === 'function' ? (v as (params: P) => T)(p as P) : v;
  return {
    id: d.id,
    label: d.label,
    group: d.group,
    about: d.about,
    words: d.words ?? '',
    bus: d.bus ?? (d.id.startsWith('ambience.') ? 'AMBIENCE' : 'EFFECTS'),
    params: z.strictObject(d.params) as unknown as z.ZodObject,
    seconds: of(d.seconds),
    loops: of(d.loops ?? d.id.startsWith('ambience.')),
    channels: of(d.channels ?? (d.id.startsWith('ambience.') ? 2 : 1)),
    level: of(d.level),
    make: (stage, p, rng) => d.make(stage, p as P, rng),
  };
}

// ------------------------------------------------------------------ parameters many generators share

/** A slider from 0 to 1. */
export const share = (value: number, about: string) =>
  z.number().min(0).max(1).default(value).describe(about);

export const seconds = (value: number, min: number, max: number, about = 'Length in seconds') =>
  z.number().min(min).max(max).default(value).describe(about);

export const count = (value: number, max: number, about: string) =>
  z.number().int().min(1).max(max).default(value).describe(about);

/** One of a few kinds. */
export const kind = <const T extends readonly [string, ...string[]]>(
  values: T,
  value: T[number],
  about: string,
) =>
  z
    .enum(values)
    .default(value as never)
    .describe(about);

/** Length of a bed that goes round: long enough that nobody hears it come back. */
export const bedSeconds = (value = 24) =>
  seconds(value, 4, 60, 'Length in seconds of one turn; the strip goes round it without a seam');

/** `a` at 0 … `b` at 1. */
export const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;

/** `a` at 0 … `b` at 1 in equal ratios: for pitches and rates. */
export const ratio = (a: number, b: number, t: number): number => a * (b / a) ** t;
