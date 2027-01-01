import type { Vec3 } from '../math/types';
import { clampNum } from '../generate/builder';
import { linearToSrgb, srgbToLinear } from '../render/color';

/*
 * The colours of the sets. Every material slot of a prop names a token ('bark', 'roof', 'door' …); a
 * palette gives each token its colour, and a set makes one material per token, so a set has few
 * materials and can be recoloured as a whole. A kind states its colours by season or variant; the
 * palette parameter then grades them together in a perceptual space (OKLab), which keeps them related.
 */

export interface TokenDef {
  /** Name of the material. */
  label: string;
  /** Colour when a palette does not say ('#rrggbb'): the lightest shade, folds are darker. */
  color: string;
  roughness: number;
  metallic?: number;
  /** Share of light that passes (glass). */
  transmission?: number;
  alpha?: number;
  /** Emission strength; the light has the token's own colour. */
  glow?: number;
  /** Light from behind shines through it: leaves, curtains (seen in pictures of the film). */
  through?: number;
  /** Signal colours (doors, signs, flowers) keep more of their own colour when a palette grades them. */
  accent?: boolean;
}

const t = (
  label: string,
  color: string,
  roughness: number,
  extra: Omit<TokenDef, 'label' | 'color' | 'roughness'> = {},
): TokenDef => ({ label, color, roughness, ...extra });

/** Every material a set can have. */
export const SET_TOKENS = {
  // land
  ground: t('Ground', '#8c9a58', 0.95),
  ground_b: t('Ground Patches', '#a39a5c', 0.95),
  // what covers the ground: the colour is that of the ground, the shades of its vertices do the rest
  ground_turf: t('Ground Turf', '#8c9a58', 0.95),
  ground_stone: t('Ground Rock', '#8c9a58', 0.9),
  ground_sand: t('Ground Sand', '#8c9a58', 0.95),
  ground_earth: t('Ground Earth', '#8c9a58', 0.95),
  path: t('Path', '#b39570', 0.95),
  bank: t('Bank', '#8f7a5c', 0.95),
  sand: t('Sand', '#d8c08e', 0.95),
  cliff: t('Cliff', '#9a948a', 0.9),
  snow: t('Snow', '#eef3f8', 0.75),
  water: t('Water', '#46706c', 0.1),
  foam: t('Foam', '#e6f1f0', 0.6),
  far: t('Far Hills', '#8fa3b0', 1),
  cloud: t('Clouds', '#ffffff', 1, { glow: 0.35 }),
  far_b: t('Farther Hills', '#a9bac4', 1),
  // plants
  bark: t('Bark', '#7a5a42', 0.95),
  bark_b: t('Pale Bark', '#ebe6da', 0.85),
  mark: t('Bark Marks', '#3d3834', 0.9),
  cut: t('Cut Wood', '#d9b684', 0.85),
  needle: t('Needles', '#6f9a55', 0.9),
  needle_b: t('Dark Needles', '#5d8a5a', 0.9),
  leaf: t('Leaves', '#93b14c', 0.85, { through: 0.6 }),
  leaf_b: t('Leaves B', '#7fa34a', 0.85, { through: 0.6 }),
  leaf_c: t('Leaves C', '#a8b858', 0.85, { through: 0.6 }),
  litter: t('Fallen Leaves', '#b98a4c', 0.95),
  litter_b: t('Fallen Leaves B', '#96663c', 0.95),
  grass: t('Grass', '#a2bc58', 0.9, { through: 0.6 }),
  seed: t('Dry Stalks', '#d8c485', 0.9),
  fern: t('Fern', '#86ab4c', 0.85, { through: 0.5 }),
  broad: t('Broad Leaves', '#6fa045', 0.6, { through: 0.45 }),
  moss: t('Moss', '#8aa84a', 1),
  vine: t('Vines', '#6d8c42', 0.85),
  blossom: t('Blossom', '#ffc4d6', 0.8, { glow: 0.3 }),
  petal: t('Petals', '#f4efe2', 0.7, { through: 0.5, accent: true }),
  petal_b: t('Petals B', '#e0654a', 0.7, { through: 0.5, accent: true }),
  petal_c: t('Petals C', '#8f86d8', 0.7, { through: 0.5, accent: true }),
  heart: t('Flower Hearts', '#e9b93c', 0.7, { accent: true }),
  berry: t('Berries', '#c93f33', 0.45, { accent: true }),
  mushroom: t('Mushroom Caps', '#cf4f38', 0.5, { accent: true }),
  cane: t('Reed Heads', '#7a4d2c', 0.95),
  // stone and earth
  rock: t('Rock', '#a5a098', 0.9),
  stone: t('Stone', '#b3aa9b', 0.9),
  stone_b: t('Dark Stone', '#8d857a', 0.9),
  stone_c: t('Pale Stone', '#cbbfa6', 0.9),
  cobble: t('Cobbles', '#b9ada0', 0.85),
  brick: t('Brick', '#b5694c', 0.9),
  brick_b: t('Dark Brick', '#8f5b49', 0.9),
  mortar: t('Mortar', '#6f6a62', 0.95),
  clay: t('Fired Clay', '#c4754e', 0.8),
  // buildings
  plaster: t('Plaster', '#efe4cd', 0.9),
  plaster_b: t('Plaster B', '#e3c79c', 0.9),
  plaster_c: t('Plaster C', '#c9d3cf', 0.9),
  plaster_d: t('Plaster D', '#dba78c', 0.9),
  timber: t('Timber', '#6d4a33', 0.85),
  wood: t('Wood', '#b98a5a', 0.75),
  wood_b: t('Dark Wood', '#7d5638', 0.7),
  wood_c: t('Pale Wood', '#dcbd8c', 0.75),
  log: t('Logs', '#a87a50', 0.9),
  plank: t('Planks', '#a88762', 0.9),
  shingle: t('Shingles', '#7f6a58', 0.9),
  roof: t('Roof', '#b4593f', 0.85),
  roof_b: t('Roof B', '#6f7c88', 0.85),
  thatch: t('Thatch', '#d3b980', 0.95),
  trim: t('Trim', '#f1ecdf', 0.7),
  door: t('Door', '#c2472f', 0.55, { accent: true }),
  shutter: t('Shutters', '#4f7f86', 0.65, { accent: true }),
  sign: t('Sign', '#d99a2e', 0.6, { accent: true }),
  cloth: t('Cloth', '#d85b45', 0.9, { accent: true }),
  cloth_b: t('Cloth B', '#f3e9d6', 0.9),
  cloth_c: t('Cloth C', '#4e7fa0', 0.9, { accent: true }),
  // metal, glass, light
  iron: t('Iron', '#3b3e42', 0.55, { metallic: 0.4 }),
  steel: t('Steel', '#a9adb2', 0.4, { metallic: 0.7 }),
  brass: t('Brass', '#d3a24a', 0.35, { metallic: 0.7 }),
  bottle: t('Bottle Glass', '#7d9a6c', 0.15),
  curtain: t('Curtains', '#e6cfa6', 0.95, { through: 0.45 }),
  glass: t('Window Glass', '#6f8a96', 0.12),
  pane: t('Lit Windows', '#ffb765', 0.6, { glow: 1.7 }),
  lamp: t('Lamp Light', '#ffc06a', 0.5, { glow: 4 }),
  // the glass round a flame, warm with its light
  lamp_glass: t('Lamp Glass', '#ffc98a', 0.1, { alpha: 0.3, glow: 0.9 }),
  ember: t('Embers', '#ff7a35', 0.8, { glow: 4 }),
  // tongues of flame: their tips, and the foot, which is hotter
  fire: t('Fire', '#ff6a14', 0.8, { glow: 1.3 }),
  fire_hot: t('Hot Fire', '#ffb52e', 0.8, { glow: 1.6 }),
  sky_pane: t('Bright Windows', '#dcebf5', 0.8, { glow: 1.4 }),
  // rooms
  wall: t('Wall', '#e9dfca', 0.92),
  wall_b: t('Wall B', '#8fa99c', 0.92),
  ceiling: t('Ceiling', '#f1ece0', 0.95),
  floor: t('Floor', '#b88a5c', 0.65),
  floor_b: t('Floor B', '#d9cfbb', 0.6),
  tile: t('Tiles', '#eef0ea', 0.35),
  fabric: t('Fabric', '#5d8791', 0.95, { accent: true }),
  fabric_b: t('Fabric B', '#d9a441', 0.95, { accent: true }),
  fabric_c: t('Fabric C', '#c8654b', 0.95, { accent: true }),
  linen: t('Linen', '#f3ede0', 0.95),
  paper: t('Paper', '#f4eedd', 0.95),
  leather: t('Leather', '#9b5f3c', 0.6),
  ceramic: t('Ceramic', '#f3efe6', 0.25),
  ceramic_b: t('Glazed Ceramic', '#5d93a3', 0.25, { accent: true }),
  white: t('White Paint', '#efebe1', 0.5),
  paint: t('Paint', '#5f8f86', 0.55, { accent: true }),
  black: t('Black', '#2b2a2c', 0.6),
  plastic: t('Plastic', '#d7564a', 0.45, { accent: true }),
  screen: t('Screen', '#1c232c', 0.15),
  board: t('Blackboard', '#3d5a4e', 0.9),
  book: t('Books', '#a8473b', 0.85, { accent: true }),
  book_b: t('Books B', '#3f6d86', 0.85, { accent: true }),
  book_c: t('Books C', '#d9a94c', 0.85, { accent: true }),
  food: t('Food', '#d8883b', 0.7, { accent: true }),
  food_b: t('Food B', '#8fae3f', 0.6, { accent: true }),
  food_c: t('Food C', '#cc3f35', 0.45, { accent: true }),
  bread: t('Bread', '#d19a57', 0.85),
  cork: t('Cork', '#c79c6a', 0.95),
  soil: t('Soil', '#5d4632', 1),
  rust: t('Rust', '#9a5a38', 0.95),
  cobweb: t('Cobweb', '#dcdcd6', 1, { alpha: 0.35 }),
  // sea and shore
  sea: t('Sea', '#2f7f88', 0.14),
  band: t('Red Paint', '#c43d2e', 0.6, { accent: true }),
  rope: t('Rope', '#cdb282', 0.95),
  net: t('Nets', '#5f8f8a', 0.95),
  oilskin: t('Buoys', '#f08a2c', 0.5, { accent: true }),
  // clear glass one sees and films through
  clear: t('Clear Glass', '#cfe3e6', 0.16, { alpha: 0.13 }),
  lens: t('Lens Glass', '#cfe8dc', 0.05, { alpha: 0.42 }),
  bulb: t('Dark Lamp', '#e9e4d2', 0.25),
  red_lamp: t('Red Light', '#ff4a30', 0.5, { glow: 5 }),
  green_lamp: t('Green Light', '#4dffa0', 0.5, { glow: 4 }),
  beam: t('Light Beam', '#ffe2a0', 1, { alpha: 0.2, glow: 1.1 }),
  // desert, ice, caves
  cactus: t('Cactus', '#7fa462', 0.75),
  mesa: t('Red Rock', '#c4764c', 0.95),
  mesa_b: t('Pale Layers', '#dfa673', 0.95),
  mesa_c: t('Dark Layers', '#96523a', 0.95),
  ice: t('Ice', '#a8dcee', 0.12),
  cave: t('Cave Rock', '#8d8594', 0.85),
  cave_b: t('Wet Rock', '#a79aa2', 0.45),
  crystal: t('Crystals', '#7fd8e8', 0.12, { glow: 0.45 }),
  crystal_b: t('Crystals B', '#c5f3f4', 0.1, { glow: 0.6 }),
  evening: t('Evening Outside', '#ff9e63', 1, { glow: 0.85 }),
  // the floor of the sea
  coral: t('Coral', '#f0705a', 0.8, { accent: true }),
  coral_b: t('Coral Tips', '#ffb48a', 0.8, { accent: true }),
  coral_c: t('Violet Coral', '#a870c9', 0.8, { accent: true }),
  coral_d: t('Yellow Coral', '#f2bd4a', 0.8, { accent: true }),
  kelp: t('Kelp', '#8f9f3c', 0.6),
  kelp_b: t('Kelp Stems', '#6b7a30', 0.7),
  jelly: t('Jellyfish', '#e58fd0', 0.3, { alpha: 0.75, glow: 0.7 }),
  jelly_b: t('Jellyfish Arms', '#ffd0ea', 0.3, { alpha: 0.9, glow: 0.9 }),
  bubble: t('Bubbles', '#e4fbff', 0.05, { alpha: 0.5, glow: 0.25 }),
  fish: t('Fish', '#f2a53c', 0.35, { accent: true }),
  fish_b: t('Fish Bellies', '#f7ead2', 0.35),
  // between the stars
  hull: t('Hull', '#e9ebef', 0.4),
  hull_b: t('Dark Panels', '#4c5566', 0.5),
  display: t('Screens', '#4fd0e8', 0.3, { glow: 0.8 }),
  light_strip: t('Light Strips', '#8fd0ff', 0.4, { glow: 1.2 }),
  indicator: t('Indicator Lights', '#ffb347', 0.4, { glow: 1.3 }),
  indicator_b: t('Indicator Lights B', '#7dffa8', 0.4, { glow: 1.1 }),
  aquarium: t('Tank Glass', '#d6f3f6', 0.05, { alpha: 0.18 }),
  planet: t('Seas of a Planet', '#3f7fcf', 0.6, { glow: 0.12 }),
  planet_b: t('Lands of a Planet', '#6fa85a', 0.9, { glow: 0.12 }),
  planet_c: t('Ice of a Planet', '#f2f7fb', 0.8, { glow: 0.12 }),
  planet_ring: t('Rings', '#d9c7a4', 0.9, { alpha: 0.75, glow: 0.2 }),
  planet_gas: t('Gas Bands', '#e0a36b', 0.9, { glow: 0.12 }),
  planet_gas_b: t('Pale Gas Bands', '#f0d3a0', 0.9, { glow: 0.12 }),
  planet_gas_c: t('Dark Gas Bands', '#b86a4b', 0.9, { glow: 0.12 }),
  // the theatre
  canvas: t('Painted Canvas', '#ffffff', 0.95),
  stage_curtain: t('Curtain', '#b3242f', 0.75, { accent: true }),
  curtain_b: t('Side Curtains', '#3a3346', 0.9),
  beam_red: t('Red Beam', '#ff4f6d', 1, { alpha: 0.11, glow: 0.9 }),
  beam_blue: t('Blue Beam', '#4f8dff', 1, { alpha: 0.13, glow: 1 }),
  beam_violet: t('Violet Beam', '#b04fff', 1, { alpha: 0.11, glow: 0.9 }),
  beam_green: t('Green Beam', '#2fe0b0', 1, { alpha: 0.1, glow: 0.8 }),
  sweep: t('Studio Sweep', '#dfe7ee', 0.9),
  // the city
  asphalt: t('Asphalt', '#696d74', 0.88),
  asphalt_wet: t('Wet Asphalt', '#3f444d', 0.16),
  puddle: t('Puddles', '#59636e', 0.03),
  marking: t('Road Marking', '#ebe6d8', 0.8),
  pavement: t('Pavement', '#bcb5a8', 0.88),
  concrete: t('Concrete', '#c0bbb1', 0.88),
  glass_b: t('Tinted Glass', '#7ba4bd', 0.1, { metallic: 0.25 }),
  neon: t('Neon', '#ff4d7e', 0.5, { glow: 5, accent: true }),
  neon_b: t('Neon B', '#39d6ff', 0.5, { glow: 4.5, accent: true }),
  neon_c: t('Neon C', '#ffd24a', 0.5, { glow: 4.5, accent: true }),
  shaft: t('Light Shafts', '#ffe9b8', 1, { alpha: 0.13, glow: 0.7 }),
  // sky
  star: t('Stars', '#eaf0ff', 1, { glow: 2.4 }),
  moon: t('Moon', '#fff6dc', 1, { glow: 2.2 }),
  moon_b: t('Moon Shadow', '#e8dfc4', 1, { glow: 1.6 }),
  aurora: t('Northern Lights', '#58f0b0', 1, { alpha: 0.6, glow: 0.8 }),
  aurora_b: t('Northern Lights B', '#8c7bff', 1, { alpha: 0.5, glow: 0.7 }),
} as const satisfies Record<string, TokenDef>;

export type SetToken = keyof typeof SET_TOKENS;

export type Palette = Record<string, string>;

// ---------------------------------------------------------------- colour maths

export function hexRgb(hex: string): Vec3 {
  const n = Number.parseInt(hex.replace('#', ''), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

export function rgbHex(c: Readonly<Vec3>): string {
  return `#${c
    .map((v) =>
      Math.round(clampNum(v, 0, 1) * 255)
        .toString(16)
        .padStart(2, '0'),
    )
    .join('')}`;
}

/** '#rrggbb' as linear RGB. */
export function hexLinear(hex: string): Vec3 {
  const [r, g, b] = hexRgb(hex);
  return [srgbToLinear(r), srgbToLinear(g), srgbToLinear(b)];
}

export function linearHex(c: Readonly<Vec3>): string {
  return rgbHex([
    linearToSrgb(Math.max(0, c[0])),
    linearToSrgb(Math.max(0, c[1])),
    linearToSrgb(Math.max(0, c[2])),
  ]);
}

/** Linear RGB to OKLab (lightness 0..1, green–red, blue–yellow). */
export function toLab(c: Readonly<Vec3>): Vec3 {
  const l = Math.cbrt(0.4122214708 * c[0] + 0.5363325363 * c[1] + 0.0514459929 * c[2]);
  const m = Math.cbrt(0.2119034982 * c[0] + 0.6806995451 * c[1] + 0.1073969566 * c[2]);
  const s = Math.cbrt(0.0883024619 * c[0] + 0.2817188376 * c[1] + 0.6299787005 * c[2]);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

export function fromLab(c: Readonly<Vec3>): Vec3 {
  const l = (c[0] + 0.3963377774 * c[1] + 0.2158037573 * c[2]) ** 3;
  const m = (c[0] - 0.1055613458 * c[1] - 0.0638541728 * c[2]) ** 3;
  const s = (c[0] - 0.0894841775 * c[1] - 1.291485548 * c[2]) ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
}

/** A colour between two, mixed in OKLab. */
export function mixHex(a: string, b: string, k: number): string {
  const p = toLab(hexLinear(a));
  const q = toLab(hexLinear(b));
  return linearHex(fromLab([p[0] + (q[0] - p[0]) * k, p[1] + (q[1] - p[1]) * k, p[2] + (q[2] - p[2]) * k]));
}

// ---------------------------------------------------------------- grades

interface Grade {
  /** Multiplies the distance from grey. */
  chroma: number;
  /** Contrast about middle lightness, and what is added to it. */
  contrast: number;
  lift: number;
  /** Colours everything is drawn towards: dark tones to the first, light ones to the second. */
  dark: string;
  light: string;
  pull: number;
  note: string;
}

/** The palettes a set can be given: how its own colours are graded together. */
export const SET_PALETTES = {
  NATURAL: {
    chroma: 1,
    contrast: 1,
    lift: 0,
    dark: '#6b6f66',
    light: '#c9c3a8',
    pull: 0,
    note: 'the colours of the place',
  },
  STORYBOOK: {
    chroma: 1.22,
    contrast: 1.06,
    lift: 0.015,
    dark: '#3f5f78',
    light: '#ffd58c',
    pull: 0.13,
    note: 'fuller colours, warm lights and blue-green darks',
  },
  PASTEL: {
    chroma: 0.74,
    contrast: 0.72,
    lift: 0.1,
    dark: '#9aa7c4',
    light: '#ffe6d2',
    pull: 0.18,
    note: 'light and soft, little contrast',
  },
  MUTED: {
    chroma: 0.55,
    contrast: 0.92,
    lift: -0.015,
    dark: '#5f6468',
    light: '#c4bca9',
    pull: 0.12,
    note: 'greyed, for sober or sad scenes',
  },
  GOLDEN: {
    chroma: 1.05,
    contrast: 1,
    lift: 0.01,
    dark: '#7a4a2e',
    light: '#ffc65c',
    pull: 0.24,
    note: 'everything leans to amber',
  },
  COLD: {
    chroma: 0.82,
    contrast: 1,
    lift: 0,
    dark: '#2f4a6b',
    light: '#bcd6e8',
    pull: 0.26,
    note: 'everything leans to blue',
  },
  CANDY: {
    chroma: 1.35,
    contrast: 0.9,
    lift: 0.05,
    dark: '#7a5aa8',
    light: '#ffc9d6',
    pull: 0.14,
    note: 'bright and playful',
  },
} as const satisfies Record<string, Grade>;

export const SET_PALETTE_NAMES = Object.keys(SET_PALETTES) as (keyof typeof SET_PALETTES)[];

/** A colour graded by a palette. */
function grade(hex: string, g: Grade, accent: boolean): string {
  const c = toLab(hexLinear(hex));
  const chroma = accent ? 1 + (g.chroma - 1) * 0.6 : g.chroma;
  const pull = accent ? g.pull * 0.45 : g.pull;
  const L = clampNum(0.62 + (c[0] - 0.62) * g.contrast + g.lift, 0.05, 0.985);
  const dark = toLab(hexLinear(g.dark));
  const light = toLab(hexLinear(g.light));
  const k = clampNum((L - 0.35) / 0.5, 0, 1);
  const to = [dark[1] + (light[1] - dark[1]) * k, dark[2] + (light[2] - dark[2]) * k];
  return linearHex(
    fromLab([
      L,
      c[1] * chroma + (to[0] - c[1] * chroma) * pull,
      c[2] * chroma + (to[1] - c[2] * chroma) * pull,
    ]),
  );
}

/** Draws a colour towards the nearest of a few key colours in hue, its lightness kept. */
function drawTo(hex: string, keys: readonly Vec3[], strength: number): string {
  const c = toLab(hexLinear(hex));
  let best = keys[0];
  let bd = Infinity;
  for (const k of keys) {
    const d = Math.hypot((c[0] - k[0]) * 0.55, c[1] - k[1], c[2] - k[2]);
    if (d < bd) {
      bd = d;
      best = k;
    }
  }
  return linearHex(
    fromLab([
      c[0] + (best[0] - c[0]) * strength * 0.25,
      c[1] + (best[1] - c[1]) * strength,
      c[2] + (best[2] - c[2]) * strength,
    ]),
  );
}

/**
 * The palette of a set: the tokens' own colours, what the kind and its season change, graded by a named
 * palette or drawn towards a list of key colours ('#rrggbb').
 */
export function makePalette(own: Readonly<Palette>, choice: string | readonly string[]): Palette {
  const out: Palette = {};
  const base: Palette = {};
  for (const [k, d] of Object.entries(SET_TOKENS)) base[k] = own[k] ?? d.color;
  const keys = typeof choice === 'string' ? null : choice.map((h) => toLab(hexLinear(h)));
  const g = typeof choice === 'string' ? (SET_PALETTES[choice as keyof typeof SET_PALETTES] as Grade) : null;
  for (const [k, hex] of Object.entries(base)) {
    const def: TokenDef = SET_TOKENS[k as SetToken];
    if (def.glow) out[k] = hex;
    else if (keys?.length) out[k] = drawTo(hex, keys, def.accent ? 0.75 : 0.55);
    else if (g && choice !== 'NATURAL') out[k] = grade(hex, g, !!def.accent);
    else out[k] = hex;
  }
  return out;
}
