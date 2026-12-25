import { signal, type Signal } from '@preact/signals';
import type { FilmFinding, NoteStroke } from '@3d-editor/core';

/* What a person looks at and draws while going through the film; nothing of it is in the document. */

export const PENS = ['#ffd24a', '#ff6b57', '#5fd1ff', '#ffffff'] as const;
export const PEN_WIDTH = 0.007;

export interface Checked {
  /** The state of the film that was looked through. */
  revision: number;
  findings: FilmFinding[];
  /** Whether its sound was listened to as well. */
  heard: boolean;
}

export interface ReviewState {
  tab: Signal<'NOTES' | 'CHECKS'>;
  /** The note that is shown over the picture. */
  note: Signal<string | null>;
  /** The lines of the note that is being written; null: nobody draws. */
  strokes: Signal<readonly NoteStroke[] | null>;
  pen: Signal<string>;
  checked: Signal<Checked | null>;
  checking: Signal<string | null>;
}

const states = new WeakMap<object, ReviewState>();

export function reviewOf(s: { view: object }): ReviewState {
  let r = states.get(s.view);
  if (!r) {
    r = {
      tab: signal('NOTES'),
      note: signal(null),
      strokes: signal(null),
      pen: signal(PENS[0]),
      checked: signal(null),
      checking: signal(null),
    };
    states.set(s.view, r);
  }
  return r;
}
