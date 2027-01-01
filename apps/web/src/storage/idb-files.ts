import { openDB, type IDBPDatabase } from 'idb';
import type { FileEntry, FileStore } from '@3d-editor/core';

/*
 * Files kept in this browser (IndexedDB), by their path: the library where there is neither an editor server nor a
 * WebDAV server. Folders are what the paths say; an empty one is not kept.
 */

const DB_NAME = '3d-editor-files';
const STORE = 'files';

interface StoredFile {
  data: Uint8Array;
  at: string;
}

let opened: Promise<IDBPDatabase> | null = null;

// (async: a browser that forbids it throws before there is a promise)
const openFiles = async (): Promise<IDBPDatabase> =>
  openDB(DB_NAME, 1, { upgrade: (d) => void d.createObjectStore(STORE) });

const db = (): Promise<IDBPDatabase> =>
  (opened ??= openFiles().catch((err: unknown) => {
    opened = null;
    throw new Error(
      `This browser keeps no files for this page (a private window, or storage is switched off): ${err instanceof Error ? err.message : String(err)}`,
    );
  }));

const clean = (path: string): string => path.split('/').filter(Boolean).join('/');
/** Every path in a folder: '0' is the character after '/'. */
const within = (dir: string): IDBKeyRange | undefined =>
  dir ? IDBKeyRange.bound(`${dir}/`, `${dir}0`, false, true) : undefined;

export class BrowserFileStore implements FileStore {
  async list(path: string): Promise<FileEntry[]> {
    const dir = clean(path);
    const keys = (await (await db()).getAllKeys(STORE, within(dir))) as string[];
    const out = new Map<string, FileEntry>();
    for (const key of keys) {
      const [name, ...rest] = key.slice(dir ? dir.length + 1 : 0).split('/');
      if (!out.has(name)) out.set(name, { name, isDir: rest.length > 0 });
    }
    return [...out.values()];
  }

  async read(path: string): Promise<{ data: Uint8Array } | null> {
    const file = (await (await db()).get(STORE, clean(path))) as StoredFile | undefined;
    return file ? { data: file.data } : null;
  }

  async write(path: string, data: Uint8Array): Promise<{ etag?: string }> {
    const file: StoredFile = { data, at: new Date().toISOString() };
    await (await db()).put(STORE, file, clean(path));
    return {};
  }

  /** Removes a file, or a folder with all in it. */
  async remove(path: string): Promise<void> {
    const own = clean(path);
    const d = await db();
    await d.delete(STORE, own);
    if (own) await d.delete(STORE, within(own)!);
  }

  async mkdirp(): Promise<void> {}
}
