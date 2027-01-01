import { axisAngle4, identity4 } from '../math/mat4';
import type { Mat4, Vec3 } from '../math/types';
import { transformPoint3 } from '../math/vec3';
import { SIDES, boneData, restMatrices, sideSign, type BoneSpec, type Side } from '../desk/characters/rig';
import { faceMeasures, type FaceMeasures } from './face-measures';
import type { LoftSection } from './field';
import type { ModelBody, Row } from './model-body';
import type { BodyLoft, BodyShape } from './shape';
import {
  MODEL_ARM_OUT,
  fingerBone,
  fingerJoints,
  handDirection,
  handPoint,
  type CharacterSkeleton,
  type HandFrame,
} from './skeleton';
import { resolveCharacter, type CharacterDesign } from './spec';

/*
 * The skeleton and the body of a figure that came from another program, built from what was measured of it
 * (model-body.ts) in the form the film's own characters have: whatever poses, walks, holds and looks reads
 * it like one of them.
 */

/** A person without clothes stands in for what only the film's own characters have. */
const designOf = (b: ModelBody): CharacterDesign => {
  const plain = resolveCharacter({ kind: b.kind, height: b.height });
  return { ...plain, clothes: [] };
};

/** The face's measures with its eyes, nose and mouth where the model has them. */
function faceOf(b: ModelBody, design: CharacterDesign): FaceMeasures {
  const f = faceMeasures(design, b.marks);
  const H = b.marks.headH;
  const pair = (p: Readonly<Vec3>): Record<Side, Vec3> => ({
    L: [p[0], p[1], p[2]],
    R: [-p[0], p[1], p[2]],
  });
  const jaw: Vec3 = b.face.jaw ? [0, b.face.jaw[1], b.face.jaw[2]] : [0, b.back.head, b.marks.chin + 0.3 * H];
  return {
    ...f,
    eye: pair(b.face.eye),
    eyeR: b.face.eyeR,
    lidR: 1.075 * b.face.eyeR,
    mouth: { ...f.mouth, z: b.face.mouth[2] },
    nose: [...b.face.nose],
    ear: pair(b.face.ear),
    jaw: { head: jaw, tail: [jaw[0], jaw[1] - 0.34 * H, jaw[2]] },
    ears: null,
  };
}

/** The film's skeleton as it lies in a model: the desk's bones in their order, the fingers, the face. */
export function modelSkeleton(b: ModelBody, design = designOf(b)): CharacterSkeleton {
  const { marks: m, back, height: h } = b;
  const face = faceOf(b, design);
  const bones: BoneSpec[] = [
    { name: 'root', parent: null, head: [0, 0, 0], tail: [0, 0.1 * h, 0] },
    { name: 'hips', parent: 'root', head: [0, 0, m.hipZ], tail: [0, 0, m.spineZ] },
  ];
  const trunk: [name: string, parent: string, y: number, from: number, to: number][] = [
    ['spine', 'hips', back.spine, m.spineZ, m.chestZ],
    ['chest', 'spine', back.chest, m.chestZ, m.neckBase],
    ['neck', 'chest', back.neck, m.neckBase, m.neckTop],
    ['head', 'neck', back.head, m.neckTop, h],
  ];
  for (const [name, parent, y, from, to] of trunk)
    bones.push({ name, parent, head: [0, y, from], tail: [0, y, to] });
  const both = (f: (S: Side, s: number) => BoneSpec) => bones.push(...SIDES.map((S) => f(S, sideSign(S))));
  const arm = (s: number, z: number): Vec3 => [s * m.shX, back.arm, z];
  const leg = (s: number, z: number): Vec3 => [s * m.hipX, 0, z];
  const [cx, cy, cz] = b.collar;
  both((S, s) => ({
    name: `shoulder.${S}`,
    parent: 'chest',
    head: [s * cx, cy, cz],
    tail: arm(s, m.shZ),
    zAxis: [0, 0, 1],
  }));
  const limb = (
    name: string,
    parent: string,
    from: (s: number) => Vec3,
    to: (s: number) => Vec3,
    connect = true,
  ) =>
    both((S, s) => ({
      name: `${name}.${S}`,
      parent: parent === 'hips' ? parent : `${parent}.${S}`,
      head: from(s),
      tail: to(s),
      connect,
    }));
  limb(
    'upper_arm',
    'shoulder',
    (s) => arm(s, m.shZ),
    (s) => arm(s, m.elbowZ),
  );
  limb(
    'forearm',
    'upper_arm',
    (s) => arm(s, m.elbowZ),
    (s) => arm(s, m.wristZ),
  );
  limb(
    'hand',
    'forearm',
    (s) => arm(s, m.wristZ),
    (s) => arm(s, m.tipZ),
  );
  limb(
    'thigh',
    'hips',
    (s) => leg(s, m.hipZ),
    (s) => leg(s, m.kneeZ),
    false,
  );
  limb(
    'shin',
    'thigh',
    (s) => leg(s, m.kneeZ),
    (s) => leg(s, m.ankleZ),
  );
  const ball = (s: number): Vec3 => [s * m.hipX, m.ballY, 0.26 * m.ankleZ];
  limb('foot', 'shin', (s) => leg(s, m.ankleZ), ball);
  limb('toe', 'foot', ball, (s) => [s * m.hipX, m.toeY, 0.22 * m.ankleZ]);

  const hands = {} as Record<Side, HandFrame>;
  const model = new Map<string, Mat4>();
  for (const S of SIDES) {
    const s = sideSign(S);
    const hand: HandFrame = {
      side: S,
      origin: arm(s, m.wristZ),
      length: m.wristZ - m.tipZ,
      along: [0, 0, -1],
      across: [0, -1, 0],
      palm: [-s, 0, 0],
    };
    hands[S] = hand;
    for (const plan of b.fingers) {
      const rest = fingerJoints(plan, 'rest');
      for (let i = 0; i < 3; i++)
        bones.push({
          name: fingerBone(plan.finger, (i + 1) as 1 | 2 | 3, S),
          parent: i ? fingerBone(plan.finger, i as 1 | 2, S) : `hand.${S}`,
          head: handPoint(hand, rest.points[i]),
          tail: handPoint(hand, rest.points[i + 1]),
          connect: i > 0,
          zAxis: handDirection(hand, rest.towards[i]),
        });
    }
  }
  const down: Vec3 = [0, 0, -1];
  const extra: BoneSpec[] = [];
  for (const S of SIDES) {
    const head = face.eye[S];
    const tail = (k: number): Vec3 => [head[0], head[1] - k * face.eyeR, head[2]];
    extra.push(
      { name: `gaze.${S}`, parent: 'head', head, tail: tail(1.6), zAxis: down },
      { name: `eye.${S}`, parent: `gaze.${S}`, head, tail: tail(1.3), zAxis: down },
    );
  }
  extra.push({ name: 'jaw', parent: 'head', head: face.jaw.head, tail: face.jaw.tail, zAxis: down });
  const breathZ = m.chestZ + 0.55 * (m.neckBase - m.chestZ);
  extra.push({
    name: 'breath',
    parent: 'chest',
    head: [0, back.chest, breathZ],
    tail: [0, back.chest - 0.06 * h, breathZ],
    zAxis: [0, 0, 1],
  });
  for (const x of [...bones, ...extra]) model.set(x.name, identity4());
  const rest = new Map([...restMatrices(boneData([...bones, ...extra]))].map(([n, r]) => [n, r.matrix]));
  return {
    marks: m,
    face,
    bones,
    extra,
    helpers: [],
    fingers: b.fingers,
    chains: [],
    hands,
    rest,
    model,
  };
}

const sections = (rows: readonly Row[]): LoftSection[] => rows.map(([t, w, f, b]) => ({ t, w, f, b }));
const FRONT: Vec3 = [0, -1, 0];

/** The body of a model in the pose the film measures bodies in: the arms half-way out, the legs under it. */
export function modelShape(b: ModelBody): BodyShape {
  const design = designOf(b);
  const skeleton = modelSkeleton(b, design);
  const { marks: m, back, height: h } = b;
  const out = {} as Record<Side, Mat4>;
  for (const S of SIDES) {
    const joint: Vec3 = [sideSign(S) * m.shX, back.arm, m.shZ];
    const turn = axisAngle4([0, 1, 0], -sideSign(S) * MODEL_ARM_OUT);
    const q = transformPoint3(turn, joint);
    for (let c = 0; c < 3; c++) turn[12 + c] = joint[c] - q[c];
    out[S] = turn;
  }
  const side = (f: (S: Side, s: number) => BodyLoft): Record<Side, BodyLoft> => ({
    L: f('L', 1),
    R: f('R', -1),
  });
  const H = m.headH;
  const near = b.neck[0];
  return {
    design,
    skeleton,
    h,
    torso: {
      axis: { from: [0, 0, m.hipZ - 0.05 * h], to: [0, 0, m.neckBase + 0.012 * h], front: FRONT },
      sections: sections(b.torso),
      cap: [0.03 * h, 0.012 * h],
    },
    neck: {
      axis: { from: [0, back.neck, m.neckBase], to: [0, back.head, m.neckTop + 0.02 * h], front: FRONT },
      sections: sections(b.neck),
      cap: [0.02 * h, 0.02 * h],
    },
    slope: side((_S, s) => ({
      axis: {
        from: [0, back.neck, m.neckBase + 0.004 * h],
        to: [s * m.shX * 0.86, back.arm, m.shZ + 0.004 * h],
        front: FRONT,
      },
      sections: [
        { t: 0, w: 0.8 * near[1], f: 0.8 * near[2], b: 0.8 * near[3] },
        { t: 1, w: 0.85 * b.arm[0][1], f: 0.9 * b.arm[0][2], b: 0.9 * b.arm[0][3] },
      ],
      cap: [0.02 * h, 0.022 * h],
    })),
    arm: side((S, s) => ({
      axis: {
        from: [s * m.shX, back.arm, m.shZ],
        to: transformPoint3(out[S], [s * m.shX, back.arm, m.wristZ]),
        front: FRONT,
      },
      sections: sections(b.arm),
      cap: [0.03 * h, 0.01 * h],
    })),
    leg: side((_S, s) => ({
      axis: { from: [s * m.hipX, 0, m.hipZ], to: [s * m.hipX, 0, m.ankleZ], front: FRONT },
      sections: sections(b.leg),
      cap: [0.045 * h, 0.012 * h],
    })),
    belly: null,
    bust: [],
    skull: [
      {
        center: [0, back.head - 0.02 * H, m.chin + 0.58 * H],
        radii: [0.4 * H, 0.44 * H, 0.42 * H],
        k: 0.05 * H,
      },
      {
        center: [0, back.head - 0.1 * H, m.chin + 0.3 * H],
        radii: [0.3 * H, 0.32 * H, 0.3 * H],
        k: 0.12 * H,
      },
    ],
    seam: { arm: 0.03 * h, leg: 0.026 * h, neck: 0.024 * h },
  };
}
