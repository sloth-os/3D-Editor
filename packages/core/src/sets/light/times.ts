import type { LookSettings, WorldSettings } from '../../doc/types';
import { LIGHTS, type SetLight } from '../kinds/light';
import { hexLinear } from '../palette';
import { skyLow } from '../planner';

/*
 * Times of day and weathers by name. Each stands on one of the lights the sets are planned with (which windows and
 * lamps burn, stars, clouds, the colour of the sea) and says what is different about it: how high the sun stands,
 * its colour and strength, the sky, the mist, and a slight grade that belongs to it.
 */

export interface TimeOfDay {
  id: string;
  label: string;
  description: string;
  light: SetLight;
  /** Degrees above the horizon; absent: as the set has it for its light. */
  elevation?: number;
  sun?: string;
  zenith?: string;
  horizon?: string;
  ground?: string;
  /** Factors of the strength of the sun and of the sky, against the light it stands on. */
  sun_gain?: number;
  sky_gain?: number;
  /** Mist per metre that is added. */
  haze?: number;
  /** How much of the sky clouds take; absent: as the set has it. */
  clouds?: number;
  look?: Partial<LookSettings>;
}

const time = (
  id: string,
  label: string,
  light: SetLight,
  description: string,
  more: Omit<TimeOfDay, 'id' | 'label' | 'light' | 'description'> = {},
): TimeOfDay => ({ id, label, light, description, ...more });

const TIMES: readonly TimeOfDay[] = [
  time('DAWN', 'Dawn', 'DAWN', 'Before and with the first sun: pink low, blue above, mist, no hard shadow'),
  time(
    'SUNRISE',
    'Sunrise',
    'DAWN',
    'The first sun over the horizon: long shadows, gold against a cool sky',
    {
      elevation: 5,
      sun: '#ffa463',
      zenith: '#5f8fd0',
      horizon: '#ffcf9f',
      sun_gain: 1.25,
      sky_gain: 0.95,
      look: { temperature: 0.06 },
    },
  ),
  time(
    'MORNING',
    'Morning',
    'DAY',
    'Clear and fresh: a sun at a third of its height, light still cool in the shade',
    {
      elevation: 28,
      sun: '#ffe9bd',
      zenith: '#2a78dc',
      horizon: '#bfe0f5',
      haze: 0.0005,
    },
  ),
  time('NOON', 'Noon', 'DAY', 'High, white sun, short hard shadows, deep blue sky', {
    elevation: 66,
    sun: '#fff8ea',
    sun_gain: 1.05,
    look: { contrast: 1.04 },
  }),
  time('AFTERNOON', 'Afternoon', 'DAY', 'The warm, slanting light of the day', {
    elevation: 36,
    sun: '#ffeabf',
  }),
  time('GOLDEN_HOUR', 'Golden Hour', 'GOLDEN', 'Low golden sun: everything glows and throws long shadows'),
  time(
    'SUNSET',
    'Sunset',
    'GOLDEN',
    'The sun on the horizon, orange and red, the land already in the shade',
    {
      elevation: 4.5,
      sun: '#ff7a3c',
      zenith: '#3f5fa8',
      horizon: '#ff9f6a',
      ground: '#6a5a5c',
      sun_gain: 0.75,
      sky_gain: 0.8,
      look: { temperature: 0.08, saturation: 1.05 },
    },
  ),
  time('DUSK', 'Dusk', 'DUSK', 'After sunset: a last glow, the first lamps and windows'),
  time('BLUE_HOUR', 'Blue Hour', 'DUSK', 'The sun is gone, the sky a deep even blue, every lamp a jewel', {
    elevation: 12,
    sun: '#86a8ff',
    zenith: '#163a86',
    horizon: '#5f86c8',
    ground: '#2c3a58',
    sun_gain: 0.6,
    sky_gain: 0.95,
    look: { temperature: -0.06, saturation: 1.05 },
  }),
  time('NIGHT', 'Night', 'NIGHT', 'A blue night with stars and a moon: dark, but everything can be read'),
  time('FULL_MOON', 'Full Moon', 'NIGHT', 'Bright moonlight with clear shadows, silver edges', {
    sun: '#bcd2ff',
    zenith: '#10275a',
    horizon: '#2f5a86',
    ground: '#223040',
    sun_gain: 1.9,
    sky_gain: 1.2,
  }),
  time('OVERCAST', 'Overcast', 'OVERCAST', 'An even grey sky, hardly a shadow, quiet colours'),
  time('STORM', 'Storm', 'STORM', 'Dark, driving clouds, a cold light without a direction, lamps on', {}),
  time('FOG', 'Fog', 'OVERCAST', 'Thick, bright fog: what is near stands out, the rest dissolves', {
    zenith: '#b3bec5',
    horizon: '#cfd5d7',
    sun_gain: 0.5,
    haze: 0.022,
    look: { contrast: 0.97 },
  }),
  time(
    'SNOW_LIGHT',
    'Snow Light',
    'OVERCAST',
    'A white sky over snow: bright from above and below, bluish shade',
    {
      elevation: 35,
      sun: '#fbf4ea',
      zenith: '#aebfd2',
      horizon: '#dfe6ec',
      ground: '#c9d3de',
      sun_gain: 1.3,
      sky_gain: 1.05,
      haze: 0.002,
      look: { temperature: -0.04 },
    },
  ),
];

/** Times of day and weathers by id. */
export const TIMES_OF_DAY: Readonly<Record<string, TimeOfDay>> = Object.fromEntries(
  TIMES.map((t) => [t.id, t]),
);

/** The time a planned light is, when nothing more is known. */
export const TIME_OF_LIGHT: Readonly<Record<SetLight, string>> = {
  DAY: 'AFTERNOON',
  GOLDEN: 'GOLDEN_HOUR',
  DAWN: 'DAWN',
  DUSK: 'DUSK',
  NIGHT: 'NIGHT',
  OVERCAST: 'OVERCAST',
  STORM: 'STORM',
};

const WORDS: readonly (readonly [RegExp, string])[] = [
  [/\bBLUE HOUR\b/, 'BLUE_HOUR'],
  [/\bFULL MOON|MOONLIGHT|VOLLMOND\b/, 'FULL_MOON'],
  [/\bSUNRISE|SONNENAUFGANG|LEVER DU SOLEIL|AMANECER\b/, 'SUNRISE'],
  [/\bSUNSET|SONNENUNTERGANG|COUCHER DU SOLEIL|ATARDECER\b/, 'SUNSET'],
  [/\b(?:MORNING|MORGEN|MATIN|MAÑANA)\b/, 'MORNING'],
  [/\b(?:NOON|MIDDAY|MITTAG|MIDI|MEDIODÍA)\b/, 'NOON'],
  [/\b(?:FOG|FOGGY|NEBEL|BROUILLARD|NIEBLA)\b/, 'FOG'],
];

/** The time the heading of a scene names more closely than by its light: 'EXT. SEA - SUNSET'. */
export function timeNamed(heading: string, light: SetLight): string {
  const text = heading.toUpperCase();
  for (const [re, id] of WORDS)
    if (re.test(text) && (TIMES_OF_DAY[id].light === light || (light === 'DAWN' && id === 'MORNING')))
      return id;
  return TIME_OF_LIGHT[light];
}

/** What was asked of an hour besides its name. */
export interface HourWish {
  /** Where sun or moon stand in the set (degrees): 0 before it, 90 to its right. */
  azimuth?: number;
  elevation?: number;
  /** 0 clear … 1 thick fog, added to what the time has. */
  mist?: number;
  /** Factor of all light of sky and sun. */
  brightness?: number;
}

/** Share of the mist outside that hangs in a room. */
const IN_ROOMS = 0.04;

/** A planned world changed to a time of day. */
export function worldAt(
  world: Partial<WorldSettings>,
  t: TimeOfDay,
  wish: HourWish = {},
  room = false,
): Partial<WorldSettings> {
  if (world.environment !== 'SKY') return world;
  const DEG = Math.PI / 180;
  const own = LIGHTS[t.light];
  const up = wish.elevation ?? t.elevation;
  const gain = wish.brightness ?? 1;
  const color = (hex: string | undefined, was: WorldSettings['sun_color'] | undefined) =>
    hex ? hexLinear(hex) : was;
  const next: Partial<WorldSettings> = {
    ...world,
    sun_color: color(t.sun, world.sun_color) ?? hexLinear(own.sun),
    sky_zenith_color: color(t.zenith, world.sky_zenith_color) ?? hexLinear(own.zenith),
    sky_horizon_color: color(t.horizon, world.sky_horizon_color) ?? hexLinear(own.horizon),
    sky_ground_color: color(t.ground, world.sky_ground_color) ?? hexLinear(own.ground),
    sun_intensity: (world.sun_intensity ?? own.intensity) * (t.sun_gain ?? 1) * gain,
    environment_strength: (world.environment_strength ?? own.ambient) * (t.sky_gain ?? 1) * gain,
    mist_density:
      (world.mist_density ?? 0) + ((t.haze ?? 0) + 0.03 * (wish.mist ?? 0) ** 1.6) * (room ? IN_ROOMS : 1),
  };
  if (up !== undefined) next.sun_elevation = up * DEG;
  if (wish.azimuth !== undefined)
    next.sun_rotation = (((wish.azimuth * DEG + Math.PI) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
  next.mist_color = skyLow(next);
  return next;
}
