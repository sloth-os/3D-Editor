import { z } from 'zod';
import type { SceneDoc } from '../doc/scene-doc';
import type { FilmSceneInfo } from '../doc/types';
import { defaultSceneInfo } from '../doc/film-defaults';
import { requireCharacter, updateCharacter } from '../character/character';
import { clothesNamed, meantToWear, type MeantToWear } from '../character/outfits';
import type { CharacterSpec } from '../character/spec';
import { USUAL_OUTFIT } from '../character/worn';
import { getShots } from '../desk/shots';
import { defineOperator, type OperatorRegistry } from '../operators/registry';
import { filmBreakdown } from './breakdown';
import { asList, listed, refs, refuse, sceneNumberParam, shotOf } from './params';
import { keepApproved, settledInScene } from './settled';
import { roleActor } from './stage-shots';

/* Costumes: what the people of the film wear in a scene or from a shot on (FilmSceneInfo.wears, ShotFilmData.wears). */

/** What somebody wears in a scene as it is stored: an outfit's name, or the usual clothes. */
const wornInScene = (doc: SceneDoc, scene: string, actor: string): string =>
  doc.getFilm().scenes[scene]?.wears?.[actor] ?? USUAL_OUTFIT;

const without = (
  wears: Readonly<Record<string, string>> | undefined,
  actor: string,
): Record<string, string> => {
  const { [actor]: _, ...rest } = wears ?? {};
  return rest;
};

/** Somebody who is to change, with the outfits they get for it. */
interface Dressing {
  id: string;
  name: string;
  spec: CharacterSpec;
  made: Record<string, NonNullable<MeantToWear['make']>>;
  lacks: Set<string>;
}

/** The outfit a word means for somebody, over what they have on; what is to be made is kept in `d`. */
function wanted(d: Dressing, words: string, over: string): string {
  const spec = { ...d.spec, outfits: { ...d.spec.outfits, ...d.made } };
  const meant = meantToWear(spec, d.name, words, over);
  for (const x of meant.lacks) d.lacks.add(x);
  if (meant.make) d.made[meant.name] = meant.make;
  return meant.name;
}

const costume = defineOperator({
  id: 'film.costume',
  label: 'Costume',
  description:
    'Say what people wear in a scene of the script or in single shots (from the one on in which a coat is put on): an ' +
    "outfit by its name, 'usual', or words of the script, from which an outfit is made for who does not have it yet: " +
    '"striped pyjamas", "winter clothes", "a red coat and boots", "without her hat". Garments go over what is worn ' +
    'there: over the usual clothes in a scene, over those of its scene in a shot. Poses, walks, faces and cameras stay. ' +
    'character.outfit changes an outfit piece by piece.',
  category: 'Film',
  redoable: true,
  schema: z.object({
    scene: z
      .union([sceneNumberParam, z.array(sceneNumberParam).min(1).max(500)])
      .optional()
      .describe('Number of the script scene, or several: all their shots show it'),
    shots: refs('Only these shots, names or ids: it counts over what is worn in their scene').optional(),
    who: refs('Who wears it: names of the cast, or of characters'),
    wears: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .nullable()
      .describe(
        "The name of an outfit, 'usual' for the clothes they wear as a rule, or words an outfit is made from; null: " +
          'nothing is said any more (a shot shows what is worn in its scene, a scene the usual clothes)',
      ),
  }),
  execute(ctx, p) {
    const { doc } = ctx;
    if ((p.scene === undefined) === (p.shots === undefined))
      refuse('Say where it is worn: give `scene` or `shots`, one of the two');
    const film = doc.getFilm();
    const numbers = p.scene === undefined ? [] : [...new Set([p.scene].flat())];
    const all = getShots(doc);
    const known = new Set([
      ...(numbers.length ? filmBreakdown(doc).scenes.map((s) => s.number) : []),
      ...all.map((s) => doc.getShotFilm(s.id).scene).filter(Boolean),
      ...Object.keys(film.scenes),
    ]);
    for (const n of numbers)
      if (!known.has(n))
        refuse(
          known.size
            ? `The film has no scene ${n}; its scenes are ${listed([...known])}`
            : `The film has no scenes yet: write its script, or give the shots instead`,
          'NOT_FOUND',
        );
    const shots = p.shots === undefined ? [] : asList(p.shots).map((s) => shotOf(doc, s, all));
    const people = asList(p.who).map((ref): Dressing => {
      const actor = roleActor(doc, ref) ?? ref;
      if (!doc.resolveObject(actor))
        refuse(
          `Nobody in the scene is '${ref}'; the cast: ${listed(film.cast.map((r) => r.name))}. character.create makes ` +
            'somebody, film.role says whom they play',
          'NOT_FOUND',
        );
      const { meta, spec } = requireCharacter(doc, actor);
      return { id: meta.id, name: meta.name, spec, made: {}, lacks: new Set() };
    });

    // everything is known before anything is written
    const plan = people.map((d) => ({
      d,
      scenes: numbers.map((n) => [n, p.wears === null ? null : wanted(d, p.wears, USUAL_OUTFIT)] as const),
      shots: shots.map((s) => {
        const in_scene = wornInScene(doc, doc.getShotFilm(s.id).scene, d.id);
        return [s, p.wears === null ? null : wanted(d, p.wears, in_scene)] as const;
      }),
    }));
    keepApproved(
      doc,
      [...shots.map((s) => s.id), ...numbers.flatMap((n) => settledInScene(doc, n))],
      'PICTURE',
    );

    const warnings: string[] = [];
    for (const { d } of plan) {
      if (Object.keys(d.made).length) {
        const r = updateCharacter(doc, d.id, { outfits: { ...d.spec.outfits, ...d.made } });
        warnings.push(...r.warnings);
      }
      if (d.lacks.size) warnings.push(`Left out, the wardrobe has none: ${[...d.lacks].join(', ')}`);
    }
    if (numbers.length) {
      const scenes: Record<string, FilmSceneInfo> = { ...doc.getFilm().scenes };
      for (const { d, scenes: at } of plan)
        for (const [n, name] of at) {
          const info = { ...defaultSceneInfo(), ...scenes[n] };
          scenes[n] = {
            ...info,
            wears: { ...without(info.wears, d.id), ...(name !== null && { [d.id]: name }) },
          };
        }
      doc.updateFilm({ scenes });
    }
    for (const { d, shots: at } of plan)
      for (const [s, name] of at)
        doc.updateShotFilm(s.id, {
          wears: {
            ...without(doc.getShotFilm(s.id).wears, d.id),
            ...(name !== null && { [d.id]: name }),
          },
        });
    for (const w of new Set(warnings)) ctx.report('WARNING', w);
    return {
      worn: plan.map(({ d, scenes, shots: at }) => {
        const { spec } = requireCharacter(doc, d.id);
        const named = [...new Set([...scenes, ...at].map(([, name]) => name))];
        return {
          who: d.name,
          outfits: named.map((name) => ({
            outfit: name ?? 'nothing said',
            ...(name && d.made[name] ? { made: true } : {}),
            ...(name ? { wears: clothesNamed(spec, name).map((c) => c.item) } : {}),
            ...(scenes.length ? { scenes: scenes.filter(([, n]) => n === name).map(([n]) => n) } : {}),
            ...(at.length ? { shots: at.filter(([, n]) => n === name).map(([s]) => s.name) } : {}),
          })),
        };
      }),
      ...(warnings.length ? { warnings: [...new Set(warnings)] } : {}),
    };
  },
});

export function registerCostumeOperators(reg: OperatorRegistry): void {
  reg.register(costume);
}
