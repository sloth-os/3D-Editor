import type { FilmFrameOptions, FilmQuality, KeptLight } from '@3d-editor/core';
import type { DocPayload } from '../../render/protocol';
import type { MoviesAt } from '../movies/picture-files';

/* Messages between the page and the workers that draw pictures of the film (film/frames/pool.ts). */

export interface PictureWish {
  /** The film frame. */
  frame: number;
  width: number;
  height: number;
  quality: FilmQuality;
  /** Only the shot, without titles, subtitles, motion blur and grain. */
  bare?: boolean;
  /** How an export asks for its frames (core `planFilmExport`), in place of what is said above. */
  options?: Omit<FilmFrameOptions, 'shotPicture'>;
  /**
   * In place of a finished picture the light of a shot at a scene frame, with how far everything is and
   * which things are where, for somebody who tries looks on it (stage/look): `frame` counts for nothing then.
   */
  light?: { shot: string; camera: string | null; frame: number };
  /** A JPEG at this quality (0…1) in place of pixels: smaller to keep. */
  jpeg?: number;
}

export type FrameRequest = { id: number } & (
  | { type: 'doc'; doc: DocPayload }
  /** `movies`: where the files of moving pictures are, for a film that has some. */
  | { type: 'picture'; wish: PictureWish; movies?: MoviesAt }
  /** Looks through the film for what is missing or wrong: FilmFinding[]. */
  | { type: 'checks'; movies?: MoviesAt }
  | { type: 'motion' }
);

export type Picture =
  | { width: number; height: number; data: Uint8ClampedArray; blob?: undefined; light?: undefined }
  | { width: number; height: number; blob: Blob; data?: undefined; light?: undefined }
  | { width: number; height: number; light: KeptLight; data?: undefined; blob?: undefined };
