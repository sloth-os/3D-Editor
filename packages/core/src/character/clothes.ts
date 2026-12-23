import type { Vec3 } from '../math/types';
import { cross3, normalize3 } from '../math/vec3';
import { SIDES, type Side } from '../desk/characters/rig';
import { fieldGradient, projectToField, surfaceNet } from '../generate/surface-nets';
import { ShapeField, type LoftSection, type Shape } from './field';
import { loftOf, massOf, type BodyLoft, type BodyShape } from './shape';
import { addBand, evenLoop, openLoops, splitAlong, keepFaces, surfaceOf, type Surface } from './surface';
import type { ClothesItem } from './spec';
import type { WeightStyle } from './weights';

/*
 * Clothes: each item is the body's own sections with room added, joined into a field of its own, cut
 * open where the body comes out and finished with a band at every opening. The skin and the clothes
 * under it are left out, so nothing can show through, however the character moves.
 */

/** One opening of a garment. */
interface Opening {
  /** Distance inside the garment (m): positive where there is cloth. */
  g: (p: Readonly<Vec3>) => number;
  /** Its band: how far it reaches back over the cloth, how far it stands out, whether in the trim colour. */
  band: { height: number; stand: number; trim: boolean } | null;
}

export interface Garment {
  item: ClothesItem;
  field: ShapeField;
  openings: Opening[];
  /** Size of its faces over the body's. */
  grain: number;
  /** Which bones carry it. */
  bind: WeightStyle;
}

/** Material slots of a garment. */
export const CLOTH = 0;
export const TRIM = 1;

/** The value of the smallest concave line above the values of sorted sections. */
function hull(ts: readonly number[], vs: readonly number[]): number[] {
  const stack: number[] = [];
  for (let i = 0; i < ts.length; i++) {
    while (stack.length > 1) {
      const [a, b] = [stack[stack.length - 2], stack[stack.length - 1]];
      const line = vs[a] + ((vs[i] - vs[a]) * (ts[b] - ts[a])) / (ts[i] - ts[a]);
      if (vs[b] <= line) stack.pop();
      else break;
    }
    stack.push(i);
  }
  return ts.map((t) => {
    let k = 0;
    while (k + 2 < stack.length && ts[stack[k + 1]] < t) k++;
    const [a, b] = [stack[k], stack[Math.min(k + 1, stack.length - 1)]];
    if (a === b) return vs[a];
    return vs[a] + ((vs[b] - vs[a]) * (t - ts[a])) / (ts[b] - ts[a]);
  });
}

/** Sections with room added, bridging hollows by `fill` (0 follows the body, 1 hangs straight). */
function eased(l: BodyLoft, ease: (t: number) => number, fill: number): BodyLoft {
  const ts = l.sections.map((s) => s.t);
  const over = (pick: (s: LoftSection) => number) => {
    const vs = l.sections.map(pick);
    const line = hull(ts, vs);
    return vs.map((x, i) => x + fill * (line[i] - x));
  };
  const [w, f, b] = [over((s) => s.w), over((s) => s.f), over((s) => s.b)];
  return {
    axis: l.axis,
    cap: [l.cap[0] + ease(0), l.cap[1] + ease(1)],
    sections: l.sections.map((s, i) => {
      const e = ease(s.t);
      return { ...s, w: w[i] + e, f: f[i] + e, b: b[i] + e };
    }),
  };
}

/** Where along a limb's axis a place lies (m from its start). */
function along(l: BodyLoft, p: Readonly<Vec3>): number {
  const { from: a, to: b } = l.axis;
  const d: Vec3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const len = Math.hypot(d[0], d[1], d[2]);
  return ((p[0] - a[0]) * d[0] + (p[1] - a[1]) * d[1] + (p[2] - a[2]) * d[2]) / len;
}

const lengthOf = (l: BodyLoft): number =>
  Math.hypot(l.axis.to[0] - l.axis.from[0], l.axis.to[1] - l.axis.from[1], l.axis.to[2] - l.axis.from[2]);

const sideAt = (p: Readonly<Vec3>): Side => (p[0] >= 0 ? 'L' : 'R');

/** The trunk as a top hangs on it, down to `hem`: no narrower below the hips than over them. */
function trunkFor(shape: BodyShape, hem: number, ease: (z: number) => number, fill: number): BodyLoft {
  const m = shape.skeleton.marks;
  const { from, to } = shape.torso.axis;
  const zOf = (t: number) => from[2] + (to[2] - from[2]) * t;
  const hip = shape.torso.sections[1];
  const legW = m.hipX + shape.leg.L.sections[1].w;
  const legF = shape.leg.L.sections[1].f;
  const legB = shape.leg.L.sections[1].b;
  const wide: LoftSection = {
    t: 0,
    w: Math.max(hip.w, legW),
    f: Math.max(hip.f, legF),
    b: Math.max(hip.b, legB),
  };
  const low = Math.min(hem - 0.03 * shape.h, zOf(hip.t) - 0.02 * shape.h);
  const slices = [
    { z: low, ...wide },
    { z: zOf(hip.t), ...wide },
    ...shape.torso.sections.slice(2).map((s) => ({ ...s, z: zOf(s.t) })),
  ];
  const l: BodyLoft = {
    axis: { ...shape.torso.axis, from: [0, 0, low] },
    cap: [0.01 * shape.h, shape.torso.cap[1]],
    sections: slices.map(({ z, ...s }) => ({ ...s, t: (z - low) / (to[2] - low) })),
  };
  return eased(l, (t) => ease(low + (to[2] - low) * t), fill);
}

/** A garment's field, `by` metres larger all round. */
function grown(field: ShapeField, by: number): Shape {
  const { min, max } = field.bounds(by);
  return { value: (x, y, z) => field.value(x, y, z) - by, min, max };
}

interface TopCut {
  /** Where the sleeves end, a share of the arm to the wrist; null: at the shoulder. */
  sleeve: number | null;
  /** Room round the body and in the sleeves (heights). */
  ease: number;
  fill: number;
  /** How far the neckline stands off the root of the neck (heights). */
  neck: number;
}

const TOPS: Partial<Record<ClothesItem, TopCut>> = {
  tshirt: { sleeve: 0.36, ease: 0.0075, fill: 1, neck: 0.015 },
  longsleeve: { sleeve: 0.97, ease: 0.006, fill: 0.75, neck: 0.013 },
  tank: { sleeve: null, ease: 0.0045, fill: 0.5, neck: 0.02 },
};

function top(shape: BodyShape, item: ClothesItem, cut: TopCut, over: readonly Garment[]): Garment {
  const m = shape.skeleton.marks;
  const h = shape.h;
  const hem = m.hipZ - 0.032 * h;
  const room = (z: number) => {
    const low = Math.min(1, Math.max(0, (m.shZ - z) / (m.shZ - hem)));
    return h * (cut.ease * (0.55 + 0.9 * low));
  };
  const f = new ShapeField().add(loftOf(trunkFor(shape, hem, room, cut.fill)), 0);
  const e = cut.ease * h;
  for (const S of SIDES) f.add(loftOf(eased(shape.leg[S], () => 0.0085 * h, 0)), 2 * shape.seam.leg);
  if (shape.belly) {
    const b = shape.belly;
    f.add(massOf({ ...b, radii: b.radii.map((r) => r + 1.3 * e) as Vec3 }), 1.5 * b.k);
  }
  for (const b of shape.bust) f.add(massOf({ ...b, radii: b.radii.map((r) => r + e) as Vec3 }), 2.4 * b.k);
  for (const S of SIDES) f.add(loftOf(eased(shape.slope[S], () => 0.6 * e, 0)), shape.seam.neck);
  f.add(loftOf(eased(shape.neck, () => 0.005 * h, 0)), 0.8 * shape.seam.neck);
  const end = cut.sleeve;
  for (const S of SIDES)
    f.add(
      loftOf(eased(shape.arm[S], (t) => e * (0.7 + (end !== null && end < 0.6 ? 2.6 * t : 0.5 * t)), 0.35)),
      1.35 * shape.seam.arm,
    );
  // it goes round whatever is worn under it
  for (const o of over) f.add(grown(o.field, 0.0035 * h), 0.004 * h);
  const arm = shape.arm.L;
  const neckR = shape.neck.sections[0].w + cut.neck * h;
  const neckline = (p: Readonly<Vec3>): number => {
    const y = p[1] - 0.004 * h;
    const k = y < 0 ? 1 / (1 + 6 * cut.neck) : 1;
    return Math.hypot(p[0], y * k) - neckR;
  };
  const sleeves = { L: loftOf(shape.arm.L).value, R: loftOf(shape.arm.R).value };
  const trunk = new ShapeField().add(loftOf(shape.torso), 0);
  if (shape.belly) trunk.add(massOf(shape.belly), shape.belly.k);
  for (const b of shape.bust) trunk.add(massOf(b), b.k);
  /** Negative for what is nearer to the arm than to the trunk. */
  const offArm = (p: Readonly<Vec3>): number =>
    (sleeves[sideAt(p)](p[0], p[1], p[2]) - trunk.value(p[0], p[1], p[2])) / 2;
  const openings: Opening[] = [
    {
      // the hem ends the trunk: an arm that reaches as low is no part of it
      g: (p) => (p[2] > hem ? p[2] - hem : Math.max(p[2] - hem, -offArm(p))),
      band: { height: 0.014 * h, stand: 0.0009 * h, trim: false },
    },
    {
      // a round neckline about the root of the neck, a little lower in front
      g: (p) => Math.max(neckline(p), m.neckBase - 0.06 * h - p[2]),
      band: { height: 0.011 * h, stand: 0.0014 * h, trim: true },
    },
  ];
  if (end !== null) {
    const at = end * lengthOf(arm);
    openings.push({
      // only what is nearer to the arm ends here, not the cloth of the trunk beside it
      g: (p) => {
        const S = sideAt(p);
        const left = at - along(shape.arm[S], p);
        if (left > 0.1 * h) return left;
        return Math.max(left, offArm(p));
      },
      band: { height: 0.011 * h, stand: 0.0009 * h, trim: false },
    });
  } else {
    const n: Vec3 = normalize3([1, 0, 0.2]);
    // room for a strap between it and the neckline
    const strap = Math.max(m.shX - 0.017 * h, neckR + 0.022 * h);
    openings.push({
      // an armhole: the strap over the shoulder ends it to the inside, a line a hand's width under the
      // shoulder below, both this side of the fold between trunk and arm
      g: (p) => {
        const past = (Math.abs(p[0]) - strap) * n[0] + (p[2] - m.shZ) * n[2];
        const under = m.shZ - 0.082 * h - p[2];
        return Math.min(
          smoothMax(-past, under, 0.03 * h),
          offArm(p) - 0.002 * h + Math.max(0, p[2] - m.shZ + 0.04 * h),
        );
      },
      band: { height: 0.006 * h, stand: 0.0009 * h, trim: true },
    });
  }
  return { item, field: f, openings, grain: 1, bind: end === null ? 'trunk' : 'skin' };
}

/** The larger of two, rounded where they are within `k` of each other. */
const smoothMax = (a: number, b: number, k: number): number => {
  const d = Math.max(0, k - Math.abs(a - b)) / k;
  return Math.max(a, b) + d * d * k * 0.25;
};

interface BottomCut {
  /** Where the legs end, a share of the leg to the ankle. */
  leg: number;
  ease: number;
  /** Room at the end of the legs. */
  wide: number;
}

const BOTTOMS: Partial<Record<ClothesItem, BottomCut>> = {
  trousers: { leg: 1.005, ease: 0.005, wide: 0.0125 },
  shorts: { leg: 0.44, ease: 0.006, wide: 0.016 },
};

function bottom(shape: BodyShape, item: ClothesItem, cut: BottomCut): Garment {
  const m = shape.skeleton.marks;
  const h = shape.h;
  const f = new ShapeField().add(loftOf(eased(shape.torso, () => cut.ease * h, 0.15)), 0);
  if (shape.belly) {
    const b = shape.belly;
    f.add(massOf({ ...b, radii: b.radii.map((r) => r + cut.ease * h) as Vec3 }), b.k);
  }
  for (const S of SIDES)
    f.add(
      loftOf(
        eased(
          shape.leg[S],
          (t) => h * (cut.ease + (cut.wide - cut.ease) * Math.min(1, t / Math.min(1, cut.leg)) ** 1.5),
          cut.leg > 0.6 ? 0.45 : 0,
        ),
      ),
      1.3 * shape.seam.leg,
    );
  const waist = m.hipZ + 0.16 * m.T;
  const end = cut.leg * lengthOf(shape.leg.L);
  return {
    item,
    field: f,
    openings: [
      { g: (p) => waist - p[2], band: { height: 0.018 * h, stand: 0.0014 * h, trim: true } },
      {
        g: (p) => end - along(shape.leg[sideAt(p)], p),
        band: { height: 0.014 * h, stand: 0.001 * h, trim: false },
      },
    ],
    grain: 1,
    bind: 'skin',
  };
}

/** The cut of a top or a bottom, `over` what is worn under it, or null for other items. */
export function garmentOf(
  shape: BodyShape,
  item: ClothesItem,
  over: readonly Garment[] = [],
): Garment | null {
  const t = TOPS[item];
  if (t) return top(shape, item, t, over);
  const b = BOTTOMS[item];
  return b ? bottom(shape, item, b) : null;
}

/** How deep under a garment a place lies (m): negative when it does not cover it. */
export function coveredBy(g: Garment, p: Readonly<Vec3>): number {
  let d = Infinity;
  for (const o of g.openings) d = Math.min(d, o.g(p));
  return g.field.value(p[0], p[1], p[2]) < 0 ? d : -Infinity;
}

/** The faces of a surface that show, of those that lie under garments: each keeps `margin` metres past an opening. */
export function showing(s: Surface, over: readonly Garment[], margin: number): Surface {
  if (!over.length) return s;
  const n = s.positions.length / 3;
  const hidden = new Uint8Array(n);
  for (let v = 0; v < n; v++) {
    const p: Vec3 = [s.positions[v * 3], s.positions[v * 3 + 1], s.positions[v * 3 + 2]];
    if (over.some((g) => coveredBy(g, p) > margin)) hidden[v] = 1;
  }
  const keep: number[] = [];
  s.faces.forEach((f, i) => {
    if (!f.every((v) => hidden[v])) keep.push(i);
  });
  return keepFaces(s, keep);
}

/**
 * Draws what lies under garments in by up to `by` metres, more the deeper it is under them: where the
 * skin past an opening moves a little otherwise than the cloth, it stays below it.
 */
export function drawnIn(
  s: Surface,
  field: ShapeField,
  over: readonly Garment[],
  by: number,
  within: number,
): Surface {
  const p = s.positions;
  for (let v = 0; v < p.length; v += 3) {
    const q: Vec3 = [p[v], p[v + 1], p[v + 2]];
    const deep = over.reduce((d, g) => Math.max(d, coveredBy(g, q)), 0);
    if (deep <= 0) continue;
    const t = Math.min(1, deep / within);
    const out = normalize3(fieldGradient(field.near(q[0], q[1], q[2], by), q[0], q[1], q[2], 0.1 * by));
    for (let k = 0; k < 3; k++) p[v + k] -= out[k] * by * t * t * (3 - 2 * t);
  }
  return s;
}

/** The surface of a garment in the modelling pose: cloth open at its openings, a band at each. */
export function garmentSurface(
  shape: BodyShape,
  g: Garment,
  cell: number,
  under: readonly Garment[],
): Surface {
  const { min, max } = g.field.bounds(2 * cell);
  const net = surfaceNet(g.field, { min, max, cell: cell * g.grain });
  let s = surfaceOf(net.positions, net.quads, CLOTH);
  const step = 0.02 * cell;
  const near = (p: Readonly<Vec3>) => g.field.near(p[0], p[1], p[2], 2 * cell);
  const onto = (p: Vec3): Vec3 => projectToField(near(p), p, step, cell, 2);
  const normal = (p: Readonly<Vec3>): Vec3 =>
    normalize3(fieldGradient(near(p), p[0], p[1], p[2], 0.2 * cell));
  const bands: { line: Vec3[]; opening: Opening }[] = [];
  for (const o of g.openings) {
    s = keepFaces(s, splitAlong(s, o.g, onto).positive);
    for (const loop of openLoops(s)) {
      const line = loop.map(
        (v) => [s.positions[v * 3], s.positions[v * 3 + 1], s.positions[v * 3 + 2]] as Vec3,
      );
      if (line.every((p) => Math.abs(o.g(p)) < 1e-3 * shape.h) && o.band) bands.push({ line, opening: o });
    }
  }
  // the cloth ends inside its bands, whose edges are smoother than its own
  for (const o of g.openings) {
    if (!o.band) continue;
    const inside = 0.4 * o.band.height;
    // as far along the cloth: where it runs steeply to the opening, `g` grows more slowly than the way
    const cut = (p: Readonly<Vec3>): number => {
      const d = o.g(p);
      if (Math.abs(d) > inside + 3 * cell) return d - inside;
      const grad = fieldGradient((x, y, z) => o.g([x, y, z]), p[0], p[1], p[2], 0.2 * cell);
      const along = Math.hypot(...cross3(grad, normal(p)));
      return d - inside * Math.min(1, Math.max(0.15, along));
    };
    s = keepFaces(s, splitAlong(s, cut, onto).positive);
  }
  s = showing(s, under, 0.03 * shape.h);
  const thick = 0.0024 * shape.h;
  for (const { line, opening } of bands) {
    if (under.some((u) => line.every((p) => coveredBy(u, p) > 0.03 * shape.h))) continue;
    const { height: H, stand: b, trim } = opening.band!;
    const profile: [number, number][] = [
      [-H, -0.2 * b],
      [-0.93 * H, b],
      [-0.12 * H, b],
      [0.05 * H, (b - thick) / 2],
      [-0.12 * H, -thick],
      [-1.8 * H, -thick],
    ];
    const edge = evenLoop(line, 0.8 * cell).map(onto);
    addBand(s, edge, normal, { mat: trim ? TRIM : CLOTH, profile }, onto);
  }
  return s;
}
