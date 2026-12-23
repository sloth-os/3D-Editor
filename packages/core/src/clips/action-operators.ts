import { z } from 'zod';
import { KEYFRAME_HANDLE_TYPES } from '../doc/types';
import type { ActionChannel, ActionData, Keyframe, ObjectData } from '../doc/types';
import { poseBoneOfPath, formatDataPath } from '../armature/edit';
import { actionChannelValue, encodeSamples, decodeSamples } from '../anim/nla';
import { isAnimatable } from '../anim/properties';
import { parseDataPath } from '../anim/path';
import { unmirroredBones } from '../anim/mirror';
import type { SceneDoc } from '../doc/scene-doc';
import type { OperatorContext } from '../operators/context';
import { OperatorError } from '../operators/context';
import { nameList } from '../operators/datablocks';
import { defineOperator, type OperatorRegistry } from '../operators/registry';
import {
  actionFromFCurves,
  bakeAction,
  channelKey,
  clipSeam,
  describeChannels,
  mirrorAction,
  plainKey,
  reverseAction,
  scaleAction,
  tracksOf,
  type ActionInit,
} from './action';
import { actionChannels, normalPath, pickChannels } from './channels';
import {
  channelsParam,
  findAction,
  findObject,
  frameNumber,
  KEY_EASINGS,
  KEY_INTERPOLATIONS,
  objectRef,
  round3,
  storeTracks,
  Warnings,
} from './lookup';

/* Operators of clips (docs/film-animation.md, "Clips"): action.*. */

export const MAX_ACTION_CHANNELS = 1000;
/** Keys and samples of one clip. */
export const MAX_ACTION_KEYS = 200_000;

const value = z.union([z.number(), z.array(z.number()).min(1).max(4)]);
const keySchema = z.object({
  frame: frameNumber,
  value: value.describe('A number, or a whole vector ([x, y, z]) when the channel has no index'),
  interpolation: z.enum(KEY_INTERPOLATIONS).optional(),
  easing: z.enum(KEY_EASINGS).optional(),
  handle_left_type: z.enum(KEYFRAME_HANDLE_TYPES).optional(),
  handle_right_type: z.enum(KEYFRAME_HANDLE_TYPES).optional(),
  handle_left: z.tuple([z.number(), z.number()]).optional(),
  handle_right: z.tuple([z.number(), z.number()]).optional(),
  back: z.number().optional(),
  amplitude: z.number().optional(),
  period: z.number().optional(),
});
const channelSchema = z.object({
  bone: z.string().optional().describe("Bone of an armature; 'path' is then a property of the bone"),
  target: z.enum(['OBJECT', 'DATA']).default('OBJECT').describe("DATA: on the object's light, camera, …"),
  path: z
    .string()
    .describe("Property: 'rotation_euler', 'location', 'scale', 'energy', or a whole data path"),
  index: z.number().int().min(0).max(3).optional().describe('Component; absent: values are whole vectors'),
  keys: z.array(keySchema).max(20_000).optional(),
  samples: z
    .array(value)
    .max(20_000)
    .optional()
    .describe('Instead of keys, one value a frame from the start of the clip on'),
  extrapolation: z.enum(['CONSTANT', 'LINEAR', 'CYCLIC']).default('CONSTANT'),
});
type ChannelInput = z.output<typeof channelSchema>;

/** Channels given as data, one entry for each number. */
function channelsOf(input: readonly ChannelInput[]): ActionChannel[] {
  const out: ActionChannel[] = [];
  const seen = new Set<string>();
  for (const c of input) {
    const path = normalPath(c.bone ? `pose.bones[${JSON.stringify(c.bone)}].${c.path}` : c.path);
    try {
      parseDataPath(path);
    } catch {
      throw new OperatorError(`'${c.path}' is not a data path`, 'INVALID_PARAMS');
    }
    if (c.target === 'OBJECT' && !isAnimatable('object', path))
      throw new OperatorError(
        `'${path}' cannot be animated on an object${c.bone ? "; a bone has 'location', 'rotation_euler' and 'scale'" : ''}`,
        'INVALID_PARAMS',
      );
    const given: readonly { value: number | number[] }[] =
      c.keys ?? c.samples?.map((v) => ({ value: v })) ?? [];
    if (!given.length || (c.keys && c.samples))
      throw new OperatorError(`Channel '${path}' needs either 'keys' or 'samples'`, 'INVALID_PARAMS');
    const n = Array.isArray(given[0].value) ? given[0].value.length : 0;
    if (given.some((k) => (Array.isArray(k.value) ? k.value.length : 0) !== n))
      throw new OperatorError(
        `The values of '${path}' must all be numbers or all be vectors of one length`,
        'INVALID_PARAMS',
      );
    if (n && c.index !== undefined)
      throw new OperatorError(
        `Channel '${path}' has an index and whole vectors: leave one out`,
        'INVALID_PARAMS',
      );
    for (let i = 0; i < Math.max(1, n); i++) {
      const at = (v: number | number[]) => (Array.isArray(v) ? v[i] : v);
      const ch: ActionChannel = {
        target: c.target,
        path,
        index: n ? i : (c.index ?? 0),
        keyframes: [],
        extrapolation: c.extrapolation,
      };
      const key = channelKey(ch);
      if (seen.has(key))
        throw new OperatorError(`Channel '${path}' index ${ch.index} is given twice`, 'INVALID_PARAMS');
      seen.add(key);
      if (c.samples) ch.samples = encodeSamples(c.samples.map(at));
      else {
        const byFrame = new Map<number, Keyframe>();
        for (const { value: v, ...rest } of c.keys!)
          byFrame.set(rest.frame, { ...plainKey(path, rest.frame, at(v)), ...withHandles(rest, n) });
        ch.keyframes = [...byFrame.values()].sort((a, b) => a.frame - b.frame);
      }
      out.push(ch);
    }
  }
  return out;
}

/** The settings of a key without those not given; handles without a type are FREE. */
function withHandles(
  k: Omit<z.output<typeof keySchema>, 'value'>,
  vector: number,
): Omit<Keyframe, 'value' | 'interpolation'> {
  if (vector > 1 && (k.handle_left || k.handle_right))
    throw new OperatorError('Handles need one channel for each number: give an index', 'INVALID_PARAMS');
  const out = Object.fromEntries(Object.entries(k).filter(([, v]) => v !== undefined)) as typeof k;
  if (out.handle_left) out.handle_left_type ??= 'FREE';
  if (out.handle_right) out.handle_right_type ??= 'FREE';
  return out as Omit<Keyframe, 'value' | 'interpolation'>;
}

const sampleCount = (c: ActionChannel) => (c.samples ? decodeSamples(c.samples).length : 0);

function checkSize(channels: readonly ActionChannel[]): void {
  if (channels.length > MAX_ACTION_CHANNELS)
    throw new OperatorError(
      `A clip holds at most ${MAX_ACTION_CHANNELS} channels, this one has ${channels.length}: name fewer`,
      'INVALID_PARAMS',
    );
  const n = channels.reduce((s, c) => s + c.keyframes.length + (c.samples ? c.samples.length / 5.34 : 0), 0);
  if (n > MAX_ACTION_KEYS)
    throw new OperatorError(
      `A clip holds at most ${MAX_ACTION_KEYS} keys and samples, this one has about ${Math.round(n)}: take a shorter range or fewer channels`,
      'INVALID_PARAMS',
    );
}

/** First and last frame the keys and samples of channels reach. */
function reach(channels: readonly ActionChannel[], start: number): [number, number] {
  let lo = Infinity;
  let hi = -Infinity;
  for (const c of channels) {
    for (const k of c.keyframes) {
      lo = Math.min(lo, k.frame);
      hi = Math.max(hi, k.frame);
    }
    const n = sampleCount(c);
    if (n) {
      lo = Math.min(lo, start);
      hi = Math.max(hi, start + n - 1);
    }
  }
  return lo <= hi ? [lo, hi] : [start, start];
}

const clipFields = {
  tags: z.array(z.string().min(1).max(60)).max(40).optional().describe("Words to find it by: 'gesture'"),
  description: z.string().max(2000).optional(),
  rig: z
    .string()
    .max(60)
    .optional()
    .describe("The rig it was made for: 'humanoid', 'quadruped', a name of your own, '' for any object"),
  loop: z.boolean().optional().describe('Its end leads back into its start: made to repeat'),
};

/** What an operator returns of a clip it made or changed. */
function clipResult(a: ActionData) {
  const seam = a.use_cyclic ? clipSeam(a) : null;
  return {
    action: a.name,
    action_id: a.id,
    frame_start: round3(a.frame_start),
    frame_end: round3(a.frame_end),
    length: round3(a.frame_end - a.frame_start),
    channels: a.channels.length,
    ...(seam ? { loop: true, seam_closes: seam.closes } : {}),
  };
}

/** Says when a clip that is marked as a loop does not close. */
function loopWarning(a: ActionInit): string | null {
  if (!a.use_cyclic) return null;
  const seam = clipSeam(a);
  return seam.closes
    ? null
    : `'${a.name}' is a loop, but its end does not lead back into its start (${seam.gap >= 0.01 ? `a gap of ${round3(seam.gap)}` : `a kink of ${round3(seam.kink)} a frame`} on ${seam.at}): anim.loop {"action": ${JSON.stringify(a.name)}} closes it`;
}

/** Who plays each clip: object names by action id. */
function players(doc: SceneDoc): Map<string, { objects: Set<string>; strips: number }> {
  const out = new Map<string, { objects: Set<string>; strips: number }>();
  for (const o of doc.listObjects())
    for (const t of tracksOf(o))
      for (const s of t.strips) {
        const p = out.get(s.action) ?? { objects: new Set<string>(), strips: 0 };
        p.objects.add(o.name);
        p.strips++;
        out.set(s.action, p);
      }
  return out;
}

export function storeAction(ctx: OperatorContext, a: ActionInit): ActionData {
  checkSize(a.channels);
  return ctx.doc.getAction(ctx.doc.addAction(a))!;
}

/** Bones mirroring cannot take over exactly on an armature, as a warning. */
export function mirrorWarning(
  doc: SceneDoc,
  o: ObjectData,
  channels: readonly { path: string }[],
): string | null {
  const arm = o.type === 'ARMATURE' && o.data ? doc.getArmature(o.data) : null;
  if (!arm) return null;
  const used = new Set(channels.map((c) => poseBoneOfPath(c.path)));
  const off = unmirroredBones(arm).filter((b) => used.has(b));
  return off.length
    ? `The rest pose of '${o.name}' is not symmetrical at ${nameList(off, 6)}: mirrored motion comes out turned there`
    : null;
}

export function registerActionOperators(reg: OperatorRegistry): void {
  reg.register(
    defineOperator({
      id: 'action.create_from',
      label: 'Clip from Object',
      description:
        'Make a clip (action) of what an object does between two frames, to play it again anywhere with ' +
        'nla.strip_add. The clip starts at frame 1. It takes the object’s own keys, exact; `bake` samples what ' +
        'the object shows instead, strips and drivers included (also a pose without any keys). Of an ' +
        'armature it takes the pose only unless `channels` says otherwise: where a character stands stays with ' +
        'the object. Changes nothing on the object. Returns {action, action_id, frame_start, frame_end, …}.',
      category: 'Animation',
      schema: z.object({
        object: objectRef,
        from: frameNumber.describe('First frame'),
        to: frameNumber.describe('Last frame'),
        name: z.string().min(1).max(200).optional().describe('Name of the clip'),
        channels: channelsParam("Default: 'pose' for an armature, 'all' for others"),
        bake: z
          .boolean()
          .default(false)
          .describe('Sample what the object shows at every frame instead of taking its own keys'),
        ...clipFields,
      }),
      execute(ctx, p) {
        const o = findObject(ctx, p.object);
        const make = p.bake ? bakeAction : actionFromFCurves;
        const a = storeAction(
          ctx,
          make(ctx.doc, o, p.from, p.to, { ...p, name: p.name ?? `${o.name} clip` }),
        );
        const w = new Warnings(ctx);
        w.add(loopWarning(a));
        return { ...clipResult(a), ...w.result };
      },
    }),
  );
  reg.register(
    defineOperator({
      id: 'action.add',
      label: 'Add Clip',
      description:
        'Make a clip (action) from numbers: channels with keys or with one value a frame. Bone rotations are ' +
        'radians about the bone’s own axes, from its rest pose (y runs along the bone). Play it with ' +
        'nla.strip_add. Returns {action, action_id, frame_start, frame_end, length, channels}.',
      category: 'Animation',
      schema: z.object({
        name: z.string().min(1).max(200),
        channels: z.array(channelSchema).min(1).max(MAX_ACTION_CHANNELS),
        from: frameNumber.optional().describe('First frame of the clip (default: its first key, or 1)'),
        to: frameNumber.optional().describe('Last frame of the clip (default: its last key)'),
        ...clipFields,
      }),
      execute(ctx, p) {
        const channels = channelsOf(p.channels);
        checkSize(channels);
        const sampled = channels.some((c) => c.samples);
        const [lo, hi] = reach(channels, p.from ?? 1);
        const start = p.from ?? (sampled ? 1 : lo);
        const end = p.to ?? Math.max(start, hi);
        if (end < start)
          throw new OperatorError(`'to' (${end}) lies before the start (${start})`, 'INVALID_PARAMS');
        const a = storeAction(ctx, {
          name: p.name,
          channels,
          frame_start: start,
          frame_end: end,
          use_cyclic: p.loop ?? false,
          rig: p.rig ?? '',
          tags: p.tags ?? [],
          description: p.description ?? '',
        });
        const w = new Warnings(ctx);
        w.add(loopWarning(a));
        return { ...clipResult(a), ...w.result };
      },
    }),
  );
  reg.register(
    defineOperator({
      id: 'action.update',
      label: 'Change Clip',
      description:
        'Change a clip: its name, range, tags, whether it loops, and channels, given as in action.add (they ' +
        'replace the same channels, others stay) or taken away. Every object that plays it changes with it; ' +
        'strips keep the part of it they play. Keys are edited with anim.keyframes_edit {action}.',
      category: 'Animation',
      schema: z.object({
        action: z.string().describe('Name or id of the clip'),
        name: z.string().min(1).max(200).optional(),
        channels: z.array(channelSchema).max(MAX_ACTION_CHANNELS).optional().describe('As in action.add'),
        remove_channels: channelsParam('These are taken out of the clip'),
        from: frameNumber.optional().describe('First frame of the clip'),
        to: frameNumber.optional().describe('Last frame of the clip'),
        ...clipFields,
      }),
      execute(ctx, p) {
        const a = findAction(ctx.doc, p.action);
        const patch: Partial<ActionData> = {};
        let channels = a.channels;
        if (p.remove_channels?.length) {
          const pick = pickChannels(p.remove_channels, actionChannels(a));
          channels = channels.filter((c) => !pick(c));
          if (!channels.length && !p.channels?.length)
            throw new OperatorError(
              `Nothing would be left of '${a.name}': remove it with action.remove`,
              'INVALID_PARAMS',
            );
        }
        if (p.channels?.length) {
          const fresh = new Map(channelsOf(p.channels).map((c) => [channelKey(c), c]));
          channels = channels.map((c) => {
            const f = fresh.get(channelKey(c));
            if (f) fresh.delete(channelKey(c));
            return f ?? c;
          });
          channels = [...channels, ...fresh.values()];
        }
        if (channels !== a.channels) {
          checkSize(channels);
          patch.channels = channels;
        }
        if (p.from !== undefined && p.from !== a.frame_start) {
          // samples count from the start of the clip
          if (a.channels.some((c) => c.samples)) {
            const from = p.from;
            const start = a.frame_start;
            const end = p.to ?? a.frame_end;
            patch.channels = channels.map((c) =>
              c.samples && a.channels.includes(c)
                ? {
                    ...c,
                    samples: encodeSamples(
                      Array.from(
                        { length: Math.max(1, Math.round(end - from) + 1) },
                        (_, i) => actionChannelValue({ frame_start: start }, c, from + i) ?? 0,
                      ),
                    ),
                  }
                : c,
            );
          }
          patch.frame_start = p.from;
        }
        if (p.to !== undefined) patch.frame_end = p.to;
        if ((patch.frame_end ?? a.frame_end) < (patch.frame_start ?? a.frame_start))
          throw new OperatorError("The clip's end would lie before its start", 'INVALID_PARAMS');
        if (p.loop !== undefined) patch.use_cyclic = p.loop;
        if (p.name !== undefined) patch.name = p.name;
        if (p.rig !== undefined) patch.rig = p.rig;
        if (p.tags) patch.tags = p.tags;
        if (p.description !== undefined) patch.description = p.description;
        if (!Object.keys(patch).length)
          throw new OperatorError(
            'Nothing to change: give a name, channels, a range, tags …',
            'INVALID_PARAMS',
          );
        ctx.doc.updateAction(a.id, patch);
        const next = ctx.doc.getAction(a.id)!;
        const w = new Warnings(ctx);
        w.add(loopWarning(next));
        const by = players(ctx.doc).get(a.id);
        return { ...clipResult(next), played_by: [...(by?.objects ?? [])].slice(0, 50), ...w.result };
      },
    }),
  );
  reg.register(
    defineOperator({
      id: 'action.duplicate',
      label: 'Duplicate Clip',
      description:
        'A copy of a clip, also mirrored (left and right of the body change places), played backwards, longer ' +
        'or shorter, or with some of its channels only (the arms of a wave).',
      category: 'Animation',
      schema: z.object({
        action: z.string().describe('Name or id of the clip'),
        name: z.string().min(1).max(200).optional().describe('Name of the copy'),
        mirror: z.boolean().default(false).describe('Swap the left and the right side of the body'),
        reverse: z.boolean().default(false).describe('Backwards'),
        scale: z.number().min(0.05).max(20).default(1).describe('Its length times this: 2 is half as fast'),
        channels: channelsParam('Without them all channels'),
      }),
      execute(ctx, p) {
        const a = findAction(ctx.doc, p.action);
        const { id: _id, ...copy } = a;
        let init: ActionInit = copy;
        if (p.channels?.length) {
          const pick = pickChannels(p.channels, actionChannels(a));
          init = { ...init, channels: init.channels.filter(pick) };
        }
        if (p.mirror) init = mirrorAction(init);
        if (p.reverse) init = reverseAction(init);
        init = scaleAction(init, p.scale);
        const made = storeAction(ctx, {
          ...init,
          name: p.name ?? `${a.name}${p.mirror ? ' mirrored' : ''}${p.reverse ? ' reversed' : ''}`,
        });
        return clipResult(made);
      },
    }),
  );
  reg.register(
    defineOperator({
      id: 'action.remove',
      label: 'Remove Clips',
      description:
        'Remove clips from the project. A clip that strips play is removed only with remove_strips, which takes ' +
        'those strips away too.',
      category: 'Animation',
      schema: z.object({
        actions: z.array(z.string()).min(1).max(1000).describe('Names or ids of clips'),
        remove_strips: z.boolean().default(false).describe('Also remove the strips that play them'),
      }),
      execute(ctx, p) {
        const actions = [
          ...new Map(p.actions.map((r) => findAction(ctx.doc, r)).map((a) => [a.id, a])).values(),
        ];
        const by = players(ctx.doc);
        const used = actions.filter((a) => by.has(a.id));
        if (used.length && !p.remove_strips)
          throw new OperatorError(
            `${used
              .slice(0, 5)
              .map((a) => `'${a.name}' is played by ${nameList([...by.get(a.id)!.objects], 4)}`)
              .join('; ')}: set remove_strips to take the strips away too`,
            'INVALID_PARAMS',
          );
        let strips = 0;
        for (const a of actions) {
          strips += by.get(a.id)?.strips ?? 0;
          ctx.doc.removeAction(a.id);
        }
        // tracks left empty by it say nothing any more
        if (strips)
          for (const o of ctx.doc.listObjects())
            if (
              used.some((a) => by.get(a.id)!.objects.has(o.name)) &&
              tracksOf(o).some((t) => !t.strips.length)
            )
              storeTracks(
                ctx.doc,
                o,
                tracksOf(o).filter((t) => t.strips.length),
              );
        return { removed: actions.map((a) => a.name), removed_strips: strips };
      },
    }),
  );
  reg.register(
    defineOperator({
      id: 'action.list',
      label: 'List Clips',
      description:
        'The clips of the project: name, length in frames, tags, whether they loop, and who plays them.',
      category: 'Animation',
      undo: false,
      schema: z.object({
        tag: z.string().optional().describe('Only clips with this tag'),
        rig: z.string().optional().describe("Only clips for this rig: 'humanoid', 'quadruped'"),
        search: z.string().optional().describe('Only clips whose name, tags or description hold this'),
        limit: z.number().int().min(1).max(500).default(100),
      }),
      execute(ctx, p) {
        const q = p.search?.toLowerCase();
        const by = players(ctx.doc);
        const all = ctx.doc
          .listActions()
          .filter(
            (a) =>
              (!p.tag || a.tags.includes(p.tag)) &&
              (p.rig === undefined || a.rig === p.rig) &&
              (!q || [a.name, a.description, ...a.tags].some((s) => s.toLowerCase().includes(q))),
          );
        const fps = ctx.doc.getScene().fps;
        return {
          actions: all.slice(0, p.limit).map((a) => ({
            action: a.name,
            action_id: a.id,
            length: round3(a.frame_end - a.frame_start),
            seconds: round3((a.frame_end - a.frame_start) / fps),
            ...(a.use_cyclic ? { loop: true } : {}),
            ...(a.rig ? { rig: a.rig } : {}),
            ...(a.tags.length ? { tags: a.tags } : {}),
            channels: a.channels.length,
            strips: by.get(a.id)?.strips ?? 0,
            ...(by.has(a.id) ? { played_by: [...by.get(a.id)!.objects].slice(0, 10) } : {}),
          })),
          total: all.length,
        };
      },
    }),
  );
  reg.register(
    defineOperator({
      id: 'action.describe',
      label: 'Describe Clip',
      description:
        'One clip: its range, what it moves (bones and properties with the values they take and how far they ' +
        'move, radians and metres), how well its end leads back into its start, who plays it; with `keys` its keys.',
      category: 'Animation',
      undo: false,
      schema: z.object({
        action: z.string().describe('Name or id of the clip'),
        keys: z.boolean().default(false).describe('List the keys too (at most 2,000 of them)'),
      }),
      execute(ctx, p) {
        const a = findAction(ctx.doc, p.action);
        const seam = clipSeam(a);
        let left = 2000;
        const strips = ctx.doc
          .listObjects()
          .flatMap((o) =>
            tracksOf(o).flatMap((t) =>
              t.strips
                .filter((s) => s.action === a.id)
                .map((s) => ({
                  object: o.name,
                  strip: s.name,
                  frame_start: round3(s.frame_start),
                  frame_end: round3(s.frame_end),
                })),
            ),
          );
        return {
          ...clipResult(a),
          seconds: round3((a.frame_end - a.frame_start) / ctx.doc.getScene().fps),
          rig: a.rig,
          tags: a.tags,
          description: a.description,
          moves: describeChannels(a)
            .sort((x, y) => y.moves - x.moves)
            .slice(0, 200)
            .map((m) => ({ ...m, low: round3(m.low), high: round3(m.high), moves: round3(m.moves) })),
          seam: {
            closes: seam.closes,
            gap: round3(seam.gap),
            kink: round3(seam.kink),
            ...(seam.at ? { worst_on: seam.at } : {}),
          },
          strips: strips.slice(0, 100),
          ...(p.keys
            ? {
                keys: a.channels.map((c) => {
                  const list = c.keyframes.slice(0, Math.max(0, left));
                  left -= list.length;
                  return {
                    curve: `${c.target === 'DATA' ? 'data.' : ''}${formatDataPath(parseDataPath(c.path))}:${c.index}`,
                    ...(c.samples ? { samples: sampleCount(c) } : {}),
                    keys: list.map((k) => ({
                      ...k,
                      frame: round3(k.frame),
                      value: Math.round(k.value * 1e5) / 1e5,
                    })),
                    ...(list.length < c.keyframes.length ? { more: c.keyframes.length - list.length } : {}),
                  };
                }),
              }
            : {}),
        };
      },
    }),
  );
}
