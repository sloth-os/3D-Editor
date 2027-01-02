import { signal, type Signal } from '@preact/signals';
import type { ProjectSession } from '../project/session';
import { revisionOfPictures } from '../project/revisions';
import { moviesAt } from './movies/page-files';
import { FramePool } from './frames/pool';
import type { Picture } from './frames/protocol';

/* The pictures of an open project's film: one pool of workers, and what they drew. */

export interface FilmPictures {
  pool: FramePool;
  /** The renderer's picture of the frame that is shown, while the person looks at it. */
  exact: Signal<{ frame: number; state: 'DRAWING' | 'SHOWN' | 'FAILED'; picture: Picture | null } | null>;
}

const all = new WeakMap<object, FilmPictures>();

export function picturesOf(s: Pick<ProjectSession, 'id' | 'doc' | 'revision'>): FilmPictures {
  let p = all.get(s);
  if (!p) {
    p = {
      pool: new FramePool({
        doc: s.doc,
        revision: () => revisionOfPictures(s),
        movies: () => moviesAt(s.id),
      }),
      exact: signal(null),
    };
    all.set(s, p);
  }
  return p;
}

export function dropPictures(s: object): void {
  all.get(s)?.pool.stop();
  all.delete(s);
}
