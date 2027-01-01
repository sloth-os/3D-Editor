import type { SceneDoc } from '../doc/scene-doc';
import type { DeskMove, ShotData } from '../doc/types';
import { isFilm } from '../sets/space';
import type { DeskScene } from './layout';
import { PAN_DEG, RESTING_MOVES, TILT_DEG } from './moves';
import { CRANE_M, DOLLY_M, ORBIT_DEG } from './solver';

/*
 * When a film's camera moves in its shot, and how far it goes. The library's moves (moves.ts) are those of a previs: as
 * large in two seconds as in ten, from the first frame to the last. On a desk that is no film they stay so.
 */

/** How much of the library's push a film's makes in its shortest shots, and for every second of longer ones. */
const PUSH_LEAST = 0.4;
const PUSH_A_SECOND = 0.08;
/** How fast a film's camera at most goes round somebody, pans and tilts (degrees a second), slides and rises (m). */
const ROUND_DEG_S = 6;
const PAN_DEG_S = 8;
const TILT_DEG_S = 4.5;
const SLIDE_M_S = 0.5;

/**
 * How much of a move of the library (0 … 1) a shot of a film has time for. The library's moves are those of a previs,
 * to be read at a glance in a shot of any length; whoever watches a film is not to see the camera go, but what it
 * goes to. Moves that are to be seen (a whip, a dolly zoom), and those that go along with somebody, stay whole.
 */
export function filmPace(move: DeskMove | null, seconds: number): number {
  const at = (a_second: number, whole: number) => Math.min(1, (a_second * seconds) / whole);
  switch (move) {
    case 'push_in':
    case 'pull_out':
      return Math.min(1, Math.max(PUSH_LEAST, PUSH_A_SECOND * seconds));
    case 'orbit_left':
    case 'orbit_right':
      return at(ROUND_DEG_S, ORBIT_DEG);
    case 'pan_left':
    case 'pan_right':
      return at(PAN_DEG_S, PAN_DEG);
    case 'tilt_up':
    case 'tilt_down':
      return at(TILT_DEG_S, TILT_DEG);
    case 'dolly_left':
    case 'dolly_right':
      return at(SLIDE_M_S, DOLLY_M);
    case 'crane_up':
    case 'crane_down':
      return at(SLIDE_M_S, CRANE_M);
    default:
      return 1;
  }
}

/** A shot by what its move depends on; with its id a film's push goes by what is said in it. */
export type MovingShot = Pick<ShotData, 'move' | 'frame_start' | 'frame_end'> & Partial<Pick<ShotData, 'id'>>;

/** Seconds a film's camera rests before and after a move, and how long a shot must be for that. */
const REST_S = 0.5;
const RESTS_FROM_S = 3;
/** Seconds a push takes at least, and the most of a shot it waits for the line it goes in on. */
const PUSH_S = 1.5;
const WAITS_MOST = 0.6;

/**
 * The frames a film's camera is on its way in, in a shot of more than three seconds: nobody films a move that begins
 * at the cut and ends at the next. It rests for half a second before and after it; and a push sets off as somebody
 * begins to say what it goes in on (the last line of whom the shot is of), and holds once that is said. Undefined:
 * from the first frame to the last, as in a shorter shot, for moves with a time of their own (RESTING_MOVES has the
 * others), and on a desk that is no film.
 */
export function movingFrames(doc: SceneDoc, shot: MovingShot): [number, number] | undefined {
  const { move, frame_start: first, frame_end: last } = shot;
  if (!move || !RESTING_MOVES.has(move) || !isFilm(doc)) return undefined;
  const film = shot.id ? doc.getShotFilm(shot.id) : null;
  // frames of the scene for a second of the film
  const fps = doc.getScene().fps * (film?.speed ?? 1);
  if (last - first + 1 <= RESTS_FROM_S * fps) return undefined;
  const from = first + Math.round(REST_S * fps);
  const to = last - Math.round(REST_S * fps);
  const plan = move === 'push_in' ? film?.plan : null;
  if (!plan?.lines.length) return [from, to];
  const least = Math.round(PUSH_S * fps);
  const theirs = plan.lines.filter((l) => l.speaker.toUpperCase() === plan.who[0]?.toUpperCase());
  const line = theirs[theirs.length - 1] ?? plan.lines[plan.lines.length - 1];
  const waits = Math.min(line.frame, WAITS_MOST * (last - first), last - first - least);
  const off = Math.max(from, first + Math.round(waits));
  return [off, Math.min(to, Math.max(off + least, first + Math.round(line.frame + line.length)))];
}

/** How much of its move a shot has time for: the pace of a film (filmPace); a desk that is no film makes all of it. */
export function shotPace(scene: DeskScene, shot: MovingShot): number {
  const { doc } = scene;
  if (!isFilm(doc)) return 1;
  const [from, to] = movingFrames(doc, shot) ?? [shot.frame_start, shot.frame_end + 1];
  const speed = shot.id ? doc.getShotFilm(shot.id).speed : 1;
  return filmPace(shot.move, (to - from) / (doc.getScene().fps * speed));
}
