import type { Vec2, Vec3 } from '../../math/types';
import {
  addIcoSphere,
  addLathe,
  addRingSurface,
  addTube,
  clampNum,
  smoothstep,
} from '../../generate/builder';
import { GradientNoise } from '../../generate/noise';
import { Rng } from '../../generate/random';
import { Shape, addBevelBox, addDrum, addPanel, arc, offset } from '../shape';
import { choice, count, flag, metres, prop, seed, share, type SetPropDef } from './define';
import { box, tipX, tipY } from './street';

const TAU = Math.PI * 2;

/*
 * Things of the country: bridges, fences, a windmill, hay, boats and landing stages, beehives.
 */

/** Slots: plank, timber, snow. A footbridge along X, its deck at z = 0 where it meets the banks. */
export function buildFootbridge(o: {
  length: number;
  width: number;
  age: number;
  snow: number;
  seed: number;
}): Shape {
  const rng = new Rng(o.seed, 0x6662);
  const b = new Shape();
  const L = o.length / 2;
  const w = o.width / 2;
  const arch = 0.05 * o.length;
  const z = (x: number) => arch * (1 - (x / L) ** 2);
  for (const s of [-1, 1]) {
    const path: Vec3[] = [];
    for (let i = 0; i <= 8; i++) {
      const x = -L - 0.15 + ((2 * L + 0.3) * i) / 8;
      path.push([x, s * (w - 0.14), z(x) - 0.17]);
    }
    b.tint(0.72);
    addTube(b, path, 0.105, 8, { mat: 1, smooth: true });
  }
  const n = Math.round(o.length / 0.2);
  for (let i = 0; i < n; i++) {
    const x = -L + (o.length * (i + 0.5)) / n;
    b.tint(rng.range(0.72, 1));
    const start = b.vertexCount;
    const slack = 0.04 * o.age;
    addBevelBox(
      b,
      [-0.088, -w - rng.range(0, slack + 0.03), -0.06],
      [0.088, w + rng.range(0, slack + 0.03), rng.range(-0.006, 0.008)],
      0.01,
      { mat: 0 },
    );
    b.place(start, [x, 0, z(x) + 0.0], rng.spread(0.04 * o.age));
  }
  const posts = Math.max(2, Math.round(o.length / 1.3)) + 1;
  for (const s of [-1, 1]) {
    const tops: Vec3[] = [];
    for (let i = 0; i < posts; i++) {
      const x = -L + 0.08 + ((o.length - 0.16) * i) / (posts - 1);
      const lean = rng.spread(0.04 * o.age);
      const top: Vec3 = [x + lean, s * (w - 0.03) + lean, z(x) + 0.9];
      b.tint(rng.range(0.8, 1));
      addTube(b, [[x, s * (w - 0.03), z(x) - 0.28], top], 0.052, 7, { mat: 1, smooth: true });
      tops.push([top[0], top[1], top[2] - 0.08]);
    }
    for (let i = 0; i + 1 < tops.length; i++) {
      b.tint(rng.range(0.85, 1));
      addTube(b, [tops[i], tops[i + 1]], 0.036, 6, { mat: 1, smooth: true });
      const low: Vec3 = [tops[i][0], tops[i][1], tops[i][2] - 0.4];
      addTube(b, [low, [tops[i + 1][0], tops[i + 1][1], tops[i + 1][2] - 0.4]], 0.026, 6, {
        mat: 1,
        smooth: true,
      });
    }
  }
  b.tint(1);
  if (o.snow > 0)
    for (let i = 0; i < n; i += 2) {
      const x = -L + (o.length * (i + 0.5)) / n;
      for (const s of [-1, 1])
        addBevelBox(
          b,
          [x - 0.2, s > 0 ? w - 0.34 : -w, z(x)],
          [x + 0.2, s > 0 ? w : -w + 0.34, z(x) + 0.05 + 0.05 * o.snow],
          0.03,
          { mat: 2 },
        );
    }
  return b;
}

/** Slots: timber, plank. A rail fence along X: posts and two or three rails. */
export function buildRailFence(o: {
  length: number;
  height: number;
  rails: number;
  age: number;
  gap: number;
  seed: number;
}): Shape {
  const rng = new Rng(o.seed, 0x7266);
  const b = new Shape();
  const n = Math.max(1, Math.round(o.length / 2));
  const step = o.length / n;
  const r = 0.055;
  const lean = Array.from(
    { length: n + 1 },
    () => [rng.spread(0.06 * o.age), rng.spread(0.09 * o.age)] as const,
  );
  for (let i = 0; i <= n; i++) {
    const x = -o.length / 2 + i * step;
    b.tint(rng.range(0.78, 1));
    const start = b.vertexCount;
    const h = o.height * rng.range(1.06, 1.14);
    addTube(
      b,
      [
        [x, 0, -0.35],
        [x + lean[i][0], lean[i][1], h],
      ],
      (q) => r * (q ? 0.92 : 1.05),
      7,
      { mat: 0, smooth: true },
    );
    b.ground(start, 0.65, 0, 0.35);
  }
  const lost = rng.int(0, Math.max(0, n * o.rails - 1));
  for (let i = 0; i < n; i++)
    for (let k = 0; k < o.rails; k++) {
      if (rng.chance(o.gap * 0.5) || (o.gap > 0 && i * o.rails + k === lost)) continue;
      const z = o.height * (0.36 + (0.58 * k) / Math.max(1, o.rails - 1));
      const x0 = -o.length / 2 + i * step;
      const d = rng.chance(o.gap * 0.5) ? -o.height * 0.3 : 0;
      b.tint(rng.range(0.76, 1));
      const y = -r * 0.9;
      addTube(
        b,
        [
          [x0 - 0.12, y + lean[i][1] * 0.8, z + rng.spread(0.03)],
          [x0 + step / 2, y + rng.spread(0.015), z + d / 2 - 0.012],
          [x0 + step + 0.12, y + lean[i + 1][1] * 0.8, z + d + rng.spread(0.03)],
        ],
        0.037,
        6,
        { mat: 1, smooth: true },
      );
    }
  b.tint(1);
  return b;
}

/** Slots: stone, stone_b, moss, snow. An arched stone bridge along X; its deck is at z = 0 at both ends. */
export function buildStoneBridge(o: {
  length: number;
  width: number;
  span: number;
  rise: number;
  depth: number;
  age: number;
  snow: number;
  seed: number;
}): Shape {
  const b = new Shape();
  const rng = new Rng(o.seed, 0x7362);
  const L = o.length / 2;
  const w = o.width / 2;
  const a = Math.min(o.span / 2, L - 0.6);
  const deck = (x: number): number => o.rise * Math.max(0, 1 - (x / L) ** 2) ** 1.4;
  const crown = deck(0) - 0.42;
  const foot = -o.depth;
  const under = (x: number): number =>
    Math.abs(x) >= a ? foot : foot + (crown - foot) * Math.sqrt(1 - (x / a) ** 2);
  // the faces: stones of their own shade, laid in courses between the arch and the deck
  const n = Math.max(10, Math.round(o.length / 0.5));
  const xs: number[] = [];
  for (let i = 0; i <= n; i++) xs.push(-L + (o.length * i) / n);
  const quad = (v: Vec3[], mat: number, shade: number): void => {
    b.tint(shade);
    b.face(
      v.map((p) => b.vert(p)),
      mat,
      false,
    );
  };
  for (const s of [-1, 1]) {
    const y = s * w;
    const flip = (v: Vec3[]): Vec3[] => (s < 0 ? v : v.reverse());
    for (let i = 0; i < n; i++) {
      const [x0, x1] = [xs[i], xs[i + 1]];
      const row = 0.3;
      const lo = Math.min(under(x0), under(x1));
      for (let k = Math.floor(lo / row); k * row < Math.max(deck(x0), deck(x1)); k++) {
        const at = (x: number, z: number): Vec3 => [x, y, clampNum(z, under(x), deck(x))];
        const v = [at(x0, k * row), at(x1, k * row), at(x1, (k + 1) * row), at(x0, (k + 1) * row)];
        if (v[2][2] - v[1][2] < 0.004 && v[3][2] - v[0][2] < 0.004) continue;
        const low = smoothstep(foot, foot + 1.2, k * row);
        quad(flip(v), rng.chance(0.22) ? 1 : 0, rng.range(0.72, 1) * (0.72 + 0.28 * low));
      }
    }
    // the ring of the arch
    const m = Math.max(9, Math.round((Math.PI * a) / 0.42));
    for (let i = 0; i < m; i++) {
      const P = (t: number, out: number): Vec2 => [
        -Math.cos(t) * (a + out),
        foot + Math.sin(t) * (crown - foot + out * 0.85),
      ];
      const [t0, t1] = [(Math.PI * i) / m + 0.012, (Math.PI * (i + 1)) / m - 0.012];
      const r = i === (m - 1) / 2 ? 0.46 : 0.36;
      b.tint(rng.range(0.82, 1));
      addPanel(
        b,
        [P(t0, 0), P(t0, r), P(t1, r), P(t1, 0)].reverse(),
        s < 0 ? y - 0.05 : y - 0.02,
        s < 0 ? y + 0.02 : y + 0.05,
        { mat: 0 },
      );
    }
    // the parapet with its coping
    const c = Math.max(4, Math.round(o.length / 0.75));
    for (let i = 0; i < c; i++) {
      const [x0, x1] = [-L + (o.length * i) / c, -L + (o.length * (i + 1)) / c];
      const wall = b.vertexCount;
      b.tint(rng.range(0.76, 1));
      addBevelBox(b, [x0 + 0.004, y - 0.15, -0.12], [x1 - 0.004, y + 0.15, 0.66], 0.02, {
        mat: rng.chance(0.2) ? 1 : 0,
      });
      b.tint(rng.range(0.86, 1));
      addBevelBox(b, [x0 + 0.004, y - 0.2, 0.66], [x1 - 0.004, y + 0.2, 0.8], 0.035, { mat: 0 });
      if (o.snow > 0) {
        b.tint(1);
        addBevelBox(b, [x0 - 0.01, y - 0.2, 0.79], [x1 + 0.01, y + 0.2, 0.82 + 0.1 * o.snow], 0.04, {
          mat: 3,
        });
      } else if (rng.chance(0.35 * o.age)) {
        b.tint(rng.range(0.75, 1));
        addBevelBox(
          b,
          [x0 + 0.05, y - 0.19, 0.795],
          [x0 + 0.05 + (x1 - x0) * rng.range(0.4, 0.85), y + 0.19, 0.825],
          0.02,
          { mat: 2 },
        );
      }
      for (let v = wall; v < b.vertexCount; v++) b.positions[v * 3 + 2] += deck(b.positions[v * 3]);
    }
  }
  // the way over it, and the vault under it
  const across = Math.max(4, Math.round(o.width / 0.42));
  const steps = Math.round(o.length / 0.42);
  for (let i = 0; i < steps; i++)
    for (let k = 0; k < across; k++) {
      const [x0, x1] = [-L + (o.length * i) / steps, -L + (o.length * (i + 1)) / steps];
      const [y0, y1] = [-w + (o.width * k) / across, -w + (o.width * (k + 1)) / across];
      quad(
        [
          [x0, y0, deck(x0)],
          [x1, y0, deck(x1)],
          [x1, y1, deck(x1)],
          [x0, y1, deck(x0)],
        ],
        o.snow > 0.3 && Math.abs((y0 + y1) / 2) > w * 0.35 ? 3 : 0,
        rng.range(0.66, 0.92),
      );
    }
  for (let i = 0; i < 18; i++) {
    const [x0, x1] = [-a * Math.cos((Math.PI * i) / 18), -a * Math.cos((Math.PI * (i + 1)) / 18)];
    quad(
      [
        [x0, w, under(x0)],
        [x1, w, under(x1)],
        [x1, -w, under(x1)],
        [x0, -w, under(x0)],
      ],
      1,
      0.6,
    );
  }
  b.tint(1);
  return b;
}

/** Slots: plaster, stone, shingle, timber, door, trim, glass, pane, snow. The tower of a windmill with its cap; the sails are a thing of their own. */
export function buildWindmill(o: {
  height: number;
  radius: number;
  lit: boolean;
  snow: number;
  seed: number;
}): Shape {
  const b = new Shape();
  const rng = new Rng(o.seed, 0x776d);
  const n = 16;
  const R = o.radius;
  const H = o.height;
  const base = Math.min(1.5, H * 0.18);
  const r = (z: number): number => R * (1 - 0.36 * (z / H)) + 0.12 * R * Math.max(0, 1 - z / (H * 0.35)) ** 2;
  // courses of the foot
  for (let k = 0; k < 4; k++) {
    const [z0, z1] = [(base * k) / 4 - (k ? 0 : 0.5), (base * (k + 1)) / 4];
    const m = 13;
    for (let i = 0; i < m; i++) {
      const [a0, a1] = [(TAU * (i + (k & 1) * 0.5)) / m + 0.012, (TAU * (i + 1 + (k & 1) * 0.5)) / m - 0.012];
      b.tint(rng.range(0.74, 1));
      const P = (q: number, z: number, out: number): Vec3 => [
        Math.cos(q) * (r(Math.max(0, z)) + out),
        Math.sin(q) * (r(Math.max(0, z)) + out),
        z,
      ];
      const mid = (a0 + a1) / 2;
      for (const [u, v] of [
        [a0, mid],
        [mid, a1],
      ])
        b.face(
          [P(u, z0, 0.13), P(v, z0, 0.13), P(v, z1 - 0.02, 0.11), P(u, z1 - 0.02, 0.11)].map((p) =>
            b.vert(p),
          ),
          1,
          false,
        );
      if (k === 3)
        for (const [u, v] of [
          [a0, mid],
          [mid, a1],
        ])
          b.face(
            [
              P(u, z1 - 0.02, 0.11),
              P(v, z1 - 0.02, 0.11),
              P(v, z1 + 0.03, -0.06),
              P(u, z1 + 0.03, -0.06),
            ].map((p) => b.vert(p)),
            1,
            false,
          );
    }
  }
  const rows: Vec3[][] = [];
  const zs = [0, 0.12, 0.26, 0.42, 0.6, 0.8, 1].map((t) => base * 0.5 + (H - base * 0.5) * t);
  for (const z of zs)
    rows.push(
      Array.from({ length: n * 2 }, (_, i): Vec3 => [
        Math.cos((TAU * i) / (n * 2)) * r(z),
        Math.sin((TAU * i) / (n * 2)) * r(z),
        z,
      ]),
    );
  const wall = b.vertexCount;
  b.tint(1);
  addRingSurface(b, rows, { mat: 0, smooth: true, capEnd: true });
  const noise = new GradientNoise(o.seed + 77);
  b.paint(wall, (p) =>
    clampNum(
      0.9 +
        0.12 * noise.noise3(p[0] * 0.9, p[1] * 0.9, p[2] * 0.4) -
        0.14 * smoothstep(base + 1.6, base, p[2]) -
        0.16 * smoothstep(H - 0.7, H, p[2]),
      0,
      1,
    ),
  );
  /** Something on the wall at an angle from the front, at a height. */
  const onWall = (from: number, a: number, z: number): void => {
    const lean = Math.atan2(r(z) - r(z + 1), 1);
    tipX(b, from, -lean, [0, 0, 0]);
    b.place(from, [Math.sin(a) * r(z), -Math.cos(a) * r(z), z], a);
  };
  // the door under a small roof, windows above each other as the stairs go round
  let s = b.vertexCount;
  b.tint(0.96);
  addPanel(
    b,
    [[-0.62, 0], [0.62, 0], [0.62, 1.75], ...arc(0, 1.75, 0.62, 0.2, Math.PI - 0.2, 7, 0.5), [-0.62, 1.75]],
    -0.2,
    0.3,
    { mat: 5 },
  );
  b.tint(1);
  addPanel(
    b,
    [
      [-0.47, 0.02],
      [0.47, 0.02],
      [0.47, 1.72],
      ...arc(0, 1.72, 0.47, 0.2, Math.PI - 0.2, 7, 0.4),
      [-0.47, 1.72],
    ],
    -0.235,
    -0.15,
    { mat: 4 },
  );
  for (const x of [-0.24, 0, 0.24]) box(b, [x - 0.008, -0.243, 0.05], [x + 0.008, -0.23, 1.9], 3, 0.6);
  addDrum(b, [0.34, -0.27, 0.98], 0.03, 0.03, 0.05, 8, { mat: 3 });
  b.tint(0.9);
  addBevelBox(b, [-0.8, -0.85, -0.42], [0.8, 0.1, 0.0], 0.04, { mat: 1 });
  addBevelBox(b, [-0.95, -1.2, -0.6], [0.95, -0.8, -0.2], 0.04, { mat: 1 });
  onWall(s, 0, 0.32);
  for (const [a, t] of [
    [0.15, 0.5],
    [-0.75, 0.4],
    [1.0, 0.62],
    [-0.1, 0.78],
    [2.6, 0.45],
    [-2.3, 0.6],
  ]) {
    s = b.vertexCount;
    b.tint(1);
    for (const [x0, x1, z0, z1] of [
      [-0.36, 0.36, -0.09, 0],
      [-0.32, 0.32, 0.72, 0.8],
      [-0.32, -0.25, 0, 0.72],
      [0.25, 0.32, 0, 0.72],
      [-0.02, 0.02, 0, 0.72],
      [-0.25, 0.25, 0.35, 0.385],
    ])
      addBevelBox(b, [x0, -0.09, z0], [x1, 0.1, z1], 0.01, { mat: 5 });
    b.tint(0.9);
    box(b, [-0.26, -0.03, 0], [0.26, 0.1, 0.72], o.lit ? 7 : 6);
    onWall(s, a, H * t);
  }
  // the gallery's beams under the cap, and the cap: shingles in rows, like a boat turned over
  b.tint(0.85);
  addLathe(
    b,
    [
      [r(H) - 0.1, H - 0.12],
      [r(H) + 0.24, H - 0.04],
      [r(H) + 0.24, H + 0.1],
      [r(H) - 0.1, H + 0.12],
    ],
    n * 2,
    { mat: 3 },
  );
  const cap = R * 1.12;
  const cr = r(H) + 0.18;
  const steps = 9;
  const profile = (t: number): Vec2 => [
    cr * Math.cos((t * Math.PI) / 2) ** 0.72 * (1 + 0.05 * Math.sin(t * Math.PI)),
    H + 0.08 + cap * Math.sin((t * Math.PI) / 2) ** 1.05,
  ];
  for (let k = 0; k < steps; k++) {
    const [r0, z0] = profile(k / steps);
    const [r1, z1] = profile((k + 1) / steps);
    const m = n * 2;
    for (let i = 0; i < m; i++) {
      const [a0, a1] = [(TAU * (i + (k & 1) * 0.5)) / m, (TAU * (i + 1 + (k & 1) * 0.5)) / m];
      const P = (q: number, rr: number, z: number): Vec3 => [Math.cos(q) * rr, Math.sin(q) * rr * 1.12, z];
      const snowy = o.snow > 0 && k >= 2 && rng.chance(o.snow);
      const shade = snowy ? rng.range(0.92, 1) : rng.range(0.72, 1);
      b.tint(shade * 0.82);
      const v0 = [b.vert(P(a0, r0 + 0.045, z0 - 0.03)), b.vert(P(a1, r0 + 0.045, z0 - 0.03))];
      b.tint(shade);
      if (r1 > 0.02)
        b.face([v0[0], v0[1], b.vert(P(a1, r1, z1)), b.vert(P(a0, r1, z1))], snowy ? 8 : 2, false);
      else b.face([v0[0], v0[1], b.vert([0, 0, z1])], snowy ? 8 : 2, false);
    }
  }
  addTube(
    b,
    [
      [0, 0, H + cap],
      [0, 0, H + cap + 0.45],
    ],
    0.035,
    6,
    { mat: 3 },
  );
  // the shaft that carries the sails
  b.tint(0.9);
  s = b.vertexCount;
  addDrum(b, [0, 0, 0], 0.2, 0.17, cr + 0.72, 10, { mat: 3 });
  tipX(b, s, Math.PI / 2, [0, 0, H + cap * 0.42]);
  addBevelBox(b, [-0.42, -cr - 0.24, H + cap * 0.05], [0.42, -cr + 0.35, H + cap * 0.72], 0.05, { mat: 3 });
  b.tint(1);
  return b;
}

/** Where the hub of a windmill's sails sits: its height and its distance in front of the tower's middle. */
export function windmillHub(o: { height: number; radius: number }): { z: number; out: number } {
  return { z: o.height + o.radius * 1.12 * 0.42, out: o.radius * 0.64 + 0.18 + 0.72 };
}

/** Slots: timber, plank, cloth_b, iron. Four sails about the hub at the origin, in the plane of X and Z: they turn about Y. */
export function buildSails(o: { length: number; cloth: number; seed: number }): Shape {
  const b = new Shape();
  const rng = new Rng(o.seed, 0x7361);
  const L = o.length;
  for (let k = 0; k < 4; k++) {
    const s = b.vertexCount;
    b.tint(0.85);
    addBevelBox(b, [-0.075, -0.09, 0], [0.075, 0.09, L], 0.015, { mat: 0 });
    const w = L * 0.24;
    const z0 = L * 0.2;
    const rows = Math.round((L - z0) / 0.34);
    const depth = (z: number, x: number): number => -0.1 - x * (0.34 - 0.24 * ((z - z0) / (L - z0)));
    for (let i = 0; i <= rows; i++) {
      const z = z0 + ((L - z0 - 0.06) * i) / rows;
      b.tint(rng.range(0.8, 1));
      addTube(
        b,
        [
          [-w * 0.3, depth(z, -w * 0.3), z],
          [w, depth(z, w), z],
        ],
        0.022,
        4,
        { mat: 1 },
      );
    }
    for (const x of [-w * 0.3, w * 0.5, w])
      addTube(
        b,
        [
          [x, depth(z0, x), z0],
          [x, depth(L - 0.06, x), L - 0.06],
        ],
        0.024,
        4,
        { mat: 1 },
      );
    if (o.cloth > 0) {
      const top = L - 0.08;
      const low = top - (top - z0) * o.cloth;
      const [nx, nz] = [3, 8];
      const grid: number[][] = [];
      for (let j = 0; j <= nz; j++) {
        const z = low + ((top - low) * j) / nz;
        const row: number[] = [];
        for (let i = 0; i <= nx; i++) {
          const x = 0.05 + ((w - 0.05) * i) / nx;
          b.tint(0.86 + 0.14 * Math.sin((Math.PI * i) / nx));
          row.push(
            b.vert([
              x,
              depth(z, x) - 0.045 - 0.07 * Math.sin((Math.PI * i) / nx) * Math.sin((Math.PI * j) / nz),
              z,
            ]),
          );
        }
        grid.push(row);
      }
      for (let j = 0; j < nz; j++)
        for (let i = 0; i < nx; i++)
          b.face([grid[j][i], grid[j][i + 1], grid[j + 1][i + 1], grid[j + 1][i]], 2, true);
    }
    tipY(b, s, (k * Math.PI) / 2, [0, 0, 0]);
  }
  b.tint(1);
  const s = b.vertexCount;
  addDrum(b, [0, 0, -0.14], 0.22, 0.19, 0.4, 10, { mat: 3, chamfer: 0.04 });
  tipX(b, s, Math.PI / 2, [0, 0, 0]);
  return b;
}

/** Slots: seed, timber. Hay: a roll, a bound block or a stack about a pole. */
export function buildHay(o: { form: 'ROLL' | 'BLOCK' | 'STACK'; size: number; seed: number }): Shape {
  const b = new Shape();
  const rng = new Rng(o.seed, 0x6861);
  const straw = (at: Vec3, out: Vec3, l: number): void => {
    const side = rng.spread(1);
    b.tint(rng.range(0.7, 1));
    const e: Vec3 = [
      at[0] + out[0] * l + side * 0.1 * l,
      at[1] + out[1] * l,
      at[2] + out[2] * l - 0.03 * rng.next(),
    ];
    b.face(
      [b.vert([at[0] - 0.008, at[1], at[2]]), b.vert([at[0] + 0.008, at[1], at[2] + 0.004]), b.vert(e)],
      0,
      false,
    );
  };
  if (o.form === 'STACK') {
    const [r, h] = [o.size / 2, o.size * 0.98];
    const rings: Vec3[][] = [];
    const noise = new GradientNoise(o.seed);
    for (let j = 0; j <= 9; j++) {
      const t = j / 9;
      const q = r * (t < 0.2 ? 0.9 + 0.5 * t : 1 - ((t - 0.2) / 0.8) ** 2 * 0.93);
      rings.push(
        Array.from({ length: 18 }, (_, i): Vec3 => {
          const a = (TAU * i) / 18;
          const k = q * (1 + 0.09 * noise.noise3(Math.cos(a) * 2, Math.sin(a) * 2, t * 4));
          return [Math.cos(a) * k, Math.sin(a) * k, h * t];
        }),
      );
    }
    const s = b.vertexCount;
    b.tint(1);
    addRingSurface(b, rings, { mat: 0, smooth: false, capEnd: true });
    b.paint(s, (p) => (0.7 + 0.3 * smoothstep(0, h * 0.5, p[2])) * rng.range(0.88, 1));
    for (let i = 0; i < 90; i++) {
      const p = b.position(s + rng.int(18, 170));
      const l = Math.hypot(p[0], p[1]) || 1;
      straw(p, [(p[0] / l) * 0.7, (p[1] / l) * 0.7, -0.5], rng.range(0.12, 0.3));
    }
    b.tint(0.9);
    addTube(
      b,
      [
        [0, 0, h * 0.8],
        [0.02, 0, h * 1.16],
      ],
      0.035,
      6,
      { mat: 1 },
    );
    return b;
  }
  if (o.form === 'BLOCK') {
    const [x, y, z] = [o.size / 2, o.size * 0.24, o.size * 0.36];
    b.tint(0.92);
    addBevelBox(b, [-x, -y, 0], [x, y, z], 0.03, { mat: 0 });
    for (const q of [-x * 0.4, x * 0.4])
      addBevelBox(b, [q - 0.012, -y - 0.008, -0.002], [q + 0.012, y + 0.008, z + 0.008], 0.004, { mat: 1 });
    for (let i = 0; i < 40; i++) {
      const s = rng.chance(0.5) ? 1 : -1;
      straw([rng.spread(x * 0.95), s * y, rng.range(0.05, z)], [0, s, 0.2], rng.range(0.05, 0.12));
    }
    return b;
  }
  const r = o.size / 2;
  const w = o.size * 0.46;
  const s = b.vertexCount;
  const n = 26;
  // the round side in bands, the ends as a spiral of layers
  const bands = 7;
  for (let k = 0; k < bands; k++)
    for (let i = 0; i < n; i++) {
      const P = (a: number, z: number): Vec3 => [
        Math.cos((TAU * a) / n) * r * (1 + 0.008 * Math.sin(a * 2.4 + k * 1.7)),
        Math.sin((TAU * a) / n) * r,
        z,
      ];
      const [z0, z1] = [-w + (2 * w * k) / bands, -w + (2 * w * (k + 1)) / bands];
      b.tint(rng.range(0.74, 1));
      b.face(
        [P(i, z0), P(i + 1, z0), P(i + 1, z1), P(i, z1)].map((p) => b.vert(p)),
        0,
        false,
      );
    }
  const layers = 6;
  for (const e of [-1, 1])
    for (let k = 0; k < layers; k++)
      for (let i = 0; i < n; i++) {
        const spiral = (q: number): number => (q % n) / n;
        const R = (q: number, layer: number): number =>
          r * clampNum((layer + spiral(q === n ? n - 0.001 : q)) / (layers - 0.0), 0, 1);
        const P = (q: number, l: number): Vec3 => [
          Math.cos((TAU * q) / n) * (l >= layers ? r : R(q, l)),
          Math.sin((TAU * q) / n) * (l >= layers ? r : R(q, l)),
          e * w,
        ];
        const v =
          k === 0
            ? [[0, 0, e * w] as Vec3, P(i, 1), P(i + 1, 1)]
            : [P(i, k), P(i, k + 1), P(i + 1, k + 1), P(i + 1, k)];
        b.tint((k & 1 ? 0.66 : 0.92) * rng.range(0.9, 1));
        const pts = v.map((p) => b.vert(p));
        b.face(e > 0 ? pts : pts.reverse(), 0, false);
      }
  tipY(b, s, Math.PI / 2, [0, 0, r * 0.985]);
  for (let i = 0; i < 36; i++) {
    const a = rng.range(0, TAU);
    straw(
      [rng.spread(w), Math.cos(a) * r, r + Math.sin(a) * r],
      [0, Math.cos(a), Math.sin(a)],
      rng.range(0.06, 0.16),
    );
  }
  return b;
}

/** Slots: paint, wood, plank, iron. A rowing boat along Y, its bow to −Y; the keel lies at z = 0. */
export function buildBoat(o: { length: number; oars: boolean; seed: number }): Shape {
  const b = new Shape();
  const rng = new Rng(o.seed, 0x6274);
  const L = o.length / 2;
  const n = 12;
  const half = o.length * 0.19;
  const sec = (i: number, inset: number): Vec3[] => {
    const t = i / n; // 0 the bow, 1 the stern
    const y = -L + o.length * t;
    const w =
      half * Math.sin(Math.PI * Math.min(1, 0.045 + t * 0.62)) ** 0.75 * (1 - 0.1 * smoothstep(0.8, 1, t)) -
      inset;
    const top = 0.52 + 0.24 * (1 - t) ** 3 + 0.08 * smoothstep(0.75, 1, t);
    const keel = 0.02 + 0.3 * Math.max(0, 1 - t / 0.16) ** 2 + inset;
    const out: Vec3[] = [];
    for (let k = -5; k <= 5; k++) {
      const u = Math.abs(k) / 5;
      const x = Math.sign(k) * Math.max(0.012, w) * u ** 0.62;
      out.push([x, y - (1 - t) ** 6 * 0.18 * u, keel + (top - keel) * u ** 2.1]);
    }
    return out;
  };
  for (const inset of [0, 0.028]) {
    const rows = Array.from({ length: n + 1 }, (_, i) => sec(i, inset));
    for (let i = 0; i < n; i++)
      for (let k = 0; k < 10; k++) {
        const v = [rows[i][k], rows[i][k + 1], rows[i + 1][k + 1], rows[i + 1][k]];
        const strake = Math.min(k, 9 - k);
        b.tint((inset ? 0.8 : strake === 0 ? 1 : 0.92 - 0.05 * (strake & 1)) * rng.range(0.94, 1));
        const pts = v.map((p) => b.vert(p));
        b.face(inset ? pts.reverse() : pts, inset ? 1 : strake === 0 ? 2 : 0, false);
      }
  }
  // the gunwale, the stern board, ribs and thwarts
  for (const s of [0, 10]) {
    b.tint(1);
    addTube(
      b,
      Array.from({ length: n + 1 }, (_, i): Vec3 => sec(i, 0)[s]),
      0.028,
      6,
      { mat: 1, smooth: true },
    );
  }
  const st = sec(n, 0);
  b.tint(0.95);
  addPanel(
    b,
    st.map(([x, , z]): Vec2 => [x, z]),
    L - 0.03,
    L + 0.012,
    { mat: 1 },
  );
  for (let i = 2; i < n; i += 2) {
    b.tint(0.85);
    addTube(b, sec(i, 0.035), 0.014, 4, { mat: 1 });
  }
  for (const i of [4, 7, 10]) {
    const q = sec(i, 0.02);
    const z = 0.36;
    const w = Math.abs(q[0][0]) * 0.9;
    b.tint(rng.range(0.9, 1));
    addBevelBox(b, [-w, q[5][1] - 0.12, z - 0.028], [w, q[5][1] + 0.12, z], 0.008, { mat: 1 });
  }
  if (o.oars)
    for (const s of [-1, 1]) {
      const c = b.vertexCount;
      b.tint(1);
      addTube(
        b,
        [
          [0, -o.length * 0.3, 0],
          [0, o.length * 0.28, 0],
        ],
        0.019,
        6,
        { mat: 1, smooth: true },
      );
      addPanel(
        b,
        [
          [-0.05, 0],
          [0.05, 0],
          [0.065, 0.42],
          [-0.065, 0.42],
        ],
        -0.008,
        0.008,
        { mat: 1 },
      );
      const blade = b.vertexCount - 8;
      tipX(b, blade, -Math.PI / 2, [0, o.length * 0.27, 0]);
      b.place(c, [s * 0.16, 0.1, 0.415], s * 0.06);
      addTube(
        b,
        [
          [s * half * 0.97, 0.05, 0.54],
          [s * half * 0.97, 0.05, 0.62],
        ],
        0.02,
        6,
        { mat: 3 },
      );
    }
  b.tint(1);
  return b;
}

/** Slots: plank, timber. A landing stage along Y from the shore (origin) to −Y, its deck at z = 0. */
export function buildJetty(o: { length: number; width: number; depth: number; seed: number }): Shape {
  const b = new Shape();
  const rng = new Rng(o.seed, 0x6a65);
  const w = o.width / 2;
  const n = Math.round(o.length / 0.2);
  for (const x of [-w + 0.16, w - 0.16]) box(b, [x - 0.06, -o.length, -0.2], [x + 0.06, 0.1, -0.05], 1, 0.75);
  for (let i = 0; i < n; i++) {
    const y = -(i + 0.5) * (o.length / n);
    b.tint(rng.range(0.7, 1));
    const e = rng.range(0, 0.05);
    addBevelBox(
      b,
      [-w - e, y - 0.09, -0.05],
      [w + rng.range(0, 0.05), y + 0.09, rng.range(-0.004, 0.006)],
      0.008,
      { mat: 0 },
    );
  }
  const posts = Math.max(2, Math.round(o.length / 1.8));
  for (let i = 0; i < posts; i++)
    for (const s of [-1, 1]) {
      const y = -0.35 - ((o.length - 0.5) * i) / (posts - 1);
      b.tint(rng.range(0.78, 1));
      const high = i === posts - 1 ? 0.62 : 0.14;
      addTube(
        b,
        [
          [s * (w + 0.06), y, -o.depth],
          [s * (w + 0.06) + rng.spread(0.02), y, high],
        ],
        0.075,
        8,
        { mat: 1, smooth: true },
      );
    }
  b.tint(1);
  return b;
}

/** Slots: cork, paint, wood, white. Beehives in a row on a trestle. */
export function buildBeehives(o: { count: number; seed: number }): Shape {
  const b = new Shape();
  const rng = new Rng(o.seed, 0x6265);
  const w = o.count * 0.66;
  for (const y of [-0.17, 0.17]) box(b, [-w / 2, y - 0.03, 0.3], [w / 2, y + 0.03, 0.37], 2, 0.85);
  for (const x of [-w / 2 + 0.12, w / 2 - 0.12])
    for (const y of [-0.17, 0.17]) box(b, [x - 0.03, y - 0.03, -0.15], [x + 0.03, y + 0.03, 0.3], 2, 0.75);
  for (let i = 0; i < o.count; i++) {
    const x = -w / 2 + 0.33 + i * 0.66;
    if (i % 2) {
      const mats = [1, 3, 0];
      for (let k = 0; k < 2; k++) {
        b.tint(rng.range(0.92, 1));
        addBevelBox(b, [x - 0.23, -0.22, 0.375 + k * 0.23], [x + 0.23, 0.22, 0.6 + k * 0.23], 0.008, {
          mat: mats[(i >> 1) % 2],
        });
      }
      b.tint(0.9);
      addBevelBox(b, [x - 0.27, -0.27, 0.835], [x + 0.27, 0.26, 0.89], 0.012, { mat: 2 });
      box(b, [x - 0.13, -0.226, 0.385], [x + 0.13, -0.218, 0.41], 2, 0.25);
      box(b, [x - 0.17, -0.3, 0.375], [x + 0.17, -0.21, 0.388], 2);
    } else {
      // a skep of straw ropes
      const s = b.vertexCount;
      const rings = 8;
      for (let k = 0; k < rings; k++) {
        const t = k / rings;
        const r = 0.25 * Math.sqrt(1 - t * t) * (1 - 0.06 * (1 - t) ** 4);
        const p: Vec3[] = [];
        for (let q = 0; q <= 14; q++)
          p.push([Math.cos((TAU * q) / 14) * r, Math.sin((TAU * q) / 14) * r, 0.03 + t * 0.42]);
        b.tint(rng.range(0.8, 1));
        addTube(b, p, 0.034, 6, { mat: 0, smooth: true, caps: false });
      }
      addDrum(b, [0, 0, 0.4], 0.09, 0.05, 0.07, 9, { mat: 0 });
      box(b, [-0.05, -0.285, 0.0], [0.05, -0.2, 0.05], 2, 0.2);
      offset(b, s, [x, 0, 0.375]);
    }
  }
  b.tint(1);
  return b;
}

/** Slots: cloud. A heap of cloud with a flat foot, `size` wide along X. */
export function buildCloud(o: { size: number; seed: number }): Shape {
  const b = new Shape();
  const rng = new Rng(o.seed, 0x636c);
  const u = o.size;
  const n = 11;
  for (let i = 0; i < n; i++) {
    const t = i < 5 ? (i - 2) / 2.3 : rng.spread(0.8);
    const r = u * (0.2 - 0.09 * Math.abs(t)) * rng.range(0.8, 1.2);
    const lift = i < 5 ? r * 0.45 : r * rng.range(0.6, 1.5) * (1 - Math.abs(t) * 0.6);
    // (seen against the sky, coarser balls show their corners)
    addIcoSphere(b, [t * u * 0.42, rng.spread(u * 0.08), lift], [r * 1.18, r, r * 0.86], 3, {
      mat: 0,
      smooth: true,
    });
  }
  const top = b.bounds().max[2];
  for (let v = 0; v < b.vertexCount; v++) if (b.positions[v * 3 + 2] < 0) b.positions[v * 3 + 2] *= 0.12;
  b.paint(0, (p) => 0.8 + 0.2 * smoothstep(0, top * 0.6, p[2]));
  return b;
}

export const COUNTRY_PROPS: readonly SetPropDef[] = [
  prop({
    id: 'cloud',
    name: 'Cloud',
    category: 'COUNTRY',
    description: 'Heap of cloud with a flat foot, wide along X: hang it far away',
    params: { size: metres(0.5, 400, 40, 'Width'), seed: seed() },
    slots: ['cloud'],
    crease: 1.2,
    build: buildCloud,
  }),
  prop({
    id: 'stone_bridge',
    name: 'Stone Bridge',
    category: 'COUNTRY',
    description: 'Old arched bridge of field stone along X with parapets; its deck is at z = 0 at both ends',
    params: {
      length: metres(3, 40, 10, 'Length'),
      width: metres(1.2, 8, 2.6, 'Width between the outer faces'),
      span: metres(1, 36, 5.5, 'Width of the arch'),
      rise: metres(0, 5, 1.1, 'How much its middle rises'),
      depth: metres(0.5, 12, 2, 'How far its foot reaches below its ends'),
      age: share(0.5, 'Moss on the coping'),
      snow: share(0, 'Snow on it'),
      seed: seed(),
    },
    slots: ['stone', 'stone_b', 'moss', 'snow'],
    build: buildStoneBridge,
  }),
  prop({
    id: 'windmill',
    name: 'Windmill',
    category: 'COUNTRY',
    description: 'White tower with a shingled cap, door and small windows; put windmill_sails at its hub',
    params: {
      height: metres(4, 16, 8, 'Height of the tower without its cap'),
      radius: metres(1.2, 5, 2.3, 'Radius at its foot'),
      lit: flag(false, 'Light in the windows'),
      snow: share(0, 'Snow on the cap'),
      seed: seed(),
    },
    slots: ['plaster', 'stone', 'shingle', 'timber', 'door', 'trim', 'glass', 'pane', 'snow'],
    build: buildWindmill,
  }),
  prop({
    id: 'windmill_sails',
    name: 'Windmill Sails',
    category: 'COUNTRY',
    description: 'Four sails about the hub at the origin, facing −Y; turn them about their Y axis',
    params: {
      length: metres(1.5, 14, 5.4, 'Length of a sail'),
      cloth: share(0.8, 'How much of the lattice is covered with cloth'),
      seed: seed(),
    },
    slots: ['timber', 'plank', 'cloth_b', 'iron'],
    build: buildSails,
  }),
  prop({
    id: 'hay',
    name: 'Hay',
    category: 'COUNTRY',
    description: 'Hay as a roll (its axis along X), a bound block or a stack about a pole',
    params: {
      form: choice(['ROLL', 'BLOCK', 'STACK'] as const, 'ROLL', 'Which'),
      size: metres(0.4, 6, 1.4, 'Diameter, or length of the block'),
      seed: seed(),
    },
    slots: ['seed', 'timber'],
    build: buildHay,
  }),
  prop({
    id: 'boat',
    name: 'Rowing Boat',
    category: 'COUNTRY',
    description:
      'Wooden rowing boat, its bow to −Y; the keel is at z = 0 and the water line about 0.2 m above it',
    params: { length: metres(2, 8, 3.6, 'Length'), oars: flag(true, 'Oars lie in it'), seed: seed() },
    slots: ['paint', 'wood', 'plank', 'iron'],
    build: buildBoat,
  }),
  prop({
    id: 'jetty',
    name: 'Landing Stage',
    category: 'COUNTRY',
    description: 'Wooden jetty from the shore at the origin out to −Y, its deck at z = 0',
    params: {
      length: metres(1, 20, 5, 'Length'),
      width: metres(0.6, 4, 1.4, 'Width'),
      depth: metres(0.3, 6, 1.6, 'How far its posts reach below the deck'),
      seed: seed(),
    },
    slots: ['plank', 'timber'],
    build: buildJetty,
  }),
  prop({
    id: 'beehives',
    name: 'Beehives',
    category: 'COUNTRY',
    description: 'Straw skeps and wooden hives in a row on a trestle',
    params: { count: count(1, 8, 4, 'How many'), seed: seed() },
    slots: ['cork', 'paint', 'wood', 'white'],
    build: buildBeehives,
  }),
  prop({
    id: 'footbridge',
    name: 'Footbridge',
    category: 'COUNTRY',
    description: 'Plank bridge on two logs with rails of poles, along X; its deck is at z = 0 at both ends',
    params: {
      length: metres(1, 16, 4, 'Length'),
      width: metres(0.6, 5, 1.4, 'Width'),
      age: share(0.4, 'How crooked it is'),
      snow: share(0, 'Snow along its edges'),
      seed: seed(),
    },
    slots: ['plank', 'timber', 'snow'],
    build: buildFootbridge,
  }),
  prop({
    id: 'rail_fence',
    name: 'Rail Fence',
    category: 'COUNTRY',
    description: 'Fence of round posts and rails along X',
    params: {
      length: metres(1, 40, 4, 'Length'),
      height: metres(0.4, 2.5, 1.05, 'Height'),
      rails: count(1, 4, 2, 'Rails between two posts'),
      age: share(0.4, 'How crooked it is'),
      gap: share(0, 'Share of the rails that are missing or have fallen'),
      seed: seed(),
    },
    slots: ['timber', 'plank'],
    build: buildRailFence,
  }),
];
