import type { Vec2, Vec3 } from '../../math/types';
import { clampNum, smoothstep } from '../../generate/builder';
import { choice, count, flag, share } from '../props/define';
import type { PlanetKind } from '../props/space';
import { linearHex, makePalette, mixHex, type Palette } from '../palette';
import { Planner, daylight } from '../planner';
import { Shape, addBeam, addBevelBox, addPanel, arc } from '../shape';
import { Site, smoothLine, type GroundPaint } from '../site';
import type { SetPlan } from '../types';
import { finish, r2, setKind, type SetBasics } from './define';
import { nightSky } from './light';
import { eyeOver } from './outside';

/*
 * SPACE: a base on a moon under black sky, a red planet with air, a small rock among asteroids, the
 * bridge of a ship before a wide window, or a laboratory on board.
 */

const params = {
  place: choice(
    ['SURFACE', 'ASTEROID', 'BRIDGE', 'LAB'] as const,
    'SURFACE',
    'Where the scene plays: on open ground, on a small rock in space, on the bridge of a ship, in its laboratory',
  ),
  soil: choice(['GREY', 'RED', 'ICE', 'VIOLET'] as const, 'GREY', 'What the ground is made of'),
  air: share(0, 'Air that hides the stars and hazes what is far: 0 a moon, 1 a dusty planet'),
  planet: choice(
    ['EARTH', 'GAS', 'RINGED', 'ROCK', 'ICE', 'NONE'] as const,
    'EARTH',
    'The planet that stands in the sky',
  ),
  planet_size: share(0.4, 'How large it stands there'),
  stars: share(0.85, 'How many stars'),
  craters: share(0.6, 'Craters on the ground'),
  rocks: share(0.5, 'Rocks; towers of rock where there is air'),
  asteroids: share(0, 'Rocks that float in the sky'),
  rocket: flag(true, 'A rocket with its ladder down'),
  domes: count(0, 4, 2, 'Domes to live in'),
  vehicles: flag(true, 'A rover and a radio dish'),
  consoles: count(0, 6, 4, 'Consoles on board'),
  lights: choice(['WHITE', 'BLUE', 'RED', 'AMBER'] as const, 'BLUE', 'Colour of the lights on board'),
};

export const SPACE = setKind({
  id: 'SPACE',
  name: 'Space',
  own_sky: 'has the sky of space: `air`, `stars` and `planet` of set.update change it',
  description:
    'Places between the stars: a moon base with a rocket, a red planet, a small rock among asteroids, ' +
    'the bridge of a ship before its window, a laboratory on board',
  variants: {
    MOON_BASE: { note: 'domes, a rocket, a rover on grey ground, the Earth in a black sky' },
    RED_PLANET: {
      note: 'red dust, towers of rock, a hazy sky, a dome and a rover',
      params: {
        soil: 'RED',
        air: 0.85,
        planet: 'ROCK',
        planet_size: 0.15,
        rocket: false,
        domes: 2,
        craters: 0.2,
        rocks: 0.9,
      },
    },
    ASTEROID: {
      note: 'a small rock one can walk around, others float about it, a planet with rings',
      params: {
        place: 'ASTEROID',
        planet: 'RINGED',
        planet_size: 0.8,
        asteroids: 0.8,
        soil: 'VIOLET',
        rocket: true,
        domes: 0,
        vehicles: false,
        craters: 0.8,
      },
      basics: { size: 24 },
    },
    BRIDGE: {
      note: 'the bridge of a ship: consoles, seats, stars and a planet before the wide window',
      params: { place: 'BRIDGE', planet: 'GAS', planet_size: 0.75 },
      basics: { size: 10 },
    },
    LABORATORY: {
      note: 'on board: tanks with plants, a table, screens, a round window',
      params: { place: 'LAB', lights: 'WHITE', planet: 'EARTH', consoles: 2 },
      basics: { size: 8 },
    },
  },
  basics: { size: 40, season: 'SUMMER', density: 1, age: 0.3, mist: 0 },
  size: [6, 120],
  params,
  plan: (b, p) => (p.place === 'BRIDGE' || p.place === 'LAB' ? aboard(b, p) : outside(b, p)),
});

interface Params {
  place: 'SURFACE' | 'ASTEROID' | 'BRIDGE' | 'LAB';
  soil: 'GREY' | 'RED' | 'ICE' | 'VIOLET';
  air: number;
  planet: PlanetKind | 'NONE';
  planet_size: number;
  stars: number;
  craters: number;
  rocks: number;
  asteroids: number;
  rocket: boolean;
  domes: number;
  vehicles: boolean;
  consoles: number;
  lights: 'WHITE' | 'BLUE' | 'RED' | 'AMBER';
}

const SOILS: Record<Params['soil'], { ground: string; ground_b: string; path: string; sky: string }> = {
  GREY: { ground: '#a5a6ac', ground_b: '#85868f', path: '#b9babd', sky: '#c3c5cc' },
  RED: { ground: '#c97a50', ground_b: '#a85c3c', path: '#d99a6c', sky: '#eab48a' },
  ICE: { ground: '#cfe2ee', ground_b: '#a3c3d9', path: '#e6f1f7', sky: '#bfe0ec' },
  VIOLET: { ground: '#8f7fae', ground_b: '#6d5f92', path: '#a898c2', sky: '#c9a5cf' },
};

const LIGHTS: Record<Params['lights'], [string, string]> = {
  WHITE: ['#f2f7ff', '#bfe4f0'],
  BLUE: ['#9fcbff', '#4fb4ff'],
  RED: ['#ffb0a0', '#ff5a48'],
  AMBER: ['#ffdca8', '#ffb04a'],
};

/** What a script calls them. */
const PLANET_NAMES: Record<PlanetKind, string> = {
  EARTH: 'Earth',
  ROCK: 'Moon',
  GAS: 'Planet',
  RINGED: 'Planet',
  ICE: 'Planet',
};

/** A planet in the sky, `at` radians from the middle of the view and above the horizon. */
function skyPlanet(pl: Planner, p: Params, at: [number, number], d: number, eye: Vec3 = [0, 0, 0]): void {
  if (p.planet === 'NONE') return;
  const r = d * (0.035 + 0.24 * p.planet_size);
  const [a, h] = at;
  const c: Vec3 = [
    eye[0] + Math.sin(a) * Math.cos(h) * d,
    eye[1] + Math.cos(a) * Math.cos(h) * d,
    eye[2] + Math.sin(h) * d,
  ];
  pl.put(
    'planet',
    'planet',
    { radius: r2(r), kind: p.planet, seed: 1 + (pl.rng(0x706c).int(0, 9) % 9) },
    c[0],
    c[1],
    { label: PLANET_NAMES[p.planet], layer: 'backdrop', z: c[2], yaw: 0.6 },
  );
}

function outside(basics: SetBasics, p: Params): SetPlan {
  const b = { ...basics, size: Math.max(basics.size, p.place === 'ASTEROID' ? 18 : 30) };
  const soil = SOILS[p.soil];
  const small = p.place === 'ASTEROID';
  const own: Palette = {
    ground: soil.ground,
    ground_b: soil.ground_b,
    path: soil.path,
    rock: mixHex(soil.ground_b, '#5a5560', 0.3),
    rock_b: mixHex(soil.ground_b, '#3a3842', 0.45),
    mesa: soil.ground_b,
    mesa_b: soil.ground,
    mesa_c: mixHex(soil.ground_b, '#402a2a', 0.35),
    far: mixHex(soil.ground_b, soil.sky, 0.55 * p.air),
    far_b: mixHex(soil.ground_b, soil.sky, 0.75 * p.air),
  };
  const palette = makePalette(own, b.palette);
  const { seed } = b;
  const hx = b.size / 2;
  const hy = b.size * 0.5;
  const k = b.size / 40;
  const s = new Planner(seed).rng(0x7370).chance(0.5) ? 1 : -1;
  const R = hx * 0.92;
  const site: Site = new Site({
    seed,
    half: [hx, hy],
    reach: small ? b.size * 0.75 : b.size * 3.4,
    cell: b.size / 96,
    land: (x, y) => {
      const n = site.noise;
      const e = Math.hypot(x, y);
      const base = 0.7 * n.fractal(x / 12, y / 12, 1, { octaves: 2 }) + 0.04 * n.noise3(x / 1.4, y / 1.4, 2);
      // a small world falls away on all sides
      if (small)
        return base * 0.35 - (e * e) / (R * 3.1) - 2.4 * smoothstep(R * 0.72, R * 1.16, e) ** 2 * R * 0.5;
      const rim = smoothstep(1.1, 2.8, Math.hypot(x / hx, y / hy));
      return (
        base + rim * (2 + 7 * Math.max(0, n.fractal(x / 42, y / 42, 5, { octaves: 2 }))) * (y > -hy ? 1 : 0.3)
      );
    },
  });
  const pl = new Planner(seed, site);
  const rng = pl.rng(0x7371);
  const eye = eyeOver(pl);

  // ------------------------------------------------------------ what is built
  const M: Vec2 = [s * hx * 0.02, -hy * 0.12];
  const tall = small ? 5.6 : 10;
  const K: Vec2 = small ? [s * hx * 0.36, hy * 0.24] : [s * hx * 0.4, hy * 0.42];
  const D: Vec2 = [-s * hx * 0.34, hy * 0.36];
  if (p.rocket) site.addPad({ at: K, half: [tall * 0.32, tall * 0.32], yaw: 0, round: true, shoulder: 2.5 });
  // the domes, the main one first
  const domes: [Vec2, number, number][] = [
    [[D[0] + s * 0.6, D[1] - 0.2], 6, s * 0.12],
    [[D[0] - s * 7, D[1] + 3.4], 4.6, s * 0.5],
    [[D[0] + s * 1.5, D[1] + 9], 5, -s * 0.2],
    [[D[0] + s * 9.5, D[1] + 11], 4, -s * 0.4],
  ];
  domes.slice(0, p.domes).forEach(([at, size], i) => {
    if (!i || (Math.abs(at[0]) < hx && at[1] < hy * 1.1))
      site.addPad({ at, half: [size * 0.75, size * 0.8], yaw: 0, round: true, shoulder: 3.5, wavy: 0.05 });
  });
  const lock: Vec2 = [D[0] + s * 1.3, D[1] - 5.9];
  const goal: Vec2 = p.domes > 0 ? lock : p.rocket ? [K[0] - s * 0.2, K[1] - tall * 0.36] : [0, hy * 0.5];
  const line = smoothLine(
    [
      [-s * hx * 0.16, -hy * (small ? 0.62 : 1.9)],
      [-s * hx * 0.1, -hy * (small ? 0.5 : 0.95)],
      M,
      [(M[0] + goal[0]) / 2 + s * 0.6, (M[1] + goal[1]) / 2],
      goal,
    ],
    0.6,
  );
  site.addWay(
    { key: 'path', kind: 'path', points: line, width: 1.6 },
    { depth: 0.03, shoulder: 0.9, ease: 4 },
  );
  const zM = site.height(M[0], M[1]);
  pl.mark('ground', M[0], M[1], { radius: 1.2, note: 'on open ground, the sky above' });
  if (p.rocket) {
    pl.mark('rocket', K[0] - s * tall * 0.1, K[1] - tall * 0.24 - 1.4, {
      radius: 0.8,
      note: 'at the foot of the ladder',
    });
    pl.put('rocket', 'rocket', { height: tall, open: true, lit: true, seed: 1 }, K[0], K[1], {
      layer: 'structures',
      yaw: -s * 0.25,
      foot: tall * 0.2,
      solid: tall * 0.27,
      height: tall,
    });
    pl.lamp({
      key: 'hatch_light',
      label: 'Light from the Hatch',
      at: [K[0] - s * 0.1 * tall, K[1] - tall * 0.24, site.height(K[0], K[1]) + tall * 0.36],
      energy: 70 * tall,
      color: '#ffce8a',
      size: 0.4,
    });
  }
  if (p.domes > 0) {
    pl.mark('door', lock[0], lock[1], { radius: 0.9, note: 'before the lock of the dome' });
    domes.slice(0, p.domes).forEach(([q, size, yaw], i) => {
      if (
        i &&
        (Math.abs(q[0]) > hx ||
          q[1] > hy * 1.1 ||
          !site.free(q[0], q[1], size * 0.6, size * 0.6, { way: 0.5, views: false }))
      )
        return;
      pl.put('dome', 'habitat', { size, lit: true, seed: 1 + i }, q[0], q[1], {
        label: 'Dome',
        layer: 'structures',
        yaw,
        sink: i ? 0.08 : 0,
        foot: size * 0.6,
        solid: size * 0.58,
        height: size * 0.6,
      });
      pl.lamp({
        key: 'dome_light',
        label: 'Light of the Dome',
        at: [
          q[0] + Math.sin(yaw) * (size / 2 + 1.9),
          q[1] - Math.cos(yaw) * (size / 2 + 1.9),
          site.height(q[0], q[1]) + 1.7,
        ],
        energy: 110,
        color: '#ffd6a0',
        size: 0.4,
      });
    });
  }
  const c0: Vec2 = small ? [-s * hx * 0.2, -hy * 0.78] : [-s * hx * 0.26, -hy * 0.98];
  const up = small ? 1.4 : 0;
  pl.camera('wide', eye(c0, 1.8 + up), [s * hx * 0.04, hy * 0.4, zM + (small ? 2 : 3.4)], {
    shot: 'WIDE',
    lens: 25,
    note: 'over the ground to what is built, much sky',
    free: 0.5,
  });
  pl.camera('medium', eye([M[0] + s * 2.6, M[1] - 5.2], 1.5 + up * 0.2), [M[0], M[1], zM + 1.45], {
    shot: 'MEDIUM',
    lens: 40,
    note: 'somebody on the open ground',
    free: 0.8,
    reach: 1.3,
  });
  pl.camera('low', eye([M[0] + s * 1.4, M[1] - 5.8], 0.4), [M[0] + s * 1, M[1] + 9, zM + 5.5], {
    shot: 'LOW',
    lens: 22,
    note: 'from the dust up to the planet',
    free: 0.55,
  });
  pl.camera('reverse', eye([M[0] + s * 1, M[1] + 4.6], 1.75), [M[0] - s * 1.4, -hy, zM + 1.3], {
    shot: 'REVERSE',
    lens: 28,
    note: 'back over the empty ground',
    free: 0.5,
  });
  pl.camera(
    'high',
    small ? [-s * hx * 0.75, -hy * 0.95, zM + 6.5] : eye([-s * hx * 0.7, -hy * 0.75], 9 * k + 1),
    [0, hy * 0.2, zM],
    {
      shot: 'HIGH',
      lens: 27,
      note: 'from above',
      free: 0.3,
      reach: 0.5,
    },
  );

  // ------------------------------------------------------------ rover, dish, crates
  if (p.vehicles) {
    const q: Vec2 = [M[0] + s * hx * 0.3, M[1] + hy * 0.12];
    if (site.free(q[0], q[1], 1.6, 2, { way: 0.4 })) {
      pl.put('rover', 'rover', {}, q[0], q[1], {
        layer: 'structures',
        yaw: -s * 0.9,
        foot: 0.9,
        solid: 1.8,
        height: 2,
      });
      pl.mark('rover', q[0] - s * 0.6, q[1] - 2.6, { radius: 0.7, note: 'beside the rover' });
    }
    const v: Vec2 = [-s * hx * 0.72, hy * 0.12];
    if (site.free(v[0], v[1], 1.2, 4))
      pl.put('dish', 'dish', { height: 2.6, size: 2.6 }, v[0], v[1], {
        layer: 'structures',
        yaw: s * 0.5,
        foot: 0.8,
        solid: 1.1,
        height: 4,
      });
    for (let i = 0; i < 4; i++) {
      const c: Vec2 = [lock[0] - s * (2.6 + (i % 2) * 0.9), lock[1] + 0.6 + i * 0.5];
      if (p.domes > 0 && site.free(c[0], c[1], 0.45, 0.7, { way: 0.2 }))
        pl.put('case', 'crate', { size: [0.8, 0.6, 0.5], lid: true, seed: 1 + i }, c[0], c[1], {
          label: 'Case',
          yaw: rng.spread(0.4),
          foot: 0.3,
          solid: 0.5,
          height: 0.6,
          tokens: { wood: 'hull', plank: 'hull', iron: 'steel' },
        });
    }
  }

  // ------------------------------------------------------------ craters, rocks
  if (p.craters > 0) {
    const near = site.strew({
      salt: 51,
      half: [hx * (small ? 0.6 : 0.96), hy * (small ? 0.6 : 0.96)],
      spacing: 5,
      density: () => 0.75 * p.craters,
      accept: (x, y) => site.free(x, y, 1.9, 0.3, { way: 0.2, views: false }),
      max: Math.round(18 * p.craters * Math.max(0.6, k)),
    });
    near.forEach((q, i) => {
      const size = [2.6, 1.4, 4, 1.8][i % 4];
      if (!site.free(q[0], q[1], size * 0.8, 0.3, { way: 0.1, views: false })) return;
      const level = [0, 1, 2, 3].map((j) =>
        site.height(q[0] + Math.cos(j * 1.57) * size * 0.7, q[1] + Math.sin(j * 1.57) * size * 0.7),
      );
      if (Math.max(...level) - Math.min(...level) > size * 0.12) return;
      pl.put('crater', 'crater', { size, seed: 1 + (i % 5) }, q[0], q[1], {
        label: 'Crater',
        yaw: rng.range(0, 6),
        foot: size * 0.5,
        sink: 0.02,
      });
    });
    if (!small) {
      const far = site.strew({
        salt: 52,
        half: [hx * 2.6, hy * 2.6],
        spacing: 9,
        density: () => 0.6 * p.craters,
        accept: (x, y) =>
          Math.max(Math.abs(x) / hx, Math.abs(y) / hy) > 1.12 && site.free(x, y, 3, 0.3, { way: 1 }),
        max: Math.round(70 * p.craters),
      });
      if (far.length)
        pl.scatterMix(
          'far_craters',
          [
            { model: 'crater', params: { size: 5, seed: 6 } },
            { model: 'crater', params: { size: 8, seed: 7 } },
          ],
          far,
          { label: 'Far Craters', size: 1, size_random: 0.45, sink: 0.03, foot: 2.5, layer: 'backdrop' },
        );
    }
  }
  const stones = site.strew({
    salt: 53,
    half: [hx * (small ? 0.75 : 0.97), hy * (small ? 0.75 : 0.97)],
    spacing: 3,
    density: (x, y) => p.rocks * (0.15 + 0.6 * smoothstep(0.3, 0.9, Math.hypot(x / hx, y / hy))),
    accept: (x, y) => site.free(x, y, 0.8, 1, { way: 0.4 }),
    max: Math.round(34 * p.rocks),
  });
  stones.forEach((q, i) => {
    const size = [0.8, 1.7, 0.55, 2.6, 1.2][i % 5];
    pl.put('rocks', 'rock_group', { size, cuts: 0.6, moss: 0, seed: 1 + (i % 4), detail: 1 }, q[0], q[1], {
      label: 'Rocks',
      yaw: rng.range(0, 6),
      foot: size * 0.35,
      sink: 0.07,
      solid: size * 0.5,
      height: size * 0.5,
    });
  });
  if (p.air > 0.3 && !small)
    for (let i = 0; i < Math.round(8 * p.rocks); i++) {
      const a = (i % 2 ? 1 : -1) * (0.16 + 0.2 * Math.ceil(i / 2)) + rng.spread(0.07);
      const d = b.size * rng.range(1.15, 2.2);
      const h = b.size * rng.range(0.22, 0.6);
      const tower = i % 3 !== 1;
      const w = tower ? h * 0.65 : h * 2.1;
      const q: Vec2 = [Math.sin(a) * d, Math.cos(a) * d];
      pl.put(
        'rock_tower',
        'butte',
        {
          form: tower ? 'TOWER' : 'TABLE',
          width: r2(w),
          depth: r2(w * 0.7),
          height: r2(h),
          detail: 1,
          seed: 1 + ((seed + i * 5) % 40),
        },
        q[0],
        q[1],
        { label: 'Rock Tower', layer: 'backdrop', yaw: rng.range(0, 3), sink: h * 0.1, foot: w * 0.3 },
      );
    }
  if (small) {
    // the under side of the small world
    const under = new Shape();
    const n = 40;
    const rows = 9;
    const noise = site.noise;
    const ring = Array.from({ length: rows }, (_, j) => {
      const t = j / (rows - 1);
      return Array.from({ length: n }, (_, i) => {
        const a = (i / n) * Math.PI * 2;
        const r0 = b.size * 0.56;
        const r =
          r0 *
          Math.cos((t * Math.PI) / 2) ** 0.7 *
          (1 + 0.2 * noise.noise3(Math.cos(a) * 1.8, Math.sin(a) * 1.8, t * 2 + 4) * Math.min(1, t * 4));
        const z0 = site.height(Math.cos(a) * r0, Math.sin(a) * r0) + 0.05;
        under.tint(0.75 - 0.35 * t);
        return under.vert([Math.cos(a) * r, Math.sin(a) * r, z0 - t * b.size * 0.42]);
      });
    });
    for (let j = 0; j + 1 < rows; j++)
      for (let i = 0; i < n; i++) {
        const q = (i + 1) % n;
        under.face([ring[j][q], ring[j][i], ring[j + 1][i]], 0, false);
        under.face([ring[j][q], ring[j + 1][i], ring[j + 1][q]], 0, false);
      }
    pl.shape({ key: 'under_side', label: 'Under Side of the Rock', shape: under, slots: ['rock'] });
  }
  if (p.asteroids > 0) {
    const m = Math.round(70 * p.asteroids);
    for (let i = 0; i < m; i++) {
      const a = rng.spread(small ? 2.6 : 1.4);
      const d = b.size * rng.range(small ? 0.9 : 1.6, 4.5);
      const size = b.size * rng.range(0.02, 0.09) * (i % 7 === 0 ? 2.6 : 1);
      const z = d * rng.spread(0.42) + (small ? 0 : d * 0.55);
      if (Math.abs(z) < size && d < b.size) continue;
      pl.put(
        'asteroid',
        'rock',
        { size: [1, 0.8, 0.75], cuts: 0.7, moss: 0, detail: 1, seed: 1 + (i % 6) },
        Math.sin(a) * d,
        Math.cos(a) * d,
        {
          label: 'Asteroid',
          layer: 'backdrop',
          z,
          yaw: rng.range(0, 6),
          tilt: [rng.range(0, 3), rng.range(0, 3)],
          scale: r2(size),
        },
      );
    }
  }

  // ------------------------------------------------------------ the sky
  const far = b.size * 9;
  if (!small) {
    pl.ridge({
      key: 'hills',
      label: 'Hills',
      token: 'far',
      distance: b.size * 2.9,
      depth: b.size,
      height: 20,
      wave: 38,
      sharp: 0.5,
      salt: 61,
    });
    pl.ridge({
      key: 'far_hills',
      label: 'Far Hills',
      token: 'far_b',
      distance: b.size * 4.6,
      depth: b.size * 1.5,
      height: 42,
      wave: 80,
      sharp: 0.6,
      salt: 62,
    });
  }
  const dark = 1 - p.air;
  if (p.stars > 0 && dark > 0.25)
    nightSky(pl, {
      stars: p.stars * smoothstep(0.25, 0.7, dark),
      moon: null,
      aurora: 0,
      towards: 0,
      distance: far,
    });
  skyPlanet(pl, p, [-s * (0.16 + 0.26 * p.planet_size), small ? 0.3 : 0.24 + 0.2 * p.planet_size], far * 0.8);
  const world = daylight({
    azimuth: s * 74,
    elevation: small ? 34 : 27,
    sun: p.soil === 'RED' ? '#ffe0bd' : '#fff6e6',
    zenith: mixHex('#04050c', mixHex(soil.sky, '#8a5a4a', 0.35), p.air),
    horizon: mixHex('#0a0d1a', soil.sky, p.air),
    ground: mixHex('#2c2d35', soil.ground_b, 0.4 + 0.5 * p.air),
    intensity: 8.5 - 2 * p.air,
    ambient: 0.9 + 0.35 * p.air,
    mist: p.air * (0.0016 + 0.006 * b.mist),
  });
  pl.lamp({
    key: 'fill_light',
    label: 'Light from the Ground',
    type: 'AREA',
    at: [-s * hx * 0.8, -hy * 0.9, 7 * k + 2],
    rotation: [0.9, 0, -s * 0.7],
    energy: 900 * k * k * (1 - 0.8 * p.air),
    color: '#a9bdf0',
    size: 8,
    fill: true,
  });
  const paints: GroundPaint[] = [
    { token: 'ground', mask: () => 1 },
    { token: 'ground_b', mask: (x, y) => 0.8 * smoothstep(0.42, 0.75, site.patch(x, y, 9 * k, 2)) },
    {
      token: 'path',
      mask: (x, y) =>
        0.75 *
        (1 - smoothstep(-0.2, 0.5, site.toWay(x, y, ['path']) + 0.6 * (site.patch(x, y, 1.2, 4) - 0.5))),
    },
    { token: 'rock', mask: (x, y) => 0.8 * smoothstep(0.45, 0.9, site.slope(x, y, 1)) },
  ];
  palette.ground = linearHex(
    pl.addGround(palette, paints, () => 1, small ? (x, y) => Math.hypot(x, y) > b.size * 0.565 : undefined),
  );
  return finish(pl, b, { ...p }, palette, [2 * hx, 2 * hy], world);
}

// ---------------------------------------------------------------- on board

function aboard(b: SetBasics, p: Params): SetPlan {
  const lab = p.place === 'LAB';
  const [tone, glow] = LIGHTS[p.lights];
  const palette = makePalette(
    {
      floor: lab ? '#c3cad2' : '#5f6878',
      floor_b: lab ? '#a9b2bd' : '#4b5363',
      hull: lab ? '#eef1f4' : '#aab3c2',
      hull_b: lab ? '#7f8b9b' : '#3d4657',
      display: p.lights === 'RED' ? '#ff7a5c' : p.lights === 'AMBER' ? '#ffc469' : '#4fd0e8',
      light_strip: glow,
      cloth: lab ? '#4f86b8' : '#c4513f',
    },
    b.palette,
  );
  const pl = new Planner(b.seed);
  const s = pl.rng(0x7368).chance(0.5) ? 1 : -1;
  const hx = clampNum(b.size / 2, 3.4, 11);
  const hy = clampNum(b.size * 0.46, 3.2, 10);
  const H = clampNum(2.7 + b.size * 0.06, 3, 5);
  const rng = pl.rng(0x7369);

  // ------------------------------------------------------------ deck
  const floor = new Shape();
  const cell = 1.05;
  const [nx, ny] = [Math.round((2 * hx) / cell), Math.round((2 * hy) / cell)];
  for (let j = 0; j < ny; j++)
    for (let i = 0; i < nx; i++) {
      const [x0, x1] = [-hx + (2 * hx * i) / nx, -hx + (2 * hx * (i + 1)) / nx];
      const [y0, y1] = [-hy + (2 * hy * j) / ny, -hy + (2 * hy * (j + 1)) / ny];
      const g = 0.014;
      floor.tint(rng.range(0.86, 1));
      floor.face(
        [
          floor.vert([x0 + g, y0 + g, 0]),
          floor.vert([x1 - g, y0 + g, 0]),
          floor.vert([x1 - g, y1 - g, 0]),
          floor.vert([x0 + g, y1 - g, 0]),
        ],
        Math.abs((i + 0.5) / nx - 0.5) * 2 * hx < 1.1 ? 1 : 0,
      );
    }
  floor.tint(0.4);
  floor.face(
    [
      floor.vert([-hx, -hy, -0.02]),
      floor.vert([hx, -hy, -0.02]),
      floor.vert([hx, hy, -0.02]),
      floor.vert([-hx, hy, -0.02]),
    ],
    1,
  );
  floor.tint(1);
  // strips of light beside the way
  for (const q of [-1, 1])
    addBevelBox(
      floor,
      [q * 1.24 - 0.035, -hy, -0.01],
      [q * 1.24 + 0.035, hy - (lab ? 0.2 : 1.6), 0.012],
      0.004,
      { mat: 2 },
    );
  pl.shape({
    key: 'floor',
    label: 'Floor',
    layer: 'ground',
    shape: floor,
    slots: ['floor', 'floor_b', 'light_strip'],
  });

  // ------------------------------------------------------------ hull: ribs, panels, the window
  const hull = new Shape();
  const [panel, dark, strip, metal] = [0, 1, 2, 3];
  // section of the ship across Y: leaning walls, a flat roof
  const line: Vec2[] = [
    [hx, 0],
    [hx + 0.12, 0.9],
    [hx - 0.1, H * 0.62],
    [hx - 0.75, H * 0.92],
    [hx * 0.42, H],
  ];
  const wallFace = (p0: Vec2, p1: Vec2, y0: number, y1: number, mat: number, k: number, e = 0): void => {
    for (const q of [-1, 1]) {
      hull.tint(k);
      const v = [
        [p0, y0],
        [p0, y1],
        [p1, y1],
        [p1, y0],
      ].map(([c, y]) => hull.vert([q * ((c as Vec2)[0] - e), y as number, (c as Vec2)[1]]));
      hull.face(q > 0 ? v.reverse() : v, mat, false);
    }
  };
  const bays = Math.max(2, Math.round((2 * hy) / 1.7));
  for (let i = 0; i < bays; i++) {
    const [y0, y1] = [-hy + (2 * hy * i) / bays, -hy + (2 * hy * (i + 1)) / bays];
    for (let j = 0; j + 1 < line.length; j++) {
      wallFace(line[j], line[j + 1], y0, y1, dark, 0.7);
      const cut = (t: number): Vec2 => [
        line[j][0] + (line[j + 1][0] - line[j][0]) * t,
        line[j][1] + (line[j + 1][1] - line[j][1]) * t,
      ];
      wallFace(cut(0.05), cut(0.95), y0 + 0.16, y1 - 0.06, panel, rng.range(0.88, 1), 0.035);
    }
    // roof between the walls, with a long light
    for (const [x0, x1, mat, z] of [
      [-hx * 0.42, -0.5, panel, H],
      [0.5, hx * 0.42, panel, H],
      [-0.5, 0.5, dark, H + 0.05],
    ] as const) {
      hull.tint(0.9);
      hull.face(
        [hull.vert([x0, y0, z]), hull.vert([x0, y1, z]), hull.vert([x1, y1, z]), hull.vert([x1, y0, z])],
        mat,
        false,
      );
    }
    hull.tint(1);
    addBevelBox(hull, [-0.32, y0 + 0.2, H - 0.02], [0.32, y1 - 0.2, H + 0.04], 0.01, { mat: strip });
    // ribs
    for (const q of [-1, 1])
      for (let j = 0; j + 1 < line.length; j++)
        addBeam(
          hull,
          [q * (line[j][0] - 0.03), y0 + 0.06, line[j][1]],
          [q * (line[j + 1][0] - 0.03), y0 + 0.06, line[j + 1][1]],
          0.12,
          0.12,
          { mat: metal },
        );
    addBeam(hull, [-hx * 0.42, y0 + 0.06, H - 0.03], [hx * 0.42, y0 + 0.06, H - 0.03], 0.12, 0.12, {
      mat: metal,
    });
  }
  for (const q of [-1, 1])
    addBevelBox(hull, [q * (hx + 0.06) - 0.03, -hy, 0.93], [q * (hx + 0.06) + 0.03, hy, 0.99], 0.008, {
      mat: strip,
    });
  pl.shape({
    key: 'hull_walls',
    label: 'Hull Walls',
    shape: hull,
    slots: ['hull', 'hull_b', 'light_strip', 'steel'],
    one_sided: true,
  });

  const backWall = new Shape();
  const section: Vec2[] = [
    ...line,
    ...line
      .slice()
      .reverse()
      .map(([x, z]): Vec2 => [-x, z]),
  ];
  if (lab) {
    // a wall with a round window
    const r = Math.min(1.15, H * 0.34);
    const c: Vec2 = [0, H * 0.55];
    const n = 40;
    const outer = Array.from({ length: n }, (_, i): Vec2 => {
      const a = (i / n) * Math.PI * 2;
      // where the ray from the middle of the window meets the section
      let best = 99;
      for (let j = 0; j < section.length; j++) {
        const [q0, q1] = [section[j], section[(j + 1) % section.length]];
        const [dx, dy, ex, ey] = [Math.cos(a), Math.sin(a), q1[0] - q0[0], q1[1] - q0[1]];
        const det = dx * ey - dy * ex;
        if (Math.abs(det) < 1e-9) continue;
        const [wx, wy] = [q0[0] - c[0], q0[1] - c[1]];
        const t = (wx * ey - wy * ex) / det;
        const u = (wx * dy - wy * dx) / det;
        if (t > 0 && u >= -1e-6 && u <= 1 + 1e-6) best = Math.min(best, t);
      }
      return [c[0] + Math.cos(a) * best, c[1] + Math.sin(a) * best];
    });
    for (let i = 0; i < n; i++) {
      const k = (i + 1) % n;
      const e = (j: number, q: number): Vec2 => [
        c[0] + Math.cos((j / n) * Math.PI * 2) * q,
        c[1] + Math.sin((j / n) * Math.PI * 2) * q,
      ];
      const v = (u: Vec2, y = 0) => backWall.vert([u[0], hy + y, u[1]]);
      backWall.tint(0.94 + 0.06 * (i % 2));
      backWall.face([v(e(k, r)), v(e(i, r)), v(outer[i]), v(outer[k])].reverse(), 0, false);
      backWall.tint(1);
      backWall.face(
        [v(e(k, r), -0.07), v(e(i, r), -0.07), v(e(i, r + 0.17), -0.07), v(e(k, r + 0.17), -0.07)].reverse(),
        3,
        false,
      );
      backWall.face([v(e(i, r), -0.07), v(e(k, r), -0.07), v(e(k, r), 0.3), v(e(i, r), 0.3)], 1, false);
    }
  } else {
    // the wide window: posts that lean outwards, sills
    const [z0, z1] = [0.75, H * 0.94];
    const w = hx - 0.35;
    const panes = Math.max(3, Math.round((2 * w) / 1.9) | 1);
    addPanel(
      backWall,
      [
        [-hx - 0.1, 0],
        [hx + 0.1, 0],
        [hx + 0.12, z0],
        [-hx - 0.12, z0],
      ],
      hy,
      hy + 0.2,
      { mat: 0 },
    );
    addPanel(
      backWall,
      [
        [-hx, z1],
        [hx, z1],
        [hx - 0.6, H + 0.1],
        [-hx + 0.6, H + 0.1],
      ],
      hy,
      hy + 0.2,
      { mat: 0 },
    );
    for (const q of [-1, 1])
      addPanel(
        backWall,
        q > 0
          ? [
              [w, z0],
              [hx + 0.14, z0],
              [hx, z1],
              [w - 0.2, z1],
            ]
          : [
              [-hx - 0.14, z0],
              [-w, z0],
              [-w + 0.2, z1],
              [-hx, z1],
            ],
        hy,
        hy + 0.2,
        { mat: 0 },
      );
    for (let i = 0; i <= panes; i++) {
      const u = -1 + (2 * i) / panes;
      addBeam(backWall, [u * w, hy + 0.05, z0], [u * (w - 0.2), hy + 0.05, z1], i % panes ? 0.1 : 0.2, 0.22, {
        mat: 3,
      });
    }
    addBevelBox(backWall, [-w, hy - 0.22, z0 - 0.06], [w, hy + 0.22, z0 + 0.03], 0.02, { mat: 3 });
    addBevelBox(backWall, [-w, hy - 0.06, z0 - 0.2], [w, hy + 0.0, z0 - 0.14], 0.01, { mat: 2 });
  }
  pl.shape({
    key: 'back_wall',
    label: 'Back Wall',
    shape: backWall,
    slots: ['hull', 'hull_b', 'light_strip', 'steel'],
  });

  // the side towards the audience, with a sliding door
  const front = new Shape();
  front.face(section.map(([x, z]) => front.vert([x, -hy, z])).reverse(), 0, false);
  const leaf = arc(0, 1.35, 0.85, -0.6, Math.PI + 0.6, 10, 0.95);
  const flat = (k: number, y: number, mat: number) =>
    front.face(leaf.map(([x, z]) => front.vert([x * k, -hy + y, 1.2 + (z - 1.2) * k])).reverse(), mat, false);
  flat(1.16, 0.02, 1);
  flat(1, 0.04, 0);
  addBevelBox(front, [-0.012, -hy + 0.04, 0.5], [0.012, -hy + 0.055, 2.2], 0.003, { mat: 1 });
  addBevelBox(front, [-0.45, -hy + 0.03, 2.42], [0.45, -hy + 0.07, 2.48], 0.01, { mat: 2 });
  pl.shape({
    key: 'front_wall',
    label: 'Front Wall',
    shape: front,
    slots: ['hull', 'hull_b', 'light_strip'],
    one_sided: true,
  });

  // ------------------------------------------------------------ what is on board
  const place = (
    key: string,
    model: string,
    q: Vec2,
    o: Record<string, unknown> = {},
    put: { yaw?: number; label?: string; tokens?: Record<string, string> } = {},
  ) => pl.put(key, model, o, q[0], q[1], { layer: 'structures', ...put });
  if (lab) {
    const tanks = Math.max(1, Math.floor((2 * hy - 1.4) / 1.35));
    for (let i = 0; i < tanks; i++)
      place(
        'tank',
        'lab_tank',
        [s * (hx - 0.75), hy - 0.95 - i * 1.35],
        { height: r2(H * 0.74), radius: 0.44, hold: i % 3 === 1 ? 'LIGHT' : 'PLANT', seed: 1 + i },
        { label: 'Glass Tank' },
      );
    const t: Vec2 = [-s * 0.15, hy * 0.18];
    place(
      'table',
      'table',
      t,
      { width: 2, depth: 0.9, height: 0.86, seed: 1 },
      { label: 'Table', tokens: { wood: 'hull' } },
    );
    const things: [string, Record<string, unknown>, number, number][] = [
      ['thing', { item: 'BOOKS' }, -0.65, 0.12],
      ['cup', { item: 'JAR' }, 0.1, 0.15],
      ['cup', { item: 'BOTTLE' }, 0.36, 0.05],
      ['thing', { item: 'PAPERS' }, -0.1, -0.2],
      ['cup', { item: 'MUG' }, 0.75, -0.18],
    ];
    for (const [key, o, dx, dy] of things)
      pl.put(key, key === 'cup' ? 'tableware' : 'thing', o, t[0] + dx, t[1] + dy, {
        label: key === 'cup' ? 'Glassware' : 'Papers',
        z: 0.86,
      });
    place(
      'stool',
      'pilot_seat',
      [t[0] - s * 1.45, t[1] - 0.35],
      { height: 1 },
      { yaw: s * 2.2, label: 'Seat' },
    );
    pl.mark('seat', t[0] - s * 1.45, t[1] - 0.35, {
      z: 0.5,
      radius: 0,
      yaw: s * 2.2,
      note: 'on the seat at the table (0.5 m high)',
    });
    pl.mark('table', t[0] + 0.45, t[1] + 1, {
      radius: 0.5,
      note: 'behind the table, looking to the audience',
    });
    pl.mark('tanks', s * (hx - 1.95), 0.1, {
      radius: 0.6,
      yaw: (s * Math.PI) / 2,
      note: 'before the glass tanks',
    });
    for (let i = 0; i < Math.min(p.consoles, 3); i++) {
      const y = hy - 1.4 - i * 2.1;
      if (y < -hy + 1.4) break;
      place(
        'console',
        'console',
        [-s * (hx - 0.55), y],
        { width: 1.9, screens: 2, seed: 1 + i },
        { yaw: (s * Math.PI) / 2, label: 'Console' },
      );
      if (i === 0)
        pl.mark('console', -s * (hx - 1.45), y, {
          radius: 0.5,
          yaw: (-s * Math.PI) / 2,
          note: 'at the console',
        });
    }
  } else {
    const n = Math.min(p.consoles, 6);
    // two before the window, the others along the sides, turned so that faces are seen
    const spots: [Vec2, number][] = [
      [[-s * 1.75, hy - 1.15], 0],
      [[s * 1.75, hy - 1.15], 0],
      [[-(hx - 0.6), hy * 0.02], Math.PI / 2],
      [[hx - 0.6, hy * 0.02], -Math.PI / 2],
      [[-(hx - 0.6), -hy * 0.52], Math.PI / 2],
      [[hx - 0.6, -hy * 0.52], -Math.PI / 2],
    ];
    spots.slice(0, n).forEach(([q, yaw], i) => {
      place(
        'console',
        'console',
        q,
        { width: i < 2 ? 2.2 : 1.9, screens: i < 2 ? 0 : 2, seed: 1 + i },
        { yaw, label: 'Console' },
      );
      const f: Vec2 = [q[0] + Math.sin(yaw) * 1, q[1] - Math.cos(yaw) * 1];
      const seat = place('pilot_seat', 'pilot_seat', f, {}, { yaw: yaw + Math.PI, label: 'Seat' });
      pl.mark(i ? `seat_${i + 1}` : 'seat', f[0], f[1], {
        z: seat.at[2] + 0.5,
        radius: 0,
        yaw: yaw + Math.PI,
        note: 'on the seat at a console (0.5 m high)',
      });
    });
    // the seat of the captain on a step
    const C: Vec2 = [0, -hy * 0.06];
    const step = new Shape();
    addPanel(step, arc(0, 0, 1.05, 0, Math.PI * 2 * (23 / 24), 23), -0.12, 0, { mat: 0 });
    step.move(0, [1, 0, 0, 0, 0, 0, 1, 0, 0, -1, 0, 0, C[0], C[1], 0.12, 1]);
    pl.shape({ key: 'step', label: 'Step', layer: 'ground', shape: step, slots: ['floor_b'] });
    pl.put('captain_seat', 'pilot_seat', { height: 1.6 }, C[0], C[1] + 0.1, {
      label: 'Seat of the Captain',
      layer: 'structures',
      z: 0.12,
      yaw: s * 0.35,
    });
    pl.mark('captain', C[0], C[1] + 0.08, {
      z: 0.62,
      radius: 0,
      yaw: s * 0.35,
      note: 'on the seat of the captain (0.62 m high)',
    });
    pl.mark('window', 0, hy - 0.95, { radius: 0.5, yaw: Math.PI, note: 'at the window, looking out' });
    pl.mark('deck', -s * 1.1, -hy * 0.5, { radius: 0.9, note: 'on the deck, the window behind' });
  }
  pl.mark('door', s * 0.2, -hy + 1.05, { radius: 0.7, yaw: Math.PI, note: 'inside the door' });

  // ------------------------------------------------------------ views, light, the stars outside
  pl.camera('wide', [-s * hx * 0.3, -hy + 0.25, 1.75], [s * 0.25, hy, H * 0.44], {
    shot: 'WIDE',
    lens: 19,
    note: 'the whole room and its window',
  });
  const T: Vec2 = lab ? [0.3, hy * 0.18 + 1] : [-s * 1.1, -hy * 0.5];
  pl.camera(
    'medium',
    lab ? [-s * 0.9, -hy + 0.35, 1.5] : [s * 0.25, -hy + 0.2, 1.5],
    [T[0], T[1] + (lab ? 0 : 1.2), 1.3],
    { shot: 'MEDIUM', lens: lab ? 34 : 30, note: lab ? 'somebody behind the table' : 'somebody on the deck' },
  );
  pl.camera('low', [s * 1.7, -hy + 0.9, 0.45], [-s * 0.3, hy * 0.4, 1.7], {
    shot: 'LOW',
    lens: 21,
    note: 'from the deck up',
  });
  pl.camera('reverse', [s * hx * 0.22, hy - 0.35, 1.9], [-s * 0.6, -hy, 1.2], {
    shot: 'REVERSE',
    lens: 20,
    note: 'from the window to the door',
  });
  pl.camera('high', [-s * (hx - 0.95), -hy + 0.6, H * 0.84], [s * 0.7, hy * 0.45, 0.7], {
    shot: 'HIGH',
    lens: 19,
    note: 'from under the roof',
  });
  const area = (hx * hy) / 23;
  for (const [i, y] of [-0.5, 0.45].entries())
    pl.lamp({
      key: 'roof_light',
      label: 'Light of the Roof',
      type: 'AREA',
      at: [0, y * hy, H - 0.12],
      energy: (lab ? 230 : 120) * area,
      color: tone,
      size: 1.6,
      shadow: i === 0,
    });
  for (const q of [-1, 1])
    pl.lamp({
      key: 'wall_light',
      label: 'Light of the Walls',
      at: [q * (hx - 0.5), 0, 1.1],
      energy: (lab ? 26 : 34) * area,
      color: glow,
      size: 0.5,
      shadow: false,
    });
  if (!lab)
    pl.lamp({
      key: 'planet_light',
      label: 'Light of the Planet',
      type: 'AREA',
      at: [s * 1, hy + 1.2, H * 0.6],
      rotation: [-Math.PI / 2, 0, 0],
      energy: 210 * area,
      color: {
        EARTH: '#a9cdff',
        GAS: '#ffcf9a',
        RINGED: '#ffdfb0',
        ROCK: '#dfe3ea',
        ICE: '#c4ecff',
        NONE: '#8fa4d8',
      }[p.planet],
      size: 3,
    });
  const far = 300;
  if (p.stars > 0) nightSky(pl, { stars: p.stars, moon: null, aurora: 0, towards: 0, distance: far });
  skyPlanet(pl, p, lab ? [0.03, 0.06] : [s * 0.2, 0.07], far * 0.7, [0, 0, 1.6]);
  const world = daylight({
    azimuth: s * 120,
    elevation: 22,
    sun: '#fff3df',
    zenith: '#05060e',
    horizon: '#0a0e1c',
    ground: '#05060c',
    intensity: 3.4,
    ambient: lab ? 1.6 : 1.2,
    mist: 0,
  });
  return finish(pl, b, { ...p }, palette, [2 * hx, 2 * hy], world);
}
