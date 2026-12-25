import type { SceneDoc } from '../doc/scene-doc';
import type { ShotFilmData, ShotObject } from '../doc/types';
import { collectionMembers } from '../instancing/collections';
import { suggestNames } from '../operators/params-check';
import { listed, refuse } from './params';
import { roleActor, thingNamed } from './stage-shots';

/* What a word of an operator means in a scene of the film: somebody of the cast, or a thing of its set. */

/** Where a word is said: the set of the scene or shot, whose things are meant first, and the scene's number. */
export interface Said {
  set: string | null;
  scene?: string;
}

/** Where the words for a shot are said. */
export const saidOf = (doc: SceneDoc, film: Pick<ShotFilmData, 'scene' | 'sets'>): Said => ({
  set: film.sets?.[0] ?? doc.getFilm().scenes[film.scene]?.set ?? null,
  scene: film.scene || undefined,
});

/** The object that is somebody of the cast, or a thing by its id, its name or what the script calls it; or null. */
export function thingIn(doc: SceneDoc, ref: string, said: Said): string | null {
  if (doc.getObject(ref)) return ref;
  const role = roleActor(doc, ref);
  if (role) return role;
  const named = doc.listObjects().filter((o) => o.name === ref);
  const own = said.set ? new Set(collectionMembers(doc, said.set).map((o) => o.id)) : null;
  return (
    named.find((o) => !own || own.has(o.id))?.id ??
    thingNamed(doc, ref, said.set, said.scene) ??
    named[0]?.id ??
    null
  );
}

/** The things some words mean; NOT_FOUND with what is called much like it. */
export const thingsIn = (doc: SceneDoc, wanted: readonly string[], said: Said): string[] =>
  wanted.map((ref) => {
    const id = thingIn(doc, ref, said);
    if (id) return id;
    const like = suggestNames(
      ref,
      doc.listObjects().map((o) => o.name),
    );
    return refuse(
      `Nothing is called '${ref}'${like.length ? `; did you mean ${listed(like)}?` : ''}`,
      'NOT_FOUND',
    );
  });

/**
 * The records of a scene or shot (ShotObject) with some things taken out and others shown again. `over`: the records
 * they lie over, those of the scene for a shot.
 */
export function takeOut(
  has: Readonly<Record<string, ShotObject>> | undefined,
  hide: readonly string[],
  show: readonly string[],
  over: Readonly<Record<string, ShotObject>> | undefined = undefined,
): Record<string, ShotObject> {
  const out = { ...has };
  for (const id of hide) out[id] = { ...out[id], hide: true };
  for (const id of show) {
    const { hide: _, ...rest } = out[id] ?? {};
    if (over?.[id]?.hide) out[id] = { ...rest, hide: false };
    else if (Object.keys(rest).length) out[id] = rest;
    else delete out[id];
  }
  return out;
}
