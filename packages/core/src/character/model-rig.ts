import { rotationBetween } from '../armature/bone-math';
import { slotsOf, type RigBone, type Slot } from '../clips/mocap/slots';
import { SIDES, sideSign, vadd, vlen, vscale, vsub, type Side } from '../desk/characters/rig';
import { axisAngle4, identity4, multiply4, translation4 } from '../math/mat4';
import type { Mat4, Vec3 } from '../math/types';
import { cross3, dot3, normalize3, transformDirection3, transformPoint3 } from '../math/vec3';
import { FINGERS, fingerBone, type Finger } from './skeleton';

/*
 * A figure that was modelled and rigged in another program, as the film's own skeleton takes it over. It is
 * turned to stand on the ground at the origin and look along −Y; its joints give the heights and lengths of
 * a skeleton with the film's bones, which stands straight with its arms hanging down; and for every bone
 * there is the rigid transform that takes what hangs on it from the pose it was modelled in to that one.
 */

/** A bone of the model, as its meshes are bound to it. */
export interface ModelBone extends RigBone {
  /** Local Z of its frame. */
  z: Vec3;
}

/** A mesh of the model with the weights of its bones by name. */
export interface ModelSkin {
  positions: Float64Array;
  groups: ReadonlyMap<string, Float32Array>;
}

export interface ModelRig {
  bones: Map<string, ModelBone>;
  slots: Map<Slot, string>;
  skins: ModelSkin[];
}

/** What a figure needs to become one of the film: the others are made up between these. */
export const MODEL_NEEDS: readonly Slot[] = [
  'hips',
  'head',
  ...SIDES.flatMap((S) => ['upper_arm', 'forearm', 'hand', 'thigh', 'shin', 'foot'].map((b) => `${b}.${S}`)),
];

const AXES: readonly Vec3[] = [
  [1, 0, 0],
  [-1, 0, 0],
  [0, 1, 0],
  [0, -1, 0],
  [0, 0, 1],
  [0, 0, -1],
];
const nearest = (d: Readonly<Vec3>): Vec3 => AXES.reduce((a, b) => (dot3(b, d) > dot3(a, d) ? b : a));
const DOWN: Vec3 = [0, 0, -1];
const mid = (a: Readonly<Vec3>, b: Readonly<Vec3>): Vec3 => vscale(vadd(a, b), 0.5);
const over = (p: Readonly<Vec3>): Vec3 => [-p[0], p[1], p[2]];
const clamp = (x: number, a: number, b: number) => Math.min(b, Math.max(a, x));

/** The bones of a model by what they are, those named by hand first. */
export const modelSlots = (bones: readonly RigBone[], given: Readonly<Record<string, string>> = {}) =>
  slotsOf(bones, given);

/** The model through a transform that only turns, moves and scales evenly. */
function carried(rig: ModelRig, m: Mat4): ModelRig {
  const bones = new Map<string, ModelBone>();
  for (const [name, b] of rig.bones)
    bones.set(name, {
      ...b,
      head: transformPoint3(m, b.head),
      tail: transformPoint3(m, b.tail),
      z: normalize3(transformDirection3(m, b.z)),
    });
  const skins = rig.skins.map((s) => {
    const p = new Float64Array(s.positions.length);
    for (let i = 0; i < p.length; i += 3) {
      const q = transformPoint3(m, [s.positions[i], s.positions[i + 1], s.positions[i + 2]]);
      p[i] = q[0];
      p[i + 1] = q[1];
      p[i + 2] = q[2];
    }
    return { ...s, positions: p };
  });
  return { ...rig, bones, skins };
}

/** The rotation that stands a model upright and turns its face to −Y. */
function upright(at: (slot: Slot) => Vec3): Mat4 {
  const up = nearest(vsub(at('head'), at('hips')));
  const across = vsub(at('thigh.L'), at('thigh.R'));
  const flat = normalize3(vsub(across, vscale(up, dot3(across, up))));
  // models stand along the axes of their file: a hip that is a little askew turns nobody
  const axis = nearest(flat);
  const left = dot3(axis, flat) > Math.cos(0.21) ? axis : flat;
  const back = cross3(up, left);
  return [...[0, 1, 2].flatMap((c) => [left[c], back[c], up[c], 0]), ...[0, 0, 0, 1]] as unknown as Mat4;
}

const scaled = (k: number): Mat4 => [k, 0, 0, 0, 0, k, 0, 0, 0, 0, k, 0, 0, 0, 0, 1];

/** The lowest point of the soles: of what hangs on the feet, else of everything. */
function floorOf(rig: ModelRig, feet: ReadonlySet<string>): number {
  let low = Infinity;
  let any = Infinity;
  for (const s of rig.skins) {
    const groups = [...s.groups].filter(([name]) => feet.has(name)).map(([, w]) => w);
    for (let v = 0; v < s.positions.length / 3; v++) {
      const z = s.positions[3 * v + 2];
      any = Math.min(any, z);
      if (z < low && groups.reduce((a, w) => a + w[v], 0) > 0.5) low = z;
    }
  }
  if (Number.isFinite(low)) return low;
  const soles = Math.min(
    ...[...feet].map((n) => Math.min(rig.bones.get(n)!.head[2], rig.bones.get(n)!.tail[2])),
  );
  return Math.min(any, soles);
}

/** `name` and every bone under it. */
export function under(bones: ReadonlyMap<string, RigBone>, name: string): Set<string> {
  const out = new Set([name]);
  for (let more = true; more;) {
    more = false;
    for (const b of bones.values())
      if (b.parent && out.has(b.parent) && !out.has(b.name)) {
        out.add(b.name);
        more = true;
      }
  }
  return out;
}

/** Stands a model at the origin: hips over it, soles on the ground, face to −Y. `k` scales it. */
export function standModel(rig: ModelRig, k = 1): { rig: ModelRig; matrix: Mat4 } {
  const at = (r: ModelRig) => (slot: Slot) => r.bones.get(r.slots.get(slot)!)!.head;
  const turn = multiply4(scaled(k), upright(at(rig)));
  const stood = carried(rig, turn);
  const hip = mid(at(stood)('thigh.L'), at(stood)('thigh.R'));
  const feet = new Set(SIDES.flatMap((S) => [...under(rig.bones, rig.slots.get(`foot.${S}`)!)]));
  const move = translation4([-hip[0], -hip[1], -floorOf(stood, feet)]);
  return { rig: carried(stood, move), matrix: multiply4(move, turn) };
}

// ------------------------------------------------------------------ the joints of the film's skeleton

/** Where the joints of the film's skeleton lie in a model that stands straight (m, character space). */
export interface ModelJoints {
  hipZ: number;
  spineZ: number;
  chestZ: number;
  neckZ: number;
  headZ: number;
  shZ: number;
  elbowZ: number;
  wristZ: number;
  kneeZ: number;
  ankleZ: number;
  shX: number;
  hipX: number;
  /** How far behind the hip joints each of them lies. */
  back: { spine: number; chest: number; neck: number; head: number; arm: number };
  /** The joint of the left collar bone. */
  collar: Vec3;
  /** Length of a hand, and of its fingers' parts where the model has them. */
  hand: number;
}

/** Which bones of the back a model has: both, one that is low or high on it, or none. */
type Back = 'BOTH' | 'LOW' | 'HIGH' | 'NONE';

export interface ModelLayout {
  joints: ModelJoints;
  trunk: Back;
  /** For each of the film's bones the transform from the model's pose to the straight one. */
  bind: Map<string, Mat4>;
  /** Directions of a hand in the model's pose: along the fingers, to the thumb's side, out of the palm. */
  hands: Record<Side, { wrist: Vec3; along: Vec3; across: Vec3; palm: Vec3 }>;
}

const placed = (turn: Readonly<Mat4>, from: Readonly<Vec3>, to: Readonly<Vec3>): Mat4 => {
  const q = transformPoint3(turn, from);
  return multiply4(translation4(vsub(to, q)), turn as Mat4);
};

/** How long the last part of a finger is: to the farthest point that hangs on it, along it. */
function tipOf(rig: ModelRig, bone: string, parent: Readonly<Vec3>): Vec3 {
  const b = rig.bones.get(bone)!;
  const d = normalize3(vlen(vsub(b.tail, b.head)) > 1e-5 ? vsub(b.tail, b.head) : vsub(b.head, parent));
  const names = under(rig.bones, bone);
  let far = 0;
  for (const s of rig.skins) {
    const ws = [...s.groups].filter(([n]) => names.has(n)).map(([, w]) => w);
    if (!ws.length) continue;
    for (let v = 0; v < s.positions.length / 3; v++) {
      if (ws.reduce((a, w) => a + w[v], 0) < 0.5) continue;
      const p: Vec3 = [s.positions[3 * v], s.positions[3 * v + 1], s.positions[3 * v + 2]];
      far = Math.max(far, dot3(vsub(p, b.head), d));
    }
  }
  return vadd(b.head, vscale(d, far > 0 ? far : vlen(vsub(b.tail, b.head))));
}

/** The joints of a finger and its tip in the model's pose; null without the finger. */
export function fingerPoints(rig: ModelRig, finger: Finger, S: Side): Vec3[] | null {
  const names = ([1, 2, 3] as const)
    .map((i) => rig.slots.get(fingerBone(finger, i, S)))
    .filter((n) => n !== undefined);
  if (!names.length) return null;
  const points = names.map((n) => rig.bones.get(n)!.head);
  const wrist = rig.bones.get(rig.slots.get(`hand.${S}`)!)!.head;
  return [...points, tipOf(rig, names[names.length - 1], points[points.length - 2] ?? wrist)];
}

const chainLength = (p: readonly Vec3[]): number =>
  p.slice(1).reduce((a, q, i) => a + vlen(vsub(q, p[i])), 0);

/** The frame of a hand in the model's pose, from the roots of its fingers; null where it has too few. */
function handOf(rig: ModelRig, S: Side): { along: Vec3; across: Vec3 } | null {
  const root = (f: Finger) => fingerPoints(rig, f, S)?.[0];
  const four = (['index', 'middle', 'ring', 'pinky'] as const).map(root);
  const have = four.filter((p): p is Vec3 => !!p);
  const wrist = rig.bones.get(rig.slots.get(`hand.${S}`)!)!.head;
  if (!have.length) return null;
  const along = normalize3(vsub(vscale(have.reduce(vadd, [0, 0, 0] as Vec3), 1 / have.length), wrist));
  const thumb = root('thumb');
  const wide = have.length > 1 ? vsub(have[0], have[have.length - 1]) : thumb ? vsub(thumb, wrist) : null;
  if (!wide) return null;
  const across = vsub(wide, vscale(along, dot3(wide, along)));
  return vlen(across) > 1e-5 ? { along, across: normalize3(across) } : null;
}

/** The turn of a rotation about the vertical (radians). */
const twistOf = (m: Readonly<Mat4>): number => Math.atan2(m[1] - m[4], m[0] + m[5]);

/** Lays the film's skeleton out in a model that stands (`standModel`). */
export function layOutModel(rig: ModelRig): ModelLayout {
  const at = (slot: Slot): Vec3 | null => {
    const name = rig.slots.get(slot);
    return name ? rig.bones.get(name)!.head : null;
  };
  const both = (slot: string): Vec3 => mid(at(`${slot}.L`)!, over(at(`${slot}.R`)!));
  const length = (a: string, b: string) =>
    SIDES.reduce((sum, S) => sum + vlen(vsub(at(`${b}.${S}`)!, at(`${a}.${S}`)!)), 0) / 2;

  const hip = both('thigh');
  const ankleZ = Math.max(both('foot')[2], 0.01 * at('head')![2]);
  const kneeZ = ankleZ + length('shin', 'foot');
  const hipZ = kneeZ + length('thigh', 'shin');
  // standing straight it is as much taller as its legs are longer
  const lift = hipZ - hip[2];
  const shoulder = both('upper_arm');
  const shZ = shoulder[2] + lift;
  const elbowZ = shZ - length('upper_arm', 'forearm');
  const wristZ = elbowZ - length('forearm', 'hand');
  const head = at('head')!;
  const headZ = head[2] + lift;
  const neck = at('neck');
  const neckZ = neck
    ? neck[2] + lift
    : Math.min(headZ - 0.03 * headZ, Math.max(shZ + 0.01 * headZ, headZ - 0.07 * headZ));
  const T = neckZ - hipZ;
  const low = at('spine');
  const high = at('chest');
  const one = !low && high ? (high[2] + lift - hipZ) / T : null;
  const trunk: Back = low && high ? 'BOTH' : one === null ? 'NONE' : one < 0.45 ? 'LOW' : 'HIGH';
  const spineAt = trunk === 'BOTH' ? low : trunk === 'LOW' ? high : null;
  const chestAt = trunk === 'BOTH' || trunk === 'HIGH' ? high : null;
  const spineZ = spineAt ? clamp(spineAt[2] + lift, hipZ + 0.02 * T, hipZ + 0.6 * T) : hipZ + 0.24 * T;
  const chestZ = chestAt
    ? clamp(chestAt[2] + lift, spineZ + 0.1 * T, hipZ + 0.92 * T)
    : Math.max(hipZ + 0.56 * T, spineZ + 0.1 * T);
  const neckY = (neck ?? [0, (shoulder[1] + head[1]) / 2, 0])[1];
  const lie = (z: number) => neckY * clamp((z - hipZ) / T, 0, 1);

  // ---- the hands: how long they are
  const reach: number[] = [];
  for (const S of SIDES) {
    const wrist = at(`hand.${S}`)!;
    const p = fingerPoints(rig, 'middle', S) ?? fingerPoints(rig, 'ring', S) ?? fingerPoints(rig, 'index', S);
    const tail = rig.slots.get(`hand.${S}`)!;
    reach.push(
      p ? vlen(vsub(p[0], wrist)) + chainLength(p) : vlen(vsub(tipOf(rig, tail, at(`forearm.${S}`)!), wrist)),
    );
  }
  const hand = clamp((reach[0] + reach[1]) / 2, 0.2 * T, 0.62 * T);

  const collars = SIDES.map((S) => at(`shoulder.${S}`));
  const collar: Vec3 =
    collars[0] && collars[1]
      ? vadd(mid(collars[0], over(collars[1])), [0, 0, lift])
      : [0.2 * shoulder[0], shoulder[1], neckZ - 0.01 * headZ];
  const joints: ModelJoints = {
    hipZ,
    spineZ,
    chestZ,
    neckZ,
    headZ,
    shZ,
    elbowZ,
    wristZ,
    kneeZ,
    ankleZ,
    shX: shoulder[0],
    hipX: hip[0],
    back: {
      spine: spineAt ? spineAt[1] : lie(spineZ),
      chest: chestAt ? chestAt[1] : lie(chestZ),
      neck: neckY,
      head: head[1],
      arm: shoulder[1],
    },
    collar,
    hand,
  };

  // ---- from the model's pose to the straight one
  const bind = new Map<string, Mat4>();
  for (const b of ['root', 'hips', 'spine', 'chest', 'neck', 'head', 'shoulder.L', 'shoulder.R'])
    bind.set(b, translation4([0, 0, lift]));
  const hands = {} as ModelLayout['hands'];
  for (const S of SIDES) {
    const s = sideSign(S);
    const along = (a: string, b: string) => normalize3(vsub(at(`${b}.${S}`)!, at(`${a}.${S}`)!));
    const turned = (before: Mat4, d: Vec3): Mat4 =>
      multiply4(rotationBetween(normalize3(transformDirection3(before, d)), DOWN), before);

    // the arm swings down bone by bone; the hand lies along it with its palm to the thigh
    const upper = turned(identity4(), along('upper_arm', 'forearm'));
    let fore = turned(upper, along('forearm', 'hand'));
    const wrist = at(`hand.${S}`)!;
    const own = handOf(rig, S);
    const bone = rig.bones.get(rig.slots.get(`hand.${S}`)!)!;
    let palm = turned(
      fore,
      own?.along ?? normalize3(vsub(tipOf(rig, bone.name, at(`forearm.${S}`)!), wrist)),
    );
    if (own) {
      const a = transformDirection3(palm, own.across);
      palm = multiply4(axisAngle4([0, 0, 1], Math.atan2(a[0], -a[1]) * -1), palm);
      // half of what the hand turns about the arm is in the forearm, as in an arm
      const turn = multiply4(palm, transposed(fore));
      fore = multiply4(axisAngle4([0, 0, 1], twistOf(turn) / 2), fore);
    }
    const x = s * joints.shX;
    const y = joints.back.arm;
    bind.set(`upper_arm.${S}`, placed(upper, at(`upper_arm.${S}`)!, [x, y, shZ]));
    bind.set(`forearm.${S}`, placed(fore, at(`forearm.${S}`)!, [x, y, elbowZ]));
    bind.set(`hand.${S}`, placed(palm, wrist, [x, y, wristZ]));
    const back = transposed(palm);
    hands[S] = {
      wrist,
      along: transformDirection3(back, DOWN),
      across: transformDirection3(back, [0, -1, 0]),
      palm: transformDirection3(back, [-s, 0, 0]),
    };

    // the leg stands straight under the hip, the foot flat with its toes to the front
    const thigh = turned(identity4(), along('thigh', 'shin'));
    let shin = turned(thigh, along('shin', 'foot'));
    const ankle = at(`foot.${S}`)!;
    const toes = footDirection(rig, S, ankle);
    const yaw = axisAngle4([0, 0, 1], Math.atan2(toes[0], -toes[1]) * -1);
    shin = multiply4(axisAngle4([0, 0, 1], twistOf(multiply4(yaw, transposed(shin))) / 2), shin);
    const hx = s * joints.hipX;
    bind.set(`thigh.${S}`, placed(thigh, at(`thigh.${S}`)!, [hx, 0, hipZ]));
    bind.set(`shin.${S}`, placed(shin, at(`shin.${S}`)!, [hx, 0, kneeZ]));
    const foot = placed(yaw, ankle, [hx, 0, ankle[2]]);
    bind.set(`foot.${S}`, foot);
    bind.set(`toe.${S}`, foot);
  }
  return { joints, trunk, bind, hands };
}

/** The inverse of a rotation. */
const transposed = (m: Readonly<Mat4>): Mat4 =>
  [
    ...[m[0], m[4], m[8], 0],
    ...[m[1], m[5], m[9], 0],
    ...[m[2], m[6], m[10], 0],
    ...[0, 0, 0, 1],
  ] as unknown as Mat4;

/** Which way a foot points on the ground: to the joint of its toes, else to what lies farthest from the ankle. */
function footDirection(rig: ModelRig, S: Side, ankle: Readonly<Vec3>): Vec3 {
  const toe = rig.slots.get(`toe.${S}`);
  if (toe) {
    const d = vsub(rig.bones.get(toe)!.head, ankle);
    if (Math.hypot(d[0], d[1]) > 0.2 * Math.abs(ankle[2]) && d[1] < 0) return [d[0], d[1], 0];
  }
  const names = under(rig.bones, rig.slots.get(`foot.${S}`)!);
  let far: Vec3 = [0, -1e-3, 0];
  for (const s of rig.skins) {
    const ws = [...s.groups].filter(([n]) => names.has(n)).map(([, w]) => w);
    for (let v = 0; ws.length && v < s.positions.length / 3; v++) {
      if (ws.reduce((a, w) => a + w[v], 0) < 0.5) continue;
      const d: Vec3 = [s.positions[3 * v] - ankle[0], s.positions[3 * v + 1] - ankle[1], 0];
      if (d[1] < 0 && vlen(d) > vlen(far)) far = d;
    }
  }
  return far;
}

export { FINGERS as MODEL_FINGERS };
