import type { Vec2, Vec3 } from '../../math/types';
import { addBox, addLathe, addTube, clampNum, smoothstep } from '../../generate/builder';
import { Rng } from '../../generate/random';
import { Shape, addBeam, addBevelBox, addDrum, addPanel, arc, offset } from '../shape';
import {
  BUILDING_SLOTS,
  S,
  addChimney,
  addDoor,
  addFacade,
  addGableRoof,
  addLantern,
  addMasonryHints,
  addSignBoard,
  addStoneCourses,
  addWindow,
  type Opening,
} from './building';
import { choice, count, flag, metres, prop, seed, share, type SetPropDef } from './define';

/*
 * Houses of a village and its church. A house stands with its front at −Y; its windows sit on axes that
 * run through all floors, its ground floor can be a shop.
 */

export const WALL_STYLES = ['PLASTER', 'TIMBER', 'BOARDS', 'STONE'] as const;
export const ROOF_STYLES = ['TILE', 'SLATE', 'SHINGLE', 'THATCH'] as const;
export const SHOPS = ['NONE', 'BAKERY', 'INN', 'BOOKS', 'FLOWERS', 'GROCER', 'CAFE'] as const;
export type Shop = (typeof SHOPS)[number];

export interface HouseOptions {
  width: number;
  depth: number;
  floors: number;
  wall: (typeof WALL_STYLES)[number];
  roof: (typeof ROOF_STYLES)[number];
  /** The gable to the street, or the eaves. */
  gable: boolean;
  shop: Shop;
  shutters: boolean;
  flowers: boolean;
  dormers: boolean;
  lit: boolean;
  age: number;
  snow: number;
  detail: 0 | 1;
  seed: number;
}

const FLOOR = 2.7;

/** How high the walls of a house are. */
export const wallHeight = (floors: number): number => 0.3 + floors * FLOOR;

const houseRng = (o: Pick<HouseOptions, 'seed'>): Rng => new Rng(o.seed, 0x686f);

/** Which of the openings of a front its door is, and where it is across the front (m). */
function doorOf(o: Pick<HouseOptions, 'width' | 'shop'>, rng: Rng): { axes: number; at: number; x: number } {
  const axes = Math.max(2, Math.round(o.width / 2.05));
  const shop = o.shop !== 'NONE';
  const at = shop ? (rng.chance(0.5) ? 0 : axes - 1) : rng.int(0, axes - 1);
  const x = -o.width / 2 + (o.width * (at + 0.5)) / axes + (shop ? (at ? 0.12 : -0.12) : 0);
  return { axes, at, x };
}

/** Where the door of a house is across its front (m), to stand before it. */
export const houseDoorX = (o: Pick<HouseOptions, 'width' | 'shop' | 'seed'>): number =>
  doorOf(o, houseRng(o)).x;

export function buildHouse(o: HouseOptions): Shape {
  const rng = houseRng(o);
  const b = new Shape();
  const W = o.width;
  const D = o.depth;
  const base = 0.3;
  const H = wallHeight(o.floors);
  const pitch = o.roof === 'THATCH' ? 0.86 : o.gable ? 0.86 : 0.74;
  const half = (o.gable ? W : D) / 2;
  const ridge = H + half * Math.tan(pitch);
  const timber = o.wall === 'TIMBER';
  // the upper floors of a timbered house stand out over the street
  const jet = timber && o.floors > 1 ? 0.22 : 0;
  const prof = o.wall === 'BOARDS' ? ({ kind: 'BOARDS', row: 0.19 } as const) : ({ kind: 'FLAT' } as const);
  const unit = (at: Vec3, yaw: number, f: () => void): void => {
    const start = b.vertexCount;
    f();
    b.place(start, at, yaw);
  };

  // ------------------------------------------------ footing
  addStoneCourses(b, {
    half: [W / 2 + 0.05, D / 2 + 0.05],
    z0: -0.5,
    z1: base + 0.05,
    row: 0.42,
    rng: rng.fork(1),
    jut: 0.04,
    block: 0.7,
  });
  b.paint(0, (p) => 0.6 + 0.4 * smoothstep(-0.1, 0.3, p[2]));

  // ------------------------------------------------ front
  const shop = o.shop !== 'NONE';
  const { axes, at: doorAt, x: doorX } = doorOf(o, rng);
  const ax = (i: number) => -W / 2 + (W * (i + 0.5)) / axes;
  const doorW = shop ? 1.05 : 0.98;
  const doorH = 2.12;
  const winW = Math.min(1.08, (W / axes) * 0.43);
  const winH = 1.32;
  const front: Opening[] = [];
  front.push({ x: doorX, z: 0, w: doorW, h: doorH });
  let shopWin: Opening | null = null;
  if (shop) {
    const from = doorAt ? -W / 2 + 0.42 : doorX + doorW / 2 + 0.42;
    const to = doorAt ? doorX - doorW / 2 - 0.42 : W / 2 - 0.42;
    shopWin = { x: (from + to) / 2, z: 0.62, w: Math.min(3.4, to - from), h: 1.55 };
    front.push(shopWin);
  } else for (let i = 0; i < axes; i++) if (i !== doorAt) front.push({ x: ax(i), z: 0.8, w: winW, h: winH });
  const upper: Opening[] = [];
  for (let f = 1; f < o.floors; f++)
    for (let i = 0; i < axes; i++) upper.push({ x: ax(i), z: f * FLOOR + 0.72, w: winW, h: winH });
  const attic: Opening[] = [];
  const attics = o.gable && half * Math.tan(pitch) > 2.1;
  if (attics) attic.push({ x: 0, z: H - base + 0.55, w: 0.8, h: 1 });
  const slope = (x: number) => H - base + (half - Math.abs(x)) * Math.tan(pitch) + 0.02;
  const wallTop = o.gable ? ridge - base : H - base;
  const facade = (
    L: number,
    at: Vec3,
    yaw: number,
    z0: number,
    z1: number,
    openings: Opening[],
    gable: boolean,
  ): void => {
    const start = b.vertexCount;
    addFacade(b, {
      x0: -L / 2,
      x1: L / 2,
      z0,
      z1,
      openings,
      reveal: 0.16,
      mat: S.wall,
      revealMat: o.wall === 'BOARDS' ? S.trim : S.wall,
      profile: prof,
      rng: rng.fork(Math.round(yaw * 10) + Math.round(z0 * 7) + 3),
      foot: z0 > 0 ? 0.92 : 0.68,
      top: gable ? slope : undefined,
    });
    if (o.detail === 0 && o.wall !== 'BOARDS') {
      const n =
        o.wall === 'STONE'
          ? Math.round(L * (z1 - z0) * 1.5)
          : timber
            ? 0
            : Math.round(L * (z1 - z0) * 0.22 * (0.3 + o.age));
      addMasonryHints(b, {
        x0: -L / 2 + 0.12,
        x1: L / 2 - 0.12,
        z0: Math.max(z0, 0.05),
        z1: z1 - 0.1,
        count: n,
        openings,
        mat: o.wall === 'STONE' ? S.wall_b : S.stone,
        rng: rng.fork(Math.round(yaw * 10) + 50 + Math.round(z0)),
        size: o.wall === 'STONE' ? [0.46, 0.22] : [0.26, 0.09],
        top: gable ? slope : undefined,
      });
    }
    b.place(start, at, yaw);
  };
  const split = jet > 0 ? FLOOR : wallTop;
  facade(
    W,
    [0, -D / 2, base],
    0,
    0,
    Math.min(split, wallTop),
    jet > 0 ? front : [...front, ...upper, ...attic],
    o.gable && jet === 0,
  );
  if (jet > 0) {
    facade(W, [0, -D / 2 - jet, base], 0, FLOOR, wallTop, [...upper, ...attic], o.gable);
    // the beam it rests on, and its brackets
    b.tint(0.8);
    addBox(b, [-W / 2, -D / 2 - jet - 0.02, base + FLOOR - 0.2], [W / 2, -D / 2 + 0.02, base + FLOOR], {
      mat: S.timber,
    });
    b.tint(0.95);
    for (let i = 0; i <= axes; i++) {
      const x = clampNum(-W / 2 + (W * i) / axes, -W / 2 + 0.1, W / 2 - 0.1);
      addBeam(
        b,
        [x, -D / 2 + 0.02, base + FLOOR - 0.72],
        [x, -D / 2 - jet, base + FLOOR - 0.16],
        0.12,
        0.12,
        { mat: S.timber },
      );
    }
  }

  // ------------------------------------------------ sides and back
  const sideAxes = Math.max(1, Math.round(D / 3));
  for (const side of [-1, 1] as const) {
    const holes: Opening[] = [];
    for (let f = 0; f < o.floors; f++)
      for (let i = 0; i < sideAxes; i++) {
        const x = -D / 2 + (D * (i + 0.5)) / sideAxes;
        if (rng.chance(0.72)) holes.push({ x, z: f * FLOOR + 0.8, w: winW * 0.9, h: winH * 0.92 });
      }
    const top = !o.gable;
    if (top && half * Math.tan(pitch) > 2.4) holes.push({ x: 0, z: H - base + 0.5, w: 0.7, h: 0.85 });
    facade(D, [(side * W) / 2, 0, base], (side * Math.PI) / 2, 0, top ? ridge - base : H - base, holes, top);
    if (jet > 0) {
      // the cheek of the part that stands out
      b.tint(0.9);
      const x = (side * W) / 2;
      const v = [
        [x, -D / 2 - jet, base + FLOOR],
        [x, -D / 2, base + FLOOR],
        [x, -D / 2, H + 0.05],
        [x, -D / 2 - jet, H + 0.05],
      ].map((p) => b.vert(p as Vec3));
      b.face(side > 0 ? v : v.reverse(), S.wall, false);
    }
    unit([(side * W) / 2, 0, base], (side * Math.PI) / 2, () => {
      for (const h of holes)
        unit([h.x, 0, h.z], 0, () =>
          addWindow(b, {
            w: h.w,
            h: h.h,
            lit: rng.chance(0.6) && o.lit,
            panes: [2, 2],
            casing: 0.08,
            shutters: false,
            snow: o.snow > 0,
            rng,
            detail: 1,
          }),
        );
      if (timber) frame(b, D, 0, H - base, holes, o.floors, top ? slope : null, rng);
    });
  }
  const back: Opening[] = [];
  for (let f = 0; f < o.floors; f++)
    for (let i = 0; i < axes; i++)
      if (rng.chance(0.6)) back.push({ x: ax(i), z: f * FLOOR + 0.8, w: winW * 0.9, h: winH * 0.92 });
  facade(W, [0, D / 2, base], Math.PI, 0, wallTop, back, o.gable);
  unit([0, D / 2, base], Math.PI, () => {
    for (const h of back)
      unit([h.x, 0, h.z], 0, () =>
        addWindow(b, {
          w: h.w,
          h: h.h,
          lit: rng.chance(0.5) && o.lit,
          panes: [2, 2],
          casing: 0.08,
          rng,
          detail: 1,
        }),
      );
  });

  // ------------------------------------------------ windows and doors of the front
  const lit = () => rng.chance(0.78) && o.lit;
  for (const h of front.slice(1))
    if (h !== shopWin)
      unit([h.x, -D / 2, base + h.z], 0, () =>
        addWindow(b, {
          w: h.w,
          h: h.h,
          lit: lit(),
          panes: [2, 3],
          shutters: o.shutters,
          flowers: o.flowers && o.snow <= 0 && rng.chance(0.7),
          curtains: true,
          snow: o.snow > 0,
          rng,
          detail: o.detail,
        }),
      );
  for (const h of [...upper, ...attic])
    unit([h.x, -D / 2 - jet, base + h.z], 0, () =>
      addWindow(b, {
        w: h.w,
        h: h.h,
        lit: lit(),
        panes: [2, h.h > 1.1 ? 3 : 2],
        shutters: o.shutters && h.w > 0.85 && h.z < H - base,
        flowers: o.flowers && o.snow <= 0 && rng.chance(0.55),
        curtains: rng.chance(0.7),
        snow: o.snow > 0,
        rng,
        detail: o.detail,
      }),
    );
  unit([doorX, -D / 2, base], 0, () =>
    addDoor(b, {
      w: doorW,
      h: doorH,
      style: shop ? 'GLASS' : rng.pick(['PLANK', 'PANEL', 'PANEL'] as const),
      lit: o.lit,
      step: base + 0.12,
      rng,
      detail: o.detail,
    }),
  );
  if (!shop && !timber && o.floors > 1 && rng.chance(0.75)) {
    // a small roof over the door
    b.tint(0.95);
    const y = -D / 2;
    const z = base + doorH + 0.42;
    for (const s of [-1, 1]) {
      addBeam(b, [doorX + s * 0.62, y, z - 0.42], [doorX + s * 0.62, y - 0.5, z - 0.02], 0.07, 0.07, {
        mat: S.trim,
      });
      const st = b.vertexCount;
      addBox(b, [0, y - 0.68, -0.03], [0.92, y + 0.02, 0.03], { mat: S.roof });
      b.place(st, [doorX, 0, z + 0.4], 0);
      const P = b.positions;
      for (let i = st * 3; i < P.length; i += 3) {
        const u = P[i] - doorX;
        P[i] = doorX + s * u;
        P[i + 2] -= u * 0.5;
      }
      if (s < 0) for (let f = b.faceCount - 6; f < b.faceCount; f++) b.faces[f].reverse();
    }
  }
  if (timber) {
    if (jet > 0) {
      unit([0, -D / 2, base], 0, () => frame(b, W, 0, FLOOR - 0.2, front, 1, null, rng));
      unit([0, -D / 2 - jet, base], 0, () =>
        frame(b, W, FLOOR, H - base, [...upper, ...attic], o.floors, o.gable ? slope : null, rng),
      );
    } else
      unit([0, -D / 2, base], 0, () =>
        frame(b, W, 0, H - base, [...front, ...attic], o.floors, o.gable ? slope : null, rng),
      );
  } else if (o.wall !== 'BOARDS' && o.detail === 0) {
    // quoins at the corners
    for (const x of [-1, 1])
      for (let i = 0, z = base + 0.06; z < H - 0.3; i++, z += 0.36) {
        const w = i % 2 ? 0.34 : 0.22;
        b.tint(rng.range(0.8, 1));
        const x0 = x > 0 ? W / 2 - w : -W / 2 - 0.025;
        addBox(b, [x0, -D / 2 - 0.028, z], [x0 + w + 0.025, -D / 2 + 0.1, z + 0.32], { mat: S.stone });
      }
  } else {
    b.tint(1);
    for (const x of [-1, 1])
      for (const y of [-1, 1])
        addBox(
          b,
          [x * (W / 2) - 0.07, y * (D / 2) - 0.07, base],
          [x * (W / 2) + 0.07, y * (D / 2) + 0.07, H],
          { mat: S.trim },
        );
  }
  if (shop) shopFront(b, o, { win: shopWin!, doorX, y: -D / 2, base, W, jet, rng: rng.fork(77) });
  else if (rng.chance(0.6) && o.detail === 0)
    addLantern(b, [doorX + (doorX > 0 ? -0.86 : 0.86), -D / 2, base + 1.85], 1.15);

  // ------------------------------------------------ roof
  const roof = b.vertexCount;
  const over = 0.34;
  addGableRoof(b, {
    length: (o.gable ? D : W) + over * 2 + (o.gable ? jet : 0),
    x0: -(o.gable ? D : W) / 2 - over - (o.gable ? jet : 0),
    half,
    eaves: o.roof === 'THATCH' ? 0.42 : 0.46,
    z: H,
    pitch,
    style: o.roof,
    age: o.age,
    snow: o.snow,
    rng: rng.fork(7),
    detail: o.detail,
  });
  if (o.gable) b.place(roof, [0, 0, 0], Math.PI / 2);
  else if (jet > 0) {
    // the eaves reach over the part that stands out
    b.tint(0.85);
    addBox(b, [-W / 2 - over, -D / 2 - jet, H - 0.12], [W / 2 + over, -D / 2, H], { mat: S.timber });
  }
  // cornice
  if (!timber) {
    b.tint(0.96);
    if (o.gable)
      for (const s of [-1, 1])
        addBox(
          b,
          [s > 0 ? W / 2 : -W / 2 - 0.09, -D / 2, H - 0.2],
          [s > 0 ? W / 2 + 0.09 : -W / 2, D / 2, H - 0.04],
          { mat: S.trim },
        );
    else
      for (const s of [-1, 1])
        addBox(
          b,
          [-W / 2 - 0.04, s > 0 ? D / 2 : -D / 2 - 0.09, H - 0.2],
          [W / 2 + 0.04, s > 0 ? D / 2 + 0.09 : -D / 2, H - 0.04],
          { mat: S.trim },
        );
  }
  if (o.dormers && !o.gable) {
    const n = Math.max(1, axes - 1);
    for (let i = 0; i < n; i++)
      dormer(b, {
        x: -W / 2 + (W * (i + 0.5)) / n,
        y: -D / 2 + 0.55,
        z: H + 0.55 * Math.tan(pitch),
        pitch,
        lit: lit(),
        snow: o.snow,
        detail: o.detail,
        rng: rng.fork(200 + i),
      });
  }
  const cx = o.gable ? rng.pick([-0.22, 0.22]) * W : rng.pick([-1, 1]) * (W / 2 - 0.75);
  const cy = o.gable ? D * 0.14 : D * 0.06;
  const off = o.gable ? Math.abs(cx) : Math.abs(cy);
  addChimney(b, [cx, cy, ridge - off * Math.tan(pitch) - 0.45], {
    half: [0.34, 0.3],
    top: ridge + 0.75,
    rng: rng.fork(9),
    snow: o.snow,
    brick: true,
    detail: o.detail,
  });
  return b;
}

/** The timber frame on a facade (facade coordinates): sills, posts beside the windows, braces. */
function frame(
  b: Shape,
  L: number,
  z0: number,
  z1: number,
  holes: readonly Opening[],
  floors: number,
  top: ((x: number) => number) | null,
  rng: Rng,
): void {
  const t = 0.15;
  const y = -0.045;
  const bar = (x0: number, x1: number, a: number, c: number) => {
    if (x1 - x0 < 0.03 || c - a < 0.03) return;
    b.tint(rng.range(0.82, 1));
    // the ends of the beams stand out a little over the side walls
    const [e0, e1] = [x0 < 0.001 - L / 2 ? 0.012 : 0, x1 > L / 2 - 0.001 ? 0.012 : 0];
    addBox(b, [x0 - e0, y, a], [x1 + e1, 0.02, c], { mat: S.timber });
  };
  const levels = [z0];
  for (let f = 1; f < floors; f++) if (f * FLOOR > z0 + 0.5 && f * FLOOR < z1 - 0.5) levels.push(f * FLOOR);
  levels.push(z1);
  const free = (x0: number, x1: number, a: number, c: number) =>
    !holes.some(
      (h) => x1 > h.x - h.w / 2 - 0.09 && x0 < h.x + h.w / 2 + 0.09 && c > h.z - 0.09 && a < h.z + h.h + 0.09,
    );
  for (let k = 0; k + 1 < levels.length; k++) {
    const a = levels[k];
    const c = levels[k + 1];
    const doors = holes.filter((h) => h.z <= a + 0.05 && h.z + h.h > a);
    // sill beam, broken by doors
    let from = -L / 2;
    for (const d of doors.slice().sort((p, q) => p.x - q.x)) {
      bar(from, d.x - d.w / 2 - 0.1, a, a + t);
      from = d.x + d.w / 2 + 0.1;
    }
    bar(from, L / 2, a, a + t);
    bar(-L / 2, L / 2, c - t, c);
    const row = holes.filter((h) => h.z >= a - 0.05 && h.z < c - 0.4);
    const posts = new Set<number>([-L / 2 + t / 2, L / 2 - t / 2]);
    for (const h of row) for (const s of [-1, 1]) posts.add(h.x + s * (h.w / 2 + 0.17));
    const xs = [...posts].filter((x) => Math.abs(x) <= L / 2 - t / 2 + 1e-6).sort((p, q) => p - q);
    const kept: number[] = [];
    for (const x of xs) if (!kept.length || x - kept[kept.length - 1] > 0.3) kept.push(x);
    for (const x of kept)
      if (free(x - t / 2, x + t / 2, a + t, c - t)) bar(x - t / 2, x + t / 2, a + t, c - t);
    for (let i = 0; i + 1 < kept.length; i++) {
      const x0 = kept[i] + t / 2;
      const x1 = kept[i + 1] - t / 2;
      if (x1 - x0 < 0.35) continue;
      const h = row.find((q) => q.x > x0 && q.x < x1);
      if (h) {
        // rails under and over a window, a short cross in the field below
        if (h.z > a + 0.7) {
          bar(x0, x1, h.z - 0.24, h.z - 0.12);
          b.tint(0.9);
          addBeam(b, [x0, y + 0.03, a + t], [x1, y + 0.03, h.z - 0.24], 0.1, 0.05, {
            mat: S.timber,
            up: [0, 1, 0],
          });
          addBeam(b, [x1, y + 0.034, a + t], [x0, y + 0.034, h.z - 0.24], 0.1, 0.05, {
            mat: S.timber,
            up: [0, 1, 0],
          });
        }
      } else if (x1 - x0 > 0.45 && free(x0, x1, a + t, c - t)) {
        const m = (a + c) / 2;
        bar(x0, x1, m - 0.06, m + 0.06);
        const s = kept[i] < 0 ? 1 : -1;
        b.tint(0.9);
        addBeam(b, [s > 0 ? x0 : x1, y + 0.03, a + t], [s > 0 ? x1 : x0, y + 0.03, m - 0.06], 0.11, 0.05, {
          mat: S.timber,
          up: [0, 1, 0],
        });
        addBeam(b, [s > 0 ? x1 : x0, y + 0.03, m + 0.06], [s > 0 ? x0 : x1, y + 0.03, c - t], 0.11, 0.05, {
          mat: S.timber,
          up: [0, 1, 0],
        });
      }
    }
  }
  if (top) {
    // the gable: posts and a collar beam under the slopes
    const n = Math.max(2, Math.round(L / 1.5));
    const zc = z1 + (top(0) - z1) * 0.52;
    const xc = (L / 2) * (1 - (zc - z1) / (top(0) - z1));
    if (free(-xc, xc, zc, zc + 0.12)) bar(-xc + 0.05, xc - 0.05, zc, zc + 0.12);
    for (let i = 1; i < n; i++) {
      const x = -L / 2 + (L * i) / n;
      const h = Math.min(top(x) - 0.12, zc);
      if (h > z1 + 0.3 && free(x - 0.07, x + 0.07, z1, h)) bar(x - 0.07, x + 0.07, z1, h);
    }
    for (const s of [-1, 1]) {
      b.tint(0.92);
      addBeam(b, [s * (L / 2 - 0.05), y + 0.03, z1 - 0.02], [0, y + 0.03, top(0) - 0.13], 0.16, 0.05, {
        mat: S.timber,
        up: [0, 1, 0],
      });
    }
  }
  b.tint(1);
}

/** A small house on the roof with a window. */
function dormer(
  b: Shape,
  o: { x: number; y: number; z: number; pitch: number; lit: boolean; snow: number; detail: 0 | 1; rng: Rng },
): void {
  const w = 1.15;
  const h = 1.18;
  const start = b.vertexCount;
  const run = h / Math.tan(o.pitch);
  b.tint(0.95);
  // cheeks
  for (const s of [-1, 1]) {
    const x = (s * w) / 2;
    const v = [b.vert([x, 0, -0.15]), b.vert([x, run + 0.3, h]), b.vert([x, 0, h])];
    b.face(s > 0 ? v : v.reverse(), S.wall, false);
  }
  addFacade(b, {
    x0: -w / 2,
    x1: w / 2,
    z0: -0.15,
    z1: h + w * 0.42,
    openings: [{ x: 0, z: 0.16, w: 0.68, h: 0.86 }],
    reveal: 0.08,
    mat: S.wall,
    rng: o.rng,
    foot: 0.95,
    top: (x) => h + (w / 2 - Math.abs(x)) * 0.8,
  });
  const win = b.vertexCount;
  addWindow(b, {
    w: 0.68,
    h: 0.86,
    lit: o.lit,
    panes: [2, 2],
    recess: 0.07,
    casing: 0.07,
    rng: o.rng,
    detail: 1,
  });
  offset(b, win, [0, 0, 0.16]);
  // its own little roof, running back into the big one
  const back = (h + w * 0.42) / Math.tan(o.pitch) + 0.25;
  for (const s of [-1, 1]) {
    b.tint(0.9);
    const e = 0.16;
    const top = h + w * 0.4 + 0.03;
    const low = h - e * 0.8;
    const p: Vec3[] = [
      [s * (w / 2 + e), -0.2, low],
      [0, -0.2, top],
      [0, back, top],
      [s * (w / 2 + e), back - 0.3, low],
    ];
    const up = p.map((q) => b.vert([q[0], q[1], q[2] + 0.08]));
    b.tint(0.6);
    const dn = p.map((q) => b.vert(q));
    b.face(
      s > 0 ? [up[1], up[0], up[3], up[2]] : [up[0], up[1], up[2], up[3]],
      o.snow > 0 ? S.snow : S.roof,
      false,
    );
    b.face(s > 0 ? [dn[0], dn[1], up[1], up[0]].reverse() : [dn[0], dn[1], up[1], up[0]], S.trim, false);
    b.face(s > 0 ? [dn[0], dn[3], up[3], up[0]] : [dn[0], dn[3], up[3], up[0]].reverse(), S.trim, false);
    b.face(s > 0 ? [dn[0], dn[1], dn[2], dn[3]] : [dn[3], dn[2], dn[1], dn[0]], S.timber, false);
  }
  offset(b, start, [o.x, o.y, o.z]);
  b.tint(1);
}

/** What makes a ground floor a shop: panelled front, goods, awning, sign on a bracket. */
function shopFront(
  b: Shape,
  o: HouseOptions,
  s: { win: Opening; doorX: number; y: number; base: number; W: number; jet: number; rng: Rng },
): void {
  const { win, y, base, rng } = s;
  const x0 = win.x - win.w / 2;
  const x1 = win.x + win.w / 2;
  const z0 = base + win.z;
  const z1 = z0 + win.h;
  const box = (min: Vec3, max: Vec3, mat: number, t = 1) => {
    b.tint(t);
    addBox(b, min, max, { mat });
    b.tint(1);
  };
  // the display behind the glass: a lit back wall and shelves with goods
  b.tint(o.lit ? 0.95 : 0.6);
  b.face(
    [
      b.vert([x0, y + 0.55, z0]),
      b.vert([x1, y + 0.55, z0]),
      b.vert([x1, y + 0.55, z1]),
      b.vert([x0, y + 0.55, z1]),
    ],
    o.lit ? S.pane : S.cloth_b,
    false,
  );
  b.tint(0.62);
  for (const [x, f] of [
    [x0, 0],
    [x1, 1],
  ] as const) {
    const v = [b.vert([x, y, z0]), b.vert([x, y + 0.55, z0]), b.vert([x, y + 0.55, z1]), b.vert([x, y, z1])];
    b.face(f ? v.reverse() : v, S.plank, false);
  }
  b.face(
    [b.vert([x0, y, z1]), b.vert([x0, y + 0.55, z1]), b.vert([x1, y + 0.55, z1]), b.vert([x1, y, z1])],
    S.plank,
    false,
  );
  box([x0, y - 0.02, z0 - 0.04], [x1, y + 0.55, z0], S.plank, 0.95);
  box([x0, y + 0.3, z0 + win.h * 0.5], [x1, y + 0.55, z0 + win.h * 0.5 + 0.03], S.plank, 0.85);
  const n = Math.floor(win.w / 0.3);
  for (const [z, d] of [
    [z0, 0.2],
    [z0 + win.h * 0.5 + 0.03, 0.42],
  ] as const)
    for (let i = 0; i < n; i++) goods(b, o.shop, [x0 + (win.w * (i + 0.5)) / n, y + d, z], rng);
  // frame and glazing bars, painted like the door
  const t = 0.075;
  box([x0 - 0.02, y - 0.05, z0 - 0.02], [x0 + t, y + 0.05, z1], S.door);
  box([x1 - t, y - 0.05, z0 - 0.02], [x1 + 0.02, y + 0.05, z1], S.door);
  box([x0, y - 0.05, z1 - t], [x1, y + 0.05, z1 + 0.02], S.door);
  box([x0 - 0.04, y - 0.1, z0 - 0.09], [x1 + 0.04, y + 0.05, z0 + 0.02], S.door);
  const bars = Math.max(2, Math.round(win.w / 0.85));
  for (let i = 1; i < bars; i++)
    box(
      [x0 + (win.w * i) / bars - 0.02, y - 0.03, z0],
      [x0 + (win.w * i) / bars + 0.02, y + 0.03, z1],
      S.door,
    );
  // panels under the window
  for (let i = 0; i < bars; i++) {
    const a = x0 + (win.w * i) / bars + 0.06;
    const c = x0 + (win.w * (i + 1)) / bars - 0.06;
    box([a, y - 0.03, base + 0.08], [c, y + 0.02, z0 - 0.16], S.door, 0.86);
  }
  // board with the name's place over the front
  const lo = Math.min(x0, s.doorX - 0.7) - 0.05;
  const hi = Math.max(x1, s.doorX + 0.7) + 0.05;
  const zb = base + 2.3;
  if (s.jet <= 0) {
    box([lo, y - 0.1, zb], [hi, y + 0.02, zb + 0.34], S.sign, 0.95);
    box([lo - 0.05, y - 0.16, zb + 0.34], [hi + 0.05, y + 0.02, zb + 0.4], S.trim);
    b.tint(0.9);
    const letters = Math.floor((hi - lo) * 2.2);
    for (let i = 0; i < letters; i++) {
      if (rng.chance(0.14)) continue;
      const x = (lo + hi) / 2 + (i - (letters - 1) / 2) * 0.23;
      const h = rng.range(0.12, 0.17);
      addPanel(
        b,
        rng.pick(GLYPHS).map(([u, v]): Vec2 => [x + (u - 0.5) * 0.15, zb + 0.09 + v * h]),
        y - 0.108,
        y - 0.098,
        { mat: S.cloth_b },
      );
    }
  }
  // awning in stripes
  const stripes = Math.max(4, Math.round((x1 - x0 + 0.3) / 0.24));
  const aw = (x1 - x0 + 0.3) / stripes;
  const top = s.jet > 0 ? base + 2.44 : zb - 0.02;
  const reach = 0.95;
  const drop = 0.42;
  for (let i = 0; i < stripes; i++) {
    const a = x0 - 0.15 + i * aw;
    const mat = i % 2 ? S.cloth_b : S.cloth;
    b.tint(1);
    const q = [
      b.vert([a, y - 0.03, top]),
      b.vert([a, y - reach, top - drop]),
      b.vert([a + aw, y - reach, top - drop]),
      b.vert([a + aw, y - 0.03, top]),
    ];
    b.face(q, mat, false);
    b.tint(0.55);
    const u = [
      b.vert([a, y - 0.03, top - 0.012]),
      b.vert([a, y - reach, top - drop - 0.012]),
      b.vert([a + aw, y - reach, top - drop - 0.012]),
      b.vert([a + aw, y - 0.03, top - 0.012]),
    ];
    b.face(u.reverse(), mat, false);
    // a scalloped edge
    b.tint(0.92);
    const e: Vec2[] = [
      [a, top - drop],
      ...arc(a + aw / 2, top - drop - 0.1, aw / 2, Math.PI, 2 * Math.PI, 5, 0.09),
      [a + aw, top - drop],
    ];
    addPanel(b, e, -(y - reach - 0.002) * -1, y - reach + 0.01, { mat });
  }
  b.tint(1);
  for (const x of [x0 - 0.15, x1 + 0.15])
    addTube(
      b,
      [
        [x, y, top - drop * 1.05],
        [x, y - reach, top - drop],
      ],
      0.014,
      5,
      { mat: S.iron, smooth: true },
    );
  // the sign that hangs out over the street
  const sx = s.doorX > win.x ? s.W / 2 - 0.12 : -s.W / 2 + 0.12;
  const st = b.vertexCount;
  const zs = base + (s.jet > 0 ? 3.15 : 3.2);
  addTube(
    b,
    [
      [0, 0, 0],
      [0, -0.95, 0],
    ],
    0.02,
    6,
    { mat: S.iron, smooth: true },
  );
  addTube(
    b,
    [
      [0, 0, 0.42],
      [0, -0.32, 0.36],
      [0, -0.7, 0.02],
    ],
    0.014,
    5,
    { mat: S.iron, smooth: true },
  );
  for (const q of [-0.3, -0.82])
    addTube(
      b,
      [
        [0, q, 0],
        [0, q, -0.12],
      ],
      0.008,
      4,
      { mat: S.iron },
    );
  const sb = b.vertexCount;
  const form = o.shop === 'INN' ? 'SHIELD' : o.shop === 'BOOKS' || o.shop === 'GROCER' ? 'BOARD' : 'OVAL';
  addSignBoard(b, 0.72, form === 'SHIELD' ? 0.8 : 0.54, form, { mat: S.sign, rim: S.timber });
  for (const face of [1, -1]) {
    const e = b.vertexCount;
    emblem(b, o.shop);
    // on both sides of the board
    b.move(e, [face, 0, 0, 0, 0, face, 0, 0, 0, 0, 1, 0, 0, face * -0.045, 0, 1]);
  }
  b.place(sb, [0, -0.56, form === 'SHIELD' ? -0.52 : -0.4], Math.PI / 2);
  offset(b, st, [sx, y - s.jet, zs]);
}

const GLYPHS: readonly (readonly Vec2[])[] = [
  [
    [0, 0],
    [1, 0],
    [1, 0.25],
    [0.35, 0.25],
    [0.35, 1],
    [0, 1],
  ],
  [
    [0.33, 0],
    [0.67, 0],
    [0.67, 0.72],
    [1, 0.72],
    [1, 1],
    [0, 1],
    [0, 0.72],
    [0.33, 0.72],
  ],
  [
    [0, 0],
    [1, 0],
    [1, 1],
    [0, 1],
  ],
  [
    [0, 0],
    [0.4, 0],
    [0.5, 0.4],
    [0.6, 0],
    [1, 0],
    [0.7, 1],
    [0.3, 1],
  ],
  [
    [0, 0],
    [0.33, 0],
    [0.33, 1],
    [0, 1],
  ],
];

/** What a shop sells, one piece of it on a shelf. */
function goods(b: Shape, shop: Shop, at: Vec3, rng: Rng): void {
  const start = b.vertexCount;
  const k = rng.range(0.82, 1);
  b.tint(k);
  if (shop === 'BOOKS') {
    let x = -0.12;
    while (x < 0.11) {
      const w = rng.range(0.03, 0.05);
      const h = rng.range(0.17, 0.27);
      b.tint(rng.range(0.6, 1));
      addBox(b, [x, -0.07, 0], [x + w - 0.004, 0.08, h], {
        mat: rng.pick([S.door, S.shutter, S.sign, S.cloth]),
      });
      x += w;
    }
  } else if (shop === 'FLOWERS') {
    addDrum(b, [0, 0, 0], 0.06, 0.08, 0.13, 8, { mat: S.stone });
    for (let i = 0; i < 9; i++) {
      const a = rng.range(0, 6.28);
      const r = rng.range(0.02, 0.1);
      b.tint(rng.range(0.7, 1));
      const s = 0.045;
      const p: Vec3 = [Math.cos(a) * r, Math.sin(a) * r, 0.18 + rng.range(0, 0.12)];
      b.face(
        [
          b.vert([p[0] - s, p[1], p[2]]),
          b.vert([p[0], p[1] - s, p[2] - 0.02]),
          b.vert([p[0] + s, p[1], p[2]]),
          b.vert([p[0], p[1] + s, p[2] + 0.02]),
        ],
        i % 3 ? S.petal : S.leaf,
        false,
      );
    }
  } else if (shop === 'GROCER') {
    addBox(b, [-0.13, -0.1, 0], [0.13, 0.1, 0.09], { mat: S.plank });
    const mat = rng.pick([S.petal, S.leaf, S.sign, S.cloth]);
    for (let i = 0; i < 6; i++) {
      const p: Vec3 = [-0.08 + (i % 3) * 0.08, i < 3 ? -0.04 : 0.04, 0.115];
      const s = b.vertexCount;
      b.tint(rng.range(0.75, 1));
      addLathe(
        b,
        [
          [0, -0.045],
          [0.04, -0.02],
          [0.042, 0.015],
          [0, 0.045],
        ],
        6,
        { mat, smooth: true },
      );
      offset(b, s, p);
    }
  } else if (shop === 'INN' || shop === 'CAFE') {
    const h = rng.range(0.2, 0.3);
    addLathe(
      b,
      [
        [0, 0],
        [0.045, 0],
        [0.045, h * 0.6],
        [0.016, h * 0.78],
        [0.016, h],
        [0, h],
      ],
      8,
      { mat: rng.pick([S.leaf, S.glass, S.sign]), smooth: true },
    );
  } else {
    // loaves and buns
    const long = rng.chance(0.5);
    b.tint(k, k * 0.95, k * 0.9);
    const s = b.vertexCount;
    addLathe(
      b,
      [
        [0, -0.075],
        [0.055, -0.045],
        [0.072, 0.01],
        [0.05, 0.06],
        [0, 0.072],
      ],
      8,
      { mat: S.sign, smooth: true },
    );
    b.move(
      s,
      long
        ? [1.6, 0, 0, 0, 0, 0.9, 0, 0, 0, 0, 0.8, 0, 0, 0, 0.055, 1]
        : [1.1, 0, 0, 0, 0, 1.1, 0, 0, 0, 0, 0.75, 0, 0, 0, 0.052, 1],
    );
  }
  offset(b, start, at);
  b.tint(1);
}

/** The picture on a shop's sign, about 0.4 m, on its face at y = 0 towards −Y. */
function emblem(b: Shape, shop: Shop): void {
  const flat = (line: readonly Vec2[], mat: number, y = 0) =>
    addPanel(b, line, y - 0.014, y + 0.004, { mat });
  const TAU = Math.PI * 2;
  switch (shop) {
    case 'BAKERY': {
      // a pretzel: a loop and two crossed ends
      const p: Vec3[] = [];
      for (let i = 0; i <= 22; i++) {
        const a = -Math.PI * 0.72 + (i / 22) * Math.PI * 2.44;
        p.push([
          Math.sin(a) * 0.17 * (1 - 0.35 * Math.max(0, Math.abs(i - 11) - 8) * 0.33),
          -0.012 - 0.004 * (i % 2),
          0.02 + Math.cos(a) * 0.12,
        ]);
      }
      addTube(b, p, 0.026, 6, { mat: S.timber, smooth: true });
      break;
    }
    case 'INN':
      flat(
        [
          [-0.13, -0.16],
          [0.09, -0.16],
          [0.11, 0.1],
          [-0.15, 0.1],
        ],
        S.cloth_b,
      );
      flat([...arc(-0.02, 0.12, 0.14, 0, Math.PI, 8, 0.07)], S.cloth_b, -0.012);
      addTube(
        b,
        [
          [0.1, -0.012, 0.06],
          [0.19, -0.012, 0.04],
          [0.19, -0.012, -0.08],
          [0.09, -0.012, -0.1],
        ],
        0.02,
        6,
        { mat: S.cloth_b, smooth: true },
      );
      break;
    case 'BOOKS':
      flat(
        [
          [0, -0.12],
          [0.24, -0.08],
          [0.24, 0.15],
          [0, 0.1],
        ],
        S.cloth_b,
      );
      flat(
        [
          [0, -0.12],
          [0, 0.1],
          [-0.24, 0.15],
          [-0.24, -0.08],
        ],
        S.cloth_b,
      );
      flat(
        [
          [-0.012, -0.13],
          [0.012, -0.13],
          [0.012, 0.1],
          [-0.012, 0.1],
        ],
        S.timber,
        -0.006,
      );
      break;
    case 'FLOWERS':
      for (let i = 0; i < 6; i++) {
        const a = (TAU * i) / 6;
        flat(arc(Math.cos(a) * 0.1, Math.sin(a) * 0.1, 0.062, 0, TAU * (7 / 8), 7), S.cloth_b, -0.001 * i);
      }
      flat(arc(0, 0, 0.055, 0, TAU * (9 / 10), 9), S.petal, -0.012);
      break;
    case 'GROCER':
      flat(arc(-0.05, -0.02, 0.12, 0, TAU * (13 / 14), 13), S.petal);
      flat(arc(0.09, -0.04, 0.1, 0, TAU * (13 / 14), 13), S.leaf, -0.008);
      flat(
        [
          [0.02, 0.09],
          [0.16, 0.2],
          [0.05, 0.18],
        ],
        S.leaf,
        -0.012,
      );
      break;
    default: {
      // a cup and its steam
      flat(
        [
          [-0.12, 0.02],
          [-0.09, -0.12],
          [0.07, -0.12],
          [0.1, 0.02],
        ],
        S.cloth_b,
      );
      addTube(
        b,
        [
          [0.09, -0.01, 0.0],
          [0.17, -0.01, -0.01],
          [0.14, -0.01, -0.09],
          [0.07, -0.01, -0.08],
        ],
        0.014,
        5,
        { mat: S.cloth_b, smooth: true },
      );
      for (const x of [-0.05, 0.03])
        addTube(
          b,
          [
            [x, -0.01, 0.06],
            [x + 0.025, -0.01, 0.1],
            [x - 0.01, -0.01, 0.14],
            [x + 0.015, -0.01, 0.19],
          ],
          0.01,
          5,
          { mat: S.cloth_b, smooth: true },
        );
    }
  }
}

// ---------------------------------------------------------------- the church

export function buildChurch(o: {
  width: number;
  length: number;
  tower: number;
  roof: (typeof ROOF_STYLES)[number];
  lit: boolean;
  snow: number;
  age: number;
  seed: number;
  detail: 0 | 1;
}): Shape {
  const rng = new Rng(o.seed, 0x6368);
  const b = new Shape();
  const W = o.width;
  const L = o.length;
  const H = W * 0.72;
  const t = W * 0.54;
  const yT = -L / 2; // the tower stands before the nave
  const lancet = (w: number, h: number, lit: boolean) => {
    // a pointed window: pane, stone frame
    const line = (k: number): Vec2[] => {
      const r = w * k;
      const z = h - w * 0.9;
      const out: Vec2[] = [
        [-r / 2, 0],
        [r / 2, 0],
        [r / 2, z],
      ];
      for (let i = 1; i < 5; i++)
        out.push([
          r / 2 - (r / 2) * (1 - Math.cos((i / 5) * (Math.PI / 2))),
          z + w * 0.9 * k * Math.sin((i / 5) * (Math.PI / 2)),
        ]);
      out.push([0, z + w * 0.9 * k]);
      return [
        ...out,
        ...out
          .slice(3, -1)
          .map(([x, y]): Vec2 => [-x, y])
          .reverse(),
        [-r / 2, z],
      ];
    };
    b.tint(0.92);
    addPanel(b, line(1.34), -0.06, 0.02, { mat: S.stone });
    b.tint(lit ? 1 : 0.6);
    addPanel(b, line(1), -0.075, 0, { mat: lit ? S.pane : S.glass });
    b.tint(1);
    addBox(b, [-0.02, -0.095, 0], [0.02, -0.06, h], { mat: S.iron });
    for (let z = h * 0.25; z < h * 0.8; z += h * 0.25)
      addBox(b, [-w / 2, -0.093, z - 0.015], [w / 2, -0.062, z + 0.015], { mat: S.iron });
  };
  const unit = (at: Vec3, yaw: number, f: () => void) => {
    const s = b.vertexCount;
    f();
    b.place(s, at, yaw);
  };
  const wall = (len: number, at: Vec3, yaw: number, z1: number, top?: (x: number) => number) => {
    const s = b.vertexCount;
    addFacade(b, {
      x0: -len / 2,
      x1: len / 2,
      z0: 0,
      z1,
      mat: S.wall,
      rng: rng.fork(yaw * 9 + z1),
      foot: 0.7,
      top,
    });
    if (o.detail === 0)
      addMasonryHints(b, {
        x0: -len / 2 + 0.1,
        x1: len / 2 - 0.1,
        z0: 0.6,
        z1: z1 - 0.2,
        count: Math.round(len * z1 * 0.2),
        openings: [],
        mat: S.stone,
        rng: rng.fork(yaw * 7 + 5),
        size: [0.46, 0.2],
        top,
      });
    b.place(s, at, yaw);
  };
  const pitch = 0.95;
  const slope = (x: number) => H + (W / 2 - Math.abs(x)) * Math.tan(pitch) + 0.02;
  // nave
  for (const s of [-1, 1] as const) {
    wall(L, [(s * W) / 2, 0, 0], (s * Math.PI) / 2, H);
    const n = Math.max(2, Math.round(L / 3));
    for (let i = 0; i < n; i++)
      unit([(s * W) / 2, -L / 2 + (L * (i + 0.5)) / n, 1.5], (s * Math.PI) / 2, () =>
        lancet(0.9, H - 2.3, o.lit),
      );
    for (let i = 0; i <= n; i++) {
      const y = -L / 2 + (L * i) / n;
      b.tint(0.9);
      addBevelBox(
        b,
        [s > 0 ? W / 2 : -W / 2 - 0.45, y - 0.25, -0.4],
        [s > 0 ? W / 2 + 0.45 : -W / 2, y + 0.25, H * 0.72],
        0.05,
        { mat: S.stone },
      );
    }
  }
  wall(W, [0, L / 2, 0], Math.PI, slope(0), slope);
  wall(W, [0, -L / 2, 0], 0, slope(0), slope);
  const roof = b.vertexCount;
  addGableRoof(b, {
    length: L + 0.6,
    half: W / 2,
    eaves: 0.4,
    z: H,
    pitch,
    style: o.roof,
    age: o.age,
    snow: o.snow,
    rng: rng.fork(3),
    detail: 1,
  });
  b.place(roof, [0, 0, 0], Math.PI / 2);
  // tower
  const T = o.tower;
  for (const [yaw, dx, dy] of [
    [0, 0, -1],
    [Math.PI / 2, 1, 0],
    [Math.PI, 0, 1],
    [-Math.PI / 2, -1, 0],
  ] as const) {
    wall(t, [(dx * t) / 2, yT + (dy * t) / 2, 0], yaw, T);
    unit([(dx * t) / 2, yT + (dy * t) / 2, 0], yaw, () => {
      unit([0, 0, T - 3], 0, () => {
        // the belfry: two dark openings with slats
        for (const x of [-t * 0.2, t * 0.2]) {
          b.tint(0.25);
          addPanel(
            b,
            [
              [x - 0.36, 0],
              [x + 0.36, 0],
              [x + 0.36, 1.35],
              ...arc(x, 1.35, 0.36, 0.3, Math.PI - 0.3, 5),
              [x - 0.36, 1.35],
            ],
            -0.03,
            0.01,
            { mat: S.glass },
          );
          b.tint(0.9);
          for (let k = 0; k < 6; k++)
            addBox(b, [x - 0.34, -0.1, 0.1 + k * 0.23], [x + 0.34, -0.02, 0.15 + k * 0.23], {
              mat: S.timber,
            });
        }
      });
      // the clock
      b.tint(1);
      const TAU = Math.PI * 2;
      const zc = T - 4.4;
      const r = Math.min(0.95, t * 0.24);
      addPanel(b, arc(0, zc, r * 1.14, 0, TAU * (23 / 24), 23), -0.08, 0, { mat: S.stone });
      addPanel(b, arc(0, zc, r, 0, TAU * (23 / 24), 23), -0.1, 0, { mat: S.cloth_b });
      for (let k = 0; k < 12; k++) {
        const a = (TAU * k) / 12;
        const s = b.vertexCount;
        addBox(b, [-0.025, -0.115, r * 0.78], [0.025, -0.1, r * 0.93], { mat: S.iron });
        b.move(s, [Math.cos(a), 0, -Math.sin(a), 0, 0, 1, 0, 0, Math.sin(a), 0, Math.cos(a), 0, 0, 0, zc, 1]);
      }
      for (const [a, l, w] of [
        [1.05, 0.5, 0.045],
        [-0.35, 0.76, 0.03],
      ] as const) {
        const s = b.vertexCount;
        addBox(b, [-w, -0.13, -0.1], [w, -0.115, r * l], { mat: S.iron });
        b.move(s, [Math.cos(a), 0, -Math.sin(a), 0, 0, 1, 0, 0, Math.sin(a), 0, Math.cos(a), 0, 0, 0, zc, 1]);
      }
      if (T > 9) unit([0, 0, T * 0.42], 0, () => lancet(0.6, 1.7, o.lit));
    });
  }
  for (const sx of [-1, 1])
    for (const sy of [-1, 1]) {
      b.tint(0.92);
      addBevelBox(
        b,
        [(sx * t) / 2 - 0.22, yT + (sy * t) / 2 - 0.22, -0.4],
        [(sx * t) / 2 + 0.22, yT + (sy * t) / 2 + 0.22, T],
        0.05,
        { mat: S.stone },
      );
    }
  for (const z of [T * 0.38, T - 3.3, T]) {
    b.tint(0.97);
    addBevelBox(b, [-t / 2 - 0.3, yT - t / 2 - 0.3, z], [t / 2 + 0.3, yT + t / 2 + 0.3, z + 0.22], 0.05, {
      mat: S.stone,
    });
  }
  // the spire: eight sides over a flared foot, laid in courses
  const spire = t * 1.75;
  const courses = o.detail === 0 ? 12 : 5;
  const ring = (u: number): number =>
    (t / 2 + 0.42) * (u < 0.12 ? 1 - u * 1.9 : 0.772 * (1 - (u - 0.12) / 0.88)) * 1.06;
  for (let i = 0; i < courses; i++) {
    const u0 = i / courses;
    const u1 = (i + 1) / courses;
    for (let k = 0; k < 8; k++) {
      const a0 = (Math.PI / 4) * (k - 0.5);
      const a1 = a0 + Math.PI / 4;
      // square at the foot, round above
      const at = (a: number, u: number, lift: number): Vec3 => {
        const r = ring(u) + lift;
        const sq = 1 / Math.max(Math.abs(Math.cos(a)), Math.abs(Math.sin(a)));
        const m = r * (1 + (Math.min(sq, 1.38) - 1) * (1 - smoothstep(0, 0.2, u)));
        return [Math.cos(a) * m, yT + Math.sin(a) * m, T + 0.2 + u * spire];
      };
      const s = 0.78 + 0.22 * rng.next();
      b.tint(s);
      const v = [
        b.vert(at(a0, u0, 0.05)),
        b.vert(at(a1, u0, 0.05)),
        b.vert(at(a1, u1, 0.0)),
        b.vert(at(a0, u1, 0.0)),
      ];
      b.face(v, o.snow > 0.3 && u0 < 0.5 && k % 4 !== 1 ? S.snow : S.roof, false);
      b.tint(s * 0.5);
      b.face([b.vert(at(a0, u0, -0.02)), b.vert(at(a1, u0, -0.02)), v[1], v[0]], S.roof, false);
    }
  }
  b.tint(1);
  const tip = T + 0.2 + spire;
  addTube(
    b,
    [
      [0, yT, tip - 0.5],
      [0, yT, tip + 1.1],
    ],
    0.035,
    6,
    { mat: S.iron, smooth: true },
  );
  const ball = b.vertexCount;
  addLathe(
    b,
    [
      [0, -0.14],
      [0.1, -0.1],
      [0.14, 0],
      [0.1, 0.1],
      [0, 0.14],
    ],
    8,
    { mat: S.sign, smooth: true },
  );
  offset(b, ball, [0, yT, tip + 0.15]);
  // a cock turns in the wind
  addPanel(
    b,
    [
      [-0.34, tip + 1.05],
      [0.1, tip + 0.95],
      [0.3, tip + 1.3],
      [0.42, tip + 1.28],
      [0.32, tip + 1.45],
      [0.18, tip + 1.42],
      [0, tip + 1.2],
      [-0.2, tip + 1.25],
      [-0.42, tip + 1.5],
    ],
    yT - 0.015,
    yT + 0.015,
    { mat: S.sign },
  );
  // the portal
  unit([0, yT - t / 2, 0], 0, () => {
    b.tint(0.95);
    const portal = (w: number, h: number): Vec2[] => [
      [-w / 2, 0],
      [w / 2, 0],
      [w / 2, h - w * 0.55],
      [w * 0.38, h - w * 0.24],
      [0, h],
      [-w * 0.38, h - w * 0.24],
      [-w / 2, h - w * 0.55],
    ];
    addPanel(b, portal(2.2, 3.3), -0.34, 0.02, { mat: S.stone });
    addPanel(b, portal(1.76, 2.95), -0.36, 0, { mat: S.stone });
    b.tint(0.9);
    addPanel(b, portal(1.5, 2.7), -0.38, 0, { mat: S.door });
    for (const z of [0.6, 1.6]) addBox(b, [-0.72, -0.41, z], [0.72, -0.37, z + 0.09], { mat: S.iron });
    addBox(b, [-0.015, -0.4, 0], [0.015, -0.375, 2.6], { mat: S.iron });
    b.tint(0.95);
    for (let i = 0; i < 2; i++)
      addBevelBox(
        b,
        [-1.5 + i * 0.25, -1.1 + i * 0.38, -0.3],
        [1.5 - i * 0.25, 0, 0.02 + i * 0.15 - 0.02],
        0.03,
        { mat: S.stone },
      );
  });
  return b;
}

export const HOUSE_PROPS: readonly SetPropDef[] = [
  prop({
    id: 'house',
    name: 'House',
    category: 'BUILDINGS',
    description:
      'Village house with windows, door, tiled roof and chimney; its ground floor can be a shop with awning, goods and sign',
    params: {
      width: metres(4, 14, 7, 'Width of the front'),
      depth: metres(4, 14, 7.5, 'Depth'),
      floors: count(1, 3, 2, 'Floors under the roof'),
      wall: choice(WALL_STYLES, 'PLASTER', 'Plaster, timber frame, painted boards or stone'),
      roof: choice(ROOF_STYLES, 'TILE', 'Covering of the roof'),
      gable: flag(false, 'The gable faces the street, not the eaves'),
      shop: choice(SHOPS, 'NONE', 'What its ground floor sells'),
      shutters: flag(true, 'Shutters beside the windows'),
      flowers: flag(true, 'Boxes with flowers under windows'),
      dormers: flag(false, 'Small gables with windows on the roof (eaves to the street)'),
      lit: flag(false, 'Light in the windows'),
      age: share(0.4, 'How worn it is'),
      snow: share(0, 'Snow on roof and sills'),
      detail: choiceDetail(),
      seed: seed(),
    },
    slots: BUILDING_SLOTS,
    recolor: (p) => ({
      ...(p.roof === 'TILE'
        ? {}
        : { roof: p.roof === 'THATCH' ? 'thatch' : p.roof === 'SLATE' ? 'roof_b' : 'shingle' }),
      ...(p.wall === 'STONE' ? { plaster: 'stone', plaster_b: 'stone_c' } : {}),
    }),
    crease: 0.6,
    build: (p) => buildHouse(p as HouseOptions),
  }),
  prop({
    id: 'church',
    name: 'Village Church',
    category: 'BUILDINGS',
    description: 'Church with a tower before its nave: clock, belfry, eight-sided spire with a weathercock',
    params: {
      width: metres(5, 14, 7.5, 'Width of the nave'),
      length: metres(6, 24, 12, 'Length of the nave'),
      tower: metres(7, 26, 13, 'Height of the tower below its spire'),
      roof: choice(ROOF_STYLES, 'SLATE', 'Covering of the nave'),
      lit: flag(false, 'Light in the windows'),
      age: share(0.4, 'How worn it is'),
      snow: share(0, 'Snow on the roofs'),
      detail: choiceDetail(),
      seed: seed(),
    },
    slots: BUILDING_SLOTS.map((t) => (t === 'roof' ? 'roof_b' : t === 'door' ? 'wood_b' : t)),
    crease: 0.5,
    build: (p) => buildChurch(p as Parameters<typeof buildChurch>[0]),
  }),
];

function choiceDetail() {
  return count(0, 1, 0, '0 near the camera, 1 in the distance');
}
