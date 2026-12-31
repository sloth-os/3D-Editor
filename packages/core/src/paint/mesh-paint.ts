import type { Vec3 } from '../math/types';
import type { MeshData } from '../mesh/types';
import { decodeFloat32, encodeFloat32 } from '../mesh/shape-keys';
import { describeUVs, usableForPaint } from '../mesh/uv-islands';
import { unwrapMesh } from '../mesh/uv-unwrap';
import {
  bleedPaint,
  blankPaint,
  copyPaint,
  decodePaint,
  encodePaint,
  paintPictures,
  type PaintPictures,
  type PaintPixels,
} from './pixels';
import { drawStroke, type PaintStroke } from './stroke';
import { cornerCount, flatUVs, nearestOnSurface, surfaceAtlas, type SurfaceAtlas } from './surface';

/*
 * The painting of a mesh. It belongs to the mesh, as its vertex colours do, and lies over the base colour
 * of whatever materials are there.
 *
 * It has a UV map of its own, one place for every place of the surface: the mesh's own map is often laid
 * for pictures that repeat (the grain of boards, bricks in rows), and may be unwrapped anew without the
 * painting sliding off. What is stored (`PaintRecord`) is that map, a base picture, and the strokes made
 * since; `MeshPaint` draws them.
 */

/** What the document keeps of a painting besides its strokes. */
export interface PaintRecord {
  /** Side of the picture in texels. */
  size: number;
  /** What the mesh's positions are multiplied by for metres: the object's scale when painting began. */
  scale: Vec3;
  /** Float32 u, v per corner of every face; −1 where nothing can be painted (faces made later). */
  uvs: Uint8Array;
  /** Picture of all that was painted before the strokes (`encodePaint`). */
  base?: Uint8Array;
}

/** Strokes kept as such; with more, they are drawn into the base picture. */
export const MAX_KEPT_STROKES = 48;
export const MIN_PAINT_SIZE = 64;
export const MAX_PAINT_SIZE = 2048;

interface Drawn {
  atlas?: SurfaceAtlas;
  pixels?: PaintPixels;
  pictures?: PaintPictures;
}

/** Pixels and pictures of paintings, made when they are first asked for. */
const drawn = new WeakMap<MeshPaint, Drawn>();

/** The paintings worked on last: the others give back what only a brush needs. */
const recent: MeshPaint[] = [];
const KEPT = 3;
function use(p: MeshPaint): void {
  const at = recent.indexOf(p);
  if (at >= 0) recent.splice(at, 1);
  recent.push(p);
  while (recent.length > KEPT) {
    const d = drawn.get(recent.shift()!);
    if (!d?.pictures) continue;
    delete d.atlas;
    delete d.pixels;
  }
}

/** A painting that can be looked at: immutable; a new one is made for every change. */
export class MeshPaint {
  readonly size: number;
  /** u, v per corner, face after face. */
  readonly uvs: Float32Array;

  constructor(
    private readonly mesh: MeshData,
    readonly record: PaintRecord,
    readonly strokes: readonly PaintStroke[],
    /** Differs from that of every other painting of the project. */
    readonly key: string,
    /** The painting before the last strokes: its pixels are gone on from. */
    before?: MeshPaint | null,
  ) {
    this.size = record.size;
    this.uvs = decodeFloat32(record.uvs);
    const d: Drawn = {};
    drawn.set(this, d);
    if (before && before.mesh === mesh && before.record.uvs === record.uvs && before.size === record.size) {
      const had = drawn.get(before);
      if (had?.atlas) d.atlas = had.atlas;
      if (
        had?.pixels &&
        before.record.base === record.base &&
        before.strokes.length <= strokes.length &&
        before.strokes.every((s, i) => s === strokes[i])
      ) {
        // (its pixels are taken over, not copied: the painting before is made anew if it is asked for)
        d.pixels = had.pixels;
        delete had.pixels;
        for (const s of strokes.slice(before.strokes.length)) draw(d.pixels, this.atlas(), s);
        bleedPaint(d.pixels, this.atlas());
      }
    }
  }

  /** The surface, texel by texel. */
  atlas(): SurfaceAtlas {
    const d = drawn.get(this)!;
    use(this);
    return (d.atlas ??= surfaceAtlas(this.mesh, this.uvs, this.size, this.record.scale));
  }

  /** The painted texels; not to be changed (copy them with `copyPaint`). */
  pixels(): PaintPixels {
    const d = drawn.get(this)!;
    if (!d.pixels) {
      d.pixels = decodePaint(this.record.base, this.size);
      for (const s of this.strokes) draw(d.pixels, this.atlas(), s);
      bleedPaint(d.pixels, this.atlas());
    }
    return d.pixels;
  }

  /** The two pictures renderers read. */
  pictures(): PaintPictures {
    const d = drawn.get(this)!;
    return (d.pictures ??= paintPictures(this.pixels(), this.atlas()));
  }

  /** Whether some faces have no place in the picture. */
  hasGaps(): boolean {
    return this.uvs.some((x) => x < 0);
  }
}

function draw(p: PaintPixels, atlas: SurfaceAtlas, s: PaintStroke): void {
  if (s.blend === 'SOFTEN' || s.blend === 'SMEAR') bleedPaint(p, atlas);
  drawStroke(p, atlas, s);
}

/** The painting of an evaluated mesh, as renderers find it: `mesh.paint`. */
export interface PaintOnMesh {
  /** u, v per corner of the mesh it is on. */
  uvs: Float32Array;
  paint: MeshPaint;
}

const painted = new WeakMap<MeshData, MeshData>();

/** The mesh with a painting on it (the same object for the same painting). */
export function withPaint(mesh: MeshData, uvs: Float32Array, paint: MeshPaint): MeshData {
  const had = painted.get(mesh);
  if (had?.paint?.paint === paint && had.paint.uvs === uvs) return had;
  const out: MeshData = { ...mesh, paint: { uvs, paint } };
  painted.set(mesh, out);
  return out;
}

/** Whether two meshes have the same faces on the same vertices. */
export function sameFaces(a: MeshData, b: MeshData): boolean {
  if (a.faces === b.faces) return true;
  if (a.faces.length !== b.faces.length) return false;
  for (let f = 0; f < a.faces.length; f++) {
    const p = a.faces[f]!;
    const q = b.faces[f]!;
    if (p === q) continue;
    if (p.length !== q.length) return false;
    for (let i = 0; i < p.length; i++) if (p[i] !== q[i]) return false;
  }
  return true;
}

/**
 * The places on the painting of the faces that a stack of modifiers makes: the same where the faces are,
 * else what the stack makes of them as a UV map. Nothing when the new faces have none.
 */
export function paintAfter(
  paint: MeshPaint,
  before: MeshData,
  after: MeshData,
  run: (mesh: MeshData) => MeshData,
): Float32Array | undefined {
  if (sameFaces(before, after)) return paint.uvs;
  const mapped = run({ ...before, uvs: facedUVs(before.faces, paint.uvs) });
  return mapped.uvs && sameFaces(mapped, after) ? flatUVs(mapped.uvs) : undefined;
}

/** UVs per corner as a list for every face. */
export function facedUVs(faces: readonly (readonly number[])[], flat: Float32Array): number[][] {
  let o = 0;
  return faces.map((f) => {
    const c = Array.from(flat.subarray(o, o + f.length * 2));
    o += f.length * 2;
    return c;
  });
}

// ---------------------------------------------------------------- beginning, and going over to another mesh

/** Side of a new painting: enough for the parts of the surface that are seen close, not more than 2048. */
export function paintSizeFor(mesh: MeshData, scale: Vec3): number {
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < mesh.positions.length; i++) {
    const x = mesh.positions[i]! * scale[i % 3]!;
    lo[i % 3] = Math.min(lo[i % 3]!, x);
    hi[i % 3] = Math.max(hi[i % 3]!, x);
  }
  const size = Math.hypot(hi[0]! - lo[0]!, hi[1]! - lo[1]!, hi[2]! - lo[2]!);
  return size > 2.5 ? 2048 : 1024;
}

/** A new painting of a mesh: on its own UV map where that serves, else on one made for it. */
export function beginPaint(mesh: MeshData, scale: Vec3, size: number): PaintRecord {
  const own = usableForPaint(describeUVs(mesh, scale));
  const uvs = own
    ? mesh.uvs!
    : unwrapMesh(mesh, null, { scale, margin: Math.max(0.004, 6 / size) }).mesh.uvs!;
  return { size, scale, uvs: encodeFloat32(flatUVs(uvs)) };
}

/** The strokes drawn into the base picture. */
export function flattenPaint(p: MeshPaint): PaintRecord {
  return p.strokes.length ? { ...p.record, base: encodePaint(p.pixels()) } : p.record;
}

/** The painting of an evaluated mesh, for a mesh made of its faces. */
export function paintOnFaces(p: PaintOnMesh): PaintRecord {
  return { ...flattenPaint(p.paint), uvs: encodeFloat32(p.uvs) };
}

/**
 * The painting when its mesh changes: nothing where only UVs, materials or marks differ; the strokes drawn
 * into the picture first where the surface moves under them; the map carried over where faces are others.
 * Faces that were not there before stay unpainted.
 */
export function carryPaint(p: MeshPaint, from: MeshData, to: MeshData): PaintRecord | null {
  const same = sameFaces(from, to);
  if (same) {
    const moved =
      from.positions.length !== to.positions.length || from.positions.some((x, i) => x !== to.positions[i]);
    return moved && p.strokes.length ? flattenPaint(p) : null;
  }
  return { ...flattenPaint(p), uvs: encodeFloat32(carryUVs(from, p.uvs, to)) };
}

/** The map of a painting for a mesh with other faces: from the same face, or the place it lies on. */
export function carryUVs(from: MeshData, uvs: Float32Array, to: MeshData): Float32Array {
  const out = new Float32Array(cornerCount(to.faces) * 2).fill(-1);
  const P = from.positions;
  const Q = to.positions;
  let size = 0;
  for (let i = 0; i < P.length; i++) size = Math.max(size, Math.abs(P[i]!));
  const cell = Math.max(1e-9, size * 1e-5);
  const place = (list: readonly number[], v: number) =>
    `${Math.round(list[v * 3]! / cell)},${Math.round(list[v * 3 + 1]! / cell)},${Math.round(list[v * 3 + 2]! / cell)}`;
  const known = new Map<string, { at: number; keys: string[] }>();
  let o = 0;
  for (const loop of from.faces) {
    const keys = loop.map((v) => place(P, v));
    known.set([...keys].sort().join('|'), { at: o, keys });
    o += loop.length;
  }
  const open: { f: number; at: number }[] = [];
  o = 0;
  to.faces.forEach((loop, f) => {
    const keys = loop.map((v) => place(Q, v));
    const same = known.get([...keys].sort().join('|'));
    if (same)
      keys.forEach((k, i) => {
        const j = same.at + same.keys.indexOf(k);
        out[(o + i) * 2] = uvs[j * 2]!;
        out[(o + i) * 2 + 1] = uvs[j * 2 + 1]!;
      });
    else open.push({ f, at: o });
    o += loop.length;
  });
  if (!open.length) return out;
  const old = surfaceAtlas(from, uvs, 1);
  const near = Math.hypot(...[0, 1, 2].map((k) => old.max[k]! - old.min[k]!)) * 0.004;
  for (const { f, at } of open) {
    const loop = to.faces[f]!;
    const mid = [0, 1, 2].map((k) => loop.reduce((n, v) => n + Q[v * 3 + k]!, 0) / loop.length);
    const hit = nearestOnSurface(old, mid);
    if (!hit || hit.distance > near || old.uv[hit.tri * 6]! < 0) continue;
    // every corner in the plane of that triangle, so that the face stays whole across its island
    const c = hit.tri;
    const corners = loop.map((v) => onTriangle(old, c, [Q[v * 3]!, Q[v * 3 + 1]!, Q[v * 3 + 2]!]));
    if (corners.some((x) => x.off > near * 2 || x.uv.some((u) => u < -0.001 || u > 1.001))) continue;
    corners.forEach(({ uv }, i) => {
      out[(at + i) * 2] = Math.min(1, Math.max(0, uv[0]!));
      out[(at + i) * 2 + 1] = Math.min(1, Math.max(0, uv[1]!));
    });
  }
  return out;
}

/** The place on the map of a point in the plane of a triangle, and how far off that plane it is. */
function onTriangle(a: SurfaceAtlas, t: number, p: number[]): { uv: number[]; off: number } {
  const C = a.corners;
  const o = t * 9;
  const e = [0, 1, 2].map((k) => C[o + 3 + k]! - C[o + k]!);
  const g = [0, 1, 2].map((k) => C[o + 6 + k]! - C[o + k]!);
  const d = [0, 1, 2].map((k) => p[k]! - C[o + k]!);
  const dot = (x: number[], y: number[]) => x[0]! * y[0]! + x[1]! * y[1]! + x[2]! * y[2]!;
  const [ee, gg, eg, de, dg] = [dot(e, e), dot(g, g), dot(e, g), dot(d, e), dot(d, g)];
  const det = ee * gg - eg * eg;
  if (!(det > 0)) return { uv: [-1, -1], off: Infinity };
  const u = (de * gg - dg * eg) / det;
  const v = (dg * ee - de * eg) / det;
  const off = Math.hypot(...d.map((x, k) => x - u * e[k]! - v * g[k]!));
  const q = t * 6;
  const at = (k: number) =>
    a.uv[q + k]! + u * (a.uv[q + 2 + k]! - a.uv[q + k]!) + v * (a.uv[q + 4 + k]! - a.uv[q + k]!);
  return { uv: [at(0), at(1)], off };
}

/**
 * The painting laid out anew for a mesh: a new map, or another size of the picture, with everything painted
 * brought over from where it was on the surface.
 */
export function relayPaint(
  p: MeshPaint,
  mesh: MeshData,
  to: { size?: number; scale?: Vec3 } = {},
): PaintRecord {
  const size = to.size ?? p.size;
  const scale = to.scale ?? p.record.scale;
  const gaps = p.hasGaps();
  const fresh: PaintRecord = gaps
    ? beginPaint({ ...mesh, uvs: null }, scale, size)
    : { ...p.record, size, scale };
  if (!p.record.base && !p.strokes.length) return fresh;
  const from = p.pixels();
  const next = blankPaint(size);
  const old = p.atlas();
  const now = surfaceAtlas(mesh, decodeFloat32(fresh.uvs), size, p.record.scale);
  const s = p.size;
  // face by face: the faces are the same, only their places on the map are others
  for (let k = 0; k < now.texels.length; k++) {
    const t = now.tri[k]!;
    if (old.uv[t * 6]! < 0) continue;
    const at = onTriangle(old, t, [now.position[k * 3]!, now.position[k * 3 + 1]!, now.position[k * 3 + 2]!]);
    if (at.off === Infinity) continue;
    const x = Math.min(s - 1.001, Math.max(0, at.uv[0]! * s - 0.5));
    const y = Math.min(s - 1.001, Math.max(0, (1 - at.uv[1]!) * s - 0.5));
    const ix = Math.floor(x);
    const iy = Math.floor(y);
    const [fx, fy] = [x - ix, y - iy];
    const a = (iy * s + ix) * 3;
    const o = now.texels[k]! * 3;
    for (let j = 0; j < 3; j++)
      for (const [f, g] of [
        [from.keep, next.keep],
        [from.add, next.add],
      ] as const)
        g[o + j] =
          (f[a + j]! * (1 - fx) + f[a + 3 + j]! * fx) * (1 - fy) +
          (f[a + s * 3 + j]! * (1 - fx) + f[a + s * 3 + 3 + j]! * fx) * fy +
          0.5;
  }
  bleedPaint(next, now);
  return { ...fresh, base: encodePaint(next) };
}

/** The painting with something laid on all of it at once (`change` gets a copy of its pixels). */
export function repaint(
  p: MeshPaint,
  change: (pixels: PaintPixels, atlas: SurfaceAtlas) => void,
): PaintRecord {
  const pixels = copyPaint(p.pixels());
  change(pixels, p.atlas());
  bleedPaint(pixels, p.atlas());
  return { ...p.record, base: encodePaint(pixels) };
}
