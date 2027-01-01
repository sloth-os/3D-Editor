import type { BoneData } from '../doc/types';
import { defaultBone } from '../doc/defaults';
import type { Vec3 } from '../math/types';
import { boneRestMatrix, rollFromZAxis } from './bone-math';
import { uniqueBoneName } from './edit';
import { otherSide } from './weight-paint';

/*
 * Editing the bones of a skeleton at rest: moving their ends, adding, dividing, mirroring, joining and
 * turning them. Every function takes a list of bones and returns a new one, so that a viewport shows with
 * them what an operator (operators/bone-edit.ts) then writes. Points are in armature space.
 *
 * The head of a connected bone and the tail of its parent are one joint. A bone that is turned takes its
 * X and Z axes along by the shortest way, so that it does not twist.
 */

export type BoneEndName = 'HEAD' | 'TAIL';
/** One end of a bone. */
export interface BoneEnd {
  bone: string;
  end: BoneEndName;
}
/** Where the ends of bones go; an end that is not named stays, or follows the joint it belongs to. */
export type BoneMoves = Readonly<Record<string, { head?: Readonly<Vec3>; tail?: Readonly<Vec3> }>>;

export const MIN_BONE_LENGTH = 1e-6;

const copy = (v: Readonly<Vec3>): Vec3 => [v[0], v[1], v[2]];
const minus = (a: Readonly<Vec3>, b: Readonly<Vec3>): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: Readonly<Vec3>, b: Readonly<Vec3>) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const mix = (a: Readonly<Vec3>, b: Readonly<Vec3>, t: number): Vec3 =>
  [0, 1, 2].map((k) => a[k]! + (b[k]! - a[k]!) * t) as Vec3;
const same = (a: Readonly<Vec3>, b: Readonly<Vec3>) => a[0] === b[0] && a[1] === b[1] && a[2] === b[2];

export const boneLength = (b: Pick<BoneData, 'head' | 'tail'>): number => {
  const d = minus(b.tail, b.head);
  return Math.sqrt(dot(d, d));
};

/** Names of bones too short to have a direction. */
export const shortBones = (bones: readonly BoneData[]): string[] =>
  bones.filter((b) => !(boneLength(b) >= MIN_BONE_LENGTH)).map((b) => b.name);

/** The bones below one, at any depth. */
export function bonesUnder(bones: readonly BoneData[], name: string): Set<string> {
  const out = new Set<string>();
  for (let grown = true; grown;) {
    grown = false;
    for (const b of bones)
      if (b.parent !== null && !out.has(b.name) && (b.parent === name || out.has(b.parent))) {
        out.add(b.name);
        grown = true;
      }
  }
  return out;
}

/** Direction of a bone's Z axis at rest. */
export function boneZAxis(b: Pick<BoneData, 'head' | 'tail' | 'roll'>): Vec3 {
  const m = boneRestMatrix(b.head, b.tail, b.roll).matrix;
  return [m[8]!, m[9]!, m[10]!];
}

/** The roll with which a bone laid from `head` to `tail` has turned by the shortest way from where it was. */
export function rollKept(
  b: Pick<BoneData, 'head' | 'tail' | 'roll'>,
  head: Readonly<Vec3>,
  tail: Readonly<Vec3>,
): number {
  const before = minus(b.tail, b.head);
  const after = minus(tail, head);
  const l = Math.sqrt(dot(before, before) * dot(after, after));
  // (moved or stretched only: the number stays to the last digit)
  if (!(l > 0) || dot(before, after) / l > 1 - 1e-14) return b.roll;
  const from = before.map((x) => x / Math.sqrt(dot(before, before))) as Vec3;
  const to = after.map((x) => x / Math.sqrt(dot(after, after))) as Vec3;
  const z = boneZAxis(b);
  const half = [from[0] + to[0], from[1] + to[1], from[2] + to[2]] as Vec3;
  const k = 1 + dot(from, to);
  const f = k > 1e-9 ? dot(to, z) / k : 0;
  return rollFromZAxis(head, tail, [z[0] - half[0] * f, z[1] - half[1] * f, z[2] - half[2] * f]);
}

/**
 * Bones with some of their ends moved. The ends of a joint go together: a connected child follows the tail
 * of its parent, the parent's tail (and what else is connected to it) follows a connected head. Where a
 * parent's tail and its child's head are both given and lie apart, they are no longer connected; `loosened`
 * names those children.
 */
export function moveBoneEnds(
  bones: readonly BoneData[],
  moves: BoneMoves,
): { bones: BoneData[]; loosened: string[] } {
  const out = bones.map((b) => ({ ...b, head: copy(b.head), tail: copy(b.tail) }));
  const at = new Map(out.map((b) => [b.name, b]));
  const to = (name: string) => (Object.hasOwn(moves, name) ? moves[name] : undefined);
  const given = new Set<BoneData>();
  for (const b of out) {
    const m = to(b.name);
    if (m?.head) b.head = copy(m.head);
    if (m?.tail) b.tail = copy(m.tail);
    if (m?.tail) given.add(b);
  }
  // heads that were moved take the tail they hang on along
  for (const b of out) {
    const parent = b.use_connect && b.parent !== null ? at.get(b.parent) : undefined;
    if (!parent || given.has(parent) || !to(b.name)?.head) continue;
    parent.tail = copy(b.head);
    given.add(parent);
  }
  const loosened: string[] = [];
  for (const b of out) {
    const parent = b.use_connect && b.parent !== null ? at.get(b.parent) : undefined;
    if (!parent) continue;
    if (!to(b.name)?.head) b.head = copy(parent.tail);
    else if (Math.sqrt(dot(minus(b.head, parent.tail), minus(b.head, parent.tail))) > MIN_BONE_LENGTH) {
      b.use_connect = false;
      loosened.push(b.name);
    } else b.head = copy(parent.tail);
  }
  out.forEach((b, i) => (b.roll = rollKept(bones[i]!, b.head, b.tail)));
  return { bones: out, loosened };
}

/** The joints of a skeleton: places where ends of bones lie, those that are connected as one. */
export function boneJoints(bones: readonly BoneData[]): { at: Vec3; ends: BoneEnd[] }[] {
  const out: { at: Vec3; ends: BoneEnd[] }[] = [];
  const tails = new Map<string, { at: Vec3; ends: BoneEnd[] }>();
  for (const b of bones) {
    const j = { at: copy(b.tail), ends: [{ bone: b.name, end: 'TAIL' as const }] };
    tails.set(b.name, j);
    out.push(j);
  }
  for (const b of bones) {
    const j = b.use_connect && b.parent !== null ? tails.get(b.parent) : undefined;
    if (j) j.ends.push({ bone: b.name, end: 'HEAD' });
    else out.push({ at: copy(b.head), ends: [{ bone: b.name, end: 'HEAD' }] });
  }
  return out;
}

/** Bones with the ends named taken through `map` (a move, turn or scaling), joints as one: for dragging. */
export function mapBoneEnds(
  bones: readonly BoneData[],
  ends: readonly BoneEnd[],
  map: (p: Readonly<Vec3>) => Vec3,
): BoneData[] {
  const at = new Map(bones.map((b) => [b.name, b]));
  const moves: Record<string, { head?: Vec3; tail?: Vec3 }> = Object.create(null);
  const put = (name: string, end: 'head' | 'tail', p: Vec3) => ((moves[name] ??= {})[end] = p);
  for (const e of ends) {
    const b = at.get(e.bone);
    if (!b) continue;
    const parent = b.use_connect && b.parent !== null ? at.get(b.parent) : undefined;
    if (e.end === 'TAIL') put(b.name, 'tail', map(b.tail));
    // (the joint is moved by one of its ends only)
    else if (parent) put(parent.name, 'tail', map(parent.tail));
    else put(b.name, 'head', map(b.head));
  }
  return moveBoneEnds(bones, moves).bones;
}

/**
 * The same with the other side going along (x → −x): what is moved of Arm.L is done to Arm.R as its mirror
 * image. Bones without a side in their names move alone.
 */
export function dragBoneEnds(
  bones: readonly BoneData[],
  ends: readonly BoneEnd[],
  map: (p: Readonly<Vec3>) => Vec3,
  mirror = false,
): BoneData[] {
  const moved = mapBoneEnds(bones, ends, map);
  if (!mirror) return moved;
  const at = new Map(moved.map((b) => [b.name, b]));
  const chosen = new Set(ends.map((e) => `${e.end} ${e.bone}`));
  const moves: Record<string, { head?: Vec3; tail?: Vec3 }> = Object.create(null);
  for (const e of ends) {
    const twin = otherSide(e.bone);
    const b = at.get(e.bone);
    if (!b || twin === e.bone || !at.has(twin) || chosen.has(`${e.end} ${twin}`)) continue;
    const k = e.end === 'HEAD' ? 'head' : 'tail';
    // (a joint of the middle that both arms hang on went already)
    const parent = k === 'head' && b.use_connect && b.parent !== null ? b.parent : null;
    if (parent !== null && otherSide(parent) === parent) continue;
    const [x, y, z] = b[k];
    (moves[twin] ??= {})[k] = [-x, y, z];
  }
  return moveBoneEnds(moved, moves).bones;
}

export interface ExtrudedBone {
  /** The bone it grows out of, and from which end of it. */
  from: string;
  end?: BoneEndName;
  /** Where its tail goes. */
  to: Readonly<Vec3>;
  name?: string;
  /** Joined to the bone it grows out of (from a TAIL; default true). */
  connect?: boolean;
}

/** A bone that grows out of the end of another; from a head it gets the parent of that bone. */
export function extrudeBone(
  bones: readonly BoneData[],
  e: ExtrudedBone,
): { bones: BoneData[]; name: string } {
  const from = bones.find((b) => b.name === e.from);
  if (!from) throw new Error(`bone "${e.from}" not found`);
  const tail = (e.end ?? 'TAIL') === 'TAIL';
  const name = uniqueBoneName(bones, e.name?.trim() || from.name);
  const start = tail ? from.tail : from.head;
  const made: BoneData = {
    ...from,
    ...defaultBone(name, copy(start), copy(e.to)),
    use_deform: from.use_deform,
    parent: tail ? from.name : from.parent,
    use_connect: tail && (e.connect ?? true),
  };
  // (its axes are those of the bone it goes on from, turned by the shortest way)
  made.roll = rollKept(from, made.head, made.tail);
  return { bones: [...bones, made], name };
}

/**
 * One bone divided into connected pieces of the same length. The first keeps the name (and with it the
 * keys); what hung on the bone hangs on the last. Returns the names of the pieces from head to tail.
 */
export function subdivideBone(
  bones: readonly BoneData[],
  name: string,
  cuts: number,
): { bones: BoneData[]; pieces: string[] } {
  const i = bones.findIndex((b) => b.name === name);
  if (i < 0) throw new Error(`bone "${name}" not found`);
  const whole = bones[i]!;
  const pieces: BoneData[] = [];
  const all = [...bones];
  for (let k = 0; k <= cuts; k++) {
    const last = pieces[k - 1];
    const radius = (t: number) => whole.head_radius + (whole.tail_radius - whole.head_radius) * t;
    const piece: BoneData = {
      ...whole,
      name: last ? uniqueBoneName(all, name) : name,
      parent: last ? last.name : whole.parent,
      use_connect: last ? true : whole.use_connect,
      head: last ? copy(last.tail) : copy(whole.head),
      tail: k === cuts ? copy(whole.tail) : mix(whole.head, whole.tail, (k + 1) / (cuts + 1)),
      head_radius: radius(k / (cuts + 1)),
      tail_radius: radius((k + 1) / (cuts + 1)),
    };
    pieces.push(piece);
    if (last) all.push(piece);
  }
  const end = pieces[cuts]!.name;
  const out = bones.flatMap((b, k) => {
    if (k === i) return pieces;
    return [b.parent === name ? { ...b, parent: end } : b];
  });
  return { bones: out, pieces: pieces.map((b) => b.name) };
}

/**
 * How the weight of a bone goes over to the pieces it was divided into, by where a vertex lies along it
 * (`along`: 0 head … 1 tail): evenly from the middle of one piece to the middle of the next, so that the
 * skin bends in a curve. One list for each piece; together they are `weights`.
 */
export function divideWeights(
  weights: ArrayLike<number>,
  along: ArrayLike<number>,
  pieces: number,
): Float32Array[] {
  const out = Array.from({ length: pieces }, () => new Float32Array(weights.length));
  for (let v = 0; v < weights.length; v++) {
    const t = Math.min(pieces - 1, Math.max(0, along[v]! * pieces - 0.5)) || 0;
    const k = Math.min(Math.max(0, pieces - 2), Math.floor(t));
    const f = t - k;
    out[k]![v] = weights[v]! * (1 - f);
    if (k + 1 < pieces) out[k + 1]![v] = weights[v]! * f;
  }
  return out;
}

/** The bone as its mirror image at x = 0, with the axes a mirrored bone has (X and Z turned the other way round it). */
export function mirroredBone(b: BoneData): Pick<BoneData, 'head' | 'tail' | 'roll'> {
  const flip = (v: Readonly<Vec3>): Vec3 => [v[0] ? -v[0] : 0, v[1], v[2]];
  const head = flip(b.head);
  const tail = flip(b.tail);
  return { head, tail, roll: rollFromZAxis(head, tail, flip(boneZAxis(b))) };
}

/**
 * Makes one side of a skeleton the mirror image of the other: for every bone of `names` the bone of the
 * other side (Arm.L → Arm.R) is made or laid anew. Returns the names made and those changed. Bones without
 * a side in their names are left out.
 */
export function symmetrizeBones(
  bones: readonly BoneData[],
  names: Iterable<string>,
): { bones: BoneData[]; made: string[]; changed: string[] } {
  const chosen = new Set(names);
  const all = new Set(bones.map((b) => b.name));
  const sources = bones.filter((b) => chosen.has(b.name) && otherSide(b.name) !== b.name);
  const twins = new Set(sources.map((b) => otherSide(b.name)));
  const images = new Map<string, BoneData>();
  for (const b of sources) {
    const over = b.parent === null ? null : otherSide(b.parent);
    const parent = over !== null && (all.has(over) || twins.has(over)) ? over : b.parent;
    const name = otherSide(b.name);
    images.set(name, { ...b, ...mirroredBone(b), name, parent });
  }
  const changed = [...twins].filter((n) => all.has(n));
  let out: BoneData[] = bones.map((b) => images.get(b.name) ?? b);
  const made = [...twins].filter((n) => !all.has(n));
  for (const b of sources) {
    const twin = otherSide(b.name);
    if (!all.has(twin)) out.push(images.get(twin)!);
  }
  // connected where the joint is one; a neighbour that was not mirrored keeps its place
  const at = new Map(out.map((b) => [b.name, b]));
  out = out.map((b) => {
    const parent = b.use_connect && b.parent !== null ? at.get(b.parent) : undefined;
    if (!b.use_connect || (parent && same(parent.tail, b.head))) return b;
    return parent && boneLength({ head: parent.tail, tail: b.head }) < 1e-5
      ? { ...b, head: copy(parent.tail) }
      : { ...b, use_connect: false };
  });
  return { bones: out, made, changed };
}

/**
 * Bones taken out of their chains without a gap: the bone before a connected one reaches to where that one
 * ended, what hung on it hangs on the one before; without a bone before, a connected child reaches back.
 * `into` tells which bone takes over the place, and the weights, of each one (null: none).
 */
export function dissolveBones(
  bones: readonly BoneData[],
  names: Iterable<string>,
): { bones: BoneData[]; into: Map<string, string | null> } {
  let out = [...bones];
  const went = new Map<string, string | null>();
  for (const name of names) {
    const b = out.find((x) => x.name === name);
    if (!b) continue;
    const parent = out.find((x) => x.name === b.parent);
    const follow = out.filter((x) => x.parent === name);
    const child = follow.find((x) => x.use_connect) ?? follow[0];
    let taker: string | null = null;
    out = out.filter((x) => x !== b);
    if (parent) {
      taker = parent.name;
      const others = out.some((x) => x.parent === parent.name && x.use_connect && x !== b);
      const grows = b.use_connect && !others;
      out = out.map((x) => {
        if (x === parent && grows)
          return { ...x, tail: copy(b.tail), roll: rollKept(x, x.head, b.tail), tail_radius: b.tail_radius };
        if (x.parent !== name) return x;
        return { ...x, parent: parent.name, use_connect: x.use_connect && grows };
      });
    } else if (child) {
      taker = child.name;
      const grows = child.use_connect;
      out = out.map((x) => {
        if (x === child)
          return {
            ...x,
            parent: null,
            use_connect: false,
            ...(grows ? { head: copy(b.head), roll: rollKept(x, b.head, x.tail) } : {}),
          };
        return x.parent === name ? { ...x, parent: child.name, use_connect: false } : x;
      });
    }
    for (const [k, v] of went) if (v === name) went.set(k, taker);
    went.set(name, taker);
  }
  return { bones: out, into: went };
}

/** How bones are turned about their own length. */
export type RollChange =
  | { set: number }
  | { add: number }
  /** The Z axis as near to this direction as the bone allows. */
  | { z: Readonly<Vec3> }
  /** The Z axis like that of another bone. */
  | { like: string };

/** Bones turned about their own length; returns the new list. */
export function rollBones(
  bones: readonly BoneData[],
  names: Iterable<string>,
  change: RollChange,
): BoneData[] {
  const chosen = new Set(names);
  let z = 'z' in change ? change.z : null;
  if ('like' in change) {
    const b = bones.find((x) => x.name === change.like);
    if (!b) throw new Error(`bone "${change.like}" not found`);
    z = boneZAxis(b);
  }
  return bones.map((b) => {
    if (!chosen.has(b.name)) return b;
    const roll = z
      ? rollFromZAxis(b.head, b.tail, z)
      : 'set' in change
        ? change.set
        : b.roll + (change as { add: number }).add;
    return { ...b, roll };
  });
}
