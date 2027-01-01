import type { SceneDoc } from '../doc/scene-doc';
import type { FilmSceneInfo } from '../doc/film-types';
import type { WorldSettings } from '../doc/types';
import type { Vec3 } from '../math/types';
import { sunDirection } from '../render/sky';
import type { SetLight } from '../sets/kinds/light';
import { OWN_HOUR, lightOfSet } from '../sets/light/hours';
import { timeNamed } from '../sets/light/times';
import { readSet, skyOfSet } from '../sets/write';
import type { ScriptScene } from './scenes';

/*
 * A script scene and the set it plays in: the hour its heading names lights the set, and the set's sky, sun and
 * mist are those of the scene.
 */

const skyOf = (doc: SceneDoc, set: string | null): Partial<WorldSettings> | null => {
  const record = set ? readSet(doc, set) : null;
  return record && skyOfSet(doc, record);
};

/** Farther apart than this two values of a sky differ. */
const ALIKE = 1e-6;

const same = (a: unknown, b: unknown): boolean => {
  if (typeof a === 'number' && typeof b === 'number') return Math.abs(a - b) < ALIKE;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((v, i) => same(v, b[i]));
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    return [...keys].every((k) => same((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
  }
  return (a ?? null) === (b ?? null);
};

/** Whether a scene's world is that of its set, value by value: nobody has given it another. */
function isSetSky(world: Partial<WorldSettings>, sky: Partial<WorldSettings> | null): boolean {
  if (!sky) return false;
  const keys = new Set([...Object.keys(world), ...Object.keys(sky)]) as Set<keyof WorldSettings>;
  return [...keys].every((k) => same(world[k], sky[k]));
}

/** The world somebody has given a scene; null when it has none, or that of its set. */
export function ownWorld(doc: SceneDoc, info: Pick<FilmSceneInfo, 'set' | 'world'>): FilmSceneInfo['world'] {
  return info.world && !isSetSky(info.world, skyOf(doc, info.set)) ? info.world : null;
}

/** The way to the sun in the sky of a scene; null when it has none, or it is down. */
export function sunOfScene(doc: SceneDoc, number: string): Vec3 | null {
  const world = { ...doc.getWorld(), ...doc.getFilm().scenes[number]?.world };
  return world.environment === 'SKY' && world.sun_elevation > 0 ? sunDirection(world) : null;
}

/**
 * The record of a scene that plays in `set` from now on. It gets that set's sky with it, unless somebody has given
 * it a world of its own.
 */
export function withSet(doc: SceneDoc, info: FilmSceneInfo, set: string | null): FilmSceneInfo {
  return { ...info, set, world: ownWorld(doc, info) ?? skyOf(doc, set) };
}

/**
 * The time of day the heading of a scene names, when the set it plays in is made for another light: the same place
 * by day and by night (set.time_of_day {time: 'SCRIPT'}). Null when the set fits, or the heading says nothing.
 */
export function hourOfHeading(doc: SceneDoc, scene: ScriptScene): string | null {
  const id = doc.getFilm().scenes[scene.number]?.set;
  const set = id ? readSet(doc, id) : null;
  const has = set && lightOfSet(set);
  const wants = has && lightOfScene(scene, has);
  return wants && wants !== has ? timeNamed(scene.heading, wants) : null;
}

/** The hour of its heading a scene has not been given yet; null when it needs none, or has one or a sky of its own. */
export function missingHour(doc: SceneDoc, scene: ScriptScene): string | null {
  const info = doc.getFilm().scenes[scene.number];
  return info?.set && (!info.hour || info.hour.time === OWN_HOUR) && !ownWorld(doc, info)
    ? hourOfHeading(doc, scene)
    : null;
}

/** Words of the hour and the weather that name a light; the first that fits counts. */
const WORDS: readonly (readonly [RegExp, SetLight])[] = [
  [
    /\b(?:STORM|STORMY|THUNDERSTORM|TEMPEST|HURRICANE|BLIZZARD|STURM|GEWITTER|ORAGE|TEMPÊTE|TORMENTA)\b/,
    'STORM',
  ],
  [/\b(?:GOLDEN HOUR|MAGIC HOUR|SUNSET|LATE AFTERNOON|SONNENUNTERGANG|ATARDECER)\b/, 'GOLDEN'],
];
/** By day alone: a wet night is a night. */
const GREY =
  /\b(?:RAIN|RAINY|RAINING|DRIZZLE|OVERCAST|CLOUDY|FOG|FOGGY|REGEN|NEBEL|PLUIE|BROUILLARD|LLUVIA|NIEBLA)\b/;
/** What a place is called for its weather: 'STORMY SEA', but not 'STORM HARBOUR'. */
const CALLED = /\b(?:STORMY|RAINY|FOGGY)\b/g;

/**
 * The light the heading of a scene asks for: 'EXT. ISLAND - STORM NIGHT' is a storm. Null where it says nothing of
 * the hour. By day a place keeps the `usual` light of its kind when that is one of the day.
 */
export function lightOfScene(
  scene: Pick<ScriptScene, 'place' | 'area' | 'time' | 'daytime'>,
  usual: SetLight | null = null,
): SetLight | null {
  const words = [
    scene.time.toUpperCase(),
    ...(`${scene.place} ${scene.area}`.toUpperCase().match(CALLED) ?? []),
  ].join(' ');
  for (const [re, light] of WORDS) if (re.test(words)) return light;
  if (scene.daytime && scene.daytime !== 'DAY') return scene.daytime;
  if (GREY.test(words)) return 'OVERCAST';
  if (!scene.daytime) return null;
  return usual === 'GOLDEN' || usual === 'OVERCAST' ? usual : 'DAY';
}
