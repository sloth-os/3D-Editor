import { describe, expect, it } from 'vitest';
import { DeskScene } from '../src/desk/layout';
import { headAcross } from '../src/desk/heads';
import { cutHeads, turnToWholeHeads } from '../src/desk/whole-heads';
import { getShots } from '../src/desk/shots';
import type { DeskFraming, SceneDoc } from '../src';
import { filmChecks } from '../src/film/checks';
import { filmEditor, type FilmEditor } from './film-script-fixture';

/* Heads at the sides of a film's pictures: whole in them or not there, in solved ones and in those somebody set. */

const SCRIPT = 'INT. ROOM - DAY #1#\n\nANN and BEN wait.\n';
type Place = readonly [x: number, y: number, deg?: number];

/** A film with a shot A of 4 s, and people of the desk or characters in it. */
function film(people: Record<string, Place>, preset?: Record<string, string>): FilmEditor {
  const e = filmEditor();
  e.doc.updateScene({ fps: 24 });
  e.ok('film.script_set', { text: SCRIPT });
  for (const [name, [x, y]] of Object.entries(people)) {
    const location = [x, y, 0];
    if (preset) e.ok('character.create', { name, preset: preset[name], location });
    else e.ok('desk.actor_add', { name, kind: 'adult', location });
  }
  put(e, people);
  e.ok('desk.shot_add', { name: 'A', frame_start: 1, frame_end: 96 });
  return e;
}

const idOf = (doc: SceneDoc, name: string): string => doc.listObjects().find((o) => o.name === name)!.id;

function put(e: FilmEditor, people: Record<string, Place>): void {
  for (const [name, [x, y, deg = 0]] of Object.entries(people))
    e.doc.updateObject(idOf(e.doc, name), {
      location: [x, y, 0],
      rotation_euler: [0, 0, (deg * Math.PI) / 180],
    });
}

/** From where to where the heads stand across the picture of shot A, at a frame of it. */
function across(doc: SceneDoc, frame = 1): Record<string, [number, number]> {
  const scene = new DeskScene(doc);
  const view = scene.camera(getShots(doc)[0].camera!, frame)!;
  return Object.fromEntries(
    scene.actorIds().flatMap((id) => {
      const h = headAcross(view, scene.subject(id, frame)!);
      return h ? [[scene.name(id), [h.from, h.to] as [number, number]]] : [];
    }),
  );
}

const solve = (e: FilmEditor, subjects: string[], framing: DeskFraming, more = {}): void => {
  e.ok('desk.shot_update', { shot: 'A', subjects, framing, ...more });
  e.ok('desk.shot_solve', { shots: ['A'] });
};
const found = (e: FilmEditor) => filmChecks(e.doc).filter((f) => f.code === 'head_cut');

describe('the pictures a film is given', () => {
  it('have both heads whole when they are of two, however they sit or lie in a small room', () => {
    const e = film({ Ann: [0, 0], Ben: [1, 1] }, { Ann: 'mila', Ben: 'tom' });
    e.ok('set.create', { kind: 'INTERIOR', variant: 'KITCHEN', seed: 2, size: 4 });
    for (const [ann, sits, ben, lies, framing, angle] of [
      [[0.22, 0.46, 0], 'kneel', [-1.24, 1.04, 45], 'lie', 'medium', 'profile_right'],
      [[-1.17, -0.07, 90], 'lie', [0.69, -0.32, 90], 'lie', 'medium_close', 'three_quarter_right'],
      [[0.75, -1.05, 180], 'idle', [-0.68, 0.19, 135], 'kneel', 'medium_close', 'three_quarter_left'],
    ] as const) {
      put(e, { Ann: ann, Ben: ben });
      for (const [actor, pose] of [
        ['Ann', sits],
        ['Ben', lies],
      ])
        e.ok('desk.actor_pose', { actor, pose, frame: 1 });
      solve(e, ['Ann', 'Ben'], framing, { angle });
      for (const [from, to] of Object.values(across(e.doc))) {
        expect(from, `${sits}, ${lies}`).toBeGreaterThanOrEqual(-1);
        expect(to, `${sits}, ${lies}`).toBeLessThanOrEqual(1);
      }
    }
  });

  it('have who sits beside the one they are of whole or not at all', () => {
    const e = film({ Ann: [0, 0], Ben: [1, 0] });
    for (const [x, framing] of [
      [0.7, 'medium_close'],
      [0.85, 'medium_close'],
      [1, 'medium'],
    ] as const)
      for (const side of [1, -1]) {
        put(e, { Ann: [0, 0], Ben: [side * x, 0] });
        solve(e, ['Ann'], framing);
        const { Ann, Ben } = across(e.doc);
        const inside = (Math.min(1, Ben[1]) - Math.max(-1, Ben[0])) / (Ben[1] - Ben[0]);
        expect(inside < 0.06 || inside > 0.99, `${side * x}: ${Ben}`).toBe(true);
        // and the one it is of stays well in it
        expect(Math.abs(Ann[0] + Ann[1]) / 2).toBeLessThan(0.5);
      }
  });

  it('are the same as ever where there is no film', () => {
    const views = ['', SCRIPT].map((text) => {
      const e = film({ Ann: [0, 0], Ben: [0.7, 0] });
      e.ok('film.script_set', { text });
      solve(e, ['Ann'], 'medium_close');
      return across(e.doc).Ben;
    });
    expect([views[0][0] < 0.9, views[0][1] > 1.1]).toEqual([true, true]);
    expect(views[1][0]).toBeGreaterThan(0.95);
  });
});

describe('a picture somebody set', () => {
  /** Ann with Ben's head cut in half by the right side. */
  const halved = { shot: 'A', at: [0.1, -1.8, 1.55], look: [0.1, 0, 1.55], lens_mm: 50 };

  it('is told when its side cuts through a head, with the turn that mends it', () => {
    const e = film({ Ann: [0, 0], Ben: [0.75, 0] });
    e.ok('film.camera', halved);
    const told = e.reports.find((r) => r.includes('cuts through'))!;
    expect(told).toMatch(
      /Shot A: the right side of the picture cuts through Ben's head; film\.camera \{"shot":"A","x":/,
    );
    const [f] = found(e);
    expect(f).toMatchObject({
      severity: 'warning',
      message: "In shot A the right side of the picture cuts through Ben's head",
    });
    expect(f.call!.operator).toBe('film.camera');
    e.ok(f.call!.operator, f.call!.params);
    expect(found(e)).toEqual([]);
    const { Ann, Ben } = across(e.doc);
    expect(Ann[0]).toBeGreaterThan(-1);
    expect(Ben[1] <= 1 || Ben[0] >= 0.95).toBe(true);
  });

  it('may have somebody before it with the back to the lens, and somebody who walks through', () => {
    const e = film({ Ann: [0, 0], Ben: [0.45, -1.1, 180] });
    e.ok('film.camera', { ...halved, at: [0.1, -2, 1.55], lens_mm: 40 });
    const { Ben } = across(e.doc);
    expect([Ben[0] < 0.9, Ben[1] > 1.1]).toEqual([true, true]);
    expect(found(e)).toEqual([]);
    // the face at the same place is another matter
    put(e, { Ben: [0.45, -1.1, 0] });
    expect(found(e)).toHaveLength(1);
    e.ok('desk.actor_move', { actor: 'Ben', points: [[3, -1.1, 0]], frame_start: 1, speed_mps: 1.3 });
    expect(found(e)).toEqual([]);
  });

  it('is told at the mark where it is so', () => {
    const e = film({ Ann: [0, 0], Ben: [0.75, 0] });
    const { shot, ...first } = halved;
    e.ok('film.camera', {
      shot,
      marks: [
        { ...first, at: [0.1, -4, 1.55] },
        { time: 1, at: first.at, look: first.look },
      ],
    });
    expect(
      e.reports.some((r) => /at mark 2 the right side of the picture cuts through Ben's head/.test(r)),
    ).toBe(true);
    const [f, ...more] = found(e);
    expect(more).toEqual([]);
    expect(f.message).toBe("At mark 2 of shot A the right side of the picture cuts through Ben's head");
    expect(f.frame).toBeGreaterThan(24);
  });

  it('has no turn to offer where none is enough', () => {
    const e = film({ Ann: [0, 0], Ben: [0.75, 0], Cleo: [-0.62, 0] });
    e.ok('film.camera', halved);
    const scene = new DeskScene(e.doc);
    const [s] = getShots(e.doc);
    expect(
      cutHeads(scene, s, (f) => scene.camera(s.camera!, f))
        .map((c) => c.side)
        .sort(),
    ).toEqual(['left', 'right']);
    if (turnToWholeHeads(scene, s)) expect(found(e)[0].call).toBeDefined();
    else expect(found(e)[0].call).toBeUndefined();
  });
});
