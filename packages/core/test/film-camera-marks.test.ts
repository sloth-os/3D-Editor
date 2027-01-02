import { describe, expect, it } from 'vitest';
import { DeskScene, FrameState, getShots, projectPoint, type ShotData, type Vec3 } from '../src';
import { cameraMark, marksStand } from '../src/film/camera-mark';
import { between, followed, passing, wayKeys } from '../src/film/camera-way';
import { evaluateFCurve } from '../src/anim/fcurve';
import { createFCurve } from '../src/anim/fcurve';
import type { FilmFinding } from '../src/film/checks';
import type { MarkShown } from '../src/film/camera-marks';
import { far, FPS, seen, take, type Take } from './film-take-fixture';

/*
 * Several pictures in one shot (film.camera {marks}): when the camera sets off for them, what it shows there and on
 * the way, and what becomes of them when the film changes.
 */

describe('the way of a camera', () => {
  it('rests at both ends, and goes through a mark it does not stop at', () => {
    const rest = { values: [null, 0, 10, null], frames: [1, 20, 1] } as const;
    const speed = (v: Parameters<typeof between>[0], t: number) => between(v, t + 0.01) - between(v, t);
    expect(between(rest, 0)).toBe(0);
    expect(between(rest, 20)).toBe(10);
    expect(speed(rest, 0)).toBeLessThan(0.0001);
    expect(speed(rest, 10)).toBeGreaterThan(0.005);
    expect(speed(rest, 19.98)).toBeLessThan(0.0001);
    // on to another one: it is as fast there when it comes as when it leaves
    const comes = { values: [null, 0, 10, 30], frames: [1, 20, 20] } as const;
    const leaves = { values: [0, 10, 30, null], frames: [20, 20, 1] } as const;
    expect(speed(comes, 19.98)).toBeCloseTo(speed(leaves, 0), 3);
    // one it comes back from is not passed
    const back = { values: [null, 0, 10, 2], frames: [1, 20, 4] } as const;
    expect(Math.max(...Array.from({ length: 21 }, (_, t) => between(back, t)))).toBe(10);
  });

  it('goes through a place in the room as something with weight does', () => {
    const on = passing([1, 0, 0], 10, [1, 0, 0], 20);
    expect(on).toEqual([1, 0, 0]);
    expect(passing([1, 0, 0], 10, [-1, 0, 0], 10)).toEqual([0, 0, 0].map(() => expect.closeTo(0, 9)));
    const corner = passing([1, 0, 0], 10, [0, 1, 0], 10);
    expect(corner[0]).toBeCloseTo(corner[1], 9);
    expect(Math.hypot(...corner)).toBeCloseTo(Math.SQRT2 / 4, 6);
    // it does not rush into a slow way
    expect(passing([1, 0, 0], 10, [0.1, 0, 0], 10)[0]).toBeCloseTo(0.3, 6);
  });

  it('follows a walk evenly and lets a small stir be', () => {
    const walk = followed((f) => [f / 10, 0, 1 + 0.02 * Math.sin(f)], 0, 100, { stirs: 0.06, sigma: 8 })!;
    const up = Array.from({ length: 81 }, (_, f) => walk.at(10 + f)[2]);
    expect(Math.max(...up) - Math.min(...up)).toBeLessThan(0.01);
    expect(walk.at(50)[0]).toBeCloseTo(5, 0);
    const stands = followed((f) => [0.05 * Math.sin(f / 9), 0, 1], 0, 100, { stirs: 0.06, sigma: 8 })!;
    expect(stands.at(90)).toEqual(stands.at(10));
    expect(followed(() => null, 0, 10, { stirs: 0, sigma: 1 })).toBeNull();
  });

  it('is shown by few keys, as near as it is asked', () => {
    const rows = Array.from({ length: 121 }, (_, f) => [
      f < 30 ? 0 : f > 90 ? 6 : 6 * (3 * ((f - 30) / 60) ** 2 - 2 * ((f - 30) / 60) ** 3),
      7,
    ]);
    const [x, y] = wayKeys(rows, 1, [30, 90], (_i, d) => Math.abs(d[0]) / 0.001);
    expect(y).toBe(7);
    if (typeof x === 'number') throw new Error('it moves');
    expect(x.map((k) => k.frame)).toEqual([1, 31, 91, 121]);
    const curve = {
      ...createFCurve({ target_type: 'object', target_id: 'a', path: 'location', index: 0 }),
      keyframes: x,
    };
    rows.forEach(([v], f) => expect(evaluateFCurve(curve, 1 + f)).toBeCloseTo(v, 2));
  });
});

describe('film.camera marks', () => {
  it('holds, pushes in on a word, and turns to the other where it stands', () => {
    const t = take();
    const [first, close, ben] = t.marks([
      { who: 'Anna', framing: 'medium', side_deg: 30, lens_mm: 40 },
      { on: 'You knew', framing: 'close_up', travel: 2 },
      { on: 'never said', look: 'Ben' },
    ]);
    expect(first).toMatchObject({ mark: 1, leaves_s: 0, there_s: 0 });
    expect(close).toMatchObject({ leaves_s: 3, there_s: 5, on: 'You knew' });
    // the word stands in the second half of his line
    expect(ben.leaves_s).toBeGreaterThan(6);
    expect(ben.leaves_s).toBeLessThan(7.2);
    expect(seen(first, 'Anna')!.size).toBeLessThan(1.6);
    expect(seen(close, 'Anna')!.size).toBeGreaterThan(3);
    expect(Math.abs(seen(ben, 'Ben')!.eyes![0])).toBeLessThan(0.02);
    expect(seen(ben, 'Anna')).toBeUndefined();

    // it waits for the word, goes closer on the same side, and stays there when it turns
    expect(far(t.at(0).position, t.at(3).position)).toBeLessThan(0.001);
    expect(far(t.at(3).position, t.at(5).position)).toBeGreaterThan(0.5);
    expect(far(t.at(5).position, t.at(12).position)).toBeLessThan(0.001);
    const side = (p: Readonly<Vec3>) => (Math.atan2(p[0], -p[1]) * 180) / Math.PI;
    // (measured from where her feet are, a little behind her breast)
    for (const s of [0, 4, 5]) expect(Math.abs(side(t.at(s).position) - 30)).toBeLessThan(4);
    expect(t.at(11).lens).toBeCloseTo(40, 3);
    expect(t.reports.filter((r) => /WARNING|ERROR/.test(r))).toEqual([]);
  });

  it('keeps whom it looks at where they are in the picture all the way', () => {
    const t = take();
    t.marks([
      { who: 'Anna', framing: 'full', side_deg: 35, look: 'Anna', x: 0.4, y: 0.3, lens_mm: 35 },
      { time: 2, framing: 'close_up', side_deg: -20, lens_mm: 65, travel: 4 },
    ]);
    const { eyes } = new DeskScene(t.doc).subject(t.id('Anna'), 1)!;
    for (const s of [0, 2.5, 3, 4, 5, 6, 9]) {
      const { x, y } = projectPoint(t.at(s), eyes);
      expect(x).toBeCloseTo(0.4, 1.5);
      expect(y).toBeCloseTo(0.3, 1.5);
    }
  });

  it('comes back to whom it is put before when it is told to look at them, framed as it is asked', () => {
    const t = take();
    const [whole, , elsewhere, back] = t.marks([
      { who: 'Ben', framing: 'full', side_deg: 20, lens_mm: 35 },
      { time: 2, look: 'Anna' },
      // (the look at the mark before stays, as everything it does not say)
      { time: 4, framing: 'medium' },
      { time: 7, framing: 'full', look: 'Ben' },
    ]);
    expect(seen(elsewhere, 'Anna')).toBeDefined();
    expect(seen(elsewhere, 'Ben')).toBeUndefined();
    expect(seen(back, 'Ben')!.size).toBeCloseTo(seen(whole, 'Ben')!.size, 2);
    expect(back.at).toEqual(whole.at);
    expect(far(t.at(11).forward, t.at(0).forward)).toBeLessThan(0.001);
    // one picture, too
    const one = (more: object) =>
      t.ok('film.camera', { shot: 'Take', who: 'Ben', framing: 'full', side_deg: 20, ...more }).looks;
    expect(one({ look: 'Ben' })).toEqual(one({}));
    expect(one({ look: 'Anna' })).not.toEqual(one({}));
  });

  it('goes round somebody, and straight when it is told to or when something stands there', () => {
    const near = (t: Take): number =>
      Math.min(
        ...Array.from({ length: 41 }, (_, i) => {
          const { position: p } = t.at(1 + i / 10);
          return Math.hypot(p[0], p[1]);
        }),
      );
    const marks = (path?: string) => [
      { who: 'Anna', framing: 'medium', side_deg: 60 },
      { time: 1, side_deg: -60, travel: 4, ...(path ? { path } : {}) },
    ];
    const round = take();
    const [, two] = round.marks(marks());
    const away = Math.hypot(round.at(0).position[0], round.at(0).position[1]);
    expect(two.path).toBe('ARC');
    expect(near(round)).toBeGreaterThan(away * 0.97);
    const straight = take();
    expect(straight.marks(marks('STRAIGHT'))[1].path).toBe('STRAIGHT');
    expect(near(straight)).toBeLessThan(away * 0.6);
    // a post where the arc goes: straight on, before it
    const blocked = take();
    blocked.box('Post', [0, -away, 1], [0.4, 0.4, 2.4]);
    expect(blocked.marks(marks())[1].path).toBe('STRAIGHT');
    expect(blocked.reports.filter((r) => /goes through/.test(r))).toEqual([]);
    const anyhow = take();
    anyhow.box('Post', [0, -away, 1], [0.4, 0.4, 2.4]);
    anyhow.marks(marks('ARC'));
    expect(anyhow.reports.join()).toMatch(/on its way to mark 2 the camera goes through 'Post'/);
  });

  it('lands at a moment, and goes on through marks that call before it is there', () => {
    const t = take();
    const [, lands, next, last] = t.marks([
      { who: 'Anna', framing: 'full' },
      { time: 4, lands: true, framing: 'medium', travel: 2 },
      { time: 5, framing: 'close_up', travel: 3 },
      { time: 6, side_deg: 50, travel: 2 },
    ]);
    expect(lands).toMatchObject({ leaves_s: 2, there_s: 4 });
    expect(next).toMatchObject({ leaves_s: 5, there_s: 6 });
    expect(last).toMatchObject({ leaves_s: 6, there_s: 8 });
    const speed = (s: number) => far(t.at(s).position, t.at(s + 1 / FPS).position) * FPS;
    // it stands at the mark that waits, and moves through the one that does not
    expect(speed(4.4)).toBeLessThan(0.001);
    expect(speed(6)).toBeGreaterThan(0.2);
    expect(speed(9)).toBeLessThan(0.001);
  });

  it('shares the time between two that have too little', () => {
    const t = take();
    const marks = t.marks([
      { who: 'Anna', framing: 'full' },
      { time: 3, framing: 'medium', travel: 2 },
      { time: 5, lands: true, look: 'Ben', travel: 3 },
    ]);
    expect(marks.slice(1).map((m) => [m.leaves_s, m.there_s])).toEqual([
      [3, 3.79],
      [3.79, 5],
    ]);
    // as little as it is, laid again it is the same
    t.marks([
      { who: 'Anna', framing: 'full' },
      { time: 3, framing: 'medium' },
      { time: 3.04, framing: 'close_up' },
      { time: 4, lands: true, look: 'Ben' },
    ]);
    const was = t.kept().marks.map((m) => [m.from, m.to]);
    expect(was[1]).toEqual([72, 73]);
    t.ok('film.camera', { shot: 'Take', marks: 'AGAIN' });
    expect(t.kept().marks.map((m) => [m.from, m.to])).toEqual(was);
  });

  it('spreads marks without a time, and rests at both ends', () => {
    const t = take();
    const marks = t.marks([{ who: 'Anna', framing: 'full' }, { framing: 'medium' }, { framing: 'close_up' }]);
    expect(marks.map((m) => [m.leaves_s, m.there_s])).toEqual([
      [0, 0],
      [0.5, 6],
      [6, 11.5],
    ]);
    const short = take(2);
    expect(short.marks([{ who: 'Anna', framing: 'full' }, { framing: 'medium' }])[1]).toMatchObject({
      leaves_s: 0,
      there_s: 2,
    });
  });

  it('pulls the focus from one to the other, and follows the eyes', () => {
    const t = take();
    t.marks(
      [
        { at: [-1, -2, 1.5], look: 'Anna', lens_mm: 50, focus: 'Anna' },
        { time: 3, focus: 'Ben', travel: 1 },
        { time: 7, look: 'Ben' },
        { time: 9, look: 'Anna' },
      ],
      { f_stop: 2 },
    );
    const data = t.doc.getCamera(t.doc.getObject(t.shot().camera!)!.data!)!;
    expect(data).toMatchObject({ dof_use: true, dof_aperture_fstop: 2, dof_focus_object: null });
    const curve = t.doc.listFCurves(data.id).find((c) => c.path === 'dof_focus_distance')!;
    const sharp = (s: number) => evaluateFCurve(curve, 1 + s * FPS)!;
    const scene = new DeskScene(t.doc);
    const deep = (who: string, s: number) => {
      const v = t.at(s);
      const eyes = scene.subject(t.id(who), 1)!.eyes;
      return projectPoint(v, eyes).depth;
    };
    expect(sharp(1)).toBeCloseTo(deep('Anna', 1), 1);
    expect(sharp(5)).toBeCloseTo(deep('Ben', 5), 1);
    expect(sharp(8.9)).toBeCloseTo(deep('Ben', 8.9), 1);
    // whom a later mark looks at gets the focus with it
    expect(sharp(12)).toBeCloseTo(deep('Anna', 12), 1);
    // only the focus went
    expect(far(t.at(2).forward, t.at(5).forward)).toBeLessThan(0.001);
  });

  it('turns with somebody who walks, goes along beside them, or lets them go', () => {
    const walked = (then?: string) => {
      const t = take();
      t.ok('desk.actor_move', { actor: 'Anna', points: [[0, 3, 0]], frame_start: 120, frame_end: 240 });
      const marks = t.marks([
        { at: [-4, 0, 1.5], look: 'Anna', lens_mm: 35, then: 'STAY' },
        { time: 2, lens_mm: 40, ...(then ? { then } : {}), look: 'Anna' },
      ]);
      const end = new DeskScene(t.doc).subject(t.id('Anna'), 260)!.chest;
      return { t, marks, x: projectPoint(t.at(11), end).x, went: far(t.at(4).position, t.at(11).position) };
    };
    const turn = walked();
    expect(turn.went).toBeLessThan(0.001);
    expect(Math.abs(turn.x)).toBeLessThan(0.05);
    const along = walked('FOLLOW');
    expect(Math.abs(along.went - 3)).toBeLessThan(0.1);
    expect(Math.abs(along.x)).toBeLessThan(0.05);
    const stays = walked('STAY');
    expect(stays.went).toBeLessThan(0.001);
    expect(Math.abs(stays.x)).toBeGreaterThan(0.4);
  });

  it('breathes in the hand, and keeps who is in it', () => {
    const t = take();
    t.marks(
      [
        { who: 'Anna', framing: 'medium' },
        { time: 4, look: 'Ben' },
      ],
      { move: 'handheld' },
    );
    expect(t.shot()).toMatchObject({ move: 'handheld', framing: 'medium' });
    expect(t.shot().subjects).toEqual([t.id('Anna'), t.id('Ben')]);
    expect(far(t.at(1).position, t.at(2).position)).toBeGreaterThan(0.0005);
    expect(far(t.at(1).position, t.at(2).position)).toBeLessThan(0.1);
    expect(t.kept().handheld).toBe(1);
  });

  it('says what it cannot do, before it changes anything', () => {
    const t = take();
    const before = JSON.stringify(t.doc.toSnapshot());
    const no = (marks: object[], more: object = {}) => t.no('film.camera', { shot: 'Take', marks, ...more });
    const two = { who: 'Anna', framing: 'full' };
    expect(no([two, { on: 'The cellar', framing: 'medium' }])).toMatch(
      /nobody says or does 'The cellar' in shot Take; there is “You knew\?”, .*“Ben lays a key on the bench\.”/,
    );
    expect(no([two, { time: 5, framing: 'medium' }, { time: 3, framing: 'close_up' }])).toMatch(
      /Mark 3 comes at 3 s, not after the mark before it \(5 s\)/,
    );
    expect(no([two, { time: 20, framing: 'medium' }])).toMatch(
      /after the end of shot Take, which lasts 12 s/,
    );
    expect(no([two, { time: 2, on: 'You knew' }])).toMatch(/time or on, not both/);
    expect(no([{ ...two, time: 1 }, { framing: 'medium' }])).toMatch(/first mark is where the shot begins/);
    expect(no([{ at: [0, -4, 1] }, { framing: 'close_up' }])).toMatch(/framing is measured from somebody/);
    expect(no([two, { lands: true, framing: 'medium' }])).toMatch(/give time or on with it/);
    expect(no([two, { at: [3, -4, 1], look: [3, 0, 1], then: 'FOLLOW' }])).toMatch(
      /by somebody or something/,
    );
    expect(no([two, { at: [3, -4, 1], look: 'Ben', path: 'ARC' }])).toMatch(/they are on different ones/);
    expect(no([two, { look: 'Karl' }])).toMatch(/Karl/);
    expect(no([two, { framing: 'medium' }], { lens_mm: 50 })).toMatch(/lens_mm: with marks this belongs/);
    expect(no([two, { framing: 'medium' }], { move: 'push_in' })).toMatch(/the marks are the move/);
    expect(t.no('film.camera', { shot: 'Take', marks: 'AGAIN' })).toMatch(/has no marks/);
    expect(JSON.stringify(t.doc.toSnapshot())).toBe(before);
  });
});

describe('marks when the film changes', () => {
  const three = [
    { who: 'Anna', framing: 'medium', side_deg: 30, lens_mm: 40 },
    { on: 'You knew', framing: 'close_up', travel: 2 },
    { on: 'never said', look: 'Ben' },
  ];
  const outdated = (t: Take): FilmFinding[] =>
    (t.ok('film.check', {}).findings as FilmFinding[]).filter((f) => f.code === 'marks_outdated');

  it('are kept with the shot, and laid anew when somebody stands elsewhere', () => {
    const t = take();
    t.marks(three);
    expect(t.kept().marks.map((m) => [m.from, m.to])).toEqual([
      [0, 0],
      [72, 120],
      [t.kept().marks[2].from, t.kept().marks[2].to],
    ]);
    expect(marksStand(t.doc, t.shot())).toBe(true);
    expect(outdated(t)).toEqual([]);

    t.ok('film.stage', {
      scene: '1',
      places: [
        { who: 'Anna', at: [0, 1.5, 0], facing: 0 },
        { who: 'Ben', at: [4, 0, 0], facing: 0 },
      ],
    });
    const [found] = outdated(t);
    expect(found).toMatchObject({ severity: 'warning', shot: t.shot().id });
    expect(found.message).toMatch(/Anna is elsewhere now at mark 1/);
    t.ok(found.call!.operator, found.call!.params);
    expect(outdated(t)).toEqual([]);
    const anna = new DeskScene(t.doc).subject(t.id('Anna'), 1)!;
    expect(Math.abs(projectPoint(t.at(5), anna.chest).x)).toBeLessThan(0.1);
  });

  it('go by the words when these come later, and say so when they are gone', () => {
    const t = take();
    t.marks(three);
    const { plan } = t.doc.getShotFilm(t.shot().id);
    const later = (text: string) => ({
      ...plan!,
      lines: plan!.lines.map((l, i) => (i ? l : { ...l, text, frame: l.frame + 24 })),
    });
    t.doc.updateShotFilm(t.shot().id, { plan: later('You knew?') });
    expect(outdated(t)[0].message).toMatch(/'You knew' comes later now \(mark 2\)/);
    const marks = t.ok('film.camera', { shot: 'Take', marks: 'AGAIN' }).marks as MarkShown[];
    expect(marks[1]).toMatchObject({ leaves_s: 4, there_s: 6 });
    expect(outdated(t)).toEqual([]);
    t.doc.updateShotFilm(t.shot().id, { plan: later('You did not') });
    const [gone] = outdated(t);
    expect(gone.message).toMatch(/nobody says or does 'You knew' any more/);
    expect(gone.call).toBeUndefined();
  });

  it('are judged mark by mark: who is out of one picture is seen in the next', () => {
    const t = take();
    const out = (): string[] =>
      (t.ok('film.check', {}).findings as FilmFinding[])
        .filter((f) => f.code === 'subject_out_of_frame' || f.code === 'subject_blocked')
        .map((f) => f.message);
    t.marks([
      { who: 'Anna', framing: 'close_up', side_deg: 20 },
      { time: 5, look: 'Ben', framing: 'close_up' },
    ]);
    expect(t.shot().subjects).toEqual([t.id('Anna'), t.id('Ben')]);
    expect(out()).toEqual([]);
    // he goes away while the camera rests on where he was
    t.marks([
      { who: 'Anna', framing: 'close_up', side_deg: 20 },
      { time: 2, look: 'Ben', framing: 'close_up', then: 'STAY' },
    ]);
    t.ok('anim.keyframes_insert_many', {
      ...{ target_type: 'object', target: t.id('Ben'), path: 'location', index: 1 },
      ...{ frames: [150, 180], values: [0, 9], replace: true },
    });
    expect(out()).toEqual([
      expect.stringMatching(/Ben is not seen at mark 2 of shot Take \(\S+ s to 12\.0 s into it\)/),
    ]);
  });

  it('leave a camera alone that somebody has changed by hand', () => {
    const t = take();
    t.marks(three);
    const camera = t.shot().camera!;
    t.ok('anim.keyframes_insert_many', {
      target_type: 'object',
      target: camera,
      path: 'location',
      index: 2,
      frames: [1, 200],
      values: [1, 2],
      replace: true,
    });
    const mark = cameraMark(t.doc, camera);
    t.ok('film.stage', {
      scene: '1',
      places: [
        { who: 'Anna', at: [0, 1.5, 0], facing: 0 },
        { who: 'Ben', at: [4, 0, 0], facing: 0 },
      ],
    });
    expect(outdated(t)).toEqual([]);
    t.ok('film.perform', { scene: '1' });
    expect(cameraMark(t.doc, camera)).toBe(mark);
    // and they come back when they are asked for
    t.ok('film.camera', { shot: 'Take', marks: 'AGAIN' });
    expect(marksStand(t.doc, t.shot())).toBe(true);
  });

  it('go along with trims, splits and time put into the shot', () => {
    const t = take();
    t.marks(three);
    const [, { from, to }] = t.kept().marks;
    const where = t.at(4.5).position;
    t.ok('film.trim', { shot: 'Take', start_by: 24 });
    expect(t.kept().marks[1]).toMatchObject({ from: from - 24, to: to - 24 });
    expect(far(t.at(3.5).position, where)).toBeLessThan(0.001);
    expect(marksStand(t.doc, t.shot())).toBe(true);
    expect(outdated(t)).toEqual([]);

    // a second more where it holds: what comes after it comes a second later
    t.ok('film.shot_time', { shot: 'Take', by: 1, at: 0.5 });
    expect(t.kept().marks[1]).toMatchObject({ from, to });
    expect(far(t.at(4.5).position, where)).toBeLessThan(0.01);
    expect(marksStand(t.doc, t.shot())).toBe(true);

    t.ok('film.shot_split', { frame: 100, name: 'Rest' });
    const rest = getShots(t.doc).find((s) => s.name === 'Rest')!;
    const second = t.doc.getShotFilm(rest.id).camera_marks!;
    expect(second.marks[1]).toMatchObject({ from: from - 100, to: to - 100 });
    expect(marksStand(t.doc, rest)).toBe(true);
    expect(outdated(t)).toEqual([]);
  });

  it('keep their pace when the range of the shot is set, as its keys do', () => {
    const t = take();
    t.marks(three);
    const where = t.at(4.5).position;
    const s = t.shot();
    t.ok('desk.shot_update', { shot: 'Take', frame_end: s.frame_start + 24 * FPS });
    expect(t.kept().marks[1]).toMatchObject({ from: 144, to: 240 });
    expect(far(t.at(9).position, where)).toBeLessThan(0.002);
    expect(marksStand(t.doc, t.shot())).toBe(true);
  });

  it('give way to one place, and keep a new stop', () => {
    const t = take();
    t.marks([{ ...three[0], focus: 'Anna' }, three[1], three[2]]);
    t.ok('film.camera', { shot: 'Take', f_stop: 4 });
    expect(marksStand(t.doc, t.shot())).toBe(true);
    expect(t.no('film.camera', { shot: 'Take', lens_mm: 85 })).toMatch(/goes through 3 marks/);
    t.ok('film.camera', { shot: 'Take', who: 'Ben', framing: 'medium' });
    expect(t.doc.getShotFilm(t.shot().id).camera_marks ?? null).toBeNull();
  });

  it('are laid anew when the scene is acted again', () => {
    const t = take();
    t.ok('film.perform', { scene: '1' });
    t.marks(three);
    const made = t.kept().made;
    t.ok('film.stage', {
      scene: '1',
      places: [
        { who: 'Anna', at: [0, 2, 0], facing: 0 },
        { who: 'Ben', at: [4, 0, 0], facing: 0 },
      ],
    });
    const r = t.ok('film.perform', { scene: '1', replace: true });
    expect(r.scenes[0].cameras_placed).toEqual(['Take']);
    expect(t.kept().made).not.toBe(made);
    expect(outdated(t)).toEqual([]);
  });
});

/** What the film check says of the camera of any shot, in the order of the film. */
const told = (t: Take): string[] =>
  (t.ok('film.check', {}).findings as FilmFinding[])
    .filter((f) => /^(subject|occluded|marks|camera)_/.test(f.code))
    .map((f) => f.message);
const warned = (t: Take): string[] =>
  t.reports
    .splice(0)
    .filter((r) => r.startsWith('WARNING'))
    .map((r) => r.replace(/^WARNING: Shot [^:]+: /, ''));

describe('the marks that are seen in a part of a shot', () => {
  const ways = [
    { who: 'Anna', framing: 'close_up' },
    { time: 2, who: 'Ben', framing: 'close_up', travel: 2 },
    { time: 9, framing: 'full' },
  ];
  const named = (t: Take, name: string): ShotData => getShots(t.doc).find((s) => s.name === name)!;
  const views = (t: Take, name: string) => {
    const s = named(t, name);
    const scene = new DeskScene(t.doc);
    return Array.from({ length: s.frame_end - s.frame_start + 1 }, (_, i) =>
      scene.camera(s.camera!, s.frame_start + i)!,
    );
  };
  const apart = (a: ReturnType<typeof views>, b: ReturnType<typeof views>): number => {
    expect(a).toHaveLength(b.length);
    return Math.max(
      ...a.map((v, i) => Math.max(far(v.position, b[i].position), far(v.forward, b[i].forward))),
    );
  };

  it('are judged, numbered and changed as each half of it shows them', () => {
    const t = take();
    t.marks(ways);
    expect(told(t)).toEqual([]);
    t.ok('film.shot_split', { frame: 6 * FPS, name: 'Rest' });
    // (Anna is in one half, Ben in the other)
    expect(told(t)).toEqual([]);
    const was = { take: views(t, 'Take'), rest: views(t, 'Rest') };

    // the second half begins at Ben, and that is its first mark
    const changed = t.ok('film.camera_mark', { shot: 'Rest', mark: 2, framing: 'medium' });
    const rows = changed.marks as MarkShown[];
    expect(rows.map((m) => m.mark)).toEqual([1, 2]);
    expect(rows.map((m) => m.leaves_s)).toEqual([0, 3]);
    expect(seen(rows[0], 'Ben')!.size).toBeGreaterThan(2);
    const now = views(t, 'Rest');
    expect(apart(was.rest.slice(0, 2 * FPS), now.slice(0, 2 * FPS))).toBeLessThan(0.002);
    expect(far(was.rest.at(-1)!.position, now.at(-1)!.position)).toBeGreaterThan(0.5);
    // the other half keeps its own, though both looked through one camera
    expect(apart(was.take, views(t, 'Take'))).toBe(0);
    expect(t.no('film.camera_mark', { shot: 'Take', mark: 3, framing: 'medium' })).toMatch(
      /shot Take has no mark 3/,
    );
    expect(told(t)).toEqual([]);

    t.ok('film.camera_mark', { shot: 'Rest', mark: 1, framing: 'full', side_deg: 60 });
    expect(far(views(t, 'Rest')[0].position, now[0].position)).toBeGreaterThan(0.5);
  });

  it('are named by these numbers when somebody stands elsewhere, the one it begins at too', () => {
    const t = take();
    t.marks([...ways, { time: 9.5, who: 'Anna', framing: 'full' }]);
    t.ok('film.shot_split', { frame: 6 * FPS, name: 'Rest' });
    t.ok('film.stage', {
      scene: '1',
      places: [
        { who: 'Anna', at: [0, 0, 0], facing: 0 },
        { who: 'Ben', at: [4, 1.5, 0], facing: 0 },
      ],
    });
    const old = () => told(t).filter((m) => /before something changed/.test(m));
    expect(old().map((m) => m.replace(/^.*changed: /, ''))).toEqual([
      'Ben is elsewhere now at mark 2',
      'Ben is elsewhere now at mark 1',
    ]);
    for (const shot of ['Take', 'Rest']) t.ok('film.camera', { shot, marks: 'AGAIN' });
    expect(told(t)).toEqual([]);
  });

  it('come back with a trim that lets go of what it had cut off', () => {
    const t = take();
    t.marks(ways);
    const was = views(t, 'Take');
    t.ok('film.trim', { shot: 'Take', start_by: 6 * FPS });
    expect(told(t)).toEqual([]);
    expect(apart(was.slice(6 * FPS), views(t, 'Take'))).toBeLessThan(0.002);
    t.ok('film.trim', { shot: 'Take', start_by: -6 * FPS });
    expect(t.kept().marks.map((m) => m.to)).toEqual([0, 96, t.kept().marks[2].to]);
    expect(apart(was, views(t, 'Take'))).toBeLessThan(0.002);
    t.ok('film.trim', { shot: 'Take', end_by: -11 * FPS });
    expect(told(t)).toEqual([]);
  });
});

describe('what a camera comes past', () => {
  it('is told when it goes through a wall, however thin it is and however fast it goes', () => {
    for (const [thick, travel] of [
      [0.2, 1.2],
      [0.06, 0.8],
      [0.04, 0.6],
    ]) {
      const t = take();
      t.box('Wall', [2, 0, 1.5], [thick, 12, 3]);
      t.reports.length = 0;
      const beside = { framing: 'medium', side_deg: 0 };
      t.marks([
        { who: 'Anna', ...beside },
        { time: 2, who: 'Ben', ...beside, travel },
      ]);
      expect(warned(t).join()).toMatch(
        /on its way to mark 2 the camera goes through 'Wall' \(scene frame \d+\)/,
      );
    }
  });

  it('is told when somebody walks through it, or when it goes along through somebody or something', () => {
    const t = take();
    const places = [
      { who: 'Anna', at: [-3, 0, 0], facing: 90 },
      { who: 'Ben', at: [4, -2.24, 0], facing: 0 },
    ];
    t.ok('film.stage', { scene: '1', places });
    t.ok('desk.actor_move', { actor: 'Anna', points: [[3, 0, 0]], frame_start: 48, frame_end: 168 });
    t.reports.length = 0;
    t.marks([
      { at: [0, -0.3, 1.5], look: 'Anna', then: 'TURN' },
      { time: 10, lens_mm: 50 },
    ]);
    const [through, turns] = warned(t);
    expect(through).toMatch(/^Anna goes through the camera while it is at mark 1 \(scene frame 1\d\d\)$/);
    // she passes so close that it whirls round after her
    expect(turns).toMatch(
      /^at mark 1 it turns by \d{3}° a second \(scene frame 1\d\d\): .* stand farther off$/,
    );

    const w = take();
    w.ok('film.stage', { scene: '1', places: [{ who: 'Anna', at: [0, 0, 0], facing: 0 }, places[1]] });
    w.ok('desk.actor_move', { actor: 'Anna', points: [[8, 0, 0]], frame_start: 60, frame_end: 200 });
    w.box('Post', [6, -2.24, 1.5], [0.3, 0.3, 3]);
    w.reports.length = 0;
    w.marks([
      { at: [0, -2.24, 1.5], look: 'Anna', then: 'FOLLOW' },
      { time: 10, lens_mm: 60 },
    ]);
    expect(warned(w)).toEqual([
      expect.stringMatching(/^at mark 1 the camera goes through Ben \(/),
      expect.stringMatching(/^at mark 1 the camera goes through 'Post' \(/),
    ]);
  });

  it('is no word about where it stays clear of everybody', () => {
    const t = take();
    t.box('Wall', [2, 3, 1.5], [0.1, 2, 3]);
    t.reports.length = 0;
    t.marks([
      { who: 'Anna', framing: 'medium' },
      { time: 3, who: 'Ben', framing: 'medium', travel: 4 },
    ]);
    expect(warned(t)).toEqual([]);
  });
});

describe('the focus of a camera with marks', () => {
  const sharpAt = (t: Take, seconds: number): number => {
    const s = t.shot();
    const frame = s.frame_start + Math.round(seconds * FPS);
    return new FrameState(t.doc, frame).get<{ dof_focus_distance: number }>(
      'camera',
      t.doc.getObject(s.camera!)!.data!,
    )!.dof_focus_distance;
  };
  const deep = (t: Take, who: string, seconds: number): number => {
    const s = t.shot();
    const p = new DeskScene(t.doc).subject(t.id(who), s.frame_start + Math.round(seconds * FPS))!;
    return projectPoint(t.at(seconds), p.eyes).depth;
  };

  it('goes evenly from one to the other while it turns away from the first', () => {
    const t = take();
    t.marks([
      { who: 'Anna', framing: 'medium', side_deg: 40, focus: 'Anna' },
      { time: 3, look: 'Ben' },
    ]);
    const [a, b] = [deep(t, 'Anna', 1), deep(t, 'Ben', 11)];
    expect(b - a).toBeGreaterThan(0.5);
    const went = Array.from({ length: 49 }, (_, i) => sharpAt(t, i / 4));
    expect(went[0]).toBeCloseTo(a, 1);
    expect(went.at(-1)).toBeCloseTo(b, 1);
    // (Anna comes to be behind the lens on the way: it never follows her there)
    for (let i = 1; i < went.length; i++) expect(went[i]).toBeGreaterThan(went[i - 1] - 0.02);
    expect(deep(t, 'Anna', 11)).toBeLessThan(0);
  });

  it('is on what it looks at when whom it is given is not before the lens, and that is told', () => {
    const t = take();
    t.reports.length = 0;
    t.marks([
      { who: 'Anna', framing: 'medium', focus: 'Anna' },
      { time: 4, who: 'Ben', framing: 'close_up', side_deg: -90 },
      { time: 9, lands: true, focus: 'Anna' },
    ]);
    expect(deep(t, 'Anna', 11)).toBeLessThan(0);
    expect(warned(t)).toEqual([
      expect.stringMatching(/^at mark 3 Anna is not before the lens: what it looks at is sharp instead$/),
    ]);
    expect(sharpAt(t, 11)).toBeCloseTo(deep(t, 'Ben', 11), 1);
  });
});

describe('the last mark of a shot', () => {
  it.each([5, 8, 9.5, 10.5])('is shown when it says no time and the one before it comes at %s s', (time) => {
    const t = take();
    const marks = t.marks([
      { who: 'Ben', framing: 'full', side_deg: 30 },
      { time, who: 'Anna', framing: 'full', side_deg: 60 },
      { framing: 'close_up' },
    ]);
    const [, middle, last] = t.kept().marks;
    expect(middle.to).toBeLessThan(last.to);
    expect(last.to).toBeLessThanOrEqual(12 * FPS);
    expect(seen(marks[2], 'Anna')!.size).toBeGreaterThan(2);
    const anna = new DeskScene(t.doc).subject(t.id('Anna'), 1 + 12 * FPS)!;
    expect(projectPoint(t.at(12), anna.eyes).y).toBeCloseTo(seen(marks[2], 'Anna')!.eyes[1], 1);
  });

  it('is there at a frame of its own, however close to the one before it', () => {
    const t = take();
    const marks = t.marks([
      { who: 'Anna', framing: 'medium' },
      { time: 10.2, framing: 'close_up' },
      { time: 10.26, lands: true, look: 'Ben', lens_mm: 25 },
    ]);
    expect(t.kept().marks.map((m) => [m.from, m.to])).toEqual([
      [0, 0],
      [245, 246],
      [246, 247],
    ]);
    expect(marks[2].lens_mm).toBe(25);
    expect(t.at(12).lens).toBeCloseTo(25, 3);
  });
});
