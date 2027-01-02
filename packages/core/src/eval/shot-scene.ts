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
import {
  figureHidden,
  outfitOn,
  outfitsIn,
  PUT_AWAY,
  USUAL_OUTFIT,
  wornWith,
  type Flags,
} from '../character/worn';
import { DESK_PROPS } from '../desk/props';
import { getShots } from '../desk/shots';
import { stackCorrections } from '../look/stack-corrections';
import { frameInput } from './frame-input';

/*
 * What a shot of the film shows of the scene, beyond its camera and frames: only the sets it plays in and
 * what is not kept to other scenes, its own world (time of day, sky, mist), its lights switched, dimmed or
 * coloured, single objects shown, hidden or in other materials (what a set has at that hour, the lamps of a
 * rig), what its people wear, and its look. Each comes from the film, then the shot's script scene
 * (FilmSceneInfo), then the shot (ShotFilmData): the last one that says something wins, field by field. The
 * document itself is not changed: an evaluation asked for a shot (EvaluateOptions.shot) sees it this way.
 */
export interface ShotScene {
  /** Whether an object is left out: it is in a set this shot does not play in, kept to other scenes, or not here. */
  hides(o: Pick<ObjectData, 'id' | 'collection'>): boolean;
  /** Whether it leaves out any object at all. */
  hidesAny: boolean;
  world(w: WorldSettings): WorldSettings;
  /** The light of a lamp in this shot, null when the shot switches it off. */
  light(objectId: string, l: LightData): LightData | null;
  /** What hides an object in the viewport and in renders: what the shot says of it, else its own flags. */
  hidden(o: Ruled & Flags): Flags;
  /** The materials of an object's slots in this shot. */
  slots(o: Pick<ObjectData, 'id' | 'parent' | 'material_slots'>): readonly (string | null)[];
  /** A material as this shot shows it. */
  material(m: MaterialData): MaterialData;
}

/** What of an object says whether a shot shows it. */
type Ruled = Pick<ObjectData, 'id' | 'parent' | 'custom_props'>;

/** Somebody who has several outfits. */
interface Wearer {
  outfits: readonly string[];
  /** Whether the whole figure is hidden by hand: then what it wears is hidden with it. */
  hidden: Flags;
  /** The outfit it has on in the scene itself. */
  shown: string;
}

/** Everybody who has several outfits, by the ids of the characters, for each state of the document. */
const wearers = new WeakMap<readonly unknown[], ReadonlyMap<string, Wearer>>();

function wearersOf(doc: SceneDoc): ReadonlyMap<string, Wearer> {
  const { raw } = frameInput(doc);
  const known = wearers.get(raw);
  if (known) return known;
  const out = new Map<string, Wearer>();
  for (const { id, custom_props } of raw) {
    const outfits = outfitsIn(custom_props);
    if (!outfits.length) continue;
    const parts = raw.filter((o) => o.custom_props[DESK_PROPS.actor] === id);
    out.set(id, { outfits, hidden: figureHidden(parts), shown: outfitOn(outfits, parts) });
  }
  wearers.set(raw, out);
  return out;
}

/**
 * What those who have several outfits wear in a shot, by the ids of the characters: what it says itself, else what its
 * script scene says, else the usual clothes, whichever they have on in the document.
 */
export function wornIn(doc: SceneDoc, film: FilmSettings, shot: ShotFilmData): Record<string, string> {
  const in_scene = film.scenes[shot.scene]?.wears;
  return Object.fromEntries(
    [...wearersOf(doc)].map(([actor, { outfits }]) => {
      const name = shot.wears?.[actor] ?? in_scene?.[actor] ?? USUAL_OUTFIT;
      return [actor, outfits.includes(name) ? name : USUAL_OUTFIT];
    }),
  );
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

/**
 * The people who are not in a shot because it shows another place than its scene: 'Between the waves, a small boat' is
 * seen without her who stands in the lamp room. Those the shot is of are in it, but for the one it sees with the eyes of.
 */
function leftBehind(film: FilmSettings, shotId: string, shot: ShotFilmData, doc: SceneDoc): Set<string> {
  const info = film.scenes[shot.scene];
  if (!shot.sets || !info?.set || shot.sets.includes(info.set)) return new Set();
  const cut = getShots(doc).find((s) => s.id === shotId);
  const looks = cut?.framing === 'pov' || cut?.angle === 'pov' ? cut.subjects[0] : null;
  const people = [
    ...film.cast.flatMap((r) => r.actor ?? []),
    ...(info.staging?.places ?? []).map((p) => p.actor),
  ];
  return new Set(people.filter((id) => id === looks || !cut?.subjects.includes(id)));
}

/** The objects that are not seen in a shot because they are kept to other scenes, or hang from who is not in it. */
function elsewhereIn(doc: SceneDoc, film: FilmSettings, shotId: string, shot: ShotFilmData): Set<string> {
  const { raw, rawById } = frameInput(doc);
  const out = new Set<string>();
  const away = leftBehind(film, shotId, shot, doc);
  if (!away.size && !raw.some(ownScenes)) return out;
  const hangs = (id: string): boolean => {
    const seen = new Set<string>();
    for (let cur: string | null = id; cur && !seen.has(cur); cur = rawById.get(cur)?.parent ?? null) {
      if (away.has(cur)) return true;
      seen.add(cur);
    }
    return false;
  };
  for (const o of raw) if (keptFrom(rawById, o.id, shot.scene) || (away.size && hangs(o.id))) out.add(o.id);
  return out;
}

/** The look of a shot: the film's, with what its script scene and the shot itself change. */
export function shotLook(film: FilmSettings, shot: ShotFilmData | null): LookSettings {
  const scene = shot ? film.scenes[shot.scene]?.look : null;
  const look = { ...film.look, ...scene, ...shot?.look };
  // corrections do not stand for one another: all of them count
  const corrections = stackCorrections(film.look.corrections, scene?.corrections, shot?.look?.corrections);
  if (corrections) look.corrections = corrections;
  return look;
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
  const wears = wornIn(doc, film, shot);
  const elsewhere = elsewhereIn(doc, film, shotId, shot);
  const some = away.size > 0 || elsewhere.size > 0;
  const dressed = Object.keys(wears).length > 0;
  if (!some && !world && !Object.keys(lights).length && !objects && !materials && !dressed) return null;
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
  const rule = ruleOf(doc, objects, wears);
  return {
    hidden: (o) => rule(o) ?? o,
    slots: (o) => objects?.[o.id]?.materials ?? o.material_slots,
    material: (m) => shotMaterial(materials?.[m.id], m),
    hides: (o) => elsewhere.has(o.id) || (away.size > 0 && inAway(o.collection)),
    hidesAny: some,
    world: (w) => (world ? { ...w, ...world } : w),
    light: (id, l) => shotLight(lights[id], l),
  };
}

/** The custom property of what a set has at another hour alone. */
export const SET_HOUR = 'set_hour';
/** Whether an object stands for a part of a set at another hour (sets/light/hours.ts): it hangs from that part. */
export const isOfHour = (o: Pick<ObjectData, 'custom_props'>): boolean =>
  typeof o.custom_props[SET_HOUR] === 'string';

/** The parts of sets that are hidden because another object stands for them, with what hangs from them still there. */
function stoodFor(doc: SceneDoc, objects: Readonly<Record<string, ShotObject>> | null): Set<string> {
  const out = new Set<string>();
  for (const [id, { hide }] of Object.entries(objects ?? {})) {
    const o = hide === false ? doc.getObject(id) : undefined;
    if (o?.parent && isOfHour(o) && objects![o.parent]?.hide) out.add(o.parent);
  }
  return out;
}

const SHOWN: Flags = { hide_viewport: false, hide_render: false };

/**
 * What hides an object in the scene itself: its own flags, but for what hangs on clothes that are put away there, a
 * brooch on a coat: that goes with them. Null: nobody has several outfits.
 */
export function sceneHides(doc: SceneDoc): ((o: Ruled & Flags) => Flags) | null {
  const all = wearersOf(doc);
  if (!all.size) return null;
  const { rawById } = frameInput(doc);
  return (o) => {
    const seen = new Set<string>();
    for (let cur = o.parent; cur && !seen.has(cur);) {
      const on = rawById.get(cur);
      const worn = on && wornWith(on.custom_props);
      if (worn) {
        const has = all.get(String(on.custom_props[DESK_PROPS.actor]));
        return has && !worn.includes(has.shown) ? PUT_AWAY : o;
      }
      seen.add(cur);
      cur = on?.parent ?? null;
    }
    return o;
  };
}

/** What the records say of an object: its own, or that of the nearest it hangs from; null: nothing. */
function ruleOf(
  doc: SceneDoc,
  objects: Readonly<Record<string, ShotObject>> | null,
  wears: Readonly<Record<string, string>>,
): (o: Ruled & Flags) => Flags | null {
  const all = wearersOf(doc);
  /**
   * Clothes: put away, or as the one who has them on, for whom the records say `above`, and who can be hidden as a
   * whole by hand. What is on in the scene itself too is hidden here when it is there. Null: no clothes.
   */
  const clothes = (o: Ruled & Flags, above: Flags | null): Flags | null => {
    const parts = all.size ? wornWith(o.custom_props) : null;
    if (!parts) return null;
    const actor = String(o.custom_props[DESK_PROPS.actor]);
    const name = wears[actor];
    const who = all.get(actor);
    if (name === undefined || !who) return null;
    if (!parts.includes(name)) return PUT_AWAY;
    if (above || !parts.includes(who.shown)) return above ?? who.hidden;
    return {
      hide_viewport: who.hidden.hide_viewport || o.hide_viewport,
      hide_render: who.hidden.hide_render || o.hide_render,
    };
  };
  if (!objects && !all.size) return () => null;
  const ruled = new Map<string, Flags | null>();
  const there = stoodFor(doc, objects);
  const rule = (o: Ruled & Flags): Flags | null => {
    let hit = ruled.get(o.id);
    if (hit !== undefined) return hit;
    ruled.set(o.id, null);
    const parent = o.parent ? doc.getObject(o.parent) : null;
    const on = parent && !there.has(parent.id) ? rule(parent) : null;
    // (clothes that are on, without a word about them, leave what hangs on them as it is)
    const above = on === SHOWN || on?.hide_viewport || on?.hide_render ? on : null;
    const own = objects?.[o.id]?.hide;
    hit = own === undefined ? (clothes(o, above) ?? above) : own ? PUT_AWAY : SHOWN;
    ruled.set(o.id, hit);
    return hit;
  };
  return rule;
}

/** What of its own sets a shot is without, each with what hangs from it. */
export interface TakenOut {
  /** Kept to other scenes, or people who are not where the shot is: not there for anybody. */
  gone: ReadonlySet<string>;
  /** That, and what is taken out for the camera alone, in this shot or its scene (ShotObject.hide). */
  hidden: ReadonlySet<string>;
}

export function takenOut(doc: SceneDoc, shotId: string): TakenOut {
  const film = doc.getFilm();
  const shot = doc.getShotFilm(shotId);
  const gone = elsewhereIn(doc, film, shotId, shot);
  const objects = both<ShotObject>(film.scenes[shot.scene]?.objects, shot.objects);
  const wears = wornIn(doc, film, shot);
  if (!Object.keys(wears).length && !Object.values(objects ?? {}).some((o) => o.hide))
    return { gone, hidden: gone };
  const rule = ruleOf(doc, objects, wears);
  const hidden = new Set(gone);
  // (a part of a set another one stands for is there, in another dress)
  const there = stoodFor(doc, objects);
  for (const o of frameInput(doc).raw) if (rule(o)?.hide_render && !there.has(o.id)) hidden.add(o.id);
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
