import { getShots } from '../desk/shots';
import { ApprovedError, approvedMessage } from '../doc/approved';
import type { SceneDoc } from '../doc/scene-doc';
import type { ShotApproval, ShotData } from '../doc/types';
import { filmTimeline } from './timeline';
import { shownChange, shownParts, type ShownChange } from './shown';

/*
 * Shots somebody has approved. An operator that is told to change one is refused (doc/approved.ts holds the line, and
 * `keepApproved` here says so before anything is written); what changes one from outside, a lamp, the set, a character,
 * is found by film.check, which names it.
 */

/** What an operator is about to change: how long a shot is and how it joins the others, or what it shows. */
export type ShotChange = 'TIMING' | 'PICTURE';

/**
 * Refuses to go on when one of `shots` is approved and `change` would touch what is settled. An operator that writes
 * several things calls it before the first: nothing it has written is taken back when it fails later.
 */
export function keepApproved(
  doc: SceneDoc,
  shots: Iterable<string>,
  change: ShotChange,
  doing?: string,
): void {
  const approved = doc.approvedShots();
  if (!approved.size) return;
  const all = getShots(doc);
  for (const id of shots) {
    const a = approved.get(id);
    if (!a || (change === 'PICTURE' && a.what !== 'ALL')) continue;
    throw new ApprovedError(approvedMessage(all.find((s) => s.id === id)?.name ?? id, a, doing));
  }
}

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
