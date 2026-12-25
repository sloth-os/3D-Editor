import { signal, type Signal } from '@preact/signals';
import type { LookSettings, SceneDoc, ViewTransform } from '@3d-editor/core';
import type { Pass } from 'three/examples/jsm/postprocessing/Pass.js';

/*
 * Where the look of the film joins the viewport (docs/film-interface.md, "What the viewport shows of the
 * film"): the editor's entry names the module (ui/film-panels.ts), which the viewport loads when the film's
 * look is first shown. The embedded desk names none and never loads it.
 */

/** A pass that finishes the picture in place of the plain output pass. */
export interface FilmFinish extends Pass {
  setLook(shown: ShownLook, frame: { x: number; y: number; w: number; h: number }): void;
}

export interface FinishModule {
  createFinish(): FilmFinish;
  /** The look a shot is finished with; the film's without one. The same object until something changes. */
  shownLook(
    doc: SceneDoc,
    shot: string | null,
    revision: number,
    tried: Partial<LookSettings> | null,
  ): ShownLook;
}

/** What the finish shows: a look, its table, and the exposure and view transform of the render settings. */
export interface ShownLook {
  look: LookSettings;
  lut: { size: number; values: Float32Array } | null;
  /** Factor on the light. */
  exposure: number;
  view: ViewTransform | string | undefined;
}

export const finishModule: { load: (() => Promise<FinishModule>) | null } = { load: null };

const tried = new WeakMap<object, Signal<Partial<LookSettings> | null>>();

/** Fields of a look that are being tried in a panel and are not in the document yet, for a viewport's view state. */
export function triedLook(view: object): Signal<Partial<LookSettings> | null> {
  let t = tried.get(view);
  if (!t) tried.set(view, (t = signal<Partial<LookSettings> | null>(null)));
  return t;
}
