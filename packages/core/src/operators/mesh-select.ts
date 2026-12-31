import { z } from 'zod';
import type { Vec3 } from '../math/types';
import { transformPoint3 } from '../math/vec3';
import {
  loopToRegion,
  regionToLoop,
  selectAxisSide,
  selectFacesBySides,
  selectLinkedFlat,
  selectNth,
  selectSharpEdges,
  selectSimilar,
  shortestPathSelect,
} from '../mesh/ops';
import { OperatorError } from './context';
import { meshToolRegistrar } from './mesh-edit-base';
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
      'Select the faces that the selected edge loops enclose: the smaller part, or the larger one.',
    schema: z.object({
      select_bigger: z.boolean().default(false).describe('Take the larger part instead of the smaller one'),
    }),
    run: (_ctx, t, p) => loopToRegion(t.mesh, t.selection, p.select_bigger),
  });

  select({
    id: 'mesh.select_nth',
    label: 'Checker Deselect',
    description:
      'Take elements out of the selection in a rhythm: along selected loops vertices or edges, over selected ' +
      'faces by their steps from the first: nth stay, skip go.',
    schema: z.object({
      skip: z.number().int().min(1).max(100000).default(1).describe('How many go'),
      nth: z.number().int().min(1).max(100000).default(1).describe('How many stay between them'),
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
