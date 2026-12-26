import { z } from 'zod';
import type { Vec2, Vec3 } from '../../math/types';
import { addBox, addIcoSphere, addTube } from '../../generate/builder';
import { Rng } from '../../generate/random';
import { Shape, addBevelBox, addDrum, addPanel, addTurned, arc, offset, roundSides } from '../shape';
import { choice, flag, metres, prop, seed, type SetPropDef } from './define';
import { addCushion } from './furniture';
import { box, tipX, tipY } from './street';

/*
 * Small things: what stands on tables and shelves, hangs on walls and from ceilings, windows and doors
 * seen from inside, lamps.
 */

const TAU = Math.PI * 2;

/** A bow from a wall out to +X and back, its ends at the heights `lo` and `hi`. */
const bow = (x: [number, number], out: number, lo: number, hi: number, n = 12): Vec3[] =>
  Array.from({ length: n + 1 }, (_, i): Vec3 => {
    const a = Math.PI * (0.5 - i / n);
    const t = (1 + Math.sin(a)) / 2;
    return [x[0] + (x[1] - x[0]) * t + out * Math.cos(a) ** 0.75, 0, lo + (hi - lo) * t];
  });

const cup = (b: Shape, r: number, h: number, mat: number, handle: boolean, fill = -1): void => {
  addTurned(
    b,
    [
      [0, 0],
      [r * 0.6, 0],
      [r * 0.68, h * 0.02],
      [r * 0.82, h * 0.14],
      [r * 0.95, h * 0.38],
      [r, h * 0.65],
      [r, h * 0.98],
      [r * 0.97, h],
      [r * 0.92, h * 0.98],
      [r * 0.89, h * 0.4],
      [r * 0.7, h * 0.12],
      [0, h * 0.09],
    ],
    { mat },
  );
  // (it grows out of the wall and comes back into it over the table)
  if (handle)
    addTube(b, bow([r * 0.86, r * 0.95], r * 0.62, h * 0.27, h * 0.82), r * 0.1, 8, { mat, smooth: true });
  if (fill >= 0) addDrum(b, [0, 0, h * 0.72], r * 0.9, r * 0.9, h * 0.04, 24, { mat: fill });
};

const TABLEWARE = [
  'CUP',
  'MUG',
  'PLATE',
  'TEAPOT',
  'PLACE_SETTING',
  'FRUIT_BOWL',
  'BREAD_BOARD',
  'VASE',
  'BOTTLE',
  'JAR',
  'POT',
  'PAN',
  'CANDLE',
] as const;

/** Slots: ceramic, ceramic_b, food, food_b, food_c, bread, wood, steel, leaf_b, petal_b, glass, lamp, cloth_b. */
export function buildTableware(o: { item: (typeof TABLEWARE)[number]; seed: number }): Shape {
  const b = new Shape();
  const rng = new Rng(o.seed, 0x7477);
  switch (o.item) {
    case 'CUP':
      addTurned(
        b,
        [
          [0, 0],
          [0.045, 0],
          [0.075, 0.012],
          [0.073, 0.016],
          [0, 0.008],
        ],
        { mat: 0 },
      );
      {
        const s = b.vertexCount;
        cup(b, 0.041, 0.056, 1, true, 5);
        b.place(s, [0, 0, 0.01], 0.6);
      }
      break;
    case 'MUG':
      cup(b, 0.042, 0.095, 1, true, 5);
      break;
    case 'PLATE':
      addTurned(
        b,
        [
          [0, 0],
          [0.07, 0],
          [0.125, 0.017],
          [0.123, 0.021],
          [0.07, 0.008],
          [0, 0.008],
        ],
        { mat: 0 },
      );
      break;
    case 'TEAPOT':
      addTurned(
        b,
        [
          [0, 0],
          [0.055, 0],
          [0.095, 0.05],
          [0.09, 0.1],
          [0.05, 0.135],
          [0.052, 0.14],
          [0.02, 0.155],
          [0.01, 0.165],
          [0.018, 0.178],
          [0, 0.186],
        ],
        { mat: 1 },
      );
      addTube(
        b,
        [
          [0.08, 0, 0.055],
          [0.13, 0, 0.08],
          [0.16, 0, 0.135],
        ],
        (i) => 0.02 - 0.004 * i,
        8,
        { mat: 1, smooth: true },
      );
      addTube(
        b,
        [
          [-0.075, 0, 0.115],
          [-0.145, 0, 0.12],
          [-0.15, 0, 0.06],
          [-0.085, 0, 0.045],
        ],
        0.008,
        7,
        { mat: 1, smooth: true },
      );
      break;
    case 'PLACE_SETTING': {
      addTurned(
        b,
        [
          [0, 0],
          [0.075, 0],
          [0.13, 0.017],
          [0.128, 0.021],
          [0.07, 0.008],
          [0, 0.008],
        ],
        { mat: 0 },
      );
      const s = b.vertexCount;
      addTurned(
        b,
        [
          [0.03, 0],
          [0.09, 0.03],
          [0.088, 0.033],
          [0.05, 0.012],
          [0, 0.01],
        ],
        { mat: 1 },
      );
      offset(b, s, [0, 0, 0.008]);
      box(b, [-0.185, -0.09, 0], [-0.17, 0.02, 0.005], 7);
      for (let i = 0; i < 3; i++)
        box(b, [-0.187 + i * 0.0075, 0.02, 0], [-0.183 + i * 0.0075, 0.085, 0.005], 7);
      box(b, [0.168, -0.09, 0], [0.182, -0.005, 0.006], 7);
      box(b, [0.17, -0.005, 0], [0.184, 0.09, 0.003], 7);
      const g = b.vertexCount;
      b.tint(0.95);
      addTurned(
        b,
        [
          [0, 0],
          [0.03, 0],
          [0.036, 0.1],
          [0.033, 0.1],
          [0.028, 0.01],
          [0, 0.01],
        ],
        { mat: 10 },
      );
      offset(b, g, [0.17, 0.15, 0]);
      break;
    }
    case 'FRUIT_BOWL':
      addTurned(
        b,
        [
          [0, 0],
          [0.06, 0],
          [0.065, 0.015],
          [0.15, 0.08],
          [0.145, 0.085],
          [0.06, 0.03],
          [0, 0.025],
        ],
        { mat: 1 },
      );
      for (let i = 0; i < 9; i++) {
        const ring = i < 6;
        const a = (TAU * i) / (ring ? 6 : 3) + rng.spread(0.2);
        const q = ring ? 0.085 : 0.035;
        const r = rng.range(0.034, 0.04);
        b.tint(rng.range(0.82, 1));
        addIcoSphere(b, [Math.cos(a) * q, Math.sin(a) * q, ring ? 0.085 : 0.13], [r, r, r * 0.95], 2, {
          mat: 2 + (i % 3),
          smooth: true,
        });
      }
      for (let i = 0; i < 2; i++) {
        b.tint(1);
        addTube(
          b,
          arc(0, 0.05, 0.1, 0.35, 2.4, 7).map(([x, z]): Vec3 => [x - 0.02, 0.03 + i * 0.03, z + 0.05]),
          (k) => [0.006, 0.014, 0.017, 0.018, 0.017, 0.016, 0.012, 0.006][k],
          7,
          { mat: 5, smooth: true },
        );
      }
      break;
    case 'BREAD_BOARD': {
      addBevelBox(b, [-0.2, -0.11, 0], [0.16, 0.11, 0.02], 0.005, { mat: 6 });
      box(b, [0.16, -0.025, 0], [0.25, 0.025, 0.02], 6);
      const s = b.vertexCount;
      addTurned(
        b,
        [
          [0, -0.12],
          [0.045, -0.105],
          [0.062, 0],
          [0.045, 0.105],
          [0, 0.12],
        ],
        { mat: 5 },
      );
      tipY(b, s, Math.PI / 2, [0, 0, 0]);
      b.place(s, [-0.06, 0.02, 0.07], 0.25, [1, 1, 0.85]);
      for (let i = 0; i < 2; i++) {
        const c = b.vertexCount;
        b.tint(1);
        addPanel(b, arc(0, 0, 0.055, 0, TAU * (13 / 14), 13), -0.008, 0.008, { mat: 12 });
        tipX(b, c, Math.PI / 2 - 0.2 * i, [0, 0, 0]);
        b.place(c, [0.09 + i * 0.03, -0.01 + i * 0.02, 0.03 + i * 0.016], 0.3);
      }
      box(b, [-0.1, -0.095, 0.021], [0.05, -0.075, 0.024], 7);
      box(b, [0.05, -0.097, 0.021], [0.15, -0.073, 0.034], 6, 0.6);
      break;
    }
    case 'VASE':
      addTurned(
        b,
        [
          [0, 0],
          [0.045, 0],
          [0.075, 0.07],
          [0.06, 0.15],
          [0.035, 0.19],
          [0.045, 0.215],
          [0.038, 0.215],
          [0.03, 0.18],
          [0, 0.16],
        ],
        { mat: 1 },
      );
      for (let i = 0; i < 11; i++) {
        const a = (TAU * i) / 11 + rng.spread(0.2);
        const q = i % 3 === 0 ? 0.03 : rng.range(0.07, 0.13);
        const top: Vec3 = [Math.cos(a) * q, Math.sin(a) * q, rng.range(0.32, 0.44)];
        b.tint(0.8);
        addTube(
          b,
          [[Math.cos(a) * 0.02, Math.sin(a) * 0.02, 0.19], [top[0] * 0.55, top[1] * 0.55, 0.29], top],
          0.0035,
          4,
          { mat: 8 },
        );
        for (let k = 0; k < 6; k++) {
          const g = (TAU * k) / 6;
          const r = 0.034;
          b.tint(rng.range(0.85, 1));
          const e: Vec3 = [top[0] + Math.cos(g) * r, top[1] + Math.sin(g) * r, top[2] + 0.012];
          b.face(
            [
              b.vert([top[0], top[1], top[2] - 0.004]),
              b.vert([
                (top[0] + e[0]) / 2 + Math.sin(g) * 0.014,
                (top[1] + e[1]) / 2 - Math.cos(g) * 0.014,
                top[2] + 0.012,
              ]),
              b.vert(e),
              b.vert([
                (top[0] + e[0]) / 2 - Math.sin(g) * 0.014,
                (top[1] + e[1]) / 2 + Math.cos(g) * 0.014,
                top[2] + 0.012,
              ]),
            ],
            i % 2 ? 9 : 12,
            false,
          );
        }
        b.tint(1);
        addIcoSphere(b, [top[0], top[1], top[2] + 0.004], [0.009, 0.009, 0.007], 1, { mat: 2, smooth: true });
        if (i % 2) {
          b.tint(rng.range(0.7, 1));
          const m: Vec3 = [top[0] * 0.6, top[1] * 0.6, 0.29];
          b.face(
            [
              b.vert([m[0] * 0.6, m[1] * 0.6, 0.23]),
              b.vert([m[0] - m[1] * 0.4, m[1] + m[0] * 0.4, 0.27]),
              b.vert([m[0] * 2, m[1] * 2, 0.3]),
              b.vert([m[0] + m[1] * 0.4, m[1] - m[0] * 0.4, 0.27]),
            ],
            8,
            false,
          );
        }
      }
      break;
    case 'BOTTLE':
      addTurned(
        b,
        [
          [0, 0],
          [0.036, 0],
          [0.038, 0.01],
          [0.038, 0.17],
          [0.014, 0.215],
          [0.013, 0.28],
          [0.016, 0.285],
          [0.016, 0.295],
          [0, 0.295],
        ],
        { mat: 10 },
      );
      addTurned(
        b,
        [
          [0.0385, 0.05],
          [0.0392, 0.052],
          [0.0392, 0.13],
          [0.0385, 0.132],
        ],
        { mat: 12 },
      );
      break;
    case 'JAR':
      addTurned(
        b,
        [
          [0, 0],
          [0.05, 0],
          [0.055, 0.012],
          [0.055, 0.12],
          [0.044, 0.135],
          [0, 0.135],
        ],
        { mat: 1 + (o.seed % 4) },
      );
      addDrum(b, [0, 0, 0.133], 0.047, 0.047, 0.025, roundSides(0.047), { mat: 6, chamfer: 0.004 });
      break;
    case 'POT':
      addTurned(
        b,
        [
          [0, 0],
          [0.11, 0],
          [0.118, 0.012],
          [0.118, 0.13],
          [0.123, 0.135],
          [0.05, 0.155],
          [0.012, 0.16],
          [0.012, 0.172],
          [0.022, 0.18],
          [0, 0.188],
        ],
        { mat: 7 },
      );
      for (const s of [-1, 1])
        addTube(
          b,
          [
            [s * 0.117, -0.03, 0.1],
            [s * 0.15, -0.025, 0.105],
            [s * 0.15, 0.025, 0.105],
            [s * 0.117, 0.03, 0.1],
          ],
          0.006,
          6,
          { mat: 7, smooth: true },
        );
      break;
    case 'PAN':
      b.tint(0.5);
      addTurned(
        b,
        [
          [0, 0],
          [0.1, 0],
          [0.13, 0.045],
          [0.127, 0.045],
          [0.098, 0.006],
          [0, 0.006],
        ],
        { mat: 7 },
      );
      b.tint(1);
      addTube(
        b,
        [
          [0.125, 0, 0.04],
          [0.2, 0, 0.06],
          [0.33, 0, 0.065],
        ],
        0.01,
        7,
        { mat: 6, smooth: true },
      );
      break;
    default:
      addTurned(
        b,
        [
          [0, 0],
          [0.055, 0],
          [0.06, 0.012],
          [0.03, 0.016],
          [0.018, 0.02],
          [0.018, 0.045],
          [0, 0.045],
        ],
        { mat: 7 },
      );
      addDrum(b, [0, 0, 0.04], 0.012, 0.011, 0.13, roundSides(0.012), { mat: 12 });
      addTurned(
        b,
        [
          [0, 0.175],
          [0.008, 0.185],
          [0.006, 0.2],
          [0, 0.225],
        ],
        { mat: 11 },
      );
  }
  b.tint(1);
  return b;
}

const OBJECTS = [
  'BOOKS',
  'OPEN_BOOK',
  'PAPERS',
  'PENCILS',
  'RADIO',
  'GLOBE',
  'ALARM_CLOCK',
  'TEDDY',
  'BLOCKS',
  'BASKET',
  'TOOLBOX',
  'PAINT_TINS',
  'LANTERN',
  'TELEVISION',
  'CUSHION',
  'GRAMOPHONE',
] as const;

/** Middle of the flame of a lantern over its foot (metres): where its light is. */
export const LANTERN_FLAME = 0.098;

/**
 * A storm lantern 0.27 m high: a flame on its burner in a glass, a tank below it and a hood above, two
 * tubes from one to the other, and a handle that turns on them.
 */
function stormLantern(
  b: Shape,
  m: { iron: number; brass: number; wood: number; flame: number; glass: number },
): void {
  const lathe = (mat: number, profile: Vec2[]) => addTurned(b, profile, { mat });
  // the tank
  lathe(m.iron, [
    [0, 0],
    [0.06, 0],
    [0.066, 0.005],
    [0.067, 0.028],
    [0.06, 0.04],
    [0.038, 0.047],
    [0.032, 0.052],
    [0, 0.052],
  ]);
  // the burner with its gallery that holds the glass, and the wheel for the wick
  lathe(m.brass, [
    [0.03, 0.05],
    [0.036, 0.056],
    [0.036, 0.064],
    [0.031, 0.067],
    [0.018, 0.067],
    [0.013, 0.075],
    [0.006, 0.078],
    [0, 0.078],
  ]);
  const w = b.vertexCount;
  addDrum(b, [0, 0, 0], 0.003, 0.003, 0.026, 8, { mat: m.brass });
  addDrum(b, [0, 0, 0.024], 0.009, 0.009, 0.005, roundSides(0.009), { mat: m.brass, chamfer: 0.0015 });
  tipX(b, w, Math.PI / 2, [0, -0.028, 0.058]);
  // the flame
  lathe(m.flame, [
    [0, 0.074],
    [0.007, 0.077],
    [0.0115, 0.085],
    [0.0115, 0.094],
    [0.008, 0.106],
    [0.0035, 0.118],
    [0, 0.126],
  ]);
  lathe(m.glass, [
    [0.032, 0.064],
    [0.042, 0.076],
    [0.0495, 0.092],
    [0.051, 0.106],
    [0.047, 0.124],
    [0.038, 0.142],
    [0.033, 0.156],
  ]);
  // the hood
  lathe(m.iron, [
    [0.03, 0.15],
    [0.043, 0.154],
    [0.047, 0.159],
    [0.044, 0.165],
    [0.028, 0.176],
    [0.021, 0.184],
    [0.021, 0.194],
    [0.033, 0.198],
    [0.034, 0.202],
    [0.024, 0.211],
    [0.01, 0.216],
    [0, 0.217],
  ]);
  lathe(m.brass, [
    [0.0205, 0.186],
    [0.0235, 0.1875],
    [0.0235, 0.1915],
    [0.0205, 0.193],
  ]);
  for (const x of [-1, 1]) {
    addTube(
      b,
      Array.from({ length: 17 }, (_, i): Vec3 => {
        const t = i / 16;
        const out = Math.sin(Math.PI * t) ** 0.45;
        return [x * (0.05 + (0.026 - 0.05) * t + (0.032 + 0.004 * t) * out), 0, 0.034 + 0.13 * t];
      }),
      0.0045,
      8,
      { mat: m.iron, smooth: true, up: [0, 1, 0] },
    );
    const e = b.vertexCount;
    addDrum(b, [0, 0, -0.005], 0.0065, 0.0065, 0.01, roundSides(0.0065), { mat: m.brass, chamfer: 0.0015 });
    tipY(b, e, Math.PI / 2, [x * 0.0765, 0, 0.122]);
  }
  // the handle, with a grip of wood
  const handle = (a: number, z = 0.122): Vec3 => [0.0775 * Math.cos(a), 0, z + 0.145 * Math.sin(a)];
  addTube(
    b,
    Array.from({ length: 25 }, (_, i) => handle((Math.PI * i) / 24)),
    0.0028,
    8,
    { mat: m.iron, smooth: true, up: [0, 1, 0] },
  );
  addTube(
    b,
    Array.from({ length: 9 }, (_, i) => handle(Math.PI * (0.36 + 0.035 * i))),
    (i) => 0.0068 - 0.0016 * Math.abs(i / 4 - 1) ** 3,
    10,
    { mat: m.wood, smooth: true, up: [0, 1, 0] },
  );
}

/** Slots: book, book_b, book_c, paper, wood, brass, black, steel, plastic, cork, ceramic_b, lamp, screen, fabric_b, lamp_glass. */
export function buildThing(o: { item: (typeof OBJECTS)[number]; seed: number }): Shape {
  const b = new Shape();
  const rng = new Rng(o.seed, 0x7468);
  switch (o.item) {
    case 'BOOKS': {
      let z = 0;
      const n = rng.int(3, 5);
      for (let i = 0; i < n; i++) {
        const [w, d, h] = [rng.range(0.17, 0.24), rng.range(0.13, 0.17), rng.range(0.022, 0.045)];
        const s = b.vertexCount;
        const mat = i % 3;
        b.tint(rng.range(0.75, 1));
        addBox(b, [-w / 2, -d / 2, 0], [w / 2, d / 2, 0.003], { mat });
        addBox(b, [-w / 2, -d / 2, h - 0.003], [w / 2, d / 2, h], { mat });
        addBox(b, [-w / 2 - 0.002, -d / 2 - 0.002, 0], [w / 2 + 0.002, -d / 2 + 0.004, h], { mat });
        box(b, [-w / 2 + 0.004, -d / 2 + 0.004, 0.003], [w / 2 - 0.004, d / 2 - 0.004, h - 0.003], 3, 0.9);
        b.place(s, [rng.spread(0.012), rng.spread(0.01), z], rng.spread(0.28));
        z += h;
      }
      break;
    }
    case 'OPEN_BOOK':
      box(b, [-0.18, -0.115, 0], [0.18, 0.115, 0.004], o.seed % 3);
      for (const s of [-1, 1]) {
        const p: Vec2[] = [
          [0, 0.03],
          [0.04, 0.034],
          [0.1, 0.026],
          [0.17, 0.014],
        ];
        for (let i = 0; i + 1 < p.length; i++) {
          b.tint(0.9 + 0.1 * (i / 2));
          const v = [
            [s * p[i][0], -0.108, p[i][1]],
            [s * p[i + 1][0], -0.108, p[i + 1][1]],
            [s * p[i + 1][0], 0.108, p[i + 1][1]],
            [s * p[i][0], 0.108, p[i][1]],
          ].map((q) => b.vert(q as Vec3));
          b.face(s > 0 ? v : v.reverse(), 3, true);
        }
        b.tint(0.75);
        addPanel(
          b,
          s > 0
            ? [[0, 0.004], [0.17, 0.004], ...p.slice().reverse()]
            : [[-0.17, 0.004], [0, 0.004], ...p.map(([x, z]): Vec2 => [-x, z])],
          -0.108,
          0.108,
          { mat: 3 },
        );
        b.tint(0.35);
        for (let r = 0; r < 7; r++) {
          const y = 0.08 - r * 0.024;
          const x0 = s > 0 ? 0.03 : -0.15;
          const v = [
            [x0, y, 0],
            [x0 + 0.12 * (r % 3 === 2 ? 0.6 : 1), y, 0],
            [x0 + 0.12 * (r % 3 === 2 ? 0.6 : 1), y + 0.004, 0],
            [x0, y + 0.004, 0],
          ].map((q) => {
            const ax = Math.abs(q[0]);
            const k =
              ax < 0.04
                ? 0.034
                : ax < 0.1
                  ? 0.034 - ((ax - 0.04) / 0.06) * 0.008
                  : 0.026 - ((ax - 0.1) / 0.07) * 0.012;
            return b.vert([q[0], q[1], k + 0.0012]);
          });
          b.face(v, 6, false);
        }
      }
      break;
    case 'PAPERS':
      for (let i = 0; i < 4; i++) {
        const s = b.vertexCount;
        b.tint(rng.range(0.9, 1));
        addBox(b, [-0.105, -0.148, 0], [0.105, 0.148, 0.002], { mat: 3 });
        b.tint(0.4);
        for (let r = 0; r < 8; r++)
          b.face(
            [
              [-0.08, 0],
              [0.08 * (r % 4 === 3 ? 0.3 : 1), 0],
              [0.08 * (r % 4 === 3 ? 0.3 : 1), 0.004],
              [-0.08, 0.004],
            ].map(([x, y]) => b.vert([x, 0.11 - r * 0.026 + y, 0.0026])),
            6,
            false,
          );
        b.place(s, [rng.spread(0.07), rng.spread(0.05), i * 0.0026], rng.spread(0.5));
      }
      addTube(
        b,
        [
          [0.06, -0.1, 0.018],
          [0.17, 0.03, 0.018],
        ],
        0.0045,
        6,
        { mat: 2 },
      );
      break;
    case 'PENCILS':
      addTurned(
        b,
        [
          [0, 0],
          [0.035, 0],
          [0.037, 0.095],
          [0.033, 0.095],
          [0.031, 0.01],
          [0, 0.01],
        ],
        { mat: 10 },
      );
      for (let i = 0; i < 6; i++) {
        const a = (TAU * i) / 6;
        const t: Vec3 = [Math.cos(a) * 0.045, Math.sin(a) * 0.045, rng.range(0.15, 0.19)];
        addTube(b, [[-Math.cos(a) * 0.012, -Math.sin(a) * 0.012, 0.015], t], 0.0042, 6, {
          mat: [2, 8, 1, 0, 2, 8][i],
        });
        addTube(b, [t, [t[0] * 1.06, t[1] * 1.06, t[2] + 0.013]], (k) => (k ? 0.0006 : 0.004), 6, { mat: 4 });
      }
      break;
    case 'RADIO':
      b.tint(0.95);
      addPanel(
        b,
        [
          [-0.17, 0.008],
          [0.17, 0.008],
          [0.17, 0.14],
          ...arc(0, 0.14, 0.17, 0.15, Math.PI - 0.15, 10, 0.075),
          [-0.17, 0.14],
        ],
        -0.075,
        0.075,
        { mat: 4 },
      );
      addPanel(b, arc(-0.055, 0.1, 0.07, 0, TAU * (17 / 18), 17), -0.079, -0.07, { mat: 13 });
      for (let i = 0; i < 4; i++)
        box(b, [-0.12, -0.083, 0.055 + i * 0.028], [0.01, -0.078, 0.061 + i * 0.028], 4, 0.8);
      box(b, [0.045, -0.079, 0.1], [0.145, -0.07, 0.15], 11, 0.6);
      for (const x of [0.065, 0.125]) {
        const s = b.vertexCount;
        addTurned(
          b,
          [
            [0, 0],
            [0.017, 0],
            [0.014, 0.016],
            [0, 0.018],
          ],
          { mat: 5 },
        );
        tipX(b, s, Math.PI / 2, [x, -0.075, 0.055]);
      }
      break;
    case 'GLOBE': {
      addTurned(
        b,
        [
          [0, 0],
          [0.09, 0],
          [0.09, 0.012],
          [0.03, 0.025],
          [0.014, 0.04],
          [0.012, 0.1],
          [0, 0.1],
        ],
        { mat: 4 },
      );
      const r = 0.13;
      addTube(
        b,
        arc(0, 0, r + 0.02, -1.95, 1.2, 12).map(([x, z]): Vec3 => [x, 0, z + 0.25]),
        0.007,
        6,
        { mat: 5, smooth: true },
      );
      const s = b.vertexCount;
      b.tint(1);
      const f0 = b.faceCount;
      addIcoSphere(b, [0, 0, 0], [r, r, r], 3, { mat: 1, smooth: true });
      // land: patches of the sphere take another colour
      const f1 = b.faceCount;
      for (let f = f0; f < f1; f++) {
        const p = b.faces[f]
          .map((i) => b.position(i))
          .reduce((a, c) => [a[0] + c[0] / 3, a[1] + c[1] / 3, a[2] + c[2] / 3] as Vec3, [0, 0, 0] as Vec3)
          .map((v) => v / r);
        const n =
          Math.sin(p[0] * 3.1 + 1) * Math.cos(p[1] * 2.7 - 0.6) +
          Math.sin(p[2] * 3.7 + p[0] * 2.2) * 0.7 +
          0.3 * Math.sin(p[1] * 7.3 + p[2] * 6.1);
        if (n > 0.35 || Math.abs(p[2]) > 0.94) b.faceMats[f] = Math.abs(p[2]) > 0.94 ? 3 : 2;
      }
      tipY(b, s, 0.41, [0, 0, 0.25]);
      break;
    }
    case 'ALARM_CLOCK': {
      const s = b.vertexCount;
      addTurned(
        b,
        [
          [0, 0],
          [0.05, 0],
          [0.056, 0.008],
          [0.056, 0.04],
          [0.05, 0.046],
          [0.047, 0.042],
        ],
        { mat: 8 },
      );
      addDrum(b, [0, 0, 0.038], 0.047, 0.047, 0.004, roundSides(0.047), { mat: 3 });
      tipX(b, s, Math.PI / 2, [0, 0.022, 0.072]);
      for (const [a, l] of [
        [0.9, 0.024],
        [-0.6, 0.036],
      ])
        addTube(
          b,
          [
            [0, -0.022, 0.072],
            [Math.sin(a) * l, -0.022, 0.072 + Math.cos(a) * l],
          ],
          0.002,
          4,
          { mat: 6 },
        );
      for (const x of [-1, 1]) {
        const c = b.vertexCount;
        addTurned(
          b,
          [
            [0.026, 0],
            [0.024, 0.012],
            [0.012, 0.022],
            [0, 0.024],
          ],
          { mat: 5 },
        );
        tipY(b, c, x * 0.55, [x * 0.032, 0, 0.122]);
        addTube(
          b,
          [
            [x * 0.03, 0, 0.025],
            [x * 0.042, 0, 0],
          ],
          0.005,
          5,
          { mat: 5 },
        );
      }
      break;
    }
    case 'TEDDY': {
      const ball = (c: Vec3, r: Vec3, mat = 9, t = 1) => {
        b.tint(t);
        addIcoSphere(b, c, r, 2, { mat, smooth: true });
      };
      ball([0, 0, 0.12], [0.085, 0.075, 0.105]);
      ball([0, -0.01, 0.265], [0.078, 0.07, 0.07]);
      ball([0, -0.075, 0.25], [0.034, 0.026, 0.026], 3, 0.95);
      ball([0, -0.1, 0.26], [0.011, 0.008, 0.008], 6);
      for (const x of [-1, 1]) {
        ball([x * 0.06, 0, 0.325], [0.028, 0.015, 0.028], 9, 0.9);
        ball([x * 0.028, -0.071, 0.283], [0.0075, 0.006, 0.0075], 6);
        ball([x * 0.095, -0.03, 0.16], [0.03, 0.035, 0.065], 9, 0.92);
        ball([x * 0.065, -0.1, 0.04], [0.038, 0.075, 0.038], 9, 0.95);
        ball([x * 0.07, -0.168, 0.042], [0.026, 0.01, 0.028], 3, 0.95);
      }
      break;
    }
    case 'BLOCKS':
      for (const [x, y, z, a, m] of [
        [-0.05, 0, 0, 0.1, 0],
        [0.045, 0.02, 0, -0.3, 1],
        [0, 0.01, 0.07, 0.4, 2],
        [0.14, -0.06, 0, 0.7, 8],
        [-0.16, -0.05, 0, 0.35, 10],
      ]) {
        const s = b.vertexCount;
        b.tint(1);
        addBevelBox(b, [-0.035, -0.035, 0], [0.035, 0.035, 0.07], 0.006, { mat: m });
        b.tint(0.95);
        addPanel(b, arc(0, 0.035, 0.019, 0, TAU * (9 / 10), 9), -0.0365, -0.034, { mat: 3 });
        b.place(s, [x, y, z], a);
      }
      break;
    case 'BASKET':
      for (let i = 0; i < 9; i++) {
        const r = 0.15 + 0.05 * (i / 8);
        const p: Vec3[] = [];
        for (let k = 0; k <= 18; k++)
          p.push([
            Math.cos((TAU * k) / 18) * (r + 0.006 * ((k + i) % 2)),
            Math.sin((TAU * k) / 18) * (r + 0.006 * ((k + i) % 2)) * 0.8,
            0.013 + i * 0.024,
          ]);
        b.tint(rng.range(0.75, 1));
        addTube(b, p, 0.014, 5, { mat: 9, smooth: true, caps: false });
      }
      b.tint(0.4);
      addDrum(b, [0, 0, 0], 0.14, 0.14, 0.01, roundSides(0.14), { mat: 9 });
      b.tint(1);
      addTube(
        b,
        arc(0, 0.2, 0.19, 0, Math.PI, 12).map(([x, z]): Vec3 => [x, 0, z]),
        0.011,
        6,
        { mat: 9, smooth: true },
      );
      addCushion(b, [-0.15, -0.12, 0.12], [0.15, 0.12, 0.235], 13, 0.5);
      break;
    case 'TOOLBOX':
      b.tint(1);
      addBevelBox(b, [-0.21, -0.1, 0], [0.21, 0.1, 0.15], 0.008, { mat: 8 });
      addPanel(
        b,
        [
          [-0.21, 0.15],
          [0.21, 0.15],
          [0.18, 0.2],
          [-0.18, 0.2],
        ],
        -0.08,
        0.08,
        { mat: 8 },
      );
      addTube(
        b,
        [
          [-0.09, 0, 0.2],
          [-0.09, 0, 0.245],
          [0.09, 0, 0.245],
          [0.09, 0, 0.2],
        ],
        0.008,
        6,
        { mat: 7, smooth: true },
      );
      for (const x of [-0.13, 0.13]) box(b, [x - 0.018, -0.107, 0.1], [x + 0.018, -0.1, 0.16], 7);
      break;
    case 'PAINT_TINS':
      for (const [x, y, z, m] of [
        [-0.09, 0, 0, 10],
        [0.08, 0.02, 0, 8],
        [-0.01, 0.01, 0.15, 2],
      ]) {
        const s = b.vertexCount;
        b.tint(1);
        addTurned(
          b,
          [
            [0, 0],
            [0.07, 0],
            [0.07, 0.14],
            [0.074, 0.143],
            [0.074, 0.15],
            [0.066, 0.15],
            [0.064, 0.143],
            [0, 0.143],
          ],
          { mat: 7 },
        );
        addTurned(
          b,
          [
            [0.0705, 0.025],
            [0.0712, 0.027],
            [0.0712, 0.11],
            [0.0705, 0.112],
          ],
          { mat: m },
        );
        offset(b, s, [x, y, z]);
      }
      addTube(
        b,
        [
          [0.1, -0.1, 0.012],
          [0.24, -0.13, 0.012],
        ],
        0.009,
        6,
        { mat: 4, smooth: true },
      );
      box(b, [0.23, -0.155, 0.002], [0.3, -0.115, 0.018], 6);
      break;
    case 'LANTERN':
      stormLantern(b, { iron: 6, brass: 5, wood: 4, flame: 11, glass: 14 });
      break;
    case 'TELEVISION':
      b.tint(0.95);
      addBevelBox(b, [-0.34, -0.17, 0.05], [0.34, 0.2, 0.52], 0.02, { mat: 4 });
      addPanel(
        b,
        [
          [-0.3, 0.11],
          [0.15, 0.11],
          [0.16, 0.13],
          [0.16, 0.45],
          [0.15, 0.47],
          [-0.3, 0.47],
          [-0.31, 0.45],
          [-0.31, 0.13],
        ],
        -0.185,
        -0.165,
        { mat: 6 },
      );
      b.tint(1);
      addPanel(
        b,
        [
          [-0.27, 0.14],
          [0.12, 0.14],
          [0.13, 0.16],
          [0.13, 0.42],
          [0.12, 0.44],
          [-0.27, 0.44],
          [-0.28, 0.42],
          [-0.28, 0.16],
        ],
        -0.192,
        -0.18,
        { mat: 12 },
      );
      for (const z of [0.4, 0.31]) {
        const s = b.vertexCount;
        addTurned(
          b,
          [
            [0, 0],
            [0.03, 0],
            [0.025, 0.02],
            [0, 0.022],
          ],
          { mat: 5 },
        );
        tipX(b, s, Math.PI / 2, [0.25, -0.17, z]);
      }
      for (let i = 0; i < 5; i++) box(b, [0.2, -0.175, 0.13 + i * 0.022], [0.3, -0.168, 0.14 + i * 0.022], 6);
      for (const x of [-1, 1]) {
        addTube(
          b,
          [
            [x * 0.28, -0.1, 0.06],
            [x * 0.31, -0.14, 0],
          ],
          0.012,
          6,
          { mat: 6 },
        );
        addTube(
          b,
          [
            [x * 0.28, 0.13, 0.06],
            [x * 0.31, 0.17, 0],
          ],
          0.012,
          6,
          { mat: 6 },
        );
        addTube(
          b,
          [
            [0, 0.05, 0.52],
            [x * 0.18, 0.06, 0.86],
          ],
          0.004,
          5,
          { mat: 7 },
        );
      }
      break;
    case 'CUSHION':
      addCushion(b, [-0.22, -0.22, 0], [0.22, 0.22, 0.13], 13, 0.7);
      break;
    default: {
      b.tint(0.95);
      addBevelBox(b, [-0.18, -0.18, 0], [0.18, 0.18, 0.13], 0.012, { mat: 4 });
      addDrum(b, [0, 0, 0.13], 0.15, 0.15, 0.012, roundSides(0.15), { mat: 6 });
      b.tint(1);
      addDrum(b, [0, 0, 0.14], 0.045, 0.045, 0.005, roundSides(0.045), { mat: 0 });
      addTube(
        b,
        [
          [0.14, 0.14, 0.13],
          [0.14, 0.15, 0.24],
          [0.06, 0.12, 0.27],
          [0.03, 0.06, 0.16],
        ],
        0.009,
        7,
        { mat: 5, smooth: true },
      );
      const s = b.vertexCount;
      addTurned(
        b,
        [
          [0.012, 0],
          [0.02, 0.1],
          [0.05, 0.2],
          [0.12, 0.28],
          [0.19, 0.32],
        ],
        { mat: 5 },
      );
      addTurned(
        b,
        [
          [0.188, 0.318],
          [0.118, 0.276],
          [0.046, 0.196],
          [0, 0.1],
        ],
        { mat: 5 },
      );
      tipX(b, s, 0.95, [0.13, 0.15, 0.24]);
      addTube(
        b,
        [
          [0.18, -0.04, 0.06],
          [0.23, -0.04, 0.06],
          [0.23, -0.08, 0.1],
        ],
        0.006,
        5,
        { mat: 7 },
      );
    }
  }
  b.tint(1);
  return b;
}

// ---------------------------------------------------------------- walls, ceilings, light

const PICTURES = ['LANDSCAPE', 'SEA', 'FLOWER', 'PORTRAIT', 'MAP', 'ALPHABET', 'MIRROR'] as const;

/** Slots: wood, paper, ceramic_b, leaf_b, food, black, cloth, steel. A framed picture: middle at the origin, back at y = 0. */
export function buildPicture(o: {
  width: number;
  height: number;
  motif: (typeof PICTURES)[number];
  seed: number;
}): Shape {
  const b = new Shape();
  const rng = new Rng(o.seed, 0x7063);
  const [w, h] = [o.width / 2, o.height / 2];
  const t = Math.min(0.045, Math.min(w, h) * 0.2);
  if (o.motif !== 'MAP' && o.motif !== 'ALPHABET')
    for (const [a, c, e, f] of [
      [-w, w, -h, -h + t],
      [-w, w, h - t, h],
      [-w, -w + t, -h + t, h - t],
      [w - t, w, -h + t, h - t],
    ]) {
      b.tint(e < 0 && f < 0 ? 0.9 : 1);
      addBevelBox(b, [a, -0.028, e], [c, 0, f], 0.006, { mat: 0 });
    }
  else
    for (const z of [-h - 0.012, h - 0.012]) box(b, [-w - 0.03, -0.02, z], [w + 0.03, 0, z + 0.024], 0, 0.9);
  const iw = w - t;
  const ih = h - t;
  const fill = (line: Vec2[], mat: number, k: number, s = 1) => {
    b.tint(s);
    b.face(
      line.map(([x, z]) =>
        b.vert([Math.max(-iw, Math.min(iw, x)), -0.006 - k * 0.0012, Math.max(-ih, Math.min(ih, z))]),
      ),
      mat,
      false,
    );
  };
  const rect = (x0: number, z0: number, x1: number, z1: number, mat: number, k: number, s = 1) =>
    fill(
      [
        [x0, z0],
        [x1, z0],
        [x1, z1],
        [x0, z1],
      ],
      mat,
      k,
      s,
    );
  if (o.motif === 'MIRROR') {
    rect(-iw, -ih, iw, ih, 7, 0, 1);
    return b;
  }
  rect(-iw, -ih, iw, ih, 1, 0);
  const hill = (base: number, amp: number, mat: number, k: number, s: number, f: number) => {
    const p: Vec2[] = [
      [-iw, -ih],
      [iw, -ih],
    ];
    for (let i = 0; i <= 10; i++) {
      const x = iw - (2 * iw * i) / 10;
      p.push([x, ih * (base + amp * Math.sin((x / iw) * f + o.seed))]);
    }
    fill(p, mat, k, s);
  };
  if (o.motif === 'LANDSCAPE') {
    rect(-iw, -ih * 0.2, iw, ih, 2, 1, 0.95);
    fill(arc(iw * 0.4, ih * 0.5, Math.min(iw, ih) * 0.2, 0, TAU, 10), 4, 2);
    hill(0.1, 0.16, 2, 3, 0.62, 2.6);
    hill(-0.15, 0.14, 3, 4, 0.7, 3.4);
    hill(-0.45, 0.12, 3, 5, 1, 2.1);
  } else if (o.motif === 'SEA') {
    rect(-iw, -ih * 0.1, iw, ih, 1, 1, 0.98);
    rect(-iw, -ih, iw, -ih * 0.1, 2, 2, 0.8);
    hill(-0.45, 0.05, 2, 3, 0.62, 9);
    const c = -iw * 0.15;
    fill(
      [
        [c - iw * 0.3, -ih * 0.12],
        [c + iw * 0.3, -ih * 0.12],
        [c + iw * 0.4, ih * 0.06],
        [c - iw * 0.4, ih * 0.06],
      ],
      0,
      4,
      0.7,
    );
    fill(
      [
        [c - iw * 0.02, ih * 0.1],
        [c + iw * 0.36, ih * 0.1],
        [c - iw * 0.02, ih * 0.78],
      ],
      6,
      4,
    );
    fill(
      [
        [c - iw * 0.3, ih * 0.1],
        [c - iw * 0.05, ih * 0.1],
        [c - iw * 0.05, ih * 0.62],
      ],
      1,
      4,
      0.9,
    );
  } else if (o.motif === 'FLOWER') {
    const r = Math.min(iw, ih);
    fill(
      [
        [-0.012, -ih * 0.8],
        [0.012, -ih * 0.8],
        [0.012, ih * 0.2],
        [-0.012, ih * 0.2],
      ],
      3,
      2,
      0.7,
    );
    fill(
      [
        [0, -ih * 0.5],
        [r * 0.5, -ih * 0.3],
        [r * 0.1, -ih * 0.2],
      ],
      3,
      2,
      0.9,
    );
    for (let i = 0; i < 7; i++)
      fill(
        arc(
          Math.cos((TAU * i) / 7) * r * 0.27,
          ih * 0.25 + Math.sin((TAU * i) / 7) * r * 0.27,
          r * 0.18,
          0,
          TAU,
          8,
        ),
        6,
        3 + (i % 2),
        0.85 + 0.15 * (i % 2),
      );
    fill(arc(0, ih * 0.25, r * 0.15, 0, TAU, 9), 4, 6);
  } else if (o.motif === 'PORTRAIT') {
    const r = Math.min(iw, ih);
    rect(-iw, -ih, iw, ih, 3, 1, 0.55);
    fill([...arc(0, -ih, r * 0.75, 0, Math.PI, 10, r * 0.75)], 2, 2, 0.8);
    fill(arc(0, r * 0.2, r * 0.33, 0, TAU, 14, r * 0.4), 4, 3, 0.95);
    fill([...arc(0, r * 0.32, r * 0.37, 0.05, Math.PI - 0.05, 10, r * 0.36)], 5, 4);
  } else if (o.motif === 'MAP') {
    rect(-iw * 0.98, -ih * 0.96, iw * 0.98, ih * 0.96, 2, 1, 1);
    for (let i = 0; i < 6; i++) {
      const c: Vec2 = [
        -iw * 0.62 + (i % 3) * iw * 0.6 + rng.spread(iw * 0.1),
        (i < 3 ? 0.4 : -0.36) * ih + rng.spread(ih * 0.1),
      ];
      const p: Vec2[] = [];
      for (let k = 0; k < 11; k++) {
        const r = rng.range(0.6, 1.15);
        p.push([
          c[0] + Math.cos((TAU * k) / 11) * iw * 0.24 * r,
          c[1] + Math.sin((TAU * k) / 11) * ih * 0.3 * r,
        ]);
      }
      fill(p, [3, 4, 6][i % 3], 2, 0.95);
    }
  } else {
    const cols = 6;
    const rows = 4;
    for (let r = 0; r < rows; r++)
      for (let c = 0; c < cols; c++) {
        const x = -iw + (2 * iw * (c + 0.5)) / cols;
        const z = ih - (2 * ih * (r + 0.5)) / rows;
        const [u, v] = [(iw / cols) * 0.8, (ih / rows) * 0.8];
        rect(x - u, z - v, x + u, z + v, [2, 4, 6, 3][(r * 5 + c) % 4], 1, 0.95);
        const g = rng.int(0, 2);
        if (g === 0)
          fill(
            [
              [x - u * 0.5, z - v * 0.6],
              [x, z + v * 0.7],
              [x + u * 0.5, z - v * 0.6],
            ],
            1,
            2,
          );
        else if (g === 1) fill(arc(x, z, v * 0.55, 0, TAU, 9), 1, 2);
        else rect(x - u * 0.35, z - v * 0.6, x + u * 0.1, z + v * 0.6, 1, 2);
      }
  }
  b.tint(1);
  return b;
}

/** Slots: wood, paper, black, brass. A wall clock: middle at the origin, back at y = 0. */
export function buildWallClock(o: { radius: number; pendulum: boolean }): Shape {
  const b = new Shape();
  const r = o.radius;
  if (o.pendulum) {
    b.tint(0.92);
    addBevelBox(b, [-r * 1.15, -0.1, -r * 3.4], [r * 1.15, 0, r * 1.2], 0.012, { mat: 0 });
    addPanel(
      b,
      [
        [-r * 1.35, r * 1.2],
        [r * 1.35, r * 1.2],
        [0, r * 2],
      ],
      -0.12,
      0,
      { mat: 0 },
    );
    b.tint(0.45);
    addPanel(
      b,
      [
        [-r * 0.8, -r * 3.1],
        [r * 0.8, -r * 3.1],
        [r * 0.8, -r * 1.25],
        [-r * 0.8, -r * 1.25],
      ],
      -0.103,
      -0.09,
      { mat: 2 },
    );
    b.tint(1);
    addTube(
      b,
      [
        [0, -0.108, -r * 1.25],
        [0, -0.108, -r * 2.5],
      ],
      0.004,
      4,
      { mat: 3 },
    );
    addPanel(b, arc(0, -r * 2.55, r * 0.32, 0, TAU * (13 / 14), 13), -0.114, -0.104, { mat: 3 });
  }
  const y = o.pendulum ? -0.1 : 0;
  b.tint(1);
  const s = b.vertexCount;
  addTurned(
    b,
    [
      [0, 0],
      [r, 0],
      [r, 0.03],
      [r * 0.9, 0.045],
      [r * 0.86, 0.03],
    ],
    { mat: 0 },
  );
  addDrum(b, [0, 0, 0.022], r * 0.87, r * 0.87, 0.008, 24, { mat: 1 });
  tipX(b, s, Math.PI / 2, [0, y, 0]);
  for (let k = 0; k < 12; k++) {
    const a = (TAU * k) / 12;
    addTube(
      b,
      [
        [Math.sin(a) * r * 0.68, y - 0.032, Math.cos(a) * r * 0.68],
        [Math.sin(a) * r * 0.8, y - 0.032, Math.cos(a) * r * 0.8],
      ],
      r * 0.018,
      4,
      { mat: 2 },
    );
  }
  for (const [a, l, w] of [
    [1.05, 0.45, 0.035],
    [-0.3, 0.68, 0.022],
  ])
    addTube(
      b,
      [
        [0, y - 0.036, 0],
        [Math.sin(a) * r * l, y - 0.036, Math.cos(a) * r * l],
      ],
      r * w,
      4,
      { mat: 2 },
    );
  return b;
}

const LAMPS = ['FLOOR', 'TABLE', 'PENDANT', 'DESK', 'BULB'] as const;

/** Slots: brass, lamp (lit shade) or cloth_b, black, ceramic_b. A PENDANT or BULB hangs: its top is at z = 0. */
export function buildLamp(o: { form: (typeof LAMPS)[number]; height: number; lit: boolean }): Shape {
  const b = new Shape();
  const h = o.height;
  const shade = (z0: number, z1: number, r0: number, r1: number) => {
    b.tint(1, 0.97, 0.9);
    addTurned(
      b,
      [
        [r0, z0],
        [r1, z1],
      ],
      { mat: 1 },
    );
    b.tint(0.9);
    addTurned(
      b,
      [
        [r1 - 0.004, z1],
        [r0 - 0.004, z0],
      ],
      { mat: 1 },
    );
    b.tint(1);
  };
  switch (o.form) {
    case 'FLOOR':
      addTurned(
        b,
        [
          [0, 0],
          [0.15, 0],
          [0.15, 0.015],
          [0.03, 0.035],
          [0.013, 0.06],
          [0.011, h * 0.5],
          [0.018, h * 0.51],
          [0.011, h * 0.52],
          [0.011, h - 0.12],
          [0, h - 0.12],
        ],
        { mat: 0 },
      );
      shade(h - 0.3, h, 0.22, 0.13);
      break;
    case 'TABLE':
      addTurned(
        b,
        [
          [0, 0],
          [0.07, 0],
          [0.072, 0.012],
          [0.05, 0.03],
          [0.08, h * 0.22],
          [0.055, h * 0.42],
          [0.016, h * 0.5],
          [0.01, h * 0.7],
          [0, h * 0.7],
        ],
        { mat: 3 },
      );
      shade(h * 0.55, h, 0.15, 0.09);
      break;
    case 'PENDANT':
      addTube(
        b,
        [
          [0, 0, 0],
          [0, 0, -h + 0.18],
        ],
        0.004,
        5,
        { mat: 2 },
      );
      addDrum(b, [0, 0, -0.03], 0.05, 0.05, 0.03, roundSides(0.05), { mat: 0 });
      addTurned(
        b,
        [
          [0.21, -h],
          [0.2, -h + 0.03],
          [0.09, -h + 0.13],
          [0.03, -h + 0.18],
          [0, -h + 0.18],
        ],
        { mat: 0 },
      );
      b.tint(1);
      addTurned(
        b,
        [
          [0, -h + 0.12],
          [0.08, -h + 0.12],
          [0.2, -h + 0.006],
        ],
        { mat: 1 },
      );
      addIcoSphere(b, [0, 0, -h + 0.045], [0.035, 0.035, 0.04], 2, { mat: 1, smooth: true });
      break;
    case 'DESK': {
      addTurned(
        b,
        [
          [0, 0],
          [0.08, 0],
          [0.08, 0.014],
          [0.02, 0.025],
          [0, 0.025],
        ],
        { mat: 0 },
      );
      addTube(
        b,
        [
          [0, 0, 0.02],
          [0.06, 0, h * 0.55],
          [-0.08, 0, h * 0.95],
        ],
        0.006,
        6,
        { mat: 0, smooth: true },
      );
      const s = b.vertexCount;
      addTurned(
        b,
        [
          [0.02, 0.05],
          [0.035, 0.02],
          [0.075, -0.05],
        ],
        { mat: 0 },
      );
      addTurned(
        b,
        [
          [0.071, -0.05],
          [0.032, 0.018],
          [0, 0.03],
        ],
        { mat: 1 },
      );
      tipY(b, s, 0.5, [-0.09, 0, h * 0.95]);
      break;
    }
    default:
      addTube(
        b,
        [
          [0, 0, 0],
          [0, 0, -h + 0.09],
        ],
        0.004,
        5,
        { mat: 2 },
      );
      addDrum(b, [0, 0, -h + 0.07], 0.018, 0.016, 0.05, roundSides(0.018), { mat: 2 });
      addIcoSphere(b, [0, 0, -h + 0.035], [0.034, 0.034, 0.04], 2, { mat: 1, smooth: true });
  }
  return b;
}

/** Slots: trim, cloth_b (curtains), iron, wood. A window seen from inside: foot of the opening at the origin, the wall's face at y = 0. */
export function buildRoomWindow(o: {
  width: number;
  height: number;
  panes: [number, number];
  curtains: 'NONE' | 'OPEN' | 'HALF';
  round: boolean;
  seed: number;
}): Shape {
  const b = new Shape();
  const rng = new Rng(o.seed, 0x7277);
  const [w, h] = [o.width / 2, o.height];
  const y = 0.13;
  const t = 0.045;
  if (o.round) {
    const r = w;
    for (const [q, y0, y1, k] of [
      [r + 0.06, -0.03, 0.01, 0.09],
      [r, y - 0.02, y + 0.03, 0.05],
    ]) {
      const n = 24;
      for (let i = 0; i < n; i++) {
        const a0 = (TAU * i) / n;
        const a1 = (TAU * (i + 1)) / n;
        const P = (a: number, l: number): Vec2 => [Math.cos(a) * l, r + Math.sin(a) * l];
        b.tint(0.97);
        addPanel(b, [P(a0, q - k), P(a0, q), P(a1, q), P(a1, q - k)], y0, y1, { mat: 0 });
      }
    }
    for (const v of [0, 1]) {
      b.tint(0.95);
      addBox(
        b,
        v ? [-0.018, y - 0.015, 0] : [-r, y - 0.015, r - 0.018],
        v ? [0.018, y + 0.02, 2 * r] : [r, y + 0.02, r + 0.018],
        { mat: 0 },
      );
    }
    b.tint(1);
    return b;
  }
  const bar = (x0: number, x1: number, z0: number, z1: number, d = 0.05, s = 0.97) =>
    box(b, [x0, y - d, z0], [x1, y + 0.01, z1], 0, s);
  bar(-w, -w + t, 0, h);
  bar(w - t, w, 0, h);
  bar(-w + t, w - t, 0, t);
  bar(-w + t, w - t, h - t, h, 0.05, 0.85);
  bar(-t * 0.8, t * 0.8, t, h - t, 0.06);
  const [nx, nz] = o.panes;
  for (let i = 1; i < nx; i++)
    if (i * 2 !== nx) bar(-w + (o.width * i) / nx - 0.011, -w + (o.width * i) / nx + 0.011, t, h - t, 0.03);
  for (let i = 1; i < nz; i++) bar(-w + t, w - t, (h * i) / nz - 0.011, (h * i) / nz + 0.011, 0.03);
  // casing and sill on the wall
  for (const s of [-1, 1])
    box(b, [s > 0 ? w : -w - 0.085, -0.025, -0.02], [s > 0 ? w + 0.085 : -w, 0.004, h + 0.085], 0);
  box(b, [-w, -0.025, h], [w, 0.004, h + 0.085], 0);
  b.tint(1);
  addBevelBox(b, [-w - 0.12, -0.15, -0.045], [w + 0.12, y - 0.02, 0], 0.012, { mat: 0 });
  if (o.curtains !== 'NONE') {
    const top = h + 0.2;
    addTube(
      b,
      [
        [-w - 0.3, -0.09, top],
        [w + 0.3, -0.09, top],
      ],
      0.013,
      8,
      { mat: 3, smooth: true },
    );
    for (const s of [-1, 1]) {
      addIcoSphere(b, [s * (w + 0.32), -0.09, top], [0.028, 0.028, 0.028], 1, { mat: 3, smooth: true });
      // folds that run together at the tie
      const cw = o.curtains === 'HALF' ? w * 0.72 : w * 0.34;
      const outer = s * (w + 0.24);
      const n = 26;
      const rows = 9;
      const grid: number[][] = [];
      const low = -0.35;
      const phase = rng.range(0, TAU);
      for (let j = 0; j <= rows; j++) {
        const v = j / rows;
        const z = top - 0.01 - (top - low) * v;
        const tie = 1 - 0.42 * Math.exp(-(((v - 0.62) / 0.2) ** 2));
        const row: number[] = [];
        for (let i = 0; i <= n; i++) {
          const u = i / n;
          const f = Math.sin(u * TAU * 4.5 + phase);
          b.tint(0.8 + 0.2 * f * (0.6 + 0.4 * v));
          row.push(b.vert([outer - s * (0.02 + cw + 0.22) * u * tie, -0.09 + 0.03 * f * (0.6 + 0.4 * v), z]));
        }
        grid.push(row);
      }
      for (let j = 0; j < rows; j++)
        for (let i = 0; i < n; i++) {
          const f = [grid[j + 1][i], grid[j + 1][i + 1], grid[j][i + 1], grid[j][i]];
          b.face(s > 0 ? f.reverse() : f, 1, true);
        }
    }
  }
  b.tint(1);
  return b;
}

/** Slots: door, trim, brass. A panelled door seen from inside, closed; the wall's face at y = 0. */
export function buildRoomDoor(o: {
  width: number;
  height: number;
  style: 'PANEL' | 'PLANK';
  leaf: boolean;
}): Shape {
  const b = new Shape();
  const [w, h] = [o.width / 2, o.height];
  if (o.leaf) roomDoorLeaf(b, o);
  for (const s of [-1, 1])
    box(b, [s > 0 ? w : -w - 0.09, -0.028, 0], [s > 0 ? w + 0.09 : -w, 0.05, h + 0.09], 1);
  box(b, [-w, -0.028, h], [w, 0.05, h + 0.09], 1);
  // what a leaf of its own closes against
  if (!o.leaf) {
    for (const s of [-1, 1]) box(b, [s > 0 ? w - 0.025 : -w, 0.078, 0], [s > 0 ? w : -w + 0.025, 0.1, h], 1);
    box(b, [-w, 0.078, h - 0.025], [w, 0.1, h], 1);
  }
  return b;
}

/** Slots: wood_c, trim, brass. The leaf of such a door by itself: its hinge is the Z axis, it lies along +X. */
export function buildRoomDoorLeaf(o: { width: number; height: number; style: 'PANEL' | 'PLANK' }): Shape {
  const b = new Shape();
  roomDoorLeaf(b, o, true);
  // the hinge is at the face towards the room: open, the leaf stands clear of its frame
  b.place(0, [o.width / 2, -LEAF_Y, 0]);
  return b;
}

/** How far the leaf lies in the wall (m). */
const LEAF_Y = 0.03;

/** The leaf in its frame; `both`: with a back that can be looked at. */
function roomDoorLeaf(
  b: Shape,
  o: { width: number; height: number; style: 'PANEL' | 'PLANK' },
  both = false,
): void {
  const [w, h] = [o.width / 2, o.height];
  const y = LEAF_Y;
  if (o.style === 'PANEL') {
    box(b, [-w, y, 0.008], [w, y + 0.04, h], 0, 0.86);
    const st = 0.11;
    for (const [a, c, e, f] of [
      [-w, -w + st, 0.008, h],
      [w - st, w, 0.008, h],
      [-st / 2, st / 2, 0.2, h - st],
      [-w + st, w - st, 0.008, 0.2],
      [-w + st, w - st, h * 0.44, h * 0.44 + st],
      [-w + st, w - st, h - st, h],
    ])
      box(b, [a, y - 0.014, e], [c, y, f], 0);
    for (const s of [-1, 1])
      for (const [z0, z1] of [
        [0.2, h * 0.44],
        [h * 0.44 + st, h - st],
      ]) {
        const x0 = s > 0 ? st / 2 : -w + st;
        const x1 = s > 0 ? w - st : -st / 2;
        b.tint(0.98);
        addBevelBox(b, [x0 + 0.03, y - 0.008, z0 + 0.03], [x1 - 0.03, y + 0.01, z1 - 0.03], 0.007, {
          mat: 0,
        });
      }
  } else {
    const n = Math.round(o.width / 0.15);
    for (let i = 0; i < n; i++)
      box(
        b,
        [-w + (o.width * i) / n + 0.003, y, 0.008],
        [-w + (o.width * (i + 1)) / n - 0.003, y + 0.04, h],
        0,
        0.82 + 0.18 * ((i * 7) % 5) * 0.25,
      );
    for (const z of [0.25, h - 0.3]) box(b, [-w + 0.03, y - 0.025, z], [w - 0.03, y, z + 0.11], 0, 0.92);
  }
  for (const side of both ? [1, -1] : [1]) {
    const s = b.vertexCount;
    b.tint(1);
    addTurned(
      b,
      [
        [0, 0],
        [0.026, 0],
        [0.026, 0.006],
        [0.009, 0.01],
        [0.009, 0.035],
        [0.026, 0.045],
        [0.022, 0.066],
        [0, 0.07],
      ],
      { mat: 2 },
    );
    tipX(b, s, (side * Math.PI) / 2, [w - 0.065, side > 0 ? y - 0.014 : y + 0.04, 1.0]);
  }
}

/** Slots: wood, book, book_b, book_c, ceramic, ceramic_b, food, leaf_b. A board on the wall with things on it; its top at z = 0. */
export function buildWallShelf(o: {
  width: number;
  items: 'BOOKS' | 'CROCKERY' | 'MIXED';
  seed: number;
}): Shape {
  const b = new Shape();
  const rng = new Rng(o.seed, 0x7773);
  const w = o.width / 2;
  b.tint(1);
  addBevelBox(b, [-w, -0.2, -0.028], [w, 0, 0], 0.005, { mat: 0 });
  for (const x of [-w * 0.75, w * 0.75]) addPanelX(b, x);
  let x = -w + 0.04;
  while (x < w - 0.1) {
    const kind = o.items === 'MIXED' ? rng.pick(['BOOKS', 'CROCKERY'] as const) : o.items;
    if (kind === 'BOOKS') {
      const end = Math.min(w - 0.04, x + rng.range(0.16, 0.36));
      while (x < end) {
        const t = rng.range(0.018, 0.045);
        b.tint(rng.range(0.7, 1));
        addBox(b, [x, -0.165, 0], [x + t - 0.0015, -0.01, rng.range(0.16, 0.235)], { mat: rng.int(1, 3) });
        x += t;
      }
      x += 0.05;
    } else {
      const s = b.vertexCount;
      const k = rng.int(0, 3);
      b.tint(1);
      if (k === 0) cup(b, 0.04, 0.085, 5, true);
      else if (k === 1)
        addTurned(
          b,
          [
            [0, 0],
            [0.045, 0],
            [0.05, 0.012],
            [0.05, 0.115],
            [0.038, 0.13],
            [0, 0.13],
          ],
          { mat: rng.pick([4, 5, 6]) },
        );
      else if (k === 2)
        for (let i = 0; i < 4; i++)
          addTurned(
            b,
            [
              [0, i * 0.016],
              [0.05, i * 0.016],
              [0.075, 0.025 + i * 0.016],
              [0.073, 0.028 + i * 0.016],
              [0, 0.012 + i * 0.016],
            ],
            { mat: 4 },
          );
      else {
        addTurned(
          b,
          [
            [0, 0],
            [0.04, 0],
            [0.055, 0.08],
            [0, 0.08],
          ],
          { mat: 5 },
        );
        for (let i = 0; i < 16; i++) {
          const a = i * 2.4;
          const r = rng.range(0.05, 0.13);
          const z = 0.1 + rng.range(0, 0.1) - r * 0.4;
          b.tint(rng.range(0.65, 1));
          const [c, d] = [Math.cos(a), Math.sin(a)];
          b.face(
            [
              b.vert([0, 0, 0.08]),
              b.vert([c * r * 0.5 - d * 0.02, d * r * 0.5 + c * 0.02, z + 0.05]),
              b.vert([c * r, Math.min(0.07, d * r), z]),
              b.vert([c * r * 0.5 + d * 0.02, d * r * 0.5 - c * 0.02, z + 0.04]),
            ],
            7,
            false,
          );
        }
      }
      offset(b, s, [x + 0.07, -0.1, 0]);
      x += 0.17;
    }
  }
  b.tint(1);
  return b;
}

function addPanelX(b: Shape, x: number): void {
  b.tint(0.88);
  const s = b.vertexCount;
  addPanel(
    b,
    [
      [0, 0],
      [0.16, 0],
      [0.13, -0.03],
      [0.05, -0.07],
      [0.02, -0.16],
      [0, -0.16],
    ],
    -0.011,
    0.011,
    { mat: 0 },
  );
  b.place(s, [x, 0, -0.028], -Math.PI / 2);
}

/** Slots: clay, leaf_b, soil, bark. A plant in a pot. */
export function buildPottedPlant(o: {
  height: number;
  form: 'BUSHY' | 'LONG' | 'SMALL';
  seed: number;
}): Shape {
  const b = new Shape();
  const rng = new Rng(o.seed, 0x7070);
  const h = o.height;
  const r = Math.min(0.2, h * 0.17 + 0.02);
  const p = r * 1.6;
  b.tint(1);
  addTurned(
    b,
    [
      [0, 0],
      [r * 0.72, 0],
      [r * 0.95, p * 0.82],
      [r * 1.08, p * 0.83],
      [r * 1.08, p],
      [r * 0.94, p],
      [r * 0.9, p * 0.85],
    ],
    { mat: 0 },
  );
  addDrum(b, [0, 0, p * 0.78], r * 0.9, r * 0.9, p * 0.1, 14, { mat: 2 });
  const blades = o.form === 'LONG' ? 14 : o.form === 'BUSHY' ? 34 : 18;
  for (let i = 0; i < blades; i++) {
    const a = i * 2.39996 + rng.spread(0.3);
    const [c, d] = [Math.cos(a), Math.sin(a)];
    const top = h - p;
    if (o.form === 'LONG') {
      // stiff leaves that bend outwards at their tips
      const l = top * rng.range(0.6, 1);
      const out = rng.range(0.1, 0.42) * top;
      const w = 0.028 + 0.02 * h;
      const rows = [0, 0.35, 0.7, 1].map((t) => {
        const k = [0.6, 1, 0.75, 0.05][Math.round(t * 3)] * w;
        const m: Vec3 = [
          c * (r * 0.3 + out * t * t),
          d * (r * 0.3 + out * t * t),
          p + l * (t - 0.18 * t * t * t),
        ];
        b.tint((0.6 + 0.4 * t) * 0.98);
        const e = [
          b.vert([m[0] - d * k, m[1] + c * k, m[2] + k * 0.25]),
          0,
          b.vert([m[0] + d * k, m[1] - c * k, m[2] + k * 0.25]),
        ];
        b.tint((0.5 + 0.35 * t) * 0.98);
        e[1] = b.vert(m);
        return e;
      });
      for (let j = 0; j < 3; j++)
        for (const s of [0, 1])
          b.face([rows[j][s], rows[j][s + 1], rows[j + 1][s + 1], rows[j + 1][s]], 1, true);
    } else {
      const t = (i + 0.5) / blades;
      const q =
        o.form === 'SMALL'
          ? r * 0.9
          : (0.12 + 0.88 * Math.sin(Math.PI * Math.min(1, t * 0.9 + 0.12))) * h * 0.3;
      const z = p + top * (0.12 + 0.82 * t);
      const l = (o.form === 'SMALL' ? 0.35 : 0.24) * h * rng.range(0.7, 1.1);
      const m: Vec3 = [c * q * 0.5, d * q * 0.5, z];
      const e: Vec3 = [c * (q * 0.5 + l), d * (q * 0.5 + l), z + l * rng.range(-0.3, 0.3)];
      const w = l * 0.3;
      const mid: Vec3 = [(m[0] + e[0]) / 2, (m[1] + e[1]) / 2, (m[2] + e[2]) / 2 + l * 0.16];
      const s = rng.range(0.62, 1) * (0.7 + 0.3 * t);
      b.tint(s * 0.8);
      const v0 = b.vert(m);
      const v2 = b.vert(e);
      b.tint(s);
      const v1 = b.vert([mid[0] - d * w, mid[1] + c * w, mid[2] + w * 0.2]);
      const v3 = b.vert([mid[0] + d * w, mid[1] - c * w, mid[2] + w * 0.2]);
      b.tint(s * 0.75);
      const vm = b.vert(mid);
      b.face([v0, vm, v1], 1, false);
      b.face([vm, v2, v1], 1, false);
      b.face([v0, v3, vm], 1, false);
      b.face([v3, v2, vm], 1, false);
      if (o.form === 'BUSHY' && i % 3 === 0) {
        b.tint(0.8);
        addTube(b, [[0, 0, p], [m[0] * 0.4, m[1] * 0.4, (p + z) / 2], m], 0.006, 4, { mat: 3 });
      }
    }
  }
  b.tint(1);
  return b;
}

export const THING_PROPS: readonly SetPropDef[] = [
  prop({
    id: 'tableware',
    name: 'Tableware',
    category: 'KITCHEN',
    description:
      'One piece for a table or a shelf: cup, plate, teapot, place setting, fruit bowl, bread, vase of flowers, bottle, jar, pot, pan, candle',
    params: { item: choice(TABLEWARE, 'CUP', 'Which'), seed: seed() },
    slots: [
      'ceramic',
      'ceramic_b',
      'food',
      'food_b',
      'food_c',
      'bread',
      'wood',
      'steel',
      'leaf_b',
      'petal_b',
      'bottle',
      'lamp',
      'paper',
    ],
    build: buildTableware,
  }),
  prop({
    id: 'thing',
    name: 'Thing',
    category: 'THINGS',
    description:
      'One thing for a table, a shelf or the floor: books, papers, radio, globe, clock, teddy bear, blocks, basket, toolbox, lantern, television, gramophone',
    params: { item: choice(OBJECTS, 'BOOKS', 'Which'), seed: seed() },
    slots: [
      'book',
      'book_b',
      'book_c',
      'paper',
      'wood',
      'brass',
      'black',
      'steel',
      'plastic',
      'cork',
      'ceramic_b',
      'lamp',
      'screen',
      'fabric_b',
      'lamp_glass',
    ],
    crease: 0.8,
    build: buildThing,
  }),
  prop({
    id: 'picture',
    name: 'Picture',
    category: 'THINGS',
    description: 'Framed picture, map, alphabet chart or mirror for a wall; its middle is at the origin',
    params: {
      width: metres(0.1, 3, 0.6, 'Width'),
      height: metres(0.1, 2, 0.45, 'Height'),
      motif: choice(PICTURES, 'LANDSCAPE', 'What it shows'),
      seed: seed(),
    },
    slots: ['wood', 'paper', 'ceramic_b', 'leaf_b', 'food', 'black', 'cloth', 'steel'],
    build: buildPicture,
  }),
  prop({
    id: 'wall_clock',
    name: 'Wall Clock',
    category: 'THINGS',
    description: 'Round clock for a wall, or in a case with a pendulum',
    params: { radius: metres(0.08, 0.6, 0.16, 'Radius'), pendulum: flag(false, 'In a case with a pendulum') },
    slots: ['wood', 'paper', 'black', 'brass'],
    build: buildWallClock,
  }),
  prop({
    id: 'lamp',
    name: 'Lamp',
    category: 'LAMPS',
    description:
      'Floor lamp, table lamp, hanging lamp, desk lamp or bare bulb; hanging ones have their top at z = 0',
    params: {
      form: choice(LAMPS, 'TABLE', 'Which'),
      height: metres(0.2, 3, 0.45, 'Height, or how far it hangs down'),
      lit: flag(true, 'It burns'),
    },
    slots: ['brass', 'lamp', 'black', 'ceramic_b'],
    recolor: (p): Record<string, string> => (p.lit ? {} : { lamp: 'cloth_b' }),
    build: buildLamp,
  }),
  prop({
    id: 'room_window',
    name: 'Window from Inside',
    category: 'BUILDINGS',
    description: 'Window frame with casing, sill and curtains for an opening in a wall of a room',
    params: {
      width: metres(0.3, 3, 1.2, 'Width of the opening'),
      height: metres(0.3, 2.5, 1.4, 'Height of the opening'),
      panes: paneCount(),
      curtains: choice(['NONE', 'OPEN', 'HALF'] as const, 'OPEN', 'Curtains'),
      round: flag(false, 'Round (width is its diameter)'),
      seed: seed(),
    },
    slots: ['trim', 'curtain', 'iron', 'wood'],
    build: buildRoomWindow,
  }),
  prop({
    id: 'room_door',
    name: 'Door from Inside',
    category: 'BUILDINGS',
    description: 'Closed door with its frame, against the wall of a room',
    params: {
      width: metres(0.6, 1.8, 0.9, 'Width'),
      height: metres(1.5, 2.8, 2.05, 'Height'),
      style: choice(['PANEL', 'PLANK'] as const, 'PANEL', 'Panelled or of planks'),
      leaf: flag(true, 'The door itself; without it only the frame, for a room_door_leaf to hang in'),
    },
    slots: ['wood_c', 'trim', 'brass'],
    build: buildRoomDoor,
  }),
  prop({
    id: 'room_door_leaf',
    name: 'Leaf of a Room Door',
    category: 'BUILDINGS',
    description:
      'The door of a room without its frame: its hinge is the Z axis, so turning it about Z opens it (action.door)',
    params: {
      width: metres(0.6, 1.8, 0.9, 'Width'),
      height: metres(1.5, 2.8, 2.05, 'Height'),
      style: choice(['PANEL', 'PLANK'] as const, 'PANEL', 'Panelled or of planks'),
    },
    slots: ['wood_c', 'trim', 'brass'],
    build: buildRoomDoorLeaf,
  }),
  prop({
    id: 'wall_shelf',
    name: 'Wall Shelf',
    category: 'THINGS',
    description: 'Board on brackets with books or crockery; its top is at z = 0, the wall at y = 0',
    params: {
      width: metres(0.3, 3, 1, 'Width'),
      items: choice(['BOOKS', 'CROCKERY', 'MIXED'] as const, 'MIXED', 'What stands on it'),
      seed: seed(),
    },
    slots: ['wood', 'book', 'book_b', 'book_c', 'ceramic', 'ceramic_b', 'food', 'leaf_b'],
    build: buildWallShelf,
  }),
  prop({
    id: 'potted_plant',
    name: 'Potted Plant',
    category: 'PLANTS',
    description: 'House plant in a clay pot',
    params: {
      height: metres(0.15, 2.2, 0.8, 'Height with its pot'),
      form: choice(['BUSHY', 'LONG', 'SMALL'] as const, 'BUSHY', 'Bushy, with long stiff leaves, or small'),
      seed: seed(),
    },
    slots: ['clay', 'leaf_b', 'soil', 'bark'],
    build: buildPottedPlant,
  }),
];

function paneCount() {
  return z
    .tuple([z.number().int().min(1).max(6), z.number().int().min(1).max(6)])
    .default([4, 3])
    .describe('Panes across and up');
}
