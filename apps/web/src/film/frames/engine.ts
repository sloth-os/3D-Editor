import {
  SceneDoc,
  createExportRenderDocument,
  filmChecks,
  finishShotLight,
  getShots,
  motionSteps,
  renderFilmFrame,
  renderShotLight,
  runThrough,
  shotPictureKey,
  type ExportRenderDocument,
  type FilmFrameOptions,
  type KeptLight,
  type RenderedImage,
  type WantedShotPicture,
} from '@3d-editor/core';
import * as Y from 'yjs';
import type { Answer } from '../../playback/doc-thread';
import { PictureFiles, drawWithMovies, filesOrAway } from '../movies/picture-files';
import type { LightStore } from './light-store';
import type { FrameRequest, Picture, PictureWish } from './protocol';

/* The work of a frame worker: pictures of the film by the renderer of the export. */

/** A light the store has to be asked for before a picture can be made. */
class Asked extends Error {
  constructor(readonly key: string) {
    super(key);
  }
}

/**
 * A frame of the film whose shots take their light from the store, and put there what they had to draw: the frame is
 * begun again when a light has come, which costs nothing, for a shot's picture is the first thing it needs.
 */
async function frameOfKept(
  entry: ExportRenderDocument,
  frame: number,
  opts: FilmFrameOptions,
  kept: LightStore,
): Promise<RenderedImage> {
  const lights = new Map<string, KeptLight | null>();
  const shotPicture = ({ shot, sceneFrame, opts }: WantedShotPicture): RenderedImage => {
    const key = shotPictureKey(entry, shot, sceneFrame, opts).light;
    if (!lights.has(key)) throw new Asked(key);
    let light = lights.get(key) ?? null;
    if (!light || light.width !== opts.width || light.height !== opts.height) {
      light = renderShotLight(entry, shot, sceneFrame, { ...opts, keep: true });
      lights.set(key, light);
      void kept.put(key, light);
    }
    return finishShotLight(entry, shot, sceneFrame, light, opts);
  };
  for (;;)
    try {
      return renderFilmFrame(entry, frame, { ...opts, shotPicture });
    } catch (e) {
      if (!(e instanceof Asked)) throw e;
      lights.set(e.key, await kept.get(e.key));
    }
}

/** What of a light is handed over instead of copied. */
const buffersOf = ({ rgb, alpha, depth, things }: KeptLight): Transferable[] =>
  [rgb, alpha, depth, things?.thing, things?.count].flatMap((a) => (a ? [a.buffer] : []));

async function draw(entry: ExportRenderDocument, w: PictureWish, kept: LightStore | null): Promise<Picture> {
  const { width, height } = w;
  if (w.light) {
    const { shot, camera, frame } = w.light;
    const opts = { width, height, quality: w.quality, plain: true };
    const cut = kept && getShots(entry.doc).find((x) => x.id === shot);
    const key = cut ? shotPictureKey(entry, { ...cut, camera }, frame, opts).light : '';
    let light = key ? await kept!.get(key) : null;
    if (!light) {
      light = renderShotLight(entry, { id: shot, camera }, frame, { ...opts, keep: true });
      if (key) await kept!.put(key, light);
    }
    return { width, height, light };
  }
  const options = w.options ?? {
    width,
    height,
    quality: w.quality,
    ...(w.bare ? { strips: false, subtitles: false, plain: true } : { subtitles: true }),
  };
  // (an export has more pictures than a browser keeps)
  const { data } =
    kept && !w.options
      ? await frameOfKept(entry, w.frame, options, kept)
      : renderFilmFrame(entry, w.frame, options);
  const pixels = data instanceof Uint8ClampedArray ? data : new Uint8ClampedArray(data);
  if (w.jpeg && typeof OffscreenCanvas === 'function') {
    const canvas = new OffscreenCanvas(width, height);
    const c = canvas.getContext('2d');
    if (c) {
      c.putImageData(new ImageData(pixels as Uint8ClampedArray<ArrayBuffer>, width, height), 0, 0);
      return { width, height, blob: await canvas.convertToBlob({ type: 'image/jpeg', quality: w.jpeg }) };
    }
  }
  return { width, height, data: pixels };
}

/** Bytes of moving pictures a worker keeps: what a few frames show, also as light. */
const MOVIE_BYTES = 256 * 1024 * 1024;

/** Serves the requests that come to a frame worker (or to its stand-in on the page), one after the other. */
export function serveFrames(
  post: (r: Answer, transfer: Transferable[]) => void,
  kept: LightStore | null = null,
): (r: FrameRequest) => Promise<void> {
  let entry: ExportRenderDocument | null = null;
  let key = '';
  let before: Promise<void> = Promise.resolve();
  const files = new PictureFiles(null, MOVIE_BYTES);
  const handle = async (r: FrameRequest): Promise<void> => {
    try {
      if (r.type === 'doc') {
        if (r.doc.kind === 'full' || r.doc.key !== key || !entry) {
          if (r.doc.kind !== 'full') throw new Error('The document is needed whole');
          entry = createExportRenderDocument(SceneDoc.fromUpdate(r.doc.update));
          key = r.doc.key;
        } else Y.applyUpdate(entry.doc.ydoc, r.doc.update);
        return post({ id: r.id, ok: true, result: null }, []);
      }
      if (!entry) throw new Error('No document yet');
      const from = entry;
      if (r.type !== 'motion') {
        files.at = r.movies ?? null;
        from.doc.movieFiles = r.movies ? filesOrAway(files) : null;
      }
      if (r.type === 'checks') {
        // (an import may have ended since)
        files.again();
        const result = await drawWithMovies(files, () => filmChecks(from.doc, { accepted: true }));
        return post({ id: r.id, ok: true, result }, []);
      }
      if (r.type === 'motion')
        return post({ id: r.id, ok: true, result: runThrough(motionSteps(entry.doc)) }, []);
      const result = await drawWithMovies(files, () => draw(from, r.wish, kept));
      post(
        { id: r.id, ok: true, result },
        result.data ? [result.data.buffer] : result.light ? buffersOf(result.light) : [],
      );
    } catch (e) {
      post({ id: r.id, ok: false, error: e instanceof Error ? e.message : String(e) }, []);
    }
  };
  return (r) => (before = before.then(() => handle(r)));
}
