import { z } from 'zod';
import { EXPRESSION_NAMES } from '../character/face-controls';
import { strokeInWords, STROKE_NAMES } from '../clips/speech';
import { WALK_STYLES } from '../desk/characters/gait-styles';
import { getShots } from '../desk/shots';
import { defaultSceneInfo } from '../doc/film-defaults';
import type { DirectedStroke, FilmSceneInfo, SceneDirection } from '../doc/film-types';
import type { SceneDoc } from '../doc/scene-doc';
import { OperatorError, type OperatorContext } from '../operators/context';
import { suggestNames } from '../operators/params-check';
import { defineOperator, type OperatorRegistry } from '../operators/registry';
import { filmBreakdown } from './breakdown';
import { addDirections, directionInWords, placedDirections, postureInWords, toldInWords } from './directions';
import { listed, refuse, sceneNumberParam } from './params';
import { clipNamed } from './perform-clips';
import { changeShot } from './pace-operators';
import { keepingMarks, shotStillness } from './ripple';
import { heardLines } from './script-lines';
import { sceneTimes } from './scene-times';
import type { ScriptScene } from './scenes';
import { keepApproved } from './settled';
import { filmTimeline } from './timeline';

/*
 * Directing the people of a scene (docs/film-editing.md, "Directing the acting"): what `film.perform {direct}` takes,
 * how it is kept with the scene, and film.direction, which lists it and takes it back. What is done with it when the
 * scene is acted is directions.ts and the planner.
 */

/** So many directions a scene keeps. */
export const MAX_DIRECTIONS = 200;
/** So many strokes one direction has. */
const MAX_STROKES = 12;

const strokeName = z
  .string()
  .min(1)
  .max(120)
  .describe(
    `A stroke (${STROKE_NAMES.join(', ')}), words for one ('slams the table'), or a clip of clip.list`,
  );
const strokeSchema = z.object({
  stroke: strokeName,
  word: z
    .string()
    .min(1)
    .max(80)
    .optional()
    .describe('The word of the line it falls on (default: the strongest)'),
  hand: z.enum(['left', 'right']).optional().describe('Which hand, when it takes one'),
});

const placeOf = (what: string) =>
  z.union([z.number().int().min(1).max(10_000), z.string().min(1).max(400)]).describe(what);

export const directSchema = z.object({
  scene: sceneNumberParam.optional().describe('Number of the scene (default: the one of the call)'),
  line: placeOf('The line of the scene it is about: its number from 1, or some of its words').optional(),
  beat: placeOf('Instead: the sentence of the action, by its number from 1 or some of its words').optional(),
  from: z
    .number()
    .min(0)
    .max(3600)
    .optional()
    .describe(
      'Instead: a time, in seconds from the beginning of the scene; without any of these the whole scene',
    ),
  to: z.number().min(0).max(3600).optional().describe('Until when (default: the end of the scene)'),
  who: z
    .string()
    .min(1)
    .max(200)
    .optional()
    .describe('A name of the script (default: who says the line or does the action; else everybody)'),
  energy: z
    .number()
    .min(0)
    .max(2)
    .optional()
    .describe('How much of everything: 0 hardly a thing, 1 as the line has it, 2 twice that'),
  hands: z
    .union([z.literal('still'), strokeSchema, strokeName, z.array(strokeSchema).min(1).max(MAX_STROKES)])
    .optional()
    .describe("'still', a stroke, or strokes with the words they fall on; what is named is all the hands do"),
  pause_before: z
    .number()
    .min(0)
    .max(20)
    .optional()
    .describe('Seconds of silence before the line: it and all that follows come later, sound and lips too'),
  tempo: z.number().min(0.5).max(2).optional().describe('How fast hands and head go (1: by the line)'),
  look: z
    .string()
    .min(1)
    .max(200)
    .optional()
    .describe("Where the eyes are all the while: a name, 'away', 'down', 'up', or a thing of the set"),
  posture: z
    .string()
    .min(1)
    .max(200)
    .optional()
    .describe(`How they hold themselves: ${WALK_STYLES.join(', ')}, or 'hunched', 'chin up'`),
  face: z.enum(EXPRESSION_NAMES).optional().describe('What the face shows'),
  note: z
    .string()
    .max(1000)
    .optional()
    .describe(
      "The direction in words, read for what is not given beside it: 'smaller; still until the word never; then the " +
        "flat hand on the table'",
    ),
});
export type Direct = z.infer<typeof directSchema>;

const quote = (s: string): string => `'${s.length > 50 ? `${s.slice(0, 48)}…` : s}'`;

// ------------------------------------------------------------------------------- taking a direction

/** The line or sentence a caller means, by its number or its words. */
export function partNamed(
  scene: string,
  kind: 'line' | 'sentence of action',
  ref: number | string,
  all: readonly { text: string }[],
): { index: number; text: string } {
  const n = typeof ref === 'number' ? ref : /^\d+$/.test(ref.trim()) ? Number(ref) : null;
  if (n !== null) {
    const hit = all[n - 1];
    if (!hit)
      refuse(
        `Scene ${scene} has ${all.length} ${kind === 'line' ? 'lines' : 'sentences of action'}`,
        'NOT_FOUND',
      );
    return { index: n - 1, text: hit.text };
  }
  const key = String(ref).trim().toLowerCase();
  const hits = all.flatMap((x, index) =>
    x.text.toLowerCase().includes(key) ? [{ index, text: x.text }] : [],
  );
  if (hits.length === 1) return hits[0];
  return refuse(
    hits.length
      ? `${hits.length} of scene ${scene} have ${quote(key)}: ${listed(hits.slice(0, 5).map((h) => `${h.index + 1}`))}. Give the number`
      : `No ${kind} of scene ${scene} has the words ${quote(key)}`,
    'NOT_FOUND',
  );
}

const strokeOrClip = (said: string): string => {
  const s = strokeInWords(said);
  if (s) return s.id;
  const clip = clipNamed(said.trim());
  if (clip) return clip.id;
  const near = suggestNames(said, STROKE_NAMES);
  return refuse(
    `There is no stroke or clip '${said}'${near.length ? `; did you mean ${listed(near.map((n) => `'${n}'`))}?` : ''}. ` +
      `The strokes: ${STROKE_NAMES.join(', ')}; clip.list has the clips`,
    'NOT_FOUND',
  );
};

/** A direction as it is kept, without its id; refuses what cannot be meant. */
function readDirect(s: ScriptScene, p: Direct): Omit<SceneDirection, 'id'> {
  const places = [p.line !== undefined, p.beat !== undefined, p.from !== undefined || p.to !== undefined];
  if (places.filter(Boolean).length > 1) refuse('Give one of line, beat and from/to');
  const line = p.line === undefined ? null : partNamed(s.number, 'line', p.line, s.lines);
  const beat = p.beat === undefined ? null : partNamed(s.number, 'sentence of action', p.beat, s.beats);
  if (p.to !== undefined && p.to <= (p.from ?? 0)) refuse('`to` has to come after `from`');
  const who = p.who?.trim().toUpperCase();
  const name = who ? s.characters.find((c) => c.toUpperCase() === who) : undefined;
  if (who && !name)
    refuse(
      `Nobody in scene ${s.number} is called '${p.who}'; there are ${listed(s.characters)}`,
      'NOT_FOUND',
    );
  if (beat && !name && !s.beats[beat.index].by)
    refuse(`Nobody of the cast does ${quote(beat.text)}: say who is meant (who)`);
  const read = p.note ? directionInWords(p.note) : {};
  const hands = p.hands ?? read.hands;
  const list: DirectedStroke[] | 'still' | undefined =
    hands === undefined || hands === 'still'
      ? hands
      : (typeof hands === 'string' ? [{ stroke: hands }] : Array.isArray(hands) ? hands : [hands]).map(
          (h) => ({
            ...h,
            stroke: strokeOrClip(h.stroke),
          }),
        );
  const posture = p.posture ?? read.posture;
  if (p.posture && !Object.keys(postureInWords(p.posture)).length)
    refuse(
      `'${p.posture}' says nothing of how somebody holds themselves: try ${listed(WALK_STYLES.slice())}, 'hunched' or 'chin up'`,
    );
  const pause = p.pause_before ?? read.pause_before;
  if (pause !== undefined && !line) refuse('A pause goes before a line: say which (line)');
  if (typeof list === 'object') {
    if (!line && !beat && p.from === undefined)
      refuse('Say when the hands are to do that: with a line, a beat, or a time (from)');
    for (const h of list) {
      if (!h.word) continue;
      if (!line) refuse(`'${h.word}' is a word of which line? (line)`);
      const has = (t: string) =>
        ` ${(
          t
            .toLowerCase()
            .replace(/’/g, "'")
            .match(/[\p{L}\p{N}']+/gu) ?? []
        ).join(' ')} `;
      if (!has(line!.text).includes(has(h.word)))
        refuse(`The line ${quote(line!.text)} has no word '${h.word}'`, 'NOT_FOUND');
    }
  }
  const look = (p.look ?? read.look)?.trim();
  const d = {
    ...(name ? { who: name } : {}),
    ...(line ? { line } : {}),
    ...(beat ? { beat } : {}),
    ...(p.from !== undefined ? { from: p.from } : {}),
    ...(p.to !== undefined ? { to: p.to } : {}),
  };
  const energy = p.energy ?? read.energy;
  const tempo = p.tempo ?? read.tempo;
  const face = p.face ?? read.face;
  const told = {
    ...(energy !== undefined ? { energy } : {}),
    ...(list !== undefined ? { hands: list } : {}),
    ...(pause !== undefined ? { pause_before: pause } : {}),
    ...(tempo !== undefined ? { tempo } : {}),
    ...(look ? { look: /^(?:away|down|up)$/i.test(look) ? look.toLowerCase() : look } : {}),
    ...(posture ? { posture } : {}),
    ...(face ? { face } : {}),
  };
  if (!Object.keys(told).length)
    refuse(
      p.note
        ? `Nothing of ${quote(p.note)} says what hands, eyes, face or body do: give energy, hands, look, posture, face, tempo or pause_before`
        : 'The direction says nothing: give energy, hands, look, posture, face, tempo, pause_before or a note',
    );
  return { ...d, ...told, ...(p.note?.trim() ? { note: p.note.trim() } : {}) };
}

/** Reads what a call directs, by scene; refuses before anything is written. */
export function readDirections(
  scenes: readonly ScriptScene[],
  list: readonly Direct[],
  only: string | undefined,
): Map<string, Omit<SceneDirection, 'id'>[]> {
  const out = new Map<string, Omit<SceneDirection, 'id'>[]>();
  for (const p of list) {
    const number = p.scene ?? only;
    if (number === undefined) refuse('Say which scene a direction is for (scene)');
    const s = scenes.find((x) => x.number.toUpperCase() === number);
    if (!s)
      refuse(`The script has no scene ${number}; it has ${listed(scenes.map((x) => x.number))}`, 'NOT_FOUND');
    out.set(s!.number, [...(out.get(s!.number) ?? []), readDirect(s!, p)]);
  }
  return out;
}

export function setSceneInfo(doc: SceneDoc, number: string, patch: Partial<FilmSceneInfo>): void {
  const { scenes } = doc.getFilm();
  const info = { ...(scenes[number] ?? defaultSceneInfo()), ...patch };
  if (!info.directions?.length) delete info.directions;
  if ((info.take ?? 1) === 1) delete info.take;
  doc.updateFilm({ scenes: { ...scenes, [number]: info } });
}

/** What a scene keeps when it is directed: what it has, and what is said now. */
export function directedAs(
  had: readonly SceneDirection[],
  more: readonly Omit<SceneDirection, 'id'>[],
  anew = false,
): SceneDirection[] {
  const out = addDirections(had, more, anew);
  if (out.length > MAX_DIRECTIONS) refuse(`A scene keeps at most ${MAX_DIRECTIONS} directions`);
  return out;
}

// ------------------------------------------------------------------------------------------ pauses

/** The pause of a scene's direction that differs from the one that is in the film. */
const owes = (d: SceneDirection, fps: number): number =>
  Math.round((d.pause_before ?? 0) * fps) - (d.paused ?? 0);

/** Where the silence before a line goes: the shot, and the frame after which; null when nothing is before it. */
function beforeLine(
  doc: SceneDoc,
  s: ScriptScene,
  index: number,
): { shot: string; after: number; speed: number } | null {
  const times = sceneTimes(doc, s, heardLines(doc, s));
  const line = times?.lines[index];
  if (!line) return null;
  const film = filmTimeline(doc);
  const mine = film.shots.filter((f) => f.film.scene === s.number);
  // its sound may begin a little before its first word
  const says = mine.find((f) => f.shot.frame_start <= line.from && f.shot.frame_end >= line.from);
  const sounds = says ? shotStillness(doc, says.shot, film).lines : [];
  const own = sounds.filter((l) => l.from <= line.from + 1 && l.to > line.from + 2).map((l) => l.from);
  const after = Math.ceil(Math.min(line.from, ...own)) - 1;
  const hit = mine.find((f) => f.shot.frame_start <= after && f.shot.frame_end >= after);
  return hit ? { shot: hit.shot.id, after, speed: hit.speed } : null;
}

/** Refuses before the first write when a pause would change the time of an approved shot. */
export function checkPauses(doc: SceneDoc, s: ScriptScene, list: readonly SceneDirection[]): void {
  const { fps } = filmTimeline(doc);
  for (const { d, line } of placedDirections(s, list))
    if (line !== null && owes(d, fps)) {
      const at = beforeLine(doc, s, line);
      if (at) keepApproved(doc, [at.shot], 'TIMING', 'its length stays');
    }
}

/**
 * Puts the pauses of a scene's directions into its time: the line, what is heard of it and all that follows come later
 * by what a pause got longer. The answer: what could not be given.
 */
export function givePauses(ctx: OperatorContext, s: ScriptScene): number {
  const { doc } = ctx;
  const fps = filmTimeline(doc).fps;
  let given = 0;
  const list = doc.getFilm().scenes[s.number]?.directions ?? [];
  for (const { d, line } of placedDirections(s, list)) {
    const by = owes(d, fps);
    if (!by || line === null) continue;
    const at = beforeLine(doc, s, line);
    if (!at && !filmTimeline(doc).shots.some((x) => x.film.scene === s.number)) break;
    if (!at) {
      ctx.report(
        'WARNING',
        `Nothing is seen before ${quote(s.lines[line].text)}: begin the scene with a shot of them, or make its first one longer (film.shot_time)`,
      );
      continue;
    }
    try {
      const after = by > 0 ? at.after : at.after + 1 - Math.round(-by * at.speed);
      keepingMarks(doc, () => changeShot(doc, at.shot, by, after));
    } catch (e) {
      if (!(e instanceof OperatorError)) throw e;
      ctx.report('WARNING', `No pause before ${quote(s.lines[line].text)}: ${e.message}`);
      continue;
    }
    given += by;
    const now = doc.getFilm().scenes[s.number]?.directions ?? [];
    setSceneInfo(doc, s.number, {
      directions: now.map((x) => (x.id === d.id ? { ...x, paused: (x.paused ?? 0) + by } : x)),
    });
  }
  return given;
}

// ------------------------------------------------------------------------------------------ telling

/** The directions of a scene for a caller, lines and sentences by their numbers from 1. */
export function directionsOf(doc: SceneDoc, s: ScriptScene) {
  const list = doc.getFilm().scenes[s.number]?.directions ?? [];
  return placedDirections(s, list).map(({ d, line, beat, lost }) => ({
    id: d.id,
    ...(d.line
      ? { line: line === null ? null : line + 1, text: line === null ? d.line.text : s.lines[line].text }
      : {}),
    ...(d.beat
      ? { beat: beat === null ? null : beat + 1, text: beat === null ? d.beat.text : s.beats[beat].text }
      : {}),
    ...(d.from !== undefined ? { from: d.from } : {}),
    ...(d.to !== undefined ? { to: d.to } : {}),
    who: d.who ?? (line !== null ? s.lines[line].speaker : beat !== null ? s.beats[beat].by : 'everybody'),
    told: toldInWords(d),
    ...(d.note ? { note: d.note } : {}),
    ...(lost ? { lost: 'the script does not have these words any more' } : {}),
  }));
}

export function sceneNamed(doc: SceneDoc, number: string): ScriptScene {
  const all = filmBreakdown(doc).scenes;
  return (
    all.find((s) => s.number.toUpperCase() === number) ??
    refuse(
      all.length
        ? `The script has no scene ${number}; it has ${listed(all.map((s) => s.number))}`
        : 'The film has no script yet: film.script_set gives it one',
      'NOT_FOUND',
    )
  );
}

const direction = defineOperator({
  id: 'film.direction',
  label: 'Direction',
  description:
    'What the people of a scene were told (film.perform {direct}): by line, sentence of the action and time, with what ' +
    'the script has in parentheses, and which take of the acting counts. remove takes directions back, direct keeps new ' +
    'ones; pauses go into and out of the time of the scene at once, and film.perform acts the rest.',
  category: 'Film',
  schema: z.object({
    scene: sceneNumberParam.describe('Number of the scene'),
    remove: z
      .union([z.literal('ALL'), z.array(z.string().min(1).max(40)).min(1).max(MAX_DIRECTIONS)])
      .optional()
      .describe('Ids of directions to take back (d1, d2 …), or ALL'),
    direct: z
      .array(directSchema)
      .min(1)
      .max(MAX_DIRECTIONS)
      .optional()
      .describe('Directions to keep, as film.perform takes them, without acting the scene yet'),
    anew: z
      .boolean()
      .default(false)
      .describe('true: what `direct` says of a line stands in the place of all that was said of it'),
  }),
  execute(ctx, p) {
    const { doc } = ctx;
    const s = sceneNamed(doc, p.scene);
    const had = doc.getFilm().scenes[s.number]?.directions ?? [];
    const more = p.direct ? (readDirections([s], p.direct, s.number.toUpperCase()).get(s.number) ?? []) : [];
    let removed = 0;
    if (p.remove !== undefined) {
      const ids = p.remove === 'ALL' ? had.map((d) => d.id) : p.remove;
      const wrong = ids.filter((id) => !had.some((d) => d.id === id));
      if (wrong.length)
        refuse(
          `Scene ${s.number} has no direction ${listed(wrong)}${had.length ? `; it has ${listed(had.map((d) => d.id))}` : ''}`,
          'NOT_FOUND',
        );
      const gone = (d: SceneDirection) => ids.includes(d.id);
      // the silence goes first: where it was is known as long as the direction is
      const quiet = had.map((d) => (gone(d) && d.paused ? { ...d, pause_before: 0 } : d));
      checkPauses(doc, s, quiet);
      if (quiet.some((d, i) => d !== had[i])) {
        setSceneInfo(doc, s.number, { directions: quiet });
        givePauses(ctx, s);
      }
      const now = doc.getFilm().scenes[s.number]?.directions ?? [];
      setSceneInfo(doc, s.number, { directions: now.filter((d) => !gone(d)) });
      removed = ids.length;
    }
    if (more.length) {
      const now = directedAs(doc.getFilm().scenes[s.number]?.directions ?? [], more, p.anew);
      checkPauses(doc, s, now);
      setSceneInfo(doc, s.number, { directions: now });
      givePauses(ctx, s);
    }
    const info = doc.getFilm().scenes[s.number];
    return {
      scene: s.number,
      heading: s.heading,
      take: info?.take ?? 1,
      directions: directionsOf(doc, s),
      by_the_script: s.lines.flatMap((l) =>
        l.parenthetical ? [{ line: l.index + 1, who: l.speaker, says: l.parenthetical }] : [],
      ),
      ...(p.remove !== undefined ? { removed } : {}),
      ...((removed || more.length) && info?.acting && getShots(doc).length
        ? { to_do: [`film.perform {scene: '${s.number}'}`] }
        : {}),
    };
  },
});

export function registerDirectionOperators(reg: OperatorRegistry): void {
  reg.register(direction);
}
