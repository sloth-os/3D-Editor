import { z } from 'zod';
import type { SceneDoc } from '../../doc/scene-doc';
import { filmScenes } from '../../film/breakdown';
import {
  filmStrips,
  filmTimecode,
  filmTimeline,
  markerFilmFrame,
  type FilmShot,
  type FilmTimeline,
} from '../../film/timeline';
import { OperatorError, type OperatorContext } from '../../operators/context';
import { suggestNames } from '../../operators/params-check';
import { defineOperator, type OperatorRegistry } from '../../operators/registry';
import { seedOf } from '../picture/cue';
import { recipeRng } from '../generators';
import { checkSoundParams, filmShot, PLACE_SCHEMA, placeSound, round, soundOfRecipe } from '../placing';
import { PLAYERS, SCORE_ENDINGS, type ScoreSection } from './compose';
import { LEADS } from './instruments';
import { MOODS, type MoodName } from './moods';
import { sceneMood, type SceneMood } from './scene-mood';
import { LONGEST_SCORE, MOST_HITS, MOST_SECTIONS, SCORE_SOUND, scoreOf, SECTION_MOODS } from './score';
import { NOTE_NAMES } from './theory';

/*
 * sound.score: a score for a stretch of the film, laid out by its cut: moods by shot or by scene of the
 * script, accents on chosen cuts and markers, silence where a shot wants it.
 */

/** Words scenes and scripts use for a mood, and the mood of the music they ask for; the first that fits. */
const MOOD_WORDS: readonly (readonly [RegExp, MoodName])[] = [
  [/chase|pursuit|race|run(ning)? (away|for)|escap|flee|frantic/, 'CHASE'],
  [/lullab|bedtime|falling asleep|cradle|sleepy/, 'LULLABY'],
  [/triumph|victor|heroic|glor|celebrat|proud/, 'TRIUMPHANT'],
  [/wonder|awe|magic|marvel|miracle|enchant|astonish/, 'WONDER'],
  [/eerie|creepy|ghost|haunt|uncanny|spooky/, 'EERIE'],
  [/tense|suspense|danger|threat|fear|afraid|storm|panic|dread|anxious|urgent|dark/, 'TENSE'],
  [/myster|secret|strange|hidden|curious|puzzl|unknown/, 'MYSTERIOUS'],
  [/sad|grief|loss|lonely|mourn|melanchol|sorrow|farewell|despair|bleak/, 'SAD'],
  [/dream|float|hazy|surreal|underwater|memory|nostalg/, 'DREAMY'],
  [/comic|funny|silly|slapstick|clumsy|absurd/, 'COMIC'],
  [/playful|cheer|happy|merry|fun|light-?hearted|joy|mischie/, 'PLAYFUL'],
  [/adventur|journey|bold|epic|quest|exciting|action/, 'ADVENTUROUS'],
  [/busy|bustl|hectic|work|market|montage/, 'BUSY'],
  [/pastoral|country|meadow|peaceful|nature|sunny|calm|idyll|quiet/, 'PASTORAL'],
  [/ending|end credits|resolution|homecoming|reuni/, 'ENDING'],
  [/tender|warm|love|gentle|intimate|hope|soft|kind|cozy|cosy|romantic/, 'TENDER'],
];

/** The mood of music that words ask for ('lonely, cold' → SAD), or null. */
export function moodOfWords(words: string): MoodName | null {
  const text = words.toLowerCase();
  const named = MOODS.find((m) => new RegExp(`\\b${m.toLowerCase()}\\b`).test(text));
  return named ?? MOOD_WORDS.find(([pattern]) => pattern.test(text))?.[1] ?? null;
}

/** Level of a score's strip: as made, a piece is as loud as somebody who speaks. */
const SCORE_GAIN_DB = -3;

const shotRef = z.union([z.string().min(1), z.number().int().min(1)]);

const scoreSchema = z.object({
  mood: z
    .enum(MOODS)
    .optional()
    .describe(
      'Its mood where nothing else is said. Default: as the scenes’ moods say (film.scene), else as what happens in them, else TENDER',
    ),
  from_shot: shotRef
    .optional()
    .describe('First shot (id, name or number from 1); default: the first of the film'),
  to_shot: shotRef.optional().describe('Last shot; default: the last of the film, with the credits after it'),
  by_scene: z
    .boolean()
    .default(true)
    .describe(
      'The mood changes with the script’s scenes: by the mood each has (film.scene), else by what happens in it',
    ),
  sections: z
    .array(
      z.strictObject({
        shot: shotRef.describe('It begins with this shot'),
        offset: z
          .number()
          .min(-60)
          .max(600)
          .default(0)
          .describe('Seconds later than the shot begins; negative: earlier, e.g. silence before a cut'),
        mood: z.enum(SECTION_MOODS).describe('Its mood; SILENCE: no music until the next section'),
        energy: z.number().min(0).max(1).optional().describe('0 hardly there … 1 everybody'),
        lead: z.enum(LEADS).optional().describe('Who has the melody'),
        key: z.enum(NOTE_NAMES).optional().describe('A new key from here on'),
      }),
    )
    .max(MOST_SECTIONS)
    .default([])
    .describe('Changes of mood by shot; with them the scenes’ own moods do not count'),
  hits_on_cuts: z
    .union([z.enum(['NONE', 'SCENES', 'ALL']), z.array(shotRef).min(1).max(MOST_HITS)])
    .default('NONE')
    .describe('Accents exactly on cuts: to the shots listed, at the starts of SCENES, or on ALL cuts'),
  markers: z
    .array(z.string().min(1))
    .max(MOST_HITS)
    .default([])
    .describe('Names of markers (film.marker_set) an accent falls on'),
  energy: z.number().min(0).max(1).optional().describe('How strongly it plays; default: as each mood does'),
  tempo: z
    .number()
    .min(0)
    .max(220)
    .default(0)
    .describe('Beats a minute, met within a tenth; 0: the mood’s own'),
  key: z
    .enum(['AUTO', ...NOTE_NAMES])
    .default('AUTO')
    .describe('Its tonic; AUTO: by the theme'),
  theme: z
    .number()
    .int()
    .min(1)
    .max(9999)
    .optional()
    .describe(
      'Number of its motif: the same in all scores of a film makes them belong together. Default: that of the ' +
        'score the film has, else one by its title, so that two films have two motifs',
    ),
  density: z.number().min(0).max(1).default(0.5).describe('0 few notes … 1 many'),
  players: z.enum(PLAYERS).default('MOOD').describe('Who plays: as the moods have it, or only some'),
  lead: z
    .enum(['MOOD', ...LEADS])
    .default('MOOD')
    .describe('Who has the melody'),
  ending: z
    .enum(SCORE_ENDINGS)
    .default('RESOLVE')
    .describe('RESOLVE: comes home and dies away exactly at the end; OPEN: asks; CUT: breaks off'),
  seed: PLACE_SCHEMA.shape.seed.describe('Another seed is another piece on the same motif'),
  gain_db: z
    .number()
    .min(-60)
    .max(24)
    .optional()
    .describe(
      `Level (dB). Default: that of the score it replaces, else ${SCORE_GAIN_DB}, which leaves room for what is said`,
    ),
  replace: z
    .boolean()
    .default(true)
    .describe('Takes away the scores made before that lie mostly in this stretch; off: they stay'),
  name: z.string().max(200).default('Score').describe('Name of the sound and its strip'),
});

/** The stretch of film between two shots. */
function stretch(doc: SceneDoc, film: FilmTimeline, p: z.infer<typeof scoreSchema>) {
  if (!film.shots.length)
    throw new OperatorError(
      'The film has no shots yet: sound.place with generator music.score makes music of any length.',
      'NOT_FOUND',
    );
  const first = p.from_shot === undefined ? film.shots[0] : filmShot(doc, film, p.from_shot);
  const last = p.to_shot === undefined ? film.shots[film.shots.length - 1] : filmShot(doc, film, p.to_shot);
  if (last.index < first.index)
    throw new OperatorError(
      `Shot '${last.shot.name}' comes before '${first.shot.name}': swap from_shot and to_shot.`,
      'INVALID_PARAMS',
    );
  const end = p.to_shot === undefined ? film.length : last.start + last.length;
  return { first, last, start: first.start, end };
}

/** The motif of the film: of the score it has, else a number for its title, or for its script. */
function themeOf(doc: SceneDoc): number {
  for (const s of doc.listStrips()) {
    const recipe = s.sound ? doc.getSound(s.sound)?.recipe : null;
    if (recipe?.generator === SCORE_SOUND.id && typeof recipe.params.theme === 'number')
      return recipe.params.theme;
  }
  const name = doc.getFilm().title.trim() || doc.getScript().trim();
  return name ? 1 + (seedOf(name) % 9999) : 1;
}

function score(ctx: OperatorContext, p: z.infer<typeof scoreSchema>): Record<string, unknown> {
  const { doc } = ctx;
  const film = filmTimeline(doc);
  const { fps } = film;
  const warnings: string[] = [];
  const { first, last, start, end } = stretch(doc, film, p);
  const seconds = round((end - start) / fps, 4);
  if (seconds > LONGEST_SCORE)
    throw new OperatorError(
      `From '${first.shot.name}' to '${last.shot.name}' it is ${round(seconds)} s, more than one score lasts (${LONGEST_SCORE} s): ` +
        'make several with from_shot and to_shot and the same theme.',
      'INVALID_PARAMS',
    );
  if (seconds < 3)
    throw new OperatorError(
      `That stretch lasts ${round(seconds)} s; a score needs 3. For one moment take the generator music.sting.`,
      'INVALID_PARAMS',
    );
  const shots = film.shots.filter((s) => s.index >= first.index && s.index <= last.index);
  const into = (frame: number) => round((frame - start) / fps, 4);

  // ---------------------------------------------------------------- moods
  const sections: ScoreSection[] = [];
  /** Moods nobody has given: read from what happens in a scene. */
  const readMoods: ({ scene: string } & SceneMood)[] = [];
  const add = (at: number, s: Omit<ScoreSection, 'at'>) => {
    const same = sections.findIndex((x) => Math.abs(x.at - at) < 0.02);
    if (same >= 0) sections.splice(same, 1);
    sections.push({ at, ...s });
  };
  const energy = p.energy === undefined ? {} : { energy: p.energy };
  if (p.sections.length) {
    for (const { shot, offset, ...s } of p.sections) {
      const to = filmShot(doc, film, shot);
      const at = round(into(to.start) + offset, 4);
      if (at >= seconds - 0.3 || at < -0.02)
        throw new OperatorError(
          `The section at shot '${to.shot.name}'${offset ? ` and ${offset} s` : ''} lies outside the score ` +
            `('${first.shot.name}' to '${last.shot.name}').`,
          'INVALID_PARAMS',
        );
      add(Math.max(0, at), { ...energy, ...s });
    }
  } else if (p.by_scene) {
    const { scenes } = doc.getFilm();
    const script = new Map(filmScenes(doc).map((s) => [s.number, s]));
    let before: string | null = null;
    for (const s of shots) {
      if (s.film.scene === before) continue;
      before = s.film.scene;
      const words = scenes[s.film.scene]?.mood ?? '';
      const told = script.get(s.film.scene);
      const read = !words && !p.mood && told ? sceneMood(told) : null;
      const mood = moodOfWords(words) ?? read?.mood;
      if (read) readMoods.push({ scene: s.film.scene, ...read });
      if (words && !mood)
        warnings.push(`No mood of music is known for '${words}' (scene ${s.film.scene}): give \`sections\`.`);
      if (mood && sections[sections.length - 1]?.mood !== mood) add(into(s.start), { mood, ...energy });
    }
  }
  sections.sort((a, b) => a.at - b.at);
  // scenes before the first one with a mood do not know yet what is coming
  const quiet = !p.sections.length && sections.length > 0 && sections[0].at > 0;
  if (sections.length > MOST_SECTIONS)
    throw new OperatorError(
      `The mood changes ${sections.length} times, more than the ${MOST_SECTIONS} a score takes: use by_scene false, or several scores.`,
      'INVALID_PARAMS',
    );
  if (!p.mood && !sections.length)
    warnings.push(
      'No mood was given, and neither the scenes (film.scene {mood}) nor the words of the script tell one: it is TENDER.',
    );

  // ---------------------------------------------------------------- accents
  const hits: { at: number; what: string }[] = [];
  const cut = (s: FilmShot) => hits.push({ at: into(s.start), what: s.shot.name });
  if (p.hits_on_cuts === 'ALL') shots.slice(1).forEach(cut);
  else if (p.hits_on_cuts === 'SCENES')
    shots.slice(1).forEach((s, i) => {
      if (s.film.scene !== shots[i].film.scene) cut(s);
    });
  else if (Array.isArray(p.hits_on_cuts)) p.hits_on_cuts.forEach((ref) => cut(filmShot(doc, film, ref)));
  const marks = doc.listMarkers();
  for (const name of p.markers) {
    const mine = marks.filter((m) => m.name === name || m.id === name);
    if (!mine.length) {
      const near = suggestNames(
        name,
        marks.map((m) => m.name),
      );
      throw new OperatorError(
        `There is no marker '${name}'` +
          (near.length
            ? `. Did you mean ${near.join(' or ')}?`
            : marks.length
              ? `; there are ${marks
                  .slice(0, 12)
                  .map((m) => m.name)
                  .join(', ')}.`
              : ': film.marker_set makes one.'),
        'NOT_FOUND',
      );
    }
    for (const m of mine) {
      const at = markerFilmFrame(film, m);
      if (at === null) warnings.push(`No shot shows the marker '${name}': it has no accent.`);
      else hits.push({ at: into(at), what: name });
    }
  }
  const inside = hits.filter((h) => h.at >= 0 && h.at < seconds - 0.05);
  if (inside.length < hits.length)
    warnings.push(
      `Outside the score, without an accent: ${hits
        .filter((h) => !inside.includes(h))
        .map((h) => h.what)
        .join(', ')}.`,
    );
  if (inside.length > MOST_HITS)
    throw new OperatorError(
      `${inside.length} accents are more than a score takes (${MOST_HITS}): list the cuts that matter.`,
      'INVALID_PARAMS',
    );
  inside.sort((a, b) => a.at - b.at);
  const close = inside.filter((h, i) => i && h.at - inside[i - 1].at < 1.2 && h.at > inside[i - 1].at);
  if (close.length > 2)
    warnings.push(
      `${close.length} accents follow the one before within 1.2 s: a melody has no time to breathe.`,
    );

  // ---------------------------------------------------------------- the sound and its strip
  const params = checkSoundParams(SCORE_SOUND, {
    mood: p.mood ?? (quiet ? 'TENDER' : sections.find((s) => s.mood !== 'SILENCE')?.mood) ?? 'TENDER',
    seconds,
    energy: p.energy ?? -1,
    tempo: p.tempo,
    key: p.key,
    density: p.density,
    players: p.players,
    lead: p.lead,
    theme: p.theme ?? themeOf(doc),
    hits: [...new Set(inside.map((h) => h.at))],
    sections,
    ending: p.ending,
  });
  const removed: string[] = [];
  let channel: number | undefined;
  let gain = p.gain_db;
  if (p.replace)
    for (const s of filmStrips(doc, film, { muted: true })) {
      const recipe = s.strip.sound ? doc.getSound(s.strip.sound)?.recipe : null;
      if (recipe?.generator !== SCORE_SOUND.id) continue;
      const both = Math.min(end, s.start + s.length) - Math.max(start, s.start);
      if (both < 0.5 * s.length) {
        if (both > fps)
          warnings.push(
            `The score '${s.strip.name}' plays into this one: shorten it, or score its stretch anew.`,
          );
        continue;
      }
      channel ??= s.strip.channel;
      gain ??= s.strip.gain_db;
      doc.removeStrip(s.strip.id);
      removed.push(s.strip.name);
    }
  const { id } = soundOfRecipe(doc, SCORE_SOUND, params, p.seed, p.name);
  const placed = placeSound(
    ctx,
    PLACE_SCHEMA.parse({
      sound: id,
      shot: first.shot.id,
      frame: 0,
      bus: 'MUSIC',
      gain_db: gain ?? SCORE_GAIN_DB,
      name: p.name,
      ...(channel ? { channel } : {}),
    }),
  ) as { strips: Record<string, unknown>[]; warnings?: string[] };
  const piece = scoreOf(params, recipeRng(SCORE_SOUND.id, p.seed));
  return {
    sound: id,
    ...placed.strips[0],
    seconds,
    key: piece.key,
    tempo: piece.tempo,
    bars: piece.bars.length,
    theme: params.theme,
    // what is played before the first change of mood is told as well
    sections: [...(sections[0]?.at === 0 ? [] : [{ at: 0, mood: params.mood as string }]), ...sections].map(
      (s) => ({
        ...s,
        film_frame: round(start + s.at * fps),
        timecode: filmTimecode(start + s.at * fps, fps),
      }),
    ),
    ...(readMoods.length ? { moods_by_the_script: readMoods } : {}),
    hits: inside.map((h) => ({ on: h.what, seconds: h.at, film_frame: round(start + h.at * fps) })),
    ...(piece.rest === null ? {} : { last_chord_film_frame: round(start + piece.rest * fps) }),
    ...(removed.length ? { replaced: removed } : {}),
    ...(warnings.length || placed.warnings
      ? { warnings: [...new Set([...warnings, ...(placed.warnings ?? [])])] }
      : {}),
  };
}

/** Registers the operators of music (sound.score). */
export function registerMusicOperators(reg: OperatorRegistry): void {
  reg.register(
    defineOperator({
      id: 'sound.score',
      label: 'Score the Film',
      category: 'Sound',
      description:
        'Composes the music for a stretch of the film from its cut and places it: moods by shot (`sections`) or by the ' +
        'scenes of the script, one motif through all of it, accents exactly on chosen cuts and markers, silence where a ' +
        'section says so, an ending that comes home on the last frame. Call it again after the cut changed: it takes ' +
        'the place of the score before. Other music: sound.place with generator music.score or music.sting.',
      schema: scoreSchema,
      redoable: true,
      execute: score,
    }),
  );
}
