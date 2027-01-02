import type { SceneDoc } from '../doc/scene-doc';
import { getShots } from '../desk/shots';
import { keepApproved } from '../film/settled';
import { OperatorError } from '../operators/context';
import { requireCharacter, updateCharacter, type DressResult } from './character';
import { CLOTHES } from './clothes-words';
import { meansUsual, outfitInWords } from './outfit-words';
import { READY_OUTFITS } from './ready-outfits';
import {
  checkCharacterSpec,
  mergeCharacterSpec,
  outfitKey,
  resolveCharacter,
  specInOutfit,
  type CharacterOutfit,
  type CharacterSpec,
} from './spec';
import { rewear, whereWorn } from './wears';
import { USUAL_OUTFIT } from './worn';

/*
 * The outfits of a character by their names: giving it another one, changing, renaming and taking one away, with what
 * the scenes and the shots of the film say about it (FilmSceneInfo.wears, ShotFilmData.wears).
 */

/** The outfit of that name, however it is written; null: it has none. */
export function outfitNamed(spec: CharacterSpec, name: string): string | null {
  const names = Object.keys(spec.outfits ?? {});
  const key = outfitKey(name);
  const lower = name.toLowerCase();
  return (
    names.find((n) => n === name) ??
    names.find((n) => outfitKey(n) === key || n.toLowerCase() === lower) ??
    null
  );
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

/** Gives a character an outfit, in the place of the one it has of that name. */
export function setOutfit(
  doc: SceneDoc,
  character: string,
  name: string,
  outfit: CharacterOutfit,
): DressResult {
  return changeOutfits(doc, character, { [name]: outfit });
}

/** Changes what the outfits a character is given say of them, and takes away those that are null. */
export function changeOutfits(
  doc: SceneDoc,
  character: string,
  changes: Readonly<Record<string, CharacterOutfit | null>>,
  others: CharacterSpec = {},
): DressResult {
  const { meta, spec } = requireCharacter(doc, character);
  const outfits = { ...spec.outfits };
  const gone: string[] = [];
  for (const [name, outfit] of Object.entries(changes)) {
    const as = outfit ? (outfitNamed(spec, name) ?? name) : requireOutfit(spec, meta.name, name);
    if (outfit) outfits[as] = outfit;
    else {
      delete outfits[as];
      gone.push(as);
    }
  }
  for (const as of gone) keepWorn(doc, meta, as);
  checkCharacterSpec(mergeCharacterSpec(spec, { ...others, outfits }));
  return doc.transact(() => {
    for (const as of gone) rewear(doc, meta.id, as, null);
    return updateCharacter(doc, meta.id, { ...others, outfits });
  });
}

/** Refuses when an approved shot shows somebody in an outfit that is to go. */
function keepWorn(doc: SceneDoc, { id, name }: { id: string; name: string }, outfit: string): void {
  const { scenes, shots } = whereWorn(doc, id, outfit);
  const shown = getShots(doc).filter((s) => {
    const film = doc.getShotFilm(s.id);
    return shots.includes(s.id) || (scenes.includes(film.scene) && !film.wears?.[id]);
  });
  keepApproved(
    doc,
    shown.map((s) => s.id),
    'PICTURE',
    `'${name}' wears '${outfit}' in it`,
  );
}

/** Takes an outfit away: scenes and shots that had it worn show the usual clothes. */
export const dropOutfit = (doc: SceneDoc, character: string, name: string): DressResult =>
  changeOutfits(doc, character, { [name]: null });

/** Calls an outfit something else, in the scenes and the shots too. */
export function renameOutfit(doc: SceneDoc, character: string, name: string, to: string): DressResult {
  const { meta, spec } = requireCharacter(doc, character);
  const as = requireOutfit(spec, meta.name, name);
  const other = outfitKey(to) === USUAL_OUTFIT ? USUAL_OUTFIT : outfitNamed(spec, to);
  if (other !== null && other !== as)
    throw new OperatorError(`'${meta.name}' has something else called '${other}'`, 'INVALID_PARAMS');
  const outfits = Object.fromEntries(Object.entries(spec.outfits!).map(([n, o]) => [n === as ? to : n, o]));
  checkCharacterSpec(mergeCharacterSpec(spec, { outfits }));
  return doc.transact(() => {
    rewear(doc, meta.id, as, to);
    return updateCharacter(doc, meta.id, { outfits }, { from: as, to });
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
  const { name, lacks, clothes } = told;
  const hair = { ...spec.outfits?.[over]?.hair, ...told.hair };
  const make: CharacterOutfit = { clothes, ...(Object.keys(hair).length && { hair }) };
  // (the same clothes by another word are the same outfit, before all what is on already)
  const design = designIn(spec, make);
  const twin = [over, USUAL_OUTFIT, ...Object.keys(spec.outfits ?? {})].find(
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
