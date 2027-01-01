import { z } from 'zod';
import { transformDirection3 } from '../math/vec3';
import {
  convexHullOf,
  edgeSlide,
  edgeSplit,
  gridFill,
  offsetEdgeLoops,
  rip,
  type SlideResult,
  vertSlide,
} from '../mesh/ops';
import { vec3, type EditTarget } from './helpers';
import { dirToLocal, meshToolRegistrar, WORLD } from './mesh-edit-base';
import { lengthToLocal } from './mesh-cut';
import type { OperatorRegistry } from './registry';

/*
 * Tools that move edges over the surface, open it, and build faces: slides, offset loops, rip, edge split,
 * grid fill, convex hull.
 */

const AXES = ['X', 'Y', 'Z'];

/** Which way a positive value of a slide goes, in words and as a direction of the world. */
function positiveWay(t: EditTarget, r: SlideResult): Record<string, unknown> {
  if (r.outwards) return { positive_goes: 'outwards from the middle of the loop' };
  const d = transformDirection3(t.matrix, r.towards);
  const l = Math.hypot(...d) || 1;
  const w = d.map((x) => Math.round((x / l) * 1000) / 1000);
  const k = [0, 1, 2].reduce((a, b) => (Math.abs(w[b]) > Math.abs(w[a]) ? b : a));
  return { positive_goes: `mostly to ${w[k] < 0 ? '-' : '+'}${AXES[k]}`, positive_direction: w };
}

const correctUV = z
  .boolean()
  .default(true)
  .describe('Keep the texture in its place while the edges move over it');
const useClamp = z
  .boolean()
  .default(true)
  .describe('Stop at the next edges; without it the value may go beyond ±1');

export function registerMeshBuildOperators(reg: OperatorRegistry): void {
  const { edit } = meshToolRegistrar(reg);

  edit({
    id: 'transform.edge_slide',
    label: 'Edge Slide',
    category: 'Transform',
    description:
      'Slide the selected edges or loops over the faces beside them (G G): value −1…1 is the share of the way ' +
      'to the next edges on either side. The answer says which way a positive value goes: along the world axis ' +
      'in which the two sides differ most, or outwards for a flat loop.',
    schema: z.object({
      value: z.number().min(-10).max(10).default(0).describe('−1…1: share of the way to the next edges'),
      use_even: z
        .boolean()
        .default(false)
        .describe('Keep one distance to the neighbouring loop instead of the same share everywhere'),
      flipped: z.boolean().default(false).describe('With use_even: measure from the loop on the other side'),
      use_clamp: useClamp,
      correct_uv: correctUV,
    }),
    run(_ctx, t, p) {
      const r = edgeSlide(t.mesh, t.selection, {
        value: p.value,
        even: p.use_even,
        flipped: p.flipped,
        clamp: p.use_clamp,
        correctUV: p.correct_uv,
      });
      return { ...r, info: { moved_vertices: r.moved, loops: r.chains, ...positiveWay(t, r) } };
    },
  });

  edit({
    id: 'transform.vert_slide',
    label: 'Vertex Slide',
    category: 'Transform',
    description:
      'Slide every selected vertex along one of its edges (Shift+V): the edge that points most along direction ' +
      `(${WORLD}), for a negative value the one that points most against it.`,
    schema: z.object({
      value: z.number().min(-10).max(10).default(0).describe('−1…1: share of the way along the edge'),
      direction: vec3.default([0, 0, 1]).describe(`The way a positive value goes, in ${WORLD}`),
      use_even: z
        .boolean()
        .default(false)
        .describe('Move all by the same distance: the share of the shortest edge'),
      use_clamp: useClamp,
      correct_uv: correctUV,
    }),
    run(_ctx, t, p) {
      const r = vertSlide(t.mesh, t.selection, {
        value: p.value,
        direction: dirToLocal(t, p.direction),
        even: p.use_even,
        clamp: p.use_clamp,
        correctUV: p.correct_uv,
      });
      return { ...r, info: { moved_vertices: r.moved } };
    },
  });

  edit({
    id: 'mesh.offset_edge_loops_slide',
    label: 'Offset Edge Slide',
    description:
      'Add an edge loop on both sides of the selected edges, at the share value of the way to the next edges or ' +
      'at a distance in metres that is the same everywhere: borders of panels, edges that stay sharp under a ' +
      'subdivision. The new edges are selected.',
    schema: z.object({
      value: z.number().min(0.001).max(0.999).default(0.25).describe('Share of the way to the next edges'),
      distance: z
        .number()
        .positive()
        .max(1000)
        .optional()
        .describe('Distance from the edges in metres (then value is not used)'),
    }),
    run(_ctx, t, p) {
      const r = offsetEdgeLoops(t.mesh, t.selection, {
        value: p.value,
        distance: p.distance === undefined ? undefined : lengthToLocal(t, p.distance),
      });
      const warnings = r.whole ? [`${r.whole} faces could not be cut cleanly and stayed whole`] : [];
      return { ...r, info: { faces_cut: r.cut, warnings } };
    },
  });

  edit({
    id: 'mesh.rip_move',
    label: 'Rip',
    description:
      'Open the surface along the selected edges (two or more in a row) or at selected single vertices (V) and ' +
      `move the border on one side by value (${WORLD}). side names the side that moves; without it the one ` +
      'value points to. The moved border is selected.',
    schema: z.object({
      value: vec3.default([0, 0, 0]).describe(`How far the loose border moves, in ${WORLD}`),
      side: vec3.optional().describe(`Direction of the side that comes loose, in ${WORLD}`),
    }),
    run(_ctx, t, p) {
      const r = rip(t.mesh, t.selection, {
        value: dirToLocal(t, p.value),
        side: p.side && dirToLocal(t, p.side),
      });
      return { ...r, info: { ripped_vertices: r.ripped } };
    },
  });

  edit({
    id: 'mesh.edge_split',
    label: 'Edge Split',
    description:
      'Give both sides of every selected edge edges of their own in the same place, so the surface is open there. ' +
      'Both borders are selected.',
    schema: z.object({}),
    run(_ctx, t) {
      const r = edgeSplit(t.mesh, t.selection);
      return { ...r, info: { split_vertices: r.split } };
    },
  });

  edit({
    id: 'mesh.fill_grid',
    label: 'Grid Fill',
    description:
      'Fill a selected closed border loop (an even number of vertices), or the room between two selected open ' +
      'chains with the same number of vertices, with a grid of quads. The corners of a loop are found where it ' +
      'turns most; span and offset set them by hand.',
    schema: z.object({
      span: z
        .number()
        .int()
        .min(0)
        .max(100000)
        .default(0)
        .describe('Edges along the first side of a loop (0: found)'),
      offset: z
        .number()
        .int()
        .min(-100000)
        .max(100000)
        .default(0)
        .describe('Turn the corners along the loop'),
      use_interp_simple: z
        .boolean()
        .default(false)
        .describe('Straight lines between two sides instead of a surface that follows all four'),
    }),
    run(_ctx, t, p) {
      const r = gridFill(t.mesh, t.selection, {
        span: p.span,
        offset: p.offset,
        simple: p.use_interp_simple,
      });
      return { ...r, info: { quads: r.quads } };
    },
  });

  edit({
    id: 'mesh.convex_hull',
    label: 'Convex Hull',
    description:
      'Build the convex skin around the selected vertices, on these vertices. delete_unused removes the faces ' +
      'between them and the vertices the skin does not need.',
    schema: z.object({
      delete_unused: z
        .boolean()
        .default(true)
        .describe('Remove selected faces and vertices the skin replaces'),
      join_triangles: z.boolean().default(true).describe('Join triangles in pairs to quads'),
    }),
    run(_ctx, t, p) {
      const r = convexHullOf(t.mesh, t.selection, {
        deleteUnused: p.delete_unused,
        joinTriangles: p.join_triangles,
      });
      return { ...r, info: { hull_faces: r.hull_faces } };
    },
  });
}
