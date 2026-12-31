import type { Vec2, Vec3 } from '../../math/types';
import { compose4 } from '../../math/mat4';
import { transformPoint3 } from '../../math/vec3';
import { clampNum } from '../../generate/builder';
import { fishingBoatParts, lampPlace, towerParts } from '../props/sea';
import type { Palette } from '../palette';
import { mistDensity, type Planner } from '../planner';
import { r2, seasonColors, type SetBasics } from './define';
import { clouds } from './land';
import { cloudColor, hasStars, isDark, nightPalette, nightSky, type SetLight } from './light';

/*
 * What the places at the sea share: the colours of the hour, the sky over the water, the lighthouse, a pier
 * and the fishing boat.
 */

/** The parameters of a coast. */
export interface CoastParams {
  light: SetLight;
  waves: number;
  height: number;
  tower: number;
  beam: boolean;
  cottage: boolean;
  pier: number;
  boats: number;
  grass: number;
  rocks: number;
  houses: number;
  trees: 'NONE' | 'PINES' | 'PALMS';
  clouds: number;
  aurora: number;
}

export function colors(b: SetBasics, p: CoastParams): Palette {
  const winter = b.season === 'WINTER';
  const own: Palette = {
    ...seasonColors(b.season),
    rock: '#8c857f',
    sand: '#e3cb9a',
    path: winter ? '#d3d9de' : '#c9b38a',
    sea: '#1f6a7c',
    water: '#4fb3ae',
    foam: '#f2f8f6',
    stone_b: '#5e5b5c',
  };
  if (b.season === 'SUMMER')
    Object.assign(own, { ground: '#7f9a4e', ground_b: '#a3a45c', grass: '#b6bd62', seed: '#e6d3a0' });
  // the sea has the colour of its sky
  const seas: Partial<Record<SetLight, [string, string]>> = {
    GOLDEN: ['#2d6474', '#6aa79c'],
    DAWN: ['#5b7f95', '#93b9bb'],
    DUSK: ['#23455f', '#4d7c8b'],
    NIGHT: ['#12354a', '#2a6470'],
    OVERCAST: ['#4b6a72', '#83a29f'],
    STORM: ['#1a3640', '#3b6266'],
  };
  const c = seas[p.light];
  if (c) [own.sea, own.water] = c;
  own.cloud = cloudColor(p.light);
  own.foam = nightPalette(p.light, own.foam, p.light === 'NIGHT' ? 0.9 : 0.7);
  return own;
}

/** The mist of a wide place: thinner per metre than in a wood. */
export const seaMist = (b: SetBasics): number => (mistDensity(b.mist) * 0.4 * 60) / b.size;

/** Sky over the sea: clouds by day, stars and a moon by night, seen from `towards`. */
export function sky(pl: Planner, p: CoastParams, towards: number, distance: number, moonAt: number): void {
  if (hasStars(p.light))
    nightSky(pl, {
      stars: 0.75,
      moon: { azimuth: towards + moonAt, height: 0.36, size: distance * 0.034, phase: 1 },
      aurora: p.aurora,
      towards,
      distance,
    });
  clouds(pl, {
    amount: p.light === 'STORM' || p.light === 'OVERCAST' ? Math.max(0.7, p.clouds) : p.clouds,
    distance: distance * 0.42,
    arc: [towards, 2],
    salt: 63,
    light: p.light,
  });
}

/** The tower with its door, its lamp and, when it burns, its beam. Returns where its parts are. */
export function tower(
  pl: Planner,
  b: SetBasics,
  p: CoastParams,
  o: { at: Vec2; yaw: number; z: number; near: boolean; beamYaw: number },
): { door: Vec2; gallery: number; lamp: Vec3 } {
  const rng = pl.rng(0x746f);
  const radius = r2(clampNum(1.7 + p.tower * 0.08, 1.8, 4.2));
  const dark = isDark(p.light);
  const piece = pl.put(
    'lighthouse',
    'lighthouse',
    {
      height: p.tower,
      radius,
      bands: p.tower > 12 ? 2 : 1,
      lit: dark,
      lamp: p.beam,
      age: b.age,
      detail: o.near ? 0 : 1,
      seed: rng.int(1, 9999),
    },
    o.at[0],
    o.at[1],
    { layer: 'structures', yaw: o.yaw, z: o.z, solid: radius + 0.7, height: p.tower },
  );
  const h = Number(piece.params.height);
  const t = towerParts({ height: h, radius: Number(piece.params.radius) });
  const turn = (x: number, y: number): Vec2 => [
    o.at[0] + x * Math.cos(o.yaw) - y * Math.sin(o.yaw),
    o.at[1] + x * Math.sin(o.yaw) + y * Math.cos(o.yaw),
  ];
  const door = turn(0, t.porch.y - 1.75);
  const lamp: Vec3 = [o.at[0], o.at[1], o.z + t.lamp];
  if (o.near) {
    const hinge = turn(-t.porch.w / 2, t.porch.y + 0.06);
    pl.put(
      'tower_door',
      'door_leaf',
      { width: t.porch.w - 0.02, height: t.porch.h - 0.02, seed: 3 },
      hinge[0],
      hinge[1],
      { label: 'Tower Door', layer: 'structures', yaw: o.yaw, z: o.z + t.porch.z },
    );
    pl.placesOf(piece);
    pl.part('Lamp', lamp, r2(0.62 * t.roomHeight));
    const porch = turn(0, t.porch.y - 0.5);
    pl.lamp({
      key: 'porch_light',
      label: 'Porch Light',
      at: [porch[0], porch[1], o.z + t.porch.z + t.porch.h + 0.2],
      energy: dark ? 60 : 0,
      color: '#ffbf73',
      size: 0.06,
      night: true,
    });
  }
  if (p.beam)
    pl.put('beam', 'light_beam', { length: 90, spread: 7, start: 0.45, both: true }, lamp[0], lamp[1], {
      label: 'Light Beam',
      layer: 'structures',
      yaw: o.beamYaw,
      z: lamp[2],
    });
  pl.lamp({
    key: 'tower_light',
    label: 'Tower Light',
    at: lamp,
    energy: p.beam ? 70 : 0,
    color: '#ffdf9a',
    size: 0.2,
    night: true,
  });
  return { door, gallery: o.z + h, lamp };
}

/** A pier with the lamps on it; what is moored lies beside it. */
export function pier(
  pl: Planner,
  b: SetBasics,
  p: CoastParams,
  o: { at: Vec2; yaw: number; z: number; length: number; rail: 'LEFT' | 'RIGHT'; level: number },
): { at: (along: number, across: number) => Vec2; width: number } {
  const dark = isDark(p.light);
  const spec = {
    length: r2(o.length),
    width: 2.6,
    depth: r2(o.z - o.level + 3.6),
    rail: o.rail,
    lamps: Math.max(1, Math.min(4, Math.round(o.length / 8))),
    head: 3,
    lit: dark,
    age: b.age,
    seed: 5,
  };
  pl.put('pier', 'pier', spec, o.at[0], o.at[1], { layer: 'structures', yaw: o.yaw, z: o.z });
  const [c, s] = [Math.cos(o.yaw), Math.sin(o.yaw)];
  const at = (along: number, across: number): Vec2 => [
    o.at[0] + across * c + along * s,
    o.at[1] + across * s - along * c,
  ];
  for (let i = 0; i < spec.lamps; i++) {
    const q = lampPlace(spec, i);
    const w = at(-q[1], q[0] - Math.sign(q[0]) * 0.42);
    pl.lamp({
      key: 'pier_light',
      label: 'Pier Light',
      at: [w[0], w[1], o.z + 2.36],
      energy: dark ? 45 : 0,
      color: '#ffc27a',
      size: 0.08,
      night: true,
    });
  }
  return { at, width: spec.width };
}

export function fishingBoat(
  pl: Planner,
  p: CoastParams,
  at: Vec2,
  yaw: number,
  o: {
    level: number;
    seed: number;
    length?: number;
    key?: string;
    marks?: boolean;
    tokens?: Record<string, string>;
  },
): void {
  const length = o.length ?? 5.8;
  const dark = isDark(p.light);
  const q = fishingBoatParts({ length });
  // one that somebody can steer has a wheel of its own, which turns
  const steered = o.marks !== false;
  const tilt = [0.015, 0.03] as const;
  const boat = pl.put(
    'boat',
    'fishing_boat',
    { length, lit: dark, wheel: !steered, seed: o.seed },
    at[0],
    at[1],
    {
      label: 'Fishing Boat',
      yaw,
      z: o.level - q.water,
      tilt,
      ...(o.tokens ? { tokens: o.tokens } : {}),
    },
  );
  if (!steered) return;
  const hub = transformPoint3(compose4(boat.at, [...tilt, yaw], [1, 1, 1]), q.hub);
  pl.put('boat_wheel', 'ship_wheel', { radius: 0.27 }, hub[0], hub[1], {
    label: 'Boat Wheel',
    layer: 'structures',
    yaw,
    z: hub[2],
    tilt,
    on: boat.key,
  });
  pl.placesOf(boat);
}
