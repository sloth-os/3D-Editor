import { z } from 'zod';
import type { SpeechData, StripData } from '../../doc/film-types';
import type { SceneDoc } from '../../doc/scene-doc';
import { savedUses } from '../../film/other-cuts';
import { filmTimecode, filmTimeline } from '../../film/timeline';
import { OperatorError, type OperatorContext } from '../../operators/context';
import { defineOperator, type OperatorRegistry } from '../../operators/registry';
import { base64Decode } from '../../util/json';
import { MAX_SOUND_BYTES, soundMime } from '../files';
import { placeSound, PLACE_SCHEMA, resolveSound, round } from '../placing';
import { readWav, writeWav } from '../wav';
import { heardSeconds, overPicture, speechBegins, timeForLine, voiceLines, type VoiceLine } from './lines';
import { madeVoiceOf } from './made-line';
import { mannerOfWords } from './saying';
import { followingVoice, type Followed } from './take-follow';
import { NoTakeError, readyTake, takeNotes } from './takes';
import { SPOKEN_LEVEL } from './voices';

/*
 * The operators of recorded voices: what every line of the script is said by (sound.lines), a recording laid
 * onto a line (sound.take), and its takes chosen, cut, moved and removed (sound.take_set). A line has one
 * strip: which sound it plays changes, its place, level and room stay.
 */

/** Most lines `sound.lines` answers with. */
const MOST_LISTED = 400;

const sceneParam = z.string().min(1).max(20).describe('Number of the scene in the script');
const lineParam = z
  .number()
  .int()
  .min(1)
  .max(10_000)
  .describe('Which line of the scene, from 1 (sound.lines)');

function lineOf(doc: SceneDoc, scene: string, line: number): VoiceLine {
  const { lines } = voiceLines(doc);
  if (!lines.length)
    throw new OperatorError('The film’s script has no lines: film.script_set writes it.', 'NOT_FOUND');
  const number = scene.trim().toUpperCase();
  const own = lines.filter((l) => l.scene.toUpperCase() === number);
  if (!own.length)
    throw new OperatorError(
      `Nobody speaks in a scene ${scene}. Scenes with lines: ${[...new Set(lines.map((l) => l.scene))].join(', ')}.`,
      'NOT_FOUND',
    );
  const found = own.find((l) => l.line === line);
  if (!found)
    throw new OperatorError(
      `Scene ${own[0].scene} has ${own.length} lines: there is no line ${line}.`,
      'NOT_FOUND',
    );
  return found;
}

const short = (text: string, letters = 46): string =>
  text.length > letters ? `${text.slice(0, letters - 2).trimEnd()}…` : text;

/** Puts a sound of the project into a line's strip, its first word where that of the line is. */
export function sayWith(ctx: OperatorContext, l: VoiceLine, sound: string, shift: number): string | null {
  const { doc } = ctx;
  const film = filmTimeline(doc);
  const s = doc.getSound(sound)!;
  const begin = s.take?.from ?? 0;
  // the made voice breathes in for 0.03 s before it speaks: a first take begins where it would
  const words = l.strip?.speech ?? (l.place ? l.place.start + 0.03 * film.fps : null);
  if (words === null) return null;
  const start = words + shift * film.fps - (speechBegins(s) - begin) * film.fps;
  const heard: Partial<StripData> = {
    sound,
    name: s.name,
    offset: begin,
    frame_length: s.take ? round(heardSeconds(s) * film.fps, 4) : 0,
    speed: 1,
    loop: false,
  };
  if (l.strip) {
    const strip = doc.getStrip(l.strip.id)!;
    const from = l.strip.start - strip.frame_start;
    doc.updateStrip(strip.id, { ...heard, frame_start: round(start - from, 4) });
    return strip.id;
  }
  const shot = film.shots.find((x) => x.shot.id === l.place!.shot);
  const placed = placeSound(
    ctx,
    PLACE_SCHEMA.parse({
      ...(shot ? { shot: shot.shot.id } : {}),
      frame: round(start - (shot?.start ?? 0), 4),
      sound,
      bus: 'DIALOGUE',
      gain_db: 0,
      offset: begin,
      length: heard.frame_length,
    }),
  ) as { strips: { strip: string }[] };
  return placed.strips[0].strip;
}

/** What is said of a line after a change. */
function told(
  doc: SceneDoc,
  scene: string,
  line: number,
  followed: Followed | null,
): Record<string, unknown> {
  const film = filmTimeline(doc);
  const l = lineOf(doc, scene, line);
  const { fps } = film;
  const over = overPicture(l, fps);
  const warnings = [...(followed?.warnings ?? [])];
  if (!l.place)
    warnings.push(`Scene ${scene} has no shots yet: the take is heard once it has (sound.speak_script).`);
  const time = timeForLine(l, film);
  if (time)
    warnings.push(
      `The line goes on ${round(over!)} s after its picture: film.shot_time {shot: "${time.shot}", by: ${time.by}, at: ${time.at}} gives it the time, or it lies over the next shot.`,
    );
  if (l.strip && l.until?.next !== null && l.until && l.strip.length > l.until.next! + 0.1 * fps)
    warnings.push(
      `It is still heard ${round((l.strip.length - l.until.next!) / fps)} s after the next line begins.`,
    );
  return {
    scene: l.scene,
    line: l.line,
    speaker: l.speaker,
    text: l.text,
    voice: l.voice,
    take: l.take,
    takes: l.takes.map((t) => ({ take: t.number, sound: t.sound, seconds: round(t.seconds) })),
    strip: l.strip?.id ?? null,
    ...(l.strip
      ? {
          film_frame: round(l.strip.start),
          first_word_at: round(l.strip.speech),
          timecode: filmTimecode(l.strip.start, fps),
          frames: round(l.strip.length),
          seconds: round(l.strip.length / fps),
          longer_than_picture: over === null ? null : round(over),
        }
      : {}),
    fps,
    ...(followed
      ? {
          mouth: followed.mouth,
          subtitles: followed.subtitles,
          ...(followed.acting_to_do
            ? { acting_to_do: `film.perform {scene: "${l.scene}"} fits the gestures and answers to it` }
            : {}),
        }
      : {}),
    ...(warnings.length ? { warnings } : {}),
  };
}

const withNotes = (r: Record<string, unknown>, notes: readonly string[]): Record<string, unknown> => {
  const all = [...notes, ...((r.warnings as string[] | undefined) ?? [])];
  return all.length ? { ...r, warnings: all } : r;
};

// ------------------------------------------------------------------------------------ registration

/** Registers the operators of recorded voices (sound.lines, sound.take, sound.take_set). */
export function registerTakeOperators(reg: OperatorRegistry): void {
  reg.register(
    defineOperator({
      id: 'sound.lines',
      label: 'Lines and Their Voices',
      category: 'Sound',
      description:
        'Lists the lines of the script in the order of the film with what says them: nothing yet, the made voice, or a ' +
        'recorded take, and all their takes. Tells where each is heard, how long its picture lasts and by what name a ' +
        'recording of it is found. Changes nothing.',
      schema: z.object({
        scene: sceneParam.optional().describe('Only this scene, by its number'),
        role: z.string().max(100).optional().describe('Only the lines of this role'),
        voice: z
          .array(z.enum(['NOTHING', 'VOICE', 'TAKE']))
          .min(1)
          .max(3)
          .optional()
          .describe('Only lines said by NOTHING, by the made VOICE, or by a recorded TAKE'),
      }),
      execute(ctx, p) {
        const film = filmTimeline(ctx.doc);
        const { fps } = film;
        const { lines, lost } = voiceLines(ctx.doc, { film });
        const role = p.role?.trim().toUpperCase();
        const scene = p.scene?.trim().toUpperCase();
        const mine = lines.filter(
          (l) => (!scene || l.scene.toUpperCase() === scene) && (!role || l.speaker.toUpperCase() === role),
        );
        const listed = mine.filter((l) => !p.voice || p.voice.includes(l.voice));
        const count = (v: VoiceLine['voice']) => mine.filter((l) => l.voice === v).length;
        return {
          lines: listed.slice(0, MOST_LISTED).map((l) => ({
            scene: l.scene,
            line: l.line,
            speaker: l.speaker,
            text: l.text,
            ...(l.how ? { how: l.how } : {}),
            ...(l.off ? { off: true } : {}),
            voice: l.voice,
            ...(l.take ? { take: l.take } : {}),
            ...(l.takes.length
              ? {
                  takes: l.takes.map((t) => ({
                    take: t.number,
                    sound: t.sound,
                    seconds: round(t.seconds),
                    ...(t.says ? { says_instead: t.says } : {}),
                  })),
                }
              : {}),
            ...(l.strip || l.place
              ? {
                  film_frame: round(l.strip?.start ?? l.place!.start),
                  timecode: filmTimecode(l.strip?.start ?? l.place!.start, fps),
                  seconds: round((l.strip?.length ?? l.place!.length) / fps),
                  picture_seconds: l.until ? round(l.until.shot / fps) : null,
                }
              : { no_shots: true }),
          })),
          count: mine.length,
          nothing: count('NOTHING'),
          voices: count('VOICE'),
          takes: count('TAKE'),
          speakers: [...new Set(lines.map((l) => l.speaker))],
          fps,
          ...(listed.length > MOST_LISTED
            ? { warnings: [`Only the first ${MOST_LISTED} are listed: ask scene by scene.`] }
            : {}),
          ...(lost.length
            ? {
                without_line: lost.slice(0, 50).map((s) => ({ sound: s.id, says: s.speech?.text ?? s.name })),
              }
            : {}),
        };
      },
    }),
  );

  reg.register(
    defineOperator({
      id: 'sound.take',
      label: 'Put a Recording on a Line',
      category: 'Sound',
      description:
        'Makes a recording the voice of a line of the script: finds where in it the line is said, takes the rumble ' +
        'under it away, brings it to the loudness of the film’s other voices, finds its words and mouth shapes, and has ' +
        'the line’s strip play it, its first word where that of the line was. The mouth and the subtitles of the line ' +
        'go along. Every call adds a take; the made voice stays in the project (sound.take_set takes it back).',
      schema: z.object({
        scene: sceneParam,
        line: lineParam,
        data_base64: z
          .string()
          .min(1)
          .optional()
          .describe('The recording: a WAV file, base64 encoded (a data: URI prefix is accepted)'),
        sound: z
          .string()
          .min(1)
          .optional()
          .describe('Or a WAV file of the project, by id or name; it stays as it is, the take is a copy'),
        from: z
          .number()
          .min(0)
          .max(300)
          .optional()
          .describe(
            'Seconds of the recording at which the take begins (default: found, just before the first word)',
          ),
        to: z
          .number()
          .min(0)
          .max(300)
          .optional()
          .describe('Seconds at which it ends (default: just after the last word)'),
        shift: z
          .number()
          .min(-10)
          .max(10)
          .default(0)
          .describe('Seconds its first word comes later than the line has it (negative: earlier)'),
        level: z
          .enum(['VOICES', 'AS_IT_IS'])
          .default('VOICES')
          .describe('VOICES: as loud as the made voices, a whisper or a shout by the script’s brackets'),
        high_pass: z.boolean().default(true).describe('Takes the rumble below a voice away'),
        use: z.boolean().default(true).describe('Off: it is only kept, the line sounds as before'),
        credit: z.string().max(2000).default('').describe('Who speaks; listed in the film’s credits'),
      }),
      execute(ctx, p) {
        const { doc } = ctx;
        if ((p.data_base64 === undefined) === (p.sound === undefined))
          throw new OperatorError(
            'Give the recording: either `data_base64` (a WAV file) or `sound` (one of the project).',
            'INVALID_PARAMS',
          );
        const l = lineOf(doc, p.scene, p.line);
        const file = p.sound === undefined ? null : resolveSound(doc, p.sound);
        if (file?.recipe)
          throw new OperatorError(
            `'${file.name}' is made by a generator, not recorded: sound.speak and sound.speak_script speak lines.`,
            'INVALID_PARAMS',
          );
        const bytes = file ? doc.getSoundBytes(file.id) : base64Decode(p.data_base64!);
        if (!bytes?.length) throw new OperatorError('The recording is empty.', 'INVALID_PARAMS');
        if (bytes.length > MAX_SOUND_BYTES)
          throw new OperatorError(
            `The recording has ${round(bytes.length / 1048576, 1)} MB; at most ${MAX_SOUND_BYTES / 1048576} MB are read: cut it to the line.`,
            'INVALID_PARAMS',
          );
        const mime = soundMime(bytes);
        if (mime !== 'audio/wav')
          throw new OperatorError(
            `The recording is ${mime ?? 'no sound file the editor knows'}: takes are made from WAV files. media_import {scene, line} converts others.`,
            'INVALID_PARAMS',
          );
        const speech = { speaker: l.speaker, text: l.text };
        let ready;
        try {
          ready = readyTake(readWav(bytes), {
            text: l.text,
            level: p.level === 'VOICES' ? SPOKEN_LEVEL[mannerOfWords(l.how).delivery] : null,
            high_pass: p.high_pass,
            from: p.from,
            to: p.to,
          });
        } catch (e) {
          if (e instanceof NoTakeError) throw new OperatorError(e.message, 'INVALID_PARAMS');
          throw new OperatorError(
            `The WAV file cannot be read: ${e instanceof Error ? e.message : String(e)}`,
            'INVALID_PARAMS',
          );
        }
        const number = Math.max(0, ...l.takes.map((t) => t.number)) + 1;
        const data = writeWav(ready.sound, 'S16');
        const spoken: SpeechData = { ...speech, cues: ready.cues, words: ready.words };
        const id = doc.addSound(
          {
            name: `${l.speaker}: ${short(l.text)} (take ${number})`,
            source: 'FILE',
            mime: 'audio/wav',
            duration: ready.sound.channels[0].length / ready.sound.rate,
            sample_rate: ready.sound.rate,
            channels: 1,
            credit: p.credit,
            speech: spoken,
            take: {
              scene: l.scene,
              line: l.line,
              number,
              from: ready.from,
              to: ready.to,
              said: ready.said,
              ...(ready.clipped > 2 ? { clipped: true } : {}),
            },
          },
          data,
        );
        const followed = p.use ? followingVoice(doc, l, () => sayWith(ctx, l, id, p.shift)) : null;
        return withNotes(
          {
            sound: id,
            added: number,
            ...told(doc, l.scene, l.line, followed),
            gain_db: round(ready.gain_db, 1),
            loudness_lufs: round(ready.loudness, 1),
            above_room_db: round(ready.above_room, 0),
            fit: ready.fit,
            bytes: data.length,
          },
          takeNotes(ready),
        );
      },
    }),
  );

  reg.register(
    defineOperator({
      id: 'sound.take_set',
      label: 'Choose or Change a Take',
      category: 'Sound',
      description:
        'What says a line of the script: chooses one of its takes or the made voice again, sets where a take begins and ' +
        'ends, moves the line earlier or later against the picture, or removes a take. Mouth and subtitles go along.',
      redoable: true,
      schema: z.object({
        scene: sceneParam,
        line: lineParam,
        take: z
          .union([z.number().int().min(1).max(100_000), z.literal('MADE')])
          .optional()
          .describe('The take by its number, or MADE: the made voice. Default: the one that is heard'),
        use: z.boolean().default(true).describe('Off: `take` is cut without being chosen'),
        from: z
          .number()
          .min(0)
          .max(300)
          .optional()
          .describe(
            'Seconds of the take’s sound at which it begins to be heard; the words stay where they are',
          ),
        to: z.number().min(0).max(300).optional().describe('Seconds of the take’s sound at which it ends'),
        move_by: z
          .number()
          .min(-60)
          .max(60)
          .optional()
          .describe('Seconds the line comes later in the film (negative: earlier)'),
        gain_db: z
          .number()
          .min(-60)
          .max(24)
          .optional()
          .describe('Level of the line; 0 is that of the others'),
        remove: z
          .boolean()
          .default(false)
          .describe('Removes the take; if it was heard, the newest other one is, else the made voice'),
      }),
      execute(ctx, p) {
        const { doc } = ctx;
        const l = lineOf(doc, p.scene, p.line);
        const refuse = (message: string, code: 'INVALID_PARAMS' | 'NOT_FOUND' = 'INVALID_PARAMS'): never => {
          throw new OperatorError(message, code);
        };
        const number = p.take ?? l.take ?? undefined;
        const take = typeof number === 'number' ? l.takes.find((t) => t.number === number) : undefined;
        if (typeof number === 'number' && !take)
          refuse(
            l.takes.length
              ? `The line has no take ${number}; it has ${l.takes.map((t) => t.number).join(', ')}.`
              : 'The line has no takes yet: sound.take adds a recording.',
            'NOT_FOUND',
          );
        const ends = p.from !== undefined || p.to !== undefined;
        if ((ends || p.remove) && !take)
          refuse(`${p.remove ? '`remove` takes' : '`from` and `to` cut'} a take: say which one.`);
        if (p.remove && ends) refuse('Either cut the take or remove it.');
        const cuts = p.remove ? savedUses(doc).get(take!.sound) : undefined;
        if (cuts)
          refuse(
            `Take ${take!.number} is heard in the cut ${cuts.join(' and ')}, which is put aside: change it there first (film.cut_use), or let the cut go (film.cut_remove).`,
          );
        if (!p.remove && p.take === undefined && !ends && p.move_by === undefined && p.gain_db === undefined)
          refuse('Say what to change: `take`, `from`, `to`, `move_by`, `gain_db` or `remove`.');

        if (ends) {
          const sound = doc.getSound(take!.sound)!;
          const from = Math.max(0, p.from ?? sound.take!.from);
          const to = Math.min(sound.duration, p.to ?? sound.take!.to);
          if (to - from < 0.05)
            refuse(
              `Nothing is left between ${round(from)} s and ${round(to)} s of its ${round(sound.duration)} s.`,
            );
          doc.updateSound(sound.id, { take: { ...sound.take!, from: round(from, 4), to: round(to, 4) } });
        }
        let sound: string | null = take?.sound ?? l.strip?.sound ?? null;
        if (number === 'MADE') sound = madeVoiceOf(doc, l);
        const heard = !!take && l.strip?.sound === take.sound;
        if (p.remove) {
          const rest = l.takes.filter((t) => t !== take);
          sound = heard ? (rest[rest.length - 1]?.sound ?? l.made) : (l.strip?.sound ?? null);
        }
        // a take that is not heard can be cut or removed without a change in the film
        const chosen = heard || number === 'MADE' || (p.use && !p.remove && p.take !== undefined);
        if (!chosen && !p.remove) sound = l.strip?.sound ?? null;
        const changes = chosen || p.move_by !== undefined || p.gain_db !== undefined;
        if (changes && !l.strip && !l.place)
          refuse(`Scene ${l.scene} has no shots yet: film.shots_from_script makes them.`, 'NOT_FOUND');
        if (changes && !l.strip && !sound) refuse('The line has no voice yet: nothing to move.', 'NOT_FOUND');
        const followed = !changes
          ? null
          : followingVoice(doc, l, () => {
              if (!sound) {
                if (l.strip) doc.removeStrip(l.strip.id);
                return null;
              }
              const strip = sayWith(ctx, l, sound, p.move_by ?? 0);
              if (strip && p.gain_db !== undefined) doc.updateStrip(strip, { gain_db: p.gain_db });
              return strip;
            });
        if (p.remove) doc.removeSound(take!.sound);
        return { ...(p.remove ? { removed: take!.number } : {}), ...told(doc, l.scene, l.line, followed) };
      },
    }),
  );
}
