import { FILM_CHARACTER_PROP } from '../desk/props';
import type { Vec3 } from '../math/types';
import {
  MAT_BODY,
  SIDES,
  ellipsoid,
  frameAlong,
  loft,
  sideSign,
  v,
  type Blueprint,
  type GroundProbe,
  type PartSpec,
  type Section,
} from '../desk/characters/rig';
import { bodyArms } from './arms';
import { earsOver } from './creature';
import { footReach } from './foot';
import { graspOf } from './grasp';
import { poseHands } from './hand-shape';
import { readModelRecord } from './model-record';
import { modelShape } from './model-shape';
import { bodyShape, type BodyLoft, type BodyShape } from './shape';
import { sectionAt } from './field';
import { readCharacterSpec, resolveCharacter } from './spec';

/*
 * What the desk needs to know of a film character: the bones its poses move, a coarse copy of the body
 * by bone (what touches the ground, what a pointing arm must clear, how much room it takes) and the
 * points it measures. The character's own meshes are not needed for it, so the desk's operators stay as
 * quick with characters as they are with mannequins.
 */

/** A piece of a body loft from t0 to t1 as a closed solid between two points at rest. */
function piece(
  l: BodyLoft,
  t0: number,
  t1: number,
  from: Vec3,
  to: Vec3,
  cap: [number, number],
): PartSpec['build'] {
  const at = (t: number): Omit<Section, 't'> => {
    const s = l.sections;
    let i = 0;
    while (i + 2 < s.length && s[i + 1].t < t) i++;
    const k = Math.min(1, Math.max(0, (t - s[i].t) / Math.max(1e-6, s[i + 1].t - s[i].t)));
    const mix = (a: number, b: number) => a + (b - a) * k;
    const w = mix(s[i].w, s[i + 1].w);
    const f = mix(s[i].f, s[i + 1].f);
    const b = mix(s[i].b, s[i + 1].b);
    return { rx: w, rz: (f + b) / 2, oz: (b - f) / 2 };
  };
  const len = Math.hypot(to[0] - from[0], to[1] - from[1], to[2] - from[2]);
  // the frame's x across, its z towards the back for a bone that hangs down, the front for one that stands
  const frame = frameAlong(from, to, [1, 0, 0]);
  const back = frame.z[1] > 0 ? 1 : -1;
  const n = 5;
  const secs: Section[] = [{ t: -cap[0], rx: 0, rz: 0, oz: back * (at(t0).oz ?? 0) }];
  const ring = (t: number, k: number, place: number): Section => {
    const s = at(t);
    return { t: place, rx: s.rx * k, rz: s.rz * k, oz: back * (s.oz ?? 0) };
  };
  if (cap[0] > 0) secs.push(ring(t0, 0.75, -0.66 * cap[0]));
  for (let i = 0; i <= n; i++) secs.push(ring(t0 + ((t1 - t0) * i) / n, 1, (len * i) / n));
  if (cap[1] > 0) secs.push(ring(t1, 0.75, len + 0.66 * cap[1]));
  secs.push({ t: len + cap[1], rx: 0, rz: 0, oz: back * (at(t1).oz ?? 0) });
  return (b) => loft(b, frame, secs, 12, MAT_BODY);
}

/** The blueprint of a character with these measures. */
export function characterBlueprint(shape: BodyShape): Blueprint {
  const { skeleton: sk, h } = shape;
  const m = sk.marks;
  const { torso, arm, leg, neck } = shape;
  const z0 = torso.axis.from[2];
  const z1 = torso.axis.to[2];
  const t = (z: number) => (z - z0) / (z1 - z0);
  const trunk = (a: number, b: number, cap: [number, number]) =>
    piece(torso, t(a), t(b), v(0, 0, a), v(0, 0, b), cap);
  const headR = m.headH / 2;
  const parts: PartSpec[] = [
    { bone: 'hips', build: trunk(z0, m.spineZ, [torso.cap[0], 0]) },
    { bone: 'spine', build: trunk(m.spineZ, m.chestZ, [0, 0]) },
    { bone: 'chest', build: trunk(m.chestZ, z1, [0, torso.cap[1]]) },
    { bone: 'neck', build: piece(neck, 0, 1, v(0, 0, m.neckBase), v(0, 0, m.neckTop), [0, 0]) },
    {
      bone: 'head',
      build: (b) =>
        ellipsoid(b, v(0, 0, m.chin + headR), v(0.4 * m.headH, 0.44 * m.headH, headR), MAT_BODY, 2),
    },
  ];
  const probes: GroundProbe[] = [];
  const upper = (m.shZ - m.elbowZ) / (m.shZ - m.wristZ);
  const over = (m.hipZ - m.kneeZ) / (m.hipZ - m.ankleZ);
  for (const S of SIDES) {
    const x = sideSign(S);
    const ax = x * m.shX;
    const ay = sk.bones.find((b) => b.name === `upper_arm.${S}`)!.head[1];
    const lx = x * m.hipX;
    const handL = m.wristZ - m.tipZ;
    const footW = 0.032 * h;
    parts.push(
      {
        bone: `upper_arm.${S}`,
        build: piece(arm[S], 0, upper, v(ax, ay, m.shZ), v(ax, ay, m.elbowZ), [arm[S].cap[0], 0.012 * h]),
      },
      {
        bone: `forearm.${S}`,
        build: piece(arm[S], upper, 1, v(ax, ay, m.elbowZ), v(ax, ay, m.wristZ), [0.012 * h, 0]),
      },
      {
        bone: `hand.${S}`,
        build: (b) =>
          ellipsoid(
            b,
            v(ax, ay - 0.02 * handL, m.wristZ - 0.32 * handL),
            v(0.1 * handL, 0.25 * handL, 0.36 * handL),
            MAT_BODY,
            1,
          ),
      },
      {
        bone: `thigh.${S}`,
        build: piece(leg[S], 0, over, v(lx, 0, m.hipZ), v(lx, 0, m.kneeZ), [0.6 * leg[S].cap[0], 0.016 * h]),
      },
      {
        bone: `shin.${S}`,
        build: piece(leg[S], over, 1, v(lx, 0, m.kneeZ), v(lx, 0, m.ankleZ), [0.016 * h, 0]),
      },
      {
        bone: `foot.${S}`,
        build: (b) =>
          loft(
            b,
            frameAlong(v(lx, m.heelY, 0), v(lx, m.ballY, 0)),
            [
              { t: 0, rx: 0, rz: 0, oz: -0.5 * m.ankleZ },
              { t: 0.01 * h, rx: 0.8 * footW, rz: 0.5 * m.ankleZ, oz: -0.5 * m.ankleZ },
              { t: 0.5 * (m.heelY - m.ballY), rx: footW, rz: 0.5 * m.ankleZ, oz: -0.5 * m.ankleZ },
              { t: m.heelY - m.ballY, rx: 1.1 * footW, rz: 0.36 * m.ankleZ, oz: -0.36 * m.ankleZ },
              { t: m.heelY - m.ballY + 0.004 * h, rx: 0, rz: 0, oz: -0.36 * m.ankleZ },
            ],
            10,
            MAT_BODY,
          ),
      },
      {
        bone: `toe.${S}`,
        build: (b) =>
          loft(
            b,
            frameAlong(v(lx, m.ballY, 0), v(lx, m.toeY, 0)),
            [
              { t: 0, rx: 0, rz: 0, oz: -0.3 * m.ankleZ },
              { t: 0.002 * h, rx: 1.1 * footW, rz: 0.32 * m.ankleZ, oz: -0.32 * m.ankleZ },
              { t: 0.7 * (m.ballY - m.toeY), rx: 0.95 * footW, rz: 0.3 * m.ankleZ, oz: -0.3 * m.ankleZ },
              { t: m.ballY - m.toeY, rx: 0, rz: 0, oz: -0.25 * m.ankleZ },
            ],
            10,
            MAT_BODY,
          ),
      },
    );
    for (const f of sk.fingers)
      for (const i of [1, 2, 3]) {
        const bone = sk.bones.find((b) => b.name === `${f.finger}.${i}.${S}`)!;
        const r = (f.radius[0] + (f.radius[1] - f.radius[0]) * ((i - 0.5) / 3)) * handL;
        const mid = v(
          (bone.head[0] + bone.tail[0]) / 2,
          (bone.head[1] + bone.tail[1]) / 2,
          (bone.head[2] + bone.tail[2]) / 2,
        );
        const along = 0.5 * Math.abs(bone.head[2] - bone.tail[2]) + 0.6 * r;
        parts.push({ bone: bone.name, build: (b) => ellipsoid(b, mid, v(r, r, along), MAT_BODY, 1) });
      }
    const reach = footReach(shape, S);
    probes.push(
      { bone: `foot.${S}`, point: v(lx, reach.heel[1] - 0.008 * h, 0), radius: 0 },
      { bone: `foot.${S}`, point: v(lx, reach.heel[1], 0.4 * m.ankleZ), radius: 0 },
      { bone: `foot.${S}`, point: v(lx, m.ballY, 0), radius: 0 },
      { bone: `toe.${S}`, point: v(lx, reach.toe[1] + 0.008 * h, 0), radius: 0 },
      { bone: `toe.${S}`, point: v(lx, reach.toe[1], 0.3 * m.ankleZ), radius: 0 },
    );
  }
  const face = sk.face;
  const clear = hangingArms(shape);
  const arms = bodyArms(shape);
  return {
    family: 'humanoid',
    height: h,
    bones: sk.bones,
    parts,
    probes,
    head: {
      nose: face.nose,
      eyeL: v(face.eye.L[0], face.eye.L[1] - face.eyeR, face.eye.L[2]),
      eyeR: v(face.eye.R[0], face.eye.R[1] - face.eyeR, face.eye.R[2]),
      earL: face.ear.L,
      earR: face.ear.R,
      top: v(0, 0, h + earsOver(shape)),
    },
    chest: v(0, 0, m.hipZ + 0.66 * m.T),
    points: {},
    accent: false,
    ownBones: true,
    grasp: (S, palm, finger) => graspOf(sk, S, palm, finger),
    fit(pose, rot) {
      poseHands(sk, pose, rot);
      for (const S of SIDES) {
        const arm = rot[`upper_arm.${S}`];
        if (!arm) continue;
        // an arm that swings well to the front or the back passes the hips
        const swing = Math.abs(arm[0]);
        const k = Math.min(1, Math.max(0, (1.1 - swing) / 0.5));
        const out = sideSign(S) * -arm[2];
        if (out < clear * k) rot[`upper_arm.${S}`] = [arm[0], arm[1], -sideSign(S) * clear * k];
      }
      arms(pose, rot);
    },
  };
}

/** How far out (radians) a hanging arm must turn for it and the hand to clear the trunk, the seat and what is worn. */
function hangingArms(shape: BodyShape): number {
  const m = shape.skeleton.marks;
  const h = shape.h;
  const cloth = 0.014 * h;
  const { from, to } = shape.torso.axis;
  let most = 0;
  for (let i = 0; i <= 24; i++) {
    const z = m.tipZ + ((m.shZ - 0.12 * h - m.tipZ) * i) / 24;
    const trunk = z > from[2] ? sectionAt(shape.torso.sections, (z - from[2]) / (to[2] - from[2])).w : 0;
    const thigh =
      z < m.hipZ + 0.03 * h
        ? m.hipX +
          sectionAt(shape.leg.L.sections, Math.min(1, Math.max(0, (m.hipZ - z) / (m.hipZ - m.ankleZ)))).w
        : 0;
    const down = (m.shZ - z) / (m.shZ - m.wristZ);
    // below the wrist the back of the hand and the curl of the fingers
    const arm = down < 1 ? sectionAt(shape.arm.L.sections, down).w : 0.012 * h;
    const over = Math.max(trunk, thigh) + cloth + arm - m.shX;
    if (over > 0) most = Math.max(most, Math.atan2(over, m.shZ - z));
  }
  return Math.min(0.6, most);
}

/** What a reader of stored characters makes of one, kept for those read last. */
function kept<T>(read: (film: string) => T | null): (film: string) => T | null {
  const known = new Map<string, T | null>();
  return (film) => {
    let x = known.get(film);
    if (x === undefined) {
      x = read(film);
      if (known.size > 64) known.clear();
      known.set(film, x);
    }
    return x;
  };
}

/** What a stored film character that came from another program says of itself; null for those of the film's making. */
export const filmModel = kept((film) => readModelRecord(film));

/**
 * The body of a stored film character, whether the film made it from a spec or it came from another program; null
 * when it cannot be read.
 */
export const filmShape = kept((film): BodyShape | null => {
  const spec = readCharacterSpec({ [FILM_CHARACTER_PROP]: film });
  if (spec) return bodyShape(resolveCharacter(spec));
  const model = filmModel(film);
  if (!model) return null;
  const shape = modelShape(model.body);
  const { skeleton } = shape;
  return { ...shape, skeleton: { ...skeleton, face: { ...skeleton.face, only: new Set(model.face) } } };
});

/** The blueprint of a stored film character, or null when it cannot be read. */
export const filmBlueprint = kept((film): Blueprint | null => {
  const shape = filmShape(film);
  return shape && characterBlueprint(shape);
});
