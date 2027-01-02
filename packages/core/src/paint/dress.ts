import type { SceneDoc } from '../doc/scene-doc';
import type { MaterialData, ObjectData } from '../doc/types';
import { openGround, type LandStuff } from '../sets/ground-stuff';
import { isLeafEntry } from '../sets/leaves';
import { linearHex, SET_TOKENS, type SetToken } from '../sets/palette';
import type { SetRecord } from '../sets/write';
import { MATERIAL_OBJECTS, textureUses } from './assign';
import type { TextureKind } from './library';

/*
 * Which texture suits which material: by the token a set's material stands for, by the garment it is of, or
 * by the words of its name.
 */

/** A texture for a material: what, how large, how old, how strong. */
export interface Dressing {
  kind: TextureKind;
  /** Metres of one repeat, when not the library's. */
  size?: number;
  wear?: number;
  /** Height of the bumps against nature. */
  bumps?: number;
  /** How much of the colour picture counts. */
  strength?: number;
  /** Brings its own colours (paint that chips shows other colours): made for each colour. */
  own?: boolean;
}

const d = (kind: TextureKind, o: Omit<Dressing, 'kind'> = {}): Dressing => ({ kind, ...o });

const WOOD = d('WOOD');
const STONE = d('STONE', { bumps: 1.4, strength: 0.85 });
const CLAY = d('STONE', { size: 1.2, bumps: 0.5, strength: 0.7 });
const PLASTER = d('PLASTER');
const CLOTH = d('LINEN', { size: 0.34, bumps: 0.8 });
const HEAVY_CLOTH = d('TWILL', { size: 0.32, bumps: 0.7 });
const CHIPPED = d('PAINTED_WOOD', { own: true });

/** For the open ground of a set and what covers it, by what it is made of. */
const LAND_DRESSING: Readonly<Record<LandStuff, Dressing>> = {
  TURF: d('GRASS', { strength: 0.85 }),
  LEAVES: d('FOREST_FLOOR', { strength: 0.85 }),
  EARTH: d('SOIL', { strength: 0.8 }),
  SAND: d('SAND'),
  STONE: d('ROCK', { size: 5 }),
  SNOW: d('SNOW'),
  BOARDS: WOOD,
};

/** For the materials of film sets, by token. Their stones, tiles and boards are modelled one by one. */
export const SET_DRESSING: Partial<Record<SetToken, Dressing>> = {
  // (the open ground, `ground` and `ground_b`, goes by the kind of the set)
  ground: LAND_DRESSING.TURF,
  ground_b: { ...LAND_DRESSING.TURF, size: 2.3, strength: 0.7 },
  ground_turf: LAND_DRESSING.TURF,
  ground_stone: LAND_DRESSING.STONE,
  ground_sand: LAND_DRESSING.SAND,
  ground_earth: LAND_DRESSING.EARTH,
  path: d('SOIL', { strength: 0.8 }),
  bank: d('SOIL'),
  soil: d('SOIL', { size: 1 }),
  sand: d('SAND'),
  cliff: d('ROCK', { size: 6 }),
  rock: d('ROCK', { size: 2.6 }),
  snow: d('SNOW'),
  cave: d('ROCK', { size: 5 }),
  cave_b: d('ROCK', { size: 3 }),
  mesa: d('ROCK', { size: 8 }),
  mesa_b: d('ROCK', { size: 8 }),
  mesa_c: d('ROCK', { size: 8 }),
  bark: d('BARK', { size: 1 }),
  bark_b: d('PAPER', { size: 1.2, wear: 0.8 }),
  cut: WOOD,
  moss: d('GRASS', { size: 1 }),
  stone: STONE,
  stone_b: STONE,
  stone_c: STONE,
  cobble: STONE,
  brick: d('STONE', { size: 0.9, bumps: 0.9 }),
  brick_b: d('STONE', { size: 0.9, bumps: 0.9 }),
  clay: CLAY,
  roof: CLAY,
  roof_b: CLAY,
  plaster: PLASTER,
  plaster_b: PLASTER,
  plaster_c: PLASTER,
  plaster_d: PLASTER,
  wall: PLASTER,
  wall_b: PLASTER,
  ceiling: d('PLASTER', { wear: 0 }),
  white: d('PLASTER', { size: 4, wear: 0.12, bumps: 0.6 }),
  paint: CHIPPED,
  board: d('PLASTER', { size: 1.6, wear: 0.5 }),
  timber: WOOD,
  wood: WOOD,
  wood_b: WOOD,
  wood_c: WOOD,
  log: d('BARK', { size: 0.9, bumps: 0.6, strength: 0.7 }),
  plank: d('WOOD', { wear: 0.5 }),
  shingle: WOOD,
  floor: WOOD,
  thatch: d('THATCH'),
  trim: d('PAINTED_WOOD', { wear: 0.12, own: true }),
  door: CHIPPED,
  shutter: CHIPPED,
  sign: d('PAINTED_WOOD', { wear: 0.2, own: true }),
  cloth: CLOTH,
  cloth_b: CLOTH,
  cloth_c: CLOTH,
  curtain: CLOTH,
  linen: CLOTH,
  canvas: CLOTH,
  fabric: HEAVY_CLOTH,
  fabric_b: HEAVY_CLOTH,
  fabric_c: HEAVY_CLOTH,
  stage_curtain: d('LINEN', { size: 0.8 }),
  curtain_b: d('LINEN', { size: 0.8 }),
  book: d('LINEN', { size: 0.3, strength: 0.6 }),
  book_b: d('LINEN', { size: 0.3, strength: 0.6 }),
  book_c: d('LINEN', { size: 0.3, strength: 0.6 }),
  leather: d('LEATHER'),
  paper: d('PAPER'),
  iron: d('OLD_METAL'),
  steel: d('BRUSHED_METAL'),
  brass: d('OLD_METAL', { strength: 0.8 }),
  rust: d('RUST'),
  band: d('PAINTED_METAL', { own: true, size: 3 }),
  rope: d('TWILL', { size: 0.16, bumps: 1.5 }),
  net: d('TWILL', { size: 0.2 }),
  oilskin: d('PAINTED_METAL', { own: true, wear: 0.2 }),
  concrete: d('CONCRETE'),
  pavement: d('STONE', { size: 2.4 }),
  asphalt: d('ASPHALT'),
  asphalt_wet: d('ASPHALT', { wear: 0.1 }),
  floor_b: d('STONE', { size: 1.4, bumps: 0.5 }),
  hull: d('PAINTED_METAL', { own: true, wear: 0.05 }),
  coral: STONE,
  coral_b: STONE,
};

const KNIT = d('KNIT');

/** For what characters wear, by the words of the material's name. */
const WORN: Readonly<Record<string, Dressing | null>> = {
  sweater: KNIT,
  scarf: KNIT,
  beanie: KNIT,
  gloves: KNIT,
  raincoat: d('OILSKIN'),
  'sou wester': d('OILSKIN'),
  'sou’wester': d('OILSKIN'),
  "sou'wester": d('OILSKIN'),
  wellies: null,
  'rubber boots': null,
  boots: d('LEATHER', { size: 0.3 }),
  trousers: d('TWILL'),
  shorts: d('TWILL'),
  dungarees: d('TWILL'),
  jacket: d('TWILL'),
  coat: d('TWILL', { size: 0.36 }),
  backpack: d('TWILL', { size: 0.36 }),
  sneakers: d('LINEN'),
  't-shirt': d('LINEN'),
  tshirt: d('LINEN'),
  shirt: d('LINEN'),
  tank: d('LINEN'),
  longsleeve: d('LINEN'),
  skirt: d('LINEN'),
  hoodie: d('TWILL', { size: 0.24, bumps: 0.7 }),
  dress: d('LINEN'),
  apron: d('LINEN', { size: 0.36 }),
  cape: d('TWILL', { size: 0.4 }),
  headband: KNIT,
  cap: d('LINEN'),
  hat: d('TWILL', { size: 0.24, bumps: 0.6 }),
  // not to be mistaken for things that sound alike
  skin: null,
  hair: null,
};

/** For anything else, by words, the first that fits. */
const WORDS: readonly [RegExp, Dressing][] = [
  [/\b(painted|chipped) wood\b/, CHIPPED],
  [/\b(rust|rusty)\b/, d('RUST')],
  [/\bbrick/, d('BRICK')],
  [/\b(cobbles?|cobblestones?)\b/, d('COBBLES')],
  [/\b(roof|tiled roof)\b/, d('ROOF_TILES')],
  [/\bshingles?\b/, d('SHINGLES')],
  [/\bthatch/, d('THATCH')],
  [/\b(planks?|boards|floorboards|decking|parquet)\b/, d('PLANKS')],
  [/\b(bark|trunk)\b/, d('BARK')],
  [/\b(wood|wooden|timber|beam|table|chair|shelf|crate|barrel|log)\b/, WOOD],
  [/\bmarble\b/, d('MARBLE')],
  [/\btiles?\b/, d('TILES')],
  [/\b(rubble|stone wall|dry wall)\b/, d('RUBBLE_WALL')],
  [/\b(rocks?|cliff|boulder)\b/, d('ROCK')],
  [/\b(stones?|granite|statue)\b/, STONE],
  [/\b(concrete|cement)\b/, d('CONCRETE')],
  [/\b(plaster|stucco|whitewash|wall)\b/, PLASTER],
  [/\b(asphalt|road|tarmac)\b/, d('ASPHALT')],
  [/\b(grass|lawn|meadow)\b/, d('GRASS')],
  [/\b(gravel|pebbles?)\b/, d('GRAVEL')],
  [/\b(sand|beach|dune)\b/, d('SAND')],
  [/\bsnow\b/, d('SNOW')],
  [/\b(leaves|forest floor)\b/, d('FOREST_FLOOR')],
  [/\b(soil|earth|dirt|mud|path)\b/, d('SOIL')],
  [/\b(wool|woollen|knit|knitted|knitting)\b/, KNIT],
  [/\b(denim|jeans|tweed|upholstery|sofa)\b/, d('TWILL')],
  [/\b(cloth|linen|fabric|cotton|curtains?|sail|sack|canvas)\b/, d('LINEN')],
  [/\b(leather|saddle)\b/, d('LEATHER')],
  [/\b(oilskin|tarpaulin)\b/, d('OILSKIN')],
  [/\bfur\b/, d('FUR')],
  [/\b(paper|cardboard|parchment)\b/, d('PAPER')],
  [/\b(brass|bronze|copper|iron|gold|bell)\b/, d('OLD_METAL')],
  [/\b(steel|aluminium|chrome|metal)\b/, d('BRUSHED_METAL')],
];

/** What suits a material by its name (and the name of an object it is on), or null. */
export function dressingByName(name: string, worn: boolean): Dressing | null {
  const words = name.toLowerCase().replace(/[_]+/g, ' ');
  if (worn) {
    for (const [word, dressing] of Object.entries(WORN))
      if (new RegExp(`(^|\\s)${word}(\\s|$)`).test(words)) return dressing;
    return null;
  }
  return WORDS.find(([r]) => r.test(words))?.[1] ?? null;
}

/** A material that is to be dressed, and what fits it. */
export interface DressPlan {
  material: string;
  /** Its token in a set, else null. */
  token: string | null;
  dressing: Dressing;
  objects: ObjectData[];
}

/** A colour of a material as '#rrggbb'. */
export const materialHex = (m: MaterialData): string =>
  linearHex([m.base_color[0], m.base_color[1], m.base_color[2]]);

/** Whether a texture can be seen on a material: not on glass, light and what one looks through. */
const takesTexture = (m: MaterialData): boolean =>
  m.transmission < 0.3 && m.blend_method !== 'BLEND' && !(m.emission_strength > 0.4);

export interface DressChoice {
  /** By token, garment or material name: another kind, or null for none. */
  materials: Readonly<Record<string, TextureKind | null>>;
  /** Materials that have pictures already get new ones. */
  replace: boolean;
}

/** What is to be done to the materials of some objects. `sets`: the sets they may belong to. */
export function planDressing(
  doc: SceneDoc,
  objects: readonly ObjectData[],
  sets: readonly SetRecord[],
  isWorn: (o: ObjectData) => boolean,
  choice: DressChoice,
): { plans: DressPlan[]; plain: string[]; kept: string[] } {
  const tokens = new Map<string, string>();
  const land = new Map<string, LandStuff>();
  /** Materials whose pictures are the shapes of leaves: another picture would make boards of the twigs. */
  const leaves = new Set<string>();
  for (const s of sets) {
    const { kind, variant, params } = s.info;
    const open = openGround(kind, variant, params.season);
    for (const [entry, id] of Object.entries(s.materials)) {
      const token = entry.split('|')[0]!.split('@')[0]!;
      tokens.set(id, token);
      if (isLeafEntry(entry)) leaves.add(id);
      if ((token === 'ground' || token === 'ground_b') && open !== 'TURF') land.set(id, open);
    }
  }
  const on = new Map<string, ObjectData[]>();
  for (const o of objects) {
    if (!MATERIAL_OBJECTS.has(o.type)) continue;
    for (const id of new Set(o.material_slots)) if (id) on.set(id, [...(on.get(id) ?? []), o]);
  }
  const wished = new Map(Object.entries(choice.materials).map(([k, v]) => [k.toLowerCase(), v]));
  const plans: DressPlan[] = [];
  const plain: string[] = [];
  const kept: string[] = [];
  for (const [id, users] of on) {
    const m = doc.getMaterial(id);
    if (!m) continue;
    // (and those of ribbons are the strands of hair and fur)
    if (leaves.has(id) || m.strands) {
      kept.push(m.name);
      continue;
    }
    const token = tokens.get(id) ?? null;
    const worn = users.some(isWorn);
    const label = token && token in SET_TOKENS ? SET_TOKENS[token as SetToken].label : null;
    const wish = [token, label, m.name].map((n) => (n ? wished.get(n.toLowerCase()) : undefined));
    let want = wish.find((w) => w !== undefined);
    if (want === undefined)
      for (const [k, v] of wished)
        if (new RegExp(`(^|\\s)${k.replace(/[^a-z0-9 ]/g, '.')}(\\s|$)`).test(m.name.toLowerCase())) want = v;
    let dressing =
      want === null
        ? null
        : token
          ? (LAND_DRESSING[land.get(id)!] ?? SET_DRESSING[token as SetToken] ?? null)
          : (dressingByName(m.name, worn) ??
            (worn ? null : users.map((o) => dressingByName(o.name, false)).find((x) => x)) ??
            null);
    if (want && dressing?.kind !== want) dressing = { kind: want };
    if (!dressing || (!want && !takesTexture(m))) plain.push(m.name);
    else if (!choice.replace && (textureUses(doc, m).length || hasProcedural(m))) kept.push(m.name);
    else plans.push({ material: id, token, dressing, objects: users });
  }
  return { plans, plain, kept };
}

const hasProcedural = (m: MaterialData): boolean =>
  Object.values(m.textures ?? {}).some((s) => !!s?.procedural);
