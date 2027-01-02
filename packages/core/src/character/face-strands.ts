import type { Vec3 } from '../math/types';
import { cross3, normalize3 } from '../math/vec3';
import { sideSign, type Side } from '../desk/characters/rig';
import { onEyeball, type FaceMeasures } from './face-measures';
import { ease } from './hair-lock';
import { addTuft, Ribbons, type RibbonRow } from './strand-cards';
import { DENSE, LOOSE, SINGLE } from './strand-pictures';
import type { BeardStyle } from './spec';

/*
 * The hair of a face in strands: brows of single hairs over a thin dark body, lashes that stand in groups, and
 * the short hair with which a beard begins in the skin, or all there is of one that has not been shaved.
 */

/** What a ribbon of the face is part of: the tags of its vertices (face.ts FaceInfo). */
export interface StrandTag {
  side?: Side;
  near?: number;
  half?: number;
  turn?: number;
}

/** A place on the line of a brow: `side` upwards across it, `up` out of the skin, half its width and its height. */
export interface BrowPlace {
  t: number;
  p: Vec3;
  dir: Vec3;
  side: Vec3;
  up: Vec3;
  w: number;
  lift: number;
}

const add3 = (a: Readonly<Vec3>, ...more: readonly (readonly [Readonly<Vec3>, number])[]): Vec3 =>
  more.reduce<Vec3>((p, [v, k]) => [p[0] + v[0] * k, p[1] + v[1] * k, p[2] + v[2] * k], [...a] as Vec3);

/** The hairs of a brow: upright by the nose, lying towards the temple, the upper ones down and the lower ones up. */
export function browStrands(
  out: Ribbons,
  S: Side,
  H: number,
  places: readonly BrowPlace[],
  thick: number,
): void {
  const count = Math.round(108 * Math.min(1.25, 0.8 + 0.25 * thick));
  const last = places.length - 1;
  for (let i = 0; i < count; i++) {
    const t = ((i + 0.5 * out.u) / count) ** 1.15 * 0.97;
    // (the places lie closer together at the blunt end)
    let k = 0;
    while (k < last - 1 && places[k + 1].t < t) k++;
    const u = Math.min(1, Math.max(0, (t - places[k].t) / (places[k + 1].t - places[k].t || 1)));
    const at = (f: (b: BrowPlace) => Vec3): Vec3 =>
      add3(f(places[k]), [f(places[k]), -u], [f(places[k + 1]), u]);
    const num = (f: (b: BrowPlace) => number): number => f(places[k]) * (1 - u) + f(places[k + 1]) * u;
    const [p, dir, side, up] = [at((b) => b.p), at((b) => b.dir), at((b) => b.side), at((b) => b.up)];
    const [w, lift] = [num((b) => b.w), num((b) => b.lift)];
    const across = 1.9 * (((i * 0.618034) % 1) - 0.5) + 0.12 * out.j;
    const rise = 0.95 * (1 - ease(0, 0.4, t)) - 0.55 * across * ease(0.1, 0.5, t) + 0.14 * out.j;
    const way = normalize3(add3(dir, [side, rise]));
    const long = H * (0.046 + 0.018 * out.u) * (1 - 0.35 * ease(0.6, 1, t)) * (0.85 + 0.15 * thick);
    const wide = normalize3(cross3(way, up));
    const hump = (c: number) => lift * Math.sqrt(Math.max(0, 1 - Math.min(1, Math.abs(c)) ** 2));
    const rows: RibbonRow[] = [];
    for (let r = 0; r <= 2; r++) {
      const s = r / 2;
      const c = across + (rise * s * long) / Math.max(w, 1e-6);
      rows.push({
        p: add3(p, [side, across * w], [way, s * long], [up, 0.62 * hump(c) + (0.0035 + 0.003 * s) * H]),
        wide,
        half: 0.0074 * H,
        normal: normalize3(add3(up, [side, 0.5 * across])),
        shade: 0.62 + 0.3 * out.u + 0.1 * s,
        tag: { side: S, near: t },
      });
    }
    out.add(rows, { column: SINGLE, round: 0.1 });
  }
}

/** Lashes along the edge of the upper lid, two or three to a group that meet at their tips. */
export function lashStrands(
  out: Ribbons,
  m: FaceMeasures,
  S: Side,
  edge: readonly { a: number; e: number; t: number; turn: number; half: number }[],
  long: number,
): void {
  const c = m.eye[S];
  const R = m.eyeR;
  const groups = 13;
  for (let g = 0; g < groups; g++) {
    const t = 0.14 + (0.84 * (g + 0.5)) / groups;
    const reach = (0.03 + (0.05 + 0.2 * long) * ease(0.1, 0.9, t)) * (0.9 + 0.2 * out.u);
    for (let q = -1; q <= 1; q++) {
      if (q === 1 && g % 2) continue;
      const own = Math.min(1, Math.max(0, t + 0.026 * q + 0.006 * out.j));
      const x = own * (edge.length - 1);
      const k = Math.min(edge.length - 2, Math.floor(x));
      const f = x - k;
      const on = (v: (e: (typeof edge)[number]) => number) => v(edge[k]) * (1 - f) + v(edge[k + 1]) * f;
      const [a, e] = [on((v) => v.a), on((v) => v.e)];
      // towards the temple they lean outwards
      const lean = 0.55 * reach * ease(0.35, 1, t) - 0.25 * reach * ease(0.35, 0, t) - 0.02 * q;
      const near = k + Math.round(f);
      const size = reach * (1 - 0.14 * Math.abs(q));
      const rows: RibbonRow[] = [];
      for (let r = 0; r <= 3; r++) {
        const s = r / 3;
        const at = (da: number): Vec3 =>
          onEyeball(
            c,
            S,
            a + lean * s + da,
            e + 0.018 + 0.95 * size * s * s,
            (1.086 + 0.8 * size * Math.sin(1.35 * s)) * R,
          );
        const [l, p, rr] = [at(-0.02), at(0), at(0.02)];
        rows.push({
          p,
          wide: normalize3([rr[0] - l[0], rr[1] - l[1], rr[2] - l[2]]),
          half: 0.032 * R,
          normal: normalize3([p[0] - c[0], p[1] - c[1], p[2] - c[2]]),
          shade: 0.6,
          tag: { side: S, near: 1, turn: edge[near].turn, half: edge[near].half },
        });
      }
      out.add(rows, { column: SINGLE, round: 0.1 });
    }
  }
}

/** Short hair of a beard in the skin: stubble, or the soft edge in which the locks of a beard begin. */
export function beardStrands(
  out: Ribbons,
  m: FaceMeasures,
  style: BeardStyle,
  /** The skin at an angle from the front (degrees) and a height over the chin (head heights). */
  skin: (a: number, z: number) => Vec3,
  /** How much hair grows there (0 … 1). */
  grows: (p: Vec3) => number,
  onto: (p: Vec3) => { p: Vec3; n: Vec3 },
): void {
  const { H, chin, mouth } = m;
  const stubble = style === 'stubble';
  const tries = stubble ? 2600 : 1100;
  for (let i = 0; i < tries; i++) {
    // (strewn evenly: two numbers that never fall together)
    const at = skin(88 * (2 * ((i * 0.7548777) % 1) - 1) + 1.5 * out.j, -0.03 + 0.57 * ((i * 0.5698403) % 1));
    const much = grows(at);
    // (inside a full beard its locks hide them)
    if (!(much > 0.08) || out.u > 0.2 + much || (!stubble && much > 0.97 && out.u < 0.6)) continue;
    const { p, n } = onto(at);
    const over = p[2] > mouth.z + 0.3 * mouth.upper;
    const side = Math.sign(p[0]) || 1;
    const beside = Math.min(1, Math.abs(p[0]) / (0.25 * H));
    // the corners of the mouth and the lips stay free
    if (
      p[2] < mouth.z + 1.35 * mouth.upper &&
      p[2] > mouth.z - 1.9 * mouth.lower &&
      Math.abs(p[0]) < 1.02 * mouth.half
    )
      continue;
    const way: Vec3 =
      over && beside < 0.75
        ? [side * (0.5 + beside), 0, -0.8]
        : [side * 0.1, p[2] < chin + 0.06 * H ? -0.75 : -0.25, -1];
    const long = H * (stubble ? 0.016 + 0.01 * out.u : (over ? 0.035 : 0.055) * (0.75 + 0.5 * out.u));
    addTuft(out, {
      p,
      n,
      way: normalize3(add3(way, [[out.j, 0, 0.5 * out.j], stubble ? 0.5 : 0.22])),
      long,
      half: (stubble ? 0.014 : 0.02) * H,
      rise: (stubble ? 0.35 : 0.3) * long,
      column: stubble || out.u < 0.55 ? LOOSE[i % 2] : DENSE[i % 4],
      shade: 0.75 + 0.35 * out.u,
      roots: stubble ? 0 : 0.2,
      rows: stubble ? 1 : 2,
      root: p,
      ...(!stubble && { onto }),
    });
  }
}
