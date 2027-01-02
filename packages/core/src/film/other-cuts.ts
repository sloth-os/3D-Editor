import { getShots, setShots } from '../desk/shots';
import { BLOCK_KINDS, SHOT_FILM_MAP, SceneDoc } from '../doc/scene-doc';
import type { FilmSettings, MarkerData, ShotFilmData, StripData } from '../doc/film-types';
import type { ShotData } from '../doc/types';
import { idsIn } from '../library/ids';
import { cloneJson, jsonEqual } from '../util/json';
import { cameraMark } from './camera-mark';
import { filmTimeline } from './timeline';

/*
 * Other cuts of the film over the same scene (docs/film-editing.md "Other cuts"): the shots, what the film keeps of
 * them, strips and markers, put aside under a name. Cameras, people and their acting are the scene's, and there once.
 * One cut is in the film; the others lie beside the film's settings, each under a key of its own, so that two people
 * who put one aside at the same time both have theirs. The cut in the film keeps its entry as it was when it was taken
 * into use, which nothing here shows: when two people take two cuts at once, one of them is in the film, and the other
 * one is aside again.
 */

const KEY = 'cut:';
const PRESENT = 'cut_name';
/** What the cut is called that nobody has named. */
export const FIRST_CUT = 'Main';
/** More cuts than this are not kept. */
export const MAX_CUTS = 20;

/** A cut that is put aside. */
export interface SavedCut {
  name: string;
  shots: ShotData[];
  /** The entries of SHOT_FILM_MAP. */
  shot_film: Record<string, unknown>;
  strips: StripData[];
  markers: MarkerData[];
  /** Which of its strips the program made, and as what. */
  sound_design?: FilmSettings['sound_design'];
  seconds: number;
}

const keyOf = (name: string): string => KEY + name.toLowerCase();

/** The cuts that are put aside, by name. */
export function savedCuts(doc: SceneDoc): SavedCut[] {
  const present = keyOf(presentCut(doc));
  return [...doc.map('film').entries()]
    .filter(([k]) => k.startsWith(KEY) && k !== present)
    .map(([, v]) => cloneJson(v) as SavedCut)
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** The cameras that cuts put aside see through: taking a shot out of the film leaves these. */
export const savedCameras = (doc: SceneDoc): string[] =>
  savedCuts(doc).flatMap((c) => c.shots.flatMap((s) => s.camera ?? []));

/**
 * Everything the cuts put aside use, by id, with the names of these cuts: pictures, sounds, typefaces, moving pictures,
 * surfaces, cameras, people. Whoever takes out what nothing uses leaves these as well.
 */
export function savedUses(doc: SceneDoc): Map<string, string[]> {
  const out = new Map<string, string[]>();
  const known = { has: (id: string) => BLOCK_KINDS.some((k) => doc.has(k, id)) };
  for (const cut of savedCuts(doc))
    for (const id of idsIn([cut.shots, cut.shot_film, cut.strips, cut.sound_design], known))
      out.set(id, [...(out.get(id) ?? []), cut.name]);
  return out;
}

/** The sounds something plays: strips of the film and of the cuts put aside, and moving pictures. */
export const playedSounds = (doc: SceneDoc): Set<string> =>
  new Set([
    ...doc.listStrips().flatMap((s) => s.sound ?? []),
    ...doc.listMovies().flatMap((m) => m.sound ?? []),
    ...savedUses(doc).keys(),
  ]);

/** A cut that is put aside. */
export const findCut = (doc: SceneDoc, name: string): SavedCut | null =>
  keyOf(name) === keyOf(presentCut(doc))
    ? null
    : ((cloneJson(doc.map('film').get(keyOf(name)) ?? null) as SavedCut | null) ?? null);

/** What the cut in the film is called. */
export const presentCut = (doc: SceneDoc): string =>
  (doc.map('film').get(PRESENT) as string | undefined) ?? FIRST_CUT;

/** Changes one field of what the cuts put aside keep of their shots, where `change` gives another value for it. */
export function changeInSavedCuts<K extends keyof ShotFilmData>(
  doc: SceneDoc,
  field: K,
  change: (was: NonNullable<ShotFilmData[K]>, shot: string) => ShotFilmData[K],
): void {
  const tail = `:${field}`;
  for (const cut of savedCuts(doc)) {
    let changed = false;
    for (const [key, was] of Object.entries(cut.shot_film)) {
      if (!key.endsWith(tail) || was == null) continue;
      const now = change(was as NonNullable<ShotFilmData[K]>, key.slice(0, -tail.length));
      if (now === was) continue;
      cut.shot_film[key] = now;
      changed = true;
    }
    if (changed) keepCut(doc, cut);
  }
}

/** The cut that is in the film now. */
export function readCut(doc: SceneDoc, name: string): SavedCut {
  const film = filmTimeline(doc);
  const { sound_design } = doc.getFilm();
  return {
    name,
    shots: cloneJson(getShots(doc)),
    shot_film: Object.fromEntries([...doc.map(SHOT_FILM_MAP).entries()].map(([k, v]) => [k, cloneJson(v)])),
    strips: doc.listStrips(),
    markers: doc.listMarkers(),
    ...(sound_design ? { sound_design } : {}),
    seconds: Math.round((film.length / film.fps) * 100) / 100,
  };
}

export const keepCut = (doc: SceneDoc, cut: SavedCut): void =>
  doc.transact(() => void doc.map('film').set(keyOf(cut.name), cloneJson(cut)));

export const dropCut = (doc: SceneDoc, name: string): void =>
  doc.transact(() => doc.map('film').delete(keyOf(name)));

/** Makes a cut the one in the film. The caller has put the present one aside. Returns what its shots miss by now. */
export function enterCut(doc: SceneDoc, cut: SavedCut): { cameras: string[]; sounds: string[] } {
  const sounds = new Set(doc.listSounds().map((s) => s.id));
  doc.transact(() => {
    const kept = doc.map(SHOT_FILM_MAP);
    // (approvals are of the cut they were given in: they go aside and come back with it)
    for (const k of [...kept.keys()]) if (k.endsWith(':approved')) kept.delete(k);
    setShots(doc, cut.shots);
    for (const k of [...kept.keys()]) if (!(k in cut.shot_film)) kept.delete(k);
    for (const [k, v] of Object.entries(cut.shot_film))
      if (!jsonEqual(kept.get(k), v)) kept.set(k, cloneJson(v));
    const strips = new Map(cut.strips.map((s) => [s.id, s]));
    for (const s of doc.listStrips()) {
      if (!jsonEqual(strips.get(s.id), s)) doc.removeStrip(s.id);
      else strips.delete(s.id);
    }
    for (const { id, ...s } of strips.values()) doc.addStrip(s, id);
    const markers = new Map(cut.markers.map((m) => [m.id, m]));
    for (const m of doc.listMarkers()) {
      if (!jsonEqual(markers.get(m.id), m)) doc.removeMarker(m.id);
      else markers.delete(m.id);
    }
    for (const { id, ...m } of markers.values()) doc.addMarker(m, id);
    if (cut.sound_design) doc.updateFilm({ sound_design: cut.sound_design });
    else doc.map('film').delete('sound_design');
    doc.map('film').set(PRESENT, cut.name);
  });
  return {
    cameras: cut.shots.filter((s) => s.camera && !doc.getObject(s.camera)).map((s) => s.name),
    sounds: cut.strips.filter((s) => s.sound && !sounds.has(s.sound)).map((s) => s.name),
  };
}

/**
 * How the cameras of the cuts put aside stand, before the program changes them for a reason of its own. What it
 * returns is called after that: a camera that stood as it was placed still does, in these cuts too.
 */
export function savedCameraMarks(doc: SceneDoc): () => void {
  const stood = savedCuts(doc).flatMap((cut) =>
    cut.shots.flatMap((shot) => {
      const plan = cut.shot_film[`${shot.id}:plan`] as ShotFilmData['plan'];
      const marks = cut.shot_film[`${shot.id}:camera_marks`] as ShotFilmData['camera_marks'];
      if (!plan?.camera && !marks) return [];
      const now = cameraMark(doc, shot.camera);
      const [placed, laid] = [!!now && plan?.camera === now, !!now && marks?.made === now];
      return placed || laid ? [{ cut: cut.name, shot: shot.id, camera: shot.camera, now, placed, laid }] : [];
    }),
  );
  return () => {
    for (const cut of savedCuts(doc)) {
      let changed = false;
      for (const s of stood) {
        const mark = s.cut === cut.name ? cameraMark(doc, s.camera) : null;
        if (!mark || mark === s.now) continue;
        const set = (key: string, field: 'camera' | 'made') => {
          const was = cut.shot_film[`${s.shot}:${key}`] as object | null | undefined;
          if (!was) return;
          cut.shot_film[`${s.shot}:${key}`] = { ...was, [field]: mark };
          changed = true;
        };
        if (s.placed) set('plan', 'camera');
        if (s.laid) set('camera_marks', 'made');
      }
      if (changed) keepCut(doc, cut);
    }
  };
}

/** Carries a change of the scene's time into the cuts that are put aside: `change` is made on a film of each. */
export function changeSavedCuts(doc: SceneDoc, change: (film: SceneDoc) => void): void {
  const cuts = savedCuts(doc);
  if (!cuts.length) return;
  const scene = doc.getScene();
  const film = doc.getFilm();
  const sounds = doc.listSounds();
  for (const cut of cuts) {
    const d = SceneDoc.create({ name: cut.name, empty: true });
    try {
      d.updateScene({ fps: scene.fps, frame_start: scene.frame_start, frame_end: scene.frame_end });
      d.updateFilm({ scenes: film.scenes, tail: film.tail });
      for (const { id, ...s } of sounds) d.addSound(s, null, id);
      // (the cameras are not there: they are put back below)
      setShots(d, cut.shots);
      const kept = d.map(SHOT_FILM_MAP);
      const approved = Object.entries(cut.shot_film).filter(([k]) => k.endsWith(':approved'));
      d.transact(() => {
        for (const [k, v] of Object.entries(cut.shot_film))
          if (!k.endsWith(':approved')) kept.set(k, cloneJson(v));
      });
      for (const { id, ...s } of cut.strips) d.addStrip(s, id);
      for (const { id, ...m } of cut.markers) d.addMarker(m, id);
      const lengths = new Map(filmTimeline(d).shots.map((s) => [s.shot.id, s.length]));
      change(d);
      const cameras = new Map(cut.shots.map((s) => [s.id, s]));
      const next = readCut(d, cut.name);
      const now = new Map(filmTimeline(d).shots.map((s) => [s.shot.id, s.length]));
      const same = (k: string) =>
        now.get(k.slice(0, k.indexOf(':'))) === lengths.get(k.slice(0, k.indexOf(':')));
      const moved: SavedCut = {
        ...next,
        shots: next.shots.map((s) => {
          const was = cameras.get(s.id);
          return was
            ? { ...was, frame_start: s.frame_start, frame_end: s.frame_end, pre_roll: s.pre_roll }
            : s;
        }),
        // a shot that lasts otherwise is not the one that was approved
        shot_film: { ...next.shot_film, ...Object.fromEntries(approved.filter(([k]) => same(k))) },
        ...(cut.sound_design ? { sound_design: cut.sound_design } : {}),
      };
      if (!jsonEqual(moved, cut)) keepCut(doc, moved);
    } finally {
      d.destroy();
    }
  }
}
