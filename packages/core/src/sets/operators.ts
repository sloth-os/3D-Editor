import { z } from 'zod';
import type { Vec3 } from '../math/types';
import { cloneJson } from '../util/json';
import { defaultSceneInfo } from '../doc/film-defaults';
import type { SceneDoc } from '../doc/scene-doc';
import type { ObjectData } from '../doc/types';
import { registerSetChanges, setWind } from './change-operators';
import { writeHour } from './light/hours';
import { registerLight } from './light/operators';
import { registerWeather } from './weather';
import { OperatorError, type OperatorContext } from '../operators/context';
import { describeUnknownParams, suggestNames } from '../operators/params-check';
import { defineOperator, type OperatorRegistry } from '../operators/registry';
import { PART_LAMP, pollObjectMode, setSelection, vec3 } from '../operators/helpers';
import { DeskScene } from '../desk/layout';
import { SET_PALETTES, SET_PALETTE_NAMES, hexLinear, makePalette } from './palette';
import { layMissing } from '../paint/lay';
import { filmBreakdown } from '../film/breakdown';
import { lightOfScene, ownWorld } from '../film/scene-set';
import { DRESS_THEMES, applyExtras, livedLayer, skyFor, type SetExtras } from './extras';
import { livedFromWords } from './lived-words';
import { SET_LIGHTS, isDark, type SetLight } from './kinds/light';
import { SEASONS, titleOf } from './planner';
import { LEAF_SEASONS } from '../paint/leaves';
import { SWAY_PROP } from '../instancing/sway';
import { dressPlant, leavesParam, swayOf, tokenOf, usualLeaves } from './leaves';
import { SET_KINDS, planSet } from './plan';
import { countCopies } from './strew';
import { registerStrew } from './strew-operators';
import { ownLine, registerOwnModels, swapLine } from './own-operators';
import { listOwn, OWN, readOwn } from './own';
import { planModels } from './swap';
import type { SetKindDef } from './kinds/define';
import { PROP_CATEGORIES, type SetPropDef } from './props/define';
import { SET_PROPS, buildProp, type BuiltProp } from './props';
import { hangingHeight, nearestWall, propLight } from './props/placing';
import { SET_LAYERS, type SetPlan, type SetSpot } from './types';
import {
  SET_PROPS_KEYS,
  groundHeight,
  listSets,
  objectsOfSet,
  pieceOf,
  readSet,
  skyOfSet,
  entryMaterial,
  writeSet,
  type SetRecord,
} from './write';

/*
 * The operators of the sets: make one, read it back, add single props, list what there is
 * (docs/film-sets.md).
 */

const KIND_IDS = Object.keys(SET_KINDS) as [string, ...string[]];
const PROP_IDS = [...SET_PROPS.keys()] as [string, ...string[]];
const TURN = Math.PI * 2;

/** A parameter of a kind or a prop as the catalogue lists it. */
export interface ParameterInfo {
  type: 'number' | 'integer' | 'boolean' | 'choice' | 'list';
  default?: unknown;
  min?: number;
  max?: number;
  values?: readonly (string | number)[];
  description: string;
}

/** The parameters of a schema whose fields all have defaults. */
function parameters(schema: z.ZodObject<z.ZodRawShape>): Record<string, ParameterInfo> {
  const json = z.toJSONSchema(schema, { io: 'input' }) as {
    properties?: Record<string, Record<string, unknown>>;
  };
  const out: Record<string, ParameterInfo> = {};
  for (const [name, p] of Object.entries(json.properties ?? {})) {
    const values =
      (p.enum as (string | number)[] | undefined) ??
      (p.anyOf as { const?: unknown }[] | undefined)?.map((v) => v.const as number);
    out[name] = {
      type: values
        ? 'choice'
        : p.type === 'array'
          ? 'list'
          : ((p.type as 'number' | 'integer' | 'boolean' | undefined) ?? 'choice'),
      ...(p.default !== undefined ? { default: p.default } : {}),
      ...(typeof p.minimum === 'number' && Math.abs(p.minimum) < 1e9 ? { min: p.minimum } : {}),
      ...(typeof p.maximum === 'number' && Math.abs(p.maximum) < 1e9 ? { max: p.maximum } : {}),
      ...(values ? { values } : {}),
      description: String(p.description ?? ''),
    };
  }
  return out;
}

/** Checks the free-form parameters of a kind or a prop, with the names it knows when one is wrong. */
export function checkSetParams(
  of: string,
  schema: z.ZodObject<z.ZodRawShape>,
  params: Record<string, unknown>,
): Record<string, unknown> {
  const valid = Object.keys(schema.shape);
  const unknown = Object.keys(params).filter((k) => !valid.includes(k));
  const problems = unknown.length
    ? [describeUnknownParams(unknown.map((key) => ({ at: '', key, valid })))]
    : [];
  const known = Object.fromEntries(Object.entries(params).filter(([k]) => valid.includes(k)));
  const res = schema.safeParse(known);
  if (!res.success)
    problems.push(res.error.issues.map((i) => `${i.path.join('.') || of}: ${i.message}`).join('; '));
  if (problems.length)
    throw new OperatorError(`Invalid parameters of ${of}: ${problems.join('. ')}`, 'INVALID_PARAMS');
  return known;
}

/** A set by the id of its collection or its root, or by its name. */
export function findSet(doc: SceneDoc, ref: string): SetRecord {
  const byId = readSet(doc, ref);
  if (byId) return byId;
  const all = listSets(doc);
  const named =
    all.find((s) => s.name === ref) ?? all.find((s) => s.name.toLowerCase() === ref.trim().toLowerCase());
  if (named) return named;
  throw new OperatorError(
    all.length
      ? `There is no set '${ref}'. Sets: ${all.map((s) => `'${s.name}' (${s.collection})`).join(', ')}`
      : `There is no set '${ref}': the project has no sets yet, set.create makes one`,
    'NOT_FOUND',
  );
}

const round = (v: number): number => Math.round(v * 1e3) / 1e3;
const roundAll = (v: readonly number[]): Vec3 => [round(v[0]), round(v[1]), round(v[2])];

/** A place of a set as the operators return it; `on`: the object that carries it. */
function spotInfo(s: SetSpot, carrier: (key: string) => string | undefined) {
  const on = s.on === undefined ? undefined : carrier(s.on);
  return {
    name: s.name,
    at: roundAll(s.at),
    yaw: round(s.yaw),
    ...(s.kind === 'mark' ? { radius: round(s.radius ?? 0) } : {}),
    ...(s.look ? { look: roundAll(s.look) } : {}),
    ...(s.lens ? { lens: s.lens } : {}),
    ...(s.shot ? { shot: s.shot } : {}),
    ...(on ? { on } : {}),
    note: s.note,
  };
}

function spotLists(doc: SceneDoc, set: SetRecord) {
  const carrier = (key: string): string | undefined => pieceOf(doc, set.root, key)?.id;
  const of = (kind: SetSpot['kind']) =>
    set.spots.filter((s) => s.kind === kind).map((s) => spotInfo(s, carrier));
  return { marks: of('mark'), camera_spots: of('camera') };
}

/** The open waters of a set: their planes and levels in the scene. */
function watersOf(doc: SceneDoc, set: SetRecord) {
  const z = doc.worldMatrix(set.root)[14];
  return (set.info.waters ?? []).flatMap((w) => {
    const o = pieceOf(doc, set.root, w.key);
    return o ? [{ object: o.id, name: o.name, level: round(w.level + z) }] : [];
  });
}

const colour = z.string().regex(/^#[0-9a-fA-F]{6}$/, "a colour is written '#rrggbb'");
const sceneNumber = z
  .string()
  .trim()
  .min(1)
  .max(32)
  .regex(/^[^\n]+$/);

const freeParams = z
  .record(
    z.string(),
    z.union([z.number(), z.string(), z.boolean(), z.array(z.number()), z.array(z.string())]),
  )
  .default({});

const windParam = z
  .number()
  .min(0)
  .max(1)
  .optional()
  .describe('How strongly grass, flowers and leaves sway: 0 still air … 1 a storm');

const createSchema = z.object({
  kind: z.enum(KIND_IDS).describe('What place it is; set.catalog lists the kinds with their parameters'),
  variant: z
    .string()
    .max(40)
    .optional()
    .describe('Which version of the kind, e.g. PINE, KITCHEN, WINDMILL; default: its first'),
  seed: z
    .number()
    .int()
    .min(0)
    .max(1_000_000)
    .default(1)
    .describe('Another seed, another place of the same sort; the same seed always gives the same set'),
  size: z.number().min(3).max(200).optional().describe('Width of the playing area (m); default: the kind’s'),
  season: z.enum(SEASONS).optional().describe('What grows and which colours it has'),
  density: z.number().min(0).max(2).optional().describe('How much grows, lies and stands about; 1 is usual'),
  age: z.number().min(0).max(1).optional().describe('0 new and tidy … 1 old, worn, overgrown'),
  mist: z.number().min(0).max(1).optional().describe('0 clear air … 1 thick fog'),
  light: z
    .enum(SET_LIGHTS)
    .optional()
    .describe('The hour or the weather; default: what the heading of `scene` says, else the kind’s'),
  palette: z.enum(SET_PALETTE_NAMES).default('NATURAL').describe('How the colours are graded together'),
  colors: z
    .array(colour)
    .min(1)
    .max(8)
    .optional()
    .describe("Key colours '#rrggbb' that every colour is drawn towards, in place of `palette`"),
  wind: windParam,
  leaves: leavesParam,
  params: freeParams.describe("The kind's own parameters by name (set.catalog {kind} lists them)"),
  name: z
    .string()
    .trim()
    .min(1)
    .max(80)
    .optional()
    .describe('Name of the set; default: its kind and variant'),
  location: vec3.default([0, 0, 0]).describe('Where its middle lies (m)'),
  rotation_z: z.number().min(-TURN).max(TURN).default(0).describe('Turn about the vertical axis (radians)'),
  cameras: z.boolean().default(true).describe('Make a camera at every camera spot'),
  scene: sceneNumber.optional().describe('Number of the script scene that plays in it, e.g. "3"'),
  words: z
    .boolean()
    .default(true)
    .describe(
      'Rooms with `scene`: dress it as the scene says: a messy kitchen, packed boxes, papers on the floor (set.dress)',
    ),
  world: z
    .enum(['AUTO', 'PROJECT', 'SCENE', 'NONE'])
    .default('AUTO')
    .describe(
      'Where its sky, sun and mist go: the project’s world, the script scene’s, or nowhere; AUTO: the scene’s when `scene` is given, else the project’s',
    ),
});

/** Largest playing area, or the refusal in words. */
export function checkSetSize(kind: SetKindDef, size: number | undefined): void {
  if (size === undefined || (size >= kind.size[0] && size <= kind.size[1])) return;
  throw new OperatorError(
    `${kind.id} can be ${kind.size[0]} to ${kind.size[1]} m wide, not ${size}`,
    'INVALID_PARAMS',
  );
}

/**
 * The hour a set is made for: as asked, else as the heading of the scene it is made for says; null where neither
 * says anything, or where the kind has a sky of its own.
 */
function lightFor(
  doc: SceneDoc,
  kind: SetKindDef,
  variant: string,
  p: Pick<z.output<typeof createSchema>, 'light' | 'scene'>,
  own: Readonly<Record<string, unknown>>,
): SetLight | null {
  const given = own.light as SetLight | undefined;
  if (p.light && kind.own_sky)
    throw new OperatorError(
      `${kind.id} ${kind.own_sky.replaceAll('set.update', '`params`')}`,
      'INVALID_PARAMS',
    );
  if (p.light && given && given !== p.light)
    throw new OperatorError(
      `light says ${p.light}, params.light ${given}: give one of them`,
      'INVALID_PARAMS',
    );
  if (p.light ?? given) return p.light ?? given!;
  const scene = p.scene && !kind.own_sky && filmBreakdown(doc).scenes.find((s) => s.number === p.scene);
  if (!scene) return null;
  const usual = kind.schema.parse({ ...kind.variants[variant].params }).light as SetLight | undefined;
  return lightOfScene(scene, usual ?? null);
}

function createSet(ctx: OperatorContext, p: z.output<typeof createSchema>) {
  const kind = SET_KINDS[p.kind];
  const names = Object.keys(kind.variants);
  const variant = p.variant
    ? p.variant
        .trim()
        .toUpperCase()
        .replace(/[\s-]+/g, '_')
    : names[0];
  if (!kind.variants[variant]) {
    const near = suggestNames(variant, names);
    throw new OperatorError(
      `${kind.id} has no variant '${p.variant}'${near.length ? ` (did you mean ${near.join(' or ')}?)` : ''}. Variants: ${names.join(', ')}`,
      'INVALID_PARAMS',
    );
  }
  if (p.season && !kind.seasons.includes(p.season))
    throw new OperatorError(
      `${kind.id} has no ${p.season}; seasons: ${kind.seasons.join(', ')}`,
      'INVALID_PARAMS',
    );
  if (p.world === 'SCENE' && !p.scene)
    throw new OperatorError("world 'SCENE' needs `scene`, the number of the script scene", 'INVALID_PARAMS');
  checkSetSize(kind, p.size);
  const own = checkSetParams(`${kind.id}`, kind.schema, p.params);
  const { doc } = ctx;
  const light = lightFor(doc, kind, variant, p, own);
  // a kind that knows the hours lights its own windows and lamps, over the others another sky is laid
  const byHour = 'light' in kind.schema.shape;
  if (light && byHour) own.light = light;
  if (light && 'evening' in kind.schema.shape && own.evening === undefined) own.evening = isDark(light);

  const planned = planSet({
    kind: kind.id,
    variant,
    seed: p.seed,
    size: p.size,
    season: p.season,
    density: p.density,
    age: p.age,
    mist: p.mist,
    palette: p.colors ?? p.palette,
    leaves: p.leaves ?? usualLeaves(doc),
    params: own,
  });
  const dressed =
    p.scene && p.words && kind.id === 'INTERIOR' ? livedFromWords(sceneWords(doc, p.scene), variant) : [];
  const extras: SetExtras = {
    ...(light && !byHour && (p.light || light !== 'DAY')
      ? { sky: skyFor(light, planned.size[0], { mist: p.mist }) }
      : {}),
    ...(dressed.length ? { dress: dressed.map((q) => livedLayer(q, p.seed)) } : {}),
  };
  const plan: SetPlan = applyExtras(planned, extras, planModels(doc, extras));

  const name = p.name ?? freeName(doc, kind.id === 'INTERIOR' ? titleOf(variant.toLowerCase()) : kind.name);
  const made = writeSet(doc, plan, {
    name,
    location: [...p.location] as Vec3,
    yaw: p.rotation_z,
    cameras: p.cameras,
    extras,
  });
  setWind(doc, made.root, p.wind ?? (light === 'STORM' ? 0.9 : 0.3));

  const film = doc.getFilm();
  const target = p.world === 'AUTO' ? (p.scene ? 'SCENE' : 'PROJECT') : p.world;
  const record = readSet(doc, made.collection)!;
  const world = skyOfSet(doc, record) ?? {};
  if (target === 'PROJECT') doc.updateWorld(world);
  if (p.scene) writeHour(doc, { scene: p.scene }, null, null);
  const was = p.scene ? (doc.getFilm().scenes[p.scene] ?? defaultSceneInfo()) : null;
  const scenes = was
    ? {
        ...doc.getFilm().scenes,
        [p.scene!]: {
          ...was,
          set: made.collection,
          ...(target === 'SCENE' ? { world: { ...ownWorld(doc, was), ...world } } : {}),
        },
      }
    : null;
  doc.updateFilm({
    sets: [...film.sets.filter((id) => doc.getCollection(id)), made.collection],
    ...(scenes ? { scenes } : {}),
  });
  if (made.cameras.length && !doc.getScene().camera) doc.updateScene({ camera: made.cameras[0] });
  setSelection(ctx, [made.root]);

  const warnings = [...plan.warnings];
  for (const w of warnings) ctx.report('WARNING', w);
  const camera = new Map(
    made.cameras.map((id) => [String(doc.getObject(id)!.custom_props[SET_PROPS_KEYS.key]), id]),
  );
  const lists = spotLists(doc, record);
  const waters = watersOf(doc, record);
  return {
    collection: made.collection,
    root: made.root,
    name: record.name,
    kind: plan.kind,
    variant: plan.variant,
    seed: plan.seed,
    size: plan.size.map(round),
    objects: made.objects.length,
    faces: made.faces,
    instances: made.instances,
    marks: lists.marks,
    camera_spots: lists.camera_spots.map((s) => ({ ...s, camera: camera.get(`camera:${s.name}`) ?? null })),
    ...(waters.length ? { waters } : {}),
    ...(p.scene ? { scene: p.scene } : {}),
    ...(light ? { light } : {}),
    ...(dressed.length ? { dressed } : {}),
    world: target,
    ...(warnings.length ? { warnings } : {}),
  };
}

/** What a thing of a layer is called: a prop by its id, a model of the film's own by its name. */
const thingName = (doc: SceneDoc, model: string): string =>
  model.startsWith(OWN) ? (readOwn(doc, model.slice(OWN.length))?.name ?? model) : model;

/** What the script says of a place before anybody acts in it: the heading and the first paragraph. */
function sceneWords(doc: SceneDoc, number: string): string {
  const s = filmBreakdown(doc).scenes.find((q) => q.number === number);
  return s ? [s.place, s.area, s.action[0] ?? ''].join('.\n') : '';
}

/** `base`, or `base 2`, `base 3` … when a set already has that name. */
function freeName(doc: SceneDoc, base: string): string {
  const taken = new Set(listSets(doc).map((s) => s.name));
  if (!taken.has(base)) return base;
  for (let i = 2; ; i++) if (!taken.has(`${base} ${i}`)) return `${base} ${i}`;
}

const describeSchema = z.object({
  set: z
    .string()
    .max(200)
    .optional()
    .describe('The set: id of its collection or its root, or its name; left out: a line for every set'),
  objects: z.boolean().default(false).describe('Also list its single objects (key, name, place)'),
});

function describeSet(ctx: OperatorContext, p: z.output<typeof describeSchema>) {
  const { doc } = ctx;
  const film = doc.getFilm();
  const scenesOf = (id: string): string[] =>
    Object.entries(film.scenes)
      .filter(([, s]) => s.set === id)
      .map(([n]) => n);
  if (!p.set) {
    const made = listSets(doc);
    const own = new Set(made.map((s) => s.collection));
    return {
      sets: made.map((s) => ({
        collection: s.collection,
        root: s.root,
        name: s.name,
        kind: s.info.kind,
        variant: s.info.variant,
        seed: s.info.seed,
        size: s.info.size.map(round),
        scenes: scenesOf(s.collection),
        marks: s.spots.filter((q) => q.kind === 'mark').map((q) => q.name),
        camera_spots: s.spots.filter((q) => q.kind === 'camera').map((q) => q.name),
      })),
      ...(listOwn(doc).length ? { own_models: listOwn(doc).map(ownLine) } : {}),
      ...(film.set_swaps?.length ? { swaps: film.set_swaps.map((r) => swapLine(doc, r)) } : {}),
      // collections somebody declared to be sets
      others: film.sets
        .filter((id) => !own.has(id) && doc.getCollection(id))
        .map((id) => ({ collection: id, name: doc.getCollection(id)!.name, scenes: scenesOf(id) })),
    };
  }
  const s = findSet(doc, p.set);
  const parts = objectsOfSet(doc, s.root);
  const layers = new Map(
    doc
      .listCollections()
      .filter((c) => c.parent === s.collection)
      .map((c) => [c.id, SET_LAYERS.find((l) => c.name.endsWith(` ${titleOf(l)}`)) ?? c.name]),
  );
  const counts: Record<string, number> = {};
  for (const o of parts) {
    const l = layers.get(o.collection);
    if (l) counts[l] = (counts[l] ?? 0) + 1;
  }
  const lists = spotLists(doc, s);
  const waters = watersOf(doc, s);
  const cameras = new Map(
    parts.filter((o) => o.type === 'CAMERA').map((o) => [String(o.custom_props[SET_PROPS_KEYS.key]), o.id]),
  );
  const pieces = parts.filter((o) => typeof o.custom_props[SET_PROPS_KEYS.placed] === 'string');
  return {
    collection: s.collection,
    root: s.root,
    name: s.name,
    kind: s.info.kind,
    variant: s.info.variant,
    seed: s.info.seed,
    size: s.info.size.map(round),
    params: s.info.params,
    scenes: scenesOf(s.collection),
    marks: lists.marks,
    camera_spots: lists.camera_spots.map((q) => ({ ...q, camera: cameras.get(`camera:${q.name}`) ?? null })),
    ...(waters.length ? { waters } : {}),
    objects_by_layer: counts,
    ...measure(doc, parts),
    ...(s.info.extras
      ? {
          ground_works: (s.info.extras.ground ?? []).map((g) => ({
            name: g.name,
            kind: g.kind,
            width: g.width,
          })),
          dressing: (s.info.extras.dress ?? []).map((d) => ({
            layer: d.name,
            where: d.where,
            what: d.theme ?? d.model ?? (d.items ?? []).map((q) => thingName(doc, q.model)),
            density: d.density,
            ...(d.where === 'BRUSH' ? { copies: countCopies(d) } : {}),
            ...(d.order === undefined ? {} : { order: d.order }),
            seed: d.seed,
          })),
          sky: s.info.extras.sky?.light ?? null,
        }
      : {}),
    ...(s.info.extras?.swaps?.length || film.set_swaps?.length
      ? {
          swaps: [
            ...(film.set_swaps ?? []).map((r) => ({ ...swapLine(doc, r), film: true })),
            ...(s.info.extras?.swaps ?? []).map((r) => swapLine(doc, r)),
          ],
        }
      : {}),
    colors: Object.fromEntries(Object.entries(s.info.palette).sort(([a], [b]) => (a < b ? -1 : 1))),
    ...(p.objects
      ? {
          objects: pieces.map((o) => {
            const m = doc.worldMatrix(o.id);
            return {
              object: o.id,
              key: String(o.custom_props[SET_PROPS_KEYS.key]),
              name: o.name,
              layer: layers.get(o.collection) ?? null,
              at: roundAll([m[12], m[13], m[14]]),
            };
          }),
        }
      : {}),
  };
}

/** Faces stored in the meshes of some objects, and the copies they are drawn with. */
function measure(doc: SceneDoc, parts: readonly ObjectData[]) {
  const seen = new Set<string>();
  let [faces, instances] = [0, 0];
  for (const o of parts) {
    for (const ps of o.particle_systems) instances += Number(ps.settings.count ?? 0);
    if (o.type !== 'MESH' || !o.data || seen.has(o.data)) continue;
    seen.add(o.data);
    faces += doc.meshCounts(o.data)?.faces ?? 0;
  }
  return { objects: parts.length + 1, faces, instances };
}

const propSchema = z.object({
  model: z.enum(PROP_IDS).describe('Which prop; set.catalog {props: true} lists them'),
  params: freeParams.describe('Its own parameters by name (set.catalog {model} lists them)'),
  set: z
    .string()
    .max(200)
    .optional()
    .describe('The set it belongs to (collection, root or name): it takes its colours and moves with it'),
  spot: z.string().max(80).optional().describe('Name of a mark of the set to put it at'),
  location: z
    .array(z.number().min(-1e5).max(1e5))
    .min(2)
    .max(3)
    .optional()
    .describe(
      'Where it stands (m), in the scene’s coordinates. x and y alone in a set: on its ground; what hangs on a wall ' +
        '(torch, picture, clock, banner, shelf) goes to the wall nearest to them, at its usual height',
    ),
  rotation_z: z.number().min(-TURN).max(TURN).default(0).describe('Turn (radians); at 0 its front faces −Y'),
  scale: z.number().min(0.01).max(100).default(1).describe('1: the right size in metres'),
  palette: z
    .enum(SET_PALETTE_NAMES)
    .default('NATURAL')
    .describe('How its colours are graded (without `set`)'),
  colors: z
    .record(z.string(), colour)
    .default({})
    .describe("Colours of its own: {part: '#rrggbb'} with the parts set.catalog lists as `slots`"),
  light: z
    .number()
    .min(0)
    .max(1e5)
    .optional()
    .describe(
      'What burns (torch, campfire, lantern, lamps, neon, crystals) lights what is about it: its lamp in watts, a ' +
        'child of the prop; 0: it only glows and lights nothing. Default: its usual strength',
    ),
  name: z.string().trim().min(1).max(80).optional().describe('Name of the object; default: the prop’s'),
  leaves: leavesParam,
});

function addProp(ctx: OperatorContext, p: z.output<typeof propSchema>) {
  const { doc } = ctx;
  const def = SET_PROPS.get(p.model)!;
  const set = p.set ? findSet(doc, p.set) : null;
  const way = p.leaves ?? (set ? (set.info.params.leaves ?? 'STROKES') : usualLeaves(doc));
  const own = checkSetParams(def.id, def.schema, p.params);
  const season = LEAF_SEASONS.find((s) => s === set?.info.params.season) ?? 'SUMMER';
  const leafy = way === 'PICTURES' || own.twigs ? dressPlant(def.id, own, undefined, { season }) : null;
  const params = leafy?.params ?? own;
  const sway = swayOf(def.id, params);
  if (p.spot && !set)
    throw new OperatorError('`spot` needs `set`, the set it is a mark of', 'INVALID_PARAMS');
  const mark = p.spot ? set!.spots.find((s) => s.kind === 'mark' && s.name === p.spot) : undefined;
  if (p.spot && !mark)
    throw new OperatorError(
      `'${set!.name}' has no mark '${p.spot}'. Marks: ${
        set!.spots
          .filter((s) => s.kind === 'mark')
          .map((s) => s.name)
          .join(', ') || 'none'
      }`,
      'NOT_FOUND',
    );
  const whole = buildProp(def.id, params);
  const strange = Object.keys(p.colors).filter((k) => !whole.slots.includes(k));
  if (strange.length)
    throw new OperatorError(
      `${def.id} has no part ${strange.map((k) => `'${k}'`).join(', ')}. Parts: ${whole.slots.join(', ')}`,
      'INVALID_PARAMS',
    );
  const built = withoutIdleSlots(whole);

  const warnings: string[] = [];
  const at: Vec3 = mark ? [...mark.at] : [0, 0, 0];
  if (p.location) {
    at[0] = p.location[0];
    at[1] = p.location[1];
    const z = p.location[2] ?? (set ? groundHeight(doc, set, at[0], at[1]) : 0);
    if (z === null)
      warnings.push(`'${set!.name}' has no ground at ${at[0]}, ${at[1]}: it stands at height 0`);
    at[2] = z ?? 0;
  } else if (!mark) {
    if (set) at.splice(0, 3, ...origin(doc, set.root));
    else at.splice(0, 3, ...ctx.state.cursorLocation);
  }

  let yaw = p.rotation_z + (mark && p.rotation_z === 0 ? mark.yaw : 0);
  const height = p.location?.[2] === undefined && (set || p.location) ? hangingHeight(def.id) : null;
  if (height !== null) {
    at[2] += height;
    const wall = set && p.rotation_z === 0 ? wallOf(doc, set, at, built) : null;
    if (wall) {
      at.splice(0, 3, ...wall.at);
      ({ yaw } = wall);
    } else if (set && p.rotation_z === 0)
      warnings.push(
        `No wall of '${set.name}' is near ${round(at[0])}, ${round(at[1])}: it hangs in the air, ${height} m up. ` +
          'Give a location near a wall, or x, y, z and rotation_z',
      );
  }

  const palette = makePalette({}, p.palette);
  const colorOf = (token: string): string =>
    p.colors[token] ?? set?.info.palette[token] ?? palette[token as keyof typeof palette];
  const label = p.name ?? def.name;
  const materials = built.slots.map((token) => {
    const own = p.colors[token];
    const entry = leafy?.tokens[token] ?? token;
    if (own) return doc.addMaterial(entryMaterial(doc, label, entry, { [token]: own }));
    if (set?.materials[entry] && doc.getMaterial(set.materials[entry])) return set.materials[entry];
    return sharedMaterial(doc, set ? set.name : 'Prop', entry, colorOf(token));
  });
  const layer = set ? dressing(doc, set) : undefined;
  const base = set ? place(doc, set.root, at, yaw) : { location: at, rotation: yaw };
  const mesh = doc.addMesh(label, cloneJson(built.mesh));
  const id = doc.addObject({
    type: 'MESH',
    name: label,
    data: mesh,
    material_slots: materials,
    location: base.location,
    rotation_euler: [0, 0, base.rotation],
    scale: [p.scale, p.scale, p.scale],
    ...(layer ? { collection: layer, parent: set!.root } : {}),
    // (by itself it stands in a light air)
    ...(sway ? { custom_props: { [SWAY_PROP]: layer ? sway : 0.3 * sway } } : {}),
  });
  const burns = p.light === 0 ? null : propLight(def.id, params, built, colorOf);
  if (p.light && !burns)
    warnings.push(`${def.name} does not burn${'lit' in params ? ' (params.lit)' : ''}: it has no light`);
  const watts = p.light ?? burns?.energy;
  const lamp =
    burns &&
    doc.addObject({
      type: 'LIGHT',
      name: `${label} Light`,
      data: doc.addLight({
        name: `${label} Light`,
        type: 'POINT',
        energy: watts,
        color: hexLinear(burns.color),
        shadow_soft_size: burns.size,
      }),
      location: burns.at,
      parent: id,
      custom_props: { [PART_LAMP]: true },
      ...(layer ? { collection: layer } : {}),
    });
  layMissing(doc, [id]);
  setSelection(ctx, [id]);
  for (const w of warnings) ctx.report('WARNING', w);
  const size = built.max.map((v, i) => round((v - built.min[i]) * p.scale));
  const [c, n] = [Math.cos(yaw) * p.scale, Math.sin(yaw) * p.scale];
  const places = (def.places?.(def.schema.parse(params)) ?? []).map((q) => ({
    name: q.name,
    at: roundAll([
      at[0] + q.at[0] * c - q.at[1] * n,
      at[1] + q.at[0] * n + q.at[1] * c,
      at[2] + q.at[2] * p.scale,
    ]),
    yaw: round(q.yaw + yaw),
    radius: round(q.radius),
    note: q.note,
  }));
  return {
    object: id,
    name: doc.getObject(id)!.name,
    model: def.id,
    mesh,
    faces: built.mesh.faces.length,
    location: roundAll(at),
    dimensions: size,
    slots: built.slots.map((token, i) => ({ part: token, material: materials[i] })),
    ...(places.length ? { places } : {}),
    ...(lamp ? { light: { object: lamp, watts } } : {}),
    ...(set ? { set: set.collection } : {}),
    ...(warnings.length ? { warnings } : {}),
  };
}

/** A prop with the parts it is made of alone: one entry of the catalogue can be many things, each of a few materials. */
function withoutIdleSlots(built: BuiltProp): BuiltProp {
  const { mesh, slots } = built;
  const used = new Set(mesh.faceMaterials);
  const stays = slots.flatMap((_, i) => (used.has(i) ? [i] : []));
  if (!stays.length || stays.length === slots.length) return built;
  const faceMaterials = mesh.faceMaterials.map((i) => stays.indexOf(i));
  return { ...built, slots: stays.map((i) => slots[i]), mesh: { ...mesh, faceMaterials } };
}

/** The wall of a set a prop hangs on, with room for it. */
function wallOf(
  doc: SceneDoc,
  set: SetRecord,
  at: Vec3,
  { min, max }: BuiltProp,
): { at: Vec3; yaw: number } | null {
  const desk = new DeskScene(doc, { physics: false });
  const space = desk.setSpace(doc.getScene().frame_start, [set.collection]);
  return space && nearestWall(space, at, { half: Math.max(-min[0], max[0]), below: -min[2], above: max[2] });
}

function origin(doc: SceneDoc, id: string): Vec3 {
  const m = doc.worldMatrix(id);
  return [m[12], m[13], m[14]];
}

/** Place and turn under a set's root for a place in the scene (a root is moved and turned, not scaled). */
function place(doc: SceneDoc, root: string, at: Vec3, yaw: number): { location: Vec3; rotation: number } {
  const m = doc.worldMatrix(root);
  const turn = Math.atan2(m[1], m[0]);
  const s = Math.hypot(m[0], m[1]) || 1;
  const [dx, dy] = [at[0] - m[12], at[1] - m[13]];
  return {
    location: [
      (dx * Math.cos(turn) + dy * Math.sin(turn)) / s,
      (-dx * Math.sin(turn) + dy * Math.cos(turn)) / s,
      (at[2] - m[14]) / s,
    ],
    rotation: yaw - turn,
  };
}

/** The sub-collection of a set where single things go; made when it has none. */
function dressing(doc: SceneDoc, set: SetRecord): string {
  const label = `${set.name} ${titleOf('dressing')}`;
  const known = doc
    .listCollections()
    .find((c) => c.parent === set.collection && c.name.endsWith(` ${titleOf('dressing')}`));
  return known?.id ?? doc.addCollection({ name: label, parent: set.collection });
}

/** The material of a colour that props share: found by its name and colour, else made. */
function sharedMaterial(doc: SceneDoc, prefix: string, token: string, color: string): string {
  const want = entryMaterial(doc, prefix, token, { [tokenOf(token)]: color });
  const same = doc
    .listMaterials()
    .find(
      (m) =>
        (m.name === want.name || m.name.startsWith(`${want.name}.`)) &&
        m.roughness === want.roughness &&
        m.base_color.every((v, i) => Math.abs(v - want.base_color![i]) < 1e-6),
    );
  return same?.id ?? doc.addMaterial(want);
}

const catalogSchema = z.object({
  kind: z.enum(KIND_IDS).optional().describe('Everything about one kind of set: its variants and parameters'),
  model: z.enum(PROP_IDS).optional().describe('Everything about one prop: its parameters and parts'),
  props: z.boolean().default(false).describe('Also list the props (id, name, what it is)'),
  category: z.enum(PROP_CATEGORIES).optional().describe('Only the props of one sort, with their parameters'),
});

const kindInfo = (k: SetKindDef) => ({
  kind: k.id,
  name: k.name,
  description: k.description,
  variants: Object.fromEntries(Object.entries(k.variants).map(([id, v]) => [id, v.note])),
});

const propInfo = (d: SetPropDef) => ({
  model: d.id,
  name: d.name,
  category: d.category,
  description: d.description,
  slots: d.slots,
  params: parameters(d.schema),
});

function catalog(p: z.output<typeof catalogSchema>) {
  if (p.kind) {
    const k = SET_KINDS[p.kind];
    return {
      ...kindInfo(k),
      defaults: { ...k.basics },
      variant_defaults: Object.fromEntries(
        Object.entries(k.variants).map(([id, v]) => [id, { ...v.basics, ...v.params }]),
      ),
      size: { min: k.size[0], max: k.size[1] },
      seasons: k.seasons,
      params: parameters(k.schema),
    };
  }
  if (p.model) return propInfo(SET_PROPS.get(p.model)!);
  const defs = [...SET_PROPS.values()];
  if (p.category) return { props: defs.filter((d) => d.category === p.category).map(propInfo) };
  return {
    kinds: Object.values(SET_KINDS).map(kindInfo),
    dressing: Object.fromEntries(
      Object.entries(DRESS_THEMES).map(([id, t]) => [id, { note: t.note, where: t.where }]),
    ),
    palettes: Object.fromEntries(SET_PALETTE_NAMES.map((n) => [n, SET_PALETTES[n].note])),
    seasons: SEASONS,
    prop_categories: Object.fromEntries(
      PROP_CATEGORIES.map((c) => [c, defs.filter((d) => d.category === c).length] as const).filter(
        ([, n]) => n,
      ),
    ),
    ...(p.props
      ? {
          props: defs.map((d) => ({
            model: d.id,
            name: d.name,
            category: d.category,
            description: d.description,
          })),
        }
      : {}),
  };
}

/** Registers the operators of sets and light: set kits, dressing, light rigs, time of day, weather (set.*, light_rig.*). */
export function registerSetOperators(reg: OperatorRegistry): void {
  reg.register(
    defineOperator({
      id: 'set.create',
      label: 'Create Set',
      description:
        'Build a whole place to film in, in one step: forest, village, room, meadow, mountains, coast, city street, ' +
        'castle, snow, desert, cave, sea floor, space, stage. Plans ground, paths, buildings, things, plants and a background from a kind, a variant, ' +
        'parameters and a seed, with free marks for actors and cameras at places with a good view. The ' +
        'objects lie in a collection of their own that is entered in the film’s sets; with `scene`, the shots ' +
        'of that script scene play in it and see no other set. The audience stands at −Y. ' +
        'Returns {collection, root, name, kind, variant, seed, size, objects, faces, instances, marks: [{name, ' +
        'at, yaw, radius, note, on?: the object that carries it}], camera_spots: [{name, at, look, lens, shot, note, camera}], waters?: [{object, name, level}], world, warnings?}.',
      category: 'Sets',
      redoable: true,
      schema: createSchema,
      poll: pollObjectMode,
      execute: createSet,
    }),
  );
  reg.register(
    defineOperator({
      id: 'set.describe',
      label: 'Describe Set',
      description:
        'What a set is made of and where one can stand and film in it: kind, parameters, colours, its marks and ' +
        'camera spots in the scene’s coordinates as the set lies now, its open waters, its ground works and layers ' +
        'of dressing, how many objects, faces and instances it has, the script scenes that play in it and, ' +
        'with `objects`, its single objects. Without `set`: a line for every set. Changes nothing.',
      category: 'Sets',
      undo: false,
      schema: describeSchema,
      execute: describeSet,
    }),
  );
  reg.register(
    defineOperator({
      id: 'set.prop',
      label: 'Add Prop',
      description:
        'Add one thing from the catalogue of props: furniture, crockery, lamps, trees, rocks, fences, barrels, ' +
        'carts, a windmill, a house … in the right size, standing on its foot, its front to −Y. In a set it ' +
        'takes the set’s colours, stands on its ground or at one of its marks and moves with it. ' +
        'Returns {object, name, model, mesh, faces, location, dimensions, slots, places?: where one can stand ' +
        'or sit on it, light?: {object, watts}, set?, warnings?}.',
      category: 'Sets',
      redoable: true,
      schema: propSchema,
      poll: pollObjectMode,
      execute: addProp,
    }),
  );
  reg.register(
    defineOperator({
      id: 'set.catalog',
      label: 'Set Catalogue',
      description:
        'What set.create and set.prop can build: the kinds of sets with their variants, palettes and seasons; ' +
        'with `kind` or `model` every parameter of it with its limits and default; with `props` the list of ' +
        'props. Changes nothing.',
      category: 'Sets',
      undo: false,
      schema: catalogSchema,
      execute: (_ctx, p) => catalog(p),
    }),
  );
  registerSetChanges(reg);
  registerOwnModels(reg);
  registerStrew(reg);
  registerLight(reg);
  registerWeather(reg);
}
