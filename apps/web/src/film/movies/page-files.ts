import { signal, type ReadonlySignal } from '@preact/signals';
import { movieFileName, type MovieData } from '@3d-editor/core';
import { prefs } from '../../app/prefs';
import { serverRoute } from '../../app/server-config';
import type { ProjectSession } from '../../project/session';
import { PictureFiles, fileOf, type MoviesAt } from './picture-files';

/* The moving pictures of an open project on the page: small copies, for playing and for the edit timeline. */

/** Bytes of small pictures the page keeps: some minutes of film. */
const MOST = 160 * 1024 * 1024;
/** Pictures fetched ahead of the one asked for, half a second of them. */
const AHEAD = 12;
/** Fetches at a time beyond which nothing more is asked for ahead. */
const BUSY = 24;

/** Where the server has the files of a project's moving pictures. */
export function moviesAt(project: string): MoviesAt {
  const { token } = prefs.peek().sync;
  return {
    base: new URL(
      serverRoute(`/api/projects/${encodeURIComponent(project)}/movies/`),
      typeof location === 'undefined' ? 'http://localhost/' : location.href,
    ).href,
    query: token ? `?token=${encodeURIComponent(token)}` : '',
  };
}

/** The address of a picture, for an <img>. */
export function moviePictureUrl(project: string, m: MovieData, picture: number): string {
  const { base, query } = moviesAt(project);
  return `${base}${m.files}/${movieFileName(m, picture, 'SMALL')}${query}`;
}

export interface PageMovies {
  files: PictureFiles;
  /** Goes up when pictures came. */
  revision: ReadonlySignal<number>;
  /** Whether a picture was asked for that is not here yet; whoever draws sets it back before. */
  missed: boolean;
}

const all = new WeakMap<object, PageMovies>();

/** The moving pictures of a session; from the first call on its document shows them. */
export function pageMoviesOf(s: Pick<ProjectSession, 'id' | 'doc'>): PageMovies {
  const had = all.get(s);
  if (had) return had;
  const files = new PictureFiles(moviesAt(s.id), MOST);
  const revision = signal(0);
  let told = false;
  const come = (): void => {
    if (told) return;
    told = true;
    // (several that come together are one change)
    setTimeout(() => {
      told = false;
      revision.value++;
    }, 16);
  };
  const frames = (m: { files: string }): number =>
    s.doc.listMovies().find((x) => x.files === m.files)?.frames ?? 0;
  const made: PageMovies = { files, revision, missed: false };
  all.set(s, made);
  s.doc.movieFiles = (m, n, file) => {
    // the light of a picture is for the renderer's workers: the page shows the finished one
    if (file === 'LIGHT') return null;
    const name = fileOf(m, n, 'SMALL');
    const b = files.have(name);
    if (b === undefined) {
      made.missed = true;
      void files.fetch(name).then(come);
    }
    if (files.waiting < BUSY) {
      const end = Math.min(n + AHEAD, frames(m) - 1);
      for (let k = n + 1; k <= end; k++) {
        const next = fileOf(m, k, 'SMALL');
        if (files.have(next) === undefined) void files.fetch(next);
      }
    }
    return b;
  };
  return made;
}
