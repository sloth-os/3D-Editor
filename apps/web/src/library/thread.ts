import type {
  LibraryWork,
  LibraryWorkAnswers,
  ProjectOpened,
  ProjectPacked,
  SceneDoc,
} from '@3d-editor/core';
import { DocThread, pageWorker, type Answer, type WorkerLike } from '../playback/doc-thread';
import type { ProjectSession } from '../project/session';
import { serveLibrary, type LibraryRequest } from './protocol';

/* The page's side of the library's worker (protocol.ts): one at a time, gone when nothing was asked for a while. */

const IDLE_MS = 30_000;
export const SAVED_WITH = `3d-editor-web/${__APP_VERSION__}`;

const libraryWorker = (): WorkerLike<Answer> =>
  typeof Worker === 'function'
    ? new Worker(new URL('./library.worker.ts', import.meta.url), { type: 'module', name: 'library' })
    : pageWorker<LibraryRequest, Answer>((post) => serveLibrary((a) => post(a)));

/** A document the worker may hold: `key` names it as it is now. */
export interface Held {
  key: string;
  bytes: () => Uint8Array | Promise<Uint8Array>;
}

/** A project opened again counts its changes from the start: each session has a number of its own. */
const sessions = new WeakMap<ProjectSession, number>();
let opened = 0;

export const heldSession = (s: ProjectSession): Held => ({
  key: `open ${sessions.get(s) ?? (sessions.set(s, ++opened), opened)} ${s.revision.peek()}`,
  bytes: () => s.doc.encodeState(),
});

class LibraryThread {
  private readonly thread = new DocThread<LibraryRequest>(libraryWorker);
  private last: Promise<unknown> = Promise.resolve();
  private held: string | null = null;
  private idle: ReturnType<typeof setTimeout> | null = null;

  /** One piece of work after the other: what one holds must not go while it is at work. */
  private next<T>(run: () => Promise<T>): Promise<T> {
    const mine = this.last.then(() => {
      if (this.idle) clearTimeout(this.idle);
      return run();
    });
    const done = mine.catch(() => undefined);
    this.last = done;
    void done.then(() => {
      if (this.last !== done) return;
      this.idle = setTimeout(() => {
        this.held = null;
        this.thread.stop();
      }, IDLE_MS);
    });
    return mine;
  }

  /** Lists or takes things of a document. */
  work<K extends keyof LibraryWorkAnswers>(
    doc: Held,
    work: LibraryWork & { do: K },
  ): Promise<LibraryWorkAnswers[K]> {
    return this.next(async () => {
      if (this.held !== doc.key) {
        this.held = null;
        // (a copy goes: whoever gave the bytes may need them again)
        await this.thread.ask({ type: 'hold', key: doc.key, bytes: await doc.bytes() });
        this.held = doc.key;
      }
      return this.thread.ask<LibraryWorkAnswers[K]>({ type: 'work', key: doc.key, work });
    });
  }

  /** The whole project as a file. */
  pack(doc: SceneDoc, picture: Uint8Array | null): Promise<ProjectPacked> {
    return this.next(() => {
      const state = doc.encodeState();
      return this.thread.ask<ProjectPacked>(
        { type: 'pack', state, name: doc.name, picture, savedWith: SAVED_WITH },
        [state.buffer],
      );
    });
  }

  /** What a project file holds. */
  open(bytes: Uint8Array): Promise<ProjectOpened> {
    return this.next(() => this.thread.ask<ProjectOpened>({ type: 'open', bytes }));
  }
}

export const libraryThread = new LibraryThread();
