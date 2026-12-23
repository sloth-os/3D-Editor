import type {
  FilmSettings,
  LightData,
  LookSettings,
  ObjectData,
  ShotFilmData,
  ShotLight,
  WorldSettings,
} from '../doc/types';
import { ROOT_COLLECTION_ID } from '../doc/types';
import type { SceneDoc } from '../doc/scene-doc';

/*
 * What a shot of the film shows of the scene, beyond its camera and frames: only the sets it plays in,
 * its own world (time of day, sky, mist), its lights switched, dimmed or coloured, and its look. Each
 * comes from the film, then the shot's script scene (FilmSceneInfo), then the shot (ShotFilmData): the
 * last one that says something wins, field by field. The document itself is not changed: an evaluation
 * asked for a shot (EvaluateOptions.shot) sees it this way.
 */
export interface ShotScene {
  /** Whether an object is left out: it is in a set this shot does not play in. */
  hides(o: Pick<ObjectData, 'collection'>): boolean;
  /** Whether it leaves out any object at all. */
  hidesAny: boolean;
  world(w: WorldSettings): WorldSettings;
  /** The light of a lamp in this shot, null when the shot switches it off. */
  light(objectId: string, l: LightData): LightData | null;
}

/**
 * The sets a shot plays in, null when it sees them all: its own, else its script scene's, else, in a scene
 * that has none, those no other scene has for itself.
 */
export function shotSets(film: FilmSettings, shot: ShotFilmData): string[] | null {
  if (shot.sets) return shot.sets;
  const set = film.scenes[shot.scene]?.set;
  if (set) return [set];
  const given = new Set(shot.scene ? Object.values(film.scenes).map((s) => s.set) : []);
  return film.sets.some((id) => given.has(id)) ? film.sets.filter((id) => !given.has(id)) : null;
}

/** The look of a shot: the film's, with what its script scene and the shot itself change. */
export function shotLook(film: FilmSettings, shot: ShotFilmData | null): LookSettings {
  return { ...film.look, ...(shot ? film.scenes[shot.scene]?.look : null), ...shot?.look };
}

/** The view of shot `shotId`, null when the film adds nothing to it that changes what is seen. */
export function shotScene(doc: SceneDoc, shotId: string | null | undefined): ShotScene | null {
  if (!shotId) return null;
  const film = doc.getFilm();
  const shot = doc.getShotFilm(shotId);
  const scene = film.scenes[shot.scene];
  const sets = shotSets(film, shot);
  const away = new Set(sets ? film.sets.filter((id) => !sets.includes(id)) : []);
  const world = scene?.world || shot.world ? { ...scene?.world, ...shot.world } : null;
  const lights: Record<string, ShotLight> = {};
  for (const from of [scene?.lights, shot.lights])
    for (const [id, l] of Object.entries(from ?? {})) lights[id] = { ...lights[id], ...l };
  if (!away.size && !world && !Object.keys(lights).length) return null;
  const known = new Map<string, boolean>();
  /** Whether a collection is one of the sets left out, or inside one. */
  const inAway = (id: string): boolean => {
    let hit = known.get(id);
    if (hit !== undefined) return hit;
    hit = false;
    const seen = new Set<string>();
    for (let cur: string | null = id; cur && cur !== ROOT_COLLECTION_ID && !seen.has(cur);) {
      if (away.has(cur)) {
        hit = true;
        break;
      }
      seen.add(cur);
      cur = doc.getCollection(cur)?.parent ?? null;
    }
    known.set(id, hit);
    return hit;
  };
  return {
    hides: (o) => away.size > 0 && inAway(o.collection),
    hidesAny: away.size > 0,
    world: (w) => (world ? { ...w, ...world } : w),
    light: (id, l) => shotLight(lights[id], l),
  };
}

function shotLight(s: ShotLight | undefined, l: LightData): LightData | null {
  if (!s) return l;
  if (s.mute) return null;
  return { ...l, energy: l.energy * (s.gain ?? 1), color: s.color ?? l.color };
}
