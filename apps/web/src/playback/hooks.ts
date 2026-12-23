import type { ComponentType } from 'preact';
import type { ProjectSession } from '../project/session';
import type { ViewportEngine } from '../viewport/engine';

/*
 * Where playing the film joins the editor's shell (docs/film-interface.md, "The film in the viewport"): the
 * viewport, the play operator and the agents' commands know only this. The editor's entry names the module
 * (ui/film-panels.ts); the embedded desk names none and never loads it.
 */

export interface FilmPlayer {
  /** Plays or stops what the viewport shows, when that is the film; false when it is not. */
  toggle(s: ProjectSession, playing?: boolean): boolean;
  /** Follows a session: the sound of the timeline, the film's frame after an edit. */
  attach(s: ProjectSession): () => void;
  /** What lies over the viewport while it shows the film. */
  FilmView: ComponentType<{ s: ProjectSession; engine: ViewportEngine }>;
}

export const filmModule: { load: (() => Promise<FilmPlayer>) | null; player: FilmPlayer | null } = {
  load: null,
  player: null,
};
