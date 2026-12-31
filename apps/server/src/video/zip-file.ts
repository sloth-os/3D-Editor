import { open } from 'node:fs/promises';

/*
 * ZIP archives written entry by entry, without packing: their entries (OpenEXR pictures) are packed already.
 * Without the ZIP64 extension, which not every program that opens archives knows: at most 4 GB each.
 */

/** Bytes an archive may have, and entries: the format's own limits, less room for what goes round the data. */
const MAX_BYTES = 0xffffffff - 2 ** 20;
const MAX_ENTRIES = 0xfffe;

interface Entry {
  name: Uint8Array;
  crc: number;
  bytes: number;
  /** Where its header lies. */
  at: number;
}

/** Names are UTF-8. */
const UTF8 = 0x0800;

/** Date and time as the format has them: two seconds exact, from 1980 on. */
function dosTime(d: Date): [time: number, date: number] {
  if (d.getFullYear() < 1980) return [0, 0x21];
  return [
    (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1),
    ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  ];
}

/** `[bytes, value]` one after another, little endian. */
function fields(...list: [2 | 4, number][]): Uint8Array {
  const out = new DataView(new ArrayBuffer(list.reduce((n, [bytes]) => n + bytes, 0)));
  let at = 0;
  for (const [bytes, v] of list) {
    if (bytes === 2) out.setUint16(at, v, true);
    else out.setUint32(at, v, true);
    at += bytes;
  }
  return new Uint8Array(out.buffer);
}

export class ZipFile {
  private readonly entries: Entry[] = [];
  private at = 0;
  /** Bytes of the list of contents at the end. */
  private list = 0;
  private closed = false;

  private constructor(
    readonly path: string,
    private readonly file: Awaited<ReturnType<typeof open>>,
    private readonly time: [number, number],
    private readonly limit: number,
  ) {}

  /** `date`: when its entries were made; `limit`: bytes it may have. */
  static async create(path: string, date = new Date(), limit = MAX_BYTES): Promise<ZipFile> {
    return new ZipFile(path, await open(path, 'w'), dosTime(date), Math.min(limit, MAX_BYTES));
  }

  /** Whether an entry of this many bytes still fits. */
  fits(bytes: number): boolean {
    return this.entries.length < MAX_ENTRIES && this.at + this.list + bytes <= this.limit;
  }

  private header(e: Entry): [2 | 4, number][] {
    return [
      ...([10, UTF8, 0] as const).map((v): [2, number] => [2, v]),
      ...this.time.map((v): [2, number] => [2, v]),
      ...([e.crc, e.bytes, e.bytes] as const).map((v): [4, number] => [4, v]),
      ...([e.name.length, 0] as const).map((v): [2, number] => [2, v]),
    ];
  }

  /** Adds a file. `crc`: the CRC-32 of its bytes. */
  async add(name: string, bytes: Uint8Array, crc: number): Promise<void> {
    if (!this.fits(bytes.length)) throw new Error(`${name} does not fit into the archive`);
    const e: Entry = { name: new TextEncoder().encode(name), crc, bytes: bytes.length, at: this.at };
    const head = fields([4, 0x04034b50], ...this.header(e));
    await this.write(head, e.name, bytes);
    this.entries.push(e);
    this.list += 46 + e.name.length;
  }

  private async write(...parts: Uint8Array[]): Promise<void> {
    const n = parts.reduce((sum, p) => sum + p.length, 0);
    const { bytesWritten } = await this.file.writev(parts);
    // (a disk that is full writes less than it is given before it fails)
    if (bytesWritten !== n)
      throw new Error(`the archive could not be written (${bytesWritten} of ${n} bytes)`);
    this.at += n;
  }

  /** Writes the list of contents: only now it is an archive. */
  async close(): Promise<void> {
    if (this.closed) return;
    const start = this.at;
    for (const e of this.entries)
      await this.write(
        fields([4, 0x02014b50], [2, 20], ...this.header(e), [2, 0], [2, 0], [2, 0], [4, 0], [4, e.at]),
        e.name,
      );
    const n = this.entries.length;
    await this.write(
      fields([4, 0x06054b50], [2, 0], [2, 0], [2, n], [2, n], [4, this.at - start], [4, start], [2, 0]),
    );
    await this.leave();
  }

  /** Closes the file as it is: an export that was stopped deletes it. */
  async leave(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    await this.file.close();
  }
}
