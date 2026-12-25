import { DeskScene } from '../desk/layout';
import type { SceneDoc } from '../doc/scene-doc';
import type { Vec3 } from '../math/types';
import { buildProp, SET_PROPS } from '../sets/props';
import type { SetSpace } from '../sets/space';
import { filmCall, type FilmCall } from './calls';
import { filmLibrary } from './library';
import type { ScriptScene } from './scenes';
import { headNoun } from './script-words';
import { stageMarks } from './set-marks';
import { isCalled, isSeat, mainMark, markCalled, scriptedStart, type StageMark } from './stage-marks';

/*
 * What the script has standing in a place: the campfire somebody kneels by, the log another sits on, the tent under
 * the tree. A set has what its kind has; these are what this story adds to it. Which there are, whether the set of the
 * scene has them, and the call that puts one there, near whoever has to do with it.
 */

export interface StandingThing {
  /** What the script calls it: 'fallen log'. */
  what: string;
  noun: string;
  /** The one scene that speaks of it first; others in the same set have it with that. */
  scenes: string[];
  /** Who sits on it or stands by it, '' for nobody. */
  who: string;
  /** Somebody is on it: they come to it from its side. */
  on: boolean;
  /** Whether the set has one. */
  there: boolean;
}

/** Somebody at a thing: 'kneels by the campfire'. */
const AT_IT =
  /\b(?:sits?|kneels?|stands?|crouch(?:es)?|squats?|leans?|lies?|sleeps?|waits?|warms?|hides?|rests?|works?|reads?|gather)\b[^.;]{0,30}?\b(on|upon|by|beside|near|at|next to|before|behind|in front of|around|round|against|over)\s+(?:an?|the|his|her|their)\s+([\p{L}' -]+?)(?=[,.;:]|\s+(?:and|with|under|by|in|on|at|near|that|which|where|who|to|of)\b|$)/giu;
/** A thing by itself: 'A tent stands under a tree.'; one on another, 'a radio on a shelf', goes with that. */
const STANDS =
  /(?:^|[.;]\s+|,\s+)(?:an?|the)\s+([\p{L}' -]+?)\s+(?:stands?|lies|leans|burns?|crackles?|flickers?|smou?lders?|rests?)\b(?!\s+(?:on|upon|in)\s+(?:an?|the|his|her|their)\s+(?!ground|grass|meadow|beach|sand|snow))/giu;
/** What belongs to every place, or is no thing to put there. */
const NO_THING =
  /^(?:door|gate|window|wall|floor|ground|corner|edge|end|side|front|middle|cent(?:re|er)|top|foot|head|back|hand|arm|side|water|sea|shore|sky|sun|moon|light|dark|fire|road|street|path|house|hill|tree|grass|snow|stage|crowd|sign|picture|thing|others?)$/i;
/** The largest that is put into a set for a sentence, and the least that stands rather than lies about (m). */
const SIZE_M = [0.3, 7] as const;
/** What these are is a place of its own, not a thing in one. */
const PLACES: ReadonlySet<string> = new Set(['BUILDINGS', 'SKY', 'COUNTRY', 'SPACE']);
const STANDING_BUILDINGS: ReadonlySet<string> = new Set(['tent', 'igloo']);

interface Made {
  use: FilmCall;
  /** Half its width and its depth (m). */
  half: readonly [number, number];
  /** Its height (m). */
  high: number;
}

/** The prop that is what the script calls so; null for none. */
function madeOf(noun: string): Made | null {
  for (const { id, use } of filmLibrary({ search: noun, kind: 'prop', limit: 20 }).matches) {
    if (isCalled(id.replace(/[/_]/g, ' ').toLowerCase(), noun) !== 2) continue;
    const model = String(use.params.model);
    if (PLACES.has(SET_PROPS.get(model)?.category ?? '') && !STANDING_BUILDINGS.has(model)) continue;
    const { min, max } = buildProp(model, (use.params.params ?? {}) as Record<string, unknown>);
    const size = Math.max(...max.map((v, i) => v - min[i]));
    if (size < SIZE_M[0] || size > SIZE_M[1]) continue;
    return {
      use,
      half: [Math.max(max[0], -min[0]), Math.max(max[1], -min[1])],
      high: max[2] - min[2],
    };
  }
  return null;
}

const setOf = (doc: SceneDoc, number: string): string | null => {
  const set = doc.getFilm().scenes[number]?.set ?? null;
  return set && doc.getCollection(set) ? set : null;
};

/** The things the scenes have standing there that can be made, each once for its set, in the order they come. */
export function standingThings(doc: SceneDoc, scenes: readonly ScriptScene[]): StandingThing[] {
  const out = new Map<string, StandingThing>();
  let room: DeskScene | null = null;
  const cast = new Set(scenes.flatMap((s) => s.characters.map((c) => c.toUpperCase())));
  for (const s of scenes) {
    const set = setOf(doc, s.number);
    if (!set) continue;
    for (const b of s.beats) {
      const found = [
        ...[...b.text.matchAll(AT_IT)].map((m) => ({ said: m[2], how: m[1].toLowerCase(), who: b.by ?? '' })),
        ...[...b.text.matchAll(STANDS)].map((m) => ({ said: m[1], how: '', who: '' })),
      ];
      for (const { said, how, who } of found) {
        const noun = headNoun(said).toLowerCase();
        // 'a radio stands on a shelf': the place of a thing, not of somebody
        if (/on$/.test(how) && !who) continue;
        if (noun.length < 3 || NO_THING.test(noun) || cast.has(said.trim().toUpperCase())) continue;
        const key = `${set} ${noun}`;
        const had = out.get(key);
        if (had) {
          if (!had.scenes.includes(s.number)) had.scenes.push(s.number);
          if (!had.who) Object.assign(had, { who, on: /on$/.test(how) });
          continue;
        }
        if (!madeOf(noun)) continue;
        room ??= new DeskScene(doc, { physics: false });
        const there =
          stageMarks(doc, set).some((m) => markCalled(m, noun) > 0) ||
          (room.setSpace(doc.getScene().frame_start, [set])?.pieces((l) => isCalled(l, noun) > 0).length ??
            0) > 0;
        out.set(key, {
          what: said.trim().toLowerCase(),
          noun,
          scenes: [s.number],
          who,
          on: /on$/.test(how),
          there,
        });
      }
    }
  }
  return [...out.values()];
}

/** Room for whoever is at a thing, beside its half depth (m). */
const BESIDE_M = 0.5;
/** How much the ground may rise under a thing (m, for each metre of it). */
const SLOPE = 0.3;
/** How uneven the ground under a thing may be (m): less than a kerb is high. */
const KERB_M = 0.12;
/** Where it is put, seen from whom it is for, turned from the way they look: before them, aside, behind. */
const ASIDE = [90, -90, 60, -60, 120, -120, 0, 180];
const BEFORE = [30, -30, 60, -60, 0, 90, -90, 180];
const BEHIND = [150, -150, 180, 120, -120, 90, -90];

const TALL_M = 1.4;

const round = (v: number): number => Math.round(v * 100) / 100;

/** The calls that put the things there, each clear of the set and of the others. */
export function standingCalls(
  doc: SceneDoc,
  things: readonly StandingThing[],
  scenes: readonly ScriptScene[],
): FilmCall[] {
  const calls: FilmCall[] = [];
  const taken: { at: readonly [number, number]; r: number }[] = [];
  let desk: DeskScene | null = null;
  for (const t of things) {
    const scene = scenes.find((s) => s.number === t.scenes[0])!;
    const set = setOf(doc, scene.number);
    const made = madeOf(t.noun);
    if (!set || !made) continue;
    desk ??= new DeskScene(doc, { physics: false });
    const space = desk.setSpace(doc.getScene().frame_start, [set]);
    const marks = stageMarks(doc, set);
    const main = mainMark(scene, marks);
    const mark = offTheRoad((t.who ? scriptedStart(scene, t.who, marks).mark : null) ?? main, marks);
    const place = mark && space ? spotFor(t, made, mark, space, taken) : null;
    const { set: _, ...params } = made.use.params;
    const name = t.what.replace(/(^|[\s-])\p{L}/gu, (c) => c.toUpperCase());
    calls.push(
      filmCall('set.prop', {
        ...params,
        name,
        set,
        ...(place ? { location: place } : { location: '<[x, y]>' }),
      }),
    );
    if (place) taken.push({ at: [place[0], place[1]], r: Math.max(...made.half) });
  }
  return calls;
}

/** The mark itself, or the nearest beside the road when it is on one: nobody puts a bench on a crossing. */
function offTheRoad(mark: StageMark | null, marks: readonly StageMark[]): StageMark | null {
  if (!mark || !onRoad(mark)) return mark;
  const far = (m: StageMark): number => Math.hypot(m.at[0] - mark.at[0], m.at[1] - mark.at[1]);
  const beside = marks.filter((m) => !isSeat(m) && !onRoad(m) && !/\bdoor\b/.test(m.name.replace(/_/g, ' ')));
  return beside.sort((a, b) => far(a) - far(b))[0] ?? mark;
}
const onRoad = (m: StageMark): boolean => /\b(?:roadway|on the white stripes|rails|tracks?)\b/i.test(m.note);

function spotFor(
  t: StandingThing,
  made: Made,
  mark: StageMark,
  space: SetSpace,
  taken: readonly { at: readonly [number, number]; r: number }[],
): [number, number] | null {
  const r = Math.max(...made.half);
  // who sits on it needs no way round it; what nobody is at stands back
  const near = t.on ? made.half[1] + BESIDE_M : r + BESIDE_M + (t.who ? 0.2 : 1.5);
  // what is as tall as people stands behind them, not before the audience
  const sides = made.high > TALL_M ? BEHIND : t.on ? ASIDE : t.who ? BEFORE : BEHIND;
  for (const more of [0, 0.5, 1, 2, 3])
    for (const side of sides) {
      const a = mark.yaw + (side * Math.PI) / 180;
      const [x, y] = [mark.at[0] + (near + more) * Math.sin(a), mark.at[1] - (near + more) * Math.cos(a)];
      if (taken.some((p) => Math.hypot(p.at[0] - x, p.at[1] - y) < p.r + r + 0.3)) continue;
      if (level(space, [x, y, mark.at[2]], r)) return [round(x), round(y)];
    }
  return null;
}

/** Whether there is bare ground all round a place, even and no higher or lower than whoever is at it. */
function level(space: SetSpace, at: Readonly<Vec3>, r: number): boolean {
  const middle = space.groundAt(at[0], at[1]);
  if (middle === null || Math.abs(middle - at[2]) > SLOPE * (r + 1.5)) return false;
  for (const far of [0, 0.5 * r, r])
    for (let k = 0; k < (far ? 8 : 1); k++) {
      const a = (k * Math.PI) / 4;
      const [x, y] = [at[0] + far * Math.cos(a), at[1] + far * Math.sin(a)];
      const ground = space.groundAt(x, y);
      const top = space.footing(x, y, at[2] + 2);
      if (ground === null || top === null || top - ground > 0.12) return false;
      if (Math.abs(ground - middle) > 0.06 + SLOPE * far) return false;
      // a slope goes on to the other side; a kerb does not, and nothing stands across one
      const over = space.groundAt(2 * at[0] - x, 2 * at[1] - y);
      if (over === null || Math.abs(ground + over - 2 * middle) > KERB_M) return false;
    }
  return true;
}
