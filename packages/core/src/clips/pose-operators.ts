import { z } from 'zod';
import type { SceneDoc } from '../doc/scene-doc';
import type { PoseBone } from '../doc/types';
import type { Vec3 } from '../math/types';
import { fcurveKey } from '../doc/scene-doc';
import { heldFrame } from '../eval/frame-state';
import { insertKeyframe } from '../anim/fcurve';
import { GAIT_WORDS, styleAmountParam, styleParam } from '../desk/characters/habit';
import type { Manner } from './act/walks';
import { driveStretches } from '../anim/drive';
import { resampleTake, takeKeys, unwrapAngles } from '../anim/record';
import { poseBonePath } from '../armature/edit';
import { REST_CHANNELS, type BoneChannels } from '../armature/pose-transform';
import { OperatorError } from '../operators/context';
import { nameList } from '../operators/datablocks';
import { defineOperator, type OperatorRegistry } from '../operators/registry';
import { canKey, channelKey, emptyCurve, tracksOf } from './action';
import { channelName, clipData, clipDataBlock, curveTarget, normalPath, type ChannelRef } from './channels';
import { fixesOf, poseLayers } from './fixes';
import { keyPoseBefore, pasteKeys, warnHidden } from './key-operators';
import { findObject, frameNumber, objectRef, round3, Warnings } from './lookup';
import { actionSource, playingStrips } from './strips';
import { readChannel } from '../anim/properties';
import { ACTOR_GAITS } from '../desk/characters/types';
import { gaitNamed } from './mocap/gait';
import { actorPosition, isActor, moveAlongPath } from '../desk/characters';

/*
 * Operators behind posing by hand and recording (docs/film-interface.md): a pose of many bones stored and
 * keyed in one step, and a take of values, one a frame, made into few keys.
 */

const CHANNELS = ['location', 'rotation_euler', 'scale'] as const;
/** Bones one call may pose. */
const MAX_POSED_BONES = 500;
/** Frames, and channels, of one take. */
const MAX_TAKE_FRAMES = 20_000;
const MAX_TAKE_CHANNELS = 60;

const vec = (what: string) => z.tuple([z.number(), z.number(), z.number()]).optional().describe(what);

export function registerPoseOperators(reg: OperatorRegistry): void {
  reg.register(
    defineOperator({
      id: 'pose.transforms_set',
      label: 'Set Pose',
      description:
        'Pose several bones of an armature in one step: each bone’s location (metres), rotation_euler (radians, ' +
        'XYZ) and scale relative to its rest pose, in its own axes (y runs along the bone, x bends, y twists). ' +
        'With keyframe=true the given channels are keyed at `frame`; bones without an earlier key are also ' +
        'keyed at the pose before, so that they leave it. Without it, channels that are animated already are ' +
        'keyed at the current frame and the others are only stored.',
      category: 'Pose',
      schema: z.object({
        object: objectRef.describe('Armature object, by name or id'),
        bones: z
          .record(
            z.string().min(1),
            z.object({
              location: vec('Metres along the bone’s axes; connected bones ignore it'),
              rotation_euler: vec('Radians about the bone’s x, y and z axes'),
              scale: vec('Size along the bone’s axes'),
            }),
          )
          .describe('Bone name → the channels to set; what is left out stays'),
        keyframe: z.boolean().default(false).describe('Key the given channels'),
        frame: frameNumber
          .optional()
          .describe('Frame to key at with keyframe=true (default: the current one)'),
      }),
      execute(ctx, p) {
        const { doc } = ctx;
        const o = findObject(ctx, p.object);
        const arm = o.type === 'ARMATURE' && o.data ? doc.getArmature(o.data) : null;
        if (!arm) throw new OperatorError(`'${o.name}' is no armature`, 'INVALID_PARAMS');
        const names = Object.keys(p.bones);
        if (!names.length) throw new OperatorError('Name at least one bone to pose', 'INVALID_PARAMS');
        if (names.length > MAX_POSED_BONES)
          throw new OperatorError(`At most ${MAX_POSED_BONES} bones in one step`, 'INVALID_PARAMS');
        const known = new Set(arm.bones.map((b) => b.name));
        const unknown = names.filter((n) => !known.has(n));
        if (unknown.length)
          throw new OperatorError(
            `'${o.name}' has no bone ${nameList(unknown, 5)}. It has ${nameList([...known], 60)}`,
            'NOT_FOUND',
          );
        // an object on twos shows the pose of its last held frame: that is where the key belongs
        const at = heldFrame(p.frame ?? ctx.state.frame, o.anim_step);
        // (under a correction the pose is keyed without it: what is given is what is seen)
        const layers = fixesOf(o).length ? poseLayers(doc, o, at) : null;
        const set = names.flatMap((bone) => {
          const given = p.bones[bone];
          const keyed = layers ? layers.under(bone, { ...rest(), ...given }) : given;
          return CHANNELS.flatMap((channel) => {
            const value = given[channel] && keyed[channel];
            return value ? [{ bone, channel, path: poseBonePath(bone, channel), value }] : [];
          });
        });
        const refs = set.flatMap(({ path, value }) =>
          value.map((v, index) => ({ target: 'OBJECT' as const, path, index, value: v })),
        );
        const curveOf = (r: ChannelRef) =>
          doc.getFCurve(fcurveKey({ target_type: 'object', target_id: o.id, path: r.path, index: r.index }));
        const played = new Set(
          playingStrips(o.nla_tracks, actionSource(doc)).flatMap((s) => s.action.channels.map(channelKey)),
        );
        const hasKeys = (r: ChannelRef) => {
          const c = curveOf(r);
          return !!c && !c.mute && c.keyframes.length > 0;
        };
        if (!p.keyframe) {
          const lost = refs.filter((r) => played.has(channelKey(r)) && !hasKeys(r));
          if (lost.length)
            throw new OperatorError(
              `A clip plays on ${nameList([...new Set(set.map((s) => s.bone))], 3)}: a pose shows there only ` +
                'when it is keyed (keyframe=true, Auto Key), which hides the clip on these bones at every ' +
                'frame. Or lay a correction on top, which leaves the clip as it is (anim.fix), or make keys of ' +
                'the clip first (nla.bake)',
              'POLL_FAILED',
            );
        }
        const w = new Warnings(ctx);
        if (p.keyframe) keyPoseBefore(doc, o, refs, at);

        const cur = doc.getObject(o.id)!;
        const bones: Record<string, PoseBone> = { ...cur.pose?.bones };
        for (const name of names)
          bones[name] = {
            constraints: [],
            ...rest(),
            ...(Object.hasOwn(bones, name) ? bones[name] : {}),
            ...Object.fromEntries(
              set.filter((s) => s.bone === name).map((s) => [s.channel, [...s.value] as Vec3]),
            ),
          };
        doc.updateObject(o.id, { pose: { ...cur.pose, bones } });

        let keys = 0;
        for (const r of refs) {
          if (!p.keyframe && !hasKeys(r)) continue;
          const t = { target_type: 'object' as const, target_id: o.id, path: r.path, index: r.index };
          const old = curveOf(r);
          // blocking in held poses goes on in held poses
          let before = null as null | 'CONSTANT' | 'LINEAR';
          for (const k of old?.keyframes ?? [])
            if (k.frame < at)
              before =
                k.interpolation === 'CONSTANT' || k.interpolation === 'LINEAR' ? k.interpolation : null;
          doc.setFCurve(
            insertKeyframe({ ...(old ?? emptyCurve(t)), mute: false }, at, r.value, before ?? 'BEZIER'),
          );
          keys++;
        }
        if (o.nla_tracks && keys) warnHidden(ctx, w, o.id);
        return { object: o.id, bones: names, ...(keys ? { frame: at } : {}), keys, ...w.result };
      },
    }),
  );

  reg.register(
    defineOperator({
      id: 'anim.drive',
      label: 'Drive Actor',
      description:
        'Walk an actor along a way steered by hand: one place on the floor a frame. Where it goes it walks or ' +
        'runs as fast as it was steered, with steps that do not slide; where it rests it stands. One step for ' +
        'what takes several desk.actor_move. Returns {moves, frame_end, length_m}.',
      category: 'Animation',
      schema: z.object({
        actor: objectRef.describe('Actor (its armature object), by name or id'),
        from: frameNumber.describe('Frame of the first place; one a frame follows'),
        path: z
          .array(z.tuple([z.number(), z.number()]))
          .min(2)
          .max(MAX_TAKE_FRAMES)
          .describe('Places [x, y] in metres, one a frame; the first is where the actor stands'),
        gait: z
          .union([z.enum(ACTOR_GAITS), z.string().min(1).max(200)])
          .default('auto')
          .describe(GAIT_WORDS),
        style: styleParam('How somebody walks or runs, over the habit they have (people only)').optional(),
        style_amount: styleAmountParam.optional(),
      }),
      execute(ctx, p) {
        const o = findObject(ctx, p.actor);
        if (!isActor(ctx.doc, o.id))
          throw new OperatorError(
            `'${o.name}' cannot walk by itself: anim.drive is for characters; anim.record moves other objects`,
            'INVALID_PARAMS',
          );
        const r = driveActor(ctx.doc, o.id, Math.round(p.from), p.path, p);
        const w = new Warnings(ctx);
        if (tracksOf(ctx.doc.getObject(o.id)!).length) warnHidden(ctx, w, o.id);
        return { actor: o.id, moves: r.moves, frame_end: r.end, length_m: round3(r.length), ...w.result };
      },
    }),
  );

  reg.register(
    defineOperator({
      id: 'anim.record',
      label: 'Record Motion',
      description:
        'Turn a motion given as one value a frame into few keys on an object: what was moved by hand while the ' +
        'film played, tracked or computed elsewhere. The tremble is smoothed out without delay, the range’s ' +
        'keys are replaced, keys outside it stay. Rotations are in radians and may go on over a full turn.',
      category: 'Animation',
      schema: z.object({
        object: objectRef,
        from: frameNumber.describe('Frame of the first sample; one sample a frame follows'),
        channels: z
          .array(
            z.object({
              path: z
                .string()
                .min(1)
                .max(300)
                .describe('Data path: location, rotation_euler, pose.bones["head"].rotation_euler, lens …'),
              index: z.number().int().min(0).max(3).optional().describe('One number of the property'),
              target: z.enum(['OBJECT', 'DATA']).default('OBJECT').describe('DATA: its camera, light …'),
              samples: z
                .array(z.union([z.number(), z.array(z.number()).min(1).max(4)]))
                .min(2)
                .max(MAX_TAKE_FRAMES)
                .describe('A number a frame, or the whole vector a frame'),
              tolerance: z
                .number()
                .positive()
                .optional()
                .describe('How far keys may be off (default: 2 mm, a fifth of a degree, 0.002)'),
            }),
          )
          .min(1)
          .max(MAX_TAKE_CHANNELS),
        smooth: z
          .number()
          .min(0)
          .max(48)
          .default(2)
          .describe('Frames over which the tremble is smoothed; 0 keeps every value'),
        detail: z
          .number()
          .min(0.1)
          .max(10)
          .default(1)
          .describe('Above 1 follows the take closer, with more keys; below 1 keeps the large moves only'),
      }),
      execute(ctx, p) {
        const { doc } = ctx;
        const o = findObject(ctx, p.object);
        const w = new Warnings(ctx);
        let keys = 0;
        let end = p.from;
        const made: string[] = [];
        for (const c of p.channels) {
          const path = normalPath(c.path);
          const vector = c.samples.map((s) => (typeof s === 'number' ? [s] : s));
          const width = vector[0].length;
          if (vector.some((s) => s.length !== width))
            throw new OperatorError(`The samples of '${path}' are not all of one length`, 'INVALID_PARAMS');
          if (width > 1 && c.index !== undefined)
            throw new OperatorError(`'${path}' with index takes one number a frame`, 'INVALID_PARAMS');
          const to = p.from + vector.length - 1;
          end = Math.max(end, to);
          const values = resampleTake(
            vector.map((v, i) => ({ frame: p.from + i, values: v })),
            p.from,
            to,
          );
          const turns = /(^|\.)rotation_euler$/.test(path);
          values.forEach((v, i) => {
            const ref: ChannelRef = { target: c.target, path, index: c.index ?? i };
            const block =
              ref.target === 'OBJECT' ? (o as unknown as Record<string, unknown>) : clipDataBlock(doc, o);
            if (
              !canKey(o, ref) ||
              !block ||
              readChannel(block, path, ref.index) === undefined ||
              !curveTarget(o, ref)
            )
              throw new OperatorError(
                `'${o.name}' has no channel ${channelName(ref)} that can be animated` +
                  (c.target === 'OBJECT' && clipData(o) ? " (its data's channels need target 'DATA')" : ''),
                'INVALID_PARAMS',
              );
            const unit = c.tolerance ?? (turns ? 0.0035 : 0.002);
            const fresh = takeKeys(turns ? unwrapAngles(v) : v, p.from, p.smooth, unit / p.detail);
            pasteKeys(doc, o, ref, fresh, p.from, to);
            keys += fresh.length;
          });
          made.push(path);
        }
        if (tracksOf(o).length) warnHidden(ctx, w, o.id);
        return { object: o.id, from: round3(p.from), to: round3(end), channels: made, keys, ...w.result };
      },
    }),
  );
}

/** Walks an actor the way it was steered: a move for every stretch, standing between them. */
function driveActor(
  doc: SceneDoc,
  actor: string,
  from: number,
  path: readonly (readonly [number, number])[],
  how: { gait: string } & Manner,
): { moves: number; end: number; length: number } {
  const stretches = driveStretches(path, doc.getScene().fps);
  if (!stretches.length)
    throw new OperatorError(
      'The path goes nowhere: it takes at least a third of a second of walking',
      'INVALID_PARAMS',
    );
  const { style, style_amount } = how;
  const steps = gaitNamed(doc, actor, how.gait);
  let end = -Infinity;
  let length = 0;
  for (const s of stretches) {
    const start = Math.max(Math.round(from + s.start), end);
    const [, , z] = actorPosition(doc, actor, start);
    const points = s.points.map(([x, y]): Vec3 => [x, y, z]);
    const o = { frame_start: start, ...steps, style, style_amount };
    let r: { frame_end: number; length_m: number };
    try {
      r = moveAlongPath(doc, actor, points, {
        ...o,
        frame_end: Math.max(start + 1, Math.round(from + s.end)),
      });
    } catch (e) {
      // sharp turns take time: then it goes at its own speed, and arrives later
      if (!(e instanceof OperatorError)) throw e;
      r = moveAlongPath(doc, actor, points, o);
    }
    end = r.frame_end;
    length += r.length_m;
  }
  return { moves: stretches.length, end, length };
}

const rest = (): BoneChannels => ({
  location: [...REST_CHANNELS.location] as Vec3,
  rotation_euler: [...REST_CHANNELS.rotation_euler] as Vec3,
  scale: [...REST_CHANNELS.scale] as Vec3,
});
