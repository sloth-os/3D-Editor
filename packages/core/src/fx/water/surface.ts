import type { Vec3 } from '../../math/types';
import type { MeshData } from '../../mesh/types';
import { noiseTiles, NOISE_TILE, gradientNoise } from '../noise';
import type { Hull } from './hull';
import { RIPPLE_METRES, rippleAt, rippleTile, type RippleTile } from './ripples';
import { FAR, DEEP, seabedAt, type SeabedMap } from './seabed';
import {
  QUARTER,
  SINE_INDEX_MASK,
  carried,
  phasesAt,
  sineTable,
  waveSet,
  type WaveSet,
  type WaveSettings,
} from './waves';
import { wakeAt, type WakeMap } from './wake';

/*
 * A water at one moment: where its points are (for the mesh, and for what floats on it), and what a pixel
 * of it looks like (normal, roughness, colour, foam) for a renderer that shades it point by point. Both come
 * from the same waves. All in the water's own space: metres, its level at z = 0.
 */

export interface WaterSettings extends WaveSettings {
  /** Strength of the small ripples, 0…1. */
  ripples: number;
  /** How much foam there is, 0…1. */
  foam: number;
  /** Seconds go this many times as fast. */
  speed: number;
  /** Height of the surf at shores (m). */
  surf: number;
  /** Stream of the water (m/s): waves and foam drift with it. */
  flow: [number, number];
  /** Scene-linear colours: of the deep, over shallow ground and in thin crests, of the foam. */
  deep: Vec3;
  shallow: Vec3;
  foam_color: Vec3;
  /** Depth (m) at which the ground is no longer seen. */
  clarity: number;
}

/** What one pixel of a water looks like (OpenWater.look). */
export interface WaterLook {
  nx: number;
  ny: number;
  nz: number;
  roughness: number;
  /** 0…1. */
  foam: number;
  r: number;
  g: number;
  b: number;
  /** How much light of a low sun behind it shines through, 0…1. */
  thin: number;
}

/** Most of the surface that is thrown up by the wind between storms: steps back in time of the foam. */
const FOAM_STEPS = 6;
const FOAM_STEP = 0.45;
const FOAM_LASTS = 1.5;

/** How high foam stands on the water (m). */
const FOAM_HEIGHT = 0.03;
/** Largest lumps across the noise tile. */
const LUMPS = 5;

/** Patches where gusts ruffle the water: size (m), strength, changes per second. */
const PATCHES = [
  [260, 1.1, 0.015],
  [47, 1, 0.04],
  [15, 0.7, 0.07],
  [4.3, 0.4, 0.17],
] as const;

const smooth = (a: number, b: number, x: number): number => {
  const t = (x - a) / (b - a);
  return t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t);
};

/** The waves that a grid still shows, with what is left of each. */
interface Band {
  n: number;
  amp: Float64Array;
  push: Float64Array;
  /** Their compression: push × k. */
  sharp: Float64Array;
}

const TURN = SINE_INDEX_MASK;
const TURN_4 = QUARTER;
/** From steps of the sine table to radians. */
const RADIANS = (2 * Math.PI) / (SINE_INDEX_MASK + 1);
/** What moveGrid adds up for a point: height, the two shifts, the compression now and at the steps back. */
const SUMS = 3 + FOAM_STEPS;

export class OpenWater {
  readonly waves: WaveSet;
  private readonly phase: Float64Array;
  /** Turn of every wave over the steps back in time of the foam, and what is left of the foam after them. */
  private readonly turns: { cos: Float64Array; sin: Float64Array };
  private readonly fade = Float64Array.from({ length: FOAM_STEPS }, (_, q) =>
    Math.exp((-q * FOAM_STEP) / FOAM_LASTS),
  );
  private readonly back = new Float64Array(FOAM_STEPS);
  private readonly bands = new Map<number, Band>();
  /** The small ripples, once a pixel asks for them: what floats on the water does not. */
  private tile: RippleTile | null = null;
  private readonly bed = new Float64Array(2);
  private readonly wake = new Float64Array(3);
  private readonly point = new Float64Array(5);
  private readonly noise = new Float64Array(4);
  private readonly t: number;
  /** Compression from which crests break. */
  private readonly breaks: number;
  private readonly foamTile: Float32Array;
  readonly result: WaterLook = {
    nx: 0,
    ny: 0,
    nz: 1,
    roughness: 0.05,
    foam: 0,
    r: 0,
    g: 0,
    b: 0,
    thin: 0,
  };

  constructor(
    readonly s: WaterSettings,
    seconds: number,
    readonly map: SeabedMap | null,
    readonly wakes: WakeMap | null = null,
    readonly hulls: readonly Hull[] = [],
  ) {
    this.t = seconds * s.speed;
    this.waves = waveSet(s);
    this.phase = new Float64Array(this.waves.n);
    phasesAt(this.waves, this.t, this.phase);
    const w = this.waves;
    this.turns = { cos: new Float64Array(w.n * FOAM_STEPS), sin: new Float64Array(w.n * FOAM_STEPS) };
    for (let i = 0; i < w.n; i++)
      for (let q = 0; q < FOAM_STEPS; q++) {
        this.turns.cos[i * FOAM_STEPS + q] = Math.cos(w.omega[i] * q * FOAM_STEP);
        this.turns.sin[i * FOAM_STEPS + q] = Math.sin(w.omega[i] * q * FOAM_STEP);
      }
    // 3.1 deviations: a single crest here and there; 0.9: every third wave
    this.breaks = this.waves.squeeze * (3.3 - 2.3 * Math.pow(Math.min(1, s.foam), 0.8));
    this.foamTile = noiseTiles().lumps;
  }

  private ripples(): RippleTile | null {
    const { s } = this;
    return s.ripples > 0 ? rippleTile(s.seed, s.heading, Math.round(this.t * 1e4) / 1e4) : null;
  }

  /** The waves a grid of `cell` metres shows, in steps of a tenth of the size. */
  private band(cell: number): Band {
    const step = cell > 0 ? Math.max(-60, Math.round(Math.log(cell) * 10)) : -60;
    const known = this.bands.get(step);
    if (known) return known;
    const w = this.waves;
    const size = Math.exp(step / 10);
    const b: Band = {
      n: 0,
      amp: new Float64Array(w.n),
      push: new Float64Array(w.n),
      sharp: new Float64Array(w.n),
    };
    for (let i = 0; i < w.n; i++) {
      const share = carried(w.long[i], size);
      if (share <= 0) break; // the rest is shorter
      b.n = i + 1;
      b.amp[i] = w.amp[i] * share;
      b.push[i] = w.push[i] * share;
      b.sharp[i] = w.push[i] * w.k[i] * share;
    }
    this.bands.set(step, b);
    return b;
  }

  /** How much of the waves' height is left over the ground at a depth: they lie down towards a shore. */
  private calm(depth: number): number {
    if (depth >= DEEP) return 1;
    return 0.1 + 0.9 * smooth(0.05, 1.2 + 0.9 * this.s.height, depth);
  }

  /** The surf: waves that run in along the distance to the shore; height and foam. */
  private surf(x: number, y: number, depth: number, shore: number, out: Float64Array): void {
    out[0] = 0;
    out[1] = 0;
    const { surf, foam, height } = this.s;
    if (shore >= FAR) return;
    const reach = 0.25 + 1.5 * Math.min(1.4, height);
    // (the noise stays within ±1.2: from here on there is nothing for it to change)
    if (shore >= 1.6 * reach && !(surf > 0 && depth < 7)) return;
    gradientNoise(x / 9, y / 9, this.t * 0.05, this.s.seed ^ 0x5f3, this.noise);
    const wander = this.noise[0];
    if (surf > 0 && depth < 7) {
      const wide = 4.5 + 5 * surf;
      const seconds = 4.2 + 2.6 * Math.sqrt(surf);
      const u = this.t / seconds + shore / wide + wander * 0.7;
      const p = u - Math.floor(u); // 0 at the crest, then its back, then the front of the next
      const crest = Math.pow(0.5 + 0.5 * Math.cos(2 * Math.PI * p), 3);
      const shoals = smooth(6.5, 1.5, depth) * smooth(-0.1, 1.6, shore);
      const wash = Math.exp(-shore / 1.8) * Math.sin(2 * Math.PI * (u - 0.2));
      out[0] = surf * (0.75 * shoals * crest + 0.22 * wash);
      // white on the breaking crest, lace that is left behind it, a line where it runs out
      const broken = shoals * smooth(3.2, 1.2, depth);
      out[1] = Math.min(1, broken * (smooth(0.16, 0.02, Math.min(p, 1 - p)) + 0.62 * (1 - p) ** 1.5));
      out[1] = Math.max(out[1], 0.75 * smooth(1.1, 0.1, shore + 0.5 * wander));
    }
    // about rocks and posts the waves break
    const rough = Math.min(1, 0.12 + 0.5 * height * (0.4 + foam));
    const pulse = 0.65 + 0.35 * Math.sin(this.t * 1.7 + wander * 9);
    const ring = smooth(reach, 0, shore + 0.5 * reach * wander) * rough * pulse * (foam > 0 ? 1 : 0);
    if (ring > out[1]) out[1] = ring;
  }

  private readonly surfNow = new Float64Array(2);

  /** Where the water has the point whose place at rest is (x, y): x, y, z, foam, depth. Waves under `cell` left out. */
  move(x: number, y: number, cell: number, out: Float64Array, foam = false): void {
    const { waves: w, phase } = this;
    const [fx, fy] = [this.s.flow[0] * this.t, this.s.flow[1] * this.t];
    const X = x - fx;
    const Y = y - fy;
    const sin = sineTable();
    let dx = 0;
    let dy = 0;
    let z = 0;
    // compression now and at the steps back in time: each turns every wave by the same angle
    const g = this.back;
    g.fill(0);
    const steps = foam && this.s.foam > 0 ? FOAM_STEPS : 1;
    const band = this.band(cell);
    const { kx, ky, dx: ux, dy: uy } = w;
    const { cos: turnCos, sin: turnSin } = this.turns;
    for (let i = 0; i < band.n; i++) {
      const at = Math.floor(kx[i] * X + ky[i] * Y + phase[i]);
      const c = sin[(at + TURN_4) & TURN];
      const sn = sin[at & TURN];
      z += band.amp[i] * c;
      const p = band.push[i] * sn;
      dx -= p * ux[i];
      dy -= p * uy[i];
      const q = band.sharp[i];
      g[0] += q * c;
      for (let k = 1; k < steps; k++)
        g[k] += q * (c * turnCos[i * FOAM_STEPS + k] - sn * turnSin[i * FOAM_STEPS + k]);
    }
    let best = 0;
    for (let q = 0; q < steps; q++) {
      const over = this.crest(g[q]) * this.fade[q];
      if (over > best) best = over;
    }
    this.settle(x, y, dx, dy, z, best, out);
  }

  /**
   * `move`, with foam, for all points of a grid, several times faster: as cos(a + b) = cos a cos b − sin a sin b,
   * the sines of a wave are taken once for a column and once for a row, and each thing asked for at a point is
   * a sum over the sines of its column, with factors that hold for the whole row. `cx`, `cy`: the size of the
   * cells at each column and row; the larger one counts. `each` gets the number of the point and what move writes.
   */
  moveGrid(
    xs: Float64Array,
    ys: Float64Array,
    cx: Float64Array,
    cy: Float64Array,
    each: (at: number, out: Float64Array) => void,
  ): void {
    const { waves: w, phase, fade } = this;
    const { cos: turnCos, sin: turnSin } = this.turns;
    const n = w.n;
    const X = this.s.flow[0] * this.t;
    const Y = this.s.flow[1] * this.t;
    const columns = new Float64Array(xs.length * n * 2);
    for (let i = 0, c = 0; i < xs.length; i++)
      for (let k = 0; k < n; k++, c += 2) {
        const a = w.kx[k] * (xs[i] - X) * RADIANS;
        columns[c] = Math.cos(a);
        columns[c + 1] = Math.sin(a);
      }
    const foams = this.s.foam > 0;
    /** For each wave of a row: cosine and sine of its part of the angle, now and at the steps back in time. */
    const turned = new Float64Array(n * FOAM_STEPS * 2);
    /** For each band the factors of its waves' cosines and sines for each of the SUMS, and the row they are of. */
    const factors = new Map<Band, { row: number; f: Float64Array }>();
    const factorsOf = (cell: number, row: number): Float64Array => {
      const b = this.band(cell);
      let known = factors.get(b);
      if (!known) factors.set(b, (known = { row: -1, f: new Float64Array(b.n * SUMS * 2) }));
      if (known.row === row) return known.f;
      known.row = row;
      const { f } = known;
      for (let k = 0, at = 0, q = 0; k < b.n; k++) {
        const c = turned[q];
        const s = turned[q + 1];
        const px = w.dx[k] * b.push[k];
        const py = w.dy[k] * b.push[k];
        const g = b.sharp[k];
        f[at++] = b.amp[k] * c;
        f[at++] = -b.amp[k] * s;
        f[at++] = -px * s;
        f[at++] = -px * c;
        f[at++] = -py * s;
        f[at++] = -py * c;
        for (let e = q + 2 * FOAM_STEPS; q < e; q += 2) {
          f[at++] = g * turned[q];
          f[at++] = -g * turned[q + 1];
        }
      }
      return f;
    };
    const out = new Float64Array(5);
    for (let j = 0, at = 0; j < ys.length; j++) {
      for (let k = 0, q = 0; k < n; k++) {
        const a = (w.ky[k] * (ys[j] - Y) + phase[k]) * RADIANS;
        const c = Math.cos(a);
        const s = Math.sin(a);
        for (let back = 0; back < FOAM_STEPS; back++) {
          const tc = turnCos[k * FOAM_STEPS + back];
          const ts = turnSin[k * FOAM_STEPS + back];
          turned[q++] = c * tc - s * ts;
          turned[q++] = s * tc + c * ts;
        }
      }
      let size = -1;
      let f: Float64Array = turned;
      for (let i = 0; i < xs.length; i++, at++) {
        const cell = Math.max(cx[i], cy[j]);
        if (cell !== size) f = factorsOf((size = cell), j);
        let z = 0;
        let dx = 0;
        let dy = 0;
        let g0 = 0;
        let g1 = 0;
        let g2 = 0;
        let g3 = 0;
        let g4 = 0;
        let g5 = 0;
        for (let c = i * n * 2, q = 0; q < f.length; c += 2, q += 2 * SUMS) {
          const C = columns[c];
          const S = columns[c + 1];
          z += C * f[q] + S * f[q + 1];
          dx += C * f[q + 2] + S * f[q + 3];
          dy += C * f[q + 4] + S * f[q + 5];
          g0 += C * f[q + 6] + S * f[q + 7];
          g1 += C * f[q + 8] + S * f[q + 9];
          g2 += C * f[q + 10] + S * f[q + 11];
          g3 += C * f[q + 12] + S * f[q + 13];
          g4 += C * f[q + 14] + S * f[q + 15];
          g5 += C * f[q + 16] + S * f[q + 17];
        }
        let best = 0;
        if (foams)
          best = Math.max(
            this.crest(g0) * fade[0],
            this.crest(g1) * fade[1],
            this.crest(g2) * fade[2],
            this.crest(g3) * fade[3],
            this.crest(g4) * fade[4],
            this.crest(g5) * fade[5],
          );
        this.settle(xs[i], ys[j], dx, dy, z, best, out);
        each(at, out);
      }
    }
  }

  /** What the ground, the shore and the boats make of the waves at (x, y), into `out` as move has it. */
  private settle(
    x: number,
    y: number,
    dx: number,
    dy: number,
    z: number,
    best: number,
    out: Float64Array,
  ): void {
    seabedAt(this.map, x, y, this.bed);
    const depth = this.bed[0];
    const calm = this.calm(depth);
    this.surf(x, y, depth, this.bed[1], this.surfNow);
    out[0] = x + dx * calm;
    out[1] = y + dy * calm;
    out[2] = z * calm + this.surfNow[0];
    let f = Math.max(best * calm * calm, this.surfNow[1]);
    if (this.wakes) {
      const { flow } = this.s;
      wakeAt(this.wakes, x - flow[0] * this.t, y - flow[1] * this.t, this.wake);
      out[2] += this.wake[0];
      f = Math.max(f, this.wake[1]);
    }
    out[3] = f;
    out[4] = depth;
  }

  /** How much of the colour of shallow water it has at a depth. */
  shoal(depth: number): number {
    return depth >= DEEP ? 0 : Math.exp(-depth / Math.max(0.05, this.s.clarity * 0.45));
  }

  /** Foam a crest of this compression makes. */
  private crest(squeeze: number): number {
    const b = this.breaks;
    return b > 0 && this.s.foam > 0 ? smooth(b, b + 0.55 * this.waves.squeeze + 1e-9, squeeze) : 0;
  }

  /** Foam of the crest that breaks at a point here and now: torn, where the waves alone would draw a smooth edge. */
  private breaking(squeeze: number, x: number, y: number): number {
    const b = this.breaks;
    if (!(b > 0) || this.s.foam <= 0) return 0;
    const over = (squeeze - b) / (1.1 * this.waves.squeeze + 1e-9);
    if (over < -0.7) return 0;
    const torn =
      0.8 * (this.grain(x * 0.45, y * 0.45) - 0.5) + 0.6 * (this.grain(x * 1.7 + 5.1, y * 1.7) - 0.5);
    return smooth(0, 0.9, over + torn);
  }

  /** Height of the water over (x, y), smoothed over `size` metres; and its slope into `slope`. */
  heightAt(x: number, y: number, size = 0, slope?: Float64Array): number {
    // the point that is at (x, y) now started somewhere else
    const p = this.point;
    let [u, v] = [x, y];
    for (let i = 0; i < 4; i++) {
      this.move(u, v, size, p);
      u += x - p[0];
      v += y - p[1];
    }
    this.move(u, v, size, p);
    const z = p[2];
    if (slope) {
      const e = Math.max(0.05, size * 0.5);
      slope[0] = (this.heightAt(x + e, y, size) - this.heightAt(x - e, y, size)) / (2 * e);
      slope[1] = (this.heightAt(x, y + e, size) - this.heightAt(x, y - e, size)) / (2 * e);
    }
    return z;
  }

  /**
   * What the water looks like at the point whose place at rest is (x, y), from a pixel that covers `along`
   * metres of it in the direction (vx, vy) of the view and `across` metres to the side. `foam`: that of the
   * mesh there, `z`: its height.
   */
  look(
    x: number,
    y: number,
    z: number,
    foam: number,
    vx: number,
    vy: number,
    along: number,
    across: number,
  ): WaterLook {
    const { waves: w, phase, s } = this;
    const sin = sineTable();
    const X = x - s.flow[0] * this.t;
    const Y = y - s.flow[1] * this.t;
    seabedAt(this.map, x, y, this.bed);
    const depth = this.bed[0];
    const calm = this.calm(depth);
    let xx = 0;
    let xy = 0;
    let yy = 0;
    let zx = 0;
    let zy = 0;
    let lost = 0;
    for (let i = 0; i < w.n; i++) {
      // (crests that run away from the eye are not endless either: none is seen as a line to the horizon)
      const cos = Math.max(0.22, Math.abs(w.dx[i] * vx + w.dy[i] * vy));
      const size = across + (along - across) * cos;
      const share = carried(w.long[i], size);
      if (share < 1) lost += (1 - share * share) * w.slope2[i];
      if (share <= 0) continue;
      const at = Math.floor(w.kx[i] * X + w.ky[i] * Y + phase[i]);
      const sn = sin[at & TURN] * share;
      const c = sin[(at + TURN_4) & TURN] * share * w.push[i] * w.k[i];
      const t = w.steep[i] * sn;
      zx -= t * w.dx[i];
      zy -= t * w.dy[i];
      xx += c * w.dx[i] * w.dx[i];
      xy += c * w.dx[i] * w.dy[i];
      yy += c * w.dy[i] * w.dy[i];
    }
    // tangents of the moved surface, and their cross product
    xx *= calm;
    yy *= calm;
    xy *= calm;
    zx *= calm;
    zy *= calm;
    const ax = 1 - xx;
    const by = 1 - yy;
    let nx = -(zx * by + zy * xy);
    let ny = -(ax * zy + xy * zx);
    const nz = Math.max(0.15, ax * by - xy * xy);
    nx /= nz;
    ny /= nz;
    // ripples in patches, as gusts brush over the water
    const tile = (this.tile ??= this.ripples());
    if (tile) {
      let gusts = 0;
      for (const [metres, strong, pace] of PATCHES) {
        const share = carried(metres, along);
        if (share <= 0) continue;
        gradientNoise(X / metres, Y / metres, this.t * pace, s.seed ^ 0x9a7, this.noise);
        gusts += strong * share * this.noise[0];
      }
      const wind = Math.max(0.15, 1 + gusts);
      const strength = 0.17 * s.ripples * wind * (0.45 + 0.55 * calm);
      const size = Math.sqrt(along * across);
      const a = rippleAt(tile, X, Y, size);
      let gx = a[0] * 0.75;
      let gy = a[1] * 0.75;
      let gone = a[2] * 0.56;
      // the same tile, turned and larger: what repeats in one is covered by the other
      const u = (0.8 * X - 0.6 * Y) * 0.43 + 0.31 * RIPPLE_METRES;
      const v = (0.6 * X + 0.8 * Y) * 0.43;
      const b = rippleAt(tile, u, v, size * 0.43);
      gx += (0.8 * b[0] + 0.6 * b[1]) * 0.66;
      gy += (-0.6 * b[0] + 0.8 * b[1]) * 0.66;
      gone += b[2] * 0.44;
      nx -= gx * strength;
      ny -= gy * strength;
      lost += (gone * strength * strength) / 2;
    }
    const r = this.result;
    // foam: what the mesh carries (of the last seconds), and the crest that breaks here and now
    const now = this.breaking(xx + yy, X, Y) * calm;
    const cover = Math.min(1, Math.max(foam, now));
    let white = 0;
    if (cover > 0.004) {
      white = this.froth(X, Y, across, cover);
      // foam is a few centimetres thick: its threads stand up in light from the side
      if (white > 0.02 && across < 0.12) {
        const e = Math.max(0.05, across);
        const high = FOAM_HEIGHT * smooth(0.12, 0.05, across);
        nx -= ((this.froth(X + e, Y, across, cover) - white) / e) * high;
        ny -= ((this.froth(X, Y + e, across, cover) - white) / e) * high;
      }
    }
    r.foam = white;
    // colour: the deep, lighter over shallow ground and where a crest is thin
    const height = Math.max(0.05, s.height);
    const top = smooth(0.12, 0.75, z / height + 0.12 * (nx * vx + ny * vy));
    const shoal = this.shoal(depth);
    const light = Math.min(1, shoal + 0.4 * top * Math.min(1, height));
    r.r = s.deep[0] + (s.shallow[0] - s.deep[0]) * light;
    r.g = s.deep[1] + (s.shallow[1] - s.deep[1]) * light;
    r.b = s.deep[2] + (s.shallow[2] - s.deep[2]) * light;
    r.thin = top;
    const l = 1 / Math.sqrt(nx * nx + ny * ny + 1);
    r.nx = nx * l;
    r.ny = ny * l;
    r.nz = l;
    // slopes too fine to be seen widen the glints (Beckmann m² = twice the variance of one axis)
    r.roughness = Math.min(0.6, Math.pow(0.0009 + 0.7 * lost, 0.25));
    return r;
  }

  /**
   * How white the water is where foam covers `cover` of it, 0…1: little foam is a net of threads, much of it
   * closes but for holes, torn into flakes a few metres long, and is never one even white.
   */
  private froth(x: number, y: number, size: number, cover: number): number {
    const flakes = this.grain(x * 0.34, y * 0.34);
    const c = Math.min(1, cover * (0.7 + 0.95 * flakes));
    const lace = this.lace(x, y, size);
    const near = smooth(0.3, 0.05, size);
    const body = 1 - near * 0.45 * (1 - this.grain(x * 2.9 + 11.3, y * 2.9));
    return smooth(1 - c - 0.06, 1 - c + 0.42, lace) * Math.min(1, 0.5 + c * 0.8) * body;
  }

  /** Lumps of one metre, 0…1 evenly spread. */
  private grain(x: number, y: number): number {
    return lumpAt(this.foamTile, (x * NOISE_TILE) / LUMPS, (y * NOISE_TILE) / LUMPS);
  }

  /** The net of the foam, 0…1 evenly spread. */
  private lace(x: number, y: number, size: number): number {
    const t = this.foamTile;
    const n = NOISE_TILE;
    const read = (u: number, v: number): number => lumpAt(t, u, v);
    const drift = this.t * 0.6;
    // creases between the lumps are the threads of the foam: large nets, small nets, bubbles
    const c = n / 7.3;
    const a = 1 - read(x * c + drift, y * c);
    const near = smooth(0.12, 0.02, size);
    let v = a;
    if (near > 0) {
      const d = n / 2.3;
      const e = n / 0.7;
      const b = 1 - read((0.6 * x + 0.8 * y) * d, (0.6 * y - 0.8 * x) * d + drift);
      const f = 1 - read((0.8 * x + 0.6 * y) * e, (0.8 * y - 0.6 * x) * e);
      v += (0.5 * a + 0.34 * b + 0.3 * f - 0.07 - a) * near;
    }
    // from afar the threads run together to an even share
    const far = smooth(0.25, 1.6, size);
    return v + (0.5 - v) * far * 0.8;
  }
}

/** A value of a noise tile between its points; the tile repeats in both directions. */
function lumpAt(t: Float32Array, u: number, v: number): number {
  const n = NOISE_TILE;
  const m = n - 1;
  const iu = Math.floor(u);
  const iv = Math.floor(v);
  const fu = u - iu;
  const fv = v - iv;
  const a = t[(iv & m) * n + (iu & m)];
  const b = t[(iv & m) * n + ((iu + 1) & m)];
  const c = t[((iv + 1) & m) * n + (iu & m)];
  const d = t[((iv + 1) & m) * n + ((iu + 1) & m)];
  return (a * (1 - fu) + b * fu) * (1 - fv) + (c * (1 - fu) + d * fu) * fv;
}

/** The waters whose surface a mesh is: a renderer that shades them point by point looks here. */
const waters = new WeakMap<MeshData, { surface: OpenWater; rest: Float32Array }>();

/**
 * Notes that `mesh` is the surface of a water. `rest`: for each vertex its place at rest (x, y) and the foam
 * there (0…1).
 */
export function setWater(mesh: MeshData, surface: OpenWater, rest: Float32Array): void {
  waters.set(mesh, { surface, rest });
}

/** The water whose surface `mesh` is; null for every other mesh. */
export function waterOf(mesh: MeshData): { surface: OpenWater; rest: Float32Array } | null {
  return waters.get(mesh) ?? null;
}
