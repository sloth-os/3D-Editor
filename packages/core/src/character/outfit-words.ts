import { seedOf } from '../audio/picture/cue';
import { clothesIn } from './clothes-words';
import { describedCharacterSpec, tradeClothes } from './described';
import { sexOfName } from './he-she';
import { clothesOf, readyOutfitIn } from './ready-outfits';
import { CLOTHES_SLOT, type CharacterClothes, type CharacterOutfit, type CharacterSpec } from './spec';
import { USUAL_OUTFIT } from './worn';

/*
 * Outfits from words: 'striped pyjamas', 'winter clothes', 'a red coat and boots', 'without her hat'. What there is one
 * word for is whole (ready-outfits.ts); single garments go over what somebody has on, and what is taken off comes off.
 */

const plain = (words: string): string =>
  ` ${words.toLowerCase().replace(/’/g, "'").replace(/\s+/g, ' ').trim()} `;

const USUAL_WORDS =
  /^(?:usual|normal|ordinary|everyday|regular)$|\b(?:usual|normal|ordinary|everyday|regular|own|day|daytime) (?:clothes|clothing|things|outfit)\b|\bdressed again\b/;
/** Whether the words mean what somebody wears as a rule. */
export const meansUsual = (words: string): boolean =>
  words.trim() === USUAL_OUTFIT || USUAL_WORDS.test(plain(words).trim());

/** What covers the same part of the body makes room; a dress has no trousers with it. */
function over(under: readonly CharacterClothes[], on: readonly CharacterClothes[]): CharacterClothes[] {
  const taken = new Set(on.map((c) => CLOTHES_SLOT[c.item]));
  if (on.some((c) => c.item === 'dress')) taken.add('bottom');
  const bottom = on.some((c) => CLOTHES_SLOT[c.item] === 'bottom');
  return [...under.filter((c) => !taken.has(CLOTHES_SLOT[c.item]) && !(bottom && c.item === 'dress')), ...on];
}

/** Longest name of an outfit made from words. */
const NAME = 40;
/** The name it gets: 'red coat and boots'. */
function called(words: string): string {
  const name = plain(words)
    .replace(/[^\p{L}\p{N}' ,-]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(
      /^(?:(?:now|still|back|dressed|wearing|wrapped|clad|and|in|into|as|an?|the|his|her|their|its|my|your|some) )+/,
      '',
    );
  const short = name.replace(/(, |\band |\bwith |\bwithout )(?:an?|the|his|her|their|its|some) /g, '$1');
  return short.length <= NAME ? short : short.slice(0, NAME + 1).replace(/[\s,]+\S*$/, '');
}

/** What is no clothing here though people wear it: it is told, not made. */
const NOT_HAD =
  /\b(?:crown|tiara|mask|neck ?tie|bow ?tie|tie|belt|stockings|tights|veil|necklace|earrings|bracelet|watch|wig|blanket|towel|turban|kimono|sari|toga)\b/g;

/** An outfit made from words. */
export interface ToldOutfit extends CharacterOutfit {
  name: string;
  /** What of the words there is nothing for in the wardrobe. */
  lacks: string[];
}

/**
 * The outfit the words mean for somebody who has on what `person` says: one there is a word for, in the colour that is
 * said, and single garments over it or over what is worn. Null when nothing in the words is anything to wear or to take
 * off; somebody who has it on already, or off, is to wear just what they do.
 */
export function outfitInWords(words: string, person: CharacterSpec, name = ''): ToldOutfit | null {
  const has = person.clothes ?? [];
  const kind = person.kind ?? 'adult';
  const sex = kind === 'woman' ? 'she' : kind === 'man' ? 'he' : sexOfName(name);
  const said = plain(words);
  const lacks = [...new Set(said.match(NOT_HAD) ?? [])];
  let rest = said
    .replace(/\b(without|no) (?:(?:his|her|their|the|its|any|an?) )?/g, '$1 ')
    .replace(NOT_HAD, ' ');
  const meant = readyOutfitIn(rest);
  const trade = meant ? null : tradeClothes(rest);
  const on = meant
    ? clothesOf(meant, { her: sex && sex === 'she', kind, usual: has }, seedOf(name.toLowerCase()))
    : (trade ?? has);
  if (meant) rest = rest.replace(meant.text, ' ');

  const { worn, bare } = clothesIn(rest);
  if (/\b(?:bare ?foot(?:ed)?|bare feet|shoeless)\b|\bin (?:(?:his|her|their) )?socks\b/.test(rest))
    bare.add('feet');
  if (/\b(?:bare ?headed|hatless)\b/.test(rest)) bare.add('head');
  const clothes = over(
    on.filter((c) => !bare.has(CLOTHES_SLOT[c.item])),
    [...worn.values()],
  );

  // the hair, as a description of somebody would have it: only what is said of it, not what they have
  const done = describedCharacterSpec(rest, { kind, name, base: { ...person, hair: {} } }).hair;
  const hair = Object.fromEntries(
    (['style', 'length'] as const).flatMap((k) =>
      done?.[k] !== undefined && done[k] !== person.hair?.[k] ? [[k, done[k]]] : [],
    ),
  );
  const told = done?.style !== undefined || done?.length !== undefined;
  if (!meant && !trade && !worn.size && !bare.size && !told) return null;
  return {
    name: called(said.replace(NOT_HAD, ' ')) || meant?.outfit.name || 'outfit',
    clothes,
    ...(Object.keys(hair).length && { hair }),
    lacks,
  };
}
