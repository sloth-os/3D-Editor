import { getShots } from '../desk/shots';
import { ApprovedError, approvedMessage } from '../doc/approved';
import type { SceneDoc } from '../doc/scene-doc';
import type { ShotFilmData } from '../doc/types';

/*
 * What an operator asks before it changes shots: whether somebody has approved one of them (film/approve.ts). The
 * writers of a shot refuse by themselves (doc/approved.ts), but nothing an operator has written before is taken back
 * then: one that writes several things asks here first.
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

/** The shots of a script scene that show what they show by somebody's word (approved with ALL). */
export function settledInScene(doc: SceneDoc, scene: string): string[] {
  return [...doc.approvedShots()]
    .filter(([id, a]) => a.what === 'ALL' && doc.getShotFilm(id).scene === scene)
    .map(([id]) => id);
}

/** Changes what the film keeps of several shots, or none of them when one is approved and would change. */
export function updateShotFilms(
  doc: SceneDoc,
  patches: readonly (readonly [shot: string, patch: Partial<ShotFilmData>])[],
): void {
  for (const [id, patch] of patches) doc.checkShotFilm(id, patch);
  for (const [id, patch] of patches) if (Object.keys(patch).length) doc.updateShotFilm(id, patch);
}
