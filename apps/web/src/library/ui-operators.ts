import { z } from 'zod';
import { defineOperator, type OperatorRegistry } from '@3d-editor/core';
import { openDialog, session, toast } from '../app/store';
import { openLibrary, pickProjectFile } from './hook';

/*
 * The entries of the library and of new films in the menus and the operator search. Registered by the
 * editor's entry (main.tsx) only: the embedded desk, whose host keeps its own library, has none of them.
 */

export function registerLibraryUi(reg: OperatorRegistry): void {
  const ui = { undo: false, uiOnly: true } as const;
  const empty = z.object({});
  const poll = () => !!session.peek() || 'Open a project first';
  reg.register(
    defineOperator({
      id: 'library.save_dialog',
      label: 'Save to Library…',
      description:
        'Keep the selected character, set, object, effect or lamp in the library, for every project: the whole ' +
        'figure when a part of it is selected, the set when one of its pieces is.',
      category: 'Library',
      ...ui,
      poll,
      schema: empty,
      execute: () => openDialog('library', { view: 'save' }),
    }),
  );
  reg.register(
    defineOperator({
      id: 'wm.append',
      label: 'Append…',
      description:
        'Bring characters, sets, objects and more of another project, or of a project file, into this one.',
      category: 'File',
      ...ui,
      poll,
      schema: empty,
      execute: () => openDialog('library', { view: 'append' }),
    }),
  );
  reg.register(
    defineOperator({
      id: 'wm.save_copy',
      label: 'Save a Copy…',
      description:
        'Save the whole project as a file (.3dproject) that can be kept, passed on and opened elsewhere.',
      category: 'File',
      ...ui,
      poll,
      schema: empty,
      execute() {
        const s = session.peek()!;
        toast('Saving the project as a file…');
        if (s.doc.hasMovies())
          toast(
            'The pictures of its films are not in the file: they stay on this server. Opened on another one, the project shows grey cards there until the films are brought in again',
            'warning',
            10_000,
          );
        void openLibrary().then((m) => m?.saveCopy(s));
      },
    }),
  );
  reg.register(
    defineOperator({
      id: 'wm.new_film',
      label: 'New Film…',
      description:
        'Begin a film in a project of its own: a ready story made into a film, or an empty script.',
      category: 'File',
      ...ui,
      schema: empty,
      execute: () => openDialog('new-film'),
    }),
  );
  reg.register(
    defineOperator({
      id: 'wm.open_file',
      label: 'Open File…',
      description: 'Open a project file (.3dproject) as a project of its own, or take things from it.',
      category: 'File',
      ...ui,
      schema: empty,
      execute: () => pickProjectFile(),
    }),
  );
}
