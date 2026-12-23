import { signal, type Signal } from '@preact/signals';
import type { ProjectSession } from '../../project/session';
import type { ValueView } from './model';

/** What this person shows in the Graph Editor of a project, kept while it is open. */
export interface GraphState {
  /** Groups (by id) and channels (by key) switched on or off by hand. */
  shown: Signal<ReadonlyMap<string, boolean>>;
  locked: Signal<ReadonlyMap<string, boolean>>;
  open: Signal<ReadonlyMap<string, boolean>>;
  /** Every curve between −1 and 1. */
  normalized: Signal<boolean>;
  /** null: all of what shows. */
  values: Signal<ValueView | null>;
  scroll: Signal<number>;
}

const states = new WeakMap<object, GraphState>();

export function graphStateOf(s: Pick<ProjectSession, 'view'>): GraphState {
  let state = states.get(s.view);
  if (!state)
    states.set(
      s.view,
      (state = {
        shown: signal(new Map()),
        locked: signal(new Map()),
        open: signal(new Map()),
        normalized: signal(false),
        values: signal(null),
        scroll: signal(0),
      }),
    );
  return state;
}
