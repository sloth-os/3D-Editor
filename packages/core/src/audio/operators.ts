import { z } from 'zod';
import { playedSounds } from '../film/other-cuts';
import { OperatorError } from '../operators/context';
import { defineOperator, type OperatorRegistry } from '../operators/registry';
import { base64Decode } from '../util/json';
import { MAX_SOUND_BYTES, soundMime } from './files';
import { findSoundGenerator, recipeInfo, SOUND_GROUPS } from './generators';
import { searchSounds, soundParams } from './library';
import { measureLoudness, type LoudnessReport } from './loudness';
import {
  checkSoundParams,
  describeRecipe,
  noGenerator,
  PLACE_SCHEMA,
  placeSound,
  resolveSound,
  round,
  soundOfRecipe,
} from './placing';
import { registerMusicOperators } from './music/operators';
import { registerPictureOperators } from './picture/operators';
import { registerVoiceOperators } from './voice/operators';
import { readWav, wavInfo } from './wav';

/*
 * The operators of sound: what can be made (sound.library), making and importing sounds, placing them in
 * the film. Voices and scores have files of their own (voice/operators.ts, music/operators.ts).
 */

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
      schema: PLACE_SCHEMA,
      redoable: true,
      execute: placeSound,
    }),
  );

  reg.register(
    defineOperator({
      id: 'sound.remove_unused',
      label: 'Remove Unused Sounds',
      category: 'Sound',
      description:
        'Removes the sounds that no strip plays, in the film or in a cut put aside, from the project and says which.',
      schema: z.object({
        files: z
          .boolean()
          .default(true)
          .describe('Also imported files; off: only sounds of generators, which can be made again'),
        takes: z
          .boolean()
          .default(false)
          .describe('Also recorded takes of lines that are not the chosen one (sound.take)'),
      }),
      execute(ctx, p) {
        const used = playedSounds(ctx.doc);
        const gone = ctx.doc
          .listSounds()
          .filter((s) => !used.has(s.id) && (s.take ? p.takes : p.files || s.source === 'RECIPE'));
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

  registerVoiceOperators(reg);
  registerMusicOperators(reg);
  registerPictureOperators(reg);
}
