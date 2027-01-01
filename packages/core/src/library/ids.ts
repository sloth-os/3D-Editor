import { sha256Bytes } from '../desk/container/digest';

/*
 * The ids of datablocks in values of any shape. A record names others in fields of its own, in lists, in the keys
 * of maps, and inside of texts: custom properties keep JSON. Ids are long and random, so a run of letters and
 * digits that is the id of something is that id wherever it stands.
 */

/** What may be an id inside of a text (ids have 16 letters and digits). */
const RUN = /[0-9A-Za-z]{16,}/g;

interface Known {
  has(id: string): boolean;
}

/** Adds every id of `known` that a value names to `out`; bytes are not looked at. */
export function idsIn(value: unknown, known: Known, out: Set<string> = new Set()): Set<string> {
  if (typeof value === 'string') {
    if (known.has(value)) out.add(value);
    else if (value.length > 16) for (const run of value.match(RUN) ?? []) if (known.has(run)) out.add(run);
  } else if (Array.isArray(value)) {
    for (const v of value) if (typeof v === 'object' || typeof v === 'string') idsIn(v, known, out);
  } else if (value && typeof value === 'object' && !(value instanceof Uint8Array)) {
    for (const [k, v] of Object.entries(value)) {
      if (known.has(k)) out.add(k);
      idsIn(v, known, out);
    }
  }
  return out;
}

/** The value with every id that `to` knows replaced by the one it gives; bytes are shared, all else is copied. */
export function withIds<T>(value: T, to: ReadonlyMap<string, string>): T {
  if (typeof value === 'string') {
    const whole = to.get(value);
    if (whole !== undefined) return whole as T;
    return (value.length > 16 ? value.replace(RUN, (run) => to.get(run) ?? run) : value) as T;
  }
  if (Array.isArray(value)) return value.map((v) => withIds(v, to)) as T;
  if (value && typeof value === 'object' && !(value instanceof Uint8Array)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[to.get(k) ?? k] = withIds(v, to);
    return out as T;
  }
  return value;
}

const LETTERS = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';
const encoder = new TextEncoder();

/**
 * The id a datablock gets in the project it is brought into: always the same one for the same `key`, so that a
 * later version of a thing finds the parts of the first.
 */
export function idFor(key: string, id: string): string {
  const hash = sha256Bytes(encoder.encode(`3d-editor/library/v1\n${key}\n${id}`));
  let out = '';
  for (let i = 0; i < 16; i++) out += LETTERS[hash[i] % 62];
  return out;
}
