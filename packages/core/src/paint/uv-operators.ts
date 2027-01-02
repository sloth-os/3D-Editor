import { z } from 'zod';
import type { SceneDoc } from '../doc/scene-doc';
import type { ObjectData } from '../doc/types';
import type { MeshData } from '../mesh/types';
import type { Vec3 } from '../math/types';
import { emptySelection, selectionFromFaces } from '../mesh/selection';
import { smartProject } from '../mesh/uv';
import {
  describeUVs,
  packUVIslands,
  transformUVs,
  usableForPaint,
  uvBounds,
  uvIslands,
} from '../mesh/uv-islands';
import { unwrapMesh } from '../mesh/uv-unwrap';
import { OperatorError, type OperatorContext } from '../operators/context';
import { activeObject } from '../operators/helpers';
import { defineOperator, type OperatorRegistry } from '../operators/registry';

/* Operators of UV maps: unwrapping, packing, moving islands, and what a map is like. */

/** Most faces one unwrap takes: it solves equations as large as the largest piece. */
export const MAX_UNWRAP_FACES = 200_000;
/** Most islands `uv.describe` lists. */
const LISTED = 60;

const objectParam = z
  .string()
  .optional()
  .describe('Mesh object, by id or name (default: the active object).');
const facesParam = z
  .array(z.number().int().min(0))
  .max(MAX_UNWRAP_FACES)
  .optional()
  .describe('Only these faces, by index (default: in Edit Mode the selected faces, else all).');
const marginParam = z
  .number()
  .min(0)
  .max(0.1)
  .default(0.004)
  .describe('Room between islands, as a part of the picture (0.004 = 4 pixels of 1024).');

/** The mesh object meant, its mesh and the faces the operator works on (null: all). */
export function uvTarget(
  ctx: OperatorContext,
  p: { object?: string; faces?: number[] },
): { object: ObjectData; id: string; mesh: MeshData; faces: Set<number> | null } {
  const o = p.object ? ctx.doc.resolveObject(p.object) : activeObject(ctx);
  if (!o)
    throw new OperatorError(
      p.object ? `Object '${p.object}' not found` : 'There is no active object: name one with `object`',
      p.object ? 'NOT_FOUND' : 'INVALID_PARAMS',
    );
  const mesh = o.type === 'MESH' && o.data ? ctx.doc.getMesh(o.data) : null;
  if (!mesh || !o.data)
    throw new OperatorError(`'${o.name}' is ${o.type}: only meshes have UV maps`, 'INVALID_PARAMS');
  if (!mesh.faces.length) throw new OperatorError(`'${o.name}' has no faces`, 'INVALID_PARAMS');
  let faces: Set<number> | null = null;
  if (p.faces) {
    const bad = p.faces.find((f) => f >= mesh.faces.length);
    if (bad !== undefined)
      throw new OperatorError(
        `'${o.name}' has no face ${bad}: its faces are 0 … ${mesh.faces.length - 1}`,
        'INVALID_PARAMS',
      );
    faces = new Set(p.faces);
  } else if (ctx.state.mode === 'EDIT' && ctx.state.activeId === o.id && ctx.state.meshSelection.faces.size)
    faces = new Set(ctx.state.meshSelection.faces);
  return { object: o, id: o.data, mesh, faces };
}

/**
 * The faces a whole map is laid out for when none are named: all but the ribbons of hair, brows and fur, whose pictures
 * of strands run along them by this map. Null: the mesh has no ribbons.
 */
export function facesWithoutRibbons(doc: SceneDoc, o: ObjectData, mesh: MeshData): Set<number> | null {
  const ribbons = o.material_slots.map((id) => !!id && doc.getMaterial(id)?.strands === true);
  if (!ribbons.includes(true)) return null;
  return new Set(mesh.faces.flatMap((_, f) => (ribbons[mesh.faceMaterials[f] ?? 0] ? [] : f)));
}

/** What `uvTarget` tells, without the ribbons where no faces are named; and how many of them stay as they are. */
function layoutTarget(ctx: OperatorContext, p: { object?: string; faces?: number[] }) {
  const t = uvTarget(ctx, p);
  const faces = t.faces ?? facesWithoutRibbons(ctx.doc, t.object, t.mesh);
  if (faces && !faces.size)
    throw new OperatorError(
      `'${t.object.name}' is all ribbons, whose pictures of strands run along them by this map: name the \`faces\` that are to be laid out anew`,
      'INVALID_PARAMS',
    );
  return { ...t, faces, stay: t.faces || !faces ? 0 : t.mesh.faces.length - faces.size };
}

/** What a map that was laid out is like: of the faces it was laid out for, where ribbons stay as they are. */
function laidOut(mesh: MeshData, t: ReturnType<typeof layoutTarget>) {
  const { faces, stay } = t;
  const part = !stay
    ? mesh
    : {
        ...mesh,
        faces: mesh.faces.filter((_, f) => faces!.has(f)),
        uvs: mesh.uvs!.filter((_, f) => faces!.has(f)),
      };
  const { report: _, ...summary } = uvSummary(part, t.object, 1024)!;
  if (stay)
    summary.warnings.push(
      `${stay} faces of ribbons keep their places: their pictures of strands run along them by this map`,
    );
  return { object: t.object.name, ...summary };
}

const round = (x: number, digits = 3) => Number(x.toFixed(digits));

/** What a UV map is like, in numbers and words. */
export function uvSummary(mesh: MeshData, object: ObjectData, size: number) {
  const r = describeUVs(mesh, object.scale as Vec3);
  if (!r) return null;
  const warnings: string[] = [];
  if (r.overlap > 0.004)
    warnings.push(
      `${round(r.overlap * 100, 1)} % of the map lies on itself: a picture made for it shows in several places`,
    );
  if (r.outside > 0.001)
    warnings.push(`${round(r.outside * 100, 1)} % of the surface lies outside the picture and repeats it`);
  if (r.stretch95 > 1.8) warnings.push(`the picture is drawn out up to ${round(r.stretch95, 1)} times`);
  return {
    islands: r.islands.length,
    covered: round(r.covered),
    overlap: round(r.overlap, 4),
    outside: round(r.outside, 4),
    stretch: round(r.stretch, 2),
    stretch_worst: round(r.stretch95, 2),
    texels_per_metre: Math.round(r.density * size),
    density_spread: round(Math.min(r.densitySpread, 1000), 2),
    paintable: usableForPaint(r),
    warnings,
    report: r,
  };
}

export function registerUVOperators(reg: OperatorRegistry): void {
  reg.register(
    defineOperator({
      id: 'uv.unwrap',
      label: 'Unwrap',
      description:
        'Gives a mesh a UV map by cutting its surface open and laying it flat, without overlaps and at one scale: ' +
        'along the seams marked with mesh.mark_seam; where none are marked, along sharp edges, at the back and ' +
        'underneath, with further cuts where it would stretch. Box, bottle, head and coat come out as a person ' +
        'would cut them. Sizes are kept in metres (the object’s scale counts). method PROJECT is the simple old way: ' +
        'faces grouped by direction and projected. Replaces the UV map: pictures laid by UV then lie differently ' +
        '(those laid by BOX do not, nor does paint); ribbons of hair, brows and fur keep their places, unless their ' +
        'faces are named. Returns the islands, stretch, overlap and texels per metre.',
      category: 'UV',
      schema: z.object({
        object: objectParam,
        faces: facesParam,
        method: z
          .enum(['ANGLE_BASED', 'CONFORMAL', 'PROJECT'])
          .default('ANGLE_BASED')
          .describe(
            'ANGLE_BASED: cut and flattened, keeping angles and sizes; CONFORMAL: angles only; PROJECT: projected ' +
              'by direction.',
          ),
        seams: z
          .enum(['AUTO', 'MARKED'])
          .default('AUTO')
          .describe(
            'AUTO: the marked seams, or where none are marked its own. MARKED: sharp edges are not cut by themselves; ' +
              'only marked seams, and what cannot lie flat otherwise.',
          ),
        stretch: z
          .number()
          .min(0)
          .max(1)
          .default(0.5)
          .describe('How much stretch is let be: 0 cuts more for a truer picture, 1 cuts less.'),
        margin: marginParam,
        rotate: z
          .boolean()
          .default(true)
          .describe('Whether islands may be turned by quarter turns to fit better.'),
      }),
      execute(ctx, p) {
        const t = layoutTarget(ctx, p);
        const count = t.faces?.size ?? t.mesh.faces.length;
        if (count > MAX_UNWRAP_FACES)
          throw new OperatorError(
            `'${t.object.name}' has ${count} faces; at most ${MAX_UNWRAP_FACES} can be unwrapped. Reduce it first ` +
              '(modifier DECIMATE), or lay pictures on it by BOX, which needs no UV map',
            'INVALID_PARAMS',
          );
        const mesh =
          p.method === 'PROJECT'
            ? smartProject(t.mesh, t.faces ? selectionFromFaces(t.mesh, t.faces) : emptySelection(), {
                islandMargin: p.margin,
              }).mesh
            : unwrapMesh(t.mesh, t.faces, {
                margin: p.margin,
                rotate: p.rotate,
                relax: p.method !== 'CONFORMAL',
                tolerance: p.stretch,
                seams: p.seams === 'MARKED' ? 'SEAMS' : 'AUTO',
                scale: t.object.scale as Vec3,
              }).mesh;
        ctx.doc.setMesh(t.id, mesh);
        return laidOut(mesh, t);
      },
    }),
  );

  reg.register(
    defineOperator({
      id: 'uv.pack_islands',
      label: 'Pack Islands',
      description:
        'Lays the islands of a UV map into the unit square, as large as they fit, the largest first, by their true ' +
        'outlines; with `even` all get the same size against the surface first (equal texels per metre).',
      category: 'UV',
      schema: z.object({
        object: objectParam,
        faces: facesParam,
        margin: marginParam,
        rotate: z.boolean().default(true).describe('Whether islands may be turned by quarter turns.'),
        even: z.boolean().default(true).describe('Give all islands the same texels per metre first.'),
      }),
      execute(ctx, p) {
        const t = layoutTarget(ctx, p);
        if (!t.mesh.uvs)
          throw new OperatorError(`'${t.object.name}' has no UV map: use uv.unwrap`, 'INVALID_PARAMS');
        const mesh = packUVIslands(t.mesh, {
          margin: p.margin,
          rotate: p.rotate,
          even: p.even,
          scale: t.object.scale as Vec3,
          ...(t.faces ? { faces: t.faces } : {}),
        });
        ctx.doc.setMesh(t.id, mesh);
        return laidOut(mesh, t);
      },
    }),
  );

  reg.register(
    defineOperator({
      id: 'uv.transform',
      label: 'Transform UVs',
      description:
        'Moves, turns, scales or mirrors parts of a UV map: `islands` (numbers from uv.describe), `faces`, or all. ' +
        'Everything turns, scales and mirrors about `pivot`, or each island about its own middle with `each`.',
      category: 'UV',
      schema: z.object({
        object: objectParam,
        faces: facesParam,
        islands: z
          .array(z.number().int().min(0))
          .max(10_000)
          .optional()
          .describe('Whole islands, by their numbers in uv.describe.'),
        move: z
          .tuple([z.number(), z.number()])
          .default([0, 0])
          .describe('Shift [u, v], in parts of the picture.'),
        rotate: z.number().min(-100).max(100).default(0).describe('Turn in radians, counter-clockwise.'),
        scale: z.tuple([z.number(), z.number()]).default([1, 1]).describe('Scale along u and v.'),
        mirror: z.enum(['NONE', 'U', 'V']).default('NONE').describe('U: left to right, V: upside down.'),
        pivot: z
          .tuple([z.number(), z.number()])
          .optional()
          .describe('The point that stays (default: the middle of what is moved).'),
        each: z.boolean().default(false).describe('Every island about its own middle.'),
      }),
      execute(ctx, p) {
        const t = uvTarget(ctx, p);
        const uvs = t.mesh.uvs;
        if (!uvs)
          throw new OperatorError(`'${t.object.name}' has no UV map: use uv.unwrap`, 'INVALID_PARAMS');
        const all = uvIslands(t.mesh);
        let lists: number[][];
        if (p.islands) {
          const bad = p.islands.find((i) => i >= all.length);
          if (bad !== undefined)
            throw new OperatorError(`There is no island ${bad}: the map has ${all.length}`, 'INVALID_PARAMS');
          lists = [...new Set(p.islands)].map((i) => all[i]!);
        } else if (t.faces) {
          const chosen = t.faces;
          lists = p.each
            ? all.map((l) => l.filter((f) => chosen.has(f))).filter((l) => l.length)
            : [[...chosen]];
        } else lists = all;
        if (!p.each) lists = [lists.flat()];
        let next = uvs;
        for (const faces of lists)
          next = transformUVs(next, faces, {
            move: p.move,
            rotate: p.rotate,
            scale: p.scale,
            mirror: p.mirror,
            ...(p.pivot ? { pivot: p.pivot } : {}),
          });
        if (next.some((c) => c.some((x) => !Number.isFinite(x))))
          throw new OperatorError('That would leave the map without a size', 'INVALID_PARAMS');
        ctx.doc.setMesh(t.id, { ...t.mesh, uvs: next });
        const moved = lists.flat();
        return {
          object: t.object.name,
          faces: moved.length,
          bounds: uvBounds(next, moved).map((x) => round(x, 4)),
        };
      },
    }),
  );

  reg.register(
    defineOperator({
      id: 'uv.describe',
      label: 'Describe UVs',
      description:
        'What the UV map of a mesh is like: its islands (faces, place, size), how much of the picture they cover, ' +
        'whether it lies on itself or outside the picture, how far it stretches the picture (1 = not at all), texels ' +
        'per metre for a picture of `size` pixels, and whether it can be painted on.',
      category: 'UV',
      undo: false,
      schema: z.object({
        object: objectParam,
        size: z.number().int().min(16).max(8192).default(1024).describe('Side of the picture in pixels.'),
        faces_listed: z
          .boolean()
          .default(false)
          .describe('Also list which faces each island has (for uv.transform and texture.paint_fill).'),
      }),
      execute(ctx, p) {
        const t = uvTarget(ctx, { object: p.object });
        const s = uvSummary(t.mesh, t.object, p.size);
        if (!s)
          return {
            object: t.object.name,
            islands: 0,
            paintable: false,
            warnings: ['there is no UV map: uv.unwrap makes one'],
          };
        const { report, ...summary } = s;
        const order = report.islands
          .map((island, i) => ({ island, i }))
          .sort((a, b) => b.island.area - a.island.area)
          .slice(0, LISTED);
        return {
          object: t.object.name,
          ...summary,
          largest: order.map(({ island, i }) => ({
            island: i,
            faces: p.faces_listed ? island.faces : island.faces.length,
            area_m2: round(island.area, 4),
            bounds: island.bounds.map((x) => round(x, 3)),
          })),
        };
      },
    }),
  );
}
