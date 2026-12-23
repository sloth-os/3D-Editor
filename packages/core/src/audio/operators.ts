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
import { defineOperator, type OperatorRegistry } from '../operators/registry';
import { base64Decode, stableStringify } from '../util/json';
import { freeSoundChannel, MAX_SOUND_BYTES, soundMime } from './files';
import {
  findSoundGenerator,
  recipeInfo,
  renderRecipe,
  SOUND_GENERATORS,
  SOUND_GROUPS,
  type SoundGenerator,
} from './generators';
import { searchSounds, soundParams } from './library';
import { measureLoudness, type LoudnessReport } from './loudness';
import { isWav, readWav, wavInfo } from './wav';

/*
 * The operators of sound: what can be made (sound.library), making and importing sounds, placing them in
 * the film.
 */

/** Most places one call of sound.place puts a sound at. */
export const MAX_PLACES = 200;
/** Takes made of a generator placed at several frames: enough that no two neighbours are the same. */
const TAKES = 6;
const MAX_FRAME = 10_000_000;

const round = (v: number, digits = 2): number => Math.round(v * 10 ** digits) / 10 ** digits;

// ------------------------------------------------------------------------------------ the library

const noGenerator = (id: string): OperatorError => {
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
function describeRecipe(sound: SoundData): Record<string, unknown> {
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
function soundOfRecipe(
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
function filmShot(doc: SceneDoc, film: FilmTimeline, ref: string | number): FilmShot {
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

const placeSchema = z.object({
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

function place(ctx: OperatorContext, p: z.infer<typeof placeSchema>): Record<string, unknown> {
  const { doc } = ctx;
  if (!!p.sound === !!p.generator)
    throw new OperatorError(
      'Give either `sound` (one of the project) or `generator` (to make one).',
      'INVALID_PARAMS',
    );
  const given = [p.frame, p.frames, p.time, p.scene_frame].filter((v) => v !== undefined).length;
  if (given > 1)
    throw new OperatorError(
      'Give only one of `frame`, `frames`, `time` and `scene_frame`.',
      'INVALID_PARAMS',
    );
  const film = filmTimeline(doc);
  const warnings: string[] = [];
  let shot = p.shot === undefined ? null : filmShot(doc, film, p.shot);

  // where: film frames from the start of the shot or of the film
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

// ------------------------------------------------------------------------------------ registration

const heardOf = (l: LoudnessReport) => ({
  loudness_lufs: round(l.integrated, 1),
  true_peak_db: round(l.true_peak, 1),
});

/** Registers the operators of sound: generated effects, music and voices, imported files, the mix (sound.*). */
export function registerSoundOperators(reg: OperatorRegistry): void {
  reg.register(
    defineOperator({
      id: 'sound.library',
      label: 'Sound Library',
      category: 'Sound',
      description:
        'Read-only: the sounds the editor can make itself (footsteps, doors, impacts, cartoon sounds, vehicles, ' +
        'water, weather, animals, people, places …). Without parameters every generator with one line; with ' +
        '`search`, `group` or `generator` also their parameters with limits and defaults. Use a generator with ' +
        'sound.place (makes and places it) or sound.generate.',
      schema: z.object({
        search: z
          .string()
          .max(200)
          .default('')
          .describe("Words for what is needed, e.g. 'wooden door creak' or 'night'"),
        group: z.enum(SOUND_GROUPS).optional().describe('Only this group'),
        generator: z.string().optional().describe("One generator by id, e.g. 'sfx.door'"),
        details: z.boolean().optional().describe('With the parameters (default: when at most 12 are listed)'),
      }),
      undo: false,
      execute(_ctx, p) {
        if (p.generator && !findSoundGenerator(p.generator)) throw noGenerator(p.generator);
        let list = p.generator ? [findSoundGenerator(p.generator)!] : searchSounds(p.search);
        if (p.group) list = list.filter((g) => g.group === p.group);
        const details = p.details ?? list.length <= 12;
        return {
          count: list.length,
          generators: list.map((g) => {
            const params = g.params.parse({}) as Record<string, unknown>;
            return {
              id: g.id,
              label: g.label,
              group: g.group,
              about: g.about,
              ...(details
                ? {
                    bus: g.bus,
                    seconds: round(g.seconds(params)),
                    loops: g.loops(params),
                    params: soundParams(g),
                  }
                : {}),
            };
          }),
          ...(details ? {} : { note: 'Parameters: ask again with `generator`, `search` or `group`.' }),
        };
      },
    }),
  );

  reg.register(
    defineOperator({
      id: 'sound.generate',
      label: 'Generate Sound',
      category: 'Sound',
      description:
        'Makes a sound from a generator (sound.library) and keeps it in the project as a recipe, without placing it. ' +
        'With `sound` that sound becomes this recipe: every strip that plays it changes. Returns its length, loudness ' +
        'and accent (the seconds to its main moment). The same recipe is not stored twice.',
      schema: z.object({
        generator: z.string().min(1).describe("Id of the generator, e.g. 'sfx.footsteps', 'ambience.rain'"),
        params: z
          .record(z.string(), z.unknown())
          .default({})
          .describe('Its parameters; what is left out has its default'),
        seed: z
          .number()
          .int()
          .min(0)
          .max(2 ** 31 - 1)
          .default(1)
          .describe('Another seed is another take of the same sound'),
        name: z.string().max(200).optional().describe('Name of the sound (default: the generator’s)'),
        sound: z
          .string()
          .optional()
          .describe('An existing sound (id or name) to change instead of adding one'),
      }),
      redoable: true,
      execute(ctx, p) {
        const g = findSoundGenerator(p.generator);
        if (!g) throw noGenerator(p.generator);
        if (p.sound) {
          const old = resolveSound(ctx.doc, p.sound);
          const recipe = { generator: g.id, params: checkSoundParams(g, p.params), seed: p.seed };
          const info = recipeInfo(recipe)!;
          if (old.source === 'FILE')
            throw new OperatorError(
              `'${old.name}' is a file, not a recipe: generate a sound of its own.`,
              'INVALID_PARAMS',
            );
          ctx.doc.updateSound(old.id, {
            recipe,
            duration: info.seconds,
            channels: info.channels,
            speech: null,
            ...(p.name ? { name: p.name } : {}),
          });
          const strips = ctx.doc.listStrips().filter((s) => s.sound === old.id).length;
          return { ...describeRecipe(ctx.doc.getSound(old.id)!), strips_changed: strips };
        }
        const { id, reused } = soundOfRecipe(ctx.doc, g, p.params, p.seed, p.name);
        return { ...describeRecipe(ctx.doc.getSound(id)!), ...(reused ? { reused: true } : {}) };
      },
    }),
  );

  reg.register(
    defineOperator({
      id: 'sound.import',
      label: 'Import Sound',
      category: 'Sound',
      description:
        'Stores a sound file in the project. WAV is read here (length, rate, channels, loudness); for MP3, Ogg, ' +
        'Opus, FLAC and M4A the caller says how long it is (`seconds`), and the bytes are decoded when the film is ' +
        'played or exported. Place it with sound.place.',
      schema: z.object({
        data_base64: z
          .string()
          .min(1)
          .describe('File contents, base64 encoded (a data: URI prefix is accepted)'),
        name: z.string().max(200).default('Sound').describe('Name of the sound'),
        credit: z
          .string()
          .max(2000)
          .default('')
          .describe('Author, source and licence; listed in the film’s credits'),
        seconds: z
          .number()
          .positive()
          .max(100_000)
          .optional()
          .describe('Its length, for formats other than WAV'),
        sample_rate: z
          .number()
          .int()
          .min(1000)
          .max(768_000)
          .optional()
          .describe('Its sample rate, for formats other than WAV (default 48000)'),
        channels: z
          .number()
          .int()
          .min(1)
          .max(32)
          .optional()
          .describe('Its channels, for formats other than WAV (default 2)'),
      }),
      execute(ctx, p) {
        const bytes = base64Decode(p.data_base64);
        if (bytes.length > MAX_SOUND_BYTES)
          throw new OperatorError(
            `The file has ${round(bytes.length / 1048576, 1)} MB, more than the ${MAX_SOUND_BYTES / 1048576} MB a project takes: ` +
              'store it as Ogg, MP3 or FLAC, or cut it.',
            'INVALID_PARAMS',
          );
        const mime = soundMime(bytes);
        if (!mime)
          throw new OperatorError(
            'This is no sound file the editor knows (WAV, MP3, Ogg, Opus, FLAC, M4A, AAC, WebM).',
            'INVALID_PARAMS',
          );
        let about = {
          duration: p.seconds ?? 0,
          sample_rate: p.sample_rate ?? 48000,
          channels: p.channels ?? 2,
        };
        let heard: LoudnessReport | null = null;
        if (mime === 'audio/wav') {
          try {
            const info = wavInfo(bytes);
            if (!info.frames) throw new Error('it holds no samples');
            about = { duration: info.frames / info.rate, sample_rate: info.rate, channels: info.channels };
            heard = measureLoudness(readWav(bytes));
          } catch (e) {
            throw new OperatorError(
              `The WAV file cannot be read: ${e instanceof Error ? e.message : String(e)}`,
              'INVALID_PARAMS',
            );
          }
        } else if (!p.seconds)
          throw new OperatorError(
            `Only WAV files are measured here: say with \`seconds\` how long this ${mime} file lasts (and its sample_rate and channels), or convert it to WAV.`,
            'INVALID_PARAMS',
          );
        const id = ctx.doc.addSound(
          { name: p.name || 'Sound', source: 'FILE', mime, credit: p.credit, ...about },
          bytes,
        );
        return {
          sound: id,
          name: p.name || 'Sound',
          mime,
          seconds: round(about.duration, 3),
          sample_rate: about.sample_rate,
          channels: about.channels,
          bytes: bytes.length,
          ...(heard ? heardOf(heard) : {}),
          ...(heard && heard.integrated <= -70 ? { warnings: ['The file is silent.'] } : {}),
          ...(p.credit
            ? {}
            : { note: 'No credit was given: the film’s credits cannot name its author or licence.' }),
        };
      },
    }),
  );

  reg.register(
    defineOperator({
      id: 'sound.place',
      label: 'Place Sound',
      category: 'Sound',
      description:
        'Puts a sound into the film as a strip: one of the project, or a generator’s, made on the way. With `shot` ' +
        'it moves with that shot. `align: ACCENT` puts the main moment of the sound (slam, impact, peak) on the ' +
        'frame. Ambience loops to the end of its shot or of the film and fades at its ends. Returns the strips with ' +
        'their film frames, timecodes and channels.',
      schema: placeSchema,
      redoable: true,
      execute: place,
    }),
  );

  reg.register(
    defineOperator({
      id: 'sound.remove_unused',
      label: 'Remove Unused Sounds',
      category: 'Sound',
      description: 'Removes the sounds no strip plays from the project and says which.',
      schema: z.object({
        files: z
          .boolean()
          .default(true)
          .describe('Also imported files; off: only sounds of generators, which can be made again'),
      }),
      execute(ctx, p) {
        const used = new Set(ctx.doc.listStrips().map((s) => s.sound));
        const gone = ctx.doc
          .listSounds()
          .filter((s) => !used.has(s.id) && (p.files || s.source === 'RECIPE'));
        let bytes = 0;
        for (const s of gone) {
          bytes += ctx.doc.getSoundBytes(s.id)?.length ?? 0;
          ctx.doc.removeSound(s.id);
        }
        return {
          removed: gone.length,
          names: gone.slice(0, 100).map((s) => s.name),
          bytes_freed: bytes,
          kept: ctx.doc.listSounds().length,
        };
      },
    }),
  );
}
