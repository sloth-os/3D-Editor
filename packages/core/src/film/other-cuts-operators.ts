import { z } from 'zod';
import { defineOperator, type OperatorRegistry } from '../operators/registry';
import {
  FIRST_CUT,
  MAX_CUTS,
  dropCut,
  enterCut,
  findCut,
  keepCut,
  presentCut,
  readCut,
  savedCuts,
  type SavedCut,
} from './other-cuts';
import { refuse } from './params';

/* Other cuts of the film over the same scene (film/other-cuts.ts). */

const cutName = (about: string) =>
  z
    .string()
    .trim()
    .min(1)
    .max(80)
    .regex(/^\P{Cc}+$/u, 'a name has no control characters')
    .describe(about);

const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();
const told = (c: SavedCut) => ({ name: c.name, shots: c.shots.length, seconds: c.seconds });

const list = defineOperator({
  id: 'film.cuts',
  label: 'List Cuts',
  description:
    'The cuts of the film over the same scene: the one that is in the film, and those put aside ' +
    '(film.cut_save), each with its shots and seconds.',
  category: 'Film',
  undo: false,
  schema: z.object({}),
  execute: ({ doc }) => ({
    present: told(readCut(doc, presentCut(doc))),
    aside: savedCuts(doc).map(told),
  }),
});

const save = defineOperator({
  id: 'film.cut_save',
  label: 'Keep a Cut',
  description:
    'Puts a copy of the cut aside under a name: the shots and their settings, strips, titles and markers. Go on ' +
    'with the film and try another order; film.cut_use brings the kept one back. Cameras, people and their acting ' +
    'are the scene’s, and shared by all cuts.',
  category: 'Film',
  schema: z.object({
    name: cutName('What the copy is called, e.g. "Short version"'),
    replace: z.boolean().default(false).describe('Write over the cut that has this name'),
  }),
  execute({ doc }, p) {
    if (same(p.name, presentCut(doc)))
      refuse(`The cut in the film is called '${presentCut(doc)}' itself: give the copy another name`);
    if (findCut(doc, p.name) && !p.replace)
      refuse(
        `There is a cut '${p.name}' already: take another name, or write over it with \`replace: true\``,
      );
    if (!findCut(doc, p.name) && savedCuts(doc).length >= MAX_CUTS)
      refuse(`${MAX_CUTS} cuts are put aside, the most there may be: remove one first (film.cut_remove)`);
    const cut = readCut(doc, p.name);
    if (!cut.shots.length && !cut.strips.length) refuse('The film has no shots and no strips yet');
    keepCut(doc, cut);
    return { kept: told(cut), present: presentCut(doc) };
  },
});

const use = defineOperator({
  id: 'film.cut_use',
  label: 'Use a Cut',
  description:
    'Makes a cut that was put aside the one in the film. The present one is put aside first, under its own name ' +
    `('${FIRST_CUT}' until it gets another with present_as), so that nothing is lost. Approvals go and come with ` +
    'the cut they were given in.',
  category: 'Film',
  schema: z.object({
    name: cutName('The cut to use (film.cuts lists them)'),
    present_as: cutName('Another name for the present cut').optional(),
  }),
  execute({ doc, report }, p) {
    const cut = findCut(doc, p.name);
    const others = savedCuts(doc);
    if (!cut)
      return refuse(
        same(p.name, presentCut(doc))
          ? `'${presentCut(doc)}' is in the film already`
          : `There is no cut '${p.name}'` +
              (others.length
                ? `; there are ${others.map((c) => `'${c.name}'`).join(', ')}`
                : ': none was put aside'),
        'NOT_FOUND',
      );
    const as = p.present_as ?? presentCut(doc);
    if (same(as, cut.name) || others.some((c) => same(c.name, as)))
      refuse(`There is a cut '${as}' already: give the present one another name with \`present_as\``);
    if (!same(as, presentCut(doc))) dropCut(doc, presentCut(doc));
    keepCut(doc, readCut(doc, as));
    const miss = enterCut(doc, cut);
    if (miss.cameras.length)
      report('WARNING', `The cameras of these shots are gone from the scene: ${miss.cameras.join(', ')}`);
    if (miss.sounds.length)
      report('WARNING', `These strips play sounds that are gone from the project: ${miss.sounds.join(', ')}`);
    return { present: told(cut), aside: as };
  },
});

const remove = defineOperator({
  id: 'film.cut_remove',
  label: 'Remove a Cut',
  description: 'Removes a cut that was put aside. The film and the other cuts stay as they are.',
  category: 'Film',
  schema: z.object({ name: cutName('The cut to remove (film.cuts lists them)') }),
  execute({ doc }, p) {
    const cut = findCut(doc, p.name);
    if (!cut)
      return refuse(
        same(p.name, presentCut(doc))
          ? `'${presentCut(doc)}' is the cut in the film: use another one first (film.cut_use)`
          : `There is no cut '${p.name}'`,
        'NOT_FOUND',
      );
    dropCut(doc, cut.name);
    return { removed: cut.name };
  },
});

export function registerOtherCutsOperators(reg: OperatorRegistry): void {
  for (const op of [list, save, use, remove]) reg.register(op);
}
