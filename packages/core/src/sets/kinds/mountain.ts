import { namePart } from '../views';
import type { Vec2, Vec3 } from '../../math/types';
import { clampNum, smoothstep } from '../../generate/builder';
import { choice, flag, metres, share } from '../props/define';
import { linearHex, makePalette, mixHex, type Palette } from '../palette';
import { Planner, daylight, facing, mistDensity } from '../planner';
import { Site, dist, lineAt, lineLength, nearLine, smoothLine, type GroundPaint } from '../site';
import type { SetPlan, SetWay } from '../types';
import { finish, r2, seasonColors, setKind, type SetBasics } from './define';
import { clouds, fence, footShade, grassland, lake, mountains, shore, woods } from './land';

/*
 * MOUNTAIN_VALLEY: the floor of a valley between wooded slopes, high peaks behind. A river winds
 * through it and a path crosses it on a bridge, or a lake lies in it with a landing stage and a boat.
 */

const params = {
  water: choice(['RIVER', 'LAKE', 'NONE'] as const, 'RIVER', 'What lies in the valley'),
  river: metres(1.5, 14, 5, 'Width of the river'),
  lake: metres(6, 40, 17, 'Radius of the lake'),
  bridge: choice(['STONE', 'WOOD', 'NONE'] as const, 'STONE', 'How the path crosses the river'),
  path: metres(0, 4, 1.7, 'Width of the path; 0: none'),
  slopes: share(0.5, 'How high and steep the sides of the valley rise'),
  peaks: metres(20, 220, 92, 'Height of the mountains behind'),
  snow_line: share(0.55, 'Snow lies above this share of the height'),
  cabin: flag(true, 'A log cabin on the meadow'),
  woods: share(0.6, 'How thick conifers stand on the slopes'),
  boulders: share(0.5, 'How many boulders lie about'),
  flowers: share(0.35, 'How many flowers grow on the meadow'),
  clouds: share(0.4, 'How many clouds stand in the sky'),
  evening: flag(false, 'Low, golden sun and light in the windows'),
};

export const MOUNTAIN_VALLEY = setKind({
  id: 'MOUNTAIN_VALLEY',
  name: 'Mountain Valley',
  description:
    'The floor of a valley between wooded slopes under snowy peaks: a river with a bridge or a lake with ' +
    'a boat, a path, a log cabin, boulders and alpine flowers',
  variants: {
    RIVER: { note: 'a river winds through the meadow, a path crosses it on an old stone bridge' },
    LAKE: {
      note: 'a still lake with a landing stage and a rowing boat, a cabin at its shore',
      params: { water: 'LAKE', woods: 0.8, flowers: 0.2 },
    },
    HIGH_PASS: {
      note: 'high up in the autumn: rock, boulders, dry grass, a plank bridge over a stream',
      basics: { season: 'AUTUMN' },
      params: {
        river: 3,
        bridge: 'WOOD',
        path: 1.2,
        slopes: 0.9,
        peaks: 120,
        snow_line: 0.42,
        cabin: false,
        woods: 0.12,
        boulders: 1,
        flowers: 0.1,
      },
    },
  },
  basics: { size: 90, season: 'SUMMER', density: 1, age: 0.5, mist: 0.2 },
  size: [50, 200],
  params,
  plan: (b, p) => plan(b, p),
});

interface Params {
  water: 'RIVER' | 'LAKE' | 'NONE';
  river: number;
  lake: number;
  bridge: 'STONE' | 'WOOD' | 'NONE';
  path: number;
  slopes: number;
  peaks: number;
  snow_line: number;
  cabin: boolean;
  woods: number;
  boulders: number;
  flowers: number;
  clouds: number;
  evening: boolean;
}

function colors(b: SetBasics): Palette {
  const own: Palette = {
    ...seasonColors(b.season),
    path: b.season === 'WINTER' ? '#d3d9de' : '#b9a27e',
    far: '#6f8ea3',
    far_b: '#93b2c8',
    cliff: b.season === 'AUTUMN' ? '#857a70' : '#6f7079',
  };
  if (b.season === 'SUMMER')
    Object.assign(own, {
      ground: '#76994a',
      ground_b: '#93a050',
      grass: '#a2c55a',
      needle: '#557d4c',
      needle_b: '#476e4c',
      petal_b: '#f7c23e',
      petal_c: '#8d7fe0',
      water: '#3f8a94',
    });
  if (b.season === 'SPRING') Object.assign(own, { ground: '#7ba444', ground_b: '#93ae4e', water: '#3f8f96' });
  if (b.season === 'AUTUMN')
    Object.assign(own, { ground: '#a3904f', ground_b: '#b98a45', water: '#41727a', needle: '#6b8048' });
  return own;
}

function plan(b: SetBasics, p: Params): SetPlan {
  const winter = b.season === 'WINTER';
  const palette = makePalette(colors(b), b.palette);
  const hx = b.size / 2;
  const hy = b.size * 0.6;
  const k = b.size / 90;
  const seed = b.seed;
  const pre = new Planner(seed);
  const s = pre.rng(0x6d76).chance(0.5) ? 1 : -1;
  const river = p.water === 'RIVER';
  const lakeR = p.water === 'LAKE' ? Math.min(p.lake, hx * 0.62) : 0;

  /** The land: a floor that bends, sides that rise in steps of rock and meadow. */
  const middle = (y: number): number =>
    s * hx * 0.26 * Math.sin((y / hy) * 1.15 + 0.3) * smoothstep(0, hy, Math.abs(y));
  const side = (site: Site, x: number, y: number): number => {
    const wide =
      hx *
      (0.72 +
        0.12 * site.noise.fractal(x / (30 * k), y / (30 * k), 3, { octaves: 2 }) +
        0.25 * smoothstep(0.6, 2, -y / hy));
    return Math.max(0, Math.abs(x - middle(y)) - wide);
  };
  const high = b.size * (0.12 + 0.36 * p.slopes);
  const land = (site: Site, x: number, y: number): number => {
    const n = site.noise;
    const e = side(site, x, y);
    const f = e / (hx * 0.95);
    const rough = n.fractal(x / (21 * k), y / (21 * k), 1.5, { octaves: 4 });
    const crag = (1 - Math.abs(n.fractal(x / (26 * k), y / (26 * k), 6.5, { octaves: 3 })) * 2.2) * 0.4;
    // ledges and gullies: what is steep breaks into steps
    const ledge =
      f > 0
        ? smoothstep(0.05, 0.5, f) *
          (0.6 + 2.4 * p.slopes) *
          k *
          (Math.abs(n.fractal(x / (9 * k), y / (9 * k), 11, { octaves: 2 })) * 2.2 - 0.5)
        : 0;
    const up =
      high * smoothstep(0, 1.5, f) * (1 + 0.42 * rough + crag * p.slopes) +
      2.2 * k * smoothstep(0, 0.3, f) +
      ledge;
    const back = 0.045 * Math.max(0, y - 0.4 * hy);
    return (
      up +
      back +
      (0.75 * k + 0.4) * n.fractal(x / (17 * k), y / (17 * k), 0.4, { octaves: 2 }) +
      0.05 * n.fractal(x / 2.6, y / 2.6, 5, { octaves: 2 })
    );
  };
  const site: Site = new Site({
    seed,
    half: [hx, hy],
    reach: b.size * 2.3,
    cell: b.size / 104,
    land: (x, y) => land(site, x, y),
  });
  const pl = new Planner(seed, site);
  const rng = pl.rng(0x6d77);
  const eye = (q: Readonly<Vec2>, h: number): Vec3 => [q[0], q[1], site.height(q[0], q[1]) + h];

  // ------------------------------------------------------------ the bones
  const B: Vec2 = [-s * 0.06 * hx, -0.12 * hy];
  const K: Vec2 =
    lakeR > 0 ? [s * (0.12 * hx + lakeR * 0.62), 0.1 * hy + lakeR * 1.12] : [s * 0.44 * hx, 0.4 * hy];
  const L: Vec2 = [-s * 0.1 * hx, 0.1 * hy];
  const cabin = { width: 6.2, depth: 4.8, porch: 1.7 };
  const cabinYaw = lakeR > 0 ? facing(K, L) * 0.6 : -s * 0.42;
  const front = (d: number, x = 0): Vec2 => [
    K[0] + Math.sin(cabinYaw) * d + Math.cos(cabinYaw) * x,
    K[1] - Math.cos(cabinYaw) * d + Math.sin(cabinYaw) * x,
  ];

  let course: Vec2[] = [];
  if (river)
    course = smoothLine(
      [
        [s * 0.35 * hx, 3 * hy],
        [s * 0.05 * hx, 2 * hy],
        [s * 0.2 * hx, 1.2 * hy],
        [-s * 0.3 * hx, 0.62 * hy],
        [-s * 0.16 * hx, 0.2 * hy],
        B,
        [s * 0.2 * hx, -0.42 * hy],
        [s * 0.02 * hx, -0.8 * hy],
        [s * 0.3 * hx, -1.25 * hy],
        [s * 0.1 * hx, -2.4 * hy],
      ],
      1.1,
    );
  let cross = river ? nearLine(course, B[0], B[1]).t : 0;
  const flow = river ? lineAt(course, cross).dir : ([0, 1] as Vec2);
  // the path meets the river at a right angle
  const over: Vec2 = flow[1] * s >= 0 ? [flow[1], -flow[0]] : [-flow[1], flow[0]];
  const bridged = river && p.path > 0 && p.bridge !== 'NONE';
  const span = p.river + (p.bridge === 'STONE' ? 5.5 : 3.4);
  const off = span / 2 + 1.6;
  const goal: Vec2 = p.cabin ? front(cabin.depth / 2 + cabin.porch + 1.1) : [K[0], K[1]];
  let line: Vec2[] = [];
  if (p.path > 0) {
    const way: Vec2[] = river
      ? [
          [-s * 0.62 * hx, -2 * hy],
          [-s * 0.52 * hx, -1.2 * hy],
          [-s * 0.44 * hx, -0.62 * hy],
          [B[0] - over[0] * (off + 5 * k), B[1] - over[1] * (off + 5 * k)],
          [B[0] - over[0] * off * 0.6, B[1] - over[1] * off * 0.6],
          [B[0] + over[0] * off * 0.6, B[1] + over[1] * off * 0.6],
          [B[0] + over[0] * (off + 4 * k), B[1] + over[1] * (off + 4 * k)],
          [goal[0] + (p.cabin ? 0.2 : 0), goal[1] - 4 * k],
          goal,
        ]
      : lakeR > 0
        ? [
            [s * 0.2 * hx, -2 * hy],
            [s * 0.42 * hx, -1.2 * hy],
            [L[0] + s * (lakeR * 0.72 + 2), L[1] - lakeR * 1.05 - 3],
            [L[0] + s * (lakeR + 3.4), L[1] - lakeR * 0.25],
            [L[0] + s * (lakeR + 2.6), L[1] + lakeR * 0.45],
            goal,
          ]
        : [
            [-s * 0.5 * hx, -2 * hy],
            [-s * 0.35 * hx, -1.1 * hy],
            [-s * 0.1 * hx, -0.5 * hy],
            [s * 0.2 * hx, -0.1 * hy],
            goal,
          ];
    if (!p.cabin) way.push([K[0] + s * 0.05 * hx, hy], [s * 0.3 * hx, 2.4 * hy]);
    line = smoothLine(way, 0.8);
  }
  if (p.cabin)
    site.addPad({
      at: K,
      half: [cabin.width / 2 + 0.9, cabin.depth / 2 + cabin.porch + 0.9],
      yaw: cabinYaw,
      round: false,
      shoulder: 5,
    });
  if (bridged) site.addPad({ at: B, half: [span / 2 + 1.4, 0], yaw: 0, round: true, shoulder: 9 * k });
  const wavy = lakeR * 0.16;
  const water = lakeR > 0 ? site.height(L[0], L[1]) - 0.25 : 0;
  if (lakeR > 0) {
    site.addPad({
      at: L,
      half: [lakeR + 1.6, 0],
      yaw: 0,
      round: true,
      shoulder: 8 * k,
      z: water + 0.24,
      wavy,
    });
    site.addPad({
      at: L,
      half: [lakeR * 0.78, 0],
      yaw: 0,
      round: true,
      shoulder: lakeR * 0.22 + 0.5,
      z: water - 1.6,
      wavy,
    });
  }
  if (p.path > 0)
    site.addWay({ key: 'path', kind: 'path', points: line, width: p.path } satisfies SetWay, {
      depth: 0.07,
      shoulder: 0.9,
    });
  const riverWay: SetWay = { key: 'river', kind: 'river', points: course, width: p.river };
  const bed = river ? site.addWay(riverWay, { depth: 0.95, shoulder: 1.9, fall: true, ease: 9 }) : null;
  // the river may have been turned round to run downhill
  if (river) cross = nearLine(course, B[0], B[1]).t;
  const level = (t: number): number => (bed ? site.bedHeight(bed, t) - 0.42 : 0);
  const wet = (x: number, y: number): number =>
    river ? site.toWay(x, y, ['river']) : lakeR > 0 ? dist([x, y], L) - lakeR + wavy * site.waves(x, y) : 99;
  const pathNear = (x: number, y: number): number => (p.path > 0 ? site.toWay(x, y, ['path']) : 99);

  // ------------------------------------------------------------ what is built
  const yawOver = Math.atan2(over[1], over[0]);
  let deck = 0;
  if (bridged) {
    const at = lineAt(line, nearLine(line, B[0], B[1]).t).p;
    const ends = [-1, 1].map((q) =>
      site.height(at[0] + over[0] * q * span * 0.5, at[1] + over[1] * q * span * 0.5),
    );
    deck = Math.max(...ends) + 0.03;
    const stone = p.bridge === 'STONE';
    const wide = Math.max(stone ? 2.3 : 1.3, p.path + (stone ? 0.9 : 0.1));
    const rise = stone ? Math.min(1.5, 0.35 + p.river * 0.14) : 0;
    if (stone)
      pl.put(
        'bridge',
        'stone_bridge',
        {
          length: r2(span),
          width: r2(wide),
          span: r2(p.river + 0.9),
          rise: r2(rise),
          depth: r2(Math.max(1.9, deck - level(cross) + 0.9)),
          age: b.age,
          snow: winter ? 0.9 : 0,
          seed: rng.int(1, 9999),
        },
        at[0],
        at[1],
        { layer: 'structures', yaw: yawOver, z: deck },
      );
    else
      pl.put(
        'bridge',
        'footbridge',
        {
          length: r2(Math.min(16, span)),
          width: r2(wide),
          age: b.age,
          snow: winter ? 0.8 : 0,
          seed: rng.int(1, 9999),
        },
        at[0],
        at[1],
        { layer: 'structures', yaw: yawOver, z: deck },
      );
    for (const q of [-1, 1]) {
      const c: Vec2 = [at[0] - over[1] * q * wide * 0.5, at[1] + over[0] * q * wide * 0.5];
      site.addSolid({ key: 'bridge', at: c, half: [span / 2, 0.3], yaw: yawOver, round: false, height: 1 });
    }
    pl.mark('bridge', at[0], at[1], {
      radius: 0.7,
      z: deck + rise + (stone ? 0 : 0.02),
      note: 'on the middle of the bridge',
    });
  }
  if (p.cabin) {
    const home = pl.put(
      'cabin',
      'cabin',
      {
        width: cabin.width,
        depth: cabin.depth,
        porch: cabin.porch,
        snow: winter ? 0.8 : 0,
        age: b.age,
        lit: p.evening,
        seed: rng.int(1, 9999),
      },
      K[0],
      K[1],
      { layer: 'structures', yaw: cabinYaw, z: site.height(K[0], K[1]) },
    );
    namePart(pl, home, 'Cabin Window', ['glass', 'pane']);
    namePart(pl, home, 'Cabin Door', ['door']);
    site.addSolid({
      key: 'cabin',
      at: K,
      half: [cabin.width / 2 + 0.8, cabin.depth / 2 + cabin.porch],
      yaw: cabinYaw,
      round: false,
      height: 5,
    });
    pl.mark('door', goal[0], goal[1], { yaw: cabinYaw, radius: 0.9, note: 'before the steps of the cabin' });
  }
  if (lakeR > 0) {
    // the landing stage runs out over the water, the boat lies beside it
    const l = Math.min(6.5, lakeR * 0.5);
    const at: Vec2 = [L[0] + s * (lakeR + 0.9) * 0.94, L[1] + (lakeR + 0.9) * 0.34];
    const yaw = facing(at, L);
    const out: Vec2 = [Math.sin(yaw), -Math.cos(yaw)];
    pl.put('landing_stage', 'jetty', { length: r2(l), width: 1.5, depth: 2, seed: 3 }, at[0], at[1], {
      layer: 'structures',
      yaw,
      z: water + 0.42,
    });
    const end: Vec2 = [at[0] + out[0] * (l - 0.9), at[1] + out[1] * (l - 0.9)];
    pl.mark('landing_stage', end[0], end[1], {
      yaw,
      radius: 0.6,
      z: water + 0.42,
      note: 'at the end of the landing stage, over the water',
    });
    pl.put(
      'boat',
      'boat',
      { length: 3.8, seed: 2 },
      at[0] + out[0] * (l * 0.72) - out[1] * s * 1.75,
      at[1] + out[1] * (l * 0.72) + out[0] * s * 1.75,
      { yaw: yaw + 0.12, z: water - 0.2 },
    );
    lake(pl, { key: 'lake', label: 'Lake', at: L, half: [lakeR * 1.2, lakeR * 1.2], level: water });
  }
  if (river) pl.water({ key: 'river', label: 'River', way: riverWay, level, width: p.river + 1.7 });

  // ------------------------------------------------------------ places and views
  const M: Vec2 =
    lakeR > 0
      ? [L[0] + s * lakeR * 0.5, L[1] - lakeR - 4.2]
      : river
        ? [
            B[0] + over[0] * (off + 4 * k) - flow[0] * s * 5 * k * Math.sign(flow[1] * s || 1),
            B[1] - 4.5 * k + over[1] * (off + 4 * k),
          ]
        : [0, -0.1 * hy];
  pl.mark('meadow', M[0], M[1], {
    radius: 1.6,
    note: lakeR > 0 ? 'on the meadow before the lake' : 'on the meadow by the river',
  });
  if (p.path > 0) {
    const t = nearLine(line, B[0], B[1]).t * (river ? 0.72 : 0.6);
    const q = lineAt(line, lakeR > 0 ? 0.36 : t).p;
    pl.mark('path', q[0], q[1], {
      yaw: facing(q, lakeR > 0 ? K : B) + Math.PI,
      radius: 0.9,
      note: 'on the path in the front',
    });
  }
  const heroAim: Vec2 = lakeR > 0 ? L : B;
  const wideAt: Vec2 = lakeR > 0 ? [s * 0.16 * hx, L[1] - lakeR - 0.42 * hy] : [-s * 0.3 * hx, -0.86 * hy];
  const heroZ = site.height(heroAim[0], heroAim[1]);
  const back = eye(wideAt, 3.2);
  const lookWide: Vec3 =
    lakeR > 0
      ? [L[0] + s * 0.25 * lakeR, L[1] + lakeR, water + 5.5 * k]
      : [B[0] + s * 0.14 * hx, B[1] + 0.3 * hy, heroZ + 5.2 * k];
  pl.camera('wide', back, lookWide, {
    shot: 'WIDE',
    lens: 26,
    note:
      'the valley with its peaks, ' +
      (lakeR > 0 ? 'the lake in the middle' : 'river and bridge in the middle'),
    free: 0.6,
    reach: 0.9,
  });
  const stand: Vec3 = bridged
    ? [B[0], B[1], deck + 0.9]
    : lakeR > 0
      ? eye(M, 0)
      : eye(river ? M : [0, -0.1 * hy], 0);
  const mAt: Vec2 = bridged
    ? [
        B[0] + flow[0] * -Math.sign(flow[1] || 1) * 7.5 - over[0] * 2.8,
        B[1] - Math.abs(flow[1]) * 7.5 - over[1] * 2.8,
      ]
    : [stand[0] - s * 3.2, stand[1] - 6.4];
  pl.camera(
    'medium',
    [mAt[0], mAt[1], stand[2] + (bridged ? 1.9 : 1.55)],
    [stand[0], stand[1], stand[2] + 1.3],
    {
      shot: 'MEDIUM',
      lens: 42,
      note: bridged
        ? 'somebody on the bridge, the valley behind'
        : 'somebody on the meadow from the knees up',
      free: 0.8,
    },
  );
  const lowAt: Vec2 =
    lakeR > 0
      ? [L[0] - s * lakeR * 0.35, L[1] - lakeR - 1.2]
      : river
        ? (() => {
            const { p: q, dir } = lineAt(
              course,
              clampNum(cross + ((lineAt(course, 1).p[1] < 0 ? 1 : -1) * 13 * k) / lineLength(course), 0, 1),
            );
            // on the bank towards the audience
            const e = dir[0] > 0 ? 1 : -1;
            return [q[0] + dir[1] * e * (p.river / 2 + 0.5), q[1] - dir[0] * e * (p.river / 2 + 0.5)] as Vec2;
          })()
        : [-s * 6, -0.4 * hy];
  pl.camera(
    'low',
    eye(lowAt, 0.55),
    lakeR > 0 ? [K[0], K[1], water + 7 * k] : [B[0], B[1], heroZ + 4.6 * k],
    { shot: 'LOW', lens: 24, note: 'close over the water, the peaks tower behind', free: 0.55, reach: 0.9 },
  );
  const rAt: Vec2 = p.cabin ? front(cabin.depth / 2 + cabin.porch + 0.9, s * 2.6) : [K[0], K[1]];
  pl.camera(
    'reverse',
    eye(rAt, 1.75),
    lakeR > 0 ? [L[0], L[1] - lakeR * 0.5, water + 1] : [B[0], B[1] - 4, heroZ + 1.2],
    {
      shot: 'REVERSE',
      lens: 30,
      note: p.cabin ? 'from the cabin down the valley' : 'back down the valley',
      free: 0.55,
    },
  );
  pl.camera(
    'high',
    eye([-s * 0.72 * hx, -0.62 * hy], 15 * k),
    [heroAim[0] + s * 0.1 * hx, heroAim[1] + 0.1 * hy, heroZ + 1.5 * k],
    { shot: 'HIGH', lens: 28, note: 'from above, as a bird sees it', free: 0.35, reach: 0.8 },
  );

  // ------------------------------------------------------------ rocks
  const steep = (x: number, y: number): number => site.slope(x, y, 1.2);
  if (p.boulders > 0) {
    const big = site.strew({
      salt: 71,
      half: [hx * 1.1, hy * 1.1],
      spacing: 7.5 * k,
      density: (x, y) =>
        p.boulders *
        (0.2 + 0.75 * smoothstep(0.1, 0.5, steep(x, y)) + 0.35 * (1 - smoothstep(0.5, 5, wet(x, y)))),
      accept: (x, y) => wet(x, y) > 1.1 && site.free(x, y, 1.5, 2, { way: 0.5, gap: 0.5 }),
      max: Math.round(34 * p.boulders),
    });
    big.forEach((q, i) => {
      const size = r2([1.3, 2.3, 3.6, 1.7][i % 4] * (0.9 + 0.3 * k));
      const one = i % 3 === 2;
      pl.put(
        'boulders',
        one ? 'rock' : 'rock_group',
        one
          ? {
              size: [size, r2(size * 0.8), r2(size * 0.7)],
              cuts: 0.6,
              moss: winter ? 0 : r2(0.3 * b.age),
              snow: winter ? 0.7 : 0,
              seed: 1 + (i % 5),
            }
          : {
              size,
              cuts: 0.55,
              moss: winter ? 0 : r2(0.35 * b.age),
              snow: winter ? 0.7 : 0,
              seed: 1 + (i % 5),
              detail: 0,
            },
        q[0],
        q[1],
        {
          label: 'Boulders',
          yaw: rng.range(0, 6),
          foot: size * 0.42,
          sink: size * 0.05,
          solid: size * 0.52,
          height: size * 0.6,
        },
      );
    });
  }
  if (river) {
    // stones the water runs round
    const spots: number[] = [];
    for (let i = 0; i < 9; i++) spots.push(cross + (i - 3.5) * 0.028);
    spots.forEach((t, i) => {
      if (Math.abs(t - cross) < 0.018 || t < 0 || t > 1) return;
      const { p: q, dir } = lineAt(course, t);
      const u = rng.spread(p.river * 0.34);
      const size = r2(rng.range(0.5, 1.1) * Math.min(1.4, 0.5 + p.river * 0.13));
      pl.put(
        'river_stones',
        'rock_group',
        { size, cuts: 0.2, moss: winter ? 0 : 0.3, snow: winter ? 0.7 : 0, seed: 1 + (i % 5), detail: 1 },
        q[0] - dir[1] * u,
        q[1] + dir[0] * u,
        {
          label: 'River Stones',
          layer: 'dressing',
          yaw: rng.range(0, 6),
          foot: 0.3,
          sink: 0.02,
          solid: size * 0.5,
          height: 0.4,
        },
      );
    });
  }
  if (river || lakeR > 0)
    shore(pl, {
      edge: (x, y) => wet(x, y) - (river ? 0.1 : -0.2),
      mid: river ? [0, 0] : L,
      half: river ? [hx * 0.8, hy * 1.15] : [lakeR + 3, lakeR + 3],
      reeds: winter ? 0 : lakeR > 0 ? 0.8 : 0.3,
      stones: 0.9,
      winter,
    });
  if (p.path > 0 && p.cabin) {
    const from = front(cabin.depth / 2 + 1, -s * 5.5);
    fence(pl, {
      key: 'fence',
      label: 'Fence',
      line: smoothLine(
        [
          from,
          front(cabin.depth / 2 + 6.5, -s * 6.2),
          front(cabin.depth / 2 + 9, -s * 1.5),
          front(cabin.depth / 2 + 8, s * 4.5),
          front(cabin.depth / 2 - 1, s * 7),
        ],
        0.5,
      ),
      kind: 'RAIL',
      age: b.age,
      snow: winter ? 0.8 : 0,
      open: (x, y) => wet(x, y) > 0.8,
    });
  }

  // ------------------------------------------------------------ trees
  const snow = winter ? 0.65 : 0;
  const fir = (h: number, v: number, detail: number, token?: string) => ({
    model: 'conifer',
    params: {
      height: h,
      radius: r2(h * [0.21, 0.18, 0.24][v % 3]),
      crown: 0.12,
      snow,
      age: r2(0.2 + 0.4 * b.age),
      detail,
      seed: 1 + v,
    },
    tokens: token ? { needle: token } : undefined,
  });
  if (p.woods > 0) {
    const near = site.strew({
      salt: 74,
      half: [hx * 0.96, hy * 1.02],
      spacing: 5.2,
      density: (x, y) =>
        p.woods *
        clampNum(
          0.1 +
            1.1 * smoothstep(0, 5 * k, side(site, x, y)) +
            0.8 * smoothstep(0.62, 0.8, site.patch(x, y, 15 * k, 31)),
          0,
          1,
        ),
      accept: (x, y) =>
        wet(x, y) > 1.4 && steep(x, y) < 1 && site.free(x, y, 0.8, 9, { way: 2.2, gap: 0.9, crown: 1.9 }),
      max: Math.round(56 * p.woods * b.density),
    });
    near.forEach((q, i) => {
      const [h, v] = (
        [
          [9.5, 0],
          [7, 1],
          [12, 2],
          [4, 1],
        ] as const
      )[i % 4];
      const t = fir(h, v, 1, i % 3 === 1 ? 'needle_b' : undefined);
      pl.put('fir', t.model, t.params, q[0], q[1], {
        label: 'Fir',
        yaw: rng.range(0, 6),
        foot: 0.35,
        sink: 0.1,
        solid: 0.9,
        height: h,
        tokens: t.tokens,
        scale: r2(rng.range(0.9, 1.2)),
      });
    });
    woods(pl, {
      key: 'wood',
      label: 'Wood',
      salt: 75,
      half: [hx * 3.6, hy * 3.2],
      spacing: 3.6,
      max: Math.round(1500 * p.woods),
      size: 1.1,
      where: (x, y) => {
        const e = side(site, x, y) / hx;
        const z = site.height(x, y) / high;
        return (
          p.woods *
          smoothstep(0.02, 0.16, e) *
          (1 - smoothstep(0.75, 1.15, z)) *
          (1 - smoothstep(0.85, 1.25, steep(x, y))) *
          (0.25 + 0.9 * smoothstep(0.35, 0.6, site.patch(x, y, 24 * k, 33)))
        );
      },
      trees: [fir(9, 0, 2), fir(7, 1, 2, 'needle_b'), fir(11, 2, 2, 'needle_b'), fir(5, 1, 2)],
    });
  }

  // ------------------------------------------------------------ mountains and sky
  const towards = Math.atan2(lookWide[0] - back[0], lookWide[1] - back[1]);
  mountains(pl, {
    key: 'mountains',
    label: 'Mountains',
    salt: 61,
    from: b.size * 1.55,
    to: b.size * 4.4,
    arc: [0, Math.PI],
    height: p.peaks * k,
    peak: towards + s * 0.12,
    snow: winter ? 0.12 : p.snow_line,
    sharp: 0.72,
    wood: winter ? 'ground' : 'needle_b',
  });
  mountains(pl, {
    key: 'far_range',
    label: 'Far Range',
    salt: 62,
    from: b.size * 4.7,
    to: b.size * 9,
    arc: [Math.PI, Math.PI],
    height: p.peaks * k * 1.25,
    peak: Math.PI + 0.35,
    snow: winter ? 0.12 : p.snow_line * 0.9,
    sharp: 0.8,
    wood: 'far',
    mesh: [150, 9],
  });
  clouds(pl, { amount: p.clouds, distance: b.size * 4.1, arc: [towards, 1.9], salt: 63 });

  // ------------------------------------------------------------ grass and flowers
  const rocky = (x: number, y: number): number =>
    smoothstep(
      0.42,
      0.75,
      steep(x, y) +
        0.22 * (site.patch(x, y, 5, 12) - 0.5) +
        0.18 * p.slopes * (site.patch(x, y, 11, 14) - 0.4),
    );
  const lush = (x: number, y: number): number =>
    clampNum(
      (1 - 1.3 * rocky(x, y)) *
        (0.75 + 0.35 * (site.patch(x, y, 5, 10) - 0.5)) *
        smoothstep(0, 1.2, wet(x, y)),
      0,
      1,
    );
  if (!winter)
    grassland(pl, {
      height: b.season === 'AUTUMN' ? 0.26 : 0.24,
      density: b.density * (b.season === 'AUTUMN' ? 0.7 : 1),
      flowers: b.season === 'AUTUMN' ? p.flowers * 0.5 : p.flowers,
      seeds: b.season === 'AUTUMN' ? 0.9 : 0.25,
      lush,
      forms: [
        { form: 'DAISY', label: 'Daisies' },
        { form: 'POPPY', token: 'petal_b', label: 'Globe Flowers' },
        { form: 'BELL', token: 'petal_c', label: 'Bellflowers' },
      ],
    });

  // ------------------------------------------------------------ colours
  const paints: GroundPaint[] = [
    { token: 'ground', mask: () => 1 },
    { token: 'ground_b', mask: (x, y) => 0.8 * smoothstep(0.42, 0.7, site.patch(x, y, 17 * k, 2)) },
    {
      token: 'grass',
      mask: (x, y) => (winter ? 0.12 : 0.55) * smoothstep(0.45, 0.75, site.patch(x, y, 5, 3)),
    },
    { token: 'cliff', mask: rocky },
  ];
  if (p.path > 0)
    paints.push({
      token: 'path',
      mask: (x, y) =>
        (winter ? 0.75 : 0.95) *
        (1 - smoothstep(-0.25, 0.4, pathNear(x, y) + 0.5 * (site.patch(x, y, 1.6, 4) - 0.5))),
    });
  if (river || lakeR > 0)
    paints.push({
      token: 'stone_c',
      mask: (x, y) => 0.92 * (1 - smoothstep(0.2, 1.5, wet(x, y) + 0.9 * (site.patch(x, y, 2.2, 13) - 0.5))),
    });
  const feet = footShade(site);
  const base = pl.addGround(
    palette,
    paints,
    (x, y) => feet(x, y) * (1 - 0.4 * (1 - smoothstep(-1.2, 0.3, wet(x, y)))),
  );
  palette.ground = linearHex(base);
  return finish(pl, b, { ...p }, palette, [2 * hx, 2 * hy], lightOf(b, p, s));
}

function lightOf(b: SetBasics, p: Params, s: number): SetPlan['world'] {
  const mist = (mistDensity(b.mist) * 0.35 * 90) / b.size;
  const sky = (zenith: string, horizon: string) => ({
    zenith: mixHex(zenith, horizon, 0.5 * b.mist),
    horizon,
  });
  // from the side: one slope of the valley in the light, the other in blue shade, the peaks modelled
  const azimuth = s * 66;
  if (p.evening)
    return daylight({
      azimuth: 180 + s * 80,
      elevation: 17,
      ...sky('#2f6fd0', '#ffd2a2'),
      sun: '#ffae62',
      intensity: 12,
      ambient: 1.6,
      mist,
    });
  if (b.season === 'WINTER')
    return daylight({
      azimuth,
      elevation: 34,
      ...sky('#2472d8', '#c9e0f4'),
      sun: '#ffe2ba',
      intensity: 7,
      ambient: 1.5,
      mist,
      ground: '#c9d2da',
    });
  if (b.season === 'AUTUMN')
    return daylight({
      azimuth,
      elevation: 33,
      ...sky('#1f6cd8', '#d9e0e2'),
      sun: '#ffd69c',
      intensity: 9.5,
      ambient: 1.55,
      mist,
    });
  return daylight({
    azimuth,
    elevation: 44,
    ...sky('#1868dc', '#a8d4f5'),
    sun: '#fff0cc',
    intensity: 7.2,
    ambient: 1.4,
    mist,
    ground: '#8b9660',
  });
}
