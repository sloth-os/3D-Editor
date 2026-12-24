import type { Vec2, Vec3 } from '../../math/types';
import { addBox, addIcoSphere, addLathe, addTube } from '../../generate/builder';
import { GradientNoise } from '../../generate/noise';
import { Rng } from '../../generate/random';
import { Shape, addBeam, addBevelBox, addDrum, addPanel, arc } from '../shape';
import { choice, count, flag, metres, prop, seed, type SetPropDef } from './define';

/*
 * What stands on moons and in ships between the stars: a rocket, domes to live in, a rover, a dish,
 * consoles and seats, planets for the sky.
 */

const TAU = Math.PI * 2;

export const PLANET_KINDS = ['EARTH', 'GAS', 'RINGED', 'ROCK', 'ICE'] as const;
export type PlanetKind = (typeof PLANET_KINDS)[number];

/** Slots: planet, planet_b, planet_c, planet_ring. The middle of the planet is the origin. */
function buildPlanet(o: { radius: number; kind: PlanetKind; seed: number }): Shape {
  const b = new Shape();
  const noise = new GradientNoise(o.seed * 101 + 7);
  const R = o.radius;
  const rough = o.kind === 'ROCK' ? 0.012 : 0;
  addIcoSphere(b, [0, 0, 0], [R, R, R], 5, {
    mat: 0,
    smooth: true,
    displace: (d) => 1 + rough * noise.fractal(d[0] * 4, d[1] * 4, d[2] * 4, { octaves: 3 }),
  });
  const craters = Array.from({ length: 26 }, (_, i) => {
    const r = new Rng(o.seed * 7 + i, 0x6372);
    return { at: r.unitVector(), size: r.range(0.05, 0.2) };
  });
  const land = (d: Vec3): number => noise.fractal(d[0] * 1.6, d[1] * 1.6, d[2] * 1.6, { octaves: 4 });
  b.faces.forEach((f, i) => {
    const p = b.position(f[0]);
    const q = b.position(f[1]);
    const d: Vec3 = [(p[0] + q[0]) / (2 * R), (p[1] + q[1]) / (2 * R), (p[2] + q[2]) / (2 * R)];
    if (o.kind === 'EARTH') b.faceMats[i] = Math.abs(d[2]) > 0.9 ? 2 : land(d) > 0.08 ? 1 : 0;
    else if (o.kind === 'GAS' || o.kind === 'RINGED') {
      const t = d[2] * 6 + 0.35 * noise.noise3(d[0] * 2, d[1] * 2, d[2] * 8);
      const s = Math.sin(t * 2.1) + 0.6 * Math.sin(t * 5.3 + 1);
      b.faceMats[i] = s > 0.6 ? 1 : s < -0.75 ? 2 : 0;
    } else if (o.kind === 'ICE')
      b.faceMats[i] = Math.abs(noise.noise3(d[0] * 3, d[1] * 3, d[2] * 3)) < 0.05 ? 2 : land(d) > 0.2 ? 1 : 0;
    else b.faceMats[i] = land(d) > 0.12 ? 1 : 0;
  });
  b.paint(0, (p) => {
    const d: Vec3 = [p[0] / R, p[1] / R, p[2] / R];
    let s = 0.84 + 0.16 * noise.fractal(d[0] * 5, d[1] * 5, d[2] * 5 + 3, { octaves: 2 });
    if (o.kind === 'ROCK')
      for (const c of craters) {
        const e = Math.hypot(d[0] - c.at[0], d[1] - c.at[1], d[2] - c.at[2]) / c.size;
        if (e < 1.25) s *= e < 0.85 ? 0.66 : e < 1.05 ? 1.12 : 1;
      }
    return Math.min(1, s);
  });
  if (o.kind === 'RINGED') {
    const n = 96;
    const bands: [number, number, number][] = [
      [1.35, 1.62, 0.85],
      [1.66, 1.98, 1],
      [2.04, 2.2, 0.7],
    ];
    for (const [r0, r1, k] of bands)
      for (let i = 0; i < n; i++) {
        const [a, e] = [(i / n) * TAU, ((i + 1) / n) * TAU];
        const v = (t: number, r: number) => b.vert([Math.cos(t) * r * R, Math.sin(t) * r * R, 0]);
        b.tint(k);
        const f = [v(a, r0), v(a, r1), v(e, r1), v(e, r0)];
        b.face(f, 3, true);
        b.face(f.slice().reverse(), 3, true);
      }
    b.tint(1);
    const lean = 0.42;
    b.move(0, [
      Math.cos(lean),
      0,
      -Math.sin(lean),
      0,
      0,
      1,
      0,
      0,
      Math.sin(lean),
      0,
      Math.cos(lean),
      0,
      0,
      0,
      0,
      1,
    ]);
  }
  return b;
}

/** A rocket of the picture books: a pointed body on fins, with round windows and a ladder at −Y. */
function buildRocket(o: { height: number; open: boolean; lit: boolean; seed: number }): Shape {
  const b = new Shape();
  const [hull, accent, dark, glass, steel] = [0, 1, 2, 3, 4];
  const k = o.height / 9;
  const n = 24;
  // body in bands
  const line: Vec2[] = [
    [0.55, 1.1],
    [1.05, 1.5],
    [1.42, 2.6],
    [1.5, 3.8],
    [1.36, 5.2],
    [1.02, 6.6],
    [0.56, 7.9],
    [0.14, 8.75],
    [0, 9],
  ];
  const cuts = [0, 1, 5, line.length - 1];
  for (let i = 0; i + 1 < cuts.length; i++)
    addLathe(b, line.slice(cuts[i], cuts[i + 1] + 1), n, { mat: i === 1 ? hull : accent, smooth: true });
  addDrum(b, [0, 0, 1.5], 1.09, 1.09, 0.07, n, { mat: steel });
  addDrum(b, [0, 0, 6.56], 1.06, 1.04, 0.08, n, { mat: steel });
  addLathe(
    b,
    [
      [0.42, 1.2],
      [0.6, 0.72],
      [0.52, 0.72],
      [0.3, 1.18],
    ],
    16,
    { mat: dark, smooth: true },
  );
  // three fins
  for (let i = 0; i < 3; i++) {
    const s = b.vertexCount;
    const fin: Vec2[] = [
      [0.9, 2.9],
      [1.5, 2.3],
      [2.25, 1.1],
      [2.35, 0],
      [2.02, 0],
      [1.75, 0.75],
      [0.8, 1.5],
    ];
    addPanel(b, fin, -0.08, 0.08, { mat: accent });
    addDrum(b, [2.18, 0, -0.02], 0.24, 0.17, 0.1, 10, { mat: steel });
    b.place(s, [0, 0, 0], (i / 3) * TAU + Math.PI / 6);
  }
  const port = (a: number, z: number, r: number, R: number) => {
    const s = b.vertexCount;
    addDrum(b, [0, 0, -0.12], r * 1.3, r * 1.25, 0.22, 16, { mat: steel, chamfer: 0.03 });
    addDrum(b, [0, 0, 0.0], r, r, 0.125, 16, { mat: glass });
    // turned to look along −Y, then about the body
    b.move(s, [1, 0, 0, 0, 0, 0, 1, 0, 0, -1, 0, 0, 0, -R, z, 1]);
    b.place(s, [0, 0, 0], a);
  };
  port(0, 5.35, 0.34, 1.3);
  port(0.9, 5.35, 0.24, 1.3);
  port(-0.9, 5.35, 0.24, 1.3);
  // hatch and ladder
  const door = arc(0, 0, 0.44, 0, Math.PI, 8, 0.5).map(([x, z]): Vec2 => [x, 3.55 + z]);
  const leaf: Vec2[] = [[0.44, 2.5], ...door, [-0.44, 2.5]];
  addPanel(
    b,
    leaf.map(([x, z]): Vec2 => [x * 1.18, 2.5 + (z - 2.5) * 1.07 - 0.05]),
    -1.52,
    -1.36,
    { mat: steel },
  );
  addPanel(b, leaf, -1.535, -1.4, { mat: o.open ? (o.lit ? glass : dark) : accent });
  if (o.open) {
    const s = b.vertexCount;
    addPanel(b, leaf, -0.04, 0.04, { mat: accent });
    b.move(s, [0.42, -0.9, 0, 0, 0.9, 0.42, 0, 0, 0, 0, 1, 0, 0.72, -1.9, 0, 1]);
  }
  for (const q of [-1, 1])
    addBeam(b, [q * 0.26, -2.15, 0], [q * 0.26, -1.5, 2.5], 0.05, 0.05, { mat: steel });
  for (let i = 0; i < 8; i++) {
    const t = (i + 0.5) / 8;
    addBeam(b, [-0.26, -2.15 + 0.65 * t, 2.5 * t], [0.26, -2.15 + 0.65 * t, 2.5 * t], 0.04, 0.04, {
      mat: steel,
    });
  }
  addTube(
    b,
    [
      [0, 0, 8.9],
      [0, 0, 9.7],
    ],
    (i) => 0.03 - i * 0.015,
    6,
    { mat: steel },
  );
  addIcoSphere(b, [0, 0, 9.72], [0.08, 0.08, 0.08], 1, { mat: accent });
  b.place(0, [0, 0, 0], 0, k);
  return b;
}

/** A dome to live in, with a lock at −Y. */
function buildHabitat(o: { size: number; lit: boolean; seed: number }): Shape {
  const b = new Shape();
  const rng = new Rng(o.seed, 0x6861);
  const [hull, accent, dark, glass, steel] = [0, 1, 2, 3, 4];
  const R = o.size / 2;
  const n = 16;
  const rows = 6;
  addDrum(b, [0, 0, 0], R * 1.05, R * 1.03, 0.45, 32, { mat: steel, chamfer: 0.05 });
  const p = (i: number, j: number, e = 0): Vec3 => {
    const a = (i / n) * TAU + Math.PI / n;
    const t = (j / rows) * (Math.PI / 2) * 0.98;
    return [
      Math.cos(a) * Math.cos(t) * (R + e),
      Math.sin(a) * Math.cos(t) * (R + e),
      0.45 + Math.sin(t) * (R + e) * 0.82,
    ];
  };
  for (let j = 0; j < rows; j++)
    for (let i = 0; i < n; i++) {
      const window = (j === 1 || j === 2) && i % 4 === 1;
      b.tint(rng.range(0.86, 1));
      b.face(
        [p(i, j), p(i + 1, j), p(i + 1, j + 1), p(i, j + 1)].map((v) => b.vert(v)),
        window ? glass : j === 4 ? accent : hull,
        false,
      );
    }
  b.tint(1);
  b.face(
    Array.from({ length: n }, (_, i) => b.vert(p(i, rows))),
    steel,
    false,
  );
  for (let i = 0; i < n; i += 2)
    for (let j = 0; j < rows; j++) addBeam(b, p(i, j, 0.02), p(i, j + 1, 0.02), 0.07, 0.07, { mat: steel });
  for (let i = 0; i < n; i++)
    for (const j of [1, 3]) addBeam(b, p(i, j, 0.02), p(i + 1, j, 0.02), 0.06, 0.06, { mat: steel });
  // the lock: a short tube with a round door
  const len = 1.5;
  const barrel: Vec2[] = arc(0, 1.12, 1.12, -0.55, Math.PI + 0.55, 14);
  addPanel(b, barrel, -R - len, -R * 0.8, { mat: hull });
  addPanel(
    b,
    barrel.map(([x, z]): Vec2 => [x * 1.07, 1.12 + (z - 1.12) * 1.07]),
    -R - len - 0.05,
    -R - len + 0.16,
    { mat: accent },
  );
  addPanel(b, arc(0, 1.1, 0.86, -0.7, Math.PI + 0.7, 14), -R - len - 0.09, -R - len, { mat: steel });
  addPanel(b, arc(0, 1.45, 0.28, 0, TAU * (15 / 16), 15), -R - len - 0.12, -R - len, { mat: glass });
  addBevelBox(b, [-0.34, -R - len - 0.15, 0.88], [0.34, -R - len - 0.08, 0.98], 0.015, { mat: dark });
  addBevelBox(b, [-0.8, -R - len - 0.9, 0], [0.8, -R - len + 0.1, 0.16], 0.03, { mat: steel });
  addDrum(b, [0, 0, 0.45 + R * 0.82], 0.35, 0.25, 0.3, 12, { mat: steel });
  addTube(
    b,
    [
      [0, 0, 0.7 + R * 0.82],
      [0, 0, 1.9 + R * 0.82],
    ],
    0.025,
    5,
    { mat: steel },
  );
  addIcoSphere(b, [0, 0, 1.92 + R * 0.82], [0.07, 0.07, 0.07], 1, { mat: accent });
  return b;
}

function buildRover(): Shape {
  const b = new Shape();
  const [hull, accent, dark, glass, steel] = [0, 1, 2, 3, 4];
  for (const x of [-1, 1])
    for (const y of [-1.15, 0, 1.15]) {
      const s = b.vertexCount;
      addDrum(b, [0, 0, -0.16], 0.44, 0.44, 0.32, 16, { mat: dark, chamfer: 0.06 });
      addDrum(b, [0, 0, -0.21], 0.2, 0.24, 0.08, 12, { mat: accent });
      for (let i = 0; i < 16; i += 2) {
        const a = (i / 16) * TAU;
        addBox(
          b,
          [Math.cos(a) * 0.44 - 0.04, Math.sin(a) * 0.44 - 0.04, -0.15],
          [Math.cos(a) * 0.44 + 0.04, Math.sin(a) * 0.44 + 0.04, 0.15],
          { mat: steel, smooth: false },
        );
      }
      b.move(s, [0, 0, x, 0, 0, 1, 0, 0, -x, 0, 0, 0, x * 0.98, y, 0.45, 1]);
      addBeam(b, [x * 0.35, y * 0.7, 0.75], [x * 0.9, y, 0.45], 0.08, 0.08, { mat: steel });
    }
  addBevelBox(b, [-0.68, -1.5, 0.72], [0.68, 1.55, 0.98], 0.06, { mat: hull });
  addBevelBox(b, [-0.62, 0.55, 0.98], [0.62, 1.5, 1.4], 0.06, { mat: accent });
  // cabin of glass
  const cab: Vec2[] = [
    [-1.35, 0.98],
    [-1.05, 1.62],
    [-0.45, 1.95],
    [0.25, 1.95],
    [0.5, 0.98],
  ];
  for (const [w, mat, e] of [
    [0.6, glass, 0],
    [0.64, hull, 1],
  ] as const) {
    if (!e) {
      const s = b.vertexCount;
      addPanel(
        b,
        cab.map(([y, z]): Vec2 => [y, z]),
        -w,
        w,
        { mat },
      );
      b.move(s, [0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
    } else
      for (const q of [-1, 1])
        for (let i = 0; i + 1 < cab.length; i++)
          addBeam(b, [q * w, cab[i][0], cab[i][1]], [q * w, cab[i + 1][0], cab[i + 1][1]], 0.07, 0.07, {
            mat,
          });
  }
  addBevelBox(b, [-0.68, -0.47, 1.92], [0.68, 0.28, 2.02], 0.03, { mat: hull });
  for (const q of [-1, 1]) {
    const s = b.vertexCount;
    addDrum(b, [0, 0, 0], 0.13, 0.13, 0.08, 12, { mat: glass });
    b.move(s, [1, 0, 0, 0, 0, 0, 1, 0, 0, -1, 0, 0, q * 0.48, -1.48, 0.88, 1]);
  }
  addTube(
    b,
    [
      [0.5, 1.4, 1.4],
      [0.52, 1.42, 2.7],
    ],
    0.02,
    5,
    { mat: steel },
  );
  addIcoSphere(b, [0.52, 1.42, 2.72], [0.06, 0.06, 0.06], 1, { mat: accent });
  return b;
}

/** A dish on a mast, looking up along −Y. */
function buildDish(o: { height: number; size: number }): Shape {
  const b = new Shape();
  const [hull, accent, steel] = [0, 1, 2];
  const H = o.height;
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * TAU + 0.5;
    addBeam(b, [Math.cos(a) * H * 0.3, Math.sin(a) * H * 0.3, 0], [0, 0, H * 0.55], 0.07, 0.07, {
      mat: steel,
    });
    addDrum(b, [Math.cos(a) * H * 0.3, Math.sin(a) * H * 0.3, 0], 0.14, 0.12, 0.05, 8, { mat: steel });
  }
  addDrum(b, [0, 0, H * 0.3], 0.07, 0.07, H * 0.7, 10, { mat: steel });
  const R = o.size / 2;
  const s = b.vertexCount;
  const bowl: Vec2[] = Array.from({ length: 8 }, (_, i) => [(R * i) / 7, 0.32 * R * (i / 7) ** 2]);
  addLathe(
    b,
    [
      ...bowl,
      [R * 1.0, 0.36 * R],
      ...bowl
        .slice(1)
        .reverse()
        .map(([r, z]): Vec2 => [r, z + 0.035]),
      [0, 0.035],
    ],
    24,
    { mat: hull, smooth: true },
  );
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * TAU;
    addBeam(b, [Math.cos(a) * R * 0.8, Math.sin(a) * R * 0.8, 0.24 * R], [0, 0, R * 0.95], 0.025, 0.025, {
      mat: steel,
    });
  }
  addDrum(b, [0, 0, R * 0.88], 0.08, 0.05, 0.16, 8, { mat: accent });
  const e = 0.75;
  // the bowl looks up and to the front
  b.move(s, [1, 0, 0, 0, 0, Math.cos(e), Math.sin(e), 0, 0, -Math.sin(e), Math.cos(e), 0, 0, -0.1, H, 1]);
  return b;
}

/** A desk of screens and buttons along X, who works at it stands at −Y. */
function buildConsole(o: { width: number; screens: number; seed: number }): Shape {
  const b = new Shape();
  const rng = new Rng(o.seed, 0x636f);
  const [hull, dark, screen, light, light_b, steel] = [0, 1, 2, 3, 4, 5];
  const w = o.width / 2;
  // who works here stands at −Y and looks to +Y
  const side: Vec2[] = [
    [-0.38, 0.08],
    [0.4, 0.08],
    [0.42, 1.0],
    [0.3, 1.12],
    [0.12, 0.98],
    [-0.36, 0.78],
  ];
  const body = (x0: number, x1: number, k: number, mat: number) => {
    const s = b.vertexCount;
    addPanel(
      b,
      side.map(([y, z]): Vec2 => [y * k, 0.55 + (z - 0.55) * k]),
      x0,
      x1,
      { mat },
    );
    b.move(s, [0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  };
  body(-w, w, 1, hull);
  for (const q of [-1, 1]) body(q * w - 0.04, q * w + 0.04, 1.06, dark);
  addBevelBox(b, [-w + 0.1, -0.3, 0], [w - 0.1, 0.34, 0.1], 0.01, { mat: dark });
  // the sloping top: from (−0.36, 0.78) to (0.12, 0.98)
  const at = (u: number, v: number, e: number): Vec3 => [u, -0.34 + 0.44 * v, 0.79 + 0.183 * v + e];
  const plate = (u0: number, u1: number, v0: number, v1: number, mat: number, e = 0.012) => {
    b.face(
      [b.vert(at(u0, v0, e)), b.vert(at(u1, v0, e)), b.vert(at(u1, v1, e)), b.vert(at(u0, v1, e))],
      mat,
      false,
    );
  };
  plate(-w + 0.08, w - 0.08, 0.04, 0.96, dark, 0.006);
  const cells = Math.max(2, Math.round((2 * w - 0.2) / 0.42));
  for (let i = 0; i < cells; i++) {
    const [u0, u1] = [
      -w + 0.12 + ((2 * w - 0.24) * i) / cells,
      -w + 0.12 + ((2 * w - 0.24) * (i + 1)) / cells - 0.05,
    ];
    if (i % 3 === 1) {
      b.tint(rng.range(0.8, 1));
      plate(u0, u1, 0.12, 0.88, screen);
      b.tint(1);
    } else
      for (let j = 0; j < 4; j++)
        for (let k = 0; k < 4; k++) {
          const v = rng.next();
          const [x, y] = [u0 + ((u1 - u0) * (k + 0.2)) / 4, 0.12 + (0.78 * j) / 4];
          b.tint(rng.range(0.7, 1));
          plate(
            x,
            x + (u1 - u0) * 0.15,
            y,
            y + 0.12,
            v < 0.18 ? light : v < 0.32 ? light_b : v < 0.6 ? steel : hull,
            0.018,
          );
          b.tint(1);
        }
  }
  // screens that stand on it, their faces to −Y
  for (let i = 0; i < o.screens; i++) {
    const x = ((i + 0.5) / o.screens - 0.5) * 2 * w * 0.94;
    const h = (0.42 * 2 * w * 0.94) / o.screens;
    const [sw, sh] = [Math.min(0.62, h), Math.min(0.42, h * 0.72)];
    addBeam(b, [x, 0.36, 1.05], [x, 0.36, 1.32], 0.05, 0.05, { mat: steel });
    addBevelBox(b, [x - sw, 0.3, 1.25], [x + sw, 0.36, 1.3 + sh * 1.4], 0.02, { mat: dark });
    b.tint(rng.range(0.6, 0.8));
    b.face(
      [
        [x - sw + 0.04, 1.29],
        [x + sw - 0.04, 1.29],
        [x + sw - 0.04, 1.26 + sh * 1.4],
        [x - sw + 0.04, 1.26 + sh * 1.4],
      ].map(([u, z]) => b.vert([u, 0.296, z])),
      screen,
      false,
    );
    b.tint(1);
    const lines = 5;
    for (let j = 0; j < lines; j++) {
      const z = 1.34 + (sh * 1.25 * j) / lines;
      const l = rng.range(0.3, 1) * (sw - 0.1);
      b.face(
        [
          [x - sw + 0.09, z],
          [x - sw + 0.09 + l, z],
          [x - sw + 0.09 + l, z + 0.022],
          [x - sw + 0.09, z + 0.022],
        ].map(([u, v]) => b.vert([u, 0.293, v])),
        j % 3 ? light : light_b,
        false,
      );
    }
  }
  return b;
}

/** Seat of a pilot on a post, 0.5 m high, facing −Y. */
function buildPilotSeat(o: { height: number }): Shape {
  const b = new Shape();
  const [hull, cushion, steel] = [0, 1, 2];
  addDrum(b, [0, 0, 0], 0.32, 0.28, 0.06, 16, { mat: steel, chamfer: 0.015 });
  addDrum(b, [0, 0, 0.06], 0.07, 0.07, 0.3, 10, { mat: steel });
  addBevelBox(b, [-0.3, -0.28, 0.34], [0.3, 0.28, 0.42], 0.04, { mat: hull });
  addBevelBox(b, [-0.26, -0.27, 0.41], [0.26, 0.24, 0.5], 0.04, { mat: cushion });
  const s = b.vertexCount;
  const H = o.height - 0.45;
  addBevelBox(b, [-0.3, 0, 0], [0.3, 0.1, H], 0.045, { mat: hull });
  addBevelBox(b, [-0.24, -0.06, 0.08], [0.24, 0.02, H * 0.66], 0.035, { mat: cushion });
  addBevelBox(b, [-0.16, -0.07, H * 0.72], [0.16, 0.02, H * 0.96], 0.035, { mat: cushion });
  b.move(s, [1, 0, 0, 0, 0, 0.985, -0.174, 0, 0, 0.174, 0.985, 0, 0, 0.2, 0.45, 1]);
  for (const q of [-1, 1]) {
    addBevelBox(b, [q * 0.34 - 0.05, -0.22, 0.64], [q * 0.34 + 0.05, 0.24, 0.7], 0.02, { mat: hull });
    addBeam(b, [q * 0.32, 0.1, 0.38], [q * 0.34, 0.08, 0.65], 0.05, 0.05, { mat: steel });
  }
  return b;
}

/** A glass tank with a plant or a light in it, on a foot. */
function buildLabTank(o: {
  height: number;
  radius: number;
  hold: 'PLANT' | 'LIGHT' | 'NONE';
  seed: number;
}): Shape {
  const b = new Shape();
  const rng = new Rng(o.seed, 0x6c74);
  const [hull, steel, glass, leaf, light, stem] = [0, 1, 2, 3, 4, 5];
  const [H, R] = [o.height, o.radius];
  addDrum(b, [0, 0, 0], R * 1.12, R * 1.08, H * 0.16, 20, { mat: hull, chamfer: 0.03 });
  addDrum(b, [0, 0, H * 0.16], R * 1.02, R * 1.02, 0.05, 20, { mat: steel });
  addDrum(b, [0, 0, H * 0.88], R * 1.06, R * 1.0, H * 0.12, 20, { mat: hull, chamfer: 0.03 });
  addDrum(b, [0, 0, H * 0.86], R * 0.9, R * 0.9, 0.02, 20, { mat: light });
  const n = 20;
  for (let i = 0; i < n; i++) {
    const [a, e] = [(i / n) * TAU, ((i + 1) / n) * TAU];
    b.face(
      [
        [a, H * 0.17],
        [e, H * 0.17],
        [e, H * 0.88],
        [a, H * 0.88],
      ].map(([t, z]) => b.vert([Math.cos(t) * R * 0.97, Math.sin(t) * R * 0.97, z])),
      glass,
      true,
    );
  }
  const z0 = H * 0.17 + 0.05;
  if (o.hold === 'PLANT') {
    addDrum(b, [0, 0, z0 - 0.04], R * 0.8, R * 0.78, 0.08, 16, { mat: stem });
    for (let i = 0; i < 9; i++) {
      const a = rng.range(0, TAU);
      const l = H * rng.range(0.25, 0.5);
      const out = R * rng.range(0.3, 0.75);
      const p = (t: number): Vec3 => [Math.cos(a) * out * t * t, Math.sin(a) * out * t * t, z0 + l * t];
      addTube(b, [p(0), p(0.5), p(1)], 0.009, 4, { mat: stem });
      for (const t of [0.5, 0.75, 1]) {
        const c = p(t);
        const g = a + (t === 0.75 ? 1.4 : -0.4);
        const w = R * 0.48;
        const q = (u: number, v: number): Vec3 => [
          c[0] + Math.cos(g) * u * w - Math.sin(g) * v * w * 0.55,
          c[1] + Math.sin(g) * u * w + Math.cos(g) * v * w * 0.55,
          c[2] + 0.4 * w * u - 0.3 * w * u * u,
        ];
        b.tint(rng.range(0.75, 1));
        const f = [q(0, 0), q(0.5, -1), q(1.1, 0), q(0.5, 1)].map((v) => b.vert(v));
        b.face(f, leaf, true);
        b.face(f.slice().reverse(), leaf, true);
      }
    }
    b.tint(1);
  } else if (o.hold === 'LIGHT')
    addIcoSphere(b, [0, 0, H * 0.52], [R * 0.42, R * 0.42, R * 0.42], 3, {
      mat: light,
      smooth: true,
      displace: (d) => 1 + 0.12 * Math.sin(d[0] * 6) * Math.cos(d[2] * 5),
    });
  return b;
}

/** A crater: a ring of thrown-up ground about a hollow. */
function buildCrater(o: { size: number; seed: number }): Shape {
  const b = new Shape();
  const noise = new GradientNoise(o.seed * 31 + 5);
  const R = o.size / 2;
  const n = 36;
  const line: Vec2[] = [
    [1.55, -0.08],
    [1.25, 0.05],
    [1.05, 0.2],
    [0.94, 0.23],
    [0.84, 0.12],
    [0.7, 0.02],
    [0.35, 0.015],
  ];
  const rows = line.map(([r, z], j) =>
    Array.from({ length: n }, (_, i) => {
      const a = (i / n) * TAU;
      const g = 1 + 0.07 * noise.noise3(Math.cos(a) * 2, Math.sin(a) * 2, j * 0.3);
      b.tint(j >= 4 ? 0.72 : 0.9 + 0.1 * (j === 3 ? 1 : 0));
      return b.vert([
        Math.cos(a) * r * R * g,
        Math.sin(a) * r * R * g,
        z * R * 0.8 * (1 + 0.5 * noise.noise3(Math.cos(a) * 3, Math.sin(a) * 3, 8)),
      ]);
    }),
  );
  for (let j = 0; j + 1 < rows.length; j++)
    for (let i = 0; i < n; i++)
      b.face([rows[j][i], rows[j][(i + 1) % n], rows[j + 1][(i + 1) % n], rows[j + 1][i]], 0, true);
  b.tint(0.7);
  const c = b.vert([0, 0, 0.012 * R]);
  const last = rows[rows.length - 1];
  for (let i = 0; i < n; i++) b.face([last[i], last[(i + 1) % n], c], 0, true);
  b.tint(1);
  return b;
}

const PLANET_COLORS: Record<PlanetKind, Record<string, string>> = {
  EARTH: {},
  GAS: { planet: 'planet_gas', planet_b: 'planet_gas_b', planet_c: 'planet_gas_c' },
  RINGED: { planet: 'planet_gas_b', planet_b: 'planet_gas', planet_c: 'planet_gas_c' },
  ROCK: { planet: 'moon', planet_b: 'moon_b' },
  ICE: { planet: 'ice', planet_b: 'snow', planet_c: 'planet' },
};

export const SPACE_PROPS: SetPropDef[] = [
  prop({
    id: 'planet',
    name: 'Planet',
    category: 'SKY',
    description: 'Globe for the sky: seas and lands, bands of gas, with rings, a grey moon, or ice',
    params: {
      radius: metres(0.05, 2000, 10, 'Radius'),
      kind: choice(PLANET_KINDS, 'EARTH', 'Which'),
      seed: seed(),
    },
    slots: ['planet', 'planet_b', 'planet_c', 'planet_ring'],
    recolor: (p) => PLANET_COLORS[p.kind],
    crease: 1.6,
    build: buildPlanet,
  }),
  prop({
    id: 'rocket',
    name: 'Rocket',
    category: 'SPACE',
    description: 'Pointed rocket on three fins, with round windows, a hatch and a ladder at −Y',
    params: {
      height: metres(1, 60, 9, 'Height'),
      open: flag(true, 'The hatch is open'),
      lit: flag(false, 'Light inside'),
      seed: seed(),
    },
    slots: ['hull', 'cloth', 'black', 'pane', 'steel'],
    crease: 0.8,
    build: buildRocket,
  }),
  prop({
    id: 'habitat',
    name: 'Dome',
    category: 'SPACE',
    description:
      'Dome of panels to live in on a strange world, with windows and a lock with a round door at −Y',
    params: { size: metres(2.5, 20, 6, 'Diameter'), lit: flag(true, 'Light inside'), seed: seed() },
    slots: ['hull', 'sign', 'black', 'pane', 'steel'],
    recolor: (p): Record<string, string> => (p.lit ? {} : { pane: 'glass_b' }),
    build: buildHabitat,
  }),
  prop({
    id: 'rover',
    name: 'Rover',
    category: 'SPACE',
    description: 'Car with six wheels and a cabin of glass, its front at −Y, 3 m long',
    params: {},
    slots: ['hull', 'sign', 'black', 'glass_b', 'steel'],
    build: buildRover,
  }),
  prop({
    id: 'dish',
    name: 'Dish',
    category: 'SPACE',
    description: 'Radio dish on a mast with three legs, looking up to the front',
    params: {
      height: metres(0.4, 12, 2.4, 'Height of the mast'),
      size: metres(0.3, 12, 2, 'Width of the dish'),
    },
    slots: ['hull', 'sign', 'steel'],
    crease: 0.8,
    build: buildDish,
  }),
  prop({
    id: 'console',
    name: 'Console',
    category: 'SPACE',
    description: 'Desk of buttons and glowing screens; who works at it stands at −Y',
    params: {
      width: metres(0.8, 6, 2, 'Width'),
      screens: count(0, 5, 2, 'Screens that stand on it'),
      seed: seed(),
    },
    slots: ['hull', 'hull_b', 'display', 'indicator', 'indicator_b', 'steel'],
    build: buildConsole,
  }),
  prop({
    id: 'pilot_seat',
    name: 'Pilot Seat',
    category: 'SPACE',
    description: 'High seat on a post, 0.5 m high',
    params: { height: metres(0.9, 1.8, 1.35, 'Height of its back') },
    slots: ['hull', 'cloth', 'steel'],
    places: () => [
      { name: 'pilot_seat', at: [0, -0.02, 0.5], yaw: 0, radius: 0, note: 'on the seat (0.5 m high)' },
    ],
    build: buildPilotSeat,
  }),
  prop({
    id: 'lab_tank',
    name: 'Glass Tank',
    category: 'SPACE',
    description: 'Tall tank of glass with a plant or a glowing thing in it',
    params: {
      height: metres(0.4, 4, 2.2, 'Height'),
      radius: metres(0.12, 1.5, 0.45, 'Radius'),
      hold: choice(['PLANT', 'LIGHT', 'NONE'] as const, 'PLANT', 'What it holds'),
      seed: seed(),
    },
    slots: ['hull', 'steel', 'aquarium', 'leaf', 'display', 'timber'],
    crease: 0.8,
    build: buildLabTank,
  }),
  prop({
    id: 'crater',
    name: 'Crater',
    category: 'GROUND',
    description: 'Ring of ground about a shallow hollow, to lie on level ground',
    params: { size: metres(0.4, 60, 5, 'Width inside the rim'), seed: seed() },
    slots: ['ground'],
    crease: 1.4,
    build: buildCrater,
  }),
];
