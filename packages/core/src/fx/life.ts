import { hash01 } from '../instancing/random';
import type { EmitterSettings } from './settings';
import type { SpriteBatch, SpriteShape } from './types';

/*
 * How a particle looks at a moment of its life: its size, colour, opacity, heat and turn from the
 * settings of its emitter, its key and its age, whether it flies from an emitter (fx/evaluate.ts) or is
 * part of the weather around the viewer (fx/weather.ts).
 */

/** Random numbers of a particle's looks by its key (those of its flight: fx/emitter.ts). */
const CH = {
  SIZE: 20,
  SHADE: 21,
  PICK: 22,
  TURN: 23,
  SPIN: 24,
  SEED: 25,
  BLINK: 26,
  AXIS1: 27,
  AXIS2: 28,
  TUMBLE: 29,
} as const;

const TAU = 2 * Math.PI;

/** The value at `t` (0…1) of numbers evenly spread over a life. */
export function overLife(values: readonly number[], t: number): number {
  const last = values.length - 1;
  if (last <= 0) return values[0] ?? 1;
  const at = (t < 0 ? 0 : t > 1 ? 1 : t) * last;
  const i = at >= last ? last - 1 : Math.floor(at);
  return values[i] + (values[i + 1] - values[i]) * (at - i);
}

/** Shapes drawn along their motion, or leaning with it. */
const MOVING = new Set<SpriteShape>(['SPARK', 'STREAK', 'DROP', 'FLAME']);
/** Shapes with an upright. */
const UPRIGHT = new Set<SpriteShape>(['FLAME', 'STAR', 'BUBBLE']);
/** Thin things that turn over as they fall. */
const SHEETS = new Set<SpriteShape>(['LEAF', 'PETAL', 'PAPER']);

/** What the sprite writer needs to know of a particle at the frame shown. */
export interface ParticleNow {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  life01: number;
  /** Seconds it has been in the air (at the pace of its emitter's scale). */
  aloft: number;
  /** Seconds it has been lying on the ground. */
  lying: number;
  key: number;
  scale: number;
}

/** Seconds a thing takes from falling to lying flat. */
const SETTLE_TIME = 0.14;

/** Opacity of the colours of heat from cold to hot: flames are thin where they are cool. */
function heatRamp(s: EmitterSettings): Float32Array {
  const n = s.heat_colors.length;
  const ramp = new Float32Array(n * 4);
  s.heat_colors.forEach((c, i) => {
    const f = n > 1 ? i / (n - 1) : 1;
    for (let k = 0; k < 3; k++) ramp[i * 4 + k] = c[k] * s.emission;
    ramp[i * 4 + 3] = 0.12 + 0.88 * Math.sqrt(f);
  });
  return ramp;
}

/** A direction as far as two random numbers say, evenly over all. */
function direction(h1: number, h2: number, out: Float64Array): void {
  const z = 2 * h1 - 1;
  const r = Math.sqrt(1 - z * z);
  out[0] = r * Math.cos(TAU * h2);
  out[1] = r * Math.sin(TAU * h2);
  out[2] = z;
}

const axis = new Float64Array(3);
const side = new Float64Array(3);

/** Collects the sprites of one emitter at one frame. */
export class SpriteWriter {
  count = 0;
  private positions: Float32Array;
  private sizes: Float32Array;
  private colors: Float32Array;
  private angles: Float32Array;
  private seeds: Float32Array;
  private ages: Float32Array;
  private velocities: Float32Array | null;
  private normals: Float32Array | null;
  private heats: Float32Array | null;
  private readonly sheet: boolean;

  /**
   * `s`: the settings at the frame shown; `time`: the frame in seconds; `up`: the direction a `flat`
   * sprite faces (null: they face the viewer, or turn as sheets do).
   */
  constructor(
    private readonly s: EmitterSettings,
    private readonly time: number,
    private readonly up: readonly [number, number, number] | null,
    room = 256,
  ) {
    const n = Math.max(1, room);
    this.sheet = !up && SHEETS.has(s.shape);
    this.positions = new Float32Array(n * 3);
    this.sizes = new Float32Array(n);
    this.colors = new Float32Array(n * 4);
    this.angles = new Float32Array(n);
    this.seeds = new Float32Array(n);
    this.ages = new Float32Array(n);
    this.velocities = MOVING.has(s.shape) ? new Float32Array(n * 3) : null;
    this.normals = up || this.sheet ? new Float32Array(n * 3) : null;
    this.heats = s.heat_over_life.some((h) => h > 0) ? new Float32Array(n) : null;
  }

  private grow(): void {
    const wider = <T extends Float32Array | null>(a: T): T => {
      if (!a) return a;
      const b = new Float32Array(a.length * 2);
      b.set(a);
      return b as T;
    };
    this.positions = wider(this.positions);
    this.sizes = wider(this.sizes);
    this.colors = wider(this.colors);
    this.angles = wider(this.angles);
    this.seeds = wider(this.seeds);
    this.ages = wider(this.ages);
    this.velocities = wider(this.velocities);
    this.normals = wider(this.normals);
    this.heats = wider(this.heats);
  }

  /** Adds a particle; `fade` is a factor on its opacity. */
  add(p: Readonly<ParticleNow>, fade = 1): void {
    const { s } = this;
    const { key, life01: t } = p;
    let alpha = s.opacity * overLife(s.opacity_over_life, t) * fade;
    if (s.twinkle > 0) {
      const beat = this.time * s.twinkle_rate * (0.7 + 0.6 * hash01(key, 1, CH.BLINK));
      const wave = 0.5 + 0.5 * Math.cos(TAU * (beat + hash01(key, 0, CH.BLINK)));
      alpha *= 1 - s.twinkle * (1 - wave * wave);
    }
    const size = particleSize(s, key, t) * p.scale;
    const heat = this.heats ? overLife(s.heat_over_life, t) : 0;
    if (!(alpha > 0) || !(size > 0)) return;
    const i = this.count++;
    if (i >= this.sizes.length) this.grow();
    this.positions[i * 3] = p.x;
    this.positions[i * 3 + 1] = p.y;
    this.positions[i * 3 + 2] = p.z;
    this.sizes[i] = size;
    const { colors } = s;
    const shade = 1 - s.color_random * hash01(key, 0, CH.SHADE);
    if (s.color_mode === 'PICK' || colors.length === 1) {
      const c = colors[Math.floor(hash01(key, 0, CH.PICK) * colors.length)];
      for (let k = 0; k < 3; k++) this.colors[i * 4 + k] = c[k] * shade;
    } else {
      const at = Math.min(1, t) * (colors.length - 1);
      const j = Math.min(colors.length - 2, Math.floor(at));
      for (let k = 0; k < 3; k++)
        this.colors[i * 4 + k] = (colors[j][k] + (colors[j + 1][k] - colors[j][k]) * (at - j)) * shade;
    }
    this.colors[i * 4 + 3] = alpha > 1 ? 1 : alpha;
    const start = UPRIGHT.has(s.shape) ? 0 : TAU * hash01(key, 0, CH.TURN);
    this.angles[i] = (start + (2 * hash01(key, 0, CH.SPIN) - 1) * s.spin * p.aloft) % TAU;
    this.seeds[i] = hash01(key, 0, CH.SEED);
    this.ages[i] = t;
    if (this.velocities) {
      this.velocities[i * 3] = p.vx;
      this.velocities[i * 3 + 1] = p.vy;
      this.velocities[i * 3 + 2] = p.vz;
    }
    if (this.heats) this.heats[i] = heat;
    if (this.normals) {
      if (this.up) this.normals.set(this.up, i * 3);
      else {
        sheetNormal(s, key, p.aloft, p.lying, axis);
        this.normals.set(axis, i * 3);
      }
    }
  }

  /** The batch of what was added, null when that is nothing. */
  batch(id: string, ownerId: string, scale: number): SpriteBatch | null {
    const n = this.count;
    if (!n) return null;
    const { s } = this;
    const part = <T extends Float32Array | null>(a: T, k: number): T =>
      (a && (a.length === n * k ? a : a.slice(0, n * k))) as T;
    const batch: SpriteBatch = {
      id,
      ownerId,
      key: '',
      shape: s.shape,
      count: n,
      positions: part(this.positions, 3),
      sizes: part(this.sizes, 1),
      colors: part(this.colors, 4),
      angles: part(this.angles, 1),
      seeds: part(this.seeds, 1),
      ages: part(this.ages, 1),
      emission: s.emission,
      lit: s.lit,
      blend: s.blend,
      softness: s.softness * scale,
      stretch: s.stretch * Math.sqrt(scale),
    };
    if (this.velocities) batch.velocities = part(this.velocities, 3);
    if (this.normals) batch.normals = part(this.normals, 3);
    if (this.heats) {
      batch.heats = part(this.heats, 1);
      batch.ramp = heatRamp(s);
    }
    if (s.shape === 'FLAME') batch.aspect = s.aspect;
    if (s.shape === 'FLAME' || s.shape === 'SMOKE' || s.shape === 'MIST') batch.ragged = s.ragged;
    batch.key = spriteKey(batch);
    return batch;
  }
}

/** Size of a particle at a share `t` of its life, before the emitter's scale. */
export function particleSize(s: EmitterSettings, key: number, t: number): number {
  return s.size * (1 - s.size_random * hash01(key, 0, CH.SIZE)) * overLife(s.size_over_life, t);
}

/** Which way a turning leaf faces after `aloft` seconds in the air and `lying` on the ground. */
function sheetNormal(s: EmitterSettings, key: number, aloft: number, lying: number, out: Float64Array): void {
  direction(hash01(key, 0, CH.AXIS1), hash01(key, 0, CH.AXIS2), out);
  // it turns over about an axis that lies rather flat, and that axis wanders
  const a = TAU * hash01(key, 1, CH.AXIS1) + 0.37 * s.tumble * aloft * (hash01(key, 1, CH.AXIS2) - 0.5);
  side[0] = Math.cos(a);
  side[1] = Math.sin(a);
  side[2] = 0;
  const turn = s.tumble * aloft * (0.6 + 0.8 * hash01(key, 0, CH.TUMBLE));
  const c = Math.cos(turn);
  const d = Math.sin(turn);
  const dot = (side[0] * out[0] + side[1] * out[1]) * (1 - c);
  const x = out[0] * c + side[1] * out[2] * d + side[0] * dot;
  const y = out[1] * c - side[0] * out[2] * d + side[1] * dot;
  const z = out[2] * c + (side[0] * out[1] - side[1] * out[0]) * d;
  out[0] = x;
  out[1] = y;
  out[2] = z;
  if (!(lying > 0)) return;
  const k = Math.min(1, lying / SETTLE_TIME);
  const up = z < 0 ? -1 : 1;
  out[0] = x * (1 - k) + 0.04 * k * side[0];
  out[1] = y * (1 - k) + 0.04 * k * side[1];
  out[2] = z * (1 - k) + up * k;
  const l = Math.sqrt(out[0] * out[0] + out[1] * out[1] + out[2] * out[2]) || 1;
  for (let i = 0; i < 3; i++) out[i] /= l;
}

/**
 * The turn of a thing (OBJECTS) as a quaternion [x, y, z, w]: it tumbles about an axis of its own while
 * it flies, and with `settle` comes to lie flat, turned about the vertical only.
 */
export function tumbling(s: EmitterSettings, key: number, aloft: number, lying: number): Float64Array {
  const q = new Float64Array(4);
  const h = TAU * hash01(key, 0, CH.TURN);
  if (s.tumble > 0) {
    direction(hash01(key, 0, CH.AXIS1), hash01(key, 0, CH.AXIS2), axis);
    const half = 0.5 * (h + s.tumble * aloft * (0.5 + hash01(key, 0, CH.TUMBLE)));
    const sin = Math.sin(half);
    q[0] = axis[0] * sin;
    q[1] = axis[1] * sin;
    q[2] = axis[2] * sin;
    q[3] = Math.cos(half);
  } else {
    q[2] = Math.sin((h + s.spin * aloft * (2 * hash01(key, 0, CH.SPIN) - 1)) / 2);
    q[3] = Math.cos((h + s.spin * aloft * (2 * hash01(key, 0, CH.SPIN) - 1)) / 2);
  }
  if (!s.settle || !(lying > 0)) return q;
  const k = Math.min(1, lying / SETTLE_TIME);
  // the flat turn nearest to how it arrived
  let z = q[2];
  let w = q[3];
  const l = Math.sqrt(z * z + w * w);
  if (l < 1e-6) {
    z = Math.sin(h / 2);
    w = Math.cos(h / 2);
  } else {
    z /= l;
    w /= l;
  }
  q[0] *= 1 - k;
  q[1] *= 1 - k;
  q[2] += (z - q[2]) * k;
  q[3] += (w - q[3]) * k;
  const n = Math.sqrt(q[0] * q[0] + q[1] * q[1] + q[2] * q[2] + q[3] * q[3]) || 1;
  for (let i = 0; i < 4; i++) q[i] /= n;
  return q;
}

/** Which of `n` things a particle is a copy of. */
export function particlePick(key: number, n: number): number {
  return Math.min(n - 1, Math.floor(hash01(key, 0, CH.PICK) * n));
}

/** A key of what a batch holds (SpriteBatch.key): same content, same key. */
export function spriteKey(b: SpriteBatch): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x2f0b4a6d;
  const word = (w: number) => {
    h1 = Math.imul(h1 ^ w, 0x01000193);
    h2 = Math.imul(h2 ^ (w >>> 7) ^ (w << 9), 0x5bd1e995);
    h2 ^= h2 >>> 13;
  };
  const arrays = [b.positions, b.sizes, b.colors, b.angles, b.velocities, b.normals, b.heats, b.ages, b.ramp];
  for (const a of arrays) {
    if (!a) continue;
    const words = new Uint32Array(a.buffer, a.byteOffset, a.length);
    for (let i = 0; i < words.length; i++) word(words[i]);
  }
  const rest = [b.shape, b.emission, b.lit, b.blend, b.softness, b.stretch, b.aspect, b.ragged].join();
  for (let i = 0; i < rest.length; i++) word(rest.charCodeAt(i));
  return `${b.count}.${(h1 >>> 0).toString(36)}.${(h2 >>> 0).toString(36)}`;
}
