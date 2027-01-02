import type { Vec3 } from '../math/types';
import type { StageBody, StageRoom } from './stage-plan';

/*
 * The way somebody goes through a set: round what is in the way and past who stands there, over the ground
 * as it is. A search over a grid (A*), pulled straight afterwards, so that they walk from corner to corner and
 * not along its cells.
 */

/** A way from where somebody stands. */
export interface StageWay {
  /** Where it leads through, without where it begins; the heights follow the ground. */
  points: Vec3[];
  /** Metres; where it is as steep as stairs it counts for more, as a step for every tread takes its time. */
  length: number;
}

/** Somebody, or something, that stands in the room besides what the room knows. */
export interface InTheWay {
  at: Readonly<Vec3>;
  radius: number;
}

/** Size of a cell (m) for short ways, and how many cells a way is at most looked at for. */
const CELL_M = 0.2;
const CELLS_MOST = 9000;
/** Ways longer than this many cells get larger ones. */
const CELLS_LONG = 70;
/** How much more a cell costs with something close to it: people keep off tables and walls when they can. */
const NARROW = 0.7;
/** The most one step up or down is (m), and what steps over half of that cost, in cells: a crate is walked round. */
const STEP_M = 0.32;
const STEP_COST = 5;
/** How much more the search trusts the straight line: it finds a way sooner, a little longer at times. */
const HASTE = 1.25;
/** How steep ground may be over larger cells than the smallest (rise for run): a hill, not a table in a room. */
const STEEP = 1.1;
/** Heights nearer to the straight line than this need no point of their own (m). */
const FLAT_M = 0.025;

/** What a way needs to know of a room. */
export type WayRoom = Pick<StageRoom, 'stand' | 'taken' | 'barred'>;

interface Cell {
  i: number;
  j: number;
  z: number;
  /** Cost factor; 0: nobody can be there. */
  cost: number;
}

/**
 * The way from `from` to `to` for a body, null when there is none. Both ends are where somebody can be, whatever
 * is near them: before a chair, at a table.
 */
export function findWay(
  room: WayRoom,
  from: Readonly<Vec3>,
  to: Readonly<Vec3>,
  body: StageBody,
  others: readonly InTheWay[] = [],
): StageWay | null {
  const far = Math.hypot(to[0] - from[0], to[1] - from[1]);
  if (far < 1e-3) return { points: [], length: 0 };
  const size = Math.min(0.5, Math.max(CELL_M, far / CELLS_LONG));
  // the grid lies along the way, so that it ends in a cell
  const n = Math.max(1, Math.round(far / size));
  const [ux, uy] = [(to[0] - from[0]) / n, (to[1] - from[1]) / n];
  const step = far / n;
  const place = (i: number, j: number): [number, number] => [
    from[0] + ux * i - uy * j,
    from[1] + uy * i + ux * j,
  ];
  // an animal's length does not turn with every cell: it is tried along the way
  const yaw = Math.atan2(ux, -uy);
  const near = (x: number, y: number, p: Readonly<Vec3>, r: number): boolean =>
    Math.hypot(x - p[0], y - p[1]) < r;
  const ends = (x: number, y: number): boolean =>
    near(x, y, from, body.radius) || near(x, y, to, body.radius);
  /** Whoever stands within reach of an end is met there. */
  const stand = others.filter((o) => Math.min(dist(o.at, from), dist(o.at, to)) > o.radius);
  const rise = Math.max(STEP_M, STEEP * step);
  const cells = new Map<string, Cell>();
  const cellAt = (i: number, j: number, z: number): Cell => {
    const key = `${i},${j}`;
    let c = cells.get(key);
    if (c) return c;
    const [x, y] = place(i, j);
    c = { i, j, z, cost: 0 };
    cells.set(key, c);
    const here = room.stand(x, y, [x, y, z], rise);
    if (here === null) {
      if (i === 0 && j === 0) c.cost = 1;
      else if (i === n && j === 0) Object.assign(c, { z: to[2], cost: 1 });
      return c;
    }
    c.z = here;
    if (ends(x, y)) c.cost = 1;
    else if (stand.some((o) => near(x, y, o.at, o.radius + body.radius))) c.cost = 0;
    else if (!room.taken([x, y, here], yaw, body)) {
      const wide = { ...body, radius: body.radius + 0.18 };
      const tight =
        stand.some((o) => near(x, y, o.at, o.radius + wide.radius)) || !!room.taken([x, y, here], yaw, wide);
      c.cost = tight ? 1 + NARROW : 1;
    }
    return c;
  };

  const feet = (c: Cell): Vec3 => [...place(c.i, c.j), c.z];
  /** Whether one goes from a cell to the next: no fence between them, no wall. */
  const joined = (a: Cell, b: Cell): boolean =>
    Math.abs(a.z - b.z) <= rise && !room.barred?.(feet(a), feet(b), body.height);

  const start = cellAt(0, 0, from[2]);
  start.z = from[2];
  const known = new Map<Cell, { cost: number; before: Cell | null; done: boolean }>([
    [start, { cost: 0, before: null, done: false }],
  ]);
  const heap = new Heap();
  const rest = (c: Cell): number => {
    const [a, b] = [Math.abs(n - c.i), Math.abs(c.j)];
    return HASTE * (Math.max(a, b) + (Math.SQRT2 - 1) * Math.min(a, b));
  };
  heap.push(start, rest(start));
  let goal: Cell | null = null;
  while (cells.size < CELLS_MOST) {
    const c = heap.pop();
    if (!c) break;
    const k = known.get(c)!;
    if (k.done) continue;
    k.done = true;
    if (c.i === n && c.j === 0) {
      goal = c;
      break;
    }
    for (let di = -1; di <= 1; di++)
      for (let dj = -1; dj <= 1; dj++) {
        if (!di && !dj) continue;
        const next = cellAt(c.i + di, c.j + dj, c.z);
        if (!next.cost) continue;
        // not through the corner of something
        if (di && dj && !(cellAt(c.i + di, c.j, c.z).cost && cellAt(c.i, c.j + dj, c.z).cost)) continue;
        const up = Math.abs(next.z - c.z) > Math.min(0.5 * STEP_M + 0.5 * step, 0.8 * rise) ? STEP_COST : 0;
        const cost = k.cost + (di && dj ? Math.SQRT2 : 1) * ((c.cost + next.cost) / 2) + up;
        const was = known.get(next);
        if ((was && was.cost <= cost + 1e-9) || !joined(c, next)) continue;
        known.set(next, { cost, before: c, done: false });
        heap.push(next, cost + rest(next));
      }
  }
  if (!goal) return null;
  const trail: Cell[] = [];
  for (let c: Cell | null = goal; c; c = known.get(c)!.before) trail.unshift(c);

  /** Whether the straight way between two cells is free, and not closer to things than the trail. */
  const straight = (a: Cell, b: Cell): boolean => {
    const steps = Math.ceil(2 * Math.hypot(b.i - a.i, b.j - a.j));
    let before = a;
    const most = Math.max(a.cost, b.cost, 1);
    for (let s = 1; s < steps; s++) {
      const c = cellAt(
        Math.round(a.i + ((b.i - a.i) * s) / steps),
        Math.round(a.j + ((b.j - a.j) * s) / steps),
        before.z,
      );
      if (c === before) continue;
      if (!c.cost || c.cost > most || !joined(before, c)) return false;
      before = c;
    }
    return joined(before, b);
  };
  const corners: Cell[] = [trail[0]];
  for (let k = 0; k < trail.length - 1;) {
    let next = k + 1;
    for (let m = trail.length - 1; m > next; m--)
      if (straight(trail[k], trail[m])) {
        next = m;
        break;
      }
    corners.push(trail[next]);
    k = next;
  }

  const flat = corners.map((c): Vec3 => [...place(c.i, c.j), c.z]);
  flat[0] = [...from];
  flat[flat.length - 1] = [to[0], to[1], goal.z];
  const points = overGround(room, flat);
  let length = 0;
  for (let k = 1; k < points.length; k++) length += steps(points[k - 1], points[k]);
  return { points: points.slice(1), length };
}

const dist = (a: Readonly<Vec3>, b: Readonly<Vec3>): number => Math.hypot(a[0] - b[0], a[1] - b[1]);

/** Where somebody stands before they sit down, and after they got up: angles off the seat's front, and how far (m). */
const SEAT_ANGLES = [0, 35, -35, 70, -70, 100, -100, 135, -135, 180];
const SEAT_REACH = [0.42, 0.55, 0.7, 0.85, 1.05];
/** How far behind their feet somebody's hips are who sits, as a share of the height. */
const SITS_BACK = 0.21;

/**
 * The places on the floor from which somebody sits down on a seat, the best first: before it, else beside it,
 * else behind it, as at a desk. `at`: where the hips go; `floor`: the height of the floor before it.
 */
export function besideSeat(
  room: WayRoom,
  at: Readonly<Vec3>,
  yaw: number,
  floor: number,
  body: StageBody,
): Vec3[] {
  const found: { at: Vec3; score: number }[] = [];
  const slim = { ...body, radius: 0.6 * body.radius };
  // sitting down takes the hips so far back
  const back = SITS_BACK * body.height;
  for (const angle of SEAT_ANGLES)
    for (const reach of [...(angle ? [] : [back]), ...SEAT_REACH]) {
      const a = yaw + (angle * Math.PI) / 180;
      const [x, y] = [at[0] + Math.sin(a) * reach, at[1] - Math.cos(a) * reach];
      const z = room.stand(x, y, [x, y, floor], 0.15);
      if (z === null || room.taken([x, y, z], a, slim)) continue;
      found.push({ at: [x, y, z], score: reach + Math.abs(angle) / 110 });
      break;
    }
  return found.sort((a, b) => a.score - b.score).map((f) => f.at);
}

/** A way, with the places it was found between. */
export interface StageRoute {
  from: Vec3;
  to: Vec3;
  way: StageWay;
}

/** The ways by which a body gets from one of several places to one of several others: the first that is free. */
export function firstWay(
  room: WayRoom,
  from: readonly Readonly<Vec3>[],
  to: readonly Readonly<Vec3>[],
  body: StageBody,
  others: readonly InTheWay[] = [],
): StageRoute | null {
  let found: StageRoute | null = null;
  // in a narrow place one goes sideways, also when that saves a long way round
  for (const radius of [body.radius, 0.68 * body.radius]) {
    const slim = { ...body, radius };
    const one = ((): StageRoute | null => {
      for (const a of from)
        for (const b of to) {
          // whoever stands in a corner without a way out is found out quickly from there
          if (to.length > 1 && !findWay(room, b, a, slim, others)) continue;
          const way = findWay(room, a, b, slim, others);
          if (way) return { from: [...a], to: [...b], way };
        }
      return null;
    })();
    if (one && (!found || one.way.length < 0.65 * found.way.length)) found = one;
    if (found && found.way.length < 1.6 * dist(found.from, found.to) + 1.5) break;
  }
  return found;
}

/** The points of a way with those added where the ground between them is not straight. */
function overGround(room: WayRoom, corners: readonly Vec3[]): Vec3[] {
  const out: Vec3[] = [corners[0]];
  for (let k = 1; k < corners.length; k++) {
    const [a, b] = [out[out.length - 1], corners[k]];
    const n = Math.floor(dist(a, b) / 0.3);
    const line: Vec3[] = [a];
    for (let s = 1; s < n; s++) {
      const x = a[0] + ((b[0] - a[0]) * s) / n;
      const y = a[1] + ((b[1] - a[1]) * s) / n;
      const before = line[line.length - 1];
      line.push([x, y, room.stand(x, y, before, STEP_M + 0.15) ?? before[2]]);
    }
    line.push(b);
    out.push(...bent(line).slice(1));
  }
  return out;
}

/** The points of a straight way that its heights need (Douglas and Peucker). */
function bent(line: readonly Vec3[]): Vec3[] {
  const [a, b] = [line[0], line[line.length - 1]];
  let [at, most] = [-1, FLAT_M];
  for (let i = 1; i < line.length - 1; i++) {
    const off = Math.abs(line[i][2] - (a[2] + ((b[2] - a[2]) * i) / (line.length - 1)));
    if (off > most) [at, most] = [i, off];
  }
  if (at < 0) return [a, b];
  return [...bent(line.slice(0, at + 1)), ...bent(line.slice(at)).slice(1)];
}

/** How far it feels from one point to the next: on stairs a step takes one tread, not half a stride. */
function steps(a: Readonly<Vec3>, b: Readonly<Vec3>): number {
  const along = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const steep = Math.abs(b[2] - a[2]) / Math.max(along, 1e-6);
  return Math.hypot(along, b[2] - a[2]) * (1 + 0.7 * Math.max(0, Math.min(1, (steep - 0.38) / 0.12)));
}

/** Cells by what a way through them costs at least, the cheapest first. */
class Heap {
  private readonly items: { cell: Cell; cost: number }[] = [];

  push(cell: Cell, cost: number): void {
    const h = this.items;
    let i = h.push({ cell, cost }) - 1;
    while (i > 0) {
      const up = (i - 1) >> 1;
      if (h[up].cost <= h[i].cost) break;
      [h[up], h[i]] = [h[i], h[up]];
      i = up;
    }
  }

  pop(): Cell | null {
    const h = this.items;
    if (!h.length) return null;
    const top = h[0];
    const last = h.pop()!;
    if (h.length) {
      h[0] = last;
      for (let i = 0; ;) {
        let least = i;
        for (const k of [2 * i + 1, 2 * i + 2]) if (k < h.length && h[k].cost < h[least].cost) least = k;
        if (least === i) break;
        [h[least], h[i]] = [h[i], h[least]];
        i = least;
      }
    }
    return top.cell;
  }
}
