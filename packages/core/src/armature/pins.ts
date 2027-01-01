import type { ArmatureData, PoseBone, PosePin } from '../doc/types';
import type { Mat4, Vec3 } from '../math/types';
import { axisAngle4, fromQuat4, invert4, multiply4 } from '../math/mat4';
import {
  add3,
  cross3,
  dot3,
  length3,
  lerp3,
  normalize3,
  scale3,
  sub3,
  transformDirection3,
  transformPoint3,
} from '../math/vec3';
import { slerpQuat } from '../math/quat';
import { eulerToMatrix, matrixToStoredEuler, normalizedAxes, quatFromMatrix } from '../constraints/math';
import { boneRestMatrix, rotateAbout, rotationPart } from './bone-math';
import { PoseEdit, type Limb } from './pose-transform';
import type { PoseEvaluation } from './pose';
import type { ArmaturePose, PoseBoneMatrix } from './types';

/*
 * Contacts that last: parts of a body held at places for some frames, solved over the pose that keys, clips and
 * constraints give. Hips first, then the trunk comes along as far as arms and legs are too short, then elbows and
 * knees, then hands and feet; feet nobody has pinned stay where the pose had them when the hips give way. The result is the
 * channels of the bones that changed: who evaluates them gets the pose, in any frame alone.
 */

/** Joints a part may name instead of a bone: the head of the lower bone of a limb. */
const JOINTS: Readonly<Record<string, string>> = {
  'elbow.L': 'forearm.L',
  'elbow.R': 'forearm.R',
  'knee.L': 'shin.L',
  'knee.R': 'shin.R',
};

/** The parts of a person that can be pinned, in the order they are solved. */
export const PIN_PARTS = [
  'hips',
  'elbow.L',
  'elbow.R',
  'knee.L',
  'knee.R',
  'hand.L',
  'hand.R',
  'foot.L',
  'foot.R',
] as const;

/** The bone a part belongs to. */
export const pinBone = (part: string): string => (Object.hasOwn(JOINTS, part) ? JOINTS[part] : part);

/** How much a pin holds at a frame, 0 … 1. */
export function pinWeight(
  p: Pick<PosePin, 'from' | 'until' | 'ease_in' | 'ease_out'>,
  frame: number,
): number {
  const u =
    frame < p.from
      ? p.ease_in > 0
        ? 1 - (p.from - frame) / p.ease_in
        : 0
      : frame > p.until
        ? p.ease_out > 0
          ? 1 - (frame - p.until) / p.ease_out
          : 0
        : 1;
  return u <= 0 ? 0 : u * u * (3 - 2 * u);
}

/** A pin at one frame, in the space of the armature. */
export interface PinGoal {
  pin: PosePin;
  weight: number;
  at: Vec3;
  /** How the part is turned (a rotation); null: as the pose has it. */
  turn: Mat4 | null;
}

/** The place and the turn of a pin whose target stands at `target`, in the space of whoever `target` is given in. */
export function pinPlace(pin: PosePin, target: Readonly<Mat4>): { at: Vec3; turn: Mat4 | null } {
  return {
    at: transformPoint3(target, pin.place),
    turn: pin.turn && multiply4(normalizedAxes(target as Mat4), eulerToMatrix(pin.turn)),
  };
}

/** How near to its full length an arm is taken before the body comes along, and how far a leg. */
const ARM_LONG = 0.94;
const LEG_LONG = 0.985;
const LEG_MOST = 0.996;
/** The stretch over which that begins, in lengths of the limb. */
const ARM_SOFT = 0.08;
const LEG_SOFT = 0.004;
/** So far the body comes along with all of what is missing, and never farther than this, in lengths of the limb. */
const GOES = 0.3;
const FARTHEST = 0.6;
const ROUNDS = 10;
/** What of a missing length the back leans for; the hips go the rest. */
const LEANS = 0.55;
/** What of a lean the neck takes back, so that the face stays where it looked. */
const HEAD_STAYS = 0.7;
/** What of a turn of the hand about the forearm the forearm takes over. */
const FOREARM = 0.5;

const HEAD = /^(?:neck|head)(?![a-z])/i;
const ROOT = /^(?:root|hips|pelvis|center|cog)(?![a-z])/i;
const FOOT = /^(?:foot|paw|ankle)(?![a-z])/i;
const LEG = /thigh|shin|leg|calf|foot|ankle/i;

interface PinnedLimb {
  limb: Limb;
  goal: PinGoal | null;
  /** Where the wrist or ankle goes, and how hand or foot are turned (with their scale). */
  at: Vec3;
  heading: Mat4;
  leg: boolean;
  long: number;
  had: number;
  /** How far the body may come along. */
  give: number;
}

interface PinnedJoint {
  limb: Limb;
  goal: PinGoal;
  at: Vec3;
  give: number;
}

const rests = new WeakMap<
  object,
  Map<string, { rest: Mat4; length: number; parent: string | null; bone: ArmatureData['bones'][number] }>
>();

function restsOf(arm: ArmatureData) {
  let known = rests.get(arm.bones);
  if (!known) {
    known = new Map();
    for (const b of arm.bones) {
      const { matrix, length } = boneRestMatrix(b.head, b.tail, b.roll);
      known.set(b.name, { rest: matrix, length, parent: b.parent ?? null, bone: b });
    }
    rests.set(arm.bones, known);
  }
  return known;
}

/** What a part hangs on, from the topmost bone to its own; empty: the armature has no such bone. */
function above(all: ReturnType<typeof restsOf>, bone: string): string[] {
  const out: string[] = [];
  for (
    let n: string | null = all.has(bone) ? bone : null;
    n && !out.includes(n);
    n = all.get(n)?.parent ?? null
  )
    out.unshift(n);
  return out;
}

/** A matrix's turn moved a share of the way to another one, keeping its scale. */
function turnedTo(m: Readonly<Mat4>, to: Readonly<Mat4>, w: number): Mat4 {
  const r = normalizedAxes(m as Mat4);
  const q = w >= 1 ? to : fromQuat4(slerpQuat(quatFromMatrix(r), quatFromMatrix(to), w));
  const out = [...m] as Mat4;
  for (let c = 0; c < 3; c++) {
    const l = Math.hypot(m[c * 4], m[c * 4 + 1], m[c * 4 + 2]);
    for (let k = 0; k < 3; k++) out[c * 4 + k] = q[c * 4 + k] * l;
  }
  return out;
}

/** How much of a distance is too far: 0 up to `long` less the soft stretch, then growing into all that is beyond. */
function tooFar(d: number, long: number, soft: number): number {
  const x = d - (long - soft / 2);
  return x <= 0 ? 0 : x < soft ? (x * x) / (2 * soft) : x - soft / 2;
}

/**
 * Poses a body so that its parts are where the pins have them. `bones`: the channels and constraints the pose is made
 * of; `pose`: its evaluation. `still`: hips and back stay as they are (what is pinned to hangs from this very body).
 * Returns the bones with the channels that give the pinned pose; constraints on the limbs are resolved in them.
 */
export function solvePins(
  arm: ArmatureData,
  bones: Readonly<Record<string, PoseBone>>,
  pose: Pick<PoseEvaluation, 'bone'>,
  goals: readonly PinGoal[],
  still: boolean,
): Record<string, PoseBone> {
  const all = restsOf(arm);
  // only what the pins move is read: a bone that looks at something may hang on what is solved here
  const need: string[] = [];
  const take = (names: readonly string[]) => {
    for (const n of names) if (!need.includes(n)) need.push(n);
  };
  for (const g of goals) take(above(all, pinBone(g.pin.part)));
  const end = (joint: string) =>
    [...all].find(
      ([, b]) => b.parent === joint && /^(?:hand|foot|paw|wrist|ankle)(?![a-z])/i.test(b.bone.name),
    )?.[0];
  for (const g of goals)
    if (pinBone(g.pin.part) !== g.pin.part) {
      const e = end(pinBone(g.pin.part));
      if (e) take([e]);
    }
  if (!need.length) return bones as Record<string, PoseBone>;
  const legs = [...all.keys()].filter((n) => FOOT.test(n));
  for (const n of legs) take(above(all, n));
  const order = arm.bones.map((b) => b.name);

  const made: ArmaturePose = { bones: new Map<string, PoseBoneMatrix>(), order: [] };
  const start: Record<string, PoseBone> = {};
  const free = new Set<string>();
  for (const name of sorted(need, all, order)) {
    const b = all.get(name)!;
    const at = pose.bone(name);
    if (!at) continue;
    made.order.push(name);
    made.bones.set(name, {
      name,
      parent: b.parent,
      rest: b.rest,
      matrix: at.matrix,
      length: at.length,
      head: [at.matrix[12], at.matrix[13], at.matrix[14]],
      tail: transformPoint3(at.matrix, [0, at.length, 0]),
    });
    const own = Object.hasOwn(bones, name) ? bones[name] : undefined;
    if (own) start[name] = own;
    if (own?.constraints?.some((c) => !c.mute && c.influence > 0)) free.add(name);
  }
  const edit = new PoseEdit(arm.bones, made, start);
  // what constraints give is taken as channels: a bone below them moves with what is seen
  for (const name of free)
    edit.setMatrix(name, made.bones.get(name)!.matrix, ['location', 'rotation_euler', 'scale']);

  solve(edit, all, goals, still);

  const out: Record<string, PoseBone> = { ...bones };
  for (const [name, c] of edit.changed)
    out[name] = {
      ...(Object.hasOwn(bones, name) ? bones[name] : {}),
      ...c,
      ...(free.has(name) ? { constraints: [] } : {}),
    };
  for (const g of goals) {
    if (!g.pin.below) continue;
    for (const [name, r] of Object.entries(g.pin.below)) {
      if (!all.has(name)) continue;
      const had = out[name] ?? { location: [0, 0, 0], rotation_euler: [0, 0, 0], scale: [1, 1, 1] };
      out[name] = { ...had, rotation_euler: lerp3(had.rotation_euler, r, g.weight) };
    }
  }
  return out;
}

function sorted(names: string[], all: ReturnType<typeof restsOf>, order: string[]): string[] {
  const depth = (n: string) => above(all, n).length;
  const at = new Map(order.map((n, i) => [n, i]));
  return [...names].sort((a, b) => depth(a) - depth(b) || at.get(a)! - at.get(b)!);
}

function solve(
  edit: PoseEdit,
  all: ReturnType<typeof restsOf>,
  goals: readonly PinGoal[],
  still: boolean,
): void {
  const has = (g: PinGoal) => edit.has(pinBone(g.pin.part));
  const root = (n: string) => ROOT.test(n) || !edit.parent(n);
  for (const g of goals) {
    const { part } = g.pin;
    if (!has(g) || !root(pinBone(part))) continue;
    const m = edit.matrix(part);
    const to = g.turn ? turnedTo(m, g.turn, g.weight) : ([...m] as Mat4);
    const at = lerp3(transformPoint3(m, g.pin.point), g.at, g.weight);
    const off = transformDirection3(to, g.pin.point);
    [to[12], to[13], to[14]] = sub3(at, off);
    edit.setMatrix(part, to, ['location', 'rotation_euler']);
  }
  const rootPinned = goals.some((g) => has(g) && root(pinBone(g.pin.part)));

  const limbs = new Map<string, PinnedLimb>();
  const joints: PinnedJoint[] = [];
  const spanOf = (l: Limb) => {
    const [a, b, c] = [edit.head(l.upper), edit.head(l.lower), edit.head(l.end)];
    return { full: length3(sub3(b, a)) + length3(sub3(c, b)), had: length3(sub3(c, a)) };
  };
  for (const g of goals) {
    if (!has(g) || root(pinBone(g.pin.part))) continue;
    const bone = pinBone(g.pin.part);
    if (bone !== g.pin.part) {
      const e = edit.children(bone).find((n) => edit.limb(n));
      const limb = e && edit.limb(e);
      const before = joints.find((j) => j.limb.lower === bone);
      if (!limb) continue;
      const at = lerp3(before?.at ?? edit.head(bone), g.at, g.weight);
      if (before) before.at = at;
      else joints.push({ limb, goal: g, at, give: g.pin.give ?? 1 });
      continue;
    }
    const limb = edit.limb(bone);
    if (!limb) continue;
    const old = limbs.get(bone);
    const m = old ? old.heading : edit.matrix(bone);
    const from = old ? add3(old.at, transformDirection3(m, g.pin.point)) : transformPoint3(m, g.pin.point);
    const heading = g.turn ? turnedTo(m, g.turn, g.weight) : m;
    const at = sub3(lerp3(from, g.at, g.weight), transformDirection3(heading, g.pin.point));
    const { full, had } = spanOf(limb);
    limbs.set(bone, {
      limb,
      goal: g,
      at,
      heading,
      leg: LEG.test(limb.upper + limb.lower + limb.end),
      long: full,
      had,
      give: Math.max(old?.give ?? 0, g.pin.give ?? 1),
    });
  }

  // feet that nobody holds: they stay when the hips come along
  const feet: PinnedLimb[] = [];
  for (const limb of edit.limbs())
    if (!limbs.has(limb.end) && LEG.test(limb.upper + limb.lower + limb.end)) {
      const { full, had } = spanOf(limb);
      feet.push({
        limb,
        goal: null,
        at: edit.head(limb.end),
        heading: edit.matrix(limb.end),
        leg: true,
        long: full,
        had,
        give: 1,
      });
    }

  const moved = !still && comeAlong(edit, all, [...limbs.values()], joints, feet, rootPinned);

  for (const j of joints) edit.aim(j.limb.upper, edit.head(j.limb.lower), j.at);
  for (const l of limbs.values()) {
    const held = joints.some((j) => j.limb.end === l.limb.end);
    if (held) {
      edit.aim(l.limb.lower, edit.head(l.limb.end), l.at);
      face(edit, l.limb.end, l.heading);
    } else reach(edit, l);
  }
  if (moved) for (const f of feet) reach(edit, f);
}

function face(edit: PoseEdit, bone: string, heading: Readonly<Mat4>): void {
  const m = [...heading] as Mat4;
  [m[12], m[13], m[14]] = edit.head(bone);
  edit.setMatrix(bone, m, ['rotation_euler']);
}

/** How far a bone is turned about its own length against the one it hangs on. */
function twist(edit: PoseEdit, lower: string, bone: string): number {
  const q = quatFromMatrix(
    multiply4(invert4(rotationPart(edit.matrix(lower))), rotationPart(edit.matrix(bone))),
  );
  return 2 * Math.atan2(q[1], q[3]);
}

const wrapped = (a: number): number => Math.atan2(Math.sin(a), Math.cos(a));

/** Brings a hand or a foot to its place; the forearm turns with the hand. */
function reach(edit: PoseEdit, l: PinnedLimb): void {
  const { lower, end } = l.limb;
  const was = l.leg ? 0 : twist(edit, lower, end);
  edit.reach(l.limb, l.at, l.heading, l.had);
  if (l.leg) return;
  const by = wrapped(twist(edit, lower, end) - was);
  // half a turn could go either way round: there it is left to the wrist
  const share = FOREARM * by * Math.min(1, (Math.PI - Math.abs(by)) / 0.6);
  if (Math.abs(share) < 1e-9) return;
  const m = edit.matrix(lower);
  edit.turn(lower, axisAngle4(normalize3([m[4], m[5], m[6]]), share));
  face(edit, end, l.heading);
}

/** Has hips and back come along as far as limbs are too short. Tells whether the hips moved. */
function comeAlong(
  edit: PoseEdit,
  all: ReturnType<typeof restsOf>,
  limbs: readonly PinnedLimb[],
  joints: readonly PinnedJoint[],
  feet: readonly PinnedLimb[],
  rootPinned: boolean,
): boolean {
  interface Pull {
    upper: string;
    to: Vec3;
    leg: boolean;
    /** The vector from where the root of the limb is to where it should be. */
    lack: () => Vec3;
  }
  const pulls: Pull[] = [];
  for (const l of [...limbs, ...feet]) {
    if (joints.some((j) => j.limb.end === l.limb.end)) continue;
    const { upper } = l.limb;
    const long = l.leg
      ? Math.min(LEG_MOST, Math.max(LEG_LONG, l.had / l.long)) * l.long
      : Math.min(0.999, Math.max(ARM_LONG, l.had / l.long)) * l.long;
    const soft = (l.leg ? LEG_SOFT : Math.min(ARM_SOFT, 2 * (1 - long / l.long))) * l.long;
    const far = (to: Vec3) => tooFar(length3(sub3(to, edit.head(upper))), long, soft);
    // beyond what a body bends for, it goes only part of the way
    const e = far(l.at) * l.give;
    const [all, rest] = [GOES * l.long, (FARTHEST - GOES) * l.long];
    const go = e <= all ? e : all + rest * Math.tanh((e - all) / rest);
    const first = edit.head(upper);
    const dir = length3(sub3(l.at, first)) > 1e-9 ? normalize3(sub3(l.at, first)) : ([0, 0, 1] as Vec3);
    const to = sub3(l.at, scale3(dir, far(l.at) - go));
    pulls.push({
      upper,
      to,
      leg: l.leg,
      lack: () => {
        const way = sub3(to, edit.head(upper));
        const d = length3(way);
        return d > 1e-9 ? scale3(way, tooFar(d, long, soft) / d) : [0, 0, 0];
      },
    });
  }
  for (const j of joints) {
    const { upper, lower } = j.limb;
    const l = length3(sub3(edit.head(lower), edit.head(upper)));
    pulls.push({
      upper,
      to: j.at,
      leg: LEG.test(upper + lower),
      lack: () => {
        const way = sub3(j.at, edit.head(upper));
        const d = length3(way);
        return d > 1e-9 ? scale3(way, (j.give * (d - l)) / d) : [0, 0, 0];
      },
    });
  }
  const trunk = (upper: string): string[] => {
    const out: string[] = [];
    for (let n = edit.parent(upper); n && !ROOT.test(n) && edit.parent(n); n = edit.parent(n)) out.unshift(n);
    return out;
  };
  const rootOf = (upper: string): string => {
    let n = upper;
    while (!ROOT.test(n) && edit.parent(n)) n = edit.parent(n)!;
    return n;
  };
  const top = new Set(pulls.filter((p) => !p.leg).flatMap((p) => trunk(p.upper).slice(0, 2)));
  const before = new Map([...top].map((n) => [n, edit.matrix(n)]));
  let moved = false;
  for (let i = 0; i < ROUNDS; i++) {
    let some = false;
    for (const p of pulls) {
      const lack = p.lack();
      if (length3(lack) < 1e-7) continue;
      some = true;
      const back = p.leg ? [] : trunk(p.upper);
      const hips = rootOf(p.upper);
      const lean = back.length ? (rootPinned ? 1 : LEANS) : 0;
      if (lean) {
        // each bone of the back a part, the lower ones as much as the upper
        for (const n of back) {
          const at = edit.head(n);
          const arm = sub3(edit.head(p.upper), at);
          const l2 = dot3(arm, arm);
          if (l2 < 1e-8) continue;
          const axis = scale3(cross3(arm, lack), lean / (back.length * l2));
          const angle = length3(axis);
          if (angle > 1e-9) edit.turn(n, axisAngle4(normalize3(axis), Math.min(0.5, angle)));
        }
      }
      if (!rootPinned) {
        const m = [...edit.matrix(hips)] as Mat4;
        for (let k = 0; k < 3; k++) m[12 + k] += lack[k] * (lean ? 1 - lean : 1);
        edit.setMatrix(hips, m, ['location']);
        moved = true;
      }
    }
    if (!some) break;
  }
  for (const n of top) keepHead(edit, all, n, before.get(n)!);
  return moved;
}

/** Turns the neck back by part of what the bone it stands on has leaned. */
function keepHead(
  edit: PoseEdit,
  all: ReturnType<typeof restsOf>,
  chest: string,
  before: Readonly<Mat4>,
): void {
  for (const [name, b] of all) {
    if (b.parent !== chest || !HEAD.test(name)) continue;
    const to = multiply4(invert4(all.get(chest)!.rest), b.rest);
    const [was, now] = [multiply4(before, to), multiply4(edit.matrix(chest), to)];
    const c = edit.channels(name);
    const own = eulerToMatrix(c.rotation_euler);
    const kept = multiply4(multiply4(invert4(rotationPart(now)), rotationPart(was)), own);
    const r = fromQuat4(slerpQuat(quatFromMatrix(own), quatFromMatrix(kept), HEAD_STAYS));
    edit.changed.set(name, { ...c, rotation_euler: matrixToStoredEuler(r, c.rotation_euler) });
  }
}

/** The channels of a pose that pins change, as data paths; whoever bakes a pose takes them too. */
export function pinnedChannels(arm: ArmatureData, pins: readonly PosePin[]): string[] {
  const all = restsOf(arm);
  const turned = new Set<string>();
  const moved = new Set<string>();
  const legs = [...all.keys()].filter((n) => FOOT.test(n));
  for (const p of pins) {
    const bone = pinBone(p.part);
    const ends =
      bone === p.part ? [bone] : [bone, ...[...all].flatMap(([n, b]) => (b.parent === bone ? n : []))];
    for (const b of [...ends, ...legs]) for (const n of above(all, b)) (ROOT.test(n) ? moved : turned).add(n);
    for (const n of Object.keys(p.below ?? {})) if (all.has(n)) turned.add(n);
  }
  for (const [n, b] of all) if (HEAD.test(n) && b.parent && turned.has(b.parent)) turned.add(n);
  const path = (n: string, channel: string) => `pose.bones[${JSON.stringify(n)}].${channel}`;
  return [...moved]
    .map((n) => path(n, 'location'))
    .concat([...turned, ...moved].map((n) => path(n, 'rotation_euler')));
}
