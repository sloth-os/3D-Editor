import { seedOf } from '../audio/picture/cue';
import { COLOR_WORDS } from '../desk/brief/plan';
import type { HumanoidKind } from '../desk/characters/mannequin';
import { sexOf } from './he-she';
import { CHARACTER_PRESETS, type CharacterPresetName } from './presets';
import { randomCharacterSpec } from './random';
import {
  CLOTHES_SLOT,
  mergeCharacterSpec,
  type BeardStyle,
  type CharacterClothes,
  type CharacterSpec,
  type ClothesItem,
  type ClothesSlot,
  type HairStyle,
} from './spec';
import type { Species } from './species';

/*
 * A person from the words of a script: '60, a bearded man in a thick grey coat'. What the words say is read
 * from tables; what they leave open is left to chance (random.ts), by the name.
 */

/** Colours of cloth that are no colours of paint. */
const CLOTH: Readonly<Record<string, string>> = {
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
const HAIR: Readonly<Record<string, string>> = {
  ...COLOR_WORDS,
  blond: '#e2b878',
  blonde: '#e2b878',
  fair: '#e2b878',
  golden: '#d9a85a',
  ginger: '#c2622c',
  red: '#b5502a',
  auburn: '#7a3420',
  chestnut: '#6b3a20',
  brown: '#5b3423',
  dark: '#2b1d18',
  black: '#1c1616',
  grey: '#a8a29a',
  gray: '#a8a29a',
  silver: '#c4c0b8',
  white: '#ece6da',
};
/** Words for a pattern of cloth. */
const PATTERNS: readonly (readonly [RegExp, NonNullable<CharacterClothes['pattern']>])[] = [
  [/^strip(?:ed|y)$/, 'stripes'],
  [/^(?:check(?:ed|ered)|tartan|plaid)$/, 'checks'],
  [/^(?:spotted|dotted|polka-dot(?:ted)?)$/, 'dots'],
];

/** What the clothes of a script are here, the longer words before those they end in. */
const CLOTHES: readonly (readonly [string, ClothesItem])[] = [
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
  ['sneakers|trainers', 'sneakers'],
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

const STYLES: readonly (readonly [RegExp, HairStyle])[] = [
  [/\bbalding\b/, 'wreath'],
  [/\bbald\b/, 'none'],
  [/\b(?:braids?|braided|plaits?|pigtails)\b/, 'braids'],
  [/\bponytail\b/, 'ponytail'],
  [/\bbun\b/, 'bun'],
  [/\bafro\b/, 'afro'],
  [/\bcurl(?:s|y)\b/, 'curls'],
  [/\bfringe\b/, 'fringe'],
  [/\bspiky\b/, 'spiky'],
  [/\b(?:tousled|messy|wild|unruly|untidy|shaggy)(?:-|\s+(?:[a-z-]+\s+)?)hair/, 'tousled'],
  [/\blong(?:-|\s+(?:[a-z-]+\s+)?)hair/, 'long'],
  [/\bshort(?:-|\s+(?:[a-z-]+\s+)?)hair/, 'short'],
];
const BEARDS: readonly (readonly [RegExp, BeardStyle])[] = [
  [/\b(?:clean-shaven|beardless|(?:no|without a) beard)\b/, 'none'],
  [/\b(?:stubble|stubbly|unshaven)\b/, 'stubble'],
  [/\bgoatee\b/, 'goatee'],
  [/\blong\s+(?:[a-z-]+\s+)?beard/, 'long'],
  [/\bshort\s+(?:[a-z-]+\s+)?beard/, 'short'],
  [/\bbeard(?:ed)?\b/, 'full'],
  [/\bm(?:o)?ustached?\b/, 'moustache'],
];

/** Build, by the words that are left when hair and clothes are read. */
const BUILDS: readonly (readonly [RegExp, CharacterSpec])[] = [
  [/\b(?:thin|skinny|lanky|slender|slim|gaunt|bony)\b/, { build: { weight: -0.7, belly: 0 } }],
  [/\b(?:fat|stout|plump|chubby|heavy|portly|round|big-bellied)\b/, { build: { weight: 0.75, belly: 0.7 } }],
  [/\b(?:strong|muscular|burly|sturdy|broad-shouldered)\b/, { build: { muscle: 0.8, shoulders: 0.6 } }],
  [/\b(?:dark|black|brown)-skinned\b/, { skin: '#7a4325' }],
  [/\bpale\b/, { skin: '#ffd2b4' }],
];
const HEIGHTS: readonly (readonly [RegExp, number])[] = [
  [/\b(?:tall|big|lanky|giant|huge|towering)\b/, 1.1],
  [/\b(?:short|small|tiny|little|petite)\b/, 0.9],
];

/** Whose clothes a trade has. */
const TRADES: readonly (readonly [RegExp, CharacterPresetName])[] = [
  [/\b(?:baker|cook|chef)\b/, 'baker'],
  [/\b(?:fisher(?:man|woman)?|angler)\b/, 'grandpa'],
  [/\b(?:sailor|seaman|deckhand)\b/, 'sailor'],
  [/\b(?:gardener|farmer)\b/, 'gardener'],
  [/\b(?:astronaut|cosmonaut|space(?:man|woman))\b/, 'astronaut'],
  [/\bknight\b/, 'knight'],
  [/\b(?:detective|inspector)\b/, 'detective'],
  [/\bmusician\b/, 'musician'],
];

/** Where the words that belong to an item begin. */
const STOPS =
  'a|an|the|his|her|their|its|in|with|and|or|of|at|on|for|who|has|wear(?:s|ing)|dressed|wrapped|man|woman|boy|girl|' +
  'child|lady|person';
const BEFORE = `((?:(?!(?:${STOPS})\\b)[a-z'-]+\\s+){0,4})`;
const NOT = '\\b(?:(no|without)\\s+(?:an?\\s+|any\\s+)?)?';

/** Parts of the body nobody has on what no words speak of. */
const SAID_ONLY: ReadonlySet<ClothesSlot> = new Set(['head', 'eyes', 'neck', 'back', 'cape', 'hands']);
const GREYS_AT = 55;
const BEARD_AT = 21;
/** How far the numbers of one name lie apart. */
const SEED_STEP = 7919;

const colourIn = (words: string, table: Readonly<Record<string, string>>): string | undefined =>
  words
    .split(/\s+/)
    .reverse()
    .map((w) => table[w])
    .find(Boolean);

/** One piece of clothing with the words before it: 'long red'. */
function piece(item: ClothesItem, words: string): CharacterClothes {
  const list = words.trim().split(/\s+/);
  const color = colourIn(words, CLOTH);
  const pattern = PATTERNS.find(([re]) => list.some((w) => re.test(w)))?.[1];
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

const CREATURES: readonly (readonly [RegExp, Species])[] = [
  [/\b(?:cat|kitten|tomcat)$/, 'cat'],
  [/\b(?:fox|vixen)$/, 'fox'],
  [/\b(?:dog|puppy|hound|terrier|wolf)$/, 'dog'],
  [/\bbear$/, 'bear'],
  [/\b(?:rabbit|bunny|hare)$/, 'rabbit'],
  [/\b(?:mouse|rat)$/, 'mouse'],
  [/\b(?:monster|creature|goblin|troll|gremlin|ogre|imp|alien|beast)$/, 'monster'],
];
/** The parts of a description that say who it is, not what is with them: 'a boy with a toy bear' is no bear. */
export const beings = (words: string): string[] =>
  words
    .toLowerCase()
    .split(/[,.;:()]/)
    .map((part) => part.split(/\s(?:in|with|of|on|at|from|who|and|wearing|like)\s/)[0].trim());

/** The creature the words speak of; null for a person. */
export function creatureIn(words: string): Species | null {
  const parts = beings(words);
  return CREATURES.find(([re]) => parts.some((part) => re.test(part)))?.[1] ?? null;
}

/** Of what age and sex the person is the words speak of, as far as they tell. */
export function kindInWords(about: string, age: number | null = null): HumanoidKind | undefined {
  const words = beings(about).join(' , ');
  if (/\b(?:toddler|baby)\b/.test(words) || (age !== null && age < 4)) return 'toddler';
  if (age === null ? /\b(?:boy|girl|child|kid)\b/.test(words) : age < 14) return 'child';
  if (
    age === null
      ? /\b(?:old(?! friend)|elderly|grand(?:[mp]a|mother|father|dad)|granny)\b/.test(words)
      : age >= 65
  )
    return 'elder';
  const sex = sexOf(words);
  return sex ? (sex === 'she' ? 'woman' : 'man') : undefined;
}

/** The clothes the words speak of, the parts of the body they leave bare, and the other words. */
function clothesIn(words: string): {
  worn: Map<ClothesSlot, CharacterClothes>;
  bare: Set<ClothesSlot>;
  left: string;
} {
  const worn = new Map<ClothesSlot, CharacterClothes>();
  const bare = new Set<ClothesSlot>();
  let left = words;
  for (const [names, item] of CLOTHES)
    left = left.replace(
      new RegExp(`${NOT}${BEFORE}(?:${names})\\b`, 'g'),
      (_, no: string, before: string) => {
        const slot = CLOTHES_SLOT[item];
        if (no) bare.add(slot);
        else if (!worn.has(slot)) worn.set(slot, piece(item, before));
        return ' ,';
      },
    );
  return { worn, bare, left };
}

/** A creature has the coat of its kind, unless a colour is said of it, and wears what is said. */
function describedCreature(species: Species, words: string, kind?: HumanoidKind): CharacterSpec {
  const { worn, left } = clothesIn(words);
  const skin = colourIn(beings(left).join(' '), COLOR_WORDS);
  let spec: CharacterSpec = {
    species,
    ...(kind ? { kind } : {}),
    ...(skin ? { skin } : {}),
    ...(worn.size ? { clothes: [...worn.values()] } : {}),
  };
  for (const [re, change] of BUILDS)
    if (change.build && re.test(left)) spec = mergeCharacterSpec(spec, change);
  return spec;
}

/**
 * The person or creature `about` speaks of. `kind` counts over the words, `base` gives what they leave open
 * (default: chance, by `name`; each `seed` another one whom the words fit).
 */
export function describedCharacterSpec(
  about: string,
  o: { kind?: HumanoidKind; name?: string; seed?: number; base?: CharacterSpec } = {},
): CharacterSpec {
  let rest = ` ${about.toLowerCase().replace(/’/g, "'").replace(/\s+/g, ' ')} `;
  const age = Number(/\b(\d{1,2})\b/.exec(rest)?.[1] ?? NaN);
  const kind = o.kind ?? kindInWords(rest, Number.isNaN(age) ? null : age) ?? o.base?.kind;
  const species = o.base ? null : creatureIn(about);
  if (species) return describedCreature(species, rest, o.kind);
  const seed = (seedOf((o.name ?? about).toLowerCase()) + (o.seed ?? 0) * SEED_STEP) >>> 0;
  const chosen = o.base ?? randomCharacterSpec(seed, kind, sexOf(rest) ?? undefined);
  const trade = TRADES.find(([re]) => re.test(rest));
  const outfit = trade
    ? CHARACTER_PRESETS[trade[1]].spec.clothes!
    : (chosen.clothes ?? []).filter((c) => o.base || !SAID_ONLY.has(CLOTHES_SLOT[c.item]));

  // hair and beard, before the clothes: 'a short grey beard'
  const hair: NonNullable<CharacterSpec['hair']> = {};
  const style = STYLES.find(([re]) => re.test(rest))?.[1];
  if (style) hair.style = style;
  if (/\blong braids?\b/.test(rest)) hair.length = 0.6;
  const beard = BEARDS.find(([re]) => re.test(rest))?.[1];
  if (beard) hair.beard = beard;
  const own = new RegExp(`${BEFORE}(?:hair|curls|braids|plaits|pigtails|ponytail|bun|locks)\\b`).exec(
    rest,
  )?.[1];
  const shade =
    colourIn(own ?? '', HAIR) ??
    HAIR[/\b([a-z]+)-haired\b/.exec(rest)?.[1] ?? ''] ??
    (/\bblonde?\b/.test(rest)
      ? HAIR.blonde
      : /\bredhead(?:ed)?\b|\bginger\b/.test(rest)
        ? HAIR.ginger
        : undefined);
  if (!beard && !o.base && (age < BEARD_AT || /\bboy\b/.test(rest))) hair.beard = 'none';
  const grown = kind === 'elder' ? undefined : age >= GREYS_AT ? HAIR.grey : undefined;
  const color = shade ?? (o.base ? undefined : grown);
  if (color) hair.color = color;
  const beardShade = colourIn(
    new RegExp(`${BEFORE}(?:beard|moustache|goatee)\\b`).exec(rest)?.[1] ?? '',
    HAIR,
  );
  if (beardShade) {
    hair.beard_color = beardShade;
    if (!shade) hair.color = beardShade;
  }
  rest = rest.replace(
    new RegExp(
      `${BEFORE}(?:[a-z]+-haired|hair|curls|braids|plaits|pigtails|ponytail|bun|locks|beard|moustache|goatee)\\b`,
      'g',
    ),
    ' ,',
  );

  // clothes: what is said takes the place of what covers the same part
  const { worn, bare, left: others } = clothesIn(rest);
  rest = others;
  const dressed = (slot: ClothesSlot): string | undefined => worn.get(slot)?.item;
  const left = outfit.filter((c) => {
    const slot = CLOTHES_SLOT[c.item];
    if (worn.has(slot) || bare.has(slot)) return false;
    // nothing by chance over what is told
    if (slot === 'outer' && worn.has('top') && !trade && !o.base) return false;
    if (slot === 'head' && style && !o.base) return false;
    return !(slot === 'bottom' && dressed('top') === 'dress') && !(c.item === 'dress' && worn.has('bottom'));
  });
  if (!worn.has('top') && !left.some((c) => CLOTHES_SLOT[c.item] === 'top')) left.push({ item: 'shirt' });
  const [, all, tone] = /\b(all )?in (?:all )?([a-z]+)(?= ?[,.;]| and | $)/.exec(rest) ?? [];
  const plain = CLOTH[tone ?? ''];
  const top = left.find(
    (c) => CLOTHES_SLOT[c.item] === (left.some((x) => CLOTHES_SLOT[x.item] === 'outer') ? 'outer' : 'top'),
  );
  const clothes = [
    ...left.map((c) => (plain && (all || c === top) ? { item: c.item, color: plain } : c)),
    ...worn.values(),
  ];

  let spec = mergeCharacterSpec(chosen, { ...(kind ? { kind } : {}), hair, clothes });
  // the ways of a trade are worn, not grown; a body is what is left of the words
  for (const [re, change] of BUILDS) if (re.test(rest)) spec = mergeCharacterSpec(spec, change);
  const tall = HEIGHTS.find(([re]) => re.test(rest))?.[1];
  if (tall && spec.height) spec.height = Math.round(spec.height * tall * 100) / 100;
  return spec;
}
