import type { ClipBone, Quat, SceneDoc, Vec3 } from '../src';
import { armatureSource, fromQuat4, multiplyQuat, quatFromEuler } from '../src';
import { carryOver, motionRig } from '../src/clips/mocap/carry';

/*
 * Writes BVH files as programs for motion capture do: what a figure of a scene does, on a skeleton of other
 * proportions that stands with its arms out, in centimetres, Y up.
 */

type Plan = [name: string, parent: string | null, offset: Vec3, end?: Vec3];

/** Names and proportions of a common kind of file; offsets in centimetres, Y up, facing +Z. */
export const MOCAP_BODY: readonly Plan[] = [
  ['Hips', null, [0, 0, 0]],
  ['LeftUpLeg', 'Hips', [10, -4, 0]],
  ['LeftLeg', 'LeftUpLeg', [0, -47, 0]],
  ['LeftFoot', 'LeftLeg', [0, -40, 0]],
  ['LeftToeBase', 'LeftFoot', [3, -7, 15], [1, 0, 6]],
  ['RightUpLeg', 'Hips', [-10, -4, 0]],
  ['RightLeg', 'RightUpLeg', [0, -47, 0]],
  ['RightFoot', 'RightLeg', [0, -40, 0]],
  ['RightToeBase', 'RightFoot', [-3, -7, 15], [-1, 0, 6]],
  ['Spine', 'Hips', [0, 9, 0]],
  ['Spine1', 'Spine', [0, 13, -1]],
  ['Spine2', 'Spine1', [0, 13, 0]],
  ['Neck', 'Spine2', [0, 17, 1]],
  ['Head', 'Neck', [0, 10, 1], [0, 18, 0]],
  ['LeftShoulder', 'Spine2', [4, 11, 0]],
  ['LeftArm', 'LeftShoulder', [13, 0, 0]],
  ['LeftForeArm', 'LeftArm', [27, 0, 0]],
  ['LeftHand', 'LeftForeArm', [25, 0, 0], [17, 0, 0]],
  ['RightShoulder', 'Spine2', [-4, 11, 0]],
  ['RightArm', 'RightShoulder', [-13, 0, 0]],
  ['RightForeArm', 'RightArm', [-27, 0, 0]],
  ['RightHand', 'RightForeArm', [-25, 0, 0], [-17, 0, 0]],
];

const HIP_HEIGHT = 98;
const DEG = 180 / Math.PI;
const inv = (q: Quat): Quat => [-q[0], -q[1], -q[2], q[3]];
/** Z up → Y up. */
const toY = quatFromEuler([-Math.PI / 2, 0, 0]);

export interface BvhFixtureOptions {
  from: number;
  to: number;
  /** Frames a second of the file (the scene's by default: then every frame is one of the scene). */
  names?: (name: string) => string;
  /** A first frame with the arms out, as many files have. */
  tPose?: boolean;
  /** Trembling of the joints, degrees. */
  shake?: number;
  /** How far the floor of the recording lies below 0 (cm). */
  deep?: number;
}

/** The text of a BVH file of what an armature of a scene does. */
export function bvhOfFigure(doc: SceneDoc, object: string, o: BvhFixtureOptions): string {
  const at = new Map<string, Vec3>();
  for (const [name, parent, off] of MOCAP_BODY) {
    const p = parent ? at.get(parent)! : ([0, HIP_HEIGHT, 0] as Vec3);
    at.set(name, [p[0] + off[0], p[1] + off[1], p[2] + off[2]]);
  }
  const z = (v: Vec3): Vec3 => [v[0] / 100, -v[2] / 100, v[1] / 100];
  const bones: ClipBone[] = MOCAP_BODY.map(([name, parent, , end]) => {
    const child = MOCAP_BODY.find((x) => x[1] === name && !/Leg|Shoulder/.test(x[0]))?.[0];
    const own = at.get(name)!;
    const e = end ?? [0, 5, 0];
    return {
      name,
      parent,
      head: z(own),
      tail: z(child ? at.get(child)! : [own[0] + e[0], own[1] + e[1], own[2] + e[2]]),
      roll: 0,
    };
  });
  const rig = motionRig(bones);
  const source = armatureSource(doc, doc.resolveObject(object)!);
  const n = o.to - o.from + 1;
  const m = carryOver(source.read(o.from, n), source.rig, rig);
  const slot = new Map([...rig.slots].map(([s, b]) => [b, s]));
  let seed = 7;
  const chance = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff - 0.5) * 2;

  const lines: string[] = ['HIERARCHY'];
  const name = o.names ?? ((x) => x);
  const write = (j: Plan, depth: number) => {
    const t = '\t'.repeat(depth);
    lines.push(`${t}${j[1] ? 'JOINT' : 'ROOT'} ${name(j[0])}`, `${t}{`);
    lines.push(`${t}\tOFFSET ${j[2].map((v) => v.toFixed(4)).join(' ')}`);
    lines.push(
      `${t}\tCHANNELS ${j[1] ? '3' : '6 Xposition Yposition Zposition'} Zrotation Xrotation Yrotation`,
    );
    for (const c of MOCAP_BODY) if (c[1] === j[0]) write(c, depth + 1);
    if (j[3]) lines.push(`${t}\tEnd Site`, `${t}\t{`, `${t}\t\tOFFSET ${j[3].join(' ')}`, `${t}\t}`);
    lines.push(`${t}}`);
  };
  write(MOCAP_BODY[0], 0);
  const order: Plan[] = [];
  const list = (j: Plan) => {
    order.push(j);
    for (const c of MOCAP_BODY) if (c[1] === j[0]) list(c);
  };
  list(MOCAP_BODY[0]);

  const frames: string[] = [];
  if (o.tPose) frames.push([0, HIP_HEIGHT, 0, ...order.flatMap(() => [0, 0, 0])].join(' '));
  for (let i = 0; i < n; i++) {
    const turned = new Map<string, Quat>();
    const nums: number[] = [];
    for (const [bone, parent] of order) {
      const above = parent ? turned.get(parent)! : ([0, 0, 0, 1] as Quat);
      const s = slot.get(bone);
      const q = s ? m.turns.get(s)![i] : above;
      turned.set(bone, q);
      const local = multiplyQuat(multiplyQuat(toY, multiplyQuat(inv(above), q)), inv(toY));
      const r = fromQuat4(local);
      // R = Rz · Rx · Ry
      const x = Math.asin(Math.max(-1, Math.min(1, r[6])));
      const e = [Math.atan2(-r[4], r[5]), x, Math.atan2(-r[2], r[10])];
      nums.push(...e.map((v) => v * DEG + (o.shake ?? 0) * chance()));
    }
    // the hips from the hip joints
    const h = fromQuat4(m.turns.get('hips')![i]);
    const off: Vec3 = [0, 0, 0.04];
    const p = m.mid[i];
    const hips = [0, 1, 2].map((k) => p[k] + h[k] * off[0] + h[4 + k] * off[1] + h[8 + k] * off[2]);
    frames.push(
      [hips[0] * 100, hips[2] * 100 - (o.deep ?? 0), -hips[1] * 100, ...nums]
        .map((v) => v.toFixed(4))
        .join(' '),
    );
  }
  lines.push(
    'MOTION',
    `Frames: ${frames.length}`,
    `Frame Time: ${(1 / doc.getScene().fps).toFixed(6)}`,
    ...frames,
  );
  return lines.join('\n') + '\n';
}
