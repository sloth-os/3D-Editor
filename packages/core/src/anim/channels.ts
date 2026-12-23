import type { AnimTargetType, BoneData, DriverData, FCurve, ObjectData, ObjectType } from '../doc/types';
import { fcurveKey, type SceneDoc } from '../doc/scene-doc';
import { dataAnimType } from './nla';
import { getPathValue, parseDataPath, type PathSegment } from './path';
import { ANIMATABLE } from './properties';

/*
 * What is animated on objects, as the rows of a time editor (the Dope Sheet, a graph editor) and any
 * list of channels show it: per object a tree of groups (its transform, each bone, its data, its
 * materials …) with the channels in them, each with its F-curve, its driver and a name a person reads.
 *
 * The curves and drivers are the document's own values, never copied: a film holds hundreds of
 * thousands of keyframes, and an editor asks again after every change. Treat them as read-only.
 */

export type ChannelGroupKind =
  | 'object'
  | 'world'
  | 'scene'
  | 'transform'
  | 'bone'
  | 'properties'
  | 'modifier'
  | 'constraint'
  | 'particles'
  | 'force_field'
  | 'shape_keys'
  | 'light'
  | 'camera'
  | 'curve'
  | 'material';

/** One animated number of a datablock. */
export interface AnimChannel {
  /** `<type>:<id>:<path>:<index>` (fcurveKey): the key of its curve and of its driver. */
  key: string;
  target_type: AnimTargetType;
  target_id: string;
  path: string;
  index: number;
  /** Its name within its group: 'Location X', 'Smile', 'Focal Length'. */
  label: string;
  curve: Readonly<FCurve> | null;
  /** The driver that sets it, whatever its curve says; a muted one does nothing. */
  driver: Readonly<DriverData> | null;
}

/** Channels that belong together, in the order they are listed. */
export interface ChannelGroup {
  /** Names the group for as long as what it stands for exists: 'object:<id>/bone:Hand.L'. */
  id: string;
  kind: ChannelGroupKind;
  label: string;
  /** The datablock its channels are on (for an object: the object). */
  target_type: AnimTargetType;
  target_id: string;
  channels: AnimChannel[];
  groups: ChannelGroup[];
}

/** What a channel is keyed by in the index: its target, `<type>:<id>`. */
type ChannelIndex = Map<string, Map<string, { curve: FCurve | null; driver: DriverData | null }>>;

/** The document's curves with keys and its drivers, by target and channel. */
function channelIndex(doc: SceneDoc): ChannelIndex {
  const out: ChannelIndex = new Map();
  const entry = (c: Pick<FCurve, 'target_type' | 'target_id' | 'path' | 'index'>) => {
    const target = `${c.target_type}:${c.target_id}`;
    let channels = out.get(target);
    if (!channels) out.set(target, (channels = new Map()));
    const key = fcurveKey(c);
    let e = channels.get(key);
    if (!e) channels.set(key, (e = { curve: null, driver: null }));
    return e;
  };
  for (const fc of doc.map('fcurves').values() as IterableIterator<FCurve>)
    if (fc.keyframes.length) entry(fc).curve = fc;
  for (const d of doc.map('drivers').values() as IterableIterator<DriverData>) entry(d).driver = d;
  return out;
}

// ------------------------------------------------------------------ names

/** Properties whose names are not what a person calls them. */
const NAMES: Readonly<Record<string, string>> = {
  rotation_euler: 'Rotation',
  hide_viewport: 'Hidden',
  hide_render: 'Hidden in Renders',
  energy: 'Power',
  shadow_soft_size: 'Radius',
  spot_blend: 'Spot Softness',
  lens: 'Focal Length',
  ortho_scale: 'Orthographic Scale',
  dof_focus_distance: 'Focus Distance',
  dof_aperture_fstop: 'F-Stop',
  ior: 'IOR',
  co: 'Point',
  eval_time: 'Evaluation Time',
};

/** 'mist_density' → 'Mist Density'. */
function words(name: string): string {
  return (
    NAMES[name] ??
    name
      .split('_')
      .filter(Boolean)
      .map((w) => w[0].toUpperCase() + w.slice(1))
      .join(' ')
  );
}

const XYZ = ['X', 'Y', 'Z', 'W'];
const RGB = ['R', 'G', 'B', 'A'];
/** Vectors of nested paths (pose bones, spline points); the others' lengths are in ANIMATABLE. */
const NESTED_VECTORS: ReadonlySet<string> = new Set([
  'location',
  'rotation_euler',
  'scale',
  'co',
  'handle_left',
  'handle_right',
]);

const segmentText = (s: PathSegment | undefined): string =>
  !s ? '' : s.kind === 'prop' ? s.name : s.kind === 'key' ? s.key : String(s.index + 1);

/** The segments of a stored path; none for one that does not parse (it is shown as it is). */
function segmentsOf(path: string): PathSegment[] {
  try {
    return parseDataPath(path);
  } catch {
    return [];
  }
}

/**
 * The name of a channel within its group; `value` reads the property when the path alone does not say
 * whether it is a vector (a modifier's or constraint's parameter).
 */
function channelLabel(
  type: AnimTargetType,
  path: string,
  index: number,
  segs: readonly PathSegment[],
  value: () => unknown,
): string {
  const root = segmentText(segs[0]);
  const last = segmentText(segs[segs.length - 1]);
  if (!segs.length) return index ? `${path} ${index + 1}` : path;
  if (type === 'mesh' && root === 'shape_keys') return segmentText(segs[1]);
  if (root === 'custom_props') return segmentText(segs[1]);
  let name = words(last);
  // a constraint of a bone: the bone's group holds it, so the constraint is named
  if (root === 'pose' && segmentText(segs[3]) === 'constraints') name = `${segmentText(segs[4])}: ${name}`;
  if (type === 'material' && root === 'textures') name = `${words(segmentText(segs[1]))} Texture: ${name}`;
  if (type === 'curve' && root === 'splines')
    name = `Spline ${segmentText(segs[1])} Point ${segmentText(segs[3])}${last === 'co' ? '' : `: ${name}`}`;
  const length = ANIMATABLE[type]?.[path];
  const vector =
    index > 0 ||
    (length !== undefined
      ? length > 1
      : (root === 'pose' || root === 'splines') && segmentText(segs[3]) !== 'constraints'
        ? NESTED_VECTORS.has(last)
        : Array.isArray(value()));
  if (!vector) return name;
  return `${name} ${(/color/.test(last) ? RGB : XYZ)[index] ?? index + 1}`;
}

// ------------------------------------------------------------------ order

/** Where a property stands among those of its group; those not listed follow, in their own order. */
const ORDER = [
  'location',
  'rotation_euler',
  'scale',
  'color',
  'base_color',
  'energy',
  'lens',
  'hide_viewport',
  'hide_render',
];
const rank = (name: string): number => {
  const i = ORDER.indexOf(name);
  return i < 0 ? ORDER.length : i;
};

const byName = (a: string, b: string) => a.localeCompare(b, 'en', { numeric: true });

function sortChannels(list: AnimChannel[]): AnimChannel[] {
  // the datablock's own properties and those of a pose bone; a texture's `scale` is not a scale
  const property = (c: AnimChannel) => {
    const segs = segmentsOf(c.path);
    return segs.length === 1 || segmentText(segs[0]) === 'pose' ? segmentText(segs.at(-1)) : '';
  };
  const place = new Map(list.map((c) => [c, rank(property(c))]));
  return list.sort((a, b) => place.get(a)! - place.get(b)! || byName(a.path, b.path) || a.index - b.index);
}

/** The kinds of groups of an object's own channels, in the order they are listed. */
const PARTS = [
  'transform',
  'bone',
  'properties',
  'modifier',
  'constraint',
  'particles',
  'force_field',
] as const satisfies readonly ChannelGroupKind[];
type Part = (typeof PARTS)[number];

const PART_ROOTS: Readonly<Record<string, Part>> = {
  pose: 'bone',
  custom_props: 'properties',
  modifiers: 'modifier',
  constraints: 'constraint',
  particle_systems: 'particles',
  force_field: 'force_field',
};
const PART_LABELS: Partial<Record<Part, string>> = {
  transform: 'Transform',
  properties: 'Properties',
  force_field: 'Force Field',
};

// ------------------------------------------------------------------ the tree

type StoredBlock = { get(key: string): unknown } | undefined;

/** The channels of one datablock, named and sorted. */
function channelsOn(
  index: ChannelIndex,
  type: AnimTargetType,
  id: string,
  block: () => Record<string, unknown> | null,
): AnimChannel[] {
  const found = index.get(`${type}:${id}`);
  if (!found) return [];
  const out: AnimChannel[] = [];
  for (const [key, { curve, driver }] of found) {
    const { path, index: i } = (curve ?? driver)!;
    const segs = segmentsOf(path);
    const value = () => {
      const b = block();
      try {
        return b ? getPathValue(b, path) : undefined;
      } catch {
        return undefined;
      }
    };
    const label = channelLabel(type, path, i, segs, value);
    out.push({ key, target_type: type, target_id: id, path, index: i, label, curve, driver });
  }
  return sortChannels(out);
}

/** The groups of the channels on the object itself. */
function objectParts(doc: SceneDoc, index: ChannelIndex, id: string, data: string | null): ChannelGroup[] {
  let read: ObjectData | null | undefined;
  const channels = channelsOn(
    index,
    'object',
    id,
    () => (read === undefined ? (read = doc.getObject(id)) : read) as Record<string, unknown> | null,
  );
  if (!channels.length) return [];
  const groups = new Map<string, ChannelGroup & { part: Part; name: string }>();
  for (const c of channels) {
    const segs = segmentsOf(c.path);
    const part = PART_ROOTS[segmentText(segs[0])] ?? 'transform';
    // a bone, a modifier, a constraint, a particle system: one group for each, by its name
    const name = part === 'bone' ? segmentText(segs[2]) : PART_LABELS[part] ? '' : segmentText(segs[1]);
    const gid = `object:${id}/${part}${name ? `:${name}` : ''}`;
    let g = groups.get(gid);
    if (!g)
      groups.set(
        gid,
        (g = {
          id: gid,
          kind: part,
          part,
          name,
          label: PART_LABELS[part] ?? name,
          target_type: 'object',
          target_id: id,
          channels: [],
          groups: [],
        }),
      );
    g.channels.push(c);
  }
  // bones as the armature lists them (parents before children), those it no longer has at the end
  const bones = data ? ((doc.map('armatures').get(data) as StoredBlock)?.get('bones') as BoneData[]) : null;
  const place = new Map((Array.isArray(bones) ? bones : []).map((b, i) => [b.name, i]));
  return [...groups.values()]
    .sort(
      (a, b) =>
        PARTS.indexOf(a.part) - PARTS.indexOf(b.part) ||
        (a.part === 'bone' ? (place.get(a.name) ?? Infinity) - (place.get(b.name) ?? Infinity) || 0 : 0) ||
        byName(a.name, b.name),
    )
    .map(({ part: _part, name: _name, ...g }) => g);
}

/** The group an object's data stands in, by the type its channels are on (dataAnimType). */
const DATA_GROUPS: Partial<Record<AnimTargetType, { kind: ChannelGroupKind; label: string }>> = {
  mesh: { kind: 'shape_keys', label: 'Shape Keys' },
  light: { kind: 'light', label: 'Light' },
  camera: { kind: 'camera', label: 'Camera' },
  curve: { kind: 'curve', label: 'Curve' },
};

/**
 * What is animated on the objects `ids`, in their order: per object a group with its transform, bones,
 * modifiers …, then its data (shape keys, light, camera, curve) and its materials. The ids 'world' and
 * 'scene' stand for the scene's settings of that name. Objects without animation are left out.
 *
 * Data and materials that several objects share are listed under each of them (the same channels, by
 * their `key`).
 */
export function channelsOf(doc: SceneDoc, ids: readonly string[]): ChannelGroup[] {
  const index = channelIndex(doc);
  const out: ChannelGroup[] = [];
  if (!index.size) return out;
  for (const id of ids) {
    if (id === 'world' || id === 'scene') {
      const block = () =>
        (id === 'world' ? doc.getWorld() : doc.getScene()) as unknown as Record<string, unknown>;
      const channels = channelsOn(index, id, id, block);
      if (channels.length)
        out.push({
          id,
          kind: id,
          label: words(id),
          target_type: id,
          target_id: id,
          channels,
          groups: [],
        });
      continue;
    }
    const o = doc.map('objects').get(id) as StoredBlock;
    if (!o) continue;
    const type = o.get('type') as ObjectType;
    const data = (o.get('data') as string | null) ?? null;
    const groups = objectParts(doc, index, id, data);
    const dataType = data ? dataAnimType(type) : null;
    const of = dataType && DATA_GROUPS[dataType];
    if (data && dataType && of) {
      const channels = channelsOn(index, dataType, data, () => null);
      if (channels.length)
        groups.push({
          id: `object:${id}/data`,
          kind: of.kind,
          label: type === 'FONT' ? 'Text' : of.label,
          target_type: dataType,
          target_id: data,
          channels,
          groups: [],
        });
    }
    const slots = (o.get('material_slots') as (string | null)[] | undefined) ?? [];
    for (const m of new Set(slots)) {
      const channels = m ? channelsOn(index, 'material', m, () => null) : [];
      if (!m || !channels.length) continue;
      groups.push({
        id: `object:${id}/material:${m}`,
        kind: 'material',
        label: String((doc.map('materials').get(m) as StoredBlock)?.get('name') ?? 'Material'),
        target_type: 'material',
        target_id: m,
        channels,
        groups: [],
      });
    }
    if (groups.length)
      out.push({
        id: `object:${id}`,
        kind: 'object',
        label: String(o.get('name') ?? ''),
        target_type: 'object',
        target_id: id,
        channels: [],
        groups,
      });
  }
  return out;
}

/** Every channel of the groups and the groups in them, in order (a shared one as often as it is listed). */
export function channelsIn(groups: readonly ChannelGroup[]): AnimChannel[] {
  const out: AnimChannel[] = [];
  const add = (g: ChannelGroup) => {
    for (const c of g.channels) out.push(c);
    g.groups.forEach(add);
  };
  groups.forEach(add);
  return out;
}
