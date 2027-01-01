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
 * it however the hand turns. Things on a stick (an umbrella, a broom, a flag) are held by the stick, upright too.
 */

const HANDLED =
  /\b(?:lanterns?|(?:hand|oil|storm|hurricane|paraffin)[ -]?lamps?|buckets?|pails?|baskets?|tool[ -]?box(?:es)?|lunch[ -]?box(?:es)?|(?:bird[ -]?)?cages?|suitcases?|briefcases?|(?:hand|shopping|school|carrier|paper|doctor'?s)?[ -]?bags?|satchels?|purses?|kettles?|(?:watering|paint|milk|petrol)[ -]cans?)\b/i;

const ROOF = /\b(?:umbrellas?|parasols?)\b/i;
const ON_A_STICK =
  /\b(?:umbrellas?|parasols?|brooms?|mops?|rakes?|shovels?|spades?|pitchforks?|hoes?|spears?|lances?|halberds?|staffs?|sceptres?|walking[ -]?sticks?|canes?|(?:hand|small|paper)?[ -]?flags?|torch(?:es)?|oars?|paddles?|(?:fishing|butterfly|landing)[ -]?nets?|fishing[ -]?rods?|lollipops?)\b/i;

/** Whether what is called so has a handle to hang from. */
export const hasHandle = (name: string): boolean => HANDLED.test(name);

/** Whether what is called so is held by its stick. */
export const hasStick = (name: string): boolean => !hasHandle(name) && ON_A_STICK.test(name);

/** Whether who holds what is called so keeps it upright, in a hand closed round its handle or its stick. */
export const heldUpright = (name: string): boolean => hasHandle(name) || hasStick(name);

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
  /** It gives light, or stands on a stick: it is held up, not beside the leg. */
  up: boolean;
  /** It is held by its stick. */
  stick?: boolean;
  /** An umbrella: it is held up over the head. */
  roof?: boolean;
}

/** What reaches further down than this (statures) would drag on the ground beside the leg: it is carried before the body. */
const HANGS_LOW = 0.3;

/** Whether somebody of a height carries what hangs so beside the leg, else before the body. */
export const carriedBeside = (h: Hanging, height: number): boolean => !h.up && h.drop < HANGS_LOW * height;

/** A stick thicker than this (radius, m) is a post: no hand closes round it. */
const STICK = 0.04;
/** Heights at which a thing is cut to find its stick. */
const CUTS = 40;
/** Where on a stick shorter than the hand is high somebody holds it, from its lower end. */
const LOW_ON_IT = 0.16;
/** A long stick does not touch the ground (m). */
const OFF_THE_GROUND = 0.03;

/**
 * Where a hand holds a thing by its stick: on the longest stretch that is as thin as a stick, so high that a broom or a
 * staff stands on the ground beside who holds it, else near its lower end. `hand` is how high the hand is (m; null: always
 * low on it, as an umbrella is). In the space `into`; null when nothing of it is a stick.
 */
function stickOf(
  doc: SceneDoc,
  fs: FrameState,
  rootId: string,
  into: Mat4,
  box: { min: Vec3; max: Vec3 },
  hand: number | null,
): { at: Vec3; radius: number } | null {
  const long = box.max[2] - box.min[2];
  const cuts = Array.from({ length: CUTS }, (_, i) => ({
    z: box.min[2] + (long * (i + 0.5)) / CUTS,
    lo: [Infinity, Infinity],
    hi: [-Infinity, -Infinity],
  }));
  const kids = doc.childrenIndex();
  const stack = [rootId];
  while (stack.length) {
    const id = stack.pop()!;
    stack.push(...(kids.get(id) ?? []));
    const o = doc.getObject(id);
    const mesh = o?.type === 'MESH' && o.data ? doc.getMesh(o.data) : null;
    const world = mesh && fs.world(id);
    if (!mesh || !world) continue;
    const m = multiply4(into, world);
    const p: Vec3[] = [];
    for (let i = 0; i + 2 < mesh.positions.length; i += 3)
      p.push(transformPoint3(m, [mesh.positions[i], mesh.positions[i + 1], mesh.positions[i + 2]]));
    for (const f of mesh.faces)
      f.forEach((v, i) => {
        const [a, b] = [p[v], p[f[(i + 1) % f.length]]];
        const [low, high] = a[2] < b[2] ? [a, b] : [b, a];
        const first = Math.max(0, Math.ceil(((low[2] - box.min[2]) / long) * CUTS - 0.5));
        for (let c = first; c < CUTS && cuts[c].z <= high[2]; c++) {
          const t = (cuts[c].z - low[2]) / (high[2] - low[2] || 1);
          for (let k = 0; k < 2; k++) {
            const x = low[k] + (high[k] - low[k]) * t;
            cuts[c].lo[k] = Math.min(cuts[c].lo[k], x);
            cuts[c].hi[k] = Math.max(cuts[c].hi[k], x);
          }
        }
      });
  }
  const radius = (c: (typeof cuts)[number]) => Math.max(c.hi[0] - c.lo[0], c.hi[1] - c.lo[1]) / 2;
  let best: [number, number] | null = null;
  for (let i = 0, from = 0; i <= CUTS; i++) {
    if (i < CUTS && radius(cuts[i]) <= STICK) continue;
    if (i > from && (!best || i - from > best[1] - best[0])) best = [from, i];
    from = i + 1;
  }
  if (!best || best[1] - best[0] < 3) return null;
  const [bottom, top] = [cuts[best[0]].z, cuts[best[1] - 1].z];
  const stood = hand === null ? -Infinity : box.min[2] + hand - OFF_THE_GROUND;
  const want = stood > bottom + LOW_ON_IT * (top - bottom) && stood < top - 0.1 * (top - bottom);
  const z = want ? stood : bottom + LOW_ON_IT * (top - bottom);
  const c =
    cuts[Math.min(best[1] - 1, Math.max(best[0], Math.round(((z - box.min[2]) / long) * CUTS - 0.5)))];
  return { at: [(c.lo[0] + c.hi[0]) / 2, (c.lo[1] + c.hi[1]) / 2, z], radius: radius(c) };
}

/**
 * How a thing hangs: from the middle of its top, or from the hand closed round its stick (`hand`: how high that is).
 * Null for one without a surface.
 */
export function hangingOf(doc: SceneDoc, fs: FrameState, id: string, hand = 0.9): Hanging | null {
  const world = fs.world(id);
  const into = world && invert4(normalizedAxes(world));
  const box = into && subtreeBounds(doc, fs, id, into);
  if (!box) return null;
  const drop = box.max[2] - box.min[2];
  const name = doc.getObject(id)?.name ?? '';
  const roof = ROOF.test(name);
  const stick = hasStick(name) ? stickOf(doc, fs, id, into, box, roof ? null : hand) : null;
  if (stick)
    return {
      handle: stick.at,
      radius: stick.radius,
      drop: stick.at[2] - box.min[2],
      up: true,
      stick: true,
      ...(roof ? { roof } : {}),
    };
  const radius = Math.min(HANDLE, drop / 4);
  const handle: Vec3 = [(box.min[0] + box.max[0]) / 2, (box.min[1] + box.max[1]) / 2, box.max[2] - radius];
  const kids = doc.childrenIndex();
  const lit = (o: string): boolean =>
    doc.getObject(o)?.type === 'LIGHT' || (kids.get(o) ?? []).some((c) => lit(c));
  return { handle, radius, drop, up: lit(id) || /lamp|lantern/i.test(name) };
}

/** Where a thing seen at `seen` is once it hangs upright with its handle at a point: it keeps its heading. */
export function hungAt(h: Hanging, seen: Readonly<Mat4>, at: Readonly<Vec3>): Mat4 {
  const m = uprightOf(seen, [0, 0, 0]);
  const off = transformPoint3(m, h.handle);
  for (let k = 0; k < 3; k++) m[12 + k] = at[k] - off[k];
  return m;
}
