import type { Vec2, Vec3 } from '../../math/types';
import { clampNum, smoothstep } from '../../generate/builder';
import { choice, count, flag, metres, share } from '../props/define';
import { archLine, keepBays } from '../props/castle';
import { linearHex, makePalette, type Palette } from '../palette';
import { Planner, facing } from '../planner';
import { Shape, addBeam, addBevelBox, addPanel } from '../shape';
import { Site, dist, lineAt, nearLine, smoothLine, type GroundPaint } from '../site';
import type { SetPlan } from '../types';
import { finish, r2, seasonColors, setKind, type SetBasics } from './define';
import { footShade, grassland, mountains, woods } from './land';
import { isDark, lightChoice, placeLight, type SetLight } from './light';
import { eyeOver, hourColors, openSky } from './outside';

/*
 * CASTLE: the court of a castle seen from its gate, the castle on its hill seen from the road, its ruin
 * overgrown by trees, or its hall. Walls, towers, gate and main building are the same in all of them.
 */

const params = {
  light: lightChoice('DAY'),
  place: choice(
    ['COURT', 'ROAD', 'HALL'] as const,
    'COURT',
    'Where the scene plays: in the court, on the road before the gate, or in the hall',
  ),
  walls: metres(3, 11, 5.4, 'Height of the walls'),
  towers: count(1, 5, 4, 'How many towers'),
  tower: metres(
    6,
    30,
    15,
    'Height of the great tower beside the main building; in the hall the height of its columns is a third of it',
  ),
  roofs: flag(true, 'Pointed roofs on the towers, or open platforms'),
  ruin: share(0, 'How much of it has fallen'),
  hill: metres(0, 24, 9, 'Height of the hill it stands on, seen from the road'),
  banners: share(0.6, 'How many banners and pennants'),
  torches: flag(true, 'Torches and fire baskets; they burn when it is dark'),
  yard: share(0.6, 'How much stands about in the court: carts, barrels, stalls, hay'),
  trees: share(0.35, 'How many trees grow in it and before it'),
  grass: metres(0.05, 0.8, 0.22, 'Height of the grass'),
  mountains: share(0.5, 'How high the mountains behind it are'),
  clouds: share(0.45, 'How many clouds stand in the sky'),
};

export const CASTLE = setKind({
  id: 'CASTLE',
  name: 'Castle',
  description:
    'A castle of cut stone: its court with well, stalls and stairs to the great door, the castle on a hill ' +
    'above the road, a ruin with trees between broken arches, or the hall with columns, banners and a throne',
  variants: {
    COURTYARD: { note: 'inside the walls: the main building, a great tower, a well, carts and stalls' },
    ON_THE_HILL: {
      note: 'from the road: walls and towers on a hill, a path that climbs to the gate',
      params: { place: 'ROAD', tower: 21, trees: 0.6, light: 'GOLDEN' },
      basics: { size: 64 },
    },
    RUIN: {
      note: 'long abandoned: broken walls and arches, fallen columns, birches, moss and high grass',
      params: {
        ruin: 0.6,
        roofs: false,
        banners: 0,
        torches: false,
        yard: 0,
        trees: 0.9,
        grass: 0.4,
        mountains: 0.25,
      },
      basics: { age: 0.95, mist: 0.3 },
    },
    GREAT_HALL: {
      note: 'the hall: two rows of columns, tall windows with shafts of light, long tables, the throne',
      params: { place: 'HALL', banners: 0.9 },
      basics: { size: 28 },
    },
  },
  basics: { size: 44, season: 'SUMMER', density: 1, age: 0.4, mist: 0.12 },
  size: [22, 120],
  params,
  plan: (b, p) => (p.place === 'HALL' ? hall(b, p) : plan(b, p)),
});

interface Params {
  light: SetLight;
  place: 'COURT' | 'ROAD' | 'HALL';
  walls: number;
  towers: number;
  tower: number;
  roofs: boolean;
  ruin: number;
  hill: number;
  banners: number;
  torches: boolean;
  yard: number;
  trees: number;
  grass: number;
  mountains: number;
  clouds: number;
}

const DEVICES = ['STAR', 'CROWN', 'WAVES', 'TREE'] as const;

function colors(b: SetBasics, p: Params): Palette {
  const own: Palette = {
    ...seasonColors(b.season),
    stone: '#c2b8a4',
    stone_b: '#8c8271',
    stone_c: '#d6cbb4',
    roof_b: '#5f7690',
    path: b.season === 'WINTER' ? '#d3d9de' : '#a68b62',
    moss: '#8b9f5c',
  };
  if (b.season === 'SUMMER')
    Object.assign(own, {
      ground: '#86a24a',
      ground_b: '#9ba953',
      grass: '#a5c55a',
      far: '#7d9aa4',
      far_b: '#9ab4c2',
    });
  return hourColors(p.light, own, b.season === 'WINTER');
}

function plan(b: SetBasics, p: Params): SetPlan {
  const winter = b.season === 'WINTER';
  const palette = makePalette(colors(b, p), b.palette);
  const lit = isDark(p.light);
  const snow = winter ? 0.8 : 0;
  const moss = r2(clampNum(0.05 + 0.3 * b.age * b.age + 0.15 * p.ruin, 0, 0.5));
  const seed = b.seed;
  const road = p.place === 'ROAD';
  const hx = b.size / 2;
  const hy = b.size * 0.62;
  const k = b.size / 44;
  const s = new Planner(seed).rng(0x6361).chance(0.5) ? 1 : -1;
  // the court: its middle and half its size
  const C: Vec2 = road ? [-s * 0.12 * hx, hy * 0.62 + 12] : [0, 0];
  const cx = road ? 15 : Math.max(11, hx * 0.8);
  const cy = road ? 12 : Math.max(11.5, hy * 0.74);
  const up = road ? p.hill : 0;
  const site: Site = new Site({
    seed,
    half: [hx, hy],
    reach: b.size * 3.6,
    cell: b.size / 96,
    land: (x, y) => {
      const n = site.noise;
      const e = Math.max(Math.abs(x - C[0]) / (cx + 3), Math.abs(y - C[1]) / (cy + 3));
      const r = Math.hypot((x - C[0]) / (cx * 1.25), (y - C[1]) / (cy * 1.25));
      const hill = up * smoothstep(2.5, 0.95, r + 0.1 * n.fractal(x / 16, y / 16, 6, { octaves: 2 }));
      const out = smoothstep(1.02, 2.2, e);
      return (
        hill +
        (road ? 1 : out) * 1.4 * n.fractal(x / 26, y / 26, 0.4, { octaves: 2 }) -
        (road ? 0 : 5 * smoothstep(1.15, 2.6, e)) +
        out * 6 * n.fractal(x / 80, y / 80, 2, { octaves: 2 }) +
        (0.05 + 0.18 * p.ruin) * n.fractal(x / 3, y / 3, 5, { octaves: 2 })
      );
    },
  });
  const pl = new Planner(seed, site);
  const rng = pl.rng(0x6363);
  const eye = eyeOver(pl);

  // ------------------------------------------------------------ level ground for what is built
  const level = road ? up + 0.3 : 0.12;
  const keep = { w: road ? 13 : Math.min(17, Math.max(9, cx * 0.86)), d: 9, h: Math.max(6, p.walls * 1.55) };
  const kx = C[0] + s * cx * 0.16;
  const keepAt: Vec2 = [kx, C[1] + cy - keep.d / 2 - 0.6];
  site.addPad({
    at: C,
    half: [cx + (road ? 3.6 : 1.4), cy + (road ? 4.4 : 1.4)],
    yaw: 0,
    round: false,
    shoulder: road ? 6 : 4,
    z: level,
  });
  const gateW = 8;
  const gateX = C[0] - s * cx * (road ? 0.05 : 0.32);
  const gateAt: Vec2 = [gateX, C[1] - cy];
  const door: Vec2 = [keepAt[0], keepAt[1] - keep.d / 2 - 2.8];

  // ------------------------------------------------------------ the way to the great door
  const inner: Vec2[] = [
    [gateX, gateAt[1] + 0.5],
    [gateX + s * 0.4, C[1] - cy * 0.55],
    [door[0] - s * 1.6, Math.min(C[1] + cy * 0.05, door[1] - 3)],
    door,
  ];
  const outer: Vec2[] = road
    ? [
        [s * 0.5 * hx, -hy * 1.8],
        [s * 0.36 * hx, -hy * 1.05],
        [-s * 0.18 * hx, -hy * 0.62],
        [-s * 0.3 * hx, -hy * 0.2],
        [s * 0.3 * hx, hy * 0.12],
        [gateX + s * 5, gateAt[1] - 7],
        [gateX, gateAt[1] - 2.6],
      ]
    : [
        [gateX - s * 6, gateAt[1] - 40],
        [gateX - s * 2, gateAt[1] - 14],
        [gateX, gateAt[1] - 2.6],
      ];
  const line = smoothLine([...outer, ...inner], 0.7);
  const width = road ? 2.2 : 2.4;
  site.addWay({ key: 'path', kind: 'path', points: line, width }, { depth: 0.04, shoulder: 0.9, ease: 5 });

  // ------------------------------------------------------------ places and views
  const at = (t: number): Vec2 => lineAt(line, t).p;
  const T = (q: Vec2): number => nearLine(line, q[0], q[1]).t;
  const ruined = p.ruin > 0.15;
  pl.mark('great_door', door[0], door[1] - 0.2, {
    radius: 1.1,
    note: ruined ? 'before what is left of the main building' : 'before the stairs to the great door',
  });
  if (road) {
    const g = lineAt(line, T([gateX, gateAt[1] - 5]));
    pl.mark('gate', g.p[0], g.p[1], { radius: 1.2, note: 'before the gate' });
    const r = lineAt(line, T([-s * 0.26 * hx, -hy * 0.42]));
    pl.mark('path', r.p[0], r.p[1], {
      radius: 1,
      yaw: facing([0, 0], [-r.dir[0], -r.dir[1]]),
      note: 'on the road, the castle behind',
    });
    pl.mark('meadow', r.p[0] + s * 5, r.p[1] + 2, { radius: 1.4, note: 'in the grass beside the road' });
    const w: Vec2 = [s * 0.12 * hx, -hy * 0.98];
    pl.camera('wide', eye(w, 1.7), [C[0], C[1], level + p.tower * 0.28], {
      shot: 'WIDE',
      lens: 30,
      note: 'the castle on its hill, the road that climbs to it',
      free: 0.5,
    });
    const m: Vec2 = [r.p[0] - s * 3, r.p[1] - 5.6];
    pl.camera('medium', eye(m, 0.9), [r.p[0], r.p[1], site.height(r.p[0], r.p[1]) + 2.3], {
      shot: 'MEDIUM',
      lens: 27,
      note: 'somebody on the road, the castle behind',
      free: 0.8,
      reach: 1.5,
    });
    const l: Vec2 = [gateX + s * 1.6, gateAt[1] - 8.5];
    pl.camera('low', eye(l, 0.45), [gateX - s * 3.4, gateAt[1], level + p.walls * 1.35], {
      shot: 'LOW',
      lens: 18,
      note: 'up at the gate and its towers',
      free: 0.5,
    });
    pl.camera('gate_view', eye([gateX + s * 1.2, gateAt[1] - 12], 1.65), [gateX, gateAt[1], level + 2.2], {
      shot: 'MEDIUM',
      lens: 35,
      note: 'somebody before the gate',
      free: 0.7,
    });
    pl.camera('reverse', eye([gateX - s * 2.6, gateAt[1] - 3.4], 1.8), [0, -hy, site.height(0, -hy) + 1], {
      shot: 'REVERSE',
      lens: 30,
      note: 'from the gate down over the land',
      free: 0.5,
      reach: 0.6,
    });
    pl.camera('high', eye([s * 0.9 * hx, -hy * 0.7], 13 * k), [C[0], C[1] - 3, level + 2], {
      shot: 'HIGH',
      lens: 32,
      note: 'from the air, over the road to the walls',
      free: 0.3,
      reach: 0.5,
    });
  } else {
    const m = at(T([gateX, C[1] - cy * 0.1]));
    pl.mark('court', m[0] - s * 0.4, m[1], { radius: 1.5, note: 'in the middle of the court' });
    pl.mark('gate', gateX, gateAt[1] + 4.2, { radius: 1.1, yaw: Math.PI, note: 'just inside the gate' });
    const w: Vec2 = [gateX - s * 2.8, gateAt[1] + 3.6];
    pl.camera('wide', eye(w, 1.75), [keepAt[0] - s * 0.6, keepAt[1], keep.h * 0.52], {
      shot: 'WIDE',
      lens: 24,
      note: 'over the court to the main building and the great tower',
      free: 0.42,
      reach: 0.9,
    });
    pl.camera('medium', eye([m[0] - s * 3.2, m[1] - 5.2], 1.5), [m[0] - s * 0.4, m[1], level + 1.3], {
      shot: 'MEDIUM',
      lens: 42,
      note: 'somebody in the court, the main building behind',
      free: 0.8,
      reach: 1.3,
    });
    pl.camera(
      'low',
      eye([door[0] + s * 4.6, door[1] - 6.4], 0.4),
      [keepAt[0] - s * 1.4, keepAt[1], keep.h * 0.75],
      {
        shot: 'LOW',
        lens: 22,
        note: 'from the paving up the front of the main building',
        free: 0.5,
        reach: 0.9,
      },
    );
    pl.camera('reverse', eye([door[0] - s * 2.8, door[1] + 0.7], 2), [gateX, gateAt[1], 2.6], {
      shot: 'REVERSE',
      lens: 26,
      note: 'from the great door back to the gate',
      free: 0.45,
      reach: 0.9,
    });
    pl.camera(
      'high',
      [C[0] + s * cx * 0.78, C[1] - cy * 0.8, level + p.walls + 3.4],
      [C[0] - s * 2, C[1] + cy * 0.25, 1],
      { shot: 'HIGH', lens: 26, note: 'down from the wall into the court', free: 0.2, reach: 0.3 },
    );
  }

  // ------------------------------------------------------------ walls and towers
  const R = 2.7;
  const wallH = p.walls;
  const corners: Vec2[] = [
    [C[0] - cx, C[1] - cy],
    [C[0] + cx, C[1] - cy],
    [C[0] + cx, C[1] + cy],
    [C[0] - cx, C[1] + cy],
  ];
  const wall = (a: Vec2, e: Vec2, key: string): void => {
    const l = dist(a, e);
    const n = Math.max(1, Math.ceil(l / 11));
    // the outside lies to the right of the way from a to e
    const yaw = Math.atan2(e[1] - a[1], e[0] - a[0]);
    for (let i = 0; i < n; i++) {
      const t = (i + 0.5) / n;
      const q: Vec2 = [a[0] + (e[0] - a[0]) * t, a[1] + (e[1] - a[1]) * t];
      const length = r2(l / n + 0.02);
      pl.put(
        key,
        'castle_wall',
        {
          length,
          height: wallH,
          thickness: 1.5,
          slits: true,
          ruin: ruined ? r2(clampNum(p.ruin * rng.range(0.7, 1.25), 0.2, 1)) : 0,
          moss,
          snow,
          seed: 1 + ((i + key.length) % 5),
        },
        q[0],
        q[1],
        {
          label: 'Castle Wall',
          layer: 'structures',
          z: level - 0.03,
          yaw,
          solid: { half: [length / 2, 0.95] },
          height: wallH,
        },
      );
    }
  };
  // from the gate to the corners, then round
  wall([corners[0][0], corners[0][1]], [gateX - gateW / 2, gateAt[1]], 'front_wall');
  wall([gateX + gateW / 2, gateAt[1]], corners[1], 'front_wall');
  wall(corners[1], corners[2], 'side_wall');
  wall(corners[2], corners[3], 'back_wall');
  wall(corners[3], corners[0], 'side_wall');
  pl.put(
    'gatehouse',
    'gatehouse',
    {
      width: gateW,
      height: wallH + 2.6,
      open: 1,
      flag: p.banners > 0.3 && !ruined,
      lit,
      moss,
      snow,
      seed: 2,
    },
    gateAt[0],
    gateAt[1],
    {
      layer: 'structures',
      label: 'Gatehouse',
      z: level - 0.03,
    },
  );
  for (const q of [-1, 1])
    site.addSolid({
      key: 'gatehouse',
      at: [gateX + q * (gateW / 2 - 1), gateAt[1]],
      half: [1.1, 2.4],
      yaw: 0,
      round: false,
      height: 8,
    });
  corners.slice(0, Math.min(4, p.towers)).forEach((_, i) => {
    const q = corners[[2, 3, 0, 1][i]];
    const broken = ruined ? r2(clampNum(p.ruin * [0.55, 1.1, 0.9, 1.2][i], 0.12, 1)) : 0;
    pl.put(
      'tower',
      'castle_tower',
      {
        radius: R,
        height: r2(wallH + 3.4),
        roof: p.roofs ? 'CONE' : 'OPEN',
        door: false,
        flag: p.banners > 0.2,
        lit,
        ruin: broken,
        moss,
        snow,
        seed: 1 + i,
      },
      q[0],
      q[1],
      {
        label: 'Tower',
        layer: 'structures',
        z: level - 0.05,
        yaw: facing(q, C),
        solid: R + 0.4,
        height: wallH + 4,
      },
    );
  });

  // ------------------------------------------------------------ the main building or its remains
  const bannerAt: [Vec2, number, number][] = [];
  if (!ruined) {
    pl.put(
      'keep',
      'keep',
      {
        width: r2(keep.w),
        depth: keep.d,
        height: r2(keep.h),
        flag: p.banners > 0.2,
        lit,
        moss,
        snow,
        seed: 1,
      },
      keepAt[0],
      keepAt[1],
      {
        label: 'Main Building',
        layer: 'structures',
        z: level - 0.03,
        solid: { half: [keep.w / 2 + 0.9, keep.d / 2 + 1.8] },
        height: keep.h,
      },
    );
    const g: Vec2 = [kx - s * (keep.w / 2 + 2.6), keepAt[1] + 0.8];
    pl.put(
      'great_tower',
      'castle_tower',
      {
        radius: 3.2,
        height: r2(Math.max(p.tower, keep.h + 2)),
        roof: p.roofs ? 'CONE' : 'OPEN',
        door: true,
        flag: p.banners > 0,
        lit,
        moss,
        snow,
        seed: 6,
      },
      g[0],
      g[1],
      {
        label: 'Great Tower',
        layer: 'structures',
        z: level - 0.05,
        solid: 3.7,
        height: p.tower,
      },
    );
    if (p.banners > 0.05) {
      // on the piers of its front, from the door outwards
      const bays = keepBays(keep.w);
      const step = keep.w / bays;
      const n = Math.round((bays + 1) * p.banners);
      for (let i = 0; i < n; i++) {
        const u = (i % 2 ? 1 : -1) * (Math.floor(i / 2) + 0.5) * step;
        if (Math.abs(u) < keep.w / 2 + 0.1)
          bannerAt.push([[keepAt[0] + u, keepAt[1] - keep.d / 2 - 0.77], level + keep.h * 0.58, 0]);
      }
    }
  } else {
    // a row of arches, columns that stand or lie, a figure of stone
    const n = Math.max(2, Math.floor(keep.w / 4.2));
    for (let i = 0; i < n; i++) {
      const x = keepAt[0] + (i - (n - 1) / 2) * 4.3;
      pl.put(
        'arch',
        'arch',
        {
          width: 3,
          height: r2(keep.h * 0.62),
          broken: i % 3 === 1 ? r2(p.ruin * 0.75) : i % 3 === 2 ? 0.45 : 0,
          moss,
          seed: 1 + i,
        },
        x,
        keepAt[1] + 1,
        {
          label: 'Arch',
          layer: 'structures',
          foot: 0.5,
          yaw: rng.spread(0.03),
        },
      );
      for (const q of [-1, 1])
        site.addSolid({
          key: 'arch',
          at: [x + q * 1.8, keepAt[1] + 1],
          half: [0.6, 0.6],
          yaw: 0,
          round: false,
          height: 5,
        });
    }
    for (let i = 0; i < 6; i++) {
      const c: Vec2 = [keepAt[0] + (i < 3 ? -1 : 1) * (2.8 + (i % 3) * 0.1), keepAt[1] - 1.5 - (i % 3) * 3.1];
      const r = 0.38;
      if (!site.free(c[0], c[1], 0.7, 2)) continue;
      pl.put(
        'column',
        'column',
        {
          height: r2(keep.h * 0.55),
          radius: r,
          broken: i === 1 ? 0 : r2(clampNum(p.ruin * rng.range(0.5, 1.4), 0.15, 0.85)),
          moss,
          seed: 1 + i,
        },
        c[0],
        c[1],
        { label: 'Column', layer: 'structures', foot: 0.3, solid: 0.6, height: 2 },
      );
    }
    const q: Vec2 = [C[0] + s * cx * 0.55, C[1] - cy * 0.12];
    pl.put('statue', 'statue', { height: 3, hold: 'SWORD', broken: p.ruin > 0.5, seed: 1 }, q[0], q[1], {
      yaw: -s * 0.7,
      foot: 0.4,
      solid: 0.9,
      height: 3,
    });
    pl.mark('statue', q[0] - s * 1.9, q[1] - 1.2, { radius: 0.8, note: 'beside the figure of stone' });
  }
  bannerAt.forEach(([q, z, yaw], i) =>
    pl.put(
      'banner',
      'banner',
      { width: 0.95, length: r2(Math.min(4.2, keep.h * 0.4)), device: DEVICES[seed % 4] },
      q[0],
      q[1],
      { label: 'Banner', layer: 'dressing', z, yaw, tokens: i % 2 ? { cloth: 'cloth_c' } : undefined },
    ),
  );

  // ------------------------------------------------------------ light by fire
  const fires: Vec3[] = [];
  if (p.torches) {
    const spots: [Vec2, number][] = ruined
      ? []
      : [
          [[keepAt[0] - 1.7, keepAt[1] - keep.d / 2 - 0.06], 0],
          [[keepAt[0] + 1.7, keepAt[1] - keep.d / 2 - 0.06], 0],
          [[gateX - 2.6, gateAt[1] + (road ? -2.26 : 2.26)], road ? 0 : Math.PI],
          [[gateX + 2.6, gateAt[1] + (road ? -2.26 : 2.26)], road ? 0 : Math.PI],
        ];
    for (const [q, yaw] of spots) {
      pl.put('torch', 'torch', { lit }, q[0], q[1], { label: 'Torch', z: level + 2.5, yaw });
      fires.push([q[0] + Math.sin(yaw) * 0.35, q[1] - Math.cos(yaw) * 0.35, level + 2.95]);
    }
    const bowls: Vec2[] = road
      ? [
          [gateX - 3.4, gateAt[1] - 4.2],
          [gateX + 3.4, gateAt[1] - 4.2],
        ]
      : [
          [door[0] - 3.2, door[1] - 0.6],
          [door[0] + 3.2, door[1] - 0.6],
          [gateX + s * 4.6, gateAt[1] + 5],
        ];
    for (const q of bowls) {
      if (!site.free(q[0], q[1], 0.5, 1.2, { way: 0.3 })) continue;
      pl.put('brazier', 'brazier', { height: 0.95, lit }, q[0], q[1], {
        label: 'Fire Basket',
        solid: 0.5,
        height: 1.3,
      });
      fires.push([q[0], q[1], pl.ground(q[0], q[1]) + 1.45]);
    }
  }
  if (lit)
    fires.forEach((q) =>
      pl.lamp({
        key: 'fire_light',
        label: 'Fire Light',
        at: q,
        energy: 260,
        color: '#ff9d4a',
        size: 0.18,
        night: true,
      }),
    );

  // ------------------------------------------------------------ what stands in the court
  const place = (
    key: string,
    model: string,
    params: Record<string, unknown>,
    q: Vec2,
    r: number,
    h: number,
    o: { yaw?: number; label?: string; way?: number } = {},
  ): boolean => {
    if (!site.free(q[0], q[1], r, h, { way: o.way ?? 0.25, gap: 0.15 })) return false;
    pl.put(key, model, params, q[0], q[1], {
      yaw: o.yaw,
      label: o.label,
      solid: r,
      height: h,
      foot: Math.min(0.4, r * 0.5),
    });
    return true;
  };
  if (!road) {
    const W: Vec2 = [C[0] - s * cx * 0.42, C[1] + cy * 0.16];
    if (place('well', 'well', { roof: !ruined, seed: 1 }, W, 1.35, 2.6))
      pl.mark('well', W[0] + s * 1.2, W[1] - 1.75, { radius: 0.8, note: 'at the well' });
  }
  if (!ruined && !road) {
    // sheds of timber against the walls of the sides
    const sheds = Math.round(4 * p.yard);
    for (let i = 0; i < sheds; i++) {
      const q = i % 2 ? s : -s;
      const at2: Vec2 = [C[0] + q * (cx - 2.15), C[1] + cy * [0.05, -0.42, -0.55, 0.2][i]];
      const w = [6, 5, 4.4, 5.4][i];
      if (!site.free(at2[0] - q * 0.6, at2[1], 0.5, 2.6, { way: 1.6, views: false })) continue;
      pl.put(
        'shed',
        'lean_to',
        { width: w, depth: 2.6, hold: (['HAY', 'STALL', 'BARRELS', 'WOOD'] as const)[i], snow, seed: 1 + i },
        at2[0],
        at2[1],
        {
          label: 'Shed',
          layer: 'structures',
          yaw: (-q * Math.PI) / 2,
          foot: 1,
          solid: { half: [w / 2, 1.5] },
          height: 2.7,
        },
      );
    }
    // the way from the gate is paved
    const from = T([gateX, gateAt[1] + 0.4]);
    pl.cobbles({
      key: 'paving',
      label: 'Cobbles',
      line,
      width,
      from,
      to: 1,
      disc: null,
      snow: winter,
      wear: b.age,
    });
    if (p.trees > 0.2) {
      const q: Vec2 = [C[0] + s * cx * 0.5, C[1] + cy * 0.02];
      if (site.free(q[0], q[1], 0.8, 6, { way: 0.6, crown: 0.4 }))
        pl.put(
          'court_tree',
          'broadleaf',
          { height: 6.5, radius: 2.5, leaves: winter ? 0 : 1, seed: 2 },
          q[0],
          q[1],
          { label: 'Tree in the Court', foot: 0.3, sink: 0.05, solid: 0.8, height: 6 },
        );
    }
  }
  if (p.yard > 0 && !ruined) {
    const inside = (u: number, v: number): Vec2 => [C[0] + u * (cx - 2.6), C[1] + v * (cy - 2.6)];
    const items: [string, string, Record<string, unknown>, Vec2, number, number, number][] = [
      [
        'stall',
        'market_stall',
        { goods: 'FRUIT', width: 2.6, seed: 1 },
        inside(s * 0.93, -0.15),
        1.7,
        2.4,
        (-s * Math.PI) / 2,
      ],
      ['cart', 'cart', { load: 'HAY', seed: 1 }, inside(-s * 0.86, -0.34), 1.6, 1.6, s * 1.2],
      ['hay', 'hay', { form: 'STACK', size: 1.8, seed: 1 }, inside(-s * 0.95, 0.02), 1.3, 1.8, 0.4],
      ['barrels', 'barrel', { height: 0.95, seed: 1 }, inside(s * 0.97, 0.24), 0.45, 1, 0.3],
      ['barrels', 'barrel', { height: 0.8, seed: 2 }, inside(s * 0.93, 0.31), 0.45, 1, 1.3],
      ['crate', 'crate', { size: [0.8, 0.6, 0.6], seed: 1 }, inside(s * 0.95, 0.4), 0.55, 0.8, 0.2],
      [
        'stall',
        'market_stall',
        { goods: 'POTTERY', width: 2.4, seed: 2 },
        inside(s * 0.93, -0.5),
        1.6,
        2.4,
        (-s * Math.PI) / 2,
      ],
      ['sacks', 'sacks', { count: 4, seed: 1 }, inside(-s * 0.78, -0.62), 0.8, 0.8, 0.9],
      ['woodpile', 'log', { length: 2.4, radius: 0.24, seed: 1 }, inside(-s * 0.95, 0.42), 1.1, 0.5, 1.4],
      ['bench', 'bench', { width: 1.6, seed: 1 }, inside(s * 0.55, 0.42), 0.9, 0.9, -s * 0.5],
    ];
    items
      .slice(0, Math.round(items.length * clampNum(p.yard * 1.25, 0, 1)))
      .forEach(([key, model, params, q, r, h, yaw]) => {
        const def = Object.fromEntries(Object.entries(params));
        place(key, model, def, q, r, h, { yaw });
      });
  }
  // trees: a few in the court of a ruin, more before the walls
  const birch = (h: number, v: number) => ({
    model: 'birch',
    params: { height: h, radius: r2(h * 0.2), leaves: winter ? 0 : 1, seed: 3 + v },
  });
  const leafy = (h: number, v: number) => ({
    model: 'broadleaf',
    params: { height: h, radius: r2(h * 0.32), leaves: winter ? 0 : 1, detail: 1, seed: 1 + v },
  });
  const grow = site.strew({
    salt: 77,
    half: [hx * 0.98, hy * 0.98],
    spacing: road ? 8 : 6,
    density: (x, y) => {
      const e = Math.max(Math.abs(x - C[0]) / cx, Math.abs(y - C[1]) / cy);
      if (e > 0.82 && e < 1.22) return 0;
      return e < 0.82 ? (ruined ? 0.5 * p.trees : 0) : 0.75 * p.trees;
    },
    accept: (x, y) => site.free(x, y, 0.9, 7, { way: 1, crown: 1.7 }),
    max: Math.round(24 * p.trees),
  });
  grow.forEach((q, i) => {
    const h = [7, 5.5, 8.5, 6.5][i % 4];
    const t = i % 3 === 0 || ruined ? birch(h, i % 3) : leafy(h, i % 3);
    pl.put('tree', t.model, t.params, q[0], q[1], {
      label: 'Tree',
      yaw: rng.range(0, 6),
      foot: 0.3,
      sink: 0.06,
      solid: 0.5,
      height: h,
      tokens: i % 2 ? { leaf: 'leaf_b' } : undefined,
    });
  });
  if (ruined || road) {
    const lumps = site.strew({
      salt: 78,
      half: [hx * 0.95, hy * 0.95],
      spacing: 3.6,
      density: (x, y) =>
        ruined
          ? 0.25 +
            0.5 * p.ruin * smoothstep(0.55, 0.95, Math.max(Math.abs(x - C[0]) / cx, Math.abs(y - C[1]) / cy))
          : 0.16,
      accept: (x, y) => site.free(x, y, 0.8, 0.8, { way: 0.3, gap: 0.2 }),
      max: ruined ? 22 : 9,
    });
    lumps.forEach((q, i) => {
      const size = [0.9, 1.4, 1.9][i % 3];
      pl.put(
        'rocks',
        'rock_group',
        {
          size,
          cuts: ruined ? 1 : 0.4,
          moss: winter ? 0 : r2(0.15 + 0.5 * b.age),
          snow: winter ? 0.7 : 0,
          seed: 1 + (i % 4),
          detail: 1,
        },
        q[0],
        q[1],
        {
          label: ruined ? 'Fallen Stones' : 'Rocks',
          yaw: rng.range(0, 6),
          foot: size * 0.4,
          sink: 0.08,
          solid: size * 0.5,
          height: size * 0.5,
          tokens: ruined ? { rock: 'stone' } : undefined,
        },
      );
    });
  }

  // ------------------------------------------------------------ the land about it
  const inCourt = (x: number, y: number): number =>
    Math.max(Math.abs(x - C[0]) / cx, Math.abs(y - C[1]) / cy);
  const fir = (h: number, v: number) => ({
    model: 'conifer',
    params: { height: h, radius: r2(h * 0.24), snow: winter ? 0.6 : 0, detail: 2, seed: 1 + v },
  });
  const far = (h: number, v: number) => ({
    model: 'broadleaf',
    params: { height: h, radius: r2(h * 0.4), leaves: winter ? 0 : 1, detail: 2, seed: 1 + v },
  });
  woods(pl, {
    key: 'woods',
    label: 'Woods',
    salt: 74,
    half: [hx * 3.4, hy * 3.4],
    spacing: 4.4,
    max: 520,
    size: 1.1,
    where: (x, y) => {
      if (inCourt(x, y) < 1.35) return 0;
      const open =
        road && y < C[1] + 6 && y > -hy * 2 ? Math.exp(-(((x - C[0] * 0.5) / (hx * 0.75)) ** 2)) : 0;
      return 0.75 * smoothstep(0.5, 0.75, site.patch(x, y, 30 * k, 21)) * (1 - open);
    },
    trees: winter ? [fir(9, 0), fir(7, 1)] : [fir(9, 0), far(7, 1), fir(11, 2), far(8, 0)],
    layer: 'backdrop',
  });
  if (p.mountains > 0.05)
    mountains(pl, {
      key: 'mountains',
      label: 'Mountains',
      salt: 65,
      from: b.size * 3,
      to: b.size * 7.5,
      arc: [0, 1.7],
      height: b.size * (0.6 + 1.7 * p.mountains),
      peak: s * 0.55,
      snow: winter ? 0.05 : 0.62,
      sharp: 0.75,
      wood: 'far',
      mesh: [130, 16],
    });
  pl.ridge({
    key: 'hills',
    label: 'Hills',
    token: 'far',
    distance: b.size * 3.2,
    depth: b.size * 1.5,
    height: 16,
    wave: 90,
    sharp: 0.1,
    salt: 61,
  });
  pl.ridge({
    key: 'far_hills',
    label: 'Far Hills',
    token: 'far_b',
    distance: b.size * 5.4,
    depth: b.size * 2,
    height: 30,
    wave: 170,
    sharp: 0.3,
    salt: 62,
  });

  const pathNear = (x: number, y: number) => site.toWay(x, y, ['path']);
  // trodden ground where people live
  const trodden = (x: number, y: number): number =>
    ruined ? 0 : smoothstep(1.02, 0.8, inCourt(x, y)) * (road ? 0.6 : 0.4 + 0.75 * site.patch(x, y, 6, 16));
  if (!winter)
    grassland(pl, {
      height: p.grass,
      density: b.density * (ruined ? 1 : 0.8),
      flowers: (b.season === 'AUTUMN' ? 0.1 : 0.4) * (ruined ? 1.2 : 0.8),
      seeds: 0.4,
      lush: (x, y) => clampNum((0.9 - 1.15 * trodden(x, y)) * smoothstep(0, 0.8, pathNear(x, y)), 0, 1),
      forms: [
        { form: 'DAISY', label: 'Daisies' },
        { form: 'BELL', token: 'petal_c', label: 'Bellflowers' },
      ],
    });
  const world = openSky(pl, b, {
    light: p.light,
    s,
    clouds: p.clouds,
    ground: '#8b8a63',
    high: 64,
    low: road ? 112 : 62,
    elevation: p.light === 'DAY' ? 46 : undefined,
  });
  const paints: GroundPaint[] = [
    { token: 'ground', mask: () => 1 },
    { token: 'ground_b', mask: (x, y) => 0.8 * smoothstep(0.42, 0.72, site.patch(x, y, 12 * k, 2)) },
    { token: 'path', mask: (x, y) => (winter ? 0.6 : 0.9) * clampNum(trodden(x, y), 0, 1) },
    {
      token: 'path',
      mask: (x, y) =>
        0.95 *
        (1 - smoothstep(-0.25, 0.4, pathNear(x, y) + 0.5 * (site.patch(x, y, 1.6, 4) - 0.5))) *
        (ruined ? 0.55 : 1),
    },
    {
      token: 'stone_b',
      mask: (x, y) => (ruined ? 0.3 : 0) * smoothstep(0.6, 0.75, site.patch(x, y, 2.5, 19)),
    },
  ];
  palette.ground = linearHex(pl.addGround(palette, paints, footShade(site)));
  return finish(pl, b, { ...p }, palette, [2 * hx, 2 * hy], world);
}

// ---------------------------------------------------------------- the hall

function hall(b: SetBasics, p: Params): SetPlan {
  const palette = makePalette({ ...colors(b, p), floor: '#b7a78e', floor_b: '#93846e' }, b.palette);
  const pl = new Planner(b.seed);
  const lit = isDark(p.light);
  const s = pl.rng(0x6861).chance(0.5) ? 1 : -1;
  const hx = clampNum(b.size * 0.3, 6.6, 15);
  const hy = b.size / 2;
  const colH = clampNum(p.tower / 3, 4, 9);
  const H = colH + 3.2;
  const aisle = hx * 0.58;
  const rng = pl.rng(0x6862);
  const thick = 0.7;

  // ------------------------------------------------------------ floor, dais, walls with tall windows
  const floor = new Shape();
  const step = 1.15;
  const [nx, ny] = [Math.round((2 * hx) / step), Math.round((2 * hy) / step)];
  for (let j = 0; j < ny; j++)
    for (let i = 0; i < nx; i++) {
      const [x0, x1] = [-hx + (2 * hx * i) / nx, -hx + (2 * hx * (i + 1)) / nx];
      const [y0, y1] = [-hy + (2 * hy * j) / ny, -hy + (2 * hy * (j + 1)) / ny];
      const g = 0.012;
      floor.tint(rng.range(0.78, 1));
      floor.face(
        [
          floor.vert([x0 + g, y0 + g, 0]),
          floor.vert([x1 - g, y0 + g, 0]),
          floor.vert([x1 - g, y1 - g, 0]),
          floor.vert([x0 + g, y1 - g, 0]),
        ],
        (i + j) % 2,
      );
    }
  floor.tint(0.5);
  floor.face(
    [
      floor.vert([-hx, -hy, -0.012]),
      floor.vert([hx, -hy, -0.012]),
      floor.vert([hx, hy, -0.012]),
      floor.vert([-hx, hy, -0.012]),
    ],
    1,
  );
  floor.tint(1);
  pl.shape({ key: 'floor', label: 'Floor', layer: 'ground', shape: floor, slots: ['floor', 'floor_b'] });
  const dais = new Shape();
  const dw = Math.min(aisle * 0.92, 4.4);
  for (let i = 0; i < 3; i++)
    addBevelBox(
      dais,
      [-dw + i * 0.35, hy - 4.6 + i * 0.4, i * 0.17],
      [dw - i * 0.35, hy, (i + 1) * 0.17],
      0.02,
      { mat: 0 },
    );
  // a carpet from the front up to the throne
  dais.tint(0.92);
  addBevelBox(dais, [-0.95, -hy, 0], [0.95, hy - 4.6, 0.02], 0.005, { mat: 1 });
  for (let i = 0; i < 3; i++)
    addBevelBox(
      dais,
      [-0.95, hy - 4.62 + i * 0.4, i * 0.17],
      [0.95, i < 2 ? hy - 4.2 + i * 0.4 : hy - 0.6, (i + 1) * 0.17 + 0.02],
      0.005,
      { mat: 1 },
    );
  dais.tint(1);
  for (const q of [-1, 1])
    addBevelBox(dais, [q * 0.86 - 0.05, -hy, 0], [q * 0.86 + 0.05, hy - 4.6, 0.026], 0.005, { mat: 2 });
  pl.shape({ key: 'dais', label: 'Dais', layer: 'ground', shape: dais, slots: ['stone_c', 'cloth', 'sign'] });

  const bays = Math.max(3, Math.round((2 * hy) / 4.4));
  const bay = (2 * hy) / bays;
  const win = { w: Math.min(1.5, bay * 0.36), h: H * 0.5, z: 1.9 };
  const shell = new Shape();
  /** One side of the hall in blocks of stone, with a pointed window in every bay. */
  const side = (w: number, n: number, windows: boolean): number => {
    const start = shell.vertexCount;
    const cell = w / n;
    const line = archLine(win.w, win.h, 0.7, 6);
    const spring = win.h - (win.w / 2) * 1.5;
    // wall as strips between the windows, each window a hole with its jambs
    for (let i = 0; i < n; i++) {
      const m = -w / 2 + (i + 0.5) * cell;
      const blocks = (x0: number, x1: number, z0: number, z1: number) => {
        const rows = Math.max(1, Math.round((z1 - z0) / 0.5));
        const cols = Math.max(1, Math.round((x1 - x0) / 0.95));
        // no light comes through the joints
        shell.tint(0.55);
        shell.face(
          [
            shell.vert([x0 - 0.02, 0.01, z0 - 0.02]),
            shell.vert([x1 + 0.02, 0.01, z0 - 0.02]),
            shell.vert([x1 + 0.02, 0.01, z1 + 0.02]),
            shell.vert([x0 - 0.02, 0.01, z1 + 0.02]),
          ],
          0,
        );
        for (let r = 0; r < rows; r++)
          for (let c = 0; c < cols; c++) {
            const [a, e] = [x0 + ((x1 - x0) * c) / cols, x0 + ((x1 - x0) * (c + 1)) / cols];
            const [f, h] = [z0 + ((z1 - z0) * r) / rows, z0 + ((z1 - z0) * (r + 1)) / rows];
            const d = 0.012 * rng.next();
            shell.tint(rng.range(0.82, 1) * (0.8 + 0.2 * smoothstep(0, 1.6, h)));
            shell.face(
              [
                shell.vert([a, -d, f]),
                shell.vert([e, -d, f]),
                shell.vert([e, -d, h]),
                shell.vert([a, -d, h]),
              ],
              0,
            );
          }
      };
      if (!windows) {
        blocks(m - cell / 2, m + cell / 2, 0, H);
        continue;
      }
      blocks(m - cell / 2, m + cell / 2, 0, win.z);
      blocks(m - cell / 2, m - win.w / 2, win.z, win.z + win.h);
      blocks(m + win.w / 2, m + cell / 2, win.z, win.z + win.h);
      blocks(m - cell / 2, m + cell / 2, win.z + win.h, H);
      // the wall over the curve of the arch, and the deep jambs
      const k = line.length;
      for (let q = 1; q < k; q++) {
        const [a, e] = [line[q], line[(q + 1) % k]];
        shell.tint(0.96);
        const v = (x: number, y: number, z: number) => shell.vert([m + x, y, win.z + z]);
        shell.face([v(a[0], 0, a[1]), v(a[0], thick, a[1]), v(e[0], thick, e[1]), v(e[0], 0, e[1])], 1);
        if (Math.max(a[1], e[1]) > spring + 1e-3 && q > 1 && q < k - 1) {
          shell.tint(0.92);
          shell.face(
            [v(e[0], 0, e[1]), v(a[0], 0, a[1]), v(a[0], 0, win.h), v(e[0], 0, win.h)].slice(0, 4),
            0,
          );
        }
      }
      shell.tint(0.96);
      const v = (x: number, y: number, z: number) => shell.vert([m + x, y, win.z + z]);
      shell.face(
        [v(-win.w / 2, 0, 0), v(win.w / 2, 0, 0), v(win.w / 2, thick, 0), v(-win.w / 2, thick, 0)],
        1,
      );
      // bars of stone and lead
      addBevelBox(
        shell,
        [m - 0.04, thick * 0.55, win.z],
        [m + 0.04, thick * 0.7, win.z + win.h * 0.98],
        0.01,
        { mat: 1 },
      );
      for (const z of [0.3, 0.6])
        addBevelBox(
          shell,
          [m - win.w / 2, thick * 0.58, win.z + win.h * z],
          [m + win.w / 2, thick * 0.68, win.z + win.h * z + 0.06],
          0.01,
          { mat: 1 },
        );
      addBevelBox(
        shell,
        [m - win.w / 2 - 0.15, -0.12, win.z - 0.16],
        [m + win.w / 2 + 0.15, 0.02, win.z],
        0.02,
        { mat: 1 },
      );
    }
    shell.tint(1);
    addBevelBox(shell, [-w / 2, -0.1, 0], [w / 2, 0.02, 0.5], 0.03, { mat: 1 });
    addBevelBox(shell, [-w / 2, -0.12, H - 0.3], [w / 2, 0.02, H], 0.03, { mat: 1 });
    return start;
  };
  // faces of the walls look into the hall: a wall seen from −Y stands at +Y
  shell.place(side(2 * hx, 1, false), [0, hy, 0], 0);
  const back = shell.vertexCount;
  // a round window over the throne
  const rose = 1.7;
  for (let i = 0; i < 24; i++) {
    const [a, e] = [(i / 24) * Math.PI * 2, ((i + 1) / 24) * Math.PI * 2];
    const v = (t: number, r: number, y: number) =>
      shell.vert([Math.cos(t) * r, hy + y, H * 0.68 + Math.sin(t) * r]);
    shell.tint(i % 2 ? 0.88 : 1);
    shell.face(
      [v(e, rose, -0.12), v(a, rose, -0.12), v(a, rose + 0.32, -0.12), v(e, rose + 0.32, -0.12)].reverse(),
      1,
    );
    shell.face([v(a, rose, -0.12), v(e, rose, -0.12), v(e, rose, 0), v(a, rose, 0)], 1);
    shell.tint(0.7 + (0.3 * ((i * 5) % 7)) / 7);
    shell.face(
      [v(a, 0.28, -0.03), v(e, 0.28, -0.03), v(e, rose, -0.03), v(a, rose, -0.03)].reverse(),
      3 + (Math.floor(i / 2) % 3),
    );
    if (i % 2 === 0)
      addBeam(
        shell,
        [Math.cos(a) * 0.25, hy - 0.06, H * 0.68 + Math.sin(a) * 0.25],
        [Math.cos(a) * rose, hy - 0.06, H * 0.68 + Math.sin(a) * rose],
        0.06,
        0.06,
        { mat: 1 },
      );
  }
  shell.paint(back, () => 1);
  shell.place(side(2 * hy, bays, true), [hx, 0, 0], -Math.PI / 2);
  shell.place(side(2 * hy, bays, true), [-hx, 0, 0], Math.PI / 2);
  // the side towards the audience: seen from inside only
  const front = new Shape();
  {
    const w = 2.6;
    const h = 3.6;
    const quad = (x0: number, x1: number, z0: number, z1: number, k: number) => {
      front.tint(k);
      front.face(
        [
          front.vert([x1, -hy, z0]),
          front.vert([x0, -hy, z0]),
          front.vert([x0, -hy, z1]),
          front.vert([x1, -hy, z1]),
        ],
        0,
      );
    };
    for (let z = 0; z < H; z += 0.5)
      for (let x = -hx; x < hx - 0.1; x += 1)
        quad(
          x,
          Math.min(hx, x + 1),
          z,
          Math.min(H, z + 0.5),
          rng.range(0.82, 1) * (0.8 + 0.2 * smoothstep(0, 1.6, z)),
        );
    front.tint(1);
    front.tint(0.9);
    front.face(
      [front.vert([hx, -hy, H]), front.vert([-hx, -hy, H]), front.vert([0, -hy, H + hx * 0.62 + 0.2])],
      0,
    );
    const door = (k: number, y: number, mat: number) => {
      const line = archLine(w * k, h * (1 + (k - 1) * 0.6), 0.6, 8).map(([x, z]) =>
        front.vert([x, -hy + y, z]),
      );
      front.face(line.reverse(), mat);
    };
    door(1.24, 0.03, 1);
    front.tint(0.85);
    door(1, 0.05, 2);
    front.tint(0.5);
    for (let i = 0; i <= 8; i++)
      addBevelBox(
        front,
        [-w / 2 + (w * i) / 8 - 0.012, -hy + 0.05, 0],
        [-w / 2 + (w * i) / 8 + 0.012, -hy + 0.065, h * 0.66],
        0.004,
        { mat: 2 },
      );
    front.tint(1);
  }
  pl.shape({
    key: 'front_wall',
    label: 'Front Wall',
    shape: front,
    slots: ['stone', 'stone_c', 'timber'],
    one_sided: true,
  });
  pl.shape({
    key: 'hall_walls',
    label: 'Hall Walls',
    shape: shell,
    slots: ['stone', 'stone_c', 'pane', 'sky_pane', 'fabric_b', 'cloth_c'],
  });

  // ------------------------------------------------------------ roof of beams
  const roof = new Shape();
  const ridge = H + hx * 0.62;
  for (let i = 0; i <= bays; i++) {
    const y = clampNum(-hy + i * bay, -hy + 0.16, hy - 0.16);
    addBeam(roof, [-hx, y, H], [hx, y, H], 0.24, 0.32, { mat: 0 });
    for (const q of [-1, 1]) {
      addBeam(roof, [q * hx, y, H], [0, y, ridge], 0.24, 0.28, { mat: 0 });
      addBeam(roof, [q * hx * 0.5, y, H], [q * hx * 0.5, y, H + (ridge - H) * 0.5], 0.18, 0.18, { mat: 0 });
      addBeam(roof, [q * aisle, y, colH + 0.2], [q * (aisle - 1.5), y, H], 0.2, 0.22, { mat: 0 });
    }
  }
  for (const q of [-1, 1])
    for (let j = 0; j < 7; j++) {
      const [t0, t1] = [j / 7, (j + 1) / 7];
      const v = (t: number, y: number) => roof.vert([q * hx * (1 - t), y, H + 0.2 + (ridge - H) * t]);
      roof.tint(0.72 + (0.2 * ((j * 3) % 4)) / 4);
      const f = [v(t0, -hy), v(t0, hy), v(t1, hy), v(t1, -hy)];
      roof.face(q > 0 ? f.reverse() : f, 1);
    }
  roof.tint(1);
  addPanel(
    roof,
    [
      [-hx, H],
      [hx, H],
      [0, ridge + 0.2],
    ],
    hy,
    hy + 0.1,
    { mat: 2 },
  );
  pl.shape({ key: 'hall_roof', label: 'Roof Beams', shape: roof, slots: ['timber', 'plank', 'stone'] });

  // ------------------------------------------------------------ columns, throne, tables
  for (let i = 1; i < bays; i++)
    for (const q of [-1, 1])
      pl.put(
        'column',
        'column',
        { height: r2(colH + 0.2), radius: 0.36, moss: 0, seed: 1 + (i % 3) },
        q * aisle,
        -hy + i * bay,
        { label: 'Column', layer: 'structures' },
      );
  const throne = pl.put('throne', 'throne', { height: 2.5 }, 0, hy - 1.9, { layer: 'dressing', z: 0.51 });
  const ty = -hy * 0.08;
  const long = clampNum(Math.min(hy * 0.85, 2 * (hy - 8.9 - ty)), 2.4, 9);
  const tx = aisle * 0.52 + 0.55;
  for (const q of [-1, 1]) {
    if (b.density < 0.25) continue;
    const parts = Math.max(1, Math.round(long / 2.4));
    for (let i = 0; i < parts; i++) {
      const y = ty + (i - (parts - 1) / 2) * 2.42;
      pl.put('table', 'table', { width: 2.4, depth: 0.85, height: 0.76, seed: 1 }, q * tx, y, {
        label: 'Table',
        yaw: Math.PI / 2,
      });
      for (const w of [-1, 1])
        pl.put('bench', 'bench', { width: 2, back: false, seed: 1 + i }, q * tx + w * 0.82, y, {
          label: 'Bench',
          yaw: (w * Math.PI) / 2,
        });
      if (b.density >= 0.5) {
        pl.put('cup', 'tableware', { item: 'CANDLE' }, q * tx, y + 0.3, {
          label: 'Candle',
          z: 0.76,
        });
        pl.put('cup', 'tableware', { item: 'CUP' }, q * tx - 0.12, y - 0.5, { label: 'Cup', z: 0.76 });
        pl.put('cup', 'tableware', { item: 'BREAD_BOARD' }, q * tx + 0.1, y + 0.8, {
          label: 'Bread',
          z: 0.76,
        });
      }
    }
  }
  const fires: Vec3[] = [];
  if (p.torches) {
    for (let i = 1; i < bays; i += 1)
      for (const q of [-1, 1]) {
        const y = -hy + i * bay;
        pl.put('torch', 'torch', { lit: true }, q * (hx - 0.02), y, {
          label: 'Torch',
          z: 2.4,
          yaw: (-q * Math.PI) / 2,
        });
        fires.push([q * (hx - 0.4), y, 2.95]);
      }
    for (const q of [-1, 1]) {
      pl.put('brazier', 'brazier', { height: 1, lit: true }, q * (dw + 0.7), hy - 3.6, {
        label: 'Fire Basket',
      });
      fires.push([q * (dw + 0.7), hy - 3.6, 1.6]);
    }
  }
  if (p.banners > 0.05)
    for (let i = 1; i < bays; i++)
      for (const q of [-1, 1]) {
        if ((i * 7) % 10 > p.banners * 10) continue;
        // on the side of the column that faces the middle
        pl.put(
          'banner',
          'banner',
          { width: 0.85, length: r2(colH * 0.52), device: DEVICES[b.seed % 4] },
          q * (aisle - 0.36),
          -hy + i * bay,
          {
            label: 'Banner',
            z: colH - 0.7,
            yaw: (-q * Math.PI) / 2,
            tokens: q > 0 ? { cloth: 'cloth_c' } : undefined,
          },
        );
      }
  if (p.banners > 0.5)
    for (const q of [-1, 1])
      pl.put('banner', 'banner', { width: 1.4, length: r2(H * 0.55), device: 'CROWN' }, q * 2.6, hy - 0.03, {
        label: 'Banner',
        z: H * 0.86,
      });

  // ------------------------------------------------------------ light
  const flames = lit ? 150 : 70;
  fires
    .sort((a, c) => c[1] - a[1])
    .slice(0, 8)
    .forEach((q) =>
      pl.lamp({ key: 'fire_light', label: 'Fire Light', at: q, energy: flames, color: '#ffa050', size: 0.2 }),
    );
  pl.lamp({
    key: 'hall_light',
    label: 'Light of the Hall',
    type: 'AREA',
    at: [0, -hy * 0.2, H - 0.4],
    energy: lit ? 90 : 420,
    color: lit ? '#ffb877' : '#ffe9cb',
    size: hx,
    shadow: false,
  });
  // shafts from the windows at the side of the sun
  if (!lit) {
    const shafts = new Shape();
    const dir: Vec3 = [-s * 0.72, -0.12, -0.66];
    for (let i = 0; i < bays; i++) {
      const y = -hy + (i + 0.5) * bay;
      const line = archLine(win.w * 0.86, win.h * 0.96, 0.7, 4);
      const reach = (win.z + win.h * 0.4) / 0.66;
      const from: number[] = [];
      const to: number[] = [];
      for (const [u, v] of line) {
        shafts.fade(0.85);
        from.push(shafts.vert([s * (hx - 0.05), y + u, win.z + v]));
        shafts.fade(0);
        to.push(
          shafts.vert([s * (hx - 0.05) + dir[0] * reach, y + u + dir[1] * reach, win.z + v + dir[2] * reach]),
        );
      }
      for (let q = 0; q < line.length; q++) {
        const e = (q + 1) % line.length;
        shafts.face([from[q], from[e], to[e], to[q]], 0, true);
      }
    }
    pl.shape({
      key: 'light_shafts',
      label: 'Light Shafts',
      layer: 'dressing',
      shape: shafts,
      slots: ['shaft'],
    });
  }

  // ------------------------------------------------------------ places and views
  pl.placesOf(throne);
  pl.mark('dais', -s * 1.7, hy - 2.6, { z: 0.51, radius: 0.7, note: 'beside the throne' });
  pl.mark('carpet', 0, hy * 0.18, { z: 0.02, radius: 1, note: 'on the carpet, in the middle of the hall' });
  pl.mark('entrance', 0, -hy * 0.72, {
    z: 0.02,
    radius: 1,
    yaw: Math.PI,
    note: 'at the entrance, looking to the throne',
  });
  pl.mark('column', s * (aisle + 0.95), -hy + bay * Math.max(1, Math.floor(bays / 2)), {
    radius: 0.5,
    yaw: -s * 1.2,
    note: 'behind a column, in the aisle',
  });
  if (b.density >= 0.25)
    for (const q of [-1, 1])
      pl.mark(q < 0 ? 'table_left' : 'table_right', q * tx - q * 0.82, ty, {
        z: 0.46,
        radius: 0,
        yaw: (q * Math.PI) / 2,
        note: 'on the bench at the long table (seat 0.46 m)',
      });
  pl.camera('wide', [0, -hy + 0.5, 2.1], [0, hy, H * 0.42], {
    shot: 'WIDE',
    lens: 21,
    note: 'down the hall to the throne',
  });
  pl.camera('medium', [s * 1.6, hy * 0.18 - 5.2, 1.55], [0, hy * 0.18, 1.3], {
    shot: 'MEDIUM',
    lens: 42,
    note: 'somebody on the carpet, the throne behind',
  });
  pl.camera('low', [-s * 1.5, hy - 7.6, 0.45], [0, hy - 1.6, 2.4], {
    shot: 'LOW',
    lens: 26,
    note: 'up at the throne from the foot of the dais',
  });
  pl.camera('reverse', [s * 1.2, hy - 1, 2.4], [0, -hy, 1.4], {
    shot: 'REVERSE',
    lens: 24,
    note: 'from the throne down the hall',
  });
  pl.camera('high', [-s * aisle * 0.3, -hy + bay * 0.55, H - 0.5], [s * 0.6, hy * 0.45, 0.6], {
    shot: 'HIGH',
    lens: 24,
    note: 'from under the beams',
  });
  const world = placeLight(p.light, {
    side: s * 78,
    mist: 0,
    elevation: lit ? undefined : 42,
    change: { ambient: lit ? 0.42 : 0.6 },
  });
  return finish(pl, b, { ...p }, palette, [2 * hx, 2 * hy], world);
}
