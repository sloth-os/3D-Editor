import type { Mat4, Vec3 } from '../../math/types';
import type { BoneData } from '../../doc/types';
import { compose4, decompose4, determinant4, identity4, invert4, multiply4 } from '../../math/mat4';
import { drawBones } from '../bones';
import { FbxError, childOf, childrenOf, numbersOf, textOf } from './container';
import { matrixOf, type FbxObject, type FbxScene } from './scene';
import { allFrames, framesOf, stillPlaces, type NodeFrame, type Placed } from './transform';

/*
 * What stands on the editor's stage for the models of a file, and where, at any moment. A model stands at U · W · V⁻¹:
 * W its place in the file, U the file's axes and unit, V what its own data is turned and scaled with. V is chosen so
 * that neither a scale of 0.01 or 100 nor a quarter turn is left on the object. Skeletons become armatures that take
 * the place of the null they hang on.
 */

/** Models below each other: deeper than any real file. */
const MAX_CHAIN = 400;

export interface Skin {
  geometry: FbxObject;
  /** Bent and twisted without losing volume (dual quaternions). */
  volume: boolean;
  /** The armature that holds it. */
  rig: Rig | null;
  clusters: {
    bone: NodeFrame;
    indexes: Int32Array;
    weights: Float64Array;
    offset: Mat4;
    bind: Mat4 | null;
  }[];
}

export interface Rig {
  name: string;
  /** The bones' names here. */
  names: Map<NodeFrame, string>;
  /** Joints, parents first. */
  joints: NodeFrame[];
  bones: BoneData[];
  /** For every skin what its mesh is multiplied with to stand in the armature at rest. */
  place: Map<Skin, Mat4>;
  item: Item;
  boneItems: Item[];
}

export type Kind = 'mesh' | 'camera' | 'light' | 'empty' | 'armature' | 'bone';

export interface Item {
  kind: Kind;
  frame: NodeFrame | null;
  parent: Item | null;
  /** What the model shows. */
  attribute: FbxObject | null;
  /** V⁻¹. */
  back: Mat4;
  /** It stands without scale. */
  rigid: boolean;
  skin: Skin | null;
  bone: { rig: Rig; name: string; toRest: Mat4; offset: Mat4; length: number } | null;
  /** At the moment last asked for: its own transform, and where it stands (a bone: in its armature). */
  own: { location: Vec3; rotation: Vec3; scale: Vec3 };
  actual: Mat4;
}

export interface Stage {
  frames: NodeFrame[];
  roots: NodeFrame[];
  still: Placed[];
  /** Parents first. */
  items: Item[];
  rigs: Rig[];
}

const IDENTITY = identity4();
const STILL = { location: [0, 0, 0] as Vec3, rotation: [0, 0, 0] as Vec3, scale: [1, 1, 1] as Vec3 };

const directions = (m: Readonly<Mat4>): Mat4 => [...m.slice(0, 12), 0, 0, 0, 1];
const lengthOf = (m: Readonly<Mat4>, c: number): number => Math.hypot(m[4 * c], m[4 * c + 1], m[4 * c + 2]);

/** The place without scale or mirror: it looks where −Z looked, and Y stays up. */
function rigidOf(m: Readonly<Mat4>): Mat4 {
  const unit = (v: Vec3, fallback: Vec3): Vec3 => {
    const l = Math.hypot(...v);
    return l > 1e-12 ? [v[0] / l, v[1] / l, v[2] / l] : fallback;
  };
  const z = unit([m[8], m[9], m[10]], [0, 0, 1]);
  const y0: Vec3 = [m[4], m[5], m[6]];
  const d = y0[0] * z[0] + y0[1] * z[1] + y0[2] * z[2];
  const y = unit(
    [y0[0] - d * z[0], y0[1] - d * z[1], y0[2] - d * z[2]],
    Math.abs(z[1]) < 0.9 ? unit([-z[1] * z[0], 1 - z[1] * z[1], -z[1] * z[2]], [0, 1, 0]) : [1, 0, 0],
  );
  const x: Vec3 = [y[1] * z[2] - y[2] * z[1], y[2] * z[0] - y[0] * z[2], y[0] * z[1] - y[1] * z[0]];
  return [...x, 0, ...y, 0, ...z, 0, m[12], m[13], m[14], 1];
}

/** A camera looks along its X, a light along its −Y in the file; both along −Z here. */
const CAMERA_AXES: Mat4 = [0, 0, 1, 0, 0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 0, 1];
const LIGHT_AXES: Mat4 = [1, 0, 0, 0, 0, 0, -1, 0, 0, 1, 0, 0, 0, 0, 0, 1];

const isJointModel = (s: FbxScene, o: FbxObject): boolean =>
  /^(LimbNode|Limb|Root)$/.test(o.sub) ||
  s
    .under(o.id)
    .some(
      ({ object: a }) =>
        a.kind === 'NodeAttribute' &&
        (/^(LimbNode|Limb|Root)$/.test(a.sub) || textOf(childOf(a.node, 'TypeFlags')) === 'Skeleton'),
    );

const HOST_CAMERA = /^(Producer (Perspective|Front|Back|Right|Left|Top|Bottom)|Camera Switcher)$/;

/** Clusters with the models they follow. */
function skinsOf(
  s: FbxScene,
  by: ReadonlyMap<string, NodeFrame>,
  warn: (m: string) => void,
): Map<string, Skin> {
  const out = new Map<string, Skin>();
  for (const deformer of s.objects.values()) {
    if (deformer.kind !== 'Deformer' || deformer.sub !== 'Skin') continue;
    const geometry = s.over(deformer.id).find((l) => l.object.kind === 'Geometry')?.object;
    if (!geometry) continue;
    const skin: Skin = out.get(geometry.id) ?? {
      geometry,
      volume: textOf(childOf(deformer.node, 'SkinningType')) === 'DualQuaternion',
      rig: null,
      clusters: [],
    };
    for (const { object: c } of s.under(deformer.id)) {
      if (c.sub !== 'Cluster') continue;
      const model = s.under(c.id).find((l) => l.object.kind === 'Model')?.object;
      const bone = model && by.get(model.id);
      if (!bone) continue;
      const indexes = Int32Array.from(numbersOf(childOf(c.node, 'Indexes')));
      const weights = Float64Array.from(numbersOf(childOf(c.node, 'Weights')));
      const link = matrixOf(childOf(c.node, 'TransformLink'));
      const offset = matrixOf(childOf(c.node, 'Transform'));
      const flat = (m: Mat4 | null) => !m || Math.abs(determinant4(m)) < 1e-30;
      // (the mesh as the bone saw it when it was bound; without it the mesh as it stands)
      const usable = flat(offset) ? null : offset;
      skin.clusters.push({
        bone,
        indexes,
        weights,
        offset: usable ?? IDENTITY,
        bind: flat(link) ? null : link,
      });
      if (!usable) warn('A skin does not say how it was bound: it was bound as the file stands');
    }
    if (skin.clusters.length) out.set(geometry.id, skin);
  }
  return out;
}

export function stageOf(s: FbxScene, name: string, warn: (m: string) => void): Stage {
  const roots = framesOf(s, warn).filter((n) => !(HOST_CAMERA.test(n.object.name) && !n.children.length));
  const frames = allFrames(roots);
  const by = new Map(frames.map((n) => [n.object.id, n]));
  const index = new Map(frames.map((n, i) => [n, i]));
  const depth = new Int32Array(frames.length);
  frames.forEach((n, i) => {
    depth[i] = n.parent ? depth[index.get(n.parent)!] + 1 : 0;
    if (depth[i] > MAX_CHAIN)
      throw new FbxError(`The objects of the file hang on each other more than ${MAX_CHAIN} deep`);
  });
  const placed = stillPlaces(roots);
  const still = frames.map((n) => placed.get(n)!);
  const U = s.toWorld;
  const at = (n: NodeFrame) => still[index.get(n)!];
  const skins = skinsOf(s, by, warn);

  // ---------------------------------------------------------------- joints and their skeletons

  const joint = new Set<NodeFrame>();
  for (const n of frames) if (isJointModel(s, n.object)) joint.add(n);
  for (const k of skins.values()) for (const c of k.clusters) joint.add(c.bone);
  // what lies between two joints belongs to the skeleton
  for (const n of [...joint]) {
    const between: NodeFrame[] = [];
    for (let p = n.parent; p; p = p.parent) {
      if (joint.has(p)) {
        between.forEach((x) => joint.add(x));
        break;
      }
      between.push(p);
    }
  }
  const group = new Map<NodeFrame, NodeFrame>();
  const find = (n: NodeFrame): NodeFrame => {
    let r = n;
    while (group.get(r) !== r) r = group.get(r)!;
    return r;
  };
  const top = (n: NodeFrame): NodeFrame => {
    let t = n;
    while (t.parent && joint.has(t.parent)) t = t.parent;
    return t;
  };
  const union = (a: NodeFrame, b: NodeFrame) => group.set(find(a), find(b));
  for (const n of frames) if (joint.has(n) && top(n) === n) group.set(n, n);
  for (const k of skins.values()) for (const c of k.clusters) union(top(c.bone), top(k.clusters[0].bone));
  // skeletons on the same null are one
  const onNull = new Map<NodeFrame, NodeFrame>();
  for (const n of group.keys())
    if (n.parent) {
      if (onNull.has(n.parent)) union(n, onNull.get(n.parent)!);
      else onNull.set(n.parent, n);
    }
  const tops = new Map<NodeFrame, NodeFrame[]>();
  for (const n of group.keys()) {
    const r = find(n);
    if (!tops.has(r)) tops.set(r, []);
    tops.get(r)!.push(n);
  }

  const chainOf = (n: NodeFrame): (NodeFrame | null)[] => {
    const out: (NodeFrame | null)[] = [];
    for (let p = n.parent; p; p = p.parent) out.push(p);
    return [...out, null];
  };
  interface Plan {
    stand: NodeFrame | null;
    joints: NodeFrame[];
  }
  const planOf = new Map<NodeFrame, Plan>();
  const plans: Plan[] = [];
  const standing = new Set<NodeFrame>();
  for (const list of tops.values()) {
    const lines = list.map(chainOf);
    const stand = lines[0].find((p) => lines.every((l) => l.includes(p))) ?? null;
    list.forEach((t) => {
      for (let p = t.parent; p && p !== stand; p = p.parent) joint.add(p);
    });
    plans.push({ stand, joints: [] });
    const plan = plans[plans.length - 1];
    for (const t of list) planOf.set(t, plan);
    for (const p of lines.flat()) if (p && p !== stand && joint.has(p) && !planOf.has(p)) planOf.set(p, plan);
  }
  for (const n of frames) {
    if (!joint.has(n)) continue;
    const plan = planOf.get(n) ?? planOf.get(n.parent!)!;
    planOf.set(n, plan);
    plan.joints.push(n);
  }

  // ---------------------------------------------------------------- which way the data of a model lies

  const scaleU = lengthOf(U, 0);
  const turnU: Mat4 = directions(U).map((v, i) => (i < 12 ? v / scaleU : v));
  const mirrored = determinant4(U) < 0;
  const size = (m: Readonly<Mat4>) => Math.cbrt(Math.abs(determinant4(directions(m))));
  const upright = (m: Readonly<Mat4>) => {
    const l = lengthOf(m, 2);
    return l > 0 && m[10] / l > 0.99999;
  };
  const same = equalsTurn(turnU);
  const world = frames.map((_n, i) => multiply4(U, still[i].world));
  /** Whether a model stands upright only when its data is left as it lies in the file (1), or turned (−1). */
  const asItLies = world.map((w) => {
    if (same || mirrored) return -1;
    const [raw, turned] = [upright(w), upright(multiply4(w, invert4(turnU)))];
    return raw === turned ? 0 : raw ? 1 : -1;
  });
  const votes = frames.reduce((v, n, i) => v + (joint.has(n) || skins.size ? 0 : asItLies[i]), 0);
  const backOf = (n: NodeFrame): Mat4 => {
    const i = index.get(n)!;
    const raw = asItLies[i] === 1 || (asItLies[i] === 0 && votes > 0);
    const g = size(still[i].world);
    const plain =
      !(g >= 30 || (g > 0 && g <= 1 / 30)) || Math.abs(Math.log(g * scaleU)) >= Math.abs(Math.log(g));
    const back = raw ? IDENTITY : invert4(turnU);
    const by1 = plain ? 1 / scaleU : 1;
    return back.map((v, k) => (k < 12 ? v * by1 : v));
  };

  // ---------------------------------------------------------------- what stands there

  const items: Item[] = [];
  const itemOf = new Map<NodeFrame, Item>();
  const make = (kind: Kind, frame: NodeFrame | null, parent: Item | null, init: Partial<Item> = {}): Item => {
    const it: Item = {
      kind,
      frame,
      parent,
      attribute: null,
      back: frame ? backOf(frame) : IDENTITY,
      rigid: false,
      skin: null,
      bone: null,
      own: STILL,
      actual: IDENTITY,
      ...init,
    };
    items.push(it);
    settleItem(it, frame ? world[index.get(frame)!] : null);
    return it;
  };
  const rigs: Rig[] = [];
  const boneOf = new Map<NodeFrame, Item>();
  const shows = (n: NodeFrame) =>
    s
      .under(n.object.id)
      .filter((l) => /^(Geometry|NodeAttribute)$/.test(l.object.kind))
      .map((l) => l.object);
  const contentOf = (n: NodeFrame): { kind: Kind; attribute: FbxObject | null } => {
    const all = shows(n);
    const shape = all.find((a) => a.kind === 'Geometry' && a.sub !== 'Shape');
    if (shape) {
      if (childOf(shape.node, 'Vertices') || childOf(shape.node, 'PointsIndex'))
        return { kind: 'mesh', attribute: shape };
      warn(
        `'${n.object.name}' is ${/nurb/i.test(shape.sub) ? 'a NURBS shape' : `of a kind of shape (${shape.sub || 'unknown'}) that is not read`}: it came in as an empty; make polygons of it before it is saved`,
      );
      return { kind: 'empty', attribute: null };
    }
    const a = all[0] ?? null;
    if (a && (a.sub === 'Camera' || a.sub === 'CameraStereo')) return { kind: 'camera', attribute: a };
    if (a?.sub === 'Light') return { kind: 'light', attribute: a };
    return { kind: 'empty', attribute: a };
  };

  const buildRig = (plan: Plan, parent: Item | null): Rig => {
    const { stand } = plan;
    const content = stand ? contentOf(stand) : null;
    const takes = stand !== null && content?.kind === 'empty' && !itemOf.has(stand);
    const item = takes
      ? make('armature', stand, parent, { rigid: true })
      : make('armature', null, parent, { rigid: true });
    if (takes) {
      itemOf.set(stand, item);
      standing.add(stand);
    }
    const own = [...skins.values()].filter((k) => planOf.get(k.clusters[0].bone) === plan);
    const back = invert4(item.actual);
    const { bound, place } = bindOf(own, plan.joints);
    const order = new Map(plan.joints.map((n, i) => [n, i]));
    const heads = plan.joints.map((n) => multiply4(back, bound.get(n)!));
    const held = new Set(own.flatMap((k) => k.clusters.filter((c) => c.indexes.length).map((c) => c.bone)));
    const { bones, rests } = drawBones(
      plan.joints.map((n, i) => ({
        name: n.object.name.trim() || `Bone${i + 1}`,
        parent: n.parent && order.has(n.parent) ? order.get(n.parent)! : null,
        head: [heads[i][12], heads[i][13], heads[i][14]],
        deform: held.has(n),
      })),
    );
    const rig: Rig = {
      name: takes ? stand.object.name || name : name,
      names: new Map(plan.joints.map((n, i) => [n, bones[i].name])),
      joints: plan.joints,
      bones,
      place: new Map([...place].map(([k, m]) => [k, multiply4(back, m)])),
      item,
      boneItems: [],
    };
    rigs.push(rig);
    for (const k of own) k.rig = rig;
    plan.joints.forEach((n, i) => {
      const p = n.parent && order.has(n.parent) ? order.get(n.parent)! : null;
      const b = make('bone', n, p === null ? item : rig.boneItems[p], {
        back: IDENTITY,
        bone: {
          rig,
          name: bones[i].name,
          toRest: multiply4(invert4(heads[i]), rests[i]),
          offset: multiply4(invert4(rests[i]), p === null ? IDENTITY : rests[p]),
          length: Math.hypot(...[0, 1, 2].map((k) => bones[i].tail[k] - bones[i].head[k])),
        },
      });
      rig.boneItems.push(b);
      boneOf.set(n, b);
    });
    return rig;
  };

  /** Where joints were bound (Z up, metres), and where each skin's mesh stood then. */
  const bindOf = (own: readonly Skin[], joints: readonly NodeFrame[]) => {
    const bound = new Map<NodeFrame, Mat4>();
    const place = new Map<Skin, Mat4>();
    const waiting = [...own];
    let apart = 0;
    while (waiting.length) {
      const next = Math.max(
        0,
        waiting.findIndex((k) => k.clusters.some((c) => bound.has(c.bone))),
      );
      const [k] = waiting.splice(next, 1);
      // the cluster that holds most says best where the mesh was
      const known = k.clusters.filter((c) => bound.has(c.bone));
      const c = (known.length ? known : k.clusters).reduce((a, b) =>
        b.indexes.length > a.indexes.length ? b : a,
      );
      const link = bound.get(c.bone) ?? multiply4(U, c.bind ?? at(c.bone).world);
      const mesh = multiply4(link, c.offset);
      place.set(k, mesh);
      for (const x of k.clusters) {
        const m = multiply4(mesh, invert4(x.offset));
        const was = bound.get(x.bone);
        if (!was) bound.set(x.bone, m);
        else if (x.indexes.length)
          apart = Math.max(apart, Math.hypot(was[12] - m[12], was[13] - m[13], was[14] - m[14]));
      }
    }
    if (apart > 0.005)
      warn(
        `Meshes of one skeleton were bound in different poses (${(apart * 100).toFixed(1)} cm apart): the first pose is taken for all`,
      );
    // a joint no skin says anything of: as a bind pose of the file has it, else as it stands
    const pose = new Map<NodeFrame, Mat4>();
    for (const o of s.objects.values())
      if (o.kind === 'Pose' && /BindPose/.test(`${o.sub} ${textOf(childOf(o.node, 'Type'))}`))
        for (const p of childrenOf(o.node, 'PoseNode')) {
          const id = childOf(p, 'Node')?.values[0];
          const n = by.get(
            typeof id === 'string' ? id.replace(/^(.*)\0\x01(.*)$/, '$2::$1') : String(id as number),
          );
          const m = matrixOf(childOf(p, 'Matrix'));
          if (n && m && !pose.has(n) && Math.abs(determinant4(m)) > 1e-30) pose.set(n, m);
        }
    // (a pose that knows only some of them would tear them from the others)
    const posed = joints.every((n) => bound.has(n) || pose.has(n));
    for (const n of joints) {
      if (bound.has(n)) continue;
      const p = n.parent && joints.includes(n.parent) ? n.parent : null;
      const [here, above] = [n, p].map((x) => x && ((posed && pose.get(x)) || at(x).world));
      bound.set(n, p ? multiply4(multiply4(bound.get(p)!, invert4(above!)), here!) : multiply4(U, here!));
    }
    return { bound, place };
  };

  const waitingRigs = new Map<NodeFrame | null, Plan[]>();
  for (const p of plans) {
    if (!waitingRigs.has(p.stand)) waitingRigs.set(p.stand, []);
    waitingRigs.get(p.stand)!.push(p);
  }
  for (const p of waitingRigs.get(null) ?? []) buildRig(p, null);
  const skinned: { frame: NodeFrame; attribute: FbxObject; parent: Item | null }[] = [];
  for (const n of frames) {
    const parent = n.parent ? (boneOf.get(n.parent) ?? itemOf.get(n.parent) ?? null) : null;
    const content = contentOf(n);
    const skin = content.kind === 'mesh' ? skins.get(content.attribute!.id) : undefined;
    if (boneOf.has(n)) {
      // a joint may be a mesh or a light too: that hangs on its bone
      if (content.kind !== 'empty' && !skin) stand(n, content, boneOf.get(n)!);
    } else if (!waitingRigs.has(n) || content.kind !== 'empty') {
      if (skin) skinned.push({ frame: n, attribute: content.attribute!, parent });
      const it = skin ? make('empty', n, parent) : stand(n, content, parent);
      itemOf.set(n, it);
    }
    for (const p of waitingRigs.get(n) ?? []) buildRig(p, itemOf.get(n) ?? parent);
  }
  // a skinned mesh stands where its armature does: its bones carry it
  for (const k of skinned) {
    const it = itemOf.get(k.frame)!;
    const skin = skins.get(k.attribute.id)!;
    const rig = skin.rig!;
    Object.assign(it, {
      kind: 'mesh',
      attribute: k.attribute,
      skin,
      parent: rig.item,
      back: IDENTITY,
      own: STILL,
    });
    it.actual = rig.item.actual;
  }

  function stand(
    n: NodeFrame,
    content: { kind: Kind; attribute: FbxObject | null },
    parent: Item | null,
  ): Item {
    const axes = content.kind === 'camera' ? CAMERA_AXES : content.kind === 'light' ? LIGHT_AXES : null;
    return make(content.kind, n, parent, {
      attribute: content.attribute,
      ...(axes ? { back: axes, rigid: true } : {}),
    });
  }

  return { frames, roots, still, items: inOrder(items), rigs };
}

/** Parents first (a skinned mesh may have been made before its armature). */
function inOrder(items: readonly Item[]): Item[] {
  const out: Item[] = [];
  const seen = new Set<Item>();
  for (const it of items) {
    const line: Item[] = [];
    for (let x: Item | null = it; x && !seen.has(x); x = x.parent) {
      line.push(x);
      seen.add(x);
    }
    out.push(...line.reverse());
  }
  return out;
}

const equalsTurn = (m: Readonly<Mat4>): boolean => IDENTITY.every((v, i) => Math.abs(v - m[i]) < 1e-9);

/** Puts an item where its model stands (`world`: U · W), below where its parent really stands. */
export function settleItem(it: Item, world: Readonly<Mat4> | null): void {
  const p = it.parent;
  if (it.skin) {
    it.actual = p!.actual;
    return;
  }
  if (it.bone) {
    const { rig, toRest, offset } = it.bone;
    // where the bone should be in its armature, below the bone it hangs on as that one could follow
    const posed = multiply4(multiply4(invert4(rig.item.actual), world!), toRest);
    const above = p!.bone ? multiply4(offset, invert4(p!.actual)) : offset;
    it.own = decompose4(multiply4(above, posed));
    const own = compose4(it.own.location, it.own.rotation, it.own.scale);
    it.actual = p!.bone
      ? multiply4(p!.actual, multiply4(invert4(offset), own))
      : multiply4(invert4(offset), own);
    return;
  }
  const above = !p
    ? null
    : p.bone
      ? multiply4(
          p.bone.rig.item.actual,
          multiply4(p.actual, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, p.bone.length, 0, 1]),
        )
      : p.actual;
  let wanted = world ? multiply4(world, it.back) : (above ?? IDENTITY);
  if (it.rigid) wanted = rigidOf(wanted);
  const local = above ? multiply4(invert4(above), wanted) : wanted;
  it.own = decompose4(local);
  if (it.rigid && !above) it.own.scale = [1, 1, 1];
  const own = compose4(it.own.location, it.own.rotation, it.own.scale);
  it.actual = above ? multiply4(above, own) : own;
}
