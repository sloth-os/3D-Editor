import type { SceneDoc } from '../doc/scene-doc';
import type { ShotApproval, ShotData } from '../doc/types';
import { filmTimeline } from './timeline';
import { shownChange, shownParts, type ShownChange } from './shown';

/*
 * Shots somebody has approved. An operator that is told to change one is refused (doc/approved.ts, film/settled.ts);
 * what changes one from outside, a lamp, the set, a character, is found by film.check, which names it.
 */

/** Keeps somebody's word that these shots are as they should be, with what they show now. */
export function approveShots(
  doc: SceneDoc,
  shots: readonly ShotData[],
  said: Pick<ShotApproval, 'what' | 'by' | 'note'>,
): void {
  const film = filmTimeline(doc);
  const at = new Date().toISOString();
  for (const shot of shots) {
    const frames = film.shots.find((s) => s.shot.id === shot.id)?.length ?? 0;
    doc.updateShotFilm(shot.id, {
      approved: {
        what: said.what,
        ...(said.by ? { by: said.by } : {}),
        at,
        ...(said.note ? { note: said.note } : {}),
        frames,
        ...(said.what === 'ALL' ? { shown: shownParts(doc, shot) } : {}),
      },
    });
  }
}

/** An approval as it is told: without the words for what the shot showed. */
export function approvalTold(a: ShotApproval): Pick<ShotApproval, 'what' | 'by' | 'at' | 'note'> {
  return { what: a.what, ...(a.by ? { by: a.by } : {}), at: a.at, ...(a.note ? { note: a.note } : {}) };
}

/** What has become of an approved shot: its frames then and now when they differ, and what it shows otherwise. */
export interface ApprovedChange extends ShownChange {
  frames: [then: number, now: number] | null;
}

/** What is other than it was when `shot` was approved; null: nothing. */
export function sinceApproval(
  doc: SceneDoc,
  shot: ShotData,
  a: ShotApproval,
  frames: number,
): ApprovedChange | null {
  const seen: ShownChange = a.shown
    ? shownChange(a.shown, shownParts(doc, shot))
    : { changed: [], gone: [], fresh: [] };
  const other = frames !== a.frames;
  if (!other && !seen.changed.length && !seen.gone.length && !seen.fresh.length) return null;
  return { ...seen, frames: other ? [a.frames, frames] : null };
}
