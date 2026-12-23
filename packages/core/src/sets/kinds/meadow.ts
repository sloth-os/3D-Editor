import type { Vec2, Vec3 } from '../../math/types';
import { clampNum, smoothstep } from '../../generate/builder';
import { choice, count, flag, metres, share } from '../props/define';
import { windmillHub } from '../props/country';
import { linearHex, makePalette, mixHex, type Palette } from '../palette';
import { Planner, daylight, facing, mistDensity } from '../planner';
import { Site, dist, lineAt, nearLine, smoothLine, type GroundPaint } from '../site';
import type { SetPlan, SetWay } from '../types';
import { finish, r2, seasonColors, setKind, type SetBasics } from './define';
import { clouds, fence, footShade, grassland, lake, shore, woods } from './land';

/*
 * MEADOW: rolling grassland with one thing that stands out on a hill: an old tree or a windmill. A path
 * leads up to it past fences and flowers; behind lie hills, hedgerows, a farm.
 */

const params = {
  hills: share(0.5, 'How high the land rolls'),
  tree: choice(
    ['OAK', 'BLOSSOM', 'BIRCHES', 'NONE'] as const,
    'OAK',
    'The tree on the hill (beside the windmill, if there is one)',
  ),
  tree_height: metres(3, 24, 13, 'Height of the tree'),
  windmill: flag(false, 'A windmill on the hill; its sails are an object of their own that turns about Y'),
  path: metres(0, 3, 1.3, 'Width of the path; 0: none'),
  fence: choice(['RAIL', 'STONE', 'PICKET', 'NONE'] as const, 'RAIL', 'The fence across the meadow'),
  grass: metres(0.08, 0.9, 0.3, 'Height of the grass'),
  flowers: share(0.45, 'How many flowers'),
  pond: metres(0, 9, 0, 'Radius of a pond; 0: none'),
  hay: count(0, 24, 0, 'Rolls of hay on the meadow'),
  clouds: share(0.5, 'How many clouds stand in the sky'),
  farm: flag(true, 'A small farm on a hill in the distance'),
  evening: flag(false, 'Low, golden sun and long shadows'),
};

export const MEADOW = setKind({
  id: 'MEADOW',
  name: 'Meadow',
  description:
    'Rolling grassland under a wide sky: an old tree or a windmill on a hill, a path, fences, flowers, ' +
    'a pond or rolls of hay; hills with hedgerows and a farm behind',
  variants: {
    LONE_TREE: { note: 'an old oak on the hill with a bench under it, a path along a rail fence' },
    WINDMILL: {
      note: 'a white windmill over a field of poppies',
      params: { windmill: true, tree: 'BIRCHES', tree_height: 7, flowers: 0.6 },
    },
    BLOSSOM: {
      note: 'spring: a tree in blossom, a pond with reeds, beehives, a dry stone wall',
      basics: { season: 'SPRING' },
      params: { tree: 'BLOSSOM', tree_height: 10, flowers: 0.85, pond: 5, fence: 'STONE' },
    },
    HAYFIELD: {
      note: 'mown in the late summer sun: rolls of hay, long shadows',
      params: { hay: 11, grass: 0.12, flowers: 0.12, evening: true, hills: 0.35 },
    },
  },
  basics: { size: 60, season: 'SUMMER', density: 1, age: 0.4, mist: 0.12 },
  size: [36, 140],
  params,
  plan: (b, p) => plan(b, p),
});

interface Params {
  hills: number;
  tree: 'OAK' | 'BLOSSOM' | 'BIRCHES' | 'NONE';
  tree_height: number;
  windmill: boolean;
  path: number;
  fence: 'RAIL' | 'STONE' | 'PICKET' | 'NONE';
  grass: number;
  flowers: number;
  pond: number;
  hay: number;
  clouds: number;
  farm: boolean;
  evening: boolean;
}

function colors(b: SetBasics, p: Params): Palette {
  const own: Palette = { ...seasonColors(b.season), path: b.season === 'WINTER' ? '#d3d9de' : '#c4a273' };
  if (b.season === 'SUMMER')
    Object.assign(
      own,
      {
        ground: '#7c9e40',
        ground_b: '#9aa548',
        grass: '#a9cc58',
        far: '#6f9298',
        far_b: '#8fb0c2',
        leaf: '#8db04a',
        petal_b: '#ff5a3c',
        petal_c: '#7f86d6',
      },
      p.hay > 0 ? { ground: '#c2ab58', ground_b: '#d3bd6c', grass: '#c3b45c', seed: '#e6cc82' } : {},
    );
  if (b.season === 'SPRING')
    Object.assign(own, {
      ground: '#79a53e',
      ground_b: '#94b44a',
      grass: '#a6d45c',
      far: '#7499a0',
      far_b: '#93b6c8',
      petal: '#fff8ee',
      petal_b: '#f7c23e',
      petal_c: '#a48ae0',
    });
  return own;
}

function plan(b: SetBasics, p: Params): SetPlan {
  const winter = b.season === 'WINTER';
  const palette = makePalette(colors(b, p), b.palette);
  const hx = b.size / 2;
  const hy = b.size * 0.58;
  const k = b.size / 60;
  const seed = b.seed;
  const up = (1.6 + 8.5 * p.hills) * k;
  const pre = new Planner(seed);
  const s = pre.rng(0x6d64).chance(0.5) ? 1 : -1;
  const K: Vec2 = [s * 0.2 * hx, 0.36 * hy];
  const land = (site: Site, x: number, y: number): number => {
    const n = site.noise;
    const hill = up * Math.exp(-(((x - K[0]) / (0.62 * hx)) ** 2) - ((y - K[1]) / (0.52 * hy)) ** 2);
    const out = smoothstep(0.9, 3, Math.max(Math.abs(x) / hx, Math.abs(y) / hy));
    const roll =
      p.hills *
      k *
      (1.5 * n.fractal(x / (26 * k), y / (26 * k), 0.4, { octaves: 2 }) +
        out * (4 + 13 * n.fractal(x / (75 * k), y / (75 * k), 2, { octaves: 2 })));
    // behind the hill the land falls away, so that what stands on it has the sky behind it
    const farm = p.farm
      ? 5.5 * k * Math.exp(-(((x + s * 1.05 * hx) / (0.6 * hx)) ** 2) - ((y - 2.2 * hy) / (0.45 * hy)) ** 2)
      : 0;
    return (
      farm +
      hill +
      roll -
      0.35 * up * smoothstep(0.9 * hy, 2 * hy, y) +
      0.04 * n.fractal(x / 2.4, y / 2.4, 5, { octaves: 2 })
    );
  };
  const site: Site = new Site({
    seed,
    half: [hx, hy],
    reach: b.size * 3.6,
    cell: b.size / 96,
    land: (x, y) => land(site, x, y),
  });
  const pl = new Planner(seed, site);
  const rng = pl.rng(0x6d65);
  const eye = (q: Vec2, h: number): Vec3 => [q[0], q[1], site.height(q[0], q[1]) + h];

  // ------------------------------------------------------------ the bones
  const mill = { height: 8, radius: 2.3 };
  const T: Vec2 = p.windmill ? [K[0] - s * 0.36 * hx, K[1] + 0.12 * hy] : K;
  if (p.windmill) site.addPad({ at: K, half: [mill.radius + 1.2, 0], yaw: 0, round: true, shoulder: 5 * k });
  const P: Vec2 = [-s * 0.42 * hx, -0.3 * hy];
  const wavy = p.pond * 0.22;
  const water = p.pond > 0 ? site.height(P[0], P[1]) - 0.15 : 0;
  // level ground about the pond, then its hollow
  if (p.pond > 0)
    site.addPad({ at: P, half: [p.pond + 1.2, 0], yaw: 0, round: true, shoulder: 5, z: water + 0.18, wavy });
  if (p.pond > 0)
    site.addPad({
      at: P,
      half: [p.pond * 0.72, 0],
      yaw: 0,
      round: true,
      shoulder: p.pond * 0.28 + 0.4,
      z: water - 0.7,
      wavy,
    });
  const shoreAt = (x: number, y: number): number => dist([x, y], P) - p.pond + wavy * site.waves(x, y);
  const millYaw = s * 0.32;
  // before the steps of the windmill, or beside the tree
  const goal: Vec2 = p.windmill
    ? [K[0] + Math.sin(millYaw) * (mill.radius + 2.7), K[1] - Math.cos(millYaw) * (mill.radius + 2.7)]
    : [K[0] + s * 1.9, K[1] - 2.7];
  const way: Vec2[] = [
    [s * 0.62 * hx, -hy * 1.9],
    [s * 0.42 * hx, -hy * 1.15],
    [s * 0.12 * hx, -hy * 0.78],
    [s * 0.2 * hx, -hy * 0.36],
    [s * 0.5 * hx, -hy * 0.04],
    [goal[0] + s * 1.4, goal[1] - 2.6],
    goal,
  ];
  // past the tree and down the other side
  if (!p.windmill)
    way.push(
      [K[0] + s * 4.4, K[1] + 0.9],
      [K[0] + s * 3, K[1] + 5],
      [K[0] - s * 0.3 * hx, K[1] + 0.3 * hy],
      [K[0] - s * 0.5 * hx, hy * 1.5],
    );
  const line = smoothLine(way, 0.7);
  if (p.path > 0)
    site.addWay({ key: 'path', kind: 'path', points: line, width: p.path } satisfies SetWay, {
      depth: 0.06,
      shoulder: 0.8,
    });

  // ------------------------------------------------------------ places and views
  const kz = site.height(K[0], K[1]);
  const top = p.windmill ? mill.height + 2.6 : p.tree === 'NONE' ? 2 : p.tree_height;
  const goalT = nearLine(line, goal[0], goal[1]).t;
  if (p.windmill || p.tree !== 'NONE')
    pl.mark('hilltop', goal[0], goal[1] - 0.2, {
      radius: 1.1,
      yaw: 0,
      note: p.windmill ? 'before the door of the windmill' : 'on the hill beside the tree',
    });
  const mid = lineAt(line, goalT * 0.66).p;
  pl.mark('meadow', mid[0] - s * 3.4, mid[1] + 0.5, {
    radius: 1.6,
    note: 'in the open meadow below the hill',
  });
  const start = lineAt(line, goalT * 0.4).p;
  pl.mark('path', start[0], start[1], {
    radius: 0.9,
    yaw: facing(start, goal) + Math.PI,
    note: 'on the path in the front',
  });
  if (p.pond > 0)
    pl.mark('pond', P[0] + s * (p.pond + 1.5), P[1] - 0.4, {
      radius: 0.8,
      yaw: s * -1.2,
      note: 'at the edge of the pond',
    });
  const wideAt: Vec2 = [-s * 0.1 * hx, -hy * 0.98];
  pl.camera('wide', eye(wideAt, 1.9), [K[0] * 0.45, K[1], kz + top * 0.3], {
    shot: 'WIDE',
    lens: 32,
    note: 'the hill with what stands on it, the path leading up',
    free: 0.5,
  });
  const mAt: Vec2 = [goal[0] - s * 6.2, goal[1] - 4.6];
  const level = site.height(goal[0], goal[1]);
  pl.camera(
    'medium',
    [mAt[0], mAt[1], Math.max(level, site.height(mAt[0], mAt[1])) + 1.65],
    [
      // what stands on the hill comes in whole at the side
      goal[0] + (p.windmill || p.tree === 'NONE' ? 0 : (K[0] - goal[0]) * 0.42),
      goal[1] + (p.windmill || p.tree === 'NONE' ? 0 : (K[1] - goal[1]) * 0.42),
      level + 1.25,
    ],
    { shot: 'MEDIUM', lens: 40, note: 'somebody on the hill, from the knees up', free: 0.8 },
  );
  const lAt: Vec2 = [mid[0] - s * 7.5, mid[1] - 5.5];
  pl.camera('low', eye(lAt, 0.42), [K[0], K[1], kz + top * 0.5], {
    shot: 'LOW',
    lens: 28,
    note: 'in the grass among the flowers, the hill against the sky',
    free: 0.55,
    reach: 2.2,
  });
  const rAt: Vec2 = [K[0] - s * 1.5, K[1] - (p.windmill ? mill.radius + 1.6 : 3.4)];
  pl.camera('reverse', eye(rAt, 2.1), [s * 0.12 * hx, -hy * 1.1, site.height(0, -hy) + 0.2], {
    shot: 'REVERSE',
    lens: 30,
    note: 'from the hill down over the land the path comes from',
    free: 0.5,
  });
  pl.camera('high', eye([-s * 0.75 * hx, -hy * 0.75], 11 * k), [K[0] * 0.7, K[1] * 0.5, kz * 0.6], {
    shot: 'HIGH',
    lens: 30,
    note: 'from above, as from a balloon',
    free: 0.3,
    reach: 0.5,
  });

  // ------------------------------------------------------------ what stands on the hill
  const bare = winter ? 0 : 1;
  if (p.windmill) {
    pl.put(
      'windmill',
      'windmill',
      {
        height: mill.height,
        radius: mill.radius,
        lit: p.evening,
        snow: winter ? 0.8 : 0,
        seed: 1 + (seed % 5),
      },
      K[0],
      K[1],
      { layer: 'structures', z: kz, yaw: millYaw, solid: mill.radius + 0.8, height: 11 },
    );
    const hub = windmillHub(mill);
    const a = millYaw;
    pl.put(
      'windmill_sails',
      'windmill_sails',
      { length: 5.6, cloth: 0.8, seed: 2 },
      K[0] + Math.sin(a) * hub.out,
      K[1] - Math.cos(a) * hub.out,
      { layer: 'structures', z: kz + hub.z, yaw: a, tilt: [0, 0.42] },
    );
    pl.put('sacks', 'sacks', { count: 3, seed: 2 }, K[0] + s * 2.5, K[1] - 2.3, {
      yaw: s * 0.5,
      solid: 0.7,
      tokens: { linen: 'cork' },
      foot: 0.4,
    });
    const c: Vec2 = [K[0] + s * 5.2, K[1] - 1.6];
    pl.put('cart', 'cart', { load: 'HAY', seed: 1 }, c[0], c[1], { yaw: -s * 0.7, solid: 1.5, foot: 0.7 });
  }
  if (p.tree !== 'NONE') {
    const h = p.tree_height;
    if (p.tree === 'BIRCHES')
      [
        [0, 0, 1],
        [2.1, 0.9, 0.82],
        [-1.5, 1.7, 0.9],
      ].forEach(([x, y, q], i) => {
        const at: Vec2 = [T[0] + x, T[1] + y];
        pl.put(
          'tree',
          'birch',
          { height: r2(h * q), radius: r2(h * q * 0.19), leaves: bare, seed: 3 + i },
          at[0],
          at[1],
          {
            label: 'Birch',
            yaw: i * 2,
            foot: 0.25,
            sink: 0.08,
            solid: 0.5,
            height: h,
            tokens: i === 1 ? { leaf: 'leaf_b' } : undefined,
          },
        );
      });
    else
      pl.put(
        'tree',
        'broadleaf',
        {
          height: h,
          radius: r2(h * (p.tree === 'OAK' ? 0.5 : 0.46)),
          crown: p.tree === 'OAK' ? 0.26 : 0.24,
          trunk: r2(h * (p.tree === 'OAK' ? 0.046 : 0.032)),
          leaves: bare,
          snow: winter ? 0.5 : 0,
          seed: 1 + (seed % 6),
        },
        T[0],
        T[1],
        {
          label: p.tree === 'OAK' ? 'Old Oak' : 'Blossom Tree',
          yaw: rng.range(0, 6),
          foot: 0.95,
          sink: 0.12,
          solid: 0.9,
          height: h,
          tokens: p.tree === 'BLOSSOM' ? { leaf: 'blossom' } : undefined,
        },
      );
    if (!p.windmill) {
      const q: Vec2 = [T[0] - s * 1.7, T[1] - 1.0];
      const yaw = -s * 0.35;
      pl.put('bench', 'bench', { width: 1.6, seed: 2 }, q[0], q[1], {
        yaw,
        solid: { half: [0.95, 0.45] },
        foot: 0.7,
      });
      pl.mark('bench', q[0] + Math.sin(yaw) * 0.12, q[1] - Math.cos(yaw) * 0.12, {
        yaw,
        radius: 0,
        z: site.lowest(q[0], q[1], 0.7) + 0.46,
        note: 'on the bench under the tree; the seat is 0.46 m high',
      });
    }
  }
  if (p.pond > 0) {
    site.addSolid({
      key: 'pond',
      at: P,
      half: [p.pond + 0.15, p.pond + 0.15],
      yaw: 0,
      round: true,
      height: 0.1,
    });
    lake(pl, { key: 'pond', label: 'Pond', at: P, half: [p.pond * 1.25, p.pond * 1.25], level: water });
    shore(pl, { edge: shoreAt, mid: P, half: [p.pond + 2, p.pond + 2], reeds: 0.95, stones: 0.8, winter });
  }

  // ------------------------------------------------------------ fences and things in the grass
  if (p.fence !== 'NONE') {
    // along the outer side of the path, then away over the meadow
    const beside: Vec2[] = [];
    for (let i = 0; i <= 26; i++) {
      const { p: q, dir } = lineAt(line, goalT * (0.12 + (0.74 * i) / 26));
      const off = p.path / 2 + 1.5;
      beside.push([q[0] + dir[1] * s * off, q[1] - dir[0] * s * off]);
    }
    const run = smoothLine(
      beside.filter((_, i) => i % 3 === 0),
      0.5,
    );
    fence(pl, { key: 'fence', label: 'Fence', line: run, kind: p.fence, age: b.age, snow: winter ? 0.8 : 0 });
    const from: Vec2 = [-s * 1.35 * hx, 0.1 * hy];
    fence(pl, {
      key: 'far_fence',
      label: 'Far Fence',
      line: smoothLine(
        [from, [-s * 0.75 * hx, 0.26 * hy], [-s * 0.42 * hx, 0.62 * hy], [-s * 0.3 * hx, 1.2 * hy]],
        0.5,
      ),
      kind: p.fence,
      age: b.age,
      snow: winter ? 0.8 : 0,
    });
  }
  if (p.hay > 0) {
    // they may stand in a picture, but not close before a camera
    const eyes = pl.spots.filter((q) => q.kind === 'camera');
    const rolls = site.strew({
      salt: 71,
      half: [hx * 1.05, hy * 1.05],
      spacing: 9 * k,
      density: () => 0.9,
      accept: (x, y) =>
        dist([x, y], T) > 6 &&
        eyes.every((q) => dist([x, y], [q.at[0], q.at[1]]) > 9) &&
        site.free(x, y, 1.1, 1.4, { way: 0.6, gap: 0.6, views: false }),
      max: p.hay,
    });
    rolls.forEach((q, i) => {
      // they lie across the slope, or they would roll away
      const e = 0.8;
      const g: Vec2 = [
        site.height(q[0] + e, q[1]) - site.height(q[0] - e, q[1]),
        site.height(q[0], q[1] + e) - site.height(q[0], q[1] - e),
      ];
      const yaw = Math.hypot(g[0], g[1]) > 0.02 ? Math.atan2(g[1], g[0]) : i;
      pl.put('hay_roll', 'hay', { form: 'ROLL', size: 1.45, seed: 1 + (i % 3) }, q[0], q[1], {
        label: 'Hay Roll',
        yaw,
        foot: 0.45,
        sink: 0.04,
        solid: 0.95,
        height: 1.45,
      });
    });
  }
  if (p.pond > 0 && !winter) {
    const q: Vec2 = [P[0] - s * 1, P[1] + p.pond + 4.2];
    if (site.free(q[0], q[1], 1.3, 1, { gap: 0.2 }))
      pl.put('beehives', 'beehives', { count: 4, seed: 1 }, q[0], q[1], {
        yaw: s * 0.2,
        foot: 0.8,
        solid: { half: [1.4, 0.4] },
      });
  }
  const stones = site.strew({
    salt: 72,
    half: [hx, hy],
    spacing: 8,
    density: () => 0.45,
    accept: (x, y) => site.free(x, y, 0.9, 0.9, { way: 0.4, gap: 0.4 }),
    max: 9,
  });
  stones.forEach((q, i) => {
    const size = [0.9, 1.5, 2.2][i % 3];
    pl.put(
      'rocks',
      'rock_group',
      {
        size,
        cuts: 0.4,
        moss: winter ? 0 : r2(0.2 + 0.4 * b.age),
        snow: winter ? 0.7 : 0,
        seed: 1 + (i % 4),
        detail: size > 1 ? 0 : 1,
      },
      q[0],
      q[1],
      {
        label: 'Rocks',
        yaw: rng.range(0, 6),
        foot: size * 0.4,
        sink: 0.06,
        solid: size * 0.5,
        height: size * 0.6,
      },
    );
  });
  const bushes = site.strew({
    salt: 73,
    half: [hx * 1.25, hy * 1.2],
    spacing: 5.5,
    density: (x, y) => 0.1 + 0.6 * smoothstep(0.6, 0.85, site.patch(x, y, 11, 7)),
    accept: (x, y) => site.free(x, y, 0.9, 1.3, { way: 0.7, gap: 0.3 }),
    max: Math.round(16 * b.density),
  });
  bushes.forEach((q, i) => {
    const size = [1.2, 1.7, 2.3][i % 3];
    pl.put(
      'bush',
      'bush',
      {
        size,
        height: r2(size * 0.68),
        berries: i % 3 === 0 && !winter ? 0.4 : 0,
        snow: winter ? 0.55 : 0,
        seed: 1 + (i % 3),
        detail: i % 3 === 2 ? 0 : 1,
      },
      q[0],
      q[1],
      {
        yaw: rng.range(0, 6),
        foot: size * 0.4,
        sink: 0.06,
        solid: size * 0.42,
        height: size * 0.7,
        tokens: i % 2 ? { leaf_b: 'leaf' } : undefined,
      },
    );
  });

  // ------------------------------------------------------------ the land behind
  if (p.farm) {
    const F: Vec2 = [-s * 1.0 * hx, 2.15 * hy];
    const z = site.height(F[0], F[1]);
    const snow = winter ? 0.9 : 0;
    pl.put(
      'farmhouse',
      'house',
      {
        width: 9,
        depth: 7,
        floors: 1,
        wall: 'PLASTER',
        roof: 'TILE',
        detail: 1,
        snow,
        lit: p.evening,
        flowers: false,
        seed: 3,
      },
      F[0],
      F[1],
      { layer: 'backdrop', z: z - 0.4, yaw: s * 0.5, solid: 7, height: 8 },
    );
    pl.put(
      'barn',
      'house',
      {
        width: 12,
        depth: 8,
        floors: 1,
        wall: 'BOARDS',
        roof: 'SHINGLE',
        detail: 1,
        snow,
        flowers: false,
        shutters: false,
        seed: 5,
      },
      F[0] + s * 13,
      F[1] + 5,
      {
        layer: 'backdrop',
        label: 'Barn',
        z: site.height(F[0] + s * 13, F[1] + 5) - 0.6,
        yaw: s * 0.5 - 1.2,
        solid: 8,
        height: 8,
      },
    );
  }
  const leaf = (h: number, v: number, tokens?: Record<string, string>) => ({
    model: 'broadleaf',
    params: {
      height: h,
      radius: r2(h * [0.36, 0.42, 0.3][v % 3]),
      crown: 0.16,
      trunk: r2(h * 0.03),
      leaves: bare,
      snow: winter ? 0.5 : 0,
      detail: 2,
      seed: 1 + v,
    },
    tokens,
  });
  const fir = (h: number, v: number) => ({
    model: 'conifer',
    params: { height: h, radius: r2(h * 0.22), snow: 0.6, detail: 2, seed: 1 + v },
  });
  const trees = winter
    ? [fir(8, 0), fir(6, 1), fir(9.5, 2)]
    : [leaf(8, 0), leaf(6.5, 1, { leaf: 'leaf_b' }), leaf(9, 2, { leaf: 'leaf_b' }), leaf(5, 1)];
  /** Clumps and hedgerows; the sky behind the hill stays open. */
  const thick = (x: number, y: number): number => {
    const row = Math.exp(-(((site.noise.fractal(x / 58, y / 58, 8, { octaves: 2 }) - 0.02) / 0.035) ** 2));
    const clump = smoothstep(0.66, 0.84, site.patch(x, y, 34 * k, 21));
    const behind = y > K[1] ? Math.exp(-(((x - K[0]) / Math.max(1, y - K[1] + 0.9 * hy) / 0.24) ** 2)) : 0;
    // the farm is seen from the front
    const farm =
      p.farm && y > 0.9 * hy && y < 2.6 * hy
        ? Math.exp(-(((x + s * hx * (0.35 + 0.3 * (y / hy))) / (0.42 * hx)) ** 2))
        : 0;
    return Math.max(row * 0.75, clump) * (1 - 0.93 * behind) * (1 - 0.95 * farm);
  };
  woods(pl, {
    key: 'trees',
    label: 'Trees',
    salt: 74,
    half: [hx * 3.4, hy * 3.4],
    spacing: 4.6,
    max: 520,
    size: 1.1,
    where: thick,
    trees,
    layer: 'scatter',
  });
  pl.ridge({
    key: 'hills',
    label: 'Hills',
    token: 'far',
    distance: b.size * 3.1,
    depth: b.size * 1.6,
    height: 20 * (0.5 + p.hills),
    wave: 95,
    sharp: 0.1,
    salt: 61,
  });
  pl.ridge({
    key: 'far_hills',
    label: 'Far Hills',
    token: 'far_b',
    distance: b.size * 5.2,
    depth: b.size * 2,
    height: 46 * (0.5 + p.hills),
    wave: 190,
    sharp: 0.3,
    salt: 62,
  });

  clouds(pl, { amount: p.clouds, distance: b.size * 9.5, arc: [0, Math.PI], salt: 63 });

  // ------------------------------------------------------------ grass and flowers
  const pathNear = (x: number, y: number) => (p.path > 0 ? site.toWay(x, y, ['path']) : 9);
  if (!winter)
    grassland(pl, {
      height: p.grass,
      density: b.density,
      flowers: b.season === 'AUTUMN' ? p.flowers * 0.35 : p.flowers,
      seeds: b.season === 'AUTUMN' ? 0.8 : 0.35,
      lush: (x, y) =>
        clampNum(
          0.72 + 0.4 * (1 - smoothstep(0.1, 1, pathNear(x, y))) + 0.3 * (site.patch(x, y, 5, 10) - 0.5),
          0,
          1,
        ),
      forms:
        b.season === 'SPRING'
          ? [
              { form: 'DAISY', label: 'Daisies' },
              { form: 'POPPY', token: 'petal_b', label: 'Buttercups' },
              { form: 'BELL', token: 'petal_c', label: 'Bluebells' },
            ]
          : [
              { form: 'POPPY', token: 'petal_b', label: 'Poppies' },
              { form: 'DAISY', label: 'Daisies' },
              { form: 'SPIKE', token: 'petal_c', label: 'Lupins' },
            ],
    });
  else
    pl.scatterMix(
      'dry_grass',
      [0, 1].map((v) => ({
        model: 'grass',
        params: { radius: 0.4, height: 0.42, blades: 18, width: 0.02, stalks: 4, seed: 5 + v, detail: 1 },
      })),
      site.strew({
        salt: 143,
        half: [hx * 1.2, hy * 1.2],
        spacing: 1.2,
        density: (x, y) => 0.5 * smoothstep(0.5, 0.75, site.patch(x, y, 5, 9)),
        accept: (x, y) => site.free(x, y, 0.2, 0.42, { way: 0.1 }),
        max: 700,
      }),
      { label: 'Dry Grass', size: 1.1, size_random: 0.5, sink: 0.05 },
    );

  // ------------------------------------------------------------ colours
  const paints: GroundPaint[] = [
    { token: 'ground', mask: () => 1 },
    { token: 'ground_b', mask: (x, y) => 0.8 * smoothstep(0.42, 0.72, site.patch(x, y, 15 * k, 2)) },
    {
      token: 'grass',
      mask: (x, y) => (winter ? 0.12 : 0.6) * smoothstep(0.45, 0.75, site.patch(x, y, 5, 3)),
    },
  ];
  if (p.hay > 0 && !winter)
    // the swathes of the mower
    paints.push({
      token: 'ground_b',
      mask: (x, y) =>
        0.45 * smoothstep(0.1, 0.5, Math.sin((x * 0.86 + y * 0.5 * s + 2 * site.patch(x, y, 20, 8)) * 2.1)),
    });
  if (p.path > 0)
    paints.push({
      token: 'path',
      mask: (x, y) =>
        (winter ? 0.75 : 0.95) *
        (1 - smoothstep(-0.25, 0.35, pathNear(x, y) + 0.4 * (site.patch(x, y, 1.6, 4) - 0.5))),
    });
  if (p.pond > 0)
    paints.push({
      token: 'bank',
      mask: (x, y) =>
        0.95 * (1 - smoothstep(0, 0.9, shoreAt(x, y) + 0.6 * (site.patch(x, y, 1.8, 13) - 0.5))),
    });
  const feet = footShade(site);
  const base = pl.addGround(palette, paints, feet);
  palette.ground = linearHex(base);
  return finish(pl, b, { ...p }, palette, [2 * hx, 2 * hy], lightOf(b, p, s));
}

function lightOf(b: SetBasics, p: Params, s: number): SetPlan['world'] {
  const mist = mistDensity(b.mist) * 0.4;
  const sky = (zenith: string, horizon: string) => ({
    zenith: mixHex(zenith, horizon, 0.6 * b.mist),
    horizon,
  });
  if (p.evening)
    return daylight({
      azimuth: 180 + s * 74,
      elevation: 13,
      ...sky('#2f74d6', '#ffd8a4'),
      sun: '#ffb469',
      intensity: 12,
      ambient: 1.6,
      mist,
      ground: b.season === 'WINTER' ? '#c9c2cf' : '#a08a58',
    });
  // from the side: every hill has its light and its shade
  const azimuth = s * 82;
  if (b.season === 'WINTER')
    return daylight({
      azimuth,
      elevation: 30,
      ...sky('#2f7fdc', '#cfe2f3'),
      sun: '#ffe0b4',
      intensity: 7,
      ambient: 1.5,
      mist,
      ground: '#c9d2da',
    });
  if (b.season === 'AUTUMN')
    return daylight({
      azimuth,
      elevation: 28,
      ...sky('#2a78dc', '#f3dcb4'),
      sun: '#ffcf90',
      intensity: 9.5,
      ambient: 1.5,
      mist,
    });
  return daylight({
    azimuth,
    elevation: 40,
    ...sky('#1a6fe0', '#a8d6f5'),
    sun: '#fff0c8',
    intensity: 7.5,
    ambient: 1.45,
    mist,
    ground: '#8b9660',
  });
}
