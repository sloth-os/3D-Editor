import type { SceneDoc } from '../doc/scene-doc';
import { getShots } from '../desk/shots';
import { READ_SECONDS } from './coverage';
import { filmCall, type FilmCall } from './calls';
import { filmTimeline, type FilmShot, type FilmTimeline } from './timeline';

/*
 * The rhythm of the cut: how long the shots are, scene by scene, how that changes over the film, and what an
 * editor would look at again. Lengths of shots are spread as people hear loudness, by their ratio: all that is
 * told of how even they are goes by their logarithms.
 */

/** Films of known shot lengths to compare with: mean seconds of a shot. */
export const PACE_REFERENCES = [
  { pace: 'TRAILER', up_to: 1.9, like: 'a game trailer: 130 shots of 1.4 s' },
  {
    pace: 'LIVELY',
    up_to: 3.6,
    like: 'an animated comedy short: 223 shots, 2.6 s in the mean, half of them under 2 s',
  },
  { pace: 'CALM', up_to: 8, like: 'a story told quietly, 4 to 8 s a shot' },
  { pace: 'LYRICAL', up_to: Infinity, like: 'a wordless animated feature of long takes: 14 to 16 s a shot' },
] as const;
export type FilmPace = (typeof PACE_REFERENCES)[number]['pace'];

export interface PaceNumbers {
  shots: number;
  seconds: number;
  mean: number;
  median: number;
  shortest: number;
  longest: number;
  cuts_per_minute: number;
  /** How much the lengths differ: the spread of their logarithms (0: all alike; a lively short has 0.7). */
  variety: number;
  pace: FilmPace;
}

export interface PaceHint {
  code: 'even_beat' | 'long_and_empty' | 'no_build' | 'one_length';
  /** Ids of the shots it is about. */
  shots: string[];
  /** Film frame of the first of them. */
  frame: number;
  message: string;
  do?: FilmCall;
}

export interface FilmPacing {
  film: PaceNumbers | null;
  scenes: ({ scene: string } & PaceNumbers)[];
  /** The mean length of a shot round each point of the film, evenly spread from its first shot to its last. */
  curve: { at: number; seconds: number }[];
  hints: PaceHint[];
}

const round = (v: number, d = 2): number => Math.round(v * 10 ** d) / 10 ** d;

/** The numbers of some shot lengths (seconds). */
export function paceNumbers(lengths: readonly number[]): PaceNumbers | null {
  if (!lengths.length) return null;
  const by = [...lengths].sort((a, b) => a - b);
  const n = by.length;
  const seconds = by.reduce((a, b) => a + b, 0);
  const logs = by.map((v) => Math.log(Math.max(0.01, v)));
  const middle = logs.reduce((a, b) => a + b, 0) / n;
  const mean = seconds / n;
  return {
    shots: n,
    seconds: round(seconds),
    mean: round(mean),
    median: round(n % 2 ? by[(n - 1) / 2] : (by[n / 2 - 1] + by[n / 2]) / 2),
    shortest: round(by[0]),
    longest: round(by[n - 1]),
    cuts_per_minute: round((60 * n) / seconds, 1),
    variety: round(Math.sqrt(logs.reduce((a, v) => a + (v - middle) ** 2, 0) / n)),
    pace: PACE_REFERENCES.find((r) => mean <= r.up_to)!.pace,
  };
}

/** So many shots of one length in a row are heard as a beat; lengths this close are one (ratio). */
const EVEN_RUN = 5;
const EVEN = 1.15;
/** A shot with nothing said or done in it is empty after this many times what its size takes to read. */
const EMPTY = 3;
const POINTS = 24;

/** The rhythm of the film, or of some of its scenes. */
export function filmPacing(
  doc: SceneDoc,
  only?: ReadonlySet<string>,
  film: FilmTimeline = filmTimeline(doc),
): FilmPacing {
  const { fps } = film;
  const all = film.shots.filter((s) => !only || only.has(s.film.scene));
  const secondsOf = (s: FilmShot): number => s.length / fps;
  const numbers = new Map<string, number[]>();
  for (const s of all) numbers.set(s.film.scene, [...(numbers.get(s.film.scene) ?? []), secondsOf(s)]);
  const scenes = [...numbers].map(([scene, list]) => ({ scene, ...paceNumbers(list)! }));
  const total = paceNumbers(all.map(secondsOf));
  return { film: total, scenes, curve: curveOf(all, fps), hints: total ? hintsOf(doc, all, fps, total) : [] };
}

/** The mean shot length under a soft window that goes along the film. */
function curveOf(shots: readonly FilmShot[], fps: number): FilmPacing['curve'] {
  if (shots.length < 3) return [];
  const first = shots[0].start;
  const last = shots[shots.length - 1];
  const span = last.start + last.length - first;
  const reach = Math.max(4 * fps, span / 10);
  const n = Math.min(POINTS, Math.max(3, Math.round(span / fps / 2)));
  return Array.from({ length: n }, (_x, i) => {
    const at = first + ((i + 0.5) / n) * span;
    let [sum, weight] = [0, 0];
    for (const s of shots) {
      const near = Math.max(s.start - at, at - (s.start + s.length), 0) / reach;
      const w = near < 1 ? (1 - near) ** 2 : 0;
      sum += (w * s.length) / fps;
      weight += w;
    }
    return { at: round(at / fps, 1), seconds: round(sum / Math.max(1e-9, weight)) };
  });
}

function hintsOf(doc: SceneDoc, shots: readonly FilmShot[], fps: number, all: PaceNumbers): PaceHint[] {
  const out: PaceHint[] = [];
  const names = (list: readonly FilmShot[]) => `${list[0].shot.name} to ${list[list.length - 1].shot.name}`;
  // runs of one length
  for (let i = 0; i < shots.length;) {
    let j = i;
    let [lo, hi] = [shots[i].length, shots[i].length];
    while (j + 1 < shots.length) {
      const n = shots[j + 1].length;
      if (Math.max(hi, n) / Math.min(lo, n) > EVEN) break;
      [lo, hi] = [Math.min(lo, n), Math.max(hi, n)];
      j++;
    }
    if (j - i + 1 >= EVEN_RUN) {
      const run = shots.slice(i, j + 1);
      const middle = run[Math.floor(run.length / 2)];
      out.push({
        code: 'even_beat',
        shots: run.map((s) => s.shot.id),
        frame: run[0].start,
        message: `${run.length} shots in a row (${names(run)}) last about ${round((lo + hi) / 2 / fps, 1)} s each: they tick like a clock. Hold the one that matters, and cut others shorter`,
        do: filmCall('film.shot_time', {
          shot: middle.shot.name,
          seconds: round((1.6 * middle.length) / fps, 1),
        }),
      });
    }
    i = j + 1;
  }
  for (const s of shots) {
    const { plan } = s.film;
    if (!plan || plan.lines.length || !s.shot.framing) continue;
    const does = (plan.beats ?? []).reduce((n, b) => n + b.length, 0) / s.speed / fps;
    const needs = EMPTY * READ_SECONDS[s.shot.framing];
    const seconds = s.length / fps;
    if (seconds <= Math.max(needs, 1.5 * does) || (plan.purpose === 'ESTABLISH' && seconds < 2 * needs))
      continue;
    const to = round(Math.max(needs, does), 1);
    out.push({
      code: 'long_and_empty',
      shots: [s.shot.id],
      frame: s.start,
      message: `${s.shot.name} lasts ${round(seconds, 1)} s with nothing said, and what it shows is read in ${round(needs / EMPTY, 1)} s`,
      do: filmCall('film.shot_time', { shot: s.shot.name, seconds: to }),
    });
  }
  if (shots.length >= 8 && all.variety < 0.3)
    out.push({
      code: 'one_length',
      shots: [],
      frame: shots[0].start,
      message: `All shots are about as long as each other (variety ${all.variety}; lively films have 0.6 to 0.8): give some moments more time and take it from others`,
    });
  // where it is cut fastest
  const curve = curveOf(shots, fps);
  if (shots.length >= 12 && curve.length) {
    const fast = curve.reduce((a, b) => (b.seconds < a.seconds ? b : a));
    const [a, b] = [curve[0].at, curve[curve.length - 1].at];
    const share = (fast.at - a) / Math.max(1e-9, b - a);
    if (share < 0.35 && fast.seconds < 0.8 * all.mean)
      out.push({
        code: 'no_build',
        shots: [],
        frame: Math.round(fast.at * fps),
        message: `It is cut fastest at ${fast.at} s, early in the film: a story usually quickens towards its turn in the last third`,
      });
  }
  return out;
}

/** Puts shots before or after others in the cut, in the order they have; false when nothing changes. */
export function reordered(
  ids: readonly string[],
  moved: ReadonlySet<string>,
  at: { before: string } | { after: string },
): string[] {
  const rest = ids.filter((id) => !moved.has(id));
  const i = 'before' in at ? rest.indexOf(at.before) : rest.indexOf(at.after) + 1;
  return [...rest.slice(0, i), ...ids.filter((id) => moved.has(id)), ...rest.slice(i)];
}

/** The shots of a script scene, in the order of the cut. */
export const shotsOfScene = (doc: SceneDoc, scene: string): string[] =>
  getShots(doc)
    .filter((s) => doc.getShotFilm(s.id).scene === scene)
    .map((s) => s.id);
