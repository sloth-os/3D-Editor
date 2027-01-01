import { pooledFloat32 } from './buffers';
import { patternAt, type LampPattern } from './light-pattern';
import type { ShadowMap } from './shadows';
import type { RenderView } from './view';

/*
 * The air of a film picture: mist that lies on the ground, and the light of lamps and suns that mist or
 * dust throws back on its way, cut into beams by whatever stands in it.
 *
 * Beams are soft and need no fine grid. A ray is followed through every sixth pixel or so of every sixth
 * row, and asked at some places on it, for every lamp, whether the lamp reaches it (film-shadows.ts). The
 * places are chosen where the light is: inside the cone of a spot light, close to a point light, over the
 * whole way for a sun. Neighbouring rays take places a sixteenth of a step apart, in a fixed pattern of
 * 4 × 4 that the filter afterwards averages out exactly: no noise, nothing that flickers. The result is
 * laid over the picture by distance, so that a beam behind a head ends at its outline.
 */

/** Mist that thins out with the height (WorldSettings.mist_height, mist_base). */
export interface GroundMist {
  base: number;
  height: number;
}

/** Metres of full mist from the base up to a height (and below it, where it is as thick as at the base). */
const upTo = (m: GroundMist, z: number): number => {
  const h = z - m.base;
  return h < 0 ? h : m.height * (1 - Math.exp(-h / m.height));
};

/** Share of the mist on a straight way between two heights, against mist that is as thick everywhere. */
export function mistShare(m: GroundMist, from: number, to: number): number {
  const d = to - from;
  if (d > 1e-3 || d < -1e-3) return (upTo(m, to) - upTo(m, from)) / d;
  return to < m.base ? 1 : Math.exp(-(to - m.base) / m.height);
}

/** Metres of full mist on the endless way from height `from` in a direction that rises by `rise` a metre. */
export function mistToSky(m: GroundMist, from: number, rise: number): number {
  return rise > 1e-6 ? (m.height - upTo(m, from)) / rise : Infinity;
}

/** A lamp or sun that throws beams. */
export interface BeamLight {
  kind: 'sun' | 'lamp' | 'spot' | 'area';
  position: readonly [number, number, number];
  /** Where it shines (unit). */
  direction: readonly [number, number, number];
  /** Light at one metre (a sun: anywhere). */
  color: readonly [number, number, number];
  /** Spot lights: cosine of half the cone, and how soft its rim is (as in the packed lamps). */
  cosHalf: number;
  rim: number;
  /** What the packed lamps add to the squared distance. */
  size2: number;
  /** Radius of the lamp (metres). */
  lens: number;
  map: ShadowMap;
  /** What it shines through: its beam falls apart into many. */
  pattern?: LampPattern | null;
  /** The look's `shafts` (0…1), and what the lamp asks for itself (LightData.beam). */
  strength: number;
  own: number;
}

export interface Air {
  /** 1 / metre, as the world's mist has it. */
  density: number;
  ground: GroundMist | null;
  /** Factor of the light in the picture (the render settings' exposure). */
  exposure: number;
}

/**
 * Dust in the air near the camera (1 / metre), and how far it is seen: a beam through a window or between
 * trees shows without any mist, and an open view stays clear.
 */
const DUST = 0.016;
const DUST_REACH = 9;
/** The dust in the way of a lamp with a beam of its own, and how far such a beam goes (metres). */
const OWN_DUST = 0.02;
const OWN_REACH = 60;
/** Such a beam is a thing of the scene: it is nearly as bright from behind as from before. */
const OWN_EVEN = 0.85;
/** How strongly the air throws light back at `shafts` 1. */
const GAIN = 2.2;
/** Way after which a sun's beams are not followed further, in lengths of the mist's own reach. */
const SUN_REACH = 1.6;
const FURTHEST = 400;
/** Too little to see, exposed: a lamp is not asked then. */
const UNSEEN = 0.0008;
/** Pixels between two rays, and places asked on each, by quality. */
export const AIR_GRID = { draft: 8, standard: 6, high: 4 } as const;
const PLACES = { draft: 8, standard: 12, high: 18 } as const;

/** Of the way from place to place, how much a pattern in the light is evened out over (the rays beside fill in). */
const GRAIN = 0.12;
/** Order of the places in a square of 4 × 4 rays, in sixteenths of a step. */
const PATTERN = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5].map((i) => (i + 0.5) / 16);

/**
 * How strongly air throws light on by the angle it turns by (its cosine): much of it goes on nearly
 * straight, so the air is bright towards a sun; `even`: the share that goes to all sides alike. 1 / 4π on
 * average over all directions.
 */
export function airPhase(cos: number, even = 0.45): number {
  const G = 0.62;
  const d = 1 + G * G - 2 * G * cos;
  return (((1 - even) * (1 - G * G)) / (d * Math.sqrt(d)) + even) / (4 * Math.PI);
}
/** Of a sun less goes to all sides: it shines on all the air there is, and would lay a veil over every view. */
const SUN_EVEN = 0.25;
/** The dust of a room is seen from the side too, and brighter the darker the room. */
const DUST_EVEN = 0.5;
const INDOORS = 36;
/** A sun's light on the air against a lamp's, and the part of it left out where nothing is in the shade. */
const SUN_GAIN = 5;
const SUN_VEIL = 0.92;

/** Bytes `addBeams` works with. */
export const airBytes = (width: number, height: number, step: number): number =>
  Math.ceil(width / step + 1) * Math.ceil(height / step + 1) * 4 * 14;

/**
 * Adds the beams of `lights` to a scene-linear picture (rgba). `depth`: view depth of the pixels
 * (Infinity: nothing there).
 */
export function addBeams(
  film: Float32Array,
  depth: ArrayLike<number>,
  width: number,
  height: number,
  view: RenderView,
  lights: readonly BeamLight[],
  air: Air,
  quality: keyof typeof PLACES,
): void {
  if (!lights.length || view.ortho) return;
  const step = Math.max(1, Math.round((AIR_GRID[quality] * height) / 720));
  const w = Math.ceil(width / step) + 1;
  const h = Math.ceil(height / step) + 1;
  const light = pooledFloat32('air:light', w * h * 3);
  const far = pooledFloat32('air:far', w * h);
  /** The light of the suns alone, and how much of the air on all rays they reach. */
  const sunny = pooledFloat32('air:sunny', w * h * 3);
  const suns = { lit: 0, all: 0 };
  /** The same of the dust near the camera alone. */
  const dusty = pooledFloat32('air:dusty', w * h * 3);
  const dust = { lit: 0, all: 0 };
  /** Per ray, how much of it is dark: a beam seen from the side stands out, an open sky beyond a window does not. */
  const between = pooledFloat32('air:between', w * h);
  const { eye, right, up, forward } = view;
  const tx = 1 / view.proj[0];
  const ty = 1 / view.proj[5];
  const places = PLACES[quality];
  const fog = Math.max(0, air.density);
  const thick = fog + DUST;
  const reach = Math.min(FURTHEST, Math.max(4 * DUST_REACH, fog > 0 ? SUN_REACH / fog : 0));
  /** What comes back from the mist, and from the dust, at a height and a distance. */
  const misty = (z: number, t: number): number => {
    const m = air.ground;
    const q = fog * t;
    return (m && z > m.base ? fog * Math.exp(-(z - m.base) / m.height) : fog) * Math.exp(-q * q);
  };
  const dustAt = (t: number): number => DUST * Math.exp(-t / DUST_REACH - fog * fog * t * t);
  /** What a lamp's pattern lets through to the place asked, per colour. */
  const through = new Float64Array(3);
  for (let j = 0; j < h; j++)
    for (let i = 0; i < w; i++) {
      const c = j * w + i;
      const px = Math.min(width - 1, i * step);
      const py = Math.min(height - 1, j * step);
      const z = depth[py * width + px];
      far[c] = z;
      const a = (((px + 0.5) / width) * 2 - 1 + view.proj[8]) * tx;
      const b = (1 - ((py + 0.5) / height) * 2 + view.proj[9]) * ty;
      const l = Math.sqrt(1 + a * a + b * b);
      const dx = (forward[0] + right[0] * a + up[0] * b) / l;
      const dy = (forward[1] + right[1] * a + up[1] * b) / l;
      const dz = (forward[2] + right[2] * a + up[2] * b) / l;
      const end = z * l;
      const shift = PATTERN[(j & 3) * 4 + (i & 3)];
      let r = 0;
      let g = 0;
      let bl = 0;
      for (const lamp of lights) {
        const D = lamp.direction;
        const { pattern } = lamp;
        through[0] = through[1] = through[2] = 1;
        /** The sum of the places for red, green and blue: one and the same without a pattern. */
        let sr = 0;
        let sg = 0;
        let sb = 0;
        if (lamp.kind === 'sun') {
          const way = Math.min(end, reach);
          let nr = 0;
          let ng = 0;
          let nb = 0;
          let lit = 0;
          let near = 0;
          let long = 0;
          for (let n = 0; n < places; n++) {
            // (closer together near the eye, where a beam looks larger)
            const s = (n + shift) / places;
            const t = way * s * Math.sqrt(s);
            const k = 1.5 * Math.sqrt(s);
            const x = eye[0] + dx * t;
            const y = eye[1] + dy * t;
            const v = eye[2] + dz * t;
            const mist = k * misty(v, t);
            const speck = k * dustAt(t);
            suns.all += mist * way;
            dust.all += speck * way;
            if (lamp.map.film!.ahead(x, y, v) > 0) continue;
            let share = 1;
            if (pattern) {
              patternAt(pattern, x, y, v, (GRAIN * (k * way)) / places, through);
              share = Math.min(1, (through[0] + through[1] + through[2]) / 3);
            }
            sr += mist * through[0];
            sg += mist * through[1];
            sb += mist * through[2];
            nr += speck * through[0];
            ng += speck * through[1];
            nb += speck * through[2];
            lit += mist * share;
            near += speck * share;
            long += k * share;
          }
          suns.lit += lit * way;
          dust.lit += near * way;
          const turn = -(dx * D[0] + dy * D[1] + dz * D[2]);
          between[c] = Math.max(0, 1 - long / places) ** 2;
          const back = (way / places) * SUN_GAIN * GAIN * lamp.strength;
          const far = back * airPhase(turn, SUN_EVEN);
          const specks = back * airPhase(turn, DUST_EVEN);
          sunny[c * 3] += lamp.color[0] * (sr * far);
          sunny[c * 3 + 1] += lamp.color[1] * (sg * far);
          sunny[c * 3 + 2] += lamp.color[2] * (sb * far);
          dusty[c * 3] += lamp.color[0] * (nr * specks);
          dusty[c * 3 + 1] += lamp.color[1] * (ng * specks);
          dusty[c * 3 + 2] += lamp.color[2] * (nb * specks);
          continue;
        } else {
          // the part of the ray the lamp can shine on
          const { own } = lamp;
          const cone = own > 0 && lamp.kind === 'spot';
          // (a beam begins as wide as the lens it comes from: its tip lies behind the lamp)
          const behind = cone
            ? lamp.lens / Math.tan(Math.acos(Math.min(0.99999, Math.max(0.05, lamp.cosHalf))))
            : 0;
          const P = [0, 1, 2].map((k) => lamp.position[k] - D[k] * behind);
          const ox = eye[0] - P[0];
          const oy = eye[1] - P[1];
          const oz = eye[2] - P[2];
          const along = -(ox * dx + oy * dy + oz * dz);
          const past = Math.sqrt(Math.max(1e-6, ox * ox + oy * oy + oz * oz - along * along + lamp.size2));
          const power = Math.max(lamp.color[0], lamp.color[1], lamp.color[2]) * air.exposure;
          const gain = GAIN * Math.max(lamp.strength, own);
          if (!cone && (power * gain * Math.max(thick, OWN_DUST * own)) / past < UNSEEN) continue;
          let t0 = 0;
          let t1 = Math.min(end, along + 60 * past + 60);
          if (lamp.kind === 'spot') {
            const inside = inCone(ox, oy, oz, dx, dy, dz, D, lamp.cosHalf);
            if (!inside) continue;
            t0 = Math.max(t0, inside[0]);
            t1 = Math.min(t1, inside[1]);
          }
          if (!(t1 > t0)) continue;
          // places at even angles seen from the lamp: many where the ray passes close by it
          const a0 = Math.atan((t0 - along) / past);
          const a1 = Math.atan((t1 - along) / past);
          const da = (a1 - a0) / places;
          for (let n = 0; n < places; n++) {
            const u = Math.tan(a0 + da * (n + shift));
            const t = along + past * u;
            const x = eye[0] + dx * t;
            const y = eye[1] + dy * t;
            const v = eye[2] + dz * t;
            let k = 1;
            const m = 1 / (past * Math.sqrt(1 + u * u));
            // from the lamp to the place
            const fx = (x - P[0]) * m;
            const fy = (y - P[1]) * m;
            const fz = (v - P[2]) * m;
            if (lamp.kind !== 'lamp') {
              const c = fx * D[0] + fy * D[1] + fz * D[2];
              if (cone && c < behind * m) continue;
              if (lamp.kind === 'area') k = c > 0 ? c : 0;
              else {
                const e = (c - lamp.cosHalf) / (lamp.rim > 1e-6 ? lamp.rim : 1e-6);
                k = e <= 0 ? 0 : e < 1 ? e * e * (3 - 2 * e) : 1;
              }
              if (k <= 0) continue;
            }
            if (lamp.map.film!.ahead(x, y, v) > 0) continue;
            let thickness = misty(v, t) + dustAt(t);
            if (own > 0) {
              // its own beam is seen from afar; that of a cone is held together by a lens, and does not thin out
              // with the square of the way
              const far = 1 / m;
              thickness = Math.max(thickness, OWN_DUST);
              if (cone) k *= Math.max(1, far) * Math.exp(-far / OWN_REACH);
            }
            const back =
              k * thickness * airPhase(fx * dx + fy * dy + fz * dz, own > 0 ? OWN_EVEN : undefined);
            if (pattern) patternAt(pattern, x, y, v, GRAIN * da * past * (1 + u * u), through);
            sr += back * through[0];
            sg += back * through[1];
            sb += back * through[2];
          }
          const all = (da / past) * gain;
          sr *= all;
          sg *= all;
          sb *= all;
        }
        r += lamp.color[0] * sr;
        g += lamp.color[1] * sg;
        bl += lamp.color[2] * sb;
      }
      light[c * 3] = r;
      light[c * 3 + 1] = g;
      light[c * 3 + 2] = bl;
    }
  // Where a sun shines on all the air there is, its light would be a veil over the whole view; it shows
  // where some of the air lies in the shade: between trees, behind a window. In a room, where most of the
  // air near the camera is dark, the dust in the light stands out as it does to an eye used to the dark.
  const veil = ({ lit, all }: typeof suns) => (all > 0 ? (lit / all) ** 2 : 0);
  const share = 1 - SUN_VEIL * veil(suns);
  const dark = dust.all > 0 ? 1 - dust.lit / dust.all : 0;
  const specks = 1 - SUN_VEIL * veil(dust);
  const indoors = INDOORS * dark ** 4;
  for (let i = 0; i < sunny.length; i++)
    sunny[i] = share * sunny[i] + specks * (1 + indoors * between[(i / 3) | 0]) * dusty[i];
  // (and what is brighter than the picture's mean stands out: beams, not a haze)
  let mean = 0;
  for (let i = 0; i < sunny.length; i += 3) mean += sunny[i] + sunny[i + 1] + sunny[i + 2];
  mean /= w * h;
  if (mean > 0)
    for (let i = 0; i < sunny.length; i += 3) {
      const s = sunny[i] + sunny[i + 1] + sunny[i + 2];
      const k = s / (s + 1.5 * mean);
      for (let c = 0; c < 3; c++) light[i + c] += k * sunny[i + c];
    }
  const calm = pooledFloat32('air:calm', w * h * 3);
  even(light, calm, far, w, h, 1);
  even(calm, light, far, w, h, w);
  // laid over the picture: of the four rays around a pixel those count that end as far away as it
  const lay = (o: number, x: number, y: number, share: number): void => {
    const i = Math.min(w - 2, Math.floor(x / step));
    const j = Math.min(h - 2, Math.floor(y / step));
    const fu = Math.min(1, x / step - i);
    const fv = Math.min(1, y / step - j);
    const z = depth[y * width + x];
    const c = j * w + i;
    let sum = 0;
    let r = 0;
    let g = 0;
    let b = 0;
    for (let n = 0; n < 4; n++) {
      const q = c + (n & 1) + (n >> 1) * w;
      const k = (n & 1 ? fu : 1 - fu) * (n >> 1 ? fv : 1 - fv) * like(z, far[q]) + 1e-6;
      sum += k;
      r += light[q * 3] * k;
      g += light[q * 3 + 1] * k;
      b += light[q * 3 + 2] * k;
    }
    const k = share / sum;
    film[o] += r * k;
    film[o + 1] += g * k;
    film[o + 2] += b * k;
  };
  /** Whether a pixel lies as far away as its neighbour at `q`, or there is none. */
  const level = (z: number, q: number): boolean => like(z, depth[q]) > 0.6;
  for (let y = 0; y < height; y++)
    for (let x = 0, p = y * width; x < width; x++, p++) {
      const z = depth[p];
      const l = x > 0;
      const r = x + 1 < width;
      const u = y > 0;
      const d = y + 1 < height;
      if (
        (!l || level(z, p - 1)) &&
        (!r || level(z, p + 1)) &&
        (!u || level(z, p - width)) &&
        (!d || level(z, p + width))
      ) {
        lay(p * 4, x, y, 1);
        continue;
      }
      // the pixel of an outline shows some of both sides
      const n = 1 / (2 + +l + +r + +u + +d);
      lay(p * 4, x, y, 2 * n);
      if (l) lay(p * 4, x - 1, y, n);
      if (r) lay(p * 4, x + 1, y, n);
      if (u) lay(p * 4, x, y - 1, n);
      if (d) lay(p * 4, x, y + 1, n);
    }
}

/** How far two pixels count as the same place, by their depths. */
function like(a: number, b: number): number {
  if (a === b) return 1;
  if (a === Infinity || b === Infinity) return 0.02;
  const d = Math.abs(a - b) / Math.min(a, b);
  return 1 / (1 + 60 * d * d);
}

/** Averages every ray with those around it along `d`, so that each of the four places of the pattern counts alike. */
function even(
  from: Float32Array,
  to: Float32Array,
  far: Float32Array,
  w: number,
  h: number,
  d: number,
): void {
  const n = d === 1 ? w : h;
  for (let j = 0; j < h; j++)
    for (let i = 0; i < w; i++) {
      const c = j * w + i;
      const at = d === 1 ? i : j;
      let sum = 0;
      let r = 0;
      let g = 0;
      let b = 0;
      for (let k = -2; k <= 2; k++) {
        if (at + k < 0 || at + k >= n) continue;
        const q = c + k * d;
        const wt = (k === 2 || k === -2 ? 0.5 : 1) * like(far[c], far[q]);
        sum += wt;
        r += from[q * 3] * wt;
        g += from[q * 3 + 1] * wt;
        b += from[q * 3 + 2] * wt;
      }
      to[c * 3] = r / sum;
      to[c * 3 + 1] = g / sum;
      to[c * 3 + 2] = b / sum;
    }
}

const CONE: [number, number] = [0, 0];

/** The part of a ray inside a cone: from (ox, oy, oz), counted from the tip, along (dx, dy, dz). */
function inCone(
  ox: number,
  oy: number,
  oz: number,
  dx: number,
  dy: number,
  dz: number,
  D: readonly [number, number, number],
  cosHalf: number,
): [number, number] | null {
  // (wider than a half ball: everywhere)
  if (cosHalf <= 0.02) return ((CONE[0] = 0), (CONE[1] = Infinity), CONE);
  const c2 = cosHalf * cosHalf;
  const dd = dx * D[0] + dy * D[1] + dz * D[2];
  const od = ox * D[0] + oy * D[1] + oz * D[2];
  const a = dd * dd - c2;
  const b = dd * od - c2 * (dx * ox + dy * oy + dz * oz);
  const c = od * od - c2 * (ox * ox + oy * oy + oz * oz);
  const inside = od > 0 && c > 0;
  const root = b * b - a * c;
  if (Math.abs(a) < 1e-9 || root < 0) return inside ? ((CONE[0] = 0), (CONE[1] = Infinity), CONE) : null;
  const q = Math.sqrt(root);
  const t0 = Math.min((-b - q) / a, (-b + q) / a);
  const t1 = Math.max((-b - q) / a, (-b + q) / a);
  if (a < 0) {
    // the ray crosses the cone (or its twin behind the tip)
    if (od + dd * ((t0 + t1) / 2) <= 0) return null;
    CONE[0] = t0;
    CONE[1] = t1;
    return CONE;
  }
  // the ray runs with the cone: in it after the last crossing, or before the first
  if (dd > 0) {
    CONE[0] = od + dd * t1 > 0 ? t1 : t0;
    CONE[1] = Infinity;
  } else {
    CONE[0] = -Infinity;
    CONE[1] = od + dd * t0 > 0 ? t0 : t1;
  }
  return CONE;
}
