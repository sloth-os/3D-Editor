import { OPERATOR_FIXED_BYTES, type Estimator, type OperatorCosts } from '../operators/memory-base';
import { CHARACTER_PRESETS, type CharacterPresetName } from './presets';
import type { SceneDoc } from '../doc/scene-doc';
import { MOST_OUTFITS, readCharacterSpec, type CharacterSpec, type ClothesItem } from './spec';

/*
 * What the operators of film characters cost (operators/memory-base.ts OperatorCosts): the largest
 * characters of each detail, measured.
 */

/** Frames a character can be keyed at. */
export const CHARACTER_FRAME_LIMIT = 10_000_000;

/*
 * Faces by detail of the parts of a character, measured with the dials at their ends: head and body
 * with the longest hair, the longest beard, and a piece of clothing with much cloth or with little.
 */
const FIGURE = [16_500, 33_500, 68_000] as const;
const BEARD = [4_500, 8_600, 19_500] as const;
/** What strands add: to the hair of a person, to a beard with brows and lashes, and as the fur of a creature. */
const STRANDS = {
  hair: [13_000, 10_500, 5_000],
  beard: [5_000, 2_000, 0],
  fur: [9_500, 14_500, 20_000],
} as const;
const LARGE = [5_600, 9_500, 16_600] as const;
const SMALL = [1_300, 2_200, 4_000] as const;
const LARGE_ITEMS: ReadonlySet<unknown> = new Set<ClothesItem>([
  ...(['tshirt', 'longsleeve', 'tank', 'shirt', 'sweater', 'hoodie', 'dress', 'skirt', 'dungarees'] as const),
  ...(['jacket', 'coat', 'raincoat', 'wellies'] as const),
]);
/** Everything there is to wear at once, without patterns. */
const MOST = [38_000, 62_000, 110_000] as const;
/** What a pattern adds to a piece of clothing at its smallest: the outlines of the dots, the lines of the rest. */
const DOTTED = 31_000;
const LINED = 13_000;
/** Heap the meshes, their weights and the document's copy of them take, per face (measured: 190 to 430). */
const STORED_PER_FACE = 600;
/** What they take in a saved file, per face with the shape keys of the head (measured: 190 to 350, 265 for the largest). */
const SAVED_PER_FACE = 270;
/** Garbage of the fields and surfaces they are cut from, per face (measured: 2,100 to 3,200). */
const WORK_PER_FACE = 3500;

/** What somebody wears, as the spec has it or as a caller wrote it. */
type Worn = readonly { item?: unknown; pattern?: unknown }[];

/** What is asked about a figure: its beard, and whether it has strands and fur. */
interface Grown {
  beard: boolean;
  strands: boolean;
  fur: boolean;
}

const grown = (spec: CharacterSpec | null | undefined, asked?: CharacterSpec, fresh = false): Grown => {
  // (who is made now gets strands unless the film is a drawn one; an older figure has none until it says so)
  const strands = (asked?.hair?.look ?? spec?.hair?.look ?? (fresh ? 'STRANDS' : 'SCULPTED')) === 'STRANDS';
  return {
    beard: (asked?.hair?.beard ?? spec?.hair?.beard ?? 'none') !== 'none',
    strands,
    fur: strands && (asked?.species ?? spec?.species ?? 'person') !== 'person',
  };
};

/** Faces of a figure in these clothes at most, with its beard; without clothes said, with everything there is. */
function facesIn(detail: 0 | 1 | 2, has: Grown, clothes: Worn | undefined): number {
  const more =
    (has.strands ? STRANDS.hair[detail] + (has.beard ? STRANDS.beard[detail] : 0) : 0) +
    (has.fur ? STRANDS.fur[detail] : 0);
  // without a word about them it wears a shirt, trousers and shoes, or whatever chance gives
  if (!clothes) return MOST[detail] + LINED + more;
  let faces = FIGURE[detail] + (has.beard ? BEARD[detail] : 0);
  let patterns = 0;
  for (const c of clothes.slice(0, 12)) {
    faces += (LARGE_ITEMS.has(c?.item) ? LARGE : SMALL)[detail];
    if (c?.pattern && c.pattern !== 'plain') patterns += c.pattern === 'dots' ? DOTTED : LINED;
  }
  return Math.min(MOST[detail], faces) + patterns + more;
}

/** The clothes of all outfits somebody has beside the usual ones. */
const outfitsIn = (outfits: unknown): Worn[] =>
  outfits && typeof outfits === 'object'
    ? Object.values(outfits)
        .slice(0, MOST_OUTFITS)
        .map((o: { clothes?: unknown } | null) => (Array.isArray(o?.clothes) ? (o.clothes as Worn) : []))
    : [];

/** A figure in several outfits: each is built whole, one after the other, and what differs is stored. */
function figuresCost(faces: readonly number[], lower: string) {
  const all = faces.reduce((a, n) => a + n, 0);
  return {
    bytes: OPERATOR_FIXED_BYTES + Math.max(0, ...faces) * WORK_PER_FACE + all * STORED_PER_FACE,
    faces: all,
    objects: 18 * faces.length,
    addedStoredBytes: all * STORED_PER_FACE,
    addedSaveBytes: all * SAVED_PER_FACE,
    lower,
  };
}

const detailOf = (detail: unknown): 0 | 1 | 2 =>
  (typeof detail === 'number' ? Math.min(2, Math.max(0, Math.round(detail))) : 1) as 0 | 1 | 2;

/** What it costs to give somebody `more` outfits from words: all they have is built anew. */
export function outfitCost(doc: SceneDoc, refs: readonly unknown[], more: number, lower: string) {
  const faces: number[] = [];
  for (const ref of refs.slice(0, 512)) {
    const spec = typeof ref === 'string' ? readCharacterSpec(doc.resolveObject(ref)?.custom_props) : null;
    if (!spec) continue;
    const has = grown(spec);
    const detail = detailOf(spec.detail);
    for (const c of [spec.clothes, ...outfitsIn(spec.outfits)]) faces.push(facesIn(detail, has, c));
    for (let k = 0; k < more; k++) faces.push(facesIn(detail, has, undefined));
  }
  return figuresCost(faces, lower);
}

const outfit: Estimator = (ctx, p) => outfitCost(ctx.doc, [p.character], 1, '');

const build: Estimator = (ctx, p) => {
  const preset = CHARACTER_PRESETS[p.preset as CharacterPresetName] as { spec: CharacterSpec } | undefined;
  // an update keeps the clothes it does not name
  const worn =
    typeof p.character === 'string'
      ? readCharacterSpec(ctx.doc.resolveObject(p.character)?.custom_props)
      : null;
  const known = preset?.spec ?? worn;
  const detail = detailOf(p.detail ?? worn?.detail);
  const has = grown(known, p as CharacterSpec, !worn);
  // (words and chance may make an animal)
  if (!worn && !known && p.species === undefined && (p.about !== undefined || p.kind !== undefined))
    has.fur = has.strands;
  const clothes = Array.isArray(p.clothes) ? (p.clothes as Worn) : known?.clothes;
  const all = [clothes, ...outfitsIn(p.outfits ?? known?.outfits)];
  return figuresCost(
    all.map((c) => facesIn(detail, has, c)),
    'detail',
  );
};

/** Heap a model takes while it is read, laid straight and written (measured: 1,150 to 1,920 a vertex). */
const MODEL_PER_VERTEX = 3_000;
/** And for every vertex of every shape it came with (measured: 41 with a hundred shapes of 200,000 vertices). */
const MODEL_PER_SHAPED_VERTEX = 64;
/** What the shapes of a face add: fifty at the most, on a mesh that may have had one (bytes a vertex). */
const MODEL_SHAPES = 50 * 12;

const model: Estimator = (ctx, p) => {
  const { doc } = ctx;
  const found = typeof p.model === 'string' ? doc.resolveObject(p.model) : null;
  const ref = found?.modifiers.find((m) => m.type === 'ARMATURE')?.params.object;
  const arm = found?.type === 'ARMATURE' || typeof ref !== 'string' ? found?.id : ref;
  let [vertices, faces, shaped, more] = [0, 0, 0, 0];
  for (const o of doc.listObjects()) {
    if (o.type !== 'MESH' || !o.data) continue;
    if (o.parent !== arm && !o.modifiers.some((m) => m.type === 'ARMATURE' && m.params.object === arm))
      continue;
    const n = doc.meshCounts(o.data);
    if (!n) continue;
    const shapes = doc.getShapeKeys(o.data).length;
    vertices += n.vertices;
    faces += n.faces;
    shaped += n.vertices * shapes;
    if (shapes) more += n.vertices * MODEL_SHAPES;
  }
  return {
    bytes: OPERATOR_FIXED_BYTES + vertices * MODEL_PER_VERTEX + shaped * MODEL_PER_SHAPED_VERTEX + 4 * more,
    faces,
    addedStoredBytes: more,
    addedSaveBytes: more,
    lower: '',
  };
};

/** Heap a keyframe takes in the document and while curves are made anew, and in a saved file (bytes). */
const KEY_STORED = 150;
const KEY_WORK = 500;
const KEY_SAVED = 70;

const keys = (count: number, lower: string) => ({
  bytes: OPERATOR_FIXED_BYTES + count * (KEY_WORK + KEY_STORED),
  faces: 0,
  addedStoredBytes: count * KEY_STORED,
  addedSaveBytes: count * KEY_SAVED,
  lower,
});

/** Blinks (five keys on ten curves), darts of the eyes (two keys on eight) and breaths (three on two). */
const idle: Estimator = (ctx, p) => {
  const scene = ctx.doc.getScene();
  const end = (v: unknown, otherwise: number) =>
    typeof v === 'number' && Number.isFinite(v) ? v : otherwise;
  const seconds = Math.max(0, end(p.to, scene.frame_end) - end(p.from, scene.frame_start)) / scene.fps;
  const blinks = typeof p.blinks === 'number' ? Math.min(60, Math.max(0, p.blinks)) : 15;
  return keys(seconds * ((blinks / 60) * 58 + 14 + 2), 'to');
};

/** Keys a mouth shape comes to: two on each curve of the mouth that speech moves. */
const KEYS_PER_SHAPE = 36;

const lipsync: Estimator = (ctx, p) => {
  const { doc } = ctx;
  const strip = typeof p.strip === 'string' ? p.strip : null;
  const inFilm = strip ? (doc.getStrip(strip) ?? doc.listStrips().find((s) => s.name === strip)) : null;
  const ref = strip ? inFilm?.sound : typeof p.sound === 'string' ? p.sound : null;
  const sound = ref ? (doc.getSound(ref) ?? doc.listSounds().find((s) => s.name === ref)) : null;
  const shapes = typeof p.text === 'string' ? p.text.length : (sound?.speech?.cues.length ?? 0);
  return keys(shapes * KEYS_PER_SHAPE, typeof p.text === 'string' ? 'text' : '');
};

export const CHARACTER_COSTS: OperatorCosts = {
  estimates: {
    'character.create': build,
    'character.random': build,
    'character.dress': build,
    'character.update': build,
    'character.outfit': outfit,
    'character.from_model': model,
    'character.idle': idle,
    'character.lipsync': lipsync,
  },
  unestimated: [
    {
      match: 'character.expression',
      reason: 'a few keys on the 70 curves of a face; a face has at most 4000 events',
    },
    { match: 'character.face_key', reason: 'one key on each of at most 60 controls of a face' },
    { match: 'character.blink', reason: 'five keys a blink on ten curves, at most 200 blinks a call' },
    { match: 'character.tears', reason: 'one object with a modifier and two ways of 44 places' },
    { match: 'character.look_at', reason: 'two constraints and four keys on two eyes, neck and head' },
    { match: 'character.face_clear', reason: 'takes keys away' },
    { match: 'character.describe', reason: 'reads what a character is made from, changes nothing' },
    {
      match: 'character.hands',
      reason: 'at most four keys on the bones of the fingers, 30 bones a character',
    },
  ],
  boundedGrowth: {
    'character.expression.frame': 'one frame, not a count',
    'character.face_key.frame': 'one frame, not a count',
    'character.face_key.blend_frames': 'a distance between two keys, not a count of keys',
    'character.blink.frame': 'one frame, not a count',
    'character.blink.frames': 'at most 200 blinks of five keys on ten curves',
    'character.hands.frame': 'one frame, not a count',
    'character.hands.blend_frames': 'a distance between two keys, not a count of keys',
    'character.hands.hold_frames': 'a distance between two keys, not a count of keys',
  },
};
