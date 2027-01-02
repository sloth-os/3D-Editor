import { z } from 'zod';
import type { SpeechData, StripData, VoiceSettings } from '../../doc/film-types';
import type { SceneDoc } from '../../doc/scene-doc';
import { filmBreakdown } from '../../film/breakdown';
import { sceneChanges } from '../../film/script-changes';
import { scriptLinePlaces, unheardLines } from '../../film/script-lines';
import { filmStrips, filmTimecode, filmTimeline, stripStart, type FilmTimeline } from '../../film/timeline';
import { OperatorError, type OperatorContext } from '../../operators/context';
import { suggestNames } from '../../operators/params-check';
import { defineOperator, type OperatorRegistry } from '../../operators/registry';
import { checkSoundParams, placeSound, PLACE_SCHEMA, resolveSound, round, whereOf } from '../placing';
import { isWav, readWav, wavInfo } from '../wav';
import { alignLine, LONGEST_ALIGNED } from './align';
import { DELIVERIES, FEELINGS } from './feelings';
import { lineSpace } from './line-space';
import { voiceLines } from './lines';
import { keepSpoken, soundOfLine, titleOf, voicesOfScript } from './made-line';
import { noiseCues, VOICE_NOISES } from './noises';
import { FELT, lineOptions, mannerOfWords, tongueOf } from './saying';
import { planLine, type LineOptions } from './speak';
import { registerTakeOperators, sayWith } from './take-operators';
import { SPEECH_LETTERS } from './text';
import { VOICE_NAMES, VOICE_SOUND, VOICES } from './voices';

/*
 * The operators of voices: a line spoken into the film (sound.speak), all lines of the script
 * (sound.speak_script), and the words of a recording found in it (sound.align).
 */

/** Most lines one call of sound.speak_script speaks. */
export const MAX_SPOKEN_LINES = 400;

// ------------------------------------------------------------------------------------ how it is said

const voiceSchema = z
  .union([
    z.enum(VOICE_NAMES),
    z.strictObject({
      like: z.enum(VOICE_NAMES).optional().describe('A ready voice the other fields change'),
      style: z
        .enum(['SPEECH', 'BABBLE'])
        .optional()
        .describe('SPEECH says the words, BABBLE a made-up tongue'),
      pitch: z.number().min(50).max(600).optional().describe('Hertz: 115 a man, 200 a woman, 250 a child'),
      size: z.number().min(0.4).max(1.6).optional().describe('Of the vocal tract: 1 a man, 0.8 a child'),
      rate: z.number().min(60).max(400).optional().describe('Words a minute'),
      breath: z.number().min(0).max(1).optional().describe('0 clear … 1 breathy'),
      expression: z.number().min(0).max(1).optional().describe('0 even … 1 lively'),
      rough: z.number().min(0).max(1).optional().describe('0 smooth … 1 hoarse'),
    }),
  ])
  .optional()
  .describe(
    `A ready voice (${VOICE_NAMES.join(', ')}) or its settings; default: the role's voice in the cast (film.role). ` +
      'Settings change the voice of the role for this line only',
  );

/** Who speaks: the role of the cast, or a voice alone. */
function speakerOf(
  doc: SceneDoc,
  role: string | undefined,
  voice: z.infer<typeof voiceSchema>,
  warnings: string[],
): { name: string; voice: VoiceSettings } {
  const { cast } = doc.getFilm();
  const name = (role ?? '')
    .replace(/\([^)]*\)/g, '')
    .trim()
    .toUpperCase();
  const known = name ? cast.find((r) => r.name.toUpperCase() === name) : undefined;
  if (name && !known && voice === undefined) {
    const near = suggestNames(
      name,
      cast.map((r) => r.name),
    );
    throw new OperatorError(
      `The cast has no ${name}` +
        (near.length
          ? `. Did you mean ${near.join(' or ')}?`
          : cast.length
            ? `; it has ${cast.map((r) => r.name).join(', ')}.`
            : ' (it is empty).') +
        ' Add the role with film.role, or give a `voice`.',
      'NOT_FOUND',
    );
  }
  const base: VoiceSettings = known?.voice ?? VOICES.WOMAN;
  if (voice === undefined) return { name, voice: base };
  if (typeof voice === 'string') return { name, voice: VOICES[voice] };
  const { like, ...own } = voice;
  if (!like && !known && Object.keys(own).length < 3)
    warnings.push(
      'The voice has only a few settings: the rest is a woman’s. `like` names another to start from.',
    );
  return { name, voice: { ...(like ? VOICES[like] : base), ...own } };
}

/** The pace at which a line lasts `seconds`, between half and twice as fast as the voice speaks. */
function fitted(o: LineOptions, seconds: number): LineOptions {
  let line = o;
  for (let i = 0; i < 6; i++) {
    const rate = Math.max(
      60,
      Math.min(400, o.rate * 2, Math.max(o.rate / 2, line.rate * (planLine(line).seconds / seconds))),
    );
    line = { ...line, rate: Math.round(rate * 10) / 10 };
  }
  return line;
}

// ------------------------------------------------------------------------------------ sound.speak

const feelingSchema = z.enum(FEELINGS);
const deliverySchema = z.enum(DELIVERIES);

const speakSchema = z.object({
  text: z
    .string()
    .max(SPEECH_LETTERS)
    .default('')
    .describe(
      'What is said, in English (other languages with a BABBLE voice). Punctuation makes pauses and melody: ' +
        '? ! … — ; *this word* is stressed; what stands in brackets is not said',
    ),
  noise: z
    .enum(VOICE_NOISES)
    .optional()
    .describe('Instead of `text`: a sigh, a laugh, “hm?” … in the same voice'),
  role: z
    .string()
    .max(100)
    .optional()
    .describe('Who says it: a role of the cast (film.role), with its voice'),
  voice: voiceSchema,
  emotion: feelingSchema.default('NEUTRAL').describe('How it is said'),
  strength: z
    .number()
    .min(0)
    .max(1)
    .default(0.6)
    .describe('How strongly it is felt; of a noise: how much of it'),
  delivery: deliverySchema
    .default('NORMAL')
    .describe('SOFT close and quiet, WHISPER without voice, SHOUT across a distance'),
  seconds: z
    .number()
    .min(0.2)
    .max(120)
    .optional()
    .describe('The line lasts this long: it is spoken up to twice as fast or slow for it'),
  shot: PLACE_SCHEMA.shape.shot,
  frame: PLACE_SCHEMA.shape.frame.describe(
    'Film frame its first word begins at (default 0), counted from the shot’s first frame when `shot` is given',
  ),
  time: PLACE_SCHEMA.shape.time,
  scene_frame: PLACE_SCHEMA.shape.scene_frame,
  after: z
    .string()
    .optional()
    .describe('Instead of a frame: right after this strip (id or name), e.g. the line it answers'),
  pause: z
    .number()
    .min(-10)
    .max(60)
    .default(0.35)
    .describe('With `after`: seconds between the two; negative: it falls into the other’s word'),
  place: z.boolean().default(true).describe('Off: only makes the sound; sound.place puts it somewhere'),
  seed: PLACE_SCHEMA.shape.seed,
  gain_db: z.number().min(-60).max(24).default(0).describe('Level; 0 is right next to the other sounds'),
  pan: PLACE_SCHEMA.shape.pan,
  channel: PLACE_SCHEMA.shape.channel,
  name: z.string().max(200).optional().describe('Name of the sound (default: speaker and words)'),
});

/** A strip of the film by id or name, with its place. */
function stripNamed(doc: SceneDoc, film: FilmTimeline, ref: string) {
  const all = filmStrips(doc, film, { muted: true });
  const found = all.filter((s) => s.strip.id === ref);
  const named = found.length ? found : all.filter((s) => s.strip.name === ref);
  if (named.length === 1) return named[0];
  throw new OperatorError(
    named.length
      ? `${named.length} strips are named '${ref}': give the id (${named.map((s) => s.strip.id).join(', ')}).`
      : `The film has no strip '${ref}'. The last ones: ${
          all
            .slice(-6)
            .map((s) => `${s.strip.name} (${s.strip.id})`)
            .join(', ') || 'none'
        }.`,
    named.length ? 'INVALID_PARAMS' : 'NOT_FOUND',
  );
}

/** Lines that are heard while this one is. */
function overlapping(doc: SceneDoc, film: FilmTimeline, strip: string): string[] {
  const all = filmStrips(doc, film).filter((s) => s.strip.type === 'SOUND' && s.strip.bus === 'DIALOGUE');
  const own = all.find((s) => s.strip.id === strip);
  if (!own) return [];
  const slack = film.fps * 0.15;
  return all
    .filter(
      (s) => s !== own && s.start < own.start + own.length - slack && s.start + s.length > own.start + slack,
    )
    .map((s) => s.strip.name);
}

/** What the caller may want to act on: the words with their film frames. */
const wordFrames = (speech: SpeechData, start: number, fps: number) =>
  speech.words
    .slice(0, 80)
    .map((w) => ({ word: w.text, from: round(start + w.start * fps, 1), to: round(start + w.end * fps, 1) }));

function speak(ctx: OperatorContext, p: z.infer<typeof speakSchema>): Record<string, unknown> {
  const { doc } = ctx;
  const warnings: string[] = [];
  if (!!p.text.trim() === !!p.noise)
    throw new OperatorError(
      'Give either `text` (what is said) or `noise` (a sigh, a laugh …).',
      'INVALID_PARAMS',
    );
  const film = filmTimeline(doc);
  let where: Pick<z.infer<typeof PLACE_SCHEMA>, 'shot' | 'frame' | 'time' | 'scene_frame'> = {
    shot: p.shot,
    frame: p.frame,
    time: p.time,
    scene_frame: p.scene_frame,
  };
  if (p.after !== undefined) {
    if ([p.shot, p.frame, p.time, p.scene_frame].some((v) => v !== undefined))
      throw new OperatorError('Give either `after` or a shot and frame, not both.', 'INVALID_PARAMS');
    const before = stripNamed(doc, film, p.after);
    if (before.length === Infinity)
      throw new OperatorError(
        `'${before.strip.name}' goes round without an end: give a frame.`,
        'INVALID_PARAMS',
      );
    where = placeAt(film, before.start + before.length + p.pause * film.fps, before.strip.shot);
  }
  // a place that is not there is refused before anything is made
  whereOf(doc, film, where);
  const who = speakerOf(doc, p.role, p.voice, warnings);
  let made: { id: string; speech: SpeechData; seconds: number };
  let rate = who.voice.rate;
  if (p.noise) {
    const params = checkSoundParams(VOICE_SOUND, {
      kind: p.noise,
      pitch: who.voice.pitch,
      size: who.voice.size,
      breath: who.voice.breath,
      rough: who.voice.rough ?? 0,
      strength: p.strength,
    });
    const speech = { speaker: who.name, text: '', cues: noiseCues(p.noise, p.strength), words: [] };
    const title = p.name ?? titleOf(who.name, `(${p.noise.toLowerCase()})`);
    made = { ...keepSpoken(doc, { generator: VOICE_SOUND.id, params, seed: p.seed }, speech, title), speech };
  } else {
    let o = lineOptions(p.text, who.voice, {
      feeling: p.emotion,
      strength: p.strength,
      delivery: p.delivery,
      tongue: tongueOf(who.name),
    });
    if (p.seconds) {
      o = fitted(o, p.seconds);
      const real = planLine(o).seconds;
      if (Math.abs(real - p.seconds) > 0.1)
        warnings.push(
          `Even at its ${real > p.seconds ? 'fastest' : 'slowest'} the line lasts ${round(real)} s.`,
        );
    }
    if (!planLine(o).words.length)
      throw new OperatorError(
        `Nothing in '${titleOf('', p.text)}' can be read aloud: the voice reads Latin letters and numbers, a BABBLE voice any text.`,
        'INVALID_PARAMS',
      );
    ({ rate } = o);
    made = soundOfLine(doc, who.name, o, p.seed, p.name);
  }
  const about = {
    sound: made.id,
    speaker: who.name || null,
    seconds: round(made.seconds, 3),
    ...(p.seconds ? { rate: round(rate, 1) } : {}),
  };
  if (!p.place)
    return {
      ...about,
      words: made.speech.words,
      ...(warnings.length ? { warnings } : {}),
    };

  const placed = placeSound(
    ctx,
    PLACE_SCHEMA.parse({
      ...where,
      sound: made.id,
      bus: 'DIALOGUE',
      gain_db: p.gain_db,
      pan: p.pan,
      ...(p.channel ? { channel: p.channel } : {}),
    }),
  ) as { strips: { strip: string; film_frame: number }[]; shot: unknown; warnings?: string[] };
  const [strip] = placed.strips;
  warnings.push(...(placed.warnings ?? []));
  const over = overlapping(doc, film, strip.strip);
  if (over.length)
    warnings.push(
      `It is heard at the same time as ${over
        .slice(0, 4)
        .map((n) => `“${n}”`)
        .join(', ')}.`,
    );
  return {
    ...about,
    ...strip,
    shot: placed.shot,
    fps: film.fps,
    words: wordFrames(made.speech, strip.film_frame, film.fps),
    ...(warnings.length ? { warnings: [...new Set(warnings)] } : {}),
  };
}

/** A film frame as shot and frame: of the shot it lies in, or of the one the neighbour hangs on. */
function placeAt(film: FilmTimeline, at: number, shot: string | null): { shot?: string; frame: number } {
  const inside = film.shots.find((s) => at >= s.start && at < s.start + s.length);
  const own = inside ?? film.shots.find((s) => s.shot.id === shot);
  return own ? { shot: own.shot.id, frame: at - own.start } : { frame: at };
}

// ------------------------------------------------------------------------------------ sound.speak_script

const scriptSchema = z.object({
  scene: z.string().optional().describe('Only this scene of the script, by its number'),
  role: z.string().optional().describe('Only the lines of this role'),
  again: z
    .boolean()
    .default(false)
    .describe(
      'Also lines that are spoken already: their strips are replaced (a voice or a word was changed)',
    ),
  emotions: z
    .array(
      z.strictObject({
        scene: z.string().describe('Number of the scene'),
        line: z.number().int().min(1).describe('Which line of the scene, from 1'),
        emotion: feelingSchema.optional(),
        strength: z.number().min(0).max(1).optional(),
        delivery: deliverySchema.optional(),
      }),
    )
    .max(MAX_SPOKEN_LINES)
    .default([])
    .describe(
      'How single lines are said. Default: as the script’s brackets say, e.g. (whispering), (scared), (shouting)',
    ),
  gap: z
    .number()
    .min(0)
    .max(5)
    .default(0.2)
    .describe('Least seconds between two lines; a line still spoken moves the next one back'),
  seed: PLACE_SCHEMA.shape.seed,
});

function speakScript(ctx: OperatorContext, p: z.infer<typeof scriptSchema>): Record<string, unknown> {
  const { doc } = ctx;
  if (!doc.getScript().trim())
    throw new OperatorError(
      'The film has no script: film.script_set writes it, sound.speak says single lines.',
      'NOT_FOUND',
    );
  const broken = filmBreakdown(doc);
  const film = filmTimeline(doc);
  const wanted = p.scene?.trim();
  if (wanted && !broken.scenes.some((s) => s.number === wanted))
    throw new OperatorError(
      `The script has no scene ${wanted}; it has ${broken.scenes.map((s) => s.number).join(', ')}.`,
      'NOT_FOUND',
    );
  const role = p.role?.trim().toUpperCase();
  const places = scriptLinePlaces(doc, film, broken.scenes).filter((l) => !wanted || l.scene === wanted);
  const chosen = places.filter((l) => !role || l.speaker === role);
  const warnings: string[] = [];
  const unheard = unheardLines(
    places,
    broken.scenes,
    film,
    (scene, speaker) => (!wanted || scene === wanted) && (!role || speaker === role),
  );
  if (!chosen.length) {
    const lines = broken.scenes.filter((s) => !wanted || s.number === wanted).flatMap((s) => s.lines);
    throw new OperatorError(
      !lines.length
        ? 'Nobody says anything there: the script has no lines of dialogue in it.'
        : role && !lines.some((l) => l.speaker === role)
          ? `${role} says nothing there; speakers: ${[...new Set(lines.map((l) => l.speaker))].join(', ')}.`
          : (unheard ??
            'The scenes with these lines have no shots in the film yet: film.shots_from_script makes them.'),
      'NOT_FOUND',
    );
  }
  if (unheard) warnings.push(unheard);
  if (chosen.length > MAX_SPOKEN_LINES)
    throw new OperatorError(
      `${chosen.length} lines are more than one call speaks (${MAX_SPOKEN_LINES}): do it scene by scene.`,
      'INVALID_PARAMS',
    );
  // whom the cast does not have speaks with a voice made from what the script says of it
  const voiceOf = voicesOfScript(doc, broken, (name) =>
    warnings.push(`${name} is not in the cast: it has a voice made up for now (film.role gives it one).`),
  );
  // whoever recorded a line is heard, whatever a made voice would say
  const recorded = new Map(
    doc.listSounds().some((x) => x.take)
      ? voiceLines(doc, { film, scenes: broken.scenes }).lines.flatMap((x) =>
          x.takes.length ? [[`${x.scene}#${x.line}`, x] as const] : [],
        )
      : [],
  );

  const spoken = filmStrips(doc, film, { muted: true }).flatMap((s) => {
    const speech = s.strip.sound ? doc.getSound(s.strip.sound)?.speech : null;
    return speech?.text ? [{ ...s, speech, used: false }] : [];
  });
  const sceneOf = new Map(broken.scenes.map((s) => [s.number, s]));
  const { fps } = film;
  const inScene = (s: { start: number; strip: { shot: string | null } }, scene: string) =>
    film.shots.some(
      (x) =>
        x.film.scene === scene &&
        (x.shot.id === s.strip.shot || (s.start >= x.start - fps && s.start < x.start + x.length + fps)),
    );
  // the same line may be said twice in a scene: each strip counts for one of them
  const voiceThere = chosen.map((l) => {
    const s = spoken.find(
      (x) => !x.used && x.speech.speaker === l.speaker && x.speech.text === l.text && inScene(x, l.scene),
    );
    if (s) s.used = true;
    return s;
  });
  /** What lines said that read otherwise since their shots were made. */
  const before = new Map(
    [...new Set(chosen.map((l) => l.scene))].flatMap((n) =>
      (sceneChanges(doc, sceneOf.get(n)!)?.parts ?? []).flatMap((x) =>
        x.what === 'LINE' && x.was !== undefined ? [[`${n}#${x.index}`, x.was] as const] : [],
      ),
    ),
  );
  /** The voice of a line in the words it had: what its shots know of it, else what its speaker says in its time. */
  const voiceBefore = (l: (typeof chosen)[number]) => {
    const was = before.get(`${l.scene}#${l.line}`);
    const now = new Set(sceneOf.get(l.scene)!.lines.map((x) => x.text));
    const old = spoken
      .filter((s) => {
        if (s.used || s.speech.speaker !== l.speaker || doc.getSound(s.strip.sound!)?.take) return false;
        return was !== undefined && s.speech.text === was
          ? inScene(s, l.scene)
          : !now.has(s.speech.text) && s.start < l.start + l.length && s.start + s.length > l.start;
      })
      .sort((a, b) => Math.abs(a.start - l.start) - Math.abs(b.start - l.start))[0];
    if (old) old.used = true;
    return old;
  };
  let busyUntil = -Infinity;
  let began = -Infinity;
  const lines = chosen.map((l, index) => {
    const scene = sceneOf.get(l.scene)!;
    const line = scene.lines[l.line];
    const there = voiceThere[index];
    const take = recorded.get(`${l.scene}#${l.line + 1}`);
    if (take?.voice === 'TAKE') {
      busyUntil = Math.max(busyUntil, take.strip!.start + take.strip!.length);
      began = take.strip!.start;
      return {
        ...about(l),
        strip: take.strip!.id,
        sound: take.strip!.sound,
        film_frame: round(take.strip!.start),
        kept: true,
        take: take.take,
      };
    }
    const own = p.emotions.find((e) => e.scene === l.scene && e.line === l.line + 1);
    const said = mannerOfWords(line.parenthetical);
    if (there && !p.again && !own) {
      busyUntil = Math.max(busyUntil, there.start + there.length);
      began = there.start;
      return {
        ...about(l),
        strip: there.strip.id,
        sound: there.strip.sound,
        film_frame: round(there.start),
        kept: true,
      };
    }
    // one line has one voice: that of its old words goes
    const old = there ? undefined : voiceBefore(l);
    if (take && !there) {
      if (old) doc.removeStrip(old.strip.id);
      const from = l.dual ? Math.max(l.start, began) : Math.max(l.start, busyUntil + p.gap * fps);
      const last = take.takes[take.takes.length - 1];
      const id = sayWith(ctx, take, last.sound, (from - l.start) / fps)!;
      const space = lineSpace(line, scene, said.delivery);
      if (space) doc.updateStrip(id, space);
      const strip = doc.getStrip(id)!;
      const at = stripStart(film, strip)!;
      began = at;
      busyUntil = Math.max(l.dual ? busyUntil : -Infinity, at + strip.frame_length);
      return {
        ...about(l),
        strip: strip.id,
        sound: last.sound,
        film_frame: round(at),
        timecode: filmTimecode(at, fps),
        frames: round(strip.frame_length),
        take: last.number,
      };
    }
    const o = lineOptions(l.text, voiceOf(l.speaker), {
      feeling: own?.emotion ?? said.feeling,
      strength: own?.strength ?? FELT,
      delivery: own?.delivery ?? said.delivery,
      tongue: tongueOf(l.speaker),
    });
    if (!planLine(o).words.length) {
      warnings.push(`'${titleOf(l.speaker, l.text)}' has no words a voice can read: it was left out.`);
      if (old) doc.removeStrip(old.strip.id);
      return { ...about(l), skipped: true };
    }
    const made = soundOfLine(doc, l.speaker, o, p.seed);
    const planned = l.start;
    const start = l.dual ? Math.max(planned, began) : Math.max(planned, busyUntil + p.gap * fps);
    const place = placeAt(film, start, l.parts[0]?.shot ?? null);
    const stood = there ?? old;
    if (stood) {
      // another voice or another word: how the strip was mixed stays
      const { room, lowpass, pan_curve, envelope, fade_in, fade_out } = stood.strip;
      doc.removeStrip(stood.strip.id);
      return finish(
        { gain_db: stood.strip.gain_db, pan: stood.strip.pan, channel: stood.strip.channel },
        {
          envelope,
          fade_in,
          fade_out,
          ...(room !== undefined ? { room } : {}),
          ...(lowpass !== undefined ? { lowpass } : {}),
          ...(pan_curve ? { pan_curve } : {}),
        },
      );
    }
    return finish({}, lineSpace(line, scene, o.delivery));

    function finish(mixed: Partial<StripData>, heard: Partial<StripData> | null) {
      const { strips } = placeSound(
        ctx,
        PLACE_SCHEMA.parse({ ...place, sound: made.id, bus: 'DIALOGUE', gain_db: 0, ...mixed }),
      ) as { strips: { strip: string; film_frame: number; timecode: string; frames: number }[] };
      const [s] = strips;
      if (heard) doc.updateStrip(s.strip, heard);
      began = s.film_frame;
      busyUntil = Math.max(l.dual ? busyUntil : -Infinity, s.film_frame + s.frames);
      return {
        ...about(l),
        strip: s.strip,
        sound: made.id,
        film_frame: s.film_frame,
        timecode: s.timecode,
        frames: s.frames,
        emotion: o.feeling,
        delivery: o.delivery,
        ...(old ? { instead_of: old.speech.text } : {}),
        ...(heard?.room ? { room: heard.room.type } : {}),
        ...(heard?.lowpass ? { lowpass: heard.lowpass } : {}),
        ...(start - planned > 1 ? { moved_by: round(start - planned) } : {}),
      };
    }
  });
  const end = film.length - film.tail;
  if (film.length && busyUntil > end + 1)
    warnings.push(
      `The last line ends ${round(busyUntil - end)} frames after the last shot: make that shot longer.`,
    );
  // lines that go on into another scene
  for (const [i, l] of lines.entries()) {
    if (!('frames' in l)) continue;
    const shots = film.shots.filter((s) => s.film.scene === l.scene);
    const last = Math.max(...shots.map((s) => s.start + s.length));
    if (i < lines.length - 1 && l.film_frame + l.frames > last + 0.3 * fps)
      warnings.push(
        `'${titleOf(l.speaker, l.text)}' goes on ${round(l.film_frame + l.frames - last)} frames after scene ${l.scene}.`,
      );
    // the line after it stays where it was heard
    const next = lines[i + 1];
    const over =
      next && 'kept' in next && !chosen[i + 1].dual ? l.film_frame + l.frames - next.film_frame : 0;
    if (over > 1)
      warnings.push(
        `'${titleOf(l.speaker, l.text)}' goes on ${round(over)} frames into '${titleOf(next.speaker, next.text)}': ` +
          'film.shot_time gives its shot time, sound.speak_script with again speaks both anew.',
      );
  }
  return {
    lines,
    spoken: lines.filter((l) => 'frames' in l).length,
    kept: lines.filter((l) => 'kept' in l).length,
    fps,
    ...(warnings.length ? { warnings: [...new Set(warnings)].slice(0, 30) } : {}),
  };
}

const about = (l: { scene: string; line: number; speaker: string; text: string }) => ({
  scene: l.scene,
  line: l.line + 1,
  speaker: l.speaker,
  text: l.text,
});

// ------------------------------------------------------------------------------------ registration

/** Registers the operators of voices (sound.speak, sound.speak_script, sound.align). */
export function registerVoiceOperators(reg: OperatorRegistry): void {
  reg.register(
    defineOperator({
      id: 'sound.speak',
      label: 'Speak a Line',
      category: 'Sound',
      description:
        'Has a line spoken by the built-in voices and puts it into the film: in the voice of a role of the cast or in ' +
        'a ready one, with a feeling, whispered or shouted; or a sigh, a laugh, a yawn (`noise`). The sound knows its ' +
        'words and mouth shapes, so film.subtitles writes it out, music ducks under it and character.lipsync moves a ' +
        'mouth to its strip. Returns the strip and the film frames of every word.',
      schema: speakSchema,
      redoable: true,
      execute: speak,
    }),
  );

  reg.register(
    defineOperator({
      id: 'sound.speak_script',
      label: 'Speak the Script',
      category: 'Sound',
      description:
        'Speaks every line of the script (or of one scene, or one role) with the voices of the cast, where the shots ' +
        'have it, and says where each one landed. How a line is said follows the script’s brackets, e.g. (whispering). ' +
        'Lines spoken already are kept, so it can be called again after the script or the shots changed; recorded takes ' +
        '(sound.take) always are.',
      schema: scriptSchema,
      execute: speakScript,
    }),
  );

  reg.register(
    defineOperator({
      id: 'sound.align',
      label: 'Fit Words to a Recording',
      category: 'Sound',
      description:
        'Finds the words of `text` in a recorded line (a WAV file of the project) by its loudness and brightness, and ' +
        'stores words and mouth shapes with the sound: for subtitles, ducking and character.lipsync. English text; ' +
        'one line or paragraph per file, at most a minute.',
      schema: z.object({
        sound: z.string().min(1).describe('The recording, by id or name (sound.import stores one)'),
        text: z.string().min(1).max(SPEECH_LETTERS).describe('What is said in it, word for word'),
        speaker: z
          .string()
          .max(100)
          .default('')
          .describe('Who says it: the role’s name as the script has it'),
      }),
      execute(ctx, p) {
        const sound = resolveSound(ctx.doc, p.sound);
        if (sound.recipe)
          throw new OperatorError(
            `'${sound.name}' is made by a generator: sound.speak makes lines with their words.`,
            'INVALID_PARAMS',
          );
        const bytes = ctx.doc.getSoundBytes(sound.id);
        if (!bytes || !isWav(bytes))
          throw new OperatorError(
            `'${sound.name}' is ${sound.mime || 'no WAV file'}: only WAV files are listened to here. Import the line as WAV.`,
            'INVALID_PARAMS',
          );
        const info = wavInfo(bytes);
        if (info.frames / info.rate > LONGEST_ALIGNED)
          throw new OperatorError(
            `'${sound.name}' lasts ${round(info.frames / info.rate)} s; at most ${LONGEST_ALIGNED} s are fitted in one go: cut it into lines.`,
            'INVALID_PARAMS',
          );
        const line = alignLine(readWav(bytes), p.text);
        if (!line)
          throw new OperatorError(
            'The words do not fit the recording: it is too short for them, or the text has no words that can be read.',
            'INVALID_PARAMS',
          );
        const speaker = p.speaker.trim().toUpperCase();
        ctx.doc.updateSound(sound.id, {
          speech: { speaker, text: p.text, cues: line.cues, words: line.words },
        });
        return {
          sound: sound.id,
          name: sound.name,
          speaker: speaker || null,
          from: round(line.start, 3),
          to: round(line.end, 3),
          words: line.words.slice(0, 120),
          cues: line.cues.length,
          fit: line.fit,
          ...(line.fit < 0.6
            ? {
                warnings: [
                  'The words fit the recording badly: check the text, and that nothing else is loud in it.',
                ],
              }
            : {}),
        };
      },
    }),
  );

  registerTakeOperators(reg);
}
