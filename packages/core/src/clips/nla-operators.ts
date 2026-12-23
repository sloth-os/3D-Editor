import { z } from 'zod';
import type { ActionData, FCurve, NlaStripData, NlaTrackData, ObjectData } from '../doc/types';
import { NLA_BLENDS } from '../doc/film-types';
import { defaultNlaTrack } from '../doc/film-defaults';
import { fcurveKey, type SceneDoc } from '../doc/scene-doc';
import { nlaStripActionFrame, nlaStripInfluence, nlaStripsAt } from '../anim/nla';
import { inFrameOrder } from '../anim/fcurve';
import { fitKeys, freezeHandles } from '../anim/keys';
import type { OperatorContext } from '../operators/context';
import { OperatorError } from '../operators/context';
import { defineOperator, type OperatorRegistry } from '../operators/registry';
import { newId } from '../util/id';
import {
  animatedChannels,
  bakeAction,
  canKey,
  channelKey,
  emptyCurve,
  livesOn,
  sampleChannels,
  sampledChannels,
  tracksOf,
} from './action';
import { curveTarget, listChannels, objectChannels, objectCurves, pickChannels } from './channels';
import { hiddenChannels, hiddenWarning } from './hidden';
import {
  channelsParam,
  findAction,
  findObject,
  findStrip,
  findTrack,
  frameNumber,
  freeName,
  freeStripName,
  objectRef,
  round3,
  storeTracks,
  stripSummary,
  trackRef,
  Warnings,
} from './lookup';
import { checkFades, checkFit, OWN_KEYS, placeStrip, pushDownKeys, repeatsUntil } from './place';
import { actionSource, clipsRange, shiftStrip, splitNlaStrip, withStripLength } from './strips';

/* Operators of tracks and strips (docs/film-animation.md, "Tracks and strips"): nla.*. */

/** Longest range nla.bake samples (frames), and its frames times channels. */
export const MAX_BAKE_FRAMES = 20_000;
export const MAX_BAKE_VALUES = 5_000_000;

const settings = {
  repeat: z
    .number()
    .min(0.01)
    .max(10_000)
    .optional()
    .describe('How often it plays (default 1; 2.5 stops halfway)'),
  until: frameNumber.optional().describe('Instead of repeat: go on until this frame'),
  scale: z
    .number()
    .min(0.05)
    .max(20)
    .optional()
    .describe('Time taken: 2 plays at half speed, 0.5 twice as fast'),
  action_from: frameNumber.optional().describe('First frame of the clip to play (default: its first)'),
  action_to: frameNumber.optional().describe('Last frame of the clip to play (default: its last)'),
  blend_type: z
    .enum(NLA_BLENDS)
    .optional()
    .describe(
      'REPLACE takes over its channels, ADD adds its values to those below, COMBINE also multiplies scales',
    ),
  influence: z.number().min(0).max(1).optional().describe('How much it counts, 0 to 1'),
  blend_in: z.number().min(0).max(100_000).optional().describe('Frames over which it fades in'),
  blend_out: z.number().min(0).max(100_000).optional().describe('Frames over which it fades out'),
  extrapolation: z
    .enum(['HOLD', 'HOLD_FORWARD', 'NOTHING'])
    .optional()
    .describe('Outside its frames: HOLD its first and last pose, HOLD_FORWARD only the last, NOTHING of it'),
  reverse: z.boolean().optional().describe('Play backwards'),
};
const stripRef = z.string().describe('Name or id of the strip');
const trackParam = trackRef.describe('Track by name, id or number (0 is the lowest, -1 the top one)');

/** Replaces strips of an object; `edit` returns what a strip becomes. */
function editStrips(
  doc: SceneDoc,
  o: ObjectData,
  edit: (s: NlaStripData, t: NlaTrackData) => NlaStripData[],
): ObjectData {
  return storeTracks(
    doc,
    o,
    tracksOf(o).map((t) => ({ ...t, strips: t.strips.flatMap((s) => edit(s, t)) })),
  );
}

function hiddenNow(ctx: OperatorContext, o: ObjectData, ids: Iterable<string>): string | null {
  return hiddenWarning(o, hiddenChannels(ctx.doc, o, new Set(ids)));
}

const actionName = (doc: SceneDoc, id: string) => doc.getAction(id)?.name ?? '';

export function registerNlaOperators(reg: OperatorRegistry): void {
  reg.register(
    defineOperator({
      id: 'nla.strip_add',
      label: 'Add Clip Strip',
      description:
        'Play a clip on an object from a frame on, over whatever plays below it. The strip goes on the top ' +
        'track when there is room, else on a new track on top. Right after another strip it fades in by itself. ' +
        'Keys of the object on the same channels hide a strip at every frame: `own_keys` PUSH_DOWN first turns ' +
        'them into a clip below it, REMOVE deletes them, KEEP leaves them and warns. Returns {strip, strip_id, ' +
        'track, frame_start, frame_end, …, warnings}.',
      category: 'Animation',
      schema: z.object({
        object: objectRef,
        action: z.string().describe('Name or id of the clip (action.list)'),
        frame: frameNumber.optional().describe('Frame it starts at (default: the current one)'),
        name: z.string().min(1).max(200).optional().describe('Name of the strip (default: the clip’s)'),
        track: trackRef
          .optional()
          .describe('Track by name, id or number (0 is the lowest); a new name makes a new track on top'),
        ...settings,
        own_keys: z.enum(OWN_KEYS).default('KEEP').describe('What to do with keys that would hide the strip'),
      }),
      execute(ctx, p) {
        const o = findObject(ctx, p.object);
        const a = findAction(ctx.doc, p.action);
        const w = new Warnings(ctx);
        let track: string | undefined;
        if (p.track !== undefined) {
          const known =
            typeof p.track === 'string' && !tracksOf(o).some((t) => t.id === p.track || t.name === p.track);
          if (known) {
            const t = defaultNlaTrack(newId(), String(p.track));
            storeTracks(ctx.doc, o, [...tracksOf(o), t]);
            track = t.id;
          } else track = findTrack(o, p.track).id;
        }
        const placed = placeStrip(ctx.doc, ctx.doc.getObject(o.id)!, a, {
          ...p,
          frame: p.frame ?? ctx.state.frame,
          track,
        });
        placed.warnings.forEach((t) => w.add(t));
        return { object: o.name, ...stripSummary(placed.track, placed.strip, a.name), ...w.result };
      },
    }),
  );
  reg.register(
    defineOperator({
      id: 'nla.strip_update',
      label: 'Change Strip',
      description:
        'Change how a strip plays: how often, how fast, which part of its clip, fades, blending, another clip, ' +
        'muted. It keeps its start; its end follows from repeat and scale. Move it with nla.strip_move.',
      category: 'Animation',
      schema: z.object({
        object: objectRef,
        strip: stripRef,
        name: z.string().min(1).max(200).optional().describe('New name'),
        action: z.string().optional().describe('Play this clip instead'),
        ...settings,
        mute: z.boolean().optional(),
      }),
      execute(ctx, p) {
        const o = findObject(ctx, p.object);
        const { strip, track } = findStrip(o, p.strip);
        const w = new Warnings(ctx);
        const a = p.action !== undefined ? findAction(ctx.doc, p.action) : null;
        let s: NlaStripData = { ...strip };
        if (a) {
          s.action = a.id;
          s.action_frame_start = a.frame_start;
          s.action_frame_end = a.frame_end;
          if (strip.name === actionName(ctx.doc, strip.action)) s.name = freeStripName(tracksOf(o), a.name);
        }
        if (p.name !== undefined && p.name !== strip.name) s.name = freeStripName(tracksOf(o), p.name);
        if (p.action_from !== undefined) s.action_frame_start = p.action_from;
        if (p.action_to !== undefined) s.action_frame_end = p.action_to;
        if (s.action_frame_end < s.action_frame_start)
          throw new OperatorError("'action_to' lies before 'action_from'", 'INVALID_PARAMS');
        for (const k of ['repeat', 'scale', 'blend_type', 'influence', 'extrapolation', 'mute'] as const)
          if (p[k] !== undefined) s = { ...s, [k]: p[k] };
        if (p.reverse !== undefined) s.use_reverse = p.reverse;
        const timed =
          a || [p.repeat, p.until, p.scale, p.action_from, p.action_to].some((v) => v !== undefined);
        if (p.until !== undefined) s.repeat = repeatsUntil(s, p.until);
        if (timed) s = withStripLength(s);
        if (p.blend_in !== undefined) s.blend_in = p.blend_in;
        if (p.blend_out !== undefined) s.blend_out = p.blend_out;
        // fades nobody asked for now shrink with a strip that got shorter
        const len = s.frame_end - s.frame_start;
        const fades = s.blend_in + s.blend_out;
        if (fades > len && p.blend_in === undefined && p.blend_out === undefined) {
          s.blend_in *= len / fades;
          s.blend_out *= len / fades;
        }
        checkFades(s);
        checkFit(track, s);
        const next = editStrips(ctx.doc, o, (x) => [x.id === s.id ? s : x]);
        if (!s.mute) w.add(hiddenNow(ctx, next, [s.id]));
        return { object: o.name, ...stripSummary(track, s, actionName(ctx.doc, s.action)), ...w.result };
      },
    }),
  );
  reg.register(
    defineOperator({
      id: 'nla.strip_move',
      label: 'Move Strips',
      description:
        'Move strips of an object in time, by `delta` frames or so that the first of them starts at `frame`, ' +
        'and to another track.',
      category: 'Animation',
      schema: z.object({
        object: objectRef,
        strips: z.array(z.string()).min(1).max(500).describe('Names or ids of strips'),
        delta: frameNumber.optional().describe('Frames to move by'),
        frame: frameNumber.optional().describe('Where the first of them shall start'),
        track: trackParam.optional(),
      }),
      execute(ctx, p) {
        const o = findObject(ctx, p.object);
        const found = p.strips.map((r) => findStrip(o, r));
        if (p.delta !== undefined && p.frame !== undefined)
          throw new OperatorError("Give 'delta' or 'frame', not both", 'INVALID_PARAMS');
        const first = Math.min(...found.map((f) => f.strip.frame_start));
        const d = p.frame !== undefined ? p.frame - first : (p.delta ?? 0);
        const to = p.track !== undefined ? findTrack(o, p.track).id : null;
        const ids = new Set(found.map((f) => f.strip.id));
        const moved = new Map(
          found.map((f) => [f.strip.id, { track: to ?? f.track.id, strip: shiftStrip(f.strip, d) }]),
        );
        const tracks = tracksOf(o).map((t) => ({
          ...t,
          strips: [
            ...t.strips.filter((s) => !ids.has(s.id)),
            ...[...moved.values()].filter((m) => m.track === t.id).map((m) => m.strip),
          ],
        }));
        for (const t of tracks) for (const s of t.strips) if (ids.has(s.id)) checkFit(t, s);
        const next = storeTracks(ctx.doc, o, tracks);
        return {
          object: o.name,
          strips: tracksOf(next).flatMap((t) =>
            t.strips.filter((s) => ids.has(s.id)).map((s) => stripSummary(t, s)),
          ),
        };
      },
    }),
  );
  reg.register(
    defineOperator({
      id: 'nla.strip_split',
      label: 'Split Strip',
      description:
        'Cut a strip at a frame inside it; the pieces play what it played. keep LEFT or RIGHT trims the strip ' +
        'there instead. A repeating strip cut in the middle of a round becomes three pieces.',
      category: 'Animation',
      schema: z.object({
        object: objectRef,
        strip: stripRef,
        frame: frameNumber.optional().describe('Where to cut (default: the current frame)'),
        keep: z.enum(['BOTH', 'LEFT', 'RIGHT']).default('BOTH'),
      }),
      execute(ctx, p) {
        const o = findObject(ctx, p.object);
        const { strip, track } = findStrip(o, p.strip);
        const frame = p.frame ?? ctx.state.frame;
        const pieces = splitNlaStrip(strip, frame);
        if (pieces.length < 2)
          throw new OperatorError(
            `Frame ${frame} is not inside '${strip.name}' (${round3(strip.frame_start)} to ${round3(strip.frame_end)})`,
            'INVALID_PARAMS',
          );
        const kept = p.keep === 'LEFT' ? pieces.slice(0, 1) : p.keep === 'RIGHT' ? pieces.slice(1) : pieces;
        const taken = new Set(tracksOf(o).flatMap((t) => t.strips.map((s) => s.name)));
        const named = kept.map((s, i) => {
          if (!i) return { ...s, id: strip.id };
          const name = freeName(taken, strip.name);
          taken.add(name);
          return { ...s, name };
        });
        editStrips(ctx.doc, o, (s) => (s.id === strip.id ? named : [s]));
        return { object: o.name, strips: named.map((s) => stripSummary(track, s)) };
      },
    }),
  );
  reg.register(
    defineOperator({
      id: 'nla.strip_remove',
      label: 'Remove Strips',
      description: 'Remove strips from the tracks of an object. The clips they played stay in the project.',
      category: 'Animation',
      schema: z.object({
        object: objectRef,
        strips: z.array(z.string()).min(1).max(500).describe('Names or ids of strips'),
        remove_empty: z.boolean().default(true).describe('Also remove tracks this leaves empty'),
      }),
      execute(ctx, p) {
        const o = findObject(ctx, p.object);
        const found = p.strips.map((r) => findStrip(o, r));
        const ids = new Set(found.map((f) => f.strip.id));
        const had = new Set(found.map((f) => f.track.id));
        const next = storeTracks(
          ctx.doc,
          o,
          tracksOf(o)
            .map((t) => ({ ...t, strips: t.strips.filter((s) => !ids.has(s.id)) }))
            .filter((t) => t.strips.length || !p.remove_empty || !had.has(t.id)),
        );
        return {
          object: o.name,
          removed: [...ids].length,
          tracks: tracksOf(next).map((t) => t.name),
        };
      },
    }),
  );
  reg.register(
    defineOperator({
      id: 'nla.track_add',
      label: 'Add Track',
      description:
        'Add an empty track to an object, on top or at `index` (0 is the lowest). Strips on higher tracks go over those below.',
      category: 'Animation',
      schema: z.object({
        object: objectRef,
        name: z.string().min(1).max(200).default('Track'),
        index: z
          .number()
          .int()
          .min(0)
          .max(100)
          .optional()
          .describe('Place among the tracks, 0 is the lowest'),
      }),
      execute(ctx, p) {
        const o = findObject(ctx, p.object);
        const tracks = tracksOf(o);
        const t = defaultNlaTrack(newId(), freeName(new Set(tracks.map((x) => x.name)), p.name));
        const at = Math.min(tracks.length, p.index ?? tracks.length);
        const next = storeTracks(ctx.doc, o, [...tracks.slice(0, at), t, ...tracks.slice(at)]);
        return { object: o.name, track: t.name, track_id: t.id, tracks: tracksOf(next).map((x) => x.name) };
      },
    }),
  );
  reg.register(
    defineOperator({
      id: 'nla.track_update',
      label: 'Change Track',
      description:
        'Rename a track, mute it, let it play solo (then only solo tracks play), or move it above or below others.',
      category: 'Animation',
      schema: z.object({
        object: objectRef,
        track: trackParam,
        name: z.string().min(1).max(200).optional(),
        mute: z.boolean().optional(),
        solo: z.boolean().optional(),
        index: z
          .number()
          .int()
          .min(0)
          .max(100)
          .optional()
          .describe('New place among the tracks, 0 is the lowest'),
      }),
      execute(ctx, p) {
        const o = findObject(ctx, p.object);
        const track = findTrack(o, p.track);
        const others = tracksOf(o).filter((t) => t.id !== track.id);
        const at = Math.min(
          others.length,
          p.index ?? tracksOf(o).indexOf(tracksOf(o).find((t) => t.id === track.id)!),
        );
        const changed: NlaTrackData = {
          ...track,
          ...(p.name !== undefined && p.name !== track.name
            ? { name: freeName(new Set(others.map((t) => t.name)), p.name) }
            : {}),
          ...(p.mute !== undefined ? { mute: p.mute } : {}),
          ...(p.solo !== undefined ? { solo: p.solo } : {}),
        };
        const next = storeTracks(ctx.doc, o, [...others.slice(0, at), changed, ...others.slice(at)]);
        return {
          object: o.name,
          track: changed.name,
          mute: changed.mute,
          solo: changed.solo,
          tracks: tracksOf(next).map((t) => t.name),
        };
      },
    }),
  );
  reg.register(
    defineOperator({
      id: 'nla.track_remove',
      label: 'Remove Track',
      description: 'Remove a track of an object with its strips. The clips they played stay in the project.',
      category: 'Animation',
      schema: z.object({ object: objectRef, track: trackParam }),
      execute(ctx, p) {
        const o = findObject(ctx, p.object);
        const track = findTrack(o, p.track);
        const next = storeTracks(
          ctx.doc,
          o,
          tracksOf(o).filter((t) => t.id !== track.id),
        );
        return {
          object: o.name,
          removed: track.name,
          removed_strips: track.strips.length,
          tracks: tracksOf(next).map((t) => t.name),
        };
      },
    }),
  );
  reg.register(
    defineOperator({
      id: 'nla.push_down',
      label: 'Push Down Keys',
      description:
        'Turn an object’s own keys into a clip on a new track. On top (the default) the picture stays as it is, ' +
        'and strips can then go over it; index 0 puts it under all tracks, so that strips the keys were hiding ' +
        'show at last. Returns {action, strip, track, curves}.',
      category: 'Animation',
      schema: z.object({
        object: objectRef,
        name: z.string().min(1).max(200).optional().describe('Name of the clip'),
        channels: channelsParam('Without them all keys of the object'),
        index: z
          .number()
          .int()
          .min(0)
          .max(100)
          .optional()
          .describe('Place of the new track, 0 is the lowest'),
      }),
      execute(ctx, p) {
        const o = findObject(ctx, p.object);
        const w = new Warnings(ctx);
        const pick = p.channels?.length ? pickChannels(p.channels, objectChannels(ctx.doc, o)) : undefined;
        const r = pushDownKeys(ctx.doc, o, { name: p.name, pick, index: p.index });
        r.warnings.forEach((t) => w.add(t));
        return {
          object: o.name,
          ...stripSummary(r.track, r.strip, r.action.name),
          action_id: r.action.id,
          curves: r.curves,
          tracks: tracksOf(r.object).map((t) => t.name),
          ...w.result,
        };
      },
    }),
  );
  reg.register(
    defineOperator({
      id: 'nla.bake',
      label: 'Bake Animation',
      description:
        'Write what strips and keys of an object give together into one place: `KEYS`, plain keys that can be ' +
        'edited, as few as `tolerance` allows; or `CLIP`, one clip with a value a frame on a track of its own. ' +
        'The tracks it was baked from are muted, kept or removed.',
      category: 'Animation',
      schema: z.object({
        object: objectRef,
        from: frameNumber.optional().describe('First frame (default: where its animation begins)'),
        to: frameNumber.optional().describe('Last frame (default: where its animation ends)'),
        channels: channelsParam('Default: everything of the object that moves'),
        into: z.enum(['KEYS', 'CLIP']).default('KEYS'),
        name: z.string().min(1).max(200).optional().describe('Name of the clip'),
        tolerance: z
          .number()
          .min(0)
          .max(1)
          .default(0.002)
          .describe('How far keys may be off at any frame (metres, radians); 0 keys every frame'),
        tracks: z
          .enum(['MUTE', 'KEEP', 'REMOVE'])
          .optional()
          .describe('What becomes of the tracks (default: MUTE, or KEEP when only some channels are baked)'),
      }),
      execute(ctx, p) {
        const { doc } = ctx;
        let o = findObject(ctx, p.object);
        const w = new Warnings(ctx);
        const range = animatedRange(doc, o);
        if (!range && (p.from === undefined || p.to === undefined))
          throw new OperatorError(
            `Nothing moves '${o.name}': give 'from' and 'to' to bake it all the same`,
            'INVALID_PARAMS',
          );
        const from = Math.floor(p.from ?? range![0]);
        const to = Math.ceil(p.to ?? range![1]);
        if (to < from)
          throw new OperatorError(`'to' (${to}) must not be before 'from' (${from})`, 'INVALID_PARAMS');
        const names = p.channels?.length ? p.channels : ['all'];
        const channels = (
          p.channels?.length ? sampledChannels(doc, o, names) : animatedChannels(doc, o)
        ).filter((c) => canKey(o, c));
        if (!channels.length) throw new OperatorError(`Nothing moves '${o.name}'`, 'INVALID_PARAMS');
        const frames = to - from + 1;
        if (frames > MAX_BAKE_FRAMES || frames * channels.length > MAX_BAKE_VALUES)
          throw new OperatorError(
            `${frames} frames of ${channels.length} channels are too many to bake at once (at most ${MAX_BAKE_FRAMES} frames and ${MAX_BAKE_VALUES} values): take a shorter range`,
            'INVALID_PARAMS',
          );
        const baked = new Set(channels.map(channelKey));
        const played = tracksOf(o).flatMap((t) =>
          t.strips.flatMap((s) => doc.getAction(s.action)?.channels ?? []),
        );
        const whole = played.every((c) => baked.has(channelKey(c)));
        const fate = p.tracks ?? (whole ? 'MUTE' : 'KEEP');
        if (fate !== 'KEEP' && !whole)
          w.add(
            `The tracks also play ${listChannels(played.filter((c) => !baked.has(channelKey(c))))}, which was not baked: that stops`,
          );
        let keys = 0;
        let made: ActionData | null = null;
        const live = new Map(objectCurves(doc, o).map((c) => [channelKey(c), c]));
        if (p.into === 'CLIP') {
          const a = bakeAction(doc, o, from, to, {
            channels: names,
            name: freeName(new Set(doc.listActions().map((x) => x.name)), p.name ?? `${o.name} baked`),
          });
          a.channels = a.channels.filter((c) => baked.has(channelKey(c)));
          made = doc.getAction(doc.addAction(a))!;
        } else
          for (const c of sampleChannels(doc, o, from, to - from, channels)) {
            const held = /(^|\.)(hide_|use_|show_)\w+$/.test(c.path);
            const fresh = fitKeys(c.values, from, p.tolerance, held);
            const old = live.get(channelKey(c))?.fc;
            const curve: FCurve = old ? { ...old, mute: false } : emptyCurve(curveTarget(o, c)!);
            // the object's own keys outside the range stay, shaped as they were
            const sorted = old && livesOn({ ...c, fc: old }) ? inFrameOrder(old.keyframes) : [];
            const kept = sorted
              .map((k, i) => (k.frame < from - 1e-3 || k.frame > to + 1e-3 ? freezeHandles(sorted, i) : null))
              .filter((k) => k !== null);
            keys += fresh.length;
            const { modifiers: _m, ...plain } = curve;
            doc.setFCurve({
              ...plain,
              extrapolation: 'CONSTANT',
              keyframes: [...kept, ...fresh].sort((a, b) => a.frame - b.frame),
            });
          }
        o = doc.getObject(o.id)!;
        if (fate === 'REMOVE') o = storeTracks(doc, o, []);
        else if (fate === 'MUTE')
          o = storeTracks(
            doc,
            o,
            tracksOf(o).map((t) => ({ ...t, mute: true })),
          );
        let strip = null;
        if (made) {
          for (const [k, c] of live) if (baked.has(k)) doc.removeFCurve(fcurveKey(c.fc));
          const placed = placeStrip(doc, o, made, {
            frame: from,
            track: newTrackOnTop(doc, o, made.name),
            extrapolation: 'HOLD',
            blend_in: 0,
          });
          strip = stripSummary(placed.track, placed.strip, made.name);
          placed.warnings.forEach((t) => w.add(t));
        }
        return {
          object: o.name,
          from,
          to,
          channels: channels.length,
          ...(made ? { ...strip, action_id: made.id } : { keys }),
          tracks: fate === 'MUTE' ? 'muted' : fate === 'REMOVE' ? 'removed' : 'kept',
          ...w.result,
        };
      },
    }),
  );
  reg.register(
    defineOperator({
      id: 'nla.describe',
      label: 'Describe Tracks',
      description:
        'The tracks and strips of an object, lowest first; which strips count at a frame, how much and at which ' +
        'frame of their clip; and which channels the object’s own keys hide from them.',
      category: 'Animation',
      undo: false,
      schema: z.object({
        object: objectRef,
        frame: frameNumber.optional().describe('Frame to look at (default: the current one)'),
      }),
      execute(ctx, p) {
        const o = findObject(ctx, p.object);
        const frame = p.frame ?? ctx.state.frame;
        const action = actionSource(ctx.doc);
        const tracks = tracksOf(o);
        const solo = tracks.some((t) => t.solo && !t.mute);
        const hidden = hiddenChannels(ctx.doc, o);
        const w = new Warnings(ctx);
        w.add(hiddenWarning(o, hidden));
        return {
          object: o.name,
          frame,
          tracks: tracks.map((t) => ({
            track: t.name,
            track_id: t.id,
            ...(t.mute ? { mute: true } : {}),
            ...(t.solo ? { solo: true } : {}),
            strips: t.strips.map((s) => ({
              ...stripSummary(t, s, action(s.action)?.name ?? '(missing)'),
              channels: action(s.action)?.channels.length ?? 0,
            })),
          })),
          plays: tracks
            .filter((t) => !t.mute && (!solo || t.solo))
            .flatMap((t) =>
              nlaStripsAt(t, frame).map(({ strip: s, frame: at }) => ({
                track: t.name,
                strip: s.name,
                influence: round3(nlaStripInfluence(s, at)),
                action_frame: round3(nlaStripActionFrame(s, at)),
                ...(at !== frame ? { held: true } : {}),
              })),
            ),
          hidden: hidden.strips.map((h) => ({
            strip: h.playing.strip.name,
            on: listChannels(h.channels, 40),
            all: h.channels.length === h.playing.action.channels.length,
          })),
          ...((o.anim_step ?? 1) > 1 ? { anim_step: o.anim_step } : {}),
          ...w.result,
        };
      },
    }),
  );
}

/** An empty track on top of an object's; returns its id. */
function newTrackOnTop(doc: SceneDoc, o: ObjectData, name: string): string {
  const t = defaultNlaTrack(newId(), freeName(new Set(tracksOf(o).map((x) => x.name)), name));
  storeTracks(doc, o, [...tracksOf(o), t]);
  return t.id;
}

/** The frames in which keys and strips move an object; the scene's range when something never ends. */
export function animatedRange(doc: SceneDoc, o: ObjectData): [number, number] | null {
  let lo = Infinity;
  let hi = -Infinity;
  const take = (a: number, b: number) => {
    lo = Math.min(lo, a);
    hi = Math.max(hi, b);
  };
  const scene = doc.getScene();
  for (const c of objectCurves(doc, o)) {
    if (!livesOn(c)) continue;
    const keys = c.fc.keyframes;
    take(keys[0].frame, keys[keys.length - 1].frame);
    if (c.fc.extrapolation !== 'CONSTANT' || c.fc.modifiers?.length) take(scene.frame_start, scene.frame_end);
  }
  const clips = clipsRange(o.nla_tracks, actionSource(doc));
  if (clips) take(...clips);
  if (doc.listDrivers(o.id).some((d) => !d.mute)) take(scene.frame_start, scene.frame_end);
  return lo <= hi ? [lo, hi] : null;
}
