import type { Mat4, Quat, Vec3 } from '../math/types';
import { compose4, decompose4, identity4, invert4, multiply4 } from '../math/mat4';
import { eulerFromQuat, normalizeQuat, quatFromEuler, slerpQuat } from '../math/quat';
import type { ActionChannel, BoneData, Interpolation, Keyframe, VertexGroupData } from '../doc/types';
import { encodeFloat32 } from '../mesh/shape-keys';
import { M_Y_TO_Z } from './axes';
import { drawBones } from './bones';
import type { GltfNode, GltfRoot } from './gltf-types';

/*
 * Skins of a glTF file as armatures (ImportOptions.rigs). The joints of skins that share some become the bones of
 * one armature standing in the world. A bone rests where its joint is bound; its axes are the editor's (Y from head
 * to tail), so a joint's own frame J and the bone's rest frame R differ by a constant C = R⁻¹ · J, and what a joint
 * does from its bound place, D = Jrest⁻¹ · J(t) below its parent, is the pose C · D · C⁻¹.
 */

/** Turns between two keys that are further apart get frames in between: Euler keys do not go the straight way. */
const FAR_TURN = (5 * Math.PI) / 180;
/** Bytes of vertex groups one import may make (a weight for every vertex and bone). */
export const MAX_GROUP_BYTES = 400 * 1024 * 1024;

export interface RigBoneOf {
  node: number;
  name: string;
  /** C, and its inverse. */
  to: Mat4;
  from: Mat4;
  /** Inverse of the joint's bound transform below its parent. */
  back: Mat4;
  /** Transform of what stands still between its parent and it. */
  above: Mat4;
  /** The node's own transform in the file. */
  local: { t: Vec3; q: Quat; s: Vec3 };
}

export interface GltfRig {
  name: string;
  bones: BoneData[];
  of: Map<number, RigBoneOf>;
  /** What each skin's vertices are multiplied with to stand in the world, Z up. */
  place: Map<number, Mat4>;
  /** Posed as the file's nodes stand, world space, Z up. */
  world: Map<number, Mat4>;
}

type Channel = {
  node: number;
  anim: number;
  path: 'translation' | 'rotation' | 'scale' | 'weights';
  times: ArrayLike<number>;
  values: ArrayLike<number>;
  interpolation: Interpolation;
};

const nodeTRS = (n: GltfNode): RigBoneOf['local'] => {
  if (n.matrix?.length === 16) {
    const d = decompose4(n.matrix);
    return { t: d.location, q: quatFromEuler(d.rotation), s: d.scale };
  }
  const [t, r, s] = [n.translation ?? [0, 0, 0], n.rotation ?? [0, 0, 0, 1], n.scale ?? [1, 1, 1]];
  return { t: [t[0], t[1], t[2]], q: normalizeQuat([r[0], r[1], r[2], r[3]]), s: [s[0], s[1], s[2]] };
};

/** Names that say no more than that something is a figure or its skeleton, as programs give them by themselves. */
const SAYS_NOTHING =
  /^(?:armature|rig|metarig|skeleton|skin|character|figure|avatar|body|root|root[ _]?node|scene|hips|pelvis|mixamorig:?hips|object|group|node|mesh|empty|null)(?:[ ._-]?\d+)?$/i;

/** What a skeleton is called: as in its file, or like the file where that says nothing and there is no other. */
export const skeletonName = (own: string, file: string | undefined, alone: boolean): string =>
  alone && file && SAYS_NOTHING.test(own.trim()) ? file : own;

const matrixOf = (x: RigBoneOf['local']): Mat4 => compose4(x.t, eulerFromQuat(x.q), x.s);
const headOf = (m: Readonly<Mat4>): Vec3 => [m[12], m[13], m[14]];

/** The armatures the skins of the imported nodes make. `matrices` reads the 4×4 matrices of an accessor. */
export function rigsOfSkins(
  json: GltfRoot,
  imported: ReadonlySet<number>,
  animated: ReadonlySet<number>,
  matrices: (accessor: number) => ArrayLike<number>,
  warn: (m: string) => void,
): GltfRig[] {
  const nodes = json.nodes ?? [];
  const skins = json.skins ?? [];
  const parent = new Map<number, number>();
  nodes.forEach((n, i) => {
    if (imported.has(i))
      for (const c of n.children ?? []) if (imported.has(c) && !parent.has(c)) parent.set(c, i);
  });
  const local = nodes.map(nodeTRS);
  const worlds = new Map<number, Mat4>();
  const world = (i: number): Mat4 => {
    let m = worlds.get(i);
    if (!m) {
      const p = parent.get(i);
      m = multiply4(p === undefined ? M_Y_TO_Z : world(p), matrixOf(local[i]));
      worlds.set(i, m);
    }
    return m;
  };

  // the bones each skin needs: its joints, what lies between them, and what moves above them
  const used = new Set(
    nodes.flatMap((n, i) =>
      n.skin !== undefined && n.mesh !== undefined && imported.has(i) ? [n.skin] : [],
    ),
  );
  const groups: { skins: number[]; nodes: Set<number> }[] = [];
  for (const si of [...used].sort((a, b) => a - b)) {
    const joints = (skins[si]?.joints ?? []).filter((j) => imported.has(j));
    if (!joints.length || joints.length !== skins[si].joints.length) {
      warn(`Skin '${skins[si]?.name ?? si}' was left out: its joints are not all in the scene`);
      continue;
    }
    const set = new Set(joints);
    const lines = joints.map((j) => {
      const line = [j];
      for (let p = parent.get(j); p !== undefined; p = parent.get(p)) line.push(p);
      return line;
    });
    // the nodes all joints hang under stand still unless they are animated
    const shared = new Set(lines[0].filter((n) => lines.every((l) => l.includes(n))));
    for (const line of lines) {
      const last = line.reduce((k, n, i) => (animated.has(n) || set.has(n) || !shared.has(n) ? i : k), 0);
      line.slice(0, last + 1).forEach((n) => set.add(n));
    }
    const same = groups.filter((g) => [...set].some((n) => g.nodes.has(n)));
    const one = {
      skins: [...same.flatMap((g) => g.skins), si],
      nodes: new Set([...same.flatMap((g) => [...g.nodes]), ...set]),
    };
    same.forEach((g) => groups.splice(groups.indexOf(g), 1));
    groups.push(one);
  }

  return groups.map((g): GltfRig => {
    // where joints are bound: every skin's inverse matrices, brought to one place by a joint both have
    const bound = new Map<number, Mat4>();
    const place = new Map<number, Mat4>();
    const waiting = [...g.skins];
    while (waiting.length) {
      const next = Math.max(
        0,
        waiting.findIndex((s) => skins[s].joints.some((j) => bound.has(j))),
      );
      const [si] = waiting.splice(next, 1);
      const { joints, inverseBindMatrices: ibm } = skins[si];
      const all = ibm === undefined ? null : matrices(ibm);
      const inverse = (k: number): Mat4 =>
        all && all.length >= 16 * (k + 1)
          ? Array.from({ length: 16 }, (_v, i) => all[16 * k + i])
          : identity4();
      const known = joints.findIndex((j) => bound.has(j));
      const k = Math.max(0, known);
      const at = multiply4(bound.get(joints[k]) ?? world(joints[k]), inverse(k));
      place.set(si, at);
      joints.forEach((j, i) => {
        if (!bound.has(j)) bound.set(j, multiply4(at, invert4(inverse(i))));
      });
    }
    const order: number[] = [];
    const add = (n: number): void => {
      if (order.includes(n)) return;
      const p = parent.get(n);
      if (p !== undefined && g.nodes.has(p)) add(p);
      order.push(n);
    };
    [...g.nodes].sort((a, b) => a - b).forEach(add);
    const up = (n: number): number | null => {
      const p = parent.get(n);
      return p !== undefined && g.nodes.has(p) ? p : null;
    };
    for (const n of order)
      if (!bound.has(n)) {
        // no skin says where it is bound: as it stands below the bone above it
        const p = up(n);
        bound.set(n, p === null ? world(n) : multiply4(bound.get(p)!, matrixOf(local[n])));
      }

    const at = new Map(order.map((n, i) => [n, i]));
    const { bones, rests } = drawBones(
      order.map((n) => {
        const p = up(n);
        return {
          name: nodes[n].name?.trim() || `Bone${n}`,
          parent: p === null ? null : at.get(p)!,
          head: headOf(bound.get(n)!),
          deform: g.skins.some((s) => skins[s].joints.includes(n)),
        };
      }),
    );
    const of = new Map<number, RigBoneOf>();
    order.forEach((n, i) => {
      const J = bound.get(n)!;
      const p = up(n);
      const gp = parent.get(n);
      const above = p === null && gp !== undefined ? world(gp) : p === null ? M_Y_TO_Z : bound.get(p)!;
      of.set(n, {
        node: n,
        name: bones[i].name,
        to: multiply4(invert4(rests[i]), J),
        from: multiply4(invert4(J), rests[i]),
        back: multiply4(invert4(J), above),
        above,
        local: local[n],
      });
    });
    const first = skins[g.skins[0]];
    const top = parent.get(order[0]);
    return {
      name: first.name || (top !== undefined && nodes[top].name) || nodes[order[0]].name || 'Armature',
      bones,
      of,
      place,
      world: new Map(order.map((n) => [n, world(n)])),
    };
  });
}

/** The pose of a bone when its joint has these values below its parent. */
export function poseOfJoint(
  b: RigBoneOf,
  x: RigBoneOf['local'],
): { location: Vec3; rotation: Vec3; scale: Vec3 } {
  const m = multiply4(b.to, multiply4(multiply4(b.back, matrixOf(x)), b.from));
  const d = decompose4(m);
  return { location: d.location, rotation: d.rotation, scale: d.scale };
}

const AXES = [
  ['location', 'location'],
  ['rotation_euler', 'rotation'],
  ['scale', 'scale'],
] as const;

/** XYZ Euler closest to `prev` among the equivalent representations of the same rotation. */
export function compatibleEuler(e: Vec3, prev: Vec3 | null): Vec3 {
  if (!prev) return e;
  const TAU = Math.PI * 2;
  const wrap = (a: number, ref: number) => a + TAU * Math.round((ref - a) / TAU);
  const c1: Vec3 = [wrap(e[0], prev[0]), wrap(e[1], prev[1]), wrap(e[2], prev[2])];
  const c2: Vec3 = [
    wrap(e[0] + Math.PI, prev[0]),
    wrap(Math.PI - e[1], prev[1]),
    wrap(e[2] + Math.PI, prev[2]),
  ];
  const d = (c: Vec3) => Math.abs(c[0] - prev[0]) + Math.abs(c[1] - prev[1]) + Math.abs(c[2] - prev[2]);
  return d(c2) < d(c1) - 1e-9 ? c2 : c1;
}

/** A track of a joint at any second: its values before the first key and after the last are held. */
function reader(c: Channel | undefined, still: number[]): (t: number) => number[] {
  if (!c?.times.length) return () => still;
  const size = still.length;
  const at = (k: number) => Array.from({ length: size }, (_v, i) => c.values[k * size + i]);
  let k = 0;
  return (t) => {
    if (c.times[k] > t) k = 0;
    while (k + 1 < c.times.length && c.times[k + 1] <= t) k++;
    if (t <= c.times[k] || k + 1 >= c.times.length || c.interpolation === 'CONSTANT') return at(k);
    const u = (t - c.times[k]) / (c.times[k + 1] - c.times[k]);
    const [a, b] = [at(k), at(k + 1)];
    return size === 4 ? slerpQuat(a as Quat, b as Quat, u) : a.map((v, i) => v + (b[i] - v) * u);
  };
}

/** The channels of a clip from one animation of the file: frame 1 is its second 0. */
export function clipOfAnimation(rig: GltfRig, channels: readonly Channel[], fps: number): ActionChannel[] {
  const out: ActionChannel[] = [];
  for (const b of rig.of.values()) {
    const own = channels.filter((c) => c.node === b.node);
    const by = (path: Channel['path']) => own.find((c) => c.path === path);
    const [t, r, s] = [by('translation'), by('rotation'), by('scale')];
    const read = [reader(t, b.local.t), reader(r, b.local.q), reader(s, b.local.s)] as const;
    const held = own.length > 0 && own.every((c) => c.interpolation === 'CONSTANT');
    const times = [...new Set(own.flatMap((c) => Array.from(c.times)))].sort((x, y) => x - y);
    if (!times.length) times.push(0);
    if (r && !held)
      for (let k = times.length - 2; k >= 0; k--) {
        const [a, z] = [read[1](times[k]), read[1](times[k + 1])];
        const turn = 2 * Math.acos(Math.min(1, Math.abs(a.reduce((x, v, i) => x + v * z[i], 0))));
        const n = Math.min(Math.ceil(turn / FAR_TURN), Math.ceil((times[k + 1] - times[k]) * fps));
        for (let i = n - 1; i > 0; i--)
          times.splice(k + 1, 0, times[k] + ((times[k + 1] - times[k]) * i) / n);
      }
    const keys: Keyframe[][] = Array.from({ length: 9 }, () => []);
    let before: Vec3 | null = null;
    for (const time of times) {
      const p = poseOfJoint(b, {
        t: read[0](time) as Vec3,
        q: normalizeQuat(read[1](time) as Quat),
        s: read[2](time) as Vec3,
      });
      p.rotation = before = compatibleEuler(p.rotation, before);
      AXES.forEach(([, part], i) =>
        p[part].forEach((value, k) =>
          keys[3 * i + k].push({ frame: 1 + time * fps, value, interpolation: held ? 'CONSTANT' : 'LINEAR' }),
        ),
      );
    }
    AXES.forEach(([channel, part], i) => {
      const rest = part === 'scale' ? 1 : 0;
      const three = [0, 1, 2].map((k) => keys[3 * i + k]);
      const near = part === 'rotation' ? 1e-5 : 1e-6;
      if (three.every((list) => list.every((x) => Math.abs(x.value - rest) < near))) return;
      three.forEach((list, index) =>
        out.push({
          target: 'OBJECT',
          path: `pose.bones[${JSON.stringify(b.name)}].${channel}`,
          index,
          // what stays the same is one key
          keyframes: list.every((x) => Math.abs(x.value - list[0].value) < near) ? [list[0]] : list,
          extrapolation: 'CONSTANT',
        }),
      );
    });
  }
  return out;
}

/** Weights of a mesh in the file: for each vertex the same number of joints (places in the skin's list) and weights. */
export interface SkinnedVertices {
  each: number;
  joints: Float64Array;
  weights: Float64Array;
}

/** The vertex groups of a mesh under a skin, for the bones that hold any of it. */
export function groupsOfSkin(rig: GltfRig, joints: readonly number[], v: SkinnedVertices): VertexGroupData[] {
  const count = v.weights.length / v.each;
  const lists = new Map<number, number[]>();
  const sums = new Float64Array(count);
  for (let i = 0; i < v.weights.length; i++)
    if (v.weights[i] > 0) sums[Math.floor(i / v.each)] += v.weights[i];
  const need = new Set<number>();
  for (let i = 0; i < v.weights.length; i++) if (v.weights[i] > 0) need.add(v.joints[i]);
  if (need.size * count * 4 > MAX_GROUP_BYTES)
    throw new Error(
      `the weights of ${count} vertices on ${need.size} joints take too much room; import it without rigs, or a mesh with fewer vertices`,
    );
  for (const j of need) if (rig.of.has(joints[j])) lists.set(j, new Array<number>(count).fill(0));
  for (let i = 0; i < v.weights.length; i++) {
    const k = Math.floor(i / v.each);
    const list = lists.get(v.joints[i]);
    if (list && v.weights[i] > 0) list[k] += v.weights[i] / sums[k];
  }
  return [...lists]
    .sort((a, b) => a[0] - b[0])
    .map(([j, list]) => ({ name: rig.of.get(joints[j])!.name, weights: encodeFloat32(list) }));
}
