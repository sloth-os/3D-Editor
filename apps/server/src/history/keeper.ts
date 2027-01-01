import { createHash } from 'node:crypto';
import * as Y from 'yjs';
import { MemoryFileStore, SHOT_FILM_MAP, getShots, stateCounts } from '@3d-editor/core';
import type { ServerConfig } from '../config';
import type { Log } from '../observability/log';
import type { ServerMetrics } from '../observability/metrics';
import { errorMessage } from '../observability/tracing';
import { STORAGE_ORIGIN, SyncConnection, settlesBefore, type Room } from '../sync/room';
import type { RoomManager } from '../sync/room-manager';
import { HistoryStore, newStateId, packState, shownStates, stateFile, type StateLine } from './store';
import { without } from './thin';

/*
 * Keeps states of the projects people and agents work on (docs/storage-and-sync.md "Versions"). What a state holds is
 * read from the document at once, before anything else can change it: as a rule the changes since a whole state that is
 * kept already, which takes a few milliseconds also for a film of a hundred megabytes. It is packed and stored after
 * that, one state after the other, and a failure is logged: work never waits for it.
 */

/** A project somebody works on gets a state this often. */
export const AUTO_MS = 15 * 60_000;
/** An agent that begins right after a state was kept needs none of its own. */
const AGENT_MS = 5 * 60_000;
/** The same operator run again and again gets one state. */
const AGAIN_MS = 60_000;
/** Changes that are this large, or half as large as the whole, are kept as a whole state again. */
const LARGE = 2 * 1024 * 1024;
/** How long opening a project waits for its list of states. */
const LIST_WAIT_MS = 3000;
/** A server without storage keeps states in its memory. */
const MEMORY_LIMIT = 128 * 1024 * 1024;
const APPROVED = ':approved';
/** A document with no more objects and no shots: a project nobody has begun. */
const BARE = 3;

const markOf = (doc: Y.Doc): string =>
  createHash('sha1')
    .update(Y.encodeSnapshot(Y.snapshot(doc)))
    .digest('hex')
    .slice(0, 24);

/** Whether a document has all that the one of a state vector had. */
function hasAll(doc: Y.Doc, vector: Uint8Array): boolean {
  const now = Y.decodeStateVector(Y.encodeStateVector(doc));
  for (const [client, clock] of Y.decodeStateVector(vector)) if ((now.get(client) ?? 0) < clock) return false;
  return true;
}

/** What the keeper knows of an open project. */
class Kept {
  /** The lines as they were last read or written, with those on their way. */
  lines: StateLine[] = [];
  /** Who has changed something since the last state. */
  who = new Set<string>();
  readonly sessions = new Set<string>();
  changed = false;
  timer: ReturnType<typeof setTimeout> | null = null;
  ready: Promise<void> = Promise.resolve();
  detach: () => void = () => undefined;
}

export interface KeeperDeps {
  config: Pick<ServerConfig, 'history' | 'historyMaxBytes'>;
  log: Log;
  metrics: ServerMetrics;
  rooms: RoomManager;
}

export interface KeepOptions {
  name?: string;
  /** Who asks: added to those who have changed something. */
  who?: string;
  /** The film export that is made of it. */
  exported?: string;
}

export class HistoryKeeper {
  readonly store: HistoryStore;
  readonly enabled: boolean;
  private readonly memory: boolean;
  private readonly limit: number;
  private readonly open = new Map<Room, Kept>();
  /** The writes of a project, one after the other. */
  private readonly writing = new Map<string, Promise<unknown>>();
  private readonly off: (() => void)[] = [];

  constructor(private readonly deps: KeeperDeps) {
    const files = deps.rooms?.persistence?.store ?? null;
    this.memory = !files;
    this.store = new HistoryStore(files?.fs ?? new MemoryFileStore(), (id) =>
      files ? files.projectDir(id) : `/${id}`,
    );
    const { history, historyMaxBytes } = deps.config;
    this.enabled = history;
    this.limit = files ? historyMaxBytes : Math.min(historyMaxBytes, MEMORY_LIMIT);
    if (!this.enabled || !deps.rooms?.onRoomOpened) return;
    this.off.push(
      deps.rooms.onRoomOpened((room) => this.attach(room)),
      deps.rooms.onRoomClosed((room) => this.letGo(room)),
    );
  }

  /** Stops keeping, and waits for what is being written until `deadline`. */
  async close(deadline: number): Promise<void> {
    for (const off of this.off) off();
    for (const room of [...this.open.keys()]) this.detach(room);
    await settlesBefore(Promise.allSettled([...this.writing.values()]), deadline);
  }

  // ---------------------------------------------------------------- rooms

  private async attach(room: Room): Promise<void> {
    const kept = new Kept();
    this.open.set(room, kept);
    const { ydoc } = room.scene;
    const onUpdate = (_u: Uint8Array, origin: unknown) => this.onUpdate(room, kept, origin);
    const before = (t: Y.Transaction) => this.onBefore(room, kept, t.origin);
    ydoc.on('update', onUpdate);
    ydoc.on('beforeTransaction', before);
    const films = room.scene.map(SHOT_FILM_MAP);
    const onFilms = (e: Y.YMapEvent<unknown>, t: Y.Transaction) => this.onApproval(room, e, t.origin);
    films.observe(onFilms);
    room.onKeep = (conn, why) => this.fromBrowser(room, conn, why);
    kept.detach = () => {
      ydoc.off('update', onUpdate);
      ydoc.off('beforeTransaction', before);
      films.unobserve(onFilms);
      room.onKeep = null;
    };
    kept.ready = this.store.lines(room.id).then(
      (lines) => {
        const own = kept.lines.filter((s) => !lines.some((x) => x.id === s.id));
        kept.lines = [...lines, ...own];
      },
      (err: unknown) =>
        this.deps.log.warn(
          { err: errorMessage(err), project: room.id },
          'reading the states of a project failed',
        ),
    );
    await settlesBefore(kept.ready, Date.now() + LIST_WAIT_MS);
  }

  private detach(room: Room): void {
    const kept = this.open.get(room);
    if (!kept) return;
    this.open.delete(room);
    if (kept.timer) clearTimeout(kept.timer);
    kept.detach();
  }

  private letGo(room: Room): void {
    this.detach(room);
    if (this.memory) void this.queue(room.id, () => this.store.remove(room.id)).catch(() => undefined);
  }

  /** The name a change goes by. */
  private nameOf(room: Room, origin: unknown): string | null {
    if (origin instanceof SyncConnection) {
      const p = room.presence().find((x) => x.connectionId === origin.id);
      return p?.state.user?.name ?? origin.clientInfo.name ?? null;
    }
    const by = origin as { session?: string; name?: string } | null;
    if (by?.session === undefined) return by?.name ?? null;
    return room.agentNames.get(by.session) ?? 'agent';
  }

  private onUpdate(room: Room, kept: Kept, origin: unknown): void {
    // what another server wrote is kept by that one
    if (origin === STORAGE_ORIGIN) return;
    kept.changed = true;
    const name = this.nameOf(room, origin);
    if (name) kept.who.add(name);
    if (kept.timer) return;
    kept.timer = setTimeout(() => {
      kept.timer = null;
      if (kept.changed) void this.keep(room, 'auto').catch(() => undefined);
    }, AUTO_MS);
    kept.timer.unref?.();
  }

  /** The first change of an agent, and of people after the project was opened: what was there before it is kept. */
  private onBefore(room: Room, kept: Kept, origin: unknown): void {
    const agent = origin as { type?: string; session?: string } | null;
    const key =
      origin instanceof SyncConnection ? 'people' : agent?.type === 'mcp' ? (agent.session ?? '') : null;
    if (key === null || kept.sessions.has(key)) return;
    kept.sessions.add(key);
    const last = shownStates(kept.lines)[0];
    if (last && Date.now() - last.time < (key === 'people' ? AUTO_MS : AGENT_MS)) return;
    const { scene } = room;
    if (!last && scene.map('objects').size <= BARE && !stateCounts(scene).shots && !scene.getScript()) return;
    void this.keep(room, key === 'people' ? 'auto' : "before an agent's work").catch(() => undefined);
  }

  /** Shots were approved: what they are now is kept, once the change is through. */
  private onApproval(room: Room, e: Y.YMapEvent<unknown>, origin: unknown): void {
    if (origin === STORAGE_ORIGIN) return;
    const ids = [...e.keysChanged]
      .filter((k) => k.endsWith(APPROVED) && e.target.get(k))
      .map((k) => k.slice(0, -APPROVED.length));
    if (!ids.length) return;
    const names = getShots(room.scene)
      .filter((s) => ids.includes(s.id))
      .map((s) => s.name);
    const why = `approved ${names.length > 6 ? `${names.length} shots` : names.join(', ')}`;
    setImmediate(() => void this.keep(room, why).catch(() => undefined));
  }

  private fromBrowser(room: Room, conn: SyncConnection, why: string): void {
    const who = this.nameOf(room, conn) ?? undefined;
    void this.keep(room, why, { who }).catch(() => undefined);
  }

  // ---------------------------------------------------------------- keeping

  /**
   * Keeps the project as it is at this moment. Resolves with the state once it is stored: the last one when nothing
   * has changed since; null when states are not kept. Rejects when storage fails (logged).
   */
  async keep(room: Room, why: string, o: KeepOptions = {}): Promise<StateLine | null> {
    const kept = this.open.get(room);
    if (!this.enabled || !kept) return null;
    const now = Date.now();
    const last = shownStates(kept.lines)[0];
    if (last && !o.name && last.why === why && why.startsWith('before ') && now - last.time < AGAIN_MS)
      return last;
    const mark = markOf(room.scene.ydoc);
    // (another name is another version, though nothing has changed: it takes some hundred bytes)
    if (last?.mark === mark && !(o.name && last.name && last.name !== o.name)) {
      kept.changed = false;
      return this.sameAgain(room, kept, last, why, o);
    }
    const { line, update } = this.capture(room, kept, why, mark, now, o);
    if (kept.timer) clearTimeout(kept.timer);
    kept.timer = null;
    kept.changed = false;
    kept.who = new Set();
    // the next one may be taken before this one is stored
    kept.lines = [...kept.lines, line];
    return this.write(room, kept, line, update);
  }

  /** Nothing has changed since the last state: it gets the name, or becomes the published one. */
  private async sameAgain(
    room: Room,
    kept: Kept,
    last: StateLine,
    why: string,
    o: KeepOptions,
  ): Promise<StateLine> {
    const better = /^(?:published|approved)/.test(why) || (o.name && last.why === 'auto');
    if (!better && !o.name && !o.exported) return last;
    const change = (s: StateLine): StateLine => ({
      ...s,
      ...(better ? { why } : {}),
      ...(o.name ? { name: o.name } : {}),
      ...(o.exported ? { exports: [...(s.exports ?? []), o.exported] } : {}),
    });
    return this.edit(room.id, last.id, change, kept);
  }

  /** Reads the state from the document: nothing else runs meanwhile. */
  private capture(
    room: Room,
    kept: Kept,
    why: string,
    mark: string,
    now: number,
    o: KeepOptions,
  ): { line: StateLine; update: Uint8Array } {
    const { scene } = room;
    const { ydoc } = scene;
    const base = kept.lines.filter((s) => !s.base && s.sv).sort((a, b) => b.time - a.time)[0];
    const vector = base && Buffer.from(base.sv!, 'base64');
    let update: Uint8Array | null = null;
    if (base && vector && hasAll(ydoc, vector)) {
      const changes = Y.encodeStateAsUpdate(ydoc, vector);
      if (changes.length <= Math.max(LARGE, base.bytes / 2)) update = changes;
    }
    const id = newStateId();
    const line: StateLine = {
      id,
      time: now,
      name: o.name ?? null,
      why,
      who: [...new Set([...kept.who, ...(o.who ? [o.who] : [])])].slice(0, 8),
      bytes: 0,
      file: stateFile(now, id),
      ...(update ? { base: base!.id } : { sv: Buffer.from(Y.encodeStateVector(ydoc)).toString('base64') }),
      mark,
      ...(o.exported ? { exports: [o.exported] } : {}),
      ...stateCounts(scene),
    };
    return { line, update: update ?? scene.encodeState() };
  }

  private async write(
    room: Room,
    kept: Kept,
    line: StateLine,
    update: Uint8Array,
  ): Promise<StateLine | null> {
    const { log, metrics } = this.deps;
    try {
      return await this.queue(room.id, async () => {
        // the folder of a project that was never saved would look like a project of its own
        if (!this.memory && !room.persisted) await room.flush();
        if (this.deps.rooms.isDeleted(room.id) || (!this.memory && !room.persisted)) {
          this.forget(kept, line);
          return null;
        }
        const file = await packState(line, update);
        line.bytes = file.length;
        const done = await this.store.add(room.id, line, file, this.limit, Date.now());
        metrics.historyStates.inc({ what: 'kept' });
        if (!done) {
          kept.lines = await this.store.lines(room.id);
          return shownStates(kept.lines)[0] ?? null;
        }
        this.learn(kept, done.lines);
        if (done.gone.length) {
          metrics.historyStates.inc({ what: 'let_go' }, done.gone.length);
          log.info(
            {
              project: room.id,
              states: done.gone.map((s) => ({
                id: s.id,
                time: new Date(s.time).toISOString(),
                why: s.why,
                bytes: s.bytes,
              })),
            },
            'older states of a project let go',
          );
        }
        log.debug(
          { project: room.id, state: line.id, why: line.why, bytes: line.bytes },
          'state of a project kept',
        );
        return done.lines.find((s) => s.id === line.id) ?? null;
      });
    } catch (err) {
      this.forget(kept, line);
      metrics.historyStates.inc({ what: 'failed' });
      log.warn(
        { err: errorMessage(err), project: room.id, why: line.why },
        'keeping a state of a project failed',
      );
      throw err;
    }
  }

  /** A state that was not stored, and those that would be changes to it. */
  private forget(kept: Kept, line: StateLine): void {
    kept.lines = kept.lines.filter((s) => s.id !== line.id && s.base !== line.id);
    kept.changed = true;
  }

  /** What is stored, and what is on its way still. */
  private learn(kept: Kept, lines: readonly StateLine[]): void {
    const stored = new Set(lines.map((s) => s.id));
    kept.lines = [...lines, ...kept.lines.filter((s) => !stored.has(s.id) && s.bytes === 0)];
  }

  private queue<T>(project: string, run: () => Promise<T>): Promise<T> {
    const next = (this.writing.get(project) ?? Promise.resolve()).catch(() => undefined).then(run);
    this.writing.set(project, next);
    const done = () => {
      if (this.writing.get(project) === next) this.writing.delete(project);
    };
    next.then(done, done);
    return next;
  }

  // ---------------------------------------------------------------- the list

  /** The states of a project, newest first, with those others need. */
  async lines(project: string): Promise<StateLine[]> {
    await this.writing.get(project)?.catch(() => undefined);
    const lines = await this.store.lines(project);
    const kept = this.keptOf(project);
    if (kept) this.learn(kept, lines);
    return lines;
  }

  private keptOf(project: string): Kept | undefined {
    for (const [room, kept] of this.open) if (room.id === project) return kept;
    return undefined;
  }

  /** Changes a line; the state must be there. */
  async edit(
    project: string,
    id: string,
    change: (s: StateLine) => StateLine,
    kept = this.keptOf(project),
  ): Promise<StateLine> {
    return this.queue(project, async () => {
      let found: StateLine | undefined;
      const done = await this.store.change(project, (lines) => {
        found = undefined;
        const next = lines.map((s) => (s.id === id && !s.hidden ? (found = change(s)) : s));
        return found ? next : null;
      });
      if (!done || !found) throw new Error(`state ${id} is gone`);
      if (kept) this.learn(kept, done.lines);
      return found;
    });
  }

  /** Takes a state away; what others are changes to stays as a hidden one. */
  async remove(project: string, id: string): Promise<void> {
    await this.queue(project, async () => {
      const done = await this.store.change(project, (lines) => without(lines, new Set([id])));
      const kept = this.keptOf(project);
      if (kept && done) this.learn(kept, done.lines);
    });
  }

  /** Looks for states whose line another server wrote over. */
  async mend(project: string): Promise<void> {
    const back = await this.queue(project, () => this.store.mend(project, Date.now()));
    if (back.length)
      this.deps.log.info({ project, states: back.map((s) => s.id) }, 'states of a project found again');
  }
}
