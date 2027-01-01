import type { Mat4, Vec3 } from '../math/types';
import type { BoneData } from '../doc/types';
import { defaultBone } from '../doc/defaults';
import { boneRestMatrix } from '../armature/bone-math';

/*
 * Joints of imported files as bones: a file says where a joint is, not where it points, so its tail is drawn where a
 * person would: to the joint most of the body hangs on, a hand's between its fingers, an end on as its parent goes.
 */

export interface Joint {
  name: string;
  /** Place of its parent in the list, before its own. */
  parent: number | null;
  head: Vec3;
  /** It holds vertices. */
  deform: boolean;
}

export const distance = (a: Readonly<Vec3>, b: Readonly<Vec3>): number =>
  Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/** The bones, with names of their own, and their rest matrices. */
export function drawBones(joints: readonly Joint[]): { bones: BoneData[]; rests: Mat4[] } {
  const size = Math.max(
    1e-3,
    ...[0, 1, 2].map((k) => {
      const [lo, hi] = joints.reduce<[number, number]>(
        ([a, b], j) => [Math.min(a, j.head[k]), Math.max(b, j.head[k])],
        [Infinity, -Infinity],
      );
      return hi - lo;
    }),
  );
  const kids: number[][] = joints.map(() => []);
  joints.forEach((j, i) => j.parent !== null && kids[j.parent].push(i));
  /** How many hang on each. */
  const under = joints.map(() => 0);
  for (let i = joints.length - 1; i >= 0; i--) {
    const p = joints[i].parent;
    if (p !== null) under[p] += 1 + under[i];
  }
  const names = new Set<string>();
  const list: string[] = [];
  const ways: Vec3[] = [];
  const rests: Mat4[] = [];
  const bones = joints.map((j, n): BoneData => {
    let name = j.name;
    for (let i = 1; names.has(name); i++) name = `${j.name}.${String(i).padStart(3, '0')}`;
    names.add(name);
    list.push(name);
    const { head } = j;
    const below = kids[n].filter((k) => distance(joints[k].head, head) > 0.004 * size);
    const most = Math.max(0, ...below.map((k) => under[k]));
    const to = below.filter((k) => under[k] === most).map((k) => joints[k].head);
    let dir = [0, 1, 2].map((c) => to.reduce((s, h) => s + h[c] / to.length, 0) - head[c]) as Vec3;
    if (!to.length || Math.hypot(...dir) < 0.004 * size) {
      const above = j.parent === null ? null : ways[j.parent];
      dir = above ? (above.map((v) => v * 0.5) as Vec3) : [0, 0, 0.05 * size];
    }
    if (Math.hypot(...dir) < 0.004 * size) dir = [0, 0, 0.01 * size];
    ways.push(dir);
    const tail: Vec3 = [head[0] + dir[0], head[1] + dir[1], head[2] + dir[2]];
    rests.push(boneRestMatrix(head, tail, 0).matrix);
    const long = Math.hypot(...dir);
    return {
      ...defaultBone(name, head, tail),
      parent: j.parent === null ? null : list[j.parent],
      use_deform: j.deform,
      head_radius: 0.1 * long,
      tail_radius: 0.05 * long,
    };
  });
  return { bones, rests };
}
