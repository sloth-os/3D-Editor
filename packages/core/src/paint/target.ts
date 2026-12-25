import { z } from 'zod';
import type { MaterialData, ObjectData } from '../doc/types';
import { OperatorError, type OperatorContext } from '../operators/context';
import { activeObject } from '../operators/helpers';
import { FILM_CHARACTER_PROP } from '../desk/props';
import { listSets, objectsOfSet, readSet, type SetRecord } from '../sets/write';
import { MATERIAL_OBJECTS, materialUsers } from './assign';

/* Which material an operator of textures means: `material`, or `object` and `slot`. */

export const materialParam = z
  .string()
  .optional()
  .describe('Material id or exact name. Default: the material of `object`.');
export const objectParam = z
  .string()
  .optional()
  .describe('Object id or name whose material is meant (default: the active object).');
export const slotParam = z
  .number()
  .int()
  .min(0)
  .max(63)
  .default(0)
  .describe('Material slot of the object (default 0).');

export const singleUserParam = z
  .boolean()
  .default(false)
  .describe(
    'With `object`: when other objects share its material, give this one a copy of its own first (default false: all of them change).',
  );

/** The object named (or active), when it can have materials. */
export function targetObject(ctx: OperatorContext, ref: string | undefined): ObjectData {
  const o = ref ? ctx.doc.resolveObject(ref) : activeObject(ctx);
  if (!o)
    throw new OperatorError(
      ref ? `Object '${ref}' not found` : 'Say which material or object is meant (there is no active object)',
      ref ? 'NOT_FOUND' : 'INVALID_PARAMS',
    );
  if (!MATERIAL_OBJECTS.has(o.type))
    throw new OperatorError(`'${o.name}' is ${o.type}: only meshes, curves and text have materials`);
  return o;
}

export function materialNamed(ctx: OperatorContext, ref: string): MaterialData {
  const m = ctx.doc.getMaterial(ref) ?? ctx.doc.listMaterials().find((x) => x.name === ref);
  if (!m) throw new OperatorError(`Material '${ref}' not found`, 'NOT_FOUND');
  return m;
}

/** The material of the parameters `material` / `object` + `slot`; null when the object's slot is empty. */
export function targetMaterial(
  ctx: OperatorContext,
  p: { material?: string; object?: string; slot: number },
): { material: MaterialData | null; object: ObjectData | null } {
  if (p.material) {
    const object = p.object ? targetObject(ctx, p.object) : null;
    return { material: materialNamed(ctx, p.material), object };
  }
  const object = targetObject(ctx, p.object);
  const id = object.material_slots[p.slot];
  return { material: id ? ctx.doc.getMaterial(id) : null, object };
}

export function fillSlot(ctx: OperatorContext, o: ObjectData, slot: number, material: string): void {
  const slots = [...o.material_slots];
  while (slots.length <= slot) slots.push(null);
  slots[slot] = material;
  ctx.doc.updateObject(o.id, { material_slots: slots });
}

/**
 * The material of the parameters, made when the object's slot is empty; with `single_user` the object gets a
 * copy of its own when others share it.
 */
export function ownMaterial(
  ctx: OperatorContext,
  p: { material?: string; object?: string; slot: number; single_user: boolean },
  name?: string,
): { material: MaterialData; object: ObjectData | null; created: boolean } {
  const { material, object } = targetMaterial(ctx, p);
  if (!material) {
    const id = ctx.doc.addMaterial({ name: name ?? object!.name });
    fillSlot(ctx, object!, p.slot, id);
    return { material: ctx.doc.getMaterial(id)!, object, created: true };
  }
  if (p.single_user && object && materialUsers(ctx.doc, material.id).length > 1) {
    const { id: _id, ...values } = material;
    const slot = object.material_slots.indexOf(material.id);
    const id = ctx.doc.addMaterial({ ...values, name: `${material.name} ${object.name}` });
    fillSlot(ctx, object, slot >= 0 ? slot : p.slot, id);
    return { material: ctx.doc.getMaterial(id)!, object, created: true };
  }
  return { material, object, created: false };
}

/** The objects that names stand for, with the sets they belong to and whether characters wear them. */
export function objectsNamed(
  ctx: OperatorContext,
  refs: readonly string[],
): { objects: ObjectData[]; sets: SetRecord[]; worn: (o: ObjectData) => boolean } {
  const { doc } = ctx;
  const all = doc.listObjects();
  const sets = listSets(doc);
  const found = new Map<string, ObjectData>();
  const add = (o: ObjectData | null | undefined) => {
    if (!o || found.has(o.id)) return;
    found.set(o.id, o);
    for (const id of doc.childIds(o.id)) add(doc.getObject(id));
  };
  for (const ref of refs) {
    if (ref === 'ALL') {
      for (const o of all) found.set(o.id, o);
      continue;
    }
    const set = readSet(doc, ref) ?? sets.find((s) => s.name.toLowerCase() === ref.trim().toLowerCase());
    if (set) {
      for (const o of objectsOfSet(doc, set.root)) add(o);
      continue;
    }
    const col = doc.getCollection(ref) ?? doc.listCollections().find((c) => c.name === ref);
    if (col) {
      const inside = new Set([col.id]);
      for (let grown = true; grown;) {
        grown = false;
        for (const c of doc.listCollections())
          if (c.parent && inside.has(c.parent) && !inside.has(c.id)) {
            inside.add(c.id);
            grown = true;
          }
      }
      for (const o of all) if (o.collection && inside.has(o.collection)) add(o);
      continue;
    }
    const o = doc.resolveObject(ref);
    if (!o)
      throw new OperatorError(
        `There is no set, collection or object '${ref}'${sets.length ? `. Sets: ${sets.map((s) => s.name).join(', ')}` : ''}`,
        'NOT_FOUND',
      );
    add(o);
  }
  const characters = new Set(
    all.filter((o) => typeof o.custom_props?.[FILM_CHARACTER_PROP] === 'string').map((o) => o.id),
  );
  const objects = [...found.values()].filter((o) => MATERIAL_OBJECTS.has(o.type));
  if (!objects.length)
    throw new OperatorError(
      `${refs.join(', ')} ${refs.length > 1 ? 'have' : 'has'} no objects with materials`,
      'INVALID_PARAMS',
    );
  return { objects, sets, worn: (o) => !!o.parent && characters.has(o.parent) };
}
