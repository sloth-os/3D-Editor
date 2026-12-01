import type * as Y from 'yjs';
import {
  CONTAINER_VERSION,
  CONTAINER_VERSIONS,
  LINEAGE_KEY,
  MAX_HEADER_BYTES,
  MAX_UPDATE_BYTES,
  STATE_HEADER_KEYS,
  STATE_MAGIC,
  StateTooLarge,
  StateUnreadable,
  UNITS_CONTAINER_VERSION,
  checkStateDocument,
  checkStateFormat,
  gunzipDeskState,
  newLineage,
  normalizeGzipHeader,
  readLineage,
  readStateHeader,
  stateHeaderOf,
  writeDeskState,
  writeLineage,
  type StateHeader,
} from '@3d-editor/core';
import {
  DESK_STATE_FORMAT,
  DESK_STATE_VERSION,
  MAX_STATE_BYTES,
  stateBytes,
  type DeskState,
  type GivenState,
} from './protocol';

/*
 * The desk state in the browser (docs/embedding.md, "The desk state"): the opaque bytes a host stores
 * for a scene and gives back in the next `open` (format '3d-editor.desk-state', version 1, at most 64
 * MiB). Its container, header, limits, lineage and the check of its document are core's (desk/state.ts,
 * which the server's desk_state_export and desk_state_import use too), re-exported here:
 *
 *   bytes 0–7    magic "3DDESK\r\n"
 *   byte  8      container version: 1, or 2 when the document holds instances of library units
 *   byte  9      compression of the payload: 0 none, 1 gzip
 *   bytes 10–11  0
 *   bytes 12–15  header length (uint32, little-endian)
 *   header       UTF-8 JSON: {sceneId, lineage, shots, deskVersion, updateBytes}
 *   payload      the scene's Yjs document (Y.encodeStateAsUpdate), gzipped where the browser has
 *                CompressionStream
 *
 * - The header is read without the payload, so a state of another scene is recognized before it
 *   is unpacked. `lineage` names the staging the document comes from (written into the document
 *   when the brief is staged): the desk merges a state with its local copy only when both have the
 *   same lineage (they are the same Yjs history); otherwise the state replaces the copy.
 * - The same document gives the same bytes: the header holds no time and its keys come in one
 *   order, and the gzip header's time, level and system bytes are written as zeros and "unknown"
 *   (a host that de-duplicates states by their digest stores nothing new for an unchanged scene;
 *   the workspace also sends the very bytes it opened from, or sent last, while nothing changed).
 * - Every desk reads what any desk writes: a gzipped payload unpacks with DecompressionStream, or
 *   with fflate (core's gunzipDeskState) where the browser has none (it then writes its own states
 *   uncompressed). A state the server packed (core's packDeskState, fflate) reads the same way.
 * - Unpacking is bounded: the payload goes in 4 KiB slices and the output is copied, as it comes,
 *   into one buffer of the header's `updateBytes` (itself at most 256 MiB); past that it stops and
 *   the state does not read. A small state cannot make the page unpack more than it says, and
 *   unpacking holds that buffer and what one slice unpacks to (≤ ~4 MiB; fflate also keeps its
 *   working copy of it, ≤ ~8 MiB), never the pieces of the whole document beside it.
 * - A state reads only when its document holds a staging of its scene (a probe document is made
 *   from it before anything touches the local copy).
 * - Container version 2 is version 1's layout, written exactly when the document holds an instance
 *   of a library unit (decision 14 of library units): a desk from before units reads only version 1
 *   and answers such a state with state_unreadable, so it never opens a scene of units it does not
 *   know as a plain one. This desk reads both.
 */

export {
  CONTAINER_VERSION,
  CONTAINER_VERSIONS,
  LINEAGE_KEY,
  MAX_HEADER_BYTES,
  MAX_UPDATE_BYTES,
  STATE_HEADER_KEYS,
  STATE_MAGIC,
  StateTooLarge,
  StateUnreadable,
  UNITS_CONTAINER_VERSION,
  newLineage,
  readLineage,
  readStateHeader,
  writeLineage,
  type StateHeader,
};

/**
 * Packed bytes handed to DecompressionStream at a time: a write unpacks in full before the next
 * goes in, and Chromium queues all it gives at once (gzip unpacks at most ~1032 times: ≤ ~4 MiB).
 */
const INFLATE_SLICE = 4 * 1024;

const mib = (bytes: number) => (bytes / 1024 / 1024).toFixed(1);

type Codec = 'gzip' | null;

/** Whether this browser writes gzipped states (CompressionStream). Every desk reads them. */
export function compressesStates(): boolean {
  return typeof CompressionStream === 'function';
}

async function gzip(bytes: Uint8Array): Promise<Uint8Array> {
  const cs = new CompressionStream('gzip');
  const writer = cs.writable.getWriter();
  // a failure rejects the read below; the writer's side is let go
  writer
    .write(bytes as Uint8Array<ArrayBuffer>)
    .then(() => writer.close())
    .catch(() => undefined);
  const out = new Uint8Array(await new Response(cs.readable).arrayBuffer());
  // the same bytes on every system: no time (4–7), no level hint (8), system "unknown" (9); only
  // a header without optional fields (FLG 0, as CompressionStream writes it) is touched
  return normalizeGzipHeader(out);
}

/**
 * The unpacked bytes of a payload, copied as they come into one buffer of `limit` bytes (the size
 * the header claims, made with the first bytes) and refused once they would pass it: no piece is
 * kept once copied (DecompressionStream checks the CRC-32 itself).
 */
class Unpacked {
  private buffer: Uint8Array | null = null;
  total = 0;

  constructor(private readonly limit: number) {}

  add(chunk: Uint8Array): void {
    if (!chunk.length) return;
    if (this.total + chunk.length > this.limit)
      throw new StateUnreadable('the desk state unpacks to more than it says');
    if (!this.buffer) {
      try {
        this.buffer = new Uint8Array(this.limit);
      } catch {
        throw new StateUnreadable(
          `the desk state unpacks to ${mib(this.limit)} MiB, more than this browser can hold`,
        );
      }
    }
    this.buffer.set(chunk, this.total);
    this.total += chunk.length;
  }

  bytes(): Uint8Array {
    return this.buffer ? this.buffer.subarray(0, this.total) : new Uint8Array(0);
  }
}

/** Unpacks with DecompressionStream: written in slices, read and copied as it comes. */
async function gunzipStream(payload: Uint8Array, out: Unpacked): Promise<void> {
  const ds = new DecompressionStream('gzip');
  const writer = ds.writable.getWriter();
  const reader = ds.readable.getReader();
  // one write unpacks in full before the next goes in (the stream waits for the reads below)
  const feed = (async () => {
    for (let at = 0; at < payload.length; at += INFLATE_SLICE) {
      await writer.ready;
      await writer.write(payload.subarray(at, at + INFLATE_SLICE) as Uint8Array<ArrayBuffer>);
    }
    await writer.close();
  })();
  feed.catch(() => undefined);
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      out.add(value as Uint8Array);
    }
    await feed;
  } catch (err) {
    await reader.cancel().catch(() => undefined);
    await writer.abort().catch(() => undefined);
    if (err instanceof StateUnreadable) throw err;
    throw new StateUnreadable('the desk state does not unpack');
  }
}

/**
 * A gzipped payload unpacked to `limit` bytes (StateUnreadable past it, or for bad data): with
 * DecompressionStream, else with fflate in slices (core's gunzipDeskState: one gzip member only, its
 * CRC-32 and size checked, which fflate's stream does not).
 */
async function gunzip(payload: Uint8Array, limit: number): Promise<Uint8Array> {
  if (typeof DecompressionStream !== 'function') return gunzipDeskState(payload, limit, 'this browser');
  const out = new Unpacked(limit);
  await gunzipStream(payload, out);
  return out.bytes();
}

/**
 * Packs a document's update into a desk state (gzipped where the browser can): the same update and
 * header give the same bytes. `units`: the document holds instances of library units (container
 * version 2, else 1). Throws StateTooLarge when the update is over 256 MiB or the data would be
 * over 64 MiB.
 */
export async function encodeDeskState(
  update: Uint8Array,
  header: Omit<StateHeader, 'updateBytes'>,
  opts: { compress?: boolean; units?: boolean } = {},
): Promise<DeskState> {
  if (update.length > MAX_UPDATE_BYTES) throw new StateTooLarge(update.length, MAX_UPDATE_BYTES);
  const codec: Codec = opts.compress === false || !compressesStates() ? null : 'gzip';
  const payload = codec === 'gzip' ? await gzip(update) : update;
  // the header's keys in one order (STATE_HEADER_KEYS), and nothing else; StateTooLarge over 64 MiB
  const out = writeDeskState(payload, stateHeaderOf(header, update.length), {
    gzip: codec === 'gzip',
    units: opts.units,
  });
  return { format: DESK_STATE_FORMAT, version: DESK_STATE_VERSION, data: out.buffer as ArrayBuffer };
}

/** A state read for a scene (decodeDeskState). */
export interface DecodedState {
  header: StateHeader;
  /** The scene's document (a Yjs update). */
  update: Uint8Array;
  /** The lineage of the document's staging. */
  lineage: string;
  /** What the document holds (its state vector and deletions), to tell whether another equals it. */
  snapshot: Y.Snapshot;
}

/**
 * A state a host gave back, read for scene `sceneId`: its header and the document's update. Throws
 * StateUnreadable (with the reason) for another format or version, data this desk did not write,
 * another scene's state, one that does not unpack (or unpacks to more than it says), one whose
 * update does not read, or one whose document holds no staging of the scene.
 */
export async function decodeDeskState(state: GivenState, sceneId: string): Promise<DecodedState> {
  checkStateFormat(state);
  const bytes = stateBytes(state);
  if (bytes.length > MAX_STATE_BYTES) throw new StateUnreadable('the desk state is over 64 MiB');
  const { header, codec, payload } = readStateHeader(bytes);
  if (header.sceneId !== sceneId)
    throw new StateUnreadable(`the desk state belongs to scene '${header.sceneId}', not '${sceneId}'`);
  let update: Uint8Array;
  if (codec === 'gzip') update = await gunzip(payload, header.updateBytes);
  else if (payload.length > header.updateBytes)
    throw new StateUnreadable('the desk state unpacks to more than it says');
  else update = payload.slice();
  if (update.length !== header.updateBytes) throw new StateUnreadable('the desk state is cut short');
  // the update must read as a document holding a staging of this scene before it touches the
  // local copy
  const { lineage, snapshot } = checkStateDocument(update, header, sceneId, { snapshot: true });
  return { header, update, lineage, snapshot: snapshot! };
}

/** How the desk opens a scene from a host's state and its local copy (docs/embedding.md: the merge rule). */
export type RestorePlan =
  /** The state and the local copy come from the same staging: the state is merged into the copy. */
  | 'merge'
  /** The state replaces the local copy (another staging, or none here). */
  | 'replace'
  /** No state to apply: the local copy as it is. */
  | 'local'
  /** Nothing of the scene here, and no state: the brief is staged. */
  | 'stage';

/**
 * The merge rule: a readable state merges with a local copy of the same scene from the same
 * staging (equal lineage); any other readable state replaces the local copy; without one the local
 * copy is used when it holds a staging of the scene, else the brief is staged.
 */
export function restorePlan(
  state: { lineage: string } | null,
  local: { staged: boolean; lineage: string | null },
): RestorePlan {
  if (state)
    return local.staged && local.lineage !== null && local.lineage === state.lineage ? 'merge' : 'replace';
  return local.staged ? 'local' : 'stage';
}
