import { mistShare } from './film-air';
import { evalSkyIrradiance } from './sky';
import { environmentIrradiance } from './env-light';
import { patternAt } from './light-pattern';
import { shadowVisibility } from './shadows';
import { pooledFloat32 } from './buffers';
import {
  LIGHT_AREA,
  LIGHT_SPOT,
  LIGHT_STRIDE,
  LIGHT_SUN,
  type Rasterizer,
  type SeeThroughLayer,
} from './raster';
import { NOISE_TILE, noiseTiles } from '../fx/noise';
import { placeSprites } from '../fx/weather';
import type { SpriteBatch, SpriteShape } from '../fx/types';
import { emittersOf, storedEmitterSettings } from '../fx/tracks';
import type { EvaluatedScene } from '../eval/evaluate';
import type { SceneDoc } from '../doc/scene-doc';

/*
 * The soft particles of effects (SpriteBatch) in the rasterizer's picture: smoke, fire, sparks, rain.
 *
 * They are drawn after the solid surfaces, from the back to the front, and take turns with the
 * see-through triangles by distance (Rasterizer.flushTransparent asks for all that lies behind a
 * triangle before it draws it). A sprite is painted once per output pixel, into a layer of its own
 * (premultiplied, scene-linear), and that layer is laid over the pixel's samples in the end, so
 * supersampling costs sprites nothing. Pixels in which the surfaces' distance jumps (the outline of
 * something) are the exception: there each sample has a layer of its own, against its own distance, so
 * that smoke behind a figure leaves no fringe around it.
 *
 * Within one turn the nearest sprite is painted first and the others under it: where the layer has
 * become solid nothing more needs painting, and thick smoke costs little more than thin.
 *
 * What a sprite looks like is computed, not looked up in pictures: puffs of smoke are balls whose edge
 * and relief come from two noise tiles that drift through each other as the puff ages, lit by one
 * evaluation of the scene's lights per puff (a constant and a direction, so one side is bright); the
 * tongues of a fire add up their heat first, and the sum is coloured by the fire's colours of heat, so a
 * fire is one burning body and not a heap of discs.
 *
 * Sprites write no depth, cast no shadows and are not seen by ambient occlusion, the passes, the
 * reflection probe and the path tracer.
 */

const INV_PI = 1 / Math.PI;
/** A distance (share of it) within which the samples of a pixel count as one surface. */
const FLAT_SHARE = 0.05;
/** Least half width of a drawn line or dot in pixels: finer ones are drawn this wide, but fainter. */
const MIN_RADIUS = 0.75;
/** Sprites larger than this many pixels are drawn at most this large (the camera is inside them). */
const MAX_RADIUS = 6000;
/** How far the middle of a tongue of fire is from its root (share of half its length). */
const ROOT = 0.72;
/** Radii (pixels) from which puffs are worked out at every second and every fourth pixel. */
const COARSE = 36;
const COARSER = 150;
/** Opacity from which what lies behind the layer is not seen any more. */
const SOLID = 0.99;
/**
 * Sprites are drawn from this near on (m), also where the view's near plane is farther away: that may
 * have been moved up to the solid surfaces, and smoke and rain are in front of them.
 */
const NEAR = 0.05;
const TILE_MASK = NOISE_TILE - 1;

/** How the sprites of a batch are drawn. */
interface Prepared {
  batch: SpriteBatch;
  positions: Float32Array;
  /** Opacity factor per sprite of the placement (weather fades at the edge of its box), or null. */
  fade: Float32Array | null;
}

const isFlame = (s: SpriteShape) => s === 'FLAME';

/** The batches seen in a final render (those of hidden objects are never made). */
export function visibleSprites(scene: Pick<EvaluatedScene, 'sprites' | 'byId'>): SpriteBatch[] {
  return scene.sprites.filter((b) => scene.byId.get(b.ownerId)?.renderVisible !== false);
}

/** Bytes of the buffers a render keeps for sprites (render/buffers.ts), at most. */
export function spriteBufferBytes(doc: SceneDoc, width: number, height: number): number {
  let bytes = 0;
  for (const o of doc.listObjects())
    for (const p of emittersOf(o)) {
      if (p.show_render === false || o.hide_render) continue;
      const n = width * height * 4;
      // the layer (rgba), the distances behind it and about as much for outlines; the heat of fires
      bytes = Math.max(bytes, storedEmitterSettings(p).settings.shape === 'FLAME' ? n * 7 : n * 6);
    }
  return bytes;
}

/**
 * Where a film camera's render keeps the particles before the scene instead of laying them over its samples
 * (film-blur.ts blurs both by their own distances): premultiplied colour and cover per pixel, and their
 * mean 1 / distance as a weighted sum and its weights.
 */
export interface AirLayer {
  film: Float32Array;
  near: Float32Array;
  weight: Float32Array;
}

export class SpritePainter implements SeeThroughLayer {
  private readonly w: number;
  private readonly h: number;
  private readonly k: number;
  /** The painted layer: rgb premultiplied, and how much it covers. */
  private readonly over: Float32Array;
  /**
   * Distance of the surface behind each pixel: 0 not looked up yet; where the samples differ, −1 − the
   * number of the pixel in `split`.
   */
  private readonly behind: Float32Array;
  /** Layers (rgba) of the single samples of the pixels at outlines, k × k each. */
  private split = new Float32Array(0);
  private splits = 0;
  /** Whether sprites are painted under what the layer holds (nearest first) instead of over it. */
  private under = false;
  /** Heat of the fire being drawn (FLAME). */
  private heat: Float32Array | null = null;
  /** Distance of the fire being coloured, which is painted without one. */
  private fireZ = 1;
  /** Part of the layer painted since it was last laid over the samples. */
  private x0 = Infinity;
  private y0 = Infinity;
  private x1 = -1;
  private y1 = -1;
  /** Least distance of a sprite: NEAR, or the near plane where that is nearer. */
  private readonly near: number;
  private readonly parts: Prepared[] = [];
  /** Per sprite in the picture: batch, index in it, distance; sorted from the back to the front. */
  private readonly partOf: Uint32Array;
  private readonly indexOf: Uint32Array;
  private readonly zOf: Float64Array;
  private readonly order: Uint32Array;
  private next = 0;
  private readonly count: number;
  /** One row of a sprite: opacity and colour (not premultiplied), by column. */
  private readonly ra: Float32Array;
  private readonly rr: Float32Array;
  private readonly rg: Float32Array;
  private readonly rb: Float32Array;
  private readonly rz: Float32Array;
  private readonly rowBefore: Float32Array;
  /** Two rows of points of a puff: opacity and colour each. */
  private readonly gridA: Float32Array;
  private readonly gridB: Float32Array;
  /** The world's light: a constant and its change along x, y and z (rgb each). */
  private readonly ambient = new Float64Array(12);
  /** Light at a sprite: a constant and its change along the picture's right, up and towards the eye. */
  private readonly light = new Float64Array(12);
  private readonly through = new Float64Array(3);

  constructor(
    private readonly r: Rasterizer,
    batches: readonly SpriteBatch[],
    private readonly air: AirLayer | null = null,
  ) {
    const k = (this.k = Math.max(1, r.shadingBlock | 0));
    this.w = Math.floor(r.width / k);
    this.h = Math.floor(r.height / k);
    const n = this.w * this.h;
    const view = r.view;
    this.near = view.ortho ? view.near : Math.min(view.near, NEAR);
    let total = 0;
    for (const batch of batches) {
      if (!(batch.count > 0)) continue;
      const placed = placeSprites(batch, view);
      this.parts.push({ batch, positions: placed.positions, fade: placed.fade });
      total += batch.count;
    }
    this.partOf = new Uint32Array(total);
    this.indexOf = new Uint32Array(total);
    this.zOf = new Float64Array(total);
    let m = 0;
    const [ex, ey, ez] = view.eye;
    const [fx, fy, fz] = view.forward;
    this.parts.forEach(({ batch, positions, fade }, part) => {
      // the tongues of a fire are drawn as one, where the fire is
      if (isFlame(batch.shape)) {
        const z = this.middle(batch, positions);
        if (!(z > 0)) return;
        this.partOf[m] = part;
        this.indexOf[m] = 0;
        this.zOf[m++] = z;
        return;
      }
      for (let i = 0; i < batch.count; i++) {
        if (!(batch.colors[i * 4 + 3] > 0) || !(batch.sizes[i] > 0) || (fade && !(fade[i] > 0))) continue;
        const z =
          (positions[i * 3] - ex) * fx + (positions[i * 3 + 1] - ey) * fy + (positions[i * 3 + 2] - ez) * fz;
        if (!(z > this.near) || !(z < Infinity)) continue;
        this.partOf[m] = part;
        this.indexOf[m] = i;
        this.zOf[m++] = z;
      }
    });
    this.count = m;
    this.order = farthestFirst(this.zOf, m);
    this.over = m ? pooledFloat32('sprites:over', n * 4) : new Float32Array(0);
    this.behind = m ? pooledFloat32('sprites:behind', n) : new Float32Array(0);
    const row = this.w + 2;
    this.ra = new Float32Array(row);
    this.rr = new Float32Array(row);
    this.rg = new Float32Array(row);
    this.rb = new Float32Array(row);
    this.rz = new Float32Array(row);
    this.rowBefore = new Float32Array(row);
    this.gridA = new Float32Array(row * 4);
    this.gridB = new Float32Array(row * 4);
    if (m) this.lookAtWorld();
  }

  // ---------------------------------------------------------------- order

  /** Draws every sprite farther than `z` and lays the layer over the samples of a part of the picture. */
  upTo(z: number, x0: number, y0: number, x1: number, y1: number): void {
    this.drawFartherThan(z);
    const k = this.k;
    this.settle(Math.floor(x0 / k), Math.floor(y0 / k), Math.floor(x1 / k), Math.floor(y1 / k));
  }

  finish(): void {
    this.drawFartherThan(-Infinity);
    if (this.air) this.keep(this.air);
    else this.settle(0, 0, this.w - 1, this.h - 1);
  }

  private drawFartherThan(z: number): void {
    const from = this.next;
    while (this.next < this.count && this.zOf[this.order[this.next]] > z) this.next++;
    // on an empty layer the nearest goes first; one that still holds what lies farther is painted over
    this.under = this.x1 < this.x0;
    for (let i = from; i < this.next; i++) {
      const s = this.order[this.under ? this.next - 1 - (i - from) : i];
      this.draw(this.parts[this.partOf[s]], this.indexOf[s], this.zOf[s]);
    }
  }

  /** Distance at which a fire is drawn: the mean of its tongues'. */
  private middle(batch: SpriteBatch, positions: Float32Array): number {
    const { eye, forward } = this.r.view;
    const { near } = this;
    let sum = 0;
    let n = 0;
    for (let i = 0; i < batch.count; i++) {
      const z =
        (positions[i * 3] - eye[0]) * forward[0] +
        (positions[i * 3 + 1] - eye[1]) * forward[1] +
        (positions[i * 3 + 2] - eye[2]) * forward[2];
      if (!(z > near)) continue;
      sum += z;
      n++;
    }
    return n ? sum / n : -1;
  }

  // ---------------------------------------------------------------- layer

  /** Distance of the surface a pixel shows, below 0 where its samples show several (see `behind`). */
  private look(p: number): number {
    const { r, k, w } = this;
    const depth = r.depth;
    const x = p % w;
    const y = (p - x) / w;
    let near = -Infinity;
    let far = Infinity;
    let s0 = y * k * r.width + x * k;
    for (let sy = 0; sy < k; sy++, s0 += r.width)
      for (let s = s0; s < s0 + k; s++) {
        const key = depth[s];
        if (key > near) near = key;
        if (key < far) far = key;
      }
    const z0 = this.distance(near);
    const z1 = this.distance(far);
    const z = z0 === z1 || z1 - z0 <= FLAT_SHARE * z0 ? (z0 === z1 ? z0 : (z0 + z1) / 2) : this.splitPixel();
    this.behind[p] = z;
    return z;
  }

  /** Makes room for the samples of a pixel at an outline; what `behind` says of it. */
  private splitPixel(): number {
    const size = this.k * this.k * 4;
    if ((this.splits + 1) * size > this.split.length) {
      const more = new Float32Array(Math.max(4096 * size, this.split.length * 2));
      more.set(this.split);
      this.split = more;
    }
    return -1 - this.splits++;
  }

  /** Distance from the camera plane of a depth key (1/w, or 1 − z_ndc without perspective). */
  private distance(key: number): number {
    const v = this.r.view;
    if (!(key > 0)) return Infinity;
    return v.ortho ? ((1 - key) * (v.far - v.near) + v.far + v.near) / 2 : 1 / key;
  }

  private touch(x0: number, y0: number, x1: number, y1: number): void {
    if (x0 < this.x0) this.x0 = x0;
    if (y0 < this.y0) this.y0 = y0;
    if (x1 > this.x1) this.x1 = x1;
    if (y1 > this.y1) this.y1 = y1;
  }

  /** Moves the painted layer into `air` (a pixel at an outline: the mean of its samples). */
  private keep(air: AirLayer): void {
    const { over, w, k, behind, split } = this;
    const share = 1 / (k * k);
    for (let y = this.y0; y <= this.y1; y++)
      for (let x = this.x0, p = y * w + x, o = p * 4; x <= this.x1; x++, p++, o += 4) {
        if (behind[p] < 0) {
          const q = (-1 - behind[p]) * k * k * 4;
          for (let c = 0; c < 4; c++) {
            let sum = 0;
            for (let s = 0; s < k * k; s++) sum += split[q + s * 4 + c];
            air.film[o + c] = sum * share;
          }
        } else for (let c = 0; c < 4; c++) air.film[o + c] = over[o + c];
      }
  }

  /** Notes that light and cover of strength `a` at distance `z` went into pixel p of the air layer. */
  private note(p: number, z: number, a: number, over: number): void {
    const { near, weight } = this.air!;
    near[p] = near[p] * over + a / (z > 0 ? z : this.fireZ);
    weight[p] = weight[p] * over + a;
  }

  /** Lays the painted layer over the samples of a part of the picture and clears it there. */
  private settle(x0: number, y0: number, x1: number, y1: number): void {
    const { over, w, k, r, behind, split } = this;
    const color = r.color;
    const cov = r.cov;
    x0 = Math.max(x0, this.x0);
    y0 = Math.max(y0, this.y0);
    x1 = Math.min(x1, this.x1);
    y1 = Math.min(y1, this.y1);
    const weight = this.air?.weight;
    const near = this.air?.near;
    for (let y = y0; y <= y1; y++)
      for (let x = x0; x <= x1; x++) {
        const p = y * w + x;
        if (weight && near) weight[p] = near[p] = 0;
        if (behind[p] < 0) {
          let q = (-1 - behind[p]) * k * k * 4;
          let s1 = y * k * r.width + x * k;
          for (let sy = 0; sy < k; sy++, s1 += r.width)
            for (let s = s1; s < s1 + k; s++, q += 4) {
              const t = 1 - split[q + 3];
              const c = s * 3;
              color[c] = color[c] * t + split[q];
              color[c + 1] = color[c + 1] * t + split[q + 1];
              color[c + 2] = color[c + 2] * t + split[q + 2];
              cov[s] = cov[s] * t + split[q + 3];
              split[q] = split[q + 1] = split[q + 2] = split[q + 3] = 0;
            }
          continue;
        }
        const o = p * 4;
        const cr = over[o];
        const cg = over[o + 1];
        const cb = over[o + 2];
        const a = over[o + 3];
        if (a === 0 && cr === 0 && cg === 0 && cb === 0) continue;
        over[o] = over[o + 1] = over[o + 2] = over[o + 3] = 0;
        const t = 1 - a;
        let s0 = y * k * r.width + x * k;
        for (let sy = 0; sy < k; sy++, s0 += r.width)
          for (let s = s0; s < s0 + k; s++) {
            const c = s * 3;
            color[c] = color[c] * t + cr;
            color[c + 1] = color[c + 1] * t + cg;
            color[c + 2] = color[c + 2] * t + cb;
            cov[s] = cov[s] * t + a;
          }
      }
  }

  /**
   * Paints a row of a sprite (`ra`…`rb`, columns xa…xb) that is `z` away (`flat`: `rz`) into the layer.
   * It covers what is behind it by `cover` times its opacity (0: it only adds light) and fades over
   * 1 / `inv` metres in front of a surface; `slack`: how far behind the surface it still shows.
   */
  private paint(
    y: number,
    xa: number,
    xb: number,
    z: number,
    inv: number,
    cover: number,
    slack: number,
    flat: boolean,
  ): void {
    const { over, behind, ra, rr, rg, rb, rz, under } = this;
    let p = y * this.w + xa;
    for (let x = xa; x <= xb; x++, p++) {
      let a = ra[x];
      if (!(a > 0.0015)) continue;
      const o = p * 4;
      const covered = over[o + 3];
      if (under && covered > SOLID) continue;
      let s = behind[p];
      if (s === 0) s = this.look(p);
      if (flat) z = rz[x];
      if (s < 0) {
        this.paintSamples(-1 - s, x, y, z, inv, cover, slack, a, rr[x], rg[x], rb[x]);
        if (this.air) this.note(p, z, a, 1);
        continue;
      }
      const d = (s - z + slack) * inv;
      if (d < 1) {
        if (!(d > 0)) continue;
        a *= d < 0.5 ? 2 * d * d : 1 - 2 * (1 - d) * (1 - d);
      }
      const c = a * cover;
      if (under) {
        a *= 1 - covered;
        if (this.air) this.note(p, z, a, 1);
        over[o] += rr[x] * a;
        over[o + 1] += rg[x] * a;
        over[o + 2] += rb[x] * a;
        over[o + 3] = covered + c * (1 - covered);
        continue;
      }
      const t = 1 - c;
      if (this.air) this.note(p, z, a, t);
      over[o] = over[o] * t + rr[x] * a;
      over[o + 1] = over[o + 1] * t + rg[x] * a;
      over[o + 2] = over[o + 2] * t + rb[x] * a;
      over[o + 3] = covered * t + c;
    }
  }

  /** Paints pixel `n` of those at outlines: each sample against its own distance. */
  private paintSamples(
    n: number,
    x: number,
    y: number,
    z: number,
    inv: number,
    cover: number,
    slack: number,
    a: number,
    cr: number,
    cg: number,
    cb: number,
  ): void {
    const { k, r, split, under } = this;
    const { depth } = r;
    let s0 = y * k * r.width + x * k;
    let q = n * k * k * 4;
    for (let sy = 0; sy < k; sy++, s0 += r.width)
      for (let s = s0; s < s0 + k; s++, q += 4) {
        const d = (this.distance(depth[s]) - z + slack) * inv;
        if (!(d > 0)) continue;
        const f = d >= 1 ? a : a * (d < 0.5 ? 2 * d * d : 1 - 2 * (1 - d) * (1 - d));
        const c = f * cover;
        // under what is there: only what it lets through; over it: it lets less through
        const mine = under ? f * (1 - split[q + 3]) : f;
        const t = under ? 1 : 1 - c;
        split[q] = split[q] * t + cr * mine;
        split[q + 1] = split[q + 1] * t + cg * mine;
        split[q + 2] = split[q + 2] * t + cb * mine;
        split[q + 3] = split[q + 3] * t + mine * cover;
      }
  }

  /** Whether the layer is solid all over a part of the picture (looked at in a few places). */
  private hidden(x0: number, y0: number, x1: number, y1: number): boolean {
    if (!this.under) return false;
    for (let j = 0; j <= 4; j++)
      for (let i = 0; i <= 4; i++) {
        const x = x0 + Math.round(((x1 - x0) * i) / 4);
        const y = y0 + Math.round(((y1 - y0) * j) / 4);
        const p = y * this.w + x;
        if (!(this.over[p * 4 + 3] > SOLID) && !(this.behind[p] < 0)) return false;
      }
    return this.over[(y0 * this.w + x0) * 4 + 3] > SOLID;
  }

  // ---------------------------------------------------------------- light

  private lookAtWorld(): void {
    const { r } = this;
    fitWorldLight((x, y, z, c) => {
      if (r.sky) {
        evalSkyIrradiance(r.sky.sh, x, y, z, c);
        for (let i = 0; i < 3; i++) c[i] *= r.sky.scale;
      } else if (r.env) environmentIrradiance(r.env, x, y, z, c);
      else for (let i = 0; i < 3; i++) c[i] = r.ambient[i];
    }, this.ambient);
  }

  /**
   * The light that reaches a ball of radius `size` at (x, y, z), into `light`: what a white one gives
   * back towards each side, as a constant and its change along right, up and towards the eye.
   */
  private lightAt(x: number, y: number, z: number, size: number): void {
    const { r, light: out, ambient } = this;
    const L = r.lights;
    const v = r.view;
    let ar = ambient[0];
    let ag = ambient[1];
    let ab = ambient[2];
    // change along world x, y, z per channel
    let xr = ambient[3];
    let xg = ambient[4];
    let xb = ambient[5];
    let yr = ambient[6];
    let yg = ambient[7];
    let yb = ambient[8];
    let zr = ambient[9];
    let zg = ambient[10];
    let zb = ambient[11];
    for (let i = 0; i < r.lightCount; i++) {
      const o = i * LIGHT_STRIDE;
      let lx: number;
      let ly: number;
      let lz: number;
      let e = 1;
      if (L[o] === LIGHT_SUN) {
        lx = -L[o + 4];
        ly = -L[o + 5];
        lz = -L[o + 6];
      } else {
        lx = L[o + 1] - x;
        ly = L[o + 2] - y;
        lz = L[o + 3] - z;
        const d2 = lx * lx + ly * ly + lz * lz;
        const inv = 1 / (Math.sqrt(d2) || 1);
        lx *= inv;
        ly *= inv;
        lz *= inv;
        // a puff around a lamp is lit by it as by one at its edge
        e = 1 / (d2 + L[o + 12] + size * size);
        const c = -(lx * L[o + 4] + ly * L[o + 5] + lz * L[o + 6]);
        if (L[o] === LIGHT_SPOT) {
          const t = (c - L[o + 10]) / (L[o + 11] || 1e-6);
          e *= t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t);
        } else if (L[o] === LIGHT_AREA) e *= c > 0 ? c : 0;
      }
      if (!(e > 0)) continue;
      const map = r.shadowMaps?.[i];
      if (map) e *= shadowVisibility(map, x, y, z, lx, ly, lz, lx, ly, lz, 0, 0);
      e *= 0.5 * INV_PI;
      let er = L[o + 7] * e;
      let eg = L[o + 8] * e;
      let eb = L[o + 9] * e;
      const pattern = r.patterns?.[i];
      if (pattern) {
        // (a puff as large as the pattern's pieces shows none of them)
        patternAt(pattern, x, y, z, size, this.through);
        er *= this.through[0];
        eg *= this.through[1];
        eb *= this.through[2];
      }
      ar += er;
      ag += eg;
      ab += eb;
      xr += er * lx;
      xg += eg * lx;
      xb += eb * lx;
      yr += er * ly;
      yg += eg * ly;
      yb += eb * ly;
      zr += er * lz;
      zg += eg * lz;
      zb += eb * lz;
    }
    out[0] = ar;
    out[1] = ag;
    out[2] = ab;
    const axis = (o: number, x: number, y: number, z: number) => {
      out[o] = xr * x + yr * y + zr * z;
      out[o + 1] = xg * x + yg * y + zg * z;
      out[o + 2] = xb * x + yb * y + zb * z;
    };
    axis(3, v.right[0], v.right[1], v.right[2]);
    axis(6, v.up[0], v.up[1], v.up[2]);
    axis(9, -v.forward[0], -v.forward[1], -v.forward[2]);
  }

  /**
   * The colour of sprite `i` in `light` (constant and direction): its own light, the scene's, and the
   * haze in front of it.
   */
  private shade(batch: SpriteBatch, i: number, x: number, y: number, zw: number, z: number): void {
    const { light, r } = this;
    const { colors, lit, emission } = batch;
    const own = emission > 0 ? emission : 1 - lit;
    if (lit > 0) this.lightAt(x, y, zw, batch.sizes[i]);
    else light.fill(0);
    let clear = 1;
    if (r.mistDensity > 0) {
      const q = r.mistDensity * z * (r.mistGround ? mistShare(r.mistGround, r.view.eye[2], zw) : 1);
      clear = Math.exp(-q * q);
    }
    for (let c = 0; c < 3; c++) {
      const albedo = colors[i * 4 + c];
      light[c] = albedo * (own + lit * light[c]) * clear;
      if (batch.blend !== 'ADD') light[c] += (1 - clear) * r.mistColor[c];
      const slope = albedo * lit * clear;
      light[3 + c] *= slope;
      light[6 + c] *= slope;
      light[9 + c] *= slope;
    }
  }

  // ---------------------------------------------------------------- shapes

  private draw({ batch, positions, fade }: Prepared, i: number, z: number): void {
    if (isFlame(batch.shape)) {
      this.fire(batch, positions, fade, z);
      return;
    }
    const x = positions[i * 3];
    const y = positions[i * 3 + 1];
    const zw = positions[i * 3 + 2];
    const v = this.r.view;
    const VP = v.viewProj;
    const cw = v.ortho ? 1 : VP[3] * x + VP[7] * y + VP[11] * zw + VP[15];
    const sx = ((VP[0] * x + VP[4] * y + VP[8] * zw + VP[12]) / cw) * 0.5 * this.w + 0.5 * this.w;
    const sy = 0.5 * this.h - ((VP[1] * x + VP[5] * y + VP[9] * zw + VP[13]) / cw) * 0.5 * this.h;
    // pixels per metre at its distance
    const scale = (v.proj[5] * 0.5 * this.h) / (v.ortho ? 1 : z);
    const size = batch.sizes[i];
    let radius = size * scale;
    if (!(radius < MAX_RADIUS)) return;
    let alpha = batch.colors[i * 4 + 3] * (fade ? fade[i] : 1);
    if (batch.normals) {
      this.lying(batch, i, x, y, zw, z, size, alpha);
      return;
    }
    const stretched = batch.shape === 'SPARK' || batch.shape === 'STREAK' || batch.shape === 'DROP';
    // what comes very close to the lens goes soft and vanishes instead of filling the picture
    if (!v.ortho && !stretched) {
      const near = z / (size * 1.5 + this.near);
      if (near < 1) return;
      if (near < 2) alpha *= near - 1;
    }
    if (radius < MIN_RADIUS && !stretched) {
      alpha *= (radius * radius) / (MIN_RADIUS * MIN_RADIUS);
      radius = MIN_RADIUS;
    }
    if (!(alpha > 0.0015)) return;
    if (stretched) this.line(batch, i, x, y, zw, z, sx, sy, scale, radius, alpha);
    else {
      if (sx + radius < 0 || sy + radius < 0 || sx - radius > this.w || sy - radius > this.h) return;
      this.shade(batch, i, x, y, zw, z);
      if (batch.shape === 'SMOKE' || batch.shape === 'MIST') this.puff(batch, i, z, sx, sy, radius, alpha);
      else this.figure(batch, i, z, sx, sy, radius, alpha);
    }
  }

  private inverseSoftness(batch: SpriteBatch): number {
    return 1 / Math.max(1e-4, batch.softness);
  }

  /** A puff of SMOKE or a wisp of MIST. */
  private puff(
    batch: SpriteBatch,
    i: number,
    z: number,
    cx: number,
    cy: number,
    radius: number,
    alpha: number,
  ): void {
    const { ra, rr, rg, rb, rowBefore, light, over, under } = this;
    const smoke = batch.shape === 'SMOKE';
    const { lumps, wisps } = noiseTiles();
    const first = smoke ? lumps : wisps;
    const seed = batch.seeds ? batch.seeds[i] : 0.5;
    const age = batch.ages ? batch.ages[i] : 0.5;
    const ragged = batch.ragged ?? 0.5;
    const turn = batch.angles ? batch.angles[i] : 0;
    const inv = 1 / radius;
    // the noise turns with the puff; its two tiles drift apart as it ages
    const cos = Math.cos(turn) * inv;
    const sin = Math.sin(turn) * inv;
    const f1 = smoke ? 62 : 44;
    const f2 = smoke ? 40 : 90;
    const au = seed * 977 + age * 9;
    const av = seed * 3511 - age * 31;
    const bu = seed * 5303 - age * 17;
    const bv = seed * 1759 - age * 12;
    const weight = smoke ? 0.62 : 0.55;
    // edge: from a soft falloff to a crisp torn outline
    const depth = (smoke ? 1.5 : 0.75) * ragged;
    const fray = (smoke ? 0.12 + 0.5 * age * age : 1.1 * age * age) * depth;
    const edge = smoke ? 0.85 - 0.3 * ragged : 1;
    const relief = smoke ? 0.045 * (0.4 + ragged) * radius : 0;
    const invEdge = 1 / edge;
    const invSoft = this.inverseSoftness(batch);
    const cover = batch.blend === 'ADD' ? 0 : 1;
    const heat = batch.heats && batch.ramp ? batch.heats[i] : 0;
    const x0 = Math.max(0, Math.ceil(cx - radius - 0.5));
    const x1 = Math.min(this.w - 1, Math.floor(cx + radius - 0.5));
    const y0 = Math.max(0, Math.ceil(cy - radius - 0.5));
    const y1 = Math.min(this.h - 1, Math.floor(cy + radius - 0.5));
    if (x1 < x0 || y1 < y0) return;
    if (this.hidden(x0, y0, x1, y1)) return;
    this.touch(x0, y0, x1, y1);
    // smoke is smooth: a large puff is worked out at every second or fourth pixel, and between them
    const step = radius >= COARSER ? 4 : radius >= COARSE ? 2 : 1;
    const columns = Math.ceil((x1 - x0) / step) + 1;
    const slope = relief / step;
    for (let q = 0; q < columns; q++) rowBefore[q] = -1;
    const [lr, lg, lb, rRight, gRight, bRight, rUp, gUp, bUp, rEye, gEye, bEye] = light;
    const last = Math.ceil((y1 - y0) / step);
    let above = this.gridA;
    let grid = this.gridB;
    for (let j = 0; j <= last; j++) {
      const y = y0 + j * step;
      const dy = y + 0.5 - cy;
      const Y = dy * inv;
      let before = -1;
      for (let q = 0, g = 0; q < columns; q++, g += 4) {
        const dx = x0 + q * step + 0.5 - cx;
        const X = dx * inv;
        const r2 = X * X + Y * Y;
        if (r2 > 1.3) {
          grid[g] = 0;
          grid[g + 1] = lr;
          grid[g + 2] = lg;
          grid[g + 3] = lb;
          before = -1;
          rowBefore[q] = -1;
          continue;
        }
        if (under && y <= y1 && x0 + q * step <= x1 && over[(y * this.w + x0 + q * step) * 4 + 3] > SOLID) {
          // nothing of it is seen here: it only has to go on smoothly to where something is
          grid[g] = (r2 < 0.5 ? 1 : r2 < 1 ? 2 - 2 * r2 : 0) * alpha;
          grid[g + 1] = lr;
          grid[g + 2] = lg;
          grid[g + 3] = lb;
          before = -1;
          rowBefore[q] = -1;
          continue;
        }
        const u = dx * cos + dy * sin;
        const v = dy * cos - dx * sin;
        // both tiles, between their four nearest values
        let tu = u * f1 + au;
        let tv = v * f1 + av;
        let iu = Math.floor(tu);
        let iv = Math.floor(tv);
        tu -= iu;
        tv -= iv;
        iu &= TILE_MASK;
        let row = (iv & TILE_MASK) * NOISE_TILE;
        let row2 = ((iv + 1) & TILE_MASK) * NOISE_TILE;
        let iu2 = (iu + 1) & TILE_MASK;
        let lo = first[row + iu];
        lo += (first[row + iu2] - lo) * tu;
        let hi = first[row2 + iu];
        hi += (first[row2 + iu2] - hi) * tu;
        let n = (lo + (hi - lo) * tv) * weight;
        tu = u * f2 + bu;
        tv = v * f2 + bv;
        iu = Math.floor(tu);
        iv = Math.floor(tv);
        tu -= iu;
        tv -= iv;
        iu &= TILE_MASK;
        row = (iv & TILE_MASK) * NOISE_TILE;
        row2 = ((iv + 1) & TILE_MASK) * NOISE_TILE;
        iu2 = (iu + 1) & TILE_MASK;
        lo = wisps[row + iu];
        lo += (wisps[row + iu2] - lo) * tu;
        hi = wisps[row2 + iu];
        hi += (wisps[row2 + iu2] - hi) * tu;
        n += (lo + (hi - lo) * tv) * (1 - weight);
        // the slope of the noise, from the points before it in the row and the column
        const gx = before < 0 ? 0 : (n - before) * slope;
        const up = rowBefore[q];
        const gy = up < 0 ? 0 : (n - up) * slope;
        before = n;
        rowBefore[q] = n;
        const s = (1 - r2 * (1 + depth * 0.5) + depth * (n - 0.5) - fray) * invEdge;
        grid[g] = s <= 0 ? 0 : s >= 1 ? alpha : s * s * (3 - 2 * s) * alpha;
        const nx = X - gx;
        const ny = -Y + gy;
        const k = 1 - nx * nx - ny * ny;
        const nz = k > 0.02 ? Math.sqrt(k) : 0.14;
        const cr = lr + rRight * nx + rUp * ny + rEye * nz;
        const cg = lg + gRight * nx + gUp * ny + gEye * nz;
        const cb = lb + bRight * nx + bUp * ny + bEye * nz;
        grid[g + 1] = cr > 0 ? cr : 0;
        grid[g + 2] = cg > 0 ? cg : 0;
        grid[g + 3] = cb > 0 ? cb : 0;
        if (heat > 0) this.glow(batch, grid, g + 1, heat * (0.35 + 1.3 * n) - r2 * 0.35 - 0.3);
      }
      // the rows since the one worked out before
      for (let t = j === 0 ? step : 1; t <= step; t++) {
        const py = y - step + t;
        if (py > y1) break;
        const f = t / step;
        const Q = (py + 0.5 - cy) * inv;
        const half = radius * Math.sqrt(Math.max(0, 1 - Q * Q));
        const xa = Math.max(x0, Math.ceil(cx - half - 0.5));
        const xb = Math.min(x1, Math.floor(cx + half - 0.5));
        if (xb < xa) continue;
        if (step === 1) {
          for (let x = xa, g = (xa - x0) * 4; x <= xb; x++, g += 4) {
            ra[x] = grid[g];
            rr[x] = grid[g + 1];
            rg[x] = grid[g + 2];
            rb[x] = grid[g + 3];
          }
        } else {
          let q = Math.floor((xa - x0) / step);
          let x = x0 + q * step;
          for (; x <= xb; q++) {
            const g = q * 4;
            const h = q + 1 < columns ? g + 4 : g;
            const a0 = above[g] + (grid[g] - above[g]) * f;
            const a1 = above[h] + (grid[h] - above[h]) * f;
            if (a0 === 0 && a1 === 0) {
              for (let e = 0; e < step && x <= xb; e++, x++) ra[x] = 0;
              continue;
            }
            const r0 = above[g + 1] + (grid[g + 1] - above[g + 1]) * f;
            const g0 = above[g + 2] + (grid[g + 2] - above[g + 2]) * f;
            const b0 = above[g + 3] + (grid[g + 3] - above[g + 3]) * f;
            const da = (a1 - a0) / step;
            const dr = (above[h + 1] + (grid[h + 1] - above[h + 1]) * f - r0) / step;
            const dg = (above[h + 2] + (grid[h + 2] - above[h + 2]) * f - g0) / step;
            const db = (above[h + 3] + (grid[h + 3] - above[h + 3]) * f - b0) / step;
            for (let e = 0; e < step && x <= xb; e++, x++) {
              ra[x] = a0 + da * e;
              rr[x] = r0 + dr * e;
              rg[x] = g0 + dg * e;
              rb[x] = b0 + db * e;
            }
          }
        }
        this.paint(py, xa, xb, z, invSoft, cover, 0, false);
      }
      const swap = above;
      above = grid;
      grid = swap;
    }
  }

  /** Adds the glow of heat `h` to the colour at `o`. */
  private glow(batch: SpriteBatch, out: Float32Array, o: number, h: number): void {
    if (!(h > 0)) return;
    const ramp = batch.ramp!;
    const last = ramp.length / 4 - 1;
    const at = Math.min(last, h * last);
    const j = Math.min(last - 1, Math.floor(at)) * 4;
    const f = at - j / 4;
    const e = h < 0.25 ? h * 4 : 1;
    for (let c = 0; c < 3; c++) out[o + c] += (ramp[j + c] + (ramp[j + 4 + c] - ramp[j + c]) * f) * e;
  }

  /** SPARK, STREAK and DROP: a line along the motion, round at its ends. */
  private line(
    batch: SpriteBatch,
    i: number,
    x: number,
    y: number,
    zw: number,
    z: number,
    sx: number,
    sy: number,
    scale: number,
    radius: number,
    alpha: number,
  ): void {
    const v = this.r.view;
    const vel = batch.velocities;
    let ax = 0;
    let ay = 0;
    if (vel && batch.stretch > 0) {
      // half the way it goes while the shutter is open, on the picture
      const dx = vel[i * 3];
      const dy = vel[i * 3 + 1];
      const dz = vel[i * 3 + 2];
      const s = batch.stretch * 0.5 * scale;
      ax = (dx * v.right[0] + dy * v.right[1] + dz * v.right[2]) * s;
      ay = -(dx * v.up[0] + dy * v.up[1] + dz * v.up[2]) * s;
      if (!v.ortho) {
        // towards the camera: away from the middle of the picture
        const deep = (dx * v.forward[0] + dy * v.forward[1] + dz * v.forward[2]) * batch.stretch * 0.5;
        const k = Math.max(-0.45, Math.min(0.45, deep / z));
        ax -= (sx - this.w / 2) * k;
        ay -= (sy - this.h / 2) * k;
      }
    }
    let half = Math.sqrt(ax * ax + ay * ay);
    if (half > 1e-6) {
      ax /= half;
      ay /= half;
    } else {
      ax = 1;
      ay = 0;
      half = 0;
    }
    if (radius < MIN_RADIUS) {
      // finer than a pixel: as wide as one, and as much fainter (a dot in both directions)
      alpha *= (radius / MIN_RADIUS) * Math.min(1, (half + radius) / MIN_RADIUS);
      radius = MIN_RADIUS;
    }
    if (!(alpha > 0.0015)) return;
    const ex = Math.abs(ax) * half + radius;
    const ey = Math.abs(ay) * half + radius;
    const x0 = Math.max(0, Math.ceil(sx - ex - 0.5));
    const x1 = Math.min(this.w - 1, Math.floor(sx + ex - 0.5));
    const y0 = Math.max(0, Math.ceil(sy - ey - 0.5));
    const y1 = Math.min(this.h - 1, Math.floor(sy + ey - 0.5));
    if (x1 < x0 || y1 < y0) return;
    this.touch(x0, y0, x1, y1);
    this.shade(batch, i, x, y, zw, z);
    const { ra, rr, rg, rb, light } = this;
    const spark = batch.shape === 'SPARK';
    const drop = batch.shape === 'DROP';
    // a line shows the light around it, not a lit side
    const br = Math.max(0, light[0] + 0.5 * light[9]);
    const bg = Math.max(0, light[1] + 0.5 * light[10]);
    const bb = Math.max(0, light[2] + 0.5 * light[11]);
    const white = spark ? Math.max(br, bg, bb) : 0;
    const inv = 1 / radius;
    const reach = 1 / (half + radius);
    const invSoft = this.inverseSoftness(batch);
    const cover = batch.blend === 'ADD' ? 0 : 1;
    for (let py = y0; py <= y1; py++) {
      const dy = py + 0.5 - sy;
      // where the row crosses the strip around the line
      let xa = x0;
      let xb = x1;
      if (Math.abs(ay) > 1e-3) {
        const mid = sx + (dy * ax) / ay;
        const w = radius / Math.abs(ay);
        xa = Math.max(x0, Math.floor(mid - w - 0.5));
        xb = Math.min(x1, Math.ceil(mid + w - 0.5));
      }
      for (let px = xa; px <= xb; px++) {
        const dx = px + 0.5 - sx;
        const along = dx * ax + dy * ay;
        const across = (dx * ay - dy * ax) * inv;
        const past = Math.max(0, Math.abs(along) - half) * inv;
        const f = 1 - past * past - across * across;
        if (!(f > 0)) {
          ra[px] = 0;
          continue;
        }
        const t = along * reach;
        if (spark) {
          // white-hot in the middle, cooler towards its tail
          const g = f * f * (0.62 + 0.38 * t);
          const core = g * g * g;
          ra[px] = Math.min(1, g * 1.35) * alpha;
          rr[px] = br + (white - br) * core;
          rg[px] = bg + (white - bg) * core;
          rb[px] = bb + (white - bb) * core;
        } else if (drop) {
          const g = f > 0.5 ? 1 : f * 2;
          // bright where the light comes through, on the side away from it
          const shine = 0.75 + 0.9 * f * f * (across > 0 ? 1 : 0.55);
          ra[px] = g * alpha;
          rr[px] = br * shine;
          rg[px] = bg * shine;
          rb[px] = bb * shine;
        } else {
          ra[px] = f * f * (1 - t * t) * alpha;
          rr[px] = br;
          rg[px] = bg;
          rb[px] = bb;
        }
      }
      if (xb >= xa) this.paint(py, xa, xb, z, invSoft, cover, 0, false);
    }
  }

  /** The shapes that face the viewer and need no noise per pixel. */
  private figure(
    batch: SpriteBatch,
    i: number,
    z: number,
    cx: number,
    cy: number,
    radius: number,
    alpha: number,
  ): void {
    const x0 = Math.max(0, Math.ceil(cx - radius - 0.5));
    const x1 = Math.min(this.w - 1, Math.floor(cx + radius - 0.5));
    const y0 = Math.max(0, Math.ceil(cy - radius - 0.5));
    const y1 = Math.min(this.h - 1, Math.floor(cy + radius - 0.5));
    if (x1 < x0 || y1 < y0) return;
    this.touch(x0, y0, x1, y1);
    const turn = batch.angles ? batch.angles[i] : 0;
    const cos = Math.cos(turn) / radius;
    const sin = Math.sin(turn) / radius;
    const invSoft = this.inverseSoftness(batch);
    const cover = batch.blend === 'ADD' ? 0 : 1;
    const shape = this.shapeOf(batch, i, radius);
    for (let y = y0; y <= y1; y++) {
      const dy = y + 0.5 - cy;
      const q = dy / radius;
      const half = radius * Math.sqrt(Math.max(0, 1 - q * q));
      const xa = Math.max(x0, Math.ceil(cx - half - 0.5));
      const xb = Math.min(x1, Math.floor(cx + half - 0.5));
      for (let x = xa; x <= xb; x++) {
        const dx = x + 0.5 - cx;
        shape(x, dx * cos + dy * sin, dy * cos - dx * sin, alpha);
      }
      if (xb >= xa) this.paint(y, xa, xb, z, invSoft, cover, 0, false);
    }
  }

  /**
   * What fills column `x` of the row for the point (u, v) of sprite `i` (−1…1, v downwards), by its
   * shape and the light in `light`.
   */
  private shapeOf(
    batch: SpriteBatch,
    i: number,
    radius: number,
  ): (x: number, u: number, v: number, alpha: number) => void {
    const { ra, rr, rg, rb, light } = this;
    const flat = !!batch.normals;
    const r0 = Math.max(0, light[0] + (flat ? 0 : 0.5 * light[9]));
    const g0 = Math.max(0, light[1] + (flat ? 0 : 0.5 * light[10]));
    const b0 = Math.max(0, light[2] + (flat ? 0 : 0.5 * light[11]));
    const set = (x: number, a: number, k: number) => {
      ra[x] = a;
      rr[x] = r0 * k;
      rg[x] = g0 * k;
      rb[x] = b0 * k;
    };
    const seed = batch.seeds ? batch.seeds[i] : 0.5;
    const age = batch.ages ? batch.ages[i] : 0.5;
    // the width of an edge of one pixel
    const px = Math.min(0.5, 1.5 / radius);
    switch (batch.shape) {
      case 'STAR':
        return (x, u, v, alpha) => {
          const au = Math.abs(u);
          const av = Math.abs(v);
          const lu = 1 - au;
          const lv = 1 - av;
          const thin = 0.05 + px * 0.6;
          const h = av < thin * 3 ? lu * lu * lu * Math.exp(-(av * av) / (thin * thin * (0.2 + lu))) : 0;
          const w = au < thin * 3 ? lv * lv * lv * Math.exp(-(au * au) / (thin * thin * (0.2 + lv))) : 0;
          const r2 = u * u + v * v;
          const core = r2 < 0.12 ? (1 - r2 / 0.12) * (1 - r2 / 0.12) : 0;
          const f = Math.min(1, h + w + core);
          const white = f * f * 0.7;
          ra[x] = f * alpha;
          const top = Math.max(r0, g0, b0);
          rr[x] = r0 + (top - r0) * white;
          rg[x] = g0 + (top - g0) * white;
          rb[x] = b0 + (top - b0) * white;
        };
      case 'FLAKE': {
        const a1 = seed * 6.283;
        const c1 = Math.cos(a1);
        const s1 = Math.sin(a1);
        return (x, u, v, alpha) => {
          const r2 = u * u + v * v;
          // a lumpy disc, no two alike
          const wave = r2 > 0.05 ? (u * v * c1 * 2 + (u * u - v * v) * s1) / r2 : 0;
          const d = Math.sqrt(r2) * (1.12 + 0.12 * wave);
          const e = (1 - d) / Math.max(0.45, px);
          set(x, e <= 0 ? 0 : e >= 1 ? alpha : e * e * (3 - 2 * e) * alpha, 1);
        };
      }
      case 'BUBBLE':
        return (x, u, v, alpha) => {
          const d = Math.sqrt(u * u + v * v);
          const e = (1 - d) / Math.max(0.03, px);
          const rim = d * d * d;
          const film = Math.max(0, rim * rim - 0.05);
          // the light above left, and its image on the far side
          const p = (u + 0.42) * (u + 0.42) + (v + 0.45) * (v + 0.45);
          const q = (u - 0.45) * (u - 0.45) + (v - 0.48) * (v - 0.48);
          const spot = (p < 0.022 ? 1 - p / 0.022 : 0) * 1.6 + (q < 0.03 ? 1 - q / 0.03 : 0) * 0.5;
          const a = Math.min(1, 0.05 + 0.62 * film + spot) * (e >= 1 ? 1 : e > 0 ? e : 0) * alpha;
          ra[x] = a;
          // colours of a thin film, running around the rim
          const w = Math.atan2(v, u) * 2 + d * 9 + seed * 20 + age * 3;
          const k = film / (film + spot + 0.05);
          rr[x] = r0 * (1 + 0.5 * k * Math.cos(w)) + spot * 0.6 * r0;
          rg[x] = g0 * (1 + 0.5 * k * Math.cos(w + 2.1)) + spot * 0.6 * g0;
          rb[x] = b0 * (1 + 0.5 * k * Math.cos(w + 4.2)) + spot * 0.6 * b0;
        };
      case 'RING': {
        const width = Math.max(px, 0.035 + 0.1 * (1 - age));
        return (x, u, v, alpha) => {
          const d = (Math.sqrt(u * u + v * v) - (1 - width)) / width;
          const f = 1 - d * d;
          set(x, f > 0 ? f * f * alpha : 0, 1);
        };
      }
      case 'LEAF':
        return (x, u, v, alpha) => {
          const l = 1 - v * v;
          const half = l > 0 ? 0.46 * Math.pow(l, 0.85) * (1 + 0.28 * v) : 0;
          const e = (half - Math.abs(u)) / Math.max(px, 0.02);
          if (!(e > 0)) {
            ra[x] = 0;
            return;
          }
          const rib = Math.abs(u) < 0.03 + px * 0.5 ? 0.72 : 1;
          const vein = 1 - 0.16 * Math.abs(Math.sin((v * 1.1 + Math.abs(u) * 1.6) * 9));
          set(x, (e >= 1 ? 1 : e) * alpha, rib * vein * (1 + 0.35 * u));
        };
      case 'PETAL':
        return (x, u, v, alpha) => {
          // widest near its outer end, which is notched
          const t = (1 - v) / 2;
          const half = t > 0 && t < 1 ? 0.78 * Math.sqrt(t) * Math.pow(1 - t, 0.28) : 0;
          const notch = t > 0.86 ? (t - 0.86) * 2.4 * (1 - Math.min(1, Math.abs(u) * 5)) : 0;
          const e = (half - notch - Math.abs(u)) / Math.max(px, 0.03);
          if (!(e > 0)) {
            ra[x] = 0;
            return;
          }
          set(x, (e >= 1 ? 1 : e) * alpha, 0.72 + 0.4 * t + 0.12 * u);
        };
      case 'PAPER':
        return (x, u, v, alpha) => {
          // (its corners lie within the circle all shapes are drawn in)
          const e = Math.min(0.46 - Math.abs(u), 0.86 - Math.abs(v)) / Math.max(px, 0.03);
          set(x, e > 0 ? (e >= 1 ? 1 : e) * alpha : 0, 1);
        };
      default:
        // what glows has a small bright middle in a faint halo, not the look of a disc
        return batch.emission > 1
          ? (x, u, v, alpha) => {
              const f = Math.max(0, 1 - u * u - v * v);
              const g = f * f;
              set(x, g * (0.18 + 0.82 * g * g) * alpha, 1);
            }
          : (x, u, v, alpha) => {
              const f = 1 - u * u - v * v;
              set(x, f > 0 ? f * f * alpha : 0, 1);
            };
    }
  }

  /** A sprite that lies in a plane of the world (ripples, leaves), seen in perspective. */
  private lying(
    batch: SpriteBatch,
    i: number,
    x: number,
    y: number,
    zw: number,
    z: number,
    size: number,
    alpha: number,
  ): void {
    const v = this.r.view;
    const normals = batch.normals!;
    const nx = normals[i * 3];
    const ny = normals[i * 3 + 1];
    const nz = normals[i * 3 + 2];
    // two directions in the plane, turned by its angle
    let ax = Math.abs(nz) < 0.99 ? -ny : 1;
    let ay = Math.abs(nz) < 0.99 ? nx : 0;
    let az = Math.abs(nz) < 0.99 ? 0 : -nx / (nz || 1);
    const l = Math.sqrt(ax * ax + ay * ay + az * az) || 1;
    ax /= l;
    ay /= l;
    az /= l;
    let bx = ny * az - nz * ay;
    let by = nz * ax - nx * az;
    let bz = nx * ay - ny * ax;
    const turn = batch.angles ? batch.angles[i] : 0;
    if (turn !== 0) {
      const c = Math.cos(turn);
      const s = Math.sin(turn);
      const tx = ax * c + bx * s;
      const ty = ay * c + by * s;
      const tz = az * c + bz * s;
      bx = bx * c - ax * s;
      by = by * c - ay * s;
      bz = bz * c - az * s;
      ax = tx;
      ay = ty;
      az = tz;
    }
    // its corners on the picture
    const VP = v.viewProj;
    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    for (let c = 0; c < 4; c++) {
      const u = c & 1 ? size : -size;
      const w = c & 2 ? size : -size;
      const px = x + ax * u + bx * w;
      const py = y + ay * u + by * w;
      const pz = zw + az * u + bz * w;
      const cw = v.ortho ? 1 : VP[3] * px + VP[7] * py + VP[11] * pz + VP[15];
      if (!(cw > this.near)) {
        x0 = y0 = 0;
        x1 = this.w - 1;
        y1 = this.h - 1;
        break;
      }
      const sx = ((VP[0] * px + VP[4] * py + VP[8] * pz + VP[12]) / cw) * 0.5 * this.w + 0.5 * this.w;
      const sy = 0.5 * this.h - ((VP[1] * px + VP[5] * py + VP[9] * pz + VP[13]) / cw) * 0.5 * this.h;
      x0 = Math.min(x0, sx);
      y0 = Math.min(y0, sy);
      x1 = Math.max(x1, sx);
      y1 = Math.max(y1, sy);
    }
    x0 = Math.max(0, Math.floor(x0));
    y0 = Math.max(0, Math.floor(y0));
    x1 = Math.min(this.w - 1, Math.ceil(x1));
    y1 = Math.min(this.h - 1, Math.ceil(y1));
    if (x1 < x0 || y1 < y0) return;
    this.touch(x0, y0, x1, y1);
    // the ray of a pixel, one metre deep: middle + right·X + up·Y
    const P = v.proj;
    const kx = 2 / (this.w * P[0]);
    const ky = 2 / (this.h * P[5]);
    // the picture's centre may be shifted (lens shift)
    const ox = (v.ortho ? -P[12] : P[8]) / P[0];
    const oy = (v.ortho ? -P[13] : P[9]) / P[5];
    const ex = x - v.eye[0];
    const ey = y - v.eye[1];
    const ez = zw - v.eye[2];
    const reach = ex * nx + ey * ny + ez * nz;
    this.shadePlane(batch, i, x, y, zw, z, nx, ny, nz);
    const scale = (v.proj[5] * 0.5 * this.h) / (v.ortho ? 1 : z);
    const facing = Math.abs(v.forward[0] * nx + v.forward[1] * ny + v.forward[2] * nz);
    const shape = this.shapeOf(batch, i, Math.max(1, size * scale * Math.max(0.15, facing)));
    const invSoft = this.inverseSoftness(batch);
    const cover = batch.blend === 'ADD' ? 0 : 1;
    const slack = 0.004 * z + 0.01;
    const inv = 1 / size;
    const { ra, rz } = this;
    for (let py = y0; py <= y1; py++) {
      const Y = (this.h / 2 - py - 0.5) * ky + oy;
      for (let px = x0; px <= x1; px++) {
        const X = (px + 0.5 - this.w / 2) * kx + ox;
        // the pixel's ray, and where it meets the plane
        let dx = v.forward[0];
        let dy = v.forward[1];
        let dz = v.forward[2];
        let sx = 0;
        let sy = 0;
        let sz = 0;
        const wx = v.right[0] * X + v.up[0] * Y;
        const wy = v.right[1] * X + v.up[1] * Y;
        const wz = v.right[2] * X + v.up[2] * Y;
        if (v.ortho) {
          sx = wx;
          sy = wy;
          sz = wz;
        } else {
          dx += wx;
          dy += wy;
          dz += wz;
        }
        const d = dx * nx + dy * ny + dz * nz;
        const t = (reach - sx * nx - sy * ny - sz * nz) / d;
        if (!(t > this.near) || !(t < Infinity)) {
          ra[px] = 0;
          continue;
        }
        const qx = sx + dx * t - ex;
        const qy = sy + dy * t - ey;
        const qz = sz + dz * t - ez;
        const u = (qx * ax + qy * ay + qz * az) * inv;
        const w = (qx * bx + qy * by + qz * bz) * inv;
        if (u * u + w * w >= 1) {
          ra[px] = 0;
          continue;
        }
        rz[px] = t;
        shape(px, u, -w, alpha);
      }
      this.paint(py, x0, x1, 0, invSoft, cover, slack, true);
    }
  }

  /** The colour of a thin sheet: lit from either side, and a little through from the other. */
  private shadePlane(
    batch: SpriteBatch,
    i: number,
    x: number,
    y: number,
    zw: number,
    z: number,
    nx: number,
    ny: number,
    nz: number,
  ): void {
    const { light } = this;
    const v = this.r.view;
    this.shade(batch, i, x, y, zw, z);
    // the side that is seen
    const seen = nx * (v.eye[0] - x) + ny * (v.eye[1] - y) + nz * (v.eye[2] - zw) < 0 ? -1 : 1;
    const right = (nx * v.right[0] + ny * v.right[1] + nz * v.right[2]) * seen;
    const up = (nx * v.up[0] + ny * v.up[1] + nz * v.up[2]) * seen;
    const eye = -(nx * v.forward[0] + ny * v.forward[1] + nz * v.forward[2]) * seen;
    for (let c = 0; c < 3; c++) {
      const side = light[3 + c] * right + light[6 + c] * up + light[9 + c] * eye;
      light[c] = Math.max(0, light[c] + (side > 0 ? side : 0.45 * side));
    }
  }

  // ---------------------------------------------------------------- fire

  /** Draws the tongues of a FLAME batch as one fire: their heat first, then its colours. */
  private fire(batch: SpriteBatch, positions: Float32Array, fade: Float32Array | null, z: number): void {
    const { w, h } = this;
    const v = this.r.view;
    const VP = v.viewProj;
    if (!batch.ramp || !batch.heats) return;
    this.heat ??= pooledFloat32('sprites:heat', w * h);
    const invSoft = this.inverseSoftness(batch);
    const box = { x0: Infinity, y0: Infinity, x1: -1, y1: -1 };
    for (let i = 0; i < batch.count; i++) {
      const x = positions[i * 3];
      const y = positions[i * 3 + 1];
      const zw = positions[i * 3 + 2];
      const d =
        (x - v.eye[0]) * v.forward[0] + (y - v.eye[1]) * v.forward[1] + (zw - v.eye[2]) * v.forward[2];
      if (!(d > this.near)) continue;
      const cw = v.ortho ? 1 : VP[3] * x + VP[7] * y + VP[11] * zw + VP[15];
      const sx = ((VP[0] * x + VP[4] * y + VP[8] * zw + VP[12]) / cw) * 0.5 * w + 0.5 * w;
      const sy = 0.5 * h - ((VP[1] * x + VP[5] * y + VP[9] * zw + VP[13]) / cw) * 0.5 * h;
      const scale = (v.proj[5] * 0.5 * h) / (v.ortho ? 1 : d);
      const weight = batch.heats[i] * batch.colors[i * 4 + 3] * (fade ? fade[i] : 1);
      if (weight > 0) this.tongue(batch, i, d, sx, sy, scale, weight, invSoft, box);
    }
    this.colourHeat(batch, z, box);
  }

  /** Adds the heat of one tongue of fire. */
  private tongue(
    batch: SpriteBatch,
    i: number,
    z: number,
    cx: number,
    cy: number,
    scale: number,
    weight: number,
    invSoft: number,
    box: { x0: number; y0: number; x1: number; y1: number },
  ): void {
    const v = this.r.view;
    const heat = this.heat!;
    const { wisps } = noiseTiles();
    let wide = batch.sizes[i] * scale;
    if (!(wide < MAX_RADIUS)) return;
    if (wide < MIN_RADIUS) {
      weight *= (wide * wide) / (MIN_RADIUS * MIN_RADIUS);
      wide = MIN_RADIUS;
    }
    const tall = wide * (batch.aspect ?? 1.6);
    // it points up, and along its motion where it is blown aside
    let ax = v.up[2] !== 0 || v.right[2] !== 0 ? v.right[2] : 0;
    let ay = v.up[2];
    const vel = batch.velocities;
    if (vel) {
      const vx = vel[i * 3];
      const vy = vel[i * 3 + 1];
      const vz = vel[i * 3 + 2];
      const speed = Math.sqrt(vx * vx + vy * vy + vz * vz);
      const k = speed > 1e-6 ? 1.6 / (speed + 0.2) : 0;
      ax += (vx * v.right[0] + vy * v.right[1] + vz * v.right[2]) * k;
      ay += (vx * v.up[0] + vy * v.up[1] + vz * v.up[2]) * k;
    }
    const turn = batch.angles ? batch.angles[i] : 0;
    let l = Math.sqrt(ax * ax + ay * ay);
    // seen from above there is no up: a round flame
    const flatness = Math.min(1, l / 0.6);
    if (l < 1e-6) {
      ax = 0;
      ay = 1;
      l = 1;
    }
    const c = Math.cos(turn);
    const s = Math.sin(turn);
    const ux = (ax * c - ay * s) / l;
    const uy = (ay * c + ax * s) / l;
    const long = wide + (tall - wide) * flatness;
    // the particle is where it burns, near the root; the tongue stands above it
    cx += ux * long * ROOT * flatness;
    cy -= uy * long * ROOT * flatness;
    // across: (uy, −ux) on a picture whose y points up
    const ex = Math.abs(uy) * wide + Math.abs(ux) * long;
    const ey = Math.abs(ux) * wide + Math.abs(uy) * long;
    const x0 = Math.max(0, Math.ceil(cx - ex - 0.5));
    const x1 = Math.min(this.w - 1, Math.floor(cx + ex - 0.5));
    const y0 = Math.max(0, Math.ceil(cy - ey - 0.5));
    const y1 = Math.min(this.h - 1, Math.floor(cy + ey - 0.5));
    if (x1 < x0 || y1 < y0) return;
    if (x0 < box.x0) box.x0 = x0;
    if (y0 < box.y0) box.y0 = y0;
    if (x1 > box.x1) box.x1 = x1;
    if (y1 > box.y1) box.y1 = y1;
    const seed = batch.seeds ? batch.seeds[i] : 0.5;
    const age = batch.ages ? batch.ages[i] : 0.5;
    // a flame tears apart as it rises
    const torn = (batch.ragged ?? 0.5) * (0.65 + 0.9 * age);
    const nu = seed * 4099;
    // the tears run up through the flame
    const nv = seed * 2741 + age * 46;
    const { behind } = this;
    for (let y = y0; y <= y1; y++) {
      const dy = cy - y - 0.5;
      for (let x = x0; x <= x1; x++) {
        const dx = x + 0.5 - cx;
        const v1 = (dx * ux + dy * uy) / long;
        if (v1 <= -1 || v1 >= 1) continue;
        const u1 = (dx * uy - dy * ux) / wide;
        // from the root (0) to the tip (1)
        const t = (v1 + 1) * 0.5;
        const tu = u1 * 30 + nu;
        const tv = -t * 58 * (batch.aspect ?? 1.6) * 0.5 + nv;
        const iu = Math.floor(tu);
        const iv = Math.floor(tv);
        const fu = tu - iu;
        const fv = tv - iv;
        const row = (iv & TILE_MASK) * NOISE_TILE;
        const row2 = ((iv + 1) & TILE_MASK) * NOISE_TILE;
        const a = iu & TILE_MASK;
        const b = (iu + 1) & TILE_MASK;
        const lo = wisps[row + a] + (wisps[row + b] - wisps[row + a]) * fu;
        const hi = wisps[row2 + a] + (wisps[row2 + b] - wisps[row2 + a]) * fu;
        const n = lo + (hi - lo) * fv - 0.5;
        // widest a third of the way up, pointed at the tip, which licks from side to side
        const width = t < 0.3 ? 0.55 + 1.5 * t : Math.pow((1 - t) / 0.7, 0.8);
        const q = (u1 + n * torn * 1.5 * t) / (width + 0.02);
        const body = 1 - q * q - t * t * 0.3 + n * torn * (0.35 + 1.1 * t);
        if (!(body > 0)) continue;
        const foot = t < 0.18 ? t / 0.18 : 1;
        let f = body * foot * weight * (1.15 - 0.55 * t);
        const p = y * this.w + x;
        let sd = behind[p];
        if (sd === 0) sd = this.look(p);
        if (sd >= 0) {
          const d = (sd - z) * invSoft;
          if (d < 1) {
            if (!(d > 0)) continue;
            f *= d < 0.5 ? 2 * d * d : 1 - 2 * (1 - d) * (1 - d);
          }
        } else f *= this.share(p, z, invSoft);
        // the hottest tongue counts most: the fire stays one body in which single flames show
        heat[p] += f * f * f;
      }
    }
  }

  /** Share of a pixel's samples whose surface lies behind `z` (softly). */
  private share(p: number, z: number, invSoft: number): number {
    const { k, r, w } = this;
    const x = p % w;
    const y = (p - x) / w;
    let sum = 0;
    let s0 = y * k * r.width + x * k;
    for (let sy = 0; sy < k; sy++, s0 += r.width)
      for (let s = s0; s < s0 + k; s++) {
        const d = (this.distance(r.depth[s]) - z) * invSoft;
        if (d > 0) sum += d >= 1 ? 1 : d < 0.5 ? 2 * d * d : 1 - 2 * (1 - d) * (1 - d);
      }
    return sum / (k * k);
  }

  /** Colours the heat gathered in `box` and paints it, `z` away. */
  private colourHeat(
    batch: SpriteBatch,
    z: number,
    box: { x0: number; y0: number; x1: number; y1: number },
  ): void {
    if (box.x1 < box.x0) return;
    this.touch(box.x0, box.y0, box.x1, box.y1);
    const heat = this.heat!;
    const { ra, rr, rg, rb, r } = this;
    const ramp = batch.ramp!;
    const last = ramp.length / 4 - 1;
    let clear = 1;
    if (r.mistDensity > 0) clear = Math.exp(-((r.mistDensity * z) ** 2));
    const [mr, mg, mb] = r.mistColor;
    const cover = batch.blend === 'ADD' ? 0 : 1;
    for (let y = box.y0; y <= box.y1; y++) {
      for (let x = box.x0; x <= box.x1; x++) {
        const p = y * this.w + x;
        const cubes = heat[p];
        heat[p] = 0;
        if (!(cubes > 1e-5)) {
          ra[x] = 0;
          continue;
        }
        const q = Math.cbrt(cubes);
        const at = Math.min(last, q * last);
        const j = Math.min(last - 1, Math.floor(at));
        const f = at - j;
        const o = j * 4;
        const a = ramp[o + 3] + (ramp[o + 7] - ramp[o + 3]) * f;
        const e = q < 0.14 ? (q - 0.02) * 8.4 : 1;
        ra[x] = a * (e > 0 ? e : 0);
        rr[x] = (ramp[o] + (ramp[o + 4] - ramp[o]) * f) * clear + mr * (1 - clear);
        rg[x] = (ramp[o + 1] + (ramp[o + 5] - ramp[o + 1]) * f) * clear + mg * (1 - clear);
        rb[x] = (ramp[o + 2] + (ramp[o + 6] - ramp[o + 2]) * f) * clear + mb * (1 - clear);
      }
      // the tongues were hidden one by one
      this.fireZ = z;
      this.paint(y, box.x0, box.x1, -Infinity, 1, cover, 0, false);
    }
  }
}

/**
 * Fits the world's light on a ball with a constant and its change along x, y and z (rgb each, 12 numbers
 * into `out`) from its six sides. `at` gives the irradiance / π on a surface of normal (x, y, z).
 */
export function fitWorldLight(
  at: (x: number, y: number, z: number, out: Float64Array) => void,
  out: Float64Array,
): void {
  const one = new Float64Array(3);
  const other = new Float64Array(3);
  out.fill(0);
  for (let a = 0; a < 3; a++) {
    at(a === 0 ? 1 : 0, a === 1 ? 1 : 0, a === 2 ? 1 : 0, one);
    at(a === 0 ? -1 : 0, a === 1 ? -1 : 0, a === 2 ? -1 : 0, other);
    for (let c = 0; c < 3; c++) {
      out[c] += (one[c] + other[c]) / 6;
      out[3 + a * 3 + c] = (one[c] - other[c]) / 2;
    }
  }
}

/** Indices of `z[0…n−1]` from the largest to the smallest, equal ones in order. */
export function farthestFirst(z: Float64Array, n: number): Uint32Array {
  const order = new Uint32Array(n);
  let min = Infinity;
  let max = -Infinity;
  for (let i = 0; i < n; i++) {
    if (z[i] < min) min = z[i];
    if (z[i] > max) max = z[i];
  }
  // one number per sprite, its nearness in the high digits and its index in the low ones: typed arrays
  // sort numbers several times faster than with a comparison function
  const steps = 2 ** 32;
  const scale = max > min ? (steps - 1) / (max - min) : 0;
  const keys = new Float64Array(n);
  for (let i = 0; i < n; i++) keys[i] = Math.floor((max - z[i]) * scale) * n + i;
  keys.sort();
  for (let i = 0; i < n; i++) order[i] = keys[i] % n;
  return order;
}
