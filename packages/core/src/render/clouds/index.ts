import type { SkyClouds } from '../../doc/types';
import { billow } from './billows';
import { Cloud, type CloudLight } from './draw';
import { cloudField, type Sheet } from './field';

/*
 * Clouds of the procedural sky (`WorldSettings.clouds`; docs/film-look.md, "Clouds"). They are far away, so a sky is drawn once
 * as a map of directions, in squares, each when somebody first looks there and as fine as they look; wind moves the
 * places that are looked up. Every renderer gets them from `sampleSkyModel`.
 */

/** Texels a side of a square, and squares to a quarter turn on the coarsest level. */
const SIDE = 32;
const LEAST = 4;
const LEVELS = 6;
/** Numbers of a texel: see {@link CloudSky.ray}. */
const PARTS = 5;
/** Memory the squares of all skies may take. */
export const MOST_CLOUD_BYTES = 96 * 1024 * 1024;
const MOST_SQUARES = MOST_CLOUD_BYTES / (SIDE * SIDE * 4 * PARTS);
const QUARTER = Math.PI / 2;

/** How much of a cloud's own light is left after a way through the air (km). */
const AIR = 0.028;

const clamp = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
const smooth = (a: number, b: number, v: number) => {
  const t = clamp((v - a) / (b - a));
  return t * t * (3 - 2 * t);
};

export class CloudSky {
  private readonly clouds: Cloud[];
  private readonly sheets: Sheet[];
  private readonly squares = new Map<number, Float32Array>();
  private readonly acc = new Float64Array(4);
  private readonly tmp = new Float64Array(PARTS);
  /** The square looked at last. */
  private lastKey = -1;
  private last: Float32Array | null = null;

  constructor(
    c: SkyClouds,
    private readonly light: CloudLight,
  ) {
    const { pieces, sheets } = cloudField(c);
    this.clouds = pieces.map((p) => new Cloud(p, light)).sort((a, b) => a.near - b.near);
    this.sheets = sheets;
  }

  get size(): number {
    return this.squares.size;
  }

  forget(): void {
    this.squares.clear();
    this.last = null;
    this.lastKey = -1;
  }

  /**
   * What stands in a direction, worked out: light (red, green, blue), how much of the bare sky is seen with it, and
   * how much comes through from behind. The air before far clouds shines as the sky does, so the first is the larger one.
   */
  ray(x: number, y: number, z: number, pixel: number, out: Float64Array): void {
    const o = this.acc;
    o[0] = o[1] = o[2] = 0;
    o[3] = 1;
    let back = 0;
    if (z > 0) {
      for (const c of this.clouds) {
        const m = c.middle;
        if (m[0] * x + m[1] * y + m[2] * z < c.cosWide) continue;
        const [r, g, b, T] = o;
        c.look(x, y, z, pixel, o);
        if (o[3] === T) continue;
        const left = Math.exp(-c.near * AIR);
        o[0] = r + (o[0] - r) * left;
        o[1] = g + (o[1] - g) * left;
        o[2] = b + (o[2] - b) * left;
        back += (T - o[3]) * (1 - left);
        if (o[3] <= 0) break;
      }
      if (o[3] > 0) for (const s of this.sheets) back += this.sheet(s, x, y, z, o);
    }
    out[0] = o[0];
    out[1] = o[1];
    out[2] = o[2];
    out[3] = Math.min(1, o[3] + back);
    out[4] = o[3];
  }

  private sheet(s: Sheet, x: number, y: number, z: number, o: Float64Array): number {
    // where the ray meets the sheet, over a round earth
    const d = s.height / (z + 0.045);
    const px = x * d;
    const py = y * d;
    const ca = Math.cos(s.along);
    const sa = Math.sin(s.along);
    const u = ca * px + sa * py;
    const v = ca * py - sa * px;
    const { sun, direct, above, below } = this.light;
    const cos = x * sun[0] + y * sun[1] + z * sun[2];
    let cover: number;
    let lit: number;
    let around: number;
    if (s.how === 'VEIL') {
      const warp = 0.5 * billow(u * 0.012, v * 0.016, s.salt);
      const streaks =
        billow(u * 0.018 + warp, v * 0.07 + warp * 0.6, s.salt + 0.31) +
        0.5 * billow(u * 0.07 + warp, v * 0.3, s.salt + 0.77);
      const patch = billow(u * 0.011 + 0.4, v * 0.014, s.salt + 0.11);
      cover = 0.62 * smooth(0.28 - 0.42 * s.amount, 0.62 - 0.3 * s.amount, streaks + 0.9 * patch + 0.1);
      lit = 0.35 + (0.5 * (1 - 0.5) ** 1.5) / (1.25 - cos) ** 1.5;
      around = 0.55;
    } else {
      const relief = (a: number, b: number) =>
        billow(a * 0.1, b * 0.14, s.salt) + 0.45 * billow(a * 0.31, b * 0.37, s.salt + 0.5);
      const h = relief(u, v);
      const su = ca * sun[0] + sa * sun[1];
      const sv = ca * sun[1] - sa * sun[0];
      const slope = relief(u + 0.5 * su, v + 0.5 * sv) - h;
      // closed from 0.6 on
      cover = smooth(0.55 - 1.7 * s.amount, 0.95 - 1.7 * s.amount, 0.35 + h);
      // where it is thin it is bright
      const thin = clamp(0.5 - 1.1 * h);
      // and where the sun stands behind it
      const glow = 0.5 * Math.max(0, cos) ** 12;
      lit = (0.1 + (0.3 + glow) * thin + 0.25 * clamp(-slope)) * (1 - 0.85 * s.dark);
      around = (0.5 + 0.55 * thin) * (1 - 0.72 * s.dark);
    }
    // where it is seen on edge it is haze
    cover *= smooth(0.01, s.how === 'VEIL' ? 0.16 : 0.07, z);
    if (cover <= 0) return 0;
    const left = Math.exp(-d * AIR * 0.6);
    const k = o[3] * cover;
    for (let c = 0; c < 3; c++)
      o[c] += k * left * (direct[c] * lit + above[c] * around + below[c] * 0.25 * (1 - s.dark));
    o[3] -= k;
    return k * (1 - left);
  }

  /** The square of a level, drawn when it is asked for the first time. */
  private square(level: number, i: number, j: number): Float32Array {
    const key = ((level << 24) | (j << 14) | i) >>> 0;
    if (key === this.lastKey) return this.last!;
    let s = this.squares.get(key);
    if (!s) {
      s = new Float32Array(SIDE * SIDE * PARTS);
      const n = (LEAST << level) * SIDE;
      const step = QUARTER / n;
      const o = this.tmp;
      for (let b = 0, q = 0; b < SIDE; b++) {
        const el = (j * SIDE + b + 0.5) * step;
        const ce = Math.cos(el);
        const se = Math.sin(el);
        for (let a = 0; a < SIDE; a++, q += PARTS) {
          const az = (i * SIDE + a + 0.5) * step;
          this.ray(Math.cos(az) * ce, Math.sin(az) * ce, se, step, o);
          for (let k = 0; k < PARTS; k++) s[q + k] = o[k];
        }
      }
      this.squares.set(key, s);
      spent++;
    }
    this.lastKey = key;
    this.last = s;
    return s;
  }

  /** What {@link ray} says of a direction, from the map: `pixel` is the width of what looks (radians). */
  seen(x: number, y: number, z: number, pixel: number, out: Float64Array): void {
    let level = 0;
    while (level < LEVELS - 1 && QUARTER / ((LEAST << level) * SIDE) > 1.5 * pixel) level++;
    const n = (LEAST << level) * SIDE;
    const el = Math.asin(z < 1 ? z : 1);
    let az = Math.atan2(y, x);
    if (az < 0) az += 2 * Math.PI;
    const fu = (az / QUARTER) * n - 0.5;
    const fv = Math.max(0, Math.min(n - 1, (el / QUARTER) * n - 0.5));
    const u0 = Math.floor(fu);
    const v0 = Math.min(n - 2, Math.floor(fv));
    const u = fu - u0;
    const v = fv - v0;
    const around = 4 * n;
    out[0] = out[1] = out[2] = out[3] = out[4] = 0;
    for (let b = 0; b < 2; b++)
      for (let a = 0; a < 2; a++) {
        const w = (a ? u : 1 - u) * (b ? v : 1 - v);
        if (w === 0) continue;
        const i = (u0 + a + around) % around;
        const j = v0 + b;
        const s = this.square(level, (i / SIDE) | 0, (j / SIDE) | 0);
        const q = ((j % SIDE) * SIDE + (i % SIDE)) * PARTS;
        out[0] += w * s[q];
        out[1] += w * s[q + 1];
        out[2] += w * s[q + 2];
        out[3] += w * s[q + 3];
        out[4] += w * s[q + 4];
      }
  }
}

/** Squares drawn since the skies were last counted. */
let spent = 0;
const skies = new Map<string, CloudSky>();

/** The sky of these clouds in this light, kept with what was drawn of it. */
export function cloudSky(c: SkyClouds, light: CloudLight): CloudSky {
  const { time: _, speed: _s, heading: _h, ...shape } = c;
  const key = JSON.stringify([shape, light]);
  let sky = skies.get(key);
  if (sky) {
    skies.delete(key);
    skies.set(key, sky);
  } else skies.set(key, (sky = new CloudSky(c, light)));
  if (skies.size > 4 || spent > MOST_SQUARES / 4) {
    spent = 0;
    let all = 0;
    for (const [k, s] of [...skies].reverse()) {
      all += s.size;
      if (s !== sky && (all > MOST_SQUARES || skies.size > 4)) skies.delete(k);
    }
    if (sky.size > MOST_SQUARES) sky.forget();
  }
  return sky;
}

/** How far clouds have drifted (km, in the plane they stand in). */
export const drift = (c: SkyClouds): readonly [number, number] | null => {
  const d = ((c.time ?? 0) * (c.speed ?? 0)) / 1000;
  const h = c.heading ?? 0;
  return d ? [d * Math.cos(h), d * Math.sin(h)] : null;
};

/** Height (km) at which the drift is measured. */
export const DRIFT_HEIGHT = 1.2;

export type { CloudLight };
