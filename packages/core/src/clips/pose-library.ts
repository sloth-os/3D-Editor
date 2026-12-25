import { z } from 'zod';
import type { ActionData, ArmatureData, ObjectData } from '../doc/types';
import type { SceneDoc } from '../doc/scene-doc';
import type { PoseChannels } from '../armature/pose-transform';
import { poseBoneOfPath } from '../armature/edit';
import { FrameState, heldFrame } from '../eval/frame-state';
import { readChannel } from '../anim/properties';
import { mirroredName } from '../anim/mirror';
import { knownPoses } from '../character/known-poses';
import { isActor, refreshAttached } from '../desk/characters';
import { OperatorError, type OperatorContext } from '../operators/context';
import { nameList } from '../operators/datablocks';
import { defineOperator, type OperatorRegistry } from '../operators/registry';
import { bakeAction, plainKey, rigSize } from './action';
import { mirrorWarning, storeAction } from './action-operators';
import { keyPoseBefore, pasteKeys, poseValues, warnHidden } from './key-operators';
import { findObject, frameNumber, objectRef, round3, Warnings } from './lookup';
import { chainsOf, FOLLOW_PROP } from './follow';
import { parseFollow } from './library-operators';
import { slotsOf } from './mocap/slots';
import { clipPose } from './pose-data';

/*
 * The pose library (docs/film-animation.md, "Poses"): poses of the project, kept as clips of one frame with the tag
 * 'pose' (the Pose panel of the browser shows the same ones), and those a figure of the film knows by itself.
 */

/** Clips with this tag are poses. */
export const POSE_CLIP_TAG = 'pose';

export const POSE_PARTS = [
  'all',
  'upper',
  'lower',
  'head',
  'arms',
  'left_arm',
  'right_arm',
  'hands',
  'left_hand',
  'right_hand',
] as const;
export type PosePart = (typeof POSE_PARTS)[number];

/** The bones of a part of a body; null when the skeleton is no body the parts are known of. */
export function bonesOfPart(arm: Pick<ArmatureData, 'bones'>, part: PosePart): Set<string> | null {
  const all = new Set(arm.bones.map((b) => b.name));
  if (part === 'all') return all;
  const slots = slotsOf(arm.bones.map((b) => ({ ...b, parent: b.parent ?? null })));
  const from = (...parts: string[]): Set<string> => {
    const out = new Set(parts.flatMap((s) => slots.get(s) ?? []));
    // a bone brings what hangs on it
    for (let grown = -1; grown !== out.size;) {
      grown = out.size;
      for (const b of arm.bones) if (b.parent && out.has(b.parent)) out.add(b.name);
    }
    return out;
  };
  const lower = () => {
    const legs = from('thigh.L', 'thigh.R');
    const hips = slots.get('hips');
    return hips ? legs.add(hips) : legs;
  };
  const sides = part.startsWith('left') ? ['L'] : part.startsWith('right') ? ['R'] : ['L', 'R'];
  let out: Set<string>;
  if (part === 'lower') out = lower();
  else if (part === 'upper') {
    const below = lower();
    out = from('spine', 'chest');
    below.forEach((b) => out.delete(b));
  } else if (part === 'head') out = from(slots.has('neck') ? 'neck' : 'head');
  else if (part.endsWith('hand') || part === 'hands') out = from(...sides.map((S) => `hand.${S}`));
  else out = from(...sides.map((S) => (slots.has(`shoulder.${S}`) ? `shoulder.${S}` : `upper_arm.${S}`)));
  return out.size ? out : null;
}

const partParam = z
  .enum(POSE_PARTS)
  .default('all')
  .describe('Only this part of the body; hands: with their fingers');
const bonesParam = z.array(z.string()).min(1).max(500).optional();

function armatureOfObject(doc: SceneDoc, o: ObjectData): ArmatureData {
  const arm = o.type === 'ARMATURE' && o.data ? doc.getArmature(o.data) : null;
  if (!arm)
    throw new OperatorError(
      `'${o.name}' is no armature: poses are of actors and armatures`,
      'INVALID_PARAMS',
    );
  return arm;
}

function chosenBones(o: ObjectData, arm: ArmatureData, part: PosePart, bones?: string[]): Set<string> {
  if (bones) {
    const unknown = bones.filter((b) => !arm.bones.some((x) => x.name === b));
    if (unknown.length)
      throw new OperatorError(
        `'${o.name}' has no bone ${nameList(unknown, 5)}. It has ${nameList(
          arm.bones.map((b) => b.name),
          60,
        )}`,
        'NOT_FOUND',
      );
    return new Set(bones);
  }
  const of = bonesOfPart(arm, part);
  if (!of)
    throw new OperatorError(
      `'${o.name}' has no ${part.replace('_', ' ')} that is known by its bones' names: name the bones in 'bones'`,
      'INVALID_PARAMS',
    );
  return of;
}

const savedPoses = (doc: SceneDoc): ActionData[] =>
  doc.listActions().filter((a) => a.tags?.includes(POSE_CLIP_TAG));

const bonesIn = (a: ActionData): string[] => [
  ...new Set(a.channels.flatMap((c) => (c.target === 'OBJECT' ? (poseBoneOfPath(c.path) ?? []) : []))),
];

interface FoundPose {
  name: string;
  from: 'project' | 'figure' | 'clip';
  pose: PoseChannels;
  size?: number;
}

function findPose(ctx: OperatorContext, o: ObjectData, ref: string, frame?: number): FoundPose {
  const { doc } = ctx;
  const lower = ref.trim().toLowerCase();
  const same = (n: string) => n.toLowerCase() === lower;
  const actions = doc.listActions();
  const saved = savedPoses(doc);
  const a =
    doc.getAction(ref) ?? saved.find((x) => x.name === ref) ?? saved.find((x) => same(x.name)) ?? null;
  const known = knownPoses(doc, o.id);
  const word = lower.replace(/[\s-]+/g, '_');
  const own = a ? undefined : known.find((k) => k.name === word);
  if (own) return { name: own.name, from: 'figure', pose: own.pose };
  const clip = a ?? actions.find((x) => same(x.name));
  if (clip) {
    if (clip.skeleton)
      throw new OperatorError(
        `'${clip.name}' was recorded on a skeleton of its own: mocap.retarget puts it on '${o.name}', from there a pose can be saved`,
        'INVALID_PARAMS',
      );
    return {
      name: clip.name,
      from: clip.tags?.includes(POSE_CLIP_TAG) ? 'project' : 'clip',
      pose: clipPose(clip, frame ?? clip.frame_start),
      size: clip.rig_size,
    };
  }
  throw new OperatorError(
    `No pose '${ref}'. ${
      saved.length
        ? `Saved: ${nameList(
            saved.map((x) => x.name),
            30,
          )}. `
        : ''
    }${
      known.length
        ? `'${o.name}' knows ${nameList(
            known.map((k) => k.name),
            60,
          )}`
        : `'${o.name}' knows none by itself; pose.library_save keeps one`
    }`,
    'NOT_FOUND',
  );
}

export function registerPoseLibraryOperators(reg: OperatorRegistry): void {
  reg.register(
    defineOperator({
      id: 'pose.library',
      label: 'Pose Library',
      description:
        'The poses there are for pose.library_apply: those saved in the project, and those a figure knows by ' +
        'itself (standing, sitting, waving …, and the shapes of its hands).',
      category: 'Pose',
      schema: z.object({
        object: objectRef.optional().describe('Actor, character or armature: also what it knows by itself'),
        search: z.string().max(100).optional().describe('Only poses with this in name, tags or description'),
      }),
      execute(ctx, p) {
        const { doc } = ctx;
        const o = p.object === undefined ? null : findObject(ctx, p.object);
        const names = o ? new Set(armatureOfObject(doc, o).bones.map((b) => b.name)) : null;
        const q = p.search?.trim().toLowerCase() ?? '';
        const saved = savedPoses(doc)
          .filter((a) => !q || [a.name, a.description, ...a.tags].some((x) => x.toLowerCase().includes(q)))
          .map((a) => {
            const bones = bonesIn(a);
            const fit = names && bones.filter((b) => names.has(b)).length;
            return {
              pose: a.name,
              id: a.id,
              bones: bones.length,
              ...(a.tags.length > 1 ? { tags: a.tags.filter((t) => t !== POSE_CLIP_TAG) } : {}),
              ...(a.description ? { description: a.description } : {}),
              ...(fit === null || fit === bones.length ? {} : { fits_bones: fit }),
            };
          });
        const known = o ? knownPoses(doc, o.id).filter((k) => k.name.includes(q.replace(/\s+/g, '_'))) : [];
        return {
          saved,
          ...(o
            ? {
                body: known.filter((k) => k.part === 'BODY').map((k) => k.name),
                hands: known.filter((k) => k.part === 'HANDS').map((k) => k.name),
              }
            : {}),
        };
      },
    }),
  );

  reg.register(
    defineOperator({
      id: 'pose.library_save',
      label: 'Save Pose',
      description:
        'Keep the pose an armature shows at a frame in the pose library of the project, all of it or a part ' +
        '(the hands, the upper body). It is a clip of one frame with the tag "pose"; action.remove takes it out ' +
        'again. Where the figure stands and its heading are not in it.',
      category: 'Pose',
      schema: z.object({
        object: objectRef.describe('Actor, character or armature that shows the pose'),
        name: z.string().trim().min(1).max(200).describe('Name of the pose'),
        frame: frameNumber.optional().describe('Frame it is shown at (default: the current one)'),
        part: partParam,
        bones: bonesParam.describe("Only these bones, instead of 'part'"),
        tags: z.array(z.string().trim().min(1).max(60)).max(20).default([]).describe('Words to find it by'),
        description: z.string().max(1000).default('').describe('What it is for'),
        replace: z.boolean().default(false).describe('Put it in place of the pose of the same name'),
      }),
      execute(ctx, p) {
        const { doc } = ctx;
        const o = findObject(ctx, p.object);
        const arm = armatureOfObject(doc, o);
        const bones = chosenBones(o, arm, p.part, p.bones);
        // hair, coat and tail hang as they do then
        if (!p.bones && o.custom_props?.[FOLLOW_PROP])
          for (const c of chainsOf(o, arm, {}, parseFollow)) c.bones.forEach((b) => bones.delete(b));
        const old = savedPoses(doc).find((a) => a.name.toLowerCase() === p.name.toLowerCase());
        if (old && !p.replace)
          throw new OperatorError(
            `There is a pose '${old.name}' already: 'replace' puts this one in its place, or give another name`,
            'INVALID_PARAMS',
          );
        const frame = p.frame ?? ctx.state.frame;
        const made = bakeAction(doc, o, frame, frame, {
          name: p.name,
          channels: [...bones],
          tags: [POSE_CLIP_TAG, ...p.tags.filter((t) => t !== POSE_CLIP_TAG)],
          description: p.description,
        });
        let id: string;
        if (old) {
          doc.updateAction(old.id, made);
          ({ id } = old);
        } else ({ id } = storeAction(ctx, made));
        return { pose: p.name, id, frame, bones: bones.size, ...(old ? { replaced: true } : {}) };
      },
    }),
  );

  reg.register(
    defineOperator({
      id: 'pose.library_apply',
      label: 'Strike a Pose',
      description:
        'Key a pose of the library (pose.library) on an armature: one saved in the project, one the figure knows ' +
        'by itself (sit, wave, fist …), or a frame of any clip; all of it or a part of the body, by a share ' +
        '(`amount`), mirrored, on a figure of another size too. It comes in over blend_frames and is held for ' +
        'hold_frames; later keys go on from there. Bones it does not name keep what they do.',
      category: 'Pose',
      schema: z.object({
        object: objectRef.describe('Actor, character or armature that takes the pose'),
        pose: z.string().min(1).describe("Name of the pose: a saved one, 'sit', 'fist' …, or a clip"),
        frame: frameNumber.optional().describe('Frame at which it is reached (default: the current one)'),
        amount: z
          .number()
          .min(0)
          .max(1.5)
          .default(1)
          .describe('How much of it: 0.5 is halfway from the pose there, above 1 exaggerates'),
        mirror: z.boolean().default(false).describe('Left and right exchanged'),
        part: partParam,
        bones: bonesParam.describe("Only these bones, instead of 'part'"),
        blend_frames: z
          .number()
          .int()
          .min(0)
          .max(1000)
          .default(6)
          .describe('Frames it takes to get there; keys of these bones in between go'),
        hold_frames: z
          .number()
          .int()
          .min(0)
          .max(100_000)
          .default(0)
          .describe('Frames it is held before the keys that follow'),
        clip_frame: frameNumber
          .optional()
          .describe('With a clip as the pose: which of its frames (the first)'),
      }),
      execute(ctx, p) {
        const { doc } = ctx;
        const o = findObject(ctx, p.object);
        const arm = armatureOfObject(doc, o);
        const found = findPose(ctx, o, p.pose, p.clip_frame);
        const allowed = chosenBones(o, arm, p.part, p.bones);
        const names = Object.keys(found.pose).filter((b) => {
          const to = p.mirror ? mirroredName(b) : b;
          return allowed.has(to);
        });
        const at = heldFrame(p.frame ?? ctx.state.frame, o.anim_step);
        const w = new Warnings(ctx);
        if (p.mirror)
          w.add(
            mirrorWarning(
              doc,
              o,
              names.map((b) => ({ path: `pose.bones[${JSON.stringify(b)}].location` })),
            ),
          );
        const size = rigSize(arm);
        const { bones, keys } = poseValues(doc, o, found.pose, names, at, {
          ratio: found.size && size ? size / found.size : 1,
          mirror: p.mirror,
          blend: p.amount,
        });
        if (!bones)
          throw new OperatorError(
            `The pose '${found.name}' has none of these bones of '${o.name}'${p.part === 'all' ? '' : ` (${p.part})`}`,
            'INVALID_PARAMS',
          );
        const start = at - p.blend_frames;
        const end = at + p.hold_frames;
        const before = new FrameState(doc, start).get<Record<string, unknown>>('object', o.id);
        if (!p.blend_frames) keyPoseBefore(doc, o, keys, at);
        for (const k of keys) {
          const list = [plainKey(k.path, at, k.value)];
          const was = before && readChannel(before, k.path, k.index);
          if (p.blend_frames && typeof was === 'number') list.unshift(plainKey(k.path, start, was));
          if (p.hold_frames) list.push(plainKey(k.path, end, k.value));
          pasteKeys(doc, o, k, list, p.blend_frames ? start : at, end);
        }
        if (o.nla_tracks) warnHidden(ctx, w, o.id);
        if (isActor(doc, o.id)) refreshAttached(doc, o.id);
        return {
          object: o.name,
          pose: found.name,
          from: found.from,
          frame_start: round3(start),
          frame: round3(at),
          frame_end: round3(end),
          bones,
          ...w.result,
        };
      },
    }),
  );
}
