import { z } from 'zod';
import { BEGINS, STOPS, weatherTold } from '../audio/picture/weather';
import type { SceneDoc } from '../doc/scene-doc';
import { getShots } from '../desk/shots';
import type { GroundCover, GroundState, SceneHour, WorldSettings } from '../doc/types';
import { leavesAnything } from '../render/plain-ground';
import { GROUND_PARTS, groundAtFrame, groundedWorld, withGroundKeys } from '../eval/ground';
import { parseFountain } from '../film/fountain';
import { refuse, sceneNumberParam } from '../film/params';
import { scriptScenes } from '../film/scenes';
import { keepApproved, settledInScene } from '../film/settled';
import { EFFECT_OPTION_DEFAULTS, removeEffect, writeEffect } from '../fx/effects';
import { keepToScenes } from '../fx/home';
import { worldOf } from '../look/world-clouds';
import { defineOperator, type OperatorRegistry } from '../operators/registry';
import type { OperatorContext } from '../operators/context';
import { OWN_HOUR, askedOf, writeHour, yearOf, type HourRequest } from './light/hours';
import { TIMES_OF_DAY } from './light/times';
import { readSet } from './write';

/*
 * Weather on a place (docs/film-sets.md, "Weather"): how wet and how snowed in it is, as numbers of a scene's world
 * (`world.ground_set`), and a whole weather in one call, with what falls, the light and the clouds (`set.weather`).
 */

const DRY: GroundCover = { wet: 0, puddles: 0, snow: 0 };
const r2 = (x: number) => Math.round(x * 100) / 100;
const share = (what: string) => z.number().min(0).max(1).optional().describe(what);

const has = (g: GroundState): boolean => !!g.panes || !!g.prints || leavesAnything(g);

/** Writes the ground of a scene, or of the project, by what it was. */
function writeGround(doc: SceneDoc, scene: string | undefined, g: GroundState | null): void {
  const { write } = worldOf(doc, scene);
  // (a scene that is dry says so, else it would be as wet as the project)
  write({ ground: g && has(g) ? g : scene !== undefined && doc.getWorld().ground ? { ...DRY } : null });
}

/** The shots of a script scene in the order of the film; without a scene all. */
const shotsOf = (doc: SceneDoc, scene: string | undefined) =>
  getShots(doc).filter((s) => s.enabled && (scene === undefined || doc.getShotFilm(s.id).scene === scene));

/** What a scene's ground is like at some frames, as a list for who cannot see it. */
function groundSeen(doc: SceneDoc, scene: string | undefined) {
  const { world } = worldOf(doc, scene);
  const shots = shotsOf(doc, scene);
  const frames = shots.length
    ? [shots[0].frame_start, shots[shots.length - 1].frame_end]
    : [doc.getScene().frame_start, doc.getScene().frame_end];
  return [...new Set(frames)].map((frame) => {
    const g = groundedWorld(doc, world as WorldSettings, frame, shots[0]?.id).ground;
    return { frame, wet: r2(g?.wet ?? 0), puddles: r2(g?.puddles ?? 0), snow: r2(g?.snow ?? 0) };
  });
}

/** Has what falls in some scenes wet them and snow them in (fx.add of rain and snow). */
export function letFall(doc: SceneDoc, scenes: readonly string[], falls: boolean): void {
  for (const scene of scenes.length ? scenes : [undefined]) {
    if (scene !== undefined && !doc.getFilm().scenes[scene]) continue;
    const { world } = worldOf(doc, scene);
    const g = world.ground ?? { ...DRY };
    if (!!g.falls !== falls) writeGround(doc, scene, { ...g, falls });
  }
}

const groundSchema = z.object({
  scene: sceneNumberParam
    .optional()
    .describe('Number of a scene of the script; default: the world of the project'),
  wet: share('How wet everything under the open sky is: 0.3 damp, 1 soaked (default unchanged)'),
  puddles: share('How much level ground puddles take, at 1 about half of it (default unchanged)'),
  snow: share(
    'How much snow lies: 0.3 in the joints and hollows, 0.6 a thin cover with stones in it, 1 everything (default unchanged)',
  ),
  people: share(
    'How wet people are wherever they are, also under a roof: who comes in from the rain; 0: as the sky over them has it',
  ),
  falls: z
    .boolean()
    .optional()
    .describe(
      'Whether the rain and the snow of the scene wet and cover it by themselves (default unchanged; fx.add turns it on)',
    ),
  at: z
    .number()
    .min(-1e6)
    .max(1e6)
    .optional()
    .describe('Scene frame the numbers are keyed at, so that they change; default: they hold all the time'),
  seconds: z
    .number()
    .min(0)
    .max(36_000)
    .default(0)
    .describe('With `at`: the change begins there and takes this long'),
  remove: z.boolean().default(false).describe('Take all of it away: the place is as it was built'),
});

function setGround(ctx: OperatorContext, p: z.output<typeof groundSchema>) {
  const { doc } = ctx;
  const { world } = worldOf(doc, p.scene);
  if (p.scene !== undefined) keepApproved(doc, settledInScene(doc, p.scene), 'PICTURE', 'its weather stays');
  if (p.remove) {
    writeGround(doc, p.scene, null);
    return { scene: p.scene ?? null, ground: null, seen: groundSeen(doc, p.scene) };
  }
  if ([p.wet, p.puddles, p.snow, p.people, p.falls].every((x) => x === undefined))
    refuse('Say what changes: wet, puddles, snow, people or falls, or `remove`');
  const g: GroundState = { ...(world.ground ?? DRY) };
  for (const k of ['rain', 'snowing', 'time'] as const) delete g[k];
  if (p.people !== undefined) g.people = p.people;
  if (p.falls !== undefined) g.falls = p.falls;
  const given = Object.fromEntries(
    GROUND_PARTS.flatMap((k) => (p[k] === undefined ? [] : [[k, p[k]]])),
  ) as Partial<GroundCover>;
  if (Object.keys(given).length)
    if (p.at === undefined) {
      Object.assign(g, given);
      if (g.keys) {
        // (what is not named keeps its keys)
        g.keys = g.keys.map((k) => ({ ...k, ...given }));
        if (GROUND_PARTS.every((k) => given[k] !== undefined)) delete g.keys;
      }
    } else {
      const fps = doc.getScene().fps || 24;
      const end = p.at + Math.round(p.seconds * fps);
      const before = groundAtFrame(g, p.at);
      const first = g.keys?.length || end > p.at ? [] : [{ frame: p.at - 1, ...before }];
      g.keys = withGroundKeys(g.keys ?? [], [
        ...first,
        ...(end > p.at ? [{ frame: p.at, ...before }] : []),
        { frame: end, ...groundAtFrame(g, end), ...given },
      ]);
    }
  writeGround(doc, p.scene, g);
  return {
    scene: p.scene ?? null,
    ground: worldOf(doc, p.scene).world.ground ?? null,
    seen: groundSeen(doc, p.scene),
  };
}

// ---------------------------------------------------------------- a whole weather

export const WEATHERS = ['RAIN', 'AFTER_RAIN', 'SNOW', 'SNOWED_IN', 'THAW', 'DRY'] as const;
export type WeatherKind = (typeof WEATHERS)[number];

/** Custom property of an effect that belongs to the weather of a scene. */
const WEATHER_PROP = 'set_weather';

interface Recipe {
  /** What lies when it begins and, over `from` to `to`, when it ends, at an amount of 1. */
  first: GroundCover;
  last?: GroundCover;
  /** The effect at an amount of 0 to 1. */
  effect?: (amount: number) => { preset: string; intensity: number };
  /** The hour of a scene that plays by day. */
  time?: (amount: number) => string;
  clouds?: (amount: number) => NonNullable<WorldSettings['clouds']>;
}

const RECIPES: Readonly<Record<Exclude<WeatherKind, 'DRY'>, Recipe>> = {
  RAIN: {
    first: DRY,
    effect: (a) =>
      a > 0.7 ? { preset: 'downpour', intensity: a / 0.85 } : { preset: 'rain', intensity: 0.3 + a * 1.4 },
    time: (a) => (a > 0.85 ? 'STORM' : 'OVERCAST'),
    clouds: (a) => ({ kind: a > 0.85 ? 'STORM' : 'OVERCAST', amount: 0.9, seed: 3, speed: 14 }),
  },
  AFTER_RAIN: {
    first: { wet: 0.95, puddles: 0.8, snow: 0 },
    last: { wet: 0.35, puddles: 0.6, snow: 0 },
    clouds: () => ({ kind: 'BANKS', amount: 0.55, seed: 3, speed: 10 }),
  },
  SNOW: {
    first: DRY,
    effect: (a) =>
      a > 0.8 ? { preset: 'blizzard', intensity: a } : { preset: 'snow', intensity: 0.4 + a * 1.2 },
    time: () => 'SNOW_LIGHT',
    clouds: () => ({ kind: 'OVERCAST', amount: 0.9, seed: 3, speed: 8 }),
  },
  SNOWED_IN: {
    first: { wet: 0, puddles: 0, snow: 1 },
    clouds: () => ({ kind: 'HIGH', amount: 0.35, seed: 3, speed: 6 }),
  },
  THAW: {
    first: { wet: 0.9, puddles: 0.45, snow: 0.6 },
    last: { wet: 1, puddles: 0.8, snow: 0.2 },
    clouds: () => ({ kind: 'BANKS', amount: 0.6, seed: 3, speed: 9 }),
  },
};

const weatherSchema = z.object({
  kind: z
    .enum([...WEATHERS, 'SCRIPT'])
    .describe(
      'RAIN: it rains, and the place gets wet; AFTER_RAIN: wet with puddles, and it dries; SNOW: it snows, and the snow settles; ' +
        'SNOWED_IN: deep snow and a clear sky; THAW: wet, with snow left in patches; DRY: takes all of it away; ' +
        'SCRIPT: what the words of each scene tell of',
    ),
  scene: z
    .union([sceneNumberParam, z.array(sceneNumberParam).min(1).max(500)])
    .optional()
    .describe('Number of a scene of the script, or several; default: the project (SCRIPT: every scene)'),
  amount: z
    .number()
    .min(0.1)
    .max(1)
    .default(0.6)
    .describe('How much of it: 0.2 a drizzle, a dusting; 0.6 as one knows it; 1 a downpour, deep snow'),
  from: z
    .number()
    .min(-1e6)
    .max(1e6)
    .optional()
    .describe('Scene frame it begins at; default: it has been so for long when the scene begins'),
  to: z
    .number()
    .min(-1e6)
    .max(1e6)
    .optional()
    .describe('Scene frame at which rain or snowfall ends, or what dries and thaws is through with it'),
  light: z
    .boolean()
    .default(true)
    .describe(
      'Gives a scene the light and the clouds that go with it; an hour of the dark stays (the project keeps its own)',
    ),
  effect: z.boolean().default(true).describe('RAIN and SNOW: whether drops and flakes are seen falling'),
});

/** Places without a sky over them. */
const SHELTERED: ReadonlySet<string> = new Set(['CAVE', 'UNDERWATER', 'SPACE']);

type Wish = Omit<z.output<typeof weatherSchema>, 'kind' | 'scene'> & { kind: WeatherKind };

/** What the words of a scene tell of: the first kind that fits, with the frames it begins and ends at. */
function toldBy(doc: SceneDoc, scene: string, words: string): (Partial<Wish> & { kind: WeatherKind }) | null {
  const told = weatherTold(words);
  const most = (k: 'rain' | 'snow') => Math.max(0, ...told.says.map((w) => w[k] ?? 0));
  const [rain, snow] = [most('rain'), most('snow')];
  const falls = snow > rain ? 'snow' : 'rain';
  if (!(rain || snow))
    return told.over.includes('rain')
      ? { kind: 'AFTER_RAIN' }
      : told.over.includes('snow') ||
          /\b(?:snowed[- ]in|deep snow|snow lies|snow-?covered|under snow)\b/i.test(words)
        ? { kind: 'SNOWED_IN' }
        : null;
  const at = (re: RegExp) => shotsOf(doc, scene).find((s) => re.test(doc.getShotFilm(s.id).plan?.text ?? ''));
  const [begins, stops] = [at(BEGINS[falls]), at(STOPS[falls])];
  return {
    kind: falls === 'snow' ? 'SNOW' : 'RAIN',
    amount: Math.min(1, Math.max(rain, snow) * 1.05),
    ...(begins ? { from: begins.frame_start } : {}),
    ...(stops && stops !== begins ? { to: Math.round((stops.frame_start + stops.frame_end) / 2) } : {}),
  };
}

const isDark = (h: SceneHour | null | undefined): boolean => {
  const light = h && TIMES_OF_DAY[h.time]?.light;
  return light === 'NIGHT' || light === 'DUSK';
};

/** The hour a weather stood in the place of, in the season the scene has by now. */
function hourBefore(was: HourRequest | null, now: SceneHour): HourRequest | null {
  const year = yearOf(now);
  return was || Object.keys(year).length ? { ...(was ?? { time: OWN_HOUR }), ...year } : null;
}

/** Takes the weather of a scene away again: its effects, its light, its clouds. */
function clearWeather(doc: SceneDoc, scene: string | undefined): void {
  const mine = doc
    .listObjects()
    .filter((o) => o.custom_props[WEATHER_PROP] === (scene ?? '') && o.effect)
    .map((o) => o.id);
  for (const id of mine) removeEffect(doc, id);
  const was = scene === undefined ? null : doc.getFilm().scenes[scene]?.weather;
  if (scene === undefined || !was) return;
  const info = doc.getFilm().scenes[scene];
  // (an hour somebody has given it since stays)
  if (was.time && info.hour?.time === was.time)
    writeHour(doc, { scene }, hourBefore(was.hour as HourRequest | null, info.hour), info.set);
  const { scenes } = doc.getFilm();
  const { weather: _, world, ...rest } = scenes[scene];
  const now = { ...world };
  if (was.sky) {
    delete now.clouds;
    Object.assign(now, was.sky);
  }
  doc.updateFilm({ scenes: { ...scenes, [scene]: { ...rest, world: world ? now : null } } });
}

function giveWeather(ctx: OperatorContext, scene: string | undefined, w: Wish) {
  const { doc } = ctx;
  worldOf(doc, scene);
  const set = scene === undefined ? null : doc.getFilm().scenes[scene].set;
  const kind = set ? readSet(doc, set)?.info.kind : undefined;
  if (kind && SHELTERED.has(kind) && w.kind !== 'DRY')
    refuse(`Scene ${scene} plays in a ${kind} set, where no weather comes: name a scene under the sky`);
  if (w.from !== undefined && w.to !== undefined && w.to <= w.from) refuse('`to` has to come after `from`');
  clearWeather(doc, scene);
  if (w.kind === 'DRY') {
    writeGround(doc, scene, null);
    return { scene: scene ?? null, kind: w.kind, ground: null, seen: groundSeen(doc, scene) };
  }
  const recipe = RECIPES[w.kind];
  const a = w.amount;
  const scaled = (g: GroundCover): GroundCover => ({
    wet: r2(Math.min(1, g.wet * (0.55 + 0.75 * a))),
    puddles: r2(Math.min(1, (g.puddles * a) / 0.6)),
    snow: r2(Math.min(1, g.snow * (0.45 + 0.9 * a))),
  });
  const shots = shotsOf(doc, scene);
  const { frame_start, frame_end } = doc.getScene();
  const first = shots[0]?.frame_start ?? frame_start;
  const last = shots.length ? Math.max(...shots.map((s) => s.frame_end)) : frame_end;

  // what lies
  let ground: GroundState = { ...scaled(recipe.first) };
  let effect: { id: string; preset: string } | null = null;
  if (recipe.effect) {
    ground.falls = true;
    const { preset, intensity } = recipe.effect(a);
    const id = doc.addObject({
      type: 'EMPTY',
      name: `${w.kind === 'SNOW' ? 'Snow' : 'Rain'}${scene === undefined ? '' : ` of Scene ${scene}`}`,
      empty_display_type: 'SPHERE',
      empty_display_size: 0.2,
      custom_props: { [WEATHER_PROP]: scene ?? '' },
    });
    if (scene !== undefined) keepToScenes(doc, id, [scene]);
    const from = w.from ?? (w.to === undefined ? null : first - 1);
    writeEffect(doc, id, {
      preset,
      options: {
        ...EFFECT_OPTION_DEFAULTS,
        intensity: r2(intensity),
        frame: from,
        length: w.to === undefined || from === null ? null : Math.max(1, w.to - from),
      },
      emitters: {},
    });
    if (!w.effect) {
      // (unseen, it still wets the ground)
      const o = doc.getObject(id)!;
      doc.updateObject(id, {
        particle_systems: o.particle_systems.map((s) => ({ ...s, show_render: false, show_viewport: false })),
      });
    }
    effect = { id, preset };
  } else if (recipe.last && (w.from !== undefined || w.to !== undefined)) {
    const from = w.from ?? first;
    ground.keys = [
      { frame: from, ...scaled(recipe.first) },
      { frame: Math.max(from + 1, w.to ?? last), ...scaled(recipe.last) },
    ];
  } else if (w.kind === 'SNOWED_IN' && w.from !== undefined)
    ground = {
      ...DRY,
      keys: [
        { frame: w.from - 1, ...DRY },
        { frame: w.from, ...scaled(recipe.first) },
      ],
    };
  // (drops on panes and prints of feet are effects of their own: fx.pane_drops, fx.footprints)
  const { panes, prints } = worldOf(doc, scene).world.ground ?? {};
  writeGround(doc, scene, { ...ground, ...(panes && { panes }), ...(prints && { prints }) });

  // the light that goes with it
  let time: string | null = null;
  if (w.light && scene !== undefined) {
    const info = doc.getFilm().scenes[scene];
    const set = info.set ? readSet(doc, info.set) : null;
    const wanted = recipe.time?.(a);
    const own = info.world?.clouds;
    if (wanted && !isDark(info.hour) && set?.info.world?.environment === 'SKY') {
      writeHour(doc, { scene }, { ...yearOf(info.hour), time: wanted }, info.set);
      time = wanted;
    }
    const { world, write } = worldOf(doc, scene);
    const sky = world.environment === 'SKY' && !!recipe.clouds;
    if (sky) write({ clouds: recipe.clouds!(a) });
    const { scenes } = doc.getFilm();
    const weather = {
      kind: w.kind,
      time,
      hour: info.hour ? askedOf(info.hour) : null,
      ...(sky ? { sky: own === undefined ? {} : { clouds: own } } : {}),
    };
    doc.updateFilm({ scenes: { ...scenes, [scene]: { ...scenes[scene], weather } } });
  }
  return {
    scene: scene ?? null,
    kind: w.kind,
    effect,
    time,
    ground: worldOf(doc, scene).world.ground ?? null,
    seen: groundSeen(doc, scene),
  };
}

function setWeather(ctx: OperatorContext, p: z.output<typeof weatherSchema>) {
  const { doc } = ctx;
  const { kind, scene, ...wish } = p;
  const asked = scene === undefined ? [] : [...new Set([scene].flat())];
  if (kind === 'SCRIPT') {
    const script = scriptScenes(parseFountain(doc.getScript()));
    if (!script.length) refuse('The film has no script that could tell of the weather', 'POLL_FAILED');
    const done = script
      .filter((s) => doc.getFilm().scenes[s.number] && (!asked.length || asked.includes(s.number)))
      .flatMap((s) => {
        if (s.int_ext === 'INT' || settledInScene(doc, s.number).length) return [];
        const told = toldBy(doc, s.number, [s.heading, ...s.action].join('\n'));
        return told ? [giveWeather(ctx, s.number, { ...wish, ...told })] : [];
      });
    return { done };
  }
  const targets = asked.length ? asked : [undefined];
  for (const s of asked) keepApproved(doc, settledInScene(doc, s), 'PICTURE', 'its weather stays');
  return { done: targets.map((s) => giveWeather(ctx, s, { ...wish, kind })) };
}

export function registerWeather(reg: OperatorRegistry): void {
  reg.register(
    defineOperator({
      id: 'world.ground_set',
      label: 'Set Wet and Snow',
      description:
        'How wet and how snowed in the places of a scene are, for pictures of the film: stone, earth, wood and cloth under the ' +
        'open sky get dark and shine, puddles stand on level ground, snow lies on what looks up; under roofs and trees it is dry. ' +
        'With `at` the numbers are keyed, so that a street dries. set.weather does it with rain, clouds and light in one call. ' +
        'Returns {scene, ground, seen: [{frame, wet, puddles, snow}] at its first and last frame}.',
      category: 'World',
      redoable: true,
      schema: groundSchema,
      execute: setGround,
    }),
  );
  reg.register(
    defineOperator({
      id: 'set.weather',
      label: 'Weather',
      description:
        'A weather on the place of a scene, in one call: what falls (fx.add rain, downpour, snow, blizzard), what it leaves on the ground ' +
        '(world.ground_set), the light and the clouds. Another call replaces it, DRY takes it back. `from` and `to` ' +
        'let it begin and end in the scene: the street gets wet, and dries. Returns {done: [{scene, kind, effect, time, ground, ' +
        'seen: [{frame, wet, puddles, snow}]}]}.',
      category: 'Sets',
      redoable: true,
      schema: weatherSchema,
      execute: setWeather,
    }),
  );
}
