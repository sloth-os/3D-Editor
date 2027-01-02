import type { CloudKind } from '../doc/types';
import type { SetSwap } from '../doc/film-types';
import { settleLeaves } from './leaves';
import type { Vec2, Vec3 } from '../math/types';
import { clampNum, smoothstep } from '../generate/builder';
import { GradientNoise } from '../generate/noise';
import { cloudColor, cloudsIn, hasStars, isDark, nightSky, placeLight, type SetLight } from './kinds/light';
import { coverOf, openGround } from './ground-stuff';
import { hexLinear, mixHex, type SetToken } from './palette';
import { TIMES_OF_DAY, worldAt, type HourWish } from './light/times';
import { Planner, facing, titleOf } from './planner';
import type { BuildModel } from './own';
import { buildProp, fitProp } from './props';
import { topLevel, type Level } from './surfaces';
import { layStrewn } from './strew';
import { LIVED_THEMES, liveIn, livedThings } from './lived';
import { nearLine, smoothLine } from './site';
import { SKY_KEYS, type SetPiece, type SetPlan, type SetSpot, type SetSurface } from './types';
import { blocksView, placeVertices } from './views';

/*
 * What is done to a set after its kind has planned it: the ground is shaped, things are strewn in layers,
 * the sky is changed. Each is kept as data with the set (`SetExtras`) and applied to the plan again whenever
 * the set is planned anew, always in the same order: ground, dressing, sky.
 */

export const GROUND_WORKS = ['PATH', 'ROAD', 'STREAM', 'HILL', 'LEVEL'] as const;

/** One change of the ground, in the set's own coordinates. */
export interface GroundWork {
  name: string;
  kind: (typeof GROUND_WORKS)[number];
  /** A path, road or stream: along these points. A hill or a level place: about the first. */
  points: Vec2[];
  /** Width of the way, or diameter of the place (m). */
  width: number;
  /** Depth of the bed, height of the hill, or height of the level place over its middle (m). */
  height: number;
}

export const DRESS_WHERE = ['GROUND', 'ALONG', 'ON', 'ROOM'] as const;

/** One layer of dressing. */
export interface DressLayer {
  name: string;
  /** BRUSH: strewn by hand, every copy where it was put (sets/strew.ts). */
  where: (typeof DRESS_WHERE)[number] | 'BRUSH';
  /** A theme of DRESS_THEMES, or a model with its parameters. */
  theme: string | null;
  model: string | null;
  params: Record<string, unknown>;
  /** Middle and radius of the place (GROUND); null: all of the playing area. */
  at: Vec2 | null;
  radius: number;
  /** ALONG: the line, and how far beside it (m; to the left of its direction). */
  line: Vec2[];
  offset: number;
  /** What people leave behind (sets/lived.ts): 1 everything in its place, 0 as it fell; absent: 0.5. */
  order?: number;
  /** In place of a theme: things of the catalogue and of the film's own, in turn. */
  items?: { model: string; params?: Record<string, unknown> }[];
  /** BRUSH: the copies, packed (sets/strew.ts packCopies). */
  copies?: number[];
  /** ON: the top of something: its middle, height, turn and half size; `key`: of the piece it is, when that stands where the set put it. */
  top: { at: Vec3; yaw: number; half: Vec2; key?: string } | null;
  /** Distance between two things (m); null: the theme's. */
  spacing: number | null;
  density: number;
  /** Steepest and highest or lowest ground it grows on (rise over run; m). */
  slope: number;
  heights: [number, number] | null;
  /** Free distance to paths and roads (m). */
  clear: number;
  size: number;
  seed: number;
  /** The script scenes it is there in alone; absent: always. */
  scenes?: string[];
}

/** Another sky over the set. */
export interface SkyChange {
  light: SetLight;
  /** Where the sun or the moon stands (degrees as daylight counts); null: as the set has it. */
  side: number | null;
  elevation: number | null;
  mist: number;
  clouds: number;
  /** Which kind of clouds; absent: what suits the light. */
  cloud_kind?: CloudKind;
  stars: number;
  moon: boolean;
  aurora: number;
}

export interface SetExtras {
  ground?: GroundWork[];
  dress?: DressLayer[];
  /** Models of the film's own in the place of others (sets/swap.ts). */
  swaps?: SetSwap[];
  sky?: SkyChange;
  /** The time of day of the whole project (set.time_of_day). */
  hour?: HourWish & { time: string };
}

// ---------------------------------------------------------------- themes

interface DressItem {
  model: string;
  params: Record<string, unknown>;
  /** How often, against the others. */
  often?: number;
  /** Many small copies, drawn as instances. */
  many?: boolean;
  size?: number;
  /** Half the room it needs (m). */
  room: number;
  /** How far it is let into the ground (m). */
  sink?: number;
  tokens?: Record<string, string>;
}

export interface DressTheme {
  note: string;
  where: readonly DressLayer['where'][];
  spacing: number;
  /** Grows in patches: 0 evenly … 1 in few thick patches. */
  patchy: number;
  /** Things along a line stand in its direction. */
  aligned?: boolean;
  /** It grows on what stands there, so nothing but marks is in its way. */
  climbs?: boolean;
  items: readonly DressItem[];
  /** It is laid as people leave things: on tables, by the door, along the walls (sets/lived.ts). */
  lived?: boolean;
}

const several = (
  model: string,
  n: number,
  params: (i: number) => Record<string, unknown>,
  o: Omit<DressItem, 'model' | 'params'>,
) => Array.from({ length: n }, (_, i): DressItem => ({ model, params: params(i), ...o }));

/** What a layer of dressing can be. */
export const DRESS_THEMES: Readonly<Record<string, DressTheme>> = {
  FLOWERS: {
    note: 'daisies, bells and poppies in patches',
    where: ['GROUND', 'ALONG'],
    spacing: 0.55,
    patchy: 0.7,
    items: ['DAISY', 'BELL', 'POPPY', 'SPIKE'].map((form, i) => ({
      model: 'flowers',
      params: { form, count: 9, radius: 0.32, height: 0.3, seed: 1 + i },
      tokens: i % 2 ? { petal: 'petal_b' } : undefined,
      many: true,
      room: 0.12,
    })),
  },
  TALL_GRASS: {
    note: 'grass that reaches to the hips',
    where: ['GROUND', 'ALONG'],
    spacing: 0.5,
    patchy: 0.45,
    items: several(
      'tall_grass',
      3,
      (i) => ({ height: [1.05, 0.8, 1.2][i], detail: 1, blades: 34, radius: 0.4, seed: 1 + i }),
      {
        many: true,
        room: 0.16,
        sink: 0.03,
      },
    ),
  },
  LEAVES: {
    note: 'fallen leaves, thicker in hollows and along walls',
    where: ['GROUND', 'ALONG'],
    spacing: 0.8,
    patchy: 0.5,
    items: several('litter', 3, (i) => ({ radius: 0.7, count: 22, seed: 1 + i }), { many: true, room: 0.05 }),
  },
  STONES: {
    note: 'stones of all sizes',
    where: ['GROUND', 'ALONG'],
    spacing: 1.6,
    patchy: 0.4,
    items: [
      ...several('pebbles', 2, (i) => ({ radius: 0.5, count: 9, size: 0.1, seed: 1 + i }), {
        many: true,
        room: 0.3,
      }),
      ...several(
        'rock',
        3,
        (i) => ({
          size: [
            [0.6, 0.45, 0.36],
            [0.35, 0.3, 0.22],
            [1, 0.8, 0.6],
          ][i],
          seed: 1 + i,
        }),
        {
          often: 0.6,
          room: 0.4,
          sink: 0.06,
        },
      ),
    ],
  },
  BUSHES: {
    note: 'bushes and ferns',
    where: ['GROUND', 'ALONG'],
    spacing: 2,
    patchy: 0.4,
    items: [
      ...several('bush', 3, (i) => ({ size: [1.3, 0.9, 1.7][i], height: [0.9, 0.7, 1.2][i], seed: 1 + i }), {
        room: 0.6,
        sink: 0.05,
      }),
      ...several('fern', 2, (i) => ({ size: 0.9, seed: 1 + i }), { many: true, room: 0.35 }),
    ],
  },
  TREES: {
    note: 'broad trees and birches',
    where: ['GROUND', 'ALONG'],
    spacing: 5.5,
    patchy: 0.2,
    items: [
      ...several('broadleaf', 2, (i) => ({ height: [7, 8.5][i], radius: 2.4, seed: 1 + i, detail: 1 }), {
        room: 0.8,
        sink: 0.1,
      }),
      ...several('birch', 1, () => ({ height: 8, seed: 2, detail: 1 }), { room: 0.6, sink: 0.1 }),
    ],
  },
  PINES: {
    note: 'firs and pines',
    where: ['GROUND', 'ALONG'],
    spacing: 4,
    patchy: 0.25,
    items: several(
      'conifer',
      3,
      (i) => ({ height: [9, 6.5, 11][i], radius: [1.9, 1.5, 2.2][i], seed: 1 + i, detail: 1 }),
      {
        room: 0.7,
        sink: 0.1,
      },
    ),
  },
  MUSHROOMS: {
    note: 'mushrooms in rings and groups',
    where: ['GROUND', 'ALONG'],
    spacing: 1,
    patchy: 0.8,
    items: several('mushrooms', 3, (i) => ({ size: 0.16, count: 5, seed: 1 + i }), {
      many: true,
      room: 0.12,
    }),
  },
  CARGO: {
    note: 'crates, barrels and sacks',
    where: ['GROUND', 'ALONG'],
    spacing: 1.3,
    patchy: 0.5,
    items: [
      { model: 'crate', params: { size: [0.7, 0.5, 0.42], lid: true, seed: 1 }, room: 0.45 },
      { model: 'crate', params: { size: [0.55, 0.4, 0.32], fill: 'APPLES', seed: 2 }, room: 0.38 },
      { model: 'barrel', params: { seed: 1 }, room: 0.4 },
      { model: 'barrel', params: { lying: true, seed: 3 }, room: 0.6, often: 0.4 },
      { model: 'sacks', params: { count: 3, seed: 2 }, room: 0.6 },
    ],
  },
  TOYS: {
    note: 'blocks, a teddy bear, a drum of pencils, cushions on the floor',
    where: ['GROUND', 'ON'],
    spacing: 0.7,
    patchy: 0.2,
    items: ['BLOCKS', 'TEDDY', 'CUSHION', 'BOOKS', 'PENCILS'].map((item, i) => ({
      model: 'thing',
      params: { item, seed: 1 + i },
      room: 0.22,
    })),
  },
  TEA: {
    note: 'a teapot, cups, bread and a vase on a table',
    where: ['ON'],
    spacing: 0.32,
    patchy: 0,
    items: ['TEAPOT', 'CUP', 'PLATE', 'CUP', 'VASE', 'BREAD_BOARD', 'MUG'].map((item, i) => ({
      model: 'tableware',
      params: { item, seed: 1 + i },
      room: 0.13,
    })),
  },
  DESK: {
    note: 'books, papers, pencils, a globe, an open book on a table',
    where: ['ON'],
    spacing: 0.34,
    patchy: 0,
    items: ['OPEN_BOOK', 'BOOKS', 'PAPERS', 'PENCILS', 'GLOBE', 'ALARM_CLOCK'].map((item, i) => ({
      model: 'thing',
      params: { item, seed: 1 + i },
      room: 0.16,
    })),
  },
  CANDLES: {
    note: 'candles and lanterns',
    where: ['ON', 'GROUND', 'ALONG'],
    spacing: 0.4,
    patchy: 0,
    items: [
      { model: 'tableware', params: { item: 'CANDLE', seed: 1 }, room: 0.08 },
      { model: 'tableware', params: { item: 'CANDLE', seed: 2 }, room: 0.08 },
      { model: 'thing', params: { item: 'LANTERN', seed: 1 }, room: 0.12, often: 0.5 },
    ],
  },
  FENCE: {
    note: 'a wooden fence',
    where: ['ALONG'],
    spacing: 2.5,
    patchy: 0,
    aligned: true,
    items: several('rail_fence', 3, (i) => ({ length: 2.5, seed: 1 + i }), { room: 0.2, sink: 0.03 }),
  },
  HEDGE: {
    note: 'a clipped hedge',
    where: ['ALONG'],
    spacing: 2,
    patchy: 0,
    aligned: true,
    items: several('hedge', 3, (i) => ({ length: 2.05, seed: 1 + i }), { room: 0.3, sink: 0.05 }),
  },
  IVY: {
    note: 'ivy that climbs a wall: lay the line along its face, the wall on the left of it',
    where: ['ALONG'],
    spacing: 1.9,
    patchy: 0.15,
    aligned: true,
    climbs: true,
    items: several('creeper', 4, (i) => ({ width: 2.3, height: [2.6, 1.9, 3.2, 2.2][i], seed: 1 + i }), {
      room: 0.1,
    }),
  },
  WALL: {
    note: 'a low wall of field stones',
    where: ['ALONG'],
    spacing: 2.5,
    patchy: 0,
    aligned: true,
    items: several('stone_wall', 3, (i) => ({ length: 2.55, seed: 1 + i }), { room: 0.3, sink: 0.08 }),
  },
  LAMPS: {
    note: 'street lamps',
    where: ['ALONG'],
    spacing: 9,
    patchy: 0,
    aligned: true,
    items: [{ model: 'street_lamp', params: { height: 3.4 }, room: 0.3 }],
  },
  BENCHES: {
    note: 'benches and tubs of flowers',
    where: ['ALONG'],
    spacing: 4,
    patchy: 0,
    aligned: true,
    items: [
      { model: 'bench', params: { seed: 1 }, room: 0.9 },
      { model: 'flower_tub', params: { seed: 1 }, room: 0.4 },
    ],
  },
  ...Object.fromEntries(
    Object.entries(LIVED_THEMES).map(([id, t]): [string, DressTheme] => [
      id,
      {
        note: t.note,
        where: [
          'ROOM',
          ...(t.items.some((q) => q.on === 'TOP') ? (['ON'] as const) : []),
          ...(t.items.some((q) => q.on === 'FLOOR') ? (['GROUND'] as const) : []),
        ],
        spacing: 1,
        patchy: 0,
        items: [],
        lived: true,
      },
    ]),
  ),
};

// ---------------------------------------------------------------- the ground as it is planned

/** Heights of a plan's ground, by the triangles of its faces. */
export class PlanGround {
  private readonly cells = new Map<number, number[]>();
  private readonly cell = 2;
  /** The land alone. */
  readonly surface: SetSurface | null;
  private body: Pick<SetSurface, 'positions' | 'faces'> | null;

  /** The ground of a plan; `paved`: with what lies on it (paving, a pavement), but no water. */
  constructor(plan: Pick<SetPlan, 'surfaces'>, paved = false) {
    const land = plan.surfaces.find((s) => s.key === 'ground' || s.key === 'floor') ?? null;
    const more = paved
      ? plan.surfaces.filter(
          (s) => s !== land && s.layer === 'ground' && !/sea|water|lake|pond|foam/.test(s.key),
        )
      : [];
    this.surface = land;
    this.body = land;
    if (land && more.length) {
      const all = { positions: land.positions.slice(), faces: land.faces.slice() };
      for (const s of more) {
        const from = all.positions.length / 3;
        for (const v of s.positions) all.positions.push(v);
        for (const f of s.faces) all.faces.push(f.map((v) => v + from));
      }
      this.body = all;
    }
    if (!this.body) return;
    const P = this.body.positions;
    const list = this.body.faces;
    for (let i = 0; i < list.length; i++) {
      let [x0, x1, y0, y1] = [Infinity, -Infinity, Infinity, -Infinity];
      for (const v of list[i]) {
        x0 = Math.min(x0, P[v * 3]);
        x1 = Math.max(x1, P[v * 3]);
        y0 = Math.min(y0, P[v * 3 + 1]);
        y1 = Math.max(y1, P[v * 3 + 1]);
      }
      if (x0 > 220 || x1 < -220 || y0 > 220 || y1 < -220) continue;
      for (
        let a = Math.floor(Math.max(-220, x0) / this.cell);
        a <= Math.floor(Math.min(220, x1) / this.cell);
        a++
      )
        for (
          let b = Math.floor(Math.max(-220, y0) / this.cell);
          b <= Math.floor(Math.min(220, y1) / this.cell);
          b++
        ) {
          const k = a * 4096 + b;
          const c = this.cells.get(k);
          if (c) c.push(i);
          else this.cells.set(k, [i]);
        }
    }
  }

  /** Height at a place; null: there is no ground. */
  at(x: number, y: number): number | null {
    const s = this.body;
    if (!s) return null;
    const P = s.positions;
    let best: number | null = null;
    for (const i of this.cells.get(Math.floor(x / this.cell) * 4096 + Math.floor(y / this.cell)) ?? []) {
      const f = s.faces[i];
      for (let k = 1; k + 1 < f.length; k++) {
        const [a, b, c] = [f[0] * 3, f[k] * 3, f[k + 1] * 3];
        const [ux, uy, vx, vy] = [P[b] - P[a], P[b + 1] - P[a + 1], P[c] - P[a], P[c + 1] - P[a + 1]];
        const det = ux * vy - uy * vx;
        if (Math.abs(det) < 1e-12) continue;
        const [dx, dy] = [x - P[a], y - P[a + 1]];
        const u = (dx * vy - dy * vx) / det;
        const v = (ux * dy - uy * dx) / det;
        if (u < -1e-6 || v < -1e-6 || u + v > 1 + 1e-6) continue;
        const z = P[a + 2] + u * (P[b + 2] - P[a + 2]) + v * (P[c + 2] - P[a + 2]);
        if (best === null || z > best) best = z;
      }
    }
    return best;
  }

  slope(x: number, y: number): number {
    const d = 0.4;
    const [a, b, c, e] = [this.at(x - d, y), this.at(x + d, y), this.at(x, y - d), this.at(x, y + d)];
    if (a === null || b === null || c === null || e === null) return Infinity;
    return Math.hypot(b - a, e - c) / (2 * d);
  }
}

/** What a plan needs of the document it is for (sets/swap.ts planModels). */
export interface PlanModels {
  build: BuildModel;
  /** Puts the film's own models into the plan, from these pieces and scatters on. */
  swap?: (plan: SetPlan, since: { pieces: number; scatters: number }) => void;
}

/** A plan with a set's extras applied. The plan itself is not changed. */
export function applyExtras(
  base: SetPlan,
  extras: SetExtras = {},
  models: PlanModels = { build: buildProp },
): SetPlan {
  if (!extras.ground?.length && !extras.dress?.length && !extras.sky && !extras.hour && !models.swap)
    return base;
  const plan: SetPlan = {
    ...base,
    palette: { ...base.palette },
    surfaces: [...base.surfaces],
    pieces: [...base.pieces],
    scatters: [...base.scatters],
    lamps: [...base.lamps],
    spots: [...base.spots],
    parts: [...base.parts],
    ways: [...base.ways],
    waters: [...base.waters],
    warnings: [...base.warnings],
  };
  for (const g of extras.ground ?? []) shapeGround(plan, g);
  // what things are strewn on has its own shape by then
  models.swap?.(plan, { pieces: 0, scatters: 0 });
  const since = { pieces: plan.pieces.length, scatters: plan.scatters.length };
  for (const d of extras.dress ?? []) if (!d.scenes) dress(plan, d, models.build);
  if (since.pieces < plan.pieces.length || since.scatters < plan.scatters.length) models.swap?.(plan, since);
  if (extras.sky) changeSky(plan, extras.sky);
  if (extras.hour) {
    const t = TIMES_OF_DAY[extras.hour.time];
    if (t) plan.world = worldAt(plan.world, t, extras.hour, isRoom(plan));
  }
  settleLeaves(plan);
  return plan;
}

/** Whether a set is a closed room, where fog stays outside. The lamp room is glass all round. */
const isRoom = (p: SetPlan): boolean =>
  (p.kind === 'INTERIOR' && p.variant !== 'LAMP_ROOM') || p.params.place === 'HALL';

// ---------------------------------------------------------------- ground works

/** The slots of a ground some of whose faces get another cover: those with more than half of it. */
function coveredBy(
  plan: SetPlan,
  s: SetSurface,
  token: string,
  share: Float32Array,
): Pick<SetSurface, 'slots' | 'face_slots'> {
  const slots = [...s.slots];
  const face_slots = [...s.face_slots];
  const slot = coverOf(token);
  if (
    s.key !== 'ground' ||
    slots[0] !== 'ground' ||
    openGround(plan.kind, plan.variant, plan.params.season) === 'SNOW'
  )
    return { slots, face_slots };
  let to = slots.indexOf(slot);
  s.faces.forEach((f, i) => {
    if (f.reduce((a, v) => a + share[v], 0) <= f.length / 2) return;
    if (to < 0) {
      to = slots.push(slot) - 1;
      plan.palette[slot] = plan.palette.ground;
    }
    face_slots[i] = to;
  });
  return { slots, face_slots };
}

function shapeGround(plan: SetPlan, g: GroundWork): void {
  const old = new PlanGround(plan);
  const s = old.surface;
  if (!s) {
    plan.warnings.push(`${g.name}: the set has no ground to shape`);
    return;
  }
  const line = g.points.length > 1 ? smoothLine(g.points, 0.6) : g.points;
  const way = g.kind === 'PATH' || g.kind === 'ROAD' || g.kind === 'STREAM';
  const half = g.width / 2;
  const noise = new GradientNoise(plan.seed + 77);
  /** Distance to the middle of the work, 0 … */
  const away = (x: number, y: number): number =>
    line.length > 1 ? nearLine(line, x, y).d : Math.hypot(x - line[0][0], y - line[0][1]);
  const heights = line.map(([x, y]) => old.at(x, y) ?? 0);
  // a way does not follow every bump
  const even = heights.map((_, i) => {
    let [sum, n] = [0, 0];
    for (let k = Math.max(0, i - 3); k <= Math.min(heights.length - 1, i + 3); k++) {
      sum += heights[k];
      n++;
    }
    return sum / n;
  });
  const target = (x: number, y: number, z: number, d: number): number => {
    if (g.kind === 'HILL')
      return z + g.height * smoothstep(half, 0, d) * (1 + 0.12 * noise.noise3(x / 3, y / 3, 1));
    if (g.kind === 'LEVEL') return z + (even[0] + g.height - z) * smoothstep(half * 1.5, half, d);
    const i = Math.min(even.length - 1, Math.round(nearLine(line, x, y).t * (even.length - 1)));
    const bed = even[i] - (g.kind === 'STREAM' ? g.height * smoothstep(half * 1.25, half * 0.35, d) : 0.04);
    const reach = g.kind === 'STREAM' ? half + 0.9 + g.height : half + 1.4;
    return z + (bed - z) * smoothstep(reach, half * 0.9, d);
  };
  const positions = [...s.positions];
  const shades = [...s.shades];
  const ground = hexLinear(plan.palette[s.slots[0]] ?? '#808080');
  const token: SetToken | null =
    g.kind === 'STREAM' ? 'bank' : g.kind === 'PATH' || g.kind === 'ROAD' ? 'path' : null;
  const paint = token ? hexLinear(plan.palette[token] ?? '#b09a70') : null;
  const limit = (way ? half + 3 + g.height : half * 1.6) + 0.5;
  // how much of the work's own earth lies at each point
  const earth = new Float32Array(positions.length / 3);
  for (let i = 0; i < positions.length; i += 3) {
    const [x, y, z] = [positions[i], positions[i + 1], positions[i + 2]];
    const d = away(x, y);
    if (d > limit) continue;
    positions[i + 2] = target(x, y, z, d);
    if (paint) {
      const edge = half + 0.25 * noise.noise3(x / 1.3, y / 1.3, 4);
      const m = 0.95 * smoothstep(edge + 0.3, edge - 0.2, d);
      earth[i / 3] = m;
      const worn = 0.92 + 0.08 * noise.noise3(x / 0.9, y / 0.9, 7);
      for (let k = 0; k < 3; k++) {
        const want = clampNum((paint[k] * worn) / Math.max(1e-4, ground[k]), 0, 1);
        shades[i + k] += (want - shades[i + k]) * m;
      }
    }
  }
  const at = plan.surfaces.indexOf(s);
  plan.surfaces[at] = { ...s, positions, shades, ...(token ? coveredBy(plan, s, token, earth) : {}) };
  const now = new PlanGround(plan);
  const lift = (x: number, y: number): number => {
    if (away(x, y) > limit) return 0;
    const [a, b] = [old.at(x, y), now.at(x, y)];
    return a === null || b === null ? 0 : b - a;
  };
  const inWay = (x: number, y: number, r: number): boolean => way && away(x, y) < half + r;
  const kept: SetPiece[] = [];
  for (const p of plan.pieces) {
    if (p.layer === 'backdrop') {
      kept.push(p);
      continue;
    }
    const wide = roomOf(buildProp, p.model, p.params) * (typeof p.scale === 'number' ? p.scale : p.scale[0]);
    if (inWay(p.at[0], p.at[1], Math.min(0.8, wide * 0.6))) {
      if (p.layer === 'dressing') continue;
      plan.warnings.push(`${g.name}: '${p.label}' (${p.key}) stands in its way`);
    }
    const z = lift(p.at[0], p.at[1]);
    kept.push(z ? { ...p, at: [p.at[0], p.at[1], p.at[2] + z] } : p);
  }
  plan.pieces = kept;
  plan.scatters = plan.scatters
    .map((q) => {
      if (q.layer === 'backdrop') return q;
      const points: number[] = [];
      for (let i = 0; i < q.points.length; i += 3) {
        const [x, y, z] = [q.points[i], q.points[i + 1], q.points[i + 2]];
        if (inWay(x, y, 0.1)) continue;
        points.push(x, y, Math.round((z + lift(x, y)) * 1e3) / 1e3);
      }
      return { ...q, points };
    })
    .filter((q) => q.points.length);
  const shift = (v: Vec3): Vec3 => [v[0], v[1], v[2] + lift(v[0], v[1])];
  plan.spots = plan.spots.map((q) => ({ ...q, at: shift(q.at), ...(q.look ? { look: shift(q.look) } : {}) }));
  plan.parts = plan.parts.map((q) => ({ ...q, at: shift(q.at) }));
  if (!way || line.length < 2) return;
  const entry = {
    key: g.name,
    kind:
      g.kind === 'STREAM' ? ('stream' as const) : g.kind === 'ROAD' ? ('road' as const) : ('path' as const),
    points: line,
    width: g.width,
  };
  plan.ways.push(entry);
  if (g.kind === 'STREAM') {
    const pl = new Planner(plan.seed, null);
    pl.water({
      key: `${g.name}_water`,
      label: 'Stream',
      way: entry,
      width: g.width * 1.05,
      level: (t) => even[Math.min(even.length - 1, Math.round(t * (even.length - 1)))] - g.height * 0.45,
    });
    plan.surfaces.push(...pl.surfaces);
  }
}

/** The top things stand on as the plan has it: another model may have taken the place of what was there. */
function topNow(
  plan: SetPlan,
  top: NonNullable<DressLayer['top']>,
  build: BuildModel,
): NonNullable<DressLayer['top']> {
  const p = top.key === undefined ? undefined : plan.pieces.find((q) => q.key === top.key);
  // (a layer names the piece since there are models of the film's own; without one nothing has changed)
  if (!p?.instead) return top;
  const level = topLevel(build(p.model, p.params).mesh);
  if (!level) return top;
  const s = typeof p.scale === 'number' ? [p.scale, p.scale, p.scale] : p.scale;
  return { ...topOf(level, s), ...placeOn(p, level, s) };
}

/** Half the room there is on a level, `s` times its size: a round top is smaller at its corners. */
export function topOf(level: Level, s: readonly number[]): { half: Vec2 } {
  const [w, d] = [level.hi[0] - level.lo[0], level.hi[1] - level.lo[1]];
  const inner = level.area / Math.max(1e-6, w * d) < 0.86 ? 0.74 : 0.95;
  return { half: [(w / 2) * s[0] * inner, (d / 2) * s[1] * inner] };
}

function placeOn(p: SetPiece, level: Level, s: readonly number[]): { at: Vec3; yaw: number } {
  const [x, y] = [((level.lo[0] + level.hi[0]) / 2) * s[0], ((level.lo[1] + level.hi[1]) / 2) * s[1]];
  const [c, q] = [Math.cos(p.yaw), Math.sin(p.yaw)];
  return { at: [p.at[0] + x * c - y * q, p.at[1] + x * q + y * c, p.at[2] + level.z * s[2]], yaw: p.yaw };
}

/** Half the width of a prop (m). */
function roomOf(build: BuildModel, model: string, params: Record<string, unknown>): number {
  const { min, max } = build(model, fitProp(model, params));
  return Math.max(max[0] - min[0], max[1] - min[1]) / 2;
}

// ---------------------------------------------------------------- dressing

/** A layer of what people leave behind, over the whole place. */
export const livedLayer = (
  q: { theme: string; order: number; density: number },
  seed: number,
): DressLayer => ({
  name: q.theme.toLowerCase(),
  where: 'ROOM',
  theme: q.theme,
  model: null,
  params: {},
  at: null,
  radius: 3,
  line: [],
  offset: 0,
  top: null,
  spacing: null,
  density: q.density,
  slope: 0.7,
  heights: null,
  clear: 0.2,
  size: 1,
  seed,
  order: q.order,
});

/** What a layer strews in place of a theme. */
const thingsOf = (d: DressLayer): { model: string; params: Record<string, unknown> }[] =>
  d.items?.map((q) => ({ model: q.model, params: q.params ?? {} })) ??
  (d.model ? [{ model: d.model, params: d.params }] : []);

function dress(plan: SetPlan, d: DressLayer, build: BuildModel): void {
  if (d.where === 'BRUSH') return layStrewn(plan, d, build, new PlanGround(plan, true));
  const things = d.theme ? [] : thingsOf(d);
  const rooms = things.map((q) => roomOf(build, q.model, q.params));
  const theme: DressTheme | undefined = d.theme
    ? DRESS_THEMES[d.theme]
    : {
        note: '',
        where: DRESS_WHERE,
        spacing: Math.max(0.15, 2.4 * Math.max(0, ...rooms)),
        patchy: 0,
        items: things.map((q, i) => ({ ...q, room: Math.min(3, rooms[i]) })),
        lived: d.where === 'ROOM',
      };
  if (!theme) return;
  const pl = new Planner(d.seed * 31 + 7, null);
  const rng = pl.rng(0x6472);
  const spacing = (d.spacing ?? theme.spacing) * d.size;
  const ground = d.where === 'ON' ? null : new PlanGround(plan, true);
  const noise = new GradientNoise(d.seed * 13 + 5);
  const marks = plan.spots.filter((q) => q.kind === 'mark');
  const placed: { x: number; y: number; r: number }[] = [];
  const solids =
    d.where === 'ON'
      ? []
      : plan.pieces
          .filter((p) => p.layer !== 'backdrop')
          .map((p) => ({
            x: p.at[0],
            y: p.at[1],
            r: Math.min(
              5,
              roomOf(build, p.model, p.params) * (typeof p.scale === 'number' ? p.scale : p.scale[0]) * 0.8,
            ),
          }));
  const free = (x: number, y: number, r: number): boolean =>
    !marks.some((m) => Math.hypot(m.at[0] - x, m.at[1] - y) < (m.radius || 0.45) + r) &&
    !solids.some((s) => Math.hypot(s.x - x, s.y - y) < s.r + r * 0.6) &&
    !placed.some((s) => Math.hypot(s.x - x, s.y - y) < (s.r + r) * 0.85) &&
    !(
      d.clear > 0 &&
      d.where === 'GROUND' &&
      plan.ways.some((w) => nearLine(w.points, x, y).d < w.width / 2 + d.clear + r * 0.5)
    );
  const weights = theme.items.map((q) => q.often ?? 1);
  const all = weights.reduce((a, b) => a + b, 0);
  const pick = (): number => {
    let u = rng.next() * all;
    for (let i = 0; i < weights.length; i++) if ((u -= weights[i]) <= 0) return i;
    return weights.length - 1;
  };
  const many = new Map<number, number[]>();
  const pieces: SetPiece[] = [];
  const put = (i: number, x: number, y: number, z: number, yaw: number): void => {
    const q = theme.items[i];
    placed.push({ x, y, r: q.room * d.size });
    if (q.many) {
      const list = many.get(i) ?? [];
      many.set(i, list);
      list.push(...[x, y, z - (q.sink ?? 0)].map((v) => Math.round(v * 1e3) / 1e3));
      return;
    }
    pieces.push(
      pl.put(q.model, q.model, q.params, x, y, {
        z: z - (q.sink ?? 0) * d.size,
        yaw,
        scale: d.size * (theme.aligned ? 1 : rng.range(0.88, 1.12)),
        tokens: q.tokens,
      }),
    );
  };

  if (theme.lived) {
    const t = d.theme ? LIVED_THEMES[d.theme] : { items: livedThings(things, build) };
    pieces.push(
      ...liveIn(
        plan,
        {
          items: t.items,
          turns: 'turns' in t ? t.turns : undefined,
          chairs: 'chairs' in t && t.chairs,
          where: d.where === 'ON' || d.where === 'GROUND' ? d.where : 'ROOM',
          at: d.at,
          radius: d.radius,
          top: d.top ? topNow(plan, d.top, build) : null,
          density: d.density,
          order: d.order ?? 0.5,
          size: d.size,
          seed: d.seed,
        },
        pl,
        build,
      ),
    );
  } else if (d.where === 'ON' && d.top) {
    const { at, yaw, half } = topNow(plan, d.top, build);
    const [c, s] = [Math.cos(yaw), Math.sin(yaw)];
    const tries = Math.min(400, Math.ceil(((4 * half[0] * half[1]) / spacing ** 2) * 9));
    const want = Math.max(1, Math.round(((4 * half[0] * half[1]) / spacing ** 2) * 0.75 * d.density));
    for (let i = 0; i < tries && pieces.length < Math.min(60, want); i++) {
      const k = pieces.length % theme.items.length;
      const r = theme.items[k].room * d.size;
      const [hx, hy] = [half[0] - r, half[1] - r];
      if (hx < 0 || hy < 0) continue;
      const [u, v] = [rng.spread(hx), rng.spread(hy)];
      const [x, y] = [at[0] + u * c - v * s, at[1] + u * s + v * c];
      if (placed.some((q) => Math.hypot(q.x - x, q.y - y) < q.r + r)) continue;
      put(k, x, y, at[2], yaw + rng.spread(0.5));
    }
  } else if (d.where === 'ALONG' && d.line.length > 1) {
    const line = smoothLine(d.line, 0.25);
    let length = 0;
    for (let i = 1; i < line.length; i++)
      length += Math.hypot(line[i][0] - line[i - 1][0], line[i][1] - line[i - 1][1]);
    const n = Math.min(400, Math.floor(length / spacing + 1e-6));
    for (let i = 0; i < n; i++) {
      if (!theme.aligned && !rng.chance(clampNum(d.density, 0, 1))) continue;
      const t = theme.aligned ? (i + 0.5) / n : clampNum((i + 0.5 + rng.spread(0.35)) / n, 0, 1);
      const k = Math.min(line.length - 2, Math.floor(t * (line.length - 1)));
      const f = t * (line.length - 1) - k;
      const [a, b] = [line[k], line[k + 1]];
      const dir = Math.atan2(b[1] - a[1], b[0] - a[0]);
      const off = d.offset + (theme.aligned ? 0 : rng.spread(spacing * 0.25));
      const x = a[0] + (b[0] - a[0]) * f - Math.sin(dir) * off;
      const y = a[1] + (b[1] - a[1]) * f + Math.cos(dir) * off;
      const z = ground!.at(x, y);
      if (z === null) continue;
      const q = theme.aligned ? i % theme.items.length : pick();
      if (!theme.climbs && !free(x, y, theme.aligned ? 0.05 : theme.items[q].room * d.size)) continue;
      put(q, x, y, z, theme.aligned ? dir : rng.range(-Math.PI, Math.PI));
    }
  } else if (d.where === 'GROUND') {
    const [mx, my] = d.at ?? [0, 0];
    const [hx, hy] = d.at ? [d.radius, d.radius] : [plan.size[0] / 2, plan.size[1] / 2];
    const [nx, ny] = [Math.ceil((2 * hx) / spacing), Math.ceil((2 * hy) / spacing)];
    const step = Math.max(1, Math.sqrt((nx * ny) / 6000));
    for (let j = 0; j < ny; j += step)
      for (let i = 0; i < nx; i += step) {
        const x = mx - hx + (i + rng.next()) * spacing;
        const y = my - hy + (j + rng.next()) * spacing;
        const chance = rng.next();
        const which = pick();
        if (d.at && Math.hypot(x - mx, y - my) > d.radius * (0.9 + 0.1 * noise.noise3(x, y, 2))) continue;
        const patch = 0.5 + 0.5 * noise.noise3(x / (spacing * 5), y / (spacing * 5), 1);
        const grows = 1 - theme.patchy + theme.patchy * 1.6 * smoothstep(0.35, 0.7, patch);
        if (chance > 0.72 * d.density * grows) continue;
        const z = ground!.at(x, y);
        if (z === null || ground!.slope(x, y) > d.slope) continue;
        if (d.heights && (z < d.heights[0] || z > d.heights[1])) continue;
        if (plan.waters.some((w) => z < w.level + 0.05)) continue;
        if (!free(x, y, theme.items[which].room * d.size)) continue;
        put(which, x, y, z, rng.range(-Math.PI, Math.PI));
      }
  }

  // nothing right before the lens of a camera spot
  const cameras = plan.spots.filter((q): q is SetSpot => q.kind === 'camera' && !!q.look);
  const seen = pieces.filter((p) => {
    const near = cameras.filter((c) => Math.hypot(c.at[0] - p.at[0], c.at[1] - p.at[1]) < 14);
    if (!near.length) return true;
    const vs = placeVertices(p, build);
    const { mesh } = build(p.model, p.params);
    return !near.some((c) => blocksView(c, vs, mesh.faces));
  });
  const keyOf = (k: string): string => `${d.name}:${k}`;
  for (const p of seen) plan.pieces.push({ ...p, key: keyOf(p.key) });
  for (const [i, points] of many) {
    const q = theme.items[i];
    plan.scatters.push({
      key: keyOf(`${q.model}_${i + 1}`),
      label: `${titleOf(d.name.toLowerCase())} ${titleOf(q.model)}${i ? ` ${i + 1}` : ''}`,
      layer: 'scatter',
      model: q.model,
      params: fitProp(q.model, q.params),
      points,
      size: 1.12 * d.size * (q.size ?? 1),
      size_random: 0.35,
      seed: 100 + d.seed + i,
      ...(q.tokens ? { tokens: q.tokens } : {}),
    });
  }
  if (!seen.length && !many.size)
    plan.warnings.push(
      `${d.name}: there is no free place for ${(d.theme ?? d.model ?? 'these things').toLowerCase()}`,
    );
}

// ---------------------------------------------------------------- sky

/** Direction (radians from +Y towards +X) the cameras of a plan look, on the whole. */
function outlook(plan: SetPlan): number {
  const wide = plan.spots.find((s) => s.kind === 'camera' && s.look);
  return wide ? Math.PI - facing(wide.at, wide.look!) : 0;
}

/** A sky over a set `size` metres wide in a light, with what is usual in it. */
export function skyFor(
  light: SetLight,
  size: number,
  o: { mist?: number; clouds?: number } & Partial<Omit<SkyChange, 'light' | 'mist' | 'clouds'>> = {},
): SkyChange {
  const { mist = 0.1, clouds: cloudy = 0.4 } = o;
  const thick = mist < 0.02 ? 0 : 0.0006 + 0.012 * mist ** 1.6;
  return {
    light,
    side: o.side ?? null,
    elevation: o.elevation ?? null,
    mist: thick * Math.min(1, 40 / Math.max(10, size)),
    clouds: cloudy,
    ...(o.cloud_kind ? { cloud_kind: o.cloud_kind } : {}),
    stars: o.stars ?? (hasStars(light) ? 0.7 : 0),
    moon: o.moon ?? hasStars(light),
    aurora: o.aurora ?? 0,
  };
}

function changeSky(plan: SetPlan, o: SkyChange): void {
  plan.surfaces = plan.surfaces.filter((s) => !SKY_KEYS.test(s.key));
  plan.pieces = plan.pieces.filter((p) => !(p.layer === 'backdrop' && SKY_KEYS.test(p.key)));
  const pl = new Planner(plan.seed, null);
  const towards = outlook(plan);
  const far = plan.surfaces.reduce((m, s) => {
    if (s.layer === 'ground') return m;
    for (let i = 0; i < s.positions.length; i += 3)
      m = Math.max(m, Math.hypot(s.positions[i], s.positions[i + 1]));
    return m;
  }, 300);
  const distance = Math.max(600, far * 1.25);
  if (o.stars > 0 || o.moon || o.aurora > 0)
    nightSky(pl, {
      stars: o.stars,
      moon: o.moon ? { azimuth: towards + 0.42, height: 0.36, size: distance * 0.036, phase: 1 } : null,
      aurora: o.aurora,
      towards,
      distance,
    });
  plan.surfaces.push(...pl.surfaces);
  plan.pieces.push(...pl.pieces);
  plan.palette.cloud = cloudColor(o.light);
  const side = o.side ?? (hasStars(o.light) ? 180 - (towards * 180) / Math.PI + 40 : 58);
  plan.world = placeLight(o.light, {
    side,
    ...(o.elevation === null ? {} : { elevation: o.elevation }),
    mist: o.mist,
  });
  plan.world.clouds = cloudsIn(o.light, o.clouds, plan.seed, o.cloud_kind);
  plan.world.sun_pattern = null;
  const dark = isDark(o.light);
  const used = new Set(plan.surfaces.flatMap((s) => s.slots));
  for (const t of ['snow', 'foam', 'white'] as const)
    if (dark && used.has(t)) plan.palette[t] = mixHex(plan.palette[t], '#31465f', 0.25);
  // lamps that wait for the night
  plan.lamps = plan.lamps.map((l) =>
    l.night && l.key !== 'tower_light' && l.key !== 'great_light'
      ? { ...l, energy: dark ? l.energy || 80 : 0 }
      : l,
  );
}
