import { z } from 'zod';
import type { Vec2, Vec3 } from '../../math/types';
import { compose4 } from '../../math/mat4';
import { addBox, addIcoSphere, addRingSurface, addTube, smoothstep } from '../../generate/builder';
import { GradientNoise } from '../../generate/noise';
import { Rng } from '../../generate/random';
import { Shape, addBevelBox, addDrum, addPanel, addTurned, arc } from '../shape';
import { choice, metres, prop, seed, share, type SetPropDef } from './define';

/*
 * What people leave behind: dishes after a meal, papers, clothes, shoes, tools, toys, boxes, sheets over furniture.
 * A thing here lies as it came to rest, its lowest point on z = 0.
 */

const TAU = Math.PI * 2;
const DEG = Math.PI / 180;

const CLUTTER = [
  'DISH_STACK',
  'USED_PLATE',
  'GLASS',
  'CUP_OVER',
  'CRUMBS',
  'NAPKIN',
  'PAPER',
  'PAPER_BALL',
  'PAPERS_SPILLED',
  'PAPER_PILE',
  'CLOTHES_HEAP',
  'CLOTHES_FOLDED',
  'SHIRT',
  'SOCK',
  'LAUNDRY_BASKET',
  'CABLE_COIL',
  'CABLE',
  'SOCKET_STRIP',
  'SHOES',
  'BOOTS',
  'HAMMER',
  'SCREWDRIVER',
  'WRENCH',
  'SAW',
  'NAILS',
  'BOOK_PILE',
  'BOOK_FACE_DOWN',
  'BALL',
  'TOY_CAR',
  'CRAYONS',
  'DRAWING',
  'PAPER_CUP',
  'PARTY_HAT',
  'BALLOON',
  'BALLOONS',
  'CONFETTI',
  'GIFT',
  'CAKE',
  'BOX_OPEN',
  'BOX_TAPED',
  'BOTTLES',
  'FOOD_CARTON',
] as const;
type Item = (typeof CLUTTER)[number];

const SLOTS = [
  'ceramic',
  'ceramic_b',
  'steel',
  'linen',
  'paper',
  'black',
  'fabric',
  'fabric_b',
  'fabric_c',
  'wood_b',
  'food',
  'food_c',
  'bottle',
  'cork',
  'book',
  'book_b',
  'book_c',
  'glass',
  'bread',
  'paint',
] as const;
const M = Object.fromEntries(SLOTS.map((s, i) => [s, i])) as Record<(typeof SLOTS)[number], number>;
/** Clothes and toys have one of these. */
const CLOTHS = [M.fabric, M.fabric_b, M.fabric_c, M.linen, M.paint, M.book_b];
const BRIGHT = [M.food_c, M.fabric_b, M.book_b, M.paint, M.fabric, M.food];

/** A sheet of `w` × `d` in small squares, lifted and shifted by `at`. */
function sheet(
  b: Shape,
  w: number,
  d: number,
  cells: readonly [number, number],
  mat: number,
  at: (x: number, y: number) => Vec3,
  smooth = true,
): number {
  const start = b.vertexCount;
  const [n, m] = cells;
  const ids: number[] = [];
  for (let j = 0; j <= m; j++)
    for (let i = 0; i <= n; i++) ids.push(b.vert(at((i / n - 0.5) * w, (j / m - 0.5) * d)));
  for (let j = 0; j < m; j++)
    for (let i = 0; i < n; i++) {
      const a = j * (n + 1) + i;
      b.face([ids[a], ids[a + 1], ids[a + n + 2], ids[a + n + 1]], mat, smooth);
    }
  return start;
}

/** Turns what was added since `start` and moves it. */
const lay = (b: Shape, start: number, at: Vec3, turn: Vec3): void => {
  b.move(start, compose4(at, turn, [1, 1, 1]));
};

/** Lets what was added since `start` down, or up, until it touches the height `z`. */
function settle(b: Shape, start: number, z = 0): void {
  let low = Infinity;
  for (let i = start; i < b.vertexCount; i++) low = Math.min(low, b.position(i)[2]);
  lay(b, start, [0, 0, z - low], [0, 0, 0]);
}

function plate(b: Shape, r: number, mat: number): void {
  addTurned(
    b,
    [
      [0, 0],
      [r * 0.56, 0],
      [r, r * 0.14],
      [r * 0.985, r * 0.17],
      [r * 0.56, 0.008],
      [0, 0.008],
    ],
    { mat },
  );
}

function bowl(b: Shape, r: number, mat: number): void {
  addTurned(
    b,
    [
      [0, 0],
      [r * 0.5, 0],
      [r * 0.82, r * 0.28],
      [r, r * 0.72],
      [r * 0.96, r * 0.74],
      [r * 0.76, r * 0.3],
      [r * 0.4, r * 0.1],
      [0, r * 0.08],
    ],
    { mat },
  );
}

/** A fork (or a knife) that lies along X from 0, its handle first. */
function cutlery(b: Shape, knife: boolean): void {
  addBox(b, [0, -0.007, 0], [0.11, 0.007, 0.004], { mat: M.steel });
  if (knife) return addBox(b, [0.11, -0.01, 0], [0.2, 0.006, 0.0025], { mat: M.steel });
  addBox(b, [0.11, -0.012, 0], [0.145, 0.012, 0.004], { mat: M.steel });
  for (let i = 0; i < 4; i++)
    addBox(b, [0.145, -0.012 + i * 0.0065, 0], [0.19, -0.0085 + i * 0.0065, 0.004], { mat: M.steel });
}

function crumbs(b: Shape, rng: Rng, n: number, r: number, z: number, mat: number = M.bread): void {
  for (let i = 0; i < n; i++) {
    const [a, q] = [rng.range(0, TAU), r * Math.sqrt(rng.next())];
    const s = rng.range(0.0025, 0.006);
    b.tint(rng.range(0.7, 1));
    addIcoSphere(b, [Math.cos(a) * q, Math.sin(a) * q, z + s * 0.5], [s, s * 0.8, s * 0.6], 1, { mat });
  }
  b.tint(1);
}

/** A flat blot with an uneven edge: what was spilled. */
function blot(b: Shape, rng: Rng, at: Vec2, r: number, z: number, mat: number, thick = 0.0015): void {
  const k = [rng.range(0, TAU), rng.range(0, TAU)];
  const ring = (f: number, h: number): Vec3[] =>
    Array.from({ length: 22 }, (_, i): Vec3 => {
      const a = (TAU * i) / 22;
      const q = r * f * (1 + 0.16 * Math.sin(2 * a + k[0]) + 0.1 * Math.sin(3 * a + k[1]));
      return [at[0] + q * Math.cos(a), at[1] + q * 0.8 * Math.sin(a), z + h];
    });
  addRingSurface(b, [ring(1, 0), ring(0.97, thick), ring(0.5, thick * 1.1)], {
    mat,
    smooth: true,
    capEnd: true,
  });
}

/** Cloth that was dropped: a low mound of creases that cross each other, its edge in corners. */
function heap(b: Shape, rng: Rng, r: number, h: number, mat: number, folds = 7): number {
  const start = b.vertexCount;
  const noise = new GradientNoise(rng.int(1, 1e6));
  const [n, rings] = [52, 13];
  const [phase, way] = [rng.range(0, TAU), rng.range(0, TAU)];
  const stretch = rng.range(0.68, 0.92);
  const peak: Vec2 = [rng.spread(0.3), rng.spread(0.3)];
  // creases in units of the mound: long ones that bend, and shorter ones across them
  const crease = (x: number, y: number, k: number, a: number, seed: number): number => {
    const u = x * Math.cos(a) + y * Math.sin(a) + 0.5 * noise.noise3(x * 1.3, y * 1.3, seed);
    return 1 - Math.abs(Math.sin(u * k)) ** 0.7;
  };
  const height = (x: number, y: number, f: number): number => {
    const d = Math.hypot(x - peak[0], y - peak[1]);
    const lump = 0.62 * Math.max(0, 1 - d * d * 0.8) + 0.25 * Math.max(0, noise.noise3(x * 1.7, y * 1.7, 9));
    const ridges = 0.42 * crease(x, y, folds * 0.42, way, 3) + 0.24 * crease(x, y, folds * 0.7, way + 1.2, 6);
    return h * (lump + ridges) * (1 - f ** 5) + 0.006 + h * 0.1 * f * ridges;
  };
  const row = (k: number): Vec3[] =>
    Array.from({ length: n }, (_, i): Vec3 => {
      const a = (TAU * i) / n;
      const f = k / rings;
      const edge =
        1 +
        0.13 * Math.sin(3 * a + phase) +
        0.09 * Math.sin(5 * a + way) +
        0.1 * noise.noise3(Math.cos(a) * 2, Math.sin(a) * 2, 1);
      const [x, y] = [edge * f * Math.cos(a), edge * f * Math.sin(a)];
      return [x * r, y * r * stretch, height(x, y, f)];
    });
  const rows = Array.from({ length: rings }, (_, k) => row(rings - k));
  const outer = rows[0].map(([x, y]): Vec3 => [x * 0.985, y * 0.985, 0]);
  addRingSurface(b, [outer, ...rows, [[0, 0, height(0, 0, 0)]]], { mat, smooth: true });
  // dark between the creases
  b.paint(start, (p) => 0.62 + 0.38 * smoothstep(0, h * 0.7, p[2]));
  return start;
}

/** A pair of sheets folded over each other to a flat bundle, its round fold to the front. */
function folded(b: Shape, w: number, d: number, h: number, mat: number): number {
  const start = b.vertexCount;
  const layers = 3;
  for (let i = 0; i < layers; i++) {
    const z = (h * i) / layers;
    const t = h / layers;
    const [y0, y1] = [-d / 2, d / 2 - 0.006 * i];
    const outline: Vec2[] = [
      [y1, z],
      [y1, z + t * 0.94],
      ...arc(y0 + t / 2, z + t * 0.47, t * 0.47, Math.PI / 2, Math.PI * 1.5, 6),
    ];
    const ring = (x: number, f: number): Vec3[] =>
      outline.map(([y, q]): Vec3 => [x, y * f, z + t * 0.47 + (q - z - t * 0.47) * f]);
    b.tint(1 - 0.07 * (i % 2));
    addRingSurface(
      b,
      [ring(-w / 2, 0.97), ring(-w / 2 + 0.006, 1), ring(w / 2 - 0.006, 1), ring(w / 2, 0.97)],
      { mat, smooth: true, capStart: true, capEnd: true },
    );
  }
  b.tint(1);
  return start;
}

/** A crumpled ball of paper. */
function ball(b: Shape, rng: Rng, at: Vec3, r: number, mat: number = M.paper): void {
  const noise = new GradientNoise(rng.int(1, 1e6));
  const start = b.vertexCount;
  addIcoSphere(b, [0, 0, 0], [r, r, r * 0.9], 3, {
    mat,
    displace: (d) => {
      const ridge = 1 - Math.abs(noise.noise3(d[0] * 2.6, d[1] * 2.6, d[2] * 2.6)) * 2;
      return 0.84 + 0.2 * ridge + 0.1 * noise.noise3(d[0] * 6, d[1] * 6, d[2] * 6);
    },
  });
  b.paint(start, (p) => 0.7 + 0.3 * smoothstep(0.75 * r, 1.02 * r, Math.hypot(...p)));
  settle(b, start);
  lay(b, start, at, [0, 0, 0]);
}

/** A written page on z = 0; beyond its edge at y = `edge` it hangs down, and one corner may curl. */
function page(
  b: Shape,
  rng: Rng,
  o: { w?: number; d?: number; over?: number; curl?: number; text?: boolean; mat?: number } = {},
): number {
  const { w = 0.21, d = 0.297, over = 0, curl = 0.5, text = true, mat = M.paper } = o;
  // it bends round the edge in an arc and hangs from there, a little away from the wood
  const edge = -d / 2 + over;
  const bend = 0.035;
  const down = (x: number, y: number): Vec3 => {
    const past = edge - y;
    if (over <= 0 || past <= 0) return [x, y, 0];
    const a = Math.min(past / bend, 1.35);
    const on = Math.max(0, past - 1.35 * bend);
    return [
      x,
      edge - Math.sin(a) * bend - on * Math.cos(1.35),
      (Math.cos(a) - 1) * bend - on * Math.sin(1.35),
    ];
  };
  const [cx, cy] = [rng.chance(0.5) ? 1 : -1, 1];
  const lift = 0.03 * curl;
  const at = (x: number, y: number, up = 0): Vec3 => {
    const q = down(x, y);
    const corner = smoothstep(0.35, 1, ((x / w) * 2 * cx + (y / d) * 2 * cy) / 2 + 0.1);
    return [q[0], q[1], q[2] + 0.0012 + up + lift * corner * corner];
  };
  b.tint(rng.range(0.92, 1));
  const start = sheet(b, w, d, [6, 14], mat, (x, y) => at(x, y));
  if (text) {
    b.tint(0.5);
    const lines = 11;
    for (let i = 0; i < lines; i++) {
      const y = d * 0.36 - (i * d * 0.72) / lines;
      const x1 = w * (i % 4 === 3 ? rng.range(-0.15, 0.2) : 0.38);
      const ids = [
        at(-w * 0.38, y, 0.0006),
        at(x1, y, 0.0006),
        at(x1, y + d * 0.013, 0.0006),
        at(-w * 0.38, y + d * 0.013, 0.0006),
      ].map((p) => b.vert(p));
      b.face(ids, M.black, false);
    }
  }
  b.tint(1);
  return start;
}

/** A shoe with its heel at y = 0 and its toe at −Y. */
function shoe(b: Shape, mat: number, o: { left: boolean; shaft: number }): number {
  const start = b.vertexCount;
  const L = 0.27;
  const side = o.left ? -1 : 1;
  const middle = (t: number): number => side * 0.012 * Math.sin(t * Math.PI);
  const half = (t: number): number =>
    0.033 + 0.016 * smoothstep(0.35, 0.72, t) - 0.03 * smoothstep(0.84, 1, t);
  const outline = (grow: number, z: number): Vec3[] => {
    const out: Vec3[] = [];
    const n = 14;
    for (const s of [1, -1])
      for (let i = 0; i <= n; i++) {
        const t = s > 0 ? i / n : 1 - i / n;
        const round = Math.sqrt(Math.max(0, 1 - Math.max(0, (0.13 - t) / 0.13) ** 2));
        const w = half(t) * round * Math.sqrt(Math.max(0, 1 - Math.max(0, (t - 0.9) / 0.1) ** 2)) + grow;
        out.push([middle(t) + s * Math.max(0.004, w), -t * L, z]);
      }
    return out;
  };
  b.tint(0.8);
  addRingSurface(b, [outline(0.002, 0), outline(0.004, 0.006), outline(0.004, 0.02)], {
    mat: M.linen,
    smooth: true,
    capStart: true,
    capEnd: true,
  });
  b.tint(1);
  // the upper: across it at every step from the heel to the toe
  const rings: Vec3[][] = [];
  const steps = 16;
  for (let i = 0; i <= steps; i++) {
    const t = 0.012 + (0.976 * i) / steps;
    const w =
      half(t) *
      Math.sqrt(Math.max(0.03, 1 - Math.max(0, (0.13 - t) / 0.13) ** 2)) *
      Math.sqrt(Math.max(0.05, 1 - Math.max(0, (t - 0.88) / 0.12) ** 2));
    const top =
      0.1 -
      0.012 * smoothstep(0, 0.25, t) -
      0.045 * smoothstep(0.38, 0.72, t) -
      0.022 * smoothstep(0.85, 1, t);
    rings.push(
      Array.from({ length: 12 }, (_, k): Vec3 => {
        const a = Math.PI * (k / 11);
        return [
          middle(t) + w * Math.cos(a) * (1 - 0.18 * Math.sin(a)),
          -t * L,
          0.018 + (top - 0.018) * Math.sin(a) ** 0.62,
        ];
      }),
    );
  }
  const s = b.vertexCount;
  addRingSurface(b, rings, { mat, smooth: true, capStart: true, capEnd: true });
  b.paint(s, (p) => 0.75 + 0.25 * smoothstep(0.015, 0.05, p[2]));
  // where the foot goes in
  const collar = (z: number, r: number): Vec3[] =>
    Array.from({ length: 18 }, (_, i): Vec3 => {
      const a = (TAU * i) / 18;
      return [
        middle(0.22) + 0.03 * r * Math.cos(a),
        -0.06 + 0.05 * r * Math.sin(a),
        z - 0.012 * Math.sin(a) * (o.shaft ? 0 : -1),
      ];
    });
  const rim = 0.098 + o.shaft;
  addRingSurface(
    b,
    [collar(0.075, 1.02), collar(rim, 1.06), collar(rim + 0.003, 1), collar(rim - 0.006, 0.86)],
    { mat, smooth: true },
  );
  b.tint(0.25);
  addRingSurface(b, [collar(rim - 0.006, 0.86), collar(0.06 + o.shaft * 0.5, 0.7)], {
    mat,
    smooth: true,
    capEnd: true,
  });
  b.tint(0.95);
  if (!o.shaft)
    for (let i = 0; i < 3; i++)
      addTube(
        b,
        [
          [middle(0.5) - 0.018, -0.118 - i * 0.014, 0.088 - i * 0.008],
          [middle(0.5), -0.12 - i * 0.014, 0.096 - i * 0.009],
          [middle(0.5) + 0.018, -0.118 - i * 0.014, 0.088 - i * 0.008],
        ],
        0.0028,
        5,
        { mat: M.linen, smooth: true },
      );
  b.tint(1);
  return start;
}

/** A book that lies with its back to +X, its lower corner at the origin of what it is laid on. */
function book(b: Shape, w: number, d: number, h: number, mat: number): number {
  const start = b.vertexCount;
  addBox(b, [-w / 2, -d / 2, 0], [w / 2, d / 2, 0.003], { mat });
  addBox(b, [-w / 2, -d / 2, h - 0.003], [w / 2, d / 2, h], { mat });
  addBox(b, [w / 2 - 0.004, -d / 2, 0.002], [w / 2, d / 2, h - 0.002], { mat });
  b.tint(0.92);
  addBox(b, [-w / 2 + 0.006, -d / 2 + 0.005, 0.003], [w / 2 - 0.004, d / 2 - 0.005, h - 0.003], {
    mat: M.paper,
  });
  b.tint(1);
  return start;
}

function bottle(b: Shape, h: number): number {
  const start = b.vertexCount;
  const r = h * 0.135;
  addTurned(
    b,
    [
      [0, 0],
      [r * 0.92, 0],
      [r, h * 0.02],
      [r, h * 0.56],
      [r * 0.86, h * 0.66],
      [r * 0.38, h * 0.8],
      [r * 0.36, h * 0.95],
      [r * 0.44, h * 0.955],
      [r * 0.44, h],
      [0, h],
    ],
    { mat: M.bottle },
  );
  addTurned(
    b,
    [
      [r * 1.012, h * 0.2],
      [r * 1.015, h * 0.21],
      [r * 1.015, h * 0.45],
      [r * 1.012, h * 0.46],
    ],
    { mat: M.paper },
  );
  return start;
}

/** A box of cardboard; `open`: with its flaps turned out. */
function carton(b: Shape, rng: Rng, w: number, d: number, h: number, open: boolean): void {
  if (!open) {
    addBevelBox(b, [-w / 2, -d / 2, 0], [w / 2, d / 2, h], 0.004, { mat: M.cork });
    b.tint(0.9);
    addBox(b, [-w / 2 - 0.0012, -0.026, h * 0.72], [w / 2 + 0.0012, 0.026, h + 0.0012], { mat: M.linen });
    b.tint(0.35);
    for (let i = 0; i < 3; i++)
      addBox(
        b,
        [-w * 0.3, -d / 2 - 0.001, h * (0.55 - i * 0.1)],
        [w * (0.25 - 0.12 * i), -d / 2, h * (0.58 - i * 0.1)],
        { mat: M.black },
      );
    b.tint(1);
    return;
  }
  const t = 0.005;
  addBox(b, [-w / 2, -d / 2, 0], [w / 2, d / 2, t], { mat: M.cork });
  for (const s of [-1, 1]) {
    addBox(b, [-w / 2, (s * d) / 2 - (s > 0 ? t : 0), 0], [w / 2, (s * d) / 2 + (s > 0 ? 0 : t), h], {
      mat: M.cork,
    });
    addBox(b, [(s * w) / 2 - (s > 0 ? t : 0), -d / 2, 0], [(s * w) / 2 + (s > 0 ? 0 : t), d / 2, h], {
      mat: M.cork,
    });
  }
  for (const [s, along] of [
    [-1, 0],
    [1, 0],
    [-1, 1],
    [1, 1],
  ] as const) {
    const [len, out] = along ? [d, w / 2] : [w, d / 2];
    const start = b.vertexCount;
    b.tint(0.94);
    addBox(b, [-len / 2 + 0.003, 0, -t / 2], [len / 2 - 0.003, Math.min(w, d) * 0.47, t / 2], {
      mat: M.cork,
    });
    lay(b, start, [0, 0, 0], [-rng.range(20, 65) * DEG, 0, 0]);
    lay(b, start, [0, out, h], [0, 0, 0]);
    lay(b, start, [0, 0, 0], [0, 0, along ? (s * -Math.PI) / 2 : s > 0 ? 0 : Math.PI]);
  }
  b.tint(1);
  for (let i = 0; i < 7; i++)
    ball(
      b,
      rng,
      [rng.spread(w * 0.28), rng.spread(d * 0.28), h * rng.range(0.55, 0.8)],
      Math.min(w, d) * rng.range(0.15, 0.2),
      i % 3 ? M.paper : M.linen,
    );
}

/** A line along the ground that wanders and crosses itself, with its plug. */
function cable(b: Shape, rng: Rng, points: readonly Vec3[], r = 0.0045): void {
  addTube(b, points, r, 7, { mat: M.black, smooth: true });
  const [p, q] = [points[points.length - 1], points[points.length - 2]];
  const yaw = Math.atan2(p[1] - q[1], p[0] - q[0]);
  const s = b.vertexCount;
  addBevelBox(b, [0, -0.016, 0], [0.045, 0.016, 0.022], 0.005, { mat: M.black });
  for (const y of [-0.008, 0.008])
    addBox(b, [0.045, y - 0.002, 0.009], [0.062, y + 0.002, 0.013], { mat: M.steel });
  lay(b, s, [p[0], p[1], 0], [0, 0, yaw + rng.spread(0.3)]);
}

/** A round toy balloon that hangs from nothing: its knot at the origin. */
function balloon(b: Shape, r: number, mat: number): number {
  const start = b.vertexCount;
  addTurned(
    b,
    [
      [0, 0],
      [0.012, 0],
      [0.006, 0.014],
      [r * 0.42, r * 0.42],
      [r * 0.86, r * 0.98],
      [r, r * 1.5],
      [r * 0.86, r * 2],
      [r * 0.5, r * 2.32],
      [0, r * 2.42],
    ],
    { mat },
  );
  return start;
}

function buildClutter(o: { item: Item; seed: number; mess: number; over: number }): Shape {
  const b = new Shape();
  const rng = new Rng(o.seed, 0x636c);
  const { mess } = o;
  const cloth = rng.pick(CLOTHS);
  switch (o.item) {
    case 'DISH_STACK': {
      const n = rng.int(4, 7);
      let z = 0;
      let [x, y] = [0, 0];
      // what leans goes on leaning the same way
      const way = rng.range(0, TAU);
      for (let i = 0; i < n; i++) {
        const s = b.vertexCount;
        const r = i < n - 2 ? 0.125 - 0.0015 * i : 0.1;
        b.tint(rng.range(0.9, 1));
        plate(b, r, i % 3 === 1 ? M.ceramic_b : M.ceramic);
        lay(b, s, [x, y, z], [mess * 0.05 * Math.sin(way), -mess * 0.05 * Math.cos(way), 0]);
        x += mess * 0.011 * Math.cos(way) + rng.spread(0.004 * mess);
        y += mess * 0.011 * Math.sin(way) + rng.spread(0.004 * mess);
        z += 0.0125 + mess * 0.003;
      }
      const s = b.vertexCount;
      bowl(b, 0.07, M.ceramic_b);
      lay(b, s, [x, y, z], [mess * 0.13 * Math.sin(way), -mess * 0.13 * Math.cos(way), 0]);
      const f = b.vertexCount;
      cutlery(b, false);
      lay(b, f, [x - 0.03, y - 0.01, z + 0.012], [0, -0.5, rng.range(0, TAU)]);
      settle(b, 0);
      break;
    }
    case 'USED_PLATE': {
      plate(b, 0.125, M.ceramic);
      blot(b, rng, [0.01, -0.012], 0.04, 0.008, M.food_c);
      b.tint(0.75);
      blot(b, rng, [-0.03, 0.02], 0.026, 0.0082, M.food);
      b.tint(1);
      crumbs(b, rng, 9, 0.06, 0.009);
      for (const knife of [true, false]) {
        const s = b.vertexCount;
        cutlery(b, knife);
        // from the rim to the middle, side by side or crossed
        const a = -0.9 + (knife ? 0.16 : -0.16) * (1 + 3 * mess) + rng.spread(0.1);
        lay(b, s, [Math.cos(a) * 0.155, Math.sin(a) * 0.155, 0.026], [0, 0.09, a + Math.PI]);
      }
      break;
    }
    case 'GLASS': {
      const s = b.vertexCount;
      addTurned(
        b,
        [
          [0, 0],
          [0.03, 0],
          [0.032, 0.004],
          [0.037, 0.105],
          [0.0345, 0.105],
          [0.0295, 0.01],
          [0, 0.01],
        ],
        { mat: M.glass },
      );
      if (mess > 0.75) {
        lay(b, s, [0, 0, 0], [0, Math.PI / 2 - 0.045, rng.range(0, TAU)]);
        settle(b, s);
      } else addDrum(b, [0, 0, 0.011], 0.0295, 0.031, rng.range(0.008, 0.045), 24, { mat: M.food });
      break;
    }
    case 'CUP_OVER': {
      const s = b.vertexCount;
      addTurned(
        b,
        [
          [0, 0],
          [0.03, 0],
          [0.038, 0.012],
          [0.042, 0.06],
          [0.042, 0.094],
          [0.038, 0.094],
          [0.036, 0.014],
          [0, 0.01],
        ],
        { mat: M.ceramic_b },
      );
      addTube(
        b,
        Array.from({ length: 11 }, (_, i): Vec3 => {
          const a = Math.PI * (0.5 - i / 10);
          return [0.038 + 0.026 * Math.cos(a), 0, 0.05 + 0.027 * Math.sin(a)];
        }),
        0.0045,
        7,
        { mat: M.ceramic_b, smooth: true },
      );
      // it lies on its wall, the handle up to one side, and its mouth is where the coffee went
      lay(b, s, [0, 0, 0], [0, 0, 2.3]);
      lay(b, s, [0, 0, 0], [Math.PI / 2, 0, 0]);
      settle(b, s);
      b.tint(0.4);
      blot(b, rng, [0, -0.15], 0.062, 0, M.wood_b, 0.002);
      blot(b, rng, [0.06, -0.24], 0.022, 0, M.wood_b, 0.0015);
      b.tint(1);
      break;
    }
    case 'CRUMBS':
      crumbs(b, rng, 34, 0.11, 0);
      break;
    case 'NAPKIN':
      heap(b, rng, 0.075, 0.035, cloth, 5);
      break;
    case 'PAPER':
      page(b, rng, { over: o.over, curl: mess });
      break;
    case 'PAPER_BALL':
      ball(b, rng, [0, 0, 0], rng.range(0.032, 0.042));
      break;
    case 'PAPERS_SPILLED':
      // one slid from under the other: a fan, and a few that went farther
      for (let i = 0; i < 9; i++) {
        const far = i > 6;
        const s = page(b, rng, { curl: 0.35 + 0.65 * rng.next(), text: i % 3 !== 2 });
        const a = -0.9 + i * 0.22 + rng.spread(0.3);
        const q = far ? rng.range(0.34, 0.48) : 0.045 * i;
        lay(
          b,
          s,
          [Math.cos(a) * q, Math.sin(a) * q, (far ? 0 : i) * 0.0032],
          [0, 0, a * 0.8 + rng.spread(far ? 1.5 : 0.25)],
        );
      }
      break;
    case 'PAPER_PILE': {
      const n = rng.int(9, 15);
      let z = 0;
      for (let i = 0; i < n; i++) {
        const h = rng.range(0.006, 0.02);
        const s = b.vertexCount;
        b.tint(rng.range(0.86, 1));
        addBox(b, [-0.105, -0.148, 0], [0.105, 0.148, h], { mat: i % 5 === 3 ? M.fabric_b : M.paper });
        lay(
          b,
          s,
          [rng.spread(0.02 * mess), rng.spread(0.02 * mess), z],
          [0, 0, rng.spread(0.06 + 0.3 * mess)],
        );
        z += h;
      }
      const s = page(b, rng, { curl: mess });
      lay(b, s, [0.01, 0, z], [0, 0, rng.spread(0.5)]);
      break;
    }
    case 'CLOTHES_HEAP': {
      const s1 = heap(b, rng, 0.27, 0.12, cloth, 8);
      lay(b, s1, [0, 0, 0], [0, 0, rng.range(0, TAU)]);
      const s2 = heap(b, rng, 0.19, 0.1, rng.pick(CLOTHS.filter((c) => c !== cloth)), 6);
      lay(b, s2, [0.13, -0.09, 0.02], [0, 0, rng.range(0, TAU)]);
      const s3 = heap(b, rng, 0.15, 0.075, rng.pick(CLOTHS), 5);
      lay(b, s3, [-0.12, 0.05, 0.065], [0.14, -0.12, rng.range(0, TAU)]);
      break;
    }
    case 'CLOTHES_FOLDED': {
      let z = 0;
      const n = rng.int(3, 5);
      for (let i = 0; i < n; i++) {
        const h = rng.range(0.035, 0.055);
        const s = folded(b, 0.3 - 0.012 * i, 0.24, h, CLOTHS[(o.seed + i * 2) % CLOTHS.length]);
        lay(
          b,
          s,
          [rng.spread(0.006 + 0.016 * mess), rng.spread(0.005 + 0.012 * mess), z],
          [0, 0, rng.spread(0.03 + 0.16 * mess)],
        );
        z += h;
      }
      break;
    }
    case 'SHIRT': {
      const noise = new GradientNoise(o.seed + 3);
      const wave = (x: number, y: number): number =>
        0.006 +
        0.02 * Math.max(0, noise.noise3(x * 6, y * 6, 1) + 0.25) +
        0.014 * Math.max(0, Math.sin(x * 20 + y * 9 + 3 * noise.noise3(x * 3, y * 3, 2)) - 0.3);
      const body = sheet(b, 0.46, 0.62, [14, 18], cloth, (x, y) => {
        const slim =
          1 -
          0.1 * smoothstep(0.1, -0.3, y) -
          0.45 * smoothstep(0.25, 0.31, y) * (Math.abs(x) > 0.08 ? 0.5 : 0);
        return [x * slim, y + 0.02 * Math.sin(x * 9), wave(x, y)];
      });
      for (const side of [-1, 1]) {
        const turn = (side > 0 ? -0.5 : 0.5) + rng.spread(0.5 + 0.7 * mess);
        const s = sheet(b, 0.5, 0.17, [12, 6], cloth, (x, y) => [
          x,
          y * (1 - 0.3 * (x + 0.25)),
          wave(x + side, y) + 0.004,
        ]);
        lay(b, s, [0.24, 0, 0], [0, 0, 0]);
        if (side < 0) lay(b, s, [0, 0, 0], [0, 0, Math.PI]);
        lay(b, s, [side * 0.17, 0.2, 0], [0, 0, turn]);
      }
      b.paint(body, (p) => 0.74 + 0.26 * smoothstep(0.006, 0.026, p[2]));
      settle(b, 0);
      break;
    }
    case 'SOCK': {
      const path = [
        [0, 0.09, 0.016],
        [0.004, 0.03, 0.019],
        [0, -0.02, 0.022],
        [0.03, -0.055, 0.021],
        [0.085, -0.07, 0.018],
        [0.11, -0.072, 0.013],
      ] as Vec3[];
      const s = b.vertexCount;
      addTube(b, path, (i) => [0.03, 0.031, 0.034, 0.034, 0.031, 0.016][i], 10, { mat: cloth, smooth: true });
      b.move(s, compose4([0, 0, 0], [0, 0, 0], [1, 1, 0.55]));
      settle(b, s);
      break;
    }
    case 'LAUNDRY_BASKET': {
      const s = b.vertexCount;
      const [w, h] = [0.24, 0.27];
      const ring = (k: number, z: number): Vec3[] =>
        Array.from({ length: 36 }, (_, i): Vec3 => {
          const a = (TAU * i) / 36;
          const c = Math.abs(Math.cos(a)) ** 0.7 * Math.sign(Math.cos(a));
          const q = Math.abs(Math.sin(a)) ** 0.7 * Math.sign(Math.sin(a));
          return [c * w * 1.25 * k, q * w * k, z];
        });
      const rows = 12;
      const rings = Array.from({ length: rows + 1 }, (_, i) =>
        ring(0.84 + (0.16 * i) / rows + (i % 2) * 0.014, (h * i) / rows),
      );
      addRingSurface(b, [...rings, ring(1.05, h + 0.008), ring(0.97, h + 0.012), ring(0.93, h * 0.5)], {
        mat: M.cork,
        smooth: false,
        capStart: true,
      });
      b.paint(s, (p, i) => (0.72 + 0.28 * ((i * 7) % 3 > 0 ? 1 : 0)) * (0.8 + 0.2 * smoothstep(0, h, p[2])));
      for (let i = 0; i < 4; i++) {
        const t = heap(
          b,
          rng,
          rng.range(0.13, 0.17),
          rng.range(0.08, 0.12),
          CLOTHS[(o.seed + i) % CLOTHS.length],
          6,
        );
        const a = (TAU * i) / 4 + rng.spread(0.3);
        lay(
          b,
          t,
          [Math.cos(a) * 0.1, Math.sin(a) * 0.07, h * 0.82 + i * 0.012],
          [rng.spread(0.2), rng.spread(0.2), a],
        );
      }
      if (mess > 0.4) {
        // a sleeve hangs out over the rim
        addTube(
          b,
          [
            [0.2, -0.1, h + 0.03],
            [0.27, -0.17, h + 0.045],
            [0.305, -0.215, h - 0.02],
            [0.312, -0.225, h - 0.13],
          ],
          (i) => [0.045, 0.042, 0.04, 0.046][i],
          10,
          { mat: cloth, smooth: true },
        );
      }
      break;
    }
    case 'CABLE_COIL': {
      const turns = 4;
      const pts: Vec3[] = [];
      for (let i = 0; i <= turns * 22; i++) {
        const a = (TAU * i) / 22;
        const k = i / (turns * 22);
        const r = 0.085 + 0.016 * Math.sin(a * 0.73 + o.seed) + 0.012 * mess * Math.sin(a * 1.31);
        pts.push([
          Math.cos(a) * r + 0.01 * Math.sin(a * 0.31),
          Math.sin(a) * r * 0.9,
          0.0055 + 0.03 * k + 0.004 * Math.sin(a * 2.1),
        ]);
      }
      pts.push([0.12, 0.03, 0.012], [0.16, 0.08, 0.0055], [0.2, 0.09, 0.0055]);
      cable(b, rng, pts);
      break;
    }
    case 'CABLE': {
      const L = 1.7;
      const n = 46;
      const k = [rng.range(0, TAU), rng.range(0, TAU)];
      const wild = 0.03 + 0.13 * mess;
      const pts = Array.from({ length: n }, (_, i): Vec3 => {
        const t = i / (n - 1);
        const loop = mess > 0.4 ? 0.1 * smoothstep(0.35, 0.65, t) : 0;
        return [
          (t - 0.5) * L + loop * Math.sin(t * TAU * 1.6 + k[1]) * 1.5,
          wild * Math.sin(t * 7 + k[0]) * Math.sin(Math.PI * t) + loop * Math.cos(t * TAU * 1.6),
          0.0045,
        ];
      });
      cable(b, rng, pts);
      break;
    }
    case 'SOCKET_STRIP': {
      addBevelBox(b, [-0.16, -0.027, 0], [0.16, 0.027, 0.038], 0.006, { mat: M.linen });
      for (let i = 0; i < 4; i++) {
        b.tint(0.5);
        addDrum(b, [-0.11 + i * 0.07, 0, 0.0382], 0.019, 0.019, 0.0006, 18, { mat: M.black });
        b.tint(1);
        if (i === 1 || (i === 2 && mess > 0.3)) {
          addBevelBox(b, [-0.127 + i * 0.07, -0.017, 0.038], [-0.093 + i * 0.07, 0.017, 0.075], 0.006, {
            mat: M.black,
          });
          const s = b.vertexCount;
          const out = i === 1 ? 1 : -1;
          addTube(
            b,
            [
              [0, 0, 0.07],
              [0, 0.03 * out, 0.088],
              [0.01, 0.09 * out, 0.05],
              [0.03, 0.15 * out, 0.0045],
              [0.12, 0.24 * out, 0.0045],
              [0.27, 0.25 * out, 0.0045],
            ],
            0.0042,
            7,
            { mat: M.black, smooth: true },
          );
          lay(b, s, [-0.11 + i * 0.07, 0, 0], [0, 0, 0]);
        }
      }
      addTube(
        b,
        [
          [-0.155, 0, 0.018],
          [-0.2, 0.005, 0.01],
          [-0.28, 0.05, 0.0045],
          [-0.4, 0.02, 0.0045],
        ],
        0.0045,
        7,
        { mat: M.black, smooth: true },
      );
      break;
    }
    case 'SHOES':
    case 'BOOTS': {
      const shaft = o.item === 'BOOTS' ? 0.16 : 0;
      const mat =
        o.item === 'BOOTS'
          ? [M.fabric_b, M.food_c, M.wood_b, M.paint][o.seed % 4]
          : [M.wood_b, M.black, M.book_b, M.food_c][o.seed % 4];
      const a = shoe(b, mat, { left: true, shaft });
      lay(b, a, [0.062, 0.13, 0], [0, 0, -0.03 - rng.next() * 0.25 * mess]);
      const c = shoe(b, mat, { left: false, shaft });
      if (mess > 0.55) {
        // one has fallen over
        lay(b, c, [0, 0, 0], [0, Math.PI / 2, 0]);
        lay(b, c, [0, 0, 0], [0, 0, rng.range(0.4, 1.2)]);
        settle(b, c);
        lay(b, c, [-0.1, 0.16, 0], [0, 0, 0]);
      } else lay(b, c, [-0.062, 0.13 + rng.spread(0.05 * mess), 0], [0, 0, 0.03 + rng.next() * 0.3 * mess]);
      break;
    }
    case 'HAMMER':
      addTube(
        b,
        [
          [0, -0.15, 0.013],
          [0, 0, 0.013],
          [0, 0.13, 0.013],
        ],
        (i) => [0.014, 0.011, 0.011][i],
        10,
        { mat: M.wood_b, smooth: true },
      );
      addBevelBox(b, [-0.035, 0.118, 0.001], [0.03, 0.143, 0.026], 0.004, { mat: M.steel });
      {
        const s = b.vertexCount;
        addDrum(b, [0, 0, 0], 0.0145, 0.0145, 0.025, 16, { mat: M.steel, chamfer: 0.003 });
        lay(b, s, [0.03, 0.1305, 0.0145], [0, Math.PI / 2, 0]);
        addPanel(
          b,
          [
            [-0.035, 0.002],
            [-0.035, 0.024],
            [-0.085, 0.006],
            [-0.085, 0.002],
          ],
          0.121,
          0.14,
          { mat: M.steel },
        );
      }
      break;
    case 'SCREWDRIVER':
      addTube(
        b,
        [
          [0, -0.1, 0.014],
          [0, -0.085, 0.014],
          [0, -0.03, 0.014],
          [0, -0.005, 0.014],
          [0, 0, 0.014],
        ],
        (i) => [0.009, 0.014, 0.013, 0.01, 0.008][i],
        8,
        { mat: M.food_c },
      );
      addTube(
        b,
        [
          [0, 0, 0.014],
          [0, 0.11, 0.006],
        ],
        0.003,
        7,
        { mat: M.steel, smooth: true },
      );
      addBox(b, [-0.005, 0.105, 0.003], [0.005, 0.122, 0.006], { mat: M.steel });
      break;
    case 'WRENCH': {
      const jaw = (cy: number, open: number): Vec2[] => {
        const ring = arc(0, 0, 0.021, open + 0.42, open + TAU - 0.42, 16);
        const notch: Vec2[] = [
          [Math.cos(open - 0.3) * 0.006, Math.sin(open - 0.3) * 0.006],
          [Math.cos(open + 0.3) * 0.006, Math.sin(open + 0.3) * 0.006],
        ];
        return [...ring, ...notch].map(([x, y]): Vec2 => [x, y + cy]);
      };
      const s = b.vertexCount;
      addPanel(
        b,
        [
          [-0.008, -0.075],
          [0.008, -0.075],
          [0.008, 0.075],
          [-0.008, 0.075],
        ],
        0,
        0.006,
        { mat: M.steel },
      );
      addPanel(b, jaw(0.088, 1.9), -0.001, 0.007, { mat: M.steel });
      addPanel(b, jaw(-0.088, -1.2), -0.001, 0.007, { mat: M.steel });
      lay(b, s, [0, 0, 0], [Math.PI / 2, 0, 0]);
      settle(b, s);
      break;
    }
    case 'SAW': {
      const teeth: Vec2[] = Array.from({ length: 36 }, (_, i): Vec2 => [0.36 - i * 0.01, i % 2 ? 0 : 0.005]);
      const s = b.vertexCount;
      addPanel(b, [[0, 0.1], [0.36, 0.045], ...teeth], 0.006, 0.008, { mat: M.steel });
      addPanel(
        b,
        [
          [-0.12, 0.02],
          [-0.09, 0],
          [0.012, 0.004],
          [0.02, 0.1],
          [-0.07, 0.125],
          [-0.12, 0.1],
        ],
        0,
        0.016,
        { mat: M.wood_b },
      );
      b.tint(0.25);
      addPanel(
        b,
        [
          [-0.085, 0.035],
          [-0.035, 0.03],
          [-0.03, 0.09],
          [-0.08, 0.095],
        ],
        -0.0006,
        0.0166,
        { mat: M.wood_b },
      );
      b.tint(1);
      lay(b, s, [0, 0, 0], [Math.PI / 2, 0, 0]);
      settle(b, s);
      lay(b, s, [-0.1, -0.06, 0], [0, 0, 0]);
      break;
    }
    case 'NAILS':
      for (let i = 0; i < 15; i++) {
        const [a, q, t] = [rng.range(0, TAU), 0.07 * Math.sqrt(rng.next()), rng.range(0, TAU)];
        const at = (d: number): Vec3 => [
          Math.cos(a) * q + Math.cos(t) * d,
          Math.sin(a) * q + Math.sin(t) * d,
          0.0022,
        ];
        addTube(b, [at(-0.02), at(0.018), at(0.02)], (k) => [0.0016, 0.0016, 0.004][k], 6, { mat: M.steel });
      }
      break;
    case 'BOOK_PILE': {
      const n = rng.int(4, 9);
      let [x, y, z] = [0, 0, 0];
      const way = rng.range(0, TAU);
      for (let i = 0; i < n; i++) {
        const [w, d, h] = [
          rng.range(0.15, 0.2) * (1 - 0.02 * i),
          rng.range(0.21, 0.27) * (1 - 0.02 * i),
          rng.range(0.018, 0.046),
        ];
        b.tint(rng.range(0.78, 1));
        const s = book(b, w, d, h, [M.book, M.book_b, M.book_c, M.paint, M.wood_b][(o.seed + i * 3) % 5]);
        lay(b, s, [x, y, z], [0, 0, rng.spread(0.08 + 0.45 * mess)]);
        x += Math.cos(way) * 0.011 * mess + rng.spread(0.008);
        y += Math.sin(way) * 0.011 * mess + rng.spread(0.008);
        z += h;
      }
      break;
    }
    case 'BOOK_FACE_DOWN': {
      const mat = [M.book, M.book_b, M.book_c][o.seed % 3];
      for (const side of [-1, 1]) {
        const s = b.vertexCount;
        addBox(b, [0, -0.115, 0], [0.155, 0.115, 0.003], { mat });
        b.tint(0.92);
        addBox(b, [0.002, -0.11, -0.013], [0.15, 0.11, 0], { mat: M.paper });
        b.tint(1);
        lay(b, s, [0, 0, 0.05], [0, 0.27, 0]);
        if (side < 0) lay(b, s, [0, 0, 0], [0, 0, Math.PI]);
      }
      settle(b, 0);
      break;
    }
    case 'BALL': {
      const r = 0.09;
      for (let i = 0; i < 6; i++)
        addRingSurface(
          b,
          Array.from({ length: 5 }, (_, k): Vec3[] => {
            const a = (TAU * (i + k / 4)) / 6;
            return Array.from({ length: 13 }, (_, j): Vec3 => {
              const t = -Math.PI / 2 + (Math.PI * j) / 12;
              return [r * Math.cos(t) * Math.cos(a), r * Math.cos(t) * Math.sin(a), r * Math.sin(t)];
            });
          }),
          {
            mat: i % 2 ? M.linen : BRIGHT[(o.seed + i) % BRIGHT.length],
            smooth: true,
            openRings: true,
          } as never,
        );
      lay(b, 0, [0, 0, r], [0.5, 0.3, o.seed]);
      break;
    }
    case 'TOY_CAR': {
      const mat = BRIGHT[o.seed % BRIGHT.length];
      addBevelBox(b, [-0.035, -0.075, 0.014], [0.035, 0.075, 0.042], 0.009, { mat });
      addBevelBox(b, [-0.03, -0.03, 0.04], [0.03, 0.045, 0.068], 0.01, { mat });
      addBox(b, [-0.0305, -0.02, 0.046], [0.0305, 0.036, 0.061], { mat: M.glass });
      addBox(b, [-0.024, -0.0305, 0.046], [0.024, 0.0455, 0.061], { mat: M.glass });
      for (const x of [-1, 1])
        for (const y of [-0.045, 0.045]) {
          const s = b.vertexCount;
          addDrum(b, [0, 0, 0], 0.016, 0.016, 0.014, 18, { mat: M.black, chamfer: 0.003 });
          addDrum(b, [0, 0, 0.013], 0.008, 0.008, 0.002, 12, { mat: M.linen });
          lay(b, s, [x * 0.027, y, 0.016], [0, (x * Math.PI) / 2, 0]);
        }
      if (mess > 0.7) {
        lay(b, 0, [0, 0, 0], [0, Math.PI / 2, 0]);
        settle(b, 0);
      }
      break;
    }
    case 'CRAYONS':
      for (let i = 0; i < 8; i++) {
        const t = mess < 0.35 ? 0.1 : rng.range(0, TAU);
        const [x, y] = mess < 0.35 ? [(i - 3.5) * 0.013, 0] : [rng.spread(0.1), rng.spread(0.08)];
        const at = (d: number): Vec3 => [x - Math.sin(t) * d, y + Math.cos(t) * d, 0.005];
        addTube(b, [at(-0.042), at(0.033), at(0.044)], (k) => [0.005, 0.005, 0.0015][k], 8, {
          mat: BRIGHT[i % BRIGHT.length],
        });
      }
      break;
    case 'DRAWING': {
      page(b, rng, { w: 0.297, d: 0.21, over: o.over, curl: mess, text: false });
      const z = 0.0026;
      const line = (pts: Vec2[], mat: number, r = 0.0016): void =>
        addTube(
          b,
          pts.map(([x, y]): Vec3 => [x, y, z]),
          r,
          5,
          { mat },
        );
      // a house, a sun, grass and somebody with long arms
      line(
        [
          [-0.1, -0.06],
          [-0.1, 0.01],
          [-0.065, 0.045],
          [-0.03, 0.01],
          [-0.03, -0.06],
          [-0.1, -0.06],
        ],
        M.food_c,
      );
      line(
        [
          [-0.1, 0.01],
          [-0.03, 0.01],
        ],
        M.food_c,
      );
      line(arc(0.1, 0.06, 0.018, 0, TAU, 12), M.fabric_b, 0.0025);
      for (let i = 0; i < 7; i++)
        line(
          [
            [0.1 + Math.cos(i) * 0.024, 0.06 + Math.sin(i) * 0.024],
            [0.1 + Math.cos(i) * 0.036, 0.06 + Math.sin(i) * 0.036],
          ],
          M.fabric_b,
        );
      line(arc(0.03, 0.012, 0.011, 0, TAU, 10), M.book_b);
      line(
        [
          [0.03, 0.001],
          [0.03, -0.035],
          [0.018, -0.062],
        ],
        M.book_b,
      );
      line(
        [
          [0.03, -0.035],
          [0.042, -0.062],
        ],
        M.book_b,
      );
      line(
        [
          [0.002, -0.006],
          [0.03, -0.014],
          [0.058, 0.002],
        ],
        M.book_b,
      );
      line(
        Array.from({ length: 28 }, (_, i): Vec2 => [-0.135 + i * 0.01, -0.068 - (i % 2) * 0.012]),
        M.paint,
      );
      break;
    }
    case 'PAPER_CUP': {
      const s = b.vertexCount;
      const mat = BRIGHT[o.seed % BRIGHT.length];
      addTurned(
        b,
        [
          [0, 0.004],
          [0.026, 0.004],
          [0.027, 0],
          [0.037, 0.088],
          [0.039, 0.09],
          [0.037, 0.092],
          [0.0345, 0.088],
          [0.0255, 0.008],
          [0, 0.008],
        ],
        { mat },
      );
      if (mess > 0.6 && o.seed % 2) {
        lay(b, s, [0, 0, 0], [0, Math.PI / 2 + 0.11, rng.range(0, TAU)]);
        settle(b, s);
      } else addDrum(b, [0, 0, 0.03], 0.0285, 0.0285, 0.002, 20, { mat: M.food });
      break;
    }
    case 'PARTY_HAT': {
      const s = b.vertexCount;
      const [r, h] = [0.055, 0.15];
      for (let i = 0; i < 5; i++) {
        const [z0, z1] = [(h * i) / 5, (h * (i + 1)) / 5];
        addRingSurface(
          b,
          [z0, z1].map((z) =>
            Array.from({ length: 24 }, (_, k): Vec3 => {
              const q = Math.max(0.002, r * (1 - z / h));
              return [q * Math.cos((TAU * k) / 24), q * Math.sin((TAU * k) / 24), z];
            }),
          ),
          { mat: i % 2 ? M.linen : BRIGHT[o.seed % BRIGHT.length], smooth: true },
        );
      }
      ball(b, rng, [0, 0, h - 0.008], 0.016, M.fabric_b);
      if (mess > 0.4) {
        lay(b, s, [0, 0, 0], [0, Math.PI / 2 + Math.atan(r / h), 0]);
        settle(b, s);
        lay(b, s, [0, 0, 0], [0, 0, rng.range(0, TAU)]);
      }
      break;
    }
    case 'BALLOON': {
      const s = balloon(b, 0.13, BRIGHT[o.seed % BRIGHT.length]);
      lay(b, s, [0, 0, 0], [rng.range(1.9, 2.5), 0, rng.range(0, TAU)]);
      settle(b, s);
      break;
    }
    case 'BALLOONS': {
      addBevelBox(b, [-0.04, -0.04, 0], [0.04, 0.04, 0.05], 0.008, { mat: M.fabric_c });
      const n = 5;
      for (let i = 0; i < n; i++) {
        const a = (TAU * i) / n + rng.spread(0.3);
        const q = i ? rng.range(0.13, 0.2) : 0;
        const top: Vec3 = [Math.cos(a) * q, Math.sin(a) * q, 1.25 + (i % 3) * 0.17];
        addTube(b, [[0, 0, 0.05], [top[0] * 0.25, top[1] * 0.25, top[2] * 0.5], top], 0.0014, 4, {
          mat: M.linen,
        });
        const s = balloon(b, rng.range(0.115, 0.135), BRIGHT[(o.seed + i) % BRIGHT.length]);
        lay(b, s, top, [-Math.sin(a) * q * 0.9, Math.cos(a) * q * 0.9, 0]);
      }
      break;
    }
    case 'CONFETTI':
      for (let i = 0; i < 90; i++) {
        const [a, q] = [rng.range(0, TAU), 0.42 * Math.sqrt(rng.next())];
        const s = b.vertexCount;
        addBox(b, [-0.006, -0.004, 0], [0.006, 0.004, 0.0008], { mat: BRIGHT[i % BRIGHT.length] });
        lay(
          b,
          s,
          [Math.cos(a) * q, Math.sin(a) * q, 0.0005 + 0.001 * (i % 2)],
          [rng.spread(0.12), 0, rng.range(0, TAU)],
        );
      }
      settle(b, 0);
      break;
    case 'GIFT': {
      const [w, d, h] = [rng.range(0.14, 0.26), rng.range(0.12, 0.2), rng.range(0.08, 0.16)];
      const [mat, band] = [BRIGHT[o.seed % BRIGHT.length], BRIGHT[(o.seed + 2) % BRIGHT.length]];
      addBevelBox(b, [-w / 2, -d / 2, 0], [w / 2, d / 2, h], 0.003, { mat });
      addBox(b, [-0.012, -d / 2 - 0.0015, 0], [0.012, d / 2 + 0.0015, h + 0.0015], { mat: band });
      addBox(b, [-w / 2 - 0.0015, -0.012, 0], [w / 2 + 0.0015, 0.012, h + 0.0015], { mat: band });
      for (const s of [-1, 1])
        addTube(
          b,
          Array.from({ length: 11 }, (_, i): Vec3 => {
            const a = (Math.PI * 2 * i) / 10 - Math.PI / 2;
            return [
              s * (0.028 + 0.028 * Math.sin(a)),
              0.006 * s,
              h + 0.006 + 0.022 * (1 + Math.cos(a)) * Math.abs(Math.cos(a / 2 + Math.PI / 4)),
            ];
          }),
          0.006,
          6,
          { mat: band, smooth: true },
        );
      break;
    }
    case 'CAKE': {
      addTurned(
        b,
        [
          [0, 0],
          [0.16, 0],
          [0.165, 0.008],
          [0.15, 0.012],
          [0, 0.012],
        ],
        { mat: M.ceramic },
      );
      addDrum(b, [0, 0, 0.012], 0.12, 0.12, 0.05, 36, { mat: M.food_c });
      addDrum(b, [0, 0, 0.058], 0.123, 0.12, 0.016, 36, { mat: M.linen, chamfer: 0.006 });
      for (let i = 0; i < 9; i++) {
        const a = (TAU * i) / 9;
        addIcoSphere(b, [Math.cos(a) * 0.098, Math.sin(a) * 0.098, 0.082], [0.012, 0.012, 0.012], 2, {
          mat: M.food_c,
          smooth: true,
        });
      }
      for (let i = 0; i < 5; i++) {
        const a = (TAU * i) / 5 + 0.3;
        addTube(
          b,
          [
            [Math.cos(a) * 0.045, Math.sin(a) * 0.045, 0.07],
            [Math.cos(a) * 0.045, Math.sin(a) * 0.045, 0.125],
          ],
          0.004,
          7,
          { mat: BRIGHT[i % BRIGHT.length] },
        );
      }
      break;
    }
    case 'BOX_OPEN':
      carton(b, rng, rng.range(0.4, 0.5), rng.range(0.32, 0.38), rng.range(0.3, 0.36), true);
      break;
    case 'BOX_TAPED': {
      const [w, d] = [rng.range(0.42, 0.54), rng.range(0.34, 0.42)];
      let z = 0;
      const n = o.seed % 3 === 0 ? 1 : rng.int(2, 3);
      for (let i = 0; i < n; i++) {
        const s = b.vertexCount;
        const k = 1 - 0.13 * i;
        const h = rng.range(0.26, 0.38) * k;
        b.tint(1);
        carton(b, rng, w * k, d * k, h, false);
        b.paint(s, () => 1 - 0.05 * i);
        lay(
          b,
          s,
          [rng.spread(0.015 + 0.03 * mess), rng.spread(0.015 + 0.03 * mess), z],
          [0, 0, rng.spread(0.05 + 0.25 * mess)],
        );
        z += h;
      }
      break;
    }
    case 'BOTTLES': {
      const n = rng.int(3, 5);
      for (let i = 0; i < n; i++) {
        const s = bottle(b, rng.range(0.24, 0.31));
        const a = (TAU * i) / n + rng.spread(0.3);
        if (i === 0 && mess > 0.4) {
          lay(b, s, [0, 0, 0], [0, Math.PI / 2, 0]);
          settle(b, s);
          lay(b, s, [0.09, -0.16, 0], [0, 0, rng.range(-0.5, 0.5)]);
        } else lay(b, s, [Math.cos(a) * 0.085, Math.sin(a) * 0.08, 0], [0, 0, a]);
      }
      break;
    }
    case 'FOOD_CARTON': {
      addBevelBox(b, [-0.16, -0.16, 0], [0.16, 0.16, 0.035], 0.004, { mat: M.cork });
      if (mess > 0.3) {
        b.tint(0.45);
        addBox(b, [-0.15, -0.15, 0.0345], [0.15, 0.15, 0.0352], { mat: M.cork });
        b.tint(1);
        const s = b.vertexCount;
        addBox(b, [-0.16, 0, 0], [0.16, 0.32, 0.005], { mat: M.cork });
        lay(b, s, [0, 0.16, 0.035], [1.95, 0, 0]);
        const w = b.vertexCount;
        addPanel(
          b,
          [
            [0, 0],
            [0.13, 0.045],
            [0.13, -0.045],
          ],
          0,
          0.012,
          { mat: M.food },
        );
        lay(b, w, [0, 0, 0], [-Math.PI / 2, 0, 0]);
        settle(b, w, 0.036);
        lay(b, w, [-0.05, -0.03, 0], [0, 0, 0.6]);
        crumbs(b, rng, 14, 0.12, 0.036);
      }
      break;
    }
  }
  // its middle is the middle of its room; a sheet at an edge keeps its place at it
  if (!o.over) {
    const [lo, hi] = [
      [Infinity, Infinity],
      [-Infinity, -Infinity],
    ];
    for (let i = 0; i < b.vertexCount; i++)
      for (const k of [0, 1]) {
        const v = b.position(i)[k];
        lo[k] = Math.min(lo[k], v);
        hi[k] = Math.max(hi[k], v);
      }
    lay(b, 0, [-(lo[0] + hi[0]) / 2, -(lo[1] + hi[1]) / 2, 0], [0, 0, 0]);
  }
  return b;
}

/** A sheet thrown over something `width` × `depth` × `height`, higher at the back by `back`. */
function buildDustSheet(o: {
  width: number;
  depth: number;
  height: number;
  back: number;
  rise: number;
  seed: number;
}): Shape {
  const b = new Shape();
  const { width: w, depth: d, height: h, back } = o;
  const noise = new GradientNoise(o.seed * 7 + 1);
  const r = Math.min(0.07, w * 0.12, d * 0.12);
  // what lies under it: the top, and what rises at the back
  const top = (y: number): number => {
    return h - back + back * smoothstep(o.rise - 0.17, o.rise - 0.01, y / d);
  };
  const rings: Vec3[][] = [];
  const n = 72;
  // the outline of the thing, its corners rounded, walked round
  const at = (i: number): { p: Vec2; n: Vec2; corner: number; s: number } => {
    const a = (TAU * i) / n;
    const [c, s] = [Math.cos(a), Math.sin(a)];
    // nearly a rectangle: corners of the wood stay under it
    const k = 20;
    const q = (Math.abs(c) ** k + Math.abs(s) ** k) ** (-1 / k);
    const p: Vec2 = [(c * q * w) / 2, (s * q * d) / 2];
    const normal = [Math.abs(c) ** (k - 1) * Math.sign(c), Math.abs(s) ** (k - 1) * Math.sign(s)];
    const l = Math.hypot(...normal) || 1;
    return { p, n: [normal[0] / l, normal[1] / l], corner: Math.min(1, 2.6 * Math.abs(c * s)) ** 2, s: a };
  };
  const falls = 9;
  for (let j = 0; j <= falls; j++) {
    const t = j / falls;
    rings.push(
      Array.from({ length: n }, (_, i): Vec3 => {
        const e = at(i);
        const z0 = top(e.p[1]) - r * 0.15;
        // folds open towards the floor, and stand out most at the corners
        const fold =
          Math.sin(e.s * 17 + 2.2 * noise.noise3(Math.cos(e.s) * 2, Math.sin(e.s) * 2, 1)) * 0.5 +
          Math.sin(e.s * 31 + o.seed) * 0.22 +
          e.corner * 1.1;
        const out = 0.014 + t ** 1.25 * (0.035 + 0.05 * Math.max(-0.5, fold)) + 0.05 * t ** 6;
        const hem = 0.012 + 0.03 * Math.max(0, noise.noise3(Math.cos(e.s) * 3, Math.sin(e.s) * 3, 7));
        return [
          e.p[0] + e.n[0] * out,
          e.p[1] + e.n[1] * out,
          Math.max(0.004, z0 + (hem * (h > 1.3 ? 4 : 1) - z0) * t),
        ];
      }),
    );
  }
  rings.reverse();
  // over the edge and on to the middle, in low waves over what it lies on
  for (const f of [0.985, 0.92, 0.82, 0.7, 0.57, 0.43, 0.28, 0.12])
    rings.push(
      Array.from({ length: n }, (_, i): Vec3 => {
        const { p } = at(i);
        const [x, y] = [p[0] * f, p[1] * f];
        const wave =
          0.014 * noise.noise3(x * 5, y * 5, 2) +
          0.008 * Math.sin(x * 14 + 4 * noise.noise3(x * 2, y * 2, 3));
        return [x, y, top(y) + Math.max(-0.008, wave) - (f > 0.95 ? 0.004 : 0)];
      }),
    );
  rings.push([[0, 0, top(0)]]);
  addRingSurface(b, rings, { mat: 0, smooth: true });
  b.paint(0, (p) => {
    const e = Math.hypot(p[0] / (w / 2), p[1] / (d / 2));
    return e < 0.99 ? 1 : 0.84 + 0.16 * smoothstep(0, h * 0.5, p[2]);
  });
  return b;
}

export const CLUTTER_PROPS: readonly SetPropDef[] = [
  prop({
    id: 'clutter',
    name: 'What People Leave',
    category: 'THINGS',
    description:
      'Dishes after a meal, papers, clothes, shoes, cables, tools, toys, what is left of a party, boxes, empty bottles',
    params: {
      item: choice(CLUTTER, 'DISH_STACK', 'Which'),
      mess: share(0.5, '0 neat … 1 as it fell: a stack leans, a glass lies, one shoe is on its side'),
      over: metres(0, 0.2, 0, 'PAPER, DRAWING: how far it hangs over the edge it lies at, towards −Y'),
      seed: seed(),
    },
    slots: SLOTS,
    crease: 0.9,
    build: buildClutter,
  }),
  prop({
    id: 'dust_sheet',
    name: 'Dust Sheet',
    category: 'FURNITURE',
    description: 'A white sheet over furniture nobody uses, down to the floor in folds',
    params: {
      width: metres(0.3, 4, 1.6, 'Width of what is under it'),
      depth: metres(0.3, 4, 0.9, 'Depth'),
      height: metres(0.2, 3, 0.9, 'Height'),
      back: metres(0, 1.5, 0, 'How much higher its back is than its front'),
      rise: z
        .number()
        .min(-0.5)
        .max(0.5)
        .default(0.15)
        .describe('Where its back begins: -0.5 at the front … 0.5 at the back'),
      seed: seed(),
    },
    slots: ['linen'],
    crease: 2.5,
    build: buildDustSheet,
  }),
];
