import {
  SceneDoc,
  createExportRenderDocument,
  filmChecks,
  motionSteps,
  renderFilmFrame,
  renderShotLinear,
  runThrough,
  type ExportRenderDocument,
} from '@3d-editor/core';
import * as Y from 'yjs';
import type { Answer } from '../../playback/doc-thread';
import type { FrameRequest, Picture, PictureWish } from './protocol';

/* The work of a frame worker: pictures of the film by the renderer of the export. */

async function draw(entry: ExportRenderDocument, w: PictureWish): Promise<Picture> {
  const { width, height } = w;
  if (w.light) {
    const { shot, camera, frame } = w.light;
    const { film } = renderShotLinear(entry, { id: shot, camera }, frame, {
      width,
      height,
      quality: w.quality,
      plain: true,
    });
    return { width, height, film: new Float32Array(film!.subarray(0, width * height * 4)) };
  }
  const { data } = renderFilmFrame(
    entry,
    w.frame,
    w.options ?? {
      width,
      height,
      quality: w.quality,
      ...(w.bare ? { strips: false, subtitles: false, plain: true } : { subtitles: true }),
    },
  );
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

/** Serves the requests that come to a frame worker (or to its stand-in on the page), one after the other. */
export function serveFrames(
  post: (r: Answer, transfer: Transferable[]) => void,
): (r: FrameRequest) => Promise<void> {
  let entry: ExportRenderDocument | null = null;
  let key = '';
  let before: Promise<void> = Promise.resolve();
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
      if (r.type === 'checks')
        return post({ id: r.id, ok: true, result: filmChecks(entry.doc, { accepted: true }) }, []);
      if (r.type === 'motion')
        return post({ id: r.id, ok: true, result: runThrough(motionSteps(entry.doc)) }, []);
      const result = await draw(entry, r.wish);
      post(
        { id: r.id, ok: true, result },
        result.data ? [result.data.buffer] : result.film ? [result.film.buffer] : [],
      );
    } catch (e) {
      post({ id: r.id, ok: false, error: e instanceof Error ? e.message : String(e) }, []);
    }
  };
  return (r) => (before = before.then(() => handle(r)));
}
