import { z } from 'zod';
import type { Vec2, Vec3 } from '../math/types';
import { invert4 } from '../math/mat4';
import { transformPoint3 } from '../math/vec3';
import type { SceneDoc } from '../doc/scene-doc';
import { CLOUD_KINDS, type WorldSettings } from '../doc/types';
import { WIND_PROP, WIND_YAW_PROP } from '../instancing/sway';
import { OperatorError, type OperatorContext } from '../operators/context';
import { defineOperator, type OperatorRegistry } from '../operators/registry';
import { sceneNumberParam } from '../film/params';
import { pollObjectMode, setSelection } from '../operators/helpers';
import { jsonEqual } from '../util/json';
import {
  DRESS_THEMES,
  DRESS_WHERE,
  GROUND_WORKS,
  applyExtras,
  skyFor,
  topOf as roomOnTop,
  type DressLayer,
  type GroundWork,
  type SetExtras,
} from './extras';
import { SET_LIGHTS, isDark } from './kinds/light';
import { checkSetParams, checkSetSize, findSet } from './operators';
import { leavesParam } from './leaves';
import { SET_PALETTE_NAMES } from './palette';
import { SEASONS } from './planner';
import { SET_KINDS, planSet, type SetRequest } from './plan';
import { OWN_HOUR, askedOf, renewHours, requestAt, writeHour } from './light/hours';
import { requestOf } from './request';
import { planFor, swapsOf } from './swap';
import { OWN, STANDING, renewOwn, takeOwn } from './own';
import { livedFromWords, type LivedSaid } from './lived-words';
import { topLevel } from './surfaces';
import { SET_PROPS } from './props';
import {
  SET_PROPS_KEYS,
  isMoved,
  objectsOfSet,
  pieceOf,
  readSet,
  skyOfSet,
  writeSet,
  type SetRecord,
} from './write';

/*
 * The operators that change a set: plan it anew with other parameters, dress it in layers, shape its ground,
 * change its sky. All of them plan the whole set again from what its root keeps and write what differs, so
 * that ids, places somebody has moved and colours somebody has given stay (docs/film-sets.md).
 */

const TURN = Math.PI * 2;
const DEG = 180 / Math.PI;

const setParam = z
  .string()
  .min(1)
  .max(200)
  .describe('The set: id of its collection or its root, or its name');
const colour = z.string().regex(/^#[0-9a-fA-F]{6}$/, "a colour is written '#rrggbb'");
const layerName = z
  .string()
  .trim()
  .regex(/^[A-Za-z][A-Za-z0-9 _-]*$/, 'a name of letters, digits, spaces, - and _')
  .max(40);
const point = z
  .array(z.number().min(-1e5).max(1e5))
  .min(2)
  .max(3)
  .transform((v): Vec3 => [v[0], v[1], v[2] ?? 0]);

/** Strength and direction of the wind over a set. */
export function setWind(doc: SceneDoc, root: string, wind: number, yaw?: number): void {
  const o = doc.getObject(root)!;
  doc.updateObject(root, {
    custom_props: {
      ...o.custom_props,
      [WIND_PROP]: wind,
      ...(yaw === undefined ? {} : { [WIND_YAW_PROP]: yaw }),
    },
  });
}

/** Plans a set anew and writes over it; the hours that scenes give it are made again. */
export function rewrite(
  ctx: OperatorContext,
  set: SetRecord,
  request: SetRequest,
  extras: SetExtras,
  o: { world: boolean; reset?: boolean } = { world: false },
) {
  const { doc } = ctx;
  renewOwn(
    doc,
    swapsOf(doc, extras).flatMap((r) => r.own ?? []),
    ctx.state.frame,
  );
  const plan = planFor(doc, request, extras);
  const cameras = objectsOfSet(doc, set.root).some((q) => q.type === 'CAMERA');
  const made = writeSet(doc, plan, { name: set.name, cameras, extras, into: set, reset: o.reset });
  const now = readSet(doc, set.root)!;
  if (o.world) placeWorld(doc, now, set);
  renewHours(doc, set.collection);
  setSelection(ctx, [set.root]);
  for (const w of plan.warnings) ctx.report('WARNING', w);
  return { plan, made, now };
}

/**
 * Gives the sky of a set as it is now to who has it from it: its scenes without an hour of their own, else the
 * project. `was`: the set before. What somebody has put before the sun (light.pattern_set) stays there unless the
 * set brings something else.
 */
export function placeWorld(doc: SceneDoc, set: SetRecord, was: SetRecord): string[] {
  const { sun_pattern = null, ...sky } = skyOfSet(doc, set) ?? {};
  const world: Partial<WorldSettings> = jsonEqual(sun_pattern, was.info.world?.sun_pattern ?? null)
    ? sky
    : { ...sky, sun_pattern };
  const film = doc.getFilm();
  const playing = Object.entries(film.scenes).filter(([, s]) => s.set === set.collection && s.world);
  const mine = playing.filter(([, s]) => !s.hour);
  if (!playing.length) {
    doc.updateWorld(world);
    return [];
  }
  if (!mine.length) return [];
  doc.updateFilm({
    scenes: {
      ...film.scenes,
      ...Object.fromEntries(mine.map(([n, s]) => [n, { ...s, world: { ...s.world, ...world } }])),
    },
  });
  return mine.map(([n]) => n);
}

export const outcome = (set: SetRecord, r: ReturnType<typeof rewrite>) => ({
  collection: set.collection,
  name: set.name,
  objects: r.made.objects.length,
  faces: r.made.faces,
  instances: r.made.instances,
  ...(r.made.kept.length ? { kept: [...new Set(r.made.kept)].sort() } : {}),
  ...(r.made.left_out.length ? { left_out: r.made.left_out } : {}),
  ...(r.made.removed.length ? { removed: r.made.removed.length } : {}),
  ...(r.plan.warnings.length ? { warnings: r.plan.warnings } : {}),
});

/** A place in the scene in a set's own coordinates. */
function inSet(doc: SceneDoc, set: SetRecord, p: Vec3): Vec3 {
  const inv = invert4(doc.worldMatrix(set.root));
  return inv ? transformPoint3(inv, p) : p;
}

function markOf(set: SetRecord, name: string) {
  const mark = set.spots.find((s) => s.kind === 'mark' && s.name === name);
  if (mark) return mark;
  throw new OperatorError(
    `'${set.name}' has no mark '${name}'. Marks: ${
      set.spots
        .filter((s) => s.kind === 'mark')
        .map((s) => s.name)
        .join(', ') || 'none'
    }`,
    'NOT_FOUND',
  );
}

// ---------------------------------------------------------------- set.update

const updateSchema = z.object({
  set: setParam,
  seed: z
    .number()
    .int()
    .min(0)
    .max(1_000_000)
    .optional()
    .describe('Another seed: a variation of the same place'),
  variant: z.string().max(40).optional().describe('Another variant of its kind; its defaults come with it'),
  size: z.number().min(3).max(200).optional().describe('Width of the playing area (m)'),
  season: z.enum(SEASONS).optional().describe('What grows and which colours it has'),
  density: z.number().min(0).max(2).optional().describe('How much grows, lies and stands about'),
  age: z.number().min(0).max(1).optional().describe('0 new and tidy … 1 old, worn, overgrown'),
  mist: z.number().min(0).max(1).optional().describe('0 clear air … 1 thick fog'),
  palette: z.enum(SET_PALETTE_NAMES).optional().describe('How the colours are graded together'),
  colors: z
    .array(colour)
    .min(1)
    .max(8)
    .optional()
    .describe("Key colours '#rrggbb' that every colour is drawn towards, in place of `palette`"),
  leaves: leavesParam,
  params: z
    .record(
      z.string(),
      z.union([z.number(), z.string(), z.boolean(), z.array(z.number()), z.array(z.string())]),
    )
    .default({})
    .describe("The kind's own parameters that change; the others stay as they are"),
  wind: z.number().min(0).max(1).optional().describe('How strongly plants sway: 0 still air … 1 a storm'),
  wind_yaw: z
    .number()
    .min(-TURN)
    .max(TURN)
    .optional()
    .describe('Where the wind blows to (radians from +X towards +Y)'),
  reset: z
    .boolean()
    .default(false)
    .describe('Put pieces back that somebody moved and bring back what somebody deleted'),
  world: z
    .boolean()
    .default(true)
    .describe('Also give the scenes that play in it (else the project) its new sky'),
});

function updateSet(ctx: OperatorContext, p: z.output<typeof updateSchema>) {
  const { doc } = ctx;
  const set = findSet(doc, p.set);
  const was = requestOf(set);
  const kind = SET_KINDS[was.kind];
  let request: SetRequest = { ...was };
  if (p.variant) {
    const variant = p.variant
      .trim()
      .toUpperCase()
      .replace(/[\s-]+/g, '_');
    if (!kind.variants[variant])
      throw new OperatorError(
        `${kind.id} has no variant '${p.variant}'. Variants: ${Object.keys(kind.variants).join(', ')}`,
        'INVALID_PARAMS',
      );
    // another variant brings its own defaults
    request = {
      kind: kind.id,
      variant,
      seed: was.seed,
      season: was.season,
      palette: was.palette,
      leaves: was.leaves,
      params: {},
    };
  }
  if (p.season && !kind.seasons.includes(p.season))
    throw new OperatorError(
      `${kind.id} has no ${p.season}; seasons: ${kind.seasons.join(', ')}`,
      'INVALID_PARAMS',
    );
  checkSetSize(kind, p.size);
  const own = checkSetParams(kind.id, kind.schema, { ...request.params, ...p.params });
  request = {
    ...request,
    ...(p.seed === undefined ? {} : { seed: p.seed }),
    ...(p.size === undefined ? {} : { size: p.size }),
    ...(p.season === undefined ? {} : { season: p.season }),
    ...(p.density === undefined ? {} : { density: p.density }),
    ...(p.age === undefined ? {} : { age: p.age }),
    ...(p.mist === undefined ? {} : { mist: p.mist }),
    ...(p.leaves === undefined ? {} : { leaves: p.leaves }),
    ...(p.colors || p.palette ? { palette: p.colors ?? p.palette } : {}),
    params: {
      ...request.params,
      ...(p.variant ? p.params : pick(own, Object.keys({ ...request.params, ...p.params }))),
    },
  };
  const changesSky = ['season', 'mist', 'seed', 'size', 'variant'].some((k) => p[k as 'mist'] !== undefined);
  const r = rewrite(ctx, set, request, set.info.extras ?? {}, {
    world: p.world && (changesSky || Object.keys(p.params).length > 0),
    reset: p.reset,
  });
  if (p.wind !== undefined || p.wind_yaw !== undefined)
    setWind(
      doc,
      set.root,
      p.wind ?? Number(doc.getObject(set.root)!.custom_props[WIND_PROP] ?? 0.3),
      p.wind_yaw,
    );
  return { ...outcome(set, r), variant: r.plan.variant, seed: r.plan.seed, params: r.now.info.params };
}

const pick = (o: Record<string, unknown>, keys: readonly string[]): Record<string, unknown> =>
  Object.fromEntries(keys.map((k) => [k, o[k]]));

// ---------------------------------------------------------------- set.dress

const THEMES = Object.keys(DRESS_THEMES) as [string, ...string[]];
const MODELS = [...SET_PROPS.keys()] as [string, ...string[]];

const dressSchema = z.object({
  set: setParam,
  layer: layerName
    .optional()
    .describe('Name of the layer; an existing one is laid anew. Default: what it is made of'),
  remove: z.boolean().default(false).describe('Take the layer away'),
  theme: z.enum(THEMES).optional().describe('What is strewn; set.catalog lists the themes under `dressing`'),
  words: z
    .string()
    .trim()
    .min(1)
    .max(2000)
    .optional()
    .describe(
      "In place of a theme: how the place looks, in words: 'a messy kitchen after dinner', 'packed boxes everywhere'. One layer for each thing named",
    ),
  model: z.enum(MODELS).optional().describe('In place of a theme: one prop of the catalogue'),
  things: z
    .array(z.string().trim().min(1).max(200))
    .min(1)
    .max(20)
    .optional()
    .describe(
      "In place of a theme: several things in turn, the film's own among them: an object or a collection by id or name, or a prop of the catalogue",
    ),
  params: z
    .record(z.string(), z.union([z.number(), z.string(), z.boolean(), z.array(z.number())]))
    .default({})
    .describe('Parameters of `model`'),
  where: z
    .enum(DRESS_WHERE)
    .optional()
    .describe(
      'GROUND: over a place; ALONG: beside a line, path or wall; ON: on top of a table, a shelf, a wall; ' +
        'ROOM: as people leave things, on tables and seats, by the door, along the walls and on the floor',
    ),
  spot: z.string().max(80).optional().describe('GROUND: about this mark of the set'),
  at: point.optional().describe('GROUND: about this place in the scene (m)'),
  radius: z.number().min(0.3).max(100).optional().describe('GROUND: how far about it (m); without it, 3 m'),
  way: z.string().max(80).optional().describe('ALONG: a path or road of the set by its key'),
  points: z.array(point).min(2).max(64).optional().describe('ALONG: the line in the scene (m)'),
  offset: z.number().min(-30).max(30).optional().describe('ALONG: how far to the left of the line (m)'),
  object: z.string().max(200).optional().describe('ON: the object, by id, key in the set or name'),
  spacing: z
    .number()
    .min(0.1)
    .max(30)
    .optional()
    .describe('Distance between two things (m); default: the theme’s'),
  density: z.number().min(0).max(2).default(1).describe('How much of it; 1 is usual'),
  order: z
    .number()
    .min(0)
    .max(1)
    .optional()
    .describe(
      'What people leave behind: 1 everything in its place, 0 as it fell: stacks lean, cups lie, chairs are pushed back or on the floor. Default 0.5',
    ),
  max_slope: z.number().min(0).max(5).default(0.7).describe('Steepest ground it lies on (rise over run)'),
  heights: z
    .tuple([z.number(), z.number()])
    .optional()
    .describe('Lowest and highest ground it lies on (m, in the set)'),
  clear: z.number().min(0).max(20).default(0.2).describe('Free distance to paths and roads (m)'),
  size: z.number().min(0.2).max(5).default(1).describe('Size of the things; 1 is usual'),
  seed: z.number().int().min(0).max(1_000_000).default(1).describe('Another seed, another arrangement'),
  scene: z
    .union([sceneNumberParam, z.array(sceneNumberParam).min(1).max(100)])
    .optional()
    .describe('Scenes of the script the layer is there in alone: the lanterns of a feast; default: always'),
});

interface Dressed extends ReturnType<typeof outcome> {
  layer?: string;
  layers: string[];
  placed?: number;
  things?: { object: string | null; name: string }[];
}

function dressSet(ctx: OperatorContext, p: z.output<typeof dressSchema>): Dressed {
  const { doc } = ctx;
  const set = findSet(doc, p.set);
  const extras = set.info.extras ?? {};
  const layers = extras.dress ?? [];
  const names = layers.map((l) => l.name);
  if (p.remove) {
    if (!p.layer || !names.includes(p.layer))
      throw new OperatorError(
        `'${set.name}' has no layer '${p.layer ?? ''}'. Layers: ${names.join(', ') || 'none'}`,
        'NOT_FOUND',
      );
    const r = rewrite(ctx, set, requestOf(set), {
      ...extras,
      dress: layers.filter((l) => l.name !== p.layer),
    });
    return { ...outcome(set, r), layer: p.layer, layers: names.filter((n) => n !== p.layer) };
  }
  const scenes = p.scene === undefined ? null : [...new Set([p.scene].flat())];
  for (const n of scenes ?? [])
    if (doc.getFilm().scenes[n]?.set !== set.collection)
      throw new OperatorError(
        `Scene ${n} does not play in '${set.name}': film.scene {number, set} says where a scene plays`,
        'NOT_FOUND',
      );
  if ([p.theme, p.model, p.things, p.words].filter((v) => v !== undefined).length !== 1)
    throw new OperatorError(
      'Give one of `theme`, `model`, `things` and `words`: what the set is dressed with',
      'INVALID_PARAMS',
    );
  if (p.words) return dressByWords(ctx, set, p);
  const theme = p.theme ? DRESS_THEMES[p.theme] : null;
  const where =
    p.where ??
    (p.object
      ? 'ON'
      : p.way || p.points
        ? 'ALONG'
        : theme?.lived && (p.spot || p.at)
          ? 'GROUND'
          : (theme?.where[0] ?? 'GROUND'));
  if (theme && !theme.where.includes(where))
    throw new OperatorError(
      `${p.theme} does not go ${where}, only ${theme.where.join(' or ')}`,
      'INVALID_PARAMS',
    );
  const params = p.model ? checkSetParams(p.model, SET_PROPS.get(p.model)!.schema, p.params) : {};

  const items = p.things?.map((name) => thingFor(ctx, name));

  let at: Vec2 | null = null;
  if (p.spot) at = inSet(doc, set, markOf(set, p.spot).at).slice(0, 2) as Vec2;
  else if (p.at) at = inSet(doc, set, p.at).slice(0, 2) as Vec2;
  let line: Vec2[] = [];
  let beside = 0;
  if (where === 'ALONG') {
    if (p.points) line = p.points.map((q) => inSet(doc, set, q).slice(0, 2) as Vec2);
    else {
      const ways = applyExtras(planSet(requestOf(set)), { ground: extras.ground }).ways;
      const way = p.way ? ways.find((w) => w.key === p.way) : ways[0];
      if (!way)
        throw new OperatorError(
          p.way
            ? `'${set.name}' has no way '${p.way}'. Ways: ${ways.map((w) => w.key).join(', ') || 'none'}`
            : `'${set.name}' has no path: give the line as \`points\``,
          'NOT_FOUND',
        );
      const [hx, hy] = [set.info.size[0] / 2, set.info.size[1] / 2];
      line = way.points.filter(([x, y]) => Math.abs(x) <= hx && Math.abs(y) <= hy);
      beside = way.width / 2 + 0.4;
      if (line.length < 2)
        throw new OperatorError(`'${way.key}' has no part inside the playing area`, 'INVALID_PARAMS');
    }
  }
  const layer: DressLayer = {
    name: p.layer ?? freeLayer((p.theme ?? p.model ?? 'things').toLowerCase(), names),
    where,
    theme: p.theme ?? null,
    model: p.model ?? null,
    params,
    ...(items ? { items } : {}),
    ...(p.order === undefined ? {} : { order: p.order }),
    at,
    radius: p.radius ?? 3,
    line,
    offset: p.offset ?? beside,
    top: where === 'ON' ? topOf(doc, set, p.object) : null,
    spacing: p.spacing ?? null,
    density: p.density,
    slope: p.max_slope,
    heights: p.heights ?? null,
    clear: p.clear,
    size: p.size,
    seed: p.seed,
    ...(scenes ? { scenes } : {}),
  };
  const dress = names.includes(layer.name)
    ? layers.map((l) => (l.name === layer.name ? layer : l))
    : [...layers, layer];
  const r = rewrite(ctx, set, requestOf(set), { ...extras, dress });
  const mine = (key: string): boolean => key.startsWith(`${layer.name}:`);
  let { plan } = r;
  for (const scene of scenes ?? []) {
    const { hour } = doc.getFilm().scenes[scene];
    if (!hour) writeHour(doc, { scene }, null, set.collection);
    const asked = hour ? askedOf(hour) : { time: OWN_HOUR };
    const then = requestAt(r.now, asked, scene);
    if (scene === scenes![0]) plan = planFor(doc, then.request, then.extras);
  }
  const own = scenes ? objectsOfSet(doc, set.root) : [];
  const objectFor = (key: string): string | null =>
    (
      pieceOf(doc, set.root, key) ??
      own.find((o) => String(o.custom_props[SET_PROPS_KEYS.hour] ?? '').startsWith(`${key}@`))
    )?.id ?? null;
  const single = plan.pieces.filter((q) => mine(q.key));
  const strewn = plan.scatters.filter((q) => mine(q.key)).reduce((n, q) => n + q.points.length / 3, 0);
  return {
    ...outcome(set, r),
    layer: layer.name,
    placed: single.length + strewn,
    things: single.map((q) => ({ object: objectFor(q.key), name: q.label })),
    layers: dress.map((l) => l.name),
  };
}

/** A layer for everything a text names of a place. */
function dressByWords(
  ctx: OperatorContext,
  set: SetRecord,
  p: z.output<typeof dressSchema>,
): Dressed & { dressed: LivedSaid[] } {
  const said = livedFromWords(p.words!, set.info.variant);
  if (!said.length)
    throw new OperatorError(
      `'${p.words}' names nothing that lies about: say what (dishes, papers, laundry, cables, shoes by the door, tools, ` +
        'piles of books, toys, a party, packed boxes, dust sheets) or that it is a mess; or give `theme`',
      'INVALID_PARAMS',
    );
  const { words: _w, layer: _l, ...rest } = p;
  const done = said.map((q) =>
    dressSet(ctx, {
      ...rest,
      theme: q.theme,
      layer: q.theme.toLowerCase(),
      order: p.order ?? q.order,
      density: q.density * p.density,
    }),
  );
  const last = done[done.length - 1];
  return {
    ...last,
    placed: done.reduce((n, d) => n + (d.placed ?? 0), 0),
    things: done.flatMap((d) => d.things ?? []),
    dressed: said,
  };
}

/** A thing to strew by its name: one of the film's own, else a prop of the catalogue. */
export function thingFor(
  { doc, state }: OperatorContext,
  name: string,
): { model: string; params?: Record<string, unknown> } {
  const known =
    doc.resolveObject(name) ?? doc.listCollections().find((c) => c.id === name || c.name === name);
  if (!known && SET_PROPS.has(name)) return { model: name, params: {} };
  return { model: OWN + takeOwn(doc, name, STANDING, {}, { frame: state.frame, hide: false }).own.id };
}

function freeLayer(base: string, names: readonly string[]): string {
  if (!names.includes(base)) return base;
  for (let i = 2; ; i++) if (!names.includes(`${base}_${i}`)) return `${base}_${i}`;
}

/** The highest broad face of an object of the set, or of any object: where things can stand on it. */
function topOf(doc: SceneDoc, set: SetRecord, ref: string | undefined): NonNullable<DressLayer['top']> {
  if (!ref) throw new OperatorError('where ON needs `object`: what the things stand on', 'INVALID_PARAMS');
  const o =
    pieceOf(doc, set.root, ref) ??
    doc.getObject(ref) ??
    doc.listObjects().find((q) => q.name === ref) ??
    null;
  const mesh = o?.type === 'MESH' && o.data ? doc.getMesh(o.data) : null;
  if (!o || !mesh)
    throw new OperatorError(`There is no object '${ref}' with a surface to stand on`, 'NOT_FOUND');
  const m = doc.worldMatrix(o.id);
  const best = topLevel(mesh);
  if (!best || best.area < 0.01)
    throw new OperatorError(`'${o.name}' has no flat top that things could stand on`, 'INVALID_PARAMS');
  const middle = inSet(
    doc,
    set,
    transformPoint3(m, [(best.lo[0] + best.hi[0]) / 2, (best.lo[1] + best.hi[1]) / 2, best.z]),
  );
  const root = doc.worldMatrix(set.root);
  const k = Math.hypot(m[0], m[1], m[2]);
  const key = o.custom_props[SET_PROPS_KEYS.key];
  return {
    at: middle,
    yaw: Math.atan2(m[1], m[0]) - Math.atan2(root[1], root[0]),
    ...roomOnTop(best, [k, k]),
    ...(typeof key === 'string' && o.parent === set.root && !isMoved(o) ? { key } : {}),
  };
}

// ---------------------------------------------------------------- set.ground

const groundSchema = z.object({
  set: setParam,
  name: layerName.optional().describe('Name of the work; an existing one is done anew. Default: its kind'),
  remove: z.boolean().default(false).describe('Undo the work of that name'),
  kind: z
    .enum(GROUND_WORKS)
    .optional()
    .describe(
      'PATH and ROAD: worn ground along a line; STREAM: a bed with water; HILL: a rise (or, below 0, a hollow); LEVEL: an even place',
    ),
  points: z
    .array(point)
    .min(1)
    .max(64)
    .optional()
    .describe('In the scene (m): the line of a way, or the middle of a hill or a level place'),
  spot: z.string().max(80).optional().describe('In place of `points`: about this mark of the set'),
  width: z.number().min(0.4).max(80).optional().describe('Width of the way, or diameter of the place (m)'),
  height: z
    .number()
    .min(-12)
    .max(20)
    .optional()
    .describe('Height of the hill or of the level place over its middle, depth of the stream (m)'),
});

function shapeSet(ctx: OperatorContext, p: z.output<typeof groundSchema>) {
  const { doc } = ctx;
  const set = findSet(doc, p.set);
  const extras = set.info.extras ?? {};
  const works = extras.ground ?? [];
  const names = works.map((g) => g.name);
  if (p.remove) {
    if (!p.name || !names.includes(p.name))
      throw new OperatorError(
        `'${set.name}' has no ground work '${p.name ?? ''}'. Works: ${names.join(', ') || 'none'}`,
        'NOT_FOUND',
      );
    const r = rewrite(ctx, set, requestOf(set), {
      ...extras,
      ground: works.filter((g) => g.name !== p.name),
    });
    return { ...outcome(set, r), work: p.name, works: names.filter((n) => n !== p.name) };
  }
  if (!p.kind)
    throw new OperatorError('`kind` is missing: PATH, ROAD, STREAM, HILL or LEVEL', 'INVALID_PARAMS');
  const line = p.kind === 'PATH' || p.kind === 'ROAD' || p.kind === 'STREAM';
  const points = p.points ?? (p.spot ? [markOf(set, p.spot).at] : []);
  if (points.length < (line ? 2 : 1))
    throw new OperatorError(
      line ? `${p.kind} needs two or more \`points\`` : `${p.kind} needs \`points\` or \`spot\`: its middle`,
      'INVALID_PARAMS',
    );
  const work: GroundWork = {
    name: p.name ?? freeLayer(p.kind.toLowerCase(), names),
    kind: p.kind,
    points: (line ? points : points.slice(0, 1)).map((q) => {
      const v = inSet(doc, set, q);
      return [Math.round(v[0] * 1e3) / 1e3, Math.round(v[1] * 1e3) / 1e3];
    }),
    width: p.width ?? { PATH: 1.4, ROAD: 3.6, STREAM: 2, HILL: 10, LEVEL: 6 }[p.kind],
    height: p.height ?? { PATH: 0, ROAD: 0, STREAM: 0.7, HILL: 1.5, LEVEL: 0 }[p.kind],
  };
  if (work.kind === 'STREAM' && work.height <= 0)
    throw new OperatorError('A STREAM needs a `height` above 0: how deep its bed is', 'INVALID_PARAMS');
  if (!planSet(requestOf(set)).surfaces.some((s) => s.key === 'ground'))
    throw new OperatorError(`'${set.name}' is a room: it has no ground to shape`, 'INVALID_PARAMS');
  const ground = names.includes(work.name)
    ? works.map((g) => (g.name === work.name ? work : g))
    : [...works, work];
  const r = rewrite(ctx, set, requestOf(set), { ...extras, ground });
  return { ...outcome(set, r), work: work.name, works: ground.map((g) => g.name) };
}

// ---------------------------------------------------------------- set.sky

const skySchema = z.object({
  set: setParam,
  light: z
    .enum(SET_LIGHTS)
    .default('DAY')
    .describe(
      'A clear day, a low golden sun, the pink before sunrise, dusk, a moonlit night, a grey sky, a dark storm; lamps and windows of the set burn when it is dark',
    ),
  sun_azimuth: z
    .number()
    .min(-360)
    .max(360)
    .optional()
    .describe(
      'Where sun or moon stand in the set (degrees): 0 in front of it, 90 to its right, 180 behind it',
    ),
  sun_elevation: z.number().min(1).max(89).optional().describe('How high it stands (degrees)'),
  mist: z.number().min(0).max(1).default(0.1).describe('0 clear air … 1 thick fog'),
  clouds: z.number().min(0).max(1).default(0.4).describe('How many clouds'),
  cloud_kind: z
    .enum(CLOUD_KINDS)
    .optional()
    .describe(
      'FAIR: small white heaps; TOWERS: high ones; BANKS: long flat ones; HIGH: thin streaks; OVERCAST: a grey lid; STORM: dark and heavy. Default: what suits the light',
    ),
  stars: z.number().min(0).max(1).optional().describe('How many stars; default: some by night'),
  moon: z.boolean().optional().describe('A moon in the sky; default: by night'),
  aurora: z.number().min(0).max(1).default(0).describe('Northern lights'),
  wind: z.number().min(0).max(1).optional().describe('How strongly plants sway; default: a storm brings one'),
  world: z
    .boolean()
    .default(true)
    .describe('Give the scenes that play in the set (else the project) its sky and sun'),
  remove: z.boolean().default(false).describe('Back to the sky the set was planned with'),
});

function skyOverSet(ctx: OperatorContext, p: z.output<typeof skySchema>) {
  const { doc } = ctx;
  const set = findSet(doc, p.set);
  const { sky: _old, hour: _hour, ...rest } = set.info.extras ?? {};
  const request = requestOf(set);
  const kind = SET_KINDS[request.kind];
  if (kind.own_sky) throw new OperatorError(`'${set.name}' ${kind.own_sky}`, 'INVALID_PARAMS');
  // the kind lights its own windows and lamps when it knows how
  const own: Record<string, unknown> = {};
  if (!p.remove) {
    if ('light' in kind.schema.shape) own.light = p.light;
    if ('evening' in kind.schema.shape) own.evening = isDark(p.light);
  }
  const sky = skyFor(p.light, set.info.size[0], {
    ...p,
    side: p.sun_azimuth,
    elevation: p.sun_elevation,
  });
  const r = rewrite(
    ctx,
    set,
    { ...request, params: { ...request.params, ...own } },
    p.remove ? rest : { ...rest, sky },
    { world: p.world },
  );
  const wind = p.wind ?? (p.light === 'STORM' && !p.remove ? 0.9 : undefined);
  if (wind !== undefined) setWind(doc, set.root, wind);
  const w = r.plan.world;
  return {
    ...outcome(set, r),
    light: p.remove ? null : p.light,
    sun: {
      elevation: Math.round((w.sun_elevation ?? 0) * DEG),
      rotation: Math.round((w.sun_rotation ?? 0) * DEG),
    },
  };
}

/** Registers the operators that change a set. */
export function registerSetChanges(reg: OperatorRegistry): void {
  reg.register(
    defineOperator({
      id: 'set.update',
      label: 'Update Set',
      description:
        'Plan a set anew with some of its parameters changed: another seed for a variation, a season, a ' +
        'palette or key colours for another style, more or less of everything, another variant. Only what differs is ' +
        'written: ids stay, so do pieces that somebody moved, lamps and colours that somebody changed; what ' +
        'somebody deleted stays away (`reset` puts everything back). Layers of set.dress, works of set.ground ' +
        'and the sky of set.sky are laid again. Returns {collection, name, variant, seed, params, objects, faces, ' +
        'instances, kept?, left_out?, removed?, warnings?}.',
      category: 'Sets',
      redoable: true,
      schema: updateSchema,
      poll: pollObjectMode,
      execute: updateSet,
    }),
  );
  reg.register(
    defineOperator({
      id: 'set.dress',
      label: 'Dress Set',
      description:
        'Dress a set in layers: strew flowers, leaves, stones, bushes, trees, cargo or any prop over a place, ' +
        'along a path, a wall or a line, or on top of a table. What is strewn keeps off paths, marks, camera ' +
        'views and other things; slopes and heights can be left out. Every run is a layer with a name that can be ' +
        'laid anew or removed. Returns {layer, placed, things: [{object, name}], layers, objects, faces, ' +
        'instances, warnings?}.',
      category: 'Sets',
      redoable: true,
      schema: dressSchema,
      poll: pollObjectMode,
      execute: dressSet,
    }),
  );
  reg.register(
    defineOperator({
      id: 'set.ground',
      label: 'Shape Ground',
      description:
        'Shape the ground of an outdoor set: a path or road, a stream with its water, a hill or hollow, a ' +
        'level place. What stands there is lifted with the ground; small things and plants in the way go. ' +
        'Every work has a name and can be done anew or removed. Returns {work, works, objects, faces, ' +
        'instances, warnings?}.',
      category: 'Sets',
      redoable: true,
      schema: groundSchema,
      poll: pollObjectMode,
      execute: shapeSet,
    }),
  );
  reg.register(
    defineOperator({
      id: 'set.sky',
      label: 'Sky over Set',
      description:
        'Another hour and weather for a set: sun or moon, colours of the sky, mist, clouds, stars, northern ' +
        'lights; windows and lamps burn when it is dark. The scenes that play in the set (else the project) ' +
        'get the sky. Returns {light, sun: {elevation, rotation}, objects, faces, instances, warnings?}.',
      category: 'Sets',
      redoable: true,
      schema: skySchema,
      poll: pollObjectMode,
      execute: skyOverSet,
    }),
  );
}
