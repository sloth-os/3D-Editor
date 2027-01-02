import { movieFileName, type MovieData, type MovieFile, type MovieFiles } from '@3d-editor/core';

/*
 * The files of moving pictures as a browser has them: fetched from the server one by one, kept as long as there is
 * room. Whoever draws asks for them in the middle of a picture and cannot wait there: a worker stops, fetches, and
 * begins the picture again (`drawWithMovies`); the page shows what it has and looks again when one came.
 */

/** Where the files of a project's moving pictures are read: `<base><files>/<name><query>`. */
export interface MoviesAt {
  base: string;
  /** The access token as the server takes it in an address, with its `?`; '' without one. */
  query: string;
}

/** A picture that has to be fetched before the one that shows it can be drawn. */
export class PictureAway extends Error {
  constructor(readonly file: string) {
    super(`${file} is not here yet`);
  }
}

/** Times a file is asked for that cannot be had for now (the server is away), before it counts as missing. */
const TRIES = 2;

export class PictureFiles {
  private readonly kept = new Map<string, Uint8Array | null>();
  private readonly coming = new Map<string, Promise<Uint8Array | null>>();
  private bytes = 0;

  constructor(
    public at: MoviesAt | null,
    private readonly most: number,
    private readonly get: (url: string) => Promise<Response> = (url) => fetch(url),
  ) {}

  /** A file that is here; null: there is none; undefined: nobody knows yet. */
  have(file: string): Uint8Array | null | undefined {
    const had = this.kept.get(file);
    if (had) {
      // (the order of a map is that of insertion: the longest unused goes first)
      this.kept.delete(file);
      this.kept.set(file, had);
    }
    return had;
  }

  fetch(file: string): Promise<Uint8Array | null> {
    const had = this.have(file);
    if (had !== undefined) return Promise.resolve(had);
    let p = this.coming.get(file);
    if (!p) {
      p = this.read(file).then((b) => {
        this.coming.delete(file);
        this.keep(file, b);
        return b;
      });
      this.coming.set(file, p);
    }
    return p;
  }

  get waiting(): number {
    return this.coming.size;
  }

  private async read(file: string): Promise<Uint8Array | null> {
    if (!this.at) return null;
    for (let n = 1; ; n++)
      try {
        const res = await this.get(`${this.at.base}${file}${this.at.query}`);
        if (res.ok) return new Uint8Array(await res.arrayBuffer());
        if (res.status < 500 || n >= TRIES) return null;
      } catch {
        if (n >= TRIES) return null;
      }
  }

  private keep(file: string, b: Uint8Array | null): void {
    this.kept.set(file, b);
    this.bytes += b?.length ?? 0;
    for (const [name, old] of this.kept) {
      if (this.bytes <= this.most || name === file) break;
      this.kept.delete(name);
      this.bytes -= old?.length ?? 0;
    }
  }

  /** What could not be had may be there now: an import has ended, the server is back. */
  again(): void {
    for (const [file, b] of this.kept) if (!b) this.kept.delete(file);
  }
}

export const fileOf = (m: Pick<MovieData, 'files' | 'type' | 'width'>, n: number, file: MovieFile): string =>
  `${m.files}/${movieFileName(m, n, file)}`;

/** The files for a drawing that stops at what is not here (`drawWithMovies`). */
export const filesOrAway =
  (files: PictureFiles): MovieFiles =>
  (m, n, file) => {
    const name = fileOf(m, n, file);
    const b = files.have(name);
    if (b === undefined) throw new PictureAway(name);
    return b;
  };

/** Draws, fetching what is asked for on the way, until all of it was there. */
export async function drawWithMovies<T>(files: PictureFiles, draw: () => T | Promise<T>): Promise<T> {
  const fetched = new Map<string, number>();
  for (;;)
    try {
      return await draw();
    } catch (e) {
      if (!(e instanceof PictureAway)) throw e;
      const times = (fetched.get(e.file) ?? 0) + 1;
      // (thrown out again and again: together they are more than is kept)
      if (times > 3)
        throw new Error('The moving pictures of this frame are too large for the browser', { cause: e });
      fetched.set(e.file, times);
      await files.fetch(e.file);
    }
}
