import { seedOf } from '../audio/picture/cue';
import { COLOR_WORDS } from '../desk/brief/plan';
import type { HumanoidKind } from '../desk/characters/mannequin';
import { BEFORE, clothesIn, CLOTH, colourIn } from './clothes-words';
import { sexOf } from './he-she';
import { CHARACTER_PRESETS, type CharacterPresetName } from './presets';
import { randomCharacterSpec } from './random';
import { clothesOf, readyOutfitIn } from './ready-outfits';
import {
  CLOTHES_SLOT,
  mergeCharacterSpec,
  type BeardStyle,
  type CharacterClothes,
  type CharacterSpec,
  type ClothesSlot,
  type HairStyle,
} from './spec';
import type { Species } from './species';

/*
 * A person from the words of a script: '60, a bearded man in a thick grey coat'. What the words say is read
 * from tables; what they leave open is left to chance (random.ts), by the name.
 */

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

/** The clothes of the trade the words speak of: a sailor's, a knight's; null: none. */
export function tradeClothes(words: string): readonly CharacterClothes[] | null {
  const trade = TRADES.find(([re]) => re.test(words));
  return trade ? CHARACTER_PRESETS[trade[1]].spec.clothes! : null;
}

/** Parts of the body nobody has on what no words speak of. */
const SAID_ONLY: ReadonlySet<ClothesSlot> = new Set(['head', 'eyes', 'neck', 'back', 'cape', 'hands']);
const GREYS_AT = 55;
const BEARD_AT = 21;
/** How far the numbers of one name lie apart. */
const SEED_STEP = 7919;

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
  const trade = tradeClothes(rest);
  /** An outfit there is one word for: 'in a black suit'. */
  const meant = readyOutfitIn(rest);
  const sex = chosen.kind === 'woman' ? 'she' : (sexOf(rest) ?? null);
  const outfit = meant
    ? clothesOf(
        meant,
        { her: sex && sex === 'she', kind: kind ?? 'adult', usual: chosen.clothes ?? [] },
        seedOf((o.name ?? about).toLowerCase()),
      )
    : trade
      ? trade
      : (chosen.clothes ?? []).filter((c) => o.base || !SAID_ONLY.has(CLOTHES_SLOT[c.item]));
  if (meant) rest = rest.replace(meant.text, ' ,');
  /** Whose clothes hang together: nothing of them is left to chance. */
  const whole = !!(trade || meant || o.base);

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
    if (slot === 'outer' && worn.has('top') && !whole) return false;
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
