import type { BoneData } from '../doc/types';
import { defaultBone } from '../doc/defaults';
import type { Vec3 } from '../math/types';
import { rollFromZAxis } from './bone-math';

/*
 * A plain human skeleton to begin with: its joints are then laid into a figure by hand. Bones are named
 * like those of the film's own characters, so that poses, clips and motion capture find their way.
 */

/** How the arms are held at rest: down and out as most figures are modelled, or straight to the sides. */
export type ArmsAtRest = 'A' | 'T';

/** Joints of a body one metre tall, on its left side (x > 0), looking along −y. */
const MIDDLE: [name: string, parent: string | null, head: Vec3, tail: Vec3][] = [
  ['root', null, [0, 0, 0], [0, 0.1, 0]],
  ['hips', 'root', [0, 0, 0.53], [0, 0, 0.59]],
  ['spine', 'hips', [0, 0, 0.59], [0, 0.006, 0.68]],
  ['chest', 'spine', [0, 0.006, 0.68], [0, 0.012, 0.815]],
  ['neck', 'chest', [0, 0.012, 0.815], [0, 0.002, 0.87]],
  ['head', 'neck', [0, 0.002, 0.87], [0, 0.002, 1]],
];
const LEG: [string, string, Vec3, Vec3][] = [
  ['thigh', 'hips', [0.052, 0, 0.515], [0.052, -0.008, 0.28]],
  ['shin', 'thigh', [0.052, -0.008, 0.28], [0.052, 0.01, 0.05]],
  ['foot', 'shin', [0.052, 0.01, 0.05], [0.058, -0.068, 0.012]],
  ['toe', 'foot', [0.058, -0.068, 0.012], [0.06, -0.105, 0.012]],
];
const SHOULDER: Vec3 = [0.105, 0.01, 0.805];
const ARM: [string, string, number][] = [
  ['upper_arm', 'shoulder', 0.165],
  ['forearm', 'upper_arm', 0.145],
  ['hand', 'forearm', 0.095],
];

/** The bones of a body `height` metres tall that stands at the origin. */
export function humanSkeleton(height: number, arms: ArmsAtRest = 'A'): BoneData[] {
  const out: BoneData[] = [];
  const add = (name: string, parent: string | null, a: Vec3, b: Vec3, x = 1) => {
    const [head, tail] = [a, b].map((p): Vec3 => [p[0] * height * x, p[1] * height, p[2] * height]);
    const before = parent && out.find((o) => o.name === parent);
    // elbows, knees and the back bend about X: Z looks to the front, on the feet up
    const up = name.startsWith('foot') || name.startsWith('toe') || name === 'root';
    out.push({
      ...defaultBone(name, head!, tail!),
      roll: rollFromZAxis(head!, tail!, up ? [0, 0, 1] : [0, -1, 0]),
      parent,
      use_connect: !!before && before.tail.every((v, k) => Math.abs(v - head![k]!) < 1e-9),
      use_deform: name !== 'root',
    });
  };
  for (const [name, parent, a, b] of MIDDLE) add(name, parent, a, b);
  for (const [S, x] of [
    ['L', 1],
    ['R', -1],
  ] as const) {
    add(`shoulder.${S}`, 'chest', [0.018, 0.006, 0.8], SHOULDER, x);
    // (a little bent at the elbow, so that it is clear which way it goes)
    const down = arms === 'A' ? Math.PI / 4 : 0;
    let at = SHOULDER;
    ARM.forEach(([name, parent, l], i) => {
      const fore = i ? -0.06 : 0.04;
      const to: Vec3 = [at[0] + Math.cos(down) * l, at[1] + fore * l, at[2] - Math.sin(down) * l];
      add(`${name}.${S}`, `${parent}.${S}`, at, to, x);
      at = to;
    });
    for (const [name, parent, a, b] of LEG)
      add(`${name}.${S}`, parent === 'hips' ? parent : `${parent}.${S}`, a, b, x);
  }
  return out;
}
