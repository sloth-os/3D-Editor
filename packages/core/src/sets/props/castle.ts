import type { Vec2, Vec3 } from '../../math/types';
import {
  addBox,
  addBoxBetween,
  addIcoSphere,
  addLathe,
  addPrism,
  addTube,
  smoothstep,
} from '../../generate/builder';
import { Rng } from '../../generate/random';
import { GradientNoise } from '../../generate/noise';
import { Shape, addBeam, addBevelBox, addDrum, addPanel, arc } from '../shape';
import type { SetToken } from '../palette';
import { choice, flag, metres, prop, seed, share, type SetPropDef } from './define';

/*
 * Castles: walls, towers, a gatehouse and a keep of cut stone, whole or in ruins; columns, arches, banners,
 * torches. Walls run along X with their outside at −Y.
 */

const TAU = Math.PI * 2;

const M = {
  stone: 0,
  joint: 1,
  trim: 2,
  roof: 3,
  wood: 4,
  iron: 5,
  pane: 6,
  moss: 7,
  snow: 8,
  cloth: 9,
  cloth_b: 10,
} as const;
const CASTLE_SLOTS: readonly SetToken[] = [
  'stone',
  'stone_b',
  'stone_c',
  'roof_b',
  'timber',
  'iron',
  'glass',
  'moss',
  'snow',
  'band',
  'sign',
];

interface MasonryOptions {
  /** Width and height of the face, size of a block. */
  w: number;
  h: number;
  block: number;
  row: number;
  /** Place on the face at u (0..w), v (0..h), `d` out of it. */
  at: (u: number, v: number, d: number) => Vec3;
  /** Whether there is stone. */
  solid: (u: number, v: number) => boolean;
  rng: Rng;
  /** Runs round, no ends. */
  round?: boolean;
  /** 0 clean, 1 much moss. */
  moss: number;
  snow: number;
  /** Thickness behind the face, for the tops and the broken ends. */
  thick: number;
  back?: boolean;
}

/** A face of cut stones in courses; where stone is missing its tops and ends show. */
function masonry(b: Shape, o: MasonryOptions): void {
  const { at, solid, rng } = o;
  const rows = Math.max(1, Math.round(o.h / o.row));
  const row = o.h / rows;
  const n = Math.max(1, Math.round(o.w / o.block));
  const block = o.w / n;
  const quad = (p: Vec3[], mat: number, s: number) => {
    b.tint(s);
    const v = p.map((q) => b.vert(q));
    b.face(o.back ? v.reverse() : v, mat, false);
  };
  for (let j = 0; j < rows; j++) {
    const shift = j % 2 && !o.round ? 0.5 : 0;
    const turn = o.round && j % 2 ? 0.5 : 0;
    const [v0, v1] = [j * row, (j + 1) * row];
    for (let i = 0; i < n + (shift ? 1 : 0); i++) {
      const u0 = Math.max(0, (i - shift + turn) * block);
      const u1 = o.round ? (i + turn + 1) * block : Math.min(o.w, (i - shift + 1) * block);
      const um = (u0 + u1) / 2;
      const vm = (v0 + v1) / 2;
      const s = rng.range(0.76, 1);
      const green = rng.next() < o.moss * (0.08 + 0.92 * smoothstep(0.3, 0, vm / o.h)) * 1.2;
      const e = 0.018 + 0.03 * rng.next();
      if (!solid(um, vm)) continue;
      quad([at(u0, v0, 0), at(u1, v0, 0), at(u1, v1, 0), at(u0, v1, 0)], M.joint, 0.72);
      const g = 0.012;
      quad(
        [at(u0 + g, v0 + g, e), at(u1 - g, v0 + g, e), at(u1 - g, v1 - g, e), at(u0 + g, v1 - g, e)],
        green ? M.moss : M.stone,
        s,
      );
      const up = !solid(um, v1 + row / 2);
      const l = !o.round && (u0 < 1e-6 || !solid(u0 - block / 2, vm));
      const r = !o.round && (u1 > o.w - 1e-6 || !solid(u1 + block / 2, vm));
      const t = o.thick;
      if (up || (o.round && !solid(um, v1 + row / 2)))
        quad(
          [at(u0, v1, e), at(u1, v1, e), at(u1, v1, -t), at(u0, v1, -t)],
          o.snow > 0.3 ? M.snow : green || rng.next() < o.moss * 0.7 ? M.moss : M.stone,
          s,
        );
      if (l) quad([at(u0, v0, -t), at(u0, v0, e), at(u0, v1, e), at(u0, v1, -t)], M.stone, s * 0.9);
      if (r) quad([at(u1, v0, e), at(u1, v0, -t), at(u1, v1, -t), at(u1, v1, e)], M.stone, s * 0.9);
    }
  }
  b.tint(1);
}

/** Broken top of a ruined wall: how much of the height stands at u (0..1). */
function brokenTop(seedOf: number, ruin: number): (u: number) => number {
  const noise = new GradientNoise(seedOf * 977 + 5);
  return (u) =>
    ruin <= 0
      ? 1
      : Math.max(0.08, 1 - ruin * (0.45 + 0.75 * noise.fractal(u * 0.32, 3.3, 1.7, { octaves: 3 }) * 1.4));
}

/** The merlons of a wall top: whether there is stone at u above the walk. */
const merlon = (u: number, step = 1.5): boolean => (((u % step) + step) % step) / step < 0.6;

function buildCastleWall(o: {
  length: number;
  height: number;
  thickness: number;
  ruin: number;
  moss: number;
  snow: number;
  slits: boolean;
  seed: number;
}): Shape {
  const b = new Shape();
  const rng = new Rng(o.seed, 0x6377);
  const L = o.length;
  const T = o.thickness / 2;
  const row = 0.42;
  const crest = o.ruin > 0.15 ? 0 : 0.95;
  const H = Math.round((o.height + crest) / row) * row;
  const walk = H - crest;
  const top = brokenTop(o.seed, o.ruin);
  const slit = (u: number, v: number): boolean =>
    o.slits && Math.abs(((u + 100) % 4) - 2) < 0.24 && Math.abs(v - walk * 0.55) < 0.62;
  const solid = (u: number, v: number): boolean =>
    v > 0 && v < H * (o.ruin > 0 ? top(u) : 1) && (v < walk || merlon(u));
  const face = (back: boolean, thick: number, test: (u: number, v: number) => boolean) =>
    masonry(b, {
      w: L,
      h: H,
      block: 0.75,
      row,
      at: (u, v, d) => (back ? [u - L / 2, T + d, v] : [u - L / 2, -T - d, v]),
      solid: test,
      rng,
      moss: o.moss,
      snow: o.snow,
      thick,
      back,
    });
  if (o.ruin > 0.15) {
    face(false, o.thickness, solid);
    face(true, 0, solid);
  } else {
    // the outside with its merlons, the walk behind them, the inside up to the walk
    face(false, 0.45, solid);
    face(true, o.thickness - 0.3, (u, v) => v > 0 && v < walk);
    // back of the merlons
    for (let u = 0; u < L; u += 1.5) {
      const e = Math.min(L, u + 0.9);
      addBox(b, [u - L / 2, -T, walk], [e - L / 2, -T + 0.45, H], { mat: M.stone, smooth: false });
      addBevelBox(b, [u - L / 2 - 0.05, -T - 0.08, H], [e - L / 2 + 0.05, -T + 0.52, H + 0.1], 0.03, {
        mat: o.snow > 0.3 ? M.snow : M.trim,
      });
    }
    addBox(b, [-L / 2, -T, walk - 0.1], [L / 2, T, walk], {
      mat: o.snow > 0.3 ? M.snow : M.trim,
      smooth: false,
    });
    // a ledge under the merlons
    addBevelBox(b, [-L / 2, -T - 0.16, walk - 0.28], [L / 2, -T, walk - 0.08], 0.04, { mat: M.trim });
    if (o.slits)
      for (let u = 2; u < L; u += 4)
        for (const q of [-1, 1])
          if (slit(u, walk * 0.55))
            addBox(
              b,
              [u - L / 2 - 0.07, q * (T + 0.052) - 0.004, walk * 0.55 - 0.55],
              [u - L / 2 + 0.07, q * (T + 0.052) + 0.004, walk * 0.55 + 0.55],
              { mat: M.iron },
            );
  }
  // a sloping foot
  if (o.ruin < 0.6) {
    const f = b.vertexCount;
    b.tint(0.82);
    for (const q of [-1, 1])
      addPrism(
        b,
        [
          [-L / 2, q * T],
          [L / 2, q * T],
          [L / 2, q * (T + 0.22)],
          [-L / 2, q * (T + 0.22)],
        ],
        0,
        0.5,
        { mat: M.trim },
      );
    b.tint(1);
    b.paint(f, () => 1);
  }
  b.ground(0, 0.72, 0, 1.6);
  return b;
}

function buildCastleTower(o: {
  radius: number;
  height: number;
  roof: 'CONE' | 'OPEN';
  ruin: number;
  moss: number;
  snow: number;
  lit: boolean;
  door: boolean;
  flag: boolean;
  seed: number;
}): Shape {
  const b = new Shape();
  const rng = new Rng(o.seed, 0x6374);
  const R = o.radius;
  const row = 0.42;
  const H = Math.round(o.height / row) * row;
  const round = TAU * R;
  const top = brokenTop(o.seed + 3, o.ruin);
  const at =
    (r: number, back = false) =>
    (u: number, v: number, d: number): Vec3 => {
      const a = -Math.PI / 2 + ((back ? -u : u) / round) * TAU;
      const q = r * (1 + 0.1 * smoothstep(1.8, 0, v)) + d;
      return [Math.cos(a) * q, Math.sin(a) * q, v];
    };
  const stands = (u: number, v: number): boolean => v > 0 && v < H * top(((u % round) + round) % round);
  masonry(b, {
    w: round,
    h: H,
    block: round / Math.max(10, Math.round(round / 0.8)),
    row,
    at: at(R),
    solid: stands,
    rng,
    round: true,
    moss: o.moss,
    snow: o.snow,
    thick: o.ruin > 0.1 ? 0.7 : 0.1,
  });
  if (o.ruin > 0.1) {
    // one sees into it
    const inner = (u: number, v: number, d: number): Vec3 => {
      const a = -Math.PI / 2 + (u / round) * TAU;
      return [Math.cos(a) * (R - 0.7 - d), Math.sin(a) * (R - 0.7 - d), v];
    };
    masonry(b, {
      w: round,
      h: H,
      block: round / Math.max(10, Math.round(round / 1.1)),
      row: row * 2,
      at: inner,
      solid: stands,
      rng,
      round: true,
      moss: o.moss * 0.6,
      snow: 0,
      thick: 0,
      back: true,
    });
  } else {
    // a wider head on corbels
    const n = Math.max(10, Math.round(round / 0.95));
    const r1 = R + 0.38;
    for (let i = 0; i < n; i++) {
      const a = (i / n) * TAU;
      const c: Vec2 = [Math.cos(a), Math.sin(a)];
      addBeam(
        b,
        [c[0] * (R - 0.05), c[1] * (R - 0.05), H - 0.55],
        [c[0] * r1, c[1] * r1, H - 0.12],
        0.26,
        0.3,
        { mat: M.trim },
      );
    }
    addDrum(b, [0, 0, H - 0.05], r1 + 0.04, r1 + 0.04, 0.3, Math.max(20, n), { mat: M.trim, chamfer: 0.05 });
    const z1 = H + 0.25;
    const open = o.roof === 'OPEN';
    const crown = open ? 1.1 : 1.7;
    masonry(b, {
      w: TAU * r1,
      h: crown,
      block: 0.7,
      row: open ? 0.55 : 0.42,
      at: (u, v, d) => {
        const a = u / r1;
        return [Math.cos(a) * (r1 + d), Math.sin(a) * (r1 + d), z1 + v];
      },
      solid: (u, v) =>
        v > 0 &&
        v < crown &&
        (!open || v < 0.5 || merlon(u, (TAU * r1) / Math.max(5, Math.round((TAU * r1) / 1.5)))),
      rng,
      round: true,
      moss: o.moss * 0.4,
      snow: open ? o.snow : 0,
      thick: 0.4,
    });
    if (open) {
      // the inside of the crown
      b.tint(0.8);
      addTube(
        b,
        arc(0, 0, r1 - 0.36, 0, TAU * (23 / 24), 23).map(([x, y]): Vec3 => [x, y, z1 + 0.25]),
        0.1,
        4,
        { mat: M.stone, cyclic: true },
      );
      b.tint(1);
      addDrum(b, [0, 0, z1 - 0.02], r1 - 0.2, r1 - 0.2, 0.06, 20, { mat: o.snow > 0.3 ? M.snow : M.trim });
    } else {
      // small windows under the roof
      for (let i = 0; i < 6; i++) {
        const a = -Math.PI / 2 + (i / 6) * TAU;
        const s = b.vertexCount;
        addBox(b, [-0.2, -0.05, z1 + 0.5], [0.2, 0.02, z1 + 1.25], { mat: M.pane });
        addBox(b, [-0.3, -0.07, z1 + 0.4], [0.3, 0.02, z1 + 0.5], { mat: M.trim });
        b.place(s, [Math.cos(a) * (r1 + 0.05), Math.sin(a) * (r1 + 0.05), 0], a + Math.PI / 2);
      }
      const e = r1 + 0.5;
      const rh = R * 2.1 + 1;
      const rows = 9;
      for (let j = 0; j < rows; j++) {
        const [t0, t1] = [j / rows, (j + 1) / rows];
        const rad = (t: number) => e * (1 - t) ** 1.12;
        b.tint(0.82 + (0.18 * ((j * 7) % 3)) / 2);
        addLathe(
          b,
          [
            [rad(t0) + 0.05, z1 + crown - 0.25 + rh * t0],
            [Math.max(0.02, rad(t1)), z1 + crown - 0.25 + rh * t1],
          ],
          24,
          { mat: o.snow > 0.3 && j % 4 !== 3 ? M.snow : M.roof, smooth: true },
        );
        b.tint(1);
      }
      const tip = z1 + crown - 0.25 + rh;
      addDrum(b, [0, 0, tip - 0.15], 0.05, 0.03, 1.4, 6, { mat: M.iron });
      addIcoSphere(b, [0, 0, tip + 0.25], [0.12, 0.12, 0.12], 1, { mat: M.cloth_b });
      if (o.flag) pennant(b, [0, 0, tip + 1.15], 1.5);
    }
  }
  // slits that climb with the stairs
  if (o.ruin < 0.5)
    for (let i = 0; i < Math.floor(H / 2.6); i++) {
      const a = -Math.PI / 2 + (i - 1) * 0.9;
      const z = 2.6 + i * 2.4;
      if (z > H - 1.4) break;
      const s = b.vertexCount;
      addBox(b, [-0.24, -0.09, z - 0.1], [0.24, 0.05, z], { mat: M.trim });
      addBox(b, [-0.2, -0.07, z], [0.2, 0.05, z + 1.05], { mat: M.trim });
      addBox(b, [-0.09, -0.08, z + 0.06], [0.09, 0, z + 0.96], { mat: M.pane });
      const r = R * (1 + 0.1 * smoothstep(1.8, 0, z)) + 0.02;
      b.place(s, [Math.cos(a) * r, Math.sin(a) * r, 0], a + Math.PI / 2);
    }
  if (o.door) {
    const s = b.vertexCount;
    archDoor(b, 1.05, 2.15, 0.2);
    b.place(s, [0, -R * 1.09, 0]);
  }
  b.ground(0, 0.74, 0, 2.2);
  return b;
}

function pennant(b: Shape, at: Vec3, l: number): void {
  const n = 6;
  const top: number[] = [];
  const low: number[] = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const y = 0.12 * Math.sin(t * 5) * t;
    b.tint(0.8 + 0.2 * Math.cos(t * 5));
    top.push(b.vert([at[0] + 0.03 + l * t, at[1] + y, at[2] - 0.12 * t]));
    low.push(b.vert([at[0] + 0.03 + l * t, at[1] + y, at[2] - 0.55 + 0.4 * t]));
  }
  b.tint(1);
  for (let i = 0; i < n; i++) {
    b.face([low[i], low[i + 1], top[i + 1], top[i]], M.cloth, true);
    b.face([top[i], top[i + 1], low[i + 1], low[i]], M.cloth, true);
  }
}

/** Outline of a doorway or window with a round (`point` 0) or pointed head: foot at z = 0. */
export function archLine(w: number, h: number, point = 0.5, n = 6): Vec2[] {
  const r = w / 2;
  const rise = r * (1 + point * 0.75);
  const spring = h - rise;
  const out: Vec2[] = [
    [-r, 0],
    [r, 0],
  ];
  for (let i = 0; i <= n; i++) {
    const t = (i / n) * (Math.PI / 2);
    out.push([r * Math.cos(t) ** (1 + point * 0.25), spring + rise * Math.sin(t) ** (1 - point * 0.18)]);
  }
  for (let i = n - 1; i >= 0; i--) {
    const [x, z] = out[2 + i];
    out.push([-x, z]);
  }
  return out;
}

/** A plank door in a frame of cut stones, its front at y = 0. */
function archDoor(b: Shape, w: number, h: number, deep: number): void {
  const inner = archLine(w, h);
  const outer = archLine(w + 0.44, h + 0.24);
  b.tint(0.95);
  addPanel(b, outer, -deep * 0.5, 0.3, { mat: M.trim });
  b.tint(1);
  addPanel(b, inner, -deep * 0.5 - 0.02, -deep * 0.5 + 0.02, { mat: M.wood });
  for (let i = 1; i < 5; i++) {
    const x = -w / 2 + (w * i) / 5;
    addBox(b, [x - 0.008, -deep * 0.5 - 0.028, 0.02], [x + 0.008, -deep * 0.5 - 0.018, h * 0.78], {
      mat: M.iron,
    });
  }
  for (const z of [0.4, h * 0.62])
    addBox(b, [-w / 2, -deep * 0.5 - 0.045, z], [w * 0.32, -deep * 0.5 - 0.018, z + 0.07], { mat: M.iron });
  addDrum(b, [w * 0.34, -deep * 0.5 - 0.06, h * 0.45], 0.05, 0.05, 0.03, 8, { mat: M.iron });
}

function buildGatehouse(o: {
  width: number;
  height: number;
  open: number;
  moss: number;
  snow: number;
  flag: boolean;
  seed: number;
}): Shape {
  const b = new Shape();
  const rng = new Rng(o.seed, 0x6368);
  const W = o.width;
  const D = 4.4;
  const row = 0.42;
  const H = Math.round(o.height / row) * row;
  const gate = { w: Math.min(3.2, W * 0.42), h: Math.min(3.9, H * 0.62) };
  const line = archLine(gate.w, gate.h, 0.2);
  const inGate = (x: number, z: number): boolean => {
    if (Math.abs(x) > gate.w / 2 || z > gate.h) return false;
    const spring = gate.h - (gate.w / 2) * 1.15;
    return z < spring || (x / (gate.w / 2)) ** 2 + ((z - spring) / (gate.h - spring)) ** 2 < 1;
  };
  const wallTop = (v: number, u: number) => v < H - 0.9 || merlon(u + 0.3, 1.45);
  for (const back of [false, true])
    masonry(b, {
      w: W,
      h: H,
      block: 0.75,
      row,
      at: (u, v, d) => (back ? [u - W / 2, D / 2 + d, v] : [u - W / 2, -D / 2 - d, v]),
      solid: (u, v) => v > 0 && v < H && wallTop(v, u) && !inGate(u - W / 2, v - 0.1),
      rng,
      moss: o.moss,
      snow: o.snow,
      thick: 0.45,
      back,
    });
  for (const q of [-1, 1])
    masonry(b, {
      w: D,
      h: H,
      block: 0.75,
      row,
      at: (u, v, d) => [q * (W / 2 + d), q > 0 ? u - D / 2 : D / 2 - u, v],
      solid: (u, v) => v > 0 && v < H && wallTop(v, u),
      rng,
      moss: o.moss,
      snow: o.snow,
      thick: 0.45,
    });
  addBox(b, [-W / 2, -D / 2, H - 1.1], [W / 2, D / 2, H - 1], { mat: M.trim, smooth: false });
  // vault of the passage
  for (let i = 1; i < line.length; i++) {
    const [p, q] = [line[i], line[(i + 1) % line.length]];
    b.tint(0.55 + 0.1 * (i % 2));
    b.face(
      [
        b.vert([p[0], -D / 2, p[1]]),
        b.vert([p[0], D / 2, p[1]]),
        b.vert([q[0], D / 2, q[1]]),
        b.vert([q[0], -D / 2, q[1]]),
      ],
      M.stone,
      false,
    );
  }
  b.tint(1);
  // wedge stones round the arch
  for (const y of [-D / 2, D / 2])
    for (let i = 1; i < line.length; i++) {
      const [p, q] = [line[i], line[(i + 1) % line.length]];
      const c: Vec2 = [0, gate.h - gate.w * 0.6];
      const out = (v: Vec2): Vec2 => {
        if (v[1] < c[1]) return [v[0] + Math.sign(v[0]) * 0.42, v[1]];
        const l = Math.hypot(v[0] - c[0], v[1] - c[1]) || 1;
        return [v[0] + ((v[0] - c[0]) / l) * 0.42, v[1] + ((v[1] - c[1]) / l) * 0.42];
      };
      b.tint(i % 2 ? 0.9 : 1);
      const parts = Math.max(1, Math.round(Math.hypot(q[0] - p[0], q[1] - p[1]) / 0.6));
      for (let k = 0; k < parts; k++) {
        const m = (t: number): Vec2 => [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t];
        const [a, e] = [m(k / parts), m((k + 1) / parts)];
        b.tint(rng.range(0.84, 1));
        addPanel(b, [a, out(a), out(e), e], y - 0.09, y + 0.09, { mat: M.trim });
      }
    }
  b.tint(1);
  // the grating: open 1 hangs up in the arch
  const lift = gate.h * 0.86 * o.open;
  const bars = Math.round(gate.w / 0.42);
  for (let i = 0; i <= bars; i++) {
    const x = -gate.w / 2 + (gate.w * i) / bars;
    const zTop = Math.min(gate.h, gate.h + lift);
    if (zTop - lift - 0.05 > 0.05)
      addBox(b, [x - 0.04, -0.9, 0.05 + lift], [x + 0.04, -0.82, zTop], { mat: M.iron });
    addLathe(
      b,
      [
        [0, lift - 0.12],
        [0.06, lift + 0.06],
      ],
      4,
      { mat: M.iron },
    );
    const v = b.vertexCount;
    for (let k = v - 5; k < v; k++)
      if (k >= 0) {
        b.positions[k * 3] += x;
        b.positions[k * 3 + 1] -= 0.86;
      }
  }
  for (let z = lift + 0.35; z < gate.h; z += 0.5)
    addBox(b, [-gate.w / 2, -0.93, z], [gate.w / 2, -0.88, z + 0.07], { mat: M.iron });
  // turrets at the corners, banners between
  for (const q of [-1, 1]) {
    const t = b.vertexCount;
    addDrum(b, [0, 0, H - 2.4], 0.35, 0.85, 0.7, 12, { mat: M.trim });
    masonry(b, {
      w: TAU * 0.85,
      h: 2.8,
      block: 0.6,
      row: 0.4,
      at: (u, v, d) => [Math.cos(u / 0.85) * (0.85 + d), Math.sin(u / 0.85) * (0.85 + d), H - 1.7 + v],
      solid: (_u, v) => v > 0 && v < 2.8,
      rng,
      round: true,
      moss: 0,
      snow: 0,
      thick: 0.1,
    });
    addBox(b, [-0.1, -0.92, H - 0.4], [0.1, -0.8, H + 0.4], { mat: M.pane });
    addLathe(
      b,
      [
        [1.12, H + 1],
        [0.5, H + 2.2],
        [0, H + 3.2],
      ],
      14,
      { mat: o.snow > 0.3 ? M.snow : M.roof, smooth: false },
    );
    if (o.flag) {
      addDrum(b, [0, 0, H + 3], 0.03, 0.02, 1.3, 5, { mat: M.iron });
      pennant(b, [0, 0, H + 4.2], 1.1);
    }
    b.place(t, [q * (W / 2 - 0.1), -D / 2 + 0.1, 0]);
  }
  b.ground(0, 0.74, 0, 1.8);
  return b;
}

/** Windows and doors across the front of the main building: an odd number, the door in the middle. */
export const keepBays = (w: number): number => Math.max(3, Math.round(w / 3.6 / 2 - 0.5) * 2 + 1);

function buildKeep(o: {
  width: number;
  depth: number;
  height: number;
  moss: number;
  snow: number;
  lit: boolean;
  flag: boolean;
  seed: number;
}): Shape {
  const b = new Shape();
  const rng = new Rng(o.seed, 0x6b70);
  const [W, D] = [o.width, o.depth];
  const row = 0.48;
  const H = Math.round(o.height / row) * row;
  const side = (w: number, d: number, yaw: number, frontSide: boolean) => {
    const s = b.vertexCount;
    masonry(b, {
      w,
      h: H,
      block: 0.95,
      row,
      at: (u, v, k) => [u - w / 2, -k, v],
      solid: (_u, v) => v > 0 && v < H,
      rng,
      moss: o.moss,
      snow: 0,
      thick: 0,
    });
    // buttresses, windows with pointed heads, a row of small ones under the eaves
    const n = frontSide ? keepBays(w) : Math.max(2, Math.round(w / 3.6));
    const step = w / n;
    for (let i = 0; i <= n; i++) {
      const x = -w / 2 + i * step;
      b.tint(0.92);
      addPrism(
        b,
        [
          [x - 0.42, 0],
          [x - 0.42, -0.75],
          [x + 0.42, -0.75],
          [x + 0.42, 0],
        ],
        0,
        H * 0.62,
        { mat: M.trim },
      );
      addPrism(
        b,
        [
          [x - 0.34, 0],
          [x - 0.34, -0.45],
          [x + 0.34, -0.45],
          [x + 0.34, 0],
        ],
        H * 0.62,
        H * 0.9,
        { mat: M.trim },
      );
      b.tint(1);
    }
    for (let i = 0; i < n; i++) {
      const x = -w / 2 + (i + 0.5) * step;
      if (frontSide && i === (n - 1) / 2) continue;
      const q = b.vertexCount;
      const wh = Math.min(3.1, H * 0.34);
      addPanel(b, archLine(1.5, wh + 0.3), -0.12, 0.05, { mat: M.trim });
      addPanel(b, archLine(1.08, wh), -0.15, -0.1, { mat: M.pane });
      addBox(b, [-0.035, -0.19, 0], [0.035, -0.14, wh * 0.96], { mat: M.trim });
      for (const z of [wh * 0.35, wh * 0.66])
        addBox(b, [-0.5, -0.19, z], [0.5, -0.14, z + 0.06], { mat: M.trim });
      b.place(q, [x, 0, H * 0.42]);
      const r = b.vertexCount;
      addPanel(b, archLine(0.6, 0.95), -0.09, 0.05, { mat: M.trim });
      addPanel(b, archLine(0.4, 0.8), -0.11, -0.08, { mat: M.pane });
      b.place(r, [x, 0, H - 1.7]);
    }
    addBevelBox(b, [-w / 2 - 0.2, -0.22, H - 0.36], [w / 2 + 0.2, 0.1, H], 0.05, { mat: M.trim });
    b.place(s, [Math.sin(yaw) * (d / 2), -Math.cos(yaw) * (d / 2), 0], yaw);
  };
  side(W, D, 0, true);
  side(W, D, Math.PI, false);
  side(D, W, Math.PI / 2, false);
  side(D, W, -Math.PI / 2, false);
  // hall roof, steep, its gables at the sides
  const e = 0.5;
  const rh = D * 0.62;
  const rows = 10;
  for (const q of [-1, 1])
    for (let j = 0; j < rows; j++) {
      const [t0, t1] = [j / rows, (j + 1) / rows];
      const p = (x: number, t: number, up: number): Vec3 => [
        x,
        q * (D / 2 + e) * (1 - t),
        H - 0.05 + rh * t + up,
      ];
      b.tint(0.8 + 0.2 * rng.next());
      const v = [
        p(-W / 2 - e, t0, 0.1),
        p(W / 2 + e, t0, 0.1),
        p(W / 2 + e, t1, 0.02),
        p(-W / 2 - e, t1, 0.02),
      ].map((c) => b.vert(c));
      b.face(q < 0 ? v : v.reverse(), o.snow > 0.3 && j % 5 !== 4 ? M.snow : M.roof, false);
    }
  b.tint(0.95);
  for (const q of [-1, 1])
    addPrism(
      b,
      [
        [-D / 2, H - 0.05],
        [D / 2, H - 0.05],
        [0, H + rh * 0.97],
      ],
      q * (W / 2) - 0.15,
      q * (W / 2) + 0.15,
      { mat: M.stone, matrix: [0, 1, 0, 0, 0, 0, 1, 0, 1, 0, 0, 0, 0, 0, 0, 1] },
    );
  b.tint(1);
  addBeam(b, [-W / 2 - e, 0, H + rh], [W / 2 + e, 0, H + rh], 0.24, 0.24, { mat: M.trim });
  // stairs and the great door
  const door = b.vertexCount;
  archDoor(b, 1.9, 3.1, 0.3);
  b.place(door, [0, -D / 2 - 0.05, 0.72]);
  for (let i = 0; i < 4; i++)
    addBevelBox(
      b,
      [-1.9 + i * 0.12, -D / 2 - 1.9 + i * 0.36, 0],
      [1.9 - i * 0.12, -D / 2, 0.18 * (i + 1)],
      0.03,
      { mat: M.trim },
    );
  if (o.flag)
    for (const q of [-1, 1]) {
      addDrum(b, [q * (W / 2 + e), 0, H + rh], 0.05, 0.03, 2.4, 6, { mat: M.iron });
      pennant(b, [q * (W / 2 + e), 0, H + rh + 2.3], 1.7);
    }
  b.ground(0, 0.76, 0, 2.4);
  return b;
}

// ---------------------------------------------------------------- columns and arches

function buildColumn(o: {
  height: number;
  radius: number;
  broken: number;
  fluted: boolean;
  moss: number;
  seed: number;
}): Shape {
  const b = new Shape();
  const rng = new Rng(o.seed, 0x636f);
  const R = o.radius;
  const [stone, trim, moss] = [0, 1, 2];
  addBevelBox(b, [-R * 1.4, -R * 1.4, 0], [R * 1.4, R * 1.4, R * 0.5], 0.04, { mat: trim });
  addLathe(
    b,
    [
      [R * 1.34, R * 0.5],
      [R * 1.4, R * 0.62],
      [R * 1.28, R * 0.78],
      [R * 1.08, R * 0.82],
      [R * 1.12, R * 0.95],
      [R, R * 1.05],
    ],
    20,
    { mat: trim, smooth: true },
  );
  const z0 = R * 1.05;
  const H = o.height - R * 1.3;
  const h = Math.max(R, (H - z0) * (1 - o.broken));
  const n = o.fluted ? 32 : 18;
  const parts = Math.max(1, Math.round(h / (R * 2.6)));
  for (let j = 0; j < parts; j++) {
    const [a, e] = [z0 + (h * j) / parts, z0 + (h * (j + 1)) / parts - 0.02];
    const last = j === parts - 1 && o.broken > 0;
    b.tint(rng.range(0.84, 1));
    const rad = (z: number) => R * (1 - 0.12 * ((z - z0) / Math.max(0.1, H - z0)));
    const ring = (z: number, cut: boolean) =>
      Array.from({ length: n }, (_, i): Vec3 => {
        const t = (i / n) * TAU;
        const q = rad(z) * (o.fluted && i % 2 ? 0.92 : 1);
        return [
          Math.cos(t) * q,
          Math.sin(t) * q,
          cut ? z - R * (0.5 + 0.6 * Math.cos(t + o.seed) + rng.range(0, 0.35)) : z,
        ];
      });
    const base = b.vertexCount;
    const lo = ring(a, false);
    const hi = ring(e, last);
    for (const q of [...lo, ...hi]) b.vert(q);
    for (let i = 0; i < n; i++)
      b.face(
        [base + i, base + ((i + 1) % n), base + n + ((i + 1) % n), base + n + i],
        o.moss > rng.next() * 1.6 && last ? moss : stone,
        !o.fluted,
      );
    if (last) {
      const c = b.vert([0, 0, e - R * 0.45]);
      for (let i = 0; i < n; i++) b.face([base + n + i, base + n + ((i + 1) % n), c], stone, false);
    }
  }
  b.tint(1);
  if (o.broken <= 0) {
    addLathe(
      b,
      [
        [R * 0.88, H],
        [R * 1.05, H + R * 0.12],
        [R * 0.95, H + R * 0.25],
        [R * 1.35, H + R * 0.75],
        [R * 1.4, H + R * 0.85],
      ],
      20,
      { mat: trim, smooth: true },
    );
    addBevelBox(b, [-R * 1.5, -R * 1.5, H + R * 0.85], [R * 1.5, R * 1.5, H + R * 1.3], 0.04, { mat: trim });
  }
  b.ground(0, 0.78, 0, 1.2);
  return b;
}

/** A free arch of a ruined hall: two piers and what is left of the pointed arch between them. */
function buildArch(o: { width: number; height: number; broken: number; moss: number; seed: number }): Shape {
  const b = new Shape();
  const rng = new Rng(o.seed, 0x6172);
  const [stone, trim, moss] = [0, 1, 2];
  const w = o.width;
  const t = 0.42;
  const line = archLine(w, o.height, 0.8, 9);
  const c: Vec2 = [0, o.height - w * 0.7];
  const out = (v: Vec2): Vec2 => {
    if (v[1] < c[1]) return [v[0] + Math.sign(v[0]) * 0.62, v[1]];
    const l = Math.hypot(v[0], v[1] - c[1]) || 1;
    return [v[0] + (v[0] / l) * 0.55, v[1] + ((v[1] - c[1]) / l) * 0.55];
  };
  const n = line.length - 1;
  for (let i = 1; i < n + 1; i++) {
    const [p, q] = [line[i], line[(i + 1) % line.length]];
    const parts = Math.max(1, Math.round(Math.hypot(q[0] - p[0], q[1] - p[1]) / 0.55));
    for (let k = 0; k < parts; k++) {
      const m = (u: number): Vec2 => [p[0] + (q[0] - p[0]) * u, p[1] + (q[1] - p[1]) * u];
      const [a, e] = [m(k / parts), m((k + 1) / parts)];
      const z = (a[1] + e[1]) / 2;
      // the middle has fallen
      if (
        o.broken > 0 &&
        z > c[1] &&
        a[0] * (o.seed % 2 ? 1 : -1) < w * (o.broken - 0.35) &&
        a[0] * (o.seed % 2 ? 1 : -1) > -w * 0.42 * o.broken - 0.05
      )
        continue;
      b.tint(rng.range(0.8, 1));
      const d = t * rng.range(0.94, 1.05);
      addPanel(b, [a, out(a), out(e), e], -d, d, {
        mat: rng.next() < o.moss * 0.35 ? moss : k % 3 === 0 ? trim : stone,
      });
    }
  }
  b.tint(1);
  for (const q of [-1, 1]) {
    addBevelBox(b, [q * (w / 2 + 0.3) - 0.5, -t - 0.14, 0], [q * (w / 2 + 0.3) + 0.5, t + 0.14, 0.4], 0.05, {
      mat: trim,
    });
    addBevelBox(
      b,
      [q * (w / 2 + 0.3) - 0.44, -t - 0.09, c[1] - 0.15],
      [q * (w / 2 + 0.3) + 0.44, t + 0.09, c[1] + 0.08],
      0.04,
      { mat: trim },
    );
  }
  b.ground(0, 0.78, 0, 1.4);
  return b;
}

function buildBanner(o: {
  width: number;
  length: number;
  device: 'STAR' | 'CROWN' | 'WAVES' | 'TREE';
}): Shape {
  const b = new Shape();
  const [cloth, rim, dev, pole] = [0, 1, 2, 3];
  const [w, l] = [o.width / 2, o.length];
  addBoxBetween(b, [-w - 0.15, -0.1, 0], [w + 0.15, -0.1, 0], 0.045, 0.045, [0, 0, 1], { mat: pole });
  for (const q of [-1, 1]) {
    addBoxBetween(b, [q * w * 0.7, 0, 0.02], [q * w * 0.7, -0.1, 0.02], 0.03, 0.03, [0, 0, 1], { mat: pole });
    addIcoSphere(b, [q * (w + 0.18), -0.1, 0], [0.05, 0.05, 0.05], 1, { mat: dev });
  }
  const nx = 6;
  const nz = 8;
  const y = (x: number, z: number) => -0.1 - 0.05 * Math.sin((x / w) * 4) * (0.25 + 0.75 * (-z / l));
  const base = b.vertexCount;
  for (let j = 0; j <= nz; j++)
    for (let i = 0; i <= nx; i++) {
      const x = -w + (2 * w * i) / nx;
      const tail = l * (1 - 0.17 * (1 - Math.abs(x) / w));
      const z = -(tail * j) / nz;
      b.tint(0.86 + 0.14 * Math.cos((x / w) * 4));
      b.vert([x, y(x, z), z]);
    }
  b.tint(1);
  const W = nx + 1;
  for (let j = 0; j < nz; j++)
    for (let i = 0; i < nx; i++) {
      const a = base + j * W + i;
      const mat = i === 0 || i === nx - 1 || j === nz - 1 ? rim : cloth;
      b.face([a + W, a + W + 1, a + 1, a], mat, true);
      b.face([a, a + 1, a + W + 1, a + W], mat, true);
    }
  const flat = (pts: Vec2[]) => {
    const v = pts.map(([x, z]) => b.vert([x * w, y(x * w, z * w - l * 0.42) - 0.012, z * w - l * 0.42]));
    b.face(v, dev, false);
  };
  if (o.device === 'STAR')
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * TAU + Math.PI / 2;
      const p = (r: number, t: number): Vec2 => [Math.cos(t) * r, Math.sin(t) * r];
      flat([[0, 0], p(0.2, a - 0.5), p(0.62, a), p(0.2, a + 0.5)]);
    }
  else if (o.device === 'CROWN')
    flat(
      [
        [-0.5, -0.3],
        [0.5, -0.3],
        [0.62, 0.35],
        [0.28, 0],
        [0, 0.5],
        [-0.28, 0],
        [-0.62, 0.35],
      ].map((q) => q as Vec2),
    );
  else if (o.device === 'WAVES')
    for (let k = 0; k < 3; k++)
      for (let i = 0; i < 4; i++)
        flat([
          [-0.6 + i * 0.3, 0.34 - k * 0.36],
          [-0.45 + i * 0.3, 0.2 - k * 0.36],
          [-0.3 + i * 0.3, 0.34 - k * 0.36],
          [-0.45 + i * 0.3, 0.46 - k * 0.36],
        ]);
  else {
    flat([
      [-0.08, -0.6],
      [0.08, -0.6],
      [0.08, 0],
      [-0.08, 0],
    ]);
    for (const [x, z, r] of [
      [0, 0.32, 0.34],
      [-0.32, 0.05, 0.25],
      [0.32, 0.05, 0.25],
    ])
      flat(arc(x, z, r, 0, TAU * 0.92, 11));
  }
  return b;
}

/** Tongues of fire over a point: slots of the outer and the hot inner ones. */
export function setFlame(b: Shape, at: Vec3, h: number, mats: [number, number]): void {
  for (const [k, m, turn] of [
    [1, mats[0], 0],
    [0.62, mats[1], 0.4],
  ] as const)
    for (let i = 0; i < 3; i++) {
      const a = turn + (i / 3) * TAU;
      const s = b.vertexCount;
      const q = h * k * (1 - i * 0.16);
      addLathe(
        b,
        [
          [0, 0],
          [q * 0.17, q * 0.18],
          [q * 0.15, q * 0.42],
          [q * 0.05, q * 0.8],
          [0, q],
        ],
        6,
        { mat: m, smooth: true },
      );
      b.place(s, [at[0] + Math.cos(a) * h * 0.1, at[1] + Math.sin(a) * h * 0.1, at[2]], a);
    }
}

function buildTorch(o: { lit: boolean }): Shape {
  const b = new Shape();
  const [iron, wood, fire, hot] = [0, 1, 2, 3];
  addBevelBox(b, [-0.06, -0.03, -0.2], [0.06, 0, 0.12], 0.01, { mat: iron });
  addTube(
    b,
    [
      [0, -0.02, -0.12],
      [0, -0.16, -0.14],
      [0, -0.22, 0],
    ],
    0.018,
    5,
    { mat: iron },
  );
  addDrum(b, [0, -0.22, -0.32], 0.022, 0.035, 0.5, 7, { mat: wood });
  addLathe(
    b,
    [
      [0.03, 0.02],
      [0.085, 0.12],
      [0.09, 0.22],
      [0.07, 0.2],
    ],
    8,
    { mat: iron },
  );
  const v = b.vertexCount;
  for (let i = v - 32; i < v; i++) b.positions[i * 3 + 1] -= 0.22;
  if (o.lit) setFlame(b, [0, -0.22, 0.17], 0.42, [fire, hot]);
  return b;
}

function buildBrazier(o: { height: number; lit: boolean }): Shape {
  const b = new Shape();
  const [iron, coal, fire, hot] = [0, 1, 2, 3];
  const H = o.height;
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * TAU + 0.3;
    addBeam(
      b,
      [Math.cos(a) * 0.34, Math.sin(a) * 0.34, 0],
      [Math.cos(a) * 0.16, Math.sin(a) * 0.16, H * 0.94],
      0.04,
      0.04,
      { mat: iron },
    );
  }
  addTube(
    b,
    arc(0, 0, 0.26, 0, TAU * (11 / 12), 11).map(([x, y]): Vec3 => [x, y, H * 0.4]),
    0.016,
    4,
    { mat: iron, cyclic: true },
  );
  addLathe(
    b,
    [
      [0.05, H * 0.82],
      [0.26, H * 0.88],
      [0.38, H * 1.06],
      [0.41, H * 1.06],
      [0.4, H * 1.02],
      [0.36, H * 1.02],
      [0.24, H * 0.95],
      [0, H * 0.93],
    ],
    14,
    { mat: iron },
  );
  const rng = new Rng(3, 0x636c);
  for (let i = 0; i < 14; i++) {
    const a = rng.range(0, TAU);
    const r = rng.range(0, 0.28);
    addBevelBox(
      b,
      [Math.cos(a) * r - 0.05, Math.sin(a) * r - 0.05, H * 0.97],
      [Math.cos(a) * r + 0.05, Math.sin(a) * r + 0.05, H * 1.04 + rng.range(0, 0.05)],
      0.02,
      { mat: o.lit && i % 2 ? hot : coal },
    );
  }
  if (o.lit) setFlame(b, [0, 0, H], 0.75, [fire, hot]);
  return b;
}

function buildThrone(o: { height: number }): Shape {
  const b = new Shape();
  const [wood, cloth, gold] = [0, 1, 2];
  const H = o.height;
  addBevelBox(b, [-0.5, -0.42, 0], [0.5, 0.42, 0.12], 0.02, { mat: wood });
  addBevelBox(b, [-0.42, -0.36, 0.12], [0.42, 0.34, 0.42], 0.02, { mat: wood });
  addBevelBox(b, [-0.36, -0.38, 0.42], [0.36, 0.3, 0.52], 0.04, { mat: cloth });
  const back: Vec2[] = [
    [-0.44, 0.42],
    [0.44, 0.42],
    [0.44, H * 0.82],
    [0.24, H * 0.9],
    [0, H],
    [-0.24, H * 0.9],
    [-0.44, H * 0.82],
  ];
  addPanel(b, back, 0.28, 0.4, { mat: wood });
  addPanel(
    b,
    back.map(([x, z]): Vec2 => [x * 0.76, 0.55 + (z - 0.42) * 0.84]),
    0.25,
    0.3,
    { mat: cloth },
  );
  for (const q of [-1, 1]) {
    addBevelBox(b, [q * 0.42 - 0.05, -0.38, 0.42], [q * 0.42 + 0.05, 0.3, 0.74], 0.02, { mat: wood });
    addBevelBox(b, [q * 0.42 - 0.07, -0.42, 0.74], [q * 0.42 + 0.07, 0.3, 0.8], 0.02, { mat: gold });
    addIcoSphere(b, [q * 0.42, -0.4, 0.84], [0.07, 0.07, 0.07], 1, { mat: gold });
    addIcoSphere(b, [q * 0.44, 0.34, H * 0.84 + 0.06], [0.07, 0.07, 0.09], 1, { mat: gold });
  }
  addIcoSphere(b, [0, 0.34, H + 0.08], [0.09, 0.09, 0.12], 1, { mat: gold });
  return b;
}

/** A figure of stone on a pedestal: somebody in a cloak with a staff or sword, only hinted at. */
function buildStatue(o: {
  height: number;
  hold: 'STAFF' | 'SWORD' | 'BOWL';
  broken: boolean;
  seed: number;
}): Shape {
  const b = new Shape();
  const [stone, trim, moss] = [0, 1, 2];
  const k = o.height / 2.6;
  addBevelBox(b, [-0.55, -0.55, 0], [0.55, 0.55, 0.18], 0.03, { mat: trim });
  addBevelBox(b, [-0.44, -0.44, 0.18], [0.44, 0.44, 0.72], 0.04, { mat: stone });
  addBevelBox(b, [-0.5, -0.5, 0.72], [0.5, 0.5, 0.82], 0.03, { mat: trim });
  const n = 18;
  const ring = (z: number, rx: number, ry: number, fold: number, y = 0): Vec3[] =>
    Array.from({ length: n }, (_, i): Vec3 => {
      const a = (i / n) * TAU;
      const f = 1 + fold * Math.cos(a * 6);
      return [Math.cos(a) * rx * f, y + Math.sin(a) * ry * f, z];
    });
  const rings = [
    ring(0.82, 0.36, 0.32, 0.08),
    ring(1.1, 0.31, 0.27, 0.09),
    ring(1.5, 0.24, 0.19, 0.06),
    ring(1.72, 0.25, 0.18, 0.03),
    ring(2.0, 0.29, 0.17, 0.02),
    ring(2.12, 0.2, 0.14, 0),
    ring(2.17, 0.08, 0.08, 0),
  ];
  const base = b.vertexCount;
  for (const r of rings) for (const q of r) b.vert(q);
  for (let j = 0; j + 1 < rings.length; j++)
    for (let i = 0; i < n; i++)
      b.face(
        [
          base + j * n + i,
          base + j * n + ((i + 1) % n),
          base + (j + 1) * n + ((i + 1) % n),
          base + (j + 1) * n + i,
        ],
        stone,
        true,
      );
  if (!o.broken) {
    addIcoSphere(b, [0, -0.02, 2.36], [0.12, 0.135, 0.165], 2, { mat: stone, smooth: true });
    addLathe(
      b,
      [
        [0.17, 2.14],
        [0.165, 2.4],
        [0.11, 2.53],
        [0, 2.58],
      ],
      12,
      { mat: stone, smooth: true },
    );
    const v = b.vertexCount;
    for (let i = v - 40; i < v; i++) b.positions[i * 3 + 1] += 0.035;
  }
  const arm = (q: number, hand: Vec3) =>
    addTube(b, [[q * 0.25, 0, 2.03], [q * 0.33, -0.06, 1.72], hand], (i) => 0.075 - i * 0.012, 7, {
      mat: stone,
      smooth: true,
    });
  if (o.hold === 'STAFF') {
    arm(1, [0.36, -0.28, 1.7]);
    arm(-1, [-0.12, -0.24, 1.6]);
    addDrum(b, [0.36, -0.3, 0.82], 0.025, 0.025, 1.95, 7, { mat: trim });
    addIcoSphere(b, [0.36, -0.3, 2.85], [0.09, 0.09, 0.09], 1, { mat: trim });
  } else if (o.hold === 'SWORD') {
    arm(1, [0.06, -0.3, 1.62]);
    arm(-1, [-0.06, -0.3, 1.58]);
    addBevelBox(b, [-0.05, -0.33, 0.84], [0.05, -0.3, 1.56], 0.01, { mat: trim });
    addBevelBox(b, [-0.2, -0.345, 1.54], [0.2, -0.285, 1.6], 0.015, { mat: trim });
    addDrum(b, [0, -0.315, 1.6], 0.025, 0.025, 0.2, 6, { mat: trim });
  } else {
    arm(1, [0.12, -0.34, 1.62]);
    arm(-1, [-0.12, -0.34, 1.62]);
    addLathe(
      b,
      [
        [0.05, 1.6],
        [0.19, 1.72],
        [0.17, 1.72],
        [0, 1.64],
      ],
      12,
      { mat: trim },
    );
    const v = b.vertexCount;
    for (let i = v - 37; i < v; i++) b.positions[i * 3 + 1] -= 0.36;
  }
  if (o.broken) addIcoSphere(b, [0.42, -0.62, 0.12], [0.12, 0.135, 0.15], 2, { mat: moss, smooth: true });
  b.place(0, [0, 0, 0], 0, k);
  b.ground(0, 0.75, 0, 1);
  return b;
}

/** A shed against a wall: its back at +Y, its open front at −Y, with what is kept in it. */
function buildLeanTo(o: {
  width: number;
  depth: number;
  hold: 'HAY' | 'STALL' | 'BARRELS' | 'WOOD';
  snow: number;
  seed: number;
}): Shape {
  const b = new Shape();
  const rng = new Rng(o.seed, 0x6c74);
  const [timber, plank, roof, hay, iron, snow] = [0, 1, 2, 3, 4, 5];
  const [w, d] = [o.width / 2, o.depth / 2];
  const [low, high] = [2.15, 3];
  const n = Math.max(2, Math.round(o.width / 2.2));
  for (let i = 0; i <= n; i++) {
    const x = -w + 0.1 + ((2 * w - 0.2) * i) / n;
    addBevelBox(b, [x - 0.08, -d, 0], [x + 0.08, -d + 0.16, low], 0.015, { mat: timber });
    addBeam(b, [x, -d - 0.35, low - 0.04], [x, d, high], 0.12, 0.16, { mat: timber });
    if (i < n) {
      const e = (2 * w - 0.2) / n;
      for (const [q, f] of [
        [x, 1],
        [x + e, -1],
      ])
        addBeam(b, [q, -d + 0.08, low - 0.55], [q + f * 0.5, -d + 0.08, low - 0.02], 0.08, 0.1, {
          mat: timber,
        });
    }
  }
  addBeam(b, [-w, -d + 0.08, low], [w, -d + 0.08, low], 0.16, 0.16, { mat: timber });
  for (const q of [-1, 1])
    for (let j = 0; j < 6; j++) {
      const y0 = -d + 0.2 + ((2 * d - 0.2) * j) / 6;
      b.tint(rng.range(0.72, 0.96));
      addBox(
        b,
        [q * (w - 0.04) - 0.02, y0, 0.05],
        [q * (w - 0.04) + 0.02, y0 + (2 * d - 0.2) / 6 - 0.015, 1.5 + rng.range(0, 0.08)],
        { mat: plank, smooth: false },
      );
    }
  b.tint(1);
  // shingles in rows
  const rows = 7;
  for (let j = 0; j < rows; j++) {
    const [t0, t1] = [j / rows, (j + 1.15) / rows];
    const y = (t: number) => -d - 0.5 + (2 * d + 0.5) * t;
    const z = (t: number) => low - 0.06 + (high - low + 0.16) * t;
    let x = -w - 0.25;
    while (x < w + 0.2) {
      const e = Math.min(w + 0.25, x + rng.range(0.28, 0.5));
      b.tint(rng.range(0.7, 1));
      const up = 0.17 + rng.range(0, 0.02);
      const v = [
        [x, y(t0), z(t0) + up + 0.04],
        [e, y(t0), z(t0) + up + 0.04],
        [e, y(t1), z(t1) + up],
        [x, y(t1), z(t1) + up],
      ].map((q) => b.vert(q as Vec3));
      const mat = o.snow > 0.3 && rng.next() < 0.86 ? snow : roof;
      b.face(v, mat, false);
      b.face(
        [
          [x, y(t0), z(t0) + up - 0.02],
          [e, y(t0), z(t0) + up - 0.02],
          [e, y(t0), z(t0) + up + 0.04],
          [x, y(t0), z(t0) + up + 0.04],
        ].map((q) => b.vert(q as Vec3)),
        mat,
        false,
      );
      x = e + 0.008;
    }
  }
  b.tint(0.62);
  b.face(
    [
      [-w - 0.25, d, high + 0.14],
      [w + 0.25, d, high + 0.14],
      [w + 0.25, -d - 0.5, low + 0.08],
      [-w - 0.25, -d - 0.5, low + 0.08],
    ].map((q) => b.vert(q as Vec3)),
    plank,
    false,
  );
  b.tint(1);
  const rock = (x: number, y: number, z: number, r: number) =>
    addIcoSphere(b, [x, y, z], [r * 1.1, r, r * 0.8], 2, {
      mat: hay,
      smooth: false,
      displace: () => rng.range(0.86, 1.08),
    });
  if (o.hold === 'HAY')
    for (let x = -w + 0.8; x < w - 0.4; x += 0.85) rock(x, d - 0.75, 0.45 + 0.2 * rng.next(), 0.75);
  else if (o.hold === 'STALL') {
    for (let i = 1; i < n; i++) {
      const x = -w + 0.1 + ((2 * w - 0.2) * i) / n;
      addBevelBox(b, [x - 0.03, -d + 0.2, 0.1], [x + 0.03, d, 1.25], 0.01, { mat: plank });
    }
    for (const z of [0.55, 1])
      addBeam(b, [-w + 0.1, -d + 0.08, z], [w - 0.1, -d + 0.08, z], 0.07, 0.11, { mat: timber });
    addBevelBox(b, [-w + 0.3, d - 0.55, 0.35], [w - 0.3, d - 0.1, 0.8], 0.03, { mat: plank });
    for (let x = -w + 0.6; x < w - 0.4; x += 0.7) rock(x, d - 0.32, 0.8, 0.32);
    rock(0, 0, 0.02, 0.6);
  } else if (o.hold === 'BARRELS')
    for (let x = -w + 0.6; x < w - 0.4; x += 0.78) {
      const s = b.vertexCount;
      b.tint(rng.range(0.8, 1));
      addLathe(
        b,
        [
          [0, 0],
          [0.27, 0],
          [0.34, 0.45],
          [0.27, 0.9],
          [0, 0.9],
        ],
        14,
        { mat: plank, smooth: true },
      );
      for (const z of [0.12, 0.7]) addDrum(b, [0, 0, z], 0.32, 0.325, 0.05, 14, { mat: iron });
      b.tint(1);
      b.place(s, [x, d - 0.55 - rng.range(0, 0.5), 0], rng.range(0, 6));
    }
  else
    for (let j = 0; j < 5; j++)
      for (let x = -w + 0.35; x < w - 0.2; x += 0.25) {
        const s = b.vertexCount;
        b.tint(rng.range(0.72, 1));
        addLathe(
          b,
          [
            [0, 0],
            [0.115, 0],
            [0.115, 1],
            [0, 1],
          ],
          6,
          { mat: j % 2 ? timber : hay, smooth: false },
        );
        b.move(s, [1, 0, 0, 0, 0, 0, 1, 0, 0, -1, 0, 0, x + (j % 2) * 0.12, d - 0.1, 0.12 + j * 0.21, 1]);
      }
  b.tint(1);
  return b;
}

const moss = () => share(0.25, 'Moss on it');
const snowOn = () => share(0, 'Snow on it');
const slotsLit = (p: { lit?: boolean }): Record<string, string> => (p.lit ? { glass: 'pane' } : {});

export const CASTLE_PROPS: SetPropDef[] = [
  prop({
    id: 'castle_wall',
    name: 'Castle Wall',
    category: 'BUILDINGS',
    description: 'Wall of cut stone along X with battlements towards −Y and a walk behind them; or its ruin',
    params: {
      length: metres(1.5, 24, 9, 'Length'),
      height: metres(0.8, 14, 5, 'Height of the walk'),
      thickness: metres(0.4, 4, 1.4, 'Thickness'),
      slits: flag(true, 'With arrow slits'),
      ruin: share(0, 'How much of it has fallen'),
      moss: moss(),
      snow: snowOn(),
      seed: seed(),
    },
    slots: CASTLE_SLOTS,
    crease: 0.5,
    build: buildCastleWall,
  }),
  prop({
    id: 'castle_tower',
    name: 'Castle Tower',
    category: 'BUILDINGS',
    description: 'Round tower of cut stone with a pointed roof or battlements, or its ruin',
    params: {
      radius: metres(1, 7, 2.6, 'Radius'),
      height: metres(2, 40, 10, 'Height of the walls'),
      roof: choice(['CONE', 'OPEN'] as const, 'CONE', 'A pointed roof or an open platform'),
      door: flag(true, 'With a door at −Y'),
      flag: flag(true, 'With a pennant'),
      lit: flag(false, 'Light in its windows'),
      ruin: share(0, 'How much of it has fallen'),
      moss: moss(),
      snow: snowOn(),
      seed: seed(),
    },
    slots: CASTLE_SLOTS,
    recolor: slotsLit,
    crease: 0.5,
    build: buildCastleTower,
  }),
  prop({
    id: 'gatehouse',
    name: 'Gatehouse',
    category: 'BUILDINGS',
    description: 'Gate of a castle, 4.4 m deep: an arched passage with a grating, turrets, battlements',
    params: {
      width: metres(5, 16, 8, 'Width'),
      height: metres(4.5, 16, 7.5, 'Height'),
      open: share(1, 'How far the grating is drawn up'),
      flag: flag(true, 'With pennants'),
      lit: flag(false, 'Light in its windows'),
      moss: moss(),
      snow: snowOn(),
      seed: seed(),
    },
    slots: CASTLE_SLOTS,
    recolor: slotsLit,
    crease: 0.5,
    build: buildGatehouse,
  }),
  prop({
    id: 'keep',
    name: 'Great Hall of a Castle',
    category: 'BUILDINGS',
    description:
      'The main building of a castle: buttresses, tall windows, a steep roof, stairs to its door at −Y',
    params: {
      width: metres(8, 30, 14, 'Width'),
      depth: metres(6, 16, 9, 'Depth'),
      height: metres(5, 22, 9, 'Height of the walls'),
      flag: flag(true, 'With pennants'),
      lit: flag(false, 'Light in its windows'),
      moss: moss(),
      snow: snowOn(),
      seed: seed(),
    },
    slots: CASTLE_SLOTS,
    recolor: slotsLit,
    crease: 0.5,
    build: buildKeep,
  }),
  prop({
    id: 'lean_to',
    name: 'Shed at a Wall',
    category: 'BUILDINGS',
    description: 'Shed of timber with a shingled roof that leans against a wall behind it (+Y), open at −Y',
    params: {
      width: metres(1.5, 14, 5, 'Width'),
      depth: metres(1.2, 5, 2.6, 'Depth'),
      hold: choice(['HAY', 'STALL', 'BARRELS', 'WOOD'] as const, 'HAY', 'What is kept in it'),
      snow: snowOn(),
      seed: seed(),
    },
    slots: ['timber', 'plank', 'shingle', 'thatch', 'iron', 'snow'],
    crease: 0.5,
    build: buildLeanTo,
  }),
  prop({
    id: 'column',
    name: 'Column',
    category: 'BUILDINGS',
    description: 'Column of stone with base and capital, or what is left of it',
    params: {
      height: metres(0.8, 14, 4, 'Height'),
      radius: metres(0.1, 1.2, 0.34, 'Radius'),
      fluted: flag(false, 'With grooves'),
      broken: share(0, 'How much of its shaft is gone; above 0 it has no capital'),
      moss: moss(),
      seed: seed(),
    },
    slots: ['stone', 'stone_c', 'moss'],
    crease: 0.6,
    build: buildColumn,
  }),
  prop({
    id: 'arch',
    name: 'Stone Arch',
    category: 'BUILDINGS',
    description: 'Free pointed arch of a ruined hall along X; one can walk through it',
    params: {
      width: metres(1, 8, 3, 'Width of the opening'),
      height: metres(2, 12, 5, 'Height of the opening'),
      broken: share(0, 'How much of the arch has fallen'),
      moss: moss(),
      seed: seed(),
    },
    slots: ['stone', 'stone_c', 'moss'],
    crease: 0.5,
    build: buildArch,
  }),
  prop({
    id: 'banner',
    name: 'Banner',
    category: 'THINGS',
    description:
      'Cloth that hangs from a pole at a wall (its back at y = 0, the pole at z = 0) with a device',
    params: {
      width: metres(0.3, 3, 1, 'Width'),
      length: metres(0.5, 8, 2.6, 'Length'),
      device: choice(['STAR', 'CROWN', 'WAVES', 'TREE'] as const, 'STAR', 'What it shows'),
    },
    slots: ['cloth', 'sign', 'sign', 'timber'],
    build: buildBanner,
  }),
  prop({
    id: 'torch',
    name: 'Wall Torch',
    category: 'LAMPS',
    description: 'Torch in an iron holder at a wall (its back at y = 0)',
    params: { lit: flag(true, 'It burns') },
    slots: ['iron', 'timber', 'ember', 'lamp'],
    build: buildTorch,
  }),
  prop({
    id: 'brazier',
    name: 'Fire Basket',
    category: 'LAMPS',
    description: 'Iron bowl of coals on three legs',
    params: { height: metres(0.3, 2, 0.9, 'Height of the bowl'), lit: flag(true, 'It burns') },
    slots: ['iron', 'black', 'ember', 'lamp'],
    build: buildBrazier,
  }),
  prop({
    id: 'throne',
    name: 'Throne',
    category: 'FURNITURE',
    description: 'Tall seat of dark wood with cushions and gilt knobs; the seat is 0.52 m high',
    params: { height: metres(1.2, 4, 2.1, 'Height') },
    slots: ['wood_b', 'cloth', 'brass'],
    places: () => [
      { name: 'throne', at: [0, -0.05, 0.52], yaw: 0, radius: 0, note: 'on the throne (seat 0.52 m)' },
    ],
    build: buildThrone,
  }),
  prop({
    id: 'statue',
    name: 'Statue',
    category: 'THINGS',
    description: 'Somebody in a cloak, of stone, on a pedestal',
    params: {
      height: metres(0.5, 12, 2.6, 'Height with the pedestal'),
      hold: choice(['STAFF', 'SWORD', 'BOWL'] as const, 'STAFF', 'What the figure holds'),
      broken: flag(false, 'Its head lies beside it'),
      seed: seed(),
    },
    slots: ['stone', 'stone_c', 'moss'],
    crease: 0.8,
    build: buildStatue,
  }),
];
