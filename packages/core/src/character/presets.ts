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
    hair: { style: 'long', color: '#1f1714' },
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
    hair: { style: 'curls', color: '#8a4a24', beard: 'short' },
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
    hair: { style: 'ponytail', color: '#c98a3c', tie: '#d8574d' },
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
    hair: { style: 'spiky', color: '#231c1b' },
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
    hair: { color: '#e4e0d8', beard: 'moustache' },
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
    hair: { style: 'undercut', color: '#2b1d18' },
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
  baker: preset('Rosa', 'A baker, round and quick, flour on her apron.', {
    kind: 'woman',
    height: 1.6,
    build: { weight: 0.7, belly: 0.4, hips: 0.3, bust: 0.65 },
    skin: '#f3a87a',
    hair: { style: 'bun', color: '#7a3b1e' },
    face: { shape: 'round', nose: 'button', cheeks: 0.8, blush: 0.85, lips: 0.55 },
    eyes: { color: '#4d7a4a', lids: -0.35 },
    clothes: [
      { item: 'shirt', color: '#7fa8c4', trim: '#f4efe4', pattern: 'stripes', pattern_color: '#eef1f0' },
      { item: 'skirt', color: '#48566e' },
      { item: 'apron', color: '#f7f2e6', trim: '#e4d9c2' },
      { item: 'sneakers', color: '#c9584a', trim: '#ffffff' },
    ],
  }),
  sailor: preset('Hein', 'A young sailor with a short beard, in stripes.', {
    kind: 'man',
    height: 1.82,
    build: { muscle: 0.6, shoulders: 0.35 },
    skin: '#d98a55',
    hair: { style: 'short', color: '#3a2a22', beard: 'short' },
    face: { shape: 'square', nose: 'straight', brows: 'bushy' },
    eyes: { color: '#3f7d8c' },
    clothes: [
      { item: 'longsleeve', color: '#f3efe4', trim: '#27406b', pattern: 'stripes', pattern_color: '#27406b' },
      { item: 'trousers', color: '#2c3a52' },
      { item: 'boots', color: '#4b372a', trim: '#2a201a' },
      { item: 'beanie', color: '#27406b' },
    ],
  }),
  gardener: preset('Edda', 'An old gardener in dungarees, straw hat and gloves.', {
    kind: 'elder',
    height: 1.58,
    build: { weight: 0.1, bust: 0.35, belly: 0.1 },
    skin: '#eaa078',
    hair: { style: 'braids', color: '#cfc8bd', tie: '#6b8f4e' },
    face: { shape: 'oval', nose: 'long', cheeks: 0.4, blush: 0.75, brow_size: -0.3 },
    eyes: { color: '#5c7a3f', lids: -0.2 },
    clothes: [
      { item: 'shirt', color: '#d9694f', trim: '#f6e8cf', pattern: 'checks', pattern_color: '#f6e8cf' },
      { item: 'dungarees', color: '#557a56', trim: '#d8b04a' },
      { item: 'wellies', color: '#d8a030', trim: '#9c6f1c' },
      { item: 'gloves', color: '#e6d3a8' },
      { item: 'hat', color: '#e3c684', trim: '#b8513f' },
    ],
  }),
  astronaut: preset('Zuri', 'An astronaut in a white suit with orange rings.', {
    kind: 'woman',
    height: 1.7,
    build: { muscle: 0.2 },
    skin: '#7d4526',
    hair: { style: 'short', color: '#1d1513' },
    face: { shape: 'heart', nose: 'broad', lips: 0.8 },
    eyes: { color: '#3b2417', lids: -0.4 },
    clothes: [
      { item: 'sweater', color: '#eceef1', trim: '#e07b2c', fit: 0.45 },
      { item: 'trousers', color: '#eceef1', trim: '#e07b2c', fit: 0.9 },
      { item: 'boots', color: '#d5d9df', trim: '#e07b2c' },
      { item: 'gloves', color: '#e07b2c' },
      { item: 'backpack', color: '#dfe3e8', trim: '#8e97a3' },
      { item: 'space_helmet', color: '#f4f5f7', trim: '#e07b2c' },
    ],
  }),
  knight: preset('Ruth', 'A knight, stout-hearted, with a red crest and cape.', {
    kind: 'woman',
    height: 1.74,
    build: { muscle: 0.6, shoulders: 0.4, bust: 0.3 },
    skin: '#f0aa7e',
    hair: { style: 'side_part', color: '#c46a2a' },
    face: { shape: 'long', nose: 'hooked', brows: 'straight', brow_size: 0.2, chin: 0.4 },
    eyes: { color: '#5b8f5a' },
    clothes: [
      { item: 'sweater', color: '#8d959e', trim: '#c9a24a' },
      { item: 'trousers', color: '#6b727b', trim: '#c9a24a' },
      { item: 'boots', color: '#a9b0b8', trim: '#6b727b' },
      { item: 'gloves', color: '#a9b0b8' },
      { item: 'cape', color: '#b3323a', trim: '#7a2029' },
      { item: 'helmet', color: '#b4bbc3', trim: '#c23b3b' },
    ],
  }),
  musician: preset('Miles', 'A musician with an afro, glasses and an open jacket.', {
    kind: 'man',
    height: 1.79,
    build: { weight: -0.35, legs: 0.25 },
    skin: '#6f3d22',
    hair: { style: 'afro', color: '#17110f', beard: 'goatee' },
    face: { shape: 'long', nose: 'broad', lips: 0.6 },
    eyes: { color: '#3a2317' },
    clothes: [
      { item: 'tshirt', color: '#f0c04a', trim: '#f0c04a' },
      { item: 'trousers', color: '#7a4a68' },
      { item: 'jacket', color: '#2f6f73', trim: '#234f56' },
      { item: 'boots', color: '#8c4f2e', trim: '#33241c' },
      { item: 'glasses', color: '#d8a030' },
    ],
  }),
  detective: preset('Voss', 'A detective: long coat, hat, moustache, tired eyes.', {
    kind: 'man',
    height: 1.77,
    build: { weight: 0.15, belly: 0.25 },
    skin: '#e9a47c',
    hair: { style: 'combed_back', color: '#4a4440', beard: 'moustache' },
    face: { shape: 'jowly', nose: 'hooked', nose_size: 0.35, brows: 'bushy' },
    eyes: { color: '#6b6f62', lids: 0.35 },
    clothes: [
      { item: 'shirt', color: '#ece6d8', trim: '#c9c0ae' },
      { item: 'trousers', color: '#4a4640' },
      { item: 'coat', color: '#b08a58', trim: '#4b3623' },
      { item: 'boots', color: '#4a3223', trim: '#241a14' },
      { item: 'hat', color: '#8f6f48', trim: '#3c2c20' },
    ],
  }),
  pupil: preset('Pim', 'A schoolboy of about eight, a rucksack nearly as big as he is.', {
    kind: 'child',
    height: 1.24,
    skin: '#ffb98c',
    hair: { style: 'tousled', color: '#d9742c' },
    face: { shape: 'heart', nose: 'snub', ears: 0.7, blush: 0.9 },
    eyes: { color: '#4b8a5a', lids: -0.4 },
    clothes: [
      { item: 'hoodie', color: '#4f86b8', trim: '#f4efe4' },
      { item: 'shorts', color: '#8a6f4d' },
      { item: 'sneakers', color: '#e2c044', trim: '#ffffff' },
      { item: 'backpack', color: '#d8574d', trim: '#8f3530' },
    ],
  }),
  grandmother: preset('Alma', 'A grandmother with a bun, round glasses and a checked skirt.', {
    kind: 'elder',
    height: 1.56,
    build: { weight: 0.4, bust: 0.5, belly: 0.3, hips: 0.3 },
    skin: '#f4b48e',
    hair: { style: 'bun', color: '#d9d4cc', tie: '#8d5a7a' },
    face: { shape: 'round', nose: 'round', cheeks: 0.7, blush: 0.8, brow_size: -0.4, lips: 0.4 },
    eyes: { color: '#5b7f95', lids: -0.1 },
    clothes: [
      { item: 'sweater', color: '#a86a8c', trim: '#a86a8c' },
      { item: 'skirt', color: '#5d6b84', pattern: 'checks', pattern_color: '#c9cfd8', length: 0.7 },
      { item: 'boots', color: '#6b4630', trim: '#3a2a22' },
      { item: 'glasses', color: '#8d5a3a' },
    ],
  }),
  keeper: preset('Lin', 'A keeper of small things, in a dotted dress and a long scarf.', {
    kind: 'woman',
    height: 1.63,
    build: { weight: -0.2, bust: 0.35 },
    skin: '#f5b98a',
    hair: { style: 'fringe', color: '#1c1616' },
    face: { shape: 'oval', nose: 'button', blush: 0.6 },
    eyes: { color: '#33211a', tilt: 0.4, lids: -0.2 },
    clothes: [
      { item: 'dress', color: '#2f7f79', trim: '#f2dfb2', pattern: 'dots', pattern_color: '#f2dfb2' },
      { item: 'boots', color: '#a5532f', trim: '#4a2a1c' },
      { item: 'scarf', color: '#e2a13a', trim: '#7a3b2a' },
    ],
  }),
  /* creatures */
  finn: preset('Finn', 'A clever fox with a green scarf and a satchel for a backpack.', {
    species: 'fox',
    clothes: [
      { item: 'scarf', color: '#3f7f5f', trim: '#e9d9a8' },
      { item: 'backpack', color: '#8a5a34', trim: '#5d3a20' },
    ],
  }),
  bruno: preset('Bruno', 'A big gentle bear in blue dungarees.', {
    species: 'bear',
    clothes: [{ item: 'dungarees', color: '#46648f', trim: '#e0b44a' }],
  }),
  hazel: preset('Hazel', 'A shy rabbit girl in a yellow dress with white dots.', {
    species: 'rabbit',
    eyes: { lashes: 0.8 },
    clothes: [
      { item: 'dress', color: '#e8b13c', trim: '#fff6e0', pattern: 'dots', pattern_color: '#fff6e0' },
    ],
  }),
  tabs: preset('Tabs', 'A sailor’s ginger cat in a striped jersey.', {
    species: 'cat',
    clothes: [
      { item: 'longsleeve', color: '#f3efe4', trim: '#2f4a73', pattern: 'stripes', pattern_color: '#2f4a73' },
    ],
  }),
  pip: preset('Pip', 'A small brave mouse in a red cape.', {
    species: 'mouse',
    clothes: [
      { item: 'tshirt', color: '#5a7f9e', trim: '#46657f' },
      { item: 'cape', color: '#c23b36', trim: '#8f2722' },
    ],
  }),
  rusty: preset('Rusty', 'A loyal young dog in a hoodie and shorts.', {
    species: 'dog',
    clothes: [
      { item: 'hoodie', color: '#d8c3a0', trim: '#fff6e0' },
      { item: 'shorts', color: '#4b5f86', trim: '#4b5f86' },
    ],
  }),
  grum: preset('Grum', 'A small round monster with horns, fangs and a soft heart.', { species: 'monster' }),
} as const satisfies Record<string, CharacterPreset>;
export type CharacterPresetName = keyof typeof CHARACTER_PRESETS;
export const CHARACTER_PRESET_NAMES = Object.keys(CHARACTER_PRESETS) as [
  CharacterPresetName,
  ...CharacterPresetName[],
];
