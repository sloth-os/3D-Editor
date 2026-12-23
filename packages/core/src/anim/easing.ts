import type { Easing, EasingInterpolation, Keyframe } from '../doc/types';

/*
 * The easing equations of keyframes (Robert Penner's, as Blender has them): how a value goes from one
 * key to the next when the key's interpolation names one. Each maps 0…1 onto 0…1, exactly at both ends;
 * BACK and ELASTIC pass beyond the values in between, which is their point.
 */

/** Overshoot of BACK, and height and period (share of the way) of ELASTIC, when a key has none. */
export const DEFAULT_BACK = 1.70158;
export const DEFAULT_AMPLITUDE = 1;
export const DEFAULT_PERIOD = 0.3;

const POWER: Partial<Record<EasingInterpolation, number>> = { QUAD: 2, CUBIC: 3, QUART: 4, QUINT: 5 };

function bounceOut(t: number): number {
  const n = 7.5625;
  if (t < 1 / 2.75) return n * t * t;
  if (t < 2 / 2.75) return n * (t - 1.5 / 2.75) ** 2 + 0.75;
  if (t < 2.5 / 2.75) return n * (t - 2.25 / 2.75) ** 2 + 0.9375;
  return n * (t - 2.625 / 2.75) ** 2 + 0.984375;
}

type EaseParams = Pick<Keyframe, 'back' | 'amplitude' | 'period'>;

/** The equation easing in (slow at the start). */
function easeIn(type: EasingInterpolation, t: number, k: EaseParams): number {
  switch (type) {
    case 'SINE':
      return 1 - Math.cos((t * Math.PI) / 2);
    case 'EXPO': {
      // scaled so that it starts at exactly 0
      const min = 2 ** -10;
      return (2 ** (10 * (t - 1)) - min) / (1 - min);
    }
    case 'CIRC':
      return 1 - Math.sqrt(Math.max(0, 1 - t * t));
    case 'BACK': {
      const s = k.back ?? DEFAULT_BACK;
      return t * t * ((s + 1) * t - s);
    }
    case 'BOUNCE':
      return 1 - bounceOut(1 - t);
    case 'ELASTIC': {
      if (t <= 0 || t >= 1) return t <= 0 ? 0 : 1;
      const a = Math.max(1, k.amplitude ?? DEFAULT_AMPLITUDE);
      const p = Math.max(1e-3, k.period ?? DEFAULT_PERIOD);
      const s = (p / (2 * Math.PI)) * Math.asin(1 / a);
      return -(a * 2 ** (10 * (t - 1)) * Math.sin(((t - 1 - s) * 2 * Math.PI) / p));
    }
    default:
      return t ** (POWER[type] ?? 1);
  }
}

/** The direction AUTO stands for: the equations that bounce or overshoot end that way (Blender). */
export function autoEasing(type: EasingInterpolation): Exclude<Easing, 'AUTO'> {
  return type === 'BACK' || type === 'BOUNCE' || type === 'ELASTIC' ? 'EASE_OUT' : 'EASE_IN';
}

/** Where the equation `type` is at `t` (0…1) of the way between two keys: 0 at the first, 1 at the second. */
export function ease(
  type: EasingInterpolation,
  t: number,
  easing: Easing | undefined,
  params: EaseParams = {},
): number {
  const x = Math.min(1, Math.max(0, t));
  const dir = !easing || easing === 'AUTO' ? autoEasing(type) : easing;
  if (dir === 'EASE_IN') return easeIn(type, x, params);
  if (dir === 'EASE_OUT') return 1 - easeIn(type, 1 - x, params);
  return x < 0.5 ? easeIn(type, 2 * x, params) / 2 : 1 - easeIn(type, 2 - 2 * x, params) / 2;
}
