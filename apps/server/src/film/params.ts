import { z } from 'zod';
import {
  BOARD_MODES,
  FILM_QUALITIES,
  FILM_STEPS,
  SOUND_BUSES,
  filmStrips,
  filmTimeline,
  readFilmTime,
  type FilmStepId,
  type FilmTimeline,
  type SceneDoc,
} from '@3d-editor/core';
import { ToolError } from '../mcp/agent';
import { MAX_SHEET_LOOKS, type FilmHearRequest, type FilmLookRequest } from './service';

/*
 * What a caller may ask of a film: one description of the parameters for the MCP tools (mcp/film-tools.ts)
 * and the REST routes (api/film.ts), and what they mean on a film: 'scene 2' is a stretch of frames, a strip
 * is a stretch and a bus, '1:04.5' is a frame.
 */

const sceneArg = z.string().min(1).max(40).describe('Number of a scene of the script');
const shotArg = z.string().min(1).max(200);
const timeArg = z.union([z.number().int().min(0), z.string().min(1).max(20)]);
const TIME = "a film frame, or a time as text: '12.5', '1:04.5' or a timecode '00:01:04:12'";

export const filmOverviewShape = {
  scene: sceneArg.optional().describe('Only this scene of the script in the table'),
  step: z
    .enum(Object.keys(FILM_STEPS) as [FilmStepId, ...FilmStepId[]])
    .optional()
    .describe('The step whose calls are wanted (default: the next one to do)'),
  detail: z
    .boolean()
    .default(false)
    .describe('Also everything as data: ids of shots, strips and sounds, plans, settings'),
};

export const filmFramesShape = {
  state: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .optional()
    .describe('The film as it was in this earlier version (project_history lists them: id, name or last)'),
  scenes: z.array(sceneArg).min(1).max(100).optional().describe('The shots of these scenes'),
  shots: z.array(shotArg).min(1).max(200).optional().describe('These shots (names or ids)'),
  per_shot: z
    .number()
    .int()
    .min(1)
    .max(24)
    .default(1)
    .describe('Pictures of every shot, evenly inside it: 3 or more show how it moves'),
  frames: z.array(timeArg).min(1).max(100).optional().describe(`Single moments: each ${TIME}`),
  from: timeArg.optional().describe(`A stretch of the film begins here: ${TIME}`),
  to: timeArg.optional().describe('The stretch ends here'),
  notes: z
    .union([z.boolean(), z.enum(['TO_DO', 'DONE'])])
    .default(false)
    .describe(
      'The frames the open notes of the review stand at, with what was drawn on them and the number of each note, whose words come with the pictures; with scenes or shots only theirs. TO_DO: those nobody has done yet; DONE: those that are done and wait for a look',
    ),
  every: z
    .number()
    .int()
    .min(1)
    .max(10_000)
    .optional()
    .describe('Frames between the pictures of the stretch (default: 12 pictures)'),
  skip: z
    .number()
    .int()
    .min(0)
    .default(0)
    .describe('Leaves out the first pictures: where the last call ended'),
  limit: z
    .number()
    .int()
    .min(1)
    .max(MAX_SHEET_LOOKS)
    .optional()
    .describe('Most pictures (default 24 on a sheet, 4 single ones)'),
  contact_sheet: z
    .boolean()
    .optional()
    .describe('All on one sheet (default: as soon as there are several); false: single large ones'),
  columns: z
    .number()
    .int()
    .min(1)
    .max(12)
    .optional()
    .describe('Pictures side by side on the sheet (default 4)'),
  width: z
    .number()
    .int()
    .min(64)
    .max(1920)
    .optional()
    .describe('Width of a picture in pixels (default: about 380 on a sheet of 4 columns, 960 single)'),
  quality: z
    .enum(FILM_QUALITIES)
    .optional()
    .describe('How well the shots are drawn (default: draft on a sheet, standard single)'),
  labels: z.boolean().default(true).describe('Number, name and timecode under each picture of the sheet'),
  grey: z.boolean().default(false).describe('Without colours: whether light and dark alone lead the eye'),
  boards: z
    .enum(BOARD_MODES)
    .default('MISSING')
    .describe(
      'Storyboard panels: MISSING: for shots without a camera; ALWAYS: every shot that has one; NEVER',
    ),
  titles: z
    .boolean()
    .default(true)
    .describe('False: without titles, subtitles and everything else over the shots'),
};
export type FilmFramesArgs = Partial<z.output<z.ZodObject<typeof filmFramesShape>>>;

export const filmListenShape = {
  from: timeArg.optional().describe(`Begins here: ${TIME}`),
  to: timeArg.optional().describe('Ends here (up to but without this frame)'),
  scene: sceneArg.optional().describe('Only this scene'),
  shots: z.array(shotArg).min(1).max(100).optional().describe('From the first to the last of these shots'),
  strip: z
    .string()
    .min(1)
    .max(200)
    .optional()
    .describe('Only while this strip lasts, and only its bus (id or name)'),
  buses: z.array(z.enum(SOUND_BUSES)).min(1).optional().describe('Hear only these buses'),
  picture: z.boolean().default(true).describe('With the picture'),
  file: z
    .enum(['NONE', 'M4A', 'WAV'])
    .default('M4A')
    .describe('The sound as a file to download, kept for an hour: small, or as it is'),
};
export type FilmListenArgs = Partial<z.output<z.ZodObject<typeof filmListenShape>>>;

export const filmCheckShape = {
  scenes: z.array(sceneArg).min(1).max(100).optional().describe('Only these scenes'),
  shots: z.array(shotArg).min(1).max(200).optional().describe('Only these shots (names or ids)'),
  continuity: z
    .boolean()
    .default(true)
    .describe('Also look through the cameras at every cut (takes a few seconds)'),
  pictures: z
    .boolean()
    .default(false)
    .describe('Also judge the light of small pictures (about a second a shot)'),
  sound: z.boolean().default(false).describe('Also listen to the whole mix (10 to 20 seconds)'),
  motion: z
    .boolean()
    .optional()
    .describe(
      'Also watch everybody move, frame by frame: sliding feet, snapping joints, statues (some seconds a shot; default false)',
    ),
  min_severity: z.enum(['error', 'warning', 'info']).default('info').describe('Leave out what is less bad'),
  accepted: z
    .boolean()
    .default(false)
    .describe('Also tell what is accepted as meant (film.finding_accept), with why'),
};

/** The film frame a caller means. */
function frameOf(time: number | string, film: FilmTimeline, what: string): number {
  if (typeof time === 'number') return time;
  const f = readFilmTime(time.trim().replace(/\s*s(?:ec(?:onds)?)?$/i, ''), film.fps);
  if (f === null) throw new ToolError(`${what}: '${time}' is no time. Give ${TIME}.`, 'INVALID_PARAMS');
  return f;
}

/** Which pictures `film_frames` means. */
export function lookRequest(doc: SceneDoc, a: FilmFramesArgs): FilmLookRequest {
  const film = filmTimeline(doc);
  if (a.notes && (a.frames || a.from !== undefined || a.to !== undefined))
    throw new ToolError(
      'notes picks the frames itself: give it alone, with scenes or with shots.',
      'INVALID_PARAMS',
    );
  return {
    scenes: a.scenes,
    shots: a.shots,
    ...(a.notes ? { notes: a.notes } : {}),
    per_shot: a.per_shot,
    frames: a.frames?.map((t) => frameOf(t, film, 'frames')),
    ...(a.from === undefined && a.to === undefined
      ? {}
      : {
          range: {
            from: a.from === undefined ? 0 : frameOf(a.from, film, 'from'),
            to: a.to === undefined ? film.length - 1 : frameOf(a.to, film, 'to'),
            every: a.every,
          },
        }),
    skip: a.skip,
    limit: a.limit,
    sheet: a.contact_sheet,
    columns: a.columns,
    width: a.width,
    quality: a.quality,
    labels: a.labels,
    grey: a.grey,
    boards: a.boards,
    strips: a.titles,
  };
}

/** Which stretch of the film's sound, and which buses, `film_listen` means. */
export function hearRequest(doc: SceneDoc, a: FilmListenArgs): FilmHearRequest {
  const film = filmTimeline(doc);
  const ways = [a.from !== undefined || a.to !== undefined, a.scene, a.shots, a.strip].filter(Boolean);
  if (ways.length > 1)
    throw new ToolError('Give one of: from and to, scene, shots, strip.', 'INVALID_PARAMS');
  const rest = { buses: a.buses, picture: a.picture, file: a.file };
  if (a.strip !== undefined) {
    const s = filmStrips(doc, film).find((x) => x.strip.id === a.strip || x.strip.name === a.strip);
    if (!s)
      throw new ToolError(`The film has no strip '${a.strip}' (film_overview lists them).`, 'NOT_FOUND');
    return {
      ...rest,
      from: Math.max(0, Math.floor(s.start)),
      to: Math.min(film.length, Math.ceil(s.start + s.length)),
      buses: a.buses ?? (s.strip.type === 'SOUND' ? [s.strip.bus] : undefined),
    };
  }
  if (a.scene !== undefined || a.shots) {
    const { scene, shots } = a;
    const mine = film.shots.filter((s) =>
      scene !== undefined ? s.film.scene === scene : shots!.some((r) => r === s.shot.id || r === s.shot.name),
    );
    if (!mine.length)
      throw new ToolError(
        scene !== undefined
          ? `The film has no shot of scene ${scene}.`
          : `The film has no shot ${shots!.join(', no shot ')}.`,
        'NOT_FOUND',
      );
    return {
      ...rest,
      from: Math.min(...mine.map((s) => s.start)),
      to: Math.max(...mine.map((s) => s.start + s.length)),
    };
  }
  return {
    ...rest,
    from: a.from === undefined ? undefined : frameOf(a.from, film, 'from'),
    to: a.to === undefined ? undefined : frameOf(a.to, film, 'to'),
  };
}
