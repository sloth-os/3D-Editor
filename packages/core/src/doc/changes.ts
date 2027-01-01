import type { FilmSceneInfo } from './film-types';
import type { ChangeKind, DocChanges } from './scene-doc';

/*
 * What a change of the document concerns, from what it names (DocChanges): the 3D scene, the film
 * around it, or both. An editor draws the scene again only for the first, so that writing the script,
 * moving a strip or adding a note never waits for it, and lists the film anew only for the second.
 *
 * What is not known here counts for the scene: drawing it once too often is a pause, once too seldom is
 * a wrong picture.
 */

/** Kinds the 3D scene never shows. */
const FILM_ONLY: ReadonlySet<ChangeKind> = new Set(['sounds', 'strips', 'markers']);
/** Kinds the film's own panels show; images are boards, title cards and look-up tables too. */
const OF_THE_FILM: ReadonlySet<ChangeKind> = new Set([
  'sounds',
  'strips',
  'markers',
  'fonts',
  'images',
  'movies',
  'shot_film',
]);

/** What a script scene, and a shot, say of how the 3D scene is seen in them (eval/shot-scene.ts). */
const SEEN_IN_A_SCENE = [
  'set',
  'world',
  'lights',
  'look',
] as const satisfies readonly (keyof FilmSceneInfo)[];
const SEEN_IN_A_SHOT: ReadonlySet<string> = new Set(['scene', 'sets', 'world', 'lights', 'look']);
const FILM_SETTINGS_SEEN: ReadonlySet<string> = new Set([
  'look',
  'sets',
  ...SEEN_IN_A_SCENE.map((f) => `scenes.${f}`),
]);

/**
 * The names of what differs between two values of the film's `scenes` (what it knows of each script
 * scene, by number), as DocChanges.fields has them: 'scenes.notes', 'scenes.look'.
 */
export function changedSceneInfo(before: unknown, after: unknown): string[] {
  const record = (v: unknown) => (v && typeof v === 'object' ? (v as Record<string, object>) : {});
  const a = record(before);
  const b = record(after);
  const out = new Set<string>();
  for (const number of new Set([...Object.keys(a), ...Object.keys(b)])) {
    const x = record(a[number]) as Record<string, unknown>;
    const y = record(b[number]) as Record<string, unknown>;
    for (const field of new Set([...Object.keys(x), ...Object.keys(y)]))
      if (JSON.stringify(x[field]) !== JSON.stringify(y[field])) out.add(`scenes.${field}`);
  }
  return [...out];
}

/** Whether the 3D scene can look different after the change. */
export function changesScene(c: DocChanges): boolean {
  for (const kind of c.settings) {
    // a project's name and dates are not seen
    if (kind === 'meta') continue;
    if (kind !== 'film') return true;
    const fields = c.fields.get('film');
    if (!fields) return true;
    for (const f of fields) if (FILM_SETTINGS_SEEN.has(f)) return true;
  }
  for (const [kind, ids] of c.changed) {
    if (FILM_ONLY.has(kind)) continue;
    if (kind !== 'shot_film') return true;
    for (const id of ids) if (SEEN_IN_A_SHOT.has(id.slice(id.lastIndexOf(':') + 1))) return true;
  }
  return false;
}

/**
 * Whether the film around the scene is different after the change: its script and settings, the shots
 * and what the film adds to them, strips, sounds, markers, the frame rate and the picture's size.
 */
export function changesFilm(c: DocChanges): boolean {
  if (c.settings.has('film') || c.settings.has('scene') || c.settings.has('render')) return true;
  for (const kind of c.changed.keys()) if (OF_THE_FILM.has(kind)) return true;
  return false;
}
