import { readImageInfo } from '../io/image-info';
import { isOpenEXR, openEXRSize } from '../io/openexr-read';
import type { OperatorContext } from '../operators/context';
import {
  OPERATOR_FIXED_BYTES,
  withObjects,
  type OperatorCosts,
  type OperatorEstimate,
} from '../operators/memory-base';
import { base64Decode } from '../util/json';
import { MAX_IMAGE_FILE_BYTES } from './decode';
import { TEXTURE_KINDS } from './library';

/** Most faces one decal call adds. */
export const MAX_NEW_DECAL_FACES = 200_000;

/** Characters of a base64 file the size of its picture is looked for in (a JPEG's comes after its EXIF). */
const HEADER_CHARS = 400_000;
/** Pixels per byte of file assumed when the header does not tell. */
const PIXELS_PER_BYTE = 8;

/**
 * The picture decoded to look at it (4 bytes per pixel, as much again while it is unpacked) and the file. An
 * OpenEXR one takes 12 more for its floats and is kept as a Radiance file of 4 at most.
 */
function imageImportEstimate(data: unknown): OperatorEstimate | null {
  if (typeof data !== 'string' || !data) return null;
  const file = (data.length * 3) / 4;
  let pixels = file * PIXELS_PER_BYTE;
  let exr = false;
  try {
    const head = base64Decode(data.trim().slice(0, HEADER_CHARS));
    exr = isOpenEXR(head);
    const info = exr ? openEXRSize(head) : readImageInfo(head);
    if (info) pixels = info.width * info.height;
  } catch {
    // (the operator says what is wrong with the file)
  }
  pixels = Math.min(pixels, 8192 * 8192);
  const stored = exr ? Math.min(MAX_IMAGE_FILE_BYTES, pixels * 4) : file;
  return {
    bytes: OPERATOR_FIXED_BYTES + pixels * (exr ? 20 : 8) + file * 2 + stored,
    faces: 0,
    addedStoredBytes: stored,
    addedSaveBytes: stored * 2,
    lower: 'the size of the picture',
  };
}

/** Working memory of a generated set per pixel: its fields and the three pictures before they are packed. */
const SET_BYTES_PER_PIXEL = 260;
/** Stored bytes per pixel of the three pictures (JPEG; rough surfaces take the most). */
const SET_FILE_PER_PIXEL = 1.2;

/** `sets` texture sets of `resolution`², and decal or UV data for `faces` faces. */
function setsEstimate(sets: number, resolution: unknown, faces: number): OperatorEstimate {
  const side = typeof resolution === 'number' && Number.isFinite(resolution) ? resolution : 1024;
  const pixels = Math.min(2048, Math.max(1, side)) ** 2;
  const files = sets * pixels * SET_FILE_PER_PIXEL;
  return {
    // (one set is made after the other)
    bytes: OPERATOR_FIXED_BYTES + pixels * SET_BYTES_PER_PIXEL + files * 2 + faces * 400,
    faces: 0,
    addedStoredBytes: files + faces * 80,
    addedSaveBytes: files * 2 + faces * 120,
    lower: 'resolution',
  };
}

/** Faces of all meshes that objects show. */
function allFaces(ctx: OperatorContext): number {
  const meshes = new Set(ctx.doc.listObjects().flatMap((o) => (o.type === 'MESH' && o.data ? [o.data] : [])));
  let n = 0;
  for (const id of meshes) n += ctx.doc.getMesh(id)?.faces.length ?? 0;
  return n;
}

/** Working memory of an unwrap per face: its equations and their factor, which is the most of it. */
const UNWRAP_BYTES_PER_FACE = 9000;
/** Stored bytes of a UV map per face (four corners). */
const UV_BYTES_PER_FACE = 32;

/** A new UV map for the mesh the parameters mean. */
function uvEstimate(ctx: OperatorContext, p: Record<string, unknown>, perFace: number): OperatorEstimate {
  const o =
    typeof p.object === 'string'
      ? ctx.doc.resolveObject(p.object)
      : ctx.state.activeId
        ? ctx.doc.getObject(ctx.state.activeId)
        : null;
  const faces = o?.type === 'MESH' && o.data ? (ctx.doc.meshCounts(o.data)?.faces ?? 0) : 0;
  return {
    bytes: OPERATOR_FIXED_BYTES + faces * perFace,
    faces: 0,
    addedStoredBytes: faces * UV_BYTES_PER_FACE,
    addedSaveBytes: faces * UV_BYTES_PER_FACE * 2,
    lower: 'the faces of the mesh',
  };
}

/** Working memory of a painting per pixel: where the surface lies in it, its pixels before and after, its file. */
const PAINT_BYTES_PER_PIXEL = 110;
/** Stored bytes per pixel of a painting (two PNG pictures of flat paint, soft edges and noise). */
const PAINT_FILE_PER_PIXEL = 1.5;

/** A painting of the mesh the parameters mean, begun or drawn on; `rays`: it looks round with them. */
export function paintEstimate(
  ctx: OperatorContext,
  p: Record<string, unknown>,
  stroke = false,
): OperatorEstimate {
  const e = uvEstimate(ctx, p, 1500);
  const o =
    typeof p.object === 'string'
      ? ctx.doc.resolveObject(p.object)
      : ctx.doc.getObject(ctx.state.activeId ?? '');
  const mesh = o?.type === 'MESH' ? o.data : null;
  const has = mesh
    ? (ctx.doc.map('meshes').get(mesh) as { get(k: string): unknown }).get('paint')
    : undefined;
  const had = (has as { size?: number } | undefined)?.size;
  const side = typeof p.size === 'number' && Number.isFinite(p.size) ? p.size : (had ?? 2048);
  const pixels = Math.min(2048, Math.max(1, side)) ** 2;
  // (a mesh without a map is unwrapped first)
  const unwrap = has ? 0 : uvEstimate(ctx, p, UNWRAP_BYTES_PER_FACE).bytes;
  const points = Array.isArray(p.points) ? p.points.length : 0;
  const file = stroke ? Math.min(4000, points * 64) * 32 + pixels * 0.2 : pixels * PAINT_FILE_PER_PIXEL;
  return {
    ...e,
    bytes: e.bytes + unwrap + pixels * PAINT_BYTES_PER_PIXEL,
    addedStoredBytes: e.addedStoredBytes! + file,
    addedSaveBytes: e.addedSaveBytes! + file * 2,
    lower: 'size',
  };
}

/** Working memory of rays per face of what they meet: corners, normals and boxes. */
const RAY_BYTES_PER_FACE = 700;

/** A bake: the painting or image it goes into, what it measures, and the shapes its rays meet. */
function bakeEstimate(ctx: OperatorContext, p: Record<string, unknown>): OperatorEstimate {
  const e = paintEstimate(ctx, p.to === 'IMAGE' ? { ...p, size: p.size ?? 1024 } : p);
  const side = typeof p.size === 'number' && Number.isFinite(p.size) ? Math.min(2048, p.size) : 2048;
  return { ...e, bytes: e.bytes + side * side * 40 + allFaces(ctx) * RAY_BYTES_PER_FACE };
}

/** What the operators of textures cost (operators/memory-base.ts OperatorCosts). */
export const PAINT_COSTS: OperatorCosts = {
  estimates: {
    'texture.image_import': (_ctx, p) => imageImportEstimate(p.data_base64),
    'texture.generate': (_ctx, p) => setsEstimate(1, p.resolution, 0),
    // a set for every kind of material there, at most the library
    'texture.dress': (ctx, p) =>
      setsEstimate(
        Math.min(TEXTURE_KINDS.length, Math.max(1, ctx.doc.listMaterials().length)),
        p.resolution ?? 1024,
        allFaces(ctx),
      ),
    'texture.decal': (ctx) => {
      const faces = Math.min(MAX_NEW_DECAL_FACES, allFaces(ctx) * 2);
      return { ...setsEstimate(1, 512, faces), faces, lower: 'the objects it goes on' };
    },
    'uv.unwrap': (ctx, p) => uvEstimate(ctx, p, UNWRAP_BYTES_PER_FACE),
    'texture.paint_stroke': (ctx, p) => paintEstimate(ctx, p, true),
    'texture.paint_fill': (ctx, p) => paintEstimate(ctx, p),
    'texture.paint_gradient': (ctx, p) => paintEstimate(ctx, p),
    'texture.bake': (ctx, p) => bakeEstimate(ctx, p),
    'uv.pack_islands': (ctx, p) => uvEstimate(ctx, p, 1200),
    'uv.transform': (ctx, p) => uvEstimate(ctx, p, 800),
    'texture.assign': () => withObjects(null, { objects: 0, datablocks: { materials: 1 } }),
  },
  unestimated: [
    { match: 'texture.remove', reason: 'takes image slots off one material, adds nothing' },
    { match: 'texture.paint_clear', reason: 'takes the painting off a mesh, adds nothing' },
    { match: 'texture.paint_describe', reason: 'reads a painting, changes nothing' },
    { match: 'uv.describe', reason: 'measures a UV map, changes nothing' },
    { match: 'texture.describe', reason: 'reads the images’ sizes and the materials, changes nothing' },
  ],
  boundedGrowth: {},
};
