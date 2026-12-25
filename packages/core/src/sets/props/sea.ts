import type { Vec2, Vec3 } from '../../math/types';
import { addBox, addLathe, addRingSurface, addTube, clampNum, smoothstep } from '../../generate/builder';
import { Rng } from '../../generate/random';
import type { SetToken } from '../palette';
import { Shape, addBeam, addBevelBox, addDrum, addPanel, arc, offset } from '../shape';
import { box, tipX, tipY } from './street';
import { choice, count, flag, metres, prop, seed, share, type PropPlace, type SetPropDef } from './define';

/*
 * What stands at the sea: a lighthouse with its lamp room, the great lens, a pier, a fishing boat, nets,
 * pots, buoys, driftwood. A model that floats has its keel at z = 0 and tells where its water line is.
 */

const TAU = Math.PI * 2;

// ---------------------------------------------------------------- the great lens

const LENS = { brass: 0, iron: 1, lens: 2, bulb: 3, wood: 4, paint: 5 };

/**
 * The optic of a lighthouse about the Z axis with its foot at z = 0: a barrel of prisms in brass frames
 * round a lamp. `detail` 1: as seen through the panes of the tower.
 */
export function addOptic(
  b: Shape,
  o: { radius: number; height: number; slots: typeof LENS; detail: 0 | 1 },
): void {
  const { radius: r, height: h, slots: m } = o;
  const near = o.detail === 0;
  const sides = 8;
  const at = (a: number, q: number, z: number): Vec3 => [Math.cos(a) * q, Math.sin(a) * q, z];
  // the lamp in the middle
  b.tint(1);
  addDrum(b, [0, 0, 0], r * 0.2, r * 0.16, h * 0.3, near ? 24 : 14, { mat: m.brass, chamfer: 0.01 });
  addLathe(
    b,
    [
      [r * 0.1, h * 0.3],
      [r * 0.175, h * 0.35],
      [r * 0.23, h * 0.42],
      [r * 0.25, h * 0.5],
      [r * 0.235, h * 0.57],
      [r * 0.18, h * 0.63],
      [r * 0.09, h * 0.67],
      [0, h * 0.685],
    ],
    near ? 32 : 18,
    { mat: m.bulb, smooth: true },
  );
  addLathe(
    b,
    [
      [0, h * 0.68],
      [r * 0.1, h * 0.68],
      [r * 0.1, h * 0.78],
      [r * 0.04, h],
      [0, h],
    ],
    near ? 20 : 12,
    { mat: m.brass, smooth: true },
  );
  // rings of prisms: above and below lean inwards, a bull's eye in the middle of every side
  const profile = (z: number): number => r * (0.72 + 0.28 * Math.sin(Math.PI * clampNum(z / h, 0, 1)) ** 0.7);
  const bands = near ? 11 : 4;
  for (let j = 0; j < bands; j++) {
    const z0 = h * (0.03 + (0.94 * j) / bands);
    const z1 = h * (0.03 + (0.94 * (j + 1)) / bands) - (near ? 0.012 : 0.02);
    const mid = (z0 + z1) / 2;
    const eye = Math.abs(mid / h - 0.5) < 0.17;
    for (let i = 0; i < sides; i++) {
      const a0 = (TAU * i) / sides + 0.03;
      const a1 = (TAU * (i + 1)) / sides - 0.03;
      const cuts = near ? 6 : 3;
      for (let k = 0; k < cuts; k++) {
        const u0 = a0 + ((a1 - a0) * k) / cuts;
        const u1 = a0 + ((a1 - a0) * (k + 1)) / cuts;
        const [q0, q1] = [profile(z0), profile(z1)];
        const out = eye ? 0.012 : 0.03;
        b.tint(0.86 + 0.14 * ((i + j) % 2));
        const v = [
          b.vert(at(u0, q0, z0)),
          b.vert(at(u1, q0, z0)),
          b.vert(at(u1, (q0 + q1) / 2 + out, mid)),
          b.vert(at(u0, (q0 + q1) / 2 + out, mid)),
          b.vert(at(u1, q1, z1)),
          b.vert(at(u0, q1, z1)),
        ];
        b.face([v[0], v[1], v[2], v[3]], m.lens, true);
        b.face([v[3], v[2], v[4], v[5]], m.lens, true);
      }
      if (near && eye && j === Math.floor(bands / 2)) {
        // the bull's eye
        const am = (a0 + a1) / 2;
        const c = b.vertexCount;
        for (const [q, w] of [
          [0.2, 0.05],
          [0.13, 0.045],
          [0.06, 0.06],
        ] as const)
          addLathe(
            b,
            [
              [q * r * 1.35, 0],
              [q * r * 1.2, w * r * 1.6],
              [Math.max(0, q - 0.06) * r * 1.35, w * r * 0.9],
            ],
            36,
            { mat: m.lens, smooth: true },
          );
        tipY(b, c, Math.PI / 2, [profile(h / 2) * 1.0, 0, h / 2]);
        b.place(c, [0, 0, 0], am);
      }
    }
  }
  if (near) {
    b.tint(0.95);
    addLathe(
      b,
      [
        [profile(h), h],
        [profile(h) * 0.8, h + r * 0.16],
        [profile(h) * 0.35, h + r * 0.26],
        [r * 0.09, h + r * 0.28],
        [r * 0.08, h + r * 0.36],
        [0, h + r * 0.4],
      ],
      32,
      { mat: m.brass, smooth: true },
    );
  }
  // the brass frame (its bars bend most at their ends)
  for (let i = 0; i < sides; i++) {
    const a = (TAU * i) / sides;
    const n = near ? 20 : 10;
    b.tint(i % 2 ? 1 : 0.9);
    addTube(
      b,
      Array.from({ length: n + 1 }, (_, k) => {
        const z = (h * (1 - Math.cos((Math.PI * k) / n))) / 2;
        return at(a, profile(z) + 0.008, z);
      }),
      near ? 0.018 : 0.02,
      near ? 8 : 5,
      { mat: m.brass, smooth: true, up: [-Math.sin(a), Math.cos(a), 0] },
    );
  }
  for (const z of near ? [0, h * 0.33, h * 0.67, h] : [0, h]) {
    const q = profile(z);
    b.tint(1);
    addLathe(
      b,
      [
        [q - 0.03, z - 0.03],
        [q + 0.03, z - 0.03],
        [q + 0.03, z + 0.03],
        [q - 0.03, z + 0.03],
      ],
      near ? 48 : 24,
      { mat: m.brass, loop: true, smooth: true },
    );
  }
}

/**
 * Slots: brass, iron, lens, bulb, wood, paint. The great lamp of a lighthouse on its pedestal, with the
 * wheel that turns it; its lever is a prop of its own.
 */
export function buildGreatLens(o: { height: number; radius: number }): Shape {
  const b = new Shape();
  const foot = o.height * 0.36;
  const r = o.radius;
  b.tint(1);
  addDrum(b, [0, 0, 0], r * 0.86, r * 0.82, 0.09, 40, { mat: LENS.iron, chamfer: 0.02 });
  b.tint(0.95);
  addLathe(
    b,
    [
      [r * 0.7, 0.09],
      [r * 0.62, 0.16],
      [r * 0.44, 0.22],
      [r * 0.4, foot * 0.62],
      [r * 0.5, foot * 0.72],
      [r * 0.82, foot * 0.86],
      [r * 0.84, foot * 0.97],
      [r * 0.76, foot],
      [0, foot],
    ],
    40,
    { mat: LENS.paint, smooth: true },
  );
  // brass rings, rivets and the teeth it is turned by
  for (const [q, z] of [
    [r * 0.45, 0.25],
    [r * 0.42, foot * 0.58],
  ] as const) {
    b.tint(1);
    addLathe(
      b,
      [
        [q, z],
        [q + 0.02, z + 0.01],
        [q + 0.02, z + 0.04],
        [q, z + 0.05],
      ],
      40,
      { mat: LENS.brass, smooth: true },
    );
  }
  const teeth = 40;
  for (let i = 0; i < teeth; i++) {
    const a = (TAU * i) / teeth;
    const c = b.vertexCount;
    b.tint(0.9);
    addBox(b, [r * 0.8, -0.022, foot * 0.875], [r * 0.875, 0.022, foot * 0.945], { mat: LENS.brass });
    b.place(c, [0, 0, 0], a);
  }
  for (let i = 0; i < 12; i++) {
    const a = (TAU * (i + 0.5)) / 12;
    addDrum(b, [Math.cos(a) * r * 0.72, Math.sin(a) * r * 0.72, 0.085], 0.022, 0.018, 0.025, 12, {
      mat: LENS.brass,
    });
  }
  const s = b.vertexCount;
  addOptic(b, { radius: r, height: o.height - foot - 0.06 - r * 0.4, slots: LENS, detail: 0 });
  offset(b, s, [0, 0, foot + 0.04]);
  b.tint(1);
  return b;
}

/** Slots: iron, brass, wood, paint. A lever on a quadrant, its pivot 0.5 m up; it moves about X. */
export function buildLever(o: { height: number }): Shape {
  const b = new Shape();
  b.tint(0.95);
  addBevelBox(b, [-0.17, -0.24, 0], [0.17, 0.24, 0.07], 0.015, { mat: 3 });
  for (const x of [-1, 1]) {
    b.tint(0.9);
    const n = b.vertexCount;
    addPanel(b, [[-0.2, 0.07], [0.2, 0.07], ...arc(0, 0.32, 0.2, 0, Math.PI, 20)] as Vec2[], -0.012, 0.012, {
      mat: 0,
    });
    b.move(n, [0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1, 0, x * 0.085, 0, 0, 1]);
  }
  const s = b.vertexCount;
  b.tint(1);
  addTube(
    b,
    [
      [0, 0, 0.12],
      [0, 0, o.height],
    ],
    0.02,
    12,
    { mat: 1, smooth: true },
  );
  addLathe(
    b,
    [
      [0, o.height - 0.166],
      [0.022, o.height - 0.165],
      [0.028, o.height - 0.155],
      [0.032, o.height - 0.125],
      [0.036, o.height - 0.08],
      [0.036, o.height - 0.045],
      [0.031, o.height - 0.015],
      [0.021, o.height + 0.005],
      [0.009, o.height + 0.013],
      [0, o.height + 0.014],
    ],
    24,
    { mat: 2, smooth: true },
  );
  addDrum(b, [0, 0, 0.27], 0.05, 0.05, 0.09, 20, { mat: 1, chamfer: 0.01 });
  tipX(b, s, 0.32, [0, 0, 0]);
  b.tint(1);
  return b;
}

// ---------------------------------------------------------------- the tower

const TOWER_SLOTS = [
  'white',
  'band',
  'stone',
  'iron',
  'trim',
  'glass',
  'pane',
  'clear',
  'brass',
  'lens',
  'bulb',
  'black',
  'roof',
  'lamp',
  'moss',
] as const satisfies readonly SetToken[];
const W = Object.fromEntries(TOWER_SLOTS.map((t, i) => [t, i])) as Record<
  (typeof TOWER_SLOTS)[number],
  number
>;

interface TowerOptions {
  height: number;
  radius: number;
  bands: number;
  lit: boolean;
  lamp: boolean;
  age: number;
  detail: 0 | 1;
  seed: number;
}

/** Measures of a tower: the floor of its gallery, the lamp in its housing, the way in. */
export function towerParts(o: { height: number; radius: number }): {
  gallery: number;
  galleryRadius: number;
  top: number;
  lamp: number;
  room: number;
  roomHeight: number;
  porch: { y: number; w: number; h: number; z: number };
} {
  const top = o.radius * 0.62;
  const room = Math.min(top * 0.86, 1.9);
  const roomHeight = clampNum(room * 1.45, 1.9, 2.6);
  return {
    gallery: o.height,
    galleryRadius: top + 1.05,
    top,
    room,
    roomHeight,
    lamp: o.height + 0.35 + roomHeight * 0.52,
    porch: { y: -(o.radius + 1.15), w: 1.02, h: 2.08, z: 0.4 },
  };
}

/** Slots: TOWER_SLOTS. A lighthouse: a tapering tower, a porch, a gallery, the glazed lamp housing. */
export function buildLighthouse(o: TowerOptions): Shape {
  const b = new Shape();
  const rng = new Rng(o.seed, 0x6c68);
  const near = o.detail === 0;
  const n = near ? 40 : 20;
  const t = towerParts(o);
  const H = o.height;
  const radius = (z: number): number => {
    const u = clampNum(z / H, 0, 1);
    return o.radius + (t.top - o.radius) * (1 - (1 - u) ** 1.7);
  };
  // the foot of rough stone
  const s0 = b.vertexCount;
  b.tint(0.92);
  addLathe(
    b,
    [
      [o.radius + 0.55, -1.2],
      [o.radius + 0.5, 0.15],
      [o.radius + 0.38, 0.32],
      [o.radius + 0.36, 0.72],
      [o.radius + 0.2, 0.84],
      [o.radius * 0.9, 0.86],
    ],
    n,
    { mat: W.stone, smooth: true },
  );
  if (near)
    for (let j = 0; j < 3; j++) {
      const m = 22;
      for (let i = 0; i < m; i++) {
        const a = (TAU * (i + (j % 2) * 0.5)) / m;
        const r = o.radius + [0.52, 0.5, 0.375][j];
        const z = [-0.32, 0.0, 0.37][j];
        const c = b.vertexCount;
        b.tint(rng.range(0.78, 1));
        const w = (TAU * r) / m / 2 - 0.02;
        addBevelBox(b, [-w, -0.08, 0], [w, 0.05, 0.3], 0.03, { mat: W.stone });
        b.place(c, [Math.sin(a) * r, -Math.cos(a) * r, z], a);
      }
    }
  b.ground(s0, 0.7, -0.4, 0.6);
  // the shaft, in bands of white and red
  const rows = near ? 34 : 14;
  const strips = o.bands * 2 + 1;
  const z0 = 0.8;
  const zAt = (j: number): number => z0 + ((H - 0.55 - z0) * j) / rows;
  const grid: number[][] = [];
  for (let j = 0; j <= rows; j++) {
    const z = zAt(j);
    const r = radius(z);
    const row: number[] = [];
    for (let i = 0; i < n; i++) {
      const a = (TAU * i) / n;
      // weather: streaks that run down from the gallery, and a darker foot
      const streak = o.age * 0.2 * smoothstep(0.35, 0.9, rng.next()) * (0.4 + 0.6 * (z / H));
      const s = 1 - streak - 0.1 * o.age * (1 - smoothstep(0, 3, z));
      b.tint(s, s * (1 - 0.03 * o.age), s * (1 - 0.08 * o.age));
      row.push(b.vert([Math.cos(a) * r, Math.sin(a) * r, z]));
    }
    grid.push(row);
  }
  for (let j = 0; j < rows; j++) {
    const band = Math.floor((((zAt(j) + zAt(j + 1)) / 2 - z0) / (H - 0.55 - z0)) * strips);
    for (let i = 0; i < n; i++) {
      const k = (i + 1) % n;
      b.face(
        [grid[j][i], grid[j][k], grid[j + 1][k], grid[j + 1][i]],
        o.bands > 0 && band % 2 ? W.band : W.white,
        true,
      );
    }
  }
  // small windows wind up the tower
  const windows = Math.max(1, Math.round((H - 5) / 3.4));
  for (let i = 0; i < windows; i++) {
    const a = 0.75 + i * 2.1;
    const z = 3.6 + ((H - 6.2) * i) / Math.max(1, windows - 1 || 1);
    const r = radius(z + 0.4);
    const c = b.vertexCount;
    b.tint(1);
    const w = 0.27;
    const arch: Vec2[] = [[-w, 0], [w, 0], ...arc(0, 0.62, w, 0, Math.PI, near ? 8 : 4)];
    addPanel(
      b,
      arch.map(([x, y]): Vec2 => [x * 1.42, (y - 0.42) * 1.24 + 0.42]),
      -0.07,
      0.35,
      { mat: W.trim },
    );
    b.tint(0.85);
    addPanel(b, arch, -0.085, 0, { mat: o.lit ? W.pane : W.glass });
    b.tint(1);
    box(b, [-0.02, -0.1, 0], [0.02, -0.08, 0.88], W.trim);
    box(b, [-w, -0.1, 0.42], [w, -0.08, 0.46], W.trim);
    b.tint(0.9);
    addBevelBox(b, [-0.44, -0.2, -0.16], [0.44, 0.1, -0.08], 0.02, { mat: W.stone });
    tipX(b, c, -Math.atan2(radius(z) - radius(z + 1), 1), [0, 0, 0]);
    b.place(c, [Math.sin(a) * (r - 0.02), -Math.cos(a) * (r - 0.02), z], a);
  }
  porch(b, o, t, rng);

  // the gallery: a corbel, a floor, a railing
  const G = t.galleryRadius;
  b.tint(0.94);
  addLathe(
    b,
    [
      [t.top + 0.02, H - 0.95],
      [t.top + 0.1, H - 0.72],
      [t.top + 0.34, H - 0.42],
      [G - 0.22, H - 0.26],
      [G - 0.16, H - 0.16],
      [G, H - 0.15],
      [G, H],
      [0, H],
    ],
    n,
    { mat: W.white, smooth: true },
  );
  if (near)
    for (let i = 0; i < 16; i++) {
      const c = b.vertexCount;
      b.tint(0.82);
      addPanel(
        b,
        [
          [-0.02, -0.9],
          [0.12, -0.72],
          [G - t.top - 0.16, -0.2],
          [G - t.top - 0.16, -0.14],
          [-0.02, -0.14],
        ],
        -0.06,
        0.06,
        { mat: W.stone },
      );
      b.place(c, [Math.cos((TAU * i) / 16) * t.top, Math.sin((TAU * i) / 16) * t.top, H], (TAU * i) / 16);
    }
  const posts = near ? 20 : 10;
  const rail = G - 0.1;
  const P = (a: number, q: number, z: number): Vec3 => [Math.cos(a) * q, Math.sin(a) * q, z];
  b.tint(1);
  for (let i = 0; i < posts; i++) {
    const a = (TAU * i) / posts;
    addTube(b, [P(a, rail, H - 0.02), P(a, rail, H + 1.06)], 0.022, near ? 6 : 4, { mat: W.iron });
    if (near) addDrum(b, P(a, rail, H + 1.05), 0.036, 0.02, 0.07, 6, { mat: W.iron });
  }
  for (const h of near ? [0.12, 0.42, 0.72, 1.04] : [0.5, 1.04])
    addTube(
      b,
      Array.from({ length: n }, (_, i) => P((TAU * i) / n, rail, H + h)),
      h > 1 ? 0.028 : 0.014,
      near ? 5 : 3,
      { mat: W.iron, cyclic: true, smooth: true },
    );

  // the housing of the lamp: a low wall, panes in iron bars, a roof with a ball
  const R = t.room;
  const low = 0.35;
  const hi = t.roomHeight;
  b.tint(1);
  addLathe(
    b,
    [
      [R + 0.07, H],
      [R + 0.07, H + low - 0.06],
      [R + 0.12, H + low - 0.04],
      [R + 0.12, H + low],
      [R - 0.1, H + low],
      [R - 0.1, H + 0.01],
    ],
    n,
    { mat: W.band, smooth: true },
  );
  const sides = near ? 12 : 8;
  for (let i = 0; i < sides; i++) {
    const a0 = (TAU * i) / sides;
    const a1 = (TAU * (i + 1)) / sides;
    b.tint(1);
    const v = [P(a0, R, H + low), P(a1, R, H + low), P(a1, R, H + low + hi), P(a0, R, H + low + hi)].map(
      (q) => b.vert(q),
    );
    b.face(v, W.clear, false);
    addTube(b, [P(a0, R + 0.01, H + low), P(a0, R + 0.01, H + low + hi)], 0.034, near ? 6 : 4, {
      mat: W.iron,
    });
    for (const k of near ? [1 / 3, 2 / 3] : [0.5])
      addTube(b, [P(a0, R + 0.01, H + low + hi * k), P(a1, R + 0.01, H + low + hi * k)], 0.018, 4, {
        mat: W.iron,
      });
  }
  const zr = H + low + hi;
  const roof: Vec2[] = [
    [R - 0.1, zr],
    [R + 0.34, zr - 0.05],
    [R + 0.36, zr + 0.04],
    [R + 0.1, zr + 0.2],
    [R * 0.62, zr + R * 0.5],
    [R * 0.24, zr + R * 0.74],
    [R * 0.17, zr + R * 0.8],
    [R * 0.17, zr + R * 0.96],
    [0, zr + R],
  ];
  b.tint(1);
  addLathe(b, roof, n, { mat: W.band, smooth: true });
  if (near)
    for (let i = 0; i < 12; i++) {
      const a = (TAU * i) / 12;
      b.tint(0.8);
      addTube(
        b,
        roof.slice(3, 6).map(([q, z]) => P(a, q + 0.01, z + 0.012)),
        0.02,
        4,
        { mat: W.band },
      );
    }
  const ball = zr + R + 0.13;
  b.tint(1);
  addLathe(b, arc(0, ball, 0.17, -Math.PI / 2, Math.PI / 2, 8) as Vec2[], near ? 14 : 8, {
    mat: W.brass,
    smooth: true,
  });
  addTube(
    b,
    [
      [0, 0, ball],
      [0, 0, ball + 1.15],
    ],
    0.016,
    4,
    { mat: W.iron },
  );
  // the optic inside
  const s = b.vertexCount;
  addDrum(b, [0, 0, 0], R * 0.3, R * 0.26, 0.35, 12, { mat: W.iron });
  const c = b.vertexCount;
  addOptic(b, {
    radius: R * 0.56,
    height: hi * 0.8,
    slots: {
      brass: W.brass,
      iron: W.iron,
      lens: W.lens,
      bulb: o.lamp ? W.lamp : W.bulb,
      wood: W.iron,
      paint: W.iron,
    },
    detail: 1,
  });
  offset(b, c, [0, 0, 0.35]);
  offset(b, s, [0, 0, H]);
  b.tint(1);
  return b;
}

/** The porch before the tower's foot, a dark way in and steps; the leaf of the door is a prop of its own. */
function porch(b: Shape, o: TowerOptions, t: ReturnType<typeof towerParts>, rng: Rng): void {
  const { y, w, h, z } = t.porch;
  const near = o.detail === 0;
  const side = w / 2 + 0.36;
  const back = -o.radius + 0.35;
  const top = z + h + 0.3;
  const weather = 1 - 0.08 * o.age;
  // two cheeks and a lintel round the opening
  for (const s of [-1, 1]) {
    b.tint(weather);
    addBox(b, [s < 0 ? -side : w / 2, y, z - 0.6], [s < 0 ? -w / 2 : side, back, top], { mat: W.white });
  }
  addBox(b, [-w / 2, y, z + h], [w / 2, back, top], { mat: W.white });
  // inside: dark, a warm glimmer where a lamp burns
  b.tint(0.55);
  addBox(b, [-w / 2, y + 0.75, z], [w / 2, y + 0.8, z + h], { mat: o.lit ? W.pane : W.black });
  b.tint(0.5);
  addBox(b, [-w / 2, y - 0.02, z - 0.6], [w / 2, y + 0.8, z], { mat: W.stone });
  // the frame of the door
  b.tint(1);
  for (const s of [-1, 1])
    addBevelBox(
      b,
      [s * (w / 2 + 0.07) - 0.08, y - 0.05, z],
      [s * (w / 2 + 0.07) + 0.08, y + 0.1, z + h],
      0.012,
      {
        mat: W.band,
      },
    );
  addBevelBox(b, [-w / 2 - 0.2, y - 0.07, z + h], [w / 2 + 0.2, y + 0.1, z + h + 0.17], 0.015, {
    mat: W.band,
  });
  // a small gable roof
  const rise = 0.62;
  b.tint(weather);
  addPanel(
    b,
    [
      [-side, top - 0.01],
      [side, top - 0.01],
      [0, top + rise],
    ],
    y,
    back,
    { mat: W.white },
  );
  const pitch = Math.atan2(rise, side);
  for (const s of [-1, 1]) {
    const c = b.vertexCount;
    const l = Math.hypot(rise, side) + 0.24;
    const boards = near ? 6 : 1;
    for (let i = 0; i < boards; i++) {
      b.tint(rng.range(0.8, 1));
      addBox(
        b,
        [(l * i) / boards - 0.02, y - 0.24, 0.03 * ((boards - i) / boards)],
        [(l * (i + 1)) / boards, back, 0.05 + 0.03 * ((boards - i) / boards)],
        { mat: W.band },
      );
    }
    tipY(b, c, pitch, [0, 0, 0]);
    if (s < 0) b.place(c, [0, 0, 0], 0, [-1, 1, 1]);
    if (s < 0) for (const f of b.faces) if (f[0] >= c) f.reverse();
    offset(b, c, [0, 0, top + rise + 0.02]);
  }
  // steps, and a lamp over the door
  for (let i = 0; i < 2; i++) {
    b.tint(0.92 - 0.06 * i);
    addBevelBox(
      b,
      [-w / 2 - 0.25 - 0.12 * i, y - 0.34 - 0.32 * i, z - 0.8],
      [w / 2 + 0.25 + 0.12 * i, y + 0.02, z - 0.01 - 0.19 * (i + 0) - (i ? 0.01 : 0)],
      0.025,
      { mat: W.stone },
    );
  }
  const lz = z + h + 0.42;
  b.tint(1);
  addTube(
    b,
    [
      [0, y, lz + 0.12],
      [0, y - 0.18, lz + 0.16],
      [0, y - 0.3, lz + 0.06],
    ],
    0.018,
    5,
    { mat: W.iron, smooth: true },
  );
  const c = b.vertexCount;
  addLathe(
    b,
    [
      [0, 0.06],
      [0.05, 0.05],
      [0.17, -0.03],
      [0.16, -0.04],
      [0, -0.02],
    ],
    12,
    { mat: W.band, smooth: true },
  );
  addLathe(b, arc(0, -0.05, 0.06, Math.PI / 2, -Math.PI / 2, 5).reverse() as Vec2[], 8, {
    mat: o.lit ? W.lamp : W.bulb,
    smooth: true,
  });
  offset(b, c, [0, y - 0.3, lz + 0.04]);
}

/** Slots: door, iron. A door of boards; it hangs on the Z axis and reaches along +X, its front to −Y. */
export function buildDoorLeaf(o: { width: number; height: number; window: boolean; seed: number }): Shape {
  const b = new Shape();
  const rng = new Rng(o.seed, 0x646c);
  const n = Math.max(3, Math.round(o.width / 0.17));
  const pane = o.window ? { x0: o.width * 0.32, x1: o.width * 0.68, z0: o.height * 0.66 } : null;
  for (let i = 0; i < n; i++) {
    const x0 = (o.width * i) / n + 0.003;
    const x1 = (o.width * (i + 1)) / n - 0.003;
    b.tint(rng.range(0.84, 1));
    const cut = pane && x1 > pane.x0 && x0 < pane.x1;
    addBevelBox(b, [x0, -0.02, 0.01], [x1, 0.02, cut ? pane.z0 : o.height - 0.01], 0.006, { mat: 0 });
    if (cut) addBevelBox(b, [x0, -0.02, pane.z0 + 0.36], [x1, 0.02, o.height - 0.01], 0.006, { mat: 0 });
  }
  if (pane) {
    b.tint(0.9);
    addBox(b, [pane.x0 - 0.08, -0.008, pane.z0 - 0.02], [pane.x1 + 0.08, 0.008, pane.z0 + 0.38], { mat: 2 });
  }
  for (const z of [o.height * 0.16, o.height * 0.56, o.height * 0.88])
    for (const y of [-0.03, 0.03]) {
      b.tint(0.8);
      if (y > 0) addBox(b, [0.04, 0.02, z - 0.05], [o.width - 0.04, 0.05, z + 0.05], { mat: 0 });
      b.tint(1);
      if (y < 0)
        addPanel(
          b,
          [
            [0, z - 0.03],
            [o.width * 0.62, z - 0.018],
            [o.width * 0.72, z],
            [o.width * 0.62, z + 0.018],
            [0, z + 0.03],
          ],
          -0.031,
          -0.019,
          { mat: 1 },
        );
    }
  // a ring to pull it by
  const c = b.vertexCount;
  b.tint(1);
  addTube(
    b,
    arc(0, -0.045, 0.045, 0, TAU, 10)
      .slice(0, 10)
      .map(([x, z]): Vec3 => [x, 0, z]),
    0.009,
    5,
    { mat: 1, cyclic: true, smooth: true },
  );
  offset(b, c, [o.width - 0.12, -0.045, o.height * 0.5]);
  addDrum(b, [o.width - 0.12, 0, o.height * 0.5 - 0.02], 0.028, 0.028, 0.04, 8, { mat: 1 });
  b.tint(1);
  return b;
}

/**
 * Slots: beam. A shaft of light along −Y from the origin (the lamp), its far end wider and fading out;
 * turned about Z it sweeps.
 */
export function buildLightBeam(o: { length: number; spread: number; start: number; both: boolean }): Shape {
  const b = new Shape();
  const half = Math.tan((o.spread * Math.PI) / 360);
  const n = 16;
  const m = 10;
  for (const dir of o.both ? [-1, 1] : [-1])
    // shells inside each other: brightest along the middle, no edge
    for (let q = 0; q < 9; q++) {
      const size = 1 - q * 0.108;
      const strength = 0.1 + 0.05 * q;
      const rings: number[][] = [];
      for (let j = 0; j <= m; j++) {
        const t = (j / m) ** 1.6;
        const r = (o.start + half * o.length * t) * size;
        b.fade(strength * (1 - smoothstep(0, 1, t)) ** 1.4);
        b.tint(1);
        rings.push(
          Array.from({ length: n }, (_, i) => {
            const a = (TAU * i) / n;
            return b.vert([Math.cos(a) * r, dir * (o.start * 0.5 + o.length * t), Math.sin(a) * r]);
          }),
        );
      }
      for (let j = 0; j < m; j++)
        for (let i = 0; i < n; i++) {
          const k = (i + 1) % n;
          b.face([rings[j][i], rings[j][k], rings[j + 1][k], rings[j + 1][i]], 0, true);
        }
    }
  return b.fade(1);
}

// ---------------------------------------------------------------- pier and quay

/**
 * Slots: plank, timber, iron, rope, lamp, bulb. A wooden pier from the shore at the origin out to −Y, its
 * deck at z = 0: posts with crossed braces, a railing on one side, bollards, a ladder, lamps.
 */
export function buildPier(o: {
  length: number;
  width: number;
  depth: number;
  rail: 'NONE' | 'LEFT' | 'RIGHT' | 'BOTH';
  lamps: number;
  head: number;
  lit: boolean;
  age: number;
  seed: number;
}): Shape {
  const b = new Shape();
  const rng = new Rng(o.seed, 0x7069);
  const w = o.width / 2;
  const L = o.length;
  /** Half width along the pier: its head is broader. */
  const wide = (y: number): number => (o.head > 0 && -y > L - o.head ? w + o.head * 0.28 : w);
  // boards across, some of them short, bent or lighter
  const n = Math.round(L / 0.21);
  for (let i = 0; i < n; i++) {
    const y = -(i + 0.5) * (L / n);
    const half = wide(y);
    const worn = rng.chance(0.12 * o.age + 0.03);
    b.tint(rng.range(0.68, 1) * (worn ? 0.82 : 1));
    const c = b.vertexCount;
    addBevelBox(
      b,
      [-half - rng.range(0, 0.06), -L / n / 2 + 0.008, -0.055],
      [half + rng.range(0, 0.06), L / n / 2 - 0.008, rng.range(-0.004, 0.005)],
      0.008,
      { mat: 0 },
    );
    b.place(c, [0, y, 0], rng.spread(0.012 * o.age));
  }
  for (const x of [-w + 0.2, 0, w - 0.2]) box(b, [x - 0.07, -L, -0.27], [x + 0.07, 0.15, -0.056], 1, 0.62);
  // posts in pairs, a beam over each pair, braces between
  const pairs = Math.max(2, Math.round(L / 2.6) + 1);
  const ys: number[] = [];
  for (let i = 0; i < pairs; i++) ys.push(-0.45 - ((L - 0.75) * i) / (pairs - 1));
  const tall = (x: number, i: number): boolean =>
    (o.rail === 'BOTH' || (o.rail === 'LEFT' ? x < 0 : o.rail === 'RIGHT' && x > 0)) && i >= 0;
  ys.forEach((y, i) => {
    const half = wide(y);
    b.tint(0.6);
    addBox(b, [-half - 0.12, y - 0.09, -0.45], [half + 0.12, y + 0.09, -0.27], { mat: 1 });
    for (const s of [-1, 1]) {
      const x = s * (half + 0.1);
      const high = tall(s, i) ? 1.12 : i % 2 ? 0.05 : 0.42;
      const c = b.vertexCount;
      b.tint(rng.range(0.82, 1));
      addTube(
        b,
        [
          [x + rng.spread(0.05), y, -o.depth],
          [x, y, -0.4],
          [x + rng.spread(0.015), y, high],
        ],
        (k) => (k === 0 ? 0.13 : 0.115),
        8,
        { mat: 1, smooth: true },
      );
      // green and dark where the tide reaches
      b.paint(c, (p) => {
        const wet = 1 - smoothstep(-1.4, -0.7, p[2]);
        return [1 - 0.55 * wet, 1 - 0.42 * wet, 1 - 0.5 * wet];
      });
    }
    if (i % 2 === 0) {
      b.tint(0.55);
      addBeam(b, [-half, y + 0.02, -1.5], [half, y + 0.02, -0.5], 0.05, 0.14, { mat: 1 });
      addBeam(b, [half, y - 0.05, -1.5], [-half, y - 0.05, -0.5], 0.05, 0.14, { mat: 1 });
    }
  });
  // railing
  for (const s of [-1, 1]) {
    if (!tall(s, 0)) continue;
    for (let i = 0; i + 1 < ys.length; i++) {
      const [x0, x1] = [s * (wide(ys[i]) + 0.1), s * (wide(ys[i + 1]) + 0.1)];
      for (const z of [0.55, 1.03]) {
        b.tint(rng.range(0.82, 1));
        addBeam(
          b,
          [x0, ys[i] + 0.08, z + rng.spread(0.015)],
          [x1, ys[i + 1] - 0.08, z + rng.spread(0.015)],
          0.06,
          0.12,
          { mat: 0 },
        );
      }
    }
  }
  // bollards with turns of rope along the free side
  const free = o.rail === 'RIGHT' ? -1 : 1;
  for (let i = 1; i < ys.length; i += 2) {
    if (o.rail === 'BOTH') break;
    const y = ys[i] + 0.7;
    const x = free * (wide(y) - 0.2);
    b.tint(1);
    addLathe(
      b,
      [
        [0.13, 0],
        [0.09, 0.06],
        [0.08, 0.24],
        [0.13, 0.3],
        [0.12, 0.36],
        [0, 0.38],
      ],
      12,
      { mat: 2, smooth: true },
    );
    const c = b.vertexCount - (5 * 12 + 1);
    for (let k = 0; k < 3; k++)
      addTube(
        b,
        arc(0, 0, 0.1 + 0.006 * k, 0, TAU, 12)
          .slice(0, 12)
          .map(([u, v]): Vec3 => [u, v, 0.09 + 0.035 * k]),
        0.02,
        5,
        { mat: 3, cyclic: true, smooth: true },
      );
    offset(b, c, [x, y, 0]);
  }
  // a ladder down to the water at the head
  const lx = free * (wide(-L + 1) + 0.1);
  for (const d of [-0.2, 0.2]) {
    b.tint(0.9);
    addTube(
      b,
      [
        [lx, -L + 1.4 + d, -o.depth * 0.72],
        [lx, -L + 1.4 + d, 0.55],
        [lx - free * 0.18, -L + 1.4 + d, 0.72],
      ],
      0.025,
      6,
      { mat: 2, smooth: true },
    );
  }
  for (let z = -0.25; z > -o.depth * 0.7; z -= 0.3)
    addTube(
      b,
      [
        [lx, -L + 1.2, z],
        [lx, -L + 1.6, z],
      ],
      0.018,
      5,
      { mat: 2 },
    );
  // lamps on tall posts
  for (let i = 0; i < o.lamps; i++) {
    const at = lampPlace(o, i);
    b.tint(0.95);
    addTube(
      b,
      [
        [at[0], at[1], -0.3],
        [at[0], at[1], 2.75],
      ],
      0.06,
      10,
      { mat: 1, smooth: true },
    );
    const inward = -Math.sign(at[0]);
    addTube(
      b,
      [
        [at[0], at[1], 2.62],
        [at[0] + inward * 0.3, at[1], 2.72],
        [at[0] + inward * 0.42, at[1], 2.6],
      ],
      0.018,
      5,
      { mat: 2, smooth: true },
    );
    const c = b.vertexCount;
    addLathe(
      b,
      [
        [0, 0.08],
        [0.022, 0.077],
        [0.042, 0.064],
        [0.1, 0.028],
        [0.168, -0.018],
        [0.172, -0.026],
        [0.164, -0.028],
        [0, -0.01],
      ],
      28,
      { mat: 2, smooth: true },
    );
    addLathe(
      b,
      [
        [0.05, -0.01],
        [0.068, -0.04],
        [0.075, -0.075],
        [0.068, -0.11],
        [0.045, -0.138],
        [0.018, -0.149],
        [0, -0.15],
      ],
      20,
      { mat: o.lit ? 4 : 5, smooth: true },
    );
    offset(b, c, [at[0] + inward * 0.42, at[1], 2.52]);
  }
  b.tint(1);
  return b;
}

/** Foot of a lamp post of a pier; its light hangs 0.42 m inwards at 2.42 m. */
export function lampPlace(
  o: { length: number; width: number; rail: string; lamps: number },
  i: number,
): Vec3 {
  const s = o.rail === 'RIGHT' ? 1 : -1;
  return [s * (o.width / 2 - 0.02), -o.length * ((i + 0.62) / Math.max(1, o.lamps)), 0];
}

// ---------------------------------------------------------------- boats

const BOAT_SLOTS = [
  'paint',
  'white',
  'wood',
  'plank',
  'iron',
  'band',
  'rope',
  'red_lamp',
  'net',
  'brass',
  'oilskin',
  'bulb',
] as const satisfies readonly SetToken[];
const F = Object.fromEntries(BOAT_SLOTS.map((t, i) => [t, i])) as Record<(typeof BOAT_SLOTS)[number], number>;

/** Lines of the fishing boat: its floor, seats and helm, for `length`. The keel lies at z = 0. */
export function fishingBoatParts(o: { length: number }): {
  water: number;
  deck: number;
  half: number;
  wheel: Vec3;
  /** The middle of the wheel. */
  hub: Vec3;
  bench: Vec3;
  lantern: Vec3;
} {
  const L = o.length;
  const deck = 0.52;
  return {
    water: 0.5,
    deck,
    half: L * 0.185,
    wheel: [0, -L * 0.02, deck + 0.86],
    hub: [0, -L * 0.02, deck + 0.7],
    bench: [0, L * 0.22, deck + 0.43],
    lantern: [0, L * 0.455, deck + 2.35],
  };
}

/** A wheel with eight spokes upright across Y, its middle at `at`; `r` is the radius of its rim. */
function addShipWheel(b: Shape, r: number, at: Readonly<Vec3>, m: { wood: number; brass: number }): void {
  const c = b.vertexCount;
  b.tint(1);
  addTube(
    b,
    arc(0, 0, r, 0, TAU, 20)
      .slice(0, 20)
      .map(([x, z]): Vec3 => [x, 0, z]),
    0.021,
    6,
    { mat: m.wood, cyclic: true, smooth: true },
  );
  for (let i = 0; i < 8; i++) {
    const a = (TAU * i) / 8;
    addTube(
      b,
      [
        [Math.cos(a) * 0.04, 0, Math.sin(a) * 0.04],
        [Math.cos(a) * (r + 0.1), 0, Math.sin(a) * (r + 0.1)],
      ],
      (k) => (k ? 0.017 : 0.012),
      6,
      { mat: m.wood, smooth: true },
    );
  }
  const hub = b.vertexCount;
  addDrum(b, [0, 0, -0.05], 0.055, 0.045, 0.1, 10, { mat: m.brass, chamfer: 0.01 });
  tipX(b, hub, Math.PI / 2, [0, 0, 0]);
  offset(b, c, [...at]);
}

/** Slots: wood, brass. The wheel of a boat alone, round its origin; it turns about Y. */
export function buildShipWheel(o: { radius: number }): Shape {
  const b = new Shape();
  addShipWheel(b, o.radius, [0, 0, 0], { wood: 0, brass: 1 });
  return b;
}

/**
 * Slots: BOAT_SLOTS. An open fishing boat along Y, its bow to −Y: a foredeck, a wheel on its stand, a
 * bench behind it, a pole with a red lantern at the stern, nets and pots.
 */
export function buildFishingBoat(o: {
  length: number;
  load: boolean;
  lit: boolean;
  wheel?: boolean;
  seed: number;
}): Shape {
  const b = new Shape();
  const rng = new Rng(o.seed, 0x6662);
  const p = fishingBoatParts(o);
  const L = o.length;
  const n = 16;
  const rows = 7;
  const sheer = (t: number): number => 0.98 + 0.62 * (1 - t) ** 2.6 + 0.16 * smoothstep(0.7, 1, t);
  const breadth = (t: number): number =>
    p.half *
    Math.sin(Math.PI * Math.min(1, 0.0015 + t * 0.6185)) ** 0.62 *
    (1 - 0.16 * smoothstep(0.7, 1, t));
  /** A section from keel to rail on one side: k 0 … rows. */
  const point = (t: number, k: number, inset: number): Vec3 => {
    const u = k / rows;
    const top = sheer(t);
    const keel = 0.02 + 0.55 * Math.max(0, 1 - t / 0.14) ** 2.2 + 0.06 * smoothstep(0.8, 1, t);
    // a round bilge, flaring towards the bow
    const x = breadth(t) * (0.12 + 0.88 * u ** (0.42 + 0.35 * (1 - t))) - inset;
    const rake = -0.55 * u * (1 - t) ** 5;
    return [Math.max(u > 0 ? 0.015 : 0.03, x), -L / 2 + L * t + rake, keel + (top - keel) * u ** 1.35];
  };
  for (const s of [-1, 1])
    for (const inset of [0, 0.045])
      for (let i = 0; i < n; i++)
        for (let k = 0; k < rows; k++) {
          const q = [
            point(i / n, k, inset),
            point((i + 1) / n, k, inset),
            point((i + 1) / n, k + 1, inset),
            point(i / n, k + 1, inset),
          ].map(([x, y, z]): Vec3 => [s * x, y, z]);
          const mat = inset ? F.wood : k === rows - 1 ? F.white : k < 2 ? F.band : F.paint;
          b.tint((inset ? 0.72 : 0.9 + 0.1 * (k % 2)) * rng.range(0.95, 1));
          const v = q.map((c) => b.vert(c));
          b.face(s > 0 !== inset > 0 ? v : v.reverse(), mat, false);
        }
  // the transom, the stem and keel, the rail
  const st = Array.from({ length: rows + 1 }, (_, k) => point(1, k, 0));
  b.tint(0.95);
  addPanel(
    b,
    [...st.map(([x, , z]): Vec2 => [x, z]), ...[...st].reverse().map(([x, , z]): Vec2 => [-x, z])],
    L / 2 - 0.05,
    L / 2 + 0.015,
    { mat: F.paint },
  );
  b.tint(0.9);
  addTube(
    b,
    [
      ...Array.from({ length: rows + 1 }, (_, k): Vec3 => {
        const q = point(0, rows - k, 0);
        return [0, q[1] - 0.02, q[2] + (k === 0 ? 0.12 : 0)];
      }),
      [0, -L * 0.25, 0.0],
      [0, L / 2, 0.0],
    ],
    0.05,
    6,
    { mat: F.wood, smooth: true },
  );
  for (const s of [-1, 1]) {
    b.tint(1);
    addTube(
      b,
      Array.from({ length: n + 1 }, (_, i): Vec3 => {
        const q = point(i / n, rows, 0);
        return [s * q[0], q[1], q[2] + 0.01];
      }),
      0.045,
      6,
      { mat: F.wood, smooth: true },
    );
    // the rubbing strake and ribs inside
    addTube(
      b,
      Array.from({ length: n + 1 }, (_, i): Vec3 => {
        const q = point(i / n, rows - 1.05, -0.02);
        return [s * q[0], q[1], q[2]];
      }),
      0.028,
      5,
      { mat: F.wood, smooth: true },
    );
    for (let i = 4; i < n; i += 2) {
      b.tint(0.66);
      addTube(
        b,
        Array.from({ length: 4 }, (_, k): Vec3 => {
          const q = point((i + 0.5) / n, rows - 1.4 * k - 0.1, 0.055);
          return [s * q[0], q[1], q[2]];
        }),
        0.024,
        4,
        { mat: F.wood },
      );
    }
  }
  /** Inner half width at a height. */
  const inner = (y: number, z: number): number => {
    const t = clampNum((y + L / 2) / L, 0, 1);
    for (let k = rows * 2; k >= 0; k--) if (point(t, k / 2, 0.05)[2] <= z) return point(t, k / 2, 0.05)[0];
    return 0.02;
  };
  // the floor of boards along the boat
  const boards = 9;
  for (let i = 0; i < boards; i++) {
    const y0 = -L * 0.3 + (i * (L * 0.78)) / boards;
    const y1 = y0 + (L * 0.78) / boards - 0.01;
    const w = Math.min(inner(y0, p.deck), inner(y1, p.deck));
    b.tint(rng.range(0.7, 0.95));
    addBox(b, [-w, y0, p.deck - 0.04], [w, y1, p.deck], { mat: F.plank });
  }
  // the foredeck with its hatch and a coil of rope
  const fz = 1.0;
  const f0 = -L * 0.27;
  for (let i = 0; i < 7; i++) {
    const y1 = f0 - (i * L * 0.2) / 7;
    const y0 = y1 - (L * 0.2) / 7 + 0.008;
    const w = Math.min(inner(y0, fz), inner(y1, fz));
    b.tint(rng.range(0.82, 1));
    addBox(b, [-w, y0, fz - 0.04], [w, y1, fz], { mat: F.plank });
  }
  b.tint(0.8);
  addBox(b, [-inner(f0, 0.8), f0 - 0.02, p.deck - 0.02], [inner(f0, 0.8), f0 + 0.02, fz - 0.004], {
    mat: F.white,
  });
  for (let k = 0; k < 4; k++)
    addTube(
      b,
      arc(0, 0, 0.2 - 0.035 * (k % 2), 0, TAU, 14)
        .slice(0, 14)
        .map(([u, v]): Vec3 => [u, f0 - 0.42 + v, fz + 0.025 + 0.035 * k]),
      0.022,
      5,
      { mat: F.rope, cyclic: true, smooth: true },
    );
  // the stand with the wheel; who steers stands or sits behind it and looks to the bow
  const [, wy, wz] = p.wheel;
  b.tint(1);
  addPanel(
    b,
    [
      [-0.3, p.deck],
      [0.3, p.deck],
      [0.24, wz + 0.02],
      [-0.24, wz + 0.02],
    ],
    wy - 0.36,
    wy - 0.1,
    { mat: F.white },
  );
  b.tint(0.9);
  addBevelBox(b, [-0.29, wy - 0.41, wz + 0.02], [0.29, wy - 0.06, wz + 0.06], 0.012, { mat: F.wood });
  if (o.wheel ?? true) addShipWheel(b, 0.27, p.hub, F);
  // the bench, and a second seat before the stern
  const seat = (y: number, z: number, d: number): void => {
    const w = inner(y, z) * 0.96;
    b.tint(rng.range(0.9, 1));
    addBevelBox(b, [-w, y - d, z - 0.05], [w, y + d, z], 0.012, { mat: F.wood });
    for (const x of [-w * 0.55, w * 0.55]) {
      b.tint(0.75);
      addBox(b, [x - 0.03, y - d * 0.7, p.deck], [x + 0.03, y + d * 0.7, z - 0.05], { mat: F.wood });
    }
  };
  seat(p.bench[1], p.bench[2], 0.19);
  seat(L * 0.43, p.bench[2] + 0.05, 0.2);
  // the pole and its lantern
  const [, ly, lz] = p.lantern;
  b.tint(0.95);
  addTube(
    b,
    [
      [0, ly, p.deck],
      [0, ly, lz + 0.18],
    ],
    0.038,
    7,
    { mat: F.wood, smooth: true },
  );
  addTube(
    b,
    [
      [0, ly, lz + 0.12],
      [0, ly - 0.16, lz + 0.2],
      [0, ly - 0.28, lz + 0.14],
    ],
    0.014,
    5,
    { mat: F.iron, smooth: true },
  );
  const q = b.vertexCount;
  b.tint(1);
  addLathe(
    b,
    [
      [0, 0.17],
      [0.022, 0.166],
      [0.035, 0.155],
      [0.098, 0.103],
      [0.102, 0.096],
      [0.1, 0.085],
      [0.06, 0.085],
    ],
    24,
    { mat: F.iron, smooth: true },
  );
  addLathe(
    b,
    [
      [0.055, -0.09],
      [0.071, -0.06],
      [0.081, -0.02],
      [0.082, 0.02],
      [0.074, 0.058],
      [0.06, 0.085],
    ],
    24,
    { mat: o.lit ? F.red_lamp : F.band, smooth: true },
  );
  addDrum(b, [0, 0, -0.13], 0.075, 0.065, 0.045, 24, { mat: F.iron });
  for (let i = 0; i < 4; i++) {
    const a = (TAU * i) / 4;
    addTube(
      b,
      [
        [Math.cos(a) * 0.066, Math.sin(a) * 0.066, -0.09],
        [Math.cos(a) * 0.084, Math.sin(a) * 0.084, -0.045],
        [Math.cos(a) * 0.091, Math.sin(a) * 0.091, 0],
        [Math.cos(a) * 0.087, Math.sin(a) * 0.087, 0.045],
        [Math.cos(a) * 0.074, Math.sin(a) * 0.074, 0.09],
      ],
      0.005,
      6,
      { mat: F.iron, smooth: true, up: [-Math.sin(a), Math.cos(a), 0] },
    );
  }
  offset(b, q, [0, ly - 0.28, lz - 0.04]);
  if (o.load) {
    // a heap of nets with floats, a box, fenders over the side
    const heap = b.vertexCount;
    b.tint(1);
    addLathe(
      b,
      [
        [0.42, 0],
        [0.4, 0.1],
        [0.27, 0.22],
        [0.1, 0.27],
        [0, 0.27],
      ],
      14,
      { mat: F.net, smooth: false },
    );
    b.paint(heap, () => rng.range(0.62, 1));
    b.move(heap, [1, 0, 0, 0, 0, 0.7, 0, 0, 0, 0, 1, 0, -inner(-L * 0.12, 0.7) * 0.32, -L * 0.12, p.deck, 1]);
    for (let i = 0; i < 6; i++) {
      const a = rng.range(0, TAU);
      b.tint(1);
      const d = b.vertexCount;
      addLathe(b, arc(0, 0, 0.055, -Math.PI / 2, Math.PI / 2, 5) as Vec2[], 8, {
        mat: F.oilskin,
        smooth: true,
      });
      offset(b, d, [
        -inner(-L * 0.12, 0.7) * 0.32 + Math.cos(a) * 0.24,
        -L * 0.12 + Math.sin(a) * 0.2,
        p.deck + 0.17,
      ]);
    }
  }
  for (const s of [-1, 1])
    for (const t of [0.42, 0.72]) {
      const [x, y, z] = point(t, rows, 0);
      b.tint(1);
      const d = b.vertexCount;
      addLathe(
        b,
        [
          [0, -0.17],
          [0.06, -0.14],
          [0.075, 0],
          [0.05, 0.13],
          [0.015, 0.18],
          [0, 0.18],
        ],
        10,
        { mat: F.oilskin, smooth: true },
      );
      offset(b, d, [s * (x + 0.05), y, z - 0.36]);
      addTube(
        b,
        [
          [s * (x + 0.05), y, z - 0.2],
          [s * (x + 0.02), y, z + 0.05],
        ],
        0.009,
        4,
        { mat: F.rope },
      );
    }
  b.tint(1);
  return b;
}

// ---------------------------------------------------------------- small things

/** Slots: oilskin, white, iron, red_lamp. A buoy that floats: its water line is at z = 0. */
export function buildBuoy(o: { size: number; lit: boolean }): Shape {
  const b = new Shape();
  const s = o.size;
  b.tint(1);
  addLathe(
    b,
    [
      [0, -0.4 * s],
      [0.4 * s, -0.3 * s],
      [0.5 * s, 0],
      [0.46 * s, 0.24 * s],
      [0.34 * s, 0.3 * s],
    ],
    18,
    { mat: 0, smooth: true },
  );
  addLathe(
    b,
    [
      [0.34 * s, 0.3 * s],
      [0.16 * s, 0.95 * s],
      [0.12 * s, 1.0 * s],
      [0, 1.0 * s],
    ],
    12,
    { mat: 1, smooth: true },
  );
  for (let i = 0; i < 3; i++) {
    const a = (TAU * i) / 3;
    addTube(
      b,
      [
        [Math.cos(a) * 0.4 * s, Math.sin(a) * 0.4 * s, 0.26 * s],
        [Math.cos(a) * 0.16 * s, Math.sin(a) * 0.16 * s, 1.2 * s],
      ],
      0.022 * s,
      5,
      { mat: 2 },
    );
  }
  addDrum(b, [0, 0, 1.18 * s], 0.18 * s, 0.18 * s, 0.05 * s, 12, { mat: 2 });
  addLathe(
    b,
    [
      [0.1 * s, 1.23 * s],
      [0.11 * s, 1.34 * s],
      [0.06 * s, 1.42 * s],
      [0, 1.43 * s],
    ],
    10,
    { mat: o.lit ? 3 : 0, smooth: true },
  );
  return b;
}

/** Slots: timber, net, rope. Lobster pots of hoops and net, stacked. */
export function buildPots(o: { count: number; seed: number }): Shape {
  const b = new Shape();
  const rng = new Rng(o.seed, 0x706f);
  const [l, r] = [0.42, 0.27];
  for (let i = 0; i < o.count; i++) {
    const layer = i < 3 ? 0 : i < 5 ? 1 : 2;
    const at = i < 3 ? i - 1 : i < 5 ? i - 3.5 : 0;
    const c = b.vertexCount;
    b.tint(rng.range(0.85, 1));
    addBox(b, [-l, -r, 0], [l, r, 0.035], { mat: 0 });
    for (const x of [-l, 0, l])
      addTube(
        b,
        arc(0, 0.03, r, 0, Math.PI, 8).map(([y, z]): Vec3 => [x, y, z]),
        0.016,
        5,
        { mat: 0, smooth: true },
      );
    for (let k = 0; k <= 6; k++) {
      const a = (Math.PI * k) / 6;
      addTube(
        b,
        [
          [-l, Math.cos(a) * r, 0.03 + Math.sin(a) * r],
          [l, Math.cos(a) * r, 0.03 + Math.sin(a) * r],
        ],
        0.011,
        4,
        { mat: 0 },
      );
    }
    b.tint(0.7);
    const v: number[][] = [-l + 0.01, l - 0.01].map((x) =>
      arc(0, 0.03, r * 0.94, 0, Math.PI, 8).map(([y, z]) => b.vert([x, y, z])),
    );
    for (let k = 0; k < 8; k++)
      if (k % 2 === 0) b.face([v[0][k], v[0][k + 1], v[1][k + 1], v[1][k]], 1, false);
    b.place(c, [rng.spread(0.04), at * (2 * r + 0.05), layer * 0.31], rng.spread(0.08));
  }
  b.tint(1);
  return b;
}

/** Slots: net, oilskin, timber. Nets hung over a rail to dry, along X. */
export function buildNetRack(o: { width: number; seed: number }): Shape {
  const b = new Shape();
  const rng = new Rng(o.seed, 0x6e72);
  const w = o.width / 2;
  const h = 1.75;
  for (const x of [-w, w]) {
    b.tint(rng.range(0.85, 1));
    for (const y of [-0.42, 0.42])
      addTube(
        b,
        [
          [x, y, 0],
          [x, -y * 0.08, h + 0.1],
        ],
        0.04,
        6,
        { mat: 2 },
      );
  }
  addTube(
    b,
    [
      [-w - 0.2, 0, h],
      [w + 0.2, 0, h],
    ],
    0.045,
    7,
    { mat: 2, smooth: true },
  );
  // the net in swags on both sides, drawn as cords
  const n = Math.round(o.width * 5);
  const m = 7;
  for (const s of [-1, 1]) {
    const P = (i: number, j: number): Vec3 => {
      const u = i / n;
      const sag = 0.16 * Math.sin(u * Math.PI * 4 + s) + 0.09 * Math.sin(u * 23 + s * 2);
      const drop = (1.05 + sag) * (j / m);
      return [-w + 0.12 + (2 * w - 0.24) * u, s * (0.05 + 0.1 * Math.sin((j / m) * 2.4)), h + 0.03 - drop];
    };
    b.tint(0.9);
    for (let i = 0; i <= n; i++)
      for (let j = 0; j < m; j++)
        for (const d of [-1, 1]) {
          if (i + d < 0 || i + d > n) continue;
          if ((i + j) % 2) continue;
          const [p, q] = [P(i, j), P(i + d, j + 1)];
          const k = 0.008;
          const v = [
            [p[0] - k, p[1], p[2]],
            [p[0] + k, p[1], p[2]],
            [q[0] + k, q[1], q[2]],
            [q[0] - k, q[1], q[2]],
          ].map((c) => b.vert(c as Vec3));
          b.face(v, 0, false);
        }
    for (let i = 0; i <= n; i += 3) {
      const c = b.vertexCount;
      b.tint(1);
      addLathe(b, arc(0, 0, 0.05, -Math.PI / 2, Math.PI / 2, 4) as Vec2[], 7, { mat: 1, smooth: true });
      offset(b, c, P(i, m));
    }
  }
  b.tint(1);
  return b;
}

/** Slots: cut, seed. A bleached trunk with its roots, washed ashore, along X. */
export function buildDriftwood(o: { length: number; seed: number }): Shape {
  const b = new Shape();
  const rng = new Rng(o.seed, 0x6477);
  const L = o.length;
  const r = L * 0.062;
  const branch = (from: Vec3, dir: Vec3, len: number, thick: number, depth: number): void => {
    const pts: Vec3[] = [from];
    let d = dir;
    const n = depth === 0 ? 8 : 5;
    for (let i = 1; i <= n; i++) {
      const p = pts[i - 1];
      d = [d[0] + rng.spread(0.16), d[1] + rng.spread(0.2), d[2] + rng.spread(0.12)];
      const l = Math.hypot(...d);
      pts.push([p[0] + (d[0] / l) * (len / n), p[1] + (d[1] / l) * (len / n), p[2] + (d[2] / l) * (len / n)]);
    }
    const c = b.vertexCount;
    b.tint(1);
    addTube(b, pts, (i) => thick * (1 - 0.82 * (i / n)) * rng.range(0.88, 1.1), depth === 0 ? 9 : 6, {
      mat: 0,
      smooth: true,
    });
    b.paint(c, () => rng.range(0.74, 1));
    if (depth < 2)
      for (let k = 0; k < (depth === 0 ? 4 : 1); k++) {
        const i = depth === 0 ? 2 + k : 2;
        const a = rng.range(-0.5, 0.5) + (k % 2 ? Math.PI : 0);
        branch(
          pts[i],
          [0.7, Math.cos(a) * 0.8, 0.35 + rng.range(0, 0.5)],
          len * rng.range(0.26, 0.42),
          thick * 0.42,
          depth + 1,
        );
      }
  };
  branch([-L / 2, 0, r * 0.95], [1, 0.05, 0.03], L, r, 0);
  for (let k = 0; k < 6; k++) {
    const a = (TAU * k) / 6 + rng.spread(0.3);
    branch(
      [-L / 2 + r * 0.6, Math.cos(a) * r * 0.4, r + Math.sin(a) * r * 0.4],
      [-0.55, Math.cos(a), Math.sin(a) * 0.9 + 0.2],
      L * rng.range(0.1, 0.18),
      r * 0.45,
      2,
    );
  }
  // it lies: nothing below the sand by more than a hand
  const P = b.positions;
  for (let i = 2; i < P.length; i += 3) if (P[i] < -0.05) P[i] = -0.05;
  b.ground(0, 0.7, -0.05, r * 1.6);
  b.tint(1);
  return b;
}

/** Slots: cloth, cloth_b, wood. A parasol stuck into the sand. */
export function buildParasol(o: { radius: number; height: number }): Shape {
  const b = new Shape();
  const n = 8;
  b.tint(1);
  addTube(
    b,
    [
      [0, 0, -0.2],
      [0, 0, o.height + 0.08],
    ],
    0.022,
    8,
    { mat: 2, smooth: true },
  );
  const R = o.radius;
  const rise = R * 0.42;
  const P = (i: number, t: number): Vec3 => {
    const a = (TAU * i) / n;
    return [Math.cos(a) * R * t, Math.sin(a) * R * t, o.height - rise * t ** 1.7];
  };
  for (let i = 0; i < n; i++) {
    b.tint(1);
    for (const [t0, t1] of [
      [0, 0.45],
      [0.45, 1],
    ] as const) {
      const pts =
        t0 === 0 ? [P(i, 0), P(i, t1), P(i + 1, t1)] : [P(i, t0), P(i, t1), P(i + 1, t1), P(i + 1, t0)];
      b.face(
        pts.map((p) => b.vert(p)),
        i % 2,
        false,
      );
      b.tint(0.72);
      b.face(pts.map((p) => b.vert([p[0], p[1], p[2] - 0.012])).reverse(), i % 2, false);
      b.tint(1);
    }
    const [p, q] = [P(i, 1), P(i + 1, 1)];
    b.face(
      [p, [p[0], p[1], p[2] - 0.11], [q[0], q[1], q[2] - 0.11], q].map((c) => b.vert(c as Vec3)),
      i % 2,
      false,
    );
    addTube(b, [[0, 0, o.height - 0.34], P(i, 0.52)], 0.007, 3, { mat: 2 });
  }
  return b;
}

/** Slots: sand, cloth. A castle of sand with a flag. */
export function buildSandcastle(o: { size: number; seed: number }): Shape {
  const b = new Shape();
  const rng = new Rng(o.seed, 0x7363);
  const s = o.size;
  const c = b.vertexCount;
  b.tint(1);
  addDrum(b, [0, 0, -0.02], s * 0.62, s * 0.5, s * 0.16, 18, { mat: 0 });
  for (let i = 0; i < 5; i++) {
    const a = (TAU * i) / 4 + 0.7;
    const at: Vec3 = i === 4 ? [0, 0, s * 0.12] : [Math.cos(a) * s * 0.36, Math.sin(a) * s * 0.36, s * 0.1];
    const h = i === 4 ? s * 0.42 : s * 0.26;
    b.tint(rng.range(0.9, 1));
    addDrum(b, at, s * 0.13, s * 0.11, h, 12, { mat: 0 });
    for (let k = 0; k < 6; k++) {
      const q = (TAU * k) / 6;
      const m = b.vertexCount;
      addBox(b, [-s * 0.025, -s * 0.02, 0], [s * 0.025, s * 0.02, s * 0.045], { mat: 0 });
      b.place(
        m,
        [at[0] + Math.cos(q) * s * 0.09, at[1] + Math.sin(q) * s * 0.09, at[2] + h],
        q + Math.PI / 2,
      );
    }
  }
  b.ground(c, 0.8, 0, s * 0.3);
  b.tint(1);
  const z = s * 0.54;
  addTube(
    b,
    [
      [0, 0, z],
      [0, 0, z + s * 0.34],
    ],
    s * 0.008,
    4,
    { mat: 0 },
  );
  b.face([b.vert([0, 0, z + s * 0.34]), b.vert([0, 0, z + s * 0.2]), b.vert([s * 0.2, 0, z + s * 0.27])], 1);
  b.face(
    [
      b.vert([0, 0.002, z + s * 0.2]),
      b.vert([0, 0.002, z + s * 0.34]),
      b.vert([s * 0.2, 0.002, z + s * 0.27]),
    ],
    1,
  );
  return b;
}

/** Slots: stone, stone_b, iron. A quay wall of blocks along X, its top edge at z = 0, its face to −Y. */
export function buildQuay(o: { length: number; depth: number; seed: number }): Shape {
  const b = new Shape();
  const rng = new Rng(o.seed, 0x7177);
  const w = o.length / 2;
  b.tint(0.5);
  addBox(b, [-w, -0.1, -o.depth], [w, 0.5, -0.12], { mat: 1 });
  const rows = Math.max(2, Math.round((o.depth - 0.3) / 0.5));
  for (let j = 0; j < rows; j++) {
    const z1 = -0.3 - (j * (o.depth - 0.3)) / rows;
    const z0 = z1 - (o.depth - 0.3) / rows + 0.02;
    let x = -w - (j % 2) * 0.45;
    while (x < w) {
      const l = rng.range(0.75, 1.3);
      const wet = 1 - 0.5 * smoothstep(-0.9, -1.8, z1);
      b.tint(rng.range(0.72, 1) * wet, rng.range(0.74, 1) * wet, 0.92 * wet);
      const [a, e] = [Math.max(-w, x), Math.min(w, x + l - 0.02)];
      if (e - a > 0.08) addBevelBox(b, [a, -0.1 - rng.range(0.1, 0.16), z0], [e, 0, z1], 0.03, { mat: 0 });
      x += l;
    }
  }
  // the coping
  for (let x = -w; x < w - 0.05; x += 1.2) {
    b.tint(rng.range(0.85, 1));
    addBevelBox(b, [x + 0.008, -0.34, -0.28], [Math.min(w, x + 1.2) - 0.008, 0.62, 0], 0.03, { mat: 0 });
  }
  for (let x = -w + 2.4; x < w - 1; x += 4.8) {
    const c = b.vertexCount;
    b.tint(1);
    addTube(
      b,
      arc(0, -0.13, 0.13, 0, TAU, 14)
        .slice(0, 14)
        .map(([u, v]): Vec3 => [u, 0, v]),
      0.02,
      5,
      { mat: 2, cyclic: true, smooth: true },
    );
    offset(b, c, [x, -0.38, -0.55]);
  }
  b.tint(1);
  return b;
}

/** Slots: iron. A bollard of cast iron. */
export function buildBollard(): Shape {
  const b = new Shape();
  addLathe(
    b,
    [
      [0.24, 0],
      [0.24, 0.05],
      [0.15, 0.1],
      [0.13, 0.36],
      [0.21, 0.44],
      [0.22, 0.52],
      [0.14, 0.58],
      [0, 0.6],
    ],
    18,
    { mat: 0, smooth: true },
  );
  return b;
}

/** Slots: iron, rope. An anchor that leans, its chain beside it. */
export function buildAnchor(o: { height: number }): Shape {
  const b = new Shape();
  const h = o.height;
  b.tint(1);
  addTube(
    b,
    [
      [0, 0, 0.1 * h],
      [0, 0, 0.95 * h],
    ],
    0.045 * h,
    8,
    { mat: 0, smooth: true },
  );
  addTube(
    b,
    [
      [-0.34 * h, 0, 0.8 * h],
      [0.34 * h, 0, 0.8 * h],
    ],
    0.03 * h,
    8,
    { mat: 0, smooth: true },
  );
  addTube(
    b,
    arc(0, 0.5 * h, 0.44 * h, -Math.PI * 0.92, -Math.PI * 0.08, 14).map(([x, z]): Vec3 => [x, 0, z]),
    (i) => (0.03 + 0.03 * Math.sin((Math.PI * i) / 14)) * h,
    8,
    { mat: 0, smooth: true },
  );
  for (const s of [-1, 1])
    addPanel(
      b,
      [
        [s * 0.32 * h, 0.4 * h],
        [s * 0.5 * h, 0.36 * h],
        [s * 0.44 * h, 0.56 * h],
      ],
      -0.09 * h,
      0.09 * h,
      { mat: 0 },
    );
  addTube(
    b,
    arc(0, 1.02 * h, 0.08 * h, 0, TAU, 12)
      .slice(0, 12)
      .map(([x, z]): Vec3 => [x, 0, z]),
    0.018 * h,
    6,
    { mat: 0, cyclic: true, smooth: true },
  );
  tipX(b, 0, -0.3, [0, 0, 0]);
  return b;
}

/** Slots: white, band, rope, timber. A life ring on a post. */
export function buildLifeRing(): Shape {
  const b = new Shape();
  b.tint(0.95);
  addTube(
    b,
    [
      [0, 0.06, 0],
      [0, 0.06, 1.75],
    ],
    0.05,
    7,
    { mat: 3, smooth: true },
  );
  addBevelBox(b, [-0.42, 0.01, 0.95], [0.42, 0.04, 1.72], 0.01, { mat: 3 });
  const ring = Array.from({ length: 24 }, (_, i): Vec3[] => {
    const a = (TAU * i) / 24;
    return Array.from({ length: 8 }, (_v, k): Vec3 => {
      const q = (TAU * k) / 8;
      const r = 0.27 + Math.cos(q) * 0.065;
      return [Math.cos(a) * r, -0.06 + Math.sin(q) * 0.065, 1.34 + Math.sin(a) * r];
    });
  });
  const f = b.faceCount;
  b.tint(1);
  addRingSurface(b, [...ring, ring[0]], { mat: 0, smooth: true });
  for (let i = f; i < b.faceCount; i++) if (Math.floor((i - f) / 8) % 6 < 2) b.faceMats[i] = 1;
  return b;
}

/** Slots: paint, white, roof_b, pane, glass, wood. A small striped hut on a platform, its door to −Y. */
export function buildBeachHut(o: { width: number; lit: boolean; seed: number }): Shape {
  const b = new Shape();
  const rng = new Rng(o.seed, 0x6868);
  const w = o.width / 2;
  const d = w * 1.15;
  const z0 = 0.32;
  const h = z0 + 1.95;
  const rise = w * 0.72;
  for (const x of [-w + 0.12, w - 0.12])
    for (const y of [-d - 0.55, 0, d - 0.12])
      box(b, [x - 0.06, y - 0.06, -0.7], [x + 0.06, y + 0.06, z0 - 0.06], 5, 0.7);
  for (let i = 0; i < 6; i++) {
    b.tint(rng.range(0.8, 1));
    const y = -d - 0.7 + (i * 0.7) / 4;
    if (y < -d) addBevelBox(b, [-w - 0.05, y, z0 - 0.06], [w + 0.05, y + 0.165, z0], 0.01, { mat: 5 });
  }
  b.tint(0.9);
  addBox(b, [-w, -d, z0 - 0.06], [w, d, z0], { mat: 5 });
  // walls of upright boards, every other one white
  const n = 10;
  for (let i = 0; i < n; i++) {
    const [x0, x1] = [-w + (2 * w * i) / n, -w + (2 * w * (i + 1)) / n - 0.008];
    const roofAt = (x: number): number => h + rise * (1 - Math.abs(x) / w);
    const mid = Math.abs((x0 + x1) / 2) < w * 0.42;
    b.tint(rng.range(0.92, 1));
    for (const y of [-d, d])
      addPanel(
        b,
        [
          [x0, mid && y < 0 ? h - 0.08 : z0],
          [x1, mid && y < 0 ? h - 0.08 : z0],
          [x1, roofAt(x1)],
          [x0, roofAt(x0)],
        ],
        y - 0.02,
        y + 0.02,
        { mat: i % 2 },
      );
  }
  const m = 11;
  for (let i = 0; i < m; i++) {
    const [y0, y1] = [-d + (2 * d * i) / m, -d + (2 * d * (i + 1)) / m - 0.008];
    b.tint(rng.range(0.92, 1));
    for (const s of [-1, 1]) addBox(b, [s * w - 0.02, y0, z0], [s * w + 0.02, y1, h], { mat: i % 2 });
  }
  // two leaves of a door with a small round window each
  for (const s of [-1, 1]) {
    b.tint(0.96);
    addBox(b, [s < 0 ? -w * 0.4 : 0.006, -d + 0.01, z0], [s < 0 ? -0.006 : w * 0.4, -d + 0.05, h - 0.08], {
      mat: 1,
    });
    b.tint(1);
    addPanel(b, arc(s * w * 0.2, h - 0.5, 0.11, 0, TAU, 12).slice(0, 12), -d - 0.012, -d + 0.02, {
      mat: o.lit ? 3 : 4,
    });
  }
  // the roof, its boards at the gable
  const pitch = Math.atan2(rise, w);
  const l = Math.hypot(rise, w) + 0.22;
  for (const s of [-1, 1]) {
    b.tint(0.9);
    const p = (u: number, y: number, up: number): Vec3 => [
      s * (Math.cos(pitch) * u + Math.sin(pitch) * up),
      y,
      h + rise + 0.03 - Math.sin(pitch) * u + Math.cos(pitch) * up,
    ];
    const q = [
      [0, -d - 0.22, 0],
      [l, -d - 0.22, 0],
      [l, d + 0.12, 0],
      [0, d + 0.12, 0],
      [0, -d - 0.22, 0.06],
      [l, -d - 0.22, 0.06],
      [l, d + 0.12, 0.06],
      [0, d + 0.12, 0.06],
    ].map(([u, y, up]) => b.vert(p(u, y, up)));
    for (const f of [
      [0, 3, 2, 1],
      [4, 5, 6, 7],
      [0, 1, 5, 4],
      [1, 2, 6, 5],
      [2, 3, 7, 6],
    ])
      b.face(
        (s > 0 ? f : [...f].reverse()).map((i) => q[i]),
        2,
        false,
      );
    b.tint(1);
    addBeam(b, p(0, -d - 0.24, -0.06), p(l, -d - 0.24, -0.06), 0.03, 0.15, { mat: 1 });
  }
  b.tint(1);
  return b;
}

/** Slots: brass, wood, iron. A telescope on three legs, its eyepiece towards −Y, looking a little down. */
export function buildTelescope(o: { height: number }): Shape {
  const b = new Shape();
  const z = o.height;
  for (let i = 0; i < 3; i++) {
    const a = Math.PI / 2 + (TAU * i) / 3;
    b.tint(0.92);
    const [x, y] = [Math.cos(a), Math.sin(a)];
    addTube(
      b,
      [
        [x * 0.05, y * 0.05, z - 0.08],
        [x * 0.36, y * 0.36, 0],
      ],
      (k) => (k ? 0.013 : 0.02),
      6,
      { mat: 1, smooth: true },
    );
    b.tint(1);
    addDrum(b, [x * 0.19, y * 0.19, z * 0.55], 0.024, 0.024, 0.04, 8, { mat: 0 });
  }
  addDrum(b, [0, 0, z - 0.12], 0.06, 0.05, 0.05, 12, { mat: 0, chamfer: 0.01 });
  addTube(
    b,
    [
      [0, 0, z - 0.08],
      [0, 0, z],
    ],
    0.018,
    8,
    { mat: 2 },
  );
  // the tube, in three draws
  const s = b.vertexCount;
  const ring = (y0: number, y1: number, r: number, mat: number): void =>
    addTube(
      b,
      [
        [0, y0, 0],
        [0, y1, 0],
      ],
      r,
      14,
      { mat, smooth: true },
    );
  ring(-0.12, 0.42, 0.045, 1);
  ring(0.4, 0.5, 0.054, 0);
  ring(-0.15, -0.1, 0.05, 0);
  ring(-0.34, -0.12, 0.037, 0);
  ring(-0.5, -0.33, 0.029, 0);
  ring(-0.54, -0.49, 0.034, 2);
  tipX(b, s, -0.1, [0, 0, 0]);
  offset(b, s, [0, 0, z + 0.05]);
  return b;
}

/** Slots: rope. A coil of rope on the floor, its end hanging out. */
export function buildRopeCoil(o: { radius: number }): Shape {
  const b = new Shape();
  const t = o.radius * 0.11;
  const turns = 5;
  const layers = 3;
  const path: Vec3[] = [];
  const n = 18;
  for (let q = 0; q < layers; q++)
    for (let i = 0; i <= turns * n; i++) {
      const u = i / (turns * n);
      const inward = q % 2 ? 1 - u : u;
      const r = o.radius - t - inward * turns * t * 1.35;
      const a = (TAU * (i + q * turns * n)) / n;
      path.push([Math.cos(a) * r, Math.sin(a) * r, t + q * t * 1.75 + 0.15 * t * Math.sin(a * 3 + q)]);
    }
  path.push([o.radius * 0.9, -o.radius * 0.6, t], [o.radius * 1.5, -o.radius * 0.9, t]);
  b.tint(1);
  const c = b.vertexCount;
  addTube(b, path, t, 6, { mat: 0, smooth: true });
  // strands
  b.paint(c, (_p, i) => 0.78 + 0.22 * ((i + Math.floor(i / 6)) % 2));
  return b;
}

// ---------------------------------------------------------------- the catalogue

const detail01 = () => count(0, 1, 0, '0 near the camera, 1 in the distance');

const boatPlaces = (p: { length: number }): PropPlace[] => {
  const q = fishingBoatParts(p);
  return [
    {
      name: 'helm',
      at: [0, q.wheel[1] + 0.32, q.deck],
      yaw: 0,
      radius: 0.2,
      note: 'at the wheel, looking to the bow',
    },
    { name: 'boat_bench', at: q.bench, yaw: 0, radius: 0, note: 'on the bench of the boat behind the wheel' },
  ];
};

export const SEA_PROPS: readonly SetPropDef[] = [
  prop({
    id: 'lighthouse',
    name: 'Lighthouse',
    category: 'SEA',
    description:
      'A round tower with bands, a porch with its way in to −Y (hang a door_leaf in it), small windows, a gallery with a railing, a lamp housing with real panes and the lens in it',
    params: {
      height: metres(7, 34, 15, 'Height of the gallery'),
      radius: metres(1.8, 5, 2.9, 'Radius of its foot'),
      bands: count(0, 5, 2, 'Coloured bands'),
      lit: flag(false, 'Light in the windows and over the door'),
      lamp: flag(false, 'The great lamp burns'),
      age: share(0.4, 'How weathered it is'),
      detail: detail01(),
      seed: seed(),
    },
    slots: TOWER_SLOTS,
    crease: 0.55,
    places: (p) => {
      const t = towerParts(p);
      return [
        {
          name: 'gallery',
          at: [0, -(t.room + 0.07 + (t.galleryRadius - 0.1 - t.room - 0.07) / 2), t.gallery],
          yaw: 0,
          radius: 0.4,
          note: 'on the gallery round the lamp of the tower',
        },
      ];
    },
    build: (p) => buildLighthouse(p as TowerOptions),
  }),
  prop({
    id: 'door_leaf',
    name: 'Plank Door',
    category: 'SEA',
    description:
      'The leaf of a door alone, of boards with iron straps: its hinge is the Z axis, so turning it about Z opens it',
    params: {
      width: metres(0.6, 1.6, 1, 'Width'),
      height: metres(1.6, 3, 2.05, 'Height'),
      window: flag(false, 'A small pane in it'),
      seed: seed(),
    },
    slots: ['door', 'iron', 'pane'],
    build: buildDoorLeaf,
  }),
  prop({
    id: 'light_beam',
    name: 'Light Beam',
    category: 'SEA',
    description:
      'A shaft of light in misty air from the origin along −Y, fading out; turn it about Z to sweep it, hide it to put it out',
    params: {
      length: metres(2, 200, 60, 'Length'),
      spread: metres(1, 60, 9, 'Opening angle (degrees)').describe('Opening angle (degrees)'),
      start: metres(0.05, 3, 0.5, 'Radius at the lamp'),
      both: flag(false, 'A second one the other way, as a turning lens throws'),
    },
    slots: ['beam'],
    crease: 3,
    build: buildLightBeam,
  }),
  prop({
    id: 'great_lens',
    name: 'Great Lens',
    category: 'SEA',
    description:
      'The lamp of a lighthouse on its pedestal: rings of prisms in a brass frame, a toothed wheel',
    params: { height: metres(1, 4, 2.3, 'Height'), radius: metres(0.3, 1.4, 0.68, 'Radius of the lens') },
    slots: ['brass', 'iron', 'lens', 'bulb', 'wood', 'paint'],
    crease: 0.5,
    build: buildGreatLens,
  }),
  prop({
    id: 'lever',
    name: 'Lever',
    category: 'SEA',
    description: 'A hand lever with a wooden grip on an iron foot',
    params: { height: metres(0.5, 1.5, 1.02, 'Height') },
    slots: ['iron', 'brass', 'wood', 'paint'],
    build: buildLever,
  }),
  prop({
    id: 'pier',
    name: 'Pier',
    category: 'SEA',
    description:
      'Wooden pier on posts from the shore at the origin out to −Y, its deck at z = 0: braces, railing, bollards, a ladder, lamps',
    params: {
      length: metres(4, 44, 16, 'Length'),
      width: metres(1.2, 5, 2.6, 'Width'),
      depth: metres(1, 9, 3.6, 'How far its posts reach below the deck'),
      rail: choice(
        ['NONE', 'LEFT', 'RIGHT', 'BOTH'] as const,
        'LEFT',
        'Where it has a railing (towards −X or +X)',
      ),
      lamps: count(0, 5, 2, 'Lamps on posts'),
      head: metres(0, 6, 3, 'Length of its broader end; 0: none'),
      lit: flag(false, 'The lamps burn'),
      age: share(0.5, 'How worn it is'),
      seed: seed(),
    },
    slots: ['plank', 'timber', 'iron', 'rope', 'lamp', 'bulb'],
    build: buildPier,
  }),
  prop({
    id: 'fishing_boat',
    name: 'Fishing Boat',
    category: 'SEA',
    description:
      'An open fishing boat along Y, its bow to −Y: foredeck, wheel, a bench behind it, a pole with a red lantern at the stern; the keel is at z = 0, the water line 0.5 m above it',
    params: {
      length: metres(4, 9, 5.8, 'Length'),
      load: flag(true, 'Nets lie in it'),
      lit: flag(false, 'The red lantern burns'),
      wheel: flag(true, 'Its wheel, as part of it; a ship_wheel in its place can be turned'),
      seed: seed(),
    },
    slots: BOAT_SLOTS,
    crease: 0.5,
    places: boatPlaces,
    build: buildFishingBoat,
  }),
  prop({
    id: 'ship_wheel',
    name: 'Ship’s Wheel',
    category: 'SEA',
    description:
      'The wheel of a boat alone, with eight spokes, its hub at the origin: turning it about Y steers',
    params: { radius: metres(0.15, 1, 0.27, 'Radius of the rim') },
    slots: ['wood', 'brass'],
    crease: 0.5,
    build: buildShipWheel,
  }),
  prop({
    id: 'buoy',
    name: 'Buoy',
    category: 'SEA',
    description: 'A buoy with a light on top; its water line is at z = 0',
    params: { size: metres(0.3, 3, 1.1, 'Width'), lit: flag(false, 'Its light burns') },
    slots: ['oilskin', 'white', 'iron', 'red_lamp'],
    build: buildBuoy,
  }),
  prop({
    id: 'lobster_pots',
    name: 'Lobster Pots',
    category: 'SEA',
    description: 'Pots of hoops and net in a pile',
    params: { count: count(1, 6, 5, 'How many'), seed: seed() },
    slots: ['timber', 'net', 'rope'],
    build: buildPots,
  }),
  prop({
    id: 'net_rack',
    name: 'Nets to Dry',
    category: 'SEA',
    description: 'Fishing nets with floats over a rail, along X',
    params: { width: metres(1, 6, 2.6, 'Width'), seed: seed() },
    slots: ['net', 'oilskin', 'timber'],
    build: buildNetRack,
  }),
  prop({
    id: 'driftwood',
    name: 'Driftwood',
    category: 'SEA',
    description: 'A bleached trunk with roots and broken branches, washed ashore, along X',
    params: { length: metres(0.6, 9, 3.4, 'Length'), seed: seed() },
    slots: ['cut', 'seed'],
    build: buildDriftwood,
  }),
  prop({
    id: 'beach_hut',
    name: 'Beach Hut',
    category: 'SEA',
    description: 'A small striped hut on a platform, its door to −Y',
    params: { width: metres(1.4, 3.2, 2.1, 'Width'), lit: flag(false, 'Light in its windows'), seed: seed() },
    slots: ['paint', 'white', 'roof_b', 'pane', 'glass', 'wood'],
    build: buildBeachHut,
  }),
  prop({
    id: 'telescope',
    name: 'Telescope',
    category: 'SEA',
    description: 'A brass telescope on three legs; it looks towards +Y, its eyepiece is at −Y',
    params: { height: metres(0.6, 1.9, 1.35, 'Height of its joint') },
    slots: ['brass', 'wood_b', 'iron'],
    build: buildTelescope,
  }),
  prop({
    id: 'rope_coil',
    name: 'Coil of Rope',
    category: 'SEA',
    description: 'A coil of rope lying on the ground',
    params: { radius: metres(0.12, 1, 0.28, 'Radius') },
    slots: ['rope'],
    build: buildRopeCoil,
  }),
  prop({
    id: 'parasol',
    name: 'Parasol',
    category: 'SEA',
    description: 'A striped parasol stuck into the sand',
    params: { radius: metres(0.6, 2.5, 1.25, 'Radius'), height: metres(1.2, 3.2, 2.15, 'Height') },
    slots: ['cloth', 'cloth_b', 'wood'],
    build: buildParasol,
  }),
  prop({
    id: 'sandcastle',
    name: 'Sandcastle',
    category: 'SEA',
    description: 'A castle of sand with four towers and a flag',
    params: { size: metres(0.3, 2, 0.8, 'Width'), seed: seed() },
    slots: ['sand', 'cloth'],
    build: buildSandcastle,
  }),
  prop({
    id: 'quay',
    name: 'Quay Wall',
    category: 'SEA',
    description: 'A harbour wall of blocks along X, its top at z = 0, its face to −Y, with rings to moor at',
    params: {
      length: metres(2, 40, 12, 'Length'),
      depth: metres(0.8, 6, 3, 'Height of its face'),
      seed: seed(),
    },
    slots: ['stone', 'stone_b', 'iron'],
    build: buildQuay,
  }),
  prop({
    id: 'bollard',
    name: 'Bollard',
    category: 'SEA',
    description: 'A bollard of cast iron to moor ships at',
    params: {},
    slots: ['iron'],
    build: buildBollard,
  }),
  prop({
    id: 'anchor',
    name: 'Anchor',
    category: 'SEA',
    description: 'An old iron anchor that leans back',
    params: { height: metres(0.5, 3, 1.4, 'Height') },
    slots: ['iron'],
    build: buildAnchor,
  }),
  prop({
    id: 'life_ring',
    name: 'Life Ring',
    category: 'SEA',
    description: 'A life ring on a post',
    params: {},
    slots: ['white', 'band', 'rope', 'timber'],
    build: buildLifeRing,
  }),
];
