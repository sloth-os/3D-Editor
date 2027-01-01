import { DeskScene, getShots, type ShotData, type Vec3 } from '../src';
import type { MarkShown } from '../src/film/camera-marks';
import { yardFilm, type Yard } from './film-yard-fixture';

/* One take with two people, for the tests of a camera that goes through marks. */

const SCRIPT = `EXT. YARD - DAY

ANNA stands at the gate. BEN waits by the bench.

ANNA
You knew?

BEN
Since the spring, and I never said a word of it.

Ben lays a key on the bench.
`;
export const FPS = 24;

export interface Take extends Yard {
  shot: () => ShotData;
  /** The camera at seconds of the shot. */
  at: (seconds: number) => NonNullable<ReturnType<DeskScene['camera']>>;
  marks: (marks: object[], more?: object) => MarkShown[];
  kept: () => NonNullable<ReturnType<Yard['doc']['getShotFilm']>['camera_marks']>;
}

/** One take of twelve seconds: Anna at the gate, Ben four metres to her left, both looking to the audience. */
export function take(seconds = 12): Take {
  const y = yardFilm(SCRIPT);
  for (const name of ['Anna', 'Ben']) y.actor(name);
  y.ok('desk.shot_add', {
    name: 'Take',
    frame_start: 1,
    frame_end: 1 + seconds * FPS,
    subjects: ['Anna'],
    from_view: { position: [0, -5, 1.5], target: [0, 0, 1.4], lens_mm: 35 },
  });
  y.ok('film.shot', { shot: 'Take', scene: '1' });
  y.ok('film.stage', {
    scene: '1',
    places: [
      { who: 'Anna', at: [0, 0, 0], facing: 0 },
      { who: 'Ben', at: [4, 0, 0], facing: 0 },
    ],
  });
  const shot = (): ShotData => getShots(y.doc).find((s) => s.name === 'Take')!;
  const plan = {
    ...{ purpose: 'MASTER' as const, who: ['ANNA', 'BEN'], what: '', text: '' },
    lines: [
      { line: 0, speaker: 'ANNA', text: 'You knew?', frame: 72, length: 20, skip: 0 },
      {
        ...{ line: 1, speaker: 'BEN', text: 'Since the spring, and I never said a word of it.' },
        ...{ frame: 120, length: 72, skip: 0 },
      },
    ],
    beats: [{ beat: 2, text: 'Ben lays a key on the bench.', frame: 216, length: 48 }],
  };
  y.doc.updateShotFilm(shot().id, { plan });
  return {
    ...y,
    shot,
    at: (t) => new DeskScene(y.doc).camera(shot().camera!, shot().frame_start + Math.round(t * FPS))!,
    marks: (marks, more = {}) => y.ok('film.camera', { shot: 'Take', marks, ...more }).marks,
    kept: () => y.doc.getShotFilm(shot().id).camera_marks!,
  };
}

export const far = (a: Readonly<Vec3>, b: Readonly<Vec3>): number =>
  Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
export const seen = (m: MarkShown, name: string) => m.shows.find((x) => x.name === name);
