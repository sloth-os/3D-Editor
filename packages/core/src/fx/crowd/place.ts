import type { Mat4, Vec3 } from '../../math/types';
import { fract, hash01, streamKey } from '../../instancing/random';
import { gradientNoise } from '../noise';
import type { CrowdData, CrowdFlock, CrowdStanding, CrowdWalking } from './data';

/*
 * Where each member of a crowd is at a frame, which way it looks, what it does and how far it is with it.
 * Everything is a formula of the frame: nobody has to be followed from the beginning.
 */

/** The turns a member's loop may be ahead by: so many different meshes are needed for each body, no more. */
export const PHASES = 8;

export interface Member {
  /** Its place in the space of the crowd: turn and size with the feet at the origin. */
  matrix: Mat4;
  loop: string;
  /** Share of the loop that is done, 0…1. */
  phase: number;
  /** What it comes from, while it goes over to the loop: the share of the old one that is left. */
  from?: { loop: string; phase: number; left: number };
  /** Which body it is a copy of, and which colours it wears. */
  body: number;
  dress: number;
}

/** What the placing needs to know of a body. */
export interface BodyFacts {
  loops: ReadonlyMap<string, { seconds: number; stride?: number }>;
}

/** So many different dresses each body has. */
export const DRESSES = 5;

/** Heading about Z (radians, 0 looks along -Y), pitch up, roll to the right, size. */
export function facing(at: Vec3, heading: number, pitch: number, roll: number, size: number): Mat4 {
  const ch = Math.cos(heading);
  const sh = Math.sin(heading);
  const cp = Math.cos(pitch);
  const sp = Math.sin(pitch);
  const cr = Math.cos(roll);
  const sr = Math.sin(roll);
  // forward f, up u, and the side x = u × f... of a body that looks along -Y with its right at -X
  const f = [sh * cp, -ch * cp, sp];
  const side = [ch, sh, 0];
  const up0 = [-sh * sp, ch * sp, cp];
  const x = side.map((v, i) => v * cr + up0[i] * sr);
  const u = side.map((v, i) => -v * sr + up0[i] * cr);
  return [
    x[0] * size,
    x[1] * size,
    x[2] * size,
    0,
    -f[0] * size,
    -f[1] * size,
    -f[2] * size,
    0,
    u[0] * size,
    u[1] * size,
    u[2] * size,
    0,
    at[0],
    at[1],
    at[2],
    1,
  ];
}

const out4 = new Float64Array(4);
/** Smooth noise of one number, about −1…1; `line` picks another one. */
const drift = (x: number, line: number, key: number): number => {
  gradientNoise(x, line * 0.731 + 0.37, line * 0.173 + 0.61, key, out4);
  return out4[0];
};

/** How long somebody takes from one thing to the next (s). */
const CHANGE = 0.4;
const smooth = (t: number): number => t * t * (3 - 2 * t);

const mix = (a: number, b: number, t: number) => a + (b - a) * t;

/** Points a constant step apart, with the way between them as a curve. */
export class Way {
  readonly length: number;
  private readonly n: number;
  private readonly step: number;

  constructor(
    private readonly p: readonly number[],
    private readonly closed: boolean,
  ) {
    this.n = Math.floor(p.length / 3);
    let sum = 0;
    const legs = closed ? this.n : this.n - 1;
    for (let i = 0; i < legs; i++) {
      const a = i * 3;
      const b = ((i + 1) % this.n) * 3;
      sum += Math.hypot(p[b] - p[a], p[b + 1] - p[a + 1], p[b + 2] - p[a + 2]);
    }
    this.length = Math.max(1e-6, sum);
    this.step = this.length / Math.max(1, legs);
  }

  /** The point `s` metres along; before the beginning and past the end it goes straight on. */
  at(s: number): Vec3 {
    const { p, n } = this;
    if (n < 2) return [p[0] ?? 0, p[1] ?? 0, p[2] ?? 0];
    let u = s / this.step;
    const point = (i: number, k: number): number => {
      if (this.closed) return p[(((i % n) + n) % n) * 3 + k];
      if (i < 0) return p[k] + (p[k] - p[3 + k]) * -i;
      if (i > n - 1) return p[(n - 1) * 3 + k] + (p[(n - 1) * 3 + k] - p[(n - 2) * 3 + k]) * (i - n + 1);
      return p[i * 3 + k];
    };
    const i = Math.floor(u);
    u -= i;
    return [0, 1, 2].map((k) => {
      const [a, b, c, d] = [point(i - 1, k), point(i, k), point(i + 1, k), point(i + 2, k)];
      return b + 0.5 * u * (c - a + u * (2 * a - 5 * b + 4 * c - d + u * (3 * (b - c) + d - a)));
    }) as unknown as Vec3;
  }
}

/** Draws what a crowd is made of from its seed. */
export class CrowdPlaces {
  private readonly key: number;
  private readonly way: Way | null;

  constructor(
    private readonly data: CrowdData,
    private readonly bodies: readonly BodyFacts[],
    private readonly fps: number,
  ) {
    this.key = streamKey(data.seed, 0xc0d);
    this.way = data.move.form === 'STANDING' ? null : new Way(data.move.way, data.move.closed);
  }

  private chance(i: number, channel: number): number {
    return hash01(this.key, i, channel);
  }

  /** All members at `frame` (fractions count). */
  members(frame: number): Member[] {
    const { move, count } = this.data;
    const n = move.form === 'STANDING' ? Math.min(count, Math.floor(move.places.length / 4)) : count;
    const out: Member[] = [];
    for (let i = 0; i < n; i++) {
      const m =
        move.form === 'STANDING'
          ? this.standing(move, i, frame)
          : move.form === 'WALKING'
            ? this.walking(move, i, frame)
            : this.flying(move, i, frame);
      if (m) out.push(m);
    }
    return out;
  }

  /** Neighbours are never the same person: the bodies take turns, in an order of the crowd's own. */
  private look(i: number) {
    const n = this.bodies.length;
    const turn = Math.floor(i / n);
    const body = (i + Math.floor(this.chance(turn, 11) * n)) % n;
    const [a, b] = this.data.size;
    const dress = this.data.same_clothes ? 0 : Math.floor(this.chance(i, 12) * DRESSES);
    // who wears the same is one of two in time, not of eight: the fewer different meshes a frame has the better
    const ahead =
      ((this.data.same_clothes
        ? Math.floor(this.chance(i, 14) * PHASES)
        : dress * 2 + (this.chance(i, 14) < 0.5 ? 0 : 1)) *
        3 +
        body * 5) %
      PHASES;
    return { body, dress, size: mix(a, b, this.chance(i, 13)), mine: ahead / PHASES };
  }

  private standing(m: CrowdStanding, i: number, frame: number): Member {
    const { body, dress, size, mine } = this.look(i);
    const at: Vec3 = [m.places[i * 4], m.places[i * 4 + 1], m.places[i * 4 + 2]];
    let now = { loop: '', phase: 0 };
    let from: Member['from'];
    for (const [k, act] of m.acts.entries()) {
      const known = act.loops.filter((x) => this.bodies[body].loops.has(x));
      if (!known.length) continue;
      const loop = known[Math.floor(this.chance(i, 40 + k) * known.length)];
      const round = this.bodies[body].loops.get(loop)!.seconds * this.fps;
      if (k === 0) {
        now = { loop, phase: fract((frame - act.frame) / round + mine) };
        continue;
      }
      let late = this.chance(i, 20 + k) ** 1.4 * act.spread;
      if (act.from && act.speed)
        late +=
          (Math.hypot(at[0] - act.from[0], at[1] - act.from[1], at[2] - act.from[2]) / act.speed) * this.fps;
      // each begins at the beginning of the loop; the moments are shared, so that meshes are
      const step = act.speed ? 2 : Math.max(1, round / PHASES);
      const begun = frame - act.frame - Math.round(late / step) * step;
      if (begun < 0) continue;
      const over = CHANGE * this.fps;
      from =
        begun < over && now.loop && now.loop !== loop
          ? { ...now, left: 1 - smooth(begun / over) }
          : undefined;
      now = { loop, phase: fract(begun / round) };
    }
    const { loop, phase } = now;
    return {
      matrix: facing(at, m.places[i * 4 + 3], 0, 0, size),
      loop,
      phase,
      ...(from && { from }),
      body,
      dress,
    };
  }

  private walking(m: CrowdWalking, i: number, frame: number): Member {
    const way = this.way!;
    const { count } = this.data;
    const { body, dress, size, mine } = this.look(i);
    const l = this.bodies[body].loops.get(m.loop);
    // lanes beside each other, and in each lane the same gap: whoever walks at one speed never meets
    const { lanes, gap } = crowdLanes(m, count, way.length);
    const lane = i % lanes;
    const row = Math.floor(i / lanes);
    const free = Math.max(0, gap - CLOSE) / gap;
    const back = lane < Math.round(lanes * m.against);
    const place = (row + this.chance(lane, 15) + (this.chance(i, 16) - 0.5) * free) * gap;
    const t = frame / this.fps;
    const s = fract((place + m.speed * t) / way.length) * way.length;
    const weave = (at: number) => 0.14 * drift(at / 5, i, this.key);
    const side = (lane + 0.5 - lanes / 2) * (m.width / lanes) + (this.chance(i, 17) - 0.5) * 0.2;
    const spot = (d: number): Vec3 => {
      const u = back ? way.length - (s + d) : s + d;
      const p = way.at(u);
      const a = way.at(u - 0.4);
      const b = way.at(u + 0.4);
      const n = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
      const off = side + weave(s + d);
      return [p[0] + ((b[1] - a[1]) / n) * off, p[1] - ((b[0] - a[0]) / n) * off, p[2]];
    };
    const at = spot(0);
    const a = spot(-0.35);
    const b = spot(0.35);
    const heading = Math.atan2(b[0] - a[0], -(b[1] - a[1]));
    const stride = l?.stride ?? 1.3;
    return {
      matrix: facing(at, heading, 0, 0, size),
      loop: m.loop,
      phase: fract((m.speed * t) / stride + mine),
      body,
      dress,
    };
  }

  private flying(m: CrowdFlock, i: number, frame: number): Member {
    const { body, dress, size, mine } = this.look(i);
    const t = (frame - m.start) / this.fps;
    const at = this.flight(m, i, t);
    const h = 0.12;
    const a = this.flight(m, i, t - h);
    const b = this.flight(m, i, t + h);
    const v = [b[0] - a[0], b[1] - a[1], b[2] - a[2]].map((x) => x / (2 * h));
    const flat = Math.hypot(v[0], v[1]) || 1e-6;
    const heading = Math.atan2(v[0], -v[1]);
    const pitch = Math.max(-m.steep, Math.min(m.steep, Math.atan2(v[2], flat) * 0.8));
    // how fast it turns to the left, against its weight
    const ax = (a[0] + b[0] - 2 * at[0]) / (h * h);
    const ay = (a[1] + b[1] - 2 * at[1]) / (h * h);
    const left = (v[0] * ay - v[1] * ax) / flat;
    const roll = Math.max(-1.2, Math.min(1.2, Math.atan2(-left, 9.81) * m.bank));

    const { loops } = this.bodies[body];
    const flap = loops.get('flap');
    const round = flap?.seconds ?? 1;
    const beats = t / round + mine;
    // they glide for whole beats at a time, some earlier than others
    const pause = drift(Math.floor(beats / 3) * 0.61, i + 900, this.key) * 0.9 + 0.5;
    const still = m.glide > 0 && loops.has('glide') && pause < m.glide;
    return {
      matrix: facing(at, heading, pitch, roll, size),
      loop: still ? 'glide' : 'flap',
      phase: fract(beats),
      body,
      dress,
    };
  }

  /** Where the `i`-th of a flock is `t` seconds after the first began. */
  private flight(m: CrowdFlock, i: number, t: number): Vec3 {
    const way = this.way!;
    const n = this.data.count;
    const c = (k: number) => this.chance(i, 30 + k);
    let across: number;
    let along: number;
    let up: number;
    if (m.shape === 'V') {
      const rank = Math.ceil(i / 2);
      const wing = i % 2 ? 1 : -1;
      const last = Math.max(1, Math.ceil((n - 1) / 2));
      across = (wing * rank * m.spread[0]) / last;
      along = (-rank * m.spread[1]) / last;
      up = (c(2) - 0.5) * m.spread[2] * 2;
    } else {
      // an even ball of places, denser towards its middle
      const r = Math.cbrt((i + 0.5) / n) * mix(0.75, 1.1, c(0));
      const h = 1 - 2 * fract(i * 0.6180339887 + c(1) * 0.05);
      const q = i * 2.399963 + c(2);
      const flat = Math.sqrt(Math.max(0, 1 - h * h));
      across = r * flat * Math.cos(q) * m.spread[0];
      along = r * flat * Math.sin(q) * m.spread[1];
      up = r * h * m.spread[2];
    }
    const loose = m.shape === 'LOOSE';
    if (m.shape === 'BALL') {
      // the whole flock is drawn out and pressed together as it goes, unevenly: a wave runs through it
      const w = t * 0.35 - along * 0.06;
      across *= 1 + 0.45 * drift(w, 1, this.key) * 2;
      along *= 1 + 0.35 * drift(w, 2, this.key) * 2;
      up = up * (1 + 0.5 * drift(w, 3, this.key) * 2) + across * 0.5 * drift(w * 0.8, 4, this.key) * 2;
    }
    const u = m.speed * t + along + (loose ? 0 : -m.spread[1]);
    const wrapped = this.data.move.form === 'FLOCK' && m.closed ? u % way.length : u;
    const p = way.at(wrapped);
    const a = way.at(wrapped - 0.6);
    const b = way.at(wrapped + 0.6);
    const k = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    const nx = -(b[1] - a[1]) / k;
    const ny = (b[0] - a[0]) / k;
    const w = m.wander * 2;
    const stray = (ch: number) =>
      w *
      (drift(t * m.rate + ch * 17.3, i, this.key) +
        (loose ? 0.45 * drift(t * m.rate * 2.7 + ch * 31.7, i + 5000, this.key) : 0));
    return [
      p[0] + nx * across + stray(1),
      p[1] + ny * across + stray(2),
      p[2] + up + stray(3) * (loose ? 0.6 : 0.5),
    ];
  }
}

/** Width of a lane, and how close behind each other people walk (m). */
export const LANE = 0.75;
export const CLOSE = 1.1;

/** The lanes of a street that is `long`, and how far behind each other people walk in them on average. */
export function crowdLanes(m: Pick<CrowdWalking, 'width'>, count: number, long: number) {
  const lanes = Math.max(1, Math.min(count, Math.floor(m.width / LANE)));
  return { lanes, gap: long / Math.ceil(count / lanes) };
}
