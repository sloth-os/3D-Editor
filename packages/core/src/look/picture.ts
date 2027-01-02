import type { LookSettings, ShotData } from '../doc/types';
import type { SceneDoc } from '../doc/scene-doc';
import { getShots } from '../desk/shots';
import { shotLook, shotScene } from '../eval/shot-scene';
import type { ExportRenderDocument } from '../export/document';
import {
  estimateRenderBufferBytes,
  estimateTextureBytes,
  renderSceneSoftware,
  shutterEnds,
  type RenderedImage,
  type SoftwareAovName,
  type SoftwareRenderOptions,
} from '../render';
import { pooledFloat32 } from '../render/buffers';
import { placeCorrections } from '../film/correction-place';
import { needsPasses, type CorrectionView } from './corrections';
import { estimateFinishBytes, finishFilm, type FinishOptions } from './finish';
import { lookLut } from './lut';
import { completeLook } from './settings';
import { drawShownShots, estimateShownShotsBytes } from './shown-shots';
import { filmOfLight, keepLight, keptLightBytes, type KeptLight } from './shot-light';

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

type ShotRef = Pick<ShotData, 'id' | 'camera'>;

/**
 * The moments of the scene a shot's picture at `sceneFrame` is drawn from: the one it shows, and with motion
 * blur those at which the shutter opens and closes. Whatever else a picture comes to be drawn from must be
 * named here, because kept pictures are found again by what these moments show (film/picture-key.ts).
 */
export function pictureMoments(
  doc: SceneDoc,
  sceneFrame: number,
  opts: Pick<ShotPictureOptions, 'quality' | 'plain' | 'range'>,
): number[] {
  const { frame, shutter } = shutterOf(doc, sceneFrame, opts);
  return shutter ? [...new Set([frame, ...shutterEnds(frame, shutter)])] : [frame];
}

/** The renderer's options for a shot of the film at a quality, without the frame and the camera. */
function qualityOptions(
  opts: Pick<ShotPictureOptions, 'width' | 'height' | 'quality'>,
): SoftwareRenderOptions {
  const quality = opts.quality ?? 'standard';
  return {
    width: opts.width,
    height: opts.height,
    engine: 'RASTER',
    samples: quality === 'high' ? 4 : quality === 'standard' ? 2 : 1,
    msaa: true,
    shadows: 'scene',
    ao: quality !== 'draft',
    resolve: 'tonemap',
    dither: true,
    materialMaps: true,
    filmLight: quality,
  };
}

/** What of a look the renderer draws itself, because it needs the scene: shade, steps of light, lines, beams. */
function drawnOptions(
  look: LookSettings,
): Pick<SoftwareRenderOptions, 'skyShade' | 'aoRadius' | 'ao' | 'toon' | 'ink' | 'beams'> {
  const contact = look.contact_shade ?? 0.3;
  return {
    skyShade: look.sky_shade ?? 1,
    ...(contact > 0 ? { aoRadius: contact } : { ao: false }),
    ...(look.toon >= 2 && { toon: { steps: look.toon, softness: look.toon_softness } }),
    ...(look.outline > 0 && {
      ink: { width: look.outline, color: look.outline_color, inner: look.outline_inner },
    }),
    ...(look.shafts > 0 && { beams: look.shafts }),
  };
}

/** Whether light shows in the air: by the look, or by a lamp's own beam. The renderer adds it to the linear film. */
const beams = (doc: SceneDoc, look: LookSettings): boolean =>
  look.shafts > 0 || doc.listLights().some((l) => (l.beam ?? 0) > 0);

function renderShot(
  entry: ExportRenderDocument,
  shot: ShotRef,
  sceneFrame: number,
  opts: ShotPictureOptions,
  more: Partial<SoftwareRenderOptions>,
): RenderedImage {
  return renderSceneSoftware(entry.doc, {
    ...qualityOptions(opts),
    ...drawnOptions(finalLook(entry.doc, shot.id)),
    frame: sceneFrame,
    shot: shot.id,
    span: shotSpan(entry.doc, shot, opts.range),
    cameraId: shot.camera ?? undefined,
    evaluator: entry.evaluator,
    ...more,
  });
}

/**
 * The scene frames a shot runs over. What moves between them decides which things are drawn into the sky's shade
 * once for all of its pictures (render/movers.ts).
 */
export function shotSpan(
  doc: SceneDoc,
  shot: Pick<ShotData, 'id'>,
  range?: readonly [number, number],
): readonly [number, number] | undefined {
  if (range) return range;
  const own = getShots(doc).find((s) => s.id === shot.id);
  return own && [own.frame_start, own.frame_end];
}

/** The look a shot is finished with: the film's, its script scene's and its own, whole and in range. */
export function finalLook(doc: SceneDoc, shotId: string): LookSettings {
  return completeLook(shotLook(doc.getFilm(), doc.getShotFilm(shotId)));
}

/**
 * Shot `shot` at `sceneFrame` in scene-linear light, before its finish: `RenderedImage.film`, which the
 * next render writes over, with the passes asked for.
 */
export function renderShotLinear(
  entry: ExportRenderDocument,
  shot: ShotRef,
  sceneFrame: number,
  opts: ShotPictureOptions & { aovs?: SoftwareAovName[] },
): RenderedImage {
  const { frame, shutter } = shutterOf(entry.doc, sceneFrame, opts);
  drawShownShots(entry, shot, sceneFrame, opts);
  return renderShot(entry, shot, frame, opts, {
    linear: true,
    aovs: opts.aovs,
    shutter,
    // (a picture that is not blurred here is to be blurred elsewhere)
    ways: opening(entry.doc, sceneFrame, opts.range).shutter,
    lensBlur: !opts.plain,
  });
}

/** Part of a frame the shutter is open for unless the render settings say otherwise (180°). */
const SHUTTER = 0.5;

interface Opening {
  frame: number;
  shutter?: [number, number];
}

/**
 * When the shutter opens and closes for a scene frame, and the moment in its middle that is drawn. It opens
 * at the frame: what is keyed to jump jumps on whole frames, and must not be seen at both places. The last
 * frame of a shot looks back instead of past the end. No motion blur in drafts unless it is asked for.
 */
export function shutterOf(
  doc: SceneDoc,
  frame: number,
  opts: Pick<ShotPictureOptions, 'quality' | 'plain' | 'range'>,
): Opening {
  const on = doc.getRender().use_motion_blur ?? (opts.quality ?? 'standard') !== 'draft';
  return on && !opts.plain ? opening(doc, frame, opts.range) : { frame };
}

/** `shutterOf` a camera that has one: also of pictures that are not blurred. */
export function opening(doc: SceneDoc, frame: number, range?: readonly [number, number]): Opening {
  const open = Math.min(1, Math.max(0, doc.getRender().motion_blur_shutter ?? SHUTTER));
  if (!(open > 0)) return { frame };
  if (frame + open <= (range?.[1] ?? Infinity))
    return { frame: frame + open / 2, shutter: [frame, frame + open] };
  const start = Math.max(range![0], frame - open);
  return start < frame ? { frame, shutter: [start, frame] } : { frame };
}

/** How the document shows light, for `finishFilm`: the render settings' exposure and view transform. */
export function displayOptions(doc: SceneDoc): Pick<FinishOptions, 'exposure' | 'view'> {
  const { exposure, view_transform } = doc.getRender();
  return { exposure: Math.pow(2, exposure ?? 0), view: view_transform };
}

/** Whether the lens of a shot's camera has a focus (also when it is not known which camera it is). */
function focuses(doc: SceneDoc, shot: Pick<ShotData, 'camera'>): boolean {
  const data = (shot.camera && doc.resolveObject(shot.camera)?.data) || null;
  return !data || !!doc.getCamera(data)?.dof_use;
}

/** What a look asks the renderer for, as one value: pictures of looks that agree in it have the same light. */
export const drawnByLook = (look: LookSettings): object => drawnOptions(look);

/** The passes that are kept with a picture's light. */
const KEPT_PASSES: readonly SoftwareAovName[] = ['depth', 'samples'];

/**
 * The light of shot `shot` at `sceneFrame`, before its finish: what of a look the renderer draws itself is in
 * it, everything else comes with `finishShotLight`. With `keep` also distances and things, which any
 * later look may ask for.
 */
export function renderShotLight(
  entry: ExportRenderDocument,
  shot: ShotRef,
  sceneFrame: number,
  opts: ShotPictureOptions & { keep?: boolean },
): KeptLight {
  const { doc } = entry;
  const image = renderShotLinear(entry, shot, sceneFrame, {
    ...opts,
    aovs: opts.keep ? [...KEPT_PASSES] : undefined,
  });
  return keepLight(image, (id) => doc.getObject(id)?.name ?? id);
}

/** How a look exposes and shows the light of a picture, for what its corrections go by. */
export function correctionView(doc: SceneDoc, look: Pick<LookSettings, 'exposure'>): CorrectionView {
  const { exposure = 1, view = 'STANDARD' } = displayOptions(doc);
  return { exposure: exposure * Math.pow(2, look.exposure), view };
}

/** Finishes the light of a shot's picture with its look: opaque display pixels. */
export function finishShotLight(
  entry: ExportRenderDocument,
  shot: ShotRef,
  sceneFrame: number,
  light: KeptLight,
  opts: Pick<ShotPictureOptions, 'plain' | 'filmFrame' | 'quality' | 'range'> = {},
): RenderedImage {
  const { doc } = entry;
  const { width, height } = light;
  const look = finalLook(doc, shot.id);
  const film = filmOfLight(light, pooledFloat32('film', width * height * 4));
  const { frame } = shutterOf(doc, sceneFrame, opts);
  return {
    width,
    height,
    data: finishFilm(film, width, height, look, {
      filmFrame: opts.filmFrame ?? Math.round(sceneFrame),
      lut: lookLut(doc, look),
      plain: opts.plain,
      ...displayOptions(doc),
      ...(look.corrections && {
        corrected: { light, list: placeCorrections(doc, look, shot, frame, width / height) },
      }),
    }),
  };
}

/** Renders shot `shot` at `sceneFrame` (which may be fractional): opaque display pixels. */
export function renderShotPicture(
  entry: ExportRenderDocument,
  shot: ShotRef,
  sceneFrame: number,
  opts: ShotPictureOptions,
): RenderedImage {
  const keep = needsPasses(finalLook(entry.doc, shot.id).corrections);
  const light = renderShotLight(entry, shot, sceneFrame, { ...opts, keep });
  return finishShotLight(entry, shot, sceneFrame, light, opts);
}

/**
 * Bytes a shot's picture needs besides the document: the renderer's buffers, the decoded pictures of the
 * materials it shows, and the buffers of its finish.
 */
export function estimateShotPictureBytes(
  doc: SceneDoc,
  shotId: string,
  opts: Pick<ShotPictureOptions, 'width' | 'height' | 'quality'> & { aovs?: SoftwareAovName[] },
): number {
  // (a picture whose light is kept comes with its distances and things)
  const { width, height, aovs = [...KEPT_PASSES] } = opts;
  const look = finalLook(doc, shotId);
  const render = { ...qualityOptions(opts), ...drawnOptions(look), beams: beams(doc, look) ? 1 : 0, aovs };
  const view = shotScene(doc, shotId);
  const textures = estimateTextureBytes(doc, { maps: true, seen: (o) => !view?.hides(o) });
  const shutter = shutterOf(doc, 0, opts).shutter;
  const lensBlur = focuses(doc, { camera: getShots(doc).find((s) => s.id === shotId)?.camera ?? null });
  return (
    textures +
    estimateRenderBufferBytes(
      { ...render, linear: true, shutter, ways: opening(doc, 0).shutter, lensBlur },
      doc,
    ) +
    keptLightBytes(width, height) +
    estimateFinishBytes(look, width, height) +
    estimateShownShotsBytes(doc, shotId)
  );
}
