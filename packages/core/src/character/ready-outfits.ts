import type { HumanoidKind } from '../desk/characters/mannequin';
import { BEFORE, CLOTH, colourIn, patternIn } from './clothes-words';
import { CHARACTER_PRESETS } from './presets';
import { CLOTHES_SLOT, type CharacterClothes, type ClothesItem } from './spec';

/*
 * Outfits there is one word for: pyjamas, winter clothes, a suit. Each is whole, from head to foot, in cloth that suits
 * who wears it: always the same one for the same person, and in the colour that is said.
 */

/** Who an outfit is for. */
export interface Wearer {
  /** A girl or a woman; null: nobody said. */
  her: boolean | null;
  kind: HumanoidKind;
  usual: readonly CharacterClothes[];
  /** One of several, always the same one for the same person. */
  one<T>(of: readonly T[]): T;
}

export interface ReadyOutfit {
  /** What it is called. */
  name: string;
  /** Words for it, as a pattern. */
  words: string;
  /** People are met in it on any day: said of somebody a script introduces it is what they always wear. */
  daily?: boolean;
  /** Its pieces; `main` are those that are meant by 'blue pyjamas'. */
  wear(who: Wearer): { main: CharacterClothes[]; more?: CharacterClothes[] };
}

const of = (item: ClothesItem, color: string, more: Partial<CharacterClothes> = {}): CharacterClothes => ({
  item,
  color,
  ...more,
});
const DARK = '#23262e';
const SHOES = of('boots', '#2b211d');

const suit = (who: Wearer) => {
  const color = who.one([DARK, '#2f3b52', '#4a4038']);
  return { main: [of('jacket', color), of('trousers', color)], more: [of('shirt', '#f4f1ea'), SHOES] };
};
const gown = (who: Wearer) => ({
  main: [of('dress', who.one(['#b8324a', '#3f5fa8', '#2f8a72', '#8a4fa3']), { length: 0.25 })],
  more: [of('sneakers', '#f4f1ea')],
});
const ofPreset = (name: keyof typeof CHARACTER_PRESETS) => () => ({
  main: [],
  more: [...CHARACTER_PRESETS[name].spec.clothes!],
});

/** The longer words before those that stand in them: a swimsuit is no suit. */
export const READY_OUTFITS: readonly ReadyOutfit[] = [
  {
    name: 'pyjamas',
    words: 'pyjamas?|pajamas?|pjs|night ?clothes|sleepwear|sleepsuit|onesie',
    wear(who) {
      const color = who.one(['#8fb0d6', '#9ccbb0', '#e0a3b4', '#e6cf86', '#b6a5d8']);
      const cloth = { pattern: 'stripes', pattern_color: '#f7f4ec' } as const;
      return { main: [of('longsleeve', color, cloth), of('trousers', color, cloth)] };
    },
  },
  {
    name: 'nightgown',
    words: 'night ?gown|night ?dress|night ?shirt|nightie',
    wear: (who) => ({ main: [of('dress', who.one(['#eef0f4', '#dfe8f4', '#f4e6e2']), { length: 0.8 })] }),
  },
  {
    name: 'dressing gown',
    words: 'dressing ?gown|bath ?robe|house ?coat',
    wear: (who) => ({
      main: [of('coat', who.one(['#8a3b46', '#3f5578', '#4f6b52']), { fit: 0.3 })],
      more: [of('longsleeve', '#e9e4d8'), of('trousers', '#a9b4c6')],
    }),
  },
  {
    name: 'swimsuit',
    words:
      'swim ?suit|swim ?wear|(?:swim(?:ming)?|bathing) (?:suit|costume|trunks|shorts|things|clothes|gear)|beach ?wear',
    wear(who) {
      const color = who.one(['#2f7fb8', '#d8553f', '#1f9a8a', '#e0a02e']);
      return { main: [of('tank', color), of('shorts', color)] };
    },
  },
  {
    name: 'winter clothes',
    words: '(?:winter|warm|snow) (?:clothes|clothing|things|gear|outfit)|snow ?suit',
    wear(who) {
      const wool = who.one(['#d9a441', '#c8442f', '#4f8fb8']);
      return {
        main: [of('coat', who.one(['#3f6b52', '#37507a', '#7d3540']), { fit: 0.35 })],
        more: [
          of('sweater', '#cfc4ae'),
          of('trousers', '#3c4654'),
          of('scarf', wool),
          of('beanie', wool),
          of('gloves', wool),
          of('boots', '#4a3428'),
        ],
      };
    },
  },
  {
    name: 'rain gear',
    words: '(?:rain|wet-weather|foul-weather) (?:clothes|clothing|things|gear)|rain ?wear',
    wear(who) {
      const color = who.one(['#e9b824', '#d8553f', '#2f7fb8']);
      const under = who.usual.filter((c) => c.item !== 'dress' && /top|bottom/.test(CLOTHES_SLOT[c.item]));
      return {
        main: [of('raincoat', color), of('sou_wester', color)],
        more: [
          ...(under.length === 2 ? under : [of('sweater', '#cfc4ae'), of('trousers', '#3c4654')]),
          of('wellies', color),
        ],
      };
    },
  },
  {
    name: 'party dress',
    words: '(?:party|ball|evening|wedding|cocktail) (?:dress|gown|frock)|ball ?gown',
    wear: gown,
  },
  {
    name: 'best clothes',
    words:
      '(?:best|party|festive|smart|formal|elegant|evening) (?:clothes|clothing|things|outfit)|(?:sunday|holiday) best|finery',
    wear: (who) => (who.her ? gown(who) : suit(who)),
  },
  {
    name: 'space suit',
    words: 'space ?suit',
    daily: true,
    wear: ofPreset('astronaut'),
  },
  { name: 'armour', words: '(?:suit of )?armou?r', daily: true, wear: ofPreset('knight') },
  {
    name: 'tracksuit',
    words: 'track ?suit|jogging (?:suit|clothes|things)',
    wear(who) {
      const color = who.one(['#37507a', '#3b3f46', '#8a2f3c']);
      return { main: [of('hoodie', color), of('trousers', color)], more: [of('sneakers', '#f4f1ea')] };
    },
  },
  {
    name: 'sports clothes',
    words:
      '(?:sports?|gym|running|training|football) (?:clothes|clothing|things|gear|kit|outfit)|sports ?wear|(?:football|sports) (?:shirt|jersey) and shorts',
    wear: (who) => ({
      main: [of('tshirt', who.one(['#d8553f', '#2f7fb8', '#3f9a5a']))],
      more: [of('shorts', DARK), of('sneakers', '#f4f1ea')],
    }),
  },
  {
    name: 'work clothes',
    words: 'work(?:ing)? (?:clothes|clothing|things|gear)|boiler ?suit',
    daily: true,
    wear: () => ({
      main: [of('dungarees', '#4a6a8f')],
      more: [of('tshirt', '#e4ddcc'), of('boots', '#5a4030'), of('gloves', '#d9c193')],
    }),
  },
  {
    name: 'school uniform',
    words: 'school (?:uniform|clothes|things)',
    daily: true,
    wear: (who) => ({
      main: [of('jacket', who.one(['#2b3a5e', '#5e2b38', '#2f4f42']))],
      more: [
        of('shirt', '#f4f1ea'),
        who.her ? of('skirt', '#6a6e78') : of(who.kind === 'child' ? 'shorts' : 'trousers', '#6a6e78'),
        SHOES,
      ],
    }),
  },
  {
    name: 'summer clothes',
    words: 'summer (?:clothes|clothing|things|outfit)',
    wear: (who) => ({
      main: [of('tshirt', who.one(['#e6cf86', '#9ccbb0', '#e08a6a']))],
      more: [of('shorts', '#4f6d8f'), of('sneakers', '#f4f1ea')],
    }),
  },
  {
    name: 'suit',
    words: '(?:dinner|business|three-piece )?suit|tuxedo|tail ?coat|dinner jacket',
    daily: true,
    wear: suit,
  },
];

/** An outfit there is a word for, as somebody spoke of it. */
export interface MeantOutfit {
  outfit: ReadyOutfit;
  /** The words before its name: 'blue striped'. */
  before: string;
  /** All of it, as it stands in the words. */
  text: string;
}

const KNOWN = READY_OUTFITS.map((outfit) => ({
  outfit,
  re: new RegExp(`\\b${BEFORE}(?:${outfit.words})(?:e?s)?\\b`, 'i'),
}));

/** The first outfit of these the words speak of; null: none there is one word for. */
export function readyOutfitIn(words: string): MeantOutfit | null {
  for (const { outfit, re } of KNOWN) {
    const hit = re.exec(words);
    if (hit) return { outfit, before: hit[1] ?? '', text: hit[0] };
  }
  return null;
}

const FOR_A_SCENE = READY_OUTFITS.filter((o) => !o.daily)
  .map((o) => o.words)
  .join('|');
const COSTUME = new RegExp(
  `(?:[,;]\\s*)?(?:\\b(?:still|now|only|just)\\s+)*(?:\\b(?:in|wearing|wears|dressed in)\\s+)?(?:\\b(?:an?|the|his|her|their)\\s+)?` +
    `\\b${BEFORE}(?:${FOR_A_SCENE})(?:e?s)?\\b`,
  'gi',
);
/** What is said of somebody without what they have on only where it is said: 'a girl of eight, in her nightgown'. */
export const withoutCostume = (about: string): string => about.replace(COSTUME, '').replace(/^[\s,;]+/, '');

/** What of it somebody puts on, in the colour and the cloth that were said. */
export function clothesOf(meant: MeantOutfit, who: Omit<Wearer, 'one'>, seed: number): CharacterClothes[] {
  const { main, more = [] } = meant.outfit.wear({ ...who, one: (list) => list[seed % list.length] });
  const before = meant.before.toLowerCase();
  const color = colourIn(before, CLOTH);
  const pattern = patternIn(before);
  return [
    ...more,
    ...main.map((c) => ({
      ...c,
      ...(color && { color }),
      ...(pattern && { pattern, pattern_color: c.pattern_color ?? '#f7f4ec' }),
    })),
  ];
}
