import type { ShotData } from '../doc/types';
import type { ExportRenderDocument } from '../export/document';
import { renderSceneSoftware, type RenderedImage } from '../render';

/*
 * The picture of one shot of the film at one scene frame, finished: the scene as the shot shows it (its
 * sets, world and lights, eval/shot-scene.ts) through the shot's camera, with its look. Everything that
 * shows or writes the film draws its shots with this one function: the server's film export, the
 * browser's workers, stills for review.
 */

/** How well the film is drawn: samples per pixel side 1, 2 or 4, and what costs time with them. */
export const FILM_QUALITIES = ['draft', 'standard', 'high'] as const;
export type FilmQuality = (typeof FILM_QUALITIES)[number];

export interface ShotPictureOptions {
  width: number;
  height: number;
  /** Default 'standard'. */
  quality?: FilmQuality;
  /**
   * The scene frames the shot may be seen at (FilmShot.free): what is evaluated around the frame
   * (motion blur) stays inside them, so that the marks of the next shot never show.
   */
  range?: readonly [number, number];
  /** Leaves out motion blur, lens blur and grain: a quick look at a frame. */
  plain?: boolean;
  /** Film frame: what the grain and every other noise of the finish go by. */
  filmFrame?: number;
}

/** Renders shot `shot` at `sceneFrame` (which may be fractional): opaque display pixels. */
export function renderShotPicture(
  entry: ExportRenderDocument,
  shot: Pick<ShotData, 'id' | 'camera'>,
  sceneFrame: number,
  opts: ShotPictureOptions,
): RenderedImage {
  const quality = opts.quality ?? 'standard';
  return renderSceneSoftware(entry.doc, {
    width: opts.width,
    height: opts.height,
    frame: sceneFrame,
    shot: shot.id,
    cameraId: shot.camera ?? undefined,
    evaluator: entry.evaluator,
    engine: 'RASTER',
    samples: quality === 'high' ? 4 : quality === 'standard' ? 2 : 1,
    msaa: true,
    shadows: 'scene',
    ao: quality !== 'draft',
    resolve: 'tonemap',
    dither: true,
    materialMaps: true,
  });
}
