import type { SceneDoc } from '../doc/scene-doc';
import type {
  ActionChannel,
  ActionData,
  AnimTargetType,
  DatablockKind,
  FCurve,
  ObjectData,
} from '../doc/types';
import { formatDataPath, poseBoneOfPath } from '../armature/edit';
import { dataAnimType } from '../anim/nla';
import { getPathValue, parseDataPath } from '../anim/path';
import { OperatorError } from '../operators/context';

/*
 * Choosing channels by name (docs/film-animation.md, "Choosing channels"): the words, bone names and
 * data paths of a `channels` list, looked up in an object with its data or in a clip.
 */

/** A channel as clips name it: on the object that plays them, or on its data. */
export type ChannelRef = Pick<ActionChannel, 'target' | 'path' | 'index'>;

/** Where channel names are looked up. */
export interface ChannelOwner {
  /** What messages call it: "'Anna'", "the clip 'wave'". */
  label: string;
  bones: readonly string[];
  /** Whether a data path leads to something there. */
  has(target: ChannelRef['target'], path: string): boolean;
}

export type ChannelPicker = (c: ChannelRef) => boolean;

const normalized = new Map<string, string>();

/** A data path written the way the program writes it (names in double quotes), as given when it is none. */
export function normalPath(path: string): string {
  let n = normalized.get(path);
  if (n === undefined) {
    try {
      n = formatDataPath(parseDataPath(path));
    } catch {
      n = path;
    }
    if (normalized.size > 5000) normalized.clear();
    normalized.set(path, n);
  }
  return n;
}

/** Name of a channel, as `channels` lists take it: `location:2`, `data.energy`. */
export function channelName(c: ChannelRef): string {
  return `${c.target === 'DATA' ? 'data.' : ''}${normalPath(c.path)}:${c.index}`;
}

/** The kinds of data clips animate, and the collection of the document each is stored in. */
const DATA_KINDS = {
  mesh: 'meshes',
  curve: 'curves',
  light: 'lights',
  camera: 'cameras',
} as const satisfies Partial<Record<AnimTargetType, DatablockKind>>;

/** The data of an object that clips animate: its F-curve target type, collection and id; null without. */
export function clipData(
  o: Pick<ObjectData, 'type' | 'data'>,
): { type: keyof typeof DATA_KINDS; kind: DatablockKind; id: string } | null {
  const type = o.data ? dataAnimType(o.type) : null;
  if (!type || !o.data || !(type in DATA_KINDS)) return null;
  const known = type as keyof typeof DATA_KINDS;
  return { type: known, kind: DATA_KINDS[known], id: o.data };
}

/** The fields of an object's data that clips animate (a mesh's shape keys, a light, a camera, a curve). */
export function clipDataBlock(doc: SceneDoc, o: ObjectData): Record<string, unknown> | null {
  const d = clipData(o);
  if (!d) return null;
  if (d.type === 'mesh') return doc.has('meshes', d.id) ? { shape_keys: doc.getShapeKeys(d.id) } : null;
  return doc.getBlock(d.kind, d.id);
}

const resolves = (block: unknown, path: string): boolean => {
  try {
    return getPathValue(block, path) !== undefined;
  } catch {
    return false;
  }
};

export function objectChannels(doc: SceneDoc, o: ObjectData): ChannelOwner {
  let data: Record<string, unknown> | null | undefined;
  return {
    label: `'${o.name}'`,
    bones: o.type === 'ARMATURE' ? Object.keys(o.pose?.bones ?? {}) : [],
    has: (target, path) =>
      target === 'OBJECT'
        ? resolves(o, path)
        : resolves(data === undefined ? (data = clipDataBlock(doc, o)) : data, path),
  };
}

export function actionChannels(a: Pick<ActionData, 'name' | 'channels'>): ChannelOwner {
  const bones = new Set<string>();
  for (const c of a.channels) {
    const b = poseBoneOfPath(c.path);
    if (b) bones.add(b);
  }
  return {
    label: `the clip '${a.name}'`,
    bones: [...bones],
    has: (target, path) => a.channels.some((c) => c.target === target && within(normalPath(c.path), path)),
  };
}

/** Whether `path` is `entry`, or lies in what it names (`pose.bones["head"]`, `modifiers["Wave"]`). */
const within = (path: string, entry: string) =>
  path === entry || (path.startsWith(entry) && (path[entry.length] === '.' || path[entry.length] === '['));

const TRANSFORM: readonly string[] = ['location', 'rotation_euler', 'scale'];

/** Words of a `channels` list and what they stand for. */
const WORDS: Record<string, ChannelPicker> = {
  all: () => true,
  transform: (c) => c.target === 'OBJECT' && TRANSFORM.includes(c.path),
  pose: (c) => c.target === 'OBJECT' && c.path.startsWith('pose.'),
  props: (c) => c.target === 'OBJECT' && c.path.startsWith('custom_props['),
  data: (c) => c.target === 'DATA',
};

/** For descriptions of `channels` parameters. */
export const CHANNELS_HELP =
  "Which channels, any of: 'transform' (the object's own location, rotation and scale), 'pose' (all bones), " +
  "a bone's name (its location, rotation and scale), 'props' (custom properties, a character's face), 'data' " +
  "(its light, camera, curve or shape keys), 'all', or a data path such as 'location', 'rotation_euler', " +
  "'modifiers[\"Wave\"].height', 'pose.bones[\"head\"].rotation_euler'; ':2' after a path takes index 2 alone";

const some = (names: readonly string[], n = 40) =>
  names.length > n ? `${names.slice(0, n).join(', ')} and ${names.length - n} more` : names.join(', ');

function pickOne(entry: string, owner: ChannelOwner): ChannelPicker {
  const word = Object.hasOwn(WORDS, entry) ? WORDS[entry] : undefined;
  if (word) return word;
  if (owner.bones.includes(entry)) return (c) => c.target === 'OBJECT' && poseBoneOfPath(c.path) === entry;
  const m = /^(.*?):(\d+)$/.exec(entry);
  const index = m ? Number(m[2]) : -1;
  const named = m ? m[1] : entry;
  if (m && owner.bones.includes(named))
    throw new OperatorError(
      `'${entry}': a bone has several properties; name one, as 'pose.bones[${JSON.stringify(named)}].rotation_euler:${index}'`,
      'INVALID_PARAMS',
    );
  const onData = named.startsWith('data.');
  const path = normalPath(onData ? named.slice(5) : named);
  const target =
    !onData && owner.has('OBJECT', path) ? 'OBJECT' : owner.has('DATA', path) ? 'DATA' : undefined;
  if (!target)
    throw new OperatorError(
      `No channel '${entry}' on ${owner.label}. Give 'transform', 'pose', 'props', 'data', a data path ` +
        `such as 'location' or 'rotation_euler:2'` +
        (owner.bones.length ? `, or a bone: ${some(owner.bones)}` : ''),
      'INVALID_PARAMS',
    );
  return (c) => c.target === target && (index < 0 || c.index === index) && within(normalPath(c.path), path);
}

/**
 * Whether a channel is among those a `channels` list names; refuses (INVALID_PARAMS) an entry that fits
 * nothing. Without a list: the channels of `fallback`.
 */
export function pickChannels(
  entries: readonly string[] | undefined,
  owner: ChannelOwner,
  fallback: readonly string[] = ['all'],
): ChannelPicker {
  const picks = (entries?.length ? entries : fallback).map((e) => pickOne(e.trim(), owner));
  return (c) => picks.some((p) => p(c));
}

/** One of an object's own curves, as the channel it animates. */
export interface ObjectCurve extends ChannelRef {
  fc: FCurve;
}

/** The F-curves of an object and of its data, as channels. */
export function objectCurves(doc: SceneDoc, o: ObjectData): ObjectCurve[] {
  const out: ObjectCurve[] = [];
  for (const fc of doc.listFCurves(o.id))
    if (fc.target_type === 'object') out.push({ target: 'OBJECT', path: fc.path, index: fc.index, fc });
  const d = clipData(o);
  if (d)
    for (const fc of doc.listFCurves(d.id))
      if (fc.target_type === d.type) out.push({ target: 'DATA', path: fc.path, index: fc.index, fc });
  return out;
}

/** The F-curve target of a channel of an object, null for a channel of data it does not have. */
export function curveTarget(
  o: ObjectData,
  c: ChannelRef,
): Pick<FCurve, 'target_type' | 'target_id' | 'path' | 'index'> | null {
  if (c.target === 'OBJECT') return { target_type: 'object', target_id: o.id, path: c.path, index: c.index };
  const d = clipData(o);
  return d && { target_type: d.type, target_id: d.id, path: c.path, index: c.index };
}

/** A short list of channels for messages: bones by name, other channels by path. */
export function listChannels(channels: Iterable<ChannelRef>, most = 8): string {
  const names = new Set<string>();
  for (const c of channels)
    names.add(poseBoneOfPath(c.path) ?? `${c.target === 'DATA' ? 'data.' : ''}${c.path}`);
  return some([...names], most);
}
