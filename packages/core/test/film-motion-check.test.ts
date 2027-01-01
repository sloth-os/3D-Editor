import { describe, expect, it } from 'vitest';
import {
  FILM_MOTION_SEVERITY,
  filmChecks,
  filmTimeline,
  motionSteps,
  runThrough,
  type FilmFinding,
  type FilmMotionCode,
} from '../src';
import { filmEditor, type FilmEditor } from './film-script-fixture';

/* What only watching a film would show. Every fault is put into a shot of somebody who otherwise does nothing wrong. */

const FRAMES = 72;

/** One shot of somebody on the ground, from six metres away. */
function shot(idle = true, preset = 'amara'): { e: FilmEditor; id: string } {
  const e = filmEditor();
  e.doc.updateScene({ fps: 24 });
  e.ok('character.create', { preset, name: 'Ann', location: [0, 0, 0] });
  const id = e.doc.resolveObject('Ann')!.id;
  if (idle) e.ok('character.idle', { character: 'Ann', from: 1, to: FRAMES });
  e.ok('object.camera_add', { name: 'Cam', location: [0, -6, 1], rotation: [Math.PI / 2, 0, 0] });
  e.ok('desk.shot_add', { name: 'A', frame_start: 1, frame_end: FRAMES, camera: 'Cam' });
  return { e, id };
}
const watch = (e: FilmEditor): FilmFinding[] => runThrough(motionSteps(e.doc));
const keys = (
  e: FilmEditor,
  id: string,
  path: string,
  index: number,
  at: [number, number][],
  interpolation: 'LINEAR' | 'CONSTANT' = 'LINEAR',
): void =>
  void e.doc.setFCurve({
    target_type: 'object',
    target_id: id,
    path,
    index,
    extrapolation: 'CONSTANT',
    mute: false,
    keyframes: at.map(([frame, value]) => ({ frame, value, interpolation })),
  } as never);

const FAULTS: Record<FilmMotionCode, () => FilmEditor> = {
  foot_slides: () => {
    const { e, id } = shot();
    keys(e, id, 'location', 0, [
      [10, 0],
      [60, 0.8],
    ]);
    return e;
  },
  foot_sinks: () => {
    const { e, id } = shot();
    keys(e, id, 'pose.bones["hips"].location', 1, [[1, -0.08]]);
    return e;
  },
  foot_floats: () => {
    const { e, id } = shot();
    keys(e, id, 'pose.bones["hips"].location', 1, [[1, 0.2]]);
    return e;
  },
  joint_snaps: () => {
    const { e, id } = shot();
    const turns: [number, number][] = [
      [1, -0.2],
      [30, -1.4],
    ];
    keys(e, id, 'pose.bones["forearm.L"].rotation_euler', 0, turns, 'CONSTANT');
    return e;
  },
  limb_through_body: () => {
    const { e } = shot();
    e.ok('character.create', { preset: 'grandpa', name: 'Ben', location: [0.28, 0, 0] });
    return e;
  },
  hand_off_thing: () => {
    const { e } = shot();
    e.ok('mesh.primitive_cube_add', { size: 0.1, location: [0.9, -0.4, 0.9] });
    const cube = e.doc.listObjects().find((o) => o.name.startsWith('Cube'))!;
    e.doc.updateObject(cube.id, { name: 'Lantern' });
    e.ok('desk.actor_hold', { actor: 'Ann', prop: 'Lantern', frame: 30 });
    return e;
  },
  pin_missed: () => {
    const { e, id } = shot();
    e.ok('anim.pin', { actor: 'Ann', parts: ['foot.L'], from: 20, until: 50 });
    keys(e, id, 'location', 0, [
      [10, 0],
      [60, 1.6],
    ]);
    return e;
  },
  pin_lost: () => {
    const { e } = shot();
    e.ok('mesh.primitive_cube_add', { size: 0.1, location: [0.3, -0.1, 0.9] });
    const cube = e.doc.listObjects().find((o) => o.name.startsWith('Cube'))!;
    e.ok('anim.pin', { actor: 'Ann', parts: ['hand.L'], object: cube.id, from: 20, until: 50 });
    e.doc.removeObject(cube.id);
    return e;
  },
  jumps_in_shot: () => {
    const { e, id } = shot();
    keys(
      e,
      id,
      'location',
      0,
      [
        [1, 0],
        [30, 1],
      ],
      'CONSTANT',
    );
    return e;
  },
  stands_frozen: () => shot(false).e,
};

describe('film.check {motion}', () => {
  for (const [code, make] of Object.entries(FAULTS) as [FilmMotionCode, () => FilmEditor][])
    it(`finds ${code}`, () => {
      const e = make();
      const found = watch(e).filter((f) => f.code === code);
      // (two who stand in one another are both told)
      expect(found, JSON.stringify(watch(e).map((f) => f.message))).toHaveLength(
        code === 'limb_through_body' ? 2 : 1,
      );
      const [f] = found;
      expect(f.severity).toBe(FILM_MOTION_SEVERITY[code]);
      expect(f.shot).toBe(filmTimeline(e.doc).shots[0].shot.id);
      expect(f.message).toMatch(/Ann/);
      expect(f.message).toMatch(/\(shot A, scene frame/);
      expect(f.frame).toBeGreaterThanOrEqual(0);
      expect(f.frame).toBeLessThan(FRAMES);
      // what it tells to do can be done
      if (f.call) e.ok(f.call.operator, f.call.params);
      if (code === 'stands_frozen') expect(watch(e).map((x) => x.code)).not.toContain(code);
    }, 30_000);

  it('has nothing against somebody who breathes, walks, turns and stops', () => {
    const { e } = shot();
    expect(watch(e)).toEqual([]);
    e.ok('desk.actor_move', {
      actor: 'Ann',
      points: [
        [1.2, -0.6, 0],
        [-0.2, -0.8, 0],
      ],
      frame_start: 6,
    });
    expect(watch(e)).toEqual([]);
  }, 30_000);

  it('has nothing against who kneels or lies', () => {
    for (const clip of ['kneel', 'lie_down']) {
      const { e } = shot();
      e.ok('action.apply', { actor: 'Ann', clip, frame: 10 });
      expect(watch(e).map((f) => f.message)).toEqual([]);
    }
  }, 60_000);

  it('has somebody without a face breathe as well', () => {
    const e = filmEditor();
    e.ok('desk.actor_add', { kind: 'man', name: 'Ann' });
    e.ok('object.camera_add', { name: 'Cam', location: [0, -6, 1], rotation: [Math.PI / 2, 0, 0] });
    e.ok('desk.shot_add', { name: 'A', frame_start: 1, frame_end: FRAMES, camera: 'Cam' });
    const [f] = watch(e);
    expect(f.code).toBe('stands_frozen');
    e.ok(f.call!.operator, f.call!.params);
    expect(watch(e).map((x) => x.message)).toEqual([]);
  }, 30_000);

  it('leaves out who is tiny in the picture, and the shots nobody asked for', () => {
    const e = FAULTS.foot_slides();
    expect(runThrough(motionSteps(e.doc, { scenes: ['7'] }))).toEqual([]);
    const cam = e.doc.resolveObject('Cam')!;
    e.doc.updateObject(cam.id, { location: [0, -80, 1] });
    expect(watch(e)).toEqual([]);
  }, 30_000);

  it('is part of the check only where it is asked for', () => {
    const e = FAULTS.foot_slides();
    const codes = (motion?: boolean) => filmChecks(e.doc, { motion, desk: false }).map((f) => f.code);
    expect(codes()).not.toContain('foot_slides');
    expect(codes(true)).toContain('foot_slides');
    const check = () =>
      (e.ok('film.check', { motion: true, continuity: false }) as { findings: FilmFinding[] }).findings;
    const slides = check().find((f) => f.code === 'foot_slides')!;
    // ice under the feet: meant so, and told no longer
    e.ok('film.finding_accept', { code: slides.code, shot: slides.shot, says: slides.message, why: 'Ice' });
    expect(check().map((f) => f.code)).not.toContain('foot_slides');
  }, 30_000);
});
