import type { CharacterSpec } from './spec';

/*
 * People to begin with: whole specs that can be used as they are, or changed field by field.
 */

export interface CharacterPreset {
  label: string;
  /** Who it is, in a sentence. */
  about: string;
  spec: CharacterSpec;
}

const preset = (label: string, about: string, spec: CharacterSpec): CharacterPreset => ({
  label,
  about,
  spec,
});

export const CHARACTER_PRESETS = {
  ben: preset('Ben', 'A young man of middle build in a T-shirt and jeans.', {
    kind: 'man',
    skin: '#f6a26c',
    hair: { color: '#5b3423' },
    eyes: { color: '#3f6b4f' },
    clothes: [
      { item: 'tshirt', color: '#e0634a', trim: '#b9452f' },
      { item: 'trousers', color: '#3b5680' },
      { item: 'sneakers', color: '#f0ece2', trim: '#ffffff' },
    ],
  }),
  amara: preset('Amara', 'A slender woman with dark skin, in mustard and teal.', {
    kind: 'woman',
    build: { weight: -0.2, legs: 0, bust: 0.4 },
    skin: '#8f4c28',
    hair: { color: '#1f1714' },
    eyes: { color: '#3a2417' },
    clothes: [
      { item: 'longsleeve', color: '#d9a036', trim: '#b9812a' },
      { item: 'trousers', color: '#24565a' },
      { item: 'boots', color: '#7a4a2f', trim: '#3a2a22' },
    ],
  }),
  tom: preset('Tom', 'A big, heavy man with a round belly.', {
    kind: 'man',
    height: 1.84,
    build: { weight: 0.75, belly: 0.75, muscle: 0.4, hands: 1.1, feet: 1.1 },
    skin: '#ee9563',
    hair: { color: '#8a4a24' },
    eyes: { color: '#4d6f8c' },
    clothes: [
      { item: 'longsleeve', color: '#7d8f5a', trim: '#68794a' },
      { item: 'trousers', color: '#5a4636' },
      { item: 'boots', color: '#5b3b27', trim: '#2e211a' },
    ],
  }),
  mila: preset('Mila', 'A girl of about eight in a tank top and shorts.', {
    kind: 'child',
    skin: '#ffb283',
    hair: { color: '#c98a3c' },
    eyes: { color: '#3d6f9a' },
    clothes: [
      { item: 'tank', color: '#f2c14e', trim: '#ffffff' },
      { item: 'shorts', color: '#3e7f8c' },
      { item: 'sneakers', color: '#d8574d', trim: '#ffffff' },
    ],
  }),
  jun: preset('Jun', 'A boy of about nine in a blue T-shirt and long trousers.', {
    kind: 'child',
    height: 1.28,
    build: { weight: 0.15 },
    skin: '#f5ac6d',
    hair: { color: '#231c1b' },
    eyes: { color: '#2c1d15' },
    clothes: [
      { item: 'tshirt', color: '#4f86b8', trim: '#f4efe4' },
      { item: 'trousers', color: '#6a5a48' },
      { item: 'sneakers', color: '#39424e', trim: '#f4efe4' },
    ],
  }),
  otto: preset('Otto', 'A toddler, barefoot.', {
    kind: 'toddler',
    skin: '#ffb589',
    hair: { color: '#d8a45a' },
    eyes: { color: '#4b7aa6' },
    clothes: [
      { item: 'longsleeve', color: '#8cc0a6', trim: '#f4efe4' },
      { item: 'shorts', color: '#d98757' },
    ],
  }),
  walter: preset('Walter', 'An old man with a small belly and white hair.', {
    kind: 'elder',
    skin: '#f2a378',
    hair: { color: '#e4e0d8' },
    eyes: { color: '#5b7f95' },
    clothes: [
      { item: 'longsleeve', color: '#7b3f4a', trim: '#64313b' },
      { item: 'trousers', color: '#75695a' },
      { item: 'boots', color: '#4a3528', trim: '#2b2019' },
    ],
  }),
  kara: preset('Kara', 'An athlete: broad shoulders, strong arms and legs.', {
    kind: 'woman',
    height: 1.78,
    build: { muscle: 0.8, shoulders: 0.4, bust: 0.35, weight: 0.05 },
    skin: '#bd6c36',
    hair: { color: '#2b1d18' },
    eyes: { color: '#6b4a24' },
    clothes: [
      { item: 'tank', color: '#2f4858', trim: '#f26b4e' },
      { item: 'shorts', color: '#f26b4e' },
      { item: 'sneakers', color: '#f4efe4', trim: '#f26b4e' },
    ],
  }),
  mira: preset('Mira', 'A girl of about eleven with short dark hair, in an oilskin coat too large for her.', {
    kind: 'child',
    height: 1.42,
    build: { weight: -0.1, legs: 0.1 },
    skin: '#f0a878',
    hair: { style: 'bob', color: '#2a1b18', length: -0.45, volume: 0.1 },
    face: { shape: 'round', nose: 'snub', brow_size: 0.2, cheeks: 0.45, lips: 0.1, mouth: -0.15, blush: 0.7 },
    eyes: { color: '#6b4422', size: 0.35, lids: -0.75 },
    clothes: [
      { item: 'sweater', color: '#e8dfcb' },
      { item: 'trousers', color: '#3c4a62' },
      { item: 'raincoat', color: '#f4b41a', trim: '#4a3a2c', fit: 0.55, length: 0.25 },
      { item: 'wellies', color: '#8c3b32', trim: '#5f2822' },
      { item: 'scarf', color: '#c9412f', trim: '#f3dfb8' },
    ],
  }),
  grandpa: preset('Grandpa', 'An old fisherman: white beard, wool cap, blue sweater.', {
    kind: 'elder',
    height: 1.72,
    build: { weight: 0.35, belly: 0.45, shoulders: 0.35, hands: 1.12 },
    skin: '#e8996c',
    hair: { style: 'wreath', color: '#f1ede4', beard: 'full' },
    face: { shape: 'square', nose: 'round', nose_size: 0.4, brow_size: 0.8, blush: 0.65 },
    eyes: { color: '#4f86a6', size: -0.2, lids: -0.2 },
    clothes: [
      { item: 'sweater', color: '#2f5580', trim: '#2f5580' },
      { item: 'trousers', color: '#4b443c' },
      { item: 'wellies', color: '#3b4038', trim: '#23271f' },
      { item: 'beanie', color: '#a63f32' },
    ],
  }),
} as const satisfies Record<string, CharacterPreset>;
export type CharacterPresetName = keyof typeof CHARACTER_PRESETS;
export const CHARACTER_PRESET_NAMES = Object.keys(CHARACTER_PRESETS) as [
  CharacterPresetName,
  ...CharacterPresetName[],
];
