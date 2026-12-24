import type { Vec2, Vec3 } from '../../math/types';
import { addBox, addBoxBetween, addLathe, addTube, smoothstep } from '../../generate/builder';
import { Rng } from '../../generate/random';
import { Shape, addBeam, addBevelBox, addDrum, addPanel, arc } from '../shape';
import type { SetToken } from '../palette';
import { choice, count, flag, metres, prop, seed, share, type SetPropDef } from './define';

/*
 * A town of today: buildings of many floors with shops at the street, signs of glass tubes, posts, lights
 * and what stands on pavements. Fronts look to −Y.
 */

const TAU = Math.PI * 2;

export const CITY_STYLES = ['BRICK', 'STONE', 'CONCRETE', 'GLASS'] as const;
export type CityStyle = (typeof CITY_STYLES)[number];
export const CITY_SHOPS = ['NONE', 'DINER', 'GROCER', 'BOOKS', 'RECORDS', 'FLOWERS', 'LAUNDRY'] as const;
export type CityShop = (typeof CITY_SHOPS)[number];

const B = {
  wall: 0,
  trim: 1,
  glass: 2,
  lit: 3,
  iron: 4,
  roof: 5,
  awning: 6,
  sign: 7,
  frame: 8,
  curtain: 9,
  goods: 10,
  goods_b: 11,
  goods_c: 12,
  inside: 13,
  wood: 14,
  snow: 15,
  awning_b: 16,
} as const;
const BUILDING_TOKENS: SetToken[] = [
  'brick',
  'stone_c',
  'glass',
  'pane',
  'iron',
  'concrete',
  'cloth',
  'sign',
  'paint',
  'curtain',
  'food_c',
  'food_b',
  'food',
  'plaster_b',
  'wood',
  'snow',
  'cloth_b',
];

/** Height of the ground floor and of the others (m). */
export const cityFloor = (style: CityStyle): [number, number] => (style === 'GLASS' ? [4.6, 3.5] : [4, 3.2]);
/** Height of the walls of a building of the city. */
export const cityHeight = (style: CityStyle, floors: number): number => {
  const [g, f] = cityFloor(style);
  return g + (floors - 1) * f;
};

interface Front {
  /** Width, number of windows across. */
  w: number;
  bays: number;
  style: CityStyle;
  floors: number;
  shop: CityShop;
  lit: number;
  detail: 0 | 1;
  snow: boolean;
  main: boolean;
  escape: boolean;
}

/** A quad in the plane y, seen from −Y. */
function quad(b: Shape, x0: number, x1: number, z0: number, z1: number, y: number, mat: number): void {
  if (x1 - x0 < 1e-4 || z1 - z0 < 1e-4) return;
  const v = [b.vert([x0, y, z0]), b.vert([x1, y, z0]), b.vert([x1, y, z1]), b.vert([x0, y, z1])];
  b.face(v, mat, false);
}

/** The four sides of a hole from the wall (y = 0) back to `d`. */
function reveal(b: Shape, x0: number, x1: number, z0: number, z1: number, d: number, mat: number): void {
  const p = (x: number, y: number, z: number) => b.vert([x, y, z]);
  const f = (v: number[]) => b.face(v, mat, false);
  f([p(x0, 0, z0), p(x0, d, z0), p(x0, d, z1), p(x0, 0, z1)]);
  f([p(x1, d, z0), p(x1, 0, z0), p(x1, 0, z1), p(x1, d, z1)]);
  f([p(x0, 0, z0), p(x1, 0, z0), p(x1, d, z0), p(x0, d, z0)]);
  f([p(x0, d, z1), p(x1, d, z1), p(x1, 0, z1), p(x0, 0, z1)]);
}

/** A pane that is brighter above, dark or lit, with a blind or curtains behind it. */
function pane(
  b: Shape,
  x0: number,
  x1: number,
  z0: number,
  z1: number,
  y: number,
  o: { lit: boolean; rng: Rng; blind: boolean },
): void {
  const k = o.rng.range(0.72, 1);
  const s = b.vertexCount;
  quad(b, x0, x1, z0, z1, y, o.lit ? B.lit : B.glass);
  b.paint(s, (p) =>
    o.lit ? k * (0.62 + 0.38 * smoothstep(z0, z1, p[2])) : k * (0.5 + 0.5 * smoothstep(z0, z1, p[2])),
  );
  if (!o.blind) return;
  const r = o.rng.next();
  const w = x1 - x0;
  b.tint(o.lit ? 0.95 : 0.66);
  if (r < 0.3) quad(b, x0, x1, z1 - (z1 - z0) * o.rng.range(0.2, 0.7), z1, y - 0.015, B.curtain);
  else if (r < 0.62) {
    quad(b, x0, x0 + w * 0.2, z0, z1, y - 0.015, B.curtain);
    quad(b, x1 - w * 0.2, x1, z0, z1, y - 0.015, B.curtain);
  }
  b.tint(1);
}

const bar = (b: Shape, min: Vec3, max: Vec3, mat: number, s = 1): void => {
  b.tint(s);
  addBox(b, min, max, { mat, smooth: false });
  b.tint(1);
};

/** One front of a building: wall with windows from its ground floor to its cornice, in the plane y = 0. */
function front(b: Shape, o: Front, rng: Rng): void {
  const [g, f] = cityFloor(o.style);
  const x0 = -o.w / 2;
  const x1 = o.w / 2;
  const H = cityHeight(o.style, o.floors);
  const glass = o.style === 'GLASS';
  const cell = o.w / o.bays;
  const lit = (): boolean => rng.next() < o.lit;
  // ---------------------------------------------------- the upper floors
  if (glass) {
    for (let j = 1; j < o.floors; j++) {
      const z = g + (j - 1) * f;
      const on = rng.next() < 0.55;
      for (let i = 0; i < o.bays; i++) {
        const a = x0 + i * cell;
        pane(b, a, a + cell, z + 0.62, z + f, 0, { lit: o.lit > 0 && on && lit(), rng, blind: false });
      }
      b.tint(0.8 + 0.2 * rng.next());
      quad(b, x0, x1, z, z + 0.62, -0.02, B.frame);
      b.tint(1);
    }
    for (let i = 0; i <= o.bays; i++) {
      const x = x0 + i * cell;
      bar(b, [x - 0.05, -0.16, g], [x + 0.05, 0.02, H], B.trim, 0.9);
    }
  } else {
    const wide = o.style === 'CONCRETE';
    const ww = wide ? cell - 0.34 : Math.min(1.35, cell * 0.56);
    const hh = wide ? 1.75 : o.style === 'STONE' ? 2.15 : 1.85;
    const d = wide ? 0.32 : 0.2;
    for (let j = 1; j < o.floors; j++) {
      const z = g + (j - 1) * f;
      const low = z + (wide ? 0.95 : o.style === 'STONE' ? 0.55 : 0.75);
      const top = low + hh;
      quad(b, x0, x1, z, low, 0, B.wall);
      quad(b, x0, x1, top, z + f, 0, B.wall);
      for (let i = 0; i < o.bays; i++) {
        const c = x0 + (i + 0.5) * cell;
        const [a, e] = [c - ww / 2, c + ww / 2];
        quad(b, c - cell / 2, a, low, top, 0, B.wall);
        quad(b, e, c + cell / 2, low, top, 0, B.wall);
        b.tint(0.78);
        reveal(b, a, e, low, top, d, B.wall);
        b.tint(1);
        pane(b, a, e, low, top, d, { lit: lit(), rng, blind: true });
        // frame: a cross, or one bar
        const y = d - 0.05;
        if (!o.detail) {
          bar(b, [a, y, low], [a + 0.06, d, top], B.frame);
          bar(b, [e - 0.06, y, low], [e, d, top], B.frame);
          bar(b, [a, y, top - 0.06], [e, d, top], B.frame);
        }
        bar(b, [c - 0.03, y, low], [c + 0.03, d, top], B.frame);
        const cross = o.style === 'STONE' ? low + hh * 0.68 : low + hh * 0.5;
        if (!wide) bar(b, [a, y, cross - 0.03], [e, d, cross + 0.03], B.frame);
        // sill, lintel
        bar(b, [a - 0.1, -0.1, low - 0.13], [e + 0.1, 0.03, low], B.trim, 0.95);
        if (o.snow) bar(b, [a - 0.08, -0.09, low], [e + 0.08, 0.02, low + 0.06], B.snow);
        if (!wide) bar(b, [a - 0.1, -0.05, top], [e + 0.1, 0.03, top + 0.2], B.trim, 0.92);
        if (o.style === 'STONE' && !o.detail) {
          bar(b, [a - 0.16, -0.05, low], [a, 0.03, top], B.trim, 0.9);
          bar(b, [e, -0.05, low], [e + 0.16, 0.03, top], B.trim, 0.9);
          if ((j === 1 || j === o.floors - 1) && i % 2 === 0) balcony(b, c, ww + 0.8, z + 0.42);
          else if (j === 1) bar(b, [a - 0.24, -0.2, top + 0.2], [e + 0.24, 0, top + 0.32], B.trim);
        }
        if (o.style === 'BRICK' && !o.detail && rng.chance(0.16) && !o.escape) {
          // a cooler in the window
          bar(b, [c - 0.33, -0.3, low], [c + 0.33, d, low + 0.42], B.frame, 0.8);
          bar(b, [c - 0.28, -0.32, low + 0.06], [c + 0.28, -0.3, low + 0.36], B.iron, 0.9);
        }
      }
      if (wide) bar(b, [x0, -0.12, z - 0.12], [x1, 0, z + 0.1], B.trim, 0.9);
    }
    // piers between the bays, bands at the first floor
    if (o.style === 'STONE')
      for (let i = 0; i <= o.bays; i += o.bays) {
        const x = i ? x1 - 0.28 : x0 + 0.28;
        bar(b, [x - 0.28, -0.1, g], [x + 0.28, 0, H], B.trim, 0.93);
      }
  }
  // ---------------------------------------------------- cornice
  bar(b, [x0 - 0.04, -0.14, g - 0.28], [x1 + 0.04, 0, g], B.trim);
  if (glass) bar(b, [x0 - 0.05, -0.2, H], [x1 + 0.05, 0.1, H + 0.7], B.trim, 0.85);
  else {
    const deep = o.style === 'CONCRETE' ? 0.12 : 0.42;
    bar(b, [x0 - 0.06, -deep * 0.5, H - 0.12], [x1 + 0.06, 0, H + 0.12], B.trim, 0.86);
    bar(b, [x0 - deep, -deep, H + 0.12], [x1 + deep, 0.1, H + 0.4], B.trim);
    bar(b, [x0, -0.02, H + 0.4], [x1, 0.28, H + 1], B.wall, 0.92);
    bar(b, [x0 - 0.04, -0.08, H + 1], [x1 + 0.04, 0.34, H + 1.12], B.trim);
    if (o.snow) bar(b, [x0 - deep, -deep, H + 0.4], [x1 + deep, 0, H + 0.5], B.snow);
    if (deep > 0.2 && !o.detail) {
      const n = Math.max(4, Math.round(o.w / 0.8));
      for (let i = 0; i <= n; i++) {
        const x = x0 + 0.1 + ((o.w - 0.2) * i) / n;
        bar(b, [x - 0.09, -deep * 0.8, H - 0.2], [x + 0.09, 0, H + 0.12], B.trim, 0.8);
      }
    }
  }
  // ---------------------------------------------------- the street floor
  if (o.main) shopFront(b, o, g - 0.28, rng);
  else {
    quad(b, x0, x1, 0, g - 0.28, 0, B.wall);
    bar(b, [x0, -0.08, 0], [x1, 0, 0.7], B.trim, 0.72);
  }
}

function balcony(b: Shape, x: number, w: number, z: number): void {
  bar(b, [x - w / 2, -0.75, z], [x + w / 2, 0, z + 0.14], B.trim, 0.88);
  for (const s of [-1, 1])
    bar(b, [x + s * w * 0.36 - 0.08, -0.55, z - 0.3], [x + s * w * 0.36 + 0.08, 0, z], B.trim, 0.8);
  const n = Math.round(w / 0.17);
  for (let i = 0; i <= n; i++) {
    const q = x - w / 2 + 0.03 + ((w - 0.06) * i) / n;
    bar(b, [q - 0.012, -0.73, z + 0.14], [q + 0.012, -0.706, z + 1], B.iron);
  }
  bar(b, [x - w / 2, -0.745, z + 0.98], [x + w / 2, -0.69, z + 1.04], B.iron);
  for (const s of [-1, 1])
    bar(b, [x + (s * w) / 2 - 0.02, -0.73, z + 0.96], [x + (s * w) / 2 + 0.02, 0, z + 1.02], B.iron);
}

/** Ground floor: shop windows one can look into, or a lobby; an entrance to the flats. */
function shopFront(b: Shape, o: Front, top: number, rng: Rng): void {
  const x0 = -o.w / 2;
  const x1 = o.w / 2;
  const house = o.shop === 'NONE';
  const lobby = 2;
  // the door to the floors above stands at the left
  const lx = x0 + 0.5;
  const glassy = o.style === 'GLASS';
  const h = 2.55;
  const pier = (a: number, e: number, z0 = 0, z1 = top) => quad(b, a, e, z0, z1, 0, B.trim);
  b.tint(0.94);
  pier(x0, lx);
  pier(lx, lx + lobby - 0.5, h, top);
  b.tint(0.7);
  reveal(b, lx, lx + lobby - 0.5, 0, h, 0.5, B.trim);
  b.tint(1);
  const [da, de] = [lx + 0.12, lx + lobby - 0.62];
  bar(b, [da, 0.42, 0.02], [de, 0.5, 2.1], B.frame);
  quad(b, da + 0.16, de - 0.16, 0.9, 1.95, 0.41, o.lit > 0 ? B.lit : B.glass);
  bar(b, [da + 0.2, 0.36, 0.95], [da + 0.24, 0.42, 1.3], B.iron, 1);
  quad(b, da, de, 2.16, h - 0.04, 0.44, o.lit > 0 ? B.lit : B.glass);
  bar(b, [lx - 0.02, -0.02, 0], [lx + lobby - 0.48, 0.5, 0.06], B.trim, 0.8);
  if (house) {
    // windows of a flat, or of an office behind glass
    b.tint(0.94);
    const a = lx + lobby - 0.5;
    if (glassy) {
      const n = Math.max(2, Math.round((x1 - a) / 1.7));
      for (let i = 0; i < n; i++) {
        const [p, q] = [a + ((x1 - a) * i) / n, a + ((x1 - a) * (i + 1)) / n];
        pane(b, p, q, 0.3, top, 0.06, { lit: o.lit > 0, rng, blind: false });
        bar(b, [p - 0.05, -0.08, 0], [p + 0.05, 0.08, top], B.trim, 0.9);
      }
      bar(b, [a, -0.05, 0], [x1, 0.08, 0.3], B.trim, 0.8);
      bar(b, [x1 - 0.1, -0.08, 0], [x1, 0.08, top], B.trim, 0.9);
      return;
    }
    const n = Math.max(1, Math.round((x1 - a) / 2.1));
    const c = (x1 - a) / n;
    pier(a, x1, 0, 1.05);
    pier(a, x1, 2.95, top);
    for (let i = 0; i < n; i++) {
      const m = a + (i + 0.5) * c;
      const [p, q] = [m - 0.62, m + 0.62];
      b.tint(0.94);
      pier(m - c / 2, p, 1.05, 2.95);
      pier(q, m + c / 2, 1.05, 2.95);
      b.tint(0.72);
      reveal(b, p, q, 1.05, 2.95, 0.22, B.trim);
      b.tint(1);
      pane(b, p, q, 1.05, 2.95, 0.22, { lit: rng.next() < o.lit, rng, blind: true });
      bar(b, [m - 0.03, 0.16, 1.05], [m + 0.03, 0.22, 2.95], B.frame);
      bar(b, [p - 0.1, -0.1, 0.92], [q + 0.1, 0.02, 1.05], B.trim, 0.9);
    }
    // joints of the cut stone
    for (let z = 0.35; z < top - 0.2; z += 0.52)
      for (let i = 0; i <= n; i++) {
        const e = i === n ? x1 : a + i * c + c / 2 - 0.72;
        const s = i === 0 ? a : a + i * c - c / 2 + 0.72;
        if (z > 0.9) quad(b, s, e, z, z + 0.03, -0.004, B.iron);
      }
    return;
  }
  // ------------------------------------------------------------ a shop
  const a = lx + lobby - 0.2;
  const e = x1 - 0.35;
  const deep = 1.05;
  b.tint(0.94);
  pier(lx + lobby - 0.5, a);
  pier(e, x1);
  b.tint(1);
  const zt = 2.75;
  // sign board over the window, its lamps
  bar(b, [a - 0.12, -0.14, zt], [e + 0.12, 0.02, top - 0.08], B.sign);
  bar(b, [a - 0.16, -0.2, top - 0.1], [e + 0.16, 0.02, top], B.frame, 0.9);
  emblems(b, o.shop, (a + e) / 2, (zt + top - 0.08) / 2, (top - zt) * 0.74, e - a, -0.15);
  // the room behind the glass
  b.tint(o.lit > 0 ? 1 : 0.72);
  quad(b, a, e, 0.45, zt, deep, o.lit > 0 ? B.lit : B.inside);
  b.tint(o.lit > 0 ? 0.95 : 0.6);
  reveal(b, a, e, 0.45, zt, deep, B.inside);
  b.tint(1);
  bar(b, [a - 0.06, -0.06, 0], [e + 0.06, 0.1, 0.45], B.frame, 0.82);
  bar(b, [a, 0.08, 0.38], [e, 0.62, 0.45], B.wood);
  // the shop's own door in its middle or at its right
  const door = o.w > 8.5 ? (a + e) / 2 : e - 0.62;
  bar(b, [door - 0.52, 0.03, 0], [door + 0.52, 0.1, 0.42], B.frame);
  bar(b, [door - 0.52, 0.03, 0.42], [door - 0.42, 0.1, zt], B.frame);
  bar(b, [door + 0.42, 0.03, 0.42], [door + 0.52, 0.1, zt], B.frame);
  bar(b, [door - 0.52, 0.03, 2.1], [door + 0.52, 0.1, 2.2], B.frame);
  bar(b, [door + 0.3, -0.03, 0.95], [door + 0.34, 0.03, 1.35], B.iron);
  goods(b, o.shop, a + 0.1, door - 0.6, deep, rng);
  goods(b, o.shop, door + 0.6, e - 0.1, deep, rng);
  const n = Math.max(2, Math.round((e - a) / 1.5));
  for (let i = 0; i <= n; i++) {
    const x = a + ((e - a) * i) / n;
    if (Math.abs(x - door) < 0.6 && i > 0 && i < n) continue;
    bar(b, [x - 0.035, 0.004, 0.45], [x + 0.035, 0.07, zt], B.frame);
  }
  bar(b, [a, 0, zt - 0.5], [e, 0.06, zt - 0.44], B.frame);
  awning(b, a - 0.1, e + 0.1, zt + 0.02, rng);
}

/** A cloth roof in stripes that slopes to the street. */
function awning(b: Shape, x0: number, x1: number, z: number, rng: Rng): void {
  const out = 1.25;
  const n = Math.max(4, Math.round((x1 - x0) / 0.42));
  const drop = 0.62;
  const w = (x1 - x0) / n;
  for (let i = 0; i < n; i++) {
    const [p, q] = [x0 + i * w, x0 + (i + 1) * w];
    const mat = i % 2 ? B.awning_b : B.awning;
    b.tint(rng.range(0.93, 1));
    const v = [
      b.vert([p, -out, z - drop]),
      b.vert([q, -out, z - drop]),
      b.vert([q, -0.12, z]),
      b.vert([p, -0.12, z]),
    ];
    b.face(v, mat, false);
    b.tint(0.6);
    b.face(
      [
        b.vert([p, -0.12, z - 0.02]),
        b.vert([q, -0.12, z - 0.02]),
        b.vert([q, -out, z - drop - 0.02]),
        b.vert([p, -out, z - drop - 0.02]),
      ],
      mat,
      false,
    );
    b.tint(0.95);
    // the hanging edge, rounded below
    const m = (p + q) / 2;
    addPanel(
      b,
      [
        [p, z - drop],
        [p, z - drop - 0.14],
        [m, z - drop - 0.24],
        [q, z - drop - 0.14],
        [q, z - drop],
      ].map(([x, y]): Vec2 => [x, y]),
      -out - 0.012,
      -out,
      { mat },
    );
  }
  b.tint(1);
  for (const x of [x0 + 0.03, x1 - 0.03])
    addBoxBetween(b, [x, 0, z - drop - 0.35], [x, -out + 0.02, z - drop], 0.03, 0.03, [0, 0, 1], {
      mat: B.iron,
    });
}

/** What lies and stands in a shop window. */
function goods(b: Shape, shop: CityShop, x0: number, x1: number, deep: number, rng: Rng): void {
  if (x1 - x0 < 0.4) return;
  const mats = [B.goods, B.goods_b, B.goods_c];
  const shelf = (z: number, y0: number, y1: number) => bar(b, [x0, y0, z - 0.04], [x1, y1, z], B.wood, 0.9);
  const row = (z: number, y: number, size: number, step: number, form: 'BOX' | 'BALL' | 'JAR' | 'DISC') => {
    for (let x = x0 + step * 0.6; x < x1 - step * 0.4; x += step) {
      const mat = rng.pick(mats);
      const r = size * rng.range(0.75, 1.1);
      b.tint(rng.range(0.8, 1));
      if (form === 'BOX')
        addBox(b, [x - r * 0.4, y - 0.04 - r * 0.1, z], [x + r * 0.4, y + 0.1, z + r * 1.4], {
          mat,
          smooth: false,
        });
      else if (form === 'DISC') {
        const s = b.vertexCount;
        addDrum(b, [0, 0, 0], r, r, 0.02, 12, { mat });
        b.move(s, [1, 0, 0, 0, 0, 0.25, 0.97, 0, 0, -0.97, 0.25, 0, x, y, z + r, 1]);
      } else
        addLathe(
          b,
          form === 'BALL'
            ? [
                [0, 0],
                [r * 0.5, r * 0.12],
                [r * 0.56, r * 0.5],
                [r * 0.35, r * 0.95],
                [0, r],
              ]
            : [
                [0, 0],
                [r * 0.4, 0],
                [r * 0.42, r * 0.9],
                [r * 0.2, r * 1.1],
                [r * 0.22, r * 1.4],
                [0, r * 1.4],
              ],
          7,
          { mat },
        );
      const s = b.vertexCount;
      if (form === 'BALL' || form === 'JAR') {
        const n = form === 'BALL' ? 5 : 6;
        const count = (n - 2) * 7 + 2;
        for (let i = s - count; i < s; i++) {
          const q = b.position(i);
          b.positions[i * 3] = q[0] + x;
          b.positions[i * 3 + 1] = q[1] + y;
          b.positions[i * 3 + 2] = q[2] + z;
        }
      }
    }
    b.tint(1);
  };
  const back = deep - 0.16;
  switch (shop) {
    case 'GROCER':
      for (const [z, y] of [
        [0.62, 0.3],
        [0.86, 0.55],
      ]) {
        shelf(z, y - 0.16, y + 0.14);
        row(z, y, 0.2, 0.2, 'BALL');
      }
      shelf(1.6, back - 0.12, back + 0.12);
      row(1.6, back, 0.22, 0.2, 'JAR');
      break;
    case 'BOOKS':
      for (const z of [1.15, 1.6, 2.05]) {
        shelf(z, back - 0.12, back + 0.12);
        row(z, back, 0.22, 0.1, 'BOX');
      }
      row(0.45, 0.35, 0.26, 0.36, 'BOX');
      break;
    case 'RECORDS':
      for (const z of [1.1, 1.7]) {
        shelf(z, back - 0.1, back + 0.12);
        row(z, back, 0.2, 0.52, 'DISC');
      }
      row(0.45, 0.4, 0.28, 0.42, 'BOX');
      break;
    case 'FLOWERS':
      for (let x = x0 + 0.2; x < x1 - 0.1; x += 0.34) {
        const h = rng.range(0.55, 1.05);
        const s = b.vertexCount;
        addDrum(b, [x, 0.4, 0.45], 0.09, 0.12, 0.24, 8, { mat: B.iron });
        for (let i = 0; i < 6; i++) {
          const q = rng.range(0, TAU);
          const c: Vec3 = [x + Math.cos(q) * 0.13, 0.4 + Math.sin(q) * 0.1, 0.5 + h * rng.range(0.7, 1)];
          addBoxBetween(b, [x, 0.4, 0.6], c, 0.015, 0.015, [0, 1, 0], { mat: B.goods_b });
          addBevelBox(
            b,
            [c[0] - 0.05, c[1] - 0.05, c[2] - 0.04],
            [c[0] + 0.05, c[1] + 0.05, c[2] + 0.05],
            0.03,
            {
              mat: i % 3 ? B.goods : B.goods_c,
            },
          );
        }
        b.paint(s, () => 1);
      }
      break;
    case 'LAUNDRY':
      for (let x = x0 + 0.4; x < x1 - 0.3; x += 0.78) {
        bar(b, [x - 0.33, back - 0.35, 0.45], [x + 0.33, back + 0.1, 1.45], B.curtain);
        const s = b.vertexCount;
        addDrum(b, [0, 0, 0], 0.22, 0.22, 0.03, 14, { mat: B.iron });
        addDrum(b, [0, 0, 0.03], 0.17, 0.17, 0.01, 14, { mat: B.glass });
        b.move(s, [1, 0, 0, 0, 0, 0, 1, 0, 0, -1, 0, 0, x, back - 0.35, 0.95, 1]);
      }
      shelf(1.8, back - 0.1, back + 0.12);
      row(1.8, back, 0.2, 0.24, 'BOX');
      break;
    default: {
      // a diner: stools at a bar, lamps over it
      bar(b, [x0, 0.55, 1.05], [x1, 0.85, 1.12], B.wood);
      bar(b, [x0, 0.62, 0.45], [x1, 0.8, 1.05], B.goods, 0.8);
      for (let x = x0 + 0.3; x < x1 - 0.15; x += 0.55) {
        addDrum(b, [x, 0.34, 0.45], 0.03, 0.03, 0.42, 6, { mat: B.iron });
        addDrum(b, [x, 0.34, 0.86], 0.15, 0.15, 0.07, 10, { mat: B.goods, chamfer: 0.02 });
        addDrum(b, [x + 0.2, 0.66, 1.12], 0.035, 0.045, 0.1, 7, { mat: B.curtain });
      }
      for (let x = x0 + 0.45; x < x1; x += 0.9) {
        addDrum(b, [x, 0.6, 2.1], 0.17, 0.05, 0.16, 10, { mat: B.goods_c });
        addDrum(b, [x, 0.6, 2.26], 0.01, 0.01, 0.5, 4, { mat: B.iron });
      }
    }
  }
}

/** The shop's picture, repeated along its sign with lines between. */
function emblems(b: Shape, shop: CityShop, x: number, z: number, h: number, w: number, y: number): void {
  const s = b.vertexCount;
  motif(b, SHOP_MOTIF[shop], h, 0.06, B.curtain);
  b.place(s, [x, y, z]);
  for (const k of [-1, 1])
    for (const dz of [-0.09, 0.09])
      bar(
        b,
        [x + k * h * 0.9, y - 0.02, z + dz - 0.022],
        [x + k * (w / 2 - 0.2), y + 0.01, z + dz + 0.022],
        B.curtain,
      );
}

export const MOTIFS = [
  'CUP',
  'NOTE',
  'STAR',
  'FISH',
  'ARROW',
  'MOON',
  'HEART',
  'BOOK',
  'APPLE',
  'FLOWER',
  'BOLT',
] as const;
export type Motif = (typeof MOTIFS)[number];
const SHOP_MOTIF: Record<CityShop, Motif> = {
  NONE: 'STAR',
  DINER: 'CUP',
  GROCER: 'APPLE',
  BOOKS: 'BOOK',
  RECORDS: 'NOTE',
  FLOWERS: 'FLOWER',
  LAUNDRY: 'STAR',
};

/** Outlines of a picture of height 1 about the origin: each closed or open. */
function motifLines(m: Motif): { line: Vec2[]; closed: boolean }[] {
  const star = (n: number, r0: number, r1: number): Vec2[] =>
    Array.from({ length: n * 2 }, (_, i): Vec2 => {
      const a = Math.PI / 2 + (i * Math.PI) / n;
      const r = i % 2 ? r1 : r0;
      return [Math.cos(a) * r, Math.sin(a) * r];
    });
  switch (m) {
    case 'CUP':
      return [
        {
          line: [
            [-0.4, 0.2],
            [-0.33, -0.32],
            [-0.2, -0.45],
            [0.16, -0.45],
            [0.28, -0.32],
            [0.34, 0.2],
          ],
          closed: true,
        },
        {
          line: [
            [0.33, 0.1],
            [0.52, 0.06],
            [0.52, -0.16],
            [0.3, -0.22],
          ],
          closed: false,
        },
        {
          line: [
            [-0.16, 0.3],
            [-0.08, 0.37],
            [-0.16, 0.44],
            [-0.08, 0.5],
          ],
          closed: false,
        },
        {
          line: [
            [0.08, 0.3],
            [0.16, 0.37],
            [0.08, 0.44],
            [0.16, 0.5],
          ],
          closed: false,
        },
      ];
    case 'NOTE':
      return [
        { line: arc(-0.25, -0.35, 0.15, 0, TAU * 0.9, 9, 0.12), closed: true },
        { line: arc(0.27, -0.25, 0.15, 0, TAU * 0.9, 9, 0.12), closed: true },
        {
          line: [
            [-0.1, -0.33],
            [-0.1, 0.38],
            [0.42, 0.48],
            [0.42, -0.23],
          ],
          closed: false,
        },
        {
          line: [
            [-0.1, 0.22],
            [0.42, 0.32],
          ],
          closed: false,
        },
      ];
    case 'STAR':
      return [{ line: star(5, 0.5, 0.21), closed: true }];
    case 'FISH':
      return [
        {
          line: [...arc(-0.08, 0, 0.42, 0.35, TAU - 0.35, 14, 0.28), [0.55, -0.26], [0.45, 0], [0.55, 0.26]],
          closed: true,
        },
        { line: arc(-0.3, 0.06, 0.04, 0, TAU * 0.8, 5), closed: true },
      ];
    case 'ARROW':
      return [
        {
          line: [
            [-0.5, 0.12],
            [0.08, 0.12],
            [0.08, 0.36],
            [0.5, 0],
            [0.08, -0.36],
            [0.08, -0.12],
            [-0.5, -0.12],
          ],
          closed: true,
        },
      ];
    case 'MOON':
      return [
        {
          line: [...arc(0, 0, 0.5, 0.9, TAU - 0.9, 14), ...arc(0.2, 0, 0.41, TAU - 1.3, 1.3, 11)],
          closed: true,
        },
      ];
    case 'HEART':
      return [
        {
          line: Array.from({ length: 20 }, (_, i): Vec2 => {
            const t = (i / 20) * TAU;
            return [
              0.5 * Math.sin(t) ** 3,
              0.03 +
                0.41 * Math.cos(t) -
                0.16 * Math.cos(2 * t) -
                0.06 * Math.cos(3 * t) -
                0.03 * Math.cos(4 * t),
            ];
          }),
          closed: true,
        },
      ];
    case 'BOOK':
      return [
        {
          line: [
            [0, -0.36],
            [-0.5, -0.24],
            [-0.5, 0.36],
            [0, 0.24],
            [0.5, 0.36],
            [0.5, -0.24],
          ],
          closed: true,
        },
        {
          line: [
            [0, -0.34],
            [0, 0.22],
          ],
          closed: false,
        },
      ];
    case 'APPLE':
      return [
        {
          line: [
            [0, 0.18],
            [-0.24, 0.26],
            [-0.42, 0.04],
            [-0.32, -0.34],
            [-0.12, -0.45],
            [0, -0.4],
            [0.12, -0.45],
            [0.32, -0.34],
            [0.42, 0.04],
            [0.24, 0.26],
          ],
          closed: true,
        },
        {
          line: [
            [0, 0.18],
            [0.04, 0.36],
            [0.2, 0.48],
          ],
          closed: false,
        },
      ];
    case 'FLOWER':
      return [
        {
          line: Array.from({ length: 30 }, (_, i): Vec2 => {
            const a = (i / 30) * TAU;
            const r = 0.36 + 0.14 * Math.cos(5 * a);
            return [Math.sin(a) * r, Math.cos(a) * r];
          }),
          closed: true,
        },
        { line: arc(0, 0, 0.12, 0, TAU * 0.9, 9), closed: true },
      ];
    case 'BOLT':
      return [
        {
          line: [
            [0.1, 0.5],
            [-0.3, -0.04],
            [-0.04, -0.04],
            [-0.14, -0.5],
            [0.3, 0.1],
            [0.04, 0.1],
            [0.24, 0.5],
          ],
          closed: true,
        },
      ];
  }
}

/** A picture as flat bars or as glass tubes, `h` high, in the plane y = 0. */
function motif(b: Shape, m: Motif, h: number, width: number, mat: number, tube = false): void {
  for (const { line, closed } of motifLines(m)) {
    const path = line.map(([x, z]): Vec3 => [x * h, 0, z * h]);
    if (tube) addTube(b, path, width / 2, 5, { mat, cyclic: closed, miter: true });
    else {
      const n = path.length;
      for (let i = 0; i < (closed ? n : n - 1); i++)
        addBoxBetween(b, path[i], path[(i + 1) % n], 0.03, width, [0, 1, 0], { mat });
    }
  }
}

/** Stairs and landings of iron before the windows. */
function fireEscape(b: Shape, x: number, w: number, z0: number, f: number, floors: number): void {
  const out = 1.15;
  for (let j = 0; j < floors; j++) {
    const z = z0 + j * f;
    const [a, e] = [x - w / 2, x + w / 2];
    for (let i = 0; i < 9; i++) {
      const y = -0.05 - (out - 0.1) * (i / 8);
      bar(b, [a, y - 0.03, z], [e, y + 0.03, z + 0.03], B.iron, 0.9);
    }
    for (const q of [a, e]) {
      bar(b, [q - 0.03, -out, z - 0.06], [q + 0.03, 0, z], B.iron);
      addBoxBetween(b, [q, -out + 0.05, z], [q, 0, z - 0.75], 0.04, 0.04, [1, 0, 0], { mat: B.iron });
      for (const h of [0.5, 0.95]) bar(b, [q - 0.015, -out, z + h], [q + 0.015, 0, z + h + 0.03], B.iron);
    }
    for (const h of [0.5, 0.95]) bar(b, [a, -out - 0.015, z + h], [e, -out + 0.015, z + h + 0.03], B.iron);
    for (let i = 0; i <= 8; i++) {
      const q = a + (w * i) / 8;
      bar(b, [q - 0.012, -out - 0.012, z], [q + 0.012, -out + 0.012, z + 0.97], B.iron);
    }
    if (j + 1 === floors) continue;
    const s = j % 2 ? -1 : 1;
    const p: Vec3 = [x - s * w * 0.4, -out * 0.55, z];
    const q: Vec3 = [x + s * w * 0.3, -out * 0.55, z + f];
    for (const dy of [-0.27, 0.27])
      addBeam(b, [p[0], p[1] + dy, p[2]], [q[0], q[1] + dy, q[2]], 0.04, 0.14, { mat: B.iron });
    for (let i = 1; i < 12; i++) {
      const k = i / 12;
      const c: Vec3 = [p[0] + (q[0] - p[0]) * k, p[1], p[2] + (q[2] - p[2]) * k];
      bar(b, [c[0] - 0.1, c[1] - 0.27, c[2] - 0.015], [c[0] + 0.1, c[1] + 0.27, c[2] + 0.015], B.iron, 0.85);
    }
  }
}

export interface CityBuildingOptions {
  width: number;
  depth: number;
  floors: number;
  style: CityStyle;
  shop: CityShop;
  corner: 'NONE' | 'LEFT' | 'RIGHT' | 'BOTH';
  escape: boolean;
  setback: boolean;
  lit: number;
  snow: boolean;
  detail: 0 | 1;
  seed: number;
}

/** A building of the city: its street front rich, its party walls plain. */
export function buildCityBuilding(o: CityBuildingOptions): Shape {
  const b = new Shape();
  const rng = new Rng(o.seed, 0x6369);
  const bays = (w: number) =>
    Math.max(2, Math.round(w / (o.style === 'GLASS' ? 1.6 : o.style === 'CONCRETE' ? 2.5 : 2.2)));
  const [g, f] = cityFloor(o.style);
  // a tall one steps back from the street
  const lower = o.setback && o.floors > 8 ? Math.round(o.floors * 0.55) : o.floors;
  const tier = (w: number, d: number, floors: number, base: number, main: boolean): void => {
    const side = (yaw: number, wide: number, deep: number, rich: boolean, mine: boolean) => {
      const s = b.vertexCount;
      front(
        b,
        {
          w: wide,
          bays: bays(wide),
          style: o.style,
          floors,
          shop: mine ? o.shop : 'NONE',
          lit: o.lit,
          detail: rich ? o.detail : 1,
          snow: o.snow,
          main: mine && main,
          escape: o.escape,
        },
        rng,
      );
      b.place(s, [Math.sin(yaw) * (deep / 2), -Math.cos(yaw) * (deep / 2), base], yaw);
    };
    const blind = (yaw: number, wide: number, deep: number) => {
      const s = b.vertexCount;
      const top = cityHeight(o.style, floors);
      quad(b, -wide / 2, wide / 2, 0, top + (o.style === 'GLASS' ? 0.7 : 1.12), 0, B.wall);
      // a few windows of stairs and baths
      if (o.style !== 'GLASS')
        for (let j = 1; j < floors; j++)
          for (const x of [-wide * 0.18, wide * 0.24])
            pane(b, x - 0.4, x + 0.4, g + (j - 1) * f + 1.1, g + (j - 1) * f + 2.3, -0.02, {
              lit: rng.next() < o.lit * 0.7,
              rng,
              blind: false,
            });
      b.place(s, [Math.sin(yaw) * (deep / 2), -Math.cos(yaw) * (deep / 2), base], yaw);
    };
    side(0, w, d, true, true);
    const right = o.corner === 'RIGHT' || o.corner === 'BOTH' || !main;
    const left = o.corner === 'LEFT' || o.corner === 'BOTH' || !main;
    if (right) side(Math.PI / 2, d, w, true, false);
    else blind(Math.PI / 2, d, w);
    if (left) side(-Math.PI / 2, d, w, true, false);
    else blind(-Math.PI / 2, d, w);
    blind(Math.PI, w, d);
    const top = base + cityHeight(o.style, floors) + (o.style === 'GLASS' ? 0.5 : 0.62);
    b.tint(0.8);
    b.face(
      [
        b.vert([-w / 2, -d / 2, top]),
        b.vert([w / 2, -d / 2, top]),
        b.vert([w / 2, d / 2, top]),
        b.vert([-w / 2, d / 2, top]),
      ],
      o.snow ? B.snow : B.roof,
      false,
    );
    b.tint(1);
  };
  tier(o.width, o.depth, lower, 0, true);
  let top = cityHeight(o.style, lower) + 0.6;
  if (lower < o.floors) {
    tier(o.width * 0.72, o.depth * 0.72, o.floors - lower, cityHeight(o.style, lower) + 0.4, false);
    top += cityHeight(o.style, o.floors - lower) + 0.4;
  }
  if (o.escape && o.style === 'BRICK' && !o.detail) {
    const s = b.vertexCount;
    fireEscape(b, 0, Math.min(3.6, o.width * 0.42), g + 0.5, f, o.floors - 1);
    b.place(s, [o.width * 0.16, -o.depth / 2, 0]);
  }
  // foot of the walls darker, a breath of soot
  b.paint(0, (p) => 0.8 + 0.2 * smoothstep(0, 2.4, p[2]));
  roofThings(b, o, top, rng, lower < o.floors ? 0.72 : 1);
  return b;
}

function roofThings(b: Shape, o: CityBuildingOptions, z: number, rng: Rng, k: number): void {
  const [w, d] = [o.width * k, o.depth * k];
  const x = rng.range(-0.2, 0.2) * w;
  // the head of the stairs
  bar(b, [x - 1.2, d * 0.05, z], [x + 1.2, d * 0.3, z + 2.3], B.wall, 0.86);
  bar(b, [x - 1.35, d * 0.05 - 0.15, z + 2.3], [x + 1.35, d * 0.3 + 0.15, z + 2.45], B.trim, 0.8);
  for (let i = 0; i < 2; i++) {
    const q: Vec2 = [rng.range(-0.36, 0.36) * w, rng.range(-0.34, -0.1) * d];
    bar(b, [q[0] - 0.55, q[1] - 0.45, z], [q[0] + 0.55, q[1] + 0.45, z + 0.9], B.frame, 0.7);
    addDrum(b, [q[0], q[1], z + 0.9], 0.34, 0.34, 0.08, 10, { mat: B.iron });
  }
  if ((o.style === 'BRICK' || o.style === 'STONE') && o.seed % 2 === 1) {
    // a water tank on legs
    const s = b.vertexCount;
    for (let i = 0; i < 4; i++) {
      const a = TAU / 8 + (i * TAU) / 4;
      const c: Vec2 = [Math.cos(a) * 1.05, Math.sin(a) * 1.05];
      addBeam(b, [c[0] * 1.15, c[1] * 1.15, 0], [c[0], c[1], 2.2], 0.12, 0.12, { mat: B.iron });
      const e: Vec2 = [Math.cos(a + TAU / 4) * 1.05, Math.sin(a + TAU / 4) * 1.05];
      addBeam(b, [c[0], c[1], 1.9], [e[0], e[1], 0.5], 0.05, 0.05, { mat: B.iron });
      addBeam(b, [c[0], c[1], 2.1], [e[0], e[1], 2.1], 0.1, 0.12, { mat: B.iron });
    }
    addDrum(b, [0, 0, 2.2], 1.3, 1.24, 2.5, 16, { mat: B.wood });
    for (const h of [2.6, 3.4, 4.2]) addDrum(b, [0, 0, h], 1.33, 1.32, 0.07, 16, { mat: B.iron });
    b.tint(0.85);
    addLathe(
      b,
      [
        [1.45, 4.68],
        [0, 5.6],
      ],
      16,
      { mat: o.snow ? B.snow : B.wood, smooth: false },
    );
    b.tint(1);
    b.place(s, [w * 0.24, d * 0.06, z]);
  }
  if (o.floors > 9) {
    addDrum(b, [w * 0.05, 0, z + 2.4], 0.16, 0.05, 7, 6, { mat: B.iron });
    addDrum(b, [w * 0.05, 0, z + 9.4], 0.12, 0.12, 0.2, 6, { mat: B.goods });
  }
}

// ---------------------------------------------------------------- signs

/** A sign that stands out from a wall (its back at y = 0) with a picture of glass tubes on both sides. */
function buildNeonSign(o: {
  motif: Motif;
  height: number;
  blade: boolean;
  lit: boolean;
  seed: number;
}): Shape {
  const b = new Shape();
  const h = o.height;
  const [box, rim, tube, bulb, second] = [0, 1, 2, 3, 4];
  const w = o.blade ? h * 0.42 : h;
  const m = o.blade ? w * 0.86 : h * 0.7;
  const yc = -0.35 - w / 2;
  const start = b.vertexCount;
  // drawn in the XZ plane, then turned so that its faces look along the street
  const t = 0.11;
  if (o.blade) {
    const line: Vec2[] = [
      [-w / 2, -h / 2],
      [w / 2, -h / 2 + w * 0.3],
      [w / 2, h / 2 - w * 0.2],
      [w * 0.1, h / 2],
      [-w / 2, h / 2 - w * 0.1],
    ];
    addPanel(b, line, -t, t, { mat: box, edgeMat: () => rim });
  } else addPanel(b, arc(0, 0, w / 2, 0, TAU * (23 / 24), 23), -t, t, { mat: box, edgeMat: () => rim });
  for (const s of [-1, 1]) {
    const q = b.vertexCount;
    motif(b, o.motif, m, 0.045 * Math.max(1, h / 1.6), tube, true);
    b.move(q, [s, 0, 0, 0, 0, s, 0, 0, 0, 0, 1, 0, 0, -(t + 0.05) * -s, o.blade ? h / 2 - w * 0.72 : 0, 1]);
    if (o.blade) {
      // bars of light below the picture, as letters would run
      const n = Math.max(3, Math.floor((h - w * 1.5) / 0.3));
      for (let i = 0; i < n; i++) {
        const z = h / 2 - w * 1.4 - i * 0.3;
        const l = w * (0.22 + 0.12 * ((i * 7 + o.seed) % 3));
        const g = b.vertexCount;
        addTube(
          b,
          [
            [-l, 0, z],
            [l, 0, z],
          ],
          0.028,
          5,
          { mat: second },
        );
        b.paint(g, () => 1);
        for (let v = g; v < b.vertexCount; v++) b.positions[v * 3 + 1] += s * (t + 0.05);
      }
    } else {
      const ring = b.vertexCount;
      const N = 26;
      for (let i = 0; i < N; i++) {
        const a = (i * TAU) / N;
        addBevelBox(
          b,
          [Math.cos(a) * w * 0.45 - 0.03, s * t - 0.03, Math.sin(a) * w * 0.45 - 0.03],
          [Math.cos(a) * w * 0.45 + 0.03, s * t + 0.03, Math.sin(a) * w * 0.45 + 0.03],
          0.02,
          { mat: i % 2 ? bulb : second },
        );
      }
      b.paint(ring, () => 1);
    }
  }
  // faces along X: turned a quarter
  b.move(start, [0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1, 0, 0, yc, 0, 1]);
  for (const z of [h * 0.3, -h * 0.25]) addBeam(b, [0, 0, z], [0, yc + w * 0.4, z], 0.05, 0.05, { mat: rim });
  addBevelBox(b, [-0.12, -0.04, -h * 0.32], [0.12, 0, h * 0.37], 0.01, { mat: rim });
  return b;
}

/** A painted picture in a frame, on posts or for a wall: hills and a sun, a bottle, a shoe of colour. */
function buildBillboard(o: {
  width: number;
  height: number;
  legs: number;
  picture: 'HILLS' | 'DRINK' | 'STARS';
  lit: boolean;
  seed: number;
}): Shape {
  const b = new Shape();
  const rng = new Rng(o.seed, 0x6262);
  const [frame, sky, one, two, three, lamp] = [0, 1, 2, 3, 4, 5];
  const [w, h, z] = [o.width, o.height, o.legs];
  addBevelBox(b, [-w / 2, 0, z], [w / 2, 0.16, z + h], 0.02, { mat: frame });
  const paint = (pts: Vec2[], y: number, mat: number, s = 1) => {
    b.tint(s);
    b.face(
      pts.map(([x, q]) => b.vert([x * (w / 2 - 0.12), y, z + 0.12 + q * (h - 0.24)])),
      mat,
      false,
    );
    b.tint(1);
  };
  paint(
    [
      [-1, 0],
      [1, 0],
      [1, 1],
      [-1, 1],
    ],
    -0.004,
    sky,
  );
  const disc = (x: number, q: number, r: number, y: number, mat: number) =>
    paint(
      Array.from({ length: 24 }, (_, i): Vec2 => [
        x + ((Math.cos((i / 24) * TAU) * r * h) / w) * 2,
        q + Math.sin((i / 24) * TAU) * r,
      ]),
      y,
      mat,
    );
  if (o.picture === 'HILLS') {
    disc(0.35, 0.62, 0.2, -0.008, two);
    paint(
      [
        [-1, 0],
        [1, 0],
        [1, 0.3],
        [0.5, 0.42],
        [0, 0.3],
        [-0.5, 0.52],
        [-1, 0.4],
      ],
      -0.012,
      three,
      0.9,
    );
    paint(
      [
        [-1, 0],
        [1, 0],
        [1, 0.12],
        [0.4, 0.24],
        [-0.2, 0.16],
        [-1, 0.26],
      ],
      -0.016,
      one,
    );
  } else if (o.picture === 'DRINK') {
    disc(-0.35, 0.5, 0.36, -0.008, two);
    paint(
      [
        [-0.47, 0.1],
        [-0.23, 0.1],
        [-0.21, 0.55],
        [-0.29, 0.72],
        [-0.29, 0.9],
        [-0.41, 0.9],
        [-0.41, 0.72],
        [-0.49, 0.55],
      ],
      -0.012,
      one,
    );
    paint(
      [
        [-0.48, 0.25],
        [-0.22, 0.25],
        [-0.21, 0.48],
        [-0.49, 0.48],
      ],
      -0.016,
      frame,
      1,
    );
    for (let i = 0; i < 3; i++)
      paint(
        [
          [0.15, 0.7 - i * 0.2],
          [0.85 - 0.16 * i, 0.7 - i * 0.2],
          [0.85 - 0.16 * i, 0.8 - i * 0.2],
          [0.15, 0.8 - i * 0.2],
        ],
        -0.012,
        i ? three : one,
      );
  } else {
    disc(0, 0.5, 0.3, -0.008, three);
    for (let i = 0; i < 9; i++) disc(rng.range(-0.9, 0.9), rng.range(0.12, 0.9), 0.03, -0.012, two);
    paint(
      [
        [-0.85, 0.42],
        [0.85, 0.5],
        [0.85, 0.58],
        [-0.85, 0.5],
      ],
      -0.014,
      one,
    );
  }
  if (z > 0.2)
    for (const x of [-w * 0.35, w * 0.35]) {
      addBeam(b, [x, 0.1, 0], [x, 0.1, z + h * 0.5], 0.16, 0.16, { mat: frame });
      addBeam(b, [x, 0.9 * Math.min(1.4, z), 0], [x, 0.16, z + h * 0.4], 0.1, 0.1, { mat: frame });
    }
  for (let i = 0; i < 3; i++) {
    const x = (i - 1) * w * 0.33;
    addBeam(b, [x, 0.02, z - 0.05], [x, -0.7, z - 0.02], 0.04, 0.04, { mat: frame });
    addBevelBox(b, [x - 0.16, -0.8, z - 0.04], [x + 0.16, -0.66, z + 0.08], 0.02, { mat: frame });
    addBox(b, [x - 0.13, -0.77, z + 0.08], [x + 0.13, -0.68, z + 0.09], { mat: o.lit ? lamp : frame });
  }
  return b;
}

// ---------------------------------------------------------------- on the pavement

function buildTrafficLight(o: {
  arm: number;
  height: number;
  state: 'RED' | 'AMBER' | 'GREEN' | 'OFF';
}): Shape {
  const b = new Shape();
  const [post, red, amber, green, off, hood] = [0, 1, 2, 3, 4, 5];
  addDrum(b, [0, 0, 0], 0.2, 0.17, 0.35, 10, { mat: post, chamfer: 0.03 });
  addDrum(b, [0, 0, 0.35], 0.085, 0.065, o.height - 0.35, 10, { mat: post });
  const head = (at: Vec3) => {
    const s = b.vertexCount;
    addBevelBox(b, [-0.19, -0.14, -0.52], [0.19, 0.14, 0.52], 0.04, { mat: hood });
    const mats = [red, amber, green];
    ['RED', 'AMBER', 'GREEN'].forEach((n, i) => {
      const q = b.vertexCount;
      addLathe(
        b,
        [
          [0, 0.03],
          [0.08, 0.022],
          [0.115, 0],
        ],
        12,
        { mat: o.state === n ? mats[i] : off },
      );
      b.tint(0.8);
      addTube(
        b,
        arc(0, 0, 0.135, -0.35, Math.PI + 0.35, 8).map(([x, y]): Vec3 => [x, y, 0.1]),
        0.012,
        4,
        { mat: hood },
      );
      for (let k = 0; k < 8; k++) {
        const [a0, a1] = [-0.35 + (k / 8) * (Math.PI + 0.7), -0.35 + ((k + 1) / 8) * (Math.PI + 0.7)];
        const p = (a: number, z: number): Vec3 => [Math.cos(a) * 0.135, Math.sin(a) * 0.135, z];
        b.face([b.vert(p(a0, 0)), b.vert(p(a1, 0)), b.vert(p(a1, 0.17)), b.vert(p(a0, 0.17))], hood);
        b.face([b.vert(p(a0, 0.17)), b.vert(p(a1, 0.17)), b.vert(p(a1, 0)), b.vert(p(a0, 0))], hood);
      }
      b.tint(1);
      // from lying in XY to looking to the front
      b.move(q, [1, 0, 0, 0, 0, 0, 1, 0, 0, -1, 0, 0, 0, -0.14, 0.33 - i * 0.33, 1]);
    });
    b.place(s, at);
  };
  if (o.arm > 0) {
    addTube(
      b,
      [
        [0, 0, o.height - 0.15],
        [o.arm * 0.12, 0, o.height + 0.1],
        [o.arm, 0, o.height + 0.22],
      ],
      (i) => 0.06 - i * 0.012,
      7,
      { mat: post },
    );
    head([o.arm, 0, o.height - 0.35]);
  }
  head([0, -0.2, Math.min(o.height - 0.6, 2.9)]);
  addBevelBox(b, [-0.09, -0.16, 1], [0.09, -0.06, 1.3], 0.02, {
    mat: amber === 2 && o.state !== 'OFF' ? hood : hood,
  });
  return b;
}

function buildCityLamp(o: { height: number; arms: number; lit: boolean }): Shape {
  const b = new Shape();
  const H = o.height;
  addDrum(b, [0, 0, 0], 0.17, 0.13, 0.9, 10, { mat: 0, chamfer: 0.03 });
  addDrum(b, [0, 0, 0.9], 0.08, 0.05, H - 1.2, 10, { mat: 0 });
  for (let i = 0; i < o.arms; i++) {
    const s = b.vertexCount;
    addTube(
      b,
      [
        [0, 0, H - 0.5],
        [0, -0.12, H - 0.1],
        [0, -0.55, H + 0.06],
        [0, -1.25, H + 0.1],
      ],
      0.04,
      7,
      { mat: 0 },
    );
    addBevelBox(b, [-0.15, -1.95, H + 0.02], [0.15, -1.15, H + 0.16], 0.05, { mat: 0 });
    addBox(b, [-0.11, -1.88, H], [0.11, -1.28, H + 0.02], { mat: o.lit ? 1 : 2 });
    b.place(s, [0, 0, 0], i * Math.PI);
  }
  return b;
}

function buildHydrant(): Shape {
  const b = new Shape();
  addLathe(
    b,
    [
      [0, 0],
      [0.17, 0],
      [0.17, 0.05],
      [0.12, 0.07],
      [0.11, 0.42],
      [0.145, 0.44],
      [0.145, 0.49],
      [0.12, 0.5],
      [0.1, 0.6],
      [0.045, 0.66],
      [0.045, 0.71],
      [0, 0.71],
    ],
    14,
    { mat: 0 },
  );
  for (const [a, r, l] of [
    [0, 0.055, 0.19],
    [Math.PI, 0.055, 0.19],
    [Math.PI / 2, 0.075, 0.2],
  ]) {
    const s = b.vertexCount;
    addDrum(b, [0, 0, 0], r, r, l, 10, { mat: 0 });
    addDrum(b, [0, 0, l - 0.05], r * 1.3, r * 1.3, 0.06, 8, { mat: 1, chamfer: 0.01 });
    // along +X, then turned
    b.move(s, [0, 0, 1, 0, 0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 0.36, 1]);
    b.place(s, [0, 0, 0], a - Math.PI);
  }
  return b;
}

function buildLitterBin(): Shape {
  const b = new Shape();
  addDrum(b, [0, 0, 0.04], 0.25, 0.29, 0.8, 16, { mat: 1 });
  for (let i = 0; i < 18; i++) {
    const a = (i / 18) * TAU;
    addBoxBetween(
      b,
      [Math.cos(a) * 0.28, Math.sin(a) * 0.28, 0.02],
      [Math.cos(a) * 0.325, Math.sin(a) * 0.325, 0.86],
      0.03,
      0.02,
      [Math.cos(a), Math.sin(a), 0],
      { mat: 0 },
    );
  }
  for (const [r, z] of [
    [0.3, 0.06],
    [0.33, 0.84],
  ])
    addTube(
      b,
      arc(0, 0, r, 0, TAU * (15 / 16), 15).map(([x, y]): Vec3 => [x, y, z]),
      0.02,
      5,
      { mat: 0, cyclic: true },
    );
  addLathe(
    b,
    [
      [0.33, 0.88],
      [0.26, 1],
      [0.12, 1.02],
      [0.11, 0.98],
    ],
    16,
    { mat: 0 },
  );
  return b;
}

function buildPhoneBox(o: { lit: boolean }): Shape {
  const b = new Shape();
  const [body, glass, inside, black] = [0, 1, 2, 3];
  const [r, h] = [0.45, 2.3];
  addBevelBox(b, [-r, -r, 0], [r, r, 0.12], 0.02, { mat: body });
  for (const x of [-1, 1])
    for (const y of [-1, 1])
      addBevelBox(
        b,
        [x * r - (x > 0 ? 0.09 : 0), y * r - (y > 0 ? 0.09 : 0), 0.12],
        [x * r + (x > 0 ? 0 : 0.09), y * r + (y > 0 ? 0 : 0.09), h],
        0.012,
        { mat: body },
      );
  addBevelBox(b, [-r - 0.03, -r - 0.03, h - 0.02], [r + 0.03, r + 0.03, h + 0.24], 0.03, { mat: body });
  addBox(b, [-r + 0.1, -r - 0.036, h + 0.04], [r - 0.1, r + 0.036, h + 0.18], {
    mat: o.lit ? inside : glass,
  });
  addLathe(
    b,
    [
      [r * 1.3, h + 0.24],
      [r * 1.05, h + 0.34],
      [0, h + 0.42],
    ],
    4,
    { mat: body, smooth: false, angle0: TAU / 8 },
  );
  for (let k = 0; k < 4; k++) {
    const s = b.vertexCount;
    const pz = (z: number) =>
      addBox(b, [-r + 0.09, -r + 0.02, z - 0.015], [r - 0.09, -r + 0.05, z + 0.015], { mat: body });
    if (k !== 2) for (let i = 1; i < 7; i++) pz(0.3 + i * 0.27);
    addBox(b, [-r + 0.09, -r + 0.02, 0.12], [r - 0.09, -r + 0.06, 0.32], { mat: body });
    if (k !== 2)
      for (const x of [-0.17, 0.17])
        addBox(b, [x - 0.012, -r + 0.02, 0.3], [x + 0.012, -r + 0.05, h], { mat: body });
    else quad(b, -r + 0.09, r - 0.09, 0.3, h, -r + 0.05, body);
    b.place(s, [0, 0, 0], (k * TAU) / 4);
  }
  // the telephone at the back, a lamp in the roof
  addBevelBox(b, [-0.16, r - 0.22, 1], [0.16, r - 0.06, 1.7], 0.02, { mat: black });
  addTube(
    b,
    [
      [-0.1, r - 0.25, 1.55],
      [-0.1, r - 0.3, 1.42],
      [-0.1, r - 0.25, 1.28],
    ],
    0.03,
    6,
    { mat: black },
  );
  addDrum(b, [0.06, r - 0.235, 1.4], 0.06, 0.06, 0.02, 10, { mat: glass });
  addBox(b, [-0.2, -0.2, h - 0.05], [0.2, 0.2, h - 0.02], { mat: o.lit ? inside : glass });
  return b;
}

function buildBusShelter(o: { width: number; lit: boolean }): Shape {
  const b = new Shape();
  const [metal, clear, wood, poster, lamp, art] = [0, 1, 2, 3, 4, 5];
  const w = o.width / 2;
  for (const x of [-w, w])
    for (const y of [-0.55, 0.62])
      if (y > 0 || x > 0)
        addBevelBox(b, [x - 0.04, y - 0.04, 0], [x + 0.04, y + 0.04, 2.35], 0.01, { mat: metal });
  addBevelBox(b, [-w - 0.15, -0.95, 2.35], [w + 0.15, 0.75, 2.47], 0.04, { mat: metal });
  addBox(b, [-w + 0.2, -0.3, 2.33], [w - 0.2, -0.18, 2.35], { mat: o.lit ? lamp : metal });
  const n = Math.max(2, Math.round(o.width / 1.2));
  for (let i = 0; i < n; i++) {
    const [a, e] = [-w + (o.width * i) / n, -w + (o.width * (i + 1)) / n];
    addBox(b, [a + 0.05, 0.6, 0.25], [e - 0.05, 0.615, 2.25], { mat: clear });
    if (i) addBox(b, [a - 0.02, 0.6, 0], [a + 0.02, 0.64, 2.35], { mat: metal });
  }
  // the poster at its end, bright at night
  addBevelBox(b, [w - 0.07, -0.5, 0.35], [w + 0.07, 0.55, 2.15], 0.02, { mat: metal });
  for (const s of [-1, 1]) {
    const q = b.vertexCount;
    quad(b, -0.42, 0.42, 0.5, 2, -0.075, o.lit ? lamp : poster);
    b.tint(0.8);
    quad(b, -0.42, 0.42, 0.5, 1.1, -0.079, art);
    b.tint(1);
    b.place(q, [w, 0.02, 0], (s * Math.PI) / 2);
  }
  for (let i = 0; i < 4; i++)
    addBevelBox(b, [-w + 0.35, 0.12 + i * 0.1, 0.44], [w - 0.7, 0.2 + i * 0.1, 0.48], 0.01, { mat: wood });
  for (const x of [-w + 0.6, w - 0.95])
    addBevelBox(b, [x - 0.03, 0.14, 0], [x + 0.03, 0.48, 0.44], 0.01, { mat: metal });
  return b;
}

export const CITY_PROPS: SetPropDef[] = [
  prop({
    id: 'city_building',
    name: 'City Building',
    category: 'BUILDINGS',
    description:
      'Building of many floors with its front at the street: brick with fire escapes, cut stone with balconies, ' +
      'concrete with bands of windows or a tower of glass; a shop one can look into, a roof with its tanks and vents',
    params: {
      width: metres(5, 40, 11, 'Width of the front'),
      depth: metres(6, 40, 12, 'Depth'),
      floors: count(2, 28, 5, 'Floors with the one at the street'),
      style: choice(CITY_STYLES, 'BRICK', 'What it is built of'),
      shop: choice(CITY_SHOPS, 'NONE', 'The shop at the street'),
      corner: choice(
        ['NONE', 'LEFT', 'RIGHT', 'BOTH'] as const,
        'NONE',
        'Sides with windows beside the front; the others are plain',
      ),
      escape: flag(false, 'Iron stairs before the windows (BRICK)'),
      setback: flag(true, 'From nine floors on, its upper part stands back'),
      lit: share(0, 'Share of the windows with light'),
      snow: flag(false, 'Snow on its roof and sills'),
      detail: z01('0 for close up, 1 for the distance'),
      seed: seed(),
    },
    slots: BUILDING_TOKENS,
    recolor: (p): Record<string, string> => ({
      ...(p.style === 'STONE' ? { brick: 'plaster' } : {}),
      ...(p.style === 'CONCRETE' ? { brick: 'concrete' } : {}),
      ...(p.style === 'GLASS'
        ? { brick: 'concrete', glass: 'glass_b', paint: 'glass_b', stone_c: 'steel' }
        : {}),
    }),
    crease: 0.5,
    build: (p) => buildCityBuilding({ ...p, detail: p.detail as 0 | 1 }),
  }),
  prop({
    id: 'neon_sign',
    name: 'Neon Sign',
    category: 'STREET',
    description:
      'Sign that stands out from a wall (its back at y = 0) with a picture of glass tubes on both sides',
    params: {
      motif: choice(MOTIFS, 'CUP', 'Its picture'),
      height: metres(0.5, 9, 1.5, 'Height'),
      blade: flag(false, 'Tall and narrow with bars of light below the picture'),
      lit: flag(true, 'It burns'),
      seed: seed(),
    },
    slots: ['black', 'steel', 'neon', 'neon_c', 'neon_b'],
    recolor: (p): Record<string, string> => (p.lit ? {} : { neon: 'tile', neon_b: 'tile', neon_c: 'bulb' }),
    build: buildNeonSign,
  }),
  prop({
    id: 'billboard',
    name: 'Billboard',
    category: 'STREET',
    description: 'Painted advertisement in a frame, on legs or for a wall, with lamps before it',
    params: {
      width: metres(1, 16, 6, 'Width'),
      height: metres(0.6, 9, 3, 'Height of the picture'),
      legs: metres(0, 8, 1.6, 'Height of its legs'),
      picture: choice(['HILLS', 'DRINK', 'STARS'] as const, 'HILLS', 'What is painted on it'),
      lit: flag(false, 'Its lamps burn'),
      seed: seed(),
    },
    slots: ['steel', 'cloth_b', 'cloth', 'fabric_b', 'cloth_c', 'lamp'],
    build: buildBillboard,
  }),
  prop({
    id: 'traffic_light',
    name: 'Traffic Light',
    category: 'STREET',
    description: 'Post with a traffic light towards −Y, another one on an arm over the road (+X)',
    params: {
      height: metres(2.5, 8, 5.2, 'Height of the arm'),
      arm: metres(0, 7, 3.6, 'Length of the arm; 0: none'),
      state: choice(['RED', 'AMBER', 'GREEN', 'OFF'] as const, 'GREEN', 'Which light burns'),
    },
    slots: ['iron', 'red_lamp', 'lamp', 'green_lamp', 'black', 'sign'],
    build: buildTrafficLight,
  }),
  prop({
    id: 'city_lamp',
    name: 'Tall Street Lamp',
    category: 'STREET',
    description: 'Steel mast with a lamp on an arm over the road (−Y), or one on each side',
    params: {
      height: metres(3, 14, 7.4, 'Height'),
      arms: count(1, 2, 1, 'Arms'),
      lit: flag(false, 'It burns'),
    },
    slots: ['iron', 'lamp', 'bulb'],
    build: buildCityLamp,
  }),
  prop({
    id: 'hydrant',
    name: 'Hydrant',
    category: 'STREET',
    description: 'Fire hydrant, 0.7 m high',
    params: {},
    slots: ['band', 'steel'],
    build: buildHydrant,
  }),
  prop({
    id: 'litter_bin',
    name: 'Litter Bin',
    category: 'STREET',
    description: 'Round bin with iron slats and a lid, 1 m high',
    params: {},
    slots: ['iron', 'black'],
    build: buildLitterBin,
  }),
  prop({
    id: 'phone_box',
    name: 'Telephone Box',
    category: 'STREET',
    description:
      'Telephone box with windows on three sides, 0.9 m wide; its inside is empty but for the telephone',
    params: { lit: flag(false, 'Its lamps burn') },
    slots: ['band', 'glass', 'pane', 'black'],
    build: buildPhoneBox,
  }),
  prop({
    id: 'bus_shelter',
    name: 'Bus Shelter',
    category: 'STREET',
    description: 'Shelter at a bus stop: glass, a roof, a poster at its end, a bench inside (0.48 m)',
    params: { width: metres(2, 7, 3.6, 'Width'), lit: flag(false, 'Its lamp and poster burn') },
    slots: ['iron', 'clear', 'wood', 'paper', 'sky_pane', 'cloth_c'],
    places: (p) => [
      {
        name: 'bus_bench',
        at: [-0.4, 0.32, 0.48],
        yaw: 0,
        radius: 0,
        note: `on the bench of the bus stop (seat 0.48 m, ${p.width - 1.05} m long)`,
      },
    ],
    build: buildBusShelter,
  }),
];

function z01(text: string) {
  return count(0, 1, 0, text);
}
