import { z } from 'zod';
import type { SpeechData, StripData, VoiceSettings } from '../../doc/film-types';
import type { SceneDoc } from '../../doc/scene-doc';
import { filmBreakdown, roleVoice } from '../../film/breakdown';
import { scriptLinePlaces } from '../../film/script-lines';
import { filmStrips, filmTimeline, type FilmTimeline } from '../../film/timeline';
import { OperatorError, type OperatorContext } from '../../operators/context';
import { suggestNames } from '../../operators/params-check';
import { defineOperator, type OperatorRegistry } from '../../operators/registry';
import { stableStringify } from '../../util/json';
import { recipeInfo } from '../generators';
import { checkSoundParams, placeSound, PLACE_SCHEMA, resolveSound, round, whereOf } from '../placing';
import { isWav, readWav, wavInfo } from '../wav';
import { alignLine, LONGEST_ALIGNED } from './align';
import { DELIVERIES, FEELINGS, type Delivery, type Feeling } from './feelings';
import { noiseCues, VOICE_NOISES } from './noises';
import { planLine, type LineOptions } from './speak';
import { SPEECH_LETTERS } from './text';
import { SPEECH_SOUND, VOICE_NAMES, VOICE_SOUND, VOICES } from './voices';

/*
 * The operators of voices: a line spoken into the film (sound.speak), all lines of the script
 * (sound.speak_script), and the words of a recording found in it (sound.align).
 */

/** Most lines one call of sound.speak_script speaks. */
export const MAX_SPOKEN_LINES = 400;

// ------------------------------------------------------------------------------------ how it is said

/** Words a script puts in brackets before a line, and what they mean for the voice. */
const MANNER_WORDS: readonly (readonly [RegExp, { feeling?: Feeling; delivery?: Delivery }])[] = [
  [/whisper|under (his|her|their) breath|breath(ed|ing)? the word/, { delivery: 'WHISPER' }],
  [/shout|yell|scream|call(s|ing)? (out|over)|bellow|roar/, { delivery: 'SHOUT' }],
  [/soft|quiet|low voice|murmur|mutter|mumbl/, { delivery: 'SOFT' }],
  [/plead|beg(s|ging)?\b|implor|desperate/, { feeling: 'PLEADING' }],
  [/excit|thrill|eager|breathless|amazed|astonish|in awe/, { feeling: 'EXCITED' }],
  [/happ|glad|joy|cheer|laugh|smil|grin|delight|amused|proud/, { feeling: 'HAPPY' }],
  [/sad|cry|crie|tear|weep|sob|grie|mourn|broken|disappoint|hurt/, { feeling: 'SAD' }],
  [/angr|furious|mad\b|snap|growl|annoy|irritat|stern|cold(ly)?\b/, { feeling: 'ANGRY' }],
  [/afraid|scared|fear|terrif|frighten|trembl|nervous|panick?|worried|anxious/, { feeling: 'AFRAID' }],
  [/tender|gentl|lovin|kind|warm|comfort|sooth/, { feeling: 'TENDER' }],
  [/tired|weary|exhaust|yawn|sleep|weak/, { feeling: 'TIRED' }],
];

/** What '(whispering, scared)' asks of a voice. */
export function mannerOfWords(words: string): { feeling: Feeling; delivery: Delivery } {
  const text = words.toLowerCase();
  let feeling: Feeling | undefined;
  let delivery: Delivery | undefined;
  for (const [pattern, m] of MANNER_WORDS)
    if (pattern.test(text)) {
      feeling ??= m.feeling;
      delivery ??= m.delivery;
    }
  return { feeling: feeling ?? 'NEUTRAL', delivery: delivery ?? 'NORMAL' };
}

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

const lineOptions = (
  text: string,
  v: VoiceSettings,
  how: { feeling: Feeling; strength: number; delivery: Delivery; tongue: number },
): LineOptions => ({
  text,
  style: v.style,
  pitch: v.pitch,
  size: v.size,
  rate: v.rate,
  breath: v.breath,
  expression: v.expression,
  rough: v.rough ?? 0,
  ...how,
});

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

/** The tongue of a speaker: everybody of one name babbles alike, and others differently. */
const tongueOf = (name: string): number =>
  1 + ([...name].reduce((h, c) => (Math.imul(h, 31) + c.charCodeAt(0)) >>> 0, 7) % 9999);

/** Keeps a spoken line in the project, or finds it there. */
function soundOfLine(
  doc: SceneDoc,
  speaker: string,
  o: LineOptions,
  seed: number,
  name?: string,
): { id: string; speech: SpeechData; seconds: number } {
  const recipe = { generator: SPEECH_SOUND.id, params: checkSoundParams(SPEECH_SOUND, { ...o }), seed };
  const plan = planLine(o);
  const speech: SpeechData = { speaker, text: o.text, cues: plan.cues, words: plan.words };
  return { ...keep(doc, recipe, speech, name ?? titleOf(speaker, o.text)), speech };
}

const titleOf = (speaker: string, text: string): string => {
  const short = text.replace(/\s+/g, ' ').trim();
  return `${speaker ? `${speaker}: ` : ''}${short.length > 48 ? `${short.slice(0, 46).trimEnd()}…` : short}`;
};

function keep(
  doc: SceneDoc,
  recipe: { generator: string; params: Record<string, unknown>; seed: number },
  speech: SpeechData,
  name: string,
): { id: string; seconds: number } {
  const key = stableStringify(recipe);
  const info = recipeInfo(recipe)!;
  const same = doc
    .listSounds()
    .find(
      (s) => s.recipe && s.speech && s.speech.speaker === speech.speaker && stableStringify(s.recipe) === key,
    );
  if (same) return { id: same.id, seconds: info.seconds };
  const id = doc.addSound({
    name,
    source: 'RECIPE',
    recipe,
    duration: info.seconds,
    channels: info.channels,
    speech,
  });
  return { id, seconds: info.seconds };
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
    made = { ...keep(doc, { generator: VOICE_SOUND.id, params, seed: p.seed }, speech, title), speech };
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
        line: z.number().int().min(0).describe('Which line of the scene, from 0'),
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
  if (!chosen.length) {
    const lines = broken.scenes.filter((s) => !wanted || s.number === wanted).flatMap((s) => s.lines);
    throw new OperatorError(
      !lines.length
        ? 'Nobody says anything there: the script has no lines of dialogue in it.'
        : role && !lines.some((l) => l.speaker === role)
          ? `${role} says nothing there; speakers: ${[...new Set(lines.map((l) => l.speaker))].join(', ')}.`
          : 'The scenes with these lines have no shots in the film yet: film.shots_from_script makes them.',
      'NOT_FOUND',
    );
  }
  if (chosen.length > MAX_SPOKEN_LINES)
    throw new OperatorError(
      `${chosen.length} lines are more than one call speaks (${MAX_SPOKEN_LINES}): do it scene by scene.`,
      'INVALID_PARAMS',
    );
  const { cast } = doc.getFilm();
  // whom the cast does not have speaks with a voice made from what the script says of it
  const others = new Map<string, VoiceSettings>();
  const voiceOf = (name: string): VoiceSettings => {
    const known = cast.find((r) => r.name.toUpperCase() === name);
    if (known) return known.voice;
    let v = others.get(name);
    if (!v) {
      const about = broken.cast.find((r) => r.name === name);
      v = roleVoice(about ?? { kind: null, age: null, called: null }, [
        ...cast.map((r) => r.voice),
        ...others.values(),
      ]);
      others.set(name, v);
      warnings.push(`${name} is not in the cast: it has a voice made up for now (film.role gives it one).`);
    }
    return v;
  };

  const spoken = filmStrips(doc, film, { muted: true }).flatMap((s) => {
    const speech = s.strip.sound ? doc.getSound(s.strip.sound)?.speech : null;
    return speech?.text ? [{ ...s, speech, used: false }] : [];
  });
  const sceneOf = new Map(broken.scenes.map((s) => [s.number, s]));
  const { fps } = film;
  let busyUntil = -Infinity;
  let began = -Infinity;
  const lines = chosen.map((l) => {
    const scene = sceneOf.get(l.scene)!;
    const line = scene.lines[l.line];
    const shots = film.shots.filter((s) => s.film.scene === l.scene);
    const near = (s: { start: number; strip: { shot: string | null } }) =>
      shots.some(
        (x) => x.shot.id === s.strip.shot || (s.start >= x.start - fps && s.start < x.start + x.length + fps),
      );
    // the same line may be said twice in a scene: each strip counts for one of them
    const there = spoken.find(
      (s) => !s.used && s.speech.speaker === l.speaker && s.speech.text === l.text && near(s),
    );
    if (there) there.used = true;
    const own = p.emotions.find((e) => e.scene === l.scene && e.line === l.line);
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
    const o = lineOptions(l.text, voiceOf(l.speaker), {
      feeling: own?.emotion ?? said.feeling,
      strength: own?.strength ?? 0.6,
      delivery: own?.delivery ?? said.delivery,
      tongue: tongueOf(l.speaker),
    });
    if (!planLine(o).words.length) {
      warnings.push(`'${titleOf(l.speaker, l.text)}' has no words a voice can read: it was left out.`);
      return { ...about(l), skipped: true };
    }
    const made = soundOfLine(doc, l.speaker, o, p.seed);
    const planned = l.start;
    const start = l.dual ? Math.max(planned, began) : Math.max(planned, busyUntil + p.gap * fps);
    const place = placeAt(film, start, l.parts[0]?.shot ?? null);
    if (there) {
      const old: Partial<StripData> = {
        gain_db: there.strip.gain_db,
        pan: there.strip.pan,
        channel: there.strip.channel,
      };
      doc.removeStrip(there.strip.id);
      return finish(old);
    }
    return finish({});

    function finish(old: Partial<StripData>) {
      const { strips } = placeSound(
        ctx,
        PLACE_SCHEMA.parse({ ...place, sound: made.id, bus: 'DIALOGUE', gain_db: 0, ...old }),
      ) as { strips: { strip: string; film_frame: number; timecode: string; frames: number }[] };
      const [s] = strips;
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
  line: l.line,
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
        'Lines spoken already are kept, so it can be called again after the script or the shots changed.',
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
}
