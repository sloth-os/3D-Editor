import { z } from 'zod';
import type { SoundRecipe } from '../doc/film-types';
import { Rng } from '../generate/random';
import { stableStringify } from '../util/json';
import { runOnePole } from './dsp/filters';
import { Stage } from './dsp/stage';
import { measureLoudness } from './loudness';
import { SOUND_RATE, type PcmSound } from './pcm';
import type { SoundGenerator } from './sfx/define';
import { AIR_SOUNDS } from './sfx/air';
import { ANIMAL_SOUNDS } from './sfx/animals';
import { BLAST_SOUNDS } from './sfx/blasts';
import { CARTOON_SOUNDS } from './sfx/cartoon';
import { HOUSEHOLD_SOUNDS } from './sfx/household';
import { MACHINE_SOUNDS } from './sfx/machines';
import { MAGIC_SOUNDS } from './sfx/magic';
import { PEOPLE_SOUNDS } from './sfx/people';
import { PLACE_SOUNDS } from './sfx/places';
import { STEP_SOUNDS } from './sfx/steps';
import { THING_SOUNDS } from './sfx/things';
import { WATER_SOUNDS } from './sfx/water';
import { MUSIC_SOUNDS } from './music/score';
import { VOICE_SOUNDS } from './voice/voices';

/*
 * The library of sounds a film can be made with: every generator, and how a recipe becomes samples.
 */

export { SOUND_GROUPS, type SoundGenerator, type SoundGroup } from './sfx/define';

/** Every generator, by group. */
export const SOUND_GENERATORS: readonly SoundGenerator[] = [
  ...STEP_SOUNDS,
  ...THING_SOUNDS,
  ...AIR_SOUNDS,
  ...CARTOON_SOUNDS,
  ...MAGIC_SOUNDS,
  ...MACHINE_SOUNDS,
  ...BLAST_SOUNDS,
  ...WATER_SOUNDS,
  ...ANIMAL_SOUNDS,
  ...PEOPLE_SOUNDS,
  ...HOUSEHOLD_SOUNDS,
  ...PLACE_SOUNDS,
  ...VOICE_SOUNDS,
  ...MUSIC_SOUNDS,
];

const byId = new Map(SOUND_GENERATORS.map((g) => [g.id, g]));

export const findSoundGenerator = (id: string): SoundGenerator | null => byId.get(id) ?? null;

/** The highest sample of a generated sound (−3 dBFS): room for others and for strips turned up. */
export const RECIPE_PEAK = 10 ** (-3 / 20);

/** A rendered recipe. */
export interface RecipeSound extends PcmSound {
  /** Seconds from its start to the moment it is about: the slam of a door, the peak of a whoosh. */
  accent: number;
  /** Whether its end leads into its start. */
  loop: boolean;
}

/** What a recipe is before it is rendered. */
export interface RecipeInfo {
  generator: SoundGenerator;
  /** Its parameters, filled up with defaults. */
  params: Record<string, unknown>;
  seconds: number;
  channels: 1 | 2;
  loop: boolean;
}

/**
 * The parameters of a generator filled up with its defaults. Values it does not take are replaced by the
 * default, so that a recipe from another version still sounds; operators check them strictly first
 * (checkSoundParams).
 */
export function readSoundParams(g: SoundGenerator, params: unknown): Record<string, unknown> {
  const whole = g.params.safeParse(params ?? {});
  if (whole.success) return whole.data;
  const given = params && typeof params === 'object' ? (params as Record<string, unknown>) : {};
  const out: Record<string, unknown> = {};
  for (const [key, type] of Object.entries(g.params.shape)) {
    const one = z.safeParse(type, given[key]);
    out[key] = one.success ? one.data : z.parse(type, undefined);
  }
  return out;
}

/** Length, channels and parameters of a recipe without rendering it; null when its generator is unknown. */
export function recipeInfo(recipe: Pick<SoundRecipe, 'generator' | 'params'>): RecipeInfo | null {
  const generator = findSoundGenerator(recipe.generator);
  if (!generator) return null;
  const params = readSoundParams(generator, recipe.params);
  return {
    generator,
    params,
    // whole samples: the length a strip counts with is the length there is
    seconds: Math.max(1, Math.round(generator.seconds(params) * SOUND_RATE)) / SOUND_RATE,
    channels: generator.channels(params),
    loop: generator.loops(params),
  };
}

/** Names the sound a recipe makes: with the defaults of its generator written out. */
export const recipeKey = (recipe: SoundRecipe): string =>
  stableStringify([recipe.generator, recipeInfo(recipe)?.params ?? recipe.params, recipe.seed]);

/** The last recipes rendered, the most recently used last. */
const rendered = new Map<string, RecipeSound>();
let renderedBytes = 0;
/** Bytes of samples kept: about four minutes of stereo. */
const RENDERED_BYTES = 96 * 1024 * 1024;

const bytesOf = (s: PcmSound): number => s.channels.reduce((sum, c) => sum + c.byteLength, 0);

/**
 * The samples of a recipe, the same whenever and in whatever order it is made. Sines and powers are those
 * of the engine: Node and Chromium agree, another browser may differ in the last bit. The last ones used are kept:
 * treat the result as read-only. Throws when the generator is unknown.
 */
export function renderRecipe(recipe: SoundRecipe): RecipeSound {
  const info = recipeInfo(recipe);
  if (!info) throw new Error(`There is no sound generator "${recipe.generator}"`);
  const key = recipeKey(recipe);
  const known = rendered.get(key);
  if (known) {
    rendered.delete(key);
    rendered.set(key, known);
    return known;
  }
  const sound = make(info, recipe.seed);
  rendered.set(key, sound);
  renderedBytes += bytesOf(sound);
  for (const [k, old] of rendered) {
    if (renderedBytes <= RENDERED_BYTES || k === key) break;
    rendered.delete(k);
    renderedBytes -= bytesOf(old);
  }
  return sound;
}

/** Forgets the rendered recipes (tests: rendering again must give the same samples). */
export function clearRenderedRecipes(): void {
  rendered.clear();
  renderedBytes = 0;
}

/** A number for a generator's id, so that generators do not share random numbers. */
const saltOf = (id: string): number =>
  [...id].reduce((h, c) => (Math.imul(h, 31) + c.charCodeAt(0)) >>> 0, 7);

/** The random numbers a generator makes a sound of this seed with. */
export const recipeRng = (id: string, seed: number): Rng => new Rng(seed, saltOf(id));

function make({ generator, params, seconds, channels, loop }: RecipeInfo, seed: number): RecipeSound {
  const stage = new Stage(seconds, channels === 2, loop);
  const accent = generator.make(stage, params, recipeRng(generator.id, seed)) ?? 0;
  const waves = stage.waves.map((w) => w.data);
  finish(waves, generator.level(params), loop);
  return { rate: SOUND_RATE, channels: waves, accent: Math.min(Math.max(0, accent), seconds), loop };
}

/** No offset, clean ends, the right loudness, and no peak above RECIPE_PEAK. */
function finish(channels: Float32Array[], level: number, loop: boolean): void {
  const n = channels[0].length;
  const warm = loop ? Math.min(n, SOUND_RATE) : 0;
  for (const x of channels) {
    for (let i = 0; i < n; i++) if (!Number.isFinite(x[i])) x[i] = 0;
    // what nobody hears only takes room from what is heard
    runOnePole(x, 22, true, warm);
    runOnePole(x, 22, true, warm);
    if (loop) continue;
    const rise = Math.min(n, 24);
    for (let i = 0; i < rise; i++) x[i] *= (i + 0.5) / rise;
    const fall = Math.min(n, Math.round(Math.min(0.15, (0.15 * n) / SOUND_RATE) * SOUND_RATE));
    for (let i = 0; i < fall; i++) x[n - 1 - i] *= 0.5 - 0.5 * Math.cos((Math.PI * i) / fall);
  }
  // rounding peaks takes some of the loudness away again: a second look comes close enough
  for (let pass = 0; pass < 3; pass++) {
    const m = measureLoudness({ rate: SOUND_RATE, channels });
    const now = loop ? m.integrated : m.momentary;
    if (now <= -70 || Math.abs(level - now) < 0.1) break;
    let top = 0;
    for (const x of channels) for (let i = 0; i < n; i++) top = Math.max(top, Math.abs(x[i]));
    // peaks are rounded by at most 8 dB: beyond that a sound stays quieter than its kind
    const gain = Math.min(10 ** ((level - now) / 20), (RECIPE_PEAK * 2.5) / top);
    for (const x of channels) for (let i = 0; i < n; i++) x[i] = roundPeak(x[i] * gain);
  }
}

/** Where rounding begins: 6 dB below the highest sample there may be. */
const KNEE = RECIPE_PEAK / 2;

/**
 * Bends what is above the knee towards RECIPE_PEAK. The peaks of steps, knocks and splashes last a
 * millisecond or two: rounded, nobody misses them, and the sound can be as loud as its kind.
 */
function roundPeak(v: number): number {
  const a = Math.abs(v);
  if (a <= KNEE) return v;
  const over = (a - KNEE) / (RECIPE_PEAK - KNEE);
  // x / (1 + x): a slope of 1 at the knee, never past the peak
  return Math.sign(v) * (KNEE + (RECIPE_PEAK - KNEE) * (over / (1 + over)));
}
