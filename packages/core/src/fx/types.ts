/*
 * Soft particles as the renderers draw them: squares facing the camera with a soft shape drawn in
 * them (smoke, fire, sparks, rain, snow, dust), as many as an effect needs, far cheaper than a mesh
 * each. Effects make them when the scene is evaluated (EvaluatedScene.sprites); the rasterizer, the
 * path tracer and the viewport draw them after the solid surfaces, from the back to the front, fading
 * where they meet a surface.
 */

export const SPRITE_SHAPES = [
  'SOFT', // round, soft edge: dust, glow, magic
  'SMOKE', // billowing puff with a noisy edge
  'FLAME', // tongue of fire, pointed upwards
  'SPARK', // bright core stretched along its velocity
  'STREAK', // thin line along its velocity: rain, speed lines
  'FLAKE', // small irregular disc: snow, ash
  'DROP', // round with a highlight: splashes, bubbles
  'LEAF', // turning leaf or petal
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
  /** World position, xyz each. */
  positions: Float32Array;
  /** Half width in metres. */
  sizes: Float32Array;
  /** Scene-linear colour (times `emission` where it glows) and opacity, rgba each. */
  colors: Float32Array;
  /** Turn about the view axis, radians. */
  angles?: Float32Array;
  /** World velocity (m/s), xyz each: SPARK and STREAK stretch along it. */
  velocities?: Float32Array;
  /** 0…1 per sprite: varies its noise, so that no two puffs look alike. */
  seeds?: Float32Array;
  /** Light it gives: 0 for smoke and dust, > 0 for fire and sparks. */
  emission: number;
  /** How much the scene's lights shade it: 0 (its colour as it is) … 1. */
  lit: number;
  blend: 'ALPHA' | 'ADD';
  /** Metres over which it fades where it meets a surface. */
  softness: number;
  /** STREAK and SPARK: seconds of its motion it is drawn over. */
  stretch: number;
}
