import type { ComponentType } from 'preact';

/*
 * Where the window "New film" joins the editor's shell: the welcome page, the menu and the dialogs know
 * only this. The editor's entry names the module (ui/film-panels.ts); the embedded desk names none.
 */

export interface NewFilmProps {
  /** Goes on with the film of the open project, in place of one of its own. */
  here?: boolean;
}

export const newFilmModule: { load: (() => Promise<ComponentType<NewFilmProps>>) | null } = { load: null };
