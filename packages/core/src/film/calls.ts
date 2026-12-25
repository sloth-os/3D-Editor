import { HUMANOID_KINDS } from '../desk/characters/types';
import type { SceneDoc } from '../doc/scene-doc';
import { listSets } from '../sets/write';
import type { RoleBreakdown } from './breakdown';
import { filmLibrary } from './library';
import type { ScriptScene } from './scenes';
import { autoCredits } from './titles';

/*
 * Operator calls the checks (checks.ts) and the steps of a film (steps.ts) propose, ready to be sent.
 */

/** An operator with its parameters. */
export interface FilmCall {
  operator: string;
  params: Record<string, unknown>;
}

export const filmCall = (operator: string, params: Record<string, unknown> = {}): FilmCall => ({
  operator,
  params,
});

/** The call that brings somebody of the script into the scene: an animal of the desk, or a character. */
export function castCall(role: Pick<RoleBreakdown, 'name' | 'kind'>): FilmCall {
  const name = role.name.toLowerCase().replace(/(^|[\s-])\p{L}/gu, (c) => c.toUpperCase());
  if (role.kind && !HUMANOID_KINDS.includes(role.kind))
    return filmCall('desk.actor_add', { kind: role.kind, name });
  return filmCall('character.create', { name, ...(role.kind ? { kind: role.kind } : {}) });
}

/** Kinds of places that are indoors, with those of their variants that are. */
const INDOORS = /^(?:INTERIOR|CAVE|STAGE)\/|^CASTLE\/GREAT_HALL$|^SPACE\/(?:BRIDGE|LABORATORY)$/;

/**
 * The call that gives a scene its set: the one another scene of the same place has, one of the kind its heading
 * asks for that is there already, else a new one.
 */
export function setCall(doc: SceneDoc, scene: ScriptScene, scenes: readonly ScriptScene[]): FilmCall {
  const of = (n: string) => {
    const set = doc.getFilm().scenes[n]?.set ?? null;
    return set && doc.getCollection(set) ? set : null;
  };
  const twin = scenes.find((s) => s.place === scene.place && s.number !== scene.number && of(s.number));
  if (twin && scene.place) return filmCall('film.scene', { number: scene.number, set: of(twin.number) });
  const inside = scene.int_ext === 'INT';
  const found = filmLibrary({
    search: `${scene.area} ${scene.place}`,
    kind: 'place',
    limit: 40,
  }).matches.find((m) => INDOORS.test(m.id) === inside);
  const kind = found?.use.params ?? { kind: inside ? 'INTERIOR' : '<kind>' };
  const there = found && listSets(doc).find((s) => `${s.info.kind}/${s.info.variant}` === found.id);
  return there
    ? filmCall('film.scene', { number: scene.number, set: there.collection })
    : filmCall('set.create', { ...kind, scene: scene.number });
}

/** The call that makes the end credits; null while there is nobody and nothing to credit. */
export function creditsCall(doc: SceneDoc, cast: readonly { name: string }[]): FilmCall | null {
  const roles = doc.getFilm().cast;
  const characters = (roles.length ? roles : cast).map((r) => r.name);
  return autoCredits(doc, { characters }).length ? filmCall('film.credits') : null;
}
