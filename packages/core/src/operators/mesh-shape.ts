import { z } from 'zod';
import type { Vec3 } from '../math/types';
import { cross3, normalize3, transformPoint3 } from '../math/vec3';
import { determinant4, invert4, normalMatrix4 } from '../math/mat4';
import { transformDirection3 } from '../math/vec3';
import { cloneMesh, type MeshData } from '../mesh/types';
import { selectedVertexSet } from '../mesh/selection';
import { computeVertexNormals } from '../mesh/normals';
import { fattenDirections, loopCircle, loopFlatten, loopRelax, loopSpace } from '../mesh/ops';
import type { MeshOpResult } from '../mesh/ops/types';
import { bend, pushPull, randomMoves, shear, toSphere, type VertexShape } from '../mesh/ops/shape';
import type { OperatorContext } from './context';
import { OperatorError } from './context';
import { vec3, type EditTarget } from './helpers';
import { meshToolRegistrar, WORLD, type MeshToolResult } from './mesh-edit-base';
import type { OperatorRegistry } from './registry';
import { proportionalOf, proportionalParams, proportionalWeights, selectionPivot } from './transform';

/*
 * Shaping the selected vertices: along their normals, from or to the pivot, to a ball, sheared, bent, at
 * random, all with proportional editing; and the loop tools (circle, flatten, relax, space).
 */

const AXIS: Readonly<Record<string, Vec3>> = { X: [1, 0, 0], Y: [0, 1, 0], Z: [0, 0, 1] };
const axisEnum = z.enum(['X', 'Y', 'Z']);
const PROPORTIONAL = ' With use_proportional_edit vertices around take part.';
const centerParam = vec3.optional().describe(`The middle in ${WORLD}; without it the pivot point`);

/** The edit mesh with its vertices where they are in the world. */
function worldMesh(t: EditTarget): MeshData {
  const P = t.mesh.positions;
  const positions = new Array<number>(P.length);
  for (let i = 0; i < P.length; i += 3) {
    const q = transformPoint3(t.matrix, [P[i], P[i + 1], P[i + 2]]);
    for (let k = 0; k < 3; k++) positions[i + k] = q[k];
  }
  return { ...t.mesh, positions };
}

/** Moves the selected vertices by a function of their place in the world. */
function shaped(
  ctx: OperatorContext,
  t: EditTarget,
  p: Parameters<typeof proportionalOf>[1],
  make: (points: Vec3[], verts: ReadonlySet<number>) => VertexShape,
): MeshToolResult {
  const verts = selectedVertexSet(t.mesh, t.selection);
  if (!verts.size) throw new OperatorError('No vertices selected', 'POLL_FAILED');
  const m = cloneMesh(t.mesh);
  const inv = invert4(t.matrix);
  const P = t.mesh.positions;
  const world = (v: number): Vec3 => transformPoint3(t.matrix, [P[v * 3], P[v * 3 + 1], P[v * 3 + 2]]);
  const move = make([...verts].map(world), verts);
  let moved = 0;
  let farthest = 0;
  const weights = proportionalWeights(t.mesh, verts, t.matrix, proportionalOf(ctx.state, p));
  for (const [v, w] of weights) {
    const p = world(v);
    const q = move(p, v);
    const d = Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2]) * w;
    if (!(d > 0)) continue;
    moved++;
    farthest = Math.max(farthest, d);
    const l = transformPoint3(inv, [
      p[0] + (q[0] - p[0]) * w,
      p[1] + (q[1] - p[1]) * w,
      p[2] + (q[2] - p[2]) * w,
    ]);
    for (let k = 0; k < 3; k++) m.positions[v * 3 + k] = l[k];
  }
  return {
    mesh: m,
    selection: t.selection,
    info: { moved_vertices: moved, farthest: Math.round(farthest * 1e6) / 1e6 },
  };
}

export function registerMeshShapeOperators(reg: OperatorRegistry): void {
  const { edit } = meshToolRegistrar(reg);
  const pivotOf = (ctx: OperatorContext, center?: number[]): Vec3 =>
    center ? [center[0], center[1], center[2]] : selectionPivot(ctx.doc, ctx.state);

  edit({
    id: 'transform.shrink_fatten',
    label: 'Shrink/Fatten',
    category: 'Transform',
    description:
      'Move the selected vertices along their normals by value (metres; negative shrinks) (Alt+S). With faces ' +
      'selected their normals count, so a flat part moves straight out.' +
      PROPORTIONAL,
    schema: z.object({
      value: z.number().min(-1000).max(1000).default(0).describe('Distance in metres, negative inwards'),
      use_even_offset: z
        .boolean()
        .default(false)
        .describe('Go farther at corners, so that all faces move by the same distance'),
      ...proportionalParams,
    }),
    run(ctx, t, p) {
      const dirs = fattenDirections(worldMesh(t), t.selection, p.use_even_offset);
      // (a mirrored object turns its faces inside out in the world)
      const s = determinant4(t.matrix) < 0 ? -p.value : p.value;
      return shaped(ctx, t, p, () => (q, v) => [
        q[0] + dirs[v * 3] * s,
        q[1] + dirs[v * 3 + 1] * s,
        q[2] + dirs[v * 3 + 2] * s,
      ]);
    },
  });

  edit({
    id: 'transform.push_pull',
    label: 'Push/Pull',
    category: 'Transform',
    description:
      'Move the selected vertices away from the pivot (positive) or towards it (negative), all by the same ' +
      'distance in metres.' +
      PROPORTIONAL,
    schema: z.object({
      value: z.number().min(-1000).max(1000).default(0).describe('Distance in metres'),
      center: centerParam,
      ...proportionalParams,
    }),
    run: (ctx, t, p) => shaped(ctx, t, p, () => pushPull(pivotOf(ctx, p.center), p.value)),
  });

  edit({
    id: 'transform.tosphere',
    label: 'To Sphere',
    category: 'Transform',
    description:
      'Bring the selected vertices onto a ball around the pivot (Shift+Alt+S): value 0…1 is how much of the ' +
      'way. The radius is their mean distance, or radius.' +
      PROPORTIONAL,
    schema: z.object({
      value: z.number().min(0).max(1).default(0).describe('0: as it is, 1: on the ball'),
      radius: z.number().positive().max(10000).optional().describe('Radius in metres'),
      center: centerParam,
      ...proportionalParams,
    }),
    run: (ctx, t, p) => shaped(ctx, t, p, (pts) => toSphere(pivotOf(ctx, p.center), pts, p.value, p.radius)),
  });

  edit({
    id: 'transform.shear',
    label: 'Shear',
    category: 'Transform',
    description:
      'Lean the selected vertices: each moves along orient_axis by value metres for every metre it lies from ' +
      'the pivot along orient_axis_ortho (world axes).' +
      PROPORTIONAL,
    schema: z.object({
      value: z.number().min(-100).max(100).default(0).describe('Metres sideways per metre of height'),
      orient_axis: axisEnum.default('X').describe('The world axis the vertices move along'),
      orient_axis_ortho: axisEnum.default('Z').describe('The world axis along which the lean grows'),
      center: centerParam,
      ...proportionalParams,
    }),
    run(ctx, t, p) {
      if (p.orient_axis === p.orient_axis_ortho)
        throw new OperatorError('orient_axis and orient_axis_ortho must be different axes', 'INVALID_PARAMS');
      return shaped(ctx, t, p, () =>
        shear(pivotOf(ctx, p.center), AXIS[p.orient_axis], AXIS[p.orient_axis_ortho], p.value),
      );
    },
  });

  edit({
    id: 'transform.bend',
    label: 'Bend',
    category: 'Transform',
    description:
      'Bend the selected vertices into an arc: they stretch along the axis along, the start stays where it is ' +
      'and the far end turns by angle towards toward (world directions). The middle line keeps its length. It ' +
      'needs cuts across: a bar without loops has nothing to bend.' +
      PROPORTIONAL,
    schema: z.object({
      angle: z.number().min(-31.4).max(31.4).default(0).describe('Turn of the far end in radians'),
      along: vec3.default([0, 0, 1]).describe('From the start to the far end of the piece'),
      toward: vec3.default([1, 0, 0]).describe('The way the far end turns (at right angles to along)'),
      ...proportionalParams,
    }),
    run(ctx, t, p) {
      const a = normalize3(p.along as Vec3);
      const c = cross3(a, p.toward as Vec3);
      if (Math.hypot(...a) < 0.5 || Math.hypot(...c) < 1e-6)
        throw new OperatorError(
          'toward must point sideways from along, and neither may be zero',
          'INVALID_PARAMS',
        );
      const w = normalize3(cross3(c, a));
      const at = (q: Vec3, d: Vec3): number => q[0] * d[0] + q[1] * d[1] + q[2] * d[2];
      return shaped(ctx, t, p, (pts) => {
        let [from, to, lo, hi] = [Infinity, -Infinity, Infinity, -Infinity];
        for (const q of pts) {
          from = Math.min(from, at(q, a));
          to = Math.max(to, at(q, a));
          lo = Math.min(lo, at(q, w));
          hi = Math.max(hi, at(q, w));
        }
        if (to - from < 1e-9)
          throw new OperatorError('The selection has no length along that direction', 'INVALID_PARAMS');
        return bend({ along: a, toward: w, angle: p.angle, from, to, neutral: (lo + hi) / 2 });
      });
    },
  });

  edit({
    id: 'transform.vertex_random',
    label: 'Randomize',
    category: 'Transform',
    description:
      'Move the selected vertices at random by up to offset metres: worn edges, uneven plaster, stones. The ' +
      'same seed gives the same moves.' +
      PROPORTIONAL,
    schema: z.object({
      offset: z.number().min(0).max(1000).default(0).describe('Largest distance in metres'),
      uniform: z.number().min(0).max(1).default(0).describe('1: all move equally far'),
      normal: z.number().min(0).max(1).default(0).describe('1: only along the normals, in or out'),
      seed: z.number().int().min(0).max(1000000).default(0).describe('Another number, other moves'),
      ...proportionalParams,
    }),
    run(ctx, t, p) {
      const n = computeVertexNormals(t.mesh);
      const nm = normalMatrix4(t.matrix);
      const normalOf = (v: number): Vec3 =>
        normalize3(transformDirection3(nm, [n[v * 3], n[v * 3 + 1], n[v * 3 + 2]]));
      return shaped(ctx, t, p, () => randomMoves(p.offset, p.uniform, p.normal, p.seed, normalOf));
    },
  });

  // ================================================================== loops

  const influence = z.number().min(0).max(1).default(1).describe('How much of the way the vertices go');
  const LOOPS =
    ' Works on the selected edge loops, or on the border of selected faces; vertices inside the border follow.';
  /** Runs a loop tool on the mesh as it lies in the world, so that a circle is round there. */
  const loops = (
    t: EditTarget,
    run: (world: MeshData) => MeshOpResult & { moved: number; loops: number },
  ): MeshToolResult => {
    const world = worldMesh(t);
    const r = run(world);
    const inv = invert4(t.matrix);
    const mesh = cloneMesh(t.mesh);
    const [P, Q] = [world.positions, r.mesh.positions];
    for (let i = 0; i < P.length; i += 3)
      if (P[i] !== Q[i] || P[i + 1] !== Q[i + 1] || P[i + 2] !== Q[i + 2]) {
        const l = transformPoint3(inv, [Q[i], Q[i + 1], Q[i + 2]]);
        for (let k = 0; k < 3; k++) mesh.positions[i + k] = l[k];
      }
    return { mesh, selection: r.selection, info: { moved_vertices: r.moved, loops: r.loops } };
  };

  edit({
    id: 'mesh.looptools_circle',
    label: 'Circle',
    description:
      'Make every selected loop a circle: the round window in a wall, a round neck. Select a face or a patch of ' +
      'faces and its border becomes round.' +
      LOOPS,
    schema: z.object({
      radius: z
        .number()
        .positive()
        .max(10000)
        .optional()
        .describe('Radius in metres; without it as wide as the loop is'),
      regular: z.boolean().default(true).describe('The same steps all round'),
      flatten: z.boolean().default(true).describe('Put the circle into one plane'),
      influence,
    }),
    run: (_ctx, t, p) =>
      loops(t, (m) =>
        loopCircle(m, t.selection, {
          radius: p.radius,
          regular: p.regular,
          flatten: p.flatten,
          influence: p.influence,
        }),
      ),
  });

  edit({
    id: 'mesh.looptools_flatten',
    label: 'Flatten',
    description:
      'Bring the selected vertices into one plane: every connected part into its own best one, or into a plane ' +
      'with the given normal.',
    schema: z.object({
      normal: vec3.optional().describe(`Normal of the plane in ${WORLD}; without it the best one is found`),
      influence,
    }),
    run: (_ctx, t, p) =>
      loops(t, (m) =>
        loopFlatten(m, t.selection, { normal: p.normal as Vec3 | undefined, influence: p.influence }),
      ),
  });

  edit({
    id: 'mesh.looptools_relax',
    label: 'Relax',
    description:
      'Smooth the selected loops along themselves without making them smaller; the ends of open ones stay.' +
      LOOPS,
    schema: z.object({
      iterations: z.number().int().min(1).max(25).default(3).describe('How often'),
      influence,
    }),
    run: (_ctx, t, p) =>
      loops(t, (m) => loopRelax(m, t.selection, { iterations: p.iterations, influence: p.influence })),
  });

  edit({
    id: 'mesh.looptools_space',
    label: 'Space',
    description:
      'Spread the vertices of the selected loops evenly along them; the ends of open ones stay.' + LOOPS,
    schema: z.object({ influence }),
    run: (_ctx, t, p) => loops(t, (m) => loopSpace(m, t.selection, { influence: p.influence })),
  });
}
