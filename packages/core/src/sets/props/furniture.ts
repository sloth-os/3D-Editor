import type { Vec2, Vec3 } from '../../math/types';
import { addBox, addLathe, addRingSurface, addTube, smoothstep } from '../../generate/builder';
import { Rng } from '../../generate/random';
import { Shape, addBeam, addBevelBox, addDrum, addPanel, arc, offset } from '../shape';
import { choice, count, flag, metres, prop, seed, share, type SetPropDef } from './define';
import { box, tipX, tipY } from './street';

/*
 * Furniture: tables, seats, beds, cupboards, shelves with books, the fittings of a kitchen, a shop, a
 * classroom and a workshop. Backs stand at +Y (against a wall), fronts face −Y.
 */

const TAU = Math.PI * 2;

/** A cushion: a box with a soft swelling on top, corners rounded. */
export function addCushion(
  b: Shape,
  min: Readonly<Vec3>,
  max: Readonly<Vec3>,
  mat: number,
  puff = 0.25,
): void {
  const n = 5;
  const m = 7;
  const mid: Vec3 = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2];
  const h: Vec3 = [(max[0] - min[0]) / 2, (max[1] - min[1]) / 2, (max[2] - min[2]) / 2];
  // a superellipsoid: flat sides, round edges
  const e = 0.32 + puff * 0.4;
  const p = (v: number, k: number) => Math.sign(v) * Math.abs(v) ** k;
  const rows: Vec3[][] = [];
  for (let j = 0; j <= n; j++) {
    const a = -Math.PI / 2 + (Math.PI * j) / n;
    const ring: Vec3[] = [];
    for (let i = 0; i < m * 2; i++) {
      const t = (TAU * (i + 0.5)) / (m * 2);
      ring.push([
        mid[0] + h[0] * p(Math.cos(a), e) * p(Math.cos(t), e * 0.8),
        mid[1] + h[1] * p(Math.cos(a), e) * p(Math.sin(t), e * 0.8),
        mid[2] + h[2] * p(Math.sin(a), e),
      ]);
    }
    rows.push(ring);
  }
  const start = b.vertexCount;
  addRingSurface(b, rows.slice(1, -1), { mat, smooth: true, capStart: true, capEnd: true });
  b.paint(start, (q) => 0.74 + 0.26 * smoothstep(min[2], max[2], q[2]));
}

/** A turned leg from the floor to `h`. */
function leg(b: Shape, x: number, y: number, h: number, r: number, mat: number, turned: boolean): void {
  const s = b.vertexCount;
  if (turned)
    addLathe(
      b,
      [
        [0, 0],
        [r * 0.62, 0],
        [r * 0.8, h * 0.08],
        [r * 0.6, h * 0.14],
        [r, h * 0.55],
        [r * 0.7, h * 0.74],
        [r * 1.1, h * 0.8],
        [r * 1.1, h],
        [0, h],
      ],
      8,
      { mat, smooth: true },
    );
  else
    addLathe(
      b,
      [
        [0, 0],
        [r * 0.7, 0],
        [r, h],
        [0, h],
      ],
      4,
      { mat, angle0: Math.PI / 4 },
    );
  offset(b, s, [x, y, 0]);
}

/** Slots: wood, cloth_b, cloth. */
export function buildTable(o: {
  width: number;
  depth: number;
  height: number;
  round: boolean;
  cloth: boolean;
  seed: number;
}): Shape {
  const b = new Shape();
  const rng = new Rng(o.seed, 0x7462);
  const [w, d, h] = [o.width / 2, o.depth / 2, o.height];
  if (o.round) {
    b.tint(1);
    addDrum(b, [0, 0, h - 0.035], w, w, 0.035, 28, { mat: 0, chamfer: 0.008 });
    b.tint(0.9);
    addLathe(
      b,
      [
        [0, 0.28],
        [0.045, 0.28],
        [0.06, 0.4],
        [0.04, h * 0.72],
        [0.07, h - 0.1],
        [w * 0.45, h - 0.036],
        [0, h - 0.036],
      ],
      12,
      { mat: 0, smooth: true },
    );
    for (let i = 0; i < 3; i++) {
      const a = (TAU * i) / 3 + 0.5;
      addTube(
        b,
        [
          [0, 0, 0.32],
          [Math.cos(a) * w * 0.3, Math.sin(a) * w * 0.3, 0.2],
          [Math.cos(a) * w * 0.62, Math.sin(a) * w * 0.62, 0.025],
        ],
        0.026,
        6,
        { mat: 0, smooth: true },
      );
    }
  } else {
    const n = Math.max(3, Math.round(o.depth / 0.16));
    for (let i = 0; i < n; i++) {
      b.tint(rng.range(0.86, 1));
      addBevelBox(
        b,
        [-w, -d + (o.depth * i) / n + 0.001, h - 0.038],
        [w, -d + (o.depth * (i + 1)) / n - 0.001, h],
        0.005,
        { mat: 0 },
      );
    }
    box(b, [-w + 0.07, -d + 0.07, h - 0.12], [w - 0.07, -d + 0.095, h - 0.038], 0, 0.8);
    box(b, [-w + 0.07, d - 0.095, h - 0.12], [w - 0.07, d - 0.07, h - 0.038], 0, 0.8);
    box(b, [-w + 0.07, -d + 0.095, h - 0.12], [-w + 0.095, d - 0.095, h - 0.038], 0, 0.8);
    box(b, [w - 0.095, -d + 0.095, h - 0.12], [w - 0.07, d - 0.095, h - 0.038], 0, 0.8);
    b.tint(0.92);
    for (const x of [-1, 1])
      for (const y of [-1, 1]) leg(b, x * (w - 0.09), y * (d - 0.09), h - 0.038, 0.035, 0, true);
  }
  if (o.cloth) {
    // a cloth: flat on top, hanging in folds
    const n = 48;
    const drop = 0.24;
    const edge = (i: number, z: number): Vec3 => {
      const a = (TAU * i) / n;
      let x: number;
      let y: number;
      if (o.round) [x, y] = [Math.cos(a) * (w + 0.012), Math.sin(a) * (w + 0.012)];
      else {
        const k = 1 / Math.max(Math.abs(Math.cos(a)), Math.abs(Math.sin(a)));
        [x, y] = [Math.cos(a) * k * (w + 0.012), Math.sin(a) * k * (d + 0.012)];
      }
      const f = z * (0.055 + 0.04 * Math.sin(i * 2.1));
      const l = Math.hypot(x, y);
      return [x + (x / l) * f, y + (y / l) * f, h + 0.006 - z * drop];
    };
    const rows = [0, 0.12, 0.6, 1].map((z) => Array.from({ length: n }, (_, i) => edge(i, z)));
    const st = b.vertexCount;
    b.tint(1);
    addRingSurface(b, rows.reverse(), { mat: 1, smooth: true, capEnd: true });
    b.paint(st, (p) => 0.8 + 0.2 * smoothstep(h - drop, h, p[2]));
  }
  b.tint(1);
  return b;
}

/** Slots: wood, fabric. */
export function buildChair(o: { style: 'WOOD' | 'PADDED' | 'STOOL'; seat: number }): Shape {
  const b = new Shape();
  const h = o.seat;
  if (o.style === 'STOOL') {
    b.tint(1);
    addDrum(b, [0, 0, h - 0.035], 0.17, 0.165, 0.035, 18, { mat: 0, chamfer: 0.008 });
    b.tint(0.9);
    for (let i = 0; i < 4; i++) {
      const a = (TAU * (i + 0.5)) / 4;
      addTube(
        b,
        [
          [Math.cos(a) * 0.2, Math.sin(a) * 0.2, 0],
          [Math.cos(a) * 0.12, Math.sin(a) * 0.12, h - 0.03],
        ],
        0.016,
        6,
        { mat: 0, smooth: true },
      );
      const a2 = (TAU * (i + 1.5)) / 4;
      const z = 0.18 + 0.05 * (i % 2);
      const k = 0.2 - (0.08 * z) / h;
      addTube(
        b,
        [
          [Math.cos(a) * k, Math.sin(a) * k, z],
          [Math.cos(a2) * k, Math.sin(a2) * k, z],
        ],
        0.01,
        5,
        { mat: 0, smooth: true },
      );
    }
    return b;
  }
  b.tint(1);
  addBevelBox(b, [-0.21, -0.21, h - 0.035], [0.21, 0.2, h], 0.012, { mat: 0 });
  if (o.style === 'PADDED') addCushion(b, [-0.2, -0.205, h - 0.01], [0.2, 0.18, h + 0.05], 1);
  b.tint(0.9);
  for (const x of [-1, 1]) {
    addTube(
      b,
      [
        [x * 0.19, -0.185, 0],
        [x * 0.18, -0.175, h - 0.03],
      ],
      0.018,
      6,
      { mat: 0, smooth: true },
    );
    addTube(
      b,
      [
        [x * 0.19, 0.24, 0],
        [x * 0.18, 0.18, h - 0.03],
        [x * 0.18, 0.2, h + 0.2],
        [x * 0.185, 0.26, h + 0.45],
      ],
      0.018,
      6,
      { mat: 0, smooth: true },
    );
    addTube(
      b,
      [
        [x * 0.186, -0.18, 0.2],
        [x * 0.186, 0.21, 0.2],
      ],
      0.011,
      5,
      { mat: 0, smooth: true },
    );
  }
  addTube(
    b,
    [
      [-0.186, -0.18, 0.26],
      [0.186, -0.18, 0.26],
    ],
    0.011,
    5,
    { mat: 0, smooth: true },
  );
  for (const [z, y, t] of [
    [h + 0.4, 0.25, 0.05],
    [h + 0.25, 0.215, 0.03],
    [h + 0.12, 0.195, 0.022],
  ] as const) {
    b.tint(0.98);
    const s = b.vertexCount;
    addPanel(
      b,
      [
        [-0.18, -t],
        [0, -t * 0.8],
        [0.18, -t],
        [0.18, t],
        [0, t * 1.35],
        [-0.18, t],
      ],
      -0.009,
      0.009,
      { mat: 0 },
    );
    tipX(b, s, -0.16, [0, y, z]);
  }
  b.tint(1);
  return b;
}

/** Slots: fabric, wood, fabric_b. A padded seat for one or more. */
export function buildSofa(o: { seats: number; pillows: boolean; seed: number }): Shape {
  const b = new Shape();
  const rng = new Rng(o.seed, 0x736f);
  const sw = o.seats === 1 ? 0.66 : 0.6;
  const w = (sw * o.seats) / 2;
  const arm = 0.17;
  b.tint(0.9);
  for (const x of [-1, 1])
    for (const y of [-0.34, 0.34]) leg(b, x * (w + arm - 0.09), y, 0.13, 0.03, 1, false);
  b.tint(1);
  addCushion(b, [-w - arm + 0.03, -0.38, 0.11], [w + arm - 0.03, 0.42, 0.36], 0, -0.2);
  for (const x of [-1, 1]) {
    addCushion(b, [x > 0 ? w : -w - arm, -0.42, 0.12], [x > 0 ? w + arm : -w, 0.4, 0.62], 0, 0.02);
    const s = b.vertexCount;
    addLathe(
      b,
      [
        [0, -0.42],
        [0.095, -0.42],
        [0.105, -0.39],
        [0.105, 0.35],
        [0, 0.35],
      ],
      14,
      { mat: 0, smooth: true },
    );
    tipX(b, s, -Math.PI / 2, [x * (w + arm / 2), 0, 0.6]);
  }
  for (let i = 0; i < o.seats; i++) {
    const x0 = -w + sw * i;
    b.tint(rng.range(0.95, 1));
    addCushion(b, [x0 + 0.005, -0.43, 0.32], [x0 + sw - 0.005, 0.24, 0.5], 0, 0);
    const s = b.vertexCount;
    addCushion(b, [-sw / 2 + 0.005, -0.1, 0], [sw / 2 - 0.005, 0.1, 0.52], 0, 0.02);
    tipX(b, s, -0.17, [x0 + sw / 2, 0.23, 0.42]);
  }
  const s = b.vertexCount;
  b.tint(0.92);
  addCushion(b, [-w - 0.06, -0.08, 0.05], [w + 0.06, 0.09, 0.86], 0, -0.1);
  tipX(b, s, -0.13, [0, 0.36, 0.1]);
  if (o.pillows) {
    b.tint(1);
    for (const [x, a] of o.seats === 1
      ? [[0.02, 0.1]]
      : [
          [-w + 0.21, 0.32],
          [w - 0.22, -0.28],
        ]) {
      const c = b.vertexCount;
      addCushion(b, [-0.2, -0.065, 0], [0.2, 0.065, 0.38], 2, 0.75);
      tipY(b, c, a * 0.4, [0, 0, 0]);
      tipX(b, c, -0.3, [0, 0, 0]);
      b.place(c, [x, 0.06, 0.49], a);
    }
  }
  b.tint(1);
  return b;
}

/** Slots: wood, linen, fabric, fabric_b. The head stands at +Y. */
export function buildBed(o: { width: number; made: boolean; canopy: boolean; seed: number }): Shape {
  const b = new Shape();
  const rng = new Rng(o.seed, 0x6265);
  const w = o.width / 2;
  const L = 1.02;
  b.tint(0.95);
  for (const x of [-1, 1])
    for (const y of [-1, 1]) {
      const h = o.canopy ? 2.05 : y > 0 ? 1.06 : 0.62;
      const s = b.vertexCount;
      addLathe(
        b,
        [
          [0, 0],
          [0.034, 0],
          [0.034, 0.3],
          [0.042, 0.32],
          [0.034, 0.55],
          [0.03, h - 0.04],
          [0.045, h - 0.02],
          [0.04, h + 0.04],
          [0, h + 0.06],
        ],
        10,
        { mat: 0, smooth: true },
      );
      offset(b, s, [x * (w + 0.02), y * L, 0]);
    }
  if (o.canopy)
    for (const y of [-1, 1]) {
      addBeam(b, [-w, y * L, 1.98], [w, y * L, 1.98], 0.04, 0.05, { mat: 0 });
      addBeam(b, [y * (w + 0.02), -L, 1.98], [y * (w + 0.02), L, 1.98], 0.04, 0.05, { mat: 0 });
    }
  const board = (y: number, z0: number, z1: number) => {
    b.tint(0.97);
    addPanel(
      b,
      [
        [-w, z0],
        [w, z0],
        [w, z1 - 0.09],
        ...arc(0, z1 - 0.13, w, 0.25, Math.PI - 0.25, 9, 0.15),
        [-w, z1 - 0.09],
      ],
      y - 0.018,
      y + 0.018,
      { mat: 0 },
    );
  };
  board(L, 0.28, 1.02);
  board(-L, 0.22, 0.56);
  for (const x of [-1, 1])
    box(b, [x * (w + 0.01) - 0.016, -L, 0.22], [x * (w + 0.01) + 0.016, L, 0.36], 0, 0.9);
  b.tint(0.95);
  addCushion(b, [-w + 0.02, -L + 0.03, 0.28], [w - 0.02, L - 0.03, 0.52], 1, -0.35);
  // pillows and a quilt with a fold at its end
  const n = o.width > 1.25 ? 2 : 1;
  for (let i = 0; i < n; i++) {
    const s = b.vertexCount;
    b.tint(1);
    const pw = Math.min(0.36, w * 0.8);
    addCushion(b, [-pw, -0.22, -0.07], [pw, 0.22, 0.1], 1, 0.5);
    tipX(b, s, 0.38, [0, 0, 0]);
    b.place(s, [n === 1 ? 0 : (i ? 1 : -1) * w * 0.48, L - 0.3, 0.58], o.made ? 0 : rng.spread(0.2));
  }
  const nx = 14;
  const ny = 14;
  const y0 = -L + 0.02;
  const y1 = o.made ? 0.42 : 0.22;
  const grid: number[][] = [];
  for (let j = 0; j <= ny; j++) {
    const row: number[] = [];
    for (let i = 0; i <= nx; i++) {
      const u = (i / nx) * 2 - 1;
      const v = j / ny;
      const wide = w + 0.09;
      const x = u * wide;
      const over = Math.max(0, Math.abs(x) - (w - 0.03));
      const rumple = o.made ? 0.006 : 0.035;
      const wave = rumple * (Math.sin(x * 9 + v * 11 + o.seed) + Math.sin(v * 17 - x * 6));
      let z = 0.565 + wave + 0.025 * (1 - u * u);
      let xx = x;
      if (over > 0) {
        z = 0.55 - over * 2.4 + wave * 0.4;
        xx = Math.sign(x) * (w + 0.03 + 0.012 * Math.sin(v * 21 + i));
      }
      b.tint(0.78 + 0.22 * smoothstep(0.3, 0.58, z) + (o.made ? 0 : wave * 1.2));
      const skew = o.made ? 0 : 0.12 * u;
      row.push(b.vert([xx, y0 + (y1 + skew - y0) * v, z]));
    }
    grid.push(row);
  }
  for (let j = 0; j < ny; j++)
    for (let i = 0; i < nx; i++)
      b.face(
        [grid[j][i], grid[j][i + 1], grid[j + 1][i + 1], grid[j + 1][i]],
        (Math.floor(i / 2) + Math.floor(j / 2)) % 2 ? 2 : 3,
        true,
      );
  // the turned-back end shows the sheet
  b.tint(1);
  addCushion(b, [-w - 0.045, y1 - 0.09, 0.5], [w + 0.045, y1 + 0.16, 0.625], 1, 0);
  return b;
}

const FRONTS = ['DRAWERS', 'DOORS', 'BOTH'] as const;

/** Slots: wood, brass. A chest of drawers, a night table, a sideboard, a wardrobe. */
export function buildCabinet(o: {
  width: number;
  depth: number;
  height: number;
  front: (typeof FRONTS)[number];
  rows: number;
  columns: number;
  legs: number;
}): Shape {
  const b = new Shape();
  const [w, d, h] = [o.width / 2, o.depth / 2, o.height];
  const z0 = o.legs;
  b.tint(0.9);
  if (z0 > 0.02)
    for (const x of [-1, 1])
      for (const y of [-1, 1]) leg(b, x * (w - 0.05), y * (d - 0.05), z0 + 0.01, 0.03, 0, z0 > 0.1);
  b.tint(0.93);
  addBox(b, [-w, -d, z0], [w, d, h - 0.03], { mat: 0 });
  b.tint(1);
  addBevelBox(b, [-w - 0.02, -d - 0.025, h - 0.032], [w + 0.02, d, h], 0.008, { mat: 0 });
  if (h > 1.5) {
    addBevelBox(b, [-w - 0.035, -d - 0.045, h], [w + 0.035, d, h + 0.05], 0.02, { mat: 0 });
    addBevelBox(b, [-w - 0.01, -d - 0.02, z0], [w + 0.01, d, z0 + 0.08], 0.01, { mat: 0 });
  }
  const knob = (x: number, z: number) => {
    const s = b.vertexCount;
    b.tint(1);
    addLathe(
      b,
      [
        [0, 0],
        [0.008, 0],
        [0.007, 0.014],
        [0.016, 0.022],
        [0.012, 0.034],
        [0, 0.036],
      ],
      8,
      { mat: 1, smooth: true },
    );
    tipX(b, s, Math.PI / 2, [x, -d - 0.016, z]);
  };
  const front = (x0: number, x1: number, a: number, c: number, door: number) => {
    b.tint(0.35);
    b.face(
      [
        b.vert([x0, -d - 0.001, a]),
        b.vert([x1, -d - 0.001, a]),
        b.vert([x1, -d - 0.001, c]),
        b.vert([x0, -d - 0.001, c]),
      ],
      0,
      false,
    );
    const g = 0.005;
    b.tint(0.98);
    addBevelBox(b, [x0 + g, -d - 0.016, a + g], [x1 - g, -d, c - g], 0.004, { mat: 0 });
    if (door) {
      // a panel set into the door
      const t = Math.min(0.07, (x1 - x0) * 0.2);
      b.tint(0.82);
      const y = -d - 0.0165;
      b.face(
        [
          b.vert([x0 + t, y, a + t]),
          b.vert([x1 - t, y, a + t]),
          b.vert([x1 - t, y, c - t]),
          b.vert([x0 + t, y, c - t]),
        ],
        0,
        false,
      );
      b.tint(1);
      addBevelBox(
        b,
        [x0 + t + 0.018, y - 0.004, a + t + 0.018],
        [x1 - t - 0.018, y + 0.006, c - t - 0.018],
        0.006,
        { mat: 0 },
      );
      knob(door > 0 ? x1 - t * 0.5 : x0 + t * 0.5, a + (c - a) * (h > 1.5 ? 0.48 : 0.66));
    } else if (x1 - x0 > 0.5) for (const k of [0.25, 0.75]) knob(x0 + (x1 - x0) * k, (a + c) / 2);
    else knob((x0 + x1) / 2, (a + c) / 2);
  };
  const a = z0 + (h > 1.5 ? 0.09 : 0.02);
  const c = h - 0.045;
  const cw = (o.width - 0.04) / o.columns;
  const split =
    o.front === 'BOTH' ? (h > 1.5 ? a + (c - a) * 0.24 : a + (c - a) * 0.7) : o.front === 'DOORS' ? a : c;
  for (let i = 0; i < o.columns; i++) {
    const x0 = -w + 0.02 + cw * i;
    const drawersLow = h > 1.5;
    const [d0, d1] =
      o.front === 'DRAWERS' ? [a, c] : o.front === 'DOORS' ? [0, 0] : drawersLow ? [a, split] : [split, c];
    const [r0, r1] =
      o.front === 'DOORS' ? [a, c] : o.front === 'DRAWERS' ? [0, 0] : drawersLow ? [split, c] : [a, split];
    const rows = o.front === 'BOTH' ? 1 : o.rows;
    if (d1 > d0)
      for (let r = 0; r < rows; r++)
        front(x0, x0 + cw, d0 + ((d1 - d0) * r) / rows, d0 + ((d1 - d0) * (r + 1)) / rows, 0);
    if (r1 > r0) front(x0, x0 + cw, r0, r1, i % 2 ? -1 : 1);
  }
  b.tint(1);
  return b;
}

/** Books in a row along X from x0 to x1 on a shelf; their backs to the front at y. `mats` are cloths. */
export function addBooks(
  b: Shape,
  x0: number,
  x1: number,
  y: number,
  depth: number,
  z: number,
  high: number,
  mats: readonly number[],
  rng: Rng,
): void {
  let x = x0;
  while (x < x1 - 0.05) {
    const run = rng.int(1, 4);
    const mat = rng.pick(mats);
    const w = rng.range(0.018, 0.05);
    const h = high * rng.range(0.66, 0.96);
    const d = depth * rng.range(0.78, 0.98);
    const shade = rng.range(0.62, 1);
    for (let k = 0; k < run && x + w < x1; k++) {
      b.tint(shade * rng.range(0.94, 1));
      addBox(b, [x + 0.001, y + 0.01 * rng.next(), z], [x + w - 0.001, y + d, z + h], { mat });
      x += w;
    }
    if (rng.chance(0.1) && x < x1 - 0.12) {
      // one leans
      const s = b.vertexCount;
      b.tint(rng.range(0.7, 1));
      addBox(b, [0, 0, 0], [0.028, depth * 0.85, high * 0.74], { mat: rng.pick(mats) });
      tipY(b, s, -0.24, [x + high * 0.18, y, z + 0.0]);
      x += high * 0.18 + 0.05;
    }
  }
}

/** Slots: wood, book, book_b, book_c, ceramic_b, paper, leaf_b, clay. */
export function buildBookshelf(o: {
  width: number;
  height: number;
  depth: number;
  shelves: number;
  fill: number;
  seed: number;
}): Shape {
  const b = new Shape();
  const rng = new Rng(o.seed, 0x6273);
  const [w, d, h] = [o.width / 2, o.depth / 2, o.height];
  const t = 0.024;
  box(b, [-w, d - 0.012, 0], [w, d, h], 0, 0.52);
  for (const x of [-1, 1]) box(b, [x > 0 ? w - t : -w, -d, 0], [x > 0 ? w : -w + t, d - 0.012, h], 0, 0.95);
  b.tint(1);
  addBevelBox(b, [-w - 0.015, -d - 0.02, h], [w + 0.015, d, h + 0.035], 0.01, { mat: 0 });
  box(b, [-w + t, -d + 0.02, 0], [w - t, d - 0.012, 0.07], 0, 0.85);
  const z0 = 0.07;
  const step = (h - z0) / o.shelves;
  for (let s = 0; s < o.shelves; s++) {
    const z = z0 + s * step;
    box(b, [-w + t, -d + 0.005, z], [w - t, d - 0.012, z + t], 0, 0.98);
    let x = -w + t + 0.012;
    const end = w - t - 0.012;
    const top = z + t;
    while (x < end - 0.08) {
      const span = Math.min(end - x, rng.range(0.2, 0.5));
      const r = rng.next();
      if (r < o.fill * 0.86)
        addBooks(b, x, x + span, -d + 0.03, o.depth - 0.08, top, step - t - 0.02, [1, 2, 3, 0], rng);
      else if (r < o.fill && span > 0.22) {
        // a small pile lying down
        let zz = top;
        for (let k = 0; k < 4; k++) {
          const q = rng.range(0.024, 0.045);
          if (zz + q > z + step - 0.05) break;
          b.tint(rng.range(0.7, 1));
          addBox(
            b,
            [x + 0.01 + 0.01 * rng.next(), -d + 0.04, zz],
            [x + 0.2 + 0.015 * rng.next(), d - 0.05, zz + q],
            { mat: rng.pick([1, 2, 3]) },
          );
          zz += q;
        }
        x += 0.24;
        continue;
      } else {
        // an ornament
        const m = x + span / 2;
        const c = b.vertexCount;
        const v = Math.min(0.2, step - 0.1);
        b.tint(1);
        if (rng.chance(0.5))
          addLathe(
            b,
            [
              [0, 0],
              [v * 0.18, 0],
              [v * 0.36, v * 0.35],
              [v * 0.14, v * 0.8],
              [v * 0.2, v],
              [v * 0.12, v],
              [0, v * 0.7],
            ],
            10,
            { mat: 4, smooth: true },
          );
        else {
          addLathe(
            b,
            [
              [0, 0],
              [v * 0.22, 0],
              [v * 0.3, v * 0.45],
              [0, v * 0.45],
            ],
            10,
            { mat: 7, smooth: true },
          );
          for (let k = 0; k < 14; k++) {
            const a = k * 2.4;
            const q = v * 0.45;
            b.tint(rng.range(0.6, 1));
            const [cx, cy] = [Math.cos(a), Math.sin(a)];
            b.face(
              [
                b.vert([0, 0, v * 0.42]),
                b.vert([cx * q * 0.6 - cy * 0.02, cy * q * 0.6 + cx * 0.02, v * (0.6 + 0.3 * rng.next())]),
                b.vert([cx * q, cy * q, v * (0.5 + 0.35 * rng.next())]),
                b.vert([cx * q * 0.6 + cy * 0.02, cy * q * 0.6 - cx * 0.02, v * 0.62]),
              ],
              6,
              false,
            );
          }
        }
        offset(b, c, [m, 0, top]);
      }
      x += span + 0.012;
    }
  }
  b.tint(1);
  return b;
}

/** Slots: white (fronts), wood (top), steel, black, ceramic. A row of kitchen cupboards along a wall. */
export function buildKitchenUnit(o: { width: number; sink: boolean; upper: boolean; seed: number }): Shape {
  const b = new Shape();
  const w = o.width / 2;
  const d = 0.3;
  const h = 0.9;
  const n = Math.max(1, Math.round(o.width / 0.6));
  box(b, [-w, -d + 0.06, 0], [w, d, 0.1], 0, 0.5);
  box(b, [-w, -d, 0.1], [w, d, h - 0.04], 0, 0.9);
  const door = (
    x0: number,
    x1: number,
    z0: number,
    z1: number,
    y: number,
    drawer: boolean,
    right: boolean,
  ) => {
    b.tint(0.4);
    b.face(
      [
        b.vert([x0, y - 0.001, z0]),
        b.vert([x1, y - 0.001, z0]),
        b.vert([x1, y - 0.001, z1]),
        b.vert([x0, y - 0.001, z1]),
      ],
      0,
      false,
    );
    b.tint(1);
    addBevelBox(b, [x0 + 0.005, y - 0.018, z0 + 0.005], [x1 - 0.005, y, z1 - 0.005], 0.004, { mat: 0 });
    if (!drawer) {
      b.tint(0.86);
      const q = y - 0.0186;
      b.face(
        [
          b.vert([x0 + 0.06, q, z0 + 0.06]),
          b.vert([x1 - 0.06, q, z0 + 0.06]),
          b.vert([x1 - 0.06, q, z1 - 0.06]),
          b.vert([x0 + 0.06, q, z1 - 0.06]),
        ],
        0,
        false,
      );
    }
    b.tint(1);
    const m = (x0 + x1) / 2;
    if (drawer)
      addTube(
        b,
        [
          [m - 0.06, y - 0.018, (z0 + z1) / 2],
          [m - 0.06, y - 0.044, (z0 + z1) / 2],
          [m + 0.06, y - 0.044, (z0 + z1) / 2],
          [m + 0.06, y - 0.018, (z0 + z1) / 2],
        ],
        0.006,
        5,
        { mat: 2, smooth: true },
      );
    else {
      const x = right ? x1 - 0.035 : x0 + 0.035;
      const z = y < -0.2 ? z1 - 0.16 : z0 + 0.14;
      addTube(
        b,
        [
          [x, y - 0.018, z - 0.05],
          [x, y - 0.044, z - 0.05],
          [x, y - 0.044, z + 0.05],
          [x, y - 0.018, z + 0.05],
        ],
        0.006,
        5,
        { mat: 2, smooth: true },
      );
    }
  };
  for (let i = 0; i < n; i++) {
    const x0 = -w + (o.width * i) / n;
    const x1 = -w + (o.width * (i + 1)) / n;
    if ((i + o.seed) % 3 === 0)
      for (let k = 0; k < 3; k++) door(x0, x1, 0.12 + k * 0.245, 0.12 + (k + 1) * 0.245, -d, true, false);
    else {
      door(x0, x1, 0.12, 0.66, -d, false, i % 2 === 0);
      door(x0, x1, 0.66, 0.855, -d, true, false);
    }
  }
  b.tint(1);
  if (o.sink) {
    // a worktop with a hole for the sink
    const x0 = -0.28;
    const x1 = 0.28;
    for (const [a, c, e, f] of [
      [-w - 0.01, x0, -d - 0.025, d],
      [x1, w + 0.01, -d - 0.025, d],
      [x0, x1, -d - 0.025, -d + 0.08],
      [x0, x1, d - 0.12, d],
    ])
      box(b, [a, e, h - 0.04], [c, f, h], 1);
    b.tint(0.95);
    const [y0, y1] = [-d + 0.08, d - 0.12];
    const zb = h - 0.2;
    const q = (v: Vec3[], t: number) => {
      b.tint(t);
      b.face(
        v.map((p) => b.vert(p)),
        4,
        false,
      );
    };
    q(
      [
        [x0, y0, zb],
        [x1, y0, zb],
        [x1, y1, zb],
        [x0, y1, zb],
      ],
      0.7,
    );
    q(
      [
        [x0, y1, zb],
        [x1, y1, zb],
        [x1, y1, h + 0.004],
        [x0, y1, h + 0.004],
      ],
      0.85,
    );
    q(
      [
        [x1, y0, zb],
        [x0, y0, zb],
        [x0, y0, h + 0.004],
        [x1, y0, h + 0.004],
      ],
      0.75,
    );
    q(
      [
        [x0, y0, zb],
        [x0, y1, zb],
        [x0, y1, h + 0.004],
        [x0, y0, h + 0.004],
      ],
      0.8,
    );
    q(
      [
        [x1, y1, zb],
        [x1, y0, zb],
        [x1, y0, h + 0.004],
        [x1, y1, h + 0.004],
      ],
      0.8,
    );
    b.tint(1);
    addTube(
      b,
      [
        [0, d - 0.06, h],
        [0, d - 0.06, h + 0.24],
        [0, d - 0.1, h + 0.3],
        [0, d - 0.18, h + 0.29],
        [0, d - 0.21, h + 0.22],
      ],
      0.012,
      8,
      { mat: 2, smooth: true },
    );
    for (const x of [-0.09, 0.09]) addDrum(b, [x, d - 0.06, h], 0.018, 0.014, 0.05, 8, { mat: 2 });
  } else addBevelBox(b, [-w - 0.01, -d - 0.025, h - 0.04], [w + 0.01, d, h], 0.006, { mat: 1 });
  if (o.upper) {
    const y1 = d;
    const y0 = d - 0.32;
    box(b, [-w, y0, 1.42], [w, y1, 2.12], 0, 0.88);
    for (let i = 0; i < n; i++)
      door(-w + (o.width * i) / n, -w + (o.width * (i + 1)) / n, 1.42, 2.12, y0, false, i % 2 === 0);
    b.tint(1);
    addBevelBox(b, [-w - 0.02, y0 - 0.03, 2.12], [w + 0.02, y1, 2.17], 0.012, { mat: 0 });
  }
  return b;
}

/** Slots: ceramic, black, steel, ember. An enamel cooker with an oven. */
export function buildStove(o: { lit: boolean }): Shape {
  const b = new Shape();
  b.tint(0.95);
  addBevelBox(b, [-0.3, -0.29, 0.09], [0.3, 0.3, 0.88], 0.015, { mat: 0 });
  for (const x of [-0.24, 0.24])
    for (const y of [-0.23, 0.24]) box(b, [x - 0.025, y - 0.025, 0], [x + 0.025, y + 0.025, 0.1], 1, 0.8);
  b.tint(1);
  addBevelBox(b, [-0.31, -0.31, 0.875], [0.31, 0.3, 0.9], 0.006, { mat: 1 });
  for (const x of [-0.15, 0.15])
    for (const y of [-0.14, 0.14]) {
      addDrum(b, [x, y, 0.9], 0.085, 0.08, 0.012, 14, { mat: 1 });
      b.tint(0.7);
      addDrum(b, [x, y, 0.905], 0.045, 0.045, 0.014, 10, { mat: 2 });
      b.tint(1);
    }
  box(b, [-0.3, 0.27, 0.9], [0.3, 0.3, 1.12], 0, 0.97);
  // oven door with its window
  addBevelBox(b, [-0.265, -0.315, 0.2], [0.265, -0.285, 0.7], 0.008, { mat: 0 });
  box(b, [-0.18, -0.32, 0.3], [0.18, -0.31, 0.56], o.lit ? 3 : 1, o.lit ? 0.6 : 0.8);
  addTube(
    b,
    [
      [-0.2, -0.31, 0.65],
      [-0.2, -0.35, 0.65],
      [0.2, -0.35, 0.65],
      [0.2, -0.31, 0.65],
    ],
    0.009,
    6,
    { mat: 2, smooth: true },
  );
  for (let i = 0; i < 5; i++) {
    const s = b.vertexCount;
    b.tint(1);
    addLathe(
      b,
      [
        [0, 0],
        [0.022, 0],
        [0.018, 0.022],
        [0, 0.024],
      ],
      10,
      { mat: i === 2 ? 2 : 1, smooth: true },
    );
    tipX(b, s, Math.PI / 2, [-0.22 + i * 0.11, -0.29, 0.79]);
  }
  return b;
}

/** Slots: paint, steel, black. A rounded refrigerator. */
export function buildFridge(o: { height: number }): Shape {
  const b = new Shape();
  const h = o.height;
  b.tint(0.9);
  addBevelBox(b, [-0.31, -0.27, 0.06], [0.31, 0.31, h], 0.05, { mat: 0 });
  box(b, [-0.28, -0.22, 0], [0.28, 0.28, 0.07], 2, 0.8);
  const s = h * 0.68;
  b.tint(1);
  addBevelBox(b, [-0.31, -0.335, 0.1], [0.31, -0.275, s - 0.006], 0.028, { mat: 0 });
  addBevelBox(b, [-0.31, -0.335, s + 0.006], [0.31, -0.275, h - 0.01], 0.028, { mat: 0 });
  for (const [z0, z1] of [
    [s - 0.34, s - 0.08],
    [s + 0.06, s + 0.22],
  ])
    addTube(
      b,
      [
        [0.24, -0.33, z0],
        [0.24, -0.375, z0 + 0.02],
        [0.24, -0.375, z1 - 0.02],
        [0.24, -0.33, z1],
      ],
      0.011,
      7,
      { mat: 1, smooth: true },
    );
  return b;
}

/** Slots: stone, wood, brick, black, ember, bark, iron. A fireplace against a wall, a fire in it if wanted. */
export function buildFireplace(o: { width: number; fire: boolean; seed: number }): Shape {
  const b = new Shape();
  const rng = new Rng(o.seed, 0x6670);
  const w = o.width / 2;
  const iw = w - 0.3;
  const ih = 0.78;
  const front = -0.24;
  const back = 0.2;
  const rows = 6;
  const H = 1.14;
  for (let r = 0; r < rows; r++) {
    const z0 = (H * r) / rows;
    const z1 = (H * (r + 1)) / rows;
    const parts: [number, number][] =
      z0 < ih - 0.05
        ? [
            [-w, -iw],
            [iw, w],
          ]
        : [[-w, w]];
    for (const [a, c] of parts) {
      const n = Math.max(1, Math.round((c - a) / 0.34));
      let x = a;
      for (let i = 0; i < n; i++) {
        const e = i === n - 1 ? c : a + ((c - a) * (i + 1)) / n + rng.spread(0.05);
        b.tint(rng.range(0.74, 1));
        addBevelBox(
          b,
          [x + 0.003, front - rng.range(0, 0.02), z0 + 0.003],
          [e - 0.003, back, z1 - 0.003],
          0.012,
          { mat: 0 },
        );
        x = e;
      }
    }
  }
  // the hearth inside: brick, darker towards its top
  const q = (v: Vec3[], t: number) => {
    b.tint(t);
    b.face(
      v.map((p) => b.vert(p)),
      2,
      false,
    );
  };
  const y0 = front + 0.05;
  // in front of the panelling of the wall
  const y1 = back - 0.07;
  const k = iw * 0.75;
  q(
    [
      [-k, y1, 0],
      [k, y1, 0],
      [k, y1, ih],
      [-k, y1, ih],
    ],
    0.2,
  );
  q(
    [
      [-iw, y0, 0],
      [-k, y1, 0],
      [-k, y1, ih],
      [-iw, y0, ih],
    ],
    0.38,
  );
  q(
    [
      [k, y1, 0],
      [iw, y0, 0],
      [iw, y0, ih],
      [k, y1, ih],
    ],
    0.38,
  );
  q(
    [
      [-iw, y0, 0.012],
      [iw, y0, 0.012],
      [k, y1, 0.012],
      [-k, y1, 0.012],
    ],
    0.35,
  );
  b.tint(0.95);
  addBevelBox(b, [-w - 0.1, front - 0.4, 0], [w + 0.1, front, 0.045], 0.012, { mat: 0 });
  b.tint(1);
  addBevelBox(b, [-w - 0.11, front - 0.12, H], [w + 0.11, back, H + 0.075], 0.015, { mat: 1 });
  // logs on a grate
  for (const x of [-0.16, 0.16])
    addTube(
      b,
      [
        [x, front + 0.02, 0.03],
        [x, front + 0.02, 0.17],
        [x, front + 0.05, 0.09],
        [x, back - 0.06, 0.09],
      ],
      0.011,
      5,
      { mat: 6 },
    );
  for (let i = 0; i < 4; i++) {
    b.tint(rng.range(0.6, 0.95));
    const y = front + 0.12 + (i % 2) * 0.12 + (i > 1 ? 0.06 : 0);
    const z = i > 1 ? 0.22 : 0.135;
    addTube(
      b,
      [
        [-0.27 + rng.spread(0.04), y, z],
        [0.27 + rng.spread(0.04), y + rng.spread(0.05), z + rng.spread(0.02)],
      ],
      0.045,
      7,
      { mat: 5, smooth: true },
    );
  }
  if (o.fire) {
    b.tint(0.8);
    for (let i = 0; i < 14; i++) {
      const s = b.vertexCount;
      const r = rng.range(0.025, 0.05);
      addLathe(
        b,
        [
          [0, 0],
          [r, r * 0.3],
          [r * 0.7, r],
          [0, r * 1.1],
        ],
        5,
        { mat: 4 },
      );
      offset(b, s, [rng.spread(0.25), front + 0.16 + rng.spread(0.09), 0.06]);
    }
    for (let i = 0; i < 9; i++) {
      // tongues of flame: light at the foot, orange at the tip
      const x = -0.22 + (0.44 * i) / 8 + rng.spread(0.02);
      const h = 0.19 + 0.24 * (1 - (x / 0.28) ** 2) * rng.range(0.7, 1.1);
      const y = front + 0.17 + rng.spread(0.06);
      const s = b.vertexCount;
      addLathe(
        b,
        [
          [0, 0],
          [0.05, 0.04],
          [0.055, h * 0.3],
          [0.028, h * 0.68],
          [0, h],
        ],
        6,
        { mat: 4, smooth: true },
      );
      b.paint(s, (p) => [1, 1 - 0.35 * (p[2] / h), 1 - 0.8 * (p[2] / h)]);
      b.move(s, [1, 0, 0, 0, 0, 0.5, 0, 0, rng.spread(0.25), 0, 1, 0, x, y, 0.13, 1]);
    }
  }
  b.tint(1);
  return b;
}

/** Slots: wood, board, wood_c, cloth_b. A blackboard on the wall or on a stand, chalk on its ledge. */
export function buildBlackboard(o: {
  width: number;
  height: number;
  stand: boolean;
  writing: boolean;
  seed: number;
}): Shape {
  const b = new Shape();
  const rng = new Rng(o.seed, 0x626f);
  const w = o.width / 2;
  const h = o.height;
  const z = o.stand ? 0.78 : 0;
  const t = 0.05;
  b.tint(0.95);
  b.face(
    [
      b.vert([-w + t, -0.02, z + t]),
      b.vert([w - t, -0.02, z + t]),
      b.vert([w - t, -0.02, z + h - t]),
      b.vert([-w + t, -0.02, z + h - t]),
    ],
    1,
    false,
  );
  for (const [a, c, e, f] of [
    [-w, w, z, z + t],
    [-w, w, z + h - t, z + h],
    [-w, -w + t, z + t, z + h - t],
    [w - t, w, z + t, z + h - t],
  ]) {
    b.tint(0.97);
    addBevelBox(b, [a, -0.04, e], [c, 0, f], 0.006, { mat: 0 });
  }
  box(b, [-w, 0, z], [w, 0.012, z + h], 0, 0.6);
  b.tint(1);
  addBevelBox(b, [-w * 0.92, -0.11, z - 0.015], [w * 0.92, -0.03, z + 0.01], 0.005, { mat: 0 });
  for (let i = 0; i < 4; i++)
    addDrum(b, [-w * 0.6 + i * 0.09, -0.08, z + 0.01], 0.007, 0.007, 0.012, 6, { mat: 3 });
  box(b, [w * 0.45, -0.1, z + 0.01], [w * 0.45 + 0.13, -0.05, z + 0.045], 2);
  if (o.writing) {
    // lines of strokes, a sum, a small drawing of a house and the sun
    const stroke = (p: Vec2[], s = 0.008) => {
      b.tint(0.9);
      for (let i = 0; i + 1 < p.length; i++) {
        const d: Vec2 = [p[i + 1][0] - p[i][0], p[i + 1][1] - p[i][1]];
        const l = Math.hypot(...d) || 1;
        const n: Vec2 = [(-d[1] / l) * s * 0.5, (d[0] / l) * s * 0.5];
        const v = [
          [p[i][0] - n[0], p[i][1] - n[1]],
          [p[i + 1][0] - n[0], p[i + 1][1] - n[1]],
          [p[i + 1][0] + n[0], p[i + 1][1] + n[1]],
          [p[i][0] + n[0], p[i][1] + n[1]],
        ].map(([x, y]) => b.vert([x, -0.0225, z + y]));
        b.face(v, 3, false);
      }
    };
    for (let r = 0; r < 4; r++) {
      let x = -w + 0.16;
      const y = h - 0.22 - r * 0.15;
      const end = -w * 0.02 - (r % 2) * 0.2;
      while (x < end) {
        const l = rng.range(0.08, 0.2);
        const p: Vec2[] = [];
        for (let k = 0; k <= 7; k++) p.push([x + (l * k) / 7, y + (k % 2 ? 0.045 : 0) * rng.range(0.5, 1)]);
        stroke(p);
        x += l + 0.05;
      }
    }
    const c: Vec2 = [w * 0.5, h * 0.36];
    stroke(
      [
        [c[0] - 0.16, c[1] - 0.12],
        [c[0] + 0.16, c[1] - 0.12],
        [c[0] + 0.16, c[1] + 0.1],
        [c[0], c[1] + 0.25],
        [c[0] - 0.16, c[1] + 0.1],
        [c[0] - 0.16, c[1] - 0.12],
      ],
      0.011,
    );
    stroke(
      [
        [c[0] - 0.04, c[1] - 0.12],
        [c[0] - 0.04, c[1] + 0.02],
        [c[0] + 0.05, c[1] + 0.02],
        [c[0] + 0.05, c[1] - 0.12],
      ],
      0.01,
    );
    stroke(arc(c[0] + 0.34, c[1] + 0.26, 0.055, 0, TAU, 12), 0.01);
    for (let i = 0; i < 8; i++) {
      const a = (TAU * i) / 8;
      stroke(
        [
          [c[0] + 0.34 + Math.cos(a) * 0.075, c[1] + 0.26 + Math.sin(a) * 0.075],
          [c[0] + 0.34 + Math.cos(a) * 0.11, c[1] + 0.26 + Math.sin(a) * 0.11],
        ],
        0.009,
      );
    }
  }
  if (o.stand) {
    b.tint(0.92);
    for (const x of [-1, 1]) {
      addBeam(b, [x * w * 0.8, -0.03, 0], [x * w * 0.62, 0.03, z + h + 0.06], 0.045, 0.03, { mat: 0 });
      addBeam(b, [x * w * 0.6, 0.45, 0], [x * w * 0.6, 0.04, z + h * 0.8], 0.04, 0.025, { mat: 0 });
    }
  }
  b.tint(1);
  return b;
}

/** Slots: wood, iron, black. A school desk with its bench, for one or two. */
export function buildSchoolDesk(o: { seats: number }): Shape {
  const b = new Shape();
  const w = o.seats === 2 ? 0.58 : 0.33;
  const s = b.vertexCount;
  b.tint(1);
  addBevelBox(b, [-w, -0.24, 0], [w, 0.22, 0.026], 0.006, { mat: 0 });
  b.tint(0.8);
  addBox(b, [-w + 0.03, -0.2, -0.12], [w - 0.03, 0.2, 0], { mat: 0 });
  tipX(b, s, -0.13, [0, 0.12, 0.72]);
  for (let i = 0; i < o.seats; i++) {
    b.tint(0.8);
    addDrum(b, [o.seats === 2 ? (i ? 0.44 : -0.14) : 0.2, 0.29, 0.77], 0.022, 0.022, 0.008, 9, { mat: 2 });
  }
  b.tint(1);
  addBevelBox(b, [-w, -0.62, 0.41], [w, -0.36, 0.435], 0.007, { mat: 0 });
  const r = b.vertexCount;
  addBevelBox(b, [-w, -0.01, -0.09], [w, 0.012, 0.09], 0.007, { mat: 0 });
  tipX(b, r, 0.14, [0, -0.66, 0.68]);
  for (const x of [-w + 0.05, w - 0.05]) {
    addTube(
      b,
      [
        [x, 0.32, 0.012],
        [x, -0.72, 0.012],
      ],
      0.013,
      6,
      { mat: 1, smooth: true },
    );
    addTube(
      b,
      [
        [x, 0.2, 0.012],
        [x, 0.13, 0.35],
        [x, 0.18, 0.62],
      ],
      0.014,
      6,
      { mat: 1, smooth: true },
    );
    addTube(
      b,
      [
        [x, -0.55, 0.012],
        [x, -0.48, 0.42],
        [x, -0.62, 0.43],
        [x, -0.67, 0.76],
      ],
      0.013,
      6,
      { mat: 1, smooth: true },
    );
  }
  return b;
}

/** Slots: wood, wood_c, brass, black, paper. A shop counter with a till. */
export function buildCounter(o: { width: number; till: boolean }): Shape {
  const b = new Shape();
  const w = o.width / 2;
  const h = 0.96;
  box(b, [-w + 0.03, -0.22, 0], [w - 0.03, 0.26, h - 0.04], 0, 0.85);
  b.tint(1);
  addBevelBox(b, [-w, -0.3, h - 0.045], [w, 0.3, h], 0.01, { mat: 1 });
  addBevelBox(b, [-w + 0.01, -0.25, 0], [w - 0.01, -0.2, 0.12], 0.008, { mat: 0 });
  const n = Math.max(2, Math.round(o.width / 0.55));
  for (let i = 0; i < n; i++) {
    const x0 = -w + 0.05 + ((o.width - 0.1) * i) / n + 0.02;
    const x1 = -w + 0.05 + ((o.width - 0.1) * (i + 1)) / n - 0.02;
    b.tint(0.98);
    addBevelBox(b, [x0, -0.245, 0.17], [x1, -0.21, h - 0.1], 0.012, { mat: 0 });
    b.tint(0.8);
    addBevelBox(b, [x0 + 0.06, -0.255, 0.23], [x1 - 0.06, -0.24, h - 0.16], 0.008, { mat: 0 });
  }
  if (o.till) {
    const x = w - 0.42;
    b.tint(0.95);
    addBevelBox(b, [x - 0.19, -0.13, h], [x + 0.19, 0.22, h + 0.12], 0.012, { mat: 0 });
    b.tint(1);
    addPanel(
      b,
      [
        [-0.15, 0],
        [0.15, 0],
        [0.15, 0.2],
        [0.1, 0.27],
        [-0.1, 0.27],
        [-0.15, 0.2],
      ].map(([u, v]): Vec2 => [x + u, h + 0.12 + v]),
      0.04,
      0.2,
      { mat: 2 },
    );
    box(b, [x - 0.1, 0.03, h + 0.27], [x + 0.1, 0.05, h + 0.35], 4);
    for (let r = 0; r < 3; r++)
      for (let c = 0; c < 6; c++) {
        const s = b.vertexCount;
        addDrum(b, [0, 0, 0], 0.013, 0.011, 0.014, 7, { mat: (r + c) % 4 ? 4 : 3 });
        tipX(b, s, 0.75, [x - 0.11 + c * 0.044, -0.05 + r * 0.035, h + 0.13 + r * 0.035]);
      }
    b.tint(0.9);
    const s = b.vertexCount;
    addBox(b, [-0.14, -0.055, -0.01], [0.14, 0.07, 0.0], { mat: 2 });
    tipX(b, s, 0.75, [x, -0.02, h + 0.17]);
    addTube(
      b,
      [
        [x + 0.15, 0.1, h + 0.22],
        [x + 0.21, 0.1, h + 0.22],
        [x + 0.21, 0.04, h + 0.34],
      ],
      0.007,
      5,
      { mat: 3, smooth: true },
    );
  }
  return b;
}

const STOCK = ['JARS', 'BREAD', 'TINS', 'MIXED'] as const;

/** Slots: wood, glass_jar…: wood, food, food_b, food_c, bread, plastic, book_b, ceramic, cork. Wall shelves full of goods. */
export function buildShopShelf(o: {
  width: number;
  height: number;
  stock: (typeof STOCK)[number];
  seed: number;
}): Shape {
  const b = new Shape();
  const rng = new Rng(o.seed, 0x7373);
  const [w, d, h] = [o.width / 2, 0.17, o.height];
  box(b, [-w, d - 0.015, 0], [w, d, h], 0, 0.6);
  for (const x of [-1, 1])
    box(b, [x > 0 ? w - 0.03 : -w, -d, 0], [x > 0 ? w : -w + 0.03, d - 0.015, h], 0, 0.94);
  b.tint(1);
  addBevelBox(b, [-w - 0.03, -d - 0.04, h], [w + 0.03, d, h + 0.07], 0.02, { mat: 0 });
  // drawers below, shelves above
  const low = 0.78;
  box(b, [-w, -d - 0.1, 0], [w, d, low], 0, 0.86);
  addBevelBox(b, [-w - 0.02, -d - 0.13, low], [w + 0.02, d, low + 0.035], 0.008, { mat: 0 });
  const cols = Math.max(2, Math.round(o.width / 0.32));
  for (let r = 0; r < 3; r++)
    for (let c = 0; c < cols; c++) {
      const x0 = -w + 0.02 + ((o.width - 0.04) * c) / cols;
      const x1 = -w + 0.02 + ((o.width - 0.04) * (c + 1)) / cols;
      const z0 = 0.09 + r * 0.225;
      b.tint(rng.range(0.9, 1));
      addBevelBox(b, [x0 + 0.006, -d - 0.115, z0 + 0.005], [x1 - 0.006, -d - 0.098, z0 + 0.215], 0.004, {
        mat: 0,
      });
      box(
        b,
        [(x0 + x1) / 2 - 0.035, -d - 0.12, z0 + 0.12],
        [(x0 + x1) / 2 + 0.035, -d - 0.114, z0 + 0.165],
        7,
        0.95,
      );
      const s = b.vertexCount;
      addDrum(b, [0, 0, 0], 0.01, 0.014, 0.02, 7, { mat: 8 });
      tipX(b, s, Math.PI / 2, [(x0 + x1) / 2, -d - 0.115, z0 + 0.075]);
    }
  const rows = Math.max(2, Math.round((h - low - 0.05) / 0.34));
  const step = (h - low - 0.035) / rows;
  for (let r = 0; r < rows; r++) {
    const z = low + 0.035 + r * step;
    if (r) box(b, [-w + 0.03, -d, z - 0.022], [w - 0.03, d - 0.015, z], 0, 0.98);
    let x = -w + 0.05;
    while (x < w - 0.12) {
      const kind = o.stock === 'MIXED' ? rng.pick(['JARS', 'TINS', 'BREAD', 'BOX'] as const) : o.stock;
      const group = rng.int(2, 5);
      const mat = rng.pick([1, 2, 3, 5, 6]);
      const size = rng.range(0.8, 1.15);
      for (let g = 0; g < group && x < w - 0.12; g++) {
        const s = b.vertexCount;
        const top = step - 0.05;
        const k = rng.range(0.8, 1);
        b.tint(k);
        let step_: number;
        if (kind === 'JARS') {
          const jh = Math.min(top, 0.2 * size);
          addLathe(
            b,
            [
              [0, 0],
              [0.05, 0],
              [0.056, 0.01],
              [0.056, jh * 0.76],
              [0.042, jh * 0.86],
              [0, jh * 0.86],
            ],
            10,
            { mat, smooth: true },
          );
          b.tint(1);
          addDrum(b, [0, 0, jh * 0.85], 0.046, 0.046, jh * 0.15, 10, { mat: 8 });
          box(b, [-0.03, -0.0595, jh * 0.25], [0.03, -0.05, jh * 0.55], 7);
          step_ = 0.128;
        } else if (kind === 'TINS') {
          const th = Math.min(top, 0.13 * size);
          for (let q = 0; q < (top > th * 2 + 0.02 && rng.chance(0.6) ? 2 : 1); q++) {
            b.tint(k);
            addDrum(b, [0, 0, q * (th + 0.001)], 0.043, 0.043, th, 11, { mat });
            b.tint(1);
            addLathe(
              b,
              [
                [0.0435, q * th + th * 0.3],
                [0.0445, q * th + th * 0.32],
                [0.0445, q * th + th * 0.72],
                [0.0435, q * th + th * 0.74],
              ],
              11,
              { mat: 7 },
            );
          }
          step_ = 0.095;
        } else if (kind === 'BREAD') {
          b.tint(k, k * 0.95, k * 0.9);
          addLathe(
            b,
            [
              [0, -0.12],
              [0.045, -0.09],
              [0.066, 0],
              [0.045, 0.09],
              [0, 0.12],
            ],
            8,
            { mat: 4, smooth: true },
          );
          tipX(b, s, Math.PI / 2, [0, 0, 0.056]);
          step_ = 0.145;
        } else {
          addBevelBox(b, [-0.05, -0.09, 0], [0.05, 0.09, Math.min(top, 0.19 * size)], 0.004, { mat });
          box(b, [-0.032, -0.0915, 0.05], [0.032, -0.09, 0.11], 7);
          step_ = 0.108;
        }
        offset(b, s, [x + step_ / 2, rng.spread(0.015), z]);
        x += step_;
      }
      x += rng.range(0.02, 0.09);
    }
  }
  b.tint(1);
  return b;
}

/** Slots: wood, wood_b, iron, steel, cut. A workbench with a vice and a shelf below. */
export function buildWorkbench(o: { width: number; seed: number }): Shape {
  const b = new Shape();
  const rng = new Rng(o.seed, 0x7762);
  const w = o.width / 2;
  const h = 0.88;
  for (let i = 0; i < 4; i++) {
    b.tint(rng.range(0.78, 1));
    addBevelBox(
      b,
      [-w, -0.33 + i * 0.165 + 0.002, h - 0.075],
      [w, -0.33 + (i + 1) * 0.165 - 0.002, h],
      0.008,
      { mat: 0 },
    );
  }
  b.tint(0.9);
  for (const x of [-1, 1])
    for (const y of [-1, 1])
      addBevelBox(
        b,
        [x * (w - 0.14) - 0.05, y * 0.24 - 0.05, 0],
        [x * (w - 0.14) + 0.05, y * 0.24 + 0.05, h - 0.075],
        0.008,
        { mat: 1 },
      );
  for (const y of [-0.24, 0.24])
    addBevelBox(b, [-w + 0.1, y - 0.03, h - 0.2], [w - 0.1, y + 0.03, h - 0.076], 0.006, { mat: 1 });
  for (let i = 0; i < 3; i++)
    box(
      b,
      [-w + 0.12, -0.26 + i * 0.175, 0.2],
      [w - 0.12, -0.26 + i * 0.175 + 0.165, 0.225],
      0,
      rng.range(0.7, 0.9),
    );
  // the vice
  const x = -w + 0.3;
  b.tint(1);
  addBevelBox(b, [x - 0.1, -0.4, h - 0.15], [x + 0.1, -0.35, h + 0.005], 0.008, { mat: 2 });
  addBevelBox(b, [x - 0.1, -0.348, h - 0.15], [x + 0.1, -0.33, h + 0.005], 0.005, { mat: 2 });
  addTube(
    b,
    [
      [x, -0.33, h - 0.1],
      [x, -0.5, h - 0.1],
    ],
    0.014,
    7,
    { mat: 3, smooth: true },
  );
  addTube(
    b,
    [
      [x - 0.1, -0.485, h - 0.1],
      [x + 0.1, -0.485, h - 0.1],
    ],
    0.007,
    6,
    { mat: 3, smooth: true },
  );
  // shavings
  for (let i = 0; i < 16; i++) {
    const s = b.vertexCount;
    const r = rng.range(0.012, 0.024);
    b.tint(rng.range(0.8, 1));
    const p = arc(0, r, r, -1.2, 3.6, 6);
    for (let k = 0; k + 1 < p.length; k++)
      b.face(
        [
          b.vert([p[k][0], -0.012, p[k][1]]),
          b.vert([p[k + 1][0], -0.012, p[k + 1][1]]),
          b.vert([p[k + 1][0], 0.012, p[k + 1][1]]),
          b.vert([p[k][0], 0.012, p[k][1]]),
        ],
        4,
        false,
      );
    b.place(s, [rng.range(-0.2, w - 0.2), rng.spread(0.26), h + 0.001], rng.range(0, TAU));
  }
  b.tint(1);
  return b;
}

/** Slots: wood_c, wood, steel, iron, paint. A board on the wall with tools hung in rows. */
export function buildToolBoard(o: { width: number; height: number; seed: number }): Shape {
  const b = new Shape();
  const rng = new Rng(o.seed, 0x7462);
  const w = o.width / 2;
  const h = o.height;
  box(b, [-w, -0.02, 0], [w, 0, h], 0, 0.88);
  for (const [a, c, e, f] of [
    [-w - 0.02, w + 0.02, -0.03, 0],
    [-w - 0.02, w + 0.02, h, h + 0.03],
    [-w - 0.02, -w, 0, h],
    [w, w + 0.02, 0, h],
  ])
    box(b, [a, -0.035, e], [c, 0, f], 1, 0.9);
  const tool = (kind: number, x: number, z: number) => {
    const s = b.vertexCount;
    b.tint(1);
    const y = -0.045;
    if (kind === 0) {
      // hammer
      addTube(
        b,
        [
          [0, y, -0.3],
          [0, y, 0],
        ],
        0.012,
        6,
        { mat: 1, smooth: true },
      );
      addBevelBox(b, [-0.07, y - 0.017, -0.012], [0.055, y + 0.017, 0.03], 0.006, { mat: 3 });
    } else if (kind === 1) {
      // saw
      addPanel(
        b,
        [
          [-0.03, -0.42],
          [0.03, -0.42],
          [0.075, -0.06],
          [-0.05, -0.06],
        ],
        y - 0.002,
        y + 0.002,
        { mat: 2 },
      );
      addPanel(
        b,
        [
          [-0.06, -0.07],
          [0.08, -0.07],
          [0.07, 0.04],
          [0.02, 0.05],
          [-0.05, 0.03],
        ],
        y - 0.012,
        y + 0.012,
        { mat: 4 },
      );
    } else if (kind === 2) {
      // spanner
      addPanel(
        b,
        [
          [-0.012, -0.22],
          [0.012, -0.22],
          [0.014, -0.05],
          [0.034, -0.02],
          [0.034, 0.02],
          [0.012, 0.03],
          [0.01, 0],
          [-0.01, 0],
          [-0.012, 0.03],
          [-0.034, 0.02],
          [-0.034, -0.02],
          [-0.014, -0.05],
        ],
        y - 0.005,
        y + 0.005,
        { mat: 2 },
      );
    } else if (kind === 3) {
      // screwdriver
      addTube(
        b,
        [
          [0, y, -0.2],
          [0, y, -0.08],
        ],
        0.005,
        5,
        { mat: 2 },
      );
      addTube(
        b,
        [
          [0, y, -0.09],
          [0, y, 0.01],
        ],
        0.014,
        7,
        { mat: 4, smooth: true },
      );
    } else if (kind === 4) {
      // pliers
      for (const q of [-1, 1]) {
        addTube(
          b,
          [
            [q * 0.045, y, -0.19],
            [q * 0.035, y, -0.1],
            [0, y, -0.03],
          ],
          0.008,
          6,
          { mat: 4, smooth: true },
        );
        addTube(
          b,
          [
            [0, y, -0.035],
            [q * 0.016, y, 0.02],
            [q * 0.004, y, 0.06],
          ],
          0.009,
          5,
          { mat: 3, smooth: true },
        );
      }
    } else {
      // square
      addPanel(
        b,
        [
          [-0.02, -0.28],
          [0.01, -0.28],
          [0.01, -0.03],
          [0.15, -0.03],
          [0.15, 0],
          [-0.02, 0],
        ],
        y - 0.003,
        y + 0.003,
        { mat: 2 },
      );
      addPanel(
        b,
        [
          [-0.02, -0.03],
          [0.15, -0.03],
          [0.15, 0.01],
          [-0.02, 0.01],
        ],
        y - 0.01,
        y + 0.01,
        { mat: 1 },
      );
    }
    addDrum(b, [0, -0.02, 0.01], 0.004, 0.004, 0.02, 5, { mat: 3 });
    offset(b, s, [x, 0, z]);
  };
  const rows = Math.max(1, Math.round(h / 0.46));
  for (let r = 0; r < rows; r++) {
    let x = -w + 0.12;
    let kind = rng.int(0, 5);
    while (x < w - 0.1) {
      tool(kind, x, h - 0.1 - r * 0.46);
      kind = (kind + rng.int(1, 3)) % 6;
      x += rng.range(0.15, 0.21);
    }
  }
  b.tint(1);
  return b;
}

/** Slots: wood, iron, leather. A travelling trunk with bands. */
export function buildTrunk(o: { width: number; open: boolean }): Shape {
  const b = new Shape();
  const w = o.width / 2;
  const d = 0.24;
  const h = 0.32;
  b.tint(0.92);
  addBevelBox(b, [-w, -d, 0.02], [w, d, h], 0.01, { mat: 0 });
  const lid = b.vertexCount;
  const line: Vec2[] = [[-d, 0], [d, 0], ...arc(0, 0.02, d, 0.05, Math.PI - 0.05, 8, 0.16)];
  const sec = (x: number): Vec3[] => line.map(([y, z]) => [x, y, z]);
  b.tint(1);
  addRingSurface(b, [sec(-w), sec(w)], { mat: 0, smooth: false, capStart: true, capEnd: true });
  const band = (x: number, t: number, m: number, g: number) =>
    addRingSurface(
      b,
      [x - t, x + t].map((q) => line.map(([y, z]): Vec3 => [q, y * (1 + g), z * (1 + g) - 0.002])),
      { mat: m, smooth: false, capStart: true, capEnd: true },
    );
  for (const x of [-w * 0.55, w * 0.55]) band(x, 0.025, 2, 0.03);
  for (const x of [-w + 0.015, w - 0.015]) band(x, 0.016, 1, 0.03);
  if (o.open) {
    offset(b, lid, [0, -d, 0]);
    tipX(b, lid, -1.75, [0, d, h]);
    box(b, [-w + 0.02, -d + 0.02, h - 0.03], [w - 0.02, d - 0.02, h + 0.001], 0, 0.25);
  } else offset(b, lid, [0, 0, h]);
  for (const x of [-w * 0.55, w * 0.55]) box(b, [x - 0.025, -d - 0.007, 0.02], [x + 0.025, -d, h], 2);
  for (const x of [-w - 0.006, w - 0.024]) box(b, [x, -d - 0.006, 0.0], [x + 0.03, d, 0.07], 1);
  if (!o.open) {
    b.tint(1);
    addBevelBox(b, [-0.035, -d - 0.018, h - 0.07], [0.035, -d, h + 0.05], 0.005, { mat: 1 });
  }
  return b;
}

/** Slots: fabric_c, fabric_b, linen. A rug with a border and a woven pattern. */
export function buildRug(o: { width: number; depth: number; round: boolean; seed: number }): Shape {
  const b = new Shape();
  const rng = new Rng(o.seed, 0x7267);
  const [w, d] = [o.width / 2, o.depth / 2];
  const t = 0.012;
  if (o.round) {
    const rings: [number, number][] = [
      [1, 0],
      [0.9, 2],
      [0.85, 1],
      [0.6, 2],
      [0.55, 0],
      [0.3, 1],
    ];
    rings.forEach(([k, m], i) => {
      b.tint(rng.range(0.9, 1));
      addDrum(b, [0, 0, 0], w * k, w * k * 0.995, t + i * 0.0015, 36, { mat: m });
    });
    return b;
  }
  b.tint(0.85);
  addBox(b, [-w, -d, 0], [w, d, t], { mat: 0 });
  const plane = (x0: number, x1: number, y0: number, y1: number, z: number, mat: number, s = 1) => {
    b.tint(s);
    b.face([b.vert([x0, y0, z]), b.vert([x1, y0, z]), b.vert([x1, y1, z]), b.vert([x0, y1, z])], mat, false);
  };
  plane(-w + 0.07, w - 0.07, -d + 0.07, d - 0.07, t + 0.0015, 2, 0.95);
  plane(-w + 0.1, w - 0.1, -d + 0.1, d - 0.1, t + 0.003, 1);
  plane(-w + 0.2, w - 0.2, -d + 0.2, d - 0.2, t + 0.0045, 0, 0.95);
  const nx = Math.max(2, Math.round((o.width - 0.4) / 0.36));
  const ny = Math.max(1, Math.round((o.depth - 0.4) / 0.36));
  for (let j = 0; j < ny; j++)
    for (let i = 0; i < nx; i++) {
      const x = -w + 0.2 + ((o.width - 0.4) * (i + 0.5)) / nx;
      const y = -d + 0.2 + ((o.depth - 0.4) * (j + 0.5)) / ny;
      for (const [r, m, z] of [
        [0.15, 2, 0.006],
        [0.105, 1, 0.0075],
        [0.05, 0, 0.009],
      ] as const) {
        b.tint(1);
        b.face(
          [
            b.vert([x, y - r, t + z]),
            b.vert([x + r, y, t + z]),
            b.vert([x, y + r, t + z]),
            b.vert([x - r, y, t + z]),
          ],
          m,
          false,
        );
      }
    }
  // fringes
  for (const s of [-1, 1])
    for (let i = 0; i < Math.round(o.depth / 0.05); i++) {
      const y = -d + 0.025 + i * 0.05;
      if (y > d) break;
      b.tint(rng.range(0.8, 1));
      const x = s * w;
      const v = [
        [x, y - 0.012, 0.006],
        [x + s * rng.range(0.05, 0.07), y - 0.008 + rng.spread(0.01), 0.004],
        [x + s * 0.06, y + 0.01, 0.004],
        [x, y + 0.012, 0.006],
      ].map((p) => b.vert(p as Vec3));
      b.face(s > 0 ? v : v.reverse(), 2, false);
    }
  b.tint(1);
  return b;
}

/** Slots: wood, timber. A ladder that leans at a wall (+Y) or lies ready. */
export function buildLadder(o: { height: number; lean: number }): Shape {
  const b = new Shape();
  const n = Math.max(3, Math.round(o.height / 0.3));
  const y = (z: number) => z * o.lean;
  b.tint(0.95);
  for (const x of [-0.2, 0.2])
    addBeam(b, [x, 0, 0], [x * 0.85, y(o.height), o.height], 0.032, 0.06, { mat: 0 });
  for (let i = 0; i < n; i++) {
    const z = (o.height * (i + 0.6)) / n;
    addTube(
      b,
      [
        [-0.2, y(z), z],
        [0.2, y(z), z],
      ],
      0.016,
      6,
      { mat: 1, smooth: true },
    );
  }
  return b;
}

/** Slots: cork (cardboard), linen (tape), black. Boxes that stand on each other. */
export function buildBoxes(o: { count: number; seed: number }): Shape {
  const b = new Shape();
  const rng = new Rng(o.seed, 0x6278);
  let at: Vec3 = [0, 0, 0];
  let last = 0.62;
  for (let i = 0; i < o.count; i++) {
    const side = i > 0 && at[2] + 0.1 > 0.95;
    if (side) at = [0.62, 0.02, 0];
    const w = side ? 0.5 : last * rng.range(0.8, 1);
    last = w;
    const d = w * rng.range(0.7, 0.85);
    const h = rng.range(0.24, 0.4);
    const s = b.vertexCount;
    b.tint(rng.range(0.82, 1));
    addBevelBox(b, [-w / 2, -d / 2, 0], [w / 2, d / 2, h], 0.004, { mat: 0 });
    b.tint(1);
    addBox(b, [-w / 2 - 0.0015, -0.028, h - 0.09], [w / 2 + 0.0015, 0.028, h + 0.0015], { mat: 1 });
    box(b, [-w * 0.28, -d / 2 - 0.0015, h * 0.35], [-w * 0.02, -d / 2, h * 0.6], 1, 0.95);
    for (let k = 0; k < 2; k++)
      box(
        b,
        [-w * 0.25, -d / 2 - 0.0025, h * (0.42 + k * 0.08)],
        [-w * 0.06, -d / 2 - 0.0015, h * (0.44 + k * 0.08)],
        2,
        0.9,
      );
    b.place(s, at, rng.spread(0.18));
    at = [at[0] + rng.spread(0.03), at[1] + rng.spread(0.02), at[2] + h];
  }
  b.tint(1);
  return b;
}

/** Slots: wood, linen, black, paint. A rocking horse: a toy for an attic. */
export function buildRockingHorse(): Shape {
  const b = new Shape();
  b.tint(1);
  for (const x of [-0.12, 0.12])
    addTube(
      b,
      arc(0, 0.86, 0.85, -Math.PI / 2 - 0.62, -Math.PI / 2 + 0.62, 10).map(([u, v]): Vec3 => [x, u, v]),
      0.017,
      6,
      { mat: 3, smooth: true },
    );
  for (const y of [-0.22, 0.22])
    addTube(
      b,
      [
        [-0.13, y, 0.05],
        [0.13, y, 0.05],
      ],
      0.015,
      5,
      { mat: 3 },
    );
  for (const x of [-1, 1])
    for (const [y, f] of [
      [-0.24, -0.34],
      [0.22, 0.34],
    ])
      addTube(
        b,
        [
          [x * 0.12, f, 0.09],
          [x * 0.09, y, 0.5],
        ],
        (i) => 0.022 + 0.014 * i,
        7,
        { mat: 0, smooth: true },
      );
  const s = b.vertexCount;
  addLathe(
    b,
    [
      [0, -0.34],
      [0.08, -0.32],
      [0.125, -0.2],
      [0.115, 0],
      [0.13, 0.2],
      [0.08, 0.32],
      [0, 0.34],
    ],
    12,
    { mat: 0, smooth: true },
  );
  tipX(b, s, -Math.PI / 2, [0, 0, 0.55]);
  addTube(
    b,
    [
      [0, -0.22, 0.6],
      [0, -0.34, 0.78],
      [0, -0.38, 0.92],
    ],
    (i) => 0.095 - 0.016 * i,
    9,
    { mat: 0, smooth: true },
  );
  addTube(
    b,
    [
      [0, -0.32, 0.93],
      [0, -0.48, 0.86],
      [0, -0.58, 0.79],
    ],
    (i) => 0.078 - 0.014 * i,
    9,
    { mat: 0, smooth: true },
  );
  for (const x of [-1, 1]) {
    addTube(
      b,
      [
        [x * 0.045, -0.33, 0.99],
        [x * 0.05, -0.33, 1.06],
      ],
      (i) => 0.02 - 0.014 * i,
      5,
      { mat: 0 },
    );
    addDrum(b, [x * 0.062, -0.42, 0.91], 0.011, 0.011, 0.012, 7, { mat: 2 });
  }
  for (let i = 0; i < 9; i++) {
    const t = i / 8;
    addTube(
      b,
      [
        [0, -0.31 + 0.1 * t, 1.02 - 0.32 * t],
        [0.02 * (i % 2 ? 1 : -1), -0.23 + 0.1 * t, 0.97 - 0.32 * t],
      ],
      0.022,
      5,
      { mat: 1, smooth: true },
    );
  }
  addTube(
    b,
    [
      [0, 0.32, 0.6],
      [0, 0.44, 0.58],
      [0, 0.5, 0.36],
    ],
    (i) => [0.02, 0.04, 0.01][i],
    7,
    { mat: 1, smooth: true },
  );
  addBevelBox(b, [-0.09, -0.1, 0.655], [0.09, 0.14, 0.695], 0.015, { mat: 3 });
  addTube(
    b,
    [
      [-0.15, -0.35, 0.83],
      [0.15, -0.35, 0.83],
    ],
    0.012,
    6,
    { mat: 3 },
  );
  return b;
}

export const FURNITURE_PROPS: readonly SetPropDef[] = [
  prop({
    id: 'table',
    name: 'Table',
    category: 'FURNITURE',
    description: 'Table with turned legs, or round on one foot; with a cloth if wanted',
    params: {
      width: metres(0.4, 4, 1.5, 'Width (diameter when round)'),
      depth: metres(0.4, 2, 0.85, 'Depth'),
      height: metres(0.3, 1.2, 0.75, 'Height'),
      round: flag(false, 'Round'),
      cloth: flag(false, 'A table cloth'),
      seed: seed(),
    },
    slots: ['wood', 'cloth_b', 'cloth'],
    build: buildTable,
  }),
  prop({
    id: 'chair',
    name: 'Chair',
    category: 'FURNITURE',
    description: 'Wooden chair, padded chair or stool; its back at +Y',
    params: {
      style: choice(['WOOD', 'PADDED', 'STOOL'] as const, 'WOOD', 'Which'),
      seat: metres(0.25, 0.8, 0.46, 'Height of the seat'),
    },
    slots: ['wood', 'fabric'],
    build: buildChair,
  }),
  prop({
    id: 'sofa',
    name: 'Sofa or Armchair',
    category: 'FURNITURE',
    description: 'Padded seat with rolled arms for one to four people; the seat is 0.5 m high',
    params: {
      seats: count(1, 4, 3, 'Seats; 1 is an armchair'),
      pillows: flag(true, 'With pillows'),
      seed: seed(),
    },
    slots: ['fabric', 'wood_b', 'fabric_b'],
    crease: 1,
    build: buildSofa,
  }),
  prop({
    id: 'bed',
    name: 'Bed',
    category: 'FURNITURE',
    description: 'Wooden bed 2 m long with pillow and quilt, its head at +Y',
    params: {
      width: metres(0.7, 2.2, 1.4, 'Width'),
      made: flag(true, 'Tidy'),
      canopy: flag(false, 'Four posts and a frame above'),
      seed: seed(),
    },
    slots: ['wood', 'linen', 'fabric', 'fabric_b'],
    crease: 1,
    build: buildBed,
  }),
  prop({
    id: 'cabinet',
    name: 'Cabinet',
    category: 'FURNITURE',
    description: 'Chest of drawers, night table, sideboard or wardrobe, by its size and front',
    params: {
      width: metres(0.3, 3, 1, 'Width'),
      depth: metres(0.2, 1, 0.45, 'Depth'),
      height: metres(0.3, 2.6, 0.85, 'Height; over 1.5 m it is a wardrobe'),
      front: choice(FRONTS, 'DRAWERS', 'Drawers, doors or both'),
      rows: count(1, 6, 3, 'Drawers above each other'),
      columns: count(1, 4, 1, 'Side by side'),
      legs: metres(0, 0.4, 0.12, 'Height of its legs'),
    },
    slots: ['wood', 'brass'],
    build: buildCabinet,
  }),
  prop({
    id: 'bookshelf',
    name: 'Bookshelf',
    category: 'FURNITURE',
    description: 'Shelves with books, piles and ornaments',
    params: {
      width: metres(0.4, 3, 1, 'Width'),
      height: metres(0.4, 3, 2, 'Height'),
      depth: metres(0.18, 0.5, 0.28, 'Depth'),
      shelves: count(1, 8, 5, 'Shelves'),
      fill: share(0.85, 'How full of books'),
      seed: seed(),
    },
    slots: ['wood', 'book', 'book_b', 'book_c', 'ceramic_b', 'paper', 'leaf_b', 'clay'],
    build: buildBookshelf,
  }),
  prop({
    id: 'kitchen_unit',
    name: 'Kitchen Unit',
    category: 'KITCHEN',
    description: 'Cupboards with a worktop 0.9 m high, with sink and tap, wall cupboards above',
    params: {
      width: metres(0.4, 4, 1.8, 'Width'),
      sink: flag(false, 'A sink with a tap (at least 0.8 m wide)'),
      upper: flag(false, 'Wall cupboards above'),
      seed: seed(),
    },
    slots: ['white', 'wood', 'steel', 'black', 'ceramic'],
    build: buildKitchenUnit,
  }),
  prop({
    id: 'stove',
    name: 'Cooker',
    category: 'KITCHEN',
    description: 'Enamel cooker with four rings and an oven',
    params: { lit: flag(false, 'The oven glows') },
    slots: ['ceramic', 'black', 'steel', 'ember'],
    build: buildStove,
  }),
  prop({
    id: 'fridge',
    name: 'Refrigerator',
    category: 'KITCHEN',
    description: 'Rounded refrigerator',
    params: { height: metres(1, 2.1, 1.65, 'Height') },
    slots: ['paint', 'steel', 'black'],
    build: buildFridge,
  }),
  prop({
    id: 'fireplace',
    name: 'Fireplace',
    category: 'FURNITURE',
    description: 'Stone fireplace with a mantel shelf 1.2 m high, logs and a fire',
    params: { width: metres(1, 2.6, 1.5, 'Width'), fire: flag(true, 'It burns'), seed: seed() },
    slots: ['stone', 'wood', 'brick', 'black', 'ember', 'bark', 'iron'],
    build: buildFireplace,
  }),
  prop({
    id: 'blackboard',
    name: 'Blackboard',
    category: 'FURNITURE',
    description: 'Blackboard for a wall (foot at z = 0) or on a stand, with writing and a drawing',
    params: {
      width: metres(0.6, 5, 2.4, 'Width'),
      height: metres(0.4, 1.8, 1.15, 'Height'),
      stand: flag(false, 'On its own stand'),
      writing: flag(true, 'With writing'),
      seed: seed(),
    },
    slots: ['wood', 'board', 'wood_c', 'cloth_b'],
    build: buildBlackboard,
  }),
  prop({
    id: 'school_desk',
    name: 'School Desk',
    category: 'FURNITURE',
    description: 'Desk and bench in one on iron runners; pupils sit at −Y and look to +Y',
    params: { seats: count(1, 2, 2, 'Seats') },
    slots: ['wood', 'iron', 'black'],
    build: buildSchoolDesk,
  }),
  prop({
    id: 'counter',
    name: 'Shop Counter',
    category: 'FURNITURE',
    description: 'Panelled counter, customers stand at −Y; with a till',
    params: { width: metres(0.8, 5, 2.2, 'Width'), till: flag(true, 'With a till') },
    slots: ['wood', 'wood_c', 'brass', 'black', 'paper'],
    build: buildCounter,
  }),
  prop({
    id: 'shop_shelf',
    name: 'Shop Shelf',
    category: 'FURNITURE',
    description: 'Tall shelf with drawers below and goods above',
    params: {
      width: metres(0.6, 4, 1.8, 'Width'),
      height: metres(1.3, 3, 2.3, 'Height'),
      stock: choice(STOCK, 'MIXED', 'What stands on it'),
      seed: seed(),
    },
    slots: ['wood', 'food', 'food_b', 'food_c', 'bread', 'plastic', 'book_b', 'paper', 'cork'],
    build: buildShopShelf,
  }),
  prop({
    id: 'workbench',
    name: 'Workbench',
    category: 'FURNITURE',
    description: 'Heavy bench with a vice and shavings, 0.88 m high',
    params: { width: metres(1, 3.5, 1.9, 'Width'), seed: seed() },
    slots: ['wood', 'wood_b', 'iron', 'steel', 'cut'],
    build: buildWorkbench,
  }),
  prop({
    id: 'tool_board',
    name: 'Tool Board',
    category: 'THINGS',
    description: 'Board on the wall with hammers, saws, spanners',
    params: { width: metres(0.4, 3, 1.5, 'Width'), height: metres(0.4, 1.6, 0.95, 'Height'), seed: seed() },
    slots: ['wood_c', 'wood', 'steel', 'iron', 'paint'],
    build: buildToolBoard,
  }),
  prop({
    id: 'trunk',
    name: 'Trunk',
    category: 'FURNITURE',
    description: 'Travelling trunk with a domed lid',
    params: { width: metres(0.4, 1.4, 0.85, 'Width'), open: flag(false, 'Open') },
    slots: ['wood_b', 'iron', 'leather'],
    build: buildTrunk,
  }),
  prop({
    id: 'rug',
    name: 'Rug',
    category: 'FURNITURE',
    description: 'Woven rug with a border, rectangular or round',
    params: {
      width: metres(0.5, 6, 2.2, 'Width (diameter when round)'),
      depth: metres(0.4, 5, 1.5, 'Depth'),
      round: flag(false, 'Round'),
      seed: seed(),
    },
    slots: ['fabric_c', 'fabric_b', 'linen'],
    build: buildRug,
  }),
  prop({
    id: 'ladder',
    name: 'Ladder',
    category: 'THINGS',
    description: 'Wooden ladder leaning towards +Y',
    params: { height: metres(1, 5, 2.2, 'Height'), lean: metres(0, 0.8, 0.28, 'Lean per metre of height') },
    slots: ['wood', 'timber'],
    build: buildLadder,
  }),
  prop({
    id: 'boxes',
    name: 'Cardboard Boxes',
    category: 'THINGS',
    description: 'Closed boxes on top of each other',
    params: { count: count(1, 5, 3, 'How many'), seed: seed() },
    slots: ['cork', 'linen', 'black'],
    build: buildBoxes,
  }),
  prop({
    id: 'rocking_horse',
    name: 'Rocking Horse',
    category: 'THINGS',
    description: 'Wooden toy horse on runners, its head to −Y',
    params: {},
    slots: ['wood_c', 'linen', 'black', 'paint'],
    crease: 1,
    build: buildRockingHorse,
  }),
];
