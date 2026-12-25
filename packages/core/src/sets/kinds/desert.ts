import type { Vec2 } from '../../math/types';
import { smoothstep } from '../../generate/builder';
import { count, flag, metres, share } from '../props/define';
import { linearHex, makePalette, mixHex, type Palette } from '../palette';
import { Planner, facing } from '../planner';
import { Site, smoothLine, type GroundPaint } from '../site';
import type { SetPlan } from '../types';
import { finish, r2, setKind, type SetBasics } from './define';
import { footShade, lake, shore } from './land';
import { isDark, lightChoice, type SetLight } from './light';
import { eyeOver, hourColors, openSky } from './outside';

/*
 * DESERT: dry land. A sea of dunes, red table rocks with tall cactus, the ruin of a temple in the sand,
 * or an oasis with palms, a pond and tents.
 */

const params = {
  light: lightChoice('DAY'),
  dunes: share(0.5, 'Height of the dunes, up to 7 m behind the place'),
  mesas: count(0, 9, 4, 'Red table rocks and towers behind the place'),
  arch: flag(false, 'An arch of rock beside the track'),
  cactus: share(0.6, 'How many cactus and dry bushes grow'),
  oasis: metres(0, 11, 0, 'Half length of a pond with palms and reeds; 0: none'),
  palms: count(0, 24, 0, 'Palms, at the pond or beside the track'),
  tents: count(0, 5, 0, 'Round tents of a caravan, a fire before them'),
  ruins: share(0, 'Columns, arches and a figure of an old temple'),
  bones: flag(true, 'Bones in the sand'),
  rocks: share(0.45, 'How many rocks lie about'),
  track: flag(true, 'A track with old ruts'),
  clouds: share(0.2, 'How many clouds stand in the sky'),
};

export const DESERT = setKind({
  id: 'DESERT',
  name: 'Desert',
  description:
    'Dry land under a wide sky: red table rocks and cactus, a sea of dunes, the ruin of a temple in the ' +
    'sand, or an oasis with palms and tents',
  variants: {
    RED_ROCKS: { note: 'a track between tall cactus, table rocks and towers of red stone' },
    DUNES: {
      note: 'nothing but sand in long waves, footprints of the wind, a skull',
      params: { dunes: 1, mesas: 0, cactus: 0.04, rocks: 0.05, track: false, light: 'GOLDEN' },
      basics: { size: 56 },
    },
    OASIS: {
      note: 'a pond with palms and reeds, round tents and a fire',
      params: { oasis: 7, palms: 14, tents: 3, mesas: 2, cactus: 0.1, dunes: 0.7, bones: false },
    },
    TEMPLE: {
      note: 'columns, arches and a figure half in the sand',
      params: { ruins: 0.9, mesas: 0, cactus: 0, dunes: 0.75, palms: 3, light: 'DUSK' },
    },
  },
  basics: { size: 48, season: 'SUMMER', density: 1, age: 0.6, mist: 0.12 },
  size: [22, 160],
  params,
  plan: (b, p) => plan(b, p),
});

interface Params {
  light: SetLight;
  dunes: number;
  mesas: number;
  arch: boolean;
  cactus: number;
  oasis: number;
  palms: number;
  tents: number;
  ruins: number;
  bones: boolean;
  rocks: number;
  track: boolean;
  clouds: number;
}

function plan(b: SetBasics, p: Params): SetPlan {
  const red = p.mesas > 2;
  const own: Palette = {
    ground: red ? '#d99a64' : '#e7bd7f',
    ground_b: red ? '#c98251' : '#d9a566',
    path: red ? '#e6b680' : '#efcf98',
    sand: red ? '#e0a871' : '#efca90',
    far: red ? '#b9735a' : '#d0a279',
    far_b: red ? '#c99a8a' : '#dcbd9e',
    stone: '#d9bd90',
    stone_b: '#a98a63',
    stone_c: '#ead2a6',
    rock: red ? '#b5714d' : '#c39a6c',
    rock_b: red ? '#94553c' : '#a27c55',
    grass: '#b9ab62',
    water: '#3f9f9c',
    moss: '#a3ab58',
  };
  // sand by moonlight is blue, not brown
  if (p.light === 'NIGHT')
    for (const t of ['ground', 'ground_b', 'path', 'sand', 'stone', 'stone_b', 'stone_c', 'moss'] as const)
      own[t] = mixHex(own[t]!, '#5f78a8', 0.42);
  const palette = makePalette(hourColors(p.light, own), b.palette);
  const lit = isDark(p.light);
  const { seed } = b;
  const hx = b.size / 2;
  const hy = b.size * 0.5;
  const k = b.size / 48;
  const s = new Planner(seed).rng(0x6465).chance(0.5) ? 1 : -1;
  const L: Vec2 = [s * hx * 0.3, hy * 0.14];
  const pond: Vec2 = [Math.min(p.oasis, hx * 0.62), Math.min(p.oasis * 0.62, hy * 0.4)];
  const site: Site = new Site({
    seed,
    half: [hx, hy],
    reach: b.size * 3.8,
    cell: b.size / 100,
    land: (x, y) => {
      const n = site.noise;
      const low = red ? 0.9 : 1;
      const rise = smoothstep(-0.1, 1.5, Math.hypot(x / hx, (y - 0.1 * hy) / hy));
      // dunes: long backs, a sharp crest, a steep lee
      const wave = (len: number, turn: number, salt: number): number => {
        const u =
          (x * Math.sin(turn) + y * Math.cos(turn)) / len +
          1.1 * n.fractal(x / (len * 2.2), y / (len * 2.2), salt, { octaves: 2 });
        const f = u - Math.floor(u);
        return f < 0.7 ? (f / 0.7) ** 1.5 : 1 - smoothstep(0.7, 1, f);
      };
      // before the place the land lies low, so that nothing stands between it and the audience
      const open = 0.3 + 0.7 * smoothstep(-0.25, 0.75, Math.max(y / hy, Math.abs(x) / hx - 0.75));
      const big =
        open *
        7 *
        p.dunes *
        low *
        wave(26 + b.size * 0.24, s * 0.5, 7) *
        (0.12 + 0.88 * rise) *
        smoothstep(-0.55, 0.3, n.fractal(x / 60, y / 60, 9, { octaves: 2 }));
      const small =
        (0.4 + 0.6 * open) * (0.25 + 0.7 * p.dunes) * wave(8.5, -s * 0.35, 11) * (0.3 + 0.7 * rise);
      return (
        big +
        small +
        0.7 * n.fractal(x / 30, y / 30, 2, { octaves: 2 }) +
        3 * smoothstep(1.4, 3.4, Math.hypot(x / hx, y / hy)) * n.fractal(x / 90, y / 90, 5, { octaves: 2 })
      );
    },
  });
  const pl = new Planner(seed, site);
  const rng = pl.rng(0x6466);
  const eye = eyeOver(pl);

  let level = 0;
  if (p.oasis > 0) {
    level = Math.min(site.height(L[0], L[1]), site.height(L[0] - s * pond[0], L[1] - pond[1])) - 0.2;
    site.addPad({
      at: L,
      half: [pond[0] + 2.2, pond[1] + 2.2],
      yaw: 0,
      round: true,
      shoulder: 5,
      z: level + 0.3,
      wavy: 0.12,
    });
    site.addPad({
      at: L,
      half: [pond[0] * 0.82, pond[1] * 0.82],
      yaw: 0,
      round: true,
      shoulder: 1.9,
      z: level - 0.7,
    });
  }
  const onPond = (x: number, y: number): number =>
    p.oasis > 0 ? Math.hypot((x - L[0]) / pond[0], (y - L[1]) / pond[1]) : 9;
  // the middle of the place, where the track goes and people stand
  const M: Vec2 =
    p.oasis > 0
      ? [L[0] - s * (pond[0] + 2.6) * 0.86, L[1] - pond[1] * 0.55 - 1.6]
      : [s * hx * 0.04, -hy * 0.12];
  const line = smoothLine(
    [
      [-s * hx * 0.3, -hy * 2.4],
      [-s * hx * 0.18, -hy * 1.05],
      [M[0] - s * 0.4, M[1] - hy * 0.4],
      M,
      p.oasis > 0 ? [M[0] - s * 1.2, M[1] + hy * 0.42] : [-s * hx * 0.14, hy * 0.42],
      [s * hx * 0.1, hy * 1.02],
      [-s * hx * 0.2, hy * 2.4],
    ],
    0.8,
  );
  site.addWay(
    { key: 'track', kind: 'path', points: line, width: p.track ? 2 : 1.4 },
    { depth: p.track ? 0.05 : 0, shoulder: 1.2, ease: 6 },
  );
  if (p.ruins > 0)
    site.addPad({
      at: [-s * hx * 0.24, hy * 0.26],
      half: [6.5, 5],
      yaw: 0,
      round: true,
      shoulder: 6,
      wavy: 0.6,
    });

  // ------------------------------------------------------------ places and views
  const zM = site.height(M[0], M[1]);
  pl.mark(p.track ? 'track' : 'dune', M[0], M[1], {
    radius: 1.3,
    note: p.track ? 'on the track, in the middle of the place' : 'on the sand',
  });
  const F: Vec2 = [M[0] - s * 5.2, M[1] + 2.6];
  pl.mark('sand', F[0] + s * 1.2, F[1] - 3.6, { radius: 1.1, note: 'in the sand beside it' });
  if (p.oasis > 0)
    pl.mark('pond', L[0] - s * (pond[0] + 0.9) * 0.62, L[1] - (pond[1] + 0.9) * 0.78 - 0.4, {
      radius: 0.7,
      yaw: s * 2.4,
      note: 'at the water',
    });
  pl.camera('wide', eye([-s * hx * 0.34, -hy * 0.98], 1.9), [s * hx * 0.05, hy * 0.3, zM + 2.4], {
    shot: 'WIDE',
    lens: 26,
    note: 'over the sand to the horizon',
    free: 0.5,
  });
  pl.camera('medium', eye([M[0] - s * 2.4, M[1] - 5.6], 1.5), [M[0], M[1], zM + 1.3], {
    shot: 'MEDIUM',
    lens: 40,
    note: 'somebody in the middle of the place',
    free: 0.8,
    reach: 1.4,
  });
  pl.camera('low', eye([M[0] + s * 2.2, M[1] - 7.4], 0.4), [M[0] - s * 1.6, M[1] + 8, zM + 3], {
    shot: 'LOW',
    lens: 24,
    note: 'from the sand, much sky',
    free: 0.6,
  });
  pl.camera('reverse', eye([M[0] + s * 1.2, M[1] + 8], 1.8), [-s * hx * 0.15, -hy, zM + 1.2], {
    shot: 'REVERSE',
    lens: 28,
    note: 'back along the way they came',
    free: 0.5,
  });
  pl.camera('high', eye([-s * hx * 0.8, -hy * 0.8], 11 * k), [0, hy * 0.16, zM], {
    shot: 'HIGH',
    lens: 28,
    note: 'from a high dune',
    free: 0.3,
    reach: 0.5,
  });

  // ------------------------------------------------------------ rock that towers
  if (p.arch) {
    const q: Vec2 = [-s * hx * 0.42, hy * 0.42];
    site.addPad({ at: q, half: [8, 3], yaw: 0, round: true, shoulder: 5, wavy: 0.6 });
    pl.put(
      'rock_arch',
      'butte',
      { form: 'ARCH', width: 15, depth: 3.6, height: 10, seed: 1 + (seed % 5) },
      q[0],
      q[1],
      {
        label: 'Rock Arch',
        layer: 'structures',
        yaw: s * 0.25,
        foot: 1.5,
        sink: 0.6,
        solid: { half: [8, 3] },
        height: 10,
      },
    );
    pl.mark('arch', q[0], q[1] - 5.4, { radius: 1, note: 'before the arch of rock' });
  }
  for (let i = 0; i < p.mesas; i++) {
    const a = -s * 0.5 + (i % 2 ? 1 : -1) * Math.ceil(i / 2) * 0.42 + rng.spread(0.1);
    const d = b.size * (i % 3 === 0 ? 1.15 : 1.75) * rng.range(0.92, 1.18);
    const tower = i % 3 === 2;
    const h = b.size * (tower ? 0.62 : 0.42) * rng.range(0.8, 1.15);
    const w = tower ? h * 0.72 : h * rng.range(1.7, 2.6);
    const q: Vec2 = [Math.sin(a) * d, Math.cos(a) * d];
    pl.put(
      'mesa',
      'butte',
      {
        form: tower ? 'TOWER' : 'TABLE',
        width: r2(w),
        depth: r2(w * 0.62),
        height: r2(h),
        detail: i % 3 === 0 ? 0 : 1,
        seed: 1 + ((seed + i * 3) % 40),
      },
      q[0],
      q[1],
      {
        label: tower ? 'Rock Tower' : 'Table Rock',
        layer: 'backdrop',
        yaw: rng.spread(0.5),
        sink: h * 0.1,
        foot: w * 0.3,
      },
    );
  }

  // ------------------------------------------------------------ ruins
  if (p.ruins > 0) {
    const R: Vec2 = [-s * hx * 0.24, hy * 0.26];
    const cols = 5;
    for (let i = 0; i < cols * 2; i++) {
      const row = i < cols ? 0 : 1;
      const q: Vec2 = [R[0] + ((i % cols) - (cols - 1) / 2) * 2.7, R[1] + (row ? 3.4 : -1.6)];
      if (rng.next() > 0.35 + 0.65 * p.ruins || !site.free(q[0], q[1], 0.7, 3)) continue;
      const h = 5.2;
      pl.put(
        'column',
        'column',
        {
          height: h,
          radius: 0.5,
          fluted: true,
          broken: r2([0, 0.35, 0.1, 0.65, 0, 0.5, 0, 0.8, 0.2, 0.45][i]),
          moss: 0,
          seed: 1 + (i % 6),
        },
        q[0],
        q[1],
        { label: 'Column', layer: 'structures', foot: 0.5, sink: 0.12, solid: 0.7, height: h },
      );
    }
    pl.put(
      'temple_arch',
      'arch',
      { width: 3.2, height: 5, broken: r2(0.4 * p.ruins), seed: 2 },
      R[0] - s * 0.2,
      R[1] + 6.6,
      { label: 'Arch', layer: 'structures', foot: 0.6, sink: 0.1, solid: 2.6, height: 5 },
    );
    pl.mark('temple', R[0], R[1] + 0.9, { radius: 1.2, note: 'between the columns' });
    const q: Vec2 = [R[0] + s * 8.6, R[1] + 1.4];
    if (site.free(q[0], q[1], 1.2, 3, { way: 0.4 }))
      pl.put('statue', 'statue', { height: 4.4, hold: 'STAFF', broken: true, seed: 3 }, q[0], q[1], {
        label: 'Figure in the Sand',
        layer: 'structures',
        yaw: -s * 0.5,
        tilt: [0.1, 0.16],
        sink: 0.7,
        foot: 0.8,
        solid: 1.3,
        height: 4,
      });
    const blocks = site.strew({
      salt: 92,
      half: [hx * 0.9, hy * 0.85],
      spacing: 3.4,
      density: (x, y) => p.ruins * Math.exp(-(((x - R[0]) / 9) ** 2) - ((y - R[1]) / 8) ** 2),
      accept: (x, y) => site.free(x, y, 0.8, 0.8, { way: 0.4, gap: 0.2 }),
      max: 14,
    });
    blocks.forEach((c, i) =>
      pl.put(
        'block',
        'stone_block',
        { width: r2(rng.range(0.7, 1.4)), depth: 0.7, height: 0.6, seed: 1 + (i % 4) },
        c[0],
        c[1],
        {
          label: 'Fallen Block',
          yaw: rng.range(0, 3),
          tilt: [rng.spread(0.16), rng.spread(0.16)],
          sink: 0.12,
          foot: 0.4,
          solid: 0.8,
          height: 0.6,
        },
      ),
    );
  }

  // ------------------------------------------------------------ a caravan
  const tentAt = Array.from({ length: p.tents }, (_, i): Vec2 => [
    M[0] - s * (6.4 + i * 3.6 + (i % 2) * 1.2),
    M[1] + 6.4 - i * 3.3 + (i > 2 ? 9 : 0),
  ]);
  const fire: Vec2 = [M[0] - s * 3.6, M[1] + 2.4];
  if (p.tents > 0) {
    site.addPad({ at: fire, half: [4, 4], yaw: 0, round: true, shoulder: 4, wavy: 0.6 });
    if (site.free(fire[0], fire[1], 0.8, 0.9, { way: 0.2 })) {
      const camp = pl.put('campfire', 'campfire', { radius: 0.55, lit: true, seed: 1 }, fire[0], fire[1], {
        foot: 0.4,
        solid: 0.75,
        height: 0.8,
      });
      if (lit)
        pl.lamp({
          key: 'fire_light',
          label: 'Fire Light',
          at: [fire[0], fire[1], camp.at[2] + 0.55],
          energy: 220,
          color: '#ff9440',
          size: 0.3,
          night: true,
          on: camp.key,
        });
      pl.mark('fire', fire[0] - s * 0.2, fire[1] + 1.6, { radius: 0.7, note: 'at the fire' });
    }
    tentAt.forEach((q, i) => {
      const size = [4.4, 3.6, 4][i % 3];
      if (
        Math.abs(q[0]) > hx * 0.96 ||
        Math.abs(q[1]) > hy * 0.96 ||
        !site.free(q[0], q[1], size * 0.55, 3, { way: 0.3, views: false })
      )
        return;
      const yaw = facing(q, fire);
      const tent = pl.put('tent', 'tent', { form: 'ROUND', size, open: true, seed: 1 + i }, q[0], q[1], {
        label: 'Tent',
        layer: 'structures',
        yaw,
        foot: size * 0.52,
        solid: size * 0.6,
        height: 3.4,
        tokens: i % 2 ? { cloth: 'cloth_c' } : undefined,
      });
      if (i === 0)
        pl.mark(
          'tent',
          q[0] + Math.sin(yaw) * (size * 0.5 + 1.1),
          q[1] - Math.cos(yaw) * (size * 0.5 + 1.1),
          { radius: 0.7, note: 'before the open tent' },
        );
      if (lit)
        pl.lamp({
          key: 'tent_light',
          label: 'Light in the Tent',
          at: [q[0], q[1], site.height(q[0], q[1]) + 1.5],
          energy: 90,
          color: '#ffb060',
          size: 0.3,
          night: true,
          on: tent.key,
        });
    });
    const things: [string, string, Record<string, unknown>, Vec2, number][] = [
      ['rug', 'sacks', { count: 3, seed: 2 }, [fire[0] - s * 2.6, fire[1] - 1.5], 0.8],
      ['jar', 'barrel', { height: 0.7, seed: 1 }, [fire[0] - s * 3.5, fire[1] - 0.7], 0.4],
      ['crate', 'crate', { size: [0.7, 0.5, 0.45], seed: 1 }, [fire[0] - s * 2.2, fire[1] + 2.6], 0.5],
    ];
    for (const [key, model, params, q, r] of things)
      if (site.free(q[0], q[1], r, 0.8, { way: 0.2 }))
        pl.put(key === 'rug' ? 'sacks' : key, model, params, q[0], q[1], {
          yaw: rng.range(0, 6),
          foot: 0.25,
          solid: r,
          height: 0.8,
        });
  }

  // ------------------------------------------------------------ what grows
  if (p.palms > 0) {
    const near = site.strew({
      salt: 93,
      half: [hx * 0.97, hy * 0.97],
      spacing: 2.6,
      density: (x, y) =>
        p.oasis > 0
          ? smoothstep(1.1, 1.3, onPond(x, y)) *
            smoothstep(2.2, 1.4, onPond(x, y)) *
            (y > L[1] - pond[1] * 0.5 ? 1 : 0.12)
          : 0.14 + 0.3 * smoothstep(0.3, 0.8, y / hy),
      accept: (x, y) => site.free(x, y, 0.7, 7, { way: 0.8, crown: 1.6 }),
      max: p.palms,
    });
    near.forEach((q, i) => {
      const h = [6.2, 4.4, 7.6, 5.3][i % 4];
      pl.put(
        'palm',
        'palm',
        { height: h, reach: 2.5, lean: [0.16, 0.3, 0.1, 0.24][i % 4], detail: 0, seed: 1 + (i % 4) },
        q[0],
        q[1],
        { label: 'Palm', yaw: rng.range(0, 6), foot: 0.2, sink: 0.08, solid: 0.4, height: h },
      );
    });
  }
  if (p.oasis > 0) {
    site.addSolid({
      key: 'pond',
      at: L,
      half: [pond[0] * 0.98, pond[1] * 0.98],
      yaw: 0,
      round: true,
      height: 0.1,
    });
    lake(pl, { key: 'pond', label: 'Pond', at: L, half: [pond[0] * 1.12, pond[1] * 1.12], level });
    shore(pl, {
      edge: (x, y) => (onPond(x, y) - 1) * pond[1],
      mid: L,
      half: [pond[0] + 2, pond[1] + 2],
      reeds: 0.7,
      stones: 0.6,
      winter: false,
    });
  }
  const cactus = site.strew({
    salt: 94,
    half: [hx * 1.0, hy * 1.0],
    spacing: 3.4,
    density: (x, y) =>
      onPond(x, y) < 1.6 ? 0 : p.cactus * (0.25 + 0.6 * smoothstep(0.35, 0.7, site.patch(x, y, 11, 23))),
    accept: (x, y) => site.free(x, y, 0.7, 3.4, { way: 0.7, crown: 0.6 }),
    max: Math.round(44 * p.cactus * Math.max(1, k)),
  });
  cactus.forEach((q, i) => {
    const o = [
      { form: 'TALL', height: 4.6, arms: 3 },
      { form: 'BARREL', height: 0.6, flowers: true },
      { form: 'PADS', height: 1.3, flowers: true },
      { form: 'TALL', height: 3.2, arms: 2 },
      { form: 'BARREL', height: 0.9 },
      { form: 'TALL', height: 5.6, arms: 4 },
      { form: 'PADS', height: 0.9 },
    ][i % 7];
    pl.put('cactus', 'cactus', { ...o, seed: 1 + (i % 5) }, q[0], q[1], {
      label: 'Cactus',
      yaw: rng.range(0, 6),
      foot: 0.15,
      sink: 0.04,
      solid: 0.4 + (o.form === 'TALL' ? 0.25 : 0),
      height: o.height,
    });
  });
  const far = site.strew({
    salt: 95,
    half: [hx * 3.2, hy * 3.2],
    spacing: 7,
    density: (x, y) => 0.55 * p.cactus * smoothstep(0.35, 0.65, site.patch(x, y, 24, 24)),
    accept: (x, y) =>
      Math.max(Math.abs(x) / hx, Math.abs(y) / hy) > 1.04 && site.free(x, y, 0.7, 4, { way: 0.9 }),
    max: Math.round(260 * p.cactus),
  });
  if (far.length)
    pl.scatterMix(
      'far_cactus',
      [
        { model: 'cactus', params: { form: 'TALL', height: 5, arms: 3, seed: 2 } },
        { model: 'cactus', params: { form: 'TALL', height: 3.6, arms: 1, seed: 3 } },
      ],
      far,
      { label: 'Far Cactus', size: 1, size_random: 0.35, sink: 0.08, foot: 0.2, layer: 'backdrop' },
    );
  const brush = site.strew({
    salt: 96,
    half: [hx * 1.5, hy * 1.5],
    spacing: 1.7,
    density: (x, y) =>
      b.density *
      (0.04 + 0.5 * (p.cactus + (p.oasis > 0 ? 0.35 : 0))) *
      Math.max(smoothstep(0.45, 0.8, site.patch(x, y, 7, 25)), 0.95 * smoothstep(1.8, 1.2, onPond(x, y))) *
      (onPond(x, y) > 1.1 ? 1 : 0),
    accept: (x, y) => site.free(x, y, 0.25, 0.4, { way: 0.15, views: false }),
    max: 1400,
  });
  if (brush.length)
    pl.scatterMix(
      'dry_grass',
      [
        { model: 'grass', params: { height: 0.34, seed: 1 }, tokens: { grass: 'grass' } },
        { model: 'grass', params: { height: 0.24, seed: 4 }, tokens: { grass: 'grass' } },
      ],
      brush,
      { label: 'Dry Grass', size: 1, size_random: 0.4, sink: 0.02, foot: 0.05 },
    );

  const stones = site.strew({
    salt: 97,
    half: [hx * 0.97, hy * 0.97],
    spacing: 3.2,
    density: (x, y) => 0.6 * p.rocks * (onPond(x, y) > 1.25 ? 1 : 0),
    accept: (x, y) => site.free(x, y, 0.8, 0.9, { way: 0.35 }),
    max: Math.round(30 * p.rocks),
  });
  stones.forEach((q, i) => {
    const size = [0.8, 1.5, 0.6, 2.4, 1.1][i % 5];
    pl.put('rocks', 'rock_group', { size, cuts: 0.5, moss: 0, seed: 1 + (i % 4), detail: 1 }, q[0], q[1], {
      label: 'Rocks',
      yaw: rng.range(0, 6),
      foot: size * 0.35,
      sink: 0.07,
      solid: size * 0.5,
      height: size * 0.5,
    });
  });
  if (p.bones) {
    const q: Vec2 = [M[0] + s * 2.5, M[1] - 0.9];
    if (site.free(q[0], q[1], 0.5, 0.5, { way: 0 }))
      pl.put('skull', 'bones', { form: 'SKULL', size: 0.62, seed: 1 }, q[0], q[1], {
        label: 'Skull',
        yaw: -s * 0.6,
        sink: 0.05,
        foot: 0.2,
        solid: 0.4,
        height: 0.4,
        tilt: [0.1, 0.12],
      });
    const c: Vec2 = [M[0] + s * hx * 0.42, M[1] + hy * 0.36];
    if (site.free(c[0], c[1], 1.4, 1.4))
      pl.put('ribs', 'bones', { form: 'RIBS', size: 3, seed: 1 }, c[0], c[1], {
        label: 'Ribs',
        yaw: s * 1,
        sink: 0.42,
        foot: 1.5,
        solid: 1.5,
        height: 1.3,
      });
  }

  pl.ridge({
    key: 'hills',
    label: red ? 'Red Hills' : 'Far Dunes',
    token: 'far',
    distance: b.size * 3.3,
    depth: b.size * 1.6,
    height: red ? 11 : 9,
    wave: red ? 60 : 85,
    sharp: red ? 0.35 : 0.05,
    salt: 61,
  });
  pl.ridge({
    key: 'far_hills',
    label: red ? 'Far Rocks' : 'Dunes at the Horizon',
    token: 'far_b',
    distance: b.size * 5.4,
    depth: b.size * 2,
    height: red ? 30 : 17,
    wave: red ? 120 : 160,
    sharp: red ? 0.55 : 0.05,
    salt: 62,
  });
  const world = openSky(pl, b, {
    light: p.light,
    s,
    clouds: p.clouds,
    ground: '#c79a69',
    stars: p.light === 'DUSK' ? 0.3 : undefined,
    high: 70,
    low: 116,
    elevation: p.light === 'DAY' ? 38 : undefined,
    change:
      p.light === 'DAY'
        ? { zenith: '#2f7ed0', horizon: '#c9e2ee', intensity: 7, ambient: 1.25 }
        : p.light === 'GOLDEN'
          ? { zenith: '#4a78b8', horizon: '#ffcf97' }
          : p.light === 'DUSK'
            ? { zenith: '#3b4f8f', horizon: '#f0ac86', ambient: 1.7, intensity: 2.4, ground: '#6b5a66' }
            : undefined,
  });
  const toTrack = (x: number, y: number) => site.toWay(x, y, ['path']);
  const paints: GroundPaint[] = [
    { token: 'ground', mask: () => 1 },
    { token: 'ground_b', mask: (x, y) => 0.8 * smoothstep(0.42, 0.75, site.patch(x, y, 13 * k, 2)) },
    {
      token: 'path',
      mask: (x, y) =>
        (p.track ? 0.85 : 0) *
        (1 - smoothstep(-0.2, 0.7, toTrack(x, y) + 0.8 * (site.patch(x, y, 1.7, 4) - 0.5))),
    },
    // two ruts
    {
      token: 'ground_b',
      mask: (x, y) => (p.track ? 0.55 : 0) * smoothstep(0.24, 0.08, Math.abs(toTrack(x, y) + 0.34)),
    },
    {
      token: 'moss',
      mask: (x, y) =>
        p.oasis > 0 ? 0.8 * smoothstep(1.9, 1.15, onPond(x, y) + 0.5 * (site.patch(x, y, 2.6, 5) - 0.5)) : 0,
    },
    { token: 'sand', mask: (x, y) => 0.6 * smoothstep(0.24, 0.42, site.slope(x, y, 0.7)) },
  ];
  palette.ground = linearHex(pl.addGround(palette, paints, footShade(site)));
  return finish(pl, b, { ...p }, palette, [2 * hx, 2 * hy], world);
}
