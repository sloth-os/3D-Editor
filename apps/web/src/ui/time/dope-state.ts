import { signal, type Signal } from '@preact/signals';
import type { ProjectSession } from '../../project/session';
import { NO_KEYS, type KeySelection } from './dope-rows';

/** What this person has chosen and opened in the Dope Sheet of a project, kept while it is open. */
export interface DopeState {
  selection: Signal<KeySelection>;
  /** Groups opened (true) or closed (false) by hand. */
  open: Signal<ReadonlyMap<string, boolean>>;
  onlySelected: Signal<boolean>;
  scroll: Signal<number>;
}

const states = new WeakMap<object, DopeState>();

export function dopeStateOf(s: Pick<ProjectSession, 'view'>): DopeState {
  let state = states.get(s.view);
  if (!state)
    states.set(
      s.view,
      (state = {
        selection: signal(NO_KEYS),
        open: signal(new Map()),
        onlySelected: signal(true),
        scroll: signal(0),
      }),
    );
  return state;
}
