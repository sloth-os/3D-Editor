import type { Vec3 } from '../../math/types';
import type { KeyEase, PartKey } from './types';

/*
 * Values between the keys of a clip. A number runs through its keys on a smooth curve that is flat at
 * peaks and valleys (as auto-clamped handles are), so that nothing goes further than was asked, except
 * where a key asks for it (`over`).
 */

/** A value of a part at a time, and how it gets there. */
export interface Knot<T> {
  t: number;
  v: T;
  ease: KeyEase;
}

const SETTLE = 0.2;

/**
 * The knots of what `read` finds in a list of keys (keys without it are left out). A key that goes too
 * far becomes three: too far, a little short, there.
 */
export function knotsOf<K extends PartKey, T>(
  keys: readonly K[] | undefined,
  read: (k: K) => T | undefined,
  beyond: (from: T, to: T, share: number) => T,
): Knot<T>[] {
  const out: Knot<T>[] = [];
  for (const k of keys ?? []) {
    const v = read(k);
    if (v === undefined) continue;
    const ease = k.ease ?? 'smooth';
    const before = out.at(-1);
    if (!k.over || !before) {
      out.push({ t: k.t, v, ease });
      continue;
    }
    const s = k.settle ?? SETTLE;
    out.push({ t: k.t, v: beyond(before.v, v, k.over), ease });
    out.push({ t: k.t + s, v: beyond(before.v, v, -0.22 * k.over), ease: 'smooth' });
    out.push({ t: k.t + 1.9 * s, v, ease: 'smooth' });
  }
  return out.sort((a, b) => a.t - b.t);
}

export const beyondNumber = (a: number, b: number, k: number): number => b + (b - a) * k;
export const beyondVec = (a: Vec3, b: Vec3, k: number): Vec3 => [
  b[0] + (b[0] - a[0]) * k,
  b[1] + (b[1] - a[1]) * k,
  b[2] + (b[2] - a[2]) * k,
];

/** The four knots a time lies among, with how far it is from the second to the third. */
export interface Span<T> {
  a: Knot<T>;
  b: Knot<T>;
  c: Knot<T>;
  d: Knot<T>;
  u: number;
}

/** The knots round `second`; with `loop` seconds the last ones lead into the first, round after round. */
export function spanAt<T>(knots: readonly Knot<T>[], second: number, loop: number | null): Span<T> | null {
  const n = knots.length;
  if (!n) return null;
  const t = loop === null ? second : second - Math.floor(second / loop) * loop;
  const get = (i: number): Knot<T> => {
    if (loop === null) return knots[Math.max(0, Math.min(n - 1, i))];
    const w = Math.floor(i / n);
    const k = knots[i - w * n];
    return w ? { ...k, t: k.t + w * loop } : k;
  };
  let i = 0;
  while (i < n && knots[i].t <= t) i++;
  // the knots before and after t
  const b = get(i - 1);
  const c = get(i);
  if (loop === null && (i === 0 || i === n)) return { a: b, b, c, d: c, u: 0 };
  const u = c.t - b.t > 1e-9 ? (t - b.t) / (c.t - b.t) : 1;
  return { a: get(i - 2), b, c, d: get(i + 1), u };
}

function slope(a: number, b: number, c: number, ta: number, tb: number, tc: number): number {
  const [p, q] = [tb - ta, tc - tb];
  if (p < 1e-9 || q < 1e-9) return 0;
  const [l, r] = [(b - a) / p, (c - b) / q];
  if (l * r <= 0) return 0;
  // the harmonic mean keeps the curve between its keys
  return (l * r * 3 * (p + q)) / ((2 * q + p) * r + (q + 2 * p) * l);
}

/** The number between the middle knots of a span; `a` … `d` are the values at its knots. */
export function between(s: Span<unknown>, a: number, b: number, c: number, d: number): number {
  const u = s.u;
  if (u <= 0 || s.b === s.c) return b;
  switch (s.c.ease) {
    case 'jump':
      return u >= 1 ? c : b;
    case 'even':
      return b + (c - b) * u;
    case 'hit':
      return b + (c - b) * u * u * (0.55 + 0.45 * u);
    default: {
      const w = s.c.t - s.b.t;
      const m0 = s.b.ease === 'hit' ? 0 : slope(a, b, c, s.a.t, s.b.t, s.c.t) * w;
      const m1 = s.d.ease === 'hit' ? 0 : slope(b, c, d, s.b.t, s.c.t, s.d.t) * w;
      const [u2, u3] = [u * u, u * u * u];
      return (2 * u3 - 3 * u2 + 1) * b + (u3 - 2 * u2 + u) * m0 + (3 * u2 - 2 * u3) * c + (u3 - u2) * m1;
    }
  }
}

/** A number of a part at a time; `rest` when no key gives it. */
export function valueAt(knots: readonly Knot<number>[], t: number, loop: number | null, rest = 0): number {
  const s = spanAt(knots, t, loop);
  return s ? between(s, s.a.v, s.b.v, s.c.v, s.d.v) : rest;
}

export const betweenVec = (s: Span<unknown>, a: Vec3, b: Vec3, c: Vec3, d: Vec3): Vec3 => [
  between(s, a[0], b[0], c[0], d[0]),
  between(s, a[1], b[1], c[1], d[1]),
  between(s, a[2], b[2], c[2], d[2]),
];
