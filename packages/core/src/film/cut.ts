import { shotOutputFrames } from '../desk/shots';
import type { ShotBeat, ShotData, ShotFilmData, ShotLine, StripData } from '../doc/types';
import { movedMarks } from './camera-mark';
import { portions } from './coverage';
import { layFilm, SHOT_SPEEDS, type FilmCut, type FilmShot, type FilmTimeline } from './timeline';

/*
 * The arithmetic of trimming and cutting shots, for the operators (cut-operators.ts) and for the edit
 * timeline, which shows with it what a drag will store. A trim chooses which frames of the scene a shot
 * shows; what happens in the scene, and the camera's keys, stay as they are.
 */

export const TRIM_MODES = ['RIPPLE', 'ROLL', 'SLIP'] as const;
/**
 * RIPPLE: the shot gets shorter or longer and what follows moves along; ROLL: the cut moves, the
 * neighbour gives or takes the frames; SLIP: the shot shows another part of the scene, as long as before.
 */
export type TrimMode = (typeof TRIM_MODES)[number];

export interface ShotTrim {
  mode: TrimMode;
  /** Film frames the shot's first frame goes later (negative: earlier), and its last one. SLIP: both by `start_by`. */
  start_by: number;
  end_by: number;
}

/** What a trim comes to. */
export interface TrimmedCut {
  shots: FilmCut['shots'];
  /** What was really done, in film frames: less than asked where nothing would be left of a shot. */
  start_by: number;
  end_by: number;
  /** Film frames by which the action of a shot now comes later in it (by shot id; negative: earlier). */
  action: Map<string, number>;
}

const speedOf = (f: ShotFilmData): number =>
  f.speed > 0 ? Math.min(SHOT_SPEEDS[1], Math.max(SHOT_SPEEDS[0], f.speed)) : 1;

type Item = { shot: ShotData; film: ShotFilmData };

/** The range of a shot with its ends moved by scene frames. */
const ranged = (x: Item, start: number, end: number): Item => ({
  film: x.film,
  shot: { ...x.shot, frame_start: x.shot.frame_start + start, frame_end: x.shot.frame_end + end },
});

/** The cut with the shot `id` trimmed (as far as something is left of every shot). */
export function trimShot(cut: Pick<FilmCut, 'shots'>, id: string, trim: ShotTrim): TrimmedCut {
  const shots = [...cut.shots];
  const action = new Map<string, number>();
  const none: TrimmedCut = { shots, start_by: 0, end_by: 0, action };
  const i = shots.findIndex((x) => x.shot.id === id);
  if (i < 0) return none;
  const me = shots[i];
  const v = speedOf(me.film);
  const n = shotOutputFrames(me.shot);
  /** Film frames as scene frames of the shot: at least one when any are asked for. */
  const scene = (by: number, speed: number) =>
    by === 0 ? 0 : Math.sign(by) * Math.max(1, Math.round(Math.abs(by) * speed));
  const film = (frames: number, speed: number) => Math.round(frames / speed);

  if (trim.mode === 'SLIP') {
    const d = scene(trim.start_by, v);
    if (!d) return none;
    shots[i] = ranged(me, d, d);
    action.set(id, -film(d, v));
    return { shots, start_by: film(d, v), end_by: film(d, v), action };
  }
  let a = Math.min(scene(trim.start_by, v), n - 1);
  let b = Math.max(scene(trim.end_by, v), -(n - 1) + Math.max(0, a));
  if (trim.mode === 'ROLL') {
    const near = (step: 1 | -1): number => {
      for (let j = i + step; j >= 0 && j < shots.length; j += step) if (shots[j].shot.enabled) return j;
      return -1;
    };
    if (a) {
      const j = near(-1);
      if (j < 0) a = 0;
      else {
        const o = shots[j];
        const w = speedOf(o.film);
        // the shot before gets the frames this one gives, and has one left at least
        const give = Math.max(scene(film(a, v), w), -(shotOutputFrames(o.shot) - 1));
        a = scene(film(give, w), v);
        shots[j] = ranged(o, 0, give);
      }
    }
    if (b) {
      const j = near(1);
      if (j < 0) b = 0;
      else {
        const o = shots[j];
        const w = speedOf(o.film);
        const take = Math.min(scene(film(b, v), w), shotOutputFrames(o.shot) - 1);
        b = scene(film(take, w), v);
        shots[j] = ranged(o, take, 0);
        if (take) action.set(o.shot.id, -film(take, w));
      }
    }
  }
  shots[i] = ranged(me, a, b);
  if (a) action.set(id, -film(a, v));
  return { shots, start_by: film(a, v), end_by: film(b, v), action };
}

/**
 * Whether a strip that belongs to a shot is about what happens in it: a line, a step, its subtitle. It
 * then stays with the action when the shot's beginning is trimmed; a title or music keeps its place.
 */
export const followsAction = (s: Pick<StripData, 'type' | 'bus' | 'loop'>): boolean =>
  s.type === 'SUBTITLE' || (s.type === 'SOUND' && !s.loop && (s.bus === 'DIALOGUE' || s.bus === 'EFFECTS'));

/** What the film knows of a shot with its action `by` scene frames later in it: planned lines and beats, its marks. */
export function movedPlan(film: ShotFilmData, by: number): Partial<ShotFilmData> {
  const { plan, camera_marks, plate } = film;
  if (!by) return {};
  const move = <T extends { frame: number }>(list: readonly T[]) =>
    list.map((x) => ({ ...x, frame: x.frame + by }));
  return {
    ...(plan && {
      plan: { ...plan, lines: move(plan.lines), ...(plan.beats ? { beats: move(plan.beats) } : {}) },
    }),
    ...(camera_marks && { camera_marks: movedMarks(camera_marks, (f) => f + by) }),
    ...(plate && { plate: { ...plate, from: plate.from - by / plate.step } }),
  };
}

/** The two halves of a shot cut `at` film frames after its first one, of its length of `length` with its hold. */
export function splitShot(
  x: Item,
  at: number,
  second: { id: string; name: string },
): { first: Item; second: Item } | null {
  const v = speedOf(x.film);
  const n = shotOutputFrames(x.shot);
  const played = Math.max(1, Math.round(n / v));
  if (!(at >= 1) || at >= played + Math.max(0, x.film.hold)) return null;
  // the scene frames of the first half; a cut in the hold leaves the last frame to the second
  const k = Math.min(n, Math.max(1, Math.round(at * v)));
  const held = at > played ? at - played : 0;
  const [a, b] = parted(x.film, k);
  if (k >= n) {
    const last = { frame_start: x.shot.frame_end, frame_end: x.shot.frame_end };
    return {
      first: { shot: x.shot, film: { ...a, hold: held } },
      second: {
        shot: { ...x.shot, ...second, ...last, pre_roll: 0, continuity: 'cut' },
        film: { ...b, hold: Math.max(0, x.film.hold - held - Math.max(1, Math.round(1 / v))) },
      },
    };
  }
  const mid = x.shot.frame_start + k;
  return {
    first: { shot: { ...x.shot, frame_end: mid - 1 }, film: { ...a, hold: 0 } },
    second: {
      shot: { ...x.shot, ...second, frame_start: mid, pre_roll: 0, continuity: 'continuous' },
      film: b,
    },
  };
}

/** What the film adds to a shot, parted between its halves at scene frame `k` of it. */
function parted(film: ShotFilmData, k: number): [ShotFilmData, ShotFilmData] {
  const b: ShotFilmData = { ...film, transition: null, gap: 0 };
  // how it ends goes with its end
  if (film.transition_out) film = { ...film, transition_out: null };
  // both look through the same camera, which goes on through its marks
  if (film.camera_marks) b.camera_marks = movedMarks(film.camera_marks, (f) => f - k);
  // its finished pictures go on over the cut
  if (film.plate) b.plate = { ...film.plate, from: film.plate.from + k / film.plate.step };
  const { plan } = film;
  if (!plan) return [film, { ...b, notes: [] }];
  const lines = halves(plan.lines, k, lineOver);
  const beats = plan.beats && halves(plan.beats, k, beatOver);
  // what is written on the picture stays where it begins
  const { caption: _caption, ...rest } = plan;
  return [
    { ...film, plan: { ...plan, lines: lines[0], ...(beats ? { beats: beats[0] } : {}) } },
    { ...b, plan: { ...rest, lines: lines[1], ...(beats ? { beats: beats[1] } : {}) }, notes: [] },
  ];
}

/** So few frames of something on one side of a cut are only where the cut was set. */
const FEW = 3;

/** What happens in a shot, parted at scene frame `k` of it; `over` parts what goes on over the cut, `a` and `b` frames of it. */
function halves<T extends { frame: number; length: number }>(
  list: readonly T[],
  k: number,
  over: (x: T, a: number, b: number) => [T | null, T | null],
): [T[], T[]] {
  const out: [T[], T[]] = [[], []];
  for (const x of list) {
    const [a, b] = [k - x.frame, x.frame + x.length - k];
    const [first, second] = b <= 0 ? [x, null] : a <= 0 ? [null, x] : over(x, a, b);
    if (first) out[0].push(b > 0 ? { ...first, length: a } : first);
    if (second)
      out[1].push(a > 0 ? { ...second, frame: 0, length: b } : { ...second, frame: second.frame - k });
  }
  return out;
}

const beatOver = (x: ShotBeat, a: number, b: number): [ShotBeat | null, ShotBeat | null] => [
  a < FEW && b >= FEW ? null : x,
  b < FEW ? null : x,
];

/** Each side has the words that are heard there. */
function lineOver(x: ShotLine, a: number, b: number): [ShotLine | null, ShotLine | null] {
  const [said, rest] = a < FEW ? ['', x.text] : b < FEW ? [x.text, ''] : portions(x.text, [a, b]);
  return [said ? { ...x, text: said } : null, rest ? { ...x, text: rest, skip: x.skip + a } : null];
}

/** The film a cut makes once `shots` replace its own. */
export const layCut = (cut: FilmCut, shots: FilmCut['shots']): FilmTimeline => layFilm({ ...cut, shots });

/**
 * Where strips stand after the shots changed: those that follow an action move against its shift, the
 * others keep their distance from their shot. Gives the new `frame_start` of those that change.
 */
export function stripsAfterTrim(
  strips: readonly StripData[],
  action: ReadonlyMap<string, number>,
): Map<string, number> {
  const out = new Map<string, number>();
  for (const s of strips) {
    const by = s.shot ? action.get(s.shot) : undefined;
    if (by && followsAction(s)) out.set(s.id, s.frame_start + by);
  }
  return out;
}

/** The shot a strip should move with once it lies from `start` for `length` frames: its own while it touches it. */
export function anchorAt(
  film: FilmTimeline,
  shot: string | null,
  start: number,
  length: number,
): string | null {
  if (!shot) return null;
  const touches = (s: FilmShot) =>
    start < s.start + s.length && start + Math.max(1, length) > s.start - s.gap;
  const own = film.shots.find((s) => s.shot.id === shot);
  if (own && touches(own)) return shot;
  // on another shot: the one it begins on, or in whose gap
  const on = film.shots.find((s) => start >= s.start - s.gap && start < s.start + s.length);
  return on?.shot.id ?? shot;
}
