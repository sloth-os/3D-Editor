import type { Mat4, Vec3 } from '../../math/types';
import { invert4, multiply4 } from '../../math/mat4';
import {
  anyPerpendicular3,
  cross3,
  dot3,
  length3,
  normalize3,
  transformDirection3,
  transformPoint3,
} from '../../math/vec3';
import type { SceneDoc } from '../../doc/scene-doc';
import type { FrameState } from '../../eval/frame-state';
import { OperatorError } from '../../operators/context';
import { vadd, vscale, vsub } from '../../desk/characters/rig';

/*
 * Places on things a hand can go to: the nearest point of a surface with the way it faces, and whether a
 * hand closes round it there (a lever, a rail, a rope) or lies on it (a pane, a door, a table).
 */

/** Which part of a thing, as whoever reaches for it sees it. */
export const THING_PLACES = ['near', 'top', 'bottom', 'middle', 'left', 'right', 'front', 'back'] as const;
export type ThingPlace = (typeof THING_PLACES)[number];

/** A place on a thing; all lengths and directions in one space. */
export interface HandPlaceOn {
  /** On the surface. */
  point: Vec3;
  /** Out of the thing. */
  normal: Vec3;
  /** What a hand closes round: its axis, its middle and its radius, and how far it goes on along the axis. */
  bar?: { axis: Vec3; centre: Vec3; radius: number; ahead: number; behind: number };
}

/** Triangles, nine numbers each. */
export type Soup = Float64Array;

const GLASS = /glass|pane|lens|window|screen/i;

/** Whether one sees through a material, or it is called so. */
function isGlass(doc: SceneDoc, id: string | null | undefined): boolean {
  const m = id ? doc.getMaterial(id) : null;
  return !!m && (GLASS.test(m.name) || (m.alpha ?? 1) < 0.95 || (m.transmission ?? 0) > 0.2);
}

/**
 * The surface of an object with all that hangs from it, in the space of the object, at a frame. `glass`: only its
 * panes, when it has some.
 */
export function thingSoup(doc: SceneDoc, id: string, state: FrameState, glass = false): Soup {
  const root = state.world(id);
  if (!root) throw new OperatorError(`'${id}' has no place at frame ${state.frame}`, 'FAILED');
  const back = invert4(root);
  const children = new Map<string, string[]>();
  for (const o of doc.listObjects())
    if (o.parent) children.set(o.parent, [...(children.get(o.parent) ?? []), o.id]);
  const out: number[] = [];
  const panes: number[] = [];
  const todo = [id];
  const seen = new Set<string>();
  while (todo.length) {
    const at = todo.pop()!;
    if (seen.has(at)) continue;
    seen.add(at);
    todo.push(...(children.get(at) ?? []));
    const o = doc.getObject(at);
    const mesh = o?.type === 'MESH' && o.data ? doc.getMesh(o.data) : null;
    const world = mesh ? state.world(at) : null;
    if (!mesh || !world) continue;
    const m = multiply4(back, world);
    const n = mesh.positions.length / 3;
    const p = new Float64Array(n * 3);
    for (let i = 0; i < n; i++) {
      const q = transformPoint3(m, [
        mesh.positions[i * 3],
        mesh.positions[i * 3 + 1],
        mesh.positions[i * 3 + 2],
      ]);
      p.set(q, i * 3);
    }
    const clear = glass ? (o!.material_slots ?? []).map((x) => isGlass(doc, x)) : [];
    mesh.faces.forEach((f, i) => {
      const into = clear[mesh.faceMaterials?.[i] ?? 0] ? [out, panes] : [out];
      for (let k = 2; k < f.length; k++)
        for (const v of [f[0], f[k - 1], f[k]])
          for (const list of into) list.push(p[v * 3], p[v * 3 + 1], p[v * 3 + 2]);
    });
  }
  return Float64Array.from(panes.length ? panes : out);
}

const corner = (s: Soup, i: number): Vec3 => [s[i], s[i + 1], s[i + 2]];

/** The nearest point of a triangle (after Ericson, Real-Time Collision Detection). */
function nearestOnTriangle(p: Readonly<Vec3>, a: Vec3, b: Vec3, c: Vec3): Vec3 {
  const [ab, ac, ap] = [vsub(b, a), vsub(c, a), vsub(p, a)];
  const [d1, d2] = [dot3(ab, ap), dot3(ac, ap)];
  if (d1 <= 0 && d2 <= 0) return a;
  const bp = vsub(p, b);
  const [d3, d4] = [dot3(ab, bp), dot3(ac, bp)];
  if (d3 >= 0 && d4 <= d3) return b;
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) return vadd(a, vscale(ab, d1 / (d1 - d3 || 1)));
  const cp = vsub(p, c);
  const [d5, d6] = [dot3(ab, cp), dot3(ac, cp)];
  if (d6 >= 0 && d5 <= d6) return c;
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) return vadd(a, vscale(ac, d2 / (d2 - d6 || 1)));
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0)
    return vadd(b, vscale(vsub(c, b), (d4 - d3) / (d4 - d3 + (d5 - d6) || 1)));
  const k = 1 / (va + vb + vc || 1);
  return vadd(a, vadd(vscale(ab, vb * k), vscale(ac, vc * k)));
}

/** The nearest point of a surface and its normal; null without a surface. */
export function nearestOn(s: Soup, p: Readonly<Vec3>): { point: Vec3; normal: Vec3; far: number } | null {
  let best: { point: Vec3; at: number; far: number } | null = null;
  for (let i = 0; i < s.length; i += 9) {
    // by the box of the triangle first
    let box = 0;
    for (let k = 0; k < 3; k++) {
      const lo = Math.min(s[i + k], s[i + 3 + k], s[i + 6 + k]);
      const hi = Math.max(s[i + k], s[i + 3 + k], s[i + 6 + k]);
      const d = Math.max(0, lo - p[k], p[k] - hi);
      box += d * d;
    }
    if (best && box >= best.far * best.far) continue;
    const q = nearestOnTriangle(p, corner(s, i), corner(s, i + 3), corner(s, i + 6));
    const far = length3(vsub(q, p));
    if (!best || far < best.far) best = { point: q, at: i, far };
  }
  if (!best) return null;
  const [a, b, c] = [corner(s, best.at), corner(s, best.at + 3), corner(s, best.at + 6)];
  const n = cross3(vsub(b, a), vsub(c, a));
  return { point: best.point, normal: length3(n) > 1e-14 ? normalize3(n) : [0, 0, 1], far: best.far };
}

/** How far a ray goes until it meets the surface (from either side), at most `most`. */
function goes(s: Soup, near: readonly number[], o: Readonly<Vec3>, d: Readonly<Vec3>, most: number): number {
  let best = most;
  for (const i of near) {
    const a = corner(s, i);
    const [e1, e2] = [vsub(corner(s, i + 3), a), vsub(corner(s, i + 6), a)];
    const h = cross3(d, e2);
    const det = dot3(e1, h);
    if (Math.abs(det) < 1e-14) continue;
    const t0 = vsub(o, a);
    const u = dot3(t0, h) / det;
    if (u < 0 || u > 1) continue;
    const q = cross3(t0, e1);
    const v = dot3(d, q) / det;
    if (v < 0 || u + v > 1) continue;
    const t = dot3(e2, q) / det;
    if (t > 1e-5 && t < best) best = t;
  }
  return best;
}

/** Directions over a half sphere, evenly (a Fibonacci lattice). */
const HALF: readonly Vec3[] = Array.from({ length: 90 }, (_v, i) => {
  const z = (i + 0.5) / 90;
  const r = Math.sqrt(1 - z * z);
  const a = i * Math.PI * (3 - Math.sqrt(5));
  return [r * Math.cos(a), r * Math.sin(a), z];
});

/**
 * What a hand finds at a point of a surface. `size` is the length of the hand: what is thicker than two
 * fifths of it is no bar.
 */
export function feelPlace(
  s: Soup,
  at: { point: Readonly<Vec3>; normal: Readonly<Vec3> },
  size: number,
): HandPlaceOn {
  const near: number[] = [];
  const room = 2 * size;
  for (let i = 0; i < s.length; i += 9) {
    let ok = true;
    for (let k = 0; ok && k < 3; k++) {
      const lo = Math.min(s[i + k], s[i + 3 + k], s[i + 6 + k]);
      const hi = Math.max(s[i + k], s[i + 3 + k], s[i + 6 + k]);
      ok = lo <= at.point[k] + room && hi >= at.point[k] - room;
    }
    if (ok) near.push(i);
  }
  const plain: HandPlaceOn = { point: [...at.point] as Vec3, normal: [...at.normal] as Vec3 };
  const thick = goes(s, near, at.point, vscale(at.normal, -1), room);
  if (thick > 0.55 * size) return plain;
  let centre = vadd(at.point, vscale(at.normal, -thick / 2));
  let axis: Vec3 = [0, 0, 1];
  // the way in which it goes on furthest is its axis; from the middle of what is square to that, once more
  for (let pass = 0; pass < 2; pass++) {
    let far = -1;
    for (const d of HALF) {
      const l = goes(s, near, centre, d, room) + goes(s, near, centre, vscale(d, -1), room);
      if (l > far) [far, axis] = [l, d];
    }
    const x = anyPerpendicular3(axis);
    const y = cross3(axis, x);
    for (const d of [x, y])
      centre = vadd(
        centre,
        vscale(d, (goes(s, near, centre, d, room) - goes(s, near, centre, vscale(d, -1), room)) / 2),
      );
  }
  const x = anyPerpendicular3(axis);
  const y = cross3(axis, x);
  let [wide, slim] = [0, Infinity];
  for (let k = 0; k < 6; k++) {
    const a = (Math.PI * k) / 6;
    const d = vadd(vscale(x, Math.cos(a)), vscale(y, Math.sin(a)));
    const w = goes(s, near, centre, d, room) + goes(s, near, centre, vscale(d, -1), room);
    [wide, slim] = [Math.max(wide, w), Math.min(slim, w)];
  }
  const [ahead, behind] = [goes(s, near, centre, axis, room), goes(s, near, centre, vscale(axis, -1), room)];
  if (wide > 0.55 * size || ahead + behind < 1.4 * wide) return plain;
  return { ...plain, bar: { axis, centre, radius: (wide + slim) / 4, ahead, behind } };
}

/** The place a hand of length `size` takes on a thing, near a point; toward `eye` it is seen from. */
export function placeOnThing(
  s: Soup,
  near: Readonly<Vec3>,
  eye: Readonly<Vec3>,
  size: number,
): HandPlaceOn | null {
  const hit = nearestOn(s, near);
  if (!hit) return null;
  const out = dot3(hit.normal, vsub(eye, hit.point)) < 0 ? vscale(hit.normal, -1) : hit.normal;
  let place = feelPlace(s, { point: hit.point, normal: out }, size);
  // a lever, a stick, a handle is taken near its free end
  const b = place.bar;
  if (b && b.radius < 0.2 * size) {
    const [end, way] = b.ahead <= b.behind ? [b.ahead, 1] : [b.behind, -1];
    if (end < 1.95 * size && Math.max(b.ahead, b.behind) > 1.2 * size) {
      const slid = vadd(b.centre, vscale(b.axis, way * (end - 0.45 * size)));
      const again = nearestOn(s, slid);
      const on =
        again &&
        feelPlace(s, { point: again.point, normal: normalize3(vsub(again.point, slid)) }, size);
      if (on?.bar) place = on;
    }
  }
  return place;
}

/** Places tried for one a hand can close round. */
const TRIES = 160;

/**
 * The place on a thing a hand would hold it by, coming from `near`: where it is slim, best near a free end. Null
 * when a hand can close round it nowhere.
 */
export function gripOnThing(
  s: Soup,
  near: Readonly<Vec3>,
  eye: Readonly<Vec3>,
  size: number,
): HandPlaceOn | null {
  const spots: { point: Vec3; far: number }[] = [];
  for (let i = 0; i < s.length; i += 9) {
    const [a, b, c] = [corner(s, i), corner(s, i + 3), corner(s, i + 6)];
    // long triangles, as those of a rod, are tried along their length
    const long = Math.max(length3(vsub(a, b)), length3(vsub(b, c)), length3(vsub(c, a)));
    const n = Math.min(12, Math.max(1, Math.ceil(long / (0.8 * size))));
    for (let k = 0; k < n; k++) {
      const u = (k + 0.5) / n;
      const p = [0, 1, 2].map((j) => {
        const e1 = a[j] + (b[j] - a[j]) * u;
        const e2 = a[j] + (c[j] - a[j]) * u;
        return n === 1 ? (a[j] + b[j] + c[j]) / 3 : (e1 + e2) / 2;
      }) as Vec3;
      spots.push({ point: p, far: length3(vsub(p, near)) });
    }
  }
  spots.sort((x, y) => x.far - y.far);
  const most = 4.5 * size + (spots[0]?.far ?? 0);
  const tried: Vec3[] = [];
  let best: { place: HandPlaceOn; cost: number } | null = null;
  for (const { point, far } of spots) {
    if (far > most || tried.length >= TRIES) break;
    if (best && far > best.cost + 2.2 * size) break;
    if (tried.some((q) => length3(vsub(q, point)) < 0.3 * size)) continue;
    tried.push(point);
    const place = placeOnThing(s, point, eye, size);
    const bar = place?.bar;
    if (!place || !bar) continue;
    const end = Math.min(bar.ahead, bar.behind);
    const cost =
      length3(vsub(bar.centre, near)) -
      (end < 0.8 * size ? 2 * size : 0) +
      0.8 * Math.max(0, Math.abs(bar.radius - 0.12 * size) - 0.08 * size) * 10;
    if (!best || cost < best.cost) best = { place, cost };
  }
  return best?.place ?? null;
}

/** Where a named place of a thing is, as seen from `eye` (both in the space of the soup; `up` is up in it). */
export function namedPlace(
  s: Soup,
  name: Exclude<ThingPlace, 'near'>,
  eye: Readonly<Vec3>,
  up: Readonly<Vec3>,
): Vec3 {
  const z = normalize3(up);
  let mid: Vec3 = [0, 0, 0];
  const n = s.length / 3;
  for (let i = 0; i < s.length; i += 3) mid = vadd(mid, vscale(corner(s, i), 1 / n));
  const way = vsub(eye, mid);
  const flat = vsub(way, vscale(z, dot3(way, z)));
  const front = length3(flat) > 1e-6 ? normalize3(flat) : anyPerpendicular3(z);
  // the right hand of somebody who looks at it
  const right = cross3(z, front);
  const range = (d: Readonly<Vec3>): [number, number] => {
    let [lo, hi] = [Infinity, -Infinity];
    for (let i = 0; i < s.length; i += 3) {
      const v = s[i] * d[0] + s[i + 1] * d[1] + s[i + 2] * d[2];
      [lo, hi] = [Math.min(lo, v), Math.max(hi, v)];
    }
    return [lo, hi];
  };
  const [x, y, h] = [range(right), range(front), range(z)];
  const half = (r: [number, number]) => (r[0] + r[1]) / 2;
  const at = [half(x), y[1], half(h)];
  if (name === 'top') [at[1], at[2]] = [half(y), h[1]];
  if (name === 'bottom') [at[1], at[2]] = [half(y), h[0]];
  if (name === 'left') at[0] = x[0];
  if (name === 'right') at[0] = x[1];
  if (name === 'back') at[1] = y[0];
  return vadd(vadd(vscale(right, at[0]), vscale(front, at[1])), vscale(z, at[2]));
}

/** A wheel in the space of the thing: the ring a hand holds. */
export interface Ring {
  centre: Vec3;
  axis: Vec3;
  radius: number;
  thick: number;
}

/** The rim of a wheel: round its origin's middle, square to its thinnest side, where most of it is. */
export function ringOf(s: Soup): Ring | null {
  if (!s.length) return null;
  const lo: Vec3 = [Infinity, Infinity, Infinity];
  const hi: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < s.length; i++) {
    lo[i % 3] = Math.min(lo[i % 3], s[i]);
    hi[i % 3] = Math.max(hi[i % 3], s[i]);
  }
  const size = vsub(hi, lo);
  const k = size.indexOf(Math.min(...size));
  const others = [0, 1, 2].filter((i) => i !== k);
  if (Math.abs(size[others[0]] - size[others[1]]) > 0.25 * Math.max(...size)) return null;
  if (size[k] > 0.6 * Math.max(...size)) return null;
  const axis: Vec3 = [0, 0, 0];
  axis[k] = 1;
  const centre = vscale(vadd(lo, hi), 0.5);
  const R = Math.max(...size) / 2;
  // by the length of its edges, so that a finely cut hub does not count for more than the rim
  const bins = new Float64Array(24);
  const depth = new Float64Array(24);
  for (let i = 0; i < s.length; i += 9)
    for (let e = 0; e < 3; e++) {
      const [a, b] = [corner(s, i + 3 * e), corner(s, i + 3 * ((e + 1) % 3))];
      const m = vsub(vscale(vadd(a, b), 0.5), centre);
      const r = Math.hypot(m[others[0]], m[others[1]]);
      const bin = Math.min(23, Math.floor((24 * r) / R));
      if (r < 0.4 * R) continue;
      bins[bin] += length3(vsub(a, b));
      depth[bin] += m[k] * length3(vsub(a, b));
    }
  let at = 0;
  const three = (i: number) => (bins[i - 1] ?? 0) + bins[i] + (bins[i + 1] ?? 0);
  for (let i = 1; i < 24; i++) if (three(i) > three(at)) at = i;
  const total = three(at);
  if (total <= 0) return null;
  let [r, d] = [0, 0];
  for (const i of [at - 1, at, at + 1]) {
    r += ((bins[i] ?? 0) * (i + 0.5) * R) / 24;
    d += depth[i] ?? 0;
  }
  centre[k] += d / total;
  return { centre, axis, radius: r / total, thick: Math.min(0.5 * size[k], 0.08 * R) };
}

/** A place on a thing, carried by a matrix (its scale is taken as even). */
export function carryPlace(m: Readonly<Mat4>, p: HandPlaceOn): HandPlaceOn {
  const dir = (d: Readonly<Vec3>) => normalize3(transformDirection3(m, d));
  const out: HandPlaceOn = { point: transformPoint3(m, p.point), normal: dir(p.normal) };
  if (p.bar) {
    const k = length3(transformDirection3(m, p.bar.axis));
    out.bar = {
      axis: dir(p.bar.axis),
      centre: transformPoint3(m, p.bar.centre),
      radius: p.bar.radius * k,
      ahead: p.bar.ahead * k,
      behind: p.bar.behind * k,
    };
  }
  return out;
}
