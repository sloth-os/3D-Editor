import { countAsChanged } from '../doc/change-token';
import type { SceneDoc } from '../doc/scene-doc';
import type { Mat4 } from '../math/types';

/*
 * Things that lie still while something is worked out on them. What people do on a boat is planned and written as if it
 * lay where it was built, whatever its keys and the waves do to it (film/aboard.ts); a camera that goes along with it is
 * solved as if it lay where the shot finds it. Nothing of that is a change of the document. While `run` goes on every
 * frame state that is made finds those things where `things` says, and what hangs from them there too; caches that live
 * as long as the document take this for another state of it.
 */

/** Where something lies, from a frame to a frame, both within; without them, always. */
export interface Lying {
  at: Mat4;
  from?: number;
  to?: number;
}

/** Where things lie, by object. Outside of all its frames a thing goes as it does. */
export type LyingThings = ReadonlyMap<string, readonly Lying[]>;

const lying = new WeakMap<object, LyingThings>();

const owner = (doc: SceneDoc): object => doc.ydoc ?? doc;

/** The things of a document that lie still now, null when none do. */
export const lyingThings = (doc: SceneDoc): LyingThings | null => lying.get(owner(doc)) ?? null;

/** Where a thing lies at a frame; undefined: it goes as it does. */
export const liesAt = (things: LyingThings | null, id: string, frame: number): Mat4 | undefined =>
  things?.get(id)?.find((l) => frame >= (l.from ?? -Infinity) && frame <= (l.to ?? Infinity))?.at;

/** Where a thing lies all the time; undefined: it goes, now and then at least. */
export const liesAlways = (things: LyingThings | null, id: string): Mat4 | undefined =>
  things?.get(id)?.find((l) => l.from === undefined && l.to === undefined)?.at;

/** Runs something while things lie where they are said to; one that does so already lies where the last say has it. */
export function whileStill<T>(doc: SceneDoc, things: LyingThings, run: () => T): T {
  if (!things.size) return run();
  const before = lying.get(owner(doc));
  lying.set(owner(doc), new Map([...(before ?? []), ...things]));
  countAsChanged(doc);
  try {
    return run();
  } finally {
    if (before) lying.set(owner(doc), before);
    else lying.delete(owner(doc));
    countAsChanged(doc);
  }
}
