import type { CharacterBuild, CharacterEyes, CharacterFace, ClothesItem } from './spec';

/*
 * The creatures a film character can be. Each is data: how the head departs from a person's, its ears
 * and its tail, the colours of its coat, its proportions. The face keeps the bones, the shape keys and
 * the controls of a person's, so every expression, look and spoken line works with all of them.
 * Lengths are in head heights, heights over the chin.
 */

export const SPECIES = [
  'person',
  'cat',
  'dog',
  'fox',
  'bear',
  'rabbit',
  'mouse',
  'horse',
  'bird',
  'robot',
  'monster',
  'ghost',
] as const;
export type Species = (typeof SPECIES)[number];

/** Animals that can also go on all fours. */
export const FOUR_LEGGED = ['cat', 'dog', 'fox', 'bear', 'rabbit', 'horse'] as const;
export type FourLegged = (typeof FOUR_LEGGED)[number];

/** Patterns of a coat. */
export const COATS = ['plain', 'pale', 'tabby', 'patches', 'mask', 'spots'] as const;
export type CoatPattern = (typeof COATS)[number];

export interface EarForm {
  kind: 'pointed' | 'round' | 'long' | 'hanging' | 'horn';
  /** Where it grows out of the head. */
  x: number;
  y: number;
  z: number;
  length: number;
  width: number;
  /** How far it leans out to the side, degrees from upright. */
  lean: number;
  /** How far its hollow turns to the side, degrees. */
  turn: number;
}

export interface TailForm {
  /** In heights of the character. */
  length: number;
  /** Thickness at the root, in the middle, near the end. */
  r: [number, number, number];
  /** How far it rises from hanging down, degrees at the root and at the end. */
  up: [number, number];
}

export interface HeadForm {
  /** Half the width of the skull and of the cheeks. */
  skull: number;
  cheeks: number;
  muzzle: {
    /** Height of its middle, how far its front lies before the axis of the head. */
    z: number;
    out: number;
    /** Half its width and height. */
    w: number;
    tall: number;
    /** 0 a snout that begins under the eyes … 1 a straight bridge from the brow. */
    bridge: number;
  };
  /** The two pads of a muzzle, parted under the nose. */
  pads: number;
  nose: { w: number; tall: number; z: number } | null;
  eye: { r: number; x: number; z: number; y?: number };
  mouth: { z: number; half: number; curve: number };
  brow: number;
  whiskers: number;
  /** Front teeth of a rodent, tusks of a monster. */
  teeth: 'plain' | 'front' | 'fangs' | 'none';
}

export interface SpeciesForm {
  about: string;
  height: number;
  coat: { main: string; second: string; inner: string; nose: string; dark: string; pattern: CoatPattern };
  build: CharacterBuild;
  face: CharacterFace;
  eyes: CharacterEyes;
  clothes: readonly { item: ClothesItem }[];
  head: HeadForm;
  ear: EarForm | null;
  tail: TailForm | null;
}

const BODY: CharacterBuild = { heads: 3.3, fingers: 3, belly: 0.3, hands: 1.15, neck: -0.6 };

export const SPECIES_FORMS: Readonly<Record<Exclude<Species, 'person'>, SpeciesForm>> = {
  cat: {
    about: 'a cat',
    height: 1.15,
    coat: {
      main: '#e39a4e',
      second: '#fdf1de',
      inner: '#f2b3a2',
      nose: '#d9776f',
      dark: '#b0602a',
      pattern: 'tabby',
    },
    build: { ...BODY, weight: -0.15 },
    face: { lips: 0.12, brow_size: -0.45, blush: 0.1 },
    eyes: { color: '#7fae3c', size: 0, tilt: 0.75, lashes: 0.25 },
    clothes: [],
    head: {
      skull: 0.45,
      cheeks: 0.13,
      muzzle: { z: 0.215, out: 0.455, w: 0.15, tall: 0.1, bridge: 0.15 },
      pads: 0.55,
      nose: { w: 0.05, tall: 0.034, z: 0.292 },
      eye: { r: 0.148, x: 0.195, z: 0.47 },
      mouth: { z: 0.185, half: 0.115, curve: 0.026 },
      brow: 0.2,
      whiskers: 0.3,
      teeth: 'plain',
    },
    ear: { kind: 'pointed', x: 0.255, y: -0.02, z: 0.86, length: 0.4, width: 0.175, lean: 20, turn: 22 },
    tail: { length: 0.62, r: [0.024, 0.025, 0.021], up: [35, 150] },
  },
  dog: {
    about: 'a dog',
    height: 1.25,
    coat: {
      main: '#c98d52',
      second: '#fbeedb',
      inner: '#a56a3e',
      nose: '#2b2221',
      dark: '#6f4327',
      pattern: 'patches',
    },
    build: { ...BODY },
    face: { lips: 0.1, brow_size: -0.1, blush: 0.05 },
    eyes: { color: '#6a4322', size: 0, tilt: -0.25, lashes: 0.15 },
    clothes: [],
    head: {
      skull: 0.405,
      cheeks: 0.09,
      muzzle: { z: 0.235, out: 0.585, w: 0.165, tall: 0.125, bridge: 0.55 },
      pads: 0.4,
      nose: { w: 0.078, tall: 0.056, z: 0.332 },
      eye: { r: 0.128, x: 0.172, z: 0.5 },
      mouth: { z: 0.185, half: 0.14, curve: 0.026 },
      brow: 0.195,
      whiskers: 0,
      teeth: 'plain',
    },
    ear: { kind: 'hanging', x: 0.33, y: 0.0, z: 0.86, length: 0.62, width: 0.16, lean: 62, turn: 75 },
    tail: { length: 0.3, r: [0.024, 0.024, 0.016], up: [70, 165] },
  },
  fox: {
    about: 'a fox',
    height: 1.15,
    coat: {
      main: '#e2712d',
      second: '#fff4e4',
      inner: '#5a3227',
      nose: '#231c1c',
      dark: '#4a2a22',
      pattern: 'mask',
    },
    build: { ...BODY, weight: -0.35, belly: 0.1 },
    face: { lips: 0.1, brow_size: -0.35, blush: 0.05 },
    eyes: { color: '#b57a1f', size: -0.1, tilt: 0.9, lashes: 0.35 },
    clothes: [],
    head: {
      skull: 0.425,
      cheeks: 0.14,
      muzzle: { z: 0.21, out: 0.62, w: 0.115, tall: 0.09, bridge: 0.45 },
      pads: 0,
      nose: { w: 0.05, tall: 0.042, z: 0.275 },
      eye: { r: 0.13, x: 0.182, z: 0.47 },
      mouth: { z: 0.165, half: 0.115, curve: 0.034 },
      brow: 0.185,
      whiskers: 0,
      teeth: 'plain',
    },
    ear: { kind: 'pointed', x: 0.26, y: 0.0, z: 0.86, length: 0.52, width: 0.18, lean: 17, turn: 26 },
    tail: { length: 0.62, r: [0.03, 0.082, 0.06], up: [38, 95] },
  },
  bear: {
    about: 'a bear',
    height: 1.7,
    coat: {
      main: '#9a6440',
      second: '#e2bf93',
      inner: '#c98f6a',
      nose: '#2a2020',
      dark: '#6b4128',
      pattern: 'pale',
    },
    build: { ...BODY, heads: 3.7, weight: 0.6, belly: 0.7, shoulders: 0.4, hands: 1.25 },
    face: { lips: 0.12, brow_size: 0.1, blush: 0.05 },
    eyes: { color: '#4a2f1c', size: 0, tilt: -0.1, lashes: 0.1 },
    clothes: [],
    head: {
      skull: 0.445,
      cheeks: 0.12,
      muzzle: { z: 0.22, out: 0.52, w: 0.175, tall: 0.135, bridge: 0.3 },
      pads: 0.2,
      nose: { w: 0.076, tall: 0.05, z: 0.325 },
      eye: { r: 0.112, x: 0.168, z: 0.505 },
      mouth: { z: 0.17, half: 0.13, curve: 0.022 },
      brow: 0.175,
      whiskers: 0,
      teeth: 'plain',
    },
    ear: { kind: 'round', x: 0.3, y: 0.02, z: 0.87, length: 0.26, width: 0.145, lean: 34, turn: 18 },
    tail: { length: 0.07, r: [0.03, 0.036, 0.026], up: [40, 70] },
  },
  rabbit: {
    about: 'a rabbit',
    height: 1.05,
    coat: {
      main: '#cdb9a6',
      second: '#fff8ee',
      inner: '#efb6ae',
      nose: '#d98882',
      dark: '#94796a',
      pattern: 'pale',
    },
    build: { ...BODY, weight: -0.1, feet: 1.35 },
    face: { lips: 0.12, brow_size: -0.4, blush: 0.25 },
    eyes: { color: '#7a4a2c', size: 0.1, tilt: 0.1, lashes: 0.45 },
    clothes: [],
    head: {
      skull: 0.4,
      cheeks: 0.12,
      muzzle: { z: 0.215, out: 0.465, w: 0.14, tall: 0.105, bridge: 0.3 },
      pads: 0.7,
      nose: { w: 0.04, tall: 0.028, z: 0.295 },
      eye: { r: 0.142, x: 0.19, z: 0.49 },
      mouth: { z: 0.18, half: 0.1, curve: 0.022 },
      brow: 0.2,
      whiskers: 0.22,
      teeth: 'front',
    },
    ear: { kind: 'long', x: 0.15, y: 0.06, z: 0.93, length: 0.92, width: 0.13, lean: 11, turn: 14 },
    tail: { length: 0.06, r: [0.034, 0.046, 0.034], up: [60, 80] },
  },
  mouse: {
    about: 'a mouse',
    height: 0.85,
    coat: {
      main: '#a3a0a8',
      second: '#f3ebe8',
      inner: '#eeaaa4',
      nose: '#d4736f',
      dark: '#74707c',
      pattern: 'pale',
    },
    build: { ...BODY, heads: 3, weight: -0.2, feet: 1.15 },
    face: { lips: 0.12, brow_size: -0.4, blush: 0.25 },
    eyes: { color: '#3a2a26', size: 0.05, tilt: 0.1, lashes: 0.4 },
    clothes: [],
    head: {
      skull: 0.41,
      cheeks: 0.08,
      muzzle: { z: 0.225, out: 0.575, w: 0.105, tall: 0.085, bridge: 0.4 },
      pads: 0.2,
      nose: { w: 0.044, tall: 0.04, z: 0.27 },
      eye: { r: 0.138, x: 0.178, z: 0.485 },
      mouth: { z: 0.165, half: 0.1, curve: 0.026 },
      brow: 0.2,
      whiskers: 0.28,
      teeth: 'front',
    },
    ear: { kind: 'round', x: 0.31, y: 0.05, z: 0.83, length: 0.5, width: 0.265, lean: 40, turn: 12 },
    tail: { length: 0.75, r: [0.013, 0.009, 0.005], up: [25, 120] },
  },
  horse: {
    about: 'a horse',
    height: 1.8,
    coat: {
      main: '#a8693c',
      second: '#f4e3cc',
      inner: '#d39a78',
      nose: '#5a4038',
      dark: '#4a2c1e',
      pattern: 'plain',
    },
    build: { ...BODY, heads: 4.2, neck: 0.8, muscle: 0.4, belly: 0 },
    face: { lips: 0.25, brow_size: -0.3, blush: 0 },
    eyes: { color: '#4a2d1b', size: 0, tilt: -0.1, lashes: 0.8 },
    clothes: [],
    head: {
      skull: 0.35,
      cheeks: 0.05,
      muzzle: { z: 0.2, out: 0.72, w: 0.15, tall: 0.15, bridge: 1 },
      pads: 0.15,
      nose: null,
      eye: { r: 0.112, x: 0.185, z: 0.585 },
      mouth: { z: 0.11, half: 0.12, curve: 0.02 },
      brow: 0.165,
      whiskers: 0,
      teeth: 'plain',
    },
    ear: { kind: 'pointed', x: 0.17, y: 0.05, z: 0.93, length: 0.34, width: 0.095, lean: 12, turn: 20 },
    tail: { length: 0.42, r: [0.022, 0.045, 0.02], up: [28, 8] },
  },
  bird: {
    about: 'a bird, a little owl in build',
    height: 0.9,
    coat: {
      main: '#4f8fc0',
      second: '#fbf0d8',
      inner: '#f2c14e',
      nose: '#f0a02e',
      dark: '#2d5f8c',
      pattern: 'mask',
    },
    build: { ...BODY, heads: 2.5, weight: 0.4, belly: 0.6, legs: -0.4 },
    face: { lips: 0.02, brow_size: 0.2, blush: 0.1 },
    eyes: { color: '#7a4b1c', size: 0.1, tilt: 0.1, lashes: 0.2 },
    clothes: [],
    head: {
      skull: 0.45,
      cheeks: 0.08,
      muzzle: { z: 0.27, out: 0.63, w: 0.115, tall: 0.07, bridge: 0 },
      pads: 0,
      nose: null,
      eye: { r: 0.15, x: 0.185, z: 0.52 },
      mouth: { z: 0.262, half: 0.1, curve: 0.012 },
      brow: 0.205,
      whiskers: 0,
      teeth: 'none',
    },
    ear: null,
    tail: { length: 0.16, r: [0.03, 0.045, 0.03], up: [50, 50] },
  },
  robot: {
    about: 'a robot of rounded sheet metal with a face on a screen',
    height: 1.2,
    coat: {
      main: '#e9ecee',
      second: '#f0a63a',
      inner: '#1d2b36',
      nose: '#f0a63a',
      dark: '#5b6a76',
      pattern: 'plain',
    },
    build: { ...BODY, heads: 3.1, belly: 0 },
    face: { lips: 0.3, brow_size: 0.2, blush: 0 },
    eyes: { color: '#39c6e8', size: 0.2, lashes: 0 },
    clothes: [],
    head: {
      skull: 0.42,
      cheeks: 0,
      muzzle: { z: 0.2, out: 0.4, w: 0.2, tall: 0.1, bridge: 0 },
      pads: 0,
      nose: null,
      eye: { r: 0.13, x: 0.185, z: 0.53 },
      mouth: { z: 0.23, half: 0.13, curve: 0.02 },
      brow: 0.21,
      whiskers: 0,
      teeth: 'none',
    },
    ear: null,
    tail: null,
  },
  monster: {
    about: 'a small round monster with horns and a large mouth',
    height: 0.95,
    coat: {
      main: '#6fb7a4',
      second: '#d6efc8',
      inner: '#f3dfb0',
      nose: '#3f7a74',
      dark: '#3f8585',
      pattern: 'spots',
    },
    build: { ...BODY, heads: 1.9, weight: 0.8, belly: 1, legs: -0.5, hands: 1.35, feet: 1.4 },
    face: { lips: 0.3, brow_size: 0.5, blush: 0.2 },
    eyes: { color: '#e0a21c', size: 0, tilt: 0, lashes: 0 },
    clothes: [],
    head: {
      skull: 0.47,
      cheeks: 0.16,
      muzzle: { z: 0.2, out: 0.46, w: 0.26, tall: 0.12, bridge: 0 },
      pads: 0,
      nose: { w: 0.045, tall: 0.03, z: 0.375 },
      eye: { r: 0.158, x: 0.18, z: 0.56 },
      mouth: { z: 0.215, half: 0.215, curve: 0.04 },
      brow: 0.21,
      whiskers: 0,
      teeth: 'fangs',
    },
    ear: { kind: 'horn', x: 0.25, y: 0.02, z: 0.9, length: 0.32, width: 0.085, lean: 24, turn: 0 },
    tail: { length: 0.3, r: [0.055, 0.04, 0.012], up: [40, 110] },
  },
  ghost: {
    about: 'a ghost: a floating shroud with a face and hands',
    height: 1.2,
    coat: {
      main: '#e8f2f4',
      second: '#ffffff',
      inner: '#b9d8e2',
      nose: '#9fc4d2',
      dark: '#7fb0c4',
      pattern: 'plain',
    },
    build: { ...BODY, heads: 2.7, belly: 0 },
    face: { lips: 0.25, brow_size: 0, blush: 0.4 },
    eyes: { color: '#3d6f8f', size: 0.3, lashes: 0.2 },
    clothes: [],
    head: {
      skull: 0.43,
      cheeks: 0.08,
      muzzle: { z: 0.21, out: 0.4, w: 0.18, tall: 0.1, bridge: 0 },
      pads: 0,
      nose: null,
      eye: { r: 0.15, x: 0.18, z: 0.5 },
      mouth: { z: 0.2, half: 0.12, curve: 0.02 },
      brow: 0.21,
      whiskers: 0,
      teeth: 'none',
    },
    ear: null,
    tail: null,
  },
};

/** The form of a species, or null for a person. */
export const formOf = (s: Species): SpeciesForm | null => (s === 'person' ? null : SPECIES_FORMS[s]);
