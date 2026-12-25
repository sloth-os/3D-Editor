import type { Mat4, Vec3 } from '../math/types';
import { invert4 } from '../math/mat4';
import { dot3, transformPoint3 } from '../math/vec3';
import { SIDES, type Side } from '../desk/characters/rig';
import type { SignedField } from '../generate/surface-nets';
import { ShapeField } from './field';
import { loftOf, massOf, type BodyShape } from './shape';
import { alongChain } from './chains';
import { fingerBone, fingerJoints, type Finger, type HandFrame } from './skeleton';

/*
 * How a character's surfaces follow its bones. The weights are a function of the place in the
 * modelling pose, not of the mesh, so that everything at one place moves together: skin and the shirt
 * over it, the coarse arm and the fine hand sewn to it.
 *
 * Along a limb the bend of a joint is spread evenly over about the limb's own thickness. Where a joint
 * has a helper bone, which makes half of the turn, the middle of the bend follows it: the two bones
 * on either side are then never more than half the turn apart, and linear blending keeps the limb's
 * thickness where it would otherwise pinch it.
 */

/** Weights of the vertices of a surface: at most four bones each, their weights adding up to 1. */
export interface SkinWeights {
  bones: readonly string[];
  /** Four bone indices per vertex (−1: none), heaviest first. */
  index: Int16Array;
  weight: Float32Array;
}

const INFLUENCES = 4;

/** 0 → 1 over u = 0 … 1, even in the middle and eased at both ends. */
export function spread(u: number): number {
  if (u <= 0) return 0;
  if (u >= 1) return 1;
  const s = 0.25;
  const c = 1 / (1 - s);
  if (u < s) return (c * u * u) / (2 * s);
  if (u > 1 - s) return 1 - (c * (1 - u) * (1 - u)) / (2 * s);
  return c * (u - s / 2);
}

/** A joint along a limb: where it is, over how far its bend is spread before and after it. */
interface Joint {
  at: number;
  before: number;
  after: number;
  /** Bones before the joint, in its middle (the helper) and after it. */
  bones: [number, number, number];
}

/** A finger as the weights see it: its axis in the hand's frame (hand lengths) and its joints along it. */
interface FingerLine {
  bones: [number, number, number];
  base: Vec3;
  dir: Vec3;
  joints: [number, number];
  length: number;
  radius: [number, number];
}

/**
 * What a surface is: skin and clothes bend at the ankle, a shoe is stiff up to its collar; clothes
 * without sleeves stay with the trunk when an arm goes up. No clothes go with the head, however near
 * to it they are. A skirt goes round both thighs together, and its lower part swings with its chains.
 */
export type WeightStyle = 'skin' | 'cloth' | 'shoe' | 'trunk' | 'skirt';

/** Collects the weights of a point by bone. */
class Tally {
  readonly w: Float64Array;
  readonly touched: number[] = [];
  constructor(count: number) {
    this.w = new Float64Array(count);
  }
  /** Takes the weight of a bone away, to be shared out anew. */
  take(bone: number): number {
    const x = this.w[bone];
    this.w[bone] = 0;
    const i = this.touched.indexOf(bone);
    if (i >= 0) this.touched.splice(i, 1);
    return x;
  }
  add(bone: number, weight: number): void {
    if (!(weight > 0)) return;
    if (this.w[bone] === 0) this.touched.push(bone);
    this.w[bone] += weight;
  }
  clear(): void {
    for (const b of this.touched) this.w[b] = 0;
    this.touched.length = 0;
  }
}

/** The weights at any place on or near a character's body, in the modelling pose. */
export class WeightField {
  readonly bones: string[];
  private readonly id: Map<string, number>;
  private readonly tally: Tally;
  private readonly trunk: ShapeField;
  private readonly skull: ShapeField;
  private readonly limbs: Record<
    Side,
    { arm: SignedField; leg: SignedField; joints: Record<'arm' | 'leg' | 'shoe', Joint[]> }
  >;
  private readonly spine: Joint[];
  private readonly fingers: Record<Side, FingerLine[]>;
  /** From the modelling pose back to the rest, for what hangs on the hand and the foot. */
  private readonly back: Record<Side, { hand: Mat4; foot: Mat4 }>;

  constructor(private readonly shape: BodyShape) {
    const sk = shape.skeleton;
    this.bones = [...sk.bones, ...sk.extra].map((b) => b.name);
    this.id = new Map(this.bones.map((b, i) => [b, i]));
    this.tally = new Tally(this.bones.length);
    this.trunk = new ShapeField().add(loftOf(shape.torso), 0);
    if (shape.belly) this.trunk.add(massOf(shape.belly), shape.belly.k);
    for (const m of shape.bust) this.trunk.add(massOf(m), m.k);
    for (const S of SIDES) this.trunk.add(loftOf(shape.slope[S]), shape.seam.neck);
    this.trunk.add(loftOf(shape.neck), shape.seam.neck);
    this.skull = new ShapeField();
    shape.skull.forEach((m, k) => this.skull.add(massOf(m), k ? m.k : 0));
    this.limbs = {} as WeightField['limbs'];
    this.fingers = {} as WeightField['fingers'];
    this.back = {} as WeightField['back'];
    this.spine = this.spineJoints();
    for (const S of SIDES) {
      this.limbs[S] = {
        arm: loftOf(shape.arm[S]).value,
        leg: loftOf(shape.leg[S]).value,
        joints: { arm: this.joints('arm', S), leg: this.joints('leg', S), shoe: this.joints('leg', S, true) },
      };
      this.fingers[S] = sk.fingers.map((f) => {
        const line = fingerJoints(f, 'model');
        const [a, b, c] = f.lengths;
        return {
          bones: [1, 2, 3].map((i) => this.bone(fingerBone(f.finger as Finger, i as 1 | 2 | 3, S))) as Vec3,
          base: line.points[0],
          dir: line.dirs[0],
          joints: [a, a + b],
          length: a + b + c,
          radius: f.radius,
        };
      });
      this.back[S] = {
        hand: invert4(sk.model.get(`hand.${S}`)!),
        foot: invert4(sk.model.get(`foot.${S}`)!),
      };
    }
  }

  private bone(name: string): number {
    const i = this.id.get(name);
    if (i === undefined) throw new Error(`the character has no bone '${name}'`);
    return i;
  }

  /** Spreads `share` over the bones of a chain of joints at the place `s` along it. */
  private chain(joints: readonly Joint[], s: number, share: number): number {
    // the share that stays before the first joint is returned to the caller
    let rest = share;
    let before = 0;
    for (let i = 0; i < joints.length; i++) {
      const j = joints[i];
      const g = spread((s - (j.at - j.before)) / (j.before + j.after));
      const helper = j.bones[1] >= 0;
      const stay = helper ? Math.max(0, 1 - 2 * g) : 1 - g;
      const turn = helper ? Math.max(0, 2 * g - 1) : g;
      if (i === 0) before = rest * stay;
      else this.tally.add(j.bones[0], rest * stay);
      if (helper) this.tally.add(j.bones[1], rest * (1 - stay - turn));
      rest *= turn;
    }
    this.tally.add(joints[joints.length - 1].bones[2], rest);
    return before;
  }

  /** Weights of the trunk at a place: along the spine, and out to the collar bones. */
  private onTrunk(p: Readonly<Vec3>, share: number): void {
    const { marks: m } = this.shape.skeleton;
    const h = this.shape.h;
    const [x, , z] = p;
    const S: Side = x >= 0 ? 'L' : 'R';
    // the collar bone carries the top of the shoulder
    const out = spread((Math.abs(x) - 0.28 * m.shX) / (0.75 * m.shX));
    const up = spread((z - (m.shZ - 0.075 * h)) / (0.07 * h));
    const collar = share * out * up * 0.85;
    this.tally.add(this.bone(`shoulder.${S}`), collar);
    const hips = this.chain(this.spine, z, share - collar);
    this.tally.add(this.bone('hips'), hips);
  }

  /** The part of a skirt or a coat below the hips: with both thighs, and with the chains that swing. */
  private onSkirt(p: Readonly<Vec3>, share: number): number {
    const { marks: m, chains, model } = this.shape.skeleton;
    const h = this.shape.h;
    const down = spread((m.hipZ + 0.02 * h - p[2]) / (0.15 * h));
    if (!(down > 0)) return 0;
    const left = spread(0.5 + p[0] / (3.2 * m.hipX));
    let given = 0;
    for (const S of SIDES) {
      const own = share * down * (S === 'L' ? left : 1 - left);
      if (!(own > 1e-4)) continue;
      const { axis } = this.shape.leg[S];
      const d: Vec3 = [axis.to[0] - axis.from[0], axis.to[1] - axis.from[1], axis.to[2] - axis.from[2]];
      const s =
        ((p[0] - axis.from[0]) * d[0] + (p[1] - axis.from[1]) * d[1] + (p[2] - axis.from[2]) * d[2]) /
        Math.hypot(...d);
      const hip = this.limbs[S].joints.leg[0];
      const g = spread((s + hip.before) / (hip.before + hip.after));
      const stay = Math.max(0, 1 - 2 * g);
      const turn = Math.max(0, 2 * g - 1);
      this.tally.add(hip.bones[1], own * (1 - stay - turn));
      given += own * (1 - stay);
      // the lower half swings: front, side and back, by the angle round the leg
      const mine = chains.filter((c) => c.name.startsWith('coat_') && c.name.endsWith(S));
      let thigh = own * turn;
      if (mine.length && thigh > 0) {
        const points = mine.map((c) => c.points.map((q) => transformPoint3(model.get(c.parent)!, q)));
        const from = Math.max(...points.map((q) => q[0][2]));
        const to = Math.min(...points.map((q) => q[q.length - 1][2]));
        const low = spread((from - p[2]) / (0.6 * (from - to)));
        const angle = (Math.abs(Math.atan2(p[0], -p[1])) / Math.PI) * 2;
        mine.forEach((c, i) => {
          // front 0, side 1, back 2
          const w = Math.max(0, 1 - Math.abs(angle - i));
          const part = thigh * low * w;
          if (!(part > 0)) return;
          alongChain(points[i], p).forEach((x, k) => this.tally.add(this.bone(c.bones[k]), part * x));
        });
        thigh *= 1 - low;
      }
      this.tally.add(hip.bones[2], thigh);
    }
    return given;
  }

  /** The front of the ribs goes with the breath. */
  private onBreath(p: Readonly<Vec3>): void {
    const m = this.shape.skeleton.marks;
    const long = m.neckBase - m.chestZ;
    const up = (p[2] - m.chestZ - 0.5 * long) / (0.8 * long);
    const front = spread((0.03 * this.shape.h - p[1]) / (0.09 * this.shape.h));
    const share = 0.95 * front * Math.max(0, 1 - up * up) ** 2;
    if (!(share > 0.01)) return;
    const chest = this.bone('chest');
    const w = this.tally.take(chest);
    this.tally.add(chest, w * (1 - share));
    this.tally.add(this.bone('breath'), w * share);
  }

  private spineJoints(): Joint[] {
    const { marks: m } = this.shape.skeleton;
    const h = this.shape.h;
    const T = m.T;
    return [
      { at: m.spineZ, before: 0.17 * T, after: 0.17 * T, bones: [this.bone('hips'), -1, this.bone('spine')] },
      {
        at: m.chestZ,
        before: 0.17 * T,
        after: 0.17 * T,
        bones: [this.bone('spine'), -1, this.bone('chest')],
      },
      {
        at: m.neckBase + 0.01 * h,
        before: 0.03 * h,
        after: 0.03 * h,
        bones: [this.bone('chest'), -1, this.bone('neck')],
      },
      {
        at: m.neckTop,
        before: 0.03 * h,
        after: 0.03 * h,
        bones: [this.bone('neck'), -1, this.bone('head')],
      },
    ];
  }

  private joints(limb: 'arm' | 'leg', S: Side, shoe = false): Joint[] {
    const { marks: m } = this.shape.skeleton;
    const h = this.shape.h;
    const b = (n: string) => this.bone(`${n}.${S}`);
    const at = (l: { sections: { t: number; f: number; w: number }[] }, t: number): number => {
      let i = 0;
      while (i + 2 < l.sections.length && l.sections[i + 1].t < t) i++;
      const [a, c] = [l.sections[i], l.sections[i + 1]];
      const k = Math.min(1, Math.max(0, (t - a.t) / Math.max(1e-6, c.t - a.t)));
      return Math.max(a.f + (c.f - a.f) * k, a.w + (c.w - a.w) * k);
    };
    if (limb === 'arm') {
      const arm = this.shape.arm[S];
      const upper = m.shZ - m.elbowZ;
      const len = m.shZ - m.wristZ;
      const r0 = at(arm, 0);
      const r1 = at(arm, upper / len);
      return [
        { at: 0, before: 0.55 * r0, after: 1.5 * r0, bones: [-1, b('deltoid'), b('upper_arm')] },
        { at: upper, before: 1.25 * r1, after: 1.25 * r1, bones: [b('upper_arm'), b('elbow'), b('forearm')] },
        { at: len, before: 0.022 * h, after: 0.012 * h, bones: [b('forearm'), -1, b('hand')] },
      ];
    }
    const leg = this.shape.leg[S];
    const upper = m.hipZ - m.kneeZ;
    const len = m.hipZ - m.ankleZ;
    const r0 = at(leg, 0);
    const r1 = at(leg, upper / len);
    return [
      { at: 0, before: 0.55 * r0, after: 1.3 * r0, bones: [-1, b('buttock'), b('thigh')] },
      { at: upper, before: 1.2 * r1, after: 1.2 * r1, bones: [b('thigh'), b('knee'), b('shin')] },
      {
        at: len,
        before: (shoe ? 0.045 : 0.03) * h,
        after: (shoe ? -0.006 : 0.02) * h,
        bones: [b('shin'), -1, b('foot')],
      },
    ];
  }

  /** Shares what the hand carries at a place with the fingers there. */
  private onHand(p: Readonly<Vec3>, S: Side): void {
    const hand = this.bone(`hand.${S}`);
    if (!(this.tally.w[hand] > 1e-6)) return;
    const frame: HandFrame = this.shape.skeleton.hands[S];
    const q = transformPoint3(this.back[S].hand, p);
    const d: Vec3 = [q[0] - frame.origin[0], q[1] - frame.origin[1], q[2] - frame.origin[2]];
    const L = frame.length;
    const u: Vec3 = [dot3(d, frame.along) / L, dot3(d, frame.across) / L, dot3(d, frame.palm) / L];
    const near = this.fingers[S].map((f) => {
      const e: Vec3 = [u[0] - f.base[0], u[1] - f.base[1], u[2] - f.base[2]];
      const s = dot3(e, f.dir);
      const r = f.radius[0] + (f.radius[1] - f.radius[0]) * Math.min(1, Math.max(0, s / f.length));
      const off = Math.sqrt(Math.max(0, dot3(e, e) - s * s)) / r;
      const beyond = spread((s + 0.55 * r) / (1.75 * r));
      return { f, s, r, w: beyond * (1 - spread((off - 1.2) / 0.9)) };
    });
    const total = near.reduce((a, n) => a + n.w, 0);
    if (total <= 0) return;
    const share = this.tally.take(hand);
    const k = share / Math.max(1, total);
    this.tally.add(hand, share - k * total);
    for (const { f, s, r, w } of near) {
      if (!(w > 0)) continue;
      const g1 = spread((s - f.joints[0] + 0.85 * r) / (1.7 * r));
      const g2 = spread((s - f.joints[1] + 0.85 * r) / (1.7 * r));
      this.tally.add(f.bones[0], k * w * (1 - g1));
      this.tally.add(f.bones[1], k * w * g1 * (1 - g2));
      this.tally.add(f.bones[2], k * w * g1 * g2);
    }
  }

  /** Shares what the foot carries at a place with the toes. */
  private onFoot(p: Readonly<Vec3>, S: Side): void {
    const foot = this.bone(`foot.${S}`);
    if (!(this.tally.w[foot] > 1e-6)) return;
    const y = transformPoint3(this.back[S].foot, p)[1];
    const g = spread((this.shape.skeleton.marks.ballY - y) / (0.03 * this.shape.h) + 0.5);
    if (g <= 0) return;
    const share = this.tally.take(foot);
    this.tally.add(foot, share * (1 - g));
    this.tally.add(this.bone(`toe.${S}`), share * g);
  }

  /** Adds up the weights at a place in the tally. */
  private weigh(p: Readonly<Vec3>, style: WeightStyle): void {
    const h = this.shape.h;
    this.tally.clear();
    const S: Side = p[0] >= 0 ? 'L' : 'R';
    const m = this.shape.skeleton.marks;
    const dTrunk = this.trunk.value(p[0], p[1], p[2]);
    let trunk = 1;
    if (p[2] > m.neckBase && style === 'skin') {
      // the jaw goes with the head, though it hangs lower than the top of the neck
      const d = this.skull.value(p[0], p[1], p[2]);
      const head = spread((dTrunk - d) / (0.035 * h) + 0.5);
      this.tally.add(this.bone('head'), head);
      trunk -= head;
      if (trunk < 1e-9) return;
    }
    for (const limb of ['arm', 'leg'] as const) {
      if (limb === 'arm' ? style === 'trunk' : style === 'skirt') continue;
      const d = this.limbs[S][limb](p[0], p[1], p[2]);
      const w = 0.021 * h;
      const member = spread((dTrunk - d) / (2 * w) + 0.5);
      if (member <= 0) continue;
      const axis = this.shape[limb][S].axis;
      const dir: Vec3 = [axis.to[0] - axis.from[0], axis.to[1] - axis.from[1], axis.to[2] - axis.from[2]];
      const len = Math.hypot(dir[0], dir[1], dir[2]);
      const s =
        ((p[0] - axis.from[0]) * dir[0] + (p[1] - axis.from[1]) * dir[1] + (p[2] - axis.from[2]) * dir[2]) /
        len;
      let share = trunk * member;
      if (limb === 'leg') {
        // between the legs the skin stays with the hips
        const low = spread((s - 0.05 * h) / (0.06 * h));
        const mid = spread(Math.abs(p[0]) / (0.6 * m.hipX));
        share *= mid + (1 - mid) * low;
      }
      const { joints } = this.limbs[S];
      const back = this.chain(limb === 'leg' && style === 'shoe' ? joints.shoe : joints[limb], s, share);
      trunk -= share - back;
      if (limb === 'arm') this.onHand(p, S);
      else this.onFoot(p, S);
    }
    if (style === 'skirt') trunk -= this.onSkirt(p, trunk);
    if (trunk > 1e-9) this.onTrunk(p, trunk);
    this.onBreath(p);
  }

  /** The weights of every vertex of `positions` (modelling pose). */
  weights(positions: ArrayLike<number>, style: WeightStyle = 'skin'): SkinWeights {
    const n = positions.length / 3;
    const index = new Int16Array(n * INFLUENCES).fill(-1);
    const weight = new Float32Array(n * INFLUENCES);
    for (let v = 0; v < n; v++) {
      this.weigh([positions[v * 3], positions[v * 3 + 1], positions[v * 3 + 2]], style);
      keepHeaviest(this.tally.w, this.tally.touched, index, weight, v);
    }
    return { bones: this.bones, index, weight };
  }
}

/**
 * Writes the four heaviest weights of a vertex. The fifth is taken off each of them first, so that a
 * bone leaves the four at zero weight and nothing jumps from one vertex to the next.
 */
function keepHeaviest(
  w: Float64Array,
  bones: readonly number[],
  index: Int16Array,
  weight: Float32Array,
  v: number,
): void {
  const order = bones.slice().sort((a, b) => w[b] - w[a] || a - b);
  const off = order.length > INFLUENCES ? w[order[INFLUENCES]] : 0;
  let total = 0;
  for (let i = 0; i < Math.min(INFLUENCES, order.length); i++) total += w[order[i]] - off;
  for (let i = 0; i < Math.min(INFLUENCES, order.length); i++) {
    const x = (w[order[i]] - off) / total;
    if (x < 1e-4) break;
    index[v * INFLUENCES + i] = order[i];
    weight[v * INFLUENCES + i] = x;
  }
}

/** The surface at rest from the modelling pose: what the bones, posed so, take back to it. */
export function toRest(
  positions: ArrayLike<number>,
  weights: SkinWeights,
  model: ReadonlyMap<string, Mat4>,
): number[] {
  const n = positions.length / 3;
  const mats = weights.bones.map((b) => model.get(b)!);
  const out = new Array<number>(positions.length);
  const m = new Float64Array(12);
  for (let v = 0; v < n; v++) {
    m.fill(0);
    let total = 0;
    for (let i = 0; i < INFLUENCES; i++) {
      const b = weights.index[v * INFLUENCES + i];
      if (b < 0) break;
      const w = weights.weight[v * INFLUENCES + i];
      const a = mats[b];
      total += w;
      for (let c = 0; c < 4; c++) for (let r = 0; r < 3; r++) m[c * 3 + r] += w * a[c * 4 + r];
    }
    for (let k = 0; k < 12; k++) m[k] /= total;
    const x = positions[v * 3] - m[9];
    const y = positions[v * 3 + 1] - m[10];
    const z = positions[v * 3 + 2] - m[11];
    // the inverse of the blended rotation, by its columns a, b, c: rows b × c, c × a, a × b over the volume
    const [a0, a1, a2, b0, b1, b2, c0, c1, c2] = m;
    const p0 = b1 * c2 - b2 * c1;
    const p1 = b2 * c0 - b0 * c2;
    const p2 = b0 * c1 - b1 * c0;
    const det = a0 * p0 + a1 * p1 + a2 * p2;
    out[v * 3] = (p0 * x + p1 * y + p2 * z) / det;
    out[v * 3 + 1] = ((c1 * a2 - c2 * a1) * x + (c2 * a0 - c0 * a2) * y + (c0 * a1 - c1 * a0) * z) / det;
    out[v * 3 + 2] = ((a1 * b2 - a2 * b1) * x + (a2 * b0 - a0 * b2) * y + (a0 * b1 - a1 * b0) * z) / det;
  }
  return out;
}
