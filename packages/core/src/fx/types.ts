/*
 * Soft particles as the renderers draw them: squares facing the camera with a soft shape drawn in
 * them (smoke, fire, sparks, rain, snow, dust), as many as an effect needs, far cheaper than a mesh
 * each. Effects make them when the scene is evaluated (EvaluatedScene.sprites, fx/evaluate.ts); the
 * rasterizer (render/sprites.ts) and the viewport draw them after the solid surfaces, from the back to
 * the front, fading where they meet a surface.
 */

export const SPRITE_SHAPES = [
  'SOFT', // round, soft edge: dust, glow, a flash
  'SMOKE', // billowing puff with a lumpy edge, shaded as a ball
  'MIST', // thin torn wisp: fog, steam, spray
  'FLAME', // tongue of fire, pointed upwards; the tongues of a batch melt into one fire
  'SPARK', // bright core stretched along its velocity
  'STREAK', // thin line along its velocity: rain, speed lines
  'STAR', // glint with four points: magic, stars
  'FLAKE', // small irregular disc: snow, ash
  'DROP', // drop of water stretched along its velocity: splashes, fountains
  'BUBBLE', // thin shining shell
  'RING', // ring growing outwards: ripples, shock waves
  'LEAF', // pointed leaf with a midrib
  'PETAL', // rounded petal
  'PAPER', // oblong slip of paper: confetti
] as const;
export type SpriteShape = (typeof SPRITE_SHAPES)[number];

/** Sprites of one effect at one frame. Arrays hold `count` entries; treat them as immutable. */
export interface SpriteBatch {
  id: string;
  /** The object whose effect it is: it is seen when that object is. */
  ownerId: string;
  /** Changes whenever the batch does (for GPU buffers). */
  key: string;
  shape: SpriteShape;
  count: number;
  /** World position, xyz each; with `around`, a place in its box or a direction in the sky. */
  positions: Float32Array;
  /** Half width in metres. */
  sizes: Float32Array;
  /** Scene-linear colour (times `emission` where it glows) and opacity, rgba each. */
  colors: Float32Array;
  /** Turn about the view axis (or the normal), radians. */
  angles?: Float32Array;
  /** World velocity (m/s), xyz each: SPARK, STREAK and DROP stretch along it. */
  velocities?: Float32Array;
  /** 0…1 per sprite: varies its noise, so that no two puffs look alike. */
  seeds?: Float32Array;
  /** 0…1 of each sprite's life: smoke and mist fray and rings thin out as they age. */
  ages?: Float32Array;
  /** Unit normals, xyz each: the sprites lie in these planes instead of facing the viewer. */
  normals?: Float32Array;
  /** Height over width (absent: 1): tongues of fire. */
  aspect?: number;
  /** SMOKE, MIST, FLAME: 0 smooth edges … 1 torn ones (absent: 0.5). */
  ragged?: number;
  /**
   * How hot each sprite is, and the colours of heat from cold to hot (rgba each, scene-linear with
   * opacity): the heat of a batch's tongues of FLAME adds up and the sum is coloured; SMOKE glows from
   * inside where it is hot.
   */
  heats?: Float32Array;
  ramp?: Float32Array;
  /** Light it gives: 0 for smoke and dust, > 0 for fire and sparks. */
  emission: number;
  /** How much the scene's lights shade it: 0 (its colour as it is) … 1. */
  lit: number;
  blend: 'ALPHA' | 'ADD';
  /** Metres over which it fades where it meets a surface. */
  softness: number;
  /** STREAK, SPARK and DROP: seconds of its motion it is drawn over. */
  stretch: number;
  /**
   * Particles all around the viewer, wherever the camera is (weather, dust in the air, stars):
   * `placeSprites` (fx/weather.ts) puts them there for one view. Absent: the positions are the world's.
   */
  around?: SpriteSurroundings;
}

/** How the sprites of a batch surround the viewer (SpriteBatch.around). */
export interface SpriteSurroundings {
  /**
   * BOX: the positions repeat in the whole world every `size` metres, and the box of that size around
   * the viewer is drawn, so two cameras see the same drop where their boxes overlap. SKY: they are
   * directions, drawn `size[0]` metres away.
   */
  type: 'BOX' | 'SKY';
  size: [number, number, number];
  /** What the scene covers, seen from where the particles come from (rain: from above, along its fall). */
  cover: CoverMap | null;
  /**
   * FREE: nothing hides them. SHELTER: not under a roof. GROUND: they lie on what the map shows, their
   * z a height above it (splashes, mist on the ground).
   */
  use: 'FREE' | 'SHELTER' | 'GROUND';
}

/**
 * Heights of the scene's top surfaces on a grid: the highest point on each line parallel to the fall of
 * the particles. The lines are named by where they cross the plane z = 0: the point (x, y, z) lies on
 * the line of (x − slantX·z, y − slantY·z).
 */
export interface CoverMap {
  /** Corner of the first cell, cell size (m), number of cells. */
  x0: number;
  y0: number;
  cell: number;
  nx: number;
  ny: number;
  /** Highest surface per cell, x fastest; −Infinity where there is none. */
  heights: Float32Array;
  /** How far the particles move sideways per metre upwards. */
  slantX: number;
  slantY: number;
}

/** Most particles of one emitter, and of all emitters of a scene, at one frame. */
export const MAX_EMITTER_PARTICLES = 100_000;
export const MAX_SCENE_PARTICLES = 200_000;
