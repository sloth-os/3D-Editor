import { signal, type Signal } from '@preact/signals';
import type { ProjectSession } from '../../project/session';

/** The strips chosen, all of one object. */
export interface ChosenStrips {
  object: string;
  ids: readonly string[];
}

/** What this person has chosen in the Clip editor of a project, kept while it is open. */
export interface ClipState {
  chosen: Signal<ChosenStrips | null>;
  /** The settings of the chosen strip beside the tracks. */
  details: Signal<boolean>;
  scroll: Signal<number>;
}

const states = new WeakMap<object, ClipState>();

export function clipStateOf(s: Pick<ProjectSession, 'view'>): ClipState {
  let state = states.get(s.view);
  if (!state)
    states.set(
      s.view,
      (state = {
        chosen: signal(null),
        details: signal(!(window.matchMedia?.('(max-width: 760px)').matches ?? false)),
        scroll: signal(0),
      }),
    );
  return state;
}

/** The type a dragged clip carries. */
export const CLIP_MIME = 'application/x-3d-editor-clip';

/** The clip being dragged on this page: what a drag carries can only be read when it is dropped. */
export const draggedClip = signal<string | null>(null);
