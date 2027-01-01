import { presentCut, savedCuts } from '@3d-editor/core';
import { run } from '../../editor/editor';
import type { MenuItem } from '../../editor/menus';
import type { ProjectSession } from '../../project/session';
import { runTogether } from './actions';

/* The menu of the film's cuts over the edit timeline (docs/film-editing.md "Other cuts"). */

const words = (shots: number, seconds: number): string =>
  `${shots} shot${shots === 1 ? '' : 's'}, ${seconds} s`;

/** Another name that no cut has yet. */
function freeName(s: ProjectSession): string {
  const names = new Set(
    [presentCut(s.doc), ...savedCuts(s.doc).map((c) => c.name)].map((n) => n.toLowerCase()),
  );
  let n = 2;
  while (names.has(`cut ${n}`)) n++;
  return `Cut ${n}`;
}

/** Puts the present cut aside and goes on with a copy under another name. */
function begin(s: ProjectSession): void {
  const name = window.prompt('Name of the new cut. It begins as a copy of this one.', freeName(s))?.trim();
  if (name)
    runTogether(s, [
      ['film.cut_save', { name }],
      ['film.cut_use', { name }],
    ]);
}

export function cutsMenu(s: ProjectSession): MenuItem[] {
  const present = presentCut(s.doc);
  const aside = savedCuts(s.doc);
  return [
    { label: present, checked: () => true, title: 'The cut that is in the film', enabled: () => false },
    ...aside.map((c) => ({
      label: c.name,
      checked: () => false,
      title: `${words(c.shots.length, c.seconds)}. The present cut is put aside under its name.`,
      action: () => void run('film.cut_use', { name: c.name }, 'ui'),
    })),
    { sep: true as const },
    { label: 'New Cut from This One…', action: () => begin(s) },
    {
      label: 'Remove',
      enabled: () => aside.length > 0,
      submenu: () =>
        aside.map((c) => ({
          label: c.name,
          action: () => void run('film.cut_remove', { name: c.name }, 'ui'),
        })),
    },
  ];
}
