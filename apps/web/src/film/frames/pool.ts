import type { FilmFinding, SceneDoc } from '@3d-editor/core';
import { DocThread, pageWorker, type Answer, type WorkerLike } from '../../playback/doc-thread';
import type { MoviesAt } from '../movies/picture-files';
import { serveFrames } from './engine';
import type { FrameRequest, Picture, PictureWish } from './protocol';

/*
 * Draws pictures of the film in workers, the most wanted first: the exact frame, then frames ahead of
 * the playhead, then the shots' little pictures. A worker draws one picture at a time and stops when
 * nothing was asked of it for a while.
 */

export const URGENCY = { EXACT: 0, AHEAD: 1, THUMB: 2 } as const;

const IDLE_MS = 20_000;

export interface FramePoolOptions {
  threads?: number;
  worker?: (name: string) => WorkerLike<Answer>;
  idleMs?: number;
}

interface Job {
  work: { type: 'picture'; wish: PictureWish } | { type: 'checks' } | { type: 'motion' };
  urgency: number;
  order: number;
  signal?: AbortSignal;
  resolve(result: never): void;
  reject(e: Error): void;
}

export const frameWorker = (name: string): WorkerLike<Answer> =>
  typeof Worker === 'function'
    ? new Worker(new URL('./frame.worker.ts', import.meta.url), { type: 'module', name })
    : pageWorker<FrameRequest, Answer>((post) => serveFrames((r) => post(r)));

/** A picture that is no longer wanted. */
export class Dropped extends Error {}

export class FramePool {
  private readonly threads: { thread: DocThread<FrameRequest>; busy: boolean }[] = [];
  private readonly most: number;
  private queue: Job[] = [];
  private order = 0;
  private idle: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly source: {
      doc: SceneDoc;
      revision(): number;
      /** Where the files of moving pictures are; null: nowhere. */
      movies?: () => MoviesAt | null;
    },
    private readonly opts: FramePoolOptions = {},
  ) {
    const cores = typeof navigator === 'undefined' ? 4 : (navigator.hardwareConcurrency ?? 4);
    this.most = opts.threads ?? Math.min(3, Math.max(1, Math.floor(cores / 2) - 1));
  }

  /** Draws a picture; rejects with `Dropped` when `signal` says it is not wanted before it begins. */
  draw(wish: PictureWish, urgency: number, signal?: AbortSignal): Promise<Picture> {
    return this.ask({ type: 'picture', wish }, urgency, signal);
  }

  /** What is missing or wrong in the film as it is (core `filmChecks`), found without holding up the page. */
  checks(signal?: AbortSignal): Promise<FilmFinding[]> {
    return this.ask({ type: 'checks' }, URGENCY.AHEAD, signal);
  }

  /** How the people of the film move (core `motionSteps`): all that only watching it would show. */
  motion(signal?: AbortSignal): Promise<FilmFinding[]> {
    return this.ask({ type: 'motion' }, URGENCY.AHEAD, signal);
  }

  private ask<T>(work: Job['work'], urgency: number, signal?: AbortSignal): Promise<T> {
    return new Promise((resolve, reject) => {
      this.queue.push({ work, urgency, order: this.order++, signal, resolve, reject });
      this.pump();
    });
  }

  /** How many pictures are drawn at a time. */
  get size(): number {
    return this.most;
  }

  /** Pictures waiting for a worker. */
  get waiting(): number {
    return this.queue.length;
  }

  private pump(): void {
    if (this.idle) clearTimeout(this.idle);
    this.idle = null;
    this.queue = this.queue.filter((j) => {
      if (j.signal?.aborted) j.reject(new Dropped());
      return !j.signal?.aborted;
    });
    while (this.queue.length) {
      let t = this.threads.find((x) => !x.busy);
      if (!t) {
        if (this.threads.length >= this.most) return;
        const name = `film-frames-${this.threads.length}`;
        t = { thread: new DocThread(() => (this.opts.worker ?? frameWorker)(name)), busy: false };
        this.threads.push(t);
      }
      this.queue.sort((a, b) => a.urgency - b.urgency || a.order - b.order);
      const job = this.queue.shift()!;
      const mine = t;
      mine.busy = true;
      mine.thread.send(this.source.doc, this.source.revision());
      const movies = (this.source.doc.hasMovies() && this.source.movies?.()) || undefined;
      mine.thread
        .ask<never>(job.work.type === 'motion' ? job.work : { ...job.work, ...(movies && { movies }) })
        .then(job.resolve, job.reject)
        .finally(() => {
          mine.busy = false;
          this.pump();
        });
    }
    if (this.threads.every((x) => !x.busy))
      this.idle = setTimeout(() => this.stop(), this.opts.idleMs ?? IDLE_MS);
  }

  stop(): void {
    if (this.idle) clearTimeout(this.idle);
    this.idle = null;
    for (const j of this.queue.splice(0)) j.reject(new Dropped());
    for (const t of this.threads.splice(0)) t.thread.stop(new Dropped());
  }
}
