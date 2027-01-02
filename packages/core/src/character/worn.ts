import type { SceneDoc } from '../doc/scene-doc';

/*
 * Which parts of a character belong to which of its outfits. A part that does not go with every outfit names those it
 * goes with in a custom property; which outfit is worn says the scene of a shot, or the shot (FilmSceneInfo.wears,
 * ShotFilmData.wears, read in eval/shot-scene.ts). Everywhere else it is the usual one.
 */

/** The name of what a character wears as a rule, in lists of outfits. */
export const USUAL_OUTFIT = 'usual';

/** Custom property of a part: the outfits it goes with, 'usual|winter'. Absent: with every one. */
export const WORN_PROP = 'character_worn';

/** The outfits a part goes with by its custom property; null: with every one, or it is no part of a character. */
export function wornWith(props: Readonly<Record<string, unknown>> | undefined): string[] | null {
  const list = props?.[WORN_PROP];
  return typeof list === 'string' ? list.split('|') : null;
}

/** The outfits the parts of a character go with, in the document, beside its usual clothes: what a scene can have it wear. */
export function outfitsOf(doc: SceneDoc, actor: string): string[] {
  const names = new Set<string>();
  for (const id of doc.childIds(actor))
    for (const n of wornWith(doc.getObject(id)?.custom_props) ?? []) names.add(n);
  names.delete(USUAL_OUTFIT);
  return [...names];
}

/** The parts of a character that do not go with every outfit, with those they go with. */
const partsWorn = (doc: SceneDoc, actor: string): { id: string; hidden: boolean; worn: string[] }[] =>
  doc.childIds(actor).flatMap((id) => {
    const o = doc.getObject(id);
    const worn = o && wornWith(o.custom_props);
    return worn ? [{ id, hidden: o.hide_viewport, worn }] : [];
  });

/** The outfit a character has on in the scene itself, outside the shots of the film. */
export function shownOutfit(doc: SceneDoc, actor: string): string {
  const parts = partsWorn(doc, actor);
  const on = (name: string): boolean =>
    parts.every((p) => p.hidden || p.worn.includes(name)) && parts.some((p) => !p.hidden);
  return [USUAL_OUTFIT, ...outfitsOf(doc, actor)].find(on) ?? USUAL_OUTFIT;
}

/** Puts an outfit on a character in the scene itself: what the shots of the film show says their scene. */
export function showOutfit(doc: SceneDoc, actor: string, name: string): void {
  for (const p of partsWorn(doc, actor)) {
    const hide = !p.worn.includes(name);
    doc.updateObject(p.id, { hide_viewport: hide, hide_render: hide });
  }
}
