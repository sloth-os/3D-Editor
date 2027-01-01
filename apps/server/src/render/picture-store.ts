import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { readdir, readFile, rm, rmdir, stat, statfs } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import { lightFromBytes, lightToBytes, type KeptLight, type LightHead } from '@3d-editor/core';

/*
 * The pictures of a film's shots, kept between exports (docs/film-export.md): one file per picture under
 * the key of what it was drawn from (core `shotPictureKey`), `<root>/<project>/<first two digits>/<key>`,
 * without loss, and beside them as `<key>.light` the light they were finished from, which another look
 * starts with (core `KeptLight`). Render processes read and write them, so that a kept picture never passes through the
 * server; the server only deletes those of projects that are gone, and the ones used longest ago when all
 * of them take more than their limit (FILM_CACHE_MB). The time a file was last changed is the time its
 * picture was last used.
 *
 * A file is written under another name and renamed, so a server that stops leaves no half pictures; what
 * cannot be read is drawn again.
 */

/** RGBA8, opaque: a finished picture. */
export interface StoredPicture {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

const MAGIC = 0x46503031; // FP01
const HEADER = 16;
const LIGHT_MAGIC = 0x464c3031; // FL01
const LIGHT = '.light';
/** How the bytes are packed: with zstd where Node has it (22.15 and later), else deflate. */
const DEFLATE = 1;
const ZSTD = 2;

interface Zstd {
  zstdCompressSync?(b: Uint8Array, o?: { params?: Record<number, number> }): Buffer;
  zstdDecompressSync?(b: Uint8Array): Buffer;
}
const zstd = zlib as unknown as Zstd;

const KEY = /^[0-9a-f]{32}$/;

export function pictureFile(dir: string, key: string): string {
  if (!KEY.test(key)) throw new Error(`'${key}' is no picture key`);
  return path.join(dir, key.slice(0, 2), key);
}

/** The file of a picture's light. */
export const lightFile = (dir: string, key: string): string => pictureFile(dir, key) + LIGHT;

function pack(bytes: Uint8Array): { way: number; packed: Uint8Array } {
  return zstd.zstdCompressSync
    ? { way: ZSTD, packed: zstd.zstdCompressSync(bytes) }
    : { way: DEFLATE, packed: zlib.deflateRawSync(bytes, { level: 1 }) };
}

function unpack(way: number, packed: Uint8Array): Uint8Array {
  if (way === ZSTD && !zstd.zstdDecompressSync) throw new Error('packed by a later Node');
  return way === ZSTD ? zstd.zstdDecompressSync!(packed) : zlib.inflateRawSync(packed);
}

/**
 * RGB planes, each byte as the difference to the one on its left (the first of a row: above it): what is
 * even becomes runs of small numbers, which pack well.
 */
function toPlanes(p: StoredPicture): Uint8Array {
  const { width: w, height: h, data } = p;
  const n = w * h;
  const out = new Uint8Array(n * 3);
  for (let c = 0; c < 3; c++) {
    const at = c * n;
    for (let y = 0; y < h; y++) {
      const row = y * w;
      let last = y ? data[(row - w) * 4 + c] : 0;
      for (let x = 0; x < w; x++) {
        const v = data[(row + x) * 4 + c];
        out[at + row + x] = v - last;
        last = v;
      }
    }
  }
  return out;
}

function fromPlanes(b: Uint8Array, w: number, h: number): StoredPicture {
  const n = w * h;
  const data = new Uint8ClampedArray(n * 4);
  const bytes = new Uint8Array(data.buffer);
  for (let c = 0; c < 3; c++) {
    const at = c * n;
    for (let y = 0; y < h; y++) {
      const row = y * w;
      let last = y ? bytes[(row - w) * 4 + c] : 0;
      for (let x = 0; x < w; x++) {
        last = (last + b[at + row + x]) & 255;
        bytes[(row + x) * 4 + c] = last;
      }
    }
  }
  for (let i = 3; i < bytes.length; i += 4) bytes[i] = 255;
  return { width: w, height: h, data };
}

export function packPicture(p: StoredPicture): Uint8Array {
  const { way, packed } = pack(toPlanes(p));
  const out = Buffer.alloc(HEADER + packed.length);
  out.writeUInt32LE(MAGIC, 0);
  out.writeUInt16LE(p.width, 4);
  out.writeUInt16LE(p.height, 6);
  out.writeUInt32LE(way, 8);
  out.writeUInt32LE(check(packed), 12);
  out.set(packed, HEADER);
  return out;
}

/** The picture of a file; throws when it is not whole. */
export function unpackPicture(b: Uint8Array): StoredPicture {
  const v = Buffer.from(b.buffer, b.byteOffset, b.byteLength);
  if (v.length < HEADER || v.readUInt32LE(0) !== MAGIC) throw new Error('no kept picture');
  const [width, height] = [v.readUInt16LE(4), v.readUInt16LE(6)];
  const packed = v.subarray(HEADER);
  if (check(packed) !== v.readUInt32LE(12)) throw new Error('a damaged picture');
  const planes = unpack(v.readUInt32LE(8), packed);
  if (planes.length !== width * height * 3) throw new Error('a picture of another size');
  return fromPlanes(planes, width, height);
}

export function packLight(l: KeptLight): Uint8Array {
  const { head, body } = lightToBytes(l);
  const { way, packed } = pack(body);
  const words = Buffer.from(JSON.stringify(head));
  const out = Buffer.alloc(HEADER + words.length + packed.length);
  out.writeUInt32LE(LIGHT_MAGIC, 0);
  out.writeUInt32LE(words.length, 4);
  out.writeUInt32LE(way, 8);
  out.set(words, HEADER);
  out.set(packed, HEADER + words.length);
  out.writeUInt32LE(check(out.subarray(HEADER)), 12);
  return out;
}

/** The light of a file; throws when it is not whole. */
export function unpackLight(b: Uint8Array): KeptLight {
  const v = Buffer.from(b.buffer, b.byteOffset, b.byteLength);
  if (v.length < HEADER || v.readUInt32LE(0) !== LIGHT_MAGIC) throw new Error('no kept light');
  if (check(v.subarray(HEADER)) !== v.readUInt32LE(12)) throw new Error('damaged light');
  const words = HEADER + v.readUInt32LE(4);
  const head = JSON.parse(v.subarray(HEADER, words).toString()) as LightHead;
  return lightFromBytes(head, unpack(v.readUInt32LE(8), v.subarray(words)));
}

const check = (b: Uint8Array): number => zlib.crc32(b);

/** What a file holds, null when there is none (or it is damaged); reading it counts as its use. */
function readKept<T>(file: string, unpacked: (b: Buffer) => T, now: Date): T | null {
  let bytes: Buffer;
  try {
    bytes = readFileSync(file);
  } catch {
    return null;
  }
  try {
    const p = unpacked(bytes);
    try {
      utimesSync(file, now, now);
    } catch {
      // a picture that is deleted at this moment, or a file system without times: used all the same
    }
    return p;
  } catch {
    rmSync(file, { force: true });
    return null;
  }
}

function writeKept(file: string, packed: Uint8Array): number {
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  try {
    writeFileSync(tmp, packed);
    renameSync(tmp, file);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw err;
  }
  return packed.byteLength;
}

/** The kept picture `key`, null when there is none. */
export const readPicture = (dir: string, key: string, now = new Date()): StoredPicture | null =>
  readKept(pictureFile(dir, key), unpackPicture, now);

/** Keeps a picture. Returns its bytes on disk. */
export const writePicture = (dir: string, key: string, p: StoredPicture): number =>
  writeKept(pictureFile(dir, key), packPicture(p));

/** The kept light `key`, null when there is none. */
export const readLight = (dir: string, key: string, now = new Date()): KeptLight | null =>
  readKept(lightFile(dir, key), unpackLight, now);

/** Keeps the light of a picture. Returns its bytes on disk. */
export const writeLight = (dir: string, key: string, l: KeptLight): number =>
  writeKept(lightFile(dir, key), packLight(l));

// ---------------------------------------------------------------------------- the server's side

export interface PictureStoreUse {
  files: number;
  bytes: number;
}

interface Kept {
  project: string;
  file: string;
  bytes: number;
  used: number;
}

async function listKept(root: string): Promise<Kept[]> {
  const out: Kept[] = [];
  const dirs = async (d: string) => {
    try {
      return await readdir(d, { withFileTypes: true });
    } catch {
      return [];
    }
  };
  for (const project of await dirs(root)) {
    if (!project.isDirectory()) continue;
    const at = path.join(root, project.name);
    for (const part of await dirs(at)) {
      if (!part.isDirectory()) continue;
      const files = await dirs(path.join(at, part.name));
      for (const f of files) {
        const file = path.join(at, part.name, f.name);
        const st = await stat(file).catch(() => null);
        if (st?.isFile()) out.push({ project: project.name, file, bytes: st.size, used: st.mtimeMs });
      }
    }
  }
  return out;
}

/** An unfinished file of a process that stopped, once it is this old. */
const STALE_MS = 3_600_000;

/** What goes first: what is of a project that is gone, light (it only saves drawing for another look), the rest. */
const turn = (k: Kept, gone: ReadonlySet<string>): number =>
  gone.has(k.project) ? 0 : k.file.endsWith(LIGHT) ? 1 : 2;

/**
 * Deletes the pictures of projects that are gone (`exists` answers false), the ones used longest ago until
 * all of them take at most `maxBytes` (light before finished pictures), and files left half written. Not while a film is exported, whose
 * pictures are in use: it ends when `stop` says so.
 */
export async function cleanPictures(
  root: string,
  maxBytes: number,
  o: { now?: number; stop?: () => boolean; exists?: (project: string) => Promise<boolean> } = {},
): Promise<PictureStoreUse & { deleted: number; freed: number }> {
  const now = o.now ?? Date.now();
  const found = await listKept(root);
  const gone = new Set<string>();
  for (const project of new Set(found.map((k) => k.project)))
    if (o.exists && !(await o.exists(project))) gone.add(project);
  const kept = found.sort((a, b) => turn(a, gone) - turn(b, gone) || a.used - b.used);
  let bytes = kept.reduce((n, k) => n + k.bytes, 0);
  let files = kept.length;
  let deleted = 0;
  let freed = 0;
  const parents = new Set<string>();
  for (const k of kept) {
    const stale = k.file.endsWith('.tmp') && now - k.used > STALE_MS;
    if (bytes <= maxBytes && !stale && !gone.has(k.project)) continue;
    if (o.stop?.()) break;
    await rm(k.file, { force: true }).catch(() => undefined);
    parents.add(path.dirname(k.file));
    bytes -= k.bytes;
    freed += k.bytes;
    files--;
    deleted++;
  }
  // folders that became empty; the others refuse
  for (const d of parents) {
    await rmdir(d).catch(() => undefined);
    await rmdir(path.dirname(d)).catch(() => undefined);
  }
  return { files, bytes, deleted, freed };
}

/** Free bytes of the disk pictures are kept on (Infinity where it cannot be told). */
export async function freeDisk(dir: string): Promise<number> {
  for (let d = path.resolve(dir); ; d = path.dirname(d)) {
    try {
      const s = await statfs(d);
      return s.bavail * s.bsize;
    } catch {
      if (d === path.dirname(d)) return Infinity;
    }
  }
}

let version: Promise<string> | null = null;

/**
 * Names the renderer the render processes run: a hash of their bundle; in development of the sources of
 * the core. A picture another renderer drew is not taken for this one's.
 */
export function rendererVersion(): Promise<string> {
  return (version ??= (async () => {
    const h = createHash('sha256').update('film pictures 1');
    const bundle = fileURLToPath(new URL('./render-worker.js', import.meta.url));
    const own = await readFile(bundle).catch(() => null);
    if (own) return h.update(own).digest('hex').slice(0, 32);
    const core = fileURLToPath(new URL('../../../../packages/core/src', import.meta.url));
    const files = (await readdir(core, { recursive: true, withFileTypes: true }).catch(() => []))
      .filter((f) => f.isFile() && f.name.endsWith('.ts'))
      .map((f) => path.join(f.parentPath, f.name))
      .sort();
    for (const f of files) {
      const st = await stat(f).catch(() => null);
      h.update(`${path.relative(core, f)} ${st?.size} ${st?.mtimeMs}\n`);
    }
    return h.digest('hex').slice(0, 32);
  })());
}
