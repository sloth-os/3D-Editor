import * as Y from 'yjs';
import { SceneDoc } from '../doc/scene-doc';
import { briefRecord } from './brief/record';
import { CONTAINER_PREFIX_BYTES, ContainerError, writeContainer } from './container/framing';
import { UNPACKS_TO_FEWER, UNPACKS_TO_MORE, gunzipBounded, gzipDeterministic } from './container/gzip';

/*
 * The desk state (docs/embedding.md, "The desk state"): the opaque bytes a host stores for a scene
 * and gives back in the next `open` (format '3d-editor.desk-state', version 1, at most 64 MiB). Its
 * data is the desk's own container (the framing of desk/container, which library unit files use too):
 *
 *   bytes 0–7    magic "3DDESK\r\n"
 *   byte  8      container version: 1, or 2 when the document holds instances of library units
 *   byte  9      compression of the payload: 0 none, 1 gzip
 *   bytes 10–11  0
 *   bytes 12–15  header length (uint32, little-endian)
 *   header       UTF-8 JSON: {sceneId, lineage, shots, deskVersion, updateBytes}
 *   payload      the scene's Yjs document (Y.encodeStateAsUpdate), gzipped or as it is
 *
 * What every reader and writer of a state shares lives here: the format and its limits, the header,
 * the lineage of a staging (a random id written into the document's meta when a brief is staged:
 * desks merge a state with a local copy only when both have the same lineage, the same Yjs history),
 * reading the header without the payload, writing the container, and the check that a state's
 * document holds a staging of its scene. The browser's desk (apps/web/src/embed/state.ts) packs and
 * unpacks with CompressionStream and DecompressionStream where it has them, and with the functions
 * here where it has not; packDeskState and unpackDeskState do it synchronously with fflate, as the
 * server's desk_state_export and desk_state_import do:
 *
 * - The same update and header give the same bytes: the header holds no time and its keys come in
 *   one order, and the gzip is fflate's at level 6 with the header bytes a browser's
 *   CompressionStream varies (time, level hint, system) written as zeros and "unknown" (255).
 * - Unpacking is bounded: the payload goes into fflate in 4 KiB slices and what comes out is copied,
 *   as it comes, into one buffer of the header's `updateBytes` (itself at most 256 MiB); past that it
 *   stops and the state does not read.
 * - A state reads only when its document holds a staging of its scene, with the lineage its header
 *   names (or none).
 * - Container version 2 is version 1's layout, written exactly when the document holds an instance of
 *   a library unit: a desk from before units reads only version 1 and answers such a state with
 *   state_unreadable, so it never opens a scene of units it does not know as a plain one.
 *
 * Every desk reads what any desk or server writes. Pure core: no DOM, no Node API.
 */

/** The format and version of the desk state desks and servers write and read. */
export const DESK_STATE_FORMAT = '3d-editor.desk-state';
export const DESK_STATE_VERSION = 1;
/** Bytes a desk state's data may have at most (64 MiB). */
export const MAX_STATE_BYTES = 64 * 1024 * 1024;

/** The container's first bytes: "3DDESK\r\n". */
export const STATE_MAGIC = new Uint8Array([0x33, 0x44, 0x44, 0x45, 0x53, 0x4b, 0x0d, 0x0a]);
/** The container version of a state whose document holds no instance of a library unit. */
export const CONTAINER_VERSION = 1;
/** The container version of a state whose document holds instances of library units. */
export const UNITS_CONTAINER_VERSION = 2;
/** The container versions read. */
export const CONTAINER_VERSIONS: readonly number[] = [CONTAINER_VERSION, UNITS_CONTAINER_VERSION];
/** Largest header (JSON) a state may have. */
export const MAX_HEADER_BYTES = 64 * 1024;
/** Largest document (the Yjs update, unpacked) a state may hold: 256 MiB. */
export const MAX_UPDATE_BYTES = 256 * 1024 * 1024;
/** The header's keys, in the order they are written. */
export const STATE_HEADER_KEYS = ['sceneId', 'lineage', 'shots', 'deskVersion', 'updateBytes'] as const;

/** The document's meta key holding the lineage of its staging. */
export const LINEAGE_KEY = 'desk_lineage';

export interface StateHeader {
  /** The host's scene id. */
  sceneId: string;
  /** The staging the document comes from (see LINEAGE_KEY). */
  lineage: string;
  /** Shots of the document. */
  shots: number;
  /** The desk (or server) that wrote the state (a state of an older desk may also carry `savedAt`: not read). */
  deskVersion: string;
  /** Bytes of the Yjs update before compression. */
  updateBytes: number;
}

/** How a state's payload is stored. */
export type StateCodec = 'gzip' | null;

/** Why a state cannot be applied (a desk then reports state_unreadable). */
export class StateUnreadable extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StateUnreadable';
  }
}

const mib = (bytes: number) => (bytes / 1024 / 1024).toFixed(1);

/**
 * Why a state cannot be written: its data would be over 64 MiB, or the scene's document over the
 * 256 MiB a state may unpack to.
 */
export class StateTooLarge extends Error {
  constructor(
    readonly bytes: number,
    readonly limit: number = MAX_STATE_BYTES,
  ) {
    super(
      limit === MAX_STATE_BYTES
        ? `The desk state would be ${mib(bytes)} MiB, over the ${MAX_STATE_BYTES / 1024 / 1024} MiB a state may have`
        : `The scene's document is ${mib(bytes)} MiB, over the ${limit / 1024 / 1024} MiB a desk state may hold`,
    );
    this.name = 'StateTooLarge';
  }
}

// ---------------------------------------------------------------- the lineage

/** The lineage of a document's staging (null: not staged by a desk). */
export function readLineage(doc: SceneDoc): string | null {
  const v = doc.map('meta').get(LINEAGE_KEY);
  return typeof v === 'string' && v ? v : null;
}

/** Writes the lineage of a document's staging (inside the caller's transaction). */
export function writeLineage(doc: SceneDoc, lineage: string): void {
  doc.map('meta').set(LINEAGE_KEY, lineage);
}

/** A new lineage id: 32 lowercase hex digits (16 random bytes). */
export function newLineage(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

// ---------------------------------------------------------------- the container

/** A header with exactly the keys of STATE_HEADER_KEYS, in their order: `header` with the update's length. */
export function stateHeaderOf(header: Omit<StateHeader, 'updateBytes'>, updateBytes: number): StateHeader {
  return {
    sceneId: header.sceneId,
    lineage: header.lineage,
    shots: header.shots,
    deskVersion: header.deskVersion,
    updateBytes,
  };
}

/**
 * A desk state's data: the container around `payload` (the update as it is, or gzipped with `gzip`)
 * with `header` (stateHeaderOf's keys, in order, and nothing else); version 2 with `units`, else 1.
 * Throws StateTooLarge when the data would be over 64 MiB.
 */
export function writeDeskState(
  payload: Uint8Array,
  header: StateHeader,
  o: { gzip: boolean; units?: boolean },
): Uint8Array {
  const headerBytes = new TextEncoder().encode(JSON.stringify(stateHeaderOf(header, header.updateBytes)));
  const total = CONTAINER_PREFIX_BYTES + headerBytes.length + payload.length;
  if (total > MAX_STATE_BYTES) throw new StateTooLarge(total);
  return writeContainer({
    magic: STATE_MAGIC,
    version: o.units ? UNITS_CONTAINER_VERSION : CONTAINER_VERSION,
    codec: o.gzip ? 'gzip' : null,
    header: headerBytes,
    payload,
  });
}

function isHeader(v: unknown): v is StateHeader {
  const h = v as StateHeader;
  return (
    !!h &&
    typeof h === 'object' &&
    typeof h.sceneId === 'string' &&
    typeof h.lineage === 'string' &&
    h.lineage.length > 0 &&
    typeof h.updateBytes === 'number' &&
    Number.isInteger(h.updateBytes) &&
    h.updateBytes >= 0
  );
}

/**
 * The header of a state's data, without its payload; throws StateUnreadable. `versions`: the
 * container versions read (CONTAINER_VERSIONS; a desk from before library units read only 1).
 */
export function readStateHeader(
  bytes: Uint8Array,
  versions: readonly number[] = CONTAINER_VERSIONS,
): {
  header: StateHeader;
  codec: StateCodec;
  payload: Uint8Array;
} {
  if (bytes.length < CONTAINER_PREFIX_BYTES || STATE_MAGIC.some((b, i) => bytes[i] !== b))
    throw new StateUnreadable('the desk state is not one this desk wrote');
  if (!versions.includes(bytes[8]))
    throw new StateUnreadable(
      `the desk state's container is version ${bytes[8]}, this desk reads ${versions.join(' and ')}`,
    );
  if (bytes[9] !== 0 && bytes[9] !== 1)
    throw new StateUnreadable('the desk state is compressed in an unknown way');
  const headerLength = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(12, true);
  if (headerLength > MAX_HEADER_BYTES)
    throw new StateUnreadable(`the desk state's header is over ${MAX_HEADER_BYTES / 1024} KiB`);
  if (CONTAINER_PREFIX_BYTES + headerLength > bytes.length)
    throw new StateUnreadable('the desk state is cut short');
  let header: unknown;
  try {
    header = JSON.parse(
      new TextDecoder('utf-8', { fatal: true }).decode(
        bytes.subarray(CONTAINER_PREFIX_BYTES, CONTAINER_PREFIX_BYTES + headerLength),
      ),
    );
  } catch {
    throw new StateUnreadable("the desk state's header does not read");
  }
  if (!isHeader(header)) throw new StateUnreadable("the desk state's header lacks its scene or lineage");
  if (header.updateBytes > MAX_UPDATE_BYTES)
    throw new StateUnreadable(
      `the desk state says it unpacks to ${mib(header.updateBytes)} MiB, over the ${MAX_UPDATE_BYTES / 1024 / 1024} MiB a state may hold`,
    );
  return {
    header,
    codec: bytes[9] === 1 ? 'gzip' : null,
    payload: bytes.subarray(CONTAINER_PREFIX_BYTES + headerLength),
  };
}

/**
 * A gzipped payload unpacked into one buffer of exactly `limit` bytes (the header's updateBytes), in
 * 4 KiB slices with fflate, its CRC-32 and size checked (desk/container gunzipBounded). Throws
 * StateUnreadable: it unpacks to more than it says, is cut short, does not unpack, or would unpack to
 * more than `holder` ('this runtime', 'this browser') can hold.
 */
export function gunzipDeskState(payload: Uint8Array, limit: number, holder = 'this runtime'): Uint8Array {
  try {
    return gunzipBounded(payload, limit);
  } catch (err) {
    if (!(err instanceof ContainerError)) throw new StateUnreadable('the desk state does not unpack');
    if (err.code === 'too_large')
      throw new StateUnreadable(`the desk state unpacks to ${mib(limit)} MiB, more than ${holder} can hold`);
    if (err.message === UNPACKS_TO_MORE)
      throw new StateUnreadable('the desk state unpacks to more than it says');
    if (err.message === UNPACKS_TO_FEWER) throw new StateUnreadable('the desk state is cut short');
    throw new StateUnreadable('the desk state does not unpack');
  }
}

/**
 * Checks that `update` (a state's document, unpacked) reads as a document holding a staging of scene
 * `sceneId` (its brief record) whose lineage is the header's, or that has none. Returns the lineage of
 * the staging (the header's when the document has none) and, with `snapshot`, what the document holds
 * (its state vector and deletions, to tell whether another equals it). Throws StateUnreadable. The
 * document read for the check is let go before it returns.
 */
export function checkStateDocument(
  update: Uint8Array,
  header: Pick<StateHeader, 'lineage'>,
  sceneId: string,
  o: { snapshot?: boolean } = {},
): { lineage: string; snapshot: Y.Snapshot | null } {
  let probe: SceneDoc;
  try {
    probe = SceneDoc.fromUpdate(update);
  } catch {
    throw new StateUnreadable("the desk state's scene does not read");
  }
  try {
    if (briefRecord(probe)?.sceneId !== sceneId)
      throw new StateUnreadable('the desk state holds no staging of this scene');
    const lineage = readLineage(probe);
    if (lineage !== null && lineage !== header.lineage)
      throw new StateUnreadable("the desk state's header does not match its scene");
    return { lineage: lineage ?? header.lineage, snapshot: o.snapshot ? Y.snapshot(probe.ydoc) : null };
  } finally {
    probe.destroy();
    probe.ydoc.destroy();
  }
}

// ---------------------------------------------------------------- packing and unpacking with fflate

/**
 * Packs a document's update into a desk state's data, gzipped with fflate: the same update and header
 * give the same bytes. `units`: the document holds instances of library units (container version 2,
 * else 1; core's docHasUnitInstances tells). Throws StateTooLarge when the update is over 256 MiB or
 * the data would be over 64 MiB. Synchronous.
 */
export function packDeskState(
  update: Uint8Array,
  header: Omit<StateHeader, 'updateBytes'>,
  opts: { units?: boolean } = {},
): Uint8Array {
  if (update.length > MAX_UPDATE_BYTES) throw new StateTooLarge(update.length, MAX_UPDATE_BYTES);
  return writeDeskState(gzipDeterministic(update), stateHeaderOf(header, update.length), {
    gzip: true,
    units: opts.units,
  });
}

/** A state as a host gives it back (the contract's DeskState: any format and version, its data as bytes). */
export interface GivenDeskState {
  format: string;
  version: number;
  data: ArrayBuffer | ArrayBufferView;
}

/** A state read for a scene (unpackDeskState). */
export interface UnpackedDeskState {
  header: StateHeader;
  /** The scene's document (a Yjs update). */
  update: Uint8Array;
  /** The lineage of the document's staging (the header's when the document names none). */
  lineage: string;
  /** The container version (2: the document holds instances of library units). */
  container: number;
}

/** Throws StateUnreadable unless a given state's format and version are the ones desks write. */
export function checkStateFormat(state: Pick<GivenDeskState, 'format' | 'version'>): void {
  if (state.format !== DESK_STATE_FORMAT)
    throw new StateUnreadable(`the desk state's format is '${state.format}', not '${DESK_STATE_FORMAT}'`);
  if (state.version !== DESK_STATE_VERSION)
    throw new StateUnreadable(
      `the desk state is version ${state.version}; this desk reads ${DESK_STATE_VERSION}`,
    );
}

/** The bytes of a state's data (a view, not a copy), its format and version checked; throws StateUnreadable. */
export function givenStateBytes(state: GivenDeskState): Uint8Array {
  checkStateFormat(state);
  const d = state.data;
  return ArrayBuffer.isView(d)
    ? new Uint8Array(d.buffer, d.byteOffset, d.byteLength)
    : new Uint8Array(d as ArrayBuffer);
}

/**
 * A desk state read for scene `sceneId` (default: the scene its header names), synchronously with
 * fflate and bounded: its data's bytes, or the state as a host gives it (then its format and version
 * are checked). Throws StateUnreadable (with the reason) for another format or version, data over
 * 64 MiB, data no desk wrote (another magic, a container version not read, an unknown compression, a
 * header over 64 KiB, cut short, without its scene or lineage, claiming more than 256 MiB), another
 * scene's state, a payload that does not unpack, unpacks to more than its header says or is cut
 * short, an update that does not read as a document, a document with no staging of the scene, or one
 * whose lineage is not its header's: the rules the browser's decodeDeskState reads by.
 */
export function unpackDeskState(
  state: Uint8Array | GivenDeskState,
  opts: { sceneId?: string } = {},
): UnpackedDeskState {
  const bytes = ArrayBuffer.isView(state)
    ? new Uint8Array(state.buffer, state.byteOffset, state.byteLength)
    : givenStateBytes(state);
  if (bytes.length > MAX_STATE_BYTES) throw new StateUnreadable('the desk state is over 64 MiB');
  const { header, codec, payload } = readStateHeader(bytes);
  const sceneId = opts.sceneId ?? header.sceneId;
  if (header.sceneId !== sceneId)
    throw new StateUnreadable(`the desk state belongs to scene '${header.sceneId}', not '${sceneId}'`);
  let update: Uint8Array;
  if (codec === 'gzip') update = gunzipDeskState(payload, header.updateBytes);
  else if (payload.length > header.updateBytes)
    throw new StateUnreadable('the desk state unpacks to more than it says');
  else update = payload.slice();
  if (update.length !== header.updateBytes) throw new StateUnreadable('the desk state is cut short');
  const { lineage } = checkStateDocument(update, header, sceneId);
  return { header, update, lineage, container: bytes[8] };
}
