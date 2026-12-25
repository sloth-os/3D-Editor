import { describe, expect, it } from 'vitest';
import {
  FrameState,
  swarmOrder,
  swarmPointSchema,
  swarmBatch,
  swarmLight,
  swarmOf,
  swarmSchema,
  type SwarmData,
} from '../src/index';
import { fxScene } from './fx-helpers';

const FPS = 24;
const point = (p: Record<string, unknown>) => swarmPointSchema.parse(p);
const at = (s: SwarmData, i: number, frame: number) => {
  const out = new Float64Array(4);
  swarmLight(s, i, frame, FPS, null, out);
  return [...out];
};
const middle = (s: SwarmData, frame: number, from = 0, to = s.count) => {
  const sum = [0, 0, 0];
  for (let i = from; i < to; i++) at(s, i, frame).forEach((v, c) => c < 3 && (sum[c] += v / (to - from)));
  return sum;
};
const apart = (a: number[], b: number[]) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

describe('the way of a swarm', () => {
  const s = swarmSchema.parse({
    count: 200,
    points: [
      { frame: 1, at: [0, 0, 0], form: 'REST', radius: 4, height: 0.3, wake: 20, wake_over: 60, until: 120 },
      { frame: 160, at: [0, 0, 1], form: 'RING', radius: 1, after: 30, until: 230 },
      {
        frame: 330,
        at: [10, 0, 12],
        form: 'FILL',
        radius: 0.4,
        after: 40,
        turns: 3,
        round: [10, 0],
        turn_radius: 2,
      },
    ],
  });

  it('sleeps, and wakes light after light', () => {
    const lit = (f: number) =>
      Array.from({ length: s.count }, (_, i) => at(s, i, f)[3]).filter((g) => g > 0).length;
    const counts = [10, 21, 40, 60, 81].map(lit);
    expect(counts[0]).toBe(0);
    for (let k = 1; k < counts.length; k++) expect(counts[k]).toBeGreaterThan(counts[k - 1]);
    expect(counts[4]).toBe(s.count);
  });

  it('comes out of the dark where it hovers too', () => {
    const one = swarmSchema.parse({
      count: 1,
      points: [
        { frame: 1, at: [0, 0, 0], form: 'CLOUD', radius: 0, wake: 40, until: 60 },
        { frame: 90, at: [4, 0, 1], form: 'CLOUD', radius: 0 },
      ],
    });
    expect([1, 39].map((f) => at(one, 0, f)[3])).toEqual([0, 0]);
    expect(at(one, 0, 55)[3]).toBeGreaterThan(0.3);
    expect(at(one, 0, 100)[3]).toBeGreaterThan(0.3);
  });

  it('gathers round its places at their frames', () => {
    for (let i = 0; i < s.count; i++) {
      const [x, y, z] = at(s, i, 200);
      expect(Math.hypot(x, y)).toBeGreaterThan(0.4);
      expect(Math.hypot(x, y)).toBeLessThan(1.7);
      expect(Math.abs(z - 1)).toBeLessThan(1);
      expect(apart(at(s, i, 380), [10, 0, 12])).toBeLessThan(0.9);
    }
  });

  it('flies as one ribbon: those in front first, near to its middle, round the tower', () => {
    const f = 290;
    // the first are higher up the tower than the last
    expect(middle(s, f, 0, 20)[2]).toBeGreaterThan(middle(s, f, 180, 200)[2] + 1);
    const near = Array.from({ length: 199 }, (_, i) => apart(at(s, i, f), at(s, i + 1, f)));
    expect(Math.max(...near)).toBeLessThan(2);
    // about two metres from the axis while it climbs
    const reach = Array.from({ length: 40 }, (_, k) => middle(s, 270 + k, 0, 3));
    const climbing = reach.filter((p) => p[2] > 4 && p[2] < 9);
    expect(climbing.length).toBeGreaterThan(5);
    for (const p of climbing) expect(Math.abs(Math.hypot(p[0] - 10, p[1]) - 2)).toBeLessThan(0.7);
  });

  it('streams through a window without stopping there, whatever the delays of the places', () => {
    const w = swarmSchema.parse({
      count: 150,
      points: swarmOrder([
        point({ frame: 1, at: [0, 0, 1], after: 80 }),
        point({ frame: 60, at: [6, 0, 1.5], form: 'STREAM', radius: 0.25, after: 20 }),
        point({ frame: 100, at: [10, 3, 1], radius: 1, after: 70 }),
      ]),
    });
    expect(w.points[1].after).toBeGreaterThan(40);
    for (let i = 0; i < w.count; i++) {
      let last = at(w, i, 1);
      let through = 0;
      for (let f = 1.5; f < 260; f += 0.5) {
        const now = at(w, i, f);
        expect(apart(last, now)).toBeLessThan(0.7);
        if (last[0] < 6 !== now[0] < 6) {
          through++;
          expect(Math.hypot(now[1], now[2] - 1.5)).toBeLessThan(0.75);
        }
        last = now;
      }
      expect(through).toBeLessThan(4);
      expect(through % 2).toBe(1);
    }
  });

  it('never jumps', () => {
    for (const i of [0, 57, 199])
      for (let f = 1; f < 400; f += 0.5) expect(apart(at(s, i, f), at(s, i, f + 0.5))).toBeLessThan(0.9);
  });

  it('moves, scales and stays finite with its object, and one light alone is on the place itself', () => {
    const m = [2, 0, 0, 0, 0, 2, 0, 0, 0, 0, 2, 0, 5, 0, 0, 1];
    const b = swarmBatch(s, { id: 'a', ownerId: 'a', matrix: m, frame: 380, fps: FPS, ground: null })!;
    expect(b.count).toBe(600);
    expect(b.positions.every(Number.isFinite)).toBe(true);
    expect(apart([...b.positions.subarray(0, 3)], [25, 0, 24])).toBeLessThan(2);
    const one = swarmSchema.parse({
      count: 1,
      wander: 0,
      points: [{ frame: 1, at: [1, 2, 3], form: 'FILL' }],
    });
    expect(at(one, 0, 40).slice(0, 3)).toEqual([1, 2, 3]);
  });
});

describe('fx.swarm', () => {
  const film = () => {
    const s = fxScene();
    s.doc.addObject({ type: 'EMPTY', name: 'Tower', location: [8, 0, 5] });
    return s;
  };
  const path = [
    { frame: 1, at: [0, 0, 0], form: 'REST', radius: 3, wake: 10 },
    { frame: 120, object: 'Tower', at: [0, 0, 3], form: 'CLOUD', turns: 2, round: 'Tower', turn_radius: 2 },
  ];

  it('makes a swarm with lamps that go along, says when it is where, and changes and removes it', () => {
    const { ok, run, doc } = film();
    const before = doc.listObjects().length;
    const r = ok('fx.swarm', { count: 80, path, lamps: 2 });
    expect(r.lights).toHaveLength(2);
    expect(r.way[1].at).toEqual([8, 0, 8]);
    expect(r.way[0].leaves).toBeGreaterThan(10);
    expect(r.way[1].speed).toBeGreaterThan(1);
    const lamp = (f: number) => new FrameState(doc, f).world(r.lights[0])!.slice(12, 15);
    expect(apart(lamp(1) as number[], [0, 0, 0.5])).toBeLessThan(2);
    expect(apart(lamp(170) as number[], [8, 0, 8])).toBeLessThan(1);
    // dark for as long as all sleep
    const energy = doc.listFCurves().find((c) => c.path === 'energy')!.keyframes;
    expect(energy[0].value).toBe(0);
    expect(energy[energy.length - 1].value).toBeGreaterThan(5);

    const ten = ok('fx.swarm', { swarm: r.swarm, count: 10, color: [0.2, 1, 0.4] });
    expect(ten.swarm).toBe(r.swarm);
    expect(ten.lights).toHaveLength(2);
    expect(swarmOf(doc.getObject(r.swarm)!)!.points).toHaveLength(2);
    expect(ok('fx.describe', {}).effects.map((e: any) => e.preset)).toContain('fx.swarm');
    expect(run('fx.swarm', { swarm: 'Tower' }).error).toMatch(/no swarm 'Tower'/);
    expect(run('fx.swarm', { path: [{ frame: 1, at: [0, 0, 0], turns: 1 }] }).error).toMatch(/first place/);
    ok('fx.remove', { effects: [r.swarm] });
    expect(doc.listObjects().map((o) => o.name)).toHaveLength(before);
    expect(doc.listFCurves()).toHaveLength(0);
  });

  it('keeps its lamps when it changes: who looks at one goes on looking at it', () => {
    const { ok, doc } = film();
    const r = ok('fx.swarm', { count: 80, path, lamps: 3 });
    ok('desk.actor_add', { kind: 'woman', name: 'Eva', location: [2, -3, 0] });
    ok('desk.actor_look_at', { actor: 'Eva', target: r.swarm, frame: 1 });
    const eva = doc.resolveObject('Eva')!.id;
    const followed = () =>
      Object.values(doc.getObject(eva)!.pose.bones)
        .flatMap((b) => (b.constraints ?? []).map((c) => c.target))
        .filter(Boolean);
    // the object of the swarm stays where it was made; its lamp flies
    expect(new Set(followed())).toEqual(new Set([r.lights[1]]));
    const energies = () => doc.listFCurves().filter((c) => c.path === 'energy').length;
    const more = ok('fx.swarm', {
      swarm: r.swarm,
      name: 'Sparks',
      path: [{ frame: 1, at: [4, 4, 4] }],
      lamps: 4,
    });
    expect(more.lights.slice(0, 3)).toEqual(r.lights);
    expect(doc.getObject(r.lights[0])!.name).toBe('Sparks Light 1');
    expect(new FrameState(doc, 50).world(r.lights[1])![12]).toBeCloseTo(4, 0);
    expect(energies()).toBe(4);
    const fewer = ok('fx.swarm', { swarm: r.swarm, lamps: 2 });
    expect(fewer.lights).toEqual(r.lights.slice(0, 2));
    expect(doc.getObject(r.lights[2])).toBeNull();
    expect(energies()).toBe(2);
    expect(followed()).toContain(fewer.lights[1]);
  });

  it('puts a light into somebody’s hands: among closed ones, over open ones', () => {
    const { ok, run, doc } = film();
    ok('desk.actor_add', { kind: 'woman', name: 'Eva', location: [2, -3, 0] });
    ok('desk.actor_add', { kind: 'dog', name: 'Rex', location: [4, -3, 0] });
    ok('action.apply', { actor: 'Eva', clip: 'open_hands', frame: 1 });
    const [closed, open] = [27, 71];
    const eva = doc.resolveObject('Eva')!.id;
    const palm = (frame: number, S: 'L' | 'R') => {
      const { matrix: m, length } = new FrameState(doc, frame).boneMatrix(eva, `hand.${S}`)!;
      return [0, 1, 2].map((k) => m[12 + k] + 0.55 * length * m[4 + k]);
    };
    const place = (frame: number, bone: string, more = {}) =>
      ok('fx.swarm', {
        count: 1,
        path: [{ frame, object: 'Eva', bone, form: 'FILL', radius: 0, ...more }],
      }).way[0].at as number[];
    const [l, r] = (['L', 'R'] as const).map((S) => palm(closed, S));
    expect(apart(l, r)).toBeLessThan(0.1);
    for (const p of [l, r]) expect(apart(place(closed, 'palms'), p)).toBeLessThan(0.07);
    const [ol, or] = (['L', 'R'] as const).map((S) => palm(open, S));
    const over = place(open, 'palms');
    expect(over[2] - Math.max(ol[2], or[2])).toBeGreaterThan(0.02);
    expect(Math.hypot(over[0] - (ol[0] + or[0]) / 2, over[1] - (ol[1] + or[1]) / 2)).toBeLessThan(0.05);
    expect(apart(place(open, 'palm.R'), or)).toBeLessThan(apart(place(open, 'palm.R'), ol));
    // `at` goes on from there
    expect(place(open, 'palms', { at: [0, 0, 0.5] })[2] - over[2]).toBeCloseTo(0.5, 2);
    expect(run('fx.swarm', { path: [{ frame: 1, object: 'Rex', bone: 'palms' }] }).error).toMatch(/no hands/);
    expect(run('fx.swarm', { path: [{ frame: 1, object: 'Eva', bone: 'hands' }] }).error).toMatch(
      /no bone 'hands' .*palms/,
    );
  });

  it('shows the same lights at a frame whichever way it is reached', () => {
    const s = film();
    s.ok('fx.swarm', { count: 50, path });
    for (let f = 1; f < 90; f += 11) s.at(f);
    const [a, b] = [s.at(90).sprites[0], s.cold(90).sprites[0]];
    expect(a.count).toBeGreaterThan(20);
    expect(a.key).toBe(b.key);
    expect([...a.positions]).toEqual([...b.positions]);
  });
});
