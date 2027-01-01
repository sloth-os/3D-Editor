import { z } from 'zod';
import type { ObjectData } from '../doc/types';

/*
 * Where a thing was brought in from: kept with it, on its object or on the root of the set, so that a newer version
 * of it can take its place (library.update).
 */

/** Custom property of what was brought in from another project or the library (JSON of ThingOrigin). */
export const LIBRARY_PROP = 'library';

const originSchema = z.object({
  /** What the ids it has here were made with (ids.ts idFor). */
  key: z.string().min(1).max(64),
  kind: z.string().max(32),
  /** Its name there. */
  name: z.string().max(400),
  /** The project it is from, and the item of the library. */
  project: z.string().max(400).optional(),
  item: z.string().max(64).optional(),
  /** Which saving of the item it was (LibraryItem.revision). */
  revision: z.number().int().min(1).optional(),
  /** When it was brought in or brought up to date (ISO). */
  at: z.string().max(40),
  /** The ids its datablocks have there; absent for sets, which are not brought up to date. */
  ids: z.array(z.string().max(64)).optional(),
});
export type ThingOrigin = z.infer<typeof originSchema>;

export function originOf(o: Pick<ObjectData, 'custom_props'> | null | undefined): ThingOrigin | null {
  const text = o?.custom_props?.[LIBRARY_PROP];
  if (typeof text !== 'string') return null;
  try {
    const r = originSchema.safeParse(JSON.parse(text));
    return r.success ? r.data : null;
  } catch {
    return null;
  }
}

/** Whether the library has a later version of what was brought in from an item of it. */
export function isOutOfDate(
  o: ThingOrigin,
  item: { id: string; revision: number; saved_at: string },
): boolean {
  if (o.item !== item.id) return false;
  return o.revision ? item.revision > o.revision : item.saved_at > o.at;
}

export const originProp = (o: ThingOrigin): Record<string, string> => ({ [LIBRARY_PROP]: JSON.stringify(o) });
