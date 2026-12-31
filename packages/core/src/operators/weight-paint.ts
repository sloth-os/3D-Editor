import { z } from 'zod';
import type { Vec3 } from '../math/types';
import { transformPoint3 } from '../math/vec3';
import { vertexCount, type MeshData } from '../mesh/types';
import { encodeFloat32 } from '../mesh/shape-keys';
import {
  WEIGHT_BLENDS,
  limitWeights,
  mirroredVertices,
  normalizeWeights,
  otherSide,
  shareRest,
  smoothWeights,
  strokeWeights,
  vertexNeighbours,
  weightCoverage,
  type WeightDab,
} from '../armature/weight-paint';
import { fromSide } from '../paint/decal-operators';
import { sameFaces } from '../paint/mesh-paint';
import { sizeOf } from '../paint/paint-operators';
import { flatUVs, nearestOnSurface, surfaceAtlas } from '../paint/surface';
import { vec3 } from './helpers';
import { deformBoneNames, groupWeights, meshTarget } from './armature';
import { OperatorError, type OperatorContext } from './context';
import { evaluatedMesh } from './object';
import { defineOperator, type OperatorRegistry } from './registry';

/*
 * Operators that paint and clean the weights of a skin: strokes on the posed mesh, smoothing, mirroring,
 * at most so many bones per vertex (armature/weight-paint.ts has the reckoning).
 */

const objectParam = z.string().optional().describe('Mesh object, by id or name (default: the active object)');
const round = (v: number, d = 3) => Number(v.toFixed(d));

interface Skin {
  object: ReturnType<typeof meshTarget>['object'];
  id: string;
  mesh: MeshData;
  names: string[];
  weights: Float32Array[];
  /** Numbers of the groups named like deforming bones; all of them when no armature is there. */
  bones: number[];
  boneNames: Set<string>;
}

function skinOf(ctx: OperatorContext, ref: string | undefined): Skin {
  const { object, meshId, n } = meshTarget(ctx, ref);
  const groups = ctx.doc.getVertexGroups(meshId);
  const boneNames = deformBoneNames(ctx, object);
  const names = groups.map((g) => g.name);
  const all = names.map((_, i) => i);
  return {
    object,
    id: meshId,
    mesh: ctx.doc.getMesh(meshId)!,
    names,
    weights: groups.map((g) => groupWeights(g, n)),
    bones: boneNames.size ? all.filter((i) => boneNames.has(names[i]!)) : all,
    boneNames,
  };
}

function write(ctx: OperatorContext, s: Skin): void {
  ctx.doc.setVertexGroups(
    s.id,
    s.names.map((name, i) => ({ name, weights: encodeFloat32(s.weights[i]!) })),
  );
}

/** The group of a name, made when it is not there. */
function groupOf(s: Skin, name: string): number {
  let i = s.names.indexOf(name);
  if (i < 0) {
    i = s.names.push(name) - 1;
    s.weights.push(new Float32Array(vertexCount(s.mesh)));
    if (!s.boneNames.size || s.boneNames.has(name)) s.bones.push(i);
  }
  return i;
}

function groupsNamed(s: Skin, names: string[] | undefined): number[] {
  if (!names) return s.bones;
  return names.map((name) => {
    const i = s.names.indexOf(name);
    if (i < 0)
      throw new OperatorError(
        `Vertex group '${name}' not found on '${s.object.name}' (groups: ${s.names.join(', ') || 'none'})`,
        'NOT_FOUND',
      );
    return i;
  });
}

/** Unit normals of the vertices, in the space of the positions × scale. */
function vertexNormals(mesh: MeshData, scale: Vec3): Float32Array {
  const P = mesh.positions;
  const out = new Float32Array(P.length);
  const at = (v: number, k: number) => P[v * 3 + k]! * scale[k]!;
  for (const f of mesh.faces)
    for (let i = 1; i + 1 < f.length; i++) {
      const [a, b, c] = [f[0]!, f[i]!, f[i + 1]!];
      const e = [0, 1, 2].map((k) => at(b, k) - at(a, k));
      const g = [0, 1, 2].map((k) => at(c, k) - at(a, k));
      const n = [e[1]! * g[2]! - e[2]! * g[1]!, e[2]! * g[0]! - e[0]! * g[2]!, e[0]! * g[1]! - e[1]! * g[0]!];
      for (const v of [a, b, c]) for (let k = 0; k < 3; k++) out[v * 3 + k]! += n[k]!;
    }
  for (let i = 0; i < out.length; i += 3) {
    const l = Math.sqrt(out[i]! ** 2 + out[i + 1]! ** 2 + out[i + 2]! ** 2) || 1;
    out[i]! /= l;
    out[i + 1]! /= l;
    out[i + 2]! /= l;
  }
  return out;
}

const SIDES = ['FRONT', 'BACK', 'LEFT', 'RIGHT', 'TOP', 'BOTTOM'] as const;
interface Place {
  co?: number[];
  place?: number[];
  vertex?: number;
}

/** Finds places of the posed mesh on it at rest, in metres. */
function placesOn(ctx: OperatorContext, s: Skin, side: (typeof SIDES)[number], normals: Float32Array) {
  const world = [...ctx.doc.worldMatrix(s.object.id)];
  const scale = sizeOf(world as never);
  const shown = evaluatedMesh(ctx, s.object.id);
  // (modifiers that make faces hide the vertices: places are then taken on the mesh at rest)
  const posed = shown && sameFaces(shown, s.mesh) ? shown : s.mesh;
  const P = posed.positions;
  const positions = new Array<number>(P.length);
  for (let i = 0; i < P.length; i += 3) {
    const q = transformPoint3(world as never, [P[i]!, P[i + 1]!, P[i + 2]!]);
    for (let k = 0; k < 3; k++) positions[i + k] = q[k]!;
  }
  const zeros = flatUVs(s.mesh.faces.map((f) => new Array<number>(f.length * 2).fill(0)));
  const surface = surfaceAtlas({ ...posed, positions }, zeros, 1);
  const rest = (v: number) => [0, 1, 2].map((k) => s.mesh.positions[v * 3 + k]! * scale[k]!) as Vec3;
  return {
    scale,
    size: Math.hypot(...[0, 1, 2].map((k) => surface.max[k]! - surface.min[k]!)),
    find(p: Place): { at: Vec3; normal: Vec3; off: number } {
      if ([p.co, p.place, p.vertex].filter((x) => x !== undefined).length !== 1)
        throw new OperatorError('A point needs exactly one of `co`, `place` and `vertex`', 'INVALID_PARAMS');
      if (p.vertex !== undefined) {
        if (p.vertex >= vertexCount(s.mesh))
          throw new OperatorError(
            `Vertex ${p.vertex} out of range: '${s.object.name}' has ${vertexCount(s.mesh)}`,
            'INVALID_PARAMS',
          );
        return {
          at: rest(p.vertex),
          normal: [...normals.subarray(p.vertex * 3, p.vertex * 3 + 3)] as Vec3,
          off: 0,
        };
      }
      let at = p.co as Vec3 | undefined;
      let facing: Vec3 | undefined;
      if (p.place) {
        const all = { object: s.object, mesh: posed, world, low: 0, top: 0, high: 1, wide: 1 };
        const hit = fromSide(ctx, s.object.id, [all], side, p.place as [number, number]);
        at = hit.at;
        facing = hit.normal;
      }
      const hit = nearestOnSurface(surface, at!, facing) ?? nearestOnSurface(surface, at!);
      if (!hit) throw new OperatorError(`'${s.object.name}' has no faces`, 'INVALID_PARAMS');
      const v = [0, 1, 2].map((k) => surface.vertices[hit.tri * 3 + k]!);
      const mix = (of: (v: number) => ArrayLike<number>) =>
        [0, 1, 2].map((k) => v.reduce((sum, x, i) => sum + of(x)[k]! * hit.weights[i]!, 0)) as Vec3;
      return {
        at: mix(rest),
        normal: mix((x) => normals.subarray(x * 3, x * 3 + 3)),
        off: hit.distance,
      };
    },
  };
}

export function registerWeightPaintOperators(reg: OperatorRegistry): void {
  reg.register(
    defineOperator({
      id: 'object.vertex_group_stroke',
      label: 'Paint Weights',
      description:
        'Paint the weights of a bone (or any vertex group) with a brush through points on the mesh as it is posed. ' +
        'MIX moves weights towards `weight`, ADD and SUBTRACT change them by it, SMOOTH evens them out with their ' +
        'neighbours (elbows, shoulders that crease). With `normalize` the other bones share what is left, so every ' +
        'vertex keeps a sum of 1; `mirror` paints the bone of the other side at the mirrored place too. The brush ' +
        'reaches vertices within `radius` metres that face it. Returns the number of vertices changed and their ' +
        'mean weight.',
      category: 'Object',
      schema: z.object({
        object: objectParam,
        bone: z
          .string()
          .min(1)
          .optional()
          .describe('Bone whose weights are painted (its group is made when it is missing)'),
        group: z.string().min(1).optional().describe('Or any vertex group by name (made when it is missing)'),
        points: z
          .array(
            z.object({
              co: vec3
                .optional()
                .describe('Point in the world (metres), on or near the surface as it is posed'),
              place: z
                .tuple([z.number().min(-1).max(1), z.number().min(-1).max(1)])
                .optional()
                .describe('Or [across, up] from −1 to 1 of the object as seen from `side`'),
              vertex: z.number().int().min(0).optional().describe('Or a vertex, by index'),
              radius: z.number().positive().max(100).optional().describe('Radius here (default: `radius`)'),
              strength: z.number().min(0).max(1).optional().describe('Strength here (default: `strength`)'),
            }),
          )
          .min(1)
          .max(1000)
          .describe('The way of the brush; each point has one of `co`, `place` and `vertex`'),
        side: z.enum(SIDES).default('FRONT').describe('The side `place` is seen from (FRONT: −Y)'),
        weight: z.number().min(0).max(1).default(1).describe('Weight 0..1 that is painted'),
        radius: z
          .number()
          .positive()
          .max(100)
          .optional()
          .describe('Radius of the brush in metres (default: 6 % of the size of the object)'),
        strength: z.number().min(0).max(1).default(1).describe('How strongly the brush works, 0..1'),
        hardness: z
          .number()
          .min(0)
          .max(1)
          .default(0)
          .describe('1 the same over the whole brush, 0 fading from its middle (default 0)'),
        blend: z.enum(WEIGHT_BLENDS).default('MIX').describe('MIX, ADD, SUBTRACT or SMOOTH'),
        normalize: z
          .boolean()
          .default(true)
          .describe('The other bones of each vertex share the rest, so that all add up to 1'),
        locked: z
          .array(z.string())
          .max(1000)
          .default([])
          .describe('Bones whose weights `normalize` must not change'),
        mirror: z
          .boolean()
          .default(false)
          .describe('Also on the other side (x → −x), for the bone of that side (Arm.L → Arm.R)'),
      }),
      execute(ctx, p) {
        if (!p.bone === !p.group) throw new OperatorError('Pass either `bone` or `group`', 'INVALID_PARAMS');
        const s = skinOf(ctx, p.object);
        const name = (p.bone ?? p.group)!;
        if (p.bone && s.boneNames.size && !s.boneNames.has(p.bone))
          throw new OperatorError(
            `No bone '${p.bone}' deforms '${s.object.name}' (bones: ${[...s.boneNames].slice(0, 40).join(', ')})`,
            'NOT_FOUND',
          );
        if (p.bone && !s.boneNames.size)
          throw new OperatorError(
            `'${s.object.name}' is not bound to an armature: bind it with object.parent_set, or name a \`group\``,
            'INVALID_PARAMS',
          );
        const scale = sizeOf([...ctx.doc.worldMatrix(s.object.id)] as never);
        const normals = vertexNormals(s.mesh, scale);
        const on = placesOn(ctx, s, p.side, normals);
        const radius = p.radius ?? on.size * 0.06;
        const warnings: string[] = [];
        const far: number[] = [];
        const dabs: WeightDab[] = p.points.map((q, i) => {
          const f = on.find(q);
          const r = q.radius ?? radius;
          if (f.off > r) far.push(i);
          return { at: f.at, normal: f.normal, radius: r, strength: q.strength ?? p.strength };
        });
        if (far.length)
          warnings.push(
            `points ${far.slice(0, 8).join(', ')} lie off the surface: the nearest place was painted`,
          );
        const around = p.blend === 'SMOOTH' ? vertexNeighbours(s.mesh) : undefined;
        const locked = new Set(groupsNamed(s, p.locked.length ? p.locked : []));
        let painted = 0;
        let sum = 0;
        let alone = 0;
        const paint = (group: string, way: WeightDab[]) => {
          const cover = weightCoverage(s.mesh.positions, normals, way, p.hardness, on.scale);
          const reached = cover.reduce((n, k) => n + (k > 0 ? 1 : 0), 0);
          if (!reached) return;
          const i = groupOf(s, group);
          s.weights[i] = strokeWeights(s.weights[i]!, cover, p.weight, p.blend, around);
          if (p.normalize && s.bones.includes(i)) {
            const fixed = new Set([...locked].filter((k) => k !== i).map((k) => s.bones.indexOf(k)));
            alone += shareRest(
              s.bones.map((b) => s.weights[b]!),
              s.bones.indexOf(i),
              cover,
              fixed,
            );
          }
          painted += reached;
          cover.forEach((k, v) => (sum += k > 0 ? s.weights[i]![v]! : 0));
        };
        paint(name, dabs);
        const other = otherSide(name);
        if (p.mirror) {
          if (other !== name && p.bone && !s.boneNames.has(other))
            throw new OperatorError(`No bone '${other}' on the other side of '${name}'`, 'NOT_FOUND');
          paint(
            other,
            dabs.map((d) => ({
              ...d,
              at: [-d.at[0], d.at[1], d.at[2]],
              normal: [-d.normal![0], d.normal![1], d.normal![2]],
            })),
          );
        }
        if (!painted)
          throw new OperatorError(
            `The brush reaches no vertex of '${s.object.name}': give a larger \`radius\` than ${round(radius, 4)} m`,
          );
        if (alone)
          warnings.push(
            `${alone} vertices are held by no other bone and stay whole with this one: paint another bone there first`,
          );
        write(ctx, s);
        return {
          object: s.object.id,
          group: name,
          ...(p.mirror && other !== name ? { mirrored: other } : {}),
          vertices: painted,
          mean: round(sum / painted),
          radius: round(radius, 4),
          warnings,
        };
      },
    }),
  );

  reg.register(
    defineOperator({
      id: 'object.vertex_group_smooth',
      label: 'Smooth Weights',
      description:
        'Even out vertex weights with those of neighbouring vertices, for joints that crease or tear. Smoothing all ' +
        'bones together (the default) keeps the sum of every vertex. Returns the groups and the largest change.',
      category: 'Object',
      schema: z.object({
        object: objectParam,
        groups: z
          .array(z.string().min(1))
          .max(1000)
          .optional()
          .describe('Only these groups (default: all bones that deform the mesh)'),
        indices: z
          .array(z.number().int().min(0))
          .optional()
          .describe('Only these vertices, by index (default: all)'),
        factor: z.number().min(0).max(1).default(0.5).describe('How far each round goes, 0..1 (default 0.5)'),
        iterations: z.number().int().min(1).max(100).default(4).describe('Rounds (default 4)'),
      }),
      execute(ctx, p) {
        const s = skinOf(ctx, p.object);
        const which = groupsNamed(s, p.groups);
        if (!which.length)
          throw new OperatorError(`'${s.object.name}' has no vertex groups to smooth`, 'INVALID_PARAMS');
        let cover: Float32Array | undefined;
        if (p.indices) {
          cover = new Float32Array(vertexCount(s.mesh));
          for (const v of p.indices) if (v < cover.length) cover[v] = 1;
        }
        const next = smoothWeights(
          which.map((i) => s.weights[i]!),
          vertexNeighbours(s.mesh),
          p.factor,
          p.iterations,
          cover,
        );
        let most = 0;
        next.forEach((w, k) => {
          const old = s.weights[which[k]!]!;
          w.forEach((x, v) => (most = Math.max(most, Math.abs(x - old[v]!))));
          s.weights[which[k]!] = w;
        });
        write(ctx, s);
        return { object: s.object.id, groups: which.map((i) => s.names[i]!), largest_change: round(most) };
      },
    }),
  );

  reg.register(
    defineOperator({
      id: 'object.vertex_group_mirror',
      label: 'Mirror Weights',
      description:
        'Copy the weights of one side of a body to the other: every vertex there takes the weights of its mirror ' +
        'image (x → −x), of the bones of the other side (Arm.L → Arm.R, LeftHand → RightHand; groups that are missing ' +
        'are made). Vertices on the middle take the mean of both. The two sides need not match vertex by vertex. ' +
        'Returns how many vertices were written and how many found no counterpart.',
      category: 'Object',
      schema: z.object({
        object: objectParam,
        from: z
          .enum(['LEFT', 'RIGHT'])
          .default('LEFT')
          .describe('The side that is copied: LEFT of the figure, +X (bones .L), or RIGHT, −X'),
        reach: z
          .number()
          .positive()
          .max(10)
          .optional()
          .describe(
            'How far from the exact mirror place a vertex may lie, in the units of the mesh (default: 2 % of its size)',
          ),
      }),
      execute(ctx, p) {
        const s = skinOf(ctx, p.object);
        if (!s.bones.length)
          throw new OperatorError(`'${s.object.name}' has no vertex groups to mirror`, 'INVALID_PARAMS');
        const P = s.mesh.positions;
        let size = 0;
        for (const x of P) size = Math.max(size, Math.abs(x));
        const made: string[] = [];
        for (const i of [...s.bones]) {
          const other = otherSide(s.names[i]!);
          if (s.names.includes(other)) continue;
          if (s.boneNames.size && !s.boneNames.has(other)) continue;
          groupOf(s, other);
          made.push(other);
        }
        const { vertex, share } = mirroredVertices(P, p.reach ?? size * 0.02);
        const sign = p.from === 'LEFT' ? 1 : -1;
        const middle = size * 1e-4;
        const old = s.weights.map((w) => w.slice());
        const pair = s.names.map((n) => Math.max(0, s.names.indexOf(otherSide(n))));
        let written = 0;
        let missed = 0;
        for (let v = 0; v < P.length / 3; v++) {
          const x = P[v * 3]! * sign;
          if (x > middle) continue;
          if (vertex[v * 3]! < 0) {
            if (x < -middle) missed++;
            continue;
          }
          written++;
          for (const i of s.bones) {
            const from = old[s.names.includes(otherSide(s.names[i]!)) ? pair[i]! : i]!;
            let w = 0;
            for (let k = 0; k < 3; k++)
              if (vertex[v * 3 + k]! >= 0) w += from[vertex[v * 3 + k]!]! * share[v * 3 + k]!;
            s.weights[i]![v] = x < -middle ? w : (w + old[i]![v]!) / 2;
          }
        }
        write(ctx, s);
        return {
          object: s.object.id,
          vertices: written,
          missed,
          made,
          warnings: missed
            ? [
                `${missed} vertices have no counterpart within \`reach\` and kept their weights: give a larger \`reach\``,
              ]
            : [],
        };
      },
    }),
  );

  reg.register(
    defineOperator({
      id: 'object.vertex_group_limit',
      label: 'Limit Bones per Vertex',
      description:
        'Leave every vertex only its strongest bones (4, what games and glTF skins take) and drop traces below ' +
        '`threshold`; the others take over what is dropped. Returns the number of vertices changed.',
      category: 'Object',
      schema: z.object({
        object: objectParam,
        limit: z.number().int().min(1).max(32).default(4).describe('Bones per vertex at most (default 4)'),
        threshold: z
          .number()
          .min(0)
          .max(0.5)
          .default(0.01)
          .describe('Weights below this are dropped, 0 none (default 0.01)'),
        normalize: z.boolean().default(true).describe('Make the weights of each vertex add up to 1 after it'),
      }),
      execute(ctx, p) {
        const s = skinOf(ctx, p.object);
        const groups = s.bones.map((i) => s.weights[i]!);
        const changed = limitWeights(groups, p.limit, p.threshold);
        if (p.normalize) normalizeWeights(groups);
        write(ctx, s);
        return { object: s.object.id, changed, limit: p.limit };
      },
    }),
  );

  reg.register(
    defineOperator({
      id: 'object.vertex_group_describe',
      label: 'Describe Weights',
      description:
        'What the weights of a skin are like: each group with the number of vertices it holds and their mean weight, ' +
        'the most bones on one vertex, vertices held by none (they stay behind when the figure moves) and vertices ' +
        'whose weights do not add up to 1. Changes nothing.',
      category: 'Object',
      undo: false,
      schema: z.object({ object: objectParam }),
      execute(ctx, p) {
        const s = skinOf(ctx, p.object);
        const n = vertexCount(s.mesh);
        const loose: number[] = [];
        let most = 0;
        let uneven = 0;
        for (let v = 0; v < n; v++) {
          let sum = 0;
          let count = 0;
          for (const i of s.bones) {
            const w = s.weights[i]![v]!;
            if (w > 0) count++;
            sum += w;
          }
          most = Math.max(most, count);
          if (!count) loose.push(v);
          else if (Math.abs(sum - 1) > 0.01) uneven++;
        }
        return {
          object: s.object.id,
          vertices: n,
          groups: s.names.map((name, i) => {
            const held = s.weights[i]!.filter((w) => w > 0);
            const bone = s.boneNames.has(name);
            return {
              name,
              bone,
              vertices: held.length,
              mean: held.length ? round(held.reduce((a, b) => a + b, 0) / held.length) : 0,
            };
          }),
          most_bones: most,
          loose: loose.length,
          loose_vertices: loose.slice(0, 50),
          not_normalized: uneven,
        };
      },
    }),
  );
}
