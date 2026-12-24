import type { Air } from '../fields';
import { gradientNoise } from '../noise';
import type { MeshCollider } from './collide';

/*
 * Cloth as points held together by lengths, moved in many small steps: each step the points fly on, then
 * every length, pin and contact corrects them once, and what they moved is their speed (extended position based
 * dynamics). Its whole state are the 32-bit places and speeds of the points: from a kept state it runs on
 * exactly as it did the first time.
 */

/** What a cloth is made of; lengths in metres of the world. */
export interface ClothBody {
  /** Its points. */
  n: number;
  /** Triangles, for the wind. */
  tris: Int32Array;
  /** Lengths that do not stretch: pairs of points and how long they are. */
  edges: Int32Array;
  edgeLength: Float64Array;
  /** Lengths across a fold: they resist getting shorter. */
  folds: Int32Array;
  foldLength: Float64Array;
  /** For each point the farthest it can be from a held one along the cloth: the one, and the length (0: none). */
  tether: Int32Array;
  tetherLength: Float64Array;
  /** Share of each point that is held (1: it stays where the shape it was given has it). */
  held: Float32Array;
  /** Mass of each point (kg). */
  mass: Float64Array;
  /** Points with something of their own on the wind and the gravity: m² the wind meets, share of gravity (−1 floats up). */
  loads: { point: number; area: number; gravity: number }[];
}

export interface ClothSettings {
  substeps: number;
  gravity: readonly number[];
  /** Give of the lengths and of the folds (m/N): 0 is rigid. */
  stretchGive: number;
  foldGive: number;
  /** Share of its speed a point loses in a second, and how quickly neighbours take on one speed (1/s). */
  damping: number;
  smooth: number;
  /** How much of the wind it catches (1: a plain cloth). */
  catches: number;
  /** Distance it keeps from what it lies on (m), and how well it holds there. */
  thickness: number;
  friction: number;
  /** Height of a flat floor; null: none. */
  floor: number | null;
  /** Farthest a point that is not held moves from the shape it was given (m); 0: no limit. */
  loose: number;
  /** Whether the cloth keeps clear of itself. */
  self: boolean;
  seed: number;
  /** A body that goes back to its shape: how often a second it swings to and fro, how far it gives; null: cloth. */
  soft: { hertz: number; squash: number } | null;
}

/** Contacts are looked for this many times a frame. */
const LOOKS = 3;
/** Metres round a point in which a surface is looked for, besides the way it goes. */
const LOOK = 0.03;
/** Deepest a point may be under a surface and still be brought out (m). */
const DEEP = 0.3;
/** Metres round a sharp corner in which faces are kept off it. */
const NEAR = 0.08;

const TAU = 2 * Math.PI;
/** Give of the lengths of a soft body, against the give of its points. */
const SKIN = 6;

// 3 × 3 matrices, row after row
const det3 = (m: ArrayLike<number>): number =>
  m[0] * (m[4] * m[8] - m[5] * m[7]) -
  m[1] * (m[3] * m[8] - m[5] * m[6]) +
  m[2] * (m[3] * m[7] - m[4] * m[6]);

function inverse3(m: ArrayLike<number>): Float64Array {
  const d = 1 / det3(m);
  return Float64Array.of(
    (m[4] * m[8] - m[5] * m[7]) * d,
    (m[2] * m[7] - m[1] * m[8]) * d,
    (m[1] * m[5] - m[2] * m[4]) * d,
    (m[5] * m[6] - m[3] * m[8]) * d,
    (m[0] * m[8] - m[2] * m[6]) * d,
    (m[2] * m[3] - m[0] * m[5]) * d,
    (m[3] * m[7] - m[4] * m[6]) * d,
    (m[1] * m[6] - m[0] * m[7]) * d,
    (m[0] * m[4] - m[1] * m[3]) * d,
  );
}

function times3(a: ArrayLike<number>, b: ArrayLike<number>): Float64Array {
  const out = new Float64Array(9);
  for (let i = 0; i < 3; i++)
    for (let j = 0; j < 3; j++)
      out[i * 3 + j] = a[i * 3] * b[j] + a[i * 3 + 1] * b[3 + j] + a[i * 3 + 2] * b[6 + j];
  return out;
}

/** The turn in a matrix (its polar decomposition, by Newton's method); none in one that is folded flat. */
function turnOf(m: Float64Array): Float64Array {
  let r = Float64Array.from(m);
  const size = Math.cbrt(Math.abs(det3(r)));
  if (!(det3(r) > 0) || !(size > 1e-12)) return Float64Array.of(1, 0, 0, 0, 1, 0, 0, 0, 1);
  for (let i = 0; i < 9; i++) r[i] /= size;
  for (let k = 0; k < 24; k++) {
    const v = inverse3(r);
    const next = new Float64Array(9);
    let moved = 0;
    for (let i = 0; i < 3; i++)
      for (let j = 0; j < 3; j++) {
        next[i * 3 + j] = 0.5 * (r[i * 3 + j] + v[j * 3 + i]);
        moved = Math.max(moved, Math.abs(next[i * 3 + j] - r[i * 3 + j]));
      }
    r = next;
    if (moved < 1e-9) break;
  }
  return r;
}

export class ClothSolver {
  /** The state: places and speeds. */
  readonly x: Float32Array;
  readonly v: Float32Array;
  private readonly before: Float32Array;
  private readonly weight: Float64Array;
  private readonly most: Float64Array;
  /** Contacts, up to one for each collider and point: point, collider, triangle; weights and direction. */
  private contacts = 0;
  private cInt = new Int32Array(0);
  private cNum = new Float64Array(0);
  private readonly air: Float64Array;
  private readonly push: Float64Array;
  private readonly hit = new Float64Array(9);
  /** Distance kept from sharp edges. */
  private readonly edge: number;
  private pairs: Int32Array = new Int32Array(0);
  /** Gravity of each point as a share of the scene's. */
  private readonly falls: Float64Array;
  private readonly kilos: number;

  constructor(
    readonly body: ClothBody,
    readonly s: ClothSettings,
    start: Float64Array,
    readonly colliders: readonly MeshCollider[],
  ) {
    const { n } = body;
    this.x = Float32Array.from(start);
    this.v = new Float32Array(n * 3);
    this.before = new Float32Array(n * 3);
    this.weight = new Float64Array(n);
    this.most = new Float64Array(n);
    this.air = new Float64Array(n * 6);
    this.push = new Float64Array(n * 3);
    this.kilos = body.mass.reduce((a, b) => a + b, 0) || 1;
    this.falls = new Float64Array(n).fill(1);
    for (const l of body.loads) this.falls[l.point] = l.gravity;
    const lengths = body.edgeLength;
    const mean = lengths.length ? lengths.reduce((a, b) => a + b, 0) / lengths.length : 0;
    this.edge = Math.max(s.thickness, Math.min(0.1, 0.5 * mean));
    for (let i = 0; i < n; i++) {
      const free = 1 - body.held[i];
      this.weight[i] = free <= 1e-4 ? 0 : 1 / body.mass[i];
      // held by half it moves a little, not by half
      this.most[i] =
        free <= 1e-4
          ? 0
          : s.loose > 0
            ? s.loose * free * free
            : free < 1
              ? (0.6 * free * free) / (1 - free)
              : 0;
    }
  }

  /** Puts a kept state in place. */
  restore(x: Float32Array, v: Float32Array): void {
    this.x.set(x);
    this.v.set(v);
  }

  /**
   * One frame of `seconds`. `from`, `to`: the shape it was given at its start and end; `airs`: the air then
   * (null: still).
   */
  step(seconds: number, from: Float64Array, to: Float64Array, airs: readonly [Air | null, Air | null]): void {
    const { s, x, v, before, body } = this;
    const { n } = body;
    this.breathe(airs);
    if (s.self) this.pairs = this.neighbours();
    const h = seconds / s.substeps;
    const [gx, gy, gz] = s.gravity;
    const keep = Math.max(0, 1 - s.damping * h);
    const every = Math.max(1, Math.floor(s.substeps / LOOKS));
    for (let q = 0; q < s.substeps; q++) {
      if (q % every === 0 && q / every < LOOKS) {
        const t = Math.min(1, (q + every / 2) / s.substeps);
        for (const c of this.colliders) c.at(t);
        this.look(every * h);
        this.lookAtSpikes();
      }
      this.blow((q + 0.5) / s.substeps, h);
      const share = (q + 1) / s.substeps;
      for (let i = 0; i < n; i++) {
        const c = i * 3;
        before[c] = x[c];
        before[c + 1] = x[c + 1];
        before[c + 2] = x[c + 2];
        if (this.weight[i] === 0) {
          for (let a = 0; a < 3; a++) x[c + a] = from[c + a] + (to[c + a] - from[c + a]) * share;
          continue;
        }
        const w = this.weight[i];
        const g = this.falls[i];
        v[c] = (v[c] + h * (gx * g + this.push[c] * w)) * keep;
        v[c + 1] = (v[c + 1] + h * (gy * g + this.push[c + 1] * w)) * keep;
        v[c + 2] = (v[c + 2] + h * (gz * g + this.push[c + 2] * w)) * keep;
        x[c] += v[c] * h;
        x[c + 1] += v[c + 1] * h;
        x[c + 2] += v[c + 2] * h;
      }
      if (s.soft) this.match(from, to, share, h);
      this.lengths(h, (q & 1) === 1);
      if (s.self) this.apart();
      this.limits(from, to, share);
      this.touch(share);
      if (this.spikes.length) this.pierce();
      for (let i = 0; i < n * 3; i++) v[i] = (x[i] - before[i]) / h;
      this.calm(h);
    }
  }

  // ------------------------------------------------------------------ air

  /** The air at every point at the start and end of the frame, with the eddies that make a cloth flutter. */
  private breathe(airs: readonly [Air | null, Air | null]): void {
    const { x, air, body, s } = this;
    air.fill(0);
    const o = new Float64Array(3);
    const N = new Float64Array(4);
    airs.forEach((a, k) => {
      if (!a?.blows) return;
      for (let i = 0; i < body.n; i++) {
        const c = i * 3;
        a.wind(x[c], x[c + 1], x[c + 2], o);
        const speed = Math.sqrt(o[0] * o[0] + o[1] * o[1] + o[2] * o[2]);
        const t = a.seconds;
        // (eddies half a metre large that the wind takes along)
        gradientNoise(
          (x[c] - o[0] * t) / 0.55,
          (x[c + 1] - o[1] * t) / 0.55,
          (x[c + 2] - o[2] * t) / 0.55 + t * 0.7,
          s.seed ^ 0x2c1,
          N,
        );
        const at = i * 6 + k * 3;
        air[at] = (o[0] + 0.32 * speed * N[1]) * s.catches;
        air[at + 1] = (o[1] + 0.32 * speed * N[2]) * s.catches;
        air[at + 2] = (o[2] + 0.32 * speed * N[3]) * s.catches;
      }
    });
    this.fields = airs[1]?.pushes ? airs[1] : null;
  }
  private fields: Air | null = null;

  /** The forces on every point a share `t` of the frame in, into `push` (N). */
  private blow(t: number, h: number): void {
    const { x, v, push, air, body } = this;
    push.fill(0);
    const { tris } = body;
    for (let k = 0; k < tris.length; k += 3) {
      const [i, j, l] = [tris[k], tris[k + 1], tris[k + 2]];
      const [a, b, c] = [i * 3, j * 3, l * 3];
      const ux = x[b] - x[a];
      const uy = x[b + 1] - x[a + 1];
      const uz = x[b + 2] - x[a + 2];
      const wx = x[c] - x[a];
      const wy = x[c + 1] - x[a + 1];
      const wz = x[c + 2] - x[a + 2];
      let nx = uy * wz - uz * wy;
      let ny = uz * wx - ux * wz;
      let nz = ux * wy - uy * wx;
      const l2 = Math.sqrt(nx * nx + ny * ny + nz * nz);
      if (l2 < 1e-14) continue;
      nx /= l2;
      ny /= l2;
      nz /= l2;
      const [p, q, r] = [i * 6, j * 6, l * 6];
      const e = 1 - t;
      // the air against the face
      const rx =
        ((air[p] + air[q] + air[r]) * e + (air[p + 3] + air[q + 3] + air[r + 3]) * t - v[a] - v[b] - v[c]) /
        3;
      const ry =
        ((air[p + 1] + air[q + 1] + air[r + 1]) * e +
          (air[p + 4] + air[q + 4] + air[r + 4]) * t -
          v[a + 1] -
          v[b + 1] -
          v[c + 1]) /
        3;
      const rz =
        ((air[p + 2] + air[q + 2] + air[r + 2]) * e +
          (air[p + 5] + air[q + 5] + air[r + 5]) * t -
          v[a + 2] -
          v[b + 2] -
          v[c + 2]) /
        3;
      const speed = Math.sqrt(rx * rx + ry * ry + rz * rz);
      if (speed < 1e-6) continue;
      const into = (rx * nx + ry * ny + rz * nz) / speed;
      // drag along the air and lift along the normal, both with how squarely it meets the face; and a
      // little friction along the cloth: ¼ρ·A·v² (it gives way and spills air), a third for each corner
      const f = (0.27 * (l2 / 2) * speed * speed) / 3;
      const drag = f * (0.45 * Math.abs(into) + 0.035);
      const lift = f * 0.85 * into;
      let fx = (drag * rx) / speed + lift * nx;
      let fy = (drag * ry) / speed + lift * ny;
      let fz = (drag * rz) / speed + lift * nz;
      // in one step a face is at most taken along by the air
      const m = Math.min(body.mass[i], body.mass[j], body.mass[l]);
      const top = (0.5 * speed * m) / h;
      const force = Math.sqrt(fx * fx + fy * fy + fz * fz);
      if (force > top) {
        const g = top / force;
        fx *= g;
        fy *= g;
        fz *= g;
      }
      push[a] += fx;
      push[a + 1] += fy;
      push[a + 2] += fz;
      push[b] += fx;
      push[b + 1] += fy;
      push[b + 2] += fz;
      push[c] += fx;
      push[c + 1] += fy;
      push[c + 2] += fz;
    }
    if (this.s.soft) {
      // a body is blown along as a whole: its skin does not flutter
      const f = [0, 0, 0];
      let all = 0;
      for (let i = 0; i < body.n; i++) {
        all += body.mass[i];
        for (let a = 0; a < 3; a++) f[a] += push[i * 3 + a];
      }
      for (let i = 0; i < push.length; i++) push[i] = (f[i % 3] * body.mass[(i / 3) | 0]) / all;
    }
    for (const l of body.loads) {
      if (!(l.area > 0)) continue;
      const [c, p] = [l.point * 3, l.point * 6];
      const r = [0, 1, 2].map((a) => air[p + a] * (1 - t) + air[p + 3 + a] * t - v[c + a]);
      const speed = Math.hypot(r[0], r[1], r[2]);
      // ½ρ·c·A·v², at most what takes it along with the air
      const k = Math.min(0.32 * l.area * speed, (0.5 * body.mass[l.point]) / h);
      for (let a = 0; a < 3; a++) push[c + a] += k * r[a];
    }
    const { fields } = this;
    if (!fields) return;
    const o = new Float64Array(3);
    for (let i = 0; i < body.n; i++) {
      const c = i * 3;
      fields.push(x[c], x[c + 1], x[c + 2], v[c], v[c + 1], v[c + 2], o);
      for (let a = 0; a < 3; a++) push[c + a] += o[a] * body.mass[i];
    }
  }

  /** Neighbours take on each other's speed: what jitters calms down, what swings goes on. */
  private calm(h: number): void {
    const k = Math.min(0.3, this.s.smooth * h);
    if (k <= 0) return;
    const { v, weight, body } = this;
    const { edges } = body;
    for (let e = 0; e < edges.length; e += 2) {
      const [i, j] = [edges[e], edges[e + 1]];
      const [wi, wj] = [weight[i], weight[j]];
      if (wi + wj === 0) continue;
      const [a, b] = [i * 3, j * 3];
      const s = k / (wi + wj);
      for (let c = 0; c < 3; c++) {
        const d = (v[b + c] - v[a + c]) * s;
        v[a + c] += d * wi;
        v[b + c] -= d * wj;
      }
    }
  }

  // ------------------------------------------------------------------ the shape of a soft body

  /**
   * Draws the points towards the shape they were given, turned and pressed as they are now: the best linear
   * map from the shape to the points (Müller and others, Meshless Deformations Based on Shape Matching, 2005).
   */
  private match(from: Float64Array, to: Float64Array, t: number, h: number): void {
    const { x, weight, body } = this;
    const { hertz, squash } = this.s.soft!;
    const { n, mass } = body;
    const shape = (i: number) => from[i] + (to[i] - from[i]) * t;
    const c = [0, 0, 0];
    const q = [0, 0, 0];
    let all = 0;
    for (let i = 0; i < n; i++) {
      const m = mass[i];
      all += m;
      for (let a = 0; a < 3; a++) {
        c[a] += m * x[i * 3 + a];
        q[a] += m * shape(i * 3 + a);
      }
    }
    for (let a = 0; a < 3; a++) {
      c[a] /= all;
      q[a] /= all;
    }
    const P = new Float64Array(9);
    const Q = new Float64Array(9);
    for (let i = 0; i < n; i++) {
      const m = mass[i];
      for (let a = 0; a < 3; a++) {
        const p = m * (x[i * 3 + a] - c[a]);
        const s = m * (shape(i * 3 + a) - q[a]);
        for (let b = 0; b < 3; b++) {
          const o = shape(i * 3 + b) - q[b];
          P[a * 3 + b] += p * o;
          Q[a * 3 + b] += s * o;
        }
      }
    }
    // a flat shape has no thickness to work with
    const some = 1e-6 * (Q[0] + Q[4] + Q[8]) + 1e-15;
    for (let a = 0; a < 3; a++) Q[a * 4] += some;
    const A = times3(P, inverse3(Q));
    const R = turnOf(P);
    // the volume stays: what is pressed flat gets wide
    const d = det3(A);
    const even = d > 0.05 ? 1 / Math.cbrt(d) : 0;
    const M = new Float64Array(9);
    for (let k = 0; k < 9; k++) M[k] = even ? squash * even * A[k] + (1 - squash) * R[k] : R[k];
    // the farther it is pressed out of its shape, the harder it pushes back
    let strain = 0;
    for (let i = 0; i < 9; i++) strain += (A[i] - R[i]) ** 2;
    const k = Math.min(0.9, (TAU * hertz * h) ** 2 * (1 + 7 * Math.min(4, strain)));
    for (let i = 0; i < n; i++) {
      if (weight[i] === 0) continue;
      const o = i * 3;
      const [a, b, e] = [shape(o) - q[0], shape(o + 1) - q[1], shape(o + 2) - q[2]];
      for (let r = 0; r < 3; r++)
        x[o + r] += k * (c[r] + M[r * 3] * a + M[r * 3 + 1] * b + M[r * 3 + 2] * e - x[o + r]);
    }
  }

  // ------------------------------------------------------------------ lengths

  private lengths(h: number, back: boolean): void {
    const { body, s } = this;
    if (s.soft) {
      // its skin only keeps neighbours together: the same for a light body as for a heavy one
      const give = (2 * body.n * SKIN) / this.kilos;
      this.hold(body.edges, body.edgeLength, give, false, back);
      return;
    }
    this.hold(body.folds, body.foldLength, s.foldGive / (h * h), true, back);
    this.hold(body.edges, body.edgeLength, s.stretchGive / (h * h), false, back);
    // no point gets farther from what holds it than the cloth is long
    const { x, weight } = this;
    const { tether, tetherLength } = body;
    for (let i = 0; i < tether.length; i++) {
      const j = tether[i];
      if (j < 0 || weight[i] === 0) continue;
      const [a, b] = [i * 3, j * 3];
      const dx = x[a] - x[b];
      const dy = x[a + 1] - x[b + 1];
      const dz = x[a + 2] - x[b + 2];
      const l = Math.sqrt(dx * dx + dy * dy + dz * dz);
      const most = tetherLength[i];
      if (l <= most) continue;
      const k = most / l - 1;
      x[a] += dx * k;
      x[a + 1] += dy * k;
      x[a + 2] += dz * k;
    }
  }

  private hold(pairs: Int32Array, length: Float64Array, give: number, folds: boolean, back: boolean): void {
    const { x, weight } = this;
    const count = length.length;
    for (let q = 0; q < count; q++) {
      const e = back ? count - 1 - q : q;
      const [i, j] = [pairs[e * 2], pairs[e * 2 + 1]];
      const [wi, wj] = [weight[i], weight[j]];
      const w = wi + wj;
      if (w === 0) continue;
      const [a, b] = [i * 3, j * 3];
      const dx = x[a] - x[b];
      const dy = x[a + 1] - x[b + 1];
      const dz = x[a + 2] - x[b + 2];
      const l = Math.sqrt(dx * dx + dy * dy + dz * dz);
      const off = l - length[e];
      if (l < 1e-9 || (folds && off >= 0)) continue;
      const k = off / (l * (w + give));
      x[a] -= dx * k * wi;
      x[a + 1] -= dy * k * wi;
      x[a + 2] -= dz * k * wi;
      x[b] += dx * k * wj;
      x[b + 1] += dy * k * wj;
      x[b + 2] += dz * k * wj;
    }
  }

  /** Points that are partly held stay near the shape the cloth was given. */
  private limits(from: Float64Array, to: Float64Array, t: number): void {
    const { x, most, weight } = this;
    for (let i = 0; i < most.length; i++) {
      const r = most[i];
      if (r <= 0 || weight[i] === 0) continue;
      const c = i * 3;
      const px = from[c] + (to[c] - from[c]) * t;
      const py = from[c + 1] + (to[c + 1] - from[c + 1]) * t;
      const pz = from[c + 2] + (to[c + 2] - from[c + 2]) * t;
      const dx = x[c] - px;
      const dy = x[c + 1] - py;
      const dz = x[c + 2] - pz;
      const l = Math.sqrt(dx * dx + dy * dy + dz * dz);
      if (l <= r) continue;
      const k = r / l;
      x[c] = px + dx * k;
      x[c + 1] = py + dy * k;
      x[c + 2] = pz + dz * k;
    }
  }

  // ------------------------------------------------------------------ contacts

  /** Finds what each point may touch within the next `seconds`. */
  private look(seconds: number): void {
    const { x, v, s, weight, body, hit } = this;
    this.contacts = 0;
    const most = body.n * this.colliders.length;
    if (this.cInt.length < most * 3) {
      this.cInt = new Int32Array(most * 3);
      this.cNum = new Float64Array(most * 7);
    }
    this.colliders.forEach((c, k) => {
      for (let i = 0; i < body.n; i++) {
        if (weight[i] === 0) continue;
        const o = i * 3;
        const speed = Math.sqrt(v[o] * v[o] + v[o + 1] * v[o + 1] + v[o + 2] * v[o + 2]);
        const px = x[o] + v[o] * seconds * 0.5;
        const py = x[o + 1] + v[o + 1] * seconds * 0.5;
        const pz = x[o + 2] + v[o + 2] * seconds * 0.5;
        const far = Math.min(DEEP, this.edge + LOOK + speed * seconds);
        const b = c.box;
        if (
          px < b[0] - far ||
          py < b[1] - far ||
          pz < b[2] - far ||
          px > b[3] + far ||
          py > b[4] + far ||
          pz > b[5] + far
        )
          continue;
        // (from inside a body the way out may be longer than what is touched from outside)
        const t = c.closest(px, py, pz, Math.max(far, 0.12), hit);
        if (t < 0) continue;
        let dx = px - hit[0];
        let dy = py - hit[1];
        let dz = pz - hit[2];
        const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
        // (a point goes round a sharp edge a little farther out: the cloth between two points cuts the corner)
        const sharp = Math.min(hit[3], hit[4], hit[5]) < 1e-3 && c.facing(t, dx, dy, dz) < 0.93 * d;
        const corner = Math.max(hit[3], hit[4], hit[5]) > 0.97;
        const out = dx * hit[6] + dy * hit[7] + dz * hit[8] >= 0;
        if (out && d > far) continue;
        if (out && d > 1e-5) {
          dx /= d;
          dy /= d;
          dz /= d;
        } else [dx, dy, dz] = [hit[6], hit[7], hit[8]];
        const at = this.contacts++;
        this.cInt[at * 3] = i;
        this.cInt[at * 3 + 1] = k;
        this.cInt[at * 3 + 2] = t;
        this.cNum.set(
          [hit[3], hit[4], hit[5], dx, dy, dz, sharp ? this.edge * (corner ? 1.6 : 1) : s.thickness],
          at * 7,
        );
      }
    });
  }

  /** Finds the faces near the sharp corners of what the cloth lies on. */
  private lookAtSpikes(): void {
    const { x, body, spikes } = this;
    const { tris } = body;
    spikes.length = 0;
    const p = this.point;
    this.colliders.forEach((c) => {
      for (let k = 0; k < c.spikes.length; k++) {
        c.spike(k, p);
        const [px, py, pz] = p;
        for (let t = 0; t < tris.length; t += 3) {
          const [i, j, l] = [tris[t] * 3, tris[t + 1] * 3, tris[t + 2] * 3];
          if (
            Math.min(x[i], x[j], x[l]) - NEAR < px &&
            Math.max(x[i], x[j], x[l]) + NEAR > px &&
            Math.min(x[i + 1], x[j + 1], x[l + 1]) - NEAR < py &&
            Math.max(x[i + 1], x[j + 1], x[l + 1]) + NEAR > py &&
            Math.min(x[i + 2], x[j + 2], x[l + 2]) - NEAR < pz &&
            Math.max(x[i + 2], x[j + 2], x[l + 2]) + NEAR > pz
          )
            spikes.push(px, py, pz, p[3], p[4], p[5], i, j, l);
        }
      }
    });
  }
  private readonly spikes: number[] = [];
  private readonly point = new Float64Array(6);

  /** Lifts a face that a sharp corner pierces off its tip. */
  private pierce(): void {
    const { x, weight, spikes, s } = this;
    for (let q = 0; q < spikes.length; q += 9) {
      const [px, py, pz, nx, ny, nz, i, j, l] = [0, 1, 2, 3, 4, 5, 6, 7, 8].map((k) => spikes[q + k]);
      // the line through the tip along its way out, against the face
      const [ux, uy, uz] = [x[j] - x[i], x[j + 1] - x[i + 1], x[j + 2] - x[i + 2]];
      const [vx, vy, vz] = [x[l] - x[i], x[l + 1] - x[i + 1], x[l + 2] - x[i + 2]];
      const [hx, hy, hz] = [ny * vz - nz * vy, nz * vx - nx * vz, nx * vy - ny * vx];
      const det = ux * hx + uy * hy + uz * hz;
      if (Math.abs(det) < 1e-12) continue;
      const [sx, sy, sz] = [px - x[i], py - x[i + 1], pz - x[i + 2]];
      const b = (sx * hx + sy * hy + sz * hz) / det;
      if (b < 0 || b > 1) continue;
      const [kx, ky, kz] = [sy * uz - sz * uy, sz * ux - sx * uz, sx * uy - sy * ux];
      const c = (nx * kx + ny * ky + nz * kz) / det;
      if (c < 0 || b + c > 1) continue;
      const out = (vx * kx + vy * ky + vz * kz) / det;
      const lift = s.thickness - out;
      if (lift <= 0 || lift > NEAR) continue;
      const share = [1 - b - c, b, c];
      const at = [i, j, l];
      let sum = 0;
      for (let k = 0; k < 3; k++) if (weight[at[k] / 3] > 0) sum += share[k] * share[k];
      if (sum < 1e-9) continue;
      for (let k = 0; k < 3; k++) {
        if (weight[at[k] / 3] === 0) continue;
        const f = (lift * share[k]) / Math.max(sum, 0.2);
        x[at[k]] += nx * f;
        x[at[k] + 1] += ny * f;
        x[at[k] + 2] += nz * f;
      }
    }
  }

  private touch(share: number): void {
    const { x, cInt, cNum, s, weight } = this;
    const { thickness, friction } = s;
    const h = 1 / s.substeps;
    for (let q = 0; q < this.contacts; q++) {
      const i = cInt[q * 3];
      const c = this.colliders[cInt[q * 3 + 1]];
      const t = cInt[q * 3 + 2] * 3;
      const o = i * 3;
      const [u, v, w, nx, ny, nz] = [
        cNum[q * 7],
        cNum[q * 7 + 1],
        cNum[q * 7 + 2],
        cNum[q * 7 + 3],
        cNum[q * 7 + 4],
        cNum[q * 7 + 5],
      ];
      const [a, b, d] = [c.tris[t] * 3, c.tris[t + 1] * 3, c.tris[t + 2] * 3];
      // the point of the surface now, and how far it went in this step
      const { from, to } = c;
      const still = from === to;
      const at = (k: number): number => {
        const p = u * from[a + k] + v * from[b + k] + w * from[d + k];
        if (still) return p;
        const e = u * to[a + k] + v * to[b + k] + w * to[d + k];
        this.went[k] = (e - p) * h;
        return p + (e - p) * share;
      };
      if (still) this.went.fill(0);
      const cx = at(0);
      const cy = at(1);
      const cz = at(2);
      const depth = cNum[q * 7 + 6] - ((x[o] - cx) * nx + (x[o + 1] - cy) * ny + (x[o + 2] - cz) * nz);
      if (depth <= 0) continue;
      x[o] += nx * depth;
      x[o + 1] += ny * depth;
      x[o + 2] += nz * depth;
      this.rub(o, depth * friction, nx, ny, nz);
    }
    if (s.floor === null) return;
    this.went.fill(0);
    const floor = s.floor + thickness;
    for (let i = 0; i < weight.length; i++) {
      const o = i * 3;
      if (weight[i] === 0 || x[o + 2] >= floor) continue;
      const depth = floor - x[o + 2];
      x[o + 2] = floor;
      // (a floor under a cloth that lies holds it better than one it only brushes)
      this.rub(o, depth * friction, 0, 0, 1);
    }
  }
  private readonly went = new Float64Array(3);

  /** Takes back what a point slid along a surface in this step, up to `most` metres. */
  private rub(o: number, most: number, nx: number, ny: number, nz: number): void {
    const { x, before, went } = this;
    let dx = x[o] - before[o] - went[0];
    let dy = x[o + 1] - before[o + 1] - went[1];
    let dz = x[o + 2] - before[o + 2] - went[2];
    const n = dx * nx + dy * ny + dz * nz;
    dx -= n * nx;
    dy -= n * ny;
    dz -= n * nz;
    const l = Math.sqrt(dx * dx + dy * dy + dz * dz);
    if (l < 1e-12) return;
    const k = Math.min(1, most / l);
    x[o] -= dx * k;
    x[o + 1] -= dy * k;
    x[o + 2] -= dz * k;
  }

  // ------------------------------------------------------------------ itself

  /** Pairs of points that are near each other in space but not along the cloth. */
  private neighbours(): Int32Array {
    const { x, body, s } = this;
    const { n } = body;
    const size = Math.max(0.02, s.thickness * 5);
    const cells = new Map<number, number[]>();
    const key = (i: number, j: number, k: number) => (i * 73856093) ^ (j * 19349663) ^ (k * 83492791);
    const at = new Int32Array(n * 3);
    for (let i = 0; i < n; i++) {
      for (let a = 0; a < 3; a++) at[i * 3 + a] = Math.floor(x[i * 3 + a] / size);
      const k = key(at[i * 3], at[i * 3 + 1], at[i * 3 + 2]);
      const list = cells.get(k);
      if (list) list.push(i);
      else cells.set(k, [i]);
    }
    const out: number[] = [];
    const near = this.linked();
    for (let i = 0; i < n; i++)
      for (let a = -1; a <= 1; a++)
        for (let b = -1; b <= 1; b++)
          for (let c = -1; c <= 1; c++)
            for (const j of cells.get(key(at[i * 3] + a, at[i * 3 + 1] + b, at[i * 3 + 2] + c)) ?? []) {
              if (j <= i || out.length > n * 24) continue;
              const [p, q] = [i * 3, j * 3];
              const d = (x[p] - x[q]) ** 2 + (x[p + 1] - x[q + 1]) ** 2 + (x[p + 2] - x[q + 2]) ** 2;
              if (d < size * size && !near.has(i * n + j)) out.push(i, j);
            }
    return Int32Array.from(out);
  }

  private links: Set<number> | null = null;
  private linked(): Set<number> {
    if (this.links) return this.links;
    const { n, edges, folds } = this.body;
    const out = new Set<number>();
    for (const list of [edges, folds])
      for (let e = 0; e < list.length; e += 2)
        out.add(Math.min(list[e], list[e + 1]) * n + Math.max(list[e], list[e + 1]));
    return (this.links = out);
  }

  private apart(): void {
    const { x, weight, pairs, s } = this;
    const most = s.thickness * 2;
    for (let q = 0; q < pairs.length; q += 2) {
      const [i, j] = [pairs[q], pairs[q + 1]];
      const w = weight[i] + weight[j];
      if (w === 0) continue;
      const [a, b] = [i * 3, j * 3];
      const dx = x[a] - x[b];
      const dy = x[a + 1] - x[b + 1];
      const dz = x[a + 2] - x[b + 2];
      const l2 = dx * dx + dy * dy + dz * dz;
      if (l2 >= most * most || l2 < 1e-14) continue;
      const l = Math.sqrt(l2);
      // (softly: a knot is pulled apart, not blown apart)
      const k = (0.3 * (most - l)) / (l * w);
      x[a] += dx * k * weight[i];
      x[a + 1] += dy * k * weight[i];
      x[a + 2] += dz * k * weight[i];
      x[b] -= dx * k * weight[j];
      x[b + 1] -= dy * k * weight[j];
      x[b + 2] -= dz * k * weight[j];
    }
  }
}
