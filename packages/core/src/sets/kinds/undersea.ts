import type { Vec2 } from '../../math/types';
import { clampNum, smoothstep } from '../../generate/builder';
import { choice, count, flag, metres, share } from '../props/define';
import { linearHex, makePalette, mixHex, type Palette } from '../palette';
import { Planner, daylight } from '../planner';
import { Site, smoothLine, type GroundPaint } from '../site';
import type { SetPlan } from '../types';
import { finish, r2, setKind, type SetBasics } from './define';
import { footShade } from './land';
import { eyeOver } from './outside';

/*
 * UNDERWATER: the floor of the sea. What is far away fades into the blue; shafts of light fall from the
 * surface, plants sway. A reef, a kelp forest, a shipwreck, or the deep with jellyfish that glow.
 */

const params = {
  depth: share(0.3, 'How deep: 0 just under the surface, bright turquoise; 1 the dark'),
  water: choice(['BLUE', 'TURQUOISE', 'GREEN', 'VIOLET'] as const, 'BLUE', 'Colour of the water'),
  corals: share(0.75, 'How many corals'),
  kelp: share(0.25, 'How much seaweed, up to a forest of it'),
  kelp_height: metres(0.5, 12, 3.4, 'Height of the seaweed'),
  rocks: share(0.55, 'How many rocks, some of them high'),
  arch: flag(true, 'An arch of rock to swim through'),
  wreck: flag(false, 'A wooden ship on the ground, broken open'),
  fish: count(0, 9, 4, 'Schools of fish'),
  jellyfish: count(0, 24, 0, 'Jellyfish that glow'),
  shells: share(0.5, 'Shells and starfish on the sand'),
  rays: share(0.7, 'Shafts of light from the surface'),
  bubbles: flag(true, 'Strings of bubbles'),
};

export const UNDERWATER = setKind({
  id: 'UNDERWATER',
  name: 'Under Water',
  own_sky: 'lies under water: `depth`, `water` and `rays` of set.update light it',
  description:
    'The floor of the sea in blue light: a reef with corals and fish, a forest of kelp, a shipwreck in ' +
    'the sand, or the dark deep with jellyfish that glow',
  variants: {
    REEF: { note: 'corals of all colours about a sandy way, an arch of rock, fish' },
    KELP_FOREST: {
      note: 'tall kelp that sways, green light between the stems',
      params: { kelp: 1, kelp_height: 7, corals: 0.12, water: 'GREEN', arch: false, depth: 0.35 },
    },
    WRECK: {
      note: 'a wooden ship lies broken in the sand',
      params: { wreck: true, corals: 0.35, kelp: 0.35, arch: false, depth: 0.5 },
      basics: { size: 46 },
    },
    DEEP: {
      note: 'nearly dark: jellyfish and corals that glow',
      params: { depth: 1, jellyfish: 14, fish: 1, rays: 0, kelp: 0.1, corals: 0.5, water: 'VIOLET' },
    },
  },
  basics: { size: 36, season: 'SUMMER', density: 1, age: 0.5, mist: 0.4 },
  size: [16, 100],
  params,
  plan: (b, p) => plan(b, p),
});

interface Params {
  depth: number;
  water: 'BLUE' | 'TURQUOISE' | 'GREEN' | 'VIOLET';
  corals: number;
  kelp: number;
  kelp_height: number;
  rocks: number;
  arch: boolean;
  wreck: boolean;
  fish: number;
  jellyfish: number;
  shells: number;
  rays: number;
  bubbles: boolean;
}

/** The water overhead and in the distance, near the surface and in the deep. */
const WATERS: Record<Params['water'], [string, string, string]> = {
  BLUE: ['#7fdcf5', '#1f93cc', '#0b2a55'],
  TURQUOISE: ['#b4f5e4', '#37bdb8', '#0a3a4a'],
  GREEN: ['#b8f0b0', '#2f9c8c', '#0d3338'],
  VIOLET: ['#b9b4ff', '#5468c8', '#141440'],
};

const CORAL_COLORS = [
  { coral: 'coral', coral_b: 'coral_b' },
  { coral: 'coral_c', coral_b: 'petal_c' },
  { coral: 'coral_d', coral_b: 'petal' },
  { coral: 'petal_b', coral_b: 'coral_b' },
  { coral: 'crystal', coral_b: 'crystal_b' },
] as const;

function plan(b: SetBasics, p: Params): SetPlan {
  const [top, mid, deep] = WATERS[p.water];
  const d = p.depth;
  const haze = mixHex(mid, deep, d * 0.85);
  const own: Palette = {
    ground: mixHex('#ecd9ae', haze, 0.12 + 0.3 * d),
    ground_b: mixHex('#d2bb8d', haze, 0.18 + 0.3 * d),
    path: mixHex('#f7e8c4', haze, 0.08 + 0.3 * d),
    rock: mixHex('#8d8791', haze, 0.2),
    rock_b: mixHex('#716f80', haze, 0.25),
    moss: mixHex('#7f9e62', haze, 0.2),
    far: mixHex('#6d8391', haze, 0.55),
    far_b: mixHex('#6d8391', haze, 0.8),
    kelp: p.water === 'GREEN' ? '#9aa840' : '#8a9f48',
  };
  const palette = makePalette(own, b.palette);
  const { seed } = b;
  const hx = b.size / 2;
  const hy = b.size * 0.52;
  const k = b.size / 36;
  const s = new Planner(seed).rng(0x7573).chance(0.5) ? 1 : -1;
  const site: Site = new Site({
    seed,
    half: [hx, hy],
    reach: b.size * 2.6,
    cell: b.size / 96,
    land: (x, y) => {
      const n = site.noise;
      const rim = smoothstep(0.55, 1.5, Math.hypot(x / hx, (y - hy * 0.1) / hy));
      const ripple =
        0.035 *
        Math.sin((x * 0.5 + y) * 4.2 + 2.4 * n.noise3(x / 2.6, y / 2.6, 3)) *
        smoothstep(1.2, 0.6, rim);
      return (
        0.9 * n.fractal(x / 15, y / 15, 1, { octaves: 2 }) +
        ripple +
        rim *
          (1.4 + 3.2 * Math.max(0, n.fractal(x / 17, y / 17, 5, { octaves: 2 }))) *
          (y > -hy * 0.5 ? 1 : 0.35)
      );
    },
  });
  const pl = new Planner(seed, site);
  const rng = pl.rng(0x7574);
  const eye = eyeOver(pl);

  // ------------------------------------------------------------ the open way over the sand
  const M: Vec2 = [s * hx * 0.04, -hy * 0.1];
  const line = smoothLine(
    [
      [-s * hx * 0.2, -hy * 1.7],
      [-s * hx * 0.12, -hy * 0.9],
      M,
      [-s * hx * 0.22, hy * 0.42],
      [s * hx * 0.02, hy * 1.05],
      [-s * hx * 0.1, hy * 1.9],
    ],
    0.7,
  );
  site.addWay(
    { key: 'sand_way', kind: 'path', points: line, width: 2.6 },
    { depth: 0.08, shoulder: 1.6, ease: 6 },
  );
  const A: Vec2 = [-s * hx * 0.22, hy * 0.42];
  if (p.arch) site.addPad({ at: A, half: [5.5, 2.4], yaw: 0, round: true, shoulder: 3, wavy: 0.4 });
  const W: Vec2 = [s * hx * 0.26, hy * 0.42];
  const ship = Math.min(20, b.size * 0.42);
  if (p.wreck)
    site.addPad({ at: W, half: [ship * 0.3, ship * 0.3], yaw: 0, round: true, shoulder: 7, wavy: 0.5 });

  // ------------------------------------------------------------ places and views
  const zM = site.height(M[0], M[1]);
  pl.mark('sand', M[0], M[1], { radius: 1.2, note: 'on the open sand' });
  pl.mark('reef', M[0] + s * 4.2 * Math.min(1, k), M[1] + 2.4 * Math.min(1, k), {
    radius: 0.8,
    note: p.wreck ? 'beside the way, towards the wreck' : 'among what grows',
  });
  const c0: Vec2 = [-s * hx * 0.18, -hy * 0.62];
  pl.mark('front', c0[0], c0[1], { radius: 0.9, note: 'near the camera, on the sand' });
  pl.camera('wide', eye([-s * hx * 0.3, -hy * 0.96], 2), [s * hx * 0.06, hy * 0.4, zM + 2.4], {
    shot: 'WIDE',
    lens: 26,
    note: p.wreck ? 'over the sand to the wreck' : 'over the sand into the blue',
    free: 0.5,
  });
  pl.camera('medium', eye([M[0] - s * 2.2, M[1] - 5.2], 1.5), [M[0], M[1], zM + 1.3], {
    shot: 'MEDIUM',
    lens: 40,
    note: 'somebody on the sand',
    free: 0.8,
    reach: 1.4,
  });
  pl.camera('low', eye([M[0] + s * 1.8, M[1] - 6.6], 0.45), [p.arch ? A[0] : M[0], hy * 0.4, zM + 4], {
    shot: 'LOW',
    lens: 23,
    note: 'from the sand up into the light',
    free: 0.55,
  });
  pl.camera('reverse', eye([M[0] - s * 1.6, M[1] + 5], 1.7), [M[0] + s * 1.2, -hy, zM + 1.4], {
    shot: 'REVERSE',
    lens: 28,
    note: 'back over the sand',
    free: 0.5,
  });
  pl.camera('high', eye([-s * hx * 0.6, -hy * 0.7], 8 * k), [0, hy * 0.2, zM], {
    shot: 'HIGH',
    lens: 26,
    note: 'as a fish sees it',
    free: 0.35,
    reach: 0.5,
  });

  // ------------------------------------------------------------ rock, wreck
  if (p.arch) {
    pl.put(
      'rock_arch',
      'butte',
      { form: 'ARCH', width: 11, depth: 2.6, height: 6.4, seed: 3 + (seed % 5) },
      A[0],
      A[1],
      {
        label: 'Rock Arch',
        layer: 'structures',
        yaw: s * 0.3,
        foot: 1.6,
        sink: 0.6,
        tokens: { mesa: 'rock', mesa_b: 'rock_b', mesa_c: 'rock' },
      },
    );
    for (const q of [-1, 1])
      site.addSolid({
        key: 'rock_arch',
        at: [A[0] + q * 4.9 * Math.cos(s * 0.3), A[1] + q * 4.9 * Math.sin(s * 0.3)],
        half: [2.1, 2.1],
        yaw: 0,
        round: true,
        height: 5,
      });
    pl.mark('arch', A[0] + s * 0.4, A[1] - 3.6, { radius: 0.9, note: 'before the arch of rock' });
  }
  if (p.wreck) {
    pl.put('wreck', 'wreck', { length: r2(ship), seed: 1 + (seed % 6) }, W[0], W[1], {
      label: 'Shipwreck',
      layer: 'structures',
      yaw: s * 1.05,
      foot: 2.5,
      sink: 0.35,
      solid: { half: [ship * 0.2, ship * 0.5] },
      height: 5,
    });
    pl.mark('wreck', W[0] - s * ship * 0.28, W[1] - ship * 0.3, {
      radius: 0.9,
      yaw: Math.PI * 0.85,
      note: 'before the broken side of the wreck',
    });
  }
  const edge = (x: number, y: number): number => Math.max(Math.abs(x) / hx, (y / hy) * 1.05);
  const big = site.strew({
    salt: 41,
    half: [hx * 1.02, hy * 1.02],
    spacing: 5.5,
    density: (x, y) => p.rocks * smoothstep(0.45, 0.85, edge(x, y)),
    accept: (x, y) => site.free(x, y, 2, 3, { way: 1 }),
    max: Math.round(16 * p.rocks),
  });
  big.forEach((q, i) => {
    const size = [3.4, 2.4, 4.6, 2][i % 4];
    pl.put(
      'high_rock',
      'rock_group',
      { size, cuts: 0.4, moss: 0.35, seed: 1 + (i % 4), detail: 0 },
      q[0],
      q[1],
      {
        label: 'High Rock',
        yaw: rng.range(0, 6),
        foot: size * 0.35,
        sink: 0.2,
        solid: size * 0.52,
        height: size * 0.7,
        scale: 1,
      },
    );
  });

  // ------------------------------------------------------------ corals
  const glow = d > 0.75;
  const reef = site.strew({
    salt: 42,
    half: [hx, hy],
    spacing: 1.45,
    density: (x, y) =>
      p.corals *
      (0.12 + 0.95 * smoothstep(0.42, 0.62, site.patch(x, y, 7, 24))) *
      smoothstep(0, 0.35, edge(x, y) + 0.25),
    accept: (x, y) => site.free(x, y, 0.55, 1.3, { way: 0.3 }),
    max: Math.round(170 * p.corals * Math.max(0.6, k)),
  });
  const forms = ['BRANCH', 'BRAIN', 'FAN', 'TUBES', 'TABLE', 'BRANCH', 'TUBES'] as const;
  const patchColor = (x: number, y: number): number => Math.floor(site.patch(x, y, 5, 27) * 7.99);
  reef.forEach((q, i) => {
    const form = forms[(i * 5) % 7];
    const size = r2([0.9, 0.6, 1.3, 0.75, 1.6][i % 5] * (form === 'TABLE' ? 1.3 : 1));
    const tone = glow && i % 2 ? 4 : (patchColor(q[0], q[1]) + (i % 3 === 0 ? 1 : 0)) % 4;
    pl.put('coral', 'coral', { form, size, seed: 1 + (i % 3) }, q[0], q[1], {
      label: 'Coral',
      yaw: rng.range(0, 6),
      foot: size * 0.18,
      sink: 0.04,
      solid: size * 0.4,
      height: size,
      tokens: CORAL_COLORS[tone],
    });
  });
  const far = site.strew({
    salt: 43,
    half: [hx * 1.9, hy * 1.9],
    spacing: 2.4,
    density: (x, y) => p.corals * 0.6 * smoothstep(0.42, 0.62, site.patch(x, y, 9, 25)),
    accept: (x, y) => edge(x, y) > 1.03 && site.free(x, y, 0.6, 1.4, { way: 0.6 }),
    max: Math.round(420 * p.corals),
  });
  if (far.length)
    pl.scatterMix(
      'far_corals',
      [
        { model: 'coral', params: { form: 'BRANCH', size: 1.3, seed: 4 } },
        { model: 'coral', params: { form: 'BRAIN', size: 1.1, seed: 2 }, tokens: CORAL_COLORS[1] },
        { model: 'coral', params: { form: 'TUBES', size: 1.2, seed: 2 }, tokens: CORAL_COLORS[2] },
      ],
      far,
      { label: 'Far Corals', size: 1, size_random: 0.35, sink: 0.05, foot: 0.2, layer: 'backdrop' },
    );

  // ------------------------------------------------------------ plants
  /** Not so close to a camera that it fills the picture. */
  const clear = (x: number, y: number, r: number): boolean =>
    pl.spots.every((c) => c.kind !== 'camera' || Math.hypot(c.at[0] - x, c.at[1] - y) > r);
  if (p.kelp > 0) {
    const h = p.kelp_height;
    const near = site.strew({
      salt: 44,
      half: [hx, hy],
      spacing: 1.5,
      density: (x, y) =>
        p.kelp *
        (0.15 + 0.85 * smoothstep(0.4, 0.62, site.patch(x, y, 8, 26))) *
        smoothstep(-0.05, 0.35, edge(x, y)),
      accept: (x, y) => clear(x, y, 4.5) && site.free(x, y, 0.4, h, { way: 0.35, crown: 0.4 }),
      max: Math.round(200 * p.kelp * Math.max(0.6, k)),
    });
    if (near.length)
      pl.scatterMix(
        'kelp',
        [
          { model: 'kelp', params: { height: r2(h), blades: 3, seed: 1 } },
          { model: 'kelp', params: { height: r2(h * 0.72), blades: 4, seed: 2 } },
          { model: 'kelp', params: { height: r2(h * 1.15), blades: 2, seed: 3 } },
        ],
        near,
        { label: 'Kelp', size: 0.95, size_random: 0.35, sink: 0.05, foot: 0.15 },
      );
    const more = site.strew({
      salt: 45,
      half: [hx * 1.8, hy * 1.8],
      spacing: 1.9,
      density: (x, y) => 0.8 * p.kelp * smoothstep(0.36, 0.6, site.patch(x, y, 9, 28)),
      accept: (x, y) => edge(x, y) > 1.03 && site.free(x, y, 0.4, h, { way: 0.6 }),
      max: Math.round(620 * p.kelp),
    });
    if (more.length)
      pl.scatterMix(
        'far_kelp',
        [{ model: 'kelp', params: { height: r2(h * 1.1), blades: 2, detail: 1, seed: 4 } }],
        more,
        { label: 'Far Kelp', size: 1, size_random: 0.35, sink: 0.05, foot: 0.15, layer: 'backdrop' },
      );
  }
  const weed = site.strew({
    salt: 46,
    half: [hx * 1.05, hy * 1.05],
    spacing: 0.85,
    density: (x, y) => b.density * (0.1 + 0.5 * p.kelp) * smoothstep(0.4, 0.66, site.patch(x, y, 4.5, 29)),
    accept: (x, y) => site.free(x, y, 0.2, 0.5, { way: 0.15, views: false }),
    max: 700,
  });
  if (weed.length)
    pl.scatterMix(
      'seagrass',
      [
        {
          model: 'grass',
          params: { height: 0.5, width: 0.045, blades: 14, seed: 3 },
          tokens: { grass: 'moss', grass_b: 'moss' },
        },
      ],
      weed,
      { label: 'Sea Grass', size: 1, size_random: 0.45, sink: 0.02, foot: 0.05 },
    );
  const pebbles = site.strew({
    salt: 47,
    half: [hx * 0.95, hy * 0.95],
    spacing: 2.6,
    density: () => 0.6 * p.rocks,
    accept: (x, y) => site.free(x, y, 0.5, 0.5, { way: 0.1 }),
    max: Math.round(26 * p.rocks),
  });
  pebbles.forEach((q, i) => {
    const size = [0.6, 1.1, 0.45][i % 3];
    pl.put('rocks', 'rock_group', { size, cuts: 0.3, moss: 0.4, seed: 1 + (i % 4), detail: 1 }, q[0], q[1], {
      label: 'Rocks',
      yaw: rng.range(0, 6),
      foot: size * 0.35,
      sink: 0.06,
      solid: size * 0.5,
      height: size * 0.5,
    });
  });
  if (p.shells > 0) {
    const shells = site.strew({
      salt: 48,
      half: [hx * 0.7, hy * 0.8],
      spacing: 1.6,
      density: () => 0.35 * p.shells,
      accept: (x, y) => site.free(x, y, 0.25, 0.2, { way: -0.6, views: false }),
      max: Math.round(24 * p.shells),
    });
    shells.forEach((q, i) =>
      pl.put(
        'shell',
        'seashell',
        {
          form: (['STAR', 'CONCH', 'STAR', 'CLAM'] as const)[i % 4],
          size: [0.32, 0.26, 0.24, 0.42][i % 4],
          seed: 1,
        },
        q[0],
        q[1],
        {
          label: 'Shell',
          yaw: rng.range(0, 6),
          foot: 0.08,
          tokens: i % 3 === 1 ? { coral_b: 'petal_c' } : undefined,
        },
      ),
    );
  }

  // ------------------------------------------------------------ what swims
  for (let i = 0; i < p.fish; i++) {
    const a = rng.range(-0.9, 0.9);
    const r = hy * rng.range(0.1, 0.75);
    const q: Vec2 = [Math.sin(a) * hx * 0.75, r];
    const radius = [1.6, 1.1, 2.1, 0.9][i % 4];
    // over the heads of whoever walks there
    const z = site.height(q[0], q[1]) + Math.max(rng.range(2.2, 4.6), radius + 2);
    pl.put(
      'fish_school',
      'fish_school',
      {
        count: [36, 22, 54, 14][i % 4],
        radius,
        fish: [0.24, 0.32, 0.2, 0.44][i % 4],
        seed: 1 + (i % 6),
      },
      q[0],
      q[1],
      {
        label: 'School of Fish',
        layer: 'dressing',
        z,
        yaw: (i % 2 ? 1 : -1) * rng.range(1.2, 1.9),
        tokens: [undefined, { fish: 'cloth_c' }, { fish: 'coral' }, { fish: 'coral_d' }][i % 4],
      },
    );
  }
  for (let i = 0; i < p.jellyfish; i++) {
    const q: Vec2 = [rng.spread(hx * 0.85), -hy * 0.25 + rng.next() * hy * 1.1];
    const size = [0.9, 0.55, 1.4, 0.4][i % 4];
    const z = site.height(q[0], q[1]) + size * 1.6 + rng.range(1.2, 6);
    if (site.inView(q[0], q[1], size, 9) && Math.hypot(q[0] - M[0], q[1] - M[1]) < 3.5) continue;
    pl.put('jellyfish', 'jellyfish', { size, seed: 1 + (i % 4) }, q[0], q[1], {
      label: 'Jellyfish',
      layer: 'dressing',
      z,
      tokens: i % 3 === 1 ? { jelly: 'crystal' } : undefined,
    });
    if (i < 5)
      pl.lamp({
        key: 'jelly_light',
        label: 'Light of a Jellyfish',
        at: [q[0], q[1], z - size],
        energy: 130 * size,
        color: i % 3 === 1 ? '#8fe0ff' : '#ff9ad8',
        size: 0.5,
        shadow: false,
      });
  }
  if (p.bubbles)
    for (let i = 0; i < 4; i++) {
      const q: Vec2 = [(i % 2 ? 1 : -1) * hx * rng.range(0.25, 0.6), hy * rng.range(0, 0.7)];
      pl.put('bubbles', 'bubbles', { height: 5, count: 18, size: 0.07, seed: 1 + i }, q[0], q[1], {
        layer: 'dressing',
        sink: -0.05,
      });
    }
  if (p.rays > 0)
    for (let i = 0; i < 4; i++) {
      const q: Vec2 = [(i - 1.5) * hx * 0.52 + rng.spread(hx * 0.1), hy * [0.35, 0.75, 0.1, 0.6][i]];
      const h = 13;
      pl.put(
        'sun_rays',
        'sun_rays',
        {
          length: h - 2.6,
          spread: r2(hx * 0.42),
          count: Math.max(1, Math.round(5 * p.rays)),
          lean: 0.16,
          seed: 1 + i,
        },
        q[0],
        q[1],
        {
          label: 'Rays of Light',
          layer: 'dressing',
          z: site.height(q[0], q[1]) + h,
          yaw: s > 0 ? 0 : Math.PI,
        },
      );
    }

  // ------------------------------------------------------------ the blue
  pl.ridge({
    key: 'sea_mounts',
    label: 'Rocks in the Blue',
    token: 'far',
    distance: b.size * 1.25,
    depth: b.size * 0.5,
    height: b.size * 0.36,
    wave: b.size * 0.7,
    sharp: 0.45,
    salt: 61,
  });
  const world = daylight({
    azimuth: s * 38,
    elevation: 66,
    sun: mixHex(top, '#ffffff', 0.45),
    zenith: mixHex(top, deep, d * 0.92),
    horizon: haze,
    ground: mixHex(mixHex('#c9b88c', mid, 0.5), deep, d),
    intensity: 5.4 * (1 - d) ** 1.5 + 0.12,
    ambient: 1.75 - 0.25 * d,
    mist: ((0.01 + 0.028 * b.mist) * (1 + 0.5 * d)) / Math.sqrt(k),
  });
  if (d > 0.6)
    pl.lamp({
      key: 'fill_light',
      label: 'Light in the Dark',
      type: 'AREA',
      at: [-s * hx * 0.3, -hy * 0.6, 9],
      rotation: [0.6, 0, 0],
      energy: 900 * (d - 0.4),
      color: top,
      size: 6,
      shadow: false,
    });
  const caustic = (x: number, y: number): number => {
    const n = site.noise;
    const v = Math.abs(n.noise3(x / 1.5 + 0.7 * n.noise3(x / 2.1, y / 2.1, 8), y / 1.5, 12));
    return smoothstep(0.13, 0.02, v);
  };
  const paints: GroundPaint[] = [
    { token: 'ground', mask: () => 1 },
    { token: 'ground_b', mask: (x, y) => 0.85 * smoothstep(0.42, 0.75, site.patch(x, y, 6 * k, 2)) },
    { token: 'path', mask: (x, y) => 0.6 * (1 - smoothstep(-0.6, 0.6, site.toWay(x, y, ['path']))) },
    { token: 'rock', mask: (x, y) => 0.7 * smoothstep(0.35, 0.7, site.slope(x, y, 1)) },
    // the net of light that small waves throw on the sand
    { token: 'path', mask: (x, y) => clampNum(0.75 * p.rays * (1 - d) * caustic(x, y), 0, 1) },
  ];
  palette.ground = linearHex(pl.addGround(palette, paints, footShade(site)));
  return finish(pl, b, { ...p }, palette, [2 * hx, 2 * hy], world);
}
