import { FOLLOW_PROP } from './follow';
import type { ActionData, FCurve, NlaTrackData, ObjectData } from '../doc/types';
import type { SceneDoc } from '../doc/scene-doc';
import type { OperatorContext } from '../operators/context';
import {
  keyframeEstimate,
  OPERATOR_FIXED_BYTES,
  refObjects,
  type Estimator,
  type OperatorCosts,
  type OperatorEstimate,
} from '../operators/memory-base';
import { bytesReader } from '../io/import-size';
import { fbxImportSize } from '../io/fbx/size';
import { looksLikeBvh } from './mocap/bvh';
import { fbxBytes } from './mocap/fbx-take';
import { frameSamplingBytes, newKeyframesWrites } from '../operators/memory-keyframes';

/*
 * What the operators of animation clips cost (operators/memory-base.ts OperatorCosts). Clips keep their
 * keys as F-curves do, so a key costs the same in either; a packed sample takes 5.4 bytes, and eight
 * times that while it is made.
 */

const SAMPLE_BYTES = 5.4;
const SAMPLE_PEAK = 8;
/** Channels a bone has. */
const BONE_CHANNELS = 9;

/** Channels a walk keys: the turns of a body's bones, its hips and where it is. */
const ACTOR_CHANNELS = 97;

const num = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

/** Keys the curves of objects hold (their data's too), and how many curves; read in place. */
function keysOf(doc: SceneDoc, objects: readonly ObjectData[]): { keys: number; curves: number } {
  const ids = new Set(objects.flatMap((o) => (o.data ? [o.id, o.data] : [o.id])));
  let keys = 0;
  let curves = 0;
  for (const v of doc.map('fcurves').values()) {
    const fc = v as FCurve;
    if (!ids.has(fc?.target_id) || !Array.isArray(fc.keyframes)) continue;
    keys += fc.keyframes.length;
    curves++;
  }
  return { keys, curves };
}

/** Keys and samples a stored clip holds. */
function clipSize(a: Pick<ActionData, 'channels'> | null) {
  let keys = 0;
  let samples = 0;
  for (const c of a?.channels ?? []) {
    keys += c.keyframes?.length ?? 0;
    samples += (c.samples?.length ?? 0) / SAMPLE_BYTES;
  }
  return { keys, samples, channels: a?.channels.length ?? 0 };
}

const named = (ctx: OperatorContext, ref: unknown): ActionData | null => {
  if (typeof ref !== 'string') return null;
  return ctx.doc.getAction(ref) ?? ctx.doc.listActions().find((a) => a.name === ref) ?? null;
};

/** An estimate for keys and samples written. */
function writes(
  keys: number,
  curves: number,
  lower: string,
  more: { samples?: number; rewritten?: number; bytes?: number } = {},
): OperatorEstimate {
  const e = keyframeEstimate(newKeyframesWrites(keys, curves, lower, more.rewritten ?? 0))!;
  const kept = (more.samples ?? 0) * SAMPLE_BYTES;
  return {
    ...e,
    bytes: e.bytes + kept * SAMPLE_PEAK + (more.bytes ?? 0),
    addedStoredBytes: e.addedStoredBytes + kept,
    addedSaveBytes: (e.addedSaveBytes ?? 0) + kept * 3,
  };
}

/** Channels that keys, strips or a rig may give an object. */
function channelBound(doc: SceneDoc, o: ObjectData | undefined): number {
  if (!o) return 0;
  const bones = o.type === 'ARMATURE' ? Object.keys(o.pose?.bones ?? {}).length : 0;
  const tracks: NlaTrackData[] = Array.isArray(o.nla_tracks) ? o.nla_tracks : [];
  const clips = new Set(tracks.flatMap((t) => t.strips.map((s) => s.action)));
  let played = 0;
  for (const id of clips) played += doc.getAction(id)?.channels.length ?? 0;
  return keysOf(doc, [o]).curves + Math.min(played, BONE_CHANNELS * bones + 100);
}

const createFrom: Estimator = (ctx, p) => {
  const [o] = refObjects(ctx, [p.object]);
  if (!o) return null;
  if (!p.bake) {
    const { keys, curves } = keysOf(ctx.doc, [o]);
    return writes(keys, curves, 'the range, or name fewer channels');
  }
  const frames = Math.max(1, num(p.to, 0) - num(p.from, 0) + 1);
  const bones = Object.keys(o.pose?.bones ?? {}).length;
  const channels = list(p.channels).length ? BONE_CHANNELS * (bones + 1) : channelBound(ctx.doc, o);
  return writes(channels, channels, 'the range (from, to)', {
    samples: frames * channels,
    bytes: frameSamplingBytes(ctx.doc, frames),
  });
};

/** Clips given as numbers. */
const fromData: Estimator = (_ctx, p) => {
  let keys = 0;
  let samples = 0;
  let curves = 0;
  for (const c of list(p.channels) as { keys?: unknown[]; samples?: unknown[] }[]) {
    const all = [
      ...list(c?.keys)
        .slice(0, 1)
        .map((k) => (k as { value?: unknown })?.value),
      list(c?.samples)[0],
    ];
    const width = Math.max(1, ...all.map((v) => list(v).length));
    curves += width;
    keys += list(c?.keys).length * width;
    samples += list(c?.samples).length * width;
  }
  return writes(keys, curves, 'the number of keys', { samples });
};

const duplicate: Estimator = (ctx, p) => {
  const a = named(ctx, p.action);
  const { keys, samples, channels } = clipSize(a);
  const frames = a ? (a.frame_end - a.frame_start + 1) * num(p.scale, 1) : 0;
  return writes(keys, channels, 'scale, or name fewer channels', {
    samples: Math.max(
      samples * Math.max(1, num(p.scale, 1)),
      p.reverse && samples + keys > 0 ? frames * channels : 0,
    ),
  });
};

const bake: Estimator = (ctx, p) => {
  const [o] = refObjects(ctx, [p.object]);
  if (!o) return null;
  const scene = ctx.doc.getScene();
  let from = scene.frame_start;
  let to = scene.frame_end;
  for (const t of Array.isArray(o.nla_tracks) ? o.nla_tracks : [])
    for (const s of t.strips) {
      from = Math.min(from, s.frame_start);
      to = Math.max(to, s.frame_end);
    }
  const frames = Math.min(20_000, Math.max(1, num(p.to, to) - num(p.from, from) + 1));
  const channels = channelBound(ctx.doc, o);
  const sampling = frameSamplingBytes(ctx.doc, frames);
  return p.into === 'CLIP'
    ? writes(channels, channels, 'the range (from, to)', { samples: frames * channels, bytes: sampling })
    : // a key a frame at worst; fitted keys are a tenth of that
      writes(
        (frames * channels) / (num(p.tolerance, 0.002) > 0 ? 4 : 1),
        channels,
        'the range (from, to), or raise tolerance',
        {
          bytes: sampling + frames * channels * 8,
          rewritten: keysOf(ctx.doc, [o]).keys,
        },
      );
};

/** Keys of one object become a clip. */
const ownKeys: Estimator = (ctx, p) => {
  const { keys, curves } = keysOf(ctx.doc, refObjects(ctx, [p.object]));
  return p.own_keys === 'KEEP'
    ? { bytes: OPERATOR_FIXED_BYTES, faces: 0, addedStoredBytes: 600, lower: '' }
    : writes(keys, curves, 'the keys of the object: name fewer channels');
};

const edit: Estimator = (ctx, p) => {
  const edits = list(p.keys) as { curve?: unknown }[];
  const curves = new Set(edits.map((e) => String(e?.curve)));
  let rewritten = clipSize(named(ctx, p.action)).keys;
  for (const c of curves) {
    const fc = ctx.doc.map('fcurves').get(c) as FCurve | undefined;
    rewritten += fc?.keyframes?.length ?? 0;
  }
  return writes(edits.length, curves.size, 'the number of keys', { rewritten });
};

const copy: Estimator = (ctx, p) => {
  const { keys, curves } = keysOf(ctx.doc, refObjects(ctx, [p.object]));
  const to = list(p.to_objects).length ? refObjects(ctx, p.to_objects) : refObjects(ctx, [p.object]);
  const n = Math.max(1, to.length);
  return writes(
    (keys + 2 * curves) * num(p.times, 1) * n,
    curves * n,
    'times, the range or the number of objects',
    {
      rewritten: keysOf(ctx.doc, to).keys,
    },
  );
};

const pose: Estimator = (ctx, p) => {
  const to = list(p.to_objects).length ? refObjects(ctx, p.to_objects) : refObjects(ctx, [p.object]);
  let channels = 0;
  for (const o of to) channels += BONE_CHANNELS * Object.keys(o.pose?.bones ?? {}).length;
  return writes(channels, channels, 'the number of armatures', {
    rewritten: keysOf(ctx.doc, to).keys,
    bytes: frameSamplingBytes(ctx.doc, to.length + 1),
  });
};

/** Bones posed by hand: a key and at most another at the pose before, on each channel of each bone. */
const setPose: Estimator = (ctx, p) => {
  const [o] = refObjects(ctx, [p.object]);
  const channels = BONE_CHANNELS * Object.keys((p.bones as object | undefined) ?? {}).length;
  return writes(2 * channels, channels, 'the number of bones', {
    rewritten: keysOf(ctx.doc, o ? [o] : []).keys,
    bytes: frameSamplingBytes(ctx.doc, 2),
  });
};

/** A take: at worst a key a frame on each of its channels. */
const take: Estimator = (ctx, p) => {
  let values = 0;
  let curves = 0;
  for (const c of list(p.channels) as { samples?: unknown }[]) {
    const samples = list(c?.samples);
    const width = Array.isArray(samples[0]) ? samples[0].length : 1;
    values += samples.length * width;
    curves += width;
  }
  return writes(values, curves, 'the number of samples', {
    rewritten: keysOf(ctx.doc, refObjects(ctx, [p.object])).keys,
    bytes: values * 24,
  });
};

/** A walk: at worst every channel of the body keyed at half of the frames. */
const drive: Estimator = (ctx, p) => {
  const frames = list(p.path).length;
  return writes(ACTOR_CHANNELS * (frames / 2 + 4), ACTOR_CHANNELS, 'the number of places', {
    rewritten: keysOf(ctx.doc, refObjects(ctx, [p.actor])).keys,
    bytes: frameSamplingBytes(ctx.doc, 2),
  });
};

/** A stance: the whole body over every frame from it to the last key there is, about one key in four frames. */
const stance: Estimator = (ctx, p) => {
  const ids = refObjects(ctx, [p.character]);
  const fps = ctx.doc.getScene().fps;
  const { keys } = keysOf(ctx.doc, ids);
  let last = num(p.until, 0);
  for (const o of ids)
    for (const c of ctx.doc.listFCurves(o.id)) last = Math.max(last, c.keyframes.at(-1)?.frame ?? 0);
  const from = num(p.frame, ctx.state.frame);
  const frames = Math.min(14_400, Math.max(num(p.blend, fps), last + num(p.blend, fps) - from));
  return writes(STANCE_CHANNELS * (frames / 2 + 4), STANCE_CHANNELS, 'a stance over fewer frames (until)', {
    rewritten: keys,
    bytes: frameSamplingBytes(ctx.doc, 2),
  });
};
const STANCE_CHANNELS = 69;

const retime: Estimator = (ctx, p) => {
  const { keys, curves } = keysOf(ctx.doc, refObjects(ctx, p.objects));
  // two keys a curve where it is cut; repeating curves are written out over the scene
  return writes(keys + 2 * curves, 0, 'the number of objects', { rewritten: keys });
};

/** Clips of the library: keys on the bones they move, about one in four frames. */
const acted: Estimator = (ctx, p) => {
  const [o] = refObjects(ctx, [p.actor]);
  if (!o) return null;
  const bones = Object.keys(o.pose?.bones ?? {}).length;
  const fps = ctx.doc.getScene().fps;
  const round = (12 * fps) / Math.max(0.1, num(p.speed, 1));
  const frames = Math.min(
    14_400,
    Math.max(round, num(p.until, 0) - num(p.frame, 0), round * num(p.repeat, 1)) + num(p.hold, 0),
  );
  const channels = 3 * bones + 6;
  const faces = Object.keys(o.custom_props ?? {}).length ? 60 : 0;
  return writes(
    p.as === 'strip' ? channels : (frames / 4) * (channels + faces),
    channels + faces,
    'until, repeat or hold',
    {
      samples: p.as === 'strip' ? Math.min(frames, round) * channels : 0,
      rewritten: keysOf(ctx.doc, [o]).keys,
      bytes: frames * bones * 200,
    },
  );
};

/** Somebody goes somewhere and does something with the hands there; for each of the people. */
const hands =
  (who: (p: Record<string, unknown>) => unknown[]): Estimator =>
  (ctx, p) => {
    const people = refObjects(ctx, who(p));
    if (!people.length) return null;
    const fps = ctx.doc.getScene().fps;
    const from = num(p.frame, ctx.state.frame);
    const frames = Math.min(14_400, (20 + num(p.seconds, 0)) * fps + Math.max(0, num(p.until, from) - from));
    let [bones, channels] = [0, 0];
    for (const o of people) {
      bones += Object.keys(o.pose?.bones ?? {}).length;
      channels += 3 * Object.keys(o.pose?.bones ?? {}).length + 66;
    }
    return writes((frames / 3) * channels, channels, 'until', {
      rewritten: keysOf(ctx.doc, people).keys,
      bytes: frames * bones * 200 + frameSamplingBytes(ctx.doc, 40),
    });
  };

/** A motion capture file: its text, the numbers in it, and a clip of a value a frame on each channel. */
const capture: Estimator = (ctx, p) => {
  const text = typeof p.data === 'string' ? p.data : '';
  const fbx = looksLikeBvh(text) ? null : fbxBytes(text);
  if (fbx) {
    const size = fbxImportSize(bytesReader(fbx));
    // each of its joints with all its turns, whether they are keyed or not
    const samples = Math.min(3 * (size?.keyframes ?? fbx.length / 16), 2_000_000);
    return writes(1200, 1200, 'the size of the file (its motion alone, without the meshes)', {
      samples,
      bytes: 2 * fbx.length + (size?.readBytes ?? 26 * fbx.length) + samples * 48,
    });
  }
  const joints = Math.min(400, (text.slice(0, 200_000).match(/\b(?:JOINT|ROOT)\b/gi) ?? []).length);
  if (!joints) return writes(0, 0, 'the file');
  const numbers = text.length / 5;
  const time = Number(/Frame\s*Time\s*:\s*([\d.eE+-]+)/i.exec(text.slice(0, 200_000))?.[1]) || 1 / 30;
  const frames = (numbers / (3 * joints)) * time * ctx.doc.getScene().fps;
  // a longer clip than this is refused before it is made into one
  const samples = Math.min(frames * 3 * joints, 2_000_000);
  return writes(3 * joints, 3 * joints + 3, "the part of the take ('start', 'end')", {
    samples,
    bytes: numbers * 8 + (numbers / 3) * 64 + samples * 24,
  });
};

/** A motion carried over to a figure: a take of any length, or a loop up to a frame. */
const retarget: Estimator = (ctx, p) => {
  const [o] = refObjects(ctx, [p.actor]);
  if (!o) return null;
  const fps = ctx.doc.getScene().fps;
  const a = named(ctx, p.source);
  const s = ctx.doc.getScene();
  const long = a ? a.frame_end - a.frame_start : Math.max(12 * fps, s.frame_end - s.frame_start);
  const from = num(p.from, a ? a.frame_start : s.frame_start);
  const wanted = Math.min(
    p.to === undefined && p.from === undefined ? long : num(p.to, from + long) - from,
    14_400,
  );
  const round = Math.max(2, wanted / Math.max(0.1, num(p.speed, 1)));
  const start = num(p.frame, ctx.state.frame);
  const frames = Math.min(
    14_400,
    p.loop ? Math.max(round * num(p.repeat, 2), num(p.until, start) - start) : round,
  );
  const channels = 3 * Object.keys(o.pose?.bones ?? {}).length + 6;
  return writes(
    p.as === 'strip' ? channels : (frames / 2) * channels,
    channels,
    "the range ('from', 'to'), repeat or until",
    {
      samples: p.as === 'strip' ? round * channels : 0,
      rewritten: keysOf(ctx.doc, [o]).keys,
      bytes:
        (Math.min(wanted, 14_400) + frames + 2 * round) * channels * 100 + frameSamplingBytes(ctx.doc, 2),
    },
  );
};

/** A pose of the library: three keys at most on each channel of every bone. */
const libraryPose: Estimator = (ctx, p) => {
  const [o] = refObjects(ctx, [p.object]);
  if (!o) return null;
  const channels = BONE_CHANNELS * Object.keys(o.pose?.bones ?? {}).length;
  return writes(3 * channels, channels, 'the number of bones', {
    rewritten: keysOf(ctx.doc, [o]).keys,
    bytes: frameSamplingBytes(ctx.doc, 2),
  });
};

/** Frames of the range of an operator, the scene without one. */
const rangeFrames = (ctx: OperatorContext, p: Record<string, unknown>): number => {
  const s = ctx.doc.getScene();
  return Math.min(14_401, Math.max(1, num(p.to, s.frame_end) - num(p.from, s.frame_start) + 1));
};

const ground: Estimator = (ctx, p) => {
  const [o] = refObjects(ctx, [p.actor]);
  if (!o) return null;
  const frames = rangeFrames(ctx, p);
  // four legs of four bones at most
  return writes((frames / 3) * 48, 48, 'the range (from, to)', {
    rewritten: keysOf(ctx.doc, [o]).keys,
    bytes: frameSamplingBytes(ctx.doc, 2) + frames * 20 * 200,
  });
};

const follow: Estimator = (ctx, p) => {
  // without names: everybody who has something that swings
  const named = p.object === undefined ? null : refObjects(ctx, [p.object].flat());
  const list = named ?? ctx.doc.listObjects().filter((o) => typeof o.custom_props[FOLLOW_PROP] === 'string');
  if (!list.length) return null;
  const frames = rangeFrames(ctx, p);
  const bones = list.reduce((n, o) => n + Object.keys(o.pose?.bones ?? {}).length, 0);
  const { keys, curves } = keysOf(ctx.doc, list);
  return writes(keys, curves, 'the range (from, to), or name fewer figures or scenes', {
    samples: frames * 3 * bones,
    bytes: frameSamplingBytes(ctx.doc, 2),
  });
};

const motion: Estimator = (ctx, p) => {
  const [o] = refObjects(ctx, [p.object]);
  if (!o) return null;
  const frames = num(p.length, Math.min(14_400, 5 * ctx.doc.getScene().fps * num(p.times, 6)));
  return writes((frames / 2) * 9, 9, 'length', { rewritten: keysOf(ctx.doc, [o]).keys, bytes: frames * 300 });
};

const REWRITES =
  'rewrites keys the project keeps (KEYFRAME_REWRITE_BYTES each) and adds at most one or two to a curve';
const READS = 'reads the clips and tracks, changes nothing';
const TRACKS = 'rewrites the tracks of one object: at most 100 tracks of 500 strips of 500 bytes';

/** Pins are a few numbers each (and the turns of fifteen finger bones). */
const PINS = 'at most nine pins of a few hundred bytes';
const FIXES = 'a figure keeps at most 200 corrections, and 5000 settings of bones of about 150 bytes';

/** What the operators of animation clips cost (operators/memory-base.ts OperatorCosts). */
export const CLIP_COSTS: OperatorCosts = {
  estimates: {
    'action.create_from': createFrom,
    'action.add': fromData,
    'action.update': fromData,
    'action.duplicate': duplicate,
    'nla.strip_add': ownKeys,
    'nla.push_down': ownKeys,
    'nla.bake': bake,
    'anim.keyframes_edit': edit,
    'anim.keys_copy': copy,
    'anim.keys_retime': retime,
    'pose.copy': pose,
    'pose.transforms_set': setPose,
    'pose.library_save': libraryPose,
    'pose.library_apply': libraryPose,
    'mocap.import': capture,
    'mocap.retarget': retarget,
    'anim.record': take,
    'anim.reach': hands((p) => [p.actor]),
    'action.together': hands((p) => list(p.who)),
    'action.door': hands((p) => [p.actor]),
    'anim.drive': drive,
    'action.apply': acted,
    'character.stance': stance,
    'anim.jump': acted,
    'anim.ground': ground,
    'anim.follow_through': follow,
    'anim.motion': motion,
  },
  unestimated: [
    { match: 'action.remove', reason: 'only removes clips and strips' },
    { match: 'action.list', reason: READS },
    { match: 'action.describe', reason: READS },
    { match: 'action.library', reason: READS },
    { match: 'pose.library', reason: READS },
    { match: 'nla.describe', reason: READS },
    { match: 'nla.strip_update', reason: TRACKS },
    { match: 'nla.strip_move', reason: TRACKS },
    { match: 'nla.strip_split', reason: TRACKS },
    { match: 'nla.strip_remove', reason: TRACKS },
    { match: 'nla.track_add', reason: TRACKS },
    { match: 'nla.track_update', reason: TRACKS },
    { match: 'nla.track_remove', reason: TRACKS },
    { match: 'anim.pin', reason: PINS },
    { match: 'anim.pin_update', reason: PINS },
    { match: 'anim.pin_remove', reason: 'only takes pins out' },
    { match: 'anim.pin_list', reason: READS },
    { match: 'anim.fix', reason: FIXES },
    { match: 'anim.fix_update', reason: FIXES },
    { match: 'anim.fix_remove', reason: 'only takes corrections out' },
    {
      match: 'anim.fix_surface',
      reason: 'changes at most 12,000 places of a mesh in place, and 120,000 of a figure',
    },
    { match: 'anim.fix_list', reason: READS },
    { match: 'anim.tween', reason: REWRITES },
    { match: 'anim.loop', reason: REWRITES },
    { match: 'anim.overlap', reason: 'moves keys of the bones named, adds none' },
    { match: 'anim.step', reason: 'sets one number of each object' },
    { match: 'anim.noise', reason: 'adds one or two modifiers and at most one key to a channel' },
  ],
  boundedGrowth: {
    'anim.pin_update.frame': 'a frame, not a count',
    'anim.pin_remove.frame': 'a frame, not a count',
    'anim.fix.frame': 'a frame, not a count',
    'anim.fix_remove.frame': 'a frame, not a count',
    'anim.fix_surface.frame': 'a frame, not a count',
    'anim.fix_remove.bones': 'at most 200 names of what is taken out',
    'nla.strip_move.frame': 'a frame, not a count',
    'nla.strip_update.frame': 'a frame, not a count',
    'nla.strip_split.frame': 'a frame, not a count: at most three pieces',
    'nla.describe.frame': 'a frame, not a count',
    'anim.tween.frame': 'a frame, not a count',
    'anim.tween.objects': 'at most 500, one key on each curve they have',
    'anim.tween.channels': 'picks among the curves there are',
    'anim.loop.objects': 'at most 500, whose curves are rewritten',
    'anim.loop.channels': 'picks among the curves there are',
    'anim.overlap.bones': 'at most 100, whose keys are moved',
    'anim.step.objects': 'at most 500, one number each',
    'anim.step.step': 'one number stored',
    'anim.noise.objects': 'at most 500, a modifier or two on each channel',
    'anim.noise.channels': 'picks among the channels the objects have',
    'anim.interpolation_type.objects': 'at most 500, whose curves are rewritten',
    'anim.interpolation_type.channels': 'picks among the curves there are',
  },
};
