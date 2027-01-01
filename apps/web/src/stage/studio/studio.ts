import { DocThread, pageWorker, type Answer, type WorkerLike } from '../../playback/doc-thread';
import { serveStudio } from './engine';
import { figureProject } from './figures';
import { sceneOf, type StudioPicture, type StudioRequest, type StudioWish } from './protocol';

/*
 * The page's side of the studio (protocol.ts): pictures by wish, each drawn once and kept. What nobody
 * waits for any more is not drawn. Two workers at the most, gone when nothing was asked for a while.
 */

const IDLE_MS = 30_000;
/** Pictures kept: some 300 of 200 × 200 are 48 MB. */
const KEPT_BYTES = 48 * 1024 * 1024;

export class Unwanted extends Error {}

interface Job {
  key: string;
  wish: StudioWish;
  width: number;
  height: number;
  wanted: number;
  promise: Promise<StudioPicture>;
  resolve(p: StudioPicture): void;
  reject(e: Error): void;
  running: boolean;
  first: boolean;
}

const studioWorker = (name: string): WorkerLike<Answer> =>
  typeof Worker === 'function'
    ? new Worker(new URL('./studio.worker.ts', import.meta.url), { type: 'module', name })
    : pageWorker<StudioRequest, Answer>((post) => serveStudio((r) => post(r)));

export class Studio {
  private readonly pictures = new Map<string, StudioPicture>();
  private bytes = 0;
  private jobs: Job[] = [];
  private threads: { thread: DocThread<StudioRequest & { type: 'studio' }>; busy: boolean; scene: string }[] =
    [];
  private idle: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly worker: (name: string) => WorkerLike<Answer> = studioWorker,
    private readonly most = Math.min(
      2,
      Math.max(1, Math.floor((globalThis.navigator?.hardwareConcurrency ?? 4) / 2) - 1),
    ),
  ) {}

  /** The picture when it is drawn already. */
  has(wish: StudioWish, width: number, height: number): StudioPicture | null {
    const key = `${width}x${height} ${JSON.stringify(wish)}`;
    const p = this.pictures.get(key);
    if (!p) return null;
    this.pictures.delete(key);
    this.pictures.set(key, p);
    return p;
  }

  /**
   * Draws a picture; rejects with `Unwanted` when everybody who asked for it has let go (`signal`).
   * `first`: before all that wait, for the large picture somebody works on.
   */
  draw(
    wish: StudioWish,
    width: number,
    height: number,
    signal?: AbortSignal,
    first = false,
  ): Promise<StudioPicture> {
    const ready = this.has(wish, width, height);
    if (ready) return Promise.resolve(ready);
    const key = `${width}x${height} ${JSON.stringify(wish)}`;
    let job = this.jobs.find((j) => j.key === key);
    if (!job) {
      let resolve!: Job['resolve'];
      let reject!: Job['reject'];
      const promise = new Promise<StudioPicture>((a, b) => ((resolve = a), (reject = b)));
      job = { key, wish, width, height, wanted: 0, promise, resolve, reject, running: false, first };
      if (first) this.jobs.unshift(job);
      else this.jobs.push(job);
    }
    const mine = job;
    mine.wanted++;
    signal?.addEventListener('abort', () => {
      if (--mine.wanted > 0 || mine.running || !this.jobs.includes(mine)) return;
      this.jobs = this.jobs.filter((j) => j !== mine);
      mine.reject(new Unwanted());
    });
    // wishes of one moment are looked at together, in their order
    queueMicrotask(() => this.pump());
    return mine.promise;
  }

  private pump(): void {
    if (this.idle) clearTimeout(this.idle);
    this.idle = null;
    for (;;) {
      const waiting = this.jobs.filter((j) => !j.running);
      if (!waiting.length) break;
      let t = this.threads.find((x) => !x.busy);
      if (!t) {
        if (this.threads.length >= this.most) return;
        const name = `studio-${this.threads.length}`;
        t = { thread: new DocThread(() => this.worker(name)), busy: false, scene: '' };
        this.threads.push(t);
      }
      const mine = t;
      const taken = new Set(this.threads.filter((x) => x !== mine && x.busy).map((x) => x.scene));
      const job =
        waiting.find((j) => j.first) ??
        waiting.find((j) => sceneOf(j.wish) === mine.scene) ??
        waiting.find((j) => !taken.has(sceneOf(j.wish))) ??
        waiting[0];
      job.running = mine.busy = true;
      const { wish, width, height } = job;
      const scene = sceneOf(wish);
      // a worker always has the scene it drew last: a figure need not be sent for each of its pictures
      const project = mine.scene !== scene && wish.kind === 'person' && 'figure' in wish;
      mine.scene = scene;
      // (a figure may be gone or changed by now: that fails this picture, and the worker goes on)
      const ask = async () =>
        mine.thread.ask<StudioPicture>({
          type: 'studio',
          wish,
          width,
          height,
          ...(project ? { project: figureProject(wish.figure) } : {}),
        });
      ask()
        .then(
          (p) => {
            this.keep(job.key, p);
            job.resolve(p);
          },
          (e: Error) => {
            mine.scene = '';
            job.reject(e);
          },
        )
        .finally(() => {
          this.jobs = this.jobs.filter((j) => j !== job);
          mine.busy = false;
          this.pump();
        });
    }
    if (this.threads.every((x) => !x.busy)) this.idle = setTimeout(() => this.stop(), IDLE_MS);
  }

  private keep(key: string, p: StudioPicture): void {
    this.pictures.set(key, p);
    this.bytes += p.data.length;
    for (const [k, old] of this.pictures) {
      if (this.bytes <= KEPT_BYTES || k === key) break;
      this.pictures.delete(k);
      this.bytes -= old.data.length;
    }
  }

  /** Ends the workers; the pictures stay. */
  stop(): void {
    for (const t of this.threads.splice(0)) t.thread.stop(new Unwanted());
  }
}

let shared: Studio | null = null;
/** One studio for the page: its pictures belong to no project. */
export const studio = (): Studio => (shared ??= new Studio());
