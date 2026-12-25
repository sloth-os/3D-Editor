import type { Vec2, Vec3 } from '../../math/types';
import { fishingBoatParts } from '../props/sea';
import { makePalette } from '../palette';
import { Planner } from '../planner';
import type { SetPlan } from '../types';
import { colors, fishingBoat, seaMist, sky, tower, type CoastParams } from './coast-parts';
import { finish, r2, type SetBasics } from './define';
import { isDark, placeLight } from './light';
import { sea } from './sea';

/*
 * The open sea: a fishing boat alone on the water, its marks aboard moving with it, and the lighthouse island small
 * behind it, so that every wide picture says how far it is to the shore. The boat lies in the middle, its bow
 * towards the audience and a little to one side.
 */

/** Rocks of the far island: x and y from the tower (m), width, depth, height, and how deep its foot lies. */
const ISLAND_ROCKS: readonly (readonly [number, number, number, number, number, number])[] = [
  [0, 0, 19, 16, 9.5, 3],
  [-12, 2, 17, 13, 7.4, 3],
  [11, 3, 16, 13, 6.4, 3],
  [-21, 1, 12, 10, 4.4, 2],
  [20, 1, 12, 9, 3.6, 2],
  [5, -7, 11, 8, 4.2, 2],
  [-8, -7, 10, 8, 3.8, 2],
  [30, -2, 6, 5, 2.4, 1.2],
];

export function openSea(b: SetBasics, p: CoastParams): SetPlan {
  const palette = makePalette(colors(b, p), b.palette);
  const pl = new Planner(b.seed);
  const s = pl.rng(0x6f73).chance(0.5) ? 1 : -1;
  const dark = isDark(p.light);
  const winter = b.season === 'WINTER';
  const half = b.size / 2;

  // ------------------------------------------------------------ the boat
  const length = 6.2;
  const yaw = s * 0.42;
  const q = fishingBoatParts({ length });
  const lift = -q.water;
  /** A place of the boat in the set: across to its left and right, along to the stern, over its keel. */
  const aboard = (x: number, y: number, z: number): Vec3 => [
    x * Math.cos(yaw) - y * Math.sin(yaw),
    x * Math.sin(yaw) + y * Math.cos(yaw),
    lift + z,
  ];
  fishingBoat(pl, p, [0, 0], yaw, { level: 0, seed: 2, length });
  const bow = aboard(0, -length * 0.24, q.deck);
  pl.mark('bow', bow[0], bow[1], {
    yaw,
    radius: 0.3,
    z: bow[2],
    on: 'boat',
    note: 'in the bow, looking ahead',
  });
  // lanterns that light those aboard as well as the picture
  const lantern = aboard(...q.lantern);
  pl.lamp({
    key: 'boat_light',
    label: 'Boat Lantern',
    at: lantern,
    energy: dark ? 26 : 0,
    color: '#ff9a5a',
    size: 0.09,
    night: true,
    on: 'boat',
  });

  // ------------------------------------------------------------ far behind: the island and its light
  const far: Vec2 = [s * -38, 150];
  if (p.tower > 0) {
    const rng = pl.rng(0x6973);
    ISLAND_ROCKS.forEach(([x, y, w, d, h, sink], i) =>
      pl.put(
        'island_rock',
        'rock',
        {
          size: [w, d, r2(h + sink)],
          cuts: 0.8,
          moss: winter ? 0 : 0.35,
          snow: winter ? 0.6 : 0,
          detail: 0,
          seed: 1 + (i % 6),
        },
        far[0] + x * s,
        far[1] + y,
        { label: 'Island Rock', layer: 'backdrop', yaw: rng.range(-0.5, 0.5), z: -sink },
      ),
    );
    const top = 7.6;
    tower(pl, b, p, { at: far, yaw: s * 0.3, z: top, near: false, beamYaw: s * 0.75 });
    if (p.cottage)
      pl.put(
        'cottage',
        'house',
        {
          width: 5.4,
          depth: 4.6,
          floors: 1,
          wall: 'STONE',
          roof: 'SLATE',
          flowers: false,
          shutters: true,
          lit: dark,
          age: b.age,
          snow: winter ? 0.8 : 0,
          detail: 0,
          seed: 1 + (b.seed % 5),
        },
        far[0] - 11.5 * s,
        far[1] + 0.5,
        { label: 'Cottage', layer: 'backdrop', yaw: s * 0.2, z: 5.6 },
      );
  }
  pl.put('buoy', 'buoy', { size: 1.1, lit: dark }, s * 9.5, 15, {
    label: 'Buoy',
    z: 0,
    tilt: [0.06, 0.1],
  });

  // ------------------------------------------------------------ views
  const rough = 1.1 * p.waves;
  const helm = aboard(0, q.wheel[1] + 0.32, q.deck);
  const head = (h: number): Vec3 => [helm[0], helm[1], helm[2] + h];
  pl.camera('wide', [s * 9, -19, 1.7 + rough], [s * -2.4, 4, 2.6], {
    shot: 'WIDE',
    lens: 30,
    note: 'low over the water: the whole boat, behind it the island with its light',
  });
  pl.camera('far', [s * 16, -44, 3 + rough], [s * -6, 20, 5], {
    shot: 'WIDE',
    lens: 35,
    note: 'the boat small and alone on the sea',
  });
  pl.camera('medium', [s * -6.4, -6.6, 1.55 + rough * 0.8], aboard(0, -length * 0.06, q.deck + 0.85), {
    shot: 'MEDIUM',
    lens: 36,
    note: 'from beside the boat: all of it, somebody at the wheel',
  });
  pl.camera('low', [s * 4.4, -5.6, 0.32 + rough * 0.75], head(0.8), {
    shot: 'LOW',
    lens: 26,
    note: 'close over the water, looking up at the bow and the wheel',
  });
  pl.camera('from_bow', aboard(0.35 * s, -length * 0.4, q.deck + 1.25), head(1.25), {
    shot: 'MEDIUM',
    lens: 30,
    note: 'from the bow back to the wheel',
  });
  pl.camera('helm_close', aboard(0.75 * s, -length * 0.21, q.deck + 1.35), head(1.38), {
    shot: 'DETAIL',
    lens: 45,
    note: 'the face of whoever steers',
  });
  pl.camera('reverse', aboard(-0.55 * s, length * 0.42, q.deck + 1.75), aboard(0, -length * 1.6, 1.3), {
    shot: 'REVERSE',
    lens: 28,
    note: 'over the shoulder of whoever steers, past the bow and out to sea',
  });
  pl.camera('island', [s * 7, -34, 2.2 + rough], [far[0] * 0.86, far[1], 9], {
    shot: 'WIDE',
    lens: 70,
    note: 'a long lens: the island with its light, near over the water',
  });
  pl.camera('high', [s * 7.5, -9.5, 10.5], [0, 0.6, 0.6], {
    shot: 'HIGH',
    lens: 32,
    note: 'from above: the boat and nothing but water',
  });

  // ------------------------------------------------------------ water and sky
  sea(pl, {
    level: 0,
    half: [half * 1.1, half * 1.1],
    cell: 0.5 * Math.sqrt(b.size / 60),
    reach: 1500,
    waves: p.waves,
    heading: s * 0.5,
    breaks: [
      [bow[0], bow[1], 0.2],
      ...(p.tower > 0
        ? ISLAND_ROCKS.map(([x, y, w]): [number, number, number] => [far[0] + x * s, far[1] + y, w * 0.45])
        : []),
    ],
    calm: [[0, 0, length * 0.6]],
    palette,
  });
  sky(pl, p, s * -0.1, 950, s * 0.36);
  return finish(
    pl,
    b,
    { ...p },
    palette,
    [2 * half, 2 * half],
    placeLight(p.light, {
      side: dark ? 180 + s * 50 : p.light === 'DAWN' ? 180 - s * 62 : -s * 58,
      mist: seaMist(b),
    }),
  );
}
