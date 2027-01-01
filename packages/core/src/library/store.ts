import { z } from 'zod';
import { OperatorError } from '../operators/context';
import { joinPath, type FileStore } from '../storage/filestore';
import { isUuid, newUuid } from '../util/id';
import { MAX_PROJECT_BYTES, PROJECT_FILE_MIME, readProjectCard } from './file';
import { THING_KINDS, type ThingKind } from './kinds';

/*
 * The library: things kept for every project, each a project file with one thing in it and a card that says what it
 * is. It lies in a folder beside the projects, on the server's disk, on a WebDAV server or in the browser: whatever
 * holds files (storage/filestore.ts).
 */

/** Folder of the library beside the projects. */
export const LIBRARY_DIR = 'library';
const CARD = 'item.json';
const FILE = 'item.3dproject';
const PICTURE = 'picture.png';
/** Cards read at a time. */
const AT_ONCE = 8;

const itemSchema = z.object({
  version: z.literal(1),
  id: z.string().refine(isUuid),
  name: z.string().min(1).max(200),
  kind: z.enum(THING_KINDS),
  /** What it is, in a few words. */
  about: z.string().max(1000).default(''),
  tags: z.array(z.string().max(60)).max(30).default([]),
  /** Objects in it, and the size of its file. */
  objects: z.number().int().min(0).default(0),
  bytes: z.number().int().min(0).default(0),
  /** The project it was saved from. */
  from: z.string().max(400).default(''),
  picture: z.boolean().default(false),
  created_at: z.string().max(40).default(''),
  saved_at: z.string().max(40).default(''),
  /** Times it was saved: a thing that was brought in from an earlier one can be brought up to date. */
  revision: z.number().int().min(1).default(1),
});
export type LibraryItem = z.infer<typeof itemSchema>;

export interface SaveItem {
  name: string;
  tags?: readonly string[];
  /** Name of the project it is from. */
  from?: string;
  /** Replaces the item of this kind and name; without it that is refused. */
  replace?: boolean;
  /** PNG; default: the picture in the file. */
  picture?: Uint8Array | null;
  now?: Date;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

const alike = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase();

export class ItemLibrary {
  constructor(
    private readonly fs: FileStore,
    /** Folder the projects lie in. */
    base = '/',
  ) {
    this.dir = joinPath(base, LIBRARY_DIR);
  }

  private readonly dir: string;

  private path(id: string, file: string): string {
    if (!isUuid(id)) throw new OperatorError(`The library has no item '${id}'`, 'NOT_FOUND');
    return joinPath(this.dir, id, file);
  }

  /** Every item, by kind and name. A folder without a readable card is no item. */
  async list(): Promise<LibraryItem[]> {
    const ids = (await this.fs.list(this.dir)).filter((e) => e.isDir && isUuid(e.name)).map((e) => e.name);
    const out: LibraryItem[] = [];
    for (let i = 0; i < ids.length; i += AT_ONCE)
      for (const item of await Promise.all(ids.slice(i, i + AT_ONCE).map((id) => this.find(id))))
        if (item) out.push(item);
    const order = new Map<ThingKind, number>(THING_KINDS.map((k, i) => [k, i]));
    return out.sort((a, b) => order.get(a.kind)! - order.get(b.kind)! || a.name.localeCompare(b.name));
  }

  /** The card of an item; null when there is none. */
  async find(id: string): Promise<LibraryItem | null> {
    if (!isUuid(id)) return null;
    const file = await this.fs.read(this.path(id, CARD), { etag: false });
    if (!file) return null;
    try {
      const r = itemSchema.safeParse(JSON.parse(decoder.decode(file.data)));
      return r.success && r.data.id === id ? r.data : null;
    } catch {
      return null;
    }
  }

  /** The item `ref` names: its id, its name, or KIND:name. */
  async named(ref: string): Promise<LibraryItem> {
    const own = await this.find(ref.trim());
    if (own) return own;
    const m = /^([A-Z]+):\s*(.+)$/.exec(ref.trim());
    const kind = m && (THING_KINDS as readonly string[]).includes(m[1]) ? m[1] : null;
    const name = kind ? m![2] : ref;
    const all = await this.list();
    const found = all.filter((i) => alike(i.name, name) && (!kind || i.kind === kind));
    if (found.length === 1) return found[0];
    if (found.length)
      throw new OperatorError(
        `The library has several '${name}': ${found.map((i) => `${i.kind}:${i.name}`).join(', ')}. Give one of them`,
        'INVALID_PARAMS',
      );
    throw new OperatorError(
      all.length
        ? `The library has no item '${ref}'. It has ${all
            .slice(0, 20)
            .map((i) => `${i.kind}:${i.name}`)
            .join(', ')}`
        : `The library has no item '${ref}': it is empty`,
      'NOT_FOUND',
    );
  }

  /** The project file of an item. */
  async file(id: string): Promise<Uint8Array> {
    const file = await this.fs.read(this.path(id, FILE), { etag: false });
    if (!file) throw new OperatorError(`The file of item '${id}' of the library is missing`, 'NOT_FOUND');
    return file.data;
  }

  async picture(id: string): Promise<Uint8Array | null> {
    return (await this.fs.read(this.path(id, PICTURE), { etag: false }))?.data ?? null;
  }

  /** Keeps a project file with one thing; the card it has from then on. */
  async save(bytes: Uint8Array, o: SaveItem): Promise<LibraryItem> {
    if (bytes.length > MAX_PROJECT_BYTES) throw new OperatorError('The file is too large', 'INVALID_PARAMS');
    const file = readProjectCard(bytes);
    const thing = file.card.things?.[0];
    if (!thing || file.card.things!.length !== 1)
      throw new OperatorError('An item of the library is a file with one thing in it', 'INVALID_PARAMS');
    const name = o.name.trim();
    const was = (await this.list()).find((i) => i.kind === thing.kind && alike(i.name, name));
    if (was && !o.replace)
      throw new OperatorError(
        `The library has '${was.name}' (${thing.kind}) already: give another name, or replace it`,
        'POLL_FAILED',
      );
    const now = (o.now ?? new Date()).toISOString();
    const picture = o.picture ?? file.picture;
    const item: LibraryItem = itemSchema.parse({
      version: 1,
      id: was?.id ?? newUuid(),
      name,
      kind: thing.kind,
      about: thing.about,
      tags: o.tags ? tagsOf(o.tags) : (was?.tags ?? []),
      objects: thing.objects,
      bytes: bytes.length,
      from: o.from ?? '',
      picture: !!picture,
      created_at: was?.created_at || now,
      saved_at: now,
      revision: (was?.revision ?? 0) + 1,
    });
    const folder = joinPath(this.dir, item.id);
    try {
      await this.fs.mkdirp(folder);
      await this.fs.write(this.path(item.id, FILE), bytes, { contentType: PROJECT_FILE_MIME });
      if (picture) await this.fs.write(this.path(item.id, PICTURE), picture, { contentType: 'image/png' });
      // the card last: what has no card is no item
      await this.writeCard(item);
    } catch (err) {
      // a new item that did not get its card would take room that nobody sees
      if (!was)
        for (const path of [this.path(item.id, FILE), this.path(item.id, PICTURE), folder])
          await this.fs.remove(path).catch(() => undefined);
      throw notKept(err, bytes.length);
    }
    return item;
  }

  /** Gives an item another name or other tags; the thing in it stays as it is. */
  async change(id: string, o: { name?: string; tags?: readonly string[] }): Promise<LibraryItem> {
    const was = await this.find(id);
    if (!was) throw new OperatorError(`The library has no item '${id}'`, 'NOT_FOUND');
    const name = o.name?.trim() || was.name;
    const other = (await this.list()).find((i) => i.id !== id && i.kind === was.kind && alike(i.name, name));
    if (other)
      throw new OperatorError(
        `The library has '${other.name}' (${was.kind}) already: give another name`,
        'POLL_FAILED',
      );
    const item = itemSchema.parse({ ...was, name, ...(o.tags ? { tags: tagsOf(o.tags) } : {}) });
    await this.writeCard(item);
    return item;
  }

  private async writeCard(item: LibraryItem): Promise<void> {
    await this.fs.write(this.path(item.id, CARD), encoder.encode(JSON.stringify(item, null, 2)), {
      contentType: 'application/json',
    });
  }

  /** Throws an item away; projects that took from it keep what they have. */
  async remove(id: string): Promise<LibraryItem> {
    const item = await this.find(id);
    if (!item) throw new OperatorError(`The library has no item '${id}'`, 'NOT_FOUND');
    for (const f of [CARD, FILE, PICTURE]) await this.fs.remove(this.path(id, f));
    await this.fs.remove(joinPath(this.dir, id));
    return item;
  }
}

/** Why the place the library lies in did not take a file, where it is known. */
function notKept(err: unknown, bytes: number): unknown {
  const { name, status } = (err ?? {}) as { name?: string; status?: number };
  const mb = (bytes / 1e6).toFixed(1);
  if (name === 'QuotaExceededError')
    return new OperatorError(
      `This browser has no room for it (${mb} MB): throw items away, or keep the library on a server`,
      'POLL_FAILED',
    );
  if (status === 507 || status === 413)
    return new OperatorError(
      `The server does not take a file of ${mb} MB: ${status === 507 ? 'it has no room left' : 'it is too large for it'}`,
      'POLL_FAILED',
    );
  if (status === 423)
    return new OperatorError('Somebody else is writing to this item: try again in a moment', 'POLL_FAILED');
  return err;
}

/** Tags as they are kept: single words or short names, small letters, each once. */
export const tagsOf = (tags: readonly string[]): string[] =>
  [...new Set(tags.map((t) => t.trim().toLowerCase().slice(0, 60)).filter(Boolean))].slice(0, 30);

/** Items whose kind, name, words and tags have every word asked for. */
export function searchItems(items: readonly LibraryItem[], query: string, kind?: ThingKind): LibraryItem[] {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return items.filter(
    (i) =>
      (!kind || i.kind === kind) &&
      words.every((w) => `${i.kind} ${i.name} ${i.about} ${i.tags.join(' ')}`.toLowerCase().includes(w)),
  );
}
