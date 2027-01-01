import type { Vec2, Vec3 } from '../../math/types';
import { addBox, addTube, clampNum } from '../../generate/builder';
import { mixHex, makePalette, type Palette, type SetToken } from '../palette';
import { Planner, facing } from '../planner';
import { Shape, addBevelBox, addDrum } from '../shape';
import type { SetPlan } from '../types';
import { finish, r2, seasonColors, type SetBasics } from './define';
import { clouds } from './land';
import { LANTERN_FLAME } from '../props/things';
import { cloudColor, hasStars, isDark, nightPalette, nightSky, placeLight, type SetLight } from './light';
import { sea } from './sea';

/*
 * LAMP_ROOM: the round room at the top of a lighthouse. Glass on all sides over a low wall, the great lens on
 * its pedestal in the middle with a lever to turn it, a ladder that comes up through a hatch, a gallery with a
 * railing outside, and the sea far below. Its walls are real: one can look in through the panes.
 */

const TAU = Math.PI * 2;
/** How far the sea lies below the floor (m). */
const DROP = 21;
const WALL = 0.82;

/** A point by its angle from the front (−Y) towards +X. */
const P = (a: number, r: number, z: number): Vec3 => [Math.sin(a) * r, -Math.cos(a) * r, z];

/** A profile (radius, height) swept from angle a0 to a1; going up gives faces that look outwards. */
function sweep(
  b: Shape,
  profile: readonly Vec2[],
  a0: number,
  a1: number,
  n: number,
  o: { mat: number; smooth?: boolean; shade?: (i: number, j: number) => number },
): void {
  for (let j = 0; j + 1 < profile.length; j++) {
    const [p, q] = [profile[j], profile[j + 1]];
    const low: number[] = [];
    const high: number[] = [];
    for (let i = 0; i <= n; i++) {
      const a = a0 + ((a1 - a0) * i) / n;
      b.tint(o.shade?.(i, j) ?? 1);
      low.push(b.vert(P(a, p[0], p[1])));
      high.push(b.vert(P(a, q[0], q[1])));
    }
    for (let i = 0; i < n; i++) b.face([low[i], low[i + 1], high[i + 1], high[i]], o.mat, o.smooth ?? true);
  }
}

const SLOTS = [
  'floor',
  'wall',
  'wall_b',
  'trim',
  'iron',
  'brass',
  'clear',
  'band',
  'white',
  'stone',
  'timber',
  'black',
  'pane',
] as const satisfies readonly SetToken[];
const S = Object.fromEntries(SLOTS.map((t, i) => [t, i])) as Record<(typeof SLOTS)[number], number>;

export interface LampRoomParams {
  height: number;
  front_wall: boolean;
  lamps: boolean;
  light: SetLight;
  great_lamp: boolean;
}

const COLORS: Palette = {
  floor: '#a8713f',
  wall: '#e9dfc4',
  wall_b: '#3f7f86',
  trim: '#f1ead8',
  wood: '#a8673a',
  wood_b: '#6f4529',
  paint: '#3f7f86',
  fabric: '#b84c38',
  fabric_b: '#e0a23a',
};

export function lampRoom(b: SetBasics, p: LampRoomParams, own: Record<string, unknown>): SetPlan {
  const pl = new Planner(b.seed, null);
  const rng = pl.rng(0x6c72);
  const s = rng.chance(0.5) ? 1 : -1;
  const R = b.size / 2;
  const h = p.height;
  const dark = isDark(p.light);
  const colors: Palette = { ...seasonColors(b.season), ...COLORS, cloud: cloudColor(p.light) };
  const seas: Partial<Record<SetLight, [string, string]>> = {
    DAWN: ['#5b7f95', '#93b9bb'],
    DUSK: ['#23455f', '#4d7c8b'],
    NIGHT: ['#12354a', '#2a6470'],
    STORM: ['#1a3640', '#3b6266'],
    OVERCAST: ['#4b6a72', '#83a29f'],
    GOLDEN: ['#2d6474', '#6aa79c'],
  };
  [colors.sea, colors.water] = seas[p.light] ?? ['#1f6a7c', '#4fb3ae'];
  colors.foam = nightPalette(p.light, '#f2f8f6', p.light === 'NIGHT' ? 0.9 : 0.7);
  const palette = makePalette(colors, b.palette);

  // ------------------------------------------------------------ floor with its hatch
  const HA: Vec2 = [-s * Math.min(R * 0.58, R - 0.85), Math.min(R * 0.42, R - 1.1)];
  const hw = 0.42;
  const hole = { x0: HA[0] - hw, x1: HA[0] + hw, y0: HA[1] - hw, y1: HA[1] + hw };
  const floor = new Shape();
  {
    const n = Math.round((2 * R) / 0.15);
    for (let i = 0; i < n; i++) {
      const y0 = -R + (2 * R * i) / n + 0.002;
      const y1 = -R + (2 * R * (i + 1)) / n - 0.002;
      const half = (y: number): number => Math.sqrt(Math.max(0, (R + 0.02) ** 2 - y * y));
      const strips: [number, number, number, number][] = [];
      if (y1 > hole.y0 && y0 < hole.y1)
        strips.push([-half(y0), hole.x0, -half(y1), hole.x0], [hole.x1, half(y0), hole.x1, half(y1)]);
      else {
        // boards meet end to end here and there
        const cut = rng.spread(R * 0.7);
        const c = clampNum(cut, -half(y0) * 0.8, half(y0) * 0.8);
        strips.push([-half(y0), c - 0.002, -half(y1), c - 0.002], [c + 0.002, half(y0), c + 0.002, half(y1)]);
      }
      for (const [a0, a1, b0, b1] of strips) {
        if (a1 - a0 < 0.02 && b1 - b0 < 0.02) continue;
        floor.tint(rng.range(0.74, 1));
        floor.face(
          [
            floor.vert([a0, y0, 0]),
            floor.vert([a1, y0, 0]),
            floor.vert([b1, y1, 0]),
            floor.vert([b0, y1, 0]),
          ],
          S.floor,
          false,
        );
      }
    }
    floor.tint(0.3);
    // what one sees between the boards, left open at the hatch
    const [q, o] = [R * 0.72, -0.012];
    for (const [x0, x1, y0, y1] of [
      [-q, hole.x0, -q, q],
      [hole.x1, q, -q, q],
      [hole.x0, hole.x1, -q, hole.y0],
      [hole.x0, hole.x1, hole.y1, q],
    ])
      floor.face(
        [floor.vert([x0, y0, o]), floor.vert([x1, y0, o]), floor.vert([x1, y1, o]), floor.vert([x0, y1, o])],
        S.black,
        false,
      );
  }
  pl.shape({ key: 'floor', label: 'Lamp Room Floor', shape: floor, slots: SLOTS });

  // the well under the hatch, its rim and its open lid
  const well = new Shape();
  const { x0, x1, y0, y1 } = hole;
  const deep = -2.3;
  for (const [a, c] of [
    [
      [x0, y0],
      [x1, y0],
    ],
    [
      [x1, y0],
      [x1, y1],
    ],
    [
      [x1, y1],
      [x0, y1],
    ],
    [
      [x0, y1],
      [x0, y0],
    ],
  ] as [Vec2, Vec2][]) {
    well.tint(0.6);
    const [v0, v1] = [well.vert([a[0], a[1], 0]), well.vert([c[0], c[1], 0])];
    well.tint(0.2);
    const [v2, v3] = [well.vert([c[0], c[1], deep]), well.vert([a[0], a[1], deep])];
    well.face([v0, v1, v2, v3], S.timber, false);
  }
  well.tint(1);
  well.face(
    [
      well.vert([x0, y0, deep]),
      well.vert([x1, y0, deep]),
      well.vert([x1, y1, deep]),
      well.vert([x0, y1, deep]),
    ],
    dark ? S.pane : S.floor,
    false,
  );
  for (const [a, c] of [
    [
      [x0 - 0.07, y0 - 0.07, 0],
      [x1 + 0.07, y0, 0.05],
    ],
    [
      [x0 - 0.07, y1, 0],
      [x1 + 0.07, y1 + 0.07, 0.05],
    ],
    [
      [x0 - 0.07, y0, 0],
      [x0, y1, 0.05],
    ],
    [
      [x1, y0, 0],
      [x1 + 0.07, y1, 0.05],
    ],
  ] as [Vec3, Vec3][]) {
    well.tint(0.8);
    addBevelBox(well, a, c, 0.008, { mat: S.timber });
  }
  {
    // the lid leans back against the wall
    const start = well.vertexCount;
    for (let i = 0; i < 5; i++) {
      well.tint(rng.range(0.78, 1));
      const w = (2 * hw) / 5;
      addBevelBox(
        well,
        [-hw + i * w + 0.003, -0.02, 0],
        [-hw + (i + 1) * w - 0.003, 0.02, 2 * hw - 0.02],
        0.006,
        {
          mat: S.floor,
        },
      );
    }
    for (const z of [0.16, 0.66]) {
      well.tint(0.8);
      addBox(well, [-hw + 0.05, -0.045, z - 0.04], [hw - 0.05, -0.02, z + 0.04], { mat: S.timber });
    }
    well.tint(1);
    addTube(
      well,
      [
        [-0.07, -0.05, 0.72],
        [-0.07, -0.09, 0.73],
        [0.07, -0.09, 0.73],
        [0.07, -0.05, 0.72],
      ],
      0.01,
      6,
      { mat: S.brass },
    );
    const lean = 0.22;
    well.move(start, [
      1,
      0,
      0,
      0,
      0,
      Math.cos(lean),
      -Math.sin(lean),
      0,
      0,
      Math.sin(lean),
      Math.cos(lean),
      0,
      HA[0],
      y1 + 0.09,
      0.05,
      1,
    ]);
    // rungs of the ladder that comes up
    for (const x of [-0.2, 0.2]) {
      well.tint(0.9);
      addTube(
        well,
        [
          [HA[0] + x, y0 + 0.1, deep],
          [HA[0] + x, y0 + 0.1, 0.62],
          [HA[0] + x, y0 + 0.02, 0.7],
        ],
        0.02,
        6,
        { mat: S.brass, smooth: true },
      );
    }
    for (let z = -0.2; z > deep; z -= 0.28)
      addBox(well, [HA[0] - 0.2, y0 + 0.08, z - 0.012], [HA[0] + 0.2, y0 + 0.13, z + 0.012], { mat: S.iron });
  }
  pl.shape({ key: 'hatch', label: 'Hatch', shape: well, slots: SLOTS });

  // ------------------------------------------------------------ low wall, panes, roof
  const open = p.front_wall ? 0 : 0.95;
  const [a0, a1] = [open, TAU - open];
  const bays = clampNum(Math.round((TAU * R) / 1.25), 8, 40);
  const wall = new Shape();
  const n = bays * 3;
  sweep(
    wall,
    [
      [R + 0.1, 0],
      [R + 0.1, WALL - 0.07],
      [R + 0.16, WALL - 0.05],
      [R + 0.16, WALL],
    ],
    a0,
    a1,
    n,
    { mat: S.band },
  );
  // boards inside, their joints, and the ledge all round
  sweep(
    wall,
    [
      [R + 0.03, WALL - 0.04],
      [R + 0.03, 0],
    ],
    a0,
    a1,
    n,
    { mat: S.wall_b, shade: () => 0.45 },
  );
  for (let i = 0; i < n * 2; i++) {
    const [u0, u1] = [a0 + ((a1 - a0) * i) / (n * 2), a0 + ((a1 - a0) * (i + 1)) / (n * 2) - 0.0025];
    wall.tint(rng.range(0.9, 1));
    wall.face(
      [
        wall.vert(P(u1, R, 0.13)),
        wall.vert(P(u0, R, 0.13)),
        wall.vert(P(u0, R, WALL - 0.04)),
        wall.vert(P(u1, R, WALL - 0.04)),
      ],
      S.wall_b,
      false,
    );
  }
  sweep(
    wall,
    [
      [R + 0.16, WALL],
      [R - 0.13, WALL],
      [R - 0.13, WALL - 0.045],
      [R + 0.02, WALL - 0.045],
    ],
    a0,
    a1,
    n,
    { mat: S.trim, smooth: false },
  );
  sweep(
    wall,
    [
      [R - 0.02, 0.15],
      [R - 0.035, 0.13],
      [R - 0.035, 0],
    ],
    a0,
    a1,
    n,
    { mat: S.trim, smooth: false },
  );
  pl.shape({ key: 'wall', label: 'Lamp Room Wall', shape: wall, slots: SLOTS });

  const top = h - 0.12;
  const glass = new Shape();
  const bars = new Shape();
  for (let i = 0; i <= bays; i++) {
    const a = a0 + ((a1 - a0) * i) / bays;
    const b1 = a0 + ((a1 - a0) * (i + 1)) / bays;
    if (i < bays || open > 0) {
      bars.tint(1);
      addTube(bars, [P(a, R + 0.02, WALL - 0.02), P(a, R + 0.02, top + 0.02)], 0.026, 10, {
        mat: S.iron,
        smooth: true,
      });
      addDrum(bars, P(a, R + 0.02, WALL), 0.05, 0.035, 0.05, 8, { mat: S.iron });
    }
    if (i === bays) break;
    for (const k of [0.36, 0.72])
      addTube(
        bars,
        [P(a, R + 0.02, WALL + (top - WALL) * k), P(b1, R + 0.02, WALL + (top - WALL) * k)],
        0.013,
        4,
        {
          mat: S.iron,
        },
      );
    glass.tint(1);
    glass.face(
      [P(a, R + 0.02, WALL), P(b1, R + 0.02, WALL), P(b1, R + 0.02, top), P(a, R + 0.02, top)].map((v) =>
        glass.vert(v),
      ),
      S.clear,
      false,
    );
  }
  pl.shape({ key: 'bars', label: 'Window Bars', shape: bars, slots: SLOTS });
  pl.shape({ key: 'panes', label: 'Window Panes', shape: glass, slots: SLOTS });

  const rise = R * 0.62;
  const ceiling = new Shape();
  const ribs = bays;
  for (let i = 0; i < ribs * 3; i++) {
    const [u0, u1] = [(TAU * i) / (ribs * 3), (TAU * (i + 1)) / (ribs * 3) - 0.002];
    ceiling.tint(rng.range(0.9, 1));
    const v = [P(u1, R + 0.08, h), P(u0, R + 0.08, h), P(u0, 0.24, h + rise), P(u1, 0.24, h + rise)].map(
      (q) => ceiling.vert(q),
    );
    ceiling.face([...v].reverse(), S.wall, false);
  }
  sweep(
    ceiling,
    [
      [0.2, h + rise + 0.02],
      [R + 0.1, h + 0.02],
    ],
    0,
    TAU,
    ribs * 3,
    { mat: S.wall, shade: () => 0.5 },
  );
  sweep(
    ceiling,
    [
      [R - 0.05, top - 0.02],
      [R - 0.05, h + 0.06],
      [R + 0.12, h + 0.06],
    ],
    0,
    TAU,
    ribs * 3,
    { mat: S.trim, smooth: false },
  );
  sweep(
    ceiling,
    [
      [R + 0.13, top - 0.02],
      [R - 0.05, top - 0.02],
    ],
    0,
    TAU,
    ribs * 3,
    { mat: S.trim, smooth: false },
  );
  for (let i = 0; i < ribs; i++) {
    const a = (TAU * i) / ribs;
    ceiling.tint(0.9);
    addTube(ceiling, [P(a, R, h - 0.01), P(a, 0.2, h + rise - 0.04)], 0.035, 5, { mat: S.timber });
  }
  ceiling.tint(1);
  addDrum(ceiling, [0, 0, h + rise - 0.1], 0.26, 0.26, 0.12, 16, { mat: S.brass, chamfer: 0.02 });
  pl.shape({ key: 'ceiling', label: 'Lamp Room Ceiling', shape: ceiling, slots: SLOTS });

  const roof = new Shape();
  sweep(
    roof,
    [
      [R + 0.12, h - 0.13],
      [R + 0.48, h - 0.12],
      [R + 0.5, h - 0.02],
      [R + 0.2, h + 0.16],
      [R * 0.62, h + rise * 0.56],
      [0.34, h + rise + 0.16],
      [0.3, h + rise + 0.5],
      [0.02, h + rise + 0.62],
    ],
    0,
    TAU,
    ribs * 2,
    { mat: S.band },
  );
  pl.shape({ key: 'roof', label: 'Lamp Room Roof', shape: roof, slots: SLOTS });

  // ------------------------------------------------------------ the gallery outside
  const G = R + 1.75;
  const deck = new Shape();
  sweep(
    deck,
    [
      [R - 0.6, -DROP],
      [R - 0.9, -1.4],
      [R - 0.2, -0.95],
      [G - 0.2, -0.26],
      [G, -0.2],
      [G, -0.03],
    ],
    0,
    TAU,
    48,
    { mat: S.white, shade: (_i, j) => 1 - 0.1 * (j % 2) },
  );
  const plates = 28;
  for (let i = 0; i < plates; i++) {
    const [u0, u1] = [(TAU * i) / plates, (TAU * (i + 1)) / plates - 0.006];
    deck.tint(rng.range(0.8, 1));
    deck.face(
      [P(u0, R + 0.08, -0.03), P(u0, G, -0.03), P(u1, G, -0.03), P(u1, R + 0.08, -0.03)].map((v) =>
        deck.vert(v),
      ),
      S.stone,
      false,
    );
  }
  pl.shape({ key: 'gallery_deck', label: 'Gallery Deck', shape: deck, slots: SLOTS });
  const rail = new Shape();
  const posts = 26;
  for (let i = 0; i < posts; i++) {
    const a = (TAU * (i + 0.5)) / posts;
    addTube(rail, [P(a, G - 0.12, -0.04), P(a, G - 0.12, 1.05)], 0.02, 5, { mat: S.iron });
  }
  for (const z of [0.12, 0.42, 0.72, 1.05])
    addTube(
      rail,
      Array.from({ length: 48 }, (_, i) => P((TAU * i) / 48, G - 0.12, z)),
      z > 1 ? 0.026 : 0.012,
      5,
      { mat: S.iron, cyclic: true, smooth: true },
    );
  pl.shape({ key: 'railing', label: 'Gallery Railing', shape: rail, slots: SLOTS });

  // ------------------------------------------------------------ the lens and what a keeper needs
  const lensR = clampNum(R * 0.24, 0.42, 0.95);
  const lensH = r2(Math.min(2.45, h - 0.35));
  const burns = p.great_lamp;
  pl.put('great_lens', 'great_lens', { height: lensH, radius: r2(lensR) }, 0, 0, {
    label: 'Great Lamp with Lens',
    layer: 'structures',
    ...(burns ? { tokens: { bulb: 'lamp' } } : {}),
  });
  pl.lamp({
    key: 'great_light',
    label: 'Great Light',
    at: [0, 0, lensH * 0.68],
    energy: burns ? 260 : 0,
    color: '#ffd992',
    size: 0.25,
    night: true,
  });
  const lever: Vec2 = [s * (lensR + 0.42), -lensR * 0.42];
  pl.put('lever', 'lever', { height: 1.02 }, ...lever, { label: 'Lever', yaw: s * 0.3 });

  const taken: { a: number; w: number }[] = [];
  /** Puts something against the wall at an angle (0 the front, towards the lit side). */
  const wallAt = (a: number, out: number): { at: Vec2; yaw: number } => {
    const q = P(s * a, R - out, 0);
    return { at: [q[0], q[1]], yaw: s * a + Math.PI };
  };
  const against = (
    key: string,
    model: string,
    spec: Record<string, unknown>,
    a: number,
    out: number,
    wide: number,
    o: { label?: string; turn?: number; z?: number; tokens?: Record<string, string>; always?: boolean } = {},
  ): { at: Vec2; yaw: number } | null => {
    const half = Math.atan2(wide / 2, R - out);
    if (taken.some((t) => Math.abs(t.a - a) < t.w + half + 0.03)) return null;
    if (!o.always && !rng.chance(clampNum(0.45 + 0.55 * b.density, 0, 1))) return null;
    taken.push({ a, w: half });
    const w = wallAt(a, out);
    const yaw = w.yaw + (o.turn ?? 0);
    pl.put(key, model, spec, ...w.at, { label: o.label, yaw, z: o.z ?? 0, tokens: o.tokens });
    return { at: w.at, yaw };
  };
  const aHatch = Math.atan2(-HA[0] * s, -HA[1]);
  taken.push({ a: -aHatch, w: 0.36 }, { a: TAU - aHatch, w: 0.36 });

  // the shelf with the hand lamp
  const shelf = against(
    'shelf',
    'bookshelf',
    { width: 0.95, height: 0.98, depth: 0.32, shelves: 2, fill: 0.8, seed: 3 },
    2.15,
    0.31,
    0.95,
    { label: 'Shelf', always: true },
  )!;
  const on = (q: { at: Vec2; yaw: number }, x: number, y: number, z: number): Vec3 => [
    q.at[0] + x * Math.cos(q.yaw) - y * Math.sin(q.yaw),
    q.at[1] + x * Math.sin(q.yaw) + y * Math.cos(q.yaw),
    z,
  ];
  const lampAt = on(shelf, -0.2, -0.02, 0.985);
  const hand = pl.put('hand_lamp', 'thing', { item: 'LANTERN', seed: 2 }, lampAt[0], lampAt[1], {
    label: 'Hand Lamp',
    z: lampAt[2],
    yaw: 0.4,
    scale: 1.15,
  });
  if (p.lamps)
    pl.lamp({
      key: 'hand_lamp_light',
      label: 'Hand Lamp Light',
      at: [lampAt[0], lampAt[1], lampAt[2] + LANTERN_FLAME * 1.15],
      energy: dark ? 34 : 0,
      color: '#ffae5e',
      size: 0.05,
      night: true,
      on: hand.key,
    });
  const jar = on(shelf, 0.16, 0.01, 0.985);
  pl.put('oil_jar', 'tableware', { item: 'JAR', seed: 2 }, jar[0], jar[1], {
    label: 'Oil Jar',
    z: jar[2],
  });
  const mug = on(shelf, 0.34, -0.03, 0.985);
  pl.put('mug', 'tableware', { item: 'MUG', seed: 1 }, mug[0], mug[1], { z: mug[2], yaw: 1 });

  // a seat along the wall with cushions, on the lit side
  const seatA = 1.12;
  const seat = against('chest', 'trunk', { width: 1.1 }, seatA, 0.42, 1.1, {
    label: 'Sea Chest',
    always: true,
  })!;
  pl.mark('chest', ...(on(seat, 0, -0.04, 0).slice(0, 2) as Vec2), {
    yaw: seat.yaw,
    radius: 0,
    z: 0.5,
    note: 'on the sea chest under the windows',
  });
  const table =
    R < 2.65
      ? null
      : against('table', 'table', { width: 0.72, depth: 0.72, round: true, seed: 2 }, 5.05, 0.62, 0.8, {
          label: 'Chart Table',
        });
  if (table) {
    const book = on(table, -0.08, -0.05, 0.75);
    pl.put('log_book', 'thing', { item: 'OPEN_BOOK', seed: 1 }, book[0], book[1], {
      label: 'Log Book',
      z: book[2],
      yaw: table.yaw + 0.3,
    });
    const pens = on(table, 0.22, 0.1, 0.75);
    pl.put('pencils', 'thing', { item: 'PENCILS' }, pens[0], pens[1], { z: pens[2] });
    const q = on(table, 0.1, -0.66, 0);
    pl.put('stool', 'chair', { style: 'STOOL', seat: 0.44 }, q[0], q[1], { label: 'Stool' });
    pl.mark('stool', q[0], q[1], {
      yaw: table.yaw + Math.PI,
      radius: 0,
      z: 0.45,
      note: 'on the stool at the chart table',
    });
  }
  against('telescope', 'telescope', { height: 1.35 }, 3.44, 0.62, 0.7, {
    label: 'Telescope',
    turn: 0.3 * s,
  });
  against('rope_coil', 'rope_coil', { radius: 0.26 }, 2.68, 0.32, 0.55, { label: 'Coil of Rope' });
  if (R >= 2.65)
    against('oil_can', 'thing', { item: 'PAINT_TINS', seed: 2 }, 0.62, 0.3, 0.45, { label: 'Oil Cans' });
  if (dark && p.lamps) {
    const a = s * 5.35;
    const at = P(a, R - 0.4, 0);
    const bulb = pl.put('ceiling_lamp', 'lamp', { form: 'BULB', height: 0.5, lit: true }, at[0], at[1], {
      label: 'Ceiling Lamp',
      z: h + (rise * 0.4) / R - 0.02,
    });
    pl.lamp({
      key: 'ceiling_light',
      label: 'Ceiling Light',
      at: [at[0], at[1], h - 0.45],
      energy: 14,
      color: '#ffb870',
      size: 0.1,
      night: true,
      on: bulb.key,
    });
  }

  // ------------------------------------------------------------ places
  const reach = Math.min(1, (R - 1.05) / Math.hypot(lensR + 0.62, lensR + 0.62));
  const L: Vec2 = [s * (lensR + 0.62) * reach, (-lensR - 0.62) * reach];
  pl.mark('lever', ...L, { yaw: facing(L, lever), radius: 0.4, note: 'at the lever of the great lens' });
  const F: Vec2 = [-s * (lensR + 0.42), -lensR * 1.05 - 0.4];
  pl.mark('lens', ...F, {
    yaw: facing(F, [0, 0]),
    radius: 0.4,
    note: 'before the great lens, looking into it',
  });
  const wa = s * 1.66;
  const wq = P(wa, R - 0.72, 0);
  pl.mark('window', wq[0], wq[1], { yaw: wa, radius: 0.36, note: 'at the glass, looking out over the sea' });
  const ha: Vec2 = [HA[0] + s * 0.08, HA[1] - hw - 0.5];
  pl.mark('door', ...ha, { yaw: s * 0.5, radius: 0.38, note: 'beside the hatch, where the ladder comes up' });
  const sh = on(shelf, -0.1, -0.62, 0);
  pl.mark('shelf', sh[0], sh[1], {
    yaw: shelf.yaw + Math.PI,
    radius: 0.34,
    note: 'at the shelf with the hand lamp',
  });
  const ga = s * 0.55;
  pl.mark('gallery', ...(P(ga, (R + G) / 2, 0).slice(0, 2) as Vec2), {
    yaw: ga,
    radius: 0.5,
    z: -0.03,
    note: 'outside on the gallery, looking over the railing',
  });
  const gb = s * 1.0;
  pl.mark('outside', ...(P(gb, R + 0.62, 0).slice(0, 2) as Vec2), {
    yaw: gb + Math.PI,
    radius: 0.4,
    z: -0.03,
    note: 'outside, close to the glass, looking in',
  });

  // ------------------------------------------------------------ views
  const eye = (a: number, r: number, z: number): Vec3 => P(s * a, r, z);
  pl.camera('wide', eye(-0.5, R - 0.3, 1.72), [s * 0.42, 0.35, 1.08], {
    shot: 'WIDE',
    lens: 17,
    note: 'the whole room from its front side: lens, lever, shelf, hatch',
  });
  const mid: Vec2 = [(L[0] + lever[0]) / 2, (L[1] + lever[1]) / 2];
  pl.camera('medium', eye(-0.28, R - 0.35, 1.38), [mid[0] + s * 0.08, mid[1] + 0.2, 1.14], {
    shot: 'MEDIUM',
    lens: 30,
    note: 'somebody at the lever, the lens beside them',
  });
  pl.camera('low', eye(0.32, R - 0.35, 0.42), [-s * 0.15, 0.1, lensH * 0.78], {
    shot: 'LOW',
    lens: 19,
    note: 'up the great lens to the roof',
  });
  pl.camera('reverse', eye(2.86, R - 0.4, 1.62), [-s * 0.55, -R * 0.42, 1.12], {
    shot: 'REVERSE',
    lens: 20,
    note: 'from the shelf past the lens to the front windows',
  });
  pl.camera('high', [-s * 0.5, -R + 0.75, h + rise * 0.16], [s * 0.2, 0.3, 0.4], {
    shot: 'HIGH',
    lens: 17,
    note: 'from under the roof down on the lens and the floor',
  });
  pl.camera('through_glass', eye(0.18, R + 1.45, 1.42), [s * 0.1, -0.2, 1.22], {
    shot: 'WIDE',
    lens: 26,
    note: 'from the gallery through the panes into the room',
  });
  const out = P(wa, R + 1.25, 1.38);
  pl.camera('window_close', [out[0] + s * 0.35, out[1] - 0.1, out[2]], [wq[0], wq[1], 1.2], {
    shot: 'MEDIUM',
    lens: 42,
    note: 'from outside, somebody at the glass looking out',
  });
  pl.camera('sea_view', eye(1.9, Math.min(R - 0.75, lensR + 0.5), 1.5), P(s * 1.75, 40, -6), {
    shot: 'REVERSE',
    lens: 24,
    note: 'out through the windows to the sea',
  });

  // ------------------------------------------------------------ the world outside
  sea(pl, {
    level: -DROP,
    half: [70, 70],
    cell: 2,
    reach: 1500,
    waves: p.light === 'STORM' ? 0.85 : 0.35,
    heading: s * 0.5,
    palette,
  });
  if (hasStars(p.light))
    nightSky(pl, {
      stars: 0.75,
      moon: { azimuth: s * 0.62, height: 0.2, size: 34, phase: 1 },
      aurora: 0,
      towards: 0,
      distance: 950,
    });
  if (dark && !hasStars(p.light)) palette.pane = mixHex(palette.pane, '#ffb866', 0.2);
  else if (p.light === 'DAY' || p.light === 'GOLDEN' || p.light === 'DAWN')
    // what the sunlit floor throws back
    pl.lamp({
      key: 'bounce_light',
      label: 'Bounce Light',
      at: [0, -R * 0.55, 0.5],
      energy: 9,
      color: '#ffd9b0',
      size: 1,
      fill: true,
    });
  const [side, elevation] = {
    DAY: [s * 60, 40],
    GOLDEN: [180 - s * 48, 14],
    DAWN: [180 - s * 55, 10],
    DUSK: [180 + s * 40, 6],
    NIGHT: [180 + s * 48, 24],
    OVERCAST: [s * 60, 50],
    STORM: [180 + s * 48, 30],
  }[p.light];
  clouds(pl, { amount: 0.45, light: p.light });
  return finish(
    pl,
    b,
    own,
    palette,
    [b.size, b.size],
    placeLight(p.light, { side, elevation, mist: 0.0008, change: { ambient: dark ? 0.75 : 1.1 } }),
  );
}
