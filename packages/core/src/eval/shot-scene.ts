import type {
  FilmSettings,
  LightData,
  LookSettings,
  MaterialData,
  ObjectData,
  ShotFilmData,
  ShotLight,
  ShotMaterial,
  ShotObject,
  WorldSettings,
} from '../doc/types';
import { ROOT_COLLECTION_ID } from '../doc/types';
import type { SceneDoc } from '../doc/scene-doc';
import { frameInput } from './frame-input';

/*
 * What a shot of the film shows of the scene, beyond its camera and frames: only the sets it plays in and
 * what is not kept to other scenes, its own world (time of day, sky, mist), its lights switched, dimmed or
 * coloured, single objects shown, hidden or in other materials (what a set has at that hour, the lamps of a
 * rig), and its look. Each comes from the film, then the shot's script scene (FilmSceneInfo), then the shot
 * (ShotFilmData): the last one that says something wins, field by field. The document itself is not
 * changed: an evaluation asked for a shot (EvaluateOptions.shot) sees it this way.
 */
export interface ShotScene {
  /** Whether an object is left out: it is in a set this shot does not play in, or kept to other scenes. */
  hides(o: Pick<ObjectData, 'id' | 'collection'>): boolean;
  /** Whether it leaves out any object at all. */
  hidesAny: boolean;
  world(w: WorldSettings): WorldSettings;
  /** The light of a lamp in this shot, null when the shot switches it off. */
  light(objectId: string, l: LightData): LightData | null;
  /** Whether it shows (false) or hides (true) an object whatever the document says; null: as the document has it. */
  hidden(o: Pick<ObjectData, 'id' | 'parent'>): boolean | null;
  /** The materials of an object's slots in this shot. */
  slots(o: Pick<ObjectData, 'id' | 'parent' | 'material_slots'>): readonly (string | null)[];
  /** A material as this shot shows it. */
  material(m: MaterialData): MaterialData;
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

/**
 * Custom property of an object that is seen in some scenes of the script alone, with all that hangs from it:
 * their numbers, '2, 5'. Where two scenes play in one set, the rain of one does not fall in the other.
 */
export const SCENES_PROP = 'film_scenes';

/** The numbers of the script scenes an object is kept to; null: it is seen wherever its set is. */
export function ownScenes(o: Pick<ObjectData, 'custom_props'>): string[] | null {
  const list = String(o.custom_props?.[SCENES_PROP] ?? '')
    .split(',')
    .map((n) => n.trim())
    .filter(Boolean);
  return list.length ? list : null;
}

/** Whether an object is kept to other scenes than `scene`, by itself or by what it hangs from. */
export function keptFrom(
  objects: ReadonlyMap<string, Pick<ObjectData, 'custom_props' | 'parent'>>,
  id: string,
  scene: string,
): boolean {
  const seen = new Set<string>();
  for (let cur: string | null = id; cur && !seen.has(cur);) {
    const o = objects.get(cur);
    if (!o) return false;
    const own = ownScenes(o);
    if (own && !own.includes(scene)) return true;
    seen.add(cur);
    cur = o.parent;
  }
  return false;
}

/** The objects that are not seen in a scene because they are kept to others. */
function keptElsewhere(doc: SceneDoc, scene: string): Set<string> {
  const { raw, rawById } = frameInput(doc);
  const out = new Set<string>();
  if (!raw.some(ownScenes)) return out;
  for (const o of raw) if (keptFrom(rawById, o.id, scene)) out.add(o.id);
  return out;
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
  const lights = both<ShotLight>(scene?.lights, shot.lights) ?? {};
  const objects = both<ShotObject>(scene?.objects, shot.objects);
  const materials = both<ShotMaterial>(scene?.materials, shot.materials);
  const elsewhere = keptElsewhere(doc, shot.scene);
  const some = away.size > 0 || elsewhere.size > 0;
  if (!some && !world && !Object.keys(lights).length && !objects && !materials) return null;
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
    hidden: ruleOf(doc, objects),
    slots: (o) => objects?.[o.id]?.materials ?? o.material_slots,
    material: (m) => shotMaterial(materials?.[m.id], m),
    hides: (o) => elsewhere.has(o.id) || (away.size > 0 && inAway(o.collection)),
    hidesAny: some,
    world: (w) => (world ? { ...w, ...world } : w),
    light: (id, l) => shotLight(lights[id], l),
  };
}

/** What the records say of an object: its own, or that of the nearest it hangs from; null: nothing. */
function ruleOf(
  doc: SceneDoc,
  objects: Readonly<Record<string, ShotObject>> | null,
): (o: Pick<ObjectData, 'id' | 'parent'>) => boolean | null {
  const ruled = new Map<string, boolean | null>();
  const rule = (o: Pick<ObjectData, 'id' | 'parent'>): boolean | null => {
    if (!objects) return null;
    let hit = ruled.get(o.id);
    if (hit !== undefined) return hit;
    ruled.set(o.id, null);
    const parent = o.parent ? doc.getObject(o.parent) : null;
    hit = objects[o.id]?.hide ?? (parent ? rule(parent) : null);
    ruled.set(o.id, hit);
    return hit;
  };
  return rule;
}

/** What of its own sets a shot is without, each with what hangs from it. */
export interface TakenOut {
  /** Kept to other scenes: not there for anybody. */
  gone: ReadonlySet<string>;
  /** That, and what is taken out for the camera alone, in this shot or its scene (ShotObject.hide). */
  hidden: ReadonlySet<string>;
}

export function takenOut(doc: SceneDoc, shotId: string): TakenOut {
  const shot = doc.getShotFilm(shotId);
  const gone = keptElsewhere(doc, shot.scene);
  const objects = both<ShotObject>(doc.getFilm().scenes[shot.scene]?.objects, shot.objects);
  if (!objects || !Object.values(objects).some((o) => o.hide)) return { gone, hidden: gone };
  const rule = ruleOf(doc, objects);
  const hidden = new Set(gone);
  for (const o of frameInput(doc).raw) if (rule(o)) hidden.add(o.id);
  return { gone, hidden };
}

function shotLight(s: ShotLight | undefined, l: LightData): LightData | null {
  if (!s) return l;
  if (s.mute) return null;
  return { ...l, energy: (s.energy ?? l.energy) * (s.gain ?? 1), color: s.color ?? l.color };
}

/** Records of a scene and a shot together, the shot's field by field over the scene's; null: there are none. */
function both<T extends object>(
  scene: Record<string, T> | undefined,
  shot: Record<string, T> | undefined,
): Record<string, T> | null {
  if (!scene && !shot) return null;
  const out: Record<string, T> = {};
  for (const from of [scene, shot])
    for (const [id, v] of Object.entries(from ?? {})) out[id] = { ...out[id], ...v };
  return Object.keys(out).length ? out : null;
}

/** Changed materials by the material and what is changed: the same objects frame after frame. */
const changed = new WeakMap<MaterialData, Map<string, MaterialData>>();

function shotMaterial(s: ShotMaterial | undefined, m: MaterialData): MaterialData {
  if (!s) return m;
  let mine = changed.get(m);
  if (!mine) changed.set(m, (mine = new Map()));
  const key = JSON.stringify(s);
  let out = mine.get(key);
  if (!out) {
    out = {
      ...m,
      ...(s.color ? { base_color: [...s.color, m.base_color[3]] } : {}),
      ...(s.glow !== undefined ? { emission_strength: s.glow } : {}),
      ...(s.glow_color ? { emission_color: s.glow_color } : {}),
    };
    mine.set(key, out);
  }
  return out;
}
