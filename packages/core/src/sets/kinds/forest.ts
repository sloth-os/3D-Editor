import type { Vec2, Vec3 } from '../../math/types';
import { clampNum, smoothstep } from '../../generate/builder';
import { choice, flag, metres, share } from '../props/define';
import { linearHex, makePalette, mixHex, type Palette } from '../palette';
import { Planner, daylight, facing, mistDensity } from '../planner';
import { Site, dist, lineAt, nearLine, smoothLine, type GroundPaint } from '../site';
import type { SetPlan } from '../types';
import { finish, r2, seasonColors, setKind, type SetBasics } from './define';
import { clouds } from './land';

/*
 * FOREST: a clearing with a path that winds from the front to a cabin (or on into the trees), a stream
 * across it, trees in layers: a few big ones that frame the view, groups of big, medium and small ones,
 * the forest behind them in the mist.
 */

const TAU = Math.PI * 2;

type Wood = 'PINE' | 'BIRCH' | 'AUTUMN' | 'JUNGLE';

const WOODS = ['PINE', 'BIRCH', 'AUTUMN', 'JUNGLE'] as const;

const params = {
  path: metres(0, 4, 1.5, 'Width of the path; 0: none'),
  clearing: metres(0, 20, 5.5, 'Radius of the clearing; 0: none'),
  stream: metres(0, 6, 1.8, 'Width of the stream; 0: none'),
  cabin: flag(true, 'A log cabin at the end of the path'),
  relief: share(0.45, 'How hilly the ground is'),
  tree_height: metres(3, 30, 12, 'Height of the grown trees'),
  undergrowth: share(0.6, 'Ferns, bushes, grass and flowers'),
  rocks: share(0.4, 'Boulders and stones'),
  deadwood: share(0.4, 'Fallen logs, stumps, twigs'),
  lights_on: flag(true, 'Light in the windows of the cabin'),
  crossing: choice(['BRIDGE', 'STONES'] as const, 'BRIDGE', 'How the path crosses the stream'),
  clouds: share(0.35, 'How many clouds stand in the sky'),
};

export const FOREST = setKind({
  id: 'FOREST',
  name: 'Forest',
  description:
    'A forest with a clearing, a winding path, a stream and a cabin at the end of the path; trees in ' +
    'layers that fade into the mist',
  variants: {
    PINE: { note: 'spruces and pines over ferns and moss' },
    BIRCH: {
      note: 'bright birches over grass and flowers',
      basics: { mist: 0.18 },
      params: { undergrowth: 0.75, tree_height: 11 },
    },
    AUTUMN: {
      note: 'old broadleaf trees in autumn colours, fallen leaves',
      basics: { season: 'AUTUMN', mist: 0.3 },
      params: { tree_height: 10.5 },
    },
    JUNGLE: {
      note: 'giants with lianas, palms, plants with big leaves',
      basics: { mist: 0.45, density: 1.1, age: 0.7 },
      params: { tree_height: 17, undergrowth: 0.95, cabin: false, relief: 0.55 },
    },
  },
  basics: { size: 40, season: 'SUMMER', density: 1, age: 0.4, mist: 0.3 },
  size: [18, 90],
  params,
  plan: (b, p) => plan(b, p),
});

type Params = {
  path: number;
  clearing: number;
  stream: number;
  cabin: boolean;
  relief: number;
  tree_height: number;
  undergrowth: number;
  rocks: number;
  deadwood: number;
  lights_on: boolean;
  crossing: 'BRIDGE' | 'STONES';
  clouds: number;
};

function colors(wood: Wood, b: SetBasics): Palette {
  const season = seasonColors(b.season);
  const own: Palette = { ...season };
  if (wood === 'PINE' && b.season !== 'WINTER')
    Object.assign(own, { ground: '#94794f', ground_b: '#8d9550', path: '#b4906a' });
  if (wood === 'BIRCH' && b.season === 'SUMMER')
    Object.assign(own, { leaf: '#aec658', leaf_b: '#93b24e', ground: '#97a558', grass: '#aec860' });
  if (wood === 'AUTUMN') Object.assign(own, { path: '#a57d54', bark: '#6d5243' });
  if (wood === 'JUNGLE')
    Object.assign(own, {
      ground: '#6f6a3c',
      ground_b: '#74873e',
      path: '#a27a52',
      leaf: '#6d9a3e',
      leaf_b: '#5b8a3c',
      fern: '#7bab42',
      broad: '#5f9c48',
      grass: '#84a845',
      bark: '#80654c',
      petal: '#f6d65a',
      petal_b: '#ef5a4a',
      petal_c: '#e98ad0',
      water: '#4d8f84',
    });
  return own;
}

function plan(b: SetBasics, p: Params): SetPlan {
  const wood = (WOODS as readonly string[]).includes(b.variant) ? (b.variant as Wood) : 'PINE';
  const winter = b.season === 'WINTER' && wood !== 'JUNGLE';
  const palette = makePalette(colors(wood, b), b.palette);
  const hx = b.size / 2;
  const hy = b.size * 0.55;
  const k = b.size / 40;
  const seed = b.seed;
  const amp = 0.4 + 3.2 * p.relief;
  const site: Site = new Site({
    seed,
    half: [hx, hy],
    reach: Math.max(120, b.size * 3.2),
    cell: b.size / 104,
    land: (x, y) => {
      const n = site.noise;
      const broad = n.fractal(x / (26 * k), y / (26 * k), 0.3, { octaves: 2 });
      const fine = n.fractal(x / 5.5, y / 5.5, 4.2, { octaves: 2 });
      // the forest rises around the playing area: a shallow bowl holds the view together
      const out = Math.max(Math.abs(x) / hx, Math.abs(y) / hy);
      const bowl = smoothstep(0.5, 1.7, out) * amp * 0.9;
      return amp * 0.75 * broad + 0.16 * (0.4 + p.relief) * fine + bowl;
    },
  });
  const pl = new Planner(seed, site);
  const rng = pl.rng(0x666f);
  const s = rng.chance(0.5) ? 1 : -1;

  // ------------------------------------------------------------ the bones: clearing, path, stream, cabin
  const R = Math.min(p.clearing * Math.sqrt(k), hx * 0.6);
  const C: Vec2 = [s * rng.range(-0.06, 0.05) * hx, -0.05 * hy];
  const K: Vec2 = [s * 0.3 * hx, Math.max(0.62 * hy, C[1] + R + 5.2)];
  if (R > 0) site.addPad({ at: C, half: [R * 0.55, 0], yaw: 0, round: true, shoulder: R * 0.9 });
  const cabinYaw = facing(K, [C[0] - s * R * 0.3, C[1] - R]);
  const cabin = { width: 5.6, depth: 4.4, porch: 1.5 };
  if (p.cabin)
    site.addPad({
      at: K,
      half: [cabin.width / 2 + 0.7, cabin.depth / 2 + 1.6],
      yaw: cabinYaw,
      round: false,
      shoulder: 4,
    });
  const front = (d: number, side = 0): Vec2 => [
    K[0] + Math.sin(cabinYaw) * d + Math.cos(cabinYaw) * side,
    K[1] - Math.cos(cabinYaw) * d + Math.sin(cabinYaw) * side,
  ];
  const door = front(cabin.depth / 2 + cabin.porch + 0.4, 0);
  const way: Vec2[] = [
    [-s * 0.5 * hx, -hy * 2.1],
    [-s * 0.42 * hx, -hy * 1.45],
    [-s * 0.2 * hx, -hy * 0.98],
    [s * 0.14 * hx, -hy * 0.6],
    [C[0] + s * 0.05 * hx, C[1] - R * 0.35],
    [C[0] - s * 0.16 * hx, C[1] + R * 0.75 + 1],
  ];
  if (p.cabin) way.push(front(cabin.depth / 2 + cabin.porch + 3.2, -s * 0.4), door);
  else way.push([s * 0.1 * hx, hy * 0.8], [s * 0.34 * hx, hy * 1.35], [s * 0.2 * hx, hy * 2.2]);
  const path =
    p.path > 0 ? { key: 'path', kind: 'path' as const, points: smoothLine(way, 0.7), width: p.path } : null;
  const pathBed = path ? site.addWay(path, { depth: 0.07, shoulder: 0.9 }) : null;
  const line = path?.points ?? smoothLine(way, 0.7);

  const brook =
    p.stream > 0
      ? {
          key: 'stream',
          kind: 'stream' as const,
          points: smoothLine(
            [
              [s * hx * 2.6, hy * 0.62],
              [s * hx * 1.5, hy * 0.1],
              [s * hx * 0.86, -hy * 0.12],
              [s * hx * 0.5, -hy * 0.52],
              [-s * hx * 0.18, -hy * 0.74],
              [-s * hx * 0.8, -hy * 0.6],
              [-s * hx * 1.5, -hy * 0.78],
              [-s * hx * 2.6, -hy * 0.7],
            ],
            0.7,
          ),
          width: p.stream,
        }
      : null;
  const brookBed = brook ? site.addWay(brook, { depth: 0.5, shoulder: 1.2, fall: true }) : null;

  // ------------------------------------------------------------ places and views
  if (p.cabin) {
    pl.mark('door', door[0], door[1], {
      yaw: cabinYaw,
      radius: 0.8,
      note: 'in front of the cabin, at the foot of its porch',
    });
    site.addSolid({
      key: 'cabin',
      at: K,
      half: [cabin.width / 2 + 0.3, cabin.depth / 2 + 0.3],
      yaw: cabinYaw,
      round: false,
      height: 5,
    });
    site.addSolid({
      key: 'porch',
      at: front(cabin.depth / 2 + 0.75),
      half: [cabin.width / 2, 0.8],
      yaw: cabinYaw,
      round: false,
      height: 3,
    });
  }
  if (R > 0)
    pl.mark('clearing', C[0], C[1], { radius: Math.min(2.4, R * 0.5), note: 'the middle of the clearing' });
  const entry = lineAt(line, 0.3);
  const target: Vec3 = p.cabin
    ? [K[0], K[1], site.height(K[0], K[1]) + 1.9]
    : [...lineAt(line, 0.86).p, site.height(...lineAt(line, 0.86).p) + 2.2];
  // the wide view stands beside the path, so that the path runs through it from a corner to the cabin
  const w0 = lineAt(line, 0.27);
  const wideAt: Vec2 = [w0.p[0] + s * 1.7 * k, Math.max(-hy * 1.05, w0.p[1])];
  const eye = (q: Vec2, h: number): Vec3 => [q[0], q[1], site.height(q[0], q[1]) + h];
  pl.camera('wide', eye(wideAt, 1.75), [target[0] * 0.75, target[1], target[2] - 0.4], {
    shot: 'WIDE',
    lens: 28,
    note: p.cabin
      ? 'the whole place: the path leads over the clearing to the cabin'
      : 'the whole place: the path leads into the trees',
    free: 0.5,
  });
  const markC: Vec3 = [C[0], C[1], site.height(C[0], C[1])];
  const mAt: Vec2 = [C[0] - s * (R * 0.55 + 1.2), C[1] - (R + 1.6)];
  pl.camera('medium', eye(mAt, 1.55), [markC[0] + s * 0.4, markC[1], markC[2] + 1.35], {
    shot: 'MEDIUM',
    lens: 50,
    note: 'somebody in the clearing from the knees up, the forest behind them',
    free: 0.8,
  });
  // on the path where it comes into the clearing, behind the bridge
  const l0 = lineAt(line, nearLine(line, C[0], C[1] - Math.max(2.5, R * 0.9)).t);
  const lowLook = p.cabin ? target : eye(lineAt(line, 0.72).p, 2.4);
  pl.camera('low', eye(l0.p, 0.42), [lowLook[0], lowLook[1], lowLook[2] + 1.1], {
    shot: 'LOW',
    lens: 24,
    note: 'close to the ground on the path: things in the foreground, trees that tower',
    free: 0.42,
  });
  const revAt: Vec2 = p.cabin ? front(cabin.depth / 2 + cabin.porch + 1.2, s * 2.3) : lineAt(line, 0.72).p;
  pl.camera('reverse', eye(revAt, 1.7), [markC[0] - s * 1, markC[1] - R * 0.6, markC[2] + 1.1], {
    shot: 'REVERSE',
    lens: 32,
    note: p.cabin
      ? 'from the cabin over the clearing, back to where the path comes from'
      : 'back over the clearing',
    free: 0.6,
  });
  pl.camera(
    'high',
    eye([-s * hx * 0.62, -hy * 0.72], 7.5),
    [markC[0] + s * hx * 0.12, markC[1] + hy * 0.12, markC[2] + 0.4],
    {
      shot: 'HIGH',
      lens: 30,
      note: 'from above, as from a crane: clearing, path and cabin',
      free: 0.35,
      reach: 0.8,
    },
  );
  if (path)
    pl.mark('path', entry.p[0], entry.p[1], {
      yaw: facing(entry.p, C) + Math.PI,
      radius: 0.8,
      note: 'where the path comes out of the trees at the front',
    });

  // ------------------------------------------------------------ dressing that is composed
  if (p.cabin)
    pl.put(
      'cabin',
      'cabin',
      {
        width: cabin.width,
        depth: cabin.depth,
        porch: cabin.porch,
        snow: winter ? 0.8 : 0,
        age: b.age,
        lit: p.lights_on,
        seed: rng.int(1, 9999),
      },
      K[0],
      K[1],
      {
        layer: 'structures',
        yaw: cabinYaw,
        z: site.height(K[0], K[1]),
      },
    );
  if (path && brook && pathBed && brookBed) {
    // where the path meets the stream
    let best = { d: Infinity, t: 0, p: [0, 0] as Vec2 };
    path.points.forEach((q, i) => {
      const { d } = nearLine(brook.points, q[0], q[1]);
      if (d < best.d) best = { d, t: i / (path.points.length - 1), p: q };
    });
    if (best.d < 1) {
      const { dir } = lineAt(path.points, best.t);
      const len = p.stream + 2.9;
      const yaw = Math.atan2(dir[1], dir[0]);
      const ends = [-1, 1].map((q) =>
        site.height(best.p[0] + dir[0] * q * len * 0.5, best.p[1] + dir[1] * q * len * 0.5),
      );
      if (p.crossing === 'BRIDGE') {
        pl.put(
          'bridge',
          'footbridge',
          {
            length: len,
            width: Math.max(1.1, p.path),
            age: b.age,
            snow: winter ? 0.8 : 0,
            seed: rng.int(1, 9999),
          },
          best.p[0],
          best.p[1],
          {
            layer: 'structures',
            yaw,
            z: (ends[0] + ends[1]) / 2 + 0.02,
            solid: { half: [len / 2, Math.max(1.1, p.path) / 2] },
            tilt: [0, -Math.atan2(ends[1] - ends[0], len)],
          },
        );
        pl.mark('bridge', best.p[0], best.p[1], {
          z: Math.max(ends[0], ends[1]) + 0.18,
          yaw: Math.atan2(dir[0], -dir[1]) + Math.PI,
          radius: 0.5,
          note: 'on the footbridge over the stream',
        });
      } else {
        const n = Math.max(2, Math.round((p.stream + 0.6) / 0.62));
        for (let i = 0; i < n; i++) {
          const u = ((i + 0.5) / n - 0.5) * (p.stream + 0.6);
          const q: Vec2 = [
            best.p[0] + dir[0] * u + dir[1] * 0.12 * (i % 2 ? 1 : -1),
            best.p[1] + dir[1] * u - dir[0] * 0.12 * (i % 2 ? 1 : -1),
          ];
          const top = site.bedHeight(brookBed, nearLine(brook.points, q[0], q[1]).t) - 0.08;
          pl.put(
            'stepping_stone',
            'rock',
            { size: [0.62, 0.52, 0.5], cuts: 0.2, seed: 40 + i, detail: 1 },
            q[0],
            q[1],
            { z: top - 0.34, yaw: i * 1.7, solid: 0.35 },
          );
        }
      }
    }
  }
  if (brook && brookBed) {
    pl.water({
      key: 'stream',
      label: 'Stream',
      way: brook,
      width: p.stream + 0.75,
      level: (t) => site.bedHeight(brookBed, t) - 0.24,
    });
  }

  // a big stone and a log at the clearing's edge: rests for the eye, seats for actors
  if (R > 0 && p.rocks > 0) {
    const a = s > 0 ? 2.75 : 0.4;
    const q: Vec2 = [C[0] + Math.cos(a) * (R + 0.9), C[1] + Math.sin(a) * (R + 0.6)];
    if (site.free(q[0], q[1], 1.2, 1.4))
      pl.put(
        'boulder',
        'rock_group',
        {
          size: 2.9,
          cuts: 0.55,
          moss: winter ? 0 : 0.35 + 0.3 * b.age,
          snow: winter ? 0.75 : 0,
          seed: rng.int(1, 9999),
        },
        q[0],
        q[1],
        {
          yaw: rng.range(0, TAU),
          foot: 1,
          sink: 0.1,
          solid: 1.35,
          height: 1.6,
        },
      );
  }
  if (R > 0 && p.deadwood > 0) {
    const a = s > 0 ? -0.35 : Math.PI + 0.35;
    const q: Vec2 = [C[0] + Math.cos(a) * R * 0.82, C[1] + Math.sin(a) * R * 0.82];
    if (site.free(q[0], q[1], 1.2, 0.5)) {
      // the stubs of its branches on the far side, away from the seat
      const yaw = a - Math.PI / 2 + 0.25 * s;
      pl.put(
        'log',
        'log',
        {
          length: 3,
          radius: 0.24,
          moss: winter ? 0 : 0.25 + 0.5 * b.age,
          // its mushrooms grow on the side of the one who sits there
          mushrooms: false,
          seed: rng.chance(0.5) ? 8 : 10,
        },
        q[0],
        q[1],
        {
          yaw,
          foot: 0.9,
          sink: 0.05,
          solid: { half: [1.55, 0.4] },
          height: 0.5,
        },
      );
      const seat: Vec2 = [q[0] - Math.cos(a) * 0.86, q[1] - Math.sin(a) * 0.86];
      pl.mark('log', seat[0], seat[1], {
        yaw: facing(q, C),
        radius: 0.35,
        note: 'before the fallen log at the edge of the clearing: a seat 0.45 m high behind them',
      });
      pl.mark('log_seat', q[0], q[1], {
        z: site.height(q[0], q[1]) + 0.43,
        yaw: facing(q, C),
        radius: 0,
        note: 'on the fallen log, looking into the clearing (0.43 m high)',
      });
    }
  }

  // ------------------------------------------------------------ trees
  const H = p.tree_height;
  const crownOf = wood === 'PINE' ? 0.21 : wood === 'BIRCH' ? 0.17 : wood === 'JUNGLE' ? 0.3 : 0.36;
  const treeModel = (
    size: number,
    detail: 0 | 1 | 2,
    v: number,
  ): { model: string; params: Record<string, unknown>; tokens?: Record<string, string> } => {
    const h = Math.round(H * size * 10) / 10;
    const base = { detail, seed: 11 + v };
    if (wood === 'PINE')
      return {
        model: 'conifer',
        params: {
          ...base,
          height: h,
          radius: r2(h * (crownOf - 0.03 * size) * (v % 2 ? 0.86 : 1.06)),
          crown: r2(size > 0.75 ? 0.2 + 0.12 * b.age : 0.08),
          age: r2(0.15 + 0.6 * b.age),
          snow: winter ? 0.6 : 0,
        },
        tokens: v % 2 ? { needle: 'needle_b' } : undefined,
      };
    if (wood === 'BIRCH')
      return {
        model: 'birch',
        params: { ...base, height: h, radius: r2(h * crownOf), crown: 0.36, leaves: winter ? 0 : 1 },
        tokens:
          v % 3 === 1
            ? { leaf: 'leaf_b' }
            : b.season === 'AUTUMN' && v % 3 === 2
              ? { leaf: 'leaf_c' }
              : undefined,
      };
    if (wood === 'JUNGLE' && size > 0.8)
      return {
        model: 'giant',
        params: { ...base, height: h, radius: r2(h * crownOf) },
        tokens: v % 2 ? { leaf: 'leaf_b' } : undefined,
      };
    return {
      model: 'broadleaf',
      params: {
        ...base,
        height: h,
        radius: r2(h * crownOf * (v % 2 ? 0.92 : 1.05)),
        crown: r2(size > 0.75 ? 0.3 : 0.2),
        trunk: r2(0.05 + h * 0.022),
        habit: wood === 'JUNGLE' ? 'TALL' : v % 4 === 3 ? 'TALL' : 'ROUND',
        leaves: winter ? 0 : 1,
        snow: 0,
      },
      tokens: v % 3 === 1 ? { leaf: 'leaf_b' } : v % 3 === 2 ? { leaf: 'leaf_c' } : undefined,
    };
  };
  const trunkOf = (size: number) => 0.18 + H * size * 0.028;
  const trunks: { p: Vec2; r: number; crown: number }[] = [];
  const views = pl.spots.filter((q) => q.kind === 'camera');
  const nearView = (q: Vec2) => Math.min(...views.map((v) => dist(q, [v.at[0], v.at[1]])));
  const plantTree = (q: Vec2, size: number, detail: 0 | 1, v: number, key: string): void => {
    const t = treeModel(size, detail, v);
    pl.put(key, t.model, t.params, q[0], q[1], {
      layer: 'dressing',
      label: wood === 'PINE' ? 'Pine' : wood === 'BIRCH' ? 'Birch' : 'Tree',
      yaw: rng.range(0, TAU),
      tokens: t.tokens,
      foot: trunkOf(size) * (wood === 'JUNGLE' ? 3 : 1.3),
      sink: 0.12,
      solid: trunkOf(size) + 0.35,
      height: H * size,
    });
    trunks.push({ p: q, r: trunkOf(size), crown: H * size * crownOf });
  };
  // the frame: big trunks close to the wide view, dark against the light behind them
  const wide = views[0];
  const axis = Math.atan2(wide.look![1] - wide.at[1], wide.look![0] - wide.at[0]);
  for (const [side, deg, d, size] of [
    [1, 25, 6.5, 1.02],
    [-1, 27, 8.5, 1.1],
    [1, 21, 14, 0.94],
    [-1, 20.5, 17, 0.86],
    [-1, 33, 5.4, 0.62],
  ] as const) {
    if (d < 6 && wood === 'AUTUMN') continue;
    // a broad crown hangs into the picture from the side and leaves its middle open
    const spread = Math.atan((H * size * crownOf) / (d * Math.sqrt(k)));
    const a = axis + side * Math.max((deg * Math.PI) / 180, 0.2 + 1.2 * spread);
    const q: Vec2 = [
      wide.at[0] + Math.cos(a) * d * Math.sqrt(k),
      wide.at[1] + Math.sin(a) * d * Math.sqrt(k),
    ];
    if (site.free(q[0], q[1], trunkOf(size) + 0.4, H, { way: 0.5 }))
      plantTree(q, size, 0, rng.int(0, 5), 'frame_tree');
  }
  // groups: one big, two medium, some small, thinner towards the clearing
  const open = (x: number, y: number): number =>
    R > 0 ? smoothstep(R + 0.6, R + 7, Math.hypot(x - C[0], y - C[1])) : 1;
  const groups = site.strew({
    salt: 31,
    half: [hx * 1.12, hy * 1.08],
    spacing: 4.6 / Math.sqrt(b.density),
    density: (x, y) => 0.25 + 0.75 * open(x, y),
    accept: (x, y) =>
      open(x, y) > 0.02 &&
      site.free(x, y, 0.75, H, { way: wood === 'JUNGLE' ? 2 : 0.55, gap: 1.1, crown: H * crownOf * 0.5 }),
    max: 90,
  });
  groups.forEach((q, i) => {
    const edge = open(q[0], q[1]);
    const g = site.patch(q[0], q[1], 14, 5);
    const big = clampNum(0.5 + 0.42 * edge + 0.42 * (g - 0.5) + 0.1 * rng.spread(1), 0.42, 1.12);
    const size = [0.45, 0.6, 0.78, 0.92, 1.06].reduce((a, c) =>
      Math.abs(c - big) < Math.abs(a - big) ? c : a,
    );
    plantTree(q, size, nearView(q) < 15 * Math.sqrt(k) ? 0 : 1, i % 3, 'tree');
  });
  // young trees at the feet of the big ones and along the edge of the clearing
  const saplings = site.strew({
    salt: 32,
    half: [hx, hy],
    spacing: 2.6 / Math.sqrt(b.density),
    density: (x, y) => 0.16 + 0.5 * smoothstep(0.62, 0.9, site.patch(x, y, 9, 6)),
    accept: (x, y) =>
      (R <= 0 || Math.hypot(x - C[0], y - C[1]) > R + 0.4) &&
      site.free(x, y, 0.5, 2.6, { way: wood === 'JUNGLE' ? 0.9 : 0.5, gap: 0.3 }),
    max: 46,
  });
  const young = [0.16, 0.24, 0.33];
  saplings.forEach((q, i) => {
    const t = treeModel(young[i % 3], 1, i % 2);
    pl.put('sapling', t.model, t.params, q[0], q[1], {
      label: 'Young Tree',
      yaw: rng.range(0, TAU),
      tokens: t.tokens,
      foot: 0.12,
      sink: 0.05,
      solid: 0.45,
      height: H * 0.3,
    });
  });
  // the forest around: the same trees as instances, simpler with the distance
  const outside = (x: number, y: number) => Math.max(Math.abs(x) / (hx * 1.12), Math.abs(y) / (hy * 1.08));
  const clearWay = (x: number, y: number, r: number) => site.toWay(x, y) > r;
  const mid = site.strew({
    salt: 33,
    half: [hx * 2.05, hy * 2.05],
    spacing: 4.1 / Math.sqrt(b.density),
    accept: (x, y) =>
      outside(x, y) > 1 && clearWay(x, y, 1.2) && site.free(x, y, 0.8, H, { crown: H * crownOf * 0.5 }),
    max: 420,
  });
  pl.scatterMix(
    'forest',
    [0, 1, 2, 3].map((v) => ({ ...treeModel([1, 0.86, 1.1, 0.68][v], 1, v) })),
    mid,
    {
      label: 'Forest',
      size: 1.06,
      size_random: 0.28,
      sink: 0.2,
      foot: 0.4,
      layer: 'scatter',
    },
  );
  const far = site.strew({
    salt: 34,
    half: [hx * 4.2, hy * 4.2],
    spacing: 7.2 / Math.sqrt(b.density),
    accept: (x, y) =>
      outside(x, y) > 1.9 && Math.hypot(x, y) < Math.min(118, b.size * 2.9) && clearWay(x, y, 2),
    max: 620,
  });
  pl.scatterMix(
    'far_forest',
    [0, 1, 2].map((v) => ({ ...treeModel([1.1, 0.95, 1.25][v], 2, v) })),
    far,
    {
      label: 'Far Forest',
      size: 1.15,
      size_random: 0.3,
      sink: 0.4,
      layer: 'backdrop',
    },
  );

  // ------------------------------------------------------------ undergrowth
  const U = p.undergrowth * b.density;
  const shadeAt = (x: number, y: number): number => {
    let c = 0;
    for (const t of trunks) {
      const d = Math.hypot(x - t.p[0], y - t.p[1]);
      if (d < t.crown * 1.5) c = Math.max(c, 1 - smoothstep(t.crown * 0.3, t.crown * 1.5, d));
    }
    return c;
  };
  const inClear = (x: number, y: number) =>
    R > 0 ? 1 - smoothstep(R * 0.75, R * 1.25, Math.hypot(x - C[0], y - C[1])) : 0;
  if (U > 0) {
    const bushes = site.strew({
      salt: 41,
      half: [hx * 1.05, hy * 1.05],
      spacing: 3.1 / Math.sqrt(U + 0.2),
      density: (x, y) => 0.1 + 0.65 * smoothstep(0.55, 0.8, site.patch(x, y, 8, 7)),
      accept: (x, y) => site.free(x, y, 0.75, 1.2, { way: 0.45, gap: 0.25 }) && inClear(x, y) < 0.2,
      max: 34,
    });
    bushes.forEach((q, i) => {
      const jungle = wood === 'JUNGLE';
      const size = rng.pick([0.9, 1.25, 1.7]);
      if (jungle && i % 2)
        pl.put(
          'broad_plant',
          'broad_plant',
          {
            height: 1.2 + (i % 4) * 0.35,
            leaves: 9,
            width: 0.46,
            seed: 1 + (i % 3),
            detail: nearView(q) < 10 ? 0 : 1,
          },
          q[0],
          q[1],
          { yaw: rng.range(0, TAU), foot: 0.2, sink: 0.04, solid: 0.55, height: 1.5 },
        );
      else
        pl.put(
          'bush',
          'bush',
          {
            size,
            height: r2(size * 0.66),
            berries: i % 4 === 0 && !winter ? 0.5 : 0,
            snow: winter ? 0.55 : 0,
            seed: 1 + (i % 3),
            detail: nearView(q) < 9 ? 0 : 1,
          },
          q[0],
          q[1],
          {
            yaw: rng.range(0, TAU),
            tokens: i % 3 === 0 ? { leaf_b: 'leaf' } : undefined,
            foot: size * 0.4,
            sink: 0.05,
            solid: size * 0.42,
            height: size * 0.66,
          },
        );
    });
    const low = (x: number, y: number, r: number, h: number, gap = 0) =>
      site.free(x, y, r, h, { way: 0.1, gap });
    if (wood !== 'BIRCH' && !winter) {
      const ferns = site.strew({
        salt: 42,
        half: [hx * 1.3, hy * 1.25],
        spacing: 1.05 / Math.sqrt(U + 0.1),
        density: (x, y) => 0.04 + 0.85 * smoothstep(0.5, 0.74, site.patch(x, y, 6, 8)) * (1 - inClear(x, y)),
        accept: (x, y) => low(x, y, 0.34, 0.6),
        max: 620,
      });
      pl.scatterMix(
        'fern',
        [0, 1, 2].map((v) => ({
          model: 'fern',
          params: { size: 1.05, fronds: 11, detail: v === 0 ? 0 : 1, seed: 3 + v },
        })),
        ferns,
        { label: 'Ferns', size: 1.1, size_random: 0.5, sink: 0.02 },
      );
    }
    const lush = (x: number, y: number): number =>
      clampNum(
        0.1 +
          0.9 * inClear(x, y) +
          0.7 *
            smoothstep(0.48, 0.72, site.patch(x, y, 5, 10)) *
            (wood === 'BIRCH' || wood === 'AUTUMN' ? 1.2 : 0.7) +
          0.6 * (1 - smoothstep(0.1, 1.1, site.toWay(x, y))),
        0,
        1,
      ) * (winter ? 0.12 : 1);
    const grass = site.strew({
      salt: 43,
      half: [hx * 1.4, hy * 1.35],
      spacing: 0.62 / Math.sqrt(U + 0.25),
      density: (x, y) => lush(x, y) * (0.35 + 0.65 * smoothstep(0.35, 0.6, site.patch(x, y, 3, 9))),
      accept: (x, y) => low(x, y, 0.16, 0.36),
      max: 3000,
    });
    pl.scatterMix(
      'grass',
      [0, 1, 2, 3].map((v) => ({
        model: 'grass',
        params: {
          radius: 0.42,
          height: [0.3, 0.38, 0.24, 0.46][v],
          blades: 30,
          width: 0.026,
          stalks: v === 3 ? 3 : 0,
          seed: 5 + v,
          detail: v === 0 ? 0 : 1,
        },
      })),
      grass,
      {
        label: 'Grass',
        size: 1.15,
        size_random: 0.45,
        sink: 0.02,
      },
    );
    // a short turf under it, where the ground would lie bare in front of the camera
    const turf = site.strew({
      salt: 49,
      half: [hx * 1.05, hy * 1.1],
      spacing: 0.7,
      density: (x, y) => clampNum(lush(x, y) * 1.3, 0, 1),
      accept: (x, y) => low(x, y, 0.1, 0.14),
      max: 2200,
    });
    pl.scatterMix(
      'turf',
      [0, 1].map((v) => ({
        model: 'grass',
        params: { radius: 0.55, height: 0.13, blades: 34, width: 0.03, seed: 15 + v, detail: 1 },
      })),
      turf,
      { label: 'Turf', size: 1.1, size_random: 0.3, sink: 0.01 },
    );
    if (!winter) {
      const forms = wood === 'JUNGLE' ? (['POPPY', 'SPIKE'] as const) : (['DAISY', 'BELL', 'SPIKE'] as const);
      forms.forEach((form, f) => {
        const drift = site.strew({
          salt: 44 + f,
          half: [hx * 0.95, hy * 0.95],
          spacing: 0.8,
          density: (x, y) =>
            (0.3 * inClear(x, y) + 0.14) *
            smoothstep(0.58, 0.78, site.patch(x, y, 4.5, 20 + f)) *
            (b.season === 'AUTUMN' ? 0.35 : 1),
          accept: (x, y) => low(x, y, 0.3, 0.3),
          max: 90,
        });
        pl.scatter(
          'flowers',
          'flowers',
          { radius: 0.42, height: form === 'SPIKE' ? 0.62 : 0.32, count: 9, form, seed: 7 + f },
          drift,
          {
            label:
              form === 'DAISY'
                ? 'Daisies'
                : form === 'BELL'
                  ? 'Bellflowers'
                  : form === 'SPIKE'
                    ? 'Lupins'
                    : 'Blossoms',
            size: 1.1,
            size_random: 0.35,
            tokens: f === 0 ? undefined : { petal: 'petal_c' },
          },
        );
      });
    }
  }
  if (!winter && wood !== 'AUTUMN' && b.season !== 'AUTUMN') {
    // needles and dry leaves break up the forest floor
    const floor = site.strew({
      salt: 47,
      half: [hx * 1.05, hy * 1.05],
      spacing: 1.1,
      density: (x, y) => 0.75 * (1 - 0.8 * inClear(x, y)),
      accept: (x, y) => site.toWay(x, y, ['stream']) > 0.4,
      max: 900,
    });
    pl.scatterMix(
      'needles',
      [0, 1].map((v) => ({
        model: 'litter',
        params: { radius: 0.7, count: 22, size: wood === 'PINE' ? 0.09 : 0.12, seed: 4 + v },
        tokens: { litter: 'path', litter_b: 'bark' },
      })),
      floor,
      { label: 'Forest Floor', size: 1.1, size_random: 0.3 },
    );
  }
  if (b.season === 'AUTUMN' || wood === 'AUTUMN') {
    const leaves = site.strew({
      salt: 48,
      half: [hx * 1.1, hy * 1.1],
      spacing: 1.25,
      density: () => 0.8,
      accept: (x, y) => site.toWay(x, y, ['stream']) > 0.4,
      max: 900,
    });
    pl.scatterMix(
      'litter',
      [0, 1].map((v) => ({ model: 'litter', params: { radius: 0.85, count: 26, size: 0.13, seed: 2 + v } })),
      leaves,
      { label: 'Fallen Leaves', size: 1.1, size_random: 0.3 },
    );
  }

  // ------------------------------------------------------------ stones and dead wood
  const rocks = site.strew({
    salt: 51,
    half: [hx, hy],
    spacing: 4.4,
    density: (x, y) =>
      p.rocks *
      (0.25 +
        0.75 * smoothstep(0.55, 0.8, site.patch(x, y, 10, 14)) +
        (brook ? 0.6 * (1 - smoothstep(0.3, 2.4, site.toWay(x, y, ['stream']))) : 0)),
    accept: (x, y) => site.free(x, y, 0.8, 0.9, { way: 0.35, gap: 0.2 }),
    max: 22,
  });
  rocks.forEach((q, i) => {
    const size = [0.8, 1.3, 2][i % 3];
    pl.put(
      'rocks',
      'rock_group',
      {
        size,
        cuts: 0.5,
        moss: winter ? 0 : r2(0.2 + 0.5 * b.age),
        snow: winter ? 0.7 : 0,
        seed: 1 + (i % 4),
        detail: size > 1 ? 0 : 1,
      },
      q[0],
      q[1],
      {
        label: 'Rocks',
        yaw: rng.range(0, TAU),
        foot: size * 0.4,
        sink: 0.05,
        solid: size * 0.5,
        height: size * 0.6,
      },
    );
  });
  if (path && p.rocks > 0) {
    const stones = site.strew({
      salt: 52,
      half: [hx, hy * 1.1],
      spacing: 0.75,
      density: (x, y) => {
        const d = site.toWay(x, y, ['path', 'stream']);
        return d > -0.12 && d < 0.55 ? 0.6 * p.rocks + 0.1 : 0;
      },
      accept: (x, y) => site.free(x, y, -0.2, 0.05, { way: -0.2 }),
      max: 420,
    });
    pl.scatterMix(
      'pebbles',
      [0, 1].map((v) => ({ model: 'pebbles', params: { radius: 0.4, count: 9, size: 0.13, seed: 3 + v } })),
      stones,
      { label: 'Pebbles', size: 1.1, size_random: 0.5, sink: 0.005 },
    );
  }
  if (brook) {
    const bank = site.strew({
      salt: 57,
      half: [hx * 1.1, hy * 1.1],
      spacing: 0.85,
      density: (x, y) => {
        const d = site.toWay(x, y, ['stream']);
        return d > -0.35 && d < 0.75 ? 0.25 + 0.6 * smoothstep(0.4, 0.7, site.patch(x, y, 4, 16)) : 0;
      },
      accept: (x, y) => site.toWay(x, y, ['path']) > 0.7 && site.free(x, y, -0.4, 0.3, { way: -1 }),
      max: 260,
    });
    pl.scatterMix(
      'bank_stones',
      [0, 1, 2].map((v) => ({
        model: 'rock_group',
        params: {
          size: [0.62, 0.42, 0.85][v],
          cuts: 0.15,
          moss: winter ? 0 : 0.35,
          snow: winter ? 0.6 : 0,
          seed: 6 + v,
          detail: 2,
        },
      })),
      bank,
      { label: 'Bank Stones', size: 1.1, size_random: 0.6, sink: 0.05 },
    );
  }
  if (brook && !winter) {
    const reeds = site.strew({
      salt: 53,
      half: [hx * 1.4, hy],
      spacing: 0.9,
      density: (x, y) => {
        const d = site.toWay(x, y, ['stream']);
        return d > -0.25 && d < 0.35 ? 0.85 * smoothstep(0.45, 0.62, site.patch(x, y, 5, 15)) : 0;
      },
      accept: (x, y) => site.toWay(x, y, ['path']) > 1.4 && viewClear(site, x, y, 1),
      max: 90,
    });
    pl.scatterMix(
      'reeds',
      [0, 1].map((v) => ({ model: 'reeds', params: { radius: 0.34, height: 1.05, count: 20, seed: 1 + v } })),
      reeds,
      { label: 'Reeds', size: 1.05, size_random: 0.4 },
    );
  }
  if (p.deadwood > 0) {
    const dead = site.strew({
      salt: 54,
      half: [hx, hy],
      spacing: 6,
      density: () => p.deadwood * 0.8,
      accept: (x, y) => site.free(x, y, 1, 0.6, { way: 0.5, gap: 0.3 }) && inClear(x, y) < 0.3,
      max: 12,
    });
    dead.forEach((q, i) => {
      if (i % 2)
        pl.put(
          'stump',
          'stump',
          {
            radius: 0.24 + 0.07 * (i % 3),
            height: 0.4,
            moss: winter ? 0 : r2(0.2 + 0.5 * b.age),
            seed: 1 + (i % 3),
            detail: 0,
          },
          q[0],
          q[1],
          { yaw: rng.range(0, TAU), foot: 0.3, sink: 0.04, solid: 0.5, height: 0.4 },
        );
      else
        pl.put(
          'log',
          'log',
          {
            length: 2.6 + (i % 4) * 0.5,
            radius: 0.2,
            moss: winter ? 0 : r2(0.2 + 0.5 * b.age),
            mushrooms: false,
            seed: 1 + (i % 3),
            detail: 1,
          },
          q[0],
          q[1],
          {
            // across the slope, where it does not roll and lies on its whole length
            yaw:
              Math.atan2(
                site.height(q[0], q[1] + 1) - site.height(q[0], q[1] - 1),
                site.height(q[0] + 1, q[1]) - site.height(q[0] - 1, q[1]),
              ) +
              Math.PI / 2 +
              rng.spread(0.3),
            foot: 0.8,
            sink: 0.05,
            solid: 1.1,
            height: 0.4,
          },
        );
    });
    const twigs = site.strew({
      salt: 55,
      half: [hx, hy],
      spacing: 2,
      density: (x, y) => 0.6 * p.deadwood * (1 - 0.85 * inClear(x, y)),
      accept: (x, y) => site.toWay(x, y) > 0.3,
      max: 160,
    });
    pl.scatter('twigs', 'twigs', { radius: 0.5, count: 5, seed: 2 }, twigs, {
      label: 'Twigs',
      size: 1.1,
      size_random: 0.4,
    });
    if (!winter && b.age > 0.2) {
      const caps = site.strew({
        salt: 56,
        half: [hx, hy],
        spacing: 3,
        density: () => 0.3,
        accept: (x, y) => shadeAt(x, y) > 0.55 && site.free(x, y, 0.2, 0.25, { gap: -0.2 }),
        max: 26,
      });
      pl.scatter('mushrooms', 'mushrooms', { size: 0.19, count: 5, seed: 3, detail: 1 }, caps, {
        label: 'Mushrooms',
        size: 1.1,
        size_random: 0.5,
      });
    }
  }

  // ------------------------------------------------------------ the ground's colours
  const paints: GroundPaint[] = [
    { token: 'ground', mask: () => 1 },
    {
      token: 'ground_b',
      mask: (x, y) => 0.85 * smoothstep(0.46, 0.7, site.patch(x, y, 7, 2)) + 0.5 * inClear(x, y),
    },
  ];
  if (!winter)
    paints.push({
      token: 'moss',
      mask: (x, y) => 0.8 * smoothstep(0.55, 0.75, site.patch(x, y, 4, 3)) * (0.35 + 0.65 * b.age),
    });
  if (!winter && (wood === 'BIRCH' || wood === 'AUTUMN' || R > 0))
    paints.push({
      token: 'grass',
      mask: (x, y) => 0.75 * inClear(x, y) * (0.6 + 0.4 * site.patch(x, y, 3, 9)),
    });
  if (path)
    paints.push({
      token: 'path',
      mask: (x, y) =>
        (winter ? 0.75 : 0.95) *
        (1 - smoothstep(-0.25, 0.35, site.toWay(x, y, ['path']) + 0.35 * (site.patch(x, y, 1.6, 4) - 0.5))),
    });
  if (brook)
    paints.push({
      token: 'bank',
      mask: (x, y) =>
        0.95 *
        (1 - smoothstep(0, 0.75, site.toWay(x, y, ['stream']) + 0.5 * (site.patch(x, y, 1.8, 13) - 0.5))),
    });
  const base = pl.addGround(palette, paints, (x, y) => {
    const c = shadeAt(x, y);
    const out = smoothstep(1, 2, outside(x, y));
    const bed = brook ? 1 - smoothstep(-0.2, 0.4, site.toWay(x, y, ['stream'])) : 0;
    return (1 - 0.34 * Math.max(c, 0.55 * out)) * (1 - 0.35 * bed);
  });
  palette.ground = linearHex(base);

  clouds(pl, { amount: p.clouds });
  return finish(pl, b, { ...p }, palette, [2 * hx, 2 * hy], lightOf(wood, b, s));
}

/** Whether nothing taller than `h` is kept out here by a view. */
function viewClear(site: Site, x: number, y: number, h: number): boolean {
  return site.clears.every((c) => {
    if (h <= c.above) return true;
    const d = Math.hypot(x - c.at[0], y - c.at[1]);
    if (d < c.radius + 0.3) return false;
    if (!c.dir || c.length === undefined || c.half_angle === undefined || d > c.length) return true;
    return (
      Math.acos(clampNum(((x - c.at[0]) * c.dir[0] + (y - c.at[1]) * c.dir[1]) / (d || 1), -1, 1)) >
      c.half_angle
    );
  });
}

function lightOf(wood: Wood, b: SetBasics, s: number): SetPlan['world'] {
  const mist = mistDensity(b.mist) * Math.sqrt(40 / b.size);
  // three-quarter light from behind: it rims the trunks and draws their shadows towards the camera
  const azimuth = 180 + s * 52;
  const sky = (zenith: string, horizon: string) => ({
    zenith: mixHex(zenith, horizon, 0.6 * b.mist),
    horizon,
  });
  if (b.season === 'WINTER' && wood !== 'JUNGLE')
    return daylight({
      azimuth,
      elevation: 20,
      ...sky('#4d8ad0', '#f1dfd2'),
      sun: '#ffd2a0',
      intensity: 7,
      ambient: 1.35,
      mist,
      ground: '#c9d2da',
    });
  if (b.season === 'AUTUMN' || wood === 'AUTUMN')
    return daylight({
      azimuth,
      elevation: 24,
      ...sky('#4f8fd0', '#ffdcae'),
      sun: '#ffc880',
      intensity: 10.5,
      ambient: 1.6,
      mist,
    });
  switch (wood) {
    case 'JUNGLE':
      return daylight({
        azimuth,
        elevation: 48,
        ...sky('#3f9fc0', '#d9f0c8'),
        sun: '#fff0bc',
        intensity: 10.5,
        ambient: 1.6,
        mist,
      });
    case 'BIRCH':
      return daylight({
        azimuth,
        elevation: 38,
        ...sky('#2f86e0', '#cfe8f4'),
        sun: '#ffeebe',
        intensity: 10.5,
        ambient: 1.7,
        mist,
      });
    default:
      return daylight({
        azimuth,
        elevation: 30,
        ...sky('#3a86d2', '#dcebea'),
        sun: '#ffdd9e',
        intensity: 10.5,
        ambient: 1.65,
        mist,
      });
  }
}
