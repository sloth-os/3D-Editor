import type { Vec3 } from '../math/types';
import type { MeshData } from '../mesh/types';
import { triangulateFaceCorners } from '../mesh/triangulate';
import { applyPatch, sameFaces, type MeshPaint, type StrokePatch } from './mesh-paint';
import { blendTexel, bleedTexels, copyPaint, type PaintPixels } from './pixels';
import { STROKE_POINT, strokeCoverage, walkBrush, type PaintStroke, type StrokePoint } from './stroke';
import { nearestWeights, type SurfaceAtlas } from './surface';

/*
 * Painting while the brush moves: a stroke grows point by point, and only the texels under the new piece
 * are drawn anew. The pixels are at every moment those that `drawStroke` makes of the points so far, so
 * that nothing changes when the stroke is stored.
 */

/** A stroke without its way. */
export type StrokeStyle = Omit<PaintStroke, 'points'>;

/** A finished stroke with what it changed. */
export interface DrawnStroke {
  stroke: PaintStroke;
  patch: StrokePatch;
}

export class LivePainting {
  readonly atlas: SurfaceAtlas;
  /** What is painted, with the stroke so far. */
  readonly pixels: PaintPixels;
  /** The same before the stroke. */
  private readonly before: PaintPixels;
  /** The share of the paint each texel of the atlas has taken so far. */
  private readonly most: Float32Array;
  private changed: number[] = [];
  private readonly isChanged: Uint8Array;
  private style: StrokeStyle | null = null;
  private way: Float32Array<ArrayBuffer> = new Float32Array(STROKE_POINT * 64);
  private count = 0;

  constructor(public paint: MeshPaint) {
    this.atlas = paint.atlas();
    this.pixels = copyPaint(paint.pixels());
    this.before = copyPaint(this.pixels);
    this.most = new Float32Array(this.atlas.texels.length);
    this.isChanged = new Uint8Array(this.atlas.texels.length);
  }

  get running(): boolean {
    return this.style !== null;
  }

  /** Points of the stroke so far. */
  get points(): number {
    return this.count;
  }

  begin(style: StrokeStyle): void {
    if (this.style) this.end();
    this.style = style;
    this.count = 0;
  }

  /** Goes on to further points; gives the places in the atlas's lists whose colours changed. */
  add(points: readonly StrokePoint[]): Int32Array {
    const { style, atlas, pixels: p } = this;
    if (!style || !points.length) return new Int32Array(0);
    const first = this.count;
    this.grow(points);
    const touched: number[] = [];
    const note = (k: number) => {
      if (!this.isChanged[k]) {
        this.isChanged[k] = 1;
        this.changed.push(k);
      }
      touched.push(k);
    };
    const from = style.dots ? first : Math.max(0, first - 1);
    const moves = style.blend === 'SMEAR' || style.blend === 'SOFTEN';
    const ways: Float32Array[] = [this.way];
    if (style.mirror) ways.push(mirrorWay(this.way, Math.max(0, first - 1), this.count));
    if (moves)
      for (let i = first; i < this.count; i++)
        for (const way of ways) walkBrush(p, atlas, way, i, i + 1, style, (index) => index.forEach(note));
    else
      for (const way of ways) {
        const c = strokeCoverage(atlas, way, style, from, this.count);
        for (let i = 0; i < c.index.length; i++) {
          const k = c.index[i]!;
          const a = c.amount[i]!;
          if (!(a > this.most[k]!)) continue;
          this.most[k] = a;
          const o = atlas.texels[k]! * 3;
          for (let d = 0; d < 3; d++) {
            p.keep[o + d] = this.before.keep[o + d]!;
            p.add[o + d] = this.before.add[o + d]!;
          }
          const [r, g, b] = style.color;
          blendTexel(p, atlas.texels[k]!, style.blend as 'MIX', r, g, b, a);
          note(k);
        }
      }
    const out = Int32Array.from(touched);
    if (!moves) bleedTexels(p, atlas, out);
    return out;
  }

  /**
   * The stroke as it was drawn, which `texture.paint_stroke` is given; null when it touched nothing. With
   * `rememberDrawn` the document does not draw it a second time.
   */
  end(): DrawnStroke | null {
    const { style } = this;
    this.style = null;
    const index = Int32Array.from(this.changed);
    const patch = { index, was: this.values(this.before, index), now: this.values(this.pixels, index) };
    this.keep(this.pixels, this.before);
    return style && index.length
      ? { stroke: { ...style, points: new Uint8Array(this.wayBytes()) }, patch }
      : null;
  }

  /**
   * Goes over to the painting that the document has now; true when that could be done step by step (else a
   * new `LivePainting` is needed).
   */
  follow(next: MeshPaint): boolean {
    if (next === this.paint) return true;
    if (this.style || next.step?.from !== this.paint.key || next.atlas() !== this.atlas) return false;
    const { index } = next.step;
    const values = this.values(next.pixels(), index);
    for (const p of [this.pixels, this.before]) applyPatch(p, this.atlas, { index }, values);
    this.paint = next;
    return true;
  }

  private values(p: PaintPixels, index: Int32Array): Uint16Array {
    const out = new Uint16Array(index.length * 6);
    for (let i = 0; i < index.length; i++) {
      const o = this.atlas.texels[index[i]!]! * 3;
      for (let k = 0; k < 3; k++) {
        out[i * 6 + k] = p.keep[o + k]!;
        out[i * 6 + 3 + k] = p.add[o + k]!;
      }
    }
    return out;
  }

  /** Takes the running stroke back; gives the places whose colours changed. */
  cancel(): Int32Array {
    this.style = null;
    const changed = Int32Array.from(this.changed);
    this.keep(this.before, this.pixels);
    return changed;
  }

  private keep(from: PaintPixels, to: PaintPixels): void {
    const { texels } = this.atlas;
    for (const k of this.changed) {
      const o = texels[k]! * 3;
      for (let d = 0; d < 3; d++) {
        to.keep[o + d] = from.keep[o + d]!;
        to.add[o + d] = from.add[o + d]!;
      }
      this.most[k] = 0;
      this.isChanged[k] = 0;
    }
    bleedTexels(to, this.atlas, Int32Array.from(this.changed));
    this.changed = [];
  }

  private grow(points: readonly StrokePoint[]): void {
    const need = (this.count + points.length) * STROKE_POINT;
    if (this.way.length < need) {
      const next = new Float32Array(need * 2);
      next.set(this.way);
      this.way = next;
    }
    for (const q of points) {
      const o = this.count++ * STROKE_POINT;
      for (let d = 0; d < 3; d++) {
        this.way[o + d] = q.at[d]!;
        this.way[o + 3 + d] = q.normal[d]!;
      }
      this.way[o + 6] = q.radius;
      this.way[o + 7] = q.strength;
    }
  }

  private wayBytes(): ArrayBuffer {
    return this.way.slice(0, this.count * STROKE_POINT).buffer as ArrayBuffer;
  }
}

function mirrorWay(way: Float32Array, from: number, to: number): Float32Array {
  const out = way.slice(0, to * STROKE_POINT);
  for (let i = from * STROKE_POINT; i < out.length; i += STROKE_POINT) {
    out[i] = -out[i]!;
    out[i + 3] = -out[i + 3]!;
  }
  return out;
}

/** The points that take a brush off the surface at one place and set it down at another. */
export const liftBrush = (from: StrokePoint, to: StrokePoint): StrokePoint[] => [
  { ...from, radius: 0, strength: 0 },
  { ...to, radius: 0, strength: 0 },
  to,
  // (a dab by itself, should the stroke end here)
  to,
];

/** Finds, for places on a mesh as it is shown (posed, or with more faces), those on its surface at rest. */
export class RestFinder {
  private corners: Int32Array | null = null;
  private texelAt: Int32Array | null = null;
  private turned: Uint8Array | null = null;

  constructor(
    private readonly atlas: SurfaceAtlas,
    /** The mesh as it is stored. */
    private readonly rest: MeshData,
    readonly shown: MeshData,
    /** u, v per corner of the shown mesh on the painting. */
    private readonly uvs: Float32Array | null,
  ) {
    this.same = sameFaces(rest, shown);
  }
  private readonly same: boolean;

  /** From a point (in the shown mesh's own space) on one of its faces. */
  find(face: number, point: readonly number[]): { at: Vec3; normal: Vec3 } | null {
    const loop = this.shown.faces[face];
    if (!loop) return null;
    const c = triangulateFaceCorners(this.shown, face);
    const P = this.shown.positions;
    let best = { far: Infinity, corners: [0, 0, 0], w: [1, 0, 0] as Vec3 };
    for (let t = 0; t + 2 < c.length; t += 3) {
      const of = [c[t]!, c[t + 1]!, c[t + 2]!];
      const C = Float32Array.from(of.flatMap((k) => [0, 1, 2].map((d) => P[loop[k]! * 3 + d]!)));
      const w = nearestWeights(C, 0, point);
      let far = 0;
      for (let d = 0; d < 3; d++)
        far += (w[0] * C[d]! + w[1] * C[3 + d]! + w[2] * C[6 + d]! - point[d]!) ** 2;
      if (far < best.far) best = { far, corners: of, w };
    }
    if (best.far === Infinity) return null;
    const { corners, w } = best;
    if (this.same) {
      const s = this.atlas.scale;
      const Q = this.rest.positions;
      const v = corners.map((k) => [0, 1, 2].map((d) => Q[loop[k]! * 3 + d]! * s[d]!));
      const at = [0, 1, 2].map((d) => w[0] * v[0]![d]! + w[1] * v[1]![d]! + w[2] * v[2]![d]!) as Vec3;
      return { at, normal: this.outer(face, v) };
    }
    if (!this.uvs) return null;
    const o = this.cornerOf(face);
    const uv = [0, 1].map((d) => corners.reduce((n, k, i) => n + w[i]! * this.uvs![(o + k) * 2 + d]!, 0));
    return this.onMap(uv[0]!, uv[1]!);
  }

  /** The face of the mesh as it is stored that a place on the shown one belongs to. */
  faceAt(face: number, point: readonly number[]): number | null {
    if (this.same) return face;
    const at = this.find(face, point);
    return at && this.near >= 0 ? this.atlas.face[this.atlas.tri[this.near]!]! : null;
  }
  /** The texel (a place in the atlas's lists) that `onMap` found last. */
  private near = -1;

  /** The place on the surface at a place on the map of the painting, or the nearest within a few texels. */
  onMap(u: number, v: number): { at: Vec3; normal: Vec3 } | null {
    const a = this.atlas;
    const n = a.size;
    this.near = -1;
    if (!this.texelAt) {
      this.texelAt = new Int32Array(n * n).fill(-1);
      a.texels.forEach((t, i) => (this.texelAt![t] = i));
    }
    const x = Math.floor(u * n);
    const y = Math.floor((1 - v) * n);
    for (let r = 0; r <= 4; r++)
      for (let dy = -r; dy <= r; dy++)
        for (let dx = -r; dx <= r; dx++) {
          if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
          if (x + dx < 0 || y + dy < 0 || x + dx >= n || y + dy >= n) continue;
          const k = this.texelAt[(y + dy) * n + x + dx]!;
          if (k < 0) continue;
          this.near = k;
          return {
            at: [a.position[k * 3]!, a.position[k * 3 + 1]!, a.position[k * 3 + 2]!],
            normal: [a.normal[k * 3]! / 127, a.normal[k * 3 + 1]! / 127, a.normal[k * 3 + 2]! / 127],
          };
        }
    return null;
  }

  private cornerOf(face: number): number {
    if (!this.corners) {
      this.corners = new Int32Array(this.shown.faces.length + 1);
      this.shown.faces.forEach((f, i) => (this.corners![i + 1] = this.corners![i]! + f.length));
    }
    return this.corners[face]!;
  }

  /** The direction in which the outer side of a face looks. */
  private outer(face: number, v: readonly (readonly number[])[]): Vec3 {
    if (!this.turned) {
      this.turned = new Uint8Array(this.rest.faces.length);
      this.atlas.face.forEach((f, t) => (this.turned![f] = this.atlas.turned[t]!));
    }
    const [a, b, c] = v as [number[], number[], number[]];
    const e = [0, 1, 2].map((d) => b[d]! - a[d]!);
    const g = [0, 1, 2].map((d) => c[d]! - a[d]!);
    const n = [e[1]! * g[2]! - e[2]! * g[1]!, e[2]! * g[0]! - e[0]! * g[2]!, e[0]! * g[1]! - e[1]! * g[0]!];
    const s = this.atlas.scale;
    const flip = !!this.turned[face] !== s[0] * s[1] * s[2] < 0 ? -1 : 1;
    const l = (Math.sqrt(n[0]! ** 2 + n[1]! ** 2 + n[2]! ** 2) || 1) * flip;
    return [n[0]! / l, n[1]! / l, n[2]! / l];
  }
}
