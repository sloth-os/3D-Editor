import { describe, expect, it } from 'vitest';
import { FrameState, type SceneDoc, type Vec3 } from '../src';
import { flightsOn, treadUnder, type GroundUnder } from '../src/desk/characters/tread';
import { moveActor } from '../src/desk/characters/locomotion';
import { filmGround } from '../src/sets/footing';
import { bvhOfFigure } from './mocap-fixture';
import { yardFilm, type Yard } from './film-yard-fixture';

/* Feet on what is there: treads, kerbs, slopes (docs/film-animation.md, "Feet on stairs and hills"). */

const [RUN, RISE, STEPS] = [0.3, 0.17, 6];
/** Six steps up towards −Y from y = −1.5, and a landing behind them. */
function stairs(): Yard {
  const y = yardFilm('EXT. YARD - DAY\n\nAnn goes up.');
  for (let i = 0; i < STEPS; i++) {
    const long = (STEPS - i) * RUN + 2;
    y.box(`Step ${i + 1}`, [0, -1.5 - RUN * i - long / 2, RISE * (i + 0.5)], [2, long, RISE]);
  }
  return y;
}
const TOP: Vec3 = [0, -1.5 - RUN * STEPS - 0.8, RISE * STEPS];
const UP: Vec3[] = [[0, -1.35, 0], [0, -1.5 - RUN * (STEPS - 0.5), RISE * STEPS], TOP];

/** A hill that rises towards −Y. */
const SLOPE = 0.3;
const hill = (): Yard => {
  const y = yardFilm('EXT. YARD - DAY\n\nAnn goes up.');
  const h = y.box('Hill', [0, -5, 0], [6, 12, 1]);
  y.doc.updateObject(h, { rotation_euler: [-SLOPE, 0, 0], location: [0, -5, 1.6] });
  return y;
};

/** Heel and ball of a foot, and what is under them. */
function sole(doc: SceneDoc, id: string, frame: number, S: 'L' | 'R', ground: GroundUnder) {
  const b = new FrameState(doc, frame).boneMatrix(id, `foot.${S}`)!;
  const m = b.matrix;
  const ball: Vec3 = [m[12] + m[4] * b.length, m[13] + m[5] * b.length, m[14] + m[6] * b.length];
  const under = ground(ball[0], ball[1], ball[2] + 0.1);
  return { ball, over: under === null ? null : ball[2] - under };
}

describe('feet on stairs and hills', () => {
  it('finds a whole tread for a sole, and the ball where none is long enough', () => {
    const soleOf = { heel: 0.07, ball: 0.14, tip: 0.18 };
    const stair: GroundUnder = (_x, y) => (-y < 0.5 ? 0 : 0.17 * (1 + Math.floor((-y - 0.5) / 0.3)));
    const at = treadUnder(stair, [0, -0.46, 0], [0, -1, 0], soleOf, 0.15)!;
    // it would have stood half on the edge
    expect(at.slope).toBe(0);
    expect([0, 0.17]).toContain(Math.round(at.z * 1e3) / 1e3);
    const [back, tip] = [0.46 + at.shift - 0.07, 0.46 + at.shift + 0.18];
    expect(back >= 0.499 || tip <= 0.501).toBe(true);
    const narrow: GroundUnder = (_x, y) => 0.17 * Math.floor(-y / 0.15);
    expect(treadUnder(narrow, [0, -0.07, 0], [0, -1, 0], soleOf, 0.1)).toMatchObject({ slope: 0, shift: 0 });
    // over the gaps between stones it lies on the stones
    const stones: GroundUnder = (_x, y) => (Math.abs((-y * 100) % 15) < 3 ? 0.05 : 0.1);
    expect(treadUnder(stones, [0, -0.5, 0.1], [0, -1, 0], soleOf, 0.05)!.z).toBeCloseTo(0.1, 2);
    expect(treadUnder(() => null, [0, 0, 0], [0, -1, 0], soleOf, 0.1)).toBeNull();
  });

  it('bends an ankle no further than one goes', () => {
    const steep: GroundUnder = (_x, y) => -0.7 * y;
    const t = treadUnder(steep, [0, 0, 0], [0, -1, 0], { heel: 0.07, ball: 0.14, tip: 0.18 }, 0.1)!;
    expect(t.slope).toBeCloseTo((20 * Math.PI) / 180, 5);
    expect(flightsOn(steep, 4, (s) => [0, -s, 0.7 * s])).toEqual([]);
  });

  it('goes up a stair with a foot on every tread, and none of them in the stone', () => {
    const y = stairs();
    const ann = y.actor('Ann', 'woman');
    const ground = filmGround(y.doc, 1)!;
    const r = y.ok('desk.actor_move', { actor: 'Ann', points: UP, frame_start: 1 }) as { frame_end: number };
    const trodden = new Set<number>();
    const last: Record<string, { at: Vec3; n: number }> = {};
    for (let f = 1; f <= r.frame_end; f++)
      for (const S of ['L', 'R'] as const) {
        const { ball, over } = sole(y.doc, ann, f, S, ground);
        expect(over!, `${S} at ${f}`).toBeGreaterThan(-0.01);
        const was = last[S];
        const still =
          was && Math.hypot(ball[0] - was.at[0], ball[1] - was.at[1], ball[2] - was.at[2]) < 0.004;
        last[S] = { at: ball, n: still ? was.n + 1 : 0 };
        if (last[S].n >= 3 && ball[1] < -1.5) trodden.add(Math.round((ball[2] - over!) / RISE));
      }
    expect([...trodden].sort()).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it('comes down again, and takes two treads at a time without time for each', () => {
    const y = stairs();
    const ann = y.actor('Ann', 'woman');
    y.doc.updateObject(ann, { location: TOP });
    const ground = filmGround(y.doc, 1)!;
    const down = [UP[1], UP[0], [0, -0.2, 0]] as Vec3[];
    const end = moveActor(y.doc, ann, down, { frame_start: 1, ground }).frame_end;
    const deepest = () => {
      let low = 0;
      for (let f = 1; f <= end; f++)
        for (const S of ['L', 'R'] as const) low = Math.min(low, sole(y.doc, ann, f, S, ground).over ?? 0);
      return low;
    };
    expect(deepest()).toBeGreaterThan(-0.015);
    const slow = moveActor(y.doc, ann, down, { frame_start: 1, ground });
    const fast = moveActor(y.doc, ann, down, { frame_start: 1, frame_end: 1 + 0.45 * (end - 1), ground });
    expect(slow.gait).toBe('walk');
    expect(fast.frame_end).toBeCloseTo(1 + 0.45 * (end - 1), 0);
    expect(deepest()).toBeGreaterThan(-0.04);
  });

  it('lays the soles on a hill, on the way and when they stand', () => {
    const y = hill();
    const ann = y.actor('Ann', 'woman');
    const ground = filmGround(y.doc, 1)!;
    const at = (v: number): Vec3 => [0, v, ground(0, v, 2.1 - (v + 5) * Math.tan(SLOPE))!];
    y.doc.updateObject(ann, { location: at(-2) });
    const r = moveActor(y.doc, ann, [at(-7)], { frame_start: 1, ground });
    const tipped = (f: number, S: string) => {
      const m = new FrameState(y.doc, f).boneMatrix(ann, `foot.${S}`)!.matrix;
      return m[6] / Math.hypot(m[4], m[5], m[6]);
    };
    const flat = y.actor('Bea', 'woman');
    const rest = new FrameState(y.doc, 1).boneMatrix(flat, 'foot.L')!.matrix;
    const own = Math.asin(rest[6] / Math.hypot(rest[4], rest[5], rest[6]));
    for (const S of ['L', 'R'] as const) {
      expect(Math.asin(tipped(r.frame_settled, S)) - own, S).toBeCloseTo(SLOPE, 1);
      expect(Math.abs(sole(y.doc, ann, r.frame_settled, S, ground).over!)).toBeLessThan(0.06);
    }
    for (let f = Math.round(r.frame_end * 0.4); f <= r.frame_settled; f++)
      for (const S of ['L', 'R'] as const)
        expect(sole(y.doc, ann, f, S, ground).over!, `${S} at ${f}`).toBeGreaterThan(-0.01);
  });

  it('changes nothing on level ground, and nothing on the desk', () => {
    const walk = (ground: boolean) => {
      const y = yardFilm('EXT. YARD - DAY\n\nAnn goes.');
      const ann = y.actor('Ann', 'woman');
      const at = filmGround(y.doc, 1)!;
      moveActor(
        y.doc,
        ann,
        [
          [1, -4, 0],
          [3, -5, 0],
        ],
        { frame_start: 1, ...(ground ? { ground: at } : {}) },
      );
      return y.doc.listFCurves(ann).map((c) => ({
        path: c.path,
        index: c.index,
        keys: c.keyframes.map((k) => [k.frame, Math.round(k.value * 1e9) / 1e9]),
      }));
    };
    expect(walk(true)).toEqual(walk(false));
  });

  it('film.perform walks up the stair of its set', () => {
    const y = stairs();
    y.ok('film.script_set', {
      text: 'EXT. YARD - DAY\n\nANN stands by the gate.\n\nAnn walks to the landing.\n',
    });
    y.mark('Gate', [0, 0, 0]);
    y.mark('Landing', TOP);
    const ann = y.actor('Ann', 'woman');
    y.ok('film.shots_from_script', { scene: '1' });
    y.ok('film.perform', { scene: '1' });
    const ground = filmGround(y.doc, 1)!;
    const end = y.doc.getScene().frame_end;
    const at = new FrameState(y.doc, end).world(ann)!;
    expect(at[14]).toBeCloseTo(TOP[2], 2);
    for (let f = 1; f <= end; f++)
      for (const S of ['L', 'R'] as const)
        expect(sole(y.doc, ann, f, S, ground).over ?? 0, `${S} at ${f}`).toBeGreaterThan(-0.025);
  });

  it('film.perform has somebody who waits on a hill stand on it', () => {
    const y = hill();
    const ground = filmGround(y.doc, 1)!;
    const place: Vec3 = [0, -5, ground(0, -5, 2.1)!];
    y.ok('film.script_set', {
      text: 'EXT. YARD - DAY\n\nANN stands on the hill.\n\nBEN stands on the hill, and there is nothing to be heard for a long while but the wind.\n',
    });
    y.mark('Hill', place, 90);
    const ann = y.actor('Ann', 'woman');
    y.ok('film.shots_from_script', { scene: '1' });
    y.ok('film.perform', { scene: '1' });
    const end = y.doc.getScene().frame_end;
    const under = filmGround(y.doc, 1)!;
    const at = new FrameState(y.doc, end).world(ann)!;
    const off = [Math.round(end / 2), end].flatMap((f) =>
      (['L', 'R'] as const).map((S) => sole(y.doc, ann, f, S, under).over!),
    );
    expect(under(at[12], at[13], at[14])).toBeGreaterThan(0.5);
    expect(Math.max(...off) - Math.min(...off), off.join()).toBeLessThan(0.02);
  });

  it('takes a walk recorded on a floor over a hill and up a stair', () => {
    const studio = yardFilm('INT. STUDIO - DAY');
    studio.actor('M', 'woman');
    studio.ok('desk.actor_move', { actor: 'M', points: [[0, -3.2, 0]], frame_start: 4, speed_mps: 1.1 });
    const data = bvhOfFigure(studio.doc, 'M', { from: 1, to: 84 });
    for (const [set, from] of [
      [hill(), -2],
      [stairs(), -0.6],
    ] as const) {
      const ann = set.actor('Ann', 'woman');
      const ground = filmGround(set.doc, 1)!;
      set.doc.updateObject(ann, { location: [0, from, ground(0, from, from < -1 ? 1.3 : 0)!] });
      const high = new FrameState(set.doc, 1).boneMatrix(ann, 'hips')!.matrix[14];
      set.ok('mocap.import', { data, name: 'Walk' });
      const r = set.ok('mocap.retarget', { source: 'Walk', actor: 'Ann', frame: 1, blend_in: 0 }) as {
        frame_end: number;
      };
      let sunk = 0;
      let nearest = 0;
      for (let f = 1; f <= r.frame_end; f++) {
        const over = (['L', 'R'] as const).map((S) => sole(set.doc, ann, f, S, ground).over ?? 0);
        sunk = Math.min(sunk, ...over);
        nearest = Math.max(nearest, Math.min(...over));
      }
      expect(sunk).toBeGreaterThan(-0.05);
      expect(nearest).toBeLessThan(0.12);
      const up = new FrameState(set.doc, r.frame_end).boneMatrix(ann, 'hips')!.matrix[14] - high;
      expect(up).toBeGreaterThan(0.6);
    }
  });

  it('anim.ground sets feet that stand on what the set has there', () => {
    const y = hill();
    const ann = y.actor('Ann', 'woman');
    const ground = filmGround(y.doc, 1)!;
    const z = ground(0, -5, 2.1)!;
    // across the hill: one foot higher than the other
    y.doc.updateObject(ann, { location: [0, -5, z], rotation_euler: [0, 0, Math.PI / 2] });
    const off = () => (['L', 'R'] as const).map((S) => sole(y.doc, ann, 10, S, ground).over!);
    const before = off();
    expect(Math.abs(before[0] - before[1])).toBeGreaterThan(0.03);
    const hips = () => new FrameState(y.doc, 10).boneMatrix(ann, 'hips')!.matrix[14];
    const high = hips();
    y.ok('anim.ground', { actor: 'Ann', from: 1, to: 20 });
    const after = off();
    expect(Math.abs(after[0] - after[1])).toBeLessThan(0.008);
    expect(Math.abs(hips() - high)).toBeLessThan(0.06);
    // told a height it takes that
    const r = y.ok('anim.ground', { actor: 'Ann', from: 1, to: 20, ground: z - 1, pin: false }) as {
      keys: number;
    };
    expect(r.keys).toBe(0);
  });
});
