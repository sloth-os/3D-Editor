import { z } from 'zod';
import type { ObjectData } from '../doc/types';
import { ROOT_COLLECTION_ID } from '../doc/types';
import type { SceneDoc } from '../doc/scene-doc';
import { invert4 } from '../math/mat4';
import { transformPoint3 } from '../math/vec3';
import { getShots } from '../desk/shots';
import { shotSets } from '../eval/shot-scene';
import { OperatorError } from '../operators/context';
import { filmSetIds } from '../sets/space';
import { listSets, type SetRecord } from '../sets/write';

/*
 * The set an effect stands in. A shot shows only the sets it plays in (eval/shot-scene.ts), and an effect is
 * seen with the set in whose collection it lies: a fire made for the hollow does not burn in the lamp room,
 * though both may stand at the same place of the scene.
 */

/** The parameter `set` of the operators that add something to a place. */
export const setField = z
  .string()
  .nullable()
  .optional()
  .describe(
    'Set it belongs to and is seen with (name, or id of its collection or root); null: to none, seen in every ' +
      'scene. Left out: the set of `object`, else the set it stands in (where several stand at one place, the one ' +
      'the shot at its frame plays in)',
  );

export interface Home {
  /** The collection to put it in; undefined: where new objects go. */
  collection?: string;
  /** Name of the set. */
  set: string | null;
  warnings: string[];
}

/** The set named by `ref`, or a refusal that lists the sets there are. */
export function setNamed(doc: SceneDoc, ref: string): SetRecord {
  const sets = listSets(doc);
  const s = sets.find((x) => x.collection === ref || x.root === ref) ?? sets.find((x) => x.name === ref);
  if (s) return s;
  throw new OperatorError(
    `There is no set '${ref}' (sets: ${sets.map((x) => `'${x.name}'`).join(', ') || 'none; set.create makes one'})`,
    'NOT_FOUND',
  );
}

/** The set of the film a collection is, or lies in. */
export function setAround(doc: SceneDoc, collection: string): string | null {
  const sets = new Set(filmSetIds(doc));
  const seen = new Set<string>();
  for (let c: string | null = collection; c && c !== ROOT_COLLECTION_ID && !seen.has(c);) {
    if (sets.has(c)) return c;
    seen.add(c);
    c = doc.getCollection(c)?.parent ?? null;
  }
  return null;
}

/** Whether a point lies over the ground of a set. */
function standsIn(doc: SceneDoc, s: SetRecord, at: readonly number[]): boolean {
  const inv = invert4(doc.worldMatrix(s.root));
  if (!inv) return false;
  const p = transformPoint3(inv, [at[0], at[1], at[2] ?? 0]);
  const [w, d] = s.info.size ?? [0, 0];
  return Math.abs(p[0]) <= w / 2 && Math.abs(p[1]) <= d / 2;
}

/** The sets the shots at a frame of the scene play in; empty: no shot is there, or it sees them all. */
function setsPlayedAt(doc: SceneDoc, frame: number): Set<string> {
  const film = doc.getFilm();
  const out = new Set<string>();
  for (const s of getShots(doc))
    if (s.enabled && s.frame_start <= frame && frame <= s.frame_end)
      for (const id of shotSets(film, doc.getShotFilm(s.id)) ?? []) out.add(id);
  return out;
}

/**
 * Where something new belongs. `ref`: the set asked for (null: none, undefined: find it by the object it hangs
 * from, or by where it stands). `at`: its place in the world; null: it is all around the viewer.
 */
export function homeOf(
  doc: SceneDoc,
  ref: string | null | undefined,
  o: { at?: readonly number[] | null; frame?: number | null; object?: ObjectData | null },
): Home {
  if (ref) {
    const s = setNamed(doc, ref);
    return { collection: s.collection, set: s.name, warnings: [] };
  }
  const own = o.object?.collection;
  if (ref === null) {
    const inside = own !== undefined && setAround(doc, own) === null;
    return { ...(inside && { collection: own }), set: null, warnings: [] };
  }
  const all = listSets(doc);
  const nameOf = (id: string) => all.find((s) => s.collection === id)?.name ?? doc.getCollection(id)!.name;
  if (o.object) {
    const set = setAround(doc, own!);
    return { collection: own, set: set && nameOf(set), warnings: [] };
  }
  const film = new Set(filmSetIds(doc));
  const sets = all.filter((s) => film.has(s.collection));
  if (!sets.length) return { set: null, warnings: [] };
  if (!o.at)
    return {
      set: null,
      warnings:
        sets.length > 1
          ? [`It is seen in every scene of the film: give \`set\` for one of ${list(sets)} alone`]
          : [],
    };
  const here = sets.filter((s) => standsIn(doc, s, o.at!));
  const played = here.length > 1 && o.frame != null ? setsPlayedAt(doc, o.frame) : new Set<string>();
  const one = here.length > 1 ? here.filter((s) => played.has(s.collection)) : here;
  if (one.length === 1) return { collection: one[0].collection, set: one[0].name, warnings: [] };
  return {
    set: null,
    warnings: here.length
      ? [`It is seen in every scene: ${list(here)} stand at its place; give \`set\` for one of them alone`]
      : [],
  };
}

const list = (sets: readonly SetRecord[]): string =>
  sets
    .slice(0, 8)
    .map((s) => `'${s.name}'`)
    .join(', ');

/** Puts an object and everything that hangs from it into a set (null: into none); the set's name. */
export function moveHome(doc: SceneDoc, id: string, ref: string | null): string | null {
  const home = homeOf(doc, ref, { object: ref === null ? null : doc.getObject(id) });
  const all = doc.listObjects();
  const move = (o: string) => {
    doc.updateObject(o, { collection: home.collection ?? ROOT_COLLECTION_ID });
    for (const c of all) if (c.parent === o) move(c.id);
  };
  move(id);
  return home.set;
}
