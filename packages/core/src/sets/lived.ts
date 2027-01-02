import type { Vec2, Vec3 } from '../math/types';
import { clampNum } from '../generate/builder';
import { Rng } from '../generate/random';
import type { BuildModel } from './own';
import type { Planner } from './planner';
import { levelsOf, seatLevel, type Level } from './surfaces';
import { PlanTouch, lowest, onItsBack, pieceMatrix } from './touch';
import { transformPoint3 } from '../math/vec3';
import type { SetPiece, SetPlan } from './types';

/*
 * Dressing a place as people live in it (docs/film-sets.md, "As people live there"): dishes on the table and by the
 * sink, papers that slid to the floor, shoes by the door. What there is of each theme, and where it lies, is data;
 * below it is laid: every thing on something level that carries all of it, nothing in another thing's room.
 */

/**
 * Where a thing lies. PLACE: on a table before a chair; TOP: on tables, cupboards, benches to work at; EDGE: at the
 * edge of one; SEAT: on chairs and beds; FLOOR: anywhere; WALL: along the walls; DOOR: beside the door; COVER: over
 * furniture.
 */
export type LivedPlace = 'PLACE' | 'TOP' | 'EDGE' | 'SEAT' | 'FLOOR' | 'WALL' | 'DOOR' | 'COVER';

export interface LivedItem {
  on: LivedPlace;
  model: string;
  params?: Record<string, unknown>;
  /** How many shapes of it there are. */
  kinds?: number;
  /** How many there are in a usual room in perfect order, and in none (PLACE, COVER: which share of the places). */
  n: readonly [number, number];
  /** PLACE: from the middle of the place (m; x to the right, y away from who sits there). */
  off?: Vec2;
  /** EDGE: how far its middle is from the edge (m). Sheets hang over it instead. */
  lip?: number;
  /** EDGE: length of a sheet, and how far it hangs over (m). */
  sheet?: readonly [number, number];
}

export interface LivedTheme {
  note: string;
  items: readonly LivedItem[];
  /** What the set has already, used: a laid place becomes an eaten one. */
  turns?: readonly {
    from: { model: string; params: Record<string, unknown> };
    to: { model: string; params: Record<string, unknown> };
  }[];
  /** Chairs are pushed back, and lie on the floor when nothing is in order. */
  chairs?: boolean;
}

const left = (
  on: LivedPlace,
  item: string,
  n: readonly [number, number],
  o: Partial<LivedItem> & { kinds?: number } = {},
): LivedItem => ({ on, model: 'clutter', params: { item }, kinds: 3, n, ...o });
const ware = (
  on: LivedPlace,
  item: string,
  n: readonly [number, number],
  o: Partial<LivedItem> = {},
): LivedItem => ({ on, model: 'tableware', params: { item }, kinds: 2, n, ...o });
const thing = (
  on: LivedPlace,
  item: string,
  n: readonly [number, number],
  o: Partial<LivedItem> = {},
): LivedItem => ({ on, model: 'thing', params: { item }, kinds: 2, n, ...o });

/** What people leave behind, by theme. */
export const LIVED_THEMES: Readonly<Record<string, LivedTheme>> = {
  MEAL: {
    note: 'a table laid before a meal: a place for every chair, glasses, bread, a pot',
    items: [
      ware('PLACE', 'PLACE_SETTING', [1, 1]),
      left('PLACE', 'GLASS', [1, 0.8], { off: [0.2, 0.13], params: { item: 'GLASS', mess: 0 } }),
      ware('TOP', 'BREAD_BOARD', [1, 1]),
      ware('TOP', 'POT', [1, 1]),
      left('TOP', 'NAPKIN', [0, 2]),
      ware('TOP', 'CANDLE', [1, 1]),
    ],
  },
  DISHES: {
    note: 'after a meal: eaten plates, glasses, crumbs, a stack by the sink, a cup that fell',
    turns: [
      {
        from: { model: 'tableware', params: { item: 'PLACE_SETTING' } },
        to: { model: 'clutter', params: { item: 'USED_PLATE' } },
      },
    ],
    chairs: true,
    items: [
      left('PLACE', 'USED_PLATE', [0.6, 1]),
      left('PLACE', 'GLASS', [0.6, 1], { off: [0.19, 0.13] }),
      left('PLACE', 'CRUMBS', [0.2, 0.7], { off: [-0.19, -0.02] }),
      left('TOP', 'DISH_STACK', [1, 4]),
      left('TOP', 'NAPKIN', [0, 3]),
      left('TOP', 'GLASS', [1, 5]),
      left('TOP', 'USED_PLATE', [0, 3]),
      ware('TOP', 'MUG', [1, 3]),
      ware('TOP', 'PAN', [0, 1.5]),
      left('TOP', 'CUP_OVER', [0, 1.6]),
      ware('EDGE', 'CUP', [0, 2], { lip: 0.05 }),
      left('FLOOR', 'NAPKIN', [0, 2.5]),
      left('FLOOR', 'USED_PLATE', [0, 0.8]),
      left('FLOOR', 'CUP_OVER', [0, 1.2]),
      left('FLOOR', 'CRUMBS', [0, 3]),
    ],
  },
  PAPERS: {
    note: 'papers: in piles on the desk, over its edge, on the floor, crumpled',
    chairs: true,
    items: [
      left('TOP', 'PAPER_PILE', [1.5, 4]),
      left('TOP', 'PAPER', [1, 5]),
      left('EDGE', 'PAPER', [0, 3.5], {
        params: { item: 'PAPER', over: 0.1 },
        sheet: [0.297, 0.1],
      }),
      ware('TOP', 'MUG', [1, 2]),
      left('FLOOR', 'PAPERS_SPILLED', [0, 2.6]),
      left('FLOOR', 'PAPER', [0, 9]),
      left('FLOOR', 'PAPER_BALL', [0, 11]),
      left('WALL', 'PAPER_PILE', [0, 3]),
    ],
  },
  LAUNDRY: {
    note: 'clothes: a basket, folded ones on the bed, and with less order a trail of shirts and socks',
    items: [
      left('WALL', 'LAUNDRY_BASKET', [1, 1.4], { kinds: 2 }),
      left('SEAT', 'CLOTHES_FOLDED', [1.5, 0.2]),
      left('TOP', 'CLOTHES_FOLDED', [1, 0.3]),
      left('SEAT', 'CLOTHES_HEAP', [0, 2.4]),
      left('SEAT', 'SHIRT', [0, 1.5]),
      left('FLOOR', 'CLOTHES_HEAP', [0, 2.6]),
      left('FLOOR', 'SHIRT', [0, 3.6], { kinds: 4 }),
      left('FLOOR', 'SOCK', [0, 7], { kinds: 4 }),
    ],
  },
  CABLES: {
    note: 'cables: a coil, a strip of sockets, lines across the floor',
    items: [
      left('WALL', 'SOCKET_STRIP', [1, 2]),
      left('TOP', 'CABLE_COIL', [1, 1.4]),
      left('FLOOR', 'CABLE_COIL', [1, 3]),
      left('FLOOR', 'CABLE', [0.4, 4.4], { kinds: 4 }),
    ],
  },
  SHOES: {
    note: 'shoes and boots by the door, in a row or kicked off',
    items: [
      left('DOOR', 'SHOES', [2, 4], { kinds: 4 }),
      left('DOOR', 'BOOTS', [1, 2], { kinds: 4 }),
      left('FLOOR', 'SHOES', [0, 1.6], { kinds: 4 }),
    ],
  },
  TOOLS: {
    note: 'tools on the bench and on the floor, nails, a cable',
    items: [
      left('TOP', 'HAMMER', [1, 2]),
      left('TOP', 'SCREWDRIVER', [1, 4]),
      left('TOP', 'WRENCH', [1, 3]),
      left('TOP', 'SAW', [1, 1]),
      left('TOP', 'NAILS', [0, 3]),
      thing('WALL', 'TOOLBOX', [1, 1.3]),
      left('FLOOR', 'HAMMER', [0, 1.6]),
      left('FLOOR', 'SAW', [0, 1]),
      left('FLOOR', 'WRENCH', [0, 2.4]),
      left('FLOOR', 'SCREWDRIVER', [0, 2]),
      left('FLOOR', 'NAILS', [0, 3]),
      left('FLOOR', 'CABLE_COIL', [0, 1.4]),
    ],
  },
  BOOKS: {
    note: 'books in piles along the walls and on every table, one face down',
    items: [
      left('WALL', 'BOOK_PILE', [2, 7], { kinds: 5 }),
      left('TOP', 'BOOK_PILE', [1, 3], { kinds: 5 }),
      thing('TOP', 'OPEN_BOOK', [1, 1]),
      left('TOP', 'BOOK_FACE_DOWN', [0, 1.6]),
      left('FLOOR', 'BOOK_PILE', [0, 4], { kinds: 5 }),
      left('FLOOR', 'BOOK_FACE_DOWN', [0, 2.6]),
    ],
  },
  CHILD: {
    note: "a child's floor: blocks, a teddy bear, cars, crayons and drawings",
    items: [
      thing('FLOOR', 'BLOCKS', [1, 4]),
      thing('FLOOR', 'TEDDY', [1, 1.3]),
      left('FLOOR', 'TOY_CAR', [2, 8], { kinds: 5 }),
      left('FLOOR', 'BALL', [1, 2]),
      left('FLOOR', 'DRAWING', [1, 7]),
      left('FLOOR', 'CRAYONS', [1, 5]),
      left('TOP', 'DRAWING', [1, 1.4]),
      left('EDGE', 'DRAWING', [0, 1.4], {
        params: { item: 'DRAWING', over: 0.06 },
        sheet: [0.21, 0.06],
      }),
      thing('SEAT', 'TEDDY', [0, 0.7]),
    ],
  },
  PARTY: {
    note: 'a party: a cake, gifts, paper cups, balloons; then hats and confetti on the floor',
    chairs: true,
    items: [
      left('TOP', 'CAKE', [1, 1], { kinds: 1 }),
      left('TOP', 'GIFT', [2, 2], { kinds: 5 }),
      left('TOP', 'PAPER_CUP', [4, 11], { kinds: 5 }),
      left('TOP', 'PARTY_HAT', [1, 2], { kinds: 5 }),
      left('WALL', 'BALLOONS', [2, 3]),
      left('FLOOR', 'GIFT', [1, 1.5], { kinds: 5 }),
      left('FLOOR', 'BALLOON', [2, 8], { kinds: 5 }),
      left('FLOOR', 'PAPER_CUP', [0, 5], { kinds: 5 }),
      left('FLOOR', 'PARTY_HAT', [0, 2.6], { kinds: 5 }),
      left('FLOOR', 'CONFETTI', [0, 5]),
    ],
  },
  MOVING: {
    note: 'moving house: packed boxes along the walls, open ones between',
    items: [
      left('WALL', 'BOX_TAPED', [4, 7], { kinds: 5 }),
      left('FLOOR', 'BOX_TAPED', [0.5, 2.5], { kinds: 5 }),
      left('FLOOR', 'BOX_OPEN', [1, 2.6]),
      left('TOP', 'BOOK_PILE', [1, 2], { kinds: 5 }),
      left('TOP', 'DISH_STACK', [1, 1]),
      left('FLOOR', 'PAPER_BALL', [0, 6]),
      left('FLOOR', 'BOOK_PILE', [0, 2], { kinds: 5 }),
    ],
  },
  NEGLECT: {
    note: 'nobody cares for it: sheets over the furniture, empty bottles, old papers',
    items: [
      { on: 'COVER', model: 'dust_sheet', n: [1, 0.6] },
      left('WALL', 'BOTTLES', [1, 4], { kinds: 4 }),
      left('FLOOR', 'BOTTLES', [0, 2], { kinds: 4 }),
      left('TOP', 'BOTTLES', [0, 1.5], { kinds: 4 }),
      left('FLOOR', 'FOOD_CARTON', [0, 2]),
      left('TOP', 'FOOD_CARTON', [0, 1]),
      left('FLOOR', 'PAPER', [0, 3]),
      left('FLOOR', 'PAPER_BALL', [0, 4]),
      left('WALL', 'PAPER_PILE', [0, 1.6]),
    ],
  },
};

/** Furniture on which nothing is laid down: too hot, too high, or in use. */
const NO_TOP = new Set([
  'chair',
  'sofa',
  'bed',
  'bench',
  'fridge',
  'stove',
  'fireplace',
  'bookshelf',
  'rug',
  'blackboard',
  'rocking_horse',
  'room_window',
  'lamp',
  'potted_plant',
  'sacks',
  'boxes',
  'clutter',
  'tableware',
  'thing',
  'dust_sheet',
  'picture',
  'wall_shelf',
]);
const SEATS = new Set(['chair', 'sofa', 'bed', 'bench']);
/** What sheets are laid over. */
const COVERED = new Set([
  'sofa',
  'bed',
  'table',
  'cabinet',
  'trunk',
  'chair',
  'school_desk',
  'rocking_horse',
]);

/** A level of a piece of furniture, as it stands in the set. */
interface Top {
  key: string;
  at: Vec3;
  yaw: number;
  half: Vec2;
  /** As good as a rectangle: it has edges something can hang over. */
  square: boolean;
}

/** A thing with the shape it will have: its half size about its middle, and its height (m). */
interface Shaped {
  params: Record<string, unknown>;
  half: Vec2;
  reach: number;
  h: number;
}

export interface LivedWish {
  items: readonly LivedItem[];
  turns?: LivedTheme['turns'];
  chairs?: boolean;
  where: 'ROOM' | 'GROUND' | 'ON';
  /** GROUND: about this place. */
  at: Vec2 | null;
  radius: number;
  /** ON: the one top. */
  top: { at: Vec3; yaw: number; half: Vec2 } | null;
  density: number;
  /** 1: everything in its place; 0: as it fell. */
  order: number;
  size: number;
  seed: number;
}

const scaleOf = (p: Pick<SetPiece, 'scale'>): Vec3 =>
  typeof p.scale === 'number' ? [p.scale, p.scale, p.scale] : [...p.scale];

const along = (t: Pick<Top, 'at' | 'yaw'>, u: number, v: number): Vec2 => {
  const [c, s] = [Math.cos(t.yaw), Math.sin(t.yaw)];
  return [t.at[0] + u * c - v * s, t.at[1] + u * s + v * c];
};
const within = (t: Top, x: number, y: number): Vec2 => {
  const [c, s, dx, dy] = [Math.cos(t.yaw), Math.sin(t.yaw), x - t.at[0], y - t.at[1]];
  return [dx * c + dy * s, dy * c - dx * s];
};

/** What things are put on in a set: a table's top, a worktop, a chest. */
export function topsOf(plan: Pick<SetPlan, 'pieces'>, build: BuildModel): Top[] {
  const out: Top[] = [];
  for (const p of plan.pieces) {
    const as = p.instead?.model ?? p.model;
    if (p.layer === 'backdrop' || NO_TOP.has(as) || p.tilt) continue;
    const s = scaleOf(p);
    const levels = levelsOf(build(p.model, p.params).mesh).filter(
      (e) => e.z * s[2] > 0.35 && e.z * s[2] < 1.35 && e.area * s[0] * s[1] > 0.1,
    );
    const most = Math.max(0, ...levels.map((e) => e.area));
    const level = levels.filter((e) => e.area > most * 0.55).at(-1);
    if (!level) continue;
    const middle = along(
      p,
      ((level.lo[0] + level.hi[0]) / 2) * s[0],
      ((level.lo[1] + level.hi[1]) / 2) * s[1],
    );
    const [w, d] = [(level.hi[0] - level.lo[0]) * s[0], (level.hi[1] - level.lo[1]) * s[1]];
    out.push({
      key: p.key,
      at: [middle[0], middle[1], p.at[2] + level.z * s[2]],
      yaw: p.yaw,
      half: [w / 2, d / 2],
      square: fills(level) > 0.9,
    });
  }
  return out;
}

const fills = (e: Level): number => e.area / Math.max(1e-6, (e.hi[0] - e.lo[0]) * (e.hi[1] - e.lo[1]));

/** Lays the things of a theme. Pieces of the plan may change their place; what is new is returned. */
export function liveIn(plan: SetPlan, o: LivedWish, pl: Planner, build: BuildModel): SetPiece[] {
  const mess = 1 - o.order;
  const rng = new Rng(o.seed, 0x6c76);
  const inside = plan.kind === 'INTERIOR';
  const region: { at: Vec2; half: Vec2 } =
    o.where === 'ON' && o.top
      ? {
          at: [o.top.at[0], o.top.at[1]],
          half: [Math.hypot(...o.top.half) + 0.5, Math.hypot(...o.top.half) + 0.5],
        }
      : o.at
        ? { at: o.at, half: [o.radius, o.radius] }
        : { at: [0, 0], half: [Math.min(14, plan.size[0] / 2), Math.min(14, plan.size[1] / 2)] };
  const touch = new PlanTouch(plan, build, region.at, [region.half[0] + 0.3, region.half[1] + 0.3]);
  const marks = plan.spots.filter((q) => q.kind === 'mark');
  const out: SetPiece[] = [];

  const near = (x: number, y: number): boolean =>
    Math.abs(x - region.at[0]) <= region.half[0] &&
    Math.abs(y - region.at[1]) <= region.half[1] &&
    (!o.at || o.where !== 'GROUND' || Math.hypot(x - o.at[0], y - o.at[1]) <= o.radius);

  /** One of the shapes a thing has, chosen before its place is looked for. */
  const shape = (q: LivedItem, how: Record<string, unknown> = {}): Shaped => {
    const params: Record<string, unknown> = { ...q.params };
    if (q.kinds) params.seed = rng.int(1, q.kinds);
    if (q.model === 'clutter' && params.mess === undefined)
      params.mess = Math.round(clampNum(mess + rng.spread(0.2), 0, 1) * 4) / 4;
    Object.assign(params, how);
    const { min, max } = build(q.model, params);
    const half = [0, 1].map((k) => Math.max(0.01, -min[k], max[k]) * o.size) as Vec2;
    return { params, half, reach: Math.max(...half), h: Math.max(0.004, max[2] * o.size) };
  };

  /** Round places that cover the room of a thing together, along its longer side. */
  const discs = (w: Shaped, x: number, y: number, yaw: number): { at: Vec2; r: number }[] => {
    const [hx, hy] = w.half;
    const r = Math.min(hx, hy);
    // (an odd number: one of them in the middle)
    const n = Math.min(11, Math.ceil(w.reach / r)) | 1;
    return Array.from({ length: n }, (_, i) => {
      const d = n === 1 ? 0 : (w.reach - r) * ((2 * i) / (n - 1) - 1);
      return { at: along({ at: [x, y, 0], yaw }, hx > hy ? d : 0, hx > hy ? 0 : d), r };
    });
  };

  /**
   * The height a thing stands at in a place: one that carries all of it, and nothing in its room; null where it has
   * none. `level`: of the top it is to lie on; the ground without.
   */
  const fits = (w: Shaped, x: number, y: number, yaw: number, level?: number): number | null => {
    const at = discs(w, x, y, yaw);
    const open = level === undefined && !inside;
    let z = Infinity;
    let high = -Infinity;
    for (const d of at) {
      if (level === undefined) {
        if (!near(...d.at)) return null;
        // (people walk over a sheet of paper)
        const keep = w.h > 0.02 ? 0.8 : 0.4;
        if (
          marks.some(
            (m) => m.radius && Math.hypot(m.at[0] - d.at[0], m.at[1] - d.at[1]) < m.radius * keep + d.r,
          )
        )
          return null;
      }
      const on = touch.stands(
        d.at[0],
        d.at[1],
        d.r * 0.85,
        level === undefined ? (inside ? 0.12 : 1.3) : level + 0.01,
        open ? 0.05 : 0.005,
      );
      if (on === null || (level !== undefined && Math.abs(on - level) > 0.012)) return null;
      z = Math.min(z, on);
      high = Math.max(high, on);
    }
    if (high - z > (open ? 0.05 : 0.005) || (inside && z < -0.02)) return null;
    return at.every((d) =>
      touch.free(d.at[0], d.at[1], d.r * 1.06, high + (open ? 0.07 : 0.006), high + Math.max(0.03, w.h)),
    )
      ? z
      : null;
  };

  /** Puts a thing down; its room is taken from then on. */
  const put = (q: LivedItem, w: Pick<Shaped, 'params'>, at: Vec3, yaw: number, scale = o.size): void => {
    const p = pl.put(String(w.params.item ?? q.model).toLowerCase(), q.model, w.params, at[0], at[1], {
      z: at[2],
      yaw,
      scale,
    });
    touch.add(p, build);
    out.push(p);
  };

  // what the set had is used by now
  if (o.where === 'ROOM')
    plan.pieces = plan.pieces.map((p) => {
      const t = o.turns?.find(
        (w) => w.from.model === p.model && Object.entries(w.from.params).every(([k, v]) => p.params[k] === v),
      );
      if (!t || rng.next() > clampNum(0.55 + 0.45 * o.density, 0, 1)) return p;
      const m = Math.round(mess * 4) / 4;
      const next = {
        ...p,
        model: t.to.model,
        params: build(t.to.model, { ...t.to.params }) && { ...t.to.params, seed: rng.int(1, 3), mess: m },
      };
      touch.remove(p.key);
      touch.add(next, build);
      return next;
    });
  if (o.where === 'ROOM' && o.chairs && mess > 0.35) moveChairs(plan, o, rng, touch, build, mess, marks);

  const tops: Top[] =
    o.where === 'ON'
      ? o.top
        ? [{ ...o.top, key: '', square: true }]
        : []
      : o.where === 'ROOM'
        ? topsOf(plan, build).filter((t) => near(t.at[0], t.at[1]))
        : [];
  const room = tops.reduce((a, t) => a + 4 * t.half[0] * t.half[1], 0);
  const floor = 4 * region.half[0] * region.half[1] * (o.at ? 0.8 : 1);
  const share: Record<LivedPlace, number> = {
    PLACE: 1,
    COVER: 1,
    SEAT: 1,
    DOOR: 1,
    TOP: o.where === 'ON' ? clampNum(room / 1.2, 0.5, 2) : clampNum(room / 2.4, 0.4, 2.2),
    EDGE: o.where === 'ON' ? 0.8 : clampNum(room / 2.4, 0.4, 2),
    FLOOR: clampNum(floor / 24, 0.35, 4),
    WALL: clampNum(Math.sqrt(floor / 24), 0.5, 2),
  };
  const many = (q: LivedItem): number =>
    Math.floor((q.n[0] + (q.n[1] - q.n[0]) * mess) * o.density * share[q.on] + rng.next());

  const topFor = (): Top => {
    let u = rng.next() * room;
    for (const t of tops) if ((u -= 4 * t.half[0] * t.half[1]) <= 0) return t;
    return tops[tops.length - 1];
  };
  const lay: Record<LivedPlace, (q: LivedItem) => void> = {
    TOP: (q) => {
      const w = shape(q);
      const r = Math.min(...w.half);
      for (let k = 0; k < 36 && tops.length; k++) {
        const t = topFor();
        if (t.half[0] < r || t.half[1] < r) continue;
        const [x, y] = along(t, rng.spread(t.half[0] - r), rng.spread(t.half[1] - r));
        const yaw = t.yaw + (o.order > 0.75 ? rng.spread(0.08) : rng.spread(0.3 + 2.4 * mess));
        const z = fits(w, x, y, yaw, t.at[2]);
        if (z === null) continue;
        put(q, w, [x, y, z], yaw);
        return;
      }
    },
    EDGE: (q) => {
      const w = shape(q);
      const sides = tops.filter((t) => t.square);
      for (let k = 0; k < 40 && sides.length; k++) {
        const t = sides[rng.int(0, sides.length - 1)];
        const side = rng.int(0, 3);
        const [deep, wide] = side % 2 ? [t.half[0], t.half[1]] : [t.half[1], t.half[0]];
        if (wide < w.half[0] * 1.1) continue;
        const u = rng.spread(wide - w.half[0] * 1.05);
        /** So far in from the edge. */
        const place = (d: number): Vec2 => {
          const e = (deep - d) * (side < 2 ? 1 : -1);
          return side % 2 ? along(t, e, u) : along(t, u, e);
        };
        // nothing stands before the edge
        const [fx, fy] = place(-0.13);
        if (!touch.free(fx, fy, 0.08, t.at[2] - (q.sheet ? 0.2 : 0.03), t.at[2] + w.h)) continue;
        // what lies on the wood of it: all of a cup but its rim, of a sheet what does not hang
        const rests = q.sheet ? (q.sheet[0] - q.sheet[1]) * o.size : 2 * (q.lip ?? w.reach) * o.size;
        const on: Shaped = q.sheet
          ? { ...w, half: [w.half[0], rests / 2 - 0.004], reach: Math.max(w.half[0], rests / 2) }
          : { ...w, half: [rests / 2, rests / 2], reach: rests / 2 };
        const mid = place(rests / 2);
        const yaw = Math.atan2(fx - mid[0], -(fy - mid[1]));
        const z = fits(on, mid[0], mid[1], yaw, t.at[2]);
        if (z === null) continue;
        const [x, y] = q.sheet ? place((q.sheet[0] / 2 - q.sheet[1]) * o.size) : mid;
        put(q, w, [x, y, z], yaw + (q.sheet ? 0 : rng.spread(Math.PI)));
        return;
      }
    },
    SEAT: (q) => {
      const w = shape(q);
      const r = Math.min(...w.half);
      const seats = plan.pieces.filter(
        (p) => SEATS.has(p.instead?.model ?? p.model) && !p.tilt && near(p.at[0], p.at[1]),
      );
      for (let k = 0; k < 16 && seats.length; k++) {
        const p = seats[rng.int(0, seats.length - 1)];
        const s = scaleOf(p);
        const b = build(p.model, p.params);
        const level = seatLevel(b.mesh, 0.22 / s[2], 0.85 / s[2]);
        if (!level) continue;
        const room = [0, 1].map((a) => ((b.max[a] - b.min[a]) / 2) * s[a] - 0.12);
        if (Math.min(...room) < r * 0.8) continue;
        const [hx, hy] = room.map((v) => Math.max(0, v - w.reach));
        const [x, y] = along(p, level.at[0] * s[0] + rng.spread(hx), level.at[1] * s[1] + rng.spread(hy));
        // somebody is to sit there
        if (marks.some((m) => !m.radius && Math.hypot(m.at[0] - x, m.at[1] - y) < 0.5)) continue;
        // cloth gives way, and so do cushions: down to where most of it touches
        const heights = Array.from({ length: 9 }, (_, i) =>
          touch.under(
            x + (i ? Math.cos(i) * r * 0.75 : 0),
            y + (i ? Math.sin(i) * r * 0.75 : 0),
            p.at[2] + level.z * s[2] + 0.16,
          ),
        );
        if (heights.some((z) => z === null)) continue;
        const sorted = (heights as number[]).sort((a, c) => a - c);
        if (sorted[8] - sorted[0] > 0.09) continue;
        if (!touch.free(x, y, r * 0.9, sorted[8] + 0.03, sorted[8] + w.h)) continue;
        put(q, w, [x, y, sorted[3]], p.yaw + rng.spread(0.4 + mess * 2));
        return;
      }
    },
    FLOOR: (q) => {
      const w = shape(q);
      const r = Math.min(...w.half);
      // things fall beside where they lay; the rest lies about
      const from = tops.length && w.h < 0.12 ? tops : null;
      for (let k = 0; k < 50; k++) {
        let [x, y] = [
          region.at[0] + rng.spread(region.half[0] - r - 0.05),
          region.at[1] + rng.spread(region.half[1] - r - 0.05),
        ];
        if (from && k < 24 && rng.chance(0.55)) {
          const t = from[rng.int(0, from.length - 1)];
          const a = rng.range(0, Math.PI * 2);
          const d = Math.min(...t.half) + rng.range(0.1, 0.9);
          [x, y] = [t.at[0] + Math.cos(a) * d, t.at[1] + Math.sin(a) * d];
        }
        const yaw = rng.range(-Math.PI, Math.PI);
        const z = fits(w, x, y, yaw);
        if (z === null) continue;
        put(q, w, [x, y, z], yaw);
        return;
      }
    },
    WALL: (q) => {
      if (!inside) return lay.FLOOR(q);
      const w = shape(q);
      const [hx, hy] = [plan.size[0] / 2, plan.size[1] / 2];
      for (let k = 0; k < 60; k++) {
        const side = rng.int(0, 3);
        const t = rng.spread(1);
        const gap = w.half[1] + 0.045 + rng.next() * 0.06 * mess;
        const ends = (v: number): number => t * (v - w.half[0] - 0.05);
        const [x, y, yaw] = [
          [ends(hx), hy - gap, 0],
          [hx - gap, ends(hy), -Math.PI / 2],
          [ends(hx), -hy + gap, Math.PI],
          [-hx + gap, ends(hy), Math.PI / 2],
        ][side];
        const turned = yaw + rng.spread(0.03 + 0.35 * mess);
        const z = fits(w, x, y, turned);
        if (z === null) continue;
        put(q, w, [x, y, z], turned);
        return;
      }
      lay.FLOOR(q);
    },
    DOOR: (q) => {
      const doors = plan.pieces.filter((p) => (p.instead?.model ?? p.model) === 'room_door');
      const w = shape(q);
      const down = (p: SetPiece, u: number, v: number): boolean => {
        const [x, y] = along(p, u, -v);
        const yaw = p.yaw + rng.spread(0.05 + 0.7 * mess);
        const z = fits(w, x, y, yaw);
        if (z !== null) put(q, w, [x, y, z], yaw);
        return z !== null;
      };
      for (const p of doors) {
        const b = build(p.model, p.params);
        const s = scaleOf(p)[0];
        const [r, back] = [w.half[0], w.half[1] + 0.05];
        // in a row beside the frame, on both sides; else as near as there is room
        for (let k = 0; k < 10; k++) {
          const step = Math.floor(k / 2) * (2 * r + 0.02);
          const u = k % 2 ? b.min[0] * s - 0.04 - r - step : b.max[0] * s + 0.04 + r + step;
          if (down(p, u, back + 0.3 * mess * rng.next())) return;
        }
        for (let k = 0; k < 30; k++) if (down(p, rng.spread(1.7), rng.range(back, 1.4))) return;
      }
      if (!doors.length) lay.WALL(q);
    },
    PLACE: () => {},
    COVER: () => {},
  };

  // broad things first: there is always room for a cup
  const sizes = new Map(
    o.items.map((q) => {
      const { min, max } = build(q.model, { ...q.params });
      return [q, Math.max(max[0] - min[0], max[1] - min[1])];
    }),
  );
  const order = [...o.items].sort((a, b) => sizes.get(b)! - sizes.get(a)!);
  for (const q of order.filter((w) => w.on === 'COVER'))
    cover(plan, q, o, mess, rng, touch, build, (at, yaw, params) => put(q, { params }, at, yaw, 1));
  for (const q of o.items.filter((w) => w.on === 'PLACE'))
    for (const t of tops)
      for (const [x, y, yaw] of placesAt(plan, t)) {
        if (rng.next() > clampNum((q.n[0] + (q.n[1] - q.n[0]) * mess) * o.density, 0, 1)) continue;
        const [px, py] = along({ at: [x, y, 0], yaw }, q.off?.[0] ?? 0, q.off?.[1] ?? 0);
        const at: Vec2 = [px + rng.spread(0.05 * mess), py + rng.spread(0.05 * mess)];
        const w = shape(q);
        const turned = yaw + rng.spread(0.35 * mess);
        const z = fits(w, ...at, turned, t.at[2]);
        if (z !== null) put(q, w, [...at, z], turned);
      }
  for (const q of order)
    if (q.on !== 'PLACE' && q.on !== 'COVER' && (o.where !== 'ON' || q.on === 'TOP' || q.on === 'EDGE'))
      for (let n = many(q); n > 0; n--) lay[q.on](q);
  return out;
}

/** The places of who sits at a table: before each chair, 0.2 m from the edge, turned to it. */
function placesAt(plan: Pick<SetPlan, 'pieces'>, t: Top): [x: number, y: number, yaw: number][] {
  const out: [number, number, number][] = [];
  for (const p of plan.pieces) {
    if ((p.instead?.model ?? p.model) !== 'chair' || p.layer === 'backdrop') continue;
    const [u, v] = within(t, p.at[0], p.at[1]);
    const [ox, oy] = [Math.abs(u) - t.half[0], Math.abs(v) - t.half[1]];
    if (Math.max(ox, oy) > 0.75 || Math.min(ox, oy) > 0) continue;
    const end = ox > oy;
    if (end ? t.half[0] < 0.4 : t.half[1] < 0.2) continue;
    const [a, b] = end
      ? [Math.sign(u) * (t.half[0] - 0.2), clampNum(v, -t.half[1] + 0.2, t.half[1] - 0.2)]
      : [clampNum(u, -t.half[0] + 0.2, t.half[0] - 0.2), Math.sign(v) * (t.half[1] - 0.2)];
    const [x, y] = along(t, a, b);
    const turn = end ? (u > 0 ? Math.PI / 2 : -Math.PI / 2) : v > 0 ? Math.PI : 0;
    out.push([x, y, t.yaw + turn]);
  }
  return out;
}

/** Chairs somebody got up from. One that is a place of the staging stays: who is to sit there finds it. */
function moveChairs(
  plan: SetPlan,
  o: LivedWish,
  rng: Rng,
  touch: PlanTouch,
  build: BuildModel,
  mess: number,
  marks: readonly SetPlan['spots'][number][],
): void {
  let fallen = mess > 0.7 ? Math.round(1 + o.density * (mess - 0.7) * 3) : 0;
  plan.pieces = plan.pieces.map((p) => {
    if ((p.instead?.model ?? p.model) !== 'chair' || p.tilt || p.layer === 'backdrop') return p;
    if (marks.some((m) => !m.radius && Math.hypot(m.at[0] - p.at[0], m.at[1] - p.at[1]) < 0.4)) return p;
    if (!rng.chance(0.35 + 0.65 * mess)) return p;
    const mine = new Set([p.key]);
    const b = build(p.model, p.params);
    const s = scaleOf(p);
    const clear = (x: number, y: number, r: number, h: number): boolean =>
      !marks.some((m) => m.radius && Math.hypot(m.at[0] - x, m.at[1] - y) < m.radius * 0.7 + r) &&
      touch.stands(x, y, r * 0.8, 0.12, 0.016) !== null &&
      touch.free(x, y, r, 0.04, h, mine);
    for (let k = 0; k < 10; k++) {
      const falls = fallen > 0 && k < 6;
      const yaw = p.yaw + rng.spread(falls ? 1.1 : 0.25 + 0.7 * mess);
      const back = falls ? rng.range(0.25, 0.7) : rng.range(0.1, 0.18 + 0.3 * mess);
      const foot = along(p, rng.spread(0.12), back);
      if (falls) {
        const half = (b.max[2] * s[2]) / 2;
        const mid = along({ at: [foot[0], foot[1], 0], yaw }, 0, half);
        if (!clear(mid[0], mid[1], half * 0.95, 0.5)) continue;
        const tilt: [number, number] = [onItsBack(b.mesh), 0];
        const lie = { ...p, yaw, tilt };
        const next: SetPiece = { ...lie, at: [foot[0], foot[1], p.at[2] - lowest(b.mesh, lie)] };
        fallen--;
        touch.remove(p.key);
        touch.add(next, build);
        return next;
      }
      if (!clear(foot[0], foot[1], 0.24 * s[0], 0.9)) continue;
      const next: SetPiece = { ...p, at: [foot[0], foot[1], p.at[2]], yaw };
      touch.remove(p.key);
      touch.add(next, build);
      return next;
    }
    return p;
  });
}

/** Sheets over the furniture that has room for one; what stood on it is packed away. */
function cover(
  plan: SetPlan,
  q: LivedItem,
  o: LivedWish,
  mess: number,
  rng: Rng,
  touch: PlanTouch,
  build: BuildModel,
  put: (at: Vec3, yaw: number, params: Record<string, unknown>) => void,
): void {
  for (const p of [...plan.pieces]) {
    if (!COVERED.has(p.instead?.model ?? p.model) || p.layer === 'backdrop' || p.tilt) continue;
    if (rng.next() > clampNum((q.n[0] + (q.n[1] - q.n[0]) * mess) * o.density, 0, 1)) continue;
    const { mesh, min, max } = build(p.model, p.params);
    const s = scaleOf(p);
    const size = [0, 1, 2].map((k) => (max[k] - min[k]) * s[k]);
    if (size[2] > 1.7 || size[0] < 0.35 || size[1] < 0.3) continue;
    // how high its front is, and where its back rises over that
    const share = (i: number): number => (mesh.positions[i + 1] - min[1]) / (max[1] - min[1]) - 0.5;
    let front = 0;
    for (let i = 0; i < mesh.positions.length; i += 3)
      if (share(i) < -0.12) front = Math.max(front, mesh.positions[i + 2] * s[2]);
    let rise = 0.5;
    for (let i = 0; i < mesh.positions.length; i += 3)
      if (mesh.positions[i + 2] * s[2] > front + 0.04) rise = Math.min(rise, share(i));
    const m = pieceMatrix(p);
    const middle = transformPoint3(m, [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, 0]);
    const inv = (x: number, y: number): Vec2 =>
      within({ at: middle, yaw: p.yaw, key: '', half: [0, 0], square: true }, x, y);
    const on = plan.pieces.filter((w) => {
      if (w === p || w.layer === 'backdrop' || w.at[2] - p.at[2] < 0.3 || w.at[2] - p.at[2] > size[2] + 0.05)
        return false;
      const [u, v] = inv(w.at[0], w.at[1]);
      return Math.abs(u) < size[0] / 2 && Math.abs(v) < size[1] / 2;
    });
    const mine = new Set([p.key, ...on.map((w) => w.key)]);
    // what stands close by would reach through the cloth
    const others = plan.pieces.some((w) => {
      if (mine.has(w.key) || w.layer !== 'dressing' || w.at[2] > p.at[2] + size[2]) return false;
      const b = build(w.model, w.params);
      if (b.max[2] * scaleOf(w)[2] < 0.05) return false;
      const r = Math.min((b.max[0] - b.min[0]) * scaleOf(w)[0], (b.max[1] - b.min[1]) * scaleOf(w)[1]) / 2;
      const [u, v] = inv(w.at[0], w.at[1]);
      return Math.abs(u) < size[0] / 2 + r + 0.03 && Math.abs(v) < size[1] / 2 + r + 0.03;
    });
    if (others) continue;
    plan.pieces = plan.pieces.filter((w) => w === p || !on.includes(w));
    for (const w of on) touch.remove(w.key);
    const cm = (v: number): number => Math.ceil(v * 100) / 100;
    const back = size[2] - front > 0.1 ? Math.floor((size[2] - front) * 100) / 100 : 0;
    put([middle[0], middle[1], p.at[2]], p.yaw, {
      width: cm(Math.max(0.3, size[0] + 0.03)),
      depth: cm(Math.max(0.3, size[1] + 0.03)),
      height: cm(size[2] + 0.025),
      back,
      rise: Math.floor(rise * 50) / 50,
      seed: rng.int(1, 5),
    });
  }
}

/** Things somebody chose, of the catalogue or the film's own, as they would lie in a room: small ones on tables too. */
export function livedThings(
  things: readonly { model: string; params?: Record<string, unknown> }[],
  build: BuildModel,
): LivedItem[] {
  return things.flatMap((t): LivedItem[] => {
    const b = build(t.model, t.params ?? {});
    const room = Math.max(b.max[0] - b.min[0], b.max[1] - b.min[1]) / 2;
    const item = { model: t.model, params: t.params ?? {} };
    return b.max[2] - b.min[2] < 0.5 && room < 0.25
      ? [
          { ...item, on: 'TOP', n: [2, 3] },
          { ...item, on: 'FLOOR', n: [0, 4] },
        ]
      : [
          { ...item, on: 'WALL', n: [2, 2] },
          { ...item, on: 'FLOOR', n: [0, 2] },
        ];
  });
}
