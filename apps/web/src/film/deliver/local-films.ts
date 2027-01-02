import { signal } from '@preact/signals';
import type { FilmExportInput } from '@3d-editor/core';
import type { ProjectSession } from '../../project/session';
import { telemetry } from '../../telemetry/telemetry';
import { moviesAt } from '../movies/page-files';
import { FilmCancelled, makeBrowserFilm, type BrowserFilm, type FilmProgress } from './browser-film';

/*
 * The films a person made in this browser since the project was opened: one is made at a time, and they
 * stay until they are deleted or the page is closed.
 */

export interface LocalFilm {
  id: number;
  at: Date;
  status: 'making' | 'done' | 'failed';
  progress: FilmProgress | null;
  error: string | null;
  film: BrowserFilm | null;
  /** Of its files in order: where they can be loaded from. */
  urls: string[];
}

export class LocalFilms {
  readonly list = signal<readonly LocalFilm[]>([]);
  private ctrl: AbortController | null = null;
  private next = 1;

  constructor(private readonly s: ProjectSession) {}

  get busy(): boolean {
    return this.list.value.some((x) => x.status === 'making');
  }

  private put(id: number, patch: Partial<LocalFilm>): void {
    this.list.value = this.list.peek().map((x) => (x.id === id ? { ...x, ...patch } : x));
  }

  async start(params: FilmExportInput): Promise<void> {
    if (this.busy) return;
    const id = this.next++;
    const ctrl = (this.ctrl = new AbortController());
    this.list.value = [
      { id, at: new Date(), status: 'making', progress: null, error: null, film: null, urls: [] },
      ...this.list.peek(),
    ];
    const span = telemetry.startSpan('film.browser_export', {});
    try {
      const film = await makeBrowserFilm(this.s.doc, params, {
        signal: ctrl.signal,
        movies: moviesAt(this.s.id),
        onProgress: (progress) => this.put(id, { progress }),
      });
      const urls: string[] = [];
      for (const f of film.files) urls.push(URL.createObjectURL(await f.blob()));
      this.put(id, { status: 'done', film, urls });
      span.setOk().end();
    } catch (e) {
      if (e instanceof FilmCancelled) {
        this.list.value = this.list.peek().filter((x) => x.id !== id);
        span.setOk().end();
        return;
      }
      const error = e instanceof Error ? e.message : String(e);
      this.put(id, { status: 'failed', error });
      span.setError(error).end();
    } finally {
      if (this.ctrl === ctrl) this.ctrl = null;
    }
  }

  /** Cancels the one being made, deletes a finished one. */
  drop(id: number): void {
    const x = this.list.peek().find((y) => y.id === id);
    if (x?.status === 'making') return this.ctrl?.abort();
    this.list.value = this.list.peek().filter((y) => y.id !== id);
    for (const u of x?.urls ?? []) URL.revokeObjectURL(u);
    void x?.film?.dispose();
  }
}

const all = new WeakMap<object, LocalFilms>();

export function localFilmsOf(s: ProjectSession): LocalFilms {
  let l = all.get(s.view);
  if (!l) all.set(s.view, (l = new LocalFilms(s)));
  return l;
}
