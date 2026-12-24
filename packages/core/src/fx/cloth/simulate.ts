import { z } from 'zod';
import type { Mat4, Vec3 } from '../../math/types';
import { multiply4 } from '../../math/mat4';
import type { VertexGroupData } from '../../doc/types';
import { vertexGroupWeights } from '../../mesh/shape-keys';
import type { MeshData } from '../../mesh/types';
import type { ModifierContext, ModifierHistory } from '../../modifiers/registry';
import { MeshCollider, placed } from './collide';
import { PIN_PLACES, clothBody, pinned } from './body';
import { ClothSolver, type ClothSettings } from './solver';

/*
 * A cloth at any frame: simulated from its start, whole frame by whole frame, and kept. Its places are kept for
 * every frame, its whole state for every 24th: from there a frame that was let go is worked out again, to the
 * same numbers. Frames between two whole ones lie between them.
 */

/** The parameters of the modifier CLOTH (modifiers/cloth.ts). */
export const clothSchema = z.object({
  pin: z
    .enum([...PIN_PLACES, 'GROUP'])
    .default('TOP')
    .describe('What is held: a side or corners of the mesh, or GROUP: a vertex group'),
  pin_group: z
    .string()
    .default('')
    .describe('GROUP: vertex group whose weights say how firmly each point is held'),
  pin_share: z.number().min(0).max(1).default(0.01).describe('How much of the mesh a held side takes (0…1)'),
  loose: z
    .number()
    .min(0)
    .max(20)
    .default(0)
    .describe('Farthest a free point goes from the shape without simulation (m); 0: anywhere'),
  weight: z.number().min(0.01).max(20).default(0.25).describe('kg for a square metre: silk 0.05, wool 0.5'),
  stiffness: z.number().min(0).max(1).default(0.15).describe('Resistance to folding: 0 silk … 1 cardboard'),
  stretch: z.number().min(0).max(1).default(0).describe('0 does not stretch … 1 rubber'),
  size: z
    .number()
    .min(0.2)
    .max(3)
    .default(1)
    .describe('How large the cloth is cut: 1.05 leaves folds, 0.97 is taut'),
  damping: z.number().min(0).max(1).default(0.2).describe('How soon it comes to rest'),
  wind: z.number().min(0).max(5).default(1).describe('How much of the wind it catches'),
  gravity: z.number().min(-2).max(2).default(1).describe('Share of the gravity of the scene'),
  colliders: z.array(z.string()).max(40).default([]).describe('Mesh objects it lies on or against'),
  wearer: z.array(z.string()).max(40).default([]).describe('Mesh objects that are one body: its wearer'),
  floor: z.number().nullable().default(null).describe('Height of a flat floor (world z)'),
  thickness: z
    .number()
    .min(0.0005)
    .max(0.5)
    .default(0.012)
    .describe('Distance it keeps from other things (m)'),
  friction: z.number().min(0).max(2).default(0.5).describe('How well it holds on what it lies on'),
  self: z.boolean().default(false).describe('Whether it keeps clear of itself (slower)'),
  steps: z.number().int().min(4).max(60).default(12).describe('Small steps a frame: more for fast movement'),
  settle: z.number().min(0).max(20).default(2).describe('Seconds it hangs before the first frame shows it'),
  start: z.number().nullable().default(null).describe('Frame it starts at (default: the first of the scene)'),
  seed: z.number().int().min(0).max(1e6).default(0),
  line: z.number().min(0).max(100).default(0.1).describe('kg for a metre of its loose edges: ropes, strings'),
  line_width: z.number().min(0).max(2).default(0).describe('How wide a rope is to the wind (m)'),
  loads: z
    .array(
      z.object({
        point: z.number().int().min(0),
        kg: z.number().min(-1000).max(10_000),
        area: z.number().min(0).max(1000).default(0),
      }),
    )
    .max(64)
    .default([])
    .describe('Weights that hang on points; negative ones float up. `area`: m² the wind meets'),
  follow: z
    .array(
      z.object({
        object: z.string(),
        bone: z.string().default(''),
        point: z.number().int().min(0),
        at: z.tuple([z.number(), z.number(), z.number()]),
      }),
    )
    .max(64)
    .default([])
    .describe('Held points that go along with other objects or bones: where in their space'),
  soft: z
    .number()
    .min(0)
    .max(30)
    .default(0)
    .describe('A body that goes back to its shape: how often a second it swings to and fro; 0: cloth'),
  squash: z
    .number()
    .min(0)
    .max(0.95)
    .default(0.5)
    .describe('With `soft`: how far it is pressed flat and long'),
});
export type ClothParams = z.infer<typeof clothSchema>;

/** A state is kept this often (frames). */
const KEEP_EVERY = 24;
/** Bytes of places kept for all cloths of a document. */
const MOST_BYTES = 128 * 1024 * 1024;
/** A shape that goes farther (m) or turns more (rad) than this in one frame was put somewhere else: a cut. */
const JUMP = 0.9;
const TURN = 0.9;

interface Run {
  key: string;
  solver: ClothSolver;
  size: number;
  /** The first frame, and the last the solver has worked out. */
  start: number;
  frame: number;
  shape: Float64Array;
  places: Map<number, Float32Array>;
  states: Map<number, { x: Float32Array; v: Float32Array }>;
  parts: Collider[];
  follow: ClothParams['follow'];
  /** Nothing holds it: how its shape is moved after its start does not matter. */
  free: boolean;
}

interface Collider {
  ids: readonly string[];
  mesh: MeshCollider;
  seen: { mesh: MeshData; matrix: Mat4 }[];
}

const stores = new WeakMap<object, Map<string, Run>>();

/** How firmly every point of a mesh is held. */
export function heldPoints(
  p: ClothParams,
  mesh: MeshData,
  groups: readonly VertexGroupData[] | undefined,
): Float32Array {
  if (p.pin !== 'GROUP') return pinned(mesh, p.pin, p.pin_share);
  const n = mesh.positions.length / 3;
  const g = groups?.find((x) => x.name === p.pin_group);
  return g ? vertexGroupWeights(g, n) : new Float32Array(n);
}

const settingsOf = (p: ClothParams, h: ModifierHistory): ClothSettings => ({
  substeps: p.steps,
  gravity: h.gravity.map((g) => g * p.gravity),
  stretchGive: p.stretch > 0 ? 1e-5 * Math.pow(3000, p.stretch) : 0,
  // N/m that a fold pushes back with: 0.004 for silk to 400 for cardboard
  foldGive: 1 / (0.012 * Math.pow(5e4, p.stiffness)),
  damping: 0.15 + 4 * p.damping * p.damping,
  smooth: 1.5 + 22 * p.damping,
  catches: p.wind,
  thickness: p.thickness,
  friction: p.friction,
  floor: p.floor,
  loose: p.loose,
  self: p.self,
  seed: p.seed,
  soft: p.soft > 0 ? { hertz: p.soft, squash: p.squash } : null,
});

function shapeAt(
  h: ModifierHistory,
  frame: number,
  points: number,
  follow: ClothParams['follow'],
): Float64Array | null {
  const mesh = h.inputAt(frame);
  const matrix = h.worldAt(null, frame);
  if (!mesh || !matrix || mesh.positions.length !== points * 3) return null;
  const shape = placed([{ mesh, matrix }]);
  const moved: Vec3 = [0, 0, 0];
  const own = new Set<number>();
  for (const f of follow) {
    const m = f.bone ? boneAt(h, f.object, f.bone, frame) : h.worldAt(f.object, frame);
    if (!m || f.point >= points) continue;
    const [x, y, zz] = f.at;
    own.add(f.point);
    for (let k = 0; k < 3; k++) {
      const to = m[k] * x + m[4 + k] * y + m[8 + k] * zz + m[12 + k];
      moved[k] += to - shape[f.point * 3 + k];
      shape[f.point * 3 + k] = to;
    }
  }
  // the rest of the shape goes along with them
  if (own.size)
    for (let i = 0; i < points; i++)
      if (!own.has(i)) for (let k = 0; k < 3; k++) shape[i * 3 + k] += moved[k] / own.size;
  return shape;
}

function boneAt(h: ModifierHistory, id: string, bone: string, frame: number): Mat4 | null {
  const a = h.armatureAt(id, frame);
  const b = a?.pose.bones.get(bone);
  return a && b ? multiply4(a.matrix, b.matrix) : null;
}

function partsAt(h: ModifierHistory, ids: readonly string[], frame: number) {
  return ids.flatMap((id) => h.meshAt(id, frame) ?? []);
}

const sameParts = (a: Collider['seen'], b: Collider['seen']): boolean =>
  a.length === b.length &&
  a.every((p, i) => p.mesh === b[i].mesh && p.matrix.every((v, k) => v === b[i].matrix[k]));

function begin(
  p: ClothParams,
  input: MeshData,
  ctx: ModifierContext,
  h: ModifierHistory,
  key: string,
): Run | null {
  const start = Math.floor(p.start ?? h.frameStart);
  const n = input.positions.length / 3;
  const shape = shapeAt(h, start, n, p.follow);
  if (!shape || !n) return null;
  const m = h.worldAt(null, start)!;
  const scale = Math.cbrt(
    Math.abs(
      m[0] * (m[5] * m[10] - m[6] * m[9]) -
        m[4] * (m[1] * m[10] - m[2] * m[9]) +
        m[8] * (m[1] * m[6] - m[2] * m[5]),
    ),
  );
  // the cloth is as large as its mesh is without a pose, if that has the same points
  const own = h.rest();
  const flat = own && own.positions.length === n * 3 ? own : null;
  const rest = flat ? Float64Array.from(flat.positions, (v) => v * scale) : shape;
  const held = heldPoints(p, flat ?? input, ctx.vertexGroups);
  const line = { weight: p.line, area: p.line_width };
  const body = clothBody(input, rest, held, p.weight, p.size, line, p.loads);
  const parts: Collider[] = [
    ...p.colliders.map((id) => [id]),
    ...(p.wearer.length ? [p.wearer] : []),
  ].flatMap((ids): Collider[] => {
    const seen = partsAt(h, ids, start);
    return seen.some((s) => s.mesh.faces.length) ? [{ ids, mesh: new MeshCollider(seen), seen }] : [];
  });
  const solver = new ClothSolver(
    body,
    settingsOf(p, h),
    shape,
    parts.map((c) => c.mesh),
  );
  const seconds = 1 / (ctx.fps ?? 24);
  const free = !body.held.some((w) => w > 0);
  if (p.soft > 0 && free) {
    // it goes on as it was moved until now
    const before = shapeAt(h, start - 1, n, p.follow);
    if (before) for (let i = 0; i < before.length; i++) solver.v[i] = (shape[i] - before[i]) / seconds;
  }
  const settle = Math.round(p.settle / seconds);
  let air = h.airAt(start - settle);
  for (let k = settle; k > 0; k--) {
    const next = h.airAt(start - k + 1);
    solver.step(seconds, shape, shape, [air, next]);
    air = next;
  }
  const run: Run = {
    key,
    solver,
    size: n,
    start,
    frame: start,
    shape,
    places: new Map(),
    states: new Map(),
    parts,
    follow: p.follow,
    free,
  };
  run.places.set(start, solver.x.slice());
  run.states.set(start, { x: solver.x.slice(), v: solver.v.slice() });
  return run;
}

/** Brings the solver of a run to a state kept at or before `frame`. */
function rewind(run: Run, h: ModifierHistory, frame: number): void {
  let from = run.start;
  for (const f of run.states.keys()) if (f <= frame && f > from) from = f;
  const s = run.states.get(from)!;
  run.solver.restore(s.x, s.v);
  run.frame = from;
  if (!run.free) run.shape = shapeAt(h, from, run.size, run.follow) ?? run.shape;
  for (const c of run.parts) {
    const seen = partsAt(h, c.ids, from);
    if (!c.mesh.fits(seen)) continue;
    c.seen = seen;
    c.mesh.move(seen);
    c.mesh.hold();
  }
}

/** Where the middle of a shape went and how far it turned, when that is no movement but a cut; else null. */
function cutBetween(from: Float64Array, to: Float64Array): { was: Vec3; is: Vec3; turn: number } | null {
  const n = from.length / 3;
  const was: Vec3 = [0, 0, 0];
  const is: Vec3 = [0, 0, 0];
  for (let i = 0; i < from.length; i++) {
    was[i % 3] += from[i] / n;
    is[i % 3] += to[i] / n;
  }
  let [dot, cross] = [0, 0];
  for (let i = 0; i < from.length; i += 3) {
    const [ax, ay] = [from[i] - was[0], from[i + 1] - was[1]];
    const [bx, by] = [to[i] - is[0], to[i + 1] - is[1]];
    dot += ax * bx + ay * by;
    cross += ax * by - ay * bx;
  }
  const turn = Math.atan2(cross, dot);
  const way = Math.hypot(is[0] - was[0], is[1] - was[1], is[2] - was[2]);
  return way > JUMP || Math.abs(turn) > TURN ? { was, is, turn } : null;
}

/** One frame on. */
function advance(run: Run, h: ModifierHistory, seconds: number): void {
  const frame = run.frame + 1;
  const { solver } = run;
  let from = run.shape;
  const to = (run.free ? null : shapeAt(h, frame, run.size, run.follow)) ?? from;
  const cut = cutBetween(from, to);
  const jumped = cut !== null;
  if (cut) {
    // put somewhere else: it goes along as it hangs
    const { x } = solver;
    const [c, s] = [Math.cos(cut.turn), Math.sin(cut.turn)];
    for (let i = 0; i < x.length; i += 3) {
      const [px, py] = [x[i] - cut.was[0], x[i + 1] - cut.was[1]];
      x[i] = cut.is[0] + c * px - s * py;
      x[i + 1] = cut.is[1] + s * px + c * py;
      x[i + 2] += cut.is[2] - cut.was[2];
    }
    solver.v.fill(0);
    from = to;
  }
  for (const c of run.parts) {
    const seen = partsAt(h, c.ids, frame);
    if (sameParts(seen, c.seen) || !c.mesh.fits(seen)) c.mesh.hold();
    else {
      c.mesh.move(seen);
      if (jumped) c.mesh.hold();
    }
    c.seen = seen;
  }
  solver.step(seconds, from, to, [h.airAt(frame - 1), h.airAt(frame)]);
  run.shape = to;
  run.frame = frame;
  run.places.set(frame, solver.x.slice());
  if ((frame - run.start) % KEEP_EVERY === 0 && !run.states.has(frame))
    run.states.set(frame, { x: solver.x.slice(), v: solver.v.slice() });
}

/** Lets places go when all cloths together keep too many; the states stay. */
function trim(store: Map<string, Run>, now: Run): void {
  let bytes = 0;
  for (const r of store.values()) bytes += (r.places.size + 2 * r.states.size) * r.size * 12;
  if (bytes <= MOST_BYTES) return;
  for (const r of store.values()) {
    for (const f of r.places.keys()) {
      if (bytes <= MOST_BYTES * 0.75) return;
      if (r === now && f >= now.frame - 2) continue;
      r.places.delete(f);
      bytes -= r.size * 12;
    }
  }
}

function placesAt(run: Run, h: ModifierHistory, frame: number, seconds: number): Float32Array {
  const known = run.places.get(frame);
  if (known) return known;
  if (run.frame > frame || !run.places.has(run.frame)) rewind(run, h, frame);
  else {
    // a kept state nearer to the frame than where the solver stands
    let best = run.frame;
    for (const f of run.states.keys()) if (f <= frame && f > best) best = f;
    if (best !== run.frame) rewind(run, h, frame);
  }
  while (run.frame < frame) advance(run, h, seconds);
  return run.places.get(frame) ?? run.solver.x.slice();
}

/** Where the points of a cloth are in the world at the frame of `ctx`; null: it cannot be simulated. */
export function clothAt(input: MeshData, p: ClothParams, ctx: ModifierContext): Float32Array | null {
  const h = ctx.history;
  if (!h) return null;
  let store = stores.get(h.owner);
  if (!store) stores.set(h.owner, (store = new Map()));
  const slot = `${h.ownerId}|${h.modifierId}|${ctx.forRender ? 'R' : 'V'}`;
  const key = `${h.key}|${JSON.stringify(p)}`;
  let run = store.get(slot);
  if (!run || run.key !== key || run.size * 3 !== input.positions.length) {
    const made = begin(p, input, ctx, h, key);
    if (!made) return null;
    store.set(slot, (run = made));
  }
  // what is let go at its start is moved by hand until then
  if (run.free && p.soft > 0 && ctx.frame < run.start) return null;
  const seconds = 1 / (ctx.fps ?? 24);
  const frame = Math.max(run.start, ctx.frame);
  const f0 = Math.floor(frame);
  const a = placesAt(run, h, f0, seconds);
  let out = a;
  if (frame > f0) {
    const b = placesAt(run, h, f0 + 1, seconds);
    const t = frame - f0;
    out = new Float32Array(a.length);
    for (let i = 0; i < a.length; i++) out[i] = a[i] + (b[i] - a[i]) * t;
  }
  trim(store, run);
  return out;
}
