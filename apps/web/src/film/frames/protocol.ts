import type { FilmQuality } from '@3d-editor/core';
import type { DocPayload } from '../../render/protocol';

/* Messages between the page and the workers that draw pictures of the film (film/frames/pool.ts). */

export interface PictureWish {
  /** The film frame. */
  frame: number;
  width: number;
  height: number;
  quality: FilmQuality;
  /** Only the shot, without titles, subtitles, motion blur and grain. */
  bare?: boolean;
  /**
   * In place of a finished picture the light of a shot at a scene frame (`film`), for somebody who tries
   * looks on it (stage/look): `frame` counts for nothing then.
   */
  light?: { shot: string; camera: string | null; frame: number };
  /** A JPEG at this quality (0…1) in place of pixels: smaller to keep. */
  jpeg?: number;
}

export type FrameRequest = { id: number } & (
  { type: 'doc'; doc: DocPayload } | { type: 'picture'; wish: PictureWish }
);

export type Picture =
  | { width: number; height: number; data: Uint8ClampedArray; blob?: undefined; film?: undefined }
  | { width: number; height: number; blob: Blob; data?: undefined; film?: undefined }
  | { width: number; height: number; film: Float32Array; data?: undefined; blob?: undefined };
