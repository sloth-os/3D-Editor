import { replacesMuch } from '@3d-editor/core';
import type { ProjectSession } from '../project/session';

/** Before an operator that replaces much: the server is told to keep the project as it is. */
export function keepBefore(s: ProjectSession, operator: string, params: unknown): void {
  if (s.provider?.enabled && replacesMuch(operator, params, s.doc, s.state.selectedIds))
    s.provider.keep(`before ${operator}`);
}
