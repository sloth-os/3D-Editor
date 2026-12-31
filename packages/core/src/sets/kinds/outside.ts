import type { Vec2, Vec3 } from '../../math/types';
import { mixHex, type Palette } from '../palette';
import { mistDensity, type Planner } from '../planner';
import type { SetPlan } from '../types';
import type { SetBasics } from './define';
import { clouds } from './land';
import { cloudColor, hasStars, isDark, nightPalette, nightSky, placeLight, type SetLight } from './light';

/* What places under the open sky have in common: the sky for their light, colours of the hour, an eye. */

/** Clouds, stars, moon and northern lights over a place; returns its sky, sun and mist. */
export function openSky(
  pl: Planner,
  b: SetBasics,
  o: {
    light: SetLight;
    /** Which side the sun stands at: 1 right, −1 left. */
    s: number;
    clouds: number;
    aurora?: number;
    stars?: number;
    ground?: string;
    /** Azimuth of a high sun and of a low one, degrees from the front (0) to the right. */
    high?: number;
    low?: number;
    elevation?: number;
    mist?: number;
    distance?: number;
    /** Size against the usual moon; null: none. */
    moon?: { azimuth: number; height: number; size: number } | null;
    change?: Parameters<typeof placeLight>[1]['change'];
  },
): SetPlan['world'] {
  const far = o.distance ?? b.size * 10;
  if (o.clouds > 0)
    clouds(pl, { amount: o.clouds, distance: far * 0.92, arc: [0, Math.PI], salt: 63, light: o.light });
  if (hasStars(o.light) || (o.aurora ?? 0) > 0 || (o.stars ?? 0) > 0)
    nightSky(pl, {
      stars: o.stars ?? (hasStars(o.light) ? 0.75 : 0),
      moon:
        hasStars(o.light) && o.moon !== null
          ? {
              phase: 0.8,
              azimuth: o.moon?.azimuth ?? -o.s * 0.42,
              height: o.moon?.height ?? 0.42,
              size: far * 0.026 * (o.moon?.size ?? 1),
            }
          : null,
      aurora: o.aurora ?? 0,
      towards: 0,
      distance: far,
    });
  const low = o.light === 'GOLDEN' || o.light === 'DAWN' || o.light === 'DUSK';
  return placeLight(o.light, {
    side: o.s * (low ? (o.low ?? 128) : (o.high ?? 72)),
    mist: mistDensity(b.mist) * (o.mist ?? 0.45),
    elevation: o.elevation,
    ground: o.ground,
    change: o.change,
  });
}

/** Clouds, far hills and snow as the hour colours them. */
export function hourColors(light: SetLight, own: Palette, winter = false): Palette {
  const far = own.far ?? '#8fa3b0';
  const far_b = own.far_b ?? '#a9bac4';
  const tint = (hex: string, k: number): string => {
    if (light === 'NIGHT') return mixHex(hex, '#16243e', 0.72 * k);
    if (light === 'STORM') return mixHex(hex, '#2b3a47', 0.6 * k);
    if (light === 'DUSK') return mixHex(hex, '#6b5a76', 0.5 * k);
    if (light === 'GOLDEN' || light === 'DAWN') return mixHex(hex, '#d9a992', 0.3 * k);
    return hex;
  };
  return {
    ...own,
    cloud: cloudColor(light),
    far: tint(far, 1),
    far_b: tint(far_b, 1.1),
    ...(winter ? { snow: nightPalette(light, '#eef3f8', 0.6) } : {}),
  };
}

export { isDark };

/** An eye `h` metres over the ground at a place. */
export const eyeOver =
  (pl: Planner) =>
  (q: Vec2, h: number): Vec3 => [q[0], q[1], pl.ground(q[0], q[1]) + h];
