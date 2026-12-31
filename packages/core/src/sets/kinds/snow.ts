import { namePart } from '../views';
import type { Vec2 } from '../../math/types';
import { clampNum, smoothstep } from '../../generate/builder';
import { choice, count, flag, metres, share } from '../props/define';
import { linearHex, makePalette, type Palette } from '../palette';
import { Planner, facing } from '../planner';
import { Site, lineAt, smoothLine, type GroundPaint } from '../site';
import type { SetPlan } from '../types';
import { finish, r2, setKind, type SetBasics } from './define';
import { fence, footShade, lake, mountains, woods } from './land';
import { isDark, lightChoice, type SetLight } from './light';
import { eyeOver, hourColors, openSky } from './outside';

/** Where the sun of the morning and the evening stands: degrees from the audience to its side. */
const LOW_SUN = 122;

/*
 * SNOWFIELD: open land under snow. A cabin with light in its window at the edge of firs, a camp on the
 * ice under northern lights, or a pass among the peaks. A trodden path leads through all of them.
 */

const params = {
  light: lightChoice('DAY'),
  home: choice(
    ['CABIN', 'IGLOO', 'TENT', 'NONE'] as const,
    'CABIN',
    'Where somebody lives: a cabin with smoke and light, an igloo, a tent, or nobody',
  ),
  snowman: flag(true, 'A snowman beside the path'),
  drifts: share(0.5, 'Height of the drifts of snow, up to 1.6 m'),
  slope: share(0.3, 'How much the land rises to the back and to one side'),
  trees: share(0.55, 'How many firs stand at the sides'),
  snow_on: share(0.8, 'How much snow lies on trees and roofs'),
  lake: metres(0, 14, 0, 'Half length of a frozen lake; 0: none'),
  ice: share(0, 'Blocks of blue ice, up to a field of them'),
  rocks: share(0.35, 'Rocks that look out of the snow'),
  mountains: share(0.65, 'How high the mountains behind are'),
  aurora: share(0, 'Northern lights'),
  lamps: count(0, 5, 2, 'Lanterns on posts along the path'),
  clouds: share(0.35, 'How many clouds stand in the sky'),
};

export const SNOWFIELD = setKind({
  id: 'SNOWFIELD',
  name: 'Snowfield',
  description:
    'Open land in deep snow with a trodden path: a cabin at the edge of a fir wood, a camp on the ice ' +
    'under northern lights, or a pass between peaks',
  variants: {
    CABIN: { note: 'a cabin with smoke, a fence, a snowman, firs with snow on them' },
    POLAR_CAMP: {
      note: 'night on the ice: an igloo, a sledge, blocks of blue ice, stars and northern lights',
      params: {
        home: 'IGLOO',
        snowman: false,
        light: 'NIGHT',
        aurora: 0.8,
        ice: 0.7,
        trees: 0,
        slope: 0.05,
        mountains: 0.35,
        lamps: 1,
        lake: 9,
        rocks: 0,
        clouds: 0,
      },
    },
    PASS: {
      note: 'high up: steep snow, rocks, a tent, peaks all around in the light of the morning',
      params: {
        home: 'TENT',
        light: 'DAWN',
        slope: 0.9,
        trees: 0.08,
        rocks: 0.9,
        mountains: 1,
        snowman: false,
        lamps: 0,
        drifts: 0.8,
      },
      basics: { mist: 0.08 },
    },
    FROZEN_LAKE: {
      note: 'a lake of ice between firs at dusk, no house near',
      params: { home: 'NONE', light: 'DUSK', lake: 11, trees: 0.8, lamps: 3, snowman: false },
    },
  },
  basics: { size: 40, season: 'WINTER', density: 1, age: 0.4, mist: 0.15 },
  size: [18, 120],
  params,
  plan: (b, p) => plan(b, p),
});

interface Params {
  light: SetLight;
  home: 'CABIN' | 'IGLOO' | 'TENT' | 'NONE';
  snowman: boolean;
  drifts: number;
  slope: number;
  trees: number;
  snow_on: number;
  lake: number;
  ice: number;
  rocks: number;
  mountains: number;
  aurora: number;
  lamps: number;
  clouds: number;
}

function plan(b: SetBasics, p: Params): SetPlan {
  const night = p.light === 'NIGHT';
  const own: Palette = {
    ground: night ? '#c9d6ea' : '#f0f3f7',
    ground_b: night ? '#a9bddb' : '#d9e5f2',
    snow: night ? '#c6d3e6' : '#f7f9fc',
    path: night ? '#93a5c4' : '#c4d1e2',
    leaf: '#5d8160',
    conifer: '#4d7a63',
    rock: '#8d929b',
    rock_b: '#767b86',
    far: '#a9bccd',
    far_b: '#c3d1dd',
    water: '#a9cfe2',
  };
  const palette = makePalette(hourColors(p.light, own), b.palette);
  const lit = isDark(p.light);
  const { seed } = b;
  const hx = b.size / 2;
  const hy = b.size * 0.5;
  const k = b.size / 40;
  const s = new Planner(seed).rng(0x736e).chance(0.5) ? 1 : -1;
  const L: Vec2 = [-s * hx * 0.42, hy * 0.1];
  const lakeHalf: Vec2 = [Math.min(p.lake, hx * 0.8), Math.min(p.lake * 0.62, hy * 0.5)];
  const lakeAt = (x: number, y: number): number =>
    p.lake > 0 ? Math.hypot((x - L[0]) / lakeHalf[0], (y - L[1]) / lakeHalf[1]) : 9;
  const site: Site = new Site({
    seed,
    half: [hx, hy],
    reach: b.size * 3.6,
    cell: b.size / 96,
    land: (x, y) => {
      const n = site.noise;
      const up =
        p.slope *
        (3.4 * smoothstep(-0.2, 1.3, y / hy) +
          2.2 * smoothstep(0.35, 1.5, (s * x) / hx) +
          6 * smoothstep(1, 3, Math.hypot(x / hx, y / hy)) * (y > -hy ? 1 : 0.2));
      // long soft drifts across the wind
      const u = (x * 0.42 + y * 0.9) / (5.5 + 0.04 * b.size);
      const w = u + 0.7 * n.fractal(x / 13, y / 13, 1, { octaves: 2 });
      const f = w - Math.floor(w);
      const crest = f < 0.68 ? smoothstep(0, 0.68, f) : 1 - smoothstep(0.68, 1, f);
      const drift =
        1.6 *
        p.drifts *
        (0.2 + 0.8 * crest) *
        smoothstep(-0.35, 0.5, n.fractal(x / 19, y / 19, 4, { octaves: 2 }));
      const z =
        up +
        drift +
        1.1 * n.fractal(x / 34, y / 34, 2, { octaves: 2 }) +
        0.03 * n.noise3(x / 1.7, y / 1.7, 3);
      return z;
    },
  });
  const pl = new Planner(seed, site);
  const rng = pl.rng(0x7366);
  const eye = eyeOver(pl);

  let level = 0;
  if (p.lake > 0) {
    level = site.height(L[0], L[1]) - 0.35;
    site.addPad({
      at: L,
      half: [lakeHalf[0] + 1.8, lakeHalf[1] + 1.8],
      yaw: 0,
      round: true,
      shoulder: 4,
      z: level + 0.32,
      wavy: 0.15,
    });
    site.addPad({
      at: L,
      half: [lakeHalf[0] * 0.98, lakeHalf[1] * 0.98],
      yaw: 0,
      round: true,
      shoulder: 1.6,
      z: level - 0.2,
      wavy: 0.1,
    });
  }
  // ------------------------------------------------------------ where somebody lives
  const H: Vec2 = [s * hx * (p.home === 'CABIN' ? 0.34 : 0.26), hy * (p.home === 'CABIN' ? 0.42 : 0.24)];
  const yaw = -s * (p.home === 'CABIN' ? 0.42 : 0.34);
  const front: Vec2 = [Math.sin(yaw), -Math.cos(yaw)];
  const reach = { CABIN: 4.3, IGLOO: 3.4, TENT: 4, NONE: 0 }[p.home];
  const door: Vec2 = [H[0] + front[0] * reach, H[1] + front[1] * reach];
  if (p.home !== 'NONE')
    site.addPad({
      at: H,
      half: p.home === 'CABIN' ? [4.6, 4] : [4, 4],
      yaw,
      round: p.home !== 'CABIN',
      shoulder: 2.4,
    });
  const target: Vec2 = p.home === 'NONE' ? [s * hx * 0.3, hy * 0.7] : door;
  const line = smoothLine(
    [
      [-s * hx * 0.2, -hy * 2.2],
      [-s * hx * 0.12, -hy * 1.02],
      [s * hx * 0.1, -hy * 0.5],
      [s * hx * 0.02, -hy * 0.12],
      [target[0] + front[0] * 2.6, Math.min(target[1] - 1.2, target[1] + front[1] * 2.6)],
      target,
    ],
    0.6,
  );
  site.addWay(
    { key: 'path', kind: 'path', points: line, width: 0.9 },
    { depth: 0.16, shoulder: 0.45, ease: 3 },
  );

  // ------------------------------------------------------------ places and views
  const at = (t: number) => lineAt(line, t);
  const P = at(0.7);
  pl.mark('path', P.p[0], P.p[1], {
    radius: 0.9,
    yaw: facing([0, 0], [-P.dir[0], -P.dir[1]]) * 0.6,
    note: 'on the trodden path',
  });
  if (p.home !== 'NONE')
    pl.mark('door', door[0], door[1], {
      radius: 0.9,
      yaw,
      note: {
        CABIN: 'before the door of the cabin',
        IGLOO: 'before the passage of the igloo',
        TENT: 'before the tent',
      }[p.home],
    });
  const S: Vec2 = [P.p[0] + s * 3.2, P.p[1] + 1.2];
  pl.mark(p.snowman ? 'snowman' : 'snow', S[0] - s * 1.25, S[1] - 0.5, {
    radius: 0.8,
    note: p.snowman ? 'beside the snowman' : 'in the deep snow',
  });
  if (p.lake > 0)
    pl.mark('ice', L[0] + s * lakeHalf[0] * 0.35, L[1] - lakeHalf[1] * 0.3, {
      z: level,
      radius: 1.4,
      note: 'on the ice of the lake',
    });
  const h0 = site.height(H[0], H[1]);
  pl.camera('wide', eye([-s * hx * 0.36, -hy * 0.96], 1.75), [s * hx * 0.08, hy * 0.4, h0 + 1.6], {
    shot: 'WIDE',
    lens: 28,
    note: 'over the snow to the firs and the mountains',
    free: 0.5,
  });
  pl.camera(
    'medium',
    eye([P.p[0] - s * 2.6, P.p[1] - 5.4], 1.5),
    [P.p[0], P.p[1], site.height(P.p[0], P.p[1]) + 1.25],
    { shot: 'MEDIUM', lens: 42, note: 'somebody on the path', free: 0.8, reach: 1.4 },
  );
  pl.camera('low', eye([P.p[0] + s * 1.5, P.p[1] - 6.6], 0.42), [H[0], H[1], h0 + 1.9], {
    shot: 'LOW',
    lens: 26,
    note: 'from the snow, past the path',
    free: 0.6,
  });
  pl.camera(
    'reverse',
    eye([target[0] - s * 1.4, target[1] - 0.6], 1.75),
    [-s * hx * 0.1, -hy, site.height(0, -hy) + 1],
    {
      shot: 'REVERSE',
      lens: 30,
      note: p.home === 'NONE' ? 'back along the path' : 'from the door out over the snow',
      free: 0.5,
      reach: 0.8,
    },
  );
  pl.camera('high', eye([-s * hx * 0.85, -hy * 0.75], 9 * k + 1), [H[0] * 0.4, hy * 0.2, h0], {
    shot: 'HIGH',
    lens: 30,
    note: 'from above',
    free: 0.3,
    reach: 0.5,
  });

  // ------------------------------------------------------------ house and things
  const snow = p.snow_on;
  if (p.home === 'CABIN') {
    const cabin = pl.put(
      'cabin',
      'house',
      {
        width: 5.4,
        depth: 4.4,
        floors: 1,
        wall: 'BOARDS',
        roof: 'SHINGLE',
        shutters: true,
        flowers: false,
        snow,
        lit,
        seed: 1 + (seed % 5),
      },
      H[0],
      H[1],
      { label: 'Cabin', layer: 'structures', yaw, foot: 2, solid: { half: [3, 2.6] }, height: 5 },
    );
    namePart(pl, cabin, 'Cabin Window', ['glass', 'pane']);
    namePart(pl, cabin, 'Cabin Door', ['door']);
    if (lit)
      pl.lamp({
        key: 'window_light',
        label: 'Light of the Window',
        at: [H[0] + front[0] * 3.1, H[1] + front[1] * 3.1, cabin.at[2] + 1.6],
        energy: 120,
        color: '#ffb766',
        size: 0.6,
        night: true,
      });
    const q: Vec2 = [
      H[0] + Math.cos(yaw) * s * 4.2 + front[0] * 0.6,
      H[1] + Math.sin(yaw) * s * 4.2 + front[1] * 0.6,
    ];
    pl.put('wood_shed', 'lean_to', { width: 2.6, depth: 1.5, hold: 'WOOD', snow, seed: 2 }, q[0], q[1], {
      label: 'Wood Shed',
      layer: 'structures',
      yaw,
      foot: 1.4,
      solid: 1.3,
      height: 2.6,
    });
  } else if (p.home === 'IGLOO') {
    pl.put('igloo', 'igloo', { size: 3.8, lit, seed: 1 }, H[0], H[1], {
      layer: 'structures',
      yaw,
      foot: 1.6,
      solid: 2.4,
      height: 2,
    });
    if (lit)
      pl.lamp({
        key: 'igloo_light',
        label: 'Light in the Igloo',
        at: [H[0] + front[0] * 1.9, H[1] + front[1] * 1.9, site.height(H[0], H[1]) + 0.55],
        energy: 90,
        color: '#ffb05a',
        size: 0.3,
        night: true,
      });
  } else if (p.home === 'TENT')
    pl.put('tent', 'tent', { form: 'RIDGE', size: 3, seed: 1 }, H[0], H[1], {
      layer: 'structures',
      yaw,
      foot: 2.6,
      sink: 0.08,
      solid: 1.7,
      height: 1.6,
      tokens: { cloth_b: 'cloth', cloth: 'cloth_c' },
    });
  if (p.home !== 'NONE') {
    const q: Vec2 = [door[0] - s * 2.4, door[1] - 0.5];
    if (site.free(q[0], q[1], 0.7, 0.8, { way: 0.2 })) {
      const sledge = pl.put('sledge', 'sledge', { length: 1.4, seed: 1 }, q[0], q[1], {
        yaw: s * 0.7,
        foot: 0.35,
        solid: 0.7,
        height: 0.6,
      });
      pl.placesOf(sledge);
    }
  }
  if (p.home === 'IGLOO' || p.home === 'TENT') {
    const q: Vec2 = [door[0] + s * 2.9, door[1] - 1.8];
    if (site.free(q[0], q[1], 0.8, 0.8, { way: 0.4 })) {
      const camp = pl.put(
        'campfire',
        'campfire',
        { radius: 0.5, lit: lit || p.light === 'DAWN', seed: 1 },
        q[0],
        q[1],
        { foot: 0.4, solid: 0.7, height: 0.8 },
      );
      if (lit || p.light === 'DAWN')
        pl.lamp({
          key: 'fire_light',
          label: 'Fire Light',
          at: [q[0], q[1], camp.at[2] + 0.55],
          energy: lit ? 170 : 60,
          color: '#ff9440',
          size: 0.25,
          night: true,
        });
      pl.mark('fire', q[0] - s * 0.4, q[1] - 1.5, { radius: 0.7, yaw: Math.PI, note: 'at the fire' });
    }
  }
  if (p.snowman)
    pl.put('snowman', 'snowman', { height: 1.6, seed: 1 + (seed % 7) }, S[0], S[1], {
      yaw: -s * 0.35,
      foot: 0.3,
      sink: 0.03,
      solid: 0.55,
      height: 1.7,
    });
  for (let i = 0; i < p.lamps; i++) {
    const { p: q, dir } = at(0.3 + (0.62 * (i + 0.5)) / p.lamps);
    const side = i % 2 ? 1 : -1;
    const c: Vec2 = [q[0] + dir[1] * side * 1.15, q[1] - dir[0] * side * 1.15];
    const l: Vec2 = [q[0] + dir[1] * side * 0.77, q[1] - dir[0] * side * 0.77];
    if (!site.free(c[0], c[1], 0.2, 2, { gap: 0.1 })) continue;
    pl.put('lantern_post', 'lantern_post', { height: 2.1, lit, snow }, c[0], c[1], {
      label: 'Lantern',
      yaw: facing(c, q),
      solid: 0.25,
      height: 1.8,
    });
    if (lit)
      pl.lamp({
        key: 'lantern_light',
        label: 'Lantern Light',
        at: [l[0], l[1], site.height(c[0], c[1]) + 1.7],
        energy: 60,
        color: '#ffbc6e',
        size: 0.12,
        night: true,
      });
  }
  if (p.home === 'CABIN') {
    const f: Vec2[] = [
      [H[0] - s * 5.4, H[1] - 6.6],
      [H[0] - s * 1.6, H[1] - 7.6],
      [H[0] + s * 3, H[1] - 6.4],
      [Math.min(hx * 0.98, Math.abs(H[0] + s * 7)) * s, H[1] - 3],
    ];
    fence(pl, { line: smoothLine(f, 0.5), kind: 'RAIL', key: 'fence', label: 'Fence', age: b.age, snow });
  }
  if (p.lake > 0)
    lake(pl, {
      key: 'ice',
      label: 'Ice of the Lake',
      at: L,
      half: [lakeHalf[0] * 1.1, lakeHalf[1] * 1.1],
      level,
    });

  // ------------------------------------------------------------ firs, rocks, ice
  const dry = (x: number, y: number) => lakeAt(x, y) > 1.25;
  const firs = site.strew({
    salt: 81,
    half: [hx, hy],
    spacing: 3.2,
    density: (x, y) =>
      dry(x, y)
        ? clampNum(
            p.trees * (1.5 * smoothstep(0.25, 0.95, Math.max(Math.abs(x) / hx, (y / hy) * 1.04)) - 0.15),
            0,
            1,
          )
        : 0,
    accept: (x, y) => site.free(x, y, 0.9, 7, { way: 1.2, crown: 1.5 }),
    max: Math.round(46 * p.trees * k),
  });
  firs.forEach((q, i) => {
    const h = [7.5, 5.2, 9.4, 3.4, 6.4][(i * 3) % 5];
    pl.put(
      'fir',
      'conifer',
      { height: h, radius: r2(h * 0.25), snow, detail: q[1] > hy * 0.5 ? 1 : 0, seed: 1 + (i % 3) },
      q[0],
      q[1],
      { label: 'Fir', yaw: rng.range(0, 6), foot: 0.3, sink: 0.1, solid: 0.7, height: h },
    );
  });
  const stones = site.strew({
    salt: 82,
    half: [hx * 0.95, hy * 0.95],
    spacing: 4.2,
    density: (x, y) => (dry(x, y) ? 0.6 * p.rocks : 0),
    accept: (x, y) => site.free(x, y, 1, 1, { way: 0.5 }),
    max: Math.round(16 * p.rocks),
  });
  stones.forEach((q, i) => {
    const size = [1.2, 2.2, 0.9, 3][i % 4] * (0.8 + 0.3 * p.slope);
    pl.put(
      'rocks',
      'rock_group',
      { size, cuts: 0.75, snow: 0.55, moss: 0, seed: 1 + (i % 4), detail: 1 },
      q[0],
      q[1],
      {
        label: 'Rocks',
        yaw: rng.range(0, 6),
        foot: size * 0.35,
        sink: 0.1,
        solid: size * 0.5,
        height: size * 0.55,
      },
    );
  });
  if (p.ice > 0) {
    const blocks = site.strew({
      salt: 83,
      half: [hx * 0.98, hy * 0.98],
      spacing: 4,
      density: (x, y) => p.ice * (0.12 + 0.8 * smoothstep(0.45, 0.95, Math.max(Math.abs(x) / hx, y / hy))),
      accept: (x, y) => site.free(x, y, 1.1, 2.4, { way: 0.7 }),
      max: Math.round(26 * p.ice),
    });
    blocks.forEach((q, i) => {
      const w =
        [1.4, 2.6, 4, 1.9][i % 4] * (0.6 + 0.5 * smoothstep(0.3, 1, Math.hypot(q[0] / hx, q[1] / hy)));
      pl.put(
        'ice_block',
        'iceberg',
        { width: r2(w), height: r2(w * [0.75, 0.6, 0.85, 1][i % 4]), seed: 1 + (i % 5) },
        q[0],
        q[1],
        { label: 'Ice', yaw: rng.range(0, 6), foot: w * 0.3, solid: w * 0.45, height: w * 0.8 },
      );
    });
  }
  const fir = (h: number, v: number) => ({
    model: 'conifer',
    params: { height: h, radius: r2(h * 0.24), snow, detail: 2, seed: 1 + v },
  });
  if (p.trees > 0)
    woods(pl, {
      key: 'woods',
      label: 'Fir Woods',
      salt: 74,
      half: [hx * 3.4, hy * 3.4],
      spacing: 3.8,
      max: Math.round(700 * p.trees),
      size: 1.1,
      where: (x, y) =>
        clampNum(p.trees * 1.4, 0, 0.9) *
        smoothstep(0.42, 0.7, site.patch(x, y, 26 * k, 21)) *
        (y < -hy ? 0.4 : 1),
      trees: [fir(8, 0), fir(6, 1), fir(10, 2)],
      layer: 'backdrop',
    });
  if (p.mountains > 0.03)
    mountains(pl, {
      key: 'mountains',
      label: 'Mountains',
      salt: 65,
      from: b.size * 2.9,
      to: b.size * 7.5,
      arc: [0, 1.9],
      height: b.size * (0.7 + 2.3 * p.mountains),
      peak: -s * 0.42,
      saddle: s * (Math.PI - LOW_SUN * (Math.PI / 180)),
      snow: 0.02,
      sharp: 0.9,
      wood: 'far',
      mesh: [150, 18],
    });
  pl.ridge({
    key: 'hills',
    label: 'Hills',
    token: 'far_b',
    distance: b.size * 3.1,
    depth: b.size * 1.5,
    height: 13,
    wave: 90,
    sharp: 0.1,
    salt: 61,
  });

  const world = openSky(pl, b, {
    light: p.light,
    s,
    clouds: p.clouds,
    aurora: p.aurora,
    ground: '#b9c6d6',
    high: 74,
    low: LOW_SUN,
    elevation: p.light === 'DAY' ? 30 : undefined,
    moon: { azimuth: -s * 0.5, height: 0.36, size: 1 },
    change:
      p.light === 'DAY'
        ? { intensity: 5.6, ambient: 1.15 }
        : night
          ? { ambient: 0.95 }
          : p.light === 'DUSK'
            ? { ambient: 1.7, intensity: 2.6, zenith: '#33508f', horizon: '#f0ae90', ground: '#6a6f86' }
            : undefined,
  });
  const toPath = (x: number, y: number) => site.toWay(x, y, ['path']);
  const paints: GroundPaint[] = [
    { token: 'ground', mask: () => 1 },
    { token: 'ground_b', mask: (x, y) => 0.75 * smoothstep(0.4, 0.75, site.patch(x, y, 9 * k, 2)) },
    {
      token: 'path',
      mask: (x, y) =>
        0.85 * (1 - smoothstep(-0.1, 0.35, toPath(x, y) + 0.35 * (site.patch(x, y, 0.8, 4) - 0.5))),
    },
    {
      token: 'rock',
      mask: (x, y) =>
        0.75 * p.rocks * smoothstep(0.72, 1.05, site.slope(x, y, 0.8) + 0.3 * (site.patch(x, y, 3, 8) - 0.5)),
    },
  ];
  palette.ground = linearHex(pl.addGround(palette, paints, footShade(site)));
  return finish(pl, b, { ...p }, palette, [2 * hx, 2 * hy], world);
}
