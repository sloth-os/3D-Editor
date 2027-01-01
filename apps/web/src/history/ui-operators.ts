import { z } from 'zod';
import { defineOperator, type OperatorRegistry } from '@3d-editor/core';
import { openDialog, serverConfig, session } from '../app/store';

/** The entry of earlier versions in the File menu and the operator search; not in the embedded desk. */
export function registerVersionsUi(reg: OperatorRegistry): void {
  reg.register(
    defineOperator({
      id: 'wm.versions',
      label: 'Versions…',
      description:
        'What the project was before: compare it with now, take a person or a shot back, go back to all of it, or ' +
        'open it beside this one.',
      category: 'File',
      undo: false,
      uiOnly: true,
      poll: () =>
        !session.peek()
          ? 'Open a project first'
          : !!serverConfig.peek() || 'An editor server keeps the versions: there is none here',
      schema: z.object({}),
      execute: () => openDialog('versions'),
    }),
  );
}
