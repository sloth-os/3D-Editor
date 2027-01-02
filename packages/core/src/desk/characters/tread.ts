import type { Vec3 } from '../../math/types';

/*
 * What feet find where they step: the tread of a stair, a kerb, the slope of a hill (docs/film-animation.md, "Walks
 * and stances"). Only films ask for it; on the desk a walk goes over the line it was given.
 */

/** The height of what carries a foot at a place, near a height; null when nothing is there. */
export type GroundUnder = (x: number, y: number, z: number) => number | null;

const DEG = Math.PI / 180;
/** How far an ankle bends up and down on a slope, as far as a sole still follows it. */
const [TOES_UP, TOES_DOWN] = [20 * DEG, 30 * DEG];
/** Steeper than this (rise for run) between two places a few centimetres apart there is an edge. */
const SLOPE = 0.8;
/** The same over the stones of a pavement. */
const STONES = 0.45;
/** What lies so far off a plane a sole does not feel (m). */
const ROUGH = 0.015;
/** So much of a tread stays free before the toes and behind the heel, where there is room (m). */
const MARGIN = 0.03;

/** A sole along its heading, from the middle of the ankle: the heel behind it, the ball and the tip before it (m). */
export interface Sole {
  heel: number;
  ball: number;
  tip: number;
}

export interface Tread {
  /** How far along its heading the foot goes, to stand on one tread (m). */
  shift: number;
  /** The height under the ankle, and how the sole is tipped (radians, toes up +). */
  z: number;
  slope: number;
}

/**
 * Where a foot stands that would come down at a place: all of the sole on one tread, as near to there as it can be,
 * lying on the slope. Where no tread is long enough the ball stands and the heel hangs over. `most`: the farthest it
 * may be moved. Null when nothing is there.
 */
export function treadUnder(
  ground: GroundUnder,
  at: Readonly<Vec3>,
  fwd: Readonly<Vec3>,
  sole: Sole,
  most: number,
): Tread | null {
  const long = sole.heel + sole.tip;
  const n = Math.max(6, Math.ceil(long / 0.03));
  const step = long / n;
  const reach = Math.ceil(most / step);
  // one line of heights serves every place it is tried at
  const line: (number | null)[] = [];
  for (let i = -reach - 2; i <= n + reach + 2; i++) {
    const f = -sole.heel + i * step;
    line.push(ground(at[0] + fwd[0] * f, at[1] + fwd[1] * f, at[2]));
  }
  const h = (i: number): number | null => line[i + reach + 2] ?? null;
  /** The plane a sole shifted by so many steps lies on, when it does. */
  const plane = (k: number): { a: number; b: number } | null => {
    const [p, q] = [h(k), h(k + n)];
    if (p === null || q === null) return null;
    const b = (q - p) / n;
    if (Math.abs(b) > SLOPE * step) return null;
    for (let i = 1; i < n; i++) {
      const v = h(k + i);
      if (v === null || Math.abs(v - p - b * i) > ROUGH) return null;
    }
    return { a: p, b };
  };
  /** What carries a sole that lies on the highest stones under its heel and its ball, over the gaps between them. */
  const stones = (k: number): { a: number; b: number } | null => {
    const third = Math.ceil(n / 3);
    const highest = (from: number, to: number): [number, number] | null => {
      let best: [number, number] | null = null;
      for (let i = from; i <= to; i++) {
        const v = h(k + i);
        if (v !== null && (!best || v > best[1])) best = [i, v];
      }
      return best;
    };
    const [p, q] = [highest(0, third), highest(n - third, n)];
    if (!p || !q) return null;
    const b = (q[1] - p[1]) / (q[0] - p[0]);
    if (Math.abs(b) > STONES * step) return null;
    let near = 0;
    for (let i = 0; i <= n; i++) {
      const off = (h(k + i) ?? -Infinity) - p[1] - b * (i - p[0]);
      if (off > ROUGH) return null;
      if (off > -ROUGH) near++;
    }
    return near >= (n + 1) / 2 ? { a: p[1] - b * p[0], b } : null;
  };
  let found: { k: number; a: number; b: number } | null = null;
  for (const lies of [plane, stones])
    for (let d = 0; d <= reach && !found; d++)
      for (const k of d ? [-d, d] : [0]) {
        const on = lies(k);
        if (on) {
          found = { k, ...on };
          break;
        }
      }
  if (!found) {
    // the ball carries: what is under it, the heel over the edge
    const i = Math.round((sole.heel + sole.ball) / step);
    const near = [i - 1, i, i + 1].flatMap((j) => h(j) ?? []);
    return near.length ? { shift: 0, z: Math.max(...near), slope: 0 } : null;
  }
  // a little away from the edges, in the middle of what is shorter than that
  const room = (way: 1 | -1): number => {
    let c = 0;
    while (
      c * step < MARGIN &&
      Math.abs(found.k + way * (c + 1)) <= reach + 1 &&
      plane(found.k + way * (c + 1))
    )
      c++;
    return c * step;
  };
  const [back, ahead] = [room(-1), room(1)];
  const aside = back >= MARGIN && ahead >= MARGIN ? 0 : (ahead - back) / 2;
  const slope = Math.max(-TOES_DOWN, Math.min(TOES_UP, Math.atan2(found.b, step)));
  const k = found.k + Math.round(aside / step);
  // (where an ankle cannot bend that far the sole lies on its highest point)
  let z = -Infinity;
  for (let i = 0; i <= n; i++) {
    const v = h(k + i);
    if (v !== null) z = Math.max(z, v - (i * step - sole.heel) * Math.tan(slope));
  }
  return { shift: k * step, z, slope };
}

/** A flight of stairs on a way: where it begins and ends along it, and how long one tread is. */
export interface Flight {
  from: number;
  to: number;
  tread: number;
}

/** An edge is at least this high, and less than a wall (m). */
const EDGE = [0.07, 0.45] as const;
/** Treads are this long (m). */
const TREAD = [0.14, 0.7] as const;
const LOOK = 0.02;

/** The stairs on a way, found by their edges. `at`: the places along it. */
export function flightsOn(ground: GroundUnder, length: number, at: (s: number) => Vec3): Flight[] {
  const edges: { s: number; up: number }[] = [];
  let before: number | null = null;
  const n = Math.ceil(length / LOOK);
  for (let i = 0; i <= n; i++) {
    const s = Math.min(length, i * LOOK);
    const [x, y, z] = at(s);
    const h = ground(x, y, z);
    if (h !== null && before !== null) {
      const d = h - before;
      const last = edges[edges.length - 1];
      if (Math.abs(d) > 0.03 && last && s - last.s < 2.5 * LOOK && d * last.up > 0) last.up += d;
      else if (Math.abs(d) > 0.03) edges.push({ s: s - LOOK / 2, up: d });
    }
    before = h;
  }
  const real = edges.filter((e) => Math.abs(e.up) >= EDGE[0] && Math.abs(e.up) <= EDGE[1]);
  const out: Flight[] = [];
  for (let i = 0; i + 1 < real.length;) {
    let j = i;
    while (
      j + 1 < real.length &&
      real[j + 1].up * real[i].up > 0 &&
      real[j + 1].s - real[j].s >= TREAD[0] &&
      real[j + 1].s - real[j].s <= TREAD[1]
    )
      j++;
    if (j > i) out.push({ from: real[i].s, to: real[j].s, tread: (real[j].s - real[i].s) / (j - i) });
    i = Math.max(j, i + 1);
  }
  return out;
}

/**
 * The length of a way as steps measure it: on stairs a step takes one tread, so that so much of the way counts for more.
 * `stride`: two steps elsewhere; `first`: where on the way, in strides, one foot comes down. Gives the steps' length at
 * each of `cum`, the ways along the line. `two`: two treads at a time.
 */
export function stairLength(
  cum: readonly number[],
  flights: readonly Flight[],
  stride: number,
  first: number,
  two = false,
): number[] {
  // (short legs on long treads walk as they do, long ones on tiny treads take two)
  const rate = (f: Flight): number => {
    const r = stride / (2 * f.tread);
    return r <= 1 ? 1 : r > 3.2 || two ? Math.max(1, r / 2) : r;
  };
  const on = (s: number): number => {
    const f = flights.find((x) => s >= x.from - x.tread / 2 && s <= x.to + x.tread / 2);
    return f ? rate(f) : 1;
  };
  const out = [0];
  for (let i = 1; i < cum.length; i++)
    out.push(out[i - 1] + (cum[i] - cum[i - 1]) * on((cum[i] + cum[i - 1]) / 2));
  // the way up to a flight is stretched a little so that the feet come down in the middle of its treads
  let done = 0;
  for (const f of flights) {
    const r = rate(f);
    const begin = f.from - f.tread / 2;
    const i0 = cum.findIndex((c) => c >= done);
    const i1 = cum.findIndex((c) => c >= begin);
    if (i1 > i0 && r > 1) {
      const half = stride / 2;
      const way = out[i1] - out[i0];
      const middle = out[i1] + (f.from + f.tread / 2 - cum[i1]) * r;
      const off = (middle - first * stride) / half;
      const more = (Math.round(off) - off) * half;
      if (way > 0 && Math.abs(more) < 0.3 * way) {
        const k = 1 + more / way;
        const base = out[i0];
        for (let i = i0; i < out.length; i++) out[i] = i <= i1 ? base + (out[i] - base) * k : out[i] + more;
      }
    }
    done = f.to;
  }
  return out;
}
