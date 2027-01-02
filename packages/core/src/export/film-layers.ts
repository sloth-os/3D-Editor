import type { SceneDoc } from '../doc/scene-doc';
import type { FilmFrameOptions, FilmFramePlan } from '../film/frame';
import { filmTimeline, type FilmShot } from '../film/timeline';
import {
  aboutLayerFileBytes,
  estimateShotLayersBytes,
  renderShotLayers,
  type FilmLayer,
  type ShotLayers,
} from '../look/layers';
import type { ExportRenderDocument } from './document';
import { ExportError } from './errors';
import type { FilmExportPlan, FilmExportShot } from './film-plan';
import { slugify } from './plan';

/*
 * Which pictures the layers of a film export are (docs/film-export.md "Further work in other programs"): of
 * every shot in it the frames it is seen at, numbered as studios do.
 */

/** Frames with layers an export draws at most. */
export const MAX_LAYER_FRAMES = 2400;

/** The number of a shot's first frame. */
export const FIRST_NUMBER = 1001;

export interface FilmLayerFrame {
  number: number;
  /** Film frame, and the scene frame it shows of the shot. */
  frame: number;
  scene_frame: number;
}

export interface FilmLayerShot {
  id: string;
  name: string;
  /** What its files are called. */
  file: string;
  frames: FilmLayerFrame[];
}

/** The first film frame a shot is seen at: a transition from the shot before it begins half its length earlier. */
export const firstFrame = ({ index, gap, start, transition }: FilmShot): number =>
  transition && index > 0 && gap === 0 ? Math.ceil(start - transition.length / 2) : start;

/** The pictures with layers of an export whose frames show `frames`. Panels and slates have none. */
export function filmLayerShots(
  doc: SceneDoc,
  plan: Pick<FilmExportPlan, 'from'>,
  frames: readonly Pick<FilmFramePlan, 'shots'>[],
): FilmLayerShot[] {
  const film = new Map(filmTimeline(doc).shots.map((s) => [s.shot.id, s]));
  const found = new Map<string, FilmLayerShot>();
  const names = new Set<string>();
  frames.forEach(({ shots }, i) => {
    for (const s of shots) {
      const at = film.get(s.shot);
      if ((s.source !== 'SHOT' && s.source !== 'PLATE') || !at) continue;
      let shot = found.get(s.shot);
      if (!shot) {
        const base = slugify(s.name) || `shot-${at.index + 1}`;
        let file = base;
        for (let n = 2; names.has(file); n++) file = `${base}-${n}`;
        names.add(file);
        found.set(s.shot, (shot = { id: s.shot, name: s.name, file, frames: [] }));
      }
      const frame = plan.from + i;
      shot.frames.push({
        number: FIRST_NUMBER + frame - firstFrame(at),
        frame,
        scene_frame: s.scene_frame,
      });
    }
  });
  return [...found.values()];
}

const hasCamera = (doc: SceneDoc, s: FilmShot) => !!s.shot.camera && !!doc.getObject(s.shot.camera);

/** About how many pictures with layers these shots have (transitions show a few more). */
export function filmLayerFrames(doc: SceneDoc, shots: readonly FilmExportShot[]): number {
  const seen = new Set(filmTimeline(doc).shots.flatMap((s) => (hasCamera(doc, s) ? [s.shot.id] : [])));
  return shots.reduce((n, s) => (seen.has(s.id) ? n + s.frames : n), 0);
}

/** About how many bytes the layers of an export take on the disk. */
export const filmLayerBytes = (
  doc: SceneDoc,
  plan: Pick<FilmExportPlan, 'shots' | 'width' | 'height'>,
  layers: readonly FilmLayer[],
): number =>
  layers.length ? filmLayerFrames(doc, plan.shots) * aboutLayerFileBytes(layers, plan.width, plan.height) : 0;

/** Throws an ExportError when an export of `shots` cannot have layers. */
export function checkLayers(doc: SceneDoc, shots: readonly FilmExportShot[]): void {
  const frames = filmLayerFrames(doc, shots);
  if (!frames)
    throw new ExportError(
      'No shot of this export has a camera, so there are no layers to draw',
      'INVALID_PARAMS',
    );
  if (frames > MAX_LAYER_FRAMES)
    throw new ExportError(
      `Layers of ${frames} frames are more than an export draws (${MAX_LAYER_FRAMES}): name the shots that need them in range.shots`,
      'INVALID_PARAMS',
    );
}

export type FilmLayerOptions = Pick<FilmFrameOptions, 'width' | 'height' | 'quality'> & {
  layers: readonly FilmLayer[];
};

/** The layers of a shot of the film at a scene frame, as the film shows it: blurred over its own frames only. */
export function renderFilmLayers(
  entry: ExportRenderDocument,
  shotId: string,
  sceneFrame: number,
  opts: FilmLayerOptions,
): ShotLayers {
  const s = filmTimeline(entry.doc).shots.find((x) => x.shot.id === shotId);
  if (!s) throw new ExportError(`The film has no shot '${shotId}'`, 'NOT_FOUND');
  return renderShotLayers(entry, s.shot, sceneFrame, { ...opts, range: s.free });
}

/** Bytes `renderFilmLayers` and the writing of its picture take at most, whichever shot it is. */
export function estimateFilmLayersBytes(doc: SceneDoc, opts: FilmLayerOptions): number {
  return filmTimeline(doc).shots.reduce(
    (most, s) => (hasCamera(doc, s) ? Math.max(most, estimateShotLayersBytes(doc, s.shot.id, opts)) : most),
    0,
  );
}
