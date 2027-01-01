import { describe, expect, it } from 'vitest';
import {
  DeskScene,
  checkShots,
  createOperatorRegistry,
  fcurveKey,
  filmChecks,
  getShots,
  lineOfAction,
  lineOfShot,
  projectPoint,
  setShots,
  thingBox,
  thingNamed,
  type SceneDoc,
  type ShotData,
  type Vec3,
} from '../src';
import { crowdIn } from '../src/desk/free-view';
import { PAN_DEG } from '../src/desk/moves';
import { filmPace, movingFrames } from '../src/desk/moving';
import { hiddenBehind } from '../src/desk/stand';
import { isCalled } from '../src/film/stage-marks';
import { filmEditor } from './film-script-fixture';
import { apart, yardFilm, type Yard } from './film-yard-fixture';

const QUIET = 'EXT. YARD - DAY\n\nNobody is there.\n';

/** A yard with Anna in its middle, looking to −Y. */
function yard(script = QUIET): Yard & { anna: string } {
  const y = yardFilm(script);
  return { ...y, anna: y.actor('Anna', 'woman') };
}
const put = ({ doc }: Yard, id: string, location: Vec3, facing = 0): void =>
  doc.updateObject(id, { location, rotation_euler: [0, 0, (facing * Math.PI) / 180] });

/** Adds a shot of the scene '1' and gives its solved camera, as the desk reads it at its first and last frame. */
function film(y: Yard, o: Record<string, unknown>) {
  y.reports.length = 0;
  const r = y.ok('desk.shot_add', { name: 'A', frame_start: 1, frame_end: 48, ...o });
  const shot = getShots(y.doc).find((s) => s.name === (o.name ?? 'A'))!;
  y.doc.updateShotFilm(shot.id, { scene: '1' });
  const scene = new DeskScene(y.doc);
  const at = (f: number) => scene.camera(shot.camera!, f)!;
  return { r, shot, scene, first: at(shot.frame_start), last: at(shot.frame_end) };
}
const seesFace = (scene: DeskScene, eye: Readonly<Vec3>, id: string, frame = 1): boolean => {
  const s = scene.subject(id, frame)!;
  return !hiddenBehind(scene.viewRays(frame), eye, [s.eyes, s.chest]);
};
const issues = (doc: SceneDoc, s: ShotData) => checkShots(doc, { shots: [s.id] }).issues;
const codes = (doc: SceneDoc, s: ShotData) => issues(doc, s).map((i) => i.code);

/** Walls all round the middle of the yard, `r` metres from it. */
function ring(y: Yard, r: number, height = 3): void {
  const n = 24;
  for (let k = 0; k < n; k++) {
    const a = (k * 2 * Math.PI) / n;
    const wall = y.box(
      `Wall ${k}`,
      [r * Math.cos(a), r * Math.sin(a), height / 2],
      [0.1, (2 * Math.PI * r) / n + 0.1, height],
    );
    y.doc.updateObject(wall, { rotation_euler: [0, 0, a] });
  }
}

describe('the pace of a film’s camera moves', () => {
  it('makes as much of a move as the shot has time for', () => {
    expect(filmPace('push_in', 2)).toBe(0.4);
    expect(filmPace('pull_out', 8)).toBeCloseTo(0.64, 6);
    for (const move of ['push_in', 'orbit_left', 'pan_right', 'tilt_up', 'dolly_left', 'crane_up'] as const) {
      expect(filmPace(move, 20), move).toBe(1);
      expect(filmPace(move, 4), move).toBeGreaterThan(filmPace(move, 1.5) - 1e-9);
      expect(filmPace(move, 1.5), move).toBeLessThan(0.51);
    }
    // 16 degrees in two seconds
    expect(filmPace('pan_left', 2) * PAN_DEG).toBeCloseTo(16, 6);
  });

  it('leaves moves whole that are to be seen, or go along with somebody', () => {
    for (const move of [
      'whip_pan',
      'dolly_zoom',
      'handheld',
      'tracking_follow',
      'steadicam_walk',
      null,
    ] as const)
      expect(filmPace(move, 1), String(move)).toBe(1);
  });

  it('is kept by the shots of a film, and no matter to a desk that is none', () => {
    const push = { framing: 'medium', angle: 'front', subjects: ['Anna'], move: 'push_in' };
    /** How much of the way to her the camera goes. */
    const share = (a: Vec3, b: Vec3) => apart(a, b) / apart(a, [0, 0, 0]);
    const [short, long] = [48, 320].map((frame_end) => {
      const r = film(yard(), { ...push, frame_end });
      return share(r.first.position, r.last.position);
    });
    expect(short / long).toBeCloseTo(0.4, 1);
    const { doc, ok } = filmEditor();
    doc.updateScene({ fps: 24 });
    ok('desk.actor_add', { kind: 'woman', name: 'Anna' });
    ok('desk.shot_add', { name: 'A', frame_start: 1, frame_end: 48, ...push });
    const shot = getShots(doc)[0];
    const at = (f: number) => new DeskScene(doc).camera(shot.camera!, f)!.position;
    expect(share(at(1), at(48)) / long).toBeCloseTo(1, 1);
  });
});

describe('the rests of a film’s camera', () => {
  const push = { framing: 'medium', angle: 'front', subjects: ['Anna'], move: 'push_in' };
  const line = (speaker: string, frame: number, length: number, n: number) => ({
    ...{ line: n, speaker, text: 'You knew?', skip: 0 },
    ...{ frame, length },
  });
  /** A shot of ten seconds, what is said in it, and its camera placed again. */
  function said(y: Yard, lines: ReturnType<typeof line>[], o: Record<string, unknown> = {}) {
    const { shot } = film(y, { ...push, frame_end: 240, ...o });
    y.doc.updateShotFilm(shot.id, {
      plan: { purpose: 'SINGLE', who: ['ANNA'], what: '', text: '', lines },
    });
    y.ok('desk.shot_solve', { shots: [shot.id] });
    const now = getShots(y.doc).find((s) => s.id === shot.id)!;
    const scene = new DeskScene(y.doc);
    return { shot: now, near: (f: number) => apart(scene.camera(now.camera!, f)!.position, [0, 0, 1.4]) };
  }

  it('keeps it still for half a second before and after its move', () => {
    const { near } = said(yard(), []);
    expect(near(13)).toBeCloseTo(near(1), 6);
    expect(near(228)).toBeCloseTo(near(240), 6);
    expect(near(40)).toBeLessThan(near(1) - 0.01);
    expect(near(200)).toBeGreaterThan(near(240) + 0.01);
    // it does not overshoot
    const way = Array.from({ length: 240 }, (_, i) => near(i + 1));
    expect(way.every((d, i) => !i || d <= way[i - 1] + 1e-6)).toBe(true);
  });

  it('pushes in as the line begins that it goes in on, and holds once it is said', () => {
    const lines = [line('ANNA', 5, 40, 0), line('BEN', 60, 20, 1), line('ANNA', 96, 60, 2)];
    const { near } = said(yard(), [...lines, line('BEN', 170, 30, 3)]);
    expect(near(96)).toBeCloseTo(near(1), 6);
    expect(near(110)).toBeLessThan(near(1) - 0.005);
    expect(near(157)).toBeCloseTo(near(240), 6);
    // a short word leaves it a second and a half, and one at the very end is not waited for
    const short = said(yard(), [line('ANNA', 50, 6, 0)]);
    expect(short.near(60)).toBeGreaterThan(short.near(87) + 0.01);
    const late = said(yard(), [line('ANNA', 210, 24, 0)]);
    expect(late.near(200)).toBeLessThan(late.near(1) - 0.05);
  });

  it('leaves short shots, moves that go along, and a desk that is no film as they were', () => {
    const y = yard();
    const range = { frame_start: 1, frame_end: 240 };
    expect(movingFrames(y.doc, { ...range, move: 'pan_left' })).toEqual([13, 228]);
    expect(movingFrames(y.doc, { ...range, move: 'pan_left', frame_end: 72 })).toBeUndefined();
    for (const move of ['tracking_follow', 'handheld', 'whip_pan', 'rack_focus', null] as const)
      expect(movingFrames(y.doc, { ...range, move }), String(move)).toBeUndefined();
    const { doc, ok } = filmEditor();
    expect(movingFrames(doc, { ...range, move: 'pan_left' })).toBeUndefined();
    ok('desk.actor_add', { kind: 'woman', name: 'Anna' });
    ok('desk.shot_add', { name: 'A', ...range, ...push });
    const at = (f: number) => new DeskScene(doc).camera(getShots(doc)[0].camera!, f)!.position;
    expect(apart(at(13), at(1))).toBeGreaterThan(0.001);
  });

  it('rests in every move that goes from one picture to another', () => {
    for (const move of ['orbit_left', 'crane_up', 'tilt_down', 'dolly_right', 'dolly_zoom'] as const) {
      const y = yard();
      const { shot } = film(y, { ...push, move, frame_end: 240 });
      const scene = new DeskScene(y.doc);
      const at = (f: number) => {
        const v = scene.camera(shot.camera!, f)!;
        return [...v.position, ...v.forward, v.lens / 50];
      };
      const moved = (a: number, b: number) => Math.hypot(...at(a).map((v, i) => v - at(b)[i]));
      expect(moved(1, 13), move).toBeLessThan(1e-4);
      expect(moved(228, 240), move).toBeLessThan(1e-4);
      expect(moved(13, 228), move).toBeGreaterThan(0.02);
    }
  });
});

describe('cameras among the pieces of a film’s set', () => {
  it('goes round what stands before its subject', () => {
    const open = film(yard(), { framing: 'medium', angle: 'front', subjects: ['Anna'] });
    const y = yard();
    // a post right on the way from the camera to her
    const at = open.first.position.map((v) => v / 2) as Vec3;
    y.box('Post', [at[0], at[1], 1.5], [0.5, 0.2, 3]);
    expect(seesFace(new DeskScene(y.doc), open.first.position, y.anna)).toBe(false);
    const { scene, first, r, shot } = film(y, { framing: 'medium', angle: 'front', subjects: ['Anna'] });
    expect(seesFace(scene, first.position, y.anna)).toBe(true);
    expect(r.solve.blocked).toBeUndefined();
    // she is as large as she was
    const far = (p: Vec3) => apart(p, [0, 0, 0]);
    expect(far(first.position)).toBeGreaterThan(0.6 * far(open.first.position));
    expect(codes(y.doc, shot)).not.toContain('subject_blocked');
  });

  it('comes nearer with a wider lens where a wall leaves no room', () => {
    const y = yard();
    // a corridor 2.4 m deep before her
    y.box('Wall', [0, -2.4, 1.5], [20, 0.2, 3]);
    y.box('Back Wall', [0, 1.2, 1.5], [20, 0.2, 3]);
    const { scene, first, r } = film(y, { framing: 'full', angle: 'front', subjects: ['Anna'] });
    expect(first.position[1]).toBeGreaterThan(-2.3);
    expect(seesFace(scene, first.position, y.anna)).toBe(true);
    expect(scene.cameraIn(first.position, 1)).toBeNull();
    expect(r.solve.freed).toBeTruthy();
    // her whole figure is in the picture
    const s = scene.subject(y.anna, 1)!;
    for (const p of [s.head, s.feet]) expect(Math.abs(projectPoint(first, p).y)).toBeLessThan(1);
  });

  it('says that a shot is blocked when no view near it sees its subject', () => {
    const y = yard();
    for (const [name, at, size] of [
      ['West Wall', [-0.8, 0, 1.5], [0.1, 1.7, 3]],
      ['East Wall', [0.8, 0, 1.5], [0.1, 1.7, 3]],
      ['South Wall', [0, -0.8, 1.5], [1.7, 0.1, 3]],
      ['North Wall', [0, 0.8, 1.5], [1.7, 0.1, 3]],
      ['Lid', [0, 0, 3], [1.7, 1.7, 0.1]],
    ] as [string, Vec3, Vec3][])
      y.box(name, at, size);
    const { r, shot } = film(y, { framing: 'full', angle: 'front', subjects: ['Anna'] });
    expect(r.solve).toMatchObject({ blocked: true });
    expect(y.reports.join()).toContain('a piece of the set stands before');
    expect(codes(y.doc, shot)).toContain('subject_blocked');
  });

  it('gives a move only as much way as it has', () => {
    const framed = { framing: 'medium', angle: 'front', subjects: ['Anna'], move: 'pull_out' };
    const open = film(yard(), framed);
    const way = apart(open.first.position, open.last.position);
    expect(way).toBeGreaterThan(0.2);
    const y = yard();
    const r = apart(open.first.position, [0, 0, 0]) + 0.6 * way;
    ring(y, r);
    const { scene, first, last } = film(y, framed);
    expect(apart(last.position, [0, 0, 0])).toBeLessThan(r - 0.1);
    expect(apart(first.position, last.position)).toBeLessThan(0.8 * way);
    expect(apart(first.position, last.position)).toBeGreaterThan(0.1 * way);
    expect(scene.cameraIn(last.position, 48)).toBeNull();
  });

  it('goes nearer to a thing though its middle lies inside of it, and stops before what is in the way', () => {
    const inn = (more?: (y: Yard) => void) => {
      const y = yard();
      y.box('Inn', [0, 6, 2], [6, 4, 4]);
      more?.(y);
      const { shot } = film(y, { frame_end: 240 });
      y.ok('film.camera', { shot: 'A', at: [0, -8, 1.8], look: 'Inn', move: 'push_in' });
      const at = (f: number) => new DeskScene(y.doc).camera(shot.camera!, f)!.position;
      return { way: apart(at(shot.frame_start), at(shot.frame_end)), said: y.reports.join() };
    };
    const open = inn();
    expect(open.way).toBeGreaterThan(1);
    // a cart right on its way
    const cart = inn((y) => void y.box('Cart', [0, -8 + 0.6 * open.way, 1], [2, 0.6, 2]));
    expect(cart.way).toBeLessThan(0.7 * open.way);
    expect(open.said).not.toMatch(/There is room for/);
    expect(cart.said).toMatch(/There is room for \d+ % of the move/);
  });

  it('has nobody else right before its lens', () => {
    const open = film(yard(), { framing: 'full', angle: 'front', subjects: ['Anna'] });
    const y = yard();
    const tom = y.actor('Tom');
    const [px, py] = open.first.position;
    put(y, tom, [px * 0.6, py * 0.6, 0], 180);
    const crowd = (v: typeof open.first, scene: DeskScene) => crowdIn(scene, v, [y.anna], 1);
    expect(crowd(open.first, new DeskScene(y.doc))).toBeGreaterThan(0.05);
    const { scene, first } = film(y, { framing: 'full', angle: 'front', subjects: ['Anna'] });
    expect(crowd(first, scene)).toBeLessThanOrEqual(0.03);
    expect(seesFace(scene, first.position, y.anna)).toBe(true);
  });

  it('stands on the ground wherever that is, not under it', () => {
    const y = yard();
    // she stands at the foot of a slope the camera would be in
    y.box('Hill Ground', [0, -7, 1], [20, 8, 2]);
    const { scene, first } = film(y, { framing: 'wide', angle: 'front', subjects: ['Anna'] });
    expect(scene.cameraIn(first.position, 1)).toBeNull();
    expect(seesFace(scene, first.position, y.anna)).toBe(true);
  });

  it('stays on its side of the line when it goes round something', () => {
    const y = yard();
    const tom = y.actor('Tom');
    put(y, y.anna, [-0.6, 0, 0], 90);
    put(y, tom, [0.6, 0, 0], -90);
    const side = (p: Vec3) => Math.sign(p[1]);
    const master = film(y, { name: 'M', framing: 'full', angle: 'front', subjects: ['Anna', 'Tom'] });
    const post = master.first.position.map((v) => v * 0.55) as Vec3;
    y.box('Tree', [post[0], post[1], 1.5], [0.7, 0.3, 3]);
    y.ok('desk.shot_solve', { shots: ['M'] });
    const scene = new DeskScene(y.doc);
    const now = scene.camera(master.shot.camera!, 1)!.position;
    expect(seesFace(scene, now, y.anna) && seesFace(scene, now, tom)).toBe(true);
    expect(side(now)).toBe(side(master.first.position));
  });

  it('keeps every cut on the side of the line that the one before it was put on', () => {
    const y = yard();
    const tom = y.actor('Tom');
    put(y, y.anna, [-0.6, 0, 0], 90);
    put(y, tom, [0.6, 0, 0], -90);
    const shots = ['front', 'back', 'three_quarter_left', 'back'].map((angle, i) => ({
      name: `S${i}`,
      framing: 'full',
      angle,
      subjects: ['Anna', 'Tom'],
      frame_start: 1 + i * 48,
      frame_end: (i + 1) * 48,
    }));
    for (const s of shots) film(y, s);
    y.ok('desk.shot_solve', { shots: shots.map((s) => s.name) });
    const scene = new DeskScene(y.doc);
    const sides = getShots(y.doc).map((s) => Math.sign(scene.camera(s.camera!, s.frame_start)!.position[1]));
    expect(sides).toEqual([-1, -1, -1, -1]);
    expect(checkShots(y.doc).issues.map((i) => i.code)).not.toContain('line_crossed');
  });

  it('has no side of the line in a picture where people are dots', () => {
    /** Two in a yard, first from −X `far` metres away, then from +X near them. */
    const cut = (far: number) => {
      const y = yard();
      put(y, y.anna, [0, 0.6, 0], 180);
      put(y, y.actor('Tom'), [0, -0.6, 0], 0);
      const both = { framing: 'full', subjects: ['Anna', 'Tom'] };
      film(y, { name: 'Far', ...both, frame_start: 1, frame_end: 48 });
      film(y, { name: 'Near', ...both, frame_start: 49, frame_end: 96 });
      const from = (shot: string, x: number) =>
        y.ok('film.camera', { shot, at: [x, 0, 1.6], look: [0, 0, 1], lens_mm: 35, move: null });
      from('Far', -far);
      from('Near', 4);
      const line = lineOfAction(new DeskScene(y.doc), getShots(y.doc))!;
      // (as seen from Anna to Tom)
      const side = line.a === y.anna ? line.side : -line.side;
      return { side, codes: checkShots(y.doc).issues.map((i) => i.code) };
    };
    expect(cut(12).codes).toContain('line_crossed');
    const island = cut(80);
    expect(island.codes).not.toContain('line_crossed');
    expect(island.side).toBe(-cut(12).side);
  });

  it('holds two of three people to the line between these two', () => {
    const y = yard();
    const [tom, mila] = [y.actor('Tom'), y.actor('Mila', 'woman')];
    put(y, y.anna, [0, 0, 0], 0);
    put(y, tom, [0, 2, 0], 180);
    put(y, mila, [1.4, 0, 0], -90);
    // Anna and Tom are filmed from +X, so Mila beside them is on the camera's side of their line
    for (const k of [0, 1])
      film(y, {
        name: `T${k}`,
        framing: 'full',
        subjects: ['Anna', 'Tom'],
        frame_start: 1 + k * 48,
        frame_end: 48 + k * 48,
      });
    const last = { frame_start: 97, frame_end: 144 };
    const pair = film(y, { name: 'P', framing: 'medium', subjects: ['Anna', 'Mila'], ...last });
    y.ok('desk.shot_solve', { shots: ['T0', 'T1', 'P'] });
    const scene = new DeskScene(y.doc);
    const v = scene.camera(pair.shot.camera!, 97)!;
    for (const id of [y.anna, mila]) {
      const p = projectPoint(v, scene.subject(id, 97)!.eyes);
      expect(Math.abs(p.x)).toBeLessThan(1);
      expect(Math.abs(p.y)).toBeLessThan(1);
    }
    expect(checkShots(y.doc).issues.map((i) => i.code)).not.toContain('line_crossed');
    const cut = getShots(y.doc);
    const line = lineOfAction(scene, cut)!;
    expect(new Set([line.a, line.b])).toEqual(new Set([y.anna, tom]));
    expect(lineOfShot(scene, line, cut, cut[0])).toBe(line);
    expect(lineOfShot(scene, line, cut, { ...cut[0], subjects: [mila], angle: null })).toBe(line);
    expect(lineOfShot(scene, line, cut, { ...cut[0], subjects: [y.anna], angle: 'pov' })).toBeNull();
    const own = lineOfShot(scene, line, cut, cut[2])!;
    expect(new Set([own.a, own.b])).toEqual(new Set([y.anna, mila]));
  });

  it('has no lamp before a head', () => {
    const y = yard();
    const crowned = (o: { first: { position: Vec3 }; scene: DeskScene }) =>
      !hiddenBehind(o.scene.viewRays(1), o.first.position, [o.scene.subject(y.anna, 1)!.head]);
    const before = film(y, { name: 'M', framing: 'medium', angle: 'front', subjects: ['Anna'] });
    const eye = before.first.position;
    const head = before.scene.subject(y.anna, 1)!.head;
    // its lower edge is over the line to her eyes, half way to the camera
    const [x, dist] = [(eye[0] + head[0]) / 2, (eye[1] + head[1]) / 2];
    y.box('Lamp', [x, dist, (eye[2] + head[2]) / 2 + 0.13], [0.5, 0.3, 0.3]);
    expect(crowned({ first: before.first, scene: new DeskScene(y.doc) })).toBe(false);
    y.ok('desk.shot_solve', { shots: ['M'] });
    const scene = new DeskScene(y.doc);
    const now = { scene, first: scene.camera(before.shot.camera!, 1)! };
    expect(crowned(now)).toBe(true);
    expect(seesFace(scene, now.first.position, y.anna)).toBe(true);
  });

  it('leaves the cameras of a scene without a film as they are', () => {
    const at = (withPost: boolean): readonly number[] => {
      const e = filmEditor();
      e.ok('desk.actor_add', { kind: 'woman', name: 'Anna' });
      if (withPost) {
        e.ok('mesh.primitive_cube_add', { size: 1 });
        const cube = e.doc.listObjects().find((o) => o.type === 'MESH' && /cube/i.test(o.name))!;
        e.doc.updateObject(cube.id, { name: 'Post', location: [0, -1, 1.5], scale: [0.5, 0.2, 3] });
      }
      e.ok('desk.shot_add', {
        name: 'A',
        frame_start: 1,
        frame_end: 48,
        framing: 'medium',
        angle: 'front',
        subjects: ['Anna'],
      });
      return new DeskScene(e.doc).camera(getShots(e.doc)[0].camera!, 1)!.position;
    };
    expect(at(true)).toEqual(at(false));
  });
});

describe('people in a film’s pictures', () => {
  /** The height of a face in the picture, as a share of it. */
  const faceIn = (y: Yard, id: string, v: ReturnType<typeof film>['first'], scene: DeskScene): number => {
    const s = scene.subject(id, 1)!;
    return Math.abs(projectPoint(v, s.head).y - projectPoint(v, s.chest).y) / 2;
  };

  it('shows somebody who sits as large as they are, not blown up to a standing figure', () => {
    const size = (pose: string, framing: string): number => {
      const y = yard();
      y.ok('desk.actor_pose', { actor: 'Anna', pose });
      const { first, scene } = film(y, { framing, angle: 'front', subjects: ['Anna'] });
      return faceIn(y, y.anna, first, scene);
    };
    for (const framing of ['close_up', 'medium']) {
      const [stands, sits] = [size('stand', framing), size('sit_ground', framing)];
      expect(sits / stands, framing).toBeGreaterThan(0.75);
      expect(sits / stands, framing).toBeLessThan(1.25);
    }
  });

  it('films who lies from the side, not over the soles', () => {
    const y = yard('EXT. YARD - DAY\n\nANNA sleeps on the grass. She smiles.\n\nANNA\nNot yet.\n');
    y.mark('Middle', [0, 0, 0]);
    y.ok('film.shots_from_script', {});
    const scene = new DeskScene(y.doc);
    const near = getShots(y.doc).filter(
      (s) =>
        s.camera && s.subjects.join() === y.anna && y.doc.getShotFilm(s.id).plan!.purpose !== 'ESTABLISH',
    );
    expect(near.length).toBeGreaterThan(0);
    for (const s of near) {
      const v = scene.camera(s.camera!, s.frame_start)!;
      const a = scene.subject(y.anna, s.frame_start)!;
      const body = [a.head[0] - a.chest[0], a.head[1] - a.chest[1]];
      const to = [v.position[0] - a.chest[0], v.position[1] - a.chest[1]];
      const cos = (body[0] * to[0] + body[1] * to[1]) / (Math.hypot(...body) * Math.hypot(...to));
      expect(Math.abs(cos), s.name).toBeLessThan(0.75);
    }
  });
});

describe('shots from the script in a set', () => {
  const shotOf = (doc: SceneDoc, is: (p: { purpose: string; what: string; who: string[] }) => boolean) =>
    getShots(doc).find((s) => is(doc.getShotFilm(s.id).plan!));

  it('sees a thing past what stands about it', () => {
    const y = yard('EXT. YARD - DAY\n\nANNA waits.\n\nAn old LANTERN lies between the crates.\n');
    y.mark('Middle', [0, 0, 0]);
    const lantern = y.box('Lantern', [4, 1, 0.15], [0.25, 0.25, 0.3]);
    y.box('Crate A', [4, 0.4, 0.4], [1.6, 0.5, 0.8]);
    y.box('Crate B', [3.3, 1.1, 0.4], [0.5, 0.9, 0.8]);
    y.ok('film.shots_from_script', {});
    const s = shotOf(y.doc, (p) => p.purpose === 'INSERT')!;
    expect(s.subjects).toEqual([lantern]);
    const scene = new DeskScene(y.doc);
    const v = scene.camera(s.camera!, s.frame_start)!;
    const c = projectPoint(v, [4, 1, 0.15]);
    expect(Math.hypot(c.x, c.y)).toBeLessThan(0.3);
    const hit = scene
      .viewRays(s.frame_start)
      .rc.cast(v.position, [4, 1, 0.3].map((p, i) => p - v.position[i]) as Vec3);
    expect(scene.viewRays(s.frame_start).owners.get(hit!.target.id)!.label).toBe('Lantern');
  });

  it('looks with somebody’s eyes at what they see, and shows it itself where they do not', () => {
    const text = 'EXT. YARD - DAY\n\nANNA stands at the gate. She looks at the windmill.\n';
    const mill = (walled: boolean) => {
      const y = yard(text);
      y.mark('Gate', [0, 0, 0], 180);
      y.box('Windmill', [2, 12, 4], [3, 3, 8]);
      if (walled) y.box('High Wall', [0, 3, 3], [28, 0.3, 6]);
      y.ok('film.shots_from_script', {});
      const s = shotOf(y.doc, (p) => /windmill/i.test(p.what) && p.purpose !== 'ESTABLISH')!;
      const scene = new DeskScene(y.doc);
      return {
        y,
        s,
        purpose: y.doc.getShotFilm(s.id).plan!.purpose,
        view: scene.camera(s.camera!, s.frame_start)!,
        scene,
      };
    };
    const seen = mill(false);
    expect(seen.purpose).toBe('POV');
    const eyes = seen.scene.subject(seen.y.anna, seen.s.frame_start)!.eyes;
    expect(Math.hypot(...seen.view.position.map((v, i) => v - eyes[i]))).toBeLessThan(0.4);
    expect(Math.abs(projectPoint(seen.view, [2, 12, 4]).x)).toBeLessThan(0.1);
    const hidden = mill(true);
    expect(hidden.purpose).toBe('INSERT');
    expect(hidden.s.subjects).toEqual([hidden.y.id('Windmill')]);
  });

  it('films no shoulder of somebody who is far away', () => {
    const text =
      'EXT. YARD - DAY\n\nANNA stands at the gate. TOM waits at the well.\n\nANNA\nTom! Over here!\n\nTOM\nI see you!\n\nANNA\nThen come!\n\nTOM\nSoon!\n';
    const purposes = (far: number) => {
      const y = yard(text);
      y.actor('Tom');
      y.mark('Gate', [-far / 2, 0, 0], 90);
      y.mark('Well', [far / 2, 0, 0], -90);
      y.ok('film.shots_from_script', {});
      const scene = new DeskScene(y.doc);
      const between = apart(scene.subject(y.anna, 1)!.feet, scene.subject(y.id('Tom'), 1)!.feet);
      return { between, shots: getShots(y.doc).filter((s) => s.framing === 'over_shoulder').length };
    };
    expect(purposes(4)).toMatchObject({ shots: expect.any(Number) });
    const far = purposes(9);
    expect(far.between).toBeGreaterThan(6);
    expect(far.shots).toBe(0);
  });

  it('films from another side who is hidden from the side the script asks for', () => {
    const y = yard('EXT. YARD - DAY\n\nANNA stands at the gate.\n\nANNA goes out.\n');
    y.mark('Gate', [0, 0, 0]);
    // no room behind her back, and none beside it
    for (const [k, x] of [-3, 0, 3].entries()) y.box(`Hedge ${k}`, [x, 0.8, 1.5], [3.2, 0.4, 3]);
    y.ok('film.shots_from_script', {});
    const leaving = getShots(y.doc).filter((s) => /goes out/.test(s.notes));
    expect(leaving).toHaveLength(1);
    const scene = new DeskScene(y.doc);
    for (const s of getShots(y.doc)) {
      const v = scene.camera(s.camera!, s.frame_start)!;
      expect(seesFace(scene, v.position, y.anna, s.frame_start)).toBe(true);
    }
    expect(filmChecks(y.doc).map((f) => f.code)).not.toContain('subject_blocked');
  });

  it('cuts from the two to the one who speaks, not to nearly the same picture past a shoulder', () => {
    const { ok, doc } = filmEditor();
    const text =
      'INT. KITCHEN - DAY\n\nNORA stands at the table. BEN sits by the window.\n\nNORA\nThis is what we said, and it takes a while to say it all.\n\nBEN\nI know. I was there, and I remember every word of it, whatever you may think.\n\nNora walks to the window.\n';
    ok('film.script_set', { text });
    ok('film.script_breakdown', { apply: true });
    ok('character.random', { name: 'Nora', kind: 'woman', seed: 3 });
    ok('character.random', { name: 'Ben', kind: 'man', seed: 4 });
    ok('set.create', { kind: 'INTERIOR', variant: 'KITCHEN', scene: '1' });
    ok('film.shots_from_script', {});
    const purposes = getShots(doc).map((s) => doc.getShotFilm(s.id).plan!.purpose);
    expect(purposes.slice(2, 4)).toEqual(['TWO_SHOT', 'SINGLE']);
    expect(filmChecks(doc).map((f) => f.code)).not.toContain('jump_cut');
  }, 120_000);

  it('films past no shoulder when somebody else stands between the two', () => {
    const text =
      'EXT. YARD - DAY\n\nANNA stands at the gate. TOM waits at the well. MILA stands at the post.\n\nANNA\nTom, are you there?\n\nTOM\nI am here.\n\nANNA\nThen come over to me, we have to go home now.\n\nTOM\nIn a while, there is still a lot to do here.\n\nANNA\nYou said that an hour ago.\n\nTOM\nSo I did.\n';
    const over = (third: Vec3) => {
      const y = yard(text);
      y.actor('Tom');
      y.actor('Mila', 'woman');
      y.mark('Gate', [-2, 0, 0], 90);
      y.mark('Well', [2, 0, 0], -90);
      y.mark('Post', third, 0);
      y.ok('film.shots_from_script', {});
      const codes = filmChecks(y.doc).map((f) => f.code);
      return { codes, n: getShots(y.doc).filter((s) => s.framing === 'over_shoulder').length };
    };
    expect(over([0, 6, 0]).n).toBeGreaterThan(0);
    const between = over([0.3, -0.3, 0]);
    expect(between.n).toBe(0);
    expect(between.codes).not.toContain('occluded_subject');
  });

  it('takes the heading for the place and not for what is named after it, but for a piece of it', () => {
    const place = (heading: string, set: object) => {
      const e = filmEditor();
      e.ok('film.script_set', { text: `${heading}\n\nRain falls.\n` });
      e.ok('set.create', { ...set, scene: '1' });
      e.ok('film.shots_from_script', {});
      const [s] = getShots(e.doc);
      const v = new DeskScene(e.doc).camera(s.camera!, s.frame_start)!;
      const id = e.doc.getFilm().scenes['1'].set!;
      const near = e
        .ok('set.describe', { set: id })
        .camera_spots.map((p: any) => Math.hypot(...p.at.map((x: number, i: number) => x - v.position[i])));
      return { ...e, s, v, id, off: Math.min(...near) };
    };
    const room = place('INT. LIVING ROOM - EVENING', { kind: 'INTERIOR', variant: 'LIVING_ROOM' });
    expect(room.off).toBeLessThan(0.05);
    expect(thingNamed(room.doc, 'the living room', room.id)).toBeNull();
    expect(thingNamed(room.doc, 'the armchair', room.id)).not.toBeNull();
    const called = (word: string) => room.doc.getObject(thingNamed(room.doc, word, room.id)!)?.name;
    expect(['the fire', 'the couch'].map(called)).toEqual(['Fireplace', 'Sofa']);
    const village = place('EXT. CHURCH - DAY', { kind: 'VILLAGE_STREET' });
    const church = thingNamed(village.doc, 'church', village.id)!;
    expect(village.s.subjects).toEqual([church]);
    const b = new DeskScene(village.doc).bounds(church, 1);
    for (const z of [b.min[2], b.max[2]]) {
      const p = projectPoint(village.v, [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, z]);
      expect(Math.abs(p.x)).toBeLessThan(1);
      expect(Math.abs(p.y)).toBeLessThan(1);
    }
  });

  it('takes what bears the whole name of the set for the place, and a part of the name for a thing', () => {
    const y = yardFilm(QUIET);
    y.doc.updateCollection(y.yard, { name: 'Lighthouse Island' });
    const tower = y.box('Lighthouse', [0, 0, 5], [3, 3, 10]);
    y.box('Lighthouse Island.001', [0, 0, 0], [20, 20, 1]);
    expect(thingNamed(y.doc, 'the lighthouse', y.yard)).toBe(tower);
    expect(thingNamed(y.doc, 'the lighthouse island', y.yard)).toBeNull();
    expect(thingNamed(y.doc, 'the island', y.yard)).toBeNull();
    // where something is, is not what it is
    expect(thingNamed(y.doc, 'the hollow behind the lighthouse', y.yard)).toBeNull();
    expect(thingNamed(y.doc, 'the lighthouse by the hollow', y.yard)).toBe(tower);
    // (also in what somebody calls a thing)
    expect(isCalled('Firefly on the Rock', 'firefly')).toBe(2);
    expect(isCalled('Firefly on the Rock', 'rock')).toBe(1);
  });

  it('takes what was made for the scene, before what shows in all of them', () => {
    const e = filmEditor();
    e.ok('film.script_set', {
      text: 'EXT. YARD - NIGHT\n\nRain.\n\nEXT. MEADOW - NIGHT\n\nA FIREFLY glows.\n',
    });
    const lit = (name: string, x: number, scene?: string) =>
      e.ok('fx.swarm', { count: 1, name, path: [{ frame: 1, at: [x, 0, 1] }], ...(scene ? { scene } : {}) });
    lit('The First Firefly', 500);
    lit('Firefly on the Rock', 0, '2');
    const named = (scene?: string) => e.doc.getObject(thingNamed(e.doc, 'the firefly', null, scene)!)!.name;
    expect(named('2')).toBe('Firefly on the Rock');
    expect(named('1')).toBe('The First Firefly');
  });

  /** The shots a script gives in the clearing of a small forest, and where their cameras stand at first. */
  const forest = (action: string) => {
    const e = filmEditor();
    e.ok('film.script_set', { text: `EXT. FOREST - NIGHT\n\nTrees all around.\n\n${action}\n` });
    e.ok('set.create', { kind: 'FOREST', size: 24, density: 0.5, scene: '1' });
    const made = () => {
      e.reports.length = 0;
      const r = e.ok('film.shots_from_script', {});
      const scene = new DeskScene(e.doc);
      return getShots(e.doc).map((s) => ({
        s,
        at: scene.camera(s.camera!, s.frame_start)!,
        told: r.scenes[0].shots.find((x: { id: string }) => x.id === s.id),
      }));
    };
    return { ...e, made };
  };
  const what = (doc: SceneDoc, id: string) => doc.getShotFilm(id).plan!.what;

  it('shows the place where nobody has made a thing yet, says so, and the thing when it has come', () => {
    const e = forest('A LETTER lies on the ground.');
    const first = e.made();
    const letter = first.find((x) => /letter/i.test(what(e.doc, x.s.id)))!;
    expect(letter.told).toMatchObject({ missing: expect.stringMatching(/letter/i) });
    expect(e.reports.join()).toMatch(/No object is called '.*letter' .*shows the place instead/i);
    expect(filmChecks(e.doc).find((f) => f.code === 'missing_thing')?.message).toMatch(/letter/i);
    // calling again changes nothing …
    expect(e.made().map((x) => x.at.position)).toEqual(first.map((x) => x.at.position));
    // … until somebody has made it
    e.ok('mesh.primitive_plane_add', { size: 0.3, location: [2, 1, 0.3] });
    const sheet = e.doc.listObjects().find((o) => o.name === 'Plane')!;
    e.doc.updateObject(sheet.id, { name: 'Letter' });
    const then = e.made().find((x) => x.s.id === letter.s.id)!;
    expect(then.told.missing).toBeUndefined();
    expect(then.s.subjects).toEqual([sheet.id]);
    expect(Math.hypot(then.at.position[0] - 2, then.at.position[1] - 1)).toBeLessThan(3);
    expect(filmChecks(e.doc).map((f) => f.code)).not.toContain('missing_thing');
    // what somebody has moved by hand stays
    const e2 = forest('A LETTER lies on the ground.');
    const own = e2.made().find((x) => /letter/i.test(what(e2.doc, x.s.id)))!;
    e2.doc.updateObject(own.s.camera!, { location: [4, 4, 2] });
    for (const c of e2.doc.listFCurves(own.s.camera!)) e2.doc.removeFCurve(fcurveKey(c));
    e2.ok('mesh.primitive_plane_add', { size: 0.3, location: [2, 1, 0.3] });
    e2.doc.updateObject(e2.doc.listObjects().find((o) => o.name === 'Plane')!.id, { name: 'Letter' });
    expect(e2.made().find((x) => x.s.id === own.s.id)!.at.position).toEqual([4, 4, 2]);
  });

  it('frames an effect by what is seen of it, and shows the place for one that is all around', () => {
    const fire = forest('A FIRE burns.');
    fire.ok('fx.add', { preset: 'campfire', name: 'Fire', location: [2, 1, 0.3] });
    const shot = fire.made().find((x) => /fire/i.test(what(fire.doc, x.s.id)))!;
    const root = fire.doc.listObjects().find((o) => o.name === 'Fire')!.id;
    const box = thingBox(new DeskScene(fire.doc), root, shot.s)!;
    const height = box.max[2] - box.min[2];
    // the flames, not the smoke over the trees
    expect(height).toBeGreaterThan(0.3);
    expect(height).toBeLessThan(2.5);
    expect(shot.s.subjects).toEqual([root]);
    const [top, foot] = [box.max[2], box.min[2]].map(
      (z) => projectPoint(shot.at, [(box.min[0] + box.max[0]) / 2, (box.min[1] + box.max[1]) / 2, z]).y,
    );
    expect(top - foot).toBeGreaterThan(0.6);
    expect(Math.max(Math.abs(top), Math.abs(foot))).toBeLessThan(1);

    const flies = forest('FIREFLIES glow.');
    flies.ok('fx.add', { preset: 'fireflies', name: 'Fireflies' });
    const all = flies.made();
    const swarm = all.find((x) => /fireflies/i.test(what(flies.doc, x.s.id)))!;
    expect(swarm.told.missing).toBeUndefined();
    expect(swarm.s.subjects).toEqual([]);
    const near = flies
      .ok('set.describe', { set: flies.doc.getFilm().scenes['1'].set! })
      .camera_spots.map((p: any) =>
        Math.hypot(...p.at.map((x: number, i: number) => x - swarm.at.position[i])),
      );
    expect(Math.min(...near)).toBeLessThan(0.05);
    // the place from two sides
    expect(all[0].at.position).not.toEqual(swarm.at.position);
    expect(flies.made().map((x) => x.at.position)).toEqual(all.map((x) => x.at.position));
  });

  it('knows the pieces of a set from those of another', () => {
    const y = yardFilm('EXT. YARD - DAY\n\nA GATE.\n\nEXT. FIELD - DAY\n\nA GATE.\n');
    const field = y.doc.addCollection({ name: 'Field' });
    y.ok('film.scene', { number: '2', set: field });
    const gate = y.box('Gate', [0, 0, 1], [1, 0.1, 2]);
    expect(thingNamed(y.doc, 'the gate', y.yard)).toBe(gate);
    expect(thingNamed(y.doc, 'the gate', field)).toBeNull();
    expect(thingNamed(y.doc, 'the gate')).toBe(gate);
  });

  it('shows a place first as its set does, with who does something in it', () => {
    const e = filmEditor();
    e.ok('film.script_set', {
      text: 'INT. LIVING ROOM - EVENING\n\nANNA sits in the armchair.\n\nANNA\nAt last.\n',
    });
    e.ok('set.create', { kind: 'INTERIOR', variant: 'LIVING_ROOM', scene: '1' });
    e.ok('desk.actor_add', { kind: 'woman', name: 'Anna' });
    const r = e.ok('film.shots_from_script', {});
    expect(r.staged[0].places[0]).toMatchObject({ who: 'ANNA', mark: 'seat_armchair', seated: true });
    const [first] = getShots(e.doc);
    expect(e.doc.getShotFilm(first.id).plan!.purpose).toBe('ESTABLISH');
    const scene = new DeskScene(e.doc);
    const v = scene.camera(first.camera!, first.frame_start)!;
    const spots = e.ok('set.describe', { set: e.doc.getFilm().scenes['1'].set }).camera_spots;
    const near = spots.map((s: any) => Math.hypot(...s.at.map((x: number, i: number) => x - v.position[i])));
    expect(Math.min(...near)).toBeLessThan(0.05);
    const anna = e.doc.listObjects().find((o) => o.name === 'Anna')!.id;
    expect(first.subjects).toEqual([anna]);
    expect(seesFace(scene, v.position, anna, first.frame_start)).toBe(true);
    // no camera of the scene stands in a wall, or shows her behind a chair
    const found = filmChecks(e.doc).map((f) => f.code);
    for (const code of ['camera_inside', 'subject_blocked', 'stands_inside', 'off_ground'])
      expect(found).not.toContain(code);
  });
});

describe('the checks of a film’s shots', () => {
  it('finds who floats over the ground of the set, and who is sunk into it, not who jumps', () => {
    const at = (z: number) => {
      const y = yard();
      put(y, y.anna, [0, 0, z]);
      const { shot } = film(y, { framing: 'full', angle: 'front', subjects: ['Anna'] });
      return issues(y.doc, shot).filter((i) => i.code === 'off_ground');
    };
    expect(at(0)).toEqual([]);
    expect(at(0.05)).toEqual([]);
    expect(at(0.4)[0].message).toContain('floats 0.40 m over');
    expect(at(-0.3)[0].message).toContain('is sunk 0.30 m into');
    const y = yard();
    const { shot } = film(y, { framing: 'full', angle: 'front', subjects: ['Anna'] });
    y.ok('desk.actor_pose', { actor: 'Anna', pose: 'jump', frame: 20 });
    expect(codes(y.doc, shot)).not.toContain('off_ground');
  });

  it('finds who stands in a piece of the set', () => {
    const y = yard();
    const { shot } = film(y, { framing: 'full', angle: 'front', subjects: ['Anna'] });
    y.box('Barrel', [0, 0.1, 0.5], [0.8, 0.8, 1]);
    expect(issues(y.doc, shot).find((i) => i.code === 'stands_inside')!.message).toContain('Barrel');
  });

  it('takes a child at somebody’s feet for no merged figure in a film', () => {
    const y = yard();
    const tom = y.actor('Tom');
    put(y, tom, [0.8, 0.8, 0]);
    y.ok('desk.actor_pose', { actor: 'Anna', pose: 'sit_ground' });
    const { shot, first } = film(y, {
      framing: 'full',
      angle: 'front',
      height: 'eye',
      subjects: ['Tom', 'Anna'],
    });
    // she sits right before him in the picture
    const [dx, dy] = [first.position[0] - 0.8, first.position[1] - 0.8];
    const l = Math.hypot(dx, dy);
    put(y, y.anna, [0.8 + (0.8 * dx) / l, 0.8 + (0.8 * dy) / l, 0]);
    expect(codes(y.doc, shot)).not.toContain('subjects_merged');
    y.doc.updateShotFilm(shot.id, { scene: '' });
    expect(codes(y.doc, shot)).toContain('subjects_merged');
  });

  it('names only operators there are in what it tells to do', () => {
    const reg = createOperatorRegistry();
    const y = yard('EXT. YARD - DAY\n\nANNA waits. TOM laughs.\n\nTOM\nHa!\n');
    const { shot } = film(y, { framing: 'full', angle: 'front', subjects: ['Anna'] });
    y.box('Barrel', [0, 0.1, 0.5], [0.8, 0.8, 1]);
    put(y, y.anna, [0, 0, 0.5]);
    setShots(y.doc, [shot]);
    const said = filmChecks(y.doc)
      .flatMap((f) => [f.message, f.fix ?? ''])
      .join(' ');
    const named = [...said.matchAll(/\b(?:film|desk|set|anim|sound|look|object)\.[a-z_]+\b/g)].map(
      (m) => m[0],
    );
    expect(named.length).toBeGreaterThan(3);
    for (const id of new Set(named)) expect(reg.get(id), id).toBeTruthy();
  });
});
