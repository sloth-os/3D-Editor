import { readImageInfo } from '../io/image-info';
import {
  OPERATOR_FIXED_BYTES,
  withObjects,
  type OperatorCosts,
  type OperatorEstimate,
} from '../operators/memory-base';
import { base64Decode } from '../util/json';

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

/** What the operators of textures cost (operators/memory-base.ts OperatorCosts). */
export const PAINT_COSTS: OperatorCosts = {
  estimates: {
    'texture.image_import': (_ctx, p) => imageImportEstimate(p.data_base64),
    'texture.assign': () => withObjects(null, { objects: 0, datablocks: { materials: 1 } }),
  },
  unestimated: [
    { match: 'texture.remove', reason: 'takes image slots off one material, adds nothing' },
    { match: 'texture.describe', reason: 'reads the images’ sizes and the materials, changes nothing' },
  ],
  boundedGrowth: {},
};
