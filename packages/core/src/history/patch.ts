import * as decoding from 'lib0/decoding';
import * as encoding from 'lib0/encoding';
import * as Y from 'yjs';
import { z } from 'zod';
import {
  BLOCK_KINDS,
  CURVE_MAPS,
  SETTINGS_KINDS,
  SHOT_FILM_MAP,
  type SceneDoc,
  type SettingsKind,
} from '../doc/scene-doc';
import type { DatablockKind } from '../doc/types';
import { sameFields } from '../library/records';
import { ContentHash } from '../util/content-hash';
import { cloneJson } from '../util/json';
import { uniqueName } from '../util/names';

/*
 * The difference between two states of one project, record by record and field by field: what has to be written into
 * the one so that it holds what the other does. A document that people are working on takes an older state on this
 * way (docs/storage-and-sync.md "Versions"): as one step that can be undone, without a new document under their feet,
 * and with nothing written that is the same. It is worked out far from the document it is for, and small: bytes.
 */

/** Values of a keyed map: what is written, and what goes. */
export interface KeysChange {
  set: Record<string, unknown>;
  clear: string[];
}

/** What becomes of a datablock: added with these fields, other fields, or removed (null). */
export type BlockChange = { add: Record<string, unknown> } | KeysChange | null;

/** The maps whose entries are plain values: the settings, the curves, what the film keeps of shots. */
type PlainMap = SettingsKind | (typeof CURVE_MAPS)[number] | typeof SHOT_FILM_MAP;

export interface DocPatch {
  keys: Partial<Record<PlainMap, KeysChange>>;
  blocks: Partial<Record<DatablockKind, Record<string, BlockChange>>>;
  /** The whole script, when it differs. */
  script?: string;
}

const PLAIN_MAPS: readonly PlainMap[] = [...SETTINGS_KINDS, ...CURVE_MAPS, SHOT_FILM_MAP];

const plain = (v: unknown): unknown => (v instanceof Y.AbstractType ? (v.toJSON() as unknown) : v);

function keysBetween(from: Y.Map<unknown>, to: Y.Map<unknown>, skip: readonly string[] = []): KeysChange {
  const out: KeysChange = { set: {}, clear: [] };
  for (const [k, v] of to) {
    if (skip.includes(k)) continue;
    const want = plain(v);
    if (!from.has(k) || !sameFields(plain(from.get(k)), want)) out.set[k] = cloneJson(want);
  }
  for (const k of from.keys()) if (!to.has(k) && !skip.includes(k)) out.clear.push(k);
  return out;
}

const some = (c: KeysChange): boolean => c.clear.length > 0 || Object.keys(c.set).length > 0;

/** What makes the document `from` hold what `to` does. The project's name and its dates are no part of it. */
export function diffDocs(from: SceneDoc, to: SceneDoc): DocPatch {
  const patch: DocPatch = { keys: {}, blocks: {} };
  for (const name of PLAIN_MAPS) {
    if (name === 'meta') continue;
    const c = keysBetween(from.map(name), to.map(name));
    if (some(c)) patch.keys[name] = c;
  }
  for (const kind of BLOCK_KINDS) {
    const [a, b] = [from.map(kind) as Y.Map<Y.Map<unknown>>, to.map(kind) as Y.Map<Y.Map<unknown>>];
    const changes: Record<string, BlockChange> = {};
    for (const [id, record] of b) {
      const had = a.get(id);
      if (!had) {
        changes[id] = { add: cloneJson(Object.fromEntries([...record].map(([k, v]) => [k, plain(v)]))) };
        continue;
      }
      const c = keysBetween(had, record, ['id']);
      if (some(c)) changes[id] = c;
    }
    for (const id of a.keys()) if (!b.has(id)) changes[id] = null;
    if (Object.keys(changes).length) patch.blocks[kind] = changes;
  }
  const script = to.getScript();
  if (script !== from.getScript()) patch.script = script;
  return patch;
}

export const patchIsEmpty = (p: DocPatch): boolean =>
  p.script === undefined && !Object.keys(p.keys).length && !Object.keys(p.blocks).length;

/** How many records a patch writes, and how many it takes away. */
export function patchSize(p: DocPatch): { written: number; removed: number } {
  let written = p.script === undefined ? 0 : 1;
  let removed = 0;
  for (const c of Object.values(p.keys)) {
    written += Object.keys(c.set).length;
    removed += c.clear.length;
  }
  for (const kind of Object.values(p.blocks))
    for (const c of Object.values(kind))
      if (c) written++;
      else removed++;
  return { written, removed };
}

/** Fields that several people write into at once: lists of their own kind (the strokes of a painted mesh). */
const LISTS: Readonly<Partial<Record<DatablockKind, string>>> = { meshes: 'paint_strokes' };

/**
 * Writes a patch, in one transaction with `origin`: one step for whoever undoes it. What others have changed since it
 * was worked out, in records it does not name, stays.
 */
export function applyPatch(doc: SceneDoc, patch: DocPatch, origin: unknown = doc.origin): void {
  doc.transact(() => {
    for (const kind of BLOCK_KINDS) {
      const changes = patch.blocks[kind];
      if (changes) applyBlocks(doc, kind, changes);
    }
    for (const name of PLAIN_MAPS) {
      const c = patch.keys[name];
      if (!c) continue;
      const map = doc.map(name) as Y.Map<unknown>;
      for (const k of c.clear) if (map.has(k)) map.delete(k);
      for (const [k, v] of Object.entries(c.set)) map.set(k, cloneJson(v));
    }
    if (patch.script !== undefined) doc.setScript(patch.script);
  }, origin);
}

function applyBlocks(doc: SceneDoc, kind: DatablockKind, changes: Record<string, BlockChange>): void {
  const map = doc.map(kind) as Y.Map<Y.Map<unknown>>;
  const write = (y: Y.Map<unknown>, fields: Record<string, unknown>) => {
    for (const [k, v] of Object.entries(fields))
      if (k === LISTS[kind] && Array.isArray(v)) y.set(k, Y.Array.from(cloneJson(v) as object[]));
      else y.set(k, v instanceof Uint8Array ? v.slice() : cloneJson(v));
  };
  const named = new Set<string>();
  for (const [id, c] of Object.entries(changes)) {
    const y = map.get(id);
    if (!c) {
      if (y) map.delete(id);
    } else if ('add' in c) {
      const fresh = y ?? new Y.Map<unknown>();
      if (!y) map.set(id, fresh);
      write(fresh, { ...c.add, id });
      named.add(id);
    } else if (y) {
      for (const k of c.clear) if (y.has(k)) y.delete(k);
      write(y, c.set);
      if ('name' in c.set) named.add(id);
    }
  }
  if (!named.size) return;
  // names are one of a kind: somebody may have given one of them away meanwhile
  const taken = new Set<string>();
  for (const [id, y] of map) if (!named.has(id)) taken.add(String(y.get('name') ?? ''));
  for (const id of named) {
    const y = map.get(id)!;
    const name = String(y.get('name') ?? '');
    const free = uniqueName(name, taken);
    if (free !== name) y.set('name', free);
    taken.add(free);
  }
}

// ---------------------------------------------------------------- as bytes

const VERSION = 2;

const keysSchema = z.strictObject({ set: z.record(z.string(), z.unknown()), clear: z.array(z.string()) });
const blockSchema = z.union([
  z.null(),
  z.strictObject({ add: z.record(z.string(), z.unknown()) }),
  keysSchema,
]);
const patchSchema = z.strictObject({
  keys: z.partialRecord(z.enum(PLAIN_MAPS.filter((m) => m !== 'meta')), keysSchema),
  blocks: z.partialRecord(z.enum(BLOCK_KINDS), z.record(z.string(), blockSchema)),
  script: z.string().optional(),
});

/** A patch of `project` with what is to be told of it, as bytes: a mesh in them is no longer than it is. */
export function packPatch(patch: DocPatch, told: unknown, project: string): Uint8Array {
  const content = encoding.encode((enc) => {
    encoding.writeAny(enc, cloneJson(patch) as never);
    encoding.writeAny(enc, cloneJson(told) as never);
  });
  return encoding.encode((enc) => {
    encoding.writeVarUint(enc, VERSION);
    encoding.writeVarString(enc, project);
    encoding.writeVarString(enc, new ContentHash().bytes(content).digest());
    encoding.writeVarUint8Array(enc, content);
  });
}

/** What packPatch wrote for `project`; throws when it is damaged, or for another one, as it must not be written. */
export function readPatch<T = unknown>(bytes: Uint8Array, project: string): { patch: DocPatch; told: T } {
  if (!bytes.length) throw new Error(DAMAGED);
  const dec = decoding.createDecoder(bytes);
  if (decoding.readVarUint(dec) !== VERSION)
    throw new Error('This change was written by another version of the editor: load the page again');
  let of: string;
  let patch: DocPatch;
  let told: T;
  try {
    of = decoding.readVarString(dec);
    const hash = decoding.readVarString(dec);
    const content = decoding.readVarUint8Array(dec);
    if (decoding.hasContent(dec) || new ContentHash().bytes(content).digest() !== hash)
      throw new Error(DAMAGED);
    const inner = decoding.createDecoder(content);
    patch = patchSchema.parse(decoding.readAny(inner)) as DocPatch;
    told = decoding.readAny(inner) as T;
  } catch {
    throw new Error(DAMAGED);
  }
  if (of !== project) throw new Error('This change is for another project: nothing was written');
  return { patch, told };
}

const DAMAGED = 'The change did not arrive whole: nothing was written, try again';
