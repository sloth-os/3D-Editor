import type { OperatorDef } from '@3d-editor/core';

/*
 * The order of the operator search (F3). With hundreds of operators the words typed are found in many
 * descriptions: what is called so comes before what only mentions it. Pure.
 */

type Entry = Pick<OperatorDef, 'id' | 'label' | 'category' | 'description'>;

/** How well an operator answers one word; 0: not at all. */
function score(d: Entry, term: string): number {
  const label = d.label.toLowerCase();
  if (label === term) return 100;
  const words = label.split(/[^\p{L}\p{N}]+/u);
  if (words[0]?.startsWith(term)) return words[0] === term ? 60 : 50;
  if (words.some((w) => w.startsWith(term))) return 40;
  const id = d.id.toLowerCase();
  if (id.startsWith(term)) return 34;
  if (id.split(/[._]/).some((w) => w.startsWith(term))) return 30;
  if (label.includes(term) || id.includes(term)) return 20;
  if (d.category.toLowerCase().startsWith(term)) return 12;
  const text = d.description.toLowerCase();
  const at = text.indexOf(term);
  if (at < 0) return d.category.toLowerCase().includes(term) ? 4 : 0;
  // said early in the description: it is about that; in the middle of a word: by chance
  const whole = at === 0 || !/[\p{L}\p{N}]/u.test(text[at - 1]);
  return whole ? (at < 60 ? 8 : 5) : 1;
}

/**
 * The operators that answer all words of `query`, best first; without words: those of `recent`, then
 * the others in their order.
 */
export function searchOperators<T extends Entry>(
  list: readonly T[],
  query: string,
  recent: readonly string[] = [],
  most = 60,
): T[] {
  const whole = query.trim().toLowerCase();
  const terms = whole.split(/\s+/).filter(Boolean);
  if (!terms.length) {
    const first = recent.map((id) => list.find((d) => d.id === id)).filter((d): d is T => !!d);
    return [...first, ...list.filter((d) => !recent.includes(d.id))].slice(0, most);
  }
  const found: { d: T; points: number; at: number }[] = [];
  list.forEach((d, at) => {
    let points = 0;
    for (const t of terms) {
      const n = score(d, t);
      if (!n) return;
      points += n;
    }
    // the words as they stand, and what was used before
    if (terms.length > 1 && d.label.toLowerCase().includes(whole)) points += 40;
    if (d.id === whole) points += 200;
    if (recent.includes(d.id)) points += 6;
    found.push({ d, points: points / terms.length, at });
  });
  return found
    .sort((a, b) => b.points - a.points || a.at - b.at)
    .slice(0, most)
    .map((x) => x.d);
}
