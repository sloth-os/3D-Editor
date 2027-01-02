import {
  Meanwhile,
  applyPatch,
  patchIsEmpty,
  patchSize,
  readPatch,
  type DocPatch,
  type FilmCompared,
  type SceneDoc,
  type TakeBack,
  type Told,
} from '@3d-editor/core';
import { ToolError } from '../mcp/agent';
import { errorMessage } from '../observability/tracing';
import { isCancelled, isOutOfMemory } from '../render';
import type { ServiceContext } from '../services';
import { freeProjectName, withProjectNames } from '../sync/project-names';
import { growthCheck } from '../sync/project-memory';
import type { Room } from '../sync/room';
import { HistoryKeeper } from './keeper';
import { isForever } from './thin';
import { shownStates, type StateLine } from './store';
import { openState, type HistoryAnswers, type HistoryWork, type StateFiles } from './work';

/*
 * The versions of a project (docs/storage-and-sync.md "Versions") for everybody who asks the server: the tool of
 * agents, the REST routes and the browser. Reading states and working out what goes back is done in a render process;
 * what changes the project is the difference to it as it is, written as one transaction by the one who asked.
 */

/** A state as it is told. */
export interface StateView {
  id: string;
  /** ISO time. */
  time: string;
  name: string | null;
  why: string;
  who: string[];
  shots: number;
  seconds: number;
  objects: number;
  bytes: number;
  /** Goes by its age; false: stays until somebody removes it. */
  passing: boolean;
}

/** What changes the project: packed for a browser, which writes it itself. */
export interface BackPatch {
  patch: Uint8Array;
  told: Told;
  state: StateView;
}

export interface BackDone extends Told {
  state: StateView;
  /** The state kept right before, to go back to. */
  before: string | null;
  /** Values written and removed. */
  changed: { written: number; removed: number };
}

/** All of a state, or some things and shots of it. */
export type BackTo = { restore: { approved?: boolean } } | { take: TakeBack };

/** Times a change is worked out anew because the project changed meanwhile. */
const TRIES = 3;
/** Opened states of `scene`. */
const KEPT_OPEN = 1;

const view = (s: StateLine): StateView => ({
  id: s.id,
  time: new Date(s.time).toISOString(),
  name: s.name,
  why: s.why,
  who: s.who,
  shots: s.shots,
  seconds: s.seconds,
  objects: s.objects,
  bytes: s.bytes,
  passing: !isForever(s),
});

/** When a state was, for the name of a project made of it. */
const shortTime = (time: number): string => {
  const d = new Date(time);
  const month = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][
    d.getUTCMonth()
  ];
  return `${d.getUTCDate()} ${month} ${d.toISOString().slice(11, 16)}`;
};

export class HistoryService {
  readonly keeper: HistoryKeeper;
  private readonly controller = new AbortController();
  /** Documents of states pictures were asked of, the last ones. */
  private readonly scenes = new Map<string, Promise<SceneDoc>>();
  private readonly mended = new Set<string>();

  constructor(private readonly ctx: ServiceContext) {
    this.keeper = new HistoryKeeper(ctx);
  }

  /** Stops (server shutdown); states being written get `waitMs`. */
  async close(waitMs = 5000): Promise<void> {
    this.controller.abort();
    await this.keeper.close(Date.now() + waitMs);
  }

  private async stored<T>(what: string, run: () => Promise<T>): Promise<T> {
    if (!this.keeper.enabled)
      throw new ToolError('This server keeps no versions of projects (HISTORY=off)', 'UNAVAILABLE');
    try {
      return await run();
    } catch (err) {
      if (err instanceof ToolError) throw err;
      throw new ToolError(`${what} failed: ${errorMessage(err)}`, 'UNAVAILABLE');
    }
  }

  // ---------------------------------------------------------------- the list

  private async lines(project: string): Promise<StateLine[]> {
    return this.stored('Reading the versions', async () => {
      if (!this.mended.has(project)) {
        this.mended.add(project);
        await this.keeper.mend(project).catch(() => undefined);
      }
      return this.keeper.lines(project);
    });
  }

  /** The states of a project, newest first. */
  async list(
    project: string,
    o: { limit?: number; query?: string } = {},
  ): Promise<{ states: StateView[]; total: number }> {
    const query = o.query?.trim().toLowerCase();
    const all = shownStates(await this.lines(project)).filter(
      (s) => !query || `${s.name ?? ''} ${s.why} ${s.who.join(' ')}`.toLowerCase().includes(query),
    );
    return { states: all.slice(0, o.limit ?? 50).map(view), total: all.length };
  }

  /** The state `ref` names: its id or the beginning of it, its name, or 'last'. */
  private async find(project: string, ref: string): Promise<{ state: StateLine; lines: StateLine[] }> {
    const lines = await this.lines(project);
    const states = shownStates(lines);
    const r = ref.trim();
    const low = r.toLowerCase();
    const state =
      states.find((s) => s.id === r) ??
      (low === 'last' ? states[0] : undefined) ??
      states.find((s) => s.name?.toLowerCase() === low) ??
      (/^[\da-f]{6,}$/.test(r) ? states.find((s) => s.id.startsWith(r)) : undefined);
    if (state) return { state, lines };
    const named = states.flatMap((s) => (s.name ? [`'${s.name}'`] : [])).slice(0, 8);
    throw new ToolError(
      `The project has no version '${ref}'` +
        (named.length ? `; the named ones are ${named.join(', ')}` : '') +
        (states.length ? '. The list gives their ids' : ': none has been kept yet'),
      'NOT_FOUND',
    );
  }

  async get(project: string, ref: string): Promise<StateView> {
    return view((await this.find(project, ref)).state);
  }

  /** Keeps the project as it is under a name. */
  async save(room: Room, o: { name: string; who?: string }): Promise<StateView> {
    const s = await this.stored('Keeping this version', () =>
      this.keeper.keep(room, 'named', { name: o.name, who: o.who }),
    );
    if (!s) throw new ToolError('This version could not be kept: the project is not saved', 'UNAVAILABLE');
    return view(s);
  }

  /** Gives a state a name, or takes it away. */
  async rename(project: string, ref: string, name: string | null): Promise<StateView> {
    const { state } = await this.find(project, ref);
    return view(
      await this.stored('Naming the version', () =>
        this.keeper.edit(project, state.id, (s) => ({ ...s, name })),
      ),
    );
  }

  /** Removes a state for good. */
  async remove(project: string, ref: string): Promise<StateView> {
    const { state } = await this.find(project, ref);
    await this.stored('Removing the version', () => this.keeper.remove(project, state.id));
    return view(state);
  }

  /** Keeps what a film export is made of, so that it is there when the export is published. */
  exported(room: Room, exportId: string): void {
    this.keeper.keep(room, 'exported', { exported: exportId }).catch(() => undefined);
  }

  /** A film was published: the state it was made of stays, or the present one when that is gone. */
  async published(project: string, exportId: string, name: string, version: number): Promise<void> {
    if (!this.keeper.enabled) return;
    const why = `published ${name} ${version}`;
    try {
      const made = shownStates(await this.keeper.lines(project)).find((s) => s.exports?.includes(exportId));
      if (made) await this.keeper.edit(project, made.id, (s) => ({ ...s, why }));
      else {
        const room = await this.ctx.rooms.open(project);
        if (room) await this.keeper.keep(room, why);
      }
    } catch (err) {
      this.ctx.log.warn(
        { err: errorMessage(err), project, export: exportId },
        'keeping the published version failed',
      );
    }
  }

  // ---------------------------------------------------------------- looking

  private async files(project: string, ref: string): Promise<{ state: StateLine; files: StateFiles }> {
    const { state, lines } = await this.find(project, ref);
    const files = await this.stored('Reading the version', () =>
      this.keeper.store.files(project, state, lines),
    );
    return { state, files: { files } };
  }

  private async work<K extends keyof HistoryAnswers>(
    what: string,
    project: { id: string; scene: SceneDoc } | null,
    work: HistoryWork & { do: K },
    signal?: AbortSignal,
  ): Promise<HistoryAnswers[K]> {
    const all = signal ? AbortSignal.any([signal, this.controller.signal]) : this.controller.signal;
    for (let tries = 0; ; tries++) {
      try {
        const answer = await this.ctx.services.renderer.history(project, work, all);
        if ('refused' in answer) throw new ToolError(answer.refused, answer.code);
        return answer as HistoryAnswers[K];
      } catch (err) {
        if (err instanceof ToolError || isCancelled(err)) throw err;
        if (!isOutOfMemory(err)) throw new ToolError(`${what} failed: ${errorMessage(err)}`);
        if (err.reason === 'shared' && !tries) continue;
        throw new ToolError(`${what} failed: ${err.message}`, 'OUT_OF_MEMORY');
      }
    }
  }

  /** What is otherwise now than in a state, or in a later state `than`. */
  async compare(
    project: { id: string; scene: SceneDoc },
    ref: string,
    than?: string,
    signal?: AbortSignal,
  ): Promise<FilmCompared & { from: StateView; to: StateView | null }> {
    const from = await this.files(project.id, ref);
    const to = than === undefined ? null : await this.files(project.id, than);
    const c = await this.work(
      'Comparing the versions',
      to ? null : project,
      { do: 'compare', state: from.files, ...(to ? { with: to.files } : {}) },
      signal,
    );
    return { ...c, from: view(from.state), to: to && view(to.state) };
  }

  /** A document of a state, to draw pictures of: not to be changed. */
  async scene(project: string, ref: string): Promise<{ scene: SceneDoc; state: StateView }> {
    const { state, files } = await this.files(project, ref);
    const key = `${project} ${state.id}`;
    let doc = this.scenes.get(key);
    if (doc) this.scenes.delete(key);
    else {
      doc = openState(files);
      doc.catch(() => this.scenes.delete(key));
    }
    this.scenes.set(key, doc);
    for (const old of [...this.scenes.keys()].slice(0, -KEPT_OPEN)) this.scenes.delete(old);
    return { scene: await doc, state: view(state) };
  }

  /** Makes a project of a state, beside the one it is of. */
  async open(
    project: string,
    ref: string,
    name?: string,
    signal?: AbortSignal,
  ): Promise<{ room: Room; state: StateView }> {
    const { state, files } = await this.files(project, ref);
    const { update, name: was } = await this.work(
      'Opening the version',
      null,
      { do: 'open', state: files },
      signal,
    );
    const { rooms } = this.ctx;
    const room = await withProjectNames(rooms, async () => {
      const wanted = name ?? `${was}, ${state.name ?? shortTime(state.time)}`;
      const free = await freeProjectName(rooms, wanted.trim().slice(0, 190) || 'Untitled');
      return rooms.createProject({ name: free, update });
    });
    this.ctx.log.info({ project, state: state.id, opened: room.id }, 'version of a project opened');
    return { room, state: view(state) };
  }

  // ---------------------------------------------------------------- going back

  private async workOut(room: Room, state: string, what: BackTo, signal?: AbortSignal): Promise<BackPatch> {
    const project = { id: room.id, scene: room.scene };
    const { state: line, files } = await this.files(room.id, state);
    const r =
      'restore' in what
        ? await this.work(
            'Going back to the version',
            project,
            { do: 'restore', state: files, project: room.id, approved: what.restore.approved === true },
            signal,
          )
        : await this.work(
            'Taking it from the version',
            project,
            { do: 'take', state: files, project: room.id, ...what.take },
            signal,
          );
    return { ...r, state: view(line) };
  }

  /** Keeps the project as it is before something goes back; the state to go back to, by its id. */
  private async keptBefore(room: Room, ref: string, what: BackTo, who?: string) {
    // ('last' is the one before the one that is kept now)
    const { state } = await this.find(room.id, ref);
    const before = await this.stored('Keeping the version before', () =>
      this.keeper.keep(room, 'restore' in what ? 'before restore' : 'before taking back', { who }),
    );
    return { id: state.id, before };
  }

  /**
   * Works out what goes back and has `use` take it while the project is as it was made for; anew when others changed
   * something of it meanwhile, as it would undo that. When they do so every time it is refused.
   */
  private async settled<T>(
    room: Room,
    state: string,
    what: BackTo,
    signal: AbortSignal | undefined,
    use: (patch: DocPatch, r: BackPatch, tries: number) => T,
  ): Promise<T> {
    const meanwhile = new Meanwhile(room.scene);
    try {
      for (let tries = 1; tries <= TRIES; tries++) {
        meanwhile.start();
        const r = await this.workOut(room, state, what, signal);
        if (room.destroyed) throw new ToolError('The project was closed meanwhile', 'UNAVAILABLE');
        const { patch } = readPatch(r.patch, room.id);
        if (!meanwhile.meets(patch)) return use(patch, r, tries);
      }
    } finally {
      meanwhile.stop();
    }
    this.ctx.log.info(
      { project: room.id, state, tries: TRIES },
      'going back to a version gave way to others',
    );
    throw new ToolError(
      'Somebody is changing the same part of the project right now, and going back would undo that. Nothing was written: try again in a moment',
      'CHANGED_MEANWHILE',
    );
  }

  /** What goes back, for a browser to write into its own document; the project is kept as it is before. */
  async goBackPatch(
    room: Room,
    ref: string,
    what: BackTo,
    o: { who?: string; signal?: AbortSignal } = {},
  ): Promise<BackPatch> {
    const { id } = await this.keptBefore(room, ref, what, o.who);
    return this.settled(room, id, what, o.signal, (_patch, r) => r);
  }

  /** Keeps the project as it is, works out what goes back and has `write` write it. */
  async goBack(
    room: Room,
    ref: string,
    what: BackTo,
    write: (patch: DocPatch) => void,
    o: { who?: string; signal?: AbortSignal } = {},
  ): Promise<BackDone> {
    const { id, before } = await this.keptBefore(room, ref, what, o.who);
    return this.settled(room, id, what, o.signal, (patch, r, tries) => {
      const full = growthCheck(room.scene, r.patch.length, r.patch.length);
      if (full) throw new ToolError(`What comes back does not fit: ${full}`, 'OUT_OF_MEMORY');
      if (!patchIsEmpty(patch)) write(patch);
      this.ctx.log.info(
        { project: room.id, state: id, taken: r.told.taken.length, ...patchSize(patch), tries },
        'restore' in what ? 'project restored to a version' : 'taken back from a version',
      );
      return { ...r.told, state: r.state, before: before?.id ?? null, changed: patchSize(patch) };
    });
  }

  /** {@link goBack} written by the server itself, for somebody without a document of his own. */
  goBackHere(
    room: Room,
    ref: string,
    what: BackTo,
    o: { who?: string; signal?: AbortSignal } = {},
  ): Promise<BackDone> {
    return this.goBack(
      room,
      ref,
      what,
      (patch) => applyPatch(room.scene, patch, { type: 'history', name: o.who }),
      o,
    );
  }
}
