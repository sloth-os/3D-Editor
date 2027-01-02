import type { ShotApproval, ShotFilmData } from './film-types';
import type { ShotData } from './types';
import { jsonEqual } from '../util/json';

/*
 * A shot somebody has approved stays as it is: whoever writes shots is refused here, at the two places every change of
 * a shot goes through (desk/shots.ts setShots, SceneDoc.updateShotFilm), until the approval is taken back. TIMING
 * settles its length, its speed and how it joins its neighbours, ALL also what it shows. What changes a shot from
 * outside (a lamp, the set, a character) is not refused: film.check tells it (film/shown.ts).
 */

/** What is settled of a shot's record in the film, by what is approved. */
const TIMING_FILM = ['gap', 'speed', 'hold', 'transition', 'transition_out'] as const;
const ALL_FILM = [
  ...TIMING_FILM,
  'sets',
  'world',
  'lights',
  'objects',
  'materials',
  'wears',
  'hour',
  'through_plants',
  'look',
  'plate',
] as const;
/** What is settled of its place in the scene with ALL, beside its length. */
const ALL_SHOT = [
  'camera',
  'framing',
  'angle',
  'height',
  'move',
  'lens_mm',
  'subjects',
  'layout',
  'pre_roll',
] as const;

/** An attempt to change what somebody has approved. */
export class ApprovedError extends Error {
  override name = 'ApprovedError';
}

/** Who has approved what of a shot, and what to do about it. */
export function approvedMessage(name: string, a: ShotApproval, doing = 'it cannot be changed'): string {
  const who = a.by ? ` by ${a.by}` : '';
  const part = a.what === 'TIMING' ? 'The timing of shot' : 'Shot';
  return (
    `${part} ${name} is approved${who} (${a.at.slice(0, 10)}): ${doing} until the approval is taken back ` +
    `(film.approve {"shots": ["${name}"], "remove": true})`
  );
}

/** Refuses a change of what is settled of a shot's record in the film. */
export function keepApprovedFilm(
  name: string,
  a: ShotApproval,
  now: ShotFilmData,
  patch: Partial<ShotFilmData>,
): void {
  for (const k of a.what === 'ALL' ? ALL_FILM : TIMING_FILM)
    if (patch[k] !== undefined && !jsonEqual(patch[k] ?? null, now[k] ?? null))
      throw new ApprovedError(approvedMessage(name, a, `its ${k.replace('_', ' ')} stays`));
}

const length = (s: ShotData): number => Math.round(s.frame_end) - Math.round(s.frame_start);

/** Refuses a list of shots in which an approved one is gone, off, longer, shorter, or in another order. */
export function keepApprovedShots(
  approved: ReadonlyMap<string, ShotApproval>,
  was: readonly ShotData[],
  next: readonly ShotData[],
): void {
  if (!approved.size) return;
  const now = new Map(next.map((s) => [s.id, s]));
  for (const s of was) {
    const a = approved.get(s.id);
    if (!a) continue;
    const to = now.get(s.id);
    const refuse = (doing: string): never => {
      throw new ApprovedError(approvedMessage(s.name, a, doing));
    };
    if (!to) return refuse('it stays in the film');
    if (to.enabled !== s.enabled) refuse(`it stays ${s.enabled ? 'on' : 'off'}`);
    if (length(to) !== length(s)) refuse('its length stays');
    if (a.what === 'ALL')
      for (const k of ALL_SHOT)
        if (!jsonEqual(to[k], s[k])) refuse(`its ${k.replace('_mm', '').replace('_', ' ')} stays`);
  }
  const order = (list: readonly ShotData[]) => list.filter((s) => approved.has(s.id)).map((s) => s.id);
  const [before, after] = [order(was), order(next)];
  const moved = before.findIndex((id, i) => id !== after[i]);
  if (moved >= 0) {
    const s = was.find((x) => x.id === before[moved])!;
    throw new ApprovedError(
      approvedMessage(s.name, approved.get(s.id)!, 'its place among the approved shots stays'),
    );
  }
}
