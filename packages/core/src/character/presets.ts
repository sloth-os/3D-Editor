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
    skin: '#eab78f',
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
    skin: '#8a5638',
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
    skin: '#e3a883',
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
    skin: '#f0c3a0',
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
    skin: '#e9bd93',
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
    skin: '#f1c6a6',
    hair: { color: '#d8a45a' },
    eyes: { color: '#4b7aa6' },
    clothes: [
      { item: 'longsleeve', color: '#8cc0a6', trim: '#f4efe4' },
      { item: 'shorts', color: '#d98757' },
    ],
  }),
  walter: preset('Walter', 'An old man with a small belly and white hair.', {
    kind: 'elder',
    skin: '#e6b594',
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
    skin: '#b97a50',
    hair: { color: '#2b1d18' },
    eyes: { color: '#6b4a24' },
    clothes: [
      { item: 'tank', color: '#2f4858', trim: '#f26b4e' },
      { item: 'shorts', color: '#f26b4e' },
      { item: 'sneakers', color: '#f4efe4', trim: '#f26b4e' },
    ],
  }),
} as const satisfies Record<string, CharacterPreset>;
export type CharacterPresetName = keyof typeof CHARACTER_PRESETS;
export const CHARACTER_PRESET_NAMES = Object.keys(CHARACTER_PRESETS) as [
  CharacterPresetName,
  ...CharacterPresetName[],
];
