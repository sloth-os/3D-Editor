import { signal } from '@preact/signals';
import type { FilmExportInput } from '@3d-editor/core';
import {
  deleteVideoExport,
  exportFinished,
  isAbort,
  listVideoExports,
  publishVideoExport,
  startFilmExport,
  type ExportFile,
  type ExportJob,
} from '../../io/store-client';

/*
 * The exports of a project's film on the server: one list for the panels that show them, asked for as long
 * as one of them is open: often while a film is made, now and then otherwise, since others start exports too.
 */

const BUSY_MS = 1000;
const IDLE_MS = 20_000;
/** Failed requests in a row after which it says so. */
const FAILURES = 4;

/** Whether a film is a master for other programs, which no browser plays. */
export const isMaster = (film: Pick<ExportFile, 'name'>): boolean => film.name.endsWith('.mov');

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

export class FilmJobs {
  readonly list = signal<readonly ExportJob[]>([]);
  /** The export that is looked at. */
  readonly shown = signal<string | null>(null);
  readonly error = signal<string | null>(null);
  readonly loaded = signal(false);
  /** Cancelled or deleted: an answer from before does not bring them back. */
  private readonly gone = new Set<string>();
  private watching = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private ctrl: AbortController | null = null;
  private failures = 0;

  constructor(private readonly project: string) {}

  /** Keeps the list up to date until the returned function is called. */
  watch(): () => void {
    if (this.watching++ === 0) void this.ask();
    return () => {
      if (--this.watching) return;
      if (this.timer) clearTimeout(this.timer);
      this.timer = null;
      this.ctrl?.abort();
      this.ctrl = null;
    };
  }

  private async ask(): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.ctrl?.abort();
    const ctrl = (this.ctrl = new AbortController());
    try {
      this.take(await listVideoExports(this.project, ctrl.signal));
      if (this.failures >= FAILURES) this.error.value = null;
      this.failures = 0;
    } catch (e) {
      if (isAbort(e) || ctrl.signal.aborted) return;
      if (++this.failures === FAILURES || !this.loaded.peek()) this.error.value = message(e);
    }
    if (this.ctrl !== ctrl || !this.watching) return;
    const busy = this.list.peek().some((j) => !exportFinished(j.status));
    this.timer = setTimeout(() => void this.ask(), (busy ? BUSY_MS : IDLE_MS) * (1 + this.failures));
  }

  private take(all: readonly ExportJob[]): void {
    const films = all.filter((j) => j.film && !this.gone.has(j.id));
    if (JSON.stringify(films) !== JSON.stringify(this.list.peek())) this.list.value = films;
    this.loaded.value = true;
    if (!films.some((j) => j.id === this.shown.peek()))
      this.shown.value = (films.find((j) => !exportFinished(j.status)) ?? films[0])?.id ?? null;
  }

  private put(job: ExportJob): void {
    const list = this.list.peek();
    this.list.value = list.some((j) => j.id === job.id)
      ? list.map((j) => (j.id === job.id ? job : j))
      : [job, ...list];
  }

  /** Runs a request; what it refuses is said in `error`. */
  private async tell<T>(work: () => Promise<T>): Promise<T | null> {
    this.error.value = null;
    try {
      return await work();
    } catch (e) {
      this.error.value = message(e);
      return null;
    }
  }

  async start(params: FilmExportInput): Promise<ExportJob | null> {
    const job = await this.tell(() => startFilmExport(this.project, params));
    if (job) {
      this.put(job);
      this.shown.value = job.id;
      if (this.watching) void this.ask();
    }
    return job;
  }

  /** Cancels or deletes one. */
  async drop(id: string): Promise<boolean> {
    this.gone.add(id);
    const done = await this.tell(() => deleteVideoExport(this.project, id));
    if (!done) {
      this.gone.delete(id);
      return false;
    }
    this.take(this.list.peek().filter((j) => j.id !== id));
    return true;
  }

  async publish(id: string, body: Parameters<typeof publishVideoExport>[2]): Promise<boolean> {
    const job = await this.tell(() => publishVideoExport(this.project, id, body));
    if (job) this.put(job);
    return !!job;
  }
}

const all = new Map<string, FilmJobs>();

export function filmJobsOf(project: string): FilmJobs {
  let jobs = all.get(project);
  if (!jobs) all.set(project, (jobs = new FilmJobs(project)));
  return jobs;
}
