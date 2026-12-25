import type { SceneDoc } from '../../doc/scene-doc';
import type { FrameState } from '../../eval/frame-state';
import { uprightOf } from '../../constraints/relation';
import { normalizedAxes } from '../../constraints/math';
import { invert4, multiply4 } from '../../math/mat4';
import type { Mat4, Vec3 } from '../../math/types';
import { transformPoint3 } from '../../math/vec3';
import { meshBounds } from '../../mesh/types';

/*
 * Things with a handle on top: whoever carries one closes the hand round the handle, and the thing hangs upright from
 * it however the hand turns.
 */

const HANDLED =
  /\b(?:lanterns?|(?:hand|oil|storm|hurricane|paraffin)[ -]?lamps?|buckets?|pails?|baskets?|tool[ -]?box(?:es)?|lunch[ -]?box(?:es)?|(?:bird[ -]?)?cages?|suitcases?|briefcases?|(?:hand|shopping|school|carrier|paper|doctor'?s)?[ -]?bags?|satchels?|purses?|kettles?|(?:watering|paint|milk|petrol)[ -]cans?)\b/i;

/** Whether what is called so has a handle to hang from. */
export const hasHandle = (name: string): boolean => HANDLED.test(name);

/** World bounds of an object and its children's meshes (a store model's root holds its pieces), or those in the space `into`. */
export function subtreeBounds(
  doc: SceneDoc,
  fs: FrameState,
  rootId: string,
  into: Mat4 | null = null,
): { min: Vec3; max: Vec3 } | null {
  const kids = doc.childrenIndex();
  const stack = [rootId];
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  while (stack.length) {
    const id = stack.pop()!;
    const o = doc.getObject(id);
    const mesh = o?.type === 'MESH' && o.data ? doc.getMesh(o.data) : null;
    const b = mesh ? meshBounds(mesh) : null;
    const world = b ? fs.world(id) : null;
    const m = world && into ? multiply4(into, world) : world;
    if (b && m)
      for (let c = 0; c < 8; c++) {
        const p = transformPoint3(m, [
          c & 1 ? b.max[0] : b.min[0],
          c & 2 ? b.max[1] : b.min[1],
          c & 4 ? b.max[2] : b.min[2],
        ]);
        for (let k = 0; k < 3; k++) {
          min[k] = Math.min(min[k], p[k]);
          max[k] = Math.max(max[k], p[k]);
        }
      }
    for (const c of kids.get(id) ?? []) stack.push(c);
  }
  return Number.isFinite(min[0]) ? { min, max } : null;
}

/** How thick a handle is taken to be (radius, m). */
const HANDLE = 0.006;

export interface Hanging {
  /** The middle of its handle, in the axes of the thing. */
  handle: Vec3;
  /** Radius of the handle (m). */
  radius: number;
  /** How far it reaches down from the handle (m). */
  drop: number;
  /** It gives light: it is held up, not beside the leg. */
  lamp: boolean;
}

/** What reaches further down than this (statures) would drag on the ground beside the leg: it is carried before the body. */
const HANGS_LOW = 0.3;

/** Whether somebody of a height carries what hangs so beside the leg, else before the body. */
export const carriedBeside = (h: Hanging, height: number): boolean => !h.lamp && h.drop < HANGS_LOW * height;

/** How a thing hangs: from the middle of its top. Null for one without a surface. */
export function hangingOf(doc: SceneDoc, fs: FrameState, id: string): Hanging | null {
  const world = fs.world(id);
  const box = world && subtreeBounds(doc, fs, id, invert4(normalizedAxes(world)));
  if (!box) return null;
  const drop = box.max[2] - box.min[2];
  const radius = Math.min(HANDLE, drop / 4);
  const handle: Vec3 = [(box.min[0] + box.max[0]) / 2, (box.min[1] + box.max[1]) / 2, box.max[2] - radius];
  const kids = doc.childrenIndex();
  const lit = (o: string): boolean =>
    doc.getObject(o)?.type === 'LIGHT' || (kids.get(o) ?? []).some((c) => lit(c));
  return { handle, radius, drop, lamp: lit(id) || /lamp|lantern/i.test(doc.getObject(id)?.name ?? '') };
}

/** Where a thing seen at `seen` is once it hangs upright with its handle at a point: it keeps its heading. */
export function hungAt(h: Hanging, seen: Readonly<Mat4>, at: Readonly<Vec3>): Mat4 {
  const m = uprightOf(seen, [0, 0, 0]);
  const off = transformPoint3(m, h.handle);
  for (let k = 0; k < 3; k++) m[12 + k] = at[k] - off[k];
  return m;
}
