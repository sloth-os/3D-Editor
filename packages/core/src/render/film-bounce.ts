import type { Vec3 } from '../math/types';
import type { FilmLamp } from './film-shadows';
import { lampReach } from './film-shadows';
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
 * Patches light through walls: only what is in front of a patch gets its light, but nothing between them
 * takes it away. One bounce is followed, and the further ones guessed from the colours.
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
const PATCH = 10;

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

  /** The patches, brighter by what the later bounces add in a scene of these colours. */
  done(): Float64Array {
    const mean = this.given > 0 ? this.bright / this.given : 0;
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
  return out.done();
}

/** The light of the patches at any place and for any face. */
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

  constructor(
    private readonly patches: Float64Array,
    private readonly eye: Vec3,
    private readonly cells = BOUNCE_CELLS,
  ) {}

  /** Light arriving at (x, y, z) on a face with the unit normal n, as the radiance of an even surround. */
  at(x: number, y: number, z: number, nx: number, ny: number, nz: number, out: Float64Array): void {
    const E = this.eye;
    const d = Math.sqrt((x - E[0]) ** 2 + (y - E[1]) ** 2 + (z - E[2]) ** 2);
    const f = Math.log2(d > 0.05 ? d : 0.05);
    const step = Math.ceil(f);
    const S = this.sum;
    S.fill(0);
    const t = (f - step + FADE) / FADE;
    this.add(step, x, y, z, t > 0 ? 1 - t : 1);
    if (t > 0) this.add(step + 1, x, y, z, t);
    for (let c = 0; c < 3; c++) {
      const o = c * 4;
      const v = (0.25 * S[o] + 0.5 * (S[o + 1] * nx + S[o + 2] * ny + S[o + 3] * nz)) / Math.PI;
      out[c] = v > 0 ? v : 0;
    }
  }

  private add(step: number, x: number, y: number, z: number, weight: number): void {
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
    const a = weight * (1 - fz);
    const b = weight * fz;
    const w0 = (1 - fx) * (1 - fy) * a;
    const w1 = fx * (1 - fy) * a;
    const w2 = (1 - fx) * fy * a;
    const w3 = fx * fy * a;
    const w4 = (1 - fx) * (1 - fy) * b;
    const w5 = fx * (1 - fy) * b;
    const w6 = (1 - fx) * fy * b;
    const w7 = fx * fy * b;
    const S = this.sum;
    const L = c.light;
    for (let j = 0, o = 0; j < 12; j++, o += 8)
      S[j] +=
        w0 * L[o] +
        w1 * L[o + 1] +
        w2 * L[o + 2] +
        w3 * L[o + 3] +
        w4 * L[o + 4] +
        w5 * L[o + 5] +
        w6 * L[o + 6] +
        w7 * L[o + 7];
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
    this.gather(ix * size, iy * size, iz * size, size, n * 12);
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
  private gather(x: number, y: number, z: number, size: number, to: number): void {
    const P = this.patches;
    const soft = 0.5 * size * size;
    const S = new Float64Array(12);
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
      for (let c = 0; c < 3; c++) {
        const v = e * P[o + 6 + c];
        const k = c * 4;
        S[k] += v;
        S[k + 1] += v * ux;
        S[k + 2] += v * uy;
        S[k + 3] += v * uz;
      }
    }
    this.light.set(S, to);
  }
}
