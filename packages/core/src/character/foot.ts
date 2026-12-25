import type { Vec3 } from '../math/types';
import { normalize3 } from '../math/vec3';
import { smoothMin } from '../generate/blob';
import { fieldGradient, projectToField, surfaceNet } from '../generate/surface-nets';
import { sideSign, type Side } from '../desk/characters/rig';
import { ShapeField, ellipsoidShape, loftShape, sectionAt, type LoftSection, type Shape } from './field';
import type { BodyShape } from './shape';
import type { ClothesItem } from './spec';
import {
  addBand,
  addRoll,
  evenLoop,
  keepFaces,
  mergeSurface,
  moveSurface,
  openLoops,
  splitAlong,
  surfaceOf,
  trimSurface,
  type Surface,
} from './surface';

/*
 * Feet and shoes, built standing flat at rest and turned out with the leg into the modelling pose.
 * They keep to the desk's foot: the ankle, the ball and the toes lie where its bones are, so the steps
 * of a walk roll over the shoe as they roll over a mannequin's foot.
 */

/** Where the bare foot is sewn to the leg: this far above the ankle (heights). */
export const FOOT_SEAM = 0.022;
/** How much larger than the desk's foot a stylised one is. */
const LARGER = 1.2;

/** Material slots of a shoe. */
export const SHOE = 0;
export const SHOE_TRIM = 1;

interface FootMeasures {
  x: number;
  /** +1 when the outer edge lies towards +X. */
  outer: number;
  heel: number;
  ball: number;
  toe: number;
  /** Size across and upwards, in heights of the character. */
  k: number;
}

function measures(shape: BodyShape, S: Side): FootMeasures {
  const m = shape.skeleton.marks;
  const size = shape.design.build.feet;
  const child = shape.design.kind === 'child' || shape.design.kind === 'toddler' ? 1.08 : 1;
  return {
    x: sideSign(S) * m.hipX,
    outer: sideSign(S),
    heel: m.heelY * LARGER * size,
    ball: m.ballY,
    toe: m.ballY + (m.toeY - m.ballY) * 1.25 * size - 0.06 * (m.heelY - m.toeY) * size,
    k: shape.h * size * child,
  };
}

/** How far a shoe or a foot reaches on the ground: the points a step touches down with. */
export function footReach(shape: BodyShape, S: Side): { heel: Vec3; ball: Vec3; toe: Vec3 } {
  const f = measures(shape, S);
  const wears = shape.design.clothes.some((c) => c.item === 'sneakers' || c.item === 'boots');
  const out = wears ? 0.004 * shape.h : 0;
  return { heel: [f.x, f.heel + out, 0], ball: [f.x, f.ball, 0], toe: [f.x, f.toe - out, 0] };
}

/** The outline of a foot on the ground as sections from the heel to the toe. */
function outline(f: FootMeasures, up: readonly number[], more: number): LoftSection[] {
  const ball = (f.heel - f.ball) / (f.heel - f.toe);
  // the frame's side runs towards −X: the ball swings inwards, the toes back to the middle
  const x = (v: number) => v * f.outer * f.k;
  const s = (t: number, w: number, dx: number, h: number): LoftSection => ({
    t,
    w: w * f.k + more,
    f: h * f.k + more,
    b: h * f.k + more,
    x: x(dx),
  });
  return [
    s(0.06, 0.0225, 0, up[0]),
    s(0.3, 0.0245, -0.001, up[1]),
    s(0.5, 0.0265, -0.001, up[2]),
    s(ball, 0.0325, 0.0015, up[3]),
    s(0.9, 0.0295, 0.0035, up[4]),
  ];
}

const loftAlongFoot = (
  f: FootMeasures,
  z: number,
  sections: LoftSection[],
  cap: number,
  reach = 1,
): Shape => {
  const [t0, t1] = [sections[0].t, sections[sections.length - 1].t];
  const y = (t: number) => f.heel + (f.toe - f.heel) * t;
  return loftShape(
    { from: [f.x, y(t0), z], to: [f.x, y(t1), z], front: [0, 0, 1] },
    sections.map((s) => ({ ...s, t: (s.t - t0) / (t1 - t0) })),
    [Math.abs(y(t0) - f.heel) + cap, Math.abs(y(t1) - f.toe) * reach + cap],
  );
};

/** What lies between two heights inside an outline, its edges rounded over `r`. */
function slab(outline2: Shape, z0: number, z1: number, r: number): Shape {
  return {
    value: (x, y, z) => {
      const side = outline2.value(x, y, 0);
      const level = Math.abs(z - (z0 + z1) / 2) - (z1 - z0) / 2;
      return -smoothMin(-side, -level, r);
    },
    min: [outline2.min[0], outline2.min[1], z0 - r],
    max: [outline2.max[0], outline2.max[1], z1 + r],
  };
}

const ground = (z: number): Shape => ({
  value: (_x, _y, pz) => pz - z,
  min: [-Infinity, -Infinity, -Infinity],
  max: [Infinity, Infinity, z],
});

/** A bare foot, open at the ankle, in the modelling pose. */
export function footSurface(shape: BodyShape, S: Side, cell: number): Surface {
  const f = measures(shape, S);
  const m = shape.skeleton.marks;
  const h = shape.h;
  const k = f.k;
  const field = new ShapeField();
  const inner = -f.outer;
  const paw = shape.design.species !== 'person';
  field.add(
    loftAlongFoot(
      f,
      0,
      outline(f, [0.026, 0.034, 0.03, 0.021, 0.013], (paw ? 0.0045 : -0.0025) * k).slice(0, 4),
      0.004 * k,
      0.45,
    ),
    0,
  );
  field.add(
    ellipsoidShape([f.x, f.heel - 0.026 * k, 0.018 * k], [0.0215 * k, 0.026 * k, 0.024 * k]),
    0.02 * k,
  );
  // the ankle: the leg's own section down into the foot
  const leg = shape.leg[S];
  const len = m.hipZ - m.ankleZ;
  const low = sectionAt(leg.sections, 1);
  const top = sectionAt(leg.sections, 1 - (2.4 * FOOT_SEAM * h) / len);
  const mid = sectionAt(leg.sections, 1 - (FOOT_SEAM * h) / len);
  field.add(
    loftShape(
      {
        from: [f.x, 0, m.ankleZ + 2.4 * FOOT_SEAM * h],
        to: [f.x, 0.002 * h, 0.4 * m.ankleZ],
        front: [0, -1, 0],
      },
      [
        { ...top, t: 0 },
        { ...mid, t: 0.42 },
        { ...low, t: 0.72 },
        { t: 1, w: low.w * 0.98, f: low.f * 1.15, b: low.b * 1.02 },
      ],
      [0.02 * h, 0.012 * h],
    ),
    0.02 * h,
  );
  for (const side of paw ? [] : [1, -1])
    field.add(
      ellipsoidShape(
        [f.x + side * 0.0185 * h, 0.001 * h, m.ankleZ + 0.002 * h],
        [0.007 * h, 0.009 * h, 0.009 * h],
      ),
      0.012 * h,
    );
  // the big toe on the inside, four smaller ones in an arc; a paw has three alike
  const PAW: [number, number, number, number][] = [
    [0.0225, 0.004, 0.0142, 0.022],
    [-0.001, 0, 0.0152, 0.023],
    [-0.0245, 0.006, 0.0142, 0.022],
  ];
  const FOOT: [number, number, number, number][] = [
    [0.018, 0, 0.0108, 0.02],
    [0.0025, 0.002, 0.0074, 0.018],
    [-0.0108, 0.006, 0.0069, 0.017],
    [-0.0232, 0.012, 0.0065, 0.016],
    [-0.0342, 0.0195, 0.006, 0.015],
  ];
  for (const [across, back, r, long] of paw ? PAW : FOOT)
    field.add(
      ellipsoidShape(
        [f.x + inner * across * k, f.toe + (back + long) * k, r * 0.92 * k],
        [r * k, long * k, r * 0.95 * k],
      ),
      (paw ? 0.005 : 0.0022) * k,
    );
  field.cut(ground(0), 0.004 * k);
  const seam = m.ankleZ + FOOT_SEAM * h;
  const net = surfaceNet(field, {
    min: [f.x - 0.05 * k, f.toe - 0.01 * k, -0.01 * k],
    max: [f.x + 0.05 * k, f.heel + 0.02 * k, m.ankleZ + 3.4 * FOOT_SEAM * h + 0.02 * h],
    cell,
  });
  const s = trimSurface(surfaceOf(net.positions, net.quads), (p) => seam - p[2]);
  return moveSurface(s, shape.skeleton.model.get(`foot.${S}`)!);
}

interface ShoeCut {
  /** Heights (heights of the character): the sole, the opening at the ankle, and how it slopes to the front. */
  sole: number;
  open: number;
  slope: number;
  heel: number;
  up: readonly number[];
  cap: boolean;
  laces: number;
  /** Room round the leg (heights): boots that go over the trousers, up to WELLIES_TOP. */
  room?: number;
}

const SHOES: Partial<Record<ClothesItem, ShoeCut>> = {
  sneakers: {
    sole: 0.016,
    open: 0.057,
    slope: 0.12,
    heel: 0,
    up: [0.038, 0.046, 0.045, 0.038, 0.034],
    cap: true,
    laces: 3,
  },
  boots: {
    sole: 0.012,
    open: 0.112,
    slope: 0.05,
    heel: 0.008,
    up: [0.04, 0.045, 0.042, 0.035, 0.031],
    cap: false,
    laces: 0,
  },
  wellies: {
    sole: 0.014,
    open: 0,
    slope: 0,
    heel: 0.006,
    up: [0.043, 0.048, 0.046, 0.04, 0.036],
    cap: false,
    laces: 0,
    room: 0.0155,
  },
};

/** Where rubber boots end, a share of the leg from the hip to the ankle. */
export const WELLIES_TOP = 0.68;

/** A shoe in the modelling pose: its upper, its sole, a padded edge at the opening, laces. */
export function shoeSurface(shape: BodyShape, item: ClothesItem, S: Side, cell: number): Surface | null {
  const cut = SHOES[item];
  if (!cut) return null;
  const f = measures(shape, S);
  const m = shape.skeleton.marks;
  const h = shape.h;
  const k = f.k;
  const lift = cut.heel * k;
  const sole = cut.sole * k + lift;
  const leg = shape.leg[S];
  const len = m.hipZ - m.ankleZ;
  const at = (z: number) => sectionAt(leg.sections, Math.min(1, (m.hipZ - z) / len));
  const room = (cut.room ?? 0.0062) * h;
  const openZ = cut.room ? m.hipZ - WELLIES_TOP * len : m.ankleZ + (cut.open - 0.045) * h;
  const upper = new ShapeField();
  upper.add(loftAlongFoot(f, 0, outline(f, cut.up, 0), 0.001 * k), 0);
  const topZ = openZ + 0.02 * h;
  const shaft = [0, 0.25, 0.5, 0.75, 1].map((t): LoftSection => {
    const z = topZ + (0.35 * m.ankleZ - topZ) * t;
    const s = at(z);
    return { t, w: s.w + room, f: s.f + room, b: s.b + room };
  });
  upper.add(
    loftShape({ from: [f.x, 0, topZ], to: [f.x, 0, 0.35 * m.ankleZ], front: [0, -1, 0] }, shaft, [
      0.01 * h,
      0.01 * h,
    ]),
    0.022 * k,
  );
  upper.cut(ground(sole * 0.55), 0.002 * k);
  const box = (top: number) => ({
    min: [f.x - 0.055 * k, f.toe - 0.02 * k, -0.01 * k] as Vec3,
    max: [f.x + 0.055 * k, f.heel + 0.02 * k, top] as Vec3,
  });
  const net = surfaceNet(upper, { ...box(topZ + 0.02 * h), cell });
  let s = surfaceOf(net.positions, net.quads, SHOE);
  const onto = (p: Vec3): Vec3 => projectToField(upper.value, p, 0.02 * cell, cell, 2);
  const normal = (p: Readonly<Vec3>): Vec3 =>
    normalize3(fieldGradient(upper.value, p[0], p[1], p[2], 0.2 * cell));
  const opening = (p: Readonly<Vec3>) => openZ - cut.slope * (p[1] + 0.01 * h) - p[2];
  s = keepFaces(s, splitAlong(s, opening, onto).positive);
  // what the sole hides goes, but for an edge under it
  s = keepFaces(s, splitAlong(s, (p) => p[2] - sole * 0.8, onto).positive);
  const [edge] = openLoops(s).filter((l) =>
    l.every(
      (v) =>
        Math.abs(opening([s.positions[v * 3], s.positions[v * 3 + 1], s.positions[v * 3 + 2]])) < 1e-3 * h,
    ),
  );
  if (cut.cap) {
    const toe = f.ball + (f.toe - f.ball) * 0.42;
    const { negative } = splitAlong(s, (p) => p[1] - toe - (5 * (p[0] - f.x) ** 2) / k, onto);
    for (const i of negative) s.materials[i] = SHOE_TRIM;
  }
  if (edge) {
    const line = edge.map(
      (v) => [s.positions[v * 3], s.positions[v * 3 + 1], s.positions[v * 3 + 2]] as Vec3,
    );
    const r = 0.0042 * h;
    addBand(s, evenLoop(line, 0.9 * cell), normal, {
      mat: cut.cap ? SHOE : SHOE_TRIM,
      profile: [
        [-1.9 * r, -0.15 * r],
        [-1.3 * r, 0.42 * r],
        [-0.3 * r, 0.62 * r],
        [0.55 * r, 0.3 * r],
        [0.8 * r, -0.4 * r],
        [0.3 * r, -1.1 * r],
        [-1.4 * r, -1.35 * r],
        [-4 * r, -1.2 * r],
      ],
    });
  }
  for (let i = 0; i < cut.laces; i++) {
    const y = -0.031 * h - i * 0.0145 * k;
    const w = (0.0125 + 0.0012 * i) * k;
    const line = [-1, -0.6, -0.2, 0.2, 0.6, 1].map((u) => {
      const p = onto([f.x + u * w, y + 0.001 * k * u * f.outer, 0.05 * k - i * 0.004 * k]);
      const n = normal(p);
      return [p[0] + n[0] * 0.0012 * k, p[1] + n[1] * 0.0012 * k, p[2] + n[2] * 0.0012 * k] as Vec3;
    });
    addRoll(s, line, normal, (t) => [0.0026 * k, 0.0019 * k * (0.5 + 2 * t * (1 - t))], SHOE_TRIM, 6);
  }
  // the sole: the outline a little wider, flat below, with a heel under a boot
  const plan = loftAlongFoot(f, 0, outline(f, [1, 1, 1, 1, 1], 0.0032 * k), 0.0042 * k);
  // never narrower than the upper that stands on it
  const print: Shape = {
    ...plan,
    value: (x, y, z) => Math.min(plan.value(x, y, z), upper.value(x, y, sole * 1.05) - 0.0046 * k),
  };
  const soles = new ShapeField().add(slab(print, lift, sole, 0.0045 * k), 0);
  if (lift > 0) {
    const block = slab(print, 0, sole * 0.9, 0.003 * k);
    const heelEnd = f.heel - 0.42 * (f.heel - f.ball);
    const behind = (x: number, y: number, z: number) => Math.max(block.value(x, y, z), heelEnd - y);
    const before = (x: number, y: number, z: number) =>
      Math.max(block.value(x, y, z), y - (f.ball + 0.012 * k));
    soles.add({ ...block, value: behind }, 0.001 * k).add({ ...block, value: before }, 0.001 * k);
  }
  const under = surfaceNet(soles, { ...box(sole + 0.012 * k), cell: Math.min(cell, sole * 0.55), relax: 2 });
  mergeSurface(s, surfaceOf(under.positions, under.quads, SHOE_TRIM));
  return moveSurface(s, shape.skeleton.model.get(`foot.${S}`)!);
}
