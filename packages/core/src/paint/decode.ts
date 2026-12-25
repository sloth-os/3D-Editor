import { sniffImageMime } from '../io/image-info';
import { decodePNG, type PNGImage } from '../render/png';
import { decodeJPEG } from './jpeg';

/*
 * Picture files to pixels, by our own code: the same bytes give the same pixels in the browser, in its
 * workers and on the server. Files come from anyone, so nothing here trusts them: what a file may
 * allocate follows from its header, which has to fit its length, and the header has a limit.
 */

/** Largest image file (bytes): every image is saved with the project. */
export const MAX_IMAGE_FILE_BYTES = 32 * 1024 * 1024;

/** Pixels of the largest picture that is decoded (8192 × 8192; 256 MB of RGBA). */
export const MAX_IMAGE_PIXELS = 8192 * 8192;

/** The formats `decodeImage` reads. */
export const DECODED_IMAGE_TYPES = ['image/png', 'image/jpeg'] as const;

/** `decodeImage`, but throwing an Error that says in words why a file cannot be decoded. */
export function readImagePixels(bytes: Uint8Array): PNGImage {
  const mime = sniffImageMime(bytes);
  if (mime === 'image/png') return decodePNG(bytes, MAX_IMAGE_PIXELS);
  if (mime === 'image/jpeg') return decodeJPEG(bytes, MAX_IMAGE_PIXELS);
  throw new Error(
    mime
      ? `${mime.slice(6).toUpperCase()} pictures are not supported: save it as PNG or JPEG`
      : 'it is neither a PNG nor a JPEG file',
  );
}

/**
 * Decodes a PNG or JPEG file (turned upright by its EXIF orientation) to RGBA8 with straight alpha.
 * Null when it cannot: another format, a CMYK JPEG, a damaged file, more than MAX_IMAGE_PIXELS.
 */
export function decodeImage(bytes: Uint8Array): PNGImage | null {
  try {
    return readImagePixels(bytes);
  } catch {
    return null;
  }
}
