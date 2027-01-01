import type { CloudKind, SkyClouds } from '../../doc/types';
import type { Vec3 } from '../../math/types';
import { mixHex, type SetToken } from '../palette';
import { daylight, type Planner } from '../planner';
import type { SetPlan, SetSurface } from '../types';
import { choice } from '../props/define';

/*
 * The light a place is planned with, by names all outdoor kinds share, and what stands in the sky:
 * stars, a moon, northern lights. A moonlit night is a dark blue day: the moon is the sun of the scene,
 * weak and blue, the sky gives the shade its colour, and warm windows and lamps say where people are.
 */

export const SET_LIGHTS = ['DAY', 'GOLDEN', 'DAWN', 'DUSK', 'NIGHT', 'OVERCAST', 'STORM'] as const;
export type SetLight = (typeof SET_LIGHTS)[number];

export const lightChoice = (def: SetLight = 'DAY') =>
  choice(
    SET_LIGHTS,
    def,
    'Light: a clear day, a low golden sun, the pink before sunrise, dusk, a moonlit night, a grey sky, a dark storm',
  );

/** Whether lamps burn and windows are lit in this light. */
export const isDark = (l: SetLight): boolean => l === 'NIGHT' || l === 'DUSK' || l === 'STORM';

/** Whether there are stars and a moon. */
export const hasStars = (l: SetLight): boolean => l === 'NIGHT';

export interface LightRecipe {
  elevation: number;
  sun: string;
  zenith: string;
  horizon: string;
  ground: string;
  intensity: number;
  ambient: number;
  /** The mist of the set times this, and what is always there (per metre). */
  haze: number;
  floor: number;
}

export const LIGHTS: Readonly<Record<SetLight, LightRecipe>> = {
  DAY: {
    elevation: 42,
    sun: '#fff0cc',
    zenith: '#1763d6',
    horizon: '#a6d3f2',
    ground: '#8d927a',
    intensity: 7.6,
    ambient: 1.35,
    haze: 0.7,
    floor: 0,
  },
  GOLDEN: {
    elevation: 13,
    sun: '#ffab5c',
    zenith: '#3a72c4',
    horizon: '#ffd3a0',
    ground: '#8a7c66',
    intensity: 11,
    ambient: 1.45,
    haze: 1.2,
    floor: 0.0002,
  },
  DAWN: {
    elevation: 8,
    sun: '#ffb184',
    zenith: '#6f92cc',
    horizon: '#ffd2bd',
    ground: '#7f7f86',
    intensity: 6.5,
    ambient: 1.5,
    haze: 2,
    floor: 0.0014,
  },
  DUSK: {
    elevation: 5,
    sun: '#ff9d6b',
    zenith: '#24508f',
    horizon: '#e8a98c',
    ground: '#474e62',
    intensity: 1.5,
    ambient: 0.95,
    haze: 1.3,
    floor: 0.0004,
  },
  NIGHT: {
    elevation: 34,
    sun: '#a9c6ff',
    zenith: '#0b1c40',
    horizon: '#23466a',
    ground: '#18222e',
    intensity: 2,
    ambient: 1.05,
    haze: 0.5,
    floor: 0.0002,
  },
  OVERCAST: {
    elevation: 55,
    sun: '#f2f2ee',
    zenith: '#9aa9b6',
    horizon: '#ccd3d6',
    ground: '#7c7f7c',
    intensity: 1.6,
    ambient: 1.9,
    haze: 1.8,
    floor: 0.0012,
  },
  STORM: {
    elevation: 40,
    sun: '#9db8cc',
    zenith: '#1a2734',
    horizon: '#41596a',
    ground: '#1c242a',
    intensity: 0.75,
    ambient: 0.85,
    haze: 2,
    floor: 0.0022,
  },
};

/** Sky, sun and mist for a light; `side` is where the sun or moon stands (degrees, as daylight counts). */
export function placeLight(
  light: SetLight,
  o: {
    side: number;
    /** Density of the mist per metre for a clear day. */
    mist: number;
    elevation?: number;
    ground?: string;
    /** What this place changes of the recipe. */
    change?: Partial<LightRecipe>;
  },
): SetPlan['world'] {
  const r = { ...LIGHTS[light], ...o.change };
  return daylight({
    azimuth: o.side,
    elevation: o.elevation ?? r.elevation,
    sun: r.sun,
    zenith: r.zenith,
    horizon: r.horizon,
    ground: o.ground && !isDark(light) ? o.ground : r.ground,
    intensity: r.intensity,
    ambient: r.ambient,
    mist: o.mist * r.haze + r.floor,
  });
}

/** Colours of a place as the light of the hour leaves them: snow and foam are not white at night. */
export function nightPalette(light: SetLight, hex: string, amount = 1): string {
  return isDark(light) ? mixHex(hex, '#31465f', 0.35 * amount) : hex;
}

/** Colour of the clouds in this light. */
export function cloudColor(light: SetLight): string {
  return {
    DAY: '#ffffff',
    GOLDEN: '#ffe3c2',
    DAWN: '#ffd9cf',
    DUSK: '#b98f9c',
    NIGHT: '#40587f',
    OVERCAST: '#c3cacd',
    STORM: '#161e27',
  }[light];
}

/** What kinds of clouds stand in the sky of a light: one of them, by the seed of the place. */
const CLOUDS_IN: Readonly<Record<SetLight, readonly CloudKind[]>> = {
  DAY: ['FAIR', 'TOWERS', 'FAIR'],
  GOLDEN: ['TOWERS', 'BANKS', 'FAIR'],
  DAWN: ['BANKS', 'FAIR', 'HIGH'],
  DUSK: ['BANKS', 'HIGH', 'BANKS'],
  NIGHT: ['BANKS', 'FAIR', 'HIGH'],
  OVERCAST: ['OVERCAST'],
  STORM: ['STORM'],
};

/** Clouds drift this fast (m/s): hardly, and before a storm. */
const DRIFT = { calm: 6, storm: 28 };

/** The clouds of a sky in a light; null where `amount` (0..1) is nothing. A grey or stormy sky is closed. */
export function cloudsIn(light: SetLight, amount: number, seed: number, kind?: CloudKind): SkyClouds | null {
  if (!(amount > 0)) return null;
  const turn = CLOUDS_IN[light];
  const closed = light === 'OVERCAST' || light === 'STORM';
  return {
    kind: kind ?? turn[Math.abs(seed) % turn.length],
    amount: closed && !kind ? 0.65 + 0.35 * amount : amount,
    seed,
    speed: light === 'STORM' ? DRIFT.storm : DRIFT.calm,
    heading: seed * 2.4,
  };
}

// ---------------------------------------------------------------- the night sky

export interface SkyOptions {
  /** How many stars, 0..1. */
  stars: number;
  /** Where the moon stands (radians from +Y towards +X, and above the horizon), its size; null: none. */
  moon: { azimuth: number; height: number; size: number; phase: number } | null;
  /** Northern lights, 0..1. */
  aurora: number;
  /** Middle of the part of the sky that cameras see (radians from +Y towards +X). */
  towards: number;
  /** How far away it all stands (m): beyond the last hill. */
  distance: number;
  /** Turns the band of the Milky Way. */
  salt?: number;
}

/** Stars, a moon and northern lights as surfaces of the backdrop, far behind everything else. */
export function nightSky(pl: Planner, o: SkyOptions): void {
  if (o.stars > 0) stars(pl, o);
  if (o.moon) moon(pl, o.moon, o.distance * 0.96);
  if (o.aurora > 0) aurora(pl, o);
}

const onSky = (azimuth: number, height: number, d: number): Vec3 => [
  Math.sin(azimuth) * Math.cos(height) * d,
  Math.cos(azimuth) * Math.cos(height) * d,
  Math.sin(height) * d,
];

function flat(
  key: string,
  label: string,
  slots: SetToken[],
  o: Pick<SetSurface, 'positions' | 'faces' | 'face_slots'> & { shades?: number[]; opacity?: number[] },
): SetSurface {
  return {
    key,
    label,
    layer: 'backdrop',
    slots,
    smooth: false,
    ...o,
    shades: o.shades ?? new Array<number>(o.positions.length).fill(1),
  };
}

function stars(pl: Planner, o: SkyOptions): void {
  const rng = pl.rng(0x7374 + (o.salt ?? 0));
  const positions: number[] = [];
  const faces: number[][] = [];
  const slots: number[] = [];
  const n = Math.round(260 + 1500 * o.stars);
  const d = o.distance;
  const tilt = rng.range(0.5, 1.1);
  for (let i = 0; i < n; i++) {
    // a third of them in a band across the sky
    let az = rng.range(-Math.PI, Math.PI);
    let up = Math.asin(rng.next() ** 0.8);
    if (i % 3 === 0) {
      const u = rng.range(-1.4, 1.4);
      az = o.towards + u * Math.cos(tilt) + rng.spread(0.12) + rng.spread(0.12);
      up = 0.55 + u * 0.5 * Math.sin(tilt) + rng.spread(0.09) + rng.spread(0.09);
    }
    if (up < 0.035 || up > 1.5) continue;
    // few are bright
    const m = rng.next() ** 5;
    const r = d * (0.00042 + 0.00115 * m);
    const c = onSky(az, up, d);
    const right: Vec3 = [Math.cos(az), -Math.sin(az), 0];
    const above: Vec3 = [-Math.sin(az) * Math.sin(up), -Math.cos(az) * Math.sin(up), Math.cos(up)];
    const k = positions.length / 3;
    for (const [a, b] of [
      [0, -1.15],
      [1, 0],
      [0, 1.15],
      [-1, 0],
    ])
      positions.push(
        c[0] + (right[0] * a + above[0] * b) * r,
        c[1] + (right[1] * a + above[1] * b) * r,
        c[2] + above[2] * b * r,
      );
    faces.push([k + 3, k + 2, k + 1, k]);
    slots.push(0);
  }
  pl.surfaces.push(flat(pl.key('stars'), 'Stars', ['star'], { positions, faces, face_slots: slots }));
}

function moon(pl: Planner, m: NonNullable<SkyOptions['moon']>, d: number): void {
  const positions: number[] = [];
  const faces: number[][] = [];
  const slots: number[] = [];
  const c = onSky(m.azimuth, m.height, d);
  const right: Vec3 = [Math.cos(m.azimuth), -Math.sin(m.azimuth), 0];
  const above: Vec3 = [
    -Math.sin(m.azimuth) * Math.sin(m.height),
    -Math.cos(m.azimuth) * Math.sin(m.height),
    Math.cos(m.height),
  ];
  const back = onSky(m.azimuth, m.height, 1);
  const R = m.size;
  const put = (x: number, y: number, lift: number): number => {
    positions.push(
      c[0] + (right[0] * x + above[0] * y) * R - back[0] * lift,
      c[1] + (right[1] * x + above[1] * y) * R - back[1] * lift,
      c[2] + above[2] * y * R - back[2] * lift,
    );
    return positions.length / 3 - 1;
  };
  const N = 40;
  const lean = 0.45;
  const turn = (x: number, y: number): [number, number] => [
    x * Math.cos(lean) - y * Math.sin(lean),
    x * Math.sin(lean) + y * Math.cos(lean),
  ];
  // from the lit limb to the edge of the shadow: phase 1 is full
  const rows: number[][] = [];
  for (let i = 0; i <= N; i++) {
    const a = -Math.PI / 2 + (Math.PI * i) / N;
    const [x, y] = [Math.cos(a), Math.sin(a)];
    const inner = -x * (2 * m.phase - 1);
    rows.push([put(...turn(x, y), 0), put(...turn(inner, y), 0)]);
  }
  for (let i = 0; i < N; i++) {
    faces.push([rows[i][0], rows[i][1], rows[i + 1][1], rows[i + 1][0]]);
    slots.push(0);
  }
  // its seas, where it is lit
  for (const [x, y, r] of [
    [0.32, 0.38, 0.23],
    [0.5, -0.02, 0.17],
    [0.18, -0.34, 0.26],
    [0.62, 0.42, 0.09],
    [-0.28, 0.2, 0.18],
    [-0.35, -0.38, 0.1],
  ]) {
    if (x - r < -Math.sqrt(1 - y * y) * (2 * m.phase - 1) + 0.02) continue;
    const ring = Array.from({ length: 14 }, (_, i) => {
      const a = (Math.PI * 2 * i) / 14;
      const q = r * (1 + 0.12 * Math.sin(a * 3 + x * 9));
      return put(...turn(x + Math.cos(a) * q, y + Math.sin(a) * q), d * 0.002);
    });
    faces.push(ring.reverse());
    slots.push(1);
  }
  pl.surfaces.push(flat(pl.key('moon'), 'Moon', ['moon', 'moon_b'], { positions, faces, face_slots: slots }));
}

function aurora(pl: Planner, o: SkyOptions): void {
  const rng = pl.rng(0x6175);
  const positions: number[] = [];
  const shades: number[] = [];
  const opacity: number[] = [];
  const faces: number[][] = [];
  const slots: number[] = [];
  const bands = 2 + Math.round(2 * o.aurora);
  const d = o.distance * 0.9;
  for (let q = 0; q < bands; q++) {
    const n = 90;
    const mid = o.towards + rng.spread(0.5);
    const wide = rng.range(0.7, 1.15);
    const base = 0.16 + 0.12 * q + rng.spread(0.03);
    const [f1, f2, p1, p2] = [rng.range(2, 4), rng.range(6, 10), rng.range(0, 6), rng.range(0, 6)];
    const W = 6;
    const first = positions.length / 3;
    for (let i = 0; i <= n; i++) {
      const u = i / n;
      const fold = 0.08 * Math.sin(u * f1 * 3 + p1) + 0.03 * Math.sin(u * f2 * 3 + p2);
      const az = mid + (u * 2 - 1) * wide + fold;
      const foot = base + 0.1 * Math.sin(u * f1 * 2 + p2) + 0.02 * Math.sin(u * 31 + p1);
      const ray = 0.55 + 0.45 * Math.abs(Math.sin(u * 47 + 3 * Math.sin(u * 19 + p1)));
      const tall = (0.2 + 0.16 * Math.sin(u * 5 + p1) ** 2) * (0.6 + 0.6 * ray);
      const end = Math.min(1, 6 * u, 6 * (1 - u));
      for (let k = 0; k < W; k++) {
        const t = [0, 0.07, 0.22, 0.45, 0.72, 1][k];
        positions.push(...onSky(az, foot + tall * t, d * (1 + 0.01 * q)));
        shades.push(1, 1, 1);
        opacity.push([0, 1, 0.62, 0.3, 0.1, 0][k] * ray * end * (0.5 + 0.5 * o.aurora));
      }
    }
    for (let i = 0; i < n; i++)
      for (let k = 0; k + 1 < W; k++) {
        const a = first + i * W + k;
        faces.push([a, a + 1, a + W + 1, a + W]);
        slots.push(k > 2 ? 1 : 0);
      }
  }
  pl.surfaces.push(
    flat(pl.key('aurora'), 'Northern Lights', ['aurora', 'aurora_b'], {
      positions,
      faces,
      face_slots: slots,
      shades,
      opacity,
    }),
  );
}
