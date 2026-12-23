import { describe, expect, it } from 'vitest';
import { DeskScene, besideSeat, findWay, firstWay, isSeat, stageMarks, type Vec3 } from '../src';
import type { StageBody, WayRoom } from '../src';
import { stageRoom } from '../src/film/stage-room';
import { filmEditor } from './film-script-fixture';

const body: StageBody = {
  who: 'MILA',
  actor: '',
  person: true,
  height: 1.3,
  radius: 0.21,
  front: 0,
  back: 0,
};

/** A flat floor of 10 × 10 m with walls: boxes [x0, y0, x1, y1]. */
function floor(walls: [number, number, number, number][], ground = (_x: number, _y: number) => 0): WayRoom {
  return {
    stand: (x, y, from, step = 0.3) => {
      if (Math.abs(x) > 5 || Math.abs(y) > 5) return null;
      const z = ground(x, y);
      return Math.abs(z - from[2]) > step ? null : z;
    },
    taken: ([x, y], _yaw, b) =>
      walls.some(
        ([x0, y0, x1, y1]) =>
          Math.hypot(x - Math.max(x0, Math.min(x1, x)), y - Math.max(y0, Math.min(y1, y))) < b.radius,
      )
        ? 'wall'
        : null,
  };
}

/** The least distance of a way from a box. */
function clear(from: Vec3, points: readonly Vec3[], [x0, y0, x1, y1]: number[]): number {
  let least = Infinity;
  let p = from;
  for (const q of points) {
    for (let s = 0; s <= 40; s++) {
      const x = p[0] + ((q[0] - p[0]) * s) / 40;
      const y = p[1] + ((q[1] - p[1]) * s) / 40;
      least = Math.min(
        least,
        Math.hypot(x - Math.max(x0, Math.min(x1, x)), y - Math.max(y0, Math.min(y1, y))),
      );
    }
    p = q;
  }
  return least;
}

describe('ways through a set', () => {
  it('goes straight where nothing is in the way', () => {
    const way = findWay(floor([]), [-3, 0, 0], [3, 1, 0], body)!;
    expect(way.points).toEqual([[3, 1, 0]]);
    expect(way.length).toBeCloseTo(Math.hypot(6, 1), 3);
  });

  it('goes round a wall from corner to corner, not along the grid', () => {
    const wall: [number, number, number, number] = [-0.1, -5, 0.1, 2];
    const way = findWay(floor([wall]), [-3, 0, 0], [3, 0, 0], body)!;
    expect(way.points.length).toBeLessThanOrEqual(4);
    expect(clear([-3, 0, 0], way.points, wall)).toBeGreaterThan(0.12);
    expect(way.length).toBeLessThan(8.6);
    expect(way.points[way.points.length - 1]).toEqual([3, 0, 0]);
  });

  it('finds nothing where there is no way, and says so soon', () => {
    const t = performance.now();
    expect(findWay(floor([[-0.1, -5, 0.1, 5]]), [-3, 0, 0], [3, 0, 0], body)).toBeNull();
    expect(performance.now() - t).toBeLessThan(2000);
  });

  it('passes who stands there, but reaches whom it goes to', () => {
    const others = [{ at: [0, 0, 0] as Vec3, radius: 0.25 }];
    const past = findWay(floor([]), [-3, 0, 0], [3, 0, 0], body, others)!;
    expect(clear([-3, 0, 0], past.points, [0, 0, 0, 0])).toBeGreaterThan(0.35);
    const to = findWay(floor([]), [-3, 0, 0], [-0.2, 0, 0], body, others)!;
    expect(to.points).toHaveLength(1);
  });

  it('follows the ground, with points where it bends', () => {
    const hill = (x: number) => 0.8 * Math.exp(-x * x);
    const way = findWay(floor([], hill), [-3, 0, hill(-3)], [3, 0, hill(3)], body)!;
    expect(way.points.length).toBeGreaterThan(4);
    let p: Vec3 = [-3, 0, hill(-3)];
    for (const q of way.points) {
      const mid = [(p[0] + q[0]) / 2, (p[2] + q[2]) / 2];
      expect(Math.abs(hill(mid[0]) - mid[1])).toBeLessThan(0.06);
      p = q;
    }
  });

  it('squeezes through a gap that saves a long way round', () => {
    const walls: [number, number, number, number][] = [
      [-0.1, -4.4, 0.1, -0.17],
      [-0.1, 0.17, 0.1, 5],
    ];
    expect(findWay(floor(walls), [-1, 0, 0], [1, 0, 0], body)!.length).toBeGreaterThan(8);
    const found = firstWay(floor(walls), [[-1, 0, 0]], [[1, 0, 0]], body)!;
    expect(found.way.length).toBeLessThan(2.2);
  });

  it('takes the first place there is a way to', () => {
    const shut: [number, number, number, number][] = [
      [1, -1, 1.1, 1],
      [3, -1, 3.1, 1],
      [1, -1.1, 3.1, -1],
      [1, 1, 3.1, 1.1],
    ];
    const found = firstWay(
      floor(shut),
      [[-3, 0, 0]],
      [
        [2, 0, 0],
        [4, 0, 0],
      ],
      body,
    )!;
    expect(found.to).toEqual([4, 0, 0]);
  });

  it('sits down from before a chair, or from its side when a table is before it', () => {
    const seat: Vec3 = [0, 0, 0.45];
    const open = besideSeat(floor([]), seat, 0, 0, body);
    expect(open[0][0]).toBeCloseTo(0, 6);
    // as far before it as sitting down takes the hips back
    expect(open[0][1]).toBeLessThan(-0.2);
    expect(open[0][1]).toBeGreaterThan(-0.35);
    const table = besideSeat(floor([[-1, -1.2, 1, -0.3]]), seat, 0, 0, body);
    expect(Math.abs(table[0][0])).toBeGreaterThan(0.3);
    expect(table[0][1]).toBeGreaterThan(-0.2);
  });
});

describe('ways through the sets', () => {
  it.each([
    ['LIVING_ROOM', { kind: 'INTERIOR', variant: 'LIVING_ROOM' }],
    ['BEDROOM', { kind: 'INTERIOR', variant: 'BEDROOM' }],
    ['VILLAGE_STREET', { kind: 'VILLAGE_STREET' }],
  ])('%s: from every mark to every other', (_name, params) => {
    const e = filmEditor();
    e.ok('set.create', params);
    const set = e.doc.getFilm().sets[0];
    const room = stageRoom(e.doc, new DeskScene(e.doc, { physics: false }), set, 1);
    const places = stageMarks(e.doc, set).map((m) => ({
      name: m.name,
      at: isSeat(m) ? besideSeat(room, m.at, m.yaw, 0, body) : [m.at],
    }));
    expect(places.length).toBeGreaterThan(2);
    for (const a of places)
      for (const b of places) {
        if (a === b) continue;
        const found = firstWay(room, a.at.slice(0, 4), b.at.slice(0, 4), body);
        expect(found, `${a.name} → ${b.name}`).not.toBeNull();
      }
  });

  it('goes over a bridge, and not through a fence', () => {
    const e = filmEditor();
    e.ok('set.create', { kind: 'MOUNTAIN_VALLEY' });
    const set = e.doc.getFilm().sets[0];
    const room = stageRoom(e.doc, new DeskScene(e.doc, { physics: false }), set, 1);
    const at = (name: string) => stageMarks(e.doc, set).find((m) => m.name === name)!.at;
    const over = firstWay(room, [at('meadow')], [at('bridge')], body)!;
    expect(over).not.toBeNull();
    let p = over.from;
    for (const q of over.way.points) {
      expect(room.barred!(p, q, body.height)).toBe(false);
      p = q;
    }
  });
});
