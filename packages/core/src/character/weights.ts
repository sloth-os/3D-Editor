import type { Mat4, Vec3 } from '../math/types';
import { SIDES, type Side } from '../desk/characters/rig';
import type { SignedField } from '../generate/surface-nets';
import { ShapeField } from './field';
import { loftOf, massOf, type BodyShape } from './shape';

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

/** Collects the weights of a point by bone. */
class Tally {
  readonly w: Float64Array;
  readonly touched: number[] = [];
  constructor(count: number) {
    this.w = new Float64Array(count);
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
  private readonly limbs: Record<Side, { arm: SignedField; leg: SignedField }>;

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
    this.limbs = {} as Record<Side, { arm: SignedField; leg: SignedField }>;
    for (const S of SIDES)
      this.limbs[S] = { arm: loftOf(shape.arm[S]).value, leg: loftOf(shape.leg[S]).value };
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
    const T = m.T;
    const joints: Joint[] = [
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
    const hips = this.chain(joints, z, share - collar);
    this.tally.add(this.bone('hips'), hips);
  }

  private joints(limb: 'arm' | 'leg', S: Side): Joint[] {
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
      { at: len, before: 0.03 * h, after: 0.02 * h, bones: [b('shin'), -1, b('foot')] },
    ];
  }

  /** Adds up the weights at a place; read them with `write`. */
  private weigh(p: Readonly<Vec3>): void {
    const h = this.shape.h;
    this.tally.clear();
    const S: Side = p[0] >= 0 ? 'L' : 'R';
    const m = this.shape.skeleton.marks;
    const dTrunk = this.trunk.value(p[0], p[1], p[2]);
    let trunk = 1;
    for (const limb of ['arm', 'leg'] as const) {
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
      const back = this.chain(this.joints(limb, S), s, share);
      trunk -= share - back;
    }
    if (trunk > 1e-9) this.onTrunk(p, trunk);
  }

  /** The weights of every vertex of `positions` (modelling pose). */
  weights(positions: ArrayLike<number>): SkinWeights {
    const n = positions.length / 3;
    const index = new Int16Array(n * INFLUENCES).fill(-1);
    const weight = new Float32Array(n * INFLUENCES);
    for (let v = 0; v < n; v++) {
      this.weigh([positions[v * 3], positions[v * 3 + 1], positions[v * 3 + 2]]);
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
