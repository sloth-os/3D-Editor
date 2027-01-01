import { z } from 'zod';
import type { Vec2, Vec3 } from '../../math/types';
import { addBox, addLathe, addRingSurface, addTube, smoothstep } from '../../generate/builder';
import { Rng } from '../../generate/random';
import { Shape, addBeam, addBevelBox, addDrum, addPanel, arc, offset } from '../shape';
import type { LeafSpecies } from '../../paint/leaves';
import { addLeafSkin } from './plants';
import { choice, count, flag, metres, prop, seed, share, twigs, type SetPropDef } from './define';

/*
 * What stands in streets and yards: lamps, benches, a well and a fountain, market stalls, barrels,
 * crates, carts, fences, a bicycle, a car.
 */

const TAU = Math.PI * 2;

/** A box in a shade. */
export function box(b: Shape, min: Vec3, max: Vec3, mat: number, shade = 1): void {
  b.tint(shade);
  addBox(b, min, max, { mat });
}

/** Turns what was added since `start` about the X axis by `a` and moves it. */
export function tipX(b: Shape, start: number, a: number, at: Readonly<Vec3>): void {
  const c = Math.cos(a);
  const s = Math.sin(a);
  b.move(start, [1, 0, 0, 0, 0, c, s, 0, 0, -s, c, 0, at[0], at[1], at[2], 1]);
}

/** Turns what was added since `start` about the Y axis by `a` and moves it. */
export function tipY(b: Shape, start: number, a: number, at: Readonly<Vec3>): void {
  const c = Math.cos(a);
  const s = Math.sin(a);
  b.move(start, [c, 0, -s, 0, 0, 1, 0, 0, s, 0, c, 0, at[0], at[1], at[2], 1]);
}

/** Slots: iron, lamp, sign. A street lamp with one lantern on a post or two on arms. */
export function buildStreetLamp(o: { height: number; arms: number; lit: boolean }): Shape {
  const b = new Shape();
  const h = o.height;
  b.tint(0.9);
  addLathe(
    b,
    [
      [0, 0],
      [0.2, 0],
      [0.2, 0.07],
      [0.15, 0.12],
      [0.13, 0.42],
      [0.09, 0.5],
      [0.075, 0.58],
      [0.055, 0.62],
      [0.045, h - 0.32],
      [0.075, h - 0.3],
      [0.075, h - 0.24],
      [0.04, h - 0.2],
      [0.035, h - 0.05],
      [0, h - 0.05],
    ],
    10,
    { mat: 0, smooth: true },
  );
  b.tint(1);
  const lantern = (at: Vec3) => {
    const s = b.vertexCount;
    b.tint(1);
    addLathe(
      b,
      [
        [0, 0],
        [0.05, 0],
        [0.1, 0.05],
        [0.09, 0.07],
        [0, 0.07],
      ],
      6,
      { mat: 0 },
    );
    addLathe(
      b,
      [
        [0.082, 0.07],
        [0.15, 0.4],
      ],
      6,
      { mat: o.lit ? 1 : 2 },
    );
    for (let i = 0; i < 6; i++) {
      const a = (TAU * i) / 6;
      addTube(
        b,
        [
          [Math.cos(a) * 0.088, Math.sin(a) * 0.088, 0.06],
          [Math.cos(a) * 0.155, Math.sin(a) * 0.155, 0.41],
        ],
        0.011,
        4,
        { mat: 0 },
      );
    }
    addLathe(
      b,
      [
        [0, 0.64],
        [0.025, 0.62],
        [0.03, 0.57],
        [0.06, 0.54],
        [0.19, 0.43],
        [0.19, 0.4],
        [0, 0.4],
      ],
      6,
      { mat: 0 },
    );
    b.place(s, at);
  };
  if (o.arms === 2) {
    for (const s of [-1, 1]) {
      addTube(
        b,
        [
          [0, 0, h - 0.5],
          [s * 0.3, 0, h - 0.42],
          [s * 0.52, 0, h - 0.2],
          [s * 0.52, 0, h - 0.05],
        ],
        0.024,
        6,
        { mat: 0, smooth: true },
      );
      lantern([s * 0.52, 0, h - 0.06]);
    }
    addLathe(
      b,
      [
        [0, h + 0.14],
        [0.05, h + 0.06],
        [0.05, h],
        [0.03, h - 0.06],
        [0, h - 0.06],
      ],
      8,
      { mat: 0, smooth: true },
    );
  } else {
    addTube(
      b,
      [
        [-0.26, 0, h - 0.36],
        [0.26, 0, h - 0.36],
      ],
      0.018,
      6,
      { mat: 0, smooth: true },
    );
    lantern([0, 0, h - 0.06]);
  }
  return b;
}

/** Slots: wood, iron. A bench of slats on cast feet. */
export function buildBench(o: { width: number; back: boolean; seed: number }): Shape {
  const b = new Shape();
  const rng = new Rng(o.seed, 0x626e);
  const w = o.width / 2;
  for (let i = 0; i < 4; i++) {
    b.tint(rng.range(0.82, 1));
    addBevelBox(
      b,
      [-w, -0.2 + i * 0.105, 0.42 + 0.012 * Math.abs(i - 1.5)],
      [w, -0.11 + i * 0.105, 0.455 + 0.012 * Math.abs(i - 1.5)],
      0.008,
      { mat: 0 },
    );
  }
  if (o.back)
    for (let i = 0; i < 3; i++) {
      b.tint(rng.range(0.82, 1));
      const s = b.vertexCount;
      addBevelBox(b, [-w, -0.016, -0.045], [w, 0.016, 0.045], 0.008, { mat: 0 });
      tipX(b, s, -0.2, [0, 0.245 + i * 0.024, 0.56 + i * 0.125]);
    }
  b.tint(1);
  for (const x of [-w + 0.14, w - 0.14]) {
    addTube(
      b,
      [
        [x, -0.24, 0],
        [x, -0.17, 0.2],
        [x, -0.19, 0.42],
        [x, 0.18, 0.41],
        [x, 0.17, 0.2],
        [x, 0.26, 0],
      ],
      0.02,
      6,
      { mat: 1, smooth: true },
    );
    if (o.back)
      addTube(
        b,
        [
          [x, 0.18, 0.41],
          [x, 0.26, 0.56],
          [x, 0.32, 0.87],
        ],
        0.018,
        6,
        { mat: 1, smooth: true },
      );
  }
  return b;
}

/** Slots: wood, iron. */
export function buildBarrel(o: {
  height: number;
  radius: number;
  open: boolean;
  lying: boolean;
  seed: number;
}): Shape {
  const b = new Shape();
  const rng = new Rng(o.seed, 0x6272);
  const h = o.height;
  const r = o.radius;
  const n = 14;
  const at = (t: number) => r * (0.8 + 0.2 * Math.sin(Math.PI * t) ** 0.8);
  const rows = 6;
  for (let i = 0; i < n; i++) {
    b.tint(rng.range(0.7, 1));
    const a0 = (TAU * (i + 0.03)) / n;
    const a1 = (TAU * (i + 0.97)) / n;
    let p = -1;
    let q = -1;
    for (let j = 0; j <= rows; j++) {
      const t = j / rows;
      const k = at(t);
      const u = b.vert([Math.cos(a0) * k, Math.sin(a0) * k, t * h]);
      const v = b.vert([Math.cos(a1) * k, Math.sin(a1) * k, t * h]);
      if (j) b.face([p, q, v, u], 0, true);
      p = u;
      q = v;
    }
  }
  b.tint(0.35);
  addDrum(b, [0, 0, 0.02], at(0) * 0.985, r * 0.97, h * 0.5, n, { mat: 0 });
  b.tint(o.open ? 0.4 : 0.85);
  addDrum(b, [0, 0, h * 0.5], r * 0.97, at(1) * 0.95, h * (o.open ? 0.3 : 0.46), n, { mat: 0 });
  b.tint(1);
  for (const t of [0.05, 0.24, 0.76, 0.95]) {
    const z = t * h;
    const e = 0.022 * h;
    addLathe(
      b,
      [
        [at(t - 0.025) * 0.99, z - e],
        [at(t - 0.025) + 0.012, z - e],
        [at(t + 0.025) + 0.012, z + e],
        [at(t + 0.025) * 0.99, z + e],
      ],
      n * 2,
      { mat: 1, smooth: false },
    );
  }
  if (o.lying) {
    tipX(b, 0, Math.PI / 2, [0, h / 2, r * 1.0]);
    for (const y of [-h * 0.25, h * 0.25])
      for (const s of [-1, 1]) {
        b.tint(0.8);
        addPanel(
          b,
          [
            [0, 0],
            [0.2, 0],
            [0, 0.16],
          ].map(([x, z]): Vec2 => [s * (x + r * 0.45), z]),
          y - 0.05,
          y + 0.05,
          { mat: 0 },
        );
      }
  }
  return b;
}

const FILLS = ['EMPTY', 'APPLES', 'CARROTS', 'CABBAGES', 'BREAD', 'STRAW'] as const;
type Fill = (typeof FILLS)[number];

/** What lies in a crate or a basket: a heap over the box x0..x1, y0..y1 at height z. */
function heap(
  b: Shape,
  fill: Fill,
  x0: number,
  x1: number,
  y0: number,
  y1: number,
  z: number,
  mats: { food: number; leaf: number },
  rng: Rng,
): void {
  if (fill === 'EMPTY') return;
  const size = { APPLES: 0.045, CARROTS: 0.05, CABBAGES: 0.09, BREAD: 0.09, STRAW: 0.07 }[fill];
  const nx = Math.max(1, Math.round((x1 - x0) / (size * 1.95)));
  const ny = Math.max(1, Math.round((y1 - y0) / (size * 1.95)));
  b.tint(0.4);
  b.face(
    [
      b.vert([x0, y0, z - size * 0.4]),
      b.vert([x1, y0, z - size * 0.4]),
      b.vert([x1, y1, z - size * 0.4]),
      b.vert([x0, y1, z - size * 0.4]),
    ],
    mats.food,
    false,
  );
  for (let j = 0; j < ny; j++)
    for (let i = 0; i < nx; i++) {
      const x = x0 + ((x1 - x0) * (i + 0.5)) / nx + rng.spread(size * 0.2);
      const y = y0 + ((y1 - y0) * (j + 0.5)) / ny + rng.spread(size * 0.2);
      const u = ((i + 0.5) / nx - 0.5) * 2;
      const v = ((j + 0.5) / ny - 0.5) * 2;
      const lift = size * 1.1 * (1 - 0.5 * (u * u + v * v)) * rng.range(0.7, 1.1);
      const s = b.vertexCount;
      const k = rng.range(0.72, 1);
      b.tint(k, k * rng.range(0.85, 1), k);
      if (fill === 'CARROTS') {
        addLathe(
          b,
          [
            [0, -0.1],
            [0.012, -0.08],
            [0.026, 0.06],
            [0.018, 0.085],
            [0, 0.085],
          ],
          6,
          { mat: mats.food, smooth: true },
        );
        b.tint(rng.range(0.7, 1));
        addLathe(
          b,
          [
            [0, 0.08],
            [0.02, 0.1],
            [0.03, 0.17],
            [0, 0.17],
          ],
          4,
          { mat: mats.leaf },
        );
        tipX(b, s, 1.35 + rng.spread(0.2), [x, y, z + lift]);
      } else if (fill === 'STRAW') {
        for (let q = 0; q < 3; q++) {
          const a = rng.range(0, TAU);
          const d: Vec2 = [Math.cos(a) * size * 1.7, Math.sin(a) * size * 1.7];
          addTube(
            b,
            [
              [x - d[0], y - d[1], z + lift * rng.next()],
              [x, y, z + lift + 0.03],
              [x + d[0], y + d[1], z + lift * rng.next()],
            ],
            0.007,
            3,
            { mat: mats.food },
          );
        }
      } else {
        const r = size * rng.range(0.9, 1.06);
        const flat = fill === 'BREAD' ? 0.7 : 0.92;
        addLathe(
          b,
          [
            [0, -r * flat],
            [r * 0.75, -r * flat * 0.6],
            [r, 0],
            [r * 0.72, r * flat * 0.68],
            [0, r * flat * 0.92],
          ],
          fill === 'APPLES' ? 7 : 9,
          { mat: fill === 'CABBAGES' ? mats.leaf : mats.food, smooth: true },
        );
        b.place(s, [x, y, z + lift], rng.range(0, TAU), fill === 'BREAD' ? [1.35, 0.95, 1] : 1);
      }
    }
  b.tint(1);
}

/** Slots: plank, food, food_b. A box of boards, full or empty. */
export function buildCrate(o: {
  size: [number, number, number];
  fill: Fill;
  lid: boolean;
  seed: number;
}): Shape {
  const b = new Shape();
  const rng = new Rng(o.seed, 0x6372);
  const [w, d, h] = [o.size[0] / 2, o.size[1] / 2, o.size[2]];
  const t = 0.016;
  const rows = Math.max(2, Math.round(h / 0.13));
  const e = h / rows;
  for (let r = 0; r < rows; r++) {
    for (const s of [-1, 1]) {
      b.tint(rng.range(0.74, 1));
      addBox(b, [-w, s > 0 ? d - t : -d, r * e + 0.008], [w, s > 0 ? d : -d + t, (r + 1) * e - 0.006], {
        mat: 0,
      });
      b.tint(rng.range(0.74, 1));
      addBox(
        b,
        [s > 0 ? w - t : -w, -d + t, r * e + 0.008],
        [s > 0 ? w : -w + t, d - t, (r + 1) * e - 0.006],
        { mat: 0 },
      );
    }
  }
  for (const x of [-1, 1])
    for (const y of [-1, 1])
      box(
        b,
        [x * (w - 0.03) - 0.028, y > 0 ? d : -d - 0.014, 0],
        [x * (w - 0.03) + 0.028, y > 0 ? d + 0.014 : -d, h],
        0,
        0.88,
      );
  box(b, [-w + t, -d + t, 0.004], [w - t, d - t, 0.02], 0, 0.45);
  if (o.lid) {
    const n = Math.max(2, Math.round((2 * d) / 0.13));
    for (let i = 0; i < n; i++) {
      b.tint(rng.range(0.78, 1));
      addBox(
        b,
        [-w - 0.01, -d + (2 * d * i) / n + 0.003, h],
        [w + 0.01, -d + (2 * d * (i + 1)) / n - 0.003, h + 0.018],
        { mat: 0 },
      );
    }
  } else heap(b, o.fill, -w + t, w - t, -d + t, d - t, h * 0.9, { food: 1, leaf: 2 }, rng);
  b.tint(1);
  return b;
}

/** Slots: cloth, cloth_b, wood, plank, food, food_b, food_c, bread. A stall under a striped roof. */
export function buildMarketStall(o: {
  width: number;
  goods: 'FRUIT' | 'BREAD' | 'FLOWERS' | 'POTTERY';
  seed: number;
}): Shape {
  const b = new Shape();
  const rng = new Rng(o.seed, 0x6d73);
  const w = o.width / 2;
  const d = 0.75;
  for (const x of [-1, 1])
    for (const y of [-1, 1]) {
      b.tint(rng.range(0.85, 1));
      addBevelBox(
        b,
        [x * (w - 0.04) - 0.04, y * (d - 0.04) - 0.04, 0],
        [x * (w - 0.04) + 0.04, y * (d - 0.04) + 0.04, y < 0 ? 2.05 : 2.4],
        0.008,
        { mat: 2 },
      );
    }
  for (const [y, z] of [
    [-d + 0.04, 2.02],
    [d - 0.04, 2.37],
  ] as const)
    box(b, [-w - 0.1, y - 0.03, z], [w + 0.1, y + 0.03, z + 0.06], 2, 0.9);
  // the table: a front of boards, a top that leans to the front
  const n = Math.round(o.width / 0.18);
  for (let i = 0; i < n; i++) {
    b.tint(rng.range(0.74, 1));
    addBox(
      b,
      [-w + 0.02 + ((o.width - 0.04) * i) / n + 0.004, -d - 0.005, 0.12],
      [-w + 0.02 + ((o.width - 0.04) * (i + 1)) / n - 0.004, -d + 0.02, 0.78],
      { mat: 3 },
    );
  }
  box(b, [-w, -d - 0.06, 0.78], [w, d - 0.1, 0.83], 2);
  box(b, [-w, d - 0.45, 0.83], [w, d - 0.1, 1.0], 3, 0.8);
  // goods in rows
  const cells = Math.max(2, Math.round(o.width / 0.55));
  for (let r = 0; r < 2; r++)
    for (let i = 0; i < cells; i++) {
      const x0 = -w + 0.05 + ((o.width - 0.1) * i) / cells + 0.02;
      const x1 = -w + 0.05 + ((o.width - 0.1) * (i + 1)) / cells - 0.02;
      const y0 = r ? d - 0.44 : -d;
      const y1 = r ? d - 0.12 : d - 0.52;
      const z = r ? 1.0 : 0.83;
      if (o.goods === 'FRUIT' || o.goods === 'BREAD') {
        for (const [a, c, e, f] of [
          [x0, x1, y0, y0 + 0.014],
          [x0, x1, y1 - 0.014, y1],
          [x0, x0 + 0.014, y0, y1],
          [x1 - 0.014, x1, y0, y1],
        ])
          box(b, [a, e, z], [c, f, z + 0.12], 3, rng.range(0.8, 1));
        const mat = o.goods === 'BREAD' ? 7 : [4, 6, 5, 4, 6][(i + r * 2) % 5];
        heap(
          b,
          o.goods === 'BREAD' ? 'BREAD' : (i + r) % 4 === 3 ? 'CABBAGES' : 'APPLES',
          x0 + 0.015,
          x1 - 0.015,
          y0 + 0.015,
          y1 - 0.015,
          z + 0.11,
          { food: mat, leaf: 5 },
          rng,
        );
      } else {
        for (let k = 0; k < 3; k++) {
          const x = x0 + ((x1 - x0) * (k + 0.5)) / 3;
          const y = (y0 + y1) / 2 + (k % 2 ? 0.1 : -0.08) * (r ? 0.5 : 1);
          const s = b.vertexCount;
          const h = rng.range(0.14, 0.24);
          b.tint(rng.range(0.72, 1));
          if (o.goods === 'POTTERY')
            addLathe(
              b,
              [
                [0, 0],
                [0.04, 0],
                [0.075, h * 0.4],
                [0.05, h * 0.8],
                [0.06, h],
                [0.045, h],
                [0.035, h * 0.75],
                [0, h * 0.7],
              ],
              10,
              { mat: [4, 6, 1][rng.int(0, 2)], smooth: true },
            );
          else {
            addDrum(b, [0, 0, 0], 0.05, 0.075, 0.13, 8, { mat: 3 });
            for (let q = 0; q < 8; q++) {
              const a = rng.range(0, TAU);
              const e = rng.range(0, 0.1);
              const c: Vec3 = [Math.cos(a) * e, Math.sin(a) * e, 0.2 + rng.range(0, 0.13)];
              b.tint(rng.range(0.72, 1));
              const g = 0.045;
              b.face(
                [
                  b.vert([c[0] - g, c[1], c[2]]),
                  b.vert([c[0], c[1] - g, c[2] - 0.02]),
                  b.vert([c[0] + g, c[1], c[2]]),
                  b.vert([c[0], c[1] + g, c[2] + 0.03]),
                ],
                q % 3 ? [4, 6, 1][(i + k) % 3] : 5,
                false,
              );
            }
          }
          offset(b, s, [x, y, z]);
        }
      }
    }
  // the roof: striped cloth that hangs a little between its beams, a scalloped edge
  const stripes = Math.max(6, Math.round(o.width / 0.26));
  const sw = (o.width + 0.36) / stripes;
  const line: Vec2[] = [
    [-d - 0.42, 1.92],
    [-d * 0.45, 2.17],
    [0.05, 2.29],
    [d + 0.14, 2.48],
  ];
  for (let i = 0; i < stripes; i++) {
    const x0 = -w - 0.18 + i * sw;
    const mat = i % 2;
    for (const under of [false, true]) {
      b.tint(under ? 0.55 : 1);
      const u = line.map(([y, z]) => [
        b.vert([x0, y, z - (under ? 0.012 : 0)]),
        b.vert([x0 + sw, y, z - (under ? 0.012 : 0)]),
      ]);
      for (let k = 0; k + 1 < u.length; k++) {
        const f = [u[k][0], u[k][1], u[k + 1][1], u[k + 1][0]];
        b.face(under ? f.reverse() : f, mat, true);
      }
    }
    b.tint(0.95);
    addPanel(
      b,
      [[x0, 1.92], ...arc(x0 + sw / 2, 1.8, sw / 2, Math.PI, TAU, 5, 0.08), [x0 + sw, 1.92]],
      -d - 0.425,
      -d - 0.41,
      { mat },
    );
  }
  b.tint(1);
  return b;
}

/** Slots: stone, timber, roof, iron, water, cloth_b (rope), plank. A round well under a small roof. */
export function buildWell(o: { radius: number; seed: number }): Shape {
  const b = new Shape();
  const rng = new Rng(o.seed, 0x7765);
  const r = o.radius;
  const rows = 4;
  const n = 14;
  const h = 0.82;
  for (let j = 0; j < rows; j++)
    for (let i = 0; i < n; i++) {
      const a0 = (TAU * (i + (j % 2) * 0.5 + 0.03)) / n;
      const a1 = (TAU * (i + (j % 2) * 0.5 + 0.97)) / n;
      const z0 = (h * j) / rows + 0.008;
      const z1 = (h * (j + 1)) / rows - 0.008;
      const k = r + rng.range(-0.01, 0.03);
      b.tint(rng.range(0.7, 1) * (j ? 1 : 0.8));
      const at = (a: number, q: number, z: number) => b.vert([Math.cos(a) * q, Math.sin(a) * q, z]);
      const o4 = [at(a0, k - 0.04, z0), at(a1, k - 0.04, z0), at(a1, k - 0.04, z1), at(a0, k - 0.04, z1)];
      const e = 0.025;
      const da = e / r;
      const i4 = [
        at(a0 + da, k, z0 + e),
        at(a1 - da, k, z0 + e),
        at(a1 - da, k, z1 - e),
        at(a0 + da, k, z1 - e),
      ];
      b.face(i4, 0, false);
      for (let q = 0; q < 4; q++) b.face([o4[q], o4[(q + 1) % 4], i4[(q + 1) % 4], i4[q]], 0, false);
    }
  b.tint(0.5);
  addLathe(
    b,
    [
      [r - 0.03, -0.3],
      [r - 0.03, h],
    ],
    28,
    { mat: 0, smooth: true },
  );
  b.tint(0.45);
  addLathe(
    b,
    [
      [r - 0.24, h],
      [r - 0.24, 0.1],
    ],
    20,
    { mat: 0, smooth: true },
  );
  b.tint(0.8);
  addDrum(b, [0, 0, 0.05], r - 0.22, r - 0.22, 0.12, 20, { mat: 4 });
  for (let i = 0; i < 10; i++) {
    const a0 = (TAU * (i + 0.02)) / 10;
    const a1 = (TAU * (i + 0.98)) / 10;
    b.tint(rng.range(0.84, 1));
    const ring = [r - 0.27, r + 0.07];
    const P = (a: number, q: number, z: number) => b.vert([Math.cos(a) * q, Math.sin(a) * q, z]);
    const m = (a0 + a1) / 2;
    const lo = [
      P(a0, ring[0], h),
      P(a0, ring[1], h),
      P(m, ring[1], h),
      P(a1, ring[1], h),
      P(a1, ring[0], h),
      P(m, ring[0], h),
    ];
    const hi = [
      P(a0, ring[0], h + 0.1),
      P(a0, ring[1], h + 0.1),
      P(m, ring[1], h + 0.1),
      P(a1, ring[1], h + 0.1),
      P(a1, ring[0], h + 0.1),
      P(m, ring[0], h + 0.1),
    ];
    b.face(hi, 0, false);
    for (let q = 0; q < 6; q++) b.face([lo[q], lo[(q + 1) % 6], hi[(q + 1) % 6], hi[q]], 0, false);
  }
  // posts, winch, bucket
  for (const s of [-1, 1]) {
    b.tint(0.95);
    addBevelBox(b, [s * (r - 0.1) - 0.065, -0.065, h * 0.6], [s * (r - 0.1) + 0.065, 0.065, 2.3], 0.012, {
      mat: 1,
    });
  }
  b.tint(0.9);
  addTube(
    b,
    [
      [-r + 0.1, 0, 1.55],
      [r - 0.1, 0, 1.55],
    ],
    0.075,
    10,
    { mat: 6, smooth: true },
  );
  addTube(
    b,
    [
      [r - 0.1, 0, 1.55],
      [r + 0.16, 0, 1.55],
      [r + 0.16, -0.2, 1.42],
      [r + 0.34, -0.2, 1.42],
    ],
    0.018,
    6,
    { mat: 3, smooth: true },
  );
  for (let i = 0; i < 5; i++) addRopeRing(b, [-0.07 + i * 0.035, 0, 1.55], 0.09, 0.016, 5);
  b.tint(1);
  addTube(
    b,
    [
      [0, -0.085, 1.55],
      [0, -0.085, 1.22],
    ],
    0.011,
    5,
    { mat: 5 },
  );
  const s = b.vertexCount;
  addLathe(
    b,
    [
      [0, 0],
      [0.11, 0],
      [0.14, 0.24],
      [0.125, 0.24],
      [0.1, 0.03],
      [0, 0.03],
    ],
    10,
    { mat: 6, smooth: true },
  );
  b.tint(1);
  for (const z of [0.05, 0.19])
    addLathe(
      b,
      [
        [0.112 + z * 0.12, z - 0.012],
        [0.122 + z * 0.12, z - 0.012],
        [0.122 + z * 0.12, z + 0.012],
        [0.112 + z * 0.12, z + 0.012],
      ],
      10,
      { mat: 3 },
    );
  addTube(
    b,
    [
      [-0.13, 0, 0.22],
      [-0.08, 0, 0.36],
      [0.08, 0, 0.36],
      [0.13, 0, 0.22],
    ],
    0.008,
    5,
    { mat: 3, smooth: true },
  );
  offset(b, s, [0, -0.085, 0.87]);
  // roof: two planes of shingles
  const L = r + 0.22;
  for (const side of [-1, 1])
    for (let j = 0; j < 4; j++)
      for (let i = 0; i < 6; i++) {
        const u0 = j / 4 - 0.02;
        const u1 = (j + 1) / 4 + 0.03;
        const P = (x: number, u: number, l: number): Vec3 => [
          x,
          side * (0.82 * (1 - u)),
          2.16 + u * 0.55 + l,
        ];
        const x0 = -L + (2 * L * (i + (j % 2) * 0.25)) / 6;
        const x1 = Math.min(L + 0.02, x0 + (2 * L) / 6 - 0.012);
        b.tint(rng.range(0.72, 1));
        const v = [P(x0, u0, 0.045), P(x1, u0, 0.045), P(x1, u1, 0.015), P(x0, u1, 0.015)].map((p) =>
          b.vert(p),
        );
        b.face(side < 0 ? v : v.reverse(), 2, false);
        b.tint(0.45);
        const w = [P(x0, u0, 0), P(x1, u0, 0), P(x1, u0, 0.045), P(x0, u0, 0.045)].map((p) => b.vert(p));
        b.face(side < 0 ? w : w.reverse(), 2, false);
      }
  for (const side of [-1, 1]) {
    b.tint(0.5);
    const v = [
      [-L, side * 0.82, 2.15],
      [L, side * 0.82, 2.15],
      [L, 0, 2.7],
      [-L, 0, 2.7],
    ].map((p) => b.vert(p as Vec3));
    b.face(side < 0 ? v.reverse() : v, 6, false);
    b.tint(0.9);
    for (const x of [-1, 1])
      addBeam(b, [x * (r - 0.1), side * 0.78, 2.13], [x * (r - 0.1), 0, 2.64], 0.07, 0.08, { mat: 1 });
  }
  b.tint(1);
  addTube(
    b,
    [
      [-L - 0.02, 0, 2.74],
      [L + 0.02, 0, 2.74],
    ],
    0.05,
    6,
    { mat: 1, smooth: true },
  );
  return b;
}

/** A ring of rope about the X axis. */
function addRopeRing(b: Shape, at: Vec3, r: number, t: number, mat: number): void {
  const p: Vec3[] = [];
  for (let i = 0; i <= 10; i++)
    p.push([at[0], at[1] + Math.cos((TAU * i) / 10) * r, at[2] + Math.sin((TAU * i) / 10) * r]);
  addTube(b, p, t, 4, { mat, smooth: true, caps: false });
}

/** Slots: stone, water, foam, iron. A fountain: an eight-sided basin, a column with a bowl, four jets. */
export function buildFountain(o: { radius: number; running: boolean; seed: number }): Shape {
  const b = new Shape();
  const r = o.radius;
  const eight = { mat: 0, angle0: TAU / 16 } as const;
  b.tint(0.88);
  addLathe(
    b,
    [
      [0, 0],
      [r + 0.38, 0],
      [r + 0.38, 0.14],
      [r + 0.32, 0.16],
      [0, 0.16],
    ],
    8,
    eight,
  );
  b.tint(1);
  addLathe(
    b,
    [
      [r, 0.16],
      [r, 0.24],
      [r - 0.06, 0.3],
      [r - 0.06, 0.52],
      [r + 0.03, 0.58],
      [r + 0.06, 0.62],
      [r + 0.06, 0.7],
      [r - 0.2, 0.7],
      [r - 0.2, 0.2],
    ],
    8,
    eight,
  );
  b.tint(0.85);
  addDrum(b, [0, 0, 0.17], r - 0.17, r - 0.17, 0.4, 8, { mat: 1, angle0: TAU / 16 });
  b.tint(1);
  addLathe(
    b,
    [
      [0.34, 0.2],
      [0.34, 0.66],
      [0.26, 0.72],
      [0.16, 0.86],
      [0.13, 1.2],
      [0.2, 1.3],
      [0.22, 1.36],
      [0.52, 1.5],
      [0.62, 1.62],
      [0.62, 1.68],
      [0.55, 1.68],
      [0.44, 1.58],
      [0, 1.56],
    ],
    16,
    { mat: 0, smooth: true },
  );
  b.tint(0.95);
  addDrum(b, [0, 0, 1.56], 0.5, 0.54, 0.07, 16, { mat: 1 });
  b.tint(1);
  addLathe(
    b,
    [
      [0.1, 1.6],
      [0.08, 1.9],
      [0.13, 1.98],
      [0.1, 2.06],
      [0.16, 2.18],
      [0.1, 2.32],
      [0, 2.42],
    ],
    12,
    { mat: 0, smooth: true },
  );
  if (o.running)
    for (let i = 0; i < 8; i++) {
      const a = (TAU * i) / 8;
      const c = Math.cos(a);
      const s = Math.sin(a);
      const p: Vec3[] = [];
      const wide = i % 2 ? 0.62 : 0.6;
      for (let k = 0; k <= 6; k++) {
        const t = k / 6;
        const q = wide + (r - 0.42 - wide) * Math.pow(t, 0.8) * 0.62;
        p.push([c * q, s * q, 1.68 - 1.1 * t * t]);
      }
      b.tint(1);
      addTube(b, p, (k) => 0.016 + 0.003 * k, 5, { mat: 2, smooth: true });
      const e = p[6];
      const st = b.vertexCount;
      addLathe(
        b,
        [
          [0.03, 0.02],
          [0.13, 0.008],
          [0.2, 0],
        ],
        9,
        { mat: 2, smooth: true },
      );
      offset(b, st, [e[0], e[1], 0.58]);
    }
  return b;
}

/** Slots: trim, timber. A picket fence along X; a gap for a gate leaves its middle open. */
export function buildPicketFence(o: {
  length: number;
  height: number;
  gate: number;
  age: number;
  seed: number;
}): Shape {
  const b = new Shape();
  const rng = new Rng(o.seed, 0x7069);
  const n = Math.max(2, Math.round(o.length / 0.145));
  const h = o.height;
  const g = o.gate / 2;
  for (let i = 0; i < n; i++) {
    const x = -o.length / 2 + (o.length * (i + 0.5)) / n;
    if (Math.abs(x) < g) continue;
    if (rng.chance(o.age * 0.05)) continue;
    const s = b.vertexCount;
    b.tint(rng.range(0.82, 1));
    addPanel(
      b,
      [
        [-0.042, 0.06],
        [0.042, 0.06],
        [0.042, h - 0.07],
        [0, h],
        [-0.042, h - 0.07],
      ],
      -0.012,
      0.012,
      { mat: 0 },
    );
    tipY(b, s, rng.spread(0.05 * o.age), [x, -0.035, rng.spread(0.015)]);
  }
  b.ground(0, 0.7, 0.05, 0.35);
  const parts: [number, number][] =
    g > 0
      ? [
          [-o.length / 2, -g],
          [g, o.length / 2],
        ]
      : [[-o.length / 2, o.length / 2]];
  for (const [x0, x1] of parts) {
    for (const z of [0.24, h - 0.24]) box(b, [x0, -0.022, z - 0.035], [x1, 0.012, z + 0.035], 0, 0.85);
    const m = Math.max(1, Math.round((x1 - x0) / 2));
    for (let i = 0; i <= m; i++) {
      const x = Math.min(x1 - 0.045, Math.max(x0 + 0.045, x0 + ((x1 - x0) * i) / m));
      b.tint(0.94);
      addBevelBox(b, [x - 0.045, 0, -0.3], [x + 0.045, 0.09, h + 0.02], 0.01, { mat: 0 });
      addKnob(b, [x, 0.045, h + 0.07], 0.05, 0);
    }
  }
  b.tint(1);
  return b;
}

function addKnob(b: Shape, at: Vec3, r: number, mat: number): void {
  const s = b.vertexCount;
  addLathe(
    b,
    [
      [0, -r],
      [r * 0.75, -r * 0.65],
      [r, 0],
      [r * 0.75, r * 0.65],
      [0, r],
    ],
    8,
    { mat, smooth: true },
  );
  offset(b, s, at);
}

/** Slots: stone, snow, moss. A dry wall of field stones along X. */
export function buildStoneWall(o: {
  length: number;
  height: number;
  snow: number;
  age: number;
  seed: number;
}): Shape {
  const b = new Shape();
  const rng = new Rng(o.seed, 0x7377);
  const rows = Math.max(2, Math.round(o.height / 0.2));
  const L = o.length / 2;
  b.tint(0.35);
  addBox(b, [-L + 0.04, -0.13, -0.25], [L - 0.04, 0.13, o.height - 0.05], { mat: 0 });
  for (let r = 0; r <= rows; r++) {
    const cap = r === rows;
    const z0 = r === 0 ? -0.2 : (o.height * r) / rows;
    const z1 = cap ? o.height + 0.1 : (o.height * (r + 1)) / rows;
    const thick = cap ? 0.24 : 0.2 - 0.03 * (r / rows);
    let x = -L;
    while (x < L - 0.05) {
      const w = Math.min(L - x, rng.range(0.24, 0.52));
      b.tint(rng.range(0.66, 1) * (r === 0 ? 0.82 : 1));
      const d = thick + rng.range(-0.02, 0.03);
      addBevelBox(
        b,
        [x + 0.008, -d, z0 + 0.006 + (cap ? 0 : rng.range(0, 0.012))],
        [x + w - 0.008, d, z1 - 0.006 + (cap ? rng.range(-0.03, 0.03) : 0)],
        0.035,
        { mat: 0 },
      );
      if (cap && o.snow > 0) {
        b.tint(1);
        addBevelBox(
          b,
          [x - 0.01, -d - 0.02, z1 - 0.02],
          [x + w + 0.01, d + 0.02, z1 + 0.05 + 0.08 * o.snow],
          0.04,
          { mat: 1 },
        );
      } else if (cap && rng.chance(o.age * 0.4)) {
        b.tint(rng.range(0.7, 1));
        addBevelBox(b, [x + 0.03, -d - 0.012, z1 - 0.05], [x + w * 0.8, d * 0.4, z1 + 0.02], 0.03, {
          mat: 2,
        });
      }
      x += w;
    }
  }
  b.tint(1);
  return b;
}

/** Slots: leaf_b, snow. A clipped hedge along X. */
export function buildHedge(o: {
  length: number;
  height: number;
  depth: number;
  snow: number;
  seed: number;
  twigs?: LeafSpecies;
}): Shape {
  const b = new Shape();
  addLeafSkin(b, [-o.length / 2, -o.depth / 2, 0], [o.length / 2, o.depth / 2, o.height], {
    mat: 0,
    leaf: 0.17,
    density: 26,
    seed: o.seed,
    twigs: o.twigs,
  });
  if (o.snow > 0) {
    b.tint(1);
    addBevelBox(
      b,
      [-o.length / 2 - 0.04, -o.depth / 2 - 0.04, o.height - 0.01],
      [o.length / 2 + 0.04, o.depth / 2 + 0.04, o.height + 0.06 + 0.1 * o.snow],
      0.06,
      { mat: 1 },
    );
  }
  return b;
}

/** Slots: wood, leaf_b, petal, petal_b, soil. A half barrel or a pot planted with flowers. */
export function buildFlowerTub(o: { radius: number; height: number; seed: number }): Shape {
  const b = new Shape();
  const rng = new Rng(o.seed, 0x6674);
  const r = o.radius;
  const h = o.height;
  b.tint(0.95);
  addLathe(
    b,
    [
      [0, 0],
      [r * 0.78, 0],
      [r * 0.95, h * 0.85],
      [r * 1.05, h * 0.86],
      [r * 1.05, h],
      [r * 0.9, h],
      [r * 0.88, h * 0.88],
    ],
    14,
    { mat: 0, smooth: true },
  );
  b.tint(0.8);
  addDrum(b, [0, 0, h * 0.8], r * 0.88, r * 0.88, h * 0.1, 14, { mat: 4 });
  const n = Math.round(46 * Math.min(1.6, r / 0.3));
  for (let i = 0; i < n; i++) {
    const a = rng.range(0, TAU);
    const q = r * 1.12 * Math.sqrt(rng.next());
    const flower = i % 3 === 0;
    const top =
      h * 0.9 + (0.24 - 0.14 * (q / r) ** 2) * (0.6 + r) + (flower ? 0.05 : -0.03) + rng.spread(0.03);
    const s = (flower ? 0.05 : 0.075) * rng.range(0.8, 1.25);
    const x = Math.cos(a) * q;
    const y = Math.sin(a) * q;
    b.tint(rng.range(0.6, 1) * (flower ? 1 : 0.75 + 0.25 * (top / h > 1.2 ? 1 : 0.6)));
    const t = rng.range(0, TAU);
    const [c, d] = [Math.cos(t) * s, Math.sin(t) * s];
    const lean = q / r;
    const lift = s * 0.7 * lean;
    const nx = Math.cos(a);
    const ny = Math.sin(a);
    const v = (
      [
        [c, d],
        [-d, c],
        [-c, -d],
        [d, -c],
      ] as const
    ).map(([u, w]) => b.vert([x + u, y + w, top - lift * ((u * nx + w * ny) / s)]));
    b.face(v, flower ? (i % 2 ? 2 : 3) : 1, false);
    if (!flower) {
      b.tint(0.5);
      b.face(
        [
          b.vert([x + c, y + d, top - 0.1]),
          b.vert([x - c, y - d, top - 0.1]),
          b.vert([x - c, y - d, top]),
          b.vert([x + c, y + d, top]),
        ],
        1,
        false,
      );
    }
  }
  b.tint(1);
  return b;
}

/** Slots: wood, plank, iron. A hand cart with two wheels, resting on its shafts. */
export function buildCart(o: { load: 'EMPTY' | 'HAY'; seed: number }): Shape {
  const b = new Shape();
  const rng = new Rng(o.seed, 0x6361);
  const tilt = 0.13;
  const bed = b.vertexCount;
  for (let i = 0; i < 6; i++) {
    b.tint(rng.range(0.72, 1));
    addBox(b, [-0.5 + i / 6 + 0.004, -0.85, 0], [-0.5 + (i + 1) / 6 - 0.004, 0.85, 0.035], { mat: 1 });
  }
  for (const s of [-1, 1]) {
    for (let r = 0; r < 2; r++) {
      b.tint(rng.range(0.78, 1));
      addBox(b, [s * 0.52 - 0.016, -0.85, 0.05 + r * 0.17], [s * 0.52 + 0.016, 0.85, 0.2 + r * 0.17], {
        mat: 1,
      });
    }
    for (const y of [-0.75, 0, 0.75])
      box(b, [s * 0.55 - 0.025, y - 0.03, -0.06], [s * 0.55 + 0.025, y + 0.03, 0.42], 0, 0.9);
    b.tint(0.92);
    addBeam(b, [s * 0.4, 0.8, -0.04], [s * 0.34, -2.1, -0.04], 0.07, 0.07, { mat: 0 });
    box(b, [-0.52, s * 0.84 - 0.016, 0.05], [0.52, s * 0.84 + 0.016, 0.36], 1, 0.86);
  }
  box(b, [-0.55, -0.05, -0.16], [0.55, 0.05, -0.05], 0, 0.8);
  if (o.load === 'HAY')
    for (let i = 0; i < 90; i++) {
      const x = rng.spread(0.46);
      const y = rng.spread(0.8);
      const z = 0.34 + 0.34 * (1 - (x / 0.55) ** 2) * (1 - (y / 0.95) ** 2);
      const a = rng.range(0, TAU);
      const d = rng.range(0.14, 0.24);
      b.tint(rng.range(0.6, 1));
      const [c, e] = [Math.cos(a) * d, Math.sin(a) * d];
      b.face(
        [
          b.vert([x - c, y - e, z - 0.1]),
          b.vert([x + e * 0.4, y - c * 0.4, z + 0.04]),
          b.vert([x + c, y + e, z - 0.08]),
          b.vert([x - e * 0.4, y + c * 0.4, z + 0.05]),
        ],
        3,
        false,
      );
    }
  if (o.load === 'HAY') {
    b.tint(0.5);
    addBox(b, [-0.49, -0.8, 0.04], [0.49, 0.8, 0.34], { mat: 3 });
  }
  tipX(b, bed, -tilt, [0, 0, 0.62]);
  wheels(b, 0.6, 0, 0.5, 0.045, 10, rng, 0, 2);
  // it rests on the ground with the ends of its shafts and a leg
  b.tint(0.9);
  addBeam(b, [-0.3, -0.75, 0], [-0.38, -0.7, 0.68], 0.06, 0.06, { mat: 0 });
  addBeam(b, [0.3, -0.75, 0], [0.38, -0.7, 0.68], 0.06, 0.06, { mat: 0 });
  b.tint(1);
  return b;
}

/** Two spoked wheels with their hubs at x = ±w, radius r. */
function wheels(
  b: Shape,
  w: number,
  y: number,
  r: number,
  t: number,
  spokes: number,
  rng: Rng,
  wood: number,
  iron: number,
): void {
  for (const s of [-1, 1]) {
    const st = b.vertexCount;
    b.tint(0.95);
    addLathe(
      b,
      [
        [r * 0.84, -t * 0.7],
        [r - 0.012, -t * 0.7],
        [r - 0.012, t * 0.7],
        [r * 0.84, t * 0.7],
        [r * 0.84, -t * 0.7],
      ],
      20,
      { mat: wood },
    );
    b.tint(1);
    addLathe(
      b,
      [
        [r - 0.012, -t * 0.75],
        [r, -t * 0.75],
        [r, t * 0.75],
        [r - 0.012, t * 0.75],
      ],
      20,
      { mat: iron },
    );
    b.tint(0.9);
    addLathe(
      b,
      [
        [0, -t * 1.7],
        [r * 0.13, -t * 1.7],
        [r * 0.17, 0],
        [r * 0.13, t * 1.7],
        [0, t * 1.7],
      ],
      10,
      { mat: wood, smooth: true },
    );
    for (let i = 0; i < spokes; i++) {
      const a = (TAU * i) / spokes;
      b.tint(rng.range(0.8, 1));
      addTube(
        b,
        [
          [Math.cos(a) * r * 0.12, Math.sin(a) * r * 0.12, 0],
          [Math.cos(a) * r * 0.86, Math.sin(a) * r * 0.86, 0],
        ],
        t * 0.55,
        5,
        { mat: wood },
      );
    }
    tipY(b, st, Math.PI / 2, [s * w, y, r]);
  }
}

/** Slots: paint, black, steel, leather. A bicycle along Y, leaning on its stand. */
export function buildBicycle(o: { basket: boolean; seed: number }): Shape {
  const b = new Shape();
  const r = 0.34;
  const yb = 0.52;
  const yf = -0.55;
  for (const y of [yb, yf]) {
    const st = b.vertexCount;
    b.tint(1);
    const tyre: Vec3[] = [];
    const rim: Vec3[] = [];
    for (let i = 0; i <= 22; i++) {
      const a = (TAU * i) / 22;
      tyre.push([0, Math.cos(a) * (r - 0.018), Math.sin(a) * (r - 0.018)]);
      rim.push([0, Math.cos(a) * (r - 0.042), Math.sin(a) * (r - 0.042)]);
    }
    addTube(b, tyre, 0.019, 6, { mat: 1, smooth: true, caps: false });
    addTube(b, rim, 0.012, 4, { mat: 2, smooth: true, caps: false });
    for (let i = 0; i < 12; i++) {
      const a = (TAU * i) / 12;
      addTube(
        b,
        [
          [0.02 * (i % 2 ? 1 : -1), 0, 0],
          [0, Math.cos(a) * (r - 0.045), Math.sin(a) * (r - 0.045)],
        ],
        0.0035,
        3,
        { mat: 2 },
      );
    }
    const h = b.vertexCount;
    addDrum(b, [0, 0, -0.045], 0.022, 0.022, 0.09, 8, { mat: 2 });
    tipY(b, h, Math.PI / 2, [0, 0, 0]);
    // mudguard
    const g: Vec3[] = arc(0, 0, r + 0.03, y > 0 ? 0.35 : 0.5, y > 0 ? 2.8 : 2.6, 10).map(([u, v]) => [
      0,
      u,
      v,
    ]);
    addTube(b, g, 0.02, 5, { mat: 0, smooth: true });
    offset(b, st, [0, y, r]);
  }
  const tube = (p: Vec3[], t = 0.017, mat = 0) => {
    b.tint(1);
    addTube(b, p, t, 7, { mat, smooth: true });
  };
  const crank: Vec3 = [0, 0.09, 0.3];
  const seat: Vec3 = [0, 0.27, 0.8];
  const head: Vec3 = [0, -0.34, 0.86];
  tube([crank, seat]);
  tube([crank, [0, -0.36, 0.72]], 0.02);
  tube([[0, 0.25, 0.74], head]);
  for (const x of [-0.045, 0.045]) {
    tube(
      [
        [x * 0.4, 0.09, 0.3],
        [x, yb, r],
      ],
      0.011,
    );
    tube(
      [
        [x * 0.4, 0.24, 0.72],
        [x, yb, r],
      ],
      0.01,
    );
    tube(
      [
        [x, -0.38, 0.68],
        [x, -0.44, 0.52],
        [x, yf, r],
      ],
      0.012,
    );
  }
  tube(
    [
      [0, -0.39, 0.66],
      [0, -0.32, 0.98],
    ],
    0.018,
  );
  tube(
    [
      [-0.28, -0.12, 0.98],
      [-0.2, -0.24, 1.02],
      [0, -0.32, 1.0],
      [0.2, -0.24, 1.02],
      [0.28, -0.12, 0.98],
    ],
    0.011,
    2,
  );
  for (const s of [-1, 1])
    tube(
      [
        [s * 0.285, -0.1, 0.978],
        [s * 0.255, -0.17, 0.99],
      ],
      0.017,
      3,
    );
  const st = b.vertexCount;
  b.tint(0.95);
  addPanel(
    b,
    [
      [-0.1, 0],
      [0.1, 0],
      [0.085, 0.045],
      [-0.085, 0.045],
    ],
    -0.13,
    0.13,
    { mat: 3 },
  );
  b.paint(st, (p) => (p[2] > 0.03 ? 1 : 0.7));
  offset(b, st, [0, 0.3, 0.83]);
  for (let i = st; i < b.vertexCount; i++) if (b.positions[i * 3 + 1] < 0.25) b.positions[i * 3] *= 0.35;
  const c = b.vertexCount;
  addDrum(b, [0, 0, -0.006], 0.085, 0.085, 0.012, 14, { mat: 2 });
  tipY(b, c, Math.PI / 2, [0.045, crank[1], crank[2]]);
  tube(
    [
      [0.06, crank[1], crank[2]],
      [0.06, crank[1] - 0.12, crank[2] - 0.11],
    ],
    0.009,
    2,
  );
  tube(
    [
      [-0.06, crank[1], crank[2]],
      [-0.06, crank[1] + 0.12, crank[2] + 0.11],
    ],
    0.009,
    2,
  );
  box(b, [0.06, crank[1] - 0.16, crank[2] - 0.125], [0.15, crank[1] - 0.08, crank[2] - 0.1], 1);
  box(b, [-0.15, crank[1] + 0.08, crank[2] + 0.1], [-0.06, crank[1] + 0.16, crank[2] + 0.125], 1);
  const lamp = b.vertexCount;
  addLathe(
    b,
    [
      [0, 0],
      [0.03, 0.01],
      [0.042, 0.06],
      [0, 0.06],
    ],
    9,
    { mat: 2, smooth: true },
  );
  tipX(b, lamp, Math.PI / 2, [0, -0.38, 0.84]);
  if (o.basket) {
    b.tint(0.9);
    const k = b.vertexCount;
    addLathe(
      b,
      [
        [0, 0],
        [0.12, 0],
        [0.16, 0.2],
        [0.145, 0.2],
        [0.11, 0.02],
        [0, 0.02],
      ],
      10,
      { mat: 3, smooth: true },
    );
    for (const z of [0.07, 0.14, 0.2]) {
      b.tint(0.7);
      addLathe(
        b,
        [
          [0.122 + z * 0.2, z - 0.01],
          [0.13 + z * 0.2, z],
          [0.122 + z * 0.2, z + 0.01],
        ],
        10,
        { mat: 3 },
      );
    }
    offset(b, k, [0, -0.52, 0.76]);
  }
  tube(
    [
      [0.02, 0.2, 0.3],
      [0.2, 0.24, 0.0],
    ],
    0.009,
    2,
  );
  tipY(b, 0, 0.09, [0, 0, 0.0]);
  b.tint(1);
  return b;
}

const CAR_BODIES = ['COMPACT', 'VAN', 'PICKUP'] as const;

/** Slots: paint, glass, black, steel, lamp (headlights), berry (tail lights), white. A small round car along Y, front at −Y. */
export function buildCar(o: { body: (typeof CAR_BODIES)[number]; lights: boolean; seed: number }): Shape {
  const b = new Shape();
  const van = o.body === 'VAN';
  const pick = o.body === 'PICKUP';
  const L = van ? 4.1 : pick ? 4.3 : 3.6;
  const W = 1.6;
  const wheel = 0.31;
  const yF = -L / 2 + 0.72;
  const yR = L / 2 - 0.72;
  // the body: cross sections along Y, each a rounded box; the lower part, then the cabin
  const section = (y: number, z0: number, z1: number, w: number, tuck: number): Vec3[] => {
    const h = w / 2;
    const c = Math.min(0.13, (z1 - z0) * 0.4);
    return [
      [-h + tuck * 0.6 + 0.05, y, z0],
      [h - tuck * 0.6 - 0.05, y, z0],
      [h, y, z0 + 0.12],
      [h, y, z1 - c],
      [h - c * 0.35 - tuck * 0.3, y, z1 - c * 0.3],
      [h - c - tuck, y, z1],
      [-h + c + tuck, y, z1],
      [-h + c * 0.35 + tuck * 0.3, y, z1 - c * 0.3],
      [-h, y, z1 - c],
      [-h, y, z0 + 0.12],
    ];
  };
  const belt = 0.86;
  const lower: [number, number, number, number][] = [
    [-L / 2 + 0.02, 0.36, 0.6, W - 0.36],
    [-L / 2 + 0.06, 0.28, 0.7, W - 0.14],
    [-L / 2 + 0.26, 0.24, 0.78, W],
    [yF + 0.3, 0.24, van ? belt : 0.84, W + 0.02],
    [0, 0.24, belt + 0.02, W + 0.03],
    [yR - 0.2, 0.24, belt + 0.01, W + 0.02],
    [L / 2 - 0.2, 0.26, van ? belt : pick ? 0.84 : 0.8, W],
    [L / 2 - 0.05, 0.3, 0.74, W - 0.12],
    [L / 2 - 0.01, 0.36, 0.64, W - 0.3],
  ];
  b.tint(1);
  addRingSurface(
    b,
    lower.map(([y, z0, z1, w]) => section(y, z0, z1, w, 0)),
    { mat: 0, smooth: true, capStart: true, capEnd: true },
  );
  const top = van ? 1.95 : 1.46;
  const cab: [number, number, number][] = van
    ? [
        [-L / 2 + 0.42, belt - 0.05, W - 0.06],
        [-L / 2 + 0.72, 1.62, W - 0.12],
        [-L / 2 + 0.98, top - 0.03, W - 0.2],
        [0, top, W - 0.16],
        [L / 2 - 0.24, top - 0.03, W - 0.18],
        [L / 2 - 0.08, belt - 0.05, W - 0.08],
      ]
    : pick
      ? [
          [-0.98, belt - 0.08, W - 0.1],
          [-0.55, 1.36, W - 0.26],
          [-0.36, top, W - 0.36],
          [0.18, top, W - 0.36],
          [0.36, 1.36, W - 0.28],
          [0.42, belt - 0.08, W - 0.12],
        ]
      : [
          [-0.98, belt - 0.08, W - 0.1],
          [-0.52, 1.34, W - 0.28],
          [-0.28, top, W - 0.38],
          [0.6, top, W - 0.38],
          [1.0, 1.3, W - 0.32],
          [1.42, belt - 0.1, W - 0.16],
        ];
  b.tint(0.98);
  addRingSurface(
    b,
    cab.map(([y, z, w]) => section(y, belt - 0.12, Math.max(z, belt), w, z > belt ? 0.05 : 0)),
    { mat: 0, smooth: true, capStart: true, capEnd: true },
  );
  // windows: panes set a hair outside the cabin
  const pane = (p: Vec3[], e = 0.62) => {
    b.tint(1);
    const mid = p.reduce(
      (a, q) => [a[0] + q[0] / p.length, a[1] + q[1] / p.length, a[2] + q[2] / p.length] as Vec3,
      [0, 0, 0] as Vec3,
    );
    const v = p.map((q) => {
      b.tint(q[2] > mid[2] ? 1 : e);
      return b.vert(q);
    });
    b.face(v, 1, false);
  };
  const [c0, c1, , , c4, c5] = cab;
  const slant = (a: readonly number[], c: readonly number[], z: number): number =>
    a[0] + ((c[0] - a[0]) * (z - Math.max(a[1], belt))) / (c[1] - Math.max(a[1], belt));
  const zb = belt + 0.05;
  const zt = c1[1] - (van ? 0.02 : 0.0);
  {
    // windscreen and rear window follow the slant of the cabin's ends
    const w0 = c0[2] / 2 - 0.14;
    const w1 = c1[2] / 2 - 0.16;
    pane([
      [-w0, slant(c0, c1, zb) - 0.015, zb],
      [w0, slant(c0, c1, zb) - 0.015, zb],
      [w1, slant(c0, c1, zt) - 0.018, zt],
      [-w1, slant(c0, c1, zt) - 0.018, zt],
    ]);
    const r0 = c5[2] / 2 - 0.16;
    const r1 = c4[2] / 2 - 0.18;
    const zr = c4[1] - (van ? 0.35 : 0.02);
    pane([
      [r0, slant(c5, c4, zb) + 0.018, zb],
      [-r0, slant(c5, c4, zb) + 0.018, zb],
      [-r1, slant(c5, c4, zr) + 0.02, zr],
      [r1, slant(c5, c4, zr) + 0.02, zr],
    ]);
  }
  const sideTop = van ? 1.6 : 1.33;
  const xs = (z: number) => W / 2 - 0.055 - ((z - belt) * (van ? 0.045 : 0.15)) / 0.5;
  const panes: Vec2[] = van
    ? [[-1.38, -0.52]]
    : pick
      ? [[-0.62, 0.3]]
      : [
          [-0.62, 0.1],
          [0.2, 0.92],
        ];
  for (const s of [-1, 1])
    panes.forEach(([y0, y1], i) => {
      const lean0 = i === 0 ? 0.26 : 0;
      const lean1 = i === panes.length - 1 && !van ? (pick ? 0.04 : 0.22) : 0;
      const p: Vec3[] = [
        [s * (xs(zb) + 0.016), y0, zb],
        [s * (xs(zb) + 0.016), y1, zb],
        [s * (xs(sideTop) + 0.018), y1 - lean1, sideTop],
        [s * (xs(sideTop) + 0.018), y0 + lean0, sideTop],
      ];
      pane(s > 0 ? p : p.slice().reverse());
    });
  // wheels in dark arches
  for (const y of [yF, yR])
    for (const s of [-1, 1]) {
      const a = b.vertexCount;
      b.tint(0.5);
      addPanel(b, arc(0, 0, wheel + 0.07, -0.15, Math.PI + 0.15, 12), -0.02, 0.005, { mat: 2 });
      b.place(a, [s * (W / 2 + 0.012), y, wheel], (s * Math.PI) / 2);
      const w = b.vertexCount;
      b.tint(0.9);
      addLathe(
        b,
        [
          [0, -0.1],
          [wheel * 0.92, -0.1],
          [wheel, -0.06],
          [wheel, 0.06],
          [wheel * 0.92, 0.095],
          [wheel * 0.66, 0.095],
        ],
        18,
        { mat: 2, smooth: true },
      );
      b.tint(1);
      addLathe(
        b,
        [
          [wheel * 0.68, 0.06],
          [wheel * 0.66, 0.1],
          [wheel * 0.52, 0.085],
          [wheel * 0.3, 0.12],
          [0, 0.125],
        ],
        18,
        { mat: 3, smooth: true },
      );
      tipY(b, w, (s * Math.PI) / 2, [s * (W / 2 - 0.06), y, wheel]);
    }
  // bumpers, lights, grille, handles, plates
  for (const [y, s] of [
    [-L / 2, -1],
    [L / 2, 1],
  ] as const) {
    b.tint(1);
    addTube(
      b,
      [
        [-W / 2 + 0.08, y - s * 0.14, 0.42],
        [-W / 2 + 0.26, y + s * 0.03, 0.42],
        [W / 2 - 0.26, y + s * 0.03, 0.42],
        [W / 2 - 0.08, y - s * 0.14, 0.42],
      ],
      0.045,
      7,
      { mat: 3, smooth: true },
    );
    box(
      b,
      [-0.24, y + s * 0.03 - 0.02 * (s < 0 ? 1 : 0), 0.46],
      [0.24, y + s * 0.03 + 0.02 * (s > 0 ? 1 : 0), 0.57],
      6,
    );
  }
  for (const s of [-1, 1]) {
    const f = b.vertexCount;
    b.tint(1);
    addLathe(
      b,
      [
        [0.155, -0.06],
        [0.155, 0.03],
        [0.125, 0.045],
      ],
      14,
      { mat: 3, smooth: true },
    );
    addLathe(
      b,
      [
        [0.13, 0.035],
        [0.08, 0.062],
        [0, 0.07],
      ],
      14,
      { mat: o.lights ? 4 : 6, smooth: true },
    );
    tipX(b, f, Math.PI / 2, [s * (W / 2 - 0.3), -L / 2 + 0.05, 0.64]);
    b.tint(o.lights ? 1 : 0.8);
    addBevelBox(
      b,
      [s * (W / 2 - 0.24) - 0.08, L / 2 - 0.09, 0.56],
      [s * (W / 2 - 0.24) + 0.08, L / 2 + 0.0, 0.7],
      0.015,
      { mat: 5 },
    );
    box(
      b,
      [s * (W / 2 + 0.01) - 0.015, 0.02, 0.76],
      [s * (W / 2 + 0.01) + 0.03 * (s > 0 ? 1 : 0.5), 0.17, 0.79],
      3,
    );
    // mirror
    b.tint(1);
    addBevelBox(
      b,
      [s * (W / 2 + 0.08) - 0.06, -0.78, 0.92],
      [s * (W / 2 + 0.08) + 0.06, -0.72, 1.03],
      0.015,
      { mat: 0 },
    );
  }
  for (let i = 0; i < 4; i++)
    box(b, [-0.26, -L / 2 + 0.0, 0.56 + i * 0.035], [0.26, -L / 2 + 0.05, 0.574 + i * 0.035], 3);
  // sills, and a line between door and body
  for (const s of [-1, 1]) {
    box(b, [s * (W / 2 - 0.02) - 0.03, yF + 0.42, 0.23], [s * (W / 2 - 0.02) + 0.03, yR - 0.42, 0.3], 2, 0.8);
    for (const y of van ? [-0.42] : pick ? [0.36] : [0.15])
      box(
        b,
        [s * (W / 2 + 0.013) - 0.006, y - 0.006, 0.34],
        [s * (W / 2 + 0.013) + 0.006, y + 0.006, belt - 0.06],
        2,
        0.6,
      );
  }
  if (pick) {
    // the bed: dark inside
    b.tint(0.5);
    b.face(
      [
        b.vert([-W / 2 + 0.16, 0.5, 0.875]),
        b.vert([W / 2 - 0.16, 0.5, 0.875]),
        b.vert([W / 2 - 0.16, L / 2 - 0.24, 0.865]),
        b.vert([-W / 2 + 0.16, L / 2 - 0.24, 0.865]),
      ],
      2,
      false,
    );
    for (const s of [-1, 1])
      box(
        b,
        [s * (W / 2 - 0.1) - 0.05, 0.44, belt - 0.04],
        [s * (W / 2 - 0.1) + 0.05, L / 2 - 0.14, belt + 0.1],
        0,
      );
    box(b, [-W / 2 + 0.05, L / 2 - 0.22, belt - 0.1], [W / 2 - 0.05, L / 2 - 0.14, belt + 0.1], 0);
  }
  b.paint(0, (p) => 0.72 + 0.28 * smoothstep(0.15, 0.7, p[2]));
  b.tint(1);
  return b;
}

/** Slots: cloth, cloth_b, cloth_c, iron. Washing or little flags on a line along X that hangs through. */
export function buildLine(o: {
  length: number;
  kind: 'LAUNDRY' | 'BUNTING';
  sag: number;
  seed: number;
}): Shape {
  const b = new Shape();
  const rng = new Rng(o.seed, 0x6c61);
  const L = o.length / 2;
  const z = (x: number) => -o.sag * (1 - (x / L) ** 2);
  const p: Vec3[] = [];
  for (let i = 0; i <= 14; i++) p.push([-L + (o.length * i) / 14, 0, z(-L + (o.length * i) / 14)]);
  b.tint(0.9);
  addTube(b, p, 0.009, 4, { mat: 3, smooth: true });
  const both = (line: Vec2[], x: number, swing: number, mat: number) => {
    const s = b.vertexCount;
    addPanel(b, line, -0.006, 0.006, { mat });
    tipX(b, s, swing, [x, 0, z(x) + 0.004]);
  };
  if (o.kind === 'BUNTING') {
    const n = Math.round(o.length / 0.36);
    for (let i = 0; i < n; i++) {
      b.tint(rng.range(0.86, 1));
      both(
        [
          [-0.13, 0],
          [0, -0.3],
          [0.13, 0],
        ],
        -L + (o.length * (i + 0.5)) / n,
        rng.spread(0.18),
        i % 3,
      );
    }
  } else {
    let x = -L + 0.5;
    while (x < L - 0.6) {
      const w = rng.range(0.4, 0.95);
      const kind = rng.int(0, 2);
      const mat = rng.pick([1, 1, 0, 2]);
      b.tint(rng.range(0.85, 1));
      const c = x + w / 2;
      if (kind === 0)
        both(
          [
            [-w / 2, 0],
            [-w / 2 + 0.02, -w * 1.1],
            [w / 2 - 0.01, -w * 1.06],
            [w / 2, 0],
          ],
          c,
          rng.spread(0.12),
          mat,
        );
      else if (kind === 1)
        both(
          [
            [-0.2, 0],
            [-0.36, -0.12],
            [-0.3, -0.24],
            [-0.19, -0.18],
            [-0.2, -0.62],
            [0.2, -0.62],
            [0.19, -0.18],
            [0.3, -0.24],
            [0.36, -0.12],
            [0.2, 0],
            [0.08, -0.05],
            [-0.08, -0.05],
          ],
          c,
          rng.spread(0.12),
          mat,
        );
      else
        both(
          [
            [-0.18, 0],
            [-0.2, -0.8],
            [-0.03, -0.8],
            [0, -0.26],
            [0.03, -0.8],
            [0.2, -0.8],
            [0.18, 0],
          ],
          c,
          rng.spread(0.12),
          mat,
        );
      x += w + rng.range(0.1, 0.3);
    }
  }
  b.tint(1);
  return b;
}

/** Slots: timber, sign. A signpost with boards that point both ways. */
export function buildSignpost(o: { height: number; boards: number; seed: number }): Shape {
  const b = new Shape();
  const rng = new Rng(o.seed, 0x7369);
  b.tint(0.95);
  addTube(
    b,
    [
      [0, 0, -0.4],
      [0.01, 0, o.height],
    ],
    (q) => 0.065 - 0.012 * q,
    8,
    { mat: 0, smooth: true },
  );
  b.ground(0, 0.65, 0, 0.4);
  for (let i = 0; i < o.boards; i++) {
    const s = b.vertexCount;
    const w = rng.range(0.62, 0.85);
    b.tint(rng.range(0.84, 1));
    const d = i % 2 ? -1 : 1;
    const line: Vec2[] = [
      [-0.16, -0.085],
      [w - 0.12, -0.085],
      [w, 0],
      [w - 0.12, 0.085],
      [-0.16, 0.085],
    ];
    addPanel(b, d > 0 ? line : line.map(([x, z]): Vec2 => [-x, z]).reverse(), -0.09, -0.06, { mat: 1 });
    b.tint(0.45);
    const n = rng.int(4, 7);
    for (let k = 0; k < n; k++)
      addBox(
        b,
        [d * (0.02 + k * 0.075) - 0.02, -0.096, -0.03],
        [d * (0.02 + k * 0.075) + 0.02, -0.09, 0.03 + 0.015 * (k % 2)],
        { mat: 0 },
      );
    b.place(s, [0, 0, o.height - 0.22 - i * 0.26], rng.spread(0.45));
  }
  b.tint(1);
  return b;
}

/** Slots: plastic (red paint), iron, white. A pillar post box. */
export function buildPostBox(): Shape {
  const b = new Shape();
  b.tint(1);
  addLathe(
    b,
    [
      [0, 0],
      [0.27, 0],
      [0.27, 0.1],
      [0.23, 0.13],
      [0.22, 1.25],
      [0.28, 1.29],
      [0.28, 1.36],
      [0.2, 1.44],
      [0, 1.5],
    ],
    18,
    { mat: 0, smooth: true },
  );
  b.ground(0, 0.7, 0, 0.3);
  box(b, [-0.11, -0.245, 1.08], [0.11, -0.2, 1.13], 1);
  box(b, [-0.1, -0.24, 0.8], [0.1, -0.2, 0.97], 2);
  box(b, [-0.13, -0.238, 0.35], [-0.122, -0.2, 1.0], 1, 0.7);
  return b;
}

/** Slots: linen, timber. Full sacks that lean against each other. */
export function buildSacks(o: { count: number; seed: number }): Shape {
  const b = new Shape();
  const rng = new Rng(o.seed, 0x7361);
  for (let i = 0; i < o.count; i++) {
    const s = b.vertexCount;
    const r = rng.range(0.2, 0.26);
    const h = rng.range(0.55, 0.72);
    const k = rng.range(0.82, 1);
    b.tint(k, k * 0.95, k * 0.86);
    addLathe(
      b,
      [
        [0, 0],
        [r * 0.85, 0],
        [r * 1.08, h * 0.2],
        [r, h * 0.6],
        [r * 0.6, h * 0.84],
        [r * 0.2, h * 0.92],
        [r * 0.42, h * 1.08],
        [r * 0.3, h * 1.09],
        [0, h * 0.95],
      ],
      10,
      { mat: 0, smooth: true },
    );
    b.tint(0.8);
    addLathe(
      b,
      [
        [r * 0.24, h * 0.89],
        [r * 0.3, h * 0.92],
        [r * 0.24, h * 0.95],
      ],
      8,
      { mat: 1 },
    );
    const a = (TAU * i) / Math.max(1, o.count) + rng.spread(0.3);
    const d = o.count > 1 ? 0.27 : 0;
    tipX(b, s, rng.spread(0.08), [Math.cos(a) * d, Math.sin(a) * d * 0.8, 0]);
  }
  b.ground(0, 0.65, 0, 0.3);
  b.tint(1);
  return b;
}

const size3 = (def: [number, number, number], text: string) =>
  z
    .tuple([z.number().min(0.1).max(3), z.number().min(0.1).max(3), z.number().min(0.05).max(3)])
    .default(def)
    .describe(text);

export const STREET_PROPS: readonly SetPropDef[] = [
  prop({
    id: 'street_lamp',
    name: 'Street Lamp',
    category: 'STREET',
    description: 'Cast-iron lamp post with one or two lanterns',
    params: {
      height: metres(1.5, 7, 3.2, 'Height of the post'),
      arms: count(1, 2, 1, 'Lanterns'),
      lit: flag(false, 'It burns'),
    },
    slots: ['iron', 'lamp', 'glass'],
    build: buildStreetLamp,
  }),
  prop({
    id: 'bench',
    name: 'Bench',
    category: 'STREET',
    description: 'Park bench of wooden slats on iron feet; the seat is 0.46 m high',
    params: { width: metres(0.8, 3, 1.6, 'Width'), back: flag(true, 'With a back'), seed: seed() },
    slots: ['wood', 'iron'],
    build: buildBench,
  }),
  prop({
    id: 'barrel',
    name: 'Barrel',
    category: 'STREET',
    description: 'Barrel of staves with iron hoops',
    params: {
      height: metres(0.3, 1.6, 0.9, 'Height'),
      radius: metres(0.12, 0.8, 0.33, 'Largest radius'),
      open: flag(false, 'Without its lid'),
      lying: flag(false, 'Lies on its side, between wedges'),
      seed: seed(),
    },
    slots: ['wood', 'iron'],
    build: buildBarrel,
  }),
  prop({
    id: 'crate',
    name: 'Crate',
    category: 'STREET',
    description: 'Box of boards, empty, filled or closed',
    params: {
      size: size3([0.6, 0.42, 0.32], 'Width, depth, height (m)'),
      fill: choice(FILLS, 'EMPTY', 'What it holds'),
      lid: flag(false, 'Closed with a lid'),
      seed: seed(),
    },
    slots: ['plank', 'food', 'food_b'],
    recolor: (p): Record<string, string> =>
      p.fill === 'APPLES'
        ? { food: 'food_c' }
        : p.fill === 'BREAD'
          ? { food: 'bread' }
          : p.fill === 'STRAW'
            ? { food: 'seed' }
            : {},
    build: buildCrate,
  }),
  prop({
    id: 'market_stall',
    name: 'Market Stall',
    category: 'STREET',
    description: 'Stall with a striped cloth roof and goods on its table',
    params: {
      width: metres(1.4, 5, 2.6, 'Width'),
      goods: choice(['FRUIT', 'BREAD', 'FLOWERS', 'POTTERY'] as const, 'FRUIT', 'What is sold'),
      seed: seed(),
    },
    slots: ['cloth', 'cloth_b', 'wood', 'plank', 'food', 'food_b', 'food_c', 'bread'],
    recolor: (p): Record<string, string> =>
      p.goods === 'FLOWERS'
        ? { food: 'heart', food_c: 'petal_b' }
        : p.goods === 'POTTERY'
          ? { food: 'clay', food_c: 'ceramic_b' }
          : {},
    build: buildMarketStall,
  }),
  prop({
    id: 'well',
    name: 'Well',
    category: 'STREET',
    description: 'Round stone well with a winch, a bucket and a shingle roof',
    params: { radius: metres(0.6, 1.4, 0.85, 'Radius'), seed: seed() },
    slots: ['stone', 'timber', 'shingle', 'iron', 'water', 'cloth_b', 'plank'],
    build: buildWell,
  }),
  prop({
    id: 'fountain',
    name: 'Fountain',
    category: 'STREET',
    description: 'Stone fountain: eight-sided basin on a step, a column with a bowl, falling water',
    params: {
      radius: metres(1, 5, 1.8, 'Radius of the basin'),
      running: flag(true, 'Water falls from its bowl'),
      seed: seed(),
    },
    slots: ['stone', 'water', 'foam', 'iron'],
    build: buildFountain,
  }),
  prop({
    id: 'picket_fence',
    name: 'Picket Fence',
    category: 'STREET',
    description: 'Fence of painted pickets along X, with room for a gate in its middle if wanted',
    params: {
      length: metres(0.6, 30, 4, 'Length'),
      height: metres(0.5, 1.8, 0.95, 'Height'),
      gate: metres(0, 3, 0, 'Width of the opening in its middle'),
      age: share(0.3, 'How crooked it is'),
      seed: seed(),
    },
    slots: ['trim', 'timber'],
    build: buildPicketFence,
  }),
  prop({
    id: 'stone_wall',
    name: 'Dry Stone Wall',
    category: 'STREET',
    description: 'Low wall of field stones along X',
    params: {
      length: metres(0.6, 20, 4, 'Length'),
      height: metres(0.3, 2.2, 0.85, 'Height'),
      age: share(0.4, 'Moss on its top'),
      snow: share(0, 'Snow on its top'),
      seed: seed(),
    },
    slots: ['stone', 'snow', 'moss'],
    build: buildStoneWall,
  }),
  prop({
    id: 'hedge',
    name: 'Hedge',
    category: 'STREET',
    description: 'Clipped hedge along X',
    params: {
      length: metres(0.5, 20, 4, 'Length'),
      height: metres(0.3, 3, 1.1, 'Height'),
      depth: metres(0.25, 2, 0.6, 'Depth'),
      snow: share(0, 'Snow on its top'),
      seed: seed(),
      twigs: twigs(),
    },
    slots: ['leaf_b', 'snow'],
    build: buildHedge,
  }),
  prop({
    id: 'flower_tub',
    name: 'Flower Tub',
    category: 'STREET',
    description: 'Tub full of flowers',
    params: {
      radius: metres(0.1, 1, 0.3, 'Radius'),
      height: metres(0.1, 1, 0.38, 'Height of the tub'),
      seed: seed(),
    },
    slots: ['clay', 'leaf_b', 'petal', 'petal_b', 'soil'],
    build: buildFlowerTub,
  }),
  prop({
    id: 'cart',
    name: 'Hand Cart',
    category: 'STREET',
    description: 'Two-wheeled wooden cart, its shafts to the front',
    params: { load: choice(['EMPTY', 'HAY'] as const, 'EMPTY', 'What it carries'), seed: seed() },
    slots: ['wood', 'plank', 'iron', 'seed'],
    build: buildCart,
  }),
  prop({
    id: 'bicycle',
    name: 'Bicycle',
    category: 'STREET',
    description: 'Old bicycle on its stand, along Y',
    params: { basket: flag(true, 'A basket on the handlebar'), seed: seed() },
    slots: ['paint', 'black', 'steel', 'leather'],
    build: buildBicycle,
  }),
  prop({
    id: 'car',
    name: 'Small Car',
    category: 'STREET',
    description: 'Small rounded car along Y, its front at −Y',
    params: {
      body: choice(CAR_BODIES, 'COMPACT', 'Its form'),
      lights: flag(false, 'Headlights on'),
      seed: seed(),
    },
    slots: ['paint', 'glass', 'black', 'steel', 'lamp', 'berry', 'white'],
    crease: 0.55,
    build: buildCar,
  }),
  prop({
    id: 'line',
    name: 'Line across the Street',
    category: 'STREET',
    description: 'A line along X that hangs through, with washing or little flags; its ends are at z = 0',
    params: {
      length: metres(1, 20, 7, 'Length'),
      kind: choice(['LAUNDRY', 'BUNTING'] as const, 'BUNTING', 'What hangs on it'),
      sag: metres(0, 2, 0.45, 'How far it hangs through'),
      seed: seed(),
    },
    slots: ['cloth', 'cloth_b', 'cloth_c', 'iron'],
    build: buildLine,
  }),
  prop({
    id: 'signpost',
    name: 'Signpost',
    category: 'STREET',
    description: 'Wooden post with boards that point the ways',
    params: { height: metres(1, 4, 2.3, 'Height'), boards: count(1, 5, 3, 'Boards'), seed: seed() },
    slots: ['timber', 'wood_c'],
    build: buildSignpost,
  }),
  prop({
    id: 'post_box',
    name: 'Post Box',
    category: 'STREET',
    description: 'Round pillar box',
    params: {},
    slots: ['plastic', 'black', 'white'],
    build: buildPostBox,
  }),
  prop({
    id: 'sacks',
    name: 'Sacks',
    category: 'STREET',
    description: 'Full sacks, tied up',
    params: { count: count(1, 5, 3, 'How many'), seed: seed() },
    slots: ['linen', 'timber'],
    build: buildSacks,
  }),
];
