import type { BoneData } from '../doc/types';
import type { Mat4, Vec3 } from '../math/types';
import { axisAngle4, compose4, invert4, multiply4 } from '../math/mat4';
import {
  add3,
  anyPerpendicular3,
  cross3,
  dot3,
  length3,
  normalize3,
  scale3,
  sub3,
  transformDirection3,
  transformPoint3,
} from '../math/vec3';
import { decomposeLocRotSize, matrixToStoredEuler } from '../constraints/math';
import { rotateAbout, rotationBetween } from './bone-math';
import type { ArmaturePose } from './types';

/*
 * Posing by hand: posed bones moved, turned and pulled in armature space, and the channels (location,
 * rotation_euler, scale) that give them. With the parent's posed matrix P a bone stands in the frame
 * P · rest(parent)⁻¹ · rest, and its channels are frame⁻¹ · posed: exact, whatever the rest pose is.
 * Constraints of bones are left to the evaluation: a bone below a moved one is taken without its own.
 */

/** What a bone's pose stores. */
export interface BoneChannels {
  location: Vec3;
  rotation_euler: Vec3;
  scale: Vec3;
}

/** A pose as data: the channels of some bones by name. */
export type PoseChannels = Readonly<Record<string, BoneChannels>>;

export const REST_CHANNELS: Readonly<BoneChannels> = Object.freeze({
  location: [0, 0, 0],
  rotation_euler: [0, 0, 0],
  scale: [1, 1, 1],
}) as BoneChannels;

const END = /^(?:hand|foot|paw|hoof|wrist|ankle)(?![a-z])/i;
const TRUNK = /^(?:root|hips|pelvis|center|cog)(?![a-z])/i;
const LEG = /leg|thigh|shin|calf|knee|foot|ankle/i;

/** An arm or a leg: two bones that bend at one joint, and the hand or foot they carry. */
export interface Limb {
  upper: string;
  lower: string;
  end: string;
}

/** A pose being changed by hand. Reads the pose it starts from; what changes is in `changed`. */
export class PoseEdit {
  /** The channels of every bone changed so far. */
  readonly changed = new Map<string, BoneChannels>();
  private readonly bones: ReadonlyMap<string, BoneData>;
  private readonly kids = new Map<string, string[]>();
  /** Matrices of bones whose own channels, or a bone above them, have changed. */
  private readonly fresh = new Map<string, Mat4>();

  constructor(
    bones: readonly BoneData[],
    /** The evaluated pose to start from. */
    readonly pose: ArmaturePose,
    /** The channels that gave it; bones missing are at rest. */
    private readonly start: Readonly<Record<string, Partial<BoneChannels> | undefined>>,
  ) {
    this.bones = new Map(bones.map((b) => [b.name, b]));
    for (const name of pose.order) {
      const p = pose.bones.get(name)!.parent;
      if (p) this.kids.set(p, [...(this.kids.get(p) ?? []), name]);
    }
  }

  has(name: string): boolean {
    return this.pose.bones.has(name);
  }

  parent(name: string): string | null {
    return this.pose.bones.get(name)?.parent ?? null;
  }

  children(name: string): readonly string[] {
    return this.kids.get(name) ?? [];
  }

  /** The channels a bone has now. */
  channels(name: string): BoneChannels {
    const c = this.changed.get(name) ?? this.start[name];
    return {
      location: [...(c?.location ?? REST_CHANNELS.location)] as Vec3,
      rotation_euler: [...(c?.rotation_euler ?? REST_CHANNELS.rotation_euler)] as Vec3,
      scale: [...(c?.scale ?? REST_CHANNELS.scale)] as Vec3,
    };
  }

  /** Whether the bone keeps the place of its parent's tail: its location does nothing. */
  connected(name: string): boolean {
    const b = this.bones.get(name);
    return !!b?.use_connect && !!this.parent(name);
  }

  /** The posed matrix of a bone in armature space, with the changes made so far. */
  matrix(name: string): Mat4 {
    const known = this.fresh.get(name);
    if (known) return known;
    if (!this.moved(name)) return this.pose.bones.get(name)!.matrix;
    const c = this.channels(name);
    const m = multiply4(
      this.frame(name),
      compose4(this.connected(name) ? [0, 0, 0] : c.location, c.rotation_euler, c.scale),
    );
    this.fresh.set(name, m);
    return m;
  }

  head(name: string): Vec3 {
    const m = this.matrix(name);
    return [m[12], m[13], m[14]];
  }

  tail(name: string): Vec3 {
    return transformPoint3(this.matrix(name), [0, this.pose.bones.get(name)!.length, 0]);
  }

  /** The frame a bone's channels are in: its rest carried along by its parent. */
  frame(name: string): Mat4 {
    const b = this.pose.bones.get(name)!;
    const p = b.parent ? this.pose.bones.get(b.parent) : null;
    return p ? multiply4(this.matrix(p.name), multiply4(invert4(p.rest), b.rest)) : b.rest;
  }

  private moved(name: string): boolean {
    for (let n: string | null = name; n; n = this.parent(n)) if (this.changed.has(n)) return true;
    return false;
  }

  /** Puts a bone where `m` says (armature space), changing only the channels named in `parts`. */
  setMatrix(name: string, m: Readonly<Mat4>, parts: readonly (keyof BoneChannels)[]): void {
    const c = this.channels(name);
    const t = decomposeLocRotSize(multiply4(invert4(this.frame(name)), m));
    if (parts.includes('location') && !this.connected(name)) c.location = t.loc;
    if (parts.includes('rotation_euler')) c.rotation_euler = matrixToStoredEuler(t.rot, c.rotation_euler);
    if (parts.includes('scale')) c.scale = t.size;
    this.set(name, c);
  }

  set(name: string, c: BoneChannels): void {
    this.changed.set(name, c);
    this.forget(name);
  }

  private forget(name: string): void {
    this.fresh.delete(name);
    for (const k of this.children(name)) this.forget(k);
  }

  /** Starts again from the pose given at first. */
  reset(): void {
    this.changed.clear();
    this.fresh.clear();
  }

  /** The bones of a list with no other of the list above them. */
  topmost(names: readonly string[]): string[] {
    const all = new Set(names);
    return names.filter((n) => {
      for (let p = this.parent(n); p; p = this.parent(p)) if (all.has(p)) return false;
      return true;
    });
  }

  /** A list of bones, parents first. */
  ordered(names: readonly string[]): string[] {
    const all = new Set(names);
    return this.pose.order.filter((n) => all.has(n));
  }

  /** The arm or leg a hand or foot hangs on; null for another bone. */
  limb(end: string): Limb | null {
    if (!END.test(end)) return null;
    const lower = this.parent(end);
    const upper = lower && this.parent(lower);
    return upper && lower ? { upper, lower, end } : null;
  }

  /** Every arm and leg. */
  limbs(): Limb[] {
    return this.pose.order.flatMap((n) => this.limb(n) ?? []);
  }

  /** Whether moving the bone shifts it (a root, hips, a control), instead of bending what it hangs on. */
  movesFreely(name: string): boolean {
    if (this.connected(name)) return false;
    const parent = this.parent(name);
    return !parent || TRUNK.test(name) || !this.parent(parent);
  }

  /** Turns a bone about its head by a rotation in armature space. */
  turn(name: string, rotation: Readonly<Mat4>): void {
    this.setMatrix(name, rotateAbout(this.matrix(name), rotation, this.head(name)), ['rotation_euler']);
  }

  /**
   * Bends an arm or a leg until its hand or foot is at `target`, the joint staying on the side it is on; the
   * hand or foot keeps its heading in the body's space. Out of reach the limb stretches towards the target;
   * `long`: the length it has already, when that is more than a limb is stretched to softly.
   */
  reach(limb: Limb, target: Readonly<Vec3>, heading: Readonly<Mat4> = this.matrix(limb.end), long = 0): void {
    const { upper, lower, end } = limb;
    const a = this.head(upper);
    const b = this.head(lower);
    const c = this.head(end);
    const l1 = length3(sub3(b, a));
    const l2 = length3(sub3(c, b));
    if (l1 < 1e-6 || l2 < 1e-6) return;
    const to = sub3(target, a);
    const d = softReach(length3(to), l1, l2, long);
    const dir = length3(to) > 1e-9 ? normalize3(to) : normalize3(sub3(c, a));
    // the joint's side, carried along by the shortest turn from the old direction to the new one
    const old = sub3(c, a);
    const was = length3(old) > 1e-9 ? normalize3(old) : dir;
    let pole = square(sub3(b, a), was);
    if (length3(pole) < (l1 + l2) * 1e-3) {
      // a straight limb: knees go forwards, elbows backwards (the z axes of the built rigs)
      const m = this.matrix(upper);
      pole = square(scale3([m[8], m[9], m[10]], LEG.test(upper + lower) ? -1 : 1), was);
    }
    pole = square(transformDirection3(rotationBetween(was, dir), pole), dir);
    pole = length3(pole) > 1e-9 ? normalize3(pole) : normalize3(anyPerpendicular3(dir));
    const x = (l1 * l1 - l2 * l2 + d * d) / (2 * d);
    const h = Math.sqrt(Math.max(0, l1 * l1 - x * x));
    const joint = add3(a, add3(scale3(dir, x), scale3(pole, h)));
    const tip = add3(a, scale3(dir, d));
    const keep = [...heading] as Mat4;
    this.aim(upper, b, joint);
    this.aim(lower, this.head(end), tip);
    // the end's own scale stays; only its turn is brought back
    const at = this.head(end);
    [keep[12], keep[13], keep[14]] = at;
    this.setMatrix(end, keep, ['rotation_euler']);
  }

  /**
   * Swings the elbow or knee of a limb round the line between its ends until it has come as far in a direction as
   * `delta` is long, or as far as it can (and never more than twice as far about). Both ends stay, the hand or foot
   * with its heading.
   */
  swing(limb: Limb, delta: Readonly<Vec3>): void {
    const { upper, lower, end } = limb;
    const a = this.head(upper);
    const b = this.head(lower);
    const line = sub3(this.head(end), a);
    if (length3(line) < 1e-6) return;
    const axis = normalize3(line);
    const out = square(sub3(b, a), axis);
    const r = length3(out);
    const far = length3(delta);
    if (r < 1e-3 || far < 1e-9) return;
    // the joint goes round a circle: so far on in that direction after a turn t, x (cos t - 1) + y sin t
    const way = scale3(delta, r / far);
    const u = scale3(out, 1 / r);
    const [x, y] = [dot3(u, way), dot3(cross3(axis, u), way)];
    const most = Math.hypot(x, y);
    if (most < 0.05 * r) return;
    const [top, aside] = [Math.atan2(y, x), Math.acos(Math.min(1, (far + x) / most))];
    const short = (t: number) => Math.atan2(Math.sin(t), Math.cos(t));
    const t = [top - aside, top + aside].map(short).sort((p, q) => Math.abs(p) - Math.abs(q))[0];
    const limit = 2 * Math.asin(Math.min(1, far / r));
    const heading = [...this.matrix(end)] as Mat4;
    this.turn(upper, axisAngle4(axis, Math.max(-limit, Math.min(limit, t))));
    [heading[12], heading[13], heading[14]] = this.head(end);
    this.setMatrix(end, heading, ['rotation_euler']);
  }

  /** Turns a bone about its head so that the point `from`, carried by it, lies in the direction of `to`. */
  aim(name: string, from: Readonly<Vec3>, to: Readonly<Vec3>): void {
    const o = this.head(name);
    const f = sub3(from, o);
    const t = sub3(to, o);
    if (length3(f) < 1e-9 || length3(t) < 1e-9) return;
    this.turn(name, rotationBetween(normalize3(f), normalize3(t)));
  }

  /** The bones from `tip` upwards that a pull at it bends: `length` of them, never the trunk's root. */
  chain(tip: string, length: number): string[] {
    const out: string[] = [];
    for (let n: string | null = tip; n && out.length < length; n = this.parent(n)) {
      if (out.length && (TRUNK.test(n) || !this.parent(n))) break;
      out.unshift(n);
    }
    return out;
  }

  /** Bends a chain of bones (parents first) so that its last tail comes to `target`. */
  pull(chain: readonly string[], target: Readonly<Vec3>): void {
    if (!chain.length) return;
    if (chain.length === 1) return this.aim(chain[0], this.tail(chain[0]), target);
    const last = chain[chain.length - 1];
    const joints = [...chain.map((n) => this.head(n)), this.tail(last)];
    const lengths = joints.slice(1).map((p, i) => Math.max(1e-6, length3(sub3(p, joints[i]))));
    const base = joints[0];
    const reach = lengths.reduce((s, l) => s + l, 0);
    const away = sub3(target, base);
    const far = length3(away);
    const goal = far > reach * 0.9999 ? add3(base, scale3(away, (reach * 0.9999) / far)) : target;
    const p = joints.map((j) => [...j] as Vec3);
    const towards = (from: Vec3, to: Readonly<Vec3>, l: number): Vec3 => {
      const v = sub3(to, from);
      const n = length3(v);
      return n < 1e-9 ? from : add3(from, scale3(v, l / n));
    };
    // forward and backward reaching: the bend spreads over the whole chain
    for (let i = 0; i < 24; i++) {
      p[p.length - 1] = [...goal] as Vec3;
      for (let k = p.length - 2; k >= 0; k--) p[k] = towards(p[k + 1], p[k], lengths[k]);
      p[0] = [...base] as Vec3;
      for (let k = 1; k < p.length; k++) p[k] = towards(p[k - 1], p[k], lengths[k - 1]);
      if (length3(sub3(p[p.length - 1], goal)) < 1e-5) break;
    }
    chain.forEach((n, i) => {
      const next = i + 1 < chain.length ? this.head(chain[i + 1]) : this.tail(n);
      this.aim(n, next, p[i + 1]);
    });
  }
}

/** The part of `v` that is square to the unit vector `n`. */
const square = (v: Readonly<Vec3>, n: Readonly<Vec3>): Vec3 => sub3(v, scale3(n, dot3(v, n)));

/** A distance two bones can span; close to full length it is approached softly, so that knees do not snap. */
function softReach(d: number, l1: number, l2: number, had: number): number {
  const long = l1 + l2;
  const soft = Math.max(long * 1e-5, Math.min(long * 0.004, long - had));
  const edge = long - soft;
  const out = d > edge ? long - soft * Math.exp(-(d - edge) / soft) : d;
  return Math.max(Math.abs(l1 - l2) + long * 1e-3, Math.min(long * 0.99999, out));
}

// ------------------------------------------------------------------ whole gestures

/** A gesture on the chosen bones of a pose. All vectors are in armature space. */
export type PoseGesture =
  | {
      kind: 'translate';
      delta: Vec3;
      /** How many bones the pull at a limb, a head or a finger bends (default: the limb, else the bone itself). */
      reach?: number;
    }
  | { kind: 'rotate'; axis: Vec3; angle: number }
  /** About an axis of its own (0 x, 1 y, 2 z) for each bone: a chosen chain curls. */
  | { kind: 'rotate'; own: 0 | 1 | 2; angle: number }
  | { kind: 'rotate'; matrix: Mat4 }
  | { kind: 'resize'; factors: Vec3 };

export interface PoseGestureOptions {
  /** Hands and feet that stay where they are while the body above them moves. */
  pinned?: readonly string[];
  /** Turn every chosen bone, also those below another chosen one (a chain curls). */
  each?: boolean;
}

/** A hand or foot that stays where it is while the body above it moves. */
export interface StayingLimb {
  limb: Limb;
  at: Vec3;
  heading: Mat4;
}

/** Where some hands and feet are now; not one that is posed itself, or whose limb is (`posed`). */
export const stayingLimbs = (
  edit: PoseEdit,
  ends: readonly string[],
  posed: readonly string[],
): StayingLimb[] =>
  ends.flatMap((n) => {
    const limb = edit.limb(n);
    return limb && ![limb.upper, limb.lower, limb.end].some((b) => posed.includes(b))
      ? [{ limb, at: edit.head(n), heading: edit.matrix(n) }]
      : [];
  });

/** Bends limbs so that their hands and feet are where they were. */
export function bringBack(edit: PoseEdit, staying: readonly StayingLimb[]): void {
  for (const { limb, at, heading } of staying)
    if (length3(sub3(edit.head(limb.end), at)) > 1e-7) edit.reach(limb, at, heading);
    else edit.setMatrix(limb.end, heading, ['rotation_euler']);
}

/**
 * Moves a bone: what hangs on nothing goes there, a hand or foot takes its limb along, any other bone is led by its
 * tip. `reach`: how many bones the pull bends (default: the limb, else the bone itself).
 */
export function pullBone(edit: PoseEdit, name: string, delta: Readonly<Vec3>, reach?: number): void {
  const limb = edit.limb(name);
  if (edit.movesFreely(name)) {
    const m = [...edit.matrix(name)] as Mat4;
    for (let i = 0; i < 3; i++) m[12 + i] += delta[i];
    edit.setMatrix(name, m, ['location']);
  } else if (limb && (reach ?? 2) === 2) {
    edit.reach(limb, add3(edit.head(name), delta), edit.matrix(name));
  } else if (limb) {
    const heading = edit.matrix(name);
    edit.pull(edit.chain(limb.lower, reach!), add3(edit.head(name), delta));
    const m = [...heading] as Mat4;
    [m[12], m[13], m[14]] = edit.head(name);
    edit.setMatrix(name, m, ['rotation_euler']);
  } else edit.pull(edit.chain(name, reach ?? 1), add3(edit.tail(name), delta));
}

/** Applies a gesture to the chosen bones, from the pose the edit starts from. */
export function applyPoseGesture(
  edit: PoseEdit,
  chosen: readonly string[],
  g: PoseGesture,
  opts: PoseGestureOptions = {},
): void {
  edit.reset();
  const names = edit.ordered(chosen.filter((n) => edit.has(n)));
  const staying = stayingLimbs(edit, opts.pinned ?? [], names);
  if (g.kind === 'resize')
    for (const n of names) {
      const c = edit.channels(n);
      edit.set(n, { ...c, scale: c.scale.map((v, i) => v * g.factors[i]) as Vec3 });
    }
  else if (g.kind === 'rotate') {
    const own = 'own' in g;
    for (const n of own || opts.each ? names : edit.topmost(names)) {
      const m = edit.matrix(n);
      const r =
        'matrix' in g
          ? g.matrix
          : axisAngle4(
              normalize3(own ? [m[g.own * 4], m[g.own * 4 + 1], m[g.own * 4 + 2]] : g.axis),
              g.angle,
            );
      edit.turn(n, r);
    }
  } else for (const n of edit.topmost(names)) pullBone(edit, n, g.delta, g.reach);
  bringBack(edit, staying);
}
