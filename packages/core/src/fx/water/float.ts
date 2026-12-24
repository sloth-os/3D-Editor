import type { Mat4 } from '../../math/types';
import { invert4, multiply4 } from '../../math/mat4';
import type { FloatData, ModifierData, ObjectData } from '../../doc/types';
import type { MeshData } from '../../mesh/types';
import { oceanSchema, waterSettings, type OceanParams } from './settings';
import { waterGrid } from './mesh';
import { seabedMap, type SeabedMap } from './seabed';
import { OpenWater } from './surface';

/*
 * What floats rides the waves: its own movement (keys, a path, a parent) says where it is on the water, the
 * water gives it height and tilt, and carries it a little back and forth. Waves shorter than the hull
 * pass under it. A closed form of the frame, so that nothing has to be simulated or baked.
 */

/** What of the scene a floating thing's place depends on. */
export interface FloatScene {
  frame: number;
  fps: number;
  object(id: string): ObjectData | undefined;
  world(id: string): Mat4 | null;
  mesh(o: ObjectData): MeshData | null;
}

/** The ocean modifier of an object, with its parameters; null when it has none. */
export function oceanOf(
  o: Pick<ObjectData, 'modifiers'>,
): { modifier: ModifierData; params: OceanParams } | null {
  const modifier = o.modifiers.find((m) => m.type === 'OCEAN');
  const parsed = modifier && oceanSchema.safeParse(modifier.params ?? {});
  return parsed?.success ? { modifier: modifier!, params: parsed.data } : null;
}

/** The water of object `id` as things floating on it know it: with its shores, without the wakes. */
export function floatWater(scene: FloatScene, id: string): { water: OpenWater; world: Mat4 } | null {
  const o = scene.object(id);
  const ocean = o && oceanOf(o);
  const world = ocean && scene.world(id);
  if (!ocean || !world) return null;
  const p = ocean.params;
  let map: SeabedMap | null = null;
  if (p.ground.length && p.shape === 'OPEN') {
    const inv = invert4(world) ?? world;
    const items = p.ground.flatMap((g) => {
      const t = scene.object(g);
      const mesh = t?.type === 'MESH' ? scene.mesh(t) : null;
      const m = mesh && scene.world(g);
      return mesh && m ? [{ mesh, matrix: multiply4(inv, m) }] : [];
    });
    map = seabedMap(items, waterGrid(p.areas as [number, number, number, number][], p.cell, p.reach).area);
  }
  return { water: new OpenWater(waterSettings(p), scene.frame / scene.fps, map), world };
}

const S = new Float64Array(2);
const P = new Float64Array(5);

/** The matrix `m` of a thing as the water moves it. */
export function floating(scene: FloatScene, m: Mat4, f: FloatData): Mat4 {
  const w = floatWater(scene, f.water);
  if (!w) return m;
  const inv = invert4(w.world) ?? w.world;
  const x = inv[0] * m[12] + inv[4] * m[13] + inv[8] * m[14] + inv[12];
  const y = inv[1] * m[12] + inv[5] * m[13] + inv[9] * m[14] + inv[13];
  const length = Math.max(0.1, f.length);
  const width = Math.max(0.1, Math.min(f.width, length));
  // where its middle goes with the water
  w.water.move(x, y, length * 0.3, P);
  const drift = Math.min(1, Math.max(0, f.drift));
  const px = x + (P[0] - x) * drift;
  const py = y + (P[1] - y) * drift;
  // the hull's axes on the water: along it (its longer side) and across
  const l = Math.hypot(m[4], m[5]) || 1;
  let ax = m[4] / l;
  let ay = m[5] / l;
  const [ix, iy] = [inv[0] * ax + inv[4] * ay, inv[1] * ax + inv[5] * ay];
  const il = Math.hypot(ix, iy) || 1;
  ax = ix / il;
  ay = iy / il;
  if (f.along === 'X') [ax, ay] = [ay, -ax];
  const at = (u: number, v: number, size: number) =>
    w.water.heightAt(px + ax * u - ay * v, py + ay * u + ax * v, size);
  const size = length * 0.3;
  const side = Math.min(size, width * 0.6);
  const bow = at(length * 0.36, 0, size);
  const stern = at(-length * 0.36, 0, size);
  const left = at(0, width * 0.36, side);
  const right = at(0, -width * 0.36, side);
  const z = (2 * w.water.heightAt(px, py, size) + bow + stern) / 4;
  const pitch = ((bow - stern) / (0.72 * length)) * f.tilt;
  const roll = ((left - right) / (0.72 * width)) * f.tilt;
  S[0] = pitch * ax - roll * ay;
  S[1] = pitch * ay + roll * ax;
  // back into the world: the slope's normal, and the turn that brings straight up to it
  const W = w.world;
  const k = Math.hypot(W[8], W[9], W[10]) || 1;
  let nx = W[0] * -S[0] + W[4] * -S[1] + W[8];
  let ny = W[1] * -S[0] + W[5] * -S[1] + W[9];
  let nz = W[2] * -S[0] + W[6] * -S[1] + W[10];
  const nl = Math.hypot(nx, ny, nz) || 1;
  nx /= nl;
  ny /= nl;
  nz /= nl;
  const T = turnUpTo(nx, ny, nz);
  const out = multiply4(T, [...m.slice(0, 12), 0, 0, 0, 1] as unknown as Mat4);
  const [dx, dy] = [px - x, py - y];
  // (it stays as high over the level as it was put there)
  out[12] = m[12] + W[0] * dx + W[4] * dy;
  out[13] = m[13] + W[1] * dx + W[5] * dy;
  out[14] = m[14] + z * k;
  return out;
}

/** The smallest turn that brings (0, 0, 1) to a unit vector. */
function turnUpTo(x: number, y: number, z: number): Mat4 {
  // about the axis (−y, x, 0)
  const c = Math.max(-0.999999, z);
  const h = 1 / (1 + c);
  return [
    1 - x * x * h,
    -x * y * h,
    -x,
    0,
    -x * y * h,
    1 - y * y * h,
    -y,
    0,
    x,
    y,
    c,
    0,
    0,
    0,
    0,
    1,
  ] as unknown as Mat4;
}
