import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import type { PcmSound } from '@3d-editor/core';

/*
 * The sounds a film's mix is made of, kept between listenings and exports beside the kept pictures of its
 * project (picture-store.ts cleans both): `<dir>/sounds/<key>`, sample for sample. The key is what a sound
 * is made from (recipe, seed, the room it is heard in) and the version of the program that makes it. Render
 * processes read and write them.
 */

const MAGIC = 0x46533031; // FS01
const HEADER = 16;

export interface SoundStore {
  /** The sound of `key` (core `FilmMixerOptions.keep`): the kept one, else the one `make` makes. */
  keep: (key: string, make: () => PcmSound) => PcmSound;
  /** Sounds newly kept: the next one who asks has them. */
  readonly stored: number;
}

export interface SoundStoreOptions {
  /** The folder of the project's kept pictures. */
  dir: string;
  /** Names the program that makes the sounds. */
  version: string;
  read: boolean;
  write: boolean;
}

export function soundStore(o: SoundStoreOptions): SoundStore {
  let stored = 0;
  return {
    get stored() {
      return stored;
    },
    keep(key, make) {
      const name = createHash('sha256').update(`${o.version}\n${key}`).digest('hex').slice(0, 32);
      const file = path.join(o.dir, 'sounds', name);
      const had = o.read ? readSound(file) : null;
      if (had) return had;
      const sound = make();
      if (o.write)
        try {
          writeSound(file, sound);
          stored++;
        } catch {
          // a full disk: it is made again the next time
        }
      return sound;
    },
  };
}

function writeSound(file: string, s: PcmSound): void {
  const length = s.channels[0].length;
  const head = Buffer.alloc(HEADER);
  const body = Buffer.concat(s.channels.map((c) => Buffer.from(c.buffer, c.byteOffset, c.byteLength)));
  head.writeUInt32LE(MAGIC, 0);
  head.writeUInt32LE(s.rate * 4 + s.channels.length, 4);
  head.writeUInt32LE(length, 8);
  head.writeUInt32LE(zlib.crc32(body), 12);
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  try {
    writeFileSync(tmp, Buffer.concat([head, body]));
    renameSync(tmp, file);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw err;
  }
}

/** The kept sound, null when there is none (or it is damaged); reading it counts as its use. */
function readSound(file: string): PcmSound | null {
  let b: Buffer;
  try {
    b = readFileSync(file);
  } catch {
    return null;
  }
  const count = b.length >= HEADER ? b.readUInt32LE(4) % 4 : 0;
  const length = count ? b.readUInt32LE(8) : 0;
  const body = b.subarray(HEADER);
  if (
    !count ||
    b.readUInt32LE(0) !== MAGIC ||
    body.length !== count * length * 4 ||
    zlib.crc32(body) !== b.readUInt32LE(12)
  ) {
    rmSync(file, { force: true });
    return null;
  }
  const now = new Date();
  try {
    utimesSync(file, now, now);
  } catch {
    // deleted at this moment: used all the same
  }
  const all = new Float32Array(body.buffer.slice(body.byteOffset, body.byteOffset + body.length));
  return {
    rate: Math.floor(b.readUInt32LE(4) / 4),
    channels: Array.from({ length: count }, (_, c) => all.subarray(c * length, (c + 1) * length)),
  };
}
