import type { SceneDoc } from '../doc/scene-doc';
import type { ObjectData } from '../doc/types';
import { DESK_PROPS, FILM_CHARACTER_PROP } from '../desk/props';

/*
 * Which parts of a character belong to which of its outfits. A part that does not go with every outfit names those it
 * goes with in a custom property; which outfit is worn says the scene of a shot, or the shot (FilmSceneInfo.wears,
 * ShotFilmData.wears, read in eval/shot-scene.ts). Everywhere else it is the one it has on in the scene itself: the
 * clothes it has not are stored hidden, in the viewport and in renders.
 */

/** The name of what a character wears as a rule, in lists of outfits. */
export const USUAL_OUTFIT = 'usual';

/** Custom property of a part: the outfits it goes with, 'usual|winter'. Absent: with every one. */
export const WORN_PROP = 'character_worn';

type Props = Readonly<Record<string, unknown>> | undefined;
/** What hides an object, in the viewport and in renders. */
export type Flags = Pick<ObjectData, 'hide_viewport' | 'hide_render'>;

/** The outfits a part goes with by its custom property; null: with every one, or it is no part of a character. */
export function wornWith(props: Props): string[] | null {
  const list = props?.[WORN_PROP];
  return typeof list === 'string' ? list.split('|') : null;
}

/** The outfits a character has beside its usual clothes, by what it is made from: some have no part of their own. */
export function outfitsIn(props: Props): string[] {
  const made = props?.[FILM_CHARACTER_PROP];
  if (typeof made !== 'string' || !made.includes('"outfits"')) return [];
  try {
    return Object.keys((JSON.parse(made) as { outfits?: object } | null)?.outfits ?? {});
  } catch {
    return [];
  }
}

/** The outfits a character has beside its usual clothes: what a scene can have it wear. */
export const outfitsOf = (doc: SceneDoc, actor: string): string[] =>
  outfitsIn(doc.getObject(actor)?.custom_props);

/** A part of a character, as the document has it. */
export type PartKept = Flags & Pick<ObjectData, 'custom_props'>;

/** Which of the outfits `names` the parts of a character have on: what it does not wear is hidden in renders. */
export function outfitOn(names: readonly string[], parts: readonly PartKept[]): string {
  const some = parts.flatMap((p) => {
    const worn = wornWith(p.custom_props);
    return worn ? [{ away: p.hide_render, worn }] : [];
  });
  // (a part may be hidden by hand besides: the one that fits best)
  const wrong = (name: string): number => some.filter((p) => p.away === p.worn.includes(name)).length;
  return [USUAL_OUTFIT, ...names].reduce((a, b) => (wrong(b) < wrong(a) ? b : a));
}

/** Whether all that goes with every outfit is hidden: the whole figure, by hand. */
export function figureHidden(parts: readonly PartKept[]): Flags {
  const rest = parts.filter((p) => !wornWith(p.custom_props));
  return {
    hide_viewport: rest.length > 0 && rest.every((p) => p.hide_viewport),
    hide_render: rest.length > 0 && rest.every((p) => p.hide_render),
  };
}

/** What a character does not wear in the scene itself. */
export const PUT_AWAY: Flags = { hide_viewport: true, hide_render: true };

/** The parts of a character in the document. */
export const wornParts = (doc: SceneDoc, actor: string): ObjectData[] =>
  doc.childIds(actor).flatMap((id) => {
    const o = doc.getObject(id);
    return o?.custom_props?.[DESK_PROPS.actor] === actor ? [o] : [];
  });

/** The outfit a character has on in the scene itself, outside the shots of the film. */
export const shownOutfit = (doc: SceneDoc, actor: string): string =>
  outfitOn(outfitsOf(doc, actor), wornParts(doc, actor));

/** Puts an outfit on a character in the scene itself: what the shots of the film show says their scene. */
export function showOutfit(doc: SceneDoc, actor: string, name: string): void {
  const was = shownOutfit(doc, actor);
  const parts = wornParts(doc, actor);
  const on = figureHidden(parts);
  for (const p of parts) {
    const worn = wornWith(p.custom_props);
    if (!worn) continue;
    // (what stays on keeps what was hidden by hand)
    if (!worn.includes(name)) doc.updateObject(p.id, PUT_AWAY);
    else if (!worn.includes(was)) doc.updateObject(p.id, on);
  }
}

/** Whether an object is clothes its character has put away in the scene itself. */
export function putAway(doc: SceneDoc, o: Pick<ObjectData, 'custom_props'>): boolean {
  const worn = wornWith(o.custom_props);
  return !!worn && !worn.includes(shownOutfit(doc, String(o.custom_props[DESK_PROPS.actor])));
}
