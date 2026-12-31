import { z } from 'zod';
import {
  MIN_BONE_LENGTH,
  bonesUnder,
  boneZAxis,
  dissolveBones,
  divideWeights,
  extrudeBone,
  moveBoneEnds,
  rollBones,
  shortBones,
  subdivideBone,
  symmetrizeBones,
  type BoneMoves,
  type RollChange,
} from '../armature/bone-edit';
import {
  armatureUsers,
  isDeformedBy,
  poseBoneOfPath,
  removeBones,
  renameBones,
  uniqueBoneName,
} from '../armature/edit';
import { otherSide, boneSide } from '../armature/weight-paint';
import { rollFromZAxis } from '../armature/bone-math';
import { defaultBone, defaultPoseBone } from '../doc/defaults';
import type { ArmatureData, BoneData, ConstraintData, ObjectData, PoseBone } from '../doc/types';
import { DESK_PROPS } from '../desk/props';
import { invert4, multiply4 } from '../math/mat4';
import type { Mat4, Vec3 } from '../math/types';
import { transformPoint3 } from '../math/vec3';
import { encodeFloat32 } from '../mesh/shape-keys';
import { vertexCount, type MeshData } from '../mesh/types';
import { newId } from '../util/id';
import { cloneJson } from '../util/json';
import { armatureTarget, boneSummary, findBone, groupWeights, spaceConverter, writeBones } from './armature';
import { OperatorError, type OperatorContext } from './context';
import { vec3 } from './helpers';
import { defineOperator, type OperatorRegistry } from './registry';

/*
 * Operators that edit skeletons many bones at a time (armature/bone-edit.ts has the geometry): what Edit
 * Mode does by hand. Weights of the skins on the skeleton go along where bones are divided or dissolved.
 */

const objectParam = z.string().optional().describe('Armature object id or name (default: the active object)');
const spaceParam = z
  .enum(['ARMATURE', 'WORLD'])
  .default('ARMATURE')
  .describe('Space of positions and directions: ARMATURE (relative to the armature object) or WORLD');
const boneNames = z.array(z.string().min(1)).min(1).max(2000);

/** Meshes that bones of an armature deform, with the way from their space into that of the armature. */
function skinsOf(ctx: OperatorContext, object: ObjectData, arm: ArmatureData): { id: string; into: Mat4 }[] {
  const users = new Set(armatureUsers(ctx.doc, arm.id).map((o) => o.id));
  const back = invert4([...ctx.doc.worldMatrix(object.id)] as unknown as Mat4);
  const out: { id: string; into: Mat4 }[] = [];
  for (const o of ctx.doc.listObjects()) {
    if (o.type !== 'MESH' || !o.data || out.some((s) => s.id === o.data)) continue;
    if (!isDeformedBy(o, users) && !(o.parent && users.has(o.parent))) continue;
    if (ctx.doc.getVertexGroups(o.data).length)
      out.push({ id: o.data, into: multiply4(back, [...ctx.doc.worldMatrix(o.id)] as unknown as Mat4) });
  }
  return out;
}

/** Bones that have keys, of their own or in clips that strips play. */
function keyedBones(ctx: OperatorContext, arm: ArmatureData): Set<string> {
  const out = new Set<string>();
  const users = armatureUsers(ctx.doc, arm.id);
  const ids = new Set(users.map((o) => o.id));
  const add = (path: string) => {
    const b = poseBoneOfPath(path);
    if (b) out.add(b);
  };
  for (const fc of ctx.doc.listFCurves())
    if (fc.target_type === 'object' && ids.has(fc.target_id)) add(fc.path);
  for (const o of users)
    for (const t of Array.isArray(o.nla_tracks) ? o.nla_tracks : [])
      for (const s of t.strips) for (const c of ctx.doc.getAction(s.action)?.channels ?? []) add(c.path);
  return out;
}

const some = (names: readonly string[]) =>
  names.length > 8 ? `${names.slice(0, 8).join(', ')} and ${names.length - 8} more` : names.join(', ');

/** What somebody who changes a skeleton should know of what already hangs on it. */
function skeletonWarnings(
  ctx: OperatorContext,
  object: ObjectData,
  arm: ArmatureData,
  next: readonly BoneData[],
): string[] {
  const out: string[] = [];
  if (object.custom_props?.[DESK_PROPS.kind] || object.custom_props?.[DESK_PROPS.actor])
    out.push(
      `'${object.name}' is a figure made by the program: character.update and character.dress build its skeleton anew, without these changes`,
    );
  const before = new Map(arm.bones.map((b) => [b.name, b]));
  const turned = next.filter((b) => {
    const old = before.get(b.name);
    if (!old || (b.roll === old.roll && b.head === old.head && b.tail === old.tail)) return false;
    const dir = (x: BoneData) => [0, 1, 2].map((k) => x.tail[k]! - x.head[k]!);
    const cos = (p: readonly number[], q: readonly number[]) =>
      p.reduce((s, x, k) => s + x * q[k]!, 0) / (Math.hypot(...p) * Math.hypot(...q));
    return cos(dir(b), dir(old)) < 0.9998 || cos(boneZAxis(b), boneZAxis(old)) < 0.9998;
  });
  if (turned.length) {
    const keyed = keyedBones(ctx, arm);
    const hit = turned.filter((b) => keyed.has(b.name)).map((b) => b.name);
    if (hit.length)
      out.push(
        `Keys turn a bone about its axes at rest, and those have changed: look at the motion of ${some(hit)}`,
      );
  }
  return out;
}

function checked(bones: BoneData[]): BoneData[] {
  const short = shortBones(bones);
  if (short.length)
    throw new OperatorError(
      `${some(short.map((n) => `'${n}'`))} would have no length: head and tail must lie at least ${MIN_BONE_LENGTH} m apart`,
      'INVALID_PARAMS',
    );
  return bones;
}

const summaries = (bones: readonly BoneData[], names: Iterable<string>) => {
  const chosen = new Set(names);
  const found = bones.filter((b) => chosen.has(b.name));
  return found.slice(0, 200).map(boneSummary);
};

/** Constraints and limits of a posed bone for the bone of the other side. */
function mirroredChannel(ctx: OperatorContext, pb: PoseBone, users: ReadonlySet<string>): PoseBone {
  const out: PoseBone = { ...defaultPoseBone(), ...cloneJson(pb) };
  const rest = defaultPoseBone();
  out.location = rest.location;
  out.rotation_euler = rest.rotation_euler;
  out.scale = rest.scale;
  const target = (id: unknown, bone: unknown): [unknown, unknown] => {
    if (typeof id !== 'string' || !id) return [id, bone];
    if (users.has(id)) return [id, typeof bone === 'string' ? otherSide(bone) : bone];
    const o = ctx.doc.getObject(id);
    const twin = o && otherSide(o.name) !== o.name ? ctx.doc.resolveObject(otherSide(o.name)) : null;
    return [twin?.id ?? id, bone];
  };
  out.constraints = pb.constraints?.map((c): ConstraintData => {
    const [to, sub] = target(c.target, c.subtarget);
    const params = { ...cloneJson(c.params) } as Record<string, unknown>;
    if ('pole_target' in params) {
      const [pole, bone] = target(params.pole_target, params.pole_subtarget);
      params.pole_target = pole;
      if (bone !== undefined) params.pole_subtarget = bone;
      // (the X axis a pole angle is measured from points the other way on the other side)
      if (typeof params.pole_angle === 'number') {
        const a = Math.PI - params.pole_angle;
        params.pole_angle = a > Math.PI ? a - 2 * Math.PI : a;
      }
    }
    return { ...cloneJson(c), id: newId(), target: to, subtarget: sub, params } as ConstraintData;
  });
  // a mirrored joint turns the same way about X and the other way about Y and Z
  const r = out as unknown as Record<string, unknown>;
  for (const a of ['y', 'z']) {
    const [min, max] = [r[`ik_min_${a}`], r[`ik_max_${a}`]];
    if (typeof max === 'number') r[`ik_min_${a}`] = -max;
    if (typeof min === 'number') r[`ik_max_${a}`] = -min;
  }
  return out;
}

export function registerBoneEditOperators(reg: OperatorRegistry): void {
  reg.register(
    defineOperator({
      id: 'armature.bones_set',
      label: 'Edit Bones',
      description:
        'Change many bones of a skeleton in one step: heads, tails, roll, parents, names. Only what is given changes. ' +
        'Ends that are connected move together (a joint is given once: the tail of the upper or the head of the lower ' +
        'bone), and bones that turn keep their twist unless `roll` or `align_roll` is given. Names may be swapped; ' +
        'keys, clips, constraints, drivers, weights and children of a bone follow its new name. With `add`, a bone that ' +
        'is not there is made from its head and tail: a whole skeleton in one call. Returns the bones as they are now, ' +
        '`renamed`, `added`, `loosened` (connections that had to go) and warnings.',
      category: 'Armature',
      schema: z.object({
        object: objectParam,
        bones: z
          .array(
            z.object({
              bone: z.string().min(1).describe('Name of the bone, as it is before this call'),
              name: z.string().trim().min(1).max(63).optional().describe('New name'),
              head: vec3.optional().describe('Where it begins (metres)'),
              tail: vec3.optional().describe('Where it ends (metres)'),
              roll: z.number().optional().describe('Turn about its own length, in radians'),
              align_roll: vec3.optional().describe('Or the direction its Z axis is to face'),
              parent: z
                .string()
                .optional()
                .describe('Bone it hangs on, by the name before this call; "" for none'),
              connect: z
                .boolean()
                .optional()
                .describe('Its head is the tail of its parent (true moves the head there)'),
              deform: z.boolean().optional().describe('Whether it moves the skin'),
            }),
          )
          .min(1)
          .max(2000)
          .describe('One entry per bone, with what changes'),
        add: z.boolean().default(false).describe('Make bones that are not there (they need head and tail)'),
        space: spaceParam,
      }),
      execute(ctx, p) {
        const { object, arm } = armatureTarget(ctx, p.object);
        const conv = spaceConverter(ctx, object.id, p.space);
        const twice = p.bones.find((b, i) => p.bones.findIndex((x) => x.bone === b.bone) !== i);
        if (twice)
          throw new OperatorError(
            `'${twice.bone}' is listed twice: give one entry per bone`,
            'INVALID_PARAMS',
          );
        let bones = [...arm.bones];
        const added: string[] = [];
        for (const c of p.bones) {
          if (bones.some((b) => b.name === c.bone)) continue;
          if (!p.add) findBone(arm, c.bone);
          if (!c.tail || (!c.head && !(c.parent && c.connect)))
            throw new OperatorError(
              `'${c.bone}' is not in '${arm.name}': to make it, give its head and tail`,
              'INVALID_PARAMS',
            );
          if (uniqueBoneName(bones, c.bone) !== c.bone)
            throw new OperatorError(`A bone cannot be called '${c.bone}'`, 'INVALID_PARAMS');
          const tail = conv.point(c.tail as Vec3);
          bones.push(defaultBone(c.bone, c.head ? conv.point(c.head as Vec3) : ([...tail] as Vec3), tail));
          added.push(c.bone);
        }
        const change = new Map(p.bones.map((c) => [c.bone, c]));
        // who hangs on whom
        bones = bones.map((b) => {
          const c = change.get(b.name);
          if (!c || (c.parent === undefined && c.connect === undefined && c.deform === undefined)) return b;
          const parent = c.parent === undefined ? b.parent : c.parent || null;
          if (parent !== null && !bones.some((x) => x.name === parent))
            throw new OperatorError(
              `Parent '${parent}' of '${b.name}' not found in '${arm.name}'`,
              'NOT_FOUND',
            );
          if (c.connect && parent === null)
            throw new OperatorError(`'${b.name}' has no parent to be connected to`, 'INVALID_PARAMS');
          // (a bone given to another parent keeps its place)
          const connect = c.connect ?? (parent === b.parent && b.use_connect);
          return { ...b, parent, use_connect: connect, use_deform: c.deform ?? b.use_deform };
        });
        for (const c of p.bones)
          if (c.parent && (c.parent === c.bone || bonesUnder(bones, c.bone).has(c.parent)))
            throw new OperatorError(
              `'${c.parent}' cannot carry '${c.bone}': it is the bone itself or hangs on it`,
              'INVALID_PARAMS',
            );
        // where they lie
        const moves: Record<string, { head?: Vec3; tail?: Vec3 }> = Object.create(null);
        const joined = new Set(arm.bones.filter((b) => b.use_connect).map((b) => b.name));
        for (const c of p.bones) {
          // (one that is connected now goes to where its parent ends)
          const head = c.connect && !joined.has(c.bone) ? undefined : c.head;
          if (head || c.tail)
            moves[c.bone] = {
              ...(head ? { head: conv.point(head as Vec3) } : {}),
              ...(c.tail ? { tail: conv.point(c.tail as Vec3) } : {}),
            };
        }
        const moved = moveBoneEnds(bones, moves as BoneMoves);
        const fresh = new Set(added);
        bones = moved.bones.map((b) => {
          const c = change.get(b.name);
          if (c?.align_roll)
            return { ...b, roll: rollFromZAxis(b.head, b.tail, conv.dir(c.align_roll as Vec3)) };
          if (c?.roll !== undefined) return { ...b, roll: c.roll };
          return fresh.has(b.name) ? { ...b, roll: 0 } : b;
        });
        checked(bones);
        // what they are called
        const names = new Map<string, string>();
        for (const c of p.bones) if (c.name !== undefined && c.name !== c.bone) names.set(c.bone, c.name);
        const taken = new Map<string, string>();
        for (const b of bones) {
          const n = names.get(b.name) ?? b.name;
          if (taken.has(n)) throw new OperatorError(`Two bones would be called '${n}'`, 'INVALID_PARAMS');
          if (names.has(b.name) && uniqueBoneName([], n) !== n)
            throw new OperatorError(`A bone cannot be called '${n}'`, 'INVALID_PARAMS');
          taken.set(n, b.name);
        }
        const warnings = skeletonWarnings(ctx, object, arm, bones);
        writeBones(ctx, arm, bones);
        if (names.size) renameBones(ctx.doc, arm.id, names);
        const now = ctx.doc.getArmature(arm.id)!.bones;
        return {
          object: object.id,
          count: now.length,
          bones: summaries(
            now,
            p.bones.map((c) => names.get(c.bone) ?? c.bone),
          ),
          renamed: Object.fromEntries(names),
          added: added.map((n) => names.get(n) ?? n),
          loosened: moved.loosened.map((n) => names.get(n) ?? n),
          warnings,
        };
      },
    }),
  );

  reg.register(
    defineOperator({
      id: 'armature.extrude',
      label: 'Extrude Bones',
      description:
        'Grow new bones out of the ends of bones: a finger out of a hand, a tail out of the hips, segment by segment ' +
        'with several `points`. From a TAIL the new bone is a connected child; from a HEAD it hangs on the same parent. ' +
        '`mirror` makes the bone of the other side too; out of a middle bone, a pair named .L and .R. New bones hold ' +
        'no weights yet: paint them with object.vertex_group_stroke or bind the mesh again. Returns the new bones.',
      category: 'Armature',
      schema: z.object({
        object: objectParam,
        bone: z.string().min(1).describe('Bone it grows out of'),
        end: z.enum(['TAIL', 'HEAD']).default('TAIL').describe('The end it grows out of'),
        by: vec3.optional().describe('From that end to the tail of the new bone (metres)'),
        points: z
          .array(vec3)
          .min(1)
          .max(200)
          .optional()
          .describe('Or where its tail lies; several points make a chain, one bone to each'),
        name: z
          .string()
          .trim()
          .min(1)
          .max(60)
          .optional()
          .describe('Name of the new bones (default: that of the bone, with a number)'),
        connect: z
          .boolean()
          .default(true)
          .describe('Joined to the bone it grows out of (TAIL only); a chain is joined in itself'),
        mirror: z.boolean().default(false).describe('Also on the other side, x → −x'),
        space: spaceParam,
      }),
      execute(ctx, p) {
        const { object, arm } = armatureTarget(ctx, p.object);
        const conv = spaceConverter(ctx, object.id, p.space);
        const from = findBone(arm, p.bone);
        if (!p.by === !p.points) throw new OperatorError('Pass either `by` or `points`', 'INVALID_PARAMS');
        const start = p.end === 'TAIL' ? from.tail : from.head;
        const path: Vec3[] = p.points
          ? p.points.map((x) => conv.point(x as Vec3))
          : [conv.dir(p.by as Vec3).map((x, k) => x + start[k]!) as Vec3];
        let bones: BoneData[] = arm.bones;
        const made: string[] = [];
        const grow = (root: string, way: Vec3[], name: string | undefined, end: 'HEAD' | 'TAIL') => {
          let at = root;
          way.forEach((to, i) => {
            const r = extrudeBone(bones, {
              from: at,
              end: i ? 'TAIL' : end,
              to,
              name,
              connect: i > 0 || p.connect,
            });
            ({ bones } = r);
            at = r.name;
            made.push(at);
          });
        };
        const name = p.name ?? from.name;
        if (!p.mirror) grow(from.name, path, p.name, p.end);
        else {
          const twin = otherSide(from.name);
          const over = path.map(([x, y, z]): Vec3 => [-x, y, z]);
          if (twin !== from.name) {
            findBone(arm, twin);
            if (p.name && boneSide(p.name) !== boneSide(from.name))
              throw new OperatorError(
                `'${p.name}' grows out of '${from.name}': its name needs the same side (…${from.name.slice(-2)})`,
                'INVALID_PARAMS',
              );
            grow(from.name, path, name, p.end);
            grow(twin, over, otherSide(name), p.end);
          } else {
            const base = boneSide(name) ? name : `${name}.${path[0]![0] >= 0 ? 'L' : 'R'}`;
            grow(from.name, path, base, p.end);
            grow(from.name, over, otherSide(base), p.end);
          }
        }
        checked(bones);
        writeBones(ctx, arm, bones);
        return {
          object: object.id,
          added: made,
          bones: summaries(bones, made),
          warnings: skeletonWarnings(ctx, object, arm, bones),
        };
      },
    }),
  );

  reg.register(
    defineOperator({
      id: 'armature.subdivide',
      label: 'Subdivide Bones',
      description:
        'Divide bones into connected pieces of the same length, so that a stiff limb, neck or tail can bend. The first ' +
        'piece keeps the name and the keys, children hang on the last. The weights of the skins are shared out along the ' +
        'bone, evenly from piece to piece: poses made before look the same. Returns the pieces of each bone.',
      category: 'Armature',
      schema: z.object({
        object: objectParam,
        bones: boneNames.describe('Bones to divide'),
        cuts: z
          .number()
          .int()
          .min(1)
          .max(50)
          .default(1)
          .describe('Cuts: 1 makes two pieces of each (default 1)'),
        weights: z.boolean().default(true).describe('Share the weights of the skins out to the pieces'),
      }),
      execute(ctx, p) {
        const { object, arm } = armatureTarget(ctx, p.object);
        const names = [...new Set(p.bones)];
        const whole = names.map((n) => findBone(arm, n));
        if (arm.bones.length + names.length * p.cuts > 5000)
          throw new OperatorError(
            'A skeleton has at most 5000 bones: fewer `cuts` or bones',
            'INVALID_PARAMS',
          );
        let bones: BoneData[] = arm.bones;
        const pieces = new Map<string, string[]>();
        for (const n of names) {
          const r = subdivideBone(bones, n, p.cuts);
          ({ bones } = r);
          pieces.set(n, r.pieces);
        }
        checked(bones);
        const warnings = skeletonWarnings(ctx, object, arm, bones);
        // solvers that count the bones of their chain would now reach less far
        for (const o of armatureUsers(ctx.doc, arm.id)) {
          let changed = false;
          const channels = Object.entries(o.pose?.bones ?? {}).map(([owner, pb]): [string, PoseBone] => {
            const constraints = pb.constraints?.map((c) => {
              const count = (c.params as { chain_count?: number } | undefined)?.chain_count;
              if (c.type !== 'IK' || !count) return c;
              const useTail = (c.params as { use_tail?: boolean }).use_tail ?? true;
              const at = new Map(arm.bones.map((b) => [b.name, b]));
              let cur = useTail ? owner : (at.get(owner)?.parent ?? null);
              let more = 0;
              for (let i = 0; i < count && cur !== null; i++) {
                if (pieces.has(cur)) more += p.cuts;
                cur = at.get(cur)?.parent ?? null;
              }
              if (!more) return c;
              changed = true;
              return { ...c, params: { ...c.params, chain_count: count + more } };
            });
            return [owner, constraints ? { ...pb, constraints } : pb];
          });
          // a solver on a divided bone pulls the end of its last piece
          const all = new Map(channels);
          for (const [n, list] of pieces) {
            const pb = all.get(n);
            const ik = pb?.constraints?.filter((c) => c.type === 'IK') ?? [];
            if (!pb || !ik.length) continue;
            changed = true;
            all.set(n, { ...pb, constraints: pb.constraints!.filter((c) => c.type !== 'IK') });
            all.set(list.at(-1)!, { ...defaultPoseBone(), constraints: ik });
          }
          if (changed) ctx.doc.updateObject(o.id, { pose: { ...o.pose, bones: Object.fromEntries(all) } });
        }
        writeBones(ctx, arm, bones);
        let skins = 0;
        if (p.weights)
          for (const skin of skinsOf(ctx, object, arm)) {
            const groups = ctx.doc.getVertexGroups(skin.id);
            const mesh = ctx.doc.getMesh(skin.id)!;
            const have = new Set(groups.map((g) => g.name));
            if (![...pieces.keys()].some((n) => have.has(n))) continue;
            const n = vertexCount(mesh);
            const next = groups.flatMap((g) => {
              const list = pieces.get(g.name);
              if (!list) return [g];
              const b = whole.find((x) => x.name === g.name)!;
              const parts = divideWeights(groupWeights(g, n), alongBone(mesh, skin.into, b), list.length);
              return list.map((name, i) => ({ name, weights: encodeFloat32(parts[i]!) }));
            });
            ctx.doc.setVertexGroups(skin.id, next);
            skins++;
          }
        return { object: object.id, pieces: Object.fromEntries(pieces), skins, warnings };
      },
    }),
  );

  reg.register(
    defineOperator({
      id: 'armature.symmetrize',
      label: 'Symmetrize Skeleton',
      description:
        'Make one side of a skeleton the mirror image of the other (x → −x): Arm.L gives Arm.R, made when it is missing, ' +
        'laid anew when it is there; parents, roll, deform settings, constraints and limits of joints are mirrored too. ' +
        'Bones on the middle stay as they are. Weights are not touched: object.vertex_group_mirror does that. Returns ' +
        'the bones made and changed.',
      category: 'Armature',
      schema: z.object({
        object: objectParam,
        from: z.enum(['LEFT', 'RIGHT']).default('LEFT').describe('The side that is copied (.L or .R names)'),
        bones: boneNames.optional().describe('Only these bones of it (default: all of that side)'),
        constraints: z.boolean().default(true).describe('Mirror constraints and limits of joints too'),
      }),
      execute(ctx, p) {
        const { object, arm } = armatureTarget(ctx, p.object);
        const side = p.from === 'LEFT' ? 'L' : 'R';
        const chosen = p.bones ?? arm.bones.filter((b) => boneSide(b.name) === side).map((b) => b.name);
        for (const n of chosen) {
          findBone(arm, n);
          if (boneSide(n) !== side)
            throw new OperatorError(
              `'${n}' is no bone of the ${p.from} side: names end in .L or .R, or have Left or Right in them`,
              'INVALID_PARAMS',
            );
        }
        if (!chosen.length)
          throw new OperatorError(
            `'${arm.name}' has no bones of the ${p.from} side: give them names such as 'Arm.${side}' (armature.bones_set)`,
            'INVALID_PARAMS',
          );
        const r = symmetrizeBones(arm.bones, chosen);
        checked(r.bones);
        const warnings = skeletonWarnings(ctx, object, arm, r.bones);
        writeBones(ctx, arm, r.bones);
        if (p.constraints) {
          const users = new Set(armatureUsers(ctx.doc, arm.id).map((o) => o.id));
          for (const id of users) {
            const o = ctx.doc.getObject(id)!;
            const bones = { ...o.pose?.bones };
            for (const n of chosen) {
              const twin = otherSide(n);
              const pb = Object.hasOwn(bones, n) ? bones[n] : undefined;
              if (!pb || twin === n) continue;
              const made = mirroredChannel(ctx, pb, users);
              const old = Object.hasOwn(bones, twin) ? bones[twin] : undefined;
              bones[twin] = old
                ? { ...made, location: old.location, rotation_euler: old.rotation_euler, scale: old.scale }
                : made;
            }
            ctx.doc.updateObject(id, { pose: { ...o.pose, bones } });
          }
        }
        const news = new Set(r.made);
        const bare = skinsOf(ctx, object, arm).some(
          (s) =>
            ctx.doc.getVertexGroups(s.id).some((g) => news.has(otherSide(g.name))) &&
            !ctx.doc.getVertexGroups(s.id).some((g) => news.has(g.name)),
        );
        if (bare)
          warnings.push(
            'The new bones move no skin yet: object.vertex_group_mirror gives them their weights',
          );
        return {
          object: object.id,
          made: r.made,
          changed: r.changed,
          bones: summaries(r.bones, [...r.made, ...r.changed]),
          warnings,
        };
      },
    }),
  );

  reg.register(
    defineOperator({
      id: 'armature.dissolve',
      label: 'Dissolve Bones',
      description:
        'Take bones out of a skeleton without leaving a gap: the bone before reaches to where the dissolved one ended, ' +
        'its children hang on that bone, and its weights go to it. A bone at the root gives way to its first child. ' +
        'Keys of the dissolved bones are removed. (armature.bone_remove deletes bones and leaves the gap.) Returns which ' +
        'bone took over each one.',
      category: 'Armature',
      schema: z.object({
        object: objectParam,
        bones: boneNames.describe('Bones to dissolve'),
        weights: z.boolean().default(true).describe('Give their weights to the bones that take over'),
      }),
      execute(ctx, p) {
        const { object, arm } = armatureTarget(ctx, p.object);
        const names = [...new Set(p.bones)];
        for (const n of names) findBone(arm, n);
        const r = dissolveBones(arm.bones, names);
        if (!r.bones.length)
          throw new OperatorError(
            'A skeleton needs a bone: leave one, or delete the object',
            'INVALID_PARAMS',
          );
        checked(r.bones);
        const skins = skinsOf(ctx, object, arm);
        const warnings = skeletonWarnings(ctx, object, arm, r.bones);
        removeBones(ctx.doc, arm.id, names);
        writeBones(ctx, ctx.doc.getArmature(arm.id)!, r.bones);
        let merged = 0;
        if (p.weights)
          for (const skin of skins) {
            const groups = ctx.doc.getVertexGroups(skin.id);
            if (!groups.some((g) => r.into.get(g.name))) continue;
            const n = vertexCount(ctx.doc.getMesh(skin.id)!);
            const kept = new Map<string, Float32Array>();
            for (const g of groups) if (!r.into.get(g.name)) kept.set(g.name, groupWeights(g, n));
            for (const g of groups) {
              const to = r.into.get(g.name);
              if (!to) continue;
              const w = groupWeights(g, n);
              const sum = kept.get(to);
              kept.set(to, sum ? sum.map((x, v) => Math.min(1, x + w[v]!)) : w);
            }
            ctx.doc.setVertexGroups(
              skin.id,
              [...kept].map(([name, w]) => ({ name, weights: encodeFloat32(w) })),
            );
            merged++;
          }
        return {
          object: object.id,
          into: Object.fromEntries(r.into),
          skins: merged,
          remaining: r.bones.map((b) => b.name),
          warnings,
        };
      },
    }),
  );

  reg.register(
    defineOperator({
      id: 'armature.roll_set',
      label: 'Set Bone Roll',
      description:
        'Turn bones about their own length, so that joints bend about the axis one expects (a row of fingers alike, a ' +
        'knee about X). Give one of `roll`, `by`, `towards` (their Z axes face a direction) and `like` (the Z axis of ' +
        'another bone). Returns the roll of each bone.',
      category: 'Armature',
      schema: z.object({
        object: objectParam,
        bones: boneNames.optional().describe('Bones to turn (default: all)'),
        roll: z.number().optional().describe('The roll they get, in radians'),
        by: z.number().optional().describe('Or how far they turn on, in radians'),
        towards: vec3.optional().describe('Or the direction their Z axes face, as near as each bone allows'),
        like: z.string().min(1).optional().describe('Or a bone whose Z axis they take'),
        space: spaceParam,
      }),
      execute(ctx, p) {
        const { object, arm } = armatureTarget(ctx, p.object);
        if ([p.roll, p.by, p.towards, p.like].filter((x) => x !== undefined).length !== 1)
          throw new OperatorError('Pass one of `roll`, `by`, `towards` and `like`', 'INVALID_PARAMS');
        const names = p.bones ?? arm.bones.map((b) => b.name);
        for (const n of names) findBone(arm, n);
        let change: RollChange;
        if (p.roll !== undefined) change = { set: p.roll };
        else if (p.by !== undefined) change = { add: p.by };
        else if (p.like !== undefined) change = { like: findBone(arm, p.like).name };
        else {
          const z = conv(ctx, object, p.space, p.towards as Vec3);
          if (!(Math.hypot(...z) > 1e-9))
            throw new OperatorError('`towards` needs a direction, not [0, 0, 0]', 'INVALID_PARAMS');
          change = { z };
        }
        const bones = rollBones(arm.bones, names, change);
        const warnings = skeletonWarnings(ctx, object, arm, bones);
        writeBones(ctx, arm, bones);
        const chosen = new Set(names);
        return {
          object: object.id,
          rolls: Object.fromEntries(
            bones.filter((b) => chosen.has(b.name)).map((b) => [b.name, Number(b.roll.toFixed(5))]),
          ),
          warnings,
        };
      },
    }),
  );
}

const conv = (ctx: OperatorContext, o: ObjectData, space: 'ARMATURE' | 'WORLD', d: Vec3) =>
  spaceConverter(ctx, o.id, space).dir(d);

/** Where the vertices of a mesh lie along a bone: 0 at its head, 1 at its tail. */
function alongBone(mesh: MeshData, into: Mat4, b: BoneData): Float64Array {
  const P = mesh.positions;
  const out = new Float64Array(P.length / 3);
  const d = [0, 1, 2].map((k) => b.tail[k]! - b.head[k]!);
  const l = d.reduce((s, x) => s + x * x, 0);
  for (let v = 0; v < out.length; v++) {
    const q = transformPoint3(into, [P[v * 3]!, P[v * 3 + 1]!, P[v * 3 + 2]!]);
    out[v] = d.reduce((s, x, k) => s + x * (q[k]! - b.head[k]!), 0) / l;
  }
  return out;
}
