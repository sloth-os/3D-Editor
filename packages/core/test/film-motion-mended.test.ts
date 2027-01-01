import { describe, expect, it } from 'vitest';
import {
  FrameState,
  motionSteps,
  quatFromEuler,
  runThrough,
  type FilmFinding,
  type ObjectData,
  type SceneDoc,
  type Vec3,
} from '../src';
import { easeSnaps } from '../src/clips/act/ease';
import { DeskScene } from '../src/desk/layout';
import { aboardOf } from '../src/film/aboard';
import { filmEditor } from './film-script-fixture';
import { yardFilm, type Yard } from './film-yard-fixture';

/* What the check of movement found in films, mended where the movement is made: each of these was a finding once. */

interface Act {
  who: string;
  frames: [number, number];
  does: string;
}
const watch = (doc: SceneDoc): FilmFinding[] => runThrough(motionSteps(doc));
const at = (doc: SceneDoc, id: string, bone: string, frame: number): Vec3 => {
  const m = new FrameState(doc, frame).boneMatrix(id, bone)!.matrix;
  return [m[12], m[13], m[14]];
};
const turn = (a: Readonly<Vec3>, b: Readonly<Vec3>): number => {
  const [p, q] = [quatFromEuler(a), quatFromEuler(b)];
  const dot = Math.abs(p.reduce((n, v, i) => n + v * q[i], 0));
  return (2 * Math.acos(Math.min(1, dot)) * 180) / Math.PI;
};
const bone = (doc: SceneDoc, id: string, name: string, frame: number): Vec3 =>
  new FrameState(doc, frame).get<ObjectData>('object', id)!.pose.bones[name].rotation_euler as Vec3;

function acted(action: string, more?: (y: Yard) => void): { y: Yard; anna: string; acts: Act[] } {
  const y = yardFilm(`EXT. YARD - DAY\n\n${action}\n`);
  y.box('Gate', [3, 5, 1], [2, 0.2, 2]);
  y.mark('Gate', [3, 3.8, 0]);
  y.mark('Middle', [0, 0, 0]);
  more?.(y);
  y.ok('character.create', { preset: 'mira', name: 'Anna', location: [0, 0, 0] });
  y.ok('film.shots_from_script', { scene: '1' });
  const r = y.ok('film.perform', {}) as { scenes: { acts: Act[] }[] };
  return { y, anna: y.id('Anna'), acts: r.scenes[0].acts };
}

describe('arms that are solved frame by frame', () => {
  const pose = (x: number) => ({ rot: { 'forearm.L': [x, 0, 0] as Vec3, spine: [x, 0, 0] as Vec3 } });

  it('spread a step over the frames beside it, and keep their first and last pose', () => {
    const poses = Array.from({ length: 20 }, (_, i) => pose(i < 10 ? 0 : 1));
    easeSnaps(poses, 1 / 24);
    const turns = poses.slice(1).map((p, i) => turn(poses[i].rot['forearm.L'], p.rot['forearm.L']));
    expect(Math.max(...turns)).toBeLessThan(16);
    expect(turns.reduce((a, b) => a + b, 0)).toBeCloseTo(180 / Math.PI, 0);
    expect(poses[0].rot['forearm.L']).toEqual([0, 0, 0]);
    expect(poses[19].rot['forearm.L']).toEqual([1, 0, 0]);
    // a back is no arm: nothing is solved there
    expect(poses[9].rot.spine[0]).toBe(0);
  });

  it('leave a quick movement that is meant as it is', () => {
    const poses = Array.from({ length: 20 }, (_, i) => pose(1.2 * Math.sin(i / 3)));
    const before = structuredClone(poses);
    easeSnaps(poses, 1 / 24);
    expect(poses).toEqual(before);
  });
});

describe('film.perform', () => {
  it('has who turns at the end of a way step round, once their feet are down', { timeout: 60_000 }, () => {
    const { y, anna, acts } = acted(
      'ANNA stands in the middle.\n\nAnna walks to the gate.\n\nAnna looks at the tower.\n\nANNA\nSo high. Who would climb up there at night?',
      (t) => void t.box('Tower', [-9, -3, 4], [2, 2, 8]),
    );
    const turns = acts.find((a) => a.does.startsWith('turns'))!;
    expect(turns, JSON.stringify(acts.map((a) => a.does))).toBeTruthy();
    const slides = watch(y.doc).filter((f) => /^(?:foot_|joint_)/.test(f.code));
    expect(slides.map((f) => f.message)).toEqual([]);
    // each foot leaves the ground on the way round
    const [from, to] = turns.frames;
    for (const foot of ['foot.L', 'foot.R']) {
      const heights = Array.from({ length: to - from + 20 }, (_, i) => at(y.doc, anna, foot, from + i)[2]);
      expect(Math.max(...heights) - Math.min(...heights), foot).toBeGreaterThan(0.015);
    }
  });

  it('bends the back along with the hand that reaches, not at once', { timeout: 60_000 }, () => {
    const { y, anna, acts } = acted(
      'ANNA stands by the table.\n\nAnna takes the lamp from the table.',
      (t) => {
        t.box('Table', [0, 1.2, 0.4], [1.2, 0.7, 0.8]);
        t.box('Lamp', [0.1, 1.35, 0.9], [0.12, 0.12, 0.2]);
        t.mark('Table', [0, 0.55, 0]);
      },
    );
    const reach = acts.find((a) => /hands at Lamp/.test(a.does))!;
    expect(reach, JSON.stringify(acts.map((a) => a.does))).toBeTruthy();
    for (let f = reach.frames[0]; f < reach.frames[1]; f++)
      for (const b of ['spine', 'chest', 'neck'])
        expect(turn(bone(y.doc, anna, b, f), bone(y.doc, anna, b, f + 1)), `${b} at ${f}`).toBeLessThan(15);
  });

  it('goes on the same when it acts a film anew', { timeout: 120_000 }, () => {
    const { y, anna } = acted(
      'ANNA stands by the table.\n\nAnna looks at the gate.\n\nAnna takes the lamp from the table.\n\nAnna walks to the gate.',
      (t) => {
        t.box('Table', [0, 1.2, 0.5], [1.2, 0.7, 1]);
        t.box('Lamp', [0.1, 1.2, 1.1], [0.12, 0.12, 0.2]);
        t.mark('Table', [0, 0.55, 0]);
      },
    );
    const looks = (): number[] =>
      Array.from({ length: 40 }, (_, i) =>
        new FrameState(y.doc, 1 + i * 6)
          .get<ObjectData>('object', anna)!
          .pose.bones.head.constraints!.filter((c) => c.name.startsWith('Look ') && c.name !== 'Look Limit')
          .reduce((n, c) => n + c.influence, 0),
      );
    const first = looks();
    y.ok('film.perform', { replace: true });
    const again = looks();
    again.forEach((v, i) => expect(v, `at ${1 + i * 6}`).toBeCloseTo(first[i], 2));
  });
});

describe('clips of the library', () => {
  it('lift a foot that goes somewhere else', () => {
    const e = filmEditor();
    e.doc.updateScene({ fps: 24 });
    e.ok('character.create', { preset: 'amara', name: 'Ann', location: [0, 0, 0] });
    const id = e.doc.resolveObject('Ann')!.id;
    e.ok('action.apply', { actor: 'Ann', clip: 'idle_shift', frame: 1, until: 240 });
    for (const foot of ['foot.L', 'foot.R'])
      for (let f = 2; f < 240; f++) {
        const [a, b] = [at(e.doc, id, foot, f - 1), at(e.doc, id, foot, f)];
        const went = Math.hypot(a[0] - b[0], a[1] - b[1]);
        if (went > 0.006)
          expect(Math.max(a[2], b[2]), `${foot} at ${f}`).toBeGreaterThan(at(e.doc, id, foot, 1)[2] + 0.003);
      }
  });
});

describe('who swings', () => {
  it('is no less aboard, and no more, than before', { timeout: 60_000 }, () => {
    const { y, anna } = acted('ANNA stands in the middle.\n\nAnna walks to the gate.');
    expect(y.doc.getObject(anna)!.nla_tracks!.length).toBeGreaterThan(0);
    expect(aboardOf(new DeskScene(y.doc), anna, 10)).toBeNull();
    // the keys of their way are still read as they are, without working out the whole figure
    expect(new DeskScene(y.doc).channel(anna, 'location', 1, 10)).not.toBeNull();
  });
});
