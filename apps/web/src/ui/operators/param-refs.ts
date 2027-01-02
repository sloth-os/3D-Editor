import {
  ANIMAL_CLIPS,
  DESK_PROPS,
  HUMAN_CLIPS,
  READY_OUTFITS,
  SET_KINDS,
  SET_PROPS,
  SOUND_GENERATORS,
  USUAL_OUTFIT,
  filmScenes,
  getShots,
  isOwnModel,
  listSets,
  objectsOfSet,
  oceanOf,
  readCharacterSpec,
  roleActor,
  swarmOf,
  type ObjectData,
  type SceneDoc,
} from '@3d-editor/core';
import type { JsonSchema } from '../SchemaForm';
import { takesText } from './schemas';

/*
 * Which parameters of the operators name something of the project, and what there is to choose from: a
 * shot, a sound, a bone. Operators take ids and names alike as words, so the table goes by the names
 * of the parameters, with exceptions where an operator means something of its own. Pure: the forms
 * (param-form.tsx) and their tests read it.
 */

export type RefKind =
  | 'object'
  | 'actor'
  | 'character'
  | 'outfit'
  | 'costume'
  | 'armature'
  | 'camera'
  | 'mesh'
  | 'collection'
  | 'set'
  | 'spot'
  | 'variant'
  | 'model'
  | 'setPiece'
  | 'ownThing'
  | 'effect'
  | 'water'
  | 'cloth'
  | 'swarm'
  | 'emitter'
  | 'bone'
  | 'constraint'
  | 'modifier'
  | 'vertexGroup'
  | 'shapeKey'
  | 'particleSystem'
  | 'material'
  | 'image'
  | 'font'
  | 'sound'
  | 'generator'
  | 'shot'
  | 'scene'
  | 'role'
  | 'strip'
  | 'note'
  | 'marker'
  | 'action'
  | 'clip'
  | 'nlaTrack'
  | 'nlaStrip';

export interface RefChoice {
  /** What the operator is given. */
  value: string;
  label: string;
  /** What it stands under in the list. */
  group?: string;
  /** A second line: what else is known of it. */
  hint?: string;
}

/** What is being filled in: other values of the form say which object's bones are meant. */
export interface RefContext {
  doc: SceneDoc;
  op: string;
  /** The values beside the parameter, and those of the whole form when it is in a part of it. */
  values: Record<string, unknown>;
  root?: Record<string, unknown>;
  /** What is selected, the active object first. */
  selected?: readonly string[];
}

const BY_NAME: Readonly<Record<string, RefKind>> = {
  object: 'object',
  objects: 'object',
  to_objects: 'object',
  target: 'object',
  parent: 'object',
  touches: 'object',
  not_touches: 'object',
  on: 'object',
  load: 'object',
  focus: 'object',
  floats: 'object',
  surface: 'object',
  active: 'object',
  prop: 'object',
  vehicle: 'object',
  flyer: 'object',
  anchor: 'object',
  subjects: 'object',
  exclude: 'object',
  mirror_object: 'object',
  offset_object: 'object',
  operand_object: 'object',
  bevel_object: 'object',
  instance_object: 'object',
  dof_focus_object: 'object',
  focus_object: 'object',
  pole_target: 'object',
  beside: 'object',
  subject: 'object',
  camera: 'camera',
  actor: 'actor',
  rider: 'actor',
  mount: 'actor',
  character: 'character',
  wearer: 'character',
  bone: 'bone',
  bones: 'bone',
  subtarget: 'bone',
  pole_subtarget: 'bone',
  anchor_bone: 'bone',
  collection: 'collection',
  set: 'set',
  sets: 'set',
  spot: 'spot',
  mark: 'spot',
  variant: 'variant',
  model: 'model',
  effect: 'effect',
  effects: 'effect',
  water: 'water',
  cloth: 'cloth',
  swarm: 'swarm',
  emitter: 'emitter',
  constraint: 'constraint',
  modifier: 'modifier',
  group: 'vertexGroup',
  vertex_group: 'vertexGroup',
  pin_group: 'vertexGroup',
  key: 'shapeKey',
  relative_key: 'shapeKey',
  particle_system: 'particleSystem',
  material: 'material',
  image: 'image',
  board: 'image',
  lut: 'image',
  font: 'font',
  sound: 'sound',
  generator: 'generator',
  shot: 'shot',
  shots: 'shot',
  from_shot: 'shot',
  to_shot: 'shot',
  reference_shot: 'shot',
  hits_on_cuts: 'shot',
  scene: 'scene',
  role: 'role',
  who: 'role',
  speaker: 'role',
  strip: 'strip',
  after: 'strip',
  note: 'note',
  marker: 'marker',
  markers: 'marker',
  action: 'action',
  actions: 'action',
  clip: 'clip',
  track: 'nlaTrack',
  strips: 'nlaStrip',
};

/** Parameters that mean something else than their name says elsewhere, or no reference at all. */
const BY_OPERATOR: Readonly<Record<string, RefKind | null>> = {
  'armature.bone_add.parent': 'bone',
  'armature.bone_update.parent': 'bone',
  'armature.chain_add.parent': 'bone',
  'character.outfit.name': 'outfit',
  'character.outfit.over': 'outfit',
  'character.outfit.words': 'costume',
  'collection.create.parent': 'collection',
  'film.camera_mark.on': null,
  'film.costume.wears': 'costume',
  'film.shot_split.on': null,
  'film.scene.number': 'scene',
  'film.stage.who': 'role',
  'film.role.name': 'role',
  'film.note_remove.notes': 'note',
  'nla.strip_split.strip': 'nlaStrip',
  'nla.strip_update.strip': 'nlaStrip',
  'pose.copy.object': 'armature',
  'pose.copy.to_objects': 'armature',
  'paint.vertex_color_set.object': 'mesh',
  'paint.vertex_color_stroke.object': 'mesh',
  'fx.soft_add.object': 'mesh',
  'set.dress.layer': null,
  'set.swap.what': 'setPiece',
  'set.swap.by': 'ownThing',
  'set.dress.things': 'ownThing',
  'set.strew.things': 'ownThing',
  'set.dress.words': null,
  'sound.library.group': null,
  'action.library.group': null,
  'store.add.model': null,
  'render.render_software.camera': 'camera',
  'desk.import_rideo_blocking.clip': null,
  'nla.strip_remove.strips': 'nlaStrip',
  'light_rig.shot_light.light': 'object',
};

/** Prefixes of operators whose `group` and `key` are parts of a mesh. */
const MESH_PARTS = /^object\.(vertex_group|shape_key|scatter)|^fx\.cloth/;

/**
 * What the parameter `key` of the operator `op` names, or null when it is no reference. `values` tell
 * it where one parameter says what another one means (look.set: `target` whose look `id` is).
 */
export function refKind(
  op: string,
  key: string,
  schema: JsonSchema,
  values: Record<string, unknown> = {},
): RefKind | null {
  const own = BY_OPERATOR[`${op}.${key}`];
  if (own !== undefined) return own;
  if (!takesText(schema)) return null;
  if ((op.startsWith('look.') || op === 'set.time_of_day') && key === 'id')
    return values.target === 'shot' ? 'shot' : 'scene';
  const kind = Object.hasOwn(BY_NAME, key) ? BY_NAME[key] : null;
  if ((kind === 'vertexGroup' || kind === 'shapeKey') && !MESH_PARTS.test(op)) return null;
  return kind;
}

const words = (v: unknown): string => (typeof v === 'string' ? v : '');

const TYPE_GROUPS: Readonly<Record<string, string>> = {
  CAMERA: 'Cameras',
  LIGHT: 'Lights',
  ARMATURE: 'Skeletons',
};
const GROUP_ORDER = [
  'Selected',
  'Characters',
  'Cameras',
  'Lights',
  'Effects',
  'Sets',
  'Objects',
  'Skeletons',
  'Parts of characters',
  'Parts of sets',
];

const emits = (o: ObjectData): boolean =>
  Array.isArray(o.particle_systems) &&
  o.particle_systems.some((p) => (p as { type?: string }).type === 'EMITTER');

const isActorRoot = (o: ObjectData): boolean =>
  o.type === 'ARMATURE' && o.custom_props?.[DESK_PROPS.role] === 'actor';

/** The objects a parameter may name, by what they are in a film: characters first, parts last. */
function objects(ctx: RefContext, fits: (o: ObjectData) => boolean): RefChoice[] {
  const { doc } = ctx;
  const sets = listSets(doc);
  const setOf = new Map(sets.map((x) => [x.collection, x]));
  const roots = new Set(sets.map((x) => x.root));
  const selected = new Set(ctx.selected ?? []);
  const group = (o: ObjectData): string => {
    if (selected.has(o.id)) return 'Selected';
    if (roots.has(o.id)) return 'Sets';
    if (isActorRoot(o)) return 'Characters';
    if (typeof o.custom_props?.[DESK_PROPS.actor] === 'string') return 'Parts of characters';
    if (emits(o)) return 'Effects';
    if (TYPE_GROUPS[o.type]) return TYPE_GROUPS[o.type];
    return o.collection && setOf.has(o.collection) ? 'Parts of sets' : 'Objects';
  };
  return doc
    .listObjects()
    .filter(fits)
    .map((o) => ({ value: o.id, label: o.name, group: group(o) }))
    .sort((a, b) => GROUP_ORDER.indexOf(a.group) - GROUP_ORDER.indexOf(b.group));
}

/** The object whose bones, groups or tracks are meant: a value of the form, else the active object. */
function owner(ctx: RefContext, keys: readonly string[]): ObjectData | null {
  for (const from of [ctx.values, ctx.root ?? {}])
    for (const k of keys) {
      const v = from[k];
      const ref = words(Array.isArray(v) ? v[0] : v);
      const o = ref ? ctx.doc.resolveObject(ref) : null;
      if (o) return o;
    }
  return ctx.selected?.length ? ctx.doc.getObject(ctx.selected[0]) : null;
}

const plain = (names: Iterable<string>): RefChoice[] => [...names].map((n) => ({ value: n, label: n }));
const named = (items: readonly { id: string; name: string }[]): RefChoice[] =>
  items.map((x) => ({ value: x.id, label: x.name }));

function seconds(n: number): string {
  return n >= 60
    ? `${Math.floor(n / 60)}:${String(Math.round(n % 60)).padStart(2, '0')}`
    : `${+n.toFixed(1)} s`;
}

const inWords = (items: readonly { item: string }[]): string =>
  items.map((c) => tidy(c.item).toLowerCase()).join(', ');

/** The outfits there is a word for, to be made for anybody. */
export const readyOutfits = (): RefChoice[] =>
  READY_OUTFITS.map((o) => ({ value: o.name, label: tidy(o.name) }));

/** What people can wear: their own outfits, and with `ready` those there is a word for. */
function outfits(ctx: RefContext, ready: boolean): RefChoice[] {
  const { doc } = ctx;
  const said = [ctx.values.character, ctx.values.who].flat().map(words).filter(Boolean);
  const people = (said.length ? said : (ctx.selected ?? []).slice(0, 1)).flatMap((ref) => {
    const o = doc.resolveObject(roleActor(doc, ref) ?? ref);
    return (o && readCharacterSpec(o.custom_props)) || [];
  });
  const own = new Map(people.flatMap((spec) => Object.entries(spec.outfits ?? {})));
  return [
    {
      value: USUAL_OUTFIT,
      label: 'Usual clothes',
      hint: people.length === 1 ? inWords(people[0].clothes ?? []) : undefined,
    },
    ...[...own].map(([name, o]) => ({
      value: name,
      label: name,
      group: 'Has already',
      hint: inWords(o.clothes),
    })),
    ...(ready
      ? readyOutfits()
          .filter((o) => !own.has(o.value))
          .map((o) => ({ ...o, group: 'To be made; colours and garments can be typed too' }))
      : []),
  ];
}

/** What there is to choose from for a parameter that names something of the project. */
export function refChoices(kind: RefKind, key: string, ctx: RefContext): RefChoice[] {
  const { doc } = ctx;
  switch (kind) {
    case 'object':
      return objects(ctx, () => true);
    case 'actor':
      return objects(ctx, isActorRoot).map((c) => ({ ...c, group: undefined }));
    case 'character':
      return objects(ctx, isActorRoot).map((c) => ({ ...c, group: undefined }));
    case 'outfit':
      return outfits(ctx, false);
    case 'costume':
      return outfits(ctx, true);
    case 'armature':
      return objects(ctx, (o) => o.type === 'ARMATURE');
    case 'camera':
      return named(doc.listObjects().filter((o) => o.type === 'CAMERA'));
    case 'mesh':
      return objects(ctx, (o) => o.type === 'MESH');
    case 'effect':
      return named(doc.listObjects().filter(emits));
    case 'water':
      return named(doc.listObjects().filter((o) => !!oceanOf(o)));
    case 'cloth':
      return named(doc.listObjects().filter((o) => o.modifiers?.some((m) => m.type === 'CLOTH')));
    case 'swarm':
      return named(doc.listObjects().filter((o) => !!swarmOf(o)));
    case 'emitter': {
      const o = owner(ctx, ['object', 'effect']);
      return plain((o?.particle_systems ?? []).filter((p) => p?.name).map((p) => p.name));
    }
    case 'collection':
      return named(doc.listCollections());
    case 'set': {
      const sets = listSets(doc);
      const known = new Set(sets.map((x) => x.collection));
      const more = doc.getFilm().sets.filter((id) => !known.has(id) && doc.getCollection(id));
      return [
        ...sets.map((x) => ({ value: x.collection, label: x.name })),
        ...more.map((id) => ({ value: id, label: doc.getCollection(id)!.name })),
      ];
    }
    case 'spot': {
      const scene = words(ctx.values.scene ?? ctx.root?.scene) || String(ctx.root?.scene ?? '');
      const ref = words(ctx.values.set ?? ctx.root?.set) || (doc.getFilm().scenes[scene]?.set ?? '');
      const all = listSets(doc);
      const meant = all.filter((x) => [x.collection, x.root, x.name].includes(ref));
      const sets = meant.length ? meant : all;
      return sets.flatMap((x) =>
        x.spots
          .filter((p) => p.kind === 'mark')
          .map((p) => ({ value: p.name, label: p.name, group: sets.length > 1 ? x.name : undefined })),
      );
    }
    case 'variant': {
      const set = listSets(doc).find((x) => [x.collection, x.root, x.name].includes(words(ctx.values.set)));
      const kind = SET_KINDS[words(ctx.values.kind) || (set?.info.kind ?? '')];
      return Object.entries(kind?.variants ?? {}).map(([id, v]) => ({
        value: id,
        label: tidy(id),
        hint: v.note,
      }));
    }
    case 'model':
      return [...SET_PROPS.values()].map((d) => ({ value: d.id, label: d.name, group: tidy(d.category) }));
    case 'setPiece': {
      const set = listSets(doc).find((x) => [x.collection, x.root, x.name].includes(words(ctx.values.set)));
      const pieces = set
        ? objectsOfSet(doc, set.root).filter((o) => o.type === 'MESH' && o.id !== set.root)
        : [];
      return [
        ...pieces.map((o) => ({ value: o.id, label: o.name, group: 'This one piece' })),
        ...refChoices('model', key, ctx).map((c) => ({ ...c, group: `Every · ${c.group}` })),
      ];
    }
    case 'ownThing': {
      const sets = new Set(listSets(doc).map((x) => x.collection));
      const things = doc
        .listObjects()
        .filter((o) => o.type === 'MESH' || o.type === 'EMPTY' || o.type === 'CURVE' || o.type === 'FONT')
        .filter((o) => !o.parent && !(o.collection && sets.has(o.collection)) && !isOwnModel(o));
      const ids = new Set(things.map((o) => o.id));
      const used = new Set(things.map((o) => o.collection));
      return [
        ...objects(ctx, (o) => ids.has(o.id)),
        ...doc
          .listCollections()
          .filter((c) => c.parent && used.has(c.id))
          .map((c) => ({ value: c.id, label: c.name, group: 'Collections' })),
        // what is strewn may be of the catalogue as well
        ...(key === 'things' ? refChoices('model', key, ctx) : []),
      ];
    }
    case 'bone': {
      const of: Record<string, string[]> = {
        subtarget: ['target', 'object'],
        pole_subtarget: ['pole_target', 'object'],
        anchor_bone: ['anchor'],
      };
      const o = owner(ctx, of[key] ?? ['object', 'actor', 'character', 'objects']);
      const arm = o?.type === 'ARMATURE' && o.data ? doc.getArmature(o.data) : null;
      return plain((arm?.bones ?? []).map((b) => b.name));
    }
    case 'constraint': {
      const o = owner(ctx, ['object']);
      const bone = words(ctx.values.bone);
      const list = bone ? o?.pose?.bones?.[bone]?.constraints : o?.constraints;
      return named(list ?? []);
    }
    case 'modifier':
      return named(owner(ctx, ['object'])?.modifiers ?? []);
    case 'particleSystem':
      return named(owner(ctx, ['object'])?.particle_systems ?? []);
    case 'vertexGroup':
    case 'shapeKey': {
      const o = owner(ctx, ['object']);
      if (o?.type !== 'MESH' || !o.data) return [];
      return plain(
        (kind === 'shapeKey' ? doc.getShapeKeys(o.data) : doc.getVertexGroups(o.data)).map((x) => x.name),
      );
    }
    case 'material':
      return named(doc.listMaterials());
    case 'image':
      return doc.listImages().map((x) => ({
        value: x.id,
        label: x.name,
        hint: x.width ? `${x.width} × ${x.height}` : undefined,
      }));
    case 'font':
      return named(doc.listFonts());
    case 'sound':
      return doc.listSounds().map((x) => ({ value: x.id, label: x.name, hint: seconds(x.duration) }));
    case 'generator':
      return SOUND_GENERATORS.map((g) => ({ value: g.id, label: g.label, group: g.group, hint: g.about }));
    case 'shot':
      return getShots(doc).map((x, i) => ({ value: x.id, label: `${i + 1} · ${x.name}` }));
    case 'scene':
      return filmScenes(doc).map((x) => ({
        value: x.number,
        label: `${x.number} · ${x.place}${x.time ? `, ${x.time.toLowerCase()}` : ''}`,
      }));
    case 'role': {
      const cast = doc.getFilm().cast.map((r) => r.name);
      return plain(new Set([...cast, ...filmScenes(doc).flatMap((x) => x.characters)]));
    }
    case 'strip':
      return doc.listStrips().map((x) => ({ value: x.id, label: x.name, group: tidy(x.type) }));
    case 'note': {
      const ref = words(ctx.values.shot);
      const shots = getShots(doc).filter((x) => !ref || x.id === ref || x.name === ref);
      return shots.flatMap((x) =>
        doc.getShotFilm(x.id).notes.map((n) => ({
          value: n.id,
          label: n.text.length > 60 ? `${n.text.slice(0, 57)}…` : n.text || '(drawing)',
          group: x.name,
        })),
      );
    }
    case 'marker':
      return doc
        .listMarkers()
        .map((x) => ({ value: x.id, label: `${x.name || 'Marker'} · frame ${x.frame}` }));
    case 'action':
      return named(doc.listActions());
    case 'clip':
      return [
        ...HUMAN_CLIPS.map((c) => ({ value: c.id, label: tidy(c.id), group: tidy(c.group), hint: c.about })),
        ...ANIMAL_CLIPS.map((c) => ({ value: c.id, label: tidy(c.id), group: 'Animals', hint: c.about })),
      ];
    case 'nlaTrack':
      return plain((owner(ctx, ['object'])?.nla_tracks ?? []).map((t) => t.name));
    case 'nlaStrip':
      return (owner(ctx, ['object'])?.nla_tracks ?? []).flatMap((t) =>
        t.strips.map((x) => ({ value: x.id, label: x.name, group: t.name })),
      );
  }
}

/** 'VILLAGE_STREET' or 'sit_down' as words. */
export function tidy(id: string): string {
  return id
    .toLowerCase()
    .replace(/_/g, ' ')
    .replace(/^\p{L}/u, (c) => c.toUpperCase());
}

/** Kinds whose parameters the selection of the viewport can fill in. */
export const FROM_SELECTION: ReadonlySet<RefKind> = new Set([
  'object',
  'actor',
  'character',
  'armature',
  'camera',
  'mesh',
  'effect',
  'water',
  'cloth',
  'swarm',
]);
