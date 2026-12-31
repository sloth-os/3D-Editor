import { beforeAll, describe, expect, it } from 'vitest';
import {
  createOperatorRegistry,
  estimateOperator,
  FrameState,
  libraryClip,
  applyClip,
  refreshAttached,
  getShots,
  type SceneDoc,
  type Vec3,
} from '../src';
import { holdObject } from '../src/desk/characters/attach';
import { yardFilm, type Yard } from './film-yard-fixture';

/* How the acting is keyed: what one movement leaves behind for the next, holds, and what it costs. */

interface Act {
  who: string;
  frames: [number, number];
  does: string;
  by?: string;
}
const at = (doc: SceneDoc, id: string, frame: number, bone?: string): Vec3 => {
  const s = new FrameState(doc, frame);
  const m = bone ? s.boneMatrix(id, bone)!.matrix : s.world(id)!;
  return [m[12], m[13], m[14]];
};
const yawAt = (doc: SceneDoc, id: string, frame: number): number =>
  new FrameState(doc, frame).get<{ rotation_euler: Vec3 }>('object', id)!.rotation_euler[2];
/** The smallest angle between two headings. */
const turned = (a: number, b: number): number => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));
const apart = (a: Vec3, b: Vec3): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

function acted(
  action: string,
  names: readonly string[],
  more?: (y: Yard) => void,
): { y: Yard; acts: Act[]; end: number } {
  const y = yardFilm(`EXT. YARD - DAY\n\n${action}\n`);
  y.box('Gate', [6, 5, 1], [2, 0.2, 2]);
  y.box('Tower', [-9, 9, 4], [2, 2, 8]);
  y.box('Bench', [0, 3, 0.225], [2, 0.5, 0.45]);
  y.box('Ball', [1.5, -1, 0.12], [0.24, 0.24, 0.24]);
  y.mark('Gate', [6, 3.8, 0]);
  y.mark('Middle', [0, 0, 0]);
  more?.(y);
  for (const n of names) y.actor(n);
  y.ok('film.shots_from_script', { scene: '1' });
  const r = y.ok('film.perform', {}) as { scenes: { acts: Act[]; frame_end: number }[] };
  return { y, acts: r.scenes[0].acts, end: r.scenes[0].frame_end };
}

describe('one movement after the other', () => {
  it('stays turned where somebody turned to after a walk', () => {
    const { y, acts, end } = acted(
      'ANNA stands by the bench. BEN stands by the gate.\n\nBen walks over to the ball.\n\nBen looks at the tower.\n\nBEN\nIt is so high from here, Anna. So very high.',
      ['Anna', 'Ben'],
    );
    const ben = y.id('Ben');
    const walk = acts.find((a) => a.who === 'BEN' && a.does.startsWith('walks'))!;
    const turns = acts.filter(
      (a) => a.who === 'BEN' && a.does.startsWith('turns') && a.frames[0] >= walk.frames[1],
    );
    expect(turns.length).toBeGreaterThan(0);
    turns.forEach((t, i) => {
      const to = (Number(/-?[\d.]+/.exec(t.does)![0]) * Math.PI) / 180;
      const until = turns[i + 1]?.frames[0] ?? end;
      for (let f = t.frames[1]; f <= until; f += 6)
        expect(turned(yawAt(y.doc, ben, f), to), `${t.does} at ${f}`).toBeLessThan(0.2);
    });
  });

  it('gets up from a seat at a table beside the seat, when there is no room before it', () => {
    const { y, acts } = acted(
      'ANNA sits on the stool.\n\nAnna gets up.\n\nANNA\nEnough.',
      ['Anna'],
      (yard) => {
        yard.box('Stool', [4, -4, 0.225], [0.4, 0.4, 0.45]);
        yard.box('Table', [4, -4.7, 0.36], [1.4, 0.9, 0.72]);
        yard.mark('Seat Stool', [4, -4, 0.45]);
      },
    );
    const rise = acts.find((a) => a.does === 'gets up')!;
    const feet = at(y.doc, y.id('Anna'), rise.frames[1] + 2);
    // neither in the stool nor in the table
    expect(Math.abs(feet[0] - 4)).toBeGreaterThan(0.3);
    const { findings } = y.ok('film.check', {}) as { findings: { code: string; message: string }[] };
    expect(findings.filter((f) => f.code === 'stands_inside').map((f) => f.message)).toEqual([]);
  });

  it('lets the arm come down again after it held something out', () => {
    const { y, acts, end } = acted(
      'ANNA and BEN stand by the bench. Ben holds a BALL.\n\nBen gives Anna the ball.\n\nANNA\nThank you. I will take good care of it, I promise you that.',
      ['Anna', 'Ben'],
    );
    const ben = y.id('Ben');
    const gives = acts.find((a) => a.who === 'BEN' && a.does.startsWith('pose offer'))!;
    const low = (f: number) => at(y.doc, ben, f, 'upper_arm.R')[2] - at(y.doc, ben, f, 'hand.R')[2];
    expect(low(gives.frames[1] - 12)).toBeLessThan(0.35);
    expect(low(end)).toBeGreaterThan(0.42);
  });

  it('keeps everybody alive to the end of a long scene', () => {
    const line = 'So I said to him that nobody ever comes here in the winter, and he laughed. ';
    const { y, end } = acted(`ANNA and BEN stand by the bench.\n\nANNA\n${line.repeat(4)}`, ['Anna', 'Ben']);
    expect(end).toBeGreaterThan(24 * 14);
    const ben = y.id('Ben');
    // who only listens moves a little in every two seconds
    for (let f = 1; f + 48 <= end; f += 48) {
      const places = [0, 12, 24, 36, 48].map((d) => at(y.doc, ben, f + d, 'head'));
      const moved = Math.max(...places.map((p) => apart(p, places[0])));
      expect(moved, `from frame ${f}`).toBeGreaterThan(5e-4);
      expect(moved, `from frame ${f}`).toBeLessThan(0.25);
    }
  });
});

describe('hands at the things themselves', () => {
  const y = () => {
    const y = yardFilm(
      'EXT. YARD - DAY\n\nANNA stands.\n\nAnna takes the lantern from the shelf and goes to the lever.\n\nShe shakes the lever.\n',
    );
    y.box('Shelf', [2, -2, 0.5], [0.8, 0.4, 1]);
    y.box('Lantern', [2, -2, 1.15], [0.12, 0.12, 0.3]);
    y.box('Lever', [-2, 1.6, 0.55], [0.05, 0.05, 1.1]);
    y.mark('Middle', [0, 0, 0]);
    y.actor('Anna');
    y.ok('film.shots_from_script', { scene: '1' });
    const [scene] = (y.ok('film.perform', {}) as { scenes: { acts: Act[]; warnings?: string[] }[] }).scenes;
    return { y, acts: scene.acts };
  };
  let made: ReturnType<typeof y>;
  beforeAll(() => (made = y()));

  it('lift a lantern off a shelf by its handle and bring it before the body', () => {
    const { doc, id } = made.y;
    const [anna, lantern] = [id('Anna'), id('Lantern')];
    const reach = made.acts.find((a) => a.does === 'pose reach, hands at Lantern')!;
    const grab = made.acts.find((a) => a.does.startsWith('takes Lantern'))!.frames[0];
    expect(grab).toBeGreaterThan(reach.frames[0]);
    expect(grab).toBeLessThan(reach.frames[1]);
    const lay = at(doc, lantern, 1);
    const hand = (f: number) => at(doc, anna, f, 'hand.R');
    // at the top of it, where it stood
    expect(Math.abs(hand(grab)[2] - (lay[2] + 0.15))).toBeLessThan(0.12);
    expect(apart(at(doc, lantern, grab), lay)).toBeLessThan(0.05);
    // first up and off, never through the board it stood on
    for (let f = grab; f <= grab + 5; f++)
      expect(at(doc, lantern, f)[2], `at ${f}`).toBeGreaterThan(lay[2] - 0.02);
    // and on the way to where it is carried the arm does not go down beside the leg
    const carried = hand(reach.frames[1] + 6)[2];
    for (let f = grab; f <= reach.frames[1] + 6; f++)
      expect(hand(f)[2], `at ${f}`).toBeGreaterThan(carried - 0.06);
    expect(carried).toBeGreaterThan(0.85);
  });

  it('close round the lever that is shaken', () => {
    const { doc, id } = made.y;
    const anna = id('Anna');
    const shakes = made.acts.find((a) => a.does.startsWith('shake_lever'))!;
    expect(shakes.does).toContain('hands at Lever');
    const f = Math.round((shakes.frames[0] + shakes.frames[1]) / 2);
    const [x, , z] = at(doc, anna, f, 'hand.L');
    expect(Math.hypot(x + 2, at(doc, anna, f, 'hand.L')[1] - 1.6)).toBeLessThan(0.16);
    expect(z).toBeLessThan(1.15);
  });
});

describe('something in a hand', () => {
  let y: Yard;
  let ben: string;
  let ball: string;
  beforeAll(() => {
    y = yardFilm('EXT. YARD - DAY\n\nBEN stands.\n');
    y.box('Ball', [0.1, -0.35, 1.2], [0.1, 0.1, 0.1]);
    ben = y.actor('Ben');
    ball = y.id('Ball');
  });
  const lift = (f: number) => at(y.doc, ben, f, 'hand.R')[2];

  it('glides into it, or comes there by itself', () => {
    const { doc } = y;
    const lay = at(doc, ball, 1);
    holdObject(doc, ben, ball, { frame: 40, release_frame: 90 });
    expect(apart(at(doc, ball, 37), lay)).toBeGreaterThan(0.01);
    holdObject(doc, ben, ball, { frame: 40, release_frame: 90, glide: 0 });
    expect(apart(at(doc, ball, 39), lay)).toBeLessThan(1e-3);
    expect(apart(at(doc, ball, 60), at(doc, ben, 60, 'hand.R'))).toBeLessThan(0.25);
  });

  it('is carried before the body, but not while a movement uses the arm', () => {
    const { doc } = y;
    applyClip(doc, ben, libraryClip('wave')!, { frame: 60, layer: 'upper' });
    holdObject(doc, ben, ball, { frame: 40, release_frame: 170, glide: 0 });
    refreshAttached(doc, ben);
    const carried = [lift(50), lift(75), lift(150)];
    // the hand stays where a thing is carried, whatever the clip does
    expect(Math.max(...carried) - Math.min(...carried)).toBeLessThan(0.12);
    holdObject(doc, ben, ball, { frame: 40, release_frame: 170, glide: 0, free: [[60, 100]] });
    refreshAttached(doc, ben);
    const free = Math.max(...[70, 75, 80, 85].map(lift));
    expect(free).toBeGreaterThan(Math.max(...carried) + 0.2);
    // before and after it is carried again
    expect(Math.abs(lift(50) - carried[0])).toBeLessThan(0.03);
    expect(Math.abs(lift(150) - carried[2])).toBeLessThan(0.03);
    // the thing goes with the hand all the time
    for (const f of [50, 75, 85, 110, 150])
      expect(apart(at(doc, ball, f), at(doc, ben, f, 'hand.R')), `at ${f}`).toBeLessThan(0.25);
  });
});

describe('what it costs', () => {
  const TEXT =
    'ANNA and BEN stand by the bench. A BALL lies on the ground.\n\nAnna walks to the ball and picks it up.\n\n' +
    'ANNA\nLook what I found.\n\nBen runs to the gate.\n\nBEN\nThrow it over here!\n\nAnna throws the ball to Ben.\n\n' +
    'Ben catches the ball. He laughs.\n\nAnna walks to the bench and sits down.';
  const keysOf = (doc: SceneDoc) => doc.listFCurves().reduce((n, c) => n + c.keyframes.length, 0);

  it('is estimated above what is written, and not far above it', () => {
    const y = yardFilm(`EXT. YARD - DAY\n\n${TEXT}\n`);
    y.box('Gate', [6, 5, 1], [2, 0.2, 2]);
    y.box('Bench', [0, 3, 0.225], [2, 0.5, 0.45]);
    y.box('Ball', [1.5, -1, 0.12], [0.24, 0.24, 0.24]);
    y.mark('Gate', [6, 3.8, 0]);
    y.mark('Middle', [0, 0, 0]);
    y.actor('Anna');
    y.actor('Ben');
    const reg = createOperatorRegistry();
    const costOf = (operator: string, params: object) =>
      estimateOperator(operator, y.ctx, reg.parseParams(operator, params))!;
    // the shots, whose times are those of what people do in them
    const planned = costOf('film.shots_from_script', { scene: '1' });
    y.ok('film.shots_from_script', { scene: '1' });
    expect(planned.keyframes!).toBeGreaterThanOrEqual(keysOf(y.doc));
    expect(planned.objects!).toBeGreaterThanOrEqual(getShots(y.doc).length);
    const estimate = (params: object) => costOf('film.perform', params);
    const said = estimate({});
    // telling only writes nothing
    expect(estimate({ apply: false })).toMatchObject({ addedStoredBytes: 0 });
    expect(estimate({ apply: false }).keyframes ?? 0).toBe(0);
    const before = keysOf(y.doc);
    y.ok('film.perform', {});
    const written = keysOf(y.doc) - before;
    expect(getShots(y.doc).length).toBeGreaterThan(5);
    expect(written).toBeGreaterThan(3000);
    expect(said.keyframes!).toBeGreaterThanOrEqual(written);
    expect(said.keyframes!).toBeLessThan(8 * written);
  });
});
