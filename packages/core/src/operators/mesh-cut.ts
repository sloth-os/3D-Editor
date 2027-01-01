import { z } from 'zod';
import type { Vec3 } from '../math/types';
import { transformDirection3, transformPoint3 } from '../math/vec3';
import { determinant4 } from '../math/mat4';
import {
  bisect,
  connectVertexPath,
  connectVertices,
  facesOfSelection,
  knifeCut,
  outlineOf,
  type KnifeLine,
  type KnifeResult,
} from '../mesh/ops';
import { selectedVertexSet } from '../mesh/selection';
import { cloneMesh } from '../mesh/types';
import { evaluateScene } from '../eval/evaluate';
import { OperatorError } from './context';
import { vec3, worldToLocal, type EditTarget } from './helpers';
import { dirToLocal, meshToolRegistrar, WORLD, type MeshToolResult } from './mesh-edit-base';
import type { OperatorRegistry } from './registry';

/*
 * The tools that cut faces: bisect, knife, connect. World space in, object space inside.
 */

/** A distance of the world in the units of the object (the mean of its three scales). */
function lengthToLocal(t: EditTarget, d: number): number {
  const s = Math.cbrt(Math.abs(determinant4(t.matrix)));
  return s > 1e-12 ? d / s : d;
}

const pointToLocal = (t: EditTarget, p: readonly number[]): Vec3 =>
  worldToLocal(t.matrix, [p[0], p[1], p[2]]);

/** The normal of a plane of the world in object space (the transpose of the object's matrix turns it). */
export function planeNormalToLocal(t: EditTarget, n: readonly number[]): Vec3 {
  const m = t.matrix;
  return [
    m[0] * n[0] + m[1] * n[1] + m[2] * n[2],
    m[4] * n[0] + m[5] * n[1] + m[6] * n[2],
    m[8] * n[0] + m[9] * n[1] + m[10] * n[2],
  ];
}

/** What a knife tells of its cut, with what to do about what it left out. */
function knifeInfo(r: KnifeResult): MeshToolResult {
  const warnings: string[] = [];
  if (r.whole) warnings.push(`${r.whole} faces could not be cut cleanly and stayed whole`);
  if (r.dead_ends)
    warnings.push(
      `${r.dead_ends} pieces ended inside a face and were left out: run the line from edge to edge`,
    );
  if (r.lost)
    warnings.push(`${r.lost} pieces found no straight way over the surface: put points between them`);
  return {
    mesh: r.mesh,
    selection: r.selection,
    info: { faces_cut: r.cut, hidden_faces: r.hidden, points_beside_mesh: r.beside, warnings },
  };
}

const eyeParam = vec3
  .optional()
  .describe(`Where the line is seen from (${WORLD}), as a camera sees it. Not together with direction`);
const directionParam = vec3
  .optional()
  .describe(
    `The direction of the look (${WORLD}), as a view without perspective has it: [0, 0, -1] from above`,
  );

function viewOf(
  t: EditTarget,
  p: { eye?: number[]; direction?: number[] },
): { eye?: Vec3; direction?: Vec3 } {
  if (p.eye && p.direction) throw new OperatorError('Give eye or direction, not both', 'INVALID_PARAMS');
  return {
    eye: p.eye && pointToLocal(t, p.eye),
    direction: p.direction && dirToLocal(t, p.direction),
  };
}

export function registerMeshCutOperators(reg: OperatorRegistry): void {
  const { edit } = meshToolRegistrar(reg);

  edit({
    id: 'mesh.bisect',
    label: 'Bisect',
    description:
      `Cut the selected faces (the whole mesh when nothing is selected) with a plane given in ${WORLD}. ` +
      'clear_inner / clear_outer remove the side behind / in front of the plane (its normal points to the ' +
      'front); use_fill closes the opening, also a ring (a pipe) or several openings. The cut is selected.',
    schema: z.object({
      plane_co: vec3.default([0, 0, 0]).describe(`A point of the plane in ${WORLD}`),
      plane_no: vec3.default([0, 0, 1]).describe(`The normal of the plane in ${WORLD}`),
      use_fill: z.boolean().default(false).describe('Close the opening with faces'),
      clear_inner: z
        .boolean()
        .default(false)
        .describe('Remove what lies behind the plane (against its normal)'),
      clear_outer: z.boolean().default(false).describe('Remove what lies in front of the plane'),
      threshold: z
        .number()
        .min(0)
        .max(10)
        .default(0.0001)
        .describe('Vertices nearer to the plane than this are on it: no slivers beside them'),
    }),
    run(_ctx, t, p) {
      const no = planeNormalToLocal(t, p.plane_no);
      const r = bisect(t.mesh, t.selection, {
        co: pointToLocal(t, p.plane_co),
        no,
        fill: p.use_fill,
        clearInner: p.clear_inner,
        clearOuter: p.clear_outer,
        // (`no` is as long as a step of one unit along it in the object is in the world)
        threshold: (p.threshold * Math.hypot(...p.plane_no)) / (Math.hypot(...no) || 1),
      });
      const warnings: string[] = [];
      if (r.whole) warnings.push(`${r.whole} faces could not be cut cleanly and stayed whole`);
      if (r.open)
        warnings.push(`${r.open} openings do not close, because the mesh is open there: no faces for them`);
      if (r.closed && !p.clear_inner && !p.clear_outer)
        warnings.push(
          'use_fill without clear_inner or clear_outer puts a wall inside the body: clear a side to close what is left',
        );
      return {
        mesh: r.mesh,
        selection: r.selection,
        info: { faces_cut: r.cut, faces_removed: r.removed, openings_closed: r.closed, warnings },
      };
    },
  });

  edit({
    id: 'mesh.knife_cut',
    label: 'Knife',
    description:
      `Cut along a line of points in ${WORLD}. With eye or direction the line is drawn over what is seen from ` +
      'there: it cuts what the look meets first, or everything behind it with through. Without both it runs ' +
      'straight over the surface from point to point (give points on the surface). Points near a corner or an ' +
      'edge go to it. A line has to run from edge to edge or be closed (cyclic): what ends inside a face is ' +
      'left out. The cut is selected (as edges: not in FACE mode); mesh.loop_to_region selects what a closed one ' +
      'encloses.',
    schema: z.object({
      points: z
        .array(vec3)
        .min(2)
        .max(1000)
        .default([
          [-1, 0, 0],
          [1, 0, 0],
        ])
        .describe(`Points of the line in ${WORLD}`),
      cyclic: z.boolean().default(false).describe('Join the last point to the first'),
      eye: eyeParam,
      direction: directionParam,
      eyes: z
        .array(vec3)
        .max(1000)
        .optional()
        .describe(
          `One place per point from which it was drawn (${WORLD}), in place of eye, for a line drawn while ` +
            'the view turned: each piece is seen from where its second point was drawn',
        ),
      through: z.boolean().default(false).describe('Cut also what is hidden behind the first surface'),
      only_selected: z.boolean().default(false).describe('Cut only the selected faces'),
      snap: z
        .number()
        .min(0)
        .max(100)
        .optional()
        .describe(
          'A point nearer than this to a corner or an edge goes to it (metres); without it 1% of the edge',
        ),
    }),
    run(_ctx, t, p) {
      if (p.eyes && (p.eye || p.direction))
        throw new OperatorError('Give eyes, eye or direction, not two of them', 'INVALID_PARAMS');
      if (p.eyes && p.eyes.length !== p.points.length)
        throw new OperatorError('eyes needs one place for each of the points', 'INVALID_PARAMS');
      if (p.through && !p.eyes && !p.eye && !p.direction)
        throw new OperatorError(
          'through needs eye or direction: from where the line is seen',
          'INVALID_PARAMS',
        );
      const faces = p.only_selected ? facesOfSelection(t.mesh, t.selection) : undefined;
      if (p.only_selected && !faces?.size) throw new OperatorError('No faces are selected', 'POLL_FAILED');
      const lines: KnifeLine[] = [
        {
          points: p.points.map((q) => pointToLocal(t, q)),
          cyclic: p.cyclic,
          eyes: p.eyes?.map((q) => pointToLocal(t, q)),
        },
      ];
      return knifeInfo(
        knifeCut(t.mesh, lines, {
          ...viewOf(t, p),
          through: p.through,
          faces,
          snap: p.snap === undefined ? undefined : lengthToLocal(t, p.snap),
        }),
      );
    },
  });

  edit({
    id: 'mesh.knife_project',
    label: 'Knife Project',
    description:
      'Cut with the outline of another object, as if it were stamped onto the mesh: a flat shape, a circle, a ' +
      'text or the outline of a body. It is seen from eye, along direction, or without both along the normal of ' +
      'a flat cutter towards the mesh. cut_through also cuts the faces behind. The cut is selected.',
    schema: z.object({
      cutter: z
        .string()
        .default('')
        .describe('Name or id of the object whose outline cuts (mesh, curve or text)'),
      eye: eyeParam,
      direction: directionParam,
      cut_through: z.boolean().default(false).describe('Cut also what is hidden behind the first surface'),
    }),
    run(ctx, t, p) {
      const o = ctx.doc.resolveObject(p.cutter);
      if (!o)
        throw new OperatorError(`Object '${p.cutter}' not found: name the object that cuts`, 'NOT_FOUND');
      if (o.id === t.object.id) throw new OperatorError('The mesh cannot cut itself', 'INVALID_PARAMS');
      const shown = evaluateScene(ctx.doc, ctx.state.frame, { noPhysics: true }).byId.get(o.id);
      if (!shown?.mesh?.positions.length)
        throw new OperatorError(`'${o.name}' has no shape to cut with`, 'INVALID_PARAMS');
      // the cutter in the space of the mesh
      const m = cloneMesh(shown.mesh);
      const lo: Vec3 = [Infinity, Infinity, Infinity];
      const hi: Vec3 = [-Infinity, -Infinity, -Infinity];
      for (let i = 0; i < m.positions.length; i += 3) {
        const w = transformPoint3(shown.worldMatrix, [
          m.positions[i],
          m.positions[i + 1],
          m.positions[i + 2],
        ]);
        const q = pointToLocal(t, w);
        for (let k = 0; k < 3; k++) {
          m.positions[i + k] = q[k];
          lo[k] = Math.min(lo[k], q[k]);
          hi[k] = Math.max(hi[k], q[k]);
        }
      }
      const view = viewOf(t, p);
      const centre: Vec3 = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2];
      if (!view.eye && !view.direction) {
        const n = dirToLocal(t, transformDirection3(shown.worldMatrix, [0, 0, 1]));
        const P = t.mesh.positions;
        const mid: Vec3 = [0, 0, 0];
        for (let i = 0; i < P.length; i++) mid[i % 3] += (P[i] * 3) / P.length;
        const towards =
          (mid[0] - centre[0]) * n[0] + (mid[1] - centre[1]) * n[1] + (mid[2] - centre[2]) * n[2];
        view.direction = towards < 0 ? [-n[0], -n[1], -n[2]] : n;
      }
      const look: Vec3 = view.direction ?? [
        centre[0] - view.eye![0],
        centre[1] - view.eye![1],
        centre[2] - view.eye![2],
      ];
      const lines = outlineOf(m, look);
      if (!lines.length) throw new OperatorError(`'${o.name}' has no outline from there`, 'INVALID_PARAMS');
      const r = knifeCut(t.mesh, lines, { ...view, through: p.cut_through, snap: 0 });
      const info = knifeInfo(r);
      return { ...info, info: { ...info.info, lines: lines.length } };
    },
  });

  edit({
    id: 'mesh.vert_connect',
    label: 'Connect Vertices',
    description:
      'Join the selected corners of each face that has two or more of them by an edge, dividing the face. The ' +
      'corners must not be neighbours. For vertices of different faces use mesh.vert_connect_path.',
    schema: z.object({}),
    run(_ctx, t) {
      const r = connectVertices(t.mesh, selectedVertexSet(t.mesh, t.selection));
      return { ...r, info: { faces_cut: r.cut } };
    },
  });

  edit({
    id: 'mesh.vert_connect_path',
    label: 'Connect Vertex Path',
    description:
      'Join vertices straight across the faces between them (J). Without verts the two selected vertices; with ' +
      'verts a path through these vertices in this order. The path is selected.',
    schema: z.object({
      verts: z
        .array(z.number().int().min(0))
        .max(1000)
        .default([])
        .describe('Vertex indices in the order of the path; empty: the two selected vertices'),
    }),
    run(_ctx, t, p) {
      const n = t.mesh.positions.length / 3;
      const bad = p.verts.find((v) => v >= n);
      if (bad !== undefined)
        throw new OperatorError(`Vertex ${bad} does not exist (0…${n - 1})`, 'INVALID_PARAMS');
      const verts = p.verts.length ? p.verts : [...selectedVertexSet(t.mesh, t.selection)];
      if (!p.verts.length && verts.length !== 2)
        throw new OperatorError(
          'Select exactly two vertices, or give verts in the order of the path',
          'POLL_FAILED',
        );
      const r = connectVertexPath(t.mesh, verts);
      return { ...r, info: { faces_cut: r.cut } };
    },
  });
}
