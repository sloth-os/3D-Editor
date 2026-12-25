import type { Vec3 } from '../math/types';
import { cross3, dot3, normalize3 } from '../math/vec3';
import { smoothMin } from '../generate/blob';
import type { LocalField, SignedField } from '../generate/surface-nets';

/*
 * The field a character's body, head and shoes are modelled in: lofts (a straight axis with
 * elliptical sections, wider to one side than to the other where a back or a belly wants it) and
 * ellipsoids, each joined to what is there already with a soft seam of its own width, or taken away
 * from it. Values are first-order distances: exact on the surface, close to it a distance in metres.
 */

/** A section across a loft's axis: half its width, and how far it reaches forward and back. */
export interface LoftSection {
  /** Position along the axis: 0 at the start, 1 at the end. */
  t: number;
  /** Half-width along the frame's side axis (m). */
  w: number;
  /** Reach along the frame's front axis (m), and against it. */
  f: number;
  b: number;
  /** Middle of the section off the axis, along the side and the front axis (m). */
  x?: number;
  z?: number;
}

/** The axis of a loft and the directions its sections are measured in. */
export interface LoftAxis {
  from: Readonly<Vec3>;
  to: Readonly<Vec3>;
  /** Direction of the sections' front (made square to the axis). */
  front: Readonly<Vec3>;
}

/** One shape of a field: its value, and the box it lies in. */
export interface Shape {
  value: SignedField;
  min: Vec3;
  max: Vec3;
}

const SAMPLES = 48;

/** A smooth curve through the values of sorted sections: cubic, never beyond its neighbours. */
function curve(ts: readonly number[], vs: readonly number[]): (t: number) => number {
  const n = ts.length;
  if (n === 1) return () => vs[0];
  const slope: number[] = [];
  for (let i = 0; i + 1 < n; i++) slope.push((vs[i + 1] - vs[i]) / Math.max(1e-9, ts[i + 1] - ts[i]));
  const m: number[] = [slope[0]];
  for (let i = 1; i + 1 < n; i++) {
    const [a, b] = [slope[i - 1], slope[i]];
    m.push(a * b <= 0 ? 0 : (2 * a * b) / (a + b));
  }
  m.push(slope[n - 2]);
  return (t) => {
    if (t <= ts[0]) return vs[0];
    if (t >= ts[n - 1]) return vs[n - 1];
    let i = 0;
    while (i + 2 < n && t > ts[i + 1]) i++;
    const h = Math.max(1e-9, ts[i + 1] - ts[i]);
    const u = (t - ts[i]) / h;
    const u2 = u * u;
    const u3 = u2 * u;
    return (
      vs[i] * (2 * u3 - 3 * u2 + 1) +
      m[i] * h * (u3 - 2 * u2 + u) +
      vs[i + 1] * (3 * u2 - 2 * u3) +
      m[i + 1] * h * (u3 - u2)
    );
  };
}

/** The section of a loft at a place along it, as its surface has it. */
export function sectionAt(sections: readonly LoftSection[], t: number): Required<LoftSection> {
  const ts = sections.map((x) => x.t);
  const at = (pick: (x: LoftSection) => number) => curve(ts, sections.map(pick))(t);
  return {
    t,
    w: at((x) => x.w),
    f: at((x) => x.f),
    b: at((x) => x.b),
    x: at((x) => x.x ?? 0),
    z: at((x) => x.z ?? 0),
  };
}

/** A solid along an axis through sections (sorted by t), rounded over `cap` metres beyond each end. */
export function loftShape(
  axis: LoftAxis,
  sections: readonly LoftSection[],
  cap: readonly [number, number],
): Shape {
  const [ax, ay, az] = axis.from;
  const d: Vec3 = [axis.to[0] - ax, axis.to[1] - ay, axis.to[2] - az];
  const len = Math.hypot(d[0], d[1], d[2]) || 1e-6;
  const u: Vec3 = [d[0] / len, d[1] / len, d[2] / len];
  const lean = dot3(axis.front, u);
  const f = normalize3([
    axis.front[0] - u[0] * lean,
    axis.front[1] - u[1] * lean,
    axis.front[2] - u[2] * lean,
  ]);
  const s = cross3(u, f);
  const ts = sections.map((x) => x.t);
  const table = (pick: (x: LoftSection) => number): Float64Array => {
    const c = curve(ts, sections.map(pick));
    return Float64Array.from({ length: SAMPLES + 1 }, (_, i) => c(i / SAMPLES));
  };
  const W = table((x) => x.w);
  const F = table((x) => x.f);
  const B = table((x) => x.b);
  const X = table((x) => x.x ?? 0);
  const Z = table((x) => x.z ?? 0);
  const [c0, c1] = cap;
  let reach = 0;
  for (let i = 0; i <= SAMPLES; i++)
    reach = Math.max(reach, Math.hypot(W[i] + Math.abs(X[i]), Math.max(F[i], B[i]) + Math.abs(Z[i])));
  const value: SignedField = (x, y, z) => {
    const px = x - ax;
    const py = y - ay;
    const pz = z - az;
    const along = px * u[0] + py * u[1] + pz * u[2];
    const at = along <= 0 ? 0 : along >= len ? SAMPLES : (along / len) * SAMPLES;
    const i = at >= SAMPLES ? SAMPLES - 1 : Math.floor(at);
    const k = at - i;
    const q = 1 - k;
    const sx = px * s[0] + py * s[1] + pz * s[2] - (X[i] * q + X[i + 1] * k);
    const fz = px * f[0] + py * f[1] + pz * f[2] - (Z[i] * q + Z[i + 1] * k);
    const a = W[i] * q + W[i + 1] * k;
    const b = fz >= 0 ? F[i] * q + F[i + 1] * k : B[i] * q + B[i + 1] * k;
    let e = 0;
    if (along < 0) e = along / c0 / c0;
    else if (along > len) e = (along - len) / c1 / c1;
    const ec = along < 0 ? along / c0 : along > len ? (along - len) / c1 : 0;
    const xa = sx / a;
    const zb = fz / b;
    const k0 = Math.sqrt(xa * xa + zb * zb + ec * ec);
    const ga = xa / a;
    const gb = zb / b;
    const k1 = Math.sqrt(ga * ga + gb * gb + e * e);
    if (k0 < 1e-3 || k1 < 1e-9) return -Math.min(a, b);
    return (k0 * (k0 - 1)) / k1;
  };
  const pad = Math.max(reach, c0, c1);
  return {
    value,
    min: [0, 1, 2].map((k) => Math.min(axis.from[k], axis.to[k]) - pad) as Vec3,
    max: [0, 1, 2].map((k) => Math.max(axis.from[k], axis.to[k]) + pad) as Vec3,
  };
}

/** An ellipsoid with half-axes `r` along `axes` (world axes without them). */
export function ellipsoidShape(
  c: Readonly<Vec3>,
  r: Readonly<Vec3>,
  axes?: readonly [Readonly<Vec3>, Readonly<Vec3>, Readonly<Vec3>],
): Shape {
  const [rx, ry, rz] = r;
  const value: SignedField = (x, y, z) => {
    let px = x - c[0];
    let py = y - c[1];
    let pz = z - c[2];
    if (axes) {
      const [a, b, d] = axes;
      [px, py, pz] = [
        px * a[0] + py * a[1] + pz * a[2],
        px * b[0] + py * b[1] + pz * b[2],
        px * d[0] + py * d[1] + pz * d[2],
      ];
    }
    const a = px / rx;
    const b = py / ry;
    const d = pz / rz;
    const k0 = Math.sqrt(a * a + b * b + d * d);
    const ga = a / rx;
    const gb = b / ry;
    const gd = d / rz;
    const k1 = Math.sqrt(ga * ga + gb * gb + gd * gd);
    if (k0 < 1e-3 || k1 < 1e-9) return -Math.min(rx, ry, rz);
    return (k0 * (k0 - 1)) / k1;
  };
  const pad: Vec3 = axes ? [Math.max(rx, ry, rz), Math.max(rx, ry, rz), Math.max(rx, ry, rz)] : [rx, ry, rz];
  return {
    value,
    min: [c[0] - pad[0], c[1] - pad[1], c[2] - pad[2]],
    max: [c[0] + pad[0], c[1] + pad[1], c[2] + pad[2]],
  };
}

/** Smooth intersection with the outside of `b`: `a` with `b` taken away, the edge rounded over k. */
const smoothCut = (a: number, b: number, k: number): number => -smoothMin(-a, b, k);

interface Entry {
  shape: Shape;
  k: number;
  cut: boolean;
}

/** Shapes joined softly, in the order they were added. */
export class ShapeField implements LocalField {
  private readonly entries: Entry[] = [];
  private widest = 0;

  /** Joins a shape to the field with a seam `k` metres wide. */
  add(shape: Shape, k: number): this {
    this.entries.push({ shape, k, cut: false });
    this.widest = Math.max(this.widest, k);
    return this;
  }

  /** Takes a shape away from what is there so far, the edge rounded over `k` metres. */
  cut(shape: Shape, k: number): this {
    this.entries.push({ shape, k, cut: true });
    this.widest = Math.max(this.widest, k);
    return this;
  }

  /** The same shapes in a field of its own, to go on from. */
  copy(): ShapeField {
    const f = new ShapeField();
    f.entries.push(...this.entries);
    f.widest = this.widest;
    return f;
  }

  readonly value: SignedField = (x, y, z) => evaluate(this.entries, x, y, z);

  /**
   * The field for points within `r` of (x, y, z): the shapes that cannot matter there are left out.
   * A shape more than two and a quarter seam widths farther than the nearest one changes nothing,
   * in whatever order they are joined.
   */
  near(x: number, y: number, z: number, r: number): SignedField {
    const values = this.entries.map((e) => e.shape.value(x, y, z));
    let nearest = Infinity;
    this.entries.forEach((e, i) => {
      if (!e.cut) nearest = Math.min(nearest, values[i]);
    });
    // values change by at most twice the way
    const margin = 2.25 * this.widest + 4 * r;
    const kept = this.entries.filter((_, i) => values[i] <= nearest + margin);
    // what is taken away matters where it reaches, whatever else is near
    const cuts = this.entries.filter(
      (e, i) => e.cut && values[i] > nearest + margin && values[i] < 2 * r + e.k,
    );
    const list = cuts.length ? this.entries.filter((e) => kept.includes(e) || cuts.includes(e)) : kept;
    return (a, b, c) => evaluate(list, a, b, c);
  }

  /** The box round every shape, `pad` metres wider. */
  bounds(pad: number): { min: Vec3; max: Vec3 } {
    const min: Vec3 = [Infinity, Infinity, Infinity];
    const max: Vec3 = [-Infinity, -Infinity, -Infinity];
    for (const { shape, cut } of this.entries) {
      if (cut) continue;
      for (let k = 0; k < 3; k++) {
        min[k] = Math.min(min[k], shape.min[k] - pad);
        max[k] = Math.max(max[k], shape.max[k] + pad);
      }
    }
    return { min, max };
  }
}

function evaluate(entries: readonly Entry[], x: number, y: number, z: number): number {
  let d = Infinity;
  for (const e of entries) {
    const v = e.shape.value(x, y, z);
    if (e.cut) d = smoothCut(d, v, e.k);
    else d = d === Infinity ? v : smoothMin(d, v, e.k);
  }
  return d;
}
