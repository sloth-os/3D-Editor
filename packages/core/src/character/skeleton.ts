import type { Mat4, Vec3 } from '../math/types';
import { axisAngle4, identity4, invert4, multiply4 } from '../math/mat4';
import { cross3, dot3, normalize3, transformPoint3 } from '../math/vec3';
import { humanoidBones, type HumanoidMarks } from '../desk/characters/mannequin';
import {
  SIDES,
  boneData,
  restMatrices,
  sideSign,
  vadd,
  vscale,
  type BoneSpec,
  type Side,
} from '../desk/characters/rig';
import { faceMeasures, type FaceMeasures } from './face-measures';
import type { CharacterDesign } from './spec';
import { chainSpecs, swingChains, type SwingChain } from './chains';

/*
 * The bones of a film character. The desk's 22 come first, with their names, order, directions and
 * rolls, so that everything the desk does with a mannequin it does with a character. Fingers follow:
 * at rest they hang in a relaxed curl, so a pose that says nothing about them looks natural. Last
 * come the helpers: bones no pose touches, which turn half as far as the joint they sit in and keep
 * the skin round there.
 *
 * The meshes are modelled in another pose than the rest: arms 45° out, legs slightly apart, fingers
 * straight and spread, so that a surface never runs from one limb to the next. `model` takes each
 * bone from the rest to that pose.
 */

export const FINGERS = ['thumb', 'index', 'middle', 'ring', 'pinky'] as const;
export type Finger = (typeof FINGERS)[number];

/** A joint kept round by a helper bone that takes half of its turn. */
export interface HelperBone {
  name: string;
  /** The bone whose rotation it follows half-way. */
  follows: string;
}

/** Where one finger lies in the hand's own measures (hand length = 1). */
export interface FingerPlan {
  finger: Finger;
  /** Its knuckle: along the hand from the wrist, across towards the thumb's side, towards the palm. */
  base: Vec3;
  /** Lengths of its three bones. */
  lengths: Vec3;
  /** Radius at the knuckle and at the tip. */
  radius: [number, number];
  /** Straight in the modelling pose: along, across, towards the palm. */
  model: Vec3;
  /** Relaxed at rest: its direction, and how far each joint bends (degrees). */
  rest: Vec3;
  curl: Vec3;
  /** The way it curls (made square to the bone); the others curl towards the palm. */
  towards: Vec3;
}

/** The frame of a hand hanging straight down, in character space. */
export interface HandFrame {
  side: Side;
  /** The wrist. */
  origin: Vec3;
  length: number;
  /** Along the fingers, towards the thumb's side, out of the palm. */
  along: Vec3;
  across: Vec3;
  palm: Vec3;
}

export interface CharacterSkeleton {
  marks: HumanoidMarks;
  face: FaceMeasures;
  /** The bones the desk's poses move: the desk's 22, then the fingers. */
  bones: BoneSpec[];
  /** Bones only the armature has: the joint helpers and the bones of the face. */
  extra: BoneSpec[];
  helpers: HelperBone[];
  fingers: FingerPlan[];
  /** What swings: hair, scarves, skirts of coats. */
  chains: SwingChain[];
  hands: Record<Side, HandFrame>;
  /** Rest matrices (character space) of every bone. */
  rest: Map<string, Mat4>;
  /** From the rest to the modelling pose, per bone (character space). */
  model: Map<string, Mat4>;
}

const DEG = Math.PI / 180;
/** How far the arms and the legs are turned out in the modelling pose. */
export const MODEL_ARM_OUT = 45 * DEG;
export const MODEL_LEG_OUT = 6 * DEG;

const fan = (deg: number, palm = 0): Vec3 => normalize3([Math.cos(deg * DEG), Math.sin(deg * DEG), palm]);
const PALMWARD: Vec3 = [0, 0, 1];

export const FIVE: readonly FingerPlan[] = [
  {
    finger: 'thumb',
    base: [0.12, 0.105, 0.045],
    lengths: [0.2, 0.165, 0.14],
    radius: [0.07, 0.056],
    model: normalize3([0.66, 0.7, 0.2]),
    rest: normalize3([0.86, 0.42, 0.28]),
    curl: [0, 10, 14],
    towards: normalize3([0, -0.62, 0.78]),
  },
  {
    finger: 'index',
    base: [0.475, 0.15, 0],
    lengths: [0.2, 0.135, 0.105],
    radius: [0.055, 0.047],
    model: fan(25),
    rest: fan(3),
    curl: [10, 20, 12],
    towards: PALMWARD,
  },
  {
    finger: 'middle',
    base: [0.5, 0.05, 0],
    lengths: [0.22, 0.15, 0.11],
    radius: [0.056, 0.048],
    model: fan(8),
    rest: fan(0.5),
    curl: [13, 23, 14],
    towards: PALMWARD,
  },
  {
    finger: 'ring',
    base: [0.48, -0.052, 0],
    lengths: [0.205, 0.14, 0.105],
    radius: [0.054, 0.046],
    model: fan(-9),
    rest: fan(-2.5),
    curl: [16, 26, 15],
    towards: PALMWARD,
  },
  {
    finger: 'pinky',
    base: [0.435, -0.148, 0],
    lengths: [0.165, 0.11, 0.09],
    radius: [0.049, 0.042],
    model: fan(-27),
    rest: fan(-6),
    curl: [20, 28, 16],
    towards: PALMWARD,
  },
];

/** The cartoon hand: three thicker fingers and a thumb. */
const FOUR: readonly FingerPlan[] = [
  { ...FIVE[0], radius: [0.078, 0.064] },
  { ...FIVE[1], base: [0.475, 0.135, 0], radius: [0.07, 0.06] },
  { ...FIVE[2], base: [0.495, -0.003, 0], model: fan(2), rest: fan(-1), radius: [0.071, 0.06] },
  {
    ...FIVE[4],
    base: [0.45, -0.14, 0],
    lengths: [0.185, 0.125, 0.1],
    model: fan(-24),
    rest: fan(-5),
    radius: [0.066, 0.056],
  },
];

/** A paw that can hold things: the cartoon hand with short round fingers. */
const PAW: readonly FingerPlan[] = FOUR.map((f) => ({
  ...f,
  lengths: f.lengths.map((x) => 0.8 * x) as [number, number, number],
  radius: f.radius.map((r) => 1.16 * r) as [number, number],
}));

/** A direction of the hand's frame in character space. */
export function handDirection(h: HandFrame, d: Readonly<Vec3>): Vec3 {
  return [0, 1, 2].map((k) => h.along[k] * d[0] + h.across[k] * d[1] + h.palm[k] * d[2]) as Vec3;
}

/** A point of the hand's frame (in hand lengths) in character space. */
export function handPoint(h: HandFrame, p: Readonly<Vec3>): Vec3 {
  return vadd(h.origin, vscale(handDirection(h, p), h.length));
}

/** The three joints and the tip of a finger, and the way each bone curls, in hand lengths. */
export function fingerJoints(
  plan: FingerPlan,
  pose: 'model' | 'rest',
): { points: [Vec3, Vec3, Vec3, Vec3]; dirs: [Vec3, Vec3, Vec3]; towards: [Vec3, Vec3, Vec3] } {
  const d0 = plan[pose];
  const lean = dot3(plan.towards, d0);
  const n0 = normalize3([0, 1, 2].map((k) => plan.towards[k] - d0[k] * lean) as Vec3);
  const points: Vec3[] = [plan.base];
  const dirs: Vec3[] = [];
  const towards: Vec3[] = [];
  let bend = 0;
  for (let i = 0; i < 3; i++) {
    if (pose === 'rest') bend += plan.curl[i] * DEG;
    const [c, s] = [Math.cos(bend), Math.sin(bend)];
    const d = [0, 1, 2].map((k) => d0[k] * c + n0[k] * s) as Vec3;
    dirs.push(d);
    towards.push([0, 1, 2].map((k) => n0[k] * c - d0[k] * s) as Vec3);
    points.push(vadd(points[i], vscale(d, plan.lengths[i])));
  }
  return {
    points: points as [Vec3, Vec3, Vec3, Vec3],
    dirs: dirs as [Vec3, Vec3, Vec3],
    towards: towards as [Vec3, Vec3, Vec3],
  };
}

/** The name of a finger's bone: 'index.2.L'. */
export const fingerBone = (finger: Finger, joint: 1 | 2 | 3, side: Side): string =>
  `${finger}.${joint}.${side}`;

function turnAbout(axis: Readonly<Vec3>, angle: number, p: Readonly<Vec3>): Mat4 {
  const m = axisAngle4(axis, angle);
  const q = transformPoint3(m, p);
  m[12] = p[0] - q[0];
  m[13] = p[1] - q[1];
  m[14] = p[2] - q[2];
  return m;
}

/** A bone's rest matrix from its joint, its direction and its local Z. */
function frameOf(head: Readonly<Vec3>, dir: Readonly<Vec3>, z: Readonly<Vec3>): Mat4 {
  const y = normalize3(dir);
  const x = normalize3(cross3(y, z));
  const zz = cross3(x, y);
  return [x[0], x[1], x[2], 0, y[0], y[1], y[2], 0, zz[0], zz[1], zz[2], 0, head[0], head[1], head[2], 1];
}

/**
 * The bones of the face. `gaze` turns an eye to what is looked at, its child `eye` carries the eyeball
 * and the small moves of its own; turning about +X an eye looks down, the upper lid and the jaw close
 * and open. Half-way between the head and the upper lid a helper keeps the lid's skin off the eyeball.
 */
function faceBones(f: FaceMeasures, extra: BoneSpec[], helpers: HelperBone[]): void {
  const down: Vec3 = [0, 0, -1];
  for (const S of SIDES) {
    const head = f.eye[S];
    const tail = (k: number): Vec3 => [head[0], head[1] - k * f.eyeR, head[2]];
    extra.push(
      { name: `gaze.${S}`, parent: 'head', head, tail: tail(1.6), zAxis: down },
      { name: `eye.${S}`, parent: `gaze.${S}`, head, tail: tail(1.3), zAxis: down },
      { name: `lid_upper.${S}`, parent: 'head', head, tail: tail(1.1), zAxis: down },
      { name: `lid_lower.${S}`, parent: 'head', head, tail: tail(1.05), zAxis: down },
      { name: `lid_mid.${S}`, parent: 'head', head, tail: tail(0.8), zAxis: down },
    );
    helpers.push({ name: `lid_mid.${S}`, follows: `lid_upper.${S}` });
  }
  extra.push({ name: 'jaw', parent: 'head', head: f.jaw.head, tail: f.jaw.tail, zAxis: down });
  if (f.ears)
    for (const S of SIDES)
      extra.push({
        name: `ear.${S}`,
        parent: 'head',
        head: f.ears.root[S],
        tail: f.ears.tip[S],
        zAxis: [0, 1, 0],
      });
}

/** The bones of a character, their rest and the pose its meshes are modelled in. */
export function characterSkeleton(design: CharacterDesign): CharacterSkeleton {
  const { bones: desk, marks } = humanoidBones(design.layout, design.height);
  const bones: BoneSpec[] = [...desk];
  const extra: BoneSpec[] = [];
  const helpers: HelperBone[] = [];
  const model = new Map<string, Mat4>();
  for (const b of desk) model.set(b.name, identity4());
  const spec = new Map(desk.map((b) => [b.name, b]));
  const fingers = (design.species !== 'person' ? PAW : design.build.fingers === 3 ? FOUR : FIVE).map((f) => ({
    ...f,
  }));
  const hands = {} as Record<Side, HandFrame>;

  for (const S of SIDES) {
    const s = sideSign(S);
    // the arm swings out about the shoulder joint, the leg about the hip joint
    const armOut = turnAbout([0, 1, 0], -s * MODEL_ARM_OUT, spec.get(`upper_arm.${S}`)!.head);
    const legOut = turnAbout([0, 1, 0], -s * MODEL_LEG_OUT, spec.get(`thigh.${S}`)!.head);
    for (const b of ['upper_arm', 'forearm', 'hand']) model.set(`${b}.${S}`, armOut);
    for (const b of ['thigh', 'shin', 'foot', 'toe']) model.set(`${b}.${S}`, legOut);

    const wrist = spec.get(`hand.${S}`)!;
    const hand: HandFrame = {
      side: S,
      origin: wrist.head,
      length: marks.wristZ - marks.tipZ,
      along: [0, 0, -1],
      across: [0, -1, 0],
      palm: [-s, 0, 0],
    };
    hands[S] = hand;
    for (const plan of fingers) {
      const rest = fingerJoints(plan, 'rest');
      const straight = fingerJoints(plan, 'model');
      for (let i = 0; i < 3; i++) {
        const name = fingerBone(plan.finger, (i + 1) as 1 | 2 | 3, S);
        const head = handPoint(hand, rest.points[i]);
        const z = handDirection(hand, rest.towards[i]);
        bones.push({
          name,
          parent: i ? fingerBone(plan.finger, i as 1 | 2, S) : `hand.${S}`,
          head,
          tail: handPoint(hand, rest.points[i + 1]),
          connect: i > 0,
          zAxis: z,
        });
        const from = frameOf(head, handDirection(hand, rest.dirs[i]), z);
        const to = frameOf(
          handPoint(hand, straight.points[i]),
          handDirection(hand, straight.dirs[i]),
          handDirection(hand, straight.towards[i]),
        );
        model.set(name, multiply4(armOut, multiply4(to, invert4(from))));
      }
    }

    // helpers: short bones in the direction of the bone they follow, at its joint
    const helper = (name: string, parent: string, follows: string, out: Vec3, angle: number) => {
      const f = spec.get(follows)!;
      const d = vscale([f.tail[0] - f.head[0], f.tail[1] - f.head[1], f.tail[2] - f.head[2]], 0.25);
      extra.push({ name, parent, head: [...f.head] as Vec3, tail: vadd(f.head, d) });
      helpers.push({ name, follows });
      const carried = model.get(parent)!;
      model.set(name, multiply4(turnAbout(out, angle, transformPoint3(carried, f.head)), carried));
    };
    helper(`deltoid.${S}`, `shoulder.${S}`, `upper_arm.${S}`, [0, 1, 0], (-s * MODEL_ARM_OUT) / 2);
    helper(`elbow.${S}`, `upper_arm.${S}`, `forearm.${S}`, [0, 1, 0], 0);
    helper(`buttock.${S}`, 'hips', `thigh.${S}`, [0, 1, 0], (-s * MODEL_LEG_OUT) / 2);
    helper(`knee.${S}`, `thigh.${S}`, `shin.${S}`, [0, 1, 0], 0);
  }
  const face = faceMeasures(design, marks);
  faceBones(face, extra, helpers);
  // lifts the front of the chest for a breath, and nothing that hangs on the chest
  const breathZ = marks.chestZ + 0.55 * (marks.neckBase - marks.chestZ);
  extra.push({
    name: 'breath',
    parent: 'chest',
    head: [0, 0, breathZ],
    tail: [0, -0.06 * design.height, breathZ],
    zAxis: [0, 0, 1],
  });
  for (const b of extra) if (!model.has(b.name)) model.set(b.name, model.get('head')!);
  const chains = swingChains(design, marks, face);
  for (const b of chainSpecs(chains)) {
    extra.push(b);
    model.set(b.name, model.get(b.parent!)!);
  }
  const rest = new Map<string, Mat4>();
  for (const [name, r] of restMatrices(boneData([...bones, ...extra]))) rest.set(name, r.matrix);
  return { marks, face, bones, extra, helpers, fingers, chains, hands, rest, model };
}
