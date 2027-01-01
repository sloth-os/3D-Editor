import { signal } from '@preact/signals';
import { ItemLibrary, type FileStore, type LibraryItem } from '@3d-editor/core';
import { serverConfig } from '../app/store';
import { prefs } from '../app/prefs';
import { apiUrl } from '../app/server-config';
import { requestBytes, requestJson } from '../io/store-client';
import type { ProjectSession } from '../project/session';
import { resolveWebDAV } from '../storage/webdav';
import { BrowserFileStore } from '../storage/idb-files';
import { SAVED_WITH, heldSession, libraryThread } from './thread';

/*
 * Where this editor's library is: with the editor server; without one on the WebDAV server the projects are saved
 * to, else in this browser. And what is in it, as the page shows it.
 */

export interface SaveRequest {
  /** Id of the thing in the project. */
  thing: string;
  name: string;
  tags: string[];
  replace: boolean;
}
export interface Saved {
  item: LibraryItem;
  warnings: string[];
}

export interface Shelf {
  /** Where it is, as the page says it. */
  readonly where: string;
  list(): Promise<LibraryItem[]>;
  file(item: LibraryItem): Promise<Uint8Array>;
  /** URL of its picture; null without one. */
  picture(item: LibraryItem): Promise<string | null>;
  change(id: string, o: { name?: string; tags?: string[] }): Promise<LibraryItem>;
  remove(id: string): Promise<void>;
  save(s: ProjectSession, o: SaveRequest): Promise<Saved>;
}

const itemPath = (id: string, part = ''): string => `/api/library/${encodeURIComponent(id)}${part}`;

/** Why the editor server cannot read the open project (null: it has it as it is here). */
export function serverLacks(s: ProjectSession): string | null {
  const p = s.provider;
  if (p?.status.peek() === 'connected' && p.synced.peek()) return null;
  return p?.enabled
    ? 'The editor server does not have the latest of this project yet: try again when it is synced'
    : 'This project is not synced with the editor server, which keeps the library: turn on sync in Preferences';
}

const serverShelf: Shelf = {
  where: 'on the editor server',
  list: async () =>
    (await requestJson<{ items: LibraryItem[] }>('/api/library?limit=2000', 'Reading the library')).items,
  file: async (item) => (await requestBytes(itemPath(item.id, '/file'), `Reading '${item.name}'`)).data,
  // (the revision makes the browser ask again for a picture that was replaced)
  picture: async (item) =>
    item.picture ? apiUrl(`${itemPath(item.id, '/picture')}?v=${item.revision}`) : null,
  change: (id, body) => requestJson(itemPath(id), 'Changing the item', { method: 'PATCH', body }),
  remove: (id) => requestJson(itemPath(id), 'Removing the item', { method: 'DELETE' }),
  async save(s, o) {
    const lacks = serverLacks(s);
    if (lacks) throw new Error(lacks);
    return requestJson('/api/library', 'Saving to the library', {
      method: 'POST',
      body: { project: s.id, ...o },
    });
  },
};

export class FileShelf implements Shelf {
  private readonly items: ItemLibrary;
  private readonly pictures = new Map<string, string>();

  constructor(
    fs: FileStore,
    base: string,
    readonly where: string,
  ) {
    this.items = new ItemLibrary(fs, base);
  }

  list = (): Promise<LibraryItem[]> => this.items.list();
  file = (item: LibraryItem): Promise<Uint8Array> => this.items.file(item.id);
  change: Shelf['change'] = (id, o) => this.items.change(id, o);

  async picture(item: LibraryItem): Promise<string | null> {
    if (!item.picture) return null;
    const key = `${item.id} ${item.revision}`;
    const had = this.pictures.get(key);
    if (had) return had;
    const png = await this.items.picture(item.id);
    if (!png) return null;
    const url =
      this.pictures.get(key) ?? URL.createObjectURL(new Blob([png as BlobPart], { type: 'image/png' }));
    this.pictures.set(key, url);
    return url;
  }

  async remove(id: string): Promise<void> {
    await this.items.remove(id);
  }

  async save(s: ProjectSession, o: SaveRequest): Promise<Saved> {
    const from = s.doc.name;
    const t = await libraryThread.work(heldSession(s), {
      do: 'take',
      things: [o.thing],
      motion: true,
      name: from,
      picture: true,
      savedWith: SAVED_WITH,
    });
    const item = await this.items.save(t.file, {
      name: o.name,
      tags: o.tags,
      replace: o.replace,
      from,
      picture: t.picture,
    });
    return { item, warnings: t.warnings };
  }
}

let files: { key: string; shelf: FileShelf } | null = null;

/** The library of this editor as it is set up now. */
export function shelf(): Shelf {
  if (serverConfig.peek()) return serverShelf;
  const target = resolveWebDAV();
  const key = target ? `${target.label} ${target.store.projectsDir()}` : 'browser';
  if (files?.key !== key)
    files = {
      key,
      shelf: target
        ? new FileShelf(target.store.fs, target.store.basePath, 'on the WebDAV server')
        : new FileShelf(new BrowserFileStore(), '/', 'in this browser'),
    };
  return files.shelf;
}

export interface ShelfState {
  /** null: not read yet. */
  items: LibraryItem[] | null;
  error: string | null;
  loading: boolean;
}
/** What the library has, for every part of the page that shows it. */
export const shelfState = signal<ShelfState>({ items: null, error: null, loading: false });

let reading: Promise<void> | null = null;
let readAt = 0;
let readFrom: Shelf | null = null;

/** Reads what the library has; `age`: not when that was done less than so many ms ago. */
export function refreshShelf(age = 0): Promise<void> {
  const from = shelf();
  if (from === readFrom && (reading || Date.now() - readAt < age)) return reading ?? Promise.resolve();
  const before = from === readFrom ? shelfState.peek().items : null;
  readFrom = from;
  shelfState.value = { items: before, error: null, loading: true };
  const mine = from.list().then(
    (items) => ({ items, error: null }),
    (err: unknown) => ({ items: before, error: err instanceof Error ? err.message : String(err) }),
  );
  const done: Promise<void> = mine.then((r) => {
    if (reading !== done) return;
    reading = null;
    readAt = Date.now();
    shelfState.value = { ...r, loading: false };
  });
  return (reading = done);
}

// the editor server is found, or another place to save to is set, after what is shown was read
for (const setting of [serverConfig, prefs])
  setting.subscribe(() => {
    if (readFrom && shelf() !== readFrom) void refreshShelf();
  });

/** Changes the library and reads it again, once what was being read has come. */
export async function changeShelf<T>(run: (s: Shelf) => Promise<T>): Promise<T> {
  try {
    return await run(shelf());
  } finally {
    await reading;
    await refreshShelf();
  }
}
