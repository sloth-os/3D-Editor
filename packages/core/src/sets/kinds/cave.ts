import type { Vec2, Vec3 } from '../../math/types';
import { clampNum, smoothstep } from '../../generate/builder';
import { GradientNoise } from '../../generate/noise';
import { choice, flag, metres, share } from '../props/define';
import { linearHex, makePalette, mixHex, type Palette } from '../palette';
import { Planner, daylight, facing } from '../planner';
import { Shape } from '../shape';
import { Site, lineAt, smoothLine, type GroundPaint } from '../site';
import type { SetPlan } from '../types';
import { finish, r2, setKind, type SetBasics } from './define';
import { footShade, lake } from './land';
import { eyeOver } from './outside';

/*
 * CAVE: a hall under the ground, closed all around, with its light from what is in it: crystals, a hole
 * in its roof, a fire, the lanterns of a mine, or the day before its mouth.
 */

const params = {
  height: metres(3.2, 24, 9, 'Height of the hall'),
  shaft: share(0, 'Daylight that falls through a hole in the roof, on grass and flowers below it'),
  crystals: share(0.7, 'Crystals that glow, and the light they give'),
  dripstones: share(0.6, 'Stones that grow from the floor and hang from the roof'),
  columns: share(0.5, 'Pillars from floor to roof'),
  pond: metres(0, 9, 4.2, 'Half length of a pool; 0: none'),
  mouth: flag(false, 'The mouth of the cave at the back, with the day before it'),
  mine: flag(false, 'Frames of timber, rails and a cart, with lanterns'),
  fire: flag(false, 'A fire with stones to sit on'),
  glow: choice(
    ['BLUE', 'VIOLET', 'GREEN', 'AMBER'] as const,
    'BLUE',
    'Colour of the crystals and of their light',
  ),
  brightness: share(0.5, 'How bright the dark is: light that is there without a source'),
  moss: share(0.25, 'Moss on the rock'),
  rocks: share(0.5, 'How many rocks lie on the floor'),
};

export const CAVE = setKind({
  id: 'CAVE',
  name: 'Cave',
  own_sky: 'lies under the ground: `shaft`, `glow` and `brightness` of set.update light it',
  description:
    'A hall under the ground: glowing crystals about a pool, a shaft of daylight on a green island, a ' +
    'mine with rails and lanterns, or a shelter with a fire near the mouth',
  variants: {
    CRYSTAL_HALL: { note: 'crystals glow about a still pool, pillars and hanging stones' },
    LIGHT_SHAFT: {
      note: 'the day falls through a hole in the roof on grass and flowers',
      params: { shaft: 1, crystals: 0.1, moss: 0.7, height: 12, pond: 5, columns: 0.3 },
    },
    MINE: {
      note: 'frames of timber, rails, a cart with ore, lanterns',
      params: {
        mine: true,
        crystals: 0.25,
        glow: 'AMBER',
        pond: 0,
        dripstones: 0.15,
        columns: 0,
        height: 5.4,
        moss: 0.05,
      },
      basics: { size: 20 },
    },
    SHELTER: {
      note: 'a low cave with a fire, the evening before its mouth',
      params: {
        fire: true,
        mouth: true,
        crystals: 0,
        pond: 0,
        dripstones: 0.3,
        columns: 0.2,
        height: 5.5,
        moss: 0.4,
      },
      basics: { size: 18 },
    },
  },
  basics: { size: 26, season: 'SUMMER', density: 1, age: 0.5, mist: 0.3 },
  size: [12, 70],
  params,
  plan: (b, p) => plan(b, p),
});

interface Params {
  height: number;
  shaft: number;
  crystals: number;
  dripstones: number;
  columns: number;
  pond: number;
  mouth: boolean;
  mine: boolean;
  fire: boolean;
  glow: 'BLUE' | 'VIOLET' | 'GREEN' | 'AMBER';
  brightness: number;
  moss: number;
  rocks: number;
}

const GLOW: Record<Params['glow'], [string, string]> = {
  BLUE: ['#62c8ec', '#bff2f8'],
  VIOLET: ['#a877f0', '#e4c8ff'],
  GREEN: ['#5fdc9a', '#ccffd9'],
  AMBER: ['#f2a63c', '#ffe3a0'],
};

function plan(b: SetBasics, p: Params): SetPlan {
  const own: Palette = {
    ground: '#8a8088',
    ground_b: '#756c79',
    path: '#a2958f',
    cave: p.mine || p.fire ? '#9a857a' : '#8b8496',
    cave_b: p.mine || p.fire ? '#b59d88' : '#a59db0',
    rock: '#8f8690',
    rock_b: '#77707e',
    moss: '#7c9a5a',
    water: p.glow === 'AMBER' ? '#3f6e78' : mixHex('#2f7f94', GLOW[p.glow][0], 0.25),
    crystal: GLOW[p.glow][0],
    crystal_b: GLOW[p.glow][1],
    grass: '#9cc25a',
  };
  const palette = makePalette(own, b.palette);
  const { seed } = b;
  const hx = b.size / 2;
  const hy = b.size * 0.52;
  const H = Math.min(p.height, b.size * 0.75);
  const s = new Planner(seed).rng(0x6361).chance(0.5) ? 1 : -1;
  // the hall reaches beyond the place, so that all cameras stand in it
  const [Rx, Ry] = [hx * 1.16, hy * 1.24];
  const wallN = new GradientNoise(new Planner(seed).rng(0x6377).int(0, 1 << 20));
  const ragged = (a: number): number =>
    1 + 0.12 * wallN.fractal(Math.cos(a) * 1.7, Math.sin(a) * 1.7, 3, { octaves: 2 });
  /** 0 in the middle, 1 at the wall. */
  const out = (x: number, y: number): number => {
    const e = Math.hypot(x / Rx, y / Ry);
    return e / ragged(Math.atan2(y / Ry, x / Rx));
  };
  const L: Vec2 = [s * hx * 0.3, hy * 0.24];
  const pond: Vec2 = [Math.min(p.pond, hx * 0.5), Math.min(p.pond * 0.62, hy * 0.36)];
  const light: Vec2 =
    p.pond > 0 ? [L[0] - s * pond[0] * 0.1, L[1] + pond[1] * 0.2] : [s * hx * 0.12, hy * 0.2];
  const site: Site = new Site({
    seed,
    half: [hx, hy],
    reach: b.size * 1.5,
    cell: b.size / 84,
    land: (x, y) => {
      const n = site.noise;
      const e = out(x, y);
      return (
        0.42 * n.fractal(x / 7, y / 7, 1, { octaves: 2 }) +
        0.05 * n.noise3(x / 1.3, y / 1.3, 2) +
        H * 0.24 * smoothstep(0.72, 1.06, e) ** 1.6
      );
    },
  });
  const pl = new Planner(seed, site);
  const rng = pl.rng(0x6376);
  const eye = eyeOver(pl);
  let level = 0;
  if (p.pond > 0) {
    level = -0.12;
    site.addPad({
      at: L,
      half: [pond[0] + 0.9, pond[1] + 0.9],
      yaw: 0,
      round: true,
      shoulder: 2,
      z: level + 0.2,
      wavy: 0.12,
    });
    site.addPad({
      at: L,
      half: [pond[0] * 0.86, pond[1] * 0.86],
      yaw: 0,
      round: true,
      shoulder: 0.9,
      z: level - 0.55,
    });
    // a green island under the hole in the roof
    if (p.shaft > 0)
      site.addPad({
        at: light,
        half: [1.5, 1.1],
        yaw: 0,
        round: true,
        shoulder: 0.9,
        z: level + 0.25,
        wavy: 0.2,
      });
    site.addSolid({
      key: 'pool',
      at: L,
      half: [pond[0] * 0.98, pond[1] * 0.98],
      yaw: 0,
      round: true,
      height: 0.1,
    });
  }
  const onPond = (x: number, y: number): number =>
    p.pond > 0 ? Math.hypot((x - L[0]) / pond[0], (y - L[1]) / pond[1]) : 9;

  // ------------------------------------------------------------ the way through
  const M: Vec2 =
    p.pond > 0
      ? [L[0] - s * (pond[0] * 0.75 + 1.5), L[1] - pond[1] * 0.72 - 1.5]
      : [-s * hx * 0.04, -hy * 0.06];
  const back: Vec2 = [-s * hx * 0.36, hy * 1.02];
  const line = smoothLine(
    p.mine
      ? // the way ends before the cart
        [[M[0], -hy * 1.1], M, [M[0], hy * 0.1], [M[0], hy * 0.34 - 2.4]]
      : [
          [-s * hx * 0.18, -hy * 1.08],
          [M[0] - s * 0.4, M[1] - hy * 0.36],
          M,
          [-s * hx * 0.34, hy * 0.46],
          [back[0], back[1] * 1.12],
        ],
    0.5,
  );
  site.addWay(
    { key: 'path', kind: 'path', points: line, width: 1.5 },
    { depth: 0.03, shoulder: 0.8, ease: 4 },
  );
  const way = (t: number) => lineAt(line, t);

  // ------------------------------------------------------------ places and views
  const zM = site.height(M[0], M[1]);
  pl.mark('path', M[0], M[1], { radius: 1.1, note: 'on the path in the middle of the cave' });
  const W: Vec2 =
    p.pond > 0
      ? [L[0] - s * pond[0] * 0.35, L[1] - pond[1] - 1.35]
      : [M[0] + (p.fire ? -s : s) * 3, M[1] + 0.8];
  pl.mark(p.pond > 0 ? 'pool' : 'side', W[0], W[1], {
    radius: 0.7,
    yaw: p.pond > 0 ? Math.PI : 0,
    note: p.pond > 0 ? 'at the edge of the pool, looking over it' : 'beside the path',
  });
  const e: Vec2 = p.mine ? [M[0] + s * 2.6, hy * 0.62] : way(0.8).p;
  pl.mark(p.mouth ? 'mouth' : 'back', e[0], Math.min(e[1], hy * 0.72), {
    radius: 0.8,
    note: p.mouth ? 'in the mouth of the cave, the light behind' : 'at the back, where the path goes on',
  });
  pl.camera('wide', eye([-s * hx * 0.3, -hy * 0.96], 1.75), [s * hx * 0.1, hy * 0.4, zM + H * 0.24], {
    shot: 'WIDE',
    lens: 22,
    note: 'the whole hall',
    free: 0.5,
    reach: 1.4,
  });
  pl.camera('medium', eye([M[0] - s * 1.8, M[1] - 4.4], 1.5), [M[0], M[1], zM + 1.3], {
    shot: 'MEDIUM',
    lens: 38,
    note: 'somebody on the path',
    free: 0.8,
    reach: 1.2,
  });
  pl.camera('low', eye([M[0] + s * 1.6, M[1] - 5.2], 0.4), [M[0], M[1] + 5, zM + H * 0.36], {
    shot: 'LOW',
    lens: 21,
    note: 'from the floor up to the roof',
    free: 0.55,
    reach: 1,
  });
  pl.camera('reverse', eye([M[0] - s * 1.6, M[1] + 4.2], 1.7), [M[0] + s * 0.8, -hy, zM + 1.2], {
    shot: 'REVERSE',
    lens: 24,
    note: 'from the back towards the front',
    free: 0.55,
    reach: 1,
  });
  pl.camera('high', eye([-s * hx * 0.62, -hy * 0.62], H * 0.42), [s * hx * 0.16, hy * 0.2, zM], {
    shot: 'HIGH',
    lens: 22,
    note: 'down into the hall',
    free: 0.35,
    reach: 0.6,
  });

  // ------------------------------------------------------------ walls and roof
  const shell = new Shape();
  const n = Math.max(36, Math.round((Math.PI * (Rx + Ry)) / 1.15));
  const m = 15;
  const roofAt = (x: number, y: number): number => {
    const q = clampNum(out(x, y), 0, 1);
    return (
      H * Math.sqrt(Math.max(0, 1 - q ** 2.6)) * (1 + 0.16 * wallN.fractal(x / 5, y / 5, 7, { octaves: 2 }))
    );
  };
  const hole = p.shaft > 0 ? 1 + 1.4 * p.shaft : 0;
  const S: Vec2 = [light[0], light[1]];
  const mouthA = Math.atan2(back[1] / Ry, back[0] / Rx);
  const mouthW = clampNum(3 / Rx, 0.14, 0.42);
  const mouthH = 3.9;
  const shake = pl.rng(0x7368);
  const rows: number[][] = [];
  for (let j = 0; j <= m; j++) {
    const t = j / m;
    const row: number[] = [];
    // from the foot of the wall to the middle of the roof
    const r = Math.sqrt(1 - t ** 2.2) * 1.02;
    for (let i = 0; i < n; i++) {
      // no two stones alike: the net of the wall is shaken
      const loose = j > 0 && j < m ? 0.36 : 0;
      const a0 = ((i + (j % 2) * 0.5 + shake.spread(loose)) / n) * Math.PI * 2;
      const lift = shake.spread(loose * 0.5);
      const place = (a: number, up: number): Vec3 => {
        const g = ragged(a) * r;
        const [x, y] = [Math.cos(a) * Rx * g, Math.sin(a) * Ry * g];
        const bump = 1 + 0.09 * wallN.fractal(Math.cos(a) * 5, Math.sin(a) * 5, t * 4, { octaves: 3 });
        return [x * bump, y * bump, j === 0 ? -1.2 : roofAt(x, y) + up];
      };
      let v = place(a0, lift);
      if (p.mouth) {
        // the net follows the edge of the mouth
        const u = Math.atan2(Math.sin(a0 - mouthA), Math.cos(a0 - mouthA)) / mouthW;
        const e = Math.hypot(u, Math.max(0, v[2]) / mouthH);
        if (e > 0.72 && e < 1.3) {
          v = place(mouthA + (u / e) * mouthW, 0);
          if (j > 0) v[2] = Math.max(0, v[2] * 0 + Math.max(0, place(a0, lift)[2]) / e);
        }
      }
      shell.tint(
        (0.5 +
          0.5 * smoothstep(-0.35, 0.4, wallN.fractal(v[0] / 4, v[1] / 4, v[2] / 4 + 9, { octaves: 2 }))) *
          (1 - 0.3 * t) *
          shake.range(0.88, 1),
      );
      row.push(shell.vert(v));
    }
    rows.push(row);
  }
  for (let j = 0; j < m; j++)
    for (let i = 0; i < n; i++) {
      const k = (i + 1) % n;
      const [a, c, d, e] = [rows[j][i], rows[j][k], rows[j + 1][k], rows[j + 1][i]];
      // rows are set off by half a stone, so the diagonals change
      const tris =
        j % 2
          ? [
              [c, a, d],
              [d, a, e],
            ]
          : [
              [c, a, e],
              [c, e, d],
            ];
      for (const f of tris) {
        const q = f.reduce<Vec3>(
          (o, v) => {
            const u = shell.position(v);
            return [o[0] + u[0] / 3, o[1] + u[1] / 3, o[2] + u[2] / 3];
          },
          [0, 0, 0],
        );
        if (hole > 0 && Math.hypot(q[0] - S[0], q[1] - S[1]) < hole) continue;
        if (p.mouth) {
          const w = Math.atan2(q[1] / Ry, q[0] / Rx) - mouthA;
          if (Math.hypot(Math.atan2(Math.sin(w), Math.cos(w)) / mouthW, Math.max(0, q[2]) / mouthH) < 0.96)
            continue;
        }
        const v = wallN.fractal(q[0] / 3.5, q[1] / 3.5, q[2] / 2.4 + 5, { octaves: 2 });
        const green = v > 0.5 - 0.62 * p.moss && q[2] < H * 0.5;
        shell.face(f, green ? 2 : Math.abs(v) < 0.055 ? 1 : 0, false);
      }
    }
  if (Math.hypot(S[0], S[1]) > hole || hole === 0) {
    const top = shell.vert([0, 0, roofAt(0, 0)]);
    for (let i = 0; i < n; i++) shell.face([rows[m][(i + 1) % n], rows[m][i], top], 0, false);
  }
  pl.shape({
    key: 'cave_walls',
    label: 'Cave Walls',
    shape: shell,
    slots: ['cave', 'cave_b', 'moss'],
    one_sided: true,
  });

  // the day before the mouth: a glow, with hills in it
  if (p.mouth) {
    const glow = new Shape();
    const [ux, uy] = [Math.cos(mouthA), Math.sin(mouthA)];
    const [cx, cy] = [ux * Rx * 1.5, uy * Ry * 1.5];
    const at = (u: number, z: number, d = 0): Vec3 => [cx - uy * u + ux * d, cy + ux * u + uy * d, z];
    const w = Rx * 0.9;
    const steps = 6;
    for (let j = 0; j < steps; j++) {
      const z = (t: number) => -1 + 8 * t;
      const [t0, t1] = [j / steps, (j + 1) / steps];
      const v: number[] = [];
      for (const [u, t] of [
        [w, t0],
        [-w, t0],
        [-w, t1],
        [w, t1],
      ]) {
        glow.tint(1 - 0.45 * t);
        v.push(glow.vert(at(u, z(t))));
      }
      glow.face(v, 0, true);
    }
    for (let q = 0; q < 2; q++) {
      const h = (u: number) => 0.7 + 0.9 * (q ? 0.55 : 1) + 0.8 * wallN.noise3(u / 3.4, q * 3, 1);
      for (let i = 0; i < 18; i++) {
        const [u0, u1] = [-w + (2 * w * i) / 18, -w + (2 * w * (i + 1)) / 18];
        glow.tint(q ? 0.75 : 0.95);
        const d = -0.15 - q * 0.25;
        glow.face(
          [
            glow.vert(at(u1, -1, d)),
            glow.vert(at(u0, -1, d)),
            glow.vert(at(u0, h(u0), d)),
            glow.vert(at(u1, h(u1), d)),
          ],
          1 + q,
          false,
        );
      }
    }
    pl.shape({
      key: 'outside',
      label: 'Light Outside',
      layer: 'backdrop',
      shape: glow,
      slots: ['evening', 'far', 'far_b'],
    });
    pl.lamp({
      key: 'mouth_light',
      label: 'Light of the Evening',
      type: 'AREA',
      at: [ux * Rx * 1.12, uy * Ry * 1.12, 2.4],
      rotation: [Math.PI / 2 - 0.25, 0, Math.atan2(uy, ux) - Math.PI / 2 + Math.PI],
      energy: 420,
      color: '#ffb27a',
      size: 3,
    });
  }
  if (p.shaft > 0) {
    const top = roofAt(S[0], S[1]);
    pl.put(
      'sun_rays',
      'sun_rays',
      { length: r2(top * 1.02), spread: r2(hole * 2), count: 5, lean: 0.06, seed: 1 },
      S[0],
      S[1],
      { label: 'Rays of Light', z: top + 0.4, layer: 'dressing' },
    );
    pl.lamp({
      key: 'shaft_light',
      label: 'Daylight',
      type: 'SPOT',
      at: [S[0], S[1], top + 2.5],
      energy: 2600 * p.shaft * (H / 10) ** 2,
      color: '#fff0cf',
      size: 0.15,
      spot_deg: 40,
    });
    pl.lamp({
      key: 'shaft_bounce',
      label: 'Light from the Island',
      at: [S[0], S[1], 1.6],
      energy: 160 * p.shaft,
      color: '#e2f0b8',
      size: 1,
      shadow: false,
    });
  }

  // ------------------------------------------------------------ the pool
  if (p.pond > 0)
    lake(pl, {
      key: 'pool',
      label: 'Water of the Pool',
      at: L,
      half: [pond[0] * 1.12, pond[1] * 1.12],
      level,
    });

  // ------------------------------------------------------------ mine
  if (p.mine) {
    const total = 2 * hy * 1.02;
    const step = 3.4;
    const count = Math.floor(total / step);
    for (let i = 0; i < count; i++) {
      const y = -total / 2 + (i + 0.5) * step;
      const base = site.height(M[0], y);
      pl.put('rails', 'rails', { length: 3.42, seed: 1 + (i % 3) }, M[0], y, {
        label: 'Rails',
        layer: 'ground',
        z: base - 0.03,
      });
      if (y < -hy * 0.25 || y > hy * 0.96) continue;
      // frames stand behind where people act
      if (i % 2 === 0 || Math.abs(y - M[1]) < 1.5) continue;
      pl.put(
        'frame',
        'mine_frame',
        { width: 3.4, height: 2.9, lantern: true, lit: true, seed: 1 + i },
        M[0],
        y,
        { label: 'Mine Frame', layer: 'structures', z: base },
      );
      for (const q of [-1, 1])
        site.addSolid({
          key: 'frame',
          at: [M[0] + q * 1.75, y],
          half: [0.18, 0.18],
          yaw: 0,
          round: false,
          height: 3,
        });
      pl.lamp({
        key: 'lantern_light',
        label: 'Lantern Light',
        at: [M[0], y, base + 2.2],
        energy: 130,
        color: '#ffb25e',
        size: 0.12,
      });
    }
    const c: Vec2 = [M[0], hy * 0.34];
    pl.put('mine_cart', 'mine_cart', { load: p.crystals > 0.1 ? 'CRYSTAL' : 'ORE', seed: 1 }, c[0], c[1], {
      label: 'Mine Cart',
      z: site.height(c[0], c[1]) + 0.15,
      solid: { half: [0.7, 1] },
      height: 1.2,
    });
    const things: [string, string, Record<string, unknown>, Vec2, number, number][] = [
      ['barrel', 'barrel', { height: 0.9, seed: 1 }, [M[0] + s * 2.9, M[1] + 1.7], 0.45, 0],
      ['crate', 'crate', { size: [0.8, 0.6, 0.5], seed: 1 }, [M[0] + s * 3.8, M[1] + 1.2], 0.55, 0.3],
      ['sacks', 'sacks', { count: 3, seed: 1 }, [M[0] - s * 3.1, M[1] + 2.2], 0.7, 0],
    ];
    for (const [key, model, params, q, r, yaw] of things)
      if (site.free(q[0], q[1], r, 1, { way: 0.2 }))
        pl.put(key, model, params, q[0], q[1], { yaw, solid: r, height: 1, foot: 0.25 });
    pl.lamp({
      key: 'lantern_light',
      label: 'Lantern Light',
      at: [M[0] - s * 1, M[1] - 3.4, zM + 2.6],
      energy: 90,
      color: '#ffb25e',
      size: 0.3,
      shadow: false,
    });
  }

  // ------------------------------------------------------------ fire
  if (p.fire) {
    const F: Vec2 = [M[0] + s * 2.6, M[1] + 1.1];
    const camp = pl.put('campfire', 'campfire', { radius: 0.5, lit: true, seed: 1 }, F[0], F[1], {
      label: 'Fire',
      foot: 0.4,
      solid: 0.75,
      height: 0.8,
    });
    pl.lamp({
      key: 'fire_light',
      label: 'Fire Light',
      at: [F[0], F[1], site.height(F[0], F[1]) + 0.6],
      energy: 330,
      color: '#ff9440',
      size: 0.3,
      on: camp.key,
    });
    pl.mark('fire', F[0] - s * 0.1, F[1] + 1.55, { radius: 0.6, note: 'behind the fire' });
    for (const [i, a] of [0.35, 2.5].entries()) {
      const q: Vec2 = [F[0] + Math.cos(a) * 1.9 * s, F[1] + Math.sin(a) * 1.5];
      if (!site.free(q[0], q[1], 0.6, 0.6, { way: 0.2, views: false })) continue;
      const stone = pl.put(
        'seat_stone',
        'rock',
        { size: [0.95, 0.75, 0.5], cuts: 0.6, moss: 0, seed: 3 + i },
        q[0],
        q[1],
        { label: 'Stone to Sit On', sink: 0.04, solid: 0.55, height: 0.5, foot: 0.3 },
      );
      pl.mark(`stone_${i + 1}`, q[0], q[1], {
        z: stone.at[2] + 0.42,
        radius: 0,
        yaw: facing(q, F),
        note: 'on a stone at the fire (0.42 m high)',
      });
    }
  }

  // ------------------------------------------------------------ stones that grow, crystals, rocks
  const inside = (x: number, y: number, k: number): boolean => out(x, y) < k;
  const free = (x: number, y: number, r: number, h: number, w = 0.5): boolean =>
    inside(x, y, 0.93) && onPond(x, y) > 1.15 && site.free(x, y, r, h, { way: w });
  if (p.columns > 0) {
    const c = site.strew({
      salt: 31,
      half: [hx, hy],
      spacing: 4.4,
      density: (x, y) => p.columns * smoothstep(0.4, 0.62, out(x, y)),
      accept: (x, y) => free(x, y, 1, H, 0.8) && y > -hy * 0.5,
      max: Math.round(9 * p.columns),
    });
    c.forEach((q, i) => {
      const top = roofAt(q[0], q[1]);
      const h = r2(top - site.height(q[0], q[1]) + 0.7);
      if (h < 1.6) return;
      pl.put(
        'pillar',
        'dripstone',
        { height: h, radius: r2(0.4 + 0.045 * h), joined: true, seed: 1 + i },
        q[0],
        q[1],
        { label: 'Pillar', layer: 'structures', yaw: rng.range(0, 6), foot: 0.6, solid: 0.8, height: h },
      );
    });
  }
  if (p.dripstones > 0) {
    const up = site.strew({
      salt: 32,
      half: [hx, hy],
      spacing: 1.9,
      density: (x, y) =>
        p.dripstones *
        (0.12 + 0.75 * smoothstep(0.45, 0.8, out(x, y))) *
        smoothstep(0.35, 0.6, site.patch(x, y, 4, 14)),
      accept: (x, y) => free(x, y, 0.5, 1.8),
      max: Math.round(46 * p.dripstones),
    });
    up.forEach((q, i) => {
      const h = [1.5, 0.8, 2.3, 0.55, 1.1][i % 5];
      pl.put(
        'dripstone',
        'dripstone',
        { height: h, radius: r2(0.13 + h * 0.13), seed: 1 + (i % 5) },
        q[0],
        q[1],
        {
          label: 'Dripstone',
          yaw: rng.range(0, 6),
          foot: 0.45,
          sink: 0.05 + h * 0.03,
          solid: 0.35,
          height: h,
        },
      );
    });
    // what hangs may hang anywhere but before a camera and in the way of heads
    const down = pl.rng(33);
    const most = Math.round(90 * p.dripstones);
    for (let i = 0; i < most; i++) {
      const q: Vec2 = [down.spread(Rx * 0.86), down.spread(Ry * 0.86)];
      if (out(q[0], q[1]) > 0.86 || Math.hypot(q[0] - S[0], q[1] - S[1]) < hole + 0.9) continue;
      const top = Math.min(
        roofAt(q[0], q[1]),
        roofAt(q[0] + 0.5, q[1]),
        roofAt(q[0], q[1] + 0.5),
        roofAt(q[0] - 0.5, q[1]),
      );
      const h = Math.min([2.2, 1.1, 0.7, 1.6, 3.2][i % 5], top - site.height(q[0], q[1]) - 2.9);
      if (h < 0.45) continue;
      const z = top - h;
      if (
        pl.spots.some(
          (c) => c.kind === 'camera' && Math.hypot(c.at[0] - q[0], c.at[1] - q[1]) < 3 && c.at[2] > z - 1,
        )
      )
        continue;
      pl.put(
        'hanging_stone',
        'dripstone',
        { height: r2(h), radius: r2(0.1 + h * 0.11), hang: true, seed: 1 + (i % 4) },
        q[0],
        q[1],
        { label: 'Hanging Stone', layer: 'structures', z: top + 0.15, yaw: rng.range(0, 6) },
      );
    }
  }
  const glows: Vec3[] = [];
  if (p.crystals > 0) {
    const c = site.strew({
      salt: 34,
      half: [hx, hy],
      spacing: 2.2,
      density: (x, y) =>
        p.crystals *
        (0.1 +
          0.85 *
            Math.max(
              smoothstep(0.55, 0.85, out(x, y)),
              p.pond > 0 ? smoothstep(1.75, 1.3, onPond(x, y)) * 0.6 : 0,
            )) *
        smoothstep(0.22, 0.42, site.patch(x, y, 5, 15)),
      accept: (x, y) => free(x, y, 0.6, 1.4, 0.7),
      max: Math.round(46 * p.crystals),
    });
    // great ones behind the middle of the hall, where the pictures look
    const great: Vec2[] = [];
    for (const [x, y] of [
      [0.42, 0.5],
      [-0.3, 0.62],
      [0.1, 0.74],
      [-0.55, 0.3],
    ]) {
      const q: Vec2 = [s * hx * x, hy * y];
      if (p.crystals <= 0.35 || great.length > 2 || out(q[0], q[1]) > 0.86) continue;
      if (p.pond > 0 && onPond(q[0], q[1]) < 1.35) continue;
      if (site.free(q[0], q[1], 1.1, 0.3, { way: 0.4, views: false })) great.push(q);
    }
    great.forEach((q, i) => {
      const size = r2([2.8, 2.2, 1.7][i] * (0.7 + 0.4 * p.crystals) * (0.75 + H * 0.03));
      pl.put('great_crystals', 'crystals', { size, count: 11 - i * 2, seed: 1 + i }, q[0], q[1], {
        label: 'Great Crystals',
        yaw: i * 2,
        foot: 0.5,
        sink: 0.12,
        solid: size * 0.42,
        height: size,
      });
      pl.lamp({
        key: 'great_light',
        label: 'Light of the Great Crystals',
        at: [q[0] * 0.9, q[1] - size * 0.75, site.height(q[0], q[1]) + size * 0.8],
        energy: (620 * p.crystals + 80) * (size / 2.4),
        color: GLOW[p.glow][0],
        size: 0.6,
        shadow: false,
      });
    });
    c.filter((q) => great.every((g) => Math.hypot(q[0] - g[0], q[1] - g[1]) > 2)).forEach((q, i) => {
      const size = [1.5, 0.7, 2.6, 0.5, 1.1][i % 5] * (0.75 + H * 0.03);
      const z = site.height(q[0], q[1]);
      pl.put(
        'crystals',
        'crystals',
        { size: r2(size), count: [8, 5, 11, 4, 7][i % 5], seed: 1 + (i % 4) },
        q[0],
        q[1],
        { label: 'Crystals', yaw: rng.range(0, 6), foot: 0.2, sink: 0.05, solid: size * 0.42, height: size },
      );
      if (size > 0.8) glows.push([q[0] * 0.95, q[1] * 0.95, z + size * 0.75]);
    });
    // the light of the nearest few, one from the pool
    glows.sort((u, v) => Math.hypot(u[0] - M[0], u[1] - M[1]) - Math.hypot(v[0] - M[0], v[1] - M[1]));
    glows
      .filter((_, i) => i % 2 === 0 || glows.length < 5)
      .slice(0, 6 - great.length)
      .forEach((q) =>
        pl.lamp({
          key: 'crystal_light',
          label: 'Light of Crystals',
          at: q,
          energy: 260 * p.crystals + 60,
          color: GLOW[p.glow][0],
          size: 0.4,
          shadow: false,
        }),
      );
  }
  const stones = site.strew({
    salt: 35,
    half: [hx, hy],
    spacing: 2.4,
    density: (x, y) => 0.7 * p.rocks * smoothstep(0.25, 0.75, out(x, y)),
    accept: (x, y) => free(x, y, 0.8, 1),
    max: Math.round(26 * p.rocks),
  });
  stones.forEach((q, i) => {
    const size = [1, 1.7, 0.7, 2.3][i % 4];
    pl.put(
      'rocks',
      'rock_group',
      { size, cuts: 0.55, moss: r2(p.moss * 0.7), seed: 1 + (i % 4), detail: 1 },
      q[0],
      q[1],
      {
        label: 'Rocks',
        yaw: rng.range(0, 6),
        foot: size * 0.35,
        sink: 0.07,
        solid: size * 0.5,
        height: size * 0.55,
        tokens: { rock: 'cave' },
      },
    );
  });
  // what grows in the light
  if (p.shaft > 0) {
    const g = site.strew({
      salt: 36,
      mid: light,
      half: [hole * 2.6, hole * 2.6],
      spacing: 0.34,
      density: (x, y) =>
        b.density * smoothstep(1.5, 0.5, Math.hypot(x - light[0], y - light[1]) / (hole * 1.15)),
      accept: (x, y) =>
        (site.height(x, y) > (p.pond > 0 ? level + 0.05 : -9) &&
          site.free(x, y, 0.1, 0.4, { way: 0.1, views: false })) ||
        (p.pond > 0 && onPond(x, y) < 1 && site.height(x, y) > level + 0.05),
      max: 420,
    });
    if (g.length)
      pl.scatterMix(
        'grass',
        [
          { model: 'grass', params: { height: 0.3, seed: 1 } },
          { model: 'grass', params: { height: 0.2, seed: 2 } },
        ],
        g,
        { label: 'Grass', size: 1, size_random: 0.4, sink: 0.02, foot: 0.05 },
      );
    const f = g.filter((_, i) => i % 9 === 0);
    if (f.length)
      pl.scatterMix('flowers', [{ model: 'flowers', params: { form: 'DAISY', height: 0.3, seed: 1 } }], f, {
        label: 'Flowers',
        size: 1,
        size_random: 0.3,
        sink: 0.02,
        foot: 0.05,
      });
    if (p.pond > 0) {
      const v: Vec3 = [light[0] + 0.3 * s, light[1] + 0.25, 0];
      pl.put('island_tree', 'birch', { height: 3.4, radius: 1, leaves: 1, seed: 2 }, v[0], v[1], {
        label: 'Little Tree',
        foot: 0.2,
        sink: 0.05,
      });
    }
  }

  // ------------------------------------------------------------ light that is there without a source
  const tone = p.mine || p.fire ? '#4a4038' : mixHex('#33405c', GLOW[p.glow][0], 0.18 * p.crystals);
  const world = daylight({
    azimuth: s * 30,
    elevation: 70,
    zenith: tone,
    horizon: mixHex(tone, '#ffffff', 0.12),
    ground: mixHex(tone, '#000000', 0.35),
    intensity: 0,
    ambient: 0.5 + 2.7 * p.brightness,
    mist: 0.012 * b.mist * (26 / b.size) + 0.001,
    mist_color: mixHex(tone, '#000000', 0.25),
  });
  pl.lamp({
    key: 'fill_light',
    label: 'Light in the Dark',
    type: 'AREA',
    at: [-s * hx * 0.3, -hy * 0.55, Math.min(H * 0.75, 6)],
    rotation: [0.65, 0, 0],
    energy: (120 + 700 * p.brightness) * (b.size / 26) ** 2,
    color: p.mine || p.fire ? '#ffd2a0' : mixHex('#b7c8ff', GLOW[p.glow][1], 0.4),
    size: 6,
    shadow: false,
  });
  const paints: GroundPaint[] = [
    { token: 'ground', mask: () => 1 },
    { token: 'ground_b', mask: (x, y) => 0.85 * smoothstep(0.4, 0.75, site.patch(x, y, 5, 2)) },
    {
      token: 'path',
      mask: (x, y) =>
        0.7 *
        (1 - smoothstep(-0.3, 0.5, site.toWay(x, y, ['path']) + 0.8 * (site.patch(x, y, 1.4, 4) - 0.5))),
    },
    {
      token: 'moss',
      mask: (x, y) =>
        clampNum(
          0.9 * p.moss * smoothstep(0.45, 0.7, site.patch(x, y, 3.4, 5)) +
            (p.shaft > 0
              ? 0.95 * smoothstep(1.6, 0.6, Math.hypot(x - light[0], y - light[1]) / (hole * 1.2))
              : 0),
          0,
          1,
        ),
    },
  ];
  palette.ground = linearHex(pl.addGround(palette, paints, footShade(site), (x, y) => out(x, y) > 1.45));
  return finish(pl, b, { ...p }, palette, [2 * hx, 2 * hy], world);
}
