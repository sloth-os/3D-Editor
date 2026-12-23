import { z } from 'zod';
import {
  HUMANOID_DEFAULT_HEIGHTS,
  type HumanoidKind,
  type HumanoidLayout,
} from '../desk/characters/mannequin';

import { FILM_CHARACTER_PROP } from '../desk/props';
import { OperatorError } from '../operators/context';

/*
 * What a film character is made from (docs/film-characters.md): a kind of the desk's people, which
 * brings its postures and its usual proportions, dials that change them, colours and clothes. The
 * spec is stored as one JSON string on the character's armature object (FILM_CHARACTER_PROP) and is
 * the character's source: the same spec builds the same bones and meshes, on every machine.
 */

/** The desk's kinds of people. */
const PEOPLE = Object.keys(HUMANOID_DEFAULT_HEIGHTS) as [HumanoidKind, ...HumanoidKind[]];

/** Clothes a character can wear, from the skin outwards. */
export const CLOTHES_ITEMS = [
  'tshirt',
  'longsleeve',
  'tank',
  'trousers',
  'shorts',
  'sneakers',
  'boots',
] as const;
export type ClothesItem = (typeof CLOTHES_ITEMS)[number];

/** Which part of the body an item covers: only one item of each is worn. */
export const CLOTHES_SLOT: Readonly<Record<ClothesItem, 'top' | 'bottom' | 'feet'>> = {
  tshirt: 'top',
  longsleeve: 'top',
  tank: 'top',
  trousers: 'bottom',
  shorts: 'bottom',
  sneakers: 'feet',
  boots: 'feet',
};

export const HAIR_STYLES = ['cap', 'none'] as const;
export type HairStyle = (typeof HAIR_STYLES)[number];

const colour = (what: string) =>
  z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/)
    .describe(`${what} as '#rrggbb'`);
/** Shortest torso (heights): on a shorter one sleeves and hands run into the trunk. */
const MIN_TORSO = 0.16;

const dial = (what: string) => z.number().min(-1).max(1).optional().describe(what);
const amount = (what: string) => z.number().min(0).max(1).optional().describe(what);

export const characterBuildSchema = z.object({
  heads: z
    .number()
    .min(2.4)
    .max(8)
    .optional()
    .describe(
      'Height in heads: smaller = a larger head. About 3 for a small child, 3.6 for a child, 4.9 for a grown-up of ' +
        'a stylised film (the defaults of the kinds), 7.5 for a realistic grown-up',
    ),
  weight: dial('−1 thin … 0 … 1 heavy'),
  muscle: amount('0 soft … 1 strong: broader chest, thicker arms and legs'),
  shoulders: dial('Width of the shoulders: −1 narrow … 1 broad'),
  waist: dial('Waist: −1 slim … 1 wide'),
  hips: dial('Hips: −1 narrow … 1 wide'),
  bust: amount('Bust: 0 flat … 1 full'),
  belly: amount('Belly: 0 flat … 1 round'),
  legs: dial('Length of the legs at the same height: −1 short … 1 long'),
  arms: dial('Length of the arms: −1 short … 1 long'),
  neck: dial('Neck: −1 short … 1 long'),
  hands: z.number().min(0.7).max(1.6).optional().describe('Size of the hands (1 = the kind’s own)'),
  feet: z.number().min(0.7).max(1.6).optional().describe('Size of the feet and shoes (1 = the kind’s own)'),
  fingers: z
    .number()
    .int()
    .min(3)
    .max(4)
    .optional()
    .describe('Fingers of a hand besides the thumb: 4 (default) or 3, the classic cartoon hand'),
});
export type CharacterBuild = z.infer<typeof characterBuildSchema>;

export const characterClothesSchema = z.object({
  item: z.enum(CLOTHES_ITEMS).describe(`What is worn: ${CLOTHES_ITEMS.join(', ')}`),
  color: colour('Its colour').optional(),
  trim: colour('Colour of its hems, collar or sole').optional(),
});
export type CharacterClothes = z.infer<typeof characterClothesSchema>;

/** The fields a character is described with, every one optional (docs/film-characters.md). */
export const characterSpecSchema = z.object({
  kind: z
    .enum(PEOPLE)
    .optional()
    .describe(
      'Kind of person: adult, man, woman, child, toddler, elder (stoops a little). It brings the proportions the ' +
        'build starts from, and the postures of the desk’s poses',
    ),
  height: z
    .number()
    .min(0.4)
    .max(3)
    .optional()
    .describe('Height in metres to the top of the head without hair (default: the kind’s, adult 1.7)'),
  build: characterBuildSchema.optional().describe('Proportions of the body'),
  skin: colour('Skin colour').optional(),
  hair: z
    .object({
      style: z
        .enum(HAIR_STYLES)
        .optional()
        .describe(`Hair: ${HAIR_STYLES.join(', ')}`),
      color: colour('Hair and brows').optional(),
    })
    .optional()
    .describe('Hair'),
  eyes: z
    .object({ color: colour('The iris').optional() })
    .optional()
    .describe('Eyes'),
  clothes: z
    .array(characterClothesSchema)
    .max(12)
    .optional()
    .describe(
      'What the character wears: a top, trousers or shorts, shoes (an empty list: nothing, barefoot)',
    ),
  detail: z
    .number()
    .int()
    .min(0)
    .max(2)
    .optional()
    .describe('Fineness of the meshes: 0 for crowds, 1 (default), 2 for close-ups'),
  seed: z.number().int().min(0).max(999_999_999).optional().describe('Seed of what is left to chance'),
});
export type CharacterSpec = z.infer<typeof characterSpecSchema>;

/** Everything a character is built from, nothing left open. */
export interface CharacterDesign {
  kind: HumanoidKind;
  height: number;
  build: Required<CharacterBuild>;
  /** The desk's bone layout for these proportions. */
  layout: HumanoidLayout & { arms: number; hands: number; drop: number };
  skin: string;
  hair: { style: HairStyle; color: string };
  eyes: { color: string };
  clothes: { item: ClothesItem; color: string; trim: string }[];
  detail: 0 | 1 | 2;
  seed: number;
}

/** Whether two kinds of people have legs of the same proportions: what one walks, the other can. */
export const sameLegs = (a: HumanoidKind, b: HumanoidKind): boolean => DESK_LEGS[a].hip === DESK_LEGS[b].hip;

interface KindProportions {
  heads: number;
  neck: number;
  shoulderX: number;
  hipX: number;
  /** Hand length over the height. */
  hand: number;
  build: Partial<CharacterBuild>;
}

/** Hip height, ankle and foot are the desk's own, so that a figure blocked with a mannequin keeps its steps. */
const DESK_LEGS: Record<HumanoidKind, { hip: number; ankle: number; foot: number }> = {
  adult: { hip: 0.53, ankle: 0.045, foot: 0.15 },
  man: { hip: 0.53, ankle: 0.045, foot: 0.15 },
  woman: { hip: 0.53, ankle: 0.045, foot: 0.15 },
  child: { hip: 0.47, ankle: 0.05, foot: 0.155 },
  toddler: { hip: 0.41, ankle: 0.055, foot: 0.16 },
  elder: { hip: 0.53, ankle: 0.045, foot: 0.15 },
};

const KINDS: Record<HumanoidKind, KindProportions> = {
  adult: { heads: 4.9, neck: 0.026, shoulderX: 0.096, hipX: 0.05, hand: 0.106, build: {} },
  man: { heads: 5, neck: 0.024, shoulderX: 0.108, hipX: 0.049, hand: 0.11, build: { muscle: 0.35 } },
  woman: { heads: 4.7, neck: 0.03, shoulderX: 0.086, hipX: 0.053, hand: 0.1, build: { bust: 0.5 } },
  child: { heads: 3.6, neck: 0.016, shoulderX: 0.088, hipX: 0.052, hand: 0.108, build: {} },
  toddler: { heads: 3, neck: 0.008, shoulderX: 0.092, hipX: 0.058, hand: 0.108, build: { belly: 0.25 } },
  elder: {
    heads: 4.6,
    neck: 0.018,
    shoulderX: 0.092,
    hipX: 0.05,
    hand: 0.108,
    build: { belly: 0.3, waist: 0.2 },
  },
};

const DEFAULT_COLOURS: Readonly<Record<ClothesItem, { color: string; trim: string }>> = {
  tshirt: { color: '#e8674f', trim: '#e8674f' },
  longsleeve: { color: '#e8674f', trim: '#e8674f' },
  tank: { color: '#e8674f', trim: '#e8674f' },
  trousers: { color: '#35507a', trim: '#35507a' },
  shorts: { color: '#35507a', trim: '#35507a' },
  sneakers: { color: '#f3efe6', trim: '#ffffff' },
  boots: { color: '#6b4630', trim: '#3a2a22' },
};

/** Clothes of a character that says nothing about them. */
const DEFAULT_CLOTHES: readonly CharacterClothes[] = [
  { item: 'tshirt' },
  { item: 'trousers' },
  { item: 'sneakers' },
];

/** The character a spec describes, with every open field filled in. */
export function resolveCharacter(spec: CharacterSpec): CharacterDesign {
  const kind = spec.kind ?? 'adult';
  const k = KINDS[kind];
  const legs = DESK_LEGS[kind];
  const height = spec.height ?? HUMANOID_DEFAULT_HEIGHTS[kind];
  const b = { ...k.build, ...definedOf(spec.build ?? {}) };
  const build: Required<CharacterBuild> = {
    heads: b.heads ?? k.heads,
    weight: b.weight ?? 0,
    muscle: b.muscle ?? 0,
    shoulders: b.shoulders ?? 0,
    waist: b.waist ?? 0,
    hips: b.hips ?? 0,
    bust: b.bust ?? 0,
    belly: b.belly ?? 0,
    legs: b.legs ?? 0,
    arms: b.arms ?? 0,
    neck: b.neck ?? 0,
    hands: b.hands ?? 1,
    feet: b.feet ?? 1,
    fingers: b.fingers ?? 4,
  };
  const neck = k.neck + 0.014 * build.neck * (build.neck < 0 ? 0.8 : 1);
  // a head larger than the kind's own shortens the legs and the torso alike
  const under = 1 - 1 / build.heads - neck;
  const share = legs.hip / (1 - 1 / k.heads - k.neck);
  const hip = Math.min(legs.hip, share * under) + 0.045 * build.legs;
  const torso = Math.max(MIN_TORSO, under - hip);
  const heavy = Math.max(0, build.weight);
  const layout = {
    heads: build.heads,
    hip: 1 - 1 / build.heads - neck - torso,
    ankle: legs.ankle,
    neck,
    shoulderX: k.shoulderX + 0.018 * build.shoulders + 0.01 * build.muscle + 0.018 * heavy,
    hipX: k.hipX + 0.006 * build.hips + 0.008 * heavy,
    foot: legs.foot,
    drop: 0.034,
    arms: 1 + 0.13 * build.arms,
    hands: (k.hand * build.hands) / (0.36 * torso),
  };
  const clothes = (spec.clothes ?? DEFAULT_CLOTHES).map((c) => {
    const own = DEFAULT_COLOURS[c.item];
    const color = (c.color ?? own.color).toLowerCase();
    const trim = c.trim ?? (c.color && own.trim === own.color ? c.color : own.trim);
    return { item: c.item, color, trim: trim.toLowerCase() };
  });
  return {
    kind,
    height,
    build,
    layout,
    skin: (spec.skin ?? '#e9b48c').toLowerCase(),
    hair: { style: spec.hair?.style ?? 'cap', color: (spec.hair?.color ?? '#5b3a29').toLowerCase() },
    eyes: { color: (spec.eyes?.color ?? '#4a3222').toLowerCase() },
    clothes,
    detail: (spec.detail ?? 1) as 0 | 1 | 2,
    seed: spec.seed ?? 0,
  };
}

function definedOf<T extends object>(o: T): Partial<T> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>;
}

/** `changes` over `base`: single fields replace, the build, hair and eyes field by field, clothes as a whole. */
export function mergeCharacterSpec(base: CharacterSpec, changes: CharacterSpec): CharacterSpec {
  const merged: CharacterSpec = { ...base, ...definedOf(changes) };
  for (const key of ['build', 'hair', 'eyes'] as const)
    if (base[key] && changes[key])
      Object.assign(merged, { [key]: { ...base[key], ...definedOf(changes[key]) } });
  return merged;
}

/** Problems of a spec the schema cannot see, as an INVALID_PARAMS error. */
export function checkCharacterSpec(spec: CharacterSpec): void {
  const worn = new Map<string, ClothesItem>();
  for (const { item } of spec.clothes ?? []) {
    const slot = CLOTHES_SLOT[item];
    const other = worn.get(slot);
    if (other)
      throw new OperatorError(
        `clothes hold both '${other}' and '${item}', which cover the same part of the body: keep one of them`,
        'INVALID_PARAMS',
      );
    worn.set(slot, item);
  }
}

/** The spec as it is stored: the keys in the schema's order, open fields left out. */
export function writeCharacterSpec(spec: CharacterSpec): string {
  return JSON.stringify(characterSpecSchema.parse(spec));
}

/** The spec stored on an object's custom properties, or null when it is no film character (or not readable). */
export function readCharacterSpec(
  props: Readonly<Record<string, unknown>> | undefined,
): CharacterSpec | null {
  const text = props?.[FILM_CHARACTER_PROP];
  if (typeof text !== 'string') return null;
  try {
    const r = characterSpecSchema.safeParse(JSON.parse(text));
    return r.success ? r.data : null;
  } catch {
    return null;
  }
}
