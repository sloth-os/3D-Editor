import { CLOTH, clothesIn } from '../character/clothes-words';
import { outfitInWords } from '../character/outfit-words';
import { clothesNamed } from '../character/outfits';
import { CLOTHES_SLOT, readCharacterSpec, specInOutfit, type CharacterSpec } from '../character/spec';
import { USUAL_OUTFIT } from '../character/worn';
import type { SceneDoc } from '../doc/scene-doc';
import { filmCall, type FilmCall } from './calls';
import type { ScriptBreakdown } from './breakdown';
import type { ScriptCostume } from './costumes';
import { roleActor } from './stage-shots';
import { filmTimeline, type FilmShot } from './timeline';

/* Where the film shows people in other clothes than the script has them in, and the calls that dress them. */

export interface MissingCostume extends ScriptCostume {
  /** The shots from which on it is to be worn; null: the whole scene. */
  shots: FilmShot[] | null;
  call: FilmCall;
}

const rgb = (hex: string): number[] => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
/** How far two colours may lie apart to go by one word: a tomato is red, a plum is not. */
const SAME_COLOUR = 0.42;
const unlike = (a: string, b: string): boolean => {
  const [x, y] = [rgb(a), rgb(b)];
  return Math.hypot(...x.map((v, i) => v - y[i])) > SAME_COLOUR;
};

/** Whether somebody who wears `outfit` has on what the words say. */
export function hasOn(spec: CharacterSpec, who: string, outfit: string, words: string): boolean {
  if (words === USUAL_OUTFIT) return outfit === USUAL_OUTFIT;
  const told = outfitInWords(words, specInOutfit(spec, outfit), who);
  if (!told) return true;
  const now = new Map(clothesNamed(spec, outfit).map((c) => [CLOTHES_SLOT[c.item], c]));
  const said = clothesIn(` ${words.toLowerCase()} `).worn;
  return (
    !told.hair &&
    told.clothes.length === now.size &&
    told.clothes.every((c) => {
      const slot = CLOTHES_SLOT[c.item];
      const mine = now.get(slot);
      const color = said.get(slot)?.color;
      return (
        mine?.item === c.item &&
        !(color && Object.values(CLOTH).includes(color) && mine.color && unlike(color, mine.color))
      );
    })
  );
}

/**
 * What the script has people wear and the film does not show, with the calls that put it on. Where somebody has said
 * what is worn (film.costume, 'usual' too), that counts.
 */
export function missingCostumes(doc: SceneDoc, script: Pick<ScriptBreakdown, 'costumes'>): MissingCostume[] {
  if (!script.costumes.length) return [];
  const { scenes } = doc.getFilm();
  const film = filmTimeline(doc).shots;
  const out: MissingCostume[] = [];
  const open = new Set<string>();
  for (const c of script.costumes) {
    const actor = roleActor(doc, c.who);
    const spec = actor && readCharacterSpec(doc.getObject(actor)?.custom_props);
    if (!spec) continue;
    const inScene = scenes[c.scene]?.wears?.[actor];
    const mine = film.filter((s) => s.film.scene === c.scene);
    const decided = (shots: readonly FilmShot[]): boolean =>
      shots.length > 0 && shots.every((s) => s.film.wears?.[actor] !== undefined);
    const key = `${c.scene} ${c.who}`;
    if (c.after === null) {
      if (inScene !== undefined || decided(mine) || hasOn(spec, c.who, USUAL_OUTFIT, c.wears)) continue;
      open.add(key);
      out.push({
        ...c,
        shots: null,
        call: filmCall('film.costume', { scene: c.scene, who: c.who, wears: c.wears }),
      });
      continue;
    }
    const shots = after(mine, c.after);
    if (!shots.length || decided(shots)) continue;
    // (what they are to wear from the beginning of the scene is not on yet)
    if (!open.has(key) && hasOn(spec, c.who, inScene ?? USUAL_OUTFIT, c.wears)) continue;
    out.push({
      ...c,
      shots,
      call: filmCall('film.costume', { shots: shots.map((s) => s.shot.name), who: c.who, wears: c.wears }),
    });
  }
  return out;
}

/** The shots of a scene that come after the one in which a beat of it happens. */
function after(shots: readonly FilmShot[], beat: number): FilmShot[] {
  const beats = shots.map((s) => s.film.plan?.beats?.map((b) => b.beat) ?? []);
  const at = beats.findLastIndex((b) => b.includes(beat));
  if (at >= 0) return shots.slice(at + 1);
  const next = beats.findIndex((b) => b.length > 0 && Math.min(...b) > beat);
  return next < 0 ? [] : shots.slice(next);
}
