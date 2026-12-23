import { z } from 'zod';
import type { ParticleSystemData } from '../doc/types';
import { MAX_EMITTER_PARTICLES, SPRITE_SHAPES, type SpriteShape } from './types';

/*
 * Settings of an emitter: a particle system of type EMITTER, whose particles are born, move, change and
 * die (its older sibling scatters things over a surface, instancing/settings.ts). They are stored in
 * `ObjectData.particle_systems[].emitter`, only what differs from the defaults, and read through
 * `normalizeEmitterSettings`, which never fails: what is missing or wrong takes its default.
 *
 * Lengths are metres and times seconds at the emitter's own scale: an object scaled by s makes an effect
 * s times as large that moves as large things do, √s times as slow.
 */

/** Where the particles are born. */
export const EMITTER_SHAPES = ['POINT', 'BOX', 'SPHERE', 'DISC', 'SURFACE', 'VOLUME', 'VIEW', 'SKY'] as const;
export type EmitterShape = (typeof EMITTER_SHAPES)[number];

/** What a sub-emitter's particles are born from: along the other's flight, at its end, where it lands. */
export const EMITTER_EVENTS = ['TRAIL', 'DEATH', 'HIT'] as const;
export type EmitterEvent = (typeof EMITTER_EVENTS)[number];

export interface EmitterBurst {
  /** Scene frame. */
  frame: number;
  count: number;
  /** How often, and the frames between. */
  repeat: number;
  every: number;
}

export interface EmitterSource {
  /** Name of an emitter of the same object. */
  system: string;
  on: EmitterEvent;
  /** DEATH and HIT: particles per event. */
  count: number;
}

type V3 = [number, number, number];

export interface EmitterSettings {
  // births
  rate: number;
  bursts: EmitterBurst[];
  frame_start: number | null;
  frame_end: number | null;
  lifetime: number;
  lifetime_random: number;
  source: EmitterSource | null;
  seed: number;
  // place
  emit_from: EmitterShape;
  extent: V3;
  fill: number;
  mesh_of: string;
  offset: V3;
  arms: number;
  arm_speed: number;
  count: number;
  shelter: boolean;
  on_ground: boolean;
  // start
  velocity: V3;
  spread: number;
  speed: number;
  speed_random: number;
  inherit_velocity: number;
  follow: boolean;
  // flight
  gravity: number;
  drag: number;
  wind: V3;
  turbulence: number;
  turbulence_size: number;
  turbulence_speed: number;
  orbit: number;
  pull: number;
  sway: number;
  sway_rate: number;
  // ground
  collide: 'NONE' | 'PLANE' | 'SCENE';
  ground: number;
  bounce: number;
  friction: number;
  on_hit: 'BOUNCE' | 'STICK' | 'DIE';
  // picture
  draw: 'SPRITES' | 'OBJECTS' | 'NONE';
  shape: SpriteShape;
  size: number;
  size_random: number;
  size_over_life: number[];
  aspect: number;
  stretch: number;
  spin: number;
  flat: boolean;
  colors: V3[];
  color_mode: 'LIFE' | 'PICK';
  color_random: number;
  opacity: number;
  opacity_over_life: number[];
  ragged: number;
  emission: number;
  heat_over_life: number[];
  heat_colors: V3[];
  lit: number;
  blend: 'ALPHA' | 'ADD';
  softness: number;
  twinkle: number;
  twinkle_rate: number;
  // objects
  objects: string[];
  tumble: number;
  settle: boolean;
}

const vec3 = (limit: number) =>
  z.tuple([
    z.number().min(-limit).max(limit),
    z.number().min(-limit).max(limit),
    z.number().min(-limit).max(limit),
  ]);
const colour = z.tuple([z.number().min(0).max(100), z.number().min(0).max(100), z.number().min(0).max(100)]);
const overLife = z.array(z.number().min(0).max(100)).min(1).max(16);

const FIELDS = {
  rate: z
    .number()
    .min(0)
    .max(1e5)
    .describe('Particles born per second (with source.on TRAIL: per second of each particle it follows).'),
  bursts: z
    .array(
      z.strictObject({
        frame: z.number().min(-1e6).max(1e6).describe('Scene frame at which they are born.'),
        count: z.number().int().min(0).max(MAX_EMITTER_PARTICLES).describe('Particles born at once.'),
        repeat: z.number().int().min(1).max(10000).default(1).describe('How often the burst comes.'),
        every: z.number().min(0.1).max(1e6).default(24).describe('Frames from one repetition to the next.'),
      }),
    )
    .max(64)
    .describe('Particles born all at once, on top of the rate: [{frame, count, repeat, every}].'),
  frame_start: z
    .number()
    .min(-1e6)
    .max(1e6)
    .nullable()
    .describe('First scene frame of births; null: it has always been running (smoke is already in the air).'),
  frame_end: z.number().min(-1e6).max(1e6).nullable().describe('Frame at which births stop; null: never.'),
  lifetime: z
    .number()
    .min(0)
    .max(600)
    .describe(
      'Seconds a particle lives. VIEW and SKY: seconds until it comes again elsewhere (0: it stays).',
    ),
  lifetime_random: z.number().min(0).max(1).describe('Share by which a life may be shorter.'),
  source: z
    .strictObject({
      system: z.string().min(1).describe('Name of the other emitter, on the same object.'),
      on: z
        .enum(EMITTER_EVENTS)
        .describe(
          'TRAIL: along its flight, by `rate`; DEATH: where it ends; HIT: where it meets the ground.',
        ),
      count: z.number().int().min(0).max(5000).default(1).describe('Particles per death or hit.'),
    })
    .nullable()
    .describe('Born from the particles of another emitter (sparks behind a rocket, its burst) instead.'),
  seed: z.number().int().describe('Same seed and settings, same particles.'),
  emit_from: z
    .enum(EMITTER_SHAPES)
    .describe(
      'Where they are born: POINT, BOX, SPHERE or DISC (in the XY plane) of size `extent`; SURFACE or VOLUME of ' +
        "the object's mesh; VIEW: everywhere in a box of size `extent` around whichever camera looks (weather); " +
        'SKY: far away in the sky above the camera (stars).',
    ),
  extent: vec3(1e5).describe('Half size (BOX) or radii (SPHERE, DISC) in x, y, z; VIEW: edges of the box.'),
  fill: z
    .number()
    .min(0)
    .max(1)
    .describe('SPHERE, DISC: 1 = anywhere inside, 0 = on the outside only (a ring, a shell).'),
  mesh_of: z
    .string()
    .describe("SURFACE, VOLUME: id or name of another object whose mesh is meant ('': the object's own)."),
  offset: vec3(1e5).describe("Moves the place of birth, along the object's axes."),
  arms: z
    .number()
    .int()
    .min(0)
    .max(64)
    .describe('SPHERE, DISC: births come from this many points of the outside, evenly spaced (0: from all).'),
  arm_speed: z.number().min(-200).max(200).describe('How fast these points go round (radians per second).'),
  count: z.number().min(0).max(MAX_EMITTER_PARTICLES).describe('VIEW, SKY: particles there at once.'),
  shelter: z.boolean().describe('VIEW: none under roofs and indoors (whatever stands still covers).'),
  on_ground: z.boolean().describe('VIEW: they lie on the ground and on roofs, offset[2] above.'),
  velocity: vec3(1000).describe("Start velocity (m/s) along the object's axes; VIEW: how they drift."),
  spread: z.number().min(0).max(Math.PI).describe('Half angle (radians) of the cone around `velocity`.'),
  speed: z
    .number()
    .min(-1000)
    .max(1000)
    .describe('Start speed (m/s) outwards: from the middle of the shape, off the surface.'),
  speed_random: z.number().min(0).max(1).describe('Share by which a particle may start slower.'),
  inherit_velocity: z
    .number()
    .min(-10)
    .max(10)
    .describe('Share of the velocity of the emitter (or of the particle it is born from) it starts with.'),
  follow: z.boolean().describe('The particles move along with the emitter instead of staying behind.'),
  gravity: z.number().min(-10).max(10).describe("Share of the scene's gravity; negative: it rises."),
  drag: z.number().min(0).max(100).describe('How fast it takes the speed of the air (1/s).'),
  wind: vec3(200).describe('Speed of the air (m/s, world axes); needs drag. VIEW: added to the drift.'),
  turbulence: z.number().min(0).max(100).describe('How fast eddies carry it aside (m/s).'),
  turbulence_size: z.number().min(0.001).max(1000).describe('Size of the eddies (m).'),
  turbulence_speed: z.number().min(0).max(20).describe('How fast the eddies change (per second).'),
  orbit: z.number().min(-200).max(200).describe("Turns around the object's Z axis (radians per second)."),
  pull: z
    .number()
    .min(-20)
    .max(20)
    .describe('Drawn towards that axis, by this share per second (< 0: away).'),
  sway: z.number().min(0).max(100).describe('Swings from side to side by this many metres, as leaves do.'),
  sway_rate: z.number().min(0).max(50).describe('Swings per second.'),
  collide: z
    .enum(['NONE', 'PLANE', 'SCENE'])
    .describe('What it meets: PLANE, the height `ground`; SCENE, the top surfaces of whatever stands still.'),
  ground: z.number().min(-1e5).max(1e5).describe('PLANE: height of the ground (world z).'),
  bounce: z.number().min(0).max(1).describe('Share of its speed it keeps when it bounces.'),
  friction: z.number().min(0).max(1).describe('Share of its speed along the ground it loses there.'),
  on_hit: z
    .enum(['BOUNCE', 'STICK', 'DIE'])
    .describe('BOUNCE (a few times, then it lies), STICK (lies at once) or DIE (is gone).'),
  draw: z
    .enum(['SPRITES', 'OBJECTS', 'NONE'])
    .describe('SPRITES (soft pictures of `shape`), OBJECTS (copies of `objects`) or NONE (only a source).'),
  shape: z.enum(SPRITE_SHAPES).describe('What a sprite shows.'),
  size: z.number().min(0).max(1e4).describe('Half width of a sprite (m); OBJECTS: factor on their size.'),
  size_random: z.number().min(0).max(1).describe('Share by which a particle may be smaller.'),
  size_over_life: overLife.describe('Factors on the size, evenly spread over its life, e.g. [0.3, 1, 0].'),
  aspect: z.number().min(0.05).max(20).describe('FLAME: height over width.'),
  stretch: z.number().min(0).max(10).describe('SPARK, STREAK, DROP: seconds of its motion it is drawn over.'),
  spin: z.number().min(-200).max(200).describe('Turns by up to this (radians per second), either way.'),
  flat: z
    .boolean()
    .describe("The sprites lie in the object's XY plane (rings) instead of facing the viewer."),
  colors: z
    .array(colour)
    .min(1)
    .max(16)
    .describe('Colours, scene-linear rgb: over its life, evenly spread, or one of them each (color_mode).'),
  color_mode: z.enum(['LIFE', 'PICK']).describe('LIFE: it goes through the colours; PICK: it keeps one.'),
  color_random: z.number().min(0).max(1).describe('Share by which a particle may be darker.'),
  opacity: z.number().min(0).max(1).describe('Opacity at its strongest.'),
  opacity_over_life: overLife.describe('Factors on the opacity over its life, e.g. [0, 1, 0].'),
  ragged: z.number().min(0).max(1).describe('SMOKE, MIST, FLAME: from smooth (0) to torn edges (1).'),
  emission: z.number().min(0).max(1000).describe('Light it gives, as a factor on its colour.'),
  heat_over_life: overLife.describe('FLAME and glowing SMOKE: how hot it is over its life (0: no glow).'),
  heat_colors: z
    .array(colour)
    .min(2)
    .max(16)
    .describe('Colours of heat from cold to hot, scene-linear rgb, before `emission`.'),
  lit: z.number().min(0).max(1).describe("How much the scene's lights shade it: 0 its own colour … 1."),
  blend: z.enum(['ALPHA', 'ADD']).describe('ALPHA covers what is behind it, ADD only adds light.'),
  softness: z.number().min(0).max(1000).describe('Metres over which it fades where it meets a surface.'),
  twinkle: z.number().min(0).max(1).describe('How much it blinks: 0 not … 1 goes out in between.'),
  twinkle_rate: z.number().min(0).max(60).describe('Blinks per second.'),
  objects: z
    .array(z.string())
    .max(64)
    .describe('OBJECTS: ids (or names) of objects or collections; each particle is a copy of one of them.'),
  tumble: z
    .number()
    .min(0)
    .max(200)
    .describe('OBJECTS, LEAF, PETAL, PAPER: how fast it turns over (radians per second).'),
  settle: z.boolean().describe('OBJECTS: comes to lie flat on the ground (leaves, coins, paper).'),
} as const;

type FieldName = keyof typeof FIELDS;

/** Names of an emitter's settings. */
export const EMITTER_SETTING_NAMES = Object.keys(FIELDS) as FieldName[];

export const EMITTER_DEFAULTS: Readonly<EmitterSettings> = Object.freeze({
  rate: 0,
  bursts: [],
  frame_start: null,
  frame_end: null,
  lifetime: 2,
  lifetime_random: 0.3,
  source: null,
  seed: 0,
  emit_from: 'POINT',
  extent: [0.5, 0.5, 0.5] as V3,
  fill: 1,
  mesh_of: '',
  offset: [0, 0, 0] as V3,
  arms: 0,
  arm_speed: 0,
  count: 500,
  shelter: false,
  on_ground: false,
  velocity: [0, 0, 0] as V3,
  spread: 0,
  speed: 0,
  speed_random: 0.3,
  inherit_velocity: 0,
  follow: false,
  gravity: 0,
  drag: 0,
  wind: [0, 0, 0] as V3,
  turbulence: 0,
  turbulence_size: 1,
  turbulence_speed: 0.3,
  orbit: 0,
  pull: 0,
  sway: 0,
  sway_rate: 0.5,
  collide: 'NONE',
  ground: 0,
  bounce: 0.4,
  friction: 0.3,
  on_hit: 'BOUNCE',
  draw: 'SPRITES',
  shape: 'SOFT',
  size: 0.05,
  size_random: 0.4,
  size_over_life: [1],
  aspect: 1.6,
  stretch: 0.02,
  spin: 0,
  flat: false,
  colors: [[1, 1, 1]] as V3[],
  color_mode: 'LIFE',
  color_random: 0,
  opacity: 1,
  opacity_over_life: [0, 1, 1, 0],
  ragged: 0.5,
  emission: 0,
  heat_over_life: [0],
  heat_colors: [
    [0.2, 0.008, 0],
    [0.5, 0.04, 0.001],
    [0.85, 0.16, 0.004],
    [1.1, 0.42, 0.02],
    [1.5, 0.95, 0.16],
  ] as V3[],
  lit: 1,
  blend: 'ALPHA',
  softness: 0.1,
  twinkle: 0,
  twinkle_rate: 1,
  objects: [],
  tumble: 0,
  settle: false,
} satisfies EmitterSettings);

/** Settings to change, each checked, none filled in: the input of `fx.emitter`. Unknown names fail. */
export const EmitterPatchSchema = z.strictObject(
  Object.fromEntries(
    EMITTER_SETTING_NAMES.map((k) => [k, (FIELDS[k] as z.ZodType).optional().describe(describeField(k))]),
  ) as { [K in FieldName]: z.ZodOptional<(typeof FIELDS)[K]> },
);
export type EmitterPatch = Partial<EmitterSettings>;

function describeField(k: FieldName): string {
  return `${FIELDS[k].description ?? ''} Default ${JSON.stringify(EMITTER_DEFAULTS[k])}.`;
}

/** The limits of the numbers among the settings, which their keys may leave. */
const RANGES = new Map<string, [number, number]>();
for (const k of EMITTER_SETTING_NAMES) {
  const f = FIELDS[k] as unknown;
  if (f instanceof z.ZodNumber) RANGES.set(k, [f.minValue ?? -Infinity, f.maxValue ?? Infinity]);
}

/**
 * The full settings of an emitter from what is stored of them (or animated, or written by hand):
 * numbers are brought into their limits, anything else that does not fit takes its default, with a
 * message. Never throws.
 */
export function normalizeEmitterSettings(raw: unknown): { settings: EmitterSettings; errors: string[] } {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const errors: string[] = [];
  const out: Record<string, unknown> = { ...EMITTER_DEFAULTS };
  for (const k in src) {
    if (!Object.hasOwn(FIELDS, k)) {
      errors.push(`unknown setting '${k}' ignored`);
      continue;
    }
    const v = src[k];
    if (v === undefined) continue;
    const range = RANGES.get(k);
    if (range && typeof v === 'number' && Number.isFinite(v)) {
      const n = k === 'seed' || k === 'arms' ? Math.round(v) : v;
      out[k] = n < range[0] ? range[0] : n > range[1] ? range[1] : n;
      continue;
    }
    const d = EMITTER_DEFAULTS[k as FieldName];
    // an animated switch is a number: on from 0.5
    const res = (FIELDS[k as FieldName] as z.ZodType).safeParse(
      typeof d === 'boolean' && typeof v === 'number' ? v >= 0.5 : v,
    );
    if (res.success) out[k] = res.data;
    else errors.push(`invalid ${k} ${JSON.stringify(v)}, using ${JSON.stringify(d)}`);
  }
  return { settings: out as unknown as EmitterSettings, errors };
}

/** What to store of settings: those that differ from the defaults. */
export function emitterChanges(s: EmitterPatch): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of EMITTER_SETTING_NAMES) {
    const v = s[k];
    if (v !== undefined && JSON.stringify(v) !== JSON.stringify(EMITTER_DEFAULTS[k])) out[k] = v;
  }
  return out;
}

/** Whether a particle system is an emitter (and not a scatter, instancing/). */
export function isEmitterSystem(p: unknown): p is ParticleSystemData & { type: 'EMITTER' } {
  return !!p && typeof p === 'object' && (p as ParticleSystemData).type === 'EMITTER';
}
