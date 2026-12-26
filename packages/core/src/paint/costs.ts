import { readImageInfo } from '../io/image-info';
import type { OperatorContext } from '../operators/context';
import {
  OPERATOR_FIXED_BYTES,
  withObjects,
  type OperatorCosts,
  type OperatorEstimate,
} from '../operators/memory-base';
import { base64Decode } from '../util/json';
import { TEXTURE_KINDS } from './library';

/** Most faces one decal call adds. */
export const MAX_NEW_DECAL_FACES = 200_000;

/** Characters of a base64 file the size of its picture is looked for in (a JPEG's comes after its EXIF). */
const HEADER_CHARS = 400_000;
/** Pixels per byte of file assumed when the header does not tell. */
const PIXELS_PER_BYTE = 8;

/** The picture decoded to look at it (4 bytes per pixel, as much again while it is unpacked) and the file. */
function imageImportEstimate(data: unknown): OperatorEstimate | null {
  if (typeof data !== 'string' || !data) return null;
  const file = (data.length * 3) / 4;
  let pixels = file * PIXELS_PER_BYTE;
  try {
    const info = readImageInfo(base64Decode(data.trim().slice(0, HEADER_CHARS)));
    if (info) pixels = info.width * info.height;
  } catch {
    // (the operator says what is wrong with the file)
  }
  return {
    bytes: OPERATOR_FIXED_BYTES + Math.min(pixels, 8192 * 8192) * 8 + file * 3,
    faces: 0,
    addedStoredBytes: file,
    addedSaveBytes: file * 2,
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
    'uv.pack_islands': (ctx, p) => uvEstimate(ctx, p, 1200),
    'uv.transform': (ctx, p) => uvEstimate(ctx, p, 800),
    'texture.assign': () => withObjects(null, { objects: 0, datablocks: { materials: 1 } }),
  },
  unestimated: [
    { match: 'texture.remove', reason: 'takes image slots off one material, adds nothing' },
    { match: 'uv.describe', reason: 'measures a UV map, changes nothing' },
    { match: 'texture.describe', reason: 'reads the images’ sizes and the materials, changes nothing' },
  ],
  boundedGrowth: {},
};
