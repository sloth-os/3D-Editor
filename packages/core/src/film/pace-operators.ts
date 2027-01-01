import { z } from 'zod';
import { getShots, setShots } from '../desk/shots';
import type { SceneDoc } from '../doc/scene-doc';
import { defineOperator, type OperatorRegistry } from '../operators/registry';
import { filmPacing, PACE_REFERENCES, reordered, shotsOfScene } from './pacing';
import { listed, asList, refs, refuse, sceneNumberParam, shotOf } from './params';
import {
  heardOver,
  keepingMarks,
  rippleFilm,
  shotSlack,
  shotStillness,
  whatToCut,
  whereToWait,
  type RippleReport,
} from './ripple';
import { keepApproved } from './settled';
import { filmTimecode, filmTimeline, type FilmShot } from './timeline';

/*
 * The time of the film: shots and scenes made longer or shorter with everything that happens in them, the
 * rhythm of the cut told in numbers, and shots put in another order.
 */

const round = (v: number, d = 2): number => Math.round(v * 10 ** d) / 10 ** d;

/** What changing the time of one shot came to. */
interface TimeChange extends RippleReport {
  /** Scene frame time went in after, or the ranges that went out. */
  put_in_after?: number;
  taken_out?: [number, number][];
  /** There was no still place. */
  moving: boolean;
  /** Film frames that could not be given. */
  short: number;
}

const inFilm = (doc: SceneDoc, id: string): FilmShot =>
  filmTimeline(doc).shots.find((s) => s.shot.id === id) ??
  refuse('The shot is switched off: it is not in the film');

const quote = (s: string): string => `'${s.length > 40 ? `${s.slice(0, 38)}…` : s}'`;

/** Makes a shot `by` film frames longer; `at`: scene frame the time goes in after or is taken out from. */
export function changeShot(doc: SceneDoc, id: string, by: number, at: number | null): TimeChange {
  const f = inFilm(doc, id);
  const frames = Math.round(Math.abs(by) * f.speed) || 1;
  const still = shotStillness(doc, f.shot);
  const name = f.shot.name;
  const spread = { shot: id, through: still.through };
  const lines = (frame: number) => still.lines.find((l) => frame >= l.from && frame < l.to - 1);
  if (by > 0) {
    let where = whereToWait(still);
    if (at !== null) {
      const after = Math.min(
        Math.max(at, f.shot.frame_start),
        Math.max(f.shot.frame_start, f.shot.frame_end - 1),
      );
      const line = lines(after);
      // (a line that goes on over the cut keeps its flow: its picture just lasts longer)
      const beyond = !!line && after >= f.shot.frame_end - 1 && line.to > f.shot.frame_end + 1;
      if (line && !beyond)
        refuse(`A line is being said there: ${quote(line.text)}. Choose a moment before or after it`);
      where = { after, still: (still.moves[after - still.from] ?? 0) < 1 };
    }
    if (!where)
      return refuse(
        `Somebody speaks all through ${name}: there is no moment to put time in. Make a shot beside it longer, or slow it with film.shot {speed}`,
        'FAILED',
      );
    const r = rippleFilm(doc, { after: where.after, delta: frames }, spread);
    return { ...r, put_in_after: where.after, moving: !where.still, short: 0 };
  }
  let cut = whatToCut(still, frames);
  if (at !== null) {
    const to = Math.min(f.shot.frame_end, at + frames - 1);
    const range = { from: Math.max(f.shot.frame_start, at), to };
    for (let i = range.from; i <= to; i++) {
      const line = lines(i);
      if (line) refuse(`That would cut into a line: ${quote(line.text)}. Choose a moment before or after it`);
    }
    const n = to - range.from + 1;
    if (n >= f.shot.frame_end - f.shot.frame_start + 1) refuse(`Nothing would be left of ${name}`);
    cut = {
      ranges: [range],
      frames: n,
      moving: still.moves.slice(range.from - still.from, to - still.from).some((v) => v >= 1),
    };
  }
  if (!cut.frames) return refuse(`${name} cannot get shorter: a line is said all through it`, 'FAILED');
  const r = rippleFilm(doc, { cut: cut.ranges }, spread);
  return {
    ...r,
    taken_out: cut.ranges.map((x) => [x.from, x.to]),
    moving: cut.moving,
    short: Math.max(0, Math.round((frames - cut.frames) / f.speed)),
  };
}

/** How many film frames each shot of a scene gives or takes so that the scene gets `by` longer. */
function shareOut(doc: SceneDoc, shots: readonly FilmShot[], by: number): Map<string, number> {
  const room = shots.map((f) => {
    const s = shotSlack(shotStillness(doc, f.shot));
    const less = Math.floor(s.less / f.speed);
    return { id: f.shot.id, weight: by > 0 ? (s.more ? f.length : 0) : less, most: by > 0 ? Infinity : less };
  });
  const out = new Map<string, number>();
  let left = Math.abs(by);
  for (let turn = 0; turn < 8 && left > 0; turn++) {
    const open = room.filter((r) => r.weight > 0 && (out.get(r.id) ?? 0) < r.most);
    const all = open.reduce((n, r) => n + r.weight, 0);
    if (!all) break;
    let owed = 0;
    let given = 0;
    for (const r of open) {
      owed += (left * r.weight) / all;
      const n = Math.min(Math.round(owed) - given, r.most - (out.get(r.id) ?? 0));
      if (n > 0) out.set(r.id, (out.get(r.id) ?? 0) + n);
      given += Math.max(0, n);
    }
    if (!given) break;
    left -= given;
  }
  return out;
}

const seconds = (what: string) => z.number().min(0.05).max(3600).describe(what);

const shotTime = defineOperator({
  id: 'film.shot_time',
  label: 'Shot Length',
  description:
    'Makes a shot, or a whole script scene, longer or shorter in time itself: everything after it in the scene moves along ' +
    '(keys, clips, faces, effects, places, lines, sounds, markers) and stays as it was. Time goes in or out where nobody ' +
    'moves or speaks, so holds get longer and movements keep their pace; what moves all through the shot (its camera, a ' +
    'walk, a mill) is spread over the new length. film.trim shows more or less of what is there instead.',
  category: 'Film',
  redoable: true,
  schema: z.object({
    shot: z.string().min(1).max(200).optional().describe('Name or id of the shot'),
    scene: sceneNumberParam
      .optional()
      .describe('Instead: number of a script scene; its shots share the change'),
    seconds: seconds('How long it is to last in the film').optional(),
    by: z.number().min(-3600).max(3600).optional().describe('Instead: seconds longer (negative: shorter)'),
    at: z
      .number()
      .min(0)
      .max(3600)
      .optional()
      .describe(
        'Seconds into the shot at which time goes in or is taken out (default: where it is seen least)',
      ),
  }),
  execute(ctx, p) {
    const { doc } = ctx;
    if ((p.shot === undefined) === (p.scene === undefined)) refuse('Give either shot or scene');
    if ((p.seconds === undefined) === (p.by === undefined)) refuse('Give either seconds or by');
    const before = filmTimeline(doc);
    const { fps } = before;
    const own =
      p.shot !== undefined
        ? [inFilm(doc, shotOf(doc, p.shot).id)]
        : before.shots.filter((s) => s.film.scene.toUpperCase() === p.scene);
    if (!own.length) return refuse(`Scene ${p.scene} has no shots in the film`, 'NOT_FOUND');
    if (p.scene !== undefined && p.at !== undefined) refuse('`at` goes with a shot');
    const was = own.reduce((n, s) => n + s.length, 0);
    const by = p.seconds !== undefined ? Math.round(p.seconds * fps) - was : Math.round(p.by! * fps);
    if (!by) refuse(`It lasts ${round(was / fps)} s already`);
    if (was + by < own.length)
      refuse(`It lasts ${round(was / fps)} s: it cannot get ${round(-by / fps)} s shorter`);

    const changes: { id: string; done: TimeChange }[] = [];
    if (p.shot !== undefined) {
      const f = own[0];
      const at = p.at === undefined ? null : Math.round(f.shot.frame_start + p.at * fps * f.speed);
      if (at !== null && at > f.shot.frame_end) refuse(`${f.shot.name} lasts ${round(was / fps)} s only`);
      changes.push({ id: f.shot.id, done: keepingMarks(doc, () => changeShot(doc, f.shot.id, by, at)) });
    } else {
      const shares = shareOut(doc, own, by);
      if (!shares.size)
        refuse(
          `Scene ${p.scene} cannot get ${by > 0 ? 'longer' : 'shorter'} without cutting into a line or a movement: change its shots one by one (shot, by), or film.trim them`,
          'FAILED',
        );
      keepApproved(doc, shares.keys(), 'TIMING', 'its length stays');
      keepingMarks(doc, () => {
        for (const [id, n] of shares)
          changes.push({ id, done: changeShot(doc, id, Math.sign(by) * n, null) });
      });
    }

    const after = filmTimeline(doc);
    const lasts = after.shots
      .filter((s) => own.some((o) => o.shot.id === s.shot.id))
      .reduce((n, s) => n + s.length, 0);
    const nameOf = (id: string) => after.shots.find((s) => s.shot.id === id)?.shot.name ?? id;
    const wanted = was + by;
    if (Math.abs(lasts - wanted) > 1)
      ctx.report(
        'WARNING',
        `It lasts ${round(lasts / fps)} s now, not ${round(wanted / fps)} s: the rest is lines and movement. film.trim or film.shot {speed} go further`,
      );
    const moving = changes.filter((c) => c.done.moving);
    if (moving.length)
      ctx.report(
        'WARNING',
        by > 0
          ? `Somebody moves all the time in ${moving.map((c) => nameOf(c.id)).join(', ')}: they stop where the time went in. Give \`at\`, or slow the shot with film.shot {speed}`
          : `A movement was cut short in ${moving.map((c) => nameOf(c.id)).join(', ')}: look at the cut`,
      );
    const all = changes.map((c) => c.done);
    for (const w of new Set(all.flatMap((c) => c.warnings))) ctx.report('WARNING', w);
    const spread = all.flatMap((c) => c.spread);
    const fast = spread.filter((s) => s.by < 0.6 || s.by > 1.7);
    if (fast.length)
      ctx.report(
        'WARNING',
        `${fast.map((s) => s.name).join(', ')} moves ${fast[0].by > 1 ? 'much slower' : 'much faster'} than before: look whether it still seems natural`,
      );
    const sounds = [...new Set(all.flatMap((c) => c.sounds))];
    const music = [...new Set(all.flatMap((c) => c.music))];
    const mine = new Set(own.map((s) => s.shot.id));
    const others = [...new Set(all.flatMap((c) => c.shots))].filter((id) => !mine.has(id));
    return {
      was_seconds: round(was / fps),
      seconds: round(lasts / fps),
      film_seconds: round(after.length / fps),
      shots: changes.map(({ id, done }) => {
        const s = after.shots.find((x) => x.shot.id === id)!;
        return {
          shot: s.shot.name,
          seconds: round(s.length / fps),
          scene_frames: [s.shot.frame_start, s.shot.frame_end],
          timecode: filmTimecode(s.start, fps),
          ...(done.put_in_after !== undefined ? { waits_at_frame: done.put_in_after } : {}),
          ...(done.taken_out ? { taken_out: done.taken_out } : {}),
          ...(done.spread.length ? { spread: done.spread.map((x) => `${x.name} × ${x.by}`) } : {}),
        };
      }),
      ...(others.length ? { also_changed: others.map(nameOf) } : {}),
      strips_moved: all.reduce((n, c) => n + c.strips, 0),
      markers_moved: all.reduce((n, c) => n + c.markers, 0),
      to_do: [
        ...(sounds.length
          ? [
              `sound.design makes ${sounds.slice(0, 4).join(', ')} again: what they follow lasts another time now`,
            ]
          : []),
        ...(music.length
          ? [`sound.score with replace writes the music for the new length (${music[0]})`]
          : []),
      ],
    };
  },
});

const pacing = defineOperator({
  id: 'film.pacing',
  label: 'Pacing',
  description:
    'The rhythm of the cut in numbers: how long the shots are in the film and in each scene, how that changes over the film, ' +
    'what kind of film cuts like this, and what an editor would look at again, with the call that changes it.',
  category: 'Film',
  undo: false,
  schema: z.object({ scene: refs('Numbers of the script scenes (default: the film)', 200).optional() }),
  execute(ctx, p) {
    const { doc } = ctx;
    const only =
      p.scene === undefined ? undefined : new Set(asList(p.scene).map((s) => s.trim().toUpperCase()));
    const film = filmTimeline(doc);
    const r = filmPacing(doc, only, film);
    if (!r.film)
      return refuse(
        only ? 'These scenes have no shots in the film' : 'The film has no shots yet',
        'NOT_FOUND',
      );
    const name = new Map(film.shots.map((s) => [s.shot.id, s.shot.name]));
    return {
      ...r,
      like: PACE_REFERENCES.find((x) => x.pace === r.film!.pace)!.like,
      shot_seconds: film.shots
        .filter((s) => !only || only.has(s.film.scene))
        .slice(0, 200)
        .map((s) => [s.shot.name, round(s.length / film.fps)]),
      hints: r.hints.map((h) => ({
        ...h,
        shots: h.shots.map((id) => name.get(id)),
        timecode: filmTimecode(h.frame, film.fps),
      })),
    };
  },
});

const reorder = defineOperator({
  id: 'film.reorder',
  label: 'Reorder',
  description:
    'Puts shots, or a whole script scene, at another place of the cut; they keep their order, and lines, sounds and titles ' +
    'tied to them go along. The scene and the script stay as they are: a flashback, a scene told earlier. to_do names ' +
    'the music and the sounds that lie under several shots and were made for the old order.',
  category: 'Film',
  schema: z.object({
    shots: refs('Names or ids of the shots').optional(),
    scene: sceneNumberParam.optional().describe('Instead: number of the script scene whose shots go'),
    before: z
      .string()
      .min(1)
      .max(200)
      .optional()
      .describe('The shot (name or id) or the scene number they go before'),
    after: z.string().min(1).max(200).optional().describe('Or the shot or scene number they go after'),
  }),
  execute(ctx, p) {
    const { doc } = ctx;
    if ((p.shots === undefined) === (p.scene === undefined)) refuse('Give either shots or scene');
    if ((p.before === undefined) === (p.after === undefined)) refuse('Give either before or after');
    const all = getShots(doc);
    const moved = new Set(
      p.scene !== undefined
        ? shotsOfScene(doc, p.scene)
        : asList(p.shots!).map((r) => shotOf(doc, r, all).id),
    );
    if (!moved.size) refuse(`Scene ${p.scene} has no shots`, 'NOT_FOUND');
    const ref = (p.before ?? p.after)!;
    const scene = shotsOfScene(doc, ref.trim().toUpperCase());
    const by =
      all.some((s) => s.id === ref || s.name === ref) || !scene.length ? [shotOf(doc, ref, all).id] : scene;
    const at = by[p.before !== undefined ? 0 : by.length - 1];
    if (moved.has(at)) refuse('They cannot go beside themselves: name another shot');
    const ids = all.map((s) => s.id);
    const order = reordered(ids, moved, p.before !== undefined ? { before: at } : { after: at });
    if (order.every((id, i) => id === ids[i])) refuse('They are there already');
    const heard = heardOver(doc, filmTimeline(doc));
    setShots(
      doc,
      order.map((id) => all.find((s) => s.id === id)!),
    );
    const film = filmTimeline(doc);
    const now = heardOver(doc, film);
    const others = [...heard].flatMap(([id, x]) => (now.get(id)?.over === x.over ? [] : x.strip));
    const music = others.filter((s) => s.bus === 'MUSIC').map((s) => s.name);
    const sounds = others.filter((s) => s.bus !== 'MUSIC').map((s) => s.name);
    const first = film.shots.find((s) => moved.has(s.shot.id));
    return {
      moved: moved.size,
      film_frame: first?.start ?? null,
      timecode: first ? filmTimecode(first.start, film.fps) : null,
      order: film.shots.slice(0, 200).map((s) => s.shot.name),
      to_do: [
        ...(sounds.length
          ? [`sound.design lays ${listed(sounds, 4)} anew: other shots than before are heard with them now`]
          : []),
        ...(music.length
          ? [`sound.score with replace writes the music for the new order (${listed(music, 4)})`]
          : []),
      ],
    };
  },
});

export function registerPaceOperators(reg: OperatorRegistry): void {
  reg.register(shotTime);
  reg.register(pacing);
  reg.register(reorder);
}
