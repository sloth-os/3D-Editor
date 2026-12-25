import type { StepSurface } from '../sfx/steps';

/*
 * What things are made of, read from what they are called: the floor under a foot, the thing in a hand,
 * the thing that falls.
 */

const table = <T extends string>(rows: readonly (readonly [T, RegExp])[]) => {
  return (text: string): T | null => {
    const plain = text.replace(/[_.\d]+/g, ' ');
    return rows.find(([, re]) => re.test(plain))?.[0] ?? null;
  };
};

/** The surface a name stands for, null when it says nothing about it. */
export const surfaceNamed = table<StepSurface>([
  ['WATER', /\b(?:puddles?|shallows?|water|brook|surf)\b/i],
  ['SNOW', /\b(?:snow\w*|ice|frost)\b/i],
  ['SAND', /\b(?:sand\w*|beach|dunes?|dust|seabed)\b/i],
  ['LEAVES', /\b(?:litter|fallen leaves|foliage)\b/i],
  ['CARPET', /\b(?:carpet|rug|mat|fabric|linen|curtain|blanket|bed|sofa|cushion|cloth)\b/i],
  ['TILE', /\b(?:tiles?|tiled|ceramic|porcelain|bathroom)\b/i],
  ['METAL', /\b(?:metal|iron|steel|brass|grating|gangway|ladder|hull|robot|bridge deck)\b/i],
  [
    'WOOD',
    /\b(?:wood\w*|plank\w*|boards?|parquet|timber|logs?|pier|jetty|dock|deck|stage|stairs?|crate|table|chair|bench)\b/i,
  ],
  ['GRAVEL', /\b(?:gravel|path|pebbles?|shingle|cinder|track)\b/i],
  ['MUD', /\b(?:mud\w*|bank|swamp|marsh|bog)\b/i],
  [
    'STONE',
    /\b(?:stones?|rocks?|cobbles?|cobbled|brick|pav\w*|concrete|asphalt|road|street|kerb|curb|cliff|marble|slab|mortar|sidewalk)\b/i,
  ],
  ['GRASS', /\b(?:grass\w*|lawn|meadow|field|moss|turf|garden|fern|clover)\b/i],
]);

/** What a thing that is touched, set down or falls is made of, as `sfx.impact` has it. */
export type ThingMaterial = 'WOOD' | 'METAL' | 'GLASS' | 'CERAMIC' | 'STONE' | 'PLASTIC' | 'SOFT';

export const materialNamed = table<ThingMaterial>([
  ['GLASS', /\b(?:glass\w*|bottles?|jars?|vase|window|pane|mirror|lens|crystal|bulb|marbles?)\b/i],
  [
    'CERAMIC',
    /\b(?:cups?|mugs?|plates?|bowls?|dish\w*|teapot|pottery|ceramic|porcelain|tiles?|flower ?pot)\b/i,
  ],
  [
    'METAL',
    /\b(?:metal|iron|steel|brass|tin|lamp|lantern|pots?|pans?|kettle|keys?|sword|spoon|fork|knife|bell|chain|anchor|lever|handle|bucket|can|coins?|hammer|wrench|robot|car|gear|crown|helmet|shield)\b/i,
  ],
  [
    'SOFT',
    /\b(?:balls?|pillow|cushion|bag|sack|cloth\w*|coat|scarf|hat|cap|toy|teddy|doll|rope|bread|apple|fruit|food|fabric|leather|body|snowball|flower|leaf)\b/i,
  ],
  ['PLASTIC', /\b(?:plastic|phone|remote|computer|keyboard|screen|toy car)\b/i],
  ['STONE', /\b(?:stones?|rocks?|boulders?|bricks?|statue|concrete|pebbles?|ice)\b/i],
  [
    'WOOD',
    /\b(?:wood\w*|boat|box|crate|chest|stick|log|plank|table|chair|bench|barrel|door|oar|wheel|branch|cart|drawer|cupboard|paint|timber)\b/i,
  ],
]);

const PAPER = /\b(?:papers?|letters?|books?|maps?|page|newspaper|notes?|envelope|cards?|photo\w*|drawing)\b/i;
export const isPaper = (text: string): boolean => PAPER.test(text.replace(/[_.\d]+/g, ' '));
