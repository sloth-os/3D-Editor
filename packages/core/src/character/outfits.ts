import { fcurveKey, type SceneDoc } from '../doc/scene-doc';
import { getShots } from '../desk/shots';
import { keepApproved } from '../film/settled';
import { OperatorError } from '../operators/context';
import { requireCharacter, updateCharacter, type DressResult } from './character';
import { CLOTHES } from './clothes-words';
import { meansUsual, outfitInWords } from './outfit-words';
import { READY_OUTFITS } from './ready-outfits';
import { outfitKey, resolveCharacter, specInOutfit, type CharacterOutfit, type CharacterSpec } from './spec';
import { showOutfit, shownOutfit, USUAL_OUTFIT } from './worn';
import { boneOutfit } from './wardrobe';

/*
 * The outfits of a character by their names: giving it another one, changing, renaming and taking one away, with what
 * the scenes and the shots of the film say about it (FilmSceneInfo.wears, ShotFilmData.wears).
 */

/** The outfit of that name, however it is written; null: it has none. */
export function outfitNamed(spec: CharacterSpec, name: string): string | null {
  const names = Object.keys(spec.outfits ?? {});
  const key = outfitKey(name);
  return names.find((n) => n === name) ?? names.find((n) => outfitKey(n) === key) ?? null;
}

/** The outfit of that name, or NOT_FOUND with those there are. */
export function requireOutfit(spec: CharacterSpec, who: string, name: string): string {
  const has = outfitNamed(spec, name);
  if (has) return has;
  const names = Object.keys(spec.outfits ?? {});
  throw new OperatorError(
    `'${who}' has no outfit '${name}'${names.length ? `; it has ${names.join(', ')}` : ': character.outfit makes one'}`,
    'NOT_FOUND',
  );
}

/** The scenes of the script and the shots that say a character wears an outfit. */
export function whereWorn(doc: SceneDoc, actor: string, name: string): { scenes: string[]; shots: string[] } {
  return {
    scenes: Object.entries(doc.getFilm().scenes).flatMap(([n, s]) => (s.wears?.[actor] === name ? [n] : [])),
    shots: getShots(doc).flatMap((s) => (doc.getShotFilm(s.id).wears?.[actor] === name ? [s.id] : [])),
  };
}

/** Writes another name, or nothing any more, where scenes and shots say that `from` is worn. */
function rewear(doc: SceneDoc, actor: string, from: string, to: string | null): void {
  const at = whereWorn(doc, actor, from);
  const other = (wears: Readonly<Record<string, string>> | undefined): Record<string, string> => {
    const { [actor]: _was, ...rest } = wears ?? {};
    return to === null ? rest : { ...rest, [actor]: to };
  };
  if (at.scenes.length) {
    const scenes = { ...doc.getFilm().scenes };
    for (const n of at.scenes) scenes[n] = { ...scenes[n], wears: other(scenes[n].wears) };
    doc.updateFilm({ scenes });
  }
  // (upkeep: another name for the same clothes changes no picture)
  for (const id of at.shots) doc.updateShotFilm(id, { wears: other(doc.getShotFilm(id).wears) }, to !== null);
}

/** Gives a character an outfit, in the place of the one it has of that name. */
export function setOutfit(
  doc: SceneDoc,
  character: string,
  name: string,
  outfit: CharacterOutfit,
): DressResult {
  const { meta, spec } = requireCharacter(doc, character);
  const as = outfitNamed(spec, name) ?? name;
  return updateCharacter(doc, meta.id, { outfits: { ...spec.outfits, [as]: outfit } });
}

/** Takes an outfit away: scenes and shots that had it worn show the usual clothes. */
export function dropOutfit(doc: SceneDoc, character: string, name: string): DressResult {
  const { meta, spec } = requireCharacter(doc, character);
  const as = requireOutfit(spec, meta.name, name);
  const { scenes, shots } = whereWorn(doc, meta.id, as);
  const shown = getShots(doc).filter(
    (s) =>
      shots.includes(s.id) ||
      (scenes.includes(doc.getShotFilm(s.id).scene) && !doc.getShotFilm(s.id).wears?.[meta.id]),
  );
  keepApproved(
    doc,
    shown.map((s) => s.id),
    'PICTURE',
    `'${meta.name}' wears '${as}' in it`,
  );
  const { [as]: _gone, ...outfits } = spec.outfits!;
  return doc.transact(() => {
    rewear(doc, meta.id, as, null);
    return updateCharacter(doc, meta.id, { outfits });
  });
}

/** Calls an outfit something else, in the scenes and the shots too. */
export function renameOutfit(doc: SceneDoc, character: string, name: string, to: string): DressResult {
  const { meta, spec } = requireCharacter(doc, character);
  const as = requireOutfit(spec, meta.name, name);
  const other = outfitKey(to) === USUAL_OUTFIT ? USUAL_OUTFIT : outfitNamed(spec, to);
  if (other !== null && other !== as)
    throw new OperatorError(`'${meta.name}' has something else called '${other}'`, 'INVALID_PARAMS');
  const outfits = Object.fromEntries(Object.entries(spec.outfits!).map(([n, o]) => [n === as ? to : n, o]));
  const [was, now] = [`_${outfitKey(as)}`, `_${outfitKey(to)}`];
  return doc.transact(() => {
    const shown = shownOutfit(doc, meta.id);
    // (skirts and tails of its own keep their swinging)
    const swings = doc.listFCurves(meta.id).filter((c) => {
      const bone = /^pose\.bones\["([^"]+)"\]/.exec(c.path)?.[1];
      return bone !== undefined && boneOutfit(bone) === was;
    });
    const out = updateCharacter(doc, meta.id, { outfits });
    if (was !== now)
      for (const c of swings) {
        doc.removeFCurve(fcurveKey(c));
        doc.setFCurve({
          ...c,
          path: c.path.replace(/"([^"]+)"/, (_, bone: string) => `"${bone.replace(was, now)}"`),
        });
      }
    rewear(doc, meta.id, as, to);
    if (shown === as) showOutfit(doc, meta.id, to);
    return out;
  });
}

/** What somebody wears by a name: the clothes of the outfit, or the usual ones. */
export const clothesNamed = (spec: CharacterSpec, name: string) =>
  name === USUAL_OUTFIT ? (spec.clothes ?? []) : (spec.outfits?.[name]?.clothes ?? []);

/** An outfit somebody is to wear: one they have, or one to be made for them. */
export interface MeantToWear {
  name: string;
  /** What it is made of when they do not have it yet. */
  make: CharacterOutfit | null;
  /** What of the words there is nothing for in the wardrobe. */
  lacks: string[];
}

/** Longest name of an outfit, as the schema has it. */
const NAME = 40;
/** What the words may say, for somebody whose words said nothing. */
const SAYS = `ready ones are ${READY_OUTFITS.map((o) => o.name).join(', ')}; single garments (${CLOTHES.map(
  ([, item]) => item.replace('_', ' '),
).join(', ')}) go over what is worn, 'without her hat' takes one off`;

/**
 * What somebody is to wear by a word of a script or of a scene: the usual clothes, an outfit of theirs by its name, or
 * what the words say, over the outfit `over`.
 */
export function meantToWear(
  spec: CharacterSpec,
  who: string,
  words: string,
  over = USUAL_OUTFIT,
): MeantToWear {
  const plain = { make: null, lacks: [] };
  // 'usual, red coat': over the usual clothes, whatever is worn there
  const from = /^usual(?: clothes)?\s*,\s*(.+)$/i.exec(words.trim());
  if (from) return meantToWear(spec, who, from[1]);
  if (meansUsual(words)) return { ...plain, name: USUAL_OUTFIT };
  const has = outfitNamed(spec, words);
  if (has) return { ...plain, name: has };
  const told = outfitInWords(words, specInOutfit(spec, over), who);
  if (!told)
    throw new OperatorError(
      `'${words}' says nothing '${who}' could put on or take off: ${SAYS}`,
      'INVALID_PARAMS',
    );
  const { name, lacks, ...make } = told;
  // (the same clothes by another word are the same outfit)
  const design = designIn(spec, make);
  const twin = [USUAL_OUTFIT, ...Object.keys(spec.outfits ?? {})].find(
    (n) => designIn(spec, spec.outfits?.[n] ?? { clothes: spec.clothes ?? [] }) === design,
  );
  if (twin !== undefined) return { name: twin, make: null, lacks };
  const full = over === USUAL_OUTFIT || name.startsWith(over) ? name : `${over}, ${name}`;
  const short = (most: number): string => full.slice(0, most).replace(/[\s,]+$/, '');
  let as = short(NAME);
  for (let n = 2; outfitNamed(spec, as) || outfitKey(as) === USUAL_OUTFIT; n++)
    as = `${short(NAME - 3)} ${n}`;
  return { name: as, make, lacks };
}

/** A word for how somebody comes out in these clothes, in whichever order they are said. */
function designIn(spec: CharacterSpec, outfit: CharacterOutfit): string {
  const clothes = [...outfit.clothes].sort((a, b) => (a.item < b.item ? -1 : 1));
  return JSON.stringify(
    resolveCharacter(specInOutfit({ ...spec, outfits: { it: { ...outfit, clothes } } }, 'it')),
  );
}
