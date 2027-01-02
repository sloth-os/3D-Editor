import { FILM_STANCE_PROP } from '../clips/act/posture';
import { CHARACTER_PART_PROP } from '../character/parts';
import { dressActor } from '../character/character';
import { filmShape } from '../character/blueprint';
import { FILM_FACE_PROP, refreshFace } from '../character/face-curves';
import { feetSlide, refitHips, refitSurfaces, travels } from '../character/refit';
import { readCharacterSpec } from '../character/spec';
import { bareNow } from '../clips/surfaces';
import { isActor, refreshAttached } from '../desk/characters';
import { DESK_PROPS, FILM_CHARACTER_PROP } from '../desk/props';
import { collectRecordRefs } from '../desk/units/refs';
import { BLOCK_KINDS, fcurveKey, type SceneDoc } from '../doc/scene-doc';
import type { BoneData, ConstraintData, DatablockKind, DriverData, ObjectData, PoseBone } from '../doc/types';
import { SCENES_PROP } from '../eval/shot-scene';
import { decompose4, invert4, multiply4 } from '../math/mat4';
import { OperatorError } from '../operators/context';
import { idFor, withIds } from './ids';
import type { Thing } from './kinds';
import { LIBRARY_PROP, originOf, originProp, type ThingOrigin } from './origin';
import { idsOfThing } from './put';
import { addBlock, replaceBlock, Same, sameFields, SHARED_KINDS } from './records';
import { Holdings, kindOfObject } from './things';

/*
 * Puts a newer version of a thing in the place of the one a project has: its shape, rig, clothes and surfaces
 * become those of the new version; its place, its acting, its looks and what it holds stay as they are here.
 */

export interface UpdateResult {
  /** The object it was brought up to date on. */
  id: string;
  name: string;
  changed: string[];
  added: string[];
  removed: string[];
  warnings: string[];
}

/**
 * The object that stands for what `id` was brought in with: its figure, or what it hangs from that knows where it
 * came from; the object itself when nothing does.
 */
export function broughtRoot(doc: SceneDoc, id: string): string {
  const o = doc.getObject(id);
  const actor = o?.custom_props?.[DESK_PROPS.actor];
  if (typeof actor === 'string' && doc.getObject(actor)) return actor;
  const seen = new Set<string>();
  for (let up = o; up && !seen.has(up.id); up = up.parent ? doc.getObject(up.parent) : null) {
    if (originOf(up)) return up.id;
    seen.add(up.id);
  }
  return id;
}

/** What an object keeps of itself when a newer version takes its place. */
const KEPT: readonly (keyof ObjectData)[] = [
  'name',
  'parent',
  'collection',
  'parent_type',
  'parent_bone',
  'surfaces',
];
/** What the object the thing begins with keeps besides: where it is, whether it is seen, its clips. */
const KEPT_OF_ROOT: readonly (keyof ObjectData)[] = [
  'location',
  'rotation_euler',
  'scale',
  'hide_render',
  'hide_viewport',
  'hide_select',
  'nla_tracks',
  'float',
];
/** Custom properties that say what it does in this film. */
const KEPT_PROPS = [
  FILM_FACE_PROP,
  FILM_STANCE_PROP,
  SCENES_PROP,
  DESK_PROPS.inWater,
  DESK_PROPS.actor,
  DESK_PROPS.shot,
  LIBRARY_PROP,
];

const withoutNumber = (name: string): string => name.replace(/\.\d{3,}$/, '');

/** Pairs the objects of the new version with those it takes the place of: by their ids, or as the same part. */
function pairs(
  doc: SceneDoc,
  h: Holdings,
  asset: Holdings,
  thing: Thing,
  root: string,
  key: string | null,
): Map<string, string> {
  const out = new Map([[thing.id, root]]);
  const mine = h.family(root);
  const under = new Set(mine.map((o) => o.id));
  const part = new Map(mine.map((o) => [String(o.custom_props[CHARACTER_PART_PROP] ?? ''), o.id]));
  const taken = new Set([root]);
  const own = String(h.byId.get(root)!.name);
  /** What a part is called without the name of the figure and the numbers of copies: 'Mast' of 'Boat Mast.001'. */
  const loose = (name: string, whole: string): string => {
    const figure = [whole, withoutNumber(whole)].find((n) => name.startsWith(n)) ?? '';
    return withoutNumber(name.slice(figure.length));
  };
  for (const o of asset.family(thing.id)) {
    if (o.id === thing.id) continue;
    const byId = key ? idFor(key, o.id) : '';
    const p = o.custom_props[CHARACTER_PART_PROP];
    // the same part under another figure's name: 'Mira.Hat' and 'Nora.Hat'
    const rest = o.name.startsWith(thing.name) ? own + o.name.slice(thing.name.length) : o.name;
    const found =
      (under.has(byId) ? byId : undefined) ??
      (typeof p === 'string'
        ? part.get(p)
        : (
            mine.find((x) => x.name === rest && x.type === o.type) ??
            mine.find(
              (x) =>
                !taken.has(x.id) && x.type === o.type && loose(x.name, own) === loose(o.name, thing.name),
            )
          )?.id);
    if (!found || taken.has(found) || doc.getObject(found)?.type !== o.type) continue;
    out.set(o.id, found);
    taken.add(found);
  }
  return out;
}

/** The constraints of the new version, and those of the old one with something outside of it. */
function constraintsOf(
  now: readonly ConstraintData[] | undefined,
  next: readonly ConstraintData[] | undefined,
  own: ReadonlySet<string>,
): ConstraintData[] {
  const outside = (now ?? []).filter((c) => c.target && !own.has(c.target));
  const names = new Set((next ?? []).map((c) => c.name));
  return [...(next ?? []), ...outside.filter((c) => !names.has(c.name))];
}

/**
 * Where the object at hand is from. A duplicate of it says the same of itself, but the ids it tells of are those
 * of the first one: nothing may be found, replaced or removed by them.
 */
function ownOrigin(root: string, from: ThingOrigin | null): ThingOrigin | null {
  if (!from?.ids || from.key === root || from.ids.some((id) => idFor(from.key, id) === root)) return from;
  return { ...from, key: root, ids: [] };
}

/** Puts `thing` of the small project `asset` in the place of the object `root`. */
export function updateThing(
  doc: SceneDoc,
  root: string,
  asset: SceneDoc,
  thing: Thing,
  from: { project?: string; item?: string; revision?: number } = {},
): UpdateResult {
  const o = doc.getObject(root)!;
  const kind = kindOfObject(doc, o);
  if (kind === 'SET' || thing.kind === 'SET' || !asset.getObject(thing.id))
    throw new OperatorError(
      'Characters, objects, effects and lamps are brought up to date; every film dresses its sets for itself',
      'INVALID_PARAMS',
    );
  if (kind !== thing.kind || o.type !== asset.getObject(thing.id)!.type)
    throw new OperatorError(
      `'${o.name}' is ${kind === 'OBJECT' ? 'an object' : `a ${kind.toLowerCase()}`} and '${thing.name}' is not: they cannot take each other's place`,
      'INVALID_PARAMS',
    );
  const origin = ownOrigin(root, originOf(o));
  const key = origin?.key ?? null;
  const warnings: string[] = [];

  return doc.transact(() => {
    const before = isActor(doc, root) ? partsOf(doc, root) : null;
    let dressed = false;
    const had = doc.listObjects().flatMap((x) => (x.data ? [x.data] : []));
    // a film character with other bones: its poses and holds are measured again
    if (isActor(doc, root)) {
      const next = asset.getObject(thing.id)!.custom_props;
      const spec = readCharacterSpec(next);
      if (spec && next[FILM_CHARACTER_PROP] !== o.custom_props[FILM_CHARACTER_PROP]) {
        warnings.push(...dressActor(doc, root, spec, false).warnings);
        dressed = true;
      } else if (!spec && readCharacterSpec(o.custom_props))
        throw new OperatorError(
          `'${o.name}' is one of the film's own characters and '${thing.name}' is a ${next[FILM_CHARACTER_PROP] ? 'figure from another program' : 'mannequin'}: it cannot take its place. Bring it in beside, and give it the role`,
          'INVALID_PARAMS',
        );
    }
    const legs = legsOf(doc, root);
    const bones = bonesOf(doc, root);
    const h = new Holdings(doc);
    const there = new Holdings(asset);
    const objects = pairs(doc, h, there, thing, root, key);
    const to = new Map(objects);
    const kinds = new Map<string, DatablockKind>();
    for (const k of BLOCK_KINDS) for (const id of asset.map(k).keys()) kinds.set(id, k);

    // the data and the surfaces of a pair are a pair too
    for (const [a, b] of objects) {
      const next = asset.getObject(a)!;
      const now = doc.getObject(b)!;
      if (next.data && now.data && !to.has(next.data)) to.set(next.data, now.data);
      next.material_slots.forEach((m, i) => {
        const was = now.material_slots[i];
        if (m && was && !to.has(m) && ![...to.values()].includes(was)) to.set(m, was);
      });
    }
    const same = new Same(doc);
    const shared = new Set<string>();
    for (const [id, k] of kinds) {
      if (to.has(id)) continue;
      const has = SHARED_KINDS.includes(k) ? same.find(k, asset.readRecord(k, id)!) : null;
      if (has) shared.add(id);
      to.set(id, has ?? idFor(key ?? root, id));
    }

    const own = new Set([...h.family(root).map((x) => x.id), ...objects.values()]);
    // a mesh or a lamp is spoken of by the object that is made of it
    const uses = new Map(
      [...own].flatMap((id) => {
        const x = doc.getObject(id);
        return x?.data ? [[x.data, x.name] as const] : [];
      }),
    );
    const changed: string[] = [];
    const added: string[] = [];
    const home = o.collection;
    const backThere = invert4(asset.worldMatrix(thing.id));
    const beside = backThere && multiply4(doc.worldMatrix(root), backThere);
    for (const [id, k] of kinds) {
      if (shared.has(id) || k === 'collections') continue;
      const here = to.get(id)!;
      const fields = withIds(asset.readRecord(k, id)!, to);
      // what belongs to it and hangs from nothing (the cutter of a hole) goes where the thing stands here
      if (k === 'objects' && beside && id !== thing.id && !fields.parent) {
        const at = decompose4(multiply4(beside, asset.worldMatrix(id)));
        fields.location = at.location;
        fields.rotation_euler = at.rotation;
        fields.scale = at.scale;
      }
      if (!doc.has(k, here)) {
        const name = String(fields.name ?? '');
        addBlock(doc, k, here, {
          ...fields,
          name: name.startsWith(thing.name) ? o.name + name.slice(thing.name.length) : name,
          ...(k === 'objects' ? { collection: home } : {}),
        });
        if (k === 'objects') added.push(doc.getObject(here)!.name);
        continue;
      }
      const now = doc.readRecord(k, here)!;
      if (k === 'objects') merge(fields, now, here === root, own);
      else fields.name = now.name;
      if (replaceBlock(doc, k, here, fields)) changed.push(uses.get(here) ?? String(now.name));
    }

    // a figure from another program has what its face and its limbs do as drivers
    for (const d of asset.listDrivers()) {
      const driver = withIds(d, to) as DriverData;
      if (driver.target_id !== root || !doc.getFCurve(fcurveKey(driver))) doc.setDriver(driver);
    }
    // what the thing moves by itself: a wheel, a flame; what the film does with it stays
    if (!isActor(doc, root))
      for (const c of asset.listFCurves()) {
        const curve = withIds(c, to);
        if (curve.target_id !== root || !doc.getFCurve(fcurveKey(curve))) doc.setFCurve(curve);
      }

    // parts it had from the library and has no more; what somebody hung on it here stays
    const still = new Set(to.values());
    const gone = new Set(
      (origin?.ids ?? [])
        .map((src) => idFor(origin!.key, src))
        .filter((id) => !still.has(id) && id !== root && h.byId.has(id)),
    );
    // (what hangs elsewhere goes only when nothing else in the film has to do with it)
    const mine = new Set(h.family(root).map((x) => x.id));
    for (const x of doc.listObjects())
      if (!mine.has(x.id) && !gone.has(x.id))
        for (const r of collectRecordRefs('objects', doc.readRecord('objects', x.id)!))
          if (!mine.has(r.id)) gone.delete(r.id);
    const removed = [...gone].map((id) => doc.getObject(id)!.name);
    doc.removeObjects(gone);
    // (removing an object leaves what moved its shape or its light)
    for (const id of new Set(had))
      if (!BLOCK_KINDS.some((k) => doc.has(k, id))) {
        for (const c of doc.listFCurves(id)) doc.removeFCurve(fcurveKey(c));
        for (const d of doc.listDrivers(id)) doc.removeDriver(fcurveKey(d));
      }

    if (before && !dressed) warnings.push(...refit(doc, root, legs, bones));
    if (isActor(doc, root)) warnings.push(...bareNow(doc, root));

    // (a figure has its new parts from its spec: what became of them is seen by comparing)
    if (before) {
      const now = partsOf(doc, root);
      for (const [id, x] of now)
        if (!before.has(id)) added.push(x.name);
        else if (!sameFields(before.get(id)!.data, x.data)) changed.push(x.name);
      for (const [id, x] of before) if (!now.has(id)) removed.push(x.name);
    }

    const after = doc.getObject(root)!;
    doc.updateObject(root, {
      custom_props: {
        ...after.custom_props,
        ...originProp({
          key: key ?? root,
          kind: thing.kind,
          name: thing.name,
          ...((from.project ?? origin?.project) ? { project: from.project ?? origin!.project } : {}),
          ...((from.item ?? origin?.item) ? { item: from.item ?? origin!.item } : {}),
          ...(from.item && from.revision ? { revision: from.revision } : {}),
          at: new Date().toISOString(),
          ids: idsOfThing(asset, there, thing),
        }),
      },
    });
    const once = (names: string[]) => [...new Set(names)];
    return {
      ...{ id: root, name: after.name, changed: once(changed), added: once(added), removed: once(removed) },
      warnings,
    };
  });
}

const bonesOf = (doc: SceneDoc, actor: string): readonly BoneData[] =>
  doc.getArmature(doc.getObject(actor)?.data ?? '')?.bones ?? [];

/** How long a figure's legs are, from the hips to the ankles; 0: it has none. */
function legsOf(doc: SceneDoc, actor: string): number {
  const bones = bonesOf(doc, actor);
  const at = (name: string) => bones.find((b) => b.name === name)?.head[2];
  return Math.max(0, (at('hips') ?? 0) - (at('foot.L') ?? 0));
}

/** Measures the acting of a figure again whose bones were put in the place of others. */
function refit(doc: SceneDoc, actor: string, legs: number, was: readonly BoneData[]): string[] {
  const warnings: string[] = [];
  const o = doc.getObject(actor)!;
  refitSurfaces(doc, actor, was);
  const now = legsOf(doc, actor);
  const k = legs > 1e-3 && now > 1e-3 ? now / legs : 1;
  if (Math.abs(k - 1) > 1e-4) {
    refitHips(doc, { id: actor }, k);
    if (Math.abs(k - 1) > 0.02 && travels(doc, actor)) warnings.push(feetSlide(o.name, k));
  }
  const film = o.custom_props[FILM_CHARACTER_PROP];
  const shape = typeof film === 'string' ? filmShape(film) : null;
  if (shape)
    warnings.push(
      ...refreshFace(
        doc,
        { id: actor, name: o.name, height: Number(o.custom_props[DESK_PROPS.heightM]) },
        shape.skeleton.face,
      ),
    );
  refreshAttached(doc, actor);
  return warnings;
}

/** The objects of a figure with the data and the surfaces they are made of. */
const partsOf = (doc: SceneDoc, root: string): Map<string, { name: string; data: unknown }> =>
  new Map(
    new Holdings(doc).family(root).map((o) => {
      const kind = o.type === 'MESH' ? 'meshes' : o.type === 'CURVE' ? 'curves' : null;
      const data = [
        kind && o.data ? doc.readRecord(kind, o.data) : null,
        ...o.material_slots.map((m) => m && doc.readRecord('materials', m)),
      ];
      return [o.id, { name: o.name, data }];
    }),
  );

/** Gives the fields of a new version what the object it replaces keeps. */
function merge(
  next: Record<string, unknown>,
  now: Record<string, unknown>,
  isRoot: boolean,
  own: ReadonlySet<string>,
): void {
  for (const k of [...KEPT, ...(isRoot ? KEPT_OF_ROOT : [])]) {
    if (now[k] === undefined) delete next[k];
    else next[k] = now[k];
  }
  const props = { ...(next.custom_props as Record<string, unknown> | undefined) };
  const had = (now.custom_props ?? {}) as Record<string, unknown>;
  for (const k of KEPT_PROPS) if (had[k] !== undefined) props[k] = had[k];
  next.custom_props = props;
  next.constraints = constraintsOf(
    now.constraints as ConstraintData[] | undefined,
    next.constraints as ConstraintData[] | undefined,
    own,
  );
  // what it holds on to and what is corrected on top of its motion are of this film
  const { bones: poseNow = {}, ...layers } = (now.pose ?? {}) as Partial<ObjectData['pose']>;
  const poseNext = (next.pose as { bones?: Record<string, PoseBone> } | undefined)?.bones ?? {};
  if (!Object.keys(poseNow).length && !Object.keys(poseNext).length && !Object.keys(layers).length) return;
  const bones: Record<string, PoseBone> = { ...poseNext };
  // it stands and looks as it does here, with the bones' own constraints of the new version
  for (const [name, b] of Object.entries(poseNow))
    bones[name] = { ...b, constraints: constraintsOf(b.constraints, poseNext[name]?.constraints, own) };
  next.pose = { ...layers, bones };
}
