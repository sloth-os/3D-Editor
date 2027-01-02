import { renderItems, SceneEvaluator, type ObjectData, type SceneDoc } from '../src';
import { characterParts } from '../src/character/parts';
import { getShots } from '../src/desk/shots';
import { scene } from './character-fixture';

/* A girl with several outfits in a film of two scenes, for the tests of who wears what where. */

export const KID = {
  kind: 'child',
  clothes: [{ item: 'tshirt', color: '#f2c14e' }, { item: 'shorts' }, { item: 'sneakers' }],
};
export const NIGHT = {
  clothes: [{ item: 'longsleeve', color: '#9ccbb0', pattern: 'stripes' }, { item: 'trousers' }],
};
export const WINTER = {
  clothes: [{ item: 'coat', color: '#c8322d' }, { item: 'trousers' }, { item: 'boots' }, { item: 'beanie' }],
};

/** A girl in the outfits named, and three shots of two scenes. */
export function dressed(
  outfits: Readonly<Record<string, object>>,
  usual: Record<string, unknown> = KID,
): ReturnType<typeof scene> & { kid: string } {
  const s = scene();
  const { character: kid } = s.create({ name: 'Mila', ...usual });
  for (const [name, outfit] of Object.entries(outfits))
    s.run('character.outfit', { character: 'Mila', name, ...outfit });
  for (const [name, from] of [
    ['A', 1],
    ['B', 21],
    ['C', 41],
  ] as const)
    s.run('desk.shot_add', {
      name,
      frame_start: from,
      frame_end: from + 9,
      from_view: { position: [0, -4, 1], target: [0, 0, 0.7], lens_mm: 35 },
    });
  s.run('film.shot', { shot: 'A', scene: '1' });
  s.run('film.shot', { shot: ['B', 'C'], scene: '2' });
  return { ...s, kid: kid as string };
}

/** The same with pyjamas and winter clothes. */
export const wardrobe = () => dressed({ night: NIGHT, winter: WINTER });

export const shot = (doc: SceneDoc, name: string) => getShots(doc).find((s) => s.name === name)!;

/** What a shot shows, or the scene itself. */
function shown(doc: SceneDoc, name: string | null): ObjectData[] {
  const at = name === null ? null : shot(doc, name);
  const e = new SceneEvaluator(doc).evaluate(at?.frame_start ?? 1, {
    forRender: true,
    ...(at && { shot: at.id }),
  });
  return renderItems(e, { forRender: true }).map((i) => doc.getObject(i.object.id)!);
}

/** Parts of somebody that a shot shows, or the scene itself, by their names. */
export function seen(doc: SceneDoc, kid: string, name: string | null): string[] {
  const names = new Map([...characterParts(doc, kid)].map(([n, id]) => [id, n]));
  return shown(doc, name)
    .flatMap((o) => names.get(o.id) ?? [])
    .sort();
}

/** Whether a shot shows something, or the scene itself. */
export const shows = (doc: SceneDoc, thing: string, name: string | null): boolean =>
  shown(doc, name).some((o) => o.name === thing);

/** A part of somebody, as the document has it. */
export const part = (doc: SceneDoc, kid: string, name: string): ObjectData =>
  doc.getObject(characterParts(doc, kid).get(name)!)!;
