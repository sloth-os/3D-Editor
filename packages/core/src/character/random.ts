import type { HumanoidKind } from '../desk/characters/mannequin';
import { chance } from './hair-lock';
import type { BeardStyle, CharacterSpec, ClothesItem, FaceShapeName, HairStyle, NoseName } from './spec';

/*
 * People left to chance: a seed gives a whole spec, always the same one. Chance picks among things that
 * go together (skin with hair, one palette for all clothes, clothes that are worn together), so every
 * one of them can stand in a film.
 */

/** Skin with the hair and the eyes that go with it. */
const LOOKS: readonly { skin: string; hair: readonly string[]; eyes: readonly string[] }[] = [
  { skin: '#ffc09a', hair: ['#d9a85a', '#c2622c', '#8a4a24', '#e2b878'], eyes: ['#4b7aa6', '#5c8a5a'] },
  {
    skin: '#f6a878',
    hair: ['#5b3423', '#8a4a24', '#2f2320', '#b0703a'],
    eyes: ['#3f6b4f', '#5a3a1e', '#4d7f9c'],
  },
  { skin: '#f0b080', hair: ['#1c1616', '#231c1b', '#3a2a22'], eyes: ['#33211a', '#4a2f1c'] },
  { skin: '#cf8450', hair: ['#1f1714', '#3a2418', '#4a2f20'], eyes: ['#3a2417', '#6b4a24'] },
  { skin: '#a5602f', hair: ['#17110f', '#2b1d18'], eyes: ['#3a2417', '#5a3a1e'] },
  { skin: '#7a4325', hair: ['#17110f', '#1f1714', '#3a2018'], eyes: ['#2c1a12', '#4a2f1c'] },
];
const GREY = ['#e4e0d8', '#cfc8bd', '#a8a29a', '#f0ece4'];

/** Five colours that go together: main, second, light, accent, leather. */
const PALETTES: readonly (readonly [string, string, string, string, string])[] = [
  ['#d9a036', '#24565a', '#f4ead2', '#b8432f', '#6b4630'],
  ['#c9584a', '#3b5680', '#f3e6cf', '#e8b64a', '#5b3b27'],
  ['#4f86b8', '#5a4a3c', '#f1ece0', '#e2743c', '#7a4a2f'],
  ['#7d8f5a', '#4a3b30', '#efe6cc', '#c8792c', '#5b3b27'],
  ['#8e5b7d', '#3c4460', '#eee3dc', '#e0a13c', '#4a3223'],
  ['#2f7f79', '#6a4a3a', '#f2e4c4', '#d8574d', '#8c4f2e'],
  ['#e08a5a', '#36566b', '#fbeed8', '#5f8f6a', '#6b4630'],
  ['#5b6f9e', '#7a5a48', '#ece7dd', '#d14f5c', '#3f2d22'],
];

type Part = 0 | 1 | 2 | 3 | 4;
interface Piece {
  item: ClothesItem;
  /** Its colour and its trim, places in the palette. */
  c: Part;
  t?: Part;
  /** Whether chance may give it a pattern in this colour. */
  p?: Part;
}
type Outfit = readonly Piece[];

const TROUSERS: Outfit = [{ item: 'trousers', c: 1 }];
const OUTFITS: Record<'grown' | 'skirted' | 'child' | 'toddler', readonly Outfit[]> = {
  grown: [
    [{ item: 'tshirt', c: 0, t: 0, p: 2 }, ...TROUSERS, { item: 'sneakers', c: 2, t: 2 }],
    [{ item: 'longsleeve', c: 2, t: 0, p: 0 }, ...TROUSERS, { item: 'boots', c: 4 }],
    [{ item: 'sweater', c: 0, t: 0 }, ...TROUSERS, { item: 'boots', c: 4 }],
    [
      { item: 'shirt', c: 2, t: 2, p: 0 },
      { item: 'dungarees', c: 1, t: 3 },
      { item: 'boots', c: 4 },
    ],
    [
      { item: 'tshirt', c: 2, t: 2 },
      ...TROUSERS,
      { item: 'jacket', c: 0, t: 1 },
      { item: 'sneakers', c: 3, t: 2 },
    ],
    [{ item: 'sweater', c: 2, t: 2 }, ...TROUSERS, { item: 'coat', c: 0, t: 4 }, { item: 'boots', c: 4 }],
    [{ item: 'hoodie', c: 0, t: 2 }, ...TROUSERS, { item: 'sneakers', c: 2, t: 3 }],
    [{ item: 'shirt', c: 0, t: 2, p: 2 }, ...TROUSERS, { item: 'boots', c: 4 }],
  ],
  skirted: [
    [
      { item: 'dress', c: 0, t: 2, p: 2 },
      { item: 'boots', c: 4 },
    ],
    [
      { item: 'shirt', c: 2, t: 2 },
      { item: 'skirt', c: 0, t: 0, p: 2 },
      { item: 'boots', c: 4 },
    ],
    [
      { item: 'sweater', c: 0, t: 0 },
      { item: 'skirt', c: 1, t: 1, p: 2 },
      { item: 'sneakers', c: 2, t: 2 },
    ],
  ],
  child: [
    [
      { item: 'tshirt', c: 0, t: 2, p: 2 },
      { item: 'shorts', c: 1 },
      { item: 'sneakers', c: 3, t: 2 },
    ],
    [
      { item: 'hoodie', c: 0, t: 2 },
      { item: 'trousers', c: 1 },
      { item: 'sneakers', c: 3, t: 2 },
    ],
    [
      { item: 'longsleeve', c: 2, t: 0, p: 0 },
      { item: 'dungarees', c: 1, t: 3 },
      { item: 'sneakers', c: 3, t: 2 },
    ],
    [
      { item: 'sweater', c: 2 },
      { item: 'trousers', c: 1 },
      { item: 'raincoat', c: 0, t: 4 },
      { item: 'wellies', c: 3 },
    ],
    [
      { item: 'dress', c: 0, t: 2, p: 2 },
      { item: 'sneakers', c: 3, t: 2 },
    ],
  ],
  toddler: [
    [
      { item: 'longsleeve', c: 0, t: 2, p: 2 },
      { item: 'shorts', c: 1 },
    ],
    [
      { item: 'tshirt', c: 2, t: 0, p: 0 },
      { item: 'dungarees', c: 1, t: 3 },
    ],
    [{ item: 'dress', c: 0, t: 2, p: 2 }],
  ],
};
const EXTRAS: Record<'grown' | 'child', readonly (Piece | null)[]> = {
  grown: [
    null,
    null,
    null,
    { item: 'glasses', c: 4 },
    { item: 'scarf', c: 3, t: 2 },
    { item: 'beanie', c: 3 },
    { item: 'hat', c: 4, t: 1 },
    { item: 'cap', c: 3, t: 1 },
  ],
  child: [
    null,
    null,
    { item: 'cap', c: 3, t: 1 },
    { item: 'beanie', c: 3 },
    { item: 'glasses', c: 4 },
    { item: 'backpack', c: 3, t: 4 },
  ],
};

const CUTS: Record<'man' | 'woman' | 'child' | 'boy' | 'girl' | 'toddler' | 'elder', readonly HairStyle[]> = {
  man: ['side_part', 'short', 'tousled', 'undercut', 'combed_back', 'curls', 'spiky', 'long'],
  woman: ['bob', 'fringe', 'long', 'ponytail', 'bun', 'curls', 'braids', 'short', 'side_part'],
  child: ['tousled', 'bob', 'fringe', 'ponytail', 'braids', 'short', 'spiky', 'curls'],
  boy: ['tousled', 'short', 'spiky', 'curls', 'side_part'],
  girl: ['bob', 'fringe', 'ponytail', 'braids', 'long'],
  toddler: ['short', 'tousled'],
  elder: ['combed_back', 'wreath', 'bun', 'bob', 'side_part', 'curls'],
};
const TIGHT: readonly HairStyle[] = ['afro', 'short', 'curls', 'bun', 'braids'];
const SHAPES: readonly FaceShapeName[] = ['oval', 'round', 'square', 'heart', 'long', 'jowly'];
const NOSES: readonly NoseName[] = ['button', 'snub', 'round', 'straight', 'long', 'broad', 'hooked'];
const KINDS: readonly HumanoidKind[] = ['man', 'woman', 'man', 'woman', 'child', 'child', 'elder', 'toddler'];

/** A person by chance: the same seed, kind and sex give the same one. `sex`: when a child or an old one is known to be it. */
export function randomCharacterSpec(seed: number, kind?: HumanoidKind, sex?: 'he' | 'she'): CharacterSpec {
  let n = 0;
  const u = (): number => chance(seed, 500 + n++);
  const pick = <T>(list: readonly T[]): T => list[Math.min(list.length - 1, Math.floor(u() * list.length))];
  /** Around 0, seldom far from it. */
  const about = (wide: number): number => Math.round((u() + u() - 1) * wide * 100) / 100;

  const first = pick(KINDS);
  const who = kind ?? first;
  const coin = who === 'man' || (who !== 'woman' && u() < 0.5);
  const manly = sex ? sex === 'he' : coin;
  const small = who === 'child' || who === 'toddler';
  const look = pick(LOOKS);
  const dark = LOOKS.indexOf(look) > 3;
  const palette = pick(PALETTES);

  const cuts =
    CUTS[
      who === 'adult' ? (manly ? 'man' : 'woman') : who === 'child' && sex ? (manly ? 'boy' : 'girl') : who
    ];
  let style = dark && !small && u() < 0.6 ? pick(TIGHT) : pick(cuts);
  if (who === 'elder') {
    if (manly && (style === 'bun' || style === 'bob')) style = 'wreath';
    if (!manly && (style === 'wreath' || style === 'combed_back')) style = 'bun';
  }
  const hair = who === 'elder' ? pick(GREY) : pick(look.hair);
  const bearded = manly && !small && u() < 0.5;
  const beard: BeardStyle = bearded
    ? pick(['stubble', 'moustache', 'goatee', 'short', 'short', 'full'] as const)
    : 'none';

  const sort = who === 'toddler' ? 'toddler' : small ? 'child' : !manly && u() < 0.45 ? 'skirted' : 'grown';
  const outfit = pick(
    manly ? OUTFITS[sort].filter((o) => o.every((x) => x.item !== 'dress')) : OUTFITS[sort],
  );
  const extra = who === 'toddler' ? null : pick(EXTRAS[small ? 'child' : 'grown']);
  const clothes = [...outfit, ...(extra ? [extra] : [])].map((x) => {
    const patterned = x.p !== undefined && u() < 0.5;
    return {
      item: x.item,
      color: palette[x.c],
      ...(x.t !== undefined ? { trim: palette[x.t] } : {}),
      ...(patterned
        ? { pattern: pick(['stripes', 'checks', 'dots'] as const), pattern_color: palette[x.p!] }
        : {}),
    };
  });

  const tall = { adult: 1.72, man: 1.78, woman: 1.66, child: 1.26, toddler: 0.9, elder: 1.64 }[who];
  const heavy = about(0.9);
  return {
    kind: who,
    height: Math.round(tall * (1 + about(0.08)) * 100) / 100,
    build: {
      weight: heavy,
      belly: Math.max(
        0,
        Math.round((0.5 * heavy + (who === 'elder' ? 0.2 : 0) + (small ? 0.1 : 0)) * 100) / 100,
      ),
      shoulders: about(0.5),
      legs: about(0.4),
      ...(small
        ? {}
        : {
            muscle: Math.round(u() * 60) / 100,
            bust: manly ? 0 : Math.round((0.3 + 0.4 * u()) * 100) / 100,
          }),
    },
    skin: look.skin,
    hair: { style, color: hair, length: about(0.7), volume: about(0.5), beard, tie: palette[3] },
    face: {
      shape: pick(small ? (['round', 'heart', 'oval'] as const) : SHAPES),
      nose: pick(small ? (['button', 'snub', 'round'] as const) : NOSES),
      nose_size: about(0.6),
      jaw: about(0.6),
      chin: about(0.5),
      cheeks: about(0.7),
      ears: about(0.7),
      mouth: about(0.5),
      brow_size: Math.round(((manly ? 0.25 : -0.25) + about(0.5)) * 100) / 100,
    },
    eyes: {
      color: pick(look.eyes),
      size: about(0.5),
      spacing: about(0.4),
      tilt: about(0.5),
      lids: Math.round((about(0.4) - 0.3) * 100) / 100,
    },
    clothes,
    seed: Math.floor(u() * 1e6),
  };
}
