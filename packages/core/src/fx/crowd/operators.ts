import { z } from 'zod';
import type { Vec3 } from '../../math/types';
import type { MaterialData, ObjectData } from '../../doc/types';
import type { SceneDoc } from '../../doc/scene-doc';
import { SceneEvaluator } from '../../eval/evaluate';
import { FrameState } from '../../eval/frame-state';
import { ownScenes } from '../../eval/shot-scene';
import { OperatorError } from '../../operators/context';
import { setSelection, vec3 } from '../../operators/helpers';
import { defineOperator, type OperatorRegistry } from '../../operators/registry';
import { DeskScene } from '../../desk/layout';
import { requireCharacter } from '../../character/character';
import { CHARACTER_PRESETS, CHARACTER_PRESET_NAMES } from '../../character/presets';
import { randomCharacterSpec } from '../../character/random';
import type { CharacterSpec } from '../../character/spec';
import { HABIT_STYLES } from '../../character/habit-spec';
import { dice } from '../../desk/characters/gait-styles';
import { HUMAN_CLIPS, libraryClip } from '../../clips/library';
import { hash01, streamKey } from '../../instancing/random';
import { stableStringify } from '../../util/json';
import { coverMap, smoothCoverAt } from '../cover';
import { homeOf, keepToScenes, moveHome, sceneField, scenesNamed, setAround, setField } from '../home';
import { ARRANGEMENTS, arrange, headingTo, standMesh, type Arrangement } from './arrange';
import { crowdBody, type LoopWish, type MadeBody } from './body';
import { CREATURES, CREATURE_NAMES, type CreatureName } from './creatures';
import {
  crowdBodyOf,
  crowdOf,
  type CrowdAct,
  type CrowdData,
  type CrowdFlock,
  type CrowdStanding,
  type CrowdWalking,
} from './data';
import { Way, crowdLanes } from './place';

/*
 * fx.crowd: people on a square, in the rows of a theatre, on their way through a street; birds, fish and
 * butterflies. The bodies are made here once (body.ts, creatures.ts) and kept as hidden meshes; who is where
 * at a frame is worked out when it is drawn (place.ts, evaluate.ts).
 */

/** What people of a crowd do, in words: each does one of these clips of the library. */
export const CROWD_DOES = {
  STAND: ['idle', 'look_around', 'idle_shift', 'listen'],
  TALK: ['talk', 'listen', 'talk_excited', 'idle'],
  LISTEN: ['listen', 'idle'],
  CHEER: ['cheer', 'clap', 'cheer', 'wave'],
  CLAP: ['clap'],
  WAVE: ['wave'],
  LAUGH: ['laugh'],
  DANCE: ['dance', 'dance_twist'],
  SCARED: ['scared'],
  BOW: ['bow'],
  SHIVER: ['shiver'],
} as const;
type Doing = keyof typeof CROWD_DOES;

const COLLECTION = 'Crowd Bodies';
/** Custom properties: what a body was made from, and which stand belongs to a crowd. */
const MADE_FROM = 'crowd_body';
const STAND_OF = 'crowd_stand';

/** (A drunk goes no two steps alike, and the bodies of a crowd go round one.) */
const CROWD_STYLES = HABIT_STYLES.filter((s) => s !== 'drunk');

const actField = z.object({
  frame: z.number().min(-1e6).max(1e6).describe('Frame from which on they do it'),
  do: z
    .string()
    .min(1)
    .max(60)
    .describe(
      `What: ${Object.keys(CROWD_DOES).join(', ')}, or a clip of the library that begins and ends standing ` +
        '(action.library)',
    ),
  spread: z
    .number()
    .min(0)
    .max(2000)
    .optional()
    .describe('Frames until the last of them has begun (default 24)'),
  from: vec3
    .optional()
    .describe('A wave: it runs through the crowd from this place on, those nearest first (world metres)'),
  speed: z.number().min(0.1).max(500).optional().describe('How fast the wave runs (m/s, default 8)'),
});

const fields = {
  kind: z
    .enum(['PEOPLE', 'CHILDREN', ...CREATURE_NAMES])
    .optional()
    .describe('Who: people of all ages (default), children, or animals that fly or swim together'),
  characters: z
    .array(z.string().min(1).max(100))
    .min(1)
    .max(12)
    .optional()
    .describe(
      'Instead of people by chance, copies of these: characters of the project or presets of character.create ' +
        '("knight"); they keep their own clothes unless `colors` are given',
    ),
  count: z.number().int().min(1).max(2000).optional().describe('How many (default 40, animals 60)'),
  variants: z
    .number()
    .int()
    .min(1)
    .max(12)
    .optional()
    .describe('Different people it is made of (default 6); each also comes in five dresses and many sizes'),
  at: vec3
    .optional()
    .describe('Middle of the place they stand on, of the front row, or of the round animals fly (world)'),
  size: z
    .tuple([z.number().min(0.1).max(2000), z.number().min(0.1).max(2000)])
    .optional()
    .describe(
      'Width and depth of the place (m; default by their number). RING: the free space inside. ROWS: the width ' +
        'counts. Animals without a path: the round they make',
    ),
  arrange: z
    .enum(ARRANGEMENTS)
    .optional()
    .describe(
      'SCATTER (default): anywhere on the place. GROUPS: twos, threes and fours that face each other. ROWS: a ' +
        'choir, a parade, an audience. RING: round something, looking at it',
    ),
  face: z
    .union([vec3, z.string().min(1).max(200)])
    .optional()
    .describe('Place or object all of them look towards; left out: at will, rows along -Y, a ring inwards'),
  gap: z.number().min(0.3).max(50).optional().describe('Least distance between two people (m, default 0.75)'),
  rows: z.number().int().min(1).max(60).optional().describe('ROWS: how many (default by their number)'),
  rise: z
    .number()
    .min(0)
    .max(2)
    .optional()
    .describe(
      'ROWS: how much higher each row is than the one before it (m, default 0; seated on a stand 0.35)',
    ),
  seated: z
    .boolean()
    .optional()
    .describe('ROWS or `places`: they sit; what they do moves the upper body alone'),
  stand: z
    .boolean()
    .optional()
    .describe('ROWS: makes the steps they stand on and the benches they sit on (default: when rows rise)'),
  places: z
    .array(z.array(z.number().finite()).min(3).max(4))
    .min(1)
    .max(2000)
    .optional()
    .describe(
      'Instead of a place: [x, y, z] or [x, y, z, degrees] for each (chairs, windows). z is the floor under the ' +
        'feet, seats are 0.44 m over it; 0 degrees looks along -Y, 90 along +X',
    ),
  path: z
    .array(vec3)
    .min(2)
    .max(200)
    .optional()
    .describe('People walk along it, animals fly or swim along it: places in the world, joined by a curve'),
  closed: z.boolean().optional().describe('The path leads back to its beginning'),
  width: z
    .number()
    .min(0.5)
    .max(200)
    .optional()
    .describe('Width of the street people walk on (m, default 3)'),
  speed: z
    .number()
    .min(0.05)
    .max(60)
    .optional()
    .describe('Metres a second (default people 1.25, up to 2.2; animals as is their kind)'),
  styles: z
    .array(z.enum(['plain', ...CROWD_STYLES]))
    .min(1)
    .max(24)
    .optional()
    .describe(
      `People: the ways they walk and stand, dealt out among the different ones by the seed: plain, ${CROWD_STYLES.join(', ')}; ` +
        'the same one twice comes twice as often (left out: by age and build)',
    ),
  against: z
    .number()
    .min(0)
    .max(1)
    .optional()
    .describe('Share of the walkers that come the other way (default 0.4)'),
  frame: z
    .number()
    .min(-1e6)
    .max(1e6)
    .optional()
    .describe('Animals on an open path: the frame the first are at its beginning (default the current one)'),
  spread: z
    .number()
    .min(0.1)
    .max(20)
    .optional()
    .describe('Animals: how loose the flock is (1: as is their kind)'),
  shape: z
    .enum(['BALL', 'V', 'LOOSE'])
    .optional()
    .describe('Animals: a cloud, two lines behind a leader, or each on a way of its own (default by kind)'),
  acts: z
    .array(actField)
    .min(1)
    .max(24)
    .optional()
    .describe(
      'What standing or seated people do from which frame on (default: they stand about; GROUPS talk)',
    ),
  clear: z
    .array(
      z.object({
        at: vec3.optional().describe('A place in the world'),
        object: z
          .string()
          .min(1)
          .max(200)
          .optional()
          .describe('An object or character, as it is at `clear_frame`'),
        radius: z.number().min(0.1).max(200).default(1).describe('Metres kept free round it'),
      }),
    )
    .max(50)
    .optional()
    .describe('Places kept free: round the leading characters, before a door'),
  clear_frame: z
    .number()
    .min(-1e6)
    .max(1e6)
    .optional()
    .describe(
      'Frame at which the objects of `clear`, `face` and the ground are looked at (default the current one)',
    ),
  ground: z
    .string()
    .min(1)
    .max(200)
    .optional()
    .describe('Mesh they stand on; left out: the ground of the set, else the height given'),
  colors: z
    .array(z.tuple([z.number().min(0).max(1), z.number().min(0).max(1), z.number().min(0).max(1)]))
    .min(1)
    .max(8)
    .optional()
    .describe('Colours of their tops (scene-linear rgb): the scarves of a team, uniforms; left out: mixed'),
  scale: z
    .tuple([z.number().min(0.05).max(50), z.number().min(0.05).max(50)])
    .optional()
    .describe('Sizes from … to (default people 0.94 to 1.06, animals 0.85 to 1.15)'),
  detail: z
    .number()
    .min(0.4)
    .max(4)
    .optional()
    .describe('Fineness of the bodies (default 1: good from 5 m on; 2.5 for people beside the leading ones)'),
  seed: z.number().int().min(-1e9).max(1e9).optional().describe('Another seed, other people'),
};
type Asked = z.infer<z.ZodObject<typeof fields>>;

const round = (v: number, d = 4): number => Math.round(v * 10 ** d) / 10 ** d;
const isCreature = (k: string): k is CreatureName => k in CREATURES;

const wrong = (text: string) => new OperatorError(text, 'INVALID_PARAMS');

// ---------------------------------------------------------------------------------- bodies

interface Wanted {
  /** What it is made from, as it is written on the object. */
  key: string;
  name: string;
  make: () => Pick<MadeBody, 'mesh' | 'body'> & { missing?: string[] };
}

const PEOPLE = [
  'man',
  'woman',
  'woman',
  'man',
  'child',
  'elder',
  'woman',
  'man',
  'child',
  'man',
  'woman',
  'elder',
] as const;
const CHILDREN = ['child', 'child', 'child', 'toddler'] as const;

/** A short name of a long text (FNV-1a, twice). */
function digest(text: string): string {
  let a = 0x811c9dc5;
  let b = 0x1234567;
  for (let i = 0; i < text.length; i++) {
    a = Math.imul(a ^ text.charCodeAt(i), 0x01000193);
    b = Math.imul(b ^ text.charCodeAt(i), 0x5bd1e995) ^ (b >>> 13);
  }
  return (a >>> 0).toString(36) + (b >>> 0).toString(36);
}

function specsOf(doc: SceneDoc, p: Asked, seed: number): { name: string; spec: CharacterSpec }[] {
  if (p.characters)
    return p.characters.map((name) => {
      if (doc.resolveObject(name)) return { name, spec: requireCharacter(doc, name).spec };
      const preset = CHARACTER_PRESETS[name as keyof typeof CHARACTER_PRESETS];
      if (!preset)
        throw new OperatorError(
          `There is no character '${name}' (presets: ${CHARACTER_PRESET_NAMES.join(', ')})`,
          'NOT_FOUND',
        );
      return { name: preset.label, spec: preset.spec };
    });
  const kinds = p.kind === 'CHILDREN' ? CHILDREN : PEOPLE;
  return Array.from({ length: Math.min(p.variants ?? 6, p.count ?? 40) }, (_, i) => {
    const who = kinds[i % kinds.length];
    const spec = randomCharacterSpec(streamKey(seed, 0xb0d7 + i), who);
    if (!p.styles) return { name: who, spec };
    const style = p.styles[(i + Math.floor(dice(seed, 77) * p.styles.length)) % p.styles.length];
    const amount = style === 'plain' ? 0 : Math.round(100 * (0.65 + 0.4 * dice(seed, 78 + i))) / 100;
    return { name: who, spec: { ...spec, habit: { ...(style !== 'plain' && { walk: style }), amount } } };
  });
}

function wantedBodies(doc: SceneDoc, p: Asked, loops: LoopWish[], seed: number): Wanted[] {
  const kind = p.kind ?? 'PEOPLE';
  if (isCreature(kind) && !p.characters) {
    const made = CREATURES[kind].make();
    return made.map((m, i) => ({ key: `${kind} ${i}`, name: kind.toLowerCase(), make: () => m }));
  }
  const detail = p.detail ?? 1;
  return specsOf(doc, p, seed).map(({ name, spec }) => ({
    key: digest(stableStringify([spec, loops, detail, 2])),
    name,
    make: () => crowdBody(spec, loops, detail),
  }));
}

function bodyMaterials(doc: SceneDoc, animal: boolean): string[] {
  const looks: [string, Partial<MaterialData>][] = animal
    ? [
        ['Crowd Skin', { roughness: 0.55 }],
        ['Crowd Cloth', { roughness: 0.7 }],
        ['Crowd Shine', { roughness: 0.3 }],
      ]
    : [
        [
          'Crowd Skin',
          {
            roughness: 0.55,
            subsurface_weight: 0.4,
            subsurface_radius: 0.009,
            subsurface_color: [1, 0.44, 0.3],
          },
        ],
        ['Crowd Cloth', { roughness: 0.85, sheen_weight: 0.2 }],
        ['Crowd Shine', { roughness: 0.45, strand_shine: 0.4 }],
      ];
  return looks.map(([name, look]) =>
    doc.addMaterial({ name, base_color: [1, 1, 1, 1], metallic: 0, ...look }),
  );
}

/** The bodies as hidden objects: those there already are taken again. */
function placeBodies(
  doc: SceneDoc,
  wanted: readonly Wanted[],
  animal: boolean,
): { ids: string[]; missing: string[] } {
  const known = new Map<string, string>();
  let materials: string[] | null = null;
  for (const o of doc.listObjects()) {
    const key = o.custom_props[MADE_FROM];
    if (typeof key !== 'string' || !crowdBodyOf(o)) continue;
    known.set(key, o.id);
    if (key.includes(' ') === animal) materials ??= o.material_slots as string[];
  }
  const missing = new Set<string>();
  const ids = wanted.map((w) => {
    const old = known.get(w.key);
    if (old) return old;
    const { mesh, body, missing: lost } = w.make();
    lost?.forEach((x) => missing.add(x));
    materials ??= bodyMaterials(doc, animal);
    const collection =
      doc.listCollections().find((c) => c.name === COLLECTION)?.id ?? doc.addCollection({ name: COLLECTION });
    const id = doc.addObject({
      type: 'MESH',
      name: `Crowd ${w.name}`,
      data: doc.addMesh(`Crowd ${w.name}`, mesh),
      material_slots: [...materials],
      collection,
      hide_viewport: true,
      hide_render: true,
      crowd: body as unknown as Record<string, unknown>,
      custom_props: { [MADE_FROM]: w.key },
    });
    known.set(w.key, id);
    return id;
  });
  return { ids, missing: [...missing] };
}

/** Removes the bodies no crowd is made of any more. */
function clearBodies(doc: SceneDoc): number {
  const all = doc.listObjects();
  const used = new Set(all.flatMap((o) => crowdOf(o)?.bodies ?? []));
  const gone = all.filter((o) => crowdBodyOf(o) && !used.has(o.id)).map((o) => o.id);
  if (gone.length) doc.removeObjects(gone);
  const home = doc.listCollections().find((c) => c.name === COLLECTION);
  if (home && !doc.listObjects().some((o) => o.collection === home.id)) doc.removeCollection(home.id);
  return gone.length;
}

const standOf = (doc: SceneDoc, id: string): ObjectData | undefined =>
  doc.listObjects().find((o) => o.custom_props[STAND_OF] === id);

/** Removes a crowd with its stand and the bodies nobody else is made of. */
export function removeCrowd(doc: SceneDoc, id: string): number {
  if (!crowdOf(doc.getObject(id))) return 0;
  const stand = standOf(doc, id);
  doc.removeObjects([id, ...(stand ? [stand.id] : [])]);
  return 1 + (stand ? 1 : 0) + clearBodies(doc);
}

// ---------------------------------------------------------------------------------- what they do

/** The clips a wish means, each checked: a crowd does it over and over where it stands. */
function clipsOf(what: string): readonly string[] {
  const word = CROWD_DOES[what.toUpperCase() as Doing] as readonly string[] | undefined;
  if (word) return word;
  const clip = libraryClip(what);
  const fits = (c: (typeof HUMAN_CLIPS)[number]) =>
    !c.travel && (c.from ?? 'stand') === 'stand' && (c.to ?? 'stand') === 'stand';
  if (clip && fits(clip)) return [clip.id];
  throw wrong(
    clip
      ? `'${what}' does not end where it begins, standing: a crowd cannot do it over and over`
      : `A crowd cannot do '${what}': ${Object.keys(CROWD_DOES).join(', ')} or a clip (${HUMAN_CLIPS.filter(
          fits,
        )
          .map((c) => c.id)
          .join(', ')})`,
  );
}

function actsOf(p: Asked, start: number): { acts: CrowdAct[]; loops: LoopWish[] } {
  const seated = !!p.seated;
  const first = p.arrange === 'GROUPS' ? 'TALK' : 'STAND';
  const list = [...(p.acts ?? [])].sort((a, b) => a.frame - b.frame);
  // before the first thing asked for, they stand about
  if (!list.length || list[0].frame > start)
    list.unshift({ frame: Math.min(start, list[0]?.frame ?? start), do: first });
  const loops = new Map<string, LoopWish>();
  const acts = list.map((a, i): CrowdAct => {
    const clips = seated && a.do.toUpperCase() === 'STAND' ? ['sit_idle'] : clipsOf(a.do);
    const names = clips.map((clip) => {
      const name = seated ? `seated ${clip}` : clip;
      loops.set(name, { name, clip, ...(seated && { seated }) });
      return name;
    });
    return {
      frame: a.frame,
      loops: names,
      spread: a.spread ?? (i && !a.from ? 24 : a.from ? 4 : 0),
      ...(a.from && { from: a.from as Vec3, speed: a.speed ?? 8 }),
    };
  });
  return { acts, loops: [...loops.values()] };
}

// ---------------------------------------------------------------------------------- where they are

/** The ground under a crowd. */
interface Ground {
  at: (x: number, y: number, z: number) => number;
  free: (x: number, y: number, z: number) => boolean;
}

function groundOf(doc: SceneDoc, p: Asked, frame: number, set: string | null): Ground {
  if (p.ground) {
    const o = doc.resolveObject(p.ground);
    if (!o) throw new OperatorError(`There is no object '${p.ground}'`, 'NOT_FOUND');
    const e = new SceneEvaluator(doc).evaluate(frame, { forRender: true }).byId.get(o.id);
    const map = e?.mesh ? coverMap([{ mesh: e.mesh, matrix: e.worldMatrix }]) : null;
    if (!map) throw wrong(`'${o.name}' has no surface to stand on`);
    const height = (x: number, y: number): number | null => {
      const h = smoothCoverAt(map, x, y);
      return Number.isFinite(h) ? h : null;
    };
    return { at: (x, y, z) => height(x, y) ?? z, free: (x, y) => height(x, y) !== null };
  }
  const space = set ? new DeskScene(doc).setSpace(frame, [set]) : null;
  if (!space) return { at: (_x, _y, z) => z, free: () => true };
  const at = (x: number, y: number, z: number) => space.footing(x, y, z) ?? space.groundAt(x, y) ?? z;
  return {
    at,
    free: (x, y, z) => {
      const foot = space.footing(x, y, z) ?? space.groundAt(x, y);
      return foot !== null && !space.bodyIn([x, y, foot], 1.7, 0.3);
    },
  };
}

/** Points of a curve through `p`, at steps of about half a metre (more on a long way). */
function resampled(p: readonly Vec3[], closed: boolean, ground: Ground | null): number[] {
  const legs = closed ? p.length : p.length - 1;
  const fine: Vec3[] = [];
  for (let i = 0; i < legs; i++) {
    const q = (k: number): Vec3 =>
      closed ? p[(k + p.length) % p.length] : p[Math.max(0, Math.min(p.length - 1, k))];
    const [a, b, c, d] = [q(i - 1), q(i), q(i + 1), q(i + 2)];
    // centripetal: no loops where points lie close together
    const t1 = Math.max(1e-3, Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]) ** 0.5);
    const t2 = Math.max(1e-3, Math.hypot(c[0] - b[0], c[1] - b[1], c[2] - b[2]) ** 0.5);
    const t3 = Math.max(1e-3, Math.hypot(d[0] - c[0], d[1] - c[1], d[2] - c[2]) ** 0.5);
    for (let k = 0; k < 24; k++) {
      const u = k / 24;
      fine.push(
        [0, 1, 2].map((e) => {
          const m1 =
            i || closed ? ((b[e] - a[e]) / t1 - (c[e] - a[e]) / (t1 + t2)) * t2 + c[e] - b[e] : c[e] - b[e];
          const m2 =
            i < legs - 1 || closed
              ? ((c[e] - b[e]) / t2 - (d[e] - b[e]) / (t2 + t3) + (d[e] - c[e]) / t3) * t2
              : c[e] - b[e];
          const uu = u * u;
          const uuu = uu * u;
          return (
            (2 * uuu - 3 * uu + 1) * b[e] +
            (uuu - 2 * uu + u) * m1 +
            (3 * uu - 2 * uuu) * c[e] +
            (uuu - uu) * m2
          );
        }) as Vec3,
      );
    }
  }
  fine.push([...(closed ? p[0] : p[p.length - 1])]);
  const to = [0];
  for (let i = 1; i < fine.length; i++)
    to.push(to[i - 1] + Math.hypot(...[0, 1, 2].map((e) => fine[i][e] - fine[i - 1][e])));
  const whole = to[to.length - 1];
  if (!(whole > 0.5)) throw wrong('The path is shorter than half a metre');
  const n = Math.max(4, Math.min(1500, Math.ceil(whole / 0.5)));
  const out: number[] = [];
  let k = 0;
  for (let i = 0; i < (closed ? n : n + 1); i++) {
    const s = (whole * i) / n;
    while (k < to.length - 2 && to[k + 1] < s) k++;
    const u = (s - to[k]) / Math.max(1e-9, to[k + 1] - to[k]);
    const v = [0, 1, 2].map((e) => fine[k][e] + (fine[k + 1][e] - fine[k][e]) * Math.min(1, u));
    if (ground) v[2] = ground.at(v[0], v[1], v[2]);
    out.push(...v);
  }
  return out;
}

/** The round animals make when no path is given: an uneven ring that rises and falls. */
function roundOf(at: Vec3, rx: number, ry: number, high: number, seed: number): Vec3[] {
  const key = streamKey(seed, 0x6a7);
  return Array.from({ length: 8 }, (_, i) => {
    const a = (i / 8) * 2 * Math.PI;
    const r = 0.85 + 0.3 * hash01(key, i, 0);
    return [
      at[0] + Math.cos(a) * rx * r,
      at[1] + Math.sin(a) * ry * r,
      at[2] + high * (hash01(key, i, 1) - 0.5) * 2,
    ];
  });
}

const placeOf = (doc: SceneDoc, ref: string, frame: number): Vec3 => {
  const o = doc.resolveObject(ref);
  if (!o) throw new OperatorError(`There is no object '${ref}'`, 'NOT_FOUND');
  const m = new FrameState(doc, frame).world(o.id);
  if (!m) throw new OperatorError(`'${o.name}' has no place at frame ${frame}`, 'FAILED');
  return [m[12], m[13], m[14]];
};

/** Middle of the crowd in the world: where its empty stands. */
function middleOf(p: Asked): Vec3 {
  if (p.path) return [...(p.path[0] as Vec3)];
  if (p.places) {
    const n = p.places.length;
    return [0, 1, 2].map((a) => p.places!.reduce((s, q) => s + q[a], 0) / n) as Vec3;
  }
  return [...((p.at ?? [0, 0, 0]) as Vec3)];
}

function flockOf(p: Asked, kind: CreatureName, count: number, seed: number, frame: number): CrowdFlock {
  const c = CREATURES[kind];
  const speed = p.speed ?? c.speed;
  const shape = p.shape ?? c.shape;
  const at = middleOf(p);
  const wide = p.size ? p.size[0] / 2 : Math.max(speed * 2.4, 1.2);
  const deep = p.size ? p.size[1] / 2 : wide * 0.8;
  const closed = !p.path || !!p.closed;
  const points = p.path ? (p.path as Vec3[]) : roundOf(at, wide, deep, Math.min(wide * 0.12, 2.5), seed);
  const k = (shape === 'V' ? Math.sqrt(count) : Math.cbrt(count)) * (p.spread ?? 1);
  return {
    form: 'FLOCK',
    way: resampled(points, closed, null),
    closed,
    speed,
    start: p.frame ?? frame,
    shape,
    spread: c.room.map((r) => round(r * k, 3)) as Vec3,
    wander: c.wander * (p.spread ?? 1),
    rate: c.rate * (speed / c.speed) ** 0.5,
    glide: c.glide,
    bank: c.bank,
    steep: c.steep,
  };
}

function standingOf(
  p: Asked,
  o: {
    count: number;
    seed: number;
    ground: Ground;
    clear: { at: Vec3; radius: number }[];
    look: Vec3 | null;
  },
): {
  places: number[];
  stand: { width: number; rows: number; rise: number; depth: number; seated: boolean } | null;
} {
  const { count, seed, ground, clear, look } = o;
  const key = streamKey(seed, 0xf1);
  const turn = (x: number, y: number, own: number | null, i: number): number => {
    if (look) return headingTo(look[0] - x, look[1] - y) + (hash01(key, i, 1) - 0.5) * 0.35;
    return own ?? hash01(key, i, 2) * 2 * Math.PI;
  };
  const kept = (x: number, y: number) => clear.every((c) => Math.hypot(c.at[0] - x, c.at[1] - y) >= c.radius);
  if (p.places) {
    const places = p.places.flatMap((q, i) => {
      if (!kept(q[0], q[1])) return [];
      const own = q[3] === undefined ? (look ? null : 0) : (q[3] * Math.PI) / 180;
      return [q[0], q[1], q[2], q[3] === undefined ? turn(q[0], q[1], own, i) : own!];
    });
    return { places, stand: null };
  }
  const how: Arrangement = p.arrange ?? 'SCATTER';
  const at = middleOf(p);
  const seated = !!p.seated;
  const side = Math.sqrt(count * (how === 'GROUPS' ? 4 : 1.8));
  const lines = p.rows ?? Math.max(1, Math.round(Math.sqrt(count / 3)));
  const across = Math.ceil(count / lines);
  const size =
    p.size ??
    (how === 'ROWS' ? [across * (seated ? 0.62 : 0.72), 1] : how === 'RING' ? [5, 5] : [side * 1.25, side]);
  const stand = p.stand ?? (how === 'ROWS' && (p.rise ?? 0) > 0);
  const rise = p.rise ?? (stand && seated ? 0.35 : 0);
  const depth =
    how === 'ROWS' && p.size && p.size[1] > lines * 0.6 ? p.size[1] / lines : seated ? 0.95 : 0.85;
  // rows look at what they are to look at as a block, and each a little more
  const block = how === 'ROWS' && look ? headingTo(look[0] - at[0], look[1] - at[1]) : 0;
  const [c, s] = [Math.cos(block), Math.sin(block)];
  const world = (x: number, y: number): [number, number] => [at[0] + x * c - y * s, at[1] + x * s + y * c];
  const spots = arrange(how, {
    count,
    size: [size[0], size[1]],
    gap: p.gap ?? (how === 'ROWS' ? 0.55 : 0.75),
    seed,
    rows: lines,
    rise,
    depth,
    free: (x, y) => {
      const [X, Y] = world(x, y);
      return kept(X, Y) && (stand || ground.free(X, Y, at[2]));
    },
  });
  const floor = stand ? ground.at(at[0], at[1], at[2]) : 0;
  const places = spots.flatMap((q, i) => {
    const [x, y] = world(q.x, q.y);
    const z = (stand ? floor : ground.at(x, y, at[2])) + q.z;
    const heading =
      how === 'ROWS'
        ? block + (q.heading ?? 0)
        : how === 'SCATTER'
          ? turn(x, y, null, i)
          : (q.heading ?? turn(x, y, null, i));
    return [x, y, z, heading];
  });
  return { places, stand: stand ? { width: size[0], rows: lines, rise, depth, seated } : null };
}

/** Where a crowd is in its own space, whose origin is `at` in the world. */
function shifted(places: number[], step: number, at: Vec3): number[] {
  return places.map((v, i) => round(i % step < 3 ? v - at[i % step] : v));
}

// ---------------------------------------------------------------------------------- telling

export function describeCrowd(doc: SceneDoc, o: ObjectData) {
  const c = crowdOf(o)!;
  const m = c.move;
  const at = doc.worldMatrix(o.id);
  const asked = (c.asked ?? {}) as Asked;
  const n = m.form === 'STANDING' ? m.places.length / 4 : c.count;
  const p = m.form === 'STANDING' ? m.places : m.way;
  const step = m.form === 'STANDING' ? 4 : 3;
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  const wide = m.form === 'STANDING' ? 0.4 : m.form === 'WALKING' ? m.width / 2 : Math.max(...m.spread);
  for (let i = 0; i < p.length; i++) {
    const a = i % step;
    if (a > 2) continue;
    min[a] = Math.min(min[a], p[i] + at[12 + a] - (a < 2 || m.form === 'FLOCK' ? wide : 0));
    max[a] = Math.max(max[a], p[i] + at[12 + a] + (a < 2 || m.form === 'FLOCK' ? wide : 1.8));
  }
  const set = setAround(doc, o.collection);
  const bodies = c.bodies.flatMap((id) => doc.getObject(id) ?? []);
  return {
    crowd: o.id,
    name: o.name,
    kind: asked.characters ? 'CHARACTERS' : (asked.kind ?? 'PEOPLE'),
    does:
      m.form === 'STANDING' ? (asked.seated ? 'SITS' : 'STANDS') : m.form === 'WALKING' ? 'WALKS' : 'FLIES',
    count: n,
    set: set && (doc.getCollection(set)?.name ?? null),
    ...(ownScenes(o) && { scenes: ownScenes(o) }),
    bodies: bodies.map((b) => ({
      name: b.name,
      height: round(crowdBodyOf(b)?.height ?? 0, 2),
      faces: (b.data && doc.getMesh(b.data)?.faces.length) ?? 0,
    })),
    box: { min: min.map((v) => round(v, 2)), max: max.map((v) => round(v, 2)) },
    ...(m.form === 'STANDING' && {
      acts: m.acts.map((a) => ({ frame: a.frame, loops: a.loops, begun_by: a.frame + a.spread })),
    }),
    ...(m.form !== 'STANDING' && {
      way_m: round(new Way(m.way, m.closed).length, 1),
      speed: m.speed,
      closed: m.closed,
    }),
    ...(m.form === 'FLOCK' &&
      !m.closed && {
        frames: [
          m.start,
          Math.round(
            m.start +
              ((new Way(m.way, false).length + 2 * m.spread[1]) / m.speed) * (doc.getScene().fps || 24),
          ),
        ],
      }),
  };
}

// ---------------------------------------------------------------------------------- the operator

export function registerCrowdOperator(reg: OperatorRegistry): void {
  reg.register(
    defineOperator({
      id: 'fx.crowd',
      label: 'Crowd or Flock',
      description:
        'Many people or animals at the price of a few: people on a square (`at`, `size`), in talking groups, in the ' +
        'rows of a theatre or a stadium (`arrange: ROWS, seated, rise`), round something (RING), or walking along a ' +
        'street (`path`, `width`); gulls, crows, pigeons, songbirds, geese, bats, fish and butterflies that fly ' +
        'along a `path` or in a round about `at`. `acts` says what people do from which frame on (cheer, clap, be ' +
        'scared …), also as a wave that runs through them. They stand on the ground of the set and out of its ' +
        'walls. For people seen from about 5 m on; who is nearer or matters is a character. With `crowd` it ' +
        'changes one: what is not given stays as it was asked for. fx.remove takes it away.',
      category: 'Effects',
      redoable: true,
      schema: z.object({
        crowd: z.string().optional().describe('A crowd to change (id or name)'),
        name: z.string().min(1).max(100).optional().describe('Name of the crowd'),
        ...fields,
        set: setField,
        scene: sceneField,
      }),
      execute(ctx, p) {
        const { doc } = ctx;
        const { crowd, name, set, scene, ...given } = p;
        const scenes = scenesNamed(doc, scene);
        const old = crowd ? doc.resolveObject(crowd) : null;
        const was = crowdOf(old);
        if (crowd && !was) {
          const names = doc.listObjects().filter((o) => crowdOf(o));
          throw new OperatorError(
            `There is no crowd '${crowd}' (crowds: ${names.map((o) => `'${o.name}'`).join(', ') || 'none'})`,
            'NOT_FOUND',
          );
        }
        const asked: Asked = { ...(was?.asked as Asked | undefined) };
        // one way of being somewhere takes the place of another
        if (given.path) for (const k of ['at', 'size', 'places', 'arrange'] as const) delete asked[k];
        if (given.places) for (const k of ['at', 'size', 'path', 'arrange'] as const) delete asked[k];
        if (given.at) for (const k of ['path', 'places'] as const) delete asked[k];
        Object.assign(asked, Object.fromEntries(Object.entries(given).filter(([, v]) => v !== undefined)));

        const kind = asked.characters ? 'PEOPLE' : (asked.kind ?? 'PEOPLE');
        const animal = isCreature(kind);
        const walks = !animal && !!asked.path;
        if (!asked.path && !asked.places && !asked.at)
          throw wrong('Say where: `at` (with `size`), `path` or `places`');
        if (walks && asked.acts)
          throw wrong('People on a `path` walk: `acts` are for those who stand or sit');
        if (asked.styles && (animal || asked.characters))
          throw wrong('`styles` are for people left to chance: a character has its own `habit`');
        if (animal && (asked.acts || asked.seated || asked.places))
          throw wrong('`acts`, `seated` and `places` are for people');
        if (asked.seated && walks) throw wrong('Who walks along a `path` cannot be `seated`');
        if (asked.seated && !asked.places && asked.arrange !== 'ROWS')
          throw wrong('Seated people need `arrange: ROWS` or `places` (chairs)');
        const now = Math.round(ctx.state.frame);
        const seed = asked.seed ?? 1;
        const count = asked.places ? asked.places.length : (asked.count ?? (animal ? 60 : 40));
        const warnings: string[] = [];
        const at = middleOf(asked);
        const home =
          old && set === undefined
            ? null
            : homeOf(doc, set, { at, frame: asked.frame ?? asked.acts?.[0]?.frame ?? now, scenes });
        const collection = home ? home.collection : old!.collection;
        warnings.push(...(home?.warnings ?? []));

        const looked = asked.clear_frame ?? now;
        const setId = collection ? setAround(doc, collection) : null;
        const ground = animal ? null : groundOf(doc, asked, looked, setId);
        const start = Math.min(doc.getScene().frame_start, asked.acts?.[0]?.frame ?? Infinity);
        let move: CrowdData['move'];
        let loops: LoopWish[] = [];
        let stand: ReturnType<typeof standingOf>['stand'] = null;
        if (isCreature(kind)) {
          const f = flockOf(asked, kind, count, seed, now);
          move = { ...f, way: shifted(f.way, 3, at) };
        } else if (walks) {
          const speed = asked.speed ?? 1.25;
          if (speed > 2.2) throw wrong('People walk at up to 2.2 m/s: a crowd that runs is not there');
          loops = [{ name: 'walk', walk: speed }];
          const way = resampled(asked.path as Vec3[], !!asked.closed, ground);
          const w: CrowdWalking = {
            form: 'WALKING',
            way: shifted(way, 3, at),
            closed: !!asked.closed,
            width: asked.width ?? 3,
            speed,
            loop: 'walk',
            against: asked.against ?? 0.4,
          };
          const { lanes, gap } = crowdLanes(w, count, new Way(w.way, w.closed).length);
          if (gap < 0.8)
            warnings.push(
              `They walk ${round(gap, 2)} m behind each other in ${lanes} lanes and run into one another: ` +
                'fewer of them, a wider street or a longer path',
            );
          if (!asked.closed)
            warnings.push(
              'Who comes to an end of the path is at once at the other: keep both ends out of the picture',
            );
          move = w;
        } else {
          const does = actsOf(asked, start);
          loops = does.loops;
          const clear = (asked.clear ?? []).map((c) => {
            if (!c.at && !c.object) throw wrong('Each place in `clear` needs `at` or `object`');
            return { at: c.at ? (c.at as Vec3) : placeOf(doc, c.object!, looked), radius: c.radius };
          });
          const look =
            asked.face === undefined
              ? null
              : typeof asked.face === 'string'
                ? placeOf(doc, asked.face, looked)
                : (asked.face as Vec3);
          const s = standingOf(asked, { count, seed, ground: ground!, clear, look });
          stand = s.stand;
          const found = s.places.length / 4;
          if (!found) throw wrong('There is no room for anybody there: another place, or a larger `size`');
          if (found < count)
            warnings.push(
              `There is room for ${found} of ${count}: a larger \`size\` or a smaller \`gap\` takes more`,
            );
          const acts = does.acts.map((a) =>
            a.from ? { ...a, from: a.from.map((v, i) => round(v - at[i])) as Vec3 } : a,
          );
          move = { form: 'STANDING', places: shifted(s.places, 4, at), acts } satisfies CrowdStanding;
        }

        const { ids, missing } = placeBodies(doc, wantedBodies(doc, asked, loops, seed), animal);
        if (missing.length)
          warnings.push(`Some of them cannot do ${missing.join(', ')}: they do something else`);
        const data: CrowdData = {
          kind: 'CROWD',
          bodies: ids,
          count,
          seed,
          size: asked.scale
            ? [...asked.scale]
            : animal
              ? [0.85, 1.15]
              : asked.characters
                ? [0.97, 1.03]
                : [0.94, 1.06],
          colors: (asked.colors ?? []) as Vec3[],
          ...((asked.characters || animal) && !asked.colors && { same_clothes: true }),
          move,
          asked: asked as Record<string, unknown>,
        };
        const title = animal
          ? kind[0] + kind.slice(1).toLowerCase().replace('_', ' ')
          : asked.characters
            ? `${asked.characters[0]} Crowd`
            : 'Crowd';
        const crowdField = { crowd: data as unknown as Record<string, unknown> };
        let id = old?.id;
        if (!id)
          id = doc.addObject({
            type: 'EMPTY',
            name: name ?? title,
            ...(collection && { collection }),
            location: at,
            empty_display_type: 'SPHERE',
            empty_display_size: 0.3,
            ...crowdField,
          });
        else {
          const again = !!(given.at || given.path || given.places);
          doc.updateObject(id, { ...crowdField, ...(name && { name }), ...(again && { location: at }) });
          if (set !== undefined) moveHome(doc, id, set);
        }
        if (scene !== undefined) keepToScenes(doc, id, scenes);
        const before = standOf(doc, id);
        if (before) doc.removeObjects([before.id]);
        if (stand) {
          const look = data.move as CrowdStanding;
          const mesh = standMesh(stand.width, stand);
          const block = blockTurn(asked, at, doc, looked);
          doc.addObject({
            type: 'MESH',
            name: `${doc.getObject(id)!.name} Stand`,
            data: doc.addMesh('Stand', mesh),
            material_slots: [
              doc.addMaterial({
                name: 'Stand',
                base_color: [0.3, 0.27, 0.24, 1],
                roughness: 0.9,
                metallic: 0,
              }),
              doc.addMaterial({
                name: 'Bench',
                base_color: [0.25, 0.13, 0.06, 1],
                roughness: 0.6,
                metallic: 0,
              }),
            ],
            parent: id,
            collection: doc.getObject(id)!.collection,
            location: [0, 0, round(Math.min(...look.places.filter((_, i) => i % 4 === 2)))],
            rotation_euler: [0, 0, block],
            custom_props: { [STAND_OF]: id },
          });
        }
        if (was) clearBodies(doc);
        setSelection(ctx, [id], id);
        return { ...describeCrowd(doc, doc.getObject(id)!), stand: standOf(doc, id)?.id ?? null, warnings };
      },
    }),
  );
}

function blockTurn(p: Asked, at: Vec3, doc: SceneDoc, frame: number): number {
  if (p.face === undefined) return 0;
  const look = typeof p.face === 'string' ? placeOf(doc, p.face, frame) : (p.face as Vec3);
  return headingTo(look[0] - at[0], look[1] - at[1]);
}
