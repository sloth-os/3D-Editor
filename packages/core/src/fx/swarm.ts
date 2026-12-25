import { z } from 'zod';
import type { Mat4, Vec3 } from '../math/types';
import { hash01, mix32, streamKey } from '../instancing/random';
import type { SpriteBatch } from './types';

/*
 * A swarm of small lights that moves like one creature (ObjectData.swarm): fireflies that sleep in the grass,
 * wake one after another, rise round somebody, wind up a tower as a ribbon and stream through a window.
 *
 * The swarm has a way: places with frames. Every light goes the same way, each a little later than the one
 * before it (its `lag`), so a swarm on the move is a ribbon as long as its delay, and a swarm that arrives
 * gathers light by light. At a place each has a place of its own in the form the swarm takes there. Where a
 * light is at a frame follows from the frame alone.
 */

export const SWARM_FORMS = ['REST', 'CLOUD', 'RING', 'STREAM', 'FILL'] as const;
export type SwarmForm = (typeof SWARM_FORMS)[number];

const vec = z.tuple([
  z.number().min(-1e5).max(1e5),
  z.number().min(-1e5).max(1e5),
  z.number().min(-1e5).max(1e5),
]);

export const swarmPointSchema = z.object({
  /** Frame at which the first light is there, and frames until the last one is. */
  frame: z.number(),
  after: z.number().min(0).max(1e5).default(24),
  /** Frame at which the first one goes on. */
  until: z.number().nullable().default(null),
  /** In the space of the object. */
  at: vec,
  form: z.enum(SWARM_FORMS).default('CLOUD'),
  radius: z.number().min(0).max(1000).default(1),
  height: z.number().min(0).max(1000).default(1),
  glow: z.number().min(0).max(20).default(1),
  /** REST: frame at which the first one lights up, and frames until all have. */
  wake: z.number().nullable().default(null),
  wake_over: z.number().min(0).max(1e5).default(72),
  /** Times it winds round the axis through `round` on its way here, and how far from it. */
  turns: z.number().min(-100).max(100).default(0),
  round: z.tuple([z.number(), z.number()]).nullable().default(null),
  turn_radius: z.number().min(0).max(1000).default(1),
});
export type SwarmPoint = z.infer<typeof swarmPointSchema>;

const rgb = z.tuple([z.number().min(0).max(100), z.number().min(0).max(100), z.number().min(0).max(100)]);

export const swarmSchema = z.object({
  count: z.number().int().min(1).max(20_000).default(300),
  /** Half width of a light (m), its colour (scene-linear) and how strongly it glows. */
  size: z.number().min(0.001).max(10).default(0.035),
  color: rgb.default([1, 0.46, 0.07]),
  brightness: z.number().min(0).max(1000).default(6),
  /** Half width of the ribbon it makes on its way (m). */
  width: z.number().min(0).max(100).default(0.3),
  /** How far each strays by itself (m), how much each blinks, and how deep the pulse is that runs through all. */
  wander: z.number().min(0).max(20).default(0.12),
  blink: z.number().min(0).max(1).default(0.6),
  pulse: z.number().min(0).max(1).default(0.25),
  seed: z.number().int().default(0),
  points: z.array(swarmPointSchema).min(1).max(64),
  /** Lamps that go with it (object ids). */
  lights: z.array(z.string()).max(8).default([]),
});
export type SwarmData = z.infer<typeof swarmSchema>;

const read = new WeakMap<object, SwarmData | null>();

/** The points by their frames; the last light needs some of the time from one to the next as well. */
export function swarmOrder(points: readonly SwarmPoint[]): SwarmPoint[] {
  let before: SwarmPoint | null = null;
  return [...points]
    .sort((a, b) => a.frame - b.frame)
    .map((p) => {
      const least = before ? before.after - 0.6 * (p.frame - before.frame) : 0;
      return (before = p.after < least ? { ...p, after: least } : p);
    });
}

/** The swarm of an object as it was stored; null when it has none that makes sense. */
export function swarmOf(o: { swarm?: unknown }): SwarmData | null {
  const raw = o.swarm;
  if (!raw || typeof raw !== 'object') return null;
  let s = read.get(raw);
  if (s === undefined) {
    const r = swarmSchema.safeParse(raw);
    s = r.success ? { ...r.data, points: swarmOrder(r.data.points) } : null;
    read.set(raw, s);
  }
  return s;
}

/** What eyes follow of a swarm: the lamp that goes with it, the middle one of several; null when it has none. */
export function swarmLamp(o: { swarm?: unknown }): string | null {
  const lights = swarmOf(o)?.lights ?? [];
  return lights[lights.length >> 1] ?? null;
}

// ------------------------------------------------------------------------------------------ the way

/** A place the middle of the swarm passes: a point of its way, or one of the turns between two. */
interface Knot {
  /** Frames the first light comes and goes; the delay of the last one then. */
  in: number;
  out: number;
  after: number;
  afterOut: number;
  x: number;
  y: number;
  z: number;
  /** Number of the point; −1 between two. */
  point: number;
}

const smooth = (a: number, b: number, x: number): number => {
  const t = b > a ? Math.min(1, Math.max(0, (x - a) / (b - a))) : x >= b ? 1 : 0;
  return t * t * (3 - 2 * t);
};

/** Points of the turns from `a` to `b`, evenly far apart. */
function turns(a: SwarmPoint, b: SwarmPoint): Vec3[] {
  const [cx, cy] = b.round ?? [(a.at[0] + b.at[0]) / 2, (a.at[1] + b.at[1]) / 2];
  const r0 = Math.hypot(a.at[0] - cx, a.at[1] - cy);
  const r1 = Math.hypot(b.at[0] - cx, b.at[1] - cy);
  const a0 = Math.atan2(a.at[1] - cy, a.at[0] - cx);
  let a1 = r1 > 0.05 ? Math.atan2(b.at[1] - cy, b.at[0] - cx) : a0;
  // whole turns and what is left to the place it ends at
  const whole = b.turns * 2 * Math.PI;
  a1 += 2 * Math.PI * Math.round((a0 + whole - a1) / (2 * Math.PI));
  const n = Math.min(400, Math.max(4, Math.ceil(Math.abs(b.turns) * 40)));
  const fine: Vec3[] = [];
  for (let k = 0; k <= n; k++) {
    const q = k / n;
    const reach = smooth(0, 0.16, q) * (1 - smooth(0.86, 1, q));
    const r = (r0 + (r1 - r0) * smooth(0.3, 1, q)) * (1 - reach) + b.turn_radius * reach;
    const t = a0 + (a1 - a0) * q;
    // it turns at the foot before it climbs
    const up = smooth(0, 1, q) * 0.35 + q * 0.65;
    fine.push([cx + Math.cos(t) * r, cy + Math.sin(t) * r, a.at[2] + (b.at[2] - a.at[2]) * up]);
  }
  return fine;
}

/** The way of a swarm as places in time. */
export function swarmWay(points: readonly SwarmPoint[]): Knot[] {
  const out: Knot[] = [];
  points.forEach((p, i) => {
    const next = points[i + 1];
    const leave = next ? Math.min(next.frame, Math.max(p.frame, p.until ?? p.frame)) : Infinity;
    const [x, y, zz] = p.at;
    out.push({
      in: p.frame,
      out: leave,
      after: p.after,
      // (what only passes goes on as it came)
      afterOut: !next ? 0 : leave === p.frame ? p.after : next.after,
      x,
      y,
      z: zz,
      point: i,
    });
    if (!next || !next.turns) return;
    const fine = turns(p, next);
    const far = [0];
    for (let k = 1; k < fine.length; k++)
      far.push(
        far[k - 1] +
          Math.hypot(fine[k][0] - fine[k - 1][0], fine[k][1] - fine[k - 1][1], fine[k][2] - fine[k - 1][2]),
      );
    const all = far[far.length - 1] || 1;
    for (let k = 4; k < fine.length - 2; k += 4) {
      const t = leave + (next.frame - leave) * (far[k] / all);
      out.push({
        in: t,
        out: t,
        after: next.after,
        afterOut: next.after,
        x: fine[k][0],
        y: fine[k][1],
        z: fine[k][2],
        point: -1,
      });
    }
  });
  return out;
}

const ways = new WeakMap<SwarmData, Knot[]>();
function wayOf(s: SwarmData): Knot[] {
  let w = ways.get(s);
  if (!w) ways.set(s, (w = swarmWay(s.points)));
  return w;
}

/** What `placeInSwarm` finds: the middle of the way for one lag, and between which places that is. */
interface OnWay {
  x: number;
  y: number;
  z: number;
  /** Points (numbers in the way's list) it comes from and goes to, and the share of the way (0…1). */
  from: number;
  to: number;
  share: number;
}

/** Where the middle of the ribbon is for a light of a lag (0…1) at a frame. */
function alongWay(way: readonly Knot[], frame: number, lag: number, out: OnWay): void {
  const comes = (k: Knot) => k.in + lag * k.after;
  const goes = (k: Knot) => Math.max(comes(k), k.out + lag * k.afterOut);
  // the last knot it has come to
  let i = 0;
  while (i + 1 < way.length && frame >= comes(way[i + 1])) i++;
  const a = way[i];
  const b = way[i + 1];
  if (!b || frame <= goes(a) || !(comes(b) > goes(a))) {
    out.x = a.x;
    out.y = a.y;
    out.z = a.z;
    out.from = out.to = a.point;
    out.share = 0;
    if (a.point >= 0) return;
    // (held between two places of a turn: the way goes on at once)
  }
  let [p, q] = [i, i + 1];
  while (p > 0 && way[p].point < 0) p--;
  while (q < way.length - 1 && way[q].point < 0) q++;
  const [P, Q] = [way[p], way[Math.min(q, way.length - 1)]];
  out.from = P.point;
  out.to = Q.point;
  const [T0, T1] = [goes(P), comes(Q)];
  out.share = T1 > T0 ? Math.min(1, Math.max(0, (frame - T0) / (T1 - T0))) : 1;
  if (!b) return;
  const [t0, t1] = [goes(a), comes(b)];
  const h = t1 - t0;
  if (!(h > 0)) return;
  const s = Math.min(1, Math.max(0, (frame - t0) / h));
  const [s2, s3] = [s * s, s * s * s];
  const [h00, h10, h01, h11] = [2 * s3 - 3 * s2 + 1, s3 - 2 * s2 + s, -2 * s3 + 3 * s2, s3 - s2];
  // speed at a knot: none where it stays, else that of the way through it, held back so that it does not
  // shoot over
  const speed = (k: number, axis: 'x' | 'y' | 'z'): number => {
    const here = way[k];
    const [before, after] = [way[k - 1], way[k + 1]];
    if (!before || !after || goes(here) - comes(here) > 0.5) return 0;
    const [da, db] = [comes(here) - goes(before), comes(after) - goes(here)];
    if (!(da > 0) || !(db > 0)) return 0;
    const [va, vb] = [(here[axis] - before[axis]) / da, (after[axis] - here[axis]) / db];
    return (va * db + vb * da) / (da + db);
  };
  const at = (axis: 'x' | 'y' | 'z') =>
    h00 * a[axis] + h10 * h * speed(i, axis) + h01 * b[axis] + h11 * h * speed(i + 1, axis);
  out.x = at('x');
  out.y = at('y');
  out.z = at('z');
}

// ------------------------------------------------------------------------------------------ the lights

const TAU = 2 * Math.PI;
const CH = { LAG: 1, A: 2, B: 3, C: 4, WAKE: 5, BLINK: 6, RATE: 7, SIZE: 8, W: 9 } as const;

/** What a light has of its own for as long as the swarm is what it is. */
interface Own {
  lag: Float32Array;
  /** A place in a ball of radius 1 (even in its volume), and in a disc. */
  ball: Float32Array;
  disc: Float32Array;
  /** Order in which it wakes (0…1). */
  wake: Float32Array;
  key: Int32Array;
}

const owns = new WeakMap<SwarmData, Own>();
function ownOf(s: SwarmData): Own {
  const known = owns.get(s);
  if (known) return known;
  const n = s.count;
  const own: Own = {
    lag: new Float32Array(n),
    ball: new Float32Array(n * 3),
    disc: new Float32Array(n * 2),
    wake: new Float32Array(n),
    key: new Int32Array(n),
  };
  const base = streamKey(s.seed, 0x5f1e);
  for (let i = 0; i < n; i++) {
    const key = mix32(base ^ Math.imul(i + 1, 0x9e3779b1));
    own.key[i] = key;
    // a few lead, the many follow; one alone has no delay
    const u = n > 1 ? i / (n - 1) : 0;
    own.lag[i] = Math.pow(u, 0.75);
    const c = 2 * hash01(key, 0, CH.A) - 1;
    const a = TAU * hash01(key, 0, CH.B);
    const r = n > 1 ? Math.cbrt(hash01(key, 0, CH.C)) : 0;
    const q = Math.sqrt(1 - c * c);
    own.ball.set([r * q * Math.cos(a), r * q * Math.sin(a), r * c], i * 3);
    const d = n > 1 ? Math.sqrt((i + 0.5) / n) : 0;
    const g = i * 2.399963 + 0.5 * hash01(key, 1, CH.B);
    own.disc.set([d * Math.cos(g), d * Math.sin(g)], i * 2);
    // roughly from the middle outwards
    own.wake[i] = n > 1 ? 0.55 * d + 0.45 * hash01(key, 0, CH.WAKE) : 0;
  }
  // (a light next to another in the ribbon does not lie next to it in the grass)
  for (let i = n - 1; i > 0; i--) {
    const j = Math.floor(hash01(own.key[i], 2, CH.W) * (i + 1));
    for (let a = 0; a < 2; a++) {
      const t = own.disc[i * 2 + a];
      own.disc[i * 2 + a] = own.disc[j * 2 + a];
      own.disc[j * 2 + a] = t;
    }
    [own.wake[i], own.wake[j]] = [own.wake[j], own.wake[i]];
  }
  // one alone at first, then a few, then the rest
  const order = Array.from(own.wake.keys()).sort((a, b) => own.wake[a] - own.wake[b] || a - b);
  order.forEach((i, rank) => (own.wake[i] = n > 1 ? Math.pow(rank / (n - 1), 0.55) : 0));
  owns.set(s, own);
  return own;
}

/** Heights above the place of a REST point at which its lights lie, by point and light; null: as it is flat. */
export type SwarmGround = (point: number) => Float32Array | null;

/** The place of a light in the form of a point, relative to it. `t`: seconds. */
function inForm(
  p: SwarmPoint,
  own: Own,
  i: number,
  t: number,
  ground: Float32Array | null,
  out: Float64Array,
) {
  const [bx, by, bz] = [own.ball[i * 3], own.ball[i * 3 + 1], own.ball[i * 3 + 2]];
  const key = own.key[i];
  switch (p.form) {
    case 'REST':
      out[0] = own.disc[i * 2] * p.radius;
      out[1] = own.disc[i * 2 + 1] * p.radius;
      out[2] = (ground ? ground[i] : 0) + p.height * (0.15 + 0.85 * hash01(key, 0, CH.SIZE) ** 2);
      return;
    case 'RING': {
      // all the same way round, the inner ones a little faster
      const r = p.radius * (0.82 + 0.36 * hash01(key, 0, CH.C));
      const w = (1.3 / Math.max(0.4, p.radius)) * (0.8 + 0.4 * hash01(key, 1, CH.C));
      const a = TAU * hash01(key, 2, CH.C) + w * t;
      out[0] = Math.cos(a) * r;
      out[1] = Math.sin(a) * r;
      out[2] =
        p.height * (hash01(key, 3, CH.C) - 0.5) + 0.12 * p.height * Math.sin(a * 2 + key) * Math.min(1, r);
      return;
    }
    case 'STREAM':
      out[0] = bx * p.radius;
      out[1] = by * p.radius;
      out[2] = bz * p.radius;
      return;
    default: {
      // a cloud turns as a whole, slowly; what fills something swarms in it
      const w = p.form === 'FILL' ? 0.9 : 0.22;
      const [c, s] = [Math.cos(w * t), Math.sin(w * t)];
      out[0] = (c * bx - s * by) * p.radius;
      out[1] = (s * bx + c * by) * p.radius;
      out[2] = bz * (p.form === 'FILL' ? p.radius : p.height / 2);
    }
  }
}

/** How a form lets its lights stray, blink, and light up. */
const strayIn = (f: SwarmForm, p: SwarmPoint, wander: number): number =>
  f === 'REST' ? 0.12 * wander : f === 'FILL' ? Math.min(wander, 0.3 * p.radius) : wander;
const blinksIn = (f: SwarmForm): number =>
  f === 'REST' ? 1 : f === 'CLOUD' ? 0.8 : f === 'RING' ? 0.4 : 0.1;

/** How bright a light is at a point of the way (0: asleep). */
function awake(p: SwarmPoint, own: Own, i: number, frame: number, fps: number): number {
  if (p.wake === null) return p.glow;
  const at = p.wake + p.wake_over * own.wake[i];
  const s = (frame - at) / fps;
  // it flares up as it wakes
  return s <= 0 ? 0 : p.glow * smooth(0, 0.35, s) * (1 + 1.2 * Math.exp(-s * 2.2));
}

const W: OnWay = { x: 0, y: 0, z: 0, from: 0, to: 0, share: 0 };
const F1 = new Float64Array(3);
const F2 = new Float64Array(3);

/** Place (object space) and brightness of light `i` at a frame, into `out` (four numbers). */
export function swarmLight(
  s: SwarmData,
  i: number,
  frame: number,
  fps: number,
  ground: SwarmGround | null,
  out: Float64Array,
): void {
  const own = ownOf(s);
  const key = own.key[i];
  const t = frame / fps;
  alongWay(wayOf(s), frame, own.lag[i], W);
  const { from, to, share } = W;
  const a = s.points[from];
  const b = s.points[to];
  inForm(a, own, i, t, ground?.(from) ?? null, F1);
  let glow = awake(a, own, i, frame, fps);
  let stray = strayIn(a.form, a, s.wander);
  let blinks = blinksIn(a.form);
  if (to !== from) {
    inForm(b, own, i, t, ground?.(to) ?? null, F2);
    const k = smooth(0, 1, share);
    // on its way the swarm draws together into a ribbon
    const ribbon = smooth(0, 0.3, share) * (1 - smooth(0.72, 1, share));
    const wide = Math.min(1, s.width / Math.max(1e-6, Math.min(a.radius, b.radius) || s.width));
    const own0 = own.ball;
    for (let c = 0; c < 3; c++) {
      const form = F1[c] + (F2[c] - F1[c]) * k;
      F1[c] = form + (own0[i * 3 + c] * s.width - form) * ribbon * (wide < 1 ? 1 : 0.5);
    }
    // it lights up before it leaves
    const lit = smooth(0, 0.12, share);
    glow = Math.max(glow, a.glow) * (1 - k) * lit + b.glow * k + glow * (1 - lit) * (1 - k);
    stray = (stray + (strayIn(b.form, b, s.wander) - stray) * k) * (1 - ribbon) + s.wander * ribbon;
    blinks = (blinks + (blinksIn(b.form) - blinks) * k) * (1 - 0.8 * ribbon);
  }
  // each strays by itself
  for (let c = 0; c < 3; c++) {
    const f = 0.16 + 0.22 * hash01(key, c, CH.W);
    const g = 0.55 + 0.6 * hash01(key, c + 3, CH.W);
    F1[c] +=
      stray *
      (Math.sin(TAU * (f * t + hash01(key, c + 6, CH.W))) +
        0.35 * Math.sin(TAU * (g * t + hash01(key, c + 9, CH.W))));
  }
  const wave =
    0.5 + 0.5 * Math.cos(TAU * (t * (0.28 + 0.3 * hash01(key, 0, CH.RATE)) + hash01(key, 0, CH.BLINK)));
  const all = 0.5 + 0.5 * Math.cos(TAU * (0.45 * t - 1.6 * own.lag[i]));
  out[0] = W.x + F1[0];
  out[1] = W.y + F1[1];
  out[2] = W.z + F1[2];
  out[3] = glow * (1 - s.blink * blinks * (1 - wave * wave)) * (1 - s.pulse * (1 - all));
}

export interface SwarmInput {
  id: string;
  ownerId: string;
  matrix: Readonly<Mat4>;
  frame: number;
  fps: number;
  ground: SwarmGround | null;
}

/** The sprites of a light: a hot core, and the glow round it that fades away outwards. */
const PARTS = [
  { size: 0.6, alpha: 1 },
  { size: 2, alpha: 0.022 },
  { size: 5, alpha: 0.004 },
];

/** The lights of a swarm at a frame. */
export function swarmBatch(s: SwarmData, o: SwarmInput): SpriteBatch | null {
  const n = s.count;
  const m = o.matrix;
  const scale = Math.cbrt(
    Math.abs(
      m[0] * (m[5] * m[10] - m[6] * m[9]) -
        m[4] * (m[1] * m[10] - m[2] * m[9]) +
        m[8] * (m[1] * m[6] - m[2] * m[5]),
    ),
  );
  if (!(scale > 0)) return null;
  const positions = new Float32Array(n * 9);
  const velocities = new Float32Array(n * 9);
  const sizes = new Float32Array(n * 3);
  const colors = new Float32Array(n * 12);
  const seeds = new Float32Array(n * 3);
  const p = new Float64Array(4);
  const q = new Float64Array(4);
  const dt = 0.05;
  const own = ownOf(s);
  let k = 0;
  for (let i = 0; i < n; i++) {
    swarmLight(s, i, o.frame, o.fps, o.ground, p);
    if (!(p[3] > 0.004)) continue;
    swarmLight(s, i, o.frame + dt, o.fps, o.ground, q);
    const key = own.key[i];
    const bright = Math.min(1, p[3]);
    const more = Math.max(1, p[3]);
    // some a little redder, some a little yellower
    const warm = 0.8 + 0.4 * hash01(key, 2, CH.SIZE);
    const size = s.size * scale * (0.7 + 0.6 * hash01(key, 1, CH.SIZE)) * (0.55 + 0.45 * Math.sqrt(bright));
    for (const part of PARTS) {
      for (let c = 0; c < 3; c++) {
        const at = (v: Float64Array) => m[c] * v[0] + m[4 + c] * v[1] + m[8 + c] * v[2];
        positions[k * 3 + c] = at(p) + m[12 + c];
        velocities[k * 3 + c] = ((at(q) - at(p)) / dt) * o.fps;
      }
      sizes[k] = size * part.size;
      colors[k * 4] = s.color[0] * more;
      colors[k * 4 + 1] = s.color[1] * more * warm;
      colors[k * 4 + 2] = s.color[2] * more * warm;
      colors[k * 4 + 3] = bright * part.alpha;
      seeds[k] = hash01(key, 3, CH.SIZE);
      k++;
    }
  }
  if (!k) return null;
  return {
    id: o.id,
    ownerId: o.ownerId,
    key: '',
    shape: 'SOFT',
    count: k,
    positions: positions.slice(0, k * 3),
    sizes: sizes.slice(0, k),
    colors: colors.slice(0, k * 4),
    velocities: velocities.slice(0, k * 3),
    seeds: seeds.slice(0, k),
    emission: s.brightness,
    lit: 0,
    blend: 'ADD',
    softness: 0.03 * scale,
    stretch: 0,
  };
}

/** World places over which the lights of a REST point lie. */
export function restPlaces(s: SwarmData, point: number, m: Readonly<Mat4>): Float64Array {
  const own = ownOf(s);
  const p = s.points[point];
  const out = new Float64Array(s.count * 3);
  for (let i = 0; i < s.count; i++) {
    const x = p.at[0] + own.disc[i * 2] * p.radius;
    const y = p.at[1] + own.disc[i * 2 + 1] * p.radius;
    for (let c = 0; c < 3; c++) out[i * 3 + c] = m[c] * x + m[4 + c] * y + m[8 + c] * p.at[2] + m[12 + c];
  }
  return out;
}

// ------------------------------------------------------------------------------------------ measures

export interface SwarmLeg {
  from: number;
  to: number;
  /** Metres of the way, and metres a second on it. */
  length: number;
  speed: number;
  /** Metres from the first light to the last while it is on its way. */
  ribbon: number;
}

/** The legs of a swarm's way. */
export function swarmLegs(s: SwarmData, fps: number): SwarmLeg[] {
  const way = wayOf(s);
  const out: SwarmLeg[] = [];
  s.points.slice(1).forEach((p, i) => {
    const from = way.findIndex((k) => k.point === i);
    const to = way.findIndex((k) => k.point === i + 1);
    const w: OnWay = { ...W };
    let [length, last]: [number, Vec3 | null] = [0, null];
    const t0 = way[from].out;
    const n = Math.max(8, (to - from) * 6);
    for (let k = 0; k <= n; k++) {
      alongWay(way, t0 + ((p.frame - t0) * k) / n - (k === n ? 1e-6 : 0), 0, w);
      if (last) length += Math.hypot(w.x - last[0], w.y - last[1], w.z - last[2]);
      last = [w.x, w.y, w.z];
    }
    const seconds = Math.max(1e-3, (p.frame - t0) / fps);
    const speed = length / seconds;
    out.push({
      from: i,
      to: i + 1,
      length,
      speed,
      ribbon: s.count > 1 ? Math.min(length, speed * (p.after / fps)) : 0,
    });
  });
  return out;
}

/** A box round the lights of a swarm at a frame, in the space of its object: round some of many. */
export function swarmBox(s: SwarmData, frame: number, fps: number): { min: Vec3; max: Vec3 } {
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  const p = new Float64Array(4);
  const step = Math.max(1, Math.floor(s.count / 60));
  for (let i = 0; i < s.count; i += step) {
    swarmLight(s, i, frame, fps, null, p);
    for (let c = 0; c < 3; c++) {
      min[c] = Math.min(min[c], p[c] - s.size);
      max[c] = Math.max(max[c], p[c] + s.size);
    }
  }
  return { min, max };
}

export interface SwarmLampKey {
  frame: number;
  x: number;
  y: number;
  z: number;
  /** Share of its lights that shine (0…1 and more where they glow more). */
  glow: number;
}

/** Where lamp `k` of `of` stands in the form of a point: among the lights, not in who they go round. */
function lampIn(p: SwarmPoint, s: SwarmData, k: number, of: number, t: number): Vec3 {
  const a = TAU * (k / of) + 0.6;
  const r = of > 1 ? 0.5 * p.radius : 0;
  switch (p.form) {
    case 'REST':
      return [Math.cos(a) * r, Math.sin(a) * r, p.height + 0.45];
    case 'RING': {
      const b = a + (1.3 / Math.max(0.4, p.radius)) * t;
      return [Math.cos(b) * p.radius, Math.sin(b) * p.radius, 0.15 * p.height * Math.sin(b * 2)];
    }
    case 'CLOUD':
      return [Math.cos(a) * r, Math.sin(a) * r, 0];
    default:
      return [0, 0, 0];
  }
}

/** Where a lamp that goes with a share `k` of `of` of the lights is, over the whole way. */
export function swarmLampKeys(s: SwarmData, k: number, of: number, fps: number, end: number): SwarmLampKey[] {
  const own = ownOf(s);
  const first = Math.floor(Math.min(...s.points.map((p) => Math.min(p.frame, p.wake ?? p.frame)))) - 1;
  const lastPoint = s.points[s.points.length - 1];
  const last = Math.ceil(Math.max(end, lastPoint.frame + lastPoint.after + 1, first + 1));
  const mine: number[] = [];
  const step = Math.max(1, Math.floor(s.count / of / 40));
  for (let i = 0; i < s.count; i += step)
    if (own.lag[i] >= k / of && own.lag[i] <= (k + 1) / of + 1e-9) mine.push(i);
  if (!mine.length) mine.push(Math.min(s.count - 1, k));
  const lag = (k + 0.5) / of;
  const p = new Float64Array(4);
  const w: OnWay = { ...W };
  const steady: SwarmData = { ...s, blink: 0, pulse: 0 };
  owns.set(steady, own);
  const all: SwarmLampKey[] = [];
  const every = Math.max(1, Math.ceil((last - first) / 4000));
  for (let f = first; f <= last; f += every) {
    let bright = 0;
    for (const i of mine) {
      swarmLight(steady, i, f, fps, null, p);
      bright += p[3];
    }
    alongWay(wayOf(s), f, s.count > 1 ? lag : 0, w);
    const a = lampIn(s.points[w.from], s, k, of, f / fps);
    const b = lampIn(s.points[w.to], s, k, of, f / fps);
    const t = smooth(0, 1, w.share);
    if (s.count === 1) {
      // the lamp of a single one is where it is
      all.push({ frame: f, x: p[0], y: p[1], z: p[2], glow: bright });
      continue;
    }
    all.push({
      frame: f,
      x: w.x + a[0] + (b[0] - a[0]) * t,
      y: w.y + a[1] + (b[1] - a[1]) * t,
      z: w.z + a[2] + (b[2] - a[2]) * t,
      glow: bright / mine.length,
    });
  }
  return thinned(all, 0.05, 0.03);
}

/** Leaves out the keys that lie on the line between those that stay. */
function thinned(keys: SwarmLampKey[], far: number, dim: number): SwarmLampKey[] {
  const keep = new Uint8Array(keys.length);
  keep[0] = keep[keys.length - 1] = 1;
  const stack: [number, number][] = [[0, keys.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    const [A, B] = [keys[a], keys[b]];
    let [worst, at] = [1, -1];
    for (let i = a + 1; i < b; i++) {
      const t = (keys[i].frame - A.frame) / (B.frame - A.frame);
      const off = Math.max(
        Math.hypot(
          keys[i].x - A.x - (B.x - A.x) * t,
          keys[i].y - A.y - (B.y - A.y) * t,
          keys[i].z - A.z - (B.z - A.z) * t,
        ) / far,
        Math.abs(keys[i].glow - A.glow - (B.glow - A.glow) * t) / dim,
      );
      if (off > worst) [worst, at] = [off, i];
    }
    if (at < 0) continue;
    keep[at] = 1;
    stack.push([a, at], [at, b]);
  }
  return keys.filter((_, i) => keep[i]);
}
