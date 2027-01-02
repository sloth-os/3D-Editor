import type { ArmatureData, ConstraintData, MaterialData, ObjectData, PoseBone } from '../doc/types';
import { renameBones, renamePoseBonePath } from '../armature/edit';
import { fcurveKey, type SceneDoc } from '../doc/scene-doc';
import type { Vec3 } from '../math/types';
import { OperatorError } from '../operators/context';
import { evaluateFrames } from '../desk/characters/layers';
import { writePoseKeys } from '../desk/characters/actor';
import { replaceLook } from '../desk/characters/figure';
import { refreshAttached } from '../desk/characters';
import { holdsFinger, renewHolds } from '../desk/characters/attach';
import { isHumanoidKind, posedBones, requirePose } from '../desk/characters/kinds';
import {
  SIDES,
  boneData,
  hexToLinear,
  requireActor,
  type ActorMeta,
  type Side,
} from '../desk/characters/rig';
import type { HumanoidKind } from '../desk/characters/mannequin';
import { DESK_PROPS, FILM_CHARACTER_PROP } from '../desk/props';
import { getShots } from '../desk/shots';
import { cloneJson } from '../util/json';
import { refreshTears } from './tear-ways';
import { characterBlueprint, filmShape } from './blueprint';
import type { CharacterMeshes } from './build';
import { asMade, groupsOn, sameMade, withHandWork, type StoredPart } from './by-hand';
import { refreshFace } from './face-curves';
import { handRotations, type HandShape } from './hand-shape';
import { CHARACTER_PART_PROP, characterParts } from './parts';
import { FOLLOW_PROP } from '../clips/follow';
import { bareNow } from '../clips/surfaces';
import { skirtHang } from './chains';
import type { BodyShape } from './shape';
import { strandLook } from './strand-pictures';
import { LID_FOLLOWS } from './face-skin';
import { readModelRecord, writeModelRecord } from './model-record';
import { feetSlide, refitHips, refitSurfaces, travels } from './refit';
import type { CharacterSkeleton } from './skeleton';
import { bonesFrom, looksFrom, partsFrom } from './carry';
import { boneOutfit, wardrobeMeshes, type WardrobeMeshes } from './wardrobe';
import { rewear, whereWorn } from './wears';
import {
  figureHidden,
  outfitsOf,
  PUT_AWAY,
  shownOutfit,
  USUAL_OUTFIT,
  WORN_PROP,
  wornParts,
  wornWith,
} from './worn';
import {
  CLOTHES_SLOT,
  checkCharacterSpec,
  mergeCharacterSpec,
  readCharacterSpec,
  resolveCharacter,
  sameLegs,
  writeCharacterSpec,
  type CharacterDesign,
  type CharacterSpec,
  type ClothesSlot,
  type HairLook,
} from './spec';

/*
 * Film characters in a document: an actor of the desk (its armature object with the desk's bones and
 * properties) whose parts are skinned meshes made from a spec. Making one, putting one on an actor
 * that is there already, changing one: the armature object stays, and with it its keys, what it holds
 * and the shots that name it.
 */

export { CHARACTER_PART_PROP, characterParts };

/** What a character is made of in the document. */
export interface CharacterObjects {
  /** The armature object: the character. */
  character: string;
  name: string;
  parts: { part: string; id: string; vertices: number }[];
}

const DEG = Math.PI / 180;

/** The constraint of a helper bone: half of the turn of the bone it follows. */
const halfTurn = (actor: string, follows: string): ConstraintData => ({
  id: 'half_turn',
  name: 'Half Turn',
  type: 'COPY_ROTATION',
  target: actor,
  subtarget: follows,
  influence: 0.5,
  mute: false,
  show_expanded: true,
  params: { target_space: 'POSE', owner_space: 'POSE' },
});

/** A lid's constraint: it goes along when the eye (or what turns the eye to its target) looks up or down. */
const lidFollows = (actor: string, bone: 'gaze' | 'eye', side: Side, influence: number): ConstraintData => ({
  id: `follow_${bone}`,
  name: bone === 'gaze' ? 'Follow Gaze' : 'Follow Eye',
  type: 'COPY_ROTATION',
  target: actor,
  subtarget: `${bone}.${side}`,
  influence,
  mute: false,
  show_expanded: false,
  params: {
    use_y: false,
    use_z: false,
    mix_mode: 'ADD',
    target_space: 'LOCAL',
    owner_space: 'LOCAL',
  },
});

/** A skirt's constraint: when the thigh goes up it gives a part of the turn back (or, below 0, goes further). */
const skirtHangs = (actor: string, thigh: string, influence: number): ConstraintData => ({
  id: 'hang',
  name: 'Hang',
  type: 'COPY_ROTATION',
  target: actor,
  subtarget: thigh,
  influence: Math.abs(influence),
  mute: false,
  show_expanded: false,
  params: {
    use_y: false,
    use_z: false,
    invert_x: influence > 0,
    mix_mode: 'ADD',
    target_space: 'LOCAL',
    owner_space: 'LOCAL',
  },
});

function helperPoses(actor: string, sk: CharacterSkeleton): Record<string, PoseBone> {
  const lids = SIDES.flatMap((S) =>
    (['upper', 'lower'] as const).map((l): [string, PoseBone] => [
      `lid_${l}.${S}`,
      {
        location: [0, 0, 0],
        rotation_euler: [0, 0, 0],
        scale: [1, 1, 1],
        constraints: [
          lidFollows(actor, 'gaze', S, LID_FOLLOWS[l]),
          lidFollows(actor, 'eye', S, LID_FOLLOWS[l]),
        ],
      },
    ]),
  );
  const helpers = Object.fromEntries(
    sk.helpers.map((x) => [
      x.name,
      {
        location: [0, 0, 0],
        rotation_euler: [0, 0, 0],
        scale: [1, 1, 1],
        constraints: [halfTurn(actor, x.follows)],
      } as PoseBone,
    ]),
  );
  /** The outfits whose skirt reaches past the knee. */
  const longSkirts = new Set(
    sk.extra.flatMap((b) =>
      /^coat_back\.2/.test(b.name) && b.tail[2] < sk.marks.kneeZ ? [boneOutfit(b.name)] : [],
    ),
  );
  // bones without a pose of their own could not be keyed
  const rest = sk.extra.map((b): [string, PoseBone] => {
    const hang = skirtHang(b.name, longSkirts.has(boneOutfit(b.name)));
    return [
      b.name,
      {
        location: [0, 0, 0],
        rotation_euler: [0, 0, 0],
        scale: [1, 1, 1],
        ...(hang ? { constraints: [skirtHangs(actor, `thigh.${b.name.slice(-1)}`, hang)] } : {}),
      },
    ];
  });
  return { ...Object.fromEntries(rest), ...helpers, ...Object.fromEntries(lids) };
}

type Props = Record<string, string | number | boolean>;
const withoutGaps = (o: Record<string, Props[string] | undefined>): Props =>
  Object.fromEntries(Object.entries(o).filter(([, x]) => x !== undefined)) as Props;

const bonesOf = (sk: CharacterSkeleton): ArmatureData['bones'] =>
  boneData([...sk.bones, ...sk.extra]).map((b) => ({ ...b, use_deform: true }));

/** The colour the desk's plans show a character in: that of its largest garment. */
function plainColour(design: CharacterDesign): string {
  const item = (slot: ClothesSlot) => design.clothes.find((c) => CLOTHES_SLOT[c.item] === slot)?.color;
  return item('outer') ?? item('top') ?? item('bottom') ?? design.skin;
}

/** The custom property that lists what swings: the character's own chains, then those somebody added. */
function followProp(sk: CharacterSkeleton, before: unknown): Record<string, string | undefined> {
  const own = sk.chains.map(({ name, bones, stiffness, damping, limit }) => ({
    name,
    bones,
    stiffness: Math.round(stiffness * 100) / 100,
    damping,
    ...(limit ? { limit } : {}),
  }));
  let added: { name?: unknown; bones?: unknown }[] = [];
  if (typeof before === 'string')
    try {
      const list = JSON.parse(before) as unknown;
      const mine = (x: unknown) => typeof x === 'string' && SWINGS.test(x);
      if (Array.isArray(list))
        added = (list as typeof added).filter((c) => Array.isArray(c?.bones) && !c.bones.some(mine));
    } catch {
      // not readable: replaced
    }
  const all = [...own, ...added];
  return { [FOLLOW_PROP]: all.length ? JSON.stringify(all) : undefined };
}
/** Bones a character's own chains are made of. */
const SWINGS = /^(hair|scarf|coat|skirt|cape|ear|tail)_\w+\.\d/;

const deskProps = (design: CharacterDesign, spec: CharacterSpec) => ({
  [DESK_PROPS.role]: 'actor',
  [DESK_PROPS.kind]: design.kind,
  [DESK_PROPS.heightM]: design.height,
  [DESK_PROPS.color]: plainColour(design),
  [FILM_CHARACTER_PROP]: writeCharacterSpec(spec),
});

/** Materials of the parts by their key ('skin', 'tshirt_trim', …), kept as a property of the material. */
function materialsOf(doc: SceneDoc, parts: Iterable<string>, meshes: CharacterMeshes | null) {
  const out = new Map<string, string>();
  if (!meshes) return out;
  const ids = new Map([...parts].map((id) => [doc.getObject(id)?.custom_props?.[CHARACTER_PART_PROP], id]));
  for (const p of meshes.parts) {
    const slots = doc.getObject(ids.get(p.name) ?? '')?.material_slots ?? [];
    p.materials.forEach((key, i) => {
      const m = slots[i];
      if (m && doc.getMaterial(m) && !out.has(key)) out.set(key, m);
    });
  }
  return out;
}

/** An outfit that is called something else from now on. */
export interface OutfitRenamed {
  from: string;
  to: string;
}

/** What other objects than `mine` show: a copy of a figure has its materials on, and a linked one its meshes. */
function usedBeside(doc: SceneDoc, mine: ReadonlySet<string>): ReadonlySet<string | null> {
  const out = new Set<string | null>();
  for (const o of doc.listObjects())
    if (!mine.has(o.id)) for (const id of [o.data, ...(o.material_slots ?? [])]) out.add(id);
  return out;
}

const ARMATURE_MODIFIER = {
  id: 'armature',
  name: 'Armature',
  type: 'ARMATURE',
  show_viewport: true,
  show_render: true,
  show_in_editmode: true,
  show_expanded: true,
} as const;

interface DressedParts {
  parts: CharacterObjects['parts'];
  warnings: string[];
}

/** The mesh, the weights and the shape keys of a part in the document. */
const storedPart = (doc: SceneDoc, id: string): StoredPart | null => {
  const mesh = doc.getMesh(id);
  return mesh && { mesh, groups: doc.getVertexGroups(id), keys: doc.getShapeKeys(id) };
};

/**
 * Puts the meshes of a character on its armature, over the parts and materials it has already (carry.ts says which, and
 * by-hand.ts what of the work on them goes along). `had`: the outfit it had on in the scene itself before, by the name
 * it had there.
 */
function writeParts(
  doc: SceneDoc,
  actor: string,
  name: string,
  meshes: WardrobeMeshes,
  before: WardrobeMeshes | null,
  had: string,
  renamed?: OutfitRenamed,
): DressedParts {
  const old = characterParts(doc, actor);
  const were = new Map([...old].map(([part, id]) => [part, doc.getObject(id)!]));
  const kept = new Map([...were].map(([part, o]) => [part, o.surfaces]));
  // (parts and materials are read before the first one is written: what splits off begins with what there was)
  const stored = new Map([...were].map(([part, o]) => [part, o.data ? storedPart(doc, o.data) : null]));
  const beside = usedBeside(doc, new Set(old.values()));
  // (in the scene itself it keeps on what it has on there, as long as there is such an outfit)
  const has = had === renamed?.from ? renamed.to : had;
  const shown = outfitsOf(doc, actor).includes(has) ? has : USUAL_OUTFIT;
  const on = figureHidden(wornParts(doc, actor));
  const known = materialsOf(doc, old.values(), before);
  const madeOf = new Map([...known.values()].map((id) => [id, doc.getMaterial(id)!]));
  const nameWas = (outfit: string): string => (outfit === renamed?.to ? renamed.from : outfit);
  const looks = before && looksFrom(before, meshes, known, nameWas);
  const lookWas = new Map(before?.materials.map((m) => [m.key, m]));
  const ids = new Map<string, string>();
  const renames = new Map<string, string>();
  for (const m of meshes.materials) {
    const from = looks?.get(m.key);
    const look: Partial<MaterialData> = {
      base_color: hexToLinear(m.color),
      roughness: m.roughness,
      ...m.film,
      ...(m.strands && strandLook(doc, m.strands)),
      ...(m.glow ? { emission_color: [1, 1, 1] as Vec3, emission_strength: m.glow } : {}),
    };
    if (!from) {
      ids.set(m.key, doc.addMaterial({ name: `${name} ${m.label}`, ...look }));
      continue;
    }
    // what was changed on the material by hand stays
    const have = known.get(from.was)!;
    const was = lookWas.get(from.was)!;
    const change: Partial<MaterialData> = {
      ...(was.color !== m.color && { base_color: look.base_color }),
      ...(m.strands && m.strands !== was.strands && { textures: look.textures }),
    };
    const changes = Object.keys(change).length > 0;
    if (!from.same || (changes && beside.has(have))) {
      const { id: _, ...as } = madeOf.get(have)!;
      ids.set(m.key, doc.addMaterial({ ...as, ...change, name: `${name} ${m.label}` }));
      continue;
    }
    if (changes) doc.updateMaterial(have, change);
    const called = doc.getMaterial(have)!.name;
    if (was.label !== m.label && called.endsWith(` ${was.label}`))
      renames.set(have, called.slice(0, -was.label.length) + m.label);
    ids.set(m.key, have);
  }
  const parts = before && partsFrom(before, meshes, old, nameWas);
  const out: CharacterObjects['parts'] = [];
  const warnings: string[] = [];
  for (const p of meshes.parts) {
    const from = parts?.get(p);
    const like = from && were.get(from.was.name)!;
    // (a figure built by an earlier state of the program can have parts that `before` does not)
    const same = from ? from.same : !before?.parts.some((q) => q.name === p.name) && old.has(p.name);
    const partWas = from?.was.name ?? p.name;
    let id = same ? old.get(partWas) : undefined;
    const slots = p.materials.map((k, i): string | null => {
      // a material somebody put on this part alone stays on it
      const at = from ? (from.was.looks ?? from.was.materials).indexOf((p.looks ?? p.materials)[i]) : -1;
      const own = at < 0 ? null : like!.material_slots[at];
      return own && own !== known.get(from!.was.materials[at]) && doc.getMaterial(own) ? own : ids.get(k)!;
    });
    // (and a slot somebody added for some of its faces)
    if (from) slots.push(...like!.material_slots.slice(from.was.materials.length));
    const worn = p.worn?.join('|');
    const away = !!p.worn && !p.worn.includes(shown);
    const o = id ? doc.getObject(id)! : null;
    const stood = from ? stored.get(from.was.name)! : null;
    const still = !!stood && sameMade(from!.was, p);
    let mesh: string | null = o?.data ?? null;
    // what comes out as it was made before stays as it is, with all that was done to it: only the bones it hangs on
    // can be called otherwise
    const hangs = still ? groupsOn(stood.groups, p) : null;
    if (still && mesh && (!hangs || !beside.has(mesh))) {
      if (hangs) doc.setVertexGroups(mesh, hangs);
    } else {
      const { part, lost } = !stood
        ? { part: asMade(p, o?.data ? doc.getShapeKeys(o.data) : []), lost: [] }
        : still
          ? { part: { ...stood, groups: hangs ?? stood.groups }, lost: [] }
          : withHandWork(stood, from!.was, p);
      if (mesh === null || beside.has(mesh)) mesh = doc.addMesh(`${name}.${p.name}`, part.mesh);
      else doc.setMesh(mesh, part.mesh);
      doc.setVertexGroups(mesh, [...part.groups]);
      if (part.keys.length || stood?.keys.length) doc.setShapeKeys(mesh, [...part.keys]);
      if (lost.length)
        warnings.push(
          `'${like!.name}' was not as it had been made, and ${lost.join(' and ')} could not go along with the change`,
        );
    }
    if (id && o) {
      old.delete(partWas);
      const was = wornWith(o.custom_props);
      doc.updateObject(id, {
        ...(mesh === o.data ? {} : { data: mesh }),
        material_slots: slots,
        ...((worn !== was?.join('|') || partWas !== p.name) && {
          custom_props: withoutGaps({ ...o.custom_props, [CHARACTER_PART_PROP]: p.name, [WORN_PROP]: worn }),
        }),
        ...(partWas !== p.name &&
          o.name.endsWith(`.${partWas}`) && { name: o.name.slice(0, -partWas.length) + p.name }),
        ...(away !== (!!was && !was.includes(had)) && (away ? PUT_AWAY : on)),
      });
    } else {
      // (one that splits off from another is made like it)
      const { id: _id, name: _name, ...made } = like ?? { id: '', name: '' };
      id = doc.addObject({
        ...cloneJson(made),
        type: 'MESH',
        name: `${name}.${p.name}`,
        data: mesh,
        parent: actor,
        collection: doc.getObject(actor)!.collection,
        material_slots: slots,
        ...(!like && surfacesLike(p.name, kept)),
        custom_props: withoutGaps({
          ...like?.custom_props,
          [DESK_PROPS.actor]: actor,
          [CHARACTER_PART_PROP]: p.name,
          [WORN_PROP]: worn,
        }),
        ...(away ? PUT_AWAY : on),
        ...(!like && { modifiers: [{ ...ARMATURE_MODIFIER, params: { object: actor } }] }),
      });
    }
    out.push({ part: p.name, id, vertices: p.mesh.positions.length / 3 });
  }
  // what it does not wear any more, with the materials nothing else uses
  doc.removeObjects(old.values());
  const used = new Set(doc.listObjects().flatMap((o) => o.material_slots ?? []));
  for (const m of new Set(known.values())) if (!used.has(m)) doc.removeMaterial(m);
  for (const [m, called] of renames) if (used.has(m)) doc.rename('materials', m, called);
  return { parts: out, warnings };
}

/** What corrections say of the surface of a part, for one made of the same: 'Body (night)' when 'Body' splits. */
function surfacesLike(
  part: string,
  kept: ReadonlyMap<string, ObjectData['surfaces']>,
): Partial<Pick<ObjectData, 'surfaces'>> {
  const what = (name: string) => name.replace(/ \([^)]*\)$/, '');
  const like = [...kept].filter(([name, surfaces]) => surfaces && what(name) === what(part));
  const surfaces = (like.find(([name]) => name === what(part)) ?? like[0])?.[1];
  return surfaces ? { surfaces: { ...surfaces } } : {};
}

export interface CreateCharacterOptions {
  name?: string;
  /** Where its feet stand (m). */
  location?: Vec3;
  /** Heading about +Z in degrees: 0 faces the front (−Y). */
  facing_deg?: number;
  pose?: string;
}

/**
 * A spec with its hair in strands or sculpted as it is meant for this film, where it does not say so: a drawn look
 * has sculpted hair. Written down, so that a figure stays what it is when the look changes.
 */
function withHairLook(doc: SceneDoc, spec: CharacterSpec, was?: HairLook): CharacterSpec {
  if (spec.hair?.look) return spec;
  const look = was ?? (doc.getFilm().look.toon >= 2 ? 'SCULPTED' : 'STRANDS');
  return { ...spec, hair: { ...spec.hair, look } };
}

/** Makes a character from a spec: an actor of the desk with skinned parts. */
export function createCharacter(
  doc: SceneDoc,
  wanted: CharacterSpec,
  o: CreateCharacterOptions = {},
): CharacterObjects {
  checkCharacterSpec(wanted);
  const spec = withHairLook(doc, wanted);
  const design = resolveCharacter(spec);
  const pose = requirePose(design.kind, o.pose ?? 'stand');
  const meshes = wardrobeMeshes(spec);
  const sk = meshes.shape.skeleton;
  return doc.transact(() => {
    const called = o.name?.trim() || design.kind.charAt(0).toUpperCase() + design.kind.slice(1);
    const data = doc.addArmature({ name: called, bones: bonesOf(sk), display_type: 'STICK' });
    const loc = o.location ?? [0, 0, 0];
    const id = doc.addObject({
      type: 'ARMATURE',
      name: called,
      data,
      location: [loc[0], loc[1], loc[2]],
      rotation_euler: [0, 0, (o.facing_deg ?? 0) * DEG],
      custom_props: withoutGaps({ ...deskProps(design, spec), ...followProp(sk, undefined) }),
    });
    const bones = posedBones(design.kind, doc.getArmature(data)!, characterBlueprint(meshes.shape), pose);
    doc.updateObject(id, { pose: { bones: { ...bones, ...helperPoses(id, sk) } } });
    const name = doc.getObject(id)!.name;
    return { character: id, name, parts: writeParts(doc, id, name, meshes, null, USUAL_OUTFIT).parts };
  });
}

/** The actor `ref` names, or belongs to as one of its parts. */
export function characterActor(doc: SceneDoc, ref: string): ActorMeta {
  const o = doc.getObject(ref) ?? doc.resolveObject(ref);
  const owner = o?.custom_props?.[DESK_PROPS.actor];
  return requireActor(doc, typeof owner === 'string' ? owner : ref);
}

/** An actor with the property of a film character. */
function filmActor(doc: SceneDoc, ref: string): ActorMeta & { film: string } {
  const meta = characterActor(doc, ref);
  if (!meta.film)
    throw new OperatorError(
      `'${meta.name}' is a mannequin, not a film character: character.dress turns it into one and keeps its animation`,
      'INVALID_PARAMS',
    );
  return { ...meta, film: meta.film };
}

const unreadable = (meta: ActorMeta) =>
  new OperatorError(
    `What '${meta.name}' is made from cannot be read (its custom property ${FILM_CHARACTER_PROP}): character.dress makes it anew`,
    'FAILED',
  );

/** The film character `ref` names (its armature, its name or one of its parts) and its spec. */
export function requireCharacter(doc: SceneDoc, ref: string): { meta: ActorMeta; spec: CharacterSpec } {
  const meta = filmActor(doc, ref);
  const spec = readCharacterSpec({ [FILM_CHARACTER_PROP]: meta.film });
  if (!spec && readModelRecord(meta.film))
    throw new OperatorError(
      `'${meta.name}' is a model from another program: its looks are its own materials and meshes, not a character's ` +
        "spec. character.dress puts one of the film's own characters in its place and keeps its animation",
      'INVALID_PARAMS',
    );
  if (!spec) throw unreadable(meta);
  return { meta, spec };
}

/** The film character `ref` names and its body, whether the film made it or it came from another program. */
export function requireFigure(doc: SceneDoc, ref: string): { meta: ActorMeta; shape: BodyShape } {
  const meta = filmActor(doc, ref);
  const shape = filmShape(meta.film);
  if (!shape) throw unreadable(meta);
  return { meta, shape };
}

export interface DressResult extends CharacterObjects {
  warnings: string[];
}

const shotNamed = (doc: SceneDoc, id: string): string => getShots(doc).find((s) => s.id === id)?.name ?? id;

/** Gives an actor's armature the bones, the parts and the properties of a character. */
function putOn(
  doc: SceneDoc,
  meta: ActorMeta,
  spec: CharacterSpec,
  before: WardrobeMeshes | null,
  renamed?: OutfitRenamed,
): DressResult {
  const design = resolveCharacter(spec);
  const meshes = wardrobeMeshes(spec);
  const sk = meshes.shape.skeleton;
  const had = shownOutfit(doc, meta.id);
  const own = bonesOf(sk);
  const names = new Set(own.map((b) => b.name));
  const nameWas = (outfit: string): string => (outfit === renamed?.to ? renamed.from : outfit);
  if (before) bonesGoAlong(doc, meta, bonesFrom(before, meshes, nameWas), names);
  const arm = doc.getArmature(meta.armature)!;
  const headOf = (name: string) => arm.bones.find((b) => b.name === name)?.head[2] ?? 0;
  const legs = headOf('hips') - headOf('foot.L');
  const now = sk.marks.hipZ - sk.marks.ankleZ;
  const k = legs > 1e-3 ? now / legs : 1;
  const warnings: string[] = [];
  // bones somebody added stay, after the character's own, but for those of an outfit it does not have any more
  const gone = new Set(
    (before?.shape.skeleton.extra ?? []).flatMap((b) =>
      boneOutfit(b.name) && !names.has(b.name) ? [b.name] : [],
    ),
  );
  const added = before ? arm.bones.filter((b) => !names.has(b.name) && !gone.has(b.name)) : [];
  doc.updateArmature(meta.armature, { bones: [...own, ...added] });
  if (gone.size)
    for (const c of doc.listFCurves(meta.id)) {
      const bone = /^pose\.bones\["([^"]+)"\]/.exec(c.path)?.[1];
      if (c.target_type === 'object' && bone && gone.has(bone)) doc.removeFCurve(fcurveKey(c));
    }
  refitHips(doc, meta, k);
  refitSurfaces(doc, meta.id, arm.bones);
  if (Math.abs(k - 1) > 0.02 && travels(doc, meta.id)) warnings.push(feetSlide(meta.name, k));
  const o = doc.getObject(meta.id)!;
  const bones = Object.fromEntries(Object.entries(o.pose.bones).filter(([b]) => !gone.has(b)));
  for (const [name, pb] of Object.entries(helperPoses(meta.id, sk)))
    if (!bones[name] || (pb.constraints && !bones[name].constraints?.length)) bones[name] = pb;
  for (const { name } of sk.bones)
    bones[name] ??= { location: [0, 0, 0], rotation_euler: [0, 0, 0], scale: [1, 1, 1] };
  // hands nobody has shaped yet hang as the pose they are in would have them: relaxed
  doc.updateObject(meta.id, {
    pose: { ...o.pose, bones },
    custom_props: withoutGaps({
      ...o.custom_props,
      ...deskProps(design, spec),
      ...followProp(sk, o.custom_props?.[FOLLOW_PROP]),
    }),
  });
  const written = writeParts(doc, meta.id, meta.name, meshes, before, had, renamed);
  warnings.push(...written.warnings, ...bareNow(doc, meta.id));
  // scenes and shots cannot show an outfit that is no more
  for (const outfit of before?.outfits ?? []) {
    if (outfit === renamed?.from || (meshes.outfits ?? [USUAL_OUTFIT]).includes(outfit)) continue;
    const { scenes, shots } = whereWorn(doc, meta.id, outfit);
    rewear(doc, meta.id, outfit, null);
    const where = [
      ...(scenes.length ? [`scene ${scenes.join(', ')}`] : []),
      ...(shots.length ? [`shot ${shots.map((id) => shotNamed(doc, id)).join(', ')}`] : []),
    ];
    if (where.length)
      warnings.push(
        `'${meta.name}' has no outfit '${outfit}' any more and wears the usual clothes in ${where.join(' and ')}`,
      );
  }
  refreshTears(doc, meta.id, sk.face);
  warnings.push(...refreshFace(doc, { ...meta, height: design.height }, sk.face));
  return { character: meta.id, name: meta.name, parts: written.parts, warnings };
}

/** The curves, the pose and the clips of a bone's garment for another bone that swings the same garment from now on. */
function bonesGoAlong(
  doc: SceneDoc,
  meta: ActorMeta,
  moved: readonly { from: string; to: string }[],
  stays: ReadonlySet<string>,
): void {
  const has = doc.getArmature(meta.armature)!.bones;
  const there = new Set(has.map((b) => b.name));
  const names = new Map<string, string>();
  const taken = new Set<string>();
  const copies: { from: string; to: string }[] = [];
  for (const { from, to } of moved) {
    if (!there.has(from) || there.has(to) || taken.has(to)) continue;
    taken.add(to);
    if (stays.has(from) || names.has(from)) copies.push({ from: names.get(from) ?? from, to });
    else names.set(from, to);
  }
  // (a dress under a coat once had the bones they swing by twice, under the same names)
  if (names.size && there.size < has.length)
    doc.updateArmature(meta.armature, { bones: has.filter((b) => there.delete(b.name)) });
  if (names.size) renameBones(doc, meta.armature, names);
  if (!copies.length) return;
  const curves = doc.listFCurves(meta.id).filter((c) => c.target_type === 'object');
  const o = doc.getObject(meta.id)!;
  const bones = { ...o.pose.bones };
  for (const { from, to } of copies) {
    for (const c of curves) {
      const path = renamePoseBonePath(c.path, new Map([[from, to]]));
      if (path) doc.setFCurve({ ...c, path });
    }
    const { location, rotation_euler, scale } = bones[from] ?? {};
    if (location && rotation_euler && scale) bones[to] = cloneJson({ location, rotation_euler, scale });
  }
  doc.updateObject(meta.id, { pose: { ...o.pose, bones } });
}

/**
 * Turns an actor into the character a spec describes: the armature object stays with its keys, holds
 * and rides; its mannequin (or library figure) goes. Without a kind the spec takes the actor's; with
 * `keepHeight` the actor's height too, so that what was blocked with the mannequin still fits, unless
 * the spec is of a kind with other legs (a child in the place of a grown-up).
 */
export function dressActor(
  doc: SceneDoc,
  actor: string,
  spec: CharacterSpec,
  keepHeight = spec.height === undefined,
): DressResult {
  const meta = characterActor(doc, actor);
  if (!isHumanoidKind(meta.kind))
    throw new OperatorError(
      `'${meta.name}' is a ${meta.kind.replace(/_/g, ' ')}: a character of this kind has the bones of a person. Choose an actor that is one`,
      'INVALID_PARAMS',
    );
  const was = meta.film ? readCharacterSpec({ [FILM_CHARACTER_PROP]: meta.film }) : null;
  // (who is there already with sculpted hair keeps it until somebody asks for the other)
  const full: CharacterSpec = withHairLook(
    doc,
    // (what it has to change into is not what it is: that stays)
    {
      kind: meta.kind as HumanoidKind,
      ...(was?.outfits && { outfits: was.outfits }),
      ...definedOf(spec),
    },
    was ? (was.hair?.look ?? 'SCULPTED') : undefined,
  );
  if (keepHeight && sameLegs(full.kind!, meta.kind as HumanoidKind)) full.height = meta.height;
  checkCharacterSpec(full);
  return doc.transact(() => {
    let out!: DressResult;
    if (was) out = putOn(doc, meta, full, wardrobeMeshes(was));
    else {
      const kept = replaceLook(doc, meta, () => {
        out = putOn(doc, meta, full, null);
      });
      out.warnings.push(...kept);
      renewHolds(doc, meta.id);
    }
    refreshAttached(doc, meta.id);
    return out;
  });
}

const definedOf = <T extends object>(o: T): Partial<T> =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>;

/** Changes a character: single fields of its spec, the others stay. Its animation and object ids stay. */
export function updateCharacter(
  doc: SceneDoc,
  character: string,
  changes: CharacterSpec,
  renamed?: OutfitRenamed,
): DressResult {
  const figure = filmActor(doc, character);
  const model = readModelRecord(figure.film);
  // (of a model from another program only the manner is the film's to change)
  if (model && changes.habit && Object.keys(changes).length === 1) {
    const habit = { ...model.habit, ...changes.habit };
    doc.transact(() => {
      const o = doc.getObject(figure.id)!;
      doc.updateObject(figure.id, {
        custom_props: { ...o.custom_props, [FILM_CHARACTER_PROP]: writeModelRecord({ ...model, habit }) },
      });
    });
    const parts = [...characterParts(doc, figure.id)].map(([part, id]) => ({
      part,
      id,
      vertices: doc.meshCounts(doc.getObject(id)?.data ?? '')?.vertices ?? 0,
    }));
    return { character: figure.id, name: figure.name, parts, warnings: [] };
  }
  const { meta, spec } = requireCharacter(doc, character);
  const next = mergeCharacterSpec(spec, changes);
  checkCharacterSpec(next);
  return doc.transact(() => {
    const out = putOn(doc, meta, next, wardrobeMeshes(spec), renamed);
    refreshAttached(doc, meta.id);
    return out;
  });
}

export interface HandsOptions {
  side?: 'left' | 'right' | 'both';
  /** How far from the relaxed hand to the shape: 0 … 1. */
  amount?: number;
  frame?: number;
  blend_frames?: number;
  hold_frames?: number;
}

/** Gives a character's hands a shape, keyed at a frame or, without one, as its unkeyed pose. */
export function shapeHands(
  doc: SceneDoc,
  character: string,
  shape: HandShape,
  o: HandsOptions = {},
): { bones: string[]; frames: number[]; warnings: string[] } {
  const { meta, shape: body } = requireFigure(doc, character);
  const sk = body.skeleton;
  const sides: readonly Side[] = o.side === 'left' ? ['L'] : o.side === 'right' ? ['R'] : SIDES;
  const rot = Object.assign({}, ...sides.map((S) => handRotations(sk, S, shape, o.amount ?? 1))) as Record<
    string,
    Vec3
  >;
  const target: Record<string, PoseBone> = Object.fromEntries(
    Object.entries(rot).map(([b, r]) => [b, { location: [0, 0, 0], rotation_euler: r, scale: [1, 1, 1] }]),
  );
  const names = Object.keys(target);
  const posed = doc.getObject(meta.id)!.pose.bones;
  const warnings = names.some((b) => holdsFinger(posed[b]))
    ? [
        `${meta.name} holds a prop with ${sides.length > 1 ? 'one of these hands' : 'this hand'}: while it does, the ` +
          'fingers stay closed round it, and the shape shows before and after',
      ]
    : [];
  if (o.frame === undefined) {
    const obj = doc.getObject(meta.id)!;
    doc.updateObject(meta.id, { pose: { ...obj.pose, bones: { ...obj.pose.bones, ...target } } });
    return { bones: names, frames: [], warnings };
  }
  const blend = Math.max(0, Math.round(o.blend_frames ?? 5));
  const hold = o.hold_frames ? Math.max(0, Math.round(o.hold_frames)) : undefined;
  const from = blend > 0 ? o.frame - blend : o.frame - 1;
  const at = evaluateFrames(doc, meta.id, { from, frame: from, end: from });
  writePoseKeys(doc, meta.id, names, at.from?.pose?.bones ?? {}, target, {
    from,
    frame: o.frame,
    hold,
    step: blend === 0,
  });
  return { bones: names, frames: [from, o.frame, ...(hold ? [o.frame + hold] : [])], warnings };
}
