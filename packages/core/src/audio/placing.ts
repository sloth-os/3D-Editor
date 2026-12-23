import { z } from 'zod';
import type { SoundBus, SoundData, StripData } from '../doc/film-types';
import type { SceneDoc } from '../doc/scene-doc';
import { SOUND_BUSES } from '../doc/film-types';
import { findShotIndex, getShots } from '../desk/shots';
import {
  filmFrameOfScene,
  filmShotAt,
  filmStrips,
  filmTimecode,
  filmTimeline,
  type FilmShot,
  type FilmTimeline,
} from '../film/timeline';
import { OperatorError, type OperatorContext } from '../operators/context';
import { suggestNames } from '../operators/params-check';
import { stableStringify } from '../util/json';
import { freeSoundChannel } from './files';
import {
  findSoundGenerator,
  recipeInfo,
  renderRecipe,
  SOUND_GENERATORS,
  type SoundGenerator,
} from './generators';
import { searchSounds, soundParams } from './library';
import { measureLoudness } from './loudness';
import { isWav, readWav } from './wav';

/*
 * What the operators of sound share: finding a generator, a sound or a shot by what the caller calls it,
 * keeping a recipe in the project, and placing a sound in the film.
 */

/** Most places one call of sound.place puts a sound at. */
export const MAX_PLACES = 200;
/** Takes made of a generator placed at several frames: enough that no two neighbours are the same. */
const TAKES = 6;
const MAX_FRAME = 10_000_000;

export const round = (v: number, digits = 2): number => Math.round(v * 10 ** digits) / 10 ** digits;

// ------------------------------------------------------------------------------------ the library

export const noGenerator = (id: string): OperatorError => {
  const near = suggestNames(
    id,
    SOUND_GENERATORS.map((g) => g.id),
  );
  const found = near.length
    ? near
    : searchSounds(id.replace(/^\w+\./, ''))
        .slice(0, 4)
        .map((g) => g.id);
  return new OperatorError(
    `There is no sound generator '${id}'. ${found.length ? `Did you mean ${found.join(' or ')}? ` : ''}` +
      'sound.library lists them all.',
    'NOT_FOUND',
  );
};

/** The parameters of a generator filled up with defaults; refuses what it does not take. */
export function checkSoundParams(
  g: SoundGenerator,
  params: Record<string, unknown>,
): Record<string, unknown> {
  const read = g.params.safeParse(params);
  if (read.success) return read.data;
  const known = soundParams(g);
  const wrong = read.error.issues.map((i) =>
    i.code === 'unrecognized_keys'
      ? `it has no '${i.keys.join("', '")}'`
      : `${i.path.join('.')}: ${i.message}`,
  );
  const takes = known
    .map((p) =>
      p.options
        ? `${p.name} (${p.options.join(', ')})`
        : p.min !== undefined
          ? `${p.name} (${p.min} to ${p.max})`
          : p.name,
    )
    .join('; ');
  throw new OperatorError(`${g.id}: ${wrong.join('; ')}. It takes ${takes}.`, 'INVALID_PARAMS');
}

// ------------------------------------------------------------------------------------ making sounds

/** What is said about a recipe's sound: things that happen are made to find their main moment. */
export function describeRecipe(sound: SoundData): Record<string, unknown> {
  const recipe = sound.recipe!;
  const info = recipeInfo(recipe)!;
  // what goes round has its level by its kind and begins anywhere
  const made = info.loop ? null : renderRecipe(recipe);
  const heard = made && measureLoudness(made);
  return {
    sound: sound.id,
    name: sound.name,
    generator: recipe.generator,
    params: info.params,
    seed: recipe.seed,
    seconds: round(sound.duration, 3),
    channels: sound.channels,
    loops: info.loop,
    bus: info.generator.bus,
    accent_seconds: round(made?.accent ?? 0, 3),
    loudness_lufs: round(heard?.momentary ?? info.generator.level(info.params), 1),
    ...(heard ? { true_peak_db: round(heard.true_peak, 1) } : {}),
  };
}

/** The sound of a recipe: one that is there already, or a new one. */
export function soundOfRecipe(
  doc: SceneDoc,
  g: SoundGenerator,
  params: Record<string, unknown>,
  seed: number,
  name?: string,
): { id: string; reused: boolean } {
  const recipe = { generator: g.id, params: checkSoundParams(g, params), seed };
  const key = stableStringify(recipe);
  const same = doc
    .listSounds()
    .find((s) => s.recipe && stableStringify(s.recipe) === key && (!name || s.name === name) && !s.speech);
  if (same) return { id: same.id, reused: true };
  const info = recipeInfo(recipe)!;
  const id = doc.addSound({
    name: name || g.label,
    source: 'RECIPE',
    recipe,
    duration: info.seconds,
    channels: info.channels,
  });
  return { id, reused: false };
}

/** A sound by its id or name. */
export function resolveSound(doc: SceneDoc, ref: string): SoundData {
  const direct = doc.getSound(ref);
  if (direct) return direct;
  const all = doc.listSounds();
  const named = all.filter((s) => s.name === ref);
  if (named.length === 1) return named[0];
  if (named.length > 1)
    throw new OperatorError(
      `${named.length} sounds are named '${ref}': give the id (${named.map((s) => s.id).join(', ')})`,
      'INVALID_PARAMS',
    );
  const near = suggestNames(
    ref,
    all.map((s) => s.name),
  );
  throw new OperatorError(
    `There is no sound '${ref}' in the project.` +
      (near.length
        ? ` Did you mean ${near.join(' or ')}?`
        : findSoundGenerator(ref)
          ? ' It is a generator: pass it as `generator`.'
          : ''),
    'NOT_FOUND',
  );
}

// ------------------------------------------------------------------------------------ files

/** Loudness an imported sound is brought to on each bus (LUFS): where the generators' sounds are. */
const BUS_LEVEL: Readonly<Record<SoundBus, number>> = {
  DIALOGUE: -20,
  MUSIC: -25,
  EFFECTS: -19,
  AMBIENCE: -34,
};

/** What a WAV file needs to sit right on a bus, in halves of a dB; null when it cannot be read here. */
function fileGain(doc: SceneDoc, sound: SoundData, bus: SoundBus): number | null {
  const bytes = doc.getSoundBytes(sound.id);
  if (!bytes || !isWav(bytes)) return null;
  const l = measureLoudness(readWav(bytes));
  // things that happen are as loud as their loudest moment, the rest as their mean
  const now = bus === 'EFFECTS' ? l.momentary : l.integrated;
  return now <= -70 ? 0 : Math.round(Math.max(-40, Math.min(24, BUS_LEVEL[bus] - now)) * 2) / 2;
}

// ------------------------------------------------------------------------------------ placing

/** The film's shot `ref` names (id, name, or number from 1). */
export function filmShot(doc: SceneDoc, film: FilmTimeline, ref: string | number): FilmShot {
  const all = getShots(doc);
  if (!all.length)
    throw new OperatorError('The film has no shots yet: leave `shot` out, or add shots first.', 'NOT_FOUND');
  let i = findShotIndex(all, String(ref));
  if (i < 0 && /^\d+$/.test(String(ref))) i = Number(ref) - 1;
  if (!all[i])
    throw new OperatorError(
      `There is no shot '${ref}'. Shots: ${all
        .slice(0, 12)
        .map((s) => s.name)
        .join(', ')}${all.length > 12 ? ' …' : ''}.`,
      'NOT_FOUND',
    );
  const shot = film.shots.find((s) => s.shot.id === all[i].id);
  if (!shot)
    throw new OperatorError(
      `Shot '${all[i].name}' is switched off: the film does not play it.`,
      'INVALID_PARAMS',
    );
  return shot;
}

export const PLACE_SCHEMA = z.object({
  sound: z.string().min(1).optional().describe('A sound of the project, by id or name (or give `generator`)'),
  generator: z
    .string()
    .min(1)
    .optional()
    .describe("Makes the sound first: a generator's id from sound.library, e.g. 'sfx.door'"),
  params: z
    .record(z.string(), z.unknown())
    .default({})
    .describe('Parameters of the generator (sound.library lists them)'),
  seed: z
    .number()
    .int()
    .min(0)
    .max(2 ** 31 - 1)
    .default(1)
    .describe('Another seed is another take of the same sound'),
  shot: z
    .union([z.string().min(1), z.number().int().min(1)])
    .optional()
    .describe(
      'Shot (id, name or number from 1) the strip belongs to: it moves with the shot, and frames count from ' +
        "the shot's first film frame. Without it they count from the film's start",
    ),
  frame: z
    .number()
    .min(-MAX_FRAME)
    .max(MAX_FRAME)
    .optional()
    .describe(
      'Film frame it is placed at (default 0); in a shot it may be negative: the sound comes before the cut',
    ),
  frames: z
    .array(z.number().min(-MAX_FRAME).max(MAX_FRAME))
    .min(1)
    .max(MAX_PLACES)
    .optional()
    .describe('Several frames instead of one: the sound at each of them, a generator with changing takes'),
  time: z.number().min(-100_000).max(100_000).optional().describe('Seconds instead of `frame`'),
  scene_frame: z
    .number()
    .min(-MAX_FRAME)
    .max(MAX_FRAME)
    .optional()
    .describe('Instead of `frame`: a frame of the scene’s timeline, as keyframes have it; its shot is found'),
  align: z
    .enum(['START', 'ACCENT', 'END'])
    .default('START')
    .describe(
      'What of the sound falls on that frame: its START, its ACCENT (the slam of a door that creaks first, the ' +
        'peak of a whoosh, the bang after the fuse; sounds of generators know theirs), or its END',
    ),
  bus: z
    .enum(SOUND_BUSES)
    .optional()
    .describe("Default: the generator's own (sfx.* EFFECTS, ambience.* AMBIENCE), files EFFECTS"),
  channel: z
    .number()
    .int()
    .min(1)
    .max(999)
    .optional()
    .describe('Track; default: the lowest free one of its bus'),
  gain_db: z
    .number()
    .min(-60)
    .max(24)
    .optional()
    .describe(
      'Level. 0 is right for sounds of generators; a WAV file is brought to the level of its bus when this is left out',
    ),
  pan: z.number().min(-1).max(1).default(0).describe('−1 left … 1 right'),
  length: z
    .number()
    .min(0)
    .max(MAX_FRAME)
    .optional()
    .describe(
      'Film frames it lasts. Default: to its end; what loops lasts to the end of its shot, or of the film',
    ),
  loop: z
    .boolean()
    .optional()
    .describe(
      'Goes round. Default: ambience does, and other loopable sounds asked to last longer than they are',
    ),
  fade_in: z
    .number()
    .min(0)
    .max(MAX_FRAME)
    .optional()
    .describe('Film frames to fade in (default 0, ambience half a second)'),
  fade_out: z
    .number()
    .min(0)
    .max(MAX_FRAME)
    .optional()
    .describe('Film frames to fade out (default 0, ambience half a second)'),
  offset: z.number().min(0).max(100_000).default(0).describe('Seconds skipped at the start of the sound'),
  speed: z
    .number()
    .min(0.1)
    .max(8)
    .default(1)
    .describe('Playback rate; the pitch goes with it (0.5: an octave down)'),
  name: z.string().max(200).optional().describe('Name of the strip (default: of the sound)'),
});

/** Where a sound is to be placed: its shot, and film frames counted from there (or from the film's start). */
export function whereOf(
  doc: SceneDoc,
  film: FilmTimeline,
  p: Pick<z.infer<typeof PLACE_SCHEMA>, 'shot' | 'frame' | 'frames' | 'time' | 'scene_frame'>,
): { shot: FilmShot | null; frames: number[] } {
  const given = [p.frame, p.frames, p.time, p.scene_frame].filter((v) => v !== undefined).length;
  if (given > 1)
    throw new OperatorError(
      'Give only one of `frame`, `frames`, `time` and `scene_frame`.',
      'INVALID_PARAMS',
    );
  let shot = p.shot === undefined ? null : filmShot(doc, film, p.shot);
  let frames = p.frames ?? [p.frame ?? 0];
  if (p.time !== undefined) frames = [p.time * film.fps];
  if (p.scene_frame !== undefined) {
    if (shot) frames = [(p.scene_frame - Math.round(shot.shot.frame_start)) / shot.speed];
    else {
      const at = filmFrameOfScene(film, p.scene_frame);
      if (at === null)
        throw new OperatorError(
          `No shot of the film shows scene frame ${p.scene_frame}: give a \`shot\` or a film \`frame\`.`,
          'INVALID_PARAMS',
        );
      shot = filmShotAt(film, Math.floor(at));
      frames = [at - (shot?.start ?? 0)];
    }
  }
  return { shot, frames };
}

export function placeSound(ctx: OperatorContext, p: z.infer<typeof PLACE_SCHEMA>): Record<string, unknown> {
  const { doc } = ctx;
  if (!!p.sound === !!p.generator)
    throw new OperatorError(
      'Give either `sound` (one of the project) or `generator` (to make one).',
      'INVALID_PARAMS',
    );
  const film = filmTimeline(doc);
  const warnings: string[] = [];
  const { shot, frames } = whereOf(doc, film, p);

  // what
  const generator = p.generator ? findSoundGenerator(p.generator) : null;
  if (p.generator && !generator) throw noGenerator(p.generator);
  const params = generator ? checkSoundParams(generator, p.params) : {};
  const file = p.sound ? resolveSound(doc, p.sound) : null;
  const known = generator ?? (file?.recipe ? findSoundGenerator(file.recipe.generator) : null);
  const bus = p.bus ?? known?.bus ?? (file?.speech ? 'DIALOGUE' : 'EFFECTS');
  const takes =
    generator && frames.length > 1 && !generator.loops(params) ? Math.min(TAKES, frames.length) : 1;
  const sounds = file
    ? [file]
    : Array.from({ length: takes }, (_, i) =>
        doc.getSound(soundOfRecipe(doc, generator!, params, p.seed + i).id)!,
      );
  const gain = p.gain_db ?? (file?.source === 'FILE' ? fileGain(doc, file, bus) : 0);
  if (gain === null)
    warnings.push(
      `The level of '${file!.name}' cannot be measured here (${file!.mime}): set gain_db by ear.`,
    );

  const taken = filmStrips(doc, film, { muted: true }).map((s) => ({
    channel: s.strip.channel,
    bus: s.strip.type === 'SOUND' ? s.strip.bus : null,
    from: s.start,
    to: s.start + s.length,
  }));
  const start = shot?.start ?? 0;
  let last = 0;
  const strips = [...frames]
    .sort((a, b) => a - b)
    .map((frame, i) => {
      // neighbours are never the same take, and the order does not repeat every few steps
      const pick = takes < 3 ? i % takes : (last + 1 + ((i * i) % (takes - 1))) % takes;
      last = pick;
      const sound = sounds[pick];
      const info = sound.recipe ? recipeInfo(sound.recipe) : null;
      const whole = (Math.max(0, sound.duration - p.offset) / p.speed) * film.fps;
      if (whole <= 0)
        throw new OperatorError(
          `offset ${p.offset} is beyond the end of '${sound.name}' (${round(sound.duration)} s).`,
          'INVALID_PARAMS',
        );
      const ambience = bus === 'AMBIENCE' || !!info?.generator.id.startsWith('ambience.');
      const loop = p.loop ?? ((info?.loop ?? false) && (ambience || (p.length ?? 0) > whole + 0.5));
      let length = p.length ?? 0;
      const accent = p.align === 'ACCENT' && info && !info.loop ? renderRecipe(sound.recipe!).accent : 0;
      if (p.align === 'ACCENT' && !info)
        warnings.push(`'${sound.name}' is a file and has no known accent: its start is on the frame.`);
      let at = frame;
      if (p.align === 'ACCENT') at -= (Math.max(0, accent - p.offset) / p.speed) * film.fps;
      if (p.align === 'END') at -= length || whole;
      // a loop without a length would go on into the next shots
      if (loop && !length && shot) length = Math.max(1, shot.length - at);
      const half = ambience ? Math.round(film.fps / 2) : 0;
      const plays = length || (loop ? Infinity : whole);
      const from = start + at;
      const channel = p.channel ?? freeSoundChannel(taken, bus, from, from + plays);
      taken.push({ channel, bus, from, to: from + plays });
      const strip: Partial<StripData> = {
        name: p.name || sound.name,
        channel,
        shot: shot?.shot.id ?? null,
        frame_start: round(at, 4),
        frame_length: round(length, 4),
        sound: sound.id,
        bus,
        gain_db: gain ?? 0,
        pan: p.pan,
        loop,
        offset: p.offset,
        speed: p.speed,
        fade_in: p.fade_in ?? Math.min(half, Math.floor(plays / 4)),
        fade_out: p.fade_out ?? Math.min(half, Math.floor(plays / 4)),
      };
      const id = doc.addStrip({ ...strip, type: 'SOUND' });
      if (film.length && from >= film.length)
        warnings.push(
          `At film frame ${round(from)} the film is over (${film.length} frames): it is not heard.`,
        );
      else if (film.length && loop === false && from + plays > film.length + 0.5)
        warnings.push(
          `The strip at film frame ${round(from)} is cut off by the end of the film (${film.length} frames).`,
        );
      if (from + plays <= 0) warnings.push('It is over before the film begins.');
      return {
        strip: id,
        sound: sound.id,
        channel,
        frame: strip.frame_start,
        film_frame: round(from),
        timecode: filmTimecode(from, film.fps),
        frames: plays === Infinity ? null : round(plays),
        ...(p.align === 'ACCENT' ? { accent_film_frame: round(start + frame) } : {}),
      };
    });
  if (!film.length) warnings.push('The film has no shots yet: strips are heard once it has.');
  return {
    strips,
    bus,
    gain_db: gain ?? 0,
    shot: shot ? { id: shot.shot.id, name: shot.shot.name } : null,
    fps: film.fps,
    ...(warnings.length ? { warnings: [...new Set(warnings)].slice(0, 20) } : {}),
  };
}
