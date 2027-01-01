import { describe, expect, it } from 'vitest';
import {
  cameraMarkRows,
  createFCurve,
  DeskScene,
  filmTimeline,
  getShots,
  projectPoint,
  setShots,
  type CameraMarkData,
  type Vec3,
} from '../src';
import { viewFromPose } from '../src/desk/layout';
import { far, FPS, seen, take, type Take } from './film-take-fixture';
import { yardFilm } from './film-yard-fixture';

/*
 * One mark of a shot's camera at a time (film.camera_mark): put in from a view or in words, moved, changed and taken
 * out, while those beside it show what they showed.
 */

const THREE = [
  { who: 'Anna', framing: 'medium', side_deg: 30, lens_mm: 40 },
  { on: 'You knew', framing: 'close_up', travel: 2 },
  { on: 'never said', look: 'Ben', travel: 2 },
];

type Pose = ReturnType<Take['at']>;
const pose = (t: Take, ...seconds: number[]): Pose[] => seconds.map((s) => t.at(s));
/** Whether the camera stands, looks and frames as it did. */
function expectSame(now: readonly Pose[], was: readonly Pose[], m = 0.03): void {
  now.forEach((v, i) => {
    expect(far(v.position, was[i].position), `place ${i}`).toBeLessThan(m);
    expect(far(v.forward, was[i].forward), `look ${i}`).toBeLessThan(0.01);
    expect(v.lens / was[i].lens, `lens ${i}`).toBeCloseTo(1, 2);
  });
}
const change = (t: Take, p: object) =>
  t.ok('film.camera_mark', { shot: 'Take', ...p }) as {
    mark: number | null;
    marks: ReturnType<Take['marks']>;
  };
const words = (t: Take): CameraMarkData[] => t.kept().marks.map(({ saw: _, ...m }) => m);
const warned = (t: Take): string[] => t.reports.filter((r) => /WARNING|ERROR/.test(r));

/** A view from before the two, with Ben to the right of its middle. */
const VIEW = { position: [1, -6, 1.7] as Vec3, target: [3, 0, 1.3] as Vec3, lens_mm: 32 };
const asShown = (t: Take, v = VIEW): Pose => {
  const { aspect } = new DeskScene(t.doc);
  return viewFromPose(v.position, v.target, v.lens_mm, aspect);
};

describe('a mark put in from a view', () => {
  it('shows that view at its moment, and the others show what they did', () => {
    const t = take();
    t.marks(THREE);
    const was = pose(t, 0, 5, 8.5);
    const r = change(t, { time: 11, lands: true, from_view: VIEW });
    expect(r.mark).toBe(4);
    expectSame(pose(t, 11, 11.9), [asShown(t), asShown(t)]);
    // it leaves only as early as it has to
    expect(r.marks.map((m) => m.there_s)).toEqual([0, 5, 8.5, 11]);
    expect(r.marks[3].leaves_s).toBeGreaterThanOrEqual(8.5);
    expectSame(pose(t, 0, 5, 8.5), was);
    expect(warned(t)).toEqual([]);
  });

  it('keeps whom it shows at that place of the picture, also where they stand elsewhere later', () => {
    const t = take();
    t.marks(THREE.slice(0, 2));
    change(t, { time: 10, lands: true, from_view: VIEW });
    const [, , mine] = words(t);
    expect(mine).toMatchObject({ look: 'Ben', lens_mm: 32, at: [1, -6, 1.7], lands: true, to: 240 });
    const eyes = () => new DeskScene(t.doc).subject(t.id('Ben'), 1)!.eyes;
    const was = projectPoint(t.at(11), eyes());
    expect([mine.x, mine.y]).toEqual([expect.closeTo(was.x, 2), expect.closeTo(was.y, 2)]);
    expect(was.x).toBeGreaterThan(0.1);
    t.ok('film.stage', { scene: '1', places: [{ who: 'Ben', at: [5, 1, 0], facing: 0 }] });
    t.ok('film.camera', { shot: 'Take', marks: 'AGAIN' });
    const now = projectPoint(t.at(11), eyes());
    expect(now.x).toBeCloseTo(was.x, 1);
    expect(far(t.at(11).position, [1, -6, 1.7])).toBeLessThan(0.01);
  });

  it('is gone through by a camera that is on its way then, which sets off when it did', () => {
    const t = take();
    t.marks([THREE[0], { on: 'You knew', framing: 'close_up', travel: 4 }]);
    const was = pose(t, 0, 2.9, 7, 11);
    const view = { position: [1.6, -2.4, 1.5] as Vec3, target: [0.2, 0, 1.5] as Vec3, lens_mm: 40 };
    const r = change(t, { time: 5, lands: true, from_view: view });
    expect(r.marks.map((m) => [m.leaves_s, m.there_s])).toEqual([
      [0, 0],
      [3, 5],
      [5, 7],
    ]);
    expectSame(pose(t, 0, 2.9, 7, 11), was);
    expectSame([t.at(5)], [asShown(t, view)]);
    // it does not stop there, and still sets off at the word
    expect(far(t.at(5).position, t.at(5 + 1 / FPS).position) * FPS).toBeGreaterThan(0.1);
    const [, mine, last] = words(t);
    expect(mine.on).toBe('You knew');
    expect(last.on).toBeUndefined();
    expect(
      t.ok('film.check', { shots: ['Take'] }).findings.map((f: { code: string }) => f.code),
    ).not.toContain('marks_outdated');
  });

  it('gives a mark that is there at that moment another picture', () => {
    const t = take();
    t.marks(THREE);
    const was = pose(t, 0, 12);
    const r = change(t, { time: 5, lands: true, from_view: { ...VIEW, target: [0, 0, 1.4] } });
    expect(r.mark).toBe(2);
    expect(r.marks).toHaveLength(3);
    expectSame([t.at(5)], [asShown(t, { ...VIEW, target: [0, 0, 1.4] })]);
    expectSame([t.at(0)], was.slice(0, 1));
    // the next one only turns to Ben, from where the camera is now
    expect(far(t.at(12).position, VIEW.position)).toBeLessThan(0.01);
    expect(Math.abs(seen(r.marks[2], 'Ben')!.eyes[0])).toBeLessThan(0.03);
    expect(was).toHaveLength(2);
  });

  it('is the first one of a shot without a camera', () => {
    const t = take();
    t.doc.transact(() => {
      const { camera } = t.shot();
      t.ok('desk.shot_update', { shot: 'Take', camera: null });
      t.doc.removeObjects([camera!]);
    });
    expect(t.shot().camera).toBeNull();
    expect(t.no('film.camera_mark', { shot: 'Take', framing: 'medium' })).toMatch(/has no camera yet/);
    const r = change(t, { from_view: VIEW });
    expect(r).toMatchObject({ mark: 1, marks: [{ leaves_s: 0, there_s: 0 }] });
    expectSame(pose(t, 0, 12), [asShown(t), asShown(t)]);
  });
});

describe('a camera that had no marks', () => {
  it('begins with the picture it stood at, and lets somebody walk out of it as before', () => {
    const t = take();
    t.ok('desk.actor_move', { actor: 'Ben', points: [[9, 0, 0]], frame_start: 30, frame_end: 150 });
    const was = pose(t, 0, 3, 6, 7);
    const r = change(t, { time: 10, lands: true, from_view: VIEW });
    expect(r.mark).toBe(2);
    expectSame(pose(t, 0, 3, 6, 7), was);
    expect(words(t)[0]).toMatchObject({ then: 'STAY', look: 'Anna' });
    expect(t.shot().move).toBeNull();
  });

  it('keeps both ends of its move, with the new picture on the way', () => {
    const t = take();
    t.ok('desk.camera_move', { shot: 'Take', move: 'push_in' });
    // (it sets off with the line)
    const was = pose(t, 0, 2.9, 12);
    expect(far(was[1].position, t.at(4.6).position)).toBeGreaterThan(0.5);
    t.reports.length = 0;
    const r = change(t, { time: 3.8, lands: true, from_view: VIEW });
    expect(r.marks.map((m) => [m.leaves_s, m.there_s])).toEqual([
      [0, 0],
      [3, 3.79],
      // (from there it is a longer way than it was)
      [3.79, expect.closeTo(7.8, 1)],
    ]);
    expect(r.mark).toBe(2);
    expectSame(pose(t, 0, 2.9, 3.8, 12), [...was.slice(0, 2), asShown(t), ...was.slice(2)]);
    expect(t.reports.join()).toMatch(/goes by marks now: from the picture it began with to the one it ended/);
  });

  it('goes on beside whom it followed', () => {
    const t = take();
    t.ok('desk.actor_move', { actor: 'Anna', points: [[0, 6, 0]], frame_start: 1, frame_end: 200 });
    t.ok('desk.shot_solve', { shots: ['Take'] });
    t.ok('desk.camera_move', { shot: 'Take', move: 'tracking_follow' });
    const [a, b] = pose(t, 1, 6);
    const went = far(a.position, b.position);
    expect(went).toBeGreaterThan(2);
    change(t, { time: 11, lands: true, from_view: VIEW });
    expect(words(t)[0]).toMatchObject({ then: 'FOLLOW', look: 'Anna' });
    expect(far(t.at(1).position, t.at(6).position)).toBeCloseTo(went, 0);
  });

  it('goes on beside them although somebody else stands in the middle of its picture', () => {
    const t = take();
    const anna = t.doc.listObjects().find((o) => o.name === 'Anna')!.id;
    t.ok('desk.actor_move', { actor: 'Anna', points: [[0, 6, 0]], frame_start: 1, frame_end: 200 });
    const view = { position: [2.5, -8, 1.5] as Vec3, target: [3.3, 0, 1.3] as Vec3, lens_mm: 35 };
    t.ok('film.camera', { shot: 'Take', at: view.position, look: view.target, lens_mm: 35 });
    setShots(
      t.doc,
      getShots(t.doc).map((s) => ({ ...s, subjects: [anna] })),
    );
    t.ok('desk.camera_move', { shot: 'Take', move: 'tracking_follow' });
    const went = far(t.at(1).position, t.at(6).position);
    expect(went).toBeGreaterThan(2);
    change(t, { time: 11, lands: true, from_view: VIEW });
    expect(words(t)[0]).toMatchObject({ then: 'FOLLOW', look: 'Anna' });
    expect(far(t.at(1).position, t.at(6).position)).toBeCloseTo(went, 0);
  });
});

describe('a mark changed by its number', () => {
  it('shows something else, and those after it go on from there where they say no other', () => {
    const t = take();
    t.marks(THREE);
    const first = t.at(0);
    const r = change(t, { mark: 2, framing: 'medium_close', side_deg: -40 });
    expect(r.mark).toBe(2);
    expectSame([t.at(0)], [first]);
    const { position } = t.at(5);
    expect(position[0]).toBeLessThan(0);
    // it turns to Ben from there
    expect(far(t.at(12).position, position)).toBeLessThan(0.02);
    expect(seen(r.marks[2], 'Ben')).toBeDefined();
    expect(words(t)[1]).toMatchObject({ framing: 'medium_close', side_deg: -40, on: 'You knew', from: 72 });
    // taken back: as far round her as the first
    change(t, { mark: 2, clear: ['side_deg'] });
    expect(words(t)[1].side_deg).toBeUndefined();
    expect(t.at(5).position[0]).toBeGreaterThan(0);
  });

  it('leaves the next one measured from whom it was, when it names nobody any more', () => {
    const t = take();
    t.marks([...THREE.slice(0, 2), { time: 8, side_deg: 60, travel: 2 }]);
    const was = pose(t, 5, 12);
    change(t, { mark: 1, from_view: VIEW });
    expectSame(pose(t, 0, 5, 12), [asShown(t), ...was]);
    expect(words(t).map((m) => m.who)).toEqual([undefined, 'Anna', undefined]);
  });

  it('goes closer to whom it looks at, from the side it stands on', () => {
    const t = take();
    t.marks([
      { at: VIEW.position, look: 'Ben', x: 0.3, y: 0.7, lens_mm: 32 },
      { time: 6, at: [0.5, -5, 1.6], look: 'Anna' },
    ]);
    const [was, later] = pose(t, 0, 11);
    const from = (v: Pose, [x, y]: readonly number[]): number =>
      (Math.atan2(v.position[1] - y, v.position[0] - x) * 180) / Math.PI;
    const ben = [4, 0];
    change(t, { mark: 1, framing: 'close_up' });
    const [one, two] = words(t);
    expect(one).toMatchObject({ who: 'Ben', framing: 'close_up', x: 0.3 });
    expect(one.at ?? one.look ?? one.y).toBeUndefined();
    const near = t.at(0);
    // (round their face, which is a little before where they stand)
    expect(Math.abs(from(near, ben) - from(was, ben))).toBeLessThan(3);
    expect(far(near.position, [4, 0, 1.3])).toBeLessThan(0.5 * far(was.position, [4, 0, 1.3]));
    expect(near.position[2]).toBeCloseTo(was.position[2], 1);
    // the one after it stands where it stood
    expect(two.from).toBe(144);
    expectSame([t.at(11)], [later], 0.05);
    // and round them as far off as it was
    change(t, { mark: 2, side_deg: 50 });
    expect(words(t)[1]).toMatchObject({ who: 'Anna', side_deg: 50 });
    const round = t.at(11);
    const away = (v: Pose): number => far(v.position, [0, 0, 1.3]);
    expect(Math.abs(away(round) - away(later))).toBeLessThan(0.15);
    expect(Math.abs(from(round, [0, 0]) + 40)).toBeLessThan(3);
    expect(warned(t)).toEqual([]);
    // a new one goes on from there too, and of a point in the room nobody can have a close-up
    change(t, { time: 9, framing: 'medium_close' });
    expect(words(t)[2]).toMatchObject({ framing: 'medium_close' });
    const point = take();
    point.marks([
      { at: VIEW.position, look: [2, 0, 1] },
      { time: 6, look: [3, 0, 1] },
    ]);
    expect(point.no('film.camera_mark', { shot: 'Take', mark: 1, framing: 'close_up' })).toMatch(
      /framing is measured from somebody: give who with it/,
    );
  });

  it('comes at another time, no farther than the marks beside it', () => {
    const t = take();
    t.marks(THREE);
    const was = pose(t, 0, 5, 12);
    change(t, { mark: 2, time: 2 });
    expect(words(t)[1]).toMatchObject({ from: 48, to: 96 });
    expect(words(t)[1].on).toBeUndefined();
    expectSame(pose(t, 0, 5, 12), was);
    change(t, { mark: 2, travel: 1 });
    expect(words(t)[1]).toMatchObject({ from: 48, to: 72 });
    change(t, { mark: 2, on: 'You knew', lands: true });
    expect(words(t)[1]).toMatchObject({ from: 48, to: 72, on: 'You knew', lands: true });
    const before = JSON.stringify(t.doc.toSnapshot());
    expect(t.no('film.camera_mark', { shot: 'Take', mark: 3, time: 1 })).toMatch(
      /Mark 3 would come at 1 s, before mark 2 \(2 s\)/,
    );
    expect(t.no('film.camera_mark', { shot: 'Take', mark: 2, time: 11 })).toMatch(
      /Mark 2 would come at 11 s, after mark 3/,
    );
    expect(JSON.stringify(t.doc.toSnapshot())).toBe(before);
  });

  it('is there when the shot ends, and the same one within a frame or two', () => {
    const t = take();
    t.marks(THREE);
    expect(change(t, { time: 11.2, side_deg: -90 }).marks.at(-1)).toMatchObject({
      leaves_s: 11.21,
      there_s: 12,
    });
    expect(change(t, { time: 11.25, side_deg: -60 })).toMatchObject({ mark: 4, marks: { length: 4 } });
    expect(words(t)[3]).toMatchObject({ from: 270, to: 288, side_deg: -60 });
    expect(change(t, { time: 0.05, from_view: VIEW }).mark).toBe(1);
  });

  it('lands when it says so, though the next one lands soon after', () => {
    const t = take();
    const marks = t.marks([
      THREE[0],
      { time: 4, lands: true, framing: 'close_up', travel: 2 },
      { time: 5, lands: true, look: 'Ben', travel: 2 },
    ]);
    expect(marks.map((m) => [m.leaves_s, m.there_s])).toEqual([
      [0, 0],
      [2, 4],
      [4, 5],
    ]);
  });
});

describe('marks round one person', () => {
  it('say what they did not need to say, when another comes between them', () => {
    const t = take();
    t.marks([
      { who: 'Ben', framing: 'medium' },
      { on: 'You knew', look: 'Anna' },
      { time: 8, who: 'Ben', framing: 'medium_close', travel: 2 },
    ]);
    const was = pose(t, 0, 7.9, 11);
    // from another side, higher and with him at the edge: none of that is meant for the next ones
    change(t, { time: 2, lands: true, who: 'Ben', framing: 'close_up', side_deg: -20, height: 2, x: 0.4 });
    expect(far(t.at(2).position, was[0].position)).toBeGreaterThan(0.5);
    expectSame(pose(t, 0, 7.9, 11), was);
    const [, , mine, last] = words(t);
    expect(mine).toMatchObject({ who: 'Ben', framing: 'medium', side_deg: 0, look: 'Anna' });
    // the last one goes on from there as before
    expect(last).toMatchObject({ who: 'Ben', framing: 'medium_close' });
    expect(last.side_deg).toBeUndefined();
  });

  it('frame them as their size asks, whoever the one before them looks at', () => {
    const t = take();
    t.marks([
      { who: 'Ben', framing: 'medium', side_deg: 40 },
      { time: 8, framing: 'extreme_close_up', travel: 2 },
    ]);
    const was = pose(t, 0, 11);
    for (const look of ['Anna', 'Ben']) {
      change(t, { time: 4, travel: 1.5, look });
      expectSame(pose(t, 0, 11), was, 0.01);
      change(t, { mark: 2, remove: true });
      expectSame(pose(t, 0, 11), was, 0.01);
    }
  });
});

describe('a mark taken out', () => {
  it('leaves the others as they were, and their ways the time they need', () => {
    const t = take();
    t.marks(THREE);
    const was = pose(t, 0, 12);
    const r = change(t, { mark: 2, remove: true });
    expect(r.mark).toBeNull();
    expect(r.marks).toHaveLength(2);
    expectSame(pose(t, 0, 12), was);
    // it rests at the first until the words of the next one
    expectSame([t.at(5)], was.slice(0, 1));
    expect(warned(t)).toEqual([]);
  });

  it('lets the shot begin with the next one', () => {
    const t = take();
    t.marks(THREE);
    const was = pose(t, 5, 12);
    change(t, { mark: 1, remove: true });
    expectSame(pose(t, 0, 5, 12), [was[0], ...was]);
    expect(words(t)[0]).toMatchObject({ from: 0, to: 0, who: 'Anna', framing: 'close_up', lens_mm: 40 });
    expect(words(t)[0].on).toBeUndefined();
    change(t, { mark: 1, remove: true });
    expectSame(pose(t, 0, 12), [was[1], was[1]]);
    expect(t.no('film.camera_mark', { shot: 'Take', mark: 1, remove: true })).toMatch(/has no other mark/);
  });

  it('keeps a place nobody can say in words when who it was measured from has walked on', () => {
    const t = take();
    t.ok('desk.actor_move', { actor: 'Anna', points: [[0, 5, 0]], frame_start: 130, frame_end: 200 });
    t.marks([
      { who: 'Anna', framing: 'medium', side_deg: 30, lens_mm: 40 },
      { time: 3, framing: 'close_up', travel: 2 },
      { time: 9, look: 'Ben', lens_mm: 60 },
    ]);
    const was = pose(t, 0, 12);
    change(t, { mark: 2, remove: true });
    expectSame(pose(t, 0, 12), was);
    expect(words(t)[1]).toMatchObject({ at: expect.any(Array), look: 'Ben', lens_mm: 60 });
  });

  it('keeps where the camera stands later when the shot begins with somebody who walks on', () => {
    const t = take();
    t.ok('desk.actor_move', { actor: 'Ben', points: [[5, 4, 0]], frame_start: 40, frame_end: 200 });
    t.marks([
      { who: 'Anna', framing: 'full' },
      { time: 5, who: 'Ben', framing: 'medium', side_deg: 80, travel: 2 },
      { time: 10, lens_mm: 28 },
    ]);
    const was = pose(t, 7, 12);
    change(t, { mark: 1, remove: true });
    // the shot begins before Ben as he stands then, and its last picture is where he was
    expect(words(t)[0]).toMatchObject({ from: 0, to: 0, who: 'Ben', framing: 'medium', side_deg: 80 });
    expect(far(t.at(0).position, was[0].position)).toBeGreaterThan(2);
    expectSame(pose(t, 12), was.slice(1));
  });
});

describe('a way cut short by the next mark', () => {
  it('no longer lands at its words', () => {
    const t = take();
    const marks = () => t.marks([THREE[0], { on: 'never said', lands: true, look: 'Ben', travel: 2 }]);
    marks();
    // put in while the camera is on its way there
    change(t, { time: 5.5, framing: 'close_up' });
    expect(words(t)[1]).toMatchObject({ to: 132, lands: true, look: 'Ben' });
    expect(words(t)[1].on).toBeUndefined();
    const was = pose(t, 5.5, 12);
    t.ok('film.camera', { shot: 'Take', marks: 'AGAIN' });
    expectSame(pose(t, 5.5, 12), was);
    // moved there
    marks();
    change(t, { time: 9, framing: 'close_up' });
    expect(words(t)[1]).toMatchObject({ to: 156, on: 'never said' });
    change(t, { mark: 3, time: 5.5 });
    expect(words(t)[1]).toMatchObject({ to: 132 });
    expect(words(t)[1].on).toBeUndefined();
  });
});

describe('a mark aboard', () => {
  it('goes along with the boat from where the view was when it was seen', () => {
    const y = yardFilm('EXT. RIVER - DAY\n\nANNA stands on the deck.\n\nThe water is calm.\n');
    const raft = y.box('Raft', [0, 0.4, 0.4], [4, 3, 0.2]);
    y.doc.setParent(y.mark('deck', [0.5, 0.2, 0.5]), raft, true);
    y.actor('Anna');
    y.ok('film.shots_from_script', { scene: '1' });
    const s = getShots(y.doc)[0];
    y.doc.setFCurve({
      ...createFCurve({ target_type: 'object', target_id: raft, path: 'location', index: 0 }),
      keyframes: [
        { frame: s.frame_start - 24, value: 3, interpolation: 'LINEAR' },
        { frame: s.frame_end, value: -3, interpolation: 'LINEAR' },
      ],
    });
    y.ok('film.stage', { scene: '1' });
    y.ok('film.camera', { shot: s.name, who: 'Anna', framing: 'medium' });
    const f = s.frame_start + Math.round((s.frame_end - s.frame_start) * 0.6);
    const goes = (at: number) => new DeskScene(y.doc).world(raft, at)[12];
    const view = { position: [goes(f) - 0.9, -0.9, 1.9] as Vec3, target: [goes(f) + 0.5, 0.2, 1.8] as Vec3 };
    y.ok('film.camera_mark', {
      shot: s.name,
      time: (f - s.frame_start) / 24,
      lands: true,
      from_view: { ...view, lens_mm: 35 },
    });
    const camera = (at: number) => new DeskScene(y.doc).camera(getShots(y.doc)[0].camera!, at)!;
    expect(far(camera(f).position, view.position)).toBeLessThan(0.02);
    // and on from there as the raft does
    const end = s.frame_end;
    expect(camera(end).position[0] - camera(f).position[0]).toBeCloseTo(goes(end) - goes(f), 1);
    const kept = y.doc.getShotFilm(s.id).camera_marks!;
    expect(kept.aboard).toBe(raft);
    // laid anew it is the same
    const was = camera(f);
    y.ok('film.camera', { shot: s.name, marks: 'AGAIN' });
    expect(far(camera(f).position, was.position)).toBeLessThan(0.01);
  });
});

describe('what a mark is asked for', () => {
  it('is refused before anything changes when it cannot be', () => {
    const t = take();
    const no = (p: object) => t.no('film.camera_mark', { shot: 'Take', ...p });
    expect(no({ mark: 1, remove: true })).toMatch(/has no marks/);
    t.marks(THREE);
    const before = JSON.stringify(t.doc.toSnapshot());
    expect(no({ mark: 4, framing: 'full' })).toMatch(/has no mark 4: there are 3/);
    expect(no({ framing: 'full' })).toMatch(/Say which mark/);
    expect(no({ remove: true })).toMatch(/by its number/);
    expect(no({ mark: 1, time: 2 })).toMatch(/first mark is where the shot begins: it has no time/);
    expect(no({ time: 2, on: 'never', from_view: VIEW })).toMatch(/time or on, not both/);
    expect(no({ time: 13, from_view: VIEW })).toMatch(/after the end of shot Take, which lasts 12 s/);
    expect(no({ on: 'the cellar', from_view: VIEW })).toMatch(/Nobody says or does 'the cellar'/);
    expect(no({ mark: 2, look: 'Ben', from_view: VIEW })).toMatch(/look: from_view says that already/);
    expect(no({ mark: 2, who: 'Ben', spot: 'gate' })).toMatch(/one place: who, spot or at/);
    expect(no({ mark: 2, look: 'Karl' })).toMatch(/Karl/);
    expect(JSON.stringify(t.doc.toSnapshot())).toBe(before);
    t.ok('film.approve', { shots: ['Take'], by: 'Ada' });
    expect(no({ mark: 2, framing: 'full' })).toMatch(/Ada/);
  });

  it('tells of each mark what it says, and what holds there', () => {
    const t = take();
    t.marks([...THREE, { time: 11, focus: 'Anna' }]);
    const film = filmTimeline(t.doc).shots.find((s) => s.shot.name === 'Take')!;
    const rows = cameraMarkRows(t.doc, film);
    expect(rows.map((r) => [r.mark, r.leaves_s])).toEqual([
      [1, 0],
      [2, 3],
      [3, expect.closeTo(6.6, 0)],
      [4, 11],
    ]);
    expect(rows[1].own).toMatchObject({ framing: 'close_up', on: 'You knew' });
    expect(rows[1].own.who).toBeUndefined();
    expect(rows[2].all).toMatchObject({ who: 'Anna', framing: 'close_up', look: 'Ben', lens_mm: 40 });
    expect(rows[3].all.focus).toBe('Anna');
  });
});
