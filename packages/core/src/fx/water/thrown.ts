import { z } from 'zod';
import { hash01, mix32, streamKey } from '../../instancing/random';
import { createMesh, type MeshData } from '../../mesh/types';
import { GRAVITY } from './waves';

/*
 * Water thrown up: the crown round what falls into it with the column that shoots up after it, and the jets
 * of a fountain. Every parcel of the water flies by itself from where and when it was thrown, so the shape at
 * a moment follows from the moment alone: a sheet is a row of parcels thrown one after another all round, a
 * jet is a row of parcels thrown one after another at one place.
 *
 * A vertex stays with its parcel from frame to frame, which the motion blur needs. The object's origin is on
 * the surface of the water, its Z axis points up.
 */

export const thrownSchema = z.object({
  kind: z.enum(['CROWN', 'FOUNTAIN']).default('CROWN'),
  /** Frame it is thrown at or starts at (null: it has always run), and at which a fountain stops. */
  frame: z.number().nullable().default(1),
  end: z.number().nullable().default(null),
  /** How much water (1: as made), and how much slower than life its time runs (a large scale wants more). */
  amount: z.number().min(0).max(4).default(1),
  slow: z.number().min(0.05).max(100).default(1),
  seed: z.number().int().default(0),
});
export type ThrownParams = z.infer<typeof thrownSchema>;

const TAU = 2 * Math.PI;
const clamp01 = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x);
const smooth = (a: number, b: number, x: number) => {
  const t = clamp01((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};
/** Smooth noise in 0…1 on a line. */
function noise1(key: number, x: number, channel: number): number {
  const i = Math.floor(x);
  const t = x - i;
  const a = hash01(key, i, channel);
  return a + (hash01(key, i + 1, channel) - a) * t * t * (3 - 2 * t);
}

/** A mesh in the making with a fixed number of vertices. */
class Shape {
  readonly positions: number[];
  readonly faces: number[][] = [];
  private n = 0;

  constructor(vertices: number) {
    this.positions = new Array<number>(vertices * 3).fill(0);
  }

  add(x: number, y: number, h: number): number {
    const i = this.n++;
    this.positions[i * 3] = x;
    this.positions[i * 3 + 1] = y;
    this.positions[i * 3 + 2] = h;
    return i;
  }

  /** A drop: a ball drawn long along its velocity. Radius 0 keeps its vertices without faces. */
  drop(x: number, y: number, h: number, r: number, vx: number, vy: number, vz: number): void {
    const v = Math.hypot(vx, vy, vz) || 1;
    const long = 1 + Math.min(1.1, 0.16 * v);
    const thin = 1 / Math.sqrt(long);
    const [ax, ay, az] = [vx / v, vy / v, vz / v];
    // two directions across
    const flat = Math.hypot(ax, ay);
    const [bx, by] = flat > 1e-4 ? [-ay / flat, ax / flat] : [1, 0];
    const [cx, cy, cz] = [-az * by, az * bx, ax * by - ay * bx];
    const first = this.n;
    this.add(x - ax * r * long, y - ay * r * long, h - az * r * long);
    for (let j = 1; j <= DROP_ROWS; j++) {
      const p = (Math.PI * j) / (DROP_ROWS + 1);
      const along = -Math.cos(p) * r * long;
      const out = Math.sin(p) * r * thin;
      for (let i = 0; i < DROP_SIDES; i++) {
        const a = (TAU * i) / DROP_SIDES;
        const [c, s] = [Math.cos(a) * out, Math.sin(a) * out];
        this.add(x + ax * along + bx * c + cx * s, y + ay * along + by * c + cy * s, h + az * along + cz * s);
      }
    }
    const last = this.add(x + ax * r * long, y + ay * r * long, h + az * r * long);
    if (!(r > 0)) return;
    const at = (j: number, i: number) => first + 1 + j * DROP_SIDES + (i % DROP_SIDES);
    for (let i = 0; i < DROP_SIDES; i++) {
      this.faces.push([first, at(0, i + 1), at(0, i)]);
      for (let j = 0; j + 1 < DROP_ROWS; j++)
        this.faces.push([at(j, i), at(j, i + 1), at(j + 1, i + 1), at(j + 1, i)]);
      this.faces.push([at(DROP_ROWS - 1, i), at(DROP_ROWS - 1, i + 1), last]);
    }
  }

  mesh(): MeshData {
    return createMesh({
      positions: this.positions,
      faces: this.faces,
      faceSmooth: this.faces.map(() => true),
    });
  }
}

const DROP_SIDES = 6;
const DROP_ROWS = 3;
const DROP_VERTICES = DROP_SIDES * DROP_ROWS + 2;

// ------------------------------------------------------------------------------------------ the crown

const AROUND = 96;
const ROWS = 9;
/** Seconds over which the sheet is thrown up. */
const PUSH = 0.15;
const FINGERS = 17;
const FINGER_DROPS = 7;
const COLUMN_ROWS = 14;
const COLUMN_SIDES = 10;
/** The column starts so late, and is pushed up for so long. */
const COLUMN_AT = 0.42;
const COLUMN_PUSH = 0.42;

const CH = { A: 1, B: 2, C: 3, D: 4, E: 5, F: 6 } as const;

function crown(p: ThrownParams, s: number): MeshData {
  const key = mix32(streamKey(p.seed, 0x5b1a));
  const big = Math.cbrt(p.amount);
  const out = new Shape(
    AROUND * (ROWS + 1) * 2 + (FINGERS * FINGER_DROPS + 3) * DROP_VERTICES + COLUMN_ROWS * COLUMN_SIDES + 1,
  );
  // where the fingers of its rim are
  const fingers = Array.from({ length: FINGERS }, (_, k) => ({
    at: ((k + 0.75 * (hash01(key, k, CH.A) - 0.5)) / FINGERS) * TAU,
    high: 0.6 + 0.5 * hash01(key, k, CH.B),
  }));
  /** How much the rim is drawn up into a finger in a direction (0…1), and how strong the throw is there. */
  const finger = (a: number): number => {
    let f = 0;
    for (const { at, high } of fingers) {
      let d = Math.abs(a - at) % TAU;
      if (d > Math.PI) d = TAU - d;
      f = Math.max(f, high * Math.exp(-((d * FINGERS * 0.7) ** 2)));
    }
    return f;
  };
  const uneven = (a: number) =>
    1 +
    0.12 * Math.cos(a - TAU * hash01(key, 0, CH.C)) +
    0.07 * Math.cos(2 * a - TAU * hash01(key, 1, CH.C)) +
    0.04 * Math.cos(5 * a - TAU * hash01(key, 2, CH.C));
  /** Place out from the middle, height and speeds of what was thrown at `t` with a share `more` of force. */
  const flies = (t: number, more: number): [number, number, number, number] => {
    const u = clamp01(t / PUSH);
    const age = s - t;
    const start = big * (0.2 + 0.16 * Math.sqrt(u));
    const up = big * 3.7 * (1 - 0.62 * u) * more;
    const outwards = big * (0.95 + 0.6 * (1 - u));
    if (age <= 0) return [big * (0.2 + 0.16 * Math.sqrt(clamp01(s / PUSH))), 0, 0, 0];
    // the air holds the thin sheet back a little
    const r = start + (outwards * (1 - Math.exp(-0.9 * age))) / 0.9;
    return [r, up * age - 0.5 * GRAVITY * age * age, outwards, up - GRAVITY * age];
  };

  // the sheet: up its outer side and down its inner one
  const thins = 1 - 0.72 * smooth(0.05, 0.6, s);
  const gone = 1 - smooth(0.6, 0.8, s);
  // the fingers have thrown off what they had, and the torn sheet falls faster than it flew
  const drawn = 1 - smooth(0.3, 0.6, s);
  const falls = 1 - 0.92 * smooth(0.36, 0.76, s);
  const up: number[] = [];
  for (let i = 0; i < AROUND; i++) {
    const a = (TAU * i) / AROUND;
    const [c, d] = [Math.cos(a), Math.sin(a)];
    const f = finger(a);
    const w = uneven(a);
    const rows: [number, number][] = [];
    for (let j = 0; j <= ROWS; j++) {
      const u = 1 - j / ROWS;
      const more = w * (1 + 0.3 * drawn * f * (1 - u) ** 2.2);
      const [r, h] = flies(PUSH * u, more);
      rows.push([r, h * falls]);
    }
    for (let j = 0; j <= ROWS; j++) {
      const [r, h] = rows[j];
      const [r0, h0] = rows[Math.max(0, j - 1)];
      const [r1, h1] = rows[Math.min(ROWS, j + 1)];
      const l = Math.hypot(r1 - r0, h1 - h0) || 1;
      // thick at its foot, thin in the middle, with a bead along the rim
      const q = j / ROWS;
      const wide = big * gone * thins * (0.05 * (1 - q) ** 2 + 0.011 + 0.02 * smooth(0.6, 1, q) * (0.5 + f));
      const [nr, nh] = [(h1 - h0) / l, -(r1 - r0) / l];
      const sink = -0.012;
      const outer = [r + nr * wide, Math.max(sink, h + nh * wide)];
      const inner = [r - nr * wide, Math.max(sink, h - nh * wide)];
      out.add(c * outer[0], d * outer[0], outer[1]);
      out.add(c * inner[0], d * inner[0], inner[1]);
      up.push(h > 0 ? 1 : 0);
    }
  }
  if (s > 0 && gone > 0) {
    const row = ROWS + 1;
    const at = (i: number, j: number, inner: number) => (i % AROUND) * row * 2 + j * 2 + inner;
    for (let i = 0; i < AROUND; i++) {
      const n = (i + 1) % AROUND;
      for (let j = 0; j < ROWS; j++) {
        if (!(up[i * row + j] || up[i * row + j + 1] || up[n * row + j] || up[n * row + j + 1])) continue;
        out.faces.push([at(i, j, 0), at(n, j, 0), at(n, j + 1, 0), at(i, j + 1, 0)]);
        out.faces.push([at(i, j, 1), at(i, j + 1, 1), at(n, j + 1, 1), at(n, j, 1)]);
      }
      if (up[i * row + ROWS] || up[n * row + ROWS])
        out.faces.push([at(i, ROWS, 0), at(n, ROWS, 0), at(n, ROWS, 1), at(i, ROWS, 1)]);
    }
  }

  // drops that leave the tips of the fingers, the fastest first
  fingers.forEach(({ at, high }, k) => {
    for (let j = 0; j < FINGER_DROPS; j++) {
      const id = k * FINGER_DROPS + j;
      const a = at + 0.24 * (hash01(key, id, CH.D) - 0.5);
      const q = hash01(key, id, CH.E);
      const more = uneven(a) * (1 + 0.3 * high) * (1.0 + 0.5 * q);
      const t = 0.03 * hash01(key, id, CH.F);
      const [r, h, vr, vz] = flies(t, more);
      const wider = 0.85 + 0.6 * hash01(key, id, CH.C);
      const reach = big * 0.2 + (r - big * 0.2) * wider;
      const size =
        big * (0.009 + 0.019 * (1 - q) * hash01(key, id, CH.B)) * smooth(0.05 + 0.03 * j, 0.14 + 0.03 * j, s);
      const seen = s > 0 && h > -size && s < 2 ? size : 0;
      out.drop(Math.cos(a) * reach, Math.sin(a) * reach, h, seen, Math.cos(a) * vr, Math.sin(a) * vr, vz);
    }
  });

  // the column that shoots up in the middle, and the drops it throws off
  const c = s - COLUMN_AT;
  const lean = TAU * hash01(key, 9, CH.A);
  const [lx, ly] = [0.1 * Math.cos(lean), 0.1 * Math.sin(lean)];
  const rise = (t: number, v: number) => (t > 0 ? v * t - 0.5 * GRAVITY * t * t : 0);
  const foot: number[] = [];
  let tall = false;
  for (let j = 0; j < COLUMN_ROWS; j++) {
    // thrown one after another, each a little slower: the first is the tip
    const u = 1 - j / (COLUMN_ROWS - 1);
    const age = c - COLUMN_PUSH * u;
    const v = big * (3.55 - 2.3 * u);
    const h = Math.max(-0.02, rise(age, v));
    if (h > 0.02) tall = true;
    const q = j / (COLUMN_ROWS - 1);
    const neck = 1 - 0.45 * Math.exp(-(((q - 0.8) / 0.07) ** 2)) * smooth(0.2, 0.5, c);
    const r =
      big * (0.085 * (1 - q) ** 1.6 + 0.034) * neck * (q > 0.96 ? 0.6 : 1) * (1 - smooth(0.75, 1.05, c));
    for (let i = 0; i < COLUMN_SIDES; i++) {
      const a = (TAU * i) / COLUMN_SIDES;
      foot.push(out.add(Math.cos(a) * r + lx * h, Math.sin(a) * r + ly * h, h));
    }
  }
  const tip = big * 3.55;
  const top = out.add(
    lx * Math.max(0, rise(c, tip)),
    ly * Math.max(0, rise(c, tip)),
    Math.max(-0.02, rise(c, tip) + 0.02 * big),
  );
  if (c > 0 && c < 1.05 && tall) {
    for (let i = 0; i < COLUMN_SIDES; i++) {
      const n = (i + 1) % COLUMN_SIDES;
      for (let j = 0; j + 1 < COLUMN_ROWS; j++)
        out.faces.push([
          foot[j * COLUMN_SIDES + i],
          foot[j * COLUMN_SIDES + n],
          foot[(j + 1) * COLUMN_SIDES + n],
          foot[(j + 1) * COLUMN_SIDES + i],
        ]);
      out.faces.push([
        foot[(COLUMN_ROWS - 1) * COLUMN_SIDES + i],
        foot[(COLUMN_ROWS - 1) * COLUMN_SIDES + n],
        top,
      ]);
    }
  }
  for (let k = 0; k < 3; k++) {
    const v = tip * (1.05 + 0.13 * k);
    const h = rise(c, v);
    const r = big * [0.034, 0.024, 0.015][k] * smooth(0.12, 0.24, c);
    const off = 0.03 * k * c;
    out.drop(
      lx * h * 1.2 + off,
      ly * h * 1.2 - off,
      h,
      c > 0 && h > -r ? r : 0,
      0,
      0,
      0.6 * (v - GRAVITY * c),
    );
  }
  return out.mesh();
}

// ------------------------------------------------------------------------------------------ the fountain

const THREADS = 24;
const THREAD_SIDES = 5;
/** Seconds between the parcels of a jet; seconds the longest of them flies. */
const BEAT = 1 / 44;
const FLIGHT = 1.36;
/** Parcels wait so long at the nozzle, unseen, before they are thrown (longer than the shutter is open). */
const WAIT = 0.16;
const SLOTS = Math.ceil((FLIGHT + WAIT) / BEAT) + 1;
/** Speed at the nozzle (m/s): it rises 1.8 m. */
export const JET_SPEED = 5.95;

/** Seconds since the start and to the end, in the fountain's own time. */
interface Runs {
  from: number;
  to: number;
}

function fountain(p: ThrownParams, now: number, runs: Runs): MeshData {
  const key = mix32(streamKey(p.seed, 0xf047));
  const big = Math.sqrt(p.amount);
  const out = new Shape(THREADS * SLOTS * THREAD_SIDES);
  const newest = Math.floor((now + WAIT) / BEAT);
  const round = Array.from({ length: THREAD_SIDES }, (_, i) => [
    Math.cos((TAU * i) / THREAD_SIDES),
    Math.sin((TAU * i) / THREAD_SIDES),
  ]);
  for (let k = 0; k < THREADS; k++) {
    // one straight up, the others round it, the outer ones thinner
    const ring = k === 0 ? 0 : k < 8 ? 1 : 2;
    const a = k * 2.399963 + 0.4 * hash01(key, k, CH.A);
    const tilt =
      ring === 0
        ? 0.012
        : ring === 1
          ? 0.05 + 0.02 * hash01(key, k, CH.B)
          : 0.09 + 0.045 * hash01(key, k, CH.B);
    const force =
      ring === 0 ? 1 : ring === 1 ? 0.985 - 0.03 * hash01(key, k, CH.C) : 0.95 - 0.09 * hash01(key, k, CH.C);
    const thick = big * [0.032, 0.023, 0.014][ring];
    // it holds together for so long, then it breaks into pieces
    const whole = [0.5, 0.38, 0.3][ring];
    const radii = new Float64Array(SLOTS);
    for (let slot = 0; slot < SLOTS; slot++) {
      // the parcel that has this slot now: it keeps it for as long as it flies
      const parcel = newest - ((((newest - slot) % SLOTS) + SLOTS) % SLOTS);
      const thrown = parcel * BEAT;
      const age = now - thrown;
      const gust = noise1(key, thrown * 2.1 + k * 7.7, CH.D) - 0.5;
      const v = JET_SPEED * force * (1 + 0.05 * gust);
      const sway = 0.02 * (noise1(key, thrown * 1.7 + k * 3.3, CH.E) - 0.5);
      const lean = tilt + sway;
      const t = Math.max(0, age);
      const vr = v * Math.sin(lean);
      const vz = v * Math.cos(lean);
      const r = 0.012 * ring + vr * t;
      const h = vz * t - 0.5 * GRAVITY * t * t;
      const turn = a + 0.06 * Math.sin(thrown * 1.9 + k);
      const [c, s] = [Math.cos(turn), Math.sin(turn)];
      const beads = noise1(key, thrown * 13 + k * 31.7, CH.F);
      const cut = 0.62 * smooth(whole, 1.25, age);
      const stretch = 1 / Math.sqrt(1 + 1.6 * t);
      const lives = age > 0 && h > -0.03 && thrown >= runs.from && thrown <= runs.to;
      const body = Math.max(0, (beads * 0.6 + 0.4 - cut) / 0.8);
      const radius = lives
        ? thick * stretch * Math.sqrt(body) * (1 + 0.8 * smooth(whole, 1, age)) * smooth(0, 0.02, age)
        : 0;
      radii[slot] = radius;
      // across the way it flies
      const speed = Math.hypot(vr, vz - GRAVITY * t) || 1;
      const [tr, th] = [vr / speed, (vz - GRAVITY * t) / speed];
      for (const [cx, cy] of round) {
        const o = cx * radius;
        const w = cy * radius;
        const rr = r + o * th;
        out.add(c * rr - s * w, s * rr + c * w, Math.max(-0.02, h - o * tr));
      }
    }
    const at = (slot: number, i: number) => (k * SLOTS + slot) * THREAD_SIDES + (i % THREAD_SIDES);
    for (let q = 1; q < SLOTS; q++) {
      // from the older parcel to the younger one
      const old = (((newest - q) % SLOTS) + SLOTS) % SLOTS;
      const young = (((newest - q + 1) % SLOTS) + SLOTS) % SLOTS;
      if (!(radii[old] > 0) && !(radii[young] > 0)) continue;
      for (let i = 0; i < THREAD_SIDES; i++)
        out.faces.push([at(young, i), at(young, i + 1), at(old, i + 1), at(old, i)]);
    }
  }
  return out.mesh();
}

/** The most faces of a kind. */
export const THROWN_FACES = {
  CROWN:
    2 * AROUND * (ROWS + 1) +
    (FINGERS * FINGER_DROPS + 3) * DROP_SIDES * (DROP_ROWS + 1) +
    COLUMN_ROWS * COLUMN_SIDES,
  FOUNTAIN: THREADS * SLOTS * THREAD_SIDES,
} as const;

/** The water in the air at a frame. */
export function thrownWater(p: ThrownParams, frame: number, fps: number): MeshData {
  const second = fps * p.slow;
  if (p.kind === 'CROWN') return crown(p, (frame - (p.frame ?? 1)) / second);
  const from = p.frame === null ? -Infinity : p.frame / second;
  return fountain(p, frame / second, { from, to: p.end === null ? Infinity : p.end / second });
}
