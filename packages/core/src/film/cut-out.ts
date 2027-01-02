import { getShots, setShots } from '../desk/shots';
import type { SceneDoc } from '../doc/scene-doc';
import type { ShotFilmData, StripData } from '../doc/types';
import { followsAction } from './cut';
import { keepingDirections } from './direction-times';
import { freeStripChannel } from './edit';
import { savedCameras } from './other-cuts';
import { filmFrameAfter, followCut, isBed, keepingDesign } from './ripple';
import { captionStrips } from './script-changes';
import { filmStrips, filmTimeline, type FilmShot, type FilmStrip, type FilmTimeline } from './timeline';

/*
 * Shots go out of the film. What belongs to their pictures goes with them: voices, steps, titles. What only hangs on
 * them passes to the shot that is there then: the score and the sound of a room, which last over shots that stay, the
 * title and the fade the film opens with, the credits after its end.
 */

/** What happens to the strips and joins of shots that go. */
export interface CutOut {
  /** Strips that go with their pictures. */
  goes: StripData[];
  /** Strips that pass to a shot that stays. */
  stays: StripData[];
}

export interface TakenOut extends CutOut {
  shots: number;
  /** Cameras that went too. */
  cameras: string[];
}

interface Plan extends CutOut {
  before: FilmTimeline;
  passing: (FilmStrip & { edge: 'OPENS' | 'ENDS' | null })[];
  /** What shots that stay take over from those that go. */
  joins: [shot: string, patch: Partial<ShotFilmData>][];
}

/** A strip that lasts so much beyond the shots that go (seconds), or half of its length, stays. */
const BEYOND_S = 1;

const hasOpening = (s: FilmShot): boolean => !!s.film.transition || s.gap > 0;

/** `anew`: other shots come in the place of these, with joins of their own. */
function planCutOut(doc: SceneDoc, ids: ReadonlySet<string>, anew = false): Plan {
  const before = filmTimeline(doc);
  const { shots, fps } = before;
  const staying = shots.filter((s) => !ids.has(s.shot.id));
  const approved = doc.approvedShots();
  const joins: Plan['joins'] = [];
  const handed = new Set<string>();
  shots.forEach((s, i) => {
    if (!ids.has(s.shot.id) || anew) return;
    const sameScene = (x: FilmShot | undefined) => !!x && !!s.film.scene && x.film.scene === s.film.scene;
    const next = shots.slice(i + 1).find((x) => !ids.has(x.shot.id));
    const last = shots.slice(0, i).findLast((x) => !ids.has(x.shot.id));
    const opens = !i || (!sameScene(shots[i - 1]) && sameScene(next));
    if (opens && next && hasOpening(s) && !hasOpening(next) && !approved.has(next.shot.id)) {
      const { transition, gap } = s.film;
      joins.push([next.shot.id, { transition, gap }]);
      handed.add(s.shot.id);
    }
    const ends = i === shots.length - 1 || (!sameScene(shots[i + 1]) && sameScene(last));
    const { transition_out } = s.film;
    if (ends && last && transition_out && !last.film.transition_out && !approved.has(last.shot.id))
      joins.push([last.shot.id, { transition_out }]);
  });
  const gone = shots.flatMap((s) =>
    ids.has(s.shot.id)
      ? [
          {
            scene: s.film.scene,
            from: s.start - (handed.has(s.shot.id) ? 0 : s.gap),
            to: s.start + s.length,
          },
        ]
      : [],
  );
  const ofScript = new Set(captionStrips(doc.listStrips()).map((s) => s.id));
  const passing: Plan['passing'] = [];
  const goes: StripData[] = [];
  const at = new Map(filmStrips(doc, before, { muted: true }).map((x) => [x.strip.id, x]));
  for (const strip of doc.listStrips()) {
    if (!strip.shot || !ids.has(strip.shot)) continue;
    const x = at.get(strip.id);
    if (!x || !(staying.length || anew)) {
      goes.push(strip);
      continue;
    }
    const end = x.start + x.length;
    // (other scenes that are made anew are there again when this one is)
    const { scene } = doc.getShotFilm(strip.shot);
    const mine = anew ? gone.filter((g) => g.scene === scene) : gone;
    const under = mine.reduce((n, g) => n + Math.max(0, Math.min(end, g.to) - Math.max(x.start, g.from)), 0);
    const beyond = x.length - under;
    const enough = followsAction(strip) ? x.length / 2 : Math.min(x.length / 2, BEYOND_S * fps);
    const ofFilm = (strip.type === 'TITLE' || strip.type === 'COLOR') && !ofScript.has(strip.id);
    const edge = !ofFilm
      ? null
      : strip.shot === shots[0].shot.id
        ? 'OPENS'
        : strip.shot === shots[shots.length - 1].shot.id
          ? 'ENDS'
          : null;
    if (x.length > 0 && beyond > 0 && beyond >= enough) passing.push({ ...x, edge: null });
    else if (edge) passing.push({ ...x, edge });
    else goes.push(strip);
  }
  return { before, passing, joins, goes, stays: passing.map((x) => x.strip) };
}

/** What would go with these shots, and what would stay. */
export const cutOutOf = (doc: SceneDoc, ids: ReadonlySet<string>): CutOut => planCutOut(doc, ids);

/** Takes shots out of the film with what belongs to their pictures; the rest keeps its moment in the film that is left. */
export const takeShotsOut = (
  doc: SceneDoc,
  ids: ReadonlySet<string>,
  o: { cameras: boolean },
): TakenOut & { music: string[] } =>
  keepingDesign(doc, () => {
    const plan = planCutOut(doc, ids);
    return { ...carryOut(doc, ids, plan, o.cameras), music: settle(doc, plan) };
  });

/** Takes shots out that others come for. Call what it gives when these are there: it lays what stays over them. */
export function replaceShots(doc: SceneDoc, ids: ReadonlySet<string>): () => void {
  const plan = planCutOut(doc, ids, true);
  carryOut(doc, ids, plan, true);
  return () => void keepingDesign(doc, () => settle(doc, plan));
}

/** Takes shots out with everything that hangs on them: for what was only just made. */
export const dropShots = (doc: SceneDoc, ids: ReadonlySet<string>): TakenOut =>
  carryOut(
    doc,
    ids,
    { goes: doc.listStrips().filter((s) => s.shot && ids.has(s.shot)), stays: [], joins: [] },
    true,
  );

/** Takes shots out and what goes with them; what stays hangs on shots that are gone until it is settled. */
function carryOut(
  doc: SceneDoc,
  ids: ReadonlySet<string>,
  plan: CutOut & Pick<Plan, 'joins'>,
  cameras: boolean,
): TakenOut {
  const all = getShots(doc);
  const gone = all.filter((s) => ids.has(s.id));
  const kept = all.filter((s) => !ids.has(s.id));
  keepingDirections(doc, () => setShots(doc, kept));
  const used = new Set([...kept.map((s) => s.camera), ...savedCameras(doc)]);
  const alone = cameras ? gone.flatMap((s) => (s.camera && !used.has(s.camera) ? [s.camera] : [])) : [];
  doc.removeObjects([...new Set(alone)]);
  for (const s of plan.goes) doc.removeStrip(s.id);
  for (const [shot, patch] of plan.joins) doc.updateShotFilm(shot, patch);
  for (const id of ids) doc.removeShotFilm(id);
  return { goes: plan.goes, stays: plan.stays, shots: gone.length, cameras: [...new Set(alone)] };
}

/** Lays what stays over the film there is now. Gives the names of music that was made for the film as it was. */
function settle(doc: SceneDoc, { before, passing }: Plan): string[] {
  const music = new Set(followCut(doc, before));
  const after = filmTimeline(doc);
  const [first, last] = [after.shots[0], after.shots[after.shots.length - 1]];
  if (!first) return [...music];
  const goes = filmFrameAfter(before, after);
  const ended = (film: FilmTimeline) => film.length - film.tail;
  /** What comes in the place of a shot, when a strip lies on it: one that leads into a scene stays with the scene. */
  const next = (shot: string, start: number, length: number): FilmShot | undefined => {
    const was = before.shots.find((s) => s.shot.id === shot)!;
    const old = new Set(before.shots.map((s) => s.shot.id));
    const then = before.shots.slice(was.index + 1).map((s) => s.shot.id);
    const s =
      after.shots.find((x) => was.film.scene && x.film.scene === was.film.scene && !old.has(x.shot.id)) ??
      after.shots.find((x) => then.includes(x.shot.id));
    return s && start < s.start + s.length && start + length > s.start ? s : undefined;
  };
  for (const { strip, start, length, edge } of passing) {
    const begins =
      edge === 'OPENS'
        ? start - before.shots[0].start + first.start
        : edge === 'ENDS'
          ? Math.max(0, start - ended(before) + ended(after))
          : goes(start);
    const bed = !edge && isBed(strip) && strip.frame_length > 0;
    const shift = (list: readonly [number, number][]) =>
      list.map(([f, v]): [number, number] => [goes(start + f) - begins, v]);
    const on =
      begins >= ended(after)
        ? last
        : (next(strip.shot!, begins, length) ??
          after.shots.findLast((s) => s.start - s.gap <= begins) ??
          first);
    const at = { start: begins, length };
    const taken =
      edge &&
      filmStrips(doc, after, { muted: true }).some(
        (x) => x.strip.channel === strip.channel && x.start < begins + length && x.start + x.length > begins,
      );
    doc.updateStrip(strip.id, {
      shot: on.shot.id,
      frame_start: begins - on.start,
      ...(bed
        ? {
            frame_length: Math.max(1, goes(start + length) - begins),
            envelope: shift(strip.envelope),
            ...(strip.pan_curve ? { pan_curve: shift(strip.pan_curve) } : {}),
          }
        : {}),
      ...(taken ? { channel: freeStripChannel(doc, strip.type, at, after) } : {}),
    });
    if (strip.type === 'SOUND' && strip.bus === 'MUSIC' && !bed) music.add(strip.name);
  }
  return [...music];
}
