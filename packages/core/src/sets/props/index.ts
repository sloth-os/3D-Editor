import { z } from 'zod';
import type { MeshData } from '../../mesh/types';
import type { Vec3 } from '../../math/types';
import { CABIN_PROPS } from './cabin';
import { CASTLE_PROPS } from './castle';
import { CITY_PROPS } from './city';
import { CLUTTER_PROPS } from './clutter';
import { COUNTRY_PROPS } from './country';
import { FURNITURE_PROPS } from './furniture';
import { GROUND_PROPS } from './ground';
import { HOUSE_PROPS } from './house';
import { PLANT_PROPS } from './plants';
import { SEA_PROPS } from './sea';
import { STREET_PROPS } from './street';
import { THING_PROPS } from './things';
import { SPACE_PROPS } from './space';
import { STAGE_PROPS } from './stage';
import { WILD_PROPS } from './wild';
import type { SetPropDef } from './define';

/*
 * The catalogue of props a set is dressed with. A planner names a prop and its parameters; the writer
 * builds it. Meshes that were built are kept for the next one that asks (a set repeats most of them),
 * up to a number of faces.
 */

export const SET_PROPS: ReadonlyMap<string, SetPropDef> = new Map(
  [
    ...PLANT_PROPS,
    ...GROUND_PROPS,
    ...CABIN_PROPS,
    ...HOUSE_PROPS,
    ...STREET_PROPS,
    ...COUNTRY_PROPS,
    ...SEA_PROPS,
    ...CITY_PROPS,
    ...CASTLE_PROPS,
    ...WILD_PROPS,
    ...SPACE_PROPS,
    ...STAGE_PROPS,
    ...FURNITURE_PROPS,
    ...THING_PROPS,
    ...CLUTTER_PROPS,
  ].map((d) => [d.id, d]),
);

export interface BuiltProp {
  mesh: MeshData;
  slots: readonly string[];
  min: Vec3;
  max: Vec3;
  /** The mesh of the document it is, for a model of the film's own (sets/own.ts). */
  data?: string;
}

/**
 * The parameters with every number brought within the prop's limits. The planners size props from the
 * parameters of a set: at the ends of their ranges a tree may come out taller than its model allows.
 */
export function fitProp(id: string, params: Record<string, unknown>): Record<string, unknown> {
  const shape = SET_PROPS.get(id)?.schema.shape as Record<string, z.ZodDefault<z.ZodNumber>> | undefined;
  if (!shape) return params;
  let out = params;
  for (const [k, v] of Object.entries(params)) {
    if (typeof v !== 'number' || !(shape[k] instanceof z.ZodDefault)) continue;
    const inner = shape[k].unwrap();
    if (!(inner instanceof z.ZodNumber)) continue;
    const fit = Math.min(inner.maxValue ?? Infinity, Math.max(inner.minValue ?? -Infinity, v));
    if (fit !== v) out = { ...out, [k]: fit };
  }
  return out;
}

/** Faces kept in the cache of built props. */
const CACHE_FACES = 400_000;
const cache = new Map<string, BuiltProp>();
let cached = 0;

/** What tells two builds of a prop apart. */
export function propKey(id: string, params: Record<string, unknown>): string {
  return `${id}:${JSON.stringify(Object.entries(params).sort((a, b) => (a[0] < b[0] ? -1 : 1)))}`;
}

/** Builds a prop. The result is shared: copy it before changing it. */
export function buildProp(id: string, params: Record<string, unknown> = {}): BuiltProp {
  const key = propKey(id, params);
  const hit = cache.get(key);
  if (hit) {
    // the last used goes to the end
    cache.delete(key);
    cache.set(key, hit);
    return hit;
  }
  const def = SET_PROPS.get(id);
  if (!def) throw new Error(`no prop "${id}"`);
  const parsed = def.schema.parse(params);
  const shape = def.build(parsed);
  const swap = def.recolor?.(parsed);
  const mesh = shape.finish({ crease: def.crease, uv: def.uv });
  const { min, max } = shape.bounds();
  const built: BuiltProp = { mesh, slots: swap ? def.slots.map((t) => swap[t] ?? t) : def.slots, min, max };
  cache.set(key, built);
  cached += mesh.faces.length;
  for (const [k, old] of cache) {
    if (cached <= CACHE_FACES || k === key) break;
    cache.delete(k);
    cached -= old.mesh.faces.length;
  }
  return built;
}
