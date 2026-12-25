import { searchWords, wordForms } from './words';

/*
 * Looking things up by plain words: "somebody waves", "thunderstorm at night". Every field of a thing
 * has a weight; a word of the question counts with the best field that has it, more when few things
 * have it, less when it is only part of a word there. A thing that answers all words comes first.
 */

/** Words that say nothing about what is looked for. */
const EMPTY_WORDS: ReadonlySet<string> = new Set(
  (
    'a an the of with and or for in on to at by from into over under is are be it its he s she they his her their them i ' +
    'me my some somebody someone something who that this there then as like very little make makes add want wants need ' +
    'needs put have has get gets do does while when one film movie scene shot how what which can'
  ).split(' '),
);

/** The words of a question that say something. */
export const askedWords = (text: string): string[] => searchWords(text).filter((w) => !EMPTY_WORDS.has(w));

/** The forms a word stands for, itself first: waving, waved and waves are wave, running is run. */
export function spokenForms(word: string): string[] {
  const out = wordForms(word);
  for (const end of ['ing', 'ed']) {
    if (!word.endsWith(end) || word.length - end.length < 3) continue;
    const stem = word.slice(0, -end.length);
    out.push(stem, `${stem}e`);
    if (stem[stem.length - 1] === stem[stem.length - 2]) out.push(stem.slice(0, -1));
  }
  return out;
}

/** Share of a field's weight for a word that is only part of one of its words. */
const PART_SHARE = 0.45;
/** A word shorter than this is no part of another: 'ear' is not looked for in 'heart'. */
const PART_LETTERS = 4;

/** Whether a word begins or ends a longer one, as 'walk' does 'sidewalk', but 'rain' not 'constraint'. */
const isPart = (part: string, of: string): boolean => of.startsWith(part) || of.endsWith(part);

interface Entry<T> {
  item: T;
  forms: Map<string, number>;
  words: [string, number][];
}

export class WordIndex<T> {
  private readonly entries: Entry<T>[];
  private readonly rarity = new Map<string, number>();

  constructor(
    items: readonly T[],
    fields: (item: T) => readonly (readonly [text: string, weight: number])[],
  ) {
    const count = new Map<string, number>();
    this.entries = items.map((item) => {
      const forms = new Map<string, number>();
      const words = new Map<string, number>();
      for (const [text, weight] of fields(item))
        for (const w of askedWords(text)) {
          if ((words.get(w) ?? 0) < weight) words.set(w, weight);
          for (const f of spokenForms(w)) if ((forms.get(f) ?? 0) < weight) forms.set(f, weight);
        }
      for (const f of forms.keys()) count.set(f, (count.get(f) ?? 0) + 1);
      return { item, forms, words: [...words] };
    });
    for (const [w, n] of count) this.rarity.set(w, Math.log2(2 + items.length / n) / 5);
  }

  /** What answers the words of `text`, the best first; far worse answers than the best are left out. */
  search(text: string, among: (item: T) => boolean = () => true): { item: T; score: number }[] {
    const query = askedWords(text).map(spokenForms);
    if (!query.length) return [];
    const out: { item: T; score: number }[] = [];
    for (const e of this.entries) {
      if (!among(e.item)) continue;
      const score = this.score(e, query);
      if (score > 0) out.push({ item: e.item, score });
    }
    out.sort((a, b) => b.score - a.score);
    return out.filter((x) => x.score >= out[0].score * 0.2);
  }

  private score(e: Entry<T>, query: readonly string[][]): number {
    let score = 0;
    let met = 0;
    for (const forms of query) {
      let best = 0;
      for (const f of forms) best = Math.max(best, (e.forms.get(f) ?? 0) * (this.rarity.get(f) ?? 1));
      const asked = forms[0];
      if (asked.length >= PART_LETTERS)
        for (const [w, weight] of e.words)
          if (w !== asked && w.length >= PART_LETTERS && (isPart(asked, w) || isPart(w, asked)))
            best = Math.max(best, weight * PART_SHARE * (this.rarity.get(asked) ?? this.rarity.get(w) ?? 1));
      if (best > 0) met++;
      score += best;
    }
    // half of an answer to all words, so that those with every word come before
    return score * (0.5 + (0.5 * met) / query.length);
  }
}
