import { z } from 'zod';
import type { Mat4, Quat, Vec3 } from '../../math/types';
import { invert4 } from '../../math/mat4';
import type { MeshData } from '../../mesh/types';
import { createMesh } from '../../mesh/types';
import type { ModifierContext, ModifierHistory } from '../../modifiers/registry';
import { hash01, streamKey } from '../../instancing/random';
import { Body } from '../../physics/body';
import { PhysicsWorld } from '../../physics/world';
import { buildCollisionShape } from '../../physics/shapes';
import { decomposeRigid, mat3ToQuat, quatToMat3, slerpQ } from '../../physics/vmath';

/*
 * How the pieces of a broken thing fly, fall and come to rest: a small world of rigid bodies of their own,
 * which begins at the frame of the break, so that what breaks late in a film costs no more than what breaks
 * at its start. The place of every piece is kept for every frame of the run; a frame between two of them
 * lies between their places. A run depends on nothing but its settings, the mesh and how what it touches moves.
 */

const vector = z.tuple([z.number(), z.number(), z.number()]);

export const SHATTER_WAYS = ['BURST', 'CRUMBLE'] as const;
export const CRUMBLE_ORDERS = ['TOP', 'BOTTOM', 'IMPACT', 'RANDOM'] as const;

export const shatterSchema = z.object({
  frame: z.number().int().default(1).describe('Frame it breaks at'),
  starts: z
    .array(z.number().int().min(0))
    .max(1001)
    .default([])
    .describe('First vertex of each piece in the mesh, and the number of vertices'),
  impact: vector.default([0, 0, 0]).describe('Where it is hit, in the space of the object'),
  force: z.number().min(0).max(200).default(3).describe('Speed of the pieces next to the impact (m/s)'),
  reach: z.number().min(0.001).max(1000).default(1).describe('How far from the impact it is felt (m)'),
  direction: vector
    .nullable()
    .default(null)
    .describe('Where the blow goes (world); null: away from the impact'),
  spin: z.number().min(0).max(20).default(1).describe('How much the pieces turn'),
  way: z.enum(SHATTER_WAYS).default('BURST'),
  seconds: z.number().min(0).max(120).default(0).describe('CRUMBLE: until the last piece has come loose'),
  order: z.enum(CRUMBLE_ORDERS).default('TOP').describe('CRUMBLE: which pieces come loose first'),
  hold: z
    .number()
    .min(0)
    .nullable()
    .default(null)
    .describe('Pieces farther from the impact than this stay (m)'),
  density: z.number().min(1).max(30_000).default(2200).describe('kg/m³'),
  friction: z.number().min(0).max(5).default(0.8),
  bounce: z.number().min(0).max(1).default(0.05),
  gravity: z.number().min(-2).max(4).default(1).describe('Share of the gravity of the scene'),
  touches: z.array(z.string()).max(60).default([]).describe('Ids of the objects the pieces fall on'),
  floor: z.number().nullable().default(null).describe('Height of a floor they fall on (world z)'),
  run: z
    .number()
    .min(0.5)
    .max(60)
    .default(12)
    .describe('Seconds after the break until everything lies still'),
  seed: z.number().int().default(0),
});
export type ShatterParams = z.infer<typeof shatterSchema>;

/** Steps of the world in a second. */
const STEPS = 240;
/** Numbers kept of a piece at a frame: its middle and how it is turned. */
const POSE = 7;
/** Bytes of places kept for all broken things of a document. */
const MOST_BYTES = 96 * 1024 * 1024;

interface Piece {
  body: Body;
  /** Frame it comes loose (after the break); null: it stays. */
  loose: number | null;
  velocity: Vec3;
  spin: Vec3;
}

interface Run {
  key: string;
  world: PhysicsWorld;
  pieces: Piece[];
  /** What the pieces touch and stands still. */
  ground: Body[];
  /** What the pieces touch and moves, by id. */
  movers: { id: string; body: Body }[];
  /** Vertices of the pieces in the world at the break. */
  at: Float64Array;
  start: number;
  /** Last frame worked out, and the last there is. */
  frame: number;
  end: number;
  poses: Float32Array[];
  /** Everything has come to rest: later frames are the same. */
  still: boolean;
  shown: { pose: Float32Array; matrix: string; mesh: MeshData } | null;
}

const stores = new WeakMap<object, Map<string, Run>>();

const at = (m: Readonly<Mat4>, x: number, y: number, z: number): Vec3 => [
  m[0] * x + m[4] * y + m[8] * z + m[12],
  m[1] * x + m[5] * y + m[9] * z + m[13],
  m[2] * x + m[6] * y + m[10] * z + m[14],
];

/** When and how each piece comes loose. */
function blows(p: ShatterParams, middles: Float64Array, hit: Vec3, fps: number) {
  const n = middles.length / 3;
  const key = streamKey(p.seed, 0x510c);
  const far = (i: number) =>
    Math.hypot(middles[i * 3] - hit[0], middles[i * 3 + 1] - hit[1], middles[i * 3 + 2] - hit[2]);
  let [low, high, most] = [Infinity, -Infinity, 1e-9];
  for (let i = 0; i < n; i++) {
    low = Math.min(low, middles[i * 3 + 2]);
    high = Math.max(high, middles[i * 3 + 2]);
    most = Math.max(most, far(i));
  }
  const l = p.direction ? Math.hypot(...p.direction) : 0;
  const way = l > 0 ? p.direction!.map((v) => v / l) : null;
  return Array.from({ length: n }, (_, i) => {
    const d = far(i);
    const r = (c: number) => hash01(key, i, c);
    const stays = p.hold !== null && d > p.hold * (0.88 + 0.24 * r(0));
    const crumbles = p.way === 'CRUMBLE';
    let loose = 0;
    if (crumbles) {
      const up = (middles[i * 3 + 2] - low) / Math.max(1e-9, high - low);
      const share = { TOP: 1 - up, BOTTOM: up, IMPACT: d / most, RANDOM: r(1) }[p.order];
      const t = p.order === 'RANDOM' ? share : 0.75 * share + 0.25 * r(1);
      loose = Math.round(t * p.seconds * fps);
    }
    // the blow is felt less the farther away, and not by all the same
    const felt = p.force * Math.exp(-((d / p.reach) ** 2)) * (0.65 + 0.7 * r(2));
    const out = [0, 1, 2].map((k) => (middles[i * 3 + k] - hit[k]) / Math.max(1e-6, d));
    const dir = [0, 1, 2].map((k) => (way ? way[k] + 0.45 * out[k] : out[k]) + 0.35 * (r(3 + k) - 0.5));
    const size = Math.max(0.02, p.reach * 0.2);
    // (a loosened stone is not thrown: it slips)
    const slip = crumbles ? 0.25 : 0;
    const velocity = dir.map((v, k) => v * felt + slip * (r(6 + k) - 0.5) * (k === 2 ? 0 : 1)) as Vec3;
    const turn = Math.min(25, felt / size) * p.spin + slip * 2;
    const spin = [0, 1, 2].map((k) => (r(9 + k) - 0.5) * 2 * turn) as Vec3;
    return { loose: stays ? null : loose, velocity, spin };
  });
}

function begin(mesh: MeshData, p: ShatterParams, h: ModifierHistory, fps: number, key: string): Run | null {
  const M = h.worldAt(null, p.frame);
  const n = p.starts.length - 1;
  if (!M || n < 1 || p.starts[n] !== mesh.positions.length / 3) return null;
  const places = new Float64Array(mesh.positions.length);
  for (let i = 0; i < places.length; i += 3)
    places.set(at(M, mesh.positions[i], mesh.positions[i + 1], mesh.positions[i + 2]), i);
  // how it moved when it broke: the pieces go on that way
  const drift: Vec3 = [0, 0, 0];
  const before = h.worldAt(null, p.frame - 1);
  if (before) {
    const v = [12, 13, 14].map((k) => (M[k] - before[k]) * fps);
    if (Math.hypot(...v) < 80) v.forEach((x, k) => (drift[k] = x));
  }

  const bodies: Body[] = [];
  const pieces: Piece[] = [];
  const middles = new Float64Array(n * 3);
  const shapes = Array.from({ length: n }, (_, i) => {
    const own = places.slice(p.starts[i] * 3, p.starts[i + 1] * 3);
    const mid = [0, 0, 0];
    for (let k = 0; k < own.length; k++) mid[k % 3] += own[k] / (own.length / 3);
    // a little smaller than it looks, so that neighbours do not push each other apart before anything happens
    const hull = Array.from(own, (v, k) => (v - mid[k % 3]) * 0.97);
    const built = buildCollisionShape('CONVEX_HULL', createMesh({ positions: hull }), [1, 1, 1], {
      dynamic: true,
    });
    const com = 'error' in built ? [0, 0, 0] : built.com;
    for (let k = 0; k < 3; k++) middles[i * 3 + k] = mid[k] + com[k];
    return built;
  });
  const hit = at(M, ...p.impact);
  const how = blows(p, middles, hit, fps);
  shapes.forEach((built, i) => {
    if ('error' in built) return;
    const body = new Body({
      id: `piece ${i}`,
      index: bodies.length,
      shape: built.shape,
      shapeType: built.type,
      com: built.com,
      scale: [1, 1, 1],
      unitInertia: built.inertia,
      mode: how[i].loose === null ? 'STATIC' : 'KINEMATIC',
      mass: Math.max(1e-4, built.volume * p.density),
      friction: p.friction,
      restitution: p.bounce,
      margin: 0.002,
      linearDamping: 0.04,
      angularDamping: 0.12,
      position: [middles[i * 3], middles[i * 3 + 1], middles[i * 3 + 2]],
      orientation: [0, 0, 0, 1],
    });
    bodies.push(body);
    pieces.push({ body, ...how[i], velocity: how[i].velocity.map((v, k) => v + drift[k]) as Vec3 });
  });
  if (pieces.length !== n) return null;

  const start = p.frame;
  const end = start + Math.ceil((p.run + (p.way === 'CRUMBLE' ? p.seconds : 0)) * fps);
  const movers: Run['movers'] = [];
  const still: Body[] = [];
  const ground = (id: string, m: MeshData, matrix: Mat4, moves: boolean) => {
    const { position, rotation, scale } = decomposeRigid(matrix);
    const built = buildCollisionShape('MESH', m, scale, { dynamic: false });
    if ('error' in built) return;
    const body = new Body({
      id,
      index: bodies.length,
      shape: built.shape,
      shapeType: built.type,
      com: [0, 0, 0],
      scale,
      unitInertia: built.inertia,
      mode: moves ? 'KINEMATIC' : 'STATIC',
      mass: 1,
      friction: 0.9,
      restitution: 0.4,
      margin: 0.002,
      linearDamping: 0,
      angularDamping: 0,
      position,
      orientation: mat3ToQuat(rotation),
    });
    bodies.push(body);
    if (moves) movers.push({ id, body });
    else still.push(body);
  };
  for (const id of p.touches) {
    const o = h.meshAt(id, start);
    if (!o) continue;
    const moves = [1, 7, 23, 61, end - start].some((d) => {
      const m = h.worldAt(id, start + d);
      return !!m && m.some((v, k) => Math.abs(v - o.matrix[k]) > 1e-6);
    });
    ground(id, o.mesh, o.matrix, moves);
  }
  if (p.floor !== null) {
    const r = 200;
    const [x, y] = hit;
    const f = p.floor;
    const plane = createMesh({
      positions: [x - r, y - r, f, x + r, y - r, f, x + r, y + r, f, x - r, y + r, f],
      faces: [[0, 1, 2, 3]],
    });
    ground('floor', plane, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], false);
  }
  // what reaches a little into the ground when it breaks (a thing keyed to land) is lifted out of it
  let top = -Infinity;
  for (let v = 2; v < places.length; v += 3) top = Math.max(top, places[v]);
  pieces.forEach(({ body: b, loose }, i) => {
    if (loose === null) return;
    let low = b.pz;
    for (let v = p.starts[i] * 3 + 2; v < p.starts[i + 1] * 3; v += 3) low = Math.min(low, places[v]);
    const up = crossing(still, [b.px, b.py, top + 0.02], [b.px, b.py, low]);
    if (up && up.n[2] > 0.5) b.setPose([b.px, b.py, b.pz + up.at[2] - low + 0.002], b.orientation);
  });
  const world = new PhysicsWorld(bodies, {
    gravity: h.gravity.map((v) => v * p.gravity) as Vec3,
    iterations: 10,
  });
  const run: Run = {
    key,
    world,
    pieces,
    movers,
    ground: still,
    at: places,
    start,
    frame: start,
    end,
    poses: [],
    still: false,
    shown: null,
  };
  run.poses.push(capture(run));
  return run;
}

function capture(run: Run): Float32Array {
  const out = new Float32Array(run.pieces.length * POSE);
  run.pieces.forEach(({ body: b }, i) => out.set([b.px, b.py, b.pz, b.qx, b.qy, b.qz, b.qw], i * POSE));
  return out;
}

/** Where a way goes through a surface of what stands still, from its front to its back. */
function crossing(ground: readonly Body[], from: Vec3, to: Vec3): { at: Vec3; n: Vec3 } | null {
  let best: { t: number; n: Vec3 } | null = null;
  const found: number[] = [];
  for (const g of ground) {
    if (g.shape.kind !== 'mesh') continue;
    const { verts, tris, normals, bvh } = g.shape.mesh;
    const R = g.R;
    const own = (p: Vec3): Vec3 => {
      const [x, y, z] = [p[0] - g.px, p[1] - g.py, p[2] - g.pz];
      return [R[0] * x + R[3] * y + R[6] * z, R[1] * x + R[4] * y + R[7] * z, R[2] * x + R[5] * y + R[8] * z];
    };
    const [a, b] = [own(from), own(to)];
    found.length = 0;
    bvh.query(
      Math.min(a[0], b[0]),
      Math.min(a[1], b[1]),
      Math.min(a[2], b[2]),
      Math.max(a[0], b[0]),
      Math.max(a[1], b[1]),
      Math.max(a[2], b[2]),
      found,
    );
    for (const t of found) {
      const n = [normals[t * 3], normals[t * 3 + 1], normals[t * 3 + 2]];
      const v = [0, 1, 2].map((k) => tris[t * 3 + k] * 3);
      const side = (p: Vec3) =>
        (p[0] - verts[v[0]]) * n[0] + (p[1] - verts[v[0] + 1]) * n[1] + (p[2] - verts[v[0] + 2]) * n[2];
      const [da, db] = [side(a), side(b)];
      if (!(da > 0) || db > 0) continue;
      const s = da / (da - db);
      if (best && s >= best.t) continue;
      const q = [0, 1, 2].map((k) => a[k] + (b[k] - a[k]) * s);
      // inside its three edges
      const inside = [0, 1, 2].every((e) => {
        const [i, j] = [v[e], v[(e + 1) % 3]];
        const d = [0, 1, 2].map((k) => verts[j + k] - verts[i + k]);
        const w = [0, 1, 2].map((k) => q[k] - verts[i + k]);
        return (
          n[0] * (d[1] * w[2] - d[2] * w[1]) +
            n[1] * (d[2] * w[0] - d[0] * w[2]) +
            n[2] * (d[0] * w[1] - d[1] * w[0]) >=
          0
        );
      });
      if (!inside) continue;
      best = {
        t: s,
        n: [
          R[0] * n[0] + R[1] * n[1] + R[2] * n[2],
          R[3] * n[0] + R[4] * n[1] + R[5] * n[2],
          R[6] * n[0] + R[7] * n[1] + R[8] * n[2],
        ],
      };
    }
  }
  if (!best) return null;
  const { t, n } = best;
  return { at: [0, 1, 2].map((k) => from[k] + (to[k] - from[k]) * t) as Vec3, n };
}

/** Works out the next frame. */
function advance(run: Run, h: ModifierHistory, fps: number): void {
  const since = run.frame - run.start;
  let released = false;
  let waits = false;
  for (const p of run.pieces) {
    if (p.loose === null) continue;
    if (p.loose > since) waits = true;
    if (p.loose !== since) continue;
    const b = p.body;
    b.mode = 'DYNAMIC';
    [b.vx, b.vy, b.vz] = p.velocity;
    [b.wx, b.wy, b.wz] = p.spin;
    b.updateMassState();
    released = true;
  }
  // what lay on a stone that has come loose does not lie still any more
  if (released)
    for (const { body: b } of run.pieces)
      if (b.dynamic) {
        b.awake = true;
        b.sleepTime = 0;
      }
  for (const { id, body } of run.movers) {
    const m = h.worldAt(id, run.frame + 1);
    if (!m) continue;
    const { position, rotation } = decomposeRigid(m);
    run.world.setKinematicTarget(body, position, mat3ToQuat(rotation));
  }
  run.world.air = h.airAt(run.frame + 1);
  const was = run.pieces.map(({ body: b }): Vec3 => [b.px, b.py, b.pz]);
  const steps = Math.max(1, Math.round(STEPS / fps));
  for (let i = 0; i < steps; i++) run.world.step(1 / fps / steps, (i + 1) / steps);
  // a fast piece, or one pressed down by others, that went through a surface is put back on it
  run.pieces.forEach(({ body: b }, i) => {
    if (!b.dynamic || !b.awake) return;
    const through = crossing(run.ground, was[i], [b.px, b.py, b.pz]);
    if (!through) {
      // a flat piece that stands deep in the ground is helped out of it
      const poly = b.shape.kind === 'poly' ? b.shape.poly.verts : null;
      let low = 0;
      for (let v = 0; poly && v < poly.length; v += 3)
        low = Math.min(low, b.R[6] * poly[v] + b.R[7] * poly[v + 1] + b.R[8] * poly[v + 2]);
      const under = crossing(run.ground, [b.px, b.py, b.pz], [b.px, b.py, b.pz + low]);
      const deep = under && under.n[2] > 0.5 ? under.at[2] - b.pz - low : 0;
      if (deep > 0.2 * b.boundingRadius) b.setPose([b.px, b.py, b.pz + 0.6 * deep], b.orientation);
      return;
    }
    const { at: q, n } = through;
    const off = Math.min(b.thinHalf, b.boundingRadius) + 0.002;
    b.setPose([q[0] + n[0] * off, q[1] + n[1] * off, q[2] + n[2] * off], b.orientation);
    const into = Math.min(0, b.vx * n[0] + b.vy * n[1] + b.vz * n[2]);
    b.vx = (b.vx - into * n[0]) * 0.7;
    b.vy = (b.vy - into * n[1]) * 0.7;
    b.vz = (b.vz - into * n[2]) * 0.7;
  });
  run.frame++;
  run.poses.push(capture(run));
  if (!waits && !run.movers.length && run.pieces.every(({ body: b }) => !b.dynamic || !b.awake))
    run.still = true;
}

function poseAt(run: Run, h: ModifierHistory, frame: number, fps: number): Float32Array {
  const last = Math.min(frame, run.end);
  while (run.frame < last && !run.still) advance(run, h, fps);
  return run.poses[Math.min(last, run.frame) - run.start];
}

/** Lets the runs go that were not asked for last, when all together keep too much. */
function trim(store: Map<string, Run>, now: string): void {
  let bytes = 0;
  for (const r of store.values()) bytes += r.poses.length * r.pieces.length * POSE * 4 + r.at.length * 8;
  for (const [k, r] of store) {
    if (bytes <= MOST_BYTES) return;
    if (k === now) continue;
    store.delete(k);
    bytes -= r.poses.length * r.pieces.length * POSE * 4 + r.at.length * 8;
  }
}

function runOf(mesh: MeshData, p: ShatterParams, ctx: ModifierContext): Run | null {
  const h = ctx.history;
  if (!h) return null;
  let store = stores.get(h.owner);
  if (!store) stores.set(h.owner, (store = new Map()));
  const slot = `${h.ownerId}|${h.modifierId}|${ctx.forRender ? 'R' : 'V'}`;
  const key = `${h.key}|${ctx.fps ?? 24}|${JSON.stringify(p)}|${mesh.positions.length}`;
  let run = store.get(slot);
  if (run?.key !== key) {
    const made = begin(mesh, p, h, ctx.fps ?? 24, key);
    if (!made) {
      store.delete(slot);
      return null;
    }
    run = made;
  }
  store.delete(slot);
  store.set(slot, run!);
  trim(store, slot);
  return run!;
}

/** The pieces where they are at the frame of `ctx`, in the space of the object. */
export function shattered(mesh: MeshData, p: ShatterParams, ctx: ModifierContext): MeshData {
  if (ctx.frame <= p.frame) return mesh;
  const run = runOf(mesh, p, ctx);
  const inv = run && invert4(ctx.objectMatrix);
  if (!run || !inv) return mesh;
  const fps = ctx.fps ?? 24;
  const f0 = Math.floor(ctx.frame);
  const a = poseAt(run, ctx.history!, f0, fps);
  const b = ctx.frame > f0 ? poseAt(run, ctx.history!, f0 + 1, fps) : a;
  const t = ctx.frame - f0;
  const matrix = inv.join();
  // (once everything lies still, every frame is one and the same mesh)
  if (a === b && run.shown?.pose === a && run.shown.matrix === matrix) return run.shown.mesh;
  const positions = new Array<number>(mesh.positions.length);
  for (let i = 0; i < run.pieces.length; i++) {
    const o = i * POSE;
    const first = run.poses[0];
    let q: Quat = [a[o + 3], a[o + 4], a[o + 5], a[o + 6]];
    if (a !== b) q = slerpQ(q, [b[o + 3], b[o + 4], b[o + 5], b[o + 6]], t);
    const R = quatToMat3(q);
    const c = [0, 1, 2].map((k) => a[o + k] + (b[o + k] - a[o + k]) * t);
    for (let v = p.starts[i] * 3; v < p.starts[i + 1] * 3; v += 3) {
      const [x, y, z] = [run.at[v] - first[o], run.at[v + 1] - first[o + 1], run.at[v + 2] - first[o + 2]];
      const w = at(
        inv,
        c[0] + R[0] * x + R[1] * y + R[2] * z,
        c[1] + R[3] * x + R[4] * y + R[5] * z,
        c[2] + R[6] * x + R[7] * y + R[8] * z,
      );
      [positions[v], positions[v + 1], positions[v + 2]] = w;
    }
  }
  const out = { ...mesh, positions };
  if (a === b) run.shown = { pose: a, matrix, mesh: out };
  return out;
}
