import { describe, expect, it } from 'vitest';
import {
  findWay,
  FrameState,
  getShots,
  setShots,
  type Mat4,
  type SceneDoc,
  type StageBody,
  type Vec3,
} from '../src';
import { reacher } from '../src/clips/act/goals';
import { scene } from './character-fixture';
import { yardFilm, type Yard } from './film-yard-fixture';

/* No limb of anybody who acts is somewhere else from one frame to the next, and none takes an odd way. */

/** Degrees a bone (or the whole body) turns from one matrix to the next. */
function between(a: Readonly<Mat4>, b: Readonly<Mat4>): number {
  let trace = 0;
  for (const c of [0, 4, 8]) {
    const [l, m] = [a, b].map((x) => Math.hypot(x[c], x[c + 1], x[c + 2]));
    for (const r of [0, 1, 2]) trace += (a[c + r] * b[c + r]) / (l * m);
  }
  return (Math.acos(Math.max(-1, Math.min(1, (trace - 1) / 2))) * 180) / Math.PI;
}

/** The most a bone turns from one frame to the next, and when. */
function fastest(doc: SceneDoc, id: string, bone: string | null, from: number, to: number): [number, number] {
  let worst: [number, number] = [0, from];
  let last: Readonly<Mat4> | null = null;
  for (let f = from; f <= to; f++) {
    const s = new FrameState(doc, f);
    const m = bone ? s.boneMatrix(id, bone)!.matrix : s.world(id)!;
    if (last) {
      const by = between(last, m);
      if (by > worst[0]) worst = [by, f];
    }
    last = m;
  }
  return worst;
}

interface Act {
  who: string;
  frames: [number, number];
  does: string;
}

function acted(
  action: string,
  names: readonly string[],
  build: (y: Yard) => void,
  shots = {},
): { y: Yard; acts: Act[] } {
  const y = yardFilm(`EXT. YARD - DAY\n\n${action}\n`);
  build(y);
  for (const n of names) y.actor(n);
  y.ok('film.shots_from_script', { scene: '1', ...shots });
  const r = y.ok('film.perform', {}) as { scenes: { acts: Act[] }[] };
  return { y, acts: r.scenes[0].acts };
}

describe('hands', () => {
  it.each(['mila', 'otto'])('lie flat on the thighs of %s, who sits, and do not jump', (preset) => {
    const s = scene();
    const { character: id } = s.create({ preset });
    s.run('desk.actor_pose', { actor: id, pose: 'sit', frame: 1 });
    s.run('action.apply', { actor: id, clip: 'sit_idle', frame: 20, until: 170 });
    for (const bone of ['hand.L', 'hand.R', 'forearm.L', 'forearm.R'])
      expect(fastest(s.doc, id, bone, 20, 170)[0], bone).toBeLessThan(15);
    // into the leg, whose front is towards −Y
    const { places } = reacher(s.doc, id).body;
    for (const place of ['thigh.L', 'thigh.R', 'knee.L', 'knee.R'])
      expect(places.get(place)!.palm![1], place).toBeGreaterThan(0.9);
  });

  it('goes across the body with the chest', () => {
    const s = scene();
    const { character: id } = s.create({ preset: 'mila' });
    const point: Vec3 = [0.3, -0.25, 0.95];
    s.run('anim.reach', { actor: id, hand: 'right', point, frame: 30, until: 36, look: 0 });
    const bone = (name: string, frame: number): Readonly<Mat4> =>
      new FrameState(s.doc, frame).boneMatrix(id, name)!.matrix;
    // the left shoulder is behind the right one
    const [l, r] = ['upper_arm.L', 'upper_arm.R'].map((n) => bone(n, 30));
    expect(l[13] - r[13]).toBeGreaterThan(0.14);
    expect(fastest(s.doc, id, 'upper_arm.R', 1, 60)[0]).toBeLessThan(18);
  });
});

describe('feet', () => {
  it('go round a low table, not over it', () => {
    const body: StageBody = {
      who: 'MILA',
      actor: '',
      person: true,
      height: 1.3,
      radius: 0.14,
      front: 0,
      back: 0,
    };
    const on = (x: number, y: number): boolean => Math.abs(x) < 2 && Math.abs(y) < 0.45;
    const room = {
      stand: (x: number, y: number, from: Readonly<Vec3>, step = 0.3) => {
        const z = on(x, y) ? 0.4 : 0;
        return Math.abs(z - from[2]) > step ? null : z;
      },
      // who stands on the table stands free
      taken: ([x, y, z]: Readonly<Vec3>, _yaw: number, b: StageBody) =>
        z < 0.2 && Math.hypot(Math.max(0, Math.abs(x) - 2), Math.max(0, Math.abs(y) - 0.45)) < b.radius
          ? 'table'
          : null,
    };
    const way = findWay(room, [0, -1.2, 0], [0.1, 1.2, 0], body)!;
    expect(Math.max(...way.points.map((p) => p[2]))).toBe(0);
    expect(way.length).toBeGreaterThan(4);
  });

  it('turn somebody round before a short way in as many steps as it takes', () => {
    const { y, acts } = acted(
      'BEN stands by the gate.\n\nBen looks at the tower.\n\nBen walks to the ball.\n\nBen looks at the tower.',
      ['Ben'],
      (yard) => {
        yard.box('Gate', [0, 2, 1], [2, 0.2, 2]);
        yard.box('Tower', [0, 9, 4], [2, 2, 8]);
        yard.box('Ball', [0, -0.9, 0.12], [0.24, 0.24, 0.24]);
        yard.mark('Gate', [0, 0.6, 0], 180);
      },
    );
    const walk = acts.find((a) => a.does.startsWith('walks'))!;
    const [by, frame] = fastest(y.doc, y.id('Ben'), null, walk.frames[0], walk.frames[1]);
    expect(by, `frame ${frame}`).toBeLessThan(20);
  });
});

describe('heads', () => {
  it('let go of somebody who passes behind the back', () => {
    const { y, acts } = acted(
      'BEN stands in the middle. ANNA stands by the gate.\n\nAnna walks to the tower. Ben looks at Anna.',
      ['Ben', 'Anna'],
      (yard) => {
        yard.box('Gate', [-5, 3, 1], [0.2, 2, 2]);
        yard.box('Tower', [6, 3, 4], [1, 1, 8]);
        yard.mark('Middle', [0, 0, 0]);
        yard.mark('Gate', [-4, 2, 0], 90);
        yard.mark('Tower', [4, 2, 0], 90);
      },
      { cameras: 'NONE' },
    );
    const walk = acts.find((a) => a.who === 'ANNA' && a.does.startsWith('walks'))!;
    const last = getShots(y.doc).at(-1)!.frame_end;
    const [by, frame] = fastest(
      y.doc,
      y.id('Ben'),
      'head',
      walk.frames[0],
      Math.min(last, walk.frames[1] + 30),
    );
    expect(by, `frame ${frame}`).toBeLessThan(25);
  });
});

describe('the ground', () => {
  it('has nobody sunk into it who is about to sit down', () => {
    const { y, acts } = acted(
      'ANNA stands by the gate.\n\nAnna sits down on the bench.\n\nANNA\nAt last.',
      ['Anna'],
      (yard) => {
        yard.box('Gate', [4, 1, 1], [0.2, 2, 2]);
        yard.box('Bench', [0, 0.16, 0.16], [2, 1, 0.32]);
        yard.mark('Gate', [3.4, 0, 0]);
        yard.mark('Seat Bench', [0, 0, 0.32]);
      },
    );
    // a shot that shows nothing but the way down
    const [from, to] = acts.find((a) => a.does === 'sits down')!.frames;
    const shots = getShots(y.doc);
    const shot = shots.find((x) => x.frame_start <= from && x.frame_end >= to)!;
    for (let f = from; f < to; f += 3) {
      setShots(y.doc, [{ ...shot, frame_start: f, frame_end: f + 3 }]);
      const { findings } = y.ok('film.check', {}) as { findings: { code: string; message: string }[] };
      expect(findings.filter((x) => x.code === 'off_ground').map((x) => x.message)).toEqual([]);
    }
  });
});
