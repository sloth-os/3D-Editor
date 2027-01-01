import type { Vec3 } from '../math/types';
import { cross3, normalize3 } from '../math/vec3';
import { SIDES, type Side } from '../desk/characters/rig';
import { fieldGradient, projectToField, surfaceNet } from '../generate/surface-nets';
import { ShapeField, sectionAt, type LoftSection, type Shape } from './field';
import { loftOf, massOf, skullField, type BodyLoft, type BodyShape } from './shape';
import {
  addBand,
  evenLoop,
  keepFaces,
  mergeSurface,
  openLoops,
  splitAlong,
  surfaceOf,
  type Surface,
} from './surface';
import {
  coatDetails,
  dressDetails,
  dungareeDetails,
  hoodieDetails,
  jacketDetails,
  raincoatDetails,
  shirtDetails,
} from './clothes-details';
import { SKIRT_LENGTHS } from './chains';
import { Drape, addDisc } from './trims';
import { MODEL_LEG_OUT } from './skeleton';
import { WELLIES_TOP } from './foot';
import { ease } from './hair-lock';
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
  /** How far under the cloth a place lies from here, where that is more than `g`. */
  deep?: (p: Readonly<Vec3>) => number;
  /** Its band: how far it reaches back over the cloth, how far it stands out, whether in the trim colour. */
  band: { height: number; stand: number; trim: boolean; ribs?: boolean } | null;
}

/** How an item is worn: −1 tight … 1 far too large, −1 shorter … 1 longer. */
export interface GarmentDials {
  fit: number;
  length: number;
}

/** A garment being sewn: what its details are put on. */
export interface GarmentWork {
  shape: BodyShape;
  garment: Garment;
  surface: Surface;
  drape: Drape;
}

export interface Garment {
  item: ClothesItem;
  field: ShapeField;
  /** The field without its sleeves: what a skirt, an apron or a strap goes round. */
  trunk: ShapeField;
  openings: Opening[];
  /** Size of its faces over the body's. */
  grain: number;
  /** Which bones carry it. */
  bind: WeightStyle;
  /** Pockets, buttons, collars. */
  details?: (g: GarmentWork) => void;
  /** Height from which on down it swallows a top worn under it (m): tops are tucked in. */
  tuck?: number;
  /** Height of its lower edge (m). */
  hem: number;
  /** Where its neckline lies (x, y) at an angle round the neck, 0 the front. */
  neckAt: (deg: number) => [number, number];
  /** Height of a place, on a sleeve as if the arm hung down: where stripes run (m). */
  measure: (p: Readonly<Vec3>) => number;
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

/** The trunk as a top hangs on it, down to `hem`: no narrower below the hips than over them, wider by `flare` at the hem. */
function trunkFor(
  shape: BodyShape,
  hem: number,
  ease: (z: number) => number,
  fill: number,
  flare = 0,
): BodyLoft {
  const m = shape.skeleton.marks;
  const { from, to } = shape.torso.axis;
  const zOf = (t: number) => from[2] + (to[2] - from[2]) * t;
  const hip = shape.torso.sections[1];
  // the legs stand a little apart in the modelling pose
  const legs = (z: number) => {
    const t = Math.min(1, Math.max(0.14, (m.hipZ - z) / (m.hipZ - m.ankleZ)));
    const s = sectionAt(shape.leg.L.sections, t);
    return { w: m.hipX + Math.tan(MODEL_LEG_OUT) * Math.max(0, m.hipZ - z) + s.w, f: s.f, b: s.b };
  };
  const wide = (z: number, more: number): Omit<LoftSection, 't'> => {
    const l = legs(z);
    const top = legs(m.hipZ);
    return {
      w: Math.max(hip.w, top.w, l.w) + more,
      f: Math.max(hip.f, top.f, l.f) + more,
      b: Math.max(hip.b, top.b, l.b) + more,
    };
  };
  const low = Math.min(hem - 0.03 * shape.h, zOf(hip.t) - 0.02 * shape.h);
  const mid = (low + zOf(hip.t)) / 2;
  const slices = [
    { z: low, ...wide(low, flare) },
    ...(hem < m.hipZ - 0.1 * shape.h ? [{ z: mid, ...wide(mid, 0.55 * flare) }] : []),
    { z: zOf(hip.t), ...wide(zOf(hip.t), 0.1 * flare) },
    ...shape.torso.sections.slice(2).map((s) => ({ ...s, z: zOf(s.t) })),
  ];
  const l: BodyLoft = {
    axis: { ...shape.torso.axis, from: [0, 0, low] },
    cap: [0.01 * shape.h, shape.torso.cap[1]],
    sections: slices.map(({ z, ...s }) => ({ ...s, t: (z - low) / (to[2] - low) })),
  };
  return eased(l, (t) => ease(low + (to[2] - low) * t), fill);
}

/** Tops tucked into a waistband: only what is just under it takes room. */
function addTucked(f: ShapeField, over: readonly Garment[], waist: number, h: number): void {
  const low = waist - 0.04 * h;
  for (const o of over) {
    const g = grown(o.trunk, 0.0025 * h);
    f.add({ ...g, value: (x, y, z) => smoothMax(g.value(x, y, z), low - z, 0.03 * h) }, 0.02 * h);
  }
}

/** A garment's field, `by` metres larger all round. */
function grown(field: ShapeField, by: number): Shape {
  const { min, max } = field.bounds(by);
  return { value: (x, y, z) => field.value(x, y, z) - by, min, max };
}

/** A band at an opening: height, how far it stands out (heights), its material, whether it is knitted in ribs. */
interface BandCut {
  height: number;
  stand: number;
  trim?: boolean;
  ribs?: boolean;
}

interface TopCut {
  /** Where the sleeves end, a share of the arm to the wrist; null: at the shoulder. */
  sleeve: number | null;
  /** Room round the body (heights) and in the sleeves over that. */
  ease: number;
  arm?: number;
  fill: number;
  /** How far the neckline stands off the root of the neck (heights). */
  neck: number;
  /** Where the hem is: heights below the hip joints, or with `knee` a share of the way to the knee. */
  hem?: number;
  knee?: number;
  /** Extra room at the hem (heights). */
  flare?: number;
  /** Open in front: half the gap at the hem and at the chest (heights). */
  open?: readonly [number, number];
  bands?: { hem?: BandCut; neck?: BandCut; cuff?: BandCut };
  details?: (g: GarmentWork) => void;
}

const RIB_HEM: BandCut = { height: 0.024, stand: 0.0024, ribs: true };

const TOPS: Partial<Record<ClothesItem, TopCut>> = {
  tshirt: { sleeve: 0.36, ease: 0.0075, fill: 1, neck: 0.015 },
  longsleeve: { sleeve: 0.97, ease: 0.006, fill: 0.75, neck: 0.013 },
  tank: { sleeve: null, ease: 0.0045, fill: 0.5, neck: 0.02 },
  shirt: { sleeve: 0.98, ease: 0.009, fill: 0.85, neck: 0.009, details: shirtDetails },
  sweater: {
    sleeve: 0.98,
    ease: 0.0135,
    arm: 0.9,
    fill: 0.9,
    neck: 0.009,
    bands: {
      hem: { ...RIB_HEM, height: 0.03 },
      cuff: { ...RIB_HEM, height: 0.026 },
      neck: { height: 0.019, stand: 0.0055, ribs: true, trim: true },
    },
  },
  hoodie: {
    sleeve: 0.98,
    ease: 0.0145,
    arm: 0.9,
    fill: 0.9,
    neck: 0.014,
    bands: { hem: RIB_HEM, cuff: RIB_HEM, neck: { height: 0.01, stand: 0.002 } },
    details: hoodieDetails,
  },
  dress: {
    sleeve: 0.3,
    ease: 0.006,
    fill: 0.35,
    neck: 0.017,
    knee: SKIRT_LENGTHS.dress,
    flare: 0.05,
    details: dressDetails,
  },
  jacket: {
    sleeve: 0.99,
    ease: 0.0135,
    arm: 0.9,
    fill: 0.95,
    neck: 0.012,
    hem: 0.012,
    open: [0.03, 0.022],
    bands: { hem: { height: 0.014, stand: 0.0018 }, cuff: { height: 0.018, stand: 0.0022, trim: true } },
    details: jacketDetails,
  },
  coat: {
    sleeve: 1.0,
    ease: 0.0165,
    arm: 0.95,
    fill: 0.95,
    neck: 0.012,
    knee: SKIRT_LENGTHS.coat,
    flare: 0.02,
    bands: { cuff: { height: 0.026, stand: 0.0026 } },
    details: coatDetails,
  },
  raincoat: {
    sleeve: 1.0,
    ease: 0.018,
    arm: 0.95,
    fill: 1,
    neck: 0.012,
    knee: SKIRT_LENGTHS.raincoat,
    flare: 0.03,
    bands: { cuff: { height: 0.03, stand: 0.003 }, hem: { height: 0.02, stand: 0.0012 } },
    details: raincoatDetails,
  },
};

/** Tops that go over other tops. */
const OUTER: ReadonlySet<ClothesItem> = new Set(['jacket', 'coat', 'raincoat']);

function top(
  shape: BodyShape,
  item: ClothesItem,
  cut: TopCut,
  over: readonly Garment[],
  dials: GarmentDials,
): Garment {
  const m = shape.skeleton.marks;
  const h = shape.h;
  const thigh = m.hipZ - m.kneeZ;
  const reach = cut.knee !== undefined ? cut.knee * thigh : (cut.hem ?? 0.032) * h;
  const hem = m.hipZ - Math.max(-0.02 * h, reach + dials.length * (cut.knee ? 0.45 * thigh : 0.05 * h));
  const skirted = m.hipZ - hem > 0.12 * h;
  const own = cut.ease * (1 + (dials.fit > 0 ? 0.75 : 0.4) * dials.fit);
  const room = (z: number) => {
    const low = Math.min(1, Math.max(0, (m.shZ - z) / (m.shZ - Math.max(hem, m.hipZ - 0.05 * h))));
    return h * (own * (0.55 + 0.9 * low));
  };
  const flare = (cut.flare ?? 0) * h * (1 + 0.5 * dials.fit);
  const f = new ShapeField().add(loftOf(trunkFor(shape, hem, room, cut.fill, flare)), 0);
  const e = own * h;
  if (!skirted)
    for (const S of SIDES) f.add(loftOf(eased(shape.leg[S], () => 0.0085 * h, 0)), 2 * shape.seam.leg);
  if (shape.belly) {
    const b = shape.belly;
    f.add(massOf({ ...b, radii: b.radii.map((r) => r + 1.3 * e) as Vec3 }), 1.5 * b.k);
  }
  for (const b of shape.bust) f.add(massOf({ ...b, radii: b.radii.map((r) => r + e) as Vec3 }), 2.4 * b.k);
  for (const S of SIDES) f.add(loftOf(eased(shape.slope[S], () => 0.6 * e, 0)), shape.seam.neck);
  f.add(loftOf(eased(shape.neck, () => 0.005 * h, 0)), 0.8 * shape.seam.neck);
  const end =
    cut.sleeve === null
      ? null
      : Math.min(1.12, cut.sleeve + 0.12 * (cut.sleeve > 0.6 ? Math.max(0, dials.length) : dials.length));
  const inArm = e * (cut.arm ?? 1);
  const sleeveless = f.copy();
  for (const o of over) sleeveless.add(grown(o.trunk, 0.0035 * h), 0.004 * h);
  for (const S of SIDES) {
    const wide = eased(
      shape.arm[S],
      (t) => inArm * (0.7 + (end !== null && end < 0.6 ? 2.6 * t : (cut.arm ? 0.35 : 0.5) * t)),
      0.35,
    );
    // a sleeve that is too long goes on past the wrist
    if (end !== null && end > 1) wide.cap = [wide.cap[0], wide.cap[1] + (end - 0.97) * lengthOf(wide)];
    f.add(loftOf(end !== null && end > 1 ? longer(wide, end + 0.03) : wide), 1.35 * shape.seam.arm);
  }
  // it goes round whatever is worn under it
  for (const o of over) f.add(grown(o.field, 0.0035 * h), 0.004 * h);
  const arm = shape.arm.L;
  const neckR = shape.neck.sections[0].w + cut.neck * h + (OUTER.has(item) ? 0.006 * h : 0);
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
  const band = (b: BandCut | undefined, otherwise: BandCut): Opening['band'] => {
    const x = b ?? otherwise;
    return { height: x.height * h, stand: x.stand * h, trim: !!x.trim, ribs: !!x.ribs };
  };
  const bottomEdge = (p: Readonly<Vec3>) => (p[2] > hem ? p[2] - hem : Math.max(p[2] - hem, -offArm(p)));
  const neckEdge = (p: Readonly<Vec3>) => Math.max(neckline(p), m.neckBase - 0.06 * h - p[2]);
  // from there it goes out to the shoulder, and then down to the armpit
  const neckDeep = (p: Readonly<Vec3>) => {
    const [out, down] = [neckline(p), m.neckBase - 0.06 * h - p[2]];
    return out > 0 && down > 0 ? out + down : Math.max(out, down);
  };
  const openings: Opening[] = [];
  if (cut.open) {
    // one line round the hem, up the front and round the neck
    const [low, high] = cut.open;
    const gap = (p: Readonly<Vec3>): number => {
      const t = Math.min(1, Math.max(0, (p[2] - hem) / (m.shZ - hem)));
      return Math.max(Math.abs(p[0]) - h * (low + (high - low) * t), p[1] - 0.004 * h);
    };
    const softMin = (a: number, b: number) => -smoothMax(-a, -b, 0.035 * h);
    openings.push({
      g: (p) => softMin(softMin(bottomEdge(p), gap(p)), neckEdge(p)),
      deep: (p) => softMin(softMin(bottomEdge(p), gap(p)), neckDeep(p)),
      band: band(cut.bands?.hem, { height: 0.014, stand: 0.0012 }),
    });
  } else
    openings.push(
      // the hem ends the trunk: an arm that reaches as low is no part of it
      { g: bottomEdge, band: band(cut.bands?.hem, { height: 0.014, stand: 0.0009 }) },
      // a round neckline about the root of the neck, a little lower in front
      {
        g: neckEdge,
        deep: neckDeep,
        band: band(cut.bands?.neck, { height: 0.011, stand: 0.0014, trim: true }),
      },
    );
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
      band: band(cut.bands?.cuff, { height: 0.011, stand: 0.0009 }),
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
  return {
    item,
    field: f,
    trunk: sleeveless,
    openings,
    grain: OUTER.has(item) ? 1.15 : 1,
    bind: end === null ? 'trunk' : skirted ? 'skirt' : 'cloth',
    details: cut.details,
    hem,
    neckAt: (deg) => {
      const [x, y] = [Math.sin((deg * Math.PI) / 180), -Math.cos((deg * Math.PI) / 180)];
      const r = neckR / Math.hypot(x, y < 0 ? y / (1 + 6 * cut.neck) : y);
      return [x * r, y * r + 0.004 * h];
    },
    measure: (p) => {
      const t = ease(-0.045 * h, 0.03 * h, offArm(p));
      return t * p[2] + (1 - t) * (m.shZ - along(shape.arm[sideAt(p)], p));
    },
  };
}

/** A limb's loft drawn out past its end, `to` times as long. */
function longer(l: BodyLoft, to: number): BodyLoft {
  const { from, to: end } = l.axis;
  const last = l.sections[l.sections.length - 1];
  return {
    ...l,
    axis: { ...l.axis, to: [0, 1, 2].map((k) => from[k] + (end[k] - from[k]) * to) as Vec3 },
    sections: [...l.sections.map((s) => ({ ...s, t: s.t / to })), { ...last, t: 1 }],
  };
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
  /** How high it goes over the hips, a share of the trunk. */
  waist?: number;
  details?: (g: GarmentWork) => void;
}

const BOTTOMS: Partial<Record<ClothesItem, BottomCut>> = {
  trousers: { leg: 1.005, ease: 0.005, wide: 0.0125 },
  shorts: { leg: 0.44, ease: 0.006, wide: 0.016 },
  dungarees: { leg: 1.0, ease: 0.0105, wide: 0.017, waist: 0.34, details: dungareeDetails },
};

function bottom(
  shape: BodyShape,
  item: ClothesItem,
  cut: BottomCut,
  over: readonly Garment[],
  dials: GarmentDials,
): Garment {
  const m = shape.skeleton.marks;
  const h = shape.h;
  const own = cut.ease * (1 + (dials.fit > 0 ? 0.8 : 0.4) * dials.fit);
  const wide = cut.wide * (1 + 0.6 * dials.fit);
  const boots = shape.design.clothes.some((c) => c.item === 'wellies');
  const leg = Math.min(cut.leg + 0.2 * dials.length, boots ? WELLIES_TOP + 0.05 : 1.02);
  const f = new ShapeField().add(loftOf(eased(shape.torso, () => own * h, 0.15)), 0);
  if (shape.belly) {
    const b = shape.belly;
    f.add(massOf({ ...b, radii: b.radii.map((r) => r + own * h) as Vec3 }), b.k);
  }
  for (const S of SIDES)
    f.add(
      loftOf(
        eased(
          shape.leg[S],
          (t) => {
            const u = Math.min(1, t / Math.min(1, leg)) ** 1.5;
            // into a boot
            const tucked = boots && leg > 0.5 ? 1 - Math.min(1, Math.max(0, (u - 0.45) / 0.3)) : 1;
            return h * (0.004 + (own + (wide - own) * u - 0.004) * tucked);
          },
          leg > 0.6 && !boots ? 0.45 : 0,
        ),
      ),
      1.3 * shape.seam.leg,
    );
  const waist = m.hipZ + (cut.waist ?? 0.16) * m.T;
  addTucked(f, over, waist, h);
  const end = leg * lengthOf(shape.leg.L);
  return {
    item,
    field: f,
    trunk: f,
    openings: [
      { g: (p) => waist - p[2], band: { height: 0.018 * h, stand: 0.0014 * h, trim: true } },
      {
        g: (p) => end - along(shape.leg[sideAt(p)], p),
        band: { height: 0.014 * h, stand: 0.001 * h, trim: false },
      },
    ],
    grain: 1,
    bind: 'cloth',
    details: cut.details,
    tuck: waist - 0.012 * h,
    hem: m.ankleZ,
    neckAt: () => [0, 0],
    measure: (p) => p[2],
  };
}

/** A skirt: from the waist, wider towards the hem. */
function skirt(shape: BodyShape, over: readonly Garment[], dials: GarmentDials): Garment {
  const m = shape.skeleton.marks;
  const h = shape.h;
  const hem = m.hipZ - (SKIRT_LENGTHS.skirt! + 0.45 * dials.length) * (m.hipZ - m.kneeZ);
  const waist = m.hipZ + 0.24 * m.T;
  const ease = 0.007 * h * (1 + 0.6 * dials.fit);
  const f = new ShapeField().add(
    loftOf(trunkFor(shape, hem, () => ease, 0.2, 0.05 * h * (1 + 0.6 * dials.fit))),
    0,
  );
  if (shape.belly) {
    const b = shape.belly;
    f.add(massOf({ ...b, radii: b.radii.map((r) => r + ease) as Vec3 }), 1.5 * b.k);
  }
  addTucked(f, over, waist, h);
  return {
    item: 'skirt',
    field: f,
    trunk: f,
    openings: [
      { g: (p) => waist - p[2], band: { height: 0.02 * h, stand: 0.0016 * h, trim: true } },
      { g: (p) => p[2] - hem, band: { height: 0.012 * h, stand: 0.0009 * h, trim: false } },
    ],
    grain: 1.1,
    bind: 'skirt',
    tuck: waist - 0.012 * h,
    hem,
    neckAt: () => [0, 0],
    measure: (p) => p[2],
  };
}

/** The cut of a top or a bottom, `over` what is worn under it, or null for other items. */
export function garmentOf(
  shape: BodyShape,
  item: ClothesItem,
  over: readonly Garment[] = [],
  dials: GarmentDials = { fit: 0, length: 0 },
): Garment | null {
  if (item === 'skirt') return skirt(shape, over, dials);
  const t = TOPS[item];
  if (t) return top(shape, item, t, over, dials);
  const b = BOTTOMS[item];
  return b ? bottom(shape, item, b, over, dials) : null;
}

/** How deep under a garment a place lies (m): negative when it does not cover it. */
export function coveredBy(g: Garment, p: Readonly<Vec3>): number {
  let d = Infinity;
  for (const o of g.openings) d = Math.min(d, (o.deep ?? o.g)(p));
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

/** The part of a top that stays outside the waistband of `g`; the sleeves, farther off than `reach`, are kept. */
function tuckedIn(s: Surface, g: Garment, tuck: number, reach: number): Surface {
  const inside = (v: number): boolean => {
    const [x, y, z] = [s.positions[v * 3], s.positions[v * 3 + 1], s.positions[v * 3 + 2]];
    return z < tuck && g.trunk.value(x, y, z) < reach;
  };
  return keepFaces(
    s,
    s.faces.flatMap((f, i) => (f.every(inside) ? [] : [i])),
  );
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

/** A pattern of two colours: rings (stripes), rings and bars across them (checks). `width` in metres. */
export interface PatternCut {
  kind: 'stripes' | 'checks' | 'dots';
  width: number;
}

/** Slots of a pattern's second colour and of the mixture where a check's bars cross. */
export const SECOND = 2;
export const MIXED = 3;

/** Cuts a garment's cloth along the lines of its pattern and gives the pieces their colours. */
function paint(s: Surface, g: Garment, pattern: PatternCut, onto: (p: Vec3) => Vec3): void {
  const w = pattern.width;
  const at = (v: number): Vec3 => [s.positions[v * 3], s.positions[v * 3 + 1], s.positions[v * 3 + 2]];
  const middle = (f: readonly number[]): Vec3 => {
    const c: Vec3 = [0, 0, 0];
    for (const v of f) at(v).forEach((x, k) => (c[k] += x / f.length));
    return c;
  };
  if (pattern.kind === 'dots') return;
  const cutAll = (of: (p: Readonly<Vec3>) => number) => {
    let [lo, hi] = [Infinity, -Infinity];
    for (let v = 0; v < s.positions.length / 3; v++) {
      const x = of(at(v));
      lo = Math.min(lo, x);
      hi = Math.max(hi, x);
    }
    for (let k = Math.ceil(lo / w); k * w < hi; k++) splitAlong(s, (p) => of(p) - k * w, onto);
  };
  const odd = (x: number) => (((Math.floor(x / w) % 2) + 2) % 2 === 1 ? 1 : 0);
  cutAll(g.measure);
  const bars = (p: Readonly<Vec3>) => p[0];
  if (pattern.kind === 'checks') cutAll(bars);
  s.materials = s.faces.map((f, i) => {
    if (s.materials[i] !== CLOTH) return s.materials[i];
    const p = middle(f);
    const a = odd(g.measure(p));
    if (pattern.kind === 'stripes') return a ? SECOND : CLOTH;
    const b = odd(bars(p));
    return a && b ? SECOND : a || b ? MIXED : CLOTH;
  });
}

/** Dots of the second colour, spread over the cloth, not nearer to its edges than they are wide. */
function addDots(s: Surface, g: Garment, d: Drape, width: number): void {
  const r = 0.3 * width;
  const at = (v: number): Vec3 => [s.positions[v * 3], s.positions[v * 3 + 1], s.positions[v * 3 + 2]];
  const grid = new Map<string, Vec3[]>();
  const key = (p: Readonly<Vec3>, i = 0, j = 0, k = 0) =>
    `${Math.floor(p[0] / width) + i},${Math.floor(p[1] / width) + j},${Math.floor(p[2] / width) + k}`;
  const cloth = new Set(s.faces.flatMap((f, i) => (s.materials[i] === CLOTH ? f : [])));
  for (const v of [...cloth].sort((a, b) => a - b)) {
    const p = at(v);
    if (g.openings.some((o) => o.g(p) < 2.2 * r)) continue;
    let free = true;
    for (let i = -1; i <= 1 && free; i++)
      for (let j = -1; j <= 1 && free; j++)
        for (let k = -1; k <= 1 && free; k++)
          for (const q of grid.get(key(p, i, j, k)) ?? [])
            if (Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]) < width) free = false;
    if (!free) continue;
    grid.set(key(p), [...(grid.get(key(p)) ?? []), p]);
    addDisc(s, d, p, r, SECOND, 0.0006);
  }
}

/** Leaves out what lies so deep in the head that an open mouth would show it; `kept` are the vertices that stay. */
export function outsideHead(shape: BodyShape, s: Surface): { surface: Surface; kept: number[] } {
  const skull = skullField(shape);
  const deep = Array.from(
    { length: s.positions.length / 3 },
    (_, v) =>
      skull.value(s.positions[v * 3], s.positions[v * 3 + 1], s.positions[v * 3 + 2]) <
      -0.02 * shape.skeleton.face.H,
  );
  const keep = s.faces.flatMap((f, i) => (f.every((v) => deep[v]) ? [] : [i]));
  const used = new Set(keep.flatMap((i) => s.faces[i]));
  return {
    surface: keepFaces(s, keep),
    kept: deep.flatMap((_, v) => (used.has(v) ? [v] : [])),
  };
}

/** Details without the pieces that lie for the most part under another garment. */
function uncovered(s: Surface, under: readonly Garment[], gap: number): Surface {
  if (!under.length) return s;
  const n = s.positions.length / 3;
  const piece = Array.from({ length: n }, (_, i) => i);
  const root = (i: number): number => {
    while (piece[i] !== i) i = piece[i] = piece[piece[i]];
    return i;
  };
  for (const f of s.faces) for (const v of f) piece[root(v)] = root(f[0]);
  const all = new Map<number, [number, number]>();
  for (let v = 0; v < n; v++) {
    const c = all.get(root(v)) ?? [0, 0];
    const [x, y, z] = [s.positions[v * 3], s.positions[v * 3 + 1], s.positions[v * 3 + 2]];
    const hidden = under.some(
      (g) => g.field.value(x, y, z) < gap && g.openings.every((o) => o.g([x, y, z]) > 0),
    );
    all.set(root(v), [c[0] + 1, c[1] + (hidden ? 1 : 0)]);
  }
  const shown = s.faces.flatMap((f, i) => {
    const [count, hidden] = all.get(root(f[0]))!;
    return hidden < 0.3 * count ? [i] : [];
  });
  return keepFaces(s, shown);
}

/** The surface of a garment in the modelling pose: cloth open at its openings, a band at each. */
export function garmentSurface(
  shape: BodyShape,
  g: Garment,
  cell: number,
  under: readonly Garment[],
  pattern: PatternCut | null = null,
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
  for (const o of under) if (o.tuck !== undefined) s = tuckedIn(s, o, o.tuck, 0.03 * shape.h);
  if (pattern) paint(s, g, pattern, onto);
  const thick = 0.0024 * shape.h;
  for (const { line, opening } of bands) {
    const gone = (u: Garment, p: Readonly<Vec3>): boolean =>
      coveredBy(u, p) > 0.03 * shape.h ||
      (u.tuck !== undefined && p[2] < u.tuck && u.trunk.value(p[0], p[1], p[2]) < 0.04 * shape.h);
    if (under.some((u) => line.every((p) => gone(u, p)))) continue;
    const { height: H, stand: b, trim, ribs } = opening.band!;
    const profile: [number, number][] = [
      [-H, -0.2 * b],
      [-0.93 * H, b],
      [-0.12 * H, b],
      [0.05 * H, (b - thick) / 2],
      [-0.12 * H, -thick],
      [-1.8 * H, -thick],
    ];
    const edge = evenLoop(line, 0.8 * cell).map(onto);
    if (ribs && edge.length % 2) edge.pop();
    addBand(s, edge, normal, { mat: trim ? TRIM : CLOTH, profile, ribs: ribs ? 0.45 : 0 }, onto);
  }
  const drape = new Drape(g.field, cell, g.trunk);
  if (pattern?.kind === 'dots') addDots(s, g, drape, pattern.width);
  if (g.details) {
    const sewn = surfaceOf([], []);
    g.details({ shape, garment: g, surface: sewn, drape });
    const bare = under.reduce(
      (x, o) => (o.tuck === undefined ? x : tuckedIn(x, o, o.tuck, 0.03 * shape.h)),
      sewn,
    );
    mergeSurface(s, outsideHead(shape, uncovered(bare, under, 0.004 * shape.h)).surface);
  }
  return s;
}
