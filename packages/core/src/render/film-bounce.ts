import type { Vec3 } from '../math/types';
import type { FilmLamp } from './film-shadows';
import { lampReach } from './film-shadows';
import type { Walls } from './film-walls';
import { patternAt, type LampPattern } from './light-pattern';
import { cornersOf, orthoView, perspectiveView, type Bounds, type RenderView } from './view';

/*
 * Light that comes back from what the lamps and the sun shine on (`SoftwareRenderOptions.filmLight`): a red
 * carpet warms the ceiling, a sunlit street fills the shade of its houses.
 *
 * Every light looks at the scene through a coarse picture: what it sees is what it lights. The squares of
 * that picture become patches that give back the light in the colour of the surface. How much of it arrives
 * at a place is worked out on a lattice in the world, coarser with the distance from the camera, at the
 * corners that are asked for, as the mean light and the direction it comes from; between the corners it is
 * blended. The lattice does not move with the camera, so neither does the light.
 *
 * Walls (film-walls.ts) stop it: every corner looks around once, in `BOUNCE_WAYS` directions, and a patch that lies
 * farther away than the wall met there gives it nothing. Corners behind the face that is lit do not count.
 * One bounce is followed, and the further ones guessed from the colours.
 */

/** Pixels of a side of the coarse picture of a sun, of a spot light, of a side of a lamp. */
const SUN_VIEW = 96;
const SPOT_VIEW = 40;
const LAMP_VIEW = 24;
const MANY_LAMPS = 8;
/** Farthest around the camera the sun's bounce is followed (metres). */
const SUN_REACH = 64;
/** Cells of the lattice up to the distance it serves, and in a draft. */
export const BOUNCE_CELLS = 9;
export const BOUNCE_CELLS_DRAFT = 5;
/** Last part of a step of the lattice that fades into the next. */
const FADE = 0.3;
/** Numbers of a patch: place, normal, colour (intensity straight ahead), softening of the distance. */
export const PATCH = 10;
/** Directions a corner looks around in: squares along an edge of each side of a cube. */
const SQUARES = 6;
export const BOUNCE_WAYS = 6 * SQUARES * SQUARES;
/** Corners kept from picture to picture at most. */
const KEPT_CORNERS = 60000;

/** What a light sees: nearness keys (render depth keys), normals, and surface colours × cover. */
export interface CoarsePicture {
  key: Float32Array;
  normal: Float32Array;
  color: Float32Array;
}

export type CoarsePass = (view: RenderView, width: number, height: number) => CoarsePicture;

/** A light whose bounce is followed; `color` is its intensity (or, for the sun, its irradiance). */
export type BounceLight = {
  color: Vec3;
  /** What it shines through. */
  pattern?: LampPattern | null;
} & (
  | { kind: 'sun'; toLight: Vec3 }
  | { kind: 'point' | 'area'; lamp: FilmLamp }
  | { kind: 'spot'; lamp: FilmLamp; angle: number; cosHalf: number; smooth: number }
);

/** Whether a ball touches what a view sees. */
export function seesBall(view: RenderView, c: Vec3, radius: number): boolean {
  const M = view.viewProj;
  for (let k = 0; k < 6; k++) {
    const row = k >> 1;
    const s = k & 1 ? -1 : 1;
    // (w ± x, w ± y, w ± z ≥ 0)
    const p = [0, 4, 8, 12].map((o) => M[o + 3] + s * M[o + row]);
    const l = Math.hypot(p[0], p[1], p[2]);
    if (l > 0 && (p[0] * c[0] + p[1] * c[1] + p[2] * c[2] + p[3]) / l < -radius) return false;
  }
  return true;
}

/** Collects patches from the coarse pictures of the lights. */
class Patches {
  data: number[] = [];
  private bright = 0;
  private given = 0;
  private readonly through = new Float64Array(3);

  /**
   * The squares of `block` pixels from (x0, y0) to (x1, y1) of a picture. `power` is the light through a
   * pixel at (x / z, y / z), the same for every colour.
   */
  take(
    p: CoarsePicture,
    view: RenderView,
    size: number,
    block: number,
    [x0, y0, x1, y1]: readonly number[],
    skip: readonly number[] | null,
    { color, pattern }: BounceLight,
    power: (x: number, y: number) => number,
  ): void {
    const { right: R, up: U, forward: F, eye: E, ortho } = view;
    const step = [2 / size / view.proj[0], 2 / size / view.proj[5]];
    for (let by = y0; by < y1; by += block)
      for (let bx = x0; bx < x1; bx += block) {
        if (skip && bx >= skip[0] && by >= skip[1] && bx < skip[2] && by < skip[3]) continue;
        let sum = 0;
        const at = [0, 0, 0];
        const n = [0, 0, 0];
        const c = [0, 0, 0];
        let square = 0;
        let area = 0;
        for (let y = by; y < Math.min(by + block, y1); y++)
          for (let x = bx; x < Math.min(bx + block, x1); x++) {
            const i = y * size + x;
            const k = p.key[i];
            if (!(k > 0)) continue;
            const z = ortho ? view.far - (k * (view.far - view.near)) / 2 : 1 / k;
            const a = (x + 0.5 - size / 2) * step[0];
            const b = (size / 2 - y - 0.5) * step[1];
            const light = power(a, b);
            if (!(light > 0)) continue;
            const s = ortho ? 1 : z;
            const q = [0, 1, 2].map((j) => E[j] + F[j] * z + (R[j] * a + U[j] * b) * s);
            let w = light;
            const t = this.through;
            if (pattern) {
              // (as wide as the pixel: what a pattern lets through in the mean is what comes back)
              patternAt(pattern, q[0], q[1], q[2], step[0] * s, t);
              const most = Math.max(t[0], t[1], t[2]);
              if (!(most > 1e-4)) continue;
              w *= most;
              for (let j = 0; j < 3; j++) t[j] /= most;
            }
            sum += w;
            for (let j = 0; j < 3; j++) {
              at[j] += q[j] * w;
              n[j] += p.normal[i * 3 + j] * w;
              c[j] += Math.min(1, p.color[i * 3 + j]) * (pattern ? w * t[j] : w);
            }
            square += (q[0] ** 2 + q[1] ** 2 + q[2] ** 2) * w;
            area += step[0] * step[1] * s * s;
          }
        const l = Math.hypot(n[0], n[1], n[2]);
        if (!(sum > 0) || !(l > 1e-6)) continue;
        for (let j = 0; j < 3; j++) at[j] /= sum;
        const spread = Math.max(0, square / sum - at[0] ** 2 - at[1] ** 2 - at[2] ** 2);
        this.data.push(...at, n[0] / l, n[1] / l, n[2] / l);
        for (let j = 0; j < 3; j++) this.data.push((c[j] * color[j]) / Math.PI);
        this.data.push(spread + area / Math.PI);
        this.bright += c[0] + c[1] + c[2];
        this.given += 3 * sum;
      }
  }

  /** The patches, brighter by what the later bounces add in a scene of these colours (`later`). */
  done(later: boolean): Float64Array {
    const mean = later && this.given > 0 ? this.bright / this.given : 0;
    const more = 1 + 0.6 * mean;
    const out = Float64Array.from(this.data);
    for (let o = 0; o < out.length; o += PATCH) for (let k = 6; k < 9; k++) out[o + k] *= more;
    return out;
  }
}

const upFor = (f: Vec3): Vec3 => (Math.abs(f[2]) > 0.99 ? [0, 1, 0] : [0, 0, 1]);
const turned = (v: Vec3, s: number): Vec3 => [v[0] * s, v[1] * s, v[2] * s];

/** The patches of the lights that reach what `camera` sees of a scene in `bounds`. */
export function bouncePatches(
  lights: readonly BounceLight[],
  camera: RenderView,
  bounds: Bounds,
  exposure: number,
  pass: (lamp: Vec3 | null) => CoarsePass,
  later = true,
): Float64Array {
  const out = new Patches();
  const lamps = lights.filter((l) => l.kind === 'point' || l.kind === 'area').length;
  const side = lamps > MANY_LAMPS ? LAMP_VIEW / 2 : LAMP_VIEW;
  const block = lamps > MANY_LAMPS ? 3 : 4;
  for (const l of lights) {
    if (!(Math.max(...l.color) * exposure > 1e-4)) continue;
    if (l.kind === 'sun') {
      const s = Math.hypot(...l.toLight) || 1;
      const F = turned(l.toLight, -1 / s);
      const up = upFor(F);
      // around a point ahead of the camera, as wide as the scene, in steps of a texel
      const size = [0, 1, 2].map((k) => bounds.max[k] - bounds.min[k]);
      const reach = Math.min(SUN_REACH, 2 ** Math.ceil(Math.log2(Math.max(1e-3, Math.hypot(...size) / 2))));
      const texel = (2 * reach) / SUN_VIEW;
      const probe = orthoView([0, 0, 0], F, up, { left: -1, right: 1, bottom: -1, top: 1, near: 0, far: 1 });
      const ahead = [0, 1, 2].map((k) => camera.eye[k] + camera.forward[k] * reach * 0.25);
      const on = (v: Vec3) =>
        Math.round((ahead[0] * v[0] + ahead[1] * v[1] + ahead[2] * v[2]) / texel) * texel;
      const a = on(probe.right);
      const b = on(probe.up);
      const eye = [0, 1, 2].map((k) => probe.right[k] * a + probe.up[k] * b) as Vec3;
      const depths = cornersOf(bounds).map((c) => c[0] * F[0] + c[1] * F[1] + c[2] * F[2]);
      const near = Math.min(...depths) - 0.1 * reach;
      const far = Math.max(...depths) + 0.1 * reach;
      const view = orthoView(eye, F, up, {
        left: -reach,
        right: reach,
        bottom: -reach,
        top: reach,
        near,
        far,
      });
      const picture = pass(null)(view, SUN_VIEW, SUN_VIEW);
      const flux = () => texel * texel;
      // fine patches in the middle, coarse ones around
      const mid = SUN_VIEW / 2;
      const rings = [8, 24, 48];
      rings.forEach((r, k) => {
        const inner = k ? rings[k - 1] : 0;
        out.take(
          picture,
          view,
          SUN_VIEW,
          [1, 2, 6][k],
          [mid - r, mid - r, mid + r, mid + r],
          k ? [mid - inner, mid - inner, mid + inner, mid + inner] : null,
          l,
          flux,
        );
      });
      continue;
    }
    const { lamp } = l;
    const reach = lampReach(lamp);
    if (!seesBall(camera, lamp.position, reach)) continue;
    const near = Math.min(0.02, reach / 10);
    if (l.kind === 'spot') {
      const half = Math.tan(Math.min(1.3, l.angle / 2));
      const view = perspectiveView(
        lamp.position,
        turned(lamp.back, -1),
        lamp.up,
        2 * Math.atan(half),
        1,
        near,
        reach,
      );
      const px = (2 * half) / SPOT_VIEW;
      out.take(
        pass(lamp.position)(view, SPOT_VIEW, SPOT_VIEW),
        view,
        SPOT_VIEW,
        4,
        [0, 0, SPOT_VIEW, SPOT_VIEW],
        null,
        l,
        (x, y) => {
          const c = 1 / Math.sqrt(1 + x * x + y * y);
          const t = Math.min(1, Math.max(0, (c - l.cosHalf) / (l.smooth || 1e-6)));
          return px * px * c * c * c * t * t * (3 - 2 * t);
        },
      );
      continue;
    }
    const axes = [lamp.right, lamp.up, lamp.back];
    const px = 2 / side;
    for (let k = 0; k < 6; k++) {
      // (an area light has nothing behind it)
      if (l.kind === 'area' && k === 4) continue;
      const forward = turned(axes[k >> 1], k & 1 ? -1 : 1);
      const up = k >> 1 === 2 ? lamp.up : lamp.back;
      const view = perspectiveView(lamp.position, forward, up, Math.PI / 2, 1, near, reach);
      const { right: R, up: U } = view;
      const B = lamp.back;
      out.take(
        pass(lamp.position)(view, side, side),
        view,
        side,
        block,
        [0, 0, side, side],
        null,
        l,
        (x, y) => {
          const c = 1 / Math.sqrt(1 + x * x + y * y);
          let light = px * px * c * c * c;
          if (l.kind === 'area') {
            const q = [0, 1, 2].map((j) => forward[j] + R[j] * x + U[j] * y);
            light *= Math.max(0, -(q[0] * B[0] + q[1] * B[1] + q[2] * B[2]) * c);
          }
          return light;
        },
      );
    }
  }
  return out.done(later);
}

/** A part of the sky as a light: `color` is what it lays on a face turned to it. */
export interface SkyGlow {
  toLight: Vec3;
  color: Vec3;
}

/** Pixels of a side of the picture a part of the sky sees, and how far around the camera: near by, and wide. */
const GLOW_VIEW = 64;
const GLOW_REACH = [8, 64];
/** What `skyPatches` finds: the patches, the views they were drawn through, and the mean colour of what is lit. */
export interface SkyReturn {
  patches: Float64Array;
  seen: number[];
  middles: Vec3[];
  colour: Vec3;
}
/** Edge of the cells whose light becomes one patch (metres), near by and wide. */
const GLOW_CELL = [0.7, 5];

/**
 * Bounds in wide steps: what moves at the edge of the scene, as waves do, changes them seldom, and what is worked
 * out within them for one picture is the same number by number as for the next. The steps go by the largest side,
 * with `each` by every side of its own: closer about what is flat.
 */
export function steadyBounds({ min, max }: Bounds, each = false): Bounds {
  const sides = min.map((v, k) => Math.max(1e-3, max[k] - v));
  const steps = sides.map((side) => 2 ** Math.ceil(Math.log2(each ? side : Math.max(...sides))) / 8);
  return {
    min: min.map((v, k) => Math.floor(v / steps[k] - 0.1) * steps[k]) as Vec3,
    max: max.map((v, k) => Math.ceil(v / steps[k] + 0.1) * steps[k]) as Vec3,
  };
}

/**
 * The patches of what the sky shines on: every part of it sees through a coarse picture what it lights, a
 * floor through a window too. What lies close together and faces the same way becomes one patch. `same` are
 * the views they were drawn through the last time; for these the answer is null.
 */
export function skyPatches(
  glows: readonly SkyGlow[],
  camera: RenderView,
  bounds: Bounds,
  pass: CoarsePass,
  same: readonly number[] | null,
): SkyReturn | null {
  const seen: number[] = [];
  const views = GLOW_REACH.map((reach) => {
    const step = reach / 4;
    const middle = [0, 1, 2].map(
      (k) => Math.round((camera.eye[k] + camera.forward[k] * reach * 0.4) / step) * step,
    ) as Vec3;
    seen.push(...middle);
    return { reach, middle };
  });
  for (const g of glows) seen.push(...g.color);
  seen.push(...bounds.min, ...bounds.max);
  if (same && same.length === seen.length && same.every((v, i) => v === seen[i])) return null;
  const cells = new Map<string, Float64Array>();
  const given = [0, 0, 0];
  const back = [0, 0, 0];
  const ball = (q: readonly number[], v: { reach: number; middle: Vec3 }) =>
    Math.hypot(q[0] - v.middle[0], q[1] - v.middle[1], q[2] - v.middle[2]) < v.reach;
  views.forEach((v, far) => {
    const cell = GLOW_CELL[far];
    const texel = (2 * v.reach) / GLOW_VIEW;
    for (const g of glows) {
      if (!(Math.max(...g.color) > 0)) continue;
      const F = turned(g.toLight, -1);
      const depths = cornersOf(bounds).map((c) => c[0] * F[0] + c[1] * F[1] + c[2] * F[2]);
      const away = v.middle[0] * F[0] + v.middle[1] * F[1] + v.middle[2] * F[2];
      const view = orthoView(v.middle, F, upFor(F), {
        left: -v.reach,
        right: v.reach,
        bottom: -v.reach,
        top: v.reach,
        near: Math.min(...depths) - away - 1,
        far: Math.max(...depths) - away + 1,
      });
      const p = pass(view, GLOW_VIEW, GLOW_VIEW);
      const { right: R, up: U, eye: E } = view;
      for (let y = 0, i = 0; y < GLOW_VIEW; y++)
        for (let x = 0; x < GLOW_VIEW; x++, i++) {
          const k = p.key[i];
          if (!(k > 0)) continue;
          const z = view.far - (k * (view.far - view.near)) / 2;
          const a = (x + 0.5 - GLOW_VIEW / 2) * texel;
          const b = (GLOW_VIEW / 2 - y - 0.5) * texel;
          const q = [0, 1, 2].map((j) => E[j] + F[j] * z + R[j] * a + U[j] * b);
          if (!ball(q, v) || (far && ball(q, views[0]))) continue;
          const n = [p.normal[i * 3], p.normal[i * 3 + 1], p.normal[i * 3 + 2]];
          const m = [Math.abs(n[0]), Math.abs(n[1]), Math.abs(n[2])];
          const axis = m[0] > m[1] && m[0] > m[2] ? 0 : m[1] > m[2] ? 1 : 2;
          const side = axis * 2 + (n[axis] < 0 ? 1 : 0);
          const key = `${far}|${Math.floor(q[0] / cell)}|${Math.floor(q[1] / cell)}|${Math.floor(q[2] / cell)}|${side}`;
          let s = cells.get(key);
          if (!s) cells.set(key, (s = new Float64Array(12)));
          const w = (g.color[0] + g.color[1] + g.color[2]) / 3;
          s[0] += w * texel * texel;
          for (let j = 0; j < 3; j++) {
            s[1 + j] += q[j] * w * texel * texel;
            given[j] += g.color[j];
            back[j] += g.color[j] * Math.min(1, p.color[i * 3 + j]);
            s[4 + j] += n[j] * w;
            s[7 + j] += (Math.min(1, p.color[i * 3 + j]) * g.color[j] * texel * texel) / Math.PI;
          }
          s[10] += (q[0] ** 2 + q[1] ** 2 + q[2] ** 2) * w * texel * texel;
          s[11] += texel * texel;
        }
    }
  });
  const out: number[] = [];
  for (const s of cells.values()) {
    const l = Math.hypot(s[4], s[5], s[6]);
    if (!(l > 1e-9)) continue;
    const at = [s[1] / s[0], s[2] / s[0], s[3] / s[0]];
    const spread = Math.max(0, s[10] / s[0] - at[0] ** 2 - at[1] ** 2 - at[2] ** 2);
    out.push(...at, s[4] / l, s[5] / l, s[6] / l, s[7], s[8], s[9], spread + texelArea(s[11]));
  }
  const colour = given.map((g, j) => (g > 0 ? back[j] / g : 0)) as Vec3;
  return { patches: Float64Array.from(out), seen, middles: views.map((v) => v.middle), colour };
}

/** A part of a mesh that shines by itself: triangles of world positions and what they send out. */
export interface Shining {
  positions: ArrayLike<number>;
  indices: ArrayLike<number>;
  from: number;
  to: number;
  /** −1 when the triangles look the other way round (a mirrored thing). */
  turn: 1 | -1;
  radiance: Vec3;
}

/** Cells of a shining thing along its longest edge that become a patch, and how small they may be (metres). */
const SHINING_CELLS = 4;
const SHINING_LEAST = 0.15;
/** Most patches of shining things in a picture. */
const SHINING_MOST = 400;

/**
 * The patches of what shines by itself: screens, neon, embers, paper lamps. The triangles of a thing that lie
 * close together and look the same way become one.
 */
export function shiningPatches(things: readonly Shining[], eye: Readonly<Vec3>): Float64Array {
  const found: { seen: number; patch: number[] }[] = [];
  for (const t of things) {
    const { positions: P, indices: I } = t;
    const min = [Infinity, Infinity, Infinity];
    const max = [-Infinity, -Infinity, -Infinity];
    for (let i = t.from; i < t.to; i++)
      for (let k = 0; k < 3; k++) {
        const v = P[I[i] * 3 + k];
        if (v < min[k]) min[k] = v;
        if (v > max[k]) max[k] = v;
      }
    const cell = Math.max(SHINING_LEAST, max[0] - min[0], max[1] - min[1], max[2] - min[2]) / SHINING_CELLS;
    const cells = new Map<number, Float64Array>();
    for (let i = t.from; i + 2 < t.to; i += 3) {
      const [a, b, c] = [I[i] * 3, I[i + 1] * 3, I[i + 2] * 3];
      const u = [P[b] - P[a], P[b + 1] - P[a + 1], P[b + 2] - P[a + 2]];
      const v = [P[c] - P[a], P[c + 1] - P[a + 1], P[c + 2] - P[a + 2]];
      const h = t.turn / 2;
      const n = [
        (u[1] * v[2] - u[2] * v[1]) * h,
        (u[2] * v[0] - u[0] * v[2]) * h,
        (u[0] * v[1] - u[1] * v[0]) * h,
      ];
      const area = Math.hypot(n[0], n[1], n[2]);
      if (!(area > 0)) continue;
      const m = [Math.abs(n[0]), Math.abs(n[1]), Math.abs(n[2])];
      const axis = m[0] > m[1] && m[0] > m[2] ? 0 : m[1] > m[2] ? 1 : 2;
      let key = axis * 2 + (n[axis] < 0 ? 1 : 0);
      const q = [0, 1, 2].map((k) => (P[a + k] + P[b + k] + P[c + k]) / 3);
      for (let k = 0; k < 3; k++) key = key * 8 + Math.floor((q[k] - min[k]) / cell);
      let s = cells.get(key);
      if (!s) cells.set(key, (s = new Float64Array(8)));
      for (let k = 0; k < 3; k++) {
        s[k] += q[k] * area;
        s[3 + k] += n[k];
        // (the corners' mean square is that of the triangle for what follows)
        s[7] += ((P[a + k] ** 2 + P[b + k] ** 2 + P[c + k] ** 2) / 3) * area;
      }
      s[6] += area;
    }
    for (const s of cells.values()) {
      const l = Math.hypot(s[3], s[4], s[5]);
      if (!(l > 1e-9)) continue;
      const at = [s[0] / s[6], s[1] / s[6], s[2] / s[6]];
      const spread = Math.max(0, s[7] / s[6] - at[0] ** 2 - at[1] ** 2 - at[2] ** 2);
      const away = (at[0] - eye[0]) ** 2 + (at[1] - eye[1]) ** 2 + (at[2] - eye[2]) ** 2;
      found.push({
        seen: (Math.max(...t.radiance) * l) / (1 + away),
        patch: [...at, s[3] / l, s[4] / l, s[5] / l, ...t.radiance.map((v) => v * l), spread / 2],
      });
    }
  }
  if (found.length > SHINING_MOST) {
    found.sort((a, b) => b.seen - a.seen);
    found.length = SHINING_MOST;
  }
  return Float64Array.from(found.flatMap((f) => f.patch));
}

/** What keeps the light of a patch finite close to it, by the area its light came through. */
const texelArea = (area: number) => Math.min(1, area / 12) / Math.PI;

/** What a corner of the lattice counts for a face it stands `h` cells before. */
const before = (h: number): number => (h > 0.35 ? 1 : h < -0.35 ? 0.01 : 0.01 + (h + 0.35) * (0.99 / 0.7));

/** The square of the cube around a corner a direction goes through. */
function wayOf(x: number, y: number, z: number): number {
  const ax = x < 0 ? -x : x;
  const ay = y < 0 ? -y : y;
  const az = z < 0 ? -z : z;
  let side: number;
  let u: number;
  let v: number;
  if (ax >= ay && ax >= az) {
    side = x < 0 ? 1 : 0;
    u = y / ax;
    v = z / ax;
  } else if (ay >= az) {
    side = y < 0 ? 3 : 2;
    u = x / ay;
    v = z / ay;
  } else {
    side = z < 0 ? 5 : 4;
    u = x / az;
    v = y / az;
  }
  const i = Math.min(SQUARES - 1, ((u + 1) * 0.5 * SQUARES) | 0);
  const j = Math.min(SQUARES - 1, ((v + 1) * 0.5 * SQUARES) | 0);
  return (side * SQUARES + j) * SQUARES + i;
}

const WAY_DIRECTIONS = (() => {
  const out = new Float64Array(BOUNCE_WAYS * 3);
  for (let w = 0; w < BOUNCE_WAYS; w++) {
    const side = Math.floor(w / (SQUARES * SQUARES));
    const u = (((w % SQUARES) + 0.5) / SQUARES) * 2 - 1;
    const v = (((Math.floor(w / SQUARES) % SQUARES) + 0.5) / SQUARES) * 2 - 1;
    const s = side & 1 ? -1 : 1;
    const d = side < 2 ? [s, u, v] : side < 4 ? [u, s, v] : [u, v, s];
    const l = Math.hypot(d[0], d[1], d[2]);
    for (let k = 0; k < 3; k++) out[w * 3 + k] = d[k] / l;
  }
  return out;
})();

/**
 * The light of the patches at any place and for any face. `under`: a field whose light is added, the one of the sky,
 * which stays from picture to picture while lamps flicker and people walk.
 */
export class BounceField {
  /** Places worked out so far (for tests). */
  count = 0;
  private slots = new Int32Array(1 << 12).fill(-1);
  private keys = new Int32Array(4 << 11);
  /** Per place: for each colour the mean light and the sum of its directions. */
  private light = new Float32Array(12 << 11);
  /**
   * The cell met last at two neighbouring steps of the lattice: the light at its eight corners, number by
   * number.
   */
  private readonly cell = [
    { x: 0, y: 0, z: 0, step: -999, light: new Float64Array(96) },
    { x: 0, y: 0, z: 0, step: -999, light: new Float64Array(96) },
  ];
  private readonly sum = new Float64Array(12);
  /** How far each patch reaches around its middle. */
  private readonly wide: Float64Array;

  constructor(
    private readonly patches: Float64Array,
    private eye: Vec3,
    private readonly cells = BOUNCE_CELLS,
    private readonly walls: Walls | null = null,
    readonly colour: Readonly<Vec3> = [0, 0, 0],
    private readonly under: BounceField | null = null,
  ) {
    this.wide = new Float64Array(patches.length / PATCH);
    for (let p = 0; p < this.wide.length; p++) this.wide[p] = Math.sqrt(patches[p * PATCH + 9]);
  }

  /**
   * The field of a picture, by the one of the last picture when the same light comes back from the same places:
   * the lattice stands in the world, so what was worked out for one camera holds for the next.
   */
  static from(
    last: BounceField | undefined,
    patches: Float64Array,
    eye: Vec3,
    cells: number,
    walls: Walls | null,
    colour: Readonly<Vec3>,
  ): BounceField {
    if (
      !last ||
      last.walls !== walls ||
      last.cells !== cells ||
      last.count > KEPT_CORNERS ||
      last.patches.length !== patches.length ||
      last.colour.some((v, i) => v !== colour[i]) ||
      last.patches.some((v, i) => v !== patches[i])
    )
      return new BounceField(patches, eye, cells, walls, colour);
    last.eye = eye;
    return last;
  }

  /** Light arriving at (x, y, z) on a face with the unit normal n, as the radiance of an even surround. */
  at(x: number, y: number, z: number, nx: number, ny: number, nz: number, out: Float64Array): void {
    const E = this.eye;
    const d = Math.sqrt((x - E[0]) ** 2 + (y - E[1]) ** 2 + (z - E[2]) ** 2);
    const f = Math.log2(d > 0.05 ? d : 0.05);
    const step = Math.ceil(f);
    const S = this.sum;
    S.fill(0);
    const t = (f - step + FADE) / FADE;
    this.add(step, x, y, z, nx, ny, nz, t > 0 ? 1 - t : 1);
    if (t > 0) this.add(step + 1, x, y, z, nx, ny, nz, t);
    for (let c = 0; c < 3; c++) {
      const o = c * 4;
      const v = (0.25 * S[o] + 0.5 * (S[o + 1] * nx + S[o + 2] * ny + S[o + 3] * nz)) / Math.PI;
      out[c] = v > 0 ? v : 0;
    }
  }

  private add(
    step: number,
    x: number,
    y: number,
    z: number,
    nx: number,
    ny: number,
    nz: number,
    weight: number,
  ): void {
    const size = 2 ** step / this.cells;
    const gx = x / size;
    const gy = y / size;
    const gz = z / size;
    const ix = Math.floor(gx);
    const iy = Math.floor(gy);
    const iz = Math.floor(gz);
    const c = this.cell[step & 1];
    if (c.x !== ix || c.y !== iy || c.z !== iz || c.step !== step) {
      c.x = ix;
      c.y = iy;
      c.z = iz;
      c.step = step;
      for (let k = 0; k < 8; k++) {
        const o = this.place(ix + (k & 1), iy + ((k >> 1) & 1), iz + (k >> 2), step, size);
        for (let j = 0; j < 12; j++) c.light[j * 8 + k] = this.light[o + j];
      }
    }
    const fx = gx - ix;
    const fy = gy - iy;
    const fz = gz - iz;
    // how far the corners stand before the face, in cells: those behind it see something else
    const h = -(fx * nx + fy * ny + fz * nz);
    const w0 = (1 - fx) * (1 - fy) * (1 - fz) * before(h);
    const w1 = fx * (1 - fy) * (1 - fz) * before(h + nx);
    const w2 = (1 - fx) * fy * (1 - fz) * before(h + ny);
    const w3 = fx * fy * (1 - fz) * before(h + nx + ny);
    const w4 = (1 - fx) * (1 - fy) * fz * before(h + nz);
    const w5 = fx * (1 - fy) * fz * before(h + nx + nz);
    const w6 = (1 - fx) * fy * fz * before(h + ny + nz);
    const w7 = fx * fy * fz * before(h + nx + ny + nz);
    weight /= w0 + w1 + w2 + w3 + w4 + w5 + w6 + w7;
    const S = this.sum;
    const L = c.light;
    for (let j = 0, o = 0; j < 12; j++, o += 8)
      S[j] +=
        weight *
        (w0 * L[o] +
          w1 * L[o + 1] +
          w2 * L[o + 2] +
          w3 * L[o + 3] +
          w4 * L[o + 4] +
          w5 * L[o + 5] +
          w6 * L[o + 6] +
          w7 * L[o + 7]);
  }

  /** Where the light at a corner of the lattice is kept, worked out when it is not there yet. */
  private place(ix: number, iy: number, iz: number, step: number, size: number): number {
    let mask = this.slots.length - 1;
    let h = Math.imul(ix, 0x27d4eb2f) ^ Math.imul(iy, 0x165667b1) ^ Math.imul(iz, 0x3c6ef35f);
    h ^= Math.imul(step, 0x2c1b3c6d);
    h ^= h >>> 15;
    let s = h & mask;
    const K = this.keys;
    for (; this.slots[s] >= 0; s = (s + 1) & mask) {
      const o = this.slots[s] * 4;
      if (K[o] === ix && K[o + 1] === iy && K[o + 2] === iz && K[o + 3] === step) return this.slots[s] * 12;
    }
    const n = this.count++;
    if ((n + 1) * 2 > this.slots.length) {
      this.grow();
      mask = this.slots.length - 1;
      s = h & mask;
      while (this.slots[s] >= 0) s = (s + 1) & mask;
    }
    this.slots[s] = n;
    this.keys.set([ix, iy, iz, step], n * 4);
    const ways = this.walls?.ways(ix, iy, iz, step, this.cells, BOUNCE_WAYS) ?? null;
    this.gather(ix * size, iy * size, iz * size, size, n * 12, ways);
    if (this.under) {
      const o = this.under.place(ix, iy, iz, step, size);
      for (let j = 0; j < 12; j++) this.light[n * 12 + j] += this.under.light[o + j];
    }
    return n * 12;
  }

  private grow(): void {
    const keys = new Int32Array(this.keys.length * 2);
    keys.set(this.keys);
    this.keys = keys;
    const light = new Float32Array(this.light.length * 2);
    light.set(this.light);
    this.light = light;
    const slots = new Int32Array(this.slots.length * 2).fill(-1);
    const mask = slots.length - 1;
    for (const i of this.slots) {
      if (i < 0) continue;
      let h = Math.imul(keys[i * 4], 0x27d4eb2f) ^ Math.imul(keys[i * 4 + 1], 0x165667b1);
      h ^= Math.imul(keys[i * 4 + 2], 0x3c6ef35f) ^ Math.imul(keys[i * 4 + 3], 0x2c1b3c6d);
      h ^= h >>> 15;
      let s = h & mask;
      while (slots[s] >= 0) s = (s + 1) & mask;
      slots[s] = i;
    }
    this.slots = slots;
  }

  /** The light of all patches at a point. */
  private gather(x: number, y: number, z: number, size: number, to: number, ways: Float32Array | null): void {
    const P = this.patches;
    const soft = 0.5 * size * size;
    const S = new Float64Array(12);
    const { walls } = this;
    for (let o = 0; o < P.length; o += PATCH) {
      const dx = P[o] - x;
      const dy = P[o + 1] - y;
      const dz = P[o + 2] - z;
      // (from the patch to the point, along its normal; at the patch itself a little is left)
      const ahead = -(dx * P[o + 3] + dy * P[o + 4] + dz * P[o + 5]);
      if (!(ahead > 0)) continue;
      const d2 = dx * dx + dy * dy + dz * dz;
      const l = Math.sqrt(d2);
      const e = ahead / (l * (d2 + P[o + 9] + soft));
      const ux = dx / l;
      const uy = dy / l;
      const uz = dz / l;
      if (walls && ways) {
        const w = wayOf(ux, uy, uz);
        let far = ways[w];
        if (far < 0) {
          const W = WAY_DIRECTIONS;
          far = ways[w] = Math.fround(walls.way(x, y, z, W[w * 3], W[w * 3 + 1], W[w * 3 + 2]));
        }
        if (l - this.wide[o / PATCH] > far) continue;
      }
      for (let c = 0; c < 3; c++) {
        const v = e * P[o + 6 + c];
        const k = c * 4;
        S[k] += v;
        S[k + 1] += v * ux;
        S[k + 2] += v * uy;
        S[k + 3] += v * uz;
      }
    }
    if (walls && ways) {
      // what comes back more than once comes from all sides: the more, the more of them are walls
      let shut = 0;
      for (let w = 0; w < BOUNCE_WAYS; w++) {
        const W = WAY_DIRECTIONS;
        if (ways[w] < 0) ways[w] = Math.fround(walls.way(x, y, z, W[w * 3], W[w * 3 + 1], W[w * 3 + 2]));
        if (ways[w] < Infinity) shut++;
      }
      for (let c = 0; c < 3; c++) {
        const k = (Math.min(0.85, 0.25 + 0.75 * this.colour[c]) * shut) / BOUNCE_WAYS;
        S[c * 4] *= 1 / (1 - k);
      }
    }
    this.light.set(S, to);
  }
}
