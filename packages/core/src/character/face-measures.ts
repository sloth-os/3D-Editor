import type { Vec3 } from '../math/types';
import type { HumanoidMarks } from '../desk/characters/mannequin';
import { sideSign, type Side } from '../desk/characters/rig';
import { earLine } from './creature';
import { formOf, type SpeciesForm } from './species';
import type { CharacterDesign, FaceShapeName, NoseName } from './spec';

/*
 * The measures of a face in metres, at rest in character space: +Z up, the face towards −Y, its left
 * at +X. The skull's field, the mesh round eyes and mouth, the bones of the eyes and the jaw and the
 * expressions all read them, so that every feature stays in its place whatever the dials say.
 */

const DEG = Math.PI / 180;

/** The opening of the lids round an eyeball, as angles about its middle. */
export interface LidOpening {
  /** Azimuth of the corners. */
  corner: number;
  /** Elevation of the lids' edges in the middle, relaxed. */
  upper: number;
  lower: number;
  /** Elevation of the outer corner over the inner one, halved. */
  tilt: number;
  /** Elevation of the line on which the closed lids meet. */
  closed: number;
}

export interface FaceMeasures {
  H: number;
  chin: number;
  /** Middle of each eyeball and its radius. */
  eye: Record<Side, Vec3>;
  eyeR: number;
  /** Radius of the ball the lids lie on. */
  lidR: number;
  lids: LidOpening;
  /** Angle of the iris' and the pupil's edge about the middle of the eyeball. */
  iris: number;
  pupil: number;
  mouth: {
    z: number;
    /** Half its width, and the heights of the lips over and under the line between them. */
    half: number;
    upper: number;
    lower: number;
    /** How far the lips stand out. */
    full: number;
    /** Height of the corners over the middle. */
    curve: number;
  };
  nose: Vec3;
  noseK: number;
  ear: Record<Side, Vec3>;
  earK: number;
  /** Height of the middle of the brows over the middle of the eyes. */
  brow: number;
  jaw: { head: Vec3; tail: Vec3 };
  /** Ears that act, of a creature: where they are rooted and which way they point. */
  ears: { root: Record<Side, Vec3>; tip: Record<Side, Vec3>; hang: boolean } | null;
  /** The channels this face has where it has not all of them: a figure from another program. */
  only?: ReadonlySet<string>;
}

/** Said with the channels of a face whose eyes turn by bones of their own, so that they can look at things. */
export const EYES_TURN = 'gaze';

/** What a shape of the face changes: jaw, chin, cheeks, width of the forehead, length of the lower face. */
interface FaceForm {
  jaw: number;
  chin: number;
  cheeks: number;
  crown: number;
  long: number;
  jowl: number;
}

export const FACE_FORMS: Readonly<Record<FaceShapeName, FaceForm>> = {
  oval: { jaw: 0, chin: 0, cheeks: 0, crown: 0, long: 0, jowl: 0 },
  round: { jaw: 0.1, chin: -0.35, cheeks: 0.6, crown: 0.2, long: -0.4, jowl: 0 },
  square: { jaw: 0.5, chin: 0.45, cheeks: -0.1, crown: 0, long: 0.1, jowl: 0 },
  heart: { jaw: -0.55, chin: -0.15, cheeks: 0.25, crown: 0.25, long: 0, jowl: 0 },
  long: { jaw: -0.2, chin: 0.5, cheeks: -0.5, crown: -0.5, long: 0.8, jowl: 0 },
  jowly: { jaw: 0.35, chin: 0, cheeks: 0.2, crown: -0.2, long: 0.1, jowl: 0.8 },
};

/** The form of a design's face: its shape with the dials on top. */
export function faceForm(design: CharacterDesign): FaceForm {
  const f = FACE_FORMS[design.face.shape];
  const fat = design.build.weight;
  return {
    ...f,
    jaw: f.jaw + 0.6 * design.face.jaw + 0.25 * Math.max(0, fat),
    chin: f.chin + 0.7 * design.face.chin,
    cheeks: f.cheeks + 0.7 * design.face.cheeks + 0.5 * fat,
    jowl: f.jowl + 0.5 * Math.max(0, fat),
  };
}

/** How far a nose stands out and how low its tip sits, in head heights. */
const NOSE_TIPS: Readonly<Record<NoseName, { out: number; z: number }>> = {
  button: { out: 0.068, z: 0.292 },
  snub: { out: 0.082, z: 0.295 },
  round: { out: 0.1, z: 0.286 },
  straight: { out: 0.104, z: 0.28 },
  long: { out: 0.128, z: 0.265 },
  broad: { out: 0.088, z: 0.284 },
  hooked: { out: 0.124, z: 0.262 },
};

export function faceMeasures(design: CharacterDesign, marks: HumanoidMarks): FaceMeasures {
  const { headH: H, chin } = marks;
  const { face, eyes } = design;
  const child = design.kind === 'child' || design.kind === 'toddler';
  const form = faceForm(design);
  const eyeR = 0.136 * H * (1 + 0.15 * eyes.size);
  const x = (0.172 + 0.014 * eyes.spacing + 0.012 * eyes.size) * H;
  const z = chin + ((child ? 0.415 : 0.445) + 0.012 * form.long) * H;
  const eyeY = -0.268 * H;
  const both = <T>(f: (s: 1 | -1) => T) => ({ L: f(sideSign('L') as 1), R: f(sideSign('R') as -1) });
  const tip = NOSE_TIPS[face.nose];
  const noseK = 1 + 0.3 * face.nose_size;
  const creature = formOf(design.species);
  if (creature) return creatureMeasures(creature, design, H, chin);
  const half = 0.142 * H * (1 + 0.2 * face.mouth) * (child ? 0.94 : 1);
  return {
    H,
    chin,
    eye: both((s): Vec3 => [s * x, eyeY, z]),
    eyeR,
    lidR: 1.075 * eyeR,
    lids: {
      corner: 60 * DEG,
      upper: (28 - 9 * eyes.lids) * DEG,
      lower: (-37 + 5 * Math.max(0, eyes.lids)) * DEG,
      tilt: 4.5 * eyes.tilt * DEG,
      closed: -20 * DEG,
    },
    iris: 39 * DEG,
    pupil: 18.5 * DEG,
    mouth: {
      z: chin + (child ? 0.16 : 0.162) * H,
      half,
      upper: (0.018 + 0.017 * face.lips) * H,
      lower: (0.024 + 0.021 * face.lips) * H,
      full: (0.01 + 0.012 * face.lips) * H,
      curve: 0.018 * H,
    },
    nose: [0, (-0.402 - tip.out * noseK) * H, chin + (tip.z + (child ? 0.012 : 0)) * H],
    noseK,
    ear: both((s): Vec3 => [s * 0.388 * H, 0.035 * H, chin + 0.42 * H]),
    earK: 1 + 0.22 * face.ears,
    brow: (0.212 + 0.02 * eyes.size) * H,
    jaw: { head: [0, 0.0 * H, chin + 0.3 * H], tail: [0, -0.34 * H, chin + 0.3 * H] },
    ears: null,
  };
}

/** The measures of a creature's face: the same places on another skull. */
function creatureMeasures(form: SpeciesForm, design: CharacterDesign, H: number, chin: number): FaceMeasures {
  const { face, eyes } = design;
  const f = form.head;
  const both = <T>(g: (s: 1 | -1) => T) => ({ L: g(1), R: g(-1) });
  const eyeR = f.eye.r * H * (1 + 0.15 * eyes.size);
  const ear = form.ear;
  const line = ear && both((s) => earLine(ear, s > 0 ? 'L' : 'R', H, chin, 1 + 0.3 * face.ears).points);
  return {
    H,
    chin,
    eye: both((s): Vec3 => [
      s * (f.eye.x + 0.014 * eyes.spacing) * H,
      (f.eye.y ?? -0.268) * H,
      chin + f.eye.z * H,
    ]),
    eyeR,
    lidR: 1.075 * eyeR,
    lids: {
      corner: 60 * DEG,
      upper: (30 - 9 * eyes.lids) * DEG,
      lower: (-38 + 5 * Math.max(0, eyes.lids)) * DEG,
      tilt: 7 * eyes.tilt * DEG,
      closed: -20 * DEG,
    },
    // more iris than a person's: an animal shows little white
    iris: 44 * DEG,
    pupil: 23 * DEG,
    mouth: {
      z: chin + f.mouth.z * H,
      half: f.mouth.half * H * (1 + 0.2 * face.mouth),
      upper: (0.014 + 0.017 * face.lips) * H,
      lower: (0.018 + 0.021 * face.lips) * H,
      full: (0.008 + 0.012 * face.lips) * H,
      curve: f.mouth.curve * H,
    },
    nose: [0, -f.muzzle.out * H, chin + (f.nose?.z ?? f.muzzle.z + 0.6 * f.muzzle.tall) * H],
    noseK: 1 + 0.3 * face.nose_size,
    ear: both((s): Vec3 => [s * f.skull * H, 0.035 * H, chin + 0.45 * H]),
    earK: 1 + 0.22 * face.ears,
    brow: (f.brow + 0.02 * eyes.size) * H,
    jaw: { head: [0, 0.0 * H, chin + 0.28 * H], tail: [0, -0.34 * H, chin + 0.28 * H] },
    ears: line && {
      root: { L: line.L[0], R: line.R[0] },
      tip: { L: line.L[2], R: line.R[2] },
      hang: ear!.kind === 'hanging',
    },
  };
}

/** Azimuth and elevation (about an eyeball, seen from the front, outwards positive) of the lids' edge at angle `psi`. */
export function lidEdge(l: LidOpening, psi: number, open = 1): [number, number] {
  const c = Math.cos(psi);
  const s = Math.sin(psi);
  const base = l.tilt * c;
  // the upper lid peaks a little towards the nose, the lower one sags towards the temple
  const peak = s > 0 ? -0.12 : 0.14;
  const side = Math.abs(s) ** (s > 0 ? 0.8 : 0.95) * (1 + peak * c * Math.abs(s));
  const e = s > 0 ? l.upper : -l.lower;
  return [l.corner * c, base + (s >= 0 ? 1 : -1) * e * side * open];
}

/** An angle about the eyeball's X axis: that of a place at azimuth `a` and elevation `e`. */
const aboutX = (a: number, e: number): number => Math.atan2(Math.sin(e), Math.cos(a) * Math.cos(e));

/**
 * How far the lids' edge at angle `psi` turns about the eyeball's X axis until the eye is shut (upper lid
 * positive, downwards): the lids meet on a curve that hangs between the corners, which stay in place.
 */
export function lidTurn(l: LidOpening, psi: number): number {
  const c = Math.cos(psi);
  const shut = aboutX(l.corner * c, l.tilt * c) + l.closed * Math.max(0, 1 - c * c) ** 0.75;
  return aboutX(...lidEdge(l, psi)) - shut;
}

/** A place on a ball about an eye: `a` outwards (away from the nose), `e` up. */
export function onEyeball(c: Readonly<Vec3>, side: Side, a: number, e: number, r: number): Vec3 {
  const s = sideSign(side);
  return [
    c[0] + s * r * Math.sin(a) * Math.cos(e),
    c[1] - r * Math.cos(a) * Math.cos(e),
    c[2] + r * Math.sin(e),
  ];
}

export { DEG as FACE_DEG };
