import { useEffect, useState } from 'preact/hooks';
import { signal } from '@preact/signals';
import { openDialog, toast } from '../app/store';

/*
 * Where the library joins the editor (docs/library.md): the Assets tab, the Object tab, the windows and the
 * viewport's drop know only this. The editor's entry names the module (ui/film-panels.ts), loaded when something of
 * it first shows; the embedded desk names none, offers none of it and never loads it.
 */

export type LibraryModule = typeof import('./index');

export const libraryModule: {
  load: (() => Promise<LibraryModule>) | null;
  /** The viewport's drop of an item dragged from My library. */
  drop: ((e: DragEvent) => boolean) | null;
} = { load: null, drop: null };

/** What the Assets tab shows, kept while the page is open. */
export const assetView = signal<'models' | 'library'>('models');

/** The ending of project files (core PROJECT_FILE_EXTENSION). */
export const isProjectFileName = (name: string): boolean => /\.3dproject$/i.test(name);

/** Asks for a project file and then what to do with it. */
export function pickProjectFile(): void {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = '.3dproject';
  input.onchange = () => {
    const file = input.files?.[0];
    if (file) openDialog('library', { view: 'open', file });
  };
  input.click();
}

let loaded: LibraryModule | null = null;

/** The module, loaded when it is not yet; null when this page has none or it cannot be had now. */
export async function openLibrary(): Promise<LibraryModule | null> {
  if (loaded || !libraryModule.load) return loaded;
  try {
    return (loaded = await libraryModule.load());
  } catch {
    toast('The library could not be loaded: the page lost its connection. Try again', 'error');
    return null;
  }
}

/** The module for a component: null until it is there. */
export function useLibrary(): LibraryModule | null {
  const [m, setM] = useState(loaded);
  useEffect(() => {
    if (!m) void openLibrary().then(setM);
  }, []);
  return m;
}
