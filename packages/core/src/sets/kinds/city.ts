import type { Vec2, Vec3 } from '../../math/types';
import { addPrism, clampNum, smoothstep } from '../../generate/builder';
import { count, flag, metres, share } from '../props/define';
import { cityHeight, type CityShop, type CityStyle, type Motif } from '../props/city';
import { linearHex, makePalette, mixHex, type Palette, type SetToken } from '../palette';
import { Planner, mistDensity } from '../planner';
import { Shape } from '../shape';
import { Site, type GroundPaint } from '../site';
import type { SetPlan, SetWay } from '../types';
import { finish, r2, seasonColors, setKind, type SetBasics } from './define';
import { clouds } from './land';
import {
  cloudColor,
  hasStars,
  isDark,
  lightChoice,
  nightPalette,
  nightSky,
  placeLight,
  type SetLight,
} from './light';

/*
 * CITY_STREET: a street of today between tall houses, a crossing in its middle, shops, signs, cars, and at
 * its end a tower that closes the view. The street runs along Y, straight at the audience.
 */

const params = {
  light: lightChoice('DAY'),
  street: metres(6, 18, 9, 'Width of the roadway'),
  pavement: metres(2, 7, 3.4, 'Width of the pavements'),
  floors: count(2, 16, 5, 'Floors of most houses'),
  glass: share(0.15, 'Share of towers of glass and concrete among houses of brick and stone'),
  shops: share(0.75, 'How many houses have a shop'),
  signs: share(0.5, 'How many signs hang at the houses, bright when it is dark; billboards from 0.6 on'),
  cars: share(0.5, 'How many cars are parked at the kerb'),
  trees: share(0.5, 'How many trees stand in the pavement'),
  crossing: flag(true, 'Another street crosses it, with traffic lights and white stripes'),
  escapes: flag(true, 'Iron stairs before the houses of brick'),
  wet: share(0, 'Rain has fallen: dark, shining roadway and puddles'),
  tower: count(0, 40, 24, 'Floors of the tower at the end of the street; 0: none'),
  clouds: share(0.45, 'How many clouds stand in the sky'),
};

export const CITY_STREET = setKind({
  id: 'CITY_STREET',
  name: 'City Street',
  description:
    'A street of a big town: houses of brick, stone and glass with shops, signs, fire escapes, parked cars, ' +
    'trees, a crossing with traffic lights, a tower at its end',
  variants: {
    OLD_QUARTER: { note: 'brick and stone, fire escapes, shops with awnings, trees at the kerb' },
    DOWNTOWN: {
      note: 'wide, high and new: glass towers, few trees, a tower over all',
      params: {
        street: 13,
        pavement: 5,
        floors: 11,
        glass: 0.75,
        shops: 0.5,
        signs: 0.3,
        trees: 0.35,
        tower: 36,
        escapes: false,
      },
      basics: { size: 56 },
    },
    NEON: {
      note: 'night after the rain: signs of coloured light over a wet, narrow street',
      params: {
        light: 'NIGHT',
        street: 6.5,
        pavement: 2.6,
        signs: 1,
        shops: 1,
        wet: 0.9,
        trees: 0,
        cars: 0.35,
        tower: 18,
        floors: 6,
      },
      basics: { size: 36, mist: 0.25 },
    },
    SIDE_STREET: {
      note: 'low houses with stoops of stone, many trees, quiet; no crossing',
      params: {
        street: 7,
        floors: 4,
        glass: 0,
        shops: 0.25,
        signs: 0.12,
        trees: 1,
        crossing: false,
        tower: 0,
      },
      basics: { size: 34 },
    },
  },
  basics: { size: 42, season: 'SUMMER', density: 1, age: 0.4, mist: 0.15 },
  size: [28, 110],
  params,
  plan: (b, p) => plan(b, p),
});

interface Params {
  light: SetLight;
  street: number;
  pavement: number;
  floors: number;
  glass: number;
  shops: number;
  signs: number;
  cars: number;
  trees: number;
  crossing: boolean;
  escapes: boolean;
  wet: number;
  tower: number;
  clouds: number;
}

/** Height of the pavement over the roadway (m). */
const KERB = 0.14;
/** No more different houses than this: a long street repeats them. */
const MOST_HOUSES = 14;

function colors(b: SetBasics, p: Params): Palette {
  const season = seasonColors(b.season);
  const own: Palette = {
    ...season,
    ground: '#8f8d88',
    plaster: '#d9ceb8',
    paint: '#3f6f73',
    cloud: cloudColor(p.light),
    ...(b.season === 'WINTER' ? { snow: nightPalette(p.light, '#eef3f8') } : {}),
  };
  if (p.light === 'NIGHT' || p.light === 'STORM') own.glass = '#33475c';
  return own;
}

function plan(b: SetBasics, p: Params): SetPlan {
  const palette = makePalette(colors(b, p), b.palette);
  const winter = b.season === 'WINTER';
  const dark = isDark(p.light);
  const seed = b.seed;
  const hx = b.size / 2;
  const hy = b.size * 0.8;
  const half = p.street / 2;
  const face = half + p.pavement;
  const site: Site = new Site({
    seed,
    half: [hx, hy],
    reach: b.size * 3.2,
    cell: b.size / 40,
    land: () => 0,
  });
  const pl = new Planner(seed, site);
  const rng = pl.rng(0x6374);
  const s = pl.rng(0x6375).chance(0.5) ? 1 : -1;
  // the crossing street
  const yc = hy * 0.22;
  const cw = p.crossing ? Math.min(half, 4.5) : 0;
  const near = -hy * 1.75;
  const end = hy * 1.7;
  const main: SetWay = {
    key: 'street',
    kind: 'road',
    points: [
      [0, near],
      [0, end],
    ],
    width: p.street,
  };
  site.ways.push(main);
  if (p.crossing)
    site.ways.push({
      key: 'crossroad',
      kind: 'road',
      points: [
        [-hx * 3, yc],
        [hx * 3, yc],
      ],
      width: cw * 2,
    });

  // ------------------------------------------------------------ roadway and pavements
  const wet = p.wet > 0.35;
  const asphalt: SetToken = wet ? 'asphalt_wet' : 'asphalt';
  const g = pl.rng(0x7264);
  const road = new Shape();
  const strip = (x0: number, x1: number, y0: number, y1: number, z: number, mat: number, cell = 1.6) => {
    const nx = Math.max(1, Math.round((x1 - x0) / cell));
    const ny = Math.max(1, Math.min(160, Math.round((y1 - y0) / cell)));
    const base = road.vertexCount;
    for (let j = 0; j <= ny; j++)
      for (let i = 0; i <= nx; i++) {
        const [x, y] = [x0 + ((x1 - x0) * i) / nx, y0 + ((y1 - y0) * j) / ny];
        // worn where wheels run, dirt at the kerb
        const kerb = smoothstep(half - 0.7, half, Math.abs(x)) * (Math.abs(y - yc) < cw + 0.5 ? 0 : 1);
        road.tint(
          clampNum(0.93 - 0.16 * kerb + 0.2 * (site.patch(x, y, 4, 3) - 0.5) + 0.05 * g.spread(1), 0.4, 1),
        );
        road.vert([x, y, z]);
      }
    const W = nx + 1;
    for (let j = 0; j < ny; j++)
      for (let i = 0; i < nx; i++) {
        const a = base + j * W + i;
        road.face([a, a + 1, a + W + 1, a + W], mat, true);
      }
    road.tint(1);
  };
  strip(-half, half, near, end, 0.012, 0);
  if (p.crossing) {
    strip(-hx * 3, -half, yc - cw, yc + cw, 0.012, 0);
    strip(half, hx * 3, yc - cw, yc + cw, 0.012, 0);
  }
  const line = (x0: number, x1: number, y0: number, y1: number) => {
    road.tint(g.range(0.82, 0.98));
    const z = 0.02;
    road.face(
      [road.vert([x0, y0, z]), road.vert([x1, y0, z]), road.vert([x1, y1, z]), road.vert([x0, y1, z])],
      1,
    );
    road.tint(1);
  };
  const zebra = cw + p.pavement * 0.2 + 0.5;
  for (let y = near; y < end; y += 3.4)
    if (!p.crossing || Math.abs(y + 0.9 - yc) > zebra + 3.6) line(-0.07, 0.07, y, y + 1.8);
  if (p.crossing) {
    const stripes = (across: number, put: (u: number) => void) => {
      const n = Math.floor((across - 0.5) / 0.95);
      for (let i = 0; i < n; i++) put(-across / 2 + 0.5 + (i * (across - 1)) / Math.max(1, n - 1));
    };
    for (const q of [-1, 1]) {
      stripes(p.street, (u) =>
        line(u - 0.24, u + 0.24, yc + q * zebra + (q > 0 ? 0 : -2.6), yc + q * zebra + (q > 0 ? 2.6 : 0)),
      );
      line(
        q > 0 ? -half + 0.2 : 0.1,
        q > 0 ? -0.1 : half - 0.2,
        yc + q * (zebra + 3.3) - 0.16,
        yc + q * (zebra + 3.3) + 0.16,
      );
      stripes(cw * 2, (u) =>
        line(
          q * (half + 0.4) + (q > 0 ? 0 : -2.2),
          q * (half + 0.4) + (q > 0 ? 2.2 : 0),
          yc + u - 0.22,
          yc + u + 0.22,
        ),
      );
    }
  }
  // covers of drains
  for (let i = 0; i < 5; i++) {
    const c: Vec2 = [g.pick([-1, 1]) * half * g.range(0.25, 0.6), g.range(-0.9, 0.9) * hy];
    if (Math.abs(c[1] - yc) < zebra + 3) continue;
    const st = road.vertexCount;
    addPrism(
      road,
      Array.from({ length: 14 }, (_, k): Vec2 => [
        c[0] + Math.cos((k / 14) * Math.PI * 2) * 0.36,
        c[1] + Math.sin((k / 14) * Math.PI * 2) * 0.36,
      ]),
      0,
      0.024,
      { mat: 2 },
    );
    road.paint(st, (q) => (q[2] > 0.01 ? 1 : 0.5));
  }
  // puddles: flat, irregular, along the kerbs and in the ruts
  if (p.wet > 0.05) {
    const n = Math.round(26 * p.wet);
    for (let i = 0; i < n; i++) {
      const c: Vec2 = [g.pick([-1, 1]) * g.range(0.15, 0.95) * (half - 0.4), g.range(-1.05, 0.7) * hy];
      const r = g.range(0.35, 1.15);
      const ph = g.range(0, 6);
      const ring = Array.from({ length: 18 }, (_, k): Vec3 => {
        const a = (k / 18) * Math.PI * 2;
        const q = r * (1 + 0.24 * Math.sin(a * 2 + ph) + 0.14 * Math.sin(a * 3 + ph * 2));
        return [
          clampNum(c[0] + Math.cos(a) * q * 0.62, -half + 0.03, half - 0.03),
          c[1] + Math.sin(a) * q * 1.3,
          0.017,
        ];
      });
      road.face(
        ring.map((v) => road.vert(v)),
        3,
      );
    }
  }
  pl.shape({
    key: 'roadway',
    label: 'Street',
    layer: 'ground',
    shape: road,
    slots: [asphalt, 'marking', 'iron', 'puddle'],
  });
  const walk = new Shape();
  const w = pl.rng(0x7077);
  const slab = (x0: number, x1: number, y0: number, y1: number, fine: boolean) => {
    const nx = Math.max(1, Math.round((x1 - x0) / (fine ? 0.85 : 3.2)));
    const ny = Math.max(1, Math.round((y1 - y0) / (fine ? 1.15 : 4)));
    for (let j = 0; j < ny; j++)
      for (let i = 0; i < nx; i++) {
        const [a, e] = [x0 + ((x1 - x0) * i) / nx, x0 + ((x1 - x0) * (i + 1)) / nx];
        const [c, d] = [y0 + ((y1 - y0) * j) / ny, y0 + ((y1 - y0) * (j + 1)) / ny];
        const o = fine ? 0.012 : 0;
        walk.tint(w.range(0.8, 0.97) * (0.9 + 0.1 * site.patch((a + e) / 2, (c + d) / 2, 5, 8)));
        const snow = winter && site.patch((a + e) / 2, (c + d) / 2, 2.4, 12) > 0.42;
        walk.face(
          [
            walk.vert([a + o, c + o, KERB]),
            walk.vert([e - o, c + o, KERB]),
            walk.vert([e - o, d - o, KERB]),
            walk.vert([a + o, d - o, KERB]),
          ],
          snow ? 3 : 0,
        );
      }
    walk.tint(0.55);
    // the joints below, one plane
    if (fine)
      walk.face(
        [
          walk.vert([x0, y0, KERB - 0.012]),
          walk.vert([x1, y0, KERB - 0.012]),
          walk.vert([x1, y1, KERB - 0.012]),
          walk.vert([x0, y1, KERB - 0.012]),
        ],
        1,
      );
    walk.tint(1);
  };
  const kerb = (x0: number, x1: number, y0: number, y1: number) => {
    const long = Math.max(x1 - x0, y1 - y0);
    const n = Math.max(1, Math.round(long / 1.4));
    const along = y1 - y0 > x1 - x0;
    for (let i = 0; i < n; i++) {
      const [a, e] = [i / n, (i + 1) / n];
      walk.tint(w.range(0.78, 0.98));
      const lo: Vec2 = along ? [x0, y0 + (y1 - y0) * a + 0.012] : [x0 + (x1 - x0) * a + 0.012, y0];
      const hi: Vec2 = along ? [x1, y0 + (y1 - y0) * e - 0.012] : [x0 + (x1 - x0) * e - 0.012, y1];
      addPrism(
        walk,
        [
          [lo[0], lo[1]],
          [hi[0], lo[1]],
          [hi[0], hi[1]],
          [lo[0], hi[1]],
        ],
        -0.02,
        KERB + 0.012,
        { mat: 2, smooth: false },
      );
    }
    walk.tint(1);
  };
  const blocks: [number, number][] = p.crossing
    ? [
        [near, yc - cw],
        [yc + cw, end],
      ]
    : [[near, end]];
  for (const q of [-1, 1])
    for (const [y0, y1] of blocks) {
      const [a, e] = q > 0 ? [half + 0.18, face + 0.1] : [-face - 0.1, -half - 0.18];
      const m0 = Math.max(y0, -hy * 1.15);
      const m1 = Math.min(y1, hy * 1.1);
      slab(a, e, m0, m1, true);
      if (y0 < m0) slab(a, e, y0, m0, false);
      if (y1 > m1) slab(a, e, m1, y1, false);
      kerb(q > 0 ? half : -half - 0.18, q > 0 ? half + 0.18 : -half, y0, y1);
      // the ground the houses stand on
      {
        const [g0, g1] = [y0 > near ? y0 + p.pavement : y0, y1 < end ? y1 - p.pavement : y1];
        slab(q > 0 ? face + 0.1 : -face - 16, q > 0 ? face + 16 : -face - 0.1, g0, g1, false);
      }
      // along the crossing street, and what lies behind the houses
      const [f, h] = q > 0 ? [face + 0.1, hx * 3] : [-hx * 3, -face - 0.1];
      if (p.crossing) {
        const top = y1 < yc;
        const c0 = top ? y1 - p.pavement : y0;
        slab(f, h, c0, c0 + p.pavement, Math.abs(yc) < hy);
        kerb(q > 0 ? face : -hx * 3, q > 0 ? hx * 3 : -face, top ? y1 - 0.18 : y0, top ? y1 : y0 + 0.18);
      }
    }
  pl.shape({
    key: 'pavement',
    label: 'Pavement',
    layer: 'ground',
    shape: walk,
    slots: ['pavement', 'mortar', 'stone_c', 'snow'],
  });

  // ------------------------------------------------------------ the houses
  const snow = winter;
  const lit = dark ? (p.light === 'NIGHT' ? 0.42 : 0.5) : 0;
  const shops: CityShop[] = ['DINER', 'GROCER', 'BOOKS', 'RECORDS', 'FLOWERS', 'LAUNDRY'];
  let shopNo = rng.int(0, 5);
  let debt = 0.6;
  interface House {
    at: Vec2;
    yaw: number;
    w: number;
    d: number;
    side: number;
    y0: number;
    y1: number;
    shop: CityShop;
    style: CityStyle;
    floors: number;
    corner: 'NONE' | 'LEFT' | 'RIGHT' | 'BOTH';
  }
  const houses: House[] = [];
  const styleFor = (i: number): CityStyle =>
    rng.next() < p.glass ? (rng.chance(0.6) ? 'GLASS' : 'CONCRETE') : i % 2 ? 'STONE' : 'BRICK';
  for (const side of [-1, 1]) {
    let n = side > 0 ? 1 : 0;
    for (const [y0, y1] of blocks) {
      const from = Math.max(y0 + (y0 > near ? p.pavement + 0.1 : 0), -hy * 1.2);
      const to = y1 < end ? y1 - p.pavement - 0.1 : hy * 1.62;
      const span = to - from;
      const want = Math.max(1, Math.round(span / (p.glass > 0.5 ? 15 : 10.5)));
      // widths that differ and fill the block to its corner
      const parts = Array.from({ length: want }, () => rng.range(0.8, 1.25));
      const sum = parts.reduce((a, c) => a + c, 0);
      let y = from;
      parts.forEach((q, i) => {
        const wide = (q / sum) * span;
        const style = styleFor(n);
        n++;
        debt += p.shops;
        let shop: CityShop = 'NONE';
        if (debt >= 1) {
          debt -= 1;
          shop = shops[shopNo++ % shops.length];
        }
        const base = Math.max(2, Math.round(p.floors * rng.range(0.78, 1.3)));
        const floors = Math.min(40, style === 'GLASS' ? Math.round(base * 1.5) : base);
        const first = i === 0;
        const last = i === want - 1;
        // which of its sides looks along the crossing street
        const open = { near: first && y0 > near, far: last && y1 < end };
        const [l, r] = side > 0 ? [open.far, open.near] : [open.near, open.far];
        const d = style === 'GLASS' ? 15 : 12.5;
        houses.push({
          at: [side * (face + d / 2), y + wide / 2],
          yaw: side > 0 ? -Math.PI / 2 : Math.PI / 2,
          w: r2(wide - 0.05),
          d,
          side,
          y0: y,
          y1: y + wide,
          shop,
          style,
          floors,
          corner: l && r ? 'BOTH' : l ? 'LEFT' : r ? 'RIGHT' : 'NONE',
        });
        y += wide;
      });
    }
  }
  const coats: Record<CityStyle, Record<string, string>[]> = {
    BRICK: [{}, { brick: 'brick_b' }, { brick: 'plaster_d' }],
    STONE: [{}, { brick: 'plaster_b' }, { brick: 'stone_c', stone_c: 'plaster' }],
    CONCRETE: [{}, { brick: 'plaster_c' }],
    GLASS: [{}],
  };
  const paints = ['paint', 'shutter', 'door', 'wood_b', 'cloth_c'];
  const cloths = ['cloth', 'cloth_c', 'fabric_b', 'paint'];
  const built: { of: House; params: Record<string, unknown> }[] = [];
  houses.forEach((h, i) => {
    const visible = h.y1 > -hy * 1.12 && h.y0 < hy * 1.25;
    let params: Record<string, unknown> = {
      width: h.w,
      depth: h.d,
      floors: h.floors,
      style: h.style,
      shop: h.shop,
      corner: h.corner,
      escape: h.style === 'BRICK' && p.escapes,
      lit,
      snow,
      detail: visible && h.floors < 12 ? 0 : 1,
      seed: 1 + ((i * 3 + (seed % 7)) % 9),
    };
    let fit: [number, number, number] = [1, 1, 1];
    if (built.length >= MOST_HOUSES) {
      const twin = built
        .filter((q) => q.of.corner === h.corner)
        .sort((a, c) => Math.abs(a.of.w - h.w) - Math.abs(c.of.w - h.w))[0];
      if (twin) {
        params = twin.params;
        fit = [r2(h.w / twin.of.w), r2(h.d / twin.of.d), 1];
      }
    } else built.push({ of: h, params });
    const list = coats[(params.style as CityStyle) ?? h.style];
    pl.put('house', 'city_building', params, h.at[0], h.at[1], {
      label: params.shop === 'NONE' ? 'House' : `House with ${titleShop(params.shop as string)}`,
      layer: 'structures',
      z: KERB - 0.02,
      yaw: h.yaw,
      scale: fit,
      solid: { half: [h.w / 2, h.d / 2] },
      height: 20,
      tokens: {
        ...list[Math.floor(i / 2) % list.length],
        ...(h.style === 'GLASS' ? {} : { paint: paints[i % paints.length] }),
        cloth: cloths[(i * 3) % cloths.length],
        sign: ['sign', 'paint', 'cloth', 'cloth_c'][(i * 5) % 4],
      },
    });
  });

  // ------------------------------------------------------------ the end of the street
  const te: Vec2 = [0, end + 16];
  if (p.tower > 0) {
    // the houses at its foot, then the tower
    pl.put(
      'landmark',
      'city_building',
      {
        width: Math.min(40, 18 + p.street * 0.6),
        depth: 20,
        floors: Math.max(3, p.tower),
        style: 'STONE',
        setback: true,
        corner: 'BOTH',
        lit,
        snow,
        detail: 1,
        seed: 7,
      },
      te[0],
      te[1] + 6,
      {
        label: 'Tower',
        layer: 'backdrop',
        z: 0,
        tokens: { brick: 'plaster_b' },
      },
    );
  }
  // the town behind: blocks in the haze
  const far = new Shape();
  const fr = pl.rng(0x6661);
  const block = (x: number, y: number, bw: number, bd: number, h: number, t: number) => {
    const v = (dx: number, dy: number, z: number, k: number) => {
      far.tint(k);
      return far.vert([x + dx * bw, y + dy * bd, z]);
    };
    for (const [ax, ay, bx, by, k] of [
      [-0.5, -0.5, 0.5, -0.5, 0.95],
      [0.5, -0.5, 0.5, 0.5, 0.82],
      [-0.5, 0.5, -0.5, -0.5, 0.88],
    ])
      far.face([v(ax, ay, 0, k), v(bx, by, 0, k), v(bx, by, h, k * 0.86), v(ax, ay, h, k * 0.86)], t);
    far.face([v(0.5, 0.5, 0, 0.9), v(-0.5, 0.5, 0, 0.9), v(-0.5, 0.5, h, 0.78), v(0.5, 0.5, h, 0.78)], t);
    far.face([v(-0.5, -0.5, h, 1), v(0.5, -0.5, h, 1), v(0.5, 0.5, h, 1), v(-0.5, 0.5, h, 1)], t);
    const cols = Math.max(2, Math.round(bw / 3.4));
    const rows = Math.max(2, Math.round(h / 4.2));
    for (let j = 1; j < rows; j++)
      for (let i = 0; i < cols; i++) {
        if (fr.next() > (dark ? 0.34 : 0.75)) continue;
        const cx = x - bw / 2 + ((i + 0.5) * bw) / cols;
        const z = (j * h) / rows;
        const q = y < near ? y + bd / 2 + 0.05 : y - bd / 2 - 0.05;
        far.tint(dark ? fr.range(0.5, 0.95) : 0.7);
        far.face(
          [
            far.vert([cx - 0.75, q, z]),
            far.vert([cx + 0.75, q, z]),
            far.vert([cx + 0.75, q, z + 1.9]),
            far.vert([cx - 0.75, q, z + 1.9]),
          ],
          dark ? 2 : t,
        );
      }
    far.tint(1);
  };
  const behind = end + 60;
  for (let i = 0; i < 26; i++) {
    const a = (i / 25) * 2 - 1;
    const row = i % 2;
    block(
      a * hx * 5.5 + fr.spread(4),
      behind + row * 30 + Math.abs(a) * 10,
      fr.range(12, 24),
      14,
      (fr.range(22, 60) + p.floors * 3) * (1 - 0.35 * Math.abs(a)),
      row,
    );
  }
  // where the street comes from, for views back down it
  for (let i = 0; i < 9; i++)
    block(
      (i - 4) * 19 + fr.spread(3),
      near - 34 - (i % 2) * 16,
      17,
      14,
      14 + p.floors * fr.range(2.4, 5),
      i % 2,
    );
  for (const q of [-1, 1])
    for (let i = 0; i < 5; i++)
      block(
        q * (face + 26 + i * 17 + fr.spread(3)),
        hy * (0.4 + fr.next()),
        13,
        13,
        12 + fr.range(3, 9) * p.floors * 0.6,
        0,
      );
  pl.shape({
    key: 'skyline',
    label: 'Skyline',
    layer: 'backdrop',
    shape: far,
    slots: ['far', 'far_b', 'pane'],
  });

  // ------------------------------------------------------------ places and views
  const eye = (x: number, y: number, z: number): Vec3 => [x, y, z];
  const deck = KERB;
  const mx = s * (half + p.pavement * 0.55);
  const my = p.crossing ? yc - cw - p.pavement - 3.6 : -0.08 * hy;
  const shopHouse = houses
    .filter((h) => h.shop !== 'NONE' && (h.y0 + h.y1) / 2 > -hy * 0.75 && (h.y0 + h.y1) / 2 < hy * 0.8)
    .sort((a, c) => Math.abs((a.y0 + a.y1) / 2 + hy * 0.2) - Math.abs((c.y0 + c.y1) / 2 + hy * 0.2))[0];
  pl.mark('pavement', mx, my, {
    z: deck,
    yaw: 0,
    radius: Math.min(1.1, p.pavement * 0.36),
    note: 'on the pavement, the street behind',
  });
  pl.mark('street', -s * half * 0.25, my - 1.2, { radius: 1.3, note: 'in the middle of the roadway' });
  if (p.crossing) {
    pl.mark('crossing', s * half * 0.35, yc - zebra - 1.3, {
      radius: 1.1,
      yaw: (s * Math.PI) / 2,
      note: 'on the white stripes, on the way across the street',
    });
    pl.mark('corner', -s * (half + p.pavement * 0.6), yc - cw - p.pavement * 0.65, {
      z: deck,
      radius: 0.9,
      yaw: s * 0.8,
      note: 'at the corner of the crossing, waiting',
    });
  }
  if (shopHouse) {
    const h = shopHouse;
    pl.mark('shop', h.side * (face - 0.75), (h.y0 + h.y1) / 2 + h.side * 1.6, {
      z: deck,
      yaw: h.yaw,
      radius: 0.6,
      note: `before the window of the ${titleShop(h.shop).toLowerCase()}`,
    });
  }
  const home = houses
    .filter((h) => h.y0 > -hy * 0.95 && h.y1 < hy)
    .sort((a, c) => (a.side === -s ? 0 : 1) - (c.side === -s ? 0 : 1) || a.y0 - c.y0)[0];
  if (home) {
    // the door of the flats stands at the left of the front, seen from the street
    const u = -home.w / 2 + 1.25;
    pl.mark('door', home.side * (face - 0.75), home.at[1] + Math.sin(home.yaw) * u, {
      z: deck,
      yaw: home.yaw,
      radius: 0.6,
      note: 'before the door of a house, as if just come out',
    });
  }
  const top = cityHeight('STONE', p.floors);
  pl.camera(
    'wide',
    eye(-s * half * 0.35, -hy * 1.02, 1.7),
    [s * half * 0.25, hy, Math.min(9, 2.5 + top * 0.28)],
    {
      shot: 'WIDE',
      lens: 26,
      note: p.tower ? 'up the street between the houses to the tower' : 'up the street between the houses',
      free: 0.3,
      reach: 0.6,
    },
  );
  pl.camera('medium', eye(mx - s * 2.4, my - 5.4, deck + 1.5), [mx, my, deck + 1.22], {
    shot: 'MEDIUM',
    lens: 45,
    note: 'somebody on the pavement from the knees up, shops and the street behind',
    free: 0.7,
  });
  pl.camera(
    'low',
    eye(-s * half * 0.62, -hy * 0.55, 0.32),
    [s * half * 0.5, hy * 0.5, Math.min(12, top * 0.5)],
    {
      shot: 'LOW',
      lens: 22,
      note: 'close over the roadway, the houses lean over the street',
      free: 0.35,
      reach: 0.5,
    },
  );
  pl.camera('reverse', eye(s * half * 0.2, hy * 0.78, 1.8), [-s * half * 0.2, -hy * 0.6, 2.6], {
    shot: 'REVERSE',
    lens: 30,
    note: 'back down the street',
    free: 0.35,
    reach: 0.6,
  });
  pl.camera(
    'high',
    eye(-s * (half - 0.6), -hy * 0.98, Math.min(13, top * 0.8)),
    [s * half * 0.4, hy * 0.35, 1],
    {
      shot: 'HIGH',
      lens: 28,
      note: 'from a window high over the street',
      free: 0.1,
      reach: 0.2,
    },
  );
  if (p.crossing)
    pl.camera(
      'across',
      eye(-s * (half + p.pavement * 0.5), yc - zebra - 5.5, deck + 1.55),
      [s * (half + 1), yc + 1.5, 1.9],
      {
        shot: 'WIDE',
        lens: 30,
        note: 'over the crossing to the corner on the other side',
        free: 0.5,
        reach: 0.8,
      },
    );

  // ------------------------------------------------------------ on the pavement
  const outside = (x: number, y: number, r: number, h: number, thin = false): boolean =>
    !(p.crossing && Math.abs(y - yc) < cw + 0.5) &&
    site.free(x, y, r, h, thin ? { views: false } : { gap: 0.1 });
  // thin posts are kept out of the picture of the medium shot only
  const before = (x: number, y: number): boolean => {
    const c = pl.spots.find((q) => q.name === 'medium')!;
    const d = Math.hypot(x - c.at[0], y - c.at[1]);
    const [ux, uy] = [Math.sin(c.yaw), -Math.cos(c.yaw)];
    const along = (x - c.at[0]) * ux + (y - c.at[1]) * uy;
    return along > 0 && d < 11 && along / Math.max(d, 0.1) > 0.93;
  };
  const lampStep = p.pavement > 4 ? 15 : 12;
  const lampH = p.street > 10 ? 8.6 : 6.6;
  const bulbs: { at: Vec3; on: string }[] = [];
  for (const q of [-1, 1])
    for (let y = -hy * 1.08 + (q > 0 ? lampStep / 2 : 0); y < hy * 1.2; y += lampStep) {
      const x = q * (half + 0.5);
      if (!outside(x, y, 0.2, 7, true) || before(x, y)) continue;
      const post = pl.put('street_lamp', 'city_lamp', { height: lampH, lit: dark }, x, y, {
        label: 'Street Lamp',
        layer: 'dressing',
        z: KERB,
        yaw: q > 0 ? -Math.PI / 2 : Math.PI / 2,
        solid: 0.2,
        height: 7,
      });
      bulbs.push({ at: [x - q * 1.5, y, KERB + lampH - 0.15], on: post.key });
    }
  if (p.crossing)
    for (const [qx, qy, yaw] of [
      [1, -1, 0],
      [-1, 1, Math.PI],
    ]) {
      const [x, y] = [qx * (half + 0.45), yc + qy * (cw + 0.55)];
      pl.put(
        'traffic_light',
        'traffic_light',
        { arm: Math.min(4.6, half * 0.75), height: 5.4, state: 'GREEN' },
        x,
        y,
        { label: 'Traffic Light', z: KERB, yaw: yaw, solid: 0.25, height: 3, scale: [-1, 1, 1] },
      );
    }
  // trees in the pavement
  const trees = pl.rng(0x7472);
  if (p.trees > 0)
    for (const q of [-1, 1])
      for (let y = -hy * 1.0 + (q > 0 ? 1.5 : 5.5); y < hy * 1.3; y += clampNum(16 - 9 * p.trees, 7, 16)) {
        const at: Vec2 = [q * (half + 0.95), y + trees.spread(0.8)];
        if (bulbs.some((l) => Math.abs(l.at[1] - at[1]) < 2.4 && Math.sign(l.at[0]) === q)) continue;
        if (!outside(at[0], at[1], 0.5, 6)) continue;
        const h = trees.range(5.6, 7.6);
        pl.put(
          'tree',
          'broadleaf',
          {
            height: r2(Math.round(h * 2) / 2),
            radius: r2(Math.min(2.3, h * 0.3)),
            leaves: winter ? 0 : 1,
            detail: 1,
            seed: 1 + trees.int(0, 3),
          },
          at[0],
          at[1],
          {
            label: 'Tree',
            z: KERB - 0.02,
            yaw: trees.range(0, 6),
            solid: 0.3,
            height: 5,
            tokens: trees.chance(0.35) ? { leaf: 'leaf_b' } : undefined,
          },
        );
      }
  // what stands about
  const things = pl.rng(0x7468);
  const spare: [string, string, Record<string, unknown>, number, number][] = [
    ['hydrant', 'Hydrant', {}, 0.3, 0.55],
    ['litter_bin', 'Litter Bin', {}, 0.35, 0.55],
    ['phone_box', 'Telephone Box', { lit: dark }, 0.6, 0.85],
    ['post_box', 'Post Box', {}, 0.35, 0.6],
    ['bench', 'Bench', { width: 1.6 }, 0.9, 0.75],
    ['bicycle', 'Bicycle', {}, 0.9, 0.6],
    ['litter_bin', 'Litter Bin', {}, 0.35, 0.55],
    ['crate', 'Crate', {}, 0.4, 0.5],
    ['hydrant', 'Hydrant', {}, 0.3, 0.55],
  ];
  let q = s;
  spare.forEach(([model, label, params, r, off], i) => {
    if (b.density < 0.3 + i * 0.09 && b.density < 1) return;
    if (p.pavement < 2.6 && r > 0.55) return;
    q = -q;
    for (let t = 0; t < 14; t++) {
      const y = things.range(-0.92, 0.85) * hy;
      const x = q * (half + off);
      if (!outside(x, y, r, 1.4) || (p.crossing && Math.abs(y - yc) < cw + p.pavement + 1)) continue;
      pl.put(model, model, params, x, y, {
        label,
        z: KERB,
        yaw: model === 'bicycle' ? Math.PI * (q > 0 ? 0 : 1) + 0.05 : (q * -Math.PI) / 2,
        solid: r,
        height: 1.3,
      });
      break;
    }
  });
  if (p.pavement >= 3 && b.density > 0.25)
    for (let t = 0; t < 24; t++) {
      const y = things.range(-0.8, 0.8) * hy;
      const x = -s * (half + 1.15);
      if (!outside(x, y, 2, 2.4)) continue;
      const stop = pl.put('bus_stop', 'bus_shelter', { width: 3.4, lit: dark }, x, y, {
        label: 'Bus Stop',
        z: KERB,
        yaw: (-s * -Math.PI) / 2,
        solid: { half: [1.8, 0.9] },
        height: 2.5,
      });
      pl.placesOf(stop);
      break;
    }
  // ------------------------------------------------------------ cars at the kerb
  const cars = pl.rng(0x6361);
  const paintsOfCars = ['paint', 'door', 'cloth_c', 'white', 'fabric_b', 'steel', 'shutter'];
  for (const side of [-1, 1])
    for (let y = -hy * 1.25; y < hy * 1.35; y += cars.range(5, 6.2)) {
      if (cars.next() > p.cars * 1.15 || p.street < 6.4) continue;
      if (p.crossing && Math.abs(y - yc) < zebra + 5.6) continue;
      const x = side * (half - 1.02);
      if (!site.free(x, y, 1.5, 1.5, { way: -9, gap: 0.2 })) continue;
      const body = cars.pick(['COMPACT', 'COMPACT', 'VAN', 'PICKUP'] as const);
      pl.put('car', 'car', { body, seed: 1 }, x, y, {
        label: body === 'VAN' ? 'Van' : body === 'PICKUP' ? 'Pickup' : 'Car',
        z: 0.012,
        yaw: side > 0 ? Math.PI + cars.spread(0.03) : cars.spread(0.03),
        solid: { half: [0.95, 2.1] },
        height: 1.5,
        tokens: { paint: paintsOfCars[cars.int(0, paintsOfCars.length - 1)] },
      });
    }
  // ------------------------------------------------------------ signs
  const motifs: Motif[] = [
    'CUP',
    'NOTE',
    'STAR',
    'FISH',
    'ARROW',
    'MOON',
    'HEART',
    'BOOK',
    'APPLE',
    'FLOWER',
    'BOLT',
  ];
  const signs = pl.rng(0x7369);
  const glows: { at: Vec3; color: string }[] = [];
  const tubes = ['neon', 'neon_b', 'neon_c'];
  houses.forEach((h, i) => {
    if (h.y1 < -hy || h.y0 > hy * 1.2 || signs.next() > p.signs * 1.1) return;
    const blade = h.floors > 3 && signs.chance(0.55);
    const high = blade ? Math.min(7, 2.4 + h.floors * 0.55) : signs.range(1.2, 1.7);
    const z = blade ? 4.7 + high / 2 : 4.4 + high / 2;
    // at the end of the front that a camera at the audience side sees first
    const y = signs.chance(0.6) ? h.y0 + 0.9 : h.y1 - 0.9;
    const first = i % 3;
    pl.put(
      'neon_sign',
      'neon_sign',
      {
        motif: motifs[(i * 5 + seed) % motifs.length],
        height: r2(high),
        blade,
        lit: dark,
        seed: 1 + (i % 3),
      },
      h.side * (face - 0.02),
      y,
      {
        label: 'Sign',
        layer: 'dressing',
        z,
        yaw: h.yaw,
        tokens: dark
          ? {
              neon: tubes[first],
              neon_c: tubes[(first + 1) % 3],
              neon_b: tubes[(first + 2) % 3],
              black: 'black',
            }
          : { black: ['cloth_c', 'paint', 'door', 'black'][i % 4] },
      },
    );
    glows.push({ at: [h.side * (face - 1.1), y - 0.9, z], color: ['#ff5c8a', '#5fdcff', '#ffcf6a'][first] });
  });
  if (p.signs >= 0.6)
    houses
      .filter((h) => h.style === 'BRICK' || h.style === 'STONE')
      .slice(0, 6)
      .forEach((h, i) => {
        if (i % 3 !== 1 || h.y0 > hy) return;
        pl.put(
          'billboard_sign',
          'billboard',
          {
            width: 5.5,
            height: 3,
            legs: 1.5,
            picture: (['DRINK', 'STARS', 'HILLS'] as const)[(i + seed) % 3],
            lit: dark,
          },
          h.side * (face + 2.4),
          h.at[1],
          {
            label: 'Billboard',
            z: KERB + cityHeight(h.style, h.floors) + 0.6,
            yaw: h.yaw * 0.72,
          },
        );
      });

  // ------------------------------------------------------------ light
  if (dark) {
    bulbs
      .filter((l) => Math.abs(l.at[1]) < hy * 1.1)
      .sort((a, c) => Math.abs(a.at[1] - my) - Math.abs(c.at[1] - my))
      .slice(0, 8)
      .forEach(({ at: l, on }) =>
        pl.lamp({
          key: 'lamp_light',
          label: 'Lamp Light',
          at: [l[0], l[1], l[2] - 0.25],
          energy: 620,
          color: '#ffc27a',
          size: 0.25,
          night: true,
          on,
        }),
      );
    houses
      .filter((h) => h.shop !== 'NONE' && Math.abs((h.y0 + h.y1) / 2) < hy * 1.05)
      .sort((a, c) => Math.abs(a.at[1] - my) - Math.abs(c.at[1] - my))
      .slice(0, 6)
      .forEach((h) =>
        pl.lamp({
          key: 'shop_light',
          label: 'Shop Light',
          at: [h.side * (face - 1), h.at[1] + h.side * 0.6, 1.9],
          energy: 190,
          color: '#ffc98a',
          size: 0.5,
          night: true,
        }),
      );
    glows
      .sort((a, c) => Math.abs(a.at[1] - my) - Math.abs(c.at[1] - my))
      .slice(0, 8)
      .forEach((l) =>
        pl.lamp({
          key: 'sign_light',
          label: 'Sign Light',
          at: l.at,
          energy: 260,
          color: l.color,
          size: 0.5,
          night: true,
          shadow: false,
        }),
      );
  }

  // ------------------------------------------------------------ sky and ground
  if (p.clouds > 0)
    clouds(pl, {
      amount: p.clouds,
      distance: b.size * 9,
      arc: [0, Math.PI * 0.5],
      salt: 91,
      light: p.light,
    });
  if (hasStars(p.light))
    nightSky(pl, {
      stars: 0.5,
      moon: { azimuth: s * 0.05, height: 0.62, size: b.size * 0.26, phase: 0.75 },
      aurora: 0,
      towards: 0,
      distance: b.size * 10,
    });
  const paint: GroundPaint[] = [{ token: 'mortar', mask: () => 1 }];
  const base = pl.addGround(palette, paint, () => 0.8);
  palette.ground = linearHex(base);
  const azimuth = p.light === 'GOLDEN' || p.light === 'DAWN' || p.light === 'DUSK' ? 180 - s * 12 : s * 38;
  const world = placeLight(p.light, {
    side: azimuth,
    mist: mistDensity(b.mist) * 0.9 + 0.0008,
    elevation: p.light === 'DAY' ? 54 : undefined,
    ground: '#8d8a84',
    change:
      p.light === 'NIGHT'
        ? { ambient: 0.6, zenith: '#0d1b3a', horizon: '#3a3f66' }
        : p.light === 'DAY'
          ? { ambient: 1.6, zenith: '#6fa3d8', horizon: '#dbe6ea', sun: '#ffe9c4', intensity: 8.6 }
          : {},
  });
  if (!dark) {
    palette.far = mixHex(palette.far, '#9fb4c6', 0.5);
    palette.far_b = mixHex(palette.far_b, '#bccbd8', 0.5);
  } else {
    palette.far = '#1c2744';
    palette.far_b = '#26325a';
  }
  return finish(pl, b, { ...p }, palette, [2 * hx, 2 * hy], world);
}

const titleShop = (s: string): string => `${s.charAt(0)}${s.slice(1).toLowerCase()}`;
