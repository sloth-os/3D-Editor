import { DeskScene } from '../desk/layout';
import type { SceneDoc } from '../doc/scene-doc';
import type { ObjectData } from '../doc/types';
import { ownScenes } from '../eval/shot-scene';
import { meshBounds } from '../mesh/types';
import { collectionAncestry } from '../instancing/collections';
import type { Vec3 } from '../math/types';
import { buildProp } from '../sets/props';
import { BUILTIN_CATALOG } from '../store/catalog';
import { filmCall, type FilmCall } from './calls';
import { filmLibrary } from './library';
import { goesWith, IN_HAND_M, isPutInHand, inTheirHands } from './perform-hands';
import type { ScriptScene } from './scenes';
import { bodyPart, headNoun } from './script-words';
import { stageMarks } from './set-marks';
import { isCalled, isSeat, mainMark, markCalled, scriptedStart, type StageMark } from './stage-marks';

/*
 * What the script puts into somebody's hands: a lantern that is mended, given and held up. Nothing brings such a thing
 * by itself, and without it nobody can do what the script says. Which there are, whether the film has them, and the
 * call that makes one where whoever takes it first can reach it.
 */

export interface HeldThing {
  /** What the script calls it, in its fullest words: 'paper lantern'. */
  what: string;
  noun: string;
  scenes: string[];
  /** Who has it first. */
  who: string;
}

const NO_DETERMINER = /^(?:an?|the|his|her|its|their|this|that|these|those|another|one|some)\s+/i;
/** Nothing to hold, though one takes, has or gives it; and what is worn comes with the person. */
const NOTHING =
  /^(?:it|them|this|that|something|anything|nothing|each|other|steps?|breaths?|seats?|looks?|glances?|bows?|smiles?|nods?|hugs?|kiss|waves?|turns?|naps?|moments?|chances?|time|way|place|care|sips?|bites?|silence|tears?|laughter|voice|gaze|weight|balance|hats?|caps?|coats?|raincoats?|jackets?|scarf|scarves|gloves?|glasses|boots?|shoes?|hoods?|sleeves?|collar|water|light|people|crowd|sky|sea|door|window|curtains?|rails?|railing|rope|wheel|lever|handle|table|chair|wall)$/i;

/** The things the scenes put into the hands of their people, each once, in the order they come. */
export function heldThings(scenes: readonly ScriptScene[]): HeldThing[] {
  const out = new Map<string, HeldThing>();
  const cast = new Set(scenes.flatMap((s) => s.characters.map((c) => c.toUpperCase())));
  for (const s of scenes)
    for (const b of s.beats) {
      if (!b.by) continue;
      const named = b.deeds.filter(isPutInHand).map((d) => d.object);
      const about = goesWith(b.text);
      const with_ = inTheirHands(b.text) || (about && readyMade(headNoun(about).toLowerCase()) ? about : '');
      for (const phrase of with_ ? [...named, with_] : named) {
        const what = phrase.replace(NO_DETERMINER, '').trim();
        const noun = headNoun(what).toLowerCase();
        if (noun.length < 3 || NOTHING.test(noun) || bodyPart(noun) || cast.has(noun.toUpperCase())) continue;
        const own = what.split(/\s+(?:of|with|by|at|on|in|from|behind|under)\s+/i)[0].toLowerCase();
        const had = out.get(noun);
        if (!had) out.set(noun, { what: own, noun, scenes: [s.number], who: b.by });
        else {
          if (!had.scenes.includes(s.number)) had.scenes.push(s.number);
          if (own.length > had.what.length) had.what = own;
        }
      }
    }
  return [...out.values()];
}

/** The largest side of an object with all that hangs from it (m), as it was made. */
function sizeOf(doc: SceneDoc, o: ObjectData): number {
  const mesh = o.type === 'MESH' && o.data ? doc.getMesh(o.data) : undefined;
  const box = mesh && meshBounds(mesh);
  const own = box ? Math.max(...[0, 1, 2].map((i) => (box.max[i] - box.min[i]) * Math.abs(o.scale[i]))) : 0;
  return Math.max(own, ...doc.childrenOf(o.id).map((c) => sizeOf(doc, c)));
}

/** The numbers of the scenes in which nothing that fits into a hand is called so. */
export function scenesWithout(doc: SceneDoc, t: HeldThing): string[] {
  const settings = doc.getFilm();
  const sets = new Set(settings.sets);
  const like = doc.listObjects().filter((o) => {
    if (o.type !== 'MESH' && o.type !== 'EMPTY') return false;
    const label = o.name.replace(/[_.\d]+/g, ' ').trim();
    if (o.hide_render || isCalled(label, t.noun) !== 2) return false;
    const size = sizeOf(doc, o);
    return size > 0 && size < IN_HAND_M;
  });
  return t.scenes.filter((number) => {
    const set = settings.scenes[number]?.set;
    return !like.some((o) => {
      const own = ownScenes(o);
      const home = collectionAncestry(doc, o.collection).find((id) => sets.has(id));
      return (!own || own.includes(number)) && (!home || !set || home === set);
    });
  });
}

/** What is ready-made and called so, small enough for a hand: the call that makes it; null for nothing. */
function readyMade(noun: string): FilmCall | null {
  const hits = (['prop', 'model'] as const).flatMap(
    (kind) => filmLibrary({ search: noun, kind, limit: 20 }).matches,
  );
  const fits = hits.find(({ kind, id, use }) => {
    if (isCalled(id.replace(/[/_]/g, ' ').toLowerCase(), noun) !== 2) return false;
    if (kind === 'model')
      return Math.max(...(BUILTIN_CATALOG.find((m) => m.id === id)?.dimensions_m ?? [Infinity])) < IN_HAND_M;
    const { min, max } = buildProp(
      String(use.params.model),
      (use.params.params ?? {}) as Record<string, unknown>,
    );
    return Math.max(...max.map((v, i) => v - min[i])) < IN_HAND_M;
  });
  return fits?.use ?? null;
}

/**
 * The calls that make a thing to hold, before whoever has it first, and keep it to its scenes: it goes from one set to
 * another with them, so it belongs to none. Empty when nothing ready-made is like it.
 */
export function heldCalls(doc: SceneDoc, t: HeldThing, scenes: readonly ScriptScene[]): FilmCall[] {
  const made = readyMade(t.noun);
  if (!made) return [];
  const name = t.what.replace(/(^|[\s-])\p{L}/gu, (c) => c.toUpperCase());
  const { set: _, ...params } = made.params;
  const first = scenes.find((s) => s.number === t.scenes[0]);
  return [
    filmCall(made.operator, { ...params, name, location: placeFor(doc, t, first) }),
    ...t.scenes.map((number) => filmCall('film.scene', { number, only: [name] })),
  ];
}

const round = (v: number): number => Math.round(v * 1000) / 1000;

/** The mark at what a sentence has the thing stand or lie by: 'A box of flour stands by the door.' */
function saidPlace(t: HeldThing, scene: ScriptScene, marks: readonly StageMark[]): StageMark | null {
  const said = new RegExp(
    `\\b${t.noun}\\b[^.;]{0,40}?\\b(?:stands?|lies?|leans?|waits?|sits?|is)\\s+(?:by|beside|near|at|next to|on|before)\\s+` +
      `(?:the|a|an)\\s+([\\p{L}' -]+?)(?=[,.;:]|\\s+(?:and|with|under|by|in|on|at|near|that|which|where|to|of)\\b|$)`,
    'iu',
  );
  for (const b of scene.beats) {
    const at = said.exec(b.text)?.[1];
    const mark = at && marks.find((m) => markCalled(m, headNoun(at)) === 2);
    if (mark) return mark;
  }
  return null;
}

/** Where a sentence has it, else on the table before whoever takes it, or on the ground there. */
function placeFor(doc: SceneDoc, t: HeldThing, scene: ScriptScene | undefined): Vec3 {
  const set = scene && doc.getFilm().scenes[scene.number]?.set;
  if (!scene || !set || !doc.getCollection(set)) return [0, -0.6, 0];
  const marks = stageMarks(doc, set);
  const mark =
    saidPlace(t, scene, marks) ?? scriptedStart(scene, t.who, marks).mark ?? mainMark(scene, marks);
  if (!mark) return [0, -0.6, 0];
  const space = new DeskScene(doc, { physics: false }).setSpace(doc.getScene().frame_start, [set]);
  // (a seat's mark is at the height of the seat)
  const at = (far: number, side = 0): Vec3 => [
    round(mark.at[0] + far * Math.sin(mark.yaw + side)),
    round(mark.at[1] - far * Math.cos(mark.yaw + side)),
    mark.at[2],
  ];
  /** Whether something as large as a hand lies flat there. */
  const level = (p: Vec3): boolean =>
    [
      [0.09, 0],
      [-0.09, 0],
      [0, 0.09],
      [0, -0.09],
    ].every(([x, y]) => Math.abs((space?.footing(p[0] + x, p[1] + y, p[2] + 0.7) ?? 9) - p[2]) < 0.02);
  const top = (p: Vec3): Vec3 | null => {
    const z = space?.footing(p[0], p[1], p[2] + 0.7) ?? null;
    return z === null ? null : [p[0], p[1], round(z)];
  };
  if (isSeat(mark)) {
    // on what stands beside or before who sits, with room for it; else on the floor before their feet
    for (const far of [0.6, 0.75, 0.9])
      for (const side of [0, 0.6, -0.6, 1.1, -1.1, 1.5, -1.5]) {
        const p = top(at(far, side));
        if (p && Math.abs(p[2] - mark.at[2] - 0.15) < 0.3 && level(p)) return p;
      }
    return top(at(0.72)) ?? at(0.72);
  }
  const lies = [0.5, 0.65, 0.8, 0.95].map((far) => top(at(far)));
  return lies.find((p) => p && p[2] > mark.at[2] + 0.3) ?? lies[0] ?? at(0.5);
}
