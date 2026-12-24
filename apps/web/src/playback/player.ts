import type { ProjectSession } from '../project/session';
import { dropPictures } from '../film/pictures';
import { dropPreview } from '../film/preview';
import { FilmView } from '../film/FilmView';
import type { FilmPlayer } from './hooks';
import { filmKeys } from './keys';
import { transportOf } from './transport';

/* What the editor's shell loads to play the film (playback/hooks.ts names it). */

export const filmPlayer: FilmPlayer = {
  FilmView,
  toggle(s: ProjectSession, playing?: boolean) {
    if (!s.view.filmPicture.peek()) return false;
    transportOf(s).toggle(playing);
    return true;
  },
  attach(s: ProjectSession) {
    const t = transportOf(s);
    const keys = filmKeys(s, t);
    return () => {
      keys();
      t.dispose();
      dropPreview(s);
      dropPictures(s);
    };
  },
};
