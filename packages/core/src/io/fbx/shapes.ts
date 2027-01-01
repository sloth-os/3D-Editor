import type { Mat4 } from '../../math/types';
import { childOf, numberOf, numbersOf } from './container';
import { numberProp, type FbxObject, type FbxScene } from './scene';

/*
 * Blend shapes. A channel has one target, or several that follow each other as its value grows (in-betweens): each
 * becomes a shape key, and the channel's value the values of its keys.
 */

export interface ShapeTarget {
  name: string;
  shape: FbxObject;
  /** What it moves of each of its vertices, in percent. */
  share: number[] | null;
}

export interface ShapeChannel {
  object: FbxObject;
  targets: ShapeTarget[];
  /** The channel's value (percent) at which each target is reached whole. */
  full: number[];
  percent: number;
}

export function shapesOf(s: FbxScene, geometry: FbxObject): ShapeChannel[] {
  const out: ShapeChannel[] = [];
  for (const { object: blend } of s.under(geometry.id)) {
    if (blend.sub !== 'BlendShape') continue;
    for (const { object: c } of s.under(blend.id)) {
      if (c.sub !== 'BlendShapeChannel') continue;
      const shapes = s.under(c.id).filter((l) => l.object.sub === 'Shape');
      if (!shapes.length) continue;
      const said = Array.from(numbersOf(childOf(c.node, 'FullWeights')));
      // (Blender gives the one shape a weight for each vertex there)
      const share = shapes.length === 1 && said.length > 1 ? said.splice(0) : null;
      const given = shapes.map((_x, i) => (shapes.length > 1 || said.length ? said[i] : 100));
      const rising = given.every((v, i) => !!v && (!i || v > given[i - 1]));
      const full = rising ? given : shapes.map((_x, i) => (100 * (i + 1)) / shapes.length);
      const name = c.name.replace(/^.*\./, '') || shapes[shapes.length - 1].object.name || 'Key';
      out.push({
        object: c,
        targets: shapes.map((l, i) => ({
          name: i === shapes.length - 1 ? name : `${name} ${Math.round(full[i])}%`,
          shape: l.object,
          share,
        })),
        full,
        percent: numberProp(c, 'DeformPercent', numberOf(childOf(c.node, 'DeformPercent'))),
      });
    }
  }
  return out;
}

/** The values of a channel's targets when it stands at so many percent: from one to the next, the mesh itself at 0. */
export function targetValues(c: ShapeChannel, percent: number): number[] {
  const { full } = c;
  const out = full.map(() => 0);
  const below = full.filter((v) => v < 0).length;
  // the stops in order, −1 for the mesh itself
  const stops = [...full.map((_v, i) => i).slice(0, below), -1, ...full.map((_v, i) => i).slice(below)];
  const at = (k: number) => (stops[k] < 0 ? 0 : full[stops[k]]);
  let k = 0;
  while (k < stops.length - 2 && percent > at(k + 1)) k++;
  const u = (percent - at(k)) / (at(k + 1) - at(k));
  if (stops[k] >= 0) out[stops[k]] = 1 - u;
  if (stops[k + 1] >= 0) out[stops[k + 1]] = u;
  return out;
}

/** Where all vertices of a mesh are in a target: the mesh's own places and what the target moves. */
export function targetPositions(
  { shape, share }: ShapeTarget,
  positions: readonly number[],
  place: Readonly<Mat4>,
): Float32Array {
  const out = Float32Array.from(positions);
  const indexes = numbersOf(childOf(shape.node, 'Indexes'));
  const moved = numbersOf(childOf(shape.node, 'Vertices'));
  const count = positions.length / 3;
  for (let i = 0; i < indexes.length && 3 * i + 2 < moved.length; i++) {
    const v = indexes[i];
    if (!(v >= 0 && v < count)) continue;
    const part = share ? (share[i] ?? 100) / 100 : 1;
    const [x, y, z] = [0, 1, 2].map((k) => part * moved[3 * i + k]);
    if (!Number.isFinite(x + y + z)) continue;
    for (let k = 0; k < 3; k++) out[3 * v + k] += place[k] * x + place[4 + k] * y + place[8 + k] * z;
  }
  return out;
}
