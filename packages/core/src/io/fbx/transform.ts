import type { Mat4, Vec3 } from '../../math/types';
import { identity4, multiply4, scaling4, transpose4, translation4 } from '../../math/mat4';
import { numberProp, vectorProp, ROOT, type FbxObject, type FbxScene } from './scene';

/*
 * Where a model stands. Its own transform is
 *
 *   T · Roff · Rp · Rpre · R · Rpost⁻¹ · Rp⁻¹ · Soff · Sp · S · Sp⁻¹
 *
 * and how much of its parent's scale it takes over is its inherit type. The geometric transform moves what the
 * model shows, not its children.
 */

const DEG = Math.PI / 180;
const IDENTITY = identity4();

/** The axes of a rotation order in the turn's product, the last turned first: XYZ is Z·Y·X. */
const ORDERS = ['ZYX', 'YZX', 'XZY', 'ZXY', 'YXZ', 'XYZ', 'ZYX'] as const;

function axisTurn(axis: string, angle: number): Mat4 {
  const [c, s] = [Math.cos(angle), Math.sin(angle)];
  if (axis === 'X') return [1, 0, 0, 0, 0, c, s, 0, 0, -s, c, 0, 0, 0, 0, 1];
  if (axis === 'Y') return [c, 0, -s, 0, 0, 1, 0, 0, s, 0, c, 0, 0, 0, 0, 1];
  return [c, s, 0, 0, -s, c, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
}

/** The turn of three angles in degrees, in one of FBX's rotation orders. */
export function turnOf(v: Readonly<Vec3>, order = 0): Mat4 {
  let m: Mat4 | null = null;
  for (const axis of ORDERS[order] ?? ORDERS[0]) {
    const angle = v['XYZ'.indexOf(axis)] * DEG;
    if (!angle) continue;
    const t = axisTurn(axis, angle);
    m = m ? multiply4(m, t) : t;
  }
  return m ?? IDENTITY;
}

const isZero = (v: Readonly<Vec3>): boolean => !v[0] && !v[1] && !v[2];
const shift = (v: Readonly<Vec3>, by = 1): Mat4 => translation4([v[0] * by, v[1] * by, v[2] * by]);
/** A product that leaves out what does nothing. */
const chain = (list: (Mat4 | null)[]): Mat4 =>
  list.reduce<Mat4>((m, x) => (x ? (m === IDENTITY ? x : multiply4(m, x)) : m), IDENTITY);

/** A model's transform, taken apart so that it can be put together again for any values of its curves. */
export interface NodeFrame {
  object: FbxObject;
  parent: NodeFrame | null;
  children: NodeFrame[];
  translation: Vec3;
  rotation: Vec3;
  scaling: Vec3;
  order: number;
  inherit: number;
  /** Between T and R, between R and S, after S. */
  before: Mat4 | null;
  pre: Mat4 | null;
  post: Mat4 | null;
  middle: Mat4 | null;
  after: Mat4 | null;
  geometric: Mat4 | null;
}

/** Models of the scene as a tree; one that hangs on several others, or on itself, hangs on the first. */
export function framesOf(s: FbxScene, warn: (m: string) => void): NodeFrame[] {
  const all = new Map<string, NodeFrame>();
  const roots: NodeFrame[] = [];
  const add = (object: FbxObject, parent: NodeFrame | null): NodeFrame => {
    const v = (name: string, fallback: Vec3 = [0, 0, 0]) => vectorProp(object, name, fallback);
    const [roff, rp, soff, sp] = [
      v('RotationOffset'),
      v('RotationPivot'),
      v('ScalingOffset'),
      v('ScalingPivot'),
    ];
    // (turns before and after its own, and their order, count only when they are switched on, and not for limits alone)
    const active =
      numberProp(object, 'RotationActive', 0) !== 0 && !numberProp(object, 'RotationSpaceForLimitOnly', 0);
    const zero: Vec3 = [0, 0, 0];
    const [pre, post] = active ? [v('PreRotation'), v('PostRotation')] : [zero, zero];
    const add3 = (a: Vec3, b: Vec3, c: Vec3): Vec3 => [
      a[0] - b[0] + c[0],
      a[1] - b[1] + c[1],
      a[2] - b[2] + c[2],
    ];
    const before: Vec3 = [roff[0] + rp[0], roff[1] + rp[1], roff[2] + rp[2]];
    const middle = add3(soff, rp, sp);
    const [gt, gr, gs] = [
      v('GeometricTranslation'),
      v('GeometricRotation'),
      v('GeometricScaling', [1, 1, 1]),
    ];
    const plain = isZero(gt) && isZero(gr) && gs.every((x) => x === 1);
    const n: NodeFrame = {
      object,
      parent,
      children: [],
      translation: v('Lcl Translation'),
      rotation: v('Lcl Rotation'),
      scaling: v('Lcl Scaling', [1, 1, 1]),
      order: active ? numberProp(object, 'RotationOrder', 0) : 0,
      inherit: numberProp(object, 'InheritType', 0),
      before: isZero(before) ? null : shift(before),
      pre: isZero(pre) ? null : turnOf(pre),
      post: isZero(post) ? null : transpose4(turnOf(post)),
      middle: isZero(middle) ? null : shift(middle),
      after: isZero(sp) ? null : shift(sp, -1),
      geometric: plain ? null : chain([shift(gt), turnOf(gr), scaling4(gs)]),
    };
    all.set(object.id, n);
    (parent ? parent.children : roots).push(n);
    return n;
  };
  /** (by a list, not by calls: a chain of models may be as long as the file likes) */
  const open: [string, NodeFrame | null][] = [[ROOT, null]];
  const grow = () => {
    while (open.length) {
      const [id, parent] = open.pop()!;
      for (const { object, prop } of s.under(id)) {
        if (object.kind !== 'Model' || prop) continue;
        if (all.has(object.id)) {
          warn(`'${object.name}' hangs on several objects: it was put on one of them`);
          continue;
        }
        open.push([object.id, add(object, parent)]);
      }
    }
  };
  grow();
  // models that hang on nothing (some writers leave the scene's own connections out)
  for (const o of s.objects.values())
    if (o.kind === 'Model' && !all.has(o.id) && !s.over(o.id).some((l) => l.object.kind === 'Model')) {
      open.push([o.id, add(o, null)]);
      grow();
    }
  return roots;
}

/** Everything below some models and they themselves, parents first. */
export function allFrames(roots: readonly NodeFrame[]): NodeFrame[] {
  const out = [...roots];
  for (let i = 0; i < out.length; i++) for (const c of out[i].children) out.push(c);
  return out;
}

export interface Placed {
  /** File coordinates. */
  world: Mat4;
  /** Its turn alone, and what of the world transform is scale and shear. */
  turn: Mat4;
  scale: Mat4;
  own: Vec3;
}

export interface LocalValues {
  t: Readonly<Vec3>;
  r: Readonly<Vec3>;
  s: Readonly<Vec3>;
}

/** Where a model stands when its parent stands at `above`, with these values of its translation, rotation, scale. */
export function placeFrame(n: NodeFrame, above: Placed | null, x: LocalValues): Placed {
  const turn = chain([n.pre, turnOf(x.r, n.order), n.post]);
  const local = chain([shift(x.t), n.before, turn, n.middle, scaling4(x.s), n.after]);
  const own: Vec3 = [x.s[0], x.s[1], x.s[2]];
  if (!above) return { world: local, turn, scale: scaling4(own), own };
  const world = multiply4(above.world, local);
  const turned = multiply4(above.turn, turn);
  let linear: Mat4;
  if (n.inherit === 1) linear = world;
  else {
    // the parent's scale without its turn: applied to the model's own axes, or (2) without the parent's own scale
    let scale = above.scale;
    if (n.inherit === 2) {
      const back = above.own.map((v) => (v ? 1 / v : 1)) as Vec3;
      scale = multiply4(scale, scaling4(back));
    }
    linear = multiply4(turned, multiply4(scale, scaling4(own)));
    // (where it stands, its pivots included, is measured in the parent's space as it is)
    for (let i = 0; i < 3; i++) linear[12 + i] = world[12 + i];
  }
  return { world: linear, turn: turned, scale: multiply4(transpose4(turned), noShift(linear)), own };
}

const noShift = (m: Readonly<Mat4>): Mat4 => [...m.slice(0, 12), 0, 0, 0, 1];

/** The world transform at rest: the values the models themselves have. */
export function stillPlaces(roots: readonly NodeFrame[]): Map<NodeFrame, Placed> {
  const out = new Map<NodeFrame, Placed>();
  for (const n of allFrames(roots))
    out.set(
      n,
      placeFrame(n, n.parent ? out.get(n.parent)! : null, {
        t: n.translation,
        r: n.rotation,
        s: n.scaling,
      }),
    );
  return out;
}
