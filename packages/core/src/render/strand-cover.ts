import type { RenderBuffers } from '../mesh/render-buffers';
import type { SurfaceMap } from './textures';
import type { SurfaceMaterial } from './raster';

/*
 * Ribbons that bear a picture of strands (materials with `strands`): hair, beards, fur. Where the picture is dense
 * a ribbon is solid; where it is thin, at the tips and between the hairs, it is blended over what lies behind, by
 * how much of the place is hair. A hair thinner than a pixel so gets paler and never breaks up, and nothing
 * flickers when somebody turns the head. The smaller the head is in the picture, the fewer of its ribbons are
 * drawn: they come in the order of their rank, and the last of those drawn are on their way out.
 */

/** Share of hair from which a place is solid. */
const SOLID = 0.68;
/** Hair that covers so much of a pixel is what the pixel shows, for the depth of field and the motion blur. */
export const STRAND_COUNTS = 0.3;

/** Half the size of a mesh in the picture (pixels) at which all its ribbons are drawn, and at which none is. */
const ALL_AT = 560;
const NONE_AT = 9;

/** The share of the ribbons a thing shows that is `size` pixels from its middle to its edge. */
export function strandShare(size: number): number {
  if (!(size < ALL_AT)) return 1;
  if (!(size > NONE_AT)) return 0;
  return Math.min(1, ((size - NONE_AT) / (ALL_AT - NONE_AT)) ** 0.9);
}

/** How much of the ribbon at `rank` (0 … 1 among them) is there when a share of them is drawn. */
export function strandFade(rank: number, share: number): number {
  if (share >= 1) return 1;
  const over = (share - rank) / (0.25 * share);
  return over > 0 ? Math.min(1, over) : 0;
}

/** How much fuller the ribbons are drawn that stand for others. */
export const strandGain = (share: number): number =>
  share < 1 ? Math.min(2.2, 1 / Math.sqrt(share + 0.01)) : 1;

/** How much hair there is at the places of a triangle of a ribbon, from two levels of its picture. */
export class StrandCover {
  /** See {@link strandGain}. */
  boost = 1;
  private readonly u = [0, 0, 0];
  private readonly v = [0, 0, 0];
  private fine: Uint8ClampedArray = new Uint8ClampedArray(4);
  private coarse: Uint8ClampedArray = this.fine;
  private w = 1;
  private h = 1;
  private cw = 1;
  private ch = 1;
  private part = 0;
  private k = 0;

  /**
   * `S`: corners in screen space (raster.ts) at `oa`, `ob`, `oc`; `a…`: how their weights change from sample to
   * sample in a row; `inv`: 1 / area.
   */
  triangle(
    map: SurfaceMap,
    S: Float64Array,
    oa: number,
    ob: number,
    oc: number,
    a0: number,
    a1: number,
    a2: number,
    inv: number,
    there: number,
  ): void {
    const { u, v } = this;
    const levels = map.mip.levels;
    for (let k = 0, o = oa; k < 3; k++, o = k === 1 ? ob : oc) {
      u[k] = map.a * S[o + 14] + map.b * S[o + 15] + map.ox;
      v[k] = 1 - (map.c * S[o + 14] + map.d * S[o + 15] + map.oy);
    }
    const b0 = (S[oc] - S[ob]) * inv;
    const b1 = (S[oa] - S[oc]) * inv;
    const b2 = (S[ob] - S[oa]) * inv;
    const [top] = levels;
    // texels from sample to sample: across the strands it counts in full, along them little changes
    const across =
      Math.hypot(a0 * u[0] + a1 * u[1] + a2 * u[2], b0 * u[0] + b1 * u[1] + b2 * u[2]) * top.width;
    const along =
      Math.hypot(a0 * v[0] + a1 * v[1] + a2 * v[2], b0 * v[0] + b1 * v[1] + b2 * v[2]) * top.height;
    const n = Math.min(levels.length - 1, Math.max(0, Math.log2(Math.max(across, 0.2 * along, 1)) + 0.2));
    const at = Math.floor(n);
    this.part = n - at;
    const [f, c] = [levels[at], levels[Math.min(levels.length - 1, at + 1)]];
    this.fine = f.data;
    this.coarse = c.data;
    this.w = f.width;
    this.h = f.height;
    this.cw = c.width;
    this.ch = c.height;
    this.k = (there * this.boost) / (255 * SOLID);
  }

  /** Whether any place of the triangle can be solid: pictures of single hairs never are from afar. */
  solid(): boolean {
    const { u } = this;
    const x = [Math.min(...u), Math.max(...u)];
    return (
      Math.max(
        fullest(this.fine, this.w, this.h, x[0], x[1]),
        fullest(this.coarse, this.cw, this.ch, x[0], x[1]),
      ) *
        this.k >=
      1
    );
  }

  /** 0 (no hair) … 1 (solid) at a sample, by its weights over the depths of the corners. */
  at(l0: number, l1: number, l2: number): number {
    const { u, v } = this;
    const s = 1 / (l0 + l1 + l2);
    const x = (l0 * u[0] + l1 * u[1] + l2 * u[2]) * s;
    const y = (l0 * v[0] + l1 * v[1] + l2 * v[2]) * s;
    let a = green(this.fine, this.w, this.h, x, y);
    if (this.part > 0) a += (green(this.coarse, this.cw, this.ch, x, y) - a) * this.part;
    a *= this.k;
    return a < 1 ? a : 1;
  }
}

const fullestOf = new WeakMap<Uint8ClampedArray, Uint8Array>();

/** The most hair there is anywhere between two places across a picture. */
function fullest(d: Uint8ClampedArray, w: number, h: number, from: number, to: number): number {
  let most = fullestOf.get(d);
  if (!most) {
    most = new Uint8Array(w);
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) most[x] = Math.max(most[x], d[(y * w + x) * 4 + 1]);
    fullestOf.set(d, most);
  }
  let out = 0;
  const last = Math.min(w - 1, Math.ceil(to * w));
  for (let x = Math.max(0, Math.floor(from * w - 1)); x <= last; x++) if (most[x] > out) out = most[x];
  return out;
}

/** The green channel between four texels; the picture ends at its edges. */
function green(d: Uint8ClampedArray, w: number, h: number, u: number, v: number): number {
  const x = u * w - 0.5;
  const y = v * h - 0.5;
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const ax = x - x0;
  const ay = y - y0;
  const xa = x0 < 0 ? 0 : x0 >= w ? w - 1 : x0;
  const xb = x0 + 1 < 0 ? 0 : x0 + 1 >= w ? w - 1 : x0 + 1;
  const ya = (y0 < 0 ? 0 : y0 >= h ? h - 1 : y0) * w;
  const yb = (y0 + 1 < 0 ? 0 : y0 + 1 >= h ? h - 1 : y0 + 1) * w;
  const top = d[(ya + xa) * 4 + 1] * (1 - ax) + d[(ya + xb) * 4 + 1] * ax;
  const low = d[(yb + xa) * 4 + 1] * (1 - ax) + d[(yb + xb) * 4 + 1] * ax;
  return top + (low - top) * ay;
}

const bare = new WeakMap<RenderBuffers, RenderBuffers>();

/** The triangles of a mesh without its ribbons of hair: the locks under them alone. */
export function withoutStrands(
  rb: RenderBuffers,
  materials: readonly (SurfaceMaterial | null)[],
): RenderBuffers {
  let out = bare.get(rb);
  if (!out) {
    const kept = rb.groups.filter((g) => !materials[g.materialIndex]?.strands);
    const count = kept.reduce((a, g) => a + g.count, 0);
    const indices = new Uint32Array(count);
    const triFace = new Uint32Array(count / 3);
    let at = 0;
    const groups = kept.map((g) => {
      indices.set(rb.indices.subarray(g.start, g.start + g.count), at);
      triFace.set(rb.triFace.subarray(g.start / 3, (g.start + g.count) / 3), at / 3);
      at += g.count;
      return { ...g, start: at - g.count };
    });
    out = { ...rb, indices, triFace, groups, ownNormals: false };
    bare.set(rb, out);
  }
  return out;
}
