import type { ReadonlySignal } from '@preact/signals';

/*
 * The counters of a project session that components and the viewport subscribe to
 * (docs/film-interface.md, "What changed"): `revision` goes up with every change of the document,
 * `sceneRevision` with those the 3D scene can show, `filmRevision` with those of the film around it
 * (core doc/changes.ts). Read the narrowest one that covers what you show.
 *
 * Through these functions, because sessions put together elsewhere (tests, tools) may only count
 * every change: that counter covers both.
 */
export interface Revisions {
  readonly revision: ReadonlySignal<number>;
  readonly sceneRevision?: ReadonlySignal<number>;
  readonly filmRevision?: ReadonlySignal<number>;
}

/** Goes up with the changes the 3D scene can show. */
export const sceneRevisionOf = (s: Revisions): ReadonlySignal<number> => s.sceneRevision ?? s.revision;

/** Goes up with the changes of the film: script, shots, strips, sounds, markers, frame rate. */
export const filmRevisionOf = (s: Revisions): ReadonlySignal<number> => s.filmRevision ?? s.revision;

/** Another number for every state of the document that a picture of the film can depend on. */
export const revisionOfPictures = (s: Revisions): number => s.revision.peek();
