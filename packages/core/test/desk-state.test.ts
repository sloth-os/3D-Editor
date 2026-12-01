import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import * as Y from 'yjs';
import { describe, expect, it } from 'vitest';
import { SceneDoc } from '../src/doc/scene-doc';
import { stageBrief, type SceneBrief } from '../src/desk/brief';
import {
  CONTAINER_VERSION,
  DESK_STATE_FORMAT,
  DESK_STATE_VERSION,
  LINEAGE_KEY,
  MAX_HEADER_BYTES,
  MAX_STATE_BYTES,
  MAX_UPDATE_BYTES,
  STATE_HEADER_KEYS,
  STATE_MAGIC,
  StateTooLarge,
  StateUnreadable,
  UNITS_CONTAINER_VERSION,
  newLineage,
  packDeskState,
  readLineage,
  readStateHeader,
  unpackDeskState,
  writeDeskState,
  writeLineage,
} from '../src/desk/state';

/*
 * The desk state in core (desk/state.ts): what the server's desk_state_export and desk_state_import
 * write and read synchronously with fflate. The round trip (the update, its header in key order, the
 * lineage), the same bytes for the same document (the gzip header without time or system), container
 * version 2 with library units, the limits (64 MiB packed, 256 MiB unpacked, a 64 KiB header), and
 * every state that does not read: another format or version, another magic or container version,
 * another scene, a cut or corrupted payload, a gzip bomb (stopped at the header's claim), an update
 * that is no document, a document without a staging of the scene, a lineage that is not the header's.
 * apps/web/test/desk-state-core.test.ts reads them across with the browser's desk.
 */

const BRIEF = (): SceneBrief =>
  structuredClone(
    JSON.parse(readFileSync(new URL('./fixtures/desk-embed/open.json', import.meta.url), 'utf8')).scene,
  );
const SCENE = BRIEF().id;

/** The example brief staged, with lineage `lineage` in its meta, as an update. */
function stagedUpdate(lineage: string | null, brief = BRIEF()): Uint8Array {
  const doc = SceneDoc.create({ empty: true });
  doc.transact(() => {
    stageBrief(doc, brief);
    if (lineage) writeLineage(doc, lineage);
  });
  return Y.encodeStateAsUpdate(doc.ydoc);
}

const header = (over: Partial<{ sceneId: string; lineage: string; shots: number }> = {}) => ({
  sceneId: SCENE,
  lineage: 'lineage-a',
  shots: 2,
  deskVersion: 'test',
  ...over,
});
const same = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i]);

describe('the desk state in core', () => {
  const staged = stagedUpdate('lineage-a');

  it('packs and unpacks a staged document: the update, its header in key order, the lineage', () => {
    const data = packDeskState(staged, header());
    expect([...data.subarray(0, 8)]).toEqual([...STATE_MAGIC]);
    expect(data[8]).toBe(CONTAINER_VERSION);
    expect(data[9]).toBe(1);
    const { header: h, codec } = readStateHeader(data);
    expect(h).toEqual({ ...header(), updateBytes: staged.length });
    expect(codec).toBe('gzip');
    const length = new DataView(data.buffer).getUint32(12, true);
    expect(Object.keys(JSON.parse(new TextDecoder().decode(data.subarray(16, 16 + length))))).toEqual([
      ...STATE_HEADER_KEYS,
    ]);
    const read = unpackDeskState(data, { sceneId: SCENE });
    expect(read.lineage).toBe('lineage-a');
    expect(read.container).toBe(CONTAINER_VERSION);
    expect(same(read.update, staged)).toBe(true);
    expect(readLineage(SceneDoc.fromUpdate(read.update))).toBe('lineage-a');
    // as a host gives it: format, version and the data (a view or an ArrayBuffer)
    const given = { format: DESK_STATE_FORMAT, version: DESK_STATE_VERSION, data };
    expect(same(unpackDeskState(given).update, staged)).toBe(true);
    expect(same(unpackDeskState({ ...given, data: data.slice().buffer }).update, staged)).toBe(true);
    // the scene defaults to the header's
    expect(unpackDeskState(data).header.sceneId).toBe(SCENE);
  });

  it('gives the same bytes for the same update and header, the gzip header without time or system', () => {
    const a = packDeskState(staged, header());
    const b = packDeskState(staged.slice(), header());
    expect(same(a, b)).toBe(true);
    const at = 16 + new DataView(a.buffer).getUint32(12, true);
    expect([...a.subarray(at, at + 10)]).toEqual([0x1f, 0x8b, 8, 0, 0, 0, 0, 0, 0, 255]);
    // only the container version differs with library units
    const units = packDeskState(staged, header(), { units: true });
    expect(units[8]).toBe(UNITS_CONTAINER_VERSION);
    expect([...a].flatMap((x, i) => (x !== units[i] ? [i] : []))).toEqual([8]);
    expect(unpackDeskState(units).container).toBe(UNITS_CONTAINER_VERSION);
  });

  it('reads an uncompressed payload, and a document without a lineage by its header', () => {
    const plain = writeDeskState(staged, { ...header(), updateBytes: staged.length }, { gzip: false });
    expect(plain[9]).toBe(0);
    expect(same(unpackDeskState(plain).update, staged)).toBe(true);
    const none = stagedUpdate(null);
    const read = unpackDeskState(packDeskState(none, header({ lineage: 'none' })));
    expect(read.lineage).toBe('none');
  });

  it('keeps to 64 MiB packed, 256 MiB unpacked and a 64 KiB header', () => {
    const tooBig = (() => {
      try {
        // random bytes do not compress: the data passes 64 MiB
        const big = new Uint8Array(MAX_STATE_BYTES);
        for (let i = 0; i < big.length; i += 65536) crypto.getRandomValues(big.subarray(i, i + 65536));
        return packDeskState(big, header());
      } catch (e) {
        return e;
      }
    })();
    expect(tooBig).toBeInstanceOf(StateTooLarge);
    expect((tooBig as Error).message).toMatch(/over the 64 MiB a state may have/);
    expect(() => packDeskState({ length: MAX_UPDATE_BYTES + 1 } as Uint8Array, header())).toThrow(
      /256 MiB a desk state may hold/,
    );
    expect(() => unpackDeskState(new Uint8Array(MAX_STATE_BYTES + 1))).toThrow(/over 64 MiB/);
    const says = writeDeskState(
      new Uint8Array(32),
      { ...header(), updateBytes: MAX_UPDATE_BYTES + 1 },
      { gzip: true },
    );
    expect(() => unpackDeskState(says)).toThrow(/over the 256 MiB a state may hold/);
    const long = writeDeskState(
      staged,
      { ...header({ lineage: 'x'.repeat(MAX_HEADER_BYTES) }), updateBytes: staged.length },
      { gzip: false },
    );
    expect(() => unpackDeskState(long)).toThrow(/header is over 64 KiB/);
  });

  it('refuses what does not read, as the desk does', () => {
    const data = packDeskState(staged, header());
    const unreadable = (state: Parameters<typeof unpackDeskState>[0], what: RegExp, sceneId?: string) => {
      let err: unknown = null;
      try {
        unpackDeskState(state, sceneId ? { sceneId } : {});
      } catch (e) {
        err = e;
      }
      expect(err, String(what)).toBeInstanceOf(StateUnreadable);
      expect((err as Error).message).toMatch(what);
    };
    const given = { format: DESK_STATE_FORMAT, version: DESK_STATE_VERSION, data };
    unreadable({ ...given, format: 'other.state' }, /format is 'other.state'/);
    unreadable({ ...given, version: 2 }, /version 2; this desk reads 1/);
    unreadable(data, new RegExp(`belongs to scene '${SCENE}', not 'clp_2'`), 'clp_2');
    const magic = data.slice();
    magic[0] = 0;
    unreadable(magic, /not one this desk wrote/);
    const version = data.slice();
    version[8] = 3;
    unreadable(version, /container is version 3, this desk reads 1 and 2/);
    const codec = data.slice();
    codec[9] = 7;
    unreadable(codec, /compressed in an unknown way/);
    unreadable(data.subarray(0, 20), /cut short/);
    unreadable(data.subarray(0, data.length - 5), /does not unpack|cut short/);
    const corrupt = data.slice();
    for (let i = corrupt.length - 20; i < corrupt.length - 2; i++) corrupt[i] ^= 0x5a;
    unreadable(corrupt, /does not unpack|more than it says|cut short/);
    unreadable(new Uint8Array(3), /not one this desk wrote/);
    // a header that claims fewer bytes than the payload holds, or more
    const fewer = writeDeskState(
      data.subarray(16 + new DataView(data.buffer).getUint32(12, true)),
      {
        ...header(),
        updateBytes: staged.length - 1,
      },
      { gzip: true },
    );
    unreadable(fewer, /unpacks to more than it says/);
    const more = writeDeskState(staged, { ...header(), updateBytes: staged.length + 1 }, { gzip: false });
    unreadable(more, /cut short/);
    // not a document, no staging of the scene, another lineage than the header's
    unreadable(
      writeDeskState(new Uint8Array([200, 1, 2, 3, 4, 5]), { ...header(), updateBytes: 6 }, { gzip: false }),
      /scene does not read/,
    );
    unreadable(packDeskState(Y.encodeStateAsUpdate(new Y.Doc()), header()), /holds no staging of this scene/);
    unreadable(
      packDeskState(stagedUpdate('lineage-a', { ...BRIEF(), id: 'clp_other0000000001' }), header()),
      /holds no staging of this scene/,
    );
    unreadable(packDeskState(staged, header({ lineage: 'lineage-b' })), /header does not match its scene/);
    unreadable(packDeskState(staged, header({ lineage: '' })), /scene or lineage/);
  });

  it('stops unpacking a gzip bomb at what its header says', () => {
    // 64 MiB of zeros in about 64 KiB, claiming 1 MiB
    const bomb = new Uint8Array(gzipSync(Buffer.alloc(64 * 1024 * 1024), { level: 9 }));
    const data = writeDeskState(bomb, { ...header(), updateBytes: 1024 * 1024 }, { gzip: true });
    const t0 = performance.now();
    expect(() => unpackDeskState(data)).toThrow(/unpacks to more than it says/);
    // it stopped early (unpacking all 64 MiB takes several times longer)
    expect(performance.now() - t0).toBeLessThan(2000);
  });

  it('names a staging by its lineage', () => {
    const a = newLineage();
    expect(a).toMatch(/^[0-9a-f]{32}$/);
    expect(newLineage()).not.toBe(a);
    const doc = SceneDoc.create({ empty: true });
    expect(readLineage(doc)).toBeNull();
    doc.transact(() => writeLineage(doc, a));
    expect(readLineage(doc)).toBe(a);
    expect(doc.map('meta').get(LINEAGE_KEY)).toBe(a);
  });
});
