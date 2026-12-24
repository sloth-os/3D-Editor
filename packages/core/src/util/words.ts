/*
 * Words of a text and the forms they stand for, for the searches (store/search.ts, word-index.ts).
 */

/** Lower-case words of a text: accents folded, split at anything but letters and digits (any script). */
export function searchWords(text: string): string[] {
  return text
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
}

/** Plurals no ending rule finds, with their singular. */
const IRREGULAR: Readonly<Record<string, string>> = {
  men: 'man',
  women: 'woman',
  children: 'child',
  people: 'person',
  feet: 'foot',
  teeth: 'tooth',
  mice: 'mouse',
  geese: 'goose',
  oxen: 'ox',
  dice: 'die',
  cacti: 'cactus',
};

/**
 * The forms a word may stand for, itself first: its singular candidates when it looks plural
 * (chairs → chair, boxes → box, berries → berry, shelves → shelf, knives → knife, men → man).
 * Other short words have no other forms. Index words and query words both expand, so 'book' finds
 * 'books' and back.
 */
export function wordForms(w: string): string[] {
  const out = [w];
  const irregular = IRREGULAR[w];
  if (irregular) out.push(irregular);
  if (w.length < 4) return out;
  if (w.endsWith("'s")) out.push(w.slice(0, -2));
  if (w.endsWith('s') && !w.endsWith('ss')) out.push(w.slice(0, -1));
  if (w.endsWith('es')) out.push(w.slice(0, -2));
  if (w.endsWith('ies') && w.length > 4) out.push(`${w.slice(0, -3)}y`);
  if (w.endsWith('ves') && w.length > 4) out.push(`${w.slice(0, -3)}f`, `${w.slice(0, -3)}fe`);
  return out;
}
