import type { FModifierData } from '../doc/types';
import { poseBoneOfPath } from '../armature/edit';
import type { ChannelRef } from './channels';

/*
 * Shakes: NOISE modifiers with a range, set from presets (docs/film-animation.md, "Shakes"). Strengths
 * are those of the modifier: it moves a value by about a seventh of it, at most by half.
 */

export const SHAKES = [
  'handheld',
  'rumble',
  'earthquake',
  'impact',
  'tremble',
  'alive',
  'sway',
  'float',
  'flicker',
] as const;
export type ShakePreset = (typeof SHAKES)[number];

interface ShakeLayer {
  on: 'location' | 'rotation' | 'share';
  /** Metres or radians; `share`: of the value the channel has. */
  strength: number;
  /** Seconds from one change of direction to the next, about. */
  seconds: number;
  depth?: number;
  /** How much each axis takes of it. */
  axes?: readonly [number, number, number];
  /** Bones it is on, with a share of the strength each: on an armature these and no others. */
  bones?: readonly (readonly [RegExp, number])[];
}

const LIVING = [
  [/^(spine|chest)/i, 0.35],
  [/neck/i, 0.6],
  [/^head/i, 1],
  [/shoulder|clavicle/i, 0.25],
] as const;
const COLD = [
  [/^(spine|chest)/i, 0.4],
  [/neck|^head|jaw/i, 0.8],
  [/arm|hand|finger/i, 1],
] as const;

export const SHAKE_LAYERS: Readonly<Record<ShakePreset, readonly ShakeLayer[]>> = {
  handheld: [
    { on: 'location', strength: 0.03, seconds: 0.8, depth: 1 },
    { on: 'rotation', strength: 0.012, seconds: 0.45, depth: 1 },
  ],
  rumble: [
    { on: 'location', strength: 0.012, seconds: 0.06 },
    { on: 'rotation', strength: 0.005, seconds: 0.06 },
  ],
  earthquake: [
    { on: 'location', strength: 0.2, seconds: 0.14, depth: 1, axes: [1, 1, 0.6] },
    { on: 'rotation', strength: 0.05, seconds: 0.16, depth: 1 },
  ],
  impact: [
    { on: 'location', strength: 0.3, seconds: 0.08, depth: 1 },
    { on: 'rotation', strength: 0.08, seconds: 0.08, depth: 1 },
  ],
  tremble: [{ on: 'rotation', strength: 0.1, seconds: 0.07, bones: COLD }],
  alive: [{ on: 'rotation', strength: 0.16, seconds: 1.1, depth: 1, bones: LIVING }],
  sway: [{ on: 'rotation', strength: 0.35, seconds: 1.5, axes: [1, 1, 0.3] }],
  float: [
    { on: 'location', strength: 0.4, seconds: 2.2 },
    { on: 'rotation', strength: 0.3, seconds: 2.6 },
  ],
  flicker: [{ on: 'share', strength: 0.9, seconds: 0.1, depth: 2 }],
};

/** The channels a preset is on when none are named. */
export function shakeChannels(preset: ShakePreset, object: 'ARMATURE' | 'LIGHT' | 'OTHER'): string[] {
  if (preset === 'flicker') return ['data.energy'];
  const layers = SHAKE_LAYERS[preset];
  if (object === 'ARMATURE' && layers.some((l) => l.bones)) return ['pose'];
  return layers.map((l) => (l.on === 'location' ? 'location' : 'rotation_euler'));
}

/** Strength and speed of a preset on one channel; null: it leaves the channel alone. */
export function shakeOn(
  preset: ShakePreset,
  c: ChannelRef,
  value: number,
  /** The channel was asked for by name: bones the preset does not know shake too. */
  named: boolean,
): { strength: number; seconds: number; depth: number } | null {
  const bone = poseBoneOfPath(c.path);
  const property = /(^|\.)location$/.test(c.path)
    ? 'location'
    : /(^|\.)rotation_euler$/.test(c.path)
      ? 'rotation'
      : 'share';
  const layers = SHAKE_LAYERS[preset];
  let layer = layers.find((l) => l.on === property);
  let strength: number;
  if (layer) strength = layer.strength * (layer.axes?.[c.index] ?? 1);
  else {
    // scales, lenses, brightness: a share of what they are
    if (!named || property !== 'share') return null;
    layer = layers[0];
    strength = 0.3;
  }
  if (property === 'share') strength *= Math.abs(value) || 1;
  if (bone && layer.bones) {
    const share = layer.bones.find(([re]) => re.test(bone))?.[1];
    if (share === undefined && !named) return null;
    strength *= share ?? 1;
  }
  return strength > 0 ? { strength, seconds: layer.seconds, depth: layer.depth ?? 0 } : null;
}

export interface ShakeTime {
  fps: number;
  /** Frames it lasts; null: always. */
  range: readonly [number, number] | null;
  fadeIn: number;
  fadeOut: number;
  speed: number;
}

function hash(text: string, seed: number): number {
  let h = (2166136261 ^ Math.imul(seed + 1, 0x9e3779b1)) >>> 0;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b) >>> 0;
  return (h ^ (h >>> 13)) >>> 0;
}

/** The modifiers of a shake on one channel; `name` and `seed` choose its pattern. */
export function shakeModifiers(
  preset: ShakePreset,
  on: { strength: number; seconds: number; depth: number },
  time: ShakeTime,
  name: string,
  seed: number,
): FModifierData[] {
  const scale = Math.max(0.6, (on.seconds * time.fps) / time.speed);
  const noise = (
    strength: number,
    range: ShakeTime['range'],
    blendIn: number,
    blendOut: number,
    k: number,
  ) => ({
    type: 'NOISE' as const,
    params: {
      scale,
      strength,
      // rows of the noise far enough apart to have nothing in common
      phase: Math.round(((hash(name, seed + k * 7919) % 4093) + 1) * 1.37 * scale * 100) / 100,
      depth: on.depth,
      ...(range
        ? {
            use_restricted_range: true,
            frame_start: range[0],
            frame_end: range[1],
            blend_in: blendIn,
            blend_out: blendOut,
          }
        : {}),
    },
  });
  if (preset === 'impact' && time.range) {
    // strong at once, then fading: most of it is over after a quarter of the time
    const [from, to] = time.range;
    const quarter = from + (to - from) / 4;
    return [
      noise(on.strength, [from, quarter], time.fadeIn, quarter - from, 0),
      noise(on.strength * 0.45, [from, to], time.fadeIn, to - from, 1),
    ];
  }
  return [noise(on.strength, time.range, time.fadeIn, time.fadeOut, 0)];
}

/** Whether a modifier is a shake over a range (null: one without a range): a NOISE that lies in it. */
export function isShake(m: FModifierData, range: readonly [number, number] | null): boolean {
  if (m.type !== 'NOISE') return false;
  const own = m.params.use_restricted_range === true;
  if (!range) return !own;
  return (
    own && Number(m.params.frame_start) >= range[0] - 1e-3 && Number(m.params.frame_end) <= range[1] + 1e-3
  );
}
