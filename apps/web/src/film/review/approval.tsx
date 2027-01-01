import type { FilmShot, ShotApproval } from '@3d-editor/core';
import { prefs } from '../../app/prefs';
import { run } from '../../editor/editor';
import { EnumButtons, Row } from '../../ui/fields/fields';

/*
 * Shots somebody has approved, as one sees and says it in the browser: in the settings of a shot, on its card in the
 * overview, on its clip in the edit, and with what the checks found.
 */

type Settled = 'NO' | ShotApproval['what'];

const CHOICES: { value: Settled; label: string }[] = [
  { value: 'NO', label: 'No' },
  { value: 'TIMING', label: 'The cut' },
  { value: 'ALL', label: 'All of it' },
];

/** Who approved what of a shot, and when. */
export function approvalWords(a: ShotApproval): string {
  const day = new Date(a.at).toLocaleDateString([], { dateStyle: 'medium' });
  return (
    `${a.what === 'TIMING' ? 'Its cut is approved' : 'Approved'}${a.by ? ` by ${a.by}` : ''}, ${day}` +
    (a.note ? `: “${a.note}”` : '')
  );
}

/** Approves shots in the name of who sits here, or takes their approval back. */
export function approve(shots: readonly string[], what: Settled): boolean {
  const by = prefs.peek().userName;
  return !!run(
    'film.approve',
    { shots: [...shots], ...(what === 'NO' ? { remove: true } : { what, ...(by ? { by } : {}) }) },
    'ui',
  );
}

/** Whether shots are approved, as a choice, and who said so. */
export function ApprovalRow({ shots }: { shots: readonly FilmShot[] }) {
  const now = new Set(shots.map((x): Settled => x.film.approved?.what ?? 'NO'));
  const [first] = now;
  const said = shots.length === 1 ? shots[0]!.film.approved : null;
  return (
    <>
      <Row label="Approved" title="What is approved stays as it is: whatever would change it is refused">
        <EnumButtons
          // (several shots that differ: none of the three)
          value={now.size === 1 ? first! : ('' as Settled)}
          options={CHOICES}
          testId="shot-approved"
          onChange={(what) => {
            if (what !== 'NO' || now.size > 1 || first !== 'NO')
              approve(
                shots.map((x) => x.shot.id),
                what,
              );
          }}
        />
      </Row>
      {said && (
        <p class="hint" data-testid="shot-approval">
          {approvalWords(said)}.
        </p>
      )}
    </>
  );
}
