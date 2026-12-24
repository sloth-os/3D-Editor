import type { Vec2, Vec3 } from '../../math/types';
import { clampNum, smoothstep } from '../../generate/builder';
import { choice, count, flag, metres, share } from '../props/define';
import { fishingBoatParts, lampPlace, towerParts } from '../props/sea';
import { linearHex, makePalette, type Palette } from '../palette';
import { Planner, facing, mistDensity } from '../planner';
import { Site, dist, smoothLine, type GroundPaint } from '../site';
import type { SetPlan } from '../types';
import { finish, r2, seasonColors, setKind, type SetBasics } from './define';
import { clouds, footShade, grassland, nearness } from './land';
import {
  hasStars,
  cloudColor,
  isDark,
  lightChoice,
  nightPalette,
  nightSky,
  placeLight,
  type SetLight,
} from './light';
import { sea } from './sea';

/*
 * COAST: places at the sea. LIGHTHOUSE_ISLAND is a rock with a tower, a pier, a cove and, behind the tower,
 * a sheltered hollow of tall grass; HARBOUR a quay with painted houses, a long pier and boats; BEACH dunes and
 * sand before the open sea.
 */

const params = {
  light: lightChoice(),
  waves: share(0.22, 'How rough the sea is: 0 a mirror, 1 a storm'),
  height: metres(1, 14, 6.5, 'Height of the rock, the quay’s hill or the dunes'),
  tower: metres(0, 30, 15, 'Height of the lighthouse; 0: none'),
  beam: flag(false, 'The light of the tower burns and throws its beam over the sea'),
  cottage: flag(true, 'The keeper’s cottage beside the tower (island)'),
  pier: metres(0, 40, 15, 'Length of the pier; 0: none'),
  boats: count(0, 6, 1, 'Boats at the pier, at the quay or on the sand'),
  grass: metres(0.3, 2, 1.05, 'Height of the tall grass'),
  rocks: share(0.6, 'Rocks along the shore'),
  houses: count(0, 9, 6, 'Houses at the harbour, or huts on the beach'),
  trees: choice(['NONE', 'PINES', 'PALMS'] as const, 'NONE', 'Trees at the shore'),
  clouds: share(0.4, 'How many clouds stand in the sky'),
  aurora: share(0, 'Northern lights over a night sea'),
};

export const COAST = setKind({
  id: 'COAST',
  name: 'Coast',
  description:
    'A place at the sea: a rocky island with a lighthouse, a pier and a hollow of tall grass; a harbour with ' +
    'painted houses and boats; or a beach with dunes, driftwood and surf',
  variants: {
    LIGHTHOUSE_ISLAND: {
      note: 'a lighthouse on its rock in the sea, a pier in a cove, behind the tower a sheltered hollow of tall grass',
    },
    HARBOUR: {
      note: 'a long wooden pier before a quay with painted houses, boats, nets and crates, the lighthouse on its headland',
      basics: { size: 64 },
      params: { pier: 24, boats: 4, tower: 11, height: 7, rocks: 0.4, waves: 0.12 },
    },
    BEACH: {
      note: 'dunes with grass, wide sand with driftwood, the open sea behind',
      basics: { size: 56 },
      params: { pier: 0, boats: 1, tower: 12, height: 3.4, grass: 0.8, rocks: 0.35, houses: 3, waves: 0.3 },
    },
  },
  basics: { size: 60, season: 'SUMMER', density: 1, age: 0.5, mist: 0.12 },
  size: [36, 130],
  params,
  plan: (b, p) =>
    b.variant === 'HARBOUR' ? harbour(b, p) : b.variant === 'BEACH' ? beach(b, p) : island(b, p),
});

interface Params {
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

function colors(b: SetBasics, p: Params): Palette {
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
const seaMist = (b: SetBasics): number => (mistDensity(b.mist) * 0.4 * 60) / b.size;

/** Sky over the sea: clouds by day, stars and a moon by night, seen from `towards`. */
function sky(pl: Planner, p: Params, towards: number, distance: number, moonAt: number): void {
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
  });
}

/** The tower with its door, its lamp and, when it burns, its beam. Returns where its parts are. */
function tower(
  pl: Planner,
  b: SetBasics,
  p: Params,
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
function pier(
  pl: Planner,
  b: SetBasics,
  p: Params,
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

function fishingBoat(
  pl: Planner,
  p: Params,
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
  const boat = pl.put('boat', 'fishing_boat', { length, lit: dark, seed: o.seed }, at[0], at[1], {
    label: 'Fishing Boat',
    yaw,
    z: o.level - q.water,
    tilt: [0.015, 0.03],
    ...(o.tokens ? { tokens: o.tokens } : {}),
  });
  if (o.marks !== false) pl.placesOf(boat);
}

/** Rocks in the water and at its edge; returns where the sea breaks. */
function shoreRocks(
  pl: Planner,
  p: Params,
  o: {
    level: number;
    half: Vec2;
    mid?: Vec2;
    /** 0..1: how likely a rock stands here. */
    where: (x: number, y: number) => number;
    size: number;
    max: number;
    winter: boolean;
  },
): [number, number, number][] {
  const site = pl.site!;
  const rng = pl.rng(0x726b);
  const points = site.strew({
    salt: 91,
    half: o.half,
    mid: o.mid,
    spacing: o.size * 0.95,
    density: (x, y) => p.rocks * o.where(x, y),
    accept: (x, y) => site.free(x, y, o.size * 0.55, 3, { way: 0.8, gap: 0.5 }),
    max: Math.round(o.max * p.rocks),
  });
  return points.map(([x, y], i) => {
    const size = r2(o.size * [1, 0.62, 1.45, 0.8, 0.5][i % 5]);
    const tall = i % 5 === 2;
    pl.put(
      'sea_rock',
      tall ? 'rock' : 'rock_group',
      tall
        ? {
            size: [size, r2(size * 0.8), r2(size * 1.05)],
            cuts: 0.7,
            moss: 0,
            snow: o.winter ? 0.5 : 0,
            detail: 0,
            seed: 1 + (i % 4),
          }
        : { size, cuts: 0.65, moss: 0, snow: o.winter ? 0.5 : 0, detail: 0, seed: 1 + (i % 5) },
      x,
      y,
      {
        label: 'Sea Rock',
        yaw: rng.range(0, 6),
        foot: size * 0.4,
        sink: size * 0.16,
        solid: size * 0.55,
        height: size * 0.7,
        tokens: { rock: i % 3 ? 'rock' : 'stone_b' },
      },
    );
    return [x, y, size * 0.44];
  });
}

/**
 * Rocks along the line where land meets the sea, all about `mid`: tall ones lean against the slope,
 * broken ones lie before them. Returns where the sea breaks.
 */
function rockyShore(
  pl: Planner,
  p: Params,
  o: {
    mid: Vec2;
    /** Height of the cliff they stand against (m). */
    high: number;
    /** Radius to look within. */
    reach: number;
    count: number;
    size: number;
    skip: (x: number, y: number) => boolean;
    winter: boolean;
  },
): [number, number, number][] {
  const site = pl.site!;
  const rng = pl.rng(0x7273);
  const breaks: [number, number, number][] = [];
  const n = Math.round(o.count * p.rocks);
  for (let i = 0; i < n; i++) {
    const a = ((i + rng.spread(0.35)) / n) * Math.PI * 2;
    const level = [0.1, 0.5 * o.high, 0.3, 0.28 * o.high, -0.9][i % 5];
    let r = o.reach;
    while (r > 2 && site.height(o.mid[0] + Math.cos(a) * r, o.mid[1] + Math.sin(a) * r) < level) r -= 0.35;
    const [x, y] = [o.mid[0] + Math.cos(a) * r, o.mid[1] + Math.sin(a) * r];
    if (r <= 2 || o.skip(x, y)) continue;
    const size = o.size * rng.range(0.7, 1.25);
    const tower = i % 5 === 0 || i % 5 === 2;
    const wall = i % 5 === 1 || i % 5 === 3;
    const w = r2(tower ? size * 1.15 : wall ? size * 1.5 : size);
    const h = r2(tower ? Math.min(o.high * 0.95, size * 1.7) : wall ? size * 0.9 : size * 0.6);
    if (!site.free(x, y, w * 0.42, 9, { way: 0.7, gap: -w * 0.35 })) continue;
    pl.put(
      'sea_rock',
      'rock',
      {
        size: [w, r2(w * rng.range(0.62, 0.85)), h],
        cuts: 0.85,
        moss: 0,
        snow: o.winter ? 0.5 : 0,
        detail: 0,
        seed: 1 + (i % 7),
      },
      x,
      y,
      {
        label: 'Sea Rock',
        layer: 'structures',
        // its long side along the shore
        yaw: a + Math.PI / 2 + rng.spread(0.3),
        foot: w * 0.3,
        sink: h * 0.12,
        solid: w * 0.4,
        height: h,
      },
    );
    if (level < 0.5) breaks.push([x, y, w * 0.42]);
  }
  return breaks;
}

/** Tall grass over a place: thick where people and cameras are, in few broad sheaves farther off. */
function tallGrass(
  pl: Planner,
  o: {
    height: number;
    density: number;
    half: Vec2;
    mid?: Vec2;
    where: (x: number, y: number) => number;
    lean?: number;
  },
): void {
  const site = pl.site!;
  const near = nearness(pl, 8);
  const lean = o.lean ?? 0.16;
  const kinds = (detail: 0 | 1 | 2) =>
    (detail === 0 ? [0, 1, 2] : [0, 1]).map((v) => ({
      model: 'tall_grass',
      params: {
        height: r2(o.height * [1, 0.78, 1.16][v]),
        radius: [0.32, 0.42, 0.8][detail],
        blades: [40, 34, 60][detail],
        heads: [4, 5, 9][detail] + v,
        lean,
        detail,
        seed: 1 + v + detail * 10,
      },
    }));
  const free = (x: number, y: number, r: number): boolean => site.free(x, y, r, o.height, { way: 0.1 });
  const close = site.strew({
    salt: 201,
    half: o.half,
    mid: o.mid,
    spacing: 0.36,
    density: (x, y) => o.density * o.where(x, y) * smoothstep(0.32, 0.7, near(x, y)),
    accept: (x, y) => free(x, y, 0.12),
    max: 1500,
  });
  pl.scatterMix('tall_grass', kinds(0), close, {
    label: 'Tall Grass',
    size: 1.12,
    size_random: 0.42,
    sink: 0.03,
  });
  const middle = site.strew({
    salt: 203,
    half: o.half,
    mid: o.mid,
    spacing: 0.52,
    density: (x, y) =>
      o.density * o.where(x, y) * (1 - smoothstep(0.32, 0.7, near(x, y))) * (0.3 + 0.7 * near(x, y)),
    accept: (x, y) => free(x, y, 0.2),
    max: 1700,
  });
  pl.scatterMix('tall_grass_b', kinds(1), middle, {
    label: 'Tall Grass Behind',
    size: 1.12,
    size_random: 0.4,
    sink: 0.03,
  });
  const far = site.strew({
    salt: 205,
    half: o.half,
    mid: o.mid,
    spacing: 1.15,
    density: (x, y) => o.density * o.where(x, y) * (1 - near(x, y)),
    accept: (x, y) => free(x, y, 0.4),
    max: 900,
  });
  pl.scatterMix('far_tall_grass', kinds(2), far, {
    label: 'Far Tall Grass',
    size: 1.12,
    size_random: 0.4,
    sink: 0.04,
  });
}

const eyeOn =
  (site: Site) =>
  (q: Readonly<Vec2>, h: number, level = -Infinity): Vec3 => [
    q[0],
    q[1],
    Math.max(level, site.height(q[0], q[1])) + h,
  ];

// ---------------------------------------------------------------- the island

function island(b: SetBasics, p: Params): SetPlan {
  const winter = b.season === 'WINTER';
  const palette = makePalette(colors(b, p), b.palette);
  const k = b.size / 60;
  const pre = new Planner(b.seed);
  const s = pre.rng(0x636f).chance(0.5) ? 1 : -1;
  const at = (x: number, y: number): Vec2 => [s * x * k, y * k];
  const top = p.height;
  const T = at(-5, 5);
  const H = at(10.5, 8.5);
  const C = at(-14.5, 9.5);
  const Q = at(-8, -11.5);
  const floor = Math.max(1.4, top * 0.52);

  const edge = (site: Site, x: number, y: number): number =>
    Math.hypot(x / (23 * k), (y - 2 * k) / (19 * k)) +
    0.24 * site.noise.fractal(x / (15 * k), y / (15 * k), 2, { octaves: 3 });
  const land = (site: Site, x: number, y: number): number => {
    const n = site.noise;
    const e = edge(site, x, y);
    const body = 1 - smoothstep(0.66, 1.02, e);
    // ribs and ledges on the slope
    const steep = smoothstep(0.6, 0.78, e) * smoothstep(1.12, 0.95, e);
    const crag = (1 - Math.abs(n.fractal(x / 5.5, y / 5.5, 7, { octaves: 3 })) * 2.2) * 1.5;
    const ledge = Math.abs(n.fractal(x / 3.1, y / 3.1, 11, { octaves: 2 })) * 2.4 - 0.7;
    // beds of rock: the slope goes down in steps
    const bed = 1.5 + 0.2 * n.fractal(x / 9, y / 9, 13);
    const rise = (top + 4) * body;
    const step = (Math.floor(rise / bed) + smoothstep(0.25, 0.85, (rise / bed) % 1)) * bed;
    let z = -4 + rise + (step - rise) * 0.8 * steep + steep * (0.3 * top) * (0.6 * crag + 0.35 * ledge);
    z += 0.55 * n.fractal(x / 8, y / 8, 0.4, { octaves: 2 }) * body;
    // the rim of rock that shelters the hollow, open towards the tower
    const d = dist([x, y], H);
    const away = ((x - H[0]) * (H[0] - T[0]) + (y - H[1]) * (H[1] - T[1])) / (dist(H, T) * Math.max(0.1, d));
    z +=
      (0.42 * top + 0.6) *
      Math.exp(-(((d - 9.4 * k) / (2.3 * k)) ** 2)) *
      smoothstep(-0.35, 0.5, away + 0.25 * n.fractal(x / 6, y / 6, 4)) *
      smoothstep(1.12, 0.85, e);
    return z;
  };
  const half = b.size / 2;
  const site: Site = new Site({
    seed: b.seed,
    half: [half, half],
    reach: b.size * 1.25,
    cell: b.size / 112,
    land: (x, y) => land(site, x, y),
  });
  const pl = new Planner(b.seed, site);
  const eye = eyeOn(site);

  // ------------------------------------------------------------ the bones
  const doorYaw = facing(T, at(3.5, -6));
  const zt = top + 0.15;
  site.addPad({ at: T, half: [3.9 + p.tower * 0.06, 0], yaw: 0, round: true, shoulder: 4 * k, z: zt });
  if (p.cottage)
    site.addPad({ at: C, half: [4.2, 3.6], yaw: 0.35 * s, round: false, shoulder: 3.4 * k, z: top * 0.9 });
  site.addPad({
    at: H,
    half: [5.6 * k, 0],
    yaw: 0,
    round: true,
    shoulder: 4.2 * k,
    z: floor,
    wavy: 1.1,
  });
  // the cove: sand that falls into the sea
  const out = facing(Q, at(-11, -30));
  const seaward: Vec2 = [Math.sin(out), -Math.cos(out)];
  site.addPad({ at: Q, half: [4.4 * k, 0], yaw: 0, round: true, shoulder: 5 * k, z: 0.75, wavy: 0.9 });
  site.addPad({
    at: [Q[0] + seaward[0] * 7 * k, Q[1] + seaward[1] * 7 * k],
    half: [4.6 * k, 0],
    yaw: 0,
    round: true,
    shoulder: 4.6 * k,
    z: -1.1,
    wavy: 0.6,
  });
  const R = p.tower > 0 ? clampNum(1.7 + p.tower * 0.08, 1.8, 4.2) + 2.9 : 0;
  const step: Vec2 = [T[0] + Math.sin(doorYaw) * R, T[1] - Math.cos(doorYaw) * R];
  const line = smoothLine(
    [
      [Q[0] - seaward[0] * 0.6, Q[1] - seaward[1] * 0.6],
      at(-6.6, -8.6),
      at(-2.4, -6.4),
      at(1.4, -3.4),
      [step[0] + Math.sin(doorYaw) * 0.5, step[1] - Math.cos(doorYaw) * 0.5],
      at(3.2, 3.4),
      at(5.8, 6.4),
      [H[0] - s * 1.6 * k, H[1] - 0.8 * k],
    ],
    0.6,
  );
  site.addWay(
    { key: 'path', kind: 'path', points: line, width: 1.15 },
    { depth: 0.05, shoulder: 0.8, ease: 2.4 },
  );

  // ------------------------------------------------------------ what is built
  const t = p.tower
    ? tower(pl, b, p, { at: T, yaw: doorYaw, z: site.height(T[0], T[1]), near: true, beamYaw: -s * 0.9 })
    : null;
  if (p.cottage) {
    const yaw = facing(C, at(-7, -8));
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
        lit: isDark(p.light),
        age: b.age,
        snow: winter ? 0.8 : 0,
        seed: 1 + (b.seed % 5),
      },
      C[0],
      C[1],
      {
        label: 'Cottage',
        layer: 'structures',
        yaw,
        solid: { half: [3.2, 2.9] },
        height: 5,
        foot: 2,
        sink: 0.05,
      },
    );
  }
  const deck = 1.15;
  const pr = p.pier
    ? pier(pl, b, p, { at: Q, yaw: out, z: deck, length: p.pier, rail: s > 0 ? 'RIGHT' : 'LEFT', level: 0 })
    : null;
  if (pr) {
    pl.mark('pier', ...pr.at(p.pier * 0.42, 0), {
      yaw: out + Math.PI * 0.5 * s,
      radius: 0.9,
      z: deck,
      note: 'on the middle of the pier',
    });
    pl.mark('pier_end', ...pr.at(p.pier - 1.6, 0), {
      yaw: out + Math.PI,
      radius: 1.1,
      z: deck,
      note: 'at the end of the pier, looking back to the tower',
    });
    pl.mark('landing', ...pr.at(1.4, 0), {
      yaw: out,
      radius: 0.9,
      z: deck,
      note: 'where the pier meets the shore',
    });
    const free = -s;
    for (let i = 0; i < Math.min(3, p.boats); i++)
      if (i === 0)
        fishingBoat(pl, p, pr.at(Math.max(6.5, p.pier - 4.4), free * -s * s * 2.75), out + 0.05, {
          level: 0,
          seed: 2,
        });
      else
        pl.put(
          'rowing_boat',
          'boat',
          { length: 3.4, seed: 2 + i },
          ...pr.at(p.pier * (0.62 - 0.26 * i), s * 2.6),
          {
            label: 'Rowing Boat',
            yaw: out + 0.1 * i,
            z: -0.2,
          },
        );
    // what lies about on the landing
    const things: [string, string, Record<string, unknown>, number, number, number][] = [
      ['pier_crate', 'crate', { size: [0.7, 0.5, 0.42], seed: 2 }, p.pier - 0.7, 0.9, 0.3],
      ['pier_barrel', 'barrel', { seed: 3 }, p.pier - 1.9, 1.05, 0],
      ['pier_pots', 'lobster_pots', { count: 5, seed: 2 }, p.pier - 0.9, -1.05, Math.PI / 2],
    ];
    for (const [key, model, spec, along, across, yaw] of things)
      pl.put(key, model, spec, ...pr.at(along, across * s), {
        label: { crate: 'Crate', barrel: 'Barrel', lobster_pots: 'Lobster Pots' }[model],
        yaw: out + yaw,
        z: deck,
      });
  }

  // ------------------------------------------------------------ places and views
  if (t) {
    pl.mark('door', ...t.door, { yaw: doorYaw, radius: 0.9, note: 'before the door of the tower' });
  }
  const middle: Vec2 = [H[0], H[1]];
  pl.mark('hollow', ...middle, {
    yaw: facing(H, T) * 0.4,
    radius: 1.1,
    note: 'in the middle of the hollow, tall grass around',
  });
  pl.mark('grass', H[0] - s * 2.9 * k, H[1] - 2 * k, {
    yaw: facing([H[0] - s * 2.9 * k, H[1] - 2 * k], H),
    radius: 0.7,
    note: 'at the edge of the tall grass, looking into the hollow',
  });
  const cliff = at(3, -8.6);
  pl.mark('cliff', ...cliff, { radius: 1, note: 'on the rock over the sea' });
  pl.mark('beach', Q[0] + s * Math.max(2.6 * k, 2.5), Q[1] - 0.6 * k, {
    radius: 0.9,
    note: 'on the sand of the cove, beside the pier',
  });

  const high = zt + (p.tower ? p.tower + 4.6 : 4);
  const wideAt: Vec2 = [-s * 16 * k, -Math.max(46 * k, high * 1.9)];
  const wideLook: Vec3 = [s * 0.5 * k, 0, high * 0.4];
  pl.camera('wide', [wideAt[0], wideAt[1], 3.4 + 1.2 * p.waves], wideLook, {
    shot: 'WIDE',
    lens: 30,
    note: 'the whole island from the sea',
    free: 0.5,
    reach: 0.5,
  });
  if (t) {
    pl.camera('tower_top', [T[0] - s * 12, T[1] - 19, t.gallery + 0.2], [T[0], T[1], t.gallery + 1.4], {
      shot: 'DETAIL',
      lens: 58,
      note: 'the gallery and the lamp housing, from the air',
      free: 0.6,
    });
    const side: Vec2 = [Math.sin(doorYaw), -Math.cos(doorYaw)];
    const across: Vec2 = [Math.cos(doorYaw), Math.sin(doorYaw)];
    const m: Vec2 = [
      t.door[0] + side[0] * 4.6 + across[0] * 1.9 * s,
      t.door[1] + side[1] * 4.6 + across[1] * 1.9 * s,
    ];
    pl.camera('medium', eye(m, 1.5), eye(t.door, 1.25), {
      shot: 'MEDIUM',
      lens: 35,
      note: 'somebody before the door of the tower',
      free: 0.8,
    });
    const l: Vec2 = [T[0] + side[0] * 11 - across[0] * 2.5 * s, T[1] + side[1] * 11 - across[1] * 2.5 * s];
    pl.camera('low', eye(l, 0.6), [T[0], T[1], zt + p.tower * 0.62], {
      shot: 'LOW',
      lens: 20,
      note: 'from the path up the tower',
      free: 0.45,
      reach: 0.8,
    });
    const g: Vec2 = [T[0] + side[0] * 1, T[1] + side[1] * 1];
    const gr = towerParts({ height: p.tower, radius: 2.9 });
    const lookAt = pr ? pr.at(p.pier * 0.7, 0) : Q;
    const dl = dist(T, lookAt);
    const e: Vec2 = [
      g[0] - side[0] + ((lookAt[0] - T[0]) / dl) * (gr.galleryRadius - 0.45),
      g[1] - side[1] + ((lookAt[1] - T[1]) / dl) * (gr.galleryRadius - 0.45),
    ];
    const far = 2;
    pl.camera(
      'reverse',
      [e[0], e[1], t.gallery + 1.75],
      [T[0] + (lookAt[0] - T[0]) * far, T[1] + (lookAt[1] - T[1]) * far, 0],
      {
        shot: 'REVERSE',
        lens: 24,
        note: 'from the gallery over the pier and out to sea',
        free: 0.3,
        reach: 0.3,
      },
    );
  } else {
    pl.camera('medium', eye(at(-1, -9), 1.5), eye(at(1, -2), 1.2), {
      shot: 'MEDIUM',
      lens: 40,
      note: 'somebody on the path',
      free: 0.7,
    });
    pl.camera('low', eye(at(-3, -9), 0.5), [T[0], T[1], top + 3], {
      shot: 'LOW',
      lens: 22,
      note: 'from the cove up the rock',
    });
    pl.camera('reverse', eye(T, 1.8), [Q[0], Q[1], 1], {
      shot: 'REVERSE',
      lens: 28,
      note: 'from the top down to the cove',
    });
  }
  // in the hollow: the tower stands over the grass
  const off: Vec2 = [(H[0] - T[0]) / dist(H, T), (H[1] - T[1]) / dist(H, T)];
  const hw: Vec2 = [
    H[0] + off[0] * 6.4 * k + off[1] * 1.6 * s * k,
    H[1] + off[1] * 6.4 * k - off[0] * 1.6 * s * k,
  ];
  pl.camera('over_hollow', eye(hw, 1.55), [H[0] - off[0] * 3 * k, H[1] - off[1] * 3 * k, floor + 2.6], {
    shot: 'WIDE',
    lens: 26,
    note: 'over the grass of the hollow to the tower',
    free: 0.35,
    reach: 0.7,
  });
  const hc: Vec2 = [H[0] - off[0] * 3.4 - off[1] * 2.2 * s, H[1] - off[1] * 3.4 + off[0] * 2.2 * s];
  pl.camera('hollow_close', eye(hc, 1.25), eye(H, 1.15), {
    shot: 'MEDIUM',
    lens: 50,
    note: 'somebody in the grass from the waist up, the rocks behind',
    free: 0.5,
  });
  if (pr) {
    const c = pr.at(p.pier + 5, s * 5.4);
    pl.camera('along_pier', [c[0], c[1], 1.75 + p.waves], [...pr.at(p.pier * 0.42, 0), deck + 2.6], {
      shot: 'WIDE',
      lens: 30,
      note: 'from the water along the pier, the tower above it',
      free: 0.35,
      reach: 0.8,
    });
    const d = pr.at(p.pier * 0.42 + 3.6, 0.45 * s);
    pl.camera('pier_close', [d[0], d[1], deck + 1.45], [...pr.at(p.pier * 0.42, 0), deck + 1.3], {
      shot: 'MEDIUM',
      lens: 40,
      note: 'somebody on the pier, the island behind',
      free: 0.8,
    });
  }
  pl.camera('high', [s * 27 * k, -33 * k, high * 0.9 + 6], [s * 1 * k, 1 * k, top * 0.6], {
    shot: 'HIGH',
    lens: 30,
    note: 'over the island as a gull sees it: tower, hollow, pier',
    free: 0.2,
    reach: 0.3,
  });

  // ------------------------------------------------------------ rock, grass, water
  const nearCove = (x: number, y: number): boolean =>
    dist([x, y], Q) < 5.6 * k ||
    ((x - Q[0]) * seaward[0] + (y - Q[1]) * seaward[1] > -3 &&
      Math.abs((x - Q[0]) * seaward[1] - (y - Q[1]) * seaward[0]) < 5);
  const breaks = rockyShore(pl, p, {
    mid: [0, 2 * k],
    high: top,
    reach: half * 1.1,
    count: 74,
    size: 3 * Math.sqrt(k),
    skip: nearCove,
    winter,
  });
  const stacks = shoreRocks(pl, p, {
    level: 0,
    half: [half * 1.1, half * 1.1],
    where: (x, y) => {
      const z = site.height(x, y);
      const clear = Math.min(1, Math.max(0, (dist([x, y], Q) - 6 * k) / 3));
      const alongPier = pr
        ? smoothstep(4, 7, Math.abs((x - Q[0]) * Math.cos(out) + (y - Q[1]) * Math.sin(out)))
        : 1;
      const front = (x - Q[0]) * seaward[0] + (y - Q[1]) * seaward[1] > -2 ? alongPier : 1;
      return smoothstep(-3.2, -1.2, z) * smoothstep(1.4, 0, z) * clear * front * 0.8;
    },
    size: 2.4 * Math.sqrt(k),
    max: 26,
    winter,
  });
  breaks.push(...stacks);
  const steep = (x: number, y: number): number => site.slope(x, y, 0.7);
  const rocky = (x: number, y: number): number =>
    clampNum(
      smoothstep(0.42, 0.8, steep(x, y) + 0.35 * (site.patch(x, y, 3, 12) - 0.5)) +
        smoothstep(1.9, 0.9, site.height(x, y) + 0.8 * (site.patch(x, y, 4, 15) - 0.5)),
      0,
      1,
    );
  const inland = site.strew({
    salt: 93,
    half: [half * 0.8, half * 0.8],
    spacing: 2.4,
    density: (x, y) =>
      p.rocks * smoothstep(0.35, 0.9, steep(x, y)) * smoothstep(1, 2.4, site.height(x, y)) * 0.75,
    accept: (x, y) => site.free(x, y, 0.9, 1.6, { way: 0.5, gap: 0.3 }),
    max: Math.round(44 * p.rocks),
  });
  inland.forEach(([x, y], i) => {
    const size = r2([1.2, 2, 0.8, 1.6][i % 4]);
    pl.put(
      'boulder',
      'rock_group',
      { size, cuts: 0.6, moss: winter ? 0 : 0.25, snow: winter ? 0.7 : 0, seed: 1 + (i % 5), detail: 0 },
      x,
      y,
      {
        label: 'Boulder',
        yaw: i * 1.7,
        foot: size * 0.42,
        sink: size * 0.1,
        solid: size * 0.5,
        height: size * 0.6,
      },
    );
  });
  const inHollow = (x: number, y: number): number => {
    const d = dist([x, y], H) + 1.4 * site.waves(x, y);
    return smoothstep(7.4 * k, 5.2 * k, d) * (1 - 0.75 * rocky(x, y));
  };
  if (!winter || p.grass > 0)
    tallGrass(pl, {
      height: p.grass,
      density: b.density,
      half: [half * 0.92, half * 0.92],
      where: (x, y) =>
        clampNum(
          inHollow(x, y) +
            0.55 *
              smoothstep(0.55, 0.75, site.patch(x, y, 5, 21)) *
              (1 - rocky(x, y)) *
              smoothstep(1.8, 3, site.height(x, y)),
          0,
          1,
        ),
    });
  if (!winter)
    grassland(pl, {
      height: 0.2,
      density: b.density * 0.85,
      flowers: 0.3,
      seeds: 0.4,
      lush: (x, y) =>
        (1 - rocky(x, y)) * smoothstep(1.4, 2.6, site.height(x, y)) * (1 - 0.8 * inHollow(x, y)),
      forms: [
        { form: 'DAISY', label: 'Sea Daisies' },
        { form: 'BELL', token: 'petal_b', label: 'Thrift' },
      ],
    });
  coastTrees(pl, p, b, (x, y) => (site.height(x, y) > 2 ? 0.5 * (1 - rocky(x, y)) : 0), 10);
  debris(pl, b, (x, y) => (dist([x, y], Q) < 7 * k ? smoothstep(0.1, 0.5, site.height(x, y)) : 0), Q, [
    8 * k,
    8 * k,
  ]);
  sea(pl, {
    level: 0,
    half: [half * 1.15, half * 1.35],
    cell: 0.62 * Math.sqrt(k),
    reach: 1500,
    waves: p.waves,
    heading: s * 0.5,
    breaks,
    palette,
  });
  sky(pl, p, s * 0.28, 950, s * 0.24);

  // ------------------------------------------------------------ colours
  const base = pl.addGround(
    palette,
    coastPaints(site, { winter, rocky, sand: (x, y) => smoothstep(7.2 * k, 5.4 * k, dist([x, y], Q)) }),
    footShade(site),
    (x, y) => site.height(x, y) < -3.4,
    (x, y) => rocky(x, y) > 0.35 && dist([x, y], Q) > 5.2 * k,
  );
  palette.ground = linearHex(base);
  return finish(
    pl,
    b,
    { ...p },
    palette,
    [2 * half, 2 * half],
    placeLight(p.light, {
      side: isDark(p.light) ? 180 + s * 50 : p.light === 'DAWN' ? 180 - s * 62 : -s * 58,
      mist: seaMist(b),
    }),
  );
}

/** Colours of land at the sea: turf, rock where it is steep, sand, all dark and wet at the water. */
function coastPaints(
  site: Site,
  o: { winter: boolean; rocky: (x: number, y: number) => number; sand: (x: number, y: number) => number },
): GroundPaint[] {
  const wet = (x: number, y: number, z: number): number =>
    smoothstep(0.75, 0.1, z + 0.4 * (site.patch(x, y, 2, 17) - 0.5));
  return [
    { token: 'ground', mask: () => 1 },
    { token: 'ground_b', mask: (x, y) => 0.85 * smoothstep(0.42, 0.68, site.patch(x, y, 6, 2)) },
    {
      token: 'grass',
      mask: (x, y) => (o.winter ? 0.1 : 0.45) * smoothstep(0.45, 0.75, site.patch(x, y, 2.6, 3)),
    },
    { token: 'rock', mask: (x, y) => o.rocky(x, y) },
    // beds of darker stone
    {
      token: 'stone_b',
      mask: (x, y, z) =>
        0.5 *
        o.rocky(x, y) *
        smoothstep(0.35, 0.8, 0.5 + 0.5 * Math.sin(z * 3.1 + 3 * site.patch(x, y, 7, 23))),
    },
    { token: 'sand', mask: (x, y) => o.sand(x, y) },
    { token: 'path', mask: (x, y) => 0.9 * smoothstep(0.35, -0.3, site.toWay(x, y, ['path', 'road'])) },
    { token: 'stone_b', mask: (x, y, z) => wet(x, y, z) * (1 - 0.75 * o.sand(x, y)) },
    { token: 'bank', mask: (x, y, z) => 0.62 * wet(x, y, z) * o.sand(x, y) },
  ];
}

/** Driftwood, stones and shells on sand. */
function debris(
  pl: Planner,
  b: SetBasics,
  where: (x: number, y: number) => number,
  mid: Vec2,
  half: Vec2,
): void {
  const site = pl.site!;
  const wood = site.strew({
    salt: 211,
    mid,
    half,
    spacing: 4.5,
    density: (x, y) => 0.6 * where(x, y),
    accept: (x, y) => site.slope(x, y) < 0.35 && site.free(x, y, 1.3, 0.8, { way: 0.3, gap: 0.4 }),
    max: Math.round(5 * b.density),
  });
  wood.forEach(([x, y], i) =>
    pl.put('driftwood', 'driftwood', { length: [3.2, 1.6, 2.4][i % 3], seed: 1 + i }, x, y, {
      label: 'Driftwood',
      yaw: 0.4 + i * 2.1,
      foot: 0.7,
      sink: 0.02,
      solid: 1.2,
      height: 0.6,
    }),
  );
  const stones = site.strew({
    salt: 213,
    mid,
    half,
    spacing: 0.75,
    density: (x, y) => 0.5 * where(x, y) * smoothstep(0.4, 0.65, site.patch(x, y, 3, 16)),
    accept: (x, y) => site.free(x, y, 0.2, 0.2, { way: 0.1 }),
    max: 260,
  });
  pl.scatterMix(
    'shingle',
    [0, 1].map((v) => ({
      model: 'pebbles',
      params: { radius: 0.4, count: 9, size: [0.09, 0.05][v], seed: 3 + v },
      tokens: { rock: 'stone_c' },
    })),
    stones,
    { label: 'Shingle', size: 1.2, size_random: 0.5, sink: 0.01 },
  );
}

/** Wind-bent pines or palms at the shore. */
function coastTrees(
  pl: Planner,
  p: Params,
  b: SetBasics,
  where: (x: number, y: number) => number,
  max: number,
): void {
  if (p.trees === 'NONE') return;
  const site = pl.site!;
  const rng = pl.rng(0x7472);
  const palms = p.trees === 'PALMS';
  site
    .strew({
      salt: 221,
      half: [site.half[0] * 0.95, site.half[1] * 0.95],
      spacing: 4.2,
      density: where,
      accept: (x, y) => site.slope(x, y) < 0.6 && site.free(x, y, 0.8, 7, { way: 1, gap: 0.8, crown: 2 }),
      max: Math.round(max * b.density),
    })
    .forEach(([x, y], i) => {
      const h = [7, 5.4, 8.4][i % 3];
      pl.put(
        palms ? 'palm' : 'pine',
        palms ? 'palm' : 'conifer',
        palms
          ? { height: h, seed: 1 + (i % 3) }
          : { height: h, radius: r2(h * 0.26), crown: 0.45, age: 0.6, detail: 1, seed: 1 + (i % 3) },
        x,
        y,
        {
          label: palms ? 'Palm' : 'Pine',
          yaw: rng.range(0, 6),
          tilt: [rng.spread(0.05), rng.range(0.03, 0.12)],
          foot: 0.3,
          sink: 0.12,
          solid: 0.6,
          height: h,
        },
      );
    });
}

// ---------------------------------------------------------------- the harbour

const HOUSE_COLORS: Record<string, string>[] = [
  { plaster: 'band', trim: 'trim' },
  { plaster: 'plaster_c', trim: 'trim' },
  { plaster: 'fabric_b', trim: 'trim' },
  { plaster: 'cloth_c', trim: 'trim' },
  { plaster: 'trim', trim: 'shutter' },
  { plaster: 'plaster_d', trim: 'trim' },
  { plaster: 'shutter', trim: 'trim' },
];

function harbour(b: SetBasics, p: Params): SetPlan {
  const winter = b.season === 'WINTER';
  const palette = makePalette(colors(b, p), b.palette);
  const k = b.size / 64;
  const pre = new Planner(b.seed);
  const s = pre.rng(0x6862).chance(0.5) ? 1 : -1;
  const at = (x: number, y: number): Vec2 => [s * x * k, y * k];
  const half: Vec2 = [b.size / 2, b.size / 2];
  const quayY = 4 * k;
  const deck = 1.35;
  const kl = Math.max(k, 0.85);
  const L: Vec2 = [s * 46 * kl, 6 * k];
  const land = (site: Site, x: number, y: number): number => {
    const n = site.noise;
    const back = y - quayY - 0.35;
    if (back < 0 && dist([x, y], L) > 22 * kl) return -3.6;
    // the town climbs, the hill behind it
    const hill =
      p.height * smoothstep(8 * k, 30 * k, back) +
      p.height *
        1.4 *
        smoothstep(26 * k, 80 * k, back) *
        (0.6 + 0.6 * n.fractal(x / 30, y / 30, 3, { octaves: 3 }));
    const town = back < 0 ? -3.6 : deck + hill + 0.12 * n.fractal(x / 6, y / 6, 1) * smoothstep(7, 14, back);
    // the headland of the tower
    const e =
      Math.hypot((x - L[0]) / (15 * kl), (y - L[1]) / (13 * kl)) +
      0.2 * n.fractal(x / 9, y / 9, 5, { octaves: 3 });
    const head = -3.6 + (p.height * 0.85 + 3.6) * (1 - smoothstep(0.55, 1.02, e));
    return Math.max(town, head);
  };
  const site: Site = new Site({
    seed: b.seed,
    half,
    reach: b.size * 2.4,
    cell: Math.min(b.size / 100, 0.72),
    land: (x, y) => land(site, x, y),
  });
  const pl = new Planner(b.seed, site);
  const rng = pl.rng(0x6863);
  const dark = isDark(p.light);

  // the quay
  const wide = b.size * 1.9;
  const parts = Math.max(2, Math.round(wide / 16));
  for (let i = 0; i < parts; i++)
    pl.put(
      'quay',
      'quay',
      { length: r2(wide / parts), depth: 3.4, seed: 1 + (i % 2) },
      -wide / 2 + (wide * (i + 0.5)) / parts - s * 12 * k,
      quayY + 0.34,
      { label: 'Quay', layer: 'structures', z: deck + 0.02 },
    );
  // the quay is as deep in a small harbour as in a large one
  const quayside = (x: number, out: number): Vec2 => [s * x * k, quayY + out];
  const street: Vec2[] = smoothLine(
    [
      quayside(-70, 3.6),
      quayside(-20, 3.4),
      quayside(0, 3.2),
      quayside(18, 3.5),
      quayside(27, 3.8),
      quayside(42, 4.0),
    ],
    1,
  );
  site.addWay(
    { key: 'quayside', kind: 'road', points: street, width: 4.6 * Math.min(1.1, k) },
    { depth: 0, shoulder: 1, ease: 5 },
  );

  if (p.tower) site.addPad({ at: L, half: [7, 0], yaw: 0, round: true, shoulder: 3, z: p.height * 0.85 });
  const P0 = at(-3, 4);
  const root: Vec2 = [P0[0], quayY + 0.1];
  const pr = p.pier
    ? pier(pl, b, p, {
        at: root,
        yaw: s * 0.04,
        z: deck,
        length: p.pier,
        rail: s > 0 ? 'LEFT' : 'RIGHT',
        level: 0,
      })
    : null;
  const yawP = s * 0.04;
  if (p.tower)
    tower(pl, b, p, {
      at: L,
      yaw: facing(L, at(20, 2)),
      z: site.height(L[0], L[1]) - 0.1,
      near: false,
      beamYaw: s * 1.9,
    });

  // houses along the quayside, others up the hill
  let x = -29 * k;
  for (let i = 0; i < p.houses; i++) {
    const w = r2(rng.range(5.2, 7));
    x += w / 2 + 0.25;
    if (x > 27 * k) break;
    const shed = i % 4 === 1;
    const y = 10 * Math.min(1.1, k) + 3.4 + rng.range(0, 0.5);
    const q: Vec2 = [s * x, quayY + y];
    pl.put(
      'house',
      'house',
      {
        width: w,
        depth: r2(rng.range(6, 7)),
        floors: shed ? 1 : 2,
        wall: 'BOARDS',
        roof: i % 3 === 2 ? 'SLATE' : 'TILE',
        gable: i % 3 !== 1,
        shop: i === 2 ? 'INN' : 'NONE',
        shutters: false,
        flowers: i % 2 === 0,
        lit: dark,
        age: b.age,
        snow: winter ? 0.85 : 0,
        seed: 1 + ((b.seed + i) % 6),
      },
      q[0],
      q[1],
      {
        label: i === 2 ? 'Harbour Inn' : shed ? 'Boat Shed' : 'Fisherman’s House',
        layer: 'structures',
        yaw: rng.spread(0.03),
        foot: 2.6,
        sink: 0.02,
        solid: { half: [w / 2, 3.6] },
        height: 7,
        tokens: HOUSE_COLORS[(i + b.seed) % HOUSE_COLORS.length],
      },
    );
    if (i === Math.min(2, p.houses - 1))
      pl.mark('door', q[0], q[1] - 4.6, { radius: 0.8, note: 'before the door of the inn' });
    x += w / 2;
  }
  for (let i = 0; i < Math.round(p.houses * 1.2); i++) {
    const q = at(-30 + i * 8.4 + rng.spread(1.5), 27 + (i % 2) * 7 + rng.spread(1));
    pl.put(
      'hill_house',
      'house',
      {
        width: 6,
        depth: 5.6,
        floors: 1 + (i % 2),
        wall: 'BOARDS',
        gable: i % 2 === 0,
        lit: dark,
        snow: winter ? 0.85 : 0,
        detail: 1,
        seed: 1 + (i % 3),
      },
      q[0],
      q[1],
      {
        label: 'House on the Hill',
        layer: 'backdrop',
        yaw: rng.spread(0.25),
        foot: 3,
        sink: 0.3,
        solid: 4.4,
        height: 6,
        tokens: HOUSE_COLORS[(i * 2 + 1) % HOUSE_COLORS.length],
      },
    );
  }

  // ------------------------------------------------------------ places and views
  pl.mark('quay', ...quayside(-9, 2.2), { radius: 1.3, note: 'on the quay, houses behind' });
  if (pr) {
    pl.mark('pier', ...pr.at(p.pier * 0.45, 0), {
      yaw: yawP - s * 1.2,
      radius: 0.9,
      z: deck,
      note: 'on the middle of the pier',
    });
    pl.mark('pier_end', ...pr.at(p.pier - 1.7, 0), {
      yaw: yawP,
      radius: 1.1,
      z: deck,
      note: 'at the end of the pier, looking out to sea',
    });
    pl.mark('landing', ...pr.at(1.6, 0), { yaw: yawP, radius: 0.9, z: deck, note: 'where the pier begins' });
  }
  const bench = quayside(6.4, 10 * Math.min(1.1, k) - 1.2);
  pl.put('bench', 'bench', { width: 1.7, seed: 2 }, bench[0], bench[1], { yaw: 0, solid: 0.9, height: 0.8 });
  pl.mark('bench', bench[0], bench[1] - 0.02, {
    radius: 0,
    z: site.height(bench[0], bench[1]) + 0.45,
    note: 'on the bench, looking over the harbour',
  });
  const w = at(-22, -33);
  pl.camera('wide', [w[0], w[1], 4.6], [s * 7 * k, 9 * k, 3.6], {
    shot: 'WIDE',
    lens: 27,
    note: 'the harbour from the water: pier, boats, houses, the lighthouse behind',
    free: 0.5,
    reach: 0.6,
  });
  if (pr) {
    const c = pr.at(p.pier * 0.45 + 4.4, -0.3 * s);
    pl.camera('medium', [c[0], c[1], deck + 1.5], [...pr.at(p.pier * 0.45, 0), deck + 1.25], {
      shot: 'MEDIUM',
      lens: 42,
      note: 'somebody on the pier, the houses behind',
      free: 0.8,
    });
    const l = pr.at(p.pier * 0.8, -s * 9.5);
    pl.camera('low', [l[0], l[1], 0.75 + 0.6 * p.waves], [...pr.at(p.pier * 0.3, 0), deck + 2.6], {
      shot: 'LOW',
      lens: 24,
      note: 'close over the water between the boats',
      free: 0.4,
      reach: 0.6,
    });
    const r = pr.at(-3.2, -0.6 * s);
    pl.camera('reverse', [r[0], r[1], deck + 2.1], [...pr.at(p.pier, s * 1.5), deck + 0.9], {
      shot: 'REVERSE',
      lens: 28,
      note: 'from the quay along the pier out to sea',
      free: 0.5,
    });
  } else {
    const q = quayside(-9, 2.2);
    pl.camera('medium', [q[0] + 1.5, quayY - 1.4, deck + 1.5], [q[0], q[1], deck + 1.2], {
      shot: 'MEDIUM',
      lens: 40,
      note: 'somebody on the quay',
    });
    pl.camera('low', [s * -14 * k, quayY - 9, 0.8 + p.waves], [0, 12 * k, 4], {
      shot: 'LOW',
      lens: 24,
      note: 'close over the water',
    });
    pl.camera('reverse', [s * -4 * k, 10 * k, deck + 1.8], [s * 8 * k, -20 * k, 0.5], {
      shot: 'REVERSE',
      lens: 28,
      note: 'from the quay out to sea',
    });
  }
  pl.camera('high', [s * 24 * k, -26 * k, 21 * k], [-s * 3 * k, 3 * k, 1.5], {
    shot: 'HIGH',
    lens: 28,
    note: 'over the roofs and the pier as a gull sees them',
    free: 0.2,
    reach: 0.3,
  });

  // ------------------------------------------------------------ boats and gear
  const paints: Record<string, string>[] = [
    {},
    { paint: 'band', band: 'trim' },
    { paint: 'fabric_b', band: 'cloth_c' },
    { paint: 'cloth_c' },
  ];
  for (let i = 0; i < p.boats; i++) {
    const side = i % 2 ? -s : s;
    const row = Math.floor(i / 2);
    const q: Vec2 = pr
      ? pr.at(p.pier * (0.74 - row * 0.32) + (i % 2 ? 1.2 : 0), side * 3)
      : at(-20 + i * 8, 0.6);
    const yaw = pr ? yawP + (i % 2 ? 0.06 : Math.PI - 0.05) : Math.PI / 2;
    if (i % 3 === 2)
      pl.put('rowing_boat', 'boat', { length: 3.6, seed: 1 + i }, q[0] - side * 0.5, q[1], {
        label: 'Rowing Boat',
        yaw,
        z: -0.2,
        tokens: paints[(i + 1) % 4].paint ? { paint: paints[(i + 1) % 4].paint } : undefined,
      });
    else
      fishingBoat(pl, p, q, yaw, {
        level: 0,
        seed: 2 + i,
        length: [5.8, 6.6, 0, 5.2, 7][i % 5] || 5.8,
        marks: i === 0,
        tokens: paints[i % 4],
      });
  }
  const gear: [string, Record<string, unknown>, number, number, number, number][] = [
    ['net_rack', { width: 3, seed: 2 }, -16.5, 5.6, 0.05, 1.6],
    ['lobster_pots', { count: 6, seed: 3 }, -12.4, 6.1, 0.2, 1],
    ['crate', { size: [0.8, 0.56, 0.46], lid: true, seed: 1 }, 1.2, 5.4, 0.3, 0.6],
    ['crate', { size: [0.6, 0.42, 0.34], seed: 4 }, 2.1, 5.3, -0.4, 0.5],
    ['barrel', { seed: 2 }, 2.9, 5.5, 0, 0.5],
    ['barrel', { seed: 5 }, 3.6, 5.3, 1, 0.5],
    ['anchor', { height: 1.5 }, 9.8, 5.5, 0.4, 0.8],
    ['life_ring', {}, -6.2, 4.9, 0, 0.5],
    ['cart', { load: 'EMPTY', seed: 1 }, 14.5, 9.8, 1.3, 1.6],
    ['net_rack', { width: 2.4, seed: 5 }, 18, 5.6, -0.08, 1.4],
    ['bollard', {}, -19.5, 4.9, 0, 0.3],
    ['bollard', {}, 5.4, 4.9, 0, 0.3],
    ['bollard', {}, 12.6, 4.9, 0, 0.3],
  ];
  for (const [model, spec, gx, gy, yaw, r] of gear) {
    const q = quayside(gx, gy - 4);
    if (b.density < 0.3 || !site.free(q[0], q[1], r * 0.8, 1, { way: -9, views: true })) continue;
    pl.put(model, model, spec, q[0], q[1], { yaw: yaw * s, solid: r, height: 1 });
  }
  for (let i = 0; i < 4; i++) {
    const q = quayside(-24 + i * 14.5, 10 * Math.min(1.1, k) - 1.3);
    if (!site.free(q[0], q[1], 0.2, 1, { way: -9, views: false })) continue;
    pl.put('street_lamp', 'street_lamp', { height: 3.4, lit: dark }, q[0], q[1], {
      label: 'Street Lamp',
      layer: 'structures',
      solid: 0.3,
    });
    pl.lamp({
      key: 'street_light',
      label: 'Street Light',
      at: [q[0], q[1] - 0.05, site.height(q[0], q[1]) + 3.1],
      energy: dark ? 90 : 0,
      color: '#ffc27a',
      size: 0.1,
      night: true,
    });
  }
  if (p.rocks > 0) {
    const buoy = at(17, -20);
    pl.put('buoy', 'buoy', { size: 1.1, lit: dark }, buoy[0], buoy[1], { z: 0, tilt: [0.08, 0.1] });
  }
  const headland = (px: number, py: number): number => smoothstep(24 * kl, 18 * kl, dist([px, py], L));
  const breaks = shoreRocks(pl, p, {
    level: 0,
    mid: L,
    half: [20 * kl, 18 * kl],
    where: (px, py) => {
      const z = site.height(px, py);
      return py < quayY + 6 || s * px > 30 * k
        ? headland(px, py) * smoothstep(-3.4, -1.4, z) * smoothstep(1.4, 0, z)
        : 0;
    },
    size: 3.2,
    max: 26,
    winter,
  });
  const rocky = (px: number, py: number): number =>
    py < quayY + 1.2 && headland(px, py) < 0.1
      ? 1
      : smoothstep(0.5, 0.9, site.slope(px, py, 0.8) + 0.3 * (site.patch(px, py, 4, 12) - 0.5));
  if (!winter)
    grassland(pl, {
      height: 0.24,
      density: b.density * 0.7,
      flowers: 0.25,
      seeds: 0.4,
      lush: (px, py) =>
        (py > quayY + 11 || headland(px, py) > 0.2 ? 1 - rocky(px, py) : 0) *
        smoothstep(1.6, 2.4, site.height(px, py)),
      forms: [{ form: 'DAISY', label: 'Daisies' }],
    });
  coastTrees(pl, p, b, (px, py) => (py > quayY + 16 ? 0.5 : 0), 14);
  sea(pl, {
    level: 0,
    mid: [0, -b.size * 0.18],
    half: [half[0] * 1.1, half[1] * 0.75],
    cell: 0.66 * Math.sqrt(k),
    reach: 1500,
    waves: p.waves,
    heading: s * 0.9,
    breaks,
    where: (_x, y) => y < quayY + 0.4 || y < 40 * k,
    palette,
  });
  sky(pl, p, s * 0.4, 950, s * 0.2);

  const winterRoad = winter ? 'path' : 'cobble';
  const paintsG = coastPaints(site, {
    winter,
    rocky: (px, py) => (headland(px, py) > 0.1 || py > quayY + 14 ? rocky(px, py) : 0),
    sand: () => 0,
  });
  paintsG.splice(paintsG.length - 3, 0, {
    token: winterRoad,
    mask: (px, py) =>
      smoothstep(quayY + 12, quayY + 10.6, py + 1.2 * (site.patch(px, py, 3, 8) - 0.5)) *
      (1 - headland(px, py)) *
      0.95,
  });
  const base = pl.addGround(
    palette,
    paintsG,
    footShade(site),
    (px, py) => site.height(px, py) < -3.3,
    (px, py) => headland(px, py) > 0.1 && rocky(px, py) > 0.35,
  );
  palette.ground = linearHex(base);
  return finish(
    pl,
    b,
    { ...p },
    palette,
    [2 * half[0], 2 * half[1]],
    placeLight(p.light, { side: dark ? s * 140 : p.light === 'DAWN' ? s * 75 : -s * 52, mist: seaMist(b) }),
  );
}

// ---------------------------------------------------------------- the beach

function beach(b: SetBasics, p: Params): SetPlan {
  const winter = b.season === 'WINTER';
  const palette = makePalette(colors(b, p), b.palette);
  const k = b.size / 56;
  const pre = new Planner(b.seed);
  const s = pre.rng(0x6263).chance(0.5) ? 1 : -1;
  const at = (x: number, y: number): Vec2 => [s * x * k, y * k];
  const half: Vec2 = [b.size / 2, b.size * 0.5];
  const L = at(58, 62);
  const line = (site: Site, x: number): number =>
    (7 + 0.16 * s * x + 3 * site.noise.fractal(x / (30 * k), 0.3, 8, { octaves: 2 })) * k;
  const land = (site: Site, x: number, y: number): number => {
    const n = site.noise;
    const d = line(site, x) - y;
    // the sand rises slowly out of the water, then the dunes
    const sand = d > 0 ? 0.062 * d + 0.35 * smoothstep(0, 5, d) : 0.13 * d;
    const away = Math.abs(x + s * 5 * k) / (21 * k);
    const dunes = p.height * smoothstep(13 * k, 25 * k, d + 11 * k * smoothstep(0.35, 1, away));
    const crest = 0.45 + 0.75 * (1 - Math.abs(n.fractal(x / (13 * k), y / (17 * k), 3, { octaves: 2 })) * 2);
    const e =
      Math.hypot((x - L[0]) / (26 * k), (y - L[1]) / (15 * k)) +
      0.2 * n.fractal(x / 12, y / 12, 5, { octaves: 3 });
    const head = -5 + 15 * (1 - smoothstep(0.5, 1.02, e));
    return Math.max(
      Math.max(
        -5,
        sand + dunes * Math.max(0.25, crest) + 0.05 * n.fractal(x / 2.4, y / 2.4, 5, { octaves: 2 }),
      ),
      head,
    );
  };
  const site: Site = new Site({
    seed: b.seed,
    half,
    reach: b.size * 2.4,
    cell: b.size / 100,
    land: (x, y) => land(site, x, y),
  });
  const pl = new Planner(b.seed, site);
  const eye = eyeOn(site);
  const dark = isDark(p.light);
  const path = smoothLine([at(-6, -60), at(-5, -30), at(-7, -20), at(-4, -11), at(-2, -5)], 0.6);
  site.addWay(
    { key: 'path', kind: 'path', points: path, width: 1.6 },
    { depth: 0.12, shoulder: 1.6, ease: 5 },
  );
  if (p.tower) site.addPad({ at: L, half: [4.2, 0], yaw: 0, round: true, shoulder: 3, z: 10 });
  if (p.tower)
    tower(pl, b, p, {
      at: L,
      yaw: facing(L, [0, 0]),
      z: site.height(L[0], L[1]) - 0.15,
      near: false,
      beamYaw: s * 1.2,
    });

  // ------------------------------------------------------------ places and views
  pl.mark('sand', ...at(0, 0), { radius: 1.8, note: 'on the open sand before the sea' });
  const shoreAt = at(-6, 0);
  shoreAt[1] = line(site, shoreAt[0]) - 1.2;
  pl.mark('shore', ...shoreAt, {
    yaw: Math.PI,
    radius: 1.1,
    note: 'at the edge of the water, looking out to sea',
  });
  pl.mark('path', ...at(-5, -14), {
    yaw: Math.PI,
    radius: 0.8,
    note: 'where the path comes out of the dunes',
  });
  const w = at(-9, -20);
  pl.camera('wide', eye(w, 2.3), [s * 8 * k, 22 * k, 1.4], {
    shot: 'WIDE',
    lens: 26,
    note: 'from the dunes over the beach to the sea',
    free: 0.75,
    reach: 0.9,
  });
  pl.camera('medium', eye(at(2.6, -6.2), 1.45), eye(at(0, 0), 1.2), {
    shot: 'MEDIUM',
    lens: 45,
    note: 'somebody on the sand, the sea behind',
    free: 0.8,
  });
  const lo = at(-13, 0);
  lo[1] = line(site, lo[0]) - 1.6;
  pl.camera('low', eye(lo, 0.5, 0), [s * 14 * k, line(site, s * 14 * k) + 5 * k, 1.8], {
    shot: 'LOW',
    lens: 24,
    note: 'along the line of the surf',
    free: 0.6,
    reach: 0.8,
  });
  const re = at(4, 0);
  re[1] = line(site, re[0]) + 0.6;
  pl.camera('reverse', eye(re, 1.6, 0), eye(at(-7, -20), 1.6), {
    shot: 'REVERSE',
    lens: 28,
    note: 'from the surf back to the dunes',
    free: 0.6,
  });
  pl.camera('high', eye(at(20, -20), 11 * k), [-s * 3 * k, 5 * k, 0.4], {
    shot: 'HIGH',
    lens: 28,
    note: 'over sand and surf as a gull sees them',
    free: 0.3,
    reach: 0.5,
  });

  // ------------------------------------------------------------ huts, boats, fence
  for (let i = 0; i < p.houses; i++) {
    const q = at(10.5 + i * 2.75, -1.4 - i * 0.35 + (i % 2) * 0.3);
    if (Math.abs(q[0]) > half[0] - 2) break;
    if (!site.free(q[0], q[1], 1.4, 3, { gap: 0.2 })) continue;
    pl.put('beach_hut', 'beach_hut', { lit: dark, seed: 1 + i }, q[0], q[1], {
      label: 'Beach Hut',
      layer: 'structures',
      yaw: Math.PI + s * (0.42 - 0.05 * i),
      foot: 1.2,
      sink: 0,
      solid: 1.45,
      height: 3,
      tokens: { paint: ['cloth_c', 'cloth', 'fabric_b', 'shutter'][i % 4] },
    });
  }
  for (let i = 0; i < Math.min(3, p.boats); i++) {
    const q = at(6.2 + i * 4.6, 3 + i * 0.6);
    if (!site.free(q[0], q[1], 1.6, 1)) continue;
    pl.put('rowing_boat', 'boat', { length: 3.8, seed: 2 + i }, q[0], q[1], {
      label: 'Rowing Boat',
      yaw: 2.5 * s,
      tilt: [0, 0.24 * s],
      foot: 0.9,
      sink: -0.02,
      solid: 1.7,
      height: 0.8,
    });
  }
  const boat = pl.pieces.find((q) => q.key === 'rowing_boat');
  if (boat) {
    // propped on the sand: as deep as its keel goes
    boat.at[2] = site.height(boat.at[0], boat.at[1]) - 0.1;
    pl.mark('boat', boat.at[0] - s * 2.2, boat.at[1] - 1.6, {
      radius: 0.9,
      note: 'beside the boat on the sand',
    });
  }
  for (let i = 0; i < 9; i++) {
    // a fence of slats against the drifting sand, half buried
    const q = at(-13.5 - i * 1.55, -9.5 - 0.09 * i * i + (i % 3) * 0.1);
    if (Math.abs(q[0]) > half[0] || !site.free(q[0], q[1], 0.8, 1, { views: true })) continue;
    pl.put(
      'sand_fence',
      'picket_fence',
      { length: 1.6, height: 0.8, age: 0.9, seed: 1 + (i % 4) },
      q[0],
      q[1],
      {
        label: 'Sand Fence',
        layer: 'structures',
        yaw: s * 0.14 * i,
        foot: 0.7,
        sink: 0.06,
        solid: { half: [0.8, 0.15] },
        tokens: { trim: 'cut', white: 'cut' },
      },
    );
  }
  if (p.light === 'DAY' || p.light === 'GOLDEN') {
    const q = at(4.6, -2.4);
    if (!winter && site.free(q[0], q[1], 0.5, 2)) {
      pl.put('parasol', 'parasol', {}, q[0], q[1], { tilt: [0.1, 0.12], solid: 0.4, height: 2.2 });
      const c = at(6.8, -4);
      if (site.free(c[0], c[1], 0.5, 0.5))
        pl.put('sandcastle', 'sandcastle', { size: 0.8 }, c[0], c[1], { solid: 0.6, height: 0.5, foot: 0.3 });
    }
  }
  const breaks = shoreRocks(pl, p, {
    level: 0,
    half: [half[0] * 1.5, half[1] * 1.4],
    where: (x, y) => {
      const z = site.height(x, y);
      const out = smoothstep(13 * k, 20 * k, s * x) + 0.8 * smoothstep(16 * k, 22 * k, -s * x);
      return Math.min(1, out) * smoothstep(-2.4, -0.8, z) * smoothstep(1, 0.2, z);
    },
    size: 2.2,
    max: 40,
    winter,
  });
  const sandy = (x: number, y: number): number => 1 - headland(x, y);
  const headland = (x: number, y: number): number =>
    smoothstep(1.15, 0.95, Math.hypot((x - L[0]) / (26 * k), (y - L[1]) / (15 * k)));
  if (!winter || p.grass > 0)
    tallGrass(pl, {
      height: p.grass,
      density: b.density,
      half: [half[0] * 1.15, half[1] * 1.05],
      lean: 0.3,
      where: (x, y) =>
        clampNum(
          smoothstep(1.3, 2.4, site.height(x, y) + 0.9 * (site.patch(x, y, 5, 22) - 0.5)) *
            smoothstep(0.36, 0.62, site.patch(x, y, 3.4, 21)) *
            sandy(x, y),
          0,
          1,
        ),
    });
  coastTrees(pl, p, b, (x, y) => (y < -4 * k && Math.abs(x) > 9 * k ? 0.6 : 0), 14);
  debris(
    pl,
    b,
    (x, y) => smoothstep(0.15, 0.5, site.height(x, y)) * smoothstep(1.6, 0.9, site.height(x, y)),
    [0, 1 * k],
    [half[0], 9 * k],
  );
  sea(pl, {
    level: 0,
    mid: [0, half[1] * 1.0],
    half: [half[0] * 1.2, half[1]],
    cell: 0.6 * Math.sqrt(k),
    reach: 1500,
    waves: p.waves,
    heading: Math.PI + s * 0.12,
    breaks,
    where: (x, y) => y > line(site, x) - 12,
    palette,
  });
  sky(pl, p, s * 0.2, 950, s * 0.18);

  const paints = coastPaints(site, {
    winter,
    rocky: (x, y) => headland(x, y) * smoothstep(0.35, 0.7, site.slope(x, y, 1)),
    sand: (x, y) =>
      sandy(x, y) *
      (winter
        ? 1 - 0.8 * smoothstep(1, 2, site.height(x, y))
        : 1 -
          0.35 * smoothstep(1.6, 2.6, site.height(x, y)) * smoothstep(0.4, 0.7, site.patch(x, y, 3.4, 21))),
  });
  const base = pl.addGround(palette, paints, footShade(site), (x, y) => site.height(x, y) < -4.6);
  palette.ground = linearHex(base);
  return finish(
    pl,
    b,
    { ...p },
    palette,
    [2 * half[0], 2 * half[1]],
    placeLight(p.light, {
      side: dark ? 180 + s * 24 : p.light === 'DAWN' || p.light === 'GOLDEN' ? 180 + s * 55 : -s * 62,
      mist: seaMist(b),
    }),
  );
}
