import { z } from 'zod';
import { defineOperator, type OperatorRegistry } from '../operators/registry';
import { CallRunner } from './call-runner';
import { conformScenes } from './conform';
import { COVERAGE_STYLES } from './coverage';
import { listed, sceneNumberParam } from './params';

/** Registers film.conform, which runs other operators of `reg` when it is to finish. */
export function registerConform(reg: OperatorRegistry): void {
  reg.register(
    defineOperator({
      id: 'film.conform',
      label: 'Conform to Script',
      description:
        'Brings the shots of a rewritten scene up to date with its script: compares lines and action with those the ' +
        'shots know, by their words. Shots whose lines stay keep camera, light and acting; they get the time other ' +
        'words need. New lines and action go into the shots beside them where these show who speaks or acts, else they ' +
        'get shots of their own. Shots of which nothing is left are named. Without apply it only tells what it would do.',
      category: 'Film',
      redoable: true,
      schema: z.object({
        scene: z
          .union([sceneNumberParam, z.array(sceneNumberParam).min(1).max(500)])
          .optional()
          .describe('Number of the scene, or a list; without it every scene that was rewritten'),
        apply: z.boolean().default(false).describe('true: do it; false: only tell'),
        style: z
          .enum(COVERAGE_STYLES)
          .optional()
          .describe('How new shots are planned (film.shots_from_script); default: as the scene was'),
        pace: z
          .number()
          .min(0.25)
          .max(4)
          .optional()
          .describe('2 cuts new action twice as fast; default: as the scene was cut'),
        remove: z
          .boolean()
          .default(false)
          .describe('With apply: take shots of which nothing is left out of the film'),
        finish: z
          .boolean()
          .default(false)
          .describe(
            'With apply: also run what it names as next: new lines spoken, the scene acted, subtitles laid again',
          ),
      }),
      execute(ctx, p) {
        const r = conformScenes(ctx, {
          scenes: p.scene === undefined ? undefined : typeof p.scene === 'string' ? [p.scene] : p.scene,
          style: p.style,
          pace: p.pace,
          remove: p.remove,
          apply: p.apply,
        });
        for (const w of r.warnings) ctx.report('WARNING', w);
        const some = r.scenes.filter((s) => s.parts.length);
        if (!some.length) ctx.report('INFO', 'The shots are as the script has them');
        for (const s of some) {
          const open = s.parts.filter((x) => x.not_done);
          if (open.length)
            ctx.report(
              'WARNING',
              `Scene ${s.number}: ${open.length} not done: ${listed([...new Set(open.map((x) => x.not_done!))], 3)}`,
            );
          const blind = s.made.flatMap((x) => (x.no_camera ? [`${x.name} (${x.no_camera})`] : []));
          if (blind.length)
            ctx.report('WARNING', `Scene ${s.number}: planned without a camera: ${listed(blind, 3)}`);
          const unmade = s.made.flatMap((x) => (x.missing ? [`'${x.missing}' (${x.name})`] : []));
          if (unmade.length)
            ctx.report(
              'WARNING',
              `No object is called ${listed(unmade, 3)}: ${unmade.length > 1 ? 'these shots show' : 'this shot shows'} the ` +
                'place instead. Make it, as an object or an effect (fx.add); film.shots_from_script then gives the shot its camera',
            );
          if (s.approved && !(p.apply && p.finish))
            ctx.report(
              'WARNING',
              `Scene ${s.number}: ${listed(s.approved)} ${s.approved.length > 1 ? 'are' : 'is'} approved, so the scene is ` +
                'not acted anew: nobody acts what is new in it. film.approve {"shots", "remove": true} takes the approval ' +
                `back, then film.perform {"scene": "${s.number}"}`,
            );
          if (p.apply && s.left_over.length)
            ctx.report(
              'INFO',
              `Scene ${s.number}: nothing is left of ${listed(s.left_over)}; remove: true takes ${s.left_over.length > 1 ? 'them' : 'it'} out`,
            );
        }
        if (r.went.length)
          ctx.report(
            'INFO',
            `${p.apply ? 'Went' : 'Would go'} with the shots taken out: ${listed(
              r.went.map((x) => `'${x.strip}' (${x.shot})`),
              6,
            )}`,
          );
        const run = new CallRunner(reg, ctx);
        if (p.apply && p.finish) for (const s of some) for (const call of s.next) run.run(call);
        for (const l of run.log) if (l.failed) ctx.report('WARNING', `${l.operator}: ${l.failed}`);
        const done = new Set(run.log.filter((l) => !l.failed).map((l) => `${l.operator} ${l.params.scene}`));
        const { sounds, music, went, warnings: _told, ...rest } = r;
        return {
          ...rest,
          scenes: r.scenes.map((s) => ({
            ...s,
            next: s.next.filter((c) => !done.has(`${c.operator} ${c.params.scene}`)),
          })),
          ...(went.length ? { went_with_shots: went } : {}),
          ...(sounds.length || music.length
            ? {
                to_do: [
                  ...(sounds.length
                    ? [
                        `sound.design makes ${listed(sounds, 4)} again: what they follow lasts another time now`,
                      ]
                    : []),
                  ...(music.length
                    ? [`sound.score with replace writes the music for the new length (${listed(music, 4)})`]
                    : []),
                ],
              }
            : {}),
          ...(run.log.length
            ? {
                ran: run.log.map(({ operator, params, warnings, failed }) => ({
                  operator,
                  params,
                  ...(warnings.length ? { warnings: warnings.slice(0, 5) } : {}),
                  ...(failed ? { failed } : {}),
                })),
              }
            : {}),
        };
      },
    }),
  );
}
