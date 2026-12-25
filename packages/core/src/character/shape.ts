import type { Vec3 } from '../math/types';
import { transformPoint3 } from '../math/vec3';
import { SIDES, sideSign, type Side } from '../desk/characters/rig';
import { ShapeField, ellipsoidShape, loftShape, type LoftAxis, type LoftSection } from './field';
import { characterSkeleton, type CharacterSkeleton } from './skeleton';
import { faceForm } from './face-measures';
import { creatureSkull } from './creature';
import { formOf } from './species';
import type { CharacterDesign } from './spec';

/*
 * The measures of a character's body in the modelling pose: sections along the torso, the neck, the
 * arms and the legs. Its skin is the surface of the field they make together; its clothes are made
 * from the same sections with room added, so whatever the build, they fit.
 */

/** One limb or trunk of the body: a loft with its ends rounded over `cap` metres. */
export interface BodyLoft {
  axis: LoftAxis;
  sections: LoftSection[];
  cap: [number, number];
}

/** A soft mass on the body. */
export interface BodyMass {
  center: Vec3;
  radii: Vec3;
  /** Width of its seam (m). */
  k: number;
}

export interface BodyShape {
  design: CharacterDesign;
  skeleton: CharacterSkeleton;
  h: number;
  torso: BodyLoft;
  neck: BodyLoft;
  /** The slope from the neck to the shoulder. */
  slope: Record<Side, BodyLoft>;
  arm: Record<Side, BodyLoft>;
  leg: Record<Side, BodyLoft>;
  belly: BodyMass | null;
  bust: BodyMass[];
  /** The skull and the cheeks; ears, nose and all that is fine come with the head (head.ts). */
  skull: BodyMass[];
  /** Seams between the limbs and the trunk (m). */
  seam: { arm: number; leg: number; neck: number };
}

/** A section given by its height over the ground instead of its place along the axis. */
type Slice = Omit<LoftSection, 't'> & { z: number };

/** Half-widths and reaches of an adult's trunk, in heights: at the seat, the hips … the neck. */
const TRUNK: Record<
  'seat' | 'hip' | 'belt' | 'waist' | 'ribs' | 'chest' | 'shoulder' | 'neck',
  Omit<Slice, 'z'>
> = {
  seat: { w: 0.066, f: 0.042, b: 0.056 },
  hip: { w: 0.086, f: 0.053, b: 0.069 },
  belt: { w: 0.083, f: 0.054, b: 0.061 },
  waist: { w: 0.07, f: 0.051, b: 0.048 },
  ribs: { w: 0.077, f: 0.057, b: 0.054 },
  chest: { w: 0.084, f: 0.06, b: 0.061 },
  shoulder: { w: 0.072, f: 0.044, b: 0.058 },
  neck: { w: 0.036, f: 0.032, b: 0.04 },
};

/** The measures of the body a design describes. */
export function bodyShape(design: CharacterDesign): BodyShape {
  const skeleton = characterSkeleton(design);
  const m = skeleton.marks;
  const h = design.height;
  const b = design.build;
  const child = design.kind === 'child' || design.kind === 'toddler';
  const toddler = design.kind === 'toddler';
  const fat = Math.max(0, b.weight);
  const thin = Math.max(0, -b.weight);
  const wide = 1 + 0.2 * fat - 0.1 * thin;
  const deep = 1 + 0.3 * fat - 0.1 * thin;
  const strong = b.muscle;

  // ---- trunk
  const slice = (z: number, s: Omit<Slice, 'z'>, kw: number, kf = kw, kb = kw): Slice =>
    ({ z, w: s.w * h * kw, f: s.f * h * kf, b: s.b * h * kb, z0: 0 }) as Slice;
  const { hipZ, neckBase, T, shZ } = m;
  const hipW = (1 + 0.12 * b.hips) * wide * (toddler ? 1.1 : 1);
  const waistW =
    (1 + 0.14 * b.waist + (child ? 0.12 : 0) + (toddler ? 0.12 : 0)) * (1 + 0.32 * fat - 0.1 * thin);
  const waistF = (1 + 0.12 * b.waist + (child ? 0.08 : 0)) * (1 + 0.45 * fat - 0.1 * thin);
  const chestW = wide * (1 + 0.1 * strong + 0.06 * b.shoulders);
  const chestF = deep * (1 + 0.12 * strong);
  const slices: Slice[] = [
    slice(hipZ - 0.05 * h, TRUNK.seat, hipW, deep, deep * (1 + 0.1 * b.hips)),
    slice(hipZ - 0.004 * h, TRUNK.hip, hipW, deep, deep * (1 + 0.1 * b.hips)),
    slice(hipZ + 0.18 * T, TRUNK.belt, (hipW + waistW) / 2, waistF, deep),
    slice(hipZ + 0.38 * T, TRUNK.waist, waistW, waistF, (waistF + deep) / 2),
    slice(hipZ + 0.58 * T, TRUNK.ribs, (waistW + 2 * chestW) / 3, (waistF + chestF) / 2, chestF),
    slice(hipZ + 0.78 * T, TRUNK.chest, chestW, chestF, chestF),
    slice(shZ + 0.004 * h, TRUNK.shoulder, chestW, chestF, chestF),
    slice(neckBase + 0.012 * h, TRUNK.neck, 1 + 0.2 * strong + 0.15 * fat),
  ];
  const z0 = slices[0].z;
  const z1 = slices[slices.length - 1].z;
  const torso: BodyLoft = {
    axis: { from: [0, 0, z0], to: [0, 0, z1], front: [0, -1, 0] },
    sections: slices.map(({ z, ...s }) => ({ ...s, t: (z - z0) / (z1 - z0) })),
    cap: [0.03 * h, 0.012 * h],
  };

  // ---- neck, up into the skull
  const neckR = (child ? 0.0265 : 0.0285) * h * (1 + 0.24 * strong + 0.18 * fat - 0.06 * thin);
  const [neckK, throat] = formOf(design.species)?.neck ?? [1, 1];
  const neckTop = m.chin + 0.3 * m.headH;
  const neck: BodyLoft = {
    axis: { from: [0, 0.006 * h, neckBase - 0.02 * h], to: [0, 0.002 * h, neckTop], front: [0, -1, 0] },
    sections: [
      { t: 0, w: neckK * neckR * 1.12, f: neckK * neckR * 1.02, b: neckK * neckR * 1.16 },
      { t: 0.35, w: neckK * neckR, f: neckK * neckR, b: neckK * neckR * 1.04 },
      { t: 1, w: neckK * throat * neckR * 1.02, f: neckK * throat * neckR, b: neckK * throat * neckR * 1.06 },
    ],
    cap: [0.02 * h, 0.02 * h],
  };

  const slope = {} as Record<Side, BodyLoft>;
  const arm = {} as Record<Side, BodyLoft>;
  const leg = {} as Record<Side, BodyLoft>;
  const limb = 1 + 0.2 * fat - 0.16 * thin + (toddler ? 0.12 : 0);
  const armR = limb * (child ? 0.96 : 1);
  const legR = 1 + 0.2 * fat - 0.15 * thin + 0.08 * strong + (toddler ? 0.1 : 0);
  for (const S of SIDES) {
    const s = sideSign(S);
    const at = (bone: string, p: Vec3): Vec3 => transformPoint3(skeleton.model.get(bone)!, p);
    const shoulder: Vec3 = [s * m.shX, 0, m.shZ];
    const wrist = at(`hand.${S}`, [s * m.shX, 0, m.wristZ]);
    const up = 1 + 0.24 * strong;
    const elbow = (m.shZ - m.elbowZ) / (m.shZ - m.wristZ);
    const round = (t: number, w: number, f = w, back = f): LoftSection => ({
      t,
      w: w * h * armR,
      f: f * h * armR,
      b: back * h * armR,
    });
    arm[S] = {
      // the thin side of the wrist lies across the palm: the front runs towards the thumb
      axis: { from: shoulder, to: wrist, front: [0, -1, 0] },
      sections: [
        round(0, 0.0275 * up, 0.029 * up),
        round(0.16, 0.0285 * up, 0.03 * up),
        round(0.36, 0.0245 * (1 + 0.28 * strong), 0.0262 * (1 + 0.28 * strong)),
        round(elbow, 0.0202 * (1 + 0.12 * strong), 0.0206 * (1 + 0.12 * strong)),
        round(elbow + 0.15, 0.0202 * (1 + 0.24 * strong), 0.0222 * (1 + 0.24 * strong)),
        round(0.86, 0.0142 * (1 + 0.1 * strong), 0.0174 * (1 + 0.1 * strong)),
        round(1, 0.0118, 0.0152),
      ],
      cap: [0.03 * h * armR, 0.01 * h],
    };
    slope[S] = {
      axis: {
        from: [0, 0.01 * h, neckBase + 0.004 * h],
        to: [s * m.shX * 0.86, 0.004 * h, m.shZ + 0.006 * h],
        front: [0, -1, 0],
      },
      sections: [
        { t: 0, w: 0.026 * h * (1 + 0.35 * strong + 0.2 * fat), f: 0.028 * h, b: 0.032 * h },
        { t: 1, w: 0.024 * h * (1 + 0.25 * strong + 0.1 * fat), f: 0.026 * h, b: 0.028 * h },
      ],
      cap: [0.02 * h, 0.022 * h],
    };
    const hip: Vec3 = [s * m.hipX, 0, m.hipZ];
    const ankle = at(`shin.${S}`, [s * m.hipX, 0, m.ankleZ]);
    const knee = (m.hipZ - m.kneeZ) / (m.hipZ - m.ankleZ);
    const seat = (1 + 0.08 * b.hips) * legR;
    const L = (t: number, w: number, f: number, back: number, kr = legR): LoftSection => ({
      t,
      w: w * h * kr,
      f: f * h * kr,
      b: back * h * kr,
    });
    leg[S] = {
      axis: { from: hip, to: ankle, front: [0, -1, 0] },
      sections: [
        L(0, 0.046, 0.048, 0.054, seat),
        L(0.14, 0.0485, 0.051, 0.053, seat),
        L(0.32, 0.043, 0.0455, 0.045),
        L(knee - 0.02, 0.0322, 0.0345, 0.0315),
        L(knee + 0.06, 0.0305, 0.032, 0.032),
        L(0.7, 0.0312, 0.028, 0.0375),
        L(0.88, 0.0232, 0.0225, 0.0265),
        L(1, 0.0212, 0.022, 0.0245),
      ],
      cap: [0.045 * h * legR, 0.012 * h],
    };
  }

  // ---- soft masses
  const chestSection = slices[5];
  const round = Math.max(b.belly, 0.75 * fat);
  const belly: BodyMass | null =
    round > 0.02
      ? {
          center: [0, -slices[3].f * 0.35, hipZ + 0.3 * T],
          radii: [
            slices[3].w * (0.92 + 0.1 * round),
            slices[3].f * 0.65 + 0.062 * h * round,
            0.3 * T * (0.9 + 0.25 * round),
          ],
          k: 0.05 * h,
        }
      : null;
  const bust: BodyMass[] =
    b.bust > 0.02
      ? SIDES.map((S) => ({
          center: [sideSign(S) * 0.036 * h, -chestSection.f * 0.72, hipZ + 0.7 * T] as Vec3,
          radii: [
            (0.03 + 0.012 * b.bust) * h,
            (0.022 + 0.026 * b.bust) * h,
            (0.032 + 0.014 * b.bust) * h,
          ] as Vec3,
          k: 0.028 * h,
        }))
      : [];
  const skull = skullOf(design, m.headH, m.chin, child);
  return {
    design,
    skeleton,
    h,
    torso,
    neck,
    slope,
    arm,
    leg,
    belly,
    bust,
    skull,
    seam: { arm: 0.03 * h, leg: 0.026 * h, neck: 0.024 * h },
  };
}

/** The skull, the face, the chin, then cheeks, jaw and brow in pairs: the head without its features. */
function skullOf(design: CharacterDesign, H: number, chin: number, child: boolean): BodyMass[] {
  const creature = formOf(design.species);
  if (creature) return creatureSkull(creature, H, chin, design.build.weight);
  const f = faceForm(design);
  const thin = Math.max(0, -design.build.weight);
  const at = (x: number, y: number, z: number): Vec3 => [x * H, y * H, chin + z * H];
  const size = (x: number, y: number, z: number): Vec3 => [x * H, y * H, z * H];
  const wide = 1 + 0.05 * f.cheeks - 0.04 * thin + (child ? 0.03 : 0);
  const low = 0.012 * f.long;
  const out: BodyMass[] = [
    { center: at(0, 0.03, 0.6), radii: size(0.4 + 0.016 * f.crown, 0.43, 0.4), k: 0.05 * H },
    { center: at(0, -0.09, 0.335 - low), radii: size(0.33 * wide, 0.325, 0.3), k: 0.16 * H },
    {
      center: at(0, -0.278 - 0.018 * f.chin, 0.115 - low),
      radii: size(0.125 + 0.03 * f.jaw, 0.11 + 0.012 * f.chin, 0.105 + 0.012 * f.chin),
      k: 0.11 * H,
    },
    // under the lips, round the teeth
    { center: at(0, -0.25, 0.185), radii: size(0.17, 0.148, 0.11), k: 0.09 * H },
  ];
  for (const s of [1, -1]) {
    out.push({
      center: at(s * (0.205 + 0.01 * f.cheeks), -0.235, 0.275),
      radii: size(0.115 + 0.022 * f.cheeks, 0.12 + 0.014 * f.cheeks, 0.095 + 0.016 * f.cheeks),
      k: 0.09 * H,
    });
    const jaw = Math.max(-0.5, f.jaw);
    out.push({
      center: at(s * (0.15 + 0.05 * jaw), -0.1, 0.155 - 0.02 * f.jowl),
      radii: size(0.085 + 0.02 * jaw + 0.03 * f.jowl, 0.14, 0.09 + 0.018 * jaw + 0.012 * f.jowl),
      k: 0.1 * H,
    });
    // the bone the brow lies on
    out.push({
      center: at(s * 0.15, -0.27, 0.665),
      radii: size(0.17, 0.125, 0.075),
      k: 0.1 * H,
    });
  }
  return out;
}

export const loftOf = (l: BodyLoft) => loftShape(l.axis, l.sections, l.cap);
export const massOf = (m: BodyMass) => ellipsoidShape(m.center, m.radii);

/** Height of the seam between the body and the head: low on the neck, under most collars (m). */
export function neckSeam(shape: BodyShape): number {
  const { neckBase, chin } = shape.skeleton.marks;
  return neckBase + Math.min(0.012 * shape.h, 0.4 * (chin - neckBase));
}

/** The skull with its jaw and cheeks. */
export function skullField(shape: BodyShape): ShapeField {
  const f = new ShapeField();
  for (const m of shape.skull) f.add(massOf(m), m.k);
  return f;
}

/**
 * The seam as a surface: positive on the head's side of it. Outside the neck it climbs, so that broad
 * shoulders under a short neck stay with the body.
 */
export function pastNeck(shape: BodyShape): (p: Readonly<Vec3>) => number {
  const seam = neckSeam(shape);
  const r = 1.1 * shape.neck.sections[0].w;
  const neck = new ShapeField();
  for (const S of SIDES) neck.add(loftOf(shape.slope[S]), shape.seam.neck);
  neck.add(loftOf(shape.neck), shape.seam.neck);
  const skull = skullField(shape);
  // a jaw that hangs beside the neck, lower than the seam, is the head's
  return (p) =>
    Math.max(
      p[2] - seam - 0.6 * Math.max(0, Math.abs(p[0]) - r),
      p[2] > seam - 0.1 * shape.h ? neck.value(p[0], p[1], p[2]) - skull.value(p[0], p[1], p[2]) : -Infinity,
    );
}

/** The skin's field in the modelling pose, without hands and feet, the head only roughly. */
export function bodyField(shape: BodyShape): ShapeField {
  const f = new ShapeField();
  f.add(loftOf(shape.torso), 0);
  if (shape.belly) f.add(massOf(shape.belly), shape.belly.k);
  for (const m of shape.bust) f.add(massOf(m), m.k);
  for (const S of SIDES) f.add(loftOf(shape.slope[S]), shape.seam.neck);
  f.add(loftOf(shape.neck), shape.seam.neck);
  for (const S of SIDES) f.add(loftOf(shape.arm[S]), shape.seam.arm);
  for (const S of SIDES) f.add(loftOf(shape.leg[S]), shape.seam.leg);
  for (const m of shape.skull) f.add(massOf(m), m.k);
  return f;
}
