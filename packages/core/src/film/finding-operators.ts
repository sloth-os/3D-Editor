import { z } from 'zod';
import type { SceneDoc } from '../doc/scene-doc';
import { getShots } from '../desk/shots';
import { defineOperator, type OperatorRegistry } from '../operators/registry';
import { acceptFindings, MAX_ACCEPTED, tellAgain } from './accepted';
import { filmChecks, type FilmFinding } from './checks';
import { listed, refuse, sceneNumberParam, shotOf } from './params';

/*
 * What film.check finds and somebody wants so: accepted with a reason, and told again (film/accepted.ts).
 */

function stripId(doc: SceneDoc, ref: string): string {
  const all = doc.listStrips();
  const s = all.find((x) => x.id === ref) ?? all.find((x) => x.name === ref);
  if (!s) return refuse(`Strip '${ref}' not found; there are ${listed(all.map((x) => x.name))}`, 'NOT_FOUND');
  return s.id;
}

const accept = defineOperator({
  id: 'film.finding_accept',
  label: 'Accept Finding',
  description:
    'Accepts what film.check finds as meant: the line crossed on purpose, the take that is long, the film without ' +
    'credits. It is no longer told, until it says something else: other people, another cut, a measure that has ' +
    'changed by more than a tenth. Say which by code and by shot, strip or scene (neither: every finding of this ' +
    'code in the film), and why. film.check {accepted: true} lists them with their reasons; remove tells them again.',
  category: 'Film',
  schema: z.object({
    code: z
      .string()
      .regex(/^[a-z][a-z_]{1,59}$/, 'a code like line_crossed')
      .describe('Code of the finding, as film.check gives it'),
    shot: z.string().min(1).max(200).optional().describe('Shot it is about, name or id'),
    strip: z.string().min(1).max(200).optional().describe('Strip it is about, name or id'),
    scene: sceneNumberParam.optional().describe('Every finding of this code in a scene of the script'),
    why: z
      .string()
      .trim()
      .min(1)
      .max(500)
      .optional()
      .describe('Why it is meant so, for whoever looks at the film later (needed to accept)'),
    by: z.string().trim().min(1).max(80).optional().describe('Who accepts it'),
    says: z
      .string()
      .min(1)
      .max(4000)
      .optional()
      .describe(
        'Its `message`. Needed for findings of the picture, the sound and the movement; of several with one code ' +
          'at a shot, it says which',
      ),
    remove: z.boolean().default(false).describe('Tell it again from now on'),
  }),
  execute(ctx, p) {
    const { doc } = ctx;
    const all = getShots(doc);
    if (p.scene !== undefined && (p.shot !== undefined || p.strip !== undefined))
      refuse('Pass a scene, or a shot or strip', 'INVALID_PARAMS');
    const shot = p.shot === undefined ? null : shotOf(doc, p.shot, all).id;
    const strip = p.strip === undefined ? null : stripId(doc, p.strip);
    const inScene = all.filter((s) => p.scene !== undefined && doc.getShotFilm(s.id).scene === p.scene);
    if (p.scene !== undefined && !inScene.length) refuse(`Scene ${p.scene} has no shots`, 'NOT_FOUND');
    const where = p.shot ? ` at shot ${p.shot}` : p.scene ? ` in scene ${p.scene}` : '';

    if (p.remove) {
      const told = tellAgain(doc, {
        code: p.code,
        shots: shot ? [shot] : inScene.length ? inScene.map((s) => s.id) : [null, ...all.map((s) => s.id)],
        ...(strip && { strip }),
        ...(p.says && { says: p.says }),
      });
      if (!told) refuse(`No ${p.code} is accepted${where}`, 'NOT_FOUND');
      return { told_again: told };
    }

    if (!p.why) refuse('Say why it is meant so: pass why', 'INVALID_PARAMS');
    const names = new Map(all.map((s) => [s.id, s.name]));
    const found: Pick<FilmFinding, 'code' | 'shot' | 'strip' | 'message'>[] =
      p.says && p.scene === undefined
        ? [{ code: p.code as FilmFinding['code'], shot, strip, message: p.says }]
        : filmChecks(doc, {
            ...(shot && { shots: [shot] }),
            ...(p.scene !== undefined && { scenes: [p.scene] }),
            accepted: true,
          }).filter((f) => f.code === p.code && (!shot || f.shot === shot) && (!strip || f.strip === strip));
    if (!found.length)
      refuse(
        `film.check finds no ${p.code}${where}. What it finds in the picture, the sound or the movement needs its ` +
          'message as says',
        'NOT_FOUND',
      );
    const late = acceptFindings(doc, found, { why: p.why!, by: p.by });
    if (late.length)
      refuse(`A shot, or the film beside its shots, keeps at most ${MAX_ACCEPTED} accepted findings`);
    return {
      accepted: found.map((f) => ({
        code: f.code,
        shot: f.shot && (names.get(f.shot) ?? null),
        strip: f.strip && (doc.getStrip(f.strip)?.name ?? null),
        says: f.message,
      })),
      why: p.why,
    };
  },
});

export function registerFindingOperators(reg: OperatorRegistry): void {
  reg.register(accept);
}
