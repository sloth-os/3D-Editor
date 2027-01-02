import { z } from 'zod';
import { habitSchema } from './habit-spec';
import {
  HUMANOID_DEFAULT_HEIGHTS,
  type HumanoidKind,
  type HumanoidLayout,
} from '../desk/characters/mannequin';

import { FILM_CHARACTER_PROP } from '../desk/props';
import { COATS, SPECIES, SPECIES_FORMS, formOf, type CoatPattern, type Species } from './species';
import { OperatorError } from '../operators/context';
import { USUAL_OUTFIT } from './worn';

/*
 * What a film character is made from (docs/film-characters.md): a kind of the desk's people, which
 * brings its postures and its usual proportions, dials that change them, colours and clothes. The
 * spec is stored as one JSON string on the character's armature object (FILM_CHARACTER_PROP) and is
 * the character's source: the same spec builds the same bones and meshes, on every machine.
 */

/** The desk's kinds of people. */
const PEOPLE = Object.keys(HUMANOID_DEFAULT_HEIGHTS) as [HumanoidKind, ...HumanoidKind[]];

/** Parts of the body a piece of clothing covers: only one of each is worn. */
export type ClothesSlot =
  'bottom' | 'top' | 'outer' | 'feet' | 'hands' | 'apron' | 'neck' | 'back' | 'cape' | 'eyes' | 'head';

/** Everything that can be worn, by what it covers; in the order it is put on. */
const WARDROBE = {
  trousers: 'bottom',
  shorts: 'bottom',
  tshirt: 'top',
  longsleeve: 'top',
  tank: 'top',
  shirt: 'top',
  skirt: 'bottom',
  dungarees: 'bottom',
  sweater: 'top',
  hoodie: 'top',
  dress: 'top',
  jacket: 'outer',
  coat: 'outer',
  raincoat: 'outer',
  apron: 'apron',
  sneakers: 'feet',
  boots: 'feet',
  wellies: 'feet',
  gloves: 'hands',
  backpack: 'back',
  cape: 'cape',
  scarf: 'neck',
  glasses: 'eyes',
  headband: 'head',
  beanie: 'head',
  cap: 'head',
  hat: 'head',
  sou_wester: 'head',
  helmet: 'head',
  space_helmet: 'head',
} as const satisfies Record<string, ClothesSlot>;
export type ClothesItem = keyof typeof WARDROBE;
export const CLOTHES_ITEMS = Object.keys(WARDROBE) as [ClothesItem, ...ClothesItem[]];
export const CLOTHES_SLOT: Readonly<Record<ClothesItem, ClothesSlot>> = WARDROBE;

export const PATTERNS = ['plain', 'stripes', 'checks', 'dots'] as const;
export type PatternName = (typeof PATTERNS)[number];

export const HAIR_STYLES = [
  'side_part',
  'short',
  'tousled',
  'bob',
  'fringe',
  'long',
  'ponytail',
  'bun',
  'curls',
  'afro',
  'braids',
  'undercut',
  'spiky',
  'combed_back',
  'wreath',
  'none',
] as const;
export const BEARDS = ['none', 'stubble', 'moustache', 'goatee', 'short', 'full', 'long'] as const;
export type BeardStyle = (typeof BEARDS)[number];
export type HairStyle = (typeof HAIR_STYLES)[number];

/** Shapes of the face, seen from the front. */
export const FACE_SHAPES = ['oval', 'round', 'square', 'heart', 'long', 'jowly'] as const;
export type FaceShapeName = (typeof FACE_SHAPES)[number];
export const NOSES = ['button', 'snub', 'round', 'straight', 'long', 'broad', 'hooked'] as const;
export type NoseName = (typeof NOSES)[number];
export const BROWS = ['soft', 'straight', 'arched', 'bushy', 'round'] as const;
export type BrowName = (typeof BROWS)[number];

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
  trim: colour('Colour of its collar, buttons, brim, waistband or sole').optional(),
  pattern: z
    .enum(PATTERNS)
    .optional()
    .describe(`Pattern of tops, coats, skirts and trousers: ${PATTERNS.join(', ')}`),
  pattern_color: colour('Second colour of the pattern (default: the trim, else white)').optional(),
  pattern_size: z
    .number()
    .min(0.01)
    .max(0.2)
    .optional()
    .describe(
      'Width of a stripe, a check or the way from dot to dot in metres (default: 1/45 of the height)',
    ),
  fit: dial('How a garment sits: −1 tight … 1 far too large'),
  length: dial('Length of coats, tops, sleeves, skirts, trousers, capes and scarves: −1 shorter … 1 longer'),
});
export type CharacterClothes = z.infer<typeof characterClothesSchema>;

export const characterFaceSchema = z.object({
  shape: z
    .enum(FACE_SHAPES)
    .optional()
    .describe(`Shape of the face: ${FACE_SHAPES.join(', ')}`),
  jaw: dial('Jaw: −1 narrow … 1 broad'),
  chin: dial('Chin: −1 small … 1 strong'),
  cheeks: dial('Cheeks: −1 hollow … 1 full'),
  nose: z
    .enum(NOSES)
    .optional()
    .describe(`Nose: ${NOSES.join(', ')}`),
  nose_size: dial('Size of the nose: −1 … 1'),
  ears: dial('Size of the ears: −1 … 1'),
  mouth: dial('Width of the mouth: −1 … 1'),
  lips: amount('Lips: 0 thin … 1 full'),
  lip_color: colour('Lips (default: a redder shade of the skin)').optional(),
  brows: z
    .enum(BROWS)
    .optional()
    .describe(`Brows: ${BROWS.join(', ')}`),
  brow_size: dial('Thickness of the brows: −1 … 1'),
  blush: amount('Red of the cheeks, nose and ears: 0 … 1'),
});
export type CharacterFace = z.infer<typeof characterFaceSchema>;

export const characterEyesSchema = z.object({
  color: colour('The iris').optional(),
  size: dial('Size of the eyes: −1 … 1'),
  spacing: dial('Distance between the eyes: −1 close … 1 wide apart'),
  tilt: dial('Outer corners: −1 hang … 1 slant up'),
  lids: dial('Resting lids: −1 wide awake … 1 heavy'),
  lashes: amount('Lashes: 0 a thin line … 1 long'),
});
export type CharacterEyes = z.infer<typeof characterEyesSchema>;

/** How hair is made: single hairs on the locks, or the locks alone. */
export const HAIR_LOOKS = ['STRANDS', 'SCULPTED'] as const;
export type HairLook = (typeof HAIR_LOOKS)[number];

export const characterHairSchema = z.object({
  style: z
    .enum(HAIR_STYLES)
    .optional()
    .describe(`Hair: ${HAIR_STYLES.join(', ')}`),
  color: colour('Hair and brows').optional(),
  length: dial(
    'Length within the style: −1 shorter … 1 longer (bob, long, ponytail, braids, curls, afro, …)',
  ),
  volume: dial('−1 lying close … 1 full'),
  beard: z
    .enum(BEARDS)
    .optional()
    .describe(`Beard: ${BEARDS.join(', ')}`),
  beard_color: colour('Beard (default: the hair)').optional(),
  tie: colour('Bands that hold a ponytail, a bun or braids').optional(),
  look: z
    .enum(HAIR_LOOKS)
    .optional()
    .describe(
      'STRANDS: single hairs on every lock, beard, brow and coat of fur (new characters); SCULPTED: smooth locks, for drawn looks',
    ),
});

/** Most outfits of a character beside its usual clothes. */
export const MOST_OUTFITS = 12;

/** Another outfit of the same person: the clothes, and the hair where it is done otherwise for them. */
export const characterOutfitSchema = z.object({
  clothes: z
    .array(characterClothesSchema)
    .max(12)
    .describe(
      'What is worn with this outfit, one item for each part of the body; the usual clothes come off',
    ),
  hair: characterHairSchema
    .omit({ beard: true, beard_color: true, look: true })
    .optional()
    .describe('The hair for it where it is done otherwise: {style: "braids"} for the night'),
});
export type CharacterOutfit = z.infer<typeof characterOutfitSchema>;
/** The name of an outfit, as scenes call it. */
export const outfitNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(40)
  .regex(/^[^|]+$/, "a name without '|'");

/** The fields a character is described with, every one optional (docs/film-characters.md). */
export const characterSpecSchema = z.object({
  species: z
    .enum(SPECIES)
    .optional()
    .describe(
      'What the character is: person (default) or a creature with an acting face: ' +
        SPECIES.filter((s) => s !== 'person')
          .map((s) => SPECIES_FORMS[s as Exclude<Species, 'person'>].about)
          .join(', ') +
        '. All stand on two legs, act, talk and wear clothes like a person',
    ),
  coat: z
    .object({
      second: colour('Second colour: muzzle, belly, tip of the tail').optional(),
      dark: colour('Dark colour: stripes, patches, paws of a fox').optional(),
      inner: colour('Hollow of the ears').optional(),
      nose: colour('Nose').optional(),
      pattern: z
        .enum(COATS)
        .optional()
        .describe(`Pattern of the coat: ${COATS.join(', ')}`),
    })
    .optional()
    .describe('Coat of a creature; its main colour is skin'),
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
  skin: colour('Skin colour, or the main colour of a creature').optional(),
  hair: characterHairSchema.optional().describe('Hair'),
  face: characterFaceSchema.optional().describe('Shape and features of the face'),
  eyes: characterEyesSchema.optional().describe('Eyes'),
  clothes: z
    .array(characterClothesSchema)
    .max(12)
    .optional()
    .describe(
      'What the character wears, one item for each part of the body (an empty list: nothing, barefoot)',
    ),
  outfits: z
    .record(outfitNameSchema, characterOutfitSchema)
    .optional()
    .describe('Its other outfits by their names (character.outfit); scenes say where which is worn'),
  habit: habitSchema.optional(),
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

/** A piece of clothing, nothing left open. */
export interface WornItem {
  item: ClothesItem;
  color: string;
  trim: string;
  pattern: PatternName;
  pattern_color: string;
  /** Metres. */
  pattern_size: number;
  fit: number;
  length: number;
}

/** Everything a character is built from, nothing left open. */
export interface CharacterDesign {
  species: Species;
  coat: { second: string; dark: string; inner: string; nose: string; pattern: CoatPattern };
  kind: HumanoidKind;
  height: number;
  build: Required<CharacterBuild>;
  /** The desk's bone layout for these proportions. */
  layout: HumanoidLayout & { arms: number; hands: number; drop: number };
  skin: string;
  hair: {
    style: HairStyle;
    color: string;
    length: number;
    volume: number;
    beard: BeardStyle;
    beard_color: string;
    tie: string;
    look: HairLook;
  };
  face: Required<CharacterFace>;
  eyes: Required<CharacterEyes>;
  clothes: WornItem[];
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

/** Faces of the kinds, where the spec says nothing. */
const FACES: Record<HumanoidKind, { face: Partial<CharacterFace>; eyes: Partial<CharacterEyes> }> = {
  adult: { face: { lips: 0.4 }, eyes: { lashes: 0.35 } },
  man: {
    face: { shape: 'square', jaw: 0.1, lips: 0.3, brow_size: 0.4, nose: 'straight' },
    eyes: { size: -0.25, lashes: 0.1 },
  },
  woman: {
    face: { shape: 'heart', lips: 0.7, brows: 'arched', brow_size: -0.35 },
    eyes: { size: 0.15, tilt: 0.3, lashes: 0.8 },
  },
  child: {
    face: { shape: 'round', nose: 'button', cheeks: 0.35, lips: 0.3, blush: 0.75 },
    eyes: { size: 0.4, lashes: 0.4 },
  },
  toddler: {
    face: {
      shape: 'round',
      nose: 'button',
      nose_size: -0.2,
      cheeks: 0.7,
      chin: -0.4,
      mouth: -0.35,
      lips: 0.35,
      brow_size: -0.4,
      blush: 0.9,
    },
    eyes: { size: 0.55, spacing: 0.1, lashes: 0.35 },
  },
  elder: {
    face: {
      shape: 'jowly',
      nose: 'round',
      nose_size: 0.45,
      ears: 0.6,
      lips: 0.15,
      brows: 'bushy',
      blush: 0.65,
    },
    eyes: { size: -0.35, tilt: -0.5, lids: 0.35, lashes: 0 },
  },
};

/** The cut of a kind that says nothing about it. */
const HAIR_OF: Record<HumanoidKind, HairStyle> = {
  adult: 'side_part',
  man: 'side_part',
  woman: 'bob',
  child: 'tousled',
  toddler: 'short',
  elder: 'combed_back',
};

const DEFAULT_COLOURS: Readonly<Record<ClothesItem, { color: string; trim: string }>> = {
  tshirt: { color: '#e8674f', trim: '#e8674f' },
  longsleeve: { color: '#e8674f', trim: '#e8674f' },
  tank: { color: '#e8674f', trim: '#e8674f' },
  trousers: { color: '#35507a', trim: '#35507a' },
  shorts: { color: '#35507a', trim: '#35507a' },
  sneakers: { color: '#f3efe6', trim: '#ffffff' },
  boots: { color: '#6b4630', trim: '#3a2a22' },
  wellies: { color: '#39594a', trim: '#27392f' },
  shirt: { color: '#e9e4d8', trim: '#c9c0ae' },
  sweater: { color: '#3b6690', trim: '#3b6690' },
  hoodie: { color: '#7a8f6a', trim: '#f0eadc' },
  dress: { color: '#b8505a', trim: '#f0eadc' },
  skirt: { color: '#4a5f82', trim: '#4a5f82' },
  dungarees: { color: '#41618c', trim: '#d8b04a' },
  jacket: { color: '#6a7d8c', trim: '#4d5c68' },
  coat: { color: '#5c4a42', trim: '#2c2320' },
  raincoat: { color: '#f2b51d', trim: '#3a3f4a' },
  apron: { color: '#efe9dc', trim: '#cfc5b0' },
  gloves: { color: '#a5473a', trim: '#a5473a' },
  backpack: { color: '#b0633a', trim: '#7a4025' },
  cape: { color: '#a5323a', trim: '#7a2029' },
  scarf: { color: '#c8452f', trim: '#f0dfc0' },
  glasses: { color: '#2b2320', trim: '#2b2320' },
  headband: { color: '#d8574d', trim: '#d8574d' },
  beanie: { color: '#2f4a68', trim: '#2f4a68' },
  cap: { color: '#3b6690', trim: '#2f4f70' },
  hat: { color: '#8a6a48', trim: '#4a3527' },
  sou_wester: { color: '#f2b51d', trim: '#c98f12' },
  helmet: { color: '#a9b0b8', trim: '#c23b3b' },
  space_helmet: { color: '#f1f2f4', trim: '#e07b2c' },
};

/** Clothes of a character that says nothing about them. */
const DEFAULT_CLOTHES: readonly CharacterClothes[] = [
  { item: 'tshirt' },
  { item: 'trousers' },
  { item: 'sneakers' },
];

/** The character a spec describes, with every open field filled in. */
export function resolveCharacter(spec: CharacterSpec): CharacterDesign {
  const species = spec.species ?? 'person';
  const form = formOf(species);
  const kind = spec.kind ?? 'adult';
  const k = KINDS[kind];
  const legs = DESK_LEGS[kind];
  const height = spec.height ?? form?.height ?? HUMANOID_DEFAULT_HEIGHTS[kind];
  const b: CharacterBuild = { ...(form ? form.build : k.build), ...definedOf(spec.build ?? {}) };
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
  // an upright animal stands on short legs
  const hip = Math.min(legs.hip, share * under) * (form ? 0.86 : 1) + 0.045 * build.legs;
  const torso = Math.max(MIN_TORSO, under - hip);
  const heavy = Math.max(0, build.weight);
  const layout = {
    heads: build.heads,
    hip: 1 - 1 / build.heads - neck - torso,
    ankle: legs.ankle,
    neck,
    shoulderX: k.shoulderX + 0.018 * build.shoulders + 0.01 * build.muscle + 0.018 * heavy,
    hipX: k.hipX + 0.006 * build.hips + 0.008 * heavy + (form ? 0.006 : 0),
    foot: legs.foot,
    drop: 0.034,
    arms: 1 + 0.13 * build.arms,
    hands: (k.hand * build.hands) / (0.36 * torso),
  };
  const clothes = (spec.clothes ?? form?.clothes ?? DEFAULT_CLOTHES)
    .map((c): CharacterClothes => c)
    .map((c) => {
      const own = DEFAULT_COLOURS[c.item];
      const color = (c.color ?? own.color).toLowerCase();
      const trim = c.trim ?? (c.color && own.trim === own.color ? c.color : own.trim);
      const second = c.pattern_color ?? (trim.toLowerCase() === color ? '#f4efe4' : trim);
      return {
        item: c.item,
        color,
        trim: trim.toLowerCase(),
        pattern: c.pattern ?? 'plain',
        pattern_color: second.toLowerCase(),
        // every dot is cut out of the cloth: closer together they would be more mesh than the whole figure
        pattern_size: Math.max(c.pattern_size ?? height / 45, height / (c.pattern === 'dots' ? 75 : 110)),
        fit: c.fit ?? 0,
        length: c.length ?? 0,
      };
    });
  const order = (i: ClothesItem) => CLOTHES_ITEMS.indexOf(i);
  clothes.sort((a, b) => order(a.item) - order(b.item));
  const own = FACES[kind];
  const skin = (spec.skin ?? form?.coat.main ?? '#f4a670').toLowerCase();
  const coat = {
    second: '#ffffff',
    dark: '#000000',
    inner: skin,
    nose: '#000000',
    pattern: 'plain' as CoatPattern,
    ...form?.coat,
    ...definedOf(spec.coat ?? {}),
  };
  const face: Required<CharacterFace> = {
    shape: 'oval',
    jaw: 0,
    chin: 0,
    cheeks: 0,
    nose: 'snub',
    nose_size: 0,
    ears: 0,
    mouth: 0,
    lips: 0.4,
    lip_color: form ? coat.dark : lipColour(skin),
    brows: 'soft',
    brow_size: 0,
    blush: 0.5,
    ...(form ? form.face : own.face),
    ...definedOf(spec.face ?? {}),
  };
  const eyes: Required<CharacterEyes> = {
    color: '#5a3a22',
    size: 0,
    spacing: 0,
    tilt: 0,
    lids: 0,
    lashes: 0.35,
    ...(form ? form.eyes : own.eyes),
    ...definedOf(spec.eyes ?? {}),
  };
  return {
    species,
    coat: {
      second: coat.second.toLowerCase(),
      dark: coat.dark.toLowerCase(),
      inner: coat.inner.toLowerCase(),
      nose: coat.nose.toLowerCase(),
      pattern: coat.pattern,
    },
    kind,
    height,
    build,
    layout,
    skin,
    hair: {
      style: spec.hair?.style ?? (form ? 'none' : HAIR_OF[kind]),
      color: (spec.hair?.color ?? form?.coat.dark ?? '#5b3a29').toLowerCase(),
      length: spec.hair?.length ?? 0,
      volume: spec.hair?.volume ?? 0,
      beard: form ? 'none' : (spec.hair?.beard ?? 'none'),
      beard_color: (spec.hair?.beard_color ?? spec.hair?.color ?? '#5b3a29').toLowerCase(),
      tie: (spec.hair?.tie ?? '#c8453b').toLowerCase(),
      // (who was made before there were strands stays as he is)
      look: spec.hair?.look ?? 'SCULPTED',
    },
    face: { ...face, lip_color: face.lip_color.toLowerCase() },
    eyes: { ...eyes, color: eyes.color.toLowerCase() },
    clothes,
    detail: (spec.detail ?? 1) as 0 | 1 | 2,
    seed: spec.seed ?? 0,
  };
}

/** The lips of a skin that says nothing about them: redder and a little darker. */
function lipColour(skin: string): string {
  const c = [1, 3, 5].map((i) => parseInt(skin.slice(i, i + 2), 16));
  const red = [0.93 * c[0], 0.6 * c[1], 0.62 * c[2]];
  return `#${red.map((x) => Math.round(x).toString(16).padStart(2, '0')).join('')}`;
}

function definedOf<T extends object>(o: T): Partial<T> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>;
}

/** `changes` over `base`: single fields replace, the build, hair, face and eyes field by field, clothes as a whole. */
export function mergeCharacterSpec(base: CharacterSpec, changes: CharacterSpec): CharacterSpec {
  const merged: CharacterSpec = { ...base, ...definedOf(changes) };
  for (const key of ['build', 'coat', 'hair', 'face', 'eyes', 'habit'] as const)
    if (base[key] && changes[key])
      Object.assign(merged, { [key]: { ...base[key], ...definedOf(changes[key]) } });
  return merged;
}

/** How a character is in one of its outfits: the same person in other clothes, and with other hair if it has any. */
export function specInOutfit(spec: CharacterSpec, name: string): CharacterSpec {
  const { outfits, ...person } = spec;
  const o = outfits?.[name];
  if (!o) return person;
  return mergeCharacterSpec({ ...person, clothes: o.clothes }, { hair: o.hair });
}

const codeOf = (c: string): string => c.codePointAt(0)!.toString(36);

/**
 * A name of an outfit as bones bear it: letters and digits, the same for 'Night clothes' and 'night clothes'. Letters
 * of other scripts stand by their code points.
 */
export function outfitKey(name: string): string {
  const lower = name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
  if (!/[a-z0-9]/.test(lower)) return [...name].map(codeOf).join('');
  return lower
    .replace(/(?![a-z0-9])[\p{L}\p{N}]/gu, codeOf)
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_|_$/g, '');
}

/** Problems of a spec the schema cannot see, as an INVALID_PARAMS error. */
export function checkCharacterSpec(spec: CharacterSpec): void {
  const outfits = Object.entries(spec.outfits ?? {});
  for (const [name, clothes] of [
    [null, spec.clothes ?? []] as const,
    ...outfits.map(([n, o]) => [n, o.clothes] as const),
  ]) {
    const worn = new Map<string, ClothesItem>();
    for (const { item } of clothes) {
      const slot = CLOTHES_SLOT[item];
      const other = worn.get(slot);
      if (other)
        throw new OperatorError(
          `${name === null ? 'clothes hold' : `the outfit '${name}' holds`} both '${other}' and '${item}', which ` +
            'cover the same part of the body: keep one of them',
          'INVALID_PARAMS',
        );
      worn.set(slot, item);
    }
  }
  if (outfits.length > MOST_OUTFITS)
    throw new OperatorError(
      `a character has at most ${MOST_OUTFITS} outfits beside its usual clothes`,
      'INVALID_PARAMS',
    );
  const keys = new Map<string, string>([[USUAL_OUTFIT, `the usual clothes ('${USUAL_OUTFIT}')`]]);
  for (const [name] of outfits) {
    const key = outfitKey(name);
    const other = keys.get(key);
    if (other)
      throw new OperatorError(
        `'${name}' is the same name as that of ${other}: give the outfit another one`,
        'INVALID_PARAMS',
      );
    keys.set(key, `the outfit '${name}'`);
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
    const made = JSON.parse(text) as unknown;
    // (a figure from another program has measures of its own there: model-record.ts)
    if (made && typeof made === 'object' && 'model' in made) return null;
    const r = characterSpecSchema.safeParse(made);
    return r.success ? r.data : null;
  } catch {
    return null;
  }
}
