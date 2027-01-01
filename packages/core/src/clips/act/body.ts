import type { Mat4, Vec3 } from '../../math/types';
import { compose4, invert4, multiply4 } from '../../math/mat4';
import { cross3, dot3, length3, normalize3, transformDirection3, transformPoint3 } from '../../math/vec3';
import type { ArmatureData, PoseBone } from '../../doc/types';
import {
  SIDES,
  eulerOf,
  partSurfaces,
  restMatrices,
  rotEuler,
  sideSign,
  vadd,
  vscale,
  vsub,
  type ActorMeta,
  type Blueprint,
  type Side,
} from '../../desk/characters/rig';
import { blueprintOf, isHumanoidKind, posedBones, requireBuiltKind } from '../../desk/characters/kinds';
import { humanoidStoop, type HumanoidKind } from '../../desk/characters/mannequin';
import { legRigs, type LegRig } from '../../desk/characters/gait';
import { posedArmature } from '../../desk/characters/poses';
import { bodyShape } from '../../character/shape';
import { readCharacterSpec, resolveCharacter } from '../../character/spec';
import type { CharacterSkeleton } from '../../character/skeleton';
import { FILM_CHARACTER_PROP } from '../../desk/props';
import { OperatorError } from '../../operators/context';

/*
 * The body that acts a clip out: lengths, joints and places of one figure, mannequin or film character,
 * and the solvers for its arms. Character space: +Z up, facing −Y, its left at +X.
 */

export const DEG = Math.PI / 180;
export const UP: Readonly<Vec3> = [0, 0, 1];

/** Places the hand goes to, on a bone: a point at rest, and how arm and hand lie there. */
export interface Place {
  bone: string;
  point: Vec3;
  /** What gets there, 0 the wrist, 1 the fingertips. */
  touch: number;
  /** Where the elbow points (character space), or its angle in degrees. */
  pole: Vec3 | number;
  palm: Vec3;
  /** Hangs from the shoulder instead: `point` is the way from it. */
  hangs?: boolean;
}

/** The trunk by height: half its width, its front and its back (metres), at rest. */
interface Girth {
  z0: number;
  dz: number;
  half: number[];
  front: number[];
  back: number[];
}

export interface ActBody {
  arm: ArmatureData;
  bp: Blueprint;
  height: number;
  /** Lengths of the arm to the wrist, of the hand and of the leg to the ankle. */
  armLen: number;
  handLen: number;
  legLen: number;
  hipZ: number;
  stoop: number;
  legs: Record<Side, LegRig>;
  rest: Map<string, Mat4>;
  inv: Map<string, Mat4>;
  parent: Map<string, string | null>;
  /** Heads of bones at rest. */
  joint(bone: string): Vec3;
  /** The local rotations of the bones that stand at rest, straight arms clear of the trunk. */
  stand: Record<string, PoseBone>;
  places: Map<string, Place>;
  girth: Girth;
  /** The head with its hair as an ellipsoid at rest, and how much further out than a shoulder it is. */
  skull: { at: Vec3; r: Vec3; over: number };
  /** Vertices of the parts by bone, for what touches the ground. */
  surface: Map<string, readonly number[]>;
  /** What of a foot reaches the ground, by bone, at rest. */
  soles: Record<Side, { bone: 'foot' | 'toe'; point: Vec3; radius: number }[]>;
  ball: Record<Side, Vec3>;
  heel: Record<Side, Vec3>;
  /** Fingers, when the figure has any. */
  skeleton: CharacterSkeleton | null;
}

const bodies = new WeakMap<Blueprint, { arm: ArmatureData; body: ActBody }>();

/** The body of a humanoid actor (cached as long as its armature stays the same). */
export function actBody(meta: ActorMeta, arm: ArmatureData): ActBody {
  const kind = requireBuiltKind(meta.kind);
  if (!isHumanoidKind(kind)) throw new OperatorError(`'${meta.name}' is no human figure`, 'INVALID_PARAMS');
  const bp = blueprintOf(meta);
  const had = bodies.get(bp);
  if (had && had.arm === arm) return had.body;
  const body = measure(meta, kind as HumanoidKind, bp, arm);
  bodies.set(bp, { arm, body });
  return body;
}

function measure(meta: ActorMeta, kind: HumanoidKind, bp: Blueprint, arm: ArmatureData): ActBody {
  const rest = new Map([...restMatrices(arm.bones)].map(([n, r]) => [n, r.matrix]));
  const inv = new Map([...rest].map(([n, m]) => [n, invert4(m)]));
  const bones = new Map(arm.bones.map((b) => [b.name, b]));
  for (const need of ['hips', 'spine', 'chest', 'neck', 'head', 'hand.L', 'hand.R', 'foot.L', 'foot.R'])
    if (!bones.has(need))
      throw new OperatorError(`'${meta.name}' has lost its bone '${need}': it cannot act a clip`, 'FAILED');
  const joint = (b: string): Vec3 => [...bones.get(b)!.head] as Vec3;
  const [sh, el, wr] = ['upper_arm.L', 'forearm.L', 'hand.L'].map(joint);
  const rigs = legRigs(arm, 'humanoid');
  const legs = { L: rigs.find((l) => l.id === 'L')!, R: rigs.find((l) => l.id === 'R')! };
  const surface = new Map<string, readonly number[]>();
  for (const s of partSurfaces(bp)) surface.set(s.bone, [...(surface.get(s.bone) ?? []), ...s.pos]);
  const soles = Object.fromEntries(
    SIDES.map((S) => [
      S,
      bp.probes
        .filter((p) => p.bone === `foot.${S}` || p.bone === `toe.${S}`)
        .map((p) => ({ bone: p.bone.slice(0, -2) as 'foot' | 'toe', point: p.point, radius: p.radius })),
    ]),
  ) as ActBody['soles'];
  const ends = (S: Side, back: boolean): Vec3 => {
    const f = joint(`foot.${S}`);
    const ys = soles[S].map((p) => p.point[1]);
    if (back) return [f[0], ys.length ? Math.max(...ys) : f[1] + 0.03 * bp.height, 0];
    return [f[0], joint(`toe.${S}`)[1], 0];
  };
  const spec = meta.film ? readCharacterSpec({ [FILM_CHARACTER_PROP]: meta.film }) : null;
  const skeleton = spec ? bodyShape(resolveCharacter(spec)).skeleton : null;
  const body: ActBody = {
    arm,
    bp,
    height: bp.height,
    armLen: length3(vsub(sh, el)) + length3(vsub(el, wr)),
    handLen: length3(vsub(bones.get('hand.L')!.tail, wr)),
    legLen: legs.L.L1 + legs.L.L2,
    hipZ: joint('hips')[2],
    stoop: humanoidStoop(kind),
    legs,
    rest,
    inv,
    parent: new Map(arm.bones.map((b) => [b.name, b.parent ?? null])),
    joint,
    stand: posedBones(kind, arm, bp, 'stand'),
    places: new Map(),
    girth: girthOf(surface, bp.height),
    skull: skullOf(surface.get('head') ?? [], bp.height, joint('upper_arm.L')[0]),
    surface,
    soles,
    ball: { L: ends('L', false), R: ends('R', false) },
    heel: { L: ends('L', true), R: ends('R', true) },
    skeleton,
  };
  setPlaces(body, kind);
  return body;
}

function skullOf(p: readonly number[], h: number, shoulder: number): ActBody['skull'] {
  const lo: Vec3 = [Infinity, Infinity, Infinity];
  const hi: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < p.length; i++) {
    lo[i % 3] = Math.min(lo[i % 3], p[i]);
    hi[i % 3] = Math.max(hi[i % 3], p[i]);
  }
  if (!p.length) return { at: [0, 0, 0], r: [0, 0, 0], over: 0 };
  const hair = 0.012 * h;
  const r = lo.map((v, i) => (hi[i] - v) / 2 + hair) as Vec3;
  return { at: lo.map((v, i) => (hi[i] + v) / 2) as Vec3, r, over: Math.max(0, r[0] + 0.05 * h - shoulder) };
}

function girthOf(surface: ReadonlyMap<string, readonly number[]>, height: number): Girth {
  const n = 40;
  const dz = (0.6 * height) / n;
  const z0 = 0.36 * height;
  const make = () => new Array<number>(n).fill(0);
  const g: Girth = { z0, dz, half: make(), front: make(), back: make() };
  for (const bone of ['hips', 'spine', 'chest']) {
    const p = surface.get(bone) ?? [];
    for (let i = 0; i + 2 < p.length; i += 3) {
      const at = Math.floor((p[i + 2] - z0) / dz);
      for (let k = Math.max(0, at - 2); k <= Math.min(n - 1, at + 2); k++) {
        g.half[k] = Math.max(g.half[k], Math.abs(p[i]));
        g.front[k] = Math.max(g.front[k], -p[i + 1]);
        g.back[k] = Math.max(g.back[k], p[i + 1]);
      }
    }
  }
  return g;
}

/** The trunk's half width, front and back at a height at rest; zeros above and below it. */
export function girthAt(g: Girth, z: number): { half: number; front: number; back: number } {
  const x = (z - g.z0) / g.dz - 0.5;
  const i = Math.floor(x);
  if (i < 0 || i + 1 >= g.half.length) return { half: 0, front: 0, back: 0 };
  const k = x - i;
  const mix = (a: number[]) => a[i] + (a[i + 1] - a[i]) * k;
  return { half: mix(g.half), front: mix(g.front), back: mix(g.back) };
}

/** Out, forward and up of a side as a direction in character space. */
export const sideways = (S: Side, v: Readonly<Vec3>): Vec3 => [sideSign(S) * v[0], -v[1], v[2]];

function setPlaces(b: ActBody, kind: HumanoidKind): void {
  const { head } = b.bp;
  const h = b.height;
  const eyeZ = head.eyeL[2];
  const face = b.skeleton?.face;
  const drop = Math.max(0.012 * h, eyeZ - head.nose[2]);
  const mouthZ = face ? face.mouth.z : eyeZ - 1.95 * drop;
  const chinZ = face ? face.chin : eyeZ - 2.9 * drop;
  const front = head.nose[1];
  const set = (S: Side, name: string, p: Place) => b.places.set(`${name}.${S}`, p);
  for (const S of SIDES) {
    const s = sideSign(S);
    const eye = S === 'L' ? head.eyeL : head.eyeR;
    const ear = S === 'L' ? head.earL : head.earR;
    const at = (point: Vec3, touch: number, pole: number, palm: Vec3): Place => ({
      bone: 'head',
      point,
      touch,
      pole,
      palm: sideways(S, palm),
    });
    set(S, 'mouth', at([0.1 * s * eye[0] * s, front - 0.004 * h, mouthZ], 0.72, 38, [-0.35, -1, 0]));
    set(S, 'chin', at([0.012 * h * s, front + 0.012 * h, chinZ - 0.004 * h], 0.86, 22, [-0.5, -1, 0.5]));
    set(S, 'nose', at([0, front - 0.002 * h, head.nose[2]], 0.95, 34, [-0.4, -1, 0]));
    set(S, 'cheek', at([ear[0] * 0.74, front * 0.55, mouthZ + 0.2 * drop], 0.62, 24, [-1, -0.35, 0.2]));
    set(S, 'eye', at([eye[0], eye[1] - 0.012 * h, eyeZ], 0.8, 52, [-0.2, -1, 0]));
    set(S, 'brow', at([eye[0] * 0.8, eye[1] - 0.012 * h, eyeZ + 0.03 * h], 0.8, 66, [-0.2, -1, -0.4]));
    // the palm over the root of the nose, the fingers over the far eye
    set(
      S,
      'face',
      at(
        [0.3 * eye[0], front * 0.4 + eye[1] * 0.6 - 0.012 * h, eyeZ + 0.012 * h],
        0.62,
        52,
        [-0.15, -1, -0.25],
      ),
    );
    set(S, 'temple', at([ear[0] * 0.98, front * 0.35, eyeZ + 0.016 * h], 0.92, 62, [-1, -0.2, -0.1]));
    set(S, 'ear', at([ear[0] * 1.08, ear[1] - 0.008 * h, ear[2]], 0.66, 74, [-0.6, 0.8, 0]));
    set(
      S,
      'crown',
      at([ear[0] * 0.55, ear[1] - 0.01 * h, Math.min(h, head.top[2]) - 0.008 * h], 0.62, 92, [-0.35, 0, -1]),
    );
    set(S, 'nape', at([ear[0] * 0.35, -front * 0.8, mouthZ], 0.62, 96, [-0.3, 1, 0]));
    // on the trunk: the point on its surface
    const chestAt = (x: number, z: number, touch: number, pole: number, palm: Vec3): Place => {
      const g = girthAt(b.girth, z);
      const side = Math.min(0.95, Math.abs(x) / Math.max(1e-6, g.half));
      const y = -(g.front * Math.sqrt(1 - side * side) + 0.012 * h);
      const bone = z > b.joint('chest')[2] ? 'chest' : 'spine';
      return { bone, point: [x, y, z], touch, pole, palm: sideways(S, palm) };
    };
    const shoulder = b.joint(`upper_arm.${S}`);
    const T = shoulder[2] - b.hipZ;
    set(S, 'heart', chestAt(-s * 0.018 * h, b.hipZ + 0.74 * T, 0.62, 30, [0, -1, 0.1]));
    set(S, 'belly', chestAt(s * 0.02 * h, b.hipZ + 0.36 * T, 0.6, 24, [0, -1, 0]));
    set(S, 'middle', { ...chestAt(s * 0.012 * h, b.hipZ + 0.6 * T, 0.5, 24, [-1, -0.2, 0]) });
    const mid = b.places.get(`middle.${S}`)!;
    mid.point = [mid.point[0], mid.point[1] - 0.09 * h, mid.point[2]];
    set(S, 'other_shoulder', {
      bone: 'chest',
      point: [-shoulder[0] * 0.86, shoulder[1] - 0.052 * h, shoulder[2] - 0.004 * h],
      touch: 0.7,
      pole: 26,
      palm: sideways(S, [0.1, -0.8, -0.6]),
    });
    set(S, 'shoulder', {
      bone: 'chest',
      point: [shoulder[0], shoulder[1] - 0.045 * h, shoulder[2] + 0.012 * h],
      touch: 0.85,
      pole: 58,
      palm: sideways(S, [0, -1, -0.5]),
    });
    const o = S === 'L' ? 'R' : 'L';
    set(S, 'elbow', {
      bone: `forearm.${o}`,
      point: vadd(b.joint(`forearm.${o}`), [0, -0.03 * h, -0.02 * h]),
      touch: 0.6,
      pole: 20,
      palm: sideways(S, [-0.6, -0.6, 0]),
    });
    const [hip, knee] = [b.joint(`thigh.${S}`), b.joint(`shin.${S}`)];
    const thick = reachForward(b.surface.get(`thigh.${S}`) ?? [], knee[2] + 0.06 * h, 0.03 * h) || 0.05 * h;
    set(S, 'knee', {
      bone: `thigh.${S}`,
      point: [knee[0], -thick - 0.01 * h, knee[2] + 0.035 * h],
      touch: 0.55,
      pole: 48,
      palm: sideways(S, [0, 0, -1]),
    });
    set(S, 'thigh', {
      bone: `thigh.${S}`,
      point: [knee[0], -thick - 0.018 * h, knee[2] + 0.45 * (hip[2] - knee[2])],
      touch: 0.55,
      pole: 40,
      palm: sideways(S, [0, 0, -1]),
    });
  }
  // from the desk's poses, which are fitted to the trunk this body has
  for (const [name, pose, bone] of [
    ['hang', 'stand', 'chest'],
    ['hip', 'hands_on_hips', 'hips'],
    ['folded', 'arms_crossed', 'chest'],
    ['lap', 'sit', 'hips'],
  ] as const) {
    const posed = posedArmature(b.arm, posedBones(kind, b.arm, b.bp, pose));
    const back = invert4(posed.deltas.get(bone)!);
    for (const S of SIDES) {
      const head = (x: string): Vec3 => {
        const m = posed.matrices.get(x)!;
        return [m[12], m[13], m[14]];
      };
      const [a, e, w] = [head(`upper_arm.${S}`), head(`forearm.${S}`), head(`hand.${S}`)];
      const d = normalize3(vsub(w, a));
      const to = vsub(e, a);
      const pole = normalize3(vsub(to, vscale(d, dot3(to, d))));
      const palm = transformDirection3(posed.deltas.get(`hand.${S}`)!, [-sideSign(S), 0, 0]);
      set(S, name, {
        bone,
        point: name === 'hang' ? vsub(w, a) : transformPoint3(back, w),
        touch: 0,
        pole,
        palm,
        ...(name === 'hang' ? { hangs: true } : {}),
      });
    }
  }
}

/** How far a surface reaches to the front near a height. */
function reachForward(p: readonly number[], z: number, near: number): number {
  let y = 0;
  for (let i = 0; i + 2 < p.length; i += 3) if (Math.abs(p[i + 2] - z) < near) y = Math.max(y, -p[i + 1]);
  return y;
}

// ------------------------------------------------------------------ joints

/** The matrix of a bone's rest frame under its posed parent. */
export function frameUnder(b: ActBody, posed: ReadonlyMap<string, Mat4>, bone: string): Mat4 {
  const p = b.parent.get(bone);
  const rest = b.rest.get(bone)!;
  if (!p) return rest;
  return multiply4(posed.get(p)!, multiply4(b.inv.get(p)!, rest));
}

/** Poses a bone from its rotation and location; returns its matrix. */
export function placeBone(
  b: ActBody,
  posed: Map<string, Mat4>,
  bone: string,
  rot: Readonly<Vec3>,
  loc: Readonly<Vec3> = [0, 0, 0],
): Mat4 {
  const m = multiply4(frameUnder(b, posed, bone), compose4(loc, rot, [1, 1, 1]));
  posed.set(bone, m);
  return m;
}

/** What takes a bone's points at rest to where they are. */
export const deltaOf = (b: ActBody, posed: ReadonlyMap<string, Mat4>, bone: string): Mat4 =>
  multiply4(posed.get(bone)!, b.inv.get(bone)!);

export const headOf = (m: Readonly<Mat4>): Vec3 => [m[12], m[13], m[14]];

/** The rotation of a bone that gives it these axes (the columns of its matrix). */
export function rotationTo(
  b: ActBody,
  posed: ReadonlyMap<string, Mat4>,
  bone: string,
  x: Readonly<Vec3>,
  y: Readonly<Vec3>,
): Vec3 {
  const z = cross3(x, y);
  const want: Mat4 = [x[0], x[1], x[2], 0, y[0], y[1], y[2], 0, z[0], z[1], z[2], 0, 0, 0, 0, 1];
  const f = frameUnder(b, posed, bone);
  const inv: Mat4 = [f[0], f[4], f[8], 0, f[1], f[5], f[9], 0, f[2], f[6], f[10], 0, 0, 0, 0, 1];
  return eulerOf(multiply4(inv, want));
}

const perp = (v: Readonly<Vec3>, axis: Readonly<Vec3>): Vec3 => vsub(v, vscale(axis, dot3(v, axis)));

/** How an arm lies, whatever solved it. */
export interface ArmAim {
  /** Where the wrist goes, character space. */
  wrist: Vec3;
  /** The side to which the elbow points. */
  pole: Vec3;
  /** Where the palm faces. */
  palm: Vec3;
  /** Degrees: the wrist bent to the palm, towards the thumb. */
  bend: number;
  thumb: number;
  /** Which way the fingers point, for a forearm that goes straight at what the palm faces. */
  fingers?: Vec3;
  /** The forearm turns about itself no farther than this from an angle (radians): it stays with one of two ways. */
  turn?: readonly [near: number, most: number];
  /** The turn it had just before: a palm asked to face away from where both ways end stays at that end. */
  was?: number;
  /** How far the wrist gives so that the palm lies flat where it should face: 0 … 1. */
  flat: number;
  /** What the hand touches, with how much of its length, and how much that counts (0 … 1). */
  mark?: { at: Vec3; touch: number; share: number };
}

/** The furthest the forearm turns from the thumb-up middle (degrees). */
const MAX_TURN = 88;
/** From here on (degrees) the other end is hardly nearer: a turned forearm stays at the end it is at. */
const OTHER_END = 130;

/** Poses an arm's three bones to an aim; their rotations go into `rot`. */
export function solveArm(
  b: ActBody,
  posed: Map<string, Mat4>,
  S: Side,
  aim: ArmAim,
  rot: Record<string, Vec3>,
): number {
  const [U, F, H] = [`upper_arm.${S}`, `forearm.${S}`, `hand.${S}`];
  const a = headOf(frameUnder(b, posed, U));
  const [r0, r1, r2] = [b.joint(U), b.joint(F), b.joint(H)];
  const [L1, L2] = [length3(vsub(r1, r0)), length3(vsub(r2, r1))];
  const way = vsub(aim.wrist, a);
  const far = length3(way);
  const d = far > 1e-6 ? vscale(way, 1 / far) : ([0, 0, -1] as Vec3);
  // the arm never quite locks: it slows down before it is straight
  const max = L1 + L2;
  const soft = 0.97 * max;
  let r = far;
  if (r > soft) r = soft + 0.028 * max * (1 - Math.exp(-(r - soft) / (0.028 * max)));
  r = Math.max(r, Math.abs(L1 - L2) + 0.25 * Math.min(L1, L2));
  let pole = perp(aim.pole, d);
  if (length3(pole) < 1e-4) pole = perp([0, 1, 0.2], d);
  pole = normalize3(pole);
  const c = Math.max(-1, Math.min(1, (L1 * L1 + r * r - L2 * L2) / (2 * L1 * r)));
  const q = Math.sqrt(1 - c * c);
  const e = vadd(vscale(d, L1 * c), vscale(pole, L1 * q));
  const w = vscale(d, r);
  const hinge = normalize3(cross3(d, pole));
  const y1 = normalize3(e);
  const y2 = normalize3(vsub(w, e));
  rot[U] = rotationTo(b, posed, U, hinge, y1);
  placeBone(b, posed, U, rot[U]);
  // the forearm turns about itself until the palm faces where it should: at rest the palm faces
  // inwards, along −X for the left hand and X for the right one
  const s = sideSign(S);
  const inward = vscale(hinge, -s);
  const side = cross3(y2, inward);
  const want = perp(aim.fingers ? vadd(aim.palm, vscale(aim.fingers, -0.7)) : aim.palm, y2);
  // a palm asked to face along the forearm says nothing about its turn: it stays near the middle
  const k = length3(want);
  const turnTo = Math.atan2(dot3(want, side), dot3(want, inward) + 0.12 * (1 - Math.min(1, k)));
  let turn = Math.max(-MAX_TURN * DEG, Math.min(MAX_TURN * DEG, turnTo));
  if (aim.was !== undefined && turnTo * aim.was < 0 && Math.abs(turnTo) > OTHER_END * DEG) turn = -turn;
  if (aim.turn) {
    const [near, most] = aim.turn;
    turn = Math.max(near - most, Math.min(near + most, turn));
  }
  const xf = turned(hinge, y2, 0.55 * turn);
  rot[F] = rotationTo(b, posed, F, xf, y2);
  placeBone(b, posed, F, rot[F]);
  // the rest of the turn, then the wrist
  const xh = turned(hinge, y2, turn);
  // what the palm still lacks to face its way, the wrist gives
  const tilt = Math.asin(Math.max(-1, Math.min(1, dot3(aim.palm, y2) / Math.max(1e-6, length3(aim.palm)))));
  const give = Math.max(-62, Math.min(50, (-aim.flat * tilt) / DEG));
  const bent = rotEuler([-aim.thumb * DEG, 0, s * (aim.bend + give) * DEG]);
  const zh = cross3(xh, y2);
  const turnY: Mat4 = [...xh, 0, ...y2, 0, ...zh, 0, 0, 0, 0, 1] as unknown as Mat4;
  const m = multiply4(turnY, bent);
  rot[H] = rotationTo(b, posed, H, [m[0], m[1], m[2]], [m[4], m[5], m[6]]);
  placeBone(b, posed, H, rot[H]);
  return turn;
}

export const smooth = (u: number) => {
  const x = Math.min(1, Math.max(0, u));
  return x * x * (3 - 2 * x);
};

/** Farthest a wrist turns a hand towards what it does not get to (degrees). */
const TURNS_TO = 42;

/**
 * Bend of the wrist with which a hand that was kept from getting to its mark (by the chest under the chin of a small
 * child) points at it all the same; null when it gets there.
 */
export function pointAtMark(
  b: ActBody,
  posed: ReadonlyMap<string, Mat4>,
  S: Side,
  mark: NonNullable<ArmAim['mark']>,
): { bend: number; thumb: number } | null {
  const back = invert4(posed.get(`hand.${S}`)!);
  const to = transformPoint3(back, mark.at);
  const miss = length3(vsub(to, [0, mark.touch * b.handLen, 0])) / b.handLen;
  const k = mark.share * smooth((miss - 0.08) / 0.3);
  if (k < 0.01) return null;
  const turn = (a: number, ahead: number) =>
    k * Math.max(-TURNS_TO, Math.min(TURNS_TO, Math.atan2(a, Math.max(0.3 * b.handLen, ahead)) / DEG)) || 0;
  return { bend: turn(-sideSign(S) * to[0], to[1]), thumb: turn(-to[2], to[1]) };
}

function turned(x: Readonly<Vec3>, axis: Readonly<Vec3>, a: number): Vec3 {
  const o = cross3(axis, x);
  return normalize3(vadd(vscale(x, Math.cos(a)), vscale(o, Math.sin(a))));
}

/** How far aside a hand must go so that it clears the head; `points` are along the hand. */
export function clearHead(
  b: ActBody,
  posed: ReadonlyMap<string, Mat4>,
  S: Side,
  points: readonly Vec3[],
): Vec3 {
  const m = deltaOf(b, posed, 'head');
  const back = invert4(m);
  const { at, r } = b.skull;
  const s = sideSign(S);
  let push = 0;
  if (r[0] > 0)
    for (const p of points) {
      const q = vsub(transformPoint3(back, p), at);
      const [y, z] = [q[1] / r[1], q[2] / r[2]];
      const k = 1 - y * y - z * z;
      if (k <= 0) continue;
      const edge = r[0] * Math.sqrt(k);
      push = Math.max(push, edge - s * q[0]);
    }
  // a hand on the other side of the head has gone past it
  return push > 0 && push < 1.6 * r[0] ? transformDirection3(m, [s * push, 0, 0]) : [0, 0, 0];
}

/** How far to the front a hand that is before the face must go to be out of the head; null: it is beside or behind. */
export function clearFace(
  b: ActBody,
  posed: ReadonlyMap<string, Mat4>,
  points: readonly Vec3[],
): Vec3 | null {
  const m = deltaOf(b, posed, 'head');
  const back = invert4(m);
  const { at, r } = b.skull;
  if (!(r[1] > 0)) return null;
  let push = 0;
  let front = false;
  for (const p of points) {
    const q = vsub(transformPoint3(back, p), at);
    const [x, z] = [q[0] / r[0], q[2] / r[2]];
    const k = 1 - x * x - z * z;
    if (k <= 0) continue;
    if (q[1] > -0.35 * r[1]) return null;
    front = true;
    push = Math.max(push, r[1] * Math.sqrt(k) + q[1]);
  }
  return front ? transformDirection3(m, [0, -push, 0]) : null;
}

/** Takes a point (character space) out of the thighs, `gap` metres from their surface. */
export function clearThighs(
  b: ActBody,
  posed: ReadonlyMap<string, Mat4>,
  p: Readonly<Vec3>,
  gap: number,
): Vec3 {
  let at: Vec3 = [p[0], p[1], p[2]];
  for (const S of SIDES) {
    if (!posed.has(`thigh.${S}`)) continue;
    const [hip, knee] = [b.joint(`thigh.${S}`), b.joint(`shin.${S}`)];
    const mid = 0.5 * (hip[2] + knee[2]);
    const thick =
      reachForward(b.surface.get(`thigh.${S}`) ?? [], mid, 0.03 * b.height) + 0.5 * (hip[1] + knee[1]);
    if (thick <= 0) continue;
    const m = deltaOf(b, posed, `thigh.${S}`);
    const [from, to] = [transformPoint3(m, hip), transformPoint3(m, knee)];
    const along = vsub(to, from);
    const t = dot3(vsub(at, from), along) / dot3(along, along);
    // beside the hip is the trunk's
    if (t < 0.2 || t > 1.05) continue;
    const out = vsub(at, vadd(from, vscale(along, t)));
    const far = Math.hypot(out[0], out[1], out[2]);
    const want = thick + gap;
    if (far > 1e-4 && far < want) at = vadd(at, vscale(out, want / far - 1));
  }
  return at;
}

/** Pushes a point (character space) out of the trunk, `gap` metres from its surface. */
export function clearTrunk(
  b: ActBody,
  posed: ReadonlyMap<string, Mat4>,
  p: Readonly<Vec3>,
  gap: number,
): Vec3 {
  let at: Vec3 = [p[0], p[1], p[2]];
  for (const bone of ['chest', 'spine', 'hips']) {
    const m = deltaOf(b, posed, bone);
    const q = transformPoint3(invert4(m), at);
    const top = bone === 'chest' ? Infinity : b.joint(bone === 'spine' ? 'chest' : 'spine')[2];
    const low = bone === 'hips' ? -Infinity : b.joint(bone)[2];
    if (q[2] < low || q[2] >= top) continue;
    const g = girthAt(b.girth, q[2]);
    if (!g.half) return at;
    const depth = (q[1] < 0 ? g.front : g.back) + gap;
    const wide = g.half + gap;
    const r = Math.hypot(q[0] / wide, q[1] / depth);
    if (r >= 1) return at;
    // to the front rather than through the side, the way an arm goes round a body
    const k = Math.sqrt(Math.max(0, 1 - Math.min(1, (q[0] / wide) ** 2)));
    const y = (q[1] < 0.3 * g.back ? -1 : 1) * depth * k;
    at = transformPoint3(m, [q[0], y, q[2]]);
    return at;
  }
  return at;
}
