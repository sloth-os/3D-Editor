import { z } from 'zod';
import { defaultSceneInfo, defaultShotFilm } from '../doc/film-defaults';
import type { SceneDoc } from '../doc/scene-doc';
import type { LookSettings, ShotData } from '../doc/types';
import { findShotIndex, getShots } from '../desk/shots';
import { OperatorError } from '../operators/context';
import { shotLook } from '../eval/shot-scene';
import { finalLook } from './picture';
import { completeLook } from './settings';

/* Whose look an operator means: the film's, a script scene's or a shot's. */

export const TARGETS = ['film', 'scene', 'shot'] as const;
export type Target = (typeof TARGETS)[number];

export const targetParam = z
  .enum(TARGETS)
  .default('film')
  .describe(
    "Whose look: 'film' (every shot starts from it), 'scene' (the shots of one script scene) or 'shot' (one shot); " +
      'the nearest one that says something wins, field by field',
  );
export const idParam = z
  .string()
  .min(1)
  .max(200)
  .optional()
  .describe("Number of the script scene (target 'scene'), or id or name of the shot (target 'shot')");

export const fail: (message: string, code?: 'INVALID_PARAMS' | 'NOT_FOUND' | 'FAILED') => never = (
  message: string,
  code: 'INVALID_PARAMS' | 'NOT_FOUND' | 'FAILED' = 'INVALID_PARAMS',
): never => {
  throw new OperatorError(message, code);
};

export const listed = (names: readonly string[], most = 12) =>
  names.length > most
    ? `${names.slice(0, most).join(', ')} and ${names.length - most} more`
    : names.join(', ');

export function shotOf(doc: SceneDoc, ref: string): ShotData {
  const shots = getShots(doc);
  if (!shots.length)
    fail('There are no shots yet: add one with desk.shot_add, or set the look of the film', 'FAILED');
  const i = findShotIndex(shots, ref);
  if (i < 0) fail(`Shot '${ref}' not found; the shots are ${listed(shots.map((s) => s.name))}`, 'NOT_FOUND');
  return shots[i];
}

/** Numbers of the script scenes the film or its shots know. */
export function sceneNumbers(doc: SceneDoc): string[] {
  const out = new Set(Object.keys(doc.getFilm().scenes));
  for (const s of getShots(doc)) out.add(doc.getShotFilm(s.id).scene);
  out.delete('');
  return [...out];
}

/** The place a look is kept: what it says itself, and how to write it. */
export interface LookPlace {
  target: Target;
  /** Scene number or shot id ('' for the film). */
  id: string;
  name: string;
  own: Partial<LookSettings> | null;
  write(look: Partial<LookSettings> | null): void;
}

export function placeOf(doc: SceneDoc, target: Target, id: string | undefined): LookPlace {
  if (target === 'film') {
    if (id !== undefined) fail("id names a scene or a shot: give target 'scene' or 'shot' with it");
    const film = doc.getFilm();
    return {
      target,
      id: '',
      name: 'the film',
      own: film.look,
      write: (look) => doc.updateFilm({ look: completeLook(look) }),
    };
  }
  if (id === undefined)
    return fail(
      target === 'scene'
        ? `id is missing: the number of the script scene (${listed(sceneNumbers(doc)) || 'there is none yet'})`
        : `id is missing: the id or name of the shot (${listed(getShots(doc).map((s) => s.name)) || 'there is none yet'})`,
    );
  if (target === 'shot') {
    const shot = shotOf(doc, id);
    return {
      target,
      id: shot.id,
      name: `shot ${shot.name}`,
      own: doc.getShotFilm(shot.id).look,
      write: (look) => doc.updateShotFilm(shot.id, { look }),
    };
  }
  const known = sceneNumbers(doc);
  if (!known.includes(id))
    fail(
      known.length
        ? `The film has no script scene '${id}'; its scenes are ${listed(known)}`
        : `The film has no script scenes yet, so none has the number '${id}': set the look of the film or of a shot`,
      'NOT_FOUND',
    );
  return {
    target,
    id,
    name: `scene ${id}`,
    own: doc.getFilm().scenes[id]?.look ?? null,
    write: (look) => {
      const { scenes } = doc.getFilm();
      doc.updateFilm({ scenes: { ...scenes, [id]: { ...(scenes[id] ?? defaultSceneInfo()), look } } });
    },
  };
}

/** The look a place ends up with, everything above it included. */
export function effectiveLook(doc: SceneDoc, place: LookPlace): LookSettings {
  if (place.target === 'shot') return finalLook(doc, place.id);
  const film = doc.getFilm();
  return completeLook(
    shotLook(film, place.target === 'scene' ? { ...defaultShotFilm(), scene: place.id } : null),
  );
}
