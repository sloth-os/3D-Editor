import { z } from 'zod';
import { getShots } from '../desk/shots';
import { defineOperator, type OperatorRegistry } from '../operators/registry';
import { approveShots } from './approve';
import { asList, listed, refs, refuse, sceneNumberParam, shotOf } from './params';

/* Approving shots, and taking an approval back (film/approve.ts). */

const approve = defineOperator({
  id: 'film.approve',
  label: 'Approve Shots',
  description:
    'Says that shots are as they should be, so that they stay so. TIMING: their length, speed, gaps and transitions ' +
    'stay; ALL: also what they show, camera, staging, light and look. From then on every operator that is told to ' +
    'change such a shot refuses and says who approved it. What changes it from outside (a lamp, the set, a ' +
    'character, the look of the film) is not refused: film.check tells it as approved_changed, and names what ' +
    'changed. Approve it again when that is fine; remove takes the approval back. Without shots or scene: every ' +
    'shot of the film.',
  category: 'Film',
  schema: z.object({
    shots: refs('Shots, names or ids').optional(),
    scene: sceneNumberParam.optional().describe('Every shot of a scene of the script'),
    what: z.enum(['ALL', 'TIMING']).default('ALL').describe('What is settled: everything, or the cut alone'),
    by: z.string().trim().min(1).max(80).optional().describe('Who approves'),
    note: z.string().trim().min(1).max(500).optional().describe('A word about it'),
    remove: z.boolean().default(false).describe('Take the approval back: they may change again'),
  }),
  execute(ctx, p) {
    const { doc } = ctx;
    const all = getShots(doc);
    if (p.shots !== undefined && p.scene !== undefined) refuse('Pass shots or a scene', 'INVALID_PARAMS');
    const shots =
      p.shots !== undefined
        ? asList(p.shots).map((r) => shotOf(doc, r, all))
        : all.filter((s) => p.scene === undefined || doc.getShotFilm(s.id).scene === p.scene);
    if (!shots.length)
      refuse(
        p.scene === undefined ? 'There are no shots to approve' : `No shot belongs to scene ${p.scene}`,
        'NOT_FOUND',
      );
    const approved = doc.approvedShots();
    if (p.remove) {
      const had = shots.filter((s) => approved.has(s.id));
      if (!had.length)
        refuse(`${listed(shots.map((s) => s.name))}: ${shots.length > 1 ? 'none is' : 'not'} approved`);
      for (const s of had) doc.updateShotFilm(s.id, { approved: null });
      return { taken_back: had.map((s) => s.name) };
    }
    const off = shots.filter((s) => !s.enabled);
    if (off.length && p.shots !== undefined)
      ctx.report('WARNING', `Switched off, they stay out of the film: ${listed(off.map((s) => s.name))}`);
    approveShots(doc, shots, p);
    return { approved: shots.map((s) => s.name), what: p.what, ...(p.by ? { by: p.by } : {}) };
  },
});

export function registerApproveOperators(reg: OperatorRegistry): void {
  reg.register(approve);
}
