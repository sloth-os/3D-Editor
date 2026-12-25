import type { Vec3 } from '../math/types';
import { cross3, normalize3 } from '../math/vec3';
import { fieldGradient, projectToField } from '../generate/surface-nets';
import type { ShapeField } from './field';
import type { Surface } from './surface';

/*
 * What is sewn onto a garment: strips, pockets, buttons, collars, hoods, scarves. Each is laid on the
 * surface of the garment's field and gets its weights by its place like the cloth under it, so it
 * stays on it however the character moves.
 */

/** The surface of a field to lay things on. */
export class Drape {
  constructor(
    readonly field: ShapeField,
    /** Size of the garment's faces (m). */
    readonly cell: number,
    /** The field without its sleeves. */
    private readonly trunk: ShapeField = field,
  ) {}

  normal(p: Readonly<Vec3>): Vec3 {
    const near = this.field.near(p[0], p[1], p[2], 2 * this.cell);
    return normalize3(fieldGradient(near, p[0], p[1], p[2], 0.2 * this.cell));
  }

  onto(p: Vec3, reach = 3 * this.cell): Vec3 {
    return projectToField(this.field.near(p[0], p[1], p[2], 2 * reach), p, 0.02 * this.cell, reach, 4);
  }

  /** The first place of the surface from `o` on in the direction `d`. */
  meet(o: Readonly<Vec3>, d: Readonly<Vec3>, reach: number, field = this.field): Vec3 {
    let t = 0;
    for (let i = 0; i < 60; i++) {
      const v = field.value(o[0] + d[0] * t, o[1] + d[1] * t, o[2] + d[2] * t);
      if (v < 0.02 * this.cell || t > reach) break;
      t += Math.max(0.02 * this.cell, 0.8 * v);
    }
    return [o[0] + d[0] * t, o[1] + d[1] * t, o[2] + d[2] * t];
  }

  /** The front (or, with `back`, the back) of the surface at (x, z). */
  front(x: number, z: number, back = false): Vec3 {
    const s = back ? -1 : 1;
    return this.meet([x, -s * 60 * this.cell, z], [0, s, 0], 60 * this.cell);
  }

  /** The top of the surface at (x, y), from the height `z` down. */
  top(x: number, y: number, z: number): Vec3 {
    return this.meet([x, y, z], [0, 0, -1], 60 * this.cell);
  }

  /** The trunk's surface seen from the side `deg` round the trunk's axis (0 the front, 90 the left) at a height. */
  around(deg: number, z: number): Vec3 {
    const a = (deg * Math.PI) / 180;
    const d: Vec3 = [Math.sin(a), -Math.cos(a), 0];
    const r = 60 * this.cell;
    return this.meet([d[0] * r, d[1] * r, z], [-d[0], -d[1], 0], r, this.trunk);
  }
}

const add = (a: Readonly<Vec3>, b: Readonly<Vec3>, k: number): Vec3 => [
  a[0] + b[0] * k,
  a[1] + b[1] * k,
  a[2] + b[2] * k,
];
const sub = (a: Readonly<Vec3>, b: Readonly<Vec3>): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];

/** Joins rows of points to quads; `closed` joins the last column to the first. */
export function addGrid(
  s: Surface,
  rows: readonly (readonly Vec3[])[],
  mat: number | ((i: number, j: number) => number),
  closed = false,
  ends = false,
): number {
  const first = s.positions.length / 3;
  const m = rows[0].length;
  for (const r of rows) for (const p of r) s.positions.push(p[0], p[1], p[2]);
  const put = (f: number[], i: number, j: number) => {
    s.faces.push(f);
    s.materials.push(typeof mat === 'number' ? mat : mat(i, j));
  };
  for (let i = 0; i + 1 < rows.length; i++)
    for (let j = 0; j < (closed ? m : m - 1); j++) {
      const q = (j + 1) % m;
      const [a, b] = [first + i * m, first + (i + 1) * m];
      put([a + j, b + j, b + q, a + q], i, j);
    }
  if (ends) {
    const last = first + (rows.length - 1) * m;
    put(
      Array.from({ length: m }, (_, j) => first + j),
      0,
      0,
    );
    put(
      Array.from({ length: m }, (_, j) => last + m - 1 - j),
      rows.length - 1,
      0,
    );
  }
  return first;
}

/** Points of a line `n` steps apart evenly, by its length. */
export function evenLine(points: readonly Vec3[], n: number): Vec3[] {
  const len = [0];
  for (let i = 1; i < points.length; i++) len.push(len[i - 1] + Math.hypot(...sub(points[i], points[i - 1])));
  let k = 0;
  return Array.from({ length: n + 1 }, (_, i) => {
    const at = (len[len.length - 1] * i) / n;
    while (k + 2 < points.length && len[k + 1] < at) k++;
    const t = (at - len[k]) / Math.max(1e-12, len[k + 1] - len[k]);
    return add(points[k], sub(points[k + 1], points[k]), Math.min(1, t));
  });
}

/** A strip of cloth sewn on along a line: a flap, a strap, a seam. `width` is half of it. */
export function addStrip(
  s: Surface,
  d: Drape,
  line: readonly Vec3[],
  width: number | ((t: number) => number),
  thick: number,
  mat: number,
): void {
  const n = line.length - 1;
  const rows = line.map((p, i) => {
    const w = typeof width === 'number' ? width : width(i / n);
    const dir = normalize3(sub(line[Math.min(n, i + 1)], line[Math.max(0, i - 1)]));
    const side = normalize3(cross3(dir, d.normal(p)));
    const end = i === 0 || i === n ? 0.25 : 1;
    return (
      [
        [-1, -0.4],
        [-1, 0.6],
        [-0.86, 1],
        [0, 1.12],
        [0.86, 1],
        [1, 0.6],
        [1, -0.4],
      ] as const
    ).map(([x, y]) => {
      const q = d.onto(add(p, side, x * w));
      return add(q, d.normal(q), (y > 0 ? y * end : y) * thick);
    });
  });
  addGrid(s, rows, mat);
}

/** A panel sewn on: a pocket, a flap, a bib. `at` gives its places for u (across) and v (up), −1 … 1. */
export function addPanel(
  s: Surface,
  d: Drape,
  at: (u: number, v: number) => Vec3,
  o: { nu: number; nv: number; thick: number; mat: number; round?: number },
): void {
  const steps = (n: number): number[] => {
    const inner = Array.from({ length: n + 1 }, (_, i) => -0.94 + (1.88 * i) / n);
    return [-1, ...inner, 1];
  };
  const [us, vs] = [steps(o.nu), steps(o.nv)];
  const r = o.round ?? 0.25;
  const rows = vs.map((v, j) =>
    us.map((u, i) => {
      // corners cut round
      const [a, b] = [Math.max(0, Math.abs(u) - (1 - r)), Math.max(0, Math.abs(v) - (1 - r))];
      const k = a > 0 && b > 0 ? Math.min(1, r / Math.hypot(a, b)) : 1;
      const p = d.onto(
        at(Math.sign(u) * (Math.abs(u) - a + a * k), Math.sign(v) * (Math.abs(v) - b + b * k)),
      );
      const edge = i === 0 || j === 0 || i === us.length - 1 || j === vs.length - 1;
      return add(p, d.normal(p), edge ? -0.3 * o.thick : o.thick);
    }),
  );
  // seen from outside counter-clockwise: u runs to the right of who looks at it
  const p = rows[1][1];
  const n = cross3(sub(rows[1][2], p), sub(rows[2][1], p));
  const out = d.normal(p);
  const front = n[0] * out[0] + n[1] * out[1] + n[2] * out[2] > 0;
  addGrid(s, front ? rows.map((x) => [...x].reverse()) : rows, o.mat);
}

/** A button or a snap: a small dome with a rim. */
export function addButton(s: Surface, d: Drape, p: Readonly<Vec3>, r: number, mat: number, lift = 0): void {
  const q = d.onto([...p] as Vec3);
  const n = d.normal(q);
  const x = normalize3(cross3(Math.abs(n[2]) > 0.8 ? [0, 1, 0] : [0, 0, 1], n));
  const y = cross3(n, x);
  const c = add(q, n, lift);
  const around = 10;
  const ring = (k: number, h: number): Vec3[] =>
    Array.from({ length: around }, (_, i) => {
      const a = (2 * Math.PI * i) / around;
      return add(add(add(c, x, Math.cos(a) * k * r), y, Math.sin(a) * k * r), n, h * r);
    });
  const first = addGrid(s, [ring(1, -0.2), ring(1, 0.3), ring(0.82, 0.48), ring(0.5, 0.36)], mat, true);
  // it was laid with its rings from below to above
  const last = first + 3 * around;
  s.faces.push(Array.from({ length: around }, (_, i) => last + i));
  s.materials.push(mat);
}

/** A closed outline with `n` points for each of its sides, on a smooth curve through its corners. */
function rounded(p: readonly (readonly [number, number])[], n: number): (readonly [number, number])[] {
  if (n < 2) return [...p];
  const m = p.length;
  return p.flatMap((b, i) => {
    const [a, c, d] = [p[(i + m - 1) % m], p[(i + 1) % m], p[(i + 2) % m]];
    return Array.from({ length: n }, (_, k) => {
      const t = k / n;
      const at = (x: 0 | 1) =>
        b[x] +
        0.5 *
          t *
          (c[x] - a[x] + t * (2 * a[x] - 5 * b[x] + 4 * c[x] - d[x] + t * (3 * (b[x] - c[x]) + d[x] - a[x])));
      return [at(0), at(1)] as const;
    });
  });
}

/** A ring of cloth round the neck whose section is given by `profile` at each angle: a collar, a hood that hangs down. */
export function addAround(
  s: Surface,
  d: Drape,
  o: {
    /** Angles it runs between, degrees from the front to the left (0 … 360). */
    from: number;
    to: number;
    steps: number;
    /** Where it is sewn on. */
    base: (deg: number) => Vec3;
    /** Its section at an angle: metres outwards and up from there, once round. */
    profile: (deg: number) => readonly (readonly [number, number])[];
    /** Room it keeps to the garment (m), for each place of the section. */
    room: number;
    mat: number;
    /** Points for each side of the section, that it is round (default 1: as given). */
    fine?: number;
  },
): void {
  const rows: Vec3[][] = [];
  const ring = o.to - o.from >= 359.9;
  for (let i = 0; i <= o.steps - (ring ? 1 : 0); i++) {
    const deg = o.from + ((o.to - o.from) * i) / o.steps;
    const a = (deg * Math.PI) / 180;
    const out: Vec3 = [Math.sin(a), -Math.cos(a), 0];
    const b = o.base(deg);
    rows.push(
      rounded(o.profile(deg), o.fine ?? 1).map(([x, z]): Vec3 => {
        const p: Vec3 = [b[0] + out[0] * x, b[1] + out[1] * x, b[2] + z];
        const low = d.field.value(p[0], p[1], p[2]) - o.room;
        if (low >= 0) return p;
        return add(p, d.normal(p), -low);
      }),
    );
  }
  if (ring) rows.push(rows[0]);
  addGrid(s, rows, o.mat, true, !ring);
}

/** A flat round patch lying on the cloth. */
export function addDisc(s: Surface, d: Drape, p: Readonly<Vec3>, r: number, mat: number, lift: number): void {
  const n = d.normal(p);
  const x = normalize3(cross3(Math.abs(n[2]) > 0.8 ? [0, 1, 0] : [0, 0, 1], n));
  const y = cross3(n, x);
  const around = 12;
  const first = s.positions.length / 3;
  s.positions.push(...add(p, n, lift));
  for (let i = 0; i < around; i++) {
    const a = (2 * Math.PI * i) / around;
    const q = d.onto(add(add(p, x, Math.cos(a) * r), y, Math.sin(a) * r));
    s.positions.push(...add(q, d.normal(q), lift));
  }
  for (let i = 0; i < around; i++) {
    s.faces.push([first, first + 1 + i, first + 1 + ((i + 1) % around)]);
    s.materials.push(mat);
  }
}
