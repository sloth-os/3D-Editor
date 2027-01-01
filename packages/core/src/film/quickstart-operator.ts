import { z } from 'zod';
import { COVERAGE_STYLES } from './coverage';
import { getShots } from '../desk/shots';
import { defineOperator, type OperatorRegistry } from '../operators/registry';
import { parseFountain } from './fountain';
import type { SceneDoc } from '../doc/scene-doc';
import { runThrough } from '../clips/follow-track';
import { markAccepted } from './accepted';
import { motionSteps } from './motion-findings';
import { refuse } from './params';
import { CallRunner } from './call-runner';
import { QUICKSTART_STAGES, quickstart, quickstartReport } from './quickstart';
import { FILM_TEMPLATES, filmTemplate } from './templates';
import { scriptScenes } from './scenes';

/** More findings about movement than this are not told at once. */
const MOST_TOLD = 20;

const LIST = FILM_TEMPLATES.map((t) => `${t.id} (${t.label}: ${t.genre}, ${t.logline})`).join('; ');

/** Whether a film's script is still that of a story; the breakdown has written numbers into its headings. */
function sameStory(story: string, script: string): boolean {
  const plain = (text: string): string => text.replace(/[ \t]*#[\w.-]+#[ \t]*$/gm, '').trim();
  return plain(story) === plain(script);
}

/** What watching everybody move finds (film.check {motion}), once all of it is there. */
const movement = (doc: SceneDoc) =>
  markAccepted(doc, runThrough(motionSteps(doc)))
    .filter((f) => !f.accepted)
    .slice(0, MOST_TOLD)
    .map(({ code, frame, message, fix, call }) => ({ code, frame, message, fix, ...(call ? { call } : {}) }));

/** Registers film.quickstart, which runs other operators of `reg`. */
export function registerQuickstart(reg: OperatorRegistry): void {
  reg.register(
    defineOperator({
      id: 'film.quickstart',
      label: 'New Film',
      description:
        'Makes a film to begin with, from a ready one-minute story or from your own script: cast, sets, effects, shots with ' +
        'cameras, voices, acting, light, title, credits, subtitles, music and sounds, all of it to be changed afterwards. ' +
        'Without parameters for a story or a script it goes on with the film there is. Everything takes one to ' +
        'three minutes: where a call may not last so long, make it with `to: "SHOTS"` and call it again without.',
      category: 'Film',
      schema: z.object({
        template: z.string().min(1).max(60).optional().describe(`A ready story: ${LIST}`),
        script: z.string().min(1).max(200_000).optional().describe('Or your own script, in Fountain'),
        title: z.string().max(200).optional().describe('Title of the film'),
        author: z.string().max(200).optional().describe('Who makes it, for title and credits'),
        logline: z.string().max(1000).optional().describe('The story in a sentence, kept with the film'),
        style: z
          .enum(COVERAGE_STYLES)
          .optional()
          .describe('How it is cut (film.shots_from_script); default: as the story wants it'),
        look: z
          .string()
          .max(60)
          .optional()
          .describe("A look of look.apply_preset; default: the story's, else storybook"),
        to: z
          .enum(QUICKSTART_STAGES)
          .default('FILM')
          .describe(
            'How far: SCRIPT with what it calls for; SHOTS: people, places and the shots; FILM: also voices, acting, light, ' +
              'titles, music, sounds. Call it again without a story to go on',
          ),
        surfaces: z
          .boolean()
          .default(false)
          .describe(
            'With FILM: wood, stone and cloth on sets and people (texture.dress) in place of plain colours. Takes about ' +
              '10 s a set, and the pictures as many megabytes',
          ),
        replace: z
          .boolean()
          .default(false)
          .describe('Put the story in the place of the script and shots there are'),
      }),
      execute(ctx, p) {
        const { doc } = ctx;
        if (p.template && p.script) refuse('Give a template or a script, not both');
        const has = doc.getScript().trim();
        const asked = p.template ? filmTemplate(p.template) : null;
        if (p.template && !asked) refuse(`There is no story '${p.template}'. There are ${LIST}`, 'NOT_FOUND');
        const text = asked?.script ?? p.script ?? null;
        if (!text && !has) refuse(`Name a story (template) or give a script. Stories: ${LIST}`);
        if (text && text.trim() !== has && (has || getShots(doc).length) && !p.replace)
          refuse(
            'The project has a film already. Leave the story out to go on with it, or say replace: true to put this one in its place',
          );
        if (text && !scriptScenes(parseFountain(text)).some((s) => s.heading))
          refuse('The script has no scene: a scene begins with a heading such as INT. KITCHEN - DAY');
        const run = new CallRunner(reg, ctx);
        if (text && text.trim() !== has && getShots(doc).length)
          run.run({
            operator: 'desk.shot_remove',
            params: { shots: getShots(doc).map((s) => s.id), delete_cameras: true },
          });
        const now = doc.getFilm();
        // a story that was begun before goes on as it began
        const template =
          asked ?? (text ? null : (FILM_TEMPLATES.find((t) => sameStory(t.script, has)) ?? null));
        const written = parseFountain(text ?? has)
          .title_page.find((x) => /^title$/i.test(x.key))
          ?.value.replace(/[*_]/g, '')
          .replace(/\s+/g, ' ')
          .trim();
        const { guessed } = quickstart(run, doc, {
          template,
          script: text,
          title: p.title ?? (text ? null : now.title || null) ?? template?.label ?? written ?? 'Untitled',
          author: p.author ?? now.author,
          logline: p.logline ?? (text ? '' : now.logline) ?? '',
          look: p.look ?? template?.look ?? 'storybook',
          style: p.style ?? template?.style ?? 'CLASSIC',
          to: p.to,
          surfaces: p.surfaces,
        });
        if (guessed.length)
          ctx.report(
            'WARNING',
            `Nobody knows the place of scene ${guessed.join(', ')}: it plays in a meadow for now. set.create {scene} gives it another`,
          );
        const failed = run.log.filter((l) => l.failed);
        for (const l of failed) ctx.report('WARNING', `${l.operator}: ${l.failed}`);
        // nobody has chosen the last thing that was put into a place: who opens the film finds nothing selected
        ctx.state.selectedIds = [];
        ctx.state.activeId = null;
        return {
          ...quickstartReport(doc),
          ...(p.to === 'FILM' ? { movement: movement(doc) } : {}),
          made_by: run.log.map((l) => ({
            operator: l.operator,
            params: l.operator === 'film.script_set' ? {} : l.params,
            ...(l.warnings.length ? { warnings: l.warnings.slice(0, 5) } : {}),
            ...(l.failed ? { failed: l.failed } : {}),
          })),
        };
      },
    }),
  );
}
