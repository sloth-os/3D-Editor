import type { Vec2, Vec3 } from '../../math/types';
import type { WorldSettings } from '../../doc/types';
import { clampNum } from '../../generate/builder';
import type { Rng } from '../../generate/random';
import { choice, count, flag, metres, share } from '../props/define';
import { makePalette, type Palette } from '../palette';
import { Planner, daylight } from '../planner';
import type { SetPlan, SetSurface } from '../types';
import { finish, r2, seasonColors, setKind, type SetBasics } from './define';
import { lampRoom } from './lamp_room';
import { clouds } from './land';
import { isDark, lightChoice, placeLight, type SetLight } from './light';
import { FLOOR_LOOKS, Room, WALL_LOOKS, type FloorLook, type Placed, type WallLook } from './room';

/*
 * INTERIOR: a room seen from its front side. The walls are seen from inside only, so cameras may stand
 * outside; the sun comes through the windows of one side wall and of the back wall. Furniture follows
 * rules: large pieces with their backs to the walls, a group in the middle, small things on tables and
 * shelves; what finds no room stays away.
 */

const VARIANTS = ['LIVING_ROOM', 'KITCHEN', 'BEDROOM', 'CLASSROOM', 'SHOP', 'ATTIC', 'WORKSHOP'] as const;
type Variant = (typeof VARIANTS)[number];

const params = {
  depth: metres(2.5, 16, 5, 'Depth of the room'),
  height: metres(2.2, 6, 2.8, 'Height of the room (to the ridge in an attic)'),
  walls: choice(
    WALL_LOOKS,
    'WAINSCOT',
    'Walls: painted, with a panelled lower part, papered in stripes, of brick, of boards',
  ),
  floor: choice(FLOOR_LOOKS, 'BOARDS', 'Floor'),
  ceiling: choice(
    ['FLAT', 'BEAMS', 'NONE'] as const,
    'FLAT',
    'Ceiling; NONE leaves the room open from above',
  ),
  front_wall: flag(
    true,
    'The wall towards the audience: seen from inside only, so cameras may stand behind it',
  ),
  back_windows: count(0, 4, 2, 'Windows in the back wall'),
  side_windows: count(0, 5, 2, 'Windows in the side wall the sun comes through'),
  curtains: choice(['NONE', 'OPEN', 'HALF'] as const, 'OPEN', 'Curtains'),
  fireplace: flag(false, 'A fireplace'),
  plants: share(0.5, 'How many plants in pots'),
  lamps: flag(true, 'Lamps in the room; they burn in the evening'),
  evening: flag(false, 'Dusk outside, lamplight inside'),
  light: lightChoice(),
  great_lamp: flag(false, 'The great lamp of a lamp room burns'),
};

export const INTERIOR = setKind({
  id: 'INTERIOR',
  name: 'Interior',
  description:
    'A furnished room with real windows, seen from its open side: living room, kitchen, bedroom, classroom, ' +
    'shop, attic, workshop or the lamp room of a lighthouse; small things on tables and shelves, daylight or lamplight',
  variants: {
    LIVING_ROOM: {
      note: 'sofa and armchair at the fireplace, bookshelves, a rug, pictures',
      params: { fireplace: true },
    },
    KITCHEN: {
      note: 'cupboards with sink and cooker along the back wall, a laid table in the middle',
      basics: { size: 5.6 },
      params: { depth: 4.6, walls: 'PLAIN', floor: 'TILES', back_windows: 1, side_windows: 1, plants: 0.7 },
    },
    BEDROOM: {
      note: 'a bed under the window, wardrobe, night lamps, toys',
      basics: { size: 5.2 },
      params: { depth: 4.4, walls: 'WALLPAPER', back_windows: 1, side_windows: 1 },
    },
    CLASSROOM: {
      note: 'rows of desks before the blackboard, tall windows, maps, a globe',
      basics: { size: 8.8 },
      params: { depth: 8, height: 3.5, back_windows: 0, side_windows: 3, curtains: 'NONE', plants: 0.4 },
    },
    SHOP: {
      note: 'an old general store: counter with a till, tall shelves of goods, barrels and sacks',
      basics: { size: 7 },
      params: {
        depth: 5.4,
        height: 3.1,
        walls: 'PLANKS',
        ceiling: 'BEAMS',
        back_windows: 0,
        side_windows: 2,
        curtains: 'NONE',
        plants: 0.3,
      },
    },
    ATTIC: {
      note: 'under a gable roof: trunks, boxes, a rocking horse, a round window and one in the slope',
      basics: { size: 6.4, age: 0.8 },
      params: {
        depth: 7,
        height: 3.3,
        walls: 'PLANKS',
        back_windows: 1,
        side_windows: 1,
        curtains: 'NONE',
        plants: 0,
      },
    },
    LAMP_ROOM: {
      note: 'the round room at the top of a lighthouse: glass on all sides, the great lens in the middle, a lever, a hand lamp on a shelf, a hatch, the sea below',
      basics: { size: 5.6 },
      params: { depth: 5.6, height: 2.75, side_windows: 0, back_windows: 0, curtains: 'NONE', plants: 0 },
    },
    WORKSHOP: {
      note: 'brick walls, a workbench under the tools, shelves, a bicycle in repair',
      basics: { size: 7, age: 0.7 },
      params: {
        depth: 5.6,
        height: 3.1,
        walls: 'BRICK',
        floor: 'FLAGSTONES',
        ceiling: 'BEAMS',
        back_windows: 1,
        side_windows: 2,
        curtains: 'NONE',
        plants: 0.15,
      },
    },
  },
  basics: { size: 6.4, season: 'SUMMER', density: 1, age: 0.3, mist: 0 },
  size: [3, 18],
  params,
  plan: (b, p) => {
    if (b.variant !== 'LAMP_ROOM') return plan(b, { ...p, evening: p.evening || isDark(p.light) }, p);
    const light = p.evening && p.light === 'DAY' ? 'DUSK' : p.light;
    return lampRoom({ ...b, size: Math.max(b.size, 5) }, { ...p, light }, { ...p });
  },
});

interface Params {
  depth: number;
  height: number;
  walls: WallLook;
  floor: FloorLook;
  ceiling: 'FLAT' | 'BEAMS' | 'NONE';
  front_wall: boolean;
  back_windows: number;
  side_windows: number;
  curtains: 'NONE' | 'OPEN' | 'HALF';
  fireplace: boolean;
  plants: number;
  lamps: boolean;
  evening: boolean;
  light: SetLight;
  great_lamp: boolean;
}

const COLORS: Record<Variant, Palette> = {
  LIVING_ROOM: {
    wall: '#dcc391',
    wall_b: '#f1ead8',
    fabric: '#2f7f86',
    fabric_b: '#e0a23a',
    fabric_c: '#b84c38',
    curtain: '#d98d4a',
    floor: '#b27a48',
    wood: '#a8733f',
    wood_b: '#6f4529',
  },
  KITCHEN: {
    wall: '#f0dca6',
    wall_b: '#6fa7a0',
    white: '#a9cdb9',
    tile: '#f2f1e8',
    floor: '#c65f42',
    floor_b: '#efe3c8',
    fabric: '#d8573f',
    curtain: '#f4efe2',
    paint: '#e8604a',
    wood: '#c08a50',
  },
  BEDROOM: {
    wall: '#9dc0cf',
    wall_b: '#f0eadc',
    fabric: '#d9604f',
    fabric_b: '#f2d9a6',
    fabric_c: '#4b7f9b',
    curtain: '#f1c56b',
    floor: '#c08a56',
    wood: '#c4935a',
    wood_c: '#efe6d2',
  },
  CLASSROOM: {
    wall: '#f0e2b8',
    wall_b: '#7fa58c',
    floor: '#a9713f',
    wood: '#c08646',
    trim: '#efe8d6',
    board: '#2f5548',
  },
  SHOP: {
    wall: '#e4c88e',
    plank: '#6f9384',
    trim: '#f0e6cc',
    wood: '#a66a38',
    wood_c: '#d9a865',
    timber: '#6a4329',
    floor: '#a87848',
    sign: '#d99a2e',
  },
  ATTIC: {
    plank: '#b88a5c',
    timber: '#8a5e3c',
    floor: '#a47a50',
    trim: '#d8c8a4',
    fabric_c: '#a9493a',
    cork: '#cfa56c',
    paint: '#4f93a0',
    wood: '#a8713f',
  },
  WORKSHOP: {
    brick: '#c98a68',
    mortar: '#cbb9a0',
    wall: '#d8c4a4',
    timber: '#7a5236',
    stone: '#b4a896',
    wood: '#c08c54',
    trim: '#e6ddc6',
    paint: '#d2563c',
    ceiling: '#e8dcc2',
  },
};

/** The furnishing of one kind of room: places things, marks and gives back what cameras look at. */
interface Dressed {
  /** Middle of the main group: x, y, height. */
  focus: Vec3;
  /** A small group on a table for a detail shot. */
  detail: Vec3 | null;
  /** What the low camera looks up to. */
  low?: Vec3;
  tiles?: readonly [number, number, number, number];
}

interface Ctx {
  room: Room;
  pl: Planner;
  rng: Rng;
  b: SetBasics;
  p: Params;
  seed: (n: number) => number;
  /** Lets fall a coin that is weighted by the density. */
  some: (chance: number) => boolean;
  light: (place: Placed | null, z: number, energy: number) => void;
}

function plan(b: SetBasics, p: Params, own: Params): SetPlan {
  const variant = (VARIANTS as readonly string[]).includes(b.variant)
    ? (b.variant as Variant)
    : 'LIVING_ROOM';
  const palette = makePalette({ ...seasonColors(b.season), ...COLORS[variant] }, b.palette);
  const pl = new Planner(b.seed, null);
  const rng = pl.rng(0x696e);
  const mirror: 1 | -1 = rng.chance(0.5) ? 1 : -1;
  const [w, d, h] = [b.size / 2, p.depth / 2, p.height];
  const attic = variant === 'ATTIC';
  const knee = attic ? Math.min(h - 1, Math.max(0.9, h * 0.34)) : null;
  const room = new Room(pl, w, d, h, mirror, knee);
  const ctx: Ctx = {
    room,
    pl,
    rng,
    b,
    p,
    seed: (n) => (b.seed * 31 + n * 7) % 9973,
    some: (c) => rng.chance(clampNum(c * b.density, 0, 1)),
    light: (place, z, energy) => {
      if (place && p.evening)
        pl.lamp({
          key: 'lamp_light',
          label: 'Lamp Light',
          at: [place.piece.at[0], place.piece.at[1], z],
          energy: energy * 1.4,
          color: '#ffb163',
          size: 0.12,
          on: place.piece.key,
        });
    },
  };

  openings(ctx, variant);
  const made = DRESS[variant](ctx);
  if (variant !== 'ATTIC' && variant !== 'SHOP') {
    // who comes in stands here first: on the place the door keeps free
    const [x, y] = room.spotAt('shade', doorAt(variant, d), 0.6);
    pl.mark('door', x * mirror, y, { yaw: (mirror * Math.PI) / 2, radius: 0.35, note: 'inside the door' });
  }
  // two people can stand in the smallest room
  if (pl.spots.length < 2) mark(ctx, 'middle', 0, -d * 0.35, 0.35, 0, 'in the middle of the room');
  room.shell({
    walls: p.walls,
    floor: p.floor,
    ceiling: p.ceiling,
    front: p.front_wall,
    dado: Math.min(0.92, h * 0.33),
    tiles: made.tiles,
    age: b.age,
    hangings: attic
      ? []
      : [
          {
            model: 'picture',
            params: { width: 0.9, height: 0.65, motif: 'SEA', seed: 3 },
            pos: -w * 0.35,
            z: 1.6,
          },
          {
            model: 'picture',
            params: { width: 0.45, height: 0.6, motif: 'FLOWER', seed: 4 },
            pos: -w * 0.35 + 0.95,
            z: 1.62,
          },
          {
            model: 'picture',
            params: { width: 0.5, height: 0.42, motif: 'LANDSCAPE', seed: 2 },
            pos: w * 0.24,
            z: 1.66,
          },
        ].filter((g, i, all) => {
          const prev = all[i - 1];
          return (
            Math.abs(g.pos) + 0.5 < w &&
            // in a narrow room the next one would hang over its neighbour
            (!prev || g.pos - prev.pos > (g.params.width + prev.params.width) / 2 + 0.12)
          );
        }),
  });
  if (!p.evening)
    // what the sunlit floor throws back into the room
    pl.lamp({
      key: 'bounce_light',
      label: 'Bounce Light',
      at: [mirror * w * 0.3, -d * 0.1, 0.7],
      energy:
        (attic ? 2.5 : 5) * Math.sqrt(b.size * p.depth) * (p.side_windows + p.back_windows > 0 ? 1 : 0.3),
      color: '#ffd3a0',
      size: 1,
      fill: true,
    });
  cameras(ctx, made);
  outside(ctx, variant);

  clouds(pl, { amount: 0.4, light: p.evening && p.light === 'DAY' ? 'DUSK' : p.light });
  const world = lightOf(b, p, mirror);
  return finish(pl, b, { ...own }, palette, [b.size, p.depth], world);
}

/** Dusk or a clear day; the sky's light is weak, since a room does not stand under the open sky. */
function lightOf(b: SetBasics, p: Params, mirror: 1 | -1): Partial<WorldSettings> {
  const winter = b.season === 'WINTER';
  if (p.light !== 'DAY')
    return placeLight(p.light, {
      side: mirror * 122,
      mist: 0,
      change: { ambient: isDark(p.light) ? 0.75 : 0.8 },
    });
  if (p.evening)
    return daylight({
      azimuth: mirror * 118,
      elevation: 4,
      sun: '#ff8a5a',
      zenith: '#22489a',
      horizon: '#c98a9c',
      ground: '#2c3346',
      intensity: 0.5,
      ambient: 0.85,
      mist: 0,
    });
  return daylight({
    azimuth: mirror * 122,
    elevation: winter ? 24 : 34,
    sun: winter ? '#ffdcae' : '#ffdca0',
    zenith: '#4f97e0',
    horizon: '#c9e4f5',
    ground: '#dcc6a6',
    intensity: 9,
    ambient: 0.8,
    mist: 0,
  });
}

/** Where along the inner wall a room's door is. */
const doorAt = (variant: Variant, d: number): number =>
  variant === 'SHOP' ? -d + 0.95 : -d + Math.min(1.1, d * 0.45);

function openings(c: Ctx, variant: Variant): void {
  const { room, p } = c;
  const { w, d, h } = room;
  const day = p.evening ? null : { energy: 14, color: '#dfeeff' };
  const base = { curtains: p.curtains, light: day };
  const low = Math.min(h - 0.35, 2.05);
  if (variant === 'ATTIC') {
    if (p.back_windows > 0)
      room.window('back', 0, {
        ...base,
        width: Math.min(1, w * 0.4),
        height: 1,
        sill: Math.min(h * 0.4, 1.25),
        round: true,
        curtains: 'NONE',
        seed: 1,
      });
    if (p.side_windows > 0) room.skylight = { y0: -0.1 * d - 0.45, y1: -0.1 * d + 0.45, t0: 0.32, t1: 0.68 };
    return;
  }
  const sill = {
    LIVING_ROOM: 0.98,
    KITCHEN: 1.25,
    BEDROOM: 1.02,
    CLASSROOM: 1.0,
    SHOP: 0.95,
    WORKSHOP: 1.15,
  }[variant];
  const tall = Math.min(
    h - sill - (p.curtains === 'NONE' ? 0.2 : 0.32),
    variant === 'CLASSROOM' ? 2.1 : 1.45,
  );
  // the door: near the front of the inner wall
  room.door('shade', doorAt(variant, d), {
    width: 0.92,
    height: Math.min(low, 2.05),
    style: variant === 'WORKSHOP' || variant === 'SHOP' ? 'PLANK' : 'PANEL',
  });
  // side windows share the wall evenly
  const n = Math.min(p.side_windows, Math.floor((2 * d) / 1.35));
  const pitch = (2 * d - 0.5) / Math.max(1, n);
  const sw = Math.min(variant === 'CLASSROOM' ? 1.7 : 1.3, pitch - (p.curtains === 'NONE' ? 0.35 : 0.78));
  for (let i = 0; i < n; i++)
    if (sw > 0.35)
      room.window('sun', -d + 0.25 + pitch * (i + 0.5), {
        ...base,
        width: r2(sw),
        height: r2(tall),
        sill,
        seed: i + 1,
      });
  const m = Math.min(p.back_windows, Math.floor((2 * w) / 1.4));
  for (let i = 0; i < m; i++) {
    let x = m === 1 ? 0 : -w + (2 * w * (i + 0.5)) / m;
    // beside the chimney breast, never behind it
    if (p.fireplace && variant === 'LIVING_ROOM')
      x =
        m === 1
          ? w * 0.6
          : m % 2 && i === (m - 1) / 2
            ? NaN
            : Math.sign(x) * Math.max(Math.abs(x), Math.min(2.1, w - 0.62));
    if (variant === 'WORKSHOP' && m === 1) x = w * 0.42;
    if (!Number.isFinite(x)) continue;
    const width = Math.min(1.25, (2 * w) / m - 0.8, (w - Math.abs(x)) * 2 - 0.75);
    if (width > 0.4)
      room.window('back', x, {
        ...base,
        curtains: variant === 'KITCHEN' && p.curtains !== 'NONE' ? 'NONE' : p.curtains,
        width: r2(width),
        height: r2(variant === 'KITCHEN' ? Math.min(tall, 1.05) : tall),
        sill,
        seed: i + 5,
      });
  }
}

// ---------------------------------------------------------------- rooms

type Motif = 'LANDSCAPE' | 'SEA' | 'FLOWER' | 'PORTRAIT';

function picture(
  c: Ctx,
  wall: 'back' | 'sun' | 'shade',
  pos: number,
  z: number,
  width: number,
  height: number,
  motif: Motif,
  slide = 0,
): void {
  c.room.hang(wall, pos, z, 'picture', 'picture', { width, height, motif, seed: c.rng.int(1, 6) }, { slide });
}

/** A plant in a corner or on a sill; `chance` weighs the parameter. */
function plant(
  c: Ctx,
  x: number,
  y: number,
  height: number,
  form: 'BUSHY' | 'LONG' | 'SMALL',
  chance: number,
  z = 0,
): void {
  if (!c.rng.chance(clampNum(c.p.plants * chance * 1.6, 0, 1))) return;
  c.room.place(
    'plant',
    'potted_plant',
    { height, form, seed: c.rng.int(1, 4) },
    x,
    y,
    c.rng.range(0, 6),
    z > 0 ? { z, sill: true } : { near: 0.7 },
  );
}

const livingRoom = (c: Ctx): Dressed => {
  const { room, p, pl } = c;
  const { w, d } = room;
  const gx = -0.1 * w;
  const hearth = p.fireplace
    ? room.against(
        'back',
        0,
        'fireplace',
        'fireplace',
        { width: r2(Math.min(1.6, w * 0.6)), fire: true, seed: c.seed(1) % 5 },
        { layer: 'structures', gap: 0.004, slide: 0 },
      )
    : null;
  const gy = d * 0.05;
  mark(c, 'centre', gx + 0.35, gy - 1.35, 0.42, 0, 'in front of the table, room to all sides');
  mark(c, 'hearth', gx + 0.95, d - 1.25, 0.34, 0, p.fireplace ? 'beside the fire' : 'at the back wall');
  pl.put(
    'rug',
    'rug',
    { width: r2(Math.min(3, w)), depth: r2(Math.min(2.1, d * 0.85)), seed: 2 },
    gx * room.mirror,
    gy,
    { layer: 'dressing', yaw: 0, z: 0.001 },
  );
  const table = room.place(
    'low_table',
    'table',
    { width: 1.05, depth: 0.6, height: 0.42, seed: 3 },
    gx + 0.1,
    gy,
    0.04,
  );
  const sofa =
    room.place(
      'sofa',
      'sofa',
      { seats: w > 2.7 ? 3 : 2, seed: 1 },
      gx - Math.min(1.45, w * 0.46),
      gy + 0.1,
      Math.PI / 2 + 0.1,
      { near: 0.45 },
    ) ?? room.against('shade', 0.3, 'sofa', 'sofa', { seats: 2, seed: 1 });
  const chair = room.place(
    'armchair',
    'sofa',
    { seats: 1, seed: 2 },
    gx + Math.min(1.75, w * 0.56),
    gy + 0.25,
    -Math.PI / 2 - 0.42,
    { near: 0.4, tokens: { fabric: 'fabric_c', fabric_b: 'linen' } },
  );
  if (sofa) seat(c, 'sofa', sofa, 0.5, 'on the sofa');
  if (chair) seat(c, 'armchair', chair, 0.5, 'in the armchair');
  // the mantel
  if (hearth) {
    const z = 1.215;
    room.on(hearth, 0, 0, z, 'clock', 'thing', { item: 'ALARM_CLOCK' });
    room.on(hearth, -0.55, 0, z, 'vase', 'tableware', { item: 'VASE', seed: 2 });
    for (const x of [0.42, 0.58]) room.on(hearth, x, 0.02, z, 'candle', 'tableware', { item: 'CANDLE' });
    picture(c, 'back', 0, Math.min(room.h - 0.5, 2.02), 1, 0.68, 'LANDSCAPE');
    // by day it would not show beside the windows
    if (p.evening)
      pl.lamp({
        key: 'fire_light',
        label: 'Fire Light',
        at: [hearth.piece.at[0], d - 0.8, 0.36],
        energy: 36,
        color: '#ff8a3c',
        size: 0.2,
      });
    room.place('basket', 'thing', { item: 'BASKET' }, hearth.half[0] + 0.42, d - 0.4, 0.3);
  }
  room.on(table, -0.3, 0.02, 0.42, 'teapot', 'tableware', { item: 'TEAPOT' }, 0.5);
  room.on(table, 0.02, -0.12, 0.42, 'cup', 'tableware', { item: 'CUP' }, 1);
  room.on(table, -0.05, 0.16, 0.42, 'cup', 'tableware', { item: 'CUP' }, 2.6);
  room.on(table, 0.32, 0.02, 0.42, 'open_book', 'thing', { item: 'OPEN_BOOK', seed: 1 }, -0.3);
  // along the walls
  const shelfH = Math.min(2.15, room.h - 0.3);
  room.against(
    'shade',
    d * 0.62,
    'bookshelf',
    'bookshelf',
    { width: 1.1, height: r2(shelfH), shelves: 5, seed: 2 },
    { slide: 1 },
  );
  const board = room.against(
    'sun',
    0.1 * d,
    'sideboard',
    'cabinet',
    { width: 1.3, height: 0.56, depth: 0.42, front: 'BOTH', columns: 3, legs: 0.12 },
    { slide: 1.4 },
  );
  if (board) {
    room.on(board, -0.38, 0, 0.56, 'radio', 'thing', { item: 'RADIO' });
    room.on(board, 0.12, 0, 0.56, 'books', 'thing', { item: 'BOOKS', seed: 3 });
  }
  if (p.lamps) {
    const lamp =
      room.place(
        'floor_lamp',
        'lamp',
        { form: 'FLOOR', height: 1.6, lit: p.evening },
        -w + 0.45,
        gy + Math.min(1.45, d * 0.62),
        0,
        { near: 0.5 },
      ) ??
      room.place('floor_lamp', 'lamp', { form: 'FLOOR', height: 1.6, lit: p.evening }, -w + 0.4, -0.4 * d, 0);
    c.light(lamp, 1.4, 34);
    const side = room.place(
      'side_table',
      'table',
      { width: 0.5, height: 0.52, round: true },
      gx + Math.min(1.95, w * 0.62),
      gy - 0.72,
      0,
    );
    c.light(
      room.on(side, 0, 0, 0.52, 'table_lamp', 'lamp', { form: 'TABLE', height: 0.46, lit: p.evening }),
      0.92,
      20,
    );
  }
  plant(c, w - 0.42, d - 0.42, 1.5, 'BUSHY', 1.3);
  plant(c, -w + 0.42, -d + 2.15, 0.95, 'LONG', 1);
  picture(c, 'shade', -0.1 * d, 1.72, 0.7, 0.55, 'SEA', 0.6);
  picture(c, 'shade', 0.18 * d, 1.75, 0.45, 0.6, 'PORTRAIT', 0.6);
  if (c.some(0.7)) room.place('trunk', 'trunk', { width: 0.85 }, w - 0.7, -d + 0.55, -Math.PI / 2 + 0.2);
  if (c.some(0.5)) room.place('books', 'thing', { item: 'BOOKS', seed: 4 }, gx - 0.45, gy - 0.72, 0.7);
  return { focus: [gx, gy + 0.4, 0.75], detail: table ? [gx + 0.1, gy, 0.5] : null };
};

const kitchen = (c: Ctx): Dressed => {
  const { room, p } = c;
  const { w, d } = room;
  const ty = -0.16 * d;
  mark(c, 'cook', 0.35, d - 1.12, 0.36, Math.PI, 'at the worktop, back to the audience');
  mark(c, 'front', -0.55, -d + 0.62, 0.4, 0, 'before the table');
  // the row along the back wall: refrigerator, cupboards, cooker, cupboards
  let x = -w + 0.05;
  const row: Placed[] = [];
  const next = (
    key: string,
    model: string,
    params: Record<string, unknown>,
    width: number,
    layer: 'dressing' | 'structures' = 'dressing',
  ): Placed | null => {
    if (x + width > w - 0.02) return null;
    const q = room.against('back', x + width / 2, key, model, params, {
      slide: 0,
      gap: 0.012,
      layer,
      with: ['window', 'window_2', 'window_3', 'window_4', 'window_5', 'window_6'],
    });
    if (q) {
      row.push(q);
      x += width;
    }
    return q;
  };
  next('refrigerator', 'fridge', { height: 1.65 }, 0.68);
  const sink = 1.8;
  const left = -sink / 2 - x;
  if (left > 0.45) next('cupboards', 'kitchen_unit', { width: r2(left - 0.02), upper: true, seed: 1 }, left);
  x = Math.max(x, -sink / 2);
  next('sink', 'kitchen_unit', { width: sink - 0.02, sink: true, seed: 2 }, sink);
  const stove = next('cooker', 'stove', { lit: false }, 0.64);
  const rest = w - 0.03 - x;
  const end =
    rest > 0.45
      ? next(
          'cupboards_right',
          'kitchen_unit',
          { width: r2(Math.min(2.4, rest) - 0.02), seed: 3 },
          Math.min(2.4, rest),
        )
      : null;
  room.on(stove, -0.15, 0.13, 0.914, 'pot', 'tableware', { item: 'POT' });
  room.on(stove, 0.15, -0.12, 0.914, 'pan', 'tableware', { item: 'PAN' }, -1.1, { with: ['pot'] });
  const units = row.filter((q) => q.piece.model === 'kitchen_unit');
  if (units[0] && units.length > 1) {
    room.on(units[0], 0.05, 0.05, 0.9, 'bread_board', 'tableware', { item: 'BREAD_BOARD', seed: 1 }, 0.2);
    room.on(units[0], -0.38, 0.1, 0.9, 'jar', 'tableware', { item: 'JAR', seed: 1 });
  }
  const main = units.length > 1 ? units[1] : units[0];
  room.on(main ?? null, 0.62, 0.05, 0.9, 'bottle', 'tableware', { item: 'BOTTLE' });
  room.on(main ?? null, 0.74, 0.12, 0.9, 'jar', 'tableware', { item: 'JAR', seed: 2 });
  room.on(main ?? null, -0.62, 0.02, 0.9, 'fruit_bowl', 'tableware', { item: 'FRUIT_BOWL', seed: 2 });
  if (end) {
    room.on(end, -end.half[0] + 0.25, 0.08, 0.9, 'jar', 'tableware', { item: 'JAR', seed: 3 });
    room.on(end, -end.half[0] + 0.4, 0.1, 0.9, 'jar', 'tableware', { item: 'JAR', seed: 1 });
    room.on(end, end.half[0] - 0.3, 0.02, 0.9, 'radio', 'thing', { item: 'RADIO' }, -0.25);
  }
  const wallX = stove ? stove.x + 0.55 : w * 0.6;
  if (w - wallX > 0.55) {
    room.hang(
      'back',
      Math.min(w - 0.68, wallX + 0.1),
      1.55,
      'shelf',
      'wall_shelf',
      { width: 1.15, items: 'CROCKERY', seed: 1 },
      { slide: 0.5 },
    );
    room.hang(
      'back',
      Math.min(w - 0.68, wallX + 0.1),
      1.98,
      'shelf',
      'wall_shelf',
      { width: 1.15, items: 'CROCKERY', seed: 2 },
      { slide: 0.5 },
    );
  }
  // the table and who sits at it
  const tw = r2(clampNum(w * 0.56, 1.1, 1.8));
  const table = room.place(
    'table',
    'table',
    { width: tw, depth: 0.88, cloth: true, seed: 1 },
    -0.12 * w,
    ty,
    0.03,
  );
  if (table) {
    const chairs: [number, number, number][] = [
      [-tw * 0.25, -0.66, Math.PI],
      [tw * 0.24, -0.72, Math.PI + 0.18],
      [-tw * 0.25, 0.68, 0],
      [tw * 0.24, 0.68, -0.1],
      [-tw / 2 - 0.36, 0.02, Math.PI / 2 + 0.1],
      [tw / 2 + 0.4, 0.04, -Math.PI / 2 - 0.3],
    ];
    for (const [cx, cy, a] of chairs) {
      const ch = room.place('chair', 'chair', { style: 'WOOD' }, table.x + cx, table.y + cy, a, {
        with: [table.key],
      });
      if (ch && cy > 0.5) seat(c, 'chair', ch, 0.46, 'at the table');
    }
    for (const [sx, sy, a] of [
      [-tw * 0.25, -0.24, 0],
      [tw * 0.25, -0.24, 0],
      [-tw * 0.25, 0.24, Math.PI],
      [tw * 0.25, 0.24, Math.PI],
    ])
      room.on(table, sx, sy, 0.757, 'plate', 'tableware', { item: 'PLACE_SETTING' }, a);
    room.on(table, 0, 0.03, 0.757, 'flowers', 'tableware', { item: 'VASE', seed: 1 });
    if (p.lamps) {
      const [lx, ly, z] = room.hook(table.x, table.y);
      const drop = r2(Math.max(0.4, z - 1.72));
      const lamp = room.place(
        'hanging_lamp',
        'lamp',
        { form: 'PENDANT', height: drop, lit: p.evening },
        lx,
        ly,
        0,
        { z },
      );
      c.light(lamp, 1.66, 46);
    }
  }
  const dresser = room.against(
    'shade',
    d * 0.35,
    'dresser',
    'cabinet',
    { width: 1.05, height: 0.9, front: 'BOTH', columns: 2, legs: 0.1 },
    { slide: 0.6 },
  );
  if (dresser) {
    room.on(dresser, -0.25, 0.02, 0.9, 'plate', 'tableware', { item: 'TEAPOT' }, 0.4);
    room.on(dresser, 0.22, 0.02, 0.9, 'bowl', 'tableware', { item: 'FRUIT_BOWL', seed: 1 });
    room.hang(
      'shade',
      dresser.y,
      1.5,
      'shelf',
      'wall_shelf',
      { width: 1, items: 'MIXED', seed: 3 },
      { slide: 0.4 },
    );
  }
  plant(c, w - 0.4, -d + 0.5, 1.2, 'BUSHY', 1);
  // herbs on the sill
  for (const [i, sx] of [-0.36, 0, 0.36].entries())
    plant(c, sx, d - 0.02, r2(0.26 + 0.04 * i), 'SMALL', 1.5, 1.251);
  if (c.some(0.8))
    room.place('sacks', 'sacks', { count: 2, seed: 2 }, w - 0.45, -0.1 * d, -Math.PI / 2, {
      scale: 0.75,
      tokens: { linen: 'cork' },
    });
  if (c.some(0.8)) room.place('basket', 'thing', { item: 'BASKET' }, -w + 0.45, d * 0.35 - 0.85, 0.4);
  room.hang('shade', -d * 0.02, 1.95, 'clock', 'wall_clock', { radius: 0.17 }, { slide: 1 });
  return {
    focus: [-0.05 * w, 0.1 * d, 0.95],
    detail: table ? [table.x, table.y, 0.82] : null,
    low: [0.35, d - 1.12, 1.35],
    tiles: [-w + 0.72, w - 0.03, 0.9, 1.38],
  };
};

const bedroom = (c: Ctx): Dressed => {
  const { room, p, pl } = c;
  const { w, d } = room;
  const bx = 0;
  const wide = r2(clampNum(w * 0.6, 0.9, 1.6));
  mark(c, 'bedside', bx + wide / 2 + 0.75, d - 1.75, 0.36, -Math.PI / 2, 'beside the bed');
  mark(c, 'centre', -0.35 * w, -d + 0.85, 0.42, 0, 'free floor in front of the bed');
  const bed = room.against(
    'back',
    bx,
    'bed',
    'bed',
    { width: wide, made: c.b.age < 0.6, seed: c.seed(2) % 7 },
    { slide: 0.4, gap: 0.15 },
  );
  if (bed)
    pl.spots.push({
      name: 'bed',
      kind: 'mark',
      at: [bed.x * room.mirror, bed.y, 0.58],
      yaw: 0,
      radius: 0,
      note: 'lying or sitting on the bed, 0.58 m high',
    });
  pl.put(
    'rug',
    'rug',
    { width: r2(Math.min(2.6, w)), depth: 1.5, seed: 4 },
    (bx + 0.2) * room.mirror,
    d - 2.35,
    { layer: 'dressing', z: 0.001 },
  );
  if (bed)
    for (const s of [-1, 1]) {
      const night = room.against(
        'back',
        bed.x + s * (wide / 2 + 0.38),
        'night_table',
        'cabinet',
        { width: 0.44, depth: 0.38, height: 0.56, front: 'BOTH', legs: 0.14 },
        { slide: 0.15 },
      );
      if (p.lamps)
        c.light(
          room.on(night, s * 0.06, 0.05, 0.56, 'table_lamp', 'lamp', {
            form: 'TABLE',
            height: 0.42,
            lit: p.evening,
          }),
          0.92,
          18,
        );
      room.on(
        night,
        -s * 0.13,
        -0.1,
        0.56,
        s < 0 ? 'alarm_clock' : 'mug',
        s < 0 ? 'thing' : 'tableware',
        s < 0 ? { item: 'ALARM_CLOCK' } : { item: 'MUG' },
      );
    }
  room.against(
    'shade',
    d * 0.45,
    'wardrobe',
    'cabinet',
    {
      width: 1.25,
      depth: 0.56,
      height: r2(Math.min(2.05, room.h - 0.35)),
      front: 'BOTH',
      columns: 2,
      legs: 0.05,
    },
    { slide: 0.7 },
  );
  const chest = room.against(
    'sun',
    d * 0.3,
    'chest_of_drawers',
    'cabinet',
    { width: 1, height: 0.62, rows: 3, columns: 2, legs: 0.08 },
    { slide: 1.2 },
  );
  if (chest) {
    room.on(chest, -0.28, 0.02, 0.62, 'teddy', 'thing', { item: 'TEDDY' }, 0.25);
    room.on(chest, 0.12, 0, 0.62, 'books', 'thing', { item: 'BOOKS', seed: 2 });
  }
  const desk = room.against(
    'sun',
    -d + 0.85,
    'desk',
    'table',
    { width: 1, depth: 0.55, height: 0.74, seed: 2 },
    { slide: 0.5 },
  );
  if (desk) {
    room.on(desk, 0.02, -0.05, 0.74, 'open_book', 'thing', { item: 'OPEN_BOOK', seed: 2 });
    room.on(desk, 0.36, 0.1, 0.74, 'pencils', 'thing', { item: 'PENCILS' });
    room.on(desk, -0.34, 0.08, 0.74, 'globe', 'thing', { item: 'GLOBE' });
    const ch = room.place(
      'chair',
      'chair',
      { style: 'PADDED' },
      desk.x - 0.52,
      desk.y + 0.02,
      Math.PI / 2 + 0.12,
      { with: [desk.key] },
    );
    if (ch) seat(c, 'desk', ch, 0.5, 'at the desk');
  }
  if (c.some(0.9)) room.place('blocks', 'thing', { item: 'BLOCKS' }, 0.42 * w, -0.32 * d, 0.5);
  if (c.some(0.7)) room.place('trunk', 'trunk', { width: 0.85 }, -0.55 * w, -0.45 * d, 0.5, { near: 0.5 });
  if (c.some(0.6)) room.place('rocking_horse', 'rocking_horse', {}, 0.3 * w, -0.55 * d, 0.7, { near: 0.6 });
  picture(c, 'back', -w + 0.62, 1.7, 0.6, 0.45, 'LANDSCAPE', 0.5);
  picture(c, 'back', w - 0.62, 1.7, 0.45, 0.58, 'FLOWER', 0.5);
  room.hang(
    'shade',
    -0.28 * d,
    1.5,
    'shelf',
    'wall_shelf',
    { width: 0.9, items: 'BOOKS', seed: 2 },
    { slide: 0.4 },
  );
  plant(c, w - 0.36, d - 0.36, 1.1, 'BUSHY', 1.2);
  if (p.lamps && p.evening) {
    const [lx, ly, z] = room.hook(0, -0.1 * d);
    const lamp = room.place('hanging_lamp', 'lamp', { form: 'PENDANT', height: 0.6, lit: true }, lx, ly, 0, {
      z,
    });
    c.light(lamp, room.h - 0.75, 30);
  }
  return { focus: [bx, d - 1.4, 0.75], detail: bed ? [bed.x + wide / 2 + 0.3, d - 0.35, 0.72] : null };
};

const classroom = (c: Ctx): Dressed => {
  const { room, p, rng } = c;
  const { w, d } = room;
  mark(c, 'board', 0.55, d - 0.85, 0.42, 0, 'at the blackboard, facing the class');
  mark(c, 'aisle', w - 0.75, -d + 1.1, 0.36, Math.PI, 'by the windows, looking to the board');
  const bw = r2(clampNum(w * 0.86, 1.6, 4.2));
  room.hang('back', 0, 0.92, 'blackboard', 'blackboard', { width: bw, height: 1.3, seed: c.seed(1) % 9 });
  const desk = room.place(
    'teachers_desk',
    'table',
    { width: 1.5, depth: 0.7, seed: 2 },
    -w * 0.47,
    d - 1.75,
    0.1,
  );
  if (desk) {
    room.on(desk, 0.5, 0.05, 0.75, 'globe', 'thing', { item: 'GLOBE' }, 0.4);
    room.on(desk, -0.45, 0.05, 0.75, 'books', 'thing', { item: 'BOOKS', seed: 1 });
    room.on(desk, 0, -0.08, 0.75, 'papers', 'thing', { item: 'PAPERS', seed: 2 });
    room.on(desk, -0.15, 0.22, 0.75, 'pencils', 'thing', { item: 'PENCILS' });
    const ch = room.place('teachers_chair', 'chair', { style: 'WOOD' }, desk.x - 0.03, desk.y + 0.62, 0.1, {
      with: [desk.key],
    });
    if (ch) seat(c, 'teacher', ch, 0.46, "behind the teacher's desk");
  }
  // rows of desks; an aisle in the middle, one by the windows
  const cols = Math.max(1, Math.floor((2 * w - 1.7) / 1.72));
  const rows = Math.max(1, Math.floor((2 * d - 3.1) / 1.28));
  const left = -w + 0.72;
  let first: Placed | null = null;
  for (let r = 0; r < rows; r++)
    for (let i = 0; i < cols; i++) {
      const x = left + 0.62 + i * ((2 * w - 1.9) / cols);
      const y = d - 2.85 - r * 1.28;
      if (!c.rng.chance(clampNum(0.55 + 0.45 * c.b.density, 0, 1))) continue;
      const q = room.place(
        'school_desk',
        'school_desk',
        { seats: 2 },
        x + rng.spread(0.03),
        y + rng.spread(0.03),
        rng.spread(0.035),
        { label: `School Desk ${r + 1}${'ABCDEF'[i] ?? i}` },
      );
      if (!q) continue;
      first ??= r === Math.min(1, rows - 1) ? q : null;
      if (r < 2 && i < 3)
        seat(
          c,
          `pupil_${r + 1}${'abc'[i]}`,
          { ...q, x: q.x - 0.28, y: q.y - 0.5, yaw: Math.PI },
          0.44,
          'at a desk, on the bench, looking to the board',
        );
      const g = rng.next();
      const z = 0.752;
      if (g < 0.4 * c.b.density)
        room.on(
          q,
          -0.25,
          0.02,
          z,
          'exercise_book',
          'thing',
          { item: 'OPEN_BOOK', seed: rng.int(1, 3) },
          rng.spread(0.2),
          { scale: 0.8, tilt: [-0.13, 0] },
        );
      else if (g < 0.7 * c.b.density)
        room.on(q, 0.28, 0.02, z, 'papers', 'thing', { item: 'PAPERS', seed: rng.int(1, 3) }, 0, {
          scale: 0.75,
          tilt: [-0.13, 0],
        });
    }
  const mx = bw / 2 + 0.75;
  if (w - mx > 0.62) {
    room.hang('back', mx + 0.15, 1.9, 'map', 'picture', {
      width: r2(Math.min(1.3, (w - mx) * 1.5)),
      height: 1,
      motif: 'MAP',
      seed: 2,
    });
    room.hang('back', -mx - 0.15, 1.9, 'alphabet', 'picture', {
      width: r2(Math.min(1.3, (w - mx) * 1.5)),
      height: 0.95,
      motif: 'ALPHABET',
      seed: 1,
    });
  }
  room.hang('back', 0, Math.min(room.h - 0.4, 2.62), 'clock', 'wall_clock', { radius: 0.2 });
  const shelf = room.against(
    'shade',
    d * 0.2,
    'bookshelf',
    'bookshelf',
    { width: 1.6, height: 1.05, shelves: 3, seed: 3 },
    { slide: 1.4 },
  );
  if (shelf) {
    room.on(shelf, -0.4, 0, 1.085, 'plant', 'potted_plant', { height: 0.42, form: 'BUSHY', seed: 2 });
    room.on(shelf, 0.35, 0, 1.085, 'blocks', 'thing', { item: 'BLOCKS' });
  }
  for (const [i, y] of [d * 0.62, d * 0.2, -d * 0.2].entries())
    picture(
      c,
      'shade',
      y,
      1.95,
      i === 1 ? 0.95 : 0.6,
      0.6,
      (['FLOWER', 'LANDSCAPE', 'SEA'] as const)[i],
      0.5,
    );
  plant(c, w - 0.45, d - 0.45, 1.25, 'BUSHY', 1.8);
  if (p.lamps)
    for (const y of [-d * 0.45, d * 0.3])
      for (const x of [-w * 0.42, w * 0.42]) {
        const [lx, ly, z] = room.hook(x, y);
        c.light(
          room.place(
            'hanging_lamp',
            'lamp',
            { form: 'PENDANT', height: r2(Math.max(0.4, room.h - 2.55)), lit: p.evening },
            lx,
            ly,
            0,
            { z },
          ),
          2.35,
          30,
        );
      }
  return {
    focus: [0, d * 0.35, 1.15],
    detail: desk ? [desk.x + 0.25, desk.y, 0.88] : first ? [first.x, first.y, 0.8] : null,
  };
};

const shop = (c: Ctx): Dressed => {
  const { room, p, rng } = c;
  const { w, d } = room;
  const cy = d - 1.62;
  mark(c, 'keeper', 0.1, d - 0.98, 0.3, 0, 'behind the counter');
  mark(c, 'customer', 0.1, cy - 0.92, 0.45, Math.PI, 'before the counter, back to the audience');
  mark(c, 'entrance', -0.45 * w, -d + 0.75, 0.42, 0, 'inside the door');
  const high = r2(Math.min(2.35, room.h - 0.55));
  const n = Math.max(1, Math.floor((2 * w - 0.2) / 1.9));
  for (let i = 0; i < n; i++)
    room.against(
      'back',
      -w + 0.1 + ((2 * w - 0.2) * (i + 0.5)) / n,
      'goods_shelf',
      'shop_shelf',
      {
        width: r2((2 * w - 0.2) / n - 0.08),
        height: high,
        stock: (['JARS', 'MIXED', 'TINS'] as const)[i % 3],
        seed: c.seed(i) % 11,
      },
      { slide: 0, layer: 'structures' },
    );
  const width = r2(clampNum(w * 1.05, 1.4, 4));
  const counter = room.place('counter', 'counter', { width, till: true }, 0, cy, 0);
  if (counter) {
    const e = width / 2;
    room.on(counter, -e + 0.35, 0, 0.96, 'jar', 'tableware', { item: 'JAR', seed: 2 }, 0, { scale: 1.35 });
    room.on(counter, -e + 0.56, 0.05, 0.96, 'jar', 'tableware', { item: 'JAR', seed: 3 }, 0, { scale: 1.35 });
    room.on(counter, -e + 0.77, 0, 0.96, 'jar', 'tableware', { item: 'JAR', seed: 1 }, 0, { scale: 1.35 });
    room.on(counter, -0.05, 0, 0.96, 'bread_board', 'tableware', { item: 'BREAD_BOARD', seed: 2 }, 0.15);
    room.on(counter, e - 0.95, -0.08, 0.96, 'papers', 'thing', { item: 'PAPERS', seed: 1 }, 0.1);
  }
  room.against(
    'shade',
    d * 0.28,
    'goods_shelf',
    'shop_shelf',
    { width: 1.7, height: high, stock: 'BREAD', seed: 6 },
    { slide: 0.9 },
  );
  const show = room.place(
    'display_table',
    'table',
    { width: 1.15, round: true, cloth: true, seed: 3 },
    0.4 * w,
    -0.42 * d,
    0,
    { near: 0.5 },
  );
  if (show) {
    room.on(show, 0, 0.1, 0.757, 'gramophone', 'thing', { item: 'GRAMOPHONE' }, 0.3);
    room.on(show, 0.36, -0.22, 0.757, 'teapot', 'tableware', { item: 'TEAPOT' }, 0.6);
    room.on(show, -0.34, -0.2, 0.757, 'teddy', 'thing', { item: 'TEDDY' }, -0.2);
    room.on(show, 0.02, -0.38, 0.757, 'books', 'thing', { item: 'BOOKS', seed: 2 });
  }
  // heaps in front: barrels, crates, sacks
  const fill = ['APPLES', 'CABBAGES', 'CARROTS'] as const;
  for (const [i, q] of (
    [
      [w - 0.45, -0.05 * d],
      [w - 0.5, -0.05 * d - 0.72],
      [w - 1.12, -0.05 * d - 0.95],
    ] as Vec2[]
  ).entries())
    if (c.some(0.95))
      room.place(
        'barrel',
        'barrel',
        { height: 0.74, radius: 0.27, open: i !== 1, seed: i + 1 },
        q[0],
        q[1],
        rng.range(0, 3),
        { near: 0.4 },
      );
  for (const [i, q] of (
    [
      [-w + 0.62, -d + 2.0],
      [-w + 0.62, -d + 2.62],
      [w - 0.55, -d + 0.5],
      [w - 1.25, -d + 0.42],
    ] as Vec2[]
  ).entries())
    if (c.some(0.95))
      room.place(
        'crate',
        'crate',
        { size: [0.55, 0.4, 0.3], fill: fill[i % 3], seed: i + 1 },
        q[0],
        q[1],
        (i < 2 ? Math.PI / 2 : 0) + rng.spread(0.12),
        { near: 0.6 },
      );
  if (c.some(0.95))
    room.place('sacks', 'sacks', { count: 3, seed: 1 }, -width / 2 - 0.55, cy - 0.35, 0.3, {
      near: 0.7,
      tokens: { linen: 'cork' },
    });
  if (c.some(0.8)) room.place('basket', 'thing', { item: 'BASKET' }, 0.95, cy - 0.6, 0.4, { near: 0.4 });
  room.hang('sun', 0, Math.min(room.h - 0.35, 2.75), 'clock', 'wall_clock', { radius: 0.17 }, { slide: 0.6 });
  if (p.lamps)
    for (const x of [-w * 0.4, w * 0.4]) {
      const [lx, ly, z] = room.hook(x, 0.1 * d);
      c.light(
        room.place('hanging_lamp', 'lamp', { form: 'PENDANT', height: 0.6, lit: p.evening }, lx, ly, 0, {
          z,
        }),
        z - 0.72,
        42,
      );
    }
  plant(c, w - 0.4, d - 1.9, 1.1, 'LONG', 2);
  return { focus: [0, cy, 1.15], detail: counter ? [-width / 2 + 0.6, cy, 1.05] : null };
};

const attic = (c: Ctx): Dressed => {
  const { room, rng, p, pl } = c;
  const { w, d } = room;
  mark(c, 'centre', 0, 0.12 * d, 0.5, 0, 'in the light of the windows');
  mark(c, 'window', 0.1, d - 0.85, 0.4, Math.PI, 'at the round window, back to the audience');
  mark(c, 'front', -0.2, -d + 0.9, 0.4, Math.PI, 'at the front, looking in');
  pl.put('rug', 'rug', { width: 2, round: true, seed: 3 }, 0.1 * room.mirror, 0.16 * d, {
    layer: 'dressing',
    z: 0.001,
  });
  const trunk = room.place('trunk', 'trunk', { width: 0.95 }, -0.42 * w, 0.42 * d, 0.45);
  room.on(trunk, 0, 0.02, 0.5, 'books', 'thing', { item: 'BOOKS', seed: 2 }, 0.3);
  room.place('open_trunk', 'trunk', { width: 0.8, open: true }, 0.52 * w, 0.5 * d, -0.5);
  room.place('rocking_horse', 'rocking_horse', {}, 0.42 * w, 0.02 * d, -0.75);
  const shelf = room.against(
    'back',
    -0.58 * w,
    'bookshelf',
    'bookshelf',
    { width: 1, height: 1.15, shelves: 3, fill: 0.7, seed: 4 },
    { slide: 0.6 },
  );
  room.on(shelf, 0.2, 0, 1.185, 'globe', 'thing', { item: 'GLOBE' });
  const chest = room.against(
    'back',
    0.56 * w,
    'old_dresser',
    'cabinet',
    { width: 0.95, height: 0.86, rows: 3, legs: 0.1 },
    { slide: 0.6 },
  );
  room.on(chest, -0.18, 0, 0.86, 'gramophone', 'thing', { item: 'GRAMOPHONE' }, 0.35);
  room.on(chest, 0.32, 0, 0.86, 'candle', 'tableware', { item: 'CANDLE' });
  const heaps: [number, number, number][] = [
    [-0.66, 0.02, 2],
    [0.7, -0.38, 3],
    [-0.68, -0.42, 3],
    [0.68, -0.72, 2],
    [-0.35, -0.08, 1],
  ];
  heaps.forEach(([x, y, n], i) => {
    if (c.some(i < 3 ? 1 : 0.7))
      room.place('boxes', 'boxes', { count: n, seed: c.seed(i) % 13 }, x * w, y * d, rng.spread(0.4), {
        near: 0.5,
      });
  });
  const chair = room.place(
    'armchair',
    'sofa',
    { seats: 1, pillows: false, seed: 4 },
    -0.5 * w,
    0.05 * d - 0.5,
    Math.PI / 2 - 0.5,
    { near: 0.8, tokens: { fabric: 'fabric_c' } },
  );
  if (chair) seat(c, 'armchair', chair, 0.5, 'in the old armchair');
  if (c.some(0.9)) room.place('teddy', 'thing', { item: 'TEDDY' }, 0.16 * w, 0.42 * d, 0.2);
  if (c.some(0.8)) room.place('blocks', 'thing', { item: 'BLOCKS' }, 0.2 * w, -0.18 * d, 0.3);
  if (c.some(0.7))
    room.place(
      'picture',
      'picture',
      { width: 0.85, height: 0.65, motif: 'PORTRAIT', seed: 2 },
      0.16 * w,
      d - 0.3,
      0,
      { z: 0.34, tilt: [-0.2, 0] },
    );
  if (c.some(0.7)) room.place('paint_tins', 'thing', { item: 'PAINT_TINS' }, -0.14 * w, -0.45 * d, 0.6);
  if (p.lamps) {
    const lamp = room.place('bulb', 'lamp', { form: 'BULB', height: 0.75, lit: p.evening }, 0, -0.2 * d, 0, {
      z: room.h - 0.2,
    });
    c.light(lamp, room.h - 0.95, 44);
    const lantern = room.place('lantern', 'thing', { item: 'LANTERN' }, -0.18 * w, 0.44 * d - 0.42, 0);
    c.light(lantern, 0.3, 9);
  }
  return { focus: [0, 0.35 * d, 0.95], detail: trunk ? [trunk.x, trunk.y, 0.62] : null };
};

const workshop = (c: Ctx): Dressed => {
  const { room, p } = c;
  const { w, d } = room;
  const bx = -0.3 * w;
  mark(c, 'bench', bx + 0.1, d - 1.28, 0.38, Math.PI, 'at the workbench, back to the audience');
  mark(c, 'centre', -0.05 * w, -0.35 * d, 0.5, 0, 'free floor in the middle');
  const bench = room.against(
    'back',
    bx,
    'workbench',
    'workbench',
    { width: r2(clampNum(w * 0.62, 1.4, 2.6)), seed: 1 },
    { slide: 0.3 },
  );
  room.hang(
    'back',
    bx,
    1.32,
    'tool_board',
    'tool_board',
    { width: r2(clampNum(w * 0.55, 1.2, 2.4)), height: 0.98, seed: c.seed(1) % 7 },
    { slide: 0.3 },
  );
  if (bench) {
    const e = bench.half[0];
    room.on(bench, e - 0.35, 0.1, 0.88, 'toolbox', 'thing', { item: 'TOOLBOX' }, 0.2);
    room.on(bench, -e + 0.75, 0.12, 0.88, 'pencils', 'thing', { item: 'PENCILS' });
    room.on(bench, 0.1, -0.06, 0.88, 'papers', 'thing', { item: 'PAPERS', seed: 3 }, 0.2);
    room.on(bench, e - 0.8, 0.14, 0.88, 'mug', 'tableware', { item: 'MUG' }, 0.5);
    // beside the mark before the bench, turned to it: who sits down to work does so here
    const side = bx + 0.1 > bench.x ? -1 : 1;
    const stool = room.place(
      'stool',
      'chair',
      { style: 'STOOL', seat: 0.5 },
      bench.x + side * Math.min(e - 0.3, 0.85),
      d - 0.98,
      Math.PI,
      { near: 0.4 },
    );
    if (stool) seat(c, 'bench', stool, 0.5, 'on the stool at the workbench');
  }
  const side = room.against(
    'back',
    w - 0.75,
    'second_bench',
    'cabinet',
    { width: 1.2, height: 0.9, depth: 0.5, front: 'DRAWERS', rows: 4, columns: 2, legs: 0.05 },
    { slide: 0.5 },
  );
  if (side) {
    room.on(side, -0.35, 0, 0.9, 'paint_tins', 'thing', { item: 'PAINT_TINS' }, 0.1);
    room.on(side, 0.28, 0, 0.9, 'radio', 'thing', { item: 'RADIO' }, -0.2);
  }
  room.against(
    'shade',
    d * 0.42,
    'shelf',
    'bookshelf',
    { width: 1.2, height: 1.95, depth: 0.34, shelves: 4, fill: 0.35, seed: 5 },
    { slide: 0.7 },
  );
  room.place('bicycle', 'bicycle', { basket: false, seed: 1 }, 0.5 * w, -0.02 * d, -0.35);
  room.place(
    'trestle',
    'table',
    { width: 1.5, depth: 0.7, height: 0.72, seed: 5 },
    0.55 * w,
    -0.62 * d,
    -0.12,
  );
  const t = [...room.taken].reverse().find((q) => q.key === 'trestle');
  if (t) {
    room.place('toy', 'rocking_horse', {}, 0.55 * w - 0.2, -0.62 * d, 0.9, {
      z: 0.72,
      with: ['trestle'],
      scale: 0.75,
    });
    room.place('paint_tins', 'thing', { item: 'PAINT_TINS' }, 0.55 * w + 0.45, -0.62 * d, 0, {
      z: 0.72,
      with: ['trestle'],
    });
  }
  if (c.some(0.95))
    room.against('shade', -0.12 * d, 'ladder', 'ladder', { height: 2.3, lean: 0.22 }, { slide: 1 });
  for (const [i, q] of (
    [
      [-w + 0.5, d - 0.5],
      [w - 0.45, d * 0.35],
      [-0.5 * w, -0.05 * d],
    ] as Vec2[]
  ).entries()) {
    if (i === 0 && c.some(0.9)) room.place('barrel', 'barrel', { height: 0.8, seed: 2 }, q[0], q[1], 0);
    else if (i === 1 && c.some(0.9))
      room.place('crate', 'crate', { size: [0.55, 0.45, 0.4], fill: 'EMPTY', seed: 2 }, q[0], q[1], 0.2);
    else if (c.some(0.8))
      room.place('boxes', 'boxes', { count: 2, seed: 4 }, -w + 0.55, -0.2 * d, 0.2, { near: 0.8 });
  }
  room.hang('shade', -0.55 * d, 2.35, 'clock', 'wall_clock', { radius: 0.18 }, { slide: 1.4 });
  if (p.lamps) {
    for (const [x, y] of [
      [bx, d - 0.95],
      [0.45 * w, 0.1 * d],
    ]) {
      const [lx, ly, z] = room.hook(x, y);
      c.light(
        room.place('hanging_lamp', 'lamp', { form: 'PENDANT', height: 0.62, lit: p.evening }, lx, ly, 0, {
          z,
        }),
        z - 0.74,
        46,
      );
    }
  }
  // on the sill of the window over the bench
  if (Math.floor((2 * w) / 1.4) >= 1 && c.p.back_windows === 1)
    plant(c, w * 0.42 + 0.28, d - 0.02, 0.26, 'SMALL', 2, 1.151);
  return { focus: [-0.05 * w, 0.4 * d, 1.05], detail: bench ? [bench.x, bench.y, 0.98] : null };
};

const DRESS: Record<Variant, (c: Ctx) => Dressed> = {
  LIVING_ROOM: livingRoom,
  KITCHEN: kitchen,
  BEDROOM: bedroom,
  CLASSROOM: classroom,
  SHOP: shop,
  ATTIC: attic,
  WORKSHOP: workshop,
};

// ---------------------------------------------------------------- places

/**
 * A free place on the floor: where it was meant, else as near as there is room, for a smaller step;
 * left out when the room is too full for it.
 */
function mark(
  c: Ctx,
  name: string,
  x: number,
  y: number,
  radius: number,
  yaw: number,
  note: string,
): boolean {
  const { room } = c;
  for (const r of [radius, Math.min(radius, 0.3)])
    for (const [dx, dy] of NEARBY) {
      const px = clampNum(x + dx, -room.w + r + 0.05, room.w - r - 0.05);
      const py = clampNum(y + dy, -room.d + r + 0.05, room.d - r - 0.05);
      if (!room.keep(`keep:${name}`, px, py, [r, r], 0, 1.9)) continue;
      c.pl.mark(name, px * room.mirror, py, { yaw: yaw * room.mirror, radius: r, note });
      return true;
    }
  return false;
}

/** Steps aside from a place, the shortest first. */
const NEARBY: readonly Vec2[] = [
  [0, 0],
  ...[0.25, 0.5, 0.75].flatMap((r) =>
    [0, 1, 2, 3, 4, 5, 6, 7].map((k): Vec2 => [
      r * Math.sin((k * Math.PI) / 4),
      -r * Math.cos((k * Math.PI) / 4),
    ]),
  ),
];

function seat(
  c: Ctx,
  name: string,
  on: { x: number; y: number; yaw: number },
  z: number,
  note: string,
): void {
  c.pl.mark(`seat_${name}`, on.x * c.room.mirror, on.y, {
    yaw: on.yaw * c.room.mirror,
    radius: 0,
    z,
    note: `${note}; the seat is ${z} m high`,
  });
}

function cameras(c: Ctx, made: Dressed): void {
  const { room, pl, p } = c;
  const { w, d, h } = room;
  const m = room.mirror;
  const f = made.focus;
  const put = (
    name: string,
    at: Vec3,
    look: Vec3,
    o: { shot: 'WIDE' | 'MEDIUM' | 'LOW' | 'HIGH' | 'REVERSE' | 'DETAIL'; lens: number; note: string },
  ): void => {
    pl.camera(name, [at[0] * m, at[1], at[2]], [look[0] * m, look[1], look[2]], o);
  };
  // the whole back wall in the picture: as far back as its width asks
  const back = p.front_wall || p.ceiling !== 'NONE' ? 1 : 1.15;
  const lens = 26;
  const far = (w * 1.0) / (18 / lens);
  const wy = Math.max(-d - 4.5, d - far * back - d * 0.55 - 0.7);
  put('wide', [-0.12 * w, Math.min(wy, -d + 0.4), 1.5], [0.04 * w, 0.4 * d, Math.min(1.22, h * 0.42)], {
    shot: 'WIDE',
    lens,
    note: 'the whole room',
  });
  /** The first of some eyes that sees its target with nothing in between. */
  const best = (eyes: readonly Vec3[], look: Vec3, wide = 0.5): Vec3 => {
    const clear = (e: Vec3): boolean => {
      const l = Math.hypot(look[0] - e[0], look[1] - e[1]) || 1;
      const side: Vec2 = [((look[1] - e[1]) / l) * wide, (-(look[0] - e[0]) / l) * wide];
      // halfway to the sides of the picture as well
      return (
        room.sees(e, look) &&
        [-1, 1].every((k) =>
          room.sees(e, [
            e[0] + (look[0] - e[0]) * 0.6 + k * side[0],
            e[1] + (look[1] - e[1]) * 0.6 + k * side[1],
            e[2] + (look[2] - e[2]) * 0.6,
          ]),
        )
      );
    };
    return eyes.find(clear) ?? eyes.find((e) => room.sees(e, look)) ?? eyes[0];
  };
  const look: Vec3 = [f[0], f[1], f[2]];
  put(
    'medium',
    best(
      [
        [0.46 * w, -d + 0.35, 1.45],
        [0.3 * w, -d + 0.2, 1.5],
        [0.62 * w, -d + 0.4, 1.55],
        [0.1 * w, -d + 0.1, 1.6],
        [-0.3 * w, -d, 1.55],
      ],
      look,
    ),
    look,
    { shot: 'MEDIUM', lens: 34, note: 'the middle of the room, from the side' },
  );
  const low: Vec3 = made.low ?? [f[0] + 0.1, f[1] + 0.3, Math.min(1.35, f[2] + 0.4)];
  put(
    'low',
    best(
      [
        [-0.4 * w, -d + 0.25, 0.5],
        [-0.15 * w, -d + 0.15, 0.55],
        [0.15 * w, -d + 0.1, 0.6],
        [-0.55 * w, -d + 0.3, 0.75],
        [0.6 * w, -d + 0.3, 0.6],
        [-0.8 * w, -d + 0.3, 0.7],
        [0.82 * w, -d + 0.3, 0.8],
        [0, -d - 0.4, 0.8],
      ],
      low,
    ),
    low,
    { shot: 'LOW', lens: 24, note: 'close above the floor, as a child sees it' },
  );
  const rz = Math.min(1.75, h - 0.6);
  const aim: Vec3 = [0.1 * w, -0.4 * d, 0.9];
  const corners: Vec3[] = [
    [-w + 0.55, d - 0.5, rz],
    [-0.5 * w, d - 0.5, rz],
    [0, d - 0.45, rz],
    [0.5 * w, d - 0.5, rz],
    [-w + 0.55, 0.45 * d, rz],
    [-w + 0.5, 0.2 * d, rz],
    // before what stands along the back wall
    [-0.3 * w, d - 1, rz],
    [0.35 * w, d - 1, rz],
    [0, d - 1.15, rz],
  ];
  const under = corners.filter(
    (e) =>
      room.ceilingAt(Math.abs(e[0]) + 0.2) > rz + 0.12 &&
      room.isFree(e[0], e[1], [0.45, 0.42], 0, rz + 0.3, rz - 0.3),
  );
  const corner =
    under.find((e) => room.sees(e, aim) && room.sees(e, [0.8 * w, -0.3 * d, 1.1])) ??
    under.find((e) => room.sees(e, aim)) ??
    under[0] ??
    corners[2];
  put('reverse', corner, [corner[0] < 0.2 * w ? 0.35 * w : -0.35 * w, -0.55 * d, 0.9], {
    shot: 'REVERSE',
    lens: 24,
    note: 'from the back corner to the front wall',
  });
  if (made.detail) {
    const q = made.detail;
    const e: Vec3 = [q[0] + 0.55, q[1] - 1.35, q[2] + 0.55];
    put(
      'detail',
      best(
        [
          e,
          [q[0] - 0.5, q[1] - 1.35, q[2] + 0.55],
          [q[0] + 0.2, q[1] - 1.1, q[2] + 0.8],
          [q[0], q[1] - 0.9, q[2] + 1],
        ],
        q,
        0.15,
      ),
      q,
      { shot: 'DETAIL', lens: 42, note: 'the small things on the table' },
    );
  }
  if (room.knee === null)
    put('high', [0.35 * w, -d - 2.4, h + 1.9], [0, 0.1 * d, 0.4], {
      shot: 'HIGH',
      lens: 30,
      note: 'into the room from above; the ceiling is seen from below only',
    });
}

// ---------------------------------------------------------------- behind the windows

function outside(c: Ctx, variant: Variant): void {
  const { room, pl, b, rng } = c;
  const { w, d } = room;
  const m = room.mirror;
  const high = variant === 'ATTIC' ? -4.2 : -0.35;
  const R = 60;
  const positions: number[] = [];
  const shades: number[] = [];
  const n = 12;
  for (let j = 0; j <= n; j++)
    for (let i = 0; i <= n; i++) {
      positions.push(-R + (2 * R * i) / n, -R + (2 * R * j) / n, high);
      const s = 0.8 + 0.2 * Math.abs(Math.sin(i * 2.3 + j * 1.7));
      shades.push(s, s, s);
    }
  const faces: number[][] = [];
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++)
      faces.push([j * (n + 1) + i, j * (n + 1) + i + 1, (j + 1) * (n + 1) + i + 1, (j + 1) * (n + 1) + i]);
  const land: SetSurface = {
    key: pl.key('garden'),
    label: 'Garden',
    layer: 'backdrop',
    positions,
    faces,
    face_slots: faces.map(() => 0),
    slots: ['ground'],
    shades,
    smooth: false,
  };
  pl.surfaces.push(land);
  // trees beside the way of the sun, hedges below the windows
  const trees: [number, number, number][] = [
    [-0.6 * w, d + 7, 4.6],
    [0.35 * w, d + 10, 5],
    [-1.6 * w - 2, d + 9.5, 5.5],
    [1.2 * w + 2, d + 14, 6],
    [w + 9, -d - 1.5, 5],
    [w + 7.5, -d - 6, 4.6],
  ];
  trees.forEach(([x, y, t], i) =>
    pl.put(
      'garden_tree',
      i % 3 === 2 ? 'conifer' : 'broadleaf',
      {
        radius: i % 3 === 2 ? 1.3 : 2,
        height: r2(t + rng.spread(0.4)),
        detail: 1,
        seed: 1 + (i % 3),
        ...(b.season === 'WINTER' ? { snow: 0.7 } : {}),
      },
      x * m,
      y,
      { layer: 'backdrop', z: high, yaw: rng.range(0, 6) },
    ),
  );
  if (variant !== 'ATTIC') {
    const hedge = { height: 0.95, depth: 0.8, snow: b.season === 'WINTER' ? 0.8 : 0, seed: 1 };
    pl.put('garden_hedge', 'hedge', { ...hedge, length: 9 }, 0, d + 5, { layer: 'backdrop', z: high });
    pl.put('garden_hedge', 'hedge', { ...hedge, length: 9 }, (w + 5) * m, 0, {
      layer: 'backdrop',
      z: high,
      yaw: Math.PI / 2,
    });
  }
}
