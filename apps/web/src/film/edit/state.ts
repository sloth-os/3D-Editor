import { signal, type Signal } from '@preact/signals';
import type { StripData } from '@3d-editor/core';

/* What a person has chosen in the edit of an open project, and how the timeline is set for them. */

export interface Chosen {
  strips: ReadonlySet<string>;
  shots: ReadonlySet<string>;
  /** The shot whose transition is chosen. */
  transition: string | null;
  /** A mark of the camera of the one chosen shot, by its number; 0: its marks, and none of them. */
  mark: number | null;
}

export const NOTHING: Chosen = { strips: new Set(), shots: new Set(), transition: null, mark: null };

export interface EditState {
  chosen: Signal<Chosen>;
  scroll: Signal<number>;
  snapping: Signal<boolean>;
  /** What was just made: the timeline scrolls to its row. */
  made: Signal<string | null>;
  /** Strips copied with Ctrl+C: their ids. */
  copied: readonly string[];
}

const states = new WeakMap<object, EditState>();

export function editStateOf(s: { view: object }): EditState {
  let e = states.get(s.view);
  if (!e) {
    e = {
      chosen: signal(NOTHING),
      scroll: signal(0),
      snapping: signal(true),
      made: signal(null),
      copied: [],
    };
    states.set(s.view, e);
  }
  return e;
}

export const chooseStrips = (ids: Iterable<string>): Chosen => ({ ...NOTHING, strips: new Set(ids) });
export const chooseShots = (ids: Iterable<string>): Chosen => ({ ...NOTHING, shots: new Set(ids) });
/** A mark of a shot's camera, and the shot with it. */
export const chooseMark = (shot: string, mark: number): Chosen => ({ ...chooseShots([shot]), mark });

/** The chosen strips that still exist. */
export const known = (c: Chosen, strips: readonly { strip: StripData }[]): { strip: StripData }[] =>
  strips.filter((s) => c.strips.has(s.strip.id));
