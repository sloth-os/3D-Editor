import { COLOR_WORDS } from '../desk/brief/plan';
import { CLOTHES_SLOT, type CharacterClothes, type ClothesItem, type ClothesSlot } from './spec';

/*
 * What the words of a script mean of clothes: garments with their colour, cloth, cut and length, and what they leave
 * bare ('a thick grey coat', 'without her hat').
 */

/** Colours of cloth that are no colours of paint. */
export const CLOTH: Readonly<Record<string, string>> = {
  ...COLOR_WORDS,
  scarlet: '#c8322d',
  maroon: '#6b1f2a',
  burgundy: '#6b1f2a',
  mustard: '#c99a2e',
  cream: '#f1e6cc',
  beige: '#d9c6a0',
  khaki: '#8f8458',
  olive: '#6b6f3a',
  emerald: '#1f8a5b',
  teal: '#24706f',
  turquoise: '#35a8a0',
  indigo: '#3b3a7a',
  lilac: '#b79ad0',
  denim: '#3b5680',
  leather: '#6b4630',
  straw: '#d9b96a',
};
/** Words for a pattern of cloth. */
const PATTERNS: readonly (readonly [RegExp, NonNullable<CharacterClothes['pattern']>])[] = [
  [/^strip(?:ed|y)$/, 'stripes'],
  [/^(?:check(?:ed|ered)|tartan|plaid)$/, 'checks'],
  [/^(?:spotted|dotted|polka-dot(?:ted)?)$/, 'dots'],
];

/** What the clothes of a script are here, the longer words before those they end in. */
export const CLOTHES: readonly (readonly [string, ClothesItem])[] = [
  ['raincoats?|oilskins?|slicker|mackintosh', 'raincoat'],
  ['(?:over|great|rain|lab )?coat|parka|anorak|robe', 'coat'],
  ['jacket|blazer|waistcoat', 'jacket'],
  ['hoodie|hooded sweater', 'hoodie'],
  ['sweater|jumper|pullover|cardigan|jersey', 'sweater'],
  ['t-shirt|tee', 'tshirt'],
  ['tank top|vest', 'tank'],
  ['shirt|blouse', 'shirt'],
  ['dress|gown|frock|nightgown', 'dress'],
  ['skirt', 'skirt'],
  ['dungarees|overalls', 'dungarees'],
  ['shorts', 'shorts'],
  ['trousers|jeans|pants|breeches', 'trousers'],
  ['apron', 'apron'],
  ['wellies|wellingtons|(?:rubber|rain|wellington) boots', 'wellies'],
  ['boots', 'boots'],
  ['sneakers|trainers|(?:[a-z]+ )?shoes|slippers', 'sneakers'],
  ['gloves|mittens', 'gloves'],
  ['backpack|rucksack|knapsack', 'backpack'],
  ['cape|cloak', 'cape'],
  ['scarf|shawl', 'scarf'],
  ['glasses|spectacles', 'glasses'],
  ['headband', 'headband'],
  ["sou'wester", 'sou_wester'],
  ['beanie|(?:woolly|woollen|wool|knitted) (?:hat|cap)', 'beanie'],
  ['cap', 'cap'],
  ['hat', 'hat'],
  ['helmet', 'helmet'],
];

/** Where the words that belong to an item begin. */
const STOPS =
  'a|an|the|his|her|their|its|in|with|and|or|of|at|on|for|who|has|wear(?:s|ing)|dressed|wrapped|man|woman|boy|girl|' +
  'child|lady|person';
export const BEFORE = `((?:(?!(?:${STOPS})\\b)[a-z'-]+\\s+){0,4})`;
const NOT = '\\b(?:(no|without)\\s+(?:an?\\s+|any\\s+)?)?';

/** The last word of a colour in them: a 'dark green' is green. */
export const colourIn = (words: string, table: Readonly<Record<string, string>>): string | undefined =>
  words
    .split(/\s+/)
    .reverse()
    .map((w) => table[w])
    .find(Boolean);

/** The pattern of cloth the words speak of. */
export function patternIn(words: string): CharacterClothes['pattern'] {
  const list = words.trim().split(/\s+/);
  return PATTERNS.find(([re]) => list.some((w) => re.test(w)))?.[1];
}

/** One piece of clothing with the words before it: 'long red'. */
function piece(item: ClothesItem, words: string): CharacterClothes {
  const list = words.trim().split(/\s+/);
  const color = colourIn(words, CLOTH);
  const pattern = patternIn(words);
  const fit = /\b(?:large|big|oversized|baggy|loose)\b/.test(words)
    ? 0.7
    : /\bthick|heavy\b/.test(words)
      ? 0.35
      : 0;
  const length = list.includes('long') ? 0.6 : list.includes('short') ? -0.6 : 0;
  return {
    item,
    ...(color ? { color } : {}),
    ...(pattern ? { pattern } : {}),
    ...(fit ? { fit } : {}),
    ...(length ? { length } : {}),
  };
}

/** The clothes the words speak of, the parts of the body they leave bare, and the other words. */
export function clothesIn(words: string): {
  worn: Map<ClothesSlot, CharacterClothes>;
  bare: Set<ClothesSlot>;
  left: string;
} {
  const worn = new Map<ClothesSlot, CharacterClothes>();
  const bare = new Set<ClothesSlot>();
  let left = words;
  for (const [names, item] of CLOTHES)
    left = left.replace(
      new RegExp(`${NOT}${BEFORE}(?:${names})(?:e?s)?\\b`, 'g'),
      (_, no: string, before: string) => {
        const slot = CLOTHES_SLOT[item];
        if (no) bare.add(slot);
        else if (!worn.has(slot)) worn.set(slot, piece(item, before));
        return ' ,';
      },
    );
  return { worn, bare, left };
}
