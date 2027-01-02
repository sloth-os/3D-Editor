import type { Mat4, Vec3 } from '../../math/types';
import { axisAngle4, invert4, multiply4 } from '../../math/mat4';
import { cross3, dot3, length3, normalize3, transformDirection3, transformPoint3 } from '../../math/vec3';
import { eulerFromQuat, quatFromEuler, slerpQuat } from '../../math/quat';
import type { ActionChannel, ActionData } from '../../doc/types';
import type { SceneDoc } from '../../doc/scene-doc';
import { encodeSamples } from '../../anim/nla';
import { poseBonePath } from '../../armature/edit';
import { FrameState } from '../../eval/frame-state';
import { newId } from '../../util/id';
import { refreshAttached } from '../../desk/characters';
import { freeHeldArm } from '../../desk/characters/attach';
import { shownScale } from '../../desk/characters/cut';
import { COLLAPSED_SCALE_MAX } from '../../desk/hide';
import { legFrame, solveLeg } from '../../desk/characters/gait';
import {
  SIDES,
  requireActor,
  sideSign,
  vadd,
  vscale,
  vsub,
  type ActorMeta,
  type Side,
} from '../../desk/characters/rig';
import { HAND_SHAPES, anglesToRotations, type HandShape } from '../../character/hand-shape';
import { OperatorError } from '../../operators/context';
import { rigKind, rigSize } from '../action';
import { placeStrip } from '../place';
import {
  ANGLE_TOLERANCE,
  LEG_TOLERANCE,
  PoseUnder,
  continuous,
  legsMove,
  stands,
  writeValues,
} from './apply';
import {
  DEG,
  UP,
  actBody,
  clearTrunk,
  deltaOf,
  frameUnder,
  headOf,
  placeBone,
  rotationTo,
  sideways,
  solveArm,
  type ActBody,
  type ArmAim,
} from './body';
import { easeSnaps } from './ease';
import { posedBody, type BodyPose } from './perform';

/*
 * Hands that really reach. Whatever a figure does (a clip, a walk, a pose), between two frames its hand is
 * where the thing is: the hand's way there and back is the movement it had, shifted by what was missing; the
 * back leans and the knees give when the arm is too short; head and chest turn to the place. Written as keys
 * over those the figure has, or as a strip when strips play it.
 */

/** Where a hand has to be at a frame, in the world. */
export interface HandGoal {
  /** What the hand touches: on the surface, or for a bar its middle. */
  point: Vec3;
  /** Out of the thing; without it the palm stays as the movement has it. */
  normal?: Vec3;
  /** What the hand closes round. */
  axis?: Vec3;
  radius?: number;
  /** Which way the fingers point when the arm leaves a choice. */
  fingers?: Vec3;
  /** Metres it is off the place for a moment (a hand that takes hold anew). */
  off?: number;
}

export interface HandContact {
  hand: Side;
  /** Frames between which it is there; equal for a tap. */
  from: number;
  to: number;
  goal: (frame: number) => HandGoal;
  /** What it is that is touched, when the hand keeps its place on it: a pin can hold it there. */
  on?: { object: string | null; bone: string | null };
  /** 0.5 the palm, 1 the fingertips. */
  touch?: number;
  /** 'tip': the hand stays as the movement has it, only its place changes. */
  how?: 'grip' | 'palm' | 'tip';
  /** Whether somebody has room to stand at a place, as far as the thing itself is concerned. */
  clear?: (at: readonly [number, number], floor: number, height: number) => boolean;
  /** The nearest point of the thing to a place at a frame, world: the head stays off it. */
  nearest?: (at: Readonly<Vec3>, frame: number) => Vec3 | null;
  /** Where the elbow points, degrees from hanging down to the side. */
  elbow?: number;
  /** How far it points back, to that as 1 (0.36). */
  back?: number;
}

export interface ReachOptions {
  contacts: readonly HandContact[];
  /** Frames in which the hand comes, and goes back to what it did. */
  come?: number;
  go?: number;
  /** How the body helps: 1 as far as it can, 0 only the arm. */
  lean?: number;
  /** How far head and chest follow to where the hand goes, 0 … 1. */
  look?: number;
  /** Fingers of figures that have some; by default they fit what is held. */
  shape?: HandShape;
  /** The other hand rests, or acts: contacts are kept apart by hand. */
  label?: string;
}

export interface ReachedHand {
  hand: 'left' | 'right';
  frames: [number, number];
  /** Metres missing where it should be, the worst of its frames. */
  misses_m: number;
}

export interface ReachResult {
  actor: string;
  frames: [number, number];
  hands: ReachedHand[];
  /** The furthest the back bends for it, degrees. */
  lean_deg: number;
  keys: number;
  as: 'keys' | 'strip';
  strip?: { track: string; strip: string; action: string };
  /** Where to stand to reach it easily, when it is out of reach. */
  stand?: { at: [number, number]; facing_deg: number };
  warnings: string[];
}

const smooth = (u: number) => {
  const x = Math.max(0, Math.min(1, u));
  return x * x * (3 - 2 * x);
};
const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));

/** The furthest the back bends to reach something (degrees). */
const MAX_LEAN = 48;
/** Shares of the leg the hips may go down and ahead. */
const MAX_DROP = 0.36;
const MAX_AHEAD = 0.1;
/** So much of its length an arm reaches comfortably. */
const EASY = 0.955;
/** From the middle of the hand to its palm, a share of the height. */
const PALM = 0.0085;

/** The rotation about the head of a bone that turns its points by `by` (character space). */
function turnBone(
  b: ActBody,
  was: ReadonlyMap<string, Mat4>,
  posed: Map<string, Mat4>,
  rot: Record<string, Vec3>,
  bone: string,
  by: Readonly<Mat4> | null,
): void {
  const m = was.get(bone)!;
  const axis = (i: number): Vec3 => {
    const v: Vec3 = [m[i], m[i + 1], m[i + 2]];
    return normalize3(by ? transformDirection3(by, v) : v);
  };
  rot[bone] = rotationTo(b, posed, bone, axis(0), axis(4));
}

/** Legs that hold the feet where they were under hips that moved. */
function standAgain(
  b: ActBody,
  was: ReadonlyMap<string, Mat4>,
  posed: Map<string, Mat4>,
  rot: Record<string, Vec3>,
): void {
  for (const S of SIDES) {
    const leg = b.legs[S];
    const along = (bone: string): Vec3 => {
      const x = was.get(bone)!;
      return [x[4], x[5], x[6]];
    };
    const x = was.get(leg.upper)!;
    const s = solveLeg(
      leg,
      legFrame(leg, posed.get('hips')!),
      headOf(was.get(leg.foot)!),
      along(leg.foot),
      normalize3([x[1], -x[0], 0]),
      leg.toe ? along(leg.toe) : null,
    );
    rot[leg.upper] = s.upper;
    rot[leg.lower] = s.lower;
    rot[leg.foot] = s.foot;
    placeBone(b, posed, leg.upper, s.upper);
    placeBone(b, posed, leg.lower, s.lower);
    placeBone(b, posed, leg.foot, s.foot);
    if (leg.toe) {
      rot[leg.toe] = s.toe;
      placeBone(b, posed, leg.toe, s.toe);
    }
  }
}

interface Bend {
  lean: number;
  twist: number;
  drop: number;
  ahead: number;
  /** Way of the lean on the ground. */
  way: Vec3;
}

/** The pose with its trunk bent; feet stay, the head keeps most of its direction. */
function bentPose(
  b: ActBody,
  pose: BodyPose,
  was: ReadonlyMap<string, Mat4>,
  k: Bend,
  legs: boolean,
  gaze: readonly [number, number],
): BodyPose & { posed: Map<string, Mat4> } {
  const rot = { ...pose.rot };
  const axis = cross3(UP, k.way);
  const R = (lean: number, twist: number): Mat4 =>
    multiply4(axisAngle4(axis, lean * DEG), axisAngle4(UP, twist * DEG));
  const pelvis = legs ? 0.4 * k.lean : 0;
  const hips: Vec3 = [...pose.hips] as Vec3;
  const posed = new Map<string, Mat4>();
  for (const [bone, p] of b.parent) if (!p) posed.set(bone, b.rest.get(bone)!);
  if (legs) {
    // hips go back under a back that bends, or the figure would fall
    const back = 0.16 * b.legLen * Math.sin(k.lean * DEG);
    for (let i = 0; i < 2; i++) hips[i] += k.way[i] * (k.ahead - back);
    hips[2] -= k.drop;
  }
  if (pelvis) turnBone(b, was, posed, rot, 'hips', R(pelvis, 0.15 * k.twist));
  placeBone(b, posed, 'hips', rot.hips ?? [0, 0, 0], transformDirection3(b.inv.get('hips')!, hips));
  if (legs) standAgain(b, was, posed, rot);
  else
    for (const S of SIDES)
      for (const bone of [`thigh.${S}`, `shin.${S}`, `foot.${S}`, `toe.${S}`])
        if (was.has(bone)) posed.set(bone, was.get(bone)!);
  const [yaw, pitch] = gaze;
  turnBone(b, was, posed, rot, 'spine', R(pelvis + 0.45 * (k.lean - pelvis), 0.45 * (k.twist + 0.35 * yaw)));
  placeBone(b, posed, 'spine', rot.spine);
  turnBone(b, was, posed, rot, 'chest', R(k.lean, k.twist + 0.35 * yaw));
  placeBone(b, posed, 'chest', rot.chest);
  // the face goes on looking where it did, or turns to the place
  const face = multiply4(axisAngle4(UP, yaw * DEG), axisAngle4(cross3(UP, k.way), pitch * DEG));
  const half = multiply4(R(0.6 * k.lean, 0.4 * k.twist), axisAngle4(UP, 0.6 * yaw * DEG));
  turnBone(b, was, posed, rot, 'neck', half);
  placeBone(b, posed, 'neck', rot.neck);
  turnBone(b, was, posed, rot, 'head', multiply4(R(0.22 * k.lean, 0), face));
  placeBone(b, posed, 'head', rot.head);
  for (const S of SIDES) placeBone(b, posed, `shoulder.${S}`, rot[`shoulder.${S}`] ?? [0, 0, 0]);
  return { rot, hips, posed };
}

/** What of a hand touches, with the hand posed: along it, and out of its palm. */
function touches(b: ActBody, hand: Readonly<Mat4>, S: Side, touch: number, gap: number): Vec3 {
  const p = transformPoint3(hand, [0, touch * b.handLen, 0]);
  const s = -sideSign(S);
  return vadd(p, vscale([hand[0], hand[1], hand[2]], s * gap));
}

interface CharGoal {
  point: Vec3;
  normal?: Vec3;
  axis?: Vec3;
  radius: number;
  fingers?: Vec3;
}

/** Brings an arm to a goal; what it had of its own shows through where it may. */
function armTo(
  b: ActBody,
  posed: Map<string, Mat4>,
  S: Side,
  g: CharGoal,
  c: Pick<HandContact, 'how' | 'touch' | 'elbow' | 'back'>,
  was: ReadonlyMap<string, Mat4>,
  pose: BodyPose,
): Record<string, Vec3> {
  const [U, F, H] = [`upper_arm.${S}`, `forearm.${S}`, `hand.${S}`];
  const how = c.how ?? 'palm';
  const touch = c.touch ?? (how === 'grip' ? 0.52 : 0.5);
  const s = sideSign(S);
  const chest = deltaOf(b, posed, 'chest');
  const carry = multiply4(chest, invert4(deltaOf(b, was, 'chest')));
  const [a0, e0, w0] = [U, F, H].map((x) => headOf(was.get(x)!));
  const d0 = normalize3(vsub(w0, a0));
  const out = vsub(vsub(e0, a0), vscale(d0, dot3(vsub(e0, a0), d0)));
  const natural = transformDirection3(
    chest,
    sideways(S, [Math.sin((c.elbow ?? 32) * DEG), -(c.back ?? 0.36), -Math.cos((c.elbow ?? 32) * DEG)]),
  );
  const own: Vec3 = length3(out) > 0.02 * b.armLen ? normalize3(transformDirection3(carry, out)) : natural;
  const pole = c.elbow !== undefined ? natural : normalize3(vadd(vscale(own, 0.45), vscale(natural, 0.55)));
  const hand0 = was.get(H)!;
  const palm0 = vscale([hand0[0], hand0[1], hand0[2]] as Vec3, -s);
  const root = headOf(frameUnder(b, posed, U));
  let palm: Vec3 = normalize3(transformDirection3(carry, palm0));
  let gap = 0;
  const thick = PALM * b.height;
  if (how !== 'tip') {
    gap = thick + g.radius;
    if (g.axis) {
      // across the bar and across the arm; of the two sides the one a hand comes from: the outside, or above
      const arm = normalize3(vsub(g.point, root));
      let x = cross3(g.axis, arm);
      const like = vadd(vscale(transformDirection3(chest, [-s, 0, 0]), 0.7), [0, 0, -0.8]);
      const k = length3(x);
      x = k > 0.25 ? vscale(x, 1 / k) : normalize3(vsub(like, vscale(g.axis, dot3(like, g.axis))));
      palm = dot3(x, like) >= 0 ? x : vscale(x, -1);
    } else if (g.normal) palm = vscale(g.normal, -1);
  }
  const rot: Record<string, Vec3> = {};
  let aim: ArmAim = {
    wrist: g.point,
    pole,
    palm,
    bend: 0,
    thumb: 0,
    flat: g.axis ? 0.25 : how === 'tip' ? 0 : 1,
    ...(g.fingers ? { fingers: g.fingers } : {}),
  };
  let thumb = 0;
  const keep = pose.rot[H] ?? ([0, 0, 0] as Vec3);
  const solve = () => {
    let before = 0;
    aim = { ...aim, turn: undefined };
    for (let i = 0; i < 11; i++) {
      let turn = solveArm(b, posed, S, aim, rot);
      if (how === 'tip') {
        rot[H] = keep;
        placeBone(b, posed, H, keep);
      }
      const m = posed.get(H)!;
      const missing = vsub(g.point, touches(b, m, S, touch, gap));
      if (g.axis && i < 8) {
        // the hand square to the bar, as far as a wrist goes to the side
        const along = m[4] * g.axis[0] + m[5] * g.axis[1] + m[6] * g.axis[2];
        const up = -(m[8] * g.axis[0] + m[9] * g.axis[1] + m[10] * g.axis[2]);
        if (Math.abs(up) > 0.3)
          thumb = clamp(thumb - (0.6 * Math.atan2(along, Math.abs(up)) * Math.sign(up)) / DEG, -28, 18);
      }
      // a palm between two ways to turn stays with the easier one
      if (i === 4 && Math.abs(turn - before) > 0.5) turn = Math.abs(turn) < Math.abs(before) ? turn : before;
      if (i >= 4) aim = { ...aim, turn: [turn, (0.2 * (11 - i)) / 7] };
      before = turn;
      aim = { ...aim, thumb, wrist: vadd(aim.wrist, vscale(missing, 0.75)) };
    }
  };
  solve();
  // the elbow and the forearm go round the trunk
  for (let pass = 0; pass < 3; pass++) {
    const [e, w] = [headOf(posed.get(F)!), headOf(posed.get(H)!)];
    let deep = 0;
    for (const [p, room] of [
      [e, 0.03],
      [vscale(vadd(e, w), 0.5), 0.022],
    ] as const) {
      const clear = clearTrunk(b, posed, p, room * b.height);
      deep = Math.max(deep, length3(vsub(clear, p)));
    }
    if (deep < 0.004 * b.height) break;
    const outward = transformDirection3(chest, [s, 0, 0.25]);
    aim = { ...aim, pole: normalize3(vadd(aim.pole, vscale(outward, (6 * deep) / (0.1 * b.height)))) };
    solve();
  }
  return rot;
}

const mixRot = (a: Readonly<Vec3>, c: Readonly<Vec3>, k: number): Vec3 =>
  k >= 1 ? ([...c] as Vec3) : eulerFromQuat(slerpQuat(quatFromEuler(a), quatFromEuler(c), k));

interface HandTrack {
  contacts: HandContact[];
}

/** A figure's body, its poses under what is done now, and its place in the world by frame. */
export class Figure {
  readonly body: ActBody;
  readonly under: PoseUnder;
  private readonly states = new Map<number, Mat4>();

  constructor(
    readonly doc: SceneDoc,
    readonly meta: ActorMeta,
  ) {
    const arm = doc.getArmature(meta.armature);
    if (!arm) throw new OperatorError(`Actor '${meta.name}' has no armature data`, 'FAILED');
    this.body = actBody(meta, arm);
    this.under = new PoseUnder(doc, this.body, doc.getObject(meta.id)!);
  }

  world(frame: number): Mat4 {
    let m = this.states.get(frame);
    if (!m) {
      m = new FrameState(this.doc, frame).world(this.meta.id)!;
      this.states.set(frame, m);
    }
    return m;
  }

  /** Matrices of its bones in its own space. */
  posed(frame: number): Map<string, Mat4> {
    return posedBody(this.body, this.under.at(frame));
  }

  /** Metres of the world to one of its own; of who is put away by then, as they are when they are seen. */
  size(frame: number): number {
    const m = this.world(frame);
    const k = Math.hypot(m[0], m[1], m[2]);
    return k > COLLAPSED_SCALE_MAX ? k : shownScale(this.doc, this.doc.getObject(this.meta.id)!)[0];
  }

  /** Which way it looks, degrees as desk.actor_face counts them, and radians about Z. */
  yaw(frame: number): number {
    const m = this.world(frame);
    return Math.atan2(m[1], m[0]);
  }
}

export const figureOf = (doc: SceneDoc, actor: string): Figure => new Figure(doc, requireActor(doc, actor));

/** Where a hand's touching point is at a frame, in the world. */
export function handAt(f: Figure, S: Side, frame: number, touch = 0.5): Vec3 {
  return transformPoint3(
    f.world(frame),
    touches(f.body, f.posed(frame).get(`hand.${S}`)!, S, touch, PALM * f.body.height),
  );
}

/** Where the shoulder of an arm is at a frame, in the world. */
export function shoulderAt(f: Figure, S: Side, frame: number): Vec3 {
  return transformPoint3(f.world(frame), headOf(f.posed(frame).get(`upper_arm.${S}`)!));
}

/** Has hands of a figure be where things are, over whatever it does. */
export function reachContacts(doc: SceneDoc, f: Figure, o: ReachOptions): ReachResult {
  const { body: b, meta } = f;
  const fps = doc.getScene().fps;
  if (!o.contacts.length) throw new OperatorError('nothing to reach for: no contacts', 'INVALID_PARAMS');
  const come = Math.max(1, Math.round(o.come ?? 0.45 * fps));
  const go = Math.max(1, Math.round(o.go ?? 0.45 * fps));
  const hands = new Map<Side, HandTrack>();
  for (const c of [...o.contacts].sort((x, y) => x.from - y.from))
    hands.set(c.hand, { contacts: [...(hands.get(c.hand)?.contacts ?? []), c] });
  const from = Math.round(Math.min(...o.contacts.map((c) => c.from))) - come;
  const to = Math.round(Math.max(...o.contacts.map((c) => c.to))) + go;
  const n = to - from + 1;
  const warnings: string[] = [];
  const upright = stands(b, f.under.at(from + come));
  const legs = upright && !legsMove(f.under, from, to);
  const help = o.lean ?? 1;
  const look = o.look ?? 0.7;

  const strength = new Map<Side, number[]>();
  const errors = new Map<Side, number>();
  let mostLean = 0;
  let mostGaze = 0;
  let usedLegs = false;
  let bent = false;
  const poses: BodyPose[] = [];
  const fingers = new Map<Side, Record<string, Vec3>>();

  const inverse = (frame: number) => invert4(f.world(frame));
  const goalIn = (c: HandContact, frame: number): CharGoal => {
    const g = c.goal(frame);
    const back = inverse(frame);
    const k = 1 / f.size(frame);
    const dir = (v: Readonly<Vec3>) => normalize3(transformDirection3(back, v));
    let point = transformPoint3(back, g.point);
    if (g.off && g.normal) point = vadd(point, vscale(dir(g.normal), g.off * k));
    return {
      point,
      ...(g.normal ? { normal: dir(g.normal) } : {}),
      ...(g.axis ? { axis: dir(g.axis) } : {}),
      ...(g.fingers ? { fingers: dir(g.fingers) } : {}),
      radius: (g.radius ?? 0) * k,
    };
  };
  const touchOf = (c: HandContact) => c.touch ?? (c.how === 'grip' ? 0.52 : 0.5);

  /** How firmly a hand is at a place at a frame, which place, and what its own movement lacks of it. */
  const wanted = (S: Side, frame: number, posed: ReadonlyMap<string, Mat4>) => {
    const list = hands.get(S)!.contacts;
    const own = (c: HandContact, p: ReadonlyMap<string, Mat4>, radius: number) =>
      touches(b, p.get(`hand.${S}`)!, S, touchOf(c), c.how === 'tip' ? 0 : PALM * b.height + radius);
    const missing = (c: HandContact, at: number): Vec3 => {
      const g = goalIn(c, at);
      return vsub(g.point, own(c, at === frame ? posed : f.posed(at), g.radius));
    };
    const inside = list.find((c) => frame >= c.from && frame <= c.to);
    if (inside) {
      const g = goalIn(inside, frame);
      return { c: inside, g, w: 1, now: own(inside, posed, g.radius) };
    }
    const next = list.find((c) => c.from > frame);
    const last = [...list].reverse().find((c) => c.to < frame);
    if (next && last && next.from - last.to < come + go) {
      const u = smooth((frame - last.to) / (next.from - last.to));
      const off = vadd(vscale(missing(last, last.to), 1 - u), vscale(missing(next, next.from), u));
      const c = u < 0.5 ? last : next;
      const g = goalIn(c, clamp(frame, c.from, c.to));
      const now = own(c, posed, g.radius);
      return { c, g: { ...g, point: vadd(now, off) }, w: 1, now };
    }
    const c = next && (!last || next.from - frame <= frame - last.to) ? next : last!;
    const edge = c === next ? c.from : c.to;
    const w = c === next ? smooth(1 - (c.from - frame) / come) : smooth(1 - (frame - c.to) / go);
    const g = goalIn(c, edge);
    const now = own(c, posed, g.radius);
    if (w <= 0) return { c, g, w: 0, now };
    // it comes from outside and leaves to there: not through the thing
    const bow = g.normal && c.how !== 'tip' ? vscale(g.normal, 0.16 * b.height * w * (1 - w)) : [0, 0, 0];
    return {
      c,
      g: { ...g, point: vadd(vadd(now, vscale(missing(c, edge), w)), bow as Vec3) },
      w,
      now,
    };
  };

  const T = b.joint('upper_arm.L')[2] - b.hipZ;
  /** What the hands want at a frame, and where face and trunk turn for it. */
  const aimsAt = (frame: number) => {
    const pose = f.under.at(frame);
    const was = posedBody(b, pose);
    const goals = [...hands.keys()].map((S) => ({ S, ...wanted(S, frame, was) }));
    const most = Math.max(...goals.map((g) => g.w));
    // where to turn to: from where the hand would be to where it has to be, seen from the neck
    const eye = headOf(was.get('head')!);
    let [yaw, pitch, sum] = [0, 0, 0];
    let way: Vec3 = [0, 0, 0];
    for (const g of goals) {
      const [u, v] = [vsub(g.now, eye), vsub(g.g.point, eye)];
      const angle = (p: Readonly<Vec3>) => Math.atan2(p[0], -p[1]);
      const turn = Math.atan2(Math.sin(angle(v) - angle(u)), Math.cos(angle(v) - angle(u)));
      // what is close beside the body says little about where one looks
      const sure = smooth(Math.hypot(v[0], v[1]) / (0.2 * b.height)) * g.w * (g.c.how === 'tip' ? 0.5 : 1);
      yaw += (turn / DEG) * sure;
      const low = (p: Readonly<Vec3>) => Math.atan2(-p[2], Math.hypot(p[0], p[1]));
      pitch += ((low(v) - low(u)) / DEG) * sure * (g.c.how === 'tip' ? 0.7 : 0.35);
      sum += g.w;
      const flat: Vec3 = [g.g.point[0] - was.get('hips')![12], g.g.point[1] - was.get('hips')![13], 0];
      way = vadd(way, vscale(length3(flat) > 1e-4 ? normalize3(flat) : [0, -1, 0], g.w));
    }
    yaw = clamp((look * yaw) / sum, -40, 40);
    pitch = clamp((look * pitch) / sum, -28, 34);
    way = length3(way) > 1e-3 ? normalize3(way) : [0, -1, 0];
    return { pose, was, goals, most, yaw, pitch, way };
  };
  type Aims = ReturnType<typeof aimsAt>;
  /** How far the trunk bends for the arms to be long enough. */
  const bendFor = ({ pose, was, goals, yaw, pitch, way }: Aims): Bend => {
    const bend: Bend = { lean: 0, twist: 0, drop: 0, ahead: 0, way };
    if (help <= 0) return bend;
    let shown = bentPose(b, pose, was, bend, false, [yaw, pitch]);
    for (let pass = 0; pass < 9; pass++) {
      let any = 0;
      for (const g of goals) {
        if (g.w <= 0) continue;
        const a = headOf(frameUnder(b, shown.posed, `upper_arm.${g.S}`));
        const v = vsub(g.g.point, a);
        const d = length3(v);
        const e = (d - EASY * (b.armLen + 0.82 * touchOf(g.c) * b.handLen)) * g.w;
        if (e <= 0) continue;
        any = Math.max(any, e);
        const share = 1 / goals.length;
        const flat = (e * Math.hypot(v[0], v[1])) / d;
        const down = (e * -v[2]) / d;
        if (goals.length === 1) {
          const more = (((0.35 * flat) / (0.11 * b.height)) * share) / DEG;
          bend.twist = clamp(bend.twist - sideSign(g.S) * more, -20, 20);
        }
        bend.lean += ((0.75 * flat + 0.45 * Math.max(0, down)) / T / DEG) * share;
        if (legs) {
          bend.drop += 0.7 * Math.max(0, down) * share;
          bend.ahead += 0.12 * flat * share;
        }
      }
      if (any < 0.002 * b.height) break;
      bend.lean = Math.min(MAX_LEAN, bend.lean) * Math.min(1, help);
      bend.drop = Math.min(MAX_DROP * b.legLen, bend.drop);
      bend.ahead = Math.min(MAX_AHEAD * b.legLen, bend.ahead);
      shown = bentPose(b, pose, was, bend, legs, [yaw, pitch]);
    }
    return bend;
  };
  const bends = new Map<number, Bend>();
  /** On its way a hand has the trunk come along from the start, not at once where the arm is at its end. */
  const bendAt = (frame: number, a: Aims): Bend => {
    if (a.most >= 1) return bendFor(a);
    const { c } = a.goals.reduce((x, y) => (y.w > x.w ? y : x));
    const edge = Math.round(frame < c.from ? c.from : c.to);
    let whole = bends.get(edge);
    if (!whole) bends.set(edge, (whole = bendFor(aimsAt(edge))));
    const [lean, twist, drop, ahead] = [whole.lean, whole.twist, whole.drop, whole.ahead].map(
      (x) => x * a.most,
    );
    return { lean, twist, drop, ahead, way: whole.way };
  };

  for (let i = 0; i < n; i++) {
    const frame = from + i;
    const aims = aimsAt(frame);
    const { pose, was, goals, most, yaw, pitch } = aims;
    for (const g of goals) strength.set(g.S, [...(strength.get(g.S) ?? []), g.w]);
    if (most <= 0) {
      poses.push({ rot: { ...pose.rot }, hips: pose.hips });
      continue;
    }
    const bend = bendAt(frame, aims);
    let shown = bentPose(b, pose, was, bend, legs && bend.lean !== 0, [yaw, pitch]);
    // a face that would dip into the thing stays back
    for (let pass = 0; pass < 3; pass++) {
      let deep = 0;
      for (const g of goals) {
        if (!g.c.nearest || g.w <= 0) continue;
        const head = deltaOf(b, shown.posed, 'head');
        const mid = transformPoint3(head, b.skull.at);
        const near = g.c.nearest(transformPoint3(f.world(frame), mid), frame);
        if (!near) continue;
        const local = vsub(transformPoint3(invert4(head), transformPoint3(inverse(frame), near)), b.skull.at);
        const r = b.skull.r.map((x) => x + 0.012 * b.height);
        const inside = 1 - Math.hypot(local[0] / r[0], local[1] / r[1], local[2] / r[2]);
        deep = Math.max(deep, inside * r[1] * g.w);
      }
      if (deep <= 0) break;
      bend.lean = Math.max(-16, bend.lean - (0.9 * deep) / (T + 0.12 * b.height) / DEG);
      shown = bentPose(b, pose, was, bend, legs, [yaw, pitch]);
    }
    mostLean = Math.max(mostLean, bend.lean);
    mostGaze = Math.max(mostGaze, Math.abs(yaw), Math.abs(pitch));
    if (legs && bend.lean !== 0) usedLegs = true;
    if (bend.lean !== 0) bent = true;
    const rot = shown.rot;
    // arms that reach for nothing stay as they are on the chest
    for (const g of goals) {
      if (g.w <= 0) continue;
      const arm = armTo(b, shown.posed, g.S, g.g, g.c, was, pose);
      const k = smooth(g.w / 0.45);
      for (const bone of Object.keys(arm)) rot[bone] = mixRot(pose.rot[bone] ?? [0, 0, 0], arm[bone], k);
      if (g.w === 1 && frame >= g.c.from && frame <= g.c.to) {
        const hand = shown.posed.get(`hand.${g.S}`)!;
        const at = touches(b, hand, g.S, touchOf(g.c), g.c.how === 'tip' ? 0 : PALM * b.height + g.g.radius);
        errors.set(g.S, Math.max(errors.get(g.S) ?? 0, length3(vsub(at, g.g.point)) * f.size(frame)));
      }
      if (b.skeleton && g.c.how !== 'tip') {
        let shape = fingers.get(g.S);
        if (!shape) {
          const name: HandShape = o.shape ?? (g.c.how === 'grip' ? 'grip' : 'flat');
          const thick = g.g.radius / b.handLen;
          shape = anglesToRotations(
            b.skeleton,
            g.S,
            HAND_SHAPES[name],
            name === 'grip' ? clamp(1.15 - 1.6 * thick, 0.55, 1.08) : 1,
          );
          fingers.set(g.S, shape);
        }
        // open on the way, closed once it is there
        const close = smooth((g.w - 0.55) / 0.45);
        for (const [bone, r] of Object.entries(shape))
          rot[bone] = mixRot(pose.rot[bone] ?? [0, 0, 0], r, close);
      }
    }
    poses.push({ rot, hips: shown.hips });
  }

  const bones: string[] = [];
  if (usedLegs)
    bones.push('hips', ...SIDES.flatMap((S) => [`thigh.${S}`, `shin.${S}`, `foot.${S}`, `toe.${S}`]));
  if (bent || mostGaze > 0.3) bones.push('spine', 'chest', 'neck', 'head');
  for (const S of hands.keys()) {
    bones.push(`upper_arm.${S}`, `forearm.${S}`, `hand.${S}`);
    bones.push(...Object.keys(fingers.get(S) ?? {}));
  }
  const have = bones.filter((x) => b.parent.has(x));
  easeSnaps(poses, 1 / doc.getScene().fps);
  const written = writePoses(doc, f, have, from, poses, {
    name: o.label ?? 'reach',
    strip: f.under.strips,
  });
  // an arm that carries something leaves its carrying posture
  for (const [S, t] of hands) {
    const [first, last] = [t.contacts[0], t.contacts[t.contacts.length - 1]];
    freeHeldArm(doc, meta.id, S, Math.max(from, first.from - come), Math.min(to, last.to + go));
  }
  refreshAttached(doc, meta.id);

  const out: ReachResult = {
    actor: meta.name,
    frames: [from, to],
    hands: [...hands].map(([S, t]) => ({
      hand: S === 'L' ? 'left' : 'right',
      frames: [Math.round(t.contacts[0].from), Math.round(t.contacts[t.contacts.length - 1].to)],
      misses_m: Math.round((errors.get(S) ?? 0) * 1000) / 1000,
    })),
    lean_deg: Math.round(mostLean),
    ...written,
    warnings,
  };
  const worst = Math.max(...out.hands.map((h) => h.misses_m));
  if (worst > 0.03) {
    const c = o.contacts[0];
    out.stand = standFor(f, c.goal(c.from), c.from, hands.size > 1 ? null : c.hand, c.clear);
    warnings.push(
      `The hand stays ${(worst * 100).toFixed(0)} cm short of it: ${meta.name} reaches it from [${out.stand.at.join(', ')}] facing ${out.stand.facing_deg}° (desk.actor_move, desk.actor_face)`,
    );
  }
  return out;
}

/**
 * Where somebody stands to have a place easily in reach: before the side it faces to, else on the side they are; round
 * the thing when that has no room for them there.
 */
export function standFor(
  f: Figure,
  g: HandGoal,
  frame: number,
  S: Side | null,
  clear?: HandContact['clear'],
): { at: [number, number]; facing_deg: number } {
  const b = f.body;
  const k = f.size(frame);
  const m = f.world(frame);
  const flat = (v: Readonly<Vec3>): Vec3 => [v[0], v[1], 0];
  let first = g.normal && !g.axis ? flat(g.normal) : ([0, 0, 0] as Vec3);
  if (length3(first) < 0.5) first = flat(vsub([m[12], m[13], 0], g.point));
  first = length3(first) > 1e-4 ? normalize3(first) : [0, -1, 0];
  const shoulder = b.joint('upper_arm.L')[2] * k + m[14];
  const arm = 0.8 * (b.armLen + 0.4 * b.handLen) * k;
  const high = g.point[2] - shoulder;
  const far = Math.sqrt(Math.max((0.35 * arm) ** 2, arm * arm - high * high));
  const aside = S ? -sideSign(S) * 0.8 * b.joint('upper_arm.L')[0] * k : 0;
  const round = (v: number) => Math.round(v * 1000) / 1000;
  const from = (turn: number, more = 0) => {
    const out = transformDirection3(axisAngle4(UP, turn * DEG), first);
    // whoever looks along −out has its left at out turned a quarter
    const at = vadd(vadd(g.point, vscale(out, far + more * arm)), vscale([out[1], -out[0], 0], aside));
    const yaw = Math.atan2(-out[0], out[1]);
    return {
      at: [round(at[0]), round(at[1])] as [number, number],
      facing_deg: Math.round((yaw / DEG) * 10) / 10,
    };
  };
  // near enough to stand upright, else as far as a bent back reaches
  for (const more of [0, 0.3, 0.6, 0.9])
    for (const turn of [0, 40, -40, 80, -80, 120, -120, 160, -160]) {
      const s = from(turn, more);
      if (!clear || clear(s.at, m[14], b.height * k)) return s;
    }
  return from(0);
}

/** Writes poses, one a frame, on bones of a figure: as keys over what is there, or as a strip over its strips. */
export function writePoses(
  doc: SceneDoc,
  f: Figure,
  bones: readonly string[],
  from: number,
  poses: readonly BodyPose[],
  o: { name: string; strip: boolean },
): Pick<ReachResult, 'keys' | 'as' | 'strip'> {
  const { body: b, meta } = f;
  const before = poses[0];
  const legBone = /^(?:hips|thigh|shin|foot|toe)/;
  const tracks: {
    bone: string;
    path: 'location' | 'rotation_euler';
    index: number;
    v: number[];
    tol: number;
  }[] = [];
  for (const bone of bones) {
    const v = continuous(poses, bone, before.rot[bone] ?? [0, 0, 0]);
    for (let i = 0; i < 3; i++)
      tracks.push({
        bone,
        path: 'rotation_euler',
        index: i,
        v: v.map((x) => x[i]),
        tol: legBone.test(bone) ? LEG_TOLERANCE : ANGLE_TOLERANCE,
      });
  }
  if (bones.includes('hips')) {
    const v = poses.map((p) => transformDirection3(b.inv.get('hips')!, p.hips));
    for (let i = 0; i < 3; i++)
      tracks.push({
        bone: 'hips',
        path: 'location',
        index: i,
        v: v.map((x) => x[i]),
        tol: 0.0006 * b.height,
      });
  }
  if (o.strip) {
    const arm = doc.getArmature(meta.armature)!;
    const channels: ActionChannel[] = tracks.map((t) => ({
      target: 'OBJECT',
      path: poseBonePath(t.bone, t.path),
      index: t.index,
      keyframes: [],
      extrapolation: 'CONSTANT',
      samples: encodeSamples(t.v),
    }));
    const made: ActionData = {
      id: newId(),
      name: `${o.name} (${meta.name})`,
      channels,
      frame_start: 1,
      frame_end: poses.length,
      rig: rigKind(arm),
      rig_size: rigSize(arm),
      use_cyclic: false,
      tags: ['reach'],
      description: 'Hands at the place they reach for.',
    };
    const action = doc.getAction(doc.addAction(made, made.id))!;
    const p = placeStrip(doc, doc.getObject(meta.id)!, action, {
      frame: from,
      extrapolation: 'NOTHING',
      own_keys: 'PUSH_DOWN',
      blend_in: 0,
      blend_out: 0,
    });
    return {
      keys: 0,
      as: 'strip',
      strip: { track: p.track.name, strip: p.strip.name, action: action.name },
    };
  }
  let keys = 0;
  for (const t of tracks)
    keys += writeValues(
      doc,
      { target_id: meta.id, path: poseBonePath(t.bone, t.path), index: t.index },
      from,
      t.v,
      t.tol,
    );
  return { keys, as: 'keys' };
}
