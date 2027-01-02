import { z } from 'zod';
import { MAX_SHOTS, getShots, newShotId, setShots, MAX_SHOT_NAME } from '../desk/shots';
import type { SceneDoc } from '../doc/scene-doc';
import type { ShotData, StripData } from '../doc/types';
import { defineOperator, type OperatorRegistry } from '../operators/registry';
import { cueInShot, wordsOfShot } from './camera-marks';
import { movedPlan, splitShot, stripsAfterTrim, trimShot, TRIM_MODES } from './cut';
import { keepingDirections } from './direction-times';
import { freeStripChannel, MAX_CHANNEL, MAX_STRIPS } from './edit';
import { asList, filmFrame, listed, refs, refuse, shotOf } from './params';
import { leavingActing } from './perform';
import { keepApproved } from './settled';
import { outdatedStagings, refreshStaging } from './staging';
import {
  filmCut,
  filmShotAt,
  filmStrips,
  filmTimecode,
  filmTimeline,
  type FilmCut,
  type FilmTimeline,
} from './timeline';

/*
 * Cutting the film: trimming shots by film frames, parting a shot in two, and strips copied to another
 * place. The scene, its keys and its cameras stay as they are; what people do counts as made for the new cut.
 */

function shotReport(doc: SceneDoc, id: string) {
  const film = filmTimeline(doc);
  const at = film.shots.find((s) => s.shot.id === id);
  const shot = getShots(doc).find((s) => s.id === id)!;
  return {
    id,
    name: shot.name,
    scene_frames: [shot.frame_start, shot.frame_end],
    film_frames: at ? [at.start, at.start + at.length - 1] : null,
    frames: at?.length ?? 0,
    timecode: at ? filmTimecode(at.start, film.fps) : null,
  };
}

const trimOp = defineOperator({
  id: 'film.trim',
  label: 'Trim Shot',
  description:
    'Moves the ends of a shot by film frames: it shows more or less of the scene; the action and the camera moves stay ' +
    'where they are (desk.shot_update stretches the camera move instead). Lines, effects and subtitles tied to the shot ' +
    'stay with the action.',
  category: 'Film',
  redoable: true,
  schema: z.object({
    shot: z.string().min(1).max(200).describe('Name or id of the shot'),
    start_by: filmFrame('Film frames its beginning goes later (negative: it begins earlier)').default(0),
    end_by: filmFrame('Film frames its end goes later (negative: it ends earlier)').default(0),
    mode: z
      .enum(TRIM_MODES)
      .default('RIPPLE')
      .describe(
        'RIPPLE: what follows moves along. ROLL: only the cut moves, the neighbour gives or takes the frames. SLIP: as ' +
          'long as before, but start_by frames later in the scene',
      ),
  }),
  execute(ctx, p) {
    const { doc } = ctx;
    const shot = shotOf(doc, p.shot);
    if (!p.start_by && !p.end_by) refuse('Give start_by or end_by: by how many film frames an end moves');
    if (p.mode === 'SLIP' && !p.start_by) refuse('SLIP takes start_by: how many film frames later it looks');
    const cut = filmCut(doc);
    const before = filmTimeline(doc);
    const r = trimShot(cut, shot.id, p);
    if (!r.start_by && !r.end_by)
      refuse(
        p.mode === 'ROLL'
          ? 'There is nothing to roll: no neighbour on that side, or no frames left to give'
          : `Shot ${shot.name} has no frames left to take away`,
      );
    keepApproved(doc, changed(cut.shots, r.shots), 'TIMING', 'its frames stay');
    const placed = !outdatedStagings(doc).length;
    const moved = leavingActing(doc, () => {
      keepingDirections(doc, () =>
        setShots(
          doc,
          r.shots.map((x) => x.shot),
        ),
      );
      const last = Math.max(...r.shots.filter((x) => x.shot.enabled).map((x) => x.shot.frame_end));
      if (last > doc.getScene().frame_end) doc.updateScene({ frame_end: last });
      for (const x of cut.shots) {
        const now = r.shots.find((y) => y.shot.id === x.shot.id)!;
        const patch = movedPlan(x.film, x.shot.frame_start - now.shot.frame_start);
        if (Object.keys(patch).length) doc.updateShotFilm(x.shot.id, patch);
      }
      const strips = stripsAfterTrim(
        doc.listStrips().filter((s) => !s.lock),
        r.action,
      );
      for (const [id, frame_start] of strips) doc.updateStrip(id, { frame_start });
      // a scene that begins earlier now finds everybody at their place from there on
      if (placed) refreshStaging(doc);
      return strips;
    });
    if (
      p.mode !== 'SLIP' &&
      (Math.abs(r.start_by) < Math.abs(p.start_by) || Math.abs(r.end_by) < Math.abs(p.end_by))
    )
      ctx.report('WARNING', `Moved by ${r.start_by} and ${r.end_by} frames: there were no more to give`);
    const other = seenTwice(before, filmTimeline(doc), shot.id);
    if (other)
      ctx.report(
        'WARNING',
        `It now shows scene frames that shot ${other} shows too: the action is seen twice`,
      );
    return {
      shots: [...new Set([shot.id, ...changed(cut.shots, r.shots)])].map((id) => shotReport(doc, id)),
      // (at another speed than 1 these are not frames of the scene)
      counted_in: 'film frames',
      start_by: r.start_by,
      end_by: r.end_by,
      strips_moved: moved.size,
      film_frames: filmTimeline(doc).length,
    };
  },
});

/** The shots whose range changed. */
const changed = (a: FilmCut['shots'], b: FilmCut['shots']): string[] =>
  a
    .filter(
      (x, i) => x.shot.frame_start !== b[i].shot.frame_start || x.shot.frame_end !== b[i].shot.frame_end,
    )
    .map((x) => x.shot.id);

/** The name of a shot that shows scene frames a shot shows as well, if it did not before. */
function seenTwice(before: FilmTimeline, now: FilmTimeline, id: string): string | null {
  const over = (a?: ShotData, b?: ShotData) =>
    !!a && !!b && a.frame_start <= b.frame_end && a.frame_end >= b.frame_start;
  const was = new Map(before.shots.map((s) => [s.shot.id, s.shot]));
  const own = now.shots.find((s) => s.shot.id === id)?.shot;
  const both = now.shots.find(
    ({ shot }) => shot.id !== id && over(own, shot) && !over(was.get(id), was.get(shot.id)),
  );
  return both?.shot.name ?? null;
}

/** The film frame a shot is cut at: as it is given, so far into the shot, or where its words come. */
function whereToCut(
  doc: SceneDoc,
  film: FilmTimeline,
  p: { frame?: number; shot?: string; time?: number; on?: string },
): number {
  if ([p.frame, p.time, p.on].filter((x) => x !== undefined).length !== 1)
    refuse(
      'Say in one way where the shot is cut: frame (of the film), time (seconds into the shot) or on (words that are ' +
        'heard in it, or something done in it)',
    );
  const named = p.shot === undefined ? null : shotOf(doc, p.shot);
  const own = named && film.shots.find((s) => s.shot.id === named.id);
  if (named && !own) refuse(`Shot ${named.name} is switched off: it is not in the film`, 'FAILED');
  if (p.on !== undefined) {
    const strips = filmStrips(doc, film);
    const found = (own ? [own] : film.shots).flatMap((s) => {
      const at = cueInShot(doc, s, p.on!, strips);
      return at === null ? [] : [{ s, frame: s.start + Math.round(at / s.speed) }];
    });
    const words = `“${p.on}”`;
    if (!found.length)
      return refuse(
        own
          ? `Nobody says or does ${words} in shot ${own.shot.name}${wordsOfShot(own)}`
          : `Nobody says or does ${words} in the film: film.describe has the words of every shot`,
        'NOT_FOUND',
      );
    if (found.length > 1)
      refuse(`${words} comes in shots ${listed(found.map((x) => x.s.shot.name))}: say which one with shot`);
    return found[0].frame;
  }
  if (p.time !== undefined) {
    if (!own) return refuse('time counts from the beginning of a shot: say which one with shot');
    const at = Math.round(p.time * film.fps);
    if (at >= own.length)
      refuse(`Shot ${own.shot.name} lasts ${(own.length / film.fps).toFixed(2)} s: cut it before that`);
    return own.start + at;
  }
  const frame = Math.round(p.frame!);
  if (own && filmShotAt(film, frame) !== own)
    refuse(
      `Film frame ${frame} is not in shot ${own.shot.name}, which has ${own.start} to ${own.start + own.length - 1}`,
    );
  return frame;
}

const shotSplit = defineOperator({
  id: 'film.shot_split',
  label: 'Split Shot',
  description:
    'Cuts a shot in two at a film frame, or at words that are said in it: both halves keep camera, light and speed, and ' +
    'play on as if there were no cut, until one is trimmed, gets another camera, or something is put between them.',
  category: 'Film',
  schema: z.object({
    frame: filmFrame('The film frame the second half begins at').optional(),
    shot: z
      .string()
      .min(1)
      .max(200)
      .optional()
      .describe('Name or id of the shot, for time; with on it says in which shot the words are looked for'),
    time: z
      .number()
      .min(0)
      .max(36_000)
      .optional()
      .describe('Instead of frame: seconds of the film from the beginning of the shot'),
    on: z
      .string()
      .min(1)
      .max(200)
      .optional()
      .describe('Instead of frame: words the second half begins with, of a line heard or of an action'),
    name: z.string().min(1).max(MAX_SHOT_NAME).optional().describe('Name of the second half'),
  }),
  execute(ctx, p) {
    const { doc } = ctx;
    const film = filmTimeline(doc);
    const frame = whereToCut(doc, film, p);
    const at = filmShotAt(film, frame);
    if (!at) return refuse(`No shot shows at film frame ${frame}; the film has ${film.length} frames`);
    const cut = filmCut(doc);
    if (cut.shots.length >= MAX_SHOTS) refuse(`A scene holds at most ${MAX_SHOTS} shots`);
    const i = cut.shots.findIndex((x) => x.shot.id === at.shot.id);
    const id = newShotId();
    const taken = new Set(cut.shots.map((x) => x.shot.name));
    let name = p.name ?? '';
    for (let k = 2; !name || (!p.name && taken.has(name)); k++)
      name = `${at.shot.name.slice(0, MAX_SHOT_NAME - 5)} (${k})`;
    const parts = splitShot(cut.shots[i], frame - at.start, { id, name });
    if (!parts) return refuse(`Shot ${at.shot.name} already begins at film frame ${frame}`);
    keepApproved(doc, [at.shot.id], 'TIMING', 'it stays in one piece');
    const shots = cut.shots.map((x) => x.shot);
    shots.splice(i, 1, parts.first.shot, parts.second.shot);
    leavingActing(doc, () => {
      setShots(doc, shots);
      doc.updateShotFilm(at.shot.id, parts.first.film);
      doc.updateShotFilm(id, parts.second.film);
    });
    // what lies on the second half goes on with it
    const next = filmTimeline(doc).shots.find((s) => s.shot.id === id);
    let moved = 0;
    if (next)
      for (const s of doc.listStrips())
        if (s.shot === at.shot.id && at.start + s.frame_start >= next.start) {
          doc.updateStrip(s.id, { shot: id, frame_start: at.start + s.frame_start - next.start });
          moved++;
        }
    return { shots: [shotReport(doc, at.shot.id), shotReport(doc, id)], strips_moved: moved };
  },
});

const stripCopy = defineOperator({
  id: 'film.strip_copy',
  label: 'Copy Strips',
  description:
    'Lays copies of strips at another place of the film; several keep their distances. Copies of strips tied to a shot ' +
    'are tied to the shot they come to lie on.',
  category: 'Film',
  redoable: true,
  schema: z.object({
    strip: refs('Name or id of the strip, or a list', MAX_STRIPS),
    to: filmFrame('The film frame the (first) copy begins at').optional(),
    by: filmFrame('Film frames later than the original (negative: earlier)').optional(),
  }),
  execute(ctx, p) {
    const { doc } = ctx;
    if ((p.to === undefined) === (p.by === undefined)) refuse('Give either to or by: where the copies go');
    const film = filmTimeline(doc);
    const all = filmStrips(doc, film, { muted: true });
    const list = asList(p.strip).map((r) => {
      const s = all.find((x) => x.strip.id === r) ?? all.find((x) => x.strip.name === r);
      return s ?? refuse(`Strip '${r}' is not in the film`, 'NOT_FOUND');
    });
    if (doc.listStrips().length + list.length > MAX_STRIPS)
      refuse(`The film holds at most ${MAX_STRIPS} strips`);
    const shift = p.to !== undefined ? p.to - Math.min(...list.map((s) => s.start)) : p.by!;
    const out: { strip: string; name: string; channel: number; film_frame: number }[] = [];
    for (const { strip, start, length } of list) {
      const at = start + shift;
      const now = filmStrips(doc, film, { muted: true });
      const free = !now.some(
        (s) => s.strip.channel === strip.channel && s.start < at + length && at < s.start + s.length,
      );
      const on = strip.shot ? filmShotAt(film, Math.min(film.length - 1, Math.max(0, at))) : null;
      const { id: _id, ...rest } = strip;
      const copy: Omit<StripData, 'id'> = {
        ...rest,
        lock: false,
        shot: on?.shot.id ?? null,
        frame_start: at - (on?.start ?? 0),
        channel: free
          ? strip.channel
          : Math.min(MAX_CHANNEL, freeStripChannel(doc, strip.type, { start: at, length }, film, now)),
      };
      out.push({ strip: doc.addStrip(copy), name: copy.name, channel: copy.channel, film_frame: at });
    }
    return { strips: out };
  },
});

export function registerCutOperators(reg: OperatorRegistry): void {
  reg.register(trimOp);
  reg.register(shotSplit);
  reg.register(stripCopy);
}
