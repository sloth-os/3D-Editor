import type { Vec2, Vec3 } from '../../math/types';
import { namePart } from '../views';
import { clampNum, smoothstep } from '../../generate/builder';
import { choice, flag, metres, share } from '../props/define';
import { SHOPS, houseDoorX, wallHeight, type Shop } from '../props/house';
import { linearHex, makePalette, mixHex, type Palette } from '../palette';
import { Planner, besideWall, daylight, eveningLight, facing, mistDensity } from '../planner';
import {
  Site,
  dist,
  edgeDistance,
  lineAt,
  lineLength,
  nearLine,
  rectsMeet,
  smoothLine,
  type GroundPaint,
  type Rect,
} from '../site';
import type { SetPlan, SetWay, TokenSwap } from '../types';
import { finish, r2, seasonColors, setKind, type SetBasics } from './define';
import { clouds } from './land';

/*
 * VILLAGE_STREET: a street that winds from the front to a square with a fountain and the church behind
 * it. Houses stand in two rows with their fronts to the street, shops among them; behind them a second
 * row, trees and hills.
 */

const TAU = Math.PI * 2;

const params = {
  street: metres(2.5, 9, 4.8, 'Width of the street'),
  winding: share(0.5, 'How much the street winds'),
  slope: share(0.4, 'How much it climbs towards the square'),
  paving: choice(['COBBLES', 'GRAVEL', 'EARTH'] as const, 'COBBLES', 'What the street is paved with'),
  square: metres(0, 14, 8, 'Radius of the square at its end; 0: none'),
  centre: choice(['FOUNTAIN', 'WELL', 'TREE', 'NONE'] as const, 'FOUNTAIN', 'What stands on the square'),
  church: flag(true, 'A church with its tower behind the square'),
  gardens: metres(0, 6, 0, 'Depth of the front gardens with their fences; 0: houses stand at the street'),
  shops: share(0.5, 'Share of the houses that are shops'),
  lamps: flag(true, 'Street lamps'),
  market: flag(false, 'Market stalls on the square'),
  bunting: flag(false, 'Little flags across the street'),
  vehicles: flag(false, 'Parked cars'),
  evening: flag(false, 'Dusk: windows and lamps are lit'),
  clouds: share(0.35, 'How many clouds stand in the sky'),
};

/** Houses of their own shape in one street; further ones repeat them. */
const MOST_DESIGNS = 12;

export const VILLAGE_STREET = setKind({
  id: 'VILLAGE_STREET',
  name: 'Village Street',
  description:
    'A winding street between old houses and shops that leads to a square with a fountain and a church; ' +
    'street lamps, benches, flowers, trees and hills behind the roofs',
  variants: {
    OLD_TOWN: { note: 'timber-framed and plastered houses close together, cobbles' },
    COTTAGES: {
      note: 'low stone cottages with thatched roofs behind garden walls and hedges, an earth lane, a well',
      basics: { size: 50, age: 0.6 },
      params: { paving: 'EARTH', gardens: 3.4, shops: 0, square: 7, centre: 'WELL', lamps: false, street: 4 },
    },
    PAINTED: {
      note: 'wooden houses painted in strong colours, picket fences, gravel',
      params: { paving: 'GRAVEL', gardens: 1.9, shops: 0.25, centre: 'TREE', square: 7, winding: 0.35 },
    },
  },
  basics: { size: 46, season: 'SUMMER', density: 1, age: 0.4, mist: 0.1 },
  size: [30, 90],
  params,
  plan: (b, p) => plan(b, p),
});

interface Params {
  street: number;
  winding: number;
  slope: number;
  paving: 'COBBLES' | 'GRAVEL' | 'EARTH';
  square: number;
  centre: 'FOUNTAIN' | 'WELL' | 'TREE' | 'NONE';
  church: boolean;
  gardens: number;
  shops: number;
  lamps: boolean;
  market: boolean;
  bunting: boolean;
  vehicles: boolean;
  evening: boolean;
  clouds: number;
}

type Style = 'OLD_TOWN' | 'COTTAGES' | 'PAINTED';

function colors(style: Style, b: SetBasics): Palette {
  const own: Palette = {
    ...seasonColors(b.season),
    path: b.season === 'WINTER' ? '#d6dbe0' : '#c0ab8a',
    water: '#5f97a3',
  };
  if (style === 'PAINTED')
    Object.assign(own, {
      plaster: '#c4503e',
      plaster_b: '#e2b04e',
      plaster_c: '#6f9fb0',
      plaster_d: '#efe9dc',
      door: '#2f6a70',
      shutter: '#f0ebdf',
      roof_b: '#5c6670',
      shingle: '#6b625c',
      stone_c: '#b3a183',
    });
  if (style === 'COTTAGES')
    Object.assign(own, {
      stone: '#cdbd98',
      stone_c: '#a08a62',
      path: '#b38f63',
      thatch: '#c4a263',
      plaster: '#f1e6cf',
      plaster_b: '#ecd9b4',
      door: '#3f7f8a',
      shutter: '#6f9a86',
    });
  return own;
}

interface Lot extends Rect {
  w: number;
  d: number;
  side: 1 | -1;
  /** Share of the street's length it stands at. */
  t: number;
}

function plan(b: SetBasics, p: Params): SetPlan {
  const style = (['OLD_TOWN', 'COTTAGES', 'PAINTED'].includes(b.variant) ? b.variant : 'OLD_TOWN') as Style;
  const winter = b.season === 'WINTER';
  const palette = makePalette(colors(style, b), b.palette);
  const hx = b.size / 2;
  const hy = b.size * 0.72;
  const seed = b.seed;
  const R = p.square;
  const snow = winter ? 0.8 : 0;
  const lit = p.evening;
  const rise = 4.2 * p.slope;
  const site: Site = new Site({
    seed,
    half: [hx, hy],
    reach: b.size * 3.4,
    cell: b.size / 100,
    land: (x, y) => {
      const n = site.noise;
      const up = smoothstep(-hy, hy * 0.8, y) * rise;
      const out = smoothstep(1, 2.6, Math.max(Math.abs(x) / hx, Math.abs(y) / hy));
      return (
        up +
        0.25 * n.fractal(x / 14, y / 14, 0.4, { octaves: 2 }) +
        out * (3.2 + 4 * n.fractal(x / 48, y / 48, 2, { octaves: 2 }))
      );
    },
  });
  const pl = new Planner(seed, site);
  const rng = pl.rng(0x7669);
  const s = rng.chance(0.5) ? 1 : -1;

  // ------------------------------------------------------------ street and square
  const w = p.winding;
  const Q: Vec2 = [s * 0.1 * hx * w, 0.42 * hy];
  const ctrl: Vec2[] = [
    [s * 0.3 * hx * w, -hy * 1.75],
    [s * 0.22 * hx * w, -hy * 1.1],
    [-s * 0.16 * hx * w, -hy * 0.62],
    [-s * 0.26 * hx * w, -hy * 0.2],
    Q,
  ];
  if (R <= 0) ctrl.push([s * 0.5 * hx * w, hy * 0.95], [s * 0.7 * hx * w, hy * 1.7]);
  const way: SetWay = { key: 'street', kind: 'road', points: smoothLine(ctrl, 0.6), width: p.street };
  if (R > 0) site.addPad({ at: Q, half: [R + 0.8, 0], yaw: 0, round: true, shoulder: 7 });
  const bed = site.addWay(way, { depth: 0.05, shoulder: 0.8 });
  const line = way.points;
  const len = lineLength(line);
  // the street goes on behind the square on both sides of the church
  const toSquare = (x: number, y: number): number => (R > 0 ? dist([x, y], Q) - R : Infinity);

  // ------------------------------------------------------------ lots of the houses
  const lots: Lot[] = [];
  const taken: Rect[] = [];
  const depth = style === 'COTTAGES' ? 5.4 : 7;
  const widths = style === 'COTTAGES' ? [7, 8, 8.5] : style === 'PAINTED' ? [5.6, 6.4, 7.2] : [5.6, 6.6, 7.6];
  const setback = 0.75 + p.gardens;
  const church = { width: 7.2, length: 12 };
  const churchAt: Vec2 = [
    Q[0] - s * R * 0.18,
    Q[1] + (R > 0 ? R : 4) + church.length / 2 + church.width * 0.27 + 1.6,
  ];
  const churchYaw = 0;
  if (p.church)
    taken.push({
      at: [churchAt[0], churchAt[1] - 1.5],
      half: [church.width / 2 + 0.6, church.length / 2 + 2.6],
      yaw: 0,
    });
  const startT = nearLine(line, ctrl[1][0], -hy * 1.12).t;
  const endT = R > 0 ? nearLine(line, Q[0], Q[1] - R - 0.6).t : 0.93;
  const tryLot = (at: Vec2, yaw: number, lw: number, side: 1 | -1, t: number): boolean => {
    const rect: Rect = { at, half: [lw / 2, depth / 2], yaw };
    const wide: Rect = { ...rect, half: [lw / 2 + 0.04, depth / 2 + 0.04] };
    if (taken.some((q) => rectsMeet(q, wide))) return false;
    // no corner of a house stands in the street or on the square
    for (const u of [-1, 0, 1])
      for (const v of [-1, 0, 1]) {
        const x = at[0] + (Math.cos(yaw) * u * lw) / 2 - (Math.sin(yaw) * v * depth) / 2;
        const y = at[1] + (Math.sin(yaw) * u * lw) / 2 + (Math.cos(yaw) * v * depth) / 2;
        if (nearLine(line, x, y).d < p.street / 2 + 0.5 || toSquare(x, y) < 0.7) return false;
      }
    taken.push(rect);
    lots.push({ ...rect, w: lw, d: depth, side, t });
    return true;
  };
  for (const side of [-1, 1] as const) {
    let at = startT * len + (side > 0 ? 0 : 2.4);
    let last = -1;
    while (at < endT * len) {
      let k = rng.int(0, widths.length - 1);
      if (k === last) k = (k + 1) % widths.length;
      const lw = widths[k];
      const gap =
        style === 'OLD_TOWN'
          ? rng.pick([0.05, 0.3, 1.5])
          : style === 'PAINTED'
            ? rng.range(1.4, 2.6)
            : rng.range(2.6, 4.6);
      const t = (at + lw / 2) / len;
      const { p: q, dir } = lineAt(line, t);
      const nrm: Vec2 = [dir[1] * side, -dir[0] * side];
      const off = p.street / 2 + setback + depth / 2 + rng.range(0, style === 'COTTAGES' ? 1.2 : 0.35);
      const c: Vec2 = [q[0] + nrm[0] * off, q[1] + nrm[1] * off];
      if (tryLot(c, facing(c, q), lw, side, t)) {
        last = k;
        at += lw + gap;
      } else at += 0.8;
    }
  }
  if (R > 0) {
    // around the square, their fronts to its middle
    for (const side of [-1, 1] as const)
      for (let a = 0.35; a < 2.25; a += 0.06) {
        const ang = -Math.PI / 2 + side * a;
        const lw = widths[(lots.length + (side > 0 ? 1 : 0)) % widths.length];
        const d = R + 0.9 + Math.min(1.2, p.gardens * 0.4) + depth / 2;
        const c: Vec2 = [Q[0] + Math.cos(ang) * d, Q[1] + Math.sin(ang) * d];
        tryLot(c, facing(c, Q), lw, side, 1);
      }
  }
  const heightAt = (l: Lot): number => {
    const { t } = nearLine(line, l.at[0], l.at[1]);
    return R > 0 && toSquare(l.at[0], l.at[1]) < depth + 2 ? site.height(Q[0], Q[1]) : site.bedHeight(bed, t);
  };
  const levels = lots.map(heightAt);
  lots.forEach((l, i) => {
    site.addPad({
      at: l.at,
      half: [l.w / 2 + 0.3, l.d / 2 + 0.3],
      yaw: l.yaw,
      round: false,
      shoulder: 1.6 + p.gardens * 0.5,
      z: levels[i],
    });
    site.addSolid({
      key: `lot${i}`,
      at: l.at,
      half: [l.w / 2, l.d / 2],
      yaw: l.yaw,
      round: false,
      height: 7,
    });
  });
  if (p.church) {
    site.addPad({
      at: churchAt,
      half: [church.width / 2 + 1, church.length / 2 + 4],
      yaw: 0,
      round: false,
      shoulder: 4,
      z: site.height(Q[0], Q[1]),
    });
    site.addSolid({
      key: 'church',
      at: [churchAt[0], churchAt[1] - 1.2],
      half: [church.width / 2 + 0.6, church.length / 2 + 2.2],
      yaw: churchYaw,
      round: false,
      height: 20,
    });
  }

  // ------------------------------------------------------------ places and views
  const eye = (q: Vec2, h: number): Vec3 => [q[0], q[1], site.height(q[0], q[1]) + h];
  const at = (t: number, side = 0): Vec2 => {
    const { p: q, dir } = lineAt(line, t);
    return [q[0] + dir[1] * side, q[1] - dir[0] * side];
  };
  const tEnd = R > 0 ? endT : 0.9;
  const tAt = (k: number) => startT + (tEnd - startT) * k;
  const goal: Vec3 = p.church
    ? [churchAt[0], churchAt[1] - 7, site.height(Q[0], Q[1]) + 5.2]
    : [...at(0.95), site.height(...at(0.95)) + 2.4];
  // the wide view: the place farthest down the street that still sees the goal past the houses
  const sees = (q: Vec2, to: readonly number[]): boolean => {
    for (let i = 1; i < 60; i++) {
      const g = i / 60;
      const r: Rect = {
        at: [q[0] + (to[0] - q[0]) * g, q[1] + (to[1] - q[1]) * g],
        half: [0.5, 0.5],
        yaw: 0,
      };
      if (lots.some((l) => rectsMeet(l, r))) return false;
    }
    return true;
  };
  const past = (from: number, to: number, offs: readonly number[], room: number): Vec2 => {
    for (let k = from; k < to; k += 0.02)
      for (const o of offs) {
        const q = at(tAt(k), o * p.street);
        if (
          !lots.some((l) => edgeDistance({ ...l, round: false }, q[0], q[1]) < room) &&
          sees(q, [goal[0], goal[1] - 3])
        )
          return q;
      }
    return at(tAt(to), 0);
  };
  const wideAt = past(0, 0.4, [0, 0.2, -0.2, 0.36, -0.36], Math.min(2.6, p.street * 0.42 + setback - 0.2));
  // in a street that winds too much for that, as far along it as one can see
  let wideLook: Vec3 = [goal[0], goal[1], goal[2] - 1.6];
  if (!sees(wideAt, [goal[0], goal[1] - 3])) {
    const from = nearLine(line, wideAt[0], wideAt[1]).t;
    let t = tEnd;
    while (t > from + 0.12 && !sees(wideAt, at(t))) t -= 0.02;
    wideLook = [...at(t), site.height(...at(t)) + 2.2];
  }
  pl.camera('wide', eye(wideAt, 1.7), wideLook, {
    shot: 'WIDE',
    lens: 26,
    note: p.church
      ? 'up the street between the houses to the church tower'
      : 'up the street between the houses',
    free: 0.34,
    reach: 0.8,
  });
  const mid = at(tAt(0.62));
  pl.mark('street', mid[0], mid[1], { radius: 1.1, note: 'the middle of the street, half way up' });
  const mz = site.height(mid[0], mid[1]);
  const back = at(tAt(0.4), -s * p.street * 0.2);
  pl.camera('medium', eye(back, 1.55), [mid[0], mid[1], mz + 1.3], {
    shot: 'MEDIUM',
    lens: 45,
    note: 'somebody in the street from the knees up, houses and the square behind them',
    free: 0.75,
  });
  pl.camera(
    'low',
    eye(past(0.26, 0.5, [-0.34 * s, 0.34 * s, 0.1, -0.1], 1.2), 0.4),
    [goal[0] * 0.6 + mid[0] * 0.4, goal[1], goal[2] + 2.4],
    {
      shot: 'LOW',
      lens: 24,
      note: 'close to the ground: paving in front, house fronts that lean over the street',
      free: 0.4,
      reach: 0.7,
    },
  );
  if (R > 0) {
    const sq: Vec2 = [Q[0] - s * R * 0.45, Q[1] - R * 0.2];
    pl.mark('square', sq[0], sq[1], {
      radius: 1.2,
      note: p.centre === 'NONE' ? 'on the square' : `on the square beside the ${p.centre.toLowerCase()}`,
    });
    const e: Vec2 = [Q[0] + s * R * 0.72, Q[1] - R * 0.78];
    pl.camera(
      'square_view',
      eye(e, 1.75),
      [Q[0] - s * R * 0.35, Q[1] + R * 0.8, site.height(Q[0], Q[1]) + 2.2],
      {
        shot: 'WIDE',
        lens: 28,
        note: 'over the square to the houses around it',
        free: 0.3,
        reach: 0.6,
      },
    );
  }
  const rv: Vec2 = R > 0 ? [Q[0] - s * R * 0.55, Q[1] + R * 0.62] : at(0.86);
  const down = at(tAt(0.35));
  pl.camera('reverse', eye(rv, 1.9), [down[0], down[1], site.height(down[0], down[1]) + 2], {
    shot: 'REVERSE',
    lens: 32,
    note: 'from the end of the street back down between the houses',
    free: 0.3,
    reach: 0.8,
  });
  pl.camera(
    'high',
    [at(tAt(0.02))[0] + s * 1.5, at(tAt(0.02))[1] - 7, site.height(...at(tAt(0.02))) + 11.5],
    [goal[0] * 0.5, goal[1] - R, site.height(Q[0], Q[1]) + 1],
    {
      shot: 'HIGH',
      lens: 32,
      note: 'over the roofs along the street to the square',
      free: 0.1,
      reach: 0.3,
    },
  );
  if (p.church) {
    const door: Vec2 = [churchAt[0], churchAt[1] - church.length / 2 - church.width * 0.27 - 1.9];
    pl.mark('church_door', door[0], door[1], { radius: 0.9, note: 'before the portal of the church' });
  }

  // ------------------------------------------------------------ houses
  if (p.church) {
    const tower = pl.put(
      'church',
      'church',
      {
        width: church.width,
        length: church.length,
        tower: 13,
        roof: style === 'OLD_TOWN' ? 'TILE' : 'SLATE',
        lit,
        snow,
        age: r2(b.age),
        seed: 3,
      },
      churchAt[0],
      churchAt[1],
      {
        layer: 'structures',
        label: 'Church',
        z: site.height(Q[0], Q[1]) + 0.02,
        tokens: { plaster: style === 'COTTAGES' ? 'stone' : 'plaster_b' },
      },
    );
    namePart(pl, tower, 'Church Clock', ['cloth_b']);
  }
  const walls =
    style === 'OLD_TOWN'
      ? (['TIMBER', 'PLASTER', 'TIMBER', 'PLASTER', 'TIMBER'] as const)
      : style === 'COTTAGES'
        ? (['STONE', 'STONE', 'PLASTER'] as const)
        : (['BOARDS'] as const);
  const coats = ['plaster', 'plaster_b', 'plaster_c', 'plaster_d'];
  const doors = ['door', 'shutter', 'paint', 'wood_b'];
  const kinds = SHOPS.filter((k) => k !== 'NONE');
  let shopNo = rng.int(0, kinds.length - 1);
  let coat = rng.int(0, 3);
  const shopsAt: { lot: Lot; shop: Shop; z: number }[] = [];
  /** The door people live behind that is nearest to half way up the street. */
  let home: { lot: Lot; x: number } | null = null;
  const middle = (l: Lot): number => Math.abs(l.t - tAt(0.45));
  const designs: {
    shop: Shop;
    wall: string;
    floors: number;
    gable: boolean;
    width: number;
    depth: number;
    params: Record<string, unknown>;
  }[] = [];
  let shopDebt = 0.5;
  lots.forEach((l, i) => {
    const wall = walls[(i + (l.side > 0 ? 2 : 0)) % walls.length];
    coat = (coat + 1 + (rng.chance(0.4) ? 1 : 0)) % 4;
    shopDebt += p.shops;
    let shop: Shop = 'NONE';
    if (shopDebt >= 1) {
      shopDebt -= 1;
      shop = kinds[shopNo++ % kinds.length];
    }
    const thatch = style === 'COTTAGES' && wall === 'STONE';
    const floors =
      style === 'COTTAGES' ? 1 : style === 'PAINTED' ? (i % 3 === 1 ? 1 : 2) : i % 4 === 2 ? 3 : 2;
    const near = nearLine(line, l.at[0], l.at[1]).t;
    const front = near > startT - 0.02;
    const gable = style === 'COTTAGES' ? false : (i + (l.side > 0 ? 1 : 0)) % 3 !== 0;
    const z = levels[i];
    const door = doors[(i * 3 + (l.side > 0 ? 1 : 0)) % doors.length];
    let params: Record<string, unknown> = {
      width: l.w,
      depth: l.d,
      floors,
      wall,
      roof: thatch ? 'THATCH' : style === 'OLD_TOWN' ? 'TILE' : i % 2 ? 'SLATE' : 'SHINGLE',
      gable,
      shop,
      shutters: wall !== 'TIMBER' || i % 2 === 0,
      flowers: !winter,
      dormers: !gable && style !== 'COTTAGES',
      lit,
      snow,
      age: r2(b.age),
      detail: front ? 0 : 1,
      seed: 1 + (i % 3),
    };
    // a long street repeats its houses, a little wider or narrower, or it would have too many faces
    let fit: [number, number, number] = [1, 1, 1];
    const unlike = (q: (typeof designs)[number]): number =>
      Math.abs(q.width - l.w) + (q.wall === wall ? 0 : 4) + (q.gable === gable ? 0 : 2);
    const twin =
      designs.length >= MOST_DESIGNS
        ? designs
            .filter((q) => q.shop === shop && q.floors === floors)
            .sort((a, c) => unlike(a) - unlike(c))[0]
        : undefined;
    if (twin) {
      params = twin.params;
      fit = [r2(l.w / twin.width), r2(l.d / twin.depth), 1];
    } else designs.push({ shop, wall, floors, gable, width: l.w, depth: l.d, params });
    pl.put('house', 'house', params, l.at[0], l.at[1], {
      scale: fit,
      layer: 'structures',
      label: shop === 'NONE' ? 'House' : `House with ${shop.charAt(0)}${shop.slice(1).toLowerCase()}`,
      yaw: l.yaw,
      z: z - 0.02,
      tokens: {
        ...(wall === 'STONE'
          ? {}
          : { plaster: wall === 'TIMBER' ? (coat % 2 ? 'plaster' : 'plaster_b') : coats[coat] }),
        door,
        shutter: door === 'shutter' ? 'paint' : style === 'PAINTED' ? 'plaster_d' : 'shutter',
        ...(style === 'OLD_TOWN' && i % 4 === 3 ? { roof: 'roof_b' } : {}),
      },
    });
    if (shop !== 'NONE') shopsAt.push({ lot: l, shop, z });
    else if (!home || middle(l) < middle(home.lot))
      home = {
        lot: l,
        x: fit[0] * houseDoorX({ width: params.width as number, shop, seed: params.seed as number }),
      };
  });
  if (home) {
    const { lot: l, x } = home as { lot: Lot; x: number };
    const d = l.d / 2 + 0.95;
    pl.mark(
      'house_door',
      l.at[0] + Math.cos(l.yaw) * x + Math.sin(l.yaw) * d,
      l.at[1] + Math.sin(l.yaw) * x - Math.cos(l.yaw) * d,
      { yaw: l.yaw, radius: 0.6, note: 'before the door of a house' },
    );
  }
  if (shopsAt.length) {
    const first = shopsAt.reduce((a, c) =>
      Math.abs(c.lot.t - tAt(0.6)) < Math.abs(a.lot.t - tAt(0.6)) ? c : a,
    );
    const l = first.lot;
    const d = l.d / 2 + 1.1;
    const q: Vec2 = [l.at[0] + Math.sin(l.yaw) * d, l.at[1] - Math.cos(l.yaw) * d];
    pl.mark('shop', q[0], q[1], {
      yaw: l.yaw,
      radius: 0.7,
      note: `before the shop window (${first.shop.toLowerCase()})`,
    });
  }
  // a second row behind, seen between and over the front houses
  let more = 0;
  for (const l of lots.slice()) {
    if (more >= 9) break;
    const d = l.d + rng.range(5.5, 9);
    const c: Vec2 = [
      l.at[0] - Math.sin(l.yaw) * d + rng.spread(2),
      l.at[1] + Math.cos(l.yaw) * d + rng.spread(2),
    ];
    const rect: Rect = { at: c, half: [l.w / 2 + 1, l.d / 2 + 1], yaw: l.yaw };
    if (taken.some((q) => rectsMeet(q, rect)) || nearLine(line, c[0], c[1]).d < 9) continue;
    taken.push(rect);
    more++;
    const z = site.lowest(c[0], c[1], 4);
    site.addSolid({
      key: `back${more}`,
      at: c,
      half: [l.w / 2, l.d / 2],
      yaw: l.yaw,
      round: false,
      height: 7,
    });
    pl.put(
      'back_house',
      'house',
      {
        width: l.w,
        depth: l.d,
        floors: style === 'COTTAGES' ? 1 : 2,
        wall: style === 'PAINTED' ? 'BOARDS' : style === 'COTTAGES' ? 'STONE' : 'PLASTER',
        roof: style === 'COTTAGES' ? 'THATCH' : style === 'PAINTED' ? 'SLATE' : 'TILE',
        gable: more % 2 === 0,
        shutters: false,
        flowers: false,
        lit,
        snow,
        age: r2(b.age),
        detail: 1,
        seed: 1 + (more % 2),
      },
      c[0],
      c[1],
      {
        layer: 'backdrop',
        label: 'House behind',
        yaw: l.yaw + (more % 3 ? 0 : Math.PI / 2),
        z: z + 0.1,
        tokens:
          style === 'COTTAGES'
            ? undefined
            : {
                plaster: coats[more % 4],
                ...(more % 3 === 0 && style === 'OLD_TOWN' ? { roof: 'roof_b' } : {}),
              },
      },
    );
  }

  // ------------------------------------------------------------ the square
  if (R > 0) {
    const c: Vec2 = [Q[0] + s * R * 0.12, Q[1] + R * 0.02];
    const z = site.height(c[0], c[1]) + 0.02;
    if (p.centre === 'FOUNTAIN')
      pl.put(
        'fountain',
        'fountain',
        { radius: r2(clampNum(R * 0.24, 1.2, 2.6)), running: !winter, seed: 1 },
        c[0],
        c[1],
        { layer: 'structures', z, solid: clampNum(R * 0.24, 1.2, 2.6) + 0.5, height: 2.4 },
      );
    if (p.centre === 'WELL')
      pl.put('well', 'well', { radius: 0.9, seed: 1 }, c[0], c[1], {
        layer: 'structures',
        z,
        yaw: s * 0.5,
        solid: 1.3,
        height: 2.8,
      });
    if (p.centre === 'TREE') {
      pl.put(
        'village_tree',
        'broadleaf',
        {
          height: 9,
          radius: 3.6,
          crown: 0.3,
          trunk: 0.3,
          leaves: winter ? 0 : 1,
          habit: 'ROUND',
          detail: 0,
          seed: 14,
        },
        c[0],
        c[1],
        { label: 'Village Tree', z: z - 0.05, solid: 1.2, height: 9 },
      );
      for (const a of [-0.6, 2.2])
        pl.put(
          'bench',
          'bench',
          { width: 1.7, seed: 1 },
          c[0] + Math.sin(a) * 1.5,
          c[1] - Math.cos(a) * 1.5,
          { yaw: a, z, solid: 0.6, height: 0.9 },
        );
    }
    if (p.market)
      for (let i = 0; i < 5; i++) {
        const a = -Math.PI * 0.42 + s * (i * 0.62 + 0.55);
        const q: Vec2 = [Q[0] + Math.cos(a) * R * 0.72, Q[1] + Math.sin(a) * R * 0.72];
        if (!site.free(q[0], q[1], 1.3, 2, { way: -9, gap: 0.15 })) continue;
        pl.put(
          'stall',
          'market_stall',
          { width: 2.6, goods: (['FRUIT', 'BREAD', 'FLOWERS', 'POTTERY', 'FRUIT'] as const)[i], seed: 1 + i },
          q[0],
          q[1],
          {
            label: 'Market Stall',
            yaw: facing(q, c),
            z: site.height(q[0], q[1]) + 0.02,
            tokens: i % 2 ? { cloth: 'cloth_c' } : undefined,
            solid: { half: [1.45, 1] },
            height: 2.4,
          },
        );
      }
  }

  // ------------------------------------------------------------ along the street
  const kerb = (t: number, side: 1 | -1, off: number): { q: Vec2; yaw: number } => {
    const { p: c, dir } = lineAt(line, t);
    const q: Vec2 = [
      c[0] + dir[1] * side * (p.street / 2 + off),
      c[1] - dir[0] * side * (p.street / 2 + off),
    ];
    return { q, yaw: facing(q, c) };
  };
  const onStreet = { way: -0.2, gap: 0.05 };
  const lampAt: { at: Vec3; on: string }[] = [];
  if (p.lamps) {
    let side: 1 | -1 = s > 0 ? -1 : 1;
    for (let d = startT * len + 5; d < tEnd * len; d += 10.5) {
      const { q, yaw } = kerb(d / len, side, 0.3);
      if (site.free(q[0], q[1], 0.15, 3.4, { way: -0.3, views: false })) {
        const post = pl.put('street_lamp', 'street_lamp', { height: 3.2, arms: 1, lit }, q[0], q[1], {
          yaw,
          z: site.height(q[0], q[1]),
          solid: 0.35,
          height: 3.4,
        });
        lampAt.push({ at: [q[0], q[1], site.height(q[0], q[1]) + 3.4], on: post.key });
      }
      side = side > 0 ? -1 : 1;
    }
    if (R > 0)
      for (const a of [0.9, 2.5, 3.9, 5.5]) {
        const q: Vec2 = [Q[0] + Math.cos(a) * (R - 0.5), Q[1] + Math.sin(a) * (R - 0.5)];
        if (!site.free(q[0], q[1], 0.15, 3.4, { way: 0.3, views: false })) continue;
        const post = pl.put('street_lamp', 'street_lamp', { height: 3.2, arms: 2, lit }, q[0], q[1], {
          z: site.height(q[0], q[1]),
          solid: 0.35,
          height: 3.4,
          yaw: a,
        });
        lampAt.push({ at: [q[0], q[1], site.height(q[0], q[1]) + 3.4], on: post.key });
      }
  }
  // front gardens
  if (p.gardens > 0.8)
    lots.forEach((l, i) => {
      if (l.t >= 1) return;
      const reach = p.gardens - 0.35;
      const fx = Math.sin(l.yaw);
      const fy = -Math.cos(l.yaw);
      const c: Vec2 = [l.at[0] + fx * (l.d / 2 + reach), l.at[1] + fy * (l.d / 2 + reach)];
      const wide = l.w + (style === 'COTTAGES' ? 1.6 : 0.8);
      const clash = lots.some((o) => o !== l && rectsMeet(o, { at: c, half: [wide / 2, 0.2], yaw: l.yaw }));
      if (clash || nearLine(line, c[0], c[1]).d < p.street / 2 + 0.25) return;
      const z = site.lowest(c[0], c[1], 0.8);
      const wall = style === 'COTTAGES' && i % 3 !== 1;
      const hedge = style === 'COTTAGES' && !wall;
      if (wall || hedge) {
        const part = (wide - 1.2) / 2;
        for (const q of [-1, 1]) {
          const x = c[0] + Math.cos(l.yaw) * q * (0.6 + part / 2);
          const y = c[1] + Math.sin(l.yaw) * q * (0.6 + part / 2);
          const zz = site.lowest(x, y, part / 2);
          if (wall)
            pl.put(
              'garden_wall',
              'stone_wall',
              { length: r2(part), height: 0.75, age: r2(b.age), snow, seed: 1 + (i % 2) },
              x,
              y,
              { layer: 'structures', yaw: l.yaw, z: zz, solid: { half: [part / 2, 0.25] }, height: 0.8 },
            );
          else
            pl.put(
              'garden_hedge',
              'hedge',
              { length: r2(part), height: 1.05, depth: 0.55, snow, seed: 1 },
              x,
              y,
              { layer: 'dressing', yaw: l.yaw, z: zz, solid: { half: [part / 2, 0.35] }, height: 1.1 },
            );
        }
      } else
        pl.put(
          'fence',
          'picket_fence',
          { length: r2(wide), height: 0.9, gate: 1.1, age: r2(b.age), seed: 1 + (i % 2) },
          c[0],
          c[1],
          { layer: 'structures', yaw: l.yaw, z, solid: { half: [wide / 2, 0.15] }, height: 0.9 },
        );
      // beds along the wall
      for (const q of [-1, 0, 1]) {
        const x = l.at[0] + fx * (l.d / 2 + 0.62) + Math.cos(l.yaw) * q * l.w * 0.36;
        const y = l.at[1] + fy * (l.d / 2 + 0.62) + Math.sin(l.yaw) * q * l.w * 0.36;
        if (q === (i % 3) - 1 || !site.inView(x, y, 0.5, 0.7)) continue;
        pl.put(
          'garden_bush',
          'bush',
          {
            size: 0.95,
            height: 0.6,
            berries: winter ? 0 : 0.6,
            snow: winter ? 0.5 : 0,
            seed: 1 + (q + 1),
            detail: 1,
          },
          x,
          y,
          {
            label: 'Garden Bush',
            z: site.lowest(x, y, 0.3) - 0.04,
            solid: 0.45,
            height: 0.6,
            tokens: q ? { berry: 'petal_b' } : { berry: 'petal' },
          },
        );
      }
    });
  // what shops put out, and what stands before houses
  const front = (l: Lot, along: number, off: number): Vec2 => [
    l.at[0] + Math.sin(l.yaw) * (l.d / 2 + off) + Math.cos(l.yaw) * along,
    l.at[1] - Math.cos(l.yaw) * (l.d / 2 + off) + Math.sin(l.yaw) * along,
  ];
  const place = (
    key: string,
    model: string,
    q: Vec2,
    prm: Record<string, unknown>,
    yaw: number,
    r: number,
    h: number,
    tokens?: TokenSwap,
    label?: string,
  ): boolean => {
    if (!site.free(q[0], q[1], r * 0.9, h, onStreet)) return false;
    pl.put(key, model, prm, q[0], q[1], {
      yaw,
      z: site.lowest(q[0], q[1], r * 0.6) + 0.005,
      solid: r,
      height: h,
      tokens,
      label,
    });
    return true;
  };
  if (p.gardens < 1)
    lots.forEach((l, i) => {
      const shop = shopsAt.find((q) => q.lot === l)?.shop ?? 'NONE';
      const ends = [-l.w / 2 + 0.55, l.w / 2 - 0.55];
      const e = i % 2;
      if (shop === 'INN') {
        if (place('barrel', 'barrel', front(l, ends[e], 0.42), { seed: 1 }, 0.4, 0.36, 0.9))
          place(
            'barrel',
            'barrel',
            front(l, ends[e] + (e ? -0.75 : 0.75), 0.42),
            { seed: 2, height: 0.75, radius: 0.28 },
            1.2,
            0.3,
            0.75,
          );
      } else if (shop === 'GROCER') {
        for (let k = 0; k < 3; k++)
          place(
            'crate',
            'crate',
            front(l, (k - 1) * 0.72 + ends[e] * 0.3, 0.45),
            { fill: (['APPLES', 'CARROTS', 'CABBAGES'] as const)[k], seed: 1 + k },
            l.yaw + rng.spread(0.06),
            0.34,
            0.4,
          );
      } else if (shop === 'BAKERY')
        place('sacks', 'sacks', front(l, ends[e], 0.45), { count: 2, seed: 1 }, l.yaw, 0.45, 0.7);
      else if (shop === 'BOOKS')
        place(
          'bicycle',
          'bicycle',
          front(l, ends[e] * 0.7, 0.42),
          { basket: true, seed: 1 },
          l.yaw + Math.PI / 2,
          0.42,
          1,
        );
      else if (shop === 'FLOWERS' || shop === 'CAFE') {
        for (let k = 0; k < 3; k++)
          place(
            'flower_tub',
            'flower_tub',
            front(l, ends[e] + (e ? -1 : 1) * k * 0.72, 0.42 + 0.12 * (k % 2)),
            { radius: [0.3, 0.24, 0.2][k], height: [0.4, 0.32, 0.26][k], seed: 1 + k },
            k,
            0.32,
            0.6,
            winter ? { leaf_b: 'needle', petal: 'snow', petal_b: 'berry' } : undefined,
          );
      } else if (i % 3 === 0)
        place('bench', 'bench', front(l, ends[e] * 0.45, 0.5), { width: 1.6, seed: 1 }, l.yaw, 0.75, 0.9);
      else
        for (const q of ends)
          if (rng.chance(0.7))
            place(
              'flower_tub',
              'flower_tub',
              front(l, q, 0.4),
              { radius: 0.26, height: 0.36, seed: 1 + (i % 3) },
              0,
              0.32,
              0.6,
              winter
                ? { leaf_b: 'needle', petal: 'snow', petal_b: 'berry' }
                : i % 2
                  ? { petal_b: 'petal_c' }
                  : undefined,
            );
    });
  if (R > 0) {
    const e = kerb(tAt(0.985), s > 0 ? -1 : 1, 0.35);
    place('signpost', 'signpost', e.q, { height: 2.4, boards: 3, seed: 2 }, e.yaw, 0.3, 2.4);
  }
  {
    const e = kerb(tAt(0.3), s > 0 ? 1 : -1, 0.35);
    if (style !== 'COTTAGES') place('post_box', 'post_box', e.q, {}, e.yaw, 0.32, 1.5);
    const c = kerb(tAt(0.78), s > 0 ? -1 : 1, 0.62);
    if (style === 'COTTAGES' || b.density > 0.8)
      place(
        'cart',
        'cart',
        c.q,
        { load: style === 'COTTAGES' ? 'HAY' : 'EMPTY', seed: 1 },
        c.yaw + 1.7,
        0.75,
        1,
      );
  }
  if (p.vehicles)
    [0.45, 0.85].forEach((k, i) => {
      const e = kerb(tAt(k), (i % 2 ? s : -s) as 1 | -1, -0.9);
      if (site.free(e.q[0], e.q[1], 0.8, 1.4, { way: -9 }))
        pl.put(
          'car',
          'car',
          { body: (['COMPACT', 'VAN'] as const)[i], lights: false, seed: 1 },
          e.q[0],
          e.q[1],
          {
            yaw: e.yaw + Math.PI / 2,
            z: site.height(e.q[0], e.q[1]) + 0.05,
            solid: { half: [0.95, 2] },
            height: 1.5,
            tokens: i ? { paint: 'plaster_b' } : undefined,
          },
        );
    });
  if (p.bunting) {
    for (const k of [0.3, 0.5, 0.7, 0.9]) {
      const { p: c, dir } = lineAt(line, tAt(k));
      const nrm: Vec2 = [dir[1], -dir[0]];
      // from wall to wall: where a house stands on both sides
      const ends = [-1, 1].map((side) => {
        for (let d = p.street / 2; d < p.street / 2 + setback + 2; d += 0.05) {
          const q: Vec2 = [c[0] + nrm[0] * side * d, c[1] + nrm[1] * side * d];
          if (lots.some((l) => rectsMeet(l, { at: q, half: [0.02, 0.02], yaw: 0 }))) return d;
        }
        return 0;
      });
      // no house on a side, or the street is too wide for a string of flags
      if (!ends[0] || !ends[1] || ends[0] + ends[1] > 19.5) continue;
      const m = (ends[1] - ends[0]) / 2;
      pl.put(
        'bunting',
        'line',
        { length: r2(ends[0] + ends[1] + 0.1), kind: 'BUNTING', sag: 0.55, seed: Math.round(k * 10) },
        c[0] + nrm[0] * m,
        c[1] + nrm[1] * m,
        {
          yaw: Math.atan2(nrm[1], nrm[0]),
          z: site.height(c[0], c[1]) + wallHeight(1) + (style === 'COTTAGES' ? -0.6 : 1.1),
        },
      );
    }
  }

  // ------------------------------------------------------------ paving
  if (p.paving === 'COBBLES')
    pl.cobbles({
      key: 'paving',
      label: 'Cobbles',
      line,
      width: p.street,
      from: startT - 0.05,
      to: tEnd + 0.04,
      disc: R > 0 ? { at: Q, r: R } : null,
      snow: winter,
      wear: b.age,
    });

  // ------------------------------------------------------------ green
  const inTown = (x: number, y: number) => Math.min(site.toWay(x, y), toSquare(x, y));
  const treeSet = [0, 1, 2].map((v) => ({
    model: 'broadleaf',
    params: {
      height: [8, 7, 9.5][v],
      radius: [3, 2.7, 3.2][v],
      crown: 0.22,
      trunk: 0.24,
      leaves: winter ? 0 : 1,
      habit: v === 2 ? 'TALL' : 'ROUND',
      detail: 1,
      seed: 21 + v,
    },
    tokens: v === 1 ? { leaf: 'leaf_b' } : v === 2 ? { leaf: 'leaf_c' } : undefined,
  }));
  const yard = site.strew({
    salt: 31,
    half: [hx * 1.15, hy * 1.15],
    spacing: 6.5 / Math.sqrt(b.density),
    accept: (x, y) => site.free(x, y, 1.2, 8, { way: 2.4, gap: 1.6 }) && toSquare(x, y) > 2.6,
    max: 16,
  });
  yard.forEach((q, i) => {
    const t = treeSet[i % 3];
    pl.put('yard_tree', t.model, t.params, q[0], q[1], {
      label: 'Tree',
      yaw: rng.range(0, TAU),
      tokens: t.tokens,
      foot: 0.5,
      sink: 0.1,
      solid: 0.6,
      height: 8,
    });
  });
  const around = site.strew({
    salt: 33,
    half: [hx * 3.6, hy * 3],
    spacing: 6.4,
    density: (x, y) => 0.15 + 0.75 * smoothstep(0.45, 0.7, site.patch(x, y, 30, 5)),
    accept: (x, y) =>
      Math.max(Math.abs(x) / (hx * 1.2), Math.abs(y) / (hy * 1.2)) > 1 &&
      site.toWay(x, y) > 3 &&
      site.free(x, y, 1.5, 8),
    max: 330,
  });
  pl.scatterMix(
    'trees',
    treeSet.map((t) => ({ ...t, params: { ...t.params, detail: 2 } })),
    around,
    { label: 'Trees around', size: 1.15, size_random: 0.35, sink: 0.2, layer: 'backdrop' },
  );
  if (b.density > 0) {
    const tufts = site.strew({
      salt: 43,
      half: [hx * 1.05, hy * 1.05],
      spacing: 0.62,
      density: (x, y) => {
        const d = inTown(x, y);
        if (d < 0.35) return 0;
        // along walls and kerbs, and freely behind the houses
        return (
          (d > 2.5 || p.gardens > 0.8 ? 0.6 : 0.16) *
          (0.4 + 0.6 * smoothstep(0.35, 0.65, site.patch(x, y, 4, 9))) *
          (winter ? 0.12 : 1) *
          Math.min(1.6, b.density)
        );
      },
      accept: (x, y) => site.free(x, y, 0.1, 0.25, { way: 0.25 }) && toSquare(x, y) > 0.35,
      max: 2600,
    });
    pl.scatterMix(
      'grass',
      [0, 1, 2].map((v) => ({
        model: 'grass',
        params: {
          radius: 0.4,
          height: [0.2, 0.28, 0.15][v],
          blades: 28,
          width: 0.026,
          stalks: v === 1 ? 2 : 0,
          seed: 5 + v,
          detail: v ? 1 : 0,
        },
      })),
      tufts,
      { label: 'Grass', size: 1.1, size_random: 0.4, sink: 0.02 },
    );
    if (!winter) {
      const flowers = site.strew({
        salt: 44,
        half: [hx, hy],
        spacing: 0.9,
        density: (x, y) =>
          (inTown(x, y) > 0.5 && inTown(x, y) < setback + 1.5 ? 0.35 : 0.08) *
          smoothstep(0.45, 0.7, site.patch(x, y, 5, 21)),
        accept: (x, y) => site.free(x, y, 0.2, 0.3, { way: 0.4 }) && toSquare(x, y) > 0.5,
        max: 160,
      });
      pl.scatterMix(
        'flowers',
        [
          { model: 'flowers', params: { radius: 0.4, height: 0.34, count: 9, form: 'DAISY', seed: 7 } },
          {
            model: 'flowers',
            params: { radius: 0.4, height: 0.44, count: 9, form: 'POPPY', seed: 8 },
            tokens: { petal: 'petal_b' },
          },
          {
            model: 'flowers',
            params: { radius: 0.4, height: 0.62, count: 9, form: 'SPIKE', seed: 9 },
            tokens: { petal: 'petal_c' },
          },
        ],
        flowers,
        { label: 'Flowers', size: 1.05, size_random: 0.35 },
      );
    }
  }
  if (p.paving !== 'COBBLES') {
    const stones = site.strew({
      salt: 52,
      half: [hx, hy * 1.1],
      spacing: 0.7,
      density: (x, y) =>
        site.toWay(x, y) < 0.3 || toSquare(x, y) < 0.3 ? (p.paving === 'GRAVEL' ? 0.7 : 0.3) : 0,
      max: 900,
    });
    pl.scatterMix(
      'pebbles',
      [0, 1].map((v) => ({
        model: 'pebbles',
        params: { radius: 0.42, count: 12, size: p.paving === 'GRAVEL' ? 0.07 : 0.1, seed: 3 + v },
      })),
      stones,
      { label: 'Pebbles', size: 1.05, size_random: 0.5, sink: 0.008 },
    );
  }

  // ------------------------------------------------------------ hills
  pl.ridge({
    key: 'hills',
    label: 'Hills',
    token: 'far',
    distance: b.size * 2.6,
    depth: b.size * 1.6,
    height: 17,
    wave: 70,
    sharp: 0.15,
    salt: 61,
    base: 0,
  });
  pl.ridge({
    key: 'far_hills',
    label: 'Far Hills',
    token: 'far_b',
    distance: b.size * 4.6,
    depth: b.size * 2,
    height: 46,
    wave: 150,
    sharp: 0.4,
    salt: 62,
    base: 0,
  });

  // ------------------------------------------------------------ light at dusk
  if (p.evening) {
    const toHouse = (x: number, y: number): number =>
      Math.min(...lots.map((l) => edgeDistance({ ...l, round: false }, x, y)));
    lampAt
      .slice()
      .sort((a, c) => dist([a.at[0], a.at[1]], mid) - dist([c.at[0], c.at[1]], mid))
      .slice(0, 7)
      .forEach(({ at: q, on }) =>
        pl.lamp({
          key: 'lamp_light',
          label: 'Lamp Light',
          at: [q[0], q[1], q[2] + 0.15],
          // the upper floors reach a little over the street
          energy: besideWall(320, toHouse(q[0], q[1]) - 0.2),
          color: '#ffbd6b',
          size: 0.12,
          on,
        }),
      );
    for (const { lot: l, z } of shopsAt.slice(0, 5)) {
      const q = front(l, 0, 0.9);
      pl.lamp({
        key: 'shop_light',
        label: 'Shop Light',
        at: [q[0], q[1], z + 1.7],
        energy: 130,
        color: '#ffc27a',
        size: 0.4,
      });
    }
  }

  // ------------------------------------------------------------ the ground's colours
  const paved = p.paving === 'COBBLES' ? 'mortar' : p.paving === 'GRAVEL' ? 'stone_c' : 'path';
  const paints: GroundPaint[] = [
    { token: 'ground', mask: () => 1 },
    { token: 'grass', mask: (x, y) => 0.6 * smoothstep(0.4, 0.7, site.patch(x, y, 9, 2)) },
    // trodden earth beside the paving and before the doors
    {
      token: 'path',
      mask: (x, y) =>
        0.95 *
        (1 -
          smoothstep(
            p.gardens > 0.8 ? 0.15 : 1.1,
            p.gardens > 0.8 ? 0.5 : 2.4,
            inTown(x, y) + 0.7 * (site.patch(x, y, 1.6, 4) - 0.5),
          )),
    },
    {
      token: paved,
      mask: (x, y) =>
        1 -
        smoothstep(
          -0.05,
          0.3,
          inTown(x, y) + (p.paving === 'COBBLES' ? 0 : 0.35 * (site.patch(x, y, 1.3, 6) - 0.5)),
        ),
    },
  ];
  const base = pl.addGround(palette, paints, (x, y) => {
    let c = 1;
    for (const l of site.solids) {
      if (l.height < 3) continue;
      const d = Math.hypot(x - l.at[0], y - l.at[1]) - Math.max(l.half[0], l.half[1]);
      if (d < 1.4) c = Math.min(c, 0.78 + 0.22 * smoothstep(-0.5, 1.4, d));
    }
    return c;
  });
  palette.ground = linearHex(base);
  clouds(pl, { amount: p.clouds, light: p.evening ? 'DUSK' : 'DAY' });
  return finish(pl, b, { ...p }, palette, [2 * hx, 2 * hy], lightOf(b, p, s));
}

function lightOf(b: SetBasics, p: Params, s: number): SetPlan['world'] {
  const mist = mistDensity(b.mist) * 0.8;
  if (p.evening)
    return eveningLight({ azimuth: 180 + s * 62, mist: mist + 0.0006, winter: b.season === 'WINTER' });
  // from the side and a little from the front: one row of houses in the light, the other in the shade
  const azimuth = s * 58;
  const sky = (zenith: string, horizon: string) => ({
    zenith: mixHex(zenith, horizon, 0.6 * b.mist),
    horizon,
  });
  if (b.season === 'WINTER')
    return daylight({
      azimuth,
      elevation: 24,
      ...sky('#4d8ad0', '#eddfd4'),
      sun: '#ffd6a6',
      intensity: 7,
      ambient: 1.3,
      mist,
      ground: '#c9d2da',
    });
  if (b.season === 'AUTUMN')
    return daylight({
      azimuth,
      elevation: 28,
      ...sky('#4687cf', '#f6dfbd'),
      sun: '#ffd092',
      intensity: 9.5,
      ambient: 1.5,
      mist,
    });
  return daylight({
    azimuth,
    elevation: 42,
    ...sky('#2c82de', '#d3e8f2'),
    sun: '#ffeac2',
    intensity: 9.5,
    ambient: 1.55,
    mist,
  });
}
