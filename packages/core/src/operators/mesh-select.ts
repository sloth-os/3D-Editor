import { z } from 'zod';
import type { Vec3 } from '../math/types';
import { transformPoint3 } from '../math/vec3';
import {
  loopToRegion,
  regionToLoop,
  selectAxisSide,
  selectElements,
  selectFacesBySides,
  selectLinkedFlat,
  selectNth,
  selectSharpEdges,
  selectSimilar,
  shortestPathSelect,
} from '../mesh/ops';
import { buildTopology } from '../mesh/topology';
import { OperatorError } from './context';
import { vec3 } from './helpers';
import { meshToolRegistrar, WORLD } from './mesh-edit-base';
import type { OperatorRegistry } from './registry';

/*
 * Finding elements in Edit Mode: like the selected ones, between two, around and inside loops, every nth,
 * sharp edges, flat parts, one side of an axis, by number of corners.
 */

export function registerMeshSelectOperators(reg: OperatorRegistry): void {
  const { select } = meshToolRegistrar(reg);

  select({
    id: 'mesh.select_similar',
    label: 'Select Similar',
    description:
      'Select all elements of the select mode that are like a selected one. Vertices: NORMAL, FACE (number of ' +
      'faces), EDGE (number of edges). Edges: LENGTH, DIR, FACE, FACE_ANGLE, CREASE, SEAM, SHARP. Faces: ' +
      'MATERIAL, AREA, SIDES, PERIMETER, NORMAL, COPLANAR, SMOOTH.',
    schema: z.object({
      type: z
        .enum([
          'NORMAL',
          'FACE',
          'EDGE',
          'LENGTH',
          'DIR',
          'FACE_ANGLE',
          'CREASE',
          'SEAM',
          'SHARP',
          'MATERIAL',
          'AREA',
          'SIDES',
          'PERIMETER',
          'COPLANAR',
          'SMOOTH',
        ])
        .optional()
        .describe('What is compared; without it NORMAL for vertices, LENGTH for edges, MATERIAL for faces'),
      compare: z
        .enum(['EQUAL', 'GREATER', 'LESS'])
        .default('EQUAL')
        .describe('Alike, at least or at most as much'),
      threshold: z
        .number()
        .min(0)
        .max(1)
        .default(0.01)
        .describe('How much it may differ: a share of the value, for directions a share of half a turn'),
    }),
    run: (ctx, t, p) => selectSimilar(t.mesh, t.selection, ctx.state.selectMode, p),
  });

  select({
    id: 'mesh.shortest_path_select',
    label: 'Select Shortest Path',
    description:
      'Select the shortest way between two selected vertices, edges or faces (or between start and end, by ' +
      'index: vertices, in face mode faces).',
    schema: z.object({
      start: z.number().int().min(0).optional().describe('Index of the vertex or face to start from'),
      end: z.number().int().min(0).optional().describe('Index of the vertex or face to arrive at'),
      use_topology_distance: z.boolean().default(false).describe('Count steps instead of the length'),
    }),
    run(ctx, t, p) {
      const mode = ctx.state.selectMode;
      let ends: [number, number] | undefined;
      if (p.start !== undefined || p.end !== undefined) {
        const n = mode === 'FACE' ? t.mesh.faces.length : t.mesh.positions.length / 3;
        if (p.start === undefined || p.end === undefined || p.start >= n || p.end >= n)
          throw new OperatorError(`Give both start and end, from 0 to ${n - 1}`, 'INVALID_PARAMS');
        ends = [p.start, p.end];
      }
      return shortestPathSelect(t.mesh, t.selection, mode, { ends, topology: p.use_topology_distance });
    },
  });

  select({
    id: 'mesh.region_to_loop',
    label: 'Select Boundary Loop',
    description:
      'Select the edges around the selected faces instead of the faces. Switches to edge select mode.',
    schema: z.object({}),
    run(ctx, t) {
      const selection = regionToLoop(t.mesh, t.selection);
      ctx.state.selectMode = 'EDGE';
      return { selection, info: { select_mode: 'EDGE' } };
    },
  });

  select({
    id: 'mesh.loop_to_region',
    label: 'Select Loop Inner-Region',
    description:
      'Select the faces that the selected edge loops enclose: the smaller part, or the larger one, in every ' +
      'connected body by itself.',
    schema: z.object({
      select_bigger: z.boolean().default(false).describe('Take the larger part instead of the smaller one'),
    }),
    run(ctx, t, p) {
      if (!t.selection.edges.size)
        throw new OperatorError(
          ctx.state.selectMode === 'FACE'
            ? 'No edges selected: draw or select the loop in EDGE mode (mesh.select_mode), then take its inside'
            : 'No edges selected: select a closed loop first (mesh.loop_select, or the line of mesh.knife_cut)',
          'POLL_FAILED',
        );
      return loopToRegion(t.mesh, t.selection, p.select_bigger);
    },
  });

  select({
    id: 'mesh.select_nth',
    label: 'Checker Deselect',
    description:
      'Thin out the selection in a rhythm: nth stay, the next skip go. Vertices and edges count along the ' +
      'selected loops, faces by their steps from the first.',
    schema: z.object({
      skip: z.number().int().min(1).max(100000).default(1).describe('How many go after them'),
      nth: z.number().int().min(1).max(100000).default(1).describe('How many stay'),
      offset: z.number().int().min(-100000).max(100000).default(0).describe('Where the rhythm begins'),
    }),
    run: (ctx, t, p) => selectNth(t.mesh, t.selection, ctx.state.selectMode, p),
  });

  select({
    id: 'mesh.edges_select_sharp',
    label: 'Select Sharp Edges',
    description: 'Select all edges at which the surface turns by more than sharpness.',
    schema: z.object({
      sharpness: z
        .number()
        .min(0)
        .max(Math.PI)
        .default(Math.PI / 6)
        .describe('Least angle between the two faces in radians'),
    }),
    run: (ctx, t, p) => {
      if (ctx.state.selectMode === 'FACE') ctx.state.selectMode = 'EDGE';
      return {
        selection: selectSharpEdges(t.mesh, p.sharpness),
        info: { select_mode: ctx.state.selectMode },
      };
    },
  });

  select({
    id: 'mesh.faces_select_linked_flat',
    label: 'Select Linked Flat Faces',
    description:
      'Grow the selected faces over their neighbours as long as the surface turns by less than sharpness.',
    schema: z.object({
      sharpness: z
        .number()
        .min(0)
        .max(Math.PI)
        .default(Math.PI / 180)
        .describe('Angle between two faces at which it stops, in radians'),
    }),
    run: (_ctx, t, p) => selectLinkedFlat(t.mesh, t.selection, p.sharpness),
  });

  select({
    id: 'mesh.select_axis',
    label: 'Select Axis',
    description:
      'Select the vertices on one side of the selected ones along an axis of the world or of the object: POS ' +
      'farther along it, NEG the other way, ALIGN at the same place. With value the line lies there.',
    schema: z.object({
      axis: z.enum(['X', 'Y', 'Z']).default('X').describe('The axis'),
      sign: z.enum(['POS', 'NEG', 'ALIGN']).default('POS').describe('Which side'),
      orientation: z
        .enum(['GLOBAL', 'LOCAL'])
        .default('GLOBAL')
        .describe('Axis of the world or of the object'),
      value: z
        .number()
        .optional()
        .describe('Place of the line on the axis; without it that of the selection'),
      threshold: z
        .number()
        .min(0)
        .max(1000)
        .default(0.0001)
        .describe('How near counts as at the line (metres)'),
    }),
    run(_ctx, t, p) {
      const k = { X: 0, Y: 1, Z: 2 }[p.axis];
      const at = (q: Vec3): number => (p.orientation === 'LOCAL' ? q : transformPoint3(t.matrix, q))[k];
      return selectAxisSide(t.mesh, t.selection, at, { sign: p.sign, threshold: p.threshold, from: p.value });
    },
  });

  select({
    id: 'mesh.select_box',
    label: 'Select in Box',
    description:
      'Select what lies in a box of the world, of the kind the select mode asks for: vertices, or edges and faces ' +
      'with all their vertices in it. by_center takes the faces and edges whose middle lies in it. The way to name ' +
      'a part of a mesh by its place, without looking up numbers.',
    schema: z.object({
      min: vec3.default([-1, -1, -1]).describe(`Least x, y, z in ${WORLD}`),
      max: vec3.default([1, 1, 1]).describe(`Greatest x, y, z in ${WORLD}`),
      action: z
        .enum(['SET', 'ADD', 'SUB'])
        .default('SET')
        .describe('Select only this, add it, or take it away from the selection'),
      by_center: z.boolean().default(false).describe('Edges and faces count by their middle'),
    }),
    run(ctx, t, p) {
      const mode = ctx.state.selectMode;
      const P = t.mesh.positions;
      const eps = 1e-6;
      const inside = (verts: readonly number[]): boolean => {
        const c: Vec3 = [0, 0, 0];
        for (const v of verts) for (let k = 0; k < 3; k++) c[k] += P[v * 3 + k] / verts.length;
        return transformPoint3(t.matrix, c).every((x, k) => x >= p.min[k] - eps && x <= p.max[k] + eps);
      };
      const whole = (verts: readonly number[]): boolean =>
        p.by_center ? inside(verts) : verts.every((v) => inside([v]));
      const found: { verts: number[]; edges: [number, number][]; faces: number[] } = {
        verts: [],
        edges: [],
        faces: [],
      };
      if (mode === 'FACE') t.mesh.faces.forEach((f, i) => whole(f) && found.faces.push(i));
      else if (mode === 'EDGE') found.edges = buildTopology(t.mesh).edges.filter((e) => whole(e));
      else for (let v = 0; v * 3 < P.length; v++) if (inside([v])) found.verts.push(v);
      return selectElements(t.mesh, t.selection, found, {
        extend: p.action === 'ADD',
        deselect: p.action === 'SUB',
        mode,
      });
    },
  });

  select({
    id: 'mesh.select_face_by_sides',
    label: 'Select Faces by Sides',
    description: 'Select the faces with a number of corners: triangles (3), all but quads (4 with NOTEQUAL).',
    schema: z.object({
      number: z.number().int().min(3).max(100000).default(4).describe('Number of corners'),
      type: z.enum(['LESS', 'EQUAL', 'GREATER', 'NOTEQUAL']).default('EQUAL').describe('How it is compared'),
      extend: z.boolean().default(false).describe('Keep what is selected'),
    }),
    run: (_ctx, t, p) => selectFacesBySides(t.mesh, t.selection, p),
  });
}
