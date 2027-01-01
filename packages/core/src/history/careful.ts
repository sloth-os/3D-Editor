import type { SceneDoc } from '../doc/scene-doc';

/*
 * Operators that replace or delete much at once: before one of them the server keeps the project as it is
 * (docs/storage-and-sync.md "Versions"). One list for agents, whose operators run on the server, and for browsers,
 * which say so before they begin.
 */

type Params = Readonly<Record<string, unknown>>;

/** Deleting more objects than this is much. */
const MANY_OBJECTS = 5;

const many = (v: unknown): boolean => Array.isArray(v) && v.length > MANY_OBJECTS;
const film = (doc: SceneDoc): boolean => {
  const shots = doc.map('scene').get('shots') as unknown;
  return Array.isArray(shots) && shots.length > 0;
};

/** By the operator: whether a run of it replaces or deletes much. */
const MUCH: Readonly<Record<string, (p: Params, doc: SceneDoc, selected: readonly string[]) => boolean>> = {
  'film.shots_from_script': (p) => p.replace === true,
  'film.conform': (p) => p.apply === true,
  'film.perform': (p) => p.replace !== false && p.apply !== false,
  'film.quickstart': (_p, doc) => film(doc),
  'film.script_breakdown': (p, doc) => p.apply === true && film(doc),
  'film.script_set': (_p, doc) => doc.getScript() !== '',
  'film.import_text': (_p, doc) => film(doc) || doc.getScript() !== '',
  'film.stage': (_p, doc) => film(doc),
  'film.reorder': () => true,
  'film.cut_remove': () => true,
  'sound.design': (_p, doc) => film(doc),
  'sound.score': (_p, doc) => film(doc),
  'sound.speak_script': (_p, doc) => film(doc),
  'light_rig.auto': (p) => p.replace === true,
  'set.update': () => true,
  'set.dress': (p) => p.replace === true,
  'character.update': () => true,
  'library.update': () => true,
  'collection.delete': () => true,
  'object.delete': (p, doc, selected) => {
    const ids = (p.objects as string[] | undefined) ?? selected;
    return many(ids) || ids.some((id) => belongsToMuch(doc, id));
  },
  'desk.shot_remove': () => true,
  'desk.stage_brief': (_p, doc) => film(doc),
  'desk.update_from_brief': () => true,
  'mocap.import': (_p, doc) => film(doc),
};

/** Whether a person, or the root of a place, goes with an object. */
function belongsToMuch(doc: SceneDoc, ref: string): boolean {
  const o = doc.resolveObject(ref);
  return (
    !!o && (o.type === 'ARMATURE' || Object.keys(o.custom_props ?? {}).some((k) => /^(?:desk_|set_)/.test(k)))
  );
}

/** The operators of the list. */
export const CAREFUL_OPERATORS: readonly string[] = Object.keys(MUCH);

/** Whether a run of `operator` replaces or deletes so much that the state before it is worth keeping. */
export function replacesMuch(
  operator: string,
  params: unknown,
  doc: SceneDoc,
  selected: readonly string[] = [],
): boolean {
  const much = MUCH[operator];
  if (!much) return false;
  try {
    return much((params ?? {}) as Params, doc, selected);
  } catch {
    // parameters the operator will refuse
    return false;
  }
}
