import { plainBone, type WardrobeMeshes, type WardrobePart } from './wardrobe';
import { USUAL_OUTFIT } from './worn';

/*
 * What of a figure goes on as what when its clothes change. Parts and materials are told apart by the outfits they
 * belong to ('Coat (storm)'), and these names change when an outfit is called something else or another one goes. What
 * somebody did by hand to the coat of the storm belongs to that coat all the same: a part or a material is the one from
 * before when it is the same thing in the same outfit.
 */

/** What an outfit was called before the change. */
export type NameBefore = (outfit: string) => string;

/** What there was of something: `same`: this is it; else it splits off from it, which goes on as another one. */
export interface ComesFrom<T> {
  was: T;
  same: boolean;
}

const thing = (p: WardrobePart): string => p.of ?? p.name;
const wornIn = (m: WardrobeMeshes, p: WardrobePart): readonly string[] =>
  p.worn ?? m.outfits ?? [USUAL_OUTFIT];

/** Which part of before each part comes from, of those that are still `there` (by their names); absent: it is new. */
export function partsFrom(
  was: WardrobeMeshes,
  now: WardrobeMeshes,
  there: ReadonlyMap<string, unknown>,
  before: NameBefore,
): Map<WardrobePart, ComesFrom<WardrobePart>> {
  const old = was.parts.filter((p) => there.has(p.name));
  const out = new Map<WardrobePart, ComesFrom<WardrobePart>>();
  const taken = new Set<WardrobePart>();
  const shared = (p: WardrobePart, q: WardrobePart): number => {
    if (thing(p) !== thing(q)) return 0;
    const had = wornIn(was, q);
    return wornIn(now, p).filter((o) => had.includes(before(o))).length;
  };
  // what is called the same goes first: 'Mila.Coat' stays what it is
  for (const p of now.parts) {
    const name = p.of && p.worn ? `${p.of} (${before(p.worn[0])})` : p.name;
    const q = old.find((x) => x.name === name);
    if (!q || !shared(p, q)) continue;
    out.set(p, { was: q, same: true });
    taken.add(q);
  }
  const pairs = now.parts
    .filter((p) => !out.has(p))
    .flatMap((p) => old.map((q) => ({ p, q, n: shared(p, q) })))
    .filter((x) => x.n > 0)
    .sort((a, b) => b.n - a.n);
  for (const { p, q } of pairs)
    if (!out.has(p) && !taken.has(q)) {
      out.set(p, { was: q, same: true });
      taken.add(q);
    }
  for (const { p, q } of pairs) if (!out.has(p)) out.set(p, { was: q, same: false });
  return out;
}

/**
 * The bones the clothes of an outfit swing by, where they are called something else now: a coat shared with the usual
 * clothes has theirs, and its own ones when it is the outfit's alone. What was keyed on them goes along.
 */
export function bonesFrom(
  was: WardrobeMeshes,
  now: WardrobeMeshes,
  before: NameBefore,
): { from: string; to: string }[] {
  const swinging = (m: WardrobeMeshes, outfit: string): Map<string, string> => {
    const extra = new Set(m.shape.skeleton.extra.map((b) => b.name));
    const worn = m.parts.filter((p) => wornIn(m, p).includes(outfit)).flatMap((p) => p.bones);
    return new Map(worn.filter((b) => extra.has(b)).map((b) => [plainBone(b), b]));
  };
  const out = new Map<string, { from: string; to: string }>();
  for (const outfit of now.outfits ?? [USUAL_OUTFIT]) {
    if (!(was.outfits ?? [USUAL_OUTFIT]).includes(before(outfit))) continue;
    const had = swinging(was, before(outfit));
    for (const [plain, to] of swinging(now, outfit)) {
      const from = had.get(plain);
      if (from !== undefined && from !== to) out.set(`${from} ${to}`, { from, to });
    }
  }
  return [...out.values()];
}

/** Which material of before each material comes from, all by their keys. */
export function looksFrom(
  was: WardrobeMeshes,
  now: WardrobeMeshes,
  there: ReadonlyMap<string, unknown>,
  before: NameBefore,
): Map<string, ComesFrom<string>> {
  // what something is made of in an outfit: on this part of the figure, else on any
  const at = new Map<string, string>();
  const note = (place: string, key: string) => {
    if (!at.has(place)) at.set(place, key);
  };
  for (const q of was.parts)
    (q.looks ?? q.materials).forEach((look, i) => {
      const key = q.materials[i];
      if (there.has(key))
        for (const o of wornIn(was, q))
          for (const on of [thing(q), '']) note(JSON.stringify([o, on, look]), key);
    });
  const found = new Map<string, string>();
  for (const on of [true, false])
    for (const p of now.parts)
      (p.looks ?? p.materials).forEach((look, i) => {
        const key = p.materials[i];
        if (found.has(key)) return;
        for (const o of wornIn(now, p)) {
          const have = at.get(JSON.stringify([before(o), on ? thing(p) : '', look]));
          if (have !== undefined) return void found.set(key, have);
        }
      });
  const out = new Map<string, ComesFrom<string>>();
  const taken = new Set<string>();
  for (const { key } of now.materials) {
    const have = found.get(key);
    if (have === undefined) continue;
    out.set(key, { was: have, same: !taken.has(have) });
    taken.add(have);
  }
  return out;
}
