import {
  ItemLibrary,
  MemoryFileStore,
  OperatorError,
  broughtRoot,
  findThing,
  originOf,
  searchItems,
  type LibraryWorkAnswers,
  type LibraryItem,
  type LibraryWork,
  type ProjectOpened,
  type Refused,
  type SceneDoc,
  type ThingKind,
  type ThingsListed,
  type ThingsTaken,
} from '@3d-editor/core';
import { ToolError } from '../mcp/agent';
import { errorMessage } from '../observability/tracing';
import { isCancelled, isOutOfMemory } from '../render';
import type { ServiceContext } from '../services';
import { freeProjectName, requireFreeProjectName, withProjectNames } from '../sync/project-names';
import type { Room } from '../sync/room';

/*
 * The library and project files (docs/library.md) for everybody who asks the server: the tools of agents, the REST
 * routes and the model store. Projects are read through their rooms, so what people see now is what is taken; the
 * items lie in the storage of the projects. What takes long is done in a render process (core library/work.ts).
 */

/** How long the cards read from storage serve the next question: a search asks for them at every letter. */
const CARDS_MS = 2000;
/** Largest project file taken: what it holds is refused by the rooms when the server cannot hold it. */
export const PROJECT_FILE_LIMIT = 256 * 1024 * 1024;

/** A project: a room, or an agent's handle on one. */
export interface LibraryProject {
  id: string;
  scene: SceneDoc;
}

export interface SaveThing {
  thing: string;
  name?: string;
  tags?: readonly string[];
  replace?: boolean;
}

/** What an operator of the library is run with: the file, and where it is from. */
export interface Brought {
  file: Uint8Array;
  params: { from: string; item?: string; revision?: number };
  warnings: string[];
}

const codeOf = (err: OperatorError): ToolError => new ToolError(err.message, err.code);

export class LibraryService {
  private readonly items: ItemLibrary;
  private cards: { at: number; list: Promise<LibraryItem[]> } | null = null;
  /** Writes of the library, one after the other: two who save the same name at once get one item each time. */
  private writing: Promise<unknown> = Promise.resolve();
  private readonly controller = new AbortController();

  constructor(private readonly ctx: ServiceContext) {
    const store = ctx.rooms?.persistence?.store;
    this.items = new ItemLibrary(store?.fs ?? new MemoryFileStore(), store?.basePath ?? '/');
  }

  /** Ends what is at work (server shutdown). */
  close(): void {
    this.controller.abort();
  }

  private get savedWith(): string {
    return `3d-editor-server/${this.ctx.config.version}`;
  }

  // ---------------------------------------------------------------- storage

  /** Runs what reads or writes the storage of the library; a failure says which of the two went wrong. */
  private async stored<T>(what: string, run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (err) {
      if (err instanceof ToolError) throw err;
      if (err instanceof OperatorError) throw codeOf(err);
      this.ctx.log.warn({ err: errorMessage(err) }, `${what} failed`);
      throw new ToolError(`${what} failed: ${errorMessage(err)}`, 'UNAVAILABLE');
    }
  }

  private write<T>(what: string, run: () => Promise<T>): Promise<T> {
    const next = this.writing.then(() => this.stored(what, run));
    this.writing = next
      .catch(() => undefined)
      .then(() => {
        this.cards = null;
      });
    return next;
  }

  /** Every item of the library, by kind and name. */
  async all(): Promise<LibraryItem[]> {
    const now = Date.now();
    if (!this.cards || now - this.cards.at > CARDS_MS) {
      const cards = { at: now, list: this.stored('Reading the library', () => this.items.list()) };
      this.cards = cards;
      cards.list.catch(() => {
        if (this.cards === cards) this.cards = null;
      });
    }
    return this.cards.list;
  }

  async list(o: {
    query?: string;
    kind?: ThingKind;
    limit: number;
  }): Promise<{ items: LibraryItem[]; total: number; more: number }> {
    const all = await this.all();
    const found = searchItems(all, o.query ?? '', o.kind);
    return {
      items: found.slice(0, o.limit),
      total: all.length,
      more: Math.max(0, found.length - o.limit),
    };
  }

  /** The item `ref` names: its id, its name, or KIND:name. */
  item(ref: string): Promise<LibraryItem> {
    return this.stored('Reading the library', () => this.items.named(ref));
  }

  file(id: string): Promise<Uint8Array> {
    return this.stored('Reading the library', () => this.items.file(id));
  }

  picture(id: string): Promise<Uint8Array | null> {
    return this.stored('Reading the library', () => this.items.picture(id));
  }

  change(ref: string, o: { name?: string; tags?: readonly string[] }): Promise<LibraryItem> {
    return this.write('Changing the item', async () =>
      this.items.change((await this.items.named(ref)).id, o),
    );
  }

  async remove(ref: string): Promise<LibraryItem> {
    const item = await this.write('Removing the item', async () =>
      this.items.remove((await this.items.named(ref)).id),
    );
    this.ctx.log.info({ item: item.id, kind: item.kind }, 'library item removed');
    return item;
  }

  // ---------------------------------------------------------------- render processes

  /** Runs work in a render process; once more when another render brought that process down. */
  private async work<T>(
    what: string,
    signal: AbortSignal | undefined,
    run: (s: AbortSignal) => Promise<T | Refused>,
  ) {
    const all = signal ? AbortSignal.any([signal, this.controller.signal]) : this.controller.signal;
    for (let tries = 0; ; tries++) {
      try {
        const answer = await run(all);
        if (answer && typeof answer === 'object' && 'refused' in answer)
          throw new ToolError(answer.refused, answer.code);
        return answer as T;
      } catch (err) {
        if (err instanceof ToolError || isCancelled(err)) throw err;
        if (!isOutOfMemory(err)) throw new ToolError(`${what} failed: ${errorMessage(err)}`);
        if (err.reason === 'shared' && !tries) continue;
        throw new ToolError(`${what} failed: ${err.message}`, 'OUT_OF_MEMORY');
      }
    }
  }

  private ask<K extends keyof LibraryWorkAnswers>(
    what: string,
    project: LibraryProject,
    work: LibraryWork & { do: K },
    signal?: AbortSignal,
  ): Promise<LibraryWorkAnswers[K]> {
    return this.work(
      what,
      signal,
      (s) =>
        this.ctx.services.renderer.library(project.scene, project.id, work, s) as Promise<
          LibraryWorkAnswers[K] | Refused
        >,
    );
  }

  /** What a project offers. */
  things(
    project: LibraryProject,
    o: { kinds?: readonly ThingKind[]; query?: string; limit: number },
    signal?: AbortSignal,
  ): Promise<ThingsListed> {
    return this.ask('Listing the things', project, { do: 'things', ...o }, signal);
  }

  /** Some things of a project as a project file. */
  take(
    project: LibraryProject,
    o: { things: readonly string[]; motion?: boolean; name?: string; picture?: boolean },
    signal?: AbortSignal,
  ): Promise<ThingsTaken> {
    return this.ask(
      'Taking the things',
      project,
      {
        do: 'take',
        things: o.things,
        motion: o.motion ?? false,
        name: o.name ?? project.scene.name,
        picture: o.picture ?? false,
        savedWith: this.savedWith,
      },
      signal,
    );
  }

  /** A whole project as a file. */
  async pack(project: LibraryProject, signal?: AbortSignal): Promise<Uint8Array> {
    const { file } = await this.ask(
      'Saving the project file',
      project,
      { do: 'pack', name: project.scene.name, savedWith: this.savedWith },
      signal,
    );
    return file;
  }

  /**
   * Makes a project of a project file. `name` must be free; without one the project gets the name in the file, with
   * a number while that is taken.
   */
  async open(file: Uint8Array, name?: string, signal?: AbortSignal): Promise<Room> {
    const t0 = performance.now();
    const { update, card } = await this.work<ProjectOpened>('Opening the project file', signal, (s) =>
      this.ctx.services.renderer.openProjectFile(file, s),
    );
    const { rooms } = this.ctx;
    const room = await withProjectNames(rooms, async () => {
      if (name !== undefined) await requireFreeProjectName(rooms, name);
      const free = name ?? (await freeProjectName(rooms, card?.name.trim().slice(0, 190) || 'Untitled'));
      return rooms.createProject({ name: free, update });
    });
    this.ctx.log.info(
      {
        project: room.id,
        bytes: file.length,
        updateBytes: update.length,
        ms: Math.round(performance.now() - t0),
      },
      'project file opened',
    );
    return room;
  }

  // ---------------------------------------------------------------- items

  /** Keeps a thing of a project, with its acting, so that it can be brought back with or without. */
  async save(
    project: LibraryProject,
    o: SaveThing,
    signal?: AbortSignal,
  ): Promise<{ item: LibraryItem; picture: Uint8Array | null; warnings: string[] }> {
    const t0 = performance.now();
    if (!o.replace && o.name) {
      // said before a picture is drawn for ten seconds; the kind is known only then
      const thing = this.found(project.scene, o.thing);
      const was = (await this.all()).find((i) => i.kind === thing && sameName(i.name, o.name!));
      if (was) throw new ToolError(taken(was), 'POLL_FAILED');
    }
    const from = project.scene.name;
    const t = await this.take(project, { things: [o.thing], motion: true, picture: true }, signal);
    const item = await this.write('Saving the item', () =>
      this.items.save(t.file, {
        name: o.name?.trim() || t.things[0].name,
        tags: o.tags,
        replace: o.replace,
        from,
        picture: t.picture,
      }),
    );
    this.ctx.log.info(
      {
        project: project.id,
        item: item.id,
        kind: item.kind,
        revision: item.revision,
        bytes: item.bytes,
        ms: Math.round(performance.now() - t0),
      },
      'library item saved',
    );
    return { item, picture: t.picture, warnings: t.warnings };
  }

  private found(scene: SceneDoc, ref: string): ThingKind {
    try {
      return findThing(scene, ref).kind;
    } catch (err) {
      throw err instanceof OperatorError ? codeOf(err) : err;
    }
  }

  /** An item, ready for library.append or library.update. */
  async bringItem(ref: string): Promise<Brought & { item: LibraryItem }> {
    const item = await this.item(ref);
    return {
      item,
      file: await this.file(item.id),
      params: { from: item.from || item.name, item: item.id, revision: item.revision },
      warnings: [],
    };
  }

  /** Things of another project, ready for library.append or library.update. */
  async bringThings(
    from: LibraryProject,
    o: { things: readonly string[]; motion?: boolean },
    signal?: AbortSignal,
  ): Promise<Brought> {
    const t = await this.take(from, o, signal);
    return { file: t.file, params: { from: from.scene.name }, warnings: t.warnings };
  }

  /**
   * The later version of something a project has: of the item or the project it was brought in from, unless another
   * one is named.
   */
  async bringUpdate(
    target: SceneDoc,
    object: string,
    o: {
      item?: string;
      from?: LibraryProject;
      openFrom?: (ref: string) => Promise<LibraryProject>;
      thing?: string;
    },
    signal?: AbortSignal,
  ): Promise<Brought & { object: string }> {
    const obj = target.resolveObject(object);
    if (!obj) throw new ToolError(`Object '${object}' not found`, 'NOT_FOUND');
    const root = target.getObject(broughtRoot(target, obj.id)) ?? obj;
    const origin = originOf(root);
    if (o.item || (!o.from && origin?.item))
      return { ...(await this.bringItem(o.item ?? origin!.item!)), object: root.id };
    const from = o.from ?? (origin?.project && o.openFrom ? await o.openFrom(origin.project) : null);
    if (!from)
      throw new ToolError(
        `'${root.name}' was not brought in from the library: say with \`item\` or \`from\` where its new version is`,
        'INVALID_PARAMS',
      );
    const thing = o.thing ?? origin?.name ?? root.name;
    return { ...(await this.bringThings(from, { things: [thing] }, signal)), object: root.id };
  }
}

const sameName = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase();

const taken = (i: LibraryItem): string =>
  `The library has '${i.name}' (${i.kind}) already: give another name, or replace it`;
