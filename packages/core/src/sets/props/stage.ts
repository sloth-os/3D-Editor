import type { Vec2, Vec3 } from '../../math/types';
import { addIcoSphere, addLathe, addTube } from '../../generate/builder';
import { Rng } from '../../generate/random';
import { hexLinear } from '../palette';
import { Shape, addBeam, addBevelBox, addDrum, addPanel, arc } from '../shape';
import { choice, count, flag, metres, prop, seed, type SetPropDef } from './define';

/*
 * What a theatre works with: painted flats on braces or strings, lamps, trusses, loudspeakers, a
 * microphone, rows of seats.
 */

const TAU = Math.PI * 2;

/** The colour of paint for the vertices that follow. */
const paint = (b: Shape, hex: string, k = 1): void => {
  const c = hexLinear(hex);
  b.tint(c[0] * k, c[1] * k, c[2] * k);
};

export const FLATS = [
  'TREE',
  'FIR',
  'BUSH',
  'HOUSE',
  'HILLS',
  'WAVES',
  'CLOUD',
  'STAR',
  'MOON',
  'SUN',
] as const;
export type FlatForm = (typeof FLATS)[number];

/** Outline, colour and what is painted on it: for a flat of height 1. */
function flatDrawing(
  form: FlatForm,
  rng: Rng,
): { outline: Vec2[]; color: string; marks: { line: Vec2[]; color: string }[] } {
  const blob = (
    cx: number,
    cz: number,
    rx: number,
    rz: number,
    lobes: number,
    deep: number,
    n = 36,
  ): Vec2[] =>
    Array.from({ length: n }, (_, i) => {
      const a = (i / n) * TAU;
      const r = 1 - deep + deep * Math.abs(Math.sin((a * lobes) / 2)) ** 0.7;
      return [cx + Math.cos(a) * rx * r, cz + Math.sin(a) * rz * r];
    });
  const disc = (cx: number, cz: number, r: number, n = 24): Vec2[] => blob(cx, cz, r, r, 1, 0, n);
  switch (form) {
    case 'TREE': {
      const marks = [
        {
          line: [
            [-0.055, 0],
            [0.055, 0],
            [0.04, 0.42],
            [-0.04, 0.42],
          ] as Vec2[],
          color: '#8a5a3c',
        },
      ];
      for (let i = 0; i < 4; i++)
        marks.push({
          line: blob(rng.spread(0.17), 0.6 + rng.range(0, 0.22), 0.09, 0.07, 5, 0.25, 20),
          color: '#8fbf5f',
        });
      return { outline: blob(0, 0.68, 0.36, 0.33, 9, 0.2), color: '#5f9a4c', marks };
    }
    case 'FIR':
      return {
        outline: [
          [-0.04, 0],
          [0.04, 0],
          [0.04, 0.1],
          [0.3, 0.1],
          [0.16, 0.36],
          [0.24, 0.36],
          [0.11, 0.62],
          [0.17, 0.62],
          [0, 1],
          [-0.17, 0.62],
          [-0.11, 0.62],
          [-0.24, 0.36],
          [-0.16, 0.36],
          [-0.3, 0.1],
          [-0.04, 0.1],
        ],
        color: '#3f7a5c',
        marks: [0.12, 0.38, 0.64].map((z, i) => ({
          line: [
            [-0.2 + i * 0.05, z],
            [0.2 - i * 0.05, z],
            [0.14 - i * 0.04, z + 0.05],
            [-0.14 + i * 0.04, z + 0.05],
          ] as Vec2[],
          color: '#5b9a73',
        })),
      };
    case 'BUSH':
      return {
        outline: [...blob(0, 0.35, 0.95, 0.62, 13, 0.18, 44).map(([x, z]): Vec2 => [x, Math.max(0, z)])],
        color: '#6aa552',
        marks: [0, 1, 2].map((i) => ({
          line: blob(-0.45 + i * 0.45, 0.42, 0.12, 0.09, 5, 0.3, 20),
          color: '#e87a90',
        })),
      };
    case 'HOUSE':
      return {
        outline: [
          [-0.34, 0],
          [0.34, 0],
          [0.34, 0.58],
          [0.44, 0.56],
          [0.22, 0.82],
          [0.22, 0.98],
          [0.12, 0.98],
          [0.12, 0.92],
          [0, 1.02],
          [-0.44, 0.56],
          [-0.34, 0.58],
        ],
        color: '#efd9a8',
        marks: [
          {
            line: [
              [-0.45, 0.55],
              [0.45, 0.55],
              [0, 1.04],
            ],
            color: '#c4583f',
          },
          {
            line: [
              [-0.09, 0],
              [0.09, 0],
              [0.09, 0.26],
              [0, 0.32],
              [-0.09, 0.26],
            ],
            color: '#5d7fa8',
          },
          ...[-0.21, 0.21].map((x) => ({
            line: [
              [x - 0.07, 0.3],
              [x + 0.07, 0.3],
              [x + 0.07, 0.46],
              [x - 0.07, 0.46],
            ] as Vec2[],
            color: '#fff3c4',
          })),
          { line: disc(0, 0.7, 0.06), color: '#fff3c4' },
        ],
      };
    case 'HILLS':
      return {
        outline: [
          [-1.6, 0],
          [1.6, 0],
          ...Array.from({ length: 25 }, (_, i): Vec2 => {
            const x = 1.6 - (3.2 * i) / 24;
            return [
              x,
              0.03 +
                (0.42 + 0.3 * Math.sin(x * 2.1 + 0.6) + 0.14 * Math.sin(x * 4.7)) *
                  Math.sqrt(1 - (x / 1.62) ** 2),
            ];
          }),
        ],
        color: '#8fb86a',
        marks: [
          {
            line: [
              [-1.6, 0],
              [1.6, 0],
              ...Array.from({ length: 25 }, (_, i): Vec2 => {
                const x = 1.6 - (3.2 * i) / 24;
                return [x, 0.02 + (0.2 + 0.13 * Math.sin(x * 2.9 + 2)) * Math.sqrt(1 - (x / 1.62) ** 2)];
              }),
            ],
            color: '#6d9c55',
          },
        ],
      };
    case 'WAVES': {
      const crest = (h: number, k: number, d: number): Vec2[] => {
        const out: Vec2[] = [
          [-1.6, 0],
          [1.6, 0],
        ];
        for (let i = 0; i <= 64; i++) {
          const x = 1.6 - (3.2 * i) / 64;
          const f = ((((x + d) * k) % 1) + 1) % 1;
          out.push([x, h + 0.2 * (1 - f) ** 1.7]);
        }
        return out;
      };
      return {
        outline: crest(0.55, 2.2, 0),
        color: '#4f9cc4',
        marks: [{ line: crest(0.24, 2.2, 0.2), color: '#2f7aa8' }],
      };
    }
    case 'CLOUD':
      return {
        outline: blob(0, 0.5, 0.95, 0.46, 9, 0.24, 48),
        color: '#f4f7fb',
        marks: [{ line: blob(0.1, 0.36, 0.55, 0.14, 7, 0.2, 28), color: '#cfdcec' }],
      };
    case 'STAR':
      return {
        outline: Array.from({ length: 10 }, (_, i): Vec2 => {
          const a = Math.PI / 2 + (i / 10) * TAU;
          const r = i % 2 ? 0.21 : 0.5;
          return [Math.cos(a) * r, 0.5 + Math.sin(a) * r];
        }),
        color: '#ffd45e',
        marks: [],
      };
    case 'MOON':
      return {
        outline: [
          ...arc(0, 0.5, 0.5, -Math.PI * 0.42, Math.PI * 0.42 + 0, 14).map(([x, z]): Vec2 => [-x, z]),
          ...arc(0.17, 0.5, 0.42, Math.PI * 0.36, -Math.PI * 0.36, 12).map(([x, z]): Vec2 => [-x + 0.32, z]),
        ],
        color: '#ffe9a6',
        marks: [],
      };
    default:
      return {
        outline: Array.from({ length: 48 }, (_, i): Vec2 => {
          const a = (i / 48) * TAU;
          const r = i % 4 < 2 ? 0.5 : 0.39;
          return [Math.cos(a) * r, 0.5 + Math.sin(a) * r];
        }),
        color: '#ffb63d',
        marks: [{ line: disc(0, 0.5, 0.33), color: '#ffd76a' }],
      };
  }
}

const HUNG: readonly FlatForm[] = ['CLOUD', 'STAR', 'MOON', 'SUN'];

function buildFlat(o: { form: FlatForm; height: number; strings: number; seed: number }): Shape {
  const b = new Shape();
  const rng = new Rng(o.seed, 0x666c);
  const [canvas, wood, rope] = [0, 1, 2];
  const H = o.height;
  const { outline, color, marks } = flatDrawing(o.form, rng);
  const at = ([x, z]: Vec2): Vec2 => [x * H, z * H];
  const ccw = (p: Vec2[]): Vec2[] =>
    p.reduce((a, q, i) => a + q[0] * p[(i + 1) % p.length][1] - q[1] * p[(i + 1) % p.length][0], 0) > 0
      ? p
      : p.slice().reverse();
  paint(b, color);
  addPanel(b, ccw(outline).map(at), -0.018, 0.018, { mat: canvas });
  marks.forEach((m, i) => {
    paint(b, m.color, 1);
    addPanel(b, ccw(m.line).map(at), -0.022 - i * 0.002, -0.017, { mat: canvas });
  });
  b.tint(1);
  if (HUNG.includes(o.form)) {
    const w = o.form === 'CLOUD' ? 0.5 : 0.16;
    if (o.strings > 0)
      for (const q of [-1, 1])
        addTube(
          b,
          [
            [q * w * H, 0, 0.72 * H],
            [q * w * H, 0, 0.72 * H + o.strings],
          ],
          0.006,
          4,
          { mat: rope },
        );
  } else {
    // a brace behind it
    const up = o.form === 'HILLS' ? 0.24 : 0.4;
    const w = o.form === 'HILLS' || o.form === 'WAVES' ? 0.8 : o.form === 'BUSH' ? 0.5 : 0.03;
    for (const q of w > 0.1 ? [-1, 1] : [0]) {
      addBeam(b, [q * w * H, 0.045, 0], [q * w * H, 0.045, H * up], 0.05, 0.05, { mat: wood });
      addBeam(b, [q * w * H, 0.05, H * up - 0.03], [q * w * H, 0.05 + H * 0.26, 0.03], 0.04, 0.04, {
        mat: wood,
      });
      addBeam(b, [q * w * H, 0.05, 0.025], [q * w * H, 0.08 + H * 0.26, 0.025], 0.05, 0.05, { mat: wood });
    }
  }
  return b;
}

/** A theatre lamp: its lens looks to −Y and down; the origin is the hook it hangs from, or its foot. */
function buildStageLamp(o: { stand: number; tilt: number; lit: boolean }): Shape {
  const b = new Shape();
  const [body, lens, steel] = [0, 1, 2];
  const z = o.stand > 0 ? o.stand : 0;
  const s = b.vertexCount;
  addLathe(
    b,
    [
      [0, 0.24],
      [0.1, 0.23],
      [0.13, 0.12],
      [0.13, -0.16],
      [0.155, -0.18],
      [0.155, -0.26],
      [0.135, -0.26],
    ],
    14,
    { mat: body, smooth: true },
  );
  addDrum(b, [0, 0, -0.235], 0.134, 0.134, 0.02, 14, { mat: lens });
  // four flaps about the lens
  for (let i = 0; i < 4; i++) {
    const v = b.vertexCount;
    addPanel(
      b,
      [
        [-0.13, -0.42],
        [0.13, -0.42],
        [0.1, -0.25],
        [-0.1, -0.25],
      ],
      -0.004,
      0.004,
      { mat: body },
    );
    b.move(v, [1, 0, 0, 0, 0, 0.94, 0.34, 0, 0, -0.34, 0.94, 0, 0, 0.055, 0, 1]);
    b.place(v, [0, 0, 0], (i / 4) * TAU);
  }
  // the lens looks along −Z; turned up to −Y
  const e = Math.PI / 2 - o.tilt;
  b.move(s, [
    1,
    0,
    0,
    0,
    0,
    Math.cos(e),
    -Math.sin(e),
    0,
    0,
    Math.sin(e),
    Math.cos(e),
    0,
    0,
    0,
    z - (o.stand > 0 ? 0 : 0.32),
    1,
  ]);
  const c = z - (o.stand > 0 ? 0 : 0.32);
  for (const q of [-1, 1])
    addBeam(b, [q * 0.16, 0, c], [q * 0.16, 0, c + (o.stand > 0 ? -0.24 : 0.26)], 0.03, 0.015, {
      mat: steel,
    });
  addBeam(
    b,
    [-0.17, 0, c + (o.stand > 0 ? -0.24 : 0.26)],
    [0.17, 0, c + (o.stand > 0 ? -0.24 : 0.26)],
    0.03,
    0.015,
    { mat: steel },
  );
  if (o.stand > 0) {
    addTube(
      b,
      [
        [0, 0, z - 0.24],
        [0, 0, 0.35],
      ],
      0.018,
      6,
      { mat: steel },
    );
    for (let i = 0; i < 3; i++) {
      const a = (i / 3) * TAU + 0.5;
      addTube(
        b,
        [
          [0, 0, 0.5],
          [Math.cos(a) * 0.42, Math.sin(a) * 0.42, 0.01],
        ],
        0.013,
        5,
        { mat: steel },
      );
    }
  } else addDrum(b, [0, 0, -0.07], 0.03, 0.03, 0.09, 8, { mat: steel });
  return b;
}

/** Four tubes with braces, along X, its middle at the origin. */
function buildTruss(o: { length: number; size: number }): Shape {
  const b = new Shape();
  const r = o.size / 2;
  const L = o.length / 2;
  for (const y of [-r, r])
    for (const z of [-r, r])
      addTube(
        b,
        [
          [-L, y, z],
          [L, y, z],
        ],
        0.022,
        6,
        { mat: 0 },
      );
  const n = Math.max(2, Math.round(o.length / (o.size * 1.3)));
  for (let i = 0; i < n; i++) {
    const [a, e] = [-L + (o.length * i) / n, -L + (o.length * (i + 1)) / n];
    const f = i % 2 ? 1 : -1;
    for (const q of [-r, r]) {
      addTube(
        b,
        [
          [a, q, -r * f],
          [e, q, r * f],
        ],
        0.011,
        4,
        { mat: 0 },
      );
      addTube(
        b,
        [
          [a, -r * f, q],
          [e, r * f, q],
        ],
        0.011,
        4,
        { mat: 0 },
      );
    }
  }
  return b;
}

function buildSpeaker(o: { height: number; stack: number }): Shape {
  const b = new Shape();
  const [box, mesh, cone] = [0, 1, 2];
  const h = o.height / o.stack;
  const w = h * 0.36;
  for (let i = 0; i < o.stack; i++) {
    const z = i * h;
    addBevelBox(b, [-w, -w * 0.8, z + 0.01], [w, w * 0.8, z + h - 0.01], 0.03, { mat: box });
    addBevelBox(b, [-w * 0.9, -w * 0.84, z + h * 0.06], [w * 0.9, -w * 0.78, z + h * 0.94], 0.01, {
      mat: mesh,
    });
    for (const [c, r] of [
      [0.32, 0.72],
      [0.74, 0.4],
    ]) {
      const s = b.vertexCount;
      addLathe(
        b,
        [
          [w * r, 0],
          [w * r * 1.08, 0.015],
          [w * r * 1.08, 0.03],
          [w * r, 0.035],
          [w * r * 0.4, -0.02],
          [0, 0.01],
        ],
        20,
        { mat: cone, smooth: true },
      );
      b.move(s, [1, 0, 0, 0, 0, 0, 1, 0, 0, -1, 0, 0, 0, -w * 0.84, z + h * c, 1]);
    }
  }
  return b;
}

function buildMicrophone(o: { height: number }): Shape {
  const b = new Shape();
  const [steel, black] = [0, 1];
  addDrum(b, [0, 0, 0], 0.17, 0.14, 0.03, 18, { mat: black });
  addTube(
    b,
    [
      [0, 0, 0.02],
      [0, 0, o.height - 0.1],
    ],
    0.011,
    6,
    { mat: steel },
  );
  addTube(
    b,
    [
      [0, 0.02, o.height - 0.12],
      [0, -0.09, o.height - 0.02],
    ],
    (i) => 0.017 + i * 0.008,
    8,
    { mat: black },
  );
  addIcoSphere(b, [0, -0.115, o.height + 0.005], [0.042, 0.042, 0.042], 2, { mat: steel, smooth: true });
  return b;
}

/** Folding seats of a theatre beside each other along X, their backs to −Y: they face the stage at +Y. */
function buildTheatreSeats(o: { seats: number }): Shape {
  const b = new Shape();
  const [cloth, wood] = [0, 1];
  const p = 0.58;
  for (let i = 0; i < o.seats; i++) {
    const x = (i - (o.seats - 1) / 2) * p;
    b.tint(0.92 + 0.08 * (i % 2));
    addBevelBox(b, [x - 0.23, -0.12, 0.4], [x + 0.23, 0.3, 0.5], 0.035, { mat: cloth });
    const s = b.vertexCount;
    addPanel(b, [[-0.23, 0], [0.23, 0], ...arc(0, 0.42, 0.23, 0, Math.PI, 8, 0.12)], -0.05, 0.05, {
      mat: cloth,
    });
    addPanel(b, [[-0.25, -0.04], [0.25, -0.04], ...arc(0, 0.43, 0.25, 0, Math.PI, 8, 0.14)], -0.075, -0.045, {
      mat: wood,
    });
    b.move(s, [1, 0, 0, 0, 0, 0.98, 0.17, 0, 0, -0.2, 0.98, 0, x, -0.14, 0.46, 1]);
  }
  b.tint(1);
  for (let i = 0; i <= o.seats; i++) {
    const x = (i - o.seats / 2) * p;
    addBevelBox(b, [x - 0.03, -0.18, 0], [x + 0.03, 0.12, 0.62], 0.01, { mat: wood });
    addBevelBox(b, [x - 0.04, -0.2, 0.62], [x + 0.04, 0.24, 0.67], 0.015, { mat: wood });
  }
  return b;
}

export const STAGE_PROPS: SetPropDef[] = [
  prop({
    id: 'stage_flat',
    name: 'Painted Flat',
    category: 'STAGE',
    description:
      'Cut-out of painted board as a school play has it: trees, bushes, a house, hills, waves on braces; clouds, stars, moon and sun on strings',
    params: {
      form: choice(FLATS, 'TREE', 'Which'),
      height: metres(0.2, 8, 2.4, 'Height'),
      strings: metres(0, 10, 0, 'Length of the strings it hangs from'),
      seed: seed(),
    },
    slots: ['canvas', 'plank', 'rope'],
    build: buildFlat,
  }),
  prop({
    id: 'stage_lamp',
    name: 'Stage Lamp',
    category: 'STAGE',
    description: 'Theatre lamp that looks to −Y: it hangs from its origin, or stands on a tripod',
    params: {
      stand: metres(0, 4, 0, 'Height of its tripod; 0: it hangs'),
      tilt: metres(0, 1.5, 0.7, 'How far it looks down (radians)'),
      lit: flag(true, 'It burns'),
    },
    slots: ['black', 'lamp', 'steel'],
    recolor: (p): Record<string, string> => (p.lit ? {} : { lamp: 'bulb' }),
    crease: 0.8,
    build: buildStageLamp,
  }),
  prop({
    id: 'truss',
    name: 'Truss',
    category: 'STAGE',
    description: 'Lattice of four tubes along X, for lamps; its middle at the origin',
    params: { length: metres(0.5, 40, 6, 'Length'), size: metres(0.12, 1.2, 0.32, 'Thickness') },
    slots: ['steel'],
    build: buildTruss,
  }),
  prop({
    id: 'speaker',
    name: 'Loudspeaker',
    category: 'STAGE',
    description: 'Tower of loudspeakers',
    params: { height: metres(0.3, 6, 1.9, 'Height'), stack: count(1, 6, 2, 'Boxes on each other') },
    slots: ['black', 'hull_b', 'steel'],
    crease: 0.7,
    build: buildSpeaker,
  }),
  prop({
    id: 'microphone',
    name: 'Microphone',
    category: 'STAGE',
    description: 'Microphone on a stand, for somebody who stands at +Y of it',
    params: { height: metres(0.4, 2, 1.45, 'Height') },
    slots: ['steel', 'black'],
    crease: 1,
    build: buildMicrophone,
  }),
  prop({
    id: 'theatre_seats',
    name: 'Theatre Seats',
    category: 'STAGE',
    description: 'Folding seats beside each other along X that face the stage at +Y; seat 0.5 m high',
    params: { seats: count(1, 14, 5, 'How many') },
    slots: ['stage_curtain', 'wood_b'],
    places: (p) =>
      Array.from({ length: p.seats }, (_, i) => ({
        name: `theatre_seat${p.seats > 1 ? `_${i + 1}` : ''}`,
        at: [(i - (p.seats - 1) / 2) * 0.58, 0.08, 0.5] as Vec3,
        yaw: Math.PI,
        radius: 0,
        note: 'on a seat, looking to the stage (0.5 m high)',
      })),
    build: buildTheatreSeats,
  }),
];
