import { creatureIn, describedCharacterSpec } from '../character/described';
import { sexOf } from '../character/he-she';
import { withoutCostume } from '../character/ready-outfits';
import { CLOTHES_SLOT } from '../character/spec';
import { isHumanoidKind } from '../desk/characters/kinds';
import type { HumanoidKind } from '../desk/characters/mannequin';
import type { RoleBreakdown } from './breakdown';

/*
 * What the people of a script look like: what it says of them, in the words character.create reads, and a number for
 * what it leaves open, so that a film is cast alike each time and no two of a cast have their hair and their clothes
 * alike.
 */

/** What a 'he' and a 'she' of the script are, by their age, and somebody of whom it says nothing. */
const WORDS: Readonly<Record<HumanoidKind, readonly [he: string, she: string, either: string]>> = {
  adult: ['a man', 'a woman', 'a grown-up'],
  man: ['a man', 'a woman', 'a man'],
  woman: ['a man', 'a woman', 'a woman'],
  child: ['a boy', 'a girl', 'a child'],
  toddler: ['a boy', 'a girl', 'a toddler'],
  elder: ['an old man', 'an old woman', 'an old person'],
};

/** How many people are tried so that nobody looks like somebody before them. */
const TRIED = 60;

/** What character.create is asked for, for everybody of a cast by name; nobody for whom the desk has an animal. */
export function roleLooks(cast: readonly RoleBreakdown[]): Map<string, Record<string, unknown>> {
  const out = new Map<string, Record<string, unknown>>();
  const hair = new Set<string>();
  const tops = new Set<string>();
  for (const role of cast) {
    const said = sexOf(role.description);
    const person = !role.kind || isHumanoidKind(role.kind);
    const inWords = creatureIn(role.description);
    const creature = inWords ?? (said ? null : creatureIn(role.name));
    // an animal that says nothing goes on four legs
    if (!person && !(creature && role.speaks)) continue;
    if (creature) {
      const about = [role.description, inWords ? '' : `a ${creature}`].filter(Boolean).join(', ');
      out.set(role.name, { about });
      continue;
    }
    const kind = (role.kind ?? 'adult') as HumanoidKind;
    const [he, she, either] = WORDS[kind];
    const known = said ? '' : role.called ? (role.called === 'she' ? she : he) : '';
    // (pyjamas are for the scene that speaks of them: film.costume)
    const about = [withoutCostume(role.description), known].filter(Boolean).join(', ') || either;
    let best = -1;
    let look = { seed: 0, hair: '', top: '' };
    for (let seed = 0; seed < TRIED && best < 2; seed++) {
      const spec = describedCharacterSpec(about, { kind, name: role.name, seed });
      const worn = (slot: string) => spec.clothes!.find((c) => CLOTHES_SLOT[c.item] === slot);
      const one = { seed, hair: spec.hair?.style ?? '', top: (worn('outer') ?? worn('top'))?.color ?? '' };
      const fits = (tops.has(one.top) ? 0 : 1) + (hair.has(one.hair) ? 0 : 1);
      if (fits > best) [best, look] = [fits, one];
    }
    hair.add(look.hair);
    tops.add(look.top);
    out.set(role.name, { kind, about, ...(look.seed ? { seed: look.seed } : {}) });
  }
  return out;
}
