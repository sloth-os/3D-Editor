import { strFromU8, unzipSync, zipSync } from 'fflate';
import { beforeAll, describe, expect, it } from 'vitest';
import { SceneDoc } from '../src/doc/scene-doc';
import {
  ItemLibrary,
  isOutOfDate,
  listThings,
  findThing,
  openDocument,
  packProjectFile,
  readProjectFile,
  searchItems,
  takeThings,
} from '../src/library';
import { documentBytes } from '../src/library/directory';
import { MemoryFileStore } from '../src/storage/filestore';
import { filmEditor } from './library-fixture';

/* Project files and the library that keeps them (docs/library.md). */

const NOW = new Date('2027-01-01T10:00:00Z');

function lamp(name: string): SceneDoc {
  const e = filmEditor();
  e.ok('mesh.primitive_cube_add', { size: 1 });
  e.doc.updateObject(e.doc.listObjects()[0].id, { name });
  return e.doc;
}

function fileOf(doc: SceneDoc, name: string): Uint8Array {
  const taken = takeThings(doc, [findThing(doc, name)]);
  return packProjectFile(taken.doc.encodeState(), { name, things: taken.things, now: NOW });
}

describe('a project file', () => {
  let doc: SceneDoc;
  let bytes: Uint8Array;
  beforeAll(() => {
    doc = lamp('Lantern');
    bytes = packProjectFile(doc.encodeState(), {
      name: 'My Film',
      picture: Uint8Array.of(1, 2, 3),
      savedWith: 'test',
      now: NOW,
    });
  });

  /** The file with one entry changed. */
  const changed = (entry: string, data: Uint8Array | null): Uint8Array => {
    const files: Record<string, Uint8Array> = unzipSync(bytes);
    if (data) files[entry] = data;
    else delete files[entry];
    return zipSync(files);
  };
  const card = (change: Record<string, unknown>): Uint8Array => {
    const c = JSON.parse(strFromU8(unzipSync(bytes)['project.json'])) as Record<string, unknown>;
    return changed('project.json', new TextEncoder().encode(JSON.stringify({ ...c, ...change })));
  };

  it('holds the whole document, a card and a picture', () => {
    const f = readProjectFile(bytes);
    expect(f.card).toMatchObject({
      format: '3d-editor-project',
      version: 1,
      name: 'My Film',
      saved_with: 'test',
    });
    expect(f.card.things).toBeUndefined();
    expect([...f.picture!]).toEqual([1, 2, 3]);
    const open = openDocument(bytes);
    expect(open.doc.listObjects()).toEqual(doc.listObjects());
    // the stored state of a project opens as well
    expect(openDocument(doc.encodeState()).doc.listObjects()).toEqual(doc.listObjects());
  });

  it('says how large it is before anything is unpacked', () => {
    expect(documentBytes(bytes.subarray(-1024))).toBe(doc.encodeState().length);
    expect(documentBytes(new Uint8Array(1024))).toBe(0);
  });

  it('refuses what is none, what is damaged, and what a later editor wrote', () => {
    const refused = (b: Uint8Array): string => {
      try {
        readProjectFile(b);
      } catch (e) {
        return (e as Error).message;
      }
      return 'read';
    };
    expect(refused(new Uint8Array(100))).toMatch(/no project file/);
    expect(refused(bytes.subarray(0, bytes.length - 40))).toMatch(/damaged/);
    expect(refused(changed('document.ybin', null))).toMatch(/has no document\.ybin/);
    expect(refused(changed('document.ybin', Uint8Array.of(1, 2)))).toMatch(/not the one that was saved/);
    expect(refused(changed('project.json', new TextEncoder().encode('{')))).toMatch(/card cannot be read/);
    expect(refused(card({ format: 'something' }))).toMatch(/no project file of the editor/);
    expect(refused(card({ version: 2 }))).toMatch(/later version/);
    expect(refused(card({ name: 7 }))).toMatch(/card is not complete/);
    expect(() => openDocument(Uint8Array.of(0, 0))).toThrow(/neither a project file/);
  });

  it('unpacks nothing of an archive that says an entry twice, or packs much into what it calls little', () => {
    const entry = (b: Uint8Array): { at: number; length: number } => {
      const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
      const at = v.getUint32(b.length - 6, true);
      return { at, length: 46 + v.getUint16(at + 28, true) };
    };
    // the directory names its first entry a hundred times
    const { at, length } = entry(bytes);
    const again = new Uint8Array(bytes.length + 99 * length);
    again.set(bytes.subarray(0, at + length));
    for (let i = 1; i < 100; i++) again.set(bytes.subarray(at, at + length), at + i * length);
    again.set(bytes.subarray(at + length), at + 100 * length);
    const count = new DataView(again.buffer).getUint16(again.length - 12, true) + 99;
    new DataView(again.buffer).setUint16(again.length - 14, count, true);
    new DataView(again.buffer).setUint16(again.length - 12, count, true);
    expect(() => readProjectFile(again)).toThrow(/directory is wrong/);
    // a card that is said to have one byte
    const small = zipSync({
      'project.json': [new Uint8Array(5000).map((_, i) => (i * 7919) % 251), { level: 0 }],
    });
    new DataView(small.buffer).setUint32(entry(small).at + 24, 1, true);
    expect(() => readProjectFile(small)).toThrow(/directory is wrong/);
  });

  it('reads nothing of an archive but its own entries', () => {
    const files = unzipSync(bytes);
    files['../evil.txt'] = Uint8Array.of(1);
    expect(readProjectFile(zipSync(files)).card.name).toBe('My Film');
  });
});

describe('the library', () => {
  it('keeps, finds, replaces and throws away items', async () => {
    const fs = new MemoryFileStore();
    const lib = new ItemLibrary(fs, '/base');
    expect(await lib.list()).toEqual([]);
    const lantern = await lib.save(fileOf(lamp('Lantern'), 'Lantern'), {
      name: 'Lantern',
      tags: [' Light ', 'light', 'Boat'],
      from: 'My Film',
      picture: Uint8Array.of(9),
      now: NOW,
    });
    expect(lantern).toMatchObject({
      kind: 'OBJECT',
      name: 'Lantern',
      tags: ['light', 'boat'],
      objects: 1,
      picture: true,
      revision: 1,
      from: 'My Film',
      saved_at: NOW.toISOString(),
    });
    await lib.save(fileOf(lamp('Bucket'), 'Bucket'), { name: 'Bucket' });
    expect((await lib.list()).map((i) => i.name)).toEqual(['Bucket', 'Lantern']);
    expect((await lib.named('lantern')).id).toBe(lantern.id);
    expect((await lib.named('OBJECT:Lantern')).id).toBe(lantern.id);
    expect((await lib.named(lantern.id)).name).toBe('Lantern');
    await expect(lib.named('Candle')).rejects.toThrow(/no item 'Candle'.*OBJECT:Bucket/);
    expect([...(await lib.picture(lantern.id))!]).toEqual([9]);
    const { doc } = openDocument(await lib.file(lantern.id));
    expect(listThings(doc).map((t) => t.name)).toEqual(['Lantern']);

    // the same name again: only when it is to be replaced, and then it is the same item
    const again = fileOf(lamp('Lantern'), 'Lantern');
    await expect(lib.save(again, { name: 'lantern ' })).rejects.toThrow(/has 'Lantern' \(OBJECT\) already/);
    const newer = await lib.save(again, { name: 'Lantern', replace: true });
    expect(newer).toMatchObject({
      id: lantern.id,
      revision: 2,
      tags: ['light', 'boat'],
      created_at: lantern.created_at,
    });

    expect(searchItems(await lib.list(), 'light')).toHaveLength(1);
    expect(searchItems(await lib.list(), '', 'SET')).toHaveLength(0);
    await lib.remove(lantern.id);
    expect((await lib.list()).map((i) => i.name)).toEqual(['Bucket']);
    await expect(lib.file(lantern.id)).rejects.toThrow(/missing/);
    await expect(lib.remove(lantern.id)).rejects.toThrow(/no item/);
  });

  it('gives an item another name and other tags, never the name of another', async () => {
    const lib = new ItemLibrary(new MemoryFileStore());
    const a = await lib.save(fileOf(lamp('Lantern'), 'Lantern'), { name: 'Lantern', tags: ['light'] });
    await lib.save(fileOf(lamp('Bucket'), 'Bucket'), { name: 'Bucket' });
    expect(await lib.change(a.id, { name: ' Old Lantern ' })).toEqual({ ...a, name: 'Old Lantern' });
    expect((await lib.change(a.id, { tags: ['Brass'] })).tags).toEqual(['brass']);
    await expect(lib.change(a.id, { name: 'bucket' })).rejects.toThrow(/already/);
    await expect(
      lib.change(
        a.id.replace(/^./, (c) => (c === 'f' ? '0' : 'f')),
        { name: 'x' },
      ),
    ).rejects.toThrow(/no item/);
    expect((await lib.named('Old Lantern')).revision).toBe(1);
  });

  it('tells a later version of an item from the one that was brought in', () => {
    const was = { key: 'k', kind: 'OBJECT', name: 'Lantern', item: 'i', at: '2027-01-02T00:00:00.000Z' };
    const item = { id: 'i', revision: 2, saved_at: '2027-01-01T00:00:00.000Z' };
    expect(isOutOfDate({ ...was, revision: 1 }, item)).toBe(true);
    expect(isOutOfDate({ ...was, revision: 2 }, item)).toBe(false);
    expect(isOutOfDate({ ...was, revision: 1 }, { ...item, id: 'other' })).toBe(false);
    // one that does not know its revision goes by the time
    expect(isOutOfDate(was, item)).toBe(false);
    expect(isOutOfDate(was, { ...item, saved_at: '2027-01-03T00:00:00.000Z' })).toBe(true);
  });

  it('takes nothing but files with one thing, and only ids for folders', async () => {
    const fs = new MemoryFileStore();
    const lib = new ItemLibrary(fs);
    const doc = lamp('Lantern');
    const whole = packProjectFile(doc.encodeState(), { name: 'Whole' });
    await expect(lib.save(whole, { name: 'Whole' })).rejects.toThrow(/one thing/);
    await expect(lib.file('../projects')).rejects.toThrow(/no item/);
    // a folder that is no item, a card that cannot be read
    await fs.write('/library/notes/item.json', new TextEncoder().encode('{}'));
    const item = await lib.save(fileOf(doc, 'Lantern'), { name: 'Lantern' });
    await fs.write(`/library/${item.id}/item.json`, new TextEncoder().encode('{"version": 1'));
    expect(await lib.list()).toEqual([]);
  });

  it.each([
    [507, 'item.3dproject', /no room left/],
    [423, 'item.json', /try again in a moment/],
    ['QuotaExceededError', 'picture.png', /This browser has no room for it/],
  ])(
    'a place that refuses (%s on %s) is told in a sentence and keeps no half item',
    async (why, on, said) => {
      let refuse = true;
      class Full extends MemoryFileStore {
        override write(...a: Parameters<MemoryFileStore['write']>) {
          if (refuse && a[0].endsWith(on))
            return Promise.reject(
              typeof why === 'number'
                ? Object.assign(new Error(`PUT failed: ${why}`), { status: why })
                : Object.assign(new Error('exceeded'), { name: why }),
            );
          return super.write(...a);
        }
      }
      const fs = new Full();
      const lib = new ItemLibrary(fs);
      const bytes = fileOf(lamp('Lantern'), 'Lantern');
      const save = (replace = false) =>
        lib.save(bytes, { name: 'Lantern', picture: new Uint8Array([1]), replace });
      await expect(save()).rejects.toThrow(said);
      expect(await fs.list('/library')).toEqual([]);
      refuse = false;
      const kept = await save();
      // an item that is there stays when its next version is refused
      refuse = true;
      await expect(save(true)).rejects.toThrow(said);
      expect(await lib.list()).toEqual([kept]);
      expect((await lib.file(kept.id)).length).toBe(bytes.length);
    },
  );
});
