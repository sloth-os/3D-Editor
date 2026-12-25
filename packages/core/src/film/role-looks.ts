import { randomCharacterSpec } from '../character/random';
import { CLOTHES_SLOT, type ClothesItem } from '../character/spec';
import type { Species } from '../character/species';
import { COLOR_WORDS } from '../desk/brief/plan';
import { isHumanoidKind } from '../desk/characters/kinds';
import type { RoleBreakdown } from './breakdown';

/*
 * What the people of a script look like, as far as the script tells: man or woman by how it calls them or by their
 * name, what it says they wear, what creature they are. The rest is left to chance, by the name, so that a film is
 * cast alike each time, and no two of a cast are dressed or have their hair alike.
 */

/** What is known of a role to tell what it looks like. */
export type RoleSaid = Pick<RoleBreakdown, 'kind' | 'called'> &
  Partial<Pick<RoleBreakdown, 'name' | 'description' | 'speaks'>>;

/** An operator that makes the character, with its parameters. */
export interface RoleLook {
  operator: 'character.random' | 'character.create';
  params: Record<string, unknown>;
}

const SHE =
  /\b(?:woman|girl|mother|mom|mum|mama|lady|sister|daughter|aunt|niece|wife|queen|princess|witch|grandma|granny|grandmother|waitress|actress|nun|mrs|ms|miss|madam)\b/;
const HE =
  /\b(?:man|boy|father|dad|papa|gentleman|brother|son|uncle|nephew|husband|king|prince|wizard|grandpa|granddad|grandfather|waiter|monk|mr|sir)\b/;
/** First names that mostly women, and mostly men, bear. */
const HER_NAMES = new Set(
  (
    'ada agnes alice alma amara amelia amy anna anne astrid aya beatrice bella carla carmen cara charlotte chloe clara ' +
    'daisy diana dora edda edith elena elif elisa ella ellen elsa emily emma erika esther eva eve fatima fiona flora ' +
    'frida gerda grace greta hanna hannah hazel heidi helen helena hilda ida ines ingrid irene iris isabel jane jenny ' +
    'jill joan johanna josephine judith julia kara kate katrin kira lara laura lea lena leila lily lina linda lisa ' +
    'lola lotte louise lucia lucy luisa maja mara margaret maria marie marta martha mary maya mei mia mila mina mira ' +
    'molly nadia nina nora olga olivia pearl petra rita rosa rose ruby ruth sara sarah selma sofia sophie stella susan ' +
    'tara tess tilda tina tove ursula vera victoria violet wanda yara yuki zara zoe zuri'
  ).split(' '),
);
const HIS_NAMES = new Set(
  (
    'abel adam ahmed albert alfred ali andre anton arthur axel ben bert boris bruno carl carlos charles charlie dan ' +
    'daniel david diego edgar emil eric ernst felix finn frank fred fritz georg george gustav hans harry hassan hector ' +
    'hein henrik henry hugo ibrahim igor ivan jack jacob jakob jamal james jan jean jim joe johann john jonas jorge ' +
    'joseph juan karl kenji klaus kurt lars leo leon liam louis lukas luke magnus marco mark martin max michael miguel ' +
    'mike miles moritz niels noah olaf oliver omar oscar oskar otto pablo paul pedro peter philip pierre rafael ralf ' +
    'ravi richard robert ruben rudi sam samuel sebastian sergei simon stefan sven ted theo thomas tim tobias tom tomas ' +
    'tony victor viktor walter werner will william yusuf'
  ).split(' '),
);

/** Whether a role is a man or a boy, or a woman or a girl; null when nothing says so. */
export function roleSex(role: RoleSaid): 'man' | 'woman' | null {
  if (role.kind === 'man' || role.kind === 'woman') return role.kind;
  if (role.called) return role.called === 'he' ? 'man' : 'woman';
  const words = `${role.name ?? ''} ${role.description ?? ''}`.toLowerCase();
  if (SHE.test(words)) return 'woman';
  if (HE.test(words)) return 'man';
  for (const w of (role.name ?? '').toLowerCase().split(/[^\p{L}]+/u)) {
    if (HER_NAMES.has(w)) return 'woman';
    if (HIS_NAMES.has(w)) return 'man';
  }
  return null;
}

const CREATURES: readonly [RegExp, Species][] = [
  [/\b(?:cat|kitten|tomcat)\b/, 'cat'],
  [/\b(?:fox|vixen)\b/, 'fox'],
  [/\b(?:dog|puppy|hound|terrier|wolf)\b/, 'dog'],
  [/\bbear\b/, 'bear'],
  [/\b(?:rabbit|bunny|hare)\b/, 'rabbit'],
  [/\b(?:mouse|rat)\b/, 'mouse'],
  [/\b(?:monster|creature|goblin|troll|gremlin|ogre|imp|alien|beast)\b/, 'monster'],
];

/** The words of a script for what a character may wear. */
const WORN: readonly [RegExp, ClothesItem][] = [
  [/raincoat|oilskin/, 'raincoat'],
  [/(?:woolly|wool|knitted) (?:hat|cap)|beanie/, 'beanie'],
  [/sou'?wester/, 'sou_wester'],
  [/t-?shirt/, 'tshirt'],
  [/dungarees|overalls/, 'dungarees'],
  [/sweater|jumper|pullover|jersey|cardigan/, 'sweater'],
  [/hoodie/, 'hoodie'],
  [/dress|gown/, 'dress'],
  [/skirt/, 'skirt'],
  [/apron/, 'apron'],
  [/jacket|blazer/, 'jacket'],
  [/coat/, 'coat'],
  [/scarf/, 'scarf'],
  [/glasses|spectacles/, 'glasses'],
  [/headband/, 'headband'],
  [/helmet/, 'helmet'],
  [/cape|cloak/, 'cape'],
  [/gloves|mittens/, 'gloves'],
  [/wellies|wellingtons|(?:rubber|rain) boots/, 'wellies'],
  [/boots/, 'boots'],
  [/sneakers|trainers/, 'sneakers'],
  [/backpack|rucksack/, 'backpack'],
  [/shorts/, 'shorts'],
  [/trousers|jeans/, 'trousers'],
  [/cap/, 'cap'],
  [/hat/, 'hat'],
  [/shirt|blouse/, 'shirt'],
];

const colourIn = (words: string): string | undefined =>
  words
    .split(/[^a-z]+/)
    .map((w) => COLOR_WORDS[w])
    .findLast((c) => c);

/** What a description says somebody wears: 'in a red scarf and rubber boots'. */
export function wornIn(description: string): { item: ClothesItem; color?: string }[] {
  const out: { item: ClothesItem; color?: string }[] = [];
  let left = description.toLowerCase();
  for (const [re, item] of WORN) {
    const m = new RegExp(`((?:[a-z]+[ -]){0,3}?)\\b(?:${re.source})\\b`).exec(left);
    if (!m || out.some((x) => CLOTHES_SLOT[x.item] === CLOTHES_SLOT[item])) continue;
    // the colour stands before the thing, after what else is worn: 'in a red coat with a hat'
    const color = colourIn(m[1].split(/\b(?:and|with|in|under|over)\b/).at(-1)!);
    out.push({ item, ...(color ? { color } : {}) });
    left = `${left.slice(0, m.index)} , ${left.slice(m.index + m[0].length)}`;
  }
  return out;
}

/** A number for a name, the same each time. */
const numberOf = (name: string): number =>
  [...name.toUpperCase()].reduce((n, c) => (n * 31 + c.codePointAt(0)!) % 900_000, 7);

/** How many people are tried so that nobody looks like somebody before them. */
const TRIED = 60;

/**
 * What everybody of a cast looks like, by name; nobody for whom the desk has an animal that goes on four legs and
 * says nothing.
 */
export function roleLooks(cast: readonly RoleSaid[]): Map<string, RoleLook> {
  const out = new Map<string, RoleLook>();
  const hair = new Set<string>();
  const tops = new Set<string>();
  for (const role of cast) {
    const name = role.name ?? '';
    const words = (role.description ?? '').toLowerCase();
    const wears = wornIn(words);
    const species = CREATURES.find(([re]) => re.test(`${name.toLowerCase()} ${words}`))?.[1];
    const person = !role.kind || isHumanoidKind(role.kind);
    if (species && (person || role.speaks)) {
      const color = colourIn(words.replace(/\b(?:in|with|wearing) .*/, ''));
      out.set(name, {
        operator: 'character.create',
        params: {
          species,
          ...(color ? { skin: color } : {}),
          ...(wears.length ? { clothes: wears } : {}),
        },
      });
      continue;
    }
    if (!person) continue;
    const sex = roleSex(role);
    const human = role.kind && isHumanoidKind(role.kind) ? role.kind : undefined;
    const kind = human === 'adult' && sex ? sex : human;
    const first = numberOf(name);
    let seed = first;
    let best = -1;
    let look = { hair: '', top: '' };
    for (let i = 0; i < TRIED && best < 2; i++) {
      const spec = randomCharacterSpec(first + i, kind, sex);
      const one = {
        hair: spec.hair!.style!,
        top: spec.clothes?.find((c) => CLOTHES_SLOT[c.item] === 'outer')?.color ?? spec.clothes![0].color!,
      };
      const fits = (tops.has(one.top) ? 0 : 1) + (hair.has(one.hair) ? 0 : 1);
      if (fits > best) [best, seed, look] = [fits, first + i, one];
    }
    hair.add(look.hair);
    tops.add(look.top);
    out.set(name, {
      operator: 'character.random',
      params: {
        seed,
        ...(kind ? { kind } : {}),
        ...(sex && kind !== sex ? { sex } : {}),
        ...(wears.length ? { wears } : {}),
      },
    });
  }
  return out;
}
