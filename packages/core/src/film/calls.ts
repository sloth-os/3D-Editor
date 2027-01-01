import type { SceneDoc } from '../doc/scene-doc';
import { listSets } from '../sets/write';
import type { RoleBreakdown } from './breakdown';
import { filmLibrary } from './library';
import { roleLooks } from './role-looks';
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

/**
 * The calls that bring some of a script's cast into the scene: characters that look like the script says
 * (role-looks.ts), or animals of the desk.
 */
export function castCalls(cast: readonly RoleBreakdown[], missing: readonly RoleBreakdown[]): FilmCall[] {
  const looks = roleLooks(cast);
  return missing.map((role) => {
    const name = role.name.toLowerCase().replace(/(^|[\s-])\p{L}/gu, (c) => c.toUpperCase());
    const look = looks.get(role.name);
    return look
      ? filmCall('character.create', { name, ...look })
      : filmCall('desk.actor_add', { kind: role.kind, name });
  });
}

/** Kinds of places that are indoors, with those of their variants that are. */
const INDOORS = /^(?:INTERIOR|CAVE|STAGE)\/|^CASTLE\/GREAT_HALL$|^SPACE\/(?:BRIDGE|LABORATORY)$/;

/** What a place underground is called; any other room is no cave, however well its light fits one. */
const UNDERGROUND =
  /\b(?:cav(?:e|ern)s?|grotto|mines?|tunnel|den|lair|burrow|hollow|under ?ground|rocks?|crystals?)\b/i;

/** Whether a set is one where no wind blows from outside. */
export const isIndoorSet = (s: { kind: string; variant: string }): boolean =>
  INDOORS.test(`${s.kind}/${s.variant}`);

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
  const where = `${scene.area} ${scene.place}`;
  const found = filmLibrary({ search: where, kind: 'place', limit: 40 }).matches.find(
    (m) => INDOORS.test(m.id) === inside && (!inside || !m.id.startsWith('CAVE/') || UNDERGROUND.test(where)),
  );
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
